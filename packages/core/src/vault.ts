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
import {
  readJsonFile,
  removeFileIfExists,
  resolveSafeVaultPath,
  writeFileAtomic,
  writeJsonAtomic,
} from "./atomic-fs.js";
import { assertCacheOutsideVault, resolveVaultCacheDir } from "./cache-paths.js";
import { CasStore, mimeTypeFromExt } from "./cas-store.js";
import { SqliteIndexManager } from "./sqlite-index.js";
import { ensureThumbForBlob, inspectAndGenerateThumb } from "./thumbnails.js";

export interface OpenVaultOptions {
  createIfMissing?: boolean;
  name?: string;
}

export interface VaultManagerOptions {
  cacheRootOverride?: string;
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

/**
 * Coordinates Vault SSOT files, CAS blobs, OS-external thumbnails, and SQLite index.
 */
export class VaultManager {
  private readonly options: VaultManagerOptions;
  private vaultDir: string | null = null;
  private cacheDir: string | null = null;
  private manifest: VaultManifest | null = null;
  private casStore: CasStore | null = null;
  private indexManager: SqliteIndexManager | null = null;

  constructor(options?: VaultManagerOptions) {
    this.options = options ?? {};
  }

  private requireOpen(): {
    vaultDir: string;
    cacheDir: string;
    manifest: VaultManifest;
    casStore: CasStore;
    indexManager: SqliteIndexManager;
  } {
    if (
      !this.vaultDir ||
      !this.cacheDir ||
      !this.manifest ||
      !this.casStore ||
      !this.indexManager
    ) {
      throw new BowerError("VAULT_NOT_OPEN", "No Vault is currently open");
    }
    return {
      vaultDir: this.vaultDir,
      cacheDir: this.cacheDir,
      manifest: this.manifest,
      casStore: this.casStore,
      indexManager: this.indexManager,
    };
  }

  private async readAllInspirationsFromSsot(vaultDir: string): Promise<InspirationMeta[]> {
    const metaDir = resolveSafeVaultPath(vaultDir, "inspirations", "meta");
    if (!fs.existsSync(metaDir)) {
      return [];
    }
    const entries = await fsp.readdir(metaDir, { withFileTypes: true });
    const items: InspirationMeta[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) {
        continue;
      }
      const absPath = resolveSafeVaultPath(vaultDir, "inspirations", "meta", entry.name);
      items.push(InspirationMetaSchema.parse(await readJsonFile(absPath)));
    }
    return items;
  }

