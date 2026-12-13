import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BowerError, DESIGN_MD_DERIVED_END, DESIGN_MD_DERIVED_START } from "@bower/shared";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertCacheOutsideVault,
  assertPathInside,
  EncryptedFileSecretStore,
  parseBowerDeepLink,
  resolveOsCacheBaseDir,
  resolveVaultCacheDir,
  type SecretCipher,
  VaultManager,
  writeFileAtomic,
} from "./index.js";

function createTestCipher(): SecretCipher {
  return {
    isAvailable: () => true,
    encrypt: (plaintext) => Buffer.from(`enc:${plaintext}`, "utf8").toString("base64"),
    decrypt: (ciphertext) => {
      const decoded = Buffer.from(ciphertext, "base64").toString("utf8");
      if (!decoded.startsWith("enc:")) {
        throw new Error("Invalid test ciphertext");
      }
      return decoded.slice(4);
    },
  };
}

async function createSamplePng(r: number, g: number, b: number, width = 960, height = 640) {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r, g, b },
    },
  })
    .png()
    .toBuffer();
}

function collectFilesRecursive(dirPath: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dirPath)) return results;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

describe("@bower/core three-layer storage engine", () => {
  const tempRoots: string[] = [];
  const openVaults: VaultManager[] = [];

  async function makeTempPair() {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-v3-test-"));
    tempRoots.push(root);
    const vaultDir = path.join(root, "vault");
    const cacheRoot = path.join(root, "os-cache");
    const credentialsDir = path.join(root, "credentials");
    return { root, vaultDir, cacheRoot, credentialsDir };
  }

  afterEach(async () => {
    for (const vm of openVaults.splice(0)) {
      vm.close();
    }
    for (const dir of tempRoots.splice(0)) {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it("blocks path traversal and enforces cache outside vault", () => {
    const root = path.resolve(os.tmpdir(), "bower-guard-root");
    expect(assertPathInside(root, path.join(root, "boards", "ui.json"))).toBe(
      path.join(root, "boards", "ui.json"),
    );
    expect(() => assertPathInside(root, path.join(root, "..", "outside.json"))).toThrow(BowerError);
    expect(() => assertPathInside(root, root)).toThrow(BowerError);

    expect(
      resolveOsCacheBaseDir(
        "win32",
        { LOCALAPPDATA: "C:\\Users\\Test\\AppData\\Local" },
        "C:\\Users\\Test",
      ),
    ).toBe(path.join("C:\\Users\\Test\\AppData\\Local", "Bower", "cache"));
    expect(resolveOsCacheBaseDir("darwin", {}, "/Users/alice")).toBe(
      path.join("/Users/alice", "Library", "Caches", "Bower"),
    );
    expect(
      resolveOsCacheBaseDir("linux", { XDG_CACHE_HOME: "/home/alice/.xdg-cache" }, "/home/alice"),
    ).toBe(path.join("/home/alice/.xdg-cache", "Bower"));

    expect(() => assertCacheOutsideVault(root, path.join(root, ".cache"))).toThrow(BowerError);
    try {
      assertCacheOutsideVault(root, root);
      throw new Error("Expected CACHE_INSIDE_VAULT");
    } catch (err) {
      expect(BowerError.isBowerError(err)).toBe(true);
      if (BowerError.isBowerError(err)) {
        expect(err.code).toBe("CACHE_INSIDE_VAULT");
      }
    }

    const resolvedCache = resolveVaultCacheDir("550e8400-e29b-41d4-a716-446655440000", {
      cacheRootOverride: path.join(os.tmpdir(), "bower-cache-override"),
    });
    expect(resolvedCache).toContain("550e8400-e29b-41d4-a716-446655440000");
  });

  it("writes files atomically without leaving .tmp artifacts", async () => {
    const { root } = await makeTempPair();
    const target = path.join(root, "nested", "sample.json");
    await writeFileAtomic(target, JSON.stringify({ hello: "world" }));
    const siblings = await fsp.readdir(path.dirname(target));
    expect(siblings).toEqual(["sample.json"]);
  });

  it("runs CAS deduplication, OS-external thumbs, FTS5 search, lossless rebuild, tastes, components, and demo GC", async () => {
    const { vaultDir, cacheRoot, credentialsDir } = await makeTempPair();
    const vault = new VaultManager({ cacheRootOverride: cacheRoot });
    openVaults.push(vault);

    const status = await vault.open(vaultDir, { createIfMissing: true, name: "Stage 1 Vault" });
    expect(status.isOpen).toBe(true);
    expect(status.manifest?.name).toBe("Stage 1 Vault");
    expect(vault.getIndexJournalMode()).toBe("wal");

    // Boards CRUD
    await vault.upsertBoard({ slug: "minimal-grid", name: "Minimal Grid" });
    await vault.upsertBoard({ slug: "demo-showcase", name: "Demo Showcase", isDemo: true });

    // CAS deduplication + OS thumbnail outside Vault
    const pngA = await createSamplePng(20, 110, 230, 960, 640);
    const pngDemo = await createSamplePng(220, 60, 40, 800, 600);

    const firstImport = await vault.importImage({
      bytesBase64: pngA.toString("base64"),
      fileName: "apple-grid.png",
      title: "Apple Studio Card Layout",
      notes: "Clean squircle corners with hairline border",
      boardSlugs: ["minimal-grid"],
      tags: ["minimal", "card"],
      captureSource: "manual",
    });
    expect(firstImport.deduplicated).toBe(false);
    expect(firstImport.thumbGenerated).toBe(true);
    expect(firstImport.inspiration.width).toBe(960);
    expect(firstImport.inspiration.height).toBe(640);

    const shaA = firstImport.inspiration.blobSha256;
    const expectedBlobPath = path.join(
      vaultDir,
      "inspirations",
      "blobs",
      shaA.slice(0, 2),
      `${shaA}.png`,
    );
    expect(fs.existsSync(expectedBlobPath)).toBe(true);

    const duplicateImport = await vault.importImage({
      bytesBase64: pngA.toString("base64"),
      fileName: "apple-grid-copy.png",
      title: "Duplicate Grid Layout",
      boardSlugs: ["minimal-grid"],
      tags: ["grid"],
      captureSource: "paste",
    });
    expect(duplicateImport.deduplicated).toBe(true);
    expect(duplicateImport.thumbGenerated).toBe(false);
    expect(duplicateImport.inspiration.blobSha256).toBe(shaA);

    const demoImport = await vault.importImage({
      bytesBase64: pngDemo.toString("base64"),
      fileName: "demo-banner.png",
      title: "Demo Banner",
      boardSlugs: ["demo-showcase"],
      captureSource: "demo",
      isDemo: true,
    });

    // Verify zero .sqlite or .webp files inside Vault directory
    const vaultFiles = collectFilesRecursive(vaultDir);
    expect(vaultFiles.some((f) => f.endsWith(".sqlite") || f.endsWith(".webp"))).toBe(false);

    // Verify 480px WebP thumbnail written inside OS cache
    expect(status.cacheDir).toBeTruthy();
    if (!status.cacheDir) {
      throw new Error("Expected status.cacheDir to be populated");
    }
    const cacheDir = status.cacheDir;
    const thumbFile = path.join(cacheDir, "thumbs", shaA.slice(0, 2), `${shaA}_480.webp`);
    expect(fs.existsSync(thumbFile)).toBe(true);
    const thumbMeta = await sharp(await fsp.readFile(thumbFile)).metadata();
    expect(thumbMeta.format).toBe("webp");
    expect(thumbMeta.width).toBe(480);
    expect(thumbMeta.height).toBe(320);

    // FTS5 search + adversarial input resilience
    const hits = vault.searchInspirations({ query: "squircle" });
    expect(hits.map((item) => item.id)).toContain(firstImport.inspiration.id);
    expect(() => vault.searchInspirations({ query: '"unclosed' })).not.toThrow();
    expect(() => vault.searchInspirations({ query: "a:b OR (c) -d * ^" })).not.toThrow();
    expect(() => vault.searchInspirations({ query: "***" })).not.toThrow();
    expect(vault.searchInspirations({ query: "***" })).toEqual([]);

    // Ref-counted CAS GC: deleting 1st reference preserves blob
    const delFirst = await vault.deleteInspiration({
      id: firstImport.inspiration.id,
      collectGarbage: true,
    });
    expect(delFirst.removedBlobCount).toBe(0);
    expect(fs.existsSync(expectedBlobPath)).toBe(true);

    // Taste CRUD + DESIGN.md marker preservation + history snapshot
    const tasteV1 = await vault.upsertTaste({
      slug: "apple-studio",
      name: "Apple Studio",
      summary: "Crisp light surface system",
      sourceInspirationIds: [duplicateImport.inspiration.id],
      tags: ["apple", "studio"],
      tokens: {
        spacingScale: "balanced",
        radiusScale: "restrained",
        elevationScale: "glass",
        neutralWarmth: "neutral",
        minContrastRatio: 4.5,
        color: {
          primary: { $value: "#0071E3", $type: "color" },
        },
      },
      customNotes: "## Custom Design Notes\n\nKeep borders subtle at 8% alpha.",
    });
    expect(tasteV1.manifest.version).toBe(1);
    expect(tasteV1.designMd).toContain(DESIGN_MD_DERIVED_START);
    expect(tasteV1.designMd).toContain(DESIGN_MD_DERIVED_END);
    expect(tasteV1.designMd).toContain("Keep borders subtle at 8% alpha.");

    const tasteV2 = await vault.upsertTaste({
      slug: "apple-studio",
      name: "Apple Studio Pro",
      summary: "Refined contrast",
      sourceInspirationIds: [duplicateImport.inspiration.id],
      tags: ["apple", "pro"],
      tokens: {
        spacingScale: "airy",
        radiusScale: "rounded",
        elevationScale: "elevated",
        neutralWarmth: "warm",
        minContrastRatio: 7.0,
        color: {
          primary: { $value: "#2997FF", $type: "color" },
        },
      },
    });
    expect(tasteV2.manifest.version).toBe(2);
    expect(tasteV2.designMd).toContain("Apple Studio Pro");
    expect(tasteV2.designMd).toContain("Keep borders subtle at 8% alpha.");
    const historyDir = path.join(vaultDir, "tastes", "apple-studio", "history");
    const snapshots = await fsp.readdir(historyDir);
    expect(snapshots.length).toBe(1);
    expect(snapshots[0]?.endsWith(".json")).toBe(true);

    // Component CRUD
    const comp = await vault.upsertComponent({
      slug: "studio-card",
      name: "Studio Card",
      category: "surfaces",
      tasteSlug: "apple-studio",
      sourceInspirationIds: [duplicateImport.inspiration.id],
      status: "canonical",
      code: "export function StudioCard() { return <div />; }\n",
    });
    expect(comp.meta.version).toBe(1);
    expect((await vault.getComponent("studio-card"))?.code).toContain("StudioCard");

    // Clear demo board + GC demo-only blob
    const demoResult = await vault.clearDemoBoard({ session: vault.getSessionRef() });
    expect(demoResult.removedBoardSlugs).toEqual(["demo-showcase"]);
    expect(demoResult.removedInspirationIds).toEqual([demoImport.inspiration.id]);
    expect(demoResult.removedBlobCount).toBe(1);

    // Wipe OS cache completely and verify lossless SQLite rebuild + lazy thumb regeneration
    const cacheDirToWipe = cacheDir;
    vault.close();
    await fsp.rm(cacheDirToWipe, { recursive: true, force: true });
    expect(fs.existsSync(cacheDirToWipe)).toBe(false);

    await vault.open(vaultDir, { createIfMissing: false });
    const rebuildResult = await vault.rebuildIndex();
    expect(rebuildResult.durationMs).toBeLessThan(2000);
    expect(rebuildResult.counts).toEqual({
      inspirations: 1,
      boards: 1,
      tastes: 2,
      components: 1,
    });
    const regeneratedThumb = await vault.resolveOrGenerateThumbFile(shaA);
    expect(fs.existsSync(regeneratedThumb)).toBe(true);

    // Deleting last inspiration referencing shaA removes blob & thumb
    const delLast = await vault.deleteInspiration({
      id: duplicateImport.inspiration.id,
      collectGarbage: true,
    });
    expect(delLast.removedBlobCount).toBe(1);
    expect(fs.existsSync(expectedBlobPath)).toBe(false);
    expect(fs.existsSync(regeneratedThumb)).toBe(false);

    // Deep link parsing
    const parsedLink = parseBowerDeepLink("bower://open?board=minimal-grid&q=hero");
    expect(parsedLink.action).toBe("open");
    expect(parsedLink.boardSlug).toBe("minimal-grid");
    expect(parsedLink.query).toBe("hero");
    expect(() => parseBowerDeepLink("bower://inspiration/../secret")).toThrow(BowerError);

    // EncryptedFileSecretStore isolation & ciphertext storage
    expect(
      () =>
        new EncryptedFileSecretStore({
          credentialsDir: path.join(vaultDir, "creds"),
          cipher: createTestCipher(),
          guardVaultDir: vaultDir,
        }),
    ).toThrow(BowerError);

    const secretStore = new EncryptedFileSecretStore({
      credentialsDir,
      cipher: createTestCipher(),
      guardVaultDir: vaultDir,
    });
    const savedStatus = await secretStore.setAiApiKey("gemini", "AIzaSyTestSecretKey9876");
    expect(savedStatus.configured).toBe(true);
    expect(savedStatus.keyHint).toBe("AIz••••9876");

    const diskText = await fsp.readFile(secretStore.filePath, "utf8");
    expect(diskText).not.toContain("AIzaSyTestSecretKey9876");
    expect(await secretStore.getAiApiKeyForInternalUse("gemini")).toBe("AIzaSyTestSecretKey9876");

    const deletedStatus = await secretStore.deleteAiApiKey("gemini");
    expect(deletedStatus.configured).toBe(false);
  });
});
