import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  INDEX_SCHEMA_VERSION,
  SqliteIndexManager,
  VaultManager,
  type VideoPosterExtractor,
} from "../index.js";

const tempRoots: string[] = [];
const openManagers: VaultManager[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const manager of openManagers.splice(0)) {
    await manager.close().catch(() => undefined);
  }
  for (const root of tempRoots.splice(0)) {
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

function ascii(text: string): number[] {
  return Array.from(text, (char) => char.charCodeAt(0));
}

function makeMp4Bytes(): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0, 0, 0, 20], 0);
  bytes.set(ascii("ftyp"), 4);
  bytes.set(ascii("isom"), 8);
  bytes.set([0, 0, 0, 0], 12);
  bytes.set(ascii("isom"), 16);
  bytes.set(ascii("mp41"), 20);
  return bytes;
}

async function makeGifBytes(): Promise<Uint8Array> {
  const width = 8;
  const height = 8;
  const raw = Buffer.alloc(width * height * 4 * 2);
  for (let i = 0; i < width * height; i += 1) {
    raw[i * 4] = 220;
    raw[i * 4 + 3] = 255;
  }
  for (let i = width * height; i < width * height * 2; i += 1) {
    raw[i * 4 + 2] = 200;
    raw[i * 4 + 3] = 255;
  }
  const buffer = await sharp(raw, {
    raw: { width, height: height * 2, channels: 4, pageHeight: height },
  })
    .gif({ delay: [100, 150], loop: 0 })
    .toBuffer();
  return new Uint8Array(buffer);
}

async function makePosterJpeg(): Promise<Uint8Array> {
  const buffer = await sharp({
    create: { width: 160, height: 90, channels: 3, background: { r: 20, g: 180, b: 120 } },
  })
    .jpeg({ quality: 85 })
    .toBuffer();
  return new Uint8Array(buffer);
}

