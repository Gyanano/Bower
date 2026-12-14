import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  shutdownThumbWorkerPool,
  VaultManager,
  type VideoPosterExtractor,
  type VideoSourceInput,
} from "@bower/core";
import { buildMediaBlobUrl, buildMediaProbeUrl } from "@bower/shared";
import sharp from "sharp";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { registerMediaProtocolHandler } from "../media-protocol.js";

const mockMedia = vi.hoisted(() => ({
  handler: null as null | ((request: Request) => Promise<Response>),
}));

vi.mock("electron", () => ({
  protocol: {
    registerSchemesAsPrivileged: () => undefined,
    handle: (_scheme: string, handler: (request: Request) => Promise<Response>) => {
      mockMedia.handler = handler;
    },
  },
}));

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

function makeWebmBytes(): Uint8Array {
  const docType = "webm";
  const bytes = new Uint8Array(8 + docType.length);
  bytes.set([0x1a, 0x45, 0xdf, 0xa3], 0);
  bytes[4] = 0x9f;
  bytes[5] = 0x42;
  bytes[6] = 0x82;
  bytes[7] = 0x80 | docType.length;
  bytes.set(ascii(docType), 8);
  return bytes;
}

async function makePosterJpeg(): Promise<Uint8Array> {
  const buffer = await sharp({
    create: { width: 64, height: 48, channels: 3, background: { r: 40, g: 90, b: 180 } },
  })
    .jpeg({ quality: 82 })
    .toBuffer();
  return new Uint8Array(buffer);
}

const tempRoots: string[] = [];
const openManagers: VaultManager[] = [];

