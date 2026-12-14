import fsp from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertVideoPosterJpeg,
  type VideoPosterExtractor,
  type VideoSourceInput,
} from "@bower/core";
import {
  assertSha256Hex,
  BOWER_MEDIA_SCHEME,
  BowerError,
  buildMediaBlobUrl,
  buildMediaProbeUrl,
  MAX_VIDEO_DURATION_MS,
  MAX_VIDEO_EDGE,
  SHA256_HEX_REGEX,
  VIDEO_PROBE_TIMEOUT_MS,
} from "@bower/shared";
import { BrowserWindow, type BrowserWindowConstructorOptions } from "electron";
import sharp, { type Metadata } from "sharp";

const VIDEO_PROBE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; media-src bower-media:; img-src data:; style-src 'none'; script-src 'none'" />
    <title>Bower Video Probe</title>
  </head>
  <body></body>
</html>
`;

export const VIDEO_POSTER_SAMPLE_FRACTIONS = [0.1, 0.28, 0.46, 0.64] as const;

export interface RawVideoProbeOutput {
  width: number;
  height: number;
  durationMs: number;
  hasAudio: boolean;
  frames: Uint8Array[];
  timesMs: number[];
}

export interface VideoSourceInputResult {
  width: number;
  height: number;
  durationMs: number;
  posterJpeg: Uint8Array;
  hasAudio: boolean;
  sampleFramesJpeg?: Uint8Array[];
}

async function selectRepresentativePosterFrame(frames: readonly Uint8Array[]): Promise<Uint8Array> {
  if (frames.length === 0) {
    throw new BowerError("MEDIA_PROBE_FAILED", "Video probe returned no poster frame");
  }
  if (frames.length === 1) {
    return frames[0] ?? new Uint8Array();
  }
  let bestFrame: Uint8Array | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const frame of frames) {
    try {
      const { data, info } = await sharp(frame)
        .resize(48, 48, { fit: "inside", withoutEnlargement: true })
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const pixelCount = info.width * info.height;
      if (pixelCount <= 0) continue;
      let nonBlackCount = 0;
      let chromaSum = 0;
      let lumaSum = 0;
      for (let i = 0; i + 2 < data.length; i += 3) {
        const r = data[i] ?? 0;
        const g = data[i + 1] ?? 0;
        const b = data[i + 2] ?? 0;
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        const chroma = (max - min) / 255;
        lumaSum += luma;
        chromaSum += chroma;
        if (luma > 0.14 || chroma > 0.05) {
          nonBlackCount += 1;
        }
      }
      const coverage = nonBlackCount / pixelCount;
      const meanChroma = chromaSum / pixelCount;
      const meanLuma = lumaSum / pixelCount;
      const score = coverage * 2 + meanChroma * 4 + Math.min(meanLuma, 0.75);
      if (score > bestScore) {
        bestScore = score;
        bestFrame = frame;
      }
    } catch {
      // Skip corrupt or unscorable frame so valid remaining frames can still be chosen.
    }
  }
  if (!bestFrame) {
    throw new BowerError("MEDIA_PROBE_FAILED", "Video probe failed to score any valid frame");
  }
  return bestFrame;
}

export interface VideoKeyframe {
  timeMs: number;
  jpeg: Uint8Array;
}

export interface VideoKeyframeExtractionResult {
  width: number;
  height: number;
  durationMs: number;
  hasAudio: boolean;
  frames: VideoKeyframe[];
}

export interface VideoPosterProbeOptions {
  probeHtmlPath?: string;
  timeoutMs?: number;
  createWindow?: (options: BrowserWindowConstructorOptions) => BrowserWindow;
  validateFrame?: (jpeg: Uint8Array) => Promise<void>;
}

interface PageProbeSuccess {
  ok: true;
  width: number;
  height: number;
  durationMs: number;
  hasAudio?: boolean;
  frames: string[];
  timesMs?: number[];
}

interface PageProbeFailure {
  ok: false;
  error?: string;
}

type PageProbeOutcome = PageProbeSuccess | PageProbeFailure;

function resolveProbeHtmlCandidates(override?: string): string[] {
  if (override) {
    return [path.resolve(override)];
  }
  const candidates: string[] = [];
  if (typeof __dirname === "string" && __dirname.length > 0) {
    candidates.push(path.resolve(__dirname, "../../resources/video-probe.html"));
    candidates.push(path.resolve(__dirname, "../../../resources/video-probe.html"));
  }
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (typeof resourcesPath === "string" && resourcesPath.length > 0) {
    candidates.push(path.join(resourcesPath, "video-probe.html"));
  }
  candidates.push(path.resolve(process.cwd(), "apps/desktop/resources/video-probe.html"));
  return candidates;
}

async function resolveProbeHtml(override?: string): Promise<{ path: string; exists: boolean }> {
  const candidates = resolveProbeHtmlCandidates(override);
  for (const candidate of candidates) {
    try {
      await fsp.access(candidate);
      return { path: candidate, exists: true };
    } catch {
      // Try the next candidate.
    }
  }
  return { path: candidates[0] ?? "video-probe.html", exists: false };
}

function buildProbeScript(
  mediaUrl: string,
  frameCount: number,
  timeoutMs: number,
  sampleFractions?: readonly number[],
): string {
  return `(async () => {
  const mediaUrl = ${JSON.stringify(mediaUrl)};
  const frameCount = ${JSON.stringify(frameCount)};
  const timeoutMs = ${JSON.stringify(timeoutMs)};
  const sampleFractions = ${JSON.stringify(sampleFractions ?? null)};
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitEvent = (el, name, ms) => new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      el.removeEventListener(name, onSuccess);
      el.removeEventListener("error", onError);
      clearTimeout(timer);
    };
    const onSuccess = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onError = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("media element error"));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("timed out waiting for " + name));
    }, ms);
    el.addEventListener(name, onSuccess, { once: true });
    el.addEventListener("error", onError, { once: true });
    if (name === "loadedmetadata" && el.readyState >= 1) onSuccess();
    if (name === "loadeddata" && el.readyState >= 2) onSuccess();
  });
  const video = document.createElement("video");
  video.crossOrigin = "anonymous";
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  document.body.appendChild(video);
  try {
    const metadataPromise = waitEvent(video, "loadedmetadata", timeoutMs);
    video.src = mediaUrl;
    if (typeof video.load === "function") video.load();
    await metadataPromise;
    const width = Number(video.videoWidth || 0);
    const height = Number(video.videoHeight || 0);
    const duration = Number(video.duration);
    if (!(width > 0) || !(height > 0)) throw new Error("invalid video dimensions");
    if (!Number.isFinite(duration) || duration < 0) throw new Error("invalid video duration");
    const durationMs = Math.round(duration * 1000);
    const clampTime = (value) => {
      const upper = duration > 0 ? Math.max(0, duration - 0.001) : 0;
      return Math.max(0, Math.min(upper, value));
    };
    let times = [];
    if (Array.isArray(sampleFractions) && sampleFractions.length > 0 && duration > 0) {
      times = sampleFractions.map((fraction) => clampTime(duration * fraction));
    } else if (frameCount <= 1) {
      times = [duration > 0 ? Math.min(0.1, duration / 4) : 0];
    } else {
      for (let i = 0; i < frameCount; i += 1) {
        times.push(clampTime((duration * i) / (frameCount - 1)));
      }
    }
    try {
      await waitEvent(video, "loadeddata", timeoutMs);
    } catch {}
    const maxEdge = 960;
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas unavailable");
    const frames = [];
    for (const time of times) {
      if (time > 0) {
        const seekPromise = waitEvent(video, "seeked", timeoutMs);
        video.currentTime = time;
        try {
          await seekPromise;
        } catch {
          await waitEvent(video, "loadeddata", timeoutMs).catch(() => undefined);
        }
      }
      if (typeof video.requestVideoFrameCallback === "function") {
        await Promise.race([
          new Promise((resolve) => video.requestVideoFrameCallback(() => resolve(undefined))),
          wait(50),
        ]);
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      frames.push(canvas.toDataURL("image/jpeg", 0.85));
    }
    let hasAudio = false;
    if (Array.isArray(video.audioTracks)) hasAudio = hasAudio || video.audioTracks.length > 0;
    if (typeof video.mozHasAudio === "boolean") hasAudio = video.mozHasAudio;
    if (typeof video.webkitAudioDecodedByteCount === "number" && video.webkitAudioDecodedByteCount > 0) {
      hasAudio = true;
    }
    return {
      ok: true,
      width,
      height,
      durationMs,
      hasAudio,
      frames,
      timesMs: times.map((time) => Math.round(time * 1000)),
    };
  } catch (err) {
    return { ok: false, error: err && err.message ? String(err.message) : "video probe failed" };
  } finally {
    try {
      video.pause();
      video.removeAttribute("src");
      video.load();
      video.remove();
    } catch {}
  }
})()`;
}

function decodeJpegDataUrl(dataUrl: unknown): Uint8Array {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/jpeg;base64,")) {
    throw new BowerError("MEDIA_PROBE_FAILED", "Video probe returned a non-JPEG frame");
  }
  const base64 = dataUrl.slice("data:image/jpeg;base64,".length);
  const bytes = Buffer.from(base64, "base64");
  const out = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assertVideoPosterJpeg(out);
  return out;
}

async function defaultValidateFrame(jpeg: Uint8Array): Promise<void> {
  let meta: Metadata;
  try {
    meta = await sharp(Buffer.from(jpeg), { limitInputPixels: 40_000_000, pages: 1 }).metadata();
  } catch {
    throw new BowerError("MEDIA_PROBE_FAILED", "Video probe returned an undecodable poster JPEG");
  }
  if (
    meta.format !== "jpeg" ||
    !meta.width ||
    !meta.height ||
    meta.width <= 0 ||
    meta.height <= 0
  ) {
    throw new BowerError("MEDIA_PROBE_FAILED", "Video probe returned an invalid poster JPEG");
  }
}

export class VideoPosterProbe {
  private readonly timeoutMs: number;
  private readonly createWindow: (options: BrowserWindowConstructorOptions) => BrowserWindow;
  private readonly validateFrame: (jpeg: Uint8Array) => Promise<void>;
  private readonly probeHtmlOverride: string | undefined;
  private queue: Promise<void> = Promise.resolve();
  private lastSessionKey: string | undefined;

  constructor(options?: VideoPosterProbeOptions) {
    this.timeoutMs = options?.timeoutMs ?? VIDEO_PROBE_TIMEOUT_MS;
    this.createWindow =
      options?.createWindow ?? ((windowOptions) => new BrowserWindow(windowOptions));
    this.validateFrame = options?.validateFrame ?? defaultValidateFrame;
    this.probeHtmlOverride = options?.probeHtmlPath;
  }

  getLastSessionKey(): string | undefined {
    return this.lastSessionKey;
  }

  private runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async runPageProbe(
    mediaUrl: string,
    frameCount: number,
    sampleFractions?: readonly number[],
  ): Promise<RawVideoProbeOutput> {
    const { path: probeHtmlPath, exists: pageExists } = await resolveProbeHtml(
      this.probeHtmlOverride,
    );
    const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(VIDEO_PROBE_HTML)}`;
    const pageUrl = pageExists ? pathToFileURL(probeHtmlPath).href : dataUrl;
    let win: BrowserWindow | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      win = this.createWindow({
        show: false,
        width: 64,
        height: 64,
        backgroundColor: "#000000",
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
          backgroundThrottling: false,
          spellcheck: false,
        },
      });
      const activeWindow = win;
      activeWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      activeWindow.webContents.on("will-navigate", (event, targetUrl) => {
        if (targetUrl !== pageUrl && !targetUrl.startsWith(`${pageUrl}#`)) {
          event.preventDefault();
        }
      });

      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new BowerError(
              "MEDIA_PROBE_FAILED",
              `Video probe timed out after ${this.timeoutMs}ms`,
              { timeoutMs: this.timeoutMs },
            ),
          );
        }, this.timeoutMs);
        timer.unref?.();
      });

      const capturePromise = (async (): Promise<RawVideoProbeOutput> => {
        if (pageExists) {
          await activeWindow.loadFile(probeHtmlPath);
        } else {
          await activeWindow.loadURL(dataUrl);
        }
        const script = buildProbeScript(
          mediaUrl,
          frameCount,
          Math.max(500, this.timeoutMs - 500),
          sampleFractions,
        );
        const outcome = (await activeWindow.webContents.executeJavaScript(
          script,
          true,
        )) as PageProbeOutcome;
        if (!outcome || typeof outcome !== "object" || outcome.ok !== true) {
          throw new BowerError(
            "MEDIA_PROBE_FAILED",
            outcome && typeof outcome === "object" && "error" in outcome && outcome.error
              ? String(outcome.error)
              : "Video probe failed to decode media",
          );
        }
        const width = Number(outcome.width);
        const height = Number(outcome.height);
        const durationMs = Number(outcome.durationMs);
        if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
          throw new BowerError("MEDIA_PROBE_FAILED", "Video probe returned invalid dimensions", {
            width,
            height,
          });
        }
        if (width > MAX_VIDEO_EDGE || height > MAX_VIDEO_EDGE) {
          throw new BowerError(
            "MEDIA_DIMENSIONS_UNSUPPORTED",
            `Video edge exceeds ${MAX_VIDEO_EDGE}px limit`,
            { width, height, maxEdge: MAX_VIDEO_EDGE },
          );
        }
        if (!Number.isFinite(durationMs) || durationMs < 0) {
          throw new BowerError("MEDIA_PROBE_FAILED", "Video probe returned invalid duration", {
            durationMs,
          });
        }
        if (durationMs > MAX_VIDEO_DURATION_MS) {
          throw new BowerError(
            "MEDIA_TOO_LONG",
            `Video duration exceeds ${MAX_VIDEO_DURATION_MS}ms limit`,
            { durationMs, maxDurationMs: MAX_VIDEO_DURATION_MS },
          );
        }
        if (!Array.isArray(outcome.frames) || outcome.frames.length === 0) {
          throw new BowerError("MEDIA_PROBE_FAILED", "Video probe returned no frames");
        }
        const rawTimes = Array.isArray(outcome.timesMs) ? outcome.timesMs : [];
        const frames: Uint8Array[] = [];
        const timesMs: number[] = [];
        let lastFrameError: unknown = null;
        for (let i = 0; i < outcome.frames.length; i += 1) {
          const frameDataUrl = outcome.frames[i];
          if (typeof frameDataUrl !== "string") {
            lastFrameError = new BowerError(
              "MEDIA_PROBE_FAILED",
              "Video probe returned invalid frame data",
            );
            continue;
          }
          try {
            const jpeg = decodeJpegDataUrl(frameDataUrl);
            await this.validateFrame(jpeg);
            frames.push(jpeg);
            timesMs.push(Number(rawTimes[i]) || 0);
          } catch (error) {
            lastFrameError = error;
          }
        }
        if (frames.length === 0) {
          if (BowerError.isBowerError(lastFrameError)) {
            throw lastFrameError;
          }
          throw new BowerError("MEDIA_PROBE_FAILED", "Video probe decoded zero valid frames", {
            cause:
              lastFrameError instanceof Error ? lastFrameError.message : String(lastFrameError),
          });
        }
        return {
          width,
          height,
          durationMs: Math.round(durationMs),
          hasAudio: outcome.hasAudio === true,
          frames,
          timesMs,
        };
      })();
      capturePromise.catch(() => undefined);
      return await Promise.race([capturePromise, timeoutPromise]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
      if (win && !win.isDestroyed()) {
        win.destroy();
      }
    }
  }

  async probePoster(input: VideoSourceInput): Promise<VideoSourceInputResult> {
    if (input.mimeType !== "video/mp4" && input.mimeType !== "video/webm") {
      throw new BowerError(
        "UNSUPPORTED_MEDIA_FORMAT",
        `Unsupported video mime type: ${input.mimeType}`,
      );
    }
    const sha256 = assertSha256Hex(input.sha256, "sha256");
    if (input.sessionKey !== undefined) {
      this.lastSessionKey = input.sessionKey;
    }
    const mediaUrl = buildMediaProbeUrl(sha256, input.sessionKey, input.probeToken);
    const raw = await this.runExclusive(() =>
      this.runPageProbe(
        mediaUrl,
        VIDEO_POSTER_SAMPLE_FRACTIONS.length,
        VIDEO_POSTER_SAMPLE_FRACTIONS,
      ),
    );
    if (raw.frames.length === 0) {
      throw new BowerError("MEDIA_PROBE_FAILED", "Video probe returned no poster frame");
    }
    const posterJpeg = await selectRepresentativePosterFrame(raw.frames);
    return {
      width: raw.width,
      height: raw.height,
      durationMs: raw.durationMs,
      posterJpeg,
      hasAudio: raw.hasAudio,
      sampleFramesJpeg: raw.frames,
    };
  }

  async extractKeyframes(mediaUrl: string, count: number): Promise<VideoKeyframeExtractionResult> {
    if (!Number.isInteger(count) || count < 1 || count > 16) {
      throw new BowerError(
        "VALIDATION_ERROR",
        "Keyframe count must be an integer between 1 and 16",
        {
          count,
        },
      );
    }
    const raw = await this.runExclusive(() => this.runPageProbe(mediaUrl, count));
    return {
      width: raw.width,
      height: raw.height,
      durationMs: raw.durationMs,
      hasAudio: raw.hasAudio,
      frames: raw.frames.map((jpeg, index) => ({
        timeMs: raw.timesMs[index] ?? 0,
        jpeg,
      })),
    };
  }
}

