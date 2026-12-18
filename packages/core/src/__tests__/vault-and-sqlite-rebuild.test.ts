import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  BoardEntitySchema,
  BowerError,
  ComponentMetaSchema,
  DESIGN_MD_DERIVED_END,
  DESIGN_MD_DERIVED_START,
  type DesignTokensDtcgInput,
  DesignTokensDtcgSchema,
  type ImportImageResult,
  InspirationMetaSchema,
  TasteManifestSchema,
  type VaultManifest,
} from "@bower/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  EncryptedFileSecretStore,
  InMemorySecretStore,
  resolveCanonicalPath,
  SqliteIndexManager,
  VaultManager,
} from "../index.js";
import {
  cleanupTestEnvironment,
  collectFilesRecursive,
  createSamplePng,
  createTempWorkspace,
  createTestCipher,
  listBlobRelativePaths,
  listRelativeFiles,
  openTestVault,
  readJson,
  TEST_API_KEY,
  type TestWorkspace,
} from "./test-fixtures.js";

function makeTokens(overrides: Partial<DesignTokensDtcgInput> = {}): DesignTokensDtcgInput {
  return {
    spacingScale: "balanced",
    radiusScale: "restrained",
    elevationScale: "glass",
    neutralWarmth: "neutral",
    ...overrides,
  };
}

function boardPath(vaultDir: string, slug: string): string {
  return path.join(vaultDir, "boards", `${slug}.json`);
}

function inspirationMetaPath(vaultDir: string, id: string): string {
  return path.join(vaultDir, "inspirations", "meta", `${id}.json`);
}

function requireCacheDir(vault: VaultManager): string {
  const cacheDir = vault.getStatus().cacheDir;
  if (!cacheDir) {
    throw new Error("Expected an OS cache directory after opening the Vault");
  }
  return cacheDir;
}

async function importPng(
  vault: VaultManager,
  options: {
    width?: number;
    height?: number;
    rgb?: [number, number, number];
    title: string;
    notes?: string;
    tags?: string[];
    boardSlugs?: string[];
    isDemo?: boolean;
    captureSource?: "manual" | "demo";
  },
): Promise<ImportImageResult> {
  const png = await createSamplePng({
    width: options.width ?? 600,
    height: options.height ?? 400,
    rgb: options.rgb,
  });
  return vault.importImage({
    bytesBase64: png.toString("base64"),
    fileName: `${options.title}.png`,
    title: options.title,
    notes: options.notes,
    tags: options.tags,
    boardSlugs: options.boardSlugs,
    isDemo: options.isDemo,
    captureSource: options.captureSource ?? "manual",
  });
}

afterEach(async () => {
  await cleanupTestEnvironment();
});

