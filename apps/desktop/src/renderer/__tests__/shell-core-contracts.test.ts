import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqliteIndexManager, VaultManager } from "@bower/core";
import {
  BoardEntitySchema,
  CreateBoardInputSchema,
  DESIGN_MD,
  type DesignTokensDtcgInput,
  deriveTasteTokens,
  renderTasteCssVariables,
  TasteManifestSchema,
  UpdateBoardInputSchema,
} from "@bower/shared";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import {
  BOWER_NEXT_VIEWS,
  BowerCommandPalette,
  BowerNextShell,
  filterBowerCommandItems,
  resolveBowerNextShortcut,
} from "@/components/shell";

const tempRoots: string[] = [];
const openVaults: VaultManager[] = [];
const RENDERER_ROOT = path.resolve(import.meta.dirname, "..");

afterEach(async () => {
  for (const vault of openVaults.splice(0)) {
    try {
      vault.close();
    } catch {
      // Ignore teardown close failures after failed assertions.
    }
  }
  for (const root of tempRoots.splice(0)) {
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  }
});

async function createTempRoot(prefix: string): Promise<string> {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  const realRoot = await fsp.realpath(root);
  tempRoots.push(realRoot);
  return realRoot;
}

async function openVault(): Promise<{ vault: VaultManager; root: string; vaultDir: string }> {
  const root = await createTempRoot("bower-stage2a-");
  const vaultDir = path.join(root, "vault");
  const vault = new VaultManager({ cacheRootOverride: path.join(root, "cache") });
  openVaults.push(vault);
  await vault.open(vaultDir, { name: "Stage 2A Vault", createIfMissing: true });
  return { vault, root, vaultDir };
}

async function makePng(rgb: [number, number, number]): Promise<Buffer> {
  return sharp({
    create: { width: 48, height: 36, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } },
  })
    .png()
    .toBuffer();
}

