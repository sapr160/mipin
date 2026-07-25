"use server";

import { createClient } from "@/lib/supabase/server";
import type { DeckCard } from "@/lib/matching/deck-card";
import { dealDeck } from "@/lib/matching/deck";

/**
 * Deal the calling athlete another batch of Deck cards (issue #71, spec #69) —
 * the refetch the client makes when the cards in hand run low.
 *
 * The page deals the first batch itself, in its own server render, so the athlete
 * has a card before any JavaScript runs; this exists for every batch after that,
 * because "keep swiping" must not cost a page load. Both go through the same
 * `dealDeck`, so the cards the refetch brings are dealt by the same rules, in the
 * same order, with photo URLs signed the same way, as the ones already in hand.
 *
 * A server action is reachable by anything that can POST, so nothing here trusts
 * the caller. No athlete id is accepted — `get_deck` takes its subject from
 * `auth.uid()`, and every exclusion the Deck makes is inside that function (ADR
 * 0007) — so this endpoint can only ever deal the session's own Deck, and can
 * never be made to deal more, or other, than the tab shows.
 *
 * A request without a session deals nothing, silently, rather than redirecting:
 * this fires in the background from a page the athlete is already looking at, so a
 * redirect would hijack it, and the Shell's gate is what actually sends a signed-out
 * athlete to sign in on their next navigation. An athlete whose Deck is locked or
 * who is banned gets the same empty batch — from `get_deck` itself, which is where
 * both of those rules live.
 */
export async function dealMoreCards(): Promise<DeckCard[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];

  return dealDeck(supabase);
}
