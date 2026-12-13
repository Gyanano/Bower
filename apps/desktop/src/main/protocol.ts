import path from "node:path";
import { parseBowerDeepLink } from "@bower/core";
import { BOWER_DEEP_LINK_SCHEME, type BowerDeepLink, IPC_CHANNELS } from "@bower/shared";
import type { App, BrowserWindow } from "electron";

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
  private mainWindow: BrowserWindow | null = null;
  private pageLoaded = false;
  private handshakeReady = false;

  constructor(options?: { maxQueueSize?: number }) {
    this.maxQueueSize = options?.maxQueueSize ?? MAX_DEEP_LINK_QUEUE_SIZE;
  }

  attachWindow(win: BrowserWindow): void {
    this.mainWindow = win;
    this.pageLoaded = false;
    this.handshakeReady = false;
    win.on("closed", () => {
      if (this.mainWindow === win) {
        this.mainWindow = null;
        this.pageLoaded = false;
        this.handshakeReady = false;
      }
    });
  }

  resetReadiness(): void {
    this.pageLoaded = false;
    this.handshakeReady = false;
  }

  markDidFinishLoad(): void {
    this.pageLoaded = true;
    this.flush();
  }

  markHandshakeReady(): void {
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
