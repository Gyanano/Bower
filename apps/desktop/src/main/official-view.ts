import fsp from "node:fs/promises";
import path from "node:path";
import {
  BOWER_OFFICIAL_ORIGIN,
  BOWER_OFFICIAL_VIEW_CRASH_SENTINEL,
  BOWER_WEB_PARTITION,
  buildOfficialToolsUrl,
  classifyOfficialNavigation,
  isAllowedOfficialClipboardWrite,
  isAllowedOfficialExternalUrl,
  isAllowedOfficialMainUrl,
  isKebabCaseSlug,
  type OfficialLocale,
  type OfficialViewBounds,
  type OfficialViewLoadInput,
  type OfficialViewPhase,
  type OfficialViewSetHostStateInput,
  type OfficialViewState,
  resolveOfficialViewVisibility,
} from "@bower/shared";

export const OFFICIAL_VIEW_LOAD_TIMEOUT_MS = 15_000;
export const OFFICIAL_VIEW_GESTURE_WINDOW_MS = 1_500;
export const OFFICIAL_VIEW_MIN_MEDIA_PAUSE_MS = 300;

export interface OfficialSessionLike {
  clearCache(): Promise<void>;
  clearCodeCaches(options: Record<string, unknown>): Promise<void>;
  clearStorageData(options?: { storages?: string[] }): Promise<void>;
  setPermissionCheckHandler(handler: ((...args: unknown[]) => boolean) | null): void;
  setPermissionRequestHandler(handler: ((...args: unknown[]) => void) | null): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
  webRequest?: {
    onHeadersReceived(
      filter: { urls: string[] },
      listener: (
        details: { resourceType?: string; responseHeaders?: Record<string, string[]> },
        callback: (response: { responseHeaders?: Record<string, string[]> }) => void,
      ) => void,
    ): void;
  };
  setCodeCachePath?(cachePath: string): void;
}

export interface OfficialWebContentsLike {
  session?: unknown;
  mainFrame?: { url?: string };
  setWindowOpenHandler(handler: (details: { url: string }) => { action: "deny" }): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
  loadURL(url: string): Promise<void>;
  getURL(): string;
  executeJavaScript(code: string): Promise<unknown>;
  insertCSS?(css: string): Promise<string> | string;
  setAudioMuted(muted: boolean): void;
  isFocused(): boolean;
  focus(): void;
  destroy?(): void;
  isDestroyed?(): boolean;
}

export interface OfficialWebContentsViewLike {
  webContents: OfficialWebContentsLike;
  setBounds(bounds: { x: number; y: number; width: number; height: number }): void;
  setVisible?(visible: boolean): void;
  setBackgroundColor?(color: string): void;
}

export interface OfficialHostWindowLike {
  isDestroyed(): boolean;
  isFocused?(): boolean;
  contentView: {
    addChildView(view: unknown): void;
    removeChildView(view: unknown): void;
  };
}

export interface OfficialViewDependencies {
  getUserDataDir(): string;
  getMainWindow(): OfficialHostWindowLike | null;
  getSession(partition: string, options?: { cache?: boolean }): OfficialSessionLike;
  createView(options: { webPreferences: Record<string, unknown> }): OfficialWebContentsViewLike;
  focusHost(): void;
  emitState(state: OfficialViewState): void;
  emitPaletteRequested(): void;
  emitExternalLink(url: string): void;
  openExternal(url: string): Promise<void>;
  now?: () => number;
  loadTimeoutMs?: number;
  gestureWindowMs?: number;
  schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  cancelSchedule?: (timer: ReturnType<typeof setTimeout>) => void;
}

interface SentinelRecord {
  pid: number;
  startedAt: string;
  url?: string;
}

const CRASH_CLEANUP_STORAGES = ["cachestorage", "serviceworkers"] as const;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function eventPreventDefault(event: unknown): void {
  const record = asRecord(event);
  if (typeof record.preventDefault === "function") {
    (record.preventDefault as () => void)();
  }
}

export class OfficialEffectsViewController {
  private readonly deps: OfficialViewDependencies;
  private readonly now: () => number;
  private readonly loadTimeoutMs: number;
  private readonly gestureWindowMs: number;
  private readonly schedule: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly cancelSchedule: (timer: ReturnType<typeof setTimeout>) => void;
  private readonly downloadGuardSessions = new WeakSet<OfficialSessionLike>();

