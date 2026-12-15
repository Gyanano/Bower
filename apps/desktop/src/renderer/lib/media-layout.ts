export const TALL_PAGE_MIN_ASPECT_RATIO = 2.2;
export const TALL_PAGE_MIN_HEIGHT = 1200;

export type TallPageReaderMode = "fit-width" | "actual" | "overview";

/**
 * Resolves the active QuickLook array index anchored by item ID so head-prepending
 * during bulk imports preserves the user's open item cleanly.
 */
export function resolveAnchoredQuickLookIndex(
  items: readonly { id: string }[],
  activeItemId: string | null | undefined,
  fallbackIndex: number,
): number {
  if (items.length === 0) {
    return 0;
  }
  if (activeItemId) {
    const matched = items.findIndex((item) => item.id === activeItemId);
    if (matched >= 0) {
      return matched;
    }
  }
  const safeFallback = Number.isFinite(fallbackIndex) ? Math.trunc(fallbackIndex) : 0;
  return ((safeFallback % items.length) + items.length) % items.length;
}

/**
 * Classifies full-page screenshots that need top-anchored card framing and scroll reading.
 */
export function isTallFullPageDimensions(width?: number | null, height?: number | null): boolean {
  if (
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height < TALL_PAGE_MIN_HEIGHT
  ) {
    return false;
  }
  return height / width >= TALL_PAGE_MIN_ASPECT_RATIO;
}

/**
 * Computes rendered CSS pixel width for QuickLook tall-page reader mode.
 */
export function computeTallPageRenderWidth(input: {
  mode: TallPageReaderMode;
  stageWidth: number;
  stageHeight: number;
  naturalWidth: number;
  naturalHeight: number;
  zoom?: number;
}): number {
  const safeStageWidth = Math.max(320, Math.round(input.stageWidth || 960));
  const safeStageHeight = Math.max(240, Math.round(input.stageHeight || 640));
  const safeNaturalWidth = Math.max(1, Math.round(input.naturalWidth || 960));
  const safeNaturalHeight = Math.max(1, Math.round(input.naturalHeight || 2400));
  const zoom =
    typeof input.zoom === "number" && Number.isFinite(input.zoom)
      ? Math.max(0.25, Math.min(4, input.zoom))
      : 1;

  if (input.mode === "overview") {
    const availableWidth = Math.max(1, safeStageWidth - 64);
    const availableHeight = Math.max(1, safeStageHeight - 32);
    const fitScale = Math.min(
      availableWidth / safeNaturalWidth,
      availableHeight / safeNaturalHeight,
      1,
    );
    const fitWidth = Math.max(
      1,
      Math.min(safeNaturalWidth, Math.floor(safeNaturalWidth * fitScale)),
    );
    return Math.max(1, Math.floor(fitWidth * zoom));
  }

  const availableWidth = Math.max(320, safeStageWidth - 96);
  const baseWidth =
    input.mode === "actual" ? safeNaturalWidth : Math.min(availableWidth, safeNaturalWidth);
  return Math.max(160, Math.round(baseWidth * zoom));
}

/**
 * Computes edge-accurate pan bounds from actual scaled image geometry inside the stage.
 */
export function computeRegularPanBounds(input: {
  stageWidth: number;
  stageHeight: number;
  naturalWidth?: number | null;
  naturalHeight?: number | null;
  zoom: number;
}): { maxX: number; maxY: number } {
  if (!Number.isFinite(input.zoom) || input.zoom <= 1) {
    return { maxX: 0, maxY: 0 };
  }
  const stageWidth = Math.max(1, input.stageWidth || 900);
  const stageHeight = Math.max(1, input.stageHeight || 600);
  const naturalWidth = input.naturalWidth ?? 0;
  const naturalHeight = input.naturalHeight ?? 0;
  if (
    !Number.isFinite(naturalWidth) ||
    !Number.isFinite(naturalHeight) ||
    naturalWidth <= 0 ||
    naturalHeight <= 0
  ) {
    return {
      maxX: Math.ceil(Math.max(0, (stageWidth * (input.zoom - 1)) / 2)),
      maxY: Math.ceil(Math.max(0, (stageHeight * (input.zoom - 1)) / 2)),
    };
  }
  const fitScale = Math.min(stageWidth / naturalWidth, stageHeight / naturalHeight, 1);
  const scaledWidth = naturalWidth * fitScale * input.zoom;
  const scaledHeight = naturalHeight * fitScale * input.zoom;
  return {
    maxX: Math.ceil(Math.max(0, (scaledWidth - stageWidth) / 2)),
    maxY: Math.ceil(Math.max(0, (scaledHeight - stageHeight) / 2)),
  };
}
