import type {
  BoardEntity,
  BowerHostBridge,
  CaptureSource,
  ComponentMeta,
  DimensionTag,
  ImportImageResult,
  InspirationMeta,
  InspirationStatus,
  TasteManifest,
  VaultCounts,
  VaultEvent,
} from "@bower/shared";
import { oklchToDisplayHex } from "./utils";

export type ThumbSize = 96 | 240 | 480 | 960;
export type HostTheme = "light" | "dark";

export interface InspirationViewItem extends InspirationMeta {
  readonly paletteHex: readonly string[];
}

export interface ListInspirationsPageInput {
  boardSlug?: string;
  status?: InspirationStatus;
  tag?: string;
  dimension?: DimensionTag;
  excludedFromTaste?: boolean;
  includeDemo?: boolean;
  limit?: number;
  offset?: number;
  cursor?: string;
  compact?: boolean;
}

export interface ListInspirationsPageResult {
  items: InspirationViewItem[];
  hasMore: boolean;
  total?: number;
  nextOffset?: number;
  nextCursor?: string;
}

export interface ImportImageBinaryMeta {
  fileName?: string;
  title?: string;
  notes?: string;
  sourcePageUrl?: string;
  sourceImageUrl?: string;
  captureSource?: CaptureSource;
  boardSlugs?: string[];
  tags?: string[];
  dimensions?: DimensionTag[];
  excludedFromTaste?: boolean;
  paletteOklch?: string[];
  isDemo?: boolean;
}

export interface PerfDiagnosticsSnapshot {
  coldStartMs?: number;
  readyToShowMs?: number;
  lastReconcileMs?: number;
  thumbCacheHits?: number;
  thumbCacheMisses?: number;
  ipcCounts?: Record<string, number>;
  [key: string]: unknown;
}

export interface IncrementalWorkspaceState {
  inspirations: readonly InspirationViewItem[];
  boards: readonly BoardEntity[];
  tastes: readonly TasteManifest[];
  components: readonly ComponentMeta[];
  counts?: VaultCounts;
}

export interface IncrementalPatchResult {
  handled: boolean;
  needsFullRefresh: boolean;
  nextInspirations?: InspirationViewItem[];
  nextBoards?: BoardEntity[];
  nextTastes?: TasteManifest[];
  nextComponents?: ComponentMeta[];
  nextCounts?: VaultCounts;
  shouldPulseRibbon?: boolean;
  createdInspirationId?: string;
  updatedInspiration?: InspirationViewItem;
  deletedInspirationId?: string;
  upsertedTasteSlug?: string;
  deletedTasteSlug?: string;
}

const MAX_PALETTE_CACHE_ENTRIES = 4096;
const paletteHexCache = new Map<string, readonly string[]>();

