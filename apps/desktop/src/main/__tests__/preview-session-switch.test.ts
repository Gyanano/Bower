import fsSync, { type Dirent } from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { EncryptedFileSecretStore, type SecretCipher, VaultManager } from "@bower/core";
import {
  type CompileComponentPreviewResult,
  type ComponentDetail,
  type ComponentMeta,
  type DesignTokensDtcgInput,
  IPC_CHANNELS,
  type IpcResult,
  type VaultStatus,
} from "@bower/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopStartupState } from "../bootstrap.js";
import { registerIpcHandlers } from "../ipc-handlers.js";
import {
  formatPreviewSessionPartition,
  PREVIEW_CACHE_DIR_NAME,
  PreviewCompiler,
} from "../preview-compiler.js";
import { type AllowedRendererEntry, resolveAllowedRendererEntry } from "../security.js";

const mockState = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
}));

vi.mock("electron", () => ({
  app: {
    getName: () => "Bower",
    getVersion: () => "3.0.0-test",
    isPackaged: true,
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
  },
  ipcMain: {
    handle: (
      channel: string,
      handler: (event: unknown, ...args: unknown[]) => Promise<unknown>,
    ) => {
      mockState.handlers.set(channel, handler);
    },
  },
  nativeTheme: {
    shouldUseDarkColors: true,
    themeSource: "system",
  },
  shell: {
    openExternal: async () => undefined,
  },
}));

function createMockCipher(): SecretCipher {
  return {
    isAvailable: () => true,
    encrypt: (plaintext: string) => Buffer.from(`enc:${plaintext}`, "utf8").toString("base64"),
    decrypt: (ciphertext: string) => {
      const decoded = Buffer.from(ciphertext, "base64").toString("utf8");
      return decoded.startsWith("enc:") ? decoded.slice(4) : decoded;
    },
  };
}

const VALID_COMPONENT_SOURCE = [
  'import { useState } from "react";',
  "",
  "export default function Component() {",
  "  const [count, setCount] = useState(0);",
  '  return <button type="button" onClick={() => setCount((v) => v + 1)}>{count}</button>;',
  "}",
  "",
].join("\n");

const TASTE_TOKENS: DesignTokensDtcgInput = {
  spacingScale: "balanced",
  radiusScale: "restrained",
  elevationScale: "glass",
  neutralWarmth: "neutral",
};

const openManagers: VaultManager[] = [];
const tempRoots: string[] = [];

