import fsp from "node:fs/promises";
import path from "node:path";
import {
  assertSha256Hex,
  BowerError,
  DEFAULT_THUMB_SIZE,
  THUMB_SIZES,
  type ThumbSize,
} from "@bower/shared";
import sharp from "sharp";
import { writeFileAtomic } from "./atomic-fs.js";
import {
  buildCanonicalThumbPath,
  resolveSafeThumbFilePath,
  resolveSafeThumbsRoot,
} from "./cache-paths.js";
import { extractPaletteFromRgba, SHARP_SAFE_OPTIONS } from "./palette.js";
import {
  assertCanonicalPathInside,
  resolveCanonicalPath,
  resolveSafeSubdir,
  verifyExistingFileInsideCanonicalRootAsync,
} from "./path-boundary.js";
import { transcodeThumbInWorker } from "./thumb-worker.js";

export const THUMB_WIDTH = DEFAULT_THUMB_SIZE;
export const THUMB_QUALITY = 82;
export const THUMB_WEBP_EFFORT = 2;
export const DEFAULT_THUMB_LRU_CAPACITY = 4096;

export interface ImageDimensions {
  width?: number;
  height?: number;
}

export interface ThumbGeneratedEntry {
  size: ThumbSize;
  thumbPath: string;
  sizeBytes: number;
  mtimeMs: number;
  generated: boolean;
}

export interface ThumbGenerationResult extends ImageDimensions {
  thumbPath: string;
  generated: boolean;
  paletteOklch: string[];
  generatedPaths?: string[];
  entries?: ThumbGeneratedEntry[];
}

export interface ThumbCacheEntry {
  vaultInstanceKey: string;
  vaultEpoch: number;
  sha256: string;
  size: ThumbSize;
  thumbAbsPath: string;
  sizeBytes: number;
  mtimeMs: number;
  etag: string;
}

export interface EnsureCanonicalThumbResult extends ThumbCacheEntry {
  generated: boolean;
  workerThreadId: number | null;
}

export function buildThumbEtag(
  vaultInstanceKey: string,
  vaultEpoch: number,
  sha256: string,
  size: ThumbSize,
): string {
  return `"${vaultInstanceKey.slice(0, 12)}-${vaultEpoch}-${sha256}-${size}"`;
}

export function buildBlobEtag(
  vaultInstanceKey: string,
  vaultEpoch: number,
  sha256: string,
): string {
  return `"${vaultInstanceKey.slice(0, 12)}-${vaultEpoch}-${sha256}-blob"`;
}

export function makeThumbLruKey(
  vaultInstanceKey: string,
  sha256: string,
  size: ThumbSize,
  vaultEpoch = 0,
): string {
  return `${vaultInstanceKey}:${vaultEpoch}:${sha256}:${size}`;
}

/**
 * Bounded O(1) LRU index mapping `(vaultInstanceKey, vaultEpoch, sha256, size)` to verified thumbnail metadata.
 */
export class BoundedThumbLruCache {
  readonly capacity: number;
  private readonly entries = new Map<string, ThumbCacheEntry>();

  constructor(capacity = DEFAULT_THUMB_LRU_CAPACITY) {
    this.capacity = Math.max(1, Math.floor(capacity));
  }

  get size(): number {
    return this.entries.size;
  }

  get(
    vaultInstanceKey: string,
    sha256: string,
    size: ThumbSize,
    vaultEpoch = 0,
  ): ThumbCacheEntry | null {
    const key = makeThumbLruKey(vaultInstanceKey, sha256, size, vaultEpoch);
    const existing = this.entries.get(key);
    if (!existing) {
      return null;
    }
    this.entries.delete(key);
    this.entries.set(key, existing);
    return existing;
  }

