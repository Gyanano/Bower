import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  type ApplyInspirationAiAnalysisInput,
  ApplyInspirationAiAnalysisInputSchema,
  type ApplyTasteAiProposalInput,
  ApplyTasteAiProposalInputSchema,
  assertSafeId,
  assertSafeSlug,
  assertSha256Hex,
  type BatchUpdateInspirationDimensionsInput,
  BatchUpdateInspirationDimensionsInputSchema,
  type BatchUpdateInspirationDimensionsResult,
  BOWER_DEEP_LINK_SCHEME,
  type BoardEntity,
  BoardEntitySchema,
  type BowerDeepLink,
  BowerDeepLinkActionSchema,
  BowerDeepLinkSchema,
  BowerError,
  type ClearDemoBoardInput,
  ClearDemoBoardInputSchema,
  type ClearDemoBoardResult,
  type ClipReceipt,
  ClipReceiptSchema,
  type ColorFilteredInspirationItem,
  type ComponentDetail,
  type ComponentMeta,
  ComponentMetaSchema,
  DESIGN_MD_DERIVED_END,
  DESIGN_MD_DERIVED_START,
  type DesignTokensDtcg,
  DesignTokensDtcgSchema,
  type DimensionTag,
  deriveTasteTokens,
  type FilterInspirationsByColorInput,
  type ImageExt,
  type ImageMimeType,
  type ImportImageInput,
  ImportImageInputSchema,
  type ImportImageResult,
  type InspirationMeta,
  InspirationMetaSchema,
  type ListInspirationsQuery,
  type RebuildIndexResult,
  type RestoreDemoBoardInput,
  RestoreDemoBoardInputSchema,
  type RestoreDemoBoardResult,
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
  updatePersonalRulesInDesignMd,
  type VaultEvent,
  type VaultManifest,
  VaultManifestSchema,
  type VaultSessionRef,
  type VaultStatus,
} from "@bower/shared";
import { AsyncMutex } from "./async-mutex.js";
import { readJsonFile, removeFileIfExists, writeFileAtomic, writeJsonAtomic } from "./atomic-fs.js";
import {
  assertCacheOutsideVault,
  assertCredentialsOutsideVault,
  resolveBowerCacheRoot,
  resolveVaultCacheDir,
} from "./cache-paths.js";
import {
  CasStore,
  computeSha256,
  detectImageFormat,
  type GarbageCollectionResult,
  MAX_IMAGE_BYTES,
  mimeTypeFromExt,
} from "./cas-store.js";
import {
  assertCanonicalPathInside,
  assertDirectoriesDisjoint,
  assertNoSymlinkAlongSegments,
  assertOptionalRealDirectory,
  assertOptionalRegularFile,
  assertSafeDirectChildEntry,
  normalizePathForComparison,
  resolveCanonicalPath,
  resolveSafeSubdir,
} from "./path-boundary.js";
import { SqliteIndexManager } from "./sqlite-index.js";
import {
  buildDemoComponentMeta,
  DEFAULT_PERSONAL_TASTE_NAME,
  DEFAULT_PERSONAL_TASTE_SLUG,
  generateDefaultStarterDemoImages,
  getStarterDemoBoardSeed,
  getStarterDemoComponentSeeds,
  getStarterDemoTasteSeed,
  STARTER_DEMO_BOARD_SLUG,
  STARTER_DEMO_COMPONENT_SLUGS,
  STARTER_DEMO_INSPIRATION_IDS,
  STARTER_DEMO_INSPIRATION_SPECS,
  STARTER_DEMO_TASTE_SLUG,
  type StarterDemoImagesMap,
} from "./starter-demo.js";
import { ensureThumbForBlob, inspectAndGenerateThumb } from "./thumbnails.js";

export interface VaultManagerTestHooks {
  beforeImportFileRead?: (filePath: string) => Promise<void> | void;
  beforeImportMetaCommit?: (info: {
    vaultDir: string;
    id: string;
    sha256: string;
  }) => Promise<void> | void;
  beforeClipReceiptWrite?: (info: {
    vaultDir: string;
    clientClipId: string;
    inspirationId: string;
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
  forbiddenDirs?: readonly string[];
  validateVaultDir?: (canonicalVaultDir: string) => void;
  onBeforeCommit?: (vaultDir: string) => (() => void) | undefined;
  onCommit?: (vaultDir: string) => void;
  seedStarterDemo?: boolean;
  demoImages?: StarterDemoImagesMap;
}

export interface VaultManagerOptions {
  cacheRootOverride?: string;
  credentialsDir?: string;
  forbiddenDirs?: readonly string[];
  validateVaultDir?: (canonicalVaultDir: string) => void;
  busyTimeoutMs?: number;
  testHooks?: VaultManagerTestHooks;
}

export interface ImportExtensionClipInput {
  expectedSession?: VaultSessionRef;
  clientClipId: string;
  bytes: Uint8Array;
  expectedSha256?: string;
  fileName?: string;
  title?: string;
  notes?: string;
  sourcePageUrl?: string;
  sourceImageUrl?: string;
  boardSlugs?: string[];
  tags?: string[];
  dimensions?: DimensionTag[];
  assertBeforeCommit?: () => void;
}

export interface ImportExtensionClipResult {
  inspiration: InspirationMeta | null;
  inspirationId: string;
  receipt: ClipReceipt;
  idempotentHit: boolean;
  alreadyExists: boolean;
  outcome: ClipReceipt["outcome"];
  contentSha256: string;
  targetVaultInstanceKey: string;
  deduplicated: boolean;
  thumbGenerated: boolean;
  createdPersonalTaste?: TasteDetail;
}

interface VaultContext {
  readonly vaultDir: string;
  readonly cacheDir: string;
  manifest: VaultManifest;
  readonly vaultInstanceKey: string;
  readonly vaultEpoch: number;
  demoOpGen: number;
  needsReconcile: boolean;
  readonly casStore: CasStore;
  readonly indexManager: SqliteIndexManager;
  readonly mutex: AsyncMutex;
  closed: boolean;
}

export function computeVaultInstanceKey(vaultId: string, canonicalVaultDir: string): string {
  return crypto
    .createHash("sha256")
    .update(`${vaultId}\0${canonicalVaultDir}`, "utf8")
    .digest("hex");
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

function sanitizeDerivedText(raw: string): string {
  return raw
    .replaceAll(DESIGN_MD_DERIVED_START, "")
    .replaceAll(DESIGN_MD_DERIVED_END, "")
    .replaceAll("<!-- bower:derived:start", "")
    .replaceAll("<!-- bower:derived:end", "")
    .replace(/[\r\n]+/g, " ")
    .trim();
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
    const cleanKey = sanitizeDerivedText(key);
    const cleanVal = sanitizeDerivedText(String(leaf.$value));
    const cleanDesc = leaf.$description ? sanitizeDerivedText(leaf.$description) : "";
    const desc = cleanDesc ? ` — ${cleanDesc}` : "";
    lines.push(`- \`${cleanKey}\`: \`${cleanVal}\`${desc}`);
  }
  lines.push("");
  return lines;
}

/**
 * [S3] Generates `DESIGN.md` with a one-way derived upper block and byte-exact preservation
 * of the user-owned lower section after `DESIGN_MD_DERIVED_END` (CRLF, trailing spaces,
 * and trailing blank lines are never stripped or re-normalized).
 */
export function renderTasteDesignMd(
  manifest: TasteManifest,
  tokens: DesignTokensDtcg,
  existingDesignMd?: string,
  customNotesOverride?: string,
): string {
  const safeName = sanitizeDerivedText(manifest.name) || manifest.slug;
  const safeSummary = sanitizeDerivedText(manifest.summary);
  const derivedLines: string[] = [
    DESIGN_MD_DERIVED_START,
    `# ${safeName}`,
    "",
    safeSummary ? `${safeSummary}\n` : "",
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

  const upper = derivedLines.join("\n").trimEnd();

  if (customNotesOverride !== undefined) {
    if (customNotesOverride.length === 0) {
      return `${upper}\n`;
    }
    const strippedLeading = customNotesOverride.replace(/^(?:\r?\n)+/, "");
    return strippedLeading.length > 0 ? `${upper}\n\n${strippedLeading}` : `${upper}\n`;
  }

  if (existingDesignMd !== undefined) {
    const endIdx = existingDesignMd.indexOf(DESIGN_MD_DERIVED_END);
    if (endIdx !== -1) {
      const verbatimAfterMarker = existingDesignMd.slice(endIdx + DESIGN_MD_DERIVED_END.length);
      return `${upper}${verbatimAfterMarker}`;
    }
    if (existingDesignMd.length > 0) {
      const strippedLeading = existingDesignMd.replace(/^(?:\r?\n)+/, "");
      return `${upper}\n\n${strippedLeading}`;
    }
  }

  return `${upper}\n`;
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
  private readonly vaultEventListeners = new Set<(event: VaultEvent) => void>();
  private activeContext: VaultContext | null = null;
  private vaultEpochCounter = 0;
  private closingCount = 0;
  private forbiddenDirs: string[];

  constructor(options?: VaultManagerOptions) {
    this.options = options ?? {};
    this.forbiddenDirs = (this.options.forbiddenDirs ?? []).map((dir) => resolveCanonicalPath(dir));
  }

  setForbiddenDirs(dirs: readonly string[]): void {
    this.forbiddenDirs = dirs.map((dir) => resolveCanonicalPath(dir));
  }

  private validateCandidateVaultBoundaries(
    rawVaultDir: string,
    resolvedVault: string,
    options?: {
      credentialsDir?: string;
      forbiddenDirs?: readonly string[];
      validateVaultDir?: (canonicalVaultDir: string) => void;
      cacheDir?: string;
    },
  ): void {
    const appCacheRoot = resolveBowerCacheRoot({
      cacheRootOverride: this.options.cacheRootOverride,
    });
    assertCacheOutsideVault(rawVaultDir, appCacheRoot);
    if (this.activeContext && !this.activeContext.closed) {
      assertCacheOutsideVault(rawVaultDir, this.activeContext.cacheDir);
    }
    const credentialsDir = options?.credentialsDir ?? this.options.credentialsDir;
    if (credentialsDir) {
      assertCredentialsOutsideVault(rawVaultDir, credentialsDir);
    }
    for (const dir of this.forbiddenDirs) {
      assertDirectoriesDisjoint(rawVaultDir, dir, "Protected application directory");
    }
    for (const dir of options?.forbiddenDirs ?? []) {
      assertDirectoriesDisjoint(rawVaultDir, dir, "Protected application directory");
    }
    this.options.validateVaultDir?.(resolvedVault);
    options?.validateVaultDir?.(resolvedVault);
    if (options?.cacheDir) {
      assertCacheOutsideVault(rawVaultDir, options.cacheDir);
    }
  }

  onVaultEvent(listener: (event: VaultEvent) => void): () => void {
    this.vaultEventListeners.add(listener);
    return () => {
      this.vaultEventListeners.delete(listener);
    };
  }

  private notifyVaultEventListeners(event: VaultEvent): void {
    for (const listener of this.vaultEventListeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber exceptions from authoritative storage commits.
      }
    }
  }

  private emitVaultEvent(ctx: VaultContext, event: VaultEvent): void {
    if (ctx.closed || this.activeContext !== ctx) {
      return;
    }
    this.notifyVaultEventListeners(event);
  }

  private createEventBase(ctx: VaultContext): {
    vaultInstanceKey: string;
    vaultEpoch: number;
    ts: string;
  } {
    return {
      vaultInstanceKey: ctx.vaultInstanceKey,
      vaultEpoch: ctx.vaultEpoch,
      ts: new Date().toISOString(),
    };
  }

  private requireActiveContext(): VaultContext {
    const ctx = this.activeContext;
    if (!ctx || ctx.closed) {
      throw new BowerError("VAULT_NOT_OPEN", "No Vault is currently open");
    }
    return ctx;
  }

  private assertSessionMatches(ctx: VaultContext, session: VaultSessionRef): void {
    if (
      session.vaultInstanceKey !== ctx.vaultInstanceKey ||
      session.vaultEpoch !== ctx.vaultEpoch
    ) {
      throw new BowerError(
        "VAULT_TARGET_MISMATCH",
        "Operation session does not match the active Vault session",
        {
          expectedVaultInstanceKey: ctx.vaultInstanceKey,
          expectedVaultEpoch: ctx.vaultEpoch,
          actualVaultInstanceKey: session.vaultInstanceKey,
          actualVaultEpoch: session.vaultEpoch,
        },
      );
    }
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

  /**
   * [B4] Runs a mutating operation under the context mutex and reconciles any dirty pre-write
   * state (`ctx.needsReconcile`) BEFORE executing the mutation.
   */
  private async runWriteWithContextLock<T>(
    work: (ctx: VaultContext) => Promise<T> | T,
  ): Promise<T> {
    return this.runWithContextLock(async (ctx) => {
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
      }
      return work(ctx);
    });
  }

  private async readAllClipReceiptsFromSsot(vaultDir: string): Promise<ClipReceipt[]> {
    const receiptsDir = resolveSafeSubdir(vaultDir, ["inspirations", "clip-receipts"]);
    if (!fs.existsSync(receiptsDir)) {
      return [];
    }
    const entries = await fsp.readdir(receiptsDir, { withFileTypes: true });
    const receipts: ClipReceipt[] = [];
    const seenIds = new Set<string>();
    for (const entry of entries) {
      if (!entry.name.endsWith(".json")) {
        continue;
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) {
        continue;
      }
      const absPath = assertSafeDirectChildEntry(
        vaultDir,
        ["inspirations", "clip-receipts"],
        entry.name,
      );
      const parsed = ClipReceiptSchema.parse(await readJsonFile(absPath));
      const expectedId = entry.name.slice(0, -".json".length);
      if (parsed.clientClipId !== expectedId) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Clip receipt filename mismatch: ${entry.name} has clientClipId "${parsed.clientClipId}"`,
          { file: entry.name, expectedId, actualId: parsed.clientClipId },
        );
      }
      const dedupKey =
        process.platform === "win32" ? parsed.clientClipId.toLowerCase() : parsed.clientClipId;
      if (seenIds.has(dedupKey)) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Duplicate clientClipId receipt detected: "${parsed.clientClipId}"`,
          { file: entry.name, clientClipId: parsed.clientClipId },
        );
      }
      seenIds.add(dedupKey);
      receipts.push(parsed);
    }
    return receipts;
  }

