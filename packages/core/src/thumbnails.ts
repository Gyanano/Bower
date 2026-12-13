import fs from "node:fs";
import fsp from "node:fs/promises";
import { assertSha256Hex } from "@bower/shared";
import sharp from "sharp";
import { writeFileAtomic } from "./atomic-fs.js";
import { assertCacheOutsideVault, getThumbPath } from "./cache-paths.js";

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
}): Promise<ThumbGenerationResult> {
  const safeSha = assertSha256Hex(options.sha256, "sha256");
  assertCacheOutsideVault(options.vaultDir, options.cacheDir);

  // Read file into memory so libvips never keeps OS file handles locked on Windows.
  const sourceInput =
    typeof options.source === "string"
      ? await fsp.readFile(options.source)
      : Buffer.from(options.source);
  const metadata = await sharp(sourceInput).metadata();
  const dimensions: ImageDimensions = {
    width: typeof metadata.width === "number" && metadata.width > 0 ? metadata.width : undefined,
    height:
      typeof metadata.height === "number" && metadata.height > 0 ? metadata.height : undefined,
  };

  const thumbPath = getThumbPath(options.cacheDir, safeSha);
  if (fs.existsSync(thumbPath)) {
    return {
      ...dimensions,
      thumbPath,
      generated: false,
    };
  }

  const webpBuffer = await sharp(sourceInput)
    .rotate()
    .resize({ width: THUMB_WIDTH, withoutEnlargement: true })
    .webp({ quality: THUMB_QUALITY })
    .toBuffer();

  await writeFileAtomic(thumbPath, webpBuffer);
  return {
    ...dimensions,
    thumbPath,
    generated: true,
  };
}

export async function ensureThumbForBlob(options: {
  vaultDir: string;
  cacheDir: string;
  blobAbsPath: string;
  sha256: string;
}): Promise<string> {
  const result = await inspectAndGenerateThumb({
    source: options.blobAbsPath,
    sha256: options.sha256,
    vaultDir: options.vaultDir,
    cacheDir: options.cacheDir,
  });
  return result.thumbPath;
}