describe("Vault SSOT plaintext CRUD chain", () => {
  it("round-trips inspirations, boards, tastes and components as one plaintext file per entity", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "CRUD Chain Vault" });
    const vaultDir = workspace.vaultDir;

    const status = vault.getStatus();
    expect(status.isOpen).toBe(true);
    expect(status.manifest?.name).toBe("CRUD Chain Vault");
    expect(status.counts).toEqual({ inspirations: 0, boards: 0, tastes: 0, components: 0 });
    expect(listRelativeFiles(vaultDir)).toEqual(["vault.json"]);

    const manifest = await readJson<VaultManifest>(path.join(vaultDir, "vault.json"));
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.vaultId).toMatch(/^[0-9a-f-]{36}$/);

    // --- Boards -------------------------------------------------------------
    const board = await vault.upsertBoard({
      slug: "minimal-grid",
      name: "Minimal Grid",
      description: "Clean modular surfaces",
    });
    expect(listRelativeFiles(vaultDir)).toEqual(["boards/minimal-grid.json", "vault.json"]);
    expect(BoardEntitySchema.parse(await readJson(boardPath(vaultDir, "minimal-grid")))).toEqual(
      board,
    );

    const renamed = await vault.upsertBoard({ slug: "minimal-grid", name: "Minimal Grid v2" });
    expect(renamed.createdAt).toBe(board.createdAt);
    expect(vault.listBoards()).toHaveLength(1);
    expect((await vault.getBoard("minimal-grid"))?.name).toBe("Minimal Grid v2");
    expect(await vault.getBoard("missing-board")).toBeNull();

    // --- Inspirations -------------------------------------------------------
    const inputDir = path.join(workspace.root, "inputs");
    await fsp.mkdir(inputDir, { recursive: true });
    const inputPath = path.join(inputDir, "hero-shot.png");
    await fsp.writeFile(inputPath, await createSamplePng({ width: 1200, height: 800 }));

    const imported = await vault.importImage({
      filePath: inputPath,
      captureSource: "drop",
      boardSlugs: ["minimal-grid", "minimal-grid"],
      tags: ["grid"],
    });
    expect(imported.deduplicated).toBe(false);
    expect(imported.thumbGenerated).toBe(true);
    expect(imported.inspiration.title).toBe("hero-shot");
    expect(imported.inspiration.captureSource).toBe("drop");
    expect(imported.inspiration.boardSlugs).toEqual(["minimal-grid"]);
    expect(imported.inspiration.width).toBe(1200);
    expect(imported.inspiration.height).toBe(800);

    const inspirationId = imported.inspiration.id;
    const metaPath = inspirationMetaPath(vaultDir, inspirationId);
    expect(InspirationMetaSchema.parse(await readJson(metaPath))).toEqual(imported.inspiration);
    expect((await vault.getInspiration(inspirationId))?.title).toBe("hero-shot");

    const updated = await vault.updateInspiration({
      id: inspirationId,
      title: "Hero Shot Layout",
      notes: "hairline border and soft shadow",
      tags: ["grid", "hero", "hero"],
      boardSlugs: ["minimal-grid", "secondary-grid"],
      status: "archived",
    });
    expect(updated.title).toBe("Hero Shot Layout");
    expect(updated.tags).toEqual(["grid", "hero"]);
    expect(updated.boardSlugs).toEqual(["minimal-grid", "secondary-grid"]);
    expect(updated.status).toBe("archived");
    expect(InspirationMetaSchema.parse(await readJson(metaPath))).toEqual(updated);
    expect(vault.listInspirations({ status: "archived" }).map((item) => item.id)).toEqual([
      inspirationId,
    ]);
    expect(vault.listInspirations({ status: "active" })).toEqual([]);

    // --- Tastes -------------------------------------------------------------
    const tasteV1 = await vault.upsertTaste({
      slug: "apple-studio",
      name: "Apple Studio",
      summary: "Crisp light surface system",
      sourceInspirationIds: [inspirationId],
      tags: ["apple", "studio"],
      tokens: makeTokens({ spacingScale: "balanced" }),
      customNotes: "## Custom Design Notes\n\nKeep borders subtle at 8% alpha.\n",
    });
    const tasteDir = path.join(vaultDir, "tastes", "apple-studio");
    const tokensPath = path.join(tasteDir, "tokens.json");
    const tasteManifestPath = path.join(tasteDir, "manifest.json");
    const designMdPath = path.join(tasteDir, "DESIGN.md");

    expect(tasteV1.manifest.version).toBe(1);
    expect(listRelativeFiles(tasteDir)).toEqual(["DESIGN.md", "manifest.json", "tokens.json"]);
    expect(DesignTokensDtcgSchema.parse(await readJson(tokensPath)).spacingScale).toBe("balanced");
    expect(TasteManifestSchema.parse(await readJson(tasteManifestPath)).version).toBe(1);

    const designMdV1 = await fsp.readFile(designMdPath, "utf8");
    expect(designMdV1).toContain(DESIGN_MD_DERIVED_START);
    expect(designMdV1).toContain(DESIGN_MD_DERIVED_END);
    expect(designMdV1).toContain("- **Spacing Scale**: `balanced`");
    expect(designMdV1).toContain("Keep borders subtle at 8% alpha.");
    expect(designMdV1.indexOf(DESIGN_MD_DERIVED_END)).toBeLessThan(
      designMdV1.indexOf("Keep borders subtle"),
    );

    const tasteV2 = await vault.upsertTaste({
      slug: "apple-studio",
      name: "Apple Studio Pro",
      summary: "Refined contrast",
      sourceInspirationIds: [inspirationId],
      tags: ["apple", "pro"],
      tokens: makeTokens({ spacingScale: "airy", neutralWarmth: "warm", minContrastRatio: 7 }),
    });
    expect(tasteV2.manifest.version).toBe(2);
    expect(DesignTokensDtcgSchema.parse(await readJson(tokensPath)).spacingScale).toBe("airy");

    const designMdV2 = await fsp.readFile(designMdPath, "utf8");
    expect(designMdV2).toContain("- **Spacing Scale**: `airy`");
    expect(designMdV2).toContain("- **Min Contrast Ratio**: `7:1`");
    expect(designMdV2).toContain("Keep borders subtle at 8% alpha.");
    expect(designMdV2.startsWith(DESIGN_MD_DERIVED_START)).toBe(true);

    const historyFiles = await fsp.readdir(path.join(tasteDir, "history"));
    expect(historyFiles).toHaveLength(1);
    expect(historyFiles[0]?.endsWith(".json")).toBe(true);
    expect(historyFiles[0]).not.toContain(":");
    const snapshot = DesignTokensDtcgSchema.parse(
      await readJson(path.join(tasteDir, "history", historyFiles[0] as string)),
    );
    expect(snapshot.spacingScale).toBe("balanced");

    expect(
      vault
        .listTastes()
        .map((item) => item.slug)
        .sort(),
    ).toEqual(["apple-studio", "my-taste"]);
    expect((await vault.getTaste("apple-studio"))?.designMd).toContain("Apple Studio Pro");
    expect(await vault.getTaste("missing-taste")).toBeNull();

    // --- Components ---------------------------------------------------------
    const component = await vault.upsertComponent({
      slug: "studio-card",
      name: "Studio Card",
      category: "surfaces",
      tasteSlug: "apple-studio",
      sourceInspirationIds: [inspirationId],
      status: "canonical",
      code: "export function StudioCard() { return <div />; }",
    });
    const componentDir = path.join(vaultDir, "components", "studio-card");
    expect(component.meta.version).toBe(1);
    expect(component.code.endsWith("\n")).toBe(true);
    expect(listRelativeFiles(componentDir)).toEqual(["Component.tsx", "meta.json"]);
    expect(ComponentMetaSchema.parse(await readJson(path.join(componentDir, "meta.json")))).toEqual(
      component.meta,
    );

    const componentV2 = await vault.upsertComponent({
      slug: "studio-card",
      name: "Studio Card Pro",
      category: "surfaces",
      tasteSlug: "apple-studio",
      sourceInspirationIds: [inspirationId],
      status: "canonical",
      code: "export const StudioCardPro = () => <section />;",
    });
    expect(componentV2.meta.version).toBe(2);
    expect((await vault.getComponent("studio-card"))?.code).toContain("StudioCardPro");
    expect(await vault.getComponent("missing-component")).toBeNull();

    // --- Deletes ------------------------------------------------------------
    await vault.deleteComponent("studio-card");
    expect(fs.existsSync(componentDir)).toBe(false);
    await expect(vault.deleteComponent("studio-card")).rejects.toMatchObject({
      code: "COMPONENT_NOT_FOUND",
    });

    await vault.deleteTaste("apple-studio");
    expect(fs.existsSync(tasteDir)).toBe(false);
    await expect(vault.deleteTaste("apple-studio")).rejects.toMatchObject({
      code: "TASTE_NOT_FOUND",
    });

    await vault.deleteBoard("minimal-grid");
    expect(fs.existsSync(boardPath(vaultDir, "minimal-grid"))).toBe(false);
    expect((await vault.getInspiration(inspirationId))?.boardSlugs).toEqual(["secondary-grid"]);
    await expect(vault.deleteBoard("minimal-grid")).rejects.toMatchObject({
      code: "BOARD_NOT_FOUND",
    });

    const deleteResult = await vault.deleteInspiration({ id: inspirationId });
    expect(deleteResult.deletedId).toBe(inspirationId);
    expect(deleteResult.removedBlobCount).toBe(1);
    expect(await vault.getInspiration(inspirationId)).toBeNull();
    await expect(vault.deleteInspiration({ id: inspirationId })).rejects.toMatchObject({
      code: "INSPIRATION_NOT_FOUND",
    });

    expect(listBlobRelativePaths(vaultDir)).toEqual([]);
    expect(vault.getStatus().counts).toEqual({
      inspirations: 0,
      boards: 0,
      tastes: 1,
      components: 0,
    });
  });
});

