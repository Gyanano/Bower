import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { BowerHostBridge, CatalogItem, CatalogStatus } from "@bower/shared";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FableEffectsPage } from "@/components/fable/FableEffectsPage";
import { createInitialQuotaState } from "@/lib/quota-state";
import { CatalogService } from "../../main/catalog-service";
import {
  createMiniDispatchEvent,
  findMiniElements,
  type MiniDomSession,
  setupMiniDom,
} from "./mini-dom-harness";

const MEDIA_HOST = "https://bdadzkihfhhcbtfdibkw.supabase.co/storage/v1/object/public/effect-media";

function tri(label: string) {
  return { zh: label, en: label, ja: label };
}

function makeItem(id: string): CatalogItem {
  return {
    id,
    title: tri(id),
    category: "card",
    origin: "effects",
    aspect: 1.4,
    media: {
      cover: `${MEDIA_HOST}/${id}/cover.webp?v=1`,
      mp4: `${MEDIA_HOST}/${id}/preview.mp4?v=1`,
    },
    pick: false,
    hasDemo: true,
  };
}

function webpBytes(size = 24): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(size));
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8);
  bytes[size - 1] = 0x2a;
  return bytes;
}

function catalogPage(items: CatalogItem[]): Response {
  return new Response(
    JSON.stringify({
      items,
      nextCursor: null,
      total: items.length,
      limit: 100,
      categories: { all: tri("全部"), pick: tri("精选"), card: tri("卡片") },
      styles: [],
      catalogHash: "a".repeat(64),
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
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

const tempDirs: string[] = [];
const activeDoms: MiniDomSession[] = [];

afterEach(async () => {
  while (activeDoms.length > 0) {
    activeDoms.pop()?.restore();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  vi.restoreAllMocks();
});

async function runOfflineMissingVideoCase(rejectDelayMs: number): Promise<void> {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-offline-gallery-"));
  tempDirs.push(root);
  let offline = false;
  let detailRequests = 0;
  let videoRequests = 0;
  let coverRequests = 0;
  const items = [makeItem("alpha"), makeItem("beta")];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/effects?")) {
      return catalogPage(items);
    }
    if (url.includes("/api/effects/alpha")) {
      detailRequests += 1;
      if (rejectDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, rejectDelayMs));
      }
      if (offline) throw new Error("offline detail");
      return new Response("", { status: 503 });
    }
    if (url.includes("alpha/preview.mp4")) {
      videoRequests += 1;
      if (rejectDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, rejectDelayMs));
      }
      if (offline) throw new Error("offline video");
      return new Response("", { status: 503 });
    }
    if (url.includes("alpha/cover.webp")) {
      coverRequests += 1;
      return new Response(webpBytes(24), {
        status: 200,
        headers: { "content-type": "image/webp" },
      });
    }
    return new Response("", { status: 404 });
  }) as typeof fetch;

  let statusListener: ((status: CatalogStatus) => void) | null = null;
  let statusNotifications = 0;
  const service = new CatalogService({
    cacheRoot: root,
    fetchImpl,
    now: () => 1000,
    onStatusChange: (status) => {
      statusNotifications += 1;
      statusListener?.(status);
    },
  });
  await service.refresh();
  // Warm only the cover cache; detail and video remain uncached and offline.
  const warmedCover = await service.getMedia("alpha", "cover");
  expect(warmedCover?.bytes.byteLength).toBe(24);
  expect(coverRequests).toBe(1);
  offline = true;
  detailRequests = 0;
  videoRequests = 0;
  statusNotifications = 0;

  const cleanup = () => undefined;
  const bridge = {
    app: {
      getZoomFactor: async () => 1,
    },
    officialView: {
      getStatus: async () => ({ phase: "idle" }),
      load: async () => ({ phase: "ready" }),
      setBounds: async () => undefined,
      setHostState: async () => undefined,
      navigateHash: async () => undefined,
      retry: async () => ({ phase: "ready" }),
      focus: async () => undefined,
      openExternal: async () => undefined,
      clearSession: async () => ({ phase: "idle" }),
      onStateChange: () => cleanup,
      onPaletteRequested: () => cleanup,
      onExternalLink: () => cleanup,
    },
    catalog: {
      getStatus: async () => service.getStatus(),
      refresh: async () => service.refresh(),
      touch: async () => service.getStatus(),
      getDetail: async ({ slug }: { slug: string }) => service.getDetail(slug),
      getMedia: async ({ slug, kind }: { slug: string; kind: "cover" | "video" }) =>
        service.getMedia(slug, kind),
      onStatusChange: (listener: (status: CatalogStatus) => void) => {
        statusListener = listener;
        return () => {
          if (statusListener === listener) statusListener = null;
        };
      },
    },
  } as unknown as BowerHostBridge;

  const dom = setupMiniDom();
  activeDoms.push(dom);
  (window as unknown as { bowerBridge?: BowerHostBridge }).bowerBridge = bridge;
  dom.mount(
    React.createElement(FableEffectsPage, {
      quotaState: createInitialQuotaState(),
      openEffectId: "alpha",
      onOpenEffectChange: () => undefined,
      catalogStatus: service.getStatus(),
      online: false,
    }),
  );
  await waitForMini(
    () =>
      findMiniElements(dom.container, (el) => el.tagName === "IMG").length === 1 &&
      findMiniElements(
        dom.container,
        (el) => el.getAttribute("data-testid") === "offline-retry-video",
      ).length === 1,
    "cover fallback and retry button did not stay mounted",
  );
  // Give any accidental retry loop time to spin up.
  await React.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
  await flushApp();
  expect(detailRequests).toBe(1);
  expect(videoRequests).toBe(1);
  expect(coverRequests).toBe(1);
  expect(statusNotifications).toBe(0);
  expect(findMiniElements(dom.container, (el) => el.tagName === "IMG")).toHaveLength(1);

  const retry = findMiniElements(
    dom.container,
    (el) => el.getAttribute("data-testid") === "offline-retry-video",
  )[0];
  expect(retry).toBeDefined();
  await React.act(async () => {
    retry?.dispatchEvent(createMiniDispatchEvent("click"));
    await Promise.resolve();
  });
  await React.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, Math.max(120, rejectDelayMs + 60)));
  });
  await flushApp();
  expect(detailRequests).toBe(2);
  expect(videoRequests).toBe(2);
  expect(coverRequests).toBe(1);
  expect(statusNotifications).toBe(0);
  expect(
    findMiniElements(
      dom.container,
      (el) => el.getAttribute("data-testid") === "offline-cover-only",
    ),
  ).toHaveLength(1);
  await waitForMini(
    () => findMiniElements(dom.container, (el) => el.tagName === "IMG").length === 1,
    `cover did not return after retry: ${dom.container.textContent}`,
  );
  expect(
    findMiniElements(
      dom.container,
      (el) => el.getAttribute("data-testid") === "offline-retry-video",
    ),
  ).toHaveLength(1);
}

