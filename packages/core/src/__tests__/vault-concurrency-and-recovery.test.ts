import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BowerError, InspirationMetaSchema } from "@bower/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  computeSha256,
  EncryptedFileSecretStore,
  resolveCanonicalPath,
  VaultManager,
} from "../index.js";
import {
  cleanupTestEnvironment,
  createSamplePng,
  createTempWorkspace,
  createTestCipher,
  openTestVault,
  readJson,
} from "./test-fixtures.js";

function createDeferred() {
  let resolve!: () => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(async () => {
  await cleanupTestEnvironment();
});

describe("[B1] importImage vs concurrent GC serialization", () => {
  it("prevents GC from deleting an in-flight imported blob before meta commit", async () => {
    const workspace = await createTempWorkspace();
    const hookEntered = createDeferred();
    const hookRelease = createDeferred();
    const lockWaitEntered = createDeferred();

    const vault = new VaultManager({
      cacheRootOverride: workspace.cacheRoot,
      testHooks: {
        beforeImportMetaCommit: async () => {
          hookEntered.resolve();
          await hookRelease.promise;
        },
        onContextLockWait: () => {
          lockWaitEntered.resolve();
        },
      },
    });

    await vault.open(workspace.vaultDir, { name: "B1 Vault", createIfMissing: true });
    const pngBytes = await createSamplePng({ width: 320, height: 240, rgb: [18, 120, 240] });
    const expectedSha = computeSha256(new Uint8Array(pngBytes));

    let gcFinishedBeforeRelease = false;
    const importPromise = vault.importImage({
      bytesBase64: pngBytes.toString("base64"),
      fileName: "inflight.png",
      title: "Inflight Image",
    });

    await hookEntered.promise;
    const gcPromise = vault.collectGarbage().then((res) => {
      gcFinishedBeforeRelease = true;
      return res;
    });

    await lockWaitEntered.promise;
    expect(gcFinishedBeforeRelease).toBe(false);

    hookRelease.resolve();
    const [importRes, gcRes] = await Promise.all([importPromise, gcPromise]);
    expect(importRes.inspiration.blobSha256).toBe(expectedSha);
    expect(gcRes.removedBlobCount).toBe(0);

    vault.close();
    const reopened = await openTestVault(workspace, { createIfMissing: false });
    const loadedMeta = await reopened.getInspiration(importRes.inspiration.id);
    expect(loadedMeta?.blobSha256).toBe(expectedSha);

    const resolvedBlob = reopened.resolveBlobFile(expectedSha);
    const diskBytes = await fsp.readFile(resolvedBlob.absPath);
    expect(computeSha256(new Uint8Array(diskBytes))).toBe(expectedSha);
  });
});

describe("[B2] openVault switch vs in-flight Vault A compound mutation", () => {
  it("never writes Vault A board changes into Vault B with matching inspiration ID", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-b2-"));
    try {
      const cacheRoot = path.join(root, "cache");
      const vaultADir = path.join(root, "vault-a");
      const vaultBDir = path.join(root, "vault-b");
      const sharedInspId = "insp_shared_001";

      const setupB = new VaultManager({ cacheRootOverride: cacheRoot });
      await setupB.open(vaultBDir, { name: "Vault B", createIfMissing: true });
      await setupB.upsertBoard({ slug: "beta", name: "Beta" });
      await setupB.upsertBoard({ slug: "keep-b", name: "Keep B" });
      const pngB = await createSamplePng({ width: 200, height: 150, rgb: [200, 40, 40] });
      const importedB = await setupB.importImage({
        bytesBase64: pngB.toString("base64"),
        fileName: "b.png",
        title: "Shared B",
        boardSlugs: ["beta", "keep-b"],
      });
      // Replace generated ID with shared deterministic ID for cross-vault collision testing.
      const origBMetaPath = path.join(
        vaultBDir,
        "inspirations",
        "meta",
        `${importedB.inspiration.id}.json`,
      );
      const sharedBMetaPath = path.join(vaultBDir, "inspirations", "meta", `${sharedInspId}.json`);
      const metaBPayload = { ...importedB.inspiration, id: sharedInspId };
      await fsp.writeFile(sharedBMetaPath, `${JSON.stringify(metaBPayload, null, 2)}\n`, "utf8");
      await fsp.rm(origBMetaPath);
      setupB.close();
      // Reconcile Vault B so its SQLite index matches sharedInspId, then capture exact baseline bytes.
      await setupB.open(vaultBDir, { createIfMissing: false });
      setupB.close();
      const baselineBBytes = await fsp.readFile(sharedBMetaPath);

      const setupA = new VaultManager({ cacheRootOverride: cacheRoot });
      await setupA.open(vaultADir, { name: "Vault A", createIfMissing: true });
      await setupA.upsertBoard({ slug: "alpha", name: "Alpha" });
      await setupA.upsertBoard({ slug: "keep-a", name: "Keep A" });
      const pngA = await createSamplePng({ width: 200, height: 150, rgb: [40, 200, 90] });
      const importedA = await setupA.importImage({
        bytesBase64: pngA.toString("base64"),
        fileName: "a.png",
        title: "Shared A",
        boardSlugs: ["alpha", "keep-a"],
      });
      const origAMetaPath = path.join(
        vaultADir,
        "inspirations",
        "meta",
        `${importedA.inspiration.id}.json`,
      );
      const sharedAMetaPath = path.join(vaultADir, "inspirations", "meta", `${sharedInspId}.json`);
      const metaAPayload = { ...importedA.inspiration, id: sharedInspId };
      await fsp.writeFile(sharedAMetaPath, `${JSON.stringify(metaAPayload, null, 2)}\n`, "utf8");
      await fsp.rm(origAMetaPath);
      setupA.close();

      const hookEntered = createDeferred();
      const hookRelease = createDeferred();
      const openWaitEntered = createDeferred();
      const manager = new VaultManager({
        cacheRootOverride: cacheRoot,
        testHooks: {
          beforeBoardRefUpdate: async () => {
            hookEntered.resolve();
            await hookRelease.promise;
          },
          onPreviousLockWait: () => {
            openWaitEntered.resolve();
          },
        },
      });
      await manager.open(vaultADir, { createIfMissing: false });

      const deletePromise = manager.deleteBoard("alpha");
      await hookEntered.promise;

      const openBPromise = manager.open(vaultBDir, { createIfMissing: false });
      await openWaitEntered.promise;
      hookRelease.resolve();

      await Promise.all([deletePromise, openBPromise]);

      // Vault A finished cleaning "alpha" while Vault B remained byte-for-byte untouched.
      const afterABytes = InspirationMetaSchema.parse(await readJson(sharedAMetaPath));
      expect(afterABytes.boardSlugs).toEqual(["keep-a"]);

      const afterBBytes = await fsp.readFile(sharedBMetaPath);
      expect(afterBBytes.equals(baselineBBytes)).toBe(true);
      expect((await manager.getInspiration(sharedInspId))?.boardSlugs).toEqual(["beta", "keep-b"]);
      expect(manager.listInspirations({ includeDemo: true })[0]?.boardSlugs).toEqual([
        "beta",
        "keep-b",
      ]);

      manager.close();
    } finally {
      await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
});

describe("[B3] two-phase openVault preserves previous vault and secret guard on failure", () => {
  it("preserves original vault and credentials guard when opening invalid or corrupt vaults", async () => {
    const workspace = await createTempWorkspace();
    const vault = new VaultManager({
      cacheRootOverride: workspace.cacheRoot,
      credentialsDir: workspace.credentialsDir,
    });
    const secretStore = new EncryptedFileSecretStore({
      credentialsDir: workspace.credentialsDir,
      cipher: createTestCipher(),
    });

    await vault.open(workspace.vaultDir, {
      name: "Primary Vault",
      createIfMissing: true,
      credentialsDir: secretStore.credentialsDir,
      onCommit: (dir) => secretStore.setVaultDirGuard(dir),
    });

    await secretStore.setAiApiKey("openai-compatible", "sk-original-123456");
    const png = await createSamplePng({ width: 220, height: 180 });
    const initialInsp = await vault.importImage({
      bytesBase64: png.toString("base64"),
      fileName: "primary.png",
      title: "Primary Item",
    });

    // Scenario 1: Attempt to open a Vault that overlaps credentialsDir
    const overlappingVaultDir = path.dirname(workspace.credentialsDir);
    await expect(
      vault.open(overlappingVaultDir, {
        createIfMissing: true,
        credentialsDir: secretStore.credentialsDir,
        onCommit: (dir) => secretStore.setVaultDirGuard(dir),
      }),
    ).rejects.toMatchObject({ code: "CACHE_INSIDE_VAULT" });

    // Scenario 2: Attempt to open a Vault with corrupt vault.json
    const corruptVaultDir = path.join(workspace.root, "corrupt-vault");
    await fsp.mkdir(corruptVaultDir, { recursive: true });
    await fsp.writeFile(
      path.join(corruptVaultDir, "vault.json"),
      JSON.stringify({ schemaVersion: 1, vaultId: "bad-id", apiKey: "forbidden" }),
      "utf8",
    );
    await expect(
      vault.open(corruptVaultDir, {
        createIfMissing: false,
        credentialsDir: secretStore.credentialsDir,
        onCommit: (dir) => secretStore.setVaultDirGuard(dir),
      }),
    ).rejects.toMatchObject({ code: "VAULT_CORRUPT_MANIFEST" });

    // Original Vault and secretStore guard must remain intact and operational.
    expect(vault.getStatus().isOpen).toBe(true);
    expect(vault.getStatus().manifest?.name).toBe("Primary Vault");
    expect((await vault.getInspiration(initialInsp.inspiration.id))?.title).toBe("Primary Item");

    const updatedBoard = await vault.upsertBoard({ slug: "still-works", name: "Still Works" });
    expect(updatedBoard.slug).toBe("still-works");
    expect(await secretStore.getAiApiKeyForInternalUse("openai-compatible")).toBe(
      "sk-original-123456",
    );
    const geminiStatus = await secretStore.setAiApiKey("gemini", "AIza-still-works-9876");
    expect(geminiStatus.configured).toBe(true);

    vault.close();
  });
});

describe("[B4] idempotent retry for deleteBoard and clearDemoBoard after failures", () => {
  it("recovers deleteBoard cleanly after Nth inspiration write failure and index sync failure", async () => {
    const workspace = await createTempWorkspace();
    let failOnWriteIndex: number | null = null;
    let failOnSyncIndex: number | null = null;

    const makeManager = () =>
      new VaultManager({
        cacheRootOverride: workspace.cacheRoot,
        testHooks: {
          beforeBoardRefUpdate: ({ index }) => {
            if (failOnWriteIndex !== null && index === failOnWriteIndex) {
              throw new BowerError("ATOMIC_WRITE_FAILED", "Injected write failure");
            }
          },
          beforeBoardIndexSync: ({ index }) => {
            if (failOnSyncIndex !== null && index === failOnSyncIndex) {
              throw new BowerError("INDEX_ERROR", "Injected index sync failure");
            }
          },
        },
      });

    const vault = makeManager();
    await vault.open(workspace.vaultDir, { name: "Retry Board Vault", createIfMissing: true });
    await vault.upsertBoard({ slug: "keep-me", name: "Keep Me" });
    await vault.upsertBoard({ slug: "drop-me", name: "Drop Me" });

    const png = await createSamplePng({ width: 200, height: 150 });
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const imp = await vault.importImage({
        bytesBase64: png.toString("base64"),
        fileName: `b4-${i}.png`,
        title: `B4 Item ${i}`,
        boardSlugs: ["drop-me", "keep-me"],
      });
      ids.push(imp.inspiration.id);
    }

    // Inject index sync failure after first inspiration's JSON was already updated.
    failOnSyncIndex = 0;
    await expect(vault.deleteBoard("drop-me")).rejects.toMatchObject({ code: "INDEX_ERROR" });
    expect(fs.existsSync(path.join(workspace.vaultDir, "boards", "drop-me.json"))).toBe(true);

    // Next attempt fails on the remaining second inspiration write.
    failOnSyncIndex = null;
    failOnWriteIndex = 1;
    await expect(vault.deleteBoard("drop-me")).rejects.toMatchObject({
      code: "ATOMIC_WRITE_FAILED",
    });
    expect(fs.existsSync(path.join(workspace.vaultDir, "boards", "drop-me.json"))).toBe(true);
    vault.close();

    // Reopen cleanly and retry deleteBoard: must complete cleanly with zero residue.
    failOnWriteIndex = null;
    const reopened = makeManager();
    await reopened.open(workspace.vaultDir, { createIfMissing: false });
    await reopened.deleteBoard("drop-me");

    expect(fs.existsSync(path.join(workspace.vaultDir, "boards", "drop-me.json"))).toBe(false);
    expect(reopened.listBoards().map((b) => b.slug)).toEqual(["keep-me"]);
    expect(reopened.listInspirations({ boardSlug: "drop-me" })).toEqual([]);
    expect(reopened.searchInspirations({ query: "drop-me" })).toEqual([]);
    for (const id of ids) {
      const meta = InspirationMetaSchema.parse(
        await readJson(path.join(workspace.vaultDir, "inspirations", "meta", `${id}.json`)),
      );
      expect(meta.boardSlugs).toEqual(["keep-me"]);
    }
    reopened.close();
  });

  it("recovers clearDemoBoard cleanly after ref-update and demo-delete failures", async () => {
    const workspace = await createTempWorkspace();
    let failRefUpdateIdx: number | null = null;
    let failDemoDeleteIdx: number | null = null;

    const makeManager = () =>
      new VaultManager({
        cacheRootOverride: workspace.cacheRoot,
        testHooks: {
          beforeDemoRefUpdate: ({ index }) => {
            if (failRefUpdateIdx !== null && index === failRefUpdateIdx) {
              throw new BowerError("ATOMIC_WRITE_FAILED", "Injected demo ref failure");
            }
          },
          beforeDemoInspirationDelete: ({ index }) => {
            if (failDemoDeleteIdx !== null && index === failDemoDeleteIdx) {
              throw new BowerError("INTERNAL_ERROR", "Injected demo delete failure");
            }
          },
        },
      });

    const vault = makeManager();
    await vault.open(workspace.vaultDir, { name: "Retry Demo Vault", createIfMissing: true });
    await vault.upsertBoard({ slug: "real-board", name: "Real Board" });
    await vault.upsertBoard({ slug: "demo-board", name: "Demo Board", isDemo: true });

    const realPng = await createSamplePng({ width: 200, height: 150, rgb: [10, 120, 220] });
    const demoPng = await createSamplePng({ width: 200, height: 150, rgb: [220, 90, 20] });

    const realIds: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const imp = await vault.importImage({
        bytesBase64: realPng.toString("base64"),
        fileName: `real-${i}.png`,
        title: `Real ${i}`,
        boardSlugs: ["real-board", "demo-board"],
      });
      realIds.push(imp.inspiration.id);
    }
    const demoIds: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const imp = await vault.importImage({
        bytesBase64: demoPng.toString("base64"),
        fileName: `demo-${i}.png`,
        title: `Demo ${i}`,
        boardSlugs: ["demo-board"],
        isDemo: true,
        captureSource: "demo",
      });
      demoIds.push(imp.inspiration.id);
    }

    failRefUpdateIdx = 1;
    await expect(vault.clearDemoBoard({ session: vault.getSessionRef() })).rejects.toMatchObject({
      code: "ATOMIC_WRITE_FAILED",
    });
    expect(fs.existsSync(path.join(workspace.vaultDir, "boards", "demo-board.json"))).toBe(true);

    failRefUpdateIdx = null;
    failDemoDeleteIdx = 1;
    await expect(vault.clearDemoBoard({ session: vault.getSessionRef() })).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
    });
    expect(fs.existsSync(path.join(workspace.vaultDir, "boards", "demo-board.json"))).toBe(true);
    vault.close();

    failDemoDeleteIdx = null;
    const reopened = makeManager();
    await reopened.open(workspace.vaultDir, { createIfMissing: false });
    const finalClear = await reopened.clearDemoBoard({ session: reopened.getSessionRef() });
    expect(finalClear.removedBoardSlugs).toEqual(["demo-board"]);
    expect(finalClear.removedBlobCount).toBe(1);

    expect(fs.existsSync(path.join(workspace.vaultDir, "boards", "demo-board.json"))).toBe(false);
    expect(reopened.listBoards().map((b) => b.slug)).toEqual(["real-board"]);
    expect(reopened.listInspirations({ includeDemo: true })).toHaveLength(2);
    expect(reopened.searchInspirations({ query: "Demo" })).toEqual([]);
    for (const id of realIds) {
      expect((await reopened.getInspiration(id))?.boardSlugs).toEqual(["real-board"]);
    }
    for (const id of demoIds) {
      expect(await reopened.getInspiration(id)).toBeNull();
    }
    reopened.close();
  });

  it("[B4] rejects sync conflict copies on deleteBoard and collectGarbage without overwriting formal metadata or new blob", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "Conflict Guard Vault" });
    await vault.upsertBoard({ slug: "board-a", name: "Board A" });

    const oldPng = await createSamplePng({ width: 160, height: 120, rgb: [180, 50, 50] });
    const newPng = await createSamplePng({ width: 240, height: 180, rgb: [30, 140, 240] });

    const oldImport = await vault.importImage({
      bytesBase64: oldPng.toString("base64"),
      fileName: "old.png",
      title: "Old Title",
      boardSlugs: ["board-a"],
    });
    const newImport = await vault.importImage({
      bytesBase64: newPng.toString("base64"),
      fileName: "new.png",
      title: "New Formal Title",
      boardSlugs: [],
    });

    // Promote newImport to formal `insp-1.json` (no board-a) and remove oldImport meta file.
    const formalId = "insp-1";
    const metaDir = path.join(workspace.vaultDir, "inspirations", "meta");
    const formalMetaPath = path.join(metaDir, `${formalId}.json`);
    const formalMeta = { ...newImport.inspiration, id: formalId };
    await fsp.writeFile(formalMetaPath, `${JSON.stringify(formalMeta, null, 2)}\n`, "utf8");
    await fsp.rm(path.join(metaDir, `${oldImport.inspiration.id}.json`));
    await fsp.rm(path.join(metaDir, `${newImport.inspiration.id}.json`));
    await vault.rebuildIndex();

    // Drop sync conflict copy `insp-1-conflict.json` carrying id="insp-1", old title/blob, and board-a.
    const conflictPath = path.join(metaDir, "insp-1-conflict.json");
    await fsp.writeFile(
      conflictPath,
      `${JSON.stringify(
        {
          ...oldImport.inspiration,
          id: formalId,
          title: "Stale Conflict Title",
          boardSlugs: ["board-a"],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const boardAPath = path.join(workspace.vaultDir, "boards", "board-a.json");
    const formalBytesBefore = await fsp.readFile(formalMetaPath);
    const boardABytesBefore = await fsp.readFile(boardAPath);

    await expect(vault.deleteBoard("board-a")).rejects.toMatchObject({
      code: "VAULT_CONFLICT_DETECTED",
    });
    await expect(vault.collectGarbage()).rejects.toMatchObject({
      code: "VAULT_CONFLICT_DETECTED",
    });

    expect((await fsp.readFile(formalMetaPath)).equals(formalBytesBefore)).toBe(true);
    expect((await fsp.readFile(boardAPath)).equals(boardABytesBefore)).toBe(true);
    expect(fs.existsSync(vault.resolveBlobFile(newImport.inspiration.blobSha256).absPath)).toBe(
      true,
    );
  });
});

describe("[B2a] filePath import binds VaultContext before async readFile", () => {
  it("never writes Vault A filePath import into Vault B during concurrent openVault(B)", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-b2a-"));
    try {
      const cacheRoot = path.join(root, "cache");
      const vaultADir = path.join(root, "vault-a");
      const vaultBDir = path.join(root, "vault-b");
      const sourceFile = path.join(root, "capture-input.png");

      const png = await createSamplePng({ width: 220, height: 140, rgb: [55, 165, 210] });
      await fsp.writeFile(sourceFile, png);

      const setupB = new VaultManager({ cacheRootOverride: cacheRoot });
      await setupB.open(vaultBDir, { name: "Vault B", createIfMissing: true });
      setupB.close();

      const readEntered = createDeferred();
      const readRelease = createDeferred();
      const openWaitEntered = createDeferred();
      const manager = new VaultManager({
        cacheRootOverride: cacheRoot,
        testHooks: {
          beforeImportFileRead: async () => {
            readEntered.resolve();
            await readRelease.promise;
          },
          onPreviousLockWait: () => {
            openWaitEntered.resolve();
          },
        },
      });
      await manager.open(vaultADir, { name: "Vault A", createIfMissing: true });

      const importPromise = manager.importImage({
        filePath: sourceFile,
        title: "Vault A File Import",
      });
      await readEntered.promise;

      const openBPromise = manager.open(vaultBDir, { createIfMissing: false });
      await openWaitEntered.promise;
      readRelease.resolve();

      const [imported] = await Promise.all([importPromise, openBPromise]);
      expect(imported.inspiration.title).toBe("Vault A File Import");

      // Vault B blobs/, meta/, and index.sqlite must have zero records.
      expect(await fsp.readdir(path.join(vaultBDir, "inspirations", "blobs"))).toEqual([]);
      expect(await fsp.readdir(path.join(vaultBDir, "inspirations", "meta"))).toEqual([]);
      expect(manager.listInspirations({ includeDemo: true })).toEqual([]);
      expect(manager.searchInspirations({ query: "Vault A File Import" })).toEqual([]);

      // Vault A received the imported item on disk.
      const metaFilesA = await fsp.readdir(path.join(vaultADir, "inspirations", "meta"));
      expect(metaFilesA).toEqual([`${imported.inspiration.id}.json`]);
      manager.close();
    } finally {
      await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
});

describe("[B2b] same-vaultId copy switch prevents index contamination", () => {
  it("rebuilds shared SQLite index solely from Vault B SSOT when A and B share the same vaultId", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-b2b-"));
    try {
      const cacheRoot = path.join(root, "cache");
      const vaultADir = path.join(root, "vault-a");
      const vaultBDir = path.join(root, "vault-b");

      const setup = new VaultManager({ cacheRootOverride: cacheRoot });
      await setup.open(vaultADir, { name: "Shared ID Vault", createIfMissing: true });
      const sharedPng = await createSamplePng({ width: 200, height: 150, rgb: [15, 110, 210] });
      const shared = await setup.importImage({
        bytesBase64: sharedPng.toString("base64"),
        fileName: "shared.png",
        title: "Shared Canonical Item",
      });
      setup.close();

      // Copy Vault A (including identical vault.json / vaultId) to Vault B.
      await fsp.cp(vaultADir, vaultBDir, { recursive: true });
      expect(await fsp.readFile(path.join(vaultADir, "vault.json"), "utf8")).toBe(
        await fsp.readFile(path.join(vaultBDir, "vault.json"), "utf8"),
      );

      const hookEntered = createDeferred();
      const hookRelease = createDeferred();
      const openWaitEntered = createDeferred();
      const manager = new VaultManager({
        cacheRootOverride: cacheRoot,
        testHooks: {
          beforeImportMetaCommit: async () => {
            hookEntered.resolve();
            await hookRelease.promise;
          },
          onPreviousLockWait: () => {
            openWaitEntered.resolve();
          },
        },
      });
      await manager.open(vaultADir, { createIfMissing: false });

      const pngOnlyA = await createSamplePng({ width: 200, height: 150, rgb: [240, 40, 120] });
      const importAPromise = manager.importImage({
        bytesBase64: pngOnlyA.toString("base64"),
        fileName: "only-a.png",
        title: "Vault A Ghost Item",
      });

      await hookEntered.promise;
      const openBPromise = manager.open(vaultBDir, { createIfMissing: false });
      await openWaitEntered.promise;
      hookRelease.resolve();

      const [importedA] = await Promise.all([importAPromise, openBPromise]);
      expect(importedA.inspiration.title).toBe("Vault A Ghost Item");

      // Active vault is B: list & FTS5 must match Vault B SSOT with ZERO Vault A ghost records.
      const listB = manager.listInspirations({ includeDemo: true });
      expect(listB.map((item) => item.id)).toEqual([shared.inspiration.id]);
      expect(manager.searchInspirations({ query: "Ghost" })).toEqual([]);
      expect(manager.searchInspirations({ query: "Canonical" }).map((item) => item.id)).toEqual([
        shared.inspiration.id,
      ]);
      expect(manager.getStatus().counts.inspirations).toBe(1);
      manager.close();
    } finally {
      await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("preserves active Vault A session, reads, secret guard, and post-unlock writes when shared index.sqlite has sustained write lock", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-b2b-lock-"));
    let lockerDb: DatabaseSync | null = null;
    const managerCacheRoot = path.join(root, "cache");
    const scratchCacheRoot = path.join(root, "scratch-cache");
    const credentialsDir = path.join(root, "user-data", "credentials");
    const vaultADir = path.join(root, "vault-a");
    const vaultBDir = path.join(root, "vault-b");

    const secretStore = new EncryptedFileSecretStore({
      credentialsDir,
      cipher: createTestCipher(),
    });
    const manager = new VaultManager({
      cacheRootOverride: managerCacheRoot,
      credentialsDir,
      busyTimeoutMs: 150,
    });

    try {
      // Seed Vault A with canonical content.
      const setupA = new VaultManager({ cacheRootOverride: managerCacheRoot });
      await setupA.open(vaultADir, { name: "Vault A", createIfMissing: true });
      await setupA.upsertBoard({ slug: "keep-a", name: "Keep A" });
      const pngA = await createSamplePng({ width: 180, height: 120, rgb: [20, 130, 210] });
      await setupA.importImage({
        bytesBase64: pngA.toString("base64"),
        fileName: "a-canonical.png",
        title: "Vault A Canonical",
        boardSlugs: ["keep-a"],
      });
      setupA.close();

      // Clone Vault A (same vault.json / vaultId) to Vault B, then populate Vault B-only items via scratch cache.
      await fsp.cp(vaultADir, vaultBDir, { recursive: true });
      const setupB = new VaultManager({ cacheRootOverride: scratchCacheRoot });
      await setupB.open(vaultBDir, { createIfMissing: false });
      await setupB.upsertBoard({ slug: "only-b", name: "Only B" });
      const pngB = await createSamplePng({ width: 180, height: 120, rgb: [210, 40, 80] });
      await setupB.importImage({
        bytesBase64: pngB.toString("base64"),
        fileName: "b-only.png",
        title: "Vault B Only",
        boardSlugs: ["only-b"],
      });
      setupB.close();

      await manager.open(vaultADir, {
        createIfMissing: false,
        credentialsDir,
        onCommit: (dir) => secretStore.setVaultDirGuard(dir),
      });
      await secretStore.setAiApiKey("openai-compatible", "sk-vault-a-key-1234");

      const indexDbPath = manager.getStatus().indexDbPath;
      if (!indexDbPath) {
        throw new Error("Expected active indexDbPath on Vault A");
      }

      // Hold a sustained SQLite write lock across open(B)'s busyTimeoutMs budget.
      lockerDb = new DatabaseSync(indexDbPath);
      lockerDb.exec("BEGIN IMMEDIATE");

      await expect(
        manager.open(vaultBDir, {
          createIfMissing: false,
          credentialsDir,
          onCommit: (dir) => secretStore.setVaultDirGuard(dir),
        }),
      ).rejects.toMatchObject({ code: "INDEX_ERROR" });

      // While lock is still held: Vault A remains active, readable via list + FTS5, and guard stays Vault A.
      expect(manager.getStatus().isOpen).toBe(true);
      expect(manager.getStatus().vaultDir).toBe(resolveCanonicalPath(vaultADir));
      expect(manager.listBoards().map((b) => b.slug)).toEqual(["keep-a"]);
      expect(manager.listInspirations({ includeDemo: true }).map((i) => i.title)).toEqual([
        "Vault A Canonical",
      ]);
      expect(manager.searchInspirations({ query: "Canonical" }).map((i) => i.title)).toEqual([
        "Vault A Canonical",
      ]);
      expect(manager.searchInspirations({ query: "Vault B Only" })).toEqual([]);
      expect(secretStore.getVaultDirGuard()).toBe(resolveCanonicalPath(vaultADir));

      // Release external write lock and verify Vault A continues accepting new writes normally.
      lockerDb.exec("ROLLBACK");
      lockerDb.close();
      lockerDb = null;

      const newBoard = await manager.upsertBoard({
        slug: "after-lock-board",
        name: "After Lock Board",
      });
      expect(newBoard.slug).toBe("after-lock-board");

      const pngAfter = await createSamplePng({ width: 160, height: 120, rgb: [50, 200, 110] });
      const afterImport = await manager.importImage({
        bytesBase64: pngAfter.toString("base64"),
        fileName: "after-lock.png",
        title: "After Lock Image",
        boardSlugs: ["after-lock-board"],
      });
      expect(afterImport.inspiration.title).toBe("After Lock Image");
      expect(manager.searchInspirations({ query: "After Lock Image" }).map((i) => i.id)).toEqual([
        afterImport.inspiration.id,
      ]);

      const keyStatus = await secretStore.setAiApiKey("gemini", "AIza-after-lock-5678");
      expect(keyStatus.configured).toBe(true);
    } finally {
      if (lockerDb) {
        try {
          lockerDb.exec("ROLLBACK");
        } catch {
          // Ignore rollback errors on teardown.
        }
        try {
          lockerDb.close();
        } catch {
          // Ignore close errors on teardown.
        }
      }
      manager.close();
      await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("rejects shared-vaultId switch before shared index commit when B has file occupying blobs/ even while A has sync conflict copy, then switches cleanly once fixed", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-b2b-dual-fault-"));
    const managerCacheRoot = path.join(root, "cache");
    const scratchCacheRoot = path.join(root, "scratch-cache");
    const credentialsDir = path.join(root, "user-data", "credentials");
    const vaultADir = path.join(root, "vault-a");
    const vaultBDir = path.join(root, "vault-b");
    const blobsBackupDir = path.join(root, "b-blobs-backup");

    const secretStore = new EncryptedFileSecretStore({
      credentialsDir,
      cipher: createTestCipher(),
    });
    const manager = new VaultManager({
      cacheRootOverride: managerCacheRoot,
      credentialsDir,
    });

    try {
      // Seed Vault A with canonical board & inspiration.
      const setupA = new VaultManager({ cacheRootOverride: managerCacheRoot });
      await setupA.open(vaultADir, { name: "Vault A", createIfMissing: true });
      await setupA.upsertBoard({ slug: "keep-a", name: "Keep A" });
      const pngA = await createSamplePng({ width: 180, height: 120, rgb: [30, 125, 220] });
      const importedA = await setupA.importImage({
        bytesBase64: pngA.toString("base64"),
        fileName: "primary-a.png",
        title: "Vault A Primary Record",
        boardSlugs: ["keep-a"],
      });
      setupA.close();

      // Clone A -> B (shared vaultId), then add unique board + unique headline to B via scratch cache.
      await fsp.cp(vaultADir, vaultBDir, { recursive: true });
      const setupB = new VaultManager({ cacheRootOverride: scratchCacheRoot });
      await setupB.open(vaultBDir, { createIfMissing: false });
      await setupB.upsertBoard({ slug: "only-b", name: "Only B" });
      const pngB = await createSamplePng({ width: 180, height: 120, rgb: [215, 65, 95] });
      await setupB.importImage({
        bytesBase64: pngB.toString("base64"),
        fileName: "exclusive-b.png",
        title: "Vault B Exclusive Headline",
        boardSlugs: ["only-b"],
      });
      setupB.close();

      // Open Vault A normally and snapshot its full baseline state.
      await manager.open(vaultADir, {
        createIfMissing: false,
        credentialsDir,
        onCommit: (dir) => secretStore.setVaultDirGuard(dir),
      });
      await secretStore.setAiApiKey("openai-compatible", "sk-vault-a-dual-fault");

      const baselineStatus = manager.getStatus();
      const baselineGuard = secretStore.getVaultDirGuard();
      const baselineBoards = manager.listBoards();
      const baselineList = manager.listInspirations({ includeDemo: true });
      const baselineFts = manager.searchInspirations({ query: "Primary Record" });

      expect(baselineStatus.vaultDir).toBe(resolveCanonicalPath(vaultADir));
      expect(baselineGuard).toBe(resolveCanonicalPath(vaultADir));
      expect(baselineList.map((item) => item.title)).toEqual(["Vault A Primary Record"]);
      expect(baselineFts.map((item) => item.title)).toEqual(["Vault A Primary Record"]);

      // Fault 1 (without reopening A): drop a same-ID sync conflict copy into Vault A.
      await fsp.writeFile(
        path.join(vaultADir, "inspirations", "meta", `${importedA.inspiration.id}-conflict.json`),
        `${JSON.stringify({ ...importedA.inspiration, title: "Conflicting A Copy" }, null, 2)}\n`,
        "utf8",
      );

      // Fault 2: replace B/inspirations/blobs directory with a regular placeholder file.
      const vaultBBlobsDir = path.join(vaultBDir, "inspirations", "blobs");
      await fsp.rename(vaultBBlobsDir, blobsBackupDir);
      await fsp.writeFile(vaultBBlobsDir, "occupied-by-regular-file", "utf8");

      await expect(
        manager.open(vaultBDir, {
          createIfMissing: false,
          credentialsDir,
          onCommit: (dir) => secretStore.setVaultDirGuard(dir),
        }),
      ).rejects.toMatchObject({ code: "VAULT_INVALID" });

      // Vault A must remain active and 100% consistent with pre-switch baseline; zero Vault B leakage.
      expect(manager.getStatus().isOpen).toBe(true);
      expect(manager.getStatus().vaultDir).toBe(baselineStatus.vaultDir);
      expect(manager.getStatus().counts).toEqual(baselineStatus.counts);
      expect(secretStore.getVaultDirGuard()).toBe(baselineGuard);
      expect(manager.listBoards()).toEqual(baselineBoards);
      expect(manager.listInspirations({ includeDemo: true })).toEqual(baselineList);
      expect(manager.searchInspirations({ query: "Primary Record" })).toEqual(baselineFts);
      expect(
        manager
          .listInspirations({ includeDemo: true })
          .filter((item) => item.title === "Vault B Exclusive Headline"),
      ).toEqual([]);
      expect(manager.searchInspirations({ query: "Exclusive Headline" })).toEqual([]);

      // Also verify directory occupying `vault.json` is rejected with VAULT_INVALID without harming A.
      const dirVaultJson = path.join(root, "dir-vault-json");
      await fsp.mkdir(path.join(dirVaultJson, "vault.json"), { recursive: true });
      await expect(
        manager.open(dirVaultJson, {
          createIfMissing: true,
          credentialsDir,
          onCommit: (dir) => secretStore.setVaultDirGuard(dir),
        }),
      ).rejects.toMatchObject({ code: "VAULT_INVALID" });
      expect(manager.getStatus().vaultDir).toBe(baselineStatus.vaultDir);

      // Clear Vault B's placeholder file and restore blobs/ directory, then retry switch to B.
      await fsp.rm(vaultBBlobsDir);
      await fsp.rename(blobsBackupDir, vaultBBlobsDir);

      const switchedStatus = await manager.open(vaultBDir, {
        createIfMissing: false,
        credentialsDir,
        onCommit: (dir) => secretStore.setVaultDirGuard(dir),
      });
      expect(switchedStatus.isOpen).toBe(true);
      expect(switchedStatus.vaultDir).toBe(resolveCanonicalPath(vaultBDir));
      expect(secretStore.getVaultDirGuard()).toBe(resolveCanonicalPath(vaultBDir));
      expect(
        manager
          .listInspirations({ includeDemo: true })
          .some((item) => item.title === "Vault B Exclusive Headline"),
      ).toBe(true);
      expect(
        manager.searchInspirations({ query: "Exclusive Headline" }).map((item) => item.title),
      ).toEqual(["Vault B Exclusive Headline"]);
      expect(manager.listBoards().map((board) => board.slug)).toContain("only-b");
    } finally {
      manager.close();
      await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
});

describe("[A-N5] VaultManager.close() active-write drain and vault:closed emission", () => {
  it("emits vault:closed immediately, drains active write lock before closing SQLite, and rejects subsequent reads", async () => {
    const workspace = await createTempWorkspace();
    const hookEntered = createDeferred();
    const hookRelease = createDeferred();

    const vault = new VaultManager({
      cacheRootOverride: workspace.cacheRoot,
      testHooks: {
        beforeImportMetaCommit: async () => {
          hookEntered.resolve();
          await hookRelease.promise;
        },
      },
    });
    const events: string[] = [];
    vault.onVaultEvent((ev) => {
      events.push(ev.type);
    });

    await vault.open(workspace.vaultDir, { name: "Drain Close Vault", createIfMissing: true });
    const pngBytes = await createSamplePng({ width: 220, height: 180, rgb: [35, 110, 210] });

    const importPromise = vault.importImage({
      bytesBase64: pngBytes.toString("base64"),
      fileName: "inflight-close.png",
      title: "Inflight Before Close",
    });

    await hookEntered.promise;
    let closeFinished = false;
    const closePromise = vault.close().then(() => {
      closeFinished = true;
    });

    // vault:closed fires immediately while SQLite remains open until the active write finishes
    expect(events).toContain("vault:closed");
    expect(vault.getStatus().isOpen).toBe(false);
    await Promise.resolve();
    expect(closeFinished).toBe(false);

    hookRelease.resolve();
    const imported = await importPromise;
    await closePromise;
    expect(closeFinished).toBe(true);
    expect(() => vault.listBoards()).toThrow();

    const reopened = await openTestVault(workspace, { createIfMissing: false });
    expect((await reopened.getInspiration(imported.inspiration.id))?.title).toBe(
      "Inflight Before Close",
    );
    await reopened.close();
  });

  it("[R2-N3] rejects concurrent open() racing with close() without emitting vault:switched after vault:closed, while serial reopen works", async () => {
    const workspaceA = await createTempWorkspace();
    const workspaceB = await createTempWorkspace();
    const importEntered = createDeferred();
    const importRelease = createDeferred();
    const prevWaitEntered = createDeferred();

    let blockImport = true;
    const vault = new VaultManager({
      cacheRootOverride: workspaceA.cacheRoot,
      testHooks: {
        beforeImportMetaCommit: async () => {
          if (blockImport) {
            importEntered.resolve();
            await importRelease.promise;
          }
        },
        onPreviousLockWait: () => {
          prevWaitEntered.resolve();
        },
      },
    });
    const events: string[] = [];
    vault.onVaultEvent((ev) => {
      events.push(ev.type);
    });

    await vault.open(workspaceA.vaultDir, { name: "Vault A Race", createIfMissing: true });
    const pngBytes = await createSamplePng({ width: 160, height: 120, rgb: [90, 40, 200] });

    const importPromise = vault.importImage({
      bytesBase64: pngBytes.toString("base64"),
      fileName: "race-import.png",
      title: "Race Import",
    });
    await importEntered.promise;

    const openPromise = vault.open(workspaceB.vaultDir, {
      name: "Vault B Race",
      createIfMissing: true,
    });
    await prevWaitEntered.promise;

    const closePromise = vault.close();
    importRelease.resolve();

    await expect(openPromise).rejects.toMatchObject({ code: "VAULT_NOT_OPEN" });
    await importPromise;
    await closePromise;

    const closedIndex = events.indexOf("vault:closed");
    expect(closedIndex).toBeGreaterThanOrEqual(0);
    expect(events.slice(closedIndex + 1)).not.toContain("vault:switched");
    expect(vault.getStatus().isOpen).toBe(false);

    // Concurrent open() initiated after close() starts draining is also rejected, while serial reopen works
    blockImport = false;
    await vault.open(workspaceA.vaultDir, { createIfMissing: false });
    blockImport = true;
    const importEntered2 = createDeferred();
    const importRelease2 = createDeferred();
    const hookVault = new VaultManager({
      cacheRootOverride: workspaceB.cacheRoot,
      testHooks: {
        beforeImportMetaCommit: async () => {
          importEntered2.resolve();
          await importRelease2.promise;
        },
      },
    });
    const events2: string[] = [];
    hookVault.onVaultEvent((ev) => events2.push(ev.type));
    await hookVault.open(workspaceB.vaultDir, { name: "Vault B 2", createIfMissing: true });
    const imp2 = hookVault.importImage({
      bytesBase64: pngBytes.toString("base64"),
      fileName: "race2.png",
    });
    await importEntered2.promise;
    const closePromise2 = hookVault.close();
    const openDuringDrain = hookVault.open(workspaceA.vaultDir, { createIfMissing: false });
    await expect(openDuringDrain).rejects.toMatchObject({ code: "VAULT_NOT_OPEN" });
    importRelease2.resolve();
    await imp2;
    await closePromise2;
    const closedIndex2 = events2.indexOf("vault:closed");
    expect(events2.slice(closedIndex2 + 1)).not.toContain("vault:switched");

    // Serial close -> open must succeed cleanly
    await hookVault.open(workspaceB.vaultDir, { createIfMissing: false });
    expect(hookVault.getStatus().isOpen).toBe(true);
    await hookVault.close();
    await vault.close();
  });

  it("[SPEC-R2-3] closing while same-vaultId open() is paused in clip-receipt repair rejects VAULT_NOT_OPEN, emits exactly one vault:closed, zero vault:switched, and releases all SQLite handles for Windows cleanup", async () => {
    const tempRoot = await fsp.realpath(
      await fsp.mkdtemp(path.join(os.tmpdir(), "bower-spec-r2-3-close-")),
    );
    const cacheRoot = path.join(tempRoot, "cache");
    const vaultADir = path.join(tempRoot, "vault-a");
    const vaultBDir = path.join(tempRoot, "vault-b");

    const repairEntered = createDeferred();
    const repairRelease = createDeferred();
    let pauseBRepair = false;

    const vault = new VaultManager({
      cacheRootOverride: cacheRoot,
      testHooks: {
        beforeClipReceiptWrite: async ({ vaultDir }) => {
          if (pauseBRepair && path.resolve(vaultDir) === path.resolve(vaultBDir)) {
            repairEntered.resolve();
            await repairRelease.promise;
          }
        },
      },
    });
    const events: string[] = [];
    vault.onVaultEvent((ev) => events.push(ev.type));

    await vault.open(vaultADir, { name: "Vault A", createIfMissing: true });
    const pngBytes = await createSamplePng({ width: 128, height: 96, rgb: [40, 130, 210] });
    await vault.importImage({
      bytesBase64: pngBytes.toString("base64"),
      fileName: "a.png",
      title: "Vault A Item",
    });

    // Seed same-vaultId Vault B sharing cacheRoot with missing clip receipt
    const helper = new VaultManager({ cacheRootOverride: cacheRoot });
    await helper.open(vaultBDir, { name: "Vault B", createIfMissing: true });
    await helper.importExtensionClip({
      clientClipId: "clip_close_during_repair",
      bytes: new Uint8Array(pngBytes),
      expectedSha256: computeSha256(new Uint8Array(pngBytes)),
      title: "Vault B Missing Receipt",
    });
    await helper.close();
    await fsp.unlink(
      path.join(vaultBDir, "inspirations", "clip-receipts", "clip_close_during_repair.json"),
    );
    await fsp.copyFile(path.join(vaultADir, "vault.json"), path.join(vaultBDir, "vault.json"));

    events.length = 0;
    pauseBRepair = true;
    const openBPromise = vault.open(vaultBDir, { createIfMissing: false });
    await repairEntered.promise;

    const closePromise = vault.close();
    repairRelease.resolve();

    await expect(openBPromise).rejects.toMatchObject({ code: "VAULT_NOT_OPEN" });
    await closePromise;

    expect(events.filter((e) => e === "vault:closed")).toHaveLength(1);
    expect(events.filter((e) => e === "vault:switched")).toHaveLength(0);
    expect(vault.getStatus().isOpen).toBe(false);

    // Zero leaked SQLite handles on Windows: plain recursive rm without retries succeeds immediately
    await fsp.rm(tempRoot, { recursive: true, force: true });
    expect(fs.existsSync(tempRoot)).toBe(false);
  });

  it("[R1-B4] importImage rejects cross-vault switch and same-path epoch increment with zero writes", async () => {
    const workspaceA = await createTempWorkspace();
    const workspaceB = await createTempWorkspace();
    const sourceImagePath = path.join(workspaceA.root, "source-import.png");
    const pngBytes = await createSamplePng({ width: 120, height: 90, rgb: [90, 160, 230] });
    await fsp.writeFile(sourceImagePath, pngBytes);

    const vault = new VaultManager({ cacheRootOverride: workspaceA.cacheRoot });
    const statusA1 = await vault.open(workspaceA.vaultDir, {
      name: "Vault A",
      createIfMissing: true,
    });
    const sessionA1 = {
      vaultInstanceKey: statusA1.vaultInstanceKey,
      vaultEpoch: statusA1.vaultEpoch,
    };

    // 1) Cross-vault switch A -> B before importImage runs (with A's boardSlugs) -> zero writes to A or B
    await vault.open(workspaceB.vaultDir, { name: "Vault B", createIfMissing: true });
    await expect(
      vault.importImage({
        bytes: new Uint8Array(pngBytes),
        fileName: "stale-a.png",
        title: "Stale A",
        boardSlugs: ["a-board"],
        expectedSession: sessionA1,
      }),
    ).rejects.toMatchObject({ code: "VAULT_TARGET_MISMATCH" });
    expect(vault.listInspirations()).toHaveLength(0);
    expect(vault.listBoards()).toHaveLength(0);

    // 2) Same-path close + reopen (same vaultInstanceKey, vaultEpoch incremented) -> rejects stale epoch
    await vault.close();
    const statusA2 = await vault.open(workspaceA.vaultDir, { createIfMissing: false });
    expect(statusA2.vaultInstanceKey).toBe(sessionA1.vaultInstanceKey);
    expect(statusA2.vaultEpoch).toBeGreaterThan(sessionA1.vaultEpoch);
    await expect(
      vault.importImage({
        filePath: sourceImagePath,
        fileName: "stale-epoch.png",
        title: "Stale Epoch",
        boardSlugs: ["a-board"],
        expectedSession: sessionA1,
      }),
    ).rejects.toMatchObject({ code: "VAULT_TARGET_MISMATCH" });
    expect(vault.listInspirations()).toHaveLength(0);
    await vault.close();
  });
});
