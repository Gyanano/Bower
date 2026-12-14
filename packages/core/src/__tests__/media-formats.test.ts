import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  MAX_GIF_BYTES,
  MAX_VIDEO_BYTES,
  MAX_VIDEO_DURATION_MS,
  MAX_VIDEO_EDGE,
  THUMB_SIZES,
} from "@bower/shared";
import sharp from "sharp";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  CasStore,
  computeSha256,
  type DetectedMediaFormat,
  detectImageFormat,
  detectMediaFormat,
  getMaxBytesForMediaFormat,
  inspectAndGenerateThumb,
  isMediaExtensionCompatible,
  MAX_IMAGE_BYTES,
  resolveSafeThumbFilePath,
  shutdownThumbWorkerPool,
  VaultManager,
  type VideoPosterExtractor,
  type VideoSourceInput,
} from "../index.js";

const tempRoots: string[] = [];
const openManagers: VaultManager[] = [];

afterEach(async () => {
  for (const manager of openManagers.splice(0)) {
    await manager.close().catch(() => undefined);
  }
  for (const root of tempRoots.splice(0)) {
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

afterAll(async () => {
  await shutdownThumbWorkerPool();
});

async function makeRoot(prefix: string): Promise<string> {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempRoots.push(root);
  return root;
}

function ascii(text: string): number[] {
  return Array.from(text, (char) => char.charCodeAt(0));
}

function makeMp4Bytes(majorBrand = "isom", compatibleBrand = "isom"): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0, 0, 0, 20], 0);
  bytes.set(ascii("ftyp"), 4);
  bytes.set(ascii(majorBrand), 8);
  bytes.set([0, 0, 0, 0], 12);
  bytes.set(ascii(compatibleBrand), 16);
  return bytes;
}

function makeWebmBytes(docType = "webm"): Uint8Array {
  const bytes = new Uint8Array(8 + docType.length);
  bytes.set([0x1a, 0x45, 0xdf, 0xa3], 0);
  bytes[4] = 0x9f;
  bytes[5] = 0x42;
  bytes[6] = 0x82;
  bytes[7] = 0x80 | docType.length;
  bytes.set(ascii(docType), 8);
  return bytes;
}

async function makePosterJpeg(width = 320, height = 180): Promise<Uint8Array> {
  const buffer = await sharp({
    create: { width, height, channels: 3, background: { r: 36, g: 118, b: 214 } },
  })
    .jpeg({ quality: 85 })
    .toBuffer();
  return new Uint8Array(buffer);
}

async function makeAnimatedGif(): Promise<Uint8Array> {
  const width = 8;
  const height = 8;
  const raw = Buffer.alloc(width * height * 4 * 2);
  for (let i = 0; i < width * height; i += 1) {
    raw[i * 4] = 240;
    raw[i * 4 + 3] = 255;
  }
  for (let i = width * height; i < width * height * 2; i += 1) {
    raw[i * 4 + 1] = 220;
    raw[i * 4 + 3] = 255;
  }
  const buffer = await sharp(raw, {
    raw: { width, height: height * 2, channels: 4, pageHeight: height },
  })
    .gif({ delay: [120, 230], loop: 0 })
    .toBuffer();
  return new Uint8Array(buffer);
}

function createMockExtractor(
  options: {
    posterJpeg?: Uint8Array;
    failure?: Error;
    width?: number;
    height?: number;
    durationMs?: number;
    hasAudio?: boolean;
  } = {},
) {
  const probe = vi.fn(async (_input: VideoSourceInput) => {
    if (options.failure) {
      throw options.failure;
    }
    const posterJpeg = options.posterJpeg ?? (await makePosterJpeg());
    return {
      width: options.width ?? 1280,
      height: options.height ?? 720,
      durationMs: options.durationMs ?? 5000,
      posterJpeg,
      hasAudio: options.hasAudio ?? true,
    };
  });
  return { probe, extractor: probe as unknown as VideoPosterExtractor };
}

async function createVideoVault(prefix: string, extractor?: VideoPosterExtractor) {
  const root = await makeRoot(prefix);
  const vaultDir = path.join(root, "vault");
  const cacheRoot = path.join(root, "cache");
  const manager = new VaultManager({
    cacheRootOverride: cacheRoot,
    ...(extractor ? { videoPosterExtractor: extractor } : {}),
  });
  openManagers.push(manager);
  const status = await manager.open(vaultDir, { name: "Media Vault", createIfMissing: true });
  return { root, vaultDir, cacheRoot, manager, status };
}