  private view: OfficialWebContentsViewLike | null = null;
  private session: OfficialSessionLike | null = null;
  private attachedWindow: OfficialHostWindowLike | null = null;
  private initialized = false;
  private disposed = false;
  private hadCrashSentinel = false;
  private partitionCleanedBeforeFirstLoad = false;

  private state: OfficialViewState = { phase: "idle", navSeq: 0 };
  private bounds: OfficialViewBounds = { x: 0, y: 0, width: 0, height: 0 };
  private routeActive = false;
  private openHostOverlayCount = 0;
  private navReady = false;
  private visible = false;
  private loadTimedOut = false;
  private navSeq = 0;
  private navHttpStatus = 0;
  private navFailed = false;
  private pendingFocusRestore = false;
  private deferredFocusTimer: ReturnType<typeof setTimeout> | null = null;
  private embedCssNavSeq = -1;
  private lastAllowedMainUrl: string | null = null;
  private lastUserGestureAt = 0;
  private loadTimer: ReturnType<typeof setTimeout> | null = null;
  private mediaPauseTimer: ReturnType<typeof setTimeout> | null = null;
  private currentLocale: OfficialLocale = "zh";
  private currentSlug: string | null = null;
  private handlersAttached = false;

  constructor(deps: OfficialViewDependencies) {
    this.deps = deps;
    this.now = deps.now ?? (() => Date.now());
    this.loadTimeoutMs = deps.loadTimeoutMs ?? OFFICIAL_VIEW_LOAD_TIMEOUT_MS;
    this.gestureWindowMs = deps.gestureWindowMs ?? OFFICIAL_VIEW_GESTURE_WINDOW_MS;
    this.schedule =
      deps.schedule ??
      ((fn, ms) => {
        const timer = setTimeout(fn, ms);
        timer.unref?.();
        return timer;
      });
    this.cancelSchedule = deps.cancelSchedule ?? ((timer) => clearTimeout(timer));
  }

  getStatus(): OfficialViewState {
    return { ...this.state };
  }

  getPartition(): string {
    return BOWER_WEB_PARTITION;
  }

  hadCrashSentinelOnStartup(): boolean {
    return this.hadCrashSentinel;
  }

  wasPartitionCleanedBeforeFirstLoad(): boolean {
    return this.partitionCleanedBeforeFirstLoad;
  }

  private sentinelPath(): string {
    return path.join(this.deps.getUserDataDir(), BOWER_OFFICIAL_VIEW_CRASH_SENTINEL);
  }

  private async writeCrashSentinel(url?: string): Promise<void> {
    const record: SentinelRecord = {
      pid: process.pid,
      startedAt: new Date(this.now()).toISOString(),
      ...(url ? { url } : {}),
    };
    await fsp
      .mkdir(path.dirname(this.sentinelPath()), { recursive: true })
      .then(() => fsp.writeFile(this.sentinelPath(), JSON.stringify(record), "utf8"))
      .catch(() => undefined);
  }

  private async removeCrashSentinel(): Promise<void> {
    await fsp.unlink(this.sentinelPath()).catch(() => undefined);
  }

  private setState(next: OfficialViewState): void {
    this.state = { ...next, navSeq: this.navSeq };
    try {
      this.deps.emitState(this.getStatus());
    } catch {
      // Renderer event delivery is best-effort.
    }
  }

  private beginMainFrameNavigation(): void {
    this.navSeq += 1;
    this.navFailed = false;
    this.navHttpStatus = 0;
    this.loadTimedOut = false;
    this.pendingFocusRestore = false;
    this.clearLoadTimer();
  }

