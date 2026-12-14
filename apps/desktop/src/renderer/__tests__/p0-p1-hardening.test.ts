import type { BowerHostBridge, InspirationMeta, VaultSessionRef } from "@bower/shared";
import { describe, expect, it } from "vitest";
import { buildManualComponentDraftInput } from "@/components/studio/manual-draft";
import {
  enqueueStatusToast,
  inferToastCategory,
  MAX_VISIBLE_STATUS_TOASTS,
  type StatusToastItem,
} from "@/components/workbench/toast-center";
import { extractDroppedMediaFiles } from "@/lib/capture-routing";
import { runSessionBoundImageImportBatch } from "@/lib/host-bridge-adapter";
import {
  computeRegularPanBounds,
  computeTallPageRenderWidth,
  isTallFullPageDimensions,
} from "@/lib/media-layout";
import { aggregateCorpusPalette, deduplicateCorpusSwatches } from "@/lib/taste-helpers";

describe("P0-2 tall-page classification & reader geometry", () => {
  it("classifies screenshots by aspect ratio >= 2.2 AND height >= 1200", () => {
    expect(isTallFullPageDimensions(1440, 5930)).toBe(true);
    expect(isTallFullPageDimensions(1280, 2900)).toBe(true);
    expect(isTallFullPageDimensions(200, 600)).toBe(false);
    expect(isTallFullPageDimensions(1440, 1400)).toBe(false);
    expect(isTallFullPageDimensions(undefined, 5930)).toBe(false);
  });

  it("computes fit-width (>= 880px on 1264px viewport), actual, and overview widths", () => {
    const fitWidth = computeTallPageRenderWidth({
      mode: "fit-width",
      stageWidth: 1264,
      stageHeight: 720,
      naturalWidth: 1440,
      naturalHeight: 5930,
    });
    expect(fitWidth).toBeGreaterThanOrEqual(880);
    expect(fitWidth).toBeLessThanOrEqual(1168);

    const actual = computeTallPageRenderWidth({
      mode: "actual",
      stageWidth: 1264,
      stageHeight: 720,
      naturalWidth: 1440,
      naturalHeight: 5930,
    });
    expect(actual).toBe(1440);

    const overview = computeTallPageRenderWidth({
      mode: "overview",
      stageWidth: 1264,
      stageHeight: 720,
      naturalWidth: 1440,
      naturalHeight: 5930,
    });
    expect(overview).toBeLessThan(fitWidth);
    expect(Math.round((overview / 1440) * 5930)).toBeLessThanOrEqual(700);
  });

  it("computes edge-accurate pan bounds without artificial horizontal drift on narrow assets", () => {
    expect(
      computeRegularPanBounds({
        stageWidth: 1000,
        stageHeight: 700,
        naturalWidth: 400,
        naturalHeight: 700,
        zoom: 1.5,
      }),
    ).toEqual({ maxX: 0, maxY: 175 });

    expect(
      computeRegularPanBounds({
        stageWidth: 1000,
        stageHeight: 700,
        naturalWidth: 1000,
        naturalHeight: 700,
        zoom: 1,
      }),
    ).toEqual({ maxX: 0, maxY: 0 });
  });
});

describe("P1-1 toast queue dedup & bulk import progress callbacks", () => {
  it("replaces older toasts in the same category and enforces max 2 visible toasts", () => {
    let queue: StatusToastItem[] = [];
    queue = enqueueStatusToast(queue, {
      id: "t1",
      tone: "error",
      title: "保存组件失败",
      subtitle: "组件版本已更新",
    });
    const firstToast = queue[0];
    expect(firstToast).toBeDefined();
    if (firstToast) {
      expect(inferToastCategory(firstToast)).toBe("component");
    }

    queue = enqueueStatusToast(queue, {
      id: "t2",
      tone: "success",
      title: "组件已保存",
      subtitle: "Draft v2",
    });
    expect(queue).toHaveLength(1);
    expect(queue[0]?.id).toBe("t2");

    queue = enqueueStatusToast(queue, {
      id: "t3",
      tone: "info",
      title: "已复制路径",
    });
    queue = enqueueStatusToast(queue, {
      id: "t4",
      tone: "success",
      title: "扩展配对完成",
      category: "extension",
    });
    expect(queue).toHaveLength(MAX_VISIBLE_STATUS_TOASTS);
    expect(queue.map((t) => t.id)).toEqual(["t3", "t4"]);
  });

  it("emits onProgress and onItemImported incrementally across multi-file import batches", async () => {
    const session: VaultSessionRef = { vaultInstanceKey: "a".repeat(64), vaultEpoch: 1 };
    const progressEvents: Array<{ completed: number; total: number }> = [];
    const importedIds: string[] = [];

    const mockBridge: Pick<BowerHostBridge, "inspirations"> = {
      inspirations: {
        importImage: async (input: { title?: string }) => {
          const idx = importedIds.length + 1;
          return {
            deduplicated: false,
            inspiration: {
              id: `insp_${idx}`,
              blobSha256: `${String(idx).repeat(64)}`.slice(0, 64),
              mediaKind: "image",
              mimeType: "image/png",
              sizeBytes: 128,
              width: 300,
              height: 200,
              title: input.title ?? "test",
              tags: [],
              dimensions: [],
              boardSlugs: [],
              captureSource: "drop",
              paletteOklch: [],
              paletteHex: [],
              status: "unread",
              createdAt: "2026-12-15T00:00:00.000Z",
              updatedAt: "2026-12-15T00:00:00.000Z",
            },
          };
        },
      } as unknown as BowerHostBridge["inspirations"],
    };

    const files = [
      new File([new Uint8Array([1, 2])], "one.png", { type: "image/png" }),
      new File([new Uint8Array([3, 4])], "two.png", { type: "image/png" }),
      new File([new Uint8Array([5, 6])], "three.png", { type: "image/png" }),
    ];

    const result = await runSessionBoundImageImportBatch({
      bridge: mockBridge,
      files,
      captureSource: "drop",
      boardSlugs: [],
      getCurrentSession: () => session,
      onProgress: (p) => progressEvents.push({ completed: p.completed, total: p.total }),
      onItemImported: (item) => importedIds.push(item.id),
    });

    expect(result.abortedBySessionChange).toBe(false);
    expect(result.importedItems).toHaveLength(3);
    expect(importedIds).toEqual(["insp_1", "insp_2", "insp_3"]);
    expect(progressEvents.map((p) => p.completed)).toEqual([0, 1, 2, 3]);
  });
});

