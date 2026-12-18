import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  EncryptedFileSecretStore,
  type SecretCipher,
  STARTER_DEMO_BOARD_SLUG,
  STARTER_DEMO_COMPONENT_SLUGS,
  STARTER_DEMO_INSPIRATION_IDS,
  STARTER_DEMO_INSPIRATION_SPECS,
  STARTER_DEMO_TASTE_SLUG,
  VaultManager,
} from "@bower/core";
import { type BowerDeepLink, IPC_CHANNELS } from "@bower/shared";
import type { BrowserWindow } from "electron";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { bootstrapDesktopVault, DesktopStartupState } from "../bootstrap.js";
import {
  DeepLinkRouter,
  extractDeepLinksFromArgv,
  MAX_DEEP_LINK_QUEUE_SIZE,
  MainWindowLifecycleCoordinator,
} from "../protocol.js";
import { loadStarterDemoImages, resolveStarterDemoResourceDir } from "../starter-demo-loader.js";

function createMockCipher(): SecretCipher {
  return {
    isAvailable: () => true,
    encrypt: (plaintext: string) => Buffer.from(`enc:${plaintext}`, "utf8").toString("base64"),
    decrypt: (ciphertext: string) => {
      const decoded = Buffer.from(ciphertext, "base64").toString("utf8");
      return decoded.startsWith("enc:") ? decoded.slice(4) : decoded;
    },
  };
}

function createFakeBrowserWindow() {
  const sentLinks: BowerDeepLink[] = [];
  const closedHandlers: Array<() => void> = [];
  let destroyed = false;
  let minimized = true;
  let focusCalls = 0;
  let restoreCalls = 0;

  const win = {
    isDestroyed: () => destroyed,
    isMinimized: () => minimized,
    restore: () => {
      minimized = false;
      restoreCalls += 1;
    },
    focus: () => {
      focusCalls += 1;
    },
    on: (eventName: string, handler: () => void) => {
      if (eventName === "closed") {
        closedHandlers.push(handler);
      }
    },
    webContents: {
      send: (channel: string, payload: unknown) => {
        if (channel === IPC_CHANNELS.app.deepLink) {
          sentLinks.push(payload as BowerDeepLink);
        }
      },
    },
    triggerClose: () => {
      destroyed = true;
      for (const h of closedHandlers) {
        h();
      }
    },
  };

  return {
    win: win as unknown as BrowserWindow & { triggerClose: () => void },
    sentLinks,
    getFocusCalls: () => focusCalls,
    getRestoreCalls: () => restoreCalls,
  };
}

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe("[N1] Bounded FIFO DeepLinkRouter dual-gate delivery and bower://pair handling", () => {
  it("extracts multiple deep links from argv, gates cold-start flush on BOTH did-finish-load and signalDeepLinkReady, and handles window destroy/recreate + bower://pair", () => {
    const argvLinks = extractDeepLinksFromArgv([
      "electron",
      ".",
      "bower://open?board=minimal-grid",
      "--flag",
      "BOWER://taste/apple-studio",
      "bower://pair",
    ]);
    expect(argvLinks).toEqual([
      "bower://open?board=minimal-grid",
      "BOWER://taste/apple-studio",
      "bower://pair",
    ]);

    const router = new DeepLinkRouter();
    for (const link of argvLinks) {
      expect(router.enqueue(link)).toBe(true);
    }
    expect(router.getPendingCount()).toBe(3);

    const w1 = createFakeBrowserWindow();
    router.attachWindow(w1.win);

    // did-finish-load alone MUST NOT flush before handshake
    router.markDidFinishLoad();
    expect(w1.sentLinks).toHaveLength(0);
    expect(router.getPendingCount()).toBe(3);

    // Handshake alone on a second router MUST NOT flush before did-finish-load
    const routerReverse = new DeepLinkRouter();
    routerReverse.enqueue("bower://open?board=only-one");
    const wRev = createFakeBrowserWindow();
    routerReverse.attachWindow(wRev.win);
    routerReverse.markHandshakeReady();
    expect(wRev.sentLinks).toHaveLength(0);
    routerReverse.markDidFinishLoad();
    expect(wRev.sentLinks).toHaveLength(1);

    // Completing second gate flushes all 3 cold-start links once in exact FIFO order and focuses window for bower://pair
    router.markHandshakeReady();
    expect(w1.sentLinks.map((l) => l.action)).toEqual(["open", "taste", "pair"]);
    expect(w1.sentLinks[0]?.boardSlug).toBe("minimal-grid");
    expect(w1.sentLinks[1]?.slug).toBe("apple-studio");
    expect(w1.getRestoreCalls()).toBe(1);
    expect(w1.getFocusCalls()).toBe(1);
    expect(router.getPendingCount()).toBe(0);

    // Re-firing readiness signals must not re-deliver
    router.markDidFinishLoad();
    router.markHandshakeReady();
    expect(w1.sentLinks).toHaveLength(3);

    // Enqueueing bower://pair while ready focuses and dispatches immediately
    expect(router.enqueue("bower://pair")).toBe(true);
    expect(w1.sentLinks).toHaveLength(4);
    expect(w1.getFocusCalls()).toBe(2);

    // Window destruction resets readiness; links buffered until recreated window completes both gates
    w1.win.triggerClose();
    expect(router.isReadyToDispatch()).toBe(false);
    expect(router.enqueue("bower://settings")).toBe(true);
    expect(router.getPendingCount()).toBe(1);

    const w2 = createFakeBrowserWindow();
    router.attachWindow(w2.win);
    router.markHandshakeReady();
    expect(w2.sentLinks).toHaveLength(0);
    router.markDidFinishLoad();
    expect(w2.sentLinks.map((l) => l.action)).toEqual(["settings"]);
    expect(router.getPendingCount()).toBe(0);
  });

  it("caps cold-start queue at 32 items by dropping oldest entries in FIFO order", () => {
    expect(MAX_DEEP_LINK_QUEUE_SIZE).toBe(32);
    const router = new DeepLinkRouter();

    for (let i = 1; i <= 40; i += 1) {
      expect(router.enqueue(`bower://open?q=item-${i}`)).toBe(true);
    }
    expect(router.getPendingCount()).toBe(32);

    const w = createFakeBrowserWindow();
    router.attachWindow(w.win);
    router.markDidFinishLoad();
    router.markHandshakeReady();

    expect(w.sentLinks).toHaveLength(32);
    expect(w.sentLinks[0]?.query).toBe("item-9");
    expect(w.sentLinks[31]?.query).toBe("item-40");
  });
});

