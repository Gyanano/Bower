import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  BOWER_OFFICIAL_ORIGIN,
  BOWER_OFFICIAL_VIEW_CRASH_SENTINEL,
  BOWER_WEB_PARTITION,
  type OfficialViewState,
} from "@bower/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OfficialEffectsViewController,
  type OfficialHostWindowLike,
  type OfficialSessionLike,
  type OfficialViewDependencies,
  type OfficialWebContentsLike,
  type OfficialWebContentsViewLike,
} from "../official-view.js";

type Listener = (...args: unknown[]) => void;

class FakeEmitter {
  readonly listeners = new Map<string, Listener[]>();
  on(event: string, listener: Listener): this {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
    return this;
  }
  removeListener(event: string, listener: Listener): this {
    const list = this.listeners.get(event) ?? [];
    this.listeners.set(
      event,
      list.filter((item) => item !== listener),
    );
    return this;
  }
  emit(event: string, ...args: unknown[]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) {
      listener(...args);
    }
  }
}

type HeaderDetails = { resourceType?: string; responseHeaders?: Record<string, string[]> };
type HeaderCallback = (response: { responseHeaders?: Record<string, string[]> }) => void;

class FakeSession extends FakeEmitter implements OfficialSessionLike {
  readonly clearCacheCalls: string[] = [];
  readonly clearCodeCachesCalls: Array<Record<string, unknown>> = [];
  readonly clearStorageCalls: Array<{ storages?: string[] } | undefined> = [];
  readonly permissionCheckCalls: unknown[][] = [];
  readonly permissionRequestCalls: unknown[][] = [];
  readonly codeCachePaths: string[] = [];
  permissionCheckHandler: ((...args: unknown[]) => boolean) | null = null;
  permissionRequestHandler: ((...args: unknown[]) => void) | null = null;
  headerListener: ((details: HeaderDetails, cb: HeaderCallback) => void) | null = null;
  webRequest: NonNullable<OfficialSessionLike["webRequest"]> = {
    onHeadersReceived: (_filter, listener) => {
      this.headerListener = listener;
    },
  };
  clearCache = vi.fn(async () => {
    this.clearCacheCalls.push("clearCache");
  });
  clearCodeCaches = vi.fn(async (options: Record<string, unknown>) => {
    this.clearCodeCachesCalls.push(options);
  });
  clearStorageData = vi.fn(async (options?: { storages?: string[] }) => {
    this.clearStorageCalls.push(options);
  });
  setPermissionCheckHandler(handler: ((...args: unknown[]) => boolean) | null): void {
    this.permissionCheckHandler = handler;
  }
  setPermissionRequestHandler(handler: ((...args: unknown[]) => void) | null): void {
    this.permissionRequestHandler = handler;
  }
  setCodeCachePath(cachePath: string): void {
    this.codeCachePaths.push(cachePath);
  }
}

class FakeWebContents extends FakeEmitter implements OfficialWebContentsLike {
  session: unknown;
  url = "";
  focused = false;
  muted = false;
  destroyed = false;
  loadUrls: string[] = [];
  executeJavaScriptCalls: string[] = [];
  insertCssCalls: string[] = [];
  windowOpenHandler: ((details: { url: string }) => { action: "deny" }) | null = null;
  constructor(readonly view?: FakeView) {
    super();
  }
  setWindowOpenHandler(handler: (details: { url: string }) => { action: "deny" }): void {
    this.windowOpenHandler = handler;
  }
  loadURL = vi.fn(async (url: string) => {
    this.loadUrls.push(url);
    this.url = url;
  });
  getURL(): string {
    return this.url;
  }
  executeJavaScript = vi.fn(async (code: string) => {
    this.executeJavaScriptCalls.push(code);
    return undefined;
  });
  insertCSS = vi.fn((css: string) => {
    this.insertCssCalls.push(css);
    return Promise.resolve("");
  });
  setAudioMuted(muted: boolean): void {
    this.muted = muted;
  }
  isFocused(): boolean {
    return this.focused;
  }
  focus(): void {
    this.focused = true;
  }
  destroy(): void {
    this.destroyed = true;
  }
  isDestroyed(): boolean {
    return this.destroyed;
  }
}