async function writeFixture(root: string, fileName: string, bytes: Uint8Array): Promise<string> {
  const filePath = path.join(root, fileName);
  await fsp.writeFile(filePath, bytes);
  return filePath;
}

describe("media magic detection", () => {
  it("detects MP4 brands and compatible ISO BMFF brands without misclassifying AVIF", () => {
    for (const brand of ["isom", "mp42", "avc1", "mp41", "M4V "]) {
      expect(detectMediaFormat(makeMp4Bytes(brand))).toEqual({
        mimeType: "video/mp4",
        ext: "mp4",
      });
    }
    expect(detectMediaFormat(makeMp4Bytes("ac-3", "isom"))).toEqual({
      mimeType: "video/mp4",
      ext: "mp4",
    });
    const avif = new Uint8Array([0, 0, 0, 32, ...ascii("ftyp"), ...ascii("avif"), 0, 0, 0, 0]);
    expect(detectMediaFormat(avif)).toEqual({ mimeType: "image/avif", ext: "avif" });
  });

  it("detects WebM EBML only with a webm DocType", () => {
    expect(detectMediaFormat(makeWebmBytes("webm"))).toEqual({
      mimeType: "video/webm",
      ext: "webm",
    });
  });

  it("rejects MKV, MOV, unknown EBML, heic/mif1, unknown brands and forged payloads", () => {
    for (const bytes of [
      makeWebmBytes("matroska"),
      new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0, 0, 0]),
      makeMp4Bytes("qt  ", "qt  "),
      makeMp4Bytes("heic", "heic"),
      makeMp4Bytes("mif1", "mif1"),
      makeMp4Bytes("xxxx", "yyyy"),
      new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
    ]) {
      expect(() => detectMediaFormat(bytes)).toThrowError(
        expect.objectContaining({ code: "UNSUPPORTED_MEDIA_FORMAT" }),
      );
    }
    expect(() => detectMediaFormat(new Uint8Array(8))).toThrowError(
      expect.objectContaining({ code: "UNSUPPORTED_MEDIA_FORMAT" }),
    );
  });

  it("keeps detectImageFormat image-only and rejects video signatures", () => {
    expect(() => detectImageFormat(makeMp4Bytes("isom"))).toThrowError(
      expect.objectContaining({ code: "UNSUPPORTED_IMAGE_FORMAT" }),
    );
    expect(() => detectImageFormat(makeWebmBytes("webm"))).toThrowError(
      expect.objectContaining({ code: "UNSUPPORTED_IMAGE_FORMAT" }),
    );
  });

  it("validates extension compatibility and per-format byte caps", () => {
    const mp4 = detectMediaFormat(makeMp4Bytes("isom"));
    const webm = detectMediaFormat(makeWebmBytes("webm"));
    const jpeg: DetectedMediaFormat = { mimeType: "image/jpeg", ext: "jpg" };
    const gif: DetectedMediaFormat = { mimeType: "image/gif", ext: "gif" };
    expect(isMediaExtensionCompatible(".mp4", mp4)).toBe(true);
    expect(isMediaExtensionCompatible("MP4", mp4)).toBe(true);
    expect(isMediaExtensionCompatible(".webm", webm)).toBe(true);
    expect(isMediaExtensionCompatible(".mkv", webm)).toBe(false);
    expect(isMediaExtensionCompatible(".png", mp4)).toBe(false);
    expect(isMediaExtensionCompatible("jpeg", jpeg)).toBe(true);
    expect(isMediaExtensionCompatible("jpg", jpeg)).toBe(true);
    expect(isMediaExtensionCompatible("", mp4)).toBe(true);
    expect(getMaxBytesForMediaFormat({ mimeType: "image/png", ext: "png" })).toBe(MAX_IMAGE_BYTES);
    expect(getMaxBytesForMediaFormat(gif)).toBe(MAX_GIF_BYTES);
    expect(getMaxBytesForMediaFormat(mp4)).toBe(MAX_VIDEO_BYTES);
    expect(getMaxBytesForMediaFormat(webm)).toBe(MAX_VIDEO_BYTES);
  });
});

