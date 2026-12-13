import type {
  BoardEntity,
  ColorFilteredInspirationItem,
  DimensionTag,
  InspirationMeta,
} from "@bower/shared";
import {
  Clock,
  Eraser,
  Eye,
  FolderPlus,
  LayoutGrid,
  Palette,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import * as React from "react";
import { type CaptureScope, DIMENSION_ITEMS, isDemoBoard } from "@/lib/capture-routing";
import { PRESET_HUE_CAPSULES, type PresetHueCapsule } from "@/lib/taste-helpers";
import { cn, formatDayGroup, formatShortDate, oklchToDisplayHex } from "@/lib/utils";

export type GalleryViewMode = "grid" | "timeline";

export interface InspirationWorkspaceProps {
  scope: CaptureScope;
  boards: readonly BoardEntity[];
  items: readonly InspirationMeta[];
  colorMatches: ReadonlyMap<string, ColorFilteredInspirationItem>;
  loading: boolean;
  viewMode: GalleryViewMode;
  onViewModeChange: (mode: GalleryViewMode) => void;
  searchQuery: string;
  onSearchQueryChange: (query: string) => void;
  dimensionFilter: DimensionTag | null;
  onDimensionFilterChange: (dim: DimensionTag | null) => void;
  activeColorFilter: { targetOklch: string; label: string; swatchHex: string } | null;
  onSelectColorFilter: (targetOklch: string, label: string) => void;
  onClearAllFilters: () => void;
  getThumbUrl: (sha256: string) => string;
  onOpenQuickLook: (item: InspirationMeta) => void;
  onOpenInspector: (item: InspirationMeta) => void;
  onImportFiles: (files: File[]) => void;
  onClearDemoBoard: () => void;
  onRestoreDemoBoard: () => void;
  hasDemoBoard: boolean;
  hasAnyPersonalItems: boolean;
  busyAction?: string | null;
}

export function InspirationWorkspace({
  scope,
  boards,
  items,
  colorMatches,
  loading,
  viewMode,
  onViewModeChange,
  searchQuery,
  onSearchQueryChange,
  dimensionFilter,
  onDimensionFilterChange,
  activeColorFilter,
  onSelectColorFilter,
  onClearAllFilters,
  getThumbUrl,
  onOpenQuickLook,
  onOpenInspector,
  onImportFiles,
  onClearDemoBoard,
  onRestoreDemoBoard,
  hasDemoBoard,
  hasAnyPersonalItems,
  busyAction,
}: InspirationWorkspaceProps) {
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const [showPresetHues, setShowPresetHues] = React.useState(false);

  const activeBoard = React.useMemo(() => {
    if (scope.kind !== "board") return null;
    return boards.find((b) => b.slug === scope.slug) ?? null;
  }, [boards, scope]);

  const viewingDemo = scope.kind === "board" && isDemoBoard(activeBoard ?? undefined);

  const scopeTitle =
    scope.kind === "all"
      ? "全部灵感"
      : scope.kind === "inbox"
        ? "Inbox"
        : viewingDemo
          ? "《演练板》"
          : (activeBoard?.name ?? scope.slug);

  const scopeSubtitle =
    scope.kind === "all"
      ? "全库视觉参考，支持拖拽或 Ctrl+V 零阻断收集"
      : scope.kind === "inbox"
        ? "未分配 Board 的随手灵感落点，1 张图即可点亮个人 Taste"
        : viewingDemo
          ? "5 张预设高质感示范资产，随时可一键清除且不影响个人数据"
          : activeBoard?.description || "自定义灵感画板，可直接粘贴或拖入素材归档";

  const hasActiveFilters = Boolean(searchQuery.trim() || dimensionFilter || activeColorFilter);

  const timelineGroups = React.useMemo(() => {
    const groups = new Map<string, InspirationMeta[]>();
    const sorted = [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    for (const item of sorted) {
      const label = formatDayGroup(item.createdAt);
      const list = groups.get(label) ?? [];
      list.push(item);
      groups.set(label, list);
    }
    return Array.from(groups.entries());
  }, [items]);

  const handlePresetClick = (preset: PresetHueCapsule) => {
    if (activeColorFilter?.targetOklch === preset.targetOklch) {
      onClearAllFilters();
    } else {
      onSelectColorFilter(preset.targetOklch, preset.label);
    }
  };

  return (
    <div className="space-y-5">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        multiple
        className="sr-only"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          if (files.length > 0) {
            onImportFiles(files);
          }
          e.target.value = "";
        }}
      />

      {/* Top Scope Header & Primary Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[18px] font-semibold tracking-tight">{scopeTitle}</h2>
            {viewingDemo && (
              <span className="rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                示范模板
              </span>
            )}
            <span className="rounded-full border border-border bg-surface px-2.5 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
              {items.length} 项
            </span>
          </div>
          <p className="mt-0.5 text-[12px] text-muted-foreground">{scopeSubtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {viewingDemo && (
            <button
              type="button"
              disabled={busyAction === "clear-demo"}
              onClick={onClearDemoBoard}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-1.5 text-[12px] font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50"
            >
              <Eraser className="size-3.5 text-primary" />
              <span>一键清除演练板</span>
            </button>
          )}

          <fieldset
            aria-label="视图切换"
            className="m-0 inline-flex items-center rounded-xl border border-border bg-surface p-0.5"
          >
            <button
              type="button"
              aria-pressed={viewMode === "grid"}
              onClick={() => onViewModeChange("grid")}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] font-medium transition-colors",
                viewMode === "grid"
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <LayoutGrid className="size-3.5" />
              <span>网格</span>
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "timeline"}
              onClick={() => onViewModeChange("timeline")}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] font-medium transition-colors",
                viewMode === "timeline"
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Clock className="size-3.5" />
              <span>时间线</span>
            </button>
          </fieldset>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="smooth-button-primary inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-[12px] font-medium"
          >
            <Upload className="size-3.5" />
            <span>导入图片</span>
          </button>
        </div>
      </div>

      {/* Search + Dimension Pills + Visual Color Similarity Strip */}
      <div className="smooth-card space-y-3 rounded-2xl p-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="smooth-well flex h-9 min-w-[220px] flex-1 items-center gap-2 rounded-xl px-3 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/35">
            <Search className="size-4 shrink-0 text-muted-foreground" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => onSearchQueryChange(e.target.value)}
              placeholder="FTS5 全文检索标题、笔记、标签…"
              aria-label="搜索灵感"
              className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchQueryChange("")}
                aria-label="清空搜索"
                className="flex size-5 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>

          {/* Dimension Pills */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              aria-pressed={dimensionFilter === null}
              onClick={() => onDimensionFilterChange(null)}
              className={cn(
                "cursor-pointer rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                dimensionFilter === null
                  ? "border-primary/40 bg-primary/12 text-primary"
                  : "border-border bg-surface text-muted-foreground hover:text-foreground",
              )}
            >
              全部维度
            </button>
            {DIMENSION_ITEMS.map((dim) => {
              const active = dimensionFilter === dim.id;
              return (
                <button
                  key={dim.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onDimensionFilterChange(active ? null : dim.id)}
                  className={cn(
                    "cursor-pointer rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                    active
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-surface text-muted-foreground hover:text-foreground",
                  )}
                >
                  {dim.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            aria-expanded={showPresetHues}
            onClick={() => setShowPresetHues((prev) => !prev)}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors",
              showPresetHues || activeColorFilter
                ? "border-primary/40 bg-primary/10 text-primary"
                : "border-border bg-surface text-muted-foreground hover:text-foreground",
            )}
          >
            <Palette className="size-3.5" />
            <span>相似色</span>
          </button>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={onClearAllFilters}
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1 text-[11.5px] font-medium text-foreground hover:bg-muted"
            >
              <X className="size-3" />
              <span>清除筛选</span>
            </button>
          )}
        </div>

        {/* Preset Hue Capsules (Zero raw oklch(...) text input) */}
        {(showPresetHues || activeColorFilter) && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[11px] text-muted-foreground">
                点击素材色块或预设色相胶囊筛选：
              </span>
              {PRESET_HUE_CAPSULES.map((preset) => {
                const selected = activeColorFilter?.targetOklch === preset.targetOklch;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => handlePresetClick(preset)}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors",
                      selected
                        ? "border-primary bg-primary/12 text-foreground"
                        : "border-border bg-surface text-muted-foreground hover:border-border-strong hover:text-foreground",
                    )}
                  >
                    <span
                      className="size-3 rounded-full border border-black/15 dark:border-white/20"
                      style={{ backgroundColor: preset.swatchHex }}
                    />
                    <span>{preset.label}</span>
                  </button>
                );
              })}
            </div>

            {activeColorFilter && (
              <div className="inline-flex items-center gap-1.5 rounded-full border border-primary/35 bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium text-foreground">
                <span
                  className="size-3 rounded-full border border-black/15"
                  style={{ backgroundColor: activeColorFilter.swatchHex }}
                />
                <span>当前色相：{activeColorFilter.label}</span>
                <button
                  type="button"
                  onClick={onClearAllFilters}
                  aria-label="清除色相筛选"
                  className="cursor-pointer text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Empty States or Gallery Grid / Timeline */}
      {loading && items.length === 0 ? (
        <div className="smooth-card grid gap-4 rounded-2xl p-5 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((idx) => (
            <div key={idx} className="smooth-well h-60 animate-pulse rounded-2xl" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <section className="smooth-card flex flex-col items-center justify-center rounded-2xl px-6 py-14 text-center">
          <div className="flex size-12 items-center justify-center rounded-2xl border border-border bg-surface text-primary">
            {hasActiveFilters ? <Search className="size-5" /> : <Sparkles className="size-5" />}
          </div>
          <h3 className="mt-4 text-[15px] font-semibold">
            {hasActiveFilters
              ? "没有匹配当前筛选条件的灵感"
              : scope.kind === "board"
                ? "这个 Board 还是空的"
                : "暂无个人灵感素材"}
          </h3>
          <p className="mt-1.5 max-w-md text-[12.5px] leading-relaxed text-muted-foreground">
            {hasActiveFilters
              ? "尝试清除关键词、维度或相似色筛选，即可恢复全部素材。"
              : "直接拖拽图片到窗口、按 Ctrl+V 粘贴截图，或使用浏览器扩展一键剪藏；只需 1 张图即可点亮你的 Taste。"}
          </p>

          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={onClearAllFilters}
                className="smooth-button-primary inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-4 py-2 text-[12.5px] font-medium"
              >
                <X className="size-3.5" />
                <span>清除筛选</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="smooth-button-primary inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-4 py-2 text-[12.5px] font-medium"
              >
                <FolderPlus className="size-3.5" />
                <span>选择或拖入第一张灵感</span>
              </button>
            )}

            {!hasDemoBoard && !hasActiveFilters && (
              <button
                type="button"
                disabled={busyAction === "restore-demo"}
                onClick={onRestoreDemoBoard}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-border bg-surface px-3.5 py-2 text-[12px] font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
              >
                <RefreshCw className="size-3.5" />
                <span>{hasAnyPersonalItems ? "重新载入演练板" : "重新载入演练板示例"}</span>
              </button>
            )}
          </div>
        </section>
      ) : viewMode === "grid" ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {items.map((item) => {
            const colorMatch = colorMatches.get(item.id);
            return (
              <article
                key={item.id}
                className="smooth-card group flex flex-col overflow-hidden rounded-2xl transition-shadow duration-150 hover:shadow-md"
              >
                <div className="relative aspect-[3/2] w-full overflow-hidden bg-muted/60">
                  <button
                    type="button"
                    onClick={() => onOpenQuickLook(item)}
                    aria-label={`预览 ${item.title}`}
                    className="h-full w-full cursor-pointer overflow-hidden text-left outline-none focus-visible:apple-ring"
                  >
                    <img
                      src={getThumbUrl(item.blobSha256)}
                      alt={item.title}
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                    />
                  </button>

                  {/* Top badges */}
                  <div className="pointer-events-none absolute top-2.5 left-2.5 flex flex-wrap gap-1">
                    {item.isDemo && (
                      <span className="rounded-full bg-black/65 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">
                        示范
                      </span>
                    )}
                    {item.excludedFromTaste && (
                      <span className="rounded-full bg-black/65 px-2 py-0.5 text-[10px] font-medium text-amber-200 backdrop-blur-sm">
                        已降噪
                      </span>
                    )}
                    {colorMatch && (
                      <span className="rounded-full bg-black/65 px-2 py-0.5 font-mono text-[10px] text-white backdrop-blur-sm">
                        Δ {colorMatch.minDistance.toFixed(3)}
                      </span>
                    )}
                  </div>

                  {/* Quick Hover Actions */}
                  <div className="absolute top-2.5 right-2.5 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                    <button
                      type="button"
                      onClick={() => onOpenQuickLook(item)}
                      aria-label={`快速预览 ${item.title}`}
                      className="flex size-7 cursor-pointer items-center justify-center rounded-full bg-black/70 text-white backdrop-blur-sm hover:bg-black/85"
                    >
                      <Eye className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenInspector(item)}
                      aria-label={`编辑详情 ${item.title}`}
                      className="flex size-7 cursor-pointer items-center justify-center rounded-full bg-black/70 text-white backdrop-blur-sm hover:bg-black/85"
                    >
                      <SlidersHorizontal className="size-3.5" />
                    </button>
                  </div>
                </div>

                {/* Card Body */}
                <div className="flex flex-1 flex-col justify-between gap-2.5 p-3">
                  <button
                    type="button"
                    onClick={() => onOpenInspector(item)}
                    className="min-w-0 cursor-pointer text-left outline-none"
                  >
                    <h3 className="truncate text-[13px] font-semibold text-foreground group-hover:text-primary">
                      {item.title}
                    </h3>
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      {(item.dimensions ?? []).map((dim) => {
                        const label = DIMENSION_ITEMS.find((d) => d.id === dim)?.label ?? dim;
                        return (
                          <span
                            key={dim}
                            className="rounded-md border border-border bg-surface px-1.5 py-0.2 text-[10px] font-medium text-muted-foreground"
                          >
                            {label}
                          </span>
                        );
                      })}
                      {item.tags.slice(0, 2).map((tag) => (
                        <span key={tag} className="text-[10.5px] text-muted-foreground">
                          #{tag}
                        </span>
                      ))}
                    </div>
                  </button>

                  {/* Bottom OKLCH Swatch Strip */}
                  {item.paletteOklch.length > 0 && (
                    <div className="flex items-center gap-1 pt-0.5">
                      {item.paletteOklch.slice(0, 6).map((oklch) => {
                        const hex = oklchToDisplayHex(oklch);
                        const isMatched = activeColorFilter?.targetOklch === oklch;
                        return (
                          <button
                            key={oklch}
                            type="button"
                            onClick={() => onSelectColorFilter(oklch, hex.toUpperCase())}
                            title={`按相似色筛选 ${hex.toUpperCase()}`}
                            aria-label={`按相似色筛选 ${hex.toUpperCase()}`}
                            className={cn(
                              "h-3.5 flex-1 cursor-pointer rounded-sm border transition-transform hover:scale-y-125",
                              isMatched
                                ? "border-primary ring-1 ring-primary"
                                : "border-black/10 dark:border-white/15",
                            )}
                            style={{ backgroundColor: hex }}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        /* Timeline View */
        <div className="space-y-6">
          {timelineGroups.map(([dayLabel, dayItems]) => (
            <section key={dayLabel} className="space-y-2.5">
              <div className="flex items-center gap-2 px-1">
                <span className="text-[13px] font-semibold text-foreground">{dayLabel}</span>
                <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[10.5px] text-muted-foreground">
                  {dayItems.length}
                </span>
              </div>
              <div className="space-y-2">
                {dayItems.map((item) => (
                  <div
                    key={item.id}
                    className="smooth-card flex flex-wrap items-center gap-3.5 rounded-2xl p-3 transition-colors hover:border-border-strong"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenQuickLook(item)}
                      className="h-16 w-24 shrink-0 cursor-pointer overflow-hidden rounded-xl border border-border bg-muted/60"
                    >
                      <img
                        src={getThumbUrl(item.blobSha256)}
                        alt={item.title}
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    </button>

                    <button
                      type="button"
                      onClick={() => onOpenInspector(item)}
                      className="min-w-0 flex-1 cursor-pointer text-left"
                    >
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[13.5px] font-semibold">{item.title}</span>
                        {item.isDemo && (
                          <span className="rounded-full border border-primary/25 bg-primary/10 px-1.5 py-0.2 text-[10px] font-medium text-primary">
                            示范
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-[12px] text-muted-foreground">
                        {item.notes || `${item.captureSource} · ${formatShortDate(item.createdAt)}`}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {(item.dimensions ?? []).map((dim) => (
                          <span
                            key={dim}
                            className="rounded-md border border-border bg-surface px-1.5 py-0.2 text-[10px] text-muted-foreground"
                          >
                            {DIMENSION_ITEMS.find((d) => d.id === dim)?.label ?? dim}
                          </span>
                        ))}
                        {item.tags.slice(0, 4).map((tag) => (
                          <span key={tag} className="text-[11px] text-muted-foreground">
                            #{tag}
                          </span>
                        ))}
                      </div>
                    </button>

                    <div className="flex items-center gap-1.5">
                      {item.paletteOklch.slice(0, 4).map((oklch) => {
                        const hex = oklchToDisplayHex(oklch);
                        return (
                          <button
                            key={oklch}
                            type="button"
                            onClick={() => onSelectColorFilter(oklch, hex.toUpperCase())}
                            title={`按相似色筛选 ${hex.toUpperCase()}`}
                            className="size-5 cursor-pointer rounded-full border border-black/15 dark:border-white/20"
                            style={{ backgroundColor: hex }}
                          />
                        );
                      })}
                      <button
                        type="button"
                        onClick={() => onOpenInspector(item)}
                        className="ml-1 cursor-pointer rounded-lg border border-border bg-surface px-2.5 py-1 text-[11.5px] font-medium hover:bg-muted"
                      >
                        详情
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
