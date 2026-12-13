"use client";

import Image from "next/image";
import Link from "next/link";
import {
  Moon,
  PanelLeft,
  Plus,
  Search,
  Sun,
} from "lucide-react";
import type { CopyDictionary } from "@/lib/i18n";

export function TopNav({
  copy,
  theme,
  onToggleTheme,
  onOpenCommandPalette,
  onSearchClick,
  onUploadClick,
  isSidebarOpen,
  onSidebarToggle,
}: {
  copy: CopyDictionary;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  onOpenCommandPalette: () => void;
  onSearchClick?: () => void;
  onUploadClick?: () => void;
  isSidebarOpen: boolean;
  onSidebarToggle: () => void;
}) {
  return (
    <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-2 border-b border-border bg-background/92 px-4 backdrop-blur-md sm:px-6 lg:px-8">
      {/* Left: Borderless Sidebar Toggle + Mobile Brand */}
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={onSidebarToggle}
          aria-label={isSidebarOpen ? copy.hideSidebar : copy.showSidebar}
          title={isSidebarOpen ? copy.hideSidebar : copy.showSidebar}
          className="hidden size-8.5 cursor-pointer items-center justify-center rounded-xl border-0 bg-transparent text-muted-foreground shadow-none transition-colors duration-150 hover:bg-foreground/6 hover:text-foreground lg:inline-flex"
        >
          <PanelLeft size={16} strokeWidth={1.8} />
        </button>

        <Link href="/inspirations" className="flex items-center gap-2 lg:hidden">
          <Image
            src="/BowerLogo.png"
            alt="Bower"
            width={28}
            height={28}
            className="rounded-lg border border-border"
          />
          <span className="font-headline text-[15px] font-semibold tracking-tight text-foreground">
            {copy.appTitle}
          </span>
        </Link>
      </div>

      {/* Right: Search/Command + Theme Toggle + Import */}
      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          onClick={onSearchClick ?? onOpenCommandPalette}
          aria-label={copy.commandPaletteTrigger}
          className="hidden h-8.5 cursor-pointer items-center gap-2 rounded-full border border-border bg-card px-3 text-[12.5px] text-muted-foreground transition-colors duration-150 hover:border-border-strong hover:text-foreground sm:inline-flex"
        >
          <Search size={14} strokeWidth={1.9} />
          <span className="hidden max-w-[11rem] truncate md:inline">
            {copy.commandPaletteTrigger}
          </span>
          <kbd className="rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground">
            Ctrl K
          </kbd>
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={copy.themeToggle}
          title={theme === "dark" ? copy.themeLight : copy.themeDark}
          className="flex size-8.5 cursor-pointer items-center justify-center rounded-full border border-border bg-card text-foreground transition-colors duration-150 hover:border-border-strong hover:bg-muted"
        >
          {theme === "dark" ? (
            <Sun size={15} className="text-[#FFD60A]" />
          ) : (
            <Moon size={15} className="text-[#5856D6]" />
          )}
        </button>

        {onUploadClick ? (
          <button
            type="button"
            onClick={onUploadClick}
            aria-label={copy.importShot}
            className="inline-flex h-8.5 cursor-pointer items-center gap-1.5 rounded-full bg-primary px-3 text-[12.5px] font-medium text-primary-foreground shadow-xs transition-colors duration-150 hover:bg-primary/90"
          >
            <Plus size={14} strokeWidth={2.2} />
            <span className="hidden sm:inline">{copy.importShot}</span>
          </button>
        ) : (
          <Link
            href="/upload"
            aria-label={copy.importShot}
            className="inline-flex h-8.5 items-center gap-1.5 rounded-full bg-primary px-3 text-[12.5px] font-medium text-primary-foreground shadow-xs transition-colors duration-150 hover:bg-primary/90"
          >
            <Plus size={14} strokeWidth={2.2} />
            <span className="hidden sm:inline">{copy.importShot}</span>
          </Link>
        )}
      </div>
    </header>
  );
}
