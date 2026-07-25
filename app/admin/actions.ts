"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  ADMIN_PATH,
  ADMIN_REPORTS_PATH,
  BAN_NOTE_MAX,
} from "@/lib/admin/panel";
import {
  approvePendingPhoto,
  rejectPendingPhoto,
  type ModerationOutcome,
  type ReviewedPhoto,
} from "@/lib/admin/photo-queue";
import {
  actionOpenReport,
  type ActionOutcome,
  dismissOpenReport,
} from "@/lib/admin/report-queue";
import { requireAdmin } from "@/lib/auth/admin";
import { liftBan } from "@/lib/moderation/bans";

/**
 * The Panel's moderation acts (issues #59, #60 and #61, spec #57), and the end of
 * the Supabase-dashboard stopgap: from here on nobody hand-edits a photo state.
 *
 * Each one calls `requireAdmin` FIRST. A Server Action runs no layout, so the
 * Panel's own gate does not cover these — ADR 0006 moved the failure point off RLS
 * onto exactly this check, and the service role behind it would happily do the
 * write for anyone who reached it. A request without privilege is redirected away
 * having touched nothing, whether it came from a stale page or from a hand-made
 * POST.
 *
 * What the forms supply is only WHICH item: for a photo, the owner's id and the
 * photo's stamp; for a Report, its id; for a ban, its id. None of it is a
 * capability — each names a row that must still be in the state the queue rendered
 * it in, so a forged value can only miss (`stale`), never resolve something that
 * wasn't waiting. The Admin is taken from the session and nowhere else.
 */

/** Both acts have the same shape; only the verb differs. */
type Moderate = (photo: ReviewedPhoto) => Promise<ModerationOutcome>;

async function moderatePhoto(
  formData: FormData,
  act: Moderate,
): Promise<never> {
  await requireAdmin();

  const userId = formData.get("userId");
  const stamp = formData.get("stamp");
  if (
    typeof userId !== "string" ||
    typeof stamp !== "string" ||
    !userId ||
    !stamp
  ) {
    // Not a submission the rendered queue can produce. Nothing is applied, which
    // is precisely what the "that photo moved on" notice says.
    redirect(`${ADMIN_PATH}?notice=stale`);
  }

  const outcome = await act({ userId, stamp });

  // Both the queue and the tab's count are read per request, so the redirect
  // below re-renders them; this keeps the client's router cache from serving the
  // page the Admin just acted on.
  revalidatePath(ADMIN_PATH, "layout");
  redirect(outcome === "applied" ? ADMIN_PATH : `${ADMIN_PATH}?notice=${outcome}`);
}

/** Approve the reviewed photo: it goes live for every athlete, silently. */
export async function approvePhoto(formData: FormData): Promise<void> {
  await moderatePhoto(formData, approvePendingPhoto);
}

/** Reject the reviewed photo: its file is deleted and the owner may try again. */
export async function rejectPhoto(formData: FormData): Promise<void> {
  await moderatePhoto(formData, rejectPendingPhoto);
}

/**
 * The Reportes tab's one act (issue #60): dismiss a Report — it leaves the queue
 * and stays on the record. Nothing is told to either party; the reporter has no
 * feedback loop and the target was never signalled in the first place.
 *
 * Same shape as the photo acts above and for the same reasons: privilege first,
 * a malformed submission applies nothing, and the redirect re-renders both the
 * queue and the tab's count rather than letting the router serve back the page
 * the Admin just acted on.
 */
export async function dismissReport(formData: FormData): Promise<void> {
  await moderateReport(formData, dismissOpenReport);
}

/**
 * The Reportes tab's other act (issue #61): act on a Report by banning the athlete
 * it is about. From the moment this returns they see only the Suspension wall, on
 * every page, until an Admin lifts it — and the Report is marked actioned, so the
 * audit trail says which complaint the ban answered.
 *
 * Neither party is told anything, as everywhere else in moderation: the reporter
 * has no feedback loop, and the banned athlete learns it from the wall, which names
 * no accuser.
 */
export async function banReported(formData: FormData): Promise<void> {
  // The one thing a Panel form supplies that isn't an id: the Admin's own words
  // for the ban's record. Trimmed, capped and emptied-to-null here, since it is
  // the only free text anywhere in moderation and the row it lands on is
  // permanent. Deliberately not validated any harder than that — it is the
  // operator writing a note to their future self, not input to be parsed.
  const typed = formData.get("note");
  const note =
    typeof typed === "string" && typed.trim()
      ? typed.trim().slice(0, BAN_NOTE_MAX)
      : null;

  await moderateReport(formData, (reportId) =>
    actionOpenReport(reportId, note),
  );
}

/**
 * Both report acts have the same shape; only the verb differs. Typed on
 * `ActionOutcome` rather than made generic because it is the wider of the two
 * unions — dismissing can only ever answer with a subset of what acting can.
 * Named for the file's existing `moderatePhoto`, not for `resolveOpenReport` in
 * the data layer, which it would otherwise be one letter away from.
 */
type ModerateReport = (reportId: string) => Promise<ActionOutcome>;

async function moderateReport(
  formData: FormData,
  act: ModerateReport,
): Promise<never> {
  await requireAdmin();

  const reportId = formData.get("reportId");
  if (typeof reportId !== "string" || !reportId) {
    // Not a submission the rendered queue can produce. Nothing is applied, which
    // is precisely what the "that report moved on" notice says.
    redirect(`${ADMIN_REPORTS_PATH}?notice=stale`);
  }

  const outcome = await act(reportId);

  revalidatePath(ADMIN_REPORTS_PATH, "layout");
  redirect(
    outcome === "applied"
      ? ADMIN_REPORTS_PATH
      : `${ADMIN_REPORTS_PATH}?notice=${outcome}`,
  );
}

/**
 * Unban (issue #61, spec #57 user story 24): the ban is stamped as lifted and the
 * athlete is fully restored — their next request passes the Shell's gate like
 * anyone else's, with nothing to put back, because a ban never took anything away.
 * The row stays; this table is history.
 *
 * The form carries the ban's id and nothing else, and that is not a capability
 * either: the act only touches a ban that is still in force, so a forged id can
 * only miss. Its outcome is namespaced into the notice (`lift-…`) because this
 * page hosts two acts whose refusals mean different things — a Report that was no
 * longer open, and a ban that was no longer active.
 */
export async function unbanAthlete(formData: FormData): Promise<void> {
  await requireAdmin();

  const banId = formData.get("banId");
  if (typeof banId !== "string" || !banId) {
    redirect(`${ADMIN_REPORTS_PATH}?notice=lift-stale`);
  }

  const outcome = await liftBan(banId);

  revalidatePath(ADMIN_REPORTS_PATH, "layout");
  redirect(
    outcome === "applied"
      ? ADMIN_REPORTS_PATH
      : `${ADMIN_REPORTS_PATH}?notice=lift-${outcome}`,
  );
}
