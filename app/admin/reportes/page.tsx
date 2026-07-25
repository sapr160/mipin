import { banReported, dismissReport, unbanAthlete } from "../actions";
import { QueueNotice } from "@/components/admin/QueueNotice";
import {
  BAN_NOTE_MAX,
  QUEUE_PAGE_SIZE,
  reportReasonLabel,
} from "@/lib/admin/panel";
import {
  type ActionOutcome,
  listOpenReports,
  type OpenReport,
} from "@/lib/admin/report-queue";
import {
  type ActiveBan,
  listActiveBans,
  type LiftOutcome,
} from "@/lib/moderation/bans";

/**
 * The Reportes tab — the open-Reports queue (issue #60, spec #57) and, under it,
 * who is currently banned (issue #61). Who reported whom, why, and when,
 * newest-first, because a report queue is a feed of trouble and the freshest
 * problem is the one still happening.
 *
 * Two acts on a Report: Descartar takes it out of the queue while leaving it on
 * the record, and Expulsar bans the athlete it names and marks the Report actioned.
 * One act on a ban: Readmitir lifts it and restores the athlete.
 *
 * Bans live on this tab rather than on a third one because they are the same job:
 * every ban starts as a Report on this screen, and the appeal that lifts one
 * arrives by email rather than through the app, so the list has nothing waiting on
 * it and nothing to badge. It is a small standing list, not a queue.
 *
 * Copy is hardcoded Spanish, like the rest of the Panel, and there is no client
 * JS: every act is a Server Action form that re-renders this page, the same
 * all-server pattern the Fotos tab uses. Forced dynamic — the queue, the bans and
 * the tab's count are read per request, and a cached moderation queue would be a
 * bug.
 */
export const dynamic = "force-dynamic";

/**
 * What the Panel says when an act did not go through cleanly, or went through in a
 * way worth mentioning. Keyed by the outcomes of the two data modules —
 * `satisfies` ties the keys to those unions, so words can only ever be written for
 * an outcome that exists (a typo, or one since retired, fails to compile). Each map
 * is `Partial` because `applied` needs no words, which is also why it cannot force
 * a NEW outcome to be given any: adding one that should speak and forgetting to is
 * a gap this type does not close.
 *
 * The lift's outcomes are prefixed because both acts share one `?notice=` and both
 * can go stale over different things: a Report that was no longer open, and a ban
 * that was no longer in force. Anything else in the URL is ignored, so a hand-typed
 * `?notice=` can't put words on the operator's screen either.
 */
const REPORT_NOTICES = {
  stale:
    "No se aplicó nada: ese reporte ya no estaba abierto. Vuelve a revisar la lista.",
  "already-banned":
    "Ese atleta ya estaba expulsado, así que no se creó una segunda expulsión. El reporte quedó marcado como accionado.",
  gone: "No se expulsó a nadie: esa cuenta ya no existe. Descarta el reporte si no queda nada por hacer.",
  "banned-report-moved":
    "El atleta quedó expulsado, pero ese reporte ya lo había resuelto otra pestaña, así que no es el que quedó marcado como accionado.",
} satisfies Partial<Record<ActionOutcome, string>>;

const LIFT_NOTICES = {
  "lift-stale":
    "No se readmitió a nadie: esa expulsión ya no estaba activa. Vuelve a revisar la lista.",
} satisfies Partial<Record<`lift-${LiftOutcome}`, string>>;

const NOTICES = { ...REPORT_NOTICES, ...LIFT_NOTICES };

/**
 * How a date reads to the operator. Pinned to Santo Domingo rather than left to
 * the server's zone (Vercel runs in UTC): the Admin is at the Games, and "3:40
 * a.m." against an evening complaint would be a small lie on an audit trail.
 */
