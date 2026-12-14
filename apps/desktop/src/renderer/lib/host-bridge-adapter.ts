import {
  type AiComponentProposal,
  type AiJobRecord,
  type AppThemePreference,
  type AppThemeState,
  type BoardEntity,
  BowerError,
  type BowerHostBridge,
  type CaptureSource,
  type ComponentDetail,
  type ComponentMeta,
  type DimensionTag,
  type ImportImageResult,
  type ImportMediaInput,
  type InspirationListItem,
  type InspirationListPageInput,
  type InspirationMeta,
  type InspirationScopeCounts,
  type InspirationStatus,
  type MediaKind,
  oklchToDisplayHex,
  type PerfDiagnostics,
  type TasteManifest,
  type ThumbSize,
  type VaultCounts,
  type VaultEvent,
  type VaultSessionRef,
} from "@bower/shared";

export type { ThumbSize };
export type HostTheme = "light" | "dark";

export interface InspirationViewItem extends InspirationMeta {
  readonly paletteHex: readonly string[];
}

export interface ListInspirationsPageInput {
  boardSlug?: string;
  unassignedOnly?: boolean;
  status?: InspirationStatus;
  tag?: string;
  dimension?: DimensionTag;
  mediaKind?: MediaKind;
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
  expectedSession?: VaultSessionRef;
}

export interface ImportBatchProgress {
  completed: number;
  total: number;
  currentName: string;
}

export interface SessionBoundImportBatchInput {
  bridge: Pick<BowerHostBridge, "inspirations">;
  files: readonly File[];
  captureSource: CaptureSource;
  boardSlugs: readonly string[];
  getCurrentSession: () => VaultSessionRef | null;
  onProgress?: (progress: ImportBatchProgress) => void;
  onItemImported?: (item: InspirationViewItem, progress: ImportBatchProgress) => void;
}

export interface SessionBoundImportBatchResult {
  captureSession: VaultSessionRef;
  abortedBySessionChange: boolean;
  importedItems: InspirationViewItem[];
  failedFiles: Array<{ fileName: string; error: unknown }>;
}

export type PerfDiagnosticsSnapshot = PerfDiagnostics;

export interface IncrementalWorkspaceState {
  inspirations: readonly InspirationViewItem[];
  boards: readonly BoardEntity[];
  tastes: readonly TasteManifest[];
  components: readonly ComponentMeta[];
  counts?: VaultCounts;
  scopeCounts?: InspirationScopeCounts;
  activeBoardSlug?: string;
}

export interface IncrementalPatchResult {
  handled: boolean;
  needsFullRefresh: boolean;
  nextInspirations?: InspirationViewItem[];
  nextBoards?: BoardEntity[];
  nextTastes?: TasteManifest[];
  nextComponents?: ComponentMeta[];
  nextCounts?: VaultCounts;
  nextScopeCounts?: InspirationScopeCounts;
  offsetDelta?: number;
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
    prev.mediaKind === next.mediaKind &&
    prev.mimeType === next.mimeType &&
    prev.ext === next.ext &&
    prev.durationMs === next.durationMs &&
    prev.frameCount === next.frameCount &&
    prev.posterSha256 === next.posterSha256 &&
    prev.hasAudio === next.hasAudio &&
    prev.width === next.width &&
    prev.height === next.height &&
    prev.aiAnalysis?.analyzedAt === next.aiAnalysis?.analyzedAt &&
    arraysEqual(prev.boardSlugs, next.boardSlugs) &&
    arraysEqual(prev.dimensions, next.dimensions) &&
    arraysEqual(prev.tags, next.tags) &&
    arraysEqual(prev.paletteOklch, next.paletteOklch)
  );
}

const MAX_MEDIA_KIND_CACHE_ENTRIES = 4096;
const mediaKindByBlobSha = new Map<string, MediaKind>();

export function resolveMediaBadgeKind(
  item: Pick<InspirationMeta, "mediaKind" | "mimeType" | "ext">,
): MediaKind {
  return inferInspirationMediaKind(item);
}

export function inferInspirationMediaKind(
  item: Pick<InspirationMeta, "mediaKind" | "mimeType" | "ext">,
): MediaKind {
  if (item.mediaKind) {
    return item.mediaKind;
  }
  if (
    item.mimeType === "video/mp4" ||
    item.mimeType === "video/webm" ||
    item.ext === "mp4" ||
    item.ext === "webm"
  ) {
    return "video";
  }
  if (item.mimeType === "image/gif" || item.ext === "gif") {
    return "gif";
  }
  return "image";
}

