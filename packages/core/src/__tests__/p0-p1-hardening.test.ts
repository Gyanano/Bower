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
});
