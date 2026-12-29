import path from "node:path";
import { shutdownThumbWorkerPool, VaultManager } from "@bower/core";
import {
  APP_THEME_BACKGROUND_COLORS,
  type AppThemePreference,
  type AppThemeState,
  BOWER_MEDIA_SCHEME,
  BOWER_SANDBOX_SCHEME,
  IPC_CHANNELS,
  resolveAppThemeState,
  type VaultEvent,
  type VaultSessionRef,
} from "@bower/shared";
import {
  app,
  BrowserWindow,
  Menu,
  nativeTheme,
  safeStorage,
  session,
  shell,
  WebContentsView,
} from "electron";
import { AiJobManager } from "./ai-job-manager.js";
import { bindWindowZoom, configureApplicationMenu } from "./application-menu.js";
import {
  extractAuthCallbackUrlsFromArgv,
  OAuthLoopbackManager,
  parseProtocolCallbackUrl,
  resolveConfiguredSupabaseOrigin,
} from "./auth-oauth.js";
import { createAuthStorage } from "./auth-storage.js";
import { bootstrapDesktopVault, DesktopStartupState } from "./bootstrap.js";
import { createElectronBridgeCredentialsStore } from "./bridge-credentials.js";
import { CatalogService } from "./catalog-service.js";
import { ExtensionBridgeServer } from "./extension-bridge.js";
import { registerIpcHandlers } from "./ipc-handlers.js";
import { defaultVideoPosterExtractor } from "./media-probe.js";
import { registerMediaProtocolHandler } from "./media-protocol.js";
import {
  OfficialEffectsViewController,
  type OfficialHostWindowLike,
  type OfficialSessionLike,
  type OfficialWebContentsViewLike,
} from "./official-view.js";
import { MainPerfTracker } from "./perf-diagnostics.js";
import { PreviewCompiler } from "./preview-compiler.js";
import {
  DeepLinkRouter,
  extractDeepLinksFromArgv,
  MainWindowLifecycleCoordinator,
  registerDeepLinkProtocol,
} from "./protocol.js";
import { createElectronSecretStore } from "./safe-storage.js";
import { installSandboxNetworkGuard, registerSandboxProtocolHandler } from "./sandbox-protocol.js";
import { registerDesktopSchemePrivileges } from "./scheme-privileges.js";
import {
  type AllowedRendererEntry,
  isAllowedNavigationUrl,
  resolveAllowedRendererEntry,
} from "./security.js";
import { AppSettingsStore } from "./settings-store.js";
import { loadStarterDemoImages } from "./starter-demo-loader.js";

registerDesktopSchemePrivileges();
registerDeepLinkProtocol(app);

const perfTracker = new MainPerfTracker();
const USER_DATA_DIR_OVERRIDE = process.env.BOWER_USER_DATA_DIR?.trim();
if (USER_DATA_DIR_OVERRIDE) {
  app.setPath("userData", path.resolve(USER_DATA_DIR_OVERRIDE));
}

const ALLOWED_ENTRY = resolveAllowedRendererEntry({
  isPackaged: app.isPackaged,
  devServerUrl: process.env.VITE_DEV_SERVER_URL,
  rendererIndexPath: path.resolve(__dirname, "../renderer/index.html"),
});
const SMOKE_EXIT_MS_RAW = process.env.BOWER_SMOKE_EXIT_MS?.trim();
const SMOKE_EXIT_MS =
  SMOKE_EXIT_MS_RAW && /^\d+$/.test(SMOKE_EXIT_MS_RAW) ? Number.parseInt(SMOKE_EXIT_MS_RAW, 10) : 0;

const vaultManager = new VaultManager({
  cacheRootOverride: process.env.BOWER_CACHE_DIR?.trim() || undefined,
});
vaultManager.setVideoPosterExtractor(defaultVideoPosterExtractor);
const deepLinkRouter = new DeepLinkRouter();
let aiJobManager: AiJobManager | null = null;
let extensionBridge: ExtensionBridgeServer | null = null;
let catalogService: CatalogService | null = null;
let officialEffectsViewController: OfficialEffectsViewController | null = null;
let currentThemePreference: AppThemePreference = "dark";
let currentThemeState: AppThemeState = {
  theme: "dark",
  resolvedTheme: "dark",
  backgroundColor: APP_THEME_BACKGROUND_COLORS.dark,
};
let firstPaintReady = false;
let onFirstPaintReady: (() => void) | null = null;

