import "server-only";
import { QUEUE_PAGE_SIZE, reportReasonLabel } from "@/lib/admin/panel";
import { banUser } from "@/lib/moderation/bans";
import { createServiceClient } from "@/lib/supabase/service";

/**
 * The open-Reports queue's data layer (issue #60, spec #57): what is waiting for
 * the Admin, and how a Report leaves the queue. Everything here runs as the
 * SERVICE ROLE, which for this table is not merely the Panel's convention (ADR
 * 0006) but its only possibility: `reports` grants clients exactly one verb,
 * INSERT, and revokes the other three outright, so no JWT can read or resolve a
 * Report at all — an Admin's own included.
 *
 * The service role bypasses RLS, so nothing in this file is protected by the
 * database — `requireAdmin` in the calling route or action is the whole gate (ADR
 * 0006). That is why this module takes no session and resolves no user: it can
 * only be reached from server code that has already established who is asking.
 */

/**
 * One Report waiting to be dealt with — the four facts of spec #57's user story
 * 15, and the id the Admin's act names it by. The names are the SNAPSHOTS the row
 * carries, not a join: they are what the row means, and they are all that is left
 * once either party deletes their account (ADR 0004).
 */
export type OpenReport = {
  id: string;
  reporterName: string;
  targetName: string;
  /** The stored reason code; the view resolves it to words. */
  reason: string;
  /** When it was filed, as stored — the view decides how to say it. */
  createdAt: string;
};

/**
 * How many Reports are open — the Reportes tab's count. Deliberately the exact
 * total rather than the length of the page below it.
 *
 * A missing column or table is a real fault here and propagates, unlike the Admin
 * gate's tolerance for a not-yet-created `admins` table: this feature ships with
 * its migration, and a Panel that quietly reported "0 open" because the schema is
 * behind would be worse than one that fails loudly at the operator.
 */
export async function countOpenReports(): Promise<number> {
  const { count, error } = await createServiceClient()
    .from("reports")
    .select("id", { count: "exact", head: true })
    .eq("status", "open");
  if (error) throw error;
  return count ?? 0;
}

/**
 * The queue itself: open Reports, newest-first — the opposite of the photo
 * queue's oldest-first, and for a different reason. A photo queue is a waiting
 * line, where being early must not cost you; a report queue is a feed of trouble,
 * where the freshest problem is the one still happening (spec #57 user story 15).
 */
export async function listOpenReports(): Promise<OpenReport[]> {
  const { data, error } = await createServiceClient()
    .from("reports")
    .select("id, reporter_name, target_name, reason, created_at")
    .eq("status", "open")
    .order("created_at", { ascending: false })
    .limit(QUEUE_PAGE_SIZE);
  if (error) throw error;

  return (data ?? []).map((row) => ({
    id: row.id,
    reporterName: row.reporter_name,
    targetName: row.target_name,
    reason: row.reason,
    createdAt: row.created_at,
  }));
}

/**
 * What resolving a Report did:
 *   - `applied` — it left the queue and is dated with what happened to it;
 *   - `stale`   — nothing was applied: that Report was no longer open (already
 *                 dismissed or actioned, in another tab or by another moderator).
 */
export type ResolutionOutcome = "applied" | "stale";

/**
 * Dismiss: the Report leaves the queue and stays on the record, dated (spec #57
 * user story 16 — "noise leaves the queue while remaining on record"). Nothing is
 * deleted here, and nothing ever will be: this table is evidence.
 *
 * `eq("status", "open")` is the whole guard, and it is what makes the act
 * idempotent in the only way that matters. A Report resolved since the page
 * rendered matches nothing, so the caller learns the decision is stale instead of
 * stamping a fresh resolution date over the one that recorded what actually
 * happened to it — the audit trail's version of the photo queue's stamp check.
 * One statement, so there is no window between checking and writing.
 *
 * The timestamp is the app server's clock rather than the database's `now()`,
 * which PostgREST has no way to send: the CHECK constraint pairing status with
 * `resolved_at` is what keeps the two consistent whoever writes them.
 */
export async function dismissOpenReport(
  id: string,
): Promise<ResolutionOutcome> {
  return resolveOpenReport(id, "dismissed");
}

/**
 * The one write both resolutions share: the Report leaves the queue, dated with
 * what happened to it. Everything said about `eq("status", "open")` above applies
 * to acting as much as to dismissing.
 */