  set(entry: ThumbCacheEntry): void {
    const key = makeThumbLruKey(entry.vaultInstanceKey, entry.sha256, entry.size, entry.vaultEpoch);
    if (this.entries.has(key)) {
      this.entries.delete(key);
    }
    this.entries.set(key, entry);
    while (this.entries.size > this.capacity) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.entries.delete(oldestKey);
    }
  }

  deleteBySha(vaultInstanceKey: string, sha256: string, vaultEpoch?: number): void {
    if (vaultEpoch !== undefined) {
      for (const size of THUMB_SIZES) {
        this.entries.delete(makeThumbLruKey(vaultInstanceKey, sha256, size, vaultEpoch));
      }
      return;
    }
    const prefix = `${vaultInstanceKey}:`;
    const shaNeedle = `:${sha256}:`;
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix) && key.includes(shaNeedle)) {
        this.entries.delete(key);
      }
    }
  }

  clearVault(vaultInstanceKey: string): void {
    const prefix = `${vaultInstanceKey}:`;
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
      }
    }
  }

  clear(): void {
    this.entries.clear();
  }
}

const inFlightCanonicalThumbs = new Map<string, Promise<EnsureCanonicalThumbResult>>();

async function generateSingleThumbFromPipeline(options: {
  rootPipeline: ReturnType<typeof sharp>;
  thumbsRoot: string;
  sha256: string;
  size: ThumbSize;
}): Promise<ThumbGeneratedEntry> {
  const thumbPath = buildCanonicalThumbPath(options.thumbsRoot, options.sha256, options.size);
  const shardDir = path.dirname(thumbPath);

  const [shardRes, fileRes] = await Promise.allSettled([fsp.lstat(shardDir), fsp.lstat(thumbPath)]);

  const readErrno = (err: unknown): string | undefined =>
    typeof err === "object" && err !== null && "code" in err
      ? typeof (err as { code?: unknown }).code === "string"
        ? (err as { code: string }).code
        : undefined
      : undefined;

  if (shardRes.status === "fulfilled") {
    if (shardRes.value.isSymbolicLink() || !shardRes.value.isDirectory()) {
      throw new BowerError("PATH_TRAVERSAL", `Symlink or junction disallowed at: ${shardDir}`, {
        rootDir: options.thumbsRoot,
        shardDir,
      });
    }
  } else if (readErrno(shardRes.reason) !== "ENOENT") {
    throw shardRes.reason;
  }

  if (fileRes.status === "fulfilled") {
    if (fileRes.value.isSymbolicLink()) {
      throw new BowerError("PATH_TRAVERSAL", `Symlink or junction disallowed at: ${thumbPath}`, {
        rootDir: options.thumbsRoot,
        thumbPath,
      });
    }
    if (fileRes.value.isFile() && fileRes.value.size > 0) {
      const realThumb = assertCanonicalPathInside(
        options.thumbsRoot,
        await fsp.realpath(thumbPath),
      );
      return {
        size: options.size,
        thumbPath: realThumb,
        sizeBytes: fileRes.value.size,
        mtimeMs: fileRes.value.mtimeMs,
        generated: false,
      };
    }
  } else if (readErrno(fileRes.reason) !== "ENOENT") {
    throw fileRes.reason;
  }

  const webpBuffer = await options.rootPipeline
    .clone()
    .rotate()
    .resize({ width: options.size, withoutEnlargement: true })
    .webp({ quality: THUMB_QUALITY, effort: THUMB_WEBP_EFFORT })
    .toBuffer();

  await writeFileAtomic(thumbPath, webpBuffer, { rootDir: options.thumbsRoot, sync: false });
  return {
    size: options.size,
    thumbPath,
    sizeBytes: webpBuffer.byteLength,
    mtimeMs: Date.now(),
    generated: true,
  };
}

/**
 * Extracts image dimensions, optional deterministic OKLCH palette (reusing the same Sharp pipeline),
 * and ensures WebP thumbnails exist inside the external OS cache without synchronous fs calls.
 */
