import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  assertSafeId,
  assertSafeSlug,
  assertSha256Hex,
  BOWER_DEEP_LINK_SCHEME,
  type BoardEntity,
  BoardEntitySchema,
  type BowerDeepLink,
  BowerDeepLinkActionSchema,
  BowerDeepLinkSchema,
  BowerError,
  type ClearDemoBoardResult,
  type ComponentDetail,
  type ComponentMeta,
  ComponentMetaSchema,
  DESIGN_MD_DERIVED_END,
  DESIGN_MD_DERIVED_START,
  type DesignTokensDtcg,
  DesignTokensDtcgSchema,
  type ImageExt,
  type ImageMimeType,
  type ImportImageInput,
  ImportImageInputSchema,
  type ImportImageResult,
  type InspirationMeta,
  InspirationMetaSchema,
  type ListInspirationsQuery,
  type RebuildIndexResult,
  type SearchInspirationsInput,
  type TasteDetail,
  type TasteManifest,
  TasteManifestSchema,
  type UpdateInspirationInput,
  UpdateInspirationInputSchema,
  type UpsertBoardInput,
  UpsertBoardInputSchema,
  type UpsertComponentInput,
  UpsertComponentInputSchema,
  type UpsertTasteInput,
  UpsertTasteInputSchema,
  type VaultManifest,
  VaultManifestSchema,
  type VaultStatus,
} from "@bower/shared";
import { AsyncMutex } from "./async-mutex.js";
import { readJsonFile, removeFileIfExists, writeFileAtomic, writeJsonAtomic } from "./atomic-fs.js";
import {
  assertCacheOutsideVault,
  assertCredentialsOutsideVault,
  resolveVaultCacheDir,
} from "./cache-paths.js";
import { CasStore, type GarbageCollectionResult, mimeTypeFromExt } from "./cas-store.js";
import {
  assertCanonicalPathInside,
  assertNoSymlinkAlongSegments,
  assertOptionalRealDirectory,
  assertOptionalRegularFile,
  assertSafeDirectChildEntry,
  normalizePathForComparison,
  resolveCanonicalPath,
  resolveSafeSubdir,
} from "./path-boundary.js";
import { SqliteIndexManager } from "./sqlite-index.js";
import { ensureThumbForBlob, inspectAndGenerateThumb } from "./thumbnails.js";

export interface VaultManagerTestHooks {
  beforeImportFileRead?: (filePath: string) => Promise<void> | void;
  beforeImportMetaCommit?: (info: {
    vaultDir: string;
    id: string;
    sha256: string;
  }) => Promise<void> | void;
  beforeBoardRefUpdate?: (info: {
    slug: string;
    inspirationId: string;
    index: number;
  }) => Promise<void> | void;
  beforeBoardIndexSync?: (info: {
    slug: string;
    inspirationId: string;
    index: number;
  }) => Promise<void> | void;
  beforeDemoRefUpdate?: (info: { inspirationId: string; index: number }) => Promise<void> | void;
  beforeDemoInspirationDelete?: (info: {
    inspirationId: string;
    index: number;
  }) => Promise<void> | void;
  onContextLockWait?: (info: { vaultDir: string }) => void;
  onPreviousLockWait?: (info: { previousVaultDir: string; nextVaultDir: string }) => void;
}

export interface OpenVaultOptions {
  createIfMissing?: boolean;
  name?: string;
  credentialsDir?: string;
  onCommit?: (vaultDir: string) => void;
}

export interface VaultManagerOptions {
  cacheRootOverride?: string;
  credentialsDir?: string;
  busyTimeoutMs?: number;
  testHooks?: VaultManagerTestHooks;
}

interface VaultContext {
  readonly vaultDir: string;
  readonly cacheDir: string;
  readonly manifest: VaultManifest;
  readonly casStore: CasStore;
  readonly indexManager: SqliteIndexManager;
  readonly mutex: AsyncMutex;
  closed: boolean;
}

/**
 * Parses and validates `bower://` deep links against path-traversal and unsafe identifiers.
 */
export function parseBowerDeepLink(rawUrl: string): BowerDeepLink {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new BowerError("INVALID_DEEP_LINK", "Deep link URL cannot be empty");
  }
  if (
    trimmed.includes("\0") ||
    /(?:^|[/?#\\])\.\.(?:$|[/?#\\])/.test(trimmed) ||
    /%2e%2e/i.test(trimmed)
  ) {
    throw new BowerError("INVALID_DEEP_LINK", "Deep link contains forbidden traversal sequence", {
      rawUrl: trimmed,
    });
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BowerError("INVALID_DEEP_LINK", `Malformed deep link URL: ${trimmed}`, {
      rawUrl: trimmed,
    });
  }

  if (parsed.protocol !== `${BOWER_DEEP_LINK_SCHEME}:`) {
    throw new BowerError("INVALID_DEEP_LINK", `Unsupported protocol: ${parsed.protocol}`, {
      rawUrl: trimmed,
    });
  }

  const params: Record<string, string> = {};
  parsed.searchParams.forEach((value, key) => {
    params[key] = value;
  });

  const hostAction = parsed.hostname.toLowerCase();
  const pathSegments = parsed.pathname
    .split("/")
    .map((segment) => decodeURIComponent(segment))
    .filter((segment) => segment.length > 0);

  for (const segment of pathSegments) {
    if (segment === "." || segment === ".." || segment.includes("\0")) {
      throw new BowerError("INVALID_DEEP_LINK", "Deep link path contains illegal segment", {
        rawUrl: trimmed,
      });
    }
  }
  if (pathSegments.length > 1) {
    throw new BowerError("INVALID_DEEP_LINK", "Deep link contains unexpected extra path segments", {
      rawUrl: trimmed,
    });
  }

  const rawAction = params.action ?? (hostAction || "open");
  const actionResult = BowerDeepLinkActionSchema.safeParse(rawAction);
  if (!actionResult.success) {
    throw new BowerError("INVALID_DEEP_LINK", `Unsupported deep link action: ${rawAction}`, {
      rawUrl: trimmed,
    });
  }
  const action = actionResult.data;

  const firstSegment = pathSegments[0];
  const id = params.id ?? (action === "inspiration" ? firstSegment : undefined);
  const slug =
    params.slug ??
    (action === "board" || action === "taste" || action === "component" ? firstSegment : undefined);
  const boardSlug = params.board ?? params.boardSlug ?? (action === "board" ? slug : undefined);
  const query = params.q ?? params.query;
  const sourceUrl = params.sourceUrl ?? params.url;

  const result = BowerDeepLinkSchema.safeParse({
    rawUrl: trimmed,
    action,
    id,
    slug,
    boardSlug,
    query,
    sourceUrl,
    params,
  });

  if (!result.success) {
    throw new BowerError("INVALID_DEEP_LINK", "Deep link parameters failed validation", {
      rawUrl: trimmed,
      issues: result.error.issues,
    });
  }

  return result.data;
}

function formatTokenGroup(
  heading: string,
  tokens: Record<string, { $value: string | number; $description?: string }>,
): string[] {
  const entries = Object.entries(tokens).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) {
    return [];
  }
  const lines = [`### ${heading}`, ""];
  for (const [key, leaf] of entries) {
    const desc = leaf.$description ? ` — ${leaf.$description}` : "";
    lines.push(`- \`${key}\`: \`${String(leaf.$value)}\`${desc}`);
  }
  lines.push("");
  return lines;
}

