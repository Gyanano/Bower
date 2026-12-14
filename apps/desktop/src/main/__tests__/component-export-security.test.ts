import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { VaultManager } from "@bower/core";
import { BowerError, type VaultSessionRef } from "@bower/shared";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { exportComponentBundle, OFFLINE_EXPORT_CSP } from "../component-export.js";
import {
  PREVIEW_CACHE_META_FILE,
  PreviewCompiler,
  resolvePreviewCacheEntryDir,
} from "../preview-compiler.js";

const SANDBOX_ASSETS_DIR = path.resolve(import.meta.dirname, "../sandbox-assets");
const VALID_COMPONENT_SOURCE = [
  'import { useState } from "react";',
  "",
  'export default function Component({ label = "导出" }: { label?: string }) {',
  "  const [count, setCount] = useState(0);",
  "  return (",
  '    <button type="button" onClick={() => setCount((value) => value + 1)}>',
  "      {label} {count}",
  "    </button>",
  "  );",
  "}",
  "",
].join("\n");

async function expectBowerErrorCode(fn: () => Promise<unknown>, code: string): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (error) {
    caught = error;
  }
  expect(BowerError.isBowerError(caught)).toBe(true);
  if (BowerError.isBowerError(caught)) {
    expect(caught.code).toBe(code);
  }
}

const tempRoots: string[] = [];
const openManagers: VaultManager[] = [];
const junctionsToRemove: string[] = [];

