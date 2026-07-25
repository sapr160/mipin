import { TAB_HREF } from "@/components/tab-badge/types";

/**
 * The Matches tab's segment contract (issue #71, spec #69): which halves the tab
 * has, how a request names one, and where each one lives. Separate from the
 * control that draws them for the same reason `components/tab-badge/types.ts` is
 * separate from `TabBar` — the page reads this to decide what to render, the
 * component reads it to decide where to link, and one file naming both keeps a
 * link and the render it produces from ever pointing at different segments.
 *
 * The choice rides in the URL rather than in client state, like the Perfil delete
 * confirmation: a segment decides what the SERVER renders (the Deck needs a batch
 * dealt; the match list will need the athlete's matches), so a query parameter
 * makes each segment a plain server render that works before any JavaScript does.
 * The pathname is the same either way, which also keeps the Shell's tab-badge
 * machinery — it resolves the open Tab from the pathname — from reading a segment
 * switch as leaving the Tab.
 */

/** The query parameter that picks a segment. Spanish, like every slug (ADR 0002). */
export const MATCHES_SEGMENT_PARAM = "seccion";

/** Its one meaningful value; the Deck is the default and names nothing. */
export const MATCH_LIST_SEGMENT = "lista";

export type MatchesSegment = "deck" | "list";

/**
 * Which segment a request asked for. Anything unrecognised is the Deck, because
 * the tab is deck-first: a hand-typed or stale parameter should land an athlete on
 * the feature, not on an error.
 */
export function segmentFromParam(value: string | undefined): MatchesSegment {
  return value === MATCH_LIST_SEGMENT ? "list" : "deck";
}

/** The Deck is the bare tab URL — one canonical URL per page (ADR 0002). */
export const DECK_HREF = TAB_HREF.matches;
export const MATCH_LIST_HREF = `${TAB_HREF.matches}?${MATCHES_SEGMENT_PARAM}=${MATCH_LIST_SEGMENT}`;
