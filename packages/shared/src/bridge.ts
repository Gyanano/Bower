import type { AuthSessionRemovalMatch, AuthStorageRemovalResult } from "./auth-session-match.js";
import type {
  CatalogDetailRecord,
  CatalogGetDetailInput,
  CatalogGetMediaInput,
  CatalogMediaResult,
  CatalogRefreshInput,
  CatalogStatus,
  CatalogTouchInput,
} from "./catalog.js";
import type { ThumbSize } from "./constants.js";
import type {
  AiJobRecord,
  AiKeyStatus,
  AiSettings,
  AppInfo,
  ApplyComponentAiProposalInput,
  ApplyComponentAiProposalResult,
  ApplyTasteAiProposalInput,
  AppThemePreference,
  AppThemeState,
  AuthOAuthCallbackResult,
  AuthStartOAuthResult,
  AuthStorageStatus,
  BatchUpdateInspirationDimensionsInput,
  BatchUpdateInspirationDimensionsResult,
  BoardEntity,
  ClearDemoBoardInput,
  ClearDemoBoardResult,
  ColorFilteredInspirationItem,
  CompileComponentPreviewInput,
  CompileComponentPreviewResult,
  ComponentDetail,
  ComponentMeta,
  DeleteInspirationInput,
  DeleteInspirationResult,
  EmptyTrashResult,
  ExportComponentBundleInput,
  ExportComponentBundleResult,
  ExtensionBridgePairingCode,
  ExtensionBridgeStatus,
  FilterInspirationsByColorInput,
  ImportImageInput,
  ImportImageResult,
  ImportMediaInput,
  ImportMediaResult,
  InspirationListPageInput,
  InspirationListPageOutput,
  InspirationMeta,
  ListAiJobsInput,
  ListInspirationsQuery,
  OfficialViewBounds,
  OfficialViewExternalLink,
  OfficialViewLoadInput,
  OfficialViewNavigateHashInput,
  OfficialViewOpenExternalInput,
  OfficialViewSetHostStateInput,
  OfficialViewState,
  OpenVaultInput,
  PerfDiagnostics,
  RebuildIndexResult,
  RestoreDemoBoardInput,
  RestoreDemoBoardResult,
  SearchInspirationsInput,
  SelectVaultDirectoryResult,
  StartComponentRefineInput,
  StartComponentReplicationInput,
  StartImageAnalysisInput,
  StartTasteDistillationInput,
  TasteDetail,
  TasteManifest,
  UpdateAiSettingsInput,
  UpdateInspirationInput,
  UpsertBoardInput,
  UpsertComponentInput,
  UpsertTasteInput,
  VaultEvent,
  VaultStartupState,
  VaultStatus,
} from "./ipc-schemas.js";
import type { AiProviderId, BowerDeepLink, CreateBoardInput, UpdateBoardInput } from "./schemas.js";

/**
 * Typed desktop host bridge exposed to the renderer on `window.bowerBridge`.
 * Secret APIs never return plaintext credentials to the renderer process.
 */