function arraysEqual(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function isSameInspirationPayload(prev: InspirationViewItem, next: InspirationMeta): boolean {
  return (
    prev.id === next.id &&
    prev.blobSha256 === next.blobSha256 &&
    prev.updatedAt === next.updatedAt &&
    prev.title === next.title &&
    prev.notes === next.notes &&
    prev.status === next.status &&
    prev.excludedFromTaste === next.excludedFromTaste &&
    prev.isDemo === next.isDemo &&
    prev.aiAnalysis?.analyzedAt === next.aiAnalysis?.analyzedAt &&
    arraysEqual(prev.boardSlugs, next.boardSlugs) &&
    arraysEqual(prev.dimensions, next.dimensions) &&
    arraysEqual(prev.tags, next.tags) &&
    arraysEqual(prev.paletteOklch, next.paletteOklch)
  );
}

/**
 * Computes and caches display HEX swatches once when data enters the renderer,
 * ensuring card render paths invoke `oklchToDisplayHex` zero times.
 */
export function getOrComputePaletteHex(
  paletteOklch: readonly string[],
  serverPrecomputed?: readonly string[],
): readonly string[] {
  if (Array.isArray(serverPrecomputed) && serverPrecomputed.length > 0) {
    return serverPrecomputed;
  }
  if (paletteOklch.length === 0) {
    return [];
  }
  const cacheKey = paletteOklch.join("|");
  const cached = paletteHexCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  const computed = Object.freeze(paletteOklch.map((entry) => oklchToDisplayHex(entry)));
  if (paletteHexCache.size >= MAX_PALETTE_CACHE_ENTRIES) {
    const oldestKey = paletteHexCache.keys().next().value;
    if (oldestKey !== undefined) {
      paletteHexCache.delete(oldestKey);
    }
  }
  paletteHexCache.set(cacheKey, computed);
  return computed;
}

export function hydrateInspiration(
  item: InspirationMeta,
  prev?: InspirationViewItem,
): InspirationViewItem {
  const serverPaletteHex = (item as { paletteHex?: readonly string[] }).paletteHex;
  if (prev && isSameInspirationPayload(prev, item)) {
    if (!serverPaletteHex || arraysEqual(prev.paletteHex, serverPaletteHex)) {
      return prev;
    }
  }
  const paletteHex = getOrComputePaletteHex(item.paletteOklch, serverPaletteHex);
  return {
    ...item,
    paletteHex,
  };
}

export function hydrateInspirationsList(
  items: readonly InspirationMeta[],
  prevById?: ReadonlyMap<string, InspirationViewItem>,
): InspirationViewItem[] {
  return items.map((item) => hydrateInspiration(item, prevById?.get(item.id)));
}

const BOWER_THUMB_SHA_PATTERN = /^bower-media:\/\/thumb\/([0-9a-f]{64})$/i;

export function getThumbUrl(
  bridge: Pick<BowerHostBridge, "media"> | null | undefined,
  sha256: string,
  size?: ThumbSize,
): string {
  if (!bridge || !sha256) {
    return "";
  }
  const thumbFn = bridge.media.getThumbUrl as (sha: string, thumbSize?: ThumbSize) => string;
  const baseUrl = thumbFn.length >= 2 ? thumbFn(sha256, size) : thumbFn(sha256);
  if (size && size !== 480 && !baseUrl.endsWith(`/${size}`)) {
    const matched = BOWER_THUMB_SHA_PATTERN.exec(baseUrl);
    if (matched) {
      return `bower-media://thumb/${matched[1]}/${size}`;
    }
  }
  return baseUrl;
}

export async function listInspirationsPage(
  bridge: Pick<BowerHostBridge, "inspirations">,
  input: ListInspirationsPageInput = {},
  prevById?: ReadonlyMap<string, InspirationViewItem>,
): Promise<ListInspirationsPageResult> {
  const limit = input.limit ?? 60;
  const offset = input.offset ?? 0;
  const extendedInspirations = bridge.inspirations as unknown as {
    listPage?: (query: ListInspirationsPageInput) => Promise<
      | InspirationMeta[]
      | {
          items: InspirationMeta[];
          total?: number;
          hasMore?: boolean;
          nextOffset?: number;
          nextCursor?: string;
        }
    >;
  };

  if (typeof extendedInspirations.listPage === "function") {
    const res = await extendedInspirations.listPage({
      ...input,
      limit,
      offset,
      includeDemo: input.includeDemo ?? true,
      compact: input.compact ?? true,
    });
    if (Array.isArray(res)) {
      const items = hydrateInspirationsList(res, prevById);
      return {
        items,
        hasMore: res.length >= limit,
        nextOffset: offset + res.length,
      };
    }
    const items = hydrateInspirationsList(res.items, prevById);
    return {
      items,
      hasMore: Boolean(
        res.hasMore ??
          (res.total !== undefined ? offset + items.length < res.total : items.length >= limit),
      ),
      total: res.total,
      nextOffset: res.nextOffset ?? offset + items.length,
      nextCursor: res.nextCursor,
    };
  }

  const raw = await bridge.inspirations.list({
    boardSlug: input.boardSlug,
    status: input.status,
    tag: input.tag,
    dimension: input.dimension,
    excludedFromTaste: input.excludedFromTaste,
    includeDemo: input.includeDemo ?? true,
    limit,
    offset,
  });
  const items = hydrateInspirationsList(raw, prevById);
  return {
    items,
    hasMore: raw.length >= limit,
    nextOffset: offset + raw.length,
  };
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function isBinaryPayloadRejectedError(error: unknown): boolean {
  const code =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
      ? (error as { code: string }).code
      : "";
  const message = error instanceof Error ? error.message : String(error);
  return (
    code === "VALIDATION_ERROR" ||
    /unrecognized|bytesBase64|filePath|bytes|strict|invalid_type/i.test(message)
  );
}

export async function importImageBinary(
  bridge: Pick<BowerHostBridge, "inspirations">,
  file: File,
  meta: ImportImageBinaryMeta = {},
): Promise<ImportImageResult> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const importFn = bridge.inspirations.importImage as unknown as (
    payload: Record<string, unknown>,
  ) => Promise<ImportImageResult>;

  try {
    return await importFn({
      ...meta,
      bytes,
    });
  } catch (error) {
    if (!isBinaryPayloadRejectedError(error)) {
      throw error;
    }
    const nativePath = (file as File & { path?: string }).path;
    if (typeof nativePath === "string" && nativePath.trim().length > 0) {
      return await bridge.inspirations.importImage({
        ...meta,
        filePath: nativePath,
      });
    }
    const bytesBase64 = uint8ArrayToBase64(bytes);
    return await bridge.inspirations.importImage({
      ...meta,
      bytesBase64,
    });
  }
}

export async function syncHostTheme(
  bridge: Pick<BowerHostBridge, "app"> | null | undefined,
  theme: HostTheme,
): Promise<void> {
  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    document.documentElement.style.backgroundColor = theme === "dark" ? "#111112" : "#F8F5EF";
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem("bower:theme", theme);
      window.localStorage.setItem("bower-theme", theme);
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  }
  const appWithTheme = bridge?.app as unknown as
    | { setTheme?: (nextTheme: HostTheme) => Promise<unknown> }
    | undefined;
  if (typeof appWithTheme?.setTheme === "function") {
    try {
      await appWithTheme.setTheme(theme);
    } catch {
      // Theme sync with native window background is best-effort.
    }
  }
}