afterEach(async () => {
  mockState.handlers.clear();
  for (const manager of openManagers.splice(0).reverse()) {
    manager.close();
  }
  for (const root of tempRoots.splice(0)) {
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

async function collectPreviewPartitionFiles(
  status: VaultStatus,
): Promise<{ files: string[]; totalBytes: number }> {
  if (!status.cacheDir || !status.vaultInstanceKey) {
    throw new Error("Expected an open Vault with cache directory and session key");
  }
  const partitionDir = path.join(
    status.cacheDir,
    PREVIEW_CACHE_DIR_NAME,
    formatPreviewSessionPartition(status.vaultInstanceKey, status.vaultEpoch),
  );
  const files: string[] = [];
  let totalBytes = 0;
  const walk = async (dir: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        (error as { code?: string }).code === "ENOENT"
      ) {
        return;
      }
      throw error;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else {
        const stat = await fsp.lstat(fullPath);
        files.push(fullPath);
        totalBytes += stat.size;
      }
    }
  };
  await walk(partitionDir);
  return { files, totalBytes };
}

async function createPreviewSwitchHarness() {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-preview-b5-"));
  tempRoots.push(root);
  const cacheRoot = path.join(root, "cache");
  const vaultADir = path.join(root, "vault-a");
  const vaultBDir = path.join(root, "vault-b");
  const credentialsDir = path.join(root, "user-data", "credentials");
  const rendererIndexPath = path.join(root, "dist", "renderer", "index.html");
  await fsp.mkdir(path.dirname(rendererIndexPath), { recursive: true });
  await fsp.writeFile(rendererIndexPath, "<html><body></body></html>", "utf8");

  const vaultManager = new VaultManager({ cacheRootOverride: cacheRoot });
  openManagers.push(vaultManager);
  await vaultManager.open(vaultADir, { name: "Vault A", createIfMissing: true });
  await vaultManager.upsertTaste({
    slug: "b5-taste",
    name: "B5 Taste",
    tokens: TASTE_TOKENS,
    summary: "切库回归风格",
    tags: ["暗色"],
  });
  await vaultManager.upsertComponent({
    slug: "b5-card",
    name: "B5 Card",
    category: "micro-interaction",
    summary: "切库回归组件",
    tags: ["弹性"],
    runtimeDeps: ["react"],
    code: VALID_COMPONENT_SOURCE,
  });
  await fsp.cp(vaultADir, vaultBDir, { recursive: true });
  const sessionA = vaultManager.getSessionRef();

  const secretStore = new EncryptedFileSecretStore({
    credentialsDir,
    cipher: createMockCipher(),
  });
  const allowedEntry: AllowedRendererEntry = resolveAllowedRendererEntry({
    isPackaged: true,
    rendererIndexPath,
  });
  const mainFrameUrl = allowedEntry.kind === "file" ? allowedEntry.fileUrl : allowedEntry.url;
  const mainFrame = { url: `${mainFrameUrl}#/` };
  const webContents = { mainFrame };
  const mainWindow = { isDestroyed: () => false, webContents };
  const previewCompiler = new PreviewCompiler({
    vaultManager,
    assetsDir: path.resolve(import.meta.dirname, "../sandbox-assets"),
  });
  registerIpcHandlers({
    vaultManager,
    secretStore,
    startupState: new DesktopStartupState(),
    getMainWindow: () => mainWindow as never,
    allowedEntry,
    previewCompiler,
  });

  async function invoke<T>(channel: string, ...args: unknown[]): Promise<IpcResult<T>> {
    const handler = mockState.handlers.get(channel);
    if (!handler) {
      throw new Error(`Missing IPC handler for ${channel}`);
    }
    return (await handler(
      { sender: webContents, senderFrame: mainFrame },
      ...args,
    )) as IpcResult<T>;
  }

  return { root, vaultBDir, vaultManager, sessionA, invoke };
}

describe("[R2-B5] compilePreview locks Vault session across async reads", () => {
  it("returns VAULT_TARGET_MISMATCH with zero Vault B cache bytes when Vault switches during getComponent", async () => {
    const h = await createPreviewSwitchHarness();
    const originalGetComponent = h.vaultManager.getComponent.bind(h.vaultManager);
    const spy = vi.spyOn(h.vaultManager, "getComponent").mockImplementation(async (slug) => {
      const detail = await originalGetComponent(slug);
      await h.vaultManager.open(h.vaultBDir, { name: "Vault B", createIfMissing: false });
      return detail;
    });

    const res = await h.invoke<CompileComponentPreviewResult>(
      IPC_CHANNELS.components.compilePreview,
      {
        session: h.sessionA,
        slug: "b5-card",
        forceRecompile: true,
      },
    );
    spy.mockRestore();

    expect(res.ok).toBe(false);
    if (res.ok) {
      throw new Error("Expected VAULT_TARGET_MISMATCH");
    }
    expect(res.error.code).toBe("VAULT_TARGET_MISMATCH");
    const statusB = h.vaultManager.getStatus();
    expect(statusB.isOpen).toBe(true);
    expect(statusB.vaultInstanceKey).not.toBe(h.sessionA.vaultInstanceKey);
    const partition = await collectPreviewPartitionFiles(statusB);
    expect(partition.files).toEqual([]);
    expect(partition.totalBytes).toBe(0);
  });

  it("returns VAULT_TARGET_MISMATCH with zero Vault B cache bytes when Vault switches during getTaste", async () => {
    const h = await createPreviewSwitchHarness();
    const originalGetTaste = h.vaultManager.getTaste.bind(h.vaultManager);
    const spy = vi.spyOn(h.vaultManager, "getTaste").mockImplementation(async (slug) => {
      const taste = await originalGetTaste(slug);
      await h.vaultManager.open(h.vaultBDir, { name: "Vault B", createIfMissing: false });
      return taste;
    });

    const res = await h.invoke<CompileComponentPreviewResult>(
      IPC_CHANNELS.components.compilePreview,
      {
        session: h.sessionA,
        slug: "b5-card",
        tasteSlug: "b5-taste",
        forceRecompile: true,
      },
    );
    spy.mockRestore();

    expect(res.ok).toBe(false);
    if (res.ok) {
      throw new Error("Expected VAULT_TARGET_MISMATCH");
    }
    expect(res.error.code).toBe("VAULT_TARGET_MISMATCH");
    const statusB = h.vaultManager.getStatus();
    expect(statusB.isOpen).toBe(true);
    expect(statusB.vaultInstanceKey).not.toBe(h.sessionA.vaultInstanceKey);
    const partition = await collectPreviewPartitionFiles(statusB);
    expect(partition.files).toEqual([]);
    expect(partition.totalBytes).toBe(0);
  });
});

describe("Step 4C Codex R1 IPC component backfill & slug validation (B1, B5)", () => {
  it("[B1] IPC components.get rejects slug/directory mismatch with VAULT_CONFLICT_DETECTED and zero writes", async () => {
    const h = await createPreviewSwitchHarness();
    const vaultDir = h.vaultManager.getStatus().vaultDir;
    if (!vaultDir) throw new Error("Expected vaultDir");

    await h.vaultManager.upsertComponent({
      slug: "alpha-ipc",
      name: "Alpha IPC",
      category: "surfaces",
      code: VALID_COMPONENT_SOURCE,
      createOnly: true,
      session: h.sessionA,
    });
    await h.vaultManager.upsertComponent({
      slug: "bravo-ipc",
      name: "Bravo IPC",
      category: "surfaces",
      code: VALID_COMPONENT_SOURCE,
      createOnly: true,
      session: h.sessionA,
    });

    const alphaMetaPath = path.join(vaultDir, "components", "alpha-ipc", "meta.json");
    const bravoMetaPath = path.join(vaultDir, "components", "bravo-ipc", "meta.json");
    const tampered = JSON.parse(await fsp.readFile(alphaMetaPath, "utf8")) as Record<
      string,
      unknown
    >;
    delete tampered.instanceUid;
    tampered.slug = "bravo-ipc";
    await fsp.writeFile(alphaMetaPath, `${JSON.stringify(tampered, null, 2)}\n`, "utf8");
    const baselineAlpha = await fsp.readFile(alphaMetaPath);
    const baselineBravo = await fsp.readFile(bravoMetaPath);

    const res = await h.invoke<ComponentDetail | null>(IPC_CHANNELS.components.get, {
      slug: "alpha-ipc",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("VAULT_CONFLICT_DETECTED");
    }
    expect((await fsp.readFile(alphaMetaPath)).equals(baselineAlpha)).toBe(true);
    expect((await fsp.readFile(bravoMetaPath)).equals(baselineBravo)).toBe(true);
  });

  it("[B5] aborts paused IPC components.get and components.list backfills on Vault A->B switch with zero writes to Vault B", async () => {
    const h = await createPreviewSwitchHarness();
    const vaultADir = h.vaultManager.getStatus().vaultDir;
    if (!vaultADir) throw new Error("Expected vaultADir");

    await h.vaultManager.upsertComponent({
      slug: "shared-legacy",
      name: "Shared Legacy",
      category: "surfaces",
      code: VALID_COMPONENT_SOURCE,
      createOnly: true,
      session: h.sessionA,
    });
    const metaA = path.join(vaultADir, "components", "shared-legacy", "meta.json");
    const rawA = JSON.parse(await fsp.readFile(metaA, "utf8")) as Record<string, unknown>;
    delete rawA.instanceUid;
    await fsp.writeFile(metaA, `${JSON.stringify(rawA, null, 2)}\n`, "utf8");
    await fsp.rm(h.vaultBDir, { recursive: true, force: true });
    await fsp.cp(vaultADir, h.vaultBDir, { recursive: true });
    const metaB = path.join(h.vaultBDir, "components", "shared-legacy", "meta.json");
    const baselineBBytes = await fsp.readFile(metaB);

    const origEnsure = h.vaultManager.ensureEntityInstanceUid.bind(h.vaultManager);
    let pauseEnsure = true;
    const ensureSpy = vi
      .spyOn(h.vaultManager, "ensureEntityInstanceUid")
      .mockImplementation((async (entityType, idOrSlug, options) => {
        if (pauseEnsure && entityType === "component" && idOrSlug === "shared-legacy") {
          pauseEnsure = false;
          await h.vaultManager.open(h.vaultBDir, { name: "Vault B", createIfMissing: false });
          await fsp.writeFile(metaB, baselineBBytes);
        }
        return origEnsure(entityType as never, idOrSlug, options);
      }) as typeof h.vaultManager.ensureEntityInstanceUid);

    const getRes = await h.invoke<ComponentDetail | null>(IPC_CHANNELS.components.get, {
      slug: "shared-legacy",
    });
    ensureSpy.mockRestore();

    expect(getRes.ok).toBe(false);
    if (!getRes.ok) {
      expect(getRes.error.code).toBe("VAULT_TARGET_MISMATCH");
    }
    expect((await fsp.readFile(metaB)).equals(baselineBBytes)).toBe(true);

    await h.vaultManager.open(vaultADir, { name: "Vault A", createIfMissing: false });
    await fsp.writeFile(metaA, `${JSON.stringify(rawA, null, 2)}\n`, "utf8");
    await fsp.writeFile(metaB, baselineBBytes);
    const listSpy = vi.spyOn(h.vaultManager, "listComponents").mockImplementationOnce(() => [
      {
        slug: "shared-legacy",
        name: "Shared Legacy",
        category: "surfaces",
        framework: "react-tailwind",
        sourceInspirationIds: [],
        status: "draft",
        version: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    let pauseListEnsure = true;
    const ensureListSpy = vi
      .spyOn(h.vaultManager, "ensureEntityInstanceUid")
      .mockImplementation((async (entityType, idOrSlug, options) => {
        if (pauseListEnsure && entityType === "component" && idOrSlug === "shared-legacy") {
          pauseListEnsure = false;
          await h.vaultManager.open(h.vaultBDir, { name: "Vault B", createIfMissing: false });
          await fsp.writeFile(metaB, baselineBBytes);
        }
        return origEnsure(entityType as never, idOrSlug, options);
      }) as typeof h.vaultManager.ensureEntityInstanceUid);

    const listRes = await h.invoke<ComponentMeta[]>(IPC_CHANNELS.components.list);
    listSpy.mockRestore();
    ensureListSpy.mockRestore();

    expect(listRes.ok).toBe(false);
    if (!listRes.ok) {
      expect(listRes.error.code).toBe("VAULT_TARGET_MISMATCH");
    }
    expect((await fsp.readFile(metaB)).equals(baselineBBytes)).toBe(true);
  });

  it("[R2-B3] IPC components.list, components.get, and writable components.upsert succeed when one legacy meta.json is read-only, and backfill once writable", async () => {
    const h = await createPreviewSwitchHarness();
    const vaultDir = h.vaultManager.getStatus().vaultDir;
    if (!vaultDir) throw new Error("Expected vaultDir");

    await h.vaultManager.upsertComponent({
      slug: "ro-ipc-legacy",
      name: "RO IPC Legacy",
      category: "surfaces",
      code: VALID_COMPONENT_SOURCE,
      createOnly: true,
      session: h.sessionA,
    });
    const metaPath = path.join(vaultDir, "components", "ro-ipc-legacy", "meta.json");
    const stripped = JSON.parse(await fsp.readFile(metaPath, "utf8")) as Record<string, unknown>;
    delete stripped.instanceUid;
    await fsp.writeFile(metaPath, `${JSON.stringify(stripped, null, 2)}\n`, "utf8");

    h.vaultManager.close();
    const componentDir = path.dirname(metaPath);
    fsSync.chmodSync(metaPath, 0o444);
    if (process.platform !== "win32") {
      fsSync.chmodSync(componentDir, 0o555);
    }
    try {
      await h.vaultManager.open(vaultDir, { name: "Vault A", createIfMissing: false });
      expect(h.vaultManager.isReconcileNeeded()).toBe(false);

      const listRes = await h.invoke<ComponentMeta[]>(IPC_CHANNELS.components.list);
      expect(listRes.ok).toBe(true);
      if (listRes.ok) {
        expect(listRes.data.map((item) => item.slug)).toContain("ro-ipc-legacy");
      }

      const getRes = await h.invoke<ComponentDetail | null>(IPC_CHANNELS.components.get, {
        slug: "ro-ipc-legacy",
      });
      expect(getRes.ok).toBe(true);
      if (getRes.ok) {
        expect(getRes.data?.meta.slug).toBe("ro-ipc-legacy");
      }

      const upsertRes = await h.invoke<ComponentDetail>(IPC_CHANNELS.components.upsert, {
        slug: "writable-ipc-comp",
        name: "Writable IPC Comp",
        category: "surfaces",
        code: VALID_COMPONENT_SOURCE,
        createOnly: true,
        session: h.vaultManager.getSessionRef(),
      });
      expect(upsertRes.ok).toBe(true);
      expect(h.vaultManager.isReconcileNeeded()).toBe(false);

      if (process.platform !== "win32") {
        fsSync.chmodSync(componentDir, 0o755);
      }
      fsSync.chmodSync(metaPath, 0o666);
      const healedGet = await h.invoke<ComponentDetail | null>(IPC_CHANNELS.components.get, {
        slug: "ro-ipc-legacy",
      });
      expect(healedGet.ok).toBe(true);
      const healedUid = healedGet.ok ? healedGet.data?.meta.instanceUid : undefined;
      expect(healedUid).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );

      const stableGet = await h.invoke<ComponentDetail | null>(IPC_CHANNELS.components.get, {
        slug: "ro-ipc-legacy",
      });
      expect(stableGet.ok).toBe(true);
      if (stableGet.ok) {
        expect(stableGet.data?.meta.instanceUid).toBe(healedUid);
      }
    } finally {
      if (process.platform !== "win32") {
        try {
          fsSync.chmodSync(componentDir, 0o755);
        } catch {
          // Ignore cleanup permission restore errors.
        }
      }
      try {
        fsSync.chmodSync(metaPath, 0o666);
      } catch {
        // Ignore cleanup permission restore errors.
      }
    }
  });
});