  async initialize(): Promise<void> {
    if (this.initialized || this.disposed) return;
    this.initialized = true;
    try {
      await fsp.access(this.sentinelPath());
      this.hadCrashSentinel = true;
    } catch {
      this.hadCrashSentinel = false;
    }
    // Create a regular file where the V8 code cache directory would live so Chromium's
    // `setCodeCachePath` cannot create/use a code-cache directory for this partition.
    try {
      const codeCacheBlocker = path.join(
        this.deps.getUserDataDir(),
        "official-code-cache.disabled",
      );
      await fsp.mkdir(path.dirname(codeCacheBlocker), { recursive: true });
      await fsp.writeFile(codeCacheBlocker, "", { flag: "a" });
    } catch {
      // The forced clearCodeCaches path below still applies if the blocker cannot be created.
    }
    // The isolated partition is always created together with the independent WebContentsView.
    this.ensureView();
    if (this.hadCrashSentinel) {
      await this.cleanupPartition();
      this.partitionCleanedBeforeFirstLoad = true;
      await this.removeCrashSentinel();
    }
  }

  private ensureView(): OfficialWebContentsViewLike {
    if (this.view && !this.view.webContents.isDestroyed?.()) {
      this.attachViewToWindow();
      return this.view;
    }
    const ses = this.deps.getSession(BOWER_WEB_PARTITION, { cache: false });
    this.session = ses;
    this.configureSession(ses);
    const view = this.deps.createView({
      webPreferences: {
        partition: BOWER_WEB_PARTITION,
        sandbox: true,
        contextIsolation: true,
        webSecurity: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
        spellcheck: false,
      },
    });
    if (view.webContents.session && view.webContents.session !== ses) {
      throw new Error("Official view is not bound to the isolated persist:bower-web session");
    }
    this.view = view;
    this.handlersAttached = false;
    this.attachViewToWindow();
    try {
      view.setBackgroundColor?.("#121315");
    } catch {
      // Background color is cosmetic.
    }
    view.setVisible?.(false);
    this.attachViewHandlers(view, ses);
    return view;
  }

  private configureSession(ses: OfficialSessionLike): void {
    // Never relax the website's CSP. Only force no-store caching for the isolated partition.
    try {
      ses.webRequest?.onHeadersReceived({ urls: ["https://*/*"] }, (details, callback) => {
        if (details.resourceType !== "mainFrame" && details.resourceType !== "subFrame") {
          callback({});
          return;
        }
        const responseHeaders = { ...(details.responseHeaders ?? {}) };
        const existingKey = Object.keys(responseHeaders).find(
          (key) => key.toLowerCase() === "cache-control",
        );
        if (existingKey) delete responseHeaders[existingKey];
        responseHeaders["Cache-Control"] = ["no-store, no-cache, max-age=0"];
        callback({ responseHeaders });
      });
    } catch {
      // Header hook is optional in unit fakes.
    }
    try {
      ses.setCodeCachePath?.(
        path.join(this.deps.getUserDataDir(), "official-code-cache.disabled", "code-cache"),
      );
    } catch {
      // Code cache path is not configurable on every platform; clearCodeCaches still applies.
    }
    ses.setPermissionCheckHandler((...args: unknown[]) => this.decidePermission(args, "check"));
    ses.setPermissionRequestHandler((...args: unknown[]) => {
      const callback = args.find((arg) => typeof arg === "function") as
        | ((granted: boolean) => void)
        | undefined;
      const granted = this.decidePermission(args, "request");
      callback?.(granted);
    });
    if (!this.downloadGuardSessions.has(ses)) {
      this.downloadGuardSessions.add(ses);
      ses.on("will-download", (event: unknown) => {
        eventPreventDefault(event);
      });
    }
  }