export async function getPerfDiagnostics(
  bridge: Pick<BowerHostBridge, "app"> | null | undefined,
): Promise<PerfDiagnosticsSnapshot | null> {
  const appWithPerf = bridge?.app as unknown as
    | { getPerfDiagnostics?: () => Promise<PerfDiagnosticsSnapshot> }
    | undefined;
  if (typeof appWithPerf?.getPerfDiagnostics !== "function") {
    return null;
  }
  try {
    return await appWithPerf.getPerfDiagnostics();
  } catch {
    return null;
  }
}

function patchInspirationArray(
  current: readonly InspirationViewItem[],
  incoming: InspirationMeta,
  mode: "created" | "updated",
): { next: InspirationViewItem[]; hydrated: InspirationViewItem } {
  const existingIdx = current.findIndex((item) => item.id === incoming.id);
  const existing = existingIdx >= 0 ? current[existingIdx] : undefined;
  const hydrated = hydrateInspiration(incoming, existing);
  if (existingIdx >= 0) {
    if (hydrated === existing) {
      return { next: current as InspirationViewItem[], hydrated };
    }
    const copy = current.slice();
    copy[existingIdx] = hydrated;
    return { next: copy, hydrated };
  }
  if (mode === "created") {
    return { next: [hydrated, ...current], hydrated };
  }
  return { next: [hydrated, ...current], hydrated };
}

function patchBySlug<T extends { slug: string }>(current: readonly T[], incoming: T): T[] {
  const idx = current.findIndex((item) => item.slug === incoming.slug);
  if (idx >= 0) {
    const copy = current.slice();
    copy[idx] = incoming;
    return copy;
  }
  return [...current, incoming];
}

/**
 * Applies incremental VaultEvent payloads directly to React collections while preserving
 * unchanged item object references so `React.memo` cards remain intact.
 */