  private async readAllBoardsFromSsot(vaultDir: string): Promise<BoardEntity[]> {
    const boardsDir = resolveSafeVaultPath(vaultDir, "boards");
    if (!fs.existsSync(boardsDir)) {
      return [];
    }
    const entries = await fsp.readdir(boardsDir, { withFileTypes: true });
    const boards: BoardEntity[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) {
        continue;
      }
      const absPath = resolveSafeVaultPath(vaultDir, "boards", entry.name);
      boards.push(BoardEntitySchema.parse(await readJsonFile(absPath)));
    }
    return boards;
  }

  async open(vaultDir: string, openOptions?: OpenVaultOptions): Promise<VaultStatus> {
    const resolvedVault = path.resolve(vaultDir);
    const createIfMissing = openOptions?.createIfMissing ?? true;

    this.close();

    await fsp.mkdir(resolvedVault, { recursive: true });
    await Promise.all([
      fsp.mkdir(resolveSafeVaultPath(resolvedVault, "inspirations", "blobs"), { recursive: true }),
      fsp.mkdir(resolveSafeVaultPath(resolvedVault, "inspirations", "meta"), { recursive: true }),
      fsp.mkdir(resolveSafeVaultPath(resolvedVault, "boards"), { recursive: true }),
      fsp.mkdir(resolveSafeVaultPath(resolvedVault, "tastes"), { recursive: true }),
      fsp.mkdir(resolveSafeVaultPath(resolvedVault, "components"), { recursive: true }),
    ]);

    const manifestPath = resolveSafeVaultPath(resolvedVault, "vault.json");
    let manifest: VaultManifest;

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
      await writeJsonAtomic(manifestPath, manifest);
    } else {
      throw new BowerError("VAULT_INVALID", `vault.json not found in ${resolvedVault}`, {
        vaultDir: resolvedVault,
      });
    }

    const cacheDir = resolveVaultCacheDir(manifest.vaultId, {
      cacheRootOverride: this.options.cacheRootOverride,
    });
    assertCacheOutsideVault(resolvedVault, cacheDir);

    const casStore = new CasStore(resolvedVault);
    const indexManager = new SqliteIndexManager(resolvedVault, cacheDir);
    indexManager.open();
    await indexManager.reconcileFromVault();

    this.vaultDir = resolvedVault;
    this.cacheDir = cacheDir;
    this.manifest = manifest;
    this.casStore = casStore;
    this.indexManager = indexManager;

    return this.getStatus();
  }

  close(): void {
    if (this.indexManager) {
      this.indexManager.close();
      this.indexManager = null;
    }
    this.vaultDir = null;
    this.cacheDir = null;
    this.manifest = null;
    this.casStore = null;
  }

  getStatus(): VaultStatus {
    if (!this.vaultDir || !this.cacheDir || !this.manifest || !this.indexManager) {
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
      vaultDir: this.vaultDir,
      cacheDir: this.cacheDir,
      indexDbPath: this.indexManager.dbPath,
      manifest: this.manifest,
      counts: this.indexManager.getCounts(),
      lastReconciledAt: this.indexManager.getLastReconciledAt(),
    };
  }

  getIndexJournalMode(): string | null {
    return this.indexManager ? this.indexManager.getJournalMode() : null;
  }

  async rebuildIndex(): Promise<RebuildIndexResult> {
    const { indexManager } = this.requireOpen();
    const start = performance.now();
    const { rebuiltAt, counts } = await indexManager.rebuildFromVault();
    const durationMs = Math.round((performance.now() - start) * 100) / 100;
    return {
      rebuiltAt,
      durationMs,
      counts,
    };
  }

  listInspirations(query?: ListInspirationsQuery): InspirationMeta[] {
    const { indexManager } = this.requireOpen();
    return indexManager.listInspirations(query);
  }

  searchInspirations(input: SearchInspirationsInput): InspirationMeta[] {
    const { indexManager } = this.requireOpen();
    return indexManager.searchInspirations(input);
  }

  async getInspiration(id: string): Promise<InspirationMeta | null> {
    const { vaultDir } = this.requireOpen();
    const safeId = assertSafeId(id, "inspirationId");
    const metaPath = resolveSafeVaultPath(vaultDir, "inspirations", "meta", `${safeId}.json`);
    if (!fs.existsSync(metaPath)) {
      return null;
    }
    const raw = await readJsonFile(metaPath);
    return InspirationMetaSchema.parse(raw);
  }

  async importImage(rawInput: ImportImageInput): Promise<ImportImageResult> {
    const { vaultDir, cacheDir, casStore, indexManager } = this.requireOpen();
    const input = ImportImageInputSchema.parse(rawInput);

    let bytes: Uint8Array;
    let derivedName = input.fileName;
    if (input.filePath) {
      const resolvedFile = path.resolve(input.filePath);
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

    const stored = await casStore.putBlob(bytes);
    const thumbResult = await inspectAndGenerateThumb({
      source: stored.absPath,
      sha256: stored.sha256,
      vaultDir,
      cacheDir,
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

    const metaPath = resolveSafeVaultPath(vaultDir, "inspirations", "meta", `${id}.json`);
    await writeJsonAtomic(metaPath, meta);
    await indexManager.syncInspirationFile(meta, metaPath);

    return {
      inspiration: meta,
      deduplicated: stored.deduplicated,
      thumbGenerated: thumbResult.generated,
    };
  }

  async updateInspiration(rawInput: UpdateInspirationInput): Promise<InspirationMeta> {
    const { vaultDir, indexManager } = this.requireOpen();
    const input = UpdateInspirationInputSchema.parse(rawInput);
    const existing = await this.getInspiration(input.id);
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

    const metaPath = resolveSafeVaultPath(vaultDir, "inspirations", "meta", `${next.id}.json`);
    await writeJsonAtomic(metaPath, next);
    await indexManager.syncInspirationFile(next, metaPath);
    return next;
  }

  async deleteInspiration(options: {
    id: string;
    collectGarbage?: boolean;
  }): Promise<{ deletedId: string; removedBlobCount: number }> {
    const { vaultDir, cacheDir, casStore, indexManager } = this.requireOpen();
    const safeId = assertSafeId(options.id, "inspirationId");
    const metaPath = resolveSafeVaultPath(vaultDir, "inspirations", "meta", `${safeId}.json`);
    const removed = await removeFileIfExists(metaPath);
    if (!removed) {
      throw new BowerError("INSPIRATION_NOT_FOUND", `Inspiration not found: ${safeId}`, {
        id: safeId,
      });
    }

    indexManager.removeInspiration(safeId);

    let removedBlobCount = 0;
    if (options.collectGarbage ?? true) {
      const gc = await casStore.collectGarbage({ cacheDir });
      removedBlobCount = gc.removedBlobCount;
    }

    return {
      deletedId: safeId,
      removedBlobCount,
    };
  }

  listBoards(): BoardEntity[] {
    const { indexManager } = this.requireOpen();
    return indexManager.listBoards();
  }

  async getBoard(slug: string): Promise<BoardEntity | null> {
    const { vaultDir } = this.requireOpen();
    const safeSlug = assertSafeSlug(slug, "boardSlug");
    const boardPath = resolveSafeVaultPath(vaultDir, "boards", `${safeSlug}.json`);
    if (!fs.existsSync(boardPath)) {
      return null;
    }
    return BoardEntitySchema.parse(await readJsonFile(boardPath));
  }

  async upsertBoard(rawInput: UpsertBoardInput): Promise<BoardEntity> {
    const { vaultDir, indexManager } = this.requireOpen();
    const input = UpsertBoardInputSchema.parse(rawInput);
    const existing = await this.getBoard(input.slug);
    const now = new Date().toISOString();

    const board = BoardEntitySchema.parse({
      slug: input.slug,
      name: input.name,
      description: input.description ?? existing?.description,
      isDemo: input.isDemo ?? existing?.isDemo,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });

    const boardPath = resolveSafeVaultPath(vaultDir, "boards", `${board.slug}.json`);
    await writeJsonAtomic(boardPath, board);
    await indexManager.syncBoardFile(board, boardPath);
    return board;
  }

  async deleteBoard(slug: string): Promise<{ deletedSlug: string }> {
    const { vaultDir, indexManager } = this.requireOpen();
    const safeSlug = assertSafeSlug(slug, "boardSlug");
    const boardPath = resolveSafeVaultPath(vaultDir, "boards", `${safeSlug}.json`);
    const removed = await removeFileIfExists(boardPath);
    if (!removed) {
      throw new BowerError("BOARD_NOT_FOUND", `Board not found: ${safeSlug}`, {
        slug: safeSlug,
      });
    }

    indexManager.removeBoard(safeSlug);

    // Scan full SSOT rather than paginated index queries so >500-item vaults never retain stale boardSlugs.
    const allInspirations = await this.readAllInspirationsFromSsot(vaultDir);
    for (const insp of allInspirations) {
      if (!insp.boardSlugs.includes(safeSlug)) {
        continue;
      }
      await this.updateInspiration({
        id: insp.id,
        boardSlugs: insp.boardSlugs.filter((item) => item !== safeSlug),
      });
    }

    return { deletedSlug: safeSlug };
  }

  listTastes(): TasteManifest[] {
    const { indexManager } = this.requireOpen();
    return indexManager.listTastes();
  }

  async getTaste(slug: string): Promise<TasteDetail | null> {
    const { vaultDir } = this.requireOpen();
    const safeSlug = assertSafeSlug(slug, "tasteSlug");
    const manifestPath = resolveSafeVaultPath(vaultDir, "tastes", safeSlug, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
      return null;
    }

    const tokensPath = resolveSafeVaultPath(vaultDir, "tastes", safeSlug, "tokens.json");
    const designMdPath = resolveSafeVaultPath(vaultDir, "tastes", safeSlug, "DESIGN.md");
    const manifest = TasteManifestSchema.parse(await readJsonFile(manifestPath));
    const tokens = DesignTokensDtcgSchema.parse(await readJsonFile(tokensPath));
    const designMd = fs.existsSync(designMdPath)
      ? await fsp.readFile(designMdPath, "utf8")
      : renderTasteDesignMd(manifest, tokens);

    return { manifest, tokens, designMd };
  }

  async upsertTaste(rawInput: UpsertTasteInput): Promise<TasteDetail> {
    const { vaultDir, indexManager } = this.requireOpen();
    const input = UpsertTasteInputSchema.parse(rawInput);
    const existing = await this.getTaste(input.slug);
    const now = new Date().toISOString();

    if (existing) {
      const snapshotPath = resolveSafeVaultPath(
        vaultDir,
        "tastes",
        input.slug,
        "history",
        `${formatHistoryTimestamp(now)}.json`,
      );
      await writeJsonAtomic(snapshotPath, existing.tokens);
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

    const manifestPath = resolveSafeVaultPath(vaultDir, "tastes", manifest.slug, "manifest.json");
    const tokensPath = resolveSafeVaultPath(vaultDir, "tastes", manifest.slug, "tokens.json");
    const designMdPath = resolveSafeVaultPath(vaultDir, "tastes", manifest.slug, "DESIGN.md");

    await writeJsonAtomic(manifestPath, manifest);
    await writeJsonAtomic(tokensPath, tokens);
    await writeFileAtomic(designMdPath, designMd);
    await indexManager.syncTasteFile(manifest, manifestPath);

    return { manifest, tokens, designMd };
  }

  async deleteTaste(slug: string): Promise<{ deletedSlug: string }> {
    const { vaultDir, indexManager } = this.requireOpen();
    const safeSlug = assertSafeSlug(slug, "tasteSlug");
    const tasteDir = resolveSafeVaultPath(vaultDir, "tastes", safeSlug);
    if (!fs.existsSync(tasteDir)) {
      throw new BowerError("TASTE_NOT_FOUND", `Taste not found: ${safeSlug}`, {
        slug: safeSlug,
      });
    }
    await fsp.rm(tasteDir, { recursive: true, force: true });
    indexManager.removeTaste(safeSlug);
    return { deletedSlug: safeSlug };
  }

  listComponents(): ComponentMeta[] {
    const { indexManager } = this.requireOpen();
    return indexManager.listComponents();
  }

  async getComponent(slug: string): Promise<ComponentDetail | null> {
    const { vaultDir } = this.requireOpen();
    const safeSlug = assertSafeSlug(slug, "componentSlug");
    const metaPath = resolveSafeVaultPath(vaultDir, "components", safeSlug, "meta.json");
    if (!fs.existsSync(metaPath)) {
      return null;
    }

    const codePath = resolveSafeVaultPath(vaultDir, "components", safeSlug, "Component.tsx");
    const meta = ComponentMetaSchema.parse(await readJsonFile(metaPath));
    const code = fs.existsSync(codePath) ? await fsp.readFile(codePath, "utf8") : "";
    return { meta, code };
  }

  async upsertComponent(rawInput: UpsertComponentInput): Promise<ComponentDetail> {
    const { vaultDir, indexManager } = this.requireOpen();
    const input = UpsertComponentInputSchema.parse(rawInput);
    const existing = await this.getComponent(input.slug);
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

    const metaPath = resolveSafeVaultPath(vaultDir, "components", meta.slug, "meta.json");
    const codePath = resolveSafeVaultPath(vaultDir, "components", meta.slug, "Component.tsx");
    const normalizedCode = ensureEndsWithNewline(input.code);

    await writeJsonAtomic(metaPath, meta);
    await writeFileAtomic(codePath, normalizedCode);
    await indexManager.syncComponentFile(meta, metaPath);

    return { meta, code: normalizedCode };
  }

  async deleteComponent(slug: string): Promise<{ deletedSlug: string }> {
    const { vaultDir, indexManager } = this.requireOpen();
    const safeSlug = assertSafeSlug(slug, "componentSlug");
    const componentDir = resolveSafeVaultPath(vaultDir, "components", safeSlug);
    if (!fs.existsSync(componentDir)) {
      throw new BowerError("COMPONENT_NOT_FOUND", `Component not found: ${safeSlug}`, {
        slug: safeSlug,
      });
    }
    await fsp.rm(componentDir, { recursive: true, force: true });
    indexManager.removeComponent(safeSlug);
    return { deletedSlug: safeSlug };
  }

  /**
   * Removes demo boards and demo inspirations, scrubs stale board references, and runs CAS GC.
   */
  async clearDemoBoard(): Promise<ClearDemoBoardResult> {
    const { vaultDir, cacheDir, casStore, indexManager } = this.requireOpen();

    const demoBoards = (await this.readAllBoardsFromSsot(vaultDir)).filter(
      (board) => board.isDemo === true,
    );
    const removedBoardSlugs: string[] = [];
    for (const board of demoBoards) {
      const boardPath = resolveSafeVaultPath(vaultDir, "boards", `${board.slug}.json`);
      await removeFileIfExists(boardPath);
      indexManager.removeBoard(board.slug);
      removedBoardSlugs.push(board.slug);
    }

    // Scan full SSOT rather than paginated index queries so >500-item vaults clean every demo record.
    const allInspirations = await this.readAllInspirationsFromSsot(vaultDir);
    const removedInspirationIds: string[] = [];
    const demoBoardSlugSet = new Set(removedBoardSlugs);

    for (const insp of allInspirations) {
      if (insp.isDemo === true) {
        const metaPath = resolveSafeVaultPath(vaultDir, "inspirations", "meta", `${insp.id}.json`);
        await removeFileIfExists(metaPath);
        indexManager.removeInspiration(insp.id);
        removedInspirationIds.push(insp.id);
      } else if (
        demoBoardSlugSet.size > 0 &&
        insp.boardSlugs.some((slug) => demoBoardSlugSet.has(slug))
      ) {
        await this.updateInspiration({
          id: insp.id,
          boardSlugs: insp.boardSlugs.filter((slug) => !demoBoardSlugSet.has(slug)),
        });
      }
    }

    const gc = await casStore.collectGarbage({ cacheDir });
    return {
      removedBoardSlugs,
      removedInspirationIds,
      removedBlobCount: gc.removedBlobCount,
    };
  }

  resolveBlobFile(sha256: string): { absPath: string; mimeType: ImageMimeType; ext: ImageExt } {
    const { casStore } = this.requireOpen();
    const safeSha = assertSha256Hex(sha256, "blobSha256");
    const found = casStore.findBlobBySha256(safeSha);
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
    const { vaultDir, cacheDir, casStore } = this.requireOpen();
    const safeSha = assertSha256Hex(sha256, "thumbSha256");
    const found = casStore.findBlobBySha256(safeSha);
    if (!found) {
      throw new BowerError("BLOB_NOT_FOUND", `Blob not found for thumb: ${safeSha}`, {
        sha256: safeSha,
      });
    }
    return ensureThumbForBlob({
      vaultDir,
      cacheDir,
      blobAbsPath: found.absPath,
      sha256: safeSha,
    });
  }
}
