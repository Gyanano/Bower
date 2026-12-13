import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseBowerDeepLink, VaultManager } from "@bower/core";
import {
  BOWER_MEDIA_SCHEME,
  BowerError,
  buildMediaBlobUrl,
  buildMediaThumbUrl,
} from "@bower/shared";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { registerMediaProtocolHandler, registerMediaSchemePrivileges } from "../media-protocol.js";
import { extractDeepLinkFromArgv } from "../protocol.js";

const CANONICAL_SHA = "9f2c4d1b7a5e8036c4b2a1908f7e6d5c4b3a291807f6e5d4c3b2a1908f7e6d5c";

const electronMock = vi.hoisted(() => ({
  mediaHandler: null as null | ((request: { url: string }) => Promise<Response>),
  mediaScheme: "",
  privilegedSchemes: [] as Array<{ scheme: string; privileges: Record<string, unknown> }>,
}));

vi.mock("electron", () => ({
  net: {
    fetch: async (url: string) => {
      const { readFile } = await import("node:fs/promises");
      const { fileURLToPath } = await import("node:url");
      const body = await readFile(fileURLToPath(url));
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      });
    },
  },
  protocol: {
    registerSchemesAsPrivileged: (
      schemes: Array<{ scheme: string; privileges: Record<string, unknown> }>,
    ) => {
      electronMock.privilegedSchemes.push(...schemes);
    },
    handle: (scheme: string, handler: (request: { url: string }) => Promise<Response>) => {
      electronMock.mediaScheme = scheme;
      electronMock.mediaHandler = handler;
    },
  },
}));

function expectInvalidDeepLink(rawUrl: string): void {
  let caught: unknown;
  try {
    parseBowerDeepLink(rawUrl);
  } catch (err) {
    caught = err;
  }
  expect(BowerError.isBowerError(caught)).toBe(true);
  if (!BowerError.isBowerError(caught)) {
    throw new Error(`Expected INVALID_DEEP_LINK for ${rawUrl}`);
  }
  expect(caught.code).toBe("INVALID_DEEP_LINK");
}

async function callMediaHandler(url: string): Promise<Response> {
  const handler = electronMock.mediaHandler;
  if (!handler) {
    throw new Error("bower-media handler was not registered");
  }
  return handler({ url });
}

describe("bower:// deep link parsing", () => {
  it("extracts the deep link argument from argv case-insensitively", () => {
    expect(extractDeepLinkFromArgv(["electron", ".", "bower://open?board=minimal-grid"])).toBe(
      "bower://open?board=minimal-grid",
    );
    expect(extractDeepLinkFromArgv(["BOWER://inspiration/insp_01abcdef"])).toBe(
      "BOWER://inspiration/insp_01abcdef",
    );
    expect(extractDeepLinkFromArgv(["electron", "index.html"])).toBeNull();
    expect(extractDeepLinkFromArgv([])).toBeNull();
  });

  it("parses open links with board, query and source URL params", () => {
    const parsed = parseBowerDeepLink(
      "bower://open?board=minimal-grid&q=hero&sourceUrl=https%3A%2F%2Fexample.com%2Fa.png",
    );
    expect(parsed.action).toBe("open");
    expect(parsed.boardSlug).toBe("minimal-grid");
    expect(parsed.query).toBe("hero");
    expect(parsed.sourceUrl).toBe("https://example.com/a.png");
    expect(parsed.params.board).toBe("minimal-grid");
  });

  it("parses entity links from host + path segments", () => {
    const inspiration = parseBowerDeepLink("bower://inspiration/insp_01abcdef");
    expect(inspiration.action).toBe("inspiration");
    expect(inspiration.id).toBe("insp_01abcdef");

    const board = parseBowerDeepLink("bower://board/minimal-grid");
    expect(board.action).toBe("board");
    expect(board.slug).toBe("minimal-grid");
    expect(board.boardSlug).toBe("minimal-grid");

    expect(parseBowerDeepLink("bower://taste/apple-studio").slug).toBe("apple-studio");
    expect(parseBowerDeepLink("bower://component/studio-card").slug).toBe("studio-card");
    expect(parseBowerDeepLink("bower://settings").action).toBe("settings");
    expect(parseBowerDeepLink("bower://open?action=import&q=hello")).toMatchObject({
      action: "import",
      query: "hello",
    });
  });

  it("rejects malformed, traversal, unknown-action and non-bower URLs", () => {
    for (const rawUrl of [
      "",
      "   ",
      "https://example.com/app",
      "bower://inspiration/../secret",
      "bower://open?id=../../etc/passwd",
      "bower://open?action=destroy",
      "bower://taste/a/b",
      "bower://open?slug=Bad%20Slug",
      "bower://%2e%2e/%2e%2e",
    ]) {
      expectInvalidDeepLink(rawUrl);
    }
  });
});

