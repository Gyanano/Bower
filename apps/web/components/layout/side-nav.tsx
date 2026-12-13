"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { motion, useReducedMotion } from "motion/react";
import {
  Archive,
  CalendarDays,
  LayoutGrid,
  Puzzle,
  Settings2,
} from "lucide-react";
import type { CopyDictionary } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const sideItems = [
  {
    labelKey: "navArchive" as const,
    icon: Archive,
    href: "/inspirations",
    matchPath: "/inspirations",
    matchView: undefined,
  },
  {
    labelKey: "navCollections" as const,
    icon: LayoutGrid,
    href: "/inspirations?view=collections",
    matchPath: "/inspirations",
    matchView: "collections",
  },
  {
    labelKey: "navTimeline" as const,
    icon: CalendarDays,
    href: "/inspirations?view=timeline",
    matchPath: "/inspirations",
    matchView: "timeline",
  },
];

const NAV_SPRING = {
  type: "spring",
  stiffness: 500,
  damping: 40,
} as const;

export function SideNav({
  copy,
  isOpen,
  onOpenExtensionCenter,
}: {
  copy: CopyDictionary;
  isOpen: boolean;
  onOpenExtensionCenter?: () => void;
}) {
  const prefersReducedMotion = useReducedMotion();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const currentView = searchParams.get("view") ?? undefined;

  function isActive(item: (typeof sideItems)[number]) {
    if (item.matchView) {
      return pathname === item.matchPath && currentView === item.matchView;
    }
    if (item.matchPath === "/inspirations") {
      return pathname === "/inspirations" && !currentView;
    }
    return pathname.startsWith(item.matchPath);
  }

  return (
    <aside
      className={cn(
        "fixed inset-y-0 left-0 z-30 hidden w-[220px] border-r border-border bg-surface/95 backdrop-blur-md transition-transform duration-200 ease-out lg:flex",
        isOpen ? "translate-x-0" : "-translate-x-full pointer-events-none",
      )}
      aria-hidden={!isOpen}
    >
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Brand Header */}
        <div className="border-b border-border/70 px-4 py-3.5">
          <Link href="/inspirations" className="group flex items-center gap-3">
            <div className="relative flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-card shadow-xs">
              <Image
                src="/BowerLogo.png"
                alt="Bower"
                width={32}
                height={32}
                className="size-full object-cover"
              />
            </div>
            <div className="min-w-0">
              <p className="font-headline text-[15.5px] font-semibold tracking-tight text-foreground">
                {copy.appTitle}
              </p>
              <p className="truncate text-[11px] font-medium text-muted-foreground">
                {copy.brandSubtitle}
              </p>
            </div>
          </Link>
        </div>

        {/* Primary Workspace Views */}
        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain px-2.5 py-3.5">
          <p className="px-2.5 pb-1 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
            {copy.libraryLabel}
          </p>
          {sideItems.map((item) => {
            const active = isActive(item);
            const IconComponent = item.icon;
            return (
              <Link
                key={item.labelKey}
                href={item.href}
                className={cn(
                  "relative flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors",
                  active
                    ? "text-foreground"
                    : "text-muted-foreground hover:bg-accent/65 hover:text-foreground",
                )}
              >
                {active && (
                  <motion.span
                    layoutId="bower-side-nav-pill"
                    transition={prefersReducedMotion ? { duration: 0.01 } : NAV_SPRING}
                    className="absolute inset-0 -z-10 rounded-lg border border-border/80 bg-card shadow-xs dark:bg-surface-elevated"
                  />
                )}
                <span className="flex min-w-0 items-center gap-2.5">
                  <IconComponent
                    size={16}
                    strokeWidth={active ? 2.1 : 1.75}
                    className={active ? "text-primary" : undefined}
                  />
                  <span className="truncate">{copy[item.labelKey]}</span>
                </span>
              </Link>
            );
          })}
        </div>

        {/* Bottom Quick Actions & Settings */}
        <div className="space-y-1 border-t border-border/70 p-2.5">
          {onOpenExtensionCenter && (
            <button
              type="button"
              onClick={onOpenExtensionCenter}
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground"
            >
              <Puzzle size={16} strokeWidth={1.75} className="text-[#5856D6] dark:text-[#9F9DFF]" />
              <span className="truncate">{copy.extensionCenterButton}</span>
            </button>
          )}

          <Link
            href="/settings"
            className={cn(
              "relative flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors",
              pathname.startsWith("/settings")
                ? "text-foreground"
                : "text-muted-foreground hover:bg-accent/70 hover:text-foreground",
            )}
          >
            {pathname.startsWith("/settings") && (
              <motion.span
                layoutId="bower-side-nav-pill"
                transition={prefersReducedMotion ? { duration: 0.01 } : NAV_SPRING}
                className="absolute inset-0 -z-10 rounded-lg border border-border/80 bg-card shadow-xs dark:bg-surface-elevated"
              />
            )}
            <Settings2
              size={16}
              strokeWidth={pathname.startsWith("/settings") ? 2.1 : 1.75}
              className={pathname.startsWith("/settings") ? "text-primary" : undefined}
            />
            <span className="truncate">{copy.settings}</span>
          </Link>
        </div>
      </div>
    </aside>
  );
}
