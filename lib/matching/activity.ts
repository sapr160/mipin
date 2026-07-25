import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isMissingFunction } from "@/lib/supabase/errors";

/**
 * The activity signal (issue #70, spec #69): the mark that says an athlete was
 * here, and the only input to the Deck's "active within 24 hours" tier.
 *
 * One function, because there is only one thing to do with it from the app's side.
 * Reading it is not the app's business at all — the deck consumes it inside
 * `get_deck` (ADR 0007), never through a client query, so no athlete can ever
 * assemble a "who is online" list from it.
 */

/**
 * Stamp the caller as active now, at most once per throttle window.
 *
 * Called from the Shell's admission gate, which is the one place that sees every
 * request an athlete makes: every logged-in surface is a Shell route, so the gate
 * is to "when were they last here" what it already is to "are they onboarded" and
 * "are they banned". A per-feature stamp would measure attention to that feature
 * instead, and would go stale the moment a tab stopped being visited.
 *
 * The throttle is the database's, not this function's — `touch_last_active` writes
 * only when the stored mark is older than the window (see the migration). That
 * matters more than it looks: it makes the throttle a property of the write rather
 * than of the caller, so two tabs racing on the same account cannot both stamp, and
 * no future caller can forget it. From here it is simply an unconditional call on
 * every request, which is why this function takes no decision of its own.
 *
 * Runs over the athlete's own JWT — the RPC is SECURITY DEFINER only so it can pass
 * the trigger that keeps this column out of client hands, and takes its subject
 * from `auth.uid()`, so the session in `supabase` is the whole authorization.
 *
 * Failure is deliberately quiet, in the one way it can be: a project that hasn't
 * had this migration pushed yet (ADR 0001/0003 — migrations are applied by hand,
 * separately from the deploy) is a no-op rather than a broken Shell, because a soft
 * ordering signal must never be the reason an athlete cannot open the app. Any
 * other error is a real fault and propagates, like every other read the gate makes.
 */
export async function touchLastActive(supabase: SupabaseClient): Promise<void> {
  const { error } = await supabase.rpc("touch_last_active");
  if (error && !isMissingFunction(error)) throw error;
}
