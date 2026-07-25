import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { signPhotoUrls } from "@/lib/auth/profile";
import type { DeckCard } from "@/lib/matching/deck-card";

/**
 * The Deck's server side (issue #71, spec #69, domain term "Deck"): the two reads
 * the Matches tab makes of the database, and the whole of what stands between
 * `get_deck` (issue #70) and a card on screen.
 *
 * There is deliberately no policy here. Who may be dealt to whom — self,
 * already-swiped, mutual "show me", blocks either way, active bans, approved
 * photos only — and in what order is decided inside `get_deck`, under ADR 0007,
 * where three of those rules ask questions no client JWT can ask. This module
 * carries the answer across two boundaries the database cannot cross on its own:
 * a private Storage object has to become a URL a browser may fetch, and snake_case
 * rows have to become the card type the client renders. Adding a rule here would
 * put it somewhere a hand-crafted call could skip.
 */

/**
 * A row exactly as `get_deck` returns it — the RPC's contract, declared once and
 * exported so the spec that asserts that contract at the PostgREST boundary
 * (`e2e/deck.spec.ts`) reads the same five columns this module does. Note what is
 * absent, in both places at once: gender.
 */
export type DeckRow = {
  id: string;
  display_name: string;
  delegation: string;
  sport: string;
  photo_path: string;
};

/**
 * How long a Deck card's photo URL stays valid, and why it is not the
 * `resolveProfilePhoto` window.
 *
 * A server-rendered card's URL is spent the instant the page paints, so two
 * minutes is generous for it. A Deck batch is the opposite: twenty cards are
 * signed when the batch is dealt but each image is fetched only when its card
 * SURFACES, which may be many minutes of browsing later — so a window sized for
 * "fetched immediately" would leave the tail of every batch pointing at expired
 * tokens. Same reasoning, and the same answer, as the Panel's queue, whose URLs
 * are also held open while a human works through them.
 *
 * Ten minutes: long enough to outlive a browsing session over a batch, short
 * enough that it is still minutes and not hours for a bearer token to a private
 * object. It is a bound, not a guarantee — an athlete who leaves the tab open for
 * longer and comes back to it falls back to the neutral placeholder rather than to
 * a broken image, which is the Deck's own belt (see `Deck.tsx`).
 */
const DECK_URL_TTL_SECONDS = 600;

/**
 * Whether this athlete's Deck is open to them — spec #69's photo gate, which cuts
 * both ways: an approved photo is what lets an athlete appear in other people's
 * Decks and what lets them swipe through their own.
 *
 * `get_deck` already enforces this half (an athlete without one is dealt an empty
 * batch, not an error), so this read decides only WHICH STATE THE PAGE IS IN: the
 * unlock state that names what is missing and links to Perfil, or the Deck. The
 * three not-approved states — none, pending, rejected — are one case, because they
 * are one case to the athlete: the Deck is not open yet.
 *
 * A plain own-JWT read: `photo_state` lives on `profiles`, readable by every
 * signed-in athlete since issue #34, and this only ever asks about the caller.
 */
export async function isDeckUnlocked(
  supabase: SupabaseClient,
  userId: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("profiles")
    .select("photo_state")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw error;

  return data?.photo_state === "approved";
}

/**
 * One batch of cards for the calling athlete, ready to render.
 *
 * The RPC runs over the caller's own JWT — `get_deck` is SECURITY DEFINER so that
 * it may read what the caller cannot, and takes its subject from `auth.uid()`, so
 * the session in `supabase` is the whole authorization and there is no user id to
 * pass or to forge. The batch size is the function's, not a parameter: a
 * client-supplied limit would be a client-supplied page size over the one query
 * that reaches the whole athlete table.
 *
 * Then the photos. The bucket is private and has no client read policy, so the
 * path a card carries is unusable in a browser until it is signed; every card
 * `get_deck` deals is approved by construction, and that — the gate applied inside
 * the database, to every candidate — is what stands in for the per-viewer decision
 * `resolveProfilePhoto` makes in the general case. One round trip for the whole
 * batch, and a path that will not sign leaves that card's photo null rather than
 * failing the deal: the renderer draws the neutral placeholder, and the athlete
 * still gets their Deck.
 *
 * Errors from the RPC propagate. Unlike the activity stamp, which is a write
 * nobody waits on and quietly tolerates a database that predates its migration,
 * this IS the page: an empty Deck and a broken one must not look the same to the
 * athlete, and "no more athletes right now" is a claim this app should only make
 * when it is true.
 */
export async function dealDeck(supabase: SupabaseClient): Promise<DeckCard[]> {
  const { data, error } = await supabase.rpc("get_deck");
  if (error) throw error;

  const rows = (data ?? []) as DeckRow[];
  if (rows.length === 0) return [];

  const urls = await signPhotoUrls(
    rows.map((row) => row.photo_path),
    DECK_URL_TTL_SECONDS,
  );

  return rows.map((row) => {
    const url = urls.get(row.photo_path);
    return {
      id: row.id,
      displayName: row.display_name,
      delegation: row.delegation,
      sport: row.sport,
      // `pending` is false by construction: a Deck card is somebody else's photo,
      // and the only state in which anyone but its owner sees a photo is approved.
      photo: url ? { url, pending: false } : null,
    };
  });
}
