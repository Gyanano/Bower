import type { CatalogItem, CatalogSnapshot, CatalogStatus } from "@bower/shared";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FableCommandPalette } from "@/components/fable/FableCommandPalette";
import { FableEffectsPage } from "@/components/fable/FableEffectsPage";
import {
  filterCatalogItems,
  nextOfflineBatchCount,
  OFFLINE_GALLERY_BATCH_SIZE,
  OfflineEffectsGallery,
  resolveOfflineGalleryState,
} from "@/components/fable/OfflineEffectsGallery";
import { BoundedLruCache } from "@/lib/lru-cache";
import { OverlayStack, overlayStack } from "@/lib/overlay-stack";
import { createInitialQuotaState } from "@/lib/quota-state";

function tri(label: string) {
  return { zh: label, en: label, ja: label };
}

function makeItem(index: number, overrides: Partial<CatalogItem> = {}): CatalogItem {
  const id = `effect-${index}`;
  return {
    id,
    title: { zh: `特效 ${index}`, en: `Effect ${index}`, ja: `エフェクト ${index}` },
    category: index % 2 === 0 ? "cat-a" : "cat-b",
    origin: "effects",
    media: { cover: `https://example.invalid/${id}/cover.webp` },
    pick: index < 2,
    hasDemo: true,
    ...overrides,
  };
}

const categories = {
  all: tri("全部"),
  pick: tri("编辑精选"),
  "cat-a": tri("分类甲"),
  "cat-b": tri("分类乙"),
  "cat-c": tri("分类丙"),
  ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`extra-${i}`, tri(`扩展${i}`)])),
};

function makeStatus(
  options: { items?: CatalogItem[]; styles?: CatalogSnapshot["styles"]; snapshot?: boolean } = {},
): CatalogStatus {
  const items = options.items ?? Array.from({ length: 28 }, (_, index) => makeItem(index));
  const snapshot: CatalogSnapshot = {
    version: 1,
    catalogHash: "a".repeat(64),
    total: items.length,
    categories,
    styles: options.styles ?? [],
    items,
    fetchedAt: "2026-12-29T00:00:00.000Z",
  };
  return {
    snapshot: options.snapshot === false ? null : snapshot,
    lastCheckedAt: 1000,
    lastError: null,
    refreshing: false,
    revision: 1,
  };
}

