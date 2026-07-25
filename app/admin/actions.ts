"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ADMIN_PATH, ADMIN_REPORTS_PATH } from "@/lib/admin/panel";
import {
  approvePendingPhoto,
  rejectPendingPhoto,
  type ModerationOutcome,
  type ReviewedPhoto,
} from "@/lib/admin/photo-queue";
import { dismissOpenReport } from "@/lib/admin/report-queue";
import { requireAdmin } from "@/lib/auth/admin";

/**
 * The Panel's moderation acts (issues #59 and #60, spec #57), and the end of the
 * Supabase-dashboard stopgap: from here on nobody hand-edits a photo state.
 *
 * Each one calls `requireAdmin` FIRST. A Server Action runs no layout, so the
 * Panel's own gate does not cover these — ADR 0006 moved the failure point off RLS
 * onto exactly this check, and the service role behind it would happily do the
 * write for anyone who reached it. A request without privilege is redirected away
 * having touched nothing, whether it came from a stale page or from a hand-made
 * POST.
 *
 * What the forms supply is only WHICH item: for a photo, the owner's id and the
 * photo's stamp; for a Report, its id. None of it is a capability — each names a
 * row that must still be in the state the queue rendered it in, so a forged value
 * can only miss (`stale`), never resolve something that wasn't waiting. The Admin
 * is taken from the session and nowhere else.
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
  await requireAdmin();

  const reportId = formData.get("reportId");
  if (typeof reportId !== "string" || !reportId) {
    // Not a submission the rendered queue can produce. Nothing is applied, which
    // is precisely what the "that report moved on" notice says.
    redirect(`${ADMIN_REPORTS_PATH}?notice=stale`);
  }

  const outcome = await dismissOpenReport(reportId);

  revalidatePath(ADMIN_REPORTS_PATH, "layout");
  redirect(
    outcome === "applied"
      ? ADMIN_REPORTS_PATH
      : `${ADMIN_REPORTS_PATH}?notice=${outcome}`,
  );
}