export interface BowerHostBridge {
  app: {
    getInfo(): Promise<AppInfo>;
    openExternal(url: string): Promise<void>;
    onDeepLink(listener: (link: BowerDeepLink) => void): () => void;
    signalDeepLinkReady(): Promise<void>;
    getTheme(): Promise<AppThemeState>;
    setTheme(theme: AppThemePreference): Promise<AppThemeState>;
    getZoomFactor(): Promise<number>;
    getPerfDiagnostics(): Promise<PerfDiagnostics>;
  };
  events: {
    onVaultEvent(listener: (event: VaultEvent) => void): () => void;
  };
  vault: {
    getStatus(): Promise<VaultStatus>;
    getStartupState(): Promise<VaultStartupState>;
    openVault(input: OpenVaultInput): Promise<VaultStatus>;
    selectVaultDirectory(): Promise<SelectVaultDirectoryResult>;
    openVaultDirectory(): Promise<void>;
    rebuildIndex(): Promise<RebuildIndexResult>;
    clearDemoBoard(input: ClearDemoBoardInput): Promise<ClearDemoBoardResult>;
    restoreDemoBoard(input: RestoreDemoBoardInput): Promise<RestoreDemoBoardResult>;
  };
  inspirations: {
    list(query?: ListInspirationsQuery): Promise<InspirationMeta[]>;
    listPage(input?: InspirationListPageInput): Promise<InspirationListPageOutput>;
    get(id: string): Promise<InspirationMeta | null>;
    importImage(input: ImportImageInput): Promise<ImportImageResult>;
    importMedia(input: ImportMediaInput): Promise<ImportMediaResult>;
    update(input: UpdateInspirationInput): Promise<InspirationMeta>;
    delete(input: DeleteInspirationInput): Promise<DeleteInspirationResult>;
    search(input: SearchInspirationsInput): Promise<InspirationMeta[]>;
    filterByColor(input: FilterInspirationsByColorInput): Promise<ColorFilteredInspirationItem[]>;
    batchUpdateDimensions(
      input: BatchUpdateInspirationDimensionsInput,
    ): Promise<BatchUpdateInspirationDimensionsResult>;
    trash(id: string): Promise<InspirationMeta>;
    restore(id: string): Promise<InspirationMeta>;
    emptyTrash(): Promise<EmptyTrashResult>;
  };
  boards: {
    list(): Promise<BoardEntity[]>;
    create(input: CreateBoardInput): Promise<BoardEntity>;
    update(input: UpdateBoardInput): Promise<BoardEntity>;
    upsert(input: UpsertBoardInput): Promise<BoardEntity>;
    delete(slug: string): Promise<{ deletedSlug: string }>;
  };
  tastes: {
    list(): Promise<TasteManifest[]>;
    get(slug: string): Promise<TasteDetail | null>;
    upsert(input: UpsertTasteInput): Promise<TasteDetail>;
    delete(slug: string): Promise<{ deletedSlug: string }>;
    applyAiProposal(input: ApplyTasteAiProposalInput): Promise<TasteDetail>;
  };
  components: {
    list(): Promise<ComponentMeta[]>;
    get(slug: string): Promise<ComponentDetail | null>;
    upsert(input: UpsertComponentInput): Promise<ComponentDetail>;
    delete(slug: string): Promise<{ deletedSlug: string }>;
    compilePreview(input: CompileComponentPreviewInput): Promise<CompileComponentPreviewResult>;
    applyAiProposal(input: ApplyComponentAiProposalInput): Promise<ApplyComponentAiProposalResult>;
    exportBundle(input: ExportComponentBundleInput): Promise<ExportComponentBundleResult>;
  };
  secrets: {
    getAiKeyStatus(provider: AiProviderId): Promise<AiKeyStatus>;
    setAiApiKey(
      provider: AiProviderId,
      apiKey: string,
      expectedOrigin: string,
    ): Promise<AiKeyStatus>;
    deleteAiApiKey(provider: AiProviderId): Promise<AiKeyStatus>;
  };
  ai: {
    getSettings(): Promise<AiSettings>;
    updateSettings(input: UpdateAiSettingsInput): Promise<AiSettings>;
    startImageAnalysis(input: StartImageAnalysisInput): Promise<AiJobRecord>;
    startTasteDistillation(input: StartTasteDistillationInput): Promise<AiJobRecord>;
    startComponentReplication(input: StartComponentReplicationInput): Promise<AiJobRecord>;
    startComponentRefine(input: StartComponentRefineInput): Promise<AiJobRecord>;
    cancelJob(jobId: string): Promise<AiJobRecord>;
    listJobs(input?: ListAiJobsInput): Promise<AiJobRecord[]>;
  };
  extensionBridge: {
    getStatus(): Promise<ExtensionBridgeStatus>;
    getPairingCode(): Promise<ExtensionBridgePairingCode>;
    setPort(port: number): Promise<ExtensionBridgeStatus>;
    rotatePairingToken(): Promise<ExtensionBridgePairingCode>;
  };
  auth: {
    storageGetItem(key: string): Promise<string | null>;
    storageSetItem(key: string, value: string): Promise<void>;
    storageRemoveItem(key: string): Promise<void>;
    storageRemoveSessionIfMatches(
      key: string,
      match: AuthSessionRemovalMatch,
    ): Promise<AuthStorageRemovalResult>;
    storageRegisterSessionRevocation(
      key: string,
      match: AuthSessionRemovalMatch,
    ): Promise<AuthStorageRemovalResult>;
    storageClear(): Promise<void>;
    storageStatus(): Promise<AuthStorageStatus>;
    startOAuth(): Promise<AuthStartOAuthResult>;
    waitOAuthCallback(): Promise<AuthOAuthCallbackResult>;
    cancelOAuth(): Promise<void>;
    openExternalUrl(url: string): Promise<void>;
  };
  media: {
    getBlobUrl(sha256: string, sessionKey?: string): string;
    getThumbUrl(sha256: string, size?: ThumbSize, sessionKey?: string): string;
  };
  officialView: {
    getStatus(): Promise<OfficialViewState>;
    load(input: OfficialViewLoadInput): Promise<OfficialViewState>;
    setBounds(bounds: OfficialViewBounds): Promise<void>;
    setHostState(input: OfficialViewSetHostStateInput): Promise<void>;
    navigateHash(input: OfficialViewNavigateHashInput): Promise<void>;
    retry(): Promise<OfficialViewState>;
    focus(): Promise<void>;
    openExternal(input: OfficialViewOpenExternalInput): Promise<void>;
    clearSession(): Promise<OfficialViewState>;
    onStateChange(listener: (state: OfficialViewState) => void): () => void;
    onPaletteRequested(listener: () => void): () => void;
    onExternalLink(listener: (link: OfficialViewExternalLink) => void): () => void;
  };
  catalog: {
    getStatus(): Promise<CatalogStatus>;
    refresh(input?: CatalogRefreshInput): Promise<CatalogStatus>;
    touch(input: CatalogTouchInput): Promise<CatalogStatus>;
    getDetail(input: CatalogGetDetailInput): Promise<CatalogDetailRecord | null>;
    getMedia(input: CatalogGetMediaInput): Promise<CatalogMediaResult | null>;
    onStatusChange(listener: (status: CatalogStatus) => void): () => void;
  };
}
