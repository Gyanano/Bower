import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type BoardEntity,
  BoardEntitySchema,
  BowerError,
  type ClipReceipt,
  ClipReceiptSchema,
  type ColorFilteredInspirationItem,
  type ComponentMeta,
  ComponentMetaSchema,
  type FilterInspirationsByColorInput,
  FilterInspirationsByColorInputSchema,
  type InspirationMeta,
  InspirationMetaSchema,
  type ListInspirationsQuery,
  ListInspirationsQuerySchema,
  oklabDistanceSquared,
  oklchToOklab,
  parseColorToOklch,
  type SearchInspirationsInput,
  SearchInspirationsInputSchema,
  type TasteManifest,
  TasteManifestSchema,
  tryParseColorToOklch,
  type VaultCounts,
} from "@bower/shared";
import { readJsonFile } from "./atomic-fs.js";
import { assertCacheOutsideVault, getIndexDbPath } from "./cache-paths.js";
import {
  assertCanonicalPathInside,
  assertNoSymlinkAlongSegments,
  assertSafeDirectChildEntry,
  resolveCanonicalPath,
  resolveSafeSubdir,
} from "./path-boundary.js";

export const INDEX_SCHEMA_VERSION = 2;

type IndexedEntityType = "inspiration" | "board" | "taste" | "component" | "clip_receipt";

interface IndexedFileRow {
  rel_path: string;
  entity_type: IndexedEntityType;
  entity_id: string;
  mtime_ms: number;
  size_bytes: number;
}

export interface ScannedEntityFile {
  relPath: string;
  absPath: string;
  entityType: IndexedEntityType;
  entityId: string;
  mtimeMs: number;
  sizeBytes: number;
}

export type ValidatedVaultEntityPayload =
  | { type: "inspiration"; data: InspirationMeta }
  | { type: "board"; data: BoardEntity }
  | { type: "taste"; data: TasteManifest }
  | { type: "component"; data: ComponentMeta }
  | { type: "clip_receipt"; data: ClipReceipt };

export interface ValidatedVaultEntity {
  item: ScannedEntityFile;
  parsed: ValidatedVaultEntityPayload;
}

export interface IndexedFileStat {
  relPath: string;
  mtimeMs: number;
  sizeBytes: number;
}

/**
 * Escapes user search input for SQLite FTS5 `MATCH` so punctuation or operators never throw.
 */
export function sanitizeFtsQuery(rawQuery: string): string | null {
  const tokens = rawQuery
    .trim()
    .split(/\s+/)
    .map((token) => token.replaceAll('"', "").trim())
    .filter((token) => /[\p{L}\p{N}]/u.test(token));

  if (tokens.length === 0) {
    return null;
  }

  return tokens.map((token) => `"${token}"*`).join(" ");
}

function normalizeRelPath(vaultDir: string, absPath: string): string {
  return path.relative(vaultDir, absPath).split(path.sep).join("/");
}

function buildInspirationFtsFields(meta: InspirationMeta): { body: string; tags: string } {
  const body = [
    meta.notes,
    meta.sourcePageUrl ?? "",
    meta.aiAnalysis?.summary ?? "",
    meta.aiAnalysis?.notes ?? "",
  ]
    .filter((part) => part.length > 0)
    .join(" ");

  const tags = [
    ...meta.tags,
    ...meta.boardSlugs,
    ...(meta.dimensions ?? []),
    ...(meta.aiAnalysis?.suggestedTags ?? []),
    ...(meta.aiAnalysis?.suggestedDimensions ?? []),
  ]
    .filter((part) => part.length > 0)
    .join(" ");

  return { body, tags };
}

/**
 * Rebuildable SQLite + FTS5 index (v2) stored strictly outside the Vault in OS cache.
 */
export class SqliteIndexManager {
  readonly vaultDir: string;
  readonly cacheDir: string;
  readonly dbPath: string;
  private readonly busyTimeoutMs: number;
  private db: DatabaseSync | null = null;

  constructor(
    vaultDir: string,
    cacheDir: string,
    options?: { dbPathOverride?: string; busyTimeoutMs?: number },
  ) {
    this.vaultDir = resolveCanonicalPath(vaultDir);
    this.cacheDir = resolveCanonicalPath(cacheDir);
    assertCacheOutsideVault(this.vaultDir, this.cacheDir);
    const targetDb = options?.dbPathOverride ?? getIndexDbPath(this.cacheDir);
    this.dbPath = assertCanonicalPathInside(this.cacheDir, targetDb);
    const rawTimeout = options?.busyTimeoutMs;
    this.busyTimeoutMs =
      typeof rawTimeout === "number" && Number.isFinite(rawTimeout) && rawTimeout >= 0
        ? Math.floor(rawTimeout)
        : 5000;
  }

  open(): void {
    if (this.db) {
      return;
    }
    assertCacheOutsideVault(this.vaultDir, this.cacheDir);
    assertCanonicalPathInside(this.cacheDir, this.dbPath);
    fs.mkdirSync(this.cacheDir, { recursive: true });
    assertCacheOutsideVault(this.vaultDir, this.cacheDir);
    const canonicalCacheDir = resolveCanonicalPath(this.cacheDir);
    const canonicalDbPath = assertCanonicalPathInside(canonicalCacheDir, this.dbPath);
    const relDbSegments = path
      .relative(canonicalCacheDir, canonicalDbPath)
      .split(path.sep)
      .filter(Boolean);
    assertNoSymlinkAlongSegments(canonicalCacheDir, relDbSegments);

    const db = new DatabaseSync(canonicalDbPath);
    try {
      db.exec(`
        PRAGMA busy_timeout = ${this.busyTimeoutMs};
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA foreign_keys = ON;
      `);
      this.initializeOrMigrateSchema(db);
      this.db = db;
    } catch (err) {
      try {
        db.close();
      } catch {
        // Ignore close error on failed initialization.
      }
      throw BowerError.isBowerError(err) ? err : BowerError.fromUnknown(err, "INDEX_ERROR");
    }
  }

