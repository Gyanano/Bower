import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type BoardEntity,
  BoardEntitySchema,
  BowerError,
  type ComponentMeta,
  ComponentMetaSchema,
  type InspirationMeta,
  InspirationMetaSchema,
  type ListInspirationsQuery,
  ListInspirationsQuerySchema,
  type SearchInspirationsInput,
  SearchInspirationsInputSchema,
  type TasteManifest,
  TasteManifestSchema,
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

type IndexedEntityType = "inspiration" | "board" | "taste" | "component";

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
  | { type: "component"; data: ComponentMeta };

export interface ValidatedVaultEntity {
  item: ScannedEntityFile;
  parsed: ValidatedVaultEntityPayload;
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

/**
 * Rebuildable SQLite + FTS5 index stored strictly outside the Vault in OS cache.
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
      this.initializeSchema(db);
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

  private initializeSchema(db: DatabaseSync): void {
    db.exec(`
      CREATE TABLE IF NOT EXISTS index_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS indexed_files (
        rel_path TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        mtime_ms REAL NOT NULL,
        size_bytes INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS inspirations_index (
        id TEXT PRIMARY KEY,
        blob_sha256 TEXT NOT NULL,
        title TEXT NOT NULL,
        notes TEXT NOT NULL,
        capture_source TEXT NOT NULL,
        status TEXT NOT NULL,
        is_demo INTEGER NOT NULL DEFAULT 0,
        board_slugs_json TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        meta_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS boards_index (
        slug TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        is_demo INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        meta_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tastes_index (
        slug TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        version INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        meta_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS components_index (
        slug TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        taste_slug TEXT,
        status TEXT NOT NULL,
        version INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        meta_json TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
        entity_type UNINDEXED,
        entity_id UNINDEXED,
        title,
        body,
        tags,
        tokenize = 'unicode61 remove_diacritics 2'
      );

      CREATE INDEX IF NOT EXISTS idx_inspirations_updated_at
        ON inspirations_index (updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_inspirations_status
        ON inspirations_index (status);
    `);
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

  private runInTransaction(work: (db: DatabaseSync) => void): void {
    const db = this.requireDb();
    try {
      db.exec("BEGIN IMMEDIATE");
      work(db);
      db.exec("COMMIT");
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
    fileStat?: { relPath: string; mtimeMs: number; sizeBytes: number },
  ): void {
    db.prepare(
      `INSERT INTO inspirations_index (
        id, blob_sha256, title, notes, capture_source, status, is_demo,
        board_slugs_json, tags_json, created_at, updated_at, meta_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        blob_sha256 = excluded.blob_sha256,
        title = excluded.title,
        notes = excluded.notes,
        capture_source = excluded.capture_source,
        status = excluded.status,
        is_demo = excluded.is_demo,
        board_slugs_json = excluded.board_slugs_json,
        tags_json = excluded.tags_json,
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
      JSON.stringify(meta.boardSlugs),
      JSON.stringify(meta.tags),
      meta.createdAt,
      meta.updatedAt,
      JSON.stringify(meta),
    );

    db.prepare("DELETE FROM search_fts WHERE entity_type = 'inspiration' AND entity_id = ?").run(
      meta.id,
    );
    db.prepare(
      "INSERT INTO search_fts (entity_type, entity_id, title, body, tags) VALUES (?, ?, ?, ?, ?)",
    ).run(
      "inspiration",
      meta.id,
      meta.title,
      `${meta.notes} ${meta.sourcePageUrl ?? ""}`.trim(),
      `${meta.tags.join(" ")} ${meta.boardSlugs.join(" ")}`.trim(),
    );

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

  private upsertBoardRow(
    db: DatabaseSync,
    board: BoardEntity,
    fileStat?: { relPath: string; mtimeMs: number; sizeBytes: number },
  ): void {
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

  private upsertTasteRow(
    db: DatabaseSync,
    taste: TasteManifest,
    fileStat?: { relPath: string; mtimeMs: number; sizeBytes: number },
  ): void {
    db.prepare(
      `INSERT INTO tastes_index (slug, name, version, created_at, updated_at, meta_json)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(slug) DO UPDATE SET
        name = excluded.name,
        version = excluded.version,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        meta_json = excluded.meta_json`,
    ).run(
      taste.slug,
      taste.name,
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
    fileStat?: { relPath: string; mtimeMs: number; sizeBytes: number },
  ): void {
    db.prepare(
      `INSERT INTO components_index (
        slug, name, category, taste_slug, status, version, created_at, updated_at, meta_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(slug) DO UPDATE SET
        name = excluded.name,
        category = excluded.category,
        taste_slug = excluded.taste_slug,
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

  private deleteEntityRow(
    db: DatabaseSync,
    entityType: IndexedEntityType,
    entityId: string,
    relPath?: string,
  ): void {
    switch (entityType) {
      case "inspiration":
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
    }
    db.prepare("DELETE FROM search_fts WHERE entity_type = ? AND entity_id = ?").run(
      entityType,
      entityId,
    );
    if (relPath) {
      db.prepare("DELETE FROM indexed_files WHERE rel_path = ?").run(relPath);
    } else {
      db.prepare("DELETE FROM indexed_files WHERE entity_type = ? AND entity_id = ?").run(
        entityType,
        entityId,
      );
    }
  }

  async syncInspirationFile(meta: InspirationMeta, absPath: string): Promise<void> {
    const stat = await fsp.stat(absPath);
    const relPath = normalizeRelPath(this.vaultDir, absPath);
    this.runInTransaction((db) => {
      this.upsertInspirationRow(db, meta, {
        relPath,
        mtimeMs: stat.mtimeMs,
        sizeBytes: stat.size,
      });
    });
  }

  removeInspiration(id: string): void {
    this.runInTransaction((db) => {
      this.deleteEntityRow(db, "inspiration", id);
    });
  }

  async syncBoardFile(board: BoardEntity, absPath: string): Promise<void> {
    const stat = await fsp.stat(absPath);
    const relPath = normalizeRelPath(this.vaultDir, absPath);
    this.runInTransaction((db) => {
      this.upsertBoardRow(db, board, {
        relPath,
        mtimeMs: stat.mtimeMs,
        sizeBytes: stat.size,
      });
    });
  }

  removeBoard(slug: string): void {
    this.runInTransaction((db) => {
      this.deleteEntityRow(db, "board", slug);
    });
  }

  async syncTasteFile(taste: TasteManifest, absPath: string): Promise<void> {
    const stat = await fsp.stat(absPath);
    const relPath = normalizeRelPath(this.vaultDir, absPath);
    this.runInTransaction((db) => {
      this.upsertTasteRow(db, taste, {
        relPath,
        mtimeMs: stat.mtimeMs,
        sizeBytes: stat.size,
      });
    });
  }

  removeTaste(slug: string): void {
    this.runInTransaction((db) => {
      this.deleteEntityRow(db, "taste", slug);
    });
  }

  async syncComponentFile(component: ComponentMeta, absPath: string): Promise<void> {
    const stat = await fsp.stat(absPath);
    const relPath = normalizeRelPath(this.vaultDir, absPath);
    this.runInTransaction((db) => {
      this.upsertComponentRow(db, component, {
        relPath,
        mtimeMs: stat.mtimeMs,
        sizeBytes: stat.size,
      });
    });
  }

  removeComponent(slug: string): void {
    this.runInTransaction((db) => {
      this.deleteEntityRow(db, "component", slug);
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
      parsed: Awaited<ReturnType<SqliteIndexManager["readScannedEntity"]>>;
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
    this.runInTransaction((txDb) => {
      for (const row of toRemove) {
        this.deleteEntityRow(txDb, row.entity_type, row.entity_id, row.rel_path);
      }
      for (const { item, parsed } of toUpsert) {
        const fileStat = {
          relPath: item.relPath,
          mtimeMs: item.mtimeMs,
          sizeBytes: item.sizeBytes,
        };
        switch (parsed.type) {
          case "inspiration":
            this.upsertInspirationRow(txDb, parsed.data, fileStat);
            break;
          case "board":
            this.upsertBoardRow(txDb, parsed.data, fileStat);
            break;
          case "taste":
            this.upsertTasteRow(txDb, parsed.data, fileStat);
            break;
          case "component":
            this.upsertComponentRow(txDb, parsed.data, fileStat);
            break;
        }
      }
      txDb
        .prepare(
          `INSERT INTO index_meta (key, value) VALUES ('last_reconciled_at', ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        )
        .run(reconciledAt);
    });

    return {
      updated: toUpsert.length,
      removed: toRemove.length,
      reconciledAt,
    };
  }

  replaceAllFromSnapshot(snapshot: readonly ValidatedVaultEntity[]): {
    rebuiltAt: string;
    counts: VaultCounts;
  } {
    const rebuiltAt = new Date().toISOString();

    this.runInTransaction((db) => {
      db.exec(`
        DELETE FROM indexed_files;
        DELETE FROM inspirations_index;
        DELETE FROM boards_index;
        DELETE FROM tastes_index;
        DELETE FROM components_index;
        DELETE FROM search_fts;
      `);

      for (const { item, parsed } of snapshot) {
        const fileStat = {
          relPath: item.relPath,
          mtimeMs: item.mtimeMs,
          sizeBytes: item.sizeBytes,
        };
        switch (parsed.type) {
          case "inspiration":
            this.upsertInspirationRow(db, parsed.data, fileStat);
            break;
          case "board":
            this.upsertBoardRow(db, parsed.data, fileStat);
            break;
          case "taste":
            this.upsertTasteRow(db, parsed.data, fileStat);
            break;
          case "component":
            this.upsertComponentRow(db, parsed.data, fileStat);
            break;
        }
      }

      db.prepare(
        `INSERT INTO index_meta (key, value) VALUES ('last_reconciled_at', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(rebuiltAt);
    });

    return {
      rebuiltAt,
      counts: this.getCounts(),
    };
  }

  /**
   * Drops and rebuilds all index tables from Vault SSOT files.
   */
  async rebuildFromVault(): Promise<{ rebuiltAt: string; counts: VaultCounts }> {
    const snapshot = await this.loadValidatedVaultSnapshot();
    return this.replaceAllFromSnapshot(snapshot);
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

    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    params.push(query.limit, query.offset);

    const rows = db
      .prepare(
        `SELECT i.meta_json FROM inspirations_index i ${whereClause}
        ORDER BY i.updated_at DESC LIMIT ? OFFSET ?`,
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
