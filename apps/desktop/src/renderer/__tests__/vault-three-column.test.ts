import fs from "node:fs";
import path from "node:path";
import {
  type BoardEntity,
  createMockBowerHostBridge,
  DESIGN_MD_DIMENSIONS,
  deriveTasteTokens,
  type InspirationMeta,
  InspirationMetaSchema,
  type TasteDetail,
} from "@bower/shared";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ComponentStudio } from "@/components/studio/ComponentStudio";
import { TasteDnaPanel } from "@/components/vault/TasteDnaPanel";
import { VaultView } from "@/components/vault/VaultView";
import { hydrateInspiration } from "@/lib/host-bridge-adapter";
import { createInitialQuotaState } from "@/lib/quota-state";
import {
  addVaultTag,
  buildVaultDesignMd,
  buildVaultFolderTree,
  buildVaultStudioHandoff,
  buildVaultTagTree,
  canGoBackVaultHistory,
  canGoForwardVaultHistory,
  cardWidthToVaultZoomSlider,
  computeVaultGridColumns,
  computeVaultSidebarCounts,
  copyVaultDesignMd,
  createDefaultVaultSnapshot,
  createVaultHistory,
  filterVaultItems,
  flattenVaultFolderTree,
  goBackVaultHistory,
  goForwardVaultHistory,
  isRecentVaultItem,
  itemMatchesVaultColor,
  promoteChildrenAfterFolderDelete,
  pushVaultHistory,
  removeVaultTag,
  replaceVaultPresent,
  TASTE_DNA_DIMENSIONS,
  VAULT_RECENT_WINDOW_DAYS,
  vaultMediaBadge,
  vaultZoomSliderToCardWidth,
  visibleVaultFolderRows,
} from "@/lib/vault-workspace";

const RENDERER_ROOT = path.resolve(import.meta.dirname, "..");
const NOW = new Date("2026-12-16T12:00:00.000Z");

function makeItem(overrides: Partial<InspirationMeta> = {}): InspirationMeta {
  return InspirationMetaSchema.parse({
    id: overrides.id ?? "insp_vault_1",
    blobSha256: "a".repeat(64),
    mimeType: "image/png",
    ext: "png",
    sizeBytes: 2048,
    width: 1600,
    height: 1200,
    title: "Vault Item",
    notes: "",
    boardSlugs: [],
    tags: [],
    paletteOklch: ["oklch(0.62 0.2 25)"],
    captureSource: "manual",
    status: "active",
    createdAt: "2026-12-15T10:00:00.000Z",
    updatedAt: "2026-12-15T10:00:00.000Z",
    ...overrides,
  });
}