  private async writeClipReceiptOnDir(
    vaultDir: string,
    receipt: ClipReceipt,
    options?: { onBeforeAtomicWrite?: () => void; beforeRenameAttempt?: () => void },
  ): Promise<string> {
    const receiptPath = assertSafeDirectChildEntry(
      vaultDir,
      ["inspirations", "clip-receipts"],
      `${receipt.clientClipId}.json`,
    );
    await this.options.testHooks?.beforeClipReceiptWrite?.({
      vaultDir,
      clientClipId: receipt.clientClipId,
      inspirationId: receipt.inspirationId,
      sha256: receipt.contentSha256,
    });
    options?.onBeforeAtomicWrite?.();
    await writeJsonAtomic(receiptPath, receipt, {
      rootDir: vaultDir,
      beforeRenameAttempt: options?.beforeRenameAttempt,
    });
    return receiptPath;
  }

  private async writeClipReceiptOnContext(
    ctx: VaultContext,
    receipt: ClipReceipt,
    options?: { onBeforeAtomicWrite?: () => void; beforeRenameAttempt?: () => void },
  ): Promise<string> {
    const receiptPath = await this.writeClipReceiptOnDir(ctx.vaultDir, receipt, options);
    await ctx.indexManager.syncClipReceiptFile(receipt, receiptPath);
    return receiptPath;
  }

