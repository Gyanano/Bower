import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { tryParseColorToOklch } from "@bower/shared";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildDemoComponentMeta,
  extractPaletteFromMultiFrameRgba,
  extractPaletteFromVideoFrames,
  getStarterDemoComponentSeeds,
  SqliteIndexManager,
  STARTER_DEMO_COMPONENT_SLUGS,
  VaultManager,
  validateComponentSource,
  validateVideoProbeResult,
} from "../index.js";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  }
});

describe("P0-1 starter demo determinism & save lifecycle", () => {
  it("gives every starter demo component a fresh unique random UUID instanceUid and non-empty default props", () => {
    const seeds = getStarterDemoComponentSeeds();
    expect(seeds).toHaveLength(3);

    const generatedUids = new Set<string>();
    for (const seed of seeds) {
      const meta1 = buildDemoComponentMeta(seed, "2026-12-15T00:00:00.000Z");
      const meta2 = buildDemoComponentMeta(seed, "2026-12-15T00:00:01.000Z");
      expect(meta1.instanceUid).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      expect(meta2.instanceUid).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      expect(meta1.instanceUid).not.toBe(meta2.instanceUid);
      if (meta1.instanceUid) generatedUids.add(meta1.instanceUid);
      if (meta2.instanceUid) generatedUids.add(meta2.instanceUid);
      expect(Object.keys(seed.previewParams.defaultProps).length).toBeGreaterThan(0);
      for (const value of Object.values(seed.previewParams.defaultProps)) {
        if (typeof value === "string") {
          expect(value.trim().length).toBeGreaterThan(0);
        }
      }
      expect(() =>
        validateComponentSource(seed.code, { runtimeDeps: seed.runtimeDeps }),
      ).not.toThrow();
    }
    expect(generatedUids.size).toBe(6);
  });

  it("allows editing and saving starter demo components in VaultManager without instanceUid conflict", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "bower-p0-demo-save-"));
    tempDirs.push(root);
    const vault = new VaultManager({ cacheRootOverride: path.join(root, "cache") });
    await vault.open(path.join(root, "vault"), {
      name: "Demo Save Test",
      createIfMissing: true,
      seedStarterDemo: true,
    });
    try {
      const session = vault.getSessionRef();
      const loaded = await vault.getComponent("demo-action-bar");
      expect(loaded).not.toBeNull();
      if (!loaded) {
        throw new Error("Expected demo-action-bar to be seeded");
      }
      expect(loaded.meta.instanceUid).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );

      const updated = await vault.upsertComponent({
        slug: "demo-action-bar",
        name: "Demo Action Bar Edited",
        category: loaded.meta.category,
        tasteSlug: loaded.meta.tasteSlug,
        sourceInspirationIds: loaded.meta.sourceInspirationIds,
        summary: loaded.meta.summary,
        tags: loaded.meta.tags,
        origin: loaded.meta.origin,
        runtimeDeps: loaded.meta.runtimeDeps,
        previewParams: loaded.meta.previewParams,
        isStarterTemplate: loaded.meta.isStarterTemplate,
        isDemo: loaded.meta.isDemo,
        status: loaded.meta.status,
        session,
        expectedInstanceUid: loaded.meta.instanceUid,
        expectedVersion: loaded.meta.version,
        code: `${loaded.code}\n// edited once\n`,
      });
      expect(updated.meta.version).toBe(2);
      expect(updated.meta.instanceUid).toBe(loaded.meta.instanceUid);
    } finally {
      await vault.close();
    }
  });

  it("auto-heals legacy vaults missing component instanceUid on open so load and save succeed cleanly", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "bower-p0-legacy-heal-"));
    tempDirs.push(root);
    const vaultDir = path.join(root, "vault");
    const cacheRoot = path.join(root, "cache");
    const vault = new VaultManager({ cacheRootOverride: cacheRoot });
    await vault.open(vaultDir, {
      name: "Legacy Heal Test",
      createIfMissing: true,
      seedStarterDemo: true,
    });
    try {
      await vault.upsertComponent({
        slug: "legacy-custom-card",
        name: "Legacy Custom Card",
        category: "surfaces",
        code: "export default function Component() { return <div>Legacy</div>; }\n",
        createOnly: true,
        session: vault.getSessionRef(),
      });
      await vault.close();

      // Strip instanceUid on disk from both starter demo and custom components
      for (const slug of ["demo-action-bar", "legacy-custom-card"]) {
        const metaPath = path.join(vaultDir, "components", slug, "meta.json");
        const raw = JSON.parse(await fs.readFile(metaPath, "utf8")) as Record<string, unknown>;
        delete raw.instanceUid;
        await fs.writeFile(metaPath, `${JSON.stringify(raw, null, 2)}\n`, "utf8");
      }

      const reopened = new VaultManager({ cacheRootOverride: cacheRoot });
      await reopened.open(vaultDir, { createIfMissing: false });
      try {
        const listed = reopened.listComponents();
        const demoListed = listed.find((c) => c.slug === "demo-action-bar");
        const customListed = listed.find((c) => c.slug === "legacy-custom-card");
        expect(demoListed?.instanceUid).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
        );
        expect(customListed?.instanceUid).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
        );

        const loadedDemo = await reopened.getComponent("demo-action-bar");
        expect(loadedDemo?.meta.instanceUid).toBe(demoListed?.instanceUid);
        if (!loadedDemo) {
          throw new Error("Expected healed demo-action-bar");
        }

        const saved = await reopened.upsertComponent({
          slug: "demo-action-bar",
          name: "Demo Action Bar Healed",
          category: loadedDemo.meta.category,
          tasteSlug: loadedDemo.meta.tasteSlug,
          sourceInspirationIds: loadedDemo.meta.sourceInspirationIds,
          summary: loadedDemo.meta.summary,
          tags: loadedDemo.meta.tags,
          origin: loadedDemo.meta.origin,
          runtimeDeps: loadedDemo.meta.runtimeDeps,
          previewParams: loadedDemo.meta.previewParams,
          isStarterTemplate: loadedDemo.meta.isStarterTemplate,
          isDemo: loadedDemo.meta.isDemo,
          status: loadedDemo.meta.status,
          session: reopened.getSessionRef(),
          expectedInstanceUid: loadedDemo.meta.instanceUid,
          expectedVersion: loadedDemo.meta.version,
          code: `${loadedDemo.code}\n// legacy healed\n`,
        });
        expect(saved.meta.version).toBe(2);
        expect(saved.meta.instanceUid).toBe(loadedDemo.meta.instanceUid);

        await reopened.close();

        // Reopen again and confirm healed UID + version persisted stably to disk
        const thirdOpen = new VaultManager({ cacheRootOverride: cacheRoot });
        await thirdOpen.open(vaultDir, { createIfMissing: false });
        try {
          const persisted = await thirdOpen.getComponent("demo-action-bar");
          expect(persisted?.meta.version).toBe(2);
          expect(persisted?.meta.instanceUid).toBe(loadedDemo.meta.instanceUid);
          const persistedCustom = await thirdOpen.getComponent("legacy-custom-card");
          expect(persistedCustom?.meta.instanceUid).toBe(customListed?.instanceUid);
        } finally {
          await thirdOpen.close();
        }
      } finally {
        await reopened.close();
      }
    } finally {
      await vault.close();
    }
  });
});