describe("P1-2 unified drop routing", () => {
  it("accepts PNG, GIF, MP4, and WebM together while filtering unsupported files", () => {
    const mixed = [
      new File(["png"], "shot.png", { type: "image/png" }),
      new File(["gif"], "loop.gif", { type: "image/gif" }),
      new File(["mp4"], "motion.mp4", { type: "video/mp4" }),
      new File(["webm"], "clip.webm", { type: "video/webm" }),
      new File(["txt"], "notes.txt", { type: "text/plain" }),
    ];
    const accepted = extractDroppedMediaFiles(mixed);
    expect(accepted.map((file) => file.name)).toEqual([
      "shot.png",
      "loop.gif",
      "motion.mp4",
      "clip.webm",
    ]);
  });
});

describe("P1-5 OKLab swatch deduplication & P0-1 manual draft builder", () => {
  it("clusters near-duplicate grays and surfaces chromatic accents concisely", () => {
    const swatches = deduplicateCorpusSwatches(
      [
        "oklch(0.18 0.004 260)",
        "oklch(0.19 0.005 262)",
        "oklch(0.21 0.004 258)",
        "oklch(0.23 0.006 255)",
        "oklch(0.62 0.21 264)",
        "oklch(0.68 0.17 160)",
        "oklch(0.74 0.16 65)",
      ],
      { maxSwatches: 12 },
    );

    expect(swatches.length).toBeLessThanOrEqual(12);
    expect(swatches).toContain("oklch(0.62 0.21 264)");
    expect(swatches).toContain("oklch(0.68 0.17 160)");
    expect(swatches).toContain("oklch(0.74 0.16 65)");
    const darkGrayRepeats = swatches.filter(
      (c) => c.includes("0.004") || c.includes("0.005") || c.includes("0.006"),
    );
    expect(darkGrayRepeats.length).toBeLessThanOrEqual(1);

    const mockItems = [
      {
        excludedFromTaste: false,
        paletteOklch: ["oklch(0.18 0.004 260)", "oklch(0.62 0.21 264)"],
      },
      {
        excludedFromTaste: true,
        paletteOklch: ["oklch(0.7 0.25 20)"],
      },
    ] as unknown as InspirationMeta[];
    const agg = aggregateCorpusPalette(mockItems);
    expect(agg).toContain("oklch(0.62 0.21 264)");
    expect(agg).not.toContain("oklch(0.7 0.25 20)");
  });

  it("builds a manual runnable draft with createOnly, UUID instanceUid, and no forbidden CSS/timers", () => {
    const draft = buildManualComponentDraftInput({
      tasteSlug: "my-taste",
      sourceInspirationIds: ["insp_demo_ref", "insp_demo_ref"],
      existingSlugs: new Set(["ref-component-1"]),
      session: { vaultInstanceKey: "b".repeat(64), vaultEpoch: 2 },
      nowMs: 1734220800000,
    });

    expect(draft.createOnly).toBe(true);
    expect(draft.instanceUid).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(draft.sourceInspirationIds).toEqual(["insp_demo_ref"]);
    expect(draft.previewParams?.defaultProps).toBeTruthy();
    expect(draft.code).not.toMatch(/transition-all|backdrop-blur|setInterval/);
  });
});