describe("clearDemoBoard", () => {
  it("drops demo boards/inspirations, scrubs references, and GCs demo-only blobs", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "Demo Vault" });

    await vault.upsertBoard({ slug: "demo-showcase", name: "Demo Showcase", isDemo: true });
    await vault.upsertBoard({ slug: "real-board", name: "Real Board" });

    const demoOnly = await importPng(vault, {
      width: 420,
      height: 320,
      rgb: [210, 40, 40],
      title: "Demo Only",
      boardSlugs: ["demo-showcase"],
      isDemo: true,
      captureSource: "demo",
    });
    const demoShared = await importPng(vault, {
      width: 440,
      height: 300,
      rgb: [40, 200, 90],
      title: "Demo Shared",
      boardSlugs: ["demo-showcase", "real-board"],
      isDemo: true,
      captureSource: "demo",
    });
    const realReferencingDemo = await importPng(vault, {
      width: 380,
      height: 300,
      rgb: [30, 90, 210],
      title: "Real Referencing Demo",
      boardSlugs: ["demo-showcase"],
    });
    const realStandalone = await importPng(vault, {
      width: 360,
      height: 280,
      rgb: [120, 60, 220],
      title: "Real Standalone",
      boardSlugs: ["real-board"],
    });

    expect(listBlobRelativePaths(workspace.vaultDir)).toHaveLength(4);

    const result = await vault.clearDemoBoard({ session: vault.getSessionRef() });

    expect(result.removedBoardSlugs).toEqual(["demo-showcase"]);
    expect(result.removedInspirationIds.sort()).toEqual(
      [demoOnly.inspiration.id, demoShared.inspiration.id].sort(),
    );
    expect(result.removedBlobCount).toBe(2);

    expect(fs.existsSync(boardPath(workspace.vaultDir, "demo-showcase"))).toBe(false);
    expect(vault.listBoards().map((board) => board.slug)).toEqual(["real-board"]);
    expect(vault.getStatus().counts.inspirations).toBe(2);

    const scrubbed = await vault.getInspiration(realReferencingDemo.inspiration.id);
    expect(scrubbed?.boardSlugs).toEqual([]);
    expect(scrubbed?.isDemo).toBeUndefined();
    const untouched = await vault.getInspiration(realStandalone.inspiration.id);
    expect(untouched?.boardSlugs).toEqual(["real-board"]);

    expect(listBlobRelativePaths(workspace.vaultDir)).toHaveLength(2);
    expect(listBlobRelativePaths(workspace.vaultDir)).not.toContain(
      `${demoOnly.inspiration.blobSha256.slice(0, 2)}/${demoOnly.inspiration.blobSha256}.png`,
    );
  });
});

