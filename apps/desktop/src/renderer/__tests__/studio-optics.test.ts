import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { VaultManager } from "@bower/core";
import { BowerError, type VaultSessionRef } from "@bower/shared";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AiStatusRing } from "@/components/kokonutui/ai-status-ring";
import { StudioAmbientLayer } from "@/components/workbench/studio-ambient-layer";
import { StudioSidebar } from "@/components/workbench/studio-sidebar";
import { exportComponentBundle } from "../../main/component-export";
import { PreviewCompiler } from "../../main/preview-compiler";

const RENDERER_ROOT = path.resolve(import.meta.dirname, "..");
const DESKTOP_ROOT = path.resolve(RENDERER_ROOT, "../..");

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__") continue;
      results.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx|css)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function extractKeyframeBlocks(css: string): Array<{ name: string; body: string }> {
  const blocks: Array<{ name: string; body: string }> = [];
  const regex = /@keyframes\s+([\w-]+)\s*\{/g;
  let match = regex.exec(css);
  while (match) {
    const openIndex = regex.lastIndex - 1;
    let depth = 0;
    let cursor = openIndex;
    for (; cursor < css.length; cursor += 1) {
      const char = css[cursor];
      if (char === "{") depth += 1;
      else if (char === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    blocks.push({
      name: match[1] ?? "",
      body: css.slice(openIndex + 1, cursor),
    });
    regex.lastIndex = cursor + 1;
    match = regex.exec(css);
  }
  return blocks;
}

function parseColor(raw: string): { r: number; g: number; b: number; a: number } {
  const hex = /^#([0-9a-f]{6})$/i.exec(raw.trim());
  if (hex?.[1]) {
    const value = hex[1];
    return {
      r: Number.parseInt(value.slice(0, 2), 16),
      g: Number.parseInt(value.slice(2, 4), 16),
      b: Number.parseInt(value.slice(4, 6), 16),
      a: 1,
    };
  }
  const rgba = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(
    raw.trim(),
  );
  if (rgba) {
    return {
      r: Number(rgba[1]),
      g: Number(rgba[2]),
      b: Number(rgba[3]),
      a: rgba[4] !== undefined ? Number(rgba[4]) : 1,
    };
  }
  throw new Error(`Unsupported color: ${raw}`);
}

function luminance(color: { r: number; g: number; b: number }): number {
  const linear = (value: number) => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b);
}

function contrastRatio(
  fg: { r: number; g: number; b: number },
  bg: { r: number; g: number; b: number },
) {
  const a = luminance(fg);
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function parseThemeVars(block: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const match of block.matchAll(/(--bower-host-[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    const key = match[1];
    const value = match[2];
    if (key && value) {
      vars[key] = value.trim();
    }
  }
  return vars;
}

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

describe("Track D studio optics and packaging guards", () => {
  it("keeps every @keyframes block on compositor-only properties and rainbow animation conditional", () => {
    const files = collectSourceFiles(RENDERER_ROOT);
    const cssPaths = files.filter((file) => file.endsWith(".css"));
    expect(cssPaths.length).toBeGreaterThan(0);
    const allowedProps = new Set(["transform", "opacity", "stroke-dasharray"]);
    let keyframeCount = 0;
    for (const file of [...files.filter((entry) => /\.(ts|tsx)$/.test(entry)), ...cssPaths]) {
      const content = fs.readFileSync(file, "utf8");
      const rel = path.relative(RENDERER_ROOT, file).replaceAll("\\", "/");
      for (const block of extractKeyframeBlocks(content)) {
        keyframeCount += 1;
        const props = [...block.body.matchAll(/([a-zA-Z-]+)\s*:/g)].map((m) => m[1]);
        expect(props.length, `${rel} @keyframes ${block.name}`).toBeGreaterThan(0);
        for (const prop of props) {
          expect(
            allowedProps.has(prop ?? ""),
            `${rel} @keyframes ${block.name} animates ${prop}`,
          ).toBe(true);
        }
      }
    }
    expect(keyframeCount).toBeGreaterThanOrEqual(2);

    const globalsCss = fs.readFileSync(path.join(RENDERER_ROOT, "styles/globals.css"), "utf8");
    expect(globalsCss).toContain("@keyframes bower-studio-beam");
    expect(globalsCss).toMatch(
      /@keyframes bower-studio-beam\s*\{[\s\S]*?transform:\s*rotate\(0deg\)[\s\S]*?transform:\s*rotate\(360deg\)/,
    );
    expect(globalsCss).toContain(".ai-rainbow-active::before");
    expect(globalsCss).toContain("mask-composite: exclude");
    expect(globalsCss).toMatch(
      /\.ai-rainbow-active::before\s*\{[\s\S]*?animation:\s*bower-studio-beam/,
    );

    const rainbowFiles = files
      .filter((file) => fs.readFileSync(file, "utf8").includes("ai-rainbow-active"))
      .map((file) => path.relative(RENDERER_ROOT, file).replaceAll("\\", "/"))
      .sort();
    expect(rainbowFiles).toEqual([
      "components/kokonutui/ai-status-ring.tsx",
      "components/studio/studio-ai.ts",
      "styles/globals.css",
    ]);

    const ringSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/kokonutui/ai-status-ring.tsx"),
      "utf8",
    );
    expect(ringSrc).toMatch(
      /rainbowActive\s*&&\s*status\s*===\s*"processing"\s*&&\s*"ai-rainbow-active"/,
    );
    expect(ringSrc).toContain('case "idle":\n        return 0;');

    const idleHtml = renderToStaticMarkup(
      React.createElement(AiStatusRing, { status: "idle", size: "sm", rainbowActive: true }),
    );
    expect(idleHtml).not.toContain("ai-rainbow-active");
    expect(idleHtml).not.toContain("stroke-dasharray");

    const processingIdleHtml = renderToStaticMarkup(
      React.createElement(AiStatusRing, { status: "processing", size: "md" }),
    );
    expect(processingIdleHtml).not.toContain("ai-rainbow-active");

    const runningHtml = renderToStaticMarkup(
      React.createElement(AiStatusRing, { status: "processing", size: "md", rainbowActive: true }),
    );
    expect(runningHtml).toContain("ai-rainbow-active");

    const panelSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/studio/StudioAiPanel.tsx"),
      "utf8",
    );
    expect((panelSrc.match(/studioAiRunClassName\(/g) ?? []).length).toBe(2);
    expect(panelSrc).not.toContain('"ai-rainbow-active"');

    for (const listFile of [
      "components/workbench/inspiration-card.tsx",
      "components/workbench/inspiration-workspace.tsx",
    ]) {
      const source = fs.readFileSync(path.join(RENDERER_ROOT, listFile), "utf8");
      expect(source, `${listFile} must not animate list cards`).not.toContain("ai-rainbow-active");
    }

    const willChangeFiles = files
      .filter((file) => fs.readFileSync(file, "utf8").includes("will-change"))
      .map((file) => path.relative(RENDERER_ROOT, file).replaceAll("\\", "/"));
    expect(willChangeFiles).toEqual(["styles/globals.css"]);
    const willMatches = [...globalsCss.matchAll(/will-change\s*:/g)];
    expect(willMatches.length).toBeGreaterThan(0);
    for (const match of willMatches) {
      const before = globalsCss.slice(0, match.index);
      const lastOpen = before.lastIndexOf("{");
      const lastClose = before.lastIndexOf("}");
      const selector = before.slice(lastClose + 1, lastOpen).trim();
      expect(selector).toContain(".ai-rainbow-active");
    }
    expect(globalsCss).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.ai-rainbow-active::before\s*\{[\s\S]*?animation:\s*none/,
    );
  });

  it("keeps studio optics tokens inside --bower-host-*, isolated from --taste-*, and AA contrast on both themes", () => {
    const globalsCss = fs.readFileSync(path.join(RENDERER_ROOT, "styles/globals.css"), "utf8");
    expect(globalsCss).not.toMatch(/--taste-[a-z0-9-]+\s*:/i);
    expect(globalsCss).not.toMatch(/backdrop-blur|backdrop-filter/i);
    expect(globalsCss).not.toMatch(/filter:\s*blur\(/i);
    expect(globalsCss).not.toMatch(/transition-all|transition:\s*all/);
    expect(globalsCss).not.toContain("setInterval");

    const lightBlock = /:root,\s*\[data-theme="light"\]\s*\{([\s\S]*?)\}/.exec(globalsCss)?.[1];
    const darkBlock = /\.dark,\s*\[data-theme="dark"\]\s*\{([\s\S]*?)\}/.exec(globalsCss)?.[1];
    if (!lightBlock || !darkBlock) {
      throw new Error("Missing theme blocks in globals.css");
    }
    for (const block of [lightBlock, darkBlock]) {
      const declared = [...block.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((match) => match[1] ?? "");
      expect(declared.length).toBeGreaterThan(20);
      expect(declared.every((name) => name.startsWith("--bower-host-"))).toBe(true);
    }

    const lightVars = parseThemeVars(lightBlock);
    const darkVars = parseThemeVars(darkBlock);
    for (const required of [
      "--bower-host-studio-bg",
      "--bower-host-studio-panel",
      "--bower-host-studio-surface",
      "--bower-host-studio-hairline",
      "--bower-host-studio-rim",
      "--bower-host-studio-beam",
      "--bower-host-studio-rainbow",
    ]) {
      expect(lightVars[required]).toBeDefined();
      expect(darkVars[required]).toBeDefined();
    }
    expect(darkVars["--bower-host-studio-bg"]?.toLowerCase()).toBe("#09090b");
    expect(darkVars["--bower-host-studio-panel"]?.toLowerCase()).toBe("#0c0c0f");
    expect(darkVars["--bower-host-studio-surface"]?.toLowerCase()).toBe("#111115");
    expect(lightVars["--bower-host-studio-bg"]?.toLowerCase()).toBe("#f8f5ef");

    for (const [themeName, vars] of [
      ["light", lightVars],
      ["dark", darkVars],
    ] as const) {
      const backgrounds = [
        parseColor(vars["--bower-host-studio-bg"] ?? ""),
        parseColor(vars["--bower-host-studio-panel"] ?? ""),
        parseColor(vars["--bower-host-studio-surface"] ?? ""),
      ];
      for (const inkKey of ["--bower-host-ink", "--bower-host-ink-2", "--bower-host-ink-3"]) {
        const ink = parseColor(vars[inkKey] ?? "");
        for (const bg of backgrounds) {
          expect(contrastRatio(ink, bg), `${themeName} ${inkKey}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      expect(
        contrastRatio(
          parseColor(vars["--bower-host-accent-fg"] ?? ""),
          parseColor(vars["--bower-host-accent"] ?? ""),
        ),
        `${themeName} accent`,
      ).toBeGreaterThanOrEqual(4.5);
    }

    const ambientHtml = renderToStaticMarkup(React.createElement(StudioAmbientLayer));
    expect(ambientHtml).toContain("studio-ambient");
    expect(ambientHtml).toContain('aria-hidden="true"');
    const ambientSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/workbench/studio-ambient-layer.tsx"),
      "utf8",
    );
    expect(ambientSrc).not.toMatch(/backdrop|filter|setInterval|transition-all/);
    expect(ambientSrc).toContain("pointer-events");
    expect(ambientSrc).toContain("studio-ambient-softbox");

    const sidebarHtml = renderToStaticMarkup(
      React.createElement(StudioSidebar, {
        view: "all",
        collapsed: false,
        onToggleCollapsed: () => undefined,
        scope: { kind: "all" },
        boards: [],
        allCount: 3,
        inboxCount: 1,
        boardCounts: new Map(),
        motionCount: 1,
        componentsCount: 2,
        theme: "dark",
        onSelectView: () => undefined,
        onSelectScope: () => undefined,
        onCollect: () => undefined,
        onCreateBoard: async () => undefined,
        onRenameBoard: async () => undefined,
        onDeleteBoard: async () => undefined,
        onOpenSettings: () => undefined,
        onToggleTheme: () => undefined,
      }),
    );
    for (const label of ["全部素材", "微交互与动效", "我的组件库", "审美基因", "收集素材"]) {
      expect(sidebarHtml).toContain(label);
    }

    const appSrc = fs.readFileSync(path.join(RENDERER_ROOT, "App.tsx"), "utf8");
    expect(appSrc).toContain("<BowerNextShell");
    expect(appSrc).toContain("<VaultView");
    expect(appSrc).toContain("<StudioAmbientLayer");
    expect(appSrc).not.toContain("componentsDrawerOpen");
    expect((appSrc.match(/<PanelErrorBoundary\b/g) ?? []).length).toBe(7);
  });

  it("exports a self-contained offline static preview bundle without local paths or secrets", async () => {
    const root = await fsp.realpath(
      await fsp.mkdtemp(path.join(os.tmpdir(), "bower-trackd-export-")),
    );
    const vaultDir = path.join(root, "vault");
    const cacheDir = path.join(root, "cache");
    const vault = new VaultManager({ cacheRootOverride: cacheDir });
    try {
      const status = await vault.open(vaultDir, { name: "Export Vault", createIfMissing: true });
      const session: VaultSessionRef = {
        vaultInstanceKey: status.vaultInstanceKey,
        vaultEpoch: status.vaultEpoch,
      };
      const componentSource = [
        'import { useState } from "react";',
        "",
        "export default function Component() {",
        "  const [count, setCount] = useState(0);",
        "  return (",
        '    <button type="button" onClick={() => setCount((value) => value + 1)}>',
        "      棱镜按钮 {count}",
        "    </button>",
        "  );",
        "}",
        "",
      ].join("\n");
      await vault.upsertComponent({
        slug: "prism-button",
        name: "棱镜按钮",
        category: "micro-interaction",
        summary: "带微光反馈的暗色按钮",
        tags: ["弹性", "暗色高光"],
        runtimeDeps: ["react"],
        previewParams: { viewport: { width: 640, height: 360 }, background: "taste" },
        publication: {
          visibility: "public",
          pricingTier: "pro",
          freeCopyQuota: 2,
          slug: "prism-button-public",
        },
        code: componentSource,
      });
      const compiler = new PreviewCompiler({
        vaultManager: vault,
        assetsDir: path.join(DESKTOP_ROOT, "src/main/sandbox-assets"),
      });
      const targetDir = path.join(root, "exports");
      const exported = await exportComponentBundle({
        vaultManager: vault,
        previewCompiler: compiler,
        request: { session, slug: "prism-button", targetDir },
        exportedAt: "2026-01-01T00:00:00.000Z",
      });
      expect(exported.slug).toBe("prism-button");
      expect(path.basename(exported.exportDir)).toBe("prism-button");
      expect(exported.files).toEqual([
        "index.html",
        "bundle.js",
        "tokens.css",
        "preview-base.css",
        "meta.json",
      ]);

      const contents = new Map<string, string>();
      for (const fileName of exported.files) {
        const filePath = path.join(exported.exportDir, fileName);
        const stat = await fsp.stat(filePath);
        expect(stat.isFile()).toBe(true);
        expect(stat.size).toBeGreaterThan(0);
        contents.set(fileName, await fsp.readFile(filePath, "utf8"));
      }

      const meta = JSON.parse(contents.get("meta.json") ?? "{}") as {
        slug?: string;
        exportedAt?: string;
        publication?: {
          visibility?: string;
          pricingTier?: string;
          freeCopyQuota?: number;
          slug?: string;
        };
      };
      expect(meta.slug).toBe("prism-button");
      expect(meta.exportedAt).toBe("2026-01-01T00:00:00.000Z");
      expect(meta.publication).toEqual({
        visibility: "public",
        pricingTier: "pro",
        freeCopyQuota: 2,
        slug: "prism-button-public",
      });

      const indexHtml = contents.get("index.html") ?? "";
      expect(indexHtml).toContain('href="./tokens.css"');
      expect(indexHtml).toContain('href="./preview-base.css"');
      expect(indexHtml).toContain('src="./bundle.js"');
      expect(indexHtml).not.toMatch(/https?:\/\//i);
      expect(indexHtml).not.toMatch(/bower-sandbox:|bower-media:/);

      const forbiddenPaths = [root, vaultDir, cacheDir, DESKTOP_ROOT];
      for (const [fileName, content] of contents) {
        for (const forbidden of forbiddenPaths) {
          expect(content, `${fileName} leaks ${forbidden}`).not.toContain(forbidden);
        }
        expect(content, `${fileName} leaked secret`).not.toMatch(
          /\bAIza[0-9A-Za-z_-]{20,}\b|\bsk-[A-Za-z0-9_-]{20,}\b/,
        );
      }
      const bundleJs = contents.get("bundle.js") ?? "";
      expect(bundleJs).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|WebSocket/);
      expect(bundleJs).not.toContain("process.env");

      const dialogTargetDir = path.join(root, "exports-dialog");
      const exportedViaDialog = await exportComponentBundle({
        vaultManager: vault,
        previewCompiler: compiler,
        request: { session, slug: "prism-button" },
        selectDirectory: async () => dialogTargetDir,
      });
      expect(exportedViaDialog.exportDir).toBe(path.join(dialogTargetDir, "prism-button"));
      expect(await fsp.stat(path.join(exportedViaDialog.exportDir, "index.html"))).toBeTruthy();

      const aliasParent = await fsp.realpath(
        await fsp.mkdtemp(path.join(os.tmpdir(), "bower-trackd-alias-")),
      );
      const aliasRoot = path.join(aliasParent, "root-alias");
      await fsp.symlink(root, aliasRoot, process.platform === "win32" ? "junction" : "dir");
      try {
        const aliasedDialogTargetDir = path.join(aliasRoot, "exports-dialog-alias");
        const exportedViaAlias = await exportComponentBundle({
          vaultManager: vault,
          previewCompiler: compiler,
          request: { session, slug: "prism-button" },
          selectDirectory: async () => aliasedDialogTargetDir,
        });
        expect(exportedViaAlias.exportDir).toBe(
          path.join(root, "exports-dialog-alias", "prism-button"),
        );
        expect(await fsp.stat(path.join(exportedViaAlias.exportDir, "index.html"))).toBeTruthy();
      } finally {
        await fsp.unlink(aliasRoot).catch(() => undefined);
        await fsp.rm(aliasParent, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      }

      await expectBowerErrorCode(
        () =>
          exportComponentBundle({
            vaultManager: vault,
            previewCompiler: compiler,
            request: {
              session: { vaultInstanceKey: "f".repeat(64), vaultEpoch: 1 },
              slug: "prism-button",
              targetDir,
            },
          }),
        "VAULT_TARGET_MISMATCH",
      );
      await expectBowerErrorCode(
        () =>
          exportComponentBundle({
            vaultManager: vault,
            previewCompiler: compiler,
            request: {
              session,
              slug: "prism-button",
              targetDir: path.join(vaultDir, "exports"),
            },
          }),
        "PATH_TRAVERSAL",
      );

      const ipcSrc = fs.readFileSync(path.join(DESKTOP_ROOT, "src/main/ipc-handlers.ts"), "utf8");
      expect(ipcSrc).toContain("exportComponentBundle");
      expect(ipcSrc).not.toContain("components.exportBundle is not implemented yet");
      const studioSrc = fs.readFileSync(
        path.join(RENDERER_ROOT, "components/studio/ComponentStudio.tsx"),
        "utf8",
      );
      expect(studioSrc).toContain("导出静态预览包");
    } finally {
      await vault.close();
      await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
});