class FakeView implements OfficialWebContentsViewLike {
  readonly webContents: FakeWebContents;
  visible = false;
  bounds: { x: number; y: number; width: number; height: number } = {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  };
  backgroundColor: string | null = null;
  constructor(session: unknown) {
    this.webContents = new FakeWebContents(this);
    this.webContents.session = session;
  }
  setBounds(bounds: { x: number; y: number; width: number; height: number }): void {
    this.bounds = bounds;
  }
  setVisible(visible: boolean): void {
    this.visible = visible;
  }
  setBackgroundColor(color: string): void {
    this.backgroundColor = color;
  }
}

class FakeWindow implements OfficialHostWindowLike {
  destroyed = false;
  focused = true;
  readonly added: unknown[] = [];
  readonly removed: unknown[] = [];
  readonly contentView = {
    addChildView: (view: unknown) => {
      this.added.push(view);
    },
    removeChildView: (view: unknown) => {
      this.removed.push(view);
    },
  };
  isDestroyed(): boolean {
    return this.destroyed;
  }
  isFocused(): boolean {
    return this.focused;
  }
}

function createHarness() {
  const tempDirs: string[] = [];
  const sessions = new Map<string, FakeSession>();
  const views: FakeView[] = [];
  const states: OfficialViewState[] = [];
  const externalLinks: string[] = [];
  const openedExternal: string[] = [];
  const timers: Array<{ id: number; fn: () => void; ms: number; cancelled: boolean }> = [];
  let timerSeq = 0;
  const window = new FakeWindow();
  const deps: OfficialViewDependencies = {
    getUserDataDir: () => {
      if (tempDirs.length === 0) throw new Error("not initialized");
      return tempDirs[tempDirs.length - 1] as string;
    },
    getMainWindow: () => window,
    getSession: (partition, options) => {
      expect(partition).toBe(BOWER_WEB_PARTITION);
      if (options) expect(options.cache).toBe(false);
      let session = sessions.get(partition);
      if (!session) {
        session = new FakeSession();
        sessions.set(partition, session);
      }
      return session;
    },
    createView: (options) => {
      expect(options.webPreferences.partition).toBe(BOWER_WEB_PARTITION);
      const session = [...sessions.values()].at(-1);
      const view = new FakeView(session);
      views.push(view);
      return view;
    },
    focusHost: () => {
      for (const existingView of views) existingView.webContents.focused = false;
      window.contentView.addChildView("focus-host-marker");
    },
    emitState: (state) => {
      states.push(state);
    },
    emitPaletteRequested: () => {
      paletteRequests += 1;
    },
    emitExternalLink: (url) => {
      externalLinks.push(url);
    },
    openExternal: async (url) => {
      openedExternal.push(url);
    },
    now: () => 1_000_000,
    schedule: (fn, ms) => {
      const id = ++timerSeq;
      timers.push({ id, fn, ms, cancelled: false });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    cancelSchedule: (id) => {
      const timer = timers.find((entry) => entry.id === (id as unknown as number));
      if (timer) timer.cancelled = true;
    },
  };
  let paletteRequests = 0;
  const createController = async (overrides?: Partial<OfficialViewDependencies>) => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-official-view-"));
    tempDirs.push(dir);
    const mergedDeps: OfficialViewDependencies = {
      ...deps,
      ...overrides,
      getUserDataDir: overrides?.getUserDataDir ?? (() => dir),
    };
    const controller = new OfficialEffectsViewController(mergedDeps);
    await controller.initialize();
    return { controller, dir, window, views, sessions };
  };
  return {
    createController,
    tempDirs,
    views,
    sessions,
    states,
    externalLinks,
    openedExternal,
    timers,
    window,
    get paletteRequests() {
      return paletteRequests;
    },
    cleanup: async () => {
      for (const dir of tempDirs) {
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

async function setup() {
  const harness = createHarness();
  cleanups.push(harness.cleanup);
  const created = await harness.createController();
  return { ...harness, ...created };
}

function finishLoad(view: FakeView, url = `${BOWER_OFFICIAL_ORIGIN}/tools?embed=1&lang=zh`) {
  view.webContents.url = url;
  view.webContents.emit("did-finish-load");
}

function makeEvent(url?: string, extra: Record<string, unknown> = {}) {
  return {
    preventDefault: vi.fn(),
    url,
    ...extra,
  };
}

describe("isolated persist:bower-web WebContentsView security", () => {
  it("binds the partition to an independent WebContentsView with all hard security flags and no preload", async () => {
    const { controller, views, sessions } = await setup();
    const session = [...sessions.values()][0];
    expect(views).toHaveLength(1);
    expect((session as FakeSession).headerListener).not.toBeNull();
    expect((session as FakeSession).codeCachePaths[0]).toContain("official-code-cache.disabled");
    expect((session as FakeSession).codeCachePaths).not.toContain("");
    // The partition header hook forces no-store but never relaxes CSP.
    const callback = vi.fn();
    (session as FakeSession).headerListener?.(
      {
        resourceType: "mainFrame",
        responseHeaders: {
          "Content-Security-Policy": [
            "default-src 'none'; frame-ancestors https://bower.gyanano.com",
          ],
          "Cache-Control": ["public, max-age=3600"],
        },
      },
      callback,
    );
    const response = callback.mock.calls[0]?.[0] as {
      responseHeaders: Record<string, string[]>;
    };
    expect(response.responseHeaders["Cache-Control"]).toEqual(["no-store, no-cache, max-age=0"]);
    expect(response.responseHeaders["Content-Security-Policy"]).toEqual([
      "default-src 'none'; frame-ancestors https://bower.gyanano.com",
    ]);
    expect(response.responseHeaders["Content-Security-Policy"]?.[0]).not.toContain("unsafe-inline");
    expect(controller.getStatus().phase).toBe("idle");
  });

  it("enforces navigation, redirect, subframe, window-open, download and external link rules", async () => {
    const { controller, views, window, externalLinks, openedExternal } = await setup();
    const view = views[0] as FakeView;
    await controller.load({ locale: "zh", slug: "" });
    expect(view.webContents.loadUrls).toEqual(["https://bower.gyanano.com/tools?embed=1&lang=zh"]);

    const allowedEvent = makeEvent();
    view.webContents.emit(
      "will-navigate",
      allowedEvent,
      "https://bower.gyanano.com/tools?embed=1&lang=zh",
    );
    expect(allowedEvent.preventDefault).not.toHaveBeenCalled();

    const evilEvent = makeEvent();
    view.webContents.emit("will-navigate", evilEvent, "https://evil.example.com/");
    expect(evilEvent.preventDefault).toHaveBeenCalledTimes(1);

    const pricingEvent = makeEvent();
    view.webContents.emit("will-navigate", pricingEvent, "https://bower.gyanano.com/pricing");
    expect(pricingEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(externalLinks).toEqual(["https://bower.gyanano.com/pricing"]);

    const frameOk = makeEvent(undefined, {
      url: "https://bower-sandbox.vercel.app/e/magnetic",
      isMainFrame: false,
    });
    view.webContents.emit("will-frame-navigate", frameOk);
    expect(frameOk.preventDefault).not.toHaveBeenCalled();

    const frameBad = makeEvent(undefined, {
      url: "https://bower-sandbox.vercel.app/e/Bad_Slug",
      isMainFrame: false,
    });
    view.webContents.emit("will-frame-navigate", frameBad);
    expect(frameBad.preventDefault).toHaveBeenCalledTimes(1);

    const redirectBad = makeEvent(undefined, {
      url: "https://bower.gyanano.com/other",
      isMainFrame: true,
    });
    view.webContents.emit("will-redirect", redirectBad);
    expect(redirectBad.preventDefault).toHaveBeenCalledTimes(1);

    // window.open always denied; allowlisted external links are surfaced for confirmation only.
    expect(
      view.webContents.windowOpenHandler?.({ url: "https://bower.gyanano.com/terms" }),
    ).toEqual({
      action: "deny",
    });
    expect(externalLinks).toContain("https://bower.gyanano.com/terms");
    expect(view.webContents.windowOpenHandler?.({ url: "https://evil.example.com" })).toEqual({
      action: "deny",
    });

    // Downloads are always cancelled.
    const downloadEvent = makeEvent();
    const session = view.webContents.session as FakeSession;
    session.emit("will-download", downloadEvent);
    expect(downloadEvent.preventDefault).toHaveBeenCalledTimes(1);

    // External opening rejects non-allowlisted URLs and accepts only fixed HTTPS destinations.
    await expect(controller.openExternal("https://evil.example.com/pricing")).rejects.toThrow();
    await expect(
      controller.openExternal("https://bower.gyanano.com/pricing?x=1"),
    ).rejects.toThrow();
    await controller.openExternal("https://bower.gyanano.com/pricing");
    expect(openedExternal).toEqual(["https://bower.gyanano.com/pricing"]);

    // Same-document navigation only allows hash / controlled query changes.
    finishLoad(view, "https://bower.gyanano.com/tools?embed=1&lang=zh");
    const inPageBad = makeEvent(undefined, {
      url: "https://bower.gyanano.com/other?embed=1&lang=zh",
      isMainFrame: true,
    });
    view.webContents.emit("did-navigate-in-page", inPageBad, inPageBad.url, true);
    expect(inPageBad.preventDefault).toHaveBeenCalledTimes(1);
    const inPageOk = makeEvent(undefined, {
      url: "https://bower.gyanano.com/tools?embed=1&lang=zh#magnetic",
      isMainFrame: true,
    });
    view.webContents.emit("did-navigate-in-page", inPageOk, inPageOk.url, true);
    expect(inPageOk.preventDefault).not.toHaveBeenCalled();

    expect(window.added.length).toBeGreaterThan(0);
  });

  it("denies all permissions except the strict clipboard-write guard", async () => {
    const { controller, views, sessions } = await setup();
    const view = views[0] as FakeView;
    const session = [...sessions.values()][0] as FakeSession;
    await controller.load({ locale: "zh", slug: "" });
    finishLoad(view);

    const check = session.permissionCheckHandler;
    expect(check).toBeTypeOf("function");
    const origin = "https://bower.gyanano.com";
    const details = {
      isMainFrame: true,
      requestingUrl: "https://bower.gyanano.com/tools?embed=1&lang=zh",
    };
    // Everything else denied.
    for (const permission of [
      "media",
      "geolocation",
      "notifications",
      "clipboard-read",
      "openExternal",
    ]) {
      expect(check?.(view.webContents, permission, origin, details)).toBe(false);
    }
    // Hidden view: clipboard write denied even with gesture.
    const inputEvent = makeEvent();
    view.webContents.emit("before-mouse-event", inputEvent, { type: "mouseDown" });
    expect(check?.(view.webContents, "clipboard-sanitized-write", origin, details)).toBe(false);

    await controller.setHostState({ isOfficialEffectsRoute: true, openHostOverlayCount: 0 });
    await controller.setBounds({ x: 0, y: 0, width: 640, height: 480 });
    expect(view.visible).toBe(true);
    // Not focused yet.
    expect(check?.(view.webContents, "clipboard-sanitized-write", origin, details)).toBe(false);
    view.webContents.focused = true;
    expect(check?.(view.webContents, "clipboard-sanitized-write", origin, details)).toBe(true);
    // Subframe / other origin denied.
    expect(
      check?.(view.webContents, "clipboard-sanitized-write", origin, {
        ...details,
        isMainFrame: false,
      }),
    ).toBe(false);
    expect(
      check?.(view.webContents, "clipboard-sanitized-write", "https://evil.example.com", details),
    ).toBe(false);
    // Subframe permission request callback is false, and clipboard write allowed only when guard passes.
    const requestCallback = vi.fn();
    session.permissionRequestHandler?.(view.webContents, "media", requestCallback, {
      requestingUrl: origin,
    });
    expect(requestCallback).toHaveBeenLastCalledWith(false);
    const subframeCallback = vi.fn();
    session.permissionRequestHandler?.(
      view.webContents,
      "clipboard-sanitized-write",
      subframeCallback,
      { isMainFrame: false, requestingUrl: details.requestingUrl },
    );
    expect(subframeCallback).toHaveBeenLastCalledWith(false);
    const clipboardRequestCallback = vi.fn();
    session.permissionRequestHandler?.(
      view.webContents,
      "clipboard-sanitized-write",
      clipboardRequestCallback,
      { isMainFrame: true, requestingUrl: details.requestingUrl },
    );
    expect(clipboardRequestCallback).toHaveBeenLastCalledWith(true);
  });

  it("implements the single visibility invariant, pauses media and retains the view instance", async () => {
    const { controller, views, window } = await setup();
    const view = views[0] as FakeView;
    await controller.load({ locale: "zh", slug: "" });
    // Not ready yet.
    await controller.setHostState({ isOfficialEffectsRoute: true, openHostOverlayCount: 0 });
    await controller.setBounds({ x: 12, y: 30, width: 800, height: 500 });
    expect(view.visible).toBe(false);

    finishLoad(view);
    expect(view.visible).toBe(true);
    expect(view.bounds).toEqual({ x: 12, y: 30, width: 800, height: 500 });

    // Overlay opens -> hide, pause media, focus host, keep instance.
    await controller.setHostState({ isOfficialEffectsRoute: true, openHostOverlayCount: 2 });
    expect(view.visible).toBe(false);
    expect(view.webContents.muted).toBe(true);
    expect(view.webContents.executeJavaScriptCalls.at(-1)).toContain(".pause()");
    expect(window.added).toContain("focus-host-marker");
    expect(views).toHaveLength(1);

    // Overlay closes -> show again without reload.
    const loadCountBefore = view.webContents.loadUrls.length;
    await controller.setHostState({ isOfficialEffectsRoute: true, openHostOverlayCount: 0 });
    expect(view.visible).toBe(true);
    expect(view.webContents.muted).toBe(false);
    expect(view.webContents.loadUrls).toHaveLength(loadCountBefore);

    // Zero-size container hides.
    await controller.setBounds({ x: 0, y: 0, width: 0, height: 200 });
    expect(view.visible).toBe(false);
    await controller.setBounds({ x: 0, y: 0, width: 400, height: 200 });
    expect(view.visible).toBe(true);

    // Route hidden (mine tab / Vault / Studio) hides.
    await controller.setHostState({ isOfficialEffectsRoute: false, openHostOverlayCount: 0 });
    expect(view.visible).toBe(false);
    // Old navigation completion cannot bypass the invariant.
    finishLoad(view);
    expect(view.visible).toBe(false);
  });

  it("forwards Cmd/Ctrl+K from the official view exactly once and ignores plain keys", async () => {
    const harness = createHarness();
    cleanups.push(harness.cleanup);
    const created = await harness.createController();
    const { controller, views } = created;
    const view = views[0] as FakeView;
    await controller.load({ locale: "zh", slug: "" });
    const plainEvent = makeEvent();
    view.webContents.emit("before-input-event", plainEvent, {
      type: "keyDown",
      key: "k",
      control: false,
      meta: false,
    });
    expect(harness.paletteRequests).toBe(0);
    const modEvent = makeEvent();
    view.webContents.emit("before-input-event", modEvent, {
      type: "keyDown",
      key: "k",
      control: true,
      meta: false,
    });
    expect(modEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(harness.paletteRequests).toBe(1);
  });

  it("cleans HTTP/V8/CodeCache/ServiceWorker caches on dispose and before loading after a crash sentinel", async () => {
    const harness = createHarness();
    cleanups.push(harness.cleanup);
    const created = await harness.createController();
    const { controller, dir, sessions, views } = created;
    const session = [...sessions.values()][0] as FakeSession;
    await controller.dispose();
    expect(session.clearCache).toHaveBeenCalled();
    expect(session.clearCodeCaches).toHaveBeenCalled();
    expect(session.clearStorageData).toHaveBeenCalledWith({
      storages: ["cachestorage", "serviceworkers"],
    });
    await expect(fsp.access(path.join(dir, BOWER_OFFICIAL_VIEW_CRASH_SENTINEL))).rejects.toThrow();

    // Simulate an abnormal previous exit: sentinel exists at startup -> cleanup before any load.
    const dir2 = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-official-crash-"));
    harness.tempDirs.push(dir2);
    await fsp.writeFile(
      path.join(dir2, BOWER_OFFICIAL_VIEW_CRASH_SENTINEL),
      JSON.stringify({ pid: 1, startedAt: new Date().toISOString() }),
    );
    const created2 = await harness.createController({ getUserDataDir: () => dir2 });
    const crashSession = [...created2.sessions.values()][0] as FakeSession;
    expect(created2.controller.hadCrashSentinelOnStartup()).toBe(true);
    expect(created2.controller.wasPartitionCleanedBeforeFirstLoad()).toBe(true);
    expect(crashSession.clearCache).toHaveBeenCalled();
    expect(crashSession.clearCodeCaches).toHaveBeenCalled();
    expect(crashSession.clearStorageData).toHaveBeenCalledWith({
      storages: ["cachestorage", "serviceworkers"],
    });
    expect(created2.views[0]?.webContents.loadUrls).toEqual([]);
    void session;
    void views;
  });

  it("degrades on load timeout, crash and load failure; retry cleans caches and reloads", async () => {
    const harness = createHarness();
    cleanups.push(harness.cleanup);
    const created = await harness.createController();
    const { controller, views, sessions } = created;
    const { timers } = harness;
    const view = views[0] as FakeView;
    await controller.load({ locale: "ja", slug: "magnetic" });
    expect(view.webContents.loadUrls.at(-1)).toBe(
      "https://bower.gyanano.com/tools?embed=1&lang=ja#magnetic",
    );
    expect(timers.at(-1)?.ms).toBeGreaterThan(0);
    timers.at(-1)?.fn();
    expect(controller.getStatus().phase).toBe("unavailable");
    expect(controller.getStatus().reason).toBe("LOAD_TIMEOUT");

    // Retry cleans caches before reloading.
    const session = [...sessions.values()][0] as FakeSession;
    const clearCallsBeforeRetry = session.clearCache.mock.calls.length;
    await controller.retry();
    expect(session.clearCache.mock.calls.length).toBeGreaterThan(clearCallsBeforeRetry);
    // Repeated retries against the same partition session must not accumulate download guards.
    const downloadGuardCount = session.listeners.get("will-download")?.length ?? 0;
    await controller.retry();
    await controller.retry();
    expect(session.listeners.get("will-download")?.length ?? 0).toBe(downloadGuardCount);
    expect(downloadGuardCount).toBe(1);
    const guardedDownload = makeEvent();
    session.emit("will-download", guardedDownload);
    expect(guardedDownload.preventDefault).toHaveBeenCalledTimes(1);

    // Renderer crash degrades, writes the sentinel and cleans caches.
    view.webContents.emit("render-process-gone", makeEvent(), { reason: "crashed" });
    expect(controller.getStatus().phase).toBe("crashed");
    const dir = harness.tempDirs[0] as string;
    await expect(
      fsp.access(path.join(dir, BOWER_OFFICIAL_VIEW_CRASH_SENTINEL)),
    ).resolves.toBeUndefined();
    expect(session.clearCache.mock.calls.length).toBeGreaterThan(clearCallsBeforeRetry + 1);

    // Main-frame load failure degrades; subframe failure is isolated and ignored.
    const subframeFail = makeEvent();
    view.webContents.emit(
      "did-fail-load",
      subframeFail,
      -105,
      "NAME_NOT_RESOLVED",
      "https://x",
      false,
    );
    expect(controller.getStatus().reason).not.toContain("NAME_NOT_RESOLVED");
    view.webContents.emit(
      "did-fail-load",
      makeEvent(),
      -105,
      "NAME_NOT_RESOLVED",
      "https://x",
      true,
    );
    expect(controller.getStatus().phase).toBe("unavailable");
    expect(controller.getStatus().reason).toContain("NAME_NOT_RESOLVED");
  });

  it("clears embedded workshop session storage and cache storage on explicit logout", async () => {
    const { controller, views, sessions } = await setup();
    const view = views[0] as FakeView;
    const session = [...sessions.values()][0] as FakeSession;
    await controller.load({ locale: "zh", slug: "" });
    finishLoad(view);
    await controller.clearSession();
    expect(session.clearStorageData).toHaveBeenCalledWith({
      storages: [
        "cookies",
        "localstorage",
        "indexdb",
        "serviceworkers",
        "cachestorage",
        "websql",
        "shadercache",
        "filesystem",
      ],
    });
    expect(session.clearCache).toHaveBeenCalled();
    expect(view.webContents.loadUrls.at(-1)).toBe(
      "https://bower.gyanano.com/tools?embed=1&lang=zh",
    );
  });

  it("keeps main-frame HTTP error responses unavailable across did-finish-load and recovers only with a fresh 2xx retry", async () => {
    const { controller, views, states } = await setup();
    const view = views[0] as FakeView;
    const toolsUrl = "https://bower.gyanano.com/tools?embed=1&lang=zh";
    await controller.setHostState({ isOfficialEffectsRoute: true, openHostOverlayCount: 0 });
    await controller.setBounds({ x: 0, y: 0, width: 800, height: 600 });
    await controller.load({ locale: "zh", slug: "" });
    view.webContents.emit("did-navigate", makeEvent(), toolsUrl, 503, "Service Unavailable");
    expect(controller.getStatus().phase).toBe("unavailable");
    expect(controller.getStatus().reason).toContain("503");
    expect(view.visible).toBe(false);
    view.webContents.url = toolsUrl;
    view.webContents.emit("dom-ready");
    view.webContents.emit("did-finish-load");
    expect(controller.getStatus().phase).toBe("unavailable");
    expect(view.visible).toBe(false);
    const failedSeq = controller.getStatus().navSeq ?? 0;
    await controller.retry();
    const retryView = views.at(-1) as FakeView;
    expect(retryView).not.toBe(view);
    expect(controller.getStatus().phase).toBe("loading");
    expect(controller.getStatus().navSeq ?? 0).toBeGreaterThan(failedSeq);
    retryView.webContents.emit("did-navigate", makeEvent(), toolsUrl, 200, "OK");
    finishLoad(retryView, toolsUrl);
    expect(controller.getStatus().phase).toBe("ready");
    expect(retryView.visible).toBe(true);
    expect(
      states.some((state) => state.phase === "unavailable" && state.reason?.includes("503")),
    ).toBe(true);
  });

  it("keeps network failures terminal across late error-page did-finish-load", async () => {
    const { controller, views } = await setup();
    const view = views[0] as FakeView;
    await controller.load({ locale: "zh", slug: "" });
    view.webContents.emit(
      "did-fail-load",
      makeEvent(),
      -106,
      "ERR_CONNECTION_FAILED",
      "https://bower.gyanano.com/tools?embed=1&lang=zh",
      true,
    );
    expect(controller.getStatus().phase).toBe("unavailable");
    expect(controller.getStatus().reason).toContain("ERR_CONNECTION_FAILED");
    view.webContents.url = "chrome-error://chromewebdata/";
    view.webContents.emit("dom-ready");
    view.webContents.emit("did-finish-load");
    expect(controller.getStatus().phase).toBe("unavailable");
    expect(controller.getStatus().reason).toContain("ERR_CONNECTION_FAILED");
    view.webContents.url = "about:blank";
    view.webContents.emit("did-finish-load");
    expect(controller.getStatus().reason).toContain("ERR_CONNECTION_FAILED");
  });

  it("enforces hidden host focus on late 200 navigation/focus without activating an unfocused window", async () => {
    const { controller, views, window } = await setup();
    const view = views[0] as FakeView;
    const toolsUrl = "https://bower.gyanano.com/tools?embed=1&lang=zh";
    const markerCount = () => window.added.filter((entry) => entry === "focus-host-marker").length;
    await controller.setHostState({ isOfficialEffectsRoute: false, openHostOverlayCount: 0 });
    await controller.setBounds({ x: 0, y: 0, width: 800, height: 600 });
    await controller.load({ locale: "zh", slug: "" });
    const beforeFocus = markerCount();
    view.webContents.focused = true;
    view.webContents.emit("focus");
    expect(view.visible).toBe(false);
    expect(view.webContents.focused).toBe(false);
    expect(markerCount()).toBeGreaterThan(beforeFocus);

    const beforeLateNav = markerCount();
    view.webContents.focused = true;
    view.webContents.emit("did-navigate", makeEvent(), toolsUrl, 200, "OK");
    expect(view.visible).toBe(false);
    expect(view.webContents.focused).toBe(false);
    expect(markerCount()).toBeGreaterThan(beforeLateNav);
    finishLoad(view, toolsUrl);
    expect(view.visible).toBe(false);
    expect(controller.getStatus().phase).toBe("ready");

    window.focused = false;
    const beforeUnfocused = markerCount();
    view.webContents.focused = true;
    view.webContents.emit("focus");
    expect(markerCount()).toBe(beforeUnfocused);
  });

  it("queues explicit official-view focus until the overlay closes and the view is visible", async () => {
    const { controller, views } = await setup();
    const view = views[0] as FakeView;
    await controller.setHostState({ isOfficialEffectsRoute: true, openHostOverlayCount: 0 });
    await controller.setBounds({ x: 0, y: 0, width: 800, height: 600 });
    await controller.load({ locale: "zh", slug: "" });
    finishLoad(view);
    expect(view.visible).toBe(true);
    await controller.setHostState({ isOfficialEffectsRoute: true, openHostOverlayCount: 1 });
    expect(view.visible).toBe(false);
    expect(view.webContents.focused).toBe(false);
    await controller.focus();
    expect(view.webContents.focused).toBe(false);
    await controller.setHostState({ isOfficialEffectsRoute: true, openHostOverlayCount: 0 });
    expect(view.visible).toBe(true);
    expect(view.webContents.focused).toBe(true);
  });

  it("injects the embed polish CSS that collapses the duplicate signed-out quota label", async () => {
    const { controller, views } = await setup();
    const view = views[0] as FakeView;
    await controller.load({ locale: "zh", slug: "" });
    view.webContents.url = "https://bower.gyanano.com/tools?embed=1&lang=zh";
    view.webContents.emit("dom-ready");
    expect(
      view.webContents.insertCssCalls.some((css) =>
        css.includes('[data-testid="embed-quota"][data-state="signed-out"]'),
      ),
    ).toBe(true);
  });
});
