import { expect, test } from "@playwright/test";
import {
  DECK_REFETCH_THRESHOLD,
  type DeckCard,
  freshCards,
} from "@/lib/matching/deck-card";

/**
 * The pure rule the Deck's hand of cards keeps (issue #71), asserted directly like
 * `profile-photo.spec.ts` — no page, no database, no Storage. What lives here is
 * the single thing the client decides on its own: which cards of a freshly dealt
 * batch it has not already shown. Everything else about the Deck — who is
 * eligible, in what order, how many — is the database's (`get_deck`, issue #70)
 * and is asserted at the PostgREST boundary in `deck.spec.ts`.
 *
 * The rule matters most exactly now. Like/Pass land in the next issue, so nothing
 * records a verdict yet and a refetch re-deals the very same athletes; the hand's
 * own memory is the whole of what keeps a card from being shown twice, and a batch
 * with nothing fresh in it is how the client learns the Deck is exhausted.
 */

function card(id: string): DeckCard {
  return {
    id,
    displayName: `Athlete ${id}`,
    delegation: "DO",
    sport: "athletics",
    photo: null,
  };
}

function ids(cards: DeckCard[]): string[] {
  return cards.map((c) => c.id);
}

test.describe("freshCards", () => {
  test("keeps a batch nobody has been dealt yet, in the order dealt", () => {
    const batch = [card("a"), card("b"), card("c")];
    expect(ids(freshCards(batch, new Set()))).toEqual(["a", "b", "c"]);
  });

  test("drops the cards already dealt, keeping the rest", () => {
    const batch = [card("a"), card("b"), card("c")];
    expect(ids(freshCards(batch, new Set(["b"])))).toEqual(["a", "c"]);
  });

  test("returns nothing when the whole batch has already been dealt — the exhausted Deck", () => {
    // The signal the client acts on: with no swipe recorded yet, a refetch deals
    // the same athletes back, and "nothing fresh" is what "no more athletes right
    // now" is made of (spec #69 user story 12).
    const batch = [card("a"), card("b")];
    expect(freshCards(batch, new Set(["a", "b"]))).toEqual([]);
    expect(freshCards([], new Set())).toEqual([]);
  });

  test("deals an athlete once even if one batch names them twice", () => {
    // `get_deck` returns one row per athlete, so this cannot happen today. The
    // rule is here so that "a card is shown once" is a property of the hand
    // rather than a property of the query that happens to feed it.
    const batch = [card("a"), card("a"), card("b")];
    expect(ids(freshCards(batch, new Set()))).toEqual(["a", "b"]);
  });

  test("does not touch the set it was given", () => {
    // The caller owns its memory of what has been dealt: this function reports,
    // it does not record. Mutating the set here would make the rule's effect
    // depend on how many times it was called.
    const dealt = new Set(["a"]);
    freshCards([card("a"), card("b")], dealt);
    expect([...dealt]).toEqual(["a"]);
  });

  test("carries the whole card through untouched", () => {
    const only = card("a");
    expect(freshCards([only], new Set())[0]).toBe(only);
  });
});

test.describe("DECK_REFETCH_THRESHOLD", () => {
  test("asks for more while cards are still in hand", () => {
    // Spec #69 pins "refetch at ≤3 remaining": a positive number, so the request
    // is in flight while the athlete still has cards to look at, and smaller than
    // the batch, so one batch is not one refetch.
    expect(DECK_REFETCH_THRESHOLD).toBeGreaterThan(0);
    expect(DECK_REFETCH_THRESHOLD).toBe(3);
  });
});