describe("SQLite index pragmas", () => {
  it("runs in WAL mode with a 5000ms busy_timeout and lives outside the Vault", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace);
    const cacheDir = requireCacheDir(vault);
    const indexDbPath = vault.getStatus().indexDbPath;

    expect(vault.getIndexJournalMode()).toBe("wal");
    expect(indexDbPath).toBe(path.join(cacheDir, "index.sqlite"));
    if (!indexDbPath) {
      throw new Error("Expected the index database path to be exposed");
    }
    expect(fs.existsSync(indexDbPath)).toBe(true);
    expect(indexDbPath.startsWith(resolveCanonicalPath(workspace.vaultDir))).toBe(false);

    const index = new SqliteIndexManager(workspace.vaultDir, cacheDir);
    index.open();

    const rawDb = Reflect.get(index, "db") as DatabaseSync | null;
    expect(rawDb).not.toBeNull();
    if (!rawDb) {
      throw new Error("Expected the index manager to hold an open DatabaseSync handle");
    }
    expect(rawDb.prepare("PRAGMA journal_mode").get()).toMatchObject({ journal_mode: "wal" });
    expect(rawDb.prepare("PRAGMA busy_timeout").get()).toMatchObject({ timeout: 5000 });
    index.close();

    const vaultFiles = listRelativeFiles(workspace.vaultDir);
    expect(vaultFiles.some((file) => file.endsWith(".sqlite") || file.includes("-wal"))).toBe(
      false,
    );
  });

  it("canonicalizes aliased cacheRootOverride paths so status.cacheDir matches indexDbPath", async () => {
    const workspace = await createTempWorkspace();
    const realCacheRoot = path.join(workspace.root, "real-os-cache");
    const aliasCacheRoot = path.join(workspace.root, "alias-os-cache");
    await fsp.mkdir(realCacheRoot, { recursive: true });
    await fsp.symlink(
      realCacheRoot,
      aliasCacheRoot,
      process.platform === "win32" ? "junction" : "dir",
    );

    const vault = new VaultManager({ cacheRootOverride: aliasCacheRoot });
    try {
      const status = await vault.open(workspace.vaultDir, {
        createIfMissing: true,
        name: "Aliased Cache Vault",
      });
      expect(status.manifest).not.toBeNull();
      if (!status.manifest || !status.cacheDir || !status.indexDbPath) {
        throw new Error("Expected opened Vault status to include manifest, cacheDir, indexDbPath");
      }

      const expectedCacheDir = path.join(
        resolveCanonicalPath(realCacheRoot),
        status.manifest.vaultId,
      );
      expect(status.vaultDir).toBe(resolveCanonicalPath(workspace.vaultDir));
      expect(status.cacheDir).toBe(expectedCacheDir);
      expect(status.indexDbPath).toBe(path.join(expectedCacheDir, "index.sqlite"));
      expect(fs.existsSync(status.indexDbPath)).toBe(true);

      const reopened = await vault.open(workspace.vaultDir, { createIfMissing: false });
      expect(status.createdThisSession).toBe(true);
      expect(reopened.createdThisSession).toBeUndefined();
      expect(reopened.cacheDir).toBe(expectedCacheDir);
      expect(reopened.indexDbPath).toBe(path.join(expectedCacheDir, "index.sqlite"));
    } finally {
      vault.close();
    }
  });
});

