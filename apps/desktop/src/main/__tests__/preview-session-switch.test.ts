import type { Dirent } from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { EncryptedFileSecretStore, type SecretCipher, VaultManager } from "@bower/core";
import {
  type CompileComponentPreviewResult,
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
