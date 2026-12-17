import fs from "node:fs";
import path from "node:path";
import { BoardEntitySchema, InspirationMetaSchema } from "@bower/shared";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FableDesktopShell } from "@/components/fable/FableShell";
import { FableVault } from "@/components/fable/FableVault";
import { colorMatch } from "@/components/fable/fable-color";
import {
  assetsInScope,
  filterAssets,
  folderFamily,
  formatBytes,
  formatDate,
  hueRank,
  isLong,
  isMotion,
  KIND,
  layoutColumns,
  layoutRows,
  NO_FILTERS,
  neighbour,
  readDims,
  resolveFableKind,
  shapeOf,
  toFableAsset,
} from "@/components/fable/fable-model";
import { hydrateInspiration } from "@/lib/host-bridge-adapter";

const RENDERER_ROOT = path.resolve(import.meta.dirname, "..");

function makeItem(
  id: string,
  overrides: Partial<{
    title: string;
    mediaKind: "image" | "gif" | "video";
    width: number;
    height: number;
    durationMs: number;
    createdAt: string;
    boardSlugs: string[];
    tags: string[];
    paletteOklch: string[];
    sourcePageUrl: string;
    isDemo: boolean;
  }> = {},
) {
  const meta = InspirationMetaSchema.parse({
    id,
    blobSha256: "a".repeat(64),
    mimeType: overrides.mediaKind === "video" ? "video/mp4" : "image/png",
    ext: overrides.mediaKind === "video" ? "mp4" : "png",
    sizeBytes: 2048,
    width: overrides.width ?? 1600,
    height: overrides.height ?? 1000,
    mediaKind: overrides.mediaKind ?? "image",
    durationMs: overrides.durationMs,
    title: overrides.title ?? `Asset ${id}`,
    notes: "real note",
    boardSlugs: overrides.boardSlugs ?? [],
    tags: overrides.tags ?? [],
    captureSource: "manual" as const,
    paletteOklch: overrides.paletteOklch ?? ["oklch(0.62 0.2 25)", "oklch(0.95 0.01 80)"],
    sourcePageUrl: overrides.sourcePageUrl,
    isDemo: overrides.isDemo,
    createdAt: overrides.createdAt ?? "2026-12-15T10:00:00.000Z",
    updatedAt: overrides.createdAt ?? "2026-12-15T10:00:00.000Z",
  });
  return hydrateInspiration(meta);
}

const source = {
  getThumbUrl: (sha: string) => `bower-media://thumb/${sha}/480`,
  getBlobUrl: (sha: string) => `bower-media://blob/${sha}`,
};

