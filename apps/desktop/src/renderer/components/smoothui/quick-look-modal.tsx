import type { MediaKind } from "@bower/shared";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  PanelRightOpen,
  RotateCcw,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { AnimatePresence, motion, useMotionValue, useReducedMotion } from "motion/react";
import * as React from "react";
import { shouldIgnoreSpaceVideoShortcut } from "@/components/studio/ComponentStudio";
import { getHostBridge, hasHostBridge } from "@/lib/host-bridge";
import { resolveMediaKindForBlobUrl } from "@/lib/host-bridge-adapter";
import {
  computeRegularPanBounds,
  computeTallPageRenderWidth,
  isTallFullPageDimensions,
  resolveAnchoredQuickLookIndex,
  type TallPageReaderMode,
} from "@/lib/media-layout";
import { cn } from "@/lib/utils";
import { CopyPromptButton, type CopyPromptVariant } from "./copy-prompt-button";

export { resolveAnchoredQuickLookIndex };

export async function openQuickLookExternalUrl(
  rawUrl: string,
  options?: {
    openExternal?: (url: string) => Promise<void>;
    onError?: (message: string) => void;
  },
): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    options?.onError?.("无效的来源链接");
    return false;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    options?.onError?.("仅支持打开 http:// 或 https:// 外部链接");
    return false;
  }

  const openFn =
    options?.openExternal ?? (hasHostBridge() ? getHostBridge().app.openExternal : null);
  if (!openFn) {
    options?.onError?.("桌面宿主未就绪，无法打开外部链接");
    return false;
  }

  try {
    await openFn(parsed.toString());
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    options?.onError?.(message || "打开外部链接失败");
    return false;
  }
}

export interface QuickLookItem {
  id: string;
  title?: string | null;
  original_filename?: string;
  imageUrl: string;
  previewUrl?: string;
  mediaKind?: MediaKind;
  durationMs?: number;
  width?: number | null;
  height?: number | null;
  boardName?: string | null;
  summary?: string | null;
  promptEn?: string | null;
  promptZh?: string | null;
  tags?: string[];
  colors?: string[];
  sourceUrl?: string | null;
  analysisStatus?: "idle" | "processing" | "completed" | "failed";
}

export interface QuickLookLabels {
  previous?: string;
  next?: string;
  close?: string;
  zoomIn?: string;
  zoomOut?: string;
  resetZoom?: string;
  dragHint?: string;
  copyPrompt?: string;
  openInspector?: string;
  colorPalette?: string;
  reversePrompt?: string;
  noPrompt?: string;
}

export interface QuickLookModalProps {
  open: boolean;
  items: QuickLookItem[];
  currentIndex: number;
  activeItemId?: string | null;
  onClose: () => void;
  onIndexChange: (nextIndex: number) => void;
  onActiveItemIdChange?: (itemId: string) => void;
  language?: "zh-CN" | "en";
  onOpenInspector?: (item: QuickLookItem) => void;
  onColorCopied?: (hex: string) => void;
  onPromptCopied?: (text: string, variant: CopyPromptVariant) => void;
  onOpenExternal?: (url: string) => Promise<void>;
  onExternalError?: (message: string) => void;
  labels?: QuickLookLabels;
}

const MODAL_TRANSITION = {
  duration: 0.16,
  ease: [0.22, 1, 0.36, 1],
} as const;

