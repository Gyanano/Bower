import type { BoardEntity, DimensionTag } from "@bower/shared";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Eraser, FolderPlus, RefreshCw, Search, Sparkles, X } from "lucide-react";
import * as React from "react";
import { Button, Pill } from "@/components/ui";
import { InspirationCard } from "@/components/workbench/inspiration-card";
import { type CaptureScope, DIMENSION_ITEMS, isDemoBoard } from "@/lib/capture-routing";
import { type InspirationViewItem, isVideoFile } from "@/lib/host-bridge-adapter";

export interface InspirationWorkspaceProps {
  scope: CaptureScope;
  boards: readonly BoardEntity[];
  items: readonly InspirationViewItem[];
  totalCount?: number;
  loading: boolean;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  searchQuery: string;
  dimensionFilter: DimensionTag | null;
  activeColorFilter: { targetOklch: string; label: string; swatchHex: string } | null;
  onClearAllFilters: () => void;
  selectedItemId?: string | null;
  getThumb240Url: (sha256: string) => string;
  getThumb480Url: (sha256: string) => string;
  onOpenQuickLook: (item: InspirationViewItem) => void;
  onOpenInspector: (item: InspirationViewItem) => void;
  onQuickSetAccent: (item: InspirationViewItem) => void;
  onImportFiles: (files: File[]) => void;
  onClearDemoBoard: () => void;
  onRestoreDemoBoard: () => void;
  hasDemoBoard: boolean;
  hasAnyPersonalItems: boolean;
  busyAction?: string | null;
  scrollElementRef?: React.RefObject<HTMLElement | null>;
  headingOverride?: string;
  onAiReplicate?: (item: InspirationViewItem) => void;
}

const GRID_GAP_PX = 22;
const HOVER_VIDEO_DELAY_MS = 120;

interface HoverVideoState {
  item: InspirationViewItem;
  rect: { left: number; top: number; width: number; height: number };
}

export function deriveBlobUrlFromThumbUrl(thumbUrl: string, sha256: string): string {
  if (!thumbUrl || !sha256) {
    return "";
  }
  const queryIndex = thumbUrl.indexOf("?");
  const query = queryIndex >= 0 ? thumbUrl.slice(queryIndex) : "";
  return `bower-media://blob/${sha256}${query}`;
}

function HoverVideoPreview({ state, thumbUrl }: { state: HoverVideoState; thumbUrl: string }) {
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const { item, rect } = state;
  const blobUrl = deriveBlobUrlFromThumbUrl(thumbUrl, item.blobSha256);

  React.useEffect(() => {
    return () => {
      const video = videoRef.current;
      if (video) {
        video.pause();
        video.removeAttribute("src");
        video.load();
      }
    };
  }, []);

  return (
    <div
      className="pointer-events-none fixed z-30 flex items-center justify-center overflow-hidden rounded-[var(--bower-host-well-radius)] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-well)] p-2.5 shadow-[var(--bower-host-elevated-shadow)]"
      style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
    >
      <video
        ref={videoRef}
        src={blobUrl || undefined}
        poster={thumbUrl || undefined}
        muted
        playsInline
        loop
        autoPlay
        preload="metadata"
        className="h-full w-full object-contain"
      />
    </div>
  );
}

export function computeColumnCount(widthPx: number): number {
  if (widthPx >= 960) return 3;
  if (widthPx >= 640) return 2;
  return 1;
}

export function estimateGalleryRowHeight(cardWidth: number): number {
  // Inner image well width = cardWidth - 18px (2*1px border + 2*8px card padding)
  const wellWidth = Math.max(120, cardWidth - 18);
  return Math.round(wellWidth * 0.75 + 52 + GRID_GAP_PX);
}

