import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { EncryptedFileSecretStore, type SecretCipher, VaultManager } from "@bower/core";
import { type BoardEntity, IPC_CHANNELS, type IpcResult } from "@bower/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopStartupState } from "../bootstrap.js";
import { registerIpcHandlers } from "../ipc-handlers.js";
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

async function createBoardsIpcHarness() {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-boards-ipc-"));
  tempRoots.push(root);
  const vaultDir = path.join(root, "vault");
  const credentialsDir = path.join(root, "user-data", "credentials");
  const rendererIndexPath = path.join(root, "dist", "renderer", "index.html");
  await fsp.mkdir(path.dirname(rendererIndexPath), { recursive: true });
  await fsp.writeFile(rendererIndexPath, "<html><body></body></html>", "utf8");

  const vaultManager = new VaultManager({ cacheRootOverride: path.join(root, "cache") });
  openManagers.push(vaultManager);
  await vaultManager.open(vaultDir, { name: "Boards IPC Vault", createIfMissing: true });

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
  registerIpcHandlers({
    vaultManager,
    secretStore,
    startupState: new DesktopStartupState(),
    getMainWindow: () => mainWindow as never,
    allowedEntry,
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

  return { vaultManager, invoke };
}

describe("boards.update IPC parentId preservation (Stage 3B B2)", () => {
  it("keeps parentId when omitted and only resets/reparents on explicit input", async () => {
    const h = await createBoardsIpcHarness();

    const parentCreated = await h.invoke<BoardEntity>(IPC_CHANNELS.boards.create, {
      slug: "parent",
      name: "Parent",
    });
    expect(parentCreated.ok).toBe(true);
    const childCreated = await h.invoke<BoardEntity>(IPC_CHANNELS.boards.create, {
      slug: "child",
      name: "Child",
      parentId: "parent",
    });
    expect(childCreated.ok).toBe(true);
    if (!childCreated.ok) {
      return;
    }
    expect(childCreated.data.parentId).toBe("parent");

    const renamed = await h.invoke<BoardEntity>(IPC_CHANNELS.boards.update, {
      slug: "child",
      name: "Child Renamed",
    });
    expect(renamed.ok).toBe(true);
    if (renamed.ok) {
      expect(renamed.data.name).toBe("Child Renamed");
      expect(renamed.data.parentId).toBe("parent");
    }
    expect((await h.vaultManager.getBoard("child"))?.parentId).toBe("parent");

    const movedToRoot = await h.invoke<BoardEntity>(IPC_CHANNELS.boards.update, {
      slug: "child",
      parentId: null,
    });
    expect(movedToRoot.ok).toBe(true);
    if (movedToRoot.ok) {
      expect(movedToRoot.data.parentId).toBeNull();
    }
    expect((await h.vaultManager.getBoard("child"))?.parentId).toBeNull();

    const reparented = await h.invoke<BoardEntity>(IPC_CHANNELS.boards.update, {
      slug: "child",
      parentId: "parent",
    });
    expect(reparented.ok).toBe(true);
    if (reparented.ok) {
      expect(reparented.data.parentId).toBe("parent");
    }
  });
});