describe("CAS media storage", () => {
  it("stores MP4 and WebM blobs with canonical extensions and rejects MKV/MOV", async () => {
    const root = await makeRoot("bower-cas-media-");
    const vaultDir = path.join(root, "vault");
    await fsp.mkdir(vaultDir, { recursive: true });
    const cas = new CasStore(vaultDir);

    const mp4 = makeMp4Bytes("mp42");
    const storedMp4 = await cas.putBlob(mp4);
    expect(storedMp4).toMatchObject({ mimeType: "video/mp4", ext: "mp4", deduplicated: false });
    expect(storedMp4.relPath).toBe(
      `inspirations/blobs/${storedMp4.sha256.slice(0, 2)}/${storedMp4.sha256}.mp4`,
    );
    expect(cas.findBlobBySha256(storedMp4.sha256)).toMatchObject({ ext: "mp4" });

    const webm = makeWebmBytes("webm");
    const storedWebm = await cas.putBlob(webm);
    expect(storedWebm).toMatchObject({ mimeType: "video/webm", ext: "webm" });
    expect(cas.findBlobBySha256(storedWebm.sha256)).toMatchObject({ ext: "webm" });

    await expect(cas.putBlob(makeWebmBytes("matroska"))).rejects.toMatchObject({
      code: "UNSUPPORTED_MEDIA_FORMAT",
    });
    await expect(cas.putBlob(makeMp4Bytes("qt  ", "qt  "))).rejects.toMatchObject({
      code: "UNSUPPORTED_MEDIA_FORMAT",
    });
    await expect(cas.putBlob(new Uint8Array(MAX_IMAGE_BYTES + 1))).rejects.toMatchObject({
      code: "FILE_TOO_LARGE",
    });
  });
});

