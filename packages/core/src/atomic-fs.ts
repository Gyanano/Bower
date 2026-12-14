import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { BowerError } from "@bower/shared";
import {
  assertCanonicalPathInside,
  isCanonicalPathInsideOrEqual,
  normalizePathForComparison,
  resolveCanonicalPath,
} from "./path-boundary.js";

const RETRYABLE_RENAME_ERRORS = new Set(["EPERM", "EBUSY", "EACCES"]);

/**
 * Ensures `targetPath` resolves canonically inside `rootDir` (blocks traversal, escaping symlinks/junctions, and NUL bytes).
 */
export function assertPathInside(
  rootDir: string,
  targetPath: string,
  options?: { allowSelf?: boolean },
): string {
  if (rootDir.includes("\0") || targetPath.includes("\0")) {
    throw new BowerError("PATH_TRAVERSAL", "Path contains null byte", { rootDir, targetPath });
  }

  const canonRoot = resolveCanonicalPath(rootDir);
  const canonTarget = resolveCanonicalPath(targetPath);

  if (!isCanonicalPathInsideOrEqual(canonRoot, canonTarget)) {
    throw new BowerError("PATH_TRAVERSAL", "Path escapes root directory", {
      rootDir: canonRoot,
      targetPath: canonTarget,
    });
  }

  const normRoot = normalizePathForComparison(canonRoot);
  const normTarget = normalizePathForComparison(canonTarget);
  if (path.relative(normRoot, normTarget) === "") {
    if (options?.allowSelf) {
      return path.resolve(rootDir);
    }
    throw new BowerError("PATH_TRAVERSAL", "Target path cannot equal root directory", {
      rootDir: canonRoot,
      targetPath: canonTarget,
    });
  }

  // Preserve exact filename casing (e.g. DESIGN.md, Component.tsx) using non-lowercased paths.
  const rel = path.relative(canonRoot, canonTarget);
  return path.resolve(rootDir, rel);
}

/**
 * Joins `segments` under `rootDir` and asserts the final path remains inside `rootDir`.
 */
export function resolveSafeVaultPath(rootDir: string, ...segments: string[]): string {
  for (const seg of segments) {
    if (!seg || seg.includes("\0")) {
      throw new BowerError("PATH_TRAVERSAL", "Invalid path segment", { seg });
    }
  }
  return assertPathInside(rootDir, path.resolve(rootDir, ...segments));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getErrnoCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

export interface AtomicWriteOptions {
  rootDir?: string;
  sync?: boolean;
  beforeRenameAttempt?: () => void;
}

export async function withWindowsFsRetry<T>(
  work: () => Promise<T>,
  options?: { beforeAttempt?: () => void },
): Promise<T> {
  const maxAttempts = 6;
  let delayMs = 15;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    options?.beforeAttempt?.();
    try {
      return await work();
    } catch (err) {
      lastError = err;
      const code = getErrnoCode(err);
      if (attempt < maxAttempts && code !== undefined && RETRYABLE_RENAME_ERRORS.has(code)) {
        await sleep(delayMs);
        delayMs *= 2;
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

/**
 * Writes `data` atomically using a unique `.tmp.<pid>.<rand>` sibling file, fsync, and rename.
 * Cleans up any leftover temp file if writing or renaming fails.
 */
export async function writeFileAtomic(
  filePath: string,
  data: string | Uint8Array,
  options?: AtomicWriteOptions,
): Promise<void> {
  if (filePath.includes("\0")) {
    throw new BowerError("PATH_TRAVERSAL", "File path contains null byte", { filePath });
  }

  let resolvedPath = path.resolve(filePath);
  if (options?.rootDir) {
    resolvedPath = assertCanonicalPathInside(options.rootDir, resolvedPath);
  }
  const dir = path.dirname(resolvedPath);
  await fsp.mkdir(dir, { recursive: true });
  if (options?.rootDir) {
    assertCanonicalPathInside(options.rootDir, dir, { allowSelf: true });
    resolvedPath = assertCanonicalPathInside(options.rootDir, resolvedPath);
  }

  const suffix = `${process.pid}.${crypto.randomBytes(6).toString("hex")}`;
  const tempPath = `${resolvedPath}.tmp.${suffix}`;

  try {
    const handle = await fsp.open(tempPath, "w", 0o666);
    try {
      if (typeof data === "string") {
        await handle.writeFile(data, "utf8");
      } else {
        await handle.writeFile(data);
      }
      if (options?.sync !== false) {
        await handle.sync();
      }
    } finally {
      await handle.close();
    }

    await withWindowsFsRetry(() => fsp.rename(tempPath, resolvedPath), {
      beforeAttempt: options?.beforeRenameAttempt,
    });
  } catch (err) {
    try {
      await removeFileIfExists(tempPath);
    } catch {
      // Ignore cleanup failures after primary write error.
    }
    if (BowerError.isBowerError(err)) {
      throw err;
    }
    const errnoCode = getErrnoCode(err);
    throw new BowerError("ATOMIC_WRITE_FAILED", `Atomic write failed for ${resolvedPath}`, {
      filePath: resolvedPath,
      ...(errnoCode ? { errnoCode } : {}),
      cause: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function writeJsonAtomic(
  filePath: string,
  value: unknown,
  options?: AtomicWriteOptions,
): Promise<void> {
  const json = `${JSON.stringify(value, null, 2)}\n`;
  await writeFileAtomic(filePath, json, options);
}

export async function readJsonFile(filePath: string): Promise<unknown> {
  const raw = await fsp.readFile(filePath, "utf8");
  return JSON.parse(raw) as unknown;
}

export async function removeFileIfExists(filePath: string): Promise<boolean> {
  try {
    await withWindowsFsRetry(() => fsp.unlink(filePath));
    return true;
  } catch (err) {
    if (getErrnoCode(err) === "ENOENT") {
      return false;
    }
    throw err;
  }
}
