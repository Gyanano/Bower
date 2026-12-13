import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BowerError, InspirationMetaSchema } from "@bower/shared";
import { afterEach, describe, expect, it } from "vitest";
import { computeSha256, EncryptedFileSecretStore, VaultManager } from "../index.js";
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

    const vault = new VaultManager({
      cacheRootOverride: workspace.cacheRoot,
      testHooks: {
        beforeImportMetaCommit: async () => {
          hookEntered.resolve();
          await hookRelease.promise;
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

    await new Promise((resolve) => setTimeout(resolve, 40));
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
      const manager = new VaultManager({
        cacheRootOverride: cacheRoot,
        testHooks: {
          beforeBoardRefUpdate: async () => {
            hookEntered.resolve();
            await hookRelease.promise;
          },
        },
      });
      await manager.open(vaultADir, { createIfMissing: false });

      const deletePromise = manager.deleteBoard("alpha");
      await hookEntered.promise;

      const openBPromise = manager.open(vaultBDir, { createIfMissing: false });
      await new Promise((resolve) => setTimeout(resolve, 40));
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
    await expect(vault.clearDemoBoard()).rejects.toMatchObject({ code: "ATOMIC_WRITE_FAILED" });
    expect(fs.existsSync(path.join(workspace.vaultDir, "boards", "demo-board.json"))).toBe(true);

    failRefUpdateIdx = null;
    failDemoDeleteIdx = 1;
    await expect(vault.clearDemoBoard()).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
    expect(fs.existsSync(path.join(workspace.vaultDir, "boards", "demo-board.json"))).toBe(true);
    vault.close();

    failDemoDeleteIdx = null;
    const reopened = makeManager();
    await reopened.open(workspace.vaultDir, { createIfMissing: false });
    const finalClear = await reopened.clearDemoBoard();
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
});