  private async inspectClipReceiptConsistency(vaultDir: string): Promise<ClipReceipt[]> {
    this.validateVaultLayoutPaths(vaultDir);
    const allInspirations = await this.readAllInspirationsFromSsot(vaultDir);
    const seenClipIds = new Map<string, InspirationMeta>();
    for (const meta of allInspirations) {
      if (!meta.clientClipId) {
        continue;
      }
      const existingClaim = seenClipIds.get(meta.clientClipId);
      if (existingClaim && existingClaim.id !== meta.id) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Multiple inspirations claim clientClipId "${meta.clientClipId}": "${existingClaim.id}" and "${meta.id}"`,
          {
            clientClipId: meta.clientClipId,
            existingId: existingClaim.id,
            conflictingId: meta.id,
          },
        );
      }
      seenClipIds.set(meta.clientClipId, meta);
    }

    const existingReceipts = await this.readAllClipReceiptsFromSsot(vaultDir);
    const receiptByClipId = new Map(existingReceipts.map((r) => [r.clientClipId, r]));
    const missingReceipts: ClipReceipt[] = [];

    for (const [clientClipId, meta] of seenClipIds.entries()) {
      const existingReceipt = receiptByClipId.get(clientClipId);
      if (existingReceipt) {
        if (
          existingReceipt.contentSha256 !== meta.blobSha256 ||
          existingReceipt.inspirationId !== meta.id
        ) {
          throw new BowerError(
            "VAULT_CONFLICT_DETECTED",
            `Clip receipt "${clientClipId}" conflicts with inspiration "${meta.id}"`,
            {
              clientClipId,
              receiptInspirationId: existingReceipt.inspirationId,
              metaInspirationId: meta.id,
              receiptSha256: existingReceipt.contentSha256,
              metaSha256: meta.blobSha256,
            },
          );
        }
        continue;
      }

      missingReceipts.push(
        ClipReceiptSchema.parse({
          schemaVersion: 1,
          clientClipId,
          contentSha256: meta.blobSha256,
          outcome: "created",
          inspirationId: meta.id,
          createdAt: meta.createdAt,
        }),
      );
    }

    return missingReceipts;
  }

  private async tryRepairMissingClipReceiptsOnDisk(
    vaultDir: string,
    missingReceipts: readonly ClipReceipt[],
  ): Promise<boolean> {
    if (missingReceipts.length === 0) {
      return false;
    }
    for (const receipt of missingReceipts) {
      try {
        await this.writeClipReceiptOnDir(vaultDir, receipt);
      } catch (err) {
        if (BowerError.isBowerError(err) && err.code === "VAULT_CONFLICT_DETECTED") {
          throw err;
        }
        return true;
      }
    }
    return false;
  }

  /**
   * [B4] Reconciles authoritative Vault state after an interrupted multi-step write:
   * - Detects conflicting `clientClipId` claims without overwriting originals
   * - Backfills missing `clip-receipts/<clientClipId>.json` from SSOT `meta`
   * - Rebuilds SQLite index from SSOT
   * Emits a single `vault:reconciled` event on success; leaves `needsReconcile = true`
   * and throws `VAULT_RECOVERY_REQUIRED` (or `VAULT_CONFLICT_DETECTED`) on failure.
   */
  private async reconcileAuthoritativeState(ctx: VaultContext): Promise<void> {
    let backfilledReceipts = 0;
    try {
      this.validateVaultLayoutPaths(ctx.vaultDir);
      const manifestPath = assertCanonicalPathInside(
        ctx.vaultDir,
        assertNoSymlinkAlongSegments(ctx.vaultDir, ["vault.json"]),
      );
      if (fs.existsSync(manifestPath)) {
        ctx.manifest = VaultManifestSchema.parse(await readJsonFile(manifestPath));
      }

      const missingReceipts = await this.inspectClipReceiptConsistency(ctx.vaultDir);
      for (const backfilled of missingReceipts) {
        await this.writeClipReceiptOnContext(ctx, backfilled);
        backfilledReceipts += 1;
      }

      const { counts } = await ctx.indexManager.rebuildFromVault();
      ctx.needsReconcile = false;
      this.emitVaultEvent(ctx, {
        type: "vault:reconciled",
        ...this.createEventBase(ctx),
        backfilledReceipts,
        counts,
      });
    } catch (err) {
      ctx.needsReconcile = true;
      if (BowerError.isBowerError(err) && err.code === "VAULT_CONFLICT_DETECTED") {
        throw err;
      }
      throw new BowerError(
        "VAULT_RECOVERY_REQUIRED",
        `Vault pre-write reconciliation failed: ${err instanceof Error ? err.message : String(err)}`,
        {
          causeCode: BowerError.isBowerError(err) ? err.code : "INTERNAL_ERROR",
          cause: err instanceof Error ? err.message : String(err),
        },
      );
    }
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
        vaultInstanceKey: "",
        vaultEpoch: 0,
        demoClearGeneration: 0,
      };
    }

    return this.buildCommittedStatus({
      ctx,
      counts: ctx.indexManager.getCounts(),
      lastReconciledAt: ctx.indexManager.getLastReconciledAt(),
    });
  }

  private buildCommittedStatus(params: {
    ctx: VaultContext;
    counts: VaultStatus["counts"];
    lastReconciledAt: string | null;
  }): VaultStatus {
    return {
      isOpen: true,
      vaultDir: params.ctx.vaultDir,
      cacheDir: params.ctx.cacheDir,
      indexDbPath: params.ctx.indexManager.dbPath,
      manifest: params.ctx.manifest,
      counts: params.counts,
      lastReconciledAt: params.lastReconciledAt,
      vaultInstanceKey: params.ctx.vaultInstanceKey,
      vaultEpoch: params.ctx.vaultEpoch,
      demoClearGeneration: params.ctx.demoOpGen,
    };
  }

  private validateVaultLayoutPaths(resolvedVault: string): void {
    assertOptionalRealDirectory(resolvedVault);
    assertOptionalRegularFile(resolvedVault, ["vault.json"]);
    const requiredDirs: ReadonlyArray<readonly string[]> = [
      ["inspirations"],
      ["inspirations", "blobs"],
      ["inspirations", "meta"],
      ["inspirations", "clip-receipts"],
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
      fsp.mkdir(path.join(resolvedVault, "inspirations", "clip-receipts"), { recursive: true }),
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

  private async readAllTastesFromSsot(vaultDir: string): Promise<TasteManifest[]> {
    const tastesDir = resolveSafeSubdir(vaultDir, ["tastes"]);
    if (!fs.existsSync(tastesDir)) {
      return [];
    }
    const entries = await fsp.readdir(tastesDir, { withFileTypes: true });
    const tastes: TasteManifest[] = [];
    const seenSlugs = new Set<string>();
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) {
        continue;
      }
      const tasteDir = assertSafeDirectChildEntry(vaultDir, "tastes", entry.name);
      const manifestPath = assertNoSymlinkAlongSegments(tasteDir, ["manifest.json"]);
      if (!fs.existsSync(manifestPath)) {
        continue;
      }
      const parsed = TasteManifestSchema.parse(await readJsonFile(manifestPath));
      if (parsed.slug !== entry.name) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Taste manifest directory mismatch: ${entry.name} has slug "${parsed.slug}"`,
          { dir: entry.name, expectedSlug: entry.name, actualSlug: parsed.slug },
        );
      }
      const dedupKey = process.platform === "win32" ? parsed.slug.toLowerCase() : parsed.slug;
      if (seenSlugs.has(dedupKey)) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Duplicate taste slug detected during scan: "${parsed.slug}"`,
          { dir: entry.name, slug: parsed.slug },
        );
      }
      seenSlugs.add(dedupKey);
      tastes.push(parsed);
    }
    return tastes;
  }

  private async readAllComponentsFromSsot(vaultDir: string): Promise<ComponentMeta[]> {
    const compRoot = resolveSafeSubdir(vaultDir, ["components"]);
    if (!fs.existsSync(compRoot)) {
      return [];
    }
    const entries = await fsp.readdir(compRoot, { withFileTypes: true });
    const components: ComponentMeta[] = [];
    const seenSlugs = new Set<string>();
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) {
        continue;
      }
      const compDir = assertSafeDirectChildEntry(vaultDir, "components", entry.name);
      const metaPath = assertNoSymlinkAlongSegments(compDir, ["meta.json"]);
      if (!fs.existsSync(metaPath)) {
        continue;
      }
      const parsed = ComponentMetaSchema.parse(await readJsonFile(metaPath));
      if (parsed.slug !== entry.name) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Component meta directory mismatch: ${entry.name} has slug "${parsed.slug}"`,
          { dir: entry.name, expectedSlug: entry.name, actualSlug: parsed.slug },
        );
      }
      const dedupKey = process.platform === "win32" ? parsed.slug.toLowerCase() : parsed.slug;
      if (seenSlugs.has(dedupKey)) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Duplicate component slug detected during scan: "${parsed.slug}"`,
          { dir: entry.name, slug: parsed.slug },
        );
      }
      seenSlugs.add(dedupKey);
      components.push(parsed);
    }
    return components;
  }

  private async writeStarterDemoAssetsOnContext(
    ctx: VaultContext,
    demoImages?: StarterDemoImagesMap,
  ): Promise<{
    restoredBoardSlugs: string[];
    restoredInspirationIds: string[];
    restoredTasteSlugs: string[];
    restoredComponentSlugs: string[];
  }> {
    const now = new Date().toISOString();
    const imageMap = await generateDefaultStarterDemoImages(demoImages);

    const board = getStarterDemoBoardSeed(now);
    const boardPath = assertSafeDirectChildEntry(ctx.vaultDir, "boards", `${board.slug}.json`);
    await writeJsonAtomic(boardPath, board, { rootDir: ctx.vaultDir });
    await ctx.indexManager.syncBoardFile(board, boardPath);

    const collectedPalette: string[] = [];
    const blobsRoot = resolveSafeSubdir(ctx.vaultDir, ["inspirations", "blobs"], [ctx.cacheDir]);
    const restoredInspirationIds: string[] = [];

    for (const spec of STARTER_DEMO_INSPIRATION_SPECS) {
      const bytes = imageMap[spec.id];
      const stored = await ctx.casStore.putBlob(bytes);
      const thumb = await inspectAndGenerateThumb({
        source: stored.absPath,
        sha256: stored.sha256,
        vaultDir: ctx.vaultDir,
        cacheDir: ctx.cacheDir,
        sourceRootDir: blobsRoot,
      });
      if (thumb.paletteOklch[0]) {
        collectedPalette.push(thumb.paletteOklch[0]);
      }

      const meta = InspirationMetaSchema.parse({
        id: spec.id,
        instanceUid: crypto.randomUUID(),
        blobSha256: stored.sha256,
        mimeType: stored.mimeType,
        ext: stored.ext,
        sizeBytes: stored.sizeBytes,
        width: thumb.width,
        height: thumb.height,
        title: spec.title,
        notes: spec.notes,
        captureSource: "demo",
        boardSlugs: [board.slug],
        tags: spec.tags,
        dimensions: spec.dimensions,
        paletteOklch: thumb.paletteOklch,
        isDemo: true,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });

      const metaPath = assertSafeDirectChildEntry(
        ctx.vaultDir,
        ["inspirations", "meta"],
        `${meta.id}.json`,
      );
      await writeJsonAtomic(metaPath, meta, { rootDir: ctx.vaultDir });
      await ctx.indexManager.syncInspirationFile(meta, metaPath);
      restoredInspirationIds.push(meta.id);
    }

    const tasteSeed = getStarterDemoTasteSeed(
      now,
      collectedPalette,
      renderTasteDesignMd,
      crypto.randomUUID(),
    );
    const tasteDir = assertSafeDirectChildEntry(ctx.vaultDir, "tastes", tasteSeed.manifest.slug);
    const manifestPath = assertNoSymlinkAlongSegments(tasteDir, ["manifest.json"]);
    const tokensPath = assertNoSymlinkAlongSegments(tasteDir, ["tokens.json"]);
    const designMdPath = assertNoSymlinkAlongSegments(tasteDir, ["DESIGN.md"]);
    await writeJsonAtomic(manifestPath, tasteSeed.manifest, { rootDir: ctx.vaultDir });
    await writeJsonAtomic(tokensPath, tasteSeed.tokens, { rootDir: ctx.vaultDir });
    await writeFileAtomic(designMdPath, tasteSeed.designMd, { rootDir: ctx.vaultDir });
    await ctx.indexManager.syncTasteFile(tasteSeed.manifest, manifestPath);

    const restoredComponentSlugs: string[] = [];
    for (const compSeed of getStarterDemoComponentSeeds()) {
      const compMeta = buildDemoComponentMeta(compSeed, now);
      const compDir = assertSafeDirectChildEntry(ctx.vaultDir, "components", compMeta.slug);
      const compMetaPath = assertNoSymlinkAlongSegments(compDir, ["meta.json"]);
      const compCodePath = assertNoSymlinkAlongSegments(compDir, ["Component.tsx"]);
      const code = ensureEndsWithNewline(compSeed.code);
      await writeJsonAtomic(compMetaPath, compMeta, { rootDir: ctx.vaultDir });
      await writeFileAtomic(compCodePath, code, { rootDir: ctx.vaultDir });
      await ctx.indexManager.syncComponentFile(compMeta, compMetaPath);
      restoredComponentSlugs.push(compMeta.slug);
    }

    return {
      restoredBoardSlugs: [board.slug],
      restoredInspirationIds,
      restoredTasteSlugs: [tasteSeed.manifest.slug],
      restoredComponentSlugs,
    };
  }

  private async persistVaultManifestOnContext(
    ctx: VaultContext,
    nextManifest: VaultManifest,
  ): Promise<VaultManifest> {
    const validated = VaultManifestSchema.parse(nextManifest);
    const manifestPath = assertCanonicalPathInside(
      ctx.vaultDir,
      assertNoSymlinkAlongSegments(ctx.vaultDir, ["vault.json"]),
    );
    await writeJsonAtomic(manifestPath, validated, { rootDir: ctx.vaultDir });
    ctx.manifest = validated;
    return validated;
  }

  private async collectOccupiedDemoSeedTargets(ctx: VaultContext): Promise<string[]> {
    const occupied: string[] = [];
    const existingBoard = await this.getBoardOnContext(ctx, STARTER_DEMO_BOARD_SLUG);
    if (existingBoard && existingBoard.isDemo !== true) {
      occupied.push(`board:${STARTER_DEMO_BOARD_SLUG}`);
    }
    const existingTaste = await this.getTasteOnContext(ctx, STARTER_DEMO_TASTE_SLUG);
    if (existingTaste && existingTaste.manifest.isDemo !== true) {
      occupied.push(`taste:${STARTER_DEMO_TASTE_SLUG}`);
    }
    for (const id of STARTER_DEMO_INSPIRATION_IDS) {
      const existingInsp = await this.getInspirationOnContext(ctx, id);
      if (existingInsp && existingInsp.isDemo !== true) {
        occupied.push(`inspiration:${id}`);
      }
    }
    for (const slug of STARTER_DEMO_COMPONENT_SLUGS) {
      const existingComp = await this.getComponentOnContext(ctx, slug);
      if (existingComp && existingComp.meta.isDemo !== true) {
        occupied.push(`component:${slug}`);
      }
    }
    return occupied;
  }

  /**
   * [T-B1] Silently creates the default personal Taste (`my-taste` / 「我的审美」)
   * inside the same write lock on the first personal (non-demo) image import if no
   * non-demo Taste exists yet.
   */
  private async maybeAutoCreatePersonalTasteOnContext(
    ctx: VaultContext,
    meta: InspirationMeta,
  ): Promise<TasteDetail | undefined> {
    if (meta.isDemo === true) {
      return undefined;
    }
    if (ctx.indexManager.hasNonDemoTaste()) {
      return undefined;
    }
    const existingDefault = await this.getTasteOnContext(ctx, DEFAULT_PERSONAL_TASTE_SLUG);
    if (existingDefault) {
      return undefined;
    }

    const now = new Date().toISOString();
    const derived = deriveTasteTokens({
      paletteOklch: meta.paletteOklch,
      spacingScale: "balanced",
      radiusScale: "restrained",
      elevationScale: "glass",
      neutralWarmth: "neutral",
    });

    const manifest = TasteManifestSchema.parse({
      slug: DEFAULT_PERSONAL_TASTE_SLUG,
      instanceUid: crypto.randomUUID(),
      name: DEFAULT_PERSONAL_TASTE_NAME,
      summary: "基于首张个人灵感自动生成的默认审美基线。",
      sourceInspirationIds: [meta.id],
      tags: [...meta.tags.slice(0, 6)],
      isDemo: false,
      version: 1,
      createdAt: now,
      updatedAt: now,
    });

    const designMd = renderTasteDesignMd(manifest, derived.tokens);
    const tasteDir = assertSafeDirectChildEntry(ctx.vaultDir, "tastes", manifest.slug);
    const manifestPath = assertNoSymlinkAlongSegments(tasteDir, ["manifest.json"]);
    const tokensPath = assertNoSymlinkAlongSegments(tasteDir, ["tokens.json"]);
    const designMdPath = assertNoSymlinkAlongSegments(tasteDir, ["DESIGN.md"]);

    await writeJsonAtomic(manifestPath, manifest, { rootDir: ctx.vaultDir });
    await writeJsonAtomic(tokensPath, derived.tokens, { rootDir: ctx.vaultDir });
    await writeFileAtomic(designMdPath, designMd, { rootDir: ctx.vaultDir });
    await ctx.indexManager.syncTasteFile(manifest, manifestPath);

    return {
      manifest,
      tokens: derived.tokens,
      designMd,
    };
  }

  /**
   * Two-phase vault opener: validates layout, boundaries, manifest, and SSOT snapshot
   * before mutating filesystem or draining previous context, and for shared cache
   * switches keeps previous context/connection intact until candidate COMMIT succeeds.
   */
  async open(vaultDir: string, openOptions?: OpenVaultOptions): Promise<VaultStatus> {
    if (this.closingCount > 0) {
      throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
    }
    return this.lifecycleMutex.runExclusive(async () => {
      if (this.closingCount > 0) {
        throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
      }
      const resolvedVault = resolveCanonicalPath(vaultDir);
      const credentialsDir = openOptions?.credentialsDir ?? this.options.credentialsDir;

      // [STD-B1] Enforce ALL directory boundary and symlink checks BEFORE any mkdir,
      // manifest write, cache write, or active-context mutation.
      this.validateCandidateVaultBoundaries(vaultDir, resolvedVault, {
        credentialsDir,
        forbiddenDirs: openOptions?.forbiddenDirs,
        validateVaultDir: openOptions?.validateVaultDir,
      });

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
      this.validateCandidateVaultBoundaries(vaultDir, resolvedVault, {
        credentialsDir,
        forbiddenDirs: openOptions?.forbiddenDirs,
        validateVaultDir: openOptions?.validateVaultDir,
        cacheDir,
      });

      // Read-only SSOT scan, clip-receipt alignment check, and conflict check BEFORE any disk/SQLite mutation.
      await SqliteIndexManager.readValidatedVaultSnapshot(resolvedVault);
      const missingReceipts = await this.inspectClipReceiptConsistency(resolvedVault);

      const vaultInstanceKey = computeVaultInstanceKey(manifest.vaultId, resolvedVault);
      const previousCtx = this.activeContext;
      const sharesCacheWithPrevious =
        previousCtx !== null &&
        !previousCtx.closed &&
        normalizePathForComparison(previousCtx.cacheDir) === normalizePathForComparison(cacheDir);

      if (sharesCacheWithPrevious) {
        const { status, switchedCtx } = await previousCtx.mutex.runExclusive(
          async () => {
            if (previousCtx.closed || this.activeContext !== previousCtx || this.closingCount > 0) {
              throw new BowerError(
                "VAULT_NOT_OPEN",
                this.closingCount > 0
                  ? "Vault is closing"
                  : "Previous vault closed before switch completed",
              );
            }
            this.validateCandidateVaultBoundaries(vaultDir, resolvedVault, {
              credentialsDir,
              forbiddenDirs: openOptions?.forbiddenDirs,
              validateVaultDir: openOptions?.validateVaultDir,
              cacheDir,
            });
            this.validateVaultLayoutPaths(resolvedVault);

            let finalSnapshot = await SqliteIndexManager.readValidatedVaultSnapshot(resolvedVault);
            const verifiedMissing = await this.inspectClipReceiptConsistency(resolvedVault);
            if (this.closingCount > 0 || previousCtx.closed || this.activeContext !== previousCtx) {
              throw new BowerError(
                "VAULT_NOT_OPEN",
                this.closingCount > 0
                  ? "Vault is closing"
                  : "Previous vault closed before switch completed",
              );
            }

            await this.ensureVaultDirectories(resolvedVault);
            if (shouldWriteNewManifest) {
              await writeJsonAtomic(manifestPath, manifest, { rootDir: resolvedVault });
            }

            // [SPEC-R2-3] Complete ALL async SSOT receipt repairs BEFORE opening or replacing
            // the shared SQLite index or touching previousCtx.
            const repairedNeedsReconcile = await this.tryRepairMissingClipReceiptsOnDisk(
              resolvedVault,
              verifiedMissing,
            );
            if (verifiedMissing.length > 0 && !repairedNeedsReconcile) {
              finalSnapshot = await SqliteIndexManager.readValidatedVaultSnapshot(resolvedVault);
            }

            // 100% SYNCHRONOUS critical section (zero awaits inside): verify state -> replace shared SQLite -> commit -> emit single vault:switched.
            if (this.closingCount > 0 || previousCtx.closed || this.activeContext !== previousCtx) {
              throw new BowerError(
                "VAULT_NOT_OPEN",
                this.closingCount > 0
                  ? "Vault is closing"
                  : "Previous vault closed before switch completed",
              );
            }

            this.validateCandidateVaultBoundaries(vaultDir, resolvedVault, {
              credentialsDir,
              forbiddenDirs: openOptions?.forbiddenDirs,
              validateVaultDir: openOptions?.validateVaultDir,
              cacheDir,
            });
            this.validateVaultLayoutPaths(resolvedVault);

            const applyBeforeCommit = openOptions?.onBeforeCommit?.(resolvedVault);
            let legacyGuardUpdated = false;
            if (!openOptions?.onBeforeCommit && openOptions?.onCommit) {
              openOptions.onCommit(resolvedVault);
              legacyGuardUpdated = true;
            }

            const candidateCasStore = new CasStore(resolvedVault);
            const candidateIndex = new SqliteIndexManager(resolvedVault, cacheDir, {
              busyTimeoutMs: this.options.busyTimeoutMs,
            });

            let replaced: { rebuiltAt: string; counts: VaultStatus["counts"] };
            try {
              candidateIndex.open();
              replaced = candidateIndex.replaceAllFromSnapshot(finalSnapshot);
            } catch (err) {
              try {
                candidateIndex.close();
              } catch {
                // Best-effort close on failed switch candidate.
              }
              if (legacyGuardUpdated) {
                try {
                  openOptions?.onCommit?.(previousCtx.vaultDir);
                } catch {
                  // Best-effort restore of superseded vault guard after SQL failure.
                }
              }
              throw BowerError.isBowerError(err) ? err : BowerError.fromUnknown(err, "INDEX_ERROR");
            }

            const candidateEpoch = this.vaultEpochCounter + 1;
            const candidateCtx: VaultContext = {
              vaultDir: resolvedVault,
              cacheDir,
              manifest,
              vaultInstanceKey,
              vaultEpoch: candidateEpoch,
              demoOpGen: 0,
              needsReconcile: repairedNeedsReconcile,
              casStore: candidateCasStore,
              indexManager: candidateIndex,
              mutex: new AsyncMutex(),
              closed: false,
            };
            const prebuiltStatus = this.buildCommittedStatus({
              ctx: candidateCtx,
              counts: replaced.counts,
              lastReconciledAt: replaced.rebuiltAt,
            });

            this.vaultEpochCounter = candidateEpoch;
            previousCtx.closed = true;
            this.activeContext = candidateCtx;
            if (typeof applyBeforeCommit === "function") {
              try {
                applyBeforeCommit();
              } catch {
                // Auxiliary post-commit guard update must not abort an already committed switch.
              }
            }
            try {
              previousCtx.indexManager.close();
            } catch {
              // Best-effort close of superseded index handle after atomic publish.
            }
            this.emitVaultEvent(candidateCtx, {
              type: "vault:switched",
              ...this.createEventBase(candidateCtx),
              vaultDir: candidateCtx.vaultDir,
              vaultId: candidateCtx.manifest.vaultId,
              demoClearGeneration: candidateCtx.demoOpGen,
            });
            return { status: prebuiltStatus, switchedCtx: candidateCtx };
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
        if (this.closingCount > 0 || this.activeContext !== switchedCtx) {
          throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
        }
        if (
          openOptions?.seedStarterDemo &&
          !switchedCtx.needsReconcile &&
          switchedCtx.manifest.starterDemoSeeded !== true &&
          status.counts.inspirations === 0 &&
          status.counts.boards === 0 &&
          status.counts.tastes === 0 &&
          status.counts.components === 0
        ) {
          const seeded = await this.seedStarterDemoIfNeeded({ demoImages: openOptions.demoImages });
          if (seeded) {
            try {
              return this.buildStatus(switchedCtx);
            } catch {
              return status;
            }
          }
        }
        return status;
      }

      if (this.closingCount > 0) {
        throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
      }

      await this.ensureVaultDirectories(resolvedVault);

      if (shouldWriteNewManifest) {
        await writeJsonAtomic(manifestPath, manifest, { rootDir: resolvedVault });
      }

      this.validateCandidateVaultBoundaries(vaultDir, resolvedVault, {
        credentialsDir,
        forbiddenDirs: openOptions?.forbiddenDirs,
        validateVaultDir: openOptions?.validateVaultDir,
        cacheDir,
      });
      this.validateVaultLayoutPaths(resolvedVault);

      const candidateNeedsReconcile = await this.tryRepairMissingClipReceiptsOnDisk(
        resolvedVault,
        missingReceipts,
      );
      if (this.closingCount > 0) {
        throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
      }

      const casStore = new CasStore(resolvedVault);
      const indexManager = new SqliteIndexManager(resolvedVault, cacheDir, {
        busyTimeoutMs: this.options.busyTimeoutMs,
      });
      let reconciled: {
        updated: number;
        removed: number;
        reconciledAt: string;
        counts: VaultStatus["counts"];
      };
      try {
        indexManager.open();
        reconciled = await indexManager.reconcileFromVault();
      } catch (err) {
        try {
          indexManager.close();
        } catch {
          // Best-effort close on failed candidate index.
        }
        throw err;
      }

      if (this.closingCount > 0) {
        try {
          indexManager.close();
        } catch {
          // Best-effort close when vault closed during index reconciliation.
        }
        throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
      }

      const candidateEpoch = this.vaultEpochCounter + 1;
      const candidateCtx: VaultContext = {
        vaultDir: resolvedVault,
        cacheDir,
        manifest,
        vaultInstanceKey,
        vaultEpoch: candidateEpoch,
        demoOpGen: 0,
        needsReconcile: candidateNeedsReconcile,
        casStore,
        indexManager,
        mutex: new AsyncMutex(),
        closed: false,
      };

      const prebuiltStatus = this.buildCommittedStatus({
        ctx: candidateCtx,
        counts: reconciled.counts,
        lastReconciledAt: reconciled.reconciledAt,
      });

      if (previousCtx && !previousCtx.closed) {
        await previousCtx.mutex.runExclusive(
          async () => {
            if (this.closingCount > 0 || previousCtx.closed || this.activeContext !== previousCtx) {
              try {
                candidateCtx.indexManager.close();
              } catch {
                // Best-effort close on aborted candidate.
              }
              throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
            }
            let applyBeforeCommit: (() => void) | undefined;
            try {
              const maybeApply = openOptions?.onBeforeCommit?.(candidateCtx.vaultDir);
              if (typeof maybeApply === "function") {
                applyBeforeCommit = maybeApply;
              } else if (!openOptions?.onBeforeCommit) {
                openOptions?.onCommit?.(candidateCtx.vaultDir);
              }
            } catch (err) {
              try {
                candidateCtx.indexManager.close();
              } catch {
                // Best-effort close on aborted candidate.
              }
              throw err;
            }
            this.vaultEpochCounter = candidateEpoch;
            previousCtx.closed = true;
            this.activeContext = candidateCtx;
            if (applyBeforeCommit) {
              try {
                applyBeforeCommit();
              } catch {
                // Auxiliary post-commit guard update must not abort an already committed switch.
              }
            }
            try {
              previousCtx.indexManager.close();
            } catch {
              // Best-effort close of superseded index handle after atomic publish.
            }
            this.emitVaultEvent(candidateCtx, {
              type: "vault:switched",
              ...this.createEventBase(candidateCtx),
              vaultDir: candidateCtx.vaultDir,
              vaultId: candidateCtx.manifest.vaultId,
              demoClearGeneration: candidateCtx.demoOpGen,
            });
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
        if (this.closingCount > 0 || this.activeContext !== null || previousCtx?.closed === true) {
          try {
            candidateCtx.indexManager.close();
          } catch {
            // Best-effort close on aborted candidate.
          }
          throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
        }
        let applyBeforeCommit: (() => void) | undefined;
        try {
          const maybeApply = openOptions?.onBeforeCommit?.(candidateCtx.vaultDir);
          if (typeof maybeApply === "function") {
            applyBeforeCommit = maybeApply;
          } else if (!openOptions?.onBeforeCommit) {
            openOptions?.onCommit?.(candidateCtx.vaultDir);
          }
        } catch (err) {
          try {
            candidateCtx.indexManager.close();
          } catch {
            // Best-effort close on aborted candidate.
          }
          throw err;
        }
        this.vaultEpochCounter = candidateEpoch;
        this.activeContext = candidateCtx;
        if (applyBeforeCommit) {
          try {
            applyBeforeCommit();
          } catch {
            // Auxiliary post-commit guard update must not abort an already committed open.
          }
        }
        this.emitVaultEvent(candidateCtx, {
          type: "vault:switched",
          ...this.createEventBase(candidateCtx),
          vaultDir: candidateCtx.vaultDir,
          vaultId: candidateCtx.manifest.vaultId,
          demoClearGeneration: candidateCtx.demoOpGen,
        });
      }

      if (this.closingCount > 0 || this.activeContext !== candidateCtx) {
        throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
      }

      if (
        openOptions?.seedStarterDemo &&
        !candidateCtx.needsReconcile &&
        candidateCtx.manifest.starterDemoSeeded !== true &&
        prebuiltStatus.counts.inspirations === 0 &&
        prebuiltStatus.counts.boards === 0 &&
        prebuiltStatus.counts.tastes === 0 &&
        prebuiltStatus.counts.components === 0
      ) {
        const seeded = await this.seedStarterDemoIfNeeded({ demoImages: openOptions.demoImages });
        if (seeded) {
          try {
            return this.buildStatus(candidateCtx);
          } catch {
            return prebuiltStatus;
          }
        }
      }

      return prebuiltStatus;
    });
  }

  /**
   * Seeds starter demo assets only for fresh unseeded empty vaults when none of the fixed
   * starter seed targets are occupied by user assets.
   */
  async seedStarterDemoIfNeeded(options?: { demoImages?: StarterDemoImagesMap }): Promise<boolean> {
    return this.runWriteWithContextLock(async (ctx) => {
      if (ctx.manifest.starterDemoSeeded === true) {
        return false;
      }
      const counts = ctx.indexManager.getCounts();
      if (
        counts.inspirations > 0 ||
        counts.boards > 0 ||
        counts.tastes > 0 ||
        counts.components > 0
      ) {
        return false;
      }
      const occupied = await this.collectOccupiedDemoSeedTargets(ctx);
      if (occupied.length > 0) {
        return false;
      }

      ctx.needsReconcile = true;
      await this.persistVaultManifestOnContext(ctx, {
        ...ctx.manifest,
        starterDemoSeeded: true,
        updatedAt: new Date().toISOString(),
      });
      await this.writeStarterDemoAssetsOnContext(ctx, options?.demoImages);
      ctx.needsReconcile = false;
      return true;
    });
  }

  /**
   * Drains active lifecycle/context write locks, emits `vault:closed`, and closes SQLite cleanly.
   */
  close(): Promise<void> {
    this.closingCount += 1;
    const currentCtx = this.activeContext;
    if (!this.lifecycleMutex.isLocked() && !currentCtx?.mutex.isLocked()) {
      try {
        if (!currentCtx) {
          return Promise.resolve();
        }
        currentCtx.closed = true;
        this.activeContext = null;
        this.notifyVaultEventListeners({
          type: "vault:closed",
          ...this.createEventBase(currentCtx),
        });
        currentCtx.indexManager.close();
        return Promise.resolve();
      } finally {
        this.closingCount -= 1;
      }
    }

    if (currentCtx && !currentCtx.closed) {
      currentCtx.closed = true;
      this.activeContext = null;
      this.notifyVaultEventListeners({
        type: "vault:closed",
        ...this.createEventBase(currentCtx),
      });
    }

    return (async () => {
      try {
        await this.lifecycleMutex.runExclusive(async () => {
          if (currentCtx) {
            await currentCtx.mutex.runExclusive(() => {
              currentCtx.indexManager.close();
            });
          }
          const lateCtx = this.activeContext;
          if (lateCtx && lateCtx !== currentCtx) {
            lateCtx.closed = true;
            this.activeContext = null;
            this.notifyVaultEventListeners({
              type: "vault:closed",
              ...this.createEventBase(lateCtx),
            });
            await lateCtx.mutex.runExclusive(() => {
              lateCtx.indexManager.close();
            });
          }
        });
      } finally {
        this.closingCount -= 1;
      }
    })();
  }

  getStatus(): VaultStatus {
    const ctx = this.activeContext;
    return this.buildStatus(ctx);
  }

  getSessionRef(): VaultSessionRef {
    const ctx = this.requireActiveContext();
    return {
      vaultInstanceKey: ctx.vaultInstanceKey,
      vaultEpoch: ctx.vaultEpoch,
    };
  }

  getIndexJournalMode(): string | null {
    const ctx = this.activeContext;
    return ctx && !ctx.closed ? ctx.indexManager.getJournalMode() : null;
  }

  async rebuildIndex(): Promise<RebuildIndexResult> {
    return this.runWithContextLock(async (ctx) => {
      const start = performance.now();
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
      }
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
    return this.runWriteWithContextLock((ctx) =>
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

  filterInspirationsByColor(input: FilterInspirationsByColorInput): ColorFilteredInspirationItem[] {
    const ctx = this.requireActiveContext();
    return ctx.indexManager.filterInspirationsByColor(input);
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

  /**
   * [B3] Ensures an inspiration or taste has a persisted UUIDv4 `instanceUid`
   * (backfilling Phase 0 legacy entities under the write lock before returning).
   */
  async ensureEntityInstanceUid(
    entityType: "inspiration",
    idOrSlug: string,
    options?: { rejectDemoForAi?: boolean; session?: VaultSessionRef },
  ): Promise<{ entity: InspirationMeta; backfilled: boolean }>;
  async ensureEntityInstanceUid(
    entityType: "taste",
    idOrSlug: string,
    options?: { rejectDemoForAi?: boolean; session?: VaultSessionRef },
  ): Promise<{ entity: TasteDetail; backfilled: boolean }>;
  async ensureEntityInstanceUid(
    entityType: "inspiration" | "taste",
    idOrSlug: string,
    options?: { rejectDemoForAi?: boolean; session?: VaultSessionRef },
  ): Promise<{ entity: InspirationMeta | TasteDetail; backfilled: boolean }> {
    return this.runWithContextLock(async (ctx) => {
      if (options?.session) {
        this.assertSessionMatches(ctx, options.session);
      }
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
      }
      if (entityType === "inspiration") {
        const existing = await this.getInspirationOnContext(ctx, idOrSlug);
        if (!existing) {
          throw new BowerError("INSPIRATION_NOT_FOUND", `Inspiration not found: ${idOrSlug}`, {
            id: idOrSlug,
          });
        }
        if (options?.rejectDemoForAi && existing.isDemo === true) {
          throw new BowerError(
            "DEMO_ASSET_READONLY_FOR_AI",
            `Demo inspiration "${existing.id}" cannot trigger AI operations`,
            { id: existing.id },
          );
        }
        if (existing.instanceUid) {
          return { entity: existing, backfilled: false };
        }
        ctx.needsReconcile = true;
        const next = InspirationMetaSchema.parse({
          ...existing,
          instanceUid: crypto.randomUUID(),
          updatedAt: new Date().toISOString(),
        });
        const metaPath = assertSafeDirectChildEntry(
          ctx.vaultDir,
          ["inspirations", "meta"],
          `${next.id}.json`,
        );
        await writeJsonAtomic(metaPath, next, { rootDir: ctx.vaultDir });
        await ctx.indexManager.syncInspirationFile(next, metaPath);
        ctx.needsReconcile = false;
        this.emitVaultEvent(ctx, {
          type: "inspiration:updated",
          ...this.createEventBase(ctx),
          inspiration: next,
        });
        return { entity: next, backfilled: true };
      }

      const existing = await this.getTasteOnContext(ctx, idOrSlug);
      if (!existing) {
        throw new BowerError("TASTE_NOT_FOUND", `Taste not found: ${idOrSlug}`, {
          slug: idOrSlug,
        });
      }
      if (options?.rejectDemoForAi && existing.manifest.isDemo === true) {
        throw new BowerError(
          "DEMO_ASSET_READONLY_FOR_AI",
          `Demo taste "${existing.manifest.slug}" cannot trigger AI operations`,
          { slug: existing.manifest.slug },
        );
      }
      if (existing.manifest.instanceUid) {
        return { entity: existing, backfilled: false };
      }
      ctx.needsReconcile = true;
      const nextManifest = TasteManifestSchema.parse({
        ...existing.manifest,
        instanceUid: crypto.randomUUID(),
        updatedAt: new Date().toISOString(),
      });
      const tasteDir = assertSafeDirectChildEntry(ctx.vaultDir, "tastes", nextManifest.slug);
      const manifestPath = assertNoSymlinkAlongSegments(tasteDir, ["manifest.json"]);
      await writeJsonAtomic(manifestPath, nextManifest, { rootDir: ctx.vaultDir });
      await ctx.indexManager.syncTasteFile(nextManifest, manifestPath);
      ctx.needsReconcile = false;
      this.emitVaultEvent(ctx, {
        type: "taste:upserted",
        ...this.createEventBase(ctx),
        taste: nextManifest,
      });
      return {
        entity: {
          manifest: nextManifest,
          tokens: existing.tokens,
          designMd: existing.designMd,
        },
        backfilled: true,
      };
    });
  }

  async importImage(rawInput: ImportImageInput): Promise<ImportImageResult> {
    const input = ImportImageInputSchema.parse(rawInput);

    // [B2a] Synchronously capture and lock active VaultContext BEFORE any async file I/O.
    return this.runWriteWithContextLock(async (ctx) => {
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

      if (bytes.byteLength > MAX_IMAGE_BYTES) {
        throw new BowerError("FILE_TOO_LARGE", `Image exceeds ${MAX_IMAGE_BYTES} bytes limit`, {
          sizeBytes: bytes.byteLength,
          maxBytes: MAX_IMAGE_BYTES,
        });
      }
      detectImageFormat(bytes);

      ctx.needsReconcile = true;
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
      const paletteOklch =
        input.paletteOklch.length > 0 ? [...input.paletteOklch] : thumbResult.paletteOklch;

      const meta = InspirationMetaSchema.parse({
        id,
        instanceUid: crypto.randomUUID(),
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
        dimensions: input.dimensions.length > 0 ? [...new Set(input.dimensions)] : undefined,
        excludedFromTaste: input.excludedFromTaste,
        paletteOklch,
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

      const createdPersonalTaste = await this.maybeAutoCreatePersonalTasteOnContext(ctx, meta);
      ctx.needsReconcile = false;

      this.emitVaultEvent(ctx, {
        type: "inspiration:created",
        ...this.createEventBase(ctx),
        inspiration: meta,
      });
      if (createdPersonalTaste) {
        this.emitVaultEvent(ctx, {
          type: "taste:upserted",
          ...this.createEventBase(ctx),
          taste: createdPersonalTaste.manifest,
        });
      }

      return {
        inspiration: meta,
        deduplicated: stored.deduplicated,
        thumbGenerated: thumbResult.generated,
      };
    });
  }

  /**
   * [B4] Idempotent extension clip ingress backed by SSOT `clip-receipts/<clientClipId>.json`.
   * - Same `clientClipId` + same `sha256` -> idempotent replay returning existing inspiration
   * - Same `clientClipId` + different `sha256` -> throws `IDEMPOTENCY_KEY_CONFLICT`
   * - New `clientClipId` + matches live personal inspiration (`isDemo !== true && status !== "archived"`) -> deduplicated receipt
   * - Otherwise creates independent personal inspiration + `clip-receipt` + `[T-B1]` auto `my-taste` if first personal image
   */
  async importExtensionClip(
    rawInput: ImportExtensionClipInput,
  ): Promise<ImportExtensionClipResult> {
    const clientClipId = assertSafeId(rawInput.clientClipId, "clientClipId");
    const bytes = rawInput.bytes;
    if (bytes.byteLength > MAX_IMAGE_BYTES) {
      throw new BowerError("FILE_TOO_LARGE", `Image exceeds ${MAX_IMAGE_BYTES} bytes limit`, {
        sizeBytes: bytes.byteLength,
        maxBytes: MAX_IMAGE_BYTES,
      });
    }
    detectImageFormat(bytes);
    const actualSha256 = computeSha256(bytes);

    if (rawInput.expectedSha256 !== undefined) {
      const expected = assertSha256Hex(rawInput.expectedSha256, "expectedSha256");
      if (expected !== actualSha256) {
        throw new BowerError(
          "VALIDATION_ERROR",
          "Extension clip SHA-256 mismatch against transmitted bytes",
          { expectedSha256: expected, actualSha256 },
        );
      }
    }

    return this.runWithContextLock(async (ctx) => {
      if (rawInput.expectedSession) {
        this.assertSessionMatches(ctx, rawInput.expectedSession);
      }
      rawInput.assertBeforeCommit?.();
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
        rawInput.assertBeforeCommit?.();
      }
      const receiptPath = assertSafeDirectChildEntry(
        ctx.vaultDir,
        ["inspirations", "clip-receipts"],
        `${clientClipId}.json`,
      );

      if (fs.existsSync(receiptPath)) {
        const existingReceipt = ClipReceiptSchema.parse(await readJsonFile(receiptPath));
        if (existingReceipt.contentSha256 !== actualSha256) {
          throw new BowerError(
            "IDEMPOTENCY_KEY_CONFLICT",
            `Idempotency key "${clientClipId}" already bound to different content digest`,
            {
              clientClipId,
              existingSha256: existingReceipt.contentSha256,
              incomingSha256: actualSha256,
            },
          );
        }
        const existingInsp = await this.getInspirationOnContext(ctx, existingReceipt.inspirationId);
        rawInput.assertBeforeCommit?.();
        await ctx.indexManager.syncClipReceiptFile(existingReceipt, receiptPath);
        return {
          inspiration: existingInsp,
          inspirationId: existingReceipt.inspirationId,
          receipt: existingReceipt,
          idempotentHit: true,
          alreadyExists: existingReceipt.outcome === "deduped_existing",
          outcome: existingReceipt.outcome,
          contentSha256: actualSha256,
          targetVaultInstanceKey: ctx.vaultInstanceKey,
          deduplicated: true,
          thumbGenerated: false,
        };
      }

      const liveMatchCandidate =
        ctx.indexManager.findActivePersonalInspirationByBlobSha256(actualSha256);
      if (liveMatchCandidate) {
        const verifiedExisting = await this.getInspirationOnContext(ctx, liveMatchCandidate.id);
        if (
          verifiedExisting &&
          verifiedExisting.isDemo !== true &&
          verifiedExisting.status !== "archived"
        ) {
          rawInput.assertBeforeCommit?.();
          const prevNeedsReconcile = ctx.needsReconcile;
          const now = new Date().toISOString();
          const receipt = ClipReceiptSchema.parse({
            schemaVersion: 1,
            clientClipId,
            contentSha256: actualSha256,
            outcome: "deduped_existing",
            inspirationId: verifiedExisting.id,
            createdAt: now,
          });
          const expectedDedupReceiptPath = assertSafeDirectChildEntry(
            ctx.vaultDir,
            ["inspirations", "clip-receipts"],
            `${receipt.clientClipId}.json`,
          );
          try {
            await this.writeClipReceiptOnContext(ctx, receipt, {
              beforeRenameAttempt: rawInput.assertBeforeCommit,
              onBeforeAtomicWrite: () => {
                rawInput.assertBeforeCommit?.();
                ctx.needsReconcile = true;
              },
            });
          } catch (err) {
            if (
              BowerError.isBowerError(err) &&
              err.code === "BRIDGE_AUTH_FAILED" &&
              !fs.existsSync(expectedDedupReceiptPath)
            ) {
              ctx.needsReconcile = prevNeedsReconcile;
            }
            throw err;
          }
          ctx.needsReconcile = false;
          return {
            inspiration: verifiedExisting,
            inspirationId: verifiedExisting.id,
            receipt,
            idempotentHit: false,
            alreadyExists: true,
            outcome: "deduped_existing",
            contentSha256: actualSha256,
            targetVaultInstanceKey: ctx.vaultInstanceKey,
            deduplicated: true,
            thumbGenerated: false,
          };
        }
      }

      rawInput.assertBeforeCommit?.();
      const prevNeedsReconcile = ctx.needsReconcile;
      let createdFreshBlobPath: string | null = null;
      let createdFreshThumbPath: string | null = null;
      let targetMetaPath: string | null = null;
      let metaCommitted = false;

      try {
        const stored = await ctx.casStore.putBlob(bytes);
        if (!stored.deduplicated) {
          createdFreshBlobPath = stored.absPath;
        }
        rawInput.assertBeforeCommit?.();

        const thumbResult = await inspectAndGenerateThumb({
          source: stored.absPath,
          sha256: stored.sha256,
          vaultDir: ctx.vaultDir,
          cacheDir: ctx.cacheDir,
          sourceRootDir: resolveSafeSubdir(ctx.vaultDir, ["inspirations", "blobs"], [ctx.cacheDir]),
        });
        if (thumbResult.generated) {
          createdFreshThumbPath = thumbResult.thumbPath;
        }
        rawInput.assertBeforeCommit?.();

        const id = `insp_${crypto.randomBytes(8).toString("hex")}`;
        const now = new Date().toISOString();
        const derivedName = rawInput.fileName
          ? path.basename(rawInput.fileName, path.extname(rawInput.fileName))
          : undefined;
        const fallbackTitle = derivedName?.trim() || `Web Clip ${stored.sha256.slice(0, 8)}`;

        const meta = InspirationMetaSchema.parse({
          id,
          instanceUid: crypto.randomUUID(),
          blobSha256: stored.sha256,
          mimeType: stored.mimeType,
          ext: stored.ext,
          sizeBytes: stored.sizeBytes,
          width: thumbResult.width,
          height: thumbResult.height,
          title: rawInput.title?.trim() || fallbackTitle,
          notes: rawInput.notes ?? "",
          sourcePageUrl: rawInput.sourcePageUrl,
          sourceImageUrl: rawInput.sourceImageUrl,
          captureSource: "extension",
          boardSlugs: [...new Set(rawInput.boardSlugs ?? [])],
          tags: [...new Set(rawInput.tags ?? [])],
          dimensions:
            rawInput.dimensions && rawInput.dimensions.length > 0
              ? [...new Set(rawInput.dimensions)]
              : undefined,
          clientClipId,
          paletteOklch: thumbResult.paletteOklch,
          isDemo: false,
          status: "active",
          createdAt: now,
          updatedAt: now,
        });

        const metaPath = assertSafeDirectChildEntry(
          ctx.vaultDir,
          ["inspirations", "meta"],
          `${id}.json`,
        );
        targetMetaPath = metaPath;
        await this.options.testHooks?.beforeImportMetaCommit?.({
          vaultDir: ctx.vaultDir,
          id,
          sha256: stored.sha256,
        });
        rawInput.assertBeforeCommit?.();

        ctx.needsReconcile = true;
        await writeJsonAtomic(metaPath, meta, {
          rootDir: ctx.vaultDir,
          beforeRenameAttempt: rawInput.assertBeforeCommit,
        });
        metaCommitted = true;

        const receipt = ClipReceiptSchema.parse({
          schemaVersion: 1,
          clientClipId,
          contentSha256: actualSha256,
          outcome: "created",
          inspirationId: meta.id,
          createdAt: now,
        });
        await this.writeClipReceiptOnContext(ctx, receipt);
        await ctx.indexManager.syncInspirationFile(meta, metaPath);

        const createdPersonalTaste = await this.maybeAutoCreatePersonalTasteOnContext(ctx, meta);
        ctx.needsReconcile = false;

        this.emitVaultEvent(ctx, {
          type: "inspiration:created",
          ...this.createEventBase(ctx),
          inspiration: meta,
        });
        if (createdPersonalTaste) {
          this.emitVaultEvent(ctx, {
            type: "taste:upserted",
            ...this.createEventBase(ctx),
            taste: createdPersonalTaste.manifest,
          });
        }

        return {
          inspiration: meta,
          inspirationId: meta.id,
          receipt,
          idempotentHit: false,
          alreadyExists: false,
          outcome: "created",
          contentSha256: actualSha256,
          targetVaultInstanceKey: ctx.vaultInstanceKey,
          deduplicated: stored.deduplicated,
          thumbGenerated: thumbResult.generated,
          createdPersonalTaste,
        };
      } catch (err) {
        if (!metaCommitted) {
          if (
            BowerError.isBowerError(err) &&
            err.code === "BRIDGE_AUTH_FAILED" &&
            (!targetMetaPath || !fs.existsSync(targetMetaPath))
          ) {
            ctx.needsReconcile = prevNeedsReconcile;
          }
          if (createdFreshBlobPath) {
            await removeFileIfExists(createdFreshBlobPath).catch(() => undefined);
          }
          if (createdFreshThumbPath) {
            await removeFileIfExists(createdFreshThumbPath).catch(() => undefined);
          }
        }
        throw err;
      }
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

    ctx.needsReconcile = true;
    const next = InspirationMetaSchema.parse({
      ...existing,
      instanceUid: existing.instanceUid ?? crypto.randomUUID(),
      title: input.title ?? existing.title,
      notes: input.notes ?? existing.notes,
      boardSlugs: input.boardSlugs ? [...new Set(input.boardSlugs)] : existing.boardSlugs,
      tags: input.tags ? [...new Set(input.tags)] : existing.tags,
      dimensions:
        input.dimensions !== undefined ? [...new Set(input.dimensions)] : existing.dimensions,
      excludedFromTaste: input.excludedFromTaste ?? existing.excludedFromTaste,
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
    ctx.needsReconcile = false;

    this.emitVaultEvent(ctx, {
      type: "inspiration:updated",
      ...this.createEventBase(ctx),
      inspiration: next,
    });
    return next;
  }

  async updateInspiration(rawInput: UpdateInspirationInput): Promise<InspirationMeta> {
    return this.runWriteWithContextLock((ctx) => this.updateInspirationOnContext(ctx, rawInput));
  }

  async batchUpdateInspirationDimensions(
    rawInput: BatchUpdateInspirationDimensionsInput,
  ): Promise<BatchUpdateInspirationDimensionsResult> {
    const input = BatchUpdateInspirationDimensionsInputSchema.parse(rawInput);
    return this.runWithContextLock(async (ctx) => {
      this.assertSessionMatches(ctx, input.session);
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
      }

      const uniqueIds = [...new Set(input.inspirationIds)];
      const existingItems: InspirationMeta[] = [];
      for (const id of uniqueIds) {
        const item = await this.getInspirationOnContext(ctx, id);
        if (!item) {
          throw new BowerError("INSPIRATION_NOT_FOUND", `Inspiration not found: ${id}`, { id });
        }
        existingItems.push(item);
      }

      ctx.needsReconcile = true;
      const targetDims = [...new Set(input.dimensions)];
      const targetSet = new Set(targetDims);
      const updatedItems: InspirationMeta[] = [];
      const now = new Date().toISOString();

      for (const existing of existingItems) {
        const curr = new Set(existing.dimensions ?? []);
        let nextDims: DimensionTag[];
        if (input.mode === "set") {
          nextDims = targetDims;
        } else if (input.mode === "add") {
          nextDims = [...new Set([...curr, ...targetDims])];
        } else {
          nextDims = [...curr].filter((d) => !targetSet.has(d));
        }

        const next = InspirationMetaSchema.parse({
          ...existing,
          instanceUid: existing.instanceUid ?? crypto.randomUUID(),
          dimensions: nextDims,
          updatedAt: now,
        });
        const metaPath = assertSafeDirectChildEntry(
          ctx.vaultDir,
          ["inspirations", "meta"],
          `${next.id}.json`,
        );
        await writeJsonAtomic(metaPath, next, { rootDir: ctx.vaultDir });
        await ctx.indexManager.syncInspirationFile(next, metaPath);
        updatedItems.push(next);
      }

      ctx.needsReconcile = false;
      for (const updated of updatedItems) {
        this.emitVaultEvent(ctx, {
          type: "inspiration:updated",
          ...this.createEventBase(ctx),
          inspiration: updated,
        });
      }

      return {
        updatedIds: updatedItems.map((i) => i.id),
        inspirations: updatedItems,
      };
    });
  }

  /**
   * [B3] Persists AI visual analysis onto a non-demo inspiration after strictly validating
   * the session binding and `expectedInstanceUid`.
   */
  async applyInspirationAiAnalysis(
    rawInput: ApplyInspirationAiAnalysisInput,
  ): Promise<InspirationMeta> {
    const input = ApplyInspirationAiAnalysisInputSchema.parse(rawInput);
    return this.runWithContextLock(async (ctx) => {
      this.assertSessionMatches(ctx, input.session);
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
      }
      const existing = await this.getInspirationOnContext(ctx, input.inspirationId);
      if (!existing) {
        throw new BowerError(
          "INSPIRATION_NOT_FOUND",
          `Inspiration not found: ${input.inspirationId}`,
          { id: input.inspirationId },
        );
      }
      if (existing.isDemo === true) {
        throw new BowerError(
          "DEMO_ASSET_READONLY_FOR_AI",
          `Demo inspiration "${existing.id}" cannot accept AI analysis`,
          { id: existing.id },
        );
      }
      if (!existing.instanceUid || existing.instanceUid !== input.expectedInstanceUid) {
        throw new BowerError(
          "ENTITY_INSTANCE_MISMATCH",
          `Inspiration "${existing.id}" instanceUid mismatch`,
          {
            id: existing.id,
            expectedInstanceUid: input.expectedInstanceUid,
            actualInstanceUid: existing.instanceUid ?? null,
          },
        );
      }

      ctx.needsReconcile = true;
      const mergedTags = input.mergeSuggestedTags
        ? [...new Set([...existing.tags, ...input.aiAnalysis.suggestedTags])]
        : existing.tags;
      const mergedDimensions = input.mergeSuggestedDimensions
        ? [...new Set([...(existing.dimensions ?? []), ...input.aiAnalysis.suggestedDimensions])]
        : existing.dimensions;

      const next = InspirationMetaSchema.parse({
        ...existing,
        tags: mergedTags,
        dimensions:
          mergedDimensions && mergedDimensions.length > 0 ? mergedDimensions : existing.dimensions,
        aiAnalysis: input.aiAnalysis,
        updatedAt: new Date().toISOString(),
      });

      const metaPath = assertSafeDirectChildEntry(
        ctx.vaultDir,
        ["inspirations", "meta"],
        `${next.id}.json`,
      );
      await writeJsonAtomic(metaPath, next, { rootDir: ctx.vaultDir });
      await ctx.indexManager.syncInspirationFile(next, metaPath);
      ctx.needsReconcile = false;

      this.emitVaultEvent(ctx, {
        type: "inspiration:updated",
        ...this.createEventBase(ctx),
        inspiration: next,
      });
      return next;
    });
  }

  async deleteInspiration(options: {
    id: string;
    collectGarbage?: boolean;
  }): Promise<{ deletedId: string; removedBlobCount: number }> {
    const safeId = assertSafeId(options.id, "inspirationId");
    return this.runWriteWithContextLock(async (ctx) => {
      const metaPath = assertSafeDirectChildEntry(
        ctx.vaultDir,
        ["inspirations", "meta"],
        `${safeId}.json`,
      );
      ctx.needsReconcile = true;
      const removed = await removeFileIfExists(metaPath);
      if (!removed) {
        ctx.needsReconcile = false;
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

      ctx.needsReconcile = false;
      this.emitVaultEvent(ctx, {
        type: "inspiration:deleted",
        ...this.createEventBase(ctx),
        id: safeId,
      });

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
    return this.runWriteWithContextLock(async (ctx) => {
      ctx.needsReconcile = true;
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
      ctx.needsReconcile = false;

      this.emitVaultEvent(ctx, {
        type: "board:upserted",
        ...this.createEventBase(ctx),
        board,
      });
      return board;
    });
  }

  /**
   * Removes a board idempotently: validates SSOT has no conflict copies, patches formal
   * inspiration files (`boardSlugs` + `updatedAt` only), and deletes `boards/<slug>.json` last.
   */
  async deleteBoard(slug: string): Promise<{ deletedSlug: string }> {
    const safeSlug = assertSafeSlug(slug, "boardSlug");
    return this.runWriteWithContextLock(async (ctx) => {
      const boardPath = assertSafeDirectChildEntry(ctx.vaultDir, "boards", `${safeSlug}.json`);
      if (!fs.existsSync(boardPath)) {
        throw new BowerError("BOARD_NOT_FOUND", `Board not found: ${safeSlug}`, {
          slug: safeSlug,
        });
      }

      await this.readAllBoardsFromSsot(ctx.vaultDir);
      const allInspirations = await this.readAllInspirationsFromSsot(ctx.vaultDir);
      ctx.needsReconcile = true;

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
      ctx.needsReconcile = false;

      this.emitVaultEvent(ctx, {
        type: "board:deleted",
        ...this.createEventBase(ctx),
        slug: safeSlug,
      });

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
      if (input.session) {
        this.assertSessionMatches(ctx, input.session);
      }
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
      }

      const existing = await this.getTasteOnContext(ctx, input.slug);
      if (input.createOnly && existing) {
        throw new BowerError(
          "VERSION_CONFLICT",
          `Taste "${input.slug}" already exists; createOnly refused overwrite`,
          {
            slug: input.slug,
            createOnly: true,
            actualVersion: existing.manifest.version,
          },
        );
      }
      if (
        existing &&
        input.expectedInstanceUid &&
        existing.manifest.instanceUid !== input.expectedInstanceUid
      ) {
        throw new BowerError(
          "ENTITY_INSTANCE_MISMATCH",
          `Taste "${input.slug}" instanceUid mismatch`,
          {
            slug: input.slug,
            expectedInstanceUid: input.expectedInstanceUid,
            actualInstanceUid: existing.manifest.instanceUid ?? null,
          },
        );
      }
      if (
        existing &&
        input.expectedVersion !== undefined &&
        existing.manifest.version !== input.expectedVersion
      ) {
        throw new BowerError("VERSION_CONFLICT", `Taste "${input.slug}" version conflict`, {
          slug: input.slug,
          expectedVersion: input.expectedVersion,
          actualVersion: existing.manifest.version,
        });
      }

      ctx.needsReconcile = true;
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
        instanceUid: existing?.manifest.instanceUid ?? crypto.randomUUID(),
        name: input.name,
        summary: input.summary,
        sourceInspirationIds: [...new Set(input.sourceInspirationIds)],
        tags: [...new Set(input.tags)],
        isDemo: input.isDemo ?? existing?.manifest.isDemo,
        swatchOverrides: input.swatchOverrides ?? existing?.manifest.swatchOverrides,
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
      ctx.needsReconcile = false;

      this.emitVaultEvent(ctx, {
        type: "taste:upserted",
        ...this.createEventBase(ctx),
        taste: manifest,
      });

      return { manifest, tokens, designMd };
    });
  }

  /**
   * [B3] Applies an AI taste distillation proposal with strict session, demo-readonly,
   * `instanceUid`, and optimistic `version` locking.
   */
  async applyTasteAiProposal(rawInput: ApplyTasteAiProposalInput): Promise<TasteDetail> {
    const input = ApplyTasteAiProposalInputSchema.parse(rawInput);
    return this.runWithContextLock(async (ctx) => {
      this.assertSessionMatches(ctx, input.session);
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
      }

      const existing = await this.getTasteOnContext(ctx, input.slug);
      if (!existing) {
        throw new BowerError("TASTE_NOT_FOUND", `Taste not found: ${input.slug}`, {
          slug: input.slug,
        });
      }
      if (existing.manifest.isDemo === true) {
        throw new BowerError(
          "DEMO_ASSET_READONLY_FOR_AI",
          `Demo taste "${input.slug}" cannot accept AI proposals`,
          { slug: input.slug },
        );
      }
      if (
        !existing.manifest.instanceUid ||
        existing.manifest.instanceUid !== input.expectedInstanceUid
      ) {
        throw new BowerError(
          "ENTITY_INSTANCE_MISMATCH",
          `Taste "${input.slug}" instanceUid mismatch`,
          {
            slug: input.slug,
            expectedInstanceUid: input.expectedInstanceUid,
            actualInstanceUid: existing.manifest.instanceUid ?? null,
          },
        );
      }
      if (existing.manifest.version !== input.expectedVersion) {
        throw new BowerError("VERSION_CONFLICT", `Taste "${input.slug}" version conflict`, {
          slug: input.slug,
          expectedVersion: input.expectedVersion,
          actualVersion: existing.manifest.version,
        });
      }

      ctx.needsReconcile = true;
      const now = new Date().toISOString();
      const tasteDir = assertSafeDirectChildEntry(ctx.vaultDir, "tastes", input.slug);
      const snapshotPath = assertNoSymlinkAlongSegments(tasteDir, [
        "history",
        `${formatHistoryTimestamp(now)}.json`,
      ]);
      await writeJsonAtomic(snapshotPath, existing.tokens, { rootDir: ctx.vaultDir });

      const nextManifest = TasteManifestSchema.parse({
        slug: existing.manifest.slug,
        instanceUid: existing.manifest.instanceUid,
        name: input.patch.name ?? existing.manifest.name,
        summary: input.patch.summary ?? existing.manifest.summary,
        sourceInspirationIds:
          input.patch.sourceInspirationIds !== undefined
            ? [...new Set(input.patch.sourceInspirationIds)]
            : existing.manifest.sourceInspirationIds,
        tags:
          input.patch.tags !== undefined ? [...new Set(input.patch.tags)] : existing.manifest.tags,
        isDemo: existing.manifest.isDemo,
        swatchOverrides:
          input.patch.swatchOverrides === null
            ? undefined
            : (input.patch.swatchOverrides ?? existing.manifest.swatchOverrides),
        version: existing.manifest.version + 1,
        createdAt: existing.manifest.createdAt,
        updatedAt: now,
      });

      const nextTokens = DesignTokensDtcgSchema.parse(input.patch.tokens);
      let designMd = renderTasteDesignMd(
        nextManifest,
        nextTokens,
        existing.designMd,
        input.patch.customNotes,
      );
      if (input.patch.personalDo !== undefined || input.patch.personalDont !== undefined) {
        designMd = updatePersonalRulesInDesignMd(designMd, {
          doRules: input.patch.personalDo ?? [],
          dontRules: input.patch.personalDont ?? [],
        });
      }

      const manifestPath = assertNoSymlinkAlongSegments(tasteDir, ["manifest.json"]);
      const tokensPath = assertNoSymlinkAlongSegments(tasteDir, ["tokens.json"]);
      const designMdPath = assertNoSymlinkAlongSegments(tasteDir, ["DESIGN.md"]);

      await writeJsonAtomic(manifestPath, nextManifest, { rootDir: ctx.vaultDir });
      await writeJsonAtomic(tokensPath, nextTokens, { rootDir: ctx.vaultDir });
      await writeFileAtomic(designMdPath, designMd, { rootDir: ctx.vaultDir });
      await ctx.indexManager.syncTasteFile(nextManifest, manifestPath);
      ctx.needsReconcile = false;

      this.emitVaultEvent(ctx, {
        type: "taste:upserted",
        ...this.createEventBase(ctx),
        taste: nextManifest,
      });

      return { manifest: nextManifest, tokens: nextTokens, designMd };
    });
  }

  async deleteTaste(slug: string): Promise<{ deletedSlug: string }> {
    const safeSlug = assertSafeSlug(slug, "tasteSlug");
    return this.runWriteWithContextLock(async (ctx) => {
      const tasteDir = assertSafeDirectChildEntry(ctx.vaultDir, "tastes", safeSlug);
      if (!fs.existsSync(tasteDir)) {
        throw new BowerError("TASTE_NOT_FOUND", `Taste not found: ${safeSlug}`, {
          slug: safeSlug,
        });
      }
      assertNotSymlinkDirectory(tasteDir);
      ctx.needsReconcile = true;
      await fsp.rm(tasteDir, { recursive: true, force: false });
      ctx.indexManager.removeTaste(safeSlug);
      ctx.needsReconcile = false;

      this.emitVaultEvent(ctx, {
        type: "taste:deleted",
        ...this.createEventBase(ctx),
        slug: safeSlug,
      });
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
    return this.runWriteWithContextLock(async (ctx) => {
      ctx.needsReconcile = true;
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
        isDemo: input.isDemo ?? existing?.meta.isDemo,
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
      ctx.needsReconcile = false;

      this.emitVaultEvent(ctx, {
        type: "component:upserted",
        ...this.createEventBase(ctx),
        component: meta,
      });

      return { meta, code: normalizedCode };
    });
  }

  async deleteComponent(slug: string): Promise<{ deletedSlug: string }> {
    const safeSlug = assertSafeSlug(slug, "componentSlug");
    return this.runWriteWithContextLock(async (ctx) => {
      const componentDir = assertSafeDirectChildEntry(ctx.vaultDir, "components", safeSlug);
      if (!fs.existsSync(componentDir)) {
        throw new BowerError("COMPONENT_NOT_FOUND", `Component not found: ${safeSlug}`, {
          slug: safeSlug,
        });
      }
      assertNotSymlinkDirectory(componentDir);
      ctx.needsReconcile = true;
      await fsp.rm(componentDir, { recursive: true, force: false });
      ctx.indexManager.removeComponent(safeSlug);
      ctx.needsReconcile = false;

      this.emitVaultEvent(ctx, {
        type: "component:deleted",
        ...this.createEventBase(ctx),
        slug: safeSlug,
      });
      return { deletedSlug: safeSlug };
    });
  }

  /**
   * [B5] Removes verified `isDemo === true` demo entities idempotently:
   * 1. Validates SSOT without conflict copies and resolves verified `isDemo === true` entities
   * 2. Persists `vault.json` with `starterDemoSeeded: true` FIRST
   * 3. Unbinds verified demo board slugs from personal inspirations and writes them BEFORE deleting demo entities
   * 4. Deletes verified `isDemo === true` inspirations, tastes, and components
   * 5. Runs ref-counted GC (preserving blobs shared with personal inspirations)
   * 6. Deletes verified `isDemo === true` board files LAST, then increments `demoOpGen`
   */
  async clearDemoBoard(rawInput: ClearDemoBoardInput): Promise<ClearDemoBoardResult> {
    const input = ClearDemoBoardInputSchema.parse(rawInput);
    return this.runWithContextLock(async (ctx) => {
      this.assertSessionMatches(ctx, input.session);
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
      }
      const allBoards = await this.readAllBoardsFromSsot(ctx.vaultDir);
      const allInspirations = await this.readAllInspirationsFromSsot(ctx.vaultDir);
      const allTastes = await this.readAllTastesFromSsot(ctx.vaultDir);
      const allComponents = await this.readAllComponentsFromSsot(ctx.vaultDir);

      const demoBoards = allBoards.filter((board) => board.isDemo === true);
      const demoBoardSlugSet = new Set(demoBoards.map((board) => board.slug));
      const demoInspirations = allInspirations.filter((insp) => insp.isDemo === true);
      const demoTastes = allTastes.filter((taste) => taste.isDemo === true);
      const demoComponents = allComponents.filter((comp) => comp.isDemo === true);

      ctx.needsReconcile = true;

      if (ctx.manifest.starterDemoSeeded !== true) {
        await this.persistVaultManifestOnContext(ctx, {
          ...ctx.manifest,
          starterDemoSeeded: true,
          updatedAt: new Date().toISOString(),
        });
      }

      // 1. Scrub verified demo board slugs from non-demo personal inspirations first.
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

      // 2. Delete verified `isDemo === true` inspirations before deleting demo board markers.
      const removedInspirationIds: string[] = [];
      let demoDeleteIndex = 0;
      for (const insp of demoInspirations) {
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

      // 3. Delete verified `isDemo === true` tastes and components.
      const removedTasteSlugs: string[] = [];
      for (const taste of demoTastes) {
        const tasteDir = assertSafeDirectChildEntry(ctx.vaultDir, "tastes", taste.slug);
        if (fs.existsSync(tasteDir)) {
          assertNotSymlinkDirectory(tasteDir);
          await fsp.rm(tasteDir, { recursive: true, force: false });
        }
        ctx.indexManager.removeTaste(taste.slug);
        removedTasteSlugs.push(taste.slug);
      }

      const removedComponentSlugs: string[] = [];
      for (const comp of demoComponents) {
        const compDir = assertSafeDirectChildEntry(ctx.vaultDir, "components", comp.slug);
        if (fs.existsSync(compDir)) {
          assertNotSymlinkDirectory(compDir);
          await fsp.rm(compDir, { recursive: true, force: false });
        }
        ctx.indexManager.removeComponent(comp.slug);
        removedComponentSlugs.push(comp.slug);
      }

      // 4. Recompute CAS refcounts and GC only unreferenced blobs (shared blobs preserved).
      const gc = await ctx.casStore.collectGarbage({ cacheDir: ctx.cacheDir });

      // 5. Reconcile if any deleted demo inspiration or stale demo board ref remained in index.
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

      // 6. Finally remove verified `isDemo === true` board files and index rows.
      const removedBoardSlugs: string[] = [];
      for (const board of demoBoards) {
        const boardPath = assertSafeDirectChildEntry(ctx.vaultDir, "boards", `${board.slug}.json`);
        await removeFileIfExists(boardPath);
        ctx.indexManager.removeBoard(board.slug);
        removedBoardSlugs.push(board.slug);
      }

      ctx.demoOpGen += 1;
      ctx.needsReconcile = false;

      const eventBase = this.createEventBase(ctx);
      for (const id of removedInspirationIds) {
        this.emitVaultEvent(ctx, { type: "inspiration:deleted", ...eventBase, id });
      }
      for (const slug of removedTasteSlugs) {
        this.emitVaultEvent(ctx, { type: "taste:deleted", ...eventBase, slug });
      }
      for (const slug of removedComponentSlugs) {
        this.emitVaultEvent(ctx, { type: "component:deleted", ...eventBase, slug });
      }
      for (const slug of removedBoardSlugs) {
        this.emitVaultEvent(ctx, { type: "board:deleted", ...eventBase, slug });
      }

      const clearedCount =
        removedBoardSlugs.length +
        removedInspirationIds.length +
        removedTasteSlugs.length +
        removedComponentSlugs.length;

      return {
        removedBoardSlugs,
        removedInspirationIds,
        removedTasteSlugs,
        removedComponentSlugs,
        removedBlobCount: gc.removedBlobCount,
        clearedCount,
        vaultInstanceKey: ctx.vaultInstanceKey,
        vaultEpoch: ctx.vaultEpoch,
        clearGeneration: ctx.demoOpGen,
      };
    });
  }

  /**
   * [B5] Restores the starter demo collection if none of the fixed starter seed targets are
   * occupied by user-created (`isDemo !== true`) assets. Supports Undo session + clearGeneration checks.
   */
  async restoreDemoBoard(
    rawInput: RestoreDemoBoardInput,
    options?: { demoImages?: StarterDemoImagesMap },
  ): Promise<RestoreDemoBoardResult> {
    const input = RestoreDemoBoardInputSchema.parse(rawInput);
    return this.runWithContextLock(async (ctx) => {
      this.assertSessionMatches(ctx, input.expectedSession);
      if (
        input.expectedClearGeneration !== undefined &&
        input.expectedClearGeneration !== ctx.demoOpGen
      ) {
        throw new BowerError(
          "VAULT_TARGET_MISMATCH",
          "Undo restore generation does not match current Vault demo state",
          {
            expectedClearGeneration: input.expectedClearGeneration,
            actualClearGeneration: ctx.demoOpGen,
          },
        );
      }
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
      }

      const occupiedTargets = await this.collectOccupiedDemoSeedTargets(ctx);
      if (occupiedTargets.length > 0) {
        return {
          restored: false,
          skippedReason: "DEMO_SEED_OCCUPIED",
          occupiedTargets,
          vaultInstanceKey: ctx.vaultInstanceKey,
          vaultEpoch: ctx.vaultEpoch,
          clearGeneration: ctx.demoOpGen,
        };
      }

      ctx.needsReconcile = true;
      await this.persistVaultManifestOnContext(ctx, {
        ...ctx.manifest,
        starterDemoSeeded: true,
        updatedAt: new Date().toISOString(),
      });
      const restored = await this.writeStarterDemoAssetsOnContext(ctx, options?.demoImages);
      ctx.demoOpGen += 1;
      ctx.needsReconcile = false;

      return {
        restored: true,
        ...restored,
        vaultInstanceKey: ctx.vaultInstanceKey,
        vaultEpoch: ctx.vaultEpoch,
        clearGeneration: ctx.demoOpGen,
      };
    });
  }

  resolveBlobFile(
    sha256: string,
    expectedSession?: VaultSessionRef,
  ): { absPath: string; mimeType: ImageMimeType; ext: ImageExt } {
    const ctx = this.requireActiveContext();
    if (expectedSession) {
      this.assertSessionMatches(ctx, expectedSession);
    }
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