  private decidePermission(args: unknown[], mode: "check" | "request"): boolean {
    const webContents = args[0] as OfficialWebContentsLike | null;
    const permission = String(args[1] ?? "");
    const originOrCallback = args[2];
    const detailsRaw =
      mode === "request"
        ? args.find((arg, index) => index >= 3 && arg && typeof arg === "object")
        : args[3];
    const details = asRecord(detailsRaw);
    const requestingUrl = typeof details.requestingUrl === "string" ? details.requestingUrl : "";
    let requestingOrigin = typeof originOrCallback === "string" ? originOrCallback : "";
    if (!requestingOrigin && requestingUrl) {
      try {
        requestingOrigin = new URL(requestingUrl).origin;
      } catch {
        requestingOrigin = "";
      }
    }
    if (!requestingOrigin && typeof details.securityOrigin === "string") {
      requestingOrigin = details.securityOrigin;
    }
    const originOfficial =
      requestingOrigin === BOWER_OFFICIAL_ORIGIN ||
      (typeof details.securityOrigin === "string" &&
        details.securityOrigin === BOWER_OFFICIAL_ORIGIN);
    const urlAllowed = requestingUrl ? isAllowedOfficialMainUrl(requestingUrl) : originOfficial;
    const isOfficialMainFrameOrigin = originOfficial && urlAllowed;
    const isTopFrame =
      details.isMainFrame !== false &&
      (details.embeddingOrigin === undefined || details.embeddingOrigin === "");
    void mode;
    const isViewWebContents = Boolean(this.view && webContents === this.view.webContents);
    const isFocused = Boolean(
      webContents && typeof webContents.isFocused === "function" && webContents.isFocused(),
    );
    const hasActiveGesture =
      this.lastUserGestureAt > 0 && this.now() - this.lastUserGestureAt <= this.gestureWindowMs;
    const allowed = isAllowedOfficialClipboardWrite({
      isOfficialMainFrameOrigin,
      isTopFrame,
      isVisible: this.visible === true,
      isFocused: isViewWebContents && isFocused,
      hasActiveUserGesture: hasActiveGesture,
      isPermissionAllowed: permission === "clipboard-sanitized-write",
    });
    return allowed && requestingUrl.length > 0;
  }

  private attachViewToWindow(): void {
    if (!this.view) return;
    const win = this.deps.getMainWindow();
    if (!win || win.isDestroyed()) return;
    if (this.attachedWindow === win) return;
    if (this.attachedWindow) {
      try {
        this.attachedWindow.contentView.removeChildView(this.view);
      } catch {
        // Window may already be gone.
      }
    }
    try {
      win.contentView.addChildView(this.view);
      this.attachedWindow = win;
      this.view.setBounds(this.bounds);
      this.view.setVisible?.(false);
    } catch {
      this.attachedWindow = null;
    }
  }

  private detachViewFromWindow(): void {
    if (!this.view || !this.attachedWindow) return;
    try {
      this.attachedWindow.contentView.removeChildView(this.view);
    } catch {
      // Ignore detach failures on destroyed windows.
    }
    this.attachedWindow = null;
  }