describe("FTS5 full-text search", () => {
  it("matches Chinese, English and tags while surviving adversarial punctuation", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "Search Vault" });
    await vault.upsertBoard({ slug: "minimal-grid", name: "Minimal Grid" });

    const english = await importPng(vault, {
      title: "Minimal Grid Card",
      notes: "hairline border and soft shadow",
      tags: ["minimal", "card"],
      boardSlugs: ["minimal-grid"],
    });
    const chinese = await importPng(vault, {
      width: 500,
      height: 380,
      rgb: [120, 180, 160],
      title: "山水留白版式",
      notes: "东方美学 留白 呼吸感",
      tags: ["国风"],
    });
    const editorial = await importPng(vault, {
      width: 520,
      height: 360,
      rgb: [180, 120, 60],
      title: "Editorial Type Scale",
      notes: "serif display with mono captions",
      tags: ["editorial"],
    });

    const ids = (query: string) => vault.searchInspirations({ query }).map((item) => item.id);

    expect(ids("hairline")).toEqual([english.inspiration.id]);
    expect(ids("minimal")).toContain(english.inspiration.id);
    expect(ids("山水")).toEqual([chinese.inspiration.id]);
    expect(ids("东方")).toEqual([chinese.inspiration.id]);
    expect(ids("国风")).toEqual([chinese.inspiration.id]);
    expect(ids("editorial")).toContain(editorial.inspiration.id);

    expect(
      vault.searchInspirations({ query: "minimal", boardSlug: "minimal-grid" }).map((i) => i.id),
    ).toEqual([english.inspiration.id]);

    const adversarial = [
      '"unclosed',
      "a:b OR (c) -d * ^",
      "***",
      '":*"',
      "-",
      '"',
      "Grid -Editorial",
      "NEAR(",
      "日本語 *:*",
    ];
    for (const query of adversarial) {
      expect(() => vault.searchInspirations({ query })).not.toThrow();
    }
    expect(vault.searchInspirations({ query: "***" })).toEqual([]);
    expect(vault.searchInspirations({ query: "" })).toHaveLength(3);
  });
});

