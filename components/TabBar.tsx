"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { useTabBadges } from "@/components/tab-badge/TabBadgeProvider";
import { TAB_HREF, TAB_KEYS } from "@/components/tab-badge/types";

/**
 * The four Tabs (spec #20 / domain "Tab"), rendered in canonical order from the
 * shared route map — the same map the provider resolves the open Tab from, so a
 * link and its mark-seen can never point at different routes. The bar is
 * bottom-fixed and full-width so every target sits in the thumb zone on mobile.
 * Each Tab renders its unread badge from the Tab-badge provider (spec #22).
 */
export function TabBar() {
  const t = useTranslations("Nav");
  const pathname = usePathname();
  const { counts } = useTabBadges();

  return (
    <nav
      aria-label={t("label")}
      className="fixed inset-x-0 bottom-0 z-10 flex border-t border-zinc-200 bg-background dark:border-zinc-800"
    >
      {TAB_KEYS.map((key) => {
        const href = TAB_HREF[key];
        const active = pathname === href;
        const count = counts[key] ?? 0;
        return (
          <Link
            key={key}
            href={href}
            aria-current={active ? "page" : undefined}
            className={`relative flex min-h-14 flex-1 items-center justify-center gap-1.5 px-2 py-2 text-sm transition-colors ${
              active
                ? "font-semibold text-foreground"
                : "text-zinc-500 hover:text-foreground"
            }`}
          >
            {t(key)}
            {count > 0 ? (
              <span
                aria-label={t("unread", { count })}
                className="inline-flex min-w-5 items-center justify-center rounded-full bg-red-600 px-1.5 text-xs font-semibold text-white"
              >
                {count}
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
