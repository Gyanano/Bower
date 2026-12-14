import type { DimensionTag } from "@bower/shared";
import { Search, SlidersHorizontal, X } from "lucide-react";
import * as React from "react";
import { Button, Pill, Popover } from "@/components/ui";
import { DIMENSION_ITEMS } from "@/lib/capture-routing";
import { PRESET_HUE_CAPSULES } from "@/lib/taste-helpers";
import { cn } from "@/lib/utils";

export interface GallerySearchInputProps {
  committedQuery: string;
  onCommitQuery: (nextQuery: string) => void;
  dimensionFilter: DimensionTag | null;
  onDimensionFilterChange: (dim: DimensionTag | null) => void;
  activeColorFilter: { targetOklch: string; label: string; swatchHex: string } | null;
  onSelectColorFilter: (targetOklch: string, label: string) => void;
  onClearAllFilters: () => void;
}

/**
 * Isolated search & filter bar. Keeps keystroke state strictly local and emits debounced
 * deferred queries via React.startTransition so typing never re-renders the App tree or 500 cards.
 */
export const GallerySearchInput = React.memo(function GallerySearchInput({
  committedQuery,
  onCommitQuery,
  dimensionFilter,
  onDimensionFilterChange,
  activeColorFilter,
  onSelectColorFilter,
  onClearAllFilters,
}: GallerySearchInputProps) {
  const [expanded, setExpanded] = React.useState(false);
  const [filterOpen, setFilterOpen] = React.useState(false);
  const [draft, setDraft] = React.useState(committedQuery);
  const deferredDraft = React.useDeferredValue(draft);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const lastCommittedRef = React.useRef(committedQuery);

  React.useEffect(() => {
    if (committedQuery !== lastCommittedRef.current) {
      lastCommittedRef.current = committedQuery;
      setDraft(committedQuery);
      if (committedQuery.trim()) {
        setExpanded(true);
      }
    }
  }, [committedQuery]);

  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      if (deferredDraft !== lastCommittedRef.current) {
        lastCommittedRef.current = deferredDraft;
        React.startTransition(() => {
          onCommitQuery(deferredDraft);
        });
      }
    }, 90);
    return () => window.clearTimeout(timer);
  }, [deferredDraft, onCommitQuery]);

  const hasFilters = Boolean(draft.trim() || dimensionFilter || activeColorFilter);

  const toggleSearchExpand = () => {
    setExpanded((prev) => {
      const next = !prev;
      if (next) {
        window.setTimeout(() => inputRef.current?.focus(), 20);
      } else {
        setFilterOpen(false);
        if (draft) {
          setDraft("");
          lastCommittedRef.current = "";
          React.startTransition(() => {
            onCommitQuery("");
          });
        }
      }
      return next;
    });
  };

  return (
    <div className="flex items-center gap-1.5">
      {expanded && (
        <div className="flex h-8 w-[220px] items-center gap-1.5 rounded-[8px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-2.5 focus-within:border-[var(--bower-host-accent)] focus-within:ring-[3px] focus-within:ring-[var(--bower-host-ring)]">
          <Search className="size-3.5 shrink-0 text-[var(--bower-host-ink-3)]" />
          <input
            ref={inputRef}
            type="search"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                if (draft) {
                  setDraft("");
                } else {
                  toggleSearchExpand();
                }
              }
            }}
            placeholder="搜索灵感标题、笔记或标签…"
            aria-label="搜索灵感"
            className="min-w-0 flex-1 bg-transparent text-[12.5px] text-[var(--bower-host-ink)] outline-none placeholder:text-[var(--bower-host-ink-3)]"
          />
          {draft && (
            <button
              type="button"
              onClick={() => setDraft("")}
              aria-label="清空搜索"
              className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--bower-host-ink-3)] hover:bg-[var(--bower-host-well)] hover:text-[var(--bower-host-ink)]"
            >
              <X className="size-3" />
            </button>
          )}
        </div>
      )}

      <Button
        variant="icon"
        size="sm"
        selected={expanded}
        onClick={toggleSearchExpand}
        aria-label="搜索灵感"
        title="搜索"
      >
        <Search className="size-4" />
      </Button>

      <Popover
        open={filterOpen}
        onOpenChange={setFilterOpen}
        align="right"
        ariaLabel="按颜色与维度筛选"
        menuClassName="w-[292px] p-3"
        trigger={
          <Button
            variant="icon"
            size="sm"
            selected={filterOpen || Boolean(dimensionFilter || activeColorFilter)}
            onClick={() => setFilterOpen((prev) => !prev)}
            aria-label="按颜色与维度筛选"
            title="按颜色与维度筛选"
          >
            <SlidersHorizontal className="size-4" />
          </Button>
        }
      >
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="label-voice">按色系筛选</span>
            {hasFilters && (
              <button
                type="button"
                onClick={() => {
                  setDraft("");
                  lastCommittedRef.current = "";
                  onClearAllFilters();
                }}
                className="cursor-pointer text-[11.5px] font-medium text-[var(--bower-host-accent)] hover:underline"
              >
                清除筛选
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {PRESET_HUE_CAPSULES.map((preset) => {
              const selected = activeColorFilter?.targetOklch === preset.targetOklch;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={selected}
                  title={preset.label}
                  aria-label={`按${preset.label}筛选`}
                  onClick={() => {
                    if (selected) {
                      onClearAllFilters();
                    } else {
                      onSelectColorFilter(preset.targetOklch, preset.label);
                    }
                  }}
                  className={cn(
                    "size-5 cursor-pointer rounded-full border border-[var(--bower-host-anti-bleed)] transition-transform duration-150 hover:scale-110 focus-visible:outline-none focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]",
                    selected &&
                      "shadow-[0_0_0_2px_var(--bower-host-surface),0_0_0_3.5px_var(--bower-host-accent)]",
                  )}
                  style={{ backgroundColor: preset.swatchHex }}
                />
              );
            })}
          </div>

          <div className="h-px bg-[var(--bower-host-border)]" />

          <div className="space-y-1.5">
            <span className="label-voice block">关注维度</span>
            <div className="flex flex-wrap gap-1.5">
              {DIMENSION_ITEMS.map((dim) => {
                const selected = dimensionFilter === dim.id;
                return (
                  <Pill
                    key={dim.id}
                    selected={selected}
                    onClick={() => onDimensionFilterChange(selected ? null : dim.id)}
                  >
                    {dim.label}
                  </Pill>
                );
              })}
            </div>
          </div>
        </div>
      </Popover>
    </div>
  );
});
