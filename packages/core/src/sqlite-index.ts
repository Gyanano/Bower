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
  type InspirationListPageInput,
  InspirationListPageInputSchema,
  type InspirationListPageOutput,
  type InspirationMeta,
  InspirationMetaSchema,
  type InspirationScopeCounts,
  type ListInspirationsQuery,
  ListInspirationsQuerySchema,
  oklabDistanceSquared,
  oklchToOklab,
  parseColorToOklch,
  type SearchInspirationsInput,
  SearchInspirationsInputSchema,
  type TasteManifest,
  TasteManifestSchema,
  toInspirationListItem,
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

export const INDEX_SCHEMA_VERSION = 3;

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

export interface IncrementalReconcilePlan {
  scannedCount: number;
  toRemove: IndexedFileRow[];
  toUpsert: ValidatedVaultEntity[];
  missingReceipts: ClipReceipt[];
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
  private cachedCounts: VaultCounts | null = null;
  private schemaMatchedOnOpen = false;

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
      this.schemaMatchedOnOpen = this.initializeOrMigrateSchema(db);
      this.cachedCounts = this.queryCountsFromDb(db);
      this.db = db;
    } catch (err) {
      this.cachedCounts = null;
      this.schemaMatchedOnOpen = false;
      try {
        db.close();
      } catch {
        // Ignore close error on failed initialization.
      }
      throw BowerError.isBowerError(err) ? err : BowerError.fromUnknown(err, "INDEX_ERROR");
    }
  }

  close(): void {
    this.cachedCounts = null;
    this.schemaMatchedOnOpen = false;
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

  private ensureBackwardCompatibleColumns(db: DatabaseSync): void {
    const tableHasColumn = (table: string, column: string): boolean => {
      const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
      return columns.some((entry) => entry.name === column);
    };
    const ensureColumn = (table: string, column: string, definition: string): void => {
      const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
      if (columns.length === 0) {
        return;
      }
      if (!tableHasColumn(table, column)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      }
    };
    ensureColumn("boards_index", "parent_id", "TEXT");
    ensureColumn("inspirations_index", "trashed_at", "TEXT");
    if (tableHasColumn("inspirations_index", "trashed_at")) {
      db.exec(
        "CREATE INDEX IF NOT EXISTS idx_inspirations_trashed_at ON inspirations_index (trashed_at)",
      );
    }
    if (tableHasColumn("boards_index", "parent_id")) {
      db.exec("CREATE INDEX IF NOT EXISTS idx_boards_parent_id ON boards_index (parent_id)");
    }
  }

  private initializeOrMigrateSchema(db: DatabaseSync): boolean {
    const versionRow = db.prepare("PRAGMA user_version").get() as
      | { user_version?: number }
      | undefined;
    const currentVersion = versionRow?.user_version ?? 0;

    if (currentVersion === INDEX_SCHEMA_VERSION) {
      try {
        db.exec("BEGIN IMMEDIATE");
        this.ensureBackwardCompatibleColumns(db);
        db.exec("COMMIT");
      } catch (err) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // Ignore rollback failure on failed column migration.
        }
        throw err;
      }
      return true;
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
          media_kind TEXT NOT NULL DEFAULT 'image',
          mime_type TEXT NOT NULL DEFAULT '',
          duration_ms INTEGER,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          trashed_at TEXT,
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
        CREATE INDEX idx_inspirations_media_kind
          ON inspirations_index (media_kind);
        CREATE INDEX idx_inspirations_trashed_at
          ON inspirations_index (trashed_at);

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
          parent_id TEXT,
          is_demo INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          meta_json TEXT NOT NULL
        );
        CREATE INDEX idx_boards_parent_id
          ON boards_index (parent_id);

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
      return false;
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

  didSchemaMatchOnOpen(): boolean {
    return this.schemaMatchedOnOpen;
  }

  private getMetaValue(db: DatabaseSync, key: string): string | null {
    const row = db.prepare("SELECT value FROM index_meta WHERE key = ?").get(key) as
      | { value?: string }
      | undefined;
    return row?.value ?? null;
  }

  private setMetaValue(db: DatabaseSync, key: string, value: string): void {
    db.prepare(
      `INSERT INTO index_meta (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(key, value);
  }

  isIndexDirty(): boolean {
    return this.getMetaValue(this.requireDb(), "index_dirty") === "1";
  }

  setIndexDirty(dirty: boolean): void {
    const db = this.requireDb();
    this.setMetaValue(db, "index_dirty", dirty ? "1" : "0");
  }

  getStoredVaultInstanceKey(): string | null {
    return this.getMetaValue(this.requireDb(), "vault_instance_key");
  }

  getLastReconciledAt(): string | null {
    return this.getMetaValue(this.requireDb(), "last_reconciled_at");
  }

  private queryCountsFromDb(db: DatabaseSync): VaultCounts {
    const row = db
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM inspirations_index WHERE trashed_at IS NULL) AS inspirations,
          (SELECT COUNT(*) FROM boards_index) AS boards,
          (SELECT COUNT(*) FROM tastes_index) AS tastes,
          (SELECT COUNT(*) FROM components_index) AS components`,
      )
      .get() as VaultCounts;
    return {
      inspirations: row.inspirations,
      boards: row.boards,
      tastes: row.tastes,
      components: row.components,
    };
  }

  getCounts(): VaultCounts {
    const db = this.requireDb();
    if (this.cachedCounts === null) {
      this.cachedCounts = this.queryCountsFromDb(db);
    }
    return { ...this.cachedCounts };
  }

  getScopeCounts(): InspirationScopeCounts {
    const db = this.requireDb();
    const summary = db
      .prepare(
        `SELECT
          COUNT(*) AS all_count,
          COALESCE(SUM(CASE WHEN is_demo = 0 AND json_array_length(board_slugs_json) = 0 THEN 1 ELSE 0 END), 0) AS inbox_count,
          COALESCE(SUM(CASE WHEN is_demo = 0 THEN 1 ELSE 0 END), 0) AS personal_total,
          COALESCE(SUM(CASE WHEN is_demo = 0 AND excluded_from_taste = 0 THEN 1 ELSE 0 END), 0) AS personal_evidence
        FROM inspirations_index
        WHERE trashed_at IS NULL`,
      )
      .get() as {
      all_count: number;
      inbox_count: number;
      personal_total: number;
      personal_evidence: number;
    };
    const boardRows = db
      .prepare(
        `SELECT j.value AS slug, COUNT(*) AS count
         FROM inspirations_index i, json_each(i.board_slugs_json) j
         WHERE i.trashed_at IS NULL
         GROUP BY j.value`,
      )
      .all() as Array<{ slug: string; count: number }>;
    const byBoard: Record<string, number> = {};
    for (const row of boardRows) {
      byBoard[row.slug] = row.count;
    }
    return {
      all: summary.all_count,
      inbox: summary.inbox_count,
      personalTotal: summary.personal_total,
      personalEvidence: summary.personal_evidence,
      byBoard,
    };
  }

  private adjustCachedCount(entityType: IndexedEntityType, delta: number): void {
    if (this.cachedCounts === null || delta === 0) {
      return;
    }
    switch (entityType) {
      case "inspiration":
        this.cachedCounts.inspirations = Math.max(0, this.cachedCounts.inspirations + delta);
        break;
      case "board":
        this.cachedCounts.boards = Math.max(0, this.cachedCounts.boards + delta);
        break;
      case "taste":
        this.cachedCounts.tastes = Math.max(0, this.cachedCounts.tastes + delta);
        break;
      case "component":
        this.cachedCounts.components = Math.max(0, this.cachedCounts.components + delta);
        break;
      case "clip_receipt":
        break;
    }
  }

  private entityRowExists(
    db: DatabaseSync,
    entityType: IndexedEntityType,
    entityId: string,
  ): boolean {
    let row: { found?: number } | undefined;
    switch (entityType) {
      case "inspiration":
        row = db.prepare("SELECT 1 AS found FROM inspirations_index WHERE id = ?").get(entityId) as
          | { found?: number }
          | undefined;
        break;
      case "board":
        row = db.prepare("SELECT 1 AS found FROM boards_index WHERE slug = ?").get(entityId) as
          | { found?: number }
          | undefined;
        break;
      case "taste":
        row = db.prepare("SELECT 1 AS found FROM tastes_index WHERE slug = ?").get(entityId) as
          | { found?: number }
          | undefined;
        break;
      case "component":
        row = db.prepare("SELECT 1 AS found FROM components_index WHERE slug = ?").get(entityId) as
          | { found?: number }
          | undefined;
        break;
      case "clip_receipt":
        row = db
          .prepare("SELECT 1 AS found FROM clip_receipts_index WHERE client_clip_id = ?")
          .get(entityId) as { found?: number } | undefined;
        break;
    }
    return row?.found === 1;
  }

  private getEntityIdFromPayload(payload: ValidatedVaultEntityPayload): string {
    switch (payload.type) {
      case "inspiration":
        return payload.data.id;
      case "board":
      case "taste":
      case "component":
        return payload.data.slug;
      case "clip_receipt":
        return payload.data.clientClipId;
    }
  }

  private runInTransaction<T>(work: (db: DatabaseSync) => T): T {
    const db = this.requireDb();
    try {
      db.exec("BEGIN IMMEDIATE");
      const result = work(db);
      db.exec("COMMIT");
      return result;
    } catch (err) {
      this.cachedCounts = null;
      try {
        db.exec("ROLLBACK");
      } catch {
        // Ignore rollback failure when already closed/aborted or lock never acquired.
      }
      throw BowerError.isBowerError(err) ? err : BowerError.fromUnknown(err, "INDEX_ERROR");
    }
  }

  private inferMediaKind(meta: InspirationMeta): string {
    if (meta.mediaKind) {
      return meta.mediaKind;
    }
    if (meta.mimeType === "video/mp4" || meta.mimeType === "video/webm") {
      return "video";
    }
    if (meta.mimeType === "image/gif") {
      return "gif";
    }
    return "image";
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
        dimensions_json, media_kind, mime_type, duration_ms, created_at, updated_at,
        trashed_at, meta_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        media_kind = excluded.media_kind,
        mime_type = excluded.mime_type,
        duration_ms = excluded.duration_ms,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        trashed_at = excluded.trashed_at,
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
      this.inferMediaKind(meta),
      meta.mimeType,
      meta.durationMs ?? null,
      meta.createdAt,
      meta.updatedAt,
      meta.trashedAt ?? null,
      JSON.stringify({ ...meta, trashedAt: meta.trashedAt ?? null }),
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
    const normalizedBoard = { ...board, parentId: board.parentId ?? null };
    db.prepare(
      `INSERT INTO boards_index (slug, name, parent_id, is_demo, created_at, updated_at, meta_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(slug) DO UPDATE SET
        name = excluded.name,
        parent_id = excluded.parent_id,
        is_demo = excluded.is_demo,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        meta_json = excluded.meta_json`,
    ).run(
      board.slug,
      board.name,
      normalizedBoard.parentId,
      board.isDemo ? 1 : 0,
      board.createdAt,
      board.updatedAt,
      JSON.stringify(normalizedBoard),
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
  ): boolean {
    let deleted = false;
    switch (entityType) {
      case "inspiration":
        db.prepare("DELETE FROM inspiration_colors WHERE inspiration_id = ?").run(entityId);
        deleted =
          Number(db.prepare("DELETE FROM inspirations_index WHERE id = ?").run(entityId).changes) >
          0;
        break;
      case "board":
        deleted =
          Number(db.prepare("DELETE FROM boards_index WHERE slug = ?").run(entityId).changes) > 0;
        break;
      case "taste":
        deleted =
          Number(db.prepare("DELETE FROM tastes_index WHERE slug = ?").run(entityId).changes) > 0;
        break;
      case "component":
        deleted =
          Number(db.prepare("DELETE FROM components_index WHERE slug = ?").run(entityId).changes) >
          0;
        break;
      case "clip_receipt":
        deleted =
          Number(
            db.prepare("DELETE FROM clip_receipts_index WHERE client_clip_id = ?").run(entityId)
              .changes,
          ) > 0;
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
    return deleted;
  }

  private async syncEntityFile(
    payload: ValidatedVaultEntityPayload,
    absPath: string,
  ): Promise<void> {
    const stat = await fsp.stat(absPath);
    const relPath = normalizeRelPath(this.vaultDir, absPath);
    const entityId = this.getEntityIdFromPayload(payload);
    this.runInTransaction((db) => {
      const existed = this.entityRowExists(db, payload.type, entityId);
      let activeDelta = 0;
      if (payload.type === "inspiration") {
        const previous = db
          .prepare("SELECT trashed_at FROM inspirations_index WHERE id = ?")
          .get(entityId) as { trashed_at?: string | null } | undefined;
        const wasTrashed = (previous?.trashed_at ?? null) !== null;
        const isTrashed = (payload.data.trashedAt ?? null) !== null;
        if (!existed) {
          activeDelta = isTrashed ? 0 : 1;
        } else if (wasTrashed !== isTrashed) {
          activeDelta = isTrashed ? -1 : 1;
        }
      } else if (!existed) {
        activeDelta = 1;
      }
      this.upsertEntityRecord(db, payload, {
        relPath,
        mtimeMs: stat.mtimeMs,
        sizeBytes: stat.size,
      });
      if (activeDelta !== 0) {
        this.adjustCachedCount(payload.type, activeDelta);
      }
    });
  }

  async syncInspirationFile(meta: InspirationMeta, absPath: string): Promise<void> {
    await this.syncEntityFile({ type: "inspiration", data: meta }, absPath);
  }

  removeInspiration(id: string): void {
    this.runInTransaction((db) => {
      const previous = db
        .prepare("SELECT trashed_at FROM inspirations_index WHERE id = ?")
        .get(id) as { trashed_at?: string | null } | undefined;
      const wasTrashed = (previous?.trashed_at ?? null) !== null;
      if (this.deleteEntityRecord(db, "inspiration", id) && !wasTrashed) {
        this.adjustCachedCount("inspiration", -1);
      }
    });
  }

  async syncBoardFile(board: BoardEntity, absPath: string): Promise<void> {
    await this.syncEntityFile({ type: "board", data: board }, absPath);
  }

  removeBoard(slug: string): void {
    this.runInTransaction((db) => {
      if (this.deleteEntityRecord(db, "board", slug)) {
        this.adjustCachedCount("board", -1);
      }
    });
  }

  async syncTasteFile(taste: TasteManifest, absPath: string): Promise<void> {
    await this.syncEntityFile({ type: "taste", data: taste }, absPath);
  }

  removeTaste(slug: string): void {
    this.runInTransaction((db) => {
      if (this.deleteEntityRecord(db, "taste", slug)) {
        this.adjustCachedCount("taste", -1);
      }
    });
  }

  async syncComponentFile(component: ComponentMeta, absPath: string): Promise<void> {
    await this.syncEntityFile({ type: "component", data: component }, absPath);
  }

  removeComponent(slug: string): void {
    this.runInTransaction((db) => {
      if (this.deleteEntityRecord(db, "component", slug)) {
        this.adjustCachedCount("component", -1);
      }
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
   * Performs a single-pass read-only scan of the Vault, validates changed/new entity files,
   * detects duplicate IDs and clip-receipt conflicts, and computes the incremental diff.
   */
  async prepareIncrementalReconcile(): Promise<IncrementalReconcilePlan> {
    const db = this.requireDb();
    const scanned = await this.scanVaultEntities();
    const scannedByRel = new Map(scanned.map((item) => [item.relPath, item]));

    const seenByType = new Map<IndexedEntityType, Set<string>>();
    for (const item of scanned) {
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
    }

    const existingRows = db
      .prepare("SELECT rel_path, entity_type, entity_id, mtime_ms, size_bytes FROM indexed_files")
      .all() as unknown as IndexedFileRow[];
    const existingByRel = new Map(existingRows.map((row) => [row.rel_path, row]));

    const toRemove = existingRows.filter((row) => !scannedByRel.has(row.rel_path));
    const toUpsert: ValidatedVaultEntity[] = [];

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

    const removedInspirationIds = new Set(
      toRemove.filter((r) => r.entity_type === "inspiration").map((r) => r.entity_id),
    );
    const removedReceiptIds = new Set(
      toRemove.filter((r) => r.entity_type === "clip_receipt").map((r) => r.entity_id),
    );

    const effectiveInspirations = new Map<
      string,
      { id: string; blobSha256: string; clientClipId: string; createdAt: string }
    >();
    const dbClipRows = db
      .prepare(
        "SELECT id, blob_sha256, client_clip_id, created_at FROM inspirations_index WHERE client_clip_id IS NOT NULL",
      )
      .all() as Array<{
      id: string;
      blob_sha256: string;
      client_clip_id: string;
      created_at: string;
    }>;
    for (const row of dbClipRows) {
      if (!removedInspirationIds.has(row.id)) {
        effectiveInspirations.set(row.id, {
          id: row.id,
          blobSha256: row.blob_sha256,
          clientClipId: row.client_clip_id,
          createdAt: row.created_at,
        });
      }
    }

    const effectiveReceipts = new Map<
      string,
      { clientClipId: string; contentSha256: string; inspirationId: string }
    >();
    const dbReceiptRows = db
      .prepare("SELECT client_clip_id, content_sha256, inspiration_id FROM clip_receipts_index")
      .all() as Array<{
      client_clip_id: string;
      content_sha256: string;
      inspiration_id: string;
    }>;
    for (const row of dbReceiptRows) {
      if (!removedReceiptIds.has(row.client_clip_id)) {
        effectiveReceipts.set(row.client_clip_id, {
          clientClipId: row.client_clip_id,
          contentSha256: row.content_sha256,
          inspirationId: row.inspiration_id,
        });
      }
    }

    for (const entry of toUpsert) {
      if (entry.parsed.type === "inspiration") {
        const meta = entry.parsed.data;
        if (meta.clientClipId) {
          effectiveInspirations.set(meta.id, {
            id: meta.id,
            blobSha256: meta.blobSha256,
            clientClipId: meta.clientClipId,
            createdAt: meta.createdAt,
          });
        } else {
          effectiveInspirations.delete(meta.id);
        }
      } else if (entry.parsed.type === "clip_receipt") {
        const receipt = entry.parsed.data;
        effectiveReceipts.set(receipt.clientClipId, {
          clientClipId: receipt.clientClipId,
          contentSha256: receipt.contentSha256,
          inspirationId: receipt.inspirationId,
        });
      }
    }

    const seenClipIds = new Map<
      string,
      { id: string; blobSha256: string; clientClipId: string; createdAt: string }
    >();
    for (const insp of effectiveInspirations.values()) {
      const existingClaim = seenClipIds.get(insp.clientClipId);
      if (existingClaim && existingClaim.id !== insp.id) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Duplicate clientClipId "${insp.clientClipId}" claimed by inspirations "${existingClaim.id}" and "${insp.id}"`,
          {
            clientClipId: insp.clientClipId,
            existingInspirationId: existingClaim.id,
            conflictingInspirationId: insp.id,
          },
        );
      }
      seenClipIds.set(insp.clientClipId, insp);
    }

    const missingReceipts: ClipReceipt[] = [];
    for (const [clientClipId, meta] of seenClipIds.entries()) {
      const existingReceipt = effectiveReceipts.get(clientClipId);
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

    return {
      scannedCount: scanned.length,
      toRemove,
      toUpsert,
      missingReceipts,
    };
  }

  applyIncrementalReconcile(
    plan: IncrementalReconcilePlan,
    options?: {
      extraUpserts?: readonly ValidatedVaultEntity[];
      vaultInstanceKey?: string;
      indexDirty?: boolean;
    },
  ): {
    updated: number;
    removed: number;
    reconciledAt: string;
    counts: VaultCounts;
    scopeCounts: InspirationScopeCounts;
    ownedBlobShas: Set<string>;
  } {
    const extraUpserts = options?.extraUpserts ?? [];
    const reconciledAt = new Date().toISOString();
    const hasRowDeltas =
      plan.toRemove.length > 0 || plan.toUpsert.length > 0 || extraUpserts.length > 0;

    const { counts, scopeCounts, ownedBlobShas } = this.runInTransaction((txDb) => {
      for (const row of plan.toRemove) {
        if (this.deleteEntityRecord(txDb, row.entity_type, row.entity_id, row.rel_path)) {
          this.adjustCachedCount(row.entity_type, -1);
        }
      }
      for (const { item, parsed } of [...plan.toUpsert, ...extraUpserts]) {
        const entityId = this.getEntityIdFromPayload(parsed);
        const existed = this.entityRowExists(txDb, parsed.type, entityId);
        this.upsertEntityRecord(txDb, parsed, {
          relPath: item.relPath,
          mtimeMs: item.mtimeMs,
          sizeBytes: item.sizeBytes,
        });
        if (!existed) {
          this.adjustCachedCount(parsed.type, 1);
        }
      }
      this.setMetaValue(txDb, "last_reconciled_at", reconciledAt);
      if (options?.vaultInstanceKey !== undefined) {
        this.setMetaValue(txDb, "vault_instance_key", options.vaultInstanceKey);
      }
      if (options?.indexDirty !== undefined) {
        this.setMetaValue(txDb, "index_dirty", options.indexDirty ? "1" : "0");
      }
      if (hasRowDeltas) {
        this.cachedCounts = null;
      }
      return {
        counts: this.getCounts(),
        scopeCounts: this.getScopeCounts(),
        ownedBlobShas: this.listOwnedBlobShas(),
      };
    });

    return {
      updated: plan.toUpsert.length + extraUpserts.length,
      removed: plan.toRemove.length,
      reconciledAt,
      counts,
      scopeCounts,
      ownedBlobShas,
    };
  }

  /**
   * Incrementally reconciles SQLite against Vault SSOT files using `mtime + size`.
   */
  async reconcileFromVault(): Promise<{
    updated: number;
    removed: number;
    reconciledAt: string;
    counts: VaultCounts;
    scopeCounts: InspirationScopeCounts;
    ownedBlobShas: Set<string>;
  }> {
    const plan = await this.prepareIncrementalReconcile();
    return this.applyIncrementalReconcile(plan);
  }

  collectOwnedBlobShasFromSnapshot(snapshot: readonly ValidatedVaultEntity[]): Set<string> {
    const shas = new Set<string>();
    for (const { parsed } of snapshot) {
      if (parsed.type === "inspiration") {
        shas.add(parsed.data.blobSha256);
      }
    }
    return shas;
  }

  replaceAllFromSnapshot(
    snapshot: readonly ValidatedVaultEntity[],
    options?: {
      vaultInstanceKey?: string;
      indexDirty?: boolean;
    },
  ): {
    rebuiltAt: string;
    counts: VaultCounts;
    scopeCounts: InspirationScopeCounts;
    ownedBlobShas: Set<string>;
  } {
    const ownedBlobShas = this.collectOwnedBlobShasFromSnapshot(snapshot);
    const rebuiltAt = new Date().toISOString();

    const { counts, scopeCounts } = this.runInTransaction((db) => {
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

      this.setMetaValue(db, "last_reconciled_at", rebuiltAt);
      if (options?.vaultInstanceKey !== undefined) {
        this.setMetaValue(db, "vault_instance_key", options.vaultInstanceKey);
      }
      if (options?.indexDirty !== undefined) {
        this.setMetaValue(db, "index_dirty", options.indexDirty ? "1" : "0");
      }

      this.cachedCounts = null;
      return {
        counts: this.getCounts(),
        scopeCounts: this.getScopeCounts(),
      };
    });

    return {
      rebuiltAt,
      counts,
      scopeCounts,
      ownedBlobShas,
    };
  }

  /**
   * Drops and rebuilds all index tables from Vault SSOT files.
   */
  async rebuildFromVault(): Promise<{
    rebuiltAt: string;
    counts: VaultCounts;
    scopeCounts: InspirationScopeCounts;
    ownedBlobShas: Set<string>;
  }> {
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
        WHERE blob_sha256 = ? AND is_demo = 0 AND status != 'archived' AND trashed_at IS NULL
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

  hasNonDemoContent(): boolean {
    const db = this.requireDb();
    const row = db
      .prepare(
        `SELECT (
          EXISTS(SELECT 1 FROM inspirations_index WHERE is_demo = 0) OR
          EXISTS(SELECT 1 FROM boards_index WHERE is_demo = 0) OR
          EXISTS(SELECT 1 FROM tastes_index WHERE is_demo = 0) OR
          EXISTS(SELECT 1 FROM components_index WHERE is_demo = 0)
        ) AS found`,
      )
      .get() as { found?: number } | undefined;
    return row?.found === 1;
  }

  listOwnedBlobShas(): Set<string> {
    const db = this.requireDb();
    const rows = db.prepare("SELECT DISTINCT blob_sha256 FROM inspirations_index").all() as Array<{
      blob_sha256: string;
    }>;
    return new Set(rows.map((row) => row.blob_sha256));
  }

  hasInspirationWithBlobSha256(sha256: string): boolean {
    const db = this.requireDb();
    const row = db
      .prepare("SELECT 1 AS found FROM inspirations_index WHERE blob_sha256 = ? LIMIT 1")
      .get(sha256) as { found?: number } | undefined;
    return row?.found === 1;
  }

  getInspirationBlobSha256(id: string): string | null {
    const db = this.requireDb();
    const row = db.prepare("SELECT blob_sha256 FROM inspirations_index WHERE id = ?").get(id) as
      | { blob_sha256?: string }
      | undefined;
    return row?.blob_sha256 ?? null;
  }

  private buildInspirationFilterSql(query: {
    includeDemo: boolean;
    status?: string;
    boardSlug?: string;
    unassignedOnly?: boolean;
    tag?: string;
    dimension?: string;
    mediaKind?: string;
    excludedFromTaste?: boolean;
    onlyTrashed?: boolean;
    includeTrashed?: boolean;
  }): { clauses: string[]; whereClause: string; params: Array<string | number> } {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (query.onlyTrashed) {
      clauses.push("i.trashed_at IS NOT NULL");
    } else if (!query.includeTrashed) {
      clauses.push("i.trashed_at IS NULL");
    }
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
    if (query.unassignedOnly) {
      clauses.push("json_array_length(i.board_slugs_json) = 0");
    }
    if (query.tag) {
      clauses.push("EXISTS (SELECT 1 FROM json_each(i.tags_json) WHERE value = ?)");
      params.push(query.tag);
    }
    if (query.dimension) {
      clauses.push("EXISTS (SELECT 1 FROM json_each(i.dimensions_json) WHERE value = ?)");
      params.push(query.dimension);
    }
    if (query.mediaKind) {
      clauses.push("i.media_kind = ?");
      params.push(query.mediaKind);
    }
    if (query.excludedFromTaste !== undefined) {
      clauses.push("i.excluded_from_taste = ?");
      params.push(query.excludedFromTaste ? 1 : 0);
    }

    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    return { clauses, whereClause, params };
  }

  listInspirations(rawQuery?: ListInspirationsQuery): InspirationMeta[] {
    const query = ListInspirationsQuerySchema.parse(rawQuery ?? {});
    const db = this.requireDb();
    const { whereClause, params } = this.buildInspirationFilterSql(query);
    const rows = db
      .prepare(
        `SELECT i.meta_json FROM inspirations_index i ${whereClause}
        ORDER BY i.updated_at DESC, i.id ASC LIMIT ? OFFSET ?`,
      )
      .all(...params, query.limit, query.offset) as Array<{ meta_json: string }>;

    return rows.map((row) => JSON.parse(row.meta_json) as InspirationMeta);
  }

  listInspirationsPage(rawInput?: InspirationListPageInput): InspirationListPageOutput {
    const query = InspirationListPageInputSchema.parse(rawInput ?? {});
    const db = this.requireDb();
    const { clauses, whereClause, params } = this.buildInspirationFilterSql(query);

    const total =
      clauses.length === 0
        ? this.getCounts().inspirations
        : (
            db
              .prepare(`SELECT COUNT(*) AS count FROM inspirations_index i ${whereClause}`)
              .get(...params) as { count: number }
          ).count;

    const rows = db
      .prepare(
        `SELECT i.meta_json FROM inspirations_index i ${whereClause}
        ORDER BY i.updated_at DESC, i.id ASC LIMIT ? OFFSET ?`,
      )
      .all(...params, query.limit, query.offset) as Array<{ meta_json: string }>;

    const items = rows.map((row) =>
      toInspirationListItem(JSON.parse(row.meta_json) as InspirationMeta, query.compact),
    );
    const hasMore = query.offset + items.length < total;
    return {
      items,
      total,
      hasMore,
      nextOffset: hasMore ? query.offset + items.length : null,
    };
  }

  searchInspirations(rawInput: SearchInspirationsInput): InspirationMeta[] {
    const input = SearchInspirationsInputSchema.parse(rawInput);
    const db = this.requireDb();

    if (input.query.trim().length === 0) {
      return this.listInspirations({
        boardSlug: input.boardSlug,
        status: input.status,
        onlyTrashed: input.onlyTrashed,
        includeTrashed: input.includeTrashed,
        limit: input.limit,
      });
    }

    const ftsQuery = sanitizeFtsQuery(input.query);
    if (!ftsQuery) {
      return [];
    }

    const clauses: string[] = ["f.entity_type = 'inspiration'", "search_fts MATCH ?"];
    const params: Array<string | number> = [ftsQuery];

    if (input.onlyTrashed) {
      clauses.push("i.trashed_at IS NOT NULL");
    } else if (!input.includeTrashed) {
      clauses.push("i.trashed_at IS NULL");
    }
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

    if (input.onlyTrashed) {
      clauses.push("i.trashed_at IS NOT NULL");
    } else if (!input.includeTrashed) {
      clauses.push("i.trashed_at IS NULL");
    }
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

  listTrashedInspirations(): InspirationMeta[] {
    const db = this.requireDb();
    const rows = db
      .prepare(
        `SELECT meta_json FROM inspirations_index
        WHERE trashed_at IS NOT NULL
        ORDER BY updated_at DESC, id ASC`,
      )
      .all() as Array<{ meta_json: string }>;
    return rows.map((row) => JSON.parse(row.meta_json) as InspirationMeta);
  }

  listBoards(): BoardEntity[] {
    const db = this.requireDb();
    const rows = db
      .prepare("SELECT meta_json FROM boards_index ORDER BY updated_at DESC")
      .all() as Array<{ meta_json: string }>;
    return rows.map((row) => {
      const board = JSON.parse(row.meta_json) as BoardEntity;
      return { ...board, parentId: board.parentId ?? null };
    });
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