afterEach(async () => {
  mockMedia.handler = null;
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

async function openEmptyVault(prefix: string) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempRoots.push(root);
  const vaultDir = path.join(root, "vault");
  const manager = new VaultManager({ cacheRootOverride: path.join(root, "cache") });
  openManagers.push(manager);
  const status = await manager.open(vaultDir, { name: "Empty Video Vault", createIfMissing: true });
  registerMediaProtocolHandler(manager);
  const handler = mockMedia.handler;
  if (!handler) {
    throw new Error("Expected media protocol handler");
  }
  return { root, vaultDir, manager, status, handler };
}

describe("[Blocker 1] scoped video probe authorization on first empty-vault import", () => {
  it("imports first MP4 and WebM with one-time probe token while unauthenticated media requests stay 404", async () => {
    const { root, manager, handler } = await openEmptyVault("bower-first-video-");
    const posterJpeg = await makePosterJpeg();
    const probeObservations: Array<{
      authorizedStatus: number;
      unauthorizedStatus: number;
      bytesMatch: boolean;
      probeToken: string | undefined;
    }> = [];
    const extractor: VideoPosterExtractor = async (input: VideoSourceInput) => {
      const authorizedUrl = buildMediaProbeUrl(input.sha256, input.sessionKey, input.probeToken);
      const authorized = await handler(new Request(authorizedUrl));
      const body = new Uint8Array(await authorized.arrayBuffer());
      const unauthorized = await handler(
        new Request(buildMediaBlobUrl(input.sha256, input.sessionKey)),
      );
      probeObservations.push({
        authorizedStatus: authorized.status,
        unauthorizedStatus: unauthorized.status,
        bytesMatch: body.byteLength > 0,
        probeToken: input.probeToken,
      });
      return {
        width: 1280,
        height: 720,
        durationMs: 3200,
        posterJpeg,
        hasAudio: false,
      };
    };
    manager.setVideoPosterExtractor(extractor);

    const mp4Path = path.join(root, "first.mp4");
    const webmPath = path.join(root, "first.webm");
    await fsp.writeFile(mp4Path, makeMp4Bytes());
    await fsp.writeFile(webmPath, makeWebmBytes());

    const importedMp4 = await manager.importMedia({ filePath: mp4Path, title: "First MP4" });
    const importedWebm = await manager.importMedia({ filePath: webmPath, title: "First WebM" });
    expect(importedMp4.inspiration.mediaKind).toBe("video");
    expect(importedMp4.inspiration.mimeType).toBe("video/mp4");
    expect(importedWebm.inspiration.mediaKind).toBe("video");
    expect(importedWebm.inspiration.mimeType).toBe("video/webm");
    expect(probeObservations).toHaveLength(2);
    for (const observation of probeObservations) {
      expect(observation.authorizedStatus).toBe(200);
      expect(observation.unauthorizedStatus).toBe(404);
      expect(observation.bytesMatch).toBe(true);
      expect(observation.probeToken).toMatch(/^[0-9a-f]{48}$/);
    }

    const nowOwned = await handler(
      new Request(buildMediaBlobUrl(importedMp4.inspiration.blobSha256)),
    );
    expect(nowOwned.status).toBe(200);
    const unownedSha = "a".repeat(64);
    const unowned = await handler(new Request(buildMediaBlobUrl(unownedSha)));
    expect(unowned.status).toBe(404);
  });

  it("revokes the probe token and rolls back blob/meta/thumb residue when probing fails", async () => {
    const { root, vaultDir, manager, handler } = await openEmptyVault("bower-fail-video-");
    let attemptedProbeUrl = "";
    const extractor: VideoPosterExtractor = async (input: VideoSourceInput) => {
      attemptedProbeUrl = buildMediaProbeUrl(input.sha256, input.sessionKey, input.probeToken);
      const authorized = await handler(new Request(attemptedProbeUrl));
      expect(authorized.status).toBe(200);
      throw new Error("probe decode failed");
    };
    manager.setVideoPosterExtractor(extractor);
    const mp4Path = path.join(root, "broken.mp4");
    await fsp.writeFile(mp4Path, makeMp4Bytes());

    await expect(manager.importMedia({ filePath: mp4Path, title: "Broken" })).rejects.toThrow(
      /probe decode failed/,
    );
    expect(manager.listInspirations()).toHaveLength(0);
    const metaDir = path.join(vaultDir, "inspirations", "meta");
    expect(fs.existsSync(metaDir) ? await fsp.readdir(metaDir) : []).toEqual([]);
    const blobsDir = path.join(vaultDir, "inspirations", "blobs");
    expect(fs.existsSync(blobsDir) ? await fsp.readdir(blobsDir) : []).toEqual([]);
    const afterFailure = await handler(new Request(attemptedProbeUrl));
    expect(afterFailure.status).toBe(404);
  });

  it("invalidates outstanding probe tokens immediately when the Vault switches or closes", async () => {
    const { root, manager, handler } = await openEmptyVault("bower-switch-probe-");
    const session = manager.getSessionRef();
    const sha = "b".repeat(64);
    const token = manager.issueBlobProbeToken(sha, session);
    const sessionKey = `${session.vaultEpoch}-${session.vaultInstanceKey.slice(0, 12)}`;
    const probeUrl = buildMediaProbeUrl(sha, sessionKey, token);
    expect(manager.getActiveMediaRoots()?.vaultEpoch).toBe(session.vaultEpoch);
    const second = await manager.open(path.join(root, "vault-b"), {
      name: "Other Vault",
      createIfMissing: true,
    });
    expect(second.vaultEpoch).toBeGreaterThan(session.vaultEpoch);
    const stale = await handler(new Request(probeUrl));
    expect(stale.status).toBe(404);
    await manager.close();
    const closed = await handler(new Request(probeUrl));
    expect(closed.status).toBe(503);
  });
});

describe("[NB1] startup injects the default video poster probe", () => {
  it("wires defaultVideoPosterExtractor into VaultManager at main startup", () => {
    const mainSource = fs.readFileSync(path.resolve(import.meta.dirname, "../index.ts"), "utf8");
    expect(mainSource).toContain("defaultVideoPosterExtractor");
    expect(mainSource).toContain(
      "vaultManager.setVideoPosterExtractor(defaultVideoPosterExtractor)",
    );
  });
});
