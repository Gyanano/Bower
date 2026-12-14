import os from "node:os";
import path from "node:path";
import {
  assertSafeId,
  assertSha256Hex,
  BowerError,
  type BowerPlatform,
  DEFAULT_THUMB_SIZE,
  isThumbSize,
  THUMB_SIZES,
  type ThumbSize,
} from "@bower/shared";
import {
  assertCanonicalPathInside,
  assertDirectoriesDisjoint,
  assertNoSymlinkAlongSegments,
  isCanonicalPathInsideOrEqual,
  resolveSafeSubdir,
} from "./path-boundary.js";

export interface ResolveCacheOptions {
  cacheRootOverride?: string;
  platform?: BowerPlatform | string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

/**
 * Resolves the OS-appropriate external cache root outside any user Vault directory.
 */
export function resolveOsCacheBaseDir(
  platform: BowerPlatform | string = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir(),
): string {
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData) {
      return path.join(localAppData, "Bower", "cache");
    }
    return path.join(homeDir, "AppData", "Local", "Bower", "cache");
  }

  if (platform === "darwin") {
    return path.join(homeDir, "Library", "Caches", "Bower");
  }

  const xdgCache = env.XDG_CACHE_HOME?.trim();
  if (xdgCache) {
    return path.join(xdgCache, "Bower");
  }
  return path.join(homeDir, ".cache", "Bower");
}

/**
 * Resolves the active OS-level cache root directory (or explicit test override) outside any Vault.
 */
export function resolveBowerCacheRoot(options?: ResolveCacheOptions): string {
  if (options?.cacheRootOverride) {
    return path.resolve(options.cacheRootOverride);
  }
  return resolveOsCacheBaseDir(
    options?.platform ?? process.platform,
    options?.env ?? process.env,
    options?.homeDir ?? os.homedir(),
  );
}

/**
 * Resolves `<cacheBase>/<vaultId>` for SQLite index and generated thumbnails.
 */
export function resolveVaultCacheDir(vaultId: string, options?: ResolveCacheOptions): string {
  const safeVaultId = assertSafeId(vaultId, "vaultId");
  return path.join(resolveBowerCacheRoot(options), safeVaultId);
}

/**
 * Hard boundary check: refuses to place rebuildable caches inside or overlapping a Vault directory.
 */
export function assertCacheOutsideVault(vaultDir: string, cacheDir: string): void {
  assertDirectoriesDisjoint(vaultDir, cacheDir, "Cache directory");
}

/**
 * Hard boundary check: refuses to place credentials inside or overlapping a Vault directory.
 */
export function assertCredentialsOutsideVault(vaultDir: string, credentialsDir: string): void {
  assertDirectoriesDisjoint(vaultDir, credentialsDir, "Credentials directory");
}

export function getIndexDbPath(cacheDir: string): string {
  return path.join(cacheDir, "index.sqlite");
}

export function getThumbsRootDir(cacheDir: string): string {
  return path.join(cacheDir, "thumbs");
}

function assertValidThumbSize(size: ThumbSize): ThumbSize {
  if (!isThumbSize(size)) {
    throw new BowerError("VALIDATION_ERROR", `Unsupported thumbnail size: ${String(size)}`, {
      size,
      supportedSizes: THUMB_SIZES,
    });
  }
  return size;
}

export function getThumbPath(
  cacheDir: string,
  sha256: string,
  size: ThumbSize = DEFAULT_THUMB_SIZE,
): string {
  const validSize = assertValidThumbSize(size);
  return path.join(cacheDir, "thumbs", sha256.slice(0, 2), `${sha256}_${validSize}.webp`);
}

/**
 * Pure string-level path builder against an already-canonical `thumbs` root (zero fs calls).
 */
export function buildCanonicalThumbPath(
  canonicalThumbsRoot: string,
  sha256: string,
  size: ThumbSize = DEFAULT_THUMB_SIZE,
): string {
  const safeSha = assertSha256Hex(sha256, "sha256");
  const validSize = assertValidThumbSize(size);
  const candidate = path.resolve(
    canonicalThumbsRoot,
    safeSha.slice(0, 2),
    `${safeSha}_${validSize}.webp`,
  );
  if (!isCanonicalPathInsideOrEqual(canonicalThumbsRoot, candidate)) {
    throw new BowerError("PATH_TRAVERSAL", "Thumbnail path escapes canonical thumbs root", {
      canonicalThumbsRoot,
      candidate,
    });
  }
  return candidate;
}

/**
 * Resolves `<cacheDir>/thumbs`, rejecting any symlink/junction on `thumbs` and ensuring disjointness from `vaultDir`.
 */
export function resolveSafeThumbsRoot(vaultDir: string, cacheDir: string): string {
  assertCacheOutsideVault(vaultDir, cacheDir);
  return resolveSafeSubdir(cacheDir, "thumbs", [vaultDir]);
}

/**
 * Resolves `<cacheDir>/thumbs/<sha[0:2]>/<sha>_<size>.webp`, rejecting symlinks/junctions at every segment.
 */
export function resolveSafeThumbFilePath(
  vaultDir: string,
  cacheDir: string,
  sha256: string,
  size: ThumbSize = DEFAULT_THUMB_SIZE,
): string {
  const safeSha = assertSha256Hex(sha256, "sha256");
  const validSize = assertValidThumbSize(size);
  const thumbsRoot = resolveSafeThumbsRoot(vaultDir, cacheDir);
  const literalThumb = assertNoSymlinkAlongSegments(thumbsRoot, [
    safeSha.slice(0, 2),
    `${safeSha}_${validSize}.webp`,
  ]);
  return assertCanonicalPathInside(thumbsRoot, literalThumb);
}