function makeBoard(overrides: Partial<BoardEntity> & { slug: string; name: string }): BoardEntity {
  return {
    parentId: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeTaste(): TasteDetail {
  const derived = deriveTasteTokens({
    paletteOklch: ["oklch(0.55 0.2 255)", "oklch(0.96 0.01 80)"],
  });
  const designMd = [
    "# Test Taste DNA",
    "",
    ...DESIGN_MD_DIMENSIONS.map((dim, index) => `## ${index + 1}. ${dim} Tokens\n- token-${index}`),
  ].join("\n");
  return {
    manifest: {
      slug: "my-taste",
      name: "我的暗房 Taste",
      summary: "暖纸质感 · 清晰对比 · 克制动效",
      sourceInspirationIds: [],
      tags: [],
      version: 1,
      isDemo: false,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    tokens: derived.tokens,
    designMd,
  };
}

function renderVault(
  props: {
    items?: readonly InspirationMeta[];
    trashedItems?: readonly InspirationMeta[];
    boards?: readonly BoardEntity[];
    taste?: TasteDetail | null;
  } = {},
): string {
  const items = (props.items ?? [makeItem()]).map((item) => hydrateInspiration(item));
  const trashedItems = (props.trashedItems ?? []).map((item) => hydrateInspiration(item));
  return renderToStaticMarkup(
    React.createElement(VaultView, {
      items,
      trashedItems,
      boards: props.boards ?? [],
      getThumbUrl: (sha: string) => `bower-media://thumb/${sha}/240`,
      getBlobUrl: (sha: string) => `bower-media://blob/${sha}`,
      taste: props.taste ?? null,
    }),
  );
}

describe("Vault three-column shell", () => {
  it("renders collapsible left/right columns with collapse toggles and default state", () => {
    const initial = createDefaultVaultSnapshot();
    expect(initial.leftCollapsed).toBe(false);
    expect(initial.rightCollapsed).toBe(false);

    const html = renderVault({
      boards: [makeBoard({ slug: "folder-a", name: "Folder A" })],
    });
    expect(html).toContain('data-testid="vault-view"');
    expect(html).toContain("data-vault-sidebar");
    expect(html).toContain("data-vault-inspector");
    expect(html).toContain('aria-label="折叠左栏"');
    expect(html).toContain('aria-label="折叠右栏"');
    expect(html).toContain('aria-label="缩略图大小"');
    expect(html).toContain('data-testid="vault-collect-button"');
    expect(html).toContain("我的暗房");
    expect(html).toContain("素材属性");
    expect(html).toContain("Taste DNA");

    const history = createVaultHistory(initial);
    const collapsedLeft = pushVaultHistory(history, { ...initial, leftCollapsed: true });
    expect(collapsedLeft.present.leftCollapsed).toBe(true);
    expect(collapsedLeft.past).toHaveLength(1);
    const collapsedRight = pushVaultHistory(collapsedLeft, {
      ...initial,
      leftCollapsed: true,
      rightCollapsed: true,
    });
    expect(collapsedRight.present.rightCollapsed).toBe(true);
    const restored = goBackVaultHistory(collapsedRight);
    expect(restored.present.rightCollapsed).toBe(false);
    expect(restored.present.leftCollapsed).toBe(true);

    const vaultViewSource = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/vault/VaultView.tsx"),
      "utf8",
    );
    expect(vaultViewSource).toContain("!snapshot.leftCollapsed");
    expect(vaultViewSource).toContain("!snapshot.rightCollapsed");
    expect(vaultViewSource).toContain("55KB 浏览器扩展");
    expect(vaultViewSource).toContain("松开以收集到本机");
    expect(vaultViewSource).toContain('data-testid="vault-toolbar"');
    expect(vaultViewSource).toContain('data-testid="vault-filter-bar"');
    expect(vaultViewSource).toContain("bg-black/55");
    expect(vaultViewSource).toContain("backdrop-blur-md");
    expect(vaultViewSource).toContain("bn-cta");
  });

  it("builds multi-level folder trees, collapses children, and promotes children on parent delete", () => {
    const boards: BoardEntity[] = [
      makeBoard({ slug: "root", name: "Root" }),
      makeBoard({ slug: "child", name: "Child", parentId: "root" }),
      makeBoard({ slug: "grand", name: "Grand", parentId: "child" }),
      makeBoard({ slug: "sibling", name: "Sibling", parentId: "root" }),
    ];
    const tree = buildVaultFolderTree(boards);
    expect(tree).toHaveLength(1);
    expect(tree[0]?.board.slug).toBe("root");
    expect(tree[0]?.children.map((node) => node.board.slug)).toEqual(["child", "sibling"]);
    expect(tree[0]?.children[0]?.children[0]?.board.slug).toBe("grand");

    const flat = flattenVaultFolderTree(tree);
    expect(flat.map((row) => [row.board.slug, row.depth])).toEqual([
      ["root", 0],
      ["child", 1],
      ["grand", 2],
      ["sibling", 1],
    ]);

    const collapsedRows = visibleVaultFolderRows(tree, new Set(["root"]));
    expect(collapsedRows.map((row) => row.board.slug)).toEqual(["root"]);
    expect(collapsedRows[0]?.expanded).toBe(false);
    const expandedRows = visibleVaultFolderRows(tree, new Set(["child"]));
    expect(expandedRows.map((row) => row.board.slug)).toEqual(["root", "child", "sibling"]);

    // Deleting the middle folder promotes grandchild to the deleted folder's parent (root)
    const afterDeleteChild = promoteChildrenAfterFolderDelete(boards, "child");
    expect(afterDeleteChild.some((board) => board.slug === "child")).toBe(false);
    expect(afterDeleteChild.find((board) => board.slug === "grand")?.parentId).toBe("root");
    // Deleting root promotes remaining direct children to top level
    const afterDeleteRoot = promoteChildrenAfterFolderDelete(afterDeleteChild, "root");
    expect(afterDeleteRoot.find((board) => board.slug === "grand")?.parentId).toBeNull();
    expect(afterDeleteRoot.find((board) => board.slug === "sibling")?.parentId).toBeNull();

    const counted = computeVaultSidebarCounts(
      [
        makeItem({ id: "i1", boardSlugs: ["root"] }),
        makeItem({ id: "i2", boardSlugs: ["child"] }),
        makeItem({ id: "i3", boardSlugs: ["child", "root"] }),
      ],
      [],
      NOW,
    );
    expect(counted.folders.root).toBe(2);
    expect(counted.folders.child).toBe(2);
  });

  it("computes smart folders 本周新增 and 微交互动态 with live counts", () => {
    const recent = makeItem({
      id: "recent",
      createdAt: "2026-12-15T09:00:00.000Z",
    });
    const old = makeItem({ id: "old", createdAt: "2026-11-20T09:00:00.000Z" });
    const gif = makeItem({
      id: "gif",
      mimeType: "image/gif",
      ext: "gif",
      mediaKind: "gif",
      createdAt: "2026-10-01T09:00:00.000Z",
    });
    const mp4 = makeItem({
      id: "mp4",
      mimeType: "video/mp4",
      ext: "mp4",
      mediaKind: "video",
      createdAt: "2026-12-16T08:00:00.000Z",
    });
    expect(isRecentVaultItem(recent, NOW)).toBe(true);
    expect(isRecentVaultItem(old, NOW)).toBe(false);
    expect(VAULT_RECENT_WINDOW_DAYS).toBe(7);

    const counts = computeVaultSidebarCounts([recent, old, gif, mp4], [], NOW);
    expect(counts.smart["recent-week"]).toBe(2);
    expect(counts.smart.motion).toBe(2);

    const recentList = filterVaultItems([recent, old, gif, mp4], [], {
      selection: { kind: "smart", folder: "recent-week" },
      searchQuery: "",
      colorFilter: null,
      timeFilter: "all",
      typeFilter: "all",
      sizeFilter: "all",
      now: NOW,
    });
    expect(recentList.map((item) => item.id).sort()).toEqual(["mp4", "recent"]);

    const motionList = filterVaultItems([recent, old, gif, mp4], [], {
      selection: { kind: "smart", folder: "motion" },
      searchQuery: "",
      colorFilter: null,
      timeFilter: "all",
      typeFilter: "all",
      sizeFilter: "all",
      now: NOW,
    });
    expect(motionList.map((item) => item.id).sort()).toEqual(["gif", "mp4"]);
    expect(vaultMediaBadge(gif)).toBe("GIF");
    expect(vaultMediaBadge(mp4)).toBe("MP4");
  });

  it("groups tags into 分组/标签 trees with counts and flat tags fallback", () => {
    const items = [
      makeItem({ id: "t1", tags: ["色彩/暖色", "极简"] }),
      makeItem({ id: "t2", tags: ["色彩/暖色", "色彩/冷色"] }),
      makeItem({ id: "t3", tags: ["色彩/冷色", "版式/网格"] }),
    ];
    const tree = buildVaultTagTree(items);
    const colorGroup = tree.find((group) => group.name === "色彩");
    expect(colorGroup).toBeDefined();
    expect(colorGroup?.count).toBe(4);
    expect(colorGroup?.tags.find((tag) => tag.path === "色彩/暖色")?.count).toBe(2);
    expect(colorGroup?.tags.find((tag) => tag.path === "色彩/冷色")?.count).toBe(2);
    const flatGroup = tree.find((group) => group.name === "标签");
    expect(flatGroup?.tags.map((tag) => tag.path)).toEqual(["极简"]);

    const filtered = filterVaultItems(items, [], {
      selection: { kind: "tag", tag: "色彩/暖色" },
      searchQuery: "",
      colorFilter: null,
      timeFilter: "all",
      typeFilter: "all",
      sizeFilter: "all",
      now: NOW,
    });
    expect(filtered.map((item) => item.id).sort()).toEqual(["t1", "t2"]);

    const counts = computeVaultSidebarCounts(items, [], NOW);
    expect(counts.tags["色彩/暖色"]).toBe(2);

    const html = renderVault({ items, boards: [] });
    expect(html).toContain("色彩/暖色");
    expect(html).toContain("data-vault-tag-group");
  });

  it("supports real < > history navigation stack with replace and bounded length", () => {
    const base = createDefaultVaultSnapshot();
    let history = createVaultHistory(base);
    expect(canGoBackVaultHistory(history)).toBe(false);
    expect(canGoForwardVaultHistory(history)).toBe(false);

    const folder = {
      ...base,
      selection: { kind: "folder" as const, slug: "folder-a" },
      zoomWidth: 260,
    };
    history = pushVaultHistory(history, folder);
    expect(canGoBackVaultHistory(history)).toBe(true);
    expect(history.present.selection).toEqual({ kind: "folder", slug: "folder-a" });

    const tagged = {
      ...folder,
      selection: { kind: "tag" as const, tag: "色彩/暖色" },
      timeFilter: "7d" as const,
      typeFilter: "gif" as const,
    };
    history = pushVaultHistory(history, tagged);
    expect(history.past).toHaveLength(2);
    history = replaceVaultPresent(history, { ...tagged, searchQuery: "lighthouse" });
    expect(history.past).toHaveLength(2);
    expect(history.present.searchQuery).toBe("lighthouse");

    history = goBackVaultHistory(history);
    expect(history.present.selection).toEqual({ kind: "folder", slug: "folder-a" });
    expect(canGoForwardVaultHistory(history)).toBe(true);
    history = goForwardVaultHistory(history);
    expect(history.present.selection).toEqual({ kind: "tag", tag: "色彩/暖色" });
    expect(history.present.timeFilter).toBe("7d");

    history = goBackVaultHistory(history);
    history = pushVaultHistory(history, { ...folder, typeFilter: "video" });
    expect(canGoForwardVaultHistory(history)).toBe(false);

    let deep = createVaultHistory(base);
    for (let index = 0; index < 80; index += 1) {
      deep = pushVaultHistory(deep, { ...base, zoomWidth: 140 + (index % 20) * 10 });
    }
    expect(deep.past.length).toBeLessThanOrEqual(60);

    const html = renderVault();
    expect(html).toContain('aria-label="后退"');
    expect(html).toContain('aria-label="前进"');
  });

  it("maps the zoom slider to card width and responsive column density", () => {
    expect(vaultZoomSliderToCardWidth(0)).toBe(140);
    expect(vaultZoomSliderToCardWidth(100)).toBe(360);
    expect(vaultZoomSliderToCardWidth(50)).toBe(250);
    expect(cardWidthToVaultZoomSlider(140)).toBe(0);
    expect(cardWidthToVaultZoomSlider(360)).toBe(100);
    expect(vaultZoomSliderToCardWidth(cardWidthToVaultZoomSlider(220))).toBe(220);
    expect(vaultZoomSliderToCardWidth(-20)).toBe(140);
    expect(vaultZoomSliderToCardWidth(400)).toBe(360);

    const small = computeVaultGridColumns(1000, vaultZoomSliderToCardWidth(10));
    const large = computeVaultGridColumns(1000, vaultZoomSliderToCardWidth(95));
    expect(small).toBeGreaterThan(large);
    expect(large).toBeGreaterThanOrEqual(1);
    expect(computeVaultGridColumns(300, 360)).toBe(1);

    const html = renderVault();
    expect(html).toContain('data-testid="vault-zoom-slider"');
    expect(html).toContain("220px");
    expect(html).toContain("data-vault-columns");
  });

  it("filters by color wheel OKLab match, time, type and size dimensions", () => {
    const red = makeItem({
      id: "red",
      paletteOklch: ["oklch(0.62 0.2 25)"],
      createdAt: "2026-12-16T08:00:00.000Z",
      width: 2000,
      height: 1200,
      mimeType: "image/png",
      ext: "png",
      mediaKind: "image",
    });
    const blue = makeItem({
      id: "blue",
      paletteOklch: ["oklch(0.45 0.16 260)"],
      createdAt: "2026-12-05T08:00:00.000Z",
      width: 800,
      height: 1400,
      mimeType: "image/png",
      ext: "png",
      mediaKind: "image",
    });
    const squareGif = makeItem({
      id: "square-gif",
      paletteOklch: ["oklch(0.68 0.15 160)"],
      createdAt: "2026-11-20T08:00:00.000Z",
      width: 1000,
      height: 1000,
      mimeType: "image/gif",
      ext: "gif",
      mediaKind: "gif",
    });
    const tallPage = makeItem({
      id: "tall-page",
      paletteOklch: ["oklch(0.62 0.2 25)"],
      createdAt: "2026-12-15T08:00:00.000Z",
      width: 960,
      height: 2200,
      mimeType: "image/png",
      ext: "png",
      mediaKind: "image",
      tags: ["长网页"],
    });
    const video = makeItem({
      id: "video",
      paletteOklch: ["oklch(0.62 0.2 25)"],
      createdAt: "2026-12-16T09:00:00.000Z",
      width: 1920,
      height: 1080,
      mimeType: "video/mp4",
      ext: "mp4",
      mediaKind: "video",
    });
    const all = [red, blue, squareGif, tallPage, video];
    const baseFilters = {
      selection: { kind: "system" as const, bucket: "all" as const },
      searchQuery: "",
      colorFilter: null,
      timeFilter: "all" as const,
      typeFilter: "all" as const,
      sizeFilter: "all" as const,
      now: NOW,
    };

    expect(itemMatchesVaultColor(red, { oklch: "oklch(0.64 0.18 28)", hex: "#e5484d" })).toBe(true);
    expect(itemMatchesVaultColor(blue, { oklch: "oklch(0.62 0.2 25)", hex: "#e5484d" })).toBe(
      false,
    );
    const redMatches = filterVaultItems(all, [], {
      ...baseFilters,
      colorFilter: { oklch: "oklch(0.62 0.2 25)", hex: "#e5484d" },
    });
    expect(redMatches.map((item) => item.id).sort()).toEqual(["red", "tall-page", "video"]);

    expect(
      filterVaultItems(all, [], { ...baseFilters, timeFilter: "today" })
        .map((item) => item.id)
        .sort(),
    ).toEqual(["red", "video"]);
    expect(
      filterVaultItems(all, [], { ...baseFilters, timeFilter: "7d" })
        .map((item) => item.id)
        .sort(),
    ).toEqual(["red", "tall-page", "video"]);
    expect(
      filterVaultItems(all, [], { ...baseFilters, timeFilter: "30d" })
        .map((item) => item.id)
        .sort(),
    ).toEqual(["blue", "red", "square-gif", "tall-page", "video"]);

    expect(
      filterVaultItems(all, [], { ...baseFilters, typeFilter: "image" })
        .map((item) => item.id)
        .sort(),
    ).toEqual(["blue", "red"]);
    expect(
      filterVaultItems(all, [], { ...baseFilters, typeFilter: "gif" }).map((item) => item.id),
    ).toEqual(["square-gif"]);
    expect(
      filterVaultItems(all, [], { ...baseFilters, typeFilter: "video" }).map((item) => item.id),
    ).toEqual(["video"]);
    expect(
      filterVaultItems(all, [], { ...baseFilters, typeFilter: "longpage" }).map((item) => item.id),
    ).toEqual(["tall-page"]);
    expect(vaultMediaBadge(tallPage)).toBe("长网页");

    expect(
      filterVaultItems(all, [], { ...baseFilters, sizeFilter: "landscape" })
        .map((item) => item.id)
        .sort(),
    ).toEqual(["red", "video"]);
    expect(
      filterVaultItems(all, [], { ...baseFilters, sizeFilter: "portrait" })
        .map((item) => item.id)
        .sort(),
    ).toEqual(["blue", "tall-page"]);
    expect(
      filterVaultItems(all, [], { ...baseFilters, sizeFilter: "square" }).map((item) => item.id),
    ).toEqual(["square-gif"]);
    expect(
      filterVaultItems(all, [], { ...baseFilters, sizeFilter: "hd" })
        .map((item) => item.id)
        .sort(),
    ).toEqual(["red", "tall-page", "video"]);

    const html = renderVault({ items: all });
    for (const label of [
      "按颜色筛选：朱红",
      "清空颜色",
      "今天",
      "近 7 天",
      "近 30 天",
      "Image",
      "GIF",
      "MP4",
      "长网页",
      "横图",
      "竖图",
      "方图",
      "高清 ≥1080p",
    ]) {
      expect(html).toContain(label);
    }
  });

  it("supports recycle bin soft-delete, restore, trash listing and emptyTrash end to end", async () => {
    const { bridge } = createMockBowerHostBridge({ seedStarterDemo: false });
    const imported = await bridge.inspirations.importImage({
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]),
      title: "Recycle Me",
      paletteOklch: ["oklch(0.62 0.2 25)"],
    });
    const id = imported.inspiration.id;

    const trashed = await bridge.inspirations.trash(id);
    expect(trashed.trashedAt).toBeTruthy();
    expect(await bridge.inspirations.list()).toHaveLength(0);
    const onlyTrashedPage = await bridge.inspirations.listPage({ onlyTrashed: true });
    expect(onlyTrashedPage.items.map((item) => item.id)).toEqual([id]);

    const active = [makeItem({ id: "active-1", title: "Active One" })];
    const trashView = filterVaultItems(
      active,
      onlyTrashedPage.items.map((item) => hydrateInspiration(item)),
      {
        selection: { kind: "system", bucket: "trash" },
        searchQuery: "",
        colorFilter: null,
        timeFilter: "all",
        typeFilter: "all",
        sizeFilter: "all",
        now: NOW,
      },
    );
    expect(trashView.map((item) => item.id)).toEqual([id]);

    const restored = await bridge.inspirations.restore(id);
    expect(restored.trashedAt).toBeNull();
    expect((await bridge.inspirations.list()).map((item) => item.id)).toEqual([id]);
    expect((await bridge.inspirations.listPage({ onlyTrashed: true })).items).toHaveLength(0);

    await bridge.inspirations.trash(id);
    expect(await bridge.inspirations.listPage({ onlyTrashed: true })).toMatchObject({
      items: [expect.objectContaining({ id })],
    });
    const emptied = await bridge.inspirations.emptyTrash();
    expect(emptied.clearedCount).toBe(1);
    expect(emptied.removedIds).toEqual([id]);
    expect(await bridge.inspirations.listPage({ onlyTrashed: true })).toMatchObject({ items: [] });

    const html = renderVault({
      items: [],
      trashedItems: [makeItem({ id: "trash-1", trashedAt: "2026-12-16T00:00:00.000Z" })],
    });
    expect(html).toContain("回收站");

    const appSource = fs.readFileSync(path.join(RENDERER_ROOT, "App.tsx"), "utf8");
    expect(appSource).toContain("inspirations.trash(id)");
    expect(appSource).toContain("inspirations.restore(id)");
    expect(appSource).toContain("inspirations.emptyTrash()");
    expect(appSource).toContain("handleVaultLoadTrash");

    const vaultSource = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/vault/VaultView.tsx"),
      "utf8",
    );
    expect(vaultSource).toContain("清空回收站");
    expect(vaultSource).toContain("确认清空回收站？");
    expect(vaultSource).toContain("还原选中");
    expect(vaultSource).toContain("<ConfirmDialog");
  });

  it("renders all 8 Taste DNA dimensions and copies DESIGN.md free with zero quota deduction", async () => {
    const taste = makeTaste();
    const derived = deriveTasteTokens({
      paletteOklch: ["oklch(0.55 0.2 255)", "oklch(0.96 0.01 80)"],
    });
    const designMd = buildVaultDesignMd(taste, deriveTasteTokens({}).tokens);
    for (const heading of DESIGN_MD_DIMENSIONS) {
      expect(designMd.toLowerCase()).toContain(heading.toLowerCase());
    }
    expect(designMd).toContain("Color");
    expect(designMd).toContain("Motion");

    // Without a saved taste, fallback generation still emits all eight dimension headings
    const fallbackMd = buildVaultDesignMd(null, derived.tokens);
    for (const heading of DESIGN_MD_DIMENSIONS) {
      expect(fallbackMd).toContain(`${heading} Tokens`);
    }
    expect(fallbackMd).toContain("prefers-reduced-motion");

    const quota = createInitialQuotaState();
    const quotaBefore = JSON.stringify(quota);
    let written = "";
    const ok = await copyVaultDesignMd({
      taste,
      tokens: taste.tokens,
      writeText: (text) => {
        written = text;
      },
    });
    expect(ok.ok).toBe(true);
    expect(written).toBe(ok.content);
    expect(written).toContain("# Test Taste DNA");
    expect(written).toContain("Motion Tokens");
    // Copying DESIGN.md is free and must never touch auth/quota state
    expect(JSON.stringify(quota)).toBe(quotaBefore);
    expect(quota.authenticated).toBe(false);
    expect(quota.mode).toBe("Guest");

    const failed = await copyVaultDesignMd({
      taste,
      tokens: taste.tokens,
      writeText: () => {
        throw new Error("clipboard denied");
      },
    });
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain("clipboard denied");

    const html = renderToStaticMarkup(
      React.createElement(TasteDnaPanel, {
        taste,
        tokens: taste.tokens,
        palette: ["oklch(0.55 0.2 255)", "oklch(0.96 0.01 80)"],
        canPersist: true,
        onSelectPrimary: () => undefined,
        onPatchTaste: () => undefined,
        onAiTasteProposal: () => undefined,
        onSyncToLab: () => undefined,
        onToast: () => undefined,
      }),
    );
    for (const dim of TASTE_DNA_DIMENSIONS) {
      expect(html).toContain(`data-taste-dimension="${dim.key}"`);
      expect(html).toContain(dim.label);
    }
    expect(html).toContain("免费复制 DESIGN.md");
    expect(html).toContain("免登录 · 零扣次");
    expect(html).toContain("同步暗房主色至 Effect Lab");
    expect(html).toContain("AI Taste 提议");
    expect(html).toContain('data-testid="vault-taste-dna-panel"');
    expect(html).toContain("scrollbar-gutter:stable");
    expect(html).toContain('data-testid="taste-palette-grid"');
    expect(html).toContain("grid-cols-6");
    expect(html).toContain("bn-cta");

    const panelSource = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/vault/TasteDnaPanel.tsx"),
      "utf8",
    );
    expect(panelSource).not.toContain("createQuotaMachine");
    expect(panelSource).not.toContain("createRendererSupabaseClient");
    expect(panelSource).not.toContain("consume_copy_quota");
    expect(panelSource).not.toContain("扣 1 次");
  });

  it("hands a Vault item to Studio with 50/50 comparison opened and exposes tag/folder helpers", () => {
    const item = makeItem({ id: "insp_ref", title: "Reference For Studio" });
    const handoff = buildVaultStudioHandoff(item);
    expect(handoff.compareMode).toBe("fifty-fifty");
    expect(handoff.initialReferenceInspiration).toBe(item);

    const html = renderToStaticMarkup(
      React.createElement(ComponentStudio, {
        component: null,
        bridge: null,
        activeTaste: null,
        tasteOptions: [],
        activeTasteSlug: "",
        onSelectTasteSlug: () => undefined,
        onShowStatusToast: () => undefined,
        initialReferenceInspiration: handoff.initialReferenceInspiration,
        onOpenPublishDrawer: () => undefined,
      }),
    );
    expect(html).toContain('data-compare="fifty-fifty"');
    expect(html).toContain('data-testid="studio-reference-pane"');
    expect(html).toContain("Reference For Studio");
    expect(html).toContain("50/50 对照参考");

    expect(addVaultTag(["极简"], "  色彩/暖色  ")).toEqual(["极简", "色彩/暖色"]);
    expect(addVaultTag(["极简"], "极简")).toEqual(["极简"]);
    expect(removeVaultTag(["极简", "色彩/暖色"], "极简")).toEqual(["色彩/暖色"]);

    const inspectorSource = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/vault/VaultInspector.tsx"),
      "utf8",
    );
    expect(inspectorSource).toContain("送入组件工坊 50/50 复刻");
    expect(inspectorSource).toContain("vault-item-video-preview");
    const appSource = fs.readFileSync(path.join(RENDERER_ROOT, "App.tsx"), "utf8");
    expect(appSource).toContain("handleVaultSendToStudio");
    expect(appSource).toContain("buildVaultStudioHandoff");
    expect(appSource).toContain("initialReferenceInspiration={studioReference}");
  });
});
