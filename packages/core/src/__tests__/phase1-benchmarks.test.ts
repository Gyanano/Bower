import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type BoardEntity,
  BoardEntitySchema,
  type ClipReceipt,
  ClipReceiptSchema,
  type ComponentMeta,
  ComponentMetaSchema,
  deriveTasteTokens,
  type InspirationMeta,
  InspirationMetaSchema,
  oklchToOklab,
  parseColorToOklch,
  type TasteManifest,
  TasteManifestSchema,
} from "@bower/shared";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { SqliteIndexManager } from "../sqlite-index.js";
import { inspectAndGenerateThumb } from "../thumbnails.js";
import { VaultManager } from "../vault.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const STARTER_DEMO_DIR = path.join(REPO_ROOT, "apps/desktop/resources/starter-demo");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

function makePaletteForIndex(index: number): string[] {
  const hue = (index * 19) % 360;
  const lightness = Number((0.28 + (index % 11) * 0.055).toFixed(4));
  const chroma = Number((0.08 + (index % 7) * 0.025).toFixed(4));
  return [
    `oklch(${lightness} ${chroma} ${hue})`,
    `oklch(${Number((0.35 + ((index + 2) % 9) * 0.06).toFixed(4))} 0.14 ${(hue + 55) % 360})`,
    `oklch(${Number((0.42 + ((index + 4) % 8) * 0.05).toFixed(4))} 0.11 ${(hue + 130) % 360})`,
    `oklch(0.92 0.015 ${(hue + 180) % 360})`,
    `oklch(0.24 0.03 ${(hue + 240) % 360})`,
    `oklch(0.68 0.16 ${(hue + 300) % 360})`,
  ];
}

