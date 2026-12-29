import type { CatalogSnapshot, CatalogStatus } from "@bower/shared";

export function catalogSnapshotsEquivalent(
  a: CatalogSnapshot | null | undefined,
  b: CatalogSnapshot | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.version !== b.version || a.catalogHash !== b.catalogHash || a.total !== b.total) {
    return false;
  }
  return (
    JSON.stringify({ categories: a.categories, styles: a.styles, items: a.items }) ===
    JSON.stringify({ categories: b.categories, styles: b.styles, items: b.items })
  );
}

export function mergeCatalogStatus(prev: CatalogStatus, next: CatalogStatus): CatalogStatus {
  if (prev === next) return prev;
  const snapshot =
    prev.snapshot && next.snapshot && catalogSnapshotsEquivalent(prev.snapshot, next.snapshot)
      ? prev.snapshot
      : next.snapshot;
  if (
    snapshot === prev.snapshot &&
    prev.lastCheckedAt === next.lastCheckedAt &&
    prev.lastError === next.lastError &&
    prev.refreshing === next.refreshing &&
    prev.revision === next.revision
  ) {
    return prev;
  }
  return { ...next, snapshot };
}

export interface CssRectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface OfficialDipBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function cssRectToDipBounds(rect: CssRectLike, zoomFactor: number): OfficialDipBounds {
  const zoom = Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1;
  return {
    x: Math.round(rect.left * zoom),
    y: Math.round(rect.top * zoom),
    width: Math.max(0, Math.round(rect.width * zoom)),
    height: Math.max(0, Math.round(rect.height * zoom)),
  };
}
