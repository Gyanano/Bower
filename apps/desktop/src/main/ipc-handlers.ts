import type { EncryptedFileSecretStore, VaultManager } from "@bower/core";
import {
  BowerError,
  DeleteAiApiKeyInputSchema,
  DeleteBoardInputSchema,
  DeleteComponentInputSchema,
  DeleteInspirationInputSchema,
  DeleteTasteInputSchema,
  GetAiKeyStatusInputSchema,
  GetComponentInputSchema,
  GetInspirationInputSchema,
  GetTasteInputSchema,
  ImportImageInputSchema,
  IPC_CHANNELS,
  type IpcResult,
  ListInspirationsQuerySchema,
  OpenExternalInputSchema,
  OpenVaultInputSchema,
  SearchInspirationsInputSchema,
  SetAiApiKeyInputSchema,
  UpdateInspirationInputSchema,
  UpsertBoardInputSchema,
  UpsertComponentInputSchema,
  UpsertTasteInputSchema,
} from "@bower/shared";
import { app, type BrowserWindow, dialog, type IpcMainInvokeEvent, ipcMain, shell } from "electron";
import { ZodError } from "zod";

function isTrustedSender(event: IpcMainInvokeEvent, devServerUrl?: string): boolean {
  const frameUrl = event.senderFrame?.url;
  if (!frameUrl) {
    return false;
  }
  if (frameUrl.startsWith("file://")) {
    return true;
  }
  if (devServerUrl) {
    try {
      const expectedOrigin = new URL(devServerUrl).origin;
      return new URL(frameUrl).origin === expectedOrigin;
    } catch {
      return false;
    }
  }
  return false;
}

function toBowerError(err: unknown): BowerError {
  if (BowerError.isBowerError(err)) {
    return err;
  }
  if (err instanceof ZodError) {
    return new BowerError("VALIDATION_ERROR", "IPC payload failed validation", {
      issues: err.issues,
    });
  }
  return BowerError.fromUnknown(err, "IPC_ERROR");
}

function registerIpc<T>(
  channel: string,
  devServerUrl: string | undefined,
  handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<T> | T,
): void {
  ipcMain.handle(channel, async (event, ...args): Promise<IpcResult<T>> => {
    try {
      if (!isTrustedSender(event, devServerUrl)) {
        throw new BowerError("IPC_ERROR", "Untrusted IPC sender frame");
      }
      const data = await handler(event, ...args);
      return { ok: true, data };
    } catch (err) {
      return {
        ok: false,
        error: toBowerError(err).toPayload(),
      };
    }
  });
}

