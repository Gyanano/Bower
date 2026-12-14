import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { VaultManager } from "@bower/core";
import {
  BowerError,
  buildSandboxPreviewUrl,
  CompileComponentPreviewResultSchema,
  deriveTasteTokens,
  renderTasteCssVariables,
} from "@bower/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  computePreviewCacheKey,
  PREVIEW_BASE_VERSION,
  PREVIEW_CACHE_META_FILE,
  PreviewCompiler,
  resolvePreviewCacheEntryDir,
  toShortPreviewHash,
} from "../preview-compiler.js";
import {
  buildSandboxPreviewCsp,
  installSandboxNetworkGuard,
  parseSandboxPreviewRequest,
  registerSandboxProtocolHandler,
  registerSandboxSchemePrivileges,
  shouldCancelSandboxNetworkRequest,
} from "../sandbox-protocol.js";

const electronMock = vi.hoisted(() => ({
  sandboxHandler: null as null | ((request: Request) => Promise<Response>),
  sandboxScheme: "",
  privilegedSchemes: [] as Array<{ scheme: string; privileges: Record<string, unknown> }>,
}));

vi.mock("electron", () => ({
  protocol: {
    registerSchemesAsPrivileged: (
      schemes: Array<{ scheme: string; privileges: Record<string, unknown> }>,
    ) => {
      electronMock.privilegedSchemes.push(...schemes);
    },
    handle: (scheme: string, handler: (request: Request) => Promise<Response>) => {
      electronMock.sandboxScheme = scheme;
      electronMock.sandboxHandler = handler;
    },
  },
}));

const SANDBOX_ASSETS_DIR = path.resolve(import.meta.dirname, "../sandbox-assets");
const DEFAULT_TASTE_CSS = renderTasteCssVariables(deriveTasteTokens({}).tokens);
const ALT_TASTE_CSS = renderTasteCssVariables(
  deriveTasteTokens({ radiusScale: "rounded", spacingScale: "airy" }).tokens,
);

const VALID_COMPONENT_SOURCE = [
  'import { useState } from "react";',
  "",
  'export default function Component({ label = "点我" }: { label?: string }) {',
  "  const [count, setCount] = useState(0);",
  "  return (",
  '    <button type="button" onClick={() => setCount((value) => value + 1)}>',
  "      {label} {count}",
  "    </button>",
  "  );",
  "}",
  "",
].join("\n");

const COMPONENT_TWO_SOURCE = [
  'import { useEffect, useState } from "react";',
  "",
  "export default function Component() {",
  "  const [ready, setReady] = useState(false);",
  "  useEffect(() => { setReady(true); }, []);",
  '  return <span>{ready ? "ready" : "loading"}</span>;',
  "}",
  "",
].join("\n");

const COMPONENT_THREE_SOURCE = [
  "export default function Component() {",
  "  return <div><p>第三个组件</p></div>;",
  "}",
  "",
].join("\n");

async function callSandboxHandler(rawUrl: string): Promise<Response> {
  const handler = electronMock.sandboxHandler;
  if (!handler) {
    throw new Error("bower-sandbox handler was not registered");
  }
  return handler({ url: rawUrl } as Request);
}

async function expectAsyncBowerErrorCode(
  fn: () => Promise<unknown>,
  code: string,
): Promise<BowerError> {
  let caught: unknown;
  try {
    await fn();
  } catch (error) {
    caught = error;
  }
  expect(BowerError.isBowerError(caught)).toBe(true);
  if (!BowerError.isBowerError(caught)) {
    throw new Error(`Expected BowerError ${code}`);
  }
  expect(caught.code).toBe(code);
  return caught;
}

const tempRoots: string[] = [];

