import type { ReportReason } from "@/lib/moderation/reports";

/**
 * The admin panel's shape (issue #58, spec #57): its routes, its two tabs, and
 * their pending counts. One map, so a tab's link and the view it opens can't
 * drift apart — the same discipline `components/tab-badge/types.ts` applies to
 * the athlete Shell's tabs.
 *
 * Copy here is Spanish, hardcoded, and not in `messages/`: the Panel is
 * Spanish-only by decision (spec #57 — no translation effort on screens only the
 * Admin sees), so passing it through next-intl would imply an English half that
 * will never exist.
 */

/** The Panel's landing view: the photo queue. */
export const ADMIN_PATH = "/admin";
export const ADMIN_REPORTS_PATH = "/admin/reportes";

export type AdminTabKey = "fotos" | "reportes";

/** One tab: its key, the Spanish label on it, and the view it opens. */
export type AdminTab = {
  key: AdminTabKey;
  label: string;
  href: string;
};

/** Canonical tab order, left to right. */
export const ADMIN_TABS: readonly AdminTab[] = [
  { key: "fotos", label: "Fotos", href: ADMIN_PATH },
  { key: "reportes", label: "Reportes", href: ADMIN_REPORTS_PATH },
];

/**
 * What each tab has waiting — plain state counts (photos pending / reports open),
 * NOT the Shell's Tab badge: that one counts events newer than a last-seen mark,
 * which measures a different thing (what the reader hasn't looked at, not what is
 * outstanding). The layout reads them server-side per request and hands them down.
 *
 * Both are live: Fotos counts photos pending review (issue #59), Reportes counts
 * Reports still open (issue #60).
 */
export type AdminPendingCounts = Record<AdminTabKey, number>;

/**
 * How each canned reason reads in the Reportes queue. Panel copy, so it lives
 * with the Panel's other Spanish rather than beside the slugs it labels — the
 * athlete-facing wording is a different, bilingual thing and arrives with the
 * report button in cluster 6.
 *
 * `satisfies` ties the map to `ReportReason`, so a fifth reason cannot be added
 * to the vocabulary without giving the operator words for it.
 */
export const REPORT_REASON_LABELS = {
  "fake-scam": "Perfil falso o estafa",
  "inappropriate-content": "Contenido inapropiado",
  harassment: "Acoso",
  other: "Otro",
} satisfies Record<ReportReason, string>;

// Built from the labels themselves, and the import above is type-only, so this
// module carries NO runtime dependency on lib/moderation/reports.ts. That matters
// here and nowhere else in the Panel: `AdminTabs` is a Client Component and
// imports this file, so a runtime edge would drag `fileReport` — a data-access
// function — into the browser bundle behind it.
const labelByReason = new Map<string, string>(
  Object.entries(REPORT_REASON_LABELS),
);

/**
 * The words for a STORED reason code — the queue reads whatever the database
 * holds, not a value the type system has already narrowed. A code with no label
 * (one retired after rows were written under it) renders as itself rather than as
 * a blank, the same fallback the profile card makes for a retired delegation.
 */
export function reportReasonLabel(reason: string): string {
  return labelByReason.get(reason) ?? reason;
}

/**
 * How many items one render of a queue shows. The tab's count above it stays the
 * true total, so a longer queue is visible as a number and worked off in batches;
 * the view says so when it is showing a capped page, since a silent cap would read
 * as "that's all of it". Mobile-first means never building a page of 400
 * full-size images.
 *
 * Here rather than beside the query it bounds because it is a decision about the
 * VIEW, and because this module is the one both the server and the Panel's client
 * components can import (the queue's data layer is `server-only`).
 */
export const QUEUE_PAGE_SIZE = 50;

/**
 * How much the Admin may write on a ban — the only free text anywhere in
 * moderation, since reports are canned by design. Enough for a sentence about why
 * someone is out, and capped because the note lands on an append-only row that
 * nothing will ever edit.
 *
 * Here rather than beside the action that trims it because the input and the trim
 * have to agree, and a `"use server"` module may export nothing but async
 * functions — so this is the only file both the form and the action can share it
 * from.
 */
export const BAN_NOTE_MAX = 200;
