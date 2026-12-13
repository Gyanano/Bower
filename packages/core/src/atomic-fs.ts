import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { BowerError } from "@bower/shared";

const RETRYABLE_RENAME_ERRORS = new Set(["EPERM", "EBUSY", "EACCES"]);

function normalizeForComparison(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * Ensures `targetPath` resolves inside `rootDir` (blocks traversal, NUL bytes, and cross-drive escapes).
 */
export function assertPathInside(
  rootDir: string,
  targetPath: string,
  options?: { allowSelf?: boolean },
): string {
  if (rootDir.includes("\0") || targetPath.includes("\0")) {
    throw new BowerError("PATH_TRAVERSAL", "Path contains null byte", { rootDir, targetPath });
  }

  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  const normRoot = normalizeForComparison(resolvedRoot);
  const normTarget = normalizeForComparison(resolvedTarget);
  const rel = path.relative(normRoot, normTarget);

  const isSame = rel === "" || rel === ".";
  if (isSame) {
    if (options?.allowSelf) {
      return resolvedTarget;
    }
    throw new BowerError("PATH_TRAVERSAL", "Target path cannot equal root directory", {
      rootDir: resolvedRoot,
      targetPath: resolvedTarget,
    });
  }

  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new BowerError("PATH_TRAVERSAL", "Path escapes root directory", {
      rootDir: resolvedRoot,
      targetPath: resolvedTarget,
    });
  }

  return resolvedTarget;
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

async function withWindowsFsRetry<T>(work: () => Promise<T>): Promise<T> {
  const maxAttempts = 6;
  let delayMs = 15;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await work();
    } catch (err) {
      const code = getErrnoCode(err);
      if (attempt < maxAttempts && code !== undefined && RETRYABLE_RENAME_ERRORS.has(code)) {
        await sleep(delayMs);
        delayMs *= 2;
        continue;
      }
      throw err;
    }
  }
  throw new Error("Unreachable retry loop exit");
}

/**
 * Writes `data` atomically using a unique `.tmp.<pid>.<rand>` sibling file, fsync, and rename.
 * Cleans up any leftover temp file if writing or renaming fails.
 */
export async function writeFileAtomic(filePath: string, data: string | Uint8Array): Promise<void> {
  if (filePath.includes("\0")) {
    throw new BowerError("PATH_TRAVERSAL", "File path contains null byte", { filePath });
  }

  const resolvedPath = path.resolve(filePath);
  const dir = path.dirname(resolvedPath);
  await fsp.mkdir(dir, { recursive: true });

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
      await handle.sync();
    } finally {
      await handle.close();
    }

    await withWindowsFsRetry(() => fsp.rename(tempPath, resolvedPath));
  } catch (err) {
    try {
      if (fs.existsSync(tempPath)) {
        await fsp.unlink(tempPath);
      }
    } catch {
      // Ignore cleanup failures after primary write error.
    }
    if (BowerError.isBowerError(err)) {
      throw err;
    }
    throw new BowerError("ATOMIC_WRITE_FAILED", `Atomic write failed for ${resolvedPath}`, {
      filePath: resolvedPath,
      cause: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  const json = `${JSON.stringify(value, null, 2)}\n`;
  await writeFileAtomic(filePath, json);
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
