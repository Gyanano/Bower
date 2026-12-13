"use client";

import { useEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import {
  ChevronLeft,
  ChevronRight,
  Columns3,
  LayoutGrid,
  Palette,
  Search,
  X,
} from "lucide-react";
import { SegmentedControl } from "@/components/smoothui/segmented-control";
import { cn } from "@/lib/utils";
import type { CopyDictionary } from "@/lib/i18n";

export type GalleryLayoutMode = "masonry" | "grid";

export function FilterBar({
  copy,
  boards,
  activeBoardId,
  onBoardSelect,
  status,
  onStatusChange,
  colors,
  activeColor,
  onColorSelect,
  searchQuery,
  onSearchQueryChange,
  layoutMode,
  onLayoutModeChange,
  totalCount,
  onResetFilters,
  hasActiveFilters,
}: {
  copy: CopyDictionary;
  boards: Array<{ id: string; name: string; count?: number }>;
  activeBoardId: string | null;
  onBoardSelect: (boardId: string | null) => void;
  status: "active" | "archived";
  onStatusChange: (status: "active" | "archived") => void;
  colors: string[];
  activeColor: string | null;
  onColorSelect: (hex: string | null) => void;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  layoutMode: GalleryLayoutMode;
  onLayoutModeChange: (mode: GalleryLayoutMode) => void;
  totalCount: number;
  onResetFilters: () => void;
  hasActiveFilters: boolean;
}) {
  const prefersReducedMotion = useReducedMotion();
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  useEffect(() => {
    const node = scrollerRef.current;
    if (!node) {
      return;
    }

    function updateScrollState() {
      const currentNode = scrollerRef.current;
      if (!currentNode) {
        return;
      }

      const maxScrollLeft = currentNode.scrollWidth - currentNode.clientWidth;
      setCanScrollLeft(currentNode.scrollLeft > 4);
      setCanScrollRight(maxScrollLeft - currentNode.scrollLeft > 4);
    }

    updateScrollState();
    node.addEventListener("scroll", updateScrollState, { passive: true });
    window.addEventListener("resize", updateScrollState);

    return () => {
      node.removeEventListener("scroll", updateScrollState);
      window.removeEventListener("resize", updateScrollState);
    };
  }, [boards]);

  return (
    <div className="mx-auto w-full max-w-[1600px] min-w-0 space-y-3 px-4 py-3 sm:px-6 lg:px-8">
      {/* Row 1: Board Pills + Search + Segmented Status + Layout */}
      <div className="flex min-w-0 flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        <div className="relative min-w-0 flex-1 overflow-hidden">
          <div
            ref={scrollerRef}
            className="hide-scrollbar relative isolate flex items-center gap-1.5 overflow-x-auto whitespace-nowrap py-0.5"
          >
            <button
              type="button"
              onClick={() => onBoardSelect(null)}
              className={cn(
                "relative shrink-0 cursor-pointer rounded-lg border px-3.5 py-1.5 text-[12.5px] font-medium transition-colors duration-150",
                !activeBoardId
                  ? "border-transparent text-primary-foreground"
                  : "border-border bg-card/85 text-muted-foreground hover:border-border-strong hover:text-foreground",
              )}
            >
              {!activeBoardId && (
                <motion.span
                  layoutId="filter-bar-board-pill"
                  transition={
                    prefersReducedMotion
                      ? { duration: 0.01 }
                      : { type: "spring", stiffness: 520, damping: 36 }
                  }
                  className="absolute inset-0 -z-10 rounded-lg bg-primary shadow-xs"
                />
              )}
              <span>{copy.filterAll}</span>
            </button>
            {boards.map((board) => {
              const isSelected = activeBoardId === board.id;
              return (
                <button
                  key={board.id}
                  type="button"
                  onClick={() => onBoardSelect(isSelected ? null : board.id)}
                  className={cn(
                    "relative inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-3.5 py-1.5 text-[12.5px] font-medium transition-colors duration-150",
                    isSelected
                      ? "border-transparent text-primary-foreground"
                      : "border-border bg-card/85 text-muted-foreground hover:border-border-strong hover:text-foreground",
                  )}
                >
                  {isSelected && (
                    <motion.span
                      layoutId="filter-bar-board-pill"
                      transition={
                        prefersReducedMotion
                          ? { duration: 0.01 }
                          : { type: "spring", stiffness: 520, damping: 36 }
                      }
                      className="absolute inset-0 -z-10 rounded-lg bg-primary shadow-xs"
                    />
                  )}
                  <span>{board.name}</span>
                  {typeof board.count === "number" && (
                    <span
                      className={cn(
                        "font-mono text-[10.5px] tabular-nums",
                        isSelected ? "text-white/85" : "text-muted-foreground/75",
                      )}
                    >
                      {board.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {canScrollLeft ? (
            <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center bg-gradient-to-r from-background via-background/90 to-transparent pr-5">
              <ChevronLeft size={15} strokeWidth={1.8} className="text-muted-foreground" />
            </div>
          ) : null}

          {canScrollRight ? (
            <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center gap-1 bg-gradient-to-l from-background via-background/90 to-transparent pl-7">
              <span className="hidden text-[10.5px] font-medium text-muted-foreground xl:inline">
                {copy.scrollHint}
              </span>
              <ChevronRight size={15} strokeWidth={1.8} className="text-muted-foreground" />
            </div>
          ) : null}
        </div>

        {/* Right Utility Strip */}
        <div className="flex min-w-0 flex-wrap items-center gap-2 shrink-0">
          {/* Quick Inline Filter Input */}
          <div className="relative flex min-w-[11rem] flex-1 items-center sm:w-52 sm:flex-initial">
            <Search
              size={14}
              className="pointer-events-none absolute left-3 text-muted-foreground"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(event) => onSearchQueryChange(event.target.value)}
              placeholder={copy.searchPlaceholder}
              className="h-8.5 w-full rounded-full border border-border bg-card pr-7 pl-8 text-[12.5px] text-foreground outline-none transition-colors duration-150 placeholder:text-muted-foreground focus:border-primary focus:apple-ring"
            />
            {searchQuery ? (
              <button
                type="button"
                onClick={() => onSearchQueryChange("")}
                aria-label={copy.clearFilters}
                className="absolute right-2 flex size-5 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:text-foreground"
              >
                <X size={12} />
              </button>
            ) : null}
          </div>

          <SegmentedControl<"active" | "archived">
            layoutId="archive-status-segment"
            size="sm"
            ariaLabel="Archive status"
            value={status}
            onValueChange={onStatusChange}
            options={[
              { value: "active", label: copy.active },
              { value: "archived", label: copy.archived },
            ]}
          />

          <SegmentedControl<GalleryLayoutMode>
            layoutId="archive-layout-segment"
            size="sm"
            ariaLabel="Gallery layout"
            value={layoutMode}
            onValueChange={onLayoutModeChange}
            options={[
              {
                value: "masonry",
                label: <span className="hidden sm:inline">{copy.layoutMasonry}</span>,
                icon: <Columns3 className="size-3.5" />,
              },
              {
                value: "grid",
                label: <span className="hidden sm:inline">{copy.layoutGrid}</span>,
                icon: <LayoutGrid className="size-3.5" />,
              },
            ]}
          />
        </div>
      </div>

      {/* Row 2: Extracted Color Swatch Filter Strip + Count */}
      {(colors.length > 0 || hasActiveFilters) && (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3.5 py-2">
          {colors.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-muted-foreground">
                <Palette className="size-3.5 text-primary" />
                <span>{copy.colorFilterLabel}</span>
              </span>

              <button
                type="button"
                onClick={() => onColorSelect(null)}
                className={cn(
                  "cursor-pointer rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors",
                  !activeColor
                    ? "bg-foreground text-background"
                    : "bg-muted text-muted-foreground hover:text-foreground",
                )}
              >
                {copy.colorFilterAll}
              </button>

              <div className="flex flex-wrap items-center gap-1.5">
                {colors.map((hex) => {
                  const isSelected = activeColor?.toLowerCase() === hex.toLowerCase();
                  return (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => onColorSelect(isSelected ? null : hex)}
                      title={hex.toUpperCase()}
                      aria-label={`${copy.colorFilterLabel} ${hex}`}
                      aria-pressed={isSelected}
                      className={cn(
                        "size-5.5 cursor-pointer rounded-full border border-black/15 transition-shadow duration-150 hover:ring-2 hover:ring-border-strong hover:ring-offset-1 dark:border-white/20",
                        isSelected &&
                          "ring-2 ring-primary ring-offset-2 ring-offset-background",
                      )}
                      style={{ backgroundColor: hex }}
                    />
                  );
                })}
              </div>
            </div>
          ) : (
            <div />
          )}

          <div className="flex items-center gap-2">
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {totalCount} {copy.itemsCountLabel}
            </span>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={onResetFilters}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/18"
              >
                <X className="size-3" />
                <span>{copy.clearFilters}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
