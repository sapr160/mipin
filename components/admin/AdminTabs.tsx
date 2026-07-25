"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ADMIN_TABS, type AdminPendingCounts } from "@/lib/admin/panel";

/**
 * The Panel's two tabs (Fotos · Reportes), each showing what it has waiting.
 * Client-side only for the active-tab highlight; the counts are computed on the
 * server and handed down, since they are database state, not view state.
 *
 * Deliberately not the Shell's `TabBar` reused or generalised: that one is
 * bottom-fixed, translated, and badged by unread-since-last-seen (a different
 * measure — see `AdminPendingCounts`). This is a plain top nav with plain counts,
 * in Spanish only. The shape rhymes; the meaning doesn't.
 */
export function AdminTabs({ counts }: { counts: AdminPendingCounts }) {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Secciones del panel"
      className="flex border-b border-zinc-200 dark:border-zinc-800"
    >
      {ADMIN_TABS.map(({ key, label, href }) => {
        const active = pathname === href;
        return (
          <Link
            key={key}
            href={href}
            data-testid={`admin-tab-${key}`}
            aria-current={active ? "page" : undefined}
            className={`flex min-h-12 flex-1 items-center justify-center gap-2 px-3 py-2 text-sm transition-colors ${
              active
                ? "border-b-2 border-foreground font-semibold text-foreground"
                : "text-zinc-500 hover:text-foreground"
            }`}
          >
            {label}
            <span
              data-testid={`admin-tab-count-${key}`}
              className="inline-flex min-w-5 items-center justify-center rounded-full bg-zinc-200 px-1.5 text-xs font-semibold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
            >
              {counts[key]}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
