import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  BowerError,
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
  MAX_THUMB_WORKER_PENDING_JOBS,
  SqliteIndexManager,
  shutdownThumbWorkerPool,
  ThumbWorkerPool,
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
      const warmDurationsMs: number[] = [];
      let warmHit = await vault.resolveOrGenerateThumbEntry(sha, 960);
      for (let i = 0; i < 50; i += 1) {
        const tHit0 = performance.now();
        warmHit = await vault.resolveOrGenerateThumbEntry(sha, 960);
        warmDurationsMs.push(performance.now() - tHit0);
      }
      const sortedWarm = [...warmDurationsMs].sort((a, b) => a - b);
      const warmP50Ms = sortedWarm[Math.floor(0.5 * sortedWarm.length)] ?? 0;
      const warmP95Ms =
        sortedWarm[Math.min(sortedWarm.length - 1, Math.ceil(0.95 * sortedWarm.length) - 1)] ?? 0;
      console.info(
        JSON.stringify({
          benchmark: "warm_thumb_lru_hit",
          runs: warmDurationsMs.length,
          p50Ms: Number(warmP50Ms.toFixed(3)),
          p95Ms: Number(warmP95Ms.toFixed(3)),
          maxMs: Number(Math.max(...warmDurationsMs).toFixed(3)),
        }),
      );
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
      console.info(
        JSON.stringify({
          benchmark: "list_page_500_compact_60",
          total: page.total,
          itemCount: page.items.length,
          serializedBytes,
        }),
      );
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

  it("[CORE-NB02] permanent ThumbWorkerPool shutdown rejects late transcode calls without reviving workers", async () => {
    const workspace = await createTempWorkspace();
    const pool = new ThumbWorkerPool();
    const sourcePath = path.join(workspace.vaultDir, "source.png");
    const destPath = path.join(workspace.cacheRoot, "out.webp");
    await fsp.mkdir(path.dirname(sourcePath), { recursive: true });
    await fsp.mkdir(path.dirname(destPath), { recursive: true });
    await fsp.writeFile(sourcePath, await createSamplePng({ width: 120, height: 90 }));

    const first = await pool.transcode({ sourcePath, destPath, size: 96, quality: 80 });
    expect(first.workerThreadId).toBeGreaterThan(0);
    expect(pool.getStats().activeWorkers).toBe(1);

    // Non-permanent shutdown remains reusable (for unit tests)
    await pool.shutdown();
    expect(pool.getStats().activeWorkers).toBe(0);
    const second = await pool.transcode({ sourcePath, destPath, size: 96, quality: 80 });
    expect(second.workerThreadId).toBeGreaterThan(0);

    // Permanent shutdown forbids worker revival
    await pool.shutdown({ permanent: true });
    expect(pool.getStats().activeWorkers).toBe(0);
    await expect(
      pool.transcode({ sourcePath, destPath, size: 96, quality: 80 }),
    ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
    expect(pool.getStats().activeWorkers).toBe(0);
  });

  it("[CORE-NB04 & UI-NB2] pins deferred starter demo to originating session and computes full 75-item scopeCounts", async () => {
    const workspaceA = await createTempWorkspace();
    const workspaceB = await createTempWorkspace();
    const vault = new VaultManager({ cacheRootOverride: workspaceA.cacheRoot });

    try {
      const statusA = await vault.open(workspaceA.vaultDir, {
        name: "Vault A",
        createIfMissing: true,
        seedStarterDemo: true,
        deferStarterDemo: true,
      });
      const sessionA = {
        vaultInstanceKey: statusA.vaultInstanceKey,
        vaultEpoch: statusA.vaultEpoch,
      };

      // Switch to empty Vault B before deferred demo runs for Vault A
      const statusB = await vault.open(workspaceB.vaultDir, {
        name: "Vault B",
        createIfMissing: true,
        seedStarterDemo: true,
        deferStarterDemo: true,
      });
      const sessionB = {
        vaultInstanceKey: statusB.vaultInstanceKey,
        vaultEpoch: statusB.vaultEpoch,
      };

      const staleResult = await vault.seedDeferredStarterDemoIfNeeded(sessionA);
      expect(staleResult).toBe(false);
      expect(vault.getStatus().counts.inspirations).toBe(0);

      const liveResult = await vault.seedDeferredStarterDemoIfNeeded(sessionB);
      expect(liveResult).toBe(true);
      expect(vault.getStatus().counts.inspirations).toBe(5);

      // [UI-NB2] Add 70 personal items (60 on board-alpha, 10 inbox, 5 excluded) -> total 75 with 5 demo
      await vault.upsertBoard({ slug: "board-alpha", name: "Board Alpha" });
      const nowIso = "2026-12-14T01:00:00.000Z";
      for (let i = 0; i < 70; i += 1) {
        const id = `insp_scope_${String(i).padStart(3, "0")}`;
        const meta: InspirationMeta = InspirationMetaSchema.parse({
          id,
          instanceUid: crypto.randomUUID(),
          blobSha256: crypto.createHash("sha256").update(`scope-blob-${i}`).digest("hex"),
          mimeType: "image/webp",
          ext: "webp",
          sizeBytes: 2048,
          width: 800,
          height: 600,
          title: `Scope Item ${i}`,
          notes: "",
          captureSource: "manual",
          boardSlugs: i < 60 ? ["board-alpha"] : [],
          tags: [],
          paletteOklch: ["oklch(0.55 0.2 255)"],
          excludedFromTaste: i >= 65,
          status: "active",
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        await fsp.writeFile(
          path.join(workspaceB.vaultDir, "inspirations", "meta", `${id}.json`),
          JSON.stringify(meta),
          "utf8",
        );
      }
      await vault.rebuildIndex();

      const page1 = vault.listInspirationsPage({ offset: 0, limit: 60, compact: true });
      expect(page1.items).toHaveLength(60);
      expect(page1.total).toBe(75);
      expect(page1.hasMore).toBe(true);
      expect(page1.nextOffset).toBe(60);

      const fullStatus = vault.getStatus();
      expect(fullStatus.scopeCounts).toEqual({
        all: 75,
        inbox: 10,
        personalTotal: 70,
        personalEvidence: 65,
        byBoard: {
          "starter-demo": 5,
          "board-alpha": 60,
        },
      });
    } finally {
      await vault.close();
    }
  });

  it("[R1-B2] refuses incremental cold open when vault_meta.vault_instance_key is missing, rebuilds full snapshot, and then resumes incremental opens", async () => {
    const workspaceA = await createTempWorkspace();
    const workspaceB = await createTempWorkspace();

    const vaultA = new VaultManager({ cacheRootOverride: workspaceA.cacheRoot });
    const statusA = await vaultA.open(workspaceA.vaultDir, {
      name: "Shared Vault ID",
      createIfMissing: true,
    });
    if (!statusA.indexDbPath) {
      throw new Error("Expected indexDbPath");
    }

    const png = await createSamplePng({ width: 160, height: 120, rgb: [55, 95, 195] });
    const importedA = await vaultA.importImage({
      bytes: new Uint8Array(png),
      fileName: "b2-shot.png",
      title: "Before",
    });
    await vaultA.close();

    // Clone VaultA to VaultB keeping the exact same vaultId and relative file path,
    // replacing 6-byte "Before" with 6-byte "VaultB" and restoring exact mtime/atime.
    await fsp.cp(workspaceA.vaultDir, workspaceB.vaultDir, { recursive: true });
    const metaPathA = path.join(
      workspaceA.vaultDir,
      "inspirations",
      "meta",
      `${importedA.inspiration.id}.json`,
    );
    const metaPathB = path.join(
      workspaceB.vaultDir,
      "inspirations",
      "meta",
      `${importedA.inspiration.id}.json`,
    );
    const statA = await fsp.stat(metaPathA);
    const rawMetaA = await fsp.readFile(metaPathA, "utf8");
    const rawMetaB = rawMetaA.replace('"title": "Before"', '"title": "VaultB"');
    expect(Buffer.byteLength(rawMetaB, "utf8")).toBe(Buffer.byteLength(rawMetaA, "utf8"));
    await fsp.writeFile(metaPathB, rawMetaB, "utf8");
    await fsp.utimes(metaPathB, statA.atime, statA.mtime);

    // Simulate legacy v2 cache missing index_meta.vault_instance_key
    const db = new DatabaseSync(statusA.indexDbPath);
    db.exec("DELETE FROM index_meta WHERE key = 'vault_instance_key'");
    db.close();

    const replaceSpy = vi.spyOn(SqliteIndexManager.prototype, "replaceAllFromSnapshot");
    const incSpy = vi.spyOn(SqliteIndexManager.prototype, "applyIncrementalReconcile");

    const vaultB = new VaultManager({ cacheRootOverride: workspaceA.cacheRoot });
    try {
      const statusB = await vaultB.open(workspaceB.vaultDir, { createIfMissing: false });
      expect(replaceSpy).toHaveBeenCalledTimes(1);
      expect(incSpy).not.toHaveBeenCalled();
      expect(vaultB.listInspirations()[0]?.title).toBe("VaultB");
      expect(vaultB.listInspirationsPage({ compact: true }).items[0]?.title).toBe("VaultB");
      await vaultB.close();

      // Reopen VaultB after vault_instance_key was persisted -> must hit incremental path
      replaceSpy.mockClear();
      incSpy.mockClear();
      const statusB2 = await vaultB.open(workspaceB.vaultDir, { createIfMissing: false });
      expect(statusB2.vaultInstanceKey).toBe(statusB.vaultInstanceKey);
      expect(incSpy).toHaveBeenCalledTimes(1);
      expect(replaceSpy).not.toHaveBeenCalled();
      expect(vaultB.listInspirations()[0]?.title).toBe("VaultB");
    } finally {
      await vaultB.close();
    }
  });

  it("[R1-Core-NB1] persists index_dirty = '1' prior to SSOT writes and forces full rebuild recovery after mid-commit crash", async () => {
    const workspace = await createTempWorkspace();
    let indexDbPath = "";
    let dirtySeenInCommitHook = false;

    const vault = new VaultManager({
      cacheRootOverride: workspace.cacheRoot,
      testHooks: {
        beforeImportMetaCommit: () => {
          const roDb = new DatabaseSync(indexDbPath, { readOnly: true });
          try {
            const row = roDb
              .prepare("SELECT value FROM index_meta WHERE key = 'index_dirty'")
              .get() as { value?: string } | undefined;
            dirtySeenInCommitHook = row?.value === "1";
          } finally {
            roDb.close();
          }
        },
      },
    });

    try {
      const status = await vault.open(workspace.vaultDir, {
        name: "Crash Recovery Vault",
        createIfMissing: true,
      });
      if (!status.indexDbPath) {
        throw new Error("Expected indexDbPath");
      }
      indexDbPath = status.indexDbPath;

      const syncSpy = vi
        .spyOn(SqliteIndexManager.prototype, "syncInspirationFile")
        .mockRejectedValueOnce(new BowerError("INDEX_ERROR", "Simulated crash after meta commit"));

      const png = await createSamplePng({ width: 120, height: 90, rgb: [190, 80, 40] });
      await expect(
        vault.importImage({
          bytes: new Uint8Array(png),
          fileName: "crash-test.png",
          title: "Recovered After Crash",
        }),
      ).rejects.toMatchObject({ code: "INDEX_ERROR" });
      syncSpy.mockRestore();

      expect(dirtySeenInCommitHook).toBe(true);
      await vault.close();

      // Confirm index_dirty = '1' persisted on disk before reopen
      const checkDb = new DatabaseSync(indexDbPath, { readOnly: true });
      const persistedRow = checkDb
        .prepare("SELECT value FROM index_meta WHERE key = 'index_dirty'")
        .get() as { value?: string } | undefined;
      checkDb.close();
      expect(persistedRow?.value).toBe("1");

      // Fresh open MUST detect index_dirty and run full replaceAllFromSnapshot recovery
      const replaceSpy = vi.spyOn(SqliteIndexManager.prototype, "replaceAllFromSnapshot");
      const recoveredVault = new VaultManager({ cacheRootOverride: workspace.cacheRoot });
      try {
        await recoveredVault.open(workspace.vaultDir, { createIfMissing: false });
        expect(replaceSpy).toHaveBeenCalledTimes(1);
        const items = recoveredVault.listInspirations();
        expect(items).toHaveLength(1);
        expect(items[0]?.title).toBe("Recovered After Crash");
      } finally {
        await recoveredVault.close();
      }
    } finally {
      await vault.close();
    }
  });

  it("[R1-Core-NB2 & Spotcheck-NB1] lazily resolves and caches sharp module path on first transcode and caps pending queue capacity", async () => {
    const workspace = await createTempWorkspace();
    expect(MAX_THUMB_WORKER_PENDING_JOBS).toBe(128);

    // Lazy resolution: constructing ThumbWorkerPool never invokes resolveSharpPath until first transcode
    const failingResolver = vi.fn(() => {
      throw new BowerError("INTERNAL_ERROR", "Missing sharp in test environment");
    });
    const failingPool = new ThumbWorkerPool({ resolveSharpPath: failingResolver });
    expect(failingResolver).not.toHaveBeenCalled();
    const sourcePath = path.join(workspace.vaultDir, "nb2-source.png");
    await fsp.mkdir(path.dirname(sourcePath), { recursive: true });
    await fsp.writeFile(sourcePath, await createSamplePng({ width: 200, height: 150 }));
    await expect(
      failingPool.transcode({
        sourcePath,
        destPath: path.join(workspace.cacheRoot, "nb2-fail.webp"),
        size: 96,
        quality: 80,
      }),
    ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
    expect(failingResolver).toHaveBeenCalledTimes(1);
    await failingPool.shutdown({ permanent: true });

    const defaultPool = new ThumbWorkerPool();
    const resolvedSharpPath = (
      defaultPool as unknown as { getSharpModulePath: () => string }
    ).getSharpModulePath();
    await defaultPool.shutdown({ permanent: true });
    const cachedResolver = vi.fn(() => resolvedSharpPath);

    const pool = new ThumbWorkerPool({ maxPendingJobs: 2, resolveSharpPath: cachedResolver });
    expect(cachedResolver).not.toHaveBeenCalled();
    const existsSpy = vi.spyOn(fs, "existsSync");

    try {
      const p1 = pool.transcode({
        sourcePath,
        destPath: path.join(workspace.cacheRoot, "nb2-1.webp"),
        size: 96,
        quality: 80,
      });
      const p2 = pool.transcode({
        sourcePath,
        destPath: path.join(workspace.cacheRoot, "nb2-2.webp"),
        size: 240,
        quality: 80,
      });
      const p3 = pool.transcode({
        sourcePath,
        destPath: path.join(workspace.cacheRoot, "nb2-3.webp"),
        size: 480,
        quality: 80,
      });

      await expect(p3).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.sizeBytes).toBeGreaterThan(0);
      expect(r2.sizeBytes).toBeGreaterThan(0);
      expect(cachedResolver).toHaveBeenCalledTimes(1);
      expect(existsSpy).not.toHaveBeenCalled();
    } finally {
      await pool.shutdown({ permanent: true });
    }
  });

  it("[R1-UI-NB2] filters unassigned inbox items at SQL level before LIMIT/OFFSET pagination", async () => {
    const workspace = await createTempWorkspace();
    const vault = new VaultManager({ cacheRootOverride: workspace.cacheRoot });

    try {
      await vault.open(workspace.vaultDir, { name: "Inbox SQL Filter", createIfMissing: true });
      await vault.upsertBoard({ slug: "ref-board", name: "Reference Board" });

      for (let i = 0; i < 200; i += 1) {
        const id = `insp_board_${String(i).padStart(3, "0")}`;
        const meta: InspirationMeta = InspirationMetaSchema.parse({
          id,
          instanceUid: crypto.randomUUID(),
          blobSha256: crypto.createHash("sha256").update(`board-item-${i}`).digest("hex"),
          mimeType: "image/webp",
          ext: "webp",
          sizeBytes: 1024,
          title: `Board Item ${i}`,
          notes: "",
          captureSource: "manual",
          boardSlugs: ["ref-board"],
          tags: [],
          paletteOklch: ["oklch(0.55 0.2 255)"],
          status: "active",
          createdAt: "2026-12-14T10:00:00.000Z",
          updatedAt: "2026-12-14T10:00:00.000Z",
        });
        await fsp.writeFile(
          path.join(workspace.vaultDir, "inspirations", "meta", `${id}.json`),
          JSON.stringify(meta),
          "utf8",
        );
      }

      const inboxMeta: InspirationMeta = InspirationMetaSchema.parse({
        id: "insp_inbox_201",
        instanceUid: crypto.randomUUID(),
        blobSha256: crypto.createHash("sha256").update("inbox-item-201").digest("hex"),
        mimeType: "image/webp",
        ext: "webp",
        sizeBytes: 1024,
        title: "Lonely Inbox Item 201",
        notes: "",
        captureSource: "manual",
        boardSlugs: [],
        tags: [],
        paletteOklch: ["oklch(0.55 0.2 255)"],
        status: "active",
        createdAt: "2026-12-14T01:00:00.000Z",
        updatedAt: "2026-12-14T01:00:00.000Z",
      });
      await fsp.writeFile(
        path.join(workspace.vaultDir, "inspirations", "meta", `${inboxMeta.id}.json`),
        JSON.stringify(inboxMeta),
        "utf8",
      );

      await vault.rebuildIndex();

      const unfiltered200 = vault.listInspirationsPage({
        includeDemo: false,
        offset: 0,
        limit: 200,
        compact: true,
      });
      expect(unfiltered200.items.some((item) => item.id === inboxMeta.id)).toBe(false);

      const inboxPage = vault.listInspirationsPage({
        unassignedOnly: true,
        includeDemo: false,
        offset: 0,
        limit: 60,
        compact: true,
      });
      expect(inboxPage.total).toBe(1);
      expect(inboxPage.hasMore).toBe(false);
      expect(inboxPage.nextOffset).toBeNull();
      expect(inboxPage.items.map((item) => item.id)).toEqual([inboxMeta.id]);
    } finally {
      await vault.close();
    }
  });
});
