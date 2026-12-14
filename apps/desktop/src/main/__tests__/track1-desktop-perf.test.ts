import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  EncryptedFileSecretStore,
  type SecretCipher,
  shutdownThumbWorkerPool,
  VaultManager,
} from "@bower/core";
import {
  APP_THEME_BACKGROUND_COLORS,
  type AppThemeState,
  type InspirationListPageOutput,
  IPC_CHANNELS,
  type IpcResult,
  type PerfDiagnostics,
  THUMB_SIZES,
} from "@bower/shared";
import sharp from "sharp";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { DesktopStartupState } from "../bootstrap.js";
import { registerIpcHandlers } from "../ipc-handlers.js";
import { registerMediaProtocolHandler } from "../media-protocol.js";
import { estimatePayloadBytes, MainPerfTracker } from "../perf-diagnostics.js";
import {
  clearTrustedIpcFrameCache,
  isTrustedIpcEvent,
  resolveAllowedRendererEntry,
} from "../security.js";
import { AppSettingsStore } from "../settings-store.js";

const mockElectronState = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
  mediaHandler: null as null | ((request: Request) => Promise<Response>),
  nativeTheme: {
    themeSource: "system" as "light" | "dark" | "system",
    shouldUseDarkColors: false,
  },
}));

vi.mock("electron", () => ({
  app: {
    getName: () => "Bower",
    getVersion: () => "3.0.0-test",
    isPackaged: true,
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
  },
  ipcMain: {
    handle: (
      channel: string,
      handler: (event: unknown, ...args: unknown[]) => Promise<unknown>,
    ) => {
      mockElectronState.handlers.set(channel, handler);
    },
  },
  nativeTheme: mockElectronState.nativeTheme,
  protocol: {
    registerSchemesAsPrivileged: () => undefined,
    handle: (_scheme: string, handler: (request: Request) => Promise<Response>) => {
      mockElectronState.mediaHandler = handler;
    },
  },
  shell: {
    openExternal: async () => undefined,
  },
}));