describe("bower-media URL contract", () => {
  it("only builds canonical 64-char lowercase-hex media URLs", () => {
    const sha = CANONICAL_SHA;
    expect(buildMediaBlobUrl(sha)).toBe(`${BOWER_MEDIA_SCHEME}://blob/${sha}`);
    expect(buildMediaThumbUrl(sha)).toBe(`${BOWER_MEDIA_SCHEME}://thumb/${sha}`);

    for (const rejected of [sha.toUpperCase(), sha.slice(0, 63), `../${sha}`, `..%2f${sha}`, ""]) {
      expect(() => buildMediaBlobUrl(rejected)).toThrow(BowerError);
      expect(() => buildMediaThumbUrl(rejected)).toThrow(BowerError);
    }
  });
});

describe("bower-media protocol handler", () => {
  let root = "";
  let vault: VaultManager | null = null;
  let sha = "";

  beforeAll(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-desktop-media-"));
    vault = new VaultManager({ cacheRootOverride: path.join(root, "cache") });
    await vault.open(path.join(root, "vault"), { name: "Media Vault", createIfMissing: true });

    const png = await sharp({
      create: { width: 600, height: 400, channels: 3, background: { r: 12, g: 90, b: 200 } },
    })
      .png()
      .toBuffer();
    const imported = await vault.importImage({
      bytesBase64: png.toString("base64"),
      fileName: "media-source.png",
      title: "Media Source",
    });
    sha = imported.inspiration.blobSha256;

    registerMediaSchemePrivileges();
    registerMediaProtocolHandler(vault);
  });

  afterAll(async () => {
    vault?.close();
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  it("registers bower-media as a privileged, standard, secure scheme", () => {
    expect(electronMock.mediaScheme).toBe(BOWER_MEDIA_SCHEME);
    expect(electronMock.privilegedSchemes).toHaveLength(1);
    expect(electronMock.privilegedSchemes[0]).toMatchObject({
      scheme: BOWER_MEDIA_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        corsEnabled: true,
      },
    });
  });

  it("serves blobs and thumbs for a canonical digest", async () => {
    const blob = await callMediaHandler(`bower-media://blob/${sha}`);
    expect(blob.status).toBe(200);
    expect(blob.headers.get("content-type")).toBe("image/png");
    expect(blob.headers.get("cache-control")).toContain("immutable");

    const thumb = await callMediaHandler(`bower-media://thumb/${sha}`);
    expect(thumb.status).toBe(200);
    expect(thumb.headers.get("content-type")).toBe("image/webp");
  });

  it("returns 404 for a well-formed but unknown digest", async () => {
    const unknownSha = "0".repeat(64);
    const blob = await callMediaHandler(`bower-media://blob/${unknownSha}`);
    expect(blob.status).toBe(404);
    const thumb = await callMediaHandler(`bower-media://thumb/${unknownSha}`);
    expect(thumb.status).toBe(404);
  });

  it.each([
    ["uppercase digest", `bower-media://blob/${CANONICAL_SHA.toUpperCase()}`],
    ["63-char digest", `bower-media://blob/${CANONICAL_SHA.slice(0, 63)}`],
    ["65-char digest", `bower-media://blob/${CANONICAL_SHA}f`],
    ["extra path segment", `bower-media://blob/${CANONICAL_SHA}/extra`],
    ["encoded traversal", "bower-media://blob/%2e%2e%2f%2e%2e%2fsecret"],
    ["backslash traversal", "bower-media://blob/..%5c..%5cwindows"],
    ["non-canonical host", `bower-media://evil/${CANONICAL_SHA}`],
    ["empty path", "bower-media://blob/"],
    ["wrong scheme", `https://blob/${CANONICAL_SHA}`],
    ["malformed url", "not a url"],
  ])("rejects %s with HTTP 400", async (_label, url) => {
    const response = await callMediaHandler(url);
    expect(response.status).toBe(400);
  });

  it("[S1] rejects blob or thumb shards symlinked/junctioned outside Vault or OS cache", async () => {
    const linkType = process.platform === "win32" ? "junction" : "dir";
    const externalDir = path.join(root, "external-secret");
    await fsp.mkdir(externalDir, { recursive: true });
    const fakeSha = `cc${"d".repeat(62)}`;
    await fsp.writeFile(path.join(externalDir, `${fakeSha}.png`), "secret-outside");

    const vaultStatus = vault?.getStatus();
    if (!vaultStatus?.vaultDir || !vaultStatus.cacheDir) {
      throw new Error("Expected open vault for S1 media test");
    }

    const evilBlobShard = path.join(vaultStatus.vaultDir, "inspirations", "blobs", "cc");
    fs.symlinkSync(externalDir, evilBlobShard, linkType);

    const blobResp = await callMediaHandler(`bower-media://blob/${fakeSha}`);
    expect(blobResp.status).toBe(403);

    const evilThumbShard = path.join(vaultStatus.cacheDir, "thumbs", sha.slice(0, 2));
    await fsp.rm(evilThumbShard, { recursive: true, force: true });
    await fsp.writeFile(path.join(externalDir, `${sha}_480.webp`), "fake-webp-outside");
    fs.symlinkSync(externalDir, evilThumbShard, linkType);

    const thumbResp = await callMediaHandler(`bower-media://thumb/${sha}`);
    expect(thumbResp.status).toBe(403);
  });

  it("[S1a] returns HTTP 403 when <cacheDir>/thumbs itself is symlinked/junctioned outside cache", async () => {
    const linkType = process.platform === "win32" ? "junction" : "dir";
    const s1Root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-media-s1a-"));
    const s1Vault = new VaultManager({ cacheRootOverride: path.join(s1Root, "cache") });
    try {
      const status = await s1Vault.open(path.join(s1Root, "vault"), {
        name: "S1a Media Vault",
        createIfMissing: true,
      });
      const png = await sharp({
        create: { width: 240, height: 180, channels: 3, background: { r: 220, g: 50, b: 90 } },
      })
        .png()
        .toBuffer();
      const imported = await s1Vault.importImage({
        bytesBase64: png.toString("base64"),
        fileName: "s1a.png",
        title: "S1a",
      });
      const importedSha = imported.inspiration.blobSha256;
      const externalThumbs = path.join(s1Root, "external-thumbs");
      await fsp.mkdir(path.join(externalThumbs, importedSha.slice(0, 2)), { recursive: true });
      await fsp.writeFile(
        path.join(externalThumbs, importedSha.slice(0, 2), `${importedSha}_480.webp`),
        "fake-webp",
      );

      if (!status.cacheDir) throw new Error("Expected cacheDir");
      const thumbsRoot = path.join(status.cacheDir, "thumbs");
      await fsp.rm(thumbsRoot, { recursive: true, force: true });
      fs.symlinkSync(externalThumbs, thumbsRoot, linkType);

      registerMediaProtocolHandler(s1Vault);
      const resp = await callMediaHandler(`bower-media://thumb/${importedSha}`);
      expect(resp.status).toBe(403);
    } finally {
      s1Vault.close();
      if (vault) {
        registerMediaProtocolHandler(vault);
      }
      await fsp.rm(s1Root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
});