describe("Starter demo WebP loader and fresh vault bootstrap seeding", () => {
  it("loads valid WebP assets from starter-demo dir, skips invalid/missing slots, and seeds fresh empty vaults once", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-starter-demo-"));
    tempDirs.push(root);

    const demoDir = path.join(root, "resources", "starter-demo");
    await fsp.mkdir(demoDir, { recursive: true });

    const webp1 = await sharp({
      create: { width: 120, height: 90, channels: 3, background: { r: 240, g: 230, b: 210 } },
    })
      .webp({ quality: 80 })
      .toBuffer();
    const webp5 = await sharp({
      create: { width: 120, height: 90, channels: 3, background: { r: 25, g: 35, b: 50 } },
    })
      .webp({ quality: 80 })
      .toBuffer();

    await fsp.writeFile(path.join(demoDir, "demo-01-color-material.webp"), webp1);
    await fsp.writeFile(path.join(demoDir, "demo-05-bento-grid.webp"), webp5);
    await fsp.writeFile(path.join(demoDir, "demo-02-corrupt.webp"), "not-a-webp-image");

    expect(
      resolveStarterDemoResourceDir({
        isPackaged: true,
        resourcesPath: path.join(root, "resources"),
      }),
    ).toBe(demoDir);

    const loaded = await loadStarterDemoImages({ resourceDirOverride: demoDir });
    expect(Buffer.from(loaded["demo-insp-01"] ?? []).equals(webp1)).toBe(true);
    expect(Buffer.from(loaded["demo-insp-05"] ?? []).equals(webp5)).toBe(true);
    expect(loaded["demo-insp-02"]).toBeUndefined();

    // Missing directory gracefully falls back to empty override map
    const missingLoaded = await loadStarterDemoImages({
      resourceDirOverride: path.join(root, "does-not-exist"),
    });
    expect(missingLoaded).toEqual({});

    // Bootstrap fresh empty vault -> seeds all 5 starter demo inspirations, board, taste, 3 components
    const cacheRoot = path.join(root, "cache");
    const vaultDir = path.join(root, "fresh-vault");
    const credentialsDir = path.join(root, "user-data", "credentials");

    const vaultManager = new VaultManager({ cacheRootOverride: cacheRoot, credentialsDir });
    const secretStore = new EncryptedFileSecretStore({
      credentialsDir,
      cipher: createMockCipher(),
    });
    const startupState = new DesktopStartupState();

    try {
      const state = await bootstrapDesktopVault({
        vaultManager,
        secretStore,
        startupState,
        defaultVaultDir: vaultDir,
        seedStarterDemo: true,
        demoImages: loaded,
      });
      expect(state.status).toBe("ready");
      expect(vaultManager.getStatus().manifest?.starterDemoSeeded).toBe(true);
      expect(vaultManager.listBoards().map((b) => b.slug)).toEqual([STARTER_DEMO_BOARD_SLUG]);
      expect(vaultManager.listTastes().map((t) => t.slug)).toEqual([STARTER_DEMO_TASTE_SLUG]);
      expect(
        vaultManager
          .listInspirations({ includeDemo: true })
          .map((i) => i.id)
          .sort(),
      ).toEqual([...STARTER_DEMO_INSPIRATION_IDS].sort());
      expect(
        vaultManager
          .listComponents()
          .map((c) => c.slug)
          .sort(),
      ).toEqual([...STARTER_DEMO_COMPONENT_SLUGS].sort());

      // Clearing demo board persists starterDemoSeeded: true, so reboot never re-seeds
      await vaultManager.clearDemoBoard({ session: vaultManager.getSessionRef() });
      vaultManager.close();

      const rebootVault = new VaultManager({ cacheRootOverride: cacheRoot, credentialsDir });
      try {
        await bootstrapDesktopVault({
          vaultManager: rebootVault,
          secretStore,
          startupState: new DesktopStartupState(),
          defaultVaultDir: vaultDir,
          seedStarterDemo: true,
          demoImages: missingLoaded,
        });
        expect(fs.existsSync(path.join(vaultDir, "boards", "starter-demo.json"))).toBe(false);
        expect(rebootVault.listInspirations({ includeDemo: true })).toEqual([]);
      } finally {
        rebootVault.close();
      }
    } finally {
      vaultManager.close();
    }
  });
});

