import { dismissReport } from "../actions";
import { QueueNotice } from "@/components/admin/QueueNotice";
import { QUEUE_PAGE_SIZE, reportReasonLabel } from "@/lib/admin/panel";
import {
  listOpenReports,
  type OpenReport,
  type ResolutionOutcome,
} from "@/lib/admin/report-queue";

/**
 * The Reportes tab — the open-Reports queue (issue #60, spec #57). Who reported
 * whom, why, and when, newest-first, because a report queue is a feed of trouble
 * and the freshest problem is the one still happening.
 *
 * One act in this cluster: Descartar, which takes a Report out of the queue while
 * leaving it on the record. Acting on one — banning the target, and marking the
 * Report actioned — arrives with the bans table.
 *
 * Copy is hardcoded Spanish, like the rest of the Panel, and there is no client
 * JS: the act is a Server Action form that re-renders this page, the same
 * all-server pattern the Fotos tab uses. Forced dynamic — the queue and its count
 * are read per request, and a cached moderation queue would be a bug.
 */
export const dynamic = "force-dynamic";

/**
 * What the Panel says when an act did not go through cleanly. Keyed by the
 * outcomes of `lib/admin/report-queue.ts` — `satisfies` ties the keys to that
 * union, so words can only ever be written for an outcome that exists (a typo, or
 * one since retired, fails to compile). It is `Partial` because `applied` needs no
 * words, which is also why it cannot force a NEW outcome to be given any: adding
 * one that should speak and forgetting to is a gap this type does not close.
 *
 * Anything else in the URL is ignored, so a hand-typed `?notice=` can't put words
 * on the operator's screen either.
 */
const NOTICES = {
  stale:
    "No se descartó nada: ese reporte ya no estaba abierto. Vuelve a revisar la lista.",
} satisfies Partial<Record<ResolutionOutcome, string>>;

/**
 * How a filing date reads to the operator. Pinned to Santo Domingo rather than
 * left to the server's zone (Vercel runs in UTC): the Admin is at the Games, and
 * "3:40 a.m." against an evening complaint would be a small lie on an audit trail.
 */
const FILED_AT = new Intl.DateTimeFormat("es-DO", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "America/Santo_Domingo",
});

export default async function AdminReportesPage({
  searchParams,
}: {
  searchParams: Promise<{ notice?: string }>;
}) {
  const queue = await listOpenReports();
  const { notice } = await searchParams;
  const message =
    notice && notice in NOTICES
      ? NOTICES[notice as keyof typeof NOTICES]
      : undefined;

  return (
    <section className="flex flex-col gap-5">
      <h1 className="text-2xl font-semibold tracking-tight">Reportes</h1>

      <QueueNotice message={message} testId="admin-report-notice" />

      {/* A capped page says so: the count on the tab is the true total, and a
          silent cut-off would read as "that's all of it". */}
      {queue.length === QUEUE_PAGE_SIZE && (
        <p
          data-testid="admin-report-queue-truncated"
          className="text-sm text-zinc-500"
        >
          Se muestran los {QUEUE_PAGE_SIZE} más recientes; el número de la
          pestaña es el total.
        </p>
      )}

      {queue.length === 0 ? (
        <p data-testid="admin-report-queue-empty" className="text-zinc-500">
          No hay reportes abiertos.
        </p>
      ) : (
        <ul data-testid="admin-report-queue" className="flex flex-col gap-4">
          {queue.map((report) => (
            <OpenReportItem key={report.id} report={report} />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * One open Report. The two names are the row's snapshots, so this reads the same
 * after either party deletes their account (ADR 0004) — which is the whole point
 * of keeping them.
 *
 * The date is rendered twice over: as words for the operator, and in the `time`
 * element's machine-readable `datetime`, which is the stored instant unmangled by
 * any locale or zone.
 *
 * The form carries the Report's id and nothing else. It is not a capability — the
 * act only touches a Report that is still open (see `dismissOpenReport`), so a
 * forged id can only miss.
 */
function OpenReportItem({ report }: { report: OpenReport }) {
  return (
    <li
      data-testid="admin-report-item"
      data-report={report.id}
      className="flex flex-col gap-3 rounded-2xl border border-zinc-200 p-4 dark:border-zinc-800"
    >
      <div className="flex flex-col gap-1">
        <p className="text-base">
          <span className="font-semibold">{report.reporterName}</span>
          <span className="text-zinc-500"> reportó a </span>
          <span className="font-semibold">{report.targetName}</span>
        </p>
        <p className="text-sm font-medium">{reportReasonLabel(report.reason)}</p>
        <time
          data-testid="admin-report-date"
          dateTime={report.createdAt}
          className="text-sm text-zinc-500"
        >
          {FILED_AT.format(new Date(report.createdAt))}
        </time>
      </div>

      <form action={dismissReport}>
        <input type="hidden" name="reportId" value={report.id} />
        <button
          type="submit"
          data-testid="admin-report-dismiss"
          className="min-h-12 w-full rounded-lg border border-zinc-300 px-4 text-base font-medium transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900"
        >
          Descartar
        </button>
      </form>
    </li>
  );
}
