import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  AsyncMutex,
  assertCanonicalPathInside,
  removeFileIfExists,
  resolveBowerCacheRoot,
  writeFileAtomic,
  writeJsonAtomic,
} from "@bower/core";
import {
  type CatalogCategories,
  type CatalogDetail,
  type CatalogDetailRecord,
  CatalogDetailSchema,
  type CatalogItem,
  type CatalogMediaKind,
  type CatalogMediaResult,
  CatalogPageSchema,
  type CatalogSnapshot,
  CatalogSnapshotSchema,
  type CatalogStatus,
  type CatalogStyleRegistryEntry,
  isKebabCaseSlug,
} from "@bower/shared";

export const BOWER_OFFICIAL_API_ORIGIN = "https://bower.gyanano.com" as const;
export const BOWER_EFFECT_MEDIA_HOST = "bdadzkihfhhcbtfdibkw.supabase.co" as const;
export const CATALOG_CACHE_DIRNAME = "catalog" as const;
export const CATALOG_REFRESH_DEBOUNCE_MS = 2_000;
export const CATALOG_ENTER_REFRESH_MS = 5 * 60_000;
export const CATALOG_NETWORK_RESUME_DEBOUNCE_MS = 1_500;
export const CATALOG_MANUAL_COOLDOWN_MS = 5_000;
export const CATALOG_MAX_DRIFT_RETRIES = 2;
export const CATALOG_REQUEST_TIMEOUT_MS = 15_000;
export const CATALOG_JSON_MAX_BYTES = 4 * 1024 * 1024;

export const CATALOG_MEDIA_LIMITS = {
  maxMediaFiles: 120,
  maxTotalBytes: 64 * 1024 * 1024,
  maxCoverBytes: 3 * 1024 * 1024,
  maxVideoBytes: 12 * 1024 * 1024,
} as const;

export type CatalogMediaLimits = {
  [K in keyof typeof CATALOG_MEDIA_LIMITS]: number;
};

export interface CatalogServiceOptions {
  cacheRoot?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  mediaLimits?: Partial<CatalogMediaLimits>;
  requestTimeoutMs?: number;
  onStatusChange?: (status: CatalogStatus) => void;
}

interface ActivePointer {
  version: 1;
  catalogHash: string;
  snapshotFile: string;
  fetchedAt: string;
  firstPageEtag?: string | null;
}

interface MediaIndexEntry {
  slug: string;
  kind: CatalogMediaKind;
  fileName: string;
  bytes: number;
  contentType: "image/webp" | "video/mp4";
  lastUsedAt: number;
  catalogHash: string;
  sourceUrl: string;
}

interface MediaIndex {
  version: 1;
  entries: MediaIndexEntry[];
}

const EMPTY_MEDIA_INDEX: MediaIndex = { version: 1, entries: [] };

function isValidMediaUrl(
  rawUrl: string | null | undefined,
  slug: string,
  kind: CatalogMediaKind,
): string | null {
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password || parsed.port !== "") return null;
  if (parsed.origin !== BOWER_OFFICIAL_API_ORIGIN && parsed.hostname !== BOWER_EFFECT_MEDIA_HOST) {
    return null;
  }
  if (parsed.hostname !== BOWER_EFFECT_MEDIA_HOST) return null;
  if (parsed.pathname !== `/storage/v1/object/public/effect-media/${slug}/cover.webp`) return null;
  if (parsed.hash !== "") return null;
  const allowedKeys = new Set(["v"]);
  for (const key of parsed.searchParams.keys()) {
    if (!allowedKeys.has(key)) return null;
  }
  for (const value of parsed.searchParams.values()) {
    if (!/^\d{1,12}$/.test(value)) return null;
  }
  if (kind === "cover") {
    return parsed.pathname.endsWith("/cover.webp") ? parsed.href : null;
  }
  return parsed.pathname.endsWith("/preview.mp4") ? parsed.href : null;
}

function isValidVideoUrl(rawUrl: string | null | undefined, slug: string): string | null {
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password || parsed.port !== "") return null;
  if (parsed.hostname !== BOWER_EFFECT_MEDIA_HOST) return null;
  if (parsed.pathname !== `/storage/v1/object/public/effect-media/${slug}/preview.mp4`) return null;
  if (parsed.hash !== "") return null;
  for (const key of parsed.searchParams.keys()) {
    if (key !== "v") return null;
  }
  for (const value of parsed.searchParams.values()) {
    if (!/^\d{1,12}$/.test(value)) return null;
  }
  return parsed.href;
}

function sanitizeTranslation(value: unknown): { zh: string; en: string; ja: string } | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.zh !== "string" ||
    typeof record.en !== "string" ||
    typeof record.ja !== "string"
  ) {
    return null;
  }
  return { zh: record.zh, en: record.en, ja: record.ja };
}

function sanitizeCatalogItem(item: CatalogItem): CatalogItem {
  const cleanMedia: CatalogItem["media"] = {};
  if (item.media?.cover) cleanMedia.cover = item.media.cover;
  if (item.media?.webm) cleanMedia.webm = item.media.webm;
  if (item.media?.mp4) cleanMedia.mp4 = item.media.mp4;
  const clean: CatalogItem = {
    id: item.id,
    title: { zh: item.title.zh, en: item.title.en, ja: item.title.ja },
    category: item.category,
    origin: item.origin,
    media: cleanMedia,
    pick: Boolean(item.pick),
    hasDemo: Boolean(item.hasDemo),
  };
  if (item.style) clean.style = item.style;
  if (typeof item.aspect === "number" && Number.isFinite(item.aspect)) clean.aspect = item.aspect;
  return clean;
}

function sanitizeCategories(categories: CatalogCategories): CatalogCategories {
  const out: CatalogCategories = {};
  for (const [key, value] of Object.entries(categories)) {
    const clean = sanitizeTranslation(value);
    if (clean) out[key] = clean;
  }
  return out;
}