const STAMPED_AT = new Intl.DateTimeFormat("es-DO", {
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
  const bans = await listActiveBans();
  const { notice } = await searchParams;
  // `Object.hasOwn`, not `in`: `in` walks the prototype chain, so `?notice=
  // constructor` would pass the check and put a function on the operator's screen.
  const message =
    notice && Object.hasOwn(NOTICES, notice)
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

      <ActiveBans bans={bans} />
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
 * One form, two acts, like the Fotos queue's Aprobar/Rechazar pair: both carry the
 * Report's id and nothing else. It is not a capability — each act only touches a
 * Report that is still open (see `dismissOpenReport` / `actionOpenReport`), so a
 * forged id can only miss. Expulsar is the heavier of the two and is styled as
 * such, but it sits behind no confirmation: it is undone from the list below, which
 * is what keeping bans as history rather than as a flag buys.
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
          {STAMPED_AT.format(new Date(report.createdAt))}
        </time>
      </div>

      <form action={dismissReport} className="flex flex-col gap-3">
        <input type="hidden" name="reportId" value={report.id} />
        {/* The Admin's own words for the ban's record, and the only free text in
            the whole of moderation — reports are canned by design. Optional, and
            read only by Expulsar: Descartar submits it too and ignores it, which
            is the price of keeping both acts on one form and one tap apart. */}
        <input
          type="text"
          name="note"
          maxLength={BAN_NOTE_MAX}
          placeholder="Nota de la expulsión (opcional)"
          aria-label="Nota de la expulsión"
          data-testid="admin-report-ban-note"
          className="min-h-12 w-full rounded-lg border border-zinc-300 px-4 text-base placeholder:text-zinc-400 dark:border-zinc-700 dark:bg-transparent"
        />
        <div className="flex gap-3">
          <button
            type="submit"
            data-testid="admin-report-dismiss"
            className="min-h-12 flex-1 rounded-lg border border-zinc-300 px-4 text-base font-medium transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900"
          >
            Descartar
          </button>
          <button
            type="submit"
            formAction={banReported}
            data-testid="admin-report-ban"
            className="min-h-12 flex-1 rounded-lg border border-red-300 px-4 text-base font-medium text-red-700 transition-colors hover:bg-red-50 dark:border-red-500/40 dark:text-red-400 dark:hover:bg-red-500/10"
          >
            Expulsar
          </button>
        </div>
      </form>
    </li>
  );
}

/**
 * Who is currently out (issue #61). "Expulsión" for the act and "Readmitir" for
 * undoing it, deliberately not "suspender": suspension is the WALL's word, the one
 * the athlete reads, and the glossary keeps the two apart so that no screen asks
 * the Admin to do the thing the athlete is told happened to them.
 *
 * Empty is the normal state and says so, like both queues.
 */
function ActiveBans({ bans }: { bans: ActiveBan[] }) {
  return (
    <section className="mt-4 flex flex-col gap-4 border-t border-zinc-200 pt-6 dark:border-zinc-800">
      <h2 className="text-lg font-semibold tracking-tight">
        Expulsiones activas
      </h2>

      {bans.length === 0 ? (
        <p data-testid="admin-bans-empty" className="text-zinc-500">
          No hay expulsiones activas.
        </p>
      ) : (
        <ul data-testid="admin-bans" className="flex flex-col gap-4">
          {bans.map((ban) => (
            <ActiveBanItem key={ban.id} ban={ban} />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * One ban still in force: who, when, and the note the Panel wrote when it was
 * applied — which complaint it followed from. The name is the row's snapshot, so
 * this stays legible after the account is gone.
 *
 * A ban whose athlete deleted their account offers no Readmitir: there is nobody
 * left to restore. It is still listed rather than filtered out, because it is
 * evidence, and a list that quietly dropped it would be a smaller truth than the
 * table it reads from.
 */
function ActiveBanItem({ ban }: { ban: ActiveBan }) {
  return (
    <li
      data-testid="admin-ban-item"
      data-ban={ban.id}
      className="flex flex-col gap-3 rounded-2xl border border-zinc-200 p-4 dark:border-zinc-800"
    >
      <div className="flex flex-col gap-1">
        <p className="text-base font-semibold">{ban.userName}</p>
        {ban.note && <p className="text-sm text-zinc-500">{ban.note}</p>}
        <time
          data-testid="admin-ban-date"
          dateTime={ban.createdAt}
          className="text-sm text-zinc-500"
        >
          {STAMPED_AT.format(new Date(ban.createdAt))}
        </time>
      </div>

      {ban.userId ? (
        <form action={unbanAthlete}>
          <input type="hidden" name="banId" value={ban.id} />
          <button
            type="submit"
            data-testid="admin-ban-lift"
            className="min-h-12 w-full rounded-lg border border-zinc-300 px-4 text-base font-medium transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900"
          >
            Readmitir
          </button>
        </form>
      ) : (
        <p data-testid="admin-ban-orphan" className="text-sm text-zinc-500">
          Esa cuenta ya no existe.
        </p>
      )}
    </li>
  );
}
