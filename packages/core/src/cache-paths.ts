import os from "node:os";
import path from "node:path";
import { assertSafeId } from "@bower/shared";
import { assertDirectoriesDisjoint } from "./path-boundary.js";

export interface ResolveCacheOptions {
  cacheRootOverride?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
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

export function getThumbPath(cacheDir: string, sha256: string): string {
  return path.join(cacheDir, "thumbs", sha256.slice(0, 2), `${sha256}_480.webp`);
}