for (const initialDeepLink of extractDeepLinksFromArgv(process.argv)) {
  deepLinkRouter.enqueue(initialDeepLink);
}

function resolveDefaultVaultDir(): string {
  const override = process.env.BOWER_VAULT_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(app.getPath("documents"), "BowerVault");
}

function buildContentSecurityPolicy(allowedEntry: AllowedRendererEntry): string {
  const connectSources = ["'self'", "https://*.supabase.co", "wss://*.supabase.co"];
  const scriptSources = ["'self'"];
  const configuredSupabaseOrigin = resolveConfiguredSupabaseOrigin(process.env.VITE_SUPABASE_URL);
  if (configuredSupabaseOrigin) {
    connectSources.push(configuredSupabaseOrigin);
    try {
      const parsed = new URL(configuredSupabaseOrigin);
      connectSources.push(`wss://${parsed.host}`);
    } catch {
      // Ignore malformed configured origin.
    }
  }
  if (allowedEntry.kind === "dev") {
    try {
      const parsed = new URL(allowedEntry.origin);
      connectSources.push(parsed.origin, `ws://${parsed.host}`);
      // Vite React Refresh uses inline preamble in dev mode only.
      scriptSources.push("'unsafe-inline'");
    } catch {
      // Ignore malformed dev server URL.
    }
  }
  const uniqueConnectSources = [...new Set(connectSources)];

  return [
    "default-src 'self'",
    `script-src ${scriptSources.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' ${BOWER_MEDIA_SCHEME}: data: blob:`,
    `media-src 'self' ${BOWER_MEDIA_SCHEME}: blob:`,
    "font-src 'self' data:",
    `connect-src ${uniqueConnectSources.join(" ")}`,
    `frame-src 'self' ${BOWER_SANDBOX_SCHEME}:`,
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

function installSecurityPolicies(allowedEntry: AllowedRendererEntry): void {
  const csp = buildContentSecurityPolicy(allowedEntry);
  session.defaultSession.webRequest.onHeadersReceived(
    { urls: ["http://*/*", "https://*/*", "file://*/*"] },
    (details, callback) => {
      if (details.resourceType !== "mainFrame" && details.resourceType !== "subFrame") {
        callback({});
        return;
      }
      const responseHeaders = {
        ...details.responseHeaders,
        "Content-Security-Policy": [csp],
      };
      callback({ responseHeaders });
    },
  );
}

function resolveWindowIconPath(): string {
  const iconFile = process.platform === "win32" ? "icon.ico" : "icon.png";
  if (app.isPackaged) {
    return path.join(process.resourcesPath, iconFile);
  }
  return path.resolve(__dirname, "../../resources", iconFile);
}

function createMainWindow(): BrowserWindow {
  const preloadPath = path.resolve(__dirname, "../preload/index.cjs");
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: currentThemeState.backgroundColor,
    title: "Bower",
    icon: resolveWindowIconPath(),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });
  bindWindowZoom(process.platform, win.webContents);
  perfTracker.markWindowCreated();

  let revealed = false;
  let revealFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  const revealWindow = () => {
    if (revealed) {
      return;
    }
    revealed = true;
    if (revealFallbackTimer) {
      clearTimeout(revealFallbackTimer);
      revealFallbackTimer = null;
    }
    perfTracker.markReadyToShow();
    firstPaintReady = true;
    if (!win.isDestroyed() && SMOKE_EXIT_MS <= 0) {
      win.show();
    }
    onFirstPaintReady?.();
  };

  win.once("ready-to-show", revealWindow);
  revealFallbackTimer = setTimeout(revealWindow, 1500);
  revealFallbackTimer.unref?.();
  win.once("closed", () => {
    if (revealFallbackTimer) {
      clearTimeout(revealFallbackTimer);
      revealFallbackTimer = null;
    }
  });

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, targetUrl) => {
    if (!isAllowedNavigationUrl(targetUrl, ALLOWED_ENTRY)) {
      event.preventDefault();
    }
  });

  const smokeConsoleErrors: Array<{
    level: string;
    message: string;
    line: number;
    sourceId: string;
  }> = [];
  const smokeLoadFailures: Array<{
    errorCode: number;
    errorDescription: string;
    validatedURL: string;
  }> = [];
  if (SMOKE_EXIT_MS > 0) {
    win.webContents.on("console-message", (details) => {
      if (
        details.level === "error" ||
        details.level === "warning" ||
        /Content Security Policy|CSP/i.test(details.message)
      ) {
        smokeConsoleErrors.push({
          level: details.level,
          message: details.message,
          line: details.lineNumber,
          sourceId: details.sourceId,
        });
      }
    });
    win.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
      smokeLoadFailures.push({ errorCode, errorDescription, validatedURL });
    });
  }

  win.webContents.on("did-start-loading", () => {
    deepLinkRouter.resetReadiness(win.webContents);
  });

  win.webContents.on("did-finish-load", () => {
    perfTracker.markDidFinishLoad();
    deepLinkRouter.markDidFinishLoad(win.webContents);
    if (SMOKE_EXIT_MS > 0) {
      setTimeout(() => {
        let vaultSummary: {
          isOpen: boolean;
          counts: { inspirations: number; boards: number; tastes: number; components: number };
        } = {
          isOpen: false,
          counts: { inspirations: 0, boards: 0, tastes: 0, components: 0 },
        };
        try {
          const status = vaultManager.getStatus();
          vaultSummary = {
            isOpen: status.isOpen,
            counts: status.counts,
          };
        } catch (err) {
          console.error("[Bower] Smoke vault status diagnostic failed:", err);
        }
        console.info(
          "[Bower] smoke diagnostics:",
          JSON.stringify({
            theme: currentThemeState,
            perf: perfTracker.getDiagnostics(vaultManager.getThumbCacheStats()),
            vault: vaultSummary,
            consoleErrors: smokeConsoleErrors,
            loadFailures: smokeLoadFailures,
          }),
        );
        app.quit();
      }, SMOKE_EXIT_MS);
    }
  });

  if (ALLOWED_ENTRY.kind === "dev") {
    void win.loadURL(ALLOWED_ENTRY.url);
  } else {
    void win.loadFile(ALLOWED_ENTRY.filePath);
  }

  return win;
}

