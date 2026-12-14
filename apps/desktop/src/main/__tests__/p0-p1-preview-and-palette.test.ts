import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { VaultManager } from "@bower/core";
import { BowerError, deriveTasteTokens, renderTasteCssVariables } from "@bower/shared";
import { afterEach, describe, expect, it } from "vitest";
import { exportComponentBundle } from "../component-export.js";
import { PreviewCompiler, resolvePreviewCacheEntryDir } from "../preview-compiler.js";
import { compileSandboxTailwindCss, extractTailwindCandidates } from "../tailwind-sandbox.js";

const SANDBOX_ASSETS_DIR = path.resolve(import.meta.dirname, "../sandbox-assets");
const DEFAULT_TASTE_CSS = renderTasteCssVariables(deriveTasteTokens({}).tokens);

const TAILWIND_COMPONENT_SOURCE = [
  'import { useState } from "react";',
  "",
  "export default function Component() {",
  "  const [active, setActive] = useState(false);",
  "  return (",
  '    <div className="flex items-center gap-3 rounded-xl bg-blue-600 px-4 py-2 text-white">',
  '      <button type="button" onClick={() => setActive((v) => !v)}>',
  '        {active ? "Active" : "Idle"}',
  "      </button>",
  "    </div>",
  "  );",
  "}",
  "",
].join("\n");

const tempRoots: string[] = [];

afterEach(async () => {
  for (const root of tempRoots.splice(0)) {
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  }
});

