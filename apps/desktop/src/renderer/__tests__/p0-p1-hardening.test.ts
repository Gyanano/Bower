import fs from "node:fs";
import path from "node:path";
import type { BowerHostBridge, InspirationMeta, VaultEvent, VaultSessionRef } from "@bower/shared";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { shouldIgnoreSpaceVideoShortcut } from "@/components/studio/ComponentStudio";
import { buildManualComponentDraftInput } from "@/components/studio/manual-draft";
import {
  DIMENSION_TOAST_MS,
  enqueueStatusToast,
  inferToastCategory,
  MAX_VISIBLE_STATUS_TOASTS,
  type StatusToastItem,
  ToastCenter,
  UNDO_DEMO_TOAST_MS,
} from "@/components/workbench/toast-center";
import { extractDroppedMediaFiles } from "@/lib/capture-routing";
import {
  advancePaginationOffset,
  createImportBatchTracker,
  hydrateInspiration,
  removeLoadedInspiration,
  runSessionBoundImageImportBatch,
} from "@/lib/host-bridge-adapter";
import {
  computeRegularPanBounds,
  computeTallPageRenderWidth,
  isTallFullPageDimensions,
} from "@/lib/media-layout";
import {
  aggregateCorpusPalette,
  createWorkspaceRefreshTracker,
  deduplicateCorpusSwatches,
  isSameVaultSession,
} from "@/lib/taste-helpers";
import { classifyVaultEvent } from "@/lib/vault-events";
import { createMiniDispatchEvent, findMiniElements, setupMiniDom } from "./mini-dom-harness";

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
    expect(overview).toBeLessThanOrEqual(Math.floor(1440 * ((720 - 32) / 5930)));
    expect(Math.ceil((overview / 1440) * 5930) + 26).toBeLessThanOrEqual(720);

    // N1: verify ultra-tall pages (1440x5930 and 1440x7991) never clamp at 160px and never overflow stageHeight
    for (const [natW, natH] of [
      [1440, 5930],
      [1440, 7991],
    ] as const) {
      for (const stageH of [560, 590, 640, 720]) {
        const w = computeTallPageRenderWidth({
          mode: "overview",
          stageWidth: 1264,
          stageHeight: stageH,
          naturalWidth: natW,
          naturalHeight: natH,
        });
        expect(w).toBeGreaterThanOrEqual(1);
        if (natH === 7991 || stageH < 688) {
          expect(w).toBeLessThan(160);
        }
        const renderedH = Math.ceil((w / natW) * natH);
        expect(renderedH + 26).toBeLessThanOrEqual(stageH);
      }
    }

    const modalSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, "../components/smoothui/quick-look-modal.tsx"),
      "utf8",
    );
    expect(modalSrc).toContain("mx-auto block max-w-none");
    expect(modalSrc).not.toMatch(/tallScrollRef[\s\S]{0,160}justify-center/);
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

  it("[Pre-Trial 2] tracks out-of-order concurrent batches and resets progress immediately on Vault A->B switch", async () => {
    const sessionA: VaultSessionRef = { vaultInstanceKey: "a".repeat(64), vaultEpoch: 1 };
    const sessionB: VaultSessionRef = { vaultInstanceKey: "b".repeat(64), vaultEpoch: 2 };
    const tracker = createImportBatchTracker();
    let displayProgress: { completed: number; total: number; currentName: string } | null = null;

    // 1. Two concurrent bulk batches where Batch 2 finishes before Batch 1
    const b1 = tracker.beginBatch(sessionA, 3, "a1.png");
    displayProgress = b1.displayProgress;
    expect(displayProgress).toEqual({ completed: 0, total: 3, currentName: "a1.png" });

    const b2 = tracker.beginBatch(sessionA, 2, "b1.png");
    displayProgress = b2.displayProgress;
    expect(displayProgress).toEqual({ completed: 0, total: 2, currentName: "b1.png" });

    const b2Done = tracker.finishBatch(b2.batchId, b2.generation);
    expect(b2Done.accepted).toBe(true);
    displayProgress = b2Done.displayProgress;
    // Batch 1 is still active, so Batch 2 finishing does not wipe progress
    expect(displayProgress).toEqual({ completed: 0, total: 3, currentName: "a1.png" });

    const b1Step = tracker.updateProgress(b1.batchId, b1.generation, sessionA, {
      completed: 2,
      total: 3,
      currentName: "a2.png",
    });
    expect(b1Step.accepted).toBe(true);
    displayProgress = b1Step.displayProgress;
    expect(displayProgress).toEqual({ completed: 2, total: 3, currentName: "a2.png" });

    const b1Done = tracker.finishBatch(b1.batchId, b1.generation);
    expect(b1Done.accepted).toBe(true);
    displayProgress = b1Done.displayProgress;
    expect(displayProgress).toBeNull();

    // 2. Vault switch mid-read clears progress immediately and blocks stale Batch A callbacks
    let currentSession: VaultSessionRef = sessionA;
    let releaseRead!: () => void;
    let markReadStarted!: () => void;
    const readStarted = new Promise<void>((resolve) => {
      markReadStarted = resolve;
    });
    const stalledFile = {
      name: "vault-a-slow.png",
      arrayBuffer: async () => {
        markReadStarted();
        await new Promise<void>((resolve) => {
          releaseRead = resolve;
        });
        return new Uint8Array([1, 2, 3, 4]).buffer;
      },
    } as unknown as File;
    const batchATrack = tracker.beginBatch(sessionA, 2, "vault-a-slow.png");
    displayProgress = batchATrack.displayProgress;

    const importedToVaultB: string[] = [];
    const importSpyA = vi.fn(async () => {
      throw new Error("Should not import after vault switch");
    });
    const batchAPromise = runSessionBoundImageImportBatch({
      bridge: {
        inspirations: { importImage: importSpyA } as unknown as BowerHostBridge["inspirations"],
      },
      files: [stalledFile, stalledFile],
      captureSource: "drop",
      boardSlugs: ["vault-a-board"],
      getCurrentSession: () => currentSession,
      onProgress: (p) => {
        const res = tracker.updateProgress(
          batchATrack.batchId,
          batchATrack.generation,
          currentSession,
          p,
        );
        if (res.accepted) {
          displayProgress = res.displayProgress;
        }
      },
      onItemImported: (item) => {
        importedToVaultB.push(item.id);
      },
    });

    await readStarted;
    // Switch vault A -> B while Batch A read is paused
    currentSession = sessionB;
    displayProgress = tracker.resetForVaultTransition();
    expect(displayProgress).toBeNull();

    // Start a fresh Batch B on Vault B
    const batchBTrack = tracker.beginBatch(sessionB, 2, "vault-b-1.png");
    displayProgress = batchBTrack.displayProgress;
    expect(displayProgress).toEqual({ completed: 0, total: 2, currentName: "vault-b-1.png" });

    // Resume Vault A's paused read and let Batch A finish/abort -> must NOT clear or alter Vault B's progress
    releaseRead();
    const batchAResult = await batchAPromise;
    expect(batchAResult.abortedBySessionChange).toBe(true);
    expect(importSpyA).not.toHaveBeenCalled();
    const lateFinish = tracker.finishBatch(batchATrack.batchId, batchATrack.generation);
    expect(lateFinish.accepted).toBe(false);
    expect(tracker.getDisplayProgress()).toEqual({
      completed: 0,
      total: 2,
      currentName: "vault-b-1.png",
    });
    expect(displayProgress).toEqual({ completed: 0, total: 2, currentName: "vault-b-1.png" });
    expect(importedToVaultB).toEqual([]);
  });

  it("resets list and motion pagination cursors on vault switch and ignores late Vault A page/import callbacks", () => {
    const sessionA: VaultSessionRef = { vaultInstanceKey: "a".repeat(64), vaultEpoch: 1 };
    const sessionB: VaultSessionRef = { vaultInstanceKey: "b".repeat(64), vaultEpoch: 2 };

    // 1. WorkspaceRefreshTracker clears readiness immediately on vault transition and rejects late Vault A commits
    const refreshTracker = createWorkspaceRefreshTracker();
    const batchA = refreshTracker.beginBatch();
    expect(refreshTracker.commitBatch(batchA, sessionA, sessionA)).toBe(true);
    expect(refreshTracker.isReadyFor(sessionA)).toBe(true);

    refreshTracker.beginTransition();
    expect(refreshTracker.isReadyFor(sessionA)).toBe(false);
    expect(refreshTracker.commitBatch(batchA, sessionA, sessionB)).toBe(false);
    expect(isSameVaultSession(sessionA, sessionB)).toBe(false);

    const batchB = refreshTracker.beginBatch();
    expect(refreshTracker.commitBatch(batchB, sessionB, sessionB)).toBe(true);
    expect(refreshTracker.isReadyFor(sessionB)).toBe(true);

    // 2. Production pagination offset helpers preserve reset (null) and track loaded vs unloaded mutations
    expect(advancePaginationOffset(null, 1)).toBeNull();
    expect(advancePaginationOffset(60, 1)).toBe(61);

    const sampleMeta: InspirationMeta = {
      id: "insp_loaded_1",
      blobSha256: "c".repeat(64),
      mimeType: "image/png",
      ext: "png",
      sizeBytes: 512,
      title: "Loaded One",
      notes: "",
      boardSlugs: [],
      tags: [],
      dimensions: [],
      captureSource: "drop",
      paletteOklch: [],
      status: "active",
      createdAt: "2026-12-15T00:00:00.000Z",
      updatedAt: "2026-12-15T00:00:00.000Z",
    };
    const loaded = [hydrateInspiration(sampleMeta)];
    expect(removeLoadedInspiration(loaded, 61, "insp_unloaded_99")).toEqual({
      removed: false,
      nextInspirations: loaded,
      nextOffset: 61,
    });
    expect(removeLoadedInspiration(loaded, 61, "insp_loaded_1")).toEqual({
      removed: true,
      nextInspirations: [],
      nextOffset: 60,
    });

    // 3. Vault event classifier drops late Vault A clip/mutation events after switching to Vault B
    const switchToB: VaultEvent = {
      type: "vault:switched",
      vaultInstanceKey: sessionB.vaultInstanceKey,
      vaultEpoch: sessionB.vaultEpoch,
      ts: "2026-12-15T00:00:00.000Z",
      vaultDir: "/vault-b",
      vaultId: "550e8400-e29b-41d4-a716-446655440001",
      demoClearGeneration: 0,
    };
    expect(classifyVaultEvent(switchToB, sessionA)).toMatchObject({
      accept: true,
      category: "vault-switched",
    });

    const lateVaultAClip: VaultEvent = {
      type: "extension:activity",
      vaultInstanceKey: sessionA.vaultInstanceKey,
      vaultEpoch: sessionA.vaultEpoch,
      ts: "2026-12-15T00:00:01.000Z",
      kind: "clip:created",
      inspirationId: "insp_late_a",
    };
    const lateVaultACreated: VaultEvent = {
      type: "inspiration:created",
      vaultInstanceKey: sessionA.vaultInstanceKey,
      vaultEpoch: sessionA.vaultEpoch,
      ts: "2026-12-15T00:00:01.000Z",
      entity: "inspiration",
      action: "created",
      id: "insp_late_a",
      inspiration: { ...sampleMeta, id: "insp_late_a" },
      counts: { inspirations: 1, boards: 0, tastes: 0, components: 0 },
      requiresFullRefresh: false,
    };
    expect(classifyVaultEvent(lateVaultAClip, sessionB)).toEqual({
      accept: false,
      reason: "stale-epoch",
    });
    expect(classifyVaultEvent(lateVaultACreated, sessionB)).toEqual({
      accept: false,
      reason: "stale-epoch",
    });

    // 4. Verify App.tsx wires resetWorkspaceForTransition and session checks across all pagination/clip paths
    const appSrc = fs.readFileSync(path.resolve(import.meta.dirname, "../App.tsx"), "utf8");
    const resetStart = appSrc.indexOf("const resetWorkspaceForTransition = useCallback");
    const resetEnd = appSrc.indexOf("const refreshWorkspaceData = useCallback");
    const resetBlock = appSrc.slice(resetStart, resetEnd);
    expect(resetBlock).toContain("refreshTrackerRef.current.beginTransition();");
    expect(resetBlock).toContain("importBatchTrackerRef.current.resetForVaultTransition();");
    expect(resetBlock).toContain("nextPageOffsetRef.current = null;");
    expect(resetBlock).toContain("hasMoreInspirationsRef.current = false;");
    expect(resetBlock).toContain("needsLoadedPageRecalibrationRef.current = false;");
    expect(resetBlock).toContain("motionCursorRef.current = createEmptyMotionCursor();");
    expect(resetBlock).toContain("motionHasMoreRef.current = false;");
    expect(resetBlock).toContain("motionLoadPromiseRef.current = null;");

    const loadMoreStart = appSrc.indexOf("const loadMoreInspirations = useCallback");
    const loadMoreEnd = appSrc.indexOf("const ensureMotionFirstPage = useCallback");
    const loadMoreBlock = appSrc.slice(loadMoreStart, loadMoreEnd);
    expect(loadMoreBlock).toContain("isSameVaultSession(sessionRef.current, requestSession)");
    expect(loadMoreBlock).toContain("galleryRevisionRef.current !== requestRevision");

    const motionStart = appSrc.indexOf("const ensureMotionFirstPage = useCallback");
    const motionEnd = appSrc.indexOf("const loadVaultSnapshot = useCallback");
    const motionBlock = appSrc.slice(motionStart, motionEnd);
    expect(motionBlock).toContain("isSameVaultSession(sessionRef.current, requestSession)");
    expect(motionBlock).toContain("cursor.sessionKey !== motionSessionKey(requestSession)");

    const extClipStart = appSrc.indexOf('classified.category === "extension-clip"');
    const extClipEnd = appSrc.indexOf('classified.category === "extension-status"');
    const extClipBlock = appSrc.slice(extClipStart, extClipEnd);
    expect(extClipBlock).toContain("const clipSession = sessionRef.current;");
    expect(extClipBlock).toContain("isSameVaultSession(sessionRef.current, clipSession)");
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

  it("builds a manual runnable draft with createOnly, UUID instanceUid, empty defaultProps, and no forbidden CSS/timers", () => {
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
    expect(draft.previewParams?.defaultProps).toEqual({});
    expect(draft.code).toContain('badge = "Reference Draft"');
    expect(draft.code).toContain('title = "Tactile Action Card"');
    expect(draft.code).not.toMatch(/transition-all|backdrop-blur|setInterval/);

    const standalone = buildManualComponentDraftInput({ nowMs: 1734220800000 });
    expect(standalone.previewParams?.defaultProps).toEqual({});
    expect(standalone.code).toContain('badge = "Manual Draft"');

    // Verify safe UUID fallback when crypto.randomUUID is unavailable
    const cryptoProto = Object.getPrototypeOf(globalThis.crypto) as {
      randomUUID?: () => string;
    };
    const origRandomUuid = cryptoProto.randomUUID;
    try {
      cryptoProto.randomUUID = undefined;
      const fallbackDraft = buildManualComponentDraftInput({ nowMs: 1734220800000 });
      expect(fallbackDraft.instanceUid).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
    } finally {
      cryptoProto.randomUUID = origRandomUuid;
    }
  });
});

