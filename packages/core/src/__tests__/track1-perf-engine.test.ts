import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  ImportImageInputSchema,
  type InspirationMeta,
  InspirationMetaSchema,
  oklchToDisplayHex,
  THUMB_SIZES,
  type VaultEvent,
} from "@bower/shared";
import sharp from "sharp";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  getThumbPath,
  getThumbWorkerPoolStats,
  SqliteIndexManager,
  shutdownThumbWorkerPool,
  VaultManager,
} from "../index.js";
import { cleanupTestEnvironment, createSamplePng, createTempWorkspace } from "./test-fixtures.js";

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupTestEnvironment();
});

afterAll(async () => {
  await shutdownThumbWorkerPool();
});

describe("Track 1 Core Performance Engine (P0-1 / P0-3 / P0-5 / P1-7 / P2-14)", () => {
  it("generates multi-size thumbnails in worker_threads, deduplicates concurrent misses, serves LRU hits with 0 blob reads, and clears LRU across vaults/GC", async () => {
    const workspaceA = await createTempWorkspace();
    const workspaceB = await createTempWorkspace();
    const vault = new VaultManager({ cacheRootOverride: workspaceA.cacheRoot });

    try {
      const statusA = await vault.open(workspaceA.vaultDir, {
        name: "Media Engine Vault A",
        createIfMissing: true,
      });
      if (!statusA.cacheDir) {
        throw new Error("Expected cacheDir");
      }

      const png = await createSamplePng({ width: 960, height: 480, rgb: [45, 110, 220] });
      const imported = await vault.importImage({
        bytes: new Uint8Array(png),
        fileName: "hero-shot.png",
        title: "Hero Shot",
      });
      const sha = imported.inspiration.blobSha256;

      // Eagerly generated sizes: 96, 240, 480
      for (const size of [96, 240, 480] as const) {
        const thumbPath = getThumbPath(statusA.cacheDir, sha, size);
        const meta = await sharp(await fsp.readFile(thumbPath)).metadata();
        expect(meta.format).toBe("webp");
        expect(meta.width).toBe(size);
      }
      expect(vault.getThumbCacheStats().lruSize).toBeGreaterThanOrEqual(3);

      // Concurrent 960px cache misses coalesce into a single worker transcode
      const statsBefore = getThumbWorkerPoolStats();
      const readBlobSpy = vi.spyOn(vault, "resolveBlobFileAsync");
      const concurrentResults = await Promise.all(
        Array.from({ length: 6 }, () => vault.resolveOrGenerateThumbEntry(sha, 960)),
      );
      const statsAfter = getThumbWorkerPoolStats();

      expect(readBlobSpy).toHaveBeenCalledTimes(1);
      expect(statsAfter.completedJobs - statsBefore.completedJobs).toBe(1);
      expect(concurrentResults[0]?.workerThreadId).toBeGreaterThan(0);
      for (const res of concurrentResults) {
        expect(res.thumbAbsPath).toBe(concurrentResults[0]?.thumbAbsPath);
        expect(res.etag).toBe(concurrentResults[0]?.etag);
      }
      const meta960 = await sharp(
        await fsp.readFile(getThumbPath(statusA.cacheDir, sha, 960)),
      ).metadata();
      expect(meta960.width).toBe(960);

      // Subsequent LRU hit performs ZERO blob reads and ZERO worker/sharp transcodes
      readBlobSpy.mockClear();
      const workerCountBeforeHit = getThumbWorkerPoolStats().completedJobs;
      const warmHit = await vault.resolveOrGenerateThumbEntry(sha, 960);
      expect(warmHit.cacheHit).toBe(true);
      expect(warmHit.workerThreadId).toBeNull();
      expect(readBlobSpy).not.toHaveBeenCalled();
      expect(getThumbWorkerPoolStats().completedJobs).toBe(workerCountBeforeHit);

      // Switching vaults clears LRU cleanly (no cross-vault leakage)
      await vault.open(workspaceB.vaultDir, { name: "Vault B", createIfMissing: true });
      expect(vault.getThumbCacheStats().lruSize).toBe(0);

      // Reopen Vault A, warm 4 sizes, then delete & GC -> removes all 4 thumb files & evicts LRU
      await vault.open(workspaceA.vaultDir, { createIfMissing: false });
      for (const size of THUMB_SIZES) {
        await vault.resolveOrGenerateThumbEntry(sha, size);
      }
      expect(vault.getThumbCacheStats().lruSize).toBe(4);
      await vault.deleteInspiration({ id: imported.inspiration.id, collectGarbage: true });
      expect(vault.getThumbCacheStats().lruSize).toBe(0);
      for (const size of THUMB_SIZES) {
        await expect(fsp.stat(getThumbPath(statusA.cacheDir, sha, size))).rejects.toThrow();
      }
    } finally {
      await vault.close();
    }
  });

  it("paginates 500 inspirations with compact payload <= 256 KiB and precomputed paletteHex while keeping get(id) full", async () => {
    const workspace = await createTempWorkspace();
    const vault = new VaultManager({ cacheRootOverride: workspace.cacheRoot });

    try {
      await vault.open(workspace.vaultDir, { name: "ListPage Vault", createIfMissing: true });
      const nowIso = "2026-12-14T00:00:00.000Z";
      const heavyNotes = "N".repeat(1500);
      const samplePalette = ["oklch(0.55 0.2 255)", "oklch(0.92 0.015 80)", "oklch(0.24 0.03 240)"];

      for (let start = 0; start < 500; start += 25) {
        const end = Math.min(500, start + 25);
        await Promise.all(
          Array.from({ length: end - start }, (_, offset) => {
            const i = start + offset;
            const id = `insp_page_${String(i).padStart(3, "0")}`;
            const sha = crypto.createHash("sha256").update(`page-blob-${i}`).digest("hex");
            const meta: InspirationMeta = InspirationMetaSchema.parse({
              id,
              instanceUid: crypto.randomUUID(),
              blobSha256: sha,
              mimeType: "image/webp",
              ext: "webp",
              sizeBytes: 32_768,
              width: 960,
              height: 640,
              title: `Page Inspiration ${i}`,
              notes: heavyNotes,
              captureSource: "manual",
              boardSlugs: i % 2 === 0 ? ["editorial"] : [],
              tags: [`tag-${i % 8}`],
              dimensions: ["color", "layout"],
              paletteOklch: samplePalette,
              aiAnalysis: {
                summary: `AI summary ${i} `.repeat(20),
                suggestedTags: ["editorial", "color"],
                suggestedDimensions: ["layout"],
                notes: "Detailed AI analysis notes ".repeat(20),
                provider: "gemini",
                model: "gemini-2.5-flash",
                analyzedAt: nowIso,
              },
              status: "active",
              createdAt: nowIso,
              updatedAt: nowIso,
            });
            return fsp.writeFile(
              path.join(workspace.vaultDir, "inspirations", "meta", `${id}.json`),
              JSON.stringify(meta),
              "utf8",
            );
          }),
        );
      }

      await vault.rebuildIndex();

      const page = vault.listInspirationsPage({ offset: 0, limit: 60, compact: true });
      expect(page.total).toBe(500);
      expect(page.items).toHaveLength(60);
      expect(page.hasMore).toBe(true);
      expect(page.nextOffset).toBe(60);

      const serializedBytes = Buffer.byteLength(JSON.stringify(page), "utf8");
      expect(serializedBytes).toBeLessThanOrEqual(256 * 1024);

      const expectedHex = samplePalette.map((swatch) => oklchToDisplayHex(swatch));
      for (const item of page.items) {
        expect(item.aiAnalysis).toBeUndefined();
        expect(item.notes.length).toBeLessThanOrEqual(200);
        expect(item.paletteHex).toEqual(expectedHex);
      }

      const firstId = page.items[0]?.id;
      if (!firstId) {
        throw new Error("Expected first inspiration id");
      }
      const fullDetail = await vault.getInspiration(firstId);
      expect(fullDetail?.notes).toHaveLength(1500);
      expect(fullDetail?.aiAnalysis?.summary).toContain("AI summary");
    } finally {
      await vault.close();
    }
  });

  it("emits incremental VaultEvent payloads with counts and requiresFullRefresh, rejects clientClipId on binary import, and maintains O(1) counts", async () => {
    const workspace = await createTempWorkspace();
    const vault = new VaultManager({ cacheRootOverride: workspace.cacheRoot });
    const events: VaultEvent[] = [];
    vault.onVaultEvent((ev) => events.push(ev));

    try {
      await vault.open(workspace.vaultDir, { name: "Events Vault", createIfMissing: true });
      const png = new Uint8Array(await createSamplePng({ width: 200, height: 150 }));

      // C4 strictness: reject clientClipId alongside binary bytes
      expect(
        ImportImageInputSchema.safeParse({
          bytes: png,
          clientClipId: "clip_rejected",
        }).success,
      ).toBe(false);

      const imported = await vault.importImage({
        bytes: png,
        fileName: "binary-import.png",
        title: "Binary Import",
      });
      const createdEv = events.find((e) => e.type === "inspiration:created");
      expect(createdEv).toMatchObject({
        type: "inspiration:created",
        entity: "inspiration",
        action: "created",
        id: imported.inspiration.id,
        requiresFullRefresh: false,
        counts: { inspirations: 1, boards: 0, tastes: 1, components: 0 },
      });
      if (createdEv?.type === "inspiration:created") {
        expect(createdEv.inspiration.paletteHex?.length).toBeGreaterThan(0);
      }

      events.length = 0;
      await vault.updateInspiration({ id: imported.inspiration.id, title: "Updated Binary" });
      expect(events[0]).toMatchObject({
        type: "inspiration:updated",
        entity: "inspiration",
        action: "updated",
        id: imported.inspiration.id,
        requiresFullRefresh: false,
      });

      events.length = 0;
      await vault.upsertBoard({ slug: "ref-board", name: "Ref Board" });
      expect(events[0]).toMatchObject({
        type: "board:upserted",
        entity: "board",
        action: "created",
        slug: "ref-board",
        counts: { inspirations: 1, boards: 1, tastes: 1, components: 0 },
        requiresFullRefresh: false,
      });

      events.length = 0;
      await vault.deleteBoard("ref-board");
      expect(events[0]).toMatchObject({
        type: "board:deleted",
        entity: "board",
        action: "deleted",
        slug: "ref-board",
        counts: { inspirations: 1, boards: 0, tastes: 1, components: 0 },
        requiresFullRefresh: false,
      });

      events.length = 0;
      await vault.deleteInspiration({ id: imported.inspiration.id });
      expect(events[0]).toMatchObject({
        type: "inspiration:deleted",
        entity: "inspiration",
        action: "deleted",
        id: imported.inspiration.id,
        counts: { inspirations: 0, boards: 0, tastes: 1, components: 0 },
        requiresFullRefresh: false,
      });
    } finally {
      await vault.close();
    }
  });

  it("cold-starts cleanly via single-scan incremental reconcileFromVault without replaceAllFromSnapshot, falls back when indexDirty=1, and supports deferStarterDemo", async () => {
    const workspace = await createTempWorkspace();
    const vault = new VaultManager({ cacheRootOverride: workspace.cacheRoot });

    try {
      // 1. deferStarterDemo: true skips inline seeding on open, then seedStarterDemoIfNeeded seeds later
      const initialStatus = await vault.open(workspace.vaultDir, {
        name: "Incremental Cold Start",
        createIfMissing: true,
        seedStarterDemo: true,
        deferStarterDemo: true,
      });
      expect(initialStatus.counts.inspirations).toBe(0);
      expect(initialStatus.manifest?.starterDemoSeeded).toBeUndefined();

      const deferredEvents: VaultEvent[] = [];
      const unsub = vault.onVaultEvent((ev) => deferredEvents.push(ev));
      const seeded = await vault.seedStarterDemoIfNeeded();
      unsub();
      expect(seeded).toBe(true);
      expect(vault.getStatus().counts.inspirations).toBe(5);
      expect(deferredEvents).toContainEqual(
        expect.objectContaining({
          type: "entity-mutation",
          entity: "vault",
          action: "demo-restored",
          requiresFullRefresh: true,
        }),
      );

      const cacheDir = vault.getStatus().cacheDir;
      if (!cacheDir) {
        throw new Error("Expected cacheDir");
      }
      await vault.close();

      // 2. Clean cold reopen -> 1 single scanVaultEntitiesForDir, ZERO replaceAllFromSnapshot
      const scanSpy = vi.spyOn(SqliteIndexManager, "scanVaultEntitiesForDir");
      const replaceSpy = vi.spyOn(SqliteIndexManager.prototype, "replaceAllFromSnapshot");

      const warmVault = new VaultManager({ cacheRootOverride: workspace.cacheRoot });
      await warmVault.open(workspace.vaultDir, { createIfMissing: false });
      expect(scanSpy).toHaveBeenCalledTimes(1);
      expect(replaceSpy).not.toHaveBeenCalled();
      expect(warmVault.getStatus().counts.inspirations).toBe(5);
      await warmVault.close();

      // 3. Mark index_dirty = '1' -> next open MUST force full replaceAllFromSnapshot
      scanSpy.mockClear();
      replaceSpy.mockClear();
      const directIdx = new SqliteIndexManager(workspace.vaultDir, cacheDir);
      directIdx.open();
      directIdx.setIndexDirty(true);
      directIdx.close();

      const dirtyReopenVault = new VaultManager({ cacheRootOverride: workspace.cacheRoot });
      await dirtyReopenVault.open(workspace.vaultDir, { createIfMissing: false });
      expect(scanSpy).toHaveBeenCalledTimes(1);
      expect(replaceSpy).toHaveBeenCalledTimes(1);
      expect(dirtyReopenVault.getStatus().counts.inspirations).toBe(5);
      await dirtyReopenVault.close();
    } finally {
      await vault.close();
    }
  });
});