export function applyIncrementalVaultEvent(
  state: IncrementalWorkspaceState,
  event: VaultEvent,
): IncrementalPatchResult {
  const ext = event as VaultEvent & {
    requiresFullRefresh?: boolean;
    entity?: string;
    action?: string;
    inspiration?: InspirationMeta;
    board?: BoardEntity;
    taste?: TasteManifest;
    tasteSummary?: TasteManifest;
    component?: ComponentMeta;
    counts?: VaultCounts;
    id?: string;
    slug?: string;
  };

  if (ext.requiresFullRefresh === true) {
    return { handled: false, needsFullRefresh: true };
  }

  if (event.type === "vault:reconciled") {
    return {
      handled: false,
      needsFullRefresh: true,
      nextCounts: event.counts,
    };
  }

  if (
    event.type === "inspiration:created" ||
    (ext.entity === "inspiration" && ext.action === "created")
  ) {
    if (!ext.inspiration) {
      return { handled: false, needsFullRefresh: true };
    }
    const patched = patchInspirationArray(state.inspirations, ext.inspiration, "created");
    return {
      handled: true,
      needsFullRefresh: false,
      nextInspirations: patched.next,
      nextCounts: ext.counts,
      shouldPulseRibbon: true,
      createdInspirationId: patched.hydrated.id,
      updatedInspiration: patched.hydrated,
    };
  }

  if (
    event.type === "inspiration:updated" ||
    (ext.entity === "inspiration" && ext.action === "updated")
  ) {
    if (!ext.inspiration) {
      return { handled: false, needsFullRefresh: true };
    }
    const patched = patchInspirationArray(state.inspirations, ext.inspiration, "updated");
    return {
      handled: true,
      needsFullRefresh: false,
      nextInspirations: patched.next,
      nextCounts: ext.counts,
      updatedInspiration: patched.hydrated,
    };
  }

  if (
    event.type === "inspiration:deleted" ||
    (ext.entity === "inspiration" && ext.action === "deleted")
  ) {
    const deletedId = ext.id;
    if (!deletedId) {
      return { handled: false, needsFullRefresh: true };
    }
    return {
      handled: true,
      needsFullRefresh: false,
      nextInspirations: state.inspirations.filter((item) => item.id !== deletedId),
      nextCounts: ext.counts,
      deletedInspirationId: deletedId,
    };
  }

  if (event.type === "board:upserted" || (ext.entity === "board" && ext.action === "upserted")) {
    if (!ext.board) {
      return { handled: false, needsFullRefresh: true };
    }
    return {
      handled: true,
      needsFullRefresh: false,
      nextBoards: patchBySlug(state.boards, ext.board),
      nextCounts: ext.counts,
    };
  }

  if (event.type === "board:deleted" || (ext.entity === "board" && ext.action === "deleted")) {
    const slug = ext.slug;
    if (!slug) {
      return { handled: false, needsFullRefresh: true };
    }
    return {
      handled: true,
      needsFullRefresh: false,
      nextBoards: state.boards.filter((b) => b.slug !== slug),
      nextInspirations: state.inspirations.map((item) =>
        item.boardSlugs.includes(slug)
          ? { ...item, boardSlugs: item.boardSlugs.filter((s) => s !== slug) }
          : item,
      ),
      nextCounts: ext.counts,
    };
  }

  const tastePayload = ext.taste ?? ext.tasteSummary;
  if (event.type === "taste:upserted" || (ext.entity === "taste" && ext.action === "upserted")) {
    if (!tastePayload) {
      return { handled: false, needsFullRefresh: true };
    }
    return {
      handled: true,
      needsFullRefresh: false,
      nextTastes: patchBySlug(state.tastes, tastePayload),
      nextCounts: ext.counts,
      upsertedTasteSlug: tastePayload.slug,
    };
  }

  if (event.type === "taste:deleted" || (ext.entity === "taste" && ext.action === "deleted")) {
    const slug = ext.slug;
    if (!slug) {
      return { handled: false, needsFullRefresh: true };
    }
    return {
      handled: true,
      needsFullRefresh: false,
      nextTastes: state.tastes.filter((t) => t.slug !== slug),
      nextCounts: ext.counts,
      deletedTasteSlug: slug,
    };
  }

  if (
    event.type === "component:upserted" ||
    (ext.entity === "component" && ext.action === "upserted")
  ) {
    if (!ext.component) {
      return { handled: false, needsFullRefresh: true };
    }
    return {
      handled: true,
      needsFullRefresh: false,
      nextComponents: patchBySlug(state.components, ext.component),
      nextCounts: ext.counts,
    };
  }

  if (
    event.type === "component:deleted" ||
    (ext.entity === "component" && ext.action === "deleted")
  ) {
    const slug = ext.slug;
    if (!slug) {
      return { handled: false, needsFullRefresh: true };
    }
    return {
      handled: true,
      needsFullRefresh: false,
      nextComponents: state.components.filter((c) => c.slug !== slug),
      nextCounts: ext.counts,
    };
  }

  return {
    handled: false,
    needsFullRefresh: true,
    nextCounts: ext.counts,
  };
}