describe("P0-3 offline Tailwind CSS compilation, dark color-scheme & P1-4 Windows MAX_PATH hardening", () => {
  it("extracts utility candidates and compiles offline Tailwind CSS with zero remote URLs", async () => {
    const candidates = extractTailwindCandidates(TAILWIND_COMPONENT_SOURCE);
    expect(candidates).toContain("rounded-xl");
    expect(candidates).toContain("bg-blue-600");

    const css = await compileSandboxTailwindCss({
      source: TAILWIND_COMPONENT_SOURCE,
      assetsDir: SANDBOX_ASSETS_DIR,
    });
    expect(css).toContain(".rounded-xl");
    expect(css).toContain(".bg-blue-600");
    expect(css).toContain(".flex");
    expect(css).not.toMatch(/https?:\/\//i);
  });

  it("preserves utilities on lines containing https:// URLs, prioritizes utilities past 4500 identifiers, and enforces CSS byte cap", async () => {
    const urlLineSource = [
      "export default function Component() {",
      '  const docs = "https://example.com";',
      '  return <div data-url={docs}>https://example.com <span className="rounded-xl bg-emerald-500">Link</span></div>;',
      "}",
      "",
    ].join("\n");
    const urlCss = await compileSandboxTailwindCss({
      source: urlLineSource,
      assetsDir: SANDBOX_ASSETS_DIR,
    });
    expect(urlCss).toContain(".rounded-xl");
    expect(urlCss).toContain(".bg-emerald-500");
    expect(urlCss).not.toMatch(/https?:\/\//i);

    const fillerDecls = Array.from({ length: 4500 }, (_, i) => `const ident${i} = ${i};`).join(
      "\n",
    );
    const largeSource = `${fillerDecls}\nexport default function Big() { return <div className="rounded-2xl bg-violet-600" />; }\n`;
    const largeCss = await compileSandboxTailwindCss({
      source: largeSource,
      assetsDir: SANDBOX_ASSETS_DIR,
    });
    expect(largeCss).toContain(".rounded-2xl");
    expect(largeCss).toContain(".bg-violet-600");

    let caught: unknown;
    try {
      await compileSandboxTailwindCss({
        source: TAILWIND_COMPONENT_SOURCE,
        assetsDir: SANDBOX_ASSETS_DIR,
        maxCssBytes: 64,
      });
    } catch (error) {
      caught = error;
    }
    expect(BowerError.isBowerError(caught)).toBe(true);
    if (BowerError.isBowerError(caught)) {
      expect(caught.code).toBe("COMPONENT_COMPILE_FAILED");
    }
  });

  it("compiles Tailwind CSS into preview cache & static offline export with short Windows cache paths and dark color-scheme", async () => {
    const tempBase = await fsp.realpath(
      await fsp.mkdtemp(path.join(os.tmpdir(), "bower-p0p1-pw-")),
    );
    tempRoots.push(tempBase);

    const realisticLocalCache = path.join(tempBase, "cache");
    const vaultDir = path.join(tempBase, "vault");
    const vault = new VaultManager({ cacheRootOverride: realisticLocalCache });
    await vault.open(vaultDir, { name: "Tailwind Export Verify", createIfMissing: true });

    try {
      const session = vault.getSessionRef();
      await vault.upsertComponent({
        slug: "tw-dark-card",
        name: "TW Dark Card",
        category: "micro-interaction",
        tasteSlug: "starter-demo-taste",
        runtimeDeps: ["react"],
        previewParams: {
          viewport: { width: 720, height: 420 },
          background: "dark",
          scale: 1,
          defaultProps: { title: "Dark Canvas" },
          autoplay: true,
          respectReducedMotion: true,
        },
        code: TAILWIND_COMPONENT_SOURCE,
        session,
        createOnly: true,
      });

      const compiler = new PreviewCompiler({
        vaultManager: vault,
        assetsDir: SANDBOX_ASSETS_DIR,
      });

      const compiledDark = await compiler.compile({
        source: TAILWIND_COMPONENT_SOURCE,
        runtimeDeps: ["react"],
        previewParams: {
          viewport: { width: 720, height: 420 },
          background: "dark",
          scale: 1,
          defaultProps: {},
          autoplay: true,
          respectReducedMotion: true,
        },
        tasteTokensCss: DEFAULT_TASTE_CSS,
        hostTheme: "dark",
      });

      const previewRoot = compiler.getPreviewRoot();
      expect(previewRoot).toBeTruthy();
      if (!previewRoot) {
        throw new Error("Expected previewRoot to be initialized");
      }
      const cacheEntryDir = resolvePreviewCacheEntryDir(previewRoot, compiledDark.cacheKey);
      const previewCssPath = path.join(cacheEntryDir, "preview-base.css");
      expect(previewCssPath.length).toBeLessThan(200);
      expect(
        path.join(
          "C:\\Users\\Developer\\AppData\\Local\\Bower\\cache",
          path.relative(realisticLocalCache, previewCssPath),
        ).length,
      ).toBeLessThan(200);

      const previewHtml = await fsp.readFile(path.join(cacheEntryDir, "index.html"), "utf8");
      expect(previewHtml).toContain('data-canvas-bg="dark"');
      expect(previewHtml).toContain('<meta name="color-scheme" content="dark" />');

      const previewCss = await fsp.readFile(previewCssPath, "utf8");
      expect(previewCss).toContain(".rounded-xl");
      expect(previewCss).toContain(".bg-blue-600");
      expect(previewCss).not.toMatch(/https?:\/\//i);

      const compiledChecker = await compiler.compile({
        source: TAILWIND_COMPONENT_SOURCE,
        runtimeDeps: ["react"],
        previewParams: {
          viewport: { width: 720, height: 420 },
          background: "checker",
          scale: 1,
          defaultProps: {},
          autoplay: true,
          respectReducedMotion: true,
        },
        tasteTokensCss: DEFAULT_TASTE_CSS,
        hostTheme: "dark",
      });
      const checkerDir = resolvePreviewCacheEntryDir(previewRoot, compiledChecker.cacheKey);
      const checkerHtml = await fsp.readFile(path.join(checkerDir, "index.html"), "utf8");
      expect(checkerHtml).toContain('data-canvas-bg="checker"');

      const exportRoot = path.join(tempBase, "offline-export");
      const exported = await exportComponentBundle({
        vaultManager: vault,
        previewCompiler: compiler,
        request: { session, slug: "tw-dark-card", targetDir: exportRoot },
        exportedAt: "2026-12-15T00:00:00.000Z",
      });
      const exportedCss = await fsp.readFile(
        path.join(exported.exportDir, "preview-base.css"),
        "utf8",
      );
      expect(exportedCss).toContain(".rounded-xl");
      expect(exportedCss).toContain(".bg-blue-600");
      expect(exportedCss).not.toMatch(/https?:\/\//i);
    } finally {
      await vault.close();
    }
  });
});