async function resolveOpenReport(
  id: string,
  status: "dismissed" | "actioned",
): Promise<ResolutionOutcome> {
  const { data, error } = await createServiceClient()
    .from("reports")
    .update({ status, resolved_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "open")
    .select("id")
    .maybeSingle();
  if (error) throw error;

  return data ? "applied" : "stale";
}

/**
 * What acting on a Report did (issue #61):
 *   - `applied`        — the target is banned and the Report is marked actioned;
 *   - `already-banned` — the target was already out, so no second ban was written
 *                        (one active ban per account); the Report is still marked
 *                        actioned, because it did lead to this person being out;
 *   - `stale`          — that Report was no longer open; nothing was done;
 *   - `gone`           — the target deleted their account, so there is nobody left
 *                        to ban. The Report stays open, to be dismissed instead:
 *                        marking it actioned would put a consequence that never
 *                        happened on the audit trail;
 *   - `banned-report-moved` — the athlete IS banned, but the Report was resolved
 *                        from somewhere else between reading it and marking it, so
 *                        it is not the row that records this. Said out loud rather
 *                        than folded into `applied`, because "the ban happened and
 *                        the paperwork didn't" is the one outcome the Admin cannot
 *                        see for themselves: the Report is off the queue either way.
 *
 * Written as an extension of `ResolutionOutcome` rather than as its own four
 * strings, because it IS one: acting is dismissing plus a ban, and the page shows
 * both acts' refusals in one place. A new resolution outcome therefore reaches the
 * Panel's `satisfies` check through this union too.
 */
export type ActionOutcome =
  | ResolutionOutcome
  | "already-banned"
  | "gone"
  | "banned-report-moved";

/**
 * Act on a Report: ban the athlete it is about, and mark it actioned (spec #57
 * user story 17 — the audit trail links complaint to consequence). The Panel's
 * only path to a ban; there is no ban-anyone surface, because a ban is the answer
 * to a complaint and the complaint is what it has to be justified by.
 *
 * Two writes in two tables, in this order deliberately. The ban goes first, so a
 * failure between them leaves the Report OPEN with the athlete banned — which the
 * Admin resolves by pressing the same button again: the second ban is refused as a
 * duplicate (`already-banned`) and the Report is marked actioned. The reverse order
 * fails the other way, with a Report marked actioned and nobody banned, and no
 * screen left showing the problem.
 *
 * The read before them is what a `gone` target and a stale Report are recognised
 * by, and it is not a lock: between it and the ban, another tab could resolve the
 * Report. The ban still lands, which is right — the Admin looked at this complaint
 * and decided this person is out, and that decision is not undone by someone
 * dismissing the paperwork a moment earlier.
 */
export async function actionOpenReport(
  id: string,
  note: string | null = null,
): Promise<ActionOutcome> {
  const { data: report, error } = await createServiceClient()
    .from("reports")
    .select("target_id, reason")
    .eq("id", id)
    .eq("status", "open")
    .maybeSingle();
  if (error) throw error;

  if (!report) return "stale";
  if (!report.target_id) return "gone";

  // The note is the ban's provenance: which complaint it followed from, in the
  // Admin's own language, so a row read months later during an appeal still says
  // why it exists. The column is free-form and admin-only (the migration); this is
  // what the Panel has to write in it today, since acting on a Report is the only
  // way a ban is applied.
  const outcome = await banUser(report.target_id, banNote(id, report.reason, note));

  // The Report's own resolution can still miss — another tab may have resolved it
  // in the moment between the read above and here. The ban stands (it is the act
  // the Admin chose, and it is not undone by someone filing the paperwork first),
  // but the caller is told, because the queue looks identical either way.
  if ((await resolveOpenReport(id, "actioned")) === "stale") {
    return "banned-report-moved";
  }

  return outcome === "already" ? "already-banned" : "applied";
}

/**
 * What a ban records about itself, in the Admin's language (the note column is
 * theirs, and admin-only — see the migration). Always the provenance, so a row
 * read months later during an appeal says which complaint it answered; then
 * whatever the Admin typed, if they typed anything. Their words are appended
 * rather than substituted, so writing some cannot cost the audit trail its link
 * back to the Report.
 */
function banNote(
  reportId: string,
  reason: string,
  note: string | null,
): string {
  const provenance = `Reporte ${reportId} · ${reportReasonLabel(reason)}`;
  return note ? `${provenance} — ${note}` : provenance;
}