function createMockCipher(): SecretCipher {
  return {
    isAvailable: () => true,
    encrypt: (plaintext: string) => Buffer.from(`enc:${plaintext}`, "utf8").toString("base64"),
    decrypt: (ciphertext: string) => {
      const decoded = Buffer.from(ciphertext, "utf8").toString("utf8");
      return Buffer.from(decoded, "base64").toString("utf8").replace(/^enc:/, "");
    },
  };
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

const tempDirs: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  mockElectronState.handlers.clear();
  mockElectronState.mediaHandler = null;
  mockElectronState.nativeTheme.themeSource = "system";
  mockElectronState.nativeTheme.shouldUseDarkColors = false;
  clearTrustedIpcFrameCache();
  for (const dir of tempDirs.splice(0)) {
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

afterAll(async () => {
  await shutdownThumbWorkerPool();
});

describe("Track 1 Desktop Performance, Theme Persistence, Media LRU & Security Cache", () => {
  it("serves multi-size 96/240/480/960 thumbs, hits LRU in < 3ms p95, supports 304 ETag, and enforces S1/cross-vault boundaries", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-track1-media-"));
    tempDirs.push(root);

    const cacheRoot = path.join(root, "cache");
    const vaultA = new VaultManager({ cacheRootOverride: cacheRoot });
    const perfTracker = new MainPerfTracker();
    perfTracker.markWhenReady();
    perfTracker.markWindowCreated();

    try {
      await vaultA.open(path.join(root, "vault-a"), { name: "Vault A", createIfMissing: true });
      const png = await sharp({
        create: { width: 960, height: 480, channels: 3, background: { r: 28, g: 132, b: 224 } },
      })
        .png()
        .toBuffer();
      const imported = await vaultA.importImage({
        bytes: new Uint8Array(png),
        fileName: "desktop-media.png",
        title: "Desktop Media",
      });
      const sha = imported.inspiration.blobSha256;

      registerMediaProtocolHandler(vaultA, { perfTracker });
      const handler = mockElectronState.mediaHandler;
      if (!handler) {
        throw new Error("Expected media handler");
      }

      // Multi-size verification: 96 / 240 / 480 / 960
      for (const size of THUMB_SIZES) {
        const url =
          size === 480 ? `bower-media://thumb/${sha}` : `bower-media://thumb/${sha}/${size}`;
        const res = await handler(new Request(url));
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toBe("image/webp");
        expect(res.headers.get("cache-control")).toContain("immutable");
        const etag = res.headers.get("etag");
        expect(etag).toBeTruthy();
        const bytes = Buffer.from(await res.arrayBuffer());
        expect(Number(res.headers.get("content-length"))).toBe(bytes.byteLength);
        const meta = await sharp(bytes).metadata();
        expect(meta.width).toBe(size);

        // Conditional If-None-Match -> 304 Not Modified
        if (etag) {
          const notModified = await handler(
            new Request(url, { headers: { "if-none-match": etag } }),
          );
          expect(notModified.status).toBe(304);
        }
      }

      // Unsupported size returns 400
      const badSize = await handler(new Request(`bower-media://thumb/${sha}/128`));
      expect(badSize.status).toBe(400);

      // Warm LRU p95 < 3ms across 100 requests with zero sharp/blob calls
      const handlerDurations: number[] = [];
      for (let i = 0; i < 100; i += 1) {
        const t0 = performance.now();
        const res = await handler(new Request(`bower-media://thumb/${sha}/240`));
        handlerDurations.push(performance.now() - t0);
        expect(res.status).toBe(200);
        const body = await res.arrayBuffer();
        expect(body.byteLength).toBeGreaterThan(0);
      }
      const warmP95 = percentile(handlerDurations, 95);
      expect(warmP95).toBeLessThan(3);

      const diag = perfTracker.getDiagnostics(vaultA.getThumbCacheStats());
      expect(diag.hits).toBeGreaterThanOrEqual(100);
      expect(diag.hitP95Ms).toBeLessThan(3);

      // Post-warm [S1] junction on shard must still return 403 without leaking local paths
      const statusA = vaultA.getStatus();
      if (!statusA.cacheDir) throw new Error("Expected cacheDir");
      const externalDir = path.join(root, "external");
      await fsp.mkdir(externalDir, { recursive: true });
      await fsp.writeFile(path.join(externalDir, `${sha}_240.webp`), "evil");
      const shardDir = path.join(statusA.cacheDir, "thumbs", sha.slice(0, 2));
      await fsp.rm(shardDir, { recursive: true, force: true });
      fs.symlinkSync(externalDir, shardDir, process.platform === "win32" ? "junction" : "dir");
      const traversalRes = await handler(new Request(`bower-media://thumb/${sha}/240`));
      expect(traversalRes.status).toBe(403);
      const traversalBody = await traversalRes.text();
      expect(traversalBody).toBe("Forbidden");
      expect(traversalBody).not.toContain(root);
      expect(traversalBody).not.toContain(statusA.cacheDir);

      // [CORE-NB09] 404 response does not leak local paths
      const missingRes = await handler(new Request(`bower-media://blob/${"f".repeat(64)}`));
      expect(missingRes.status).toBe(404);
      const missingBody = await missingRes.text();
      expect(missingBody).toBe("Not Found");
      expect(missingBody).not.toContain(root);

      // Cross-vault switch clears LRU
      await vaultA.open(path.join(root, "vault-b"), { name: "Vault B", createIfMissing: true });
      expect(vaultA.getThumbCacheStats().lruSize).toBe(0);
    } finally {
      await vaultA.close();
    }
  });

  it("persists AppSettingsStore theme defaults/overrides and exposes getTheme/setTheme/getPerfDiagnostics/listPage IPC with bootstrap gating", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-track1-ipc-"));
    tempDirs.push(root);

    const userDataDir = path.join(root, "user-data");
    const vaultDir = path.join(root, "vault");
    const cacheRoot = path.join(root, "cache");
    const credentialsDir = path.join(userDataDir, "credentials");
    const rendererIndexPath = path.join(root, "dist", "renderer", "index.html");
    await fsp.mkdir(path.dirname(rendererIndexPath), { recursive: true });
    await fsp.writeFile(rendererIndexPath, "<html><body></body></html>", "utf8");

    const settingsStore = new AppSettingsStore(userDataDir, vaultDir);
    expect(await settingsStore.getTheme()).toBe("dark");
    expect(await settingsStore.setTheme("light")).toBe("light");
    await settingsStore.setPairedExtensionOrigin("chrome-extension://abc");
    await settingsStore.setPairedExtensionOrigin(null);
    expect(await settingsStore.getTheme()).toBe("light");
    expect(await settingsStore.setTheme("dark")).toBe("dark");

    const vaultManager = new VaultManager({ cacheRootOverride: cacheRoot });
    const secretStore = new EncryptedFileSecretStore({
      credentialsDir,
      cipher: createMockCipher(),
      guardVaultDir: vaultDir,
    });
    const startupState = new DesktopStartupState();
    const perfTracker = new MainPerfTracker();
    perfTracker.markWhenReady();
    perfTracker.markWindowCreated();
    perfTracker.markReadyToShow();
    perfTracker.markDidFinishLoad();

    let releaseBootstrap!: () => void;
    const bootstrapPromise = new Promise<void>((resolve) => {
      releaseBootstrap = resolve;
    });

    const allowedEntry = resolveAllowedRendererEntry({
      isPackaged: true,
      rendererIndexPath,
    });
    const mainFrameUrl = allowedEntry.kind === "file" ? allowedEntry.fileUrl : allowedEntry.url;
    const mainFrame = { url: `${mainFrameUrl}#/` };
    const webContents = { mainFrame };
    const setBackgroundColor = vi.fn();
    const mainWindow = {
      isDestroyed: () => false,
      webContents,
      setBackgroundColor,
    };

    const invoke = async <T>(channel: string, ...args: unknown[]): Promise<IpcResult<T>> => {
      const handler = mockElectronState.handlers.get(channel);
      if (!handler) {
        throw new Error(`Missing handler for ${channel}`);
      }
      return (await handler(
        { sender: webContents, senderFrame: mainFrame },
        ...args,
      )) as IpcResult<T>;
    };

    try {
      registerIpcHandlers({
        vaultManager,
        secretStore,
        startupState,
        getMainWindow: () => mainWindow as never,
        allowedEntry,
        settingsStore,
        waitForBootstrap: () => bootstrapPromise,
        perfTracker,
      });

      // Non-vault IPC (getTheme / setTheme) resolves immediately BEFORE bootstrap completes
      const themeInitial = await invoke<AppThemeState>(IPC_CHANNELS.app.getTheme);
      expect(themeInitial).toEqual({
        ok: true,
        data: {
          theme: "dark",
          resolvedTheme: "dark",
          backgroundColor: APP_THEME_BACKGROUND_COLORS.dark,
        },
      });
      expect(setBackgroundColor).not.toHaveBeenCalledWith("#111112");

      const themeLight = await invoke<AppThemeState>(IPC_CHANNELS.app.setTheme, {
        theme: "light",
      });
      expect(themeLight).toEqual({
        ok: true,
        data: {
          theme: "light",
          resolvedTheme: "light",
          backgroundColor: APP_THEME_BACKGROUND_COLORS.light,
        },
      });
      expect(mockElectronState.nativeTheme.themeSource).toBe("light");
      expect(setBackgroundColor).toHaveBeenCalledWith("#F8F5EF");

      const themeDark = await invoke<AppThemeState>(IPC_CHANNELS.app.setTheme, { theme: "dark" });
      expect(themeDark).toEqual({
        ok: true,
        data: {
          theme: "dark",
          resolvedTheme: "dark",
          backgroundColor: APP_THEME_BACKGROUND_COLORS.dark,
        },
      });
      expect(mockElectronState.nativeTheme.themeSource).toBe("dark");
      expect(setBackgroundColor).toHaveBeenCalledWith("#09090B");

      mockElectronState.nativeTheme.shouldUseDarkColors = true;
      const themeSystem = await invoke<AppThemeState>(IPC_CHANNELS.app.setTheme, {
        theme: "system",
      });
      expect(themeSystem).toEqual({
        ok: true,
        data: {
          theme: "system",
          resolvedTheme: "dark",
          backgroundColor: "#09090B",
        },
      });

      // Vault IPC waits for bootstrap before executing
      let listResolved = false;
      const pendingListPage = invoke<InspirationListPageOutput>(
        IPC_CHANNELS.inspirations.listPage,
        { limit: 20, compact: true },
      ).then((res) => {
        listResolved = true;
        return res;
      });
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(listResolved).toBe(false);

      await vaultManager.open(vaultDir, { name: "Bootstrapped Vault", createIfMissing: true });
      const png = await sharp({
        create: { width: 160, height: 120, channels: 3, background: { r: 220, g: 120, b: 30 } },
      })
        .png()
        .toBuffer();
      await vaultManager.importImage({
        bytes: new Uint8Array(png),
        fileName: "paged-ipc.png",
        title: "Paged IPC Item",
      });
      releaseBootstrap();

      const pageRes = await pendingListPage;
      expect(pageRes.ok).toBe(true);
      if (pageRes.ok) {
        expect(pageRes.data.total).toBe(1);
        expect(pageRes.data.items[0]?.title).toBe("Paged IPC Item");
        expect(pageRes.data.items[0]?.paletteHex?.length).toBeGreaterThan(0);
      }

      const perfRes = await invoke<PerfDiagnostics>(IPC_CHANNELS.app.getPerfDiagnostics);
      expect(perfRes.ok).toBe(true);
      if (perfRes.ok) {
        expect(perfRes.data.whenReadyMs).not.toBeNull();
        expect(perfRes.data.windowCreatedMs).not.toBeNull();
        expect(perfRes.data.readyToShowMs).not.toBeNull();
        expect(perfRes.data.didFinishLoadMs).not.toBeNull();
        expect(perfRes.data.ipc.totalCalls).toBeGreaterThanOrEqual(4);
      }
    } finally {
      await vaultManager.close();
    }
  });

  it("caches isTrustedIpcEvent frame URL checks and invalidates on URL mutation or did-navigate", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-track1-sec-cache-"));
    tempDirs.push(root);

    const rendererIndexPath = path.join(root, "index.html");
    await fsp.writeFile(rendererIndexPath, "<html><body></body></html>", "utf8");
    const entry = resolveAllowedRendererEntry({
      isPackaged: true,
      rendererIndexPath,
    });
    const indexUrl = pathToFileURL(rendererIndexPath).href;

    const listeners = new Map<string, Array<() => void>>();
    const mainFrame = { routingId: 1, url: `${indexUrl}#/` };
    const webContents = {
      mainFrame,
      on: (ev: string, fn: () => void) => {
        const list = listeners.get(ev) ?? [];
        list.push(fn);
        listeners.set(ev, list);
      },
    };
    const mainWindow = {
      webContents,
      isDestroyed: () => false,
    };

    const existsSpy = vi.spyOn(fs, "existsSync");
    const realpathSpy = vi.spyOn(fs.realpathSync, "native");

    for (let i = 0; i < 40; i += 1) {
      expect(
        isTrustedIpcEvent(
          { sender: webContents, senderFrame: mainFrame } as never,
          () => mainWindow as never,
          entry,
        ),
      ).toBe(true);
    }

    // Only the very first verification touches fs; remaining 39 hit cache
    expect(existsSpy).toHaveBeenCalledTimes(1);
    expect(realpathSpy).toHaveBeenCalledTimes(1);

    // Changing URL immediately bypasses old cached key and rejects
    mainFrame.url = "file:///C:/evil.html";
    expect(
      isTrustedIpcEvent(
        { sender: webContents, senderFrame: mainFrame } as never,
        () => mainWindow as never,
        entry,
      ),
    ).toBe(false);

    // Restoring URL + triggering did-navigate clears cache and re-evaluates once
    mainFrame.url = `${indexUrl}#/`;
    for (const cb of listeners.get("did-navigate") ?? []) {
      cb();
    }
    existsSpy.mockClear();
    realpathSpy.mockClear();
    expect(
      isTrustedIpcEvent(
        { sender: webContents, senderFrame: mainFrame } as never,
        () => mainWindow as never,
        entry,
      ),
    ).toBe(true);
    expect(
      isTrustedIpcEvent(
        { sender: webContents, senderFrame: mainFrame } as never,
        () => mainWindow as never,
        entry,
      ),
    ).toBe(true);
    expect(existsSpy).toHaveBeenCalledTimes(1);
  });

  it("[CORE-NB07] estimates large 500-item listPage IPC payloads via bounded sampling in O(1)/bounded time", () => {
    const payload = {
      total: 500,
      hasMore: true,
      nextOffset: 500,
      items: Array.from({ length: 500 }, (_, i) => ({
        id: `insp_${i}`,
        title: `Sample Item ${i}`,
        notes: "N".repeat(200),
        paletteOklch: ["oklch(0.55 0.2 255)", "oklch(0.75 0.1 80)"],
        paletteHex: ["#3366CC", "#DDCC99"],
        nested: { deep: { array: Array.from({ length: 50 }, (__, j) => `deep-${j}`) } },
      })),
    };
    const t0 = performance.now();
    const estimated = estimatePayloadBytes(payload);
    const elapsedMs = performance.now() - t0;
    expect(estimated).toBeGreaterThan(10_000);
    expect(elapsedMs).toBeLessThan(20);

    const tracker = new MainPerfTracker();
    tracker.recordIpcCall(IPC_CHANNELS.inspirations.listPage, payload);
    const diag = tracker.getDiagnostics();
    expect(diag.ipc.totalCalls).toBe(1);
    expect(diag.ipc.totalBytes).toBe(estimated);
  });
});