describe("SQLite v2 to v3 schema rebuild and mediaKind filtering", () => {
  it("rebuilds a simulated v2 database from Vault SSOT and filters by media_kind in SQL", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-media-index-v3-"));
    tempRoots.push(root);
    const vaultDir = path.join(root, "vault");
    const cacheRoot = path.join(root, "cache");
    const posterJpeg = await makePosterJpeg();
    const extractor: VideoPosterExtractor = async () => ({
      width: 1920,
      height: 1080,
      durationMs: 12_000,
      posterJpeg,
      hasAudio: false,
    });

    const first = new VaultManager({
      cacheRootOverride: cacheRoot,
      videoPosterExtractor: extractor,
    });
    openManagers.push(first);
    const status = await first.open(vaultDir, { name: "Migration Vault", createIfMissing: true });
    if (!status.indexDbPath || !status.cacheDir) {
      throw new Error("Expected indexDbPath and cacheDir");
    }
    const indexDbPath = status.indexDbPath;

    const png = await sharp({
      create: { width: 96, height: 72, channels: 3, background: { r: 200, g: 70, b: 40 } },
    })
      .png()
      .toBuffer();
    const imageImported = await first.importImage({
      bytes: new Uint8Array(png),
      fileName: "legacy-image.png",
      title: "Legacy Image",
    });

    const gifPath = path.join(root, "legacy-gif.gif");
    await fsp.writeFile(gifPath, await makeGifBytes());
    const gifImported = await first.importMedia({ filePath: gifPath, title: "Legacy GIF" });

    const mp4Path = path.join(root, "legacy-video.mp4");
    await fsp.writeFile(mp4Path, makeMp4Bytes());
    const videoImported = await first.importMedia({ filePath: mp4Path, title: "Legacy Video" });
    expect(videoImported.inspiration.mediaKind).toBe("video");

    for (const item of [imageImported, gifImported, videoImported]) {
      const metaPath = path.join(vaultDir, "inspirations", "meta", `${item.inspiration.id}.json`);
      const meta = JSON.parse(await fsp.readFile(metaPath, "utf8")) as Record<string, unknown>;
      delete meta.mediaKind;
      await fsp.writeFile(metaPath, JSON.stringify(meta), "utf8");
    }

    await first.close();
    for (const suffix of ["", "-wal", "-shm"]) {
      await fsp.rm(`${indexDbPath}${suffix}`, { force: true });
    }
    const legacyDb = new DatabaseSync(indexDbPath);
    legacyDb.exec(`
      PRAGMA user_version = 2;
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
      INSERT INTO inspirations_index (
        id, blob_sha256, title, notes, capture_source, status, is_demo,
        excluded_from_taste, board_slugs_json, tags_json, dimensions_json,
        created_at, updated_at, meta_json
      ) VALUES (
        'stale_v2_row', '${"a".repeat(64)}', 'Stale', '', 'manual', 'active', 0,
        0, '[]', '[]', '[]',
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '{}'
      );
    `);
    legacyDb.close();

    const replaceSpy = vi.spyOn(SqliteIndexManager.prototype, "replaceAllFromSnapshot");
    const reopened = new VaultManager({
      cacheRootOverride: cacheRoot,
      videoPosterExtractor: extractor,
    });
    openManagers.push(reopened);
    const reopenedStatus = await reopened.open(vaultDir, { createIfMissing: false });
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(reopenedStatus.counts.inspirations).toBe(3);

    const roDb = new DatabaseSync(reopenedStatus.indexDbPath ?? indexDbPath, { readOnly: true });
    try {
      const versionRow = roDb.prepare("PRAGMA user_version").get() as { user_version?: number };
      expect(versionRow.user_version).toBe(INDEX_SCHEMA_VERSION);
      expect(INDEX_SCHEMA_VERSION).toBe(3);
      const columns = roDb.prepare("PRAGMA table_info(inspirations_index)").all() as Array<{
        name: string;
      }>;
      const columnNames = columns.map((column) => column.name);
      expect(columnNames).toContain("media_kind");
      expect(columnNames).toContain("mime_type");
      expect(columnNames).toContain("duration_ms");
      const stale = roDb
        .prepare("SELECT 1 AS found FROM inspirations_index WHERE id = 'stale_v2_row'")
        .get() as { found?: number } | undefined;
      expect(stale?.found).toBeUndefined();
      const rows = roDb
        .prepare(
          "SELECT id, media_kind, mime_type, duration_ms FROM inspirations_index ORDER BY media_kind",
        )
        .all() as Array<{
        id: string;
        media_kind: string;
        mime_type: string;
        duration_ms: number | null;
      }>;
      expect(rows.map((row) => row.media_kind)).toEqual(["gif", "image", "video"]);
      const videoRow = rows.find((row) => row.id === videoImported.inspiration.id);
      expect(videoRow).toMatchObject({
        media_kind: "video",
        mime_type: "video/mp4",
        duration_ms: 12_000,
      });
      const indexes = roDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
        .all() as Array<{ name: string }>;
      const indexNames = indexes.map((row) => row.name);
      expect(indexNames).toContain("idx_inspirations_media_kind");
      expect(indexNames).toContain("idx_inspiration_colors_lab");
    } finally {
      roDb.close();
    }

    expect(reopenedStatus.scopeCounts?.personalTotal).toBe(3);
    const videoOnly = reopened.listInspirations({ mediaKind: "video" });
    expect(videoOnly.map((item) => item.id)).toEqual([videoImported.inspiration.id]);
    expect(videoOnly[0]?.mimeType).toBe("video/mp4");
    const gifOnly = reopened.listInspirations({ mediaKind: "gif" });
    expect(gifOnly.map((item) => item.id)).toEqual([gifImported.inspiration.id]);
    const imageOnly = reopened.listInspirations({ mediaKind: "image" });
    expect(imageOnly.map((item) => item.id)).toEqual([imageImported.inspiration.id]);

    const page = reopened.listInspirationsPage({ mediaKind: "video", limit: 1, offset: 0 });
    expect(page.total).toBe(1);
    expect(page.hasMore).toBe(false);
    expect(page.items[0]?.id).toBe(videoImported.inspiration.id);

    const searchHits = reopened.searchInspirations({ query: "Legacy Video", limit: 10 });
    expect(searchHits.some((item) => item.id === videoImported.inspiration.id)).toBe(true);

    const targetPalette = imageImported.inspiration.paletteOklch[0];
    expect(targetPalette).toBeTruthy();
    if (targetPalette) {
      const colorMatches = reopened.filterInspirationsByColor({
        targetOklch: targetPalette,
        maxDistance: 0.5,
        includeDemo: true,
        limit: 10,
      });
      expect(
        colorMatches.some((entry) => entry.inspiration.id === imageImported.inspiration.id),
      ).toBe(true);
    }
  });
});