export async function inspectAndGenerateThumb(options: {
  source: Uint8Array | string;
  sha256: string;
  vaultDir: string;
  cacheDir: string;
  sourceRootDir?: string;
  extractPalette?: boolean;
  size?: ThumbSize;
  extraSizes?: readonly ThumbSize[];
}): Promise<ThumbGenerationResult> {
  const safeSha = assertSha256Hex(options.sha256, "sha256");
  const primarySize: ThumbSize = options.size ?? THUMB_WIDTH;
  const requestedSizes = [...new Set<ThumbSize>([primarySize, ...(options.extraSizes ?? [])])];
  const thumbsRoot = resolveSafeThumbsRoot(options.vaultDir, options.cacheDir);
  const shouldExtractPalette = options.extractPalette ?? true;

  let sourceInput: Buffer;
  if (typeof options.source === "string") {
    const canonicalSource = options.sourceRootDir
      ? assertCanonicalPathInside(options.sourceRootDir, options.source)
      : resolveCanonicalPath(options.source);
    sourceInput = await fsp.readFile(canonicalSource);
  } else {
    sourceInput = Buffer.isBuffer(options.source)
      ? options.source
      : Buffer.from(options.source.buffer, options.source.byteOffset, options.source.byteLength);
  }

  const rootPipeline = sharp(sourceInput, SHARP_SAFE_OPTIONS);
  const metadata = await rootPipeline.clone().metadata();
  const dimensions: ImageDimensions = {
    width: typeof metadata.width === "number" && metadata.width > 0 ? metadata.width : undefined,
    height:
      typeof metadata.height === "number" && metadata.height > 0 ? metadata.height : undefined,
  };

  const palettePromise = shouldExtractPalette
    ? rootPipeline
        .clone()
        .rotate()
        .resize({ width: 64, height: 64, fit: "inside", withoutEnlargement: true })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true })
        .then(({ data, info }) =>
          extractPaletteFromRgba(new Uint8Array(data), info.width, info.height),
        )
    : Promise.resolve<string[]>([]);

  const thumbResultsPromise = Promise.all(
    requestedSizes.map((targetSize) =>
      generateSingleThumbFromPipeline({
        rootPipeline,
        thumbsRoot,
        sha256: safeSha,
        size: targetSize,
      }),
    ),
  );

  const [thumbResults, paletteOklch] = await Promise.all([thumbResultsPromise, palettePromise]);
  const primaryResult = thumbResults.find((item) => item.size === primarySize);
  if (!primaryResult) {
    throw new BowerError("INTERNAL_ERROR", "Primary thumbnail generation result missing");
  }

  return {
    ...dimensions,
    thumbPath: primaryResult.thumbPath,
    generated: primaryResult.generated,
    paletteOklch,
    generatedPaths: thumbResults.filter((item) => item.generated).map((item) => item.thumbPath),
    entries: thumbResults,
  };
}

/**
 * Serves an existing thumbnail from `canonicalThumbsRoot` with zero original-blob reads or Sharp calls,
 * or deduplicates concurrent misses into a worker-thread WebP transcode.
 */
