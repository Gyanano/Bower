import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { CatalogStatus } from "@bower/shared";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FableEffectsPage } from "@/components/fable/FableEffectsPage";
import {
  computeOfflineGalleryBusy,
  OfflineEffectsGallery,
} from "@/components/fable/OfflineEffectsGallery";
import {
  catalogSnapshotsEquivalent,
  cssRectToDipBounds,
  mergeCatalogStatus,
} from "@/lib/fable-effects-helpers";
import { OverlayStack, overlayStack } from "@/lib/overlay-stack";
import { createInitialQuotaState } from "@/lib/quota-state";
import {
  createMiniDispatchEvent,
  findMiniElements,
  type MiniElement,
  setupMiniDom,
} from "./mini-dom-harness";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");

function tri(label: string) {
  return { zh: label, en: label, ja: label };
}

function makeStatus(): CatalogStatus {
  const items = [
    {
      id: "alpha",
      title: tri("Alpha"),
      category: "card",
      origin: "effects" as const,
      media: { cover: "https://example.invalid/alpha/cover.webp" },
      pick: false,
      hasDemo: true,
    },
  ];
  return {
    snapshot: {
      version: 1,
      catalogHash: "a".repeat(64),
      total: 1,
      categories: { all: tri("全部"), pick: tri("精选"), card: tri("卡片") },
      styles: [],
      items,
      fetchedAt: "2026-12-29T00:00:00.000Z",
    },
    lastCheckedAt: 1000,
    lastError: null,
    refreshing: false,
    revision: 1,
  };
}

function createFakeBridge() {
  const status = makeStatus();
  const cleanup = () => undefined;
  const officialView = {
    getStatus: vi.fn(async () => ({
      phase: "ready" as const,
      url: "https://bower.gyanano.com/tools?embed=1&lang=zh",
      navSeq: 5,
    })),
    load: vi.fn(async () => ({
      phase: "ready" as const,
      url: "https://bower.gyanano.com/tools?embed=1&lang=zh",
      navSeq: 5,
    })),
    setBounds: vi.fn(async () => undefined),
    setHostState: vi.fn(async () => undefined),
    navigateHash: vi.fn(async () => undefined),
    retry: vi.fn(async () => ({ phase: "ready" as const, navSeq: 6 })),
    focus: vi.fn(async () => undefined),
    openExternal: vi.fn(async () => undefined),
    clearSession: vi.fn(async () => ({ phase: "idle" as const })),
    onStateChange: () => cleanup,
    onPaletteRequested: () => cleanup,
    onExternalLink: () => cleanup,
  };
  const bridge = {
    app: {
      getZoomFactor: vi.fn(async () => 1),
      getInfo: vi.fn(async () => ({})),
      openExternal: vi.fn(async () => undefined),
      onDeepLink: () => cleanup,
      signalDeepLinkReady: vi.fn(async () => undefined),
      getTheme: vi.fn(async () => ({})),
      setTheme: vi.fn(async () => ({})),
      getPerfDiagnostics: vi.fn(async () => ({})),
    },
    officialView,
    catalog: {
      getStatus: vi.fn(async () => status),
      refresh: vi.fn(async () => status),
      touch: vi.fn(async () => status),
      getDetail: vi.fn(async () => null),
      getMedia: vi.fn(async () => null),
      onStatusChange: () => cleanup,
    },
  };
  return { bridge, officialView, status };
}

