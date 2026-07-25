"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { purgeAccount } from "@/lib/auth/account";
import {
  APP_HOME_PATH,
  LANDING_PATH,
  ONBOARDING_PATH,
  PERFIL_PATH,
  SIGN_IN_PATH,
} from "@/lib/auth/routes";

/**
 * Which screen the confirmation was pressed on — Perfil, the Age wall of an
 * account that never got a profile (issue #50), or the Suspension wall of a banned
 * athlete (issue #61). It selects nothing but where a failed deletion returns to;
 * see `FAILURE_PATH`.
 */
export type DeleteOrigin = "perfil" | "wall" | "suspension";

/**
 * Where a failed deletion re-renders, per origin. Deletion is retryable by
 * construction (see `purgeAccount`), so each lands back on the screen that offers
 * the affordance rather than on an error page — Perfil still on its confirmation
 * step, with the generic notice; onboarding, where the layout re-renders the Age
 * wall; the app, where the Shell layout re-renders the Suspension wall.
 *
 * Neither wall carries a notice: both are rendered by a layout, which gets no
 * `searchParams` to read one from. A walled athlete therefore sees the wall again,
 * with the deletion still on offer, which is the retry the notice would have asked
 * for. The two walls need separate entries because they are two different layouts:
 * sending a banned athlete to onboarding would bounce them through a route their
 * (onboarded) account cannot open, and sending a walled one into the app would do
 * the same in reverse.
 */
const FAILURE_PATH: Record<DeleteOrigin, string> = {
  perfil: `${PERFIL_PATH}?confirmDelete=1&deleteError=1`,
  wall: ONBOARDING_PATH,
  suspension: APP_HOME_PATH,
};

/**
 * Self-serve account deletion (issue #37), submitted from the confirmation step
 * in Perfil and — since issue #50 — from the Age wall. It lives here rather than
 * in a route folder because two surfaces share it, exactly like `signOut`. The
 * whole action is: establish WHO is asking, then delete exactly them.
 *
 * The id comes from the verified session and nowhere else — no id is accepted
 * from the form — so however this endpoint is called it can only ever delete its
 * own caller; a request without a session deletes nothing and lands on sign-in.
 * The form's only say is `origin`, which picks between two fixed in-app paths for
 * the failure case and can't name a destination of its own.
 *
 * `purgeAccount` then does the destructive half with the service role (Storage
 * purge + `auth.admin.deleteUser`, the cascade behind it), which is why that
 * module is `server-only`. Nothing about it assumes a profile: a walled account
 * has none, and purging a folder that was never written is a no-op — which is
 * what lets the wall reuse this action unchanged.
 *
 * On success the cookies are cleared (the session's user no longer exists, so
 * this only tidies up the browser) and the now-account-less visitor lands on the
 * Landing.
 */
export async function deleteAccount(formData: FormData): Promise<void> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(SIGN_IN_PATH);

  // `Object.hasOwn`, not `in`: `in` walks the prototype chain, so a hand-made
  // `origin=constructor` would pass and hand `redirect` a function.
  const origin = formData.get("origin");
  const failurePath =
    typeof origin === "string" && Object.hasOwn(FAILURE_PATH, origin)
      ? FAILURE_PATH[origin as DeleteOrigin]
      : FAILURE_PATH.perfil;

  try {
    await purgeAccount(user.id);
  } catch {
    redirect(failurePath);
  }

  // Past this point the account is gone, so nothing may fail the request: the
  // sign-out only tidies the browser's cookies (they name a user that no longer
  // exists, and every gate re-checks the session against the server anyway), and
  // an athlete who just deleted their account must not land on an error page.
  try {
    await supabase.auth.signOut();
  } catch {
    // Ignored deliberately — see above.
  }
  redirect(LANDING_PATH);
}