export async function ensureThumbInCanonicalCache(options: {
  vaultInstanceKey: string;
  vaultEpoch: number;
  canonicalBlobsRoot: string;
  canonicalThumbsRoot: string;
  sha256: string;
  size?: ThumbSize;
  resolveBlobPathAsync: () => Promise<string>;
  beforeWorkerTranscode?: () => Promise<void> | void;
}): Promise<EnsureCanonicalThumbResult> {
  const safeSha = assertSha256Hex(options.sha256, "sha256");
  const size: ThumbSize = options.size ?? THUMB_WIDTH;
  const thumbPath = buildCanonicalThumbPath(options.canonicalThumbsRoot, safeSha, size);

  const existing = await verifyExistingFileInsideCanonicalRootAsync(
    options.canonicalThumbsRoot,
    thumbPath,
  );
  if (existing) {
    return {
      vaultInstanceKey: options.vaultInstanceKey,
      vaultEpoch: options.vaultEpoch,
      sha256: safeSha,
      size,
      thumbAbsPath: existing.realPath,
      sizeBytes: existing.sizeBytes,
      mtimeMs: existing.mtimeMs,
      etag: buildThumbEtag(options.vaultInstanceKey, options.vaultEpoch, safeSha, size),
      generated: false,
      workerThreadId: null,
    };
  }

  const dedupKey = makeThumbLruKey(options.vaultInstanceKey, safeSha, size, options.vaultEpoch);
  const existingFlight = inFlightCanonicalThumbs.get(dedupKey);
  if (existingFlight) {
    return existingFlight;
  }

  const generationPromise = (async (): Promise<EnsureCanonicalThumbResult> => {
    const rechecked = await verifyExistingFileInsideCanonicalRootAsync(
      options.canonicalThumbsRoot,
      thumbPath,
    );
    if (rechecked) {
      return {
        vaultInstanceKey: options.vaultInstanceKey,
        vaultEpoch: options.vaultEpoch,
        sha256: safeSha,
        size,
        thumbAbsPath: rechecked.realPath,
        sizeBytes: rechecked.sizeBytes,
        mtimeMs: rechecked.mtimeMs,
        etag: buildThumbEtag(options.vaultInstanceKey, options.vaultEpoch, safeSha, size),
        generated: false,
        workerThreadId: null,
      };
    }

    const blobPath = await options.resolveBlobPathAsync();
    const verifiedBlob = await verifyExistingFileInsideCanonicalRootAsync(
      options.canonicalBlobsRoot,
      blobPath,
    );
    if (!verifiedBlob) {
      throw new BowerError("BLOB_NOT_FOUND", `Blob not found for thumb: ${safeSha}`, {
        sha256: safeSha,
      });
    }

    await options.beforeWorkerTranscode?.();

    const workerRes = await transcodeThumbInWorker({
      sourcePath: verifiedBlob.realPath,
      destPath: thumbPath,
      size,
      quality: THUMB_QUALITY,
    });

    const verifiedThumb = await verifyExistingFileInsideCanonicalRootAsync(
      options.canonicalThumbsRoot,
      thumbPath,
    );
    const sizeBytes = verifiedThumb?.sizeBytes ?? workerRes.sizeBytes;
    const mtimeMs = verifiedThumb?.mtimeMs ?? workerRes.mtimeMs;
    const thumbAbsPath = verifiedThumb?.realPath ?? thumbPath;

    return {
      vaultInstanceKey: options.vaultInstanceKey,
      vaultEpoch: options.vaultEpoch,
      sha256: safeSha,
      size,
      thumbAbsPath,
      sizeBytes,
      mtimeMs,
      etag: buildThumbEtag(options.vaultInstanceKey, options.vaultEpoch, safeSha, size),
      generated: true,
      workerThreadId: workerRes.workerThreadId,
    };
  })().finally(() => {
    if (inFlightCanonicalThumbs.get(dedupKey) === generationPromise) {
      inFlightCanonicalThumbs.delete(dedupKey);
    }
  });

  inFlightCanonicalThumbs.set(dedupKey, generationPromise);
  return generationPromise;
}

export async function ensureThumbForBlob(options: {
  vaultDir: string;
  cacheDir: string;
  blobAbsPath: string;
  sha256: string;
  size?: ThumbSize;
}): Promise<string> {
  const safeSha = assertSha256Hex(options.sha256, "sha256");
  const size: ThumbSize = options.size ?? THUMB_WIDTH;
  const blobsRoot = resolveSafeSubdir(
    options.vaultDir,
    ["inspirations", "blobs"],
    [options.cacheDir],
  );
  const thumbsRoot = resolveSafeThumbsRoot(options.vaultDir, options.cacheDir);
  const thumbPath = resolveSafeThumbFilePath(options.vaultDir, options.cacheDir, safeSha, size);

  const existing = await verifyExistingFileInsideCanonicalRootAsync(thumbsRoot, thumbPath);
  if (existing) {
    return existing.realPath;
  }

  const verifiedBlob = await verifyExistingFileInsideCanonicalRootAsync(
    blobsRoot,
    options.blobAbsPath,
  );
  if (!verifiedBlob) {
    throw new BowerError("BLOB_NOT_FOUND", `Blob not found for thumb: ${safeSha}`, {
      sha256: safeSha,
    });
  }

  await transcodeThumbInWorker({
    sourcePath: verifiedBlob.realPath,
    destPath: thumbPath,
    size,
    quality: THUMB_QUALITY,
  });

  const verifiedThumb = await verifyExistingFileInsideCanonicalRootAsync(thumbsRoot, thumbPath);
  return verifiedThumb?.realPath ?? thumbPath;
}
