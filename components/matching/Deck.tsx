"use client";

import { startTransition, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { DeckNotice } from "@/components/matching/DeckNotice";
import { ProfileCard } from "@/components/profile/ProfileCard";
import {
  DECK_REFETCH_THRESHOLD,
  type DeckCard,
  freshCards,
} from "@/lib/matching/deck-card";

/**
 * The Deck (issue #71, spec #69, domain term "Deck"): the athlete cards, one at a
 * time, and the hand of cards behind them.
 *
 * The one thing that has to be a client component in this cluster, and only for
 * this reason: cards are dealt in batches of twenty and the athlete moves through
 * them one tap at a time, so a batch has to survive between taps and the next has
 * to arrive without a page load. Everything else about the Deck is server-side —
 * the page deals the first batch in its own render, so a card is on screen before
 * any JavaScript runs, and `dealMore` is a Server Action, so the rules stay where
 * `get_deck` put them (ADR 0007).
 *
 * The card is `ProfileCard`, the app's single renderer for an athlete's public
 * fields — the same component the Perfil tab draws the owner's own card with.
 * Delegation and sport arrive as stored codes and are resolved here, in the
 * reader's language, which is what lets cards already in hand re-render into the
 * other language when the athlete flips the toggle instead of being re-dealt.
 *
 * Browsing only, deliberately: the "next" button is the advance affordance Like
 * and Pass replace in the next issue, when advancing becomes a verdict. The hand,
 * the refetch and the exhaustion signal below are the parts that stay.
 */
export function Deck({
  initialCards,
  dealMore,
}: {
  initialCards: DeckCard[];
  dealMore: () => Promise<DeckCard[]>;
}) {
  const t = useTranslations("Matches");
  const locale = useLocale();

  /** The cards in hand, the one being looked at first. */
  const [hand, setHand] = useState<DeckCard[]>(initialCards);
  /**
   * Every athlete this Deck has dealt, spent or not — the hand's memory, and what
   * keeps a refetch from showing the same person twice. A ref rather than state
   * because nothing renders from it and every read happens inside the refetch, so
   * a re-render is never the right response to it changing.
   */
  const dealt = useRef(new Set(initialCards.map((card) => card.id)));
  /**
   * Whether the Deck has run out: a batch that brought back nobody this athlete
   * hadn't already been dealt. That is the only end-of-deck signal available while
   * the Deck is browse-only — an empty HAND just means the cards held are spent,
   * and nothing records a verdict yet, so a refetch deals the same people back.
   * Once Like and Pass ship, `get_deck` excludes whoever has been swiped and this
   * converges on the exact signal (a batch with no rows in it at all).
   */
  const [exhausted, setExhausted] = useState(initialCards.length === 0);
  /** A refetch is in flight; a second one would deal the same batch twice. */
  const refetching = useRef(false);
  /**
   * Cards whose photo the browser could not load — an object removed since the
   * batch was dealt, or a signed URL that outlived its window while the batch sat
   * in hand. They fall back to the neutral placeholder, which is the same fail-safe
   * `resolveProfilePhoto` applies to an un-signable object: the athlete loses one
   * picture, never the card and never the Deck.
   */
  const [unloadablePhotos, setUnloadablePhotos] = useState<ReadonlySet<string>>(
    new Set(),
  );

  useEffect(() => {
    if (exhausted || refetching.current) return;
    if (hand.length > DECK_REFETCH_THRESHOLD) return;

    // Asking while cards are still in hand is the point (spec #69: refetch at ≤3
    // remaining) — the batch lands before the athlete reaches the end of this one,
    // so the Deck never stops for the network.
    refetching.current = true;
    startTransition(async () => {
      try {
        const fresh = freshCards(await dealMore(), dealt.current);
        for (const card of fresh) dealt.current.add(card.id);
        if (fresh.length === 0) setExhausted(true);
        else setHand((held) => [...held, ...fresh]);
      } catch {
        // A failed refetch leaves the hand exactly as it was, and says nothing:
        // the athlete still has cards to look at, and the next advance asks again.
        // Claiming the Deck was empty because a request failed would be the one lie
        // this state is built to avoid.
      } finally {
        refetching.current = false;
      }
    });
  }, [hand.length, exhausted, dealMore]);

  const current = hand[0];

  if (!current) {
    return exhausted ? (
      <DeckNotice
        testId="deck-empty"
        title={t("emptyTitle")}
        body={t("emptyBody")}
      />
    ) : (
      // The hand emptied while a batch is still on the way — rare, since the
      // refetch starts three cards out, but "no more athletes" must never be shown
      // to an athlete who is about to be dealt more.
      <p
        data-testid="deck-loading"
        role="status"
        className="py-16 text-center text-zinc-500"
      >
        {t("loading")}
      </p>
    );
  }

  return (
    <div data-testid="deck" className="flex flex-col gap-4">
      <ProfileCard
        displayName={current.displayName}
        delegation={current.delegation}
        sport={current.sport}
        bio={null}
        locale={locale}
        photo={unloadablePhotos.has(current.id) ? null : current.photo}
        onPhotoError={() =>
          setUnloadablePhotos((failed) => new Set(failed).add(current.id))
        }
      />
      <button
        type="button"
        data-testid="deck-next"
        onClick={() => setHand((held) => held.slice(1))}
        className="self-center rounded-lg border border-zinc-300 px-6 py-2.5 text-base font-medium transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900"
      >
        {t("next")}
      </button>
    </div>
  );
}