describe("offline read-only gallery", () => {
  it("renders the three graded states with exact frozen copy and dark read-only layout", () => {
    const status = makeStatus();
    const offline = renderToStaticMarkup(
      React.createElement(OfflineEffectsGallery, {
        status,
        online: false,
        forcedState: "offline",
        onRetry: () => undefined,
        onOpenLocalVault: () => undefined,
      }),
    );
    expect(offline).toContain("离线预览 · 仅可查看已缓存的封面和视频");
    expect(offline).toContain("离线只读");
    expect(offline).toContain("分类甲");
    expect(offline).toContain("扩展9");
    // Styles registry is empty -> no empty style filter is shown.
    expect(offline).not.toContain('aria-label="风格"');
    expect(offline).not.toContain("分类：全部");

    const unavailable = renderToStaticMarkup(
      React.createElement(OfflineEffectsGallery, {
        status,
        online: true,
        forcedState: "unavailable",
        onRetry: () => undefined,
      }),
    );
    expect(unavailable).toContain("特效库暂时无法连接，正在显示上次缓存");
    expect(unavailable).toContain("重试");

    const firstRun = renderToStaticMarkup(
      React.createElement(OfflineEffectsGallery, {
        status: makeStatus({ snapshot: false }),
        online: false,
        onRetry: () => undefined,
        onOpenLocalVault: () => undefined,
      }),
    );
    expect(firstRun).toContain("首次浏览需要联网");
    expect(firstRun).toContain("重试");
    expect(firstRun).toContain("打开本地 Vault");
    expect(resolveOfflineGalleryState(makeStatus({ snapshot: false }), true)).toBe("first-run");
  });

  it("supports dynamic styles (hidden when empty, shown when non-empty) and reconnected banner", () => {
    const status = makeStatus({
      styles: [
        { id: "soft-glass", labels: { zh: "轻玻璃", en: "Soft Glass", ja: "ソフトガラス" } },
        { id: "editorial", labels: { zh: "编辑部", en: "Editorial", ja: "エディトリアル" } },
      ],
    });
    const html = renderToStaticMarkup(
      React.createElement(OfflineEffectsGallery, {
        status,
        online: true,
        forcedState: "unavailable",
        showReconnectedBanner: true,
        onRetry: () => undefined,
        onBackOnline: () => undefined,
      }),
    );
    expect(html).toContain('aria-label="风格"');
    expect(html).toContain("轻玻璃");
    expect(html).toContain("编辑部");
    expect(html).toContain("已联网");
    expect(html).toContain("回到在线预览");
    expect(html).not.toContain("autofocus");
    expect(html).toContain('role="status"');
  });

  it("filters dynamically by category + style with AND semantics and batch pagination", () => {
    const items = [
      makeItem(0, { style: "soft-glass" }),
      makeItem(1, { style: "editorial" }),
      makeItem(2, { style: "soft-glass", pick: true }),
      makeItem(3, { category: "cat-b", style: "soft-glass" }),
    ];
    expect(filterCatalogItems(items, { category: "all", style: "", query: "" })).toHaveLength(4);
    expect(
      filterCatalogItems(items, { category: "cat-a", style: "soft-glass", query: "" }).map(
        (i) => i.id,
      ),
    ).toEqual(["effect-0", "effect-2"]);
    expect(
      filterCatalogItems(items, { category: "pick", style: "soft-glass", query: "" }).map(
        (i) => i.id,
      ),
    ).toEqual(["effect-2"]);
    expect(
      filterCatalogItems(items, { category: "all", style: "editorial", query: "" }).map(
        (i) => i.id,
      ),
    ).toEqual(["effect-1"]);
    expect(
      filterCatalogItems(items, { category: "cat-b", style: "", query: "特效 3" }).map((i) => i.id),
    ).toEqual(["effect-3"]);
    expect(OFFLINE_GALLERY_BATCH_SIZE).toBe(12);
    expect(nextOfflineBatchCount(12, 28)).toBe(24);
    expect(nextOfflineBatchCount(24, 28)).toBe(28);

    const html = renderToStaticMarkup(
      React.createElement(OfflineEffectsGallery, {
        status: makeStatus({ items: Array.from({ length: 28 }, (_, i) => makeItem(i)) }),
        online: false,
        onRetry: () => undefined,
      }),
    );
    // Only the first batch is rendered; the rest is paginated via load-more.
    expect((html.match(/data-offline-slug=/g) ?? []).length).toBe(OFFLINE_GALLERY_BATCH_SIZE);
    expect(html).toContain("加载更多特效（还有 16 个）");
  });
});

