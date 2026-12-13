import fs from "node:fs";
import fsp from "node:fs/promises";
import { assertSha256Hex } from "@bower/shared";
import sharp from "sharp";
import { writeFileAtomic } from "./atomic-fs.js";
import { resolveSafeThumbFilePath, resolveSafeThumbsRoot } from "./cache-paths.js";
import { extractPaletteFromRgba, SHARP_SAFE_OPTIONS } from "./palette.js";
import {
  assertCanonicalPathInside,
  resolveCanonicalPath,
  resolveSafeSubdir,
} from "./path-boundary.js";

export const THUMB_WIDTH = 480;
export const THUMB_QUALITY = 82;

export interface ImageDimensions {
  width?: number;
  height?: number;
}

export interface ThumbGenerationResult extends ImageDimensions {
  thumbPath: string;
  generated: boolean;
  paletteOklch: string[];
}

/**
 * Extracts image dimensions, optional deterministic OKLCH palette (reusing the same Sharp pipeline),
 * and ensures a 480px WebP thumbnail exists inside the external OS cache.
 */
export async function inspectAndGenerateThumb(options: {
  source: Uint8Array | string;
  sha256: string;
  vaultDir: string;
  cacheDir: string;
  sourceRootDir?: string;
  extractPalette?: boolean;
}): Promise<ThumbGenerationResult> {
  const safeSha = assertSha256Hex(options.sha256, "sha256");
  const thumbsRoot = resolveSafeThumbsRoot(options.vaultDir, options.cacheDir);
  const thumbPath = resolveSafeThumbFilePath(options.vaultDir, options.cacheDir, safeSha);
  const shouldExtractPalette = options.extractPalette ?? true;

  let sourceInput: Buffer;
  if (typeof options.source === "string") {
    const canonicalSource = options.sourceRootDir
      ? assertCanonicalPathInside(options.sourceRootDir, options.source)
      : resolveCanonicalPath(options.source);
    sourceInput = await fsp.readFile(canonicalSource);
  } else {
    sourceInput = Buffer.from(options.source);
  }

  const rootPipeline = sharp(sourceInput, SHARP_SAFE_OPTIONS);
  const metadata = await rootPipeline.clone().metadata();
  const dimensions: ImageDimensions = {
    width: typeof metadata.width === "number" && metadata.width > 0 ? metadata.width : undefined,
    height:
      typeof metadata.height === "number" && metadata.height > 0 ? metadata.height : undefined,
  };

  let thumbExists = false;
  try {
    const stat = fs.lstatSync(thumbPath);
    thumbExists = stat.isFile() && !stat.isSymbolicLink() && stat.size > 0;
  } catch {
    thumbExists = false;
  }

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

  if (thumbExists) {
    const [paletteOklch] = await Promise.all([palettePromise]);
    const canonicalThumb = assertCanonicalPathInside(thumbsRoot, fs.realpathSync.native(thumbPath));
    return {
      ...dimensions,
      thumbPath: canonicalThumb,
      generated: false,
      paletteOklch,
    };
  }

  const webpPromise = rootPipeline
    .clone()
    .rotate()
    .resize({ width: THUMB_WIDTH, withoutEnlargement: true })
    .webp({ quality: THUMB_QUALITY })
    .toBuffer();

  const [webpBuffer, paletteOklch] = await Promise.all([webpPromise, palettePromise]);

  await writeFileAtomic(thumbPath, webpBuffer, { rootDir: thumbsRoot, sync: false });
  return {
    ...dimensions,
    thumbPath: resolveSafeThumbFilePath(options.vaultDir, options.cacheDir, safeSha),
    generated: true,
    paletteOklch,
  };
}

export async function ensureThumbForBlob(options: {
  vaultDir: string;
  cacheDir: string;
  blobAbsPath: string;
  sha256: string;
}): Promise<string> {
  const blobsRoot = resolveSafeSubdir(
    options.vaultDir,
    ["inspirations", "blobs"],
    [options.cacheDir],
  );
  const result = await inspectAndGenerateThumb({
    source: options.blobAbsPath,
    sha256: options.sha256,
    vaultDir: options.vaultDir,
    cacheDir: options.cacheDir,
    sourceRootDir: blobsRoot,
    extractPalette: false,
  });
  return result.thumbPath;
}