afterEach(async () => {
  for (const root of tempRoots.splice(0)) {
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe("preview compiler and sandbox protocol", () => {
  let root = "";
  let vault: VaultManager;
  let compiler: PreviewCompiler;
  let cacheKey = "";

  beforeAll(async () => {
    root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "bower-preview-sandbox-")));
    vault = new VaultManager({ cacheRootOverride: path.join(root, "cache") });
    await vault.open(path.join(root, "vault"), {
      name: "Preview Vault",
      createIfMissing: true,
    });
    compiler = new PreviewCompiler({
      vaultManager: vault,
      assetsDir: SANDBOX_ASSETS_DIR,
    });
  });

  afterAll(async () => {
    vault?.close();
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  it("compiles a component into self-contained L2 cache files and injects Taste variables", async () => {
    const result = await compiler.compile({
      source: VALID_COMPONENT_SOURCE,
      runtimeDeps: ["react"],
      previewParams: {
        viewport: { width: 720, height: 420 },
        background: "taste",
        scale: 1,
        defaultProps: { label: "立即体验" },
        autoplay: true,
        respectReducedMotion: true,
      },
      tasteTokensCss: DEFAULT_TASTE_CSS,
    });
    const parsed = CompileComponentPreviewResultSchema.parse(result);
    cacheKey = parsed.cacheKey;
    expect(parsed.previewUrl).toBe(buildSandboxPreviewUrl(parsed.cacheKey));
    expect(parsed.bundleBytes).toBeGreaterThan(0);
    expect(parsed.warnings).toEqual([]);

    const rootDir = compiler.getPreviewRoot();
    expect(rootDir).toBeTruthy();
    if (!rootDir) {
      throw new Error("preview root missing");
    }
    expect(rootDir.startsWith(path.join(root, "cache"))).toBe(true);
    const previewDir = resolvePreviewCacheEntryDir(rootDir, parsed.cacheKey);
    expect(fs.existsSync(path.join(previewDir, "index.html"))).toBe(true);
    expect(fs.existsSync(path.join(previewDir, "bundle.js"))).toBe(true);
    expect(fs.existsSync(path.join(previewDir, "tokens.css"))).toBe(true);
    expect(fs.existsSync(path.join(previewDir, "preview-base.css"))).toBe(true);

    const indexHtml = await fsp.readFile(path.join(previewDir, "index.html"), "utf8");
    expect(indexHtml).toContain("./bundle.js");
    expect(indexHtml).toContain("./tokens.css");
    expect(indexHtml).toContain("./preview-base.css");
    expect(indexHtml).toContain("data-preview-config=");
    expect(indexHtml).toContain("立即体验");
    expect(indexHtml).not.toContain("<script>");
    expect(indexHtml).not.toContain("http://");
    expect(indexHtml).not.toContain("https://");

    const tokensCss = await fsp.readFile(path.join(previewDir, "tokens.css"), "utf8");
    expect(tokensCss).toContain("--bower-color-");
    expect(tokensCss).toContain("--bower-radius-");
    expect(tokensCss).toBe(DEFAULT_TASTE_CSS);

    const previewBaseCss = await fsp.readFile(path.join(previewDir, "preview-base.css"), "utf8");
    expect(previewBaseCss).toContain("box-sizing");
    expect(previewBaseCss).toContain("prefers-reduced-motion");

    const bundle = await fsp.readFile(path.join(previewDir, "bundle.js"), "utf8");
    expect(bundle).toContain("bower-preview");
    expect(bundle).toContain("preview-root");
    expect(bundle).not.toContain("process.env.NODE_ENV");

    const vaultDir = path.join(root, "vault");
    const vaultEntries = await fsp.readdir(vaultDir);
    expect(vaultEntries).not.toContain("component-previews");
    expect(fs.existsSync(path.join(vaultDir, "component-previews"))).toBe(false);
  });

  it("uses cacheKey sensitive to source, runtimeDeps, Taste tokens and preview base version", () => {
    const base = {
      source: VALID_COMPONENT_SOURCE,
      runtimeDeps: ["react"],
      tasteTokensCss: DEFAULT_TASTE_CSS,
      previewBaseVersion: PREVIEW_BASE_VERSION,
    };
    const key = computePreviewCacheKey(base);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(computePreviewCacheKey({ ...base, source: COMPONENT_TWO_SOURCE })).not.toBe(key);
    expect(computePreviewCacheKey({ ...base, runtimeDeps: ["react", "lucide-react"] })).not.toBe(
      key,
    );
    expect(computePreviewCacheKey({ ...base, tasteTokensCss: ALT_TASTE_CSS })).not.toBe(key);
    expect(computePreviewCacheKey({ ...base, previewBaseVersion: "preview-v2" })).not.toBe(key);
    expect(
      computePreviewCacheKey({
        ...base,
        runtimeDeps: ["lucide-react", "react"],
      }),
    ).toBe(computePreviewCacheKey({ ...base, runtimeDeps: ["react", "lucide-react"] }));
  });

  it("recompiles automatically when the L2 preview cache directory is deleted", async () => {
    const rootDir = compiler.getPreviewRoot();
    if (!rootDir) {
      throw new Error("preview root missing");
    }
    const previewDir = resolvePreviewCacheEntryDir(rootDir, cacheKey);
    await fsp.rm(previewDir, { recursive: true, force: true });
    expect(fs.existsSync(previewDir)).toBe(false);

    const recovered = await compiler.compile({
      source: VALID_COMPONENT_SOURCE,
      runtimeDeps: ["react"],
      previewParams: {
        viewport: { width: 720, height: 420 },
        background: "taste",
        scale: 1,
        defaultProps: { label: "立即体验" },
        autoplay: true,
        respectReducedMotion: true,
      },
      tasteTokensCss: DEFAULT_TASTE_CSS,
    });
    expect(recovered.cacheKey).toBe(cacheKey);
    expect(fs.existsSync(path.join(previewDir, "bundle.js"))).toBe(true);
    expect(fs.existsSync(path.join(previewDir, "index.html"))).toBe(true);
    expect(recovered.bundleBytes).toBeGreaterThan(0);

    const hit = await compiler.compile({
      source: VALID_COMPONENT_SOURCE,
      runtimeDeps: ["react"],
      previewParams: {
        viewport: { width: 720, height: 420 },
        background: "taste",
        scale: 1,
        defaultProps: { label: "立即体验" },
        autoplay: true,
        respectReducedMotion: true,
      },
      tasteTokensCss: DEFAULT_TASTE_CSS,
    });
    expect(hit.cacheKey).toBe(cacheKey);
    expect(hit.bundleBytes).toBe(recovered.bundleBytes);
  });

  it("returns structured compile errors with line numbers and rejects malicious sources", async () => {
    const syntaxError = await expectAsyncBowerErrorCode(
      () =>
        compiler.compile({
          source: "export default function Component() {\n  return <div>;\n}\n",
          runtimeDeps: ["react"],
          tasteTokensCss: DEFAULT_TASTE_CSS,
        }),
      "COMPONENT_COMPILE_FAILED",
    );
    const errorList = syntaxError.details?.errors as Array<{
      text: string;
      location: { line: number; column: number } | null;
    }>;
    expect(Array.isArray(errorList)).toBe(true);
    expect(errorList.length).toBeGreaterThan(0);
    expect(errorList[0]?.location?.line).toBeGreaterThanOrEqual(1);

    await expectAsyncBowerErrorCode(
      () =>
        compiler.compile({
          source:
            'import { Check } from "lucide-react"; export default function Component(){ return <Check />; }',
          runtimeDeps: ["react"],
          tasteTokensCss: DEFAULT_TASTE_CSS,
        }),
      "COMPONENT_COMPILE_FAILED",
    );

    const maliciousFixtures: Array<{ code: string; expected: string }> = [
      {
        code: 'import fs from "node:fs"; export default function Component(){ return null; }',
        expected: "COMPONENT_IMPORT_NOT_ALLOWED",
      },
      {
        code: 'import x from "lodash"; export default function Component(){ return null; }',
        expected: "COMPONENT_IMPORT_NOT_ALLOWED",
      },
      {
        code: 'export default function Component(){ fetch("https://evil.example"); return null; }',
        expected: "COMPONENT_SOURCE_INVALID",
      },
      {
        code: 'export default function Component(){ return import("react"); }',
        expected: "COMPONENT_SOURCE_INVALID",
      },
      {
        code: 'export default function Component(){ eval("1"); return null; }',
        expected: "COMPONENT_SOURCE_INVALID",
      },
      {
        code: 'export default function Component(){ window.parent.postMessage("x", "*"); return null; }',
        expected: "COMPONENT_SOURCE_INVALID",
      },
      {
        code: 'export default function Component(){ localStorage.setItem("x", "1"); return null; }',
        expected: "COMPONENT_SOURCE_INVALID",
      },
    ];
    for (const fixture of maliciousFixtures) {
      await expectAsyncBowerErrorCode(
        () =>
          compiler.compile({
            source: fixture.code,
            runtimeDeps: ["react"],
            tasteTokensCss: DEFAULT_TASTE_CSS,
          }),
        fixture.expected,
      );
    }
  });

  it("prunes oldest preview cache entries with LRU cleanup", async () => {
    const lruRoot = await fsp.realpath(
      await fsp.mkdtemp(path.join(os.tmpdir(), "bower-preview-lru-")),
    );
    tempRoots.push(lruRoot);
    const lruVault = new VaultManager({ cacheRootOverride: path.join(lruRoot, "cache") });
    await lruVault.open(path.join(lruRoot, "vault"), {
      name: "LRU Vault",
      createIfMissing: true,
    });
    try {
      const lruCompiler = new PreviewCompiler({
        vaultManager: lruVault,
        assetsDir: SANDBOX_ASSETS_DIR,
        maxCacheEntries: 2,
      });
      const sources = [VALID_COMPONENT_SOURCE, COMPONENT_TWO_SOURCE, COMPONENT_THREE_SOURCE];
      const keys: string[] = [];
      for (const source of sources) {
        const result = await lruCompiler.compile({
          source,
          runtimeDeps: ["react"],
          tasteTokensCss: DEFAULT_TASTE_CSS,
        });
        keys.push(result.cacheKey);
      }
      expect(new Set(keys).size).toBe(3);
      const lruPreviewRoot = lruCompiler.getPreviewRoot();
      if (!lruPreviewRoot) {
        throw new Error("lru preview root missing");
      }
      const remaining = await fsp.readdir(lruPreviewRoot);
      expect(remaining).toHaveLength(2);
      expect(remaining).toContain(toShortPreviewHash(keys[1] ?? ""));
      expect(remaining).toContain(toShortPreviewHash(keys[2] ?? ""));
      expect(remaining).not.toContain(toShortPreviewHash(keys[0] ?? ""));
    } finally {
      lruVault.close();
    }
  });

  it("registers a privileged bower-sandbox scheme and serves whitelisted assets with locked CSP", async () => {
    registerSandboxSchemePrivileges();
    expect(electronMock.privilegedSchemes).toHaveLength(1);
    expect(electronMock.privilegedSchemes[0]).toMatchObject({
      scheme: "bower-sandbox",
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        corsEnabled: true,
      },
    });

    registerSandboxProtocolHandler({
      resolvePreviewRoot: () => compiler.getPreviewRoot(),
      allowedEntry: {
        kind: "file",
        filePath: path.normalize("C:\\Bower\\dist\\renderer\\index.html"),
        fileUrl: "file:///C:/Bower/dist/renderer/index.html",
      },
    });
    expect(electronMock.sandboxScheme).toBe("bower-sandbox");

    const assets: Array<[string, string]> = [
      ["index.html", "text/html"],
      ["bundle.js", "text/javascript"],
      ["tokens.css", "text/css"],
      ["preview-base.css", "text/css"],
    ];
    for (const [asset, contentType] of assets) {
      const response = await callSandboxHandler(`bower-sandbox://preview/${cacheKey}/${asset}`);
      expect(response.status, asset).toBe(200);
      const csp = response.headers.get("Content-Security-Policy") ?? "";
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("script-src bower-sandbox:");
      expect(csp).toContain("style-src bower-sandbox: 'unsafe-inline'");
      expect(csp).toContain("img-src bower-sandbox: data:");
      expect(csp).toContain("connect-src 'none'");
      expect(csp).toContain("frame-ancestors file:");
      expect(csp).not.toContain("unsafe-eval");
      expect(csp).not.toContain("http:");
      expect(csp).not.toContain("https:");
      expect(csp).not.toContain("ws:");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(response.headers.get("Content-Type")).toContain(contentType);
      const body = await response.text();
      expect(body.length).toBeGreaterThan(0);
      if (asset === "tokens.css") {
        expect(body).toContain("--bower-");
      }
    }

    const devCsp = buildSandboxPreviewCsp("http://127.0.0.1:5173");
    expect(devCsp).toContain("frame-ancestors http://127.0.0.1:5173");
    expect(devCsp).toContain("connect-src 'none'");
  });

  it("rejects traversal, illegal cache keys, unknown assets and missing files with 403/404", async () => {
    const shortKey = cacheKey.slice(0, 32);
    const cases: Array<{ url: string; allowed: number[] }> = [
      { url: `bower-sandbox://preview/${cacheKey}/../index.html`, allowed: [403, 404] },
      { url: `bower-sandbox://preview/${cacheKey}/%2e%2e/index.html`, allowed: [403, 404] },
      { url: `bower-sandbox://preview/${cacheKey}/meta.json`, allowed: [403, 404] },
      { url: `bower-sandbox://preview/${cacheKey}/bundle.js/`, allowed: [403, 404] },
      { url: `bower-sandbox://preview/${cacheKey.toUpperCase()}/index.html`, allowed: [403, 404] },
      { url: `bower-sandbox://preview/${shortKey}/index.html`, allowed: [403, 404] },
      { url: `bower-sandbox://preview/${cacheKey}/index.html?x=1`, allowed: [403, 404] },
      { url: `bower-sandbox://evil/${cacheKey}/index.html`, allowed: [403, 404] },
      {
        url: `bower-sandbox://preview/${"a".repeat(64)}/index.html`,
        allowed: [403, 404],
      },
      { url: `bower-sandbox://preview/${cacheKey}/index.html/extra`, allowed: [403, 404] },
    ];
    for (const testCase of cases) {
      const response = await callSandboxHandler(testCase.url);
      expect(testCase.allowed, testCase.url).toContain(response.status);
    }
    expect(
      parseSandboxPreviewRequest(`bower-sandbox://preview/${"A".repeat(64)}/index.html`),
    ).toMatchObject({ ok: false, status: 403 });
    expect(
      parseSandboxPreviewRequest(`bower-sandbox://preview/${"a".repeat(64)}/tokens.css`),
    ).toMatchObject({ ok: true, asset: "tokens.css" });
  });

  it("cancels external network requests from sandbox frames in the main-process guard", () => {
    expect(
      shouldCancelSandboxNetworkRequest({
        url: "https://evil.example/data.json",
        frameUrl: `bower-sandbox://preview/${cacheKey}/index.html`,
      }),
    ).toBe(true);
    expect(
      shouldCancelSandboxNetworkRequest({
        url: "http://127.0.0.1:9999/x",
        initiator: "null",
      }),
    ).toBe(true);
    expect(
      shouldCancelSandboxNetworkRequest({
        url: "https://evil.example/data.json",
        referrer: "bower-sandbox://preview/x/index.html",
      }),
    ).toBe(true);
    expect(
      shouldCancelSandboxNetworkRequest({
        url: "https://example.com/api",
        frameUrl: "http://127.0.0.1:5173/index.html",
        initiator: "http://127.0.0.1:5173",
      }),
    ).toBe(false);
    expect(
      shouldCancelSandboxNetworkRequest({
        url: `bower-sandbox://preview/${cacheKey}/bundle.js`,
        frameUrl: `bower-sandbox://preview/${cacheKey}/index.html`,
      }),
    ).toBe(false);

    const guardState: {
      listener:
        | ((
            details: Parameters<typeof shouldCancelSandboxNetworkRequest>[0],
            callback: (response: { cancel?: boolean }) => void,
          ) => void)
        | null;
      filterUrls: string[];
    } = { listener: null, filterUrls: [] };
    installSandboxNetworkGuard({
      webRequest: {
        onBeforeRequest: (filter, handler) => {
          guardState.filterUrls = filter.urls;
          guardState.listener = handler;
        },
      },
    });
    expect(guardState.filterUrls).toEqual(["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"]);
    const listener = guardState.listener;
    if (!listener) {
      throw new Error("network guard listener missing");
    }
    const responses: Array<{ cancel?: boolean }> = [];
    listener(
      {
        url: "https://evil.example/fetch",
        frameUrl: `bower-sandbox://preview/${cacheKey}/index.html`,
      },
      (response: { cancel?: boolean }) => responses.push(response),
    );
    listener(
      {
        url: "https://example.com/host",
        frameUrl: "http://127.0.0.1:5173/index.html",
        initiator: "http://127.0.0.1:5173",
      },
      (response: { cancel?: boolean }) => responses.push(response),
    );
    expect(responses).toEqual([{ cancel: true }, {}]);
  });

  it("[R1-NB3] includes normalized defaultProps/previewParams in cache keys and keeps concurrent previews isolated", async () => {
    const base = {
      source: VALID_COMPONENT_SOURCE,
      runtimeDeps: ["react"],
      tasteTokensCss: DEFAULT_TASTE_CSS,
      previewBaseVersion: PREVIEW_BASE_VERSION,
    };
    const keyA = computePreviewCacheKey({
      ...base,
      defaultProps: { label: "A", count: 1 },
    });
    const keyB = computePreviewCacheKey({
      ...base,
      defaultProps: { count: 1, label: "A" },
    });
    const keyC = computePreviewCacheKey({
      ...base,
      defaultProps: { label: "B", count: 1 },
    });
    expect(keyA).toBe(keyB);
    expect(keyA).not.toBe(keyC);
    expect(
      computePreviewCacheKey({
        ...base,
        vaultInstanceKey: "a".repeat(64),
        vaultEpoch: 1,
      }),
    ).not.toBe(
      computePreviewCacheKey({
        ...base,
        vaultInstanceKey: "a".repeat(64),
        vaultEpoch: 2,
      }),
    );

    const paramsA = {
      viewport: { width: 720, height: 420 },
      background: "taste" as const,
      scale: 1,
      defaultProps: { label: "并发 A" },
      autoplay: true,
      respectReducedMotion: true,
    };
    const paramsB = { ...paramsA, defaultProps: { label: "并发 B" } };
    const [compiledA, compiledB] = await Promise.all([
      compiler.compile({
        source: VALID_COMPONENT_SOURCE,
        runtimeDeps: ["react"],
        previewParams: paramsA,
        tasteTokensCss: DEFAULT_TASTE_CSS,
      }),
      compiler.compile({
        source: VALID_COMPONENT_SOURCE,
        runtimeDeps: ["react"],
        previewParams: paramsB,
        tasteTokensCss: DEFAULT_TASTE_CSS,
      }),
    ]);
    expect(compiledA.cacheKey).not.toBe(compiledB.cacheKey);
    const rootDir = compiler.getPreviewRoot();
    if (!rootDir) throw new Error("preview root missing");
    const htmlA = await fsp.readFile(
      path.join(resolvePreviewCacheEntryDir(rootDir, compiledA.cacheKey), "index.html"),
      "utf8",
    );
    const htmlB = await fsp.readFile(
      path.join(resolvePreviewCacheEntryDir(rootDir, compiledB.cacheKey), "index.html"),
      "utf8",
    );
    expect(htmlA).toContain("并发 A");
    expect(htmlA).not.toContain("并发 B");
    expect(htmlB).toContain("并发 B");
    expect(htmlB).not.toContain("并发 A");
  });

  it("[R1-B5] partitions preview cache by Vault session so same-vaultId Vault A old URL returns 404 after switch", async () => {
    const isolatedRoot = await fsp.realpath(
      await fsp.mkdtemp(path.join(os.tmpdir(), "bower-preview-session-")),
    );
    tempRoots.push(isolatedRoot);
    const cacheRoot = path.join(isolatedRoot, "cache");
    const vaultADir = path.join(isolatedRoot, "vault-a");
    const vaultBDir = path.join(isolatedRoot, "vault-b");
    const sessionVault = new VaultManager({ cacheRootOverride: cacheRoot });
    const sessionCompiler = new PreviewCompiler({
      vaultManager: sessionVault,
      assetsDir: SANDBOX_ASSETS_DIR,
    });
    try {
      await sessionVault.open(vaultADir, { name: "Vault A", createIfMissing: true });
      const compiledA = await sessionCompiler.compile({
        source: VALID_COMPONENT_SOURCE,
        runtimeDeps: ["react"],
        tasteTokensCss: DEFAULT_TASTE_CSS,
      });
      await fsp.cp(vaultADir, vaultBDir, { recursive: true });
      const switched = await sessionVault.open(vaultBDir, {
        name: "Vault B",
        createIfMissing: false,
      });
      expect(switched.vaultDir).toBe(vaultBDir);
      registerSandboxProtocolHandler({
        resolvePreviewRoot: () => sessionCompiler.getPreviewRoot(),
        allowedEntry: {
          kind: "file",
          filePath: path.normalize("C:\\Bower\\dist\\renderer\\index.html"),
          fileUrl: "file:///C:/Bower/dist/renderer/index.html",
        },
      });
      const oldUrl = buildSandboxPreviewUrl(compiledA.cacheKey);
      const oldResp = await callSandboxHandler(oldUrl);
      expect(oldResp.status).toBe(404);

      const compiledB = await sessionCompiler.compile({
        source: VALID_COMPONENT_SOURCE,
        runtimeDeps: ["react"],
        tasteTokensCss: DEFAULT_TASTE_CSS,
      });
      expect(compiledB.cacheKey).not.toBe(compiledA.cacheKey);
      expect((await callSandboxHandler(oldUrl)).status).toBe(404);
      const newResp = await callSandboxHandler(buildSandboxPreviewUrl(compiledB.cacheKey));
      expect(newResp.status).toBe(200);
      await sessionVault.close();
      expect((await callSandboxHandler(buildSandboxPreviewUrl(compiledB.cacheKey))).status).toBe(
        404,
      );
    } finally {
      await sessionVault.close().catch(() => undefined);
    }
  });

  it("[R1-B7] rejects symlinked preview cache directories without touching sentinel files", async () => {
    const isolatedRoot = await fsp.realpath(
      await fsp.mkdtemp(path.join(os.tmpdir(), "bower-preview-symlink-")),
    );
    tempRoots.push(isolatedRoot);
    const sessionVault = new VaultManager({ cacheRootOverride: path.join(isolatedRoot, "cache") });
    const sessionCompiler = new PreviewCompiler({
      vaultManager: sessionVault,
      assetsDir: SANDBOX_ASSETS_DIR,
    });
    let junctionPath: string | null = null;
    try {
      await sessionVault.open(path.join(isolatedRoot, "vault"), {
        name: "Symlink Vault",
        createIfMissing: true,
      });
      const compiled = await sessionCompiler.compile({
        source: VALID_COMPONENT_SOURCE,
        runtimeDeps: ["react"],
        tasteTokensCss: DEFAULT_TASTE_CSS,
      });
      const rootDir = sessionCompiler.getPreviewRoot();
      if (!rootDir) throw new Error("preview root missing");
      const cacheDir = resolvePreviewCacheEntryDir(rootDir, compiled.cacheKey);
      const externalDir = path.join(isolatedRoot, "external-cache");
      await fsp.mkdir(externalDir, { recursive: true });
      const sentinelPath = path.join(externalDir, "bundle.js");
      await fsp.writeFile(sentinelPath, "SENTINEL-BUNDLE", "utf8");
      await fsp.rm(cacheDir, { recursive: true, force: true });
      fs.symlinkSync(externalDir, cacheDir, process.platform === "win32" ? "junction" : "dir");
      junctionPath = cacheDir;
      await expectAsyncBowerErrorCode(
        () =>
          sessionCompiler.compile({
            source: VALID_COMPONENT_SOURCE,
            runtimeDeps: ["react"],
            tasteTokensCss: DEFAULT_TASTE_CSS,
            forceRecompile: true,
          }),
        "PATH_TRAVERSAL",
      );
      expect(await fsp.readFile(sentinelPath, "utf8")).toBe("SENTINEL-BUNDLE");
      expect(await fsp.readdir(externalDir)).toEqual(["bundle.js"]);
    } finally {
      if (junctionPath) {
        await fsp.unlink(junctionPath).catch(() => undefined);
      }
      await sessionVault.close().catch(() => undefined);
    }
  });

  it("[N4] verifies full 64-hex cacheKey marker and rejects same-16-hex-prefix tail mismatch on protocol serve & cache hit", async () => {
    const rootDir = compiler.getPreviewRoot();
    if (!rootDir) {
      throw new Error("preview root missing");
    }
    const compiled = await compiler.compile({
      source: VALID_COMPONENT_SOURCE,
      runtimeDeps: ["react"],
      tasteTokensCss: DEFAULT_TASTE_CSS,
      forceRecompile: true,
    });
    const entryDir = resolvePreviewCacheEntryDir(rootDir, compiled.cacheKey);
    const markerPath = path.join(entryDir, PREVIEW_CACHE_META_FILE);
    expect((await fsp.readFile(markerPath, "utf8")).trim()).toBe(compiled.cacheKey);

    registerSandboxProtocolHandler({
      resolvePreviewRoot: () => compiler.getPreviewRoot(),
      allowedEntry: {
        kind: "file",
        filePath: path.normalize("C:\\Bower\\dist\\renderer\\index.html"),
        fileUrl: "file:///C:/Bower/dist/renderer/index.html",
      },
    });

    const flippedLastChar = compiled.cacheKey.endsWith("0") ? "1" : "0";
    const collidingPrefixKey = `${compiled.cacheKey.slice(0, 63)}${flippedLastChar}`;
    expect(toShortPreviewHash(collidingPrefixKey)).toBe(toShortPreviewHash(compiled.cacheKey));

    expect(
      (await callSandboxHandler(`bower-sandbox://preview/${compiled.cacheKey}/index.html`)).status,
    ).toBe(200);
    expect(
      (await callSandboxHandler(`bower-sandbox://preview/${collidingPrefixKey}/index.html`)).status,
    ).toBe(404);

    await fsp.writeFile(markerPath, `${collidingPrefixKey}\n`, "utf8");
    expect(
      (await callSandboxHandler(`bower-sandbox://preview/${compiled.cacheKey}/index.html`)).status,
    ).toBe(404);
    const recompiled = await compiler.compile({
      source: VALID_COMPONENT_SOURCE,
      runtimeDeps: ["react"],
      tasteTokensCss: DEFAULT_TASTE_CSS,
    });
    expect(recompiled.cacheKey).toBe(compiled.cacheKey);
    expect((await fsp.readFile(markerPath, "utf8")).trim()).toBe(compiled.cacheKey);
    expect(
      (await callSandboxHandler(`bower-sandbox://preview/${compiled.cacheKey}/index.html`)).status,
    ).toBe(200);
  });

  it("writes cache-key.txt marker LAST after all preview assets and avoids partial marker on write failure", async () => {
    const rootDir = compiler.getPreviewRoot();
    if (!rootDir) {
      throw new Error("preview root missing");
    }
    const writeOrder: string[] = [];
    const origRename = fsp.rename.bind(fsp);
    const partialSource = [
      'import { useState } from "react";',
      "export default function PartialOrderGuard() {",
      "  const [n, setN] = useState(1);",
      '  return <button type="button" className="px-3 py-1" onClick={() => setN(n + 1)}>{n}</button>;',
      "}",
      "",
    ].join("\n");

    let failIndexOnce = true;
    const renameSpy = vi.spyOn(fsp, "rename").mockImplementation(async (oldPath, newPath) => {
      const destName = path.basename(String(newPath));
      writeOrder.push(destName);
      if (failIndexOnce && destName === "index.html") {
        failIndexOnce = false;
        throw Object.assign(new Error("Simulated index.html EIO"), { code: "EIO" });
      }
      return origRename(oldPath, newPath);
    });

    let expectedCacheKey = "";
    const entriesBeforeFail = new Set(fs.readdirSync(rootDir));
    try {
      await expect(
        compiler.compile({
          source: partialSource,
          runtimeDeps: ["react"],
          tasteTokensCss: DEFAULT_TASTE_CSS,
          forceRecompile: true,
        }),
      ).rejects.toMatchObject({ code: "ATOMIC_WRITE_FAILED" });

      for (const entryName of fs.readdirSync(rootDir)) {
        if (!entriesBeforeFail.has(entryName)) {
          expect(fs.existsSync(path.join(rootDir, entryName, PREVIEW_CACHE_META_FILE))).toBe(false);
        }
      }

      writeOrder.length = 0;
      const compiled = await compiler.compile({
        source: partialSource,
        runtimeDeps: ["react"],
        tasteTokensCss: DEFAULT_TASTE_CSS,
        forceRecompile: true,
      });
      expectedCacheKey = compiled.cacheKey;
      const entryDir = resolvePreviewCacheEntryDir(rootDir, expectedCacheKey);
      expect(writeOrder).toEqual([
        "bundle.js",
        "tokens.css",
        "preview-base.css",
        "index.html",
        PREVIEW_CACHE_META_FILE,
      ]);
      expect(
        (await fsp.readFile(path.join(entryDir, PREVIEW_CACHE_META_FILE), "utf8")).trim(),
      ).toBe(expectedCacheKey);
    } finally {
      renameSpy.mockRestore();
    }
  });
});