function rememberMediaKind(
  item: Pick<InspirationMeta, "blobSha256" | "mediaKind" | "mimeType" | "ext">,
): MediaKind {
  const kind = inferInspirationMediaKind(item);
  if (mediaKindByBlobSha.has(item.blobSha256)) {
    mediaKindByBlobSha.delete(item.blobSha256);
  }
  mediaKindByBlobSha.set(item.blobSha256, kind);
  if (mediaKindByBlobSha.size > MAX_MEDIA_KIND_CACHE_ENTRIES) {
    const oldestKey = mediaKindByBlobSha.keys().next().value;
    if (oldestKey !== undefined) {
      mediaKindByBlobSha.delete(oldestKey);
    }
  }
  return kind;
}

export function resolveMediaKindForBlobUrl(url: string | null | undefined): MediaKind | null {
  if (!url) {
    return null;
  }
  const match = /^bower-media:\/\/blob\/([0-9a-f]{64})(?:[/?]|$)/i.exec(url);
  const sha = match?.[1]?.toLowerCase();
  if (!sha) {
    return null;
  }
  return mediaKindByBlobSha.get(sha) ?? null;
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
  rememberMediaKind(item);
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

function sessionsMatch(
  a: VaultSessionRef | null | undefined,
  b: VaultSessionRef | null | undefined,
): boolean {
  return Boolean(
    a && b && a.vaultInstanceKey === b.vaultInstanceKey && a.vaultEpoch === b.vaultEpoch,
  );
}

export function getThumbUrl(
  bridge: Pick<BowerHostBridge, "media"> | null | undefined,
  sha256: string,
  size?: ThumbSize,
  sessionKey?: string,
): string {
  if (!bridge || !sha256) {
    return "";
  }
  const rawUrl =
    sessionKey === undefined
      ? bridge.media.getThumbUrl(sha256, size)
      : bridge.media.getThumbUrl(sha256, size, sessionKey);
  if (!rawUrl) {
    return "";
  }
  const qIdx = rawUrl.indexOf("?");
  let pathPart = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
  const queryPart = qIdx >= 0 ? rawUrl.slice(qIdx) : "";
  if (size && size !== 480 && !pathPart.endsWith(`/${size}`)) {
    const matched = BOWER_THUMB_SHA_PATTERN.exec(pathPart);
    if (matched) {
      pathPart = `bower-media://thumb/${matched[1]}/${size}`;
    }
  }
  if (sessionKey && !queryPart) {
    return `${pathPart}?v=${encodeURIComponent(sessionKey)}`;
  }
  return `${pathPart}${queryPart}`;
}

export function getBlobUrl(
  bridge: Pick<BowerHostBridge, "media"> | null | undefined,
  sha256: string,
  sessionKey?: string,
): string {
  if (!bridge || !sha256) {
    return "";
  }
  const rawUrl =
    sessionKey === undefined
      ? bridge.media.getBlobUrl(sha256)
      : bridge.media.getBlobUrl(sha256, sessionKey);
  if (!rawUrl) {
    return "";
  }
  if (sessionKey && !rawUrl.includes("?")) {
    return `${rawUrl}?v=${encodeURIComponent(sessionKey)}`;
  }
  return rawUrl;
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
      ...(input.unassignedOnly !== undefined ? { unassignedOnly: input.unassignedOnly } : {}),
      ...(input.dimension !== undefined ? { dimension: input.dimension } : {}),
      ...(input.mediaKind !== undefined ? { mediaKind: input.mediaKind } : {}),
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
    unassignedOnly: input.unassignedOnly,
    status: input.status,
    tag: input.tag,
    dimension: input.dimension,
    mediaKind: input.mediaKind,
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
  if (code === "VAULT_TARGET_MISMATCH" || code === "VAULT_NOT_OPEN") {
    return false;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/not exceeding|exceeds|FILE_TOO_LARGE/i.test(message)) {
    return false;
  }
  return (
    code === "VALIDATION_ERROR" ||
    /unrecognized|bytesBase64|filePath|bytes|strict|invalid_type/i.test(message)
  );
}

const VIDEO_FILE_EXT_REGEX = /\.(mp4|webm)$/i;
const VIDEO_MIME_TYPES = new Set(["video/mp4", "video/webm"]);

export function isVideoFile(file: Pick<File, "type" | "name">): boolean {
  const type = typeof file.type === "string" ? file.type.toLowerCase() : "";
  if (VIDEO_MIME_TYPES.has(type)) {
    return true;
  }
  const name = typeof file.name === "string" ? file.name : "";
  return VIDEO_FILE_EXT_REGEX.test(name);
}

export function getNativeFilePathForFile(
  bridge: Pick<BowerHostBridge, "inspirations">,
  file: File,
): string | null {
  const bridgeWithPaths = bridge as unknown as {
    getPathForFile?: (target: File) => string;
  };
  if (typeof bridgeWithPaths.getPathForFile === "function") {
    try {
      const resolved = bridgeWithPaths.getPathForFile(file);
      if (typeof resolved === "string" && resolved.trim().length > 0) {
        return resolved;
      }
    } catch {
      // Fall back to legacy File.path support below.
    }
  }
  const legacyPath = (file as File & { path?: string }).path;
  if (typeof legacyPath === "string" && legacyPath.trim().length > 0) {
    return legacyPath;
  }
  return null;
}

export async function importVideoFile(
  bridge: Pick<BowerHostBridge, "inspirations">,
  file: File,
  meta: Omit<ImportImageBinaryMeta, "paletteOklch"> = {},
  options?: { isSessionActive?: () => boolean },
): Promise<ImportImageResult> {
  const assertSessionStillActive = () => {
    if (options?.isSessionActive && !options.isSessionActive()) {
      throw new BowerError(
        "VAULT_TARGET_MISMATCH",
        "Active Vault session changed before video import completed",
      );
    }
  };
  assertSessionStillActive();
  const filePath = getNativeFilePathForFile(bridge, file);
  if (!filePath) {
    throw new BowerError(
      "VALIDATION_ERROR",
      "Video import requires a local file path from the desktop host",
    );
  }
  if (typeof bridge.inspirations.importMedia !== "function") {
    throw new BowerError("NOT_IMPLEMENTED", "Host bridge does not support media import");
  }
  const input: ImportMediaInput = {
    filePath,
    ...(meta.fileName ? { fileName: meta.fileName } : {}),
    ...(meta.title ? { title: meta.title } : {}),
    ...(meta.notes !== undefined ? { notes: meta.notes } : {}),
    ...(meta.sourcePageUrl ? { sourcePageUrl: meta.sourcePageUrl } : {}),
    ...(meta.sourceImageUrl ? { sourceImageUrl: meta.sourceImageUrl } : {}),
    ...(meta.captureSource ? { captureSource: meta.captureSource } : {}),
    boardSlugs: meta.boardSlugs ?? [],
    tags: meta.tags ?? [],
    dimensions: meta.dimensions ?? [],
    ...(meta.excludedFromTaste !== undefined ? { excludedFromTaste: meta.excludedFromTaste } : {}),
    ...(meta.isDemo !== undefined ? { isDemo: meta.isDemo } : {}),
    ...(meta.expectedSession ? { expectedSession: meta.expectedSession } : {}),
  };
  assertSessionStillActive();
  return await bridge.inspirations.importMedia(input);
}

export async function importImageBinary(
  bridge: Pick<BowerHostBridge, "inspirations">,
  file: File,
  meta: ImportImageBinaryMeta = {},
  options?: { isSessionActive?: () => boolean },
): Promise<ImportImageResult> {
  if (isVideoFile(file)) {
    const { paletteOklch: _unusedPalette, ...videoMeta } = meta;
    return await importVideoFile(bridge, file, videoMeta, options);
  }
  const assertSessionStillActive = () => {
    if (options?.isSessionActive && !options.isSessionActive()) {
      throw new BowerError(
        "VAULT_TARGET_MISMATCH",
        "Active Vault session changed before image import completed",
      );
    }
  };

  assertSessionStillActive();
  const bytes = new Uint8Array(await file.arrayBuffer());
  assertSessionStillActive();

  try {
    return await bridge.inspirations.importImage({
      ...meta,
      bytes,
    });
  } catch (error) {
    if (!isBinaryPayloadRejectedError(error)) {
      throw error;
    }
    assertSessionStillActive();
    const nativePath = (file as File & { path?: string }).path;
    if (typeof nativePath === "string" && nativePath.trim().length > 0) {
      return await bridge.inspirations.importImage({
        ...meta,
        filePath: nativePath,
      });
    }
    assertSessionStillActive();
    const bytesBase64 = uint8ArrayToBase64(bytes);
    return await bridge.inspirations.importImage({
      ...meta,
      bytesBase64,
    });
  }
}

export interface ImportBatchTrackHandle {
  batchId: number;
  generation: number;
  displayProgress: ImportBatchProgress;
}

export interface ImportBatchProgressUpdateResult {
  accepted: boolean;
  displayProgress: ImportBatchProgress | null;
}

export interface ImportBatchTracker {
  beginBatch: (
    session: VaultSessionRef,
    total: number,
    initialName?: string,
  ) => ImportBatchTrackHandle;
  updateProgress: (
    batchId: number,
    generation: number,
    currentSession: VaultSessionRef | null | undefined,
    progress: ImportBatchProgress,
  ) => ImportBatchProgressUpdateResult;
  finishBatch: (batchId: number, generation: number) => ImportBatchProgressUpdateResult;
  resetForVaultTransition: () => null;
  getDisplayProgress: () => ImportBatchProgress | null;
  getGeneration: () => number;
}

export function createImportBatchTracker(): ImportBatchTracker {
  let generation = 1;
  let seq = 0;
  const activeBatches = new Map<
    number,
    { session: VaultSessionRef; progress: ImportBatchProgress }
  >();

  const pickLatestProgress = (): ImportBatchProgress | null => {
    let latest: ImportBatchProgress | null = null;
    for (const entry of activeBatches.values()) {
      latest = entry.progress;
    }
    return latest;
  };

  return {
    beginBatch: (session, total, initialName) => {
      const batchId = ++seq;
      const initialProgress: ImportBatchProgress = {
        completed: 0,
        total,
        currentName: initialName?.trim() || "素材",
      };
      activeBatches.set(batchId, {
        session: {
          vaultInstanceKey: session.vaultInstanceKey,
          vaultEpoch: session.vaultEpoch,
        },
        progress: initialProgress,
      });
      return {
        batchId,
        generation,
        displayProgress: pickLatestProgress() ?? initialProgress,
      };
    },
    updateProgress: (batchId, batchGeneration, currentSession, progress) => {
      if (batchGeneration !== generation) {
        return { accepted: false, displayProgress: pickLatestProgress() };
      }
      const existing = activeBatches.get(batchId);
      if (!existing || !sessionsMatch(currentSession, existing.session)) {
        return { accepted: false, displayProgress: pickLatestProgress() };
      }
      existing.progress = progress;
      return { accepted: true, displayProgress: pickLatestProgress() };
    },
    finishBatch: (batchId, batchGeneration) => {
      if (batchGeneration !== generation) {
        return { accepted: false, displayProgress: pickLatestProgress() };
      }
      activeBatches.delete(batchId);
      return { accepted: true, displayProgress: pickLatestProgress() };
    },
    resetForVaultTransition: () => {
      generation += 1;
      activeBatches.clear();
      return null;
    },
    getDisplayProgress: () => pickLatestProgress(),
    getGeneration: () => generation,
  };
}

export async function runSessionBoundImageImportBatch(
  input: SessionBoundImportBatchInput,
): Promise<SessionBoundImportBatchResult> {
  const initial = input.getCurrentSession();
  if (!initial?.vaultInstanceKey) {
    return {
      captureSession: { vaultInstanceKey: "", vaultEpoch: 0 },
      abortedBySessionChange: true,
      importedItems: [],
      failedFiles: [],
    };
  }
  const captureSession: VaultSessionRef = {
    vaultInstanceKey: initial.vaultInstanceKey,
    vaultEpoch: initial.vaultEpoch,
  };
  const pinnedBoardSlugs = [...input.boardSlugs];
  const isSessionCurrent = () => sessionsMatch(input.getCurrentSession(), captureSession);
  const importedItems: InspirationViewItem[] = [];
  const failedFiles: Array<{ fileName: string; error: unknown }> = [];
  const total = input.files.length;

  if (total > 0) {
    input.onProgress?.({
      completed: 0,
      total,
      currentName: input.files[0]?.name?.trim() || "素材",
    });
  }

  for (let index = 0; index < input.files.length; index += 1) {
    const file = input.files[index];
    if (!file) {
      continue;
    }
    if (!isSessionCurrent()) {
      return {
        captureSession,
        abortedBySessionChange: true,
        importedItems: [],
        failedFiles: [],
      };
    }
    const cleanName = file.name?.trim() || `clipboard-${Date.now()}.png`;
    try {
      const baseTitle = cleanName.replace(/\.[^.]+$/, "").trim() || "灵感截图";
      const res = await importImageBinary(
        input.bridge,
        file,
        {
          fileName: cleanName,
          title: baseTitle,
          captureSource: input.captureSource,
          boardSlugs: pinnedBoardSlugs,
          expectedSession: captureSession,
        },
        { isSessionActive: isSessionCurrent },
      );
      if (!isSessionCurrent()) {
        return {
          captureSession,
          abortedBySessionChange: true,
          importedItems: [],
          failedFiles: [],
        };
      }
      const hydrated = hydrateInspiration(res.inspiration);
      importedItems.push(hydrated);
      const progress: ImportBatchProgress = {
        completed: index + 1,
        total,
        currentName: cleanName,
      };
      input.onItemImported?.(hydrated, progress);
      input.onProgress?.(progress);
    } catch (error) {
      const errCode =
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        typeof (error as { code?: unknown }).code === "string"
          ? (error as { code: string }).code
          : "";
      if (
        !isSessionCurrent() ||
        errCode === "VAULT_TARGET_MISMATCH" ||
        errCode === "VAULT_NOT_OPEN"
      ) {
        return {
          captureSession,
          abortedBySessionChange: true,
          importedItems: [],
          failedFiles: [],
        };
      }
      failedFiles.push({ fileName: file.name || "截图", error });
      input.onProgress?.({
        completed: index + 1,
        total,
        currentName: cleanName,
      });
    }
  }

  if (!isSessionCurrent()) {
    return {
      captureSession,
      abortedBySessionChange: true,
      importedItems: [],
      failedFiles: [],
    };
  }

  return {
    captureSession,
    abortedBySessionChange: false,
    importedItems,
    failedFiles,
  };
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
    document.documentElement.style.backgroundColor = domTheme === "dark" ? "#09090B" : "#F8F5EF";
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

export function advancePaginationOffset(
  currentOffset: number | null,
  delta: number,
): number | null {
  if (currentOffset === null) {
    return null;
  }
  return Math.max(0, currentOffset + delta);
}

export interface SessionPaginationCursorGuard {
  getState: () => {
    offset: number | null;
    hasMore: boolean;
    motion: {
      sessionKey: string;
      initialized: boolean;
      video: { offset: number; hasMore: boolean };
      gif: { offset: number; hasMore: boolean };
    };
  };
  applyPage: (
    requestSession: VaultSessionRef | null | undefined,
    activeSession: VaultSessionRef | null | undefined,
    page: { nextOffset: number | null; hasMore: boolean; itemCount: number },
    previousOffset?: number,
  ) => boolean;
  advanceForImport: (
    requestSession: VaultSessionRef | null | undefined,
    activeSession: VaultSessionRef | null | undefined,
    delta: number,
  ) => boolean;
  initMotion: (
    requestSession: VaultSessionRef | null | undefined,
    activeSession: VaultSessionRef | null | undefined,
    videoPage: { nextOffset: number | null; hasMore: boolean; itemCount: number },
    gifPage: { nextOffset: number | null; hasMore: boolean; itemCount: number },
  ) => boolean;
  resetForVaultTransition: () => void;
}

export function createSessionPaginationCursorGuard(): SessionPaginationCursorGuard {
  let offset: number | null = null;
  let hasMore = false;
  let motion = {
    sessionKey: "",
    initialized: false,
    video: { offset: 0, hasMore: false },
    gif: { offset: 0, hasMore: false },
  };
  const keyOf = (s: VaultSessionRef | null | undefined) =>
    s ? `${s.vaultInstanceKey}:${s.vaultEpoch}` : "";

  return {
    getState: () => ({
      offset,
      hasMore,
      motion: {
        sessionKey: motion.sessionKey,
        initialized: motion.initialized,
        video: { ...motion.video },
        gif: { ...motion.gif },
      },
    }),
    applyPage: (requestSession, activeSession, page, previousOffset = 0) => {
      if (!sessionsMatch(requestSession, activeSession)) {
        return false;
      }
      offset = page.nextOffset ?? (page.hasMore ? previousOffset + page.itemCount : null);
      hasMore = page.hasMore;
      return true;
    },
    advanceForImport: (requestSession, activeSession, delta) => {
      if (!sessionsMatch(requestSession, activeSession)) {
        return false;
      }
      offset = advancePaginationOffset(offset, delta);
      return true;
    },
    initMotion: (requestSession, activeSession, videoPage, gifPage) => {
      if (!sessionsMatch(requestSession, activeSession)) {
        return false;
      }
      motion = {
        sessionKey: keyOf(requestSession),
        initialized: true,
        video: { offset: videoPage.nextOffset ?? videoPage.itemCount, hasMore: videoPage.hasMore },
        gif: { offset: gifPage.nextOffset ?? gifPage.itemCount, hasMore: gifPage.hasMore },
      };
      return true;
    },
    resetForVaultTransition: () => {
      offset = null;
      hasMore = false;
      motion = {
        sessionKey: "",
        initialized: false,
        video: { offset: 0, hasMore: false },
        gif: { offset: 0, hasMore: false },
      };
    },
  };
}

export function removeLoadedInspiration(
  current: readonly InspirationViewItem[],
  currentOffset: number | null,
  deletedId: string,
): {
  removed: boolean;
  nextInspirations: InspirationViewItem[];
  nextOffset: number | null;
} {
  if (!current.some((item) => item.id === deletedId)) {
    return {
      removed: false,
      nextInspirations: current as InspirationViewItem[],
      nextOffset: currentOffset,
    };
  }
  return {
    removed: true,
    nextInspirations: current.filter((item) => item.id !== deletedId),
    nextOffset: advancePaginationOffset(currentOffset, -1),
  };
}

export async function recalibrateLoadedInspirationsPage(
  bridge: Pick<BowerHostBridge, "inspirations">,
  prevInspirations: readonly InspirationViewItem[],
  limit: number,
): Promise<ListInspirationsPageResult> {
  const prevById = new Map(prevInspirations.map((item) => [item.id, item]));
  return listInspirationsPage(
    bridge,
    {
      includeDemo: true,
      offset: 0,
      limit: Math.max(1, Math.min(500, limit)),
      compact: true,
    },
    prevById,
  );
}

/**
 * Hydrates cross-page search or filter hits that were not yet loaded into the initial page,
 * fetching full items via `inspirations.get` only when only IDs are supplied.
 */
export async function hydrateCrossPageMatches(
  bridge: Pick<BowerHostBridge, "inspirations">,
  loadedById: ReadonlyMap<string, InspirationViewItem>,
  matchedItemsOrIds: readonly (InspirationMeta | string)[],
): Promise<InspirationViewItem[]> {
  const results: InspirationViewItem[] = [];
  const missingIds: string[] = [];

  for (const entry of matchedItemsOrIds) {
    if (typeof entry === "string") {
      if (!loadedById.has(entry)) {
        missingIds.push(entry);
      }
      continue;
    }
    const existing = loadedById.get(entry.id);
    if (!existing) {
      results.push(hydrateInspiration(entry));
    }
  }

  if (missingIds.length > 0 && typeof bridge.inspirations.get === "function") {
    const fetched = await Promise.all(
      missingIds.map((id) => bridge.inspirations.get(id).catch(() => null)),
    );
    for (const item of fetched) {
      if (item) {
        results.push(hydrateInspiration(item));
      }
    }
  }

  return results;
}

export function mergeInspirationsForDisplay(
  loaded: readonly InspirationViewItem[],
  supplementalById: ReadonlyMap<string, InspirationViewItem>,
  useSupplemental: boolean,
): InspirationViewItem[] {
  if (!useSupplemental || supplementalById.size === 0) {
    return loaded as InspirationViewItem[];
  }
  const seen = new Set<string>(loaded.map((item) => item.id));
  const merged = [...loaded];
  for (const [id, item] of supplementalById.entries()) {
    if (!seen.has(id)) {
      seen.add(id);
      merged.push(item);
    }
  }
  return merged;
}

function patchInspirationArray(
  current: readonly InspirationViewItem[],
  incoming: InspirationMeta,
  mode: "created" | "updated",
  activeBoardSlug?: string,
): {
  next: InspirationViewItem[];
  hydrated: InspirationViewItem;
  inserted: boolean;
  matched: boolean;
} {
  const existingIdx = current.findIndex((item) => item.id === incoming.id);
  const existing = existingIdx >= 0 ? current[existingIdx] : undefined;
  const hydrated = hydrateInspiration(incoming, existing);
  if (existingIdx >= 0) {
    if (hydrated === existing) {
      return {
        next: current as InspirationViewItem[],
        hydrated,
        inserted: false,
        matched: true,
      };
    }
    const copy = current.slice();
    copy[existingIdx] = hydrated;
    return { next: copy, hydrated, inserted: false, matched: true };
  }
  if (mode === "created") {
    if (activeBoardSlug && !incoming.boardSlugs.includes(activeBoardSlug)) {
      return {
        next: current as InspirationViewItem[],
        hydrated,
        inserted: false,
        matched: false,
      };
    }
    return { next: [hydrated, ...current], hydrated, inserted: true, matched: false };
  }
  // Never prepend unknown `updated` items into loaded pages (preserves pagination order & offsets).
  return { next: current as InspirationViewItem[], hydrated, inserted: false, matched: false };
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
  const nextScopeCounts = "scopeCounts" in event ? event.scopeCounts : undefined;

  if (event.type === "vault:reconciled") {
    return {
      handled: false,
      needsFullRefresh: true,
      nextCounts: event.counts,
      ...(nextScopeCounts ? { nextScopeCounts } : {}),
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
      ...(nextScopeCounts ? { nextScopeCounts } : {}),
    };
  }

  if (
    event.type === "inspiration:created" ||
    (event.type === "entity-mutation" &&
      event.entity === "inspiration" &&
      event.action === "created")
  ) {
    if (!event.inspiration) {
      return {
        handled: false,
        needsFullRefresh: true,
        nextCounts: event.counts,
        ...(nextScopeCounts ? { nextScopeCounts } : {}),
      };
    }
    const patched = patchInspirationArray(
      state.inspirations,
      event.inspiration,
      "created",
      state.activeBoardSlug,
    );
    if (!patched.inserted && !patched.matched) {
      return {
        handled: false,
        needsFullRefresh: false,
        nextCounts: event.counts,
        ...(nextScopeCounts ? { nextScopeCounts } : {}),
        shouldPulseRibbon: true,
        createdInspirationId: patched.hydrated.id,
        updatedInspiration: patched.hydrated,
      };
    }
    return {
      handled: true,
      needsFullRefresh: false,
      nextInspirations: patched.next,
      nextCounts: event.counts,
      ...(nextScopeCounts ? { nextScopeCounts } : {}),
      offsetDelta: patched.inserted ? 1 : 0,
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
      return {
        handled: false,
        needsFullRefresh: true,
        nextCounts: event.counts,
        ...(nextScopeCounts ? { nextScopeCounts } : {}),
      };
    }
    const patched = patchInspirationArray(state.inspirations, event.inspiration, "updated");
    if (!patched.matched) {
      return {
        handled: false,
        needsFullRefresh: false,
        nextCounts: event.counts,
        ...(nextScopeCounts ? { nextScopeCounts } : {}),
        updatedInspiration: patched.hydrated,
      };
    }
    return {
      handled: true,
      needsFullRefresh: false,
      nextInspirations: patched.next,
      nextCounts: event.counts,
      ...(nextScopeCounts ? { nextScopeCounts } : {}),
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
      return {
        handled: false,
        needsFullRefresh: true,
        nextCounts: event.counts,
        ...(nextScopeCounts ? { nextScopeCounts } : {}),
      };
    }
    const wasLoaded = state.inspirations.some((item) => item.id === deletedId);
    return {
      handled: true,
      needsFullRefresh: false,
      ...(wasLoaded
        ? { nextInspirations: state.inspirations.filter((item) => item.id !== deletedId) }
        : {}),
      nextCounts: event.counts,
      ...(nextScopeCounts ? { nextScopeCounts } : {}),
      offsetDelta: wasLoaded ? -1 : 0,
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
      return {
        handled: false,
        needsFullRefresh: true,
        nextCounts: event.counts,
        ...(nextScopeCounts ? { nextScopeCounts } : {}),
      };
    }
    return {
      handled: true,
      needsFullRefresh: false,
      nextBoards: patchBySlug(state.boards, event.board),
      nextCounts: event.counts,
      ...(nextScopeCounts ? { nextScopeCounts } : {}),
    };
  }

  if (
    event.type === "board:deleted" ||
    (event.type === "entity-mutation" && event.entity === "board" && event.action === "deleted")
  ) {
    const slug = event.slug;
    if (!slug) {
      return {
        handled: false,
        needsFullRefresh: true,
        nextCounts: event.counts,
        ...(nextScopeCounts ? { nextScopeCounts } : {}),
      };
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
      ...(nextScopeCounts ? { nextScopeCounts } : {}),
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
      return {
        handled: false,
        needsFullRefresh: true,
        nextCounts: event.counts,
        ...(nextScopeCounts ? { nextScopeCounts } : {}),
      };
    }
    return {
      handled: true,
      needsFullRefresh: false,
      nextTastes: patchBySlug(state.tastes, tastePayload),
      nextCounts: event.counts,
      ...(nextScopeCounts ? { nextScopeCounts } : {}),
      upsertedTasteSlug: tastePayload.slug,
    };
  }

  if (
    event.type === "taste:deleted" ||
    (event.type === "entity-mutation" && event.entity === "taste" && event.action === "deleted")
  ) {
    const slug = event.slug;
    if (!slug) {
      return {
        handled: false,
        needsFullRefresh: true,
        nextCounts: event.counts,
        ...(nextScopeCounts ? { nextScopeCounts } : {}),
      };
    }
    return {
      handled: true,
      needsFullRefresh: false,
      nextTastes: state.tastes.filter((t) => t.slug !== slug),
      nextCounts: event.counts,
      ...(nextScopeCounts ? { nextScopeCounts } : {}),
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
      return {
        handled: false,
        needsFullRefresh: true,
        nextCounts: event.counts,
        ...(nextScopeCounts ? { nextScopeCounts } : {}),
      };
    }
    return {
      handled: true,
      needsFullRefresh: false,
      nextComponents: patchBySlug(state.components, event.component),
      nextCounts: event.counts,
      ...(nextScopeCounts ? { nextScopeCounts } : {}),
    };
  }

  if (
    event.type === "component:deleted" ||
    (event.type === "entity-mutation" && event.entity === "component" && event.action === "deleted")
  ) {
    const slug = event.slug;
    if (!slug) {
      return {
        handled: false,
        needsFullRefresh: true,
        nextCounts: event.counts,
        ...(nextScopeCounts ? { nextScopeCounts } : {}),
      };
    }
    return {
      handled: true,
      needsFullRefresh: false,
      nextComponents: state.components.filter((c) => c.slug !== slug),
      nextCounts: event.counts,
      ...(nextScopeCounts ? { nextScopeCounts } : {}),
    };
  }

  return {
    handled: false,
    needsFullRefresh: true,
    nextCounts: event.counts,
    ...(nextScopeCounts ? { nextScopeCounts } : {}),
  };
}

export function hydrateComponentMeta(meta: ComponentMeta): ComponentMeta {
  return {
    ...meta,
    sourceInspirationIds: [...meta.sourceInspirationIds],
    ...(meta.tags ? { tags: [...meta.tags] } : {}),
    ...(meta.runtimeDeps ? { runtimeDeps: [...meta.runtimeDeps] } : {}),
  };
}

export function hydrateComponentDetail(
  detail: ComponentDetail | null | undefined,
): ComponentDetail | null {
  if (!detail) {
    return null;
  }
  return {
    meta: hydrateComponentMeta(detail.meta),
    code: detail.code,
  };
}

export function hydrateComponentsList(
  components: readonly ComponentMeta[],
  prevBySlug?: ReadonlyMap<string, ComponentMeta>,
): ComponentMeta[] {
  return components.map((component) => {
    const prev = prevBySlug?.get(component.slug);
    if (
      prev &&
      prev.version === component.version &&
      prev.updatedAt === component.updatedAt &&
      prev.name === component.name &&
      prev.status === component.status
    ) {
      return prev;
    }
    return hydrateComponentMeta(component);
  });
}

export const STUDIO_AI_TRIMMED_CODE_PLACEHOLDER = "/* 源码已省略 */";

export function isTrimmedAiProposalCode(code: string): boolean {
  return code.trim() === STUDIO_AI_TRIMMED_CODE_PLACEHOLDER;
}

export function isComponentAiJob(job: AiJobRecord): boolean {
  return job.kind === "component-replication" || job.kind === "component-refine";
}

export function extractAiComponentProposal(job: AiJobRecord): AiComponentProposal | null {
  return job.componentReplicationResult ?? job.componentRefineResult ?? null;
}

export function hydrateComponentAiProposal(proposal: AiComponentProposal): AiComponentProposal {
  return {
    ...proposal,
    runtimeDeps: [...proposal.runtimeDeps],
    aestheticTags: [...proposal.aestheticTags],
    warnings: [...proposal.warnings],
    ...(proposal.previewParams
      ? {
          previewParams: {
            ...proposal.previewParams,
            viewport: { ...proposal.previewParams.viewport },
            defaultProps: { ...proposal.previewParams.defaultProps },
          },
        }
      : {}),
  };
}

export function hydrateAiJobRecord(job: AiJobRecord): AiJobRecord {
  const replication = job.componentReplicationResult
    ? hydrateComponentAiProposal(job.componentReplicationResult)
    : undefined;
  const refine = job.componentRefineResult
    ? hydrateComponentAiProposal(job.componentRefineResult)
    : undefined;
  return {
    ...job,
    sourceInspirationIds: [...job.sourceInspirationIds],
    ...(replication ? { componentReplicationResult: replication } : {}),
    ...(refine ? { componentRefineResult: refine } : {}),
  };
}
