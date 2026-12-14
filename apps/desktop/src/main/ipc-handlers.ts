import {
  AsyncMutex,
  assertSafeOpenAiCompatibleEndpoint,
  type EncryptedFileSecretStore,
  GEMINI_ALLOWED_ORIGIN,
  normalizePathForComparison,
  resolveCanonicalPath,
  type StarterDemoImagesMap,
  type VaultManager,
} from "@bower/core";
import {
  type AiSettings,
  AiSettingsSchema,
  ApplyTasteAiProposalInputSchema,
  BatchUpdateInspirationDimensionsInputSchema,
  BowerError,
  CancelAiJobInputSchema,
  ClearDemoBoardInputSchema,
  DeleteAiApiKeyInputSchema,
  DeleteBoardInputSchema,
  DeleteComponentInputSchema,
  DeleteInspirationInputSchema,
  DeleteTasteInputSchema,
  type ExtensionBridgeStatus,
  FilterInspirationsByColorInputSchema,
  GetAiKeyStatusInputSchema,
  GetComponentInputSchema,
  GetInspirationInputSchema,
  GetTasteInputSchema,
  ImportImageInputSchema,
  IPC_CHANNELS,
  type IpcResult,
  ListAiJobsInputSchema,
  ListInspirationsQuerySchema,
  normalizeBowerPlatform,
  normalizeHttpOrigin,
  OpenExternalInputSchema,
  OpenVaultInputSchema,
  RestoreDemoBoardInputSchema,
  SearchInspirationsInputSchema,
  SetAiApiKeyInputSchema,
  SetExtensionBridgePortInputSchema,
  StartImageAnalysisInputSchema,
  StartTasteDistillationInputSchema,
  UpdateAiSettingsInputSchema,
  UpdateInspirationInputSchema,
  UpsertBoardInputSchema,
  UpsertComponentInputSchema,
  UpsertTasteInputSchema,
} from "@bower/shared";
import { app, type BrowserWindow, dialog, type IpcMainInvokeEvent, ipcMain, shell } from "electron";
import { ZodError } from "zod";
import type { AiJobManager } from "./ai-job-manager.js";
import type { DesktopStartupState } from "./bootstrap.js";
import type { BridgeCredentialsStore } from "./bridge-credentials.js";
import type { ExtensionBridgeServer } from "./extension-bridge.js";
import type { DeepLinkRouter } from "./protocol.js";
import type { AiKeyOriginBindingStore } from "./safe-storage.js";
import { type AllowedRendererEntry, assertTrustedIpcEvent } from "./security.js";
import { type AppSettingsStore, DEFAULT_BRIDGE_PORT } from "./settings-store.js";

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
  getMainWindow: () => BrowserWindow | null,
  allowedEntry: AllowedRendererEntry,
  handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<T> | T,
): void {
  ipcMain.handle(channel, async (event, ...args): Promise<IpcResult<T>> => {
    try {
      assertTrustedIpcEvent(event, getMainWindow, allowedEntry);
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

function normalizeVaultDirForCompare(dir: string): string {
  try {
    return normalizePathForComparison(resolveCanonicalPath(dir));
  } catch {
    return normalizePathForComparison(dir);
  }
}

function assertVaultOpenForSecretMutation(vaultManager: VaultManager): void {
  const status = vaultManager.getStatus();
  if (!status.isOpen || !status.vaultDir) {
    throw new BowerError(
      "VAULT_NOT_OPEN",
      "A valid Vault must be open before modifying AI credentials",
    );
  }
}

export function registerIpcHandlers(deps: {
  vaultManager: VaultManager;
  secretStore: EncryptedFileSecretStore;
  startupState: DesktopStartupState;
  getMainWindow: () => BrowserWindow | null;
  allowedEntry: AllowedRendererEntry;
  deepLinkRouter?: DeepLinkRouter;
  settingsStore?: AppSettingsStore;
  aiKeyOriginStore?: AiKeyOriginBindingStore;
  bridgeCredentialsStore?: BridgeCredentialsStore;
  aiJobManager?: AiJobManager;
  extensionBridge?: ExtensionBridgeServer;
  loadDemoImages?: () => Promise<StarterDemoImagesMap>;
}): void {
  const {
    vaultManager,
    secretStore,
    startupState,
    getMainWindow,
    allowedEntry,
    deepLinkRouter,
    settingsStore,
    aiKeyOriginStore,
    bridgeCredentialsStore,
    aiJobManager,
    extensionBridge,
    loadDemoImages,
  } = deps;

  let fallbackAiSettings: AiSettings = AiSettingsSchema.parse({});
  const fallbackAiConfigMutex = new AsyncMutex();
  let fallbackBridgePort = DEFAULT_BRIDGE_PORT;

  const getFallbackBridgeStatus = (): ExtensionBridgeStatus => ({
    running: false,
    host: "127.0.0.1",
    port: fallbackBridgePort,
    serverId: "00000000-0000-4000-8000-000000000000",
    activeClientCount: 0,
    vaultOpen: vaultManager.getStatus().isOpen,
    lastClipAt: null,
    lastError: null,
  });

  const collectProtectedDirs = (): string[] => [
    secretStore.credentialsDir,
    ...(settingsStore ? [settingsStore.userDataDir] : []),
    ...(bridgeCredentialsStore ? [bridgeCredentialsStore.credentialsDir] : []),
    ...(aiKeyOriginStore ? [aiKeyOriginStore.credentialsDir] : []),
  ];

  const prepareVaultGuards = (candidateVaultDir: string): (() => void) => {
    const applyFns = [
      secretStore.prepareVaultDirGuard(candidateVaultDir),
      settingsStore?.prepareVaultDirGuard(candidateVaultDir),
      aiKeyOriginStore?.prepareVaultDirGuard(candidateVaultDir),
      bridgeCredentialsStore?.prepareVaultDirGuard(candidateVaultDir),
    ];
    return () => {
      for (const apply of applyFns) {
        apply?.();
      }
    };
  };

  registerIpc(IPC_CHANNELS.app.getInfo, getMainWindow, allowedEntry, () => ({
    name: app.getName(),
    version: app.getVersion(),
    platform: normalizeBowerPlatform(process.platform),
    arch: process.arch,
    electronVersion: process.versions.electron ?? "unknown",
    nodeVersion: process.versions.node,
    isPackaged: app.isPackaged,
  }));

  registerIpc(
    IPC_CHANNELS.app.openExternal,
    getMainWindow,
    allowedEntry,
    async (_event, rawInput) => {
      const parsed = OpenExternalInputSchema.parse(rawInput);
      await shell.openExternal(parsed.url);
    },
  );

  registerIpc(IPC_CHANNELS.app.signalDeepLinkReady, getMainWindow, allowedEntry, (event) => {
    deepLinkRouter?.markHandshakeReady(event.sender);
  });

  registerIpc(IPC_CHANNELS.vault.getStatus, getMainWindow, allowedEntry, () =>
    vaultManager.getStatus(),
  );

  registerIpc(IPC_CHANNELS.vault.getStartupState, getMainWindow, allowedEntry, () =>
    startupState.getState(vaultManager),
  );

  registerIpc(
    IPC_CHANNELS.vault.openVault,
    getMainWindow,
    allowedEntry,
    async (_event, rawInput) => {
      const input = OpenVaultInputSchema.parse(rawInput);
      try {
        const demoImages = loadDemoImages ? await loadDemoImages() : undefined;
        const status = await vaultManager.open(input.vaultDir, {
          createIfMissing: input.createIfMissing,
          name: input.name,
          credentialsDir: secretStore.credentialsDir,
          forbiddenDirs: collectProtectedDirs(),
          seedStarterDemo: true,
          demoImages,
          onBeforeCommit: prepareVaultGuards,
        });
        startupState.clearError();
        return status;
      } catch (err) {
        let isVaultOpen = false;
        try {
          isVaultOpen = vaultManager.getStatus().isOpen;
        } catch {
          isVaultOpen = false;
        }
        const currentErr = startupState.getError();
        if (!isVaultOpen && currentErr) {
          const sameVault =
            normalizeVaultDirForCompare(input.vaultDir) ===
            normalizeVaultDirForCompare(currentErr.vaultDir);
          if (sameVault) {
            const bowerErr = toBowerError(err);
            startupState.setError({
              vaultDir: currentErr.vaultDir,
              code: bowerErr.code,
              message: bowerErr.message,
            });
          }
        }
        throw err;
      }
    },
  );

  registerIpc(IPC_CHANNELS.vault.selectVaultDirectory, getMainWindow, allowedEntry, async () => {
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

  registerIpc(IPC_CHANNELS.vault.rebuildIndex, getMainWindow, allowedEntry, () =>
    vaultManager.rebuildIndex(),
  );
  registerIpc(
    IPC_CHANNELS.vault.clearDemoBoard,
    getMainWindow,
    allowedEntry,
    (_event, rawInput) => {
      const input = ClearDemoBoardInputSchema.parse(rawInput);
      return vaultManager.clearDemoBoard(input);
    },
  );
  registerIpc(
    IPC_CHANNELS.vault.restoreDemoBoard,
    getMainWindow,
    allowedEntry,
    async (_event, rawInput) => {
      const input = RestoreDemoBoardInputSchema.parse(rawInput);
      const demoImages = loadDemoImages ? await loadDemoImages() : undefined;
      return vaultManager.restoreDemoBoard(input, demoImages ? { demoImages } : undefined);
    },
  );

  registerIpc(IPC_CHANNELS.inspirations.list, getMainWindow, allowedEntry, (_event, rawQuery) => {
    const query = rawQuery === undefined ? undefined : ListInspirationsQuerySchema.parse(rawQuery);
    return vaultManager.listInspirations(query);
  });

  registerIpc(IPC_CHANNELS.inspirations.get, getMainWindow, allowedEntry, (_event, rawInput) => {
    const { id } = GetInspirationInputSchema.parse(rawInput);
    return vaultManager.getInspiration(id);
  });

  registerIpc(
    IPC_CHANNELS.inspirations.importImage,
    getMainWindow,
    allowedEntry,
    (_event, rawInput) => {
      const input = ImportImageInputSchema.parse(rawInput);
      return vaultManager.importImage(input);
    },
  );

  registerIpc(IPC_CHANNELS.inspirations.update, getMainWindow, allowedEntry, (_event, rawInput) => {
    const input = UpdateInspirationInputSchema.parse(rawInput);
    return vaultManager.updateInspiration(input);
  });

  registerIpc(IPC_CHANNELS.inspirations.delete, getMainWindow, allowedEntry, (_event, rawInput) => {
    const input = DeleteInspirationInputSchema.parse(rawInput);
    return vaultManager.deleteInspiration(input);
  });

  registerIpc(IPC_CHANNELS.inspirations.search, getMainWindow, allowedEntry, (_event, rawInput) => {
    const input = SearchInspirationsInputSchema.parse(rawInput);
    return vaultManager.searchInspirations(input);
  });

  registerIpc(
    IPC_CHANNELS.inspirations.filterByColor,
    getMainWindow,
    allowedEntry,
    (_event, rawInput) => {
      const input = FilterInspirationsByColorInputSchema.parse(rawInput);
      return vaultManager.filterInspirationsByColor(input);
    },
  );

  registerIpc(
    IPC_CHANNELS.inspirations.batchUpdateDimensions,
    getMainWindow,
    allowedEntry,
    (_event, rawInput) => {
      const input = BatchUpdateInspirationDimensionsInputSchema.parse(rawInput);
      return vaultManager.batchUpdateInspirationDimensions(input);
    },
  );

  registerIpc(IPC_CHANNELS.boards.list, getMainWindow, allowedEntry, () =>
    vaultManager.listBoards(),
  );

  registerIpc(IPC_CHANNELS.boards.upsert, getMainWindow, allowedEntry, (_event, rawInput) => {
    const input = UpsertBoardInputSchema.parse(rawInput);
    return vaultManager.upsertBoard(input);
  });

  registerIpc(IPC_CHANNELS.boards.delete, getMainWindow, allowedEntry, (_event, rawInput) => {
    const { slug } = DeleteBoardInputSchema.parse(rawInput);
    return vaultManager.deleteBoard(slug);
  });

  registerIpc(IPC_CHANNELS.tastes.list, getMainWindow, allowedEntry, () =>
    vaultManager.listTastes(),
  );

  registerIpc(IPC_CHANNELS.tastes.get, getMainWindow, allowedEntry, (_event, rawInput) => {
    const { slug } = GetTasteInputSchema.parse(rawInput);
    return vaultManager.getTaste(slug);
  });

  registerIpc(IPC_CHANNELS.tastes.upsert, getMainWindow, allowedEntry, (_event, rawInput) => {
    const input = UpsertTasteInputSchema.parse(rawInput);
    if (!input.session) {
      throw new BowerError("VALIDATION_ERROR", "Vault session is required for tastes.upsert");
    }
    return vaultManager.upsertTaste(input);
  });

  registerIpc(IPC_CHANNELS.tastes.delete, getMainWindow, allowedEntry, (_event, rawInput) => {
    const { slug } = DeleteTasteInputSchema.parse(rawInput);
    return vaultManager.deleteTaste(slug);
  });

  registerIpc(
    IPC_CHANNELS.tastes.applyAiProposal,
    getMainWindow,
    allowedEntry,
    (_event, rawInput) => {
      const input = ApplyTasteAiProposalInputSchema.parse(rawInput);
      return vaultManager.applyTasteAiProposal(input);
    },
  );

  registerIpc(IPC_CHANNELS.components.list, getMainWindow, allowedEntry, () =>
    vaultManager.listComponents(),
  );

  registerIpc(IPC_CHANNELS.components.get, getMainWindow, allowedEntry, (_event, rawInput) => {
    const { slug } = GetComponentInputSchema.parse(rawInput);
    return vaultManager.getComponent(slug);
  });

  registerIpc(IPC_CHANNELS.components.upsert, getMainWindow, allowedEntry, (_event, rawInput) => {
    const input = UpsertComponentInputSchema.parse(rawInput);
    return vaultManager.upsertComponent(input);
  });

  registerIpc(IPC_CHANNELS.components.delete, getMainWindow, allowedEntry, (_event, rawInput) => {
    const { slug } = DeleteComponentInputSchema.parse(rawInput);
    return vaultManager.deleteComponent(slug);
  });

  registerIpc(
    IPC_CHANNELS.secrets.getAiKeyStatus,
    getMainWindow,
    allowedEntry,
    (_event, rawInput) => {
      const { provider } = GetAiKeyStatusInputSchema.parse(rawInput);
      return secretStore.getAiKeyStatus(provider);
    },
  );

  registerIpc(
    IPC_CHANNELS.secrets.setAiApiKey,
    getMainWindow,
    allowedEntry,
    async (_event, rawInput) => {
      assertVaultOpenForSecretMutation(vaultManager);
      const { provider, apiKey, expectedOrigin } = SetAiApiKeyInputSchema.parse(rawInput);
      const normalizedExpectedOrigin = normalizeHttpOrigin(expectedOrigin);

      const bindWithActiveConfig = async (aiSettings: AiSettings) => {
        const effectiveOrigin =
          provider === "gemini"
            ? GEMINI_ALLOWED_ORIGIN
            : assertSafeOpenAiCompatibleEndpoint(aiSettings.openaiCompatible.baseUrl, {
                allowLocalLoopback: aiSettings.openaiCompatible.allowLocalLoopback,
              }).origin;

        if (normalizedExpectedOrigin !== effectiveOrigin) {
          throw new BowerError(
            "AI_ENDPOINT_ORIGIN_CHANGED",
            `Expected origin ${normalizedExpectedOrigin} does not match persisted endpoint origin ${effectiveOrigin}`,
            {
              provider,
              expectedOrigin: normalizedExpectedOrigin,
              effectiveOrigin,
            },
          );
        }

        return secretStore.setAiApiKey(provider, apiKey, {
          boundOrigin: effectiveOrigin,
        });
      };

      if (settingsStore) {
        return settingsStore.runWithAiConfigLock(bindWithActiveConfig);
      }
      return fallbackAiConfigMutex.runExclusive(() => bindWithActiveConfig(fallbackAiSettings));
    },
  );

  registerIpc(
    IPC_CHANNELS.secrets.deleteAiApiKey,
    getMainWindow,
    allowedEntry,
    async (_event, rawInput) => {
      assertVaultOpenForSecretMutation(vaultManager);
      const { provider } = DeleteAiApiKeyInputSchema.parse(rawInput);
      return secretStore.deleteAiApiKey(provider);
    },
  );

  registerIpc(IPC_CHANNELS.ai.getSettings, getMainWindow, allowedEntry, () => {
    if (settingsStore) {
      return settingsStore.getAiSettings();
    }
    return fallbackAiSettings;
  });

  registerIpc(
    IPC_CHANNELS.ai.updateSettings,
    getMainWindow,
    allowedEntry,
    async (_event, rawInput) => {
      const input = UpdateAiSettingsInputSchema.parse(rawInput);
      if (!settingsStore) {
        return fallbackAiConfigMutex.runExclusive(() => {
          const next = AiSettingsSchema.parse({
            activeProvider: input.activeProvider ?? fallbackAiSettings.activeProvider,
            openaiCompatible: {
              ...fallbackAiSettings.openaiCompatible,
              ...input.openaiCompatible,
            },
            gemini: {
              ...fallbackAiSettings.gemini,
              ...input.gemini,
            },
          });
          assertSafeOpenAiCompatibleEndpoint(next.openaiCompatible.baseUrl, {
            allowLocalLoopback: next.openaiCompatible.allowLocalLoopback,
          });
          fallbackAiSettings = next;
          return fallbackAiSettings;
        });
      }

      return settingsStore.updateAiSettings(input);
    },
  );

  registerIpc(
    IPC_CHANNELS.ai.startImageAnalysis,
    getMainWindow,
    allowedEntry,
    (_event, rawInput) => {
      const input = StartImageAnalysisInputSchema.parse(rawInput);
      if (!aiJobManager) {
        throw new BowerError("AI_NOT_CONFIGURED", "AI job runner is unavailable");
      }
      return aiJobManager.startImageAnalysis(input);
    },
  );

  registerIpc(
    IPC_CHANNELS.ai.startTasteDistillation,
    getMainWindow,
    allowedEntry,
    (_event, rawInput) => {
      const input = StartTasteDistillationInputSchema.parse(rawInput);
      if (!aiJobManager) {
        throw new BowerError("AI_NOT_CONFIGURED", "AI job runner is unavailable");
      }
      return aiJobManager.startTasteDistillation(input);
    },
  );

  registerIpc(IPC_CHANNELS.ai.cancelJob, getMainWindow, allowedEntry, (_event, rawInput) => {
    const { jobId } = CancelAiJobInputSchema.parse(rawInput);
    if (!aiJobManager) {
      throw new BowerError("NOT_FOUND", `AI job not found: ${jobId}`);
    }
    return aiJobManager.cancelJob(jobId);
  });

  registerIpc(IPC_CHANNELS.ai.listJobs, getMainWindow, allowedEntry, (_event, rawInput) => {
    const input = rawInput === undefined ? undefined : ListAiJobsInputSchema.parse(rawInput);
    if (!aiJobManager) {
      return [];
    }
    return aiJobManager.listJobs(input);
  });

  registerIpc(IPC_CHANNELS.extensionBridge.getStatus, getMainWindow, allowedEntry, () => {
    if (extensionBridge) {
      return extensionBridge.getStatus();
    }
    return getFallbackBridgeStatus();
  });

  registerIpc(IPC_CHANNELS.extensionBridge.getPairingCode, getMainWindow, allowedEntry, () => {
    if (!extensionBridge) {
      throw new BowerError("BRIDGE_AUTH_FAILED", "Extension bridge server is not started");
    }
    return extensionBridge.getPairingCode();
  });

  registerIpc(
    IPC_CHANNELS.extensionBridge.setPort,
    getMainWindow,
    allowedEntry,
    (_event, rawInput) => {
      const { port } = SetExtensionBridgePortInputSchema.parse(rawInput);
      if (extensionBridge) {
        return extensionBridge.setPort(port);
      }
      fallbackBridgePort = port;
      return getFallbackBridgeStatus();
    },
  );

  registerIpc(IPC_CHANNELS.extensionBridge.rotatePairingToken, getMainWindow, allowedEntry, () => {
    if (!extensionBridge) {
      throw new BowerError("BRIDGE_AUTH_FAILED", "Extension bridge server is not started");
    }
    return extensionBridge.rotatePairingToken();
  });
}