describe("[STD-B3] MainWindowLifecycleCoordinator single-window bootstrap & sender-bound readiness", () => {
  it("queues pre-bootstrap second-instance and open-url events, spawns exactly 1 window after bootstrap, ignores foreign senders, and delivers FIFO once each", () => {
    const router = new DeepLinkRouter();
    const createdWindows: Array<ReturnType<typeof createFakeBrowserWindow>> = [];

    const lifecycle = new MainWindowLifecycleCoordinator<BrowserWindow>({
      deepLinkRouter: router,
      createWindow: () => {
        const fake = createFakeBrowserWindow();
        createdWindows.push(fake);
        return fake.win;
      },
    });

    // Deliver two deep links BEFORE bootstrap finishes (second-instance + open-url)
    lifecycle.handleSecondInstance(["electron", ".", "bower://inspiration/insp_01"]);
    lifecycle.handleOpenUrl("bower://pair");
    expect(createdWindows).toHaveLength(0);
    expect(router.getPendingCount()).toBe(2);

    // Complete bootstrap -> exactly 1 main window created; subsequent activate/ensure calls stay idempotent
    const firstWindow = lifecycle.markBootstrapComplete();
    expect(createdWindows).toHaveLength(1);
    expect(lifecycle.ensureMainWindow()).toBe(firstWindow);
    lifecycle.handleActivate();
    expect(createdWindows).toHaveLength(1);

    const w = createdWindows[0];
    if (!w) throw new Error("Expected created fake window");
    expect(w.sentLinks).toHaveLength(0);

    // Readiness signals from any sender other than current mainWindow.webContents MUST be ignored
    const foreignSender = { send: () => undefined };
    router.markDidFinishLoad(w.win.webContents);
    router.markHandshakeReady(foreignSender);
    expect(w.sentLinks).toHaveLength(0);
    expect(router.getPendingCount()).toBe(2);

    // Genuine sender completes handshake -> FIFO delivery of both buffered links once each
    router.markHandshakeReady(w.win.webContents);
    expect(createdWindows).toHaveLength(1);
    expect(w.sentLinks.map((l) => l.rawUrl)).toEqual([
      "bower://inspiration/insp_01",
      "bower://pair",
    ]);
    expect(router.getPendingCount()).toBe(0);

    // Repeating readiness signals does not double-deliver
    router.markDidFinishLoad(w.win.webContents);
    router.markHandshakeReady(w.win.webContents);
    expect(w.sentLinks).toHaveLength(2);
  });
});

it("loads five packaged stills with matching photography metadata and usable thumbnails", async () => {
  const originals = await loadStarterDemoImages({
    resourceDirOverride: path.resolve(import.meta.dirname, "../../../resources/starter-demo"),
  });
  expect(STARTER_DEMO_INSPIRATION_SPECS.map((s) => s.title)).toEqual([
    "纸脊晨光",
    "深蓝折射",
    "陶土切面",
    "雾中叶影",
    "暗房余温",
  ]);
  let bytes = 0;
  for (const spec of STARTER_DEMO_INSPIRATION_SPECS) {
    const image = originals[spec.id];
    if (!image) throw new Error(spec.id);
    expect(image.byteLength).toBeGreaterThan(1024);
    bytes += image.byteLength;
    expect(await sharp(image).metadata()).toMatchObject({
      format: "webp",
      width: 960,
      height: 640,
      space: "srgb",
    });
    expect(spec.tags).toHaveLength(3);
    for (const width of [96, 240]) {
      const thumb = await sharp(image).resize(width).toBuffer({ resolveWithObject: true });
      expect(thumb.info.width).toBe(width);
    }
  }
  expect(bytes).toBeLessThanOrEqual(330 * 1024);
});
