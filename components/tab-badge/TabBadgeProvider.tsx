"use client";

import { usePathname } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { registrationFor } from "@/components/tab-badge/registry";
import { TAB_HREF, type TabKey, TAB_KEYS } from "@/components/tab-badge/types";

type Counts = Partial<Record<TabKey, number>>;

interface TabBadgeContextValue {
  /** Current unread count per Tab; absent or zero means no badge. */
  counts: Counts;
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

/**
 * The Tab the current route belongs to, or null outside the four Tabs. Matched
 * exactly, the same way the tab bar decides which Tab is `aria-current` — the
 * highlighted Tab and the marked-seen Tab should never disagree. All four Tabs
 * are leaf routes today; the first cluster to add one below a Tab
 * (`/intercambios/<id>`) has to widen both, together.
 */
function openTabFor(pathname: string): TabKey | null {
  return TAB_KEYS.find((tab) => TAB_HREF[tab] === pathname) ?? null;
}

/**
 * The Shell-owned Tab-badge provider (spec #22 / domain "Tab badge"). It fetches
 * every Tab's unread count on load, on `visibilitychange`, and when the athlete
 * moves between Tabs — no interval polling, no Supabase Realtime. The tab bar
 * reads the counts to render badges. Counts survive tab navigation because the
 * Shell layout (and thus this provider) stays mounted across the four Tabs, which
 * is also why moving between them is a fetch trigger at all: without it, counts
 * would go stale for a whole session of tab-hopping.
 *
 * Opening a Tab also marks it seen (issue #38), which is what makes the badge
 * clearing durable rather than a repaint.
 */
export function TabBadgeProvider({ children }: { children: React.ReactNode }) {
  const [counts, setCounts] = useState<Counts>({});
  const openTab = openTabFor(usePathname());
  /**
   * Which fetch is the current one. Fetchers are network calls, so a slow earlier
   * fetch can resolve after a later one (a Tab change, a refocus); without this
   * its stale counts would overwrite the fresh ones — including re-showing a
   * badge that was just marked seen.
   */
  const latestFetch = useRef(0);

  const refresh = useCallback(async () => {
    const fetchId = ++latestFetch.current;
    const entries = await Promise.all(
      TAB_KEYS.map(async (tab) => [tab, await countFor(tab)] as const),
    );
    if (fetchId !== latestFetch.current) return;
    setCounts(Object.fromEntries(entries));
  }, []);

  const markSeen = useCallback(async (tab: TabKey) => {
    // Clear the badge on screen first, then persist. The client end is
    // best-effort: a failed mark-seen must never break the Shell (same rule as a
    // broken fetcher), it just means the badge returns on the next fetch. The
    // failure isn't lost — the server action throws, so the fault lands in the
    // server logs where an operator sees it.
    setCounts((prev) => ({ ...prev, [tab]: 0 }));
    try {
      await registrationFor(tab)?.markSeen();
    } catch {
      // Swallowed deliberately; see above.
    }
  }, []);

  useEffect(() => {
    // Marking comes first and is awaited, so the fetch below can't read a count
    // the mark is about to zero and flash the badge back on for the Tab in front
    // of the athlete. An unbadged Tab registers nothing, so its mark is a no-op.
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
    <TabBadgeContext.Provider value={{ counts }}>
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