describe("P1-1 offline missing detail/video retry stability", () => {
  it("keeps requests bounded and cover/retry visible with immediate offline rejection", async () => {
    await runOfflineMissingVideoCase(0);
  });

  it("keeps requests bounded and cover/retry visible with 100ms delayed rejection", async () => {
    await runOfflineMissingVideoCase(100);
  }, 20_000);

  it("does not loop when status subscribers deliver fresh snapshot object references", async () => {
    const base = {
      snapshot: {
        version: 1,
        catalogHash: "a".repeat(64),
        total: 1,
        categories: { all: tri("全部"), pick: tri("精选"), card: tri("卡片") },
        styles: [],
        items: [makeItem("alpha")],
        fetchedAt: "2026-12-29T00:00:00.000Z",
      },
      lastCheckedAt: 1000,
      lastError: null,
      refreshing: false,
      revision: 1,
    } satisfies CatalogStatus;
    let listener: ((status: CatalogStatus) => void) | null = null;
    let revision = 1;
    const emitFreshStatus = () => {
      revision += 1;
      listener?.({
        ...base,
        revision,
        snapshot: base.snapshot ? { ...base.snapshot, items: [...base.snapshot.items] } : null,
      });
    };
    let detailCalls = 0;
    let videoCalls = 0;
    const cleanup = () => undefined;
    const bridge = {
      app: { getZoomFactor: async () => 1 },
      officialView: {
        getStatus: async () => ({ phase: "idle" }),
        load: async () => ({ phase: "ready" }),
        setBounds: async () => undefined,
        setHostState: async () => undefined,
        navigateHash: async () => undefined,
        retry: async () => ({ phase: "ready" }),
        focus: async () => undefined,
        openExternal: async () => undefined,
        clearSession: async () => ({ phase: "idle" }),
        onStateChange: () => cleanup,
        onPaletteRequested: () => cleanup,
        onExternalLink: () => cleanup,
      },
      catalog: {
        getStatus: async () => base,
        refresh: async () => base,
        touch: async () => base,
        getDetail: async () => {
          detailCalls += 1;
          emitFreshStatus();
          return null;
        },
        getMedia: async ({ kind }: { kind: "cover" | "video" }) => {
          if (kind === "video") {
            videoCalls += 1;
            emitFreshStatus();
            return null;
          }
          return {
            slug: "alpha",
            kind: "cover",
            contentType: "image/webp",
            bytes: webpBytes(24),
          };
        },
        onStatusChange: (next: (status: CatalogStatus) => void) => {
          listener = next;
          return () => {
            if (listener === next) listener = null;
          };
        },
      },
    } as unknown as BowerHostBridge;
    const dom = setupMiniDom();
    activeDoms.push(dom);
    (window as unknown as { bowerBridge?: BowerHostBridge }).bowerBridge = bridge;
    dom.mount(
      React.createElement(FableEffectsPage, {
        quotaState: createInitialQuotaState(),
        openEffectId: "alpha",
        onOpenEffectChange: () => undefined,
        catalogStatus: base,
        online: false,
      }),
    );
    await waitForMini(
      () =>
        findMiniElements(dom.container, (el) => el.tagName === "IMG").length === 1 &&
        findMiniElements(
          dom.container,
          (el) => el.getAttribute("data-testid") === "offline-retry-video",
        ).length === 1,
      "cover fallback did not render under fresh status objects",
    );
    await React.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    await flushApp();
    expect(detailCalls).toBe(1);
    expect(videoCalls).toBe(1);
    expect(revision).toBeGreaterThanOrEqual(2);
    expect(findMiniElements(dom.container, (el) => el.tagName === "IMG")).toHaveLength(1);
  });
});