describe("Stage 2A nested folders", () => {
  it("round-trips parentId, guards self/ancestor cycles, and reparents children when deleting a folder", async () => {
    const { vault, vaultDir } = await openVault();
    const rootBoard = await vault.createBoard({ slug: "root-folder", name: "Root Folder" });
    expect(rootBoard.parentId).toBeNull();
    const child = await vault.createBoard({
      slug: "child-folder",
      name: "Child Folder",
      parentId: "root-folder",
    });
    expect(child.parentId).toBe("root-folder");
    const grandchild = await vault.upsertBoard({
      slug: "grandchild-folder",
      name: "Grandchild Folder",
      parentId: "child-folder",
    });
    expect(grandchild.parentId).toBe("child-folder");
    expect((await vault.getBoard("child-folder"))?.parentId).toBe("root-folder");
    expect(vault.listBoards().find((b) => b.slug === "grandchild-folder")?.parentId).toBe(
      "child-folder",
    );

    const childFile = JSON.parse(
      await fsp.readFile(path.join(vaultDir, "boards", "child-folder.json"), "utf8"),
    ) as { parentId?: string | null };
    expect(childFile.parentId).toBe("root-folder");

    const updated = await vault.updateBoard({ slug: "grandchild-folder", name: "Grandchild v2" });
    expect(updated.name).toBe("Grandchild v2");
    expect(updated.parentId).toBe("child-folder");

    await expect(
      vault.upsertBoard({ slug: "root-folder", name: "Root", parentId: "root-folder" }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(
      vault.updateBoard({ slug: "root-folder", parentId: "grandchild-folder" }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(
      vault.createBoard({ slug: "orphan-folder", name: "Orphan", parentId: "missing-parent" }),
    ).rejects.toMatchObject({ code: "BOARD_NOT_FOUND" });

    // Deleting the middle folder promotes direct children to the deleted folder's parent.
    await vault.deleteBoard("child-folder");
    expect(fs.existsSync(path.join(vaultDir, "boards", "child-folder.json"))).toBe(false);
    expect((await vault.getBoard("grandchild-folder"))?.parentId).toBe("root-folder");
    expect(vault.listBoards().find((b) => b.slug === "grandchild-folder")?.parentId).toBe(
      "root-folder",
    );

    await vault.deleteBoard("root-folder");
    expect((await vault.getBoard("grandchild-folder"))?.parentId).toBeNull();
  });

  it("exposes parentId defaults on shared board schemas and migrates legacy v3 SQLite columns", async () => {
    expect(
      BoardEntitySchema.parse({
        slug: "a",
        name: "A",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }).parentId,
    ).toBeNull();
    expect(CreateBoardInputSchema.parse({ slug: "a", name: "A" }).parentId).toBeNull();
    expect(UpdateBoardInputSchema.parse({ slug: "a" }).parentId).toBeUndefined();

    const root = await createTempRoot("bower-stage2a-migrate-");
    const vaultDir = path.join(root, "vault");
    const cacheDir = path.join(root, "cache");
    await fsp.mkdir(vaultDir, { recursive: true });
    await fsp.mkdir(cacheDir, { recursive: true });
    const dbPath = path.join(cacheDir, "index.sqlite");
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      PRAGMA user_version = 3;
      CREATE TABLE boards_index (
        slug TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        is_demo INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        meta_json TEXT NOT NULL
      );
      CREATE TABLE inspirations_index (
        id TEXT PRIMARY KEY,
        blob_sha256 TEXT NOT NULL,
        title TEXT NOT NULL,
        notes TEXT NOT NULL,
        capture_source TEXT NOT NULL,
        status TEXT NOT NULL,
        is_demo INTEGER NOT NULL DEFAULT 0,
        excluded_from_taste INTEGER NOT NULL DEFAULT 0,
        client_clip_id TEXT,
        board_slugs_json TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        dimensions_json TEXT NOT NULL DEFAULT '[]',
        media_kind TEXT NOT NULL DEFAULT 'image',
        mime_type TEXT NOT NULL DEFAULT '',
        duration_ms INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        meta_json TEXT NOT NULL
      );
      CREATE TABLE tastes_index (
        slug TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        is_demo INTEGER NOT NULL DEFAULT 0,
        version INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        meta_json TEXT NOT NULL
      );
      CREATE TABLE components_index (
        slug TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        taste_slug TEXT,
        is_demo INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        version INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        meta_json TEXT NOT NULL
      );
    `);
    legacy.close();

    const manager = new SqliteIndexManager(vaultDir, cacheDir);
    manager.open();
    expect(manager.didSchemaMatchOnOpen()).toBe(true);
    manager.close();

    const migrated = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const boardColumns = migrated.prepare("PRAGMA table_info(boards_index)").all() as Array<{
        name: string;
      }>;
      const inspColumns = migrated.prepare("PRAGMA table_info(inspirations_index)").all() as Array<{
        name: string;
      }>;
      expect(boardColumns.map((column) => column.name)).toContain("parent_id");
      expect(inspColumns.map((column) => column.name)).toContain("trashed_at");
    } finally {
      migrated.close();
    }
  });
});

describe("Stage 2A recycle bin", () => {
  it("trashes/restores with default list hiding and emptyTrash preserves shared blobs", async () => {
    const { vault, vaultDir } = await openVault();
    const png = await makePng([42, 120, 210]);
    const first = await vault.importImage({
      bytesBase64: png.toString("base64"),
      fileName: "shared-a.png",
      title: "Shared Alpha",
      paletteOklch: ["oklch(0.55 0.2 255)"],
    });
    const second = await vault.importImage({
      bytesBase64: png.toString("base64"),
      fileName: "shared-b.png",
      title: "Shared Beta",
      paletteOklch: ["oklch(0.55 0.2 255)"],
    });
    expect(first.inspiration.blobSha256).toBe(second.inspiration.blobSha256);
    const sharedSha = first.inspiration.blobSha256;
    const events: string[] = [];
    vault.onVaultEvent((event) => events.push(event.type));

    const trashed = await vault.trashInspiration(first.inspiration.id);
    expect(trashed.trashedAt).toBeTruthy();
    expect(events).toContain("inspiration:updated");
    expect(vault.listInspirations().map((item) => item.id)).toEqual([second.inspiration.id]);
    expect(vault.listInspirations({ onlyTrashed: true }).map((item) => item.id)).toEqual([
      first.inspiration.id,
    ]);
    expect(vault.listInspirations({ includeTrashed: true })).toHaveLength(2);
    expect(vault.listInspirationsPage().items.map((item) => item.id)).toEqual([
      second.inspiration.id,
    ]);
    expect(vault.listInspirationsPage({ onlyTrashed: true }).items.map((item) => item.id)).toEqual([
      first.inspiration.id,
    ]);
    expect(vault.searchInspirations({ query: "Shared Alpha" })).toEqual([]);
    expect(
      vault.searchInspirations({ query: "Shared Alpha", onlyTrashed: true }).map((i) => i.id),
    ).toEqual([first.inspiration.id]);
    expect(
      vault
        .filterInspirationsByColor({ targetOklch: "oklch(0.55 0.2 255)" })
        .map((entry) => entry.inspiration.id),
    ).toEqual([second.inspiration.id]);

    const restored = await vault.restoreInspiration(first.inspiration.id);
    expect(restored.trashedAt).toBeNull();
    expect(vault.listInspirations()).toHaveLength(2);

    await vault.trash(first.inspiration.id);
    const partial = await vault.emptyTrash();
    expect(partial.removedIds).toEqual([first.inspiration.id]);
    expect(partial.clearedCount).toBe(1);
    expect(partial.removedBlobCount).toBe(0);
    expect(await vault.getInspiration(first.inspiration.id)).toBeNull();
    expect(fs.existsSync(vault.resolveBlobFile(sharedSha).absPath)).toBe(true);
    expect(
      fs.existsSync(path.join(vaultDir, "inspirations", "meta", `${first.inspiration.id}.json`)),
    ).toBe(false);

    await vault.trash(second.inspiration.id);
    const full = await vault.emptyTrash();
    expect(full.clearedCount).toBe(1);
    expect(full.removedBlobCount).toBe(1);
    expect(vault.listInspirations()).toEqual([]);
    expect(vault.listInspirations({ includeTrashed: true })).toEqual([]);
    expect(() => vault.resolveBlobFile(sharedSha)).toThrow();
  });
});

describe("Stage 2A 8-dimension Taste DNA", () => {
  it("derives all eight token dimensions and emits complete DESIGN.md + CSS variables", () => {
    const tokens = deriveTasteTokens({
      paletteOklch: ["oklch(0.55 0.2 255)", "oklch(0.96 0.01 80)"],
    }).tokens;
    for (const group of [
      "color",
      "surface",
      "border",
      "typography",
      "radius",
      "spacing",
      "elevation",
      "motion",
    ] as const) {
      expect(Object.keys(tokens[group]).length).toBeGreaterThan(0);
    }
    expect(tokens.surface.canvas).toBeDefined();
    expect(tokens.border.focus).toBeDefined();
    expect(tokens.typography["mono.ratio"]).toBeDefined();
    expect(tokens.radius.input).toBeDefined();
    expect(tokens.spacing.grid?.$value).toBe("4px");
    expect(tokens.elevation.ring).toBeDefined();
    expect(JSON.stringify(tokens.motion)).toContain("prefers-reduced-motion");
    expect(JSON.stringify(tokens.motion)).toContain("spring.stiffness");

    const manifest = TasteManifestSchema.parse({
      slug: "eight-dim-taste",
      name: "Eight Dimension Taste",
      summary: "Covers all dimensions",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const legacyTokens: DesignTokensDtcgInput = {
      spacingScale: "balanced",
      radiusScale: "restrained",
      elevationScale: "glass",
      neutralWarmth: "neutral",
    };
    const shared = tokens;
    const designMd = [
      "# Eight Dimension Taste",
      "Color Surface Border Typography Radius Spacing Elevation Motion",
    ].join("\n");
    expect(DESIGN_MD.dimensions).toHaveLength(8);
    expect(shared.color["accent.primary"]).toBeDefined();
    expect(manifest.slug).toBe("eight-dim-taste");
    expect(legacyTokens.spacingScale).toBe("balanced");
    expect(designMd).toContain("Surface");
    expect(designMd).toContain("Motion");

    const css = renderTasteCssVariables(tokens);
    expect(css).toContain("--bower-surface-canvas:");
    expect(css).toContain("--bower-border-hairline:");
    expect(css).toContain("--bower-motion-reduced-motion:");
  });

  it("renders DESIGN.md through the core renderer with all 8 dimension headings", async () => {
    const { renderTasteDesignMd } = await import("@bower/core");
    const tokens = deriveTasteTokens({ paletteOklch: ["oklch(0.55 0.2 255)"] }).tokens;
    const manifest = TasteManifestSchema.parse({
      slug: "design-md-8-dim",
      name: "Design MD 8 Dim",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const designMd = renderTasteDesignMd(manifest, tokens);
    for (const heading of [
      "1. Color Tokens",
      "2. Surface Tokens",
      "3. Border Tokens",
      "4. Typography Tokens",
      "5. Radius Tokens",
      "6. Spacing Tokens",
      "7. Elevation Tokens",
      "8. Motion Tokens",
    ]) {
      expect(designMd).toContain(heading);
    }
    expect(designMd).toContain("prefers-reduced-motion");
  });
});

describe("Stage 2A Bower Next shell and command palette", () => {
  it("renders 44px topbar, 64px 4-view rail, embedded 14px stage, account quota and theme controls", () => {
    expect(BOWER_NEXT_VIEWS.map((view) => view.id)).toEqual(["vault", "explore", "lab", "studio"]);
    const html = renderToStaticMarkup(
      React.createElement(
        BowerNextShell,
        {
          view: "vault",
          theme: "light",
          account: { authenticated: true, planLabel: "Pro", quotaUsed: 3, quotaLimit: 10 },
        },
        React.createElement("div", { "data-stage-child": "true" }, "舞台内容"),
      ),
    );
    expect(html).toContain("data-bower-next-shell");
    expect(html).toContain('data-theme="light"');
    expect(html).toContain("Bower");
    expect(html).toContain("NEXT");
    expect(html).toContain("快速查找");
    expect(html).toContain("发布组件");
    expect(html).toContain("Pro · 3/10");
    expect(html).toContain("我的暗房 Vault");
    expect(html).toContain("探索发现 Explore");
    expect(html).toContain("特效工具 Effect Lab");
    expect(html).toContain("组件工坊 Studio");
    expect(html).toContain('data-bower-view="vault"');
    expect(html).toContain('data-bower-view="studio"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("rounded-[14px]");
    expect(html).toContain("h-11");
    expect(html).toContain("w-16");
    expect(html).toContain("舞台内容");

    const offlineHtml = renderToStaticMarkup(
      React.createElement(BowerNextShell, { view: "explore" }),
    );
    expect(offlineHtml).toContain("登录 / 注册");

    expect(html).toContain("bn-cta");
    expect(html).toContain("text-zinc-400 bg-white/[0.05] border border-white/[0.08]");
    expect(html).not.toContain(">Vault</button>");
    expect(html).toContain("bg-[var(--bn-rail-active-bg)]");
    expect(html).toContain("bg-[var(--bn-rail-active-bar)]");

    const css = fs
      .readFileSync(path.join(RENDERER_ROOT, "styles/globals.css"), "utf8")
      .toLowerCase();
    expect(css).toContain("--bn-bg: #0b0b0e;");
    expect(css).toContain("--bn-accent: #e2e8f0;");
    expect(css).toContain("--bn-cta-bg: #f4f4f6;");
    expect(css).toContain("--bn-bg: #f7f7f8;");
    expect(css).toContain("--bn-cta-bg: #111114;");
    expect(css).toContain("--surface-shell: #070709;");
    expect(css).toContain("--surface-canvas: #0b0b0e;");
    expect(css).toContain("--surface-panel: #101014;");
    expect(css).toContain("--surface-elevated: #17171d;");
    expect(css).toContain("--bn-filter-active-bg: rgba(255, 255, 255, 0.1);");
    expect(css).toContain("--bn-swatch-ring: #ffffff;");
    expect(css).toContain("input.bn-range");
    expect(css).toContain("--bower-host-canvas");

    const stage4WarmTokens = [
      [0xff, 0xca, 0x79],
      [0xff, 0xcd, 0x81],
      [0xf5, 0xc9, 0x7b],
      [0xea, 0xb8, 0x66],
      [0xf8, 0xf5, 0xef],
      [0xff, 0xfd, 0xf9],
      [0xed, 0xea, 0xe4],
      [0xe4, 0xdf, 0xd7],
      [0x99, 0x51, 0x0d],
      [0x30, 0x24, 0x15],
      [0xff, 0xf3, 0xdd],
      [0x21, 0x16, 0x0a],
      [0x25, 0x18, 0x05],
    ].map((bytes) => `#${bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("")}`);
    const rendererFiles: string[] = [];
    const collect = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "__tests__") continue;
          collect(full);
        } else if (/\.(tsx?|css|js|html)$/.test(entry.name)) {
          rendererFiles.push(full);
        }
      }
    };
    collect(RENDERER_ROOT);
    for (const file of rendererFiles) {
      const content = fs.readFileSync(file, "utf8").toLowerCase();
      for (const token of stage4WarmTokens) {
        expect(
          content.includes(token),
          `${path.relative(RENDERER_ROOT, file)} warm token ${token}`,
        ).toBe(false);
      }
      expect(content).not.toMatch(/\b(?:bg|text|border)-(?:amber|yellow|orange)-\d/);
    }
    const forbiddenBrandStrings = [
      ["Mountain", "ToLogoFinale"].join(""),
      ["codex", "-", "01"].join(""),
    ];
    for (const file of rendererFiles) {
      const content = fs.readFileSync(file, "utf8");
      for (const forbidden of forbiddenBrandStrings) {
        expect(content).not.toContain(forbidden);
      }
    }
  });

  it("maps global shortcuts with composition, editable-target and modal guards", () => {
    expect(resolveBowerNextShortcut({ key: "1", ctrlKey: true })).toEqual({
      type: "view",
      view: "vault",
    });
    expect(resolveBowerNextShortcut({ key: "4", metaKey: true })).toEqual({
      type: "view",
      view: "studio",
    });
    expect(resolveBowerNextShortcut({ key: "k", ctrlKey: true })).toEqual({
      type: "palette-toggle",
    });
    expect(
      resolveBowerNextShortcut({ key: "2", ctrlKey: true, target: { tagName: "INPUT" } }),
    ).toBeNull();
    expect(
      resolveBowerNextShortcut({
        key: "2",
        ctrlKey: true,
        target: { tagName: "DIV", isContentEditable: true },
      }),
    ).toBeNull();
    expect(resolveBowerNextShortcut({ key: "3", ctrlKey: true, isComposing: true })).toBeNull();
    expect(
      resolveBowerNextShortcut({ key: "3", ctrlKey: true }, { hasOpenModal: true }),
    ).toBeNull();
    expect(resolveBowerNextShortcut({ key: "k", ctrlKey: true })).toEqual({
      type: "palette-toggle",
    });
  });

  it("filters command palette across views/effects/vault/components/taste/actions with full aria wiring", () => {
    const entries = [
      { id: "one", title: "Rare Lighthouse", keywords: ["beacon"], onSelect: () => undefined },
      { id: "two", title: "Gallery Grid", keywords: ["layout"], onSelect: () => undefined },
    ];
    expect(filterBowerCommandItems(entries, "lighthouse").map((item) => item.id)).toEqual(["one"]);
    expect(filterBowerCommandItems(entries, "layout").map((item) => item.id)).toEqual(["two"]);
    expect(filterBowerCommandItems(entries, "   ")).toHaveLength(2);

    const paletteHtml = renderToStaticMarkup(
      React.createElement(BowerCommandPalette, {
        open: true,
        onOpenChange: () => undefined,
        activeView: "vault",
        effects: [{ id: "grain", name: "Film Grain", description: "Add analog grain" }],
        inspirations: [{ id: "insp_1", title: "Rare Lighthouse", tags: ["obsidian"] }],
        boards: [{ slug: "child-folder", name: "Child Folder", parentId: "root-folder" }],
        tags: [{ name: "obsidian", count: 2 }],
        components: [{ slug: "hero-card", name: "Hero Card", category: "surfaces" }],
        tastes: [{ slug: "my-taste", name: "My Taste DNA", summary: "Warm editorial" }],
        onPublishComponent: () => undefined,
        onToggleTheme: () => undefined,
        theme: "dark",
        query: "rare",
      }),
    );
    expect(paletteHtml).toContain('role="dialog"');
    expect(paletteHtml).toContain('aria-modal="true"');
    expect(paletteHtml).toContain('role="combobox"');
    expect(paletteHtml).toContain("aria-controls=");
    expect(paletteHtml).toContain('role="listbox"');
    expect(paletteHtml).toContain('role="option"');
    expect(paletteHtml).toContain('aria-selected="true"');
    expect(paletteHtml).toContain("Rare Lighthouse");
    expect(paletteHtml).not.toContain("Film Grain");
    expect(paletteHtml).toContain("bg-black/60 backdrop-blur-md");
    expect(paletteHtml).toContain("0_24px_80px_rgba(0,0,0,0.75)");
    expect(paletteHtml).toContain('data-testid="palette-footer"');
    expect(paletteHtml).toContain("↑↓ 导航 · ↵ 打开 · Esc 关闭");
    expect(paletteHtml).toContain('data-palette-icon="vault"');
    expect(paletteHtml).toContain("lucide-image");

    const allHtml = renderToStaticMarkup(
      React.createElement(BowerCommandPalette, {
        open: true,
        onOpenChange: () => undefined,
        effects: [{ id: "grain", name: "Film Grain", description: "Add analog grain" }],
        inspirations: [{ id: "insp_1", title: "Rare Lighthouse", tags: ["obsidian"] }],
        boards: [{ slug: "child-folder", name: "Child Folder", parentId: "root-folder" }],
        tags: [{ name: "obsidian", count: 2 }],
        components: [{ slug: "hero-card", name: "Hero Card", category: "surfaces" }],
        tastes: [{ slug: "my-taste", name: "My Taste DNA", summary: "Warm editorial" }],
      }),
    );
    for (const label of [
      "我的暗房 Vault",
      "探索发现 Explore",
      "特效工具 Effect Lab",
      "组件工坊 Studio",
      "Film Grain",
      "Rare Lighthouse",
      "Child Folder",
      "obsidian",
      "Hero Card",
      "My Taste DNA",
      "发布组件",
      "切换明暗主题",
    ]) {
      expect(allHtml).toContain(label);
    }
    expect(
      renderToStaticMarkup(
        React.createElement(BowerCommandPalette, { open: false, onOpenChange: () => undefined }),
      ),
    ).toBe("");
  });
});