/**
 * Generates `DESIGN.md` with a one-way derived upper block and preserved lower custom notes.
 */
export function renderTasteDesignMd(
  manifest: TasteManifest,
  tokens: DesignTokensDtcg,
  existingDesignMd?: string,
  customNotesOverride?: string,
): string {
  const derivedLines: string[] = [
    DESIGN_MD_DERIVED_START,
    `# ${manifest.name}`,
    "",
    manifest.summary ? `${manifest.summary}\n` : "",
    `- **Slug**: \`${manifest.slug}\``,
    `- **Version**: v${manifest.version}`,
    `- **Spacing Scale**: \`${tokens.spacingScale}\``,
    `- **Radius Scale**: \`${tokens.radiusScale}\``,
    `- **Elevation Scale**: \`${tokens.elevationScale}\``,
    `- **Neutral Warmth**: \`${tokens.neutralWarmth}\``,
    `- **Min Contrast Ratio**: \`${tokens.minContrastRatio}:1\``,
    "",
    ...formatTokenGroup("Color Tokens", tokens.color),
    ...formatTokenGroup("Typography Tokens", tokens.typography),
    ...formatTokenGroup("Spacing Tokens", tokens.spacing),
    ...formatTokenGroup("Radius Tokens", tokens.radius),
    ...formatTokenGroup("Elevation Tokens", tokens.elevation),
    ...formatTokenGroup("Motion Tokens", tokens.motion),
    DESIGN_MD_DERIVED_END,
  ].filter((line, index, arr) => !(line === "" && arr[index - 1] === ""));

  let lowerSection = "## Custom Design Notes\n\nAdd manual usage rules and anti-patterns below.\n";

  if (customNotesOverride !== undefined) {
    lowerSection = customNotesOverride.trimStart();
  } else if (existingDesignMd !== undefined) {
    const endIdx = existingDesignMd.indexOf(DESIGN_MD_DERIVED_END);
    if (endIdx !== -1) {
      lowerSection = existingDesignMd
        .slice(endIdx + DESIGN_MD_DERIVED_END.length)
        .replace(/^\r?\n+/, "");
    } else if (existingDesignMd.trim().length > 0) {
      lowerSection = existingDesignMd.trimStart();
    }
  }

  const upper = derivedLines.join("\n").trimEnd();
  const lower = lowerSection.trimEnd();
  return lower.length > 0 ? `${upper}\n\n${lower}\n` : `${upper}\n`;
}

function formatHistoryTimestamp(iso: string): string {
  return iso.replaceAll(":", "-");
}

function ensureEndsWithNewline(text: string): string {
  return text.endsWith("\n") ? text : `${text}\n`;
}

function assertNotSymlinkDirectory(targetDir: string): void {
  const stats = fs.lstatSync(targetDir);
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new BowerError("PATH_TRAVERSAL", `Expected real directory at: ${targetDir}`, {
      targetDir,
    });
  }
}

/**
 * Coordinates Vault SSOT files, CAS blobs, OS-external thumbnails, and SQLite index.
 */
export class VaultManager {
  private readonly options: VaultManagerOptions;
  private readonly lifecycleMutex = new AsyncMutex();
  private activeContext: VaultContext | null = null;

  constructor(options?: VaultManagerOptions) {
    this.options = options ?? {};
  }

  private requireActiveContext(): VaultContext {
    const ctx = this.activeContext;
    if (!ctx || ctx.closed) {
      throw new BowerError("VAULT_NOT_OPEN", "No Vault is currently open");
    }
    return ctx;
  }

  private async runWithContextLock<T>(work: (ctx: VaultContext) => Promise<T> | T): Promise<T> {
    const ctx = this.requireActiveContext();
    return ctx.mutex.runExclusive(
      async () => {
        if (ctx.closed || this.activeContext !== ctx) {
          throw new BowerError(
            "VAULT_NOT_OPEN",
            "Vault was closed or switched before operation ran",
          );
        }
        return work(ctx);
      },
      {
        onWait: () => {
          this.options.testHooks?.onContextLockWait?.({ vaultDir: ctx.vaultDir });
        },
      },
    );
  }

  private buildStatus(ctx: VaultContext | null): VaultStatus {
    if (!ctx || ctx.closed) {
      return {
        isOpen: false,
        vaultDir: null,
        cacheDir: null,
        indexDbPath: null,
        manifest: null,
        counts: { inspirations: 0, boards: 0, tastes: 0, components: 0 },
        lastReconciledAt: null,
      };
    }

    return {
      isOpen: true,
      vaultDir: ctx.vaultDir,
      cacheDir: ctx.cacheDir,
      indexDbPath: ctx.indexManager.dbPath,
      manifest: ctx.manifest,
      counts: ctx.indexManager.getCounts(),
      lastReconciledAt: ctx.indexManager.getLastReconciledAt(),
    };
  }

