import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Reports, the athlete's half (issue #60, spec #57, domain term "Report"): the
 * four canned reasons, the validator every submission passes through, and the
 * single insert that files one.
 *
 * No `server-only` guard here, unlike the Panel's queue: the reasons are the
 * vocabulary the athlete-facing report control renders from, and that control is
 * a Client Component landing with cluster 6's Matches tab. Nothing in this module
 * resolves a session or reaches for the service role — the caller supplies both
 * the client and the reporter, which is what keeps `fileReport` honest (see below).
 */

/**
 * The four reasons a Report may carry (spec #57 user story 12). Canned, so
 * flagging needs no free text in either language — and slugs, so the stored value
 * is the same in both. Mirrored by the `reason` CHECK constraint in the reports
 * migration; e2e/reports.spec.ts asserts the two lists still agree, since a
 * pushed migration is append-only (ADR 0001) and only a NEW one can widen it.
 *
 * The Panel's Spanish wording for each lives with the Panel's other copy, in
 * `lib/admin/panel.ts`; the athlete-facing labels are bilingual and arrive with
 * the button in cluster 6.
 */
export const REPORT_REASONS = [
  "fake-scam",
  "inappropriate-content",
  "harassment",
  "other",
] as const;

export type ReportReason = (typeof REPORT_REASONS)[number];

export function isReportReason(value: unknown): value is ReportReason {
  return (
    typeof value === "string" &&
    (REPORT_REASONS as readonly string[]).includes(value)
  );
}

/**
 * Everything a submission may say: who it is about, and which of the four
 * reasons. Deliberately not the reporter — that comes from the session, never
 * from the form (see `fileReport`).
 */
export type ReportSubmission = {
  targetId: string;
  reason: ReportReason;
};

export type ReportSubmissionResult =
  | { ok: true; values: ReportSubmission }
  | { ok: false };

/**
 * Validate a submitted Report, the twin of `parseProfileForm`: pure, no session,
 * no database, and the server action's only reading of the form. A missing
 * target, a blank one, or a reason outside the canned four fails the whole
 * submission — which is what keeps free text out of a feature whose entire point
 * is that flagging needs none.
 *
 * The target is checked for presence only, and passed on trimmed — the same
 * treatment `parseProfileForm` gives its text fields. Whether it names a real
 * athlete is the database's question (the snapshot trigger refuses one that
 * doesn't), and asking it twice would only put a second, drifting answer in the
 * way.
 */
export function parseReportSubmission(
  formData: FormData,
): ReportSubmissionResult {
  const targetId = formData.get("targetId");
  const reason = formData.get("reason");

  if (typeof targetId !== "string" || targetId.trim().length === 0) {
    return { ok: false };
  }
  if (!isReportReason(reason)) return { ok: false };

  return { ok: true, values: { targetId: targetId.trim(), reason } };
}

/**
 * What filing a Report did. Two values, because the reporter has no feedback loop
 * to receive a third: `submitted` (it is on record) or `refused` (it is not).
 * Which flavour of refusal it was — a target who deleted their account a moment
 * ago, a self-report, a database that said no — is deliberately not distinguished
 * here; the reporter is told the same generic thing either way (spec #57 user
 * story 13), and only the operator's logs would have used the difference.
 */
export type ReportOutcome = "submitted" | "refused";

/**
 * File a Report: one insert, over the CALLER'S OWN client. Not the service role,
 * deliberately — this is the one operation the reports table grants a client, and
 * routing it through the reporter's JWT is what puts the RLS policy
 * (`auth.uid() = reporter_id`) between a submission and the row. The action's
 * promise that the acting user is always the reporter is therefore the database's
 * promise too, and holds even if the action one day passes the wrong id.
 *
 * `reporterId` is a separate argument from `submission` for the same reason: the
 * submission is what the FORM said, and the form must have no way to say who is
 * reporting. The two can't be transposed — one is a string, the other an object.
 *
 * Nothing but the two facts is sent. The names, the opening status and the date
 * are the database's (the snapshot trigger), so no caller of this function —
 * including a future one written in a hurry — can put a name of its own choosing
 * on a piece of moderation evidence.
 *
 * Every failure is `refused` rather than thrown: a Report that didn't record must
 * not 500 the athlete's screen, the same call the photo upload makes when Storage
 * is having a bad day.
 */
export async function fileReport(
  supabase: SupabaseClient,
  reporterId: string,
  submission: ReportSubmission,
): Promise<ReportOutcome> {
  const { error } = await supabase.from("reports").insert({
    reporter_id: reporterId,
    target_id: submission.targetId,
    reason: submission.reason,
  });

  return error ? "refused" : "submitted";
}
