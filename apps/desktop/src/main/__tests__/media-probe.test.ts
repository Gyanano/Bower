import fs from "node:fs";
import path from "node:path";
import { buildMediaBlobUrl } from "@bower/shared";
import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extractVideoKeyframes,
  VideoPosterProbe,
  type VideoPosterProbeOptions,
} from "../media-probe.js";

vi.mock("electron", () => ({
  BrowserWindow: class {
    webContents = {};
    loadFile = async () => undefined;
    loadURL = async () => undefined;
    isDestroyed = () => true;
    destroy = () => undefined;
  },
}));

const VALID_SHA = "9f2c4d1b7a5e8036c4b2a1908f7e6d5c4b3a291807f6e5d4c3b2a1908f7e6d5c";
const SESSION_KEY = "1-abcdef123456";

interface FakeWindowHarness {
  window: BrowserWindow;
  options: BrowserWindowConstructorOptions;
  loadFile: ReturnType<typeof vi.fn>;
  loadURL: ReturnType<typeof vi.fn>;
  executeJavaScript: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  setWindowOpenHandler: ReturnType<typeof vi.fn>;
  invokeWindowOpenHandler: () => unknown;
  isDestroyed: () => boolean;
  willNavigateListeners: Array<(event: { preventDefault: () => void }, url: string) => void>;
}

function createFakeWindow(
  options: BrowserWindowConstructorOptions,
  execute: (script: string) => Promise<unknown>,
): FakeWindowHarness {
  let destroyed = false;
  const willNavigateListeners: Array<(event: { preventDefault: () => void }, url: string) => void> =
    [];
  const loadFile = vi.fn(async () => undefined);
  const loadURL = vi.fn(async () => undefined);
  const executeJavaScript = vi.fn(async (script: string) => execute(script));
  const destroy = vi.fn(() => {
    destroyed = true;
  });
  let windowOpenHandler: ((details: unknown) => unknown) | null = null;
  const setWindowOpenHandler = vi.fn((handler: (details: unknown) => unknown) => {
    windowOpenHandler = handler;
  });
  const window = {
    webContents: {
      setWindowOpenHandler,
      on: vi.fn(
        (
          eventName: string,
          listener: (event: { preventDefault: () => void }, url: string) => void,
        ) => {
          if (eventName === "will-navigate") {
            willNavigateListeners.push(listener);
          }
        },
      ),
      executeJavaScript,
    },
    loadFile,
    loadURL,
    isDestroyed: () => destroyed,
    destroy,
  } as unknown as BrowserWindow;
  return {
    window,
    options,
    loadFile,
    loadURL,
    executeJavaScript,
    destroy,
    setWindowOpenHandler,
    invokeWindowOpenHandler: () => windowOpenHandler?.({ url: "https://evil.example.com" }),
    isDestroyed: () => destroyed,
    willNavigateListeners,
  };
}

let posterJpeg = new Uint8Array();
let posterDataUrl = "";

async function ensurePosterFixture(): Promise<void> {
  if (posterJpeg.byteLength > 0) {
    return;
  }
  const buffer = await sharp({
    create: { width: 64, height: 36, channels: 3, background: { r: 30, g: 120, b: 220 } },
  })
    .jpeg({ quality: 85 })
    .toBuffer();
  posterJpeg = new Uint8Array(buffer);
  posterDataUrl = `data:image/jpeg;base64,${Buffer.from(posterJpeg).toString("base64")}`;
}

function makeOutcome(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    width: 1280,
    height: 720,
    durationMs: 4321.6,
    hasAudio: true,
    frames: [posterDataUrl],
    timesMs: [100],
    ...overrides,
  };
}