describe("P1-4 multi-frame dark video palette extraction", () => {
  it("filters near-black vignette pixels and preserves chromatic accents across frames", () => {
    const width = 48;
    const height = 48;
    const totalPixels = width * height;

    const makeSolidFrame = (r: number, g: number, b: number) => {
      const rgba = new Uint8Array(totalPixels * 4);
      for (let i = 0; i < totalPixels; i += 1) {
        const offset = i * 4;
        rgba[offset] = r;
        rgba[offset + 1] = g;
        rgba[offset + 2] = b;
        rgba[offset + 3] = 255;
      }
      return { rgba, width, height };
    };

    const makeDarkFrameWithAccents = () => {
      const rgba = new Uint8Array(totalPixels * 4);
      for (let i = 0; i < totalPixels; i += 1) {
        const offset = i * 4;
        if (i < Math.floor(totalPixels * 0.08)) {
          // Vivid violet accent (8%)
          rgba[offset] = 111;
          rgba[offset + 1] = 92;
          rgba[offset + 2] = 224;
        } else if (i < Math.floor(totalPixels * 0.16)) {
          // Vivid emerald accent (8%)
          rgba[offset] = 16;
          rgba[offset + 1] = 185;
          rgba[offset + 2] = 129;
        } else {
          // Deep obsidian matte vignette (84%)
          rgba[offset] = 9;
          rgba[offset + 1] = 9;
          rgba[offset + 2] = 12;
        }
        rgba[offset + 3] = 255;
      }
      return { rgba, width, height };
    };

    const palette = extractPaletteFromMultiFrameRgba([
      makeSolidFrame(0, 0, 0), // Black fade frame 0
      makeDarkFrameWithAccents(),
      makeDarkFrameWithAccents(),
    ]);

    const parsed = palette
      .map((entry) => tryParseColorToOklch(entry))
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    const chromaticSwatches = parsed.filter((color) => color.C > 0.04);
    expect(chromaticSwatches.length).toBeGreaterThanOrEqual(2);
  });

  it("decodes multi-frame JPEG buffers and surfaces chromatic highlights", async () => {
    const blackFrame = await sharp({
      create: { width: 120, height: 80, channels: 3, background: { r: 2, g: 2, b: 3 } },
    })
      .jpeg()
      .toBuffer();

    const tileA = await sharp({
      create: { width: 28, height: 28, channels: 3, background: { r: 99, g: 102, b: 241 } },
    })
      .png()
      .toBuffer();
    const tileB = await sharp({
      create: { width: 28, height: 28, channels: 3, background: { r: 245, g: 158, b: 11 } },
    })
      .png()
      .toBuffer();

    const richDarkFrame = await sharp({
      create: { width: 120, height: 80, channels: 3, background: { r: 10, g: 10, b: 14 } },
    })
      .composite([
        { input: tileA, left: 16, top: 20 },
        { input: tileB, left: 68, top: 20 },
      ])
      .jpeg({ quality: 92 })
      .toBuffer();

    const palette = await extractPaletteFromVideoFrames([
      new Uint8Array(blackFrame),
      new Uint8Array(richDarkFrame),
      new Uint8Array(richDarkFrame),
    ]);
    const chromaticCount = palette
      .map((entry) => tryParseColorToOklch(entry))
      .filter((entry) => entry && entry.C > 0.04).length;
    expect(chromaticCount).toBeGreaterThanOrEqual(2);
  });

  it("skips corrupt sample frames without failing palette extraction and caps validated sample frames to 8", async () => {
    const tile = await sharp({
      create: { width: 28, height: 28, channels: 3, background: { r: 236, g: 72, b: 153 } },
    })
      .png()
      .toBuffer();
    const validFrame = await sharp({
      create: { width: 120, height: 80, channels: 3, background: { r: 12, g: 12, b: 18 } },
    })
      .composite([{ input: tile, left: 40, top: 20 }])
      .jpeg({ quality: 92 })
      .toBuffer();
    const corruptFrame = new Uint8Array([0x00, 0xff, 0x13, 0x37, 0xde, 0xad]);

    const palette = await extractPaletteFromVideoFrames([
      new Uint8Array(validFrame),
      corruptFrame,
      new Uint8Array(validFrame),
    ]);
    const chromaticCount = palette
      .map((entry) => tryParseColorToOklch(entry))
      .filter((entry) => entry && entry.C > 0.04).length;
    expect(chromaticCount).toBeGreaterThanOrEqual(1);

    const validated = validateVideoProbeResult({
      width: 640,
      height: 360,
      durationMs: 1200,
      posterJpeg: new Uint8Array(validFrame),
      sampleFramesJpeg: Array.from({ length: 12 }, () => new Uint8Array(validFrame)),
    });
    expect(validated.sampleFramesJpeg).toHaveLength(8);
  });
});