describe("Fable 5.2 Stage 1 design system assets", () => {
  it("ships neutral tokens, Bower Sans local asset + OFL, dual themes and reduced-motion rules", () => {
    const tokens = fs.readFileSync(path.join(RENDERER_ROOT, "styles/fable/tokens.css"), "utf8");
    expect(tokens).toContain('font-family: "Bower Sans"');
    expect(tokens).toContain("bower-sans-latin.woff2");
    expect(tokens).toContain("font-display: block");
    expect(tokens).toContain("--body: #17181A");
    expect(tokens).toContain("--well: #0B0C0D");
    expect(tokens).toContain("--pop: #222427");
    expect(tokens).toContain("--ink: #F1F3F5");
    expect(tokens).toContain("--ink-2: #B2B7BE");
    expect(tokens).toContain("--ink-3: #8C929A");
    expect(tokens).toContain("--mark: #FFFFFF");
    expect(tokens).toContain("--live: #FF4A3D");
    expect(tokens).toContain("--stage: #121315");
    expect(tokens).toContain("--body: #E6E8EA");
    expect(tokens).toContain("--well: #FAFBFC");
    expect(tokens).toContain("--pop: #FFFFFF");
    expect(tokens).toContain("--ink: #15171A");
    expect(tokens).toContain("--live: #D92C1F");
    expect(tokens).toContain("--r-tile: 3px");
    expect(tokens).toContain("--r-control: 6px");
    expect(tokens).toContain("--r-well: 10px");
    expect(tokens).toContain("--r-dialog: 14px");
    expect(tokens).toContain("--h-titlebar: 44px");
    expect(tokens).toContain("--h-bar: 48px");
    expect(tokens).toContain("--h-control: 28px");
    expect(tokens).toContain("--w-source: 212px");
    expect(tokens).toContain("--w-take: 296px");
    expect(tokens).toContain("--t-quick: 120ms");
    expect(tokens).toContain("--t-base: 200ms");
    expect(tokens).toContain("--t-slow: 320ms");
    expect(tokens).toContain("cubic-bezier(.16, 1, .3, 1)");
    expect(tokens).toContain("@media (prefers-color-scheme: light)");
    expect(tokens).not.toContain("linear-gradient");

    const font = fs.statSync(path.join(RENDERER_ROOT, "assets/fonts/bower-sans-latin.woff2"));
    expect(font.size).toBeGreaterThan(10_000);
    const ofl = fs.readFileSync(path.join(RENDERER_ROOT, "assets/fonts/OFL.txt"), "utf8");
    expect(ofl).toContain("SIL OPEN FONT LICENSE Version 1.1");
    expect(ofl).toContain("Host Grotesk");

    const index = fs.readFileSync(path.join(RENDERER_ROOT, "styles/fable/index.css"), "utf8");
    for (const part of ["tokens.css", "base.css", "controls.css", "shell.css", "vault.css"]) {
      expect(index).toContain(part);
    }
    const main = fs.readFileSync(path.join(RENDERER_ROOT, "main.tsx"), "utf8");
    expect(main).toContain('import "./styles/fable/index.css";');
    const extras = fs.readFileSync(path.join(RENDERER_ROOT, "styles/fable/extras.css"), "utf8");
    expect(extras).toContain("prefers-reduced-motion: reduce");
    expect(extras).toContain("scroll-behavior: auto");
    expect(extras).not.toContain("localStorage");
  });

  it("renders the real Fable shell titlebar, nav, search and collect entries without fake traffic lights", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        FableDesktopShell,
        {
          page: "vault",
          onNavigate: () => undefined,
          theme: "dark",
          onToggleTheme: () => undefined,
          account: { authenticated: false },
          onAccountClick: () => undefined,
          onOpenSettings: () => undefined,
          onOpenExtensionGuide: () => undefined,
          onImportFiles: () => undefined,
          paletteOpen: false,
          onPaletteOpenChange: () => undefined,
          palette: {
            commands: [],
            recentAssets: [],
            assets: [],
            onOpenAsset: () => undefined,
            onSearchVault: () => undefined,
            onOpenEffect: () => undefined,
            onOpenFolder: () => undefined,
            onFilterTag: () => undefined,
          },
        },
        React.createElement("div", { "data-testid": "shell-child" }),
      ),
    );
    expect(html).toContain('class="app fable');
    expect(html).toContain('aria-label="工作区"');
    for (const label of ["暗房", "特效库", "Taste DNA", "组件工坊"]) {
      expect(html).toContain(label);
    }
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("搜素材、特效、命令");
    expect(html).toContain("收集");
    expect(html).toContain("登录");
    expect(html).not.toContain("lights");
    expect(html).not.toContain("WindowLights");
    expect(html).toContain('data-testid="shell-child"');
  });

  it("renders the three-column real-data vault with source, toolbar, wall and inspector", () => {
    const items = [
      makeItem("insp_real_1", {
        title: "Real Grid Shot",
        boardSlugs: ["screens"],
        tags: ["grid", "light"],
      }),
      makeItem("insp_real_2", {
        title: "Real Motion Clip",
        mediaKind: "video",
        durationMs: 3600,
        width: 1280,
        height: 720,
        boardSlugs: ["screens"],
      }),
    ];
    const boards = [
      BoardEntitySchema.parse({
        slug: "screens",
        name: "Screens",
        parentId: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      }),
    ];
    const html = renderToStaticMarkup(
      React.createElement(FableVault, {
        items,
        trashedItems: [],
        boards,
        getThumbUrl: source.getThumbUrl,
        getBlobUrl: source.getBlobUrl,
        onToast: () => undefined,
      }),
    );
    expect(html).toContain('data-testid="fable-vault"');
    expect(html).toContain('data-left="true"');
    expect(html).toContain('data-right="true"');
    expect(html).toContain('aria-label="来源"');
    expect(html).toContain('aria-label="素材墙"');
    expect(html).toContain('aria-label="检查器"');
    expect(html).toContain('aria-label="智能文件夹"');
    expect(html).toContain("全部素材");
    expect(html).toContain("本周新增");
    expect(html).toContain("微交互动效");
    expect(html).toContain("未分类");
    expect(html).toContain("无标签");
    expect(html).toContain("Screens");
    expect(html).toContain("Real Grid Shot");
    expect(html).toContain("Real Motion Clip");
    expect(html).toContain("颜色");
    expect(html).toContain("类型");
    expect(html).toContain("尺寸");
    expect(html).toContain("时间");
    expect(html).toContain("回收站");
    expect(html).toContain("存在本机");
    // real item counts and bytes; no prototype fake media names or accounts
    expect(html).toContain("2 张素材");
    expect(html).not.toContain("Nadir");
    expect(html).not.toContain("Stillgang");
    expect(html).not.toContain("simulateCapture");
  });
});