describe("bounded LRU cache and overlay Esc stack", () => {
  it("evicts by entry count and total weight", () => {
    const evicted: string[] = [];
    const cache = new BoundedLruCache<string, { id: string; bytes: number }>({
      maxEntries: 3,
      maxWeight: 10,
      weigh: (value) => value.bytes,
      onEvict: (value) => evicted.push(value.id),
    });
    cache.set("a", { id: "a", bytes: 3 });
    cache.set("b", { id: "b", bytes: 3 });
    cache.set("c", { id: "c", bytes: 3 });
    expect(cache.get("a")?.id).toBe("a"); // touch a -> b is oldest
    cache.set("d", { id: "d", bytes: 3 });
    expect(cache.has("b")).toBe(false);
    expect(cache.size).toBe(3);
    expect(evicted).toEqual(["b"]);
    cache.set("huge", { id: "huge", bytes: 50 });
    expect(cache.has("huge")).toBe(false);
    expect(evicted).toContain("huge");
    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.totalWeight).toBe(0);
  });

  it("closes nested host overlays one layer per Esc and only then restores the view", () => {
    const events: string[] = [];
    const stack = new OverlayStack();
    stack.push({ id: "confirm", onEscape: () => events.push("confirm") });
    stack.push({ id: "search", onEscape: () => events.push("search") });
    stack.push({ id: "nested", onEscape: () => events.push("nested") });
    expect(stack.getCount()).toBe(3);
    expect(stack.handleEscapeForTest()).toBe(true);
    expect(events).toEqual(["nested"]);
    expect(stack.getCount()).toBe(3); // handler owns its own close state
    stack.remove("nested");
    expect(stack.getCount()).toBe(2);
    expect(stack.handleEscapeForTest()).toBe(true);
    expect(events).toEqual(["nested", "search"]);
    stack.remove("search");
    expect(stack.getCount()).toBe(1);
    stack.handleEscapeForTest();
    expect(events).toEqual(["nested", "search", "confirm"]);
    // A layer without an explicit handler pops itself.
    stack.clear();
    stack.push({ id: "bare" });
    expect(stack.handleEscapeForTest()).toBe(true);
    expect(stack.getCount()).toBe(0);
    expect(overlayStack.getCount()).toBe(0);
  });
});

describe("FableCommandPalette searches cached public catalog only", () => {
  it("matches cached effects and jumps via id without rendering local static components", () => {
    const html = renderToStaticMarkup(
      React.createElement(FableCommandPalette, {
        onClose: () => undefined,
        commands: [],
        recentAssets: [],
        assets: [],
        effects: [
          {
            id: "magnetic",
            name: "磁吸按钮",
            categoryLabel: "按钮",
            description: "缓存的公开清单条目",
          },
        ],
        onOpenAsset: () => undefined,
        onSearchVault: () => undefined,
        onOpenEffect: () => undefined,
        onOpenFolder: () => undefined,
        onFilterTag: () => undefined,
        initialQuery: "磁吸",
      }),
    );
    expect(html).toContain("磁吸按钮");
    expect(html).toContain("缓存的公开清单条目");
    expect(html).toContain("#magnetic");
    expect(html).not.toContain("fxbox");
    expect(html).not.toContain("bowerBridge");
  });

  it("renders no static effect entries when the cached catalog is empty", () => {
    const html = renderToStaticMarkup(
      React.createElement(FableCommandPalette, {
        onClose: () => undefined,
        commands: [],
        recentAssets: [],
        assets: [],
        onOpenAsset: () => undefined,
        onSearchVault: () => undefined,
        onOpenEffect: () => undefined,
        onOpenFolder: () => undefined,
        onFilterTag: () => undefined,
        initialQuery: "magnetic",
      }),
    );
    expect(html).not.toContain("磁吸按钮");
    expect(html).toContain("没有叫「magnetic」");
  });
});

describe("FableEffectsPage official host and cleanup", () => {
  it("hosts the isolated official container online and the offline read-only gallery offline", () => {
    const quota = createInitialQuotaState();
    const online = renderToStaticMarkup(
      React.createElement(FableEffectsPage, {
        quotaState: quota,
        openEffectId: null,
        onOpenEffectChange: () => undefined,
        catalogStatus: makeStatus(),
      }),
    );
    expect(online).toContain('data-testid="official-effects-host"');
    expect(online).toContain("#121315");
    expect(online).toContain("全部特效");
    expect(online).toContain("我发布的");

    const offline = renderToStaticMarkup(
      React.createElement(FableEffectsPage, {
        quotaState: quota,
        openEffectId: null,
        onOpenEffectChange: () => undefined,
        catalogStatus: makeStatus(),
        online: false,
      }),
    );
    expect(offline).toContain("离线预览 · 仅可查看已缓存的封面和视频");
    expect(offline).toContain("离线只读");
    expect(offline).not.toContain("早鸟 Pro");
    expect(offline).not.toContain("每次复制扣 1 次");
  });
});