function sanitizeStyles(styles: readonly CatalogStyleRegistryEntry[]): CatalogStyleRegistryEntry[] {
  const out: CatalogStyleRegistryEntry[] = [];
  const seen = new Set<string>();
  for (const entry of styles) {
    const labels = sanitizeTranslation(entry.labels);
    if (!labels || seen.has(entry.id)) continue;
    seen.add(entry.id);
    out.push({ id: entry.id, labels });
  }
  return out;
}

function sanitizeDetail(detail: CatalogDetail): CatalogDetail {
  const cleanControls: CatalogDetail["controls"] = {};
  for (const [key, control] of Object.entries(detail.controls ?? {})) {
    const label = sanitizeTranslation(control.label);
    if (!label) continue;
    const description = control.description ? sanitizeTranslation(control.description) : null;
    const clean: CatalogDetail["controls"][string] = {
      type: control.type,
      default: control.default,
      label,
    };
    if (typeof control.min === "number") clean.min = control.min;
    if (typeof control.max === "number") clean.max = control.max;
    if (typeof control.step === "number") clean.step = control.step;
    if (typeof control.unit === "string") clean.unit = control.unit;
    if (description) clean.description = description;
    cleanControls[key] = clean;
  }
  const clean: CatalogDetail = {
    id: detail.id,
    title: { zh: detail.title.zh, en: detail.title.en, ja: detail.title.ja },
    category: detail.category,
    origin: detail.origin,
    media: sanitizeCatalogItem({
      ...detail,
      title: detail.title,
      category: detail.category,
      origin: detail.origin,
      media: detail.media ?? {},
      pick: detail.pick,
      hasDemo: detail.hasDemo,
    }).media,
    pick: Boolean(detail.pick),
    hasDemo: Boolean(detail.hasDemo),
    controls: cleanControls,
    catalogHash: detail.catalogHash,
  };
  if (detail.style) clean.style = detail.style;
  if (typeof detail.aspect === "number") clean.aspect = detail.aspect;
  if (detail.name) clean.name = detail.name;
  const description = detail.description ? sanitizeTranslation(detail.description) : null;
  if (description) clean.description = description;
  const access = detail.access ? sanitizeTranslation(detail.access) : null;
  if (access) clean.access = access;
  return clean;
}

function hasWebpMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  return (
    String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0, bytes[2] ?? 0, bytes[3] ?? 0) === "RIFF" &&
    String.fromCharCode(bytes[8] ?? 0, bytes[9] ?? 0, bytes[10] ?? 0, bytes[11] ?? 0) === "WEBP"
  );
}

function hasMp4Magic(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  return String.fromCharCode(bytes[4] ?? 0, bytes[5] ?? 0, bytes[6] ?? 0, bytes[7] ?? 0) === "ftyp";
}

function contentTypeBase(value: string | null): string {
  return (value ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

function formatError(err: unknown): string {
  if (err instanceof Error) return err.message.slice(0, 400);
  return String(err).slice(0, 400);
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new Error("CATALOG_REQUEST_TIMEOUT"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("CATALOG_REQUEST_TIMEOUT"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

async function readResponseBytesLimited(
  response: Response,
  maxBytes: number,
  signal: AbortSignal | undefined,
  label: string,
): Promise<Uint8Array> {
  const declaredHeader = response.headers.get("content-length");
  if (declaredHeader !== null && declaredHeader.trim() !== "") {
    const declared = Number(declaredHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      try {
        await response.body?.cancel?.();
      } catch {
        // Ignore body cancellation failures.
      }
      throw new Error(`${label} content-length exceeds limit`);
    }
  }
  const body = response.body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const result = await raceWithAbort(reader.read(), signal);
        if (result.done) break;
        const value = result.value;
        const chunk =
          value instanceof Uint8Array
            ? value
            : value
              ? new Uint8Array(value as ArrayBufferLike)
              : new Uint8Array(0);
        total += chunk.byteLength;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // Ignore reader cancellation failures.
          }
          throw new Error(`${label} response exceeds limit`);
        }
        if (chunk.byteLength > 0) chunks.push(chunk);
      }
    } catch (err) {
      try {
        await reader.cancel();
      } catch {
        // Ignore reader cancellation failures.
      }
      throw err;
    }
    const combined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return combined;
  }
  if (typeof response.arrayBuffer === "function") {
    const buffer = await raceWithAbort(response.arrayBuffer(), signal);
    const bytes = new Uint8Array(buffer);
    if (bytes.byteLength > maxBytes) throw new Error(`${label} response exceeds limit`);
    return bytes;
  }
  if (typeof response.text === "function") {
    const text = await raceWithAbort(response.text(), signal);
    const bytes = new TextEncoder().encode(text);
    if (bytes.byteLength > maxBytes) throw new Error(`${label} response exceeds limit`);
    return bytes;
  }
  throw new Error(`${label} response body is not readable`);
}

function assertSafeSegment(segment: string): string {
  if (
    !segment ||
    segment === "." ||
    segment === ".." ||
    segment.includes("\0") ||
    segment.includes("/") ||
    segment.includes("\\")
  ) {
    throw new Error(`Unsafe catalog cache path segment: ${segment}`);
  }
  return segment;
}

export class CatalogService {
  readonly catalogRoot: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly limits: CatalogMediaLimits;
  private readonly requestTimeoutMs: number;
  private readonly onStatusChange?: (status: CatalogStatus) => void;