describe("[Stage 3 Benchmarks & Query Plans]", () => {
  it("1. OKLab bounding-box color filter hits idx_inspiration_colors_lab and keeps median query < 5ms across 200 inspirations", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-bench-oklab-"));
    const vaultDir = path.join(root, "vault");
    const cacheRoot = path.join(root, "cache-root");
    const manager = new VaultManager({ cacheRootOverride: cacheRoot });
    cleanups.push(async () => {
      manager.close();
      await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    });

    const status = await manager.open(vaultDir, { name: "Benchmark Vault", createIfMissing: true });
    const nowIso = "2026-12-14T00:00:00.000Z";

    await Promise.all(
      Array.from({ length: 200 }, (_, i) => {
        const id = `insp_bench_${String(i).padStart(3, "0")}`;
        const sha = crypto.createHash("sha256").update(`bench-blob-${i}`).digest("hex");
        const meta: InspirationMeta = InspirationMetaSchema.parse({
          id,
          instanceUid: crypto.randomUUID(),
          blobSha256: sha,
          mimeType: "image/webp",
          ext: "webp",
          sizeBytes: 32_768,
          width: 960,
          height: 640,
          title: `Benchmark Inspiration ${i}`,
          notes: "",
          captureSource: "manual",
          boardSlugs: i % 3 === 0 ? ["editorial"] : [],
          tags: [`palette-${i % 10}`],
          dimensions: ["color", "layout"],
          paletteOklch: makePaletteForIndex(i),
          status: "active",
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        return fsp.writeFile(
          path.join(vaultDir, "inspirations", "meta", `${id}.json`),
          JSON.stringify(meta),
          "utf8",
        );
      }),
    );

    await manager.rebuildIndex();

    const targetOklch = "oklch(0.62 0.16 48)";
    const targetLab = oklchToOklab(parseColorToOklch(targetOklch));
    const radius = 0.16;
    const radiusSq = radius * radius;
    const minL = targetLab.L - radius;
    const maxL = targetLab.L + radius;
    const minA = targetLab.a - radius;
    const maxA = targetLab.a + radius;
    const minB = targetLab.b - radius;
    const maxB = targetLab.b + radius;

    if (!status.indexDbPath) {
      throw new Error("Expected indexDbPath when vault is open");
    }
    const roDb = new DatabaseSync(status.indexDbPath, { readOnly: true });
    try {
      const colorCountRow = roDb
        .prepare("SELECT COUNT(*) AS cnt FROM inspiration_colors")
        .get() as { cnt: number };
      expect(colorCountRow.cnt).toBe(1200);

      const explainRows = roDb
        .prepare(
          `EXPLAIN QUERY PLAN
          SELECT
            i.meta_json,
            MIN((c.l - ?) * (c.l - ?) + (c.a - ?) * (c.a - ?) + (c.b - ?) * (c.b - ?)) AS min_d2,
            (
              SELECT c2.oklch_str
              FROM inspiration_colors c2
              WHERE c2.inspiration_id = i.id
                AND c2.l BETWEEN ? AND ?
                AND c2.a BETWEEN ? AND ?
                AND c2.b BETWEEN ? AND ?
              ORDER BY ((c2.l - ?) * (c2.l - ?) + (c2.a - ?) * (c2.a - ?) + (c2.b - ?) * (c2.b - ?)) ASC,
                       c2.palette_rank ASC
              LIMIT 1
            ) AS matched_oklch
          FROM inspiration_colors c
          JOIN inspirations_index i ON i.id = c.inspiration_id
          WHERE c.l BETWEEN ? AND ? AND c.a BETWEEN ? AND ? AND c.b BETWEEN ? AND ?
          GROUP BY i.id
          HAVING min_d2 <= ?
          ORDER BY min_d2 ASC, i.updated_at DESC, i.id ASC
          LIMIT ?`,
        )
        .all(
          targetLab.L,
          targetLab.L,
          targetLab.a,
          targetLab.a,
          targetLab.b,
          targetLab.b,
          minL,
          maxL,
          minA,
          maxA,
          minB,
          maxB,
          targetLab.L,
          targetLab.L,
          targetLab.a,
          targetLab.a,
          targetLab.b,
          targetLab.b,
          minL,
          maxL,
          minA,
          maxA,
          minB,
          maxB,
          radiusSq,
          200,
        ) as Array<{ id: number; parent: number; notused: number; detail: string }>;

      const planLines = explainRows.map((row) => row.detail);
      expect(planLines.join("\n")).toContain("idx_inspiration_colors_lab");

      const tCold0 = performance.now();
      const coldMatches = manager.filterInspirationsByColor({
        targetOklch,
        maxDistance: radius,
        includeDemo: true,
        limit: 200,
      });
      const coldMs = performance.now() - tCold0;
      expect(coldMatches.length).toBeGreaterThan(0);

      const warmDurations: number[] = [];
      for (let run = 0; run < 50; run += 1) {
        const t0 = performance.now();
        manager.filterInspirationsByColor({
          targetOklch,
          maxDistance: radius,
          includeDemo: true,
          limit: 200,
        });
        warmDurations.push(performance.now() - t0);
      }

      const warmP50 = percentile(warmDurations, 50);
      const warmP95 = percentile(warmDurations, 95);
      const warmMax = Math.max(...warmDurations);

      console.info(
        JSON.stringify({
          benchmark: "oklab_filter_200x6",
          cpu: os.cpus()[0]?.model ?? "unknown",
          node: process.version,
          inspirations: 200,
          colorRows: colorCountRow.cnt,
          matchedCount: coldMatches.length,
          coldMs: Number(coldMs.toFixed(3)),
          warmP50Ms: Number(warmP50.toFixed(3)),
          warmP95Ms: Number(warmP95.toFixed(3)),
          warmMaxMs: Number(warmMax.toFixed(3)),
          explainQueryPlan: planLines,
        }),
      );

      expect(warmP50).toBeLessThan(5);
      expect(warmP95).toBeLessThan(25);
    } finally {
      roDb.close();
    }
  });

  it("2. Full SQLite OS-cache wipe + rebuildFromVault on 50 entities finishes < 2000ms", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-bench-rebuild-"));
    const vaultDir = path.join(root, "vault");
    const cacheDir = path.join(root, "os-cache", "bench-vault");
    const manager = new VaultManager({ cacheRootOverride: path.join(root, "mgr-cache") });
    let benchIndex: SqliteIndexManager | null = null;
    cleanups.push(async () => {
      benchIndex?.close();
      manager.close();
      await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    });

    await manager.open(vaultDir, { name: "Rebuild Benchmark Vault", createIfMissing: true });
    const nowIso = "2026-12-14T00:00:00.000Z";

    // Seed exact 50 SSOT entities: 30 inspirations + 5 boards + 3 tastes + 4 components + 8 clip-receipts
    const seedWrites: Array<Promise<void>> = [];
    for (let i = 0; i < 30; i += 1) {
      const id = `insp_rebuild_${String(i).padStart(2, "0")}`;
      const sha = crypto.createHash("sha256").update(`rebuild-insp-${i}`).digest("hex");
      const clientClipId = i < 8 ? `clip_rebuild_${String(i).padStart(2, "0")}` : undefined;
      const meta: InspirationMeta = InspirationMetaSchema.parse({
        id,
        instanceUid: crypto.randomUUID(),
        blobSha256: sha,
        mimeType: "image/webp",
        ext: "webp",
        sizeBytes: 32_768,
        width: 960,
        height: 640,
        title: `Rebuild Inspiration ${i}`,
        notes: `Notes for ${i}`,
        captureSource: i < 8 ? "extension" : "manual",
        boardSlugs: [`board-0${(i % 5) + 1}`],
        tags: ["benchmark", `tag-${i % 4}`],
        dimensions: ["color", "texture"],
        clientClipId,
        paletteOklch: makePaletteForIndex(i),
        status: "active",
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      seedWrites.push(
        fsp.writeFile(
          path.join(vaultDir, "inspirations", "meta", `${id}.json`),
          JSON.stringify(meta),
          "utf8",
        ),
      );
      if (clientClipId) {
        const receipt: ClipReceipt = ClipReceiptSchema.parse({
          schemaVersion: 1,
          clientClipId,
          contentSha256: sha,
          outcome: "created",
          inspirationId: id,
          createdAt: nowIso,
        });
        seedWrites.push(
          fsp.writeFile(
            path.join(vaultDir, "inspirations", "clip-receipts", `${clientClipId}.json`),
            JSON.stringify(receipt),
            "utf8",
          ),
        );
      }
    }

    for (let b = 1; b <= 5; b += 1) {
      const board: BoardEntity = BoardEntitySchema.parse({
        slug: `board-0${b}`,
        name: `Benchmark Board ${b}`,
        description: `Board ${b}`,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      seedWrites.push(
        fsp.writeFile(
          path.join(vaultDir, "boards", `${board.slug}.json`),
          JSON.stringify(board),
          "utf8",
        ),
      );
    }

    const derived = deriveTasteTokens({
      paletteOklch: makePaletteForIndex(3),
      spacingScale: "balanced",
      radiusScale: "restrained",
      elevationScale: "glass",
      neutralWarmth: "neutral",
    });

    for (let t = 1; t <= 3; t += 1) {
      const slug = `taste-0${t}`;
      const tasteDir = path.join(vaultDir, "tastes", slug);
      await fsp.mkdir(tasteDir, { recursive: true });
      const manifest: TasteManifest = TasteManifestSchema.parse({
        slug,
        instanceUid: crypto.randomUUID(),
        name: `Benchmark Taste ${t}`,
        summary: `Taste ${t} summary`,
        sourceInspirationIds: ["insp_rebuild_00"],
        tags: ["benchmark"],
        version: 1,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      seedWrites.push(
        fsp.writeFile(path.join(tasteDir, "manifest.json"), JSON.stringify(manifest), "utf8"),
      );
      seedWrites.push(
        fsp.writeFile(path.join(tasteDir, "tokens.json"), JSON.stringify(derived.tokens), "utf8"),
      );
    }

    for (let c = 1; c <= 4; c += 1) {
      const slug = `comp-0${c}`;
      const compDir = path.join(vaultDir, "components", slug);
      await fsp.mkdir(compDir, { recursive: true });
      const compMeta: ComponentMeta = ComponentMetaSchema.parse({
        slug,
        name: `Benchmark Component ${c}`,
        category: "card",
        framework: "react-tailwind",
        tasteSlug: "taste-01",
        sourceInspirationIds: ["insp_rebuild_00"],
        status: "canonical",
        version: 1,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      seedWrites.push(
        fsp.writeFile(path.join(compDir, "meta.json"), JSON.stringify(compMeta), "utf8"),
      );
      seedWrites.push(
        fsp.writeFile(
          path.join(compDir, "Component.tsx"),
          "export function Demo() { return null; }\n",
          "utf8",
        ),
      );
    }
    await Promise.all(seedWrites);
    manager.close();

    // Ensure OS cache is wiped completely before cold rebuildFromVault timing
    await fsp.rm(cacheDir, { recursive: true, force: true });
    benchIndex = new SqliteIndexManager(vaultDir, cacheDir);

    const t0 = performance.now();
    benchIndex.open();
    const rebuilt = await benchIndex.rebuildFromVault();
    const durationMs = performance.now() - t0;

    expect(rebuilt.counts).toEqual({
      inspirations: 30,
      boards: 5,
      tastes: 3,
      components: 4,
    });
    for (let r = 0; r < 8; r += 1) {
      expect(
        benchIndex.findClipReceipt(`clip_rebuild_${String(r).padStart(2, "0")}`),
      ).not.toBeNull();
    }

    console.info(
      JSON.stringify({
        benchmark: "rebuild_from_vault_50_entities",
        cpu: os.cpus()[0]?.model ?? "unknown",
        node: process.version,
        state: "cold_cache_wiped",
        entities: 50,
        breakdown: { inspirations: 30, boards: 5, tastes: 3, components: 4, clipReceipts: 8 },
        durationMs: Number(durationMs.toFixed(3)),
      }),
    );

    expect(durationMs).toBeLessThan(2000);
  });

  it("3. Deterministic local OKLCH palette + 480px WebP thumbnail on the 5 real 960x640 starter-demo WebPs achieves p95 < 150ms", async () => {
    const entries = (await fsp.readdir(STARTER_DEMO_DIR))
      .filter((name) => /^demo-0[1-5]-.*\.webp$/.test(name))
      .sort();
    expect(entries).toHaveLength(5);

    const loadedAssets = await Promise.all(
      entries.map(async (name) => {
        const bytes = new Uint8Array(await fsp.readFile(path.join(STARTER_DEMO_DIR, name)));
        const meta = await sharp(bytes).metadata();
        expect(meta.format).toBe("webp");
        expect(meta.width).toBe(960);
        expect(meta.height).toBe(640);
        return { name, bytes };
      }),
    );

    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-bench-thumb-"));
    const vaultDir = path.join(root, "vault");
    const cacheDir = path.join(root, "os-cache");
    await fsp.mkdir(vaultDir, { recursive: true });
    await fsp.mkdir(cacheDir, { recursive: true });
    cleanups.push(async () => {
      await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    });

    const durationsMs: number[] = [];
    for (let round = 0; round < 4; round += 1) {
      for (const asset of loadedAssets) {
        const uniqueSha = crypto
          .createHash("sha256")
          .update(`${asset.name}-round-${round}`)
          .digest("hex");
        const t0 = performance.now();
        const result = await inspectAndGenerateThumb({
          source: asset.bytes,
          sha256: uniqueSha,
          vaultDir,
          cacheDir,
          extractPalette: true,
        });
        const elapsed = performance.now() - t0;
        durationsMs.push(elapsed);

        expect(result.generated).toBe(true);
        expect(result.width).toBe(960);
        expect(result.height).toBe(640);
        expect(result.paletteOklch.length).toBeGreaterThanOrEqual(5);
        expect(result.paletteOklch.length).toBeLessThanOrEqual(6);
        expect(fs.existsSync(result.thumbPath)).toBe(true);
      }
    }

    const coldFirstMs = durationsMs[0] ?? 0;
    const warmDurations = durationsMs.slice(1);
    const p50Ms = percentile(durationsMs, 50);
    const p95Ms = percentile(durationsMs, 95);
    const warmP95Ms = percentile(warmDurations, 95);
    const maxMs = Math.max(...durationsMs);

    console.info(
      JSON.stringify({
        benchmark: "palette_and_480px_webp_960x640",
        cpu: os.cpus()[0]?.model ?? "unknown",
        node: process.version,
        assetCount: loadedAssets.length,
        totalUncachedRuns: durationsMs.length,
        coldFirstMs: Number(coldFirstMs.toFixed(3)),
        allRunsP50Ms: Number(p50Ms.toFixed(3)),
        allRunsP95Ms: Number(p95Ms.toFixed(3)),
        warmP95Ms: Number(warmP95Ms.toFixed(3)),
        maxMs: Number(maxMs.toFixed(3)),
      }),
    );

    expect(p95Ms).toBeLessThan(150);
  });
});
