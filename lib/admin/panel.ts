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
 * What each tab has waiting. Hardcoded to zero in this cluster: the Panel shell
 * ships before the powers it frames, so nothing is wired to a query yet. Fotos
 * already HAS a source (`profiles.photo_state = 'pending'`, the hand-moderation
 * stopgap) — it just isn't counted here until the queue itself lands, so a
 * pending photo shows as 0 until then.
 *
 * These are plain state counts (photos pending / reports open), NOT the Shell's
 * Tab badge: that one counts events newer than a last-seen mark, which measures a
 * different thing (what the reader hasn't looked at, not what is outstanding).
 * The layout reads them server-side and hands them down, so wiring them up later
 * is a query here and nothing else.
 */
export const PENDING_COUNTS: Readonly<Record<AdminTabKey, number>> = {
  fotos: 0,
  reportes: 0,
};