  private activeSnapshot: CatalogSnapshot | null = null;
  private activePointer: ActivePointer | null = null;
  private lastCheckedAt: number | null = null;
  private lastError: string | null = null;
  private refreshing = false;
  private revision = 0;
  private loadedFromDisk = false;
  private lastManualRefreshAt = 0;
  private networkResumeTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshPromise: Promise<CatalogStatus> | null = null;
  private readonly mediaMutex = new AsyncMutex();
  private initializePromise: Promise<void> | null = null;
  private readonly detailInFlight = new Map<string, Promise<CatalogDetailRecord | null>>();
  private readonly mediaInFlight = new Map<string, Promise<CatalogMediaResult | null>>();
  private lastEmittedStatusKey: string | null = null;

  constructor(options: CatalogServiceOptions = {}) {
    const cacheRoot =
      options.cacheRoot ??
      resolveBowerCacheRoot({
        cacheRootOverride: process.env.BOWER_CACHE_DIR?.trim() || undefined,
      });
    this.catalogRoot = path.join(path.resolve(cacheRoot), CATALOG_CACHE_DIRNAME);
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.now = options.now ?? (() => Date.now());
    this.limits = { ...CATALOG_MEDIA_LIMITS, ...(options.mediaLimits ?? {}) } as CatalogMediaLimits;
    this.requestTimeoutMs = options.requestTimeoutMs ?? CATALOG_REQUEST_TIMEOUT_MS;
    this.onStatusChange = options.onStatusChange;
  }

  getCacheRoot(): string {
    return this.catalogRoot;
  }

  private safePath(...segments: string[]): string {
    const clean = segments.map((segment) => assertSafeSegment(segment));
    const resolved = path.resolve(this.catalogRoot, ...clean);
    return assertCanonicalPathInside(this.catalogRoot, resolved);
  }

  private statusEmissionKey(): string {
    return JSON.stringify({
      snapshotHash: this.activeSnapshot?.catalogHash ?? null,
      lastCheckedAt: this.lastCheckedAt,
      lastError: this.lastError,
      refreshing: this.refreshing,
      revision: this.revision,
    });
  }

  private emitStatus(): void {
    const key = this.statusEmissionKey();
    if (key === this.lastEmittedStatusKey) return;
    this.lastEmittedStatusKey = key;
    this.onStatusChange?.(this.getStatus());
  }

  getStatus(): CatalogStatus {
    return {
      snapshot: this.activeSnapshot,
      lastCheckedAt: this.lastCheckedAt,
      lastError: this.lastError,
      refreshing: this.refreshing,
      revision: this.revision,
    };
  }

  async initialize(): Promise<void> {
    if (this.loadedFromDisk) return;
    if (this.initializePromise) return this.initializePromise;
    this.initializePromise = (async () => {
      await fsp.mkdir(this.catalogRoot, { recursive: true });
      await this.loadActiveFromDisk();
      await this.mediaMutex.runExclusive(async () => {
        await this.reconcileMediaIndexLocked();
      });
      this.loadedFromDisk = true;
    })();
    try {
      await this.initializePromise;
    } finally {
      this.initializePromise = null;
    }
  }

  private async loadActiveFromDisk(): Promise<void> {
    try {
      const pointerPath = this.safePath("active.json");
      const raw = await fsp.readFile(pointerPath, "utf8");
      const parsed = JSON.parse(raw) as Partial<ActivePointer>;
      if (
        parsed.version !== 1 ||
        typeof parsed.catalogHash !== "string" ||
        !/^[0-9a-f]{64}$/.test(parsed.catalogHash) ||
        typeof parsed.snapshotFile !== "string"
      ) {
        return;
      }
      const snapshotFile = parsed.snapshotFile;
      if (
        snapshotFile.includes("..") ||
        path.isAbsolute(snapshotFile) ||
        !/^[a-zA-Z0-9/_.-]+$/.test(snapshotFile)
      ) {
        return;
      }
      const snapshotPath = assertCanonicalPathInside(
        this.catalogRoot,
        path.resolve(this.catalogRoot, snapshotFile),
      );
      const snapshotRaw = await fsp.readFile(snapshotPath, "utf8");
      const snapshot = CatalogSnapshotSchema.parse(JSON.parse(snapshotRaw));
      if (snapshot.catalogHash !== parsed.catalogHash) return;
      if (
        snapshot.items.length !== snapshot.total ||
        new Set(snapshot.items.map((item) => item.id)).size !== snapshot.total
      ) {
        return;
      }
      this.activeSnapshot = snapshot;
      this.activePointer = {
        version: 1,
        catalogHash: snapshot.catalogHash,
        snapshotFile,
        fetchedAt: snapshot.fetchedAt,
        firstPageEtag: typeof parsed.firstPageEtag === "string" ? parsed.firstPageEtag : null,
      };
      const checked = snapshot.lastCheckedAt ? Date.parse(snapshot.lastCheckedAt) : NaN;
      this.lastCheckedAt = Number.isFinite(checked) ? checked : Date.parse(snapshot.fetchedAt);
      if (!Number.isFinite(this.lastCheckedAt)) this.lastCheckedAt = null;
      this.revision += 1;
    } catch {
      // Missing/corrupt cache simply falls back to first-run empty state.
      this.activeSnapshot = null;
      this.activePointer = null;
      this.lastCheckedAt = null;
    }
  }

