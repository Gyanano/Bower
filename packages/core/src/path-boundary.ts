import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { BowerError } from "@bower/shared";

const MAX_SYMLINK_HOPS = 40;

function parseSafeSegments(relPath: string | readonly string[], allowEmpty = false): string[] {
  const segments =
    typeof relPath === "string" ? relPath.split(/[\\/]+/).filter(Boolean) : [...relPath];
  if (!allowEmpty && segments.length === 0) {
    throw new BowerError("PATH_TRAVERSAL", "Relative path segments cannot be empty");
  }
  for (const seg of segments) {
    if (!seg || seg === "." || seg === ".." || seg.includes("\0") || /[\\/]/.test(seg)) {
      throw new BowerError("PATH_TRAVERSAL", `Illegal path segment: "${seg}"`, { seg });
    }
  }
  return segments;
}

function getErrnoCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

export function normalizePathForComparison(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function resolveCanonicalPathInternal(targetPath: string, hops: number): string {
  if (!targetPath || targetPath.includes("\0")) {
    throw new BowerError("PATH_TRAVERSAL", "Path is empty or contains null byte", {
      targetPath,
    });
  }

  const tailSegments: string[] = [];
  let current = path.resolve(targetPath);

  while (true) {
    try {
      const realAncestor = fs.realpathSync.native(current);
      return tailSegments.length === 0
        ? realAncestor
        : path.join(realAncestor, ...tailSegments.reverse());
    } catch (err) {
      if (getErrnoCode(err) !== "ENOENT") {
        throw new BowerError("PATH_TRAVERSAL", `Failed to canonicalize path: ${targetPath}`, {
          targetPath,
          current,
          cause: err instanceof Error ? err.message : String(err),
        });
      }

      let linkStats: fs.Stats | null = null;
      try {
        linkStats = fs.lstatSync(current);
      } catch (lstatErr) {
        if (getErrnoCode(lstatErr) !== "ENOENT") {
          throw new BowerError("PATH_TRAVERSAL", `Failed to inspect ancestor path: ${current}`, {
            targetPath,
            current,
            cause: lstatErr instanceof Error ? lstatErr.message : String(lstatErr),
          });
        }
      }

      if (linkStats?.isSymbolicLink()) {
        if (hops >= MAX_SYMLINK_HOPS) {
          throw new BowerError("PATH_TRAVERSAL", `Exceeded symlink depth resolving ${targetPath}`, {
            targetPath,
          });
        }
        let rawLinkTarget: string;
        try {
          rawLinkTarget = fs.readlinkSync(current);
        } catch (readlinkErr) {
          throw new BowerError("PATH_TRAVERSAL", `Failed to read symlink target: ${current}`, {
            targetPath,
            current,
            cause: readlinkErr instanceof Error ? readlinkErr.message : String(readlinkErr),
          });
        }
        const cleanedTarget =
          process.platform === "win32" && /^\\\?\?\\[A-Za-z]:/.test(rawLinkTarget)
            ? rawLinkTarget.slice(4)
            : rawLinkTarget;
        const resolvedLink = path.resolve(path.dirname(current), cleanedTarget);
        const canonicalLinkTarget = resolveCanonicalPathInternal(resolvedLink, hops + 1);
        return tailSegments.length === 0
          ? canonicalLinkTarget
          : path.join(canonicalLinkTarget, ...tailSegments.reverse());
      }

      const parent = path.dirname(current);
      if (parent === current) {
        throw new BowerError(
          "PATH_TRAVERSAL",
          `No existing filesystem ancestor for ${targetPath}`,
          {
            targetPath,
          },
        );
      }
      tailSegments.push(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Resolves the canonical filesystem path by walking up to the nearest existing ancestor
 * (following symlinks and Windows junctions, even when dangling) and re-attaching tail segments.
 */
export function resolveCanonicalPath(targetPath: string): string {
  return resolveCanonicalPathInternal(targetPath, 0);
}

/**
 * Checks whether `canonicalCandidate` is equal to or strictly inside `canonicalRoot` by full path segments.
 */
export function isCanonicalPathInsideOrEqual(
  canonicalRoot: string,
  canonicalCandidate: string,
): boolean {
  const normRoot = normalizePathForComparison(canonicalRoot);
  const normCandidate = normalizePathForComparison(canonicalCandidate);
  const rel = path.relative(normRoot, normCandidate);
  if (rel === "") {
    return true;
  }
  if (path.isAbsolute(rel)) {
    return false;
  }
  return rel !== ".." && !rel.startsWith(`..${path.sep}`);
}

/**
 * Canonicalizes both paths and checks whether `candidatePath` is inside or equal to `rootDir`.
 */
export function isPathInsideOrEqual(rootDir: string, candidatePath: string): boolean {
  const canonRoot = resolveCanonicalPath(rootDir);
  const canonCandidate = resolveCanonicalPath(candidatePath);
  return isCanonicalPathInsideOrEqual(canonRoot, canonCandidate);
}

/**
 * Asserts `targetPath` resolves canonically inside `rootDir` (rejecting symlinks/junctions that escape).
 */
export function assertCanonicalPathInside(
  rootDir: string,
  targetPath: string,
  options?: { allowSelf?: boolean },
): string {
  const canonRoot = resolveCanonicalPath(rootDir);
  const canonTarget = resolveCanonicalPath(targetPath);

  if (!isCanonicalPathInsideOrEqual(canonRoot, canonTarget)) {
    throw new BowerError("PATH_TRAVERSAL", "Path escapes canonical root directory", {
      rootDir: canonRoot,
      targetPath: canonTarget,
    });
  }

  const rel = path.relative(
    normalizePathForComparison(canonRoot),
    normalizePathForComparison(canonTarget),
  );
  if (rel === "" && !options?.allowSelf) {
    throw new BowerError("PATH_TRAVERSAL", "Target path cannot equal root directory", {
      rootDir: canonRoot,
      targetPath: canonTarget,
    });
  }

  return canonTarget;
}

function hasLexicalAncestorInsideCanonicalDir(
  rawPath: string,
  canonicalForbiddenDir: string,
): boolean {
  let cursor = path.resolve(rawPath);
  while (true) {
    if (isCanonicalPathInsideOrEqual(canonicalForbiddenDir, cursor)) {
      return true;
    }
    try {
      if (isCanonicalPathInsideOrEqual(canonicalForbiddenDir, resolveCanonicalPath(cursor))) {
        return true;
      }
    } catch {
      // Fall back to lexical check when an intermediate ancestor cannot be canonicalized.
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return false;
    }
    cursor = parent;
  }
}

/**
 * Bidirectionally ensures `vaultDir` and `externalDir` do not overlap or nest inside each other,
 * including lexical symlink/junction aliases mounted inside protected directories.
 */
export function assertDirectoriesDisjoint(
  vaultDir: string,
  externalDir: string,
  label = "Cache or credential directory",
): void {
  const canonVault = resolveCanonicalPath(vaultDir);
  const canonExternal = resolveCanonicalPath(externalDir);

  if (
    isCanonicalPathInsideOrEqual(canonVault, canonExternal) ||
    isCanonicalPathInsideOrEqual(canonExternal, canonVault) ||
    hasLexicalAncestorInsideCanonicalDir(vaultDir, canonExternal) ||
    hasLexicalAncestorInsideCanonicalDir(externalDir, canonVault)
  ) {
    throw new BowerError(
      "CACHE_INSIDE_VAULT",
      `${label} must not overlap with or reside inside the Vault directory`,
      {
        vaultDir: canonVault,
        externalDir: canonExternal,
      },
    );
  }
}

/**
 * Walks each relative segment from `baseDir`, calling `lstatSync` on every existing segment
 * and rejecting any symlink or Windows junction along the path.
 */
export function assertNoSymlinkAlongSegments(baseDir: string, segments: readonly string[]): string {
  const safeSegments = parseSafeSegments(segments, false);
  let current = resolveCanonicalPath(baseDir);

  for (const seg of safeSegments) {
    current = path.join(current, seg);
    try {
      const stats = fs.lstatSync(current);
      if (stats.isSymbolicLink()) {
        throw new BowerError("PATH_TRAVERSAL", `Symlink or junction disallowed at: ${current}`, {
          baseDir,
          segment: seg,
          path: current,
        });
      }
    } catch (err) {
      if (BowerError.isBowerError(err)) {
        throw err;
      }
      if (getErrnoCode(err) !== "ENOENT") {
        throw new BowerError("PATH_TRAVERSAL", `Failed to inspect path segment: ${current}`, {
          baseDir,
          segment: seg,
          cause: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  return current;
}

/**
 * Verifies a direct child entry under a Vault collection has no symlink/junction at either
 * the collection path or the entry itself, and returns the literal non-resolved entry path.
 */
export function assertSafeDirectChildEntry(
  rootDir: string,
  collectionRelPath: string | readonly string[],
  entryName: string,
): string {
  const collectionSegments = parseSafeSegments(collectionRelPath, false);
  const [safeEntryName] = parseSafeSegments([entryName], false);
  if (!safeEntryName) {
    throw new BowerError("PATH_TRAVERSAL", "Entry name cannot be empty");
  }

  const canonRoot = resolveCanonicalPath(rootDir);
  const collectionLiteral = assertNoSymlinkAlongSegments(canonRoot, collectionSegments);
  const entryLiteral = assertNoSymlinkAlongSegments(canonRoot, [
    ...collectionSegments,
    safeEntryName,
  ]);

  if (path.basename(entryLiteral) !== safeEntryName) {
    throw new BowerError("PATH_TRAVERSAL", "Entry basename mismatch", {
      entryName: safeEntryName,
      entryLiteral,
    });
  }

  const expectedCollectionCanon = assertCanonicalPathInside(canonRoot, collectionLiteral);
  const actualParentCanon = resolveCanonicalPath(path.dirname(entryLiteral));
  if (
    normalizePathForComparison(actualParentCanon) !==
    normalizePathForComparison(expectedCollectionCanon)
  ) {
    throw new BowerError("PATH_TRAVERSAL", "Entry parent escaped collection directory", {
      expectedCollection: expectedCollectionCanon,
      actualParent: actualParentCanon,
    });
  }

  try {
    const entryStats = fs.lstatSync(entryLiteral);
    if (entryStats.isSymbolicLink()) {
      throw new BowerError(
        "PATH_TRAVERSAL",
        `Direct entry cannot be a symlink/junction: ${entryLiteral}`,
        {
          entryLiteral,
        },
      );
    }
    const entryCanon = resolveCanonicalPath(entryLiteral);
    if (normalizePathForComparison(entryCanon) !== normalizePathForComparison(entryLiteral)) {
      throw new BowerError("PATH_TRAVERSAL", "Direct entry resolved outside literal location", {
        entryLiteral,
        entryCanon,
      });
    }
  } catch (err) {
    if (BowerError.isBowerError(err)) {
      throw err;
    }
    if (getErrnoCode(err) !== "ENOENT") {
      throw new BowerError("PATH_TRAVERSAL", `Failed to inspect direct entry: ${entryLiteral}`, {
        entryLiteral,
        cause: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return entryLiteral;
}

function assertLstatMatches(
  targetPath: string,
  expectedKind: "directory" | "file",
  errorMessage: string,
): void {
  try {
    const stats = fs.lstatSync(targetPath);
    if (stats.isSymbolicLink()) {
      throw new BowerError("PATH_TRAVERSAL", `Symlink or junction disallowed at: ${targetPath}`, {
        path: targetPath,
      });
    }
    if (expectedKind === "directory" ? !stats.isDirectory() : !stats.isFile()) {
      throw new BowerError("VAULT_INVALID", errorMessage, {
        path: targetPath,
        expectedKind,
      });
    }
  } catch (err) {
    if (BowerError.isBowerError(err)) {
      throw err;
    }
    if (getErrnoCode(err) !== "ENOENT") {
      throw new BowerError("VAULT_INVALID", errorMessage, {
        path: targetPath,
        expectedKind,
        cause: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

/**
 * Verifies that `rootDir` (or `rootDir/...segments`) has no symlinks/junctions along any segment
 * and, for every segment that exists on disk, is a real directory rather than a regular file or FIFO.
 */
export function assertOptionalRealDirectory(rootDir: string, segments?: readonly string[]): string {
  const canonRoot = resolveCanonicalPath(rootDir);
  assertLstatMatches(
    canonRoot,
    "directory",
    `Expected real directory at Vault layout path: ${canonRoot}`,
  );

  if (!segments || segments.length === 0) {
    return canonRoot;
  }

  const safeSegments = parseSafeSegments(segments, false);
  let current = canonRoot;
  for (const seg of safeSegments) {
    current = path.join(current, seg);
    assertLstatMatches(
      current,
      "directory",
      `Expected real directory at Vault layout path: ${current}`,
    );
  }
  return assertCanonicalPathInside(canonRoot, current);
}

/**
 * Verifies that `rootDir/...segments` has real directories for all existing parent segments,
 * has no symlinks/junctions, and if the leaf exists, is a regular file (not a directory/FIFO).
 */
export function assertOptionalRegularFile(rootDir: string, segments: readonly string[]): string {
  const safeSegments = parseSafeSegments(segments, false);
  const canonRoot = assertOptionalRealDirectory(rootDir);
  let current = canonRoot;
  for (let i = 0; i < safeSegments.length; i += 1) {
    const seg = safeSegments[i];
    if (!seg) {
      throw new BowerError("PATH_TRAVERSAL", "Path segment cannot be empty");
    }
    current = path.join(current, seg);
    const isLeaf = i === safeSegments.length - 1;
    assertLstatMatches(
      current,
      isLeaf ? "file" : "directory",
      isLeaf
        ? `Expected regular file at Vault path: ${current}`
        : `Expected real directory at Vault layout path: ${current}`,
    );
  }
  return assertCanonicalPathInside(canonRoot, current);
}

/**
 * Resolves a subdirectory strictly inside `parentDir` with zero symlinks/junctions or non-directory
 * entries on any segment, optionally asserting disjointness from other roots (e.g. Vault vs OS cache).
 */
export function resolveSafeSubdir(
  parentDir: string,
  relSubdir: string | readonly string[],
  forbiddenDisjointDirs: readonly string[] = [],
): string {
  const segments = parseSafeSegments(relSubdir, false);
  const canonParent = assertOptionalRealDirectory(parentDir);
  const literalSubdir = assertNoSymlinkAlongSegments(canonParent, segments);
  const canonSubdir = assertOptionalRealDirectory(canonParent, segments);
  assertCanonicalPathInside(canonParent, literalSubdir);

  for (const forbidden of forbiddenDisjointDirs) {
    assertDirectoriesDisjoint(forbidden, canonSubdir, "Subdirectory");
  }

  return canonSubdir;
}

/**
 * Asynchronously walks each segment from `baseDir` via `fsp.lstat`, rejecting any symlink or
 * Windows junction along existing prefixes without performing synchronous filesystem I/O.
 */
export async function assertNoSymlinkAlongSegmentsAsync(
  baseDir: string,
  segments: readonly string[],
): Promise<string> {
  const safeSegments = parseSafeSegments(segments, false);
  const resolvedBase = path.resolve(baseDir);

  try {
    const baseStats = await fsp.lstat(resolvedBase);
    if (baseStats.isSymbolicLink()) {
      throw new BowerError("PATH_TRAVERSAL", `Symlink or junction disallowed at: ${resolvedBase}`, {
        baseDir: resolvedBase,
      });
    }
    if (!baseStats.isDirectory()) {
      throw new BowerError("PATH_TRAVERSAL", `Expected real directory at: ${resolvedBase}`, {
        baseDir: resolvedBase,
      });
    }
  } catch (err) {
    if (BowerError.isBowerError(err)) {
      throw err;
    }
    if (getErrnoCode(err) === "ENOENT") {
      return path.join(resolvedBase, ...safeSegments);
    }
    throw new BowerError("PATH_TRAVERSAL", `Failed to inspect base path: ${resolvedBase}`, {
      baseDir: resolvedBase,
      cause: err instanceof Error ? err.message : String(err),
    });
  }

  let current = resolvedBase;
  for (let i = 0; i < safeSegments.length; i += 1) {
    const seg = safeSegments[i];
    if (!seg) {
      throw new BowerError("PATH_TRAVERSAL", "Path segment cannot be empty");
    }
    current = path.join(current, seg);
    const isLeaf = i === safeSegments.length - 1;
    try {
      const stats = await fsp.lstat(current);
      if (stats.isSymbolicLink()) {
        throw new BowerError("PATH_TRAVERSAL", `Symlink or junction disallowed at: ${current}`, {
          baseDir: resolvedBase,
          segment: seg,
          path: current,
        });
      }
      if (!isLeaf && !stats.isDirectory()) {
        throw new BowerError("PATH_TRAVERSAL", `Expected directory segment at: ${current}`, {
          baseDir: resolvedBase,
          segment: seg,
          path: current,
        });
      }
    } catch (err) {
      if (BowerError.isBowerError(err)) {
        throw err;
      }
      if (getErrnoCode(err) === "ENOENT") {
        const rest = safeSegments.slice(i + 1);
        return rest.length > 0 ? path.join(current, ...rest) : current;
      }
      throw new BowerError("PATH_TRAVERSAL", `Failed to inspect path segment: ${current}`, {
        baseDir: resolvedBase,
        segment: seg,
        cause: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return current;
}

export interface VerifiedExistingFileInfo {
  realPath: string;
  sizeBytes: number;
  mtimeMs: number;
}

/**
 * Asynchronously verifies that `targetPath` is a non-empty regular file strictly inside
 * `canonicalRoot` with zero symlinks or Windows junctions along any segment.
 */
export async function verifyExistingFileInsideCanonicalRootAsync(
  canonicalRoot: string,
  targetPath: string,
): Promise<VerifiedExistingFileInfo | null> {
  if (!isCanonicalPathInsideOrEqual(canonicalRoot, targetPath)) {
    throw new BowerError("PATH_TRAVERSAL", "Path escapes canonical root directory", {
      rootDir: canonicalRoot,
      targetPath,
    });
  }

  const rel = path.relative(canonicalRoot, targetPath);
  const relSegments = rel.split(path.sep).filter(Boolean);
  if (relSegments.length === 0) {
    throw new BowerError("PATH_TRAVERSAL", "Target path cannot equal root directory", {
      rootDir: canonicalRoot,
      targetPath,
    });
  }

  try {
    const [stats, realPath] = await Promise.all([fsp.lstat(targetPath), fsp.realpath(targetPath)]);
    if (stats.isSymbolicLink()) {
      throw new BowerError("PATH_TRAVERSAL", `Symlink or junction disallowed at: ${targetPath}`, {
        rootDir: canonicalRoot,
        targetPath,
      });
    }
    if (
      !isCanonicalPathInsideOrEqual(canonicalRoot, realPath) ||
      normalizePathForComparison(realPath) !== normalizePathForComparison(targetPath)
    ) {
      throw new BowerError("PATH_TRAVERSAL", "File escaped canonical root via symlink/junction", {
        rootDir: canonicalRoot,
        targetPath,
        realPath,
      });
    }
    if (!stats.isFile() || stats.size <= 0) {
      return null;
    }
    return {
      realPath,
      sizeBytes: stats.size,
      mtimeMs: stats.mtimeMs,
    };
  } catch (err) {
    if (BowerError.isBowerError(err)) {
      throw err;
    }
    if (getErrnoCode(err) === "ENOENT") {
      await assertNoSymlinkAlongSegmentsAsync(canonicalRoot, relSegments);
      return null;
    }
    throw new BowerError("PATH_TRAVERSAL", `Failed to verify file path: ${targetPath}`, {
      rootDir: canonicalRoot,
      targetPath,
      cause: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Lightweight LRU-hit verification checking `lstat` on `(canonicalRoot, shardDir, targetPath)`
 * without `fsp.realpath` overhead, rejecting any symlink or Windows junction with `PATH_TRAVERSAL`.
 */
export async function verifyCachedThumbNoSymlinkAsync(
  canonicalRoot: string,
  targetPath: string,
  expectedSizeBytes: number,
): Promise<boolean> {
  if (!isCanonicalPathInsideOrEqual(canonicalRoot, targetPath)) {
    throw new BowerError("PATH_TRAVERSAL", "Path escapes canonical root directory", {
      rootDir: canonicalRoot,
      targetPath,
    });
  }

  const shardDir = path.dirname(targetPath);
  const [rootRes, shardRes, fileRes] = await Promise.allSettled([
    fsp.lstat(canonicalRoot),
    fsp.lstat(shardDir),
    fsp.lstat(targetPath),
  ]);

  const checkDir = (res: PromiseSettledResult<fs.Stats>, label: string): boolean => {
    if (res.status === "rejected") {
      if (getErrnoCode(res.reason) === "ENOENT") {
        return false;
      }
      throw new BowerError("PATH_TRAVERSAL", `Failed to inspect ${label}`, {
        rootDir: canonicalRoot,
        targetPath,
      });
    }
    if (res.value.isSymbolicLink() || !res.value.isDirectory()) {
      throw new BowerError("PATH_TRAVERSAL", `Symlink or non-directory disallowed at ${label}`, {
        rootDir: canonicalRoot,
        targetPath,
      });
    }
    return true;
  };

  if (!checkDir(rootRes, "thumbsRoot") || !checkDir(shardRes, "shardDir")) {
    return false;
  }

  if (fileRes.status === "rejected") {
    if (getErrnoCode(fileRes.reason) === "ENOENT") {
      return false;
    }
    throw new BowerError("PATH_TRAVERSAL", `Failed to inspect file: ${targetPath}`, {
      rootDir: canonicalRoot,
      targetPath,
    });
  }

  if (fileRes.value.isSymbolicLink()) {
    throw new BowerError("PATH_TRAVERSAL", `Symlink or junction disallowed at: ${targetPath}`, {
      rootDir: canonicalRoot,
      targetPath,
    });
  }

  return (
    fileRes.value.isFile() && fileRes.value.size > 0 && fileRes.value.size === expectedSizeBytes
  );
}
