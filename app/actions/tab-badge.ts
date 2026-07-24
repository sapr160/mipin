"use server";

import { createClient } from "@/lib/supabase/server";
import { isBadgedTab, type TabKey } from "@/components/tab-badge/types";

/**
 * Mark a Tab seen (issue #38, spec #29 / domain "Tab badge") — the persistence
 * half of the Tab-badge registry seam, called when an athlete opens a badged Tab.
 * It stamps that Tab's `*_seen_at` column on the caller's private profile row, so
 * the count-fetchers clusters 4 and 6 bring only have to count events newer than
 * the mark.
 *
 * A server action is reachable by anything that can POST, so nothing here trusts
 * the caller:
 *   - only the two badged Tabs have a column, and any other value is ignored (the
 *     database refuses it too — `mark_tab_seen` raises);
 *   - no session means nothing to mark, and silently: this fires in the background
 *     on navigation, so a signed-out caller gets a no-op, not a redirect that
 *     would hijack the page;
 *   - `mark_tab_seen` takes no user id — it writes `auth.uid()`'s row under RLS,
 *     so one athlete can never clear another's badge.
 */
export async function markTabSeen(tab: TabKey): Promise<void> {
  if (!isBadgedTab(tab)) return;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return;

  const { error } = await supabase.rpc("mark_tab_seen", { p_tab: tab });
  if (error) throw error;
}
