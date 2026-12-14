import path from "node:path";
import { parseBowerDeepLink } from "@bower/core";
import { BOWER_DEEP_LINK_SCHEME, type BowerDeepLink, IPC_CHANNELS } from "@bower/shared";
import type { App, BrowserWindow } from "electron";

export interface ManagedWindowLike {
  isDestroyed(): boolean;
  on?(event: "closed", listener: () => void): unknown;
  isMinimized?(): boolean;
  restore?(): void;
  focus?(): void;
  webContents: {
    send(channel: string, ...args: unknown[]): void;
  };
}

export const MAX_DEEP_LINK_QUEUE_SIZE = 32;

export function registerDeepLinkProtocol(app: App): void {
  if (process.defaultApp) {
    if (process.argv.length >= 2 && process.argv[1]) {
      app.setAsDefaultProtocolClient(BOWER_DEEP_LINK_SCHEME, process.execPath, [
        path.resolve(process.argv[1]),
      ]);
    }
    return;
  }
  app.setAsDefaultProtocolClient(BOWER_DEEP_LINK_SCHEME);
}

export function extractDeepLinksFromArgv(argv: readonly string[]): string[] {
  const prefix = `${BOWER_DEEP_LINK_SCHEME}://`;
  const links: string[] = [];
  for (const arg of argv) {
    if (arg.toLowerCase().startsWith(prefix)) {
      links.push(arg);
    }
  }
  return links;
}

export function extractDeepLinkFromArgv(argv: readonly string[]): string | null {
  return extractDeepLinksFromArgv(argv)[0] ?? null;
}

/**
 * Bounded FIFO queue (capacity 32) buffering incoming `bower://` deep links until both
 * `did-finish-load` AND renderer handshake `IPC_CHANNELS.app.signalDeepLinkReady` complete.
 */
export class DeepLinkRouter {
  private readonly maxQueueSize: number;
  private readonly queue: BowerDeepLink[] = [];
  private mainWindow: ManagedWindowLike | null = null;
  private attachedWebContents: unknown | null = null;
  private pageLoaded = false;
  private handshakeReady = false;

  constructor(options?: { maxQueueSize?: number }) {
    this.maxQueueSize = options?.maxQueueSize ?? MAX_DEEP_LINK_QUEUE_SIZE;
  }

  attachWindow(win: ManagedWindowLike): void {
    this.mainWindow = win;
    this.attachedWebContents = win.webContents;
    this.pageLoaded = false;
    this.handshakeReady = false;
    win.on?.("closed", () => {
      if (this.mainWindow === win) {
        this.mainWindow = null;
        this.attachedWebContents = null;
        this.pageLoaded = false;
        this.handshakeReady = false;
      }
    });
  }

  resetReadiness(sender?: unknown): void {
    if (sender !== undefined && sender !== this.attachedWebContents) {
      return;
    }
    this.pageLoaded = false;
    this.handshakeReady = false;
  }

  markDidFinishLoad(sender?: unknown): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      return;
    }
    if (sender !== undefined && sender !== this.attachedWebContents) {
      return;
    }
    this.pageLoaded = true;
    this.flush();
  }

  markHandshakeReady(sender?: unknown): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      return;
    }
    if (sender !== undefined && sender !== this.attachedWebContents) {
      return;
    }
    this.handshakeReady = true;
    this.flush();
  }

  isReadyToDispatch(): boolean {
    return Boolean(
      this.mainWindow && !this.mainWindow.isDestroyed() && this.pageLoaded && this.handshakeReady,
    );
  }

  getPendingCount(): number {
    return this.queue.length;
  }

  focusMainWindow(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      return;
    }
    if (typeof this.mainWindow.isMinimized === "function" && this.mainWindow.isMinimized()) {
      this.mainWindow.restore?.();
    }
    this.mainWindow.focus?.();
  }

  enqueue(rawUrl: string): boolean {
    let parsed: BowerDeepLink;
    try {
      parsed = parseBowerDeepLink(rawUrl);
    } catch {
      return false;
    }

    if (parsed.action === "pair") {
      this.focusMainWindow();
    }

    if (this.isReadyToDispatch()) {
      this.flush();
      this.sendParsedLink(parsed);
      return true;
    }

    if (this.queue.length >= this.maxQueueSize) {
      this.queue.shift();
    }
    this.queue.push(parsed);
    return true;
  }

  private flush(): void {
    if (!this.isReadyToDispatch() || this.queue.length === 0) {
      return;
    }
    const pending = this.queue.splice(0, this.queue.length);
    if (pending.some((item) => item.action === "pair")) {
      this.focusMainWindow();
    }
    for (const link of pending) {
      this.sendParsedLink(link);
    }
  }

  private sendParsedLink(link: BowerDeepLink): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      if (this.queue.length >= this.maxQueueSize) {
        this.queue.shift();
      }
      this.queue.push(link);
      return;
    }
    this.mainWindow.webContents.send(IPC_CHANNELS.app.deepLink, link);
  }
}

/**
 * Ensures single-window creation after bootstrap/IPC registration completes while buffering
 * early `open-url` / `second-instance` deep links without spawning duplicate windows.
 */
export class MainWindowLifecycleCoordinator<TWindow extends ManagedWindowLike = BrowserWindow> {
  private readonly deepLinkRouter: DeepLinkRouter;
  private readonly createWindow: () => TWindow;
  private bootstrapCompleted = false;
  private mainWindow: TWindow | null = null;

  constructor(options: {
    deepLinkRouter: DeepLinkRouter;
    createWindow: () => TWindow;
  }) {
    this.deepLinkRouter = options.deepLinkRouter;
    this.createWindow = options.createWindow;
  }

  isBootstrapComplete(): boolean {
    return this.bootstrapCompleted;
  }

  getMainWindow(): TWindow | null {
    return this.mainWindow && !this.mainWindow.isDestroyed() ? this.mainWindow : null;
  }

  ensureMainWindow(): TWindow {
    const existing = this.getMainWindow();
    if (existing) {
      return existing;
    }
    const win = this.createWindow();
    this.mainWindow = win;
    this.deepLinkRouter.attachWindow(win);
    win.on?.("closed", () => {
      if (this.mainWindow === win) {
        this.mainWindow = null;
      }
    });
    return win;
  }

  markBootstrapComplete(): TWindow {
    this.bootstrapCompleted = true;
    return this.ensureMainWindow();
  }

  handleOpenUrl(url: string): void {
    this.deepLinkRouter.enqueue(url);
    const existing = this.getMainWindow();
    if (existing) {
      this.deepLinkRouter.focusMainWindow();
      return;
    }
    if (this.bootstrapCompleted) {
      this.ensureMainWindow();
    }
  }

  handleSecondInstance(argv: readonly string[]): void {
    for (const deepLink of extractDeepLinksFromArgv(argv)) {
      this.deepLinkRouter.enqueue(deepLink);
    }
    const existing = this.getMainWindow();
    if (existing) {
      this.deepLinkRouter.focusMainWindow();
      return;
    }
    if (this.bootstrapCompleted) {
      this.ensureMainWindow();
    }
  }

  handleActivate(): void {
    if (this.bootstrapCompleted) {
      this.ensureMainWindow();
    }
  }
}
