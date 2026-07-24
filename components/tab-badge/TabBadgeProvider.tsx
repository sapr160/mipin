"use client";

import { usePathname } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import { registrationFor } from "@/components/tab-badge/registry";
import { TAB_HREF, type TabKey, TAB_KEYS } from "@/components/tab-badge/types";

type Counts = Partial<Record<TabKey, number>>;

interface TabBadgeContextValue {
  /** Current unread count per Tab; absent or zero means no badge. */
  counts: Counts;
  /**
   * Clear a Tab's badge: zeroes the count locally, then runs its registered
   * mark-seen action (for a badged Tab, persisting its `*_seen_at` timestamp).
   * The provider itself calls this for whichever Tab is open; it stays on the
   * context for a feature that clears a badge from inside a Tab.
   */
  markSeen: (tab: TabKey) => Promise<void>;
}

const TabBadgeContext = createContext<TabBadgeContextValue | null>(null);

/** Fetch one Tab's count, defaulting to zero if its fetcher throws or is absent. */
async function countFor(tab: TabKey): Promise<number> {
  const registration = registrationFor(tab);
  if (!registration) return 0;
  try {
    return await registration.fetchCount();
  } catch {
    // A broken fetcher must never break the Shell — just show no badge.
    return 0;
  }
}

/** The Tab the current route belongs to, or null outside the four Tabs. */
function openTabFor(pathname: string): TabKey | null {
  return TAB_KEYS.find((tab) => TAB_HREF[tab] === pathname) ?? null;
}

/**
 * The Shell-owned Tab-badge provider (spec #22 / domain "Tab badge"). It fetches
 * every Tab's unread count on load and refetches when the tab becomes visible
 * again (`visibilitychange`) — no interval polling, no Supabase Realtime. The
 * tab bar reads the counts to render badges. Counts survive tab navigation
 * because the Shell layout (and thus this provider) stays mounted across the
 * four Tabs.
 */
export function TabBadgeProvider({ children }: { children: React.ReactNode }) {
  const [counts, setCounts] = useState<Counts>({});
  const openTab = openTabFor(usePathname());

  const refresh = useCallback(async () => {
    const entries = await Promise.all(
      TAB_KEYS.map(async (tab) => [tab, await countFor(tab)] as const),
    );
    setCounts(Object.fromEntries(entries));
  }, []);

  const markSeen = useCallback(async (tab: TabKey) => {
    // Clear the badge on screen first, then persist. The action is best-effort:
    // a failed mark-seen must never break the Shell (same rule as a broken
    // fetcher), it just means the badge comes back on the next fetch.
    setCounts((prev) => ({ ...prev, [tab]: 0 }));
    try {
      await registrationFor(tab)?.markSeen();
    } catch {
      // Swallowed deliberately; see above.
    }
  }, []);

  useEffect(() => {
    // Opening a Tab marks it seen (issue #38), then counts are fetched — in that
    // order and awaited, so the fetch can't race the write and re-show a badge
    // for what the athlete is looking at right now. Re-runs on every Tab change;
    // an unbadged Tab has nothing registered, so its mark-seen is a no-op.
    void (async () => {
      if (openTab) await markSeen(openTab);
      await refresh();
    })();

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () =>
      document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [openTab, markSeen, refresh]);

  return (
    <TabBadgeContext.Provider value={{ counts, markSeen }}>
      {children}
    </TabBadgeContext.Provider>
  );
}

export function useTabBadges(): TabBadgeContextValue {
  const value = useContext(TabBadgeContext);
  if (!value) {
    throw new Error("useTabBadges must be used within a TabBadgeProvider");
  }
  return value;
}