async function flushApp(rounds = 4): Promise<void> {
  for (let round = 0; round < rounds; round += 1) {
    await React.act(async () => {
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

afterEach(() => {
  overlayStack.clear();
  overlayStack.setOfficialFocusContextProvider(null);
  vi.restoreAllMocks();
});

describe("P1-4 overlay focus restoration and offline search busy state", () => {
  it("restores focus to the outer trigger element when a nested overlay closes", async () => {
    const dom = setupMiniDom();
    try {
      const quickConfigButton = dom.doc.createElement("button");
      quickConfigButton.textContent = "quick";
      const focusButton = (element: MiniElement) => {
        (element as unknown as { focus: () => void }).focus = () => {
          dom.doc.activeElement = element;
        };
      };
      focusButton(quickConfigButton);
      dom.doc.activeElement = dom.doc.body;
      const stack = new OverlayStack({ isDocumentFocused: () => true });
      stack.push({ id: "settings", onEscape: () => undefined });
      dom.doc.activeElement = quickConfigButton;
      stack.push({ id: "quick-config", onEscape: () => undefined });
      expect(stack.getCount()).toBe(2);
      stack.handleEscapeForTest();
      stack.remove("quick-config");
      await Promise.resolve();
      expect(stack.getCount()).toBe(1);
      expect(dom.doc.activeElement).toBe(quickConfigButton);
      expect(dom.doc.activeElement).not.toBe(dom.doc.body);
    } finally {
      dom.restore();
    }
  });

  it("restores official view focus only on the last Esc layer for the same route and navSeq", async () => {
    const dom = setupMiniDom();
    try {
      (dom.doc as unknown as { hasFocus: () => boolean }).hasFocus = () => false;
      const stack = new OverlayStack();
      const focusOfficialView = vi.fn();
      let context = {
        routeKey: "https://bower.gyanano.com/tools?embed=1&lang=zh",
        navSeq: 7,
        focusOfficialView,
      };
      stack.setOfficialFocusContextProvider(() => context);
      stack.push({ id: "palette", onEscape: () => undefined });
      context = { ...context, navSeq: 8 };
      stack.handleEscapeForTest();
      stack.remove("palette");
      expect(focusOfficialView).not.toHaveBeenCalled();

      (dom.doc as unknown as { hasFocus: () => boolean }).hasFocus = () => false;
      stack.push({ id: "palette-2", onEscape: () => undefined });
      stack.handleEscapeForTest();
      stack.remove("palette-2");
      expect(focusOfficialView).toHaveBeenCalledTimes(1);
    } finally {
      dom.restore();
    }
  });

  it("registers official focus context from FableEffectsPage and restores via officialView.focus on Esc", async () => {
    const dom = setupMiniDom();
    try {
      const { bridge, officialView } = createFakeBridge();
      (window as unknown as { bowerBridge?: unknown }).bowerBridge = bridge;
      dom.mount(
        React.createElement(FableEffectsPage, {
          quotaState: createInitialQuotaState(),
          openEffectId: null,
          onOpenEffectChange: () => undefined,
          catalogStatus: makeStatus(),
        }),
      );
      await flushApp();
      (dom.doc as unknown as { hasFocus: () => boolean }).hasFocus = () => false;
      await React.act(async () => {
        overlayStack.push({ id: "official-palette", onEscape: () => undefined });
        await Promise.resolve();
      });
      await flushApp();
      expect(overlayStack.getCount()).toBe(1);
      overlayStack.handleEscapeForTest();
      overlayStack.remove("official-palette");
      await flushApp();
      expect(officialView.focus).toHaveBeenCalledTimes(1);
    } finally {
      dom.restore();
    }
  });

  it("does not restore official focus for host-originated or non-Esc-closed layers", async () => {
    const dom = setupMiniDom();
    try {
      const stack = new OverlayStack({ isDocumentFocused: () => true });
      const focusOfficialView = vi.fn();
      stack.setOfficialFocusContextProvider(() => ({
        routeKey: "/tools",
        navSeq: 1,
        focusOfficialView,
      }));
      stack.push({ id: "host-layer", onEscape: () => undefined });
      stack.handleEscapeForTest();
      stack.remove("host-layer");
      expect(focusOfficialView).not.toHaveBeenCalled();
    } finally {
      dom.restore();
    }
  });

  it("keeps the offline search input mounted and busy when reconnect arrives while focused or composing", async () => {
    const dom = setupMiniDom();
    try {
      const { bridge, officialView } = createFakeBridge();
      (window as unknown as { bowerBridge?: unknown }).bowerBridge = bridge;
      dom.mount(
        React.createElement(FableEffectsPage, {
          quotaState: createInitialQuotaState(),
          openEffectId: null,
          onOpenEffectChange: () => undefined,
          catalogStatus: makeStatus(),
          online: false,
        }),
      );
      await flushApp();
      const searchInput = findMiniElements(
        dom.container,
        (el) => el.getAttribute("aria-label") === "搜索离线特效",
      )[0];
      expect(searchInput).toBeDefined();
      await React.act(async () => {
        searchInput?.dispatchEvent(createMiniDispatchEvent("focusin"));
        await Promise.resolve();
      });
      await flushApp();
      await React.act(async () => {
        dom.doc.dispatchEvent(createMiniDispatchEvent("online"));
        await Promise.resolve();
      });
      await flushApp();
      expect(
        findMiniElements(
          dom.container,
          (el) => el.getAttribute("data-testid") === "official-offline-gallery",
        ),
      ).toHaveLength(1);
      expect(
        findMiniElements(dom.container, (el) => el.getAttribute("aria-label") === "搜索离线特效"),
      ).toHaveLength(1);
      expect(
        findMiniElements(
          dom.container,
          (el) => el.getAttribute("data-testid") === "official-reconnected-banner",
        ),
      ).toHaveLength(1);
      expect(officialView.load).not.toHaveBeenCalled();
    } finally {
      dom.restore();
    }
  });

  it("tracks search focus and IME composition in gallery busy state", async () => {
    const dom = setupMiniDom();
    try {
      const onBusyChange = vi.fn();
      dom.mount(
        React.createElement(OfflineEffectsGallery, {
          status: makeStatus(),
          online: false,
          forcedState: "offline",
          onRetry: () => undefined,
          onBusyChange,
          mediaLoader: async () => null,
          detailLoader: async () => null,
        }),
      );
      await flushApp();
      const input = findMiniElements(
        dom.container,
        (el) => el.getAttribute("aria-label") === "搜索离线特效",
      )[0];
      expect(input).toBeDefined();
      await React.act(async () => {
        input?.dispatchEvent(createMiniDispatchEvent("focusin"));
        await Promise.resolve();
      });
      await flushApp();
      expect(onBusyChange).toHaveBeenLastCalledWith(true);
      expect(
        computeOfflineGalleryBusy({
          category: "all",
          style: "",
          query: "",
          openSlug: null,
          searchFocused: false,
          searchComposing: true,
        }),
      ).toBe(true);
      await React.act(async () => {
        input?.dispatchEvent(createMiniDispatchEvent("focusout"));
        await Promise.resolve();
      });
      await flushApp();
      expect(onBusyChange).toHaveBeenLastCalledWith(false);
      expect(
        computeOfflineGalleryBusy({
          category: "all",
          style: "",
          query: "",
          openSlug: null,
          searchFocused: false,
          searchComposing: false,
        }),
      ).toBe(false);
    } finally {
      dom.restore();
    }
  });
});

describe("round-four polish regressions", () => {
  it("preserves snapshot references for semantically identical catalog status updates", () => {
    const first = makeStatus();
    const second = { ...first, snapshot: first.snapshot ? { ...first.snapshot } : null };
    expect(catalogSnapshotsEquivalent(first.snapshot, second.snapshot)).toBe(true);
    const merged = mergeCatalogStatus(first, second);
    expect(merged.snapshot).toBe(first.snapshot);
    expect(merged).toBe(first);

    const changed = {
      ...second,
      revision: 2,
      snapshot: second.snapshot ? { ...second.snapshot, total: 2 } : null,
    };
    const mergedChanged = mergeCatalogStatus(first, changed);
    expect(mergedChanged.snapshot).toBe(changed.snapshot);
    expect(mergedChanged.revision).toBe(2);
  });

  it("converts CSS rectangles to DIP bounds at 125% and 80% host zoom", () => {
    expect(cssRectToDipBounds({ left: 10, top: 20, width: 400, height: 200 }, 1.25)).toEqual({
      x: 13,
      y: 25,
      width: 500,
      height: 250,
    });
    expect(cssRectToDipBounds({ left: 10, top: 20, width: 400, height: 200 }, 0.8)).toEqual({
      x: 8,
      y: 16,
      width: 320,
      height: 160,
    });
    expect(cssRectToDipBounds({ left: 0, top: 0, width: 100, height: 100 }, 0)).toEqual({
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    });
  });

  it("shows an em dash for unknown cold-start catalog counts and real totals once loaded", () => {
    const quota = createInitialQuotaState();
    const unknown = renderToStaticMarkup(
      React.createElement(FableEffectsPage, {
        quotaState: quota,
        openEffectId: null,
        onOpenEffectChange: () => undefined,
      }),
    );
    expect(unknown).toContain('<span class="row__count">—</span>');
    const loaded = renderToStaticMarkup(
      React.createElement(FableEffectsPage, {
        quotaState: quota,
        openEffectId: null,
        onOpenEffectChange: () => undefined,
        catalogStatus: makeStatus(),
      }),
    );
    expect(loaded).toContain('<span class="row__count">1</span>');
  });

  it("keeps the 960px narrow-titlebar media rule that shrinks the host search", () => {
    const css = readFileSync(
      path.join(REPO_ROOT, "apps", "desktop", "src", "renderer", "styles", "fable", "shell.css"),
      "utf8",
    );
    expect(css).toContain("@media (max-width: 1080px)");
    expect(css).toContain("minmax(150px, 240px)");
  });
});
