import { markTabSeen } from "@/app/actions/tab-badge";
import {
  BADGED_TAB_KEYS,
  type TabBadgeRegistry,
  type TabKey,
} from "@/components/tab-badge/types";

/**
 * What this cluster registers: only the two badged Tabs (spec #22's contract,
 * spec #29's decision) — Pines and Perfil have no unread events, so they register
 * nothing and the provider treats them as zero.
 *
 * Their count-fetchers are still stubs returning zero, so production shows no
 * badges; cluster 4 replaces the Intercambios fetcher (proposal received /
 * accepted) and cluster 6 the Matches one (new match / consent reveal). Mark-seen,
 * though, is real as of issue #38: it persists the Tab's `*_seen_at` timestamp,
 * which is exactly what those fetchers will count events against.
 */
const shippedRegistry: TabBadgeRegistry = Object.fromEntries(
  BADGED_TAB_KEYS.map((key) => [
    key,
    { fetchCount: async () => 0, markSeen: () => markTabSeen(key) },
  ]),
);

/**
 * The registry actually read, resolved fresh on every lookup so a test-injected
 * override (`window.__mipinTabBadges`) takes effect immediately and per-tab.
 * Injected entries win over the shipped ones; untouched tabs keep theirs.
 */
function effectiveRegistry(): TabBadgeRegistry {
  const injected =
    typeof window !== "undefined" ? window.__mipinTabBadges : undefined;
  return { ...shippedRegistry, ...injected };
}

/** The one accessor the provider uses to fetch or mark-seen a single Tab. */
export function registrationFor(tab: TabKey) {
  return effectiveRegistry()[tab];
}
