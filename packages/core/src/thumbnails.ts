import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { assertSha256Hex } from "@bower/shared";
import sharp from "sharp";
import { writeFileAtomic } from "./atomic-fs.js";
import { assertCacheOutsideVault, getThumbPath, getThumbsRootDir } from "./cache-paths.js";
import { assertCanonicalPathInside, resolveCanonicalPath } from "./path-boundary.js";

export const THUMB_WIDTH = 480;
export const THUMB_QUALITY = 82;

export interface ImageDimensions {
  width?: number;
  height?: number;
}

export interface ThumbGenerationResult extends ImageDimensions {
  thumbPath: string;
  generated: boolean;
}

/**
 * Extracts image dimensions and ensures a 480px WebP thumbnail exists inside the external OS cache.
 */
export async function inspectAndGenerateThumb(options: {
  source: Uint8Array | string;
  sha256: string;
  vaultDir: string;
  cacheDir: string;
  sourceRootDir?: string;
}): Promise<ThumbGenerationResult> {
  const safeSha = assertSha256Hex(options.sha256, "sha256");
  assertCacheOutsideVault(options.vaultDir, options.cacheDir);

  let sourceInput: Buffer;
  if (typeof options.source === "string") {
    const canonicalSource = options.sourceRootDir
      ? assertCanonicalPathInside(options.sourceRootDir, options.source)
      : resolveCanonicalPath(options.source);
    sourceInput = await fsp.readFile(canonicalSource);
  } else {
    sourceInput = Buffer.from(options.source);
  }
  const metadata = await sharp(sourceInput).metadata();
  const dimensions: ImageDimensions = {
    width: typeof metadata.width === "number" && metadata.width > 0 ? metadata.width : undefined,
    height:
      typeof metadata.height === "number" && metadata.height > 0 ? metadata.height : undefined,
  };

  const thumbsRoot = getThumbsRootDir(options.cacheDir);
  const thumbPath = assertCanonicalPathInside(thumbsRoot, getThumbPath(options.cacheDir, safeSha));
  if (fs.existsSync(thumbPath)) {
    const canonicalThumb = assertCanonicalPathInside(thumbsRoot, fs.realpathSync.native(thumbPath));
    return {
      ...dimensions,
      thumbPath: canonicalThumb,
      generated: false,
    };
  }

  const webpBuffer = await sharp(sourceInput)
    .rotate()
    .resize({ width: THUMB_WIDTH, withoutEnlargement: true })
    .webp({ quality: THUMB_QUALITY })
    .toBuffer();

  await writeFileAtomic(thumbPath, webpBuffer, { rootDir: thumbsRoot });
  return {
    ...dimensions,
    thumbPath: assertCanonicalPathInside(thumbsRoot, thumbPath),
    generated: true,
  };
}

export async function ensureThumbForBlob(options: {
  vaultDir: string;
  cacheDir: string;
  blobAbsPath: string;
  sha256: string;
}): Promise<string> {
  const blobsRoot = resolveCanonicalPath(path.join(options.vaultDir, "inspirations", "blobs"));
  const result = await inspectAndGenerateThumb({
    source: options.blobAbsPath,
    sha256: options.sha256,
    vaultDir: options.vaultDir,
    cacheDir: options.cacheDir,
    sourceRootDir: blobsRoot,
  });
  return result.thumbPath;
}
