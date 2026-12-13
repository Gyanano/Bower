import path from "node:path";
import { VaultManager } from "@bower/core";
import { BOWER_MEDIA_SCHEME } from "@bower/shared";
import { app, BrowserWindow, session } from "electron";
import { registerIpcHandlers } from "./ipc-handlers.js";
import { registerMediaProtocolHandler, registerMediaSchemePrivileges } from "./media-protocol.js";
import { DeepLinkRouter, extractDeepLinkFromArgv, registerDeepLinkProtocol } from "./protocol.js";
import { createElectronSecretStore } from "./safe-storage.js";

registerMediaSchemePrivileges();

const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL?.trim() || undefined;
const SMOKE_EXIT_MS_RAW = process.env.BOWER_SMOKE_EXIT_MS?.trim();
const SMOKE_EXIT_MS =
  SMOKE_EXIT_MS_RAW && /^\d+$/.test(SMOKE_EXIT_MS_RAW) ? Number.parseInt(SMOKE_EXIT_MS_RAW, 10) : 0;

const vaultManager = new VaultManager({
  cacheRootOverride: process.env.BOWER_CACHE_DIR?.trim() || undefined,
});
const deepLinkRouter = new DeepLinkRouter();
let mainWindow: BrowserWindow | null = null;

const initialDeepLink = extractDeepLinkFromArgv(process.argv);
if (initialDeepLink) {
  deepLinkRouter.enqueue(initialDeepLink);
}

function resolveDefaultVaultDir(): string {
  const override = process.env.BOWER_VAULT_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(app.getPath("documents"), "BowerVault");
}

function buildContentSecurityPolicy(devServerUrl?: string): string {
  const connectSources = ["'self'"];
  const scriptSources = ["'self'"];
  if (devServerUrl) {
    try {
      const parsed = new URL(devServerUrl);
      connectSources.push(parsed.origin, `ws://${parsed.host}`);
      // Vite React Refresh uses inline preamble in dev mode only.
      scriptSources.push("'unsafe-inline'");
    } catch {
      // Ignore malformed dev server URL.
    }
  }

  return [
    "default-src 'self'",
    `script-src ${scriptSources.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' ${BOWER_MEDIA_SCHEME}: data: blob:`,
    "font-src 'self' data:",
    `connect-src ${connectSources.join(" ")}`,
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

function installSecurityPolicies(devServerUrl?: string): void {
  const csp = buildContentSecurityPolicy(devServerUrl);
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = {
      ...details.responseHeaders,
      "Content-Security-Policy": [csp],
    };
    callback({ responseHeaders });
  });
}

function createMainWindow(): BrowserWindow {
  const preloadPath = path.resolve(__dirname, "../preload/index.cjs");
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    show: SMOKE_EXIT_MS <= 0,
    title: "Bower",
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });

  deepLinkRouter.attachWindow(win);

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, targetUrl) => {
    const allowedDevOrigin = DEV_SERVER_URL ? new URL(DEV_SERVER_URL).origin : null;
    const isAllowed =
      targetUrl.startsWith("file://") ||
      (allowedDevOrigin !== null && targetUrl.startsWith(allowedDevOrigin));
    if (!isAllowed) {
      event.preventDefault();
    }
  });

  win.webContents.on("did-finish-load", () => {
    deepLinkRouter.markRendererReady();
    if (SMOKE_EXIT_MS > 0) {
      setTimeout(() => {
        app.quit();
      }, SMOKE_EXIT_MS);
    }
  });

  win.on("closed", () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  if (DEV_SERVER_URL) {
    void win.loadURL(DEV_SERVER_URL);
  } else {
    void win.loadFile(path.resolve(__dirname, "../renderer/index.html"));
  }

  mainWindow = win;
  return win;
}

const singleInstanceLock = app.requestSingleInstanceLock();
if (!singleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    const deepLink = extractDeepLinkFromArgv(argv);
    if (deepLink) {
      deepLinkRouter.enqueue(deepLink);
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });

  app.on("open-url", (event, url) => {
    event.preventDefault();
    deepLinkRouter.enqueue(url);
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  app.on("before-quit", () => {
    vaultManager.close();
  });

  app.whenReady().then(async () => {
    registerDeepLinkProtocol(app);
    installSecurityPolicies(DEV_SERVER_URL);

    const vaultDir = resolveDefaultVaultDir();
    await vaultManager.open(vaultDir, {
      createIfMissing: true,
      name: "Bower Vault",
    });

    const secretStore = createElectronSecretStore(app.getPath("userData"), vaultDir);
    registerMediaProtocolHandler(vaultManager);
    registerIpcHandlers({
      vaultManager,
      secretStore,
      getMainWindow: () => mainWindow,
      devServerUrl: DEV_SERVER_URL,
    });

    createMainWindow();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
      }
    });
  });
}
