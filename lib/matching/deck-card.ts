import type { ProfilePhoto } from "@/lib/auth/profile-photo";

/**
 * The Deck's card, and the one rule the client keeps over the cards in hand
 * (issue #71, spec #69, domain term "Deck").
 *
 * Pure and framework-free — no session, no database, no Storage client — for the
 * same reason `profile-photo.ts` is: the server-only dealer that turns `get_deck`
 * rows into cards and the client component that holds and renders them both funnel
 * through this file, so the shape of a card and the rule for admitting one cannot
 * drift apart, and both can be asserted directly (e2e/deck-card.spec.ts).
 */

/**
 * One athlete as the Deck deals them — exactly what `get_deck` returns, with the
 * photo already resolved to something renderable.
 *
 * Note what is not here, and is not an oversight: gender. "Gender never displayed
 * on any card" (spec #69 user story 3) is enforced by the database function not
 * returning it and by this type having nowhere to put it, not by a renderer
 * choosing to leave it out.
 *
 * `delegation` and `sport` are the stored vocabulary CODES rather than names,
 * because the reader's language is decided where the card is drawn: one dealt
 * batch renders correctly in either language, and a batch already in hand does not
 * have to be re-dealt when the athlete flips the language toggle.
 *
 * `photo` is null only when an approved photo could not be signed (an upload that
 * never finished, an object since removed) — every card `get_deck` deals is
 * approved by construction. The renderer falls back to the neutral placeholder,
 * the same fail-safe `resolveProfilePhoto` takes, so a broken object costs one
 * picture rather than the whole Deck.
 */
export type DeckCard = {
  id: string;
  displayName: string;
  delegation: string;
  sport: string;
  photo: ProfilePhoto | null;
};

/**
 * How few cards may be left in hand before the client asks for another batch —
 * spec #69's pinned knob (batches of 20, refetch at ≤3 remaining), a tuning
 * number rather than a commitment.
 *
 * It is deliberately not zero: the request has to be in flight while the athlete
 * still has cards to look at, or a fast swiper meets an empty screen every twenty
 * cards. It is deliberately far below the batch size too, so one batch costs one
 * refetch rather than a fetch per card.
 */
export const DECK_REFETCH_THRESHOLD = 3;

/**
 * The cards in `batch` that have not been dealt to this athlete yet, in the order
 * the Deck dealt them.
 *
 * This is the client's whole share of the Deck's rules, and today it carries more
 * weight than it eventually will. Spec #69 says a refetch cannot deal duplicates
 * because `get_deck` excludes freshly-swiped athletes — but Like and Pass arrive
 * in the next issue, so nothing records a verdict yet and a refetch made now deals
 * back exactly the same people. Until then the caller's own memory is the whole of
 * what keeps a card from being shown twice; afterwards it is the belt to the
 * database's braces, and the same line also answers the question the client cannot
 * ask any other way — a batch with nothing fresh in it is as close as a browse-only
 * Deck can get to "exhausted", which is what "no more athletes right now" is made
 * of. (It is close, not exact: a batch is a random twenty of an unbounded pool, so
 * an all-seen batch is not strictly an empty pool. It becomes exact the moment
 * swiping ships and the database does the excluding.)
 *
 * It reports rather than records: the caller owns the set of what it has been
 * dealt, and this function never writes to it, so calling it twice with the same
 * arguments answers the same thing twice.
 */
export function freshCards(
  batch: readonly DeckCard[],
  dealt: ReadonlySet<string>,
): DeckCard[] {
  // A local copy, so a batch that named the same athlete twice yields one card.
  // `get_deck` returns one row per athlete and so cannot produce that, but "a card
  // is shown once" should be a property of the hand rather than of the query that
  // happens to feed it.
  const seen = new Set(dealt);
  const fresh: DeckCard[] = [];

  for (const card of batch) {
    if (seen.has(card.id)) continue;
    seen.add(card.id);
    fresh.push(card);
  }

  return fresh;
}