export function registerIpcHandlers(deps: {
  vaultManager: VaultManager;
  secretStore: EncryptedFileSecretStore;
  getMainWindow: () => BrowserWindow | null;
  devServerUrl?: string;
}): void {
  const { vaultManager, secretStore, getMainWindow, devServerUrl } = deps;

  registerIpc(IPC_CHANNELS.app.getInfo, devServerUrl, () => ({
    name: app.getName(),
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron ?? "unknown",
    nodeVersion: process.versions.node,
    isPackaged: app.isPackaged,
  }));

  registerIpc(IPC_CHANNELS.app.openExternal, devServerUrl, async (_event, rawInput) => {
    const parsed = OpenExternalInputSchema.parse(rawInput);
    await shell.openExternal(parsed.url);
  });

  registerIpc(IPC_CHANNELS.vault.getStatus, devServerUrl, () => vaultManager.getStatus());

  registerIpc(IPC_CHANNELS.vault.openVault, devServerUrl, async (_event, rawInput) => {
    const input = OpenVaultInputSchema.parse(rawInput);
    const status = await vaultManager.open(input.vaultDir, {
      createIfMissing: input.createIfMissing,
      name: input.name,
    });
    secretStore.setVaultDirGuard(status.vaultDir);
    return status;
  });

  registerIpc(IPC_CHANNELS.vault.selectVaultDirectory, devServerUrl, async () => {
    const win = getMainWindow();
    const dialogResult = win
      ? await dialog.showOpenDialog(win, {
          properties: ["openDirectory", "createDirectory"],
          title: "Select Bower Vault Directory",
        })
      : await dialog.showOpenDialog({
          properties: ["openDirectory", "createDirectory"],
          title: "Select Bower Vault Directory",
        });

    return {
      canceled: dialogResult.canceled,
      vaultDir: dialogResult.canceled ? null : (dialogResult.filePaths[0] ?? null),
    };
  });

  registerIpc(IPC_CHANNELS.vault.rebuildIndex, devServerUrl, () => vaultManager.rebuildIndex());
  registerIpc(IPC_CHANNELS.vault.clearDemoBoard, devServerUrl, () => vaultManager.clearDemoBoard());

  registerIpc(IPC_CHANNELS.inspirations.list, devServerUrl, (_event, rawQuery) => {
    const query = rawQuery === undefined ? undefined : ListInspirationsQuerySchema.parse(rawQuery);
    return vaultManager.listInspirations(query);
  });

  registerIpc(IPC_CHANNELS.inspirations.get, devServerUrl, (_event, rawInput) => {
    const { id } = GetInspirationInputSchema.parse(rawInput);
    return vaultManager.getInspiration(id);
  });

  registerIpc(IPC_CHANNELS.inspirations.importImage, devServerUrl, (_event, rawInput) => {
    const input = ImportImageInputSchema.parse(rawInput);
    return vaultManager.importImage(input);
  });

  registerIpc(IPC_CHANNELS.inspirations.update, devServerUrl, (_event, rawInput) => {
    const input = UpdateInspirationInputSchema.parse(rawInput);
    return vaultManager.updateInspiration(input);
  });

  registerIpc(IPC_CHANNELS.inspirations.delete, devServerUrl, (_event, rawInput) => {
    const input = DeleteInspirationInputSchema.parse(rawInput);
    return vaultManager.deleteInspiration(input);
  });

  registerIpc(IPC_CHANNELS.inspirations.search, devServerUrl, (_event, rawInput) => {
    const input = SearchInspirationsInputSchema.parse(rawInput);
    return vaultManager.searchInspirations(input);
  });

  registerIpc(IPC_CHANNELS.boards.list, devServerUrl, () => vaultManager.listBoards());

  registerIpc(IPC_CHANNELS.boards.upsert, devServerUrl, (_event, rawInput) => {
    const input = UpsertBoardInputSchema.parse(rawInput);
    return vaultManager.upsertBoard(input);
  });

  registerIpc(IPC_CHANNELS.boards.delete, devServerUrl, (_event, rawInput) => {
    const { slug } = DeleteBoardInputSchema.parse(rawInput);
    return vaultManager.deleteBoard(slug);
  });

  registerIpc(IPC_CHANNELS.tastes.list, devServerUrl, () => vaultManager.listTastes());

  registerIpc(IPC_CHANNELS.tastes.get, devServerUrl, (_event, rawInput) => {
    const { slug } = GetTasteInputSchema.parse(rawInput);
    return vaultManager.getTaste(slug);
  });

  registerIpc(IPC_CHANNELS.tastes.upsert, devServerUrl, (_event, rawInput) => {
    const input = UpsertTasteInputSchema.parse(rawInput);
    return vaultManager.upsertTaste(input);
  });

  registerIpc(IPC_CHANNELS.tastes.delete, devServerUrl, (_event, rawInput) => {
    const { slug } = DeleteTasteInputSchema.parse(rawInput);
    return vaultManager.deleteTaste(slug);
  });

  registerIpc(IPC_CHANNELS.components.list, devServerUrl, () => vaultManager.listComponents());

  registerIpc(IPC_CHANNELS.components.get, devServerUrl, (_event, rawInput) => {
    const { slug } = GetComponentInputSchema.parse(rawInput);
    return vaultManager.getComponent(slug);
  });

  registerIpc(IPC_CHANNELS.components.upsert, devServerUrl, (_event, rawInput) => {
    const input = UpsertComponentInputSchema.parse(rawInput);
    return vaultManager.upsertComponent(input);
  });

  registerIpc(IPC_CHANNELS.components.delete, devServerUrl, (_event, rawInput) => {
    const { slug } = DeleteComponentInputSchema.parse(rawInput);
    return vaultManager.deleteComponent(slug);
  });

  registerIpc(IPC_CHANNELS.secrets.getAiKeyStatus, devServerUrl, (_event, rawInput) => {
    const { provider } = GetAiKeyStatusInputSchema.parse(rawInput);
    return secretStore.getAiKeyStatus(provider);
  });

  registerIpc(IPC_CHANNELS.secrets.setAiApiKey, devServerUrl, (_event, rawInput) => {
    const { provider, apiKey } = SetAiApiKeyInputSchema.parse(rawInput);
    return secretStore.setAiApiKey(provider, apiKey);
  });

  registerIpc(IPC_CHANNELS.secrets.deleteAiApiKey, devServerUrl, (_event, rawInput) => {
    const { provider } = DeleteAiApiKeyInputSchema.parse(rawInput);
    return secretStore.deleteAiApiKey(provider);
  });
}
