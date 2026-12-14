import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  assertSha256Hex,
  BowerError,
  type ImageExt,
  type ImageMimeType,
  InspirationMetaSchema,
  MAX_IMAGE_BYTES,
  SHA256_HEX_REGEX,
  THUMB_SIZES,
} from "@bower/shared";
import { readJsonFile, removeFileIfExists, writeFileAtomic } from "./atomic-fs.js";
import {
  assertCacheOutsideVault,
  resolveSafeThumbFilePath,
  resolveSafeThumbsRoot,
} from "./cache-paths.js";
import {
  assertCanonicalPathInside,
  assertNoSymlinkAlongSegments,
  assertNoSymlinkAlongSegmentsAsync,
  assertSafeDirectChildEntry,
  resolveCanonicalPath,
  resolveSafeSubdir,
  verifyExistingFileInsideCanonicalRootAsync,
} from "./path-boundary.js";

export { MAX_IMAGE_BYTES };

const KNOWN_IMAGE_EXTS: readonly ImageExt[] = ["png", "jpg", "jpeg", "webp", "gif", "avif"];
const BLOB_FILE_REGEX = /^([0-9a-f]{64})\.(png|jpg|jpeg|webp|gif|avif)$/;

export interface DetectedImageFormat {
  mimeType: ImageMimeType;
  ext: ImageExt;
}

export interface StoredBlobResult {
  sha256: string;
  mimeType: ImageMimeType;
  ext: ImageExt;
  sizeBytes: number;
  absPath: string;
  relPath: string;
  deduplicated: boolean;
}

export interface FoundBlob {
  sha256: string;
  ext: ImageExt;
  absPath: string;
  relPath: string;
}

export interface GarbageCollectionResult {
  removedBlobs: string[];
  removedBlobCount: number;
}

/**
 * Inspects file magic bytes to validate image format without trusting filenames.
 */
export function detectImageFormat(bytes: Uint8Array): DetectedImageFormat {
  if (bytes.byteLength < 12) {
    throw new BowerError("UNSUPPORTED_IMAGE_FORMAT", "Image payload is too small or unsupported");
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mimeType: "image/png", ext: "png" };
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mimeType: "image/jpeg", ext: "jpg" };
  }

  // WEBP: "RIFF" .... "WEBP"
  const riff = String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0, bytes[2] ?? 0, bytes[3] ?? 0);
  const webp = String.fromCharCode(bytes[8] ?? 0, bytes[9] ?? 0, bytes[10] ?? 0, bytes[11] ?? 0);
  if (riff === "RIFF" && webp === "WEBP") {
    return { mimeType: "image/webp", ext: "webp" };
  }

  // GIF: "GIF87a" or "GIF89a"
  const gif = String.fromCharCode(
    bytes[0] ?? 0,
    bytes[1] ?? 0,
    bytes[2] ?? 0,
    bytes[3] ?? 0,
    bytes[4] ?? 0,
    bytes[5] ?? 0,
  );
  if (gif === "GIF87a" || gif === "GIF89a") {
    return { mimeType: "image/gif", ext: "gif" };
  }

  // AVIF: ISO BMFF `ftypavif` or `ftypavis`
  const ftyp = String.fromCharCode(bytes[4] ?? 0, bytes[5] ?? 0, bytes[6] ?? 0, bytes[7] ?? 0);
  const brand = String.fromCharCode(bytes[8] ?? 0, bytes[9] ?? 0, bytes[10] ?? 0, bytes[11] ?? 0);
  if (ftyp === "ftyp" && (brand === "avif" || brand === "avis")) {
    return { mimeType: "image/avif", ext: "avif" };
  }

  throw new BowerError("UNSUPPORTED_IMAGE_FORMAT", "Unsupported image file signature");
}

export function computeSha256(bytes: Uint8Array): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

export function mimeTypeFromExt(ext: ImageExt): ImageMimeType {
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "gif":
      return "image/gif";
    case "avif":
      return "image/avif";
    case "mp4":
      return "video/mp4";
    case "webm":
      return "video/webm";
  }
}

/**
 * Content-addressable blob store at `inspirations/blobs/<sha256[0:2]>/<sha256>.<ext>`.
 */
export class CasStore {
  readonly vaultDir: string;