describe("incremental reconcileFromVault", () => {
  it("syncs externally edited and deleted plaintext JSON back into the index", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "Reconcile Vault" });
    const cacheDir = requireCacheDir(vault);

    await vault.upsertBoard({ slug: "board-a", name: "Board A" });
    await vault.upsertBoard({ slug: "board-b", name: "Board B" });
    const inspiration = await importPng(vault, { title: "Indexed Before Edit" });
    vault.close();

    const boardAFile = boardPath(workspace.vaultDir, "board-a");
    const boardARaw = await readJson<Record<string, unknown>>(boardAFile);
    boardARaw.name = "Board A Renamed On Disk (external edit)";
    await fsp.writeFile(boardAFile, `${JSON.stringify(boardARaw, null, 2)}\n`, "utf8");
    await fsp.rm(boardPath(workspace.vaultDir, "board-b"));

    const index = new SqliteIndexManager(workspace.vaultDir, cacheDir);
    index.open();
    const result = await index.reconcileFromVault();

    expect(result.updated).toBe(1);
    expect(result.removed).toBe(1);
    expect(index.listBoards().map((board) => board.name)).toEqual([
      "Board A Renamed On Disk (external edit)",
    ]);
    expect(index.getCounts()).toEqual({
      inspirations: 1,
      boards: 1,
      tastes: 1,
      components: 0,
    });
    expect(index.listInspirations().map((item) => item.title)).toEqual(["Indexed Before Edit"]);
    expect(index.getLastReconciledAt()).toBe(result.reconciledAt);
    index.close();

    const reopened = await openTestVault(workspace, { createIfMissing: false });
    expect(reopened.listBoards().map((board) => board.name)).toEqual([
      "Board A Renamed On Disk (external edit)",
    ]);
    expect(reopened.getStatus().counts.inspirations).toBe(1);
    expect(reopened.getInspiration(inspiration.inspiration.id)).not.toBeNull();
  });
});

describe("lossless full rebuild after wiping the OS cache", () => {
  it("restores 20+ entities and FTS5 results after deleting index.sqlite, under 2000ms", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "Rebuild Vault" });

    for (let index = 0; index < 5; index += 1) {
      await vault.upsertBoard({ slug: `board-${index}`, name: `Board ${index}` });
    }
    for (let index = 0; index < 4; index += 1) {
      await vault.upsertTaste({
        slug: `taste-${index}`,
        name: `Taste ${index}`,
        summary: `Taste summary ${index}`,
        tags: [`taste-tag-${index}`],
        tokens: makeTokens({ radiusScale: index % 2 === 0 ? "restrained" : "rounded" }),
      });
    }
    for (let index = 0; index < 4; index += 1) {
      await vault.upsertComponent({
        slug: `component-${index}`,
        name: `Component ${index}`,
        category: "surfaces",
        code: `export const Component${index} = () => <div data-index={${index}} />;`,
      });
    }
    for (let index = 0; index < 8; index += 1) {
      await importPng(vault, {
        width: 320 + index * 16,
        height: 240,
        rgb: [20 + index * 25, 90, 160],
        title: `Rebuild Inspiration ${index}`,
        notes: `searchable rebuild note ${index}`,
        tags: [`batch-${index}`],
        boardSlugs: [`board-${index % 5}`],
      });
    }

    const expectedCounts = { inspirations: 8, boards: 5, tastes: 4, components: 4 };
    expect(vault.getStatus().counts).toEqual(expectedCounts);

    const cacheDir = requireCacheDir(vault);
    expect(collectFilesRecursive(path.join(cacheDir, "thumbs"))).toHaveLength(24);

    vault.close();
    await fsp.rm(cacheDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    expect(fs.existsSync(path.join(cacheDir, "index.sqlite"))).toBe(false);
    expect(fs.existsSync(cacheDir)).toBe(false);

    const startedAt = performance.now();
    const reopened = await openTestVault(workspace, { createIfMissing: false });
    const elapsedMs = performance.now() - startedAt;

    expect(reopened.getStatus().counts).toEqual(expectedCounts);
    expect(reopened.searchInspirations({ query: "rebuild" })).toHaveLength(8);

    const rebuildStartedAt = performance.now();
    const rebuild = await reopened.rebuildIndex();
    const rebuildElapsedMs = performance.now() - rebuildStartedAt;

    expect(rebuild.counts).toEqual(expectedCounts);
    expect(rebuild.durationMs).toBeLessThan(2000);
    expect(rebuildElapsedMs).toBeLessThan(2000);
    expect(elapsedMs).toBeLessThan(5000);

    expect(reopened.listBoards()).toHaveLength(5);
    expect(reopened.listTastes()).toHaveLength(4);
    expect(reopened.listComponents()).toHaveLength(4);
    expect(reopened.listInspirations({ includeDemo: true })).toHaveLength(8);
    expect(reopened.searchInspirations({ query: "searchable" })).toHaveLength(8);
    expect(reopened.searchInspirations({ query: "batch-3" })).toHaveLength(1);
    expect(reopened.getIndexJournalMode()).toBe("wal");
  });
});

