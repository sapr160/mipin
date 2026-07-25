import Link from "next/link";
import { useTranslations } from "next-intl";
import {
  DECK_HREF,
  MATCH_LIST_HREF,
  type MatchesSegment,
} from "@/components/matching/segments";

/**
 * The control for the Matches tab's two halves (issue #71, spec #69): the Deck the
 * tab opens on, and the match list beside it. Not a new Tab — the Deck lives ON
 * Matches, deck-first, and the bottom bar keeps its four destinations.
 *
 * Two links rather than two buttons, because that is what they are: each segment
 * is a real URL a server render answers (see `segments.ts`), so this works with no
 * client JavaScript and a segment can be linked to, bookmarked and gone back from.
 */
export function MatchesSegments({ active }: { active: MatchesSegment }) {
  const t = useTranslations("Matches");

  const segments = [
    { key: "deck" as const, href: DECK_HREF, label: t("segmentDeck") },
    { key: "list" as const, href: MATCH_LIST_HREF, label: t("segmentList") },
  ];

  return (
    <div className="flex rounded-xl border border-zinc-200 p-1 dark:border-zinc-800">
      {segments.map((segment) => {
        const current = segment.key === active;
        return (
          <Link
            key={segment.key}
            href={segment.href}
            data-testid={`matches-segment-${segment.key}`}
            aria-current={current ? "page" : undefined}
            className={`flex-1 rounded-lg px-4 py-2 text-center text-sm font-medium transition-colors ${
              current
                ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900"
                : "text-zinc-500 hover:text-foreground"
            }`}
          >
            {segment.label}
          </Link>
        );
      })}
    </div>
  );
}
