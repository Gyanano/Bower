import fs from "node:fs";
import path from "node:path";
import type { BowerHostBridge, ImportMediaInput, InspirationMeta } from "@bower/shared";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  QuickLookModal,
  resolveAnchoredQuickLookIndex,
} from "@/components/smoothui/quick-look-modal";
import { formatMediaDuration, InspirationCard } from "@/components/workbench/inspiration-card";
import {
  deriveBlobUrlFromThumbUrl,
  InspirationWorkspace,
} from "@/components/workbench/inspiration-workspace";
import {
  hydrateInspiration,
  type ImportImageBinaryMeta,
  importImageBinary,
  listInspirationsPage,
  resolveMediaKindForBlobUrl,
} from "@/lib/host-bridge-adapter";
import { findMiniElements, setupMiniDom } from "./mini-dom-harness";

const RENDERER_ROOT = path.resolve(import.meta.dirname, "..");
const DESKTOP_ROOT = path.resolve(RENDERER_ROOT, "../..");

const VIDEO_SHA = "1".repeat(64);
const GIF_SHA = "2".repeat(64);

function makeMeta(overrides: Partial<InspirationMeta>): InspirationMeta {
  return {
    id: "insp_media_1",
    blobSha256: VIDEO_SHA,
    mimeType: "video/mp4",
    ext: "mp4",
    sizeBytes: 2048,
    width: 1920,
    height: 1080,
    mediaKind: "video",
    durationMs: 5000,
    posterSha256: "3".repeat(64),
    hasAudio: true,
    title: "Clip One",
    notes: "",
    captureSource: "drop",
    boardSlugs: [],
    tags: [],
    paletteOklch: ["oklch(0.55 0.16 240)"],
    status: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const GIF_META = makeMeta({
  id: "insp_media_gif",
  blobSha256: GIF_SHA,
  mimeType: "image/gif",
  ext: "gif",
  mediaKind: "gif",
  durationMs: 1200,
  frameCount: 24,
  title: "Loop GIF",
});

describe("renderer media cards, hover and QuickLook", () => {
  it("keeps cards poster-only with play/GIF badges and no video element", () => {
    const videoItem = hydrateInspiration(makeMeta({}));
    const cardHtml = renderToStaticMarkup(
      React.createElement(InspirationCard, {
        item: videoItem,
        thumbUrl: `bower-media://thumb/${VIDEO_SHA}/240?v=1-abcdef123456`,
        fallbackThumbUrl: `bower-media://thumb/${VIDEO_SHA}/480?v=1-abcdef123456`,
        isSelected: false,
        onOpenInspector: () => undefined,
        onOpenQuickLook: () => undefined,
        onQuickSetAccent: () => undefined,
      }),
    );
    expect(cardHtml).not.toContain("<video");
    expect(cardHtml).toContain(`bower-media://thumb/${VIDEO_SHA}/240`);
    expect(cardHtml).toContain("0:05");

    const gifItem = hydrateInspiration(GIF_META);
    const gifCardHtml = renderToStaticMarkup(
      React.createElement(InspirationCard, {
        item: gifItem,
        thumbUrl: `bower-media://thumb/${GIF_SHA}/240`,
        fallbackThumbUrl: `bower-media://thumb/${GIF_SHA}/480`,
        isSelected: false,
        onOpenInspector: () => undefined,
        onOpenQuickLook: () => undefined,
        onQuickSetAccent: () => undefined,
      }),
    );
    expect(gifCardHtml).not.toContain("<video");
    expect(gifCardHtml).toContain("GIF");
    expect(gifCardHtml).toContain("0:01");
    expect(formatMediaDuration(5000)).toBe("0:05");
    expect(formatMediaDuration(undefined)).toBe("");
  });

  it("keeps virtual-level workspace markup free of video elements and accepts video files", () => {
    const videoItem = hydrateInspiration(makeMeta({ id: "insp_media_ws" }));
    const html = renderToStaticMarkup(
      React.createElement(InspirationWorkspace, {
        scope: { kind: "all" },
        boards: [],
        items: [videoItem],
        loading: false,
        searchQuery: "",
        dimensionFilter: null,
        activeColorFilter: null,
        onClearAllFilters: () => undefined,
        getThumb240Url: (sha) => `bower-media://thumb/${sha}/240?v=1-abcdef123456`,
        getThumb480Url: (sha) => `bower-media://thumb/${sha}/480?v=1-abcdef123456`,
        onOpenQuickLook: () => undefined,
        onOpenInspector: () => undefined,
        onQuickSetAccent: () => undefined,
        onImportFiles: () => undefined,
        onClearDemoBoard: () => undefined,
        onRestoreDemoBoard: () => undefined,
        hasDemoBoard: false,
        hasAnyPersonalItems: true,
      }),
    );
    expect(html).not.toContain("<video");
    expect(html).toContain("video/mp4,video/webm");
    expect(html).toContain(`bower-media://thumb/${VIDEO_SHA}/240`);
    expect(
      deriveBlobUrlFromThumbUrl(`bower-media://thumb/${VIDEO_SHA}/240?v=1-abcdef123456`, VIDEO_SHA),
    ).toBe(`bower-media://blob/${VIDEO_SHA}?v=1-abcdef123456`);
  });

  it("renders a single video element in QuickLook and keeps GIF QuickLook on the original animation", () => {
    const videoBlobUrl = `bower-media://blob/${VIDEO_SHA}?v=1-abcdef123456`;
    const videoPosterUrl = `bower-media://thumb/${VIDEO_SHA}/960?v=1-abcdef123456`;
    const videoHtml = renderToStaticMarkup(
      React.createElement(QuickLookModal, {
        open: true,
        currentIndex: 0,
        onClose: () => undefined,
        onIndexChange: () => undefined,
        items: [
          {
            id: "insp_video_ql",
            title: "Video QuickLook",
            imageUrl: videoBlobUrl,
            previewUrl: videoPosterUrl,
            mediaKind: "video",
            durationMs: 5000,
          },
        ],
      }),
    );
    expect(videoHtml).toContain("<video");
    expect(videoHtml).toContain("controls");
    expect(videoHtml).toContain(`poster="${videoPosterUrl}"`);
    expect(videoHtml).toContain(`src="${videoBlobUrl}"`);
    expect(videoHtml).toContain('preload="metadata"');
    expect(videoHtml.toLowerCase()).toContain("playsinline");
    expect((videoHtml.match(/<video/g) ?? []).length).toBe(1);

    const gifBlobUrl = `bower-media://blob/${GIF_SHA}?v=1-abcdef123456`;
    const gifPosterUrl = `bower-media://thumb/${GIF_SHA}/960?v=1-abcdef123456`;
    const gifHtml = renderToStaticMarkup(
      React.createElement(QuickLookModal, {
        open: true,
        currentIndex: 0,
        onClose: () => undefined,
        onIndexChange: () => undefined,
        items: [
          {
            id: "insp_gif_ql",
            title: "GIF QuickLook",
            imageUrl: gifBlobUrl,
            previewUrl: gifPosterUrl,
            mediaKind: "gif",
          },
        ],
      }),
    );
    expect(gifHtml).not.toContain("<video");
    expect(gifHtml).toContain(gifBlobUrl);
    expect(gifHtml).not.toContain(gifPosterUrl);
  });

  it("infers video media kind for QuickLook items hydrated through the adapter without explicit props", () => {
    const videoItem = hydrateInspiration(makeMeta({ id: "insp_registry" }));
    expect(
      resolveMediaKindForBlobUrl(`bower-media://blob/${videoItem.blobSha256}?v=1-abcdef123456`),
    ).toBe("video");
    const html = renderToStaticMarkup(
      React.createElement(QuickLookModal, {
        open: true,
        currentIndex: 0,
        onClose: () => undefined,
        onIndexChange: () => undefined,
        items: [
          {
            id: videoItem.id,
            title: videoItem.title,
            imageUrl: `bower-media://blob/${videoItem.blobSha256}?v=1-abcdef123456`,
            previewUrl: `bower-media://thumb/${videoItem.blobSha256}/960?v=1-abcdef123456`,
          },
        ],
      }),
    );
    expect(html).toContain("<video");
  });

  it("restores video.src under React.StrictMode double-mount and releases src when closed", () => {
    const dom = setupMiniDom();
    try {
      const videoBlobUrl = `bower-media://blob/${VIDEO_SHA}?v=1-abcdef123456`;
      const videoPosterUrl = `bower-media://thumb/${VIDEO_SHA}/960?v=1-abcdef123456`;
      const item = {
        id: "insp_video_strict",
        title: "Strict Video",
        imageUrl: videoBlobUrl,
        previewUrl: videoPosterUrl,
        mediaKind: "video" as const,
        durationMs: 5000,
      };
      const renderModal = (open: boolean) => {
        dom.mount(
          React.createElement(
            React.StrictMode,
            null,
            React.createElement(QuickLookModal, {
              open,
              currentIndex: 0,
              onClose: () => undefined,
              onIndexChange: () => undefined,
              items: [item],
            }),
          ),
        );
      };

      renderModal(true);
      const videos = findMiniElements(dom.container, (el) => el.tagName === "VIDEO");
      expect(videos).toHaveLength(1);
      const video = videos[0];
      expect(video?.getAttribute("src")).toBe(videoBlobUrl);
      expect(video?.src).toBe(videoBlobUrl);
      expect(video?.srcHistory).toEqual([videoBlobUrl, videoBlobUrl]);

      renderModal(false);
      expect(video?.getAttribute("src")).toBeNull();
      expect(video?.src).toBe("");

      dom.unmount();
      expect(findMiniElements(dom.container, (el) => el.tagName === "VIDEO")).toHaveLength(0);
    } finally {
      dom.restore();
    }
  });
});

describe("renderer video file import routing and media filters", () => {
  it("routes video files through getPathForFile into importMedia with strict path payload", async () => {
    const videoMeta = makeMeta({ id: "insp_video_route" });
    const importMedia = vi.fn(async (_input: ImportMediaInput) => ({
      inspiration: videoMeta,
      deduplicated: false,
      thumbGenerated: true,
    }));
    const importImage = vi.fn(async () => {
      throw new Error("image import should not be called for video files");
    });
    const getPathForFile = vi.fn(() => "/Users/lucky/clips/demo.mp4");
    const bridge = {
      getPathForFile,
      inspirations: { importMedia, importImage },
    } as unknown as Pick<BowerHostBridge, "inspirations">;
    const file = new File([new Uint8Array([0, 0, 0, 20])], "demo.mp4", { type: "video/mp4" });
    const meta: ImportImageBinaryMeta = {
      fileName: "demo.mp4",
      title: "Demo",
      captureSource: "drop",
      boardSlugs: ["board-a"],
      paletteOklch: ["oklch(0.5 0.1 240)"],
    };
    const result = await importImageBinary(bridge, file, meta, {
      isSessionActive: () => true,
    });
    expect(result.inspiration.id).toBe("insp_video_route");
    expect(importImage).not.toHaveBeenCalled();
    expect(getPathForFile).toHaveBeenCalledTimes(1);
    expect(importMedia).toHaveBeenCalledTimes(1);
    const payload = importMedia.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(payload).toMatchObject({
      filePath: "/Users/lucky/clips/demo.mp4",
      fileName: "demo.mp4",
      title: "Demo",
      captureSource: "drop",
      boardSlugs: ["board-a"],
    });
    expect(payload.paletteOklch).toBeUndefined();

    const noPathBridge = {
      inspirations: { importMedia, importImage },
    } as unknown as Pick<BowerHostBridge, "inspirations">;
    await expect(importImageBinary(noPathBridge, file, meta)).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
  });

  it("passes mediaKind filters to listPage and preserves memo references for media payloads", async () => {
    const listPage = vi.fn(async () => ({
      items: [makeMeta({ id: "insp_page_video" })],
      total: 1,
      hasMore: false,
      nextOffset: null,
    }));
    const result = await listInspirationsPage(
      {
        inspirations: { list: vi.fn(), listPage } as unknown as BowerHostBridge["inspirations"],
      },
      { mediaKind: "video", limit: 20, offset: 0 },
    );
    expect(listPage).toHaveBeenCalledWith(
      expect.objectContaining({ mediaKind: "video", limit: 20, compact: true }),
    );
    expect(result.items[0]?.id).toBe("insp_page_video");

    const original = makeMeta({ id: "insp_memo" });
    const first = hydrateInspiration(original);
    const same = hydrateInspiration({ ...original }, first);
    expect(same).toBe(first);
    const changed = hydrateInspiration({ ...original, durationMs: 6100 }, first);
    expect(changed).not.toBe(first);
    expect(changed.durationMs).toBe(6100);
  });
});

describe("media CSP and preload wiring", () => {
  it("synchronizes media-src across renderer index.html, main CSP and vite dev CSP replacement", () => {
    const indexHtml = fs.readFileSync(path.join(RENDERER_ROOT, "index.html"), "utf8");
    const mainIndexSrc = fs.readFileSync(path.join(DESKTOP_ROOT, "src/main/index.ts"), "utf8");
    const viteConfigSrc = fs.readFileSync(path.join(DESKTOP_ROOT, "vite.config.ts"), "utf8");
    const preloadSrc = fs.readFileSync(path.join(DESKTOP_ROOT, "src/preload/index.ts"), "utf8");

    expect(indexHtml).toContain("media-src 'self' bower-media: blob:;");
    expect(indexHtml).not.toContain("frame-ancestors");
    expect(mainIndexSrc).toContain("media-src 'self'");
    expect(mainIndexSrc).toContain("BOWER_MEDIA_SCHEME}: blob:");

    const synchronizedCsp =
      "script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' bower-media: data: blob:; media-src 'self' bower-media: blob:; font-src 'self' data:; connect-src 'self' https://*.supabase.co wss://*.supabase.co;";
    expect(indexHtml).toContain(synchronizedCsp);
    expect(viteConfigSrc).toContain("connect-src 'self' https://*.supabase.co wss://*.supabase.co");
    expect(viteConfigSrc).toContain("http://127.0.0.1:5173 ws://127.0.0.1:5173");

    expect(preloadSrc).toContain("webUtils.getPathForFile");
    expect(preloadSrc).toContain("IPC_CHANNELS.inspirations.importMedia");
    expect(fs.existsSync(path.join(DESKTOP_ROOT, "resources/video-probe.html"))).toBe(true);
  });

  it("keeps video elements out of cards and at most one single-instance player in workspace/QuickLook", () => {
    const cardSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/workbench/inspiration-card.tsx"),
      "utf8",
    );
    const workspaceSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/workbench/inspiration-workspace.tsx"),
      "utf8",
    );
    const quickLookSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/smoothui/quick-look-modal.tsx"),
      "utf8",
    );
    expect(cardSrc).not.toContain("<video");
    expect((workspaceSrc.match(/<video/g) ?? []).length).toBe(1);
    expect((quickLookSrc.match(/<video/g) ?? []).length).toBe(1);
    expect(workspaceSrc).toContain("video/mp4,video/webm");
    expect(workspaceSrc).not.toContain("setInterval");
    expect(workspaceSrc).not.toContain("backdrop-filter");
    expect(workspaceSrc).not.toContain("transition-all");
  });

  it("[N2] anchors QuickLook by inspirationId across head-prepends without resetting zoom, tallMode, or scrollTop, and resets on real item switch", () => {
    expect(
      resolveAnchoredQuickLookIndex(
        [{ id: "new-1" }, { id: "new-2" }, { id: "tall-b" }, { id: "tall-c" }],
        "tall-b",
        0,
      ),
    ).toBe(2);

    const dom = setupMiniDom();
    try {
      const makeTall = (id: string, title: string) => ({
        id,
        title,
        imageUrl: `bower-media://blob/${"4".repeat(64)}?v=1-abcdef123456`,
        previewUrl: `bower-media://thumb/${"4".repeat(64)}/960?v=1-abcdef123456`,
        width: 1440,
        height: 5930,
      });
      const baseItems = [makeTall("tall-b", "Tall B"), makeTall("tall-c", "Tall C")];
      let activeId = "tall-b";
      let fallbackIdx = 0;

      const mountWith = (items: typeof baseItems, id: string, idx: number) => {
        dom.mount(
          React.createElement(QuickLookModal, {
            open: true,
            items,
            activeItemId: id,
            currentIndex: idx,
            onClose: () => undefined,
            onActiveItemIdChange: (nextId) => {
              activeId = nextId;
            },
            onIndexChange: (nextIdx) => {
              fallbackIdx = nextIdx;
            },
          }),
        );
      };

      mountWith(baseItems, activeId, fallbackIdx);

      // Switch tallMode to 100% 原像素 first (which resets zoom to 1), then zoom in (+0.35 -> 135%)
      const zoomInBtn = findMiniElements(
        dom.container,
        (el) => el.tagName === "BUTTON" && el.getAttribute("aria-label") === "放大",
      )[0];
      const actualBtn = findMiniElements(
        dom.container,
        (el) => el.tagName === "BUTTON" && el.textContent === "100% 原像素",
      )[0];
      expect(zoomInBtn).toBeDefined();
      expect(actualBtn).toBeDefined();
      React.act(() => {
        actualBtn?.dispatchEvent({
          type: "click",
          bubbles: true,
          cancelable: true,
          preventDefault() {},
          stopPropagation() {},
        });
      });
      React.act(() => {
        zoomInBtn?.dispatchEvent({
          type: "click",
          bubbles: true,
          cancelable: true,
          preventDefault() {},
          stopPropagation() {},
        });
      });

      const tallScrollDiv = findMiniElements(
        dom.container,
        (el) => el.tagName === "DIV" && el.className.includes("overflow-y-auto"),
      )[0];
      expect(tallScrollDiv).toBeDefined();
      if (tallScrollDiv) {
        tallScrollDiv.scrollTop = 420;
      }
      expect(dom.container.textContent).toContain("135%");
      expect(actualBtn?.getAttribute("aria-pressed")).toBe("true");

      // Bulk import prepends 3 items at the head -> index shifts 0 -> 3 while activeItemId stays "tall-b"
      const prependedItems = [
        makeTall("new-1", "New 1"),
        makeTall("new-2", "New 2"),
        makeTall("new-3", "New 3"),
        ...baseItems,
      ];
      mountWith(prependedItems, "tall-b", 3);

      expect(dom.container.textContent).toContain("Tall B");
      expect(dom.container.textContent).toContain("4 / 5");
      expect(dom.container.textContent).toContain("135%");
      const actualBtnAfter = findMiniElements(
        dom.container,
        (el) => el.tagName === "BUTTON" && el.textContent === "100% 原像素",
      )[0];
      expect(actualBtnAfter?.getAttribute("aria-pressed")).toBe("true");
      expect(tallScrollDiv?.scrollTop).toBe(420);

      // Switching to a genuinely different item ("tall-c") resets zoom, tallMode, and scrollTop
      mountWith(prependedItems, "tall-c", 4);
      expect(dom.container.textContent).toContain("Tall C");
      expect(dom.container.textContent).toContain("5 / 5");
      expect(dom.container.textContent).toContain("100%");
      const fitWidthBtn = findMiniElements(
        dom.container,
        (el) => el.tagName === "BUTTON" && el.textContent === "适宽阅读",
      )[0];
      expect(fitWidthBtn?.getAttribute("aria-pressed")).toBe("true");
      expect(tallScrollDiv?.scrollTop).toBe(0);
    } finally {
      dom.restore();
    }
  });
});
