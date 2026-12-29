import type {
  BowerHostBridge,
  CatalogItem,
  CatalogMediaResult,
  CatalogStatus,
} from "@bower/shared";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FableEffectsPage } from "@/components/fable/FableEffectsPage";
import {
  acquireOfflineMediaUrl,
  OfflineEffectsGallery,
  offlineMediaUrlCacheSizeForTest,
  resetOfflineMediaUrlCacheForTest,
} from "@/components/fable/OfflineEffectsGallery";
import { createInitialQuotaState } from "@/lib/quota-state";
import {
  createMiniDispatchEvent,
  findMiniElements,
  type MiniDomSession,
  setupMiniDom,
} from "./mini-dom-harness";

function tri(label: string) {
  return { zh: label, en: label, ja: label };
}

function makeItem(id: string, overrides: Partial<CatalogItem> = {}): CatalogItem {
  return {
    id,
    title: { zh: `特效 ${id}`, en: `Effect ${id}`, ja: `エフェクト ${id}` },
    category: "card",
    origin: "effects",
    media: { cover: `https://example.invalid/${id}/cover.webp` },
    pick: false,
    hasDemo: true,
    ...overrides,
  };
}

function makeStatus(items: CatalogItem[] = [makeItem("effect-0")]): CatalogStatus {
  return {
    snapshot: {
      version: 1,
      catalogHash: "a".repeat(64),
      total: items.length,
      categories: {
        all: tri("全部"),
        pick: tri("编辑精选"),
        card: tri("卡片"),
      },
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

function webpBytes(size = 24): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(size));
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8);
  bytes[size - 1] = 0x2a;
  return bytes;
}

function mp4Bytes(size = 32): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(size));
  bytes.set([0x66, 0x74, 0x79, 0x70], 4);
  bytes[3] = 0x18;
  bytes[size - 1] = 0x55;
  return bytes;
}

function mediaResult(slug: string, kind: "cover" | "video"): CatalogMediaResult {
  return kind === "video"
    ? { slug, kind, contentType: "video/mp4", bytes: mp4Bytes() }
    : { slug, kind, contentType: "image/webp", bytes: webpBytes() };
}

