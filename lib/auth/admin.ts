import "server-only";
import { redirect } from "next/navigation";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { isMissingTable } from "@/lib/supabase/errors";
import { APP_HOME_PATH, SIGN_IN_PATH } from "@/lib/auth/routes";

/**
 * Whether the user is an Admin — has a row in `admins`, which is the whole of the
 * privilege (ADR 0006). Read with the CALLER'S own client, not the service role:
 * the table's one client policy is a self-only SELECT, written precisely so a
 * session can answer "am I an Admin?" about itself and nothing else. Passing
 * someone else's id would return nothing, so this is only ever asked about the
 * session user.
 *
 * A not-yet-created table counts as "no", like `hasProfile`: migrations are pushed
 * by hand, separately from the deploy (ADR 0001/0003), and on a database that
 * predates this one the correct answer really is "nobody is an Admin yet". That
 * fails closed — the window can bounce the operator, never admit an athlete.
 * Any other error is a real fault and propagates.
 */
async function isAdmin(
  supabase: SupabaseClient,
  userId: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("admins")
    .select("user_id")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    if (isMissingTable(error)) return false;
    throw error;
  }

  return data !== null;
}

/**
 * The Panel's admission gate (issue #58): return the request's Admin, or redirect
 * away — no session → sign-in; a session without an `admins` row → into the app,
 * so the Panel is invisible to everyone it doesn't concern rather than announcing
 * itself with a 403.
 *
 * Deliberately not `requireOnboarded` plus an Admin check: the operator signs in
 * with a normal Google account and the privilege is the row, so onboarding state
 * is not this gate's business (a bounced non-Admin meets the Shell's own gate on
 * arrival). It is a twin of `requireOnboarded` in shape and not shared with it on
 * purpose: two gates with different rules that must be read independently.
 *
 * This is the single failure point ADR 0006 moved off RLS, so EVERY admin route
 * and Server Action must call it. The Panel layout calling it covers the pages
 * beneath it, but a Server Action runs no layout — when the moderation actions
 * land, each one calls this itself before touching the service role.
 */
export async function requireAdmin(): Promise<User> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(SIGN_IN_PATH);
  if (!(await isAdmin(supabase, user.id))) redirect(APP_HOME_PATH);
  return user;
}