export function InspirationWorkspace({
  scope,
  boards,
  items,
  totalCount,
  loading,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  searchQuery,
  dimensionFilter,
  activeColorFilter,
  onClearAllFilters,
  selectedItemId,
  getThumb240Url,
  getThumb480Url,
  onOpenQuickLook,
  onOpenInspector,
  onQuickSetAccent,
  onImportFiles,
  onClearDemoBoard,
  onRestoreDemoBoard,
  hasDemoBoard,
  hasAnyPersonalItems,
  busyAction,
  scrollElementRef,
  headingOverride,
  onAiReplicate,
}: InspirationWorkspaceProps) {
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const gridHostRef = React.useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = React.useState(1060);
  const [scrollMargin, setScrollMargin] = React.useState(0);
  const [hoverVideo, setHoverVideo] = React.useState<HoverVideoState | null>(null);
  const hoverTimerRef = React.useRef<number | null>(null);

  const clearHoverVideo = React.useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverVideo(null);
  }, []);

  const handleHoverVideoChange = React.useCallback(
    (item: InspirationViewItem | null, anchor: HTMLElement | null) => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
      }
      if (!item || !anchor) {
        setHoverVideo(null);
        return;
      }
      const rect = anchor.getBoundingClientRect();
      hoverTimerRef.current = window.setTimeout(() => {
        hoverTimerRef.current = null;
        setHoverVideo({
          item,
          rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        });
      }, HOVER_VIDEO_DELAY_MS);
    },
    [],
  );

  const handleOpenQuickLook = React.useCallback(
    (item: InspirationViewItem) => {
      clearHoverVideo();
      onOpenQuickLook(item);
    },
    [clearHoverVideo, onOpenQuickLook],
  );

  React.useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
      }
    };
  }, []);

  React.useEffect(() => {
    if (!hoverVideo) {
      return;
    }
    const onScroll = () => clearHoverVideo();
    const onVisibility = () => {
      if (document.hidden) {
        clearHoverVideo();
      }
    };
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("blur", onScroll);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("scroll", onScroll, { capture: true });
      window.removeEventListener("blur", onScroll);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [hoverVideo, clearHoverVideo]);

  React.useEffect(() => {
    const handleVideoDropCapture = (event: DragEvent) => {
      const fileList = event.dataTransfer?.files;
      if (!fileList || fileList.length === 0) {
        return;
      }
      const videos = Array.from(fileList).filter((file) => isVideoFile(file));
      if (videos.length === 0) {
        return;
      }
      onImportFiles(videos);
    };
    window.addEventListener("drop", handleVideoDropCapture, { capture: true });
    return () => window.removeEventListener("drop", handleVideoDropCapture, { capture: true });
  }, [onImportFiles]);

  const measureGeometry = React.useCallback(() => {
    const el = gridHostRef.current;
    if (!el) {
      return;
    }
    if (el.clientWidth > 0) {
      setContainerWidth(el.clientWidth);
    }
    const scrollEl = scrollElementRef?.current;
    if (scrollEl) {
      const nextMargin = Math.max(
        0,
        Math.round(
          el.getBoundingClientRect().top -
            scrollEl.getBoundingClientRect().top +
            scrollEl.scrollTop,
        ),
      );
      setScrollMargin((prev) => (prev === nextMargin ? prev : nextMargin));
    } else {
      const fallbackMargin = Math.max(0, el.offsetTop);
      setScrollMargin((prev) => (prev === fallbackMargin ? prev : fallbackMargin));
    }
  }, [scrollElementRef]);

  React.useEffect(() => {
    const el = gridHostRef.current;
    if (!el) {
      return;
    }
    measureGeometry();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry && entry.contentRect.width > 0) {
        setContainerWidth(Math.round(entry.contentRect.width));
      }
      measureGeometry();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [measureGeometry]);

  const activeBoard = React.useMemo(() => {
    if (scope.kind !== "board") return null;
    return boards.find((b) => b.slug === scope.slug) ?? null;
  }, [boards, scope]);

  const viewingDemo = scope.kind === "board" && isDemoBoard(activeBoard ?? undefined);

  const scopeTitle =
    headingOverride ??
    (scope.kind === "all"
      ? "全部灵感"
      : scope.kind === "inbox"
        ? "收件箱"
        : viewingDemo
          ? "演练板（新手示范）"
          : (activeBoard?.name ?? scope.slug));

  const hasActiveFilters = Boolean(searchQuery.trim() || dimensionFilter || activeColorFilter);
  const activeDimensionLabel = dimensionFilter
    ? (DIMENSION_ITEMS.find((d) => d.id === dimensionFilter)?.label ?? dimensionFilter)
    : null;

  const layoutTrigger = `${hasActiveFilters}:${viewingDemo}:${items.length === 0}`;
  React.useEffect(() => {
    if (layoutTrigger) {
      measureGeometry();
    }
  }, [layoutTrigger, measureGeometry]);

  const columnCount = computeColumnCount(containerWidth);
  const cardWidth = Math.max(180, (containerWidth - GRID_GAP_PX * (columnCount - 1)) / columnCount);
  const estimatedRowHeight = estimateGalleryRowHeight(cardWidth);

  const rows = React.useMemo(() => {
    const grouped: InspirationViewItem[][] = [];
    for (let i = 0; i < items.length; i += columnCount) {
      grouped.push(items.slice(i, i + columnCount));
    }
    return grouped;
  }, [columnCount, items]);

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollElementRef?.current ?? null,
    estimateSize: () => estimatedRowHeight,
    scrollMargin,
    overscan: 2,
  });

  const displayCount = hasActiveFilters ? items.length : (totalCount ?? items.length);

  const virtualRows = rowVirtualizer.getVirtualItems();

  React.useEffect(() => {
    if (!hasMore || loadingMore || !onLoadMore || virtualRows.length === 0) {
      return;
    }
    const last = virtualRows[virtualRows.length - 1];
    if (last && last.index >= rows.length - 2) {
      onLoadMore();
    }
  }, [hasMore, loadingMore, onLoadMore, rows.length, virtualRows]);

  return (
    <div className="space-y-5">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif,video/mp4,video/webm"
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

      {/* Soft Gallery Intro Row */}
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-baseline gap-2.5">
          <h1 className="display-voice max-w-[360px] truncate text-[24px] text-[var(--bower-host-ink)]">
            {scopeTitle}
          </h1>
          <span className="font-mono text-[12px] tabular-nums text-[var(--bower-host-ink-3)]">
            {displayCount} 项
          </span>
          {viewingDemo && (
            <span className="rounded-[6px] bg-[var(--bower-host-accent-soft)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--bower-host-accent-soft-ink)]">
              新手示范
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {hasActiveFilters && (
            <div className="flex flex-wrap items-center gap-1.5">
              {activeDimensionLabel && (
                <Pill selected onClick={onClearAllFilters}>
                  维度：{activeDimensionLabel} ×
                </Pill>
              )}
              {activeColorFilter && (
                <Pill selected onClick={onClearAllFilters}>
                  <span
                    className="size-2.5 rounded-full border border-[var(--bower-host-anti-bleed)]"
                    style={{ backgroundColor: activeColorFilter.swatchHex }}
                  />
                  <span>{activeColorFilter.label} ×</span>
                </Pill>
              )}
              {searchQuery.trim() && (
                <Pill selected onClick={onClearAllFilters}>
                  关键词：{searchQuery.trim()} ×
                </Pill>
              )}
            </div>
          )}

          {viewingDemo && (
            <Button
              variant="soft"
              size="xs"
              loading={busyAction === "clear-demo"}
              onClick={onClearDemoBoard}
            >
              <Eraser className="size-3.5" />
              <span>清除演练板</span>
            </Button>
          )}

          <span className="hidden text-[12.5px] text-[var(--bower-host-ink-3)] md:inline">
            直接拖入或按 Ctrl+V 随时收图 · 点击任意作品查看或取色
          </span>
        </div>
      </div>

      {/* Gallery Body */}
      <div ref={gridHostRef} className="min-w-0">
        {loading && items.length === 0 ? (
          <div className="grid grid-cols-1 gap-[22px] sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="aspect-[4/3] rounded-[var(--bower-host-card-radius)] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)]"
              />
            ))}
          </div>
        ) : items.length === 0 ? (
          <section className="flex flex-col items-center justify-center rounded-[12px] border border-dashed border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-6 py-16 text-center">
            <div className="flex size-12 items-center justify-center rounded-[11px] bg-[var(--bower-host-accent-soft)] text-[var(--bower-host-accent)]">
              {hasActiveFilters ? <Search className="size-5" /> : <Sparkles className="size-5" />}
            </div>
            <h2 className="display-voice mt-4 text-[20px] text-[var(--bower-host-ink)]">
              {hasActiveFilters
                ? "没有找到匹配的灵感"
                : scope.kind === "board"
                  ? "这个画板还没有作品"
                  : "暂无灵感作品"}
            </h2>
            <p className="mt-1.5 max-w-md text-[13px] leading-relaxed text-[var(--bower-host-ink-2)]">
              {hasActiveFilters
                ? "清除关键词、颜色或维度筛选后即可查看全部收藏。"
                : "直接拖拽图片到窗口、按 Ctrl+V 粘贴截图，或通过浏览器扩展一键剪藏；只需 1 张图即可点亮你的审美名片。"}
            </p>

            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              {hasActiveFilters ? (
                <Button variant="primary" size="md" onClick={onClearAllFilters}>
                  <X className="size-3.5" />
                  <span>清除筛选</span>
                </Button>
              ) : (
                <Button variant="primary" size="md" onClick={() => fileInputRef.current?.click()}>
                  <FolderPlus className="size-3.5" />
                  <span>选择或拖入第一张灵感</span>
                </Button>
              )}

              {!hasDemoBoard && !hasActiveFilters && (
                <Button
                  variant="soft"
                  size="md"
                  loading={busyAction === "restore-demo"}
                  onClick={onRestoreDemoBoard}
                >
                  <RefreshCw className="size-3.5" />
                  <span>{hasAnyPersonalItems ? "重新载入演练板" : "载入新手演练板"}</span>
                </Button>
              )}
            </div>
          </section>
        ) : virtualRows.length === 0 ? (
          /* Initial paint / SSR fallback renders visible rows cleanly before ResizeObserver measures */
          <div
            className="grid gap-[22px]"
            style={{ gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))` }}
          >
            {rows
              .slice(0, 4)
              .flatMap((row) =>
                row.map((item) => (
                  <InspirationCard
                    key={item.id}
                    item={item}
                    thumbUrl={getThumb240Url(item.blobSha256)}
                    fallbackThumbUrl={getThumb480Url(item.blobSha256)}
                    isSelected={selectedItemId === item.id}
                    onOpenInspector={onOpenInspector}
                    onOpenQuickLook={handleOpenQuickLook}
                    onQuickSetAccent={onQuickSetAccent}
                    onHoverVideoChange={handleHoverVideoChange}
                    onAiReplicate={onAiReplicate}
                  />
                )),
              )}
          </div>
        ) : (
          /* Virtualized fixed-height grid rows via @tanstack/react-virtual */
          <div className="relative w-full" style={{ height: `${rowVirtualizer.getTotalSize()}px` }}>
            {virtualRows.map((virtualRow) => {
              const rowItems = rows[virtualRow.index] ?? [];
              return (
                <div
                  key={virtualRow.key}
                  data-index={virtualRow.index}
                  ref={rowVirtualizer.measureElement}
                  className="cv-auto absolute top-0 left-0 grid w-full pb-[22px]"
                  style={{
                    transform: `translateY(${virtualRow.start - rowVirtualizer.options.scrollMargin}px)`,
                    gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))`,
                    columnGap: `${GRID_GAP_PX}px`,
                  }}
                >
                  {rowItems.map((item) => (
                    <InspirationCard
                      key={item.id}
                      item={item}
                      thumbUrl={getThumb240Url(item.blobSha256)}
                      fallbackThumbUrl={getThumb480Url(item.blobSha256)}
                      isSelected={selectedItemId === item.id}
                      onOpenInspector={onOpenInspector}
                      onOpenQuickLook={handleOpenQuickLook}
                      onQuickSetAccent={onQuickSetAccent}
                      onHoverVideoChange={handleHoverVideoChange}
                      onAiReplicate={onAiReplicate}
                    />
                  ))}
                </div>
              );
            })}
          </div>
        )}
      </div>
      {hoverVideo && (
        <HoverVideoPreview
          state={hoverVideo}
          thumbUrl={getThumb480Url(hoverVideo.item.blobSha256)}
        />
      )}
    </div>
  );
}
