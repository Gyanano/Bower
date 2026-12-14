import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BowerError } from "@bower/shared";
import sharp from "sharp";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  shutdownThumbWorkerPool,
  VaultManager,
  type VideoPosterExtractor,
  type VideoSourceInput,
} from "../index.js";

function ascii(text: string): number[] {
  return Array.from(text, (char) => char.charCodeAt(0));
}

function makeMp4Bytes(): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0, 0, 0, 20], 0);
  bytes.set(ascii("ftyp"), 4);
  bytes.set(ascii("isom"), 8);
  bytes.set([0, 0, 0, 0], 12);
  bytes.set(ascii("isom"), 16);
  return bytes;
}

async function makePosterJpeg(): Promise<Uint8Array> {
  const buffer = await sharp({
    create: { width: 64, height: 48, channels: 3, background: { r: 30, g: 100, b: 200 } },
  })
    .jpeg({ quality: 85 })
    .toBuffer();
  return new Uint8Array(buffer);
}

const tempRoots: string[] = [];
const openManagers: VaultManager[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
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

describe("[NB2] video thumbnail miss uses async fs and always cleans temp posters", () => {
  it("removes temp poster JPEGs when beforeThumbTranscode throws and keeps zero sync fs calls on miss", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-video-nb2-"));
    tempRoots.push(root);
    const poster = await makePosterJpeg();
    let throwBeforeTranscode = false;
    const extractor = vi.fn(async (_input: VideoSourceInput) => ({
      width: 640,
      height: 360,
      durationMs: 2000,
      posterJpeg: poster,
      hasAudio: false,
    })) as unknown as VideoPosterExtractor;
    const manager = new VaultManager({
      cacheRootOverride: path.join(root, "cache"),
      videoPosterExtractor: extractor,
      testHooks: {
        beforeThumbTranscode: () => {
          if (throwBeforeTranscode) {
            throw new BowerError("VAULT_TARGET_MISMATCH", "simulated vault switch");
          }
        },
      },
    });
    openManagers.push(manager);
    const status = await manager.open(path.join(root, "vault"), {
      name: "NB2 Vault",
      createIfMissing: true,
    });
    const cacheDir = status.cacheDir;
    if (!cacheDir) throw new Error("Expected cacheDir");
    const clipPath = path.join(root, "clip.mp4");
    await fsp.writeFile(clipPath, makeMp4Bytes());
    const imported = await manager.importMedia({ filePath: clipPath, title: "NB2 Clip" });
    const sha = imported.inspiration.blobSha256;
    await manager.close();
    await fsp.rm(path.join(cacheDir, "thumbs"), { recursive: true, force: true });
    await manager.open(path.join(root, "vault"), { createIfMissing: false });
    const session = manager.getSessionRef();
    throwBeforeTranscode = true;
    await expect(manager.resolveOrGenerateThumbEntry(sha, 480, session)).rejects.toMatchObject({
      code: "VAULT_TARGET_MISMATCH",
    });
    const tmpDir = path.join(cacheDir, "thumbs", ".tmp");
    expect(fs.existsSync(tmpDir) ? await fsp.readdir(tmpDir) : []).toEqual([]);

    throwBeforeTranscode = false;
    const existsSpy = vi.spyOn(fs, "existsSync");
    const statSpy = vi.spyOn(fs, "statSync");
    const lstatSpy = vi.spyOn(fs, "lstatSync");
    const readSpy = vi.spyOn(fs, "readFileSync");
    const realpathSpy = vi.spyOn(fs.realpathSync, "native");
    const regenerated = await manager.resolveOrGenerateThumbEntry(sha, 480, session);
    expect(regenerated.cacheHit).toBe(false);
    expect(existsSpy).not.toHaveBeenCalled();
    expect(statSpy).not.toHaveBeenCalled();
    expect(lstatSpy).not.toHaveBeenCalled();
    expect(readSpy).not.toHaveBeenCalled();
    expect(realpathSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(tmpDir) ? await fsp.readdir(tmpDir) : []).toEqual([]);
  });
});
