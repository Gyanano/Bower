import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { tryParseColorToOklch } from "@bower/shared";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildDemoComponentMeta,
  extractPaletteFromMultiFrameRgba,
  extractPaletteFromVideoFrames,
  getStarterDemoComponentSeeds,
  STARTER_DEMO_COMPONENT_UIDS,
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
  it("gives every starter demo component a valid deterministic instanceUid and non-empty default props", () => {
    const seeds = getStarterDemoComponentSeeds();
    expect(seeds).toHaveLength(3);

    for (const seed of seeds) {
      const uid = STARTER_DEMO_COMPONENT_UIDS[seed.slug];
      expect(uid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
      const meta = buildDemoComponentMeta(seed, "2026-12-15T00:00:00.000Z");
      expect(meta.instanceUid).toBe(uid);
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
      expect(loaded.meta.instanceUid).toBe(STARTER_DEMO_COMPONENT_UIDS["demo-action-bar"]);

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
        expect(demoListed?.instanceUid).toBe(STARTER_DEMO_COMPONENT_UIDS["demo-action-bar"]);
        expect(customListed?.instanceUid).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
        );

        const loadedDemo = await reopened.getComponent("demo-action-bar");
        expect(loadedDemo?.meta.instanceUid).toBe(STARTER_DEMO_COMPONENT_UIDS["demo-action-bar"]);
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
        expect(saved.meta.instanceUid).toBe(STARTER_DEMO_COMPONENT_UIDS["demo-action-bar"]);

        await reopened.close();

        // Reopen again and confirm healed UID + version persisted stably to disk
        const thirdOpen = new VaultManager({ cacheRootOverride: cacheRoot });
        await thirdOpen.open(vaultDir, { createIfMissing: false });
        try {
          const persisted = await thirdOpen.getComponent("demo-action-bar");
          expect(persisted?.meta.version).toBe(2);
          expect(persisted?.meta.instanceUid).toBe(STARTER_DEMO_COMPONENT_UIDS["demo-action-bar"]);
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