export function QuickLookModal({
  open,
  items,
  currentIndex,
  activeItemId = null,
  onClose,
  onIndexChange,
  onActiveItemIdChange,
  language = "zh-CN",
  onOpenInspector,
  onColorCopied,
  onPromptCopied,
  onOpenExternal,
  onExternalError,
  labels,
}: QuickLookModalProps) {
  const prefersReducedMotion = useReducedMotion();
  const [zoom, setZoom] = React.useState(1);
  const [showOriginal, setShowOriginal] = React.useState(false);
  const [tallMode, setTallMode] = React.useState<TallPageReaderMode>("fit-width");
  const [loadedDims, setLoadedDims] = React.useState<{
    id: string;
    width: number;
    height: number;
  } | null>(null);
  const [stageSize, setStageSize] = React.useState({ width: 960, height: 640 });
  const [isDragging, setIsDragging] = React.useState(false);
  const [copiedHex, setCopiedHex] = React.useState<string | null>(null);
  const [imageErrorState, setImageErrorState] = React.useState<{
    itemId: string;
    failedPrimarySrc: string | null;
    failedFallbackSrc: string | null;
  } | null>(null);

  // Drive drag panning through Framer MotionValues so pointermove triggers 0 React re-renders.
  const panX = useMotionValue(0);
  const panY = useMotionValue(0);

  const hexTimerRef = React.useRef<number | null>(null);
  const stageWrapperRef = React.useRef<HTMLDivElement | null>(null);
  const stageRef = React.useRef<HTMLButtonElement | null>(null);
  const tallScrollRef = React.useRef<HTMLDivElement | null>(null);
  const imgRef = React.useRef<HTMLImageElement | null>(null);
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const zoomRef = React.useRef(1);
  const suppressBackdropCloseRef = React.useRef(false);
  const lastZoomFromOneAtRef = React.useRef(0);
  const dragRef = React.useRef<{
    active: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  }>({
    active: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
    moved: false,
  });

  const safeIndex = resolveAnchoredQuickLookIndex(items, activeItemId, currentIndex);
  const activeItem = items[safeIndex] ?? null;

  const activeMediaKind: MediaKind = activeItem
    ? (activeItem.mediaKind ??
      resolveMediaKindForBlobUrl(activeItem.imageUrl) ??
      resolveMediaKindForBlobUrl(activeItem.previewUrl) ??
      "image")
    : "image";
  const isVideoActive = activeMediaKind === "video";
  const isGifActive = activeMediaKind === "gif";
  const itemMatchedDims =
    loadedDims && activeItem && loadedDims.id === activeItem.id ? loadedDims : null;
  const resolvedWidth = activeItem?.width ?? itemMatchedDims?.width ?? null;
  const resolvedHeight = activeItem?.height ?? itemMatchedDims?.height ?? null;
  const isTallPageActive =
    !isVideoActive && !isGifActive && isTallFullPageDimensions(resolvedWidth, resolvedHeight);

  React.useEffect(() => {
    const el = stageWrapperRef.current;
    if (!el || !open) {
      return;
    }
    const updateSize = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        setStageSize((prev) =>
          prev.width === el.clientWidth && prev.height === el.clientHeight
            ? prev
            : { width: el.clientWidth, height: el.clientHeight },
        );
      }
    };
    updateSize();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open]);

  const clampPan = React.useCallback(
    (nextPan: { x: number; y: number }, targetZoom: number) => {
      if (targetZoom <= 1) {
        return { x: 0, y: 0 };
      }
      const rect = stageRef.current?.getBoundingClientRect();
      const stageWidth = rect?.width ?? stageSize.width;
      const stageHeight = rect?.height ?? stageSize.height;
      const { maxX, maxY } = computeRegularPanBounds({
        stageWidth,
        stageHeight,
        naturalWidth: resolvedWidth,
        naturalHeight: resolvedHeight,
        zoom: targetZoom,
      });
      return {
        x: Math.max(-maxX, Math.min(maxX, nextPan.x)),
        y: Math.max(-maxY, Math.min(maxY, nextPan.y)),
      };
    },
    [resolvedHeight, resolvedWidth, stageSize.height, stageSize.width],
  );

  const minZoom = isTallPageActive ? 0.5 : 1;

  const applyZoom = React.useCallback(
    (nextOrUpdater: number | ((currentZoom: number) => number)) => {
      const raw =
        typeof nextOrUpdater === "function" ? nextOrUpdater(zoomRef.current) : nextOrUpdater;
      const clamped = Math.max(minZoom, Math.min(4, Number(raw.toFixed(2))));
      zoomRef.current = clamped;
      setZoom(clamped);
      if (isTallPageActive || clamped <= 1) {
        panX.set(0);
        panY.set(0);
        setIsDragging(false);
        dragRef.current.active = false;
      } else {
        const next = clampPan({ x: panX.get(), y: panY.get() }, clamped);
        panX.set(next.x);
        panY.set(next.y);
      }
    },
    [clampPan, isTallPageActive, minZoom, panX, panY],
  );

  // Reset zoom/pan/tallMode only when switching active item ID or closing, never on mere index shifts
  // biome-ignore lint/correctness/useExhaustiveDependencies: MotionValue setters and refs reset imperatively on item/open change
  React.useEffect(() => {
    zoomRef.current = 1;
    setZoom(1);
    setShowOriginal(false);
    setTallMode("fit-width");
    setImageErrorState(null);
    panX.set(0);
    panY.set(0);
    setIsDragging(false);
    dragRef.current.active = false;
    dragRef.current.moved = false;
    if (tallScrollRef.current) {
      tallScrollRef.current.scrollTop = 0;
      tallScrollRef.current.scrollLeft = 0;
    }
    if (!open) {
      const video = videoRef.current;
      if (video) {
        video.pause();
        video.removeAttribute("src");
        video.load();
      }
      const img = imgRef.current;
      if (img) {
        img.removeAttribute("src");
      }
    }
  }, [activeItem?.id, open]);

  const resolvedVideoUrl = isVideoActive ? (activeItem?.imageUrl ?? "") : "";

  // biome-ignore lint/correctness/useExhaustiveDependencies: activeItem?.id ensures previous video buffer is paused and released on item switch
  React.useEffect(() => {
    const video = videoRef.current;
    if (!open || !isVideoActive || !resolvedVideoUrl) {
      if (video) {
        video.pause();
        video.removeAttribute("src");
        video.load();
      }
      return;
    }
    if (video && video.getAttribute("src") !== resolvedVideoUrl) {
      video.src = resolvedVideoUrl;
      video.load();
    }
    return () => {
      if (video) {
        video.pause();
        video.removeAttribute("src");
        video.load();
      }
    };
  }, [open, isVideoActive, activeItem?.id, resolvedVideoUrl]);

  React.useEffect(() => {
    return () => {
      const video = videoRef.current;
      if (video) {
        video.pause();
        video.removeAttribute("src");
        video.load();
      }
      const img = imgRef.current;
      if (img) {
        img.removeAttribute("src");
      }
    };
  }, []);

  React.useEffect(() => {
    return () => {
      if (hexTimerRef.current !== null) {
        window.clearTimeout(hexTimerRef.current);
      }
    };
  }, []);

  const goPrevious = React.useCallback(() => {
    if (items.length <= 1) return;
    const nextIdx = (safeIndex - 1 + items.length) % items.length;
    onIndexChange(nextIdx);
    const nextItem = items[nextIdx];
    if (nextItem) {
      onActiveItemIdChange?.(nextItem.id);
    }
  }, [items, onActiveItemIdChange, onIndexChange, safeIndex]);

  const goNext = React.useCallback(() => {
    if (items.length <= 1) return;
    const nextIdx = (safeIndex + 1) % items.length;
    onIndexChange(nextIdx);
    const nextItem = items[nextIdx];
    if (nextItem) {
      onActiveItemIdChange?.(nextItem.id);
    }
  }, [items, onActiveItemIdChange, onIndexChange, safeIndex]);

  // P2-16: hold latest keyboard handlers in a ref so the keydown listener mounts once per open
  const keyActionsRef = React.useRef({
    onClose,
    goPrevious,
    goNext,
    applyZoom,
    isVideoActive,
  });
  keyActionsRef.current = { onClose, goPrevious, goNext, applyZoom, isVideoActive };

  React.useEffect(() => {
    if (!open) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const handleKeyDown = (event: KeyboardEvent) => {
      const actions = keyActionsRef.current;
      if (event.key === "Escape") {
        event.preventDefault();
        actions.onClose();
      } else if (actions.isVideoActive && (event.code === "Space" || event.key === " ")) {
        if (shouldIgnoreSpaceVideoShortcut(event, document.activeElement)) {
          return;
        }
        const video = videoRef.current;
        if (!video) return;
        event.preventDefault();
        if (video.paused) {
          void video.play();
        } else {
          video.pause();
        }
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        actions.goPrevious();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        actions.goNext();
      } else if (event.key === "=" || event.key === "+") {
        event.preventDefault();
        actions.applyZoom((z) => z + 0.35);
      } else if (event.key === "-") {
        event.preventDefault();
        actions.applyZoom((z) => z - 0.35);
      } else if (event.key === "0") {
        event.preventDefault();
        actions.applyZoom(1);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const handleStagePointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    dragRef.current.moved = false;
    if (zoom <= 1) return;

    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      active: true,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: panX.get(),
      originY: panY.get(),
      moved: false,
    };
    setIsDragging(true);
  };

  const handleStagePointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragRef.current.active) return;
    const dx = event.clientX - dragRef.current.startX;
    const dy = event.clientY - dragRef.current.startY;
    if (!dragRef.current.moved && Math.hypot(dx, dy) > 4) {
      dragRef.current.moved = true;
    }
    const clamped = clampPan(
      {
        x: dragRef.current.originX + dx,
        y: dragRef.current.originY + dy,
      },
      zoomRef.current,
    );
    panX.set(clamped.x);
    panY.set(clamped.y);
  };

  const handleStagePointerEnd = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragRef.current.active) return;
    if (dragRef.current.moved) {
      suppressBackdropCloseRef.current = true;
      window.setTimeout(() => {
        suppressBackdropCloseRef.current = false;
      }, 60);
    }
    try {
      if (event.currentTarget.hasPointerCapture(dragRef.current.pointerId)) {
        event.currentTarget.releasePointerCapture(dragRef.current.pointerId);
      }
    } catch {
      // Ignore pointer capture release errors on detached nodes.
    }
    dragRef.current.active = false;
    setIsDragging(false);
  };

  const handleStageWheel = (event: React.WheelEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (event.deltaY === 0) return;
    const step = event.deltaY < 0 ? 0.25 : -0.25;
    applyZoom((z) => z + step);
  };

  const handleTallStageWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if ((event.ctrlKey || event.metaKey) && event.deltaY !== 0) {
      event.preventDefault();
      const step = event.deltaY < 0 ? 0.2 : -0.2;
      applyZoom((z) => z + step);
    }
  };

  const handleCopyHex = async (hex: string) => {
    try {
      await navigator.clipboard.writeText(hex);
      setCopiedHex(hex);
      onColorCopied?.(hex);
      if (hexTimerRef.current !== null) {
        window.clearTimeout(hexTimerRef.current);
      }
      hexTimerRef.current = window.setTimeout(() => {
        setCopiedHex(null);
      }, 1500);
    } catch {
      // Clipboard may be unavailable.
    }
  };

  const resolvedTitle =
    activeItem?.title?.trim() ||
    activeItem?.original_filename ||
    (language === "zh-CN" ? "未命名灵感" : "Untitled Inspiration");

  const promptZh = activeItem?.promptZh?.trim() ?? "";
  const promptEn = activeItem?.promptEn?.trim() ?? "";
  const hasBilingualPrompts = Boolean(promptZh && promptEn && promptZh !== promptEn);
  const resolvedPrompt = language === "zh-CN" ? promptZh || promptEn : promptEn || promptZh;

  const resolvedTags = (activeItem?.tags ?? []).slice(0, 8);
  const resolvedColors = (activeItem?.colors ?? []).slice(0, 8);

  const hasSeparatePreview = Boolean(
    activeItem?.previewUrl &&
      activeItem.previewUrl !== activeItem.imageUrl &&
      !isVideoActive &&
      !isGifActive &&
      !isTallPageActive,
  );
  const primaryImageSrc = activeItem
    ? isGifActive || isTallPageActive
      ? activeItem.imageUrl
      : showOriginal || !activeItem.previewUrl
        ? activeItem.imageUrl
        : activeItem.previewUrl
    : "";
  const fallbackImageSrc =
    activeItem?.previewUrl && activeItem.previewUrl !== primaryImageSrc
      ? activeItem.previewUrl
      : "";
  const matchedErrorState =
    imageErrorState && activeItem && imageErrorState.itemId === activeItem.id
      ? imageErrorState
      : null;
  const primaryFailed = Boolean(
    matchedErrorState && primaryImageSrc && matchedErrorState.failedPrimarySrc === primaryImageSrc,
  );
  const fallbackFailed = Boolean(
    matchedErrorState &&
      fallbackImageSrc &&
      matchedErrorState.failedFallbackSrc === fallbackImageSrc,
  );
  const displayImageSrc =
    primaryFailed && fallbackImageSrc && !fallbackFailed ? fallbackImageSrc : primaryImageSrc;
  const isImageLoadFailed = Boolean(
    activeItem && primaryImageSrc && primaryFailed && (!fallbackImageSrc || fallbackFailed),
  );

  const handleImageError = React.useCallback(() => {
    if (!activeItem || !primaryImageSrc) {
      return;
    }
    setImageErrorState((prev) => {
      const base =
        prev && prev.itemId === activeItem.id
          ? prev
          : { itemId: activeItem.id, failedPrimarySrc: null, failedFallbackSrc: null };
      if (base.failedPrimarySrc !== primaryImageSrc) {
        return { ...base, failedPrimarySrc: primaryImageSrc };
      }
      if (fallbackImageSrc && base.failedFallbackSrc !== fallbackImageSrc) {
        return { ...base, failedFallbackSrc: fallbackImageSrc };
      }
      return base;
    });
  }, [activeItem, fallbackImageSrc, primaryImageSrc]);

  const tallRenderWidth = isTallPageActive
    ? computeTallPageRenderWidth({
        mode: tallMode,
        stageWidth: stageSize.width,
        stageHeight: stageSize.height,
        naturalWidth: resolvedWidth ?? 1440,
        naturalHeight: resolvedHeight ?? 3600,
        zoom,
      })
    : 0;

  const resolvedModeHint = labels?.dragHint
    ? labels.dragHint
    : isVideoActive
      ? "Space 播放/暂停 · ←/→ 切换 · Esc 关闭"
      : isTallPageActive
        ? "滚轮浏览整页 · Ctrl+滚轮缩放 · ←/→ 切换"
        : language === "zh-CN"
          ? "滚轮缩放 · 放大后拖拽平移 · 双击还原"
          : "Scroll to zoom · Drag to pan";

  return (
    <AnimatePresence>
      {open && activeItem && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label={resolvedTitle}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: prefersReducedMotion ? 0.01 : 0.16 }}
          onClick={(event) => {
            if (suppressBackdropCloseRef.current) {
              suppressBackdropCloseRef.current = false;
              return;
            }
            if (tallScrollRef.current?.contains(event.target as Node)) {
              return;
            }
            onClose();
          }}
          className="fixed inset-0 z-50 flex flex-col justify-between bg-black/82 p-3 sm:p-5"
        >
          {/* Top Quick Look HUD Bar */}
          <motion.div
            initial={prefersReducedMotion ? false : { opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? undefined : { opacity: 0, y: -6 }}
            transition={prefersReducedMotion ? { duration: 0.01 } : MODAL_TRANSITION}
            onClick={(event) => event.stopPropagation()}
            className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 rounded-[12px] border border-white/14 bg-[#161619] px-4 py-2.5 text-[#F4F4F5] shadow-xl"
          >
            <div className="flex min-w-0 items-center gap-3">
              <button
                type="button"
                onClick={onClose}
                aria-label={
                  labels?.close ?? (language === "zh-CN" ? "关闭大图预览" : "Close Quick Look")
                }
                className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/10 text-white/80 transition-colors duration-150 hover:bg-white/20 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
              >
                <X className="size-4" />
              </button>

              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="truncate text-[14px] font-semibold text-white">{resolvedTitle}</h2>
                  {activeItem.boardName && (
                    <span className="hidden shrink-0 rounded-[5px] border border-white/15 bg-white/10 px-2 py-0.5 text-[11px] font-medium text-white/80 sm:inline-flex">
                      {activeItem.boardName}
                    </span>
                  )}
                </div>
                <p className="font-mono text-[11px] tabular-nums text-white/60">
                  {safeIndex + 1} / {items.length}
                  {resolvedWidth && resolvedHeight ? ` · ${resolvedWidth} × ${resolvedHeight}` : ""}
                  <span className="ml-2 hidden font-sans text-white/45 md:inline">
                    · {resolvedModeHint}
                  </span>
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {isTallPageActive && (
                <fieldset
                  aria-label="长页阅读模式"
                  className="m-0 inline-flex h-8 items-center rounded-[8px] border border-white/14 bg-white/8 p-0.5 text-[11.5px]"
                >
                  {(
                    [
                      { value: "fit-width", label: "适宽阅读" },
                      { value: "actual", label: "100% 原像素" },
                      { value: "overview", label: "全览整页" },
                    ] as const
                  ).map((option) => {
                    const selected = tallMode === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => {
                          setTallMode(option.value);
                          applyZoom(1);
                          if (tallScrollRef.current) {
                            tallScrollRef.current.scrollTop = 0;
                            tallScrollRef.current.scrollLeft = 0;
                          }
                        }}
                        className={cn(
                          "h-7 cursor-pointer rounded-[6px] px-2.5 font-medium transition-colors duration-150",
                          selected
                            ? "bg-white text-[#111112]"
                            : "text-white/80 hover:bg-white/12 hover:text-white",
                        )}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </fieldset>
              )}

              {hasSeparatePreview && (
                <button
                  type="button"
                  onClick={() => setShowOriginal((prev) => !prev)}
                  className={cn(
                    "inline-flex h-8 cursor-pointer items-center gap-1 rounded-[8px] border px-2.5 text-[11.5px] font-medium transition-colors duration-150",
                    showOriginal
                      ? "border-white/30 bg-white text-[#111112]"
                      : "border-white/14 bg-white/10 text-white/85 hover:bg-white/18",
                  )}
                >
                  <Sparkles className="size-3.5" />
                  <span>{showOriginal ? "原图已加载" : "查看原图"}</span>
                </button>
              )}

              {!isVideoActive && (
                <div className="inline-flex h-8 items-center rounded-[8px] border border-white/12 bg-white/8 p-0.5 text-white/85">
                  <button
                    type="button"
                    disabled={zoom <= minZoom}
                    onClick={() => applyZoom((z) => z - 0.35)}
                    aria-label={labels?.zoomOut ?? (language === "zh-CN" ? "缩小" : "Zoom out")}
                    className="flex size-7 cursor-pointer items-center justify-center rounded-[6px] transition-colors duration-150 hover:bg-white/14 disabled:pointer-events-none disabled:opacity-35"
                  >
                    <ZoomOut className="size-3.5" />
                  </button>
                  <span className="min-w-[3.1rem] text-center font-mono text-[11px] tabular-nums text-white/90">
                    {Math.round(zoom * 100)}%
                  </span>
                  <button
                    type="button"
                    disabled={zoom >= 4}
                    onClick={() => applyZoom((z) => z + 0.35)}
                    aria-label={labels?.zoomIn ?? (language === "zh-CN" ? "放大" : "Zoom in")}
                    className="flex size-7 cursor-pointer items-center justify-center rounded-[6px] transition-colors duration-150 hover:bg-white/14 disabled:pointer-events-none disabled:opacity-35"
                  >
                    <ZoomIn className="size-3.5" />
                  </button>
                </div>
              )}

              {Math.abs(zoom - 1) > 0.01 && !isVideoActive && (
                <button
                  type="button"
                  onClick={() => applyZoom(1)}
                  aria-label={
                    labels?.resetZoom ?? (language === "zh-CN" ? "重置缩放" : "Reset zoom")
                  }
                  className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-[8px] border border-white/12 bg-white/10 px-2.5 text-[11.5px] font-medium text-white/85 transition-colors duration-150 hover:bg-white/18"
                >
                  <RotateCcw className="size-3.5" />
                  <span className="hidden sm:inline">
                    {labels?.resetZoom ?? (language === "zh-CN" ? "重置" : "Reset")}
                  </span>
                </button>
              )}

              {activeItem.sourceUrl &&
                (activeItem.sourceUrl.startsWith("http://") ||
                  activeItem.sourceUrl.startsWith("https://")) && (
                  <button
                    type="button"
                    onClick={() => {
                      if (activeItem.sourceUrl) {
                        void openQuickLookExternalUrl(activeItem.sourceUrl, {
                          openExternal: onOpenExternal,
                          onError: onExternalError,
                        });
                      }
                    }}
                    aria-label="Open source URL"
                    title={activeItem.sourceUrl}
                    className="flex size-8 cursor-pointer items-center justify-center rounded-[8px] border border-white/12 bg-white/10 text-white/80 transition-colors duration-150 hover:bg-white/18"
                  >
                    <ExternalLink className="size-3.5" />
                  </button>
                )}

              {onOpenInspector && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenInspector(activeItem);
                    onClose();
                  }}
                  className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[8px] bg-[#F4F4F5] px-3 text-[12px] font-medium text-[#111112] transition-colors duration-150 hover:bg-white active:scale-[0.985]"
                >
                  <PanelRightOpen className="size-3.5" />
                  <span>
                    {labels?.openInspector ?? (language === "zh-CN" ? "编辑详情" : "Inspector")}
                  </span>
                </button>
              )}
            </div>
          </motion.div>

          {/* Center Stage (full flex-1 slot between HUDs; supports tall-page scroll reader & pan zoom) */}
          <div
            ref={stageWrapperRef}
            className="relative my-2 flex min-h-0 flex-1 items-center justify-center"
          >
            {items.length > 1 && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  goPrevious();
                }}
                aria-label={labels?.previous ?? (language === "zh-CN" ? "上一张" : "Previous")}
                className="absolute left-2 z-20 flex size-10 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-[#161619] text-white/85 shadow-lg transition-colors duration-150 hover:bg-[#222226] hover:text-white sm:left-4"
              >
                <ChevronLeft className="size-5" />
              </button>
            )}

            {isVideoActive ? (
              <div className="relative flex h-full w-full max-w-5xl items-center justify-center overflow-hidden rounded-[16px] select-none">
                <video
                  ref={videoRef}
                  key={activeItem.id}
                  src={activeItem.imageUrl}
                  poster={activeItem.previewUrl}
                  controls
                  autoPlay
                  muted
                  loop
                  playsInline
                  preload="metadata"
                  onClick={(event) => event.stopPropagation()}
                  className="max-h-full max-w-full rounded-[10px] border border-white/12 object-contain shadow-2xl select-none"
                />
              </div>
            ) : isImageLoadFailed ? (
              <div
                role="alert"
                data-quicklook-image-error="true"
                className="flex flex-col items-center justify-center gap-2 rounded-[12px] border border-white/15 bg-[#161619] px-6 py-5 text-center text-white/80"
              >
                <span className="text-[14px] font-medium">
                  {language === "zh-CN" ? "图片加载失败" : "Failed to load image"}
                </span>
                <span className="text-[12px] text-white/55">
                  {language === "zh-CN"
                    ? "无法读取当前媒体资源，请切换其他素材或重新导入"
                    : "Unable to load this media asset."}
                </span>
              </div>
            ) : isTallPageActive ? (
              <div
                ref={tallScrollRef}
                onWheel={handleTallStageWheel}
                className="flex h-full w-full items-start overflow-x-auto overflow-y-auto rounded-[16px] px-4 py-3"
              >
                <img
                  ref={imgRef}
                  key={`${activeItem.id}:tall:${tallMode}:${displayImageSrc}`}
                  src={displayImageSrc}
                  alt={resolvedTitle}
                  decoding="async"
                  onError={handleImageError}
                  onLoad={(event) => {
                    const w = event.currentTarget.naturalWidth;
                    const h = event.currentTarget.naturalHeight;
                    if (w > 0 && h > 0) {
                      setLoadedDims({ id: activeItem.id, width: w, height: h });
                    }
                    if (tallScrollRef.current) {
                      tallScrollRef.current.scrollTop = 0;
                      tallScrollRef.current.scrollLeft = 0;
                    }
                  }}
                  style={{ width: `${tallRenderWidth}px`, height: "auto" }}
                  className="mx-auto block max-w-none shrink-0 rounded-[8px] border border-white/12 shadow-2xl select-none"
                  draggable={false}
                />
              </div>
            ) : (
              <button
                type="button"
                ref={stageRef}
                aria-label={
                  language === "zh-CN" ? "图片预览，点击缩放" : "Image stage, click to zoom"
                }
                onPointerDown={handleStagePointerDown}
                onPointerMove={handleStagePointerMove}
                onPointerUp={handleStagePointerEnd}
                onPointerCancel={handleStagePointerEnd}
                onWheel={handleStageWheel}
                onClick={(event) => {
                  event.stopPropagation();
                  suppressBackdropCloseRef.current = false;
                  if (dragRef.current.moved) {
                    dragRef.current.moved = false;
                    return;
                  }
                  if (zoom === 1) {
                    lastZoomFromOneAtRef.current = Date.now();
                    applyZoom(1.75);
                  }
                }}
                onDoubleClick={(event) => {
                  event.stopPropagation();
                  dragRef.current.moved = false;
                  if (Date.now() - lastZoomFromOneAtRef.current < 320) {
                    lastZoomFromOneAtRef.current = 0;
                    applyZoom(2);
                    return;
                  }
                  applyZoom(zoom > 1 ? 1 : 2);
                }}
                className={cn(
                  "relative flex h-full w-full max-w-5xl items-center justify-center overflow-hidden rounded-[16px] select-none",
                  zoom > 1 && "touch-none",
                  zoom === 1 ? "cursor-zoom-in" : isDragging ? "cursor-grabbing" : "cursor-grab",
                )}
              >
                <AnimatePresence mode="wait" initial={false}>
                  <motion.img
                    ref={imgRef}
                    key={`${activeItem.id}:${isGifActive ? "gif" : showOriginal ? "orig" : "prev"}:${displayImageSrc}`}
                    src={displayImageSrc}
                    alt={resolvedTitle}
                    decoding="async"
                    onError={handleImageError}
                    onLoad={(event) => {
                      const w = event.currentTarget.naturalWidth;
                      const h = event.currentTarget.naturalHeight;
                      if (w > 0 && h > 0) {
                        setLoadedDims({ id: activeItem.id, width: w, height: h });
                      }
                    }}
                    initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.99 }}
                    animate={{ opacity: 1, scale: zoom }}
                    exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.99 }}
                    transition={
                      isDragging || prefersReducedMotion ? { duration: 0 } : MODAL_TRANSITION
                    }
                    style={{ x: panX, y: panY }}
                    className="max-h-full max-w-full rounded-[10px] border border-white/12 object-contain shadow-2xl select-none"
                    draggable={false}
                  />
                </AnimatePresence>
              </button>
            )}

            {items.length > 1 && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  goNext();
                }}
                aria-label={labels?.next ?? (language === "zh-CN" ? "下一张" : "Next")}
                className="absolute right-2 z-20 flex size-10 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-[#161619] text-white/85 shadow-lg transition-colors duration-150 hover:bg-[#222226] hover:text-white sm:right-4"
              >
                <ChevronRight className="size-5" />
              </button>
            )}
          </div>

          {/* Fixed min-height Bottom HUD Bar (A22: prevents stage height jump across items) */}
          <motion.div
            initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? undefined : { opacity: 0, y: 8 }}
            transition={prefersReducedMotion ? { duration: 0.01 } : MODAL_TRANSITION}
            onClick={(event) => event.stopPropagation()}
            className="mx-auto flex min-h-[84px] w-full max-w-6xl flex-col justify-center gap-2.5 rounded-[12px] border border-white/14 bg-[#161619] px-4 py-3 text-[#F4F4F5] shadow-xl"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {resolvedColors.length > 0
                  ? resolvedColors.map((hex) => {
                      const isCopied = copiedHex === hex;
                      return (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => void handleCopyHex(hex)}
                          title={`点击复制 ${hex}`}
                          className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[6px] border border-white/14 bg-white/8 px-2 font-mono text-[11px] text-white/85 transition-colors duration-150 hover:bg-white/16"
                        >
                          <span
                            className="size-3 rounded-full border border-white/25"
                            style={{ backgroundColor: hex }}
                          />
                          <span>{hex.toUpperCase()}</span>
                          {isCopied && <Check className="size-3 text-[#32D583]" />}
                        </button>
                      );
                    })
                  : resolvedTags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-[6px] border border-white/12 bg-white/8 px-2 py-0.5 text-[11px] text-white/75"
                      >
                        #{tag}
                      </span>
                    ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {hasBilingualPrompts ? (
                  <>
                    <CopyPromptButton
                      variant="prompt"
                      tone="dark"
                      size="sm"
                      label={language === "zh-CN" ? "复制中文" : "Copy ZH"}
                      copiedLabel={language === "zh-CN" ? "已复制" : "Copied"}
                      data={{
                        title: resolvedTitle,
                        summary: activeItem.summary,
                        tags: activeItem.tags,
                        colors: activeItem.colors,
                        prompt: promptZh,
                        sourceUrl: activeItem.sourceUrl,
                      }}
                      onCopied={onPromptCopied}
                    />
                    <CopyPromptButton
                      variant="prompt"
                      tone="dark"
                      size="sm"
                      label={language === "zh-CN" ? "复制英文" : "Copy EN"}
                      copiedLabel={language === "zh-CN" ? "已复制" : "Copied"}
                      data={{
                        title: resolvedTitle,
                        summary: activeItem.summary,
                        tags: activeItem.tags,
                        colors: activeItem.colors,
                        prompt: promptEn,
                        sourceUrl: activeItem.sourceUrl,
                      }}
                      onCopied={onPromptCopied}
                    />
                  </>
                ) : (
                  <CopyPromptButton
                    variant="prompt"
                    tone="dark"
                    size="sm"
                    label={
                      labels?.copyPrompt ??
                      (language === "zh-CN" ? "复制灵感简报" : "Copy for AI Agent")
                    }
                    copiedLabel={language === "zh-CN" ? "已复制" : "Copied"}
                    data={{
                      title: resolvedTitle,
                      summary: activeItem.summary,
                      tags: activeItem.tags,
                      colors: activeItem.colors,
                      prompt: resolvedPrompt,
                      sourceUrl: activeItem.sourceUrl,
                    }}
                    onCopied={onPromptCopied}
                  />
                )}
              </div>
            </div>

            {(resolvedPrompt || activeItem.summary) && (
              <div className="flex flex-col gap-2 border-t border-white/10 pt-2 sm:flex-row sm:items-start sm:justify-between">
                <p className="line-clamp-2 flex-1 text-[12px] leading-relaxed text-white/75">
                  {resolvedPrompt || activeItem.summary}
                </p>
                {resolvedColors.length > 0 && resolvedTags.length > 0 && (
                  <div className="flex shrink-0 flex-wrap gap-1">
                    {resolvedTags.slice(0, 4).map((tag) => (
                      <span
                        key={tag}
                        className="rounded-[5px] bg-white/8 px-2 py-0.5 text-[11px] text-white/65"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