  private validateVaultLayoutPaths(resolvedVault: string): void {
    assertOptionalRealDirectory(resolvedVault);
    assertOptionalRegularFile(resolvedVault, ["vault.json"]);
    const requiredDirs: ReadonlyArray<readonly string[]> = [
      ["inspirations"],
      ["inspirations", "blobs"],
      ["inspirations", "meta"],
      ["boards"],
      ["tastes"],
      ["components"],
    ];
    for (const segments of requiredDirs) {
      assertOptionalRealDirectory(resolvedVault, segments);
    }
  }

  private async ensureVaultDirectories(resolvedVault: string): Promise<void> {
    await fsp.mkdir(resolvedVault, { recursive: true });
    await Promise.all([
      fsp.mkdir(path.join(resolvedVault, "inspirations", "blobs"), { recursive: true }),
      fsp.mkdir(path.join(resolvedVault, "inspirations", "meta"), { recursive: true }),
      fsp.mkdir(path.join(resolvedVault, "boards"), { recursive: true }),
      fsp.mkdir(path.join(resolvedVault, "tastes"), { recursive: true }),
      fsp.mkdir(path.join(resolvedVault, "components"), { recursive: true }),
    ]);
  }

  private async readAllInspirationsFromSsot(vaultDir: string): Promise<InspirationMeta[]> {
    const metaDir = resolveSafeSubdir(vaultDir, ["inspirations", "meta"]);
    if (!fs.existsSync(metaDir)) {
      return [];
    }
    const entries = await fsp.readdir(metaDir, { withFileTypes: true });
    const items: InspirationMeta[] = [];
    const seenIds = new Set<string>();
    for (const entry of entries) {
      if (!entry.name.endsWith(".json")) {
        continue;
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) {
        continue;
      }
      const absPath = assertSafeDirectChildEntry(vaultDir, ["inspirations", "meta"], entry.name);
      const parsed = InspirationMetaSchema.parse(await readJsonFile(absPath));
      const expectedId = entry.name.slice(0, -".json".length);
      if (parsed.id !== expectedId) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Inspiration metadata filename mismatch (possible sync conflict copy): ${entry.name} has id "${parsed.id}"`,
          { file: entry.name, expectedId, actualId: parsed.id },
        );
      }
      const dedupKey = process.platform === "win32" ? parsed.id.toLowerCase() : parsed.id;
      if (seenIds.has(dedupKey)) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Duplicate inspiration ID detected during scan: "${parsed.id}"`,
          { file: entry.name, id: parsed.id },
        );
      }
      seenIds.add(dedupKey);
      items.push(parsed);
    }
    return items;
  }

  private async readAllBoardsFromSsot(vaultDir: string): Promise<BoardEntity[]> {
    const boardsDir = resolveSafeSubdir(vaultDir, ["boards"]);
    if (!fs.existsSync(boardsDir)) {
      return [];
    }
    const entries = await fsp.readdir(boardsDir, { withFileTypes: true });
    const boards: BoardEntity[] = [];
    const seenSlugs = new Set<string>();
    for (const entry of entries) {
      if (!entry.name.endsWith(".json")) {
        continue;
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) {
        continue;
      }
      const absPath = assertSafeDirectChildEntry(vaultDir, "boards", entry.name);
      const parsed = BoardEntitySchema.parse(await readJsonFile(absPath));
      const expectedSlug = entry.name.slice(0, -".json".length);
      if (parsed.slug !== expectedSlug) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Board metadata filename mismatch (possible sync conflict copy): ${entry.name} has slug "${parsed.slug}"`,
          { file: entry.name, expectedSlug, actualSlug: parsed.slug },
        );
      }
      const dedupKey = process.platform === "win32" ? parsed.slug.toLowerCase() : parsed.slug;
      if (seenSlugs.has(dedupKey)) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Duplicate board slug detected during scan: "${parsed.slug}"`,
          { file: entry.name, slug: parsed.slug },
        );
      }
      seenSlugs.add(dedupKey);
      boards.push(parsed);
    }
    return boards;
  }

  /**
   * Two-phase vault opener: validates layout, boundaries, manifest, and SSOT snapshot
   * before mutating filesystem or draining previous context, and for shared cache
   * switches keeps previous context/connection intact until candidate COMMIT succeeds.
   */
  async open(vaultDir: string, openOptions?: OpenVaultOptions): Promise<VaultStatus> {
    return this.lifecycleMutex.runExclusive(async () => {
      const resolvedVault = resolveCanonicalPath(vaultDir);
      const credentialsDir = openOptions?.credentialsDir ?? this.options.credentialsDir;
      if (credentialsDir) {
        assertCredentialsOutsideVault(resolvedVault, credentialsDir);
      }

      // [S1b] Validate every planned layout path BEFORE any mkdir or file write.
      this.validateVaultLayoutPaths(resolvedVault);

      const createIfMissing = openOptions?.createIfMissing ?? true;
      const manifestPath = assertCanonicalPathInside(
        resolvedVault,
        assertNoSymlinkAlongSegments(resolvedVault, ["vault.json"]),
      );

      let manifest: VaultManifest;
      let shouldWriteNewManifest = false;

      if (fs.existsSync(manifestPath)) {
        let raw: unknown;
        try {
          raw = await readJsonFile(manifestPath);
        } catch (err) {
          throw new BowerError("VAULT_CORRUPT_MANIFEST", "Failed to parse vault.json", {
            cause: err instanceof Error ? err.message : String(err),
          });
        }
        const parsed = VaultManifestSchema.safeParse(raw);
        if (!parsed.success) {
          throw new BowerError("VAULT_CORRUPT_MANIFEST", "vault.json failed strict validation", {
            issues: parsed.error.issues,
          });
        }
        manifest = parsed.data;
      } else if (createIfMissing) {
        const now = new Date().toISOString();
        manifest = VaultManifestSchema.parse({
          schemaVersion: 1,
          vaultId: crypto.randomUUID(),
          name: openOptions?.name ?? (path.basename(resolvedVault) || "Bower Vault"),
          createdAt: now,
          updatedAt: now,
        });
        shouldWriteNewManifest = true;
      } else {
        throw new BowerError("VAULT_INVALID", `vault.json not found in ${resolvedVault}`, {
          vaultDir: resolvedVault,
        });
      }

      const cacheDir = resolveCanonicalPath(
        resolveVaultCacheDir(manifest.vaultId, {
          cacheRootOverride: this.options.cacheRootOverride,
        }),
      );
      assertCacheOutsideVault(resolvedVault, cacheDir);

      // Read-only SSOT scan + conflict check BEFORE any disk or index mutation.
      await SqliteIndexManager.readValidatedVaultSnapshot(resolvedVault);

      const previousCtx = this.activeContext;
      const sharesCacheWithPrevious =
        previousCtx !== null &&
        !previousCtx.closed &&
        normalizePathForComparison(previousCtx.cacheDir) === normalizePathForComparison(cacheDir);

      // [B2b / B3] When candidate shares the same cacheDir/vaultId as the active vault,
      // drain previous writes under previousCtx.mutex and finish ALL failable filesystem/SSOT
      // preparation BEFORE committing to shared index.sqlite. Once replaceAllFromSnapshot commits,
      // atomically publish the new context and best-effort close the previous index synchronously.
      if (sharesCacheWithPrevious) {
        return previousCtx.mutex.runExclusive(
          async () => {
            if (previousCtx.closed || this.activeContext !== previousCtx) {
              throw new BowerError(
                "VAULT_NOT_OPEN",
                "Previous vault closed before switch completed",
              );
            }
            if (credentialsDir) {
              assertCredentialsOutsideVault(resolvedVault, credentialsDir);
            }
            this.validateVaultLayoutPaths(resolvedVault);
            assertCacheOutsideVault(resolvedVault, cacheDir);

            const snapshot = await SqliteIndexManager.readValidatedVaultSnapshot(resolvedVault);

            await this.ensureVaultDirectories(resolvedVault);
            if (shouldWriteNewManifest) {
              await writeJsonAtomic(manifestPath, manifest, { rootDir: resolvedVault });
            }

            if (credentialsDir) {
              assertCredentialsOutsideVault(resolvedVault, credentialsDir);
            }
            this.validateVaultLayoutPaths(resolvedVault);
            assertCacheOutsideVault(resolvedVault, cacheDir);

            const candidateCasStore = new CasStore(resolvedVault);
            const candidateIndex = new SqliteIndexManager(resolvedVault, cacheDir, {
              busyTimeoutMs: this.options.busyTimeoutMs,
            });

            try {
              candidateIndex.open();
              candidateIndex.replaceAllFromSnapshot(snapshot);
            } catch (err) {
              candidateIndex.close();
              throw BowerError.isBowerError(err) ? err : BowerError.fromUnknown(err, "INDEX_ERROR");
            }

            const candidateCtx: VaultContext = {
              vaultDir: resolvedVault,
              cacheDir,
              manifest,
              casStore: candidateCasStore,
              indexManager: candidateIndex,
              mutex: new AsyncMutex(),
              closed: false,
            };
            previousCtx.closed = true;
            this.activeContext = candidateCtx;
            openOptions?.onCommit?.(resolvedVault);
            try {
              previousCtx.indexManager.close();
            } catch {
              // Best-effort close of superseded index handle after atomic publish.
            }
            return this.buildStatus(candidateCtx);
          },
          {
            onWait: () => {
              this.options.testHooks?.onPreviousLockWait?.({
                previousVaultDir: previousCtx.vaultDir,
                nextVaultDir: resolvedVault,
              });
            },
          },
        );
      }

      await this.ensureVaultDirectories(resolvedVault);

      if (shouldWriteNewManifest) {
        await writeJsonAtomic(manifestPath, manifest, { rootDir: resolvedVault });
      }

      this.validateVaultLayoutPaths(resolvedVault);
      assertCacheOutsideVault(resolvedVault, cacheDir);

      const casStore = new CasStore(resolvedVault);
      const indexManager = new SqliteIndexManager(resolvedVault, cacheDir, {
        busyTimeoutMs: this.options.busyTimeoutMs,
      });
      try {
        indexManager.open();
        await indexManager.reconcileFromVault();
      } catch (err) {
        indexManager.close();
        throw err;
      }

      const candidateCtx: VaultContext = {
        vaultDir: resolvedVault,
        cacheDir,
        manifest,
        casStore,
        indexManager,
        mutex: new AsyncMutex(),
        closed: false,
      };

      if (previousCtx && !previousCtx.closed) {
        await previousCtx.mutex.runExclusive(
          async () => {
            try {
              openOptions?.onCommit?.(candidateCtx.vaultDir);
            } catch (err) {
              candidateCtx.indexManager.close();
              throw err;
            }
            previousCtx.closed = true;
            this.activeContext = candidateCtx;
            try {
              previousCtx.indexManager.close();
            } catch {
              // Best-effort close of superseded index handle after atomic publish.
            }
          },
          {
            onWait: () => {
              this.options.testHooks?.onPreviousLockWait?.({
                previousVaultDir: previousCtx.vaultDir,
                nextVaultDir: resolvedVault,
              });
            },
          },
        );
      } else {
        try {
          openOptions?.onCommit?.(candidateCtx.vaultDir);
        } catch (err) {
          candidateCtx.indexManager.close();
          throw err;
        }
        this.activeContext = candidateCtx;
      }

      return this.buildStatus(candidateCtx);
    });
  }

  close(): void {
    const ctx = this.activeContext;
    if (!ctx) {
      return;
    }
    ctx.closed = true;
    this.activeContext = null;
    ctx.indexManager.close();
  }

  getStatus(): VaultStatus {
    const ctx = this.activeContext;
    return this.buildStatus(ctx);
  }

  getIndexJournalMode(): string | null {
    const ctx = this.activeContext;
    return ctx && !ctx.closed ? ctx.indexManager.getJournalMode() : null;
  }

  async rebuildIndex(): Promise<RebuildIndexResult> {
    return this.runWithContextLock(async (ctx) => {
      const start = performance.now();
      const { rebuiltAt, counts } = await ctx.indexManager.rebuildFromVault();
      const durationMs = Math.round((performance.now() - start) * 100) / 100;
      return {
        rebuiltAt,
        durationMs,
        counts,
      };
    });
  }

  async collectGarbage(): Promise<GarbageCollectionResult> {
    return this.runWithContextLock((ctx) =>
      ctx.casStore.collectGarbage({ cacheDir: ctx.cacheDir }),
    );
  }

  listInspirations(query?: ListInspirationsQuery): InspirationMeta[] {
    const ctx = this.requireActiveContext();
    return ctx.indexManager.listInspirations(query);
  }

  searchInspirations(input: SearchInspirationsInput): InspirationMeta[] {
    const ctx = this.requireActiveContext();
    return ctx.indexManager.searchInspirations(input);
  }

  private async getInspirationOnContext(
    ctx: VaultContext,
    id: string,
  ): Promise<InspirationMeta | null> {
    const safeId = assertSafeId(id, "inspirationId");
    const metaPath = assertSafeDirectChildEntry(
      ctx.vaultDir,
      ["inspirations", "meta"],
      `${safeId}.json`,
    );
    if (!fs.existsSync(metaPath)) {
      return null;
    }
    const raw = await readJsonFile(metaPath);
    return InspirationMetaSchema.parse(raw);
  }

  async getInspiration(id: string): Promise<InspirationMeta | null> {
    const ctx = this.requireActiveContext();
    return this.getInspirationOnContext(ctx, id);
  }

  async importImage(rawInput: ImportImageInput): Promise<ImportImageResult> {
    const input = ImportImageInputSchema.parse(rawInput);

    // [B2a] Synchronously capture and lock active VaultContext BEFORE any async file I/O.
    return this.runWithContextLock(async (ctx) => {
      let bytes: Uint8Array;
      let derivedName = input.fileName;
      if (input.filePath) {
        const resolvedFile = resolveCanonicalPath(input.filePath);
        await this.options.testHooks?.beforeImportFileRead?.(resolvedFile);
        if (ctx.closed || this.activeContext !== ctx) {
          throw new BowerError(
            "VAULT_NOT_OPEN",
            "Vault was closed or switched before file read completed",
          );
        }
        if (!fs.existsSync(resolvedFile)) {
          throw new BowerError("NOT_FOUND", `Source image file not found: ${resolvedFile}`);
        }
        bytes = await fsp.readFile(resolvedFile);
        if (!derivedName) {
          derivedName = path.basename(resolvedFile, path.extname(resolvedFile));
        }
      } else if (input.bytesBase64) {
        bytes = Buffer.from(input.bytesBase64, "base64");
      } else {
        throw new BowerError("VALIDATION_ERROR", "Either filePath or bytesBase64 is required");
      }

      const stored = await ctx.casStore.putBlob(bytes);
      const thumbResult = await inspectAndGenerateThumb({
        source: stored.absPath,
        sha256: stored.sha256,
        vaultDir: ctx.vaultDir,
        cacheDir: ctx.cacheDir,
        sourceRootDir: resolveSafeSubdir(ctx.vaultDir, ["inspirations", "blobs"], [ctx.cacheDir]),
      });

      const id = `insp_${crypto.randomBytes(8).toString("hex")}`;
      const now = new Date().toISOString();
      const fallbackTitle = derivedName?.trim() || `Inspiration ${stored.sha256.slice(0, 8)}`;

      const meta = InspirationMetaSchema.parse({
        id,
        blobSha256: stored.sha256,
        mimeType: stored.mimeType,
        ext: stored.ext,
        sizeBytes: stored.sizeBytes,
        width: thumbResult.width,
        height: thumbResult.height,
        title: input.title ?? fallbackTitle,
        notes: input.notes ?? "",
        sourcePageUrl: input.sourcePageUrl,
        sourceImageUrl: input.sourceImageUrl,
        captureSource: input.captureSource,
        boardSlugs: [...new Set(input.boardSlugs)],
        tags: [...new Set(input.tags)],
        paletteOklch: input.paletteOklch,
        isDemo: input.isDemo,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });

      await this.options.testHooks?.beforeImportMetaCommit?.({
        vaultDir: ctx.vaultDir,
        id,
        sha256: stored.sha256,
      });

      const metaPath = assertSafeDirectChildEntry(
        ctx.vaultDir,
        ["inspirations", "meta"],
        `${id}.json`,
      );
      await writeJsonAtomic(metaPath, meta, { rootDir: ctx.vaultDir });
      await ctx.indexManager.syncInspirationFile(meta, metaPath);

      return {
        inspiration: meta,
        deduplicated: stored.deduplicated,
        thumbGenerated: thumbResult.generated,
      };
    });
  }

  private async updateInspirationOnContext(
    ctx: VaultContext,
    rawInput: UpdateInspirationInput,
  ): Promise<InspirationMeta> {
    const input = UpdateInspirationInputSchema.parse(rawInput);
    const existing = await this.getInspirationOnContext(ctx, input.id);
    if (!existing) {
      throw new BowerError("INSPIRATION_NOT_FOUND", `Inspiration not found: ${input.id}`, {
        id: input.id,
      });
    }

    const next = InspirationMetaSchema.parse({
      ...existing,
      title: input.title ?? existing.title,
      notes: input.notes ?? existing.notes,
      boardSlugs: input.boardSlugs ? [...new Set(input.boardSlugs)] : existing.boardSlugs,
      tags: input.tags ? [...new Set(input.tags)] : existing.tags,
      paletteOklch: input.paletteOklch ?? existing.paletteOklch,
      status: input.status ?? existing.status,
      sourcePageUrl:
        input.sourcePageUrl === null ? undefined : (input.sourcePageUrl ?? existing.sourcePageUrl),
      sourceImageUrl:
        input.sourceImageUrl === null
          ? undefined
          : (input.sourceImageUrl ?? existing.sourceImageUrl),
      updatedAt: new Date().toISOString(),
    });

    const metaPath = assertSafeDirectChildEntry(
      ctx.vaultDir,
      ["inspirations", "meta"],
      `${next.id}.json`,
    );
    await writeJsonAtomic(metaPath, next, { rootDir: ctx.vaultDir });
    await ctx.indexManager.syncInspirationFile(next, metaPath);
    return next;
  }

  async updateInspiration(rawInput: UpdateInspirationInput): Promise<InspirationMeta> {
    return this.runWithContextLock((ctx) => this.updateInspirationOnContext(ctx, rawInput));
  }

  async deleteInspiration(options: {
    id: string;
    collectGarbage?: boolean;
  }): Promise<{ deletedId: string; removedBlobCount: number }> {
    const safeId = assertSafeId(options.id, "inspirationId");
    return this.runWithContextLock(async (ctx) => {
      const metaPath = assertSafeDirectChildEntry(
        ctx.vaultDir,
        ["inspirations", "meta"],
        `${safeId}.json`,
      );
      const removed = await removeFileIfExists(metaPath);
      if (!removed) {
        throw new BowerError("INSPIRATION_NOT_FOUND", `Inspiration not found: ${safeId}`, {
          id: safeId,
        });
      }

      ctx.indexManager.removeInspiration(safeId);

      let removedBlobCount = 0;
      if (options.collectGarbage ?? true) {
        const gc = await ctx.casStore.collectGarbage({ cacheDir: ctx.cacheDir });
        removedBlobCount = gc.removedBlobCount;
      }

      return {
        deletedId: safeId,
        removedBlobCount,
      };
    });
  }

  listBoards(): BoardEntity[] {
    const ctx = this.requireActiveContext();
    return ctx.indexManager.listBoards();
  }

  private async getBoardOnContext(ctx: VaultContext, slug: string): Promise<BoardEntity | null> {
    const safeSlug = assertSafeSlug(slug, "boardSlug");
    const boardPath = assertSafeDirectChildEntry(ctx.vaultDir, "boards", `${safeSlug}.json`);
    if (!fs.existsSync(boardPath)) {
      return null;
    }
    return BoardEntitySchema.parse(await readJsonFile(boardPath));
  }

  async getBoard(slug: string): Promise<BoardEntity | null> {
    const ctx = this.requireActiveContext();
    return this.getBoardOnContext(ctx, slug);
  }

  async upsertBoard(rawInput: UpsertBoardInput): Promise<BoardEntity> {
    const input = UpsertBoardInputSchema.parse(rawInput);
    return this.runWithContextLock(async (ctx) => {
      const existing = await this.getBoardOnContext(ctx, input.slug);
      const now = new Date().toISOString();

      const board = BoardEntitySchema.parse({
        slug: input.slug,
        name: input.name,
        description: input.description ?? existing?.description,
        isDemo: input.isDemo ?? existing?.isDemo,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });

      const boardPath = assertSafeDirectChildEntry(ctx.vaultDir, "boards", `${board.slug}.json`);
      await writeJsonAtomic(boardPath, board, { rootDir: ctx.vaultDir });
      await ctx.indexManager.syncBoardFile(board, boardPath);
      return board;
    });
  }

  /**
   * Removes a board idempotently: validates SSOT has no conflict copies, patches formal
   * inspiration files (`boardSlugs` + `updatedAt` only), and deletes `boards/<slug>.json` last.
   */
  async deleteBoard(slug: string): Promise<{ deletedSlug: string }> {
    const safeSlug = assertSafeSlug(slug, "boardSlug");
    return this.runWithContextLock(async (ctx) => {
      const boardPath = assertSafeDirectChildEntry(ctx.vaultDir, "boards", `${safeSlug}.json`);
      if (!fs.existsSync(boardPath)) {
        throw new BowerError("BOARD_NOT_FOUND", `Board not found: ${safeSlug}`, {
          slug: safeSlug,
        });
      }

      await this.readAllBoardsFromSsot(ctx.vaultDir);
      const allInspirations = await this.readAllInspirationsFromSsot(ctx.vaultDir);
      let refIndex = 0;
      for (const insp of allInspirations) {
        if (!insp.boardSlugs.includes(safeSlug)) {
          continue;
        }
        await this.options.testHooks?.beforeBoardRefUpdate?.({
          slug: safeSlug,
          inspirationId: insp.id,
          index: refIndex,
        });

        const metaPath = assertSafeDirectChildEntry(
          ctx.vaultDir,
          ["inspirations", "meta"],
          `${insp.id}.json`,
        );
        const formal = InspirationMetaSchema.parse(await readJsonFile(metaPath));
        if (formal.id !== insp.id) {
          throw new BowerError(
            "VAULT_CONFLICT_DETECTED",
            `Formal metadata mismatch for ${insp.id}`,
            { expectedId: insp.id, actualId: formal.id },
          );
        }
        const next = InspirationMetaSchema.parse({
          ...formal,
          boardSlugs: formal.boardSlugs.filter((item) => item !== safeSlug),
          updatedAt: new Date().toISOString(),
        });
        await writeJsonAtomic(metaPath, next, { rootDir: ctx.vaultDir });

        await this.options.testHooks?.beforeBoardIndexSync?.({
          slug: safeSlug,
          inspirationId: insp.id,
          index: refIndex,
        });
        await ctx.indexManager.syncInspirationFile(next, metaPath);
        refIndex += 1;
      }

      // Recover any index entry left stale if a prior attempt wrote SSOT JSON before failing index sync.
      if (
        ctx.indexManager.listInspirations({
          boardSlug: safeSlug,
          includeDemo: true,
          limit: 1,
        }).length > 0
      ) {
        await ctx.indexManager.rebuildFromVault();
      }

      await removeFileIfExists(boardPath);
      ctx.indexManager.removeBoard(safeSlug);

      return { deletedSlug: safeSlug };
    });
  }

  listTastes(): TasteManifest[] {
    const ctx = this.requireActiveContext();
    return ctx.indexManager.listTastes();
  }

  private async getTasteOnContext(ctx: VaultContext, slug: string): Promise<TasteDetail | null> {
    const safeSlug = assertSafeSlug(slug, "tasteSlug");
    const tasteDir = assertSafeDirectChildEntry(ctx.vaultDir, "tastes", safeSlug);
    const manifestPath = assertNoSymlinkAlongSegments(tasteDir, ["manifest.json"]);
    if (!fs.existsSync(manifestPath)) {
      return null;
    }

    const tokensPath = assertNoSymlinkAlongSegments(tasteDir, ["tokens.json"]);
    const designMdPath = assertNoSymlinkAlongSegments(tasteDir, ["DESIGN.md"]);
    const manifest = TasteManifestSchema.parse(await readJsonFile(manifestPath));
    const tokens = DesignTokensDtcgSchema.parse(await readJsonFile(tokensPath));
    const designMd = fs.existsSync(designMdPath)
      ? await fsp.readFile(designMdPath, "utf8")
      : renderTasteDesignMd(manifest, tokens);

    return { manifest, tokens, designMd };
  }

  async getTaste(slug: string): Promise<TasteDetail | null> {
    const ctx = this.requireActiveContext();
    return this.getTasteOnContext(ctx, slug);
  }

  async upsertTaste(rawInput: UpsertTasteInput): Promise<TasteDetail> {
    const input = UpsertTasteInputSchema.parse(rawInput);
    return this.runWithContextLock(async (ctx) => {
      const existing = await this.getTasteOnContext(ctx, input.slug);
      const now = new Date().toISOString();
      const tasteDir = assertSafeDirectChildEntry(ctx.vaultDir, "tastes", input.slug);

      if (existing) {
        const snapshotPath = assertNoSymlinkAlongSegments(tasteDir, [
          "history",
          `${formatHistoryTimestamp(now)}.json`,
        ]);
        await writeJsonAtomic(snapshotPath, existing.tokens, { rootDir: ctx.vaultDir });
      }

      const manifest = TasteManifestSchema.parse({
        slug: input.slug,
        name: input.name,
        summary: input.summary,
        sourceInspirationIds: [...new Set(input.sourceInspirationIds)],
        tags: [...new Set(input.tags)],
        version: existing ? existing.manifest.version + 1 : 1,
        createdAt: existing?.manifest.createdAt ?? now,
        updatedAt: now,
      });
      const tokens = DesignTokensDtcgSchema.parse(input.tokens);
      const designMd = renderTasteDesignMd(manifest, tokens, existing?.designMd, input.customNotes);

      const manifestPath = assertNoSymlinkAlongSegments(tasteDir, ["manifest.json"]);
      const tokensPath = assertNoSymlinkAlongSegments(tasteDir, ["tokens.json"]);
      const designMdPath = assertNoSymlinkAlongSegments(tasteDir, ["DESIGN.md"]);

      await writeJsonAtomic(manifestPath, manifest, { rootDir: ctx.vaultDir });
      await writeJsonAtomic(tokensPath, tokens, { rootDir: ctx.vaultDir });
      await writeFileAtomic(designMdPath, designMd, { rootDir: ctx.vaultDir });
      await ctx.indexManager.syncTasteFile(manifest, manifestPath);

      return { manifest, tokens, designMd };
    });
  }

  async deleteTaste(slug: string): Promise<{ deletedSlug: string }> {
    const safeSlug = assertSafeSlug(slug, "tasteSlug");
    return this.runWithContextLock(async (ctx) => {
      const tasteDir = assertSafeDirectChildEntry(ctx.vaultDir, "tastes", safeSlug);
      if (!fs.existsSync(tasteDir)) {
        throw new BowerError("TASTE_NOT_FOUND", `Taste not found: ${safeSlug}`, {
          slug: safeSlug,
        });
      }
      assertNotSymlinkDirectory(tasteDir);
      await fsp.rm(tasteDir, { recursive: true, force: false });
      ctx.indexManager.removeTaste(safeSlug);
      return { deletedSlug: safeSlug };
    });
  }

  listComponents(): ComponentMeta[] {
    const ctx = this.requireActiveContext();
    return ctx.indexManager.listComponents();
  }

  private async getComponentOnContext(
    ctx: VaultContext,
    slug: string,
  ): Promise<ComponentDetail | null> {
    const safeSlug = assertSafeSlug(slug, "componentSlug");
    const componentDir = assertSafeDirectChildEntry(ctx.vaultDir, "components", safeSlug);
    const metaPath = assertNoSymlinkAlongSegments(componentDir, ["meta.json"]);
    if (!fs.existsSync(metaPath)) {
      return null;
    }

    const codePath = assertNoSymlinkAlongSegments(componentDir, ["Component.tsx"]);
    const meta = ComponentMetaSchema.parse(await readJsonFile(metaPath));
    const code = fs.existsSync(codePath) ? await fsp.readFile(codePath, "utf8") : "";
    return { meta, code };
  }

  async getComponent(slug: string): Promise<ComponentDetail | null> {
    const ctx = this.requireActiveContext();
    return this.getComponentOnContext(ctx, slug);
  }

  async upsertComponent(rawInput: UpsertComponentInput): Promise<ComponentDetail> {
    const input = UpsertComponentInputSchema.parse(rawInput);
    return this.runWithContextLock(async (ctx) => {
      const existing = await this.getComponentOnContext(ctx, input.slug);
      const now = new Date().toISOString();

      const meta = ComponentMetaSchema.parse({
        slug: input.slug,
        name: input.name,
        category: input.category,
        framework: "react-tailwind",
        tasteSlug: input.tasteSlug,
        sourceInspirationIds: [...new Set(input.sourceInspirationIds)],
        isStarterTemplate: input.isStarterTemplate ?? existing?.meta.isStarterTemplate,
        status: input.status,
        version: existing ? existing.meta.version + 1 : 1,
        createdAt: existing?.meta.createdAt ?? now,
        updatedAt: now,
      });

      const componentDir = assertSafeDirectChildEntry(ctx.vaultDir, "components", meta.slug);
      const metaPath = assertNoSymlinkAlongSegments(componentDir, ["meta.json"]);
      const codePath = assertNoSymlinkAlongSegments(componentDir, ["Component.tsx"]);
      const normalizedCode = ensureEndsWithNewline(input.code);

      await writeJsonAtomic(metaPath, meta, { rootDir: ctx.vaultDir });
      await writeFileAtomic(codePath, normalizedCode, { rootDir: ctx.vaultDir });
      await ctx.indexManager.syncComponentFile(meta, metaPath);

      return { meta, code: normalizedCode };
    });
  }

  async deleteComponent(slug: string): Promise<{ deletedSlug: string }> {
    const safeSlug = assertSafeSlug(slug, "componentSlug");
    return this.runWithContextLock(async (ctx) => {
      const componentDir = assertSafeDirectChildEntry(ctx.vaultDir, "components", safeSlug);
      if (!fs.existsSync(componentDir)) {
        throw new BowerError("COMPONENT_NOT_FOUND", `Component not found: ${safeSlug}`, {
          slug: safeSlug,
        });
      }
      assertNotSymlinkDirectory(componentDir);
      await fsp.rm(componentDir, { recursive: true, force: false });
      ctx.indexManager.removeComponent(safeSlug);
      return { deletedSlug: safeSlug };
    });
  }

  /**
   * Removes demo boards and demo inspirations idempotently: validates SSOT without conflict copies,
   * scrubs references and deletes demo inspirations before deleting `isDemo` board files.
   */
  async clearDemoBoard(): Promise<ClearDemoBoardResult> {
    return this.runWithContextLock(async (ctx) => {
      const demoBoards = (await this.readAllBoardsFromSsot(ctx.vaultDir)).filter(
        (board) => board.isDemo === true,
      );
      const demoBoardSlugSet = new Set(demoBoards.map((board) => board.slug));
      const allInspirations = await this.readAllInspirationsFromSsot(ctx.vaultDir);

      // 1. Scrub demo board slugs from non-demo inspirations first, patching formal files only.
      let refUpdateIndex = 0;
      for (const insp of allInspirations) {
        if (
          insp.isDemo !== true &&
          demoBoardSlugSet.size > 0 &&
          insp.boardSlugs.some((slug) => demoBoardSlugSet.has(slug))
        ) {
          await this.options.testHooks?.beforeDemoRefUpdate?.({
            inspirationId: insp.id,
            index: refUpdateIndex,
          });
          const metaPath = assertSafeDirectChildEntry(
            ctx.vaultDir,
            ["inspirations", "meta"],
            `${insp.id}.json`,
          );
          const formal = InspirationMetaSchema.parse(await readJsonFile(metaPath));
          if (formal.id !== insp.id) {
            throw new BowerError(
              "VAULT_CONFLICT_DETECTED",
              `Formal metadata mismatch for ${insp.id}`,
              { expectedId: insp.id, actualId: formal.id },
            );
          }
          const next = InspirationMetaSchema.parse({
            ...formal,
            boardSlugs: formal.boardSlugs.filter((slug) => !demoBoardSlugSet.has(slug)),
            updatedAt: new Date().toISOString(),
          });
          await writeJsonAtomic(metaPath, next, { rootDir: ctx.vaultDir });
          await ctx.indexManager.syncInspirationFile(next, metaPath);
          refUpdateIndex += 1;
        }
      }

      // 2. Delete all demo inspirations before touching the retryable demo board markers.
      const removedInspirationIds: string[] = [];
      let demoDeleteIndex = 0;
      for (const insp of allInspirations) {
        if (insp.isDemo === true) {
          await this.options.testHooks?.beforeDemoInspirationDelete?.({
            inspirationId: insp.id,
            index: demoDeleteIndex,
          });
          const metaPath = assertSafeDirectChildEntry(
            ctx.vaultDir,
            ["inspirations", "meta"],
            `${insp.id}.json`,
          );
          await removeFileIfExists(metaPath);
          ctx.indexManager.removeInspiration(insp.id);
          removedInspirationIds.push(insp.id);
          demoDeleteIndex += 1;
        }
      }

      // 3. Collect unreferenced blobs and thumbnails.
      const gc = await ctx.casStore.collectGarbage({ cacheDir: ctx.cacheDir });

      // 4. Reconcile if any deleted demo inspiration or stale demo board ref remained in index.
      const expectedCount = allInspirations.length - removedInspirationIds.length;
      let needsRebuild = ctx.indexManager.getCounts().inspirations !== expectedCount;
      if (!needsRebuild) {
        for (const slug of demoBoardSlugSet) {
          if (
            ctx.indexManager.listInspirations({
              boardSlug: slug,
              includeDemo: true,
              limit: 1,
            }).length > 0
          ) {
            needsRebuild = true;
            break;
          }
        }
      }
      if (needsRebuild) {
        await ctx.indexManager.rebuildFromVault();
      }

      // 5. Finally remove demo board files and index rows.
      const removedBoardSlugs: string[] = [];
      for (const board of demoBoards) {
        const boardPath = assertSafeDirectChildEntry(ctx.vaultDir, "boards", `${board.slug}.json`);
        await removeFileIfExists(boardPath);
        ctx.indexManager.removeBoard(board.slug);
        removedBoardSlugs.push(board.slug);
      }

      return {
        removedBoardSlugs,
        removedInspirationIds,
        removedBlobCount: gc.removedBlobCount,
      };
    });
  }

  resolveBlobFile(sha256: string): { absPath: string; mimeType: ImageMimeType; ext: ImageExt } {
    const ctx = this.requireActiveContext();
    const safeSha = assertSha256Hex(sha256, "blobSha256");
    const found = ctx.casStore.findBlobBySha256(safeSha);
    if (!found) {
      throw new BowerError("BLOB_NOT_FOUND", `Blob not found: ${safeSha}`, { sha256: safeSha });
    }
    return {
      absPath: found.absPath,
      mimeType: mimeTypeFromExt(found.ext),
      ext: found.ext,
    };
  }

  async resolveOrGenerateThumbFile(sha256: string): Promise<string> {
    const ctx = this.requireActiveContext();
    const safeSha = assertSha256Hex(sha256, "thumbSha256");
    const found = ctx.casStore.findBlobBySha256(safeSha);
    if (!found) {
      throw new BowerError("BLOB_NOT_FOUND", `Blob not found for thumb: ${safeSha}`, {
        sha256: safeSha,
      });
    }
    return ensureThumbForBlob({
      vaultDir: ctx.vaultDir,
      cacheDir: ctx.cacheDir,
      blobAbsPath: found.absPath,
      sha256: safeSha,
    });
  }
}