let defaultProbe: VideoPosterProbe | null = null;

export function getDefaultVideoPosterProbe(): VideoPosterProbe {
  if (!defaultProbe) {
    defaultProbe = new VideoPosterProbe();
  }
  return defaultProbe;
}

export function createVideoPosterExtractor(probe?: VideoPosterProbe): VideoPosterExtractor {
  return (input) => (probe ?? getDefaultVideoPosterProbe()).probePoster(input);
}

export const defaultVideoPosterExtractor: VideoPosterExtractor = createVideoPosterExtractor();

export async function extractVideoKeyframes(
  filePath: string,
  count = 4,
  options?: { sessionKey?: string; probe?: VideoPosterProbe },
): Promise<VideoKeyframeExtractionResult> {
  if (!Number.isInteger(count) || count < 1 || count > 16) {
    throw new BowerError("VALIDATION_ERROR", "Keyframe count must be an integer between 1 and 16", {
      count,
    });
  }
  const probe = options?.probe ?? getDefaultVideoPosterProbe();
  let mediaUrl: string;
  if (filePath.startsWith(`${BOWER_MEDIA_SCHEME}://`)) {
    mediaUrl = filePath;
  } else {
    const baseName = path.basename(filePath);
    const match = /^([0-9a-f]{64})\.(mp4|webm)$/i.exec(baseName);
    if (!match?.[1] || !SHA256_HEX_REGEX.test(match[1].toLowerCase())) {
      throw new BowerError(
        "MEDIA_PROBE_FAILED",
        "Keyframe extraction requires a CAS blob path or bower-media URL",
      );
    }
    mediaUrl = buildMediaBlobUrl(
      match[1].toLowerCase(),
      options?.sessionKey ?? probe.getLastSessionKey(),
    );
  }
  return probe.extractKeyframes(mediaUrl, count);
}
