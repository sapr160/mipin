import "server-only";
import { QUEUE_PAGE_SIZE } from "@/lib/admin/panel";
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
  const { data, error } = await createServiceClient()
    .from("reports")
    .update({ status: "dismissed", resolved_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "open")
    .select("id")
    .maybeSingle();
  if (error) throw error;

  return data ? "applied" : "stale";
}