  close(): void {
    if (!this.db) {
      return;
    }
    try {
      this.db.close();
    } finally {
      this.db = null;
    }
  }

  private requireDb(): DatabaseSync {
    if (!this.db) {
      throw new BowerError("INDEX_ERROR", "SQLite index is not open");
    }
    return this.db;
  }

  private initializeOrMigrateSchema(db: DatabaseSync): void {
    const versionRow = db.prepare("PRAGMA user_version").get() as
      | { user_version?: number }
      | undefined;
    const currentVersion = versionRow?.user_version ?? 0;

    if (currentVersion === INDEX_SCHEMA_VERSION) {
      return;
    }

    try {
      db.exec("BEGIN IMMEDIATE");
      db.exec(`
        DROP TABLE IF EXISTS indexed_files;
        DROP TABLE IF EXISTS inspiration_colors;
        DROP TABLE IF EXISTS clip_receipts_index;
        DROP TABLE IF EXISTS inspirations_index;
        DROP TABLE IF EXISTS boards_index;
        DROP TABLE IF EXISTS tastes_index;
        DROP TABLE IF EXISTS components_index;
        DROP TABLE IF EXISTS search_fts;
        DROP TABLE IF EXISTS index_meta;

        CREATE TABLE index_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );

        CREATE TABLE indexed_files (
          rel_path TEXT PRIMARY KEY,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          mtime_ms REAL NOT NULL,
          size_bytes INTEGER NOT NULL
        );

        CREATE TABLE inspirations_index (
          id TEXT PRIMARY KEY,
          blob_sha256 TEXT NOT NULL,
          title TEXT NOT NULL,
          notes TEXT NOT NULL,
          capture_source TEXT NOT NULL,
          status TEXT NOT NULL,
          is_demo INTEGER NOT NULL DEFAULT 0,
          excluded_from_taste INTEGER NOT NULL DEFAULT 0,
          client_clip_id TEXT,
          board_slugs_json TEXT NOT NULL,
          tags_json TEXT NOT NULL,
          dimensions_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          meta_json TEXT NOT NULL
        );

        CREATE UNIQUE INDEX idx_inspirations_client_clip_id
          ON inspirations_index (client_clip_id)
          WHERE client_clip_id IS NOT NULL;
        CREATE INDEX idx_inspirations_updated_at
          ON inspirations_index (updated_at DESC);
        CREATE INDEX idx_inspirations_status
          ON inspirations_index (status);
        CREATE INDEX idx_inspirations_blob_sha256
          ON inspirations_index (blob_sha256);

        CREATE TABLE clip_receipts_index (
          client_clip_id TEXT PRIMARY KEY,
          content_sha256 TEXT NOT NULL,
          outcome TEXT NOT NULL,
          inspiration_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          receipt_json TEXT NOT NULL
        );
        CREATE INDEX idx_clip_receipts_inspiration_id
          ON clip_receipts_index (inspiration_id);

        CREATE TABLE inspiration_colors (
          inspiration_id TEXT NOT NULL,
          palette_rank INTEGER NOT NULL,
          oklch_str TEXT NOT NULL,
          l REAL NOT NULL,
          a REAL NOT NULL,
          b REAL NOT NULL,
          PRIMARY KEY (inspiration_id, palette_rank)
        );
        CREATE INDEX idx_inspiration_colors_lab
          ON inspiration_colors (l, a, b);

        CREATE TABLE boards_index (
          slug TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          is_demo INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          meta_json TEXT NOT NULL
        );

        CREATE TABLE tastes_index (
          slug TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          is_demo INTEGER NOT NULL DEFAULT 0,
          version INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          meta_json TEXT NOT NULL
        );

        CREATE TABLE components_index (
          slug TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          category TEXT NOT NULL,
          taste_slug TEXT,
          is_demo INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL,
          version INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          meta_json TEXT NOT NULL
        );

        CREATE VIRTUAL TABLE search_fts USING fts5(
          entity_type UNINDEXED,
          entity_id UNINDEXED,
          title,
          body,
          tags,
          tokenize = 'unicode61 remove_diacritics 2'
        );

        PRAGMA user_version = ${INDEX_SCHEMA_VERSION};
      `);
      db.prepare(
        `INSERT INTO index_meta (key, value) VALUES ('schema_version', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(String(INDEX_SCHEMA_VERSION));
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Ignore rollback failure on failed schema setup.
      }
      throw err;
    }
  }

  getSchemaVersion(): number {
    const db = this.requireDb();
    const row = db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
    return row?.user_version ?? 0;
  }

  getJournalMode(): string {
    const db = this.requireDb();
    const row = db.prepare("PRAGMA journal_mode").get() as { journal_mode?: string } | undefined;
    return row?.journal_mode ?? "unknown";
  }

  getLastReconciledAt(): string | null {
    const db = this.requireDb();
    const row = db.prepare("SELECT value FROM index_meta WHERE key = 'last_reconciled_at'").get() as
      | { value?: string }
      | undefined;
    return row?.value ?? null;
  }

  getCounts(): VaultCounts {
    const db = this.requireDb();
    const insp = (
      db.prepare("SELECT COUNT(*) AS count FROM inspirations_index").get() as { count: number }
    ).count;
    const boards = (
      db.prepare("SELECT COUNT(*) AS count FROM boards_index").get() as { count: number }
    ).count;
    const tastes = (
      db.prepare("SELECT COUNT(*) AS count FROM tastes_index").get() as { count: number }
    ).count;
    const components = (
      db.prepare("SELECT COUNT(*) AS count FROM components_index").get() as { count: number }
    ).count;
    return {
      inspirations: insp,
      boards,
      tastes,
      components,
    };
  }

  private runInTransaction<T>(work: (db: DatabaseSync) => T): T {
    const db = this.requireDb();
    try {
      db.exec("BEGIN IMMEDIATE");
      const result = work(db);
      db.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Ignore rollback failure when already closed/aborted or lock never acquired.
      }
      throw BowerError.isBowerError(err) ? err : BowerError.fromUnknown(err, "INDEX_ERROR");
    }
  }

  private upsertInspirationRow(
    db: DatabaseSync,
    meta: InspirationMeta,
    fileStat?: IndexedFileStat,
  ): void {
    db.prepare(
      `INSERT INTO inspirations_index (
        id, blob_sha256, title, notes, capture_source, status, is_demo,
        excluded_from_taste, client_clip_id, board_slugs_json, tags_json,
        dimensions_json, created_at, updated_at, meta_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        blob_sha256 = excluded.blob_sha256,
        title = excluded.title,
        notes = excluded.notes,
        capture_source = excluded.capture_source,
        status = excluded.status,
        is_demo = excluded.is_demo,
        excluded_from_taste = excluded.excluded_from_taste,
        client_clip_id = excluded.client_clip_id,
        board_slugs_json = excluded.board_slugs_json,
        tags_json = excluded.tags_json,
        dimensions_json = excluded.dimensions_json,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        meta_json = excluded.meta_json`,
    ).run(
      meta.id,
      meta.blobSha256,
      meta.title,
      meta.notes,
      meta.captureSource,
      meta.status,
      meta.isDemo ? 1 : 0,
      meta.excludedFromTaste ? 1 : 0,
      meta.clientClipId ?? null,
      JSON.stringify(meta.boardSlugs),
      JSON.stringify(meta.tags),
      JSON.stringify(meta.dimensions ?? []),
      meta.createdAt,
      meta.updatedAt,
      JSON.stringify(meta),
    );

    db.prepare("DELETE FROM inspiration_colors WHERE inspiration_id = ?").run(meta.id);
    const insertColorStmt = db.prepare(
      `INSERT INTO inspiration_colors (inspiration_id, palette_rank, oklch_str, l, a, b)
      VALUES (?, ?, ?, ?, ?, ?)`,
    );
    meta.paletteOklch.forEach((rawColor, rank) => {
      const parsed = tryParseColorToOklch(rawColor);
      if (!parsed) {
        return;
      }
      const lab = oklchToOklab(parsed);
      insertColorStmt.run(meta.id, rank, rawColor, lab.L, lab.a, lab.b);
    });

    const ftsFields = buildInspirationFtsFields(meta);
    db.prepare("DELETE FROM search_fts WHERE entity_type = 'inspiration' AND entity_id = ?").run(
      meta.id,
    );
    db.prepare(
      "INSERT INTO search_fts (entity_type, entity_id, title, body, tags) VALUES (?, ?, ?, ?, ?)",
    ).run("inspiration", meta.id, meta.title, ftsFields.body, ftsFields.tags);

    if (fileStat) {
      this.upsertIndexedFileRow(
        db,
        fileStat.relPath,
        "inspiration",
        meta.id,
        fileStat.mtimeMs,
        fileStat.sizeBytes,
      );
    }
  }

  private upsertBoardRow(db: DatabaseSync, board: BoardEntity, fileStat?: IndexedFileStat): void {
    db.prepare(
      `INSERT INTO boards_index (slug, name, is_demo, created_at, updated_at, meta_json)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(slug) DO UPDATE SET
        name = excluded.name,
        is_demo = excluded.is_demo,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        meta_json = excluded.meta_json`,
    ).run(
      board.slug,
      board.name,
      board.isDemo ? 1 : 0,
      board.createdAt,
      board.updatedAt,
      JSON.stringify(board),
    );

    db.prepare("DELETE FROM search_fts WHERE entity_type = 'board' AND entity_id = ?").run(
      board.slug,
    );
    db.prepare(
      "INSERT INTO search_fts (entity_type, entity_id, title, body, tags) VALUES (?, ?, ?, ?, ?)",
    ).run("board", board.slug, board.name, board.description ?? "", board.slug);

    if (fileStat) {
      this.upsertIndexedFileRow(
        db,
        fileStat.relPath,
        "board",
        board.slug,
        fileStat.mtimeMs,
        fileStat.sizeBytes,
      );
    }
  }

  private upsertTasteRow(db: DatabaseSync, taste: TasteManifest, fileStat?: IndexedFileStat): void {
    db.prepare(
      `INSERT INTO tastes_index (slug, name, is_demo, version, created_at, updated_at, meta_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(slug) DO UPDATE SET
        name = excluded.name,
        is_demo = excluded.is_demo,
        version = excluded.version,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        meta_json = excluded.meta_json`,
    ).run(
      taste.slug,
      taste.name,
      taste.isDemo ? 1 : 0,
      taste.version,
      taste.createdAt,
      taste.updatedAt,
      JSON.stringify(taste),
    );

    db.prepare("DELETE FROM search_fts WHERE entity_type = 'taste' AND entity_id = ?").run(
      taste.slug,
    );
    db.prepare(
      "INSERT INTO search_fts (entity_type, entity_id, title, body, tags) VALUES (?, ?, ?, ?, ?)",
    ).run("taste", taste.slug, taste.name, taste.summary, taste.tags.join(" "));

    if (fileStat) {
      this.upsertIndexedFileRow(
        db,
        fileStat.relPath,
        "taste",
        taste.slug,
        fileStat.mtimeMs,
        fileStat.sizeBytes,
      );
    }
  }

  private upsertComponentRow(
    db: DatabaseSync,
    component: ComponentMeta,
    fileStat?: IndexedFileStat,
  ): void {
    db.prepare(
      `INSERT INTO components_index (
        slug, name, category, taste_slug, is_demo, status, version, created_at, updated_at, meta_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(slug) DO UPDATE SET
        name = excluded.name,
        category = excluded.category,
        taste_slug = excluded.taste_slug,
        is_demo = excluded.is_demo,
        status = excluded.status,
        version = excluded.version,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        meta_json = excluded.meta_json`,
    ).run(
      component.slug,
      component.name,
      component.category,
      component.tasteSlug ?? null,
      component.isDemo ? 1 : 0,
      component.status,
      component.version,
      component.createdAt,
      component.updatedAt,
      JSON.stringify(component),
    );

    db.prepare("DELETE FROM search_fts WHERE entity_type = 'component' AND entity_id = ?").run(
      component.slug,
    );
    db.prepare(
      "INSERT INTO search_fts (entity_type, entity_id, title, body, tags) VALUES (?, ?, ?, ?, ?)",
    ).run(
      "component",
      component.slug,
      component.name,
      component.category,
      component.tasteSlug ?? "",
    );

    if (fileStat) {
      this.upsertIndexedFileRow(
        db,
        fileStat.relPath,
        "component",
        component.slug,
        fileStat.mtimeMs,
        fileStat.sizeBytes,
      );
    }
  }

  private upsertClipReceiptRow(
    db: DatabaseSync,
    receipt: ClipReceipt,
    fileStat?: IndexedFileStat,
  ): void {
    db.prepare(
      `INSERT INTO clip_receipts_index (
        client_clip_id, content_sha256, outcome, inspiration_id, created_at, receipt_json
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(client_clip_id) DO UPDATE SET
        content_sha256 = excluded.content_sha256,
        outcome = excluded.outcome,
        inspiration_id = excluded.inspiration_id,
        created_at = excluded.created_at,
        receipt_json = excluded.receipt_json`,
    ).run(
      receipt.clientClipId,
      receipt.contentSha256,
      receipt.outcome,
      receipt.inspirationId,
      receipt.createdAt,
      JSON.stringify(receipt),
    );

    if (fileStat) {
      this.upsertIndexedFileRow(
        db,
        fileStat.relPath,
        "clip_receipt",
        receipt.clientClipId,
        fileStat.mtimeMs,
        fileStat.sizeBytes,
      );
    }
  }

  private upsertIndexedFileRow(
    db: DatabaseSync,
    relPath: string,
    entityType: IndexedEntityType,
    entityId: string,
    mtimeMs: number,
    sizeBytes: number,
  ): void {
    db.prepare(
      `INSERT INTO indexed_files (rel_path, entity_type, entity_id, mtime_ms, size_bytes)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(rel_path) DO UPDATE SET
        entity_type = excluded.entity_type,
        entity_id = excluded.entity_id,
        mtime_ms = excluded.mtime_ms,
        size_bytes = excluded.size_bytes`,
    ).run(relPath, entityType, entityId, mtimeMs, sizeBytes);
  }

  /**
   * [S2] Single shared entity upsert entrypoint used by single-file sync, incremental reconcile,
   * and full snapshot rebuild.
   */
  private upsertEntityRecord(
    db: DatabaseSync,
    payload: ValidatedVaultEntityPayload,
    fileStat?: IndexedFileStat,
  ): void {
    switch (payload.type) {
      case "inspiration":
        this.upsertInspirationRow(db, payload.data, fileStat);
        break;
      case "board":
        this.upsertBoardRow(db, payload.data, fileStat);
        break;
      case "taste":
        this.upsertTasteRow(db, payload.data, fileStat);
        break;
      case "component":
        this.upsertComponentRow(db, payload.data, fileStat);
        break;
      case "clip_receipt":
        this.upsertClipReceiptRow(db, payload.data, fileStat);
        break;
    }
  }

  /**
   * [S2] Single shared entity deletion entrypoint used by single-entity remove and reconcile.
   */
  private deleteEntityRecord(
    db: DatabaseSync,
    entityType: IndexedEntityType,
    entityId: string,
    relPath?: string,
  ): void {
    switch (entityType) {
      case "inspiration":
        db.prepare("DELETE FROM inspiration_colors WHERE inspiration_id = ?").run(entityId);
        db.prepare("DELETE FROM inspirations_index WHERE id = ?").run(entityId);
        break;
      case "board":
        db.prepare("DELETE FROM boards_index WHERE slug = ?").run(entityId);
        break;
      case "taste":
        db.prepare("DELETE FROM tastes_index WHERE slug = ?").run(entityId);
        break;
      case "component":
        db.prepare("DELETE FROM components_index WHERE slug = ?").run(entityId);
        break;
      case "clip_receipt":
        db.prepare("DELETE FROM clip_receipts_index WHERE client_clip_id = ?").run(entityId);
        break;
    }
    if (entityType !== "clip_receipt") {
      db.prepare("DELETE FROM search_fts WHERE entity_type = ? AND entity_id = ?").run(
        entityType,
        entityId,
      );
    }
    if (relPath) {
      db.prepare("DELETE FROM indexed_files WHERE rel_path = ?").run(relPath);
    } else {
      db.prepare("DELETE FROM indexed_files WHERE entity_type = ? AND entity_id = ?").run(
        entityType,
        entityId,
      );
    }
  }

  private async syncEntityFile(
    payload: ValidatedVaultEntityPayload,
    absPath: string,
  ): Promise<void> {
    const stat = await fsp.stat(absPath);
    const relPath = normalizeRelPath(this.vaultDir, absPath);
    this.runInTransaction((db) => {
      this.upsertEntityRecord(db, payload, {
        relPath,
        mtimeMs: stat.mtimeMs,
        sizeBytes: stat.size,
      });
    });
  }

  async syncInspirationFile(meta: InspirationMeta, absPath: string): Promise<void> {
    await this.syncEntityFile({ type: "inspiration", data: meta }, absPath);
  }

  removeInspiration(id: string): void {
    this.runInTransaction((db) => {
      this.deleteEntityRecord(db, "inspiration", id);
    });
  }

  async syncBoardFile(board: BoardEntity, absPath: string): Promise<void> {
    await this.syncEntityFile({ type: "board", data: board }, absPath);
  }

  removeBoard(slug: string): void {
    this.runInTransaction((db) => {
      this.deleteEntityRecord(db, "board", slug);
    });
  }

  async syncTasteFile(taste: TasteManifest, absPath: string): Promise<void> {
    await this.syncEntityFile({ type: "taste", data: taste }, absPath);
  }

  removeTaste(slug: string): void {
    this.runInTransaction((db) => {
      this.deleteEntityRecord(db, "taste", slug);
    });
  }

  async syncComponentFile(component: ComponentMeta, absPath: string): Promise<void> {
    await this.syncEntityFile({ type: "component", data: component }, absPath);
  }

  removeComponent(slug: string): void {
    this.runInTransaction((db) => {
      this.deleteEntityRecord(db, "component", slug);
    });
  }

  async syncClipReceiptFile(receipt: ClipReceipt, absPath: string): Promise<void> {
    await this.syncEntityFile({ type: "clip_receipt", data: receipt }, absPath);
  }

  removeClipReceipt(clientClipId: string): void {
    this.runInTransaction((db) => {
      this.deleteEntityRecord(db, "clip_receipt", clientClipId);
    });
  }

  static async scanVaultEntitiesForDir(vaultDir: string): Promise<ScannedEntityFile[]> {
    const canonicalVaultDir = resolveCanonicalPath(vaultDir);
    const scanned: ScannedEntityFile[] = [];

    const inspMetaDir = resolveSafeSubdir(canonicalVaultDir, ["inspirations", "meta"]);
    if (fs.existsSync(inspMetaDir)) {
      const entries = await fsp.readdir(inspMetaDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.name.endsWith(".json")) continue;
        if (!entry.isFile() && !entry.isSymbolicLink()) continue;
        const absPath = assertSafeDirectChildEntry(
          canonicalVaultDir,
          ["inspirations", "meta"],
          entry.name,
        );
        const stat = await fsp.stat(absPath);
        scanned.push({
          relPath: normalizeRelPath(canonicalVaultDir, absPath),
          absPath,
          entityType: "inspiration",
          entityId: entry.name.slice(0, -".json".length),
          mtimeMs: stat.mtimeMs,
          sizeBytes: stat.size,
        });
      }
    }

    const clipReceiptsDir = resolveSafeSubdir(canonicalVaultDir, ["inspirations", "clip-receipts"]);
    if (fs.existsSync(clipReceiptsDir)) {
      const entries = await fsp.readdir(clipReceiptsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.name.endsWith(".json")) continue;
        if (!entry.isFile() && !entry.isSymbolicLink()) continue;
        const absPath = assertSafeDirectChildEntry(
          canonicalVaultDir,
          ["inspirations", "clip-receipts"],
          entry.name,
        );
        const stat = await fsp.stat(absPath);
        scanned.push({
          relPath: normalizeRelPath(canonicalVaultDir, absPath),
          absPath,
          entityType: "clip_receipt",
          entityId: entry.name.slice(0, -".json".length),
          mtimeMs: stat.mtimeMs,
          sizeBytes: stat.size,
        });
      }
    }

    const boardsDir = resolveSafeSubdir(canonicalVaultDir, ["boards"]);
    if (fs.existsSync(boardsDir)) {
      const entries = await fsp.readdir(boardsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.name.endsWith(".json")) continue;
        if (!entry.isFile() && !entry.isSymbolicLink()) continue;
        const absPath = assertSafeDirectChildEntry(canonicalVaultDir, "boards", entry.name);
        const stat = await fsp.stat(absPath);
        scanned.push({
          relPath: normalizeRelPath(canonicalVaultDir, absPath),
          absPath,
          entityType: "board",
          entityId: entry.name.slice(0, -".json".length),
          mtimeMs: stat.mtimeMs,
          sizeBytes: stat.size,
        });
      }
    }

    const tastesDir = resolveSafeSubdir(canonicalVaultDir, ["tastes"]);
    if (fs.existsSync(tastesDir)) {
      const entries = await fsp.readdir(tastesDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        const tasteDir = assertSafeDirectChildEntry(canonicalVaultDir, "tastes", entry.name);
        const absPath = assertNoSymlinkAlongSegments(tasteDir, ["manifest.json"]);
        if (!fs.existsSync(absPath)) continue;
        const stat = await fsp.stat(absPath);
        scanned.push({
          relPath: normalizeRelPath(canonicalVaultDir, absPath),
          absPath,
          entityType: "taste",
          entityId: entry.name,
          mtimeMs: stat.mtimeMs,
          sizeBytes: stat.size,
        });
      }
    }

    const componentsDir = resolveSafeSubdir(canonicalVaultDir, ["components"]);
    if (fs.existsSync(componentsDir)) {
      const entries = await fsp.readdir(componentsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        const compDir = assertSafeDirectChildEntry(canonicalVaultDir, "components", entry.name);
        const absPath = assertNoSymlinkAlongSegments(compDir, ["meta.json"]);
        if (!fs.existsSync(absPath)) continue;
        const stat = await fsp.stat(absPath);
        scanned.push({
          relPath: normalizeRelPath(canonicalVaultDir, absPath),
          absPath,
          entityType: "component",
          entityId: entry.name,
          mtimeMs: stat.mtimeMs,
          sizeBytes: stat.size,
        });
      }
    }

    return scanned;
  }

  private async scanVaultEntities(): Promise<ScannedEntityFile[]> {
    return SqliteIndexManager.scanVaultEntitiesForDir(this.vaultDir);
  }

  static async readScannedEntityFile(
    item: ScannedEntityFile,
  ): Promise<ValidatedVaultEntityPayload> {
    const raw = await readJsonFile(item.absPath);
    switch (item.entityType) {
      case "inspiration": {
        const parsed = InspirationMetaSchema.parse(raw);
        if (parsed.id !== item.entityId) {
          throw new BowerError(
            "VAULT_CONFLICT_DETECTED",
            `Inspiration metadata filename mismatch: ${item.relPath} has id "${parsed.id}"`,
            { relPath: item.relPath, expectedId: item.entityId, actualId: parsed.id },
          );
        }
        return { type: "inspiration", data: parsed };
      }
      case "clip_receipt": {
        const parsed = ClipReceiptSchema.parse(raw);
        if (parsed.clientClipId !== item.entityId) {
          throw new BowerError(
            "VAULT_CONFLICT_DETECTED",
            `Clip receipt filename mismatch: ${item.relPath} has clientClipId "${parsed.clientClipId}"`,
            {
              relPath: item.relPath,
              expectedClientClipId: item.entityId,
              actualClientClipId: parsed.clientClipId,
            },
          );
        }
        return { type: "clip_receipt", data: parsed };
      }
      case "board": {
        const parsed = BoardEntitySchema.parse(raw);
        if (parsed.slug !== item.entityId) {
          throw new BowerError(
            "VAULT_CONFLICT_DETECTED",
            `Board metadata filename mismatch: ${item.relPath} has slug "${parsed.slug}"`,
            { relPath: item.relPath, expectedSlug: item.entityId, actualSlug: parsed.slug },
          );
        }
        return { type: "board", data: parsed };
      }
      case "taste": {
        const parsed = TasteManifestSchema.parse(raw);
        if (parsed.slug !== item.entityId) {
          throw new BowerError(
            "VAULT_CONFLICT_DETECTED",
            `Taste manifest directory mismatch: ${item.relPath} has slug "${parsed.slug}"`,
            { relPath: item.relPath, expectedSlug: item.entityId, actualSlug: parsed.slug },
          );
        }
        return { type: "taste", data: parsed };
      }
      case "component": {
        const parsed = ComponentMetaSchema.parse(raw);
        if (parsed.slug !== item.entityId) {
          throw new BowerError(
            "VAULT_CONFLICT_DETECTED",
            `Component meta directory mismatch: ${item.relPath} has slug "${parsed.slug}"`,
            { relPath: item.relPath, expectedSlug: item.entityId, actualSlug: parsed.slug },
          );
        }
        return { type: "component", data: parsed };
      }
    }
  }

  private async readScannedEntity(item: ScannedEntityFile): Promise<ValidatedVaultEntityPayload> {
    return SqliteIndexManager.readScannedEntityFile(item);
  }

  static async readValidatedVaultSnapshot(vaultDir: string): Promise<ValidatedVaultEntity[]> {
    const scanned = await SqliteIndexManager.scanVaultEntitiesForDir(vaultDir);
    const seenByType = new Map<IndexedEntityType, Set<string>>();
    const seenClientClipIds = new Map<string, string>();
    const loaded: ValidatedVaultEntity[] = [];

    for (const item of scanned) {
      const parsed = await SqliteIndexManager.readScannedEntityFile(item);
      let seen = seenByType.get(item.entityType);
      if (!seen) {
        seen = new Set<string>();
        seenByType.set(item.entityType, seen);
      }
      const key = process.platform === "win32" ? item.entityId.toLowerCase() : item.entityId;
      if (seen.has(key)) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Duplicate ${item.entityType} identifier detected: "${item.entityId}"`,
          { entityType: item.entityType, entityId: item.entityId },
        );
      }
      seen.add(key);

      if (parsed.type === "inspiration" && parsed.data.clientClipId) {
        const existingId = seenClientClipIds.get(parsed.data.clientClipId);
        if (existingId && existingId !== parsed.data.id) {
          throw new BowerError(
            "VAULT_CONFLICT_DETECTED",
            `Duplicate clientClipId "${parsed.data.clientClipId}" claimed by inspirations "${existingId}" and "${parsed.data.id}"`,
            {
              clientClipId: parsed.data.clientClipId,
              existingInspirationId: existingId,
              conflictingInspirationId: parsed.data.id,
            },
          );
        }
        seenClientClipIds.set(parsed.data.clientClipId, parsed.data.id);
      }

      loaded.push({ item, parsed });
    }

    return loaded;
  }

  async loadValidatedVaultSnapshot(): Promise<ValidatedVaultEntity[]> {
    return SqliteIndexManager.readValidatedVaultSnapshot(this.vaultDir);
  }

  /**
   * Incrementally reconciles SQLite against Vault SSOT files using `mtime + size`.
   */
  async reconcileFromVault(): Promise<{
    updated: number;
    removed: number;
    reconciledAt: string;
    counts: VaultCounts;
  }> {
    const db = this.requireDb();
    const scanned = await this.scanVaultEntities();
    const scannedByRel = new Map(scanned.map((item) => [item.relPath, item]));

    const existingRows = db
      .prepare("SELECT rel_path, entity_type, entity_id, mtime_ms, size_bytes FROM indexed_files")
      .all() as unknown as IndexedFileRow[];
    const existingByRel = new Map(existingRows.map((row) => [row.rel_path, row]));

    const toRemove = existingRows.filter((row) => !scannedByRel.has(row.rel_path));
    const toUpsert: Array<{
      item: ScannedEntityFile;
      parsed: ValidatedVaultEntityPayload;
    }> = [];

    for (const item of scanned) {
      const existing = existingByRel.get(item.relPath);
      const unchanged =
        existing !== undefined &&
        Math.abs(existing.mtime_ms - item.mtimeMs) < 0.001 &&
        existing.size_bytes === item.sizeBytes;
      if (!unchanged) {
        const parsed = await this.readScannedEntity(item);
        toUpsert.push({ item, parsed });
      }
    }

    const reconciledAt = new Date().toISOString();
    const counts = this.runInTransaction((txDb) => {
      for (const row of toRemove) {
        this.deleteEntityRecord(txDb, row.entity_type, row.entity_id, row.rel_path);
      }
      for (const { item, parsed } of toUpsert) {
        this.upsertEntityRecord(txDb, parsed, {
          relPath: item.relPath,
          mtimeMs: item.mtimeMs,
          sizeBytes: item.sizeBytes,
        });
      }
      txDb
        .prepare(
          `INSERT INTO index_meta (key, value) VALUES ('last_reconciled_at', ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        )
        .run(reconciledAt);
      return this.getCounts();
    });

    return {
      updated: toUpsert.length,
      removed: toRemove.length,
      reconciledAt,
      counts,
    };
  }

  replaceAllFromSnapshot(snapshot: readonly ValidatedVaultEntity[]): {
    rebuiltAt: string;
    counts: VaultCounts;
  } {
    const rebuiltAt = new Date().toISOString();

    const counts = this.runInTransaction((db) => {
      db.exec(`
        DELETE FROM indexed_files;
        DELETE FROM inspiration_colors;
        DELETE FROM clip_receipts_index;
        DELETE FROM inspirations_index;
        DELETE FROM boards_index;
        DELETE FROM tastes_index;
        DELETE FROM components_index;
        DELETE FROM search_fts;
      `);

      for (const { item, parsed } of snapshot) {
        this.upsertEntityRecord(db, parsed, {
          relPath: item.relPath,
          mtimeMs: item.mtimeMs,
          sizeBytes: item.sizeBytes,
        });
      }

      db.prepare(
        `INSERT INTO index_meta (key, value) VALUES ('last_reconciled_at', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(rebuiltAt);

      return this.getCounts();
    });

    return {
      rebuiltAt,
      counts,
    };
  }

  /**
   * Drops and rebuilds all index tables from Vault SSOT files.
   */
  async rebuildFromVault(): Promise<{ rebuiltAt: string; counts: VaultCounts }> {
    const snapshot = await this.loadValidatedVaultSnapshot();
    return this.replaceAllFromSnapshot(snapshot);
  }

  findClipReceipt(clientClipId: string): ClipReceipt | null {
    const db = this.requireDb();
    const row = db
      .prepare("SELECT receipt_json FROM clip_receipts_index WHERE client_clip_id = ?")
      .get(clientClipId) as { receipt_json?: string } | undefined;
    return row?.receipt_json ? (JSON.parse(row.receipt_json) as ClipReceipt) : null;
  }

  findActivePersonalInspirationByBlobSha256(sha256: string): InspirationMeta | null {
    const db = this.requireDb();
    const row = db
      .prepare(
        `SELECT meta_json FROM inspirations_index
        WHERE blob_sha256 = ? AND is_demo = 0 AND status != 'archived'
        ORDER BY created_at ASC, id ASC
        LIMIT 1`,
      )
      .get(sha256) as { meta_json?: string } | undefined;
    return row?.meta_json ? (JSON.parse(row.meta_json) as InspirationMeta) : null;
  }

  hasNonDemoTaste(): boolean {
    const db = this.requireDb();
    const row = db.prepare("SELECT 1 AS found FROM tastes_index WHERE is_demo = 0 LIMIT 1").get() as
      | { found?: number }
      | undefined;
    return row?.found === 1;
  }

  listInspirations(rawQuery?: ListInspirationsQuery): InspirationMeta[] {
    const query = ListInspirationsQuerySchema.parse(rawQuery ?? {});
    const db = this.requireDb();
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (!query.includeDemo) {
      clauses.push("i.is_demo = 0");
    }
    if (query.status) {
      clauses.push("i.status = ?");
      params.push(query.status);
    }
    if (query.boardSlug) {
      clauses.push("EXISTS (SELECT 1 FROM json_each(i.board_slugs_json) WHERE value = ?)");
      params.push(query.boardSlug);
    }
    if (query.tag) {
      clauses.push("EXISTS (SELECT 1 FROM json_each(i.tags_json) WHERE value = ?)");
      params.push(query.tag);
    }
    if (query.dimension) {
      clauses.push("EXISTS (SELECT 1 FROM json_each(i.dimensions_json) WHERE value = ?)");
      params.push(query.dimension);
    }
    if (query.excludedFromTaste !== undefined) {
      clauses.push("i.excluded_from_taste = ?");
      params.push(query.excludedFromTaste ? 1 : 0);
    }

    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    params.push(query.limit, query.offset);

    const rows = db
      .prepare(
        `SELECT i.meta_json FROM inspirations_index i ${whereClause}
        ORDER BY i.updated_at DESC, i.id ASC LIMIT ? OFFSET ?`,
      )
      .all(...params) as Array<{ meta_json: string }>;

    return rows.map((row) => JSON.parse(row.meta_json) as InspirationMeta);
  }

  searchInspirations(rawInput: SearchInspirationsInput): InspirationMeta[] {
    const input = SearchInspirationsInputSchema.parse(rawInput);
    const db = this.requireDb();

    if (input.query.trim().length === 0) {
      return this.listInspirations({
        boardSlug: input.boardSlug,
        status: input.status,
        limit: input.limit,
      });
    }

    const ftsQuery = sanitizeFtsQuery(input.query);
    if (!ftsQuery) {
      return [];
    }

    const clauses: string[] = ["f.entity_type = 'inspiration'", "search_fts MATCH ?"];
    const params: Array<string | number> = [ftsQuery];

    if (input.status) {
      clauses.push("i.status = ?");
      params.push(input.status);
    }
    if (input.boardSlug) {
      clauses.push("EXISTS (SELECT 1 FROM json_each(i.board_slugs_json) WHERE value = ?)");
      params.push(input.boardSlug);
    }

    params.push(input.limit);

    const rows = db
      .prepare(
        `SELECT i.meta_json
        FROM search_fts f
        JOIN inspirations_index i ON i.id = f.entity_id
        WHERE ${clauses.join(" AND ")}
        ORDER BY bm25(search_fts), i.updated_at DESC
        LIMIT ?`,
      )
      .all(...params) as Array<{ meta_json: string }>;

    return rows.map((row) => JSON.parse(row.meta_json) as InspirationMeta);
  }

  /**
   * Filters inspirations by OKLab perceptual distance using an index-assisted OKLab bounding-box
   * pre-filter followed by per-inspiration minimum Euclidean distance aggregation.
   */
  filterInspirationsByColor(
    rawInput: FilterInspirationsByColorInput,
  ): ColorFilteredInspirationItem[] {
    const input = FilterInspirationsByColorInputSchema.parse(rawInput);
    const db = this.requireDb();
    const targetOklch = parseColorToOklch(input.targetOklch);
    const targetLab = oklchToOklab(targetOklch);
    const r = input.maxDistance;
    const r2 = r * r;

    const minL = targetLab.L - r;
    const maxL = targetLab.L + r;
    const minA = targetLab.a - r;
    const maxA = targetLab.a + r;
    const minB = targetLab.b - r;
    const maxB = targetLab.b + r;

    const clauses: string[] = ["c.l BETWEEN ? AND ?", "c.a BETWEEN ? AND ?", "c.b BETWEEN ? AND ?"];
    const filterParams: Array<string | number> = [minL, maxL, minA, maxA, minB, maxB];

    if (!input.includeDemo) {
      clauses.push("i.is_demo = 0");
    }
    if (input.status) {
      clauses.push("i.status = ?");
      filterParams.push(input.status);
    }
    if (input.boardSlug) {
      clauses.push("EXISTS (SELECT 1 FROM json_each(i.board_slugs_json) WHERE value = ?)");
      filterParams.push(input.boardSlug);
    }
    if (input.dimension) {
      clauses.push("EXISTS (SELECT 1 FROM json_each(i.dimensions_json) WHERE value = ?)");
      filterParams.push(input.dimension);
    }

    const sql = `
      SELECT
        i.meta_json,
        MIN((c.l - ?) * (c.l - ?) + (c.a - ?) * (c.a - ?) + (c.b - ?) * (c.b - ?)) AS min_d2,
        (
          SELECT c2.oklch_str
          FROM inspiration_colors c2
          WHERE c2.inspiration_id = i.id
            AND c2.l BETWEEN ? AND ?
            AND c2.a BETWEEN ? AND ?
            AND c2.b BETWEEN ? AND ?
          ORDER BY ((c2.l - ?) * (c2.l - ?) + (c2.a - ?) * (c2.a - ?) + (c2.b - ?) * (c2.b - ?)) ASC,
                   c2.palette_rank ASC
          LIMIT 1
        ) AS matched_oklch
      FROM inspiration_colors c
      JOIN inspirations_index i ON i.id = c.inspiration_id
      WHERE ${clauses.join(" AND ")}
      GROUP BY i.id
      HAVING min_d2 <= ?
      ORDER BY min_d2 ASC, i.updated_at DESC, i.id ASC
      LIMIT ?
    `;

    const allParams: Array<string | number> = [
      targetLab.L,
      targetLab.L,
      targetLab.a,
      targetLab.a,
      targetLab.b,
      targetLab.b,
      minL,
      maxL,
      minA,
      maxA,
      minB,
      maxB,
      targetLab.L,
      targetLab.L,
      targetLab.a,
      targetLab.a,
      targetLab.b,
      targetLab.b,
      ...filterParams,
      r2,
      input.limit,
    ];

    const rows = db.prepare(sql).all(...allParams) as Array<{
      meta_json: string;
      min_d2: number;
      matched_oklch: string;
    }>;

    return rows.map((row) => {
      const inspiration = JSON.parse(row.meta_json) as InspirationMeta;
      // Recompute distance cleanly in JS if needed, preserving exact SQLite ordering
      let exactDistSq = row.min_d2;
      const matchedParsed = tryParseColorToOklch(row.matched_oklch);
      if (matchedParsed) {
        exactDistSq = oklabDistanceSquared(targetLab, oklchToOklab(matchedParsed));
      }
      return {
        inspiration,
        minDistance: Math.sqrt(Math.max(0, exactDistSq)),
        matchedColorOklch: row.matched_oklch,
      };
    });
  }

  listBoards(): BoardEntity[] {
    const db = this.requireDb();
    const rows = db
      .prepare("SELECT meta_json FROM boards_index ORDER BY updated_at DESC")
      .all() as Array<{ meta_json: string }>;
    return rows.map((row) => JSON.parse(row.meta_json) as BoardEntity);
  }

  listTastes(): TasteManifest[] {
    const db = this.requireDb();
    const rows = db
      .prepare("SELECT meta_json FROM tastes_index ORDER BY updated_at DESC")
      .all() as Array<{ meta_json: string }>;
    return rows.map((row) => JSON.parse(row.meta_json) as TasteManifest);
  }

  listComponents(): ComponentMeta[] {
    const db = this.requireDb();
    const rows = db
      .prepare("SELECT meta_json FROM components_index ORDER BY updated_at DESC")
      .all() as Array<{ meta_json: string }>;
    return rows.map((row) => JSON.parse(row.meta_json) as ComponentMeta);
  }
}