  constructor(vaultDir: string) {
    this.vaultDir = resolveCanonicalPath(vaultDir);
  }

  private getBlobsRootPath(): string {
    return resolveSafeSubdir(this.vaultDir, ["inspirations", "blobs"]);
  }

  private getMetaRootPath(): string {
    return resolveSafeSubdir(this.vaultDir, ["inspirations", "meta"]);
  }

  getBlobRelPath(sha256: string, ext: ImageExt): string {
    const safeSha = assertSha256Hex(sha256, "blobSha256");
    return `inspirations/blobs/${safeSha.slice(0, 2)}/${safeSha}.${ext}`;
  }

  getBlobAbsPath(sha256: string, ext: ImageExt): string {
    const safeSha = assertSha256Hex(sha256, "blobSha256");
    const blobsRoot = this.getBlobsRootPath();
    const literalBlob = assertNoSymlinkAlongSegments(blobsRoot, [
      safeSha.slice(0, 2),
      `${safeSha}.${ext}`,
    ]);
    return assertCanonicalPathInside(blobsRoot, literalBlob);
  }

  findBlobBySha256(sha256: string): FoundBlob | null {
    const safeSha = assertSha256Hex(sha256, "blobSha256");
    const blobsRoot = this.getBlobsRootPath();
    for (const ext of KNOWN_IMAGE_EXTS) {
      const absPath = this.getBlobAbsPath(safeSha, ext);
      if (fs.existsSync(absPath)) {
        const realPath = assertCanonicalPathInside(blobsRoot, fs.realpathSync.native(absPath));
        return {
          sha256: safeSha,
          ext,
          absPath: realPath,
          relPath: this.getBlobRelPath(safeSha, ext),
        };
      }
    }
    return null;
  }

  async findBlobBySha256Async(
    sha256: string,
    canonicalBlobsRoot: string,
  ): Promise<(FoundBlob & { sizeBytes: number; mtimeMs: number }) | null> {
    const safeSha = assertSha256Hex(sha256, "blobSha256");
    const shardName = safeSha.slice(0, 2);
    const shardDir = await assertNoSymlinkAlongSegmentsAsync(canonicalBlobsRoot, [shardName]);
    let entries: string[];
    try {
      entries = await fsp.readdir(shardDir);
    } catch (err) {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? (err as { code?: unknown }).code
          : undefined;
      if (code === "ENOENT") {
        return null;
      }
      throw err;
    }

    for (const ext of KNOWN_IMAGE_EXTS) {
      const fileName = `${safeSha}.${ext}`;
      if (!entries.includes(fileName)) {
        continue;
      }
      const absPath = path.join(shardDir, fileName);
      const verified = await verifyExistingFileInsideCanonicalRootAsync(
        canonicalBlobsRoot,
        absPath,
      );
      if (!verified) {
        continue;
      }
      return {
        sha256: safeSha,
        ext,
        absPath: verified.realPath,
        relPath: this.getBlobRelPath(safeSha, ext),
        sizeBytes: verified.sizeBytes,
        mtimeMs: verified.mtimeMs,
      };
    }

    return null;
  }

  async putBlob(bytes: Uint8Array): Promise<StoredBlobResult> {
    if (bytes.byteLength > MAX_IMAGE_BYTES) {
      throw new BowerError("FILE_TOO_LARGE", `Image exceeds ${MAX_IMAGE_BYTES} bytes limit`, {
        sizeBytes: bytes.byteLength,
        maxBytes: MAX_IMAGE_BYTES,
      });
    }

    const format = detectImageFormat(bytes);
    const sha256 = computeSha256(bytes);
    const existing = this.findBlobBySha256(sha256);
    if (existing) {
      const stat = await fsp.stat(existing.absPath);
      return {
        sha256,
        mimeType: mimeTypeFromExt(existing.ext),
        ext: existing.ext,
        sizeBytes: stat.size,
        absPath: existing.absPath,
        relPath: existing.relPath,
        deduplicated: true,
      };
    }

    const blobsRoot = this.getBlobsRootPath();
    const absPath = this.getBlobAbsPath(sha256, format.ext);
    const relPath = this.getBlobRelPath(sha256, format.ext);
    await writeFileAtomic(absPath, bytes, { rootDir: blobsRoot });
    return {
      sha256,
      mimeType: format.mimeType,
      ext: format.ext,
      sizeBytes: bytes.byteLength,
      absPath,
      relPath,
      deduplicated: false,
    };
  }

