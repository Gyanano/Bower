import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assertSafeId, BowerError } from "@bower/shared";

export interface ResolveCacheOptions {
  cacheRootOverride?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

function normalizePathCase(targetPath: string, platform = process.platform): string {
  const resolved = path.resolve(targetPath);
  let canonical = resolved;
  try {
    if (fs.existsSync(resolved)) {
      canonical = fs.realpathSync(resolved);
    }
  } catch {
    canonical = resolved;
  }
  return platform === "win32" ? canonical.toLowerCase() : canonical;
}

/**
 * Resolves the OS-appropriate external cache root outside any user Vault directory.
 */
export function resolveOsCacheBaseDir(
  platform: NodeJS.Platform = process.platform,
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
 * Resolves `<cacheBase>/<vaultId>` for SQLite index and generated thumbnails.
 */
export function resolveVaultCacheDir(vaultId: string, options?: ResolveCacheOptions): string {
  const safeVaultId = assertSafeId(vaultId, "vaultId");
  if (options?.cacheRootOverride) {
    return path.resolve(options.cacheRootOverride, safeVaultId);
  }
  const baseDir = resolveOsCacheBaseDir(
    options?.platform ?? process.platform,
    options?.env ?? process.env,
    options?.homeDir ?? os.homedir(),
  );
  return path.join(baseDir, safeVaultId);
}

/**
 * Hard boundary check: refuses to place rebuildable caches or secrets inside a Vault directory.
 */
export function assertCacheOutsideVault(vaultDir: string, cacheDir: string): void {
  const normVault = normalizePathCase(vaultDir);
  const normCache = normalizePathCase(cacheDir);
  const rel = path.relative(normVault, normCache);

  const isSameOrInside =
    rel === "" || rel === "." || (!rel.startsWith("..") && !path.isAbsolute(rel));

  if (isSameOrInside) {
    throw new BowerError(
      "CACHE_INSIDE_VAULT",
      "Cache or credential directory must not reside inside the Vault directory",
      { vaultDir: path.resolve(vaultDir), cacheDir: path.resolve(cacheDir) },
    );
  }
}

export function getIndexDbPath(cacheDir: string): string {
  return path.join(cacheDir, "index.sqlite");
}

export function getThumbsRootDir(cacheDir: string): string {
  return path.join(cacheDir, "thumbs");
}

export function getThumbPath(cacheDir: string, sha256: string): string {
  return path.join(cacheDir, "thumbs", sha256.slice(0, 2), `${sha256}_480.webp`);
}