async function createProbe(
  execute: (script: string) => Promise<unknown>,
  options?: Partial<VideoPosterProbeOptions>,
) {
  await ensurePosterFixture();
  let harness: FakeWindowHarness | null = null;
  const probe = new VideoPosterProbe({
    timeoutMs: options?.timeoutMs ?? 2000,
    ...(options?.probeHtmlPath ? { probeHtmlPath: options.probeHtmlPath } : {}),
    ...(options?.validateFrame ? { validateFrame: options.validateFrame } : {}),
    createWindow: (windowOptions) => {
      harness = createFakeWindow(windowOptions, execute);
      return harness.window;
    },
  });
  return {
    probe,
    getHarness: () => {
      if (!harness) {
        throw new Error("Expected probe window to be created");
      }
      return harness;
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("VideoPosterProbe", () => {
  it("runs a hidden sandboxed BrowserWindow without preload and returns a validated poster JPEG", async () => {
    const { probe, getHarness } = await createProbe(async () => makeOutcome());
    const result = await probe.probePoster({
      absPath: "/tmp/demo.mp4",
      sha256: VALID_SHA,
      mimeType: "video/mp4",
      sessionKey: SESSION_KEY,
    });

    expect(result.width).toBe(1280);
    expect(result.height).toBe(720);
    expect(result.durationMs).toBe(4322);
    expect(result.hasAudio).toBe(true);
    expect(Buffer.from(result.posterJpeg).equals(Buffer.from(posterJpeg))).toBe(true);

    const harness = getHarness();
    expect(harness.options.show).toBe(false);
    expect(harness.options.width).toBe(64);
    expect(harness.options.height).toBe(64);
    expect(harness.options.webPreferences).toMatchObject({
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false,
      spellcheck: false,
    });
    expect(harness.options.webPreferences?.preload).toBeUndefined();
    expect(harness.setWindowOpenHandler).toHaveBeenCalledTimes(1);
    expect(harness.invokeWindowOpenHandler()).toEqual({ action: "deny" });
    expect(harness.loadFile).toHaveBeenCalledTimes(1);
    expect(String(harness.loadFile.mock.calls[0]?.[0])).toContain("video-probe.html");
    const script = String(harness.executeJavaScript.mock.calls[0]?.[0]);
    expect(script).toContain(buildMediaBlobUrl(VALID_SHA, SESSION_KEY));
    expect(script).toContain("frameCount = 4");
    expect(harness.destroy).toHaveBeenCalledTimes(1);
    expect(harness.isDestroyed()).toBe(true);

    const navigateEvent = { preventDefault: vi.fn() };
    for (const listener of harness.willNavigateListeners) {
      listener(navigateEvent, "https://evil.example.com");
    }
    expect(navigateEvent.preventDefault).toHaveBeenCalled();
  });

  it("rejects duration, edge and invalid payload results", async () => {
    const longProbe = await createProbe(async () => makeOutcome({ durationMs: 60_001 }));
    await expect(
      longProbe.probe.probePoster({
        absPath: "/tmp/long.mp4",
        sha256: VALID_SHA,
        mimeType: "video/mp4",
      }),
    ).rejects.toMatchObject({ code: "MEDIA_TOO_LONG" });
    expect(longProbe.getHarness().destroy).toHaveBeenCalledTimes(1);

    const edgeProbe = await createProbe(async () => makeOutcome({ width: 3841, height: 2160 }));
    await expect(
      edgeProbe.probe.probePoster({
        absPath: "/tmp/huge.mp4",
        sha256: VALID_SHA,
        mimeType: "video/webm",
      }),
    ).rejects.toMatchObject({ code: "MEDIA_DIMENSIONS_UNSUPPORTED" });
    expect(edgeProbe.getHarness().destroy).toHaveBeenCalledTimes(1);

    const invalidProbe = await createProbe(async () => makeOutcome({ frames: ["not-a-jpeg"] }));
    await expect(
      invalidProbe.probe.probePoster({
        absPath: "/tmp/bad.mp4",
        sha256: VALID_SHA,
        mimeType: "video/mp4",
      }),
    ).rejects.toMatchObject({ code: "MEDIA_PROBE_FAILED" });

    const pageErrorProbe = await createProbe(async () =>
      makeOutcome({ ok: false, error: "decode failed" }),
    );
    await expect(
      pageErrorProbe.probe.probePoster({
        absPath: "/tmp/error.mp4",
        sha256: VALID_SHA,
        mimeType: "video/mp4",
      }),
    ).rejects.toMatchObject({ code: "MEDIA_PROBE_FAILED" });
    expect(pageErrorProbe.getHarness().destroy).toHaveBeenCalledTimes(1);
  });

  it("enforces the timeout and forcibly destroys the window", async () => {
    const { probe, getHarness } = await createProbe(
      async () => await new Promise(() => undefined),
      { timeoutMs: 40 },
    );
    await expect(
      probe.probePoster({
        absPath: "/tmp/stuck.mp4",
        sha256: VALID_SHA,
        mimeType: "video/mp4",
      }),
    ).rejects.toMatchObject({ code: "MEDIA_PROBE_FAILED" });
    expect(getHarness().destroy).toHaveBeenCalledTimes(1);
  });

  it("runs the probe path without synchronous fs calls", async () => {
    const { probe } = await createProbe(async () => makeOutcome());
    const existsSpy = vi.spyOn(fs, "existsSync");
    const statSpy = vi.spyOn(fs, "statSync");
    const lstatSpy = vi.spyOn(fs, "lstatSync");
    const readSpy = vi.spyOn(fs, "readFileSync");
    const realpathSpy = vi.spyOn(fs.realpathSync, "native");
    const result = await probe.probePoster({
      absPath: "/tmp/async.mp4",
      sha256: VALID_SHA,
      mimeType: "video/mp4",
      sessionKey: SESSION_KEY,
    });
    expect(result.posterJpeg.byteLength).toBeGreaterThan(0);
    expect(existsSpy).not.toHaveBeenCalled();
    expect(statSpy).not.toHaveBeenCalled();
    expect(lstatSpy).not.toHaveBeenCalled();
    expect(readSpy).not.toHaveBeenCalled();
    expect(realpathSpy).not.toHaveBeenCalled();
  });

  it("serializes concurrent probes so at most one probe window runs at a time", async () => {
    let active = 0;
    let maxActive = 0;
    const harnesses: FakeWindowHarness[] = [];
    await ensurePosterFixture();
    const probe = new VideoPosterProbe({
      timeoutMs: 2000,
      createWindow: (windowOptions) => {
        const harness = createFakeWindow(windowOptions, async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await new Promise((resolve) => setTimeout(resolve, 20));
          active -= 1;
          return makeOutcome();
        });
        harnesses.push(harness);
        return harness.window;
      },
    });
    const results = await Promise.all([
      probe.probePoster({ absPath: "/tmp/a.mp4", sha256: VALID_SHA, mimeType: "video/mp4" }),
      probe.probePoster({ absPath: "/tmp/b.mp4", sha256: VALID_SHA, mimeType: "video/mp4" }),
      probe.probePoster({ absPath: "/tmp/c.mp4", sha256: VALID_SHA, mimeType: "video/mp4" }),
    ]);
    expect(results).toHaveLength(3);
    expect(maxActive).toBe(1);
    expect(harnesses).toHaveLength(3);
    for (const harness of harnesses) {
      expect(harness.destroy).toHaveBeenCalledTimes(1);
    }
  });
});

describe("extractVideoKeyframes", () => {
  it("extracts requested keyframe JPEGs from bower-media URLs and CAS blob paths", async () => {
    await ensurePosterFixture();
    const scripts: string[] = [];
    const probe = new VideoPosterProbe({
      timeoutMs: 2000,
      createWindow: (windowOptions) => {
        const harness = createFakeWindow(windowOptions, async (script) => {
          scripts.push(script);
          const count = Number(/frameCount = (\d+)/.exec(script)?.[1] ?? "1");
          return makeOutcome({
            frames: Array.from({ length: count }, () => posterDataUrl),
            timesMs: Array.from({ length: count }, (_, index) => index * 500),
          });
        });
        return harness.window;
      },
    });

    const mediaUrl = buildMediaBlobUrl(VALID_SHA, SESSION_KEY);
    const byUrl = await extractVideoKeyframes(mediaUrl, 3, { probe });
    expect(byUrl.width).toBe(1280);
    expect(byUrl.height).toBe(720);
    expect(byUrl.durationMs).toBe(4322);
    expect(byUrl.frames).toHaveLength(3);
    expect(byUrl.frames.map((frame) => frame.timeMs)).toEqual([0, 500, 1000]);
    for (const frame of byUrl.frames) {
      expect(frame.jpeg.byteLength).toBe(posterJpeg.byteLength);
    }
    expect(scripts[0]).toContain(`bower-media://blob/${VALID_SHA}?v=${SESSION_KEY}`);

    const byPath = await extractVideoKeyframes(`${VALID_SHA}.mp4`, 2, {
      sessionKey: "2-abcdef123456",
      probe,
    });
    expect(byPath.frames).toHaveLength(2);
    expect(scripts[1]).toContain(`bower-media://blob/${VALID_SHA}?v=2-abcdef123456`);

    await expect(
      extractVideoKeyframes("relative/not-a-blob.mp4", 2, { probe }),
    ).rejects.toMatchObject({ code: "MEDIA_PROBE_FAILED" });
    await expect(extractVideoKeyframes(mediaUrl, 0, { probe })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    await expect(extractVideoKeyframes(mediaUrl, 17, { probe })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
  });

  it("ships a locked-down video-probe.html resource", () => {
    const htmlPath = path.resolve(import.meta.dirname, "../../../resources/video-probe.html");
    expect(fs.existsSync(htmlPath)).toBe(true);
    const html = fs.readFileSync(htmlPath, "utf8");
    expect(html).toContain("Content-Security-Policy");
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("media-src bower-media:");
    expect(html).toContain("script-src 'none'");
    expect(html).not.toContain("allow-same-origin");
  });

  it("[N3] skips corrupt individual frames in 1 bad + 3 good probe and fails cleanly when all frames are bad", async () => {
    await ensurePosterFixture();
    const vividBuffer = await sharp({
      create: { width: 64, height: 36, channels: 3, background: { r: 235, g: 80, b: 20 } },
    })
      .jpeg({ quality: 90 })
      .toBuffer();
    const vividJpeg = new Uint8Array(vividBuffer);
    const vividDataUrl = `data:image/jpeg;base64,${Buffer.from(vividJpeg).toString("base64")}`;

    const badPlusThree = await createProbe(async () =>
      makeOutcome({
        frames: ["not-a-jpeg", posterDataUrl, vividDataUrl, posterDataUrl],
        timesMs: [100, 200, 300, 400],
      }),
    );
    const partialRes = await badPlusThree.probe.probePoster({
      absPath: "/tmp/partial-bad.mp4",
      sha256: VALID_SHA,
      mimeType: "video/mp4",
      sessionKey: SESSION_KEY,
    });
    expect(partialRes.sampleFramesJpeg).toHaveLength(3);
    expect(Buffer.from(partialRes.posterJpeg).equals(Buffer.from(vividJpeg))).toBe(true);
    expect(badPlusThree.getHarness().destroy).toHaveBeenCalledTimes(1);

    const corruptBytesButValidHeader = new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x11]);
    const corruptDataUrl = `data:image/jpeg;base64,${Buffer.from(corruptBytesButValidHeader).toString("base64")}`;
    const scoreSkipProbe = await createProbe(
      async () =>
        makeOutcome({
          frames: [corruptDataUrl, posterDataUrl, vividDataUrl, posterDataUrl],
          timesMs: [100, 200, 300, 400],
        }),
      { validateFrame: async () => undefined },
    );
    const scoredRes = await scoreSkipProbe.probe.probePoster({
      absPath: "/tmp/score-skip.mp4",
      sha256: VALID_SHA,
      mimeType: "video/mp4",
      sessionKey: SESSION_KEY,
    });
    expect(Buffer.from(scoredRes.posterJpeg).equals(Buffer.from(vividJpeg))).toBe(true);

    const allBadProbe = await createProbe(async () =>
      makeOutcome({
        frames: ["bad-1", "bad-2", "bad-3", "bad-4"],
        timesMs: [100, 200, 300, 400],
      }),
    );
    await expect(
      allBadProbe.probe.probePoster({
        absPath: "/tmp/all-bad.mp4",
        sha256: VALID_SHA,
        mimeType: "video/mp4",
        sessionKey: SESSION_KEY,
      }),
    ).rejects.toMatchObject({ code: "MEDIA_PROBE_FAILED" });
    expect(allBadProbe.getHarness().destroy).toHaveBeenCalledTimes(1);
  });
});