describe("secret isolation巡检", () => {
  it("never leaks a stored API key into any Vault plaintext file", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "Secret Vault" });

    await vault.upsertBoard({ slug: "secret-board", name: "Secret Board" });
    const inspiration = await importPng(vault, {
      title: "Secret Surface",
      notes: "no credentials live here",
      boardSlugs: ["secret-board"],
    });
    await vault.upsertTaste({
      slug: "secret-taste",
      name: "Secret Taste",
      tokens: makeTokens(),
      customNotes: "## Notes\n\nNever store keys in the Vault.\n",
    });
    await vault.upsertComponent({
      slug: "secret-component",
      name: "Secret Component",
      category: "surfaces",
      code: "export const SecretComponent = () => <div />;",
    });

    const encryptedStore = new EncryptedFileSecretStore({
      credentialsDir: workspace.credentialsDir,
      cipher: createTestCipher(),
      guardVaultDir: workspace.vaultDir,
    });
    const inMemoryStore = new InMemorySecretStore();

    const encryptedStatus = await encryptedStore.setAiApiKey("openai-compatible", TEST_API_KEY);
    const memoryStatus = await inMemoryStore.setAiApiKey("gemini", TEST_API_KEY);

    expect(encryptedStatus.configured).toBe(true);
    expect(encryptedStatus.keyHint).not.toBe(TEST_API_KEY);
    expect(memoryStatus.configured).toBe(true);

    const vaultFiles = collectFilesRecursive(workspace.vaultDir);
    expect(vaultFiles.length).toBeGreaterThanOrEqual(5);
    const offenders: string[] = [];
    for (const filePath of vaultFiles) {
      const content = await fsp.readFile(filePath, "utf8");
      if (content.includes(TEST_API_KEY)) {
        offenders.push(path.relative(workspace.vaultDir, filePath));
      }
    }
    expect(offenders).toEqual([]);

    const credentialsOutsideVault = !encryptedStore.filePath.startsWith(
      `${path.resolve(workspace.vaultDir)}${path.sep}`,
    );
    expect(credentialsOutsideVault).toBe(true);
    expect(listRelativeFiles(workspace.vaultDir).some((file) => file.endsWith(".enc.json"))).toBe(
      false,
    );

    const encryptedOnDisk = await fsp.readFile(encryptedStore.filePath, "utf8");
    expect(encryptedOnDisk).not.toContain(TEST_API_KEY);
    expect(encryptedOnDisk).toContain("encryptedBase64");

    expect(await encryptedStore.getAiApiKeyForInternalUse("openai-compatible")).toBe(TEST_API_KEY);
    expect(await inMemoryStore.getAiApiKeyForInternalUse("gemini")).toBe(TEST_API_KEY);

    expect(
      () =>
        new EncryptedFileSecretStore({
          credentialsDir: path.join(workspace.vaultDir, "credentials"),
          cipher: createTestCipher(),
          guardVaultDir: workspace.vaultDir,
        }),
    ).toThrow(BowerError);

    expect(inspiration.inspiration.blobSha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("unopened VaultManager guard", () => {
  it("refuses operations until a Vault is open", async () => {
    const workspace: TestWorkspace = await createTempWorkspace();
    const vault = new VaultManager({ cacheRootOverride: workspace.cacheRoot });
    expect(vault.getStatus().isOpen).toBe(false);
    expect(vault.getIndexJournalMode()).toBeNull();
    expect(() => vault.listBoards()).toThrow(BowerError);
    await expect(
      vault.importImage({ bytesBase64: Buffer.from("not-an-image").toString("base64") }),
    ).rejects.toMatchObject({ code: "VAULT_NOT_OPEN" });
    vault.close();
  });
});

describe("unbounded SSOT sweeps (>500 inspirations)", () => {
  it("deleteBoard and clearDemoBoard process all inspirations beyond 500 without truncation", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "Large Vault" });
    const vaultDir = workspace.vaultDir;

    await vault.upsertBoard({ slug: "keep-board", name: "Keep Board" });
    await vault.upsertBoard({ slug: "bulk-board", name: "Bulk Board" });
    await vault.upsertBoard({ slug: "demo-bulk", name: "Demo Bulk", isDemo: true });

    const sharedKeep = await importPng(vault, {
      width: 320,
      height: 240,
      rgb: [30, 100, 210],
      title: "Keep Anchor",
      boardSlugs: ["keep-board", "bulk-board"],
    });
    const sharedDemo = await importPng(vault, {
      width: 320,
      height: 240,
      rgb: [210, 80, 40],
      title: "Demo Anchor",
      boardSlugs: ["demo-bulk"],
      isDemo: true,
      captureSource: "demo",
    });

    const totalExtra = 510;
    const bulkIds: string[] = [];
    const demoIds: string[] = [sharedDemo.inspiration.id];
    const baseTime = Date.parse("2026-12-01T00:00:00.000Z");

    const metaWrites: Array<Promise<void>> = [];
    for (let index = 0; index < totalExtra; index += 1) {
      const ts = new Date(baseTime + index * 1000).toISOString();
      const bulkId = `insp_bulk_${String(index).padStart(4, "0")}`;
      bulkIds.push(bulkId);
      metaWrites.push(
        fsp.writeFile(
          inspirationMetaPath(vaultDir, bulkId),
          JSON.stringify({
            ...sharedKeep.inspiration,
            id: bulkId,
            title: `Bulk Item ${index}`,
            boardSlugs: ["bulk-board", "keep-board"],
            createdAt: ts,
            updatedAt: ts,
          }),
          "utf8",
        ),
      );

      const demoId = `insp_demo_${String(index).padStart(4, "0")}`;
      demoIds.push(demoId);
      metaWrites.push(
        fsp.writeFile(
          inspirationMetaPath(vaultDir, demoId),
          JSON.stringify({
            ...sharedDemo.inspiration,
            id: demoId,
            title: `Demo Item ${index}`,
            boardSlugs: ["demo-bulk"],
            isDemo: true,
            captureSource: "demo",
            createdAt: ts,
            updatedAt: ts,
          }),
          "utf8",
        ),
      );
    }
    await Promise.all(metaWrites);

    // Reopen so SQLite index reconciles all 1,022 inspirations (>500 per group).
    vault.close();
    const reopened = await openTestVault(workspace, { createIfMissing: false });
    expect(reopened.getStatus().counts.inspirations).toBe(totalExtra * 2 + 2);

    const deleteResult = await reopened.deleteBoard("bulk-board");
    expect(deleteResult.deletedSlug).toBe("bulk-board");
    expect(reopened.listInspirations({ boardSlug: "bulk-board", limit: 500 })).toEqual([]);
    for (const id of [sharedKeep.inspiration.id, ...bulkIds]) {
      const meta = InspirationMetaSchema.parse(await readJson(inspirationMetaPath(vaultDir, id)));
      expect(meta.boardSlugs).toEqual(["keep-board"]);
    }

    const clearResult = await reopened.clearDemoBoard({ session: reopened.getSessionRef() });
    expect(clearResult.removedBoardSlugs).toEqual(["demo-bulk"]);
    expect(clearResult.removedInspirationIds).toHaveLength(demoIds.length);
    expect(clearResult.removedInspirationIds.sort()).toEqual([...demoIds].sort());
    expect(clearResult.removedBlobCount).toBe(1);
    expect(reopened.getStatus().counts.inspirations).toBe(totalExtra + 1);
  }, 120_000);
});
