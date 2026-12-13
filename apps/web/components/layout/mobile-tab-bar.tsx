"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Archive, CalendarDays, LayoutGrid, Settings2 } from "lucide-react";
import { cn } from "@/lib/utils";
import type { CopyDictionary } from "@/lib/i18n";

const tabItems = [
  { labelKey: "navArchive" as const, icon: Archive, href: "/inspirations", matchPath: "/inspirations", matchView: undefined },
  { labelKey: "navCollections" as const, icon: LayoutGrid, href: "/inspirations?view=collections", matchPath: "/inspirations", matchView: "collections" },
  { labelKey: "navTimeline" as const, icon: CalendarDays, href: "/inspirations?view=timeline", matchPath: "/inspirations", matchView: "timeline" },
  { labelKey: "settings" as const, icon: Settings2, href: "/settings", matchPath: "/settings", matchView: undefined },
];

export function MobileTabBar({ copy }: { copy: CopyDictionary }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const currentView = searchParams.get("view") ?? undefined;

  function isActive(item: (typeof tabItems)[number]) {
    if (item.matchView) {
      return pathname === item.matchPath && currentView === item.matchView;
    }
    if (item.matchPath === "/inspirations") {
      return pathname === "/inspirations" && !currentView;
    }
    return pathname.startsWith(item.matchPath);
  }

  return (
    <nav
      aria-label="Mobile Navigation"
      className="apple-glass apple-shadow-float fixed inset-x-3 bottom-3 z-40 flex h-16 items-center justify-around rounded-2xl px-2 lg:hidden"
    >
      {tabItems.map((item) => {
        const active = isActive(item);
        const IconComponent = item.icon;
        return (
          <Link
            key={item.labelKey}
            href={item.href}
            className={cn(
              "flex min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-xl py-1.5 transition-colors",
              active
                ? "bg-primary/10 text-primary"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <IconComponent size={19} strokeWidth={active ? 2.1 : 1.7} />
            <span className="max-w-full truncate px-1 text-[10.5px] font-medium tracking-tight">
              {copy[item.labelKey]}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