  private attachViewHandlers(view: OfficialWebContentsViewLike, ses: OfficialSessionLike): void {
    if (this.handlersAttached) return;
    this.handlersAttached = true;
    const wc = view.webContents;
    wc.setWindowOpenHandler((details) => {
      if (isAllowedOfficialExternalUrl(details.url)) {
        this.deps.emitExternalLink(details.url);
      }
      return { action: "deny" };
    });
    wc.on("before-input-event", (event: unknown, inputRaw: unknown) => {
      const input = asRecord(inputRaw);
      if (String(input.type ?? "").toLowerCase() === "keydown") {
        const hasModifier = Boolean(input.control || input.meta);
        const key = String(input.key ?? "").toLowerCase();
        if (hasModifier && key === "k") {
          eventPreventDefault(event);
          this.deps.emitPaletteRequested();
          return;
        }
        this.lastUserGestureAt = this.now();
      }
    });
    wc.on("before-mouse-event", (_event: unknown, mouseRaw: unknown) => {
      const mouse = asRecord(mouseRaw);
      const type = String(mouse.type ?? "").toLowerCase();
      if (type.includes("down") || type.includes("up") || type.includes("click")) {
        this.lastUserGestureAt = this.now();
      }
    });
    wc.on("will-navigate", (event: unknown, legacyUrl?: unknown) => {
      const eventRecord = asRecord(event);
      const url = String(eventRecord.url ?? legacyUrl ?? "");
      this.handleMainFrameNavigation(event, url);
    });
    wc.on("will-frame-navigate", (event: unknown) => {
      const details = asRecord(event);
      const url = String(details.url ?? "");
      const isMainFrame = details.isMainFrame !== false;
      const decision = classifyOfficialNavigation({
        event: "will-frame-navigate",
        url,
        isMainFrame,
        previousUrl: wc.getURL(),
      });
      if (!decision.allowed) {
        eventPreventDefault(event);
        if (decision.kind === "external") this.deps.emitExternalLink(url);
      }
    });
    wc.on("will-redirect", (event: unknown) => {
      const details = asRecord(event);
      const url = String(details.url ?? "");
      const isMainFrame = details.isMainFrame !== false;
      const decision = classifyOfficialNavigation({
        event: "will-redirect",
        url,
        isMainFrame,
        previousUrl: wc.getURL(),
      });
      if (!decision.allowed) {
        eventPreventDefault(event);
        if (decision.kind === "external") this.deps.emitExternalLink(url);
      }
    });
    wc.on(
      "did-navigate-in-page",
      (event: unknown, legacyUrl?: unknown, legacyIsMainFrame?: unknown) => {
        const eventRecord = asRecord(event);
        const url = String(eventRecord.url ?? legacyUrl ?? "");
        const isMainFrame =
          typeof eventRecord.isMainFrame === "boolean"
            ? eventRecord.isMainFrame
            : legacyIsMainFrame !== false;
        if (!isMainFrame) return;
        const previousUrl = this.lastAllowedMainUrl ?? wc.getURL();
        const decision = classifyOfficialNavigation({
          event: "did-navigate-in-page",
          url,
          previousUrl,
        });
        if (!decision.allowed) {
          eventPreventDefault(event);
          if (this.lastAllowedMainUrl && isAllowedOfficialMainUrl(this.lastAllowedMainUrl)) {
            void wc.loadURL(this.lastAllowedMainUrl).catch(() => undefined);
          } else {
            this.navReady = false;
            this.applyVisibility();
            this.setState({ phase: "unavailable", reason: decision.reason });
          }
          return;
        }
        this.lastAllowedMainUrl = url;
        if (this.navReady && !this.navFailed) {
          this.setState({ phase: "ready", url });
        }
        this.applyVisibility();
      },
    );
    wc.on("focus", () => {
      if (!this.computeVisible()) {
        this.applyVisibility();
      }
    });
    wc.on("did-start-loading", () => {
      if (!this.lastAllowedMainUrl || wc.getURL() !== this.lastAllowedMainUrl) {
        this.navReady = false;
        this.applyVisibility();
      }
    });
    wc.on("did-navigate", (_event: unknown, urlRaw?: unknown, httpResponseCodeRaw?: unknown) => {
      const url = typeof urlRaw === "string" ? urlRaw : wc.getURL();
      const httpResponseCode = typeof httpResponseCodeRaw === "number" ? httpResponseCodeRaw : 0;
      if (url.startsWith("chrome-error://") || url === "about:blank") {
        this.applyVisibility();
        return;
      }
      if (!isAllowedOfficialMainUrl(url)) {
        this.applyVisibility();
        return;
      }
      this.navHttpStatus = httpResponseCode;
      if (httpResponseCode >= 400) {
        this.navFailed = true;
        this.navReady = false;
        this.clearLoadTimer();
        this.applyVisibility();
        this.setState({
          phase: "unavailable",
          reason: `HTTP_${httpResponseCode}`.slice(0, 200),
          url,
        });
        return;
      }
      this.applyVisibility();
    });
    wc.on("dom-ready", () => {
      if (
        this.navFailed ||
        this.navHttpStatus >= 400 ||
        this.state.phase === "unavailable" ||
        this.state.phase === "crashed"
      ) {
        this.navReady = false;
      }
      try {
        if (this.embedCssNavSeq !== this.navSeq && typeof wc.insertCSS === "function") {
          this.embedCssNavSeq = this.navSeq;
          void Promise.resolve(
            wc.insertCSS(
              '[data-testid="embed-quota"][data-state="signed-out"]{display:none!important;}',
            ),
          ).catch(() => undefined);
        }
      } catch {
        // Embed polish CSS is optional.
      }
      this.applyVisibility();
    });
    wc.on("did-finish-load", () => {
      this.clearLoadTimer();
      if (this.loadTimedOut) {
        this.navReady = false;
        this.applyVisibility();
        return;
      }
      if (
        this.navFailed ||
        this.navHttpStatus >= 400 ||
        this.state.phase === "unavailable" ||
        this.state.phase === "crashed"
      ) {
        this.navReady = false;
        this.applyVisibility();
        return;
      }
      const url = wc.getURL();
      if (!isAllowedOfficialMainUrl(url)) {
        this.navReady = false;
        this.navFailed = true;
        this.applyVisibility();
        this.setState({ phase: "unavailable", reason: "MAIN_URL_BLOCKED", url });
        return;
      }
      this.lastAllowedMainUrl = url;
      this.navReady = true;
      void ses.clearCodeCaches({}).catch(() => undefined);
      this.applyVisibility();
      this.setState({ phase: "ready", url });
    });
    wc.on("did-fail-load", (...args: unknown[]) => {
      const details = args[1];
      // Electron signature: (event, errorCode, errorDescription, validatedURL, isMainFrame)
      const errorCode = typeof args[1] === "number" ? args[1] : 0;
      const errorDescription = typeof args[2] === "string" ? args[2] : "LOAD_FAILED";
      const isMainFrame = args[4] !== false;
      if (!isMainFrame || errorCode === -3) return;
      this.clearLoadTimer();
      this.navFailed = true;
      this.navReady = false;
      this.applyVisibility();
      this.setState({
        phase: "unavailable",
        reason: `LOAD_FAILED:${errorCode}:${errorDescription}`.slice(0, 200),
      });
      void details;
    });
    wc.on("render-process-gone", (_event: unknown, detailsRaw: unknown) => {
      const details = asRecord(detailsRaw);
      this.clearLoadTimer();
      this.navReady = false;
      this.pendingFocusRestore = false;
      this.applyVisibility();
      this.setState({
        phase: "crashed",
        reason: `RENDER_PROCESS_GONE:${String(details.reason ?? "unknown")}`.slice(0, 200),
      });
      void this.writeCrashSentinel(wc.getURL());
      void this.cleanupPartition();
    });
  }