const windowLifecycle = new MainWindowLifecycleCoordinator<BrowserWindow>({
  deepLinkRouter,
  createWindow: createMainWindow,
});

const authOAuthManager = new OAuthLoopbackManager({
  onFocusWindow: () => {
    const activeWin = windowLifecycle.getMainWindow();
    if (!activeWin || activeWin.isDestroyed()) {
      return;
    }
    if (activeWin.isMinimized()) {
      activeWin.restore();
    }
    activeWin.focus();
  },
});
app.on("before-quit", () => {
  authOAuthManager.dispose();
});
for (const initialAuthCallbackUrl of extractAuthCallbackUrlsFromArgv(process.argv)) {
  authOAuthManager.handleProtocolCallbackUrl(initialAuthCallbackUrl);
}

const singleInstanceLock = app.requestSingleInstanceLock();

app.on("open-url", (event, url) => {
  event.preventDefault();
  if (!singleInstanceLock) {
    return;
  }
  if (parseProtocolCallbackUrl(url)) {
    authOAuthManager.handleProtocolCallbackUrl(url);
    return;
  }
  windowLifecycle.handleOpenUrl(url);
});

if (!singleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    for (const callbackUrl of extractAuthCallbackUrlsFromArgv(argv)) {
      authOAuthManager.handleProtocolCallbackUrl(callbackUrl);
    }
    windowLifecycle.handleSecondInstance(argv);
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  let shutdownStarted = false;
  let shutdownCompleted = false;

  async function performGracefulShutdown(): Promise<void> {
    try {
      await officialEffectsViewController?.dispose();
    } catch (err) {
      console.error("[Bower] Failed to dispose official effects view during shutdown:", err);
    }
    try {
      if (extensionBridge) {
        extensionBridge.forceCloseSync();
        await extensionBridge.stop();
      }
    } catch (err) {
      console.error("[Bower] Failed to stop extension bridge during shutdown:", err);
    }
    try {
      aiJobManager?.dispose();
    } catch (err) {
      console.error("[Bower] Failed to dispose AI job manager during shutdown:", err);
    }
    try {
      await vaultManager.close();
    } catch (err) {
      console.error("[Bower] Failed to close vault manager during shutdown:", err);
    }
    try {
      await shutdownThumbWorkerPool({ permanent: true });
    } catch (err) {
      console.error("[Bower] Failed to shutdown thumbnail worker pool during shutdown:", err);
    }
  }

  app.on("before-quit", (event) => {
    if (shutdownCompleted) {
      return;
    }
    event.preventDefault();
    if (shutdownStarted) {
      return;
    }
    shutdownStarted = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, 3000);
      timer.unref?.();
    });
    void Promise.race([performGracefulShutdown(), timeout]).finally(() => {
      if (timer) {
        clearTimeout(timer);
      }
      shutdownCompleted = true;
      app.quit();
    });
  });

  app.whenReady().then(async () => {
    perfTracker.markWhenReady();
    configureApplicationMenu(process.platform, Menu);
    registerDeepLinkProtocol(app);
    installSecurityPolicies(ALLOWED_ENTRY);

    const userDataDir = app.getPath("userData");
    const authStorage = createAuthStorage({ userDataDir, safeStorage });
    const configuredSupabaseOrigin = resolveConfiguredSupabaseOrigin(process.env.VITE_SUPABASE_URL);
    const defaultVaultDir = resolveDefaultVaultDir();
    const createStores = (guardVaultDir: string | undefined) => ({
      settingsStore: new AppSettingsStore(userDataDir, guardVaultDir),
      secretStore: createElectronSecretStore(userDataDir, guardVaultDir),
      bridgeCredentialsStore: createElectronBridgeCredentialsStore(userDataDir, guardVaultDir),
    });
    let stores: ReturnType<typeof createStores>;
    try {
      stores = createStores(defaultVaultDir);
    } catch {
      stores = createStores(undefined);
    }
    const { settingsStore, secretStore, bridgeCredentialsStore } = stores;
    const startupState = new DesktopStartupState();
    const forbiddenDirs = [
      userDataDir,
      secretStore.credentialsDir,
      bridgeCredentialsStore.credentialsDir,
    ];
    vaultManager.setForbiddenDirs(forbiddenDirs);

    currentThemePreference = await settingsStore.getTheme().catch(() => "dark" as const);
    if (nativeTheme) {
      nativeTheme.themeSource = currentThemePreference;
    }
    currentThemeState = resolveAppThemeState(
      currentThemePreference,
      Boolean(nativeTheme?.shouldUseDarkColors),
    );

    nativeTheme?.on?.("updated", () => {
      currentThemeState = resolveAppThemeState(
        currentThemePreference,
        Boolean(nativeTheme.shouldUseDarkColors),
      );
      const activeWin = windowLifecycle.getMainWindow();
      if (activeWin && !activeWin.isDestroyed()) {
        activeWin.setBackgroundColor(currentThemeState.backgroundColor);
      }
    });

    const updateAllGuards = (committedVaultDir: string): void => {
      secretStore.setVaultDirGuard(committedVaultDir);
      settingsStore.setVaultDirGuard(committedVaultDir);
      bridgeCredentialsStore.setVaultDirGuard(committedVaultDir);
    };

    const loadDemoImages = () =>
      loadStarterDemoImages({
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        devBaseDir: __dirname,
      });

    const broadcastVaultEvent = (vaultEvent: VaultEvent): void => {
      const activeWin = windowLifecycle.getMainWindow();
      if (activeWin && !activeWin.isDestroyed()) {
        activeWin.webContents.send(IPC_CHANNELS.events.vaultEvent, vaultEvent);
      }
    };
    vaultManager.onVaultEvent(broadcastVaultEvent);

    const previewCompiler = new PreviewCompiler({
      vaultManager,
      assetsDir: path.join(__dirname, "sandbox-assets"),
    });

    aiJobManager = new AiJobManager({
      vaultManager,
      settingsStore,
      secretStore,
      onVaultEvent: broadcastVaultEvent,
      previewCompiler,
    });

    extensionBridge = new ExtensionBridgeServer({
      vaultManager,
      settingsStore,
      credentialsStore: bridgeCredentialsStore,
      appVersion: app.getVersion(),
      onVaultEvent: broadcastVaultEvent,
    });

    let bootstrapSettled = false;
    let deferredDemoStarted = false;
    const maybeSeedDeferredStarterDemo = () => {
      if (deferredDemoStarted || !firstPaintReady || !bootstrapSettled || shutdownStarted) {
        return;
      }
      let status: ReturnType<VaultManager["getStatus"]>;
      try {
        status = vaultManager.getStatus();
      } catch (err) {
        console.error("[Bower] Deferred starter demo status check failed:", err);
        return;
      }
      if (
        !status.isOpen ||
        !status.vaultInstanceKey ||
        status.manifest?.starterDemoSeeded === true ||
        vaultManager.hasNonDemoContent()
      ) {
        return;
      }
      const expectedSession: VaultSessionRef = {
        vaultInstanceKey: status.vaultInstanceKey,
        vaultEpoch: status.vaultEpoch,
      };
      deferredDemoStarted = true;
      setImmediate(() => {
        if (shutdownStarted) {
          return;
        }
        void loadDemoImages()
          .then((demoImages) =>
            vaultManager.seedDeferredStarterDemoIfNeeded(expectedSession, { demoImages }),
          )
          .catch((err) => {
            console.error("[Bower] Deferred starter demo seeding failed:", err);
          });
      });
    };
    onFirstPaintReady = maybeSeedDeferredStarterDemo;

    const bootstrapPromise = bootstrapDesktopVault({
      vaultManager,
      secretStore,
      startupState,
      defaultVaultDir,
      name: "Bower Vault",
      forbiddenDirs,
      seedStarterDemo: true,
      deferStarterDemo: true,
      onVaultCommitted: updateAllGuards,
    }).finally(() => {
      bootstrapSettled = true;
      perfTracker.markVaultReady();
      maybeSeedDeferredStarterDemo();
    });

    const extensionBridgeStartPromise = extensionBridge.start().catch((err) => {
      console.error("[Bower] Failed to start extension bridge server:", err);
    });

    registerMediaProtocolHandler(vaultManager, {
      perfTracker,
      waitForBootstrap: () => bootstrapPromise,
    });

    registerSandboxProtocolHandler({
      resolvePreviewRoot: () => previewCompiler.getPreviewRoot(),
      allowedEntry: ALLOWED_ENTRY,
      waitForBootstrap: () => bootstrapPromise,
    });
    installSandboxNetworkGuard(session.defaultSession);

    const sendToMainRenderer = (channel: string, payload?: unknown): void => {
      const activeWin = windowLifecycle.getMainWindow();
      if (!activeWin || activeWin.isDestroyed()) return;
      if (payload === undefined) {
        activeWin.webContents.send(channel);
      } else {
        activeWin.webContents.send(channel, payload);
      }
    };

    catalogService = new CatalogService({
      onStatusChange: (status) => sendToMainRenderer(IPC_CHANNELS.catalog.statusChanged, status),
    });
    await catalogService.initialize().catch((err) => {
      console.error("[Bower] Failed to initialize catalog cache service:", err);
    });
    catalogService.scheduleStartupRefresh();

    officialEffectsViewController = new OfficialEffectsViewController({
      getUserDataDir: () => app.getPath("userData"),
      getMainWindow: () =>
        (windowLifecycle.getMainWindow() as unknown as OfficialHostWindowLike | null) ?? null,
      getSession: (partition, options) =>
        session.fromPartition(partition, {
          cache: options?.cache ?? false,
        }) as unknown as OfficialSessionLike,
      createView: (options) =>
        new WebContentsView(options as never) as unknown as OfficialWebContentsViewLike,
      focusHost: () => {
        const activeWin = windowLifecycle.getMainWindow();
        if (activeWin && !activeWin.isDestroyed()) {
          activeWin.webContents.focus();
        }
      },
      emitState: (state) => sendToMainRenderer(IPC_CHANNELS.officialView.stateChanged, state),
      emitPaletteRequested: () => sendToMainRenderer(IPC_CHANNELS.officialView.paletteRequested),
      emitExternalLink: (url) =>
        sendToMainRenderer(IPC_CHANNELS.officialView.externalLink, { url }),
      openExternal: async (url) => {
        await shell.openExternal(url);
      },
    });
    await officialEffectsViewController.initialize().catch((err) => {
      console.error("[Bower] Failed to initialize official effects view:", err);
    });

    registerIpcHandlers({
      vaultManager,
      secretStore,
      startupState,
      getMainWindow: () => windowLifecycle.getMainWindow(),
      allowedEntry: ALLOWED_ENTRY,
      deepLinkRouter,
      settingsStore,
      bridgeCredentialsStore,
      aiJobManager,
      extensionBridge,
      loadDemoImages,
      previewCompiler,
      waitForBootstrap: () => bootstrapPromise,
      waitForExtensionBridge: () => extensionBridgeStartPromise,
      perfTracker,
      authStorage,
      oauthManager: authOAuthManager,
      configuredSupabaseOrigin,
      catalogService,
      officialEffectsViewController,
      onThemeUpdated: (nextState) => {
        currentThemePreference = nextState.theme;
        currentThemeState = nextState;
      },
    });

    windowLifecycle.markBootstrapComplete();

    app.on("activate", () => {
      windowLifecycle.handleActivate();
    });
  });
}