afterEach(async () => {
  for (const junction of junctionsToRemove.splice(0)) {
    await fsp.unlink(junction).catch(() => undefined);
  }
  for (const manager of openManagers.splice(0)) {
    await manager.close().catch(() => undefined);
  }
  for (const root of tempRoots.splice(0)) {
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

afterAll(async () => {
  await Promise.all(openManagers.map((manager) => manager.close().catch(() => undefined)));
});

async function createExportHarness(prefix: string) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempRoots.push(root);
  const vaultDir = path.join(root, "vault");
  const vaultBDir = path.join(root, "vault-b");
  const cacheDir = path.join(root, "cache");
  const vault = new VaultManager({ cacheRootOverride: cacheDir });
  openManagers.push(vault);
  const status = await vault.open(vaultDir, { name: "Export Vault", createIfMissing: true });
  const session: VaultSessionRef = {
    vaultInstanceKey: status.vaultInstanceKey,
    vaultEpoch: status.vaultEpoch,
  };
  const compiler = new PreviewCompiler({
    vaultManager: vault,
    assetsDir: SANDBOX_ASSETS_DIR,
  });
  return { root, vaultDir, vaultBDir, cacheDir, vault, session, compiler };
}

async function seedComponent(vault: VaultManager, slug = "export-card") {
  return vault.upsertComponent({
    slug,
    instanceUid: "0b9d5f1e-7a0a-4e2e-9e95-6a2f0f2a2c11",
    name: "导出卡片",
    category: "micro-interaction",
    summary: "带微光反馈的暗色卡片",
    tags: ["弹性", "暗色高光"],
    origin: "manual",
    runtimeDeps: ["react"],
    sourceInspirationIds: ["insp_01abcdef"],
    previewParams: {
      viewport: { width: 640, height: 360 },
      background: "taste",
      scale: 1,
      defaultProps: { label: "导出" },
      autoplay: true,
      respectReducedMotion: true,
    },
    publication: {
      visibility: "public",
      pricingTier: "pro",
      freeCopyQuota: 2,
      slug: `${slug}-public`,
      publishedAt: "2026-01-01T00:00:00.000Z",
    },
    code: VALID_COMPONENT_SOURCE,
  });
}

describe("[R1-B5] export locks source session through dialog, compile and commit", () => {
  it("aborts when Vault switches while the directory dialog is open without writing files", async () => {
    const h = await createExportHarness("bower-export-dialog-switch-");
    await seedComponent(h.vault);
    await fsp.cp(h.vaultDir, h.vaultBDir, { recursive: true });
    const targetDir = path.join(h.root, "exports-dialog-switch");
    await expectBowerErrorCode(
      () =>
        exportComponentBundle({
          vaultManager: h.vault,
          previewCompiler: h.compiler,
          request: { session: h.session, slug: "export-card" },
          selectDirectory: async () => {
            await h.vault.open(h.vaultBDir, { name: "Vault B", createIfMissing: false });
            return targetDir;
          },
        }),
      "VAULT_TARGET_MISMATCH",
    );
    expect(fs.existsSync(path.join(targetDir, "export-card"))).toBe(false);
  });

  it("aborts when Vault switches during compilation before any write commit", async () => {
    const h = await createExportHarness("bower-export-compile-switch-");
    await seedComponent(h.vault);
    await fsp.cp(h.vaultDir, h.vaultBDir, { recursive: true });
    const targetDir = path.join(h.root, "exports-compile-switch");
    const switchingCompiler = {
      getPreviewRoot: () => h.compiler.getPreviewRoot(),
      compile: async (request: Parameters<PreviewCompiler["compile"]>[0]) => {
        const result = await h.compiler.compile(request);
        await h.vault.open(h.vaultBDir, { name: "Vault B", createIfMissing: false });
        return result;
      },
    };
    await expectBowerErrorCode(
      () =>
        exportComponentBundle({
          vaultManager: h.vault,
          previewCompiler: switchingCompiler,
          request: { session: h.session, slug: "export-card", targetDir },
        }),
      "VAULT_TARGET_MISMATCH",
    );
    expect(fs.existsSync(path.join(targetDir, "export-card"))).toBe(false);
  });
});

describe("[R1-B6] offline export CSP and strict public meta whitelist", () => {
  it("injects strict CSP meta into index.html and exports only whitelisted public meta fields", async () => {
    const h = await createExportHarness("bower-export-csp-");
    await seedComponent(h.vault);
    const targetDir = path.join(h.root, "exports-csp");
    const exported = await exportComponentBundle({
      vaultManager: h.vault,
      previewCompiler: h.compiler,
      request: { session: h.session, slug: "export-card", targetDir },
      exportedAt: "2026-01-01T00:00:00.000Z",
    });
    const indexHtml = await fsp.readFile(path.join(exported.exportDir, "index.html"), "utf8");
    expect(indexHtml).toContain(
      `<meta http-equiv="Content-Security-Policy" content="${OFFLINE_EXPORT_CSP}" />`,
    );
    expect(indexHtml).toContain("default-src 'none'");
    expect(indexHtml).toContain("script-src 'self'");
    expect(indexHtml).toContain("style-src 'self' 'unsafe-inline'");
    expect(indexHtml).toContain("img-src 'self' data:");
    expect(indexHtml).toContain("font-src 'self' data:");
    expect(indexHtml).toContain("connect-src 'none'");
    expect(indexHtml).toContain("media-src 'none'");
    expect(indexHtml).toContain("object-src 'none'");
    expect(indexHtml).toContain("frame-src 'none'");
    expect(indexHtml).toContain("base-uri 'none'");
    expect(indexHtml).toContain("form-action 'none'");
    expect(indexHtml).not.toMatch(/https?:\/\//i);
    expect(indexHtml).not.toMatch(/bower-sandbox:|bower-media:/);

    const meta = JSON.parse(
      await fsp.readFile(path.join(exported.exportDir, "meta.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(Object.keys(meta).sort()).toEqual(
      [
        "schemaVersion",
        "slug",
        "name",
        "category",
        "summary",
        "tags",
        "framework",
        "version",
        "runtimeDeps",
        "previewParams",
        "publication",
        "files",
        "exportedAt",
      ].sort(),
    );
    for (const privateKey of [
      "instanceUid",
      "sourceInspirationIds",
      "tasteSlug",
      "origin",
      "aiReplication",
      "createdAt",
      "updatedAt",
      "status",
      "isDemo",
      "isStarterTemplate",
    ]) {
      expect(meta).not.toHaveProperty(privateKey);
    }
    const publication = meta.publication as Record<string, unknown>;
    expect(Object.keys(publication).sort()).toEqual(
      ["visibility", "pricingTier", "freeCopyQuota", "slug"].sort(),
    );
    expect(publication).not.toHaveProperty("publishedAt");
    const previewParams = meta.previewParams as Record<string, unknown>;
    expect(Object.keys(previewParams).sort()).toEqual(
      [
        "viewport",
        "background",
        "scale",
        "defaultProps",
        "autoplay",
        "respectReducedMotion",
      ].sort(),
    );
    expect(previewParams.defaultProps).toEqual({ label: "导出" });
  });

  it("rejects exporting legacy component code containing remote http(s) resource URLs", async () => {
    const h = await createExportHarness("bower-export-remote-");
    await seedComponent(h.vault);
    const remoteSource = [
      'import { useState } from "react";',
      "export default function Component() {",
      '  return <img src="https://evil.example/tracker.png" alt="remote" />;',
      "}",
      "",
    ].join("\n");
    await fsp.writeFile(
      path.join(h.vaultDir, "components", "export-card", "Component.tsx"),
      remoteSource,
      "utf8",
    );
    const targetDir = path.join(h.root, "exports-remote");
    await expectBowerErrorCode(
      () =>
        exportComponentBundle({
          vaultManager: h.vault,
          previewCompiler: h.compiler,
          request: { session: h.session, slug: "export-card", targetDir },
        }),
      "COMPONENT_SOURCE_INVALID",
    );
    expect(fs.existsSync(path.join(targetDir, "export-card"))).toBe(false);
  });
});

describe("[R1-B7] export rejects symlink/junction escapes and non-empty target directories", () => {
  it("refuses a symlink/junction child pointing into the Vault and leaves protected bytes unchanged", async () => {
    const h = await createExportHarness("bower-export-junction-");
    await seedComponent(h.vault);
    const baselineVaultJson = await fsp.readFile(path.join(h.vaultDir, "vault.json"));
    const baselineMeta = await fsp.readFile(
      path.join(h.vaultDir, "components", "export-card", "meta.json"),
    );
    const baselineCode = await fsp.readFile(
      path.join(h.vaultDir, "components", "export-card", "Component.tsx"),
    );
    const targetDir = path.join(h.root, "exports-junction");
    await fsp.mkdir(targetDir, { recursive: true });
    const junction = path.join(targetDir, "export-card");
    fs.symlinkSync(h.vaultDir, junction, process.platform === "win32" ? "junction" : "dir");
    junctionsToRemove.push(junction);
    await expectBowerErrorCode(
      () =>
        exportComponentBundle({
          vaultManager: h.vault,
          previewCompiler: h.compiler,
          request: { session: h.session, slug: "export-card", targetDir },
        }),
      "PATH_TRAVERSAL",
    );
    expect(
      (await fsp.readFile(path.join(h.vaultDir, "vault.json"))).equals(baselineVaultJson),
    ).toBe(true);
    expect(
      (await fsp.readFile(path.join(h.vaultDir, "components", "export-card", "meta.json"))).equals(
        baselineMeta,
      ),
    ).toBe(true);
    expect(
      (
        await fsp.readFile(path.join(h.vaultDir, "components", "export-card", "Component.tsx"))
      ).equals(baselineCode),
    ).toBe(true);
  });

  it("refuses non-empty unrelated target directories, repeated exports, and protected overlaps", async () => {
    const h = await createExportHarness("bower-export-nonempty-");
    await seedComponent(h.vault);
    const targetDir = path.join(h.root, "exports-nonempty");
    const exportDir = path.join(targetDir, "export-card");
    await fsp.mkdir(exportDir, { recursive: true });
    const keepPath = path.join(exportDir, "keep.txt");
    const metaSentinelPath = path.join(exportDir, "meta.json");
    await fsp.writeFile(keepPath, "ORIGINAL-KEEP", "utf8");
    await fsp.writeFile(metaSentinelPath, '{"sentinel":true}\n', "utf8");
    await expectBowerErrorCode(
      () =>
        exportComponentBundle({
          vaultManager: h.vault,
          previewCompiler: h.compiler,
          request: { session: h.session, slug: "export-card", targetDir },
        }),
      "PATH_TRAVERSAL",
    );
    expect(await fsp.readFile(keepPath, "utf8")).toBe("ORIGINAL-KEEP");
    expect(await fsp.readFile(metaSentinelPath, "utf8")).toBe('{"sentinel":true}\n');
    expect((await fsp.readdir(exportDir)).sort()).toEqual(["keep.txt", "meta.json"]);

    const freshTarget = path.join(h.root, "exports-repeat");
    const first = await exportComponentBundle({
      vaultManager: h.vault,
      previewCompiler: h.compiler,
      request: { session: h.session, slug: "export-card", targetDir: freshTarget },
    });
    const indexBytes = await fsp.readFile(path.join(first.exportDir, "index.html"));
    await expectBowerErrorCode(
      () =>
        exportComponentBundle({
          vaultManager: h.vault,
          previewCompiler: h.compiler,
          request: { session: h.session, slug: "export-card", targetDir: freshTarget },
        }),
      "PATH_TRAVERSAL",
    );
    expect((await fsp.readFile(path.join(first.exportDir, "index.html"))).equals(indexBytes)).toBe(
      true,
    );

    const protectedRoot = path.join(h.root, "user-data");
    await fsp.mkdir(protectedRoot, { recursive: true });
    const protectedSentinel = path.join(protectedRoot, "settings.json");
    await fsp.writeFile(protectedSentinel, '{"theme":"dark"}\n', "utf8");
    await seedComponent(h.vault, "user-data");
    await expectBowerErrorCode(
      () =>
        exportComponentBundle({
          vaultManager: h.vault,
          previewCompiler: h.compiler,
          request: { session: h.session, slug: "user-data", targetDir: h.root },
          protectedDirs: [protectedRoot],
        }),
      "PATH_TRAVERSAL",
    );
    expect(await fsp.readFile(protectedSentinel, "utf8")).toBe('{"theme":"dark"}\n');
  });

  it("[N4] rejects static export when preview cache-key.txt has same 16-hex prefix but mismatched tail", async () => {
    const h = await createExportHarness("bower-export-n4-collision-");
    await seedComponent(h.vault);
    const compiled = await h.compiler.compile({
      session: h.session,
      source: VALID_COMPONENT_SOURCE,
      runtimeDeps: ["react"],
      forceRecompile: true,
    });
    const previewRoot = h.compiler.getPreviewRoot();
    if (!previewRoot) {
      throw new Error("Expected previewRoot");
    }
    const cacheDir = resolvePreviewCacheEntryDir(previewRoot, compiled.cacheKey);
    const flippedTail = compiled.cacheKey.endsWith("0") ? "1" : "0";
    const mismatchedKey = `${compiled.cacheKey.slice(0, 63)}${flippedTail}`;
    await fsp.writeFile(path.join(cacheDir, PREVIEW_CACHE_META_FILE), `${mismatchedKey}\n`, "utf8");

    const collisionTarget = path.join(h.root, "exports-n4-collision");
    const tamperingCompiler = {
      getPreviewRoot: () => h.compiler.getPreviewRoot(),
      compile: async () => compiled,
    };
    await expectBowerErrorCode(
      () =>
        exportComponentBundle({
          vaultManager: h.vault,
          previewCompiler: tamperingCompiler,
          request: { session: h.session, slug: "export-card", targetDir: collisionTarget },
        }),
      "COMPONENT_COMPILE_FAILED",
    );
    expect(fs.existsSync(path.join(collisionTarget, "export-card"))).toBe(false);
  });
});