describe("Step 4C Codex R1 core regressions (B1, B3, B4)", () => {
  it("[B1] rejects directory/meta.slug mismatch with VAULT_CONFLICT_DETECTED and performs zero writes to alpha, bravo, or SQLite", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "bower-b1-slug-mismatch-"));
    tempDirs.push(root);
    const vaultDir = path.join(root, "vault");
    const cacheRoot = path.join(root, "cache");
    const vault = new VaultManager({ cacheRootOverride: cacheRoot });
    await vault.open(vaultDir, { name: "B1 Slug Mismatch", createIfMissing: true });
    try {
      const session = vault.getSessionRef();
      await vault.upsertComponent({
        slug: "alpha",
        name: "Alpha Component",
        category: "surfaces",
        code: "export default function Alpha() { return <div>Alpha</div>; }\n",
        createOnly: true,
        session,
      });
      await vault.upsertComponent({
        slug: "bravo",
        name: "Bravo Component",
        category: "surfaces",
        code: "export default function Bravo() { return <div>Bravo</div>; }\n",
        createOnly: true,
        session,
      });

      const alphaDir = path.join(vaultDir, "components", "alpha");
      const bravoDir = path.join(vaultDir, "components", "bravo");
      const alphaMetaPath = path.join(alphaDir, "meta.json");
      const alphaCodePath = path.join(alphaDir, "Component.tsx");
      const bravoMetaPath = path.join(bravoDir, "meta.json");
      const bravoCodePath = path.join(bravoDir, "Component.tsx");

      const tamperedAlpha = JSON.parse(await fs.readFile(alphaMetaPath, "utf8")) as Record<
        string,
        unknown
      >;
      delete tamperedAlpha.instanceUid;
      tamperedAlpha.slug = "bravo";
      await fs.writeFile(alphaMetaPath, `${JSON.stringify(tamperedAlpha, null, 2)}\n`, "utf8");

      const baselineAlphaMeta = await fs.readFile(alphaMetaPath);
      const baselineAlphaCode = await fs.readFile(alphaCodePath);
      const baselineBravoMeta = await fs.readFile(bravoMetaPath);
      const baselineBravoCode = await fs.readFile(bravoCodePath);
      const baselineList = vault.listComponents();

      await expect(vault.getComponent("alpha")).rejects.toMatchObject({
        code: "VAULT_CONFLICT_DETECTED",
      });
      await expect(
        vault.ensureEntityInstanceUid("component", "alpha", { session }),
      ).rejects.toMatchObject({
        code: "VAULT_CONFLICT_DETECTED",
      });

      expect((await fs.readFile(alphaMetaPath)).equals(baselineAlphaMeta)).toBe(true);
      expect((await fs.readFile(alphaCodePath)).equals(baselineAlphaCode)).toBe(true);
      expect((await fs.readFile(bravoMetaPath)).equals(baselineBravoMeta)).toBe(true);
      expect((await fs.readFile(bravoCodePath)).equals(baselineBravoCode)).toBe(true);
      expect(await fs.readdir(alphaDir)).toEqual(["Component.tsx", "meta.json"]);
      expect(await fs.readdir(bravoDir)).toEqual(["Component.tsx", "meta.json"]);
      expect(vault.listComponents()).toEqual(baselineList);
    } finally {
      vault.close();
    }
  });

  it("[B3] preserves needsReconcile when component UID backfill writes disk but index sync fails, then auto-reconciles seamlessly on next write", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "bower-b3-reconcile-"));
    tempDirs.push(root);
    const vaultDir = path.join(root, "vault");
    const cacheRoot = path.join(root, "cache");

    const seedVault = new VaultManager({ cacheRootOverride: cacheRoot });
    await seedVault.open(vaultDir, { name: "B3 Reconcile", createIfMissing: true });
    await seedVault.upsertComponent({
      slug: "legacy-sync-card",
      name: "Legacy Sync Card",
      category: "surfaces",
      code: "export default function LegacySyncCard() { return <div>Sync</div>; }\n",
      createOnly: true,
      session: seedVault.getSessionRef(),
    });
    const cacheDir = seedVault.getStatus().cacheDir;
    seedVault.close();
    if (!cacheDir) {
      throw new Error("Expected cacheDir");
    }

    const metaPath = path.join(vaultDir, "components", "legacy-sync-card", "meta.json");
    const strippedMeta = JSON.parse(await fs.readFile(metaPath, "utf8")) as Record<string, unknown>;
    delete strippedMeta.instanceUid;
    await fs.writeFile(metaPath, `${JSON.stringify(strippedMeta, null, 2)}\n`, "utf8");

    const indexer = new SqliteIndexManager(vaultDir, cacheDir);
    indexer.open();
    await indexer.rebuildFromVault();
    indexer.close();

    let injectSyncFailure = true;
    let failedSyncUid: string | undefined;
    const vault = new VaultManager({
      cacheRootOverride: cacheRoot,
      testHooks: {
        beforeComponentIndexSync: async ({ slug, instanceUid }) => {
          if (injectSyncFailure && slug === "legacy-sync-card") {
            failedSyncUid = instanceUid;
            throw new Error("Injected SQLite component index sync failure");
          }
        },
      },
    });
    const reconciledEvents: number[] = [];
    vault.onVaultEvent((event) => {
      if (event.type === "vault:reconciled") {
        reconciledEvents.push(event.vaultEpoch);
      }
    });

    await vault.open(vaultDir, { createIfMissing: false });
    try {
      expect(failedSyncUid).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      expect(vault.isReconcileNeeded()).toBe(true);
      const diskAfterFail = JSON.parse(await fs.readFile(metaPath, "utf8")) as Record<
        string,
        unknown
      >;
      expect(diskAfterFail.instanceUid).toBe(failedSyncUid);
      expect(
        vault.listComponents().find((c) => c.slug === "legacy-sync-card")?.instanceUid,
      ).toBeUndefined();

      injectSyncFailure = false;
      await vault.upsertBoard({ slug: "reconcile-trigger", name: "Reconcile Trigger" });
      expect(reconciledEvents.length).toBeGreaterThanOrEqual(1);
      expect(vault.isReconcileNeeded()).toBe(false);

      const listed = vault.listComponents().find((c) => c.slug === "legacy-sync-card");
      const loaded = await vault.getComponent("legacy-sync-card");
      const diskAfterReconcile = JSON.parse(await fs.readFile(metaPath, "utf8")) as Record<
        string,
        unknown
      >;
      expect(listed?.instanceUid).toBe(failedSyncUid);
      expect(loaded?.meta.instanceUid).toBe(failedSyncUid);
      expect(diskAfterReconcile.instanceUid).toBe(failedSyncUid);

      // Also test explicit ensureEntityInstanceUid sync failure -> dirty preserved -> next write reconciles
      vault.close();
      const metaPath2 = path.join(vaultDir, "components", "explicit-sync-card", "meta.json");
      await fs.mkdir(path.dirname(metaPath2), { recursive: true });
      await fs.writeFile(
        path.join(path.dirname(metaPath2), "Component.tsx"),
        "export default function Explicit() { return <div>Explicit</div>; }\n",
        "utf8",
      );
      const explicitBareMeta = {
        slug: "explicit-sync-card",
        name: "Explicit Sync Card",
        category: "surfaces",
        framework: "react-tailwind",
        sourceInspirationIds: [],
        status: "draft",
        version: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      };
      await fs.writeFile(metaPath2, `${JSON.stringify(explicitBareMeta, null, 2)}\n`, "utf8");
      let explicitFailedUid: string | undefined;
      let failExplicitOnce = false;
      const explicitVault = new VaultManager({
        cacheRootOverride: cacheRoot,
        testHooks: {
          beforeComponentIndexSync: async ({ slug, instanceUid }) => {
            if (failExplicitOnce && slug === "explicit-sync-card") {
              failExplicitOnce = false;
              explicitFailedUid = instanceUid;
              throw new Error("Simulated explicit sync fault");
            }
          },
        },
      });
      const explicitReconcileEvents: number[] = [];
      explicitVault.onVaultEvent((event) => {
        if (event.type === "vault:reconciled") {
          explicitReconcileEvents.push(event.vaultEpoch);
        }
      });
      await explicitVault.open(vaultDir, { createIfMissing: false });
      try {
        expect(explicitVault.isReconcileNeeded()).toBe(false);
        await fs.writeFile(metaPath2, `${JSON.stringify(explicitBareMeta, null, 2)}\n`, "utf8");
        failExplicitOnce = true;
        await expect(
          explicitVault.ensureEntityInstanceUid("component", "explicit-sync-card", {
            session: explicitVault.getSessionRef(),
          }),
        ).rejects.toThrow("Simulated explicit sync fault");
        expect(explicitVault.isReconcileNeeded()).toBe(true);
        expect(explicitFailedUid).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
        );
        const explicitDiskMid = JSON.parse(await fs.readFile(metaPath2, "utf8")) as Record<
          string,
          unknown
        >;
        expect(explicitDiskMid.instanceUid).toBe(explicitFailedUid);

        await explicitVault.upsertBoard({
          slug: "reconcile-trigger-2",
          name: "Reconcile Trigger 2",
        });
        expect(explicitReconcileEvents.length).toBe(1);
        expect(explicitVault.isReconcileNeeded()).toBe(false);
        expect(
          explicitVault.listComponents().find((c) => c.slug === "explicit-sync-card")?.instanceUid,
        ).toBe(explicitFailedUid);
        expect((await explicitVault.getComponent("explicit-sync-card"))?.meta.instanceUid).toBe(
          explicitFailedUid,
        );
        const explicitDiskFinal = JSON.parse(await fs.readFile(metaPath2, "utf8")) as Record<
          string,
          unknown
        >;
        expect(explicitDiskFinal.instanceUid).toBe(explicitFailedUid);
      } finally {
        explicitVault.close();
      }
    } finally {
      vault.close();
    }
  });

  it("[B4] mints fresh UUID on clear/restore rejecting stale pre-restore v1 save while preserving stable UID across vault reopen", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "bower-b4-fresh-uid-"));
    tempDirs.push(root);
    const vaultDir = path.join(root, "vault");
    const cacheRoot = path.join(root, "cache");
    const vault = new VaultManager({ cacheRootOverride: cacheRoot });
    await vault.open(vaultDir, {
      name: "B4 Fresh UID",
      createIfMissing: true,
      seedStarterDemo: true,
    });
    try {
      const initialUids = new Map<string, string>();
      for (const slug of STARTER_DEMO_COMPONENT_SLUGS) {
        const comp = await vault.getComponent(slug);
        if (!comp?.meta.instanceUid) {
          throw new Error(`Missing initial starter demo component: ${slug}`);
        }
        initialUids.set(slug, comp.meta.instanceUid);
      }

      vault.close();
      await vault.open(vaultDir, { createIfMissing: false, seedStarterDemo: true });
      for (const slug of STARTER_DEMO_COMPONENT_SLUGS) {
        const reopenedComp = await vault.getComponent(slug);
        expect(reopenedComp?.meta.instanceUid).toBe(initialUids.get(slug));
      }

      const sessionAfterReopen = vault.getSessionRef();
      const oldBar = await vault.getComponent("demo-action-bar");
      if (!oldBar?.meta.instanceUid) {
        throw new Error("Missing demo-action-bar");
      }
      const oldUid = oldBar.meta.instanceUid;

      await vault.clearDemoBoard({ session: sessionAfterReopen });
      const restoreRes = await vault.restoreDemoBoard({ expectedSession: sessionAfterReopen });
      expect(restoreRes.restored).toBe(true);

      const restoredBar = await vault.getComponent("demo-action-bar");
      if (!restoredBar?.meta.instanceUid) {
        throw new Error("Missing restored demo-action-bar");
      }
      expect(restoredBar.meta.instanceUid).not.toBe(oldUid);
      expect(restoredBar.meta.version).toBe(1);

      await expect(
        vault.upsertComponent({
          slug: "demo-action-bar",
          name: "Stale Pre-Restore Overwrite",
          category: restoredBar.meta.category,
          tasteSlug: restoredBar.meta.tasteSlug,
          sourceInspirationIds: restoredBar.meta.sourceInspirationIds,
          runtimeDeps: restoredBar.meta.runtimeDeps,
          previewParams: restoredBar.meta.previewParams,
          isStarterTemplate: true,
          isDemo: true,
          status: "canonical",
          session: sessionAfterReopen,
          expectedVersion: 1,
          expectedInstanceUid: oldUid,
          code: "export default function Stale() { return <div>CORRUPTED</div>; }\n",
        }),
      ).rejects.toMatchObject({ code: "ENTITY_INSTANCE_MISMATCH" });

      const verifiedAfterReject = await vault.getComponent("demo-action-bar");
      expect(verifiedAfterReject?.meta.instanceUid).toBe(restoredBar.meta.instanceUid);
      expect(verifiedAfterReject?.meta.version).toBe(1);
      expect(verifiedAfterReject?.code).toBe(restoredBar.code);
      expect(verifiedAfterReject?.code).not.toContain("CORRUPTED");
    } finally {
      vault.close();
    }
  });

  it("[R2-B3] read-only legacy component meta.json does not poison needsReconcile or block vault open, list, reconcile, or writable component saves, and heals once permission is restored", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "bower-r2-b3-ro-"));
    tempDirs.push(root);
    const vaultDir = path.join(root, "vault");
    const cacheRoot = path.join(root, "cache");

    const seedVault = new VaultManager({ cacheRootOverride: cacheRoot });
    await seedVault.open(vaultDir, { name: "R2-B3 ReadOnly Vault", createIfMissing: true });
    await seedVault.upsertComponent({
      slug: "readonly-legacy",
      name: "ReadOnly Legacy",
      category: "surfaces",
      code: "export default function ReadOnlyLegacy() { return <div>Legacy</div>; }\n",
      createOnly: true,
      session: seedVault.getSessionRef(),
    });
    const cacheDir = seedVault.getStatus().cacheDir;
    seedVault.close();
    if (!cacheDir) {
      throw new Error("Expected cacheDir");
    }

    const metaPath = path.join(vaultDir, "components", "readonly-legacy", "meta.json");
    const strippedMeta = JSON.parse(await fs.readFile(metaPath, "utf8")) as Record<string, unknown>;
    delete strippedMeta.instanceUid;
    await fs.writeFile(metaPath, `${JSON.stringify(strippedMeta, null, 2)}\n`, "utf8");

    const indexer = new SqliteIndexManager(vaultDir, cacheDir);
    indexer.open();
    await indexer.rebuildFromVault();
    indexer.close();

    const vault = new VaultManager({ cacheRootOverride: cacheRoot });
    const componentDir = path.dirname(metaPath);
    fsSync.chmodSync(metaPath, 0o444);
    if (process.platform !== "win32") {
      fsSync.chmodSync(componentDir, 0o555);
    }
    try {
      await vault.open(vaultDir, { createIfMissing: false });
      expect(vault.isReconcileNeeded()).toBe(false);

      const listed = vault.listComponents();
      expect(listed.map((item) => item.slug)).toContain("readonly-legacy");
      expect(listed.find((item) => item.slug === "readonly-legacy")?.instanceUid).toBeUndefined();

      const session = vault.getSessionRef();
      const writableV1 = await vault.upsertComponent({
        slug: "writable-card",
        name: "Writable Card",
        category: "surfaces",
        code: "export default function WritableCard() { return <div>Writable v1</div>; }\n",
        createOnly: true,
        session,
      });
      expect(writableV1.meta.version).toBe(1);
      const writableV2 = await vault.upsertComponent({
        slug: "writable-card",
        name: "Writable Card v2",
        category: "surfaces",
        code: "export default function WritableCard() { return <div>Writable v2</div>; }\n",
        expectedVersion: 1,
        expectedInstanceUid: writableV1.meta.instanceUid,
        session,
      });
      expect(writableV2.meta.version).toBe(2);
      expect(vault.isReconcileNeeded()).toBe(false);

      // Even if a direct write targeting the read-only component fails, another writable component still saves cleanly
      await expect(
        vault.upsertComponent({
          slug: "readonly-legacy",
          name: "ReadOnly Legacy Edited",
          category: "surfaces",
          code: "export default function ReadOnlyLegacy() { return <div>Edited</div>; }\n",
          expectedVersion: 1,
          session,
        }),
      ).rejects.toMatchObject({ code: "ATOMIC_WRITE_FAILED" });

      const writable2 = await vault.upsertComponent({
        slug: "writable-card-2",
        name: "Writable Card 2",
        category: "surfaces",
        code: "export default function WritableCard2() { return <div>Writable 2</div>; }\n",
        createOnly: true,
        session,
      });
      expect(writable2.meta.version).toBe(1);
      expect(vault.isReconcileNeeded()).toBe(false);

      // Restore write permission -> reopening heals UID cleanly ONCE and persists identically
      if (process.platform !== "win32") {
        fsSync.chmodSync(componentDir, 0o755);
      }
      fsSync.chmodSync(metaPath, 0o666);
      vault.close();
      await vault.open(vaultDir, { createIfMissing: false });
      expect(vault.isReconcileNeeded()).toBe(false);
      const healedUid = vault
        .listComponents()
        .find((c) => c.slug === "readonly-legacy")?.instanceUid;
      expect(healedUid).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      expect((await vault.getComponent("readonly-legacy"))?.meta.instanceUid).toBe(healedUid);
      const diskAfterHeal = JSON.parse(await fs.readFile(metaPath, "utf8")) as Record<
        string,
        unknown
      >;
      expect(diskAfterHeal.instanceUid).toBe(healedUid);

      vault.close();
      await vault.open(vaultDir, { createIfMissing: false });
      expect(vault.listComponents().find((c) => c.slug === "readonly-legacy")?.instanceUid).toBe(
        healedUid,
      );
    } finally {
      if (process.platform !== "win32") {
        try {
          fsSync.chmodSync(componentDir, 0o755);
        } catch {
          // Ignore cleanup permission restore errors.
        }
      }
      try {
        fsSync.chmodSync(metaPath, 0o666);
      } catch {
        // Ignore cleanup permission restore errors.
      }
      vault.close();
    }
  });

  it("[P-013] reconcile propagates post-commit syncComponentFile EACCES with needsReconcile=true and heals cleanly on next write", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "bower-p013-reconcile-eacces-"));
    tempDirs.push(root);
    const vaultDir = path.join(root, "vault");
    const cacheRoot = path.join(root, "cache");

    const seedVault = new VaultManager({ cacheRootOverride: cacheRoot });
    await seedVault.open(vaultDir, { name: "P-013 EACCES Vault", createIfMissing: true });
    await seedVault.upsertComponent({
      slug: "reconcile-eacces-legacy",
      name: "Reconcile EACCES Legacy",
      category: "surfaces",
      code: "export default function ReconcileEaccesLegacy() { return <div>Legacy</div>; }\n",
      createOnly: true,
      session: seedVault.getSessionRef(),
    });
    seedVault.close();

    const metaPath = path.join(vaultDir, "components", "reconcile-eacces-legacy", "meta.json");
    const vault = new VaultManager({ cacheRootOverride: cacheRoot });
    const reconciledEvents: number[] = [];
    vault.onVaultEvent((event) => {
      if (event.type === "vault:reconciled") {
        reconciledEvents.push(event.vaultEpoch);
      }
    });

    await vault.open(vaultDir, { createIfMissing: false });
    expect(vault.isReconcileNeeded()).toBe(false);

    // Strip instanceUid on disk so reconcile must backfill this legacy component
    const strippedMeta = JSON.parse(await fs.readFile(metaPath, "utf8")) as Record<string, unknown>;
    delete strippedMeta.instanceUid;
    await fs.writeFile(metaPath, `${JSON.stringify(strippedMeta, null, 2)}\n`, "utf8");

    const origSync = SqliteIndexManager.prototype.syncComponentFile;
    let failDirtyTrigger = true;
    let failLegacyWithEacces = false;
    let backfilledUid: string | undefined;
    let diskUidDuringFault: unknown;

    const syncSpy = vi
      .spyOn(SqliteIndexManager.prototype, "syncComponentFile")
      .mockImplementation(async function (this: SqliteIndexManager, component, absPath) {
        if (failDirtyTrigger && component.slug === "dirty-trigger") {
          failDirtyTrigger = false;
          throw new Error("Simulated dirty-state trigger failure");
        }
        if (failLegacyWithEacces && component.slug === "reconcile-eacces-legacy") {
          failLegacyWithEacces = false;
          backfilledUid = component.instanceUid;
          const diskDuring = JSON.parse(fsSync.readFileSync(metaPath, "utf8")) as Record<
            string,
            unknown
          >;
          diskUidDuringFault = diskDuring.instanceUid;
          throw Object.assign(new Error("EACCES: permission denied, sqlite component sync"), {
            code: "EACCES",
          });
        }
        return origSync.call(this, component, absPath);
      });

    try {
      // Put vault into dirty state (needsReconcile = true) before triggering reconcile
      await expect(
        vault.upsertComponent({
          slug: "dirty-trigger",
          name: "Dirty Trigger",
          category: "surfaces",
          code: "export default function DirtyTrigger() { return <div>Dirty</div>; }\n",
          createOnly: true,
          session: vault.getSessionRef(),
        }),
      ).rejects.toThrow("Simulated dirty-state trigger failure");
      expect(vault.isReconcileNeeded()).toBe(true);

      failLegacyWithEacces = true;
      await expect(vault.rebuildIndex()).rejects.toMatchObject({
        code: "VAULT_RECOVERY_REQUIRED",
        message: expect.stringContaining("EACCES"),
      });

      expect(reconciledEvents).toHaveLength(0);
      expect(backfilledUid).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      expect(diskUidDuringFault).toBe(backfilledUid);
      const diskAfterFault = JSON.parse(await fs.readFile(metaPath, "utf8")) as Record<
        string,
        unknown
      >;
      expect(diskAfterFault.instanceUid).toBe(backfilledUid);
      expect(vault.isReconcileNeeded()).toBe(true);
      expect(
        vault.listComponents().find((c) => c.slug === "reconcile-eacces-legacy")?.instanceUid,
      ).toBeUndefined();

      syncSpy.mockRestore();

      await vault.upsertBoard({
        slug: "post-eacces-recovery",
        name: "Post EACCES Recovery",
      });
      expect(reconciledEvents).toHaveLength(1);
      expect(vault.isReconcileNeeded()).toBe(false);

      const listed = vault.listComponents().find((c) => c.slug === "reconcile-eacces-legacy");
      const loaded = await vault.getComponent("reconcile-eacces-legacy");
      const diskFinal = JSON.parse(await fs.readFile(metaPath, "utf8")) as Record<string, unknown>;
      expect(listed?.instanceUid).toBe(backfilledUid);
      expect(loaded?.meta.instanceUid).toBe(backfilledUid);
      expect(diskFinal.instanceUid).toBe(backfilledUid);
    } finally {
      syncSpy.mockRestore();
      vault.close();
    }
  });
});