  async computeRefCountsFromMeta(): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    const metaDir = this.getMetaRootPath();
    if (!fs.existsSync(metaDir)) {
      return counts;
    }

    const seenIds = new Set<string>();
    const entries = await fsp.readdir(metaDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.name.endsWith(".json")) {
        continue;
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) {
        continue;
      }
      const metaPath = assertSafeDirectChildEntry(
        this.vaultDir,
        ["inspirations", "meta"],
        entry.name,
      );
      const raw = await readJsonFile(metaPath);
      const parsed = InspirationMetaSchema.safeParse(raw);
      if (!parsed.success) {
        throw new BowerError(
          "VAULT_CORRUPT_MANIFEST",
          `Invalid inspiration metadata file prevented safe GC: ${entry.name}`,
          { file: entry.name },
        );
      }
      const expectedId = entry.name.slice(0, -".json".length);
      if (parsed.data.id !== expectedId) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Inspiration metadata filename mismatch (possible sync conflict copy): ${entry.name} has id "${parsed.data.id}"`,
          { file: entry.name, expectedId, actualId: parsed.data.id },
        );
      }
      const dedupKey = process.platform === "win32" ? parsed.data.id.toLowerCase() : parsed.data.id;
      if (seenIds.has(dedupKey)) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Duplicate inspiration ID detected during scan: "${parsed.data.id}"`,
          { file: entry.name, id: parsed.data.id },
        );
      }
      seenIds.add(dedupKey);

      const sha = parsed.data.blobSha256;
      counts.set(sha, (counts.get(sha) ?? 0) + 1);
    }
    return counts;
  }

  async collectGarbage(options?: { cacheDir?: string }): Promise<GarbageCollectionResult> {
    if (options?.cacheDir) {
      assertCacheOutsideVault(this.vaultDir, options.cacheDir);
      resolveSafeThumbsRoot(this.vaultDir, options.cacheDir);
    }
    const refCounts = await this.computeRefCountsFromMeta();
    const blobsRoot = this.getBlobsRootPath();
    if (!fs.existsSync(blobsRoot)) {
      return { removedBlobs: [], removedBlobCount: 0 };
    }

    const removedBlobs: string[] = [];
    const shardDirs = await fsp.readdir(blobsRoot, { withFileTypes: true });
    for (const shard of shardDirs) {
      if (shard.isSymbolicLink()) {
        assertNoSymlinkAlongSegments(blobsRoot, [shard.name]);
      }
      if (!shard.isDirectory()) {
        continue;
      }
      const shardPath = assertCanonicalPathInside(
        blobsRoot,
        assertNoSymlinkAlongSegments(blobsRoot, [shard.name]),
      );
      const files = await fsp.readdir(shardPath, { withFileTypes: true });
      for (const file of files) {
        if (file.isSymbolicLink()) {
          assertNoSymlinkAlongSegments(blobsRoot, [shard.name, file.name]);
        }
        if (!file.isFile()) {
          continue;
        }
        const match = BLOB_FILE_REGEX.exec(file.name);
        if (!match) {
          continue;
        }
        const sha = match[1];
        if (!sha || !SHA256_HEX_REGEX.test(sha)) {
          continue;
        }
        if ((refCounts.get(sha) ?? 0) > 0) {
          continue;
        }

        const blobLiteral = assertNoSymlinkAlongSegments(blobsRoot, [shard.name, file.name]);
        assertCanonicalPathInside(blobsRoot, blobLiteral);
        const removed = await removeFileIfExists(blobLiteral);
        if (removed) {
          removedBlobs.push(sha);
          if (options?.cacheDir) {
            for (const thumbSize of THUMB_SIZES) {
              const thumbPath = resolveSafeThumbFilePath(
                this.vaultDir,
                options.cacheDir,
                sha,
                thumbSize,
              );
              await removeFileIfExists(thumbPath);
            }
          }
        }
      }

      const remaining = await fsp.readdir(shardPath);
      if (remaining.length === 0) {
        await fsp.rmdir(shardPath).catch(() => undefined);
      }
    }

    return {
      removedBlobs,
      removedBlobCount: removedBlobs.length,
    };
  }
}
