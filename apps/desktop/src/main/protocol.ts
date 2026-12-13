import path from "node:path";
import { parseBowerDeepLink } from "@bower/core";
import { BOWER_DEEP_LINK_SCHEME, type BowerDeepLink, IPC_CHANNELS } from "@bower/shared";
import type { App, BrowserWindow } from "electron";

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

export function extractDeepLinkFromArgv(argv: readonly string[]): string | null {
  const prefix = `${BOWER_DEEP_LINK_SCHEME}://`;
  for (const arg of argv) {
    if (arg.toLowerCase().startsWith(prefix)) {
      return arg;
    }
  }
  return null;
}

/**
 * Buffers incoming `bower://` URLs until the renderer finishes loading, then forwards parsed links.
 */
export class DeepLinkRouter {
  private mainWindow: BrowserWindow | null = null;
  private rendererReady = false;
  private pendingUrl: string | null = null;

  attachWindow(win: BrowserWindow): void {
    this.mainWindow = win;
    this.rendererReady = false;
    win.on("closed", () => {
      if (this.mainWindow === win) {
        this.mainWindow = null;
        this.rendererReady = false;
      }
    });
  }

  markRendererReady(): void {
    this.rendererReady = true;
    if (this.pendingUrl) {
      const next = this.pendingUrl;
      this.pendingUrl = null;
      this.dispatch(next);
    }
  }

  enqueue(rawUrl: string): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed() || !this.rendererReady) {
      this.pendingUrl = rawUrl;
      return;
    }
    this.dispatch(rawUrl);
  }

  private dispatch(rawUrl: string): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      this.pendingUrl = rawUrl;
      return;
    }
    let parsed: BowerDeepLink;
    try {
      parsed = parseBowerDeepLink(rawUrl);
    } catch {
      return;
    }
    this.mainWindow.webContents.send(IPC_CHANNELS.app.deepLink, parsed);
  }
}