  private handleMainFrameNavigation(event: unknown, url: string): void {
    const decision = classifyOfficialNavigation({
      event: "will-navigate",
      url,
      isMainFrame: true,
      previousUrl: this.view?.webContents.getURL() ?? null,
    });
    if (!decision.allowed) {
      eventPreventDefault(event);
      if (decision.kind === "external") this.deps.emitExternalLink(url);
      return;
    }
    const currentUrl = this.view?.webContents.getURL() ?? "";
    if (url !== currentUrl) {
      this.beginMainFrameNavigation();
    }
  }

  private clearLoadTimer(): void {
    if (this.loadTimer) {
      this.cancelSchedule(this.loadTimer);
      this.loadTimer = null;
    }
  }

  private clearMediaPauseTimer(): void {
    if (this.mediaPauseTimer) {
      this.cancelSchedule(this.mediaPauseTimer);
      this.mediaPauseTimer = null;
    }
  }

  async cleanupPartition(): Promise<void> {
    const ses = this.session;
    if (!ses) return;
    await ses.clearCache().catch(() => undefined);
    await ses.clearCodeCaches({}).catch(() => undefined);
    await ses.clearStorageData({ storages: [...CRASH_CLEANUP_STORAGES] }).catch(() => undefined);
  }

  async setBounds(bounds: OfficialViewBounds): Promise<void> {
    this.bounds = {
      x: Math.round(Number.isFinite(bounds.x) ? bounds.x : 0),
      y: Math.round(Number.isFinite(bounds.y) ? bounds.y : 0),
      width: Math.round(Number.isFinite(bounds.width) ? Math.max(0, bounds.width) : 0),
      height: Math.round(Number.isFinite(bounds.height) ? Math.max(0, bounds.height) : 0),
    };
    if (this.view) {
      try {
        this.view.setBounds(this.bounds);
      } catch {
        // Bounds updates can race with window teardown.
      }
    }
    this.applyVisibility();
  }

  async setHostState(input: OfficialViewSetHostStateInput): Promise<void> {
    this.routeActive = input.isOfficialEffectsRoute === true;
    this.openHostOverlayCount = Math.max(0, Math.trunc(input.openHostOverlayCount || 0));
    if (!this.routeActive) {
      this.pendingFocusRestore = false;
    }
    this.applyVisibility();
  }