describe("video media import and poster thumbnails", () => {
  it("imports a video through filePath, persists plaintext meta and all four WebP thumbs", async () => {
    const posterJpeg = await makePosterJpeg();
    const mock = createMockExtractor({ posterJpeg, hasAudio: true, durationMs: 5000 });
    const { root, vaultDir, manager, status } = await createVideoVault(
      "bower-video-import-",
      mock.extractor,
    );
    const filePath = await writeFixture(root, "demo-clip.mp4", makeMp4Bytes("isom"));

    const imported = await manager.importMedia({
      filePath,
      title: "Demo Clip",
      captureSource: "drop",
      tags: ["clip"],
    });

    expect(imported.inspiration).toMatchObject({
      mediaKind: "video",
      mimeType: "video/mp4",
      ext: "mp4",
      width: 1280,
      height: 720,
      durationMs: 5000,
      hasAudio: true,
      posterSha256: computeSha256(posterJpeg),
    });
    expect(imported.inspiration.sizeBytes).toBe(makeMp4Bytes("isom").byteLength);
    expect(imported.inspiration.paletteOklch.length).toBeGreaterThan(0);
    expect(mock.probe).toHaveBeenCalledTimes(1);
    const probeCall = mock.probe.mock.calls[0]?.[0] as {
      absPath: string;
      sha256: string;
      mimeType: string;
      sessionKey?: string;
    };
    expect(probeCall.mimeType).toBe("video/mp4");
    expect(probeCall.sha256).toBe(imported.inspiration.blobSha256);
    expect(probeCall.absPath.endsWith(`.mp4`)).toBe(true);
    expect(probeCall.sessionKey).toMatch(/^[1-9][0-9]*-[0-9a-f]{12}$/);

    const metaPath = path.join(vaultDir, "inspirations", "meta", `${imported.inspiration.id}.json`);
    const rawMeta = JSON.parse(await fsp.readFile(metaPath, "utf8")) as Record<string, unknown>;
    expect(rawMeta.mediaKind).toBe("video");
    expect(rawMeta.durationMs).toBe(5000);
    expect(rawMeta.posterSha256).toBe(computeSha256(posterJpeg));
    expect(rawMeta.hasAudio).toBe(true);

    const cacheDir = status.cacheDir;
    if (!cacheDir) throw new Error("Expected cacheDir");
    for (const size of THUMB_SIZES) {
      const thumbPath = resolveSafeThumbFilePath(
        vaultDir,
        cacheDir,
        imported.inspiration.blobSha256,
        size,
      );
      expect(fs.existsSync(thumbPath)).toBe(true);
    }

    expect(manager.listInspirations({ mediaKind: "video" })).toHaveLength(1);
    expect(manager.listInspirations({ mediaKind: "image" })).toHaveLength(0);
    const page = manager.listInspirationsPage({ mediaKind: "video", limit: 10 });
    expect(page.total).toBe(1);
    expect(page.items[0]?.id).toBe(imported.inspiration.id);
  });

  it("rejects videos exceeding duration or edge limits and leaves no half-written state", async () => {
    const longMock = createMockExtractor({ durationMs: MAX_VIDEO_DURATION_MS + 1 });
    const longVault = await createVideoVault("bower-video-long-", longMock.extractor);
    const longFile = await writeFixture(longVault.root, "long.mp4", makeMp4Bytes("isom"));
    await expect(longVault.manager.importMedia({ filePath: longFile })).rejects.toMatchObject({
      code: "MEDIA_TOO_LONG",
    });
    expect(longVault.manager.listInspirations()).toHaveLength(0);
    const longBlobRoot = path.join(longVault.vaultDir, "inspirations", "blobs");
    expect(fs.existsSync(longBlobRoot) ? await fsp.readdir(longBlobRoot) : []).toEqual([]);

    const hugeMock = createMockExtractor({
      width: MAX_VIDEO_EDGE + 16,
      height: 1080,
    });
    const hugeVault = await createVideoVault("bower-video-huge-", hugeMock.extractor);
    const hugeFile = await writeFixture(hugeVault.root, "huge.mp4", makeMp4Bytes("isom"));
    await expect(hugeVault.manager.importMedia({ filePath: hugeFile })).rejects.toMatchObject({
      code: "MEDIA_DIMENSIONS_UNSUPPORTED",
    });
    expect(hugeVault.manager.listInspirations()).toHaveLength(0);

    const failMock = createMockExtractor({ failure: new Error("decoder unavailable") });
    const failVault = await createVideoVault("bower-video-fail-", failMock.extractor);
    const failFile = await writeFixture(failVault.root, "broken.mp4", makeMp4Bytes("isom"));
    await expect(failVault.manager.importMedia({ filePath: failFile })).rejects.toBeInstanceOf(
      Error,
    );
    expect(failVault.manager.listInspirations()).toHaveLength(0);
    const failBlobRoot = path.join(failVault.vaultDir, "inspirations", "blobs");
    expect(fs.existsSync(failBlobRoot) ? await fsp.readdir(failBlobRoot) : []).toEqual([]);
    const failMetaRoot = path.join(failVault.vaultDir, "inspirations", "meta");
    expect(fs.existsSync(failMetaRoot) ? await fsp.readdir(failMetaRoot) : []).toEqual([]);
    const failCacheDir = failVault.status.cacheDir;
    if (failCacheDir) {
      const thumbsRoot = path.join(failCacheDir, "thumbs");
      expect(fs.existsSync(thumbsRoot) ? await fsp.readdir(thumbsRoot) : []).toEqual([]);
    }
  });

  it("rejects forged extensions, traversal paths, symlinks, vault-internal paths and missing probes", async () => {
    const mock = createMockExtractor();
    const { root, vaultDir, manager } = await createVideoVault(
      "bower-video-reject-",
      mock.extractor,
    );

    const pngBytes = new Uint8Array(
      await sharp({ create: { width: 16, height: 16, channels: 3, background: "#3366cc" } })
        .png()
        .toBuffer(),
    );
    const forgedPng = await writeFixture(root, "fake.mp4", pngBytes);
    await expect(manager.importMedia({ filePath: forgedPng })).rejects.toMatchObject({
      code: "UNSUPPORTED_MEDIA_FORMAT",
    });

    const wrongExt = await writeFixture(root, "wrong.mkv", makeMp4Bytes("isom"));
    await expect(manager.importMedia({ filePath: wrongExt })).rejects.toMatchObject({
      code: "UNSUPPORTED_MEDIA_FORMAT",
    });

    const movFile = await writeFixture(root, "movie.mp4", makeMp4Bytes("qt  ", "qt  "));
    await expect(manager.importMedia({ filePath: movFile })).rejects.toMatchObject({
      code: "UNSUPPORTED_MEDIA_FORMAT",
    });

    await expect(manager.importMedia({ filePath: "../escape.mp4" })).rejects.toMatchObject({
      code: "PATH_TRAVERSAL",
    });

    const outsideDir = path.join(root, "outside-dir");
    await fsp.mkdir(outsideDir, { recursive: true });
    const junctionPath = path.join(root, "linked-dir");
    fs.symlinkSync(outsideDir, junctionPath, process.platform === "win32" ? "junction" : "dir");
    await expect(manager.importMedia({ filePath: junctionPath })).rejects.toMatchObject({
      code: "PATH_TRAVERSAL",
    });

    const insideVaultPath = path.join(vaultDir, "inspirations", "meta", "inside.mp4");
    await fsp.writeFile(insideVaultPath, makeMp4Bytes("isom"));
    await expect(manager.importMedia({ filePath: insideVaultPath })).rejects.toMatchObject({
      code: "PATH_TRAVERSAL",
    });

    const noProbeVault = await createVideoVault("bower-video-no-probe-");
    const noProbeFile = await writeFixture(noProbeVault.root, "noprobe.mp4", makeMp4Bytes("isom"));
    await expect(noProbeVault.manager.importMedia({ filePath: noProbeFile })).rejects.toMatchObject(
      { code: "MEDIA_PROBE_FAILED" },
    );
    expect(noProbeVault.manager.listInspirations()).toHaveLength(0);
  });

  it("enriches GIF metadata with durationMs/frameCount while keeping static first-frame thumbs", async () => {
    const gifBytes = await makeAnimatedGif();
    const { root, manager, status } = await createVideoVault("bower-gif-import-");
    const gifPath = await writeFixture(root, "anim.gif", gifBytes);

    const imported = await manager.importMedia({ filePath: gifPath, title: "Animated GIF" });
    expect(imported.inspiration).toMatchObject({
      mediaKind: "gif",
      mimeType: "image/gif",
      ext: "gif",
      frameCount: 2,
      durationMs: 350,
    });
    expect(imported.inspiration.width).toBe(8);
    expect(imported.inspiration.height).toBe(8);
    expect(imported.inspiration.posterSha256).toBeUndefined();

    const direct = await inspectAndGenerateThumb({
      source: gifBytes,
      sha256: computeSha256(gifBytes),
      vaultDir: path.join(root, "vault"),
      cacheDir: status.cacheDir ?? path.join(root, "cache"),
      extraSizes: [96, 240],
    });
    expect(direct.mediaKind).toBe("gif");
    expect(direct.frameCount).toBe(2);
    expect(direct.durationMs).toBe(350);
  });
});

