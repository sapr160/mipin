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
 * Fotos is live since issue #59 (`countPendingPhotos`). Reportes stays zero until
 * the reports table lands with the rest of cluster 5a; there is nothing to count
 * yet, and a tab that lies about having work is worse than one that says none.
 */
export type AdminPendingCounts = Record<AdminTabKey, number>;