  async focus(): Promise<void> {
    if (this.disposed) return;
    const view = this.view;
    if (!view || view.webContents.isDestroyed?.()) return;
    if (this.computeVisible()) {
      this.pendingFocusRestore = false;
      try {
        view.webContents.focus();
      } catch {
        // Focus can race with window teardown.
      }
      return;
    }
    if (
      this.routeActive &&
      this.navReady &&
      this.state.phase === "ready" &&
      this.bounds.width > 0 &&
      this.bounds.height > 0
    ) {
      this.pendingFocusRestore = true;
    }
  }

  private computeVisible(): boolean {
    if (!this.view || !this.initialized || this.disposed) return false;
    const win = this.deps.getMainWindow();
    if (!win || win.isDestroyed()) return false;
    return resolveOfficialViewVisibility({
      isOfficialEffectsRoute: this.routeActive,
      openHostOverlayCount: this.openHostOverlayCount,
      currentNavReady: this.navReady,
      containerRect: this.bounds,
    });
  }

  private applyVisibility(): void {
    const shouldShow = this.computeVisible();
    const wasVisible = this.visible;
    this.visible = shouldShow;
    if (!this.view) return;
    try {
      this.view.setBounds(this.bounds);
      this.view.setVisible?.(shouldShow);
    } catch {
      // ignore
    }
    if (shouldShow) {
      if (!wasVisible) {
        this.clearMediaPauseTimer();
        try {
          this.view.webContents.setAudioMuted(false);
        } catch {
          // ignore
        }
      }
      if (this.pendingFocusRestore) {
        this.pendingFocusRestore = false;
        const focusedView = this.view;
        try {
          focusedView.webContents.focus();
        } catch {
          // ignore
        }
        if (this.deferredFocusTimer) clearTimeout(this.deferredFocusTimer);
        this.deferredFocusTimer = setTimeout(() => {
          this.deferredFocusTimer = null;
          if (this.disposed || this.view !== focusedView || !this.computeVisible()) return;
          try {
            focusedView.webContents.focus();
          } catch {
            // ignore
          }
        }, 0);
        this.deferredFocusTimer.unref?.();
      }
      return;
    }
    if (wasVisible) {
      this.pauseMedia();
    }
    this.ensureHostFocusWhenHidden();
  }

  private ensureHostFocusWhenHidden(): void {
    const win = this.deps.getMainWindow();
    if (!win || win.isDestroyed()) return;
    if (typeof win.isFocused === "function" && !win.isFocused()) return;
    try {
      this.deps.focusHost();
    } catch {
      // ignore
    }
  }

  private pauseMedia(): void {
    this.clearMediaPauseTimer();
    if (!this.view) return;
    try {
      this.view.webContents.setAudioMuted(true);
    } catch {
      // ignore
    }
    try {
      void this.view.webContents
        .executeJavaScript(
          "(() => { for (const el of document.querySelectorAll('video, audio')) { try { el.pause(); } catch {} } })()",
        )
        .catch(() => undefined);
    } catch {
      // ignore
    }
  }

  async load(input: OfficialViewLoadInput): Promise<OfficialViewState> {
    if (this.disposed) return this.getStatus();
    await this.initialize();
    this.currentLocale = input.locale;
    this.currentSlug = input.slug && isKebabCaseSlug(input.slug) ? input.slug : null;
    return this.loadCurrentTarget();
  }

  private async loadCurrentTarget(): Promise<OfficialViewState> {
    const url = buildOfficialToolsUrl(this.currentLocale, {
      slug: this.currentSlug ?? undefined,
    });
    if (!isAllowedOfficialMainUrl(url)) {
      this.navReady = false;
      this.applyVisibility();
      this.setState({ phase: "unavailable", reason: "MAIN_URL_BLOCKED" });
      return this.getStatus();
    }
    const view = this.ensureView();
    this.beginMainFrameNavigation();
    this.navReady = false;
    this.lastAllowedMainUrl = url;
    this.applyVisibility();
    this.setState({ phase: "loading", url });
    await this.writeCrashSentinel(url);
    this.loadTimer = this.schedule(() => {
      this.loadTimer = null;
      if (this.state.phase !== "loading" || this.disposed) return;
      this.loadTimedOut = true;
      this.navReady = false;
      this.applyVisibility();
      this.setState({ phase: "unavailable", reason: "LOAD_TIMEOUT" });
    }, this.loadTimeoutMs);
    try {
      await view.webContents.loadURL(url);
    } catch (err) {
      this.clearLoadTimer();
      if (this.state.phase !== "unavailable" && this.state.phase !== "crashed") {
        this.navReady = false;
        this.applyVisibility();
        this.setState({
          phase: "unavailable",
          reason: `LOAD_FAILED:${err instanceof Error ? err.message : String(err)}`.slice(0, 200),
        });
      }
    }
    return this.getStatus();
  }