describe("ToastCenter hover-pause countdown & Space shortcut interactive guard", () => {
  it("preserves remaining toast countdown across mouseenter and mouseleave without resetting to full duration", () => {
    vi.useFakeTimers();
    const dom = setupMiniDom();
    const onDismissDim = vi.fn();
    const onDismissUndo = vi.fn();
    try {
      dom.mount(
        React.createElement(ToastCenter, {
          dimensionToast: {
            id: "dim-hover-1",
            inspirationIds: ["insp_1"],
            selectedDimensions: [],
            message: "已存到收件箱",
            actionKind: "none",
            resetNonce: 0,
          },
          onToggleDimension: () => undefined,
          onDismissDimensionToast: onDismissDim,
          undoDemoToast: {
            id: "undo-hover-1",
            message: "已清空示范素材",
            vaultInstanceKey: "a".repeat(64),
            vaultEpoch: 1,
            clearGeneration: 1,
          },
          onUndoClearDemo: () => undefined,
          onDismissUndoDemoToast: onDismissUndo,
          statusToasts: [],
          onDismissStatusToast: () => undefined,
        }),
      );

      const statusCards = findMiniElements(
        dom.container,
        (el) => el.getAttribute("role") === "status",
      );
      const dimCard = statusCards.find((el) => el.textContent.includes("已存到收件箱"));
      const undoCard = statusCards.find((el) => el.textContent.includes("已清空示范素材"));
      expect(dimCard).toBeDefined();
      expect(undoCard).toBeDefined();
      if (!dimCard || !undoCard) {
        throw new Error("Expected both dimension and undo toast elements");
      }

      // Dimension toast (2500ms): run 1500ms -> hover 5000ms -> leave -> should dismiss in ~1000ms (well before 2500ms!)
      vi.advanceTimersByTime(1500);
      expect(onDismissDim).not.toHaveBeenCalled();

      React.act(() => {
        dimCard.dispatchEvent(
          createMiniDispatchEvent("mouseover", { relatedTarget: dom.doc.body }),
        );
      });
      vi.advanceTimersByTime(5000);
      expect(onDismissDim).not.toHaveBeenCalled();

      React.act(() => {
        dimCard.dispatchEvent(createMiniDispatchEvent("mouseout", { relatedTarget: dom.doc.body }));
      });
      vi.advanceTimersByTime(900);
      expect(onDismissDim).not.toHaveBeenCalled();
      vi.advanceTimersByTime(150);
      expect(onDismissDim).toHaveBeenCalledTimes(1);

      // Undo toast (5000ms): now at 1500+5000+1050? Wait: it wasn't hovered yet until 1500ms, let's verify!
      // At t=0 undo started with 5000ms. By now total non-paused elapsed on undo is 1500+5000+1050 so it already fired.
      // Let's re-mount a fresh undo toast and test undo hover-pause independently!
      onDismissUndo.mockClear();
      dom.mount(
        React.createElement(ToastCenter, {
          dimensionToast: null,
          onToggleDimension: () => undefined,
          onDismissDimensionToast: onDismissDim,
          undoDemoToast: {
            id: "undo-hover-2",
            message: "已清空示范素材二",
            vaultInstanceKey: "a".repeat(64),
            vaultEpoch: 1,
            clearGeneration: 2,
          },
          onUndoClearDemo: () => undefined,
          onDismissUndoDemoToast: onDismissUndo,
          statusToasts: [],
          onDismissStatusToast: () => undefined,
        }),
      );

      const undoCard2 = findMiniElements(
        dom.container,
        (el) => el.getAttribute("role") === "status" && el.textContent.includes("已清空示范素材二"),
      )[0];
      expect(undoCard2).toBeDefined();
      if (!undoCard2) {
        throw new Error("Expected second undo toast element");
      }

      expect(UNDO_DEMO_TOAST_MS).toBe(5000);
      expect(DIMENSION_TOAST_MS).toBe(2500);

      vi.advanceTimersByTime(3200);
      expect(onDismissUndo).not.toHaveBeenCalled();

      React.act(() => {
        undoCard2.dispatchEvent(
          createMiniDispatchEvent("mouseover", { relatedTarget: dom.doc.body }),
        );
      });
      vi.advanceTimersByTime(6000);
      expect(onDismissUndo).not.toHaveBeenCalled();

      React.act(() => {
        undoCard2.dispatchEvent(
          createMiniDispatchEvent("mouseout", { relatedTarget: dom.doc.body }),
        );
      });
      vi.advanceTimersByTime(1700);
      expect(onDismissUndo).not.toHaveBeenCalled();
      vi.advanceTimersByTime(200);
      expect(onDismissUndo).toHaveBeenCalledTimes(1);
    } finally {
      dom.restore();
      vi.useRealTimers();
    }
  });

  it("guards Space video shortcuts against defaultPrevented, repeat, and interactive focused controls", () => {
    const dom = setupMiniDom();
    try {
      const button = dom.doc.createElement("button");
      const iconInsideButton = dom.doc.createElement("span");
      button.appendChild(iconInsideButton);
      const link = dom.doc.createElement("a");
      const summary = dom.doc.createElement("summary");
      const roleButton = dom.doc.createElement("div");
      roleButton.setAttribute("role", "button");
      const textarea = dom.doc.createElement("textarea");
      const plainDiv = dom.doc.createElement("div");

      const baseEvent = {
        defaultPrevented: false,
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
      };

      expect(
        shouldIgnoreSpaceVideoShortcut(
          { ...baseEvent, defaultPrevented: true, target: plainDiv as unknown as EventTarget },
          plainDiv as unknown as Element,
        ),
      ).toBe(true);
      expect(
        shouldIgnoreSpaceVideoShortcut(
          { ...baseEvent, repeat: true, target: plainDiv as unknown as EventTarget },
          plainDiv as unknown as Element,
        ),
      ).toBe(true);
      for (const interactive of [button, iconInsideButton, link, summary, roleButton, textarea]) {
        expect(
          shouldIgnoreSpaceVideoShortcut(
            { ...baseEvent, target: interactive as unknown as EventTarget },
            plainDiv as unknown as Element,
          ),
        ).toBe(true);
        expect(
          shouldIgnoreSpaceVideoShortcut(
            { ...baseEvent, target: plainDiv as unknown as EventTarget },
            interactive as unknown as Element,
          ),
        ).toBe(true);
      }
      expect(
        shouldIgnoreSpaceVideoShortcut(
          { ...baseEvent, target: plainDiv as unknown as EventTarget },
          plainDiv as unknown as Element,
        ),
      ).toBe(false);
    } finally {
      dom.restore();
    }
  });
});