async function flushApp(rounds = 4): Promise<void> {
  for (let round = 0; round < rounds; round += 1) {
    await React.act(async () => {
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function waitForMini(predicate: () => boolean, message: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await flushApp(1);
  }
  throw new Error(message);
}

function createFakeBridge() {
  const status = makeStatus();
  const cleanup = () => undefined;
  const officialView = {
    getStatus: vi.fn(async () => ({ phase: "idle" as const })),
    load: vi.fn(async () => ({
      phase: "ready" as const,
      url: "https://bower.gyanano.com/tools?embed=1&lang=zh",
    })),
    setBounds: vi.fn(async () => undefined),
    setHostState: vi.fn(async () => undefined),
    navigateHash: vi.fn(async () => undefined),
    retry: vi.fn(async () => ({ phase: "ready" as const })),
    openExternal: vi.fn(async () => undefined),
    clearSession: vi.fn(async () => ({ phase: "idle" as const })),
    onStateChange: () => cleanup,
    onPaletteRequested: () => cleanup,
    onExternalLink: () => cleanup,
  };
  const bridge = {
    officialView,
    catalog: {
      getStatus: vi.fn(async () => status),
      refresh: vi.fn(async () => status),
      touch: vi.fn(async () => status),
      getDetail: vi.fn(async () => null),
      getMedia: vi.fn(async () => null),
      onStatusChange: () => cleanup,
    },
  } as unknown as BowerHostBridge;
  return { bridge, officialView };
}

const activeDoms: MiniDomSession[] = [];

function createDom(): MiniDomSession {
  const dom = setupMiniDom();
  activeDoms.push(dom);
  return dom;
}

afterEach(() => {
  while (activeDoms.length > 0) {
    activeDoms.pop()?.restore();
  }
  resetOfflineMediaUrlCacheForTest();
  vi.restoreAllMocks();
});

function installBridge(bridge: BowerHostBridge): void {
  (window as unknown as { bowerBridge?: BowerHostBridge }).bowerBridge = bridge;
}

describe("review fixes M4/M5/m4", () => {
  it("loads the official view when an offline-starting page receives an online event (M4)", async () => {
    const dom = createDom();
    const { bridge, officialView } = createFakeBridge();
    installBridge(bridge);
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
    expect(
      findMiniElements(
        dom.container,
        (el) => el.getAttribute("data-testid") === "official-offline-gallery",
      ),
    ).toHaveLength(1);
    expect(officialView.load).not.toHaveBeenCalled();

    await React.act(async () => {
      dom.doc.dispatchEvent(createMiniDispatchEvent("online"));
      await Promise.resolve();
    });
    await waitForMini(
      () => officialView.load.mock.calls.length === 1,
      "officialView.load was not called after online recovery",
    );
    expect(officialView.load).toHaveBeenCalledWith({ locale: "zh", slug: "" });
  });

  it("loads the official view after clicking back-to-online in offline busy state (M4)", async () => {
    const dom = createDom();
    const { bridge, officialView } = createFakeBridge();
    installBridge(bridge);
    dom.mount(
      React.createElement(FableEffectsPage, {
        quotaState: createInitialQuotaState(),
        openEffectId: "effect-0",
        onOpenEffectChange: () => undefined,
        catalogStatus: makeStatus(),
        online: false,
      }),
    );
    await flushApp();
    expect(officialView.load).not.toHaveBeenCalled();

    await React.act(async () => {
      dom.doc.dispatchEvent(createMiniDispatchEvent("online"));
      await Promise.resolve();
    });
    await flushApp();
    expect(officialView.load).not.toHaveBeenCalled();
    const banner = findMiniElements(
      dom.container,
      (el) => el.getAttribute("data-testid") === "official-reconnected-banner",
    )[0];
    expect(banner).toBeDefined();
    const backButton = banner
      ? findMiniElements(banner, (el) => el.tagName === "BUTTON")[0]
      : undefined;
    expect(backButton).toBeDefined();
    await React.act(async () => {
      backButton?.click();
      await Promise.resolve();
    });
    await waitForMini(
      () => officialView.load.mock.calls.length === 1,
      "officialView.load was not called after back-to-online",
    );
    expect(officialView.load).toHaveBeenCalledWith({ locale: "zh", slug: "effect-0" });
  });

  it("falls back to the cover with in-place retry when hasDemo video is not cached (M5)", async () => {
    const dom = createDom();
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:mock-media");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    let videoCalls = 0;
    const mediaLoader = vi.fn(async (slug: string, kind: "cover" | "video") => {
      if (kind === "video") {
        videoCalls += 1;
        if (videoCalls === 1) return null;
      }
      return mediaResult(slug, kind);
    });
    dom.mount(
      React.createElement(OfflineEffectsGallery, {
        status: makeStatus([makeItem("effect-0", { hasDemo: true })]),
        online: false,
        forcedState: "offline",
        initialSlug: "effect-0",
        onRetry: () => undefined,
        mediaLoader,
        detailLoader: async () => null,
      }),
    );
    await waitForMini(
      () => findMiniElements(dom.container, (el) => el.tagName === "IMG").length === 1,
      "cover fallback did not render when video was missing",
    );
    expect(findMiniElements(dom.container, (el) => el.tagName === "VIDEO")).toHaveLength(0);
    const coverOnly = findMiniElements(
      dom.container,
      (el) => el.getAttribute("data-testid") === "offline-cover-only",
    )[0];
    expect(coverOnly).toBeDefined();
    expect(coverOnly?.textContent).toContain("封面");
    const retry = findMiniElements(
      dom.container,
      (el) => el.getAttribute("data-testid") === "offline-retry-video",
    )[0];
    expect(retry).toBeDefined();

    await React.act(async () => {
      retry?.click();
      await Promise.resolve();
    });
    await waitForMini(
      () => findMiniElements(dom.container, (el) => el.tagName === "VIDEO").length === 1,
      "video retry did not recover",
    );
    expect(videoCalls).toBe(2);
    expect(findMiniElements(dom.container, (el) => el.tagName === "IMG")).toHaveLength(0);
  });

  it("falls back to the cover when the video element emits an error (M5)", async () => {
    const dom = createDom();
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:mock-video-error");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const mediaLoader = vi.fn(async (slug: string, kind: "cover" | "video") =>
      mediaResult(slug, kind),
    );
    dom.mount(
      React.createElement(OfflineEffectsGallery, {
        status: makeStatus([makeItem("effect-0", { hasDemo: true })]),
        online: false,
        forcedState: "offline",
        initialSlug: "effect-0",
        onRetry: () => undefined,
        mediaLoader,
        detailLoader: async () => null,
      }),
    );
    await waitForMini(
      () => findMiniElements(dom.container, (el) => el.tagName === "VIDEO").length === 1,
      "video did not render",
    );
    const video = findMiniElements(dom.container, (el) => el.tagName === "VIDEO")[0];
    await React.act(async () => {
      video?.dispatchEvent(createMiniDispatchEvent("error", { bubbles: false }));
      await Promise.resolve();
    });
    await waitForMini(
      () => findMiniElements(dom.container, (el) => el.tagName === "IMG").length === 1,
      "cover fallback did not render after video error",
    );
    expect(findMiniElements(dom.container, (el) => el.tagName === "VIDEO")).toHaveLength(0);
    expect(
      findMiniElements(
        dom.container,
        (el) => el.getAttribute("data-testid") === "offline-retry-video",
      ),
    ).toHaveLength(1);
  });

  it("ref-counts Blob URLs so mounted leases survive LRU eviction and unmount releases them (m4)", async () => {
    let created = 0;
    const createSpy = vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      created += 1;
      return `blob:mock-${created}`;
    });
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const loader = vi.fn(async (slug: string, kind: "cover" | "video") => mediaResult(slug, kind));
    const leases = [];
    for (let index = 0; index < 50; index += 1) {
      const lease = await acquireOfflineMediaUrl(loader, `effect-${index}`, "cover");
      expect(lease).not.toBeNull();
      if (lease) leases.push(lease);
    }
    expect(leases).toHaveLength(50);
    expect(createSpy).toHaveBeenCalledTimes(50);
    expect(revokeSpy).not.toHaveBeenCalled();
    // Cache is bounded at 48 while the extra mounted leases keep their URLs alive.
    const cachedCount = offlineMediaUrlCacheSizeForTest();
    expect(cachedCount).toBeLessThanOrEqual(48);

    const first = leases[0];
    if (!first) throw new Error("missing first lease");
    first.release();
    expect(revokeSpy).toHaveBeenCalledWith(first.url);
    expect(revokeSpy).toHaveBeenCalledTimes(1);
    // Releasing twice is idempotent.
    first.release();
    expect(revokeSpy).toHaveBeenCalledTimes(1);
    // Still-mounted leases are untouched by earlier eviction.
    expect(revokeSpy).not.toHaveBeenCalledWith(leases[2]?.url);

    // Re-resolving a released/evicted key creates a fresh URL (re-fetchable).
    const again = await acquireOfflineMediaUrl(loader, "effect-0", "cover");
    expect(again).not.toBeNull();
    expect(again?.url).not.toBe(first.url);

    // Releasing all remaining leases revokes every URL exactly once.
    for (const lease of leases.slice(1)) lease.release();
    again?.release();
    expect(revokeSpy).toHaveBeenCalledTimes(51);
  });

  it("revokes a media Blob URL when its component unmounts (m4)", async () => {
    let created = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      created += 1;
      return `blob:mock-${created}`;
    });
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const dom = createDom();
    dom.mount(
      React.createElement(OfflineEffectsGallery, {
        status: makeStatus([makeItem("effect-0")]),
        online: false,
        forcedState: "offline",
        onRetry: () => undefined,
        mediaLoader: async (slug, kind) => mediaResult(slug, kind),
        detailLoader: async () => null,
      }),
    );
    await waitForMini(
      () => findMiniElements(dom.container, (el) => el.tagName === "IMG").length === 1,
      "cover image did not render",
    );
    const image = findMiniElements(dom.container, (el) => el.tagName === "IMG")[0];
    const src = image?.getAttribute("src") ?? "";
    expect(src).toContain("blob:mock-");
    expect(revokeSpy).not.toHaveBeenCalled();

    dom.unmount();
    expect(revokeSpy).toHaveBeenCalledWith(src);
  });
});