  async navigateHash(slug: string): Promise<void> {
    if (!isKebabCaseSlug(slug)) return;
    const url = buildOfficialToolsUrl(this.currentLocale, { slug });
    if (!isAllowedOfficialMainUrl(url)) return;
    this.currentSlug = slug;
    const view = this.view ?? (this.initialized ? this.ensureView() : null);
    if (!view) return;
    const current = view.webContents.getURL();
    if (isAllowedOfficialMainUrl(current) && current.startsWith(`${BOWER_OFFICIAL_ORIGIN}/tools`)) {
      this.lastAllowedMainUrl = url;
      try {
        await view.webContents.executeJavaScript(
          `window.location.hash = ${JSON.stringify(`#${slug}`)};`,
        );
      } catch {
        await view.webContents.loadURL(url).catch(() => undefined);
      }
      return;
    }
    this.beginMainFrameNavigation();
    this.navReady = false;
    this.lastAllowedMainUrl = url;
    this.applyVisibility();
    this.setState({ phase: "loading", url });
    await this.writeCrashSentinel(url);
    await view.webContents.loadURL(url).catch(() => undefined);
  }

  async retry(): Promise<OfficialViewState> {
    if (this.disposed) return this.getStatus();
    await this.initialize();
    await this.cleanupPartition();
    this.detachViewFromWindow();
    try {
      if (this.view && !this.view.webContents.isDestroyed?.()) {
        this.view.webContents.destroy?.();
      }
    } catch {
      // ignore teardown races
    }
    this.view = null;
    this.session = null;
    this.handlersAttached = false;
    this.attachedWindow = null;
    await this.removeCrashSentinel();
    return this.loadCurrentTarget();
  }

  async openExternal(url: string): Promise<void> {
    if (!isAllowedOfficialExternalUrl(url)) {
      throw new Error("EXTERNAL_URL_BLOCKED");
    }
    await this.deps.openExternal(url);
  }

  async clearSession(): Promise<OfficialViewState> {
    if (this.disposed) return this.getStatus();
    await this.initialize();
    const ses = this.session;
    if (ses) {
      await ses
        .clearStorageData({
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
        })
        .catch(() => undefined);
      await ses.clearCache().catch(() => undefined);
      await ses.clearCodeCaches({}).catch(() => undefined);
    }
    this.navReady = false;
    this.pendingFocusRestore = false;
    this.applyVisibility();
    return this.loadCurrentTarget();
  }

  async handleAlreadyRunningSentinelCleanup(): Promise<void> {
    await this.initialize();
    if (this.hadCrashSentinel) {
      await this.cleanupPartition();
      this.partitionCleanedBeforeFirstLoad = true;
      await this.removeCrashSentinel();
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.clearLoadTimer();
    this.clearMediaPauseTimer();
    if (this.deferredFocusTimer) {
      clearTimeout(this.deferredFocusTimer);
      this.deferredFocusTimer = null;
    }
    this.navReady = false;
    this.visible = false;
    this.pendingFocusRestore = false;
    try {
      this.view?.setVisible?.(false);
    } catch {
      // ignore
    }
    await this.cleanupPartition();
    await this.removeCrashSentinel();
    try {
      this.detachViewFromWindow();
    } catch {
      // ignore
    }
    try {
      if (this.view && !this.view.webContents.isDestroyed?.()) {
        this.view.webContents.destroy?.();
      }
    } catch {
      // ignore
    }
    this.view = null;
    this.session = null;
  }
}

export function isOfficialViewPhase(value: unknown): value is OfficialViewPhase {
  return (
    value === "idle" ||
    value === "loading" ||
    value === "ready" ||
    value === "unavailable" ||
    value === "crashed"
  );
}