describe("video poster thumbnail branch with LRU guard", () => {
  it("regenerates video thumbs on demand through the injected probe and keeps warm LRU p95 < 3ms", async () => {
    const posterJpeg = await makePosterJpeg(480, 270);
    const mock = createMockExtractor({ posterJpeg });
    const { root, vaultDir, cacheRoot, manager, status } = await createVideoVault(
      "bower-video-ondemand-",
      mock.extractor,
    );
    const filePath = await writeFixture(root, "ondemand.mp4", makeMp4Bytes("mp42"));
    const imported = await manager.importMedia({ filePath, title: "On Demand" });
    const sha = imported.inspiration.blobSha256;
    expect(mock.probe).toHaveBeenCalledTimes(1);

    const cacheDir = status.cacheDir;
    if (!cacheDir) throw new Error("Expected cacheDir");
    await fsp.rm(path.join(cacheDir, "thumbs"), { recursive: true, force: true });
    await manager.close();

    const reopened = new VaultManager({
      cacheRootOverride: cacheRoot,
      videoPosterExtractor: mock.extractor,
    });
    openManagers.push(reopened);
    const reopenedStatus = await reopened.open(vaultDir, { createIfMissing: false });
    const session = {
      vaultInstanceKey: reopenedStatus.vaultInstanceKey,
      vaultEpoch: reopenedStatus.vaultEpoch,
    };

    const regenerated = await reopened.resolveOrGenerateThumbEntry(sha, 240, session);
    expect(regenerated.cacheHit).toBe(false);
    expect(regenerated.workerThreadId).not.toBeNull();
    expect(mock.probe).toHaveBeenCalledTimes(2);
    const thumbMeta = await sharp(await fsp.readFile(regenerated.thumbAbsPath)).metadata();
    expect(thumbMeta.format).toBe("webp");
    expect(thumbMeta.width).toBe(240);
    const tmpDir = path.join(cacheDir, "thumbs", ".tmp");
    if (fs.existsSync(tmpDir)) {
      expect(await fsp.readdir(tmpDir)).toEqual([]);
    }

    const durations: number[] = [];
    for (let i = 0; i < 100; i += 1) {
      const t0 = performance.now();
      const resolved = await reopened.resolveOrGenerateThumbEntry(sha, 240, session);
      durations.push(performance.now() - t0);
      expect(resolved.cacheHit).toBe(true);
      expect(resolved.etag).toContain(`-${sha}-240`);
    }
    durations.sort((a, b) => a - b);
    const p95 =
      durations[Math.min(durations.length - 1, Math.ceil(0.95 * durations.length) - 1)] ?? 0;
    expect(p95).toBeLessThan(3);
    expect(mock.probe).toHaveBeenCalledTimes(2);
  });
});
