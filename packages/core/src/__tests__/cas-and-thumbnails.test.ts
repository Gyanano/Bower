import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { ImageExt } from "@bower/shared";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import {
  CasStore,
  computeSha256,
  detectImageFormat,
  getThumbPath,
  inspectAndGenerateThumb,
  MAX_IMAGE_BYTES,
  mimeTypeFromExt,
  resolveCanonicalPath,
  THUMB_WIDTH,
} from "../index.js";
import {
  cleanupTestEnvironment,
  collectFilesRecursive,
  createSamplePng,
  createTempWorkspace,
  listBlobRelativePaths,
  listRelativeFiles,
  openTestVault,
} from "./test-fixtures.js";

afterEach(async () => {
  await cleanupTestEnvironment();
});

function magicBytes(prefix: number[], length = 16): Uint8Array {
  const bytes = new Uint8Array(length);
  prefix.forEach((value, index) => {
    bytes[index] = value;
  });
  return bytes;
}

function ascii(text: string): number[] {
  return Array.from(text, (char) => char.charCodeAt(0));
}

describe("image format detection and digests", () => {
  it("detects PNG/JPEG/WEBP/GIF/AVIF from magic bytes", async () => {
    const png = new Uint8Array(await createSamplePng({ width: 64, height: 64 }));
    expect(detectImageFormat(png)).toEqual({ mimeType: "image/png", ext: "png" });

    expect(detectImageFormat(magicBytes([0xff, 0xd8, 0xff, 0xe0]))).toEqual({
      mimeType: "image/jpeg",
      ext: "jpg",
    });
    expect(detectImageFormat(magicBytes([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP")]))).toEqual(
      {
        mimeType: "image/webp",
        ext: "webp",
      },
    );
    expect(detectImageFormat(magicBytes(ascii("GIF89a")))).toEqual({
      mimeType: "image/gif",
      ext: "gif",
    });
    expect(
      detectImageFormat(magicBytes([0, 0, 0, 32, ...ascii("ftyp"), ...ascii("avif")])),
    ).toEqual({ mimeType: "image/avif", ext: "avif" });
  });

  it("rejects tiny or unrecognized payloads", () => {
    expect(() => detectImageFormat(new Uint8Array(8))).toThrow(/too small or unsupported/);
    expect(() => detectImageFormat(magicBytes([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow(
      /Unsupported image file signature/,
    );
  });

  it("computes SHA-256 over the exact bytes and maps extensions to mime types", async () => {
    const png = await createSamplePng({ width: 40, height: 30 });
    const expected = crypto.createHash("sha256").update(png).digest("hex");

    expect(computeSha256(new Uint8Array(png))).toBe(expected);

    const mapping: Array<[ImageExt, string]> = [
      ["png", "image/png"],
      ["jpg", "image/jpeg"],
      ["jpeg", "image/jpeg"],
      ["webp", "image/webp"],
      ["gif", "image/gif"],
      ["avif", "image/avif"],
    ];
    for (const [ext, mimeType] of mapping) {
      expect(mimeTypeFromExt(ext)).toBe(mimeType);
    }
  });
});

describe("content-addressable blob store", () => {
  it("stores blobs at inspirations/blobs/<sha[0:2]>/<sha>.<ext> with no UUID suffix", async () => {
    const workspace = await createTempWorkspace();
    await fsp.mkdir(workspace.vaultDir, { recursive: true });
    const cas = new CasStore(workspace.vaultDir);
    const png = await createSamplePng({ width: 320, height: 200 });
    const sha = computeSha256(new Uint8Array(png));

    const stored = await cas.putBlob(new Uint8Array(png));

    expect(stored.sha256).toBe(sha);
    expect(stored.deduplicated).toBe(false);
    expect(stored.relPath).toBe(`inspirations/blobs/${sha.slice(0, 2)}/${sha}.png`);
    const canonicalVaultDir = resolveCanonicalPath(workspace.vaultDir);
    expect(stored.absPath).toBe(
      path.join(canonicalVaultDir, "inspirations", "blobs", sha.slice(0, 2), `${sha}.png`),
    );
    expect(path.basename(stored.absPath)).toBe(`${sha}.png`);

    const shardEntries = await fsp.readdir(path.dirname(stored.absPath));
    expect(shardEntries).toEqual([`${sha}.png`]);
    expect(listBlobRelativePaths(workspace.vaultDir)).toEqual([`${sha.slice(0, 2)}/${sha}.png`]);

    const found = cas.findBlobBySha256(sha);
    expect(found).toMatchObject({ sha256: sha, ext: "png" });
    expect(cas.findBlobBySha256("0".repeat(64))).toBeNull();
  });

  it("deduplicates identical images so only one blob file exists on disk", async () => {
    const workspace = await createTempWorkspace();
    await fsp.mkdir(workspace.vaultDir, { recursive: true });
    const cas = new CasStore(workspace.vaultDir);
    const png = new Uint8Array(await createSamplePng({ width: 300, height: 200 }));

    const first = await cas.putBlob(png);
    const second = await cas.putBlob(png);

    expect(first.deduplicated).toBe(false);
    expect(second.deduplicated).toBe(true);
    expect(second.sha256).toBe(first.sha256);
    expect(second.absPath).toBe(first.absPath);
    expect(listBlobRelativePaths(workspace.vaultDir)).toEqual([
      `${first.sha256.slice(0, 2)}/${first.sha256}.png`,
    ]);
  });

  it("refuses payloads above MAX_IMAGE_BYTES before touching the filesystem", async () => {
    const workspace = await createTempWorkspace();
    await fsp.mkdir(workspace.vaultDir, { recursive: true });
    const cas = new CasStore(workspace.vaultDir);
    const oversized = new Uint8Array(MAX_IMAGE_BYTES + 1);

    await expect(cas.putBlob(oversized)).rejects.toMatchObject({ code: "FILE_TOO_LARGE" });
    expect(collectFilesRecursive(workspace.vaultDir)).toEqual([]);
  });
});

describe("threshold thumbnails in the OS cache", () => {
  it("writes a 480px-wide WebP thumbnail outside the Vault", async () => {
    const workspace = await createTempWorkspace();
    await fsp.mkdir(workspace.vaultDir, { recursive: true });
    const png = await createSamplePng({ width: 1200, height: 800 });
    const sha = computeSha256(new Uint8Array(png));

    const result = await inspectAndGenerateThumb({
      source: new Uint8Array(png),
      sha256: sha,
      vaultDir: workspace.vaultDir,
      cacheDir: workspace.cacheRoot,
    });

    expect(result.width).toBe(1200);
    expect(result.height).toBe(800);
    expect(result.generated).toBe(true);
    const canonicalCacheRoot = resolveCanonicalPath(workspace.cacheRoot);
    expect(result.thumbPath).toBe(getThumbPath(canonicalCacheRoot, sha));
    expect(result.thumbPath.startsWith(canonicalCacheRoot)).toBe(true);

    const thumb = await sharp(await fsp.readFile(result.thumbPath)).metadata();
    expect(thumb.format).toBe("webp");
    expect(thumb.width).toBe(THUMB_WIDTH);
    expect(thumb.height).toBe(320);

    const again = await inspectAndGenerateThumb({
      source: new Uint8Array(png),
      sha256: sha,
      vaultDir: workspace.vaultDir,
      cacheDir: workspace.cacheRoot,
    });
    expect(again.generated).toBe(false);

    // [A-N4] Corrupt 0-byte leftover thumbnail in OS cache triggers automatic regeneration
    await fsp.writeFile(result.thumbPath, new Uint8Array(0));
    expect(fs.statSync(result.thumbPath).size).toBe(0);
    const recovered = await inspectAndGenerateThumb({
      source: new Uint8Array(png),
      sha256: sha,
      vaultDir: workspace.vaultDir,
      cacheDir: workspace.cacheRoot,
    });
    expect(recovered.generated).toBe(true);
    const recoveredBytes = await fsp.readFile(recovered.thumbPath);
    expect(recoveredBytes.byteLength).toBeGreaterThan(0);
    expect(recoveredBytes.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(recoveredBytes.subarray(8, 12).toString("ascii")).toBe("WEBP");

    expect(listRelativeFiles(workspace.vaultDir).filter((file) => file.endsWith(".webp"))).toEqual(
      [],
    );
  });

  it("does not upscale small images and keeps zero thumbnails inside the Vault", async () => {
    const workspace = await createTempWorkspace();
    await fsp.mkdir(workspace.vaultDir, { recursive: true });
    const png = await createSamplePng({ width: 200, height: 150, rgb: [240, 120, 40] });
    const sha = computeSha256(new Uint8Array(png));

    const result = await inspectAndGenerateThumb({
      source: new Uint8Array(png),
      sha256: sha,
      vaultDir: workspace.vaultDir,
      cacheDir: workspace.cacheRoot,
    });

    const thumb = await sharp(await fsp.readFile(result.thumbPath)).metadata();
    expect(thumb.format).toBe("webp");
    expect(thumb.width).toBe(200);
    expect(thumb.height).toBe(150);

    expect(fs.existsSync(result.thumbPath)).toBe(true);
    expect(listRelativeFiles(workspace.vaultDir)).toEqual([]);
    expect(collectFilesRecursive(workspace.vaultDir).some((file) => file.endsWith(".webp"))).toBe(
      false,
    );
  });

  it("refuses to place thumbnails inside the Vault directory", async () => {
    const workspace = await createTempWorkspace();
    await fsp.mkdir(workspace.vaultDir, { recursive: true });
    const png = await createSamplePng({ width: 100, height: 100 });

    await expect(
      inspectAndGenerateThumb({
        source: new Uint8Array(png),
        sha256: computeSha256(new Uint8Array(png)),
        vaultDir: workspace.vaultDir,
        cacheDir: path.join(workspace.vaultDir, "cache"),
      }),
    ).rejects.toMatchObject({ code: "CACHE_INSIDE_VAULT" });
  });
});

describe("reference counting and CAS garbage collection", () => {
  it("keeps a blob while another inspiration references it, then GCs it", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "GC Vault" });
    const cacheDir = vault.getStatus().cacheDir;
    if (!cacheDir) {
      throw new Error("Expected an OS cache directory after opening the Vault");
    }

    const png = await createSamplePng({ width: 640, height: 480 });
    const base64 = png.toString("base64");

    const first = await vault.importImage({
      bytesBase64: base64,
      fileName: "first.png",
      title: "First Reference",
    });
    const second = await vault.importImage({
      bytesBase64: base64,
      fileName: "second.png",
      title: "Second Reference",
    });

    expect(first.deduplicated).toBe(false);
    expect(second.deduplicated).toBe(true);
    const sha = first.inspiration.blobSha256;
    expect(second.inspiration.blobSha256).toBe(sha);

    const blobPath = path.join(
      workspace.vaultDir,
      "inspirations",
      "blobs",
      sha.slice(0, 2),
      `${sha}.png`,
    );
    expect(fs.existsSync(blobPath)).toBe(true);
    expect(listBlobRelativePaths(workspace.vaultDir)).toEqual([`${sha.slice(0, 2)}/${sha}.png`]);

    const cas = new CasStore(workspace.vaultDir);
    expect((await cas.computeRefCountsFromMeta()).get(sha)).toBe(2);

    const deleteFirst = await vault.deleteInspiration({
      id: first.inspiration.id,
      collectGarbage: true,
    });
    expect(deleteFirst.removedBlobCount).toBe(0);
    expect(fs.existsSync(blobPath)).toBe(true);
    expect((await cas.computeRefCountsFromMeta()).get(sha)).toBe(1);

    const deleteLast = await vault.deleteInspiration({
      id: second.inspiration.id,
      collectGarbage: true,
    });
    expect(deleteLast.removedBlobCount).toBe(1);
    expect(fs.existsSync(blobPath)).toBe(false);
    expect(fs.existsSync(getThumbPath(cacheDir, sha))).toBe(false);
    expect(listBlobRelativePaths(workspace.vaultDir)).toEqual([]);
    expect((await cas.computeRefCountsFromMeta()).get(sha)).toBeUndefined();
  });

  it("collectGarbage leaves referenced blobs untouched", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace);
    const png = await createSamplePng({ width: 500, height: 400 });
    const imported = await vault.importImage({
      bytesBase64: png.toString("base64"),
      fileName: "kept.png",
      title: "Kept",
    });
    const sha = imported.inspiration.blobSha256;
    const cas = new CasStore(workspace.vaultDir);

    const gc = await cas.collectGarbage();
    expect(gc.removedBlobCount).toBe(0);
    expect(gc.removedBlobs).toEqual([]);
    expect(fs.existsSync(cas.getBlobAbsPath(sha, "png"))).toBe(true);
  });
});
