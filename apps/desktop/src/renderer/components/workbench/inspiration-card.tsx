import { Eye, Palette, Play, Sparkles } from "lucide-react";
import * as React from "react";
import { type InspirationViewItem, resolveMediaBadgeKind } from "@/lib/host-bridge-adapter";
import { isTallFullPageDimensions } from "@/lib/media-layout";
import { cn } from "@/lib/utils";

export interface InspirationCardProps {
  item: InspirationViewItem;
  thumbUrl: string;
  fallbackThumbUrl: string;
  animatedGifUrl?: string;
  isSelected: boolean;
  onOpenInspector: (item: InspirationViewItem) => void;
  onOpenQuickLook: (item: InspirationViewItem) => void;
  onQuickSetAccent: (item: InspirationViewItem) => void;
  onHoverVideoChange?: (item: InspirationViewItem | null, anchor: HTMLElement | null) => void;
  onAiReplicate?: (item: InspirationViewItem) => void;
}

export function formatMediaDuration(durationMs: number | undefined): string {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) {
    return "";
  }
  const totalSeconds = Math.floor(durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/**
 * Pure Layout 2 framed gallery card: 4:3 object-contain well with 1px anti-bleed inner frame
 * and a fixed 34px single-line title + 9px accent swatch footer. Zero per-render color conversion, solid opaque chrome.
 */
export const InspirationCard = React.memo(function InspirationCard({
  item,
  thumbUrl,
  fallbackThumbUrl,
  animatedGifUrl,
  isSelected,
  onOpenInspector,
  onOpenQuickLook,
  onQuickSetAccent,
  onHoverVideoChange,
  onAiReplicate,
}: InspirationCardProps) {
  const [failedPrimaryUrl, setFailedPrimaryUrl] = React.useState(false);
  const [prevThumbUrl, setPrevThumbUrl] = React.useState(thumbUrl);
  const [gifHovering, setGifHovering] = React.useState(false);
  const [loadedDims, setLoadedDims] = React.useState<{ width: number; height: number } | null>(
    null,
  );

  if (prevThumbUrl !== thumbUrl) {
    setPrevThumbUrl(thumbUrl);
    setFailedPrimaryUrl(false);
  }

  const resolvedStaticSrc = failedPrimaryUrl ? fallbackThumbUrl : thumbUrl || fallbackThumbUrl;
  const displayTitle = item.title?.trim() || "未命名灵感";
  const isEmptyTitle = !item.title?.trim();
  const primaryHex = item.paletteHex[0] ?? "#8E8E93";
  const mediaBadgeKind = resolveMediaBadgeKind(item);
  const durationLabel = formatMediaDuration(item.durationMs);
  const effectiveWidth = item.width ?? loadedDims?.width;
  const effectiveHeight = item.height ?? loadedDims?.height;
  const isTallPage =
    mediaBadgeKind !== "video" &&
    mediaBadgeKind !== "gif" &&
    isTallFullPageDimensions(effectiveWidth, effectiveHeight);
  const resolvedSrc =
    mediaBadgeKind === "gif" && gifHovering && animatedGifUrl ? animatedGifUrl : resolvedStaticSrc;

  return (
    <article
      onMouseEnter={() => {
        if (mediaBadgeKind === "gif" && animatedGifUrl) {
          setGifHovering(true);
        }
      }}
      onMouseLeave={() => {
        if (gifHovering) {
          setGifHovering(false);
        }
      }}
      onPointerEnter={(event) => {
        if (mediaBadgeKind === "video" && onHoverVideoChange) {
          onHoverVideoChange(item, event.currentTarget);
        }
      }}
      onPointerLeave={() => {
        if (mediaBadgeKind === "video" && onHoverVideoChange) {
          onHoverVideoChange(null, null);
        }
      }}
      className={cn(
        "group calm-card relative flex min-w-0 flex-col rounded-[var(--bower-host-card-radius)] border bg-[var(--bower-host-surface)] p-2",
        "hover:border-[var(--bower-host-border-strong)]",
        isSelected
          ? "border-[var(--bower-host-accent)] ring-1 ring-[var(--bower-host-accent)]"
          : "border-[var(--bower-host-border)]",
      )}
    >
      {/* 4:3 well: Hero-anchored top-crop for tall pages, tight p-1.5 object-contain for standard frames */}
      <div
        className={cn(
          "relative flex aspect-[4/3] w-full shrink-0 items-center justify-center overflow-hidden rounded-[var(--bower-host-well-radius)] border border-[var(--bower-host-anti-bleed)] bg-[var(--bower-host-well)]",
          isTallPage ? "p-0" : "p-1.5",
        )}
      >
        <button
          type="button"
          onClick={() => onOpenInspector(item)}
          aria-label={`查看 ${displayTitle}`}
          className="flex h-full w-full cursor-pointer items-center justify-center outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
        >
          {resolvedSrc ? (
            <img
              src={resolvedSrc}
              alt={displayTitle}
              loading="lazy"
              decoding="async"
              onLoad={(event) => {
                if (item.width && item.height) {
                  return;
                }
                const w = event.currentTarget.naturalWidth;
                const h = event.currentTarget.naturalHeight;
                if (w > 0 && h > 0) {
                  setLoadedDims((prev) =>
                    prev && prev.width === w && prev.height === h ? prev : { width: w, height: h },
                  );
                }
              }}
              onError={() => {
                if (
                  mediaBadgeKind === "gif" &&
                  gifHovering &&
                  animatedGifUrl &&
                  resolvedSrc === animatedGifUrl
                ) {
                  setGifHovering(false);
                  return;
                }
                if (!failedPrimaryUrl && fallbackThumbUrl && fallbackThumbUrl !== thumbUrl) {
                  setFailedPrimaryUrl(true);
                }
              }}
              className={cn(
                "select-none",
                isTallPage
                  ? "h-full w-full object-cover object-top"
                  : "max-h-full max-w-full w-auto h-auto rounded-[4px] border border-[var(--bower-host-anti-bleed)] object-contain",
              )}
            />
          ) : (
            <span className="text-[12px] text-[var(--bower-host-ink-3)]">暂无预览</span>
          )}
        </button>

        {isTallPage && (
          <span className="pointer-events-none absolute bottom-2 left-2 inline-flex items-center rounded-[5px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--bower-host-ink)]">
            长页
          </span>
        )}

        {mediaBadgeKind === "video" && (
          <span className="pointer-events-none absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-[5px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--bower-host-ink)]">
            <Play className="size-2.5 fill-current" />
            <span>{durationLabel || "视频"}</span>
          </span>
        )}

        {mediaBadgeKind === "gif" && (
          <span className="pointer-events-none absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-[5px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--bower-host-ink)]">
            <span>GIF</span>
            {durationLabel && <span>{durationLabel}</span>}
          </span>
        )}

        {/* Hover-only solid mini actions (sibling buttons, opaque solid chrome) */}
        <div className="pointer-events-none absolute top-2 right-2 flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100">
          {item.paletteHex.length > 0 && (
            <button
              type="button"
              onClick={() => onQuickSetAccent(item)}
              title="将此作品主色设为风格主色"
              aria-label={`设为色源 ${displayTitle}`}
              className="inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-[6px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-2 text-[11.5px] font-medium text-[var(--bower-host-ink)] shadow-sm transition-colors duration-120 hover:border-transparent hover:bg-[var(--bower-host-accent)] hover:text-[var(--bower-host-accent-fg)] focus-visible:outline-none focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]"
            >
              <Palette className="size-3" />
              <span>设为色源</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpenQuickLook(item)}
            title="查看大图"
            aria-label={`查看大图 ${displayTitle}`}
            className="inline-flex size-[26px] cursor-pointer items-center justify-center rounded-[6px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] text-[var(--bower-host-ink)] shadow-sm transition-colors duration-120 hover:border-transparent hover:bg-[var(--bower-host-accent)] hover:text-[var(--bower-host-accent-fg)] focus-visible:outline-none focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]"
          >
            <Eye className="size-3" />
          </button>
          {onAiReplicate && (
            <button
              type="button"
              onClick={() => onAiReplicate(item)}
              title="AI 复刻此组件"
              aria-label={`AI 复刻此组件 ${displayTitle}`}
              className="inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-[6px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-2 text-[11.5px] font-medium text-[var(--bower-host-ink)] shadow-sm transition-colors duration-120 hover:border-transparent hover:bg-[var(--bower-host-accent)] hover:text-[var(--bower-host-accent-fg)] focus-visible:outline-none focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]"
            >
              <Sparkles className="size-3" />
              <span>AI 复刻</span>
            </button>
          )}
        </div>
      </div>

      {/* Fixed 34px single-line metadata slot */}
      <button
        type="button"
        onClick={() => onOpenInspector(item)}
        className="flex h-[34px] w-full min-w-0 cursor-pointer items-center justify-between gap-2.5 px-1 pt-2 text-left outline-none"
      >
        <span
          title={displayTitle}
          className={cn(
            "min-w-0 flex-1 truncate text-[13px] font-medium",
            isEmptyTitle
              ? "text-[var(--bower-host-ink-3)]"
              : "text-[var(--bower-host-ink)] group-hover:text-[var(--bower-host-accent)]",
          )}
        >
          {displayTitle}
        </span>
        <span
          title={`提取主色 ${primaryHex.toUpperCase()}`}
          className="size-[9px] shrink-0 rounded-full border border-[var(--bower-host-anti-bleed)] ring-1 ring-inset ring-black/12 dark:ring-white/18"
          style={{ backgroundColor: primaryHex }}
        />
      </button>
    </article>
  );
});