describe("Fable vault real-data model", () => {
  it("maps real inspirations into kind/shape/motion with real dimensions, bytes and palette", () => {
    const video = makeItem("v1", {
      mediaKind: "video",
      durationMs: 4200,
      width: 1920,
      height: 1080,
    });
    const web = makeItem("w1", {
      sourcePageUrl: "https://example.com/landing",
      width: 1440,
      height: 2600,
    });
    const long = makeItem("p1", { width: 800, height: 1800 });
    const asset = toFableAsset(video, source);
    expect(asset.kind).toBe("mp4");
    expect(isMotion(asset)).toBe(true);
    expect(asset.dur).toBe(4.2);
    expect(asset.w).toBe(1920);
    expect(asset.bytes).toBe(2048);
    expect(asset.thumbUrl).toContain("bower-media://thumb/");
    expect(asset.blobUrl).toContain("bower-media://blob/");
    expect(asset.palette.length).toBe(2);
    expect(asset.palette[0]?.hex).toMatch(/^#[0-9A-F]{6}$/);
    expect(resolveFableKind(web)).toEqual({ kind: "web", mediaKind: "image" });
    expect(toFableAsset(web, source).source).toBe("example.com");
    expect(shapeOf(toFableAsset(long, source))).toBe("long");
    expect(isLong(toFableAsset(long, source))).toBe(true);
    expect(isMotion(toFableAsset(long, source))).toBe(false);
    expect(KIND).toMatchObject({ web: "网页截图", photo: "图片", gif: "GIF", mp4: "视频" });
    expect(formatBytes(2_048_000)).toBe("2.0 MB");
    expect(formatDate(Date.now())).toBe("今天");
  });

  it("filters by text, kind, shape, tags and real color wheel hits, with all sorters", () => {
    const now = Date.now();
    const hot = toFableAsset(
      makeItem("hot", {
        title: "Red Chair",
        tags: ["warm"],
        createdAt: new Date(now - 3_600_000).toISOString(),
        paletteOklch: ["oklch(0.65 0.22 25)", "oklch(0.2 0.01 250)"],
      }),
      source,
    );
    const cool = toFableAsset(
      makeItem("cool", {
        title: "Blue Pool",
        tags: ["cool"],
        width: 800,
        height: 800,
        createdAt: new Date(now - 30 * 86_400_000).toISOString(),
        paletteOklch: ["oklch(0.7 0.15 240)", "oklch(0.9 0.01 250)"],
      }),
      source,
    );
    const clip = toFableAsset(
      makeItem("clip", {
        title: "Loop",
        mediaKind: "video",
        durationMs: 2000,
        createdAt: new Date(now - 2 * 86_400_000).toISOString(),
      }),
      source,
    );
    const list = [hot, cool, clip];
    expect(
      filterAssets(list, { filters: { ...NO_FILTERS, text: "pool" }, tags: [], sort: "new" }),
    ).toEqual([cool]);
    expect(
      filterAssets(list, { filters: { ...NO_FILTERS, kind: ["mp4"] }, tags: [], sort: "new" }),
    ).toEqual([clip]);
    expect(
      filterAssets(list, { filters: { ...NO_FILTERS, shape: ["square"] }, tags: [], sort: "new" }),
    ).toEqual([cool]);
    expect(
      filterAssets(list, { filters: { ...NO_FILTERS, since: 7 }, tags: [], sort: "new", now }),
    ).toEqual([hot, clip]);
    expect(filterAssets(list, { filters: NO_FILTERS, tags: ["warm"], sort: "new" })).toEqual([hot]);
    expect(filterAssets(list, { filters: NO_FILTERS, tags: [], sort: "name" })).toEqual([
      cool,
      clip,
      hot,
    ]);
    expect(filterAssets(list, { filters: NO_FILTERS, tags: [], sort: "size" })[0]).toBe(hot);

    // Color wheel: choose the dominant swatch's own plane position and expect the item to match.
    const hit = colorMatch(
      hot.palette,
      { h: hot.signature.h, c: hot.signature.c, tol: 0.25 },
      hot.signature,
    );
    expect(hit?.hex).toBe(hot.signature.hex);
    const filtered = filterAssets(list, {
      filters: { ...NO_FILTERS, color: { h: hot.signature.h, c: hot.signature.c, tol: 0.25 } },
      tags: [],
      sort: "new",
    });
    expect(filtered.map((asset) => asset.id)).toContain("hot");
    expect(filtered.map((asset) => asset.id)).not.toContain("cool");
    expect(hueRank(hot)).toBeGreaterThanOrEqual(0);
  });

  it("builds nested folder families and scopes (smart, folder, trash) correctly", () => {
    const boards = [
      { slug: "root", parentId: null },
      { slug: "child", parentId: "root" },
      { slug: "grand", parentId: "child" },
    ];
    expect([...folderFamily(boards, "root")].sort()).toEqual(["child", "grand", "root"]);
    const a = toFableAsset(makeItem("a", { boardSlugs: ["grand"] }), source);
    const b = toFableAsset(makeItem("b", { boardSlugs: [] }), source);
    const trashedItem = makeItem("t", { boardSlugs: [] });
    trashedItem.trashedAt = "2026-12-16T00:00:00.000Z";
    const t = toFableAsset(trashedItem, source);
    expect(t.deleted).toBe(true);
    const assets = [a, b, t];
    expect(assetsInScope(assets, { type: "folder", id: "root" }, boards).map((x) => x.id)).toEqual([
      "a",
    ]);
    expect(assetsInScope(assets, { type: "smart", id: "all" }, boards).map((x) => x.id)).toEqual([
      "a",
      "b",
    ]);
    expect(
      assetsInScope(assets, { type: "smart", id: "unfiled" }, boards).map((x) => x.id),
    ).toEqual(["b"]);
    expect(assetsInScope(assets, { type: "trash", id: "trash" }, boards).map((x) => x.id)).toEqual([
      "t",
    ]);
  });

  it("lays out equal-height rows and masonry columns deterministically and navigates neighbours", () => {
    const assets = [1, 2, 3, 4, 5, 6].map((n) =>
      toFableAsset(
        makeItem(`n${n}`, {
          width: n % 2 === 0 ? 1600 : 1000,
          height: n % 2 === 0 ? 1000 : 1500,
        }),
        source,
      ),
    );
    const rows = layoutRows(assets, 880, 186);
    expect(rows.boxes).toHaveLength(6);
    expect(rows.height).toBeGreaterThan(0);
    for (const box of rows.boxes) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.w).toBeGreaterThan(0);
      expect(box.h).toBeGreaterThan(0);
    }
    const columns = layoutColumns(assets, 880, 186);
    expect(columns.boxes).toHaveLength(6);
    expect(columns.height).toBeGreaterThan(0);
    const boxes = rows.boxes;
    expect(neighbour(boxes, boxes[0]?.asset.id ?? null, "ArrowRight")).toBe(boxes[1]?.asset.id);
    expect(neighbour(boxes, boxes[1]?.asset.id ?? null, "ArrowLeft")).toBe(boxes[0]?.asset.id);
    expect(neighbour(boxes, boxes[0]?.asset.id ?? null, "ArrowDown")).toBeTypeOf("string");
  });

  it("computes 7/8 aesthetic readings from the real palette + core DNA engine and degrades honestly", () => {
    const image = toFableAsset(
      makeItem("img", {
        paletteOklch: [
          "oklch(0.62 0.2 25)",
          "oklch(0.92 0.03 80)",
          "oklch(0.25 0.02 260)",
          "oklch(0.72 0.12 150)",
        ],
      }),
      source,
    );
    const imageDims = readDims(image);
    expect(Object.keys(imageDims).sort()).toEqual(
      ["border", "color", "elev", "radius", "space", "surface", "type"].sort(),
    );
    expect(imageDims.color?.text).toBe(image.signature.hex);
    expect(imageDims.surface?.text).toContain("阶");
    expect(imageDims.type?.text).toMatch(/px/);
    expect(imageDims.type?.text).not.toContain("0.11");

    const clip = toFableAsset(
      makeItem("vid", {
        mediaKind: "video",
        durationMs: 3600,
        paletteOklch: ["oklch(0.62 0.2 25)", "oklch(0.92 0.03 80)"],
      }),
      source,
    );
    const clipDims = readDims(clip);
    expect(Object.keys(clipDims)).toHaveLength(8);
    expect(clipDims.motion?.text).toBe("3600 ms");

    const empty = toFableAsset(makeItem("empty", { paletteOklch: [] }), source);
    const emptyDims = readDims(empty);
    expect(Object.keys(emptyDims)).toHaveLength(0);
  });
});
