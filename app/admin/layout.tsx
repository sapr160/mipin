import type { Metadata } from "next";
import Link from "next/link";
import { AdminTabs } from "@/components/admin/AdminTabs";
import { type AdminPendingCounts } from "@/lib/admin/panel";
import { countPendingPhotos } from "@/lib/admin/photo-queue";
import { countOpenReports } from "@/lib/admin/report-queue";
import { requireAdmin } from "@/lib/auth/admin";
import { APP_HOME_PATH } from "@/lib/auth/routes";

/**
 * The Panel's frame (issue #58, spec #57): its own route, outside the Shell's
 * `(shell)` route group — no Shell header, no tab bar, no Footer — so the Panel
 * is not reachable from the app and nothing an athlete sees ever hints at it.
 * Narrow and mobile-first, because the Admin moderates from a phone between
 * events.
 *
 * `lang="es"` pins the subtree to Spanish whatever the reader's app locale: the
 * Panel's copy is hardcoded Spanish (spec #57), so an English-locale operator
 * would otherwise get Spanish text under the root's `lang="en"`.
 *
 * The gate lives here, the Panel's single choke point, mirroring the Shell layout.
 * It covers every page beneath it; Server Actions run no layout, so each admin
 * action must call `requireAdmin` itself (ADR 0006).
 *
 * Forced dynamic so the session and `admins` reads happen per request rather than
 * being inlined at build time.
 */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "mipin · panel",
  robots: { index: false, follow: false },
};

export default async function AdminLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  await requireAdmin();

  // Counted after the gate, deliberately: both queues are read with the service
  // role (ADR 0006), so nothing here may run for a request that isn't an Admin's.
  // Assembled here rather than in `lib/admin/panel.ts` because that module is
  // imported by a Client Component, and these counts are service-role reads.
  // Concurrently — they are two independent round trips to the same database, and
  // the header renders no faster for having waited on them in turn.
  const [fotos, reportes] = await Promise.all([
    countPendingPhotos(),
    countOpenReports(),
  ]);
  const counts: AdminPendingCounts = { fotos, reportes };

  return (
    <div
      lang="es"
      data-testid="admin-panel"
      className="mx-auto flex min-h-full w-full max-w-2xl flex-1 flex-col"
    >
      <header className="flex items-center justify-between gap-3 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
        <Link href={APP_HOME_PATH} className="text-xl font-semibold tracking-tight">
          mipin <span className="font-normal text-zinc-500">· panel</span>
        </Link>
      </header>
      <AdminTabs counts={counts} />
      <main className="flex flex-1 flex-col px-4 py-6">{children}</main>
    </div>
  );
}