  private async fetchWithTimeout<T>(
    url: string,
    init: RequestInit | undefined,
    consume: (response: Response, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.requestTimeoutMs);
    timer.unref?.();
    try {
      const response = await this.fetchImpl(url, {
        ...init,
        redirect: "manual",
        credentials: "omit",
        signal: controller.signal,
      });
      this.assertSameOriginRedirect(response, url);
      return await consume(response, controller.signal);
    } catch (err) {
      if (timedOut) {
        throw new Error(`CATALOG_REQUEST_TIMEOUT: ${url}`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  private assertSameOriginRedirect(response: Response, requestUrl: string): void {
    if (
      response.status === 301 ||
      response.status === 302 ||
      response.status === 303 ||
      response.status === 307 ||
      response.status === 308
    ) {
      const location = response.headers.get("location");
      if (!location) throw new Error("Redirect response without Location header");
      let target: URL;
      try {
        target = new URL(location, requestUrl);
      } catch {
        throw new Error("Malformed redirect location");
      }
      if (target.origin !== new URL(requestUrl).origin) {
        throw new Error("Cross-origin redirect rejected for public catalog");
      }
      throw new Error("Catalog redirect is not followed automatically");
    }
  }

  private async fetchJson(
    url: string,
    options?: { ifNoneMatch?: string | null },
  ): Promise<{
    status: number;
    json?: unknown;
    etag: string | null;
  }> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (options?.ifNoneMatch) headers["If-None-Match"] = options.ifNoneMatch;
    return this.fetchWithTimeout(url, { headers }, async (response, signal) => {
      const etag = response.headers.get("etag");
      if (response.status === 304) {
        return { status: 304, etag };
      }
      if (!response.ok) {
        throw new Error(`Catalog request failed with HTTP ${response.status}`);
      }
      const bytes = await readResponseBytesLimited(
        response,
        CATALOG_JSON_MAX_BYTES,
        signal,
        "Catalog JSON",
      );
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        throw new Error("Catalog response is not valid UTF-8 JSON");
      }
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error("Catalog response is not valid JSON");
      }
      return { status: response.status, json, etag };
    });
  }

  private async fetchPage(
    cursor: string | null,
    options?: { ifNoneMatch?: string | null },
  ): Promise<{
    status: number;
    page?: ReturnType<typeof CatalogPageSchema.parse>;
    etag: string | null;
  }> {
    const params = new URLSearchParams({ limit: "100" });
    if (cursor) params.set("cursor", cursor);
    const url = `${BOWER_OFFICIAL_API_ORIGIN}/api/effects?${params.toString()}`;
    const response = await this.fetchJson(url, options);
    if (response.status === 304) {
      return { status: 304, etag: response.etag };
    }
    const page = CatalogPageSchema.parse(response.json);
    return { status: response.status, page, etag: response.etag };
  }

  private async writeActivePointer(pointer: ActivePointer): Promise<void> {
    await fsp.mkdir(this.catalogRoot, { recursive: true });
    const pointerPath = this.safePath("active.json");
    await writeJsonAtomic(pointerPath, pointer, { rootDir: this.catalogRoot });
  }

  private async writeSnapshotAndActivate(
    snapshot: CatalogSnapshot,
    firstPageEtag: string | null,
  ): Promise<void> {
    const snapshotsDir = this.safePath("snapshots");
    await fsp.mkdir(snapshotsDir, { recursive: true });
    const targetDir = assertCanonicalPathInside(
      this.catalogRoot,
      path.resolve(snapshotsDir, snapshot.catalogHash),
    );
    const targetFile = path.join(targetDir, "snapshot.json");
    try {
      const existingStats = await fsp.stat(targetDir);
      if (!existingStats.isDirectory()) throw new Error("Snapshot target is not a directory");
      await writeJsonAtomic(targetFile, snapshot, { rootDir: this.catalogRoot });
    } catch {
      const suffix = `${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
      const tmpDir = assertCanonicalPathInside(
        this.catalogRoot,
        path.resolve(this.catalogRoot, `.tmp-snapshot-${suffix}`),
      );
      await fsp.mkdir(tmpDir, { recursive: true });
      try {
        await writeJsonAtomic(path.join(tmpDir, "snapshot.json"), snapshot, {
          rootDir: this.catalogRoot,
        });
        await fsp.rename(tmpDir, targetDir);
      } catch (err) {
        await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
        throw err;
      }
    }
    const pointer: ActivePointer = {
      version: 1,
      catalogHash: snapshot.catalogHash,
      snapshotFile: `snapshots/${snapshot.catalogHash}/snapshot.json`,
      fetchedAt: snapshot.fetchedAt,
      firstPageEtag,
    };
    await this.writeActivePointer(pointer);
    this.activeSnapshot = snapshot;
    this.activePointer = pointer;
    this.lastCheckedAt = Date.parse(snapshot.fetchedAt);
    this.lastError = null;
    this.revision += 1;
    await this.mediaMutex
      .runExclusive(async () => {
        await this.reconcileMediaIndexLocked();
      })
      .catch(() => undefined);
    void this.cleanupOldSnapshots(snapshot.catalogHash).catch(() => undefined);
  }

  private async cleanupOldSnapshots(keepHash: string): Promise<void> {
    const snapshotsDir = this.safePath("snapshots");
    const entries = await fsp.readdir(snapshotsDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name === keepHash) continue;
      if (!entry.isDirectory()) continue;
      await fsp
        .rm(path.join(snapshotsDir, entry.name), { recursive: true, force: true })
        .catch(() => undefined);
    }
    const detailsDir = this.safePath("details");
    const detailEntries = await fsp.readdir(detailsDir, { withFileTypes: true }).catch(() => []);
    for (const entry of detailEntries) {
      if (entry.name === keepHash) continue;
      await fsp
        .rm(path.join(detailsDir, entry.name), { recursive: true, force: true })
        .catch(() => undefined);
    }
  }

  private async updateSnapshotLastChecked(): Promise<void> {
    if (!this.activeSnapshot || !this.activePointer) return;
    const checkedAt = new Date(this.now()).toISOString();
    const nextSnapshot: CatalogSnapshot = { ...this.activeSnapshot, lastCheckedAt: checkedAt };
    this.activeSnapshot = nextSnapshot;
    this.lastCheckedAt = Date.parse(checkedAt);
    try {
      const snapshotPath = assertCanonicalPathInside(
        this.catalogRoot,
        path.resolve(this.catalogRoot, this.activePointer.snapshotFile),
      );
      await writeJsonAtomic(snapshotPath, nextSnapshot, { rootDir: this.catalogRoot });
    } catch {
      // Cache persistence failure must not break refresh status.
    }
  }

  private async fetchCompleteSnapshot(): Promise<{
    snapshot: CatalogSnapshot;
    firstPageEtag: string | null;
    reusedNotModified: boolean;
  }> {
    let lastDriftReason = "Catalog drift retry exhausted";
    let unconditionalRetryUsed = false;
    for (let attempt = 0; attempt <= CATALOG_MAX_DRIFT_RETRIES; attempt += 1) {
      let firstPageEtag: string | null = null;
      const canReuseNotModified =
        attempt === 0 &&
        this.activeSnapshot !== null &&
        this.activePointer !== null &&
        this.activeSnapshot.items.length === this.activeSnapshot.total &&
        Boolean(this.activePointer.firstPageEtag);
      let firstResponse = await this.fetchPage(null, {
        ifNoneMatch: canReuseNotModified ? this.activePointer?.firstPageEtag : null,
      });
      if (firstResponse.status === 304) {
        if (canReuseNotModified && this.activeSnapshot && this.activePointer) {
          return {
            snapshot: this.activeSnapshot,
            firstPageEtag: this.activePointer.firstPageEtag ?? null,
            reusedNotModified: true,
          };
        }
        // A 304 without a complete matching local snapshot is never reusable. Retry once
        // without conditional headers; a second unexpected 304 fails without recursion.
        if (unconditionalRetryUsed) {
          throw new Error("CATALOG_UNEXPECTED_304");
        }
        unconditionalRetryUsed = true;
        const retry = await this.fetchPage(null, { ifNoneMatch: null });
        if (retry.status === 304 || !retry.page) {
          throw new Error("CATALOG_UNEXPECTED_304");
        }
        firstResponse = retry;
      }
      const firstPage = firstResponse.page;
      if (!firstPage) throw new Error("Catalog first page missing");
      firstPageEtag = firstResponse.etag;
      const expectedHash = firstPage.catalogHash;
      const expectedTotal = firstPage.total;
      const categories = sanitizeCategories(firstPage.categories);
      const styles = sanitizeStyles(firstPage.styles);
      const byId = new Map<string, CatalogItem>();
      const order: string[] = [];
      const consumePage = (page: ReturnType<typeof CatalogPageSchema.parse>): void => {
        if (page.catalogHash !== expectedHash) {
          throw new Error("CATALOG_HASH_DRIFT");
        }
        if (page.total !== expectedTotal) {
          throw new Error("CATALOG_TOTAL_DRIFT");
        }
        const pageCategories = sanitizeCategories(page.categories);
        const pageStyles = sanitizeStyles(page.styles);
        if (
          JSON.stringify(pageCategories) !== JSON.stringify(categories) ||
          JSON.stringify(pageStyles) !== JSON.stringify(styles)
        ) {
          throw new Error("CATALOG_CATEGORY_DRIFT");
        }
        for (const item of page.items) {
          const clean = sanitizeCatalogItem(item);
          if (byId.has(clean.id)) {
            throw new Error("CATALOG_DUPLICATE_ID");
          }
          byId.set(clean.id, clean);
          order.push(clean.id);
          if (order.length > expectedTotal) {
            throw new Error("CATALOG_TOTAL_OVERFLOW");
          }
        }
      };
      try {
        consumePage(firstPage);
        let cursor = firstPage.nextCursor;
        let guard = 0;
        while (cursor !== null) {
          guard += 1;
          if (guard > 200) throw new Error("CATALOG_PAGINATION_TOO_DEEP");
          const next = await this.fetchPage(cursor);
          if (next.status === 304 || !next.page) throw new Error("CATALOG_PAGE_UNEXPECTED_304");
          consumePage(next.page);
          cursor = next.page.nextCursor;
        }
        if (byId.size !== expectedTotal) {
          throw new Error("CATALOG_INCOMPLETE");
        }
        const fetchedAt = new Date(this.now()).toISOString();
        const snapshot: CatalogSnapshot = {
          version: 1,
          catalogHash: expectedHash,
          total: expectedTotal,
          categories,
          styles,
          items: order.map((id) => byId.get(id) as CatalogItem),
          fetchedAt,
          lastCheckedAt: fetchedAt,
        };
        CatalogSnapshotSchema.parse(snapshot);
        return { snapshot, firstPageEtag, reusedNotModified: false };
      } catch (err) {
        const message = formatError(err);
        if (message.includes("DRIFT") || message.includes("CATALOG_INCOMPLETE")) {
          lastDriftReason = message;
          continue;
        }
        throw err;
      }
    }
    throw new Error(lastDriftReason);
  }

  async refresh(options?: { manual?: boolean }): Promise<CatalogStatus> {
    await this.initialize();
    const manual = options?.manual === true;
    const now = this.now();
    if (manual) {
      if (now - this.lastManualRefreshAt < CATALOG_MANUAL_COOLDOWN_MS) {
        return this.getStatus();
      }
      this.lastManualRefreshAt = now;
    }
    if (this.refreshPromise) {
      return this.refreshPromise;
    }
    this.refreshing = true;
    this.emitStatus();
    const run = (async (): Promise<CatalogStatus> => {
      try {
        const result = await this.fetchCompleteSnapshot();
        if (result.reusedNotModified) {
          await this.updateSnapshotLastChecked();
          this.lastError = null;
        } else {
          await this.writeSnapshotAndActivate(result.snapshot, result.firstPageEtag);
        }
      } catch (err) {
        this.lastError = formatError(err);
      } finally {
        this.refreshing = false;
        this.emitStatus();
      }
      return this.getStatus();
    })();
    this.refreshPromise = run;
    try {
      return await run;
    } finally {
      if (this.refreshPromise === run) this.refreshPromise = null;
    }
  }

  scheduleStartupRefresh(): void {
    const timer = setTimeout(() => {
      void this.refresh({ manual: false });
    }, CATALOG_REFRESH_DEBOUNCE_MS);
    timer.unref?.();
  }

  async touch(
    source: "enter-official" | "network-resumed" | "startup" | "manual",
  ): Promise<CatalogStatus> {
    await this.initialize();
    if (source === "manual") {
      return this.refresh({ manual: true });
    }
    if (source === "startup") {
      this.scheduleStartupRefresh();
      return this.getStatus();
    }
    if (source === "enter-official") {
      const last = this.lastCheckedAt ?? 0;
      if (this.now() - last > CATALOG_ENTER_REFRESH_MS) {
        void this.refresh({ manual: false });
      }
      return this.getStatus();
    }
    // network-resumed: debounce 1.5s before validating the catalog.
    if (this.networkResumeTimer) {
      clearTimeout(this.networkResumeTimer);
    }
    this.networkResumeTimer = setTimeout(() => {
      this.networkResumeTimer = null;
      void this.refresh({ manual: false });
    }, CATALOG_NETWORK_RESUME_DEBOUNCE_MS);
    this.networkResumeTimer.unref?.();
    return this.getStatus();
  }

  private detailCachePath(hash: string, slug: string): string {
    assertSafeSegment(hash);
    assertSafeSegment(slug);
    return assertCanonicalPathInside(
      this.catalogRoot,
      path.resolve(this.catalogRoot, "details", hash, `${slug}.json`),
    );
  }

  private async readCachedDetail(
    slug: string,
    catalogHash?: string,
  ): Promise<CatalogDetailRecord | null> {
    const expectedHash = catalogHash ?? this.activeSnapshot?.catalogHash;
    if (!expectedHash) return null;
    try {
      const target = this.detailCachePath(expectedHash, slug);
      const raw = await fsp.readFile(target, "utf8");
      const record = JSON.parse(raw) as CatalogDetailRecord;
      if (
        record.slug !== slug ||
        record.catalogHash !== expectedHash ||
        !CatalogDetailSchema.safeParse(record.detail).success
      ) {
        return null;
      }
      return {
        slug: record.slug,
        catalogHash: record.catalogHash,
        fetchedAt: record.fetchedAt,
        detail: sanitizeDetail(record.detail),
      };
    } catch {
      return null;
    }
  }

  async getDetail(slug: string): Promise<CatalogDetailRecord | null> {
    if (!isKebabCaseSlug(slug)) return null;
    await this.initialize();
    const snapshot = this.activeSnapshot;
    if (!snapshot) return null;
    if (!snapshot.items.some((item) => item.id === slug)) return null;
    const catalogHash = snapshot.catalogHash;
    const key = `${catalogHash}:${slug}`;
    const existing = this.detailInFlight.get(key);
    if (existing) return existing;
    const run = this.fetchDetailForSnapshot(slug, catalogHash);
    this.detailInFlight.set(key, run);
    run.then(
      () => {
        if (this.detailInFlight.get(key) === run) this.detailInFlight.delete(key);
      },
      () => {
        if (this.detailInFlight.get(key) === run) this.detailInFlight.delete(key);
      },
    );
    return run;
  }

  private async fetchDetailForSnapshot(
    slug: string,
    catalogHash: string,
  ): Promise<CatalogDetailRecord | null> {
    const cached = await this.readCachedDetail(slug, catalogHash);
    if (cached) return cached;
    try {
      const url = `${BOWER_OFFICIAL_API_ORIGIN}/api/effects/${encodeURIComponent(slug)}`;
      const response = await this.fetchJson(url);
      if (!response.json) return null;
      const detail = sanitizeDetail(CatalogDetailSchema.parse(response.json));
      if (detail.id !== slug || detail.catalogHash !== catalogHash) {
        if (
          detail.catalogHash !== catalogHash &&
          this.activeSnapshot?.catalogHash === catalogHash
        ) {
          void this.refresh({ manual: false });
        }
        return null;
      }
      if (this.activeSnapshot?.catalogHash !== catalogHash) return null;
      const record: CatalogDetailRecord = {
        slug,
        catalogHash: detail.catalogHash,
        detail,
        fetchedAt: new Date(this.now()).toISOString(),
      };
      const target = this.detailCachePath(catalogHash, slug);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await writeJsonAtomic(target, record, { rootDir: this.catalogRoot });
      return record;
    } catch {
      // Read-only detail misses are best-effort offline; return any cached fallback without
      // mutating catalog status or emitting cascading notifications.
      return this.readCachedDetail(slug, catalogHash);
    }
  }

  private mediaDir(slug: string): string {
    assertSafeSegment(slug);
    return assertCanonicalPathInside(
      this.catalogRoot,
      path.resolve(this.catalogRoot, "media", slug),
    );
  }

  private async readMediaIndex(): Promise<MediaIndex> {
    try {
      const raw = await fsp.readFile(this.safePath("media-index.json"), "utf8");
      const parsed = JSON.parse(raw) as MediaIndex;
      if (parsed.version !== 1 || !Array.isArray(parsed.entries)) return { ...EMPTY_MEDIA_INDEX };
      const valid = parsed.entries.filter(
        (entry) =>
          entry &&
          typeof entry.slug === "string" &&
          isKebabCaseSlug(entry.slug) &&
          (entry.kind === "cover" || entry.kind === "video") &&
          typeof entry.fileName === "string" &&
          (entry.fileName === "cover.webp" || entry.fileName === "preview.mp4") &&
          typeof entry.bytes === "number" &&
          (entry.contentType === "image/webp" || entry.contentType === "video/mp4") &&
          typeof entry.lastUsedAt === "number" &&
          Number.isFinite(entry.lastUsedAt) &&
          typeof entry.catalogHash === "string" &&
          /^[0-9a-f]{64}$/.test(entry.catalogHash) &&
          typeof entry.sourceUrl === "string" &&
          entry.sourceUrl.length > 0,
      );
      return { version: 1, entries: valid };
    } catch {
      return { ...EMPTY_MEDIA_INDEX };
    }
  }

  private async writeMediaIndex(index: MediaIndex): Promise<void> {
    await writeJsonAtomic(this.safePath("media-index.json"), index, {
      rootDir: this.catalogRoot,
    });
  }

  private mediaFilePath(slug: string, fileName: string): string {
    if (fileName !== "cover.webp" && fileName !== "preview.mp4") {
      throw new Error(`Unsupported media cache file name: ${fileName}`);
    }
    return assertCanonicalPathInside(this.catalogRoot, path.resolve(this.mediaDir(slug), fileName));
  }

  private resolveItemMediaSourceUrl(
    item: CatalogItem,
    slug: string,
    kind: CatalogMediaKind,
  ): string | null {
    return kind === "cover"
      ? isValidMediaUrl(item.media?.cover, slug, "cover")
      : isValidVideoUrl(item.media?.mp4, slug);
  }

  private async readHeaderBytes(filePath: string): Promise<Uint8Array> {
    const handle = await fsp.open(filePath, "r");
    try {
      const buffer = Buffer.alloc(12);
      const { bytesRead } = await handle.read(buffer, 0, 12, 0);
      return new Uint8Array(buffer.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
  }

  private async applyMediaLimitsLocked(index: MediaIndex): Promise<void> {
    index.entries.sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    let totalBytes = index.entries.reduce((sum, entry) => sum + entry.bytes, 0);
    while (
      index.entries.length > this.limits.maxMediaFiles ||
      totalBytes > this.limits.maxTotalBytes
    ) {
      const evicted = index.entries.shift();
      if (!evicted) break;
      totalBytes -= evicted.bytes;
      try {
        await removeFileIfExists(this.mediaFilePath(evicted.slug, evicted.fileName));
      } catch {
        // Ignore stale eviction entries.
      }
    }
    await this.writeMediaIndex(index).catch(() => undefined);
  }

  private async pruneOrphanMediaFilesLocked(index: MediaIndex): Promise<void> {
    const mediaRoot = this.safePath("media");
    await fsp.mkdir(mediaRoot, { recursive: true });
    const expected = new Set(index.entries.map((entry) => `${entry.slug}/${entry.fileName}`));
    const entries = await fsp.readdir(mediaRoot, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const slugDir = path.join(mediaRoot, entry.name);
      if (entry.isSymbolicLink() || !entry.isDirectory() || !isKebabCaseSlug(entry.name)) {
        await fsp.rm(slugDir, { recursive: true, force: true }).catch(() => undefined);
        continue;
      }
      const files = await fsp.readdir(slugDir, { withFileTypes: true }).catch(() => []);
      for (const file of files) {
        const fullPath = path.join(slugDir, file.name);
        const rel = `${entry.name}/${file.name}`;
        if (file.isSymbolicLink() || !file.isFile() || !expected.has(rel)) {
          await fsp.rm(fullPath, { recursive: true, force: true }).catch(() => undefined);
        }
      }
      const remaining = await fsp.readdir(slugDir).catch(() => []);
      if (remaining.length === 0) {
        await fsp.rmdir(slugDir).catch(() => undefined);
      }
    }
  }

  private async reconcileMediaIndexLocked(): Promise<void> {
    const index = await this.readMediaIndex();
    const snapshot = this.activeSnapshot;
    const kept: MediaIndexEntry[] = [];
    for (const entry of index.entries) {
      const item = snapshot?.items.find((candidate) => candidate.id === entry.slug);
      const currentUrl = item ? this.resolveItemMediaSourceUrl(item, entry.slug, entry.kind) : null;
      const filePath = this.mediaFilePath(entry.slug, entry.fileName);
      if (
        !snapshot ||
        !item ||
        !currentUrl ||
        entry.catalogHash !== snapshot.catalogHash ||
        entry.sourceUrl !== currentUrl ||
        entry.fileName !== (entry.kind === "cover" ? "cover.webp" : "preview.mp4")
      ) {
        await removeFileIfExists(filePath).catch(() => undefined);
        continue;
      }
      try {
        const stat = await fsp.stat(filePath);
        const maxBytes =
          entry.kind === "cover" ? this.limits.maxCoverBytes : this.limits.maxVideoBytes;
        if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytes) {
          throw new Error("Invalid cached media size");
        }
        const header = await this.readHeaderBytes(filePath);
        const magicOk = entry.kind === "cover" ? hasWebpMagic(header) : hasMp4Magic(header);
        if (!magicOk) throw new Error("Invalid cached media magic");
        entry.bytes = stat.size;
        kept.push(entry);
      } catch {
        await removeFileIfExists(filePath).catch(() => undefined);
      }
    }
    index.entries = kept;
    await this.pruneOrphanMediaFilesLocked(index);
    await this.applyMediaLimitsLocked(index);
  }

  private async fetchMediaBytes(
    url: string,
    kind: CatalogMediaKind,
  ): Promise<{ bytes: Uint8Array; contentType: "image/webp" | "video/mp4" }> {
    const expected = kind === "cover" ? "image/webp" : "video/mp4";
    const maxBytes = kind === "cover" ? this.limits.maxCoverBytes : this.limits.maxVideoBytes;
    return this.fetchWithTimeout(
      url,
      { headers: { Accept: expected } },
      async (response, signal) => {
        if (!response.ok) throw new Error(`Media request failed with HTTP ${response.status}`);
        const contentType = contentTypeBase(response.headers.get("content-type"));
        if (contentType !== expected) {
          throw new Error(`Unexpected media content-type: ${contentType || "(missing)"}`);
        }
        const bytes = await readResponseBytesLimited(response, maxBytes, signal, "Media");
        if (bytes.byteLength === 0) {
          throw new Error("Media bytes are empty or exceed limit");
        }
        const magicOk = kind === "cover" ? hasWebpMagic(bytes) : hasMp4Magic(bytes);
        if (!magicOk) {
          throw new Error("Media file magic does not match its content-type");
        }
        return { bytes, contentType: expected as "image/webp" | "video/mp4" };
      },
    );
  }

  async getMedia(slug: string, kind: CatalogMediaKind): Promise<CatalogMediaResult | null> {
    if (!isKebabCaseSlug(slug)) return null;
    await this.initialize();
    const snapshot = this.activeSnapshot;
    if (!snapshot) return null;
    const item = snapshot.items.find((entry) => entry.id === slug);
    if (!item) return null;
    const sourceUrl = this.resolveItemMediaSourceUrl(item, slug, kind);
    if (!sourceUrl) return null;
    const snapshotHash = snapshot.catalogHash;
    const key = `${snapshotHash}:${slug}:${kind}`;
    const existing = this.mediaInFlight.get(key);
    if (existing) return existing;
    const run = this.loadMediaForSnapshot(snapshotHash, slug, kind, sourceUrl);
    this.mediaInFlight.set(key, run);
    run.then(
      () => {
        if (this.mediaInFlight.get(key) === run) this.mediaInFlight.delete(key);
      },
      () => {
        if (this.mediaInFlight.get(key) === run) this.mediaInFlight.delete(key);
      },
    );
    return run;
  }

  private async loadMediaForSnapshot(
    snapshotHash: string,
    slug: string,
    kind: CatalogMediaKind,
    sourceUrl: string,
  ): Promise<CatalogMediaResult | null> {
    const fileName = kind === "cover" ? "cover.webp" : "preview.mp4";
    const contentType = kind === "cover" ? "image/webp" : "video/mp4";

    const cached = await this.mediaMutex.runExclusive(async () => {
      if (!this.activeSnapshot || this.activeSnapshot.catalogHash !== snapshotHash) {
        return { state: "stale" as const };
      }
      const index = await this.readMediaIndex();
      const existingIndex = index.entries.findIndex(
        (entry) => entry.slug === slug && entry.kind === kind,
      );
      if (existingIndex >= 0) {
        const existing = index.entries[existingIndex];
        if (!existing) return { state: "miss" as const };
        const filePath = this.mediaFilePath(slug, existing.fileName);
        const matches =
          existing.catalogHash === snapshotHash &&
          existing.sourceUrl === sourceUrl &&
          existing.fileName === fileName;
        if (matches) {
          try {
            const bytes = new Uint8Array(await fsp.readFile(filePath));
            const magicOk = kind === "cover" ? hasWebpMagic(bytes) : hasMp4Magic(bytes);
            const maxBytes =
              kind === "cover" ? this.limits.maxCoverBytes : this.limits.maxVideoBytes;
            if (magicOk && bytes.byteLength > 0 && bytes.byteLength <= maxBytes) {
              existing.lastUsedAt = this.now();
              existing.bytes = bytes.byteLength;
              await this.writeMediaIndex(index).catch(() => undefined);
              return { state: "hit" as const, bytes };
            }
          } catch {
            // Drop corrupt/stale cache entries and refetch below.
          }
        }
        await removeFileIfExists(filePath).catch(() => undefined);
        index.entries.splice(existingIndex, 1);
        await this.applyMediaLimitsLocked(index).catch(() => undefined);
      }
      return { state: "miss" as const };
    });
    if (cached.state === "stale") return null;
    if (cached.state === "hit") {
      return {
        slug,
        kind,
        contentType,
        bytes: cached.bytes as Uint8Array<ArrayBuffer>,
      };
    }

    let fetched: { bytes: Uint8Array; contentType: "image/webp" | "video/mp4" };
    try {
      fetched = await this.fetchMediaBytes(sourceUrl, kind);
    } catch {
      // Offline/cache misses are read-only fallbacks; do not mutate catalog status or emit
      // notifications that could trigger renderer retry loops.
      return null;
    }
    if (fetched.bytes.byteLength > this.limits.maxTotalBytes) return null;
    return this.mediaMutex.runExclusive(async () => {
      const currentSnapshot = this.activeSnapshot;
      if (!currentSnapshot || currentSnapshot.catalogHash !== snapshotHash) return null;
      const currentItem = currentSnapshot.items.find((entry) => entry.id === slug);
      const currentUrl = currentItem
        ? this.resolveItemMediaSourceUrl(currentItem, slug, kind)
        : null;
      if (currentUrl !== sourceUrl) return null;
      const dir = this.mediaDir(slug);
      await fsp.mkdir(dir, { recursive: true });
      const targetPath = this.mediaFilePath(slug, fileName);
      await writeFileAtomic(targetPath, fetched.bytes, { rootDir: this.catalogRoot });
      const latestIndex = await this.readMediaIndex();
      const filtered = latestIndex.entries.filter(
        (entry) => !(entry.slug === slug && entry.kind === kind),
      );
      filtered.push({
        slug,
        kind,
        fileName,
        bytes: fetched.bytes.byteLength,
        contentType: fetched.contentType,
        lastUsedAt: this.now(),
        catalogHash: snapshotHash,
        sourceUrl,
      });
      await this.applyMediaLimitsLocked({ version: 1, entries: filtered });
      return {
        slug,
        kind,
        contentType: fetched.contentType,
        bytes: fetched.bytes as Uint8Array<ArrayBuffer>,
      };
    });
  }
}

export { validateCatalogMediaUrl };

function validateCatalogMediaUrl(
  rawUrl: string | null | undefined,
  slug: string,
  kind: CatalogMediaKind,
): boolean {
  if (kind === "cover") return isValidMediaUrl(rawUrl, slug, "cover") !== null;
  return isValidVideoUrl(rawUrl, slug) !== null;
}
