import {
  type AppThemePreference,
  type AppThemeState,
  type BoardEntity,
  type BowerHostBridge,
  type CaptureSource,
  type ComponentMeta,
  type DimensionTag,
  type ImportImageResult,
  type InspirationListItem,
  type InspirationListPageInput,
  type InspirationMeta,
  type InspirationStatus,
  oklchToDisplayHex,
  type PerfDiagnostics,
  type TasteManifest,
  type ThumbSize,
  type VaultCounts,
  type VaultEvent,
} from "@bower/shared";

export type { ThumbSize };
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

export type PerfDiagnosticsSnapshot = PerfDiagnostics;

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
  item: InspirationMeta | InspirationListItem,
  prev?: InspirationViewItem,
): InspirationViewItem {
  const serverPaletteHex = "paletteHex" in item ? item.paletteHex : undefined;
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
  items: readonly (InspirationMeta | InspirationListItem)[],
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
  const baseUrl = bridge.media.getThumbUrl(sha256, size);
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

  if (typeof bridge.inspirations.listPage === "function") {
    const pageInput: InspirationListPageInput = {
      ...(input.boardSlug !== undefined ? { boardSlug: input.boardSlug } : {}),
      ...(input.dimension !== undefined ? { dimension: input.dimension } : {}),
      includeDemo: input.includeDemo ?? true,
      offset,
      limit,
      compact: input.compact ?? true,
    };
    const res = await bridge.inspirations.listPage(pageInput);
    const items = hydrateInspirationsList(res.items, prevById);
    return {
      items,
      hasMore: res.hasMore,
      total: res.total,
      nextOffset: res.nextOffset ?? undefined,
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

  try {
    return await bridge.inspirations.importImage({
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

export async function getHostTheme(
  bridge: Pick<BowerHostBridge, "app"> | null | undefined,
): Promise<AppThemeState | null> {
  if (!bridge?.app || typeof bridge.app.getTheme !== "function") {
    return null;
  }
  try {
    return await bridge.app.getTheme();
  } catch {
    return null;
  }
}

export async function syncHostTheme(
  bridge: Pick<BowerHostBridge, "app"> | null | undefined,
  theme: AppThemePreference,
  options?: { persistToHost?: boolean },
): Promise<void> {
  const domTheme: HostTheme = theme === "dark" ? "dark" : "light";
  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("dark", domTheme === "dark");
    document.documentElement.dataset.theme = domTheme;
    document.documentElement.style.colorScheme = domTheme;
    document.documentElement.style.backgroundColor = domTheme === "dark" ? "#111112" : "#F8F5EF";
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem("bower:theme", domTheme);
      window.localStorage.setItem("bower-theme", domTheme);
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  }
  if (
    options?.persistToHost !== false &&
    bridge?.app &&
    typeof bridge.app.setTheme === "function"
  ) {
    try {
      await bridge.app.setTheme(theme);
    } catch {
      // Theme sync with native window background is best-effort.
    }
  }
}

export async function getPerfDiagnostics(
  bridge: Pick<BowerHostBridge, "app"> | null | undefined,
): Promise<PerfDiagnostics | null> {
  if (!bridge?.app || typeof bridge.app.getPerfDiagnostics !== "function") {
    return null;
  }
  try {
    return await bridge.app.getPerfDiagnostics();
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
  if (event.type === "vault:reconciled") {
    return {
      handled: false,
      needsFullRefresh: true,
      nextCounts: event.counts,
    };
  }

  if (event.type === "vault:switched" || event.type === "vault:closed") {
    return {
      handled: false,
      needsFullRefresh: true,
    };
  }

  if (event.type === "extension:activity" || event.type === "ai:job:updated") {
    return {
      handled: false,
      needsFullRefresh: false,
    };
  }

  if (event.requiresFullRefresh === true) {
    return {
      handled: false,
      needsFullRefresh: true,
      nextCounts: event.counts,
    };
  }

  if (
    event.type === "inspiration:created" ||
    (event.type === "entity-mutation" &&
      event.entity === "inspiration" &&
      event.action === "created")
  ) {
    if (!event.inspiration) {
      return { handled: false, needsFullRefresh: true, nextCounts: event.counts };
    }
    const patched = patchInspirationArray(state.inspirations, event.inspiration, "created");
    return {
      handled: true,
      needsFullRefresh: false,
      nextInspirations: patched.next,
      nextCounts: event.counts,
      shouldPulseRibbon: true,
      createdInspirationId: patched.hydrated.id,
      updatedInspiration: patched.hydrated,
    };
  }

  if (
    event.type === "inspiration:updated" ||
    (event.type === "entity-mutation" &&
      event.entity === "inspiration" &&
      event.action === "updated")
  ) {
    if (!event.inspiration) {
      return { handled: false, needsFullRefresh: true, nextCounts: event.counts };
    }
    const patched = patchInspirationArray(state.inspirations, event.inspiration, "updated");
    return {
      handled: true,
      needsFullRefresh: false,
      nextInspirations: patched.next,
      nextCounts: event.counts,
      updatedInspiration: patched.hydrated,
    };
  }

  if (
    event.type === "inspiration:deleted" ||
    (event.type === "entity-mutation" &&
      event.entity === "inspiration" &&
      event.action === "deleted")
  ) {
    const deletedId = event.id;
    if (!deletedId) {
      return { handled: false, needsFullRefresh: true, nextCounts: event.counts };
    }
    return {
      handled: true,
      needsFullRefresh: false,
      nextInspirations: state.inspirations.filter((item) => item.id !== deletedId),
      nextCounts: event.counts,
      deletedInspirationId: deletedId,
    };
  }

  if (
    event.type === "board:upserted" ||
    (event.type === "entity-mutation" &&
      event.entity === "board" &&
      (event.action === "created" || event.action === "updated"))
  ) {
    if (!event.board) {
      return { handled: false, needsFullRefresh: true, nextCounts: event.counts };
    }
    return {
      handled: true,
      needsFullRefresh: false,
      nextBoards: patchBySlug(state.boards, event.board),
      nextCounts: event.counts,
    };
  }

  if (
    event.type === "board:deleted" ||
    (event.type === "entity-mutation" && event.entity === "board" && event.action === "deleted")
  ) {
    const slug = event.slug;
    if (!slug) {
      return { handled: false, needsFullRefresh: true, nextCounts: event.counts };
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
      nextCounts: event.counts,
    };
  }

  if (
    event.type === "taste:upserted" ||
    (event.type === "entity-mutation" &&
      event.entity === "taste" &&
      (event.action === "created" || event.action === "updated"))
  ) {
    const tastePayload =
      event.type === "taste:upserted" ? (event.tasteSummary ?? event.taste) : event.tasteSummary;
    if (!tastePayload) {
      return { handled: false, needsFullRefresh: true, nextCounts: event.counts };
    }
    return {
      handled: true,
      needsFullRefresh: false,
      nextTastes: patchBySlug(state.tastes, tastePayload),
      nextCounts: event.counts,
      upsertedTasteSlug: tastePayload.slug,
    };
  }

  if (
    event.type === "taste:deleted" ||
    (event.type === "entity-mutation" && event.entity === "taste" && event.action === "deleted")
  ) {
    const slug = event.slug;
    if (!slug) {
      return { handled: false, needsFullRefresh: true, nextCounts: event.counts };
    }
    return {
      handled: true,
      needsFullRefresh: false,
      nextTastes: state.tastes.filter((t) => t.slug !== slug),
      nextCounts: event.counts,
      deletedTasteSlug: slug,
    };
  }

  if (
    event.type === "component:upserted" ||
    (event.type === "entity-mutation" &&
      event.entity === "component" &&
      (event.action === "created" || event.action === "updated"))
  ) {
    if (!event.component) {
      return { handled: false, needsFullRefresh: true, nextCounts: event.counts };
    }
    return {
      handled: true,
      needsFullRefresh: false,
      nextComponents: patchBySlug(state.components, event.component),
      nextCounts: event.counts,
    };
  }

  if (
    event.type === "component:deleted" ||
    (event.type === "entity-mutation" && event.entity === "component" && event.action === "deleted")
  ) {
    const slug = event.slug;
    if (!slug) {
      return { handled: false, needsFullRefresh: true, nextCounts: event.counts };
    }
    return {
      handled: true,
      needsFullRefresh: false,
      nextComponents: state.components.filter((c) => c.slug !== slug),
      nextCounts: event.counts,
    };
  }

  return {
    handled: false,
    needsFullRefresh: true,
    nextCounts: event.counts,
  };
}
