import { DatabaseSync } from "node:sqlite";
import { parseOklchString } from "@bower/shared";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import {
  computeSha256,
  extractPaletteFromImageBuffer,
  inspectAndGenerateThumb,
  SHARP_SAFE_OPTIONS,
} from "../index.js";
import {
  cleanupTestEnvironment,
  createSamplePng,
  createTempWorkspace,
  openTestVault,
} from "./test-fixtures.js";

afterEach(async () => {
  await cleanupTestEnvironment();
});

async function createSixColorGridImage(width = 1200, height = 800): Promise<Buffer> {
  const bands: Array<[number, number, number]> = [
    [235, 64, 52],
    [245, 198, 45],
    [46, 184, 92],
    [35, 132, 240],
    [138, 72, 232],
    [242, 242, 246],
  ];
  const bandW = Math.floor(width / 3);
  const bandH = Math.floor(height / 2);

  const composites = await Promise.all(
    bands.map(async ([r, g, b], idx) => {
      const tile = await sharp({
        create: { width: bandW, height: bandH, channels: 3, background: { r, g, b } },
        ...SHARP_SAFE_OPTIONS,
      })
        .png()
        .toBuffer();
      return {
        input: tile,
        left: (idx % 3) * bandW,
        top: Math.floor(idx / 3) * bandH,
      };
    }),
  );

  return sharp({
    create: { width, height, channels: 3, background: { r: 24, g: 24, b: 28 } },
    ...SHARP_SAFE_OPTIONS,
  })
    .composite(composites)
    .png()
    .toBuffer();
}

describe("deterministic local palette extraction (<150ms) and Sharp guards", () => {
  it("extracts 5-6 deterministic OKLCH swatches under 150ms and stays identical across repeated runs", async () => {
    const img = await createSixColorGridImage(1200, 800);
    const bytes = new Uint8Array(img);

    // Warm sharp worker pool once before strict latency measurement
    await extractPaletteFromImageBuffer(bytes);

    const t0 = performance.now();
    const run1 = await extractPaletteFromImageBuffer(bytes);
    const elapsedMs = performance.now() - t0;
    const run2 = await extractPaletteFromImageBuffer(bytes);

    expect(run1.length).toBeGreaterThanOrEqual(5);
    expect(run1.length).toBeLessThanOrEqual(6);
    expect(run1).toEqual(run2);
    expect(elapsedMs).toBeLessThan(150);

    for (const swatch of run1) {
      expect(() => parseOklchString(swatch)).not.toThrow();
    }
    expect(SHARP_SAFE_OPTIONS).toEqual({
      limitInputPixels: 40_000_000,
      pages: 1,
    });
  });

  it("reuses inspectAndGenerateThumb decode to populate paletteOklch automatically", async () => {
    const workspace = await createTempWorkspace();
    const img = await createSixColorGridImage(600, 400);
    const bytes = new Uint8Array(img);
    const sha = computeSha256(bytes);

    const res = await inspectAndGenerateThumb({
      source: bytes,
      sha256: sha,
      vaultDir: workspace.vaultDir,
      cacheDir: workspace.cacheRoot,
    });
    expect(res.generated).toBe(true);
    expect(res.paletteOklch.length).toBeGreaterThanOrEqual(5);
  });
});

describe("SQLite v2 OKLab bounding-box filterInspirationsByColor", () => {
  it("uses idx_inspiration_colors_lab, ranks by perceptual distance, and cleans up inspiration_colors on delete", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "Color Filter Vault" });

    const bluePng = await createSamplePng({ width: 200, height: 150, rgb: [18, 112, 235] });
    const tealPng = await createSamplePng({ width: 200, height: 150, rgb: [24, 152, 185] });
    const redPng = await createSamplePng({ width: 200, height: 150, rgb: [225, 42, 48] });

    const blue = await vault.importImage({
      bytesBase64: bluePng.toString("base64"),
      title: "Cobalt Card",
      dimensions: ["color"],
      boardSlugs: ["palette-board"],
    });
    const teal = await vault.importImage({
      bytesBase64: tealPng.toString("base64"),
      title: "Teal Card",
      dimensions: ["color", "layout"],
    });
    const red = await vault.importImage({
      bytesBase64: redPng.toString("base64"),
      title: "Crimson Card",
      dimensions: ["layout"],
    });

    const targetBlue = blue.inspiration.paletteOklch[0] ?? "oklch(0.57 0.21 257)";
    const filtered = vault.filterInspirationsByColor({
      targetOklch: targetBlue,
      maxDistance: 0.25,
    });

    expect(filtered.length).toBeGreaterThanOrEqual(1);
    expect(filtered[0]?.inspiration.id).toBe(blue.inspiration.id);
    expect(filtered[0]?.minDistance).toBeLessThan(0.02);
    expect(filtered.some((item) => item.inspiration.id === red.inspiration.id)).toBe(false);

    // Filter with dimension and boardSlug constraints
    const narrowed = vault.filterInspirationsByColor({
      targetOklch: targetBlue,
      maxDistance: 0.4,
      dimension: "layout",
    });
    expect(narrowed.map((item) => item.inspiration.id)).not.toContain(blue.inspiration.id);
    expect(narrowed.map((item) => item.inspiration.id)).toContain(teal.inspiration.id);

    // Verify SQLite uses idx_inspiration_colors_lab bounding box index
    const dbPath = vault.getStatus().indexDbPath;
    if (!dbPath) throw new Error("Expected indexDbPath");
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const planRows = db
        .prepare(
          `EXPLAIN QUERY PLAN
          SELECT c.inspiration_id, MIN((c.l - 0.5)*(c.l - 0.5)) AS min_d2
          FROM inspiration_colors c
          WHERE c.l BETWEEN 0.3 AND 0.7 AND c.a BETWEEN -0.2 AND 0.2 AND c.b BETWEEN -0.3 AND 0.1
          GROUP BY c.inspiration_id`,
        )
        .all() as Array<{ detail: string }>;
      expect(planRows.some((r) => r.detail.includes("idx_inspiration_colors_lab"))).toBe(true);
    } finally {
      db.close();
    }

    // Deleting an inspiration must remove its inspiration_colors rows cleanly
    await vault.deleteInspiration({ id: blue.inspiration.id });
    const dbAfterDelete = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const leftover = dbAfterDelete
        .prepare("SELECT COUNT(*) AS cnt FROM inspiration_colors WHERE inspiration_id = ?")
        .get(blue.inspiration.id) as { cnt: number };
      expect(leftover.cnt).toBe(0);
    } finally {
      dbAfterDelete.close();
    }
  });
});
