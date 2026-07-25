import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { dealMoreCards } from "./actions";
import { Deck } from "@/components/matching/Deck";
import { DeckNotice } from "@/components/matching/DeckNotice";
import { MatchesSegments } from "@/components/matching/MatchesSegments";
import {
  MATCHES_SEGMENT_PARAM,
  segmentFromParam,
} from "@/components/matching/segments";
import { createClient } from "@/lib/supabase/server";
import { dealDeck, isDeckUnlocked } from "@/lib/matching/deck";
import { PERFIL_PATH, SIGN_IN_PATH } from "@/lib/auth/routes";

/**
 * The Matches tab (issue #71, spec #69) — the stub is gone. Deck-first, with the
 * match list as the second segment: an Onboarded athlete with an approved photo
 * lands on real athlete cards, and the tab is the app's living core rather than a
 * promise.
 *
 * Three states, and which one shows is decided here rather than inside the Deck,
 * because the difference between them is a fact about the ATHLETE and not about
 * the batch:
 *
 *   - approved photo → the Deck, with its first batch dealt in this render;
 *   - no approved photo (none, pending, or rejected) → the unlock state, naming
 *     what is missing and linking to Perfil;
 *   - the match-list segment → reachable in EVERY photo state, which is spec #69's
 *     photo gate exactly: a photo replacement pauses swiping and holds nothing
 *     else hostage. The Deck is gated; the tab is not.
 *
 * The first batch is dealt server-side so a card is on screen before any
 * JavaScript runs; every batch after it comes through `dealMoreCards`, the same
 * `dealDeck` behind a Server Action. Nothing is dealt for the list segment or for
 * a gated athlete — `get_deck` would return an empty batch to the latter anyway
 * (the rule lives in the database, ADR 0007), so skipping the call costs nothing
 * and asks nothing twice.
 *
 * The Shell layout has already admitted only Onboarded, unbanned athletes; this
 * page re-reads the session to deal their Deck, and would bounce an account
 * deleted mid-request.
 *
 * Forced dynamic: the session, the photo state, the batch and its signed photo
 * URLs are all per-request, and a signed URL is a bearer token that must never be
 * baked into a cached page.
 */
export const dynamic = "force-dynamic";

export default async function MatchesPage({
  searchParams,
}: {
  searchParams: Promise<{ [MATCHES_SEGMENT_PARAM]?: string }>;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(SIGN_IN_PATH);

  const params = await searchParams;
  const segment = segmentFromParam(params[MATCHES_SEGMENT_PARAM]);

  const unlocked =
    segment === "deck" && (await isDeckUnlocked(supabase, user.id));
  const cards = unlocked ? await dealDeck(supabase) : [];

  const t = await getTranslations("Matches");
  const nav = await getTranslations("Nav");

  return (
    <div className="flex flex-1 flex-col items-center px-6 py-8">
      <div className="flex w-full max-w-md flex-1 flex-col gap-6">
        <h1 className="text-2xl font-semibold tracking-tight">
          {nav("matches")}
        </h1>

        <MatchesSegments active={segment} />

        {segment === "list" ? (
          /* The match list itself belongs to a later issue; what this segment
             owes today is to BE REACHABLE — it is the half of the tab a photo
             gate must never close (spec #69 user story 10). */
          <p
            data-testid="match-list"
            className="rounded-2xl border border-zinc-200 px-6 py-16 text-center text-zinc-500 dark:border-zinc-800"
          >
            {t("listSoon")}
          </p>
        ) : unlocked ? (
          <Deck initialCards={cards} dealMore={dealMoreCards} />
        ) : (
          <DeckNotice
            testId="deck-locked"
            title={t("lockedTitle")}
            body={t("lockedBody")}
            action={
              <Link
                href={PERFIL_PATH}
                data-testid="deck-locked-perfil"
                className="rounded-lg bg-zinc-900 px-6 py-2.5 text-base font-medium text-white transition-colors hover:bg-zinc-700 dark:bg-white dark:text-zinc-900 dark:hover:bg-zinc-200"
              >
                {t("lockedLink")}
              </Link>
            }
          />
        )}
      </div>
    </div>
  );
}
