"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isBanned } from "@/lib/moderation/bans";
import {
  fileReport,
  parseReportSubmission,
  type ReportOutcome,
} from "@/lib/moderation/reports";
import { SIGN_IN_PATH } from "@/lib/auth/routes";

/**
 * Report another athlete (issue #60, spec #57 user story 12). It lives here
 * rather than in a route folder because no route owns it yet: the athlete-facing
 * button lands with cluster 6's Matches tab, since before swipe there is no
 * surface where one athlete sees another. This is the machinery it will call.
 *
 * The whole action is: establish WHO is asking, read the form, file it. The
 * reporter is taken from the verified session and nowhere else — no id is
 * accepted from the form — so however this endpoint is called it can only ever
 * file a Report in its own caller's name, and the RLS policy behind `fileReport`
 * says the same thing again in the database. A request without a session files
 * nothing and lands on sign-in.
 *
 * It returns its outcome instead of redirecting, unlike the app's other actions:
 * there is no page to return to yet, and the reporter's only need is to be told
 * their Report is on record. Nothing else comes back — no status, no id, no way
 * to look it up later — because a Report is write-only for the person who files
 * it (user story 13), and the reported user is never signalled at all (user story
 * 14).
 */
export async function submitReport(formData: FormData): Promise<ReportOutcome> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(SIGN_IN_PATH);

  // A banned athlete files nothing (issue #61). Not a redirect, because this
  // action has no page of its own to send anyone to — and `refused` is the same
  // thing every other rejection says here, so a stale tab learns no more from
  // being banned than it does from a target who just deleted their account.
  if (await isBanned(user.id)) return "refused";

  const parsed = parseReportSubmission(formData);
  if (!parsed.ok) return "refused";

  return fileReport(supabase, user.id, parsed.values);
}
