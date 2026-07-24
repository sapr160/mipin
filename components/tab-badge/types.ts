/**
 * The Tab-badge contract (spec #22 / domain "Tab badge"): the typed seam later
 * clusters plug real notification counts into. Each Tab registers a
 * count-fetcher (how many unread items it has) and a mark-seen action (clear
 * them). The Shell-owned provider fetches on load and on `visibilitychange`,
 * and the tab bar renders a badge for any non-zero count.
 *
 * Count-fetchers are still stubs (see `registry.ts`); the real ones arrive with
 * clusters 4 (Intercambios) and 6 (Matches). Mark-seen is real as of issue #38:
 * it persists the badged Tab's `*_seen_at` timestamp on the athlete's private
 * profile row.
 */

import { APP_HOME_PATH, PERFIL_PATH } from "@/lib/auth/routes";

/** One of the four bottom-bar destinations (domain "Tab"). */
export type TabKey = "pines" | "intercambios" | "matches" | "perfil";

/** Canonical tab order; the provider iterates this to fetch every count. */
export const TAB_KEYS: readonly TabKey[] = [
  "pines",
  "intercambios",
  "matches",
  "perfil",
];

/**
 * Each Tab's route. Slugs stay Spanish — one canonical URL per page (ADR 0002) —
 * while the labels translate. One map serves both directions: the tab bar renders
 * links from it, and the provider resolves the open Tab from the current path to
 * mark it seen, so a link and its mark-seen can't point at different routes. The
 * two Tabs the auth flow also routes to keep their canonical constants from
 * `lib/auth/routes.ts` rather than repeating the literal here.
 */
export const TAB_HREF: Readonly<Record<TabKey, string>> = {
  pines: APP_HOME_PATH,
  intercambios: "/intercambios",
  matches: "/matches",
  perfil: PERFIL_PATH,
};

/**
 * The Tabs that can carry a badge — the only two with unread events to report
 * (spec #29's Tab-badge decision, on #22's contract): Intercambios (proposal
 * received / accepted) and Matches (new match / consent reveal). These are
 * exactly the Tabs with a `*_seen_at` column, so they are the only ones mark-seen
 * accepts; Pines and Perfil register nothing.
 */
export const BADGED_TAB_KEYS = ["intercambios", "matches"] as const;

export type BadgedTabKey = (typeof BADGED_TAB_KEYS)[number];

export function isBadgedTab(tab: string): tab is BadgedTabKey {
  return (BADGED_TAB_KEYS as readonly string[]).includes(tab);
}

/** How many unread items a Tab has right now. */
export type CountFetcher = () => Promise<number>;

/** Mark a Tab's items seen — for a badged Tab, stamps its `*_seen_at` column. */
export type MarkSeen = () => Promise<void>;

export interface TabBadgeRegistration {
  fetchCount: CountFetcher;
  markSeen: MarkSeen;
}

/** A partial map of Tab → registration; unregistered tabs count as zero. */
export type TabBadgeRegistry = Partial<Record<TabKey, TabBadgeRegistration>>;

declare global {
  interface Window {
    /**
     * Test-injection seam (the browser boundary is the repo's only test seam,
     * spec #18). Playwright sets this via `addInitScript` to override the stub
     * registry with a fetcher that returns a real count, proving the
     * provider's behaviour without the not-yet-built cluster 4/6 fetchers.
     */
    __mipinTabBadges?: TabBadgeRegistry;
  }
}
