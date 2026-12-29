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
  ApplyComponentAiProposalInputSchema,
  ApplyTasteAiProposalInputSchema,
  type AppThemePreference,
  type AppThemeState,
  AuthOpenExternalInputSchema,
  AuthStorageGetInputSchema,
  AuthStorageRegisterSessionRevocationInputSchema,
  AuthStorageRemoveInputSchema,
  AuthStorageRemoveSessionIfMatchesInputSchema,
  AuthStorageSetInputSchema,
  BatchUpdateInspirationDimensionsInputSchema,
  BowerError,
  CancelAiJobInputSchema,
  CatalogGetDetailInputSchema,
  CatalogGetMediaInputSchema,
  CatalogRefreshInputSchema,
  CatalogTouchInputSchema,
  ClearDemoBoardInputSchema,
  CompileComponentPreviewInputSchema,
  CreateBoardInputSchema,
  DeleteAiApiKeyInputSchema,
  DeleteBoardInputSchema,
  DeleteComponentInputSchema,
  DeleteInspirationInputSchema,
  DeleteTasteInputSchema,
  deriveTasteTokens,
  ExportComponentBundleInputSchema,
  type ExtensionBridgeStatus,
  evaluateAuthStorageRemovalWithParent,
  FilterInspirationsByColorInputSchema,
  GetAiKeyStatusInputSchema,
  GetComponentInputSchema,
  GetInspirationInputSchema,
  GetTasteInputSchema,
  hasAuthSessionRemovalCriteria,
  ImportImageInputSchema,
  ImportMediaInputSchema,
  InspirationListPageInputSchema,
  IPC_CHANNELS,
  type IpcResult,
  ListAiJobsInputSchema,
  ListInspirationsQuerySchema,
  normalizeBowerPlatform,
  normalizeHttpOrigin,
  OfficialViewBoundsSchema,
  OfficialViewLoadInputSchema,
  OfficialViewNavigateHashInputSchema,
  OfficialViewOpenExternalInputSchema,
  OfficialViewSetHostStateInputSchema,
  OpenExternalInputSchema,
  OpenVaultInputSchema,
  type PerfDiagnostics,
  RestoreDemoBoardInputSchema,
  renderTasteCssVariables,
  resolveAppThemeState,
  SearchInspirationsInputSchema,
  SetAiApiKeyInputSchema,
  SetAppThemeInputSchema,
  SetExtensionBridgePortInputSchema,
  StartComponentRefineInputSchema,
  StartComponentReplicationInputSchema,
  StartImageAnalysisInputSchema,
  StartTasteDistillationInputSchema,
  TrashInspirationInputSchema,
  UpdateAiSettingsInputSchema,
  UpdateBoardInputSchema,
  UpdateInspirationInputSchema,
  UpsertBoardInputSchema,
  UpsertComponentInputSchema,
  UpsertTasteInputSchema,
  type VaultSessionRef,
} from "@bower/shared";
import {
  app,
  type BrowserWindow,
  dialog,
  type IpcMainInvokeEvent,
  ipcMain,
  nativeTheme,
  shell,
} from "electron";
import { ZodError } from "zod";
import { type AiJobManager, buildComponentAiReplication } from "./ai-job-manager.js";
import {
  OAuthFlowError,
  type OAuthLoopbackManager,
  resolveAllowedAuthExternalUrl,
} from "./auth-oauth.js";
import {
  type AuthStorage,
  validateAuthSessionStorageKey,
  validateAuthStorageKey,
  validateAuthStorageValue,
} from "./auth-storage.js";
import type { DesktopStartupState } from "./bootstrap.js";
import type { BridgeCredentialsStore } from "./bridge-credentials.js";
import type { CatalogService } from "./catalog-service.js";
import { exportComponentBundle } from "./component-export.js";
import type { ExtensionBridgeServer } from "./extension-bridge.js";
import { defaultVideoPosterExtractor } from "./media-probe.js";
import type { OfficialEffectsViewController } from "./official-view.js";
import type { MainPerfTracker } from "./perf-diagnostics.js";
import { PreviewCompiler, resolveSandboxAssetsDir } from "./preview-compiler.js";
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
  perfTracker?: MainPerfTracker,
): void {
  ipcMain.handle(channel, async (event, ...args): Promise<IpcResult<T>> => {
    try {
      assertTrustedIpcEvent(event, getMainWindow, allowedEntry);
      const data = await handler(event, ...args);
      perfTracker?.recordIpcCall(channel, data);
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
  previewCompiler?: PreviewCompiler;
  waitForBootstrap?: () => Promise<unknown>;
  waitForExtensionBridge?: () => Promise<unknown>;
  perfTracker?: MainPerfTracker;
  authStorage?: AuthStorage;
  oauthManager?: OAuthLoopbackManager;
  configuredSupabaseOrigin?: string | null;
  onThemeUpdated?: (state: AppThemeState) => void;
  catalogService?: CatalogService;
  officialEffectsViewController?: OfficialEffectsViewController;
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
    previewCompiler,
    waitForBootstrap,
    waitForExtensionBridge,
    perfTracker,
    authStorage,
    oauthManager,
    configuredSupabaseOrigin,
    onThemeUpdated,
    catalogService,
    officialEffectsViewController,
  } = deps;

  const requireOfficialView = (): OfficialEffectsViewController => {
    if (!officialEffectsViewController) {
      throw new BowerError("OFFICIAL_VIEW_UNAVAILABLE", "Official effects view is not initialized");
    }
    return officialEffectsViewController;
  };

  const requireCatalogService = (): CatalogService => {
    if (!catalogService) {
      throw new BowerError("CATALOG_UNAVAILABLE", "Catalog cache service is not initialized");
    }
    return catalogService;
  };

  let fallbackAiSettings: AiSettings = AiSettingsSchema.parse({});
  const fallbackAiConfigMutex = new AsyncMutex();
  let fallbackBridgePort = DEFAULT_BRIDGE_PORT;
  let fallbackTheme: AppThemePreference = "dark";
  const activePreviewCompiler =
    previewCompiler ??
    new PreviewCompiler({
      vaultManager,
      assetsDir: resolveSandboxAssetsDir(),
    });

  const registerTrackedIpc = <T>(
    channel: string,
    handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<T> | T,
  ): void => {
    registerIpc(channel, getMainWindow, allowedEntry, handler, perfTracker);
  };

  const ensureBootstrapped = async (): Promise<void> => {
    if (waitForBootstrap) {
      await waitForBootstrap();
    }
  };

  const ensureExtensionBridgeReady = async (): Promise<void> => {
    if (waitForExtensionBridge) {
      await waitForExtensionBridge();
    }
  };

  const assertActiveVaultSession = (session: VaultSessionRef, channel: string): void => {
    const status = vaultManager.getStatus();
    if (!status.isOpen || !status.vaultInstanceKey) {
      throw new BowerError("VAULT_NOT_OPEN", `A Vault must be open for ${channel}`);
    }
    if (
      status.vaultInstanceKey !== session.vaultInstanceKey ||
      status.vaultEpoch !== session.vaultEpoch
    ) {
      throw new BowerError("VAULT_TARGET_MISMATCH", "IPC session does not match the active Vault", {
        channel,
        expectedVaultInstanceKey: session.vaultInstanceKey,
        expectedVaultEpoch: session.vaultEpoch,
        actualVaultInstanceKey: status.vaultInstanceKey,
        actualVaultEpoch: status.vaultEpoch,
      });
    }
  };

  const getSystemDarkMode = (): boolean => Boolean(nativeTheme?.shouldUseDarkColors);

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

  registerTrackedIpc(IPC_CHANNELS.app.getInfo, () => ({
    name: app.getName(),
    version: app.getVersion(),
    platform: normalizeBowerPlatform(process.platform),
    arch: process.arch,
    electronVersion: process.versions.electron ?? "unknown",
    nodeVersion: process.versions.node,
    isPackaged: app.isPackaged,
  }));

  registerTrackedIpc(IPC_CHANNELS.app.openExternal, async (_event, rawInput) => {
    const parsed = OpenExternalInputSchema.parse(rawInput);
    await shell.openExternal(parsed.url);
  });

  registerTrackedIpc(IPC_CHANNELS.app.getZoomFactor, () => {
    const win = getMainWindow();
    if (!win || win.isDestroyed()) return 1;
    const factor = win.webContents.getZoomFactor();
    return Number.isFinite(factor) && factor > 0 ? factor : 1;
  });

  registerTrackedIpc(IPC_CHANNELS.app.signalDeepLinkReady, (event) => {
    deepLinkRouter?.markHandshakeReady(event.sender);
  });

  registerTrackedIpc(IPC_CHANNELS.app.getTheme, async (): Promise<AppThemeState> => {
    const theme = settingsStore ? await settingsStore.getTheme() : fallbackTheme;
    return resolveAppThemeState(theme, getSystemDarkMode());
  });

  registerTrackedIpc(
    IPC_CHANNELS.app.setTheme,
    async (_event, rawInput): Promise<AppThemeState> => {
      const normalizedInput = typeof rawInput === "string" ? { theme: rawInput } : rawInput;
      const parsed = SetAppThemeInputSchema.parse(normalizedInput);
      let savedTheme: AppThemePreference;
      if (settingsStore) {
        savedTheme = await settingsStore.setTheme(parsed.theme);
      } else {
        fallbackTheme = parsed.theme;
        savedTheme = parsed.theme;
      }
      if (nativeTheme) {
        nativeTheme.themeSource = savedTheme;
      }
      const nextState = resolveAppThemeState(savedTheme, getSystemDarkMode());
      const win = getMainWindow();
      if (win && !win.isDestroyed() && typeof win.setBackgroundColor === "function") {
        win.setBackgroundColor(nextState.backgroundColor);
      }
      onThemeUpdated?.(nextState);
      return nextState;
    },
  );

  registerTrackedIpc(IPC_CHANNELS.app.getPerfDiagnostics, (): PerfDiagnostics => {
    const lruStats = vaultManager.getThumbCacheStats();
    if (perfTracker) {
      return perfTracker.getDiagnostics(lruStats);
    }
    return {
      whenReadyMs: null,
      windowCreatedMs: null,
      readyToShowMs: null,
      didFinishLoadMs: null,
      hits: 0,
      misses: 0,
      hitP95Ms: 0,
      coldStart: {
        processStartTimeMs: Date.now(),
        whenReadyMs: null,
        windowCreatedMs: null,
        readyToShowMs: null,
        didFinishLoadMs: null,
        vaultReadyMs: null,
      },
      media: {
        hits: 0,
        misses: 0,
        notModifiedCount: 0,
        hitP95Ms: 0,
        lruSize: lruStats.lruSize,
        lruCapacity: lruStats.lruCapacity,
      },
      ipc: {
        totalCalls: 0,
        totalBytes: 0,
        channels: [],
      },
    };
  });

  registerTrackedIpc(IPC_CHANNELS.vault.getStatus, async () => {
    await ensureBootstrapped();
    return vaultManager.getStatus();
  });

  registerTrackedIpc(IPC_CHANNELS.vault.getStartupState, async () => {
    await ensureBootstrapped();
    return startupState.getState(vaultManager);
  });

  registerTrackedIpc(IPC_CHANNELS.vault.openVault, async (_event, rawInput) => {
    await ensureBootstrapped();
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
  });

  registerTrackedIpc(IPC_CHANNELS.vault.selectVaultDirectory, async () => {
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

  registerTrackedIpc(IPC_CHANNELS.vault.openVaultDirectory, async () => {
    await ensureBootstrapped();
    const status = vaultManager.getStatus();
    if (!status.isOpen || !status.vaultDir) {
      throw new BowerError("VAULT_NOT_OPEN", "A Vault must be open to open its directory");
    }
    if (typeof shell.openPath === "function") {
      const errorMessage = await shell.openPath(status.vaultDir);
      if (errorMessage) {
        throw new BowerError("INTERNAL_ERROR", errorMessage, { vaultDir: status.vaultDir });
      }
    }
  });

  registerTrackedIpc(IPC_CHANNELS.vault.rebuildIndex, async () => {
    await ensureBootstrapped();
    return vaultManager.rebuildIndex();
  });
  registerTrackedIpc(IPC_CHANNELS.vault.clearDemoBoard, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = ClearDemoBoardInputSchema.parse(rawInput);
    return vaultManager.clearDemoBoard(input);
  });
  registerTrackedIpc(IPC_CHANNELS.vault.restoreDemoBoard, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = RestoreDemoBoardInputSchema.parse(rawInput);
    const demoImages = loadDemoImages ? await loadDemoImages() : undefined;
    return vaultManager.restoreDemoBoard(input, demoImages ? { demoImages } : undefined);
  });

  registerTrackedIpc(IPC_CHANNELS.inspirations.list, async (_event, rawQuery) => {
    await ensureBootstrapped();
    const query = rawQuery === undefined ? undefined : ListInspirationsQuerySchema.parse(rawQuery);
    return vaultManager.listInspirations(query);
  });

  registerTrackedIpc(IPC_CHANNELS.inspirations.listPage, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input =
      rawInput === undefined ? undefined : InspirationListPageInputSchema.parse(rawInput);
    return vaultManager.listInspirationsPage(input);
  });

  registerTrackedIpc(IPC_CHANNELS.inspirations.get, async (_event, rawInput) => {
    await ensureBootstrapped();
    const { id } = GetInspirationInputSchema.parse(rawInput);
    return vaultManager.getInspiration(id);
  });

  registerTrackedIpc(IPC_CHANNELS.inspirations.importImage, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = ImportImageInputSchema.parse(rawInput);
    return vaultManager.importImage(input);
  });

  registerTrackedIpc(IPC_CHANNELS.inspirations.importMedia, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = ImportMediaInputSchema.parse(rawInput);
    vaultManager.setVideoPosterExtractor(defaultVideoPosterExtractor);
    return vaultManager.importMedia(input);
  });

  registerTrackedIpc(IPC_CHANNELS.inspirations.update, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = UpdateInspirationInputSchema.parse(rawInput);
    return vaultManager.updateInspiration(input);
  });

  registerTrackedIpc(IPC_CHANNELS.inspirations.delete, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = DeleteInspirationInputSchema.parse(rawInput);
    return vaultManager.deleteInspiration(input);
  });

  registerTrackedIpc(IPC_CHANNELS.inspirations.trash, async (_event, rawInput) => {
    await ensureBootstrapped();
    const { id } = TrashInspirationInputSchema.parse(rawInput);
    return vaultManager.trashInspiration(id);
  });

  registerTrackedIpc(IPC_CHANNELS.inspirations.restore, async (_event, rawInput) => {
    await ensureBootstrapped();
    const { id } = TrashInspirationInputSchema.parse(rawInput);
    return vaultManager.restoreInspiration(id);
  });

  registerTrackedIpc(IPC_CHANNELS.inspirations.emptyTrash, async () => {
    await ensureBootstrapped();
    return vaultManager.emptyTrash();
  });

  registerTrackedIpc(IPC_CHANNELS.inspirations.search, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = SearchInspirationsInputSchema.parse(rawInput);
    return vaultManager.searchInspirations(input);
  });

  registerTrackedIpc(IPC_CHANNELS.inspirations.filterByColor, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = FilterInspirationsByColorInputSchema.parse(rawInput);
    return vaultManager.filterInspirationsByColor(input);
  });

  registerTrackedIpc(IPC_CHANNELS.inspirations.batchUpdateDimensions, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = BatchUpdateInspirationDimensionsInputSchema.parse(rawInput);
    return vaultManager.batchUpdateInspirationDimensions(input);
  });

  registerTrackedIpc(IPC_CHANNELS.boards.list, async () => {
    await ensureBootstrapped();
    return vaultManager.listBoards();
  });

  registerTrackedIpc(IPC_CHANNELS.boards.create, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = CreateBoardInputSchema.parse(rawInput);
    return vaultManager.createBoard(input);
  });

  registerTrackedIpc(IPC_CHANNELS.boards.update, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = UpdateBoardInputSchema.parse(rawInput);
    return vaultManager.updateBoard(input);
  });

  registerTrackedIpc(IPC_CHANNELS.boards.upsert, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = UpsertBoardInputSchema.parse(rawInput);
    return vaultManager.upsertBoard(input);
  });

  registerTrackedIpc(IPC_CHANNELS.boards.delete, async (_event, rawInput) => {
    await ensureBootstrapped();
    const { slug } = DeleteBoardInputSchema.parse(rawInput);
    return vaultManager.deleteBoard(slug);
  });

  registerTrackedIpc(IPC_CHANNELS.tastes.list, async () => {
    await ensureBootstrapped();
    return vaultManager.listTastes();
  });

  registerTrackedIpc(IPC_CHANNELS.tastes.get, async (_event, rawInput) => {
    await ensureBootstrapped();
    const { slug } = GetTasteInputSchema.parse(rawInput);
    return vaultManager.getTaste(slug);
  });

  registerTrackedIpc(IPC_CHANNELS.tastes.upsert, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = UpsertTasteInputSchema.parse(rawInput);
    if (!input.session) {
      throw new BowerError("VALIDATION_ERROR", "Vault session is required for tastes.upsert");
    }
    return vaultManager.upsertTaste(input);
  });

  registerTrackedIpc(IPC_CHANNELS.tastes.delete, async (_event, rawInput) => {
    await ensureBootstrapped();
    const { slug } = DeleteTasteInputSchema.parse(rawInput);
    return vaultManager.deleteTaste(slug);
  });

  registerTrackedIpc(IPC_CHANNELS.tastes.applyAiProposal, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = ApplyTasteAiProposalInputSchema.parse(rawInput);
    return vaultManager.applyTasteAiProposal(input);
  });

  const isFatalComponentReadError = (error: unknown): boolean =>
    BowerError.isBowerError(error) &&
    (error.code === "VAULT_TARGET_MISMATCH" ||
      error.code === "VAULT_NOT_OPEN" ||
      error.code === "VAULT_CONFLICT_DETECTED" ||
      error.code === "VAULT_RECOVERY_REQUIRED");

  registerTrackedIpc(IPC_CHANNELS.components.list, async () => {
    await ensureBootstrapped();
    const originSession = vaultManager.getSessionRef();
    const listed = vaultManager.listComponents();
    assertActiveVaultSession(originSession, IPC_CHANNELS.components.list);
    const missing = listed.filter((item) => !item.instanceUid?.trim());
    if (missing.length === 0) {
      return listed;
    }
    for (const item of missing) {
      assertActiveVaultSession(originSession, IPC_CHANNELS.components.list);
      try {
        await vaultManager.ensureEntityInstanceUid("component", item.slug, {
          session: originSession,
        });
      } catch (error) {
        if (isFatalComponentReadError(error)) {
          throw error;
        }
        assertActiveVaultSession(originSession, IPC_CHANNELS.components.list);
      }
    }
    assertActiveVaultSession(originSession, IPC_CHANNELS.components.list);
    const refreshed = vaultManager.listComponents();
    assertActiveVaultSession(originSession, IPC_CHANNELS.components.list);
    return refreshed;
  });

  registerTrackedIpc(IPC_CHANNELS.components.get, async (_event, rawInput) => {
    await ensureBootstrapped();
    const { slug } = GetComponentInputSchema.parse(rawInput);
    const originSession = vaultManager.getSessionRef();
    const detail = await vaultManager.getComponent(slug, { session: originSession });
    assertActiveVaultSession(originSession, IPC_CHANNELS.components.get);
    if (!detail || detail.meta.instanceUid?.trim()) {
      return detail;
    }
    try {
      const { entity } = await vaultManager.ensureEntityInstanceUid("component", slug, {
        session: originSession,
      });
      assertActiveVaultSession(originSession, IPC_CHANNELS.components.get);
      return entity;
    } catch (error) {
      if (isFatalComponentReadError(error)) {
        throw error;
      }
      assertActiveVaultSession(originSession, IPC_CHANNELS.components.get);
      return detail;
    }
  });

  registerTrackedIpc(IPC_CHANNELS.components.upsert, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = UpsertComponentInputSchema.parse(rawInput);
    if (!input.session) {
      throw new BowerError("VALIDATION_ERROR", "Vault session is required for components.upsert");
    }
    assertActiveVaultSession(input.session, IPC_CHANNELS.components.upsert);
    if (!input.createOnly) {
      if (input.expectedVersion === undefined || input.expectedInstanceUid === undefined) {
        throw new BowerError(
          "VALIDATION_ERROR",
          "Component saves require expectedVersion and expectedInstanceUid (or createOnly)",
        );
      }
    }
    const { session, createOnly, expectedVersion, expectedInstanceUid, ...baseInput } = input;
    return vaultManager.upsertComponent({
      ...baseInput,
      session,
      ...(createOnly !== undefined ? { createOnly } : {}),
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      ...(expectedInstanceUid !== undefined ? { expectedInstanceUid } : {}),
    });
  });

  registerTrackedIpc(IPC_CHANNELS.components.delete, async (_event, rawInput) => {
    await ensureBootstrapped();
    const { slug } = DeleteComponentInputSchema.parse(rawInput);
    return vaultManager.deleteComponent(slug);
  });

  registerTrackedIpc(IPC_CHANNELS.components.compilePreview, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = CompileComponentPreviewInputSchema.parse(rawInput);
    if (!input.session) {
      throw new BowerError(
        "VALIDATION_ERROR",
        "Vault session is required for components.compilePreview",
      );
    }
    const requestSession: VaultSessionRef = {
      vaultInstanceKey: input.session.vaultInstanceKey,
      vaultEpoch: input.session.vaultEpoch,
    };
    const compileChannel = IPC_CHANNELS.components.compilePreview;
    assertActiveVaultSession(requestSession, compileChannel);
    let source = input.code;
    let runtimeDeps = input.runtimeDeps;
    let previewParams = input.previewParams;
    let tasteSlug = input.tasteSlug;
    if (input.slug) {
      const detail = await vaultManager.getComponent(input.slug);
      assertActiveVaultSession(requestSession, compileChannel);
      if (!detail) {
        throw new BowerError("COMPONENT_NOT_FOUND", `Component not found: ${input.slug}`, {
          slug: input.slug,
        });
      }
      source = source ?? detail.code;
      runtimeDeps = runtimeDeps ?? detail.meta.runtimeDeps;
      previewParams = previewParams ?? detail.meta.previewParams;
      tasteSlug = tasteSlug ?? detail.meta.tasteSlug;
    }
    if (!source) {
      throw new BowerError("VALIDATION_ERROR", "Either slug or code must be provided");
    }
    let tokens = deriveTasteTokens({}).tokens;
    if (tasteSlug) {
      const taste = await vaultManager.getTaste(tasteSlug);
      assertActiveVaultSession(requestSession, compileChannel);
      if (taste) {
        tokens = taste.tokens;
      }
    }
    assertActiveVaultSession(requestSession, compileChannel);
    return activePreviewCompiler.compile({
      session: requestSession,
      source,
      runtimeDeps,
      previewParams,
      tasteTokensCss: renderTasteCssVariables(tokens),
      hostTheme: input.hostTheme,
      forceRecompile: input.forceRecompile,
    });
  });

  registerTrackedIpc(IPC_CHANNELS.components.applyAiProposal, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = ApplyComponentAiProposalInputSchema.parse(rawInput);
    if (!aiJobManager) {
      throw new BowerError("AI_NOT_CONFIGURED", "AI job runner is unavailable");
    }
    assertActiveVaultSession(input.session, IPC_CHANNELS.components.applyAiProposal);
    const resolved = aiJobManager.getComponentProposalForApply(input.proposalId);
    if (
      resolved.record.vaultInstanceKey !== input.session.vaultInstanceKey ||
      resolved.record.vaultEpoch !== input.session.vaultEpoch
    ) {
      throw new BowerError(
        "VAULT_TARGET_MISMATCH",
        "AI proposal belongs to a different Vault session",
        {
          expectedVaultInstanceKey: input.session.vaultInstanceKey,
          expectedVaultEpoch: input.session.vaultEpoch,
          actualVaultInstanceKey: resolved.record.vaultInstanceKey,
          actualVaultEpoch: resolved.record.vaultEpoch,
        },
      );
    }
    const frozenSlug = resolved.record.targetIdOrSlug;
    const frozenInstanceUid = resolved.record.targetInstanceUid;
    const frozenVersion = resolved.record.targetBaseVersion;
    const targetExisted = resolved.context.targetExisted;
    if (input.slug !== undefined && input.slug !== frozenSlug) {
      throw new BowerError(
        "VALIDATION_ERROR",
        "AI proposal target slug is bound to the original job target",
        {
          proposalId: input.proposalId,
          expectedSlug: frozenSlug,
          receivedSlug: input.slug,
        },
      );
    }
    if (
      input.expectedInstanceUid !== undefined &&
      input.expectedInstanceUid !== frozenInstanceUid
    ) {
      throw new BowerError(
        "ENTITY_INSTANCE_MISMATCH",
        `Component "${frozenSlug}" instanceUid mismatch`,
        {
          slug: frozenSlug,
          expectedInstanceUid: input.expectedInstanceUid,
          actualInstanceUid: frozenInstanceUid,
        },
      );
    }
    if (input.expectedVersion !== undefined) {
      if (
        !targetExisted ||
        frozenVersion === undefined ||
        input.expectedVersion !== frozenVersion
      ) {
        throw new BowerError("VERSION_CONFLICT", `Component "${frozenSlug}" version conflict`, {
          slug: frozenSlug,
          expectedVersion: input.expectedVersion,
          actualVersion: frozenVersion ?? null,
        });
      }
    }
    if (aiJobManager.isComponentProposalApplied(input.proposalId)) {
      throw new BowerError(
        "VERSION_CONFLICT",
        `AI proposal has already been applied: ${input.proposalId}`,
        { proposalId: input.proposalId, slug: frozenSlug },
      );
    }
    const aiReplication = buildComponentAiReplication({
      record: resolved.record,
      context: resolved.context,
    });
    const detail = await vaultManager.applyComponentAiProposal({
      session: input.session,
      slug: frozenSlug,
      mode: targetExisted ? "update" : "create",
      expectedInstanceUid: frozenInstanceUid,
      ...(targetExisted && frozenVersion !== undefined ? { expectedVersion: frozenVersion } : {}),
      proposal: resolved.proposal,
      ...(resolved.context.tasteSlug ? { tasteSlug: resolved.context.tasteSlug } : {}),
      aiReplication,
      sourceInspirationIds: resolved.record.sourceInspirationIds,
      jobId: resolved.record.jobId,
    });
    aiJobManager.markComponentProposalApplied(input.proposalId);
    return detail;
  });

  registerTrackedIpc(IPC_CHANNELS.components.exportBundle, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = ExportComponentBundleInputSchema.parse(rawInput);
    assertActiveVaultSession(input.session, IPC_CHANNELS.components.exportBundle);
    const protectedDirs = [...collectProtectedDirs()];
    if (typeof app.getPath === "function") {
      try {
        const userDataDir = app.getPath("userData");
        if (typeof userDataDir === "string" && userDataDir.length > 0) {
          protectedDirs.push(userDataDir);
        }
      } catch {
        // Ignore unavailable userData path in restricted test environments.
      }
    }
    return exportComponentBundle({
      vaultManager,
      previewCompiler: activePreviewCompiler,
      request: {
        session: input.session,
        slug: input.slug,
        ...(input.targetDir !== undefined ? { targetDir: input.targetDir } : {}),
      },
      protectedDirs,
      selectDirectory: async () => {
        const win = getMainWindow();
        const options = {
          title: "选择静态预览包导出目录",
          properties: ["openDirectory", "createDirectory"] as Array<
            "openDirectory" | "createDirectory"
          >,
        };
        const result = win
          ? await dialog.showOpenDialog(win, options)
          : await dialog.showOpenDialog(options);
        if (result.canceled) {
          return null;
        }
        return result.filePaths[0] ?? null;
      },
    });
  });

  registerTrackedIpc(IPC_CHANNELS.secrets.getAiKeyStatus, async (_event, rawInput) => {
    await ensureBootstrapped();
    const { provider } = GetAiKeyStatusInputSchema.parse(rawInput);
    return secretStore.getAiKeyStatus(provider);
  });

  registerTrackedIpc(IPC_CHANNELS.secrets.setAiApiKey, async (_event, rawInput) => {
    await ensureBootstrapped();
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
  });

  registerTrackedIpc(IPC_CHANNELS.secrets.deleteAiApiKey, async (_event, rawInput) => {
    await ensureBootstrapped();
    assertVaultOpenForSecretMutation(vaultManager);
    const { provider } = DeleteAiApiKeyInputSchema.parse(rawInput);
    return secretStore.deleteAiApiKey(provider);
  });

  registerTrackedIpc(IPC_CHANNELS.ai.getSettings, () => {
    if (settingsStore) {
      return settingsStore.getAiSettings();
    }
    return fallbackAiSettings;
  });

  registerTrackedIpc(IPC_CHANNELS.ai.updateSettings, async (_event, rawInput) => {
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
  });

  registerTrackedIpc(IPC_CHANNELS.ai.startImageAnalysis, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = StartImageAnalysisInputSchema.parse(rawInput);
    if (!aiJobManager) {
      throw new BowerError("AI_NOT_CONFIGURED", "AI job runner is unavailable");
    }
    return aiJobManager.startImageAnalysis(input);
  });

  registerTrackedIpc(IPC_CHANNELS.ai.startTasteDistillation, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = StartTasteDistillationInputSchema.parse(rawInput);
    if (!aiJobManager) {
      throw new BowerError("AI_NOT_CONFIGURED", "AI job runner is unavailable");
    }
    return aiJobManager.startTasteDistillation(input);
  });

  registerTrackedIpc(IPC_CHANNELS.ai.startComponentReplication, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = StartComponentReplicationInputSchema.parse(rawInput);
    if (!aiJobManager) {
      throw new BowerError("AI_NOT_CONFIGURED", "AI job runner is unavailable");
    }
    return aiJobManager.startComponentReplication(input);
  });

  registerTrackedIpc(IPC_CHANNELS.ai.startComponentRefine, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = StartComponentRefineInputSchema.parse(rawInput);
    if (!aiJobManager) {
      throw new BowerError("AI_NOT_CONFIGURED", "AI job runner is unavailable");
    }
    return aiJobManager.startComponentRefine(input);
  });

  registerTrackedIpc(IPC_CHANNELS.ai.cancelJob, async (_event, rawInput) => {
    await ensureBootstrapped();
    const { jobId, session } = CancelAiJobInputSchema.parse(rawInput);
    if (!aiJobManager) {
      throw new BowerError("NOT_FOUND", `AI job not found: ${jobId}`);
    }
    if (session) {
      assertActiveVaultSession(session, IPC_CHANNELS.ai.cancelJob);
    }
    return aiJobManager.cancelJob(jobId, session);
  });

  registerTrackedIpc(IPC_CHANNELS.ai.listJobs, async (_event, rawInput) => {
    await ensureBootstrapped();
    const input = rawInput === undefined ? undefined : ListAiJobsInputSchema.parse(rawInput);
    if (!aiJobManager) {
      return [];
    }
    return aiJobManager.listJobs(input);
  });

  registerTrackedIpc(IPC_CHANNELS.extensionBridge.getStatus, async () => {
    await ensureExtensionBridgeReady();
    if (extensionBridge) {
      return extensionBridge.getStatus();
    }
    return getFallbackBridgeStatus();
  });

  registerTrackedIpc(IPC_CHANNELS.extensionBridge.getPairingCode, async () => {
    await ensureExtensionBridgeReady();
    if (!extensionBridge) {
      throw new BowerError("BRIDGE_AUTH_FAILED", "Extension bridge server is not started");
    }
    return extensionBridge.getPairingCode();
  });

  registerTrackedIpc(IPC_CHANNELS.extensionBridge.setPort, async (_event, rawInput) => {
    await ensureExtensionBridgeReady();
    const { port } = SetExtensionBridgePortInputSchema.parse(rawInput);
    if (extensionBridge) {
      return extensionBridge.setPort(port);
    }
    fallbackBridgePort = port;
    return getFallbackBridgeStatus();
  });

  registerTrackedIpc(IPC_CHANNELS.extensionBridge.rotatePairingToken, async () => {
    await ensureExtensionBridgeReady();
    if (!extensionBridge) {
      throw new BowerError("BRIDGE_AUTH_FAILED", "Extension bridge server is not started");
    }
    return extensionBridge.rotatePairingToken();
  });

  const requireAuthStorage = (): AuthStorage => {
    if (!authStorage) {
      throw new BowerError("AUTH_ERROR", "Desktop auth storage is not initialized");
    }
    return authStorage;
  };

  registerTrackedIpc(IPC_CHANNELS.auth.storageGetItem, async (_event, rawInput) => {
    const { key } = AuthStorageGetInputSchema.parse(rawInput);
    const storage = requireAuthStorage();
    try {
      validateAuthStorageKey(key);
      return storage.getItem(key);
    } catch (error) {
      if (error instanceof RangeError) {
        throw new BowerError("VALIDATION_ERROR", error.message);
      }
      throw error;
    }
  });

  registerTrackedIpc(IPC_CHANNELS.auth.storageSetItem, async (_event, rawInput) => {
    const { key, value } = AuthStorageSetInputSchema.parse(rawInput);
    const storage = requireAuthStorage();
    try {
      validateAuthStorageKey(key);
      validateAuthStorageValue(value);
      storage.setItem(key, value);
    } catch (error) {
      if (error instanceof RangeError) {
        throw new BowerError("VALIDATION_ERROR", error.message);
      }
      throw error;
    }
  });

  registerTrackedIpc(IPC_CHANNELS.auth.storageRemoveItem, async (_event, rawInput) => {
    const { key } = AuthStorageRemoveInputSchema.parse(rawInput);
    const storage = requireAuthStorage();
    try {
      validateAuthStorageKey(key);
      storage.removeItem(key);
    } catch (error) {
      if (error instanceof RangeError) {
        throw new BowerError("VALIDATION_ERROR", error.message);
      }
      throw error;
    }
  });

  registerTrackedIpc(IPC_CHANNELS.auth.storageRemoveSessionIfMatches, async (_event, rawInput) => {
    const { key, match } = AuthStorageRemoveSessionIfMatchesInputSchema.parse(rawInput);
    const storage = requireAuthStorage();
    try {
      validateAuthSessionStorageKey(key);
    } catch (error) {
      if (error instanceof RangeError) {
        throw new BowerError("VALIDATION_ERROR", error.message);
      }
      throw error;
    }
    if (!hasAuthSessionRemovalCriteria(match)) {
      throw new BowerError("VALIDATION_ERROR", "Session removal match criteria required");
    }
    // Synchronous compare-and-remove critical section: read, compare and delete must not
    // contain any await, so no other IPC handler or renderer write can interleave here.
    // For the legacy split-user `-user` companion, also read and verify the parent session
    // slot in the same critical section so a concurrently persisted newer login (including a
    // same-user login) can never lose its companion record.
    const raw = storage.getItem(key);
    const isUserCompanion = key.endsWith("-user");
    const parentRaw = isUserCompanion ? storage.getItem(key.slice(0, -"-user".length)) : null;
    const outcome = evaluateAuthStorageRemovalWithParent(key, raw, parentRaw, match);
    if (outcome === "removed") {
      storage.removeItem(key);
      return { removed: true, outcome } as const;
    }
    return { removed: false, outcome } as const;
  });

  registerTrackedIpc(
    IPC_CHANNELS.auth.storageRegisterSessionRevocation,
    async (_event, rawInput) => {
      const { key, match } = AuthStorageRegisterSessionRevocationInputSchema.parse(rawInput);
      const storage = requireAuthStorage();
      try {
        validateAuthSessionStorageKey(key);
      } catch (error) {
        if (error instanceof RangeError) {
          throw new BowerError("VALIDATION_ERROR", error.message);
        }
        throw error;
      }
      if (!hasAuthSessionRemovalCriteria(match)) {
        throw new BowerError("VALIDATION_ERROR", "Session removal match criteria required");
      }
      // Register the revoked identity and immediately attempt cleanup in the same
      // synchronous main-process critical section. The storage layer keeps the revocation
      // tombstone so a late canceled session write is never returned or accepted, even
      // across renderer remounts, new SDK clients and encrypted-store restarts.
      try {
        return storage.registerSessionRevocation(key, match);
      } catch (error) {
        if (error instanceof RangeError) {
          throw new BowerError("VALIDATION_ERROR", error.message);
        }
        throw error;
      }
    },
  );

  registerTrackedIpc(IPC_CHANNELS.auth.storageClear, async () => {
    requireAuthStorage().clear();
  });

  registerTrackedIpc(IPC_CHANNELS.auth.storageStatus, async () => requireAuthStorage().status());

  registerTrackedIpc(IPC_CHANNELS.auth.startOAuth, async () => {
    if (!oauthManager) {
      throw new BowerError("AUTH_ERROR", "OAuth manager is not initialized");
    }
    return oauthManager.startOAuthFlow();
  });

  registerTrackedIpc(IPC_CHANNELS.auth.waitOAuthCallback, async () => {
    if (!oauthManager) {
      throw new BowerError("AUTH_ERROR", "OAuth manager is not initialized");
    }
    try {
      return await oauthManager.waitForCallback();
    } catch (error) {
      if (error instanceof OAuthFlowError) {
        throw new BowerError("AUTH_ERROR", error.message, { reason: error.code });
      }
      throw error;
    }
  });

  registerTrackedIpc(IPC_CHANNELS.auth.cancelOAuth, async () => {
    oauthManager?.cancelOAuth();
  });

  registerTrackedIpc(IPC_CHANNELS.auth.openExternalUrl, async (_event, rawInput) => {
    const { url } = AuthOpenExternalInputSchema.parse(rawInput);
    let safeUrl: string;
    try {
      safeUrl = resolveAllowedAuthExternalUrl(url, configuredSupabaseOrigin ?? "");
    } catch (error) {
      throw new BowerError(
        "EXTERNAL_URL_BLOCKED",
        error instanceof Error ? error.message : "External auth URL blocked",
      );
    }
    await shell.openExternal(safeUrl);
  });

  registerTrackedIpc(IPC_CHANNELS.officialView.getStatus, () => requireOfficialView().getStatus());

  registerTrackedIpc(IPC_CHANNELS.officialView.load, async (_event, rawInput) => {
    const input = OfficialViewLoadInputSchema.parse(rawInput);
    return requireOfficialView().load(input);
  });

  registerTrackedIpc(IPC_CHANNELS.officialView.setBounds, async (_event, rawInput) => {
    const bounds = OfficialViewBoundsSchema.parse(rawInput);
    await requireOfficialView().setBounds(bounds);
  });

  registerTrackedIpc(IPC_CHANNELS.officialView.setHostState, async (_event, rawInput) => {
    const input = OfficialViewSetHostStateInputSchema.parse(rawInput);
    await requireOfficialView().setHostState(input);
  });

  registerTrackedIpc(IPC_CHANNELS.officialView.navigateHash, async (_event, rawInput) => {
    const input = OfficialViewNavigateHashInputSchema.parse(rawInput);
    await requireOfficialView().navigateHash(input.slug);
  });

  registerTrackedIpc(IPC_CHANNELS.officialView.retry, async () => requireOfficialView().retry());

  registerTrackedIpc(IPC_CHANNELS.officialView.focus, async () => {
    await requireOfficialView().focus();
  });

  registerTrackedIpc(IPC_CHANNELS.officialView.openExternal, async (_event, rawInput) => {
    const input = OfficialViewOpenExternalInputSchema.parse(rawInput);
    await requireOfficialView().openExternal(input.url);
  });

  registerTrackedIpc(IPC_CHANNELS.officialView.clearSession, async () =>
    requireOfficialView().clearSession(),
  );

  registerTrackedIpc(IPC_CHANNELS.catalog.getStatus, async () => {
    const catalog = requireCatalogService();
    await catalog.initialize();
    return catalog.getStatus();
  });

  registerTrackedIpc(IPC_CHANNELS.catalog.refresh, async (_event, rawInput) => {
    const input = CatalogRefreshInputSchema.parse(rawInput ?? {});
    return requireCatalogService().refresh(input);
  });

  registerTrackedIpc(IPC_CHANNELS.catalog.touch, async (_event, rawInput) => {
    const input = CatalogTouchInputSchema.parse(rawInput);
    return requireCatalogService().touch(input.source);
  });

  registerTrackedIpc(IPC_CHANNELS.catalog.getDetail, async (_event, rawInput) => {
    const input = CatalogGetDetailInputSchema.parse(rawInput);
    return requireCatalogService().getDetail(input.slug);
  });

  registerTrackedIpc(IPC_CHANNELS.catalog.getMedia, async (_event, rawInput) => {
    const input = CatalogGetMediaInputSchema.parse(rawInput);
    return requireCatalogService().getMedia(input.slug, input.kind);
  });
}
