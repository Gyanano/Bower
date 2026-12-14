import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { VaultManager } from "@bower/core";
import { formatMediaSessionKey } from "@bower/shared";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  parseRangeHeader,
  registerMediaProtocolHandler,
  registerMediaSchemePrivileges,
} from "../media-protocol.js";

const electronMock = vi.hoisted(() => ({
  mediaHandler: null as null | ((request: Request) => Promise<Response>),
}));

vi.mock("electron", () => ({
  protocol: {
    registerSchemesAsPrivileged: () => undefined,
    handle: (_scheme: string, handler: (request: Request) => Promise<Response>) => {
      electronMock.mediaHandler = handler;
    },
  },
}));

async function callMedia(url: string, init?: RequestInit): Promise<Response> {
  const handler = electronMock.mediaHandler;
  if (!handler) {
    throw new Error("bower-media handler was not registered");
  }
  return handler(new Request(url, init));
}

describe("bower-media single-range protocol", () => {
  let root = "";
  let vault: VaultManager | null = null;
  let sha = "";
  let sourceBytes = Buffer.alloc(0);
  let sessionKey = "";
  let blobUrl = "";

  beforeAll(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-media-range-"));
    vault = new VaultManager({ cacheRootOverride: path.join(root, "cache") });
    const status = await vault.open(path.join(root, "vault"), {
      name: "Range Vault",
      createIfMissing: true,
    });
    sessionKey = formatMediaSessionKey({
      vaultEpoch: status.vaultEpoch,
      vaultInstanceKey: status.vaultInstanceKey,
    });

    const png = await sharp({
      create: { width: 640, height: 480, channels: 3, background: { r: 40, g: 120, b: 220 } },
    })
      .png()
      .toBuffer();
    const imported = await vault.importImage({
      bytes: new Uint8Array(png),
      fileName: "range-source.png",
      title: "Range Source",
    });
    sha = imported.inspiration.blobSha256;
    const resolved = await vault.resolveBlobFileAsync(sha);
    sourceBytes = await fsp.readFile(resolved.absPath);
    blobUrl = `bower-media://blob/${sha}?v=${sessionKey}`;
    expect(sourceBytes.byteLength).toBeGreaterThan(64);

    registerMediaSchemePrivileges();
    registerMediaProtocolHandler(vault);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await vault?.close();
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  it("parses single byte ranges and flags invalid or unsatisfiable specs", () => {
    expect(parseRangeHeader(null, 100)).toEqual({ kind: "none" });
    expect(parseRangeHeader("bytes=0-9", 100)).toEqual({ kind: "partial", start: 0, end: 9 });
    expect(parseRangeHeader("bytes=10-", 100)).toEqual({ kind: "partial", start: 10, end: 99 });
    expect(parseRangeHeader("bytes=-10", 100)).toEqual({ kind: "partial", start: 90, end: 99 });
    expect(parseRangeHeader("bytes=-1000", 100)).toEqual({ kind: "partial", start: 0, end: 99 });
    expect(parseRangeHeader("bytes=50-500", 100)).toEqual({ kind: "partial", start: 50, end: 99 });
    expect(parseRangeHeader("bytes=100-", 100)).toEqual({ kind: "unsatisfiable" });
    expect(parseRangeHeader("bytes=5-3", 100)).toEqual({ kind: "unsatisfiable" });
    expect(parseRangeHeader("bytes=-0", 100)).toEqual({ kind: "unsatisfiable" });
    expect(parseRangeHeader("bytes=0-1,4-5", 100)).toEqual({ kind: "none" });
    expect(parseRangeHeader("bytes=abc-def", 100)).toEqual({ kind: "none" });
    expect(parseRangeHeader("items=0-1", 100)).toEqual({ kind: "none" });
    expect(parseRangeHeader("bytes=", 100)).toEqual({ kind: "none" });
  });

  it("serves full 200 responses with Accept-Ranges and byte-identical bodies", async () => {
    const res = await callMedia(blobUrl);
    expect(res.status).toBe(200);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-length")).toBe(String(sourceBytes.byteLength));
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("etag")).toContain("-blob");
    expect(res.headers.get("cache-control")).toContain("immutable");
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.equals(sourceBytes)).toBe(true);
  });

  it("handles HEAD with full metadata and empty body", async () => {
    const res = await callMedia(blobUrl, { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-length")).toBe(String(sourceBytes.byteLength));
    expect((await res.arrayBuffer()).byteLength).toBe(0);

    const headWithRange = await callMedia(blobUrl, {
      method: "HEAD",
      headers: { range: "bytes=0-3" },
    });
    expect(headWithRange.status).toBe(200);
    expect(headWithRange.headers.get("content-length")).toBe(String(sourceBytes.byteLength));
  });

  it("serves 206 Partial Content for start-end, start- and suffix ranges", async () => {
    const first = await callMedia(blobUrl, { headers: { range: "bytes=0-3" } });
    expect(first.status).toBe(206);
    expect(first.headers.get("content-range")).toBe(`bytes 0-3/${sourceBytes.byteLength}`);
    expect(first.headers.get("content-length")).toBe("4");
    expect(first.headers.get("accept-ranges")).toBe("bytes");
    expect(Buffer.from(await first.arrayBuffer()).equals(sourceBytes.subarray(0, 4))).toBe(true);

    const openEnded = await callMedia(blobUrl, {
      headers: { range: `bytes=${sourceBytes.byteLength - 5}-` },
    });
    expect(openEnded.status).toBe(206);
    expect(openEnded.headers.get("content-range")).toBe(
      `bytes ${sourceBytes.byteLength - 5}-${sourceBytes.byteLength - 1}/${sourceBytes.byteLength}`,
    );
    expect(
      Buffer.from(await openEnded.arrayBuffer()).equals(
        sourceBytes.subarray(sourceBytes.byteLength - 5),
      ),
    ).toBe(true);

    const suffix = await callMedia(blobUrl, { headers: { range: "bytes=-4" } });
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get("content-range")).toBe(
      `bytes ${sourceBytes.byteLength - 4}-${sourceBytes.byteLength - 1}/${sourceBytes.byteLength}`,
    );
    expect(
      Buffer.from(await suffix.arrayBuffer()).equals(
        sourceBytes.subarray(sourceBytes.byteLength - 4),
      ),
    ).toBe(true);

    const oversizedSuffix = await callMedia(blobUrl, { headers: { range: "bytes=-999999" } });
    expect(oversizedSuffix.status).toBe(206);
    expect(oversizedSuffix.headers.get("content-range")).toBe(
      `bytes 0-${sourceBytes.byteLength - 1}/${sourceBytes.byteLength}`,
    );

    const clampEnd = await callMedia(blobUrl, {
      headers: { range: `bytes=10-${sourceBytes.byteLength + 500}` },
    });
    expect(clampEnd.status).toBe(206);
    expect(clampEnd.headers.get("content-range")).toBe(
      `bytes 10-${sourceBytes.byteLength - 1}/${sourceBytes.byteLength}`,
    );
    expect(Buffer.from(await clampEnd.arrayBuffer()).equals(sourceBytes.subarray(10))).toBe(true);
  });

  it("returns 416 for unsatisfiable ranges and falls back to 200 for invalid or multi-range", async () => {
    for (const range of [
      `bytes=${sourceBytes.byteLength}-`,
      `bytes=${sourceBytes.byteLength + 10}-${sourceBytes.byteLength + 20}`,
      "bytes=5-3",
      "bytes=-0",
    ]) {
      const res = await callMedia(blobUrl, { headers: { range } });
      expect(res.status).toBe(416);
      expect(res.headers.get("content-range")).toBe(`bytes */${sourceBytes.byteLength}`);
      expect(res.headers.get("content-length")).toBe("0");
      expect(res.headers.get("accept-ranges")).toBe("bytes");
      expect((await res.arrayBuffer()).byteLength).toBe(0);
    }
    for (const range of ["bytes=abc-def", "bytes=0-1,4-5", "bytes=", "items=0-1"]) {
      const res = await callMedia(blobUrl, { headers: { range } });
      expect(res.status).toBe(200);
      expect(Buffer.from(await res.arrayBuffer()).equals(sourceBytes)).toBe(true);
    }
  });

  it("supports If-None-Match 304 and If-Range validation", async () => {
    const base = await callMedia(blobUrl, { method: "HEAD" });
    const etag = base.headers.get("etag") ?? "";
    expect(etag.length).toBeGreaterThan(0);

    const notModified = await callMedia(blobUrl, { headers: { "if-none-match": etag } });
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get("etag")).toBe(etag);
    expect((await notModified.arrayBuffer()).byteLength).toBe(0);

    const rangedWithIfNoneMatch = await callMedia(blobUrl, {
      headers: { range: "bytes=0-3", "if-none-match": etag },
    });
    expect(rangedWithIfNoneMatch.status).toBe(206);
    expect(rangedWithIfNoneMatch.headers.get("content-length")).toBe("4");

    const ifRangeMatch = await callMedia(blobUrl, {
      headers: { range: "bytes=0-3", "if-range": etag },
    });
    expect(ifRangeMatch.status).toBe(206);

    const ifRangeMismatch = await callMedia(blobUrl, {
      headers: { range: "bytes=0-3", "if-range": '"stale-etag"' },
    });
    expect(ifRangeMismatch.status).toBe(200);
    expect(ifRangeMismatch.headers.get("content-length")).toBe(String(sourceBytes.byteLength));

    const ifRangeDate = await callMedia(blobUrl, {
      headers: { range: "bytes=0-3", "if-range": "Wed, 21 Oct 2015 07:28:00 GMT" },
    });
    expect(ifRangeDate.status).toBe(200);
    expect((await ifRangeDate.arrayBuffer()).byteLength).toBe(sourceBytes.byteLength);
  });

  it("rejects stale session keys and cross-vault range requests with 404", async () => {
    const stale = await callMedia(`bower-media://blob/${sha}?v=9-999999999999`, {
      headers: { range: "bytes=0-3" },
    });
    expect(stale.status).toBe(404);

    const otherRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-media-range-other-"));
    const otherVault = new VaultManager({
      cacheRootOverride: path.join(root, "cache"),
    });
    try {
      await otherVault.open(path.join(otherRoot, "vault-b"), {
        name: "Range Vault B",
        createIfMissing: true,
      });
      registerMediaProtocolHandler(otherVault);
      const crossVault = await callMedia(blobUrl, { headers: { range: "bytes=0-3" } });
      expect(crossVault.status).toBe(404);
    } finally {
      await otherVault.close();
      registerMediaProtocolHandler(vault as VaultManager);
      await fsp.rm(otherRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("keeps the range request hot path free of synchronous fs calls", async () => {
    const warm = await callMedia(blobUrl, { headers: { range: "bytes=0-3" } });
    expect(warm.status).toBe(206);
    await warm.arrayBuffer();

    const existsSpy = vi.spyOn(fs, "existsSync");
    const statSpy = vi.spyOn(fs, "statSync");
    const readSpy = vi.spyOn(fs, "readFileSync");
    const realpathSpy = vi.spyOn(fs.realpathSync, "native");

    const res = await callMedia(blobUrl, { headers: { range: "bytes=4-9" } });
    expect(res.status).toBe(206);
    await res.arrayBuffer();

    expect(existsSpy).not.toHaveBeenCalled();
    expect(statSpy).not.toHaveBeenCalled();
    expect(readSpy).not.toHaveBeenCalled();
    expect(realpathSpy).not.toHaveBeenCalled();
  });
});
