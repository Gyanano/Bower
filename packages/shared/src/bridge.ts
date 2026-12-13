import type {
  AiKeyStatus,
  AppInfo,
  BoardEntity,
  ClearDemoBoardResult,
  ComponentDetail,
  ComponentMeta,
  DeleteInspirationInput,
  DeleteInspirationResult,
  ImportImageInput,
  ImportImageResult,
  InspirationMeta,
  ListInspirationsQuery,
  OpenVaultInput,
  RebuildIndexResult,
  SearchInspirationsInput,
  SelectVaultDirectoryResult,
  TasteDetail,
  TasteManifest,
  UpdateInspirationInput,
  UpsertBoardInput,
  UpsertComponentInput,
  UpsertTasteInput,
  VaultStartupState,
  VaultStatus,
} from "./ipc-schemas.js";
import type { AiProviderId, BowerDeepLink } from "./schemas.js";

/**
 * Typed desktop host bridge exposed to the renderer on `window.bowerBridge`.
 * Secret APIs never return plaintext credentials to the renderer process.
 */
export interface BowerHostBridge {
  app: {
    getInfo(): Promise<AppInfo>;
    openExternal(url: string): Promise<void>;
    onDeepLink(listener: (link: BowerDeepLink) => void): () => void;
  };
  vault: {
    getStatus(): Promise<VaultStatus>;
    getStartupState(): Promise<VaultStartupState>;
    openVault(input: OpenVaultInput): Promise<VaultStatus>;
    selectVaultDirectory(): Promise<SelectVaultDirectoryResult>;
    rebuildIndex(): Promise<RebuildIndexResult>;
    clearDemoBoard(): Promise<ClearDemoBoardResult>;
  };
  inspirations: {
    list(query?: ListInspirationsQuery): Promise<InspirationMeta[]>;
    get(id: string): Promise<InspirationMeta | null>;
    importImage(input: ImportImageInput): Promise<ImportImageResult>;
    update(input: UpdateInspirationInput): Promise<InspirationMeta>;
    delete(input: DeleteInspirationInput): Promise<DeleteInspirationResult>;
    search(input: SearchInspirationsInput): Promise<InspirationMeta[]>;
  };
  boards: {
    list(): Promise<BoardEntity[]>;
    upsert(input: UpsertBoardInput): Promise<BoardEntity>;
    delete(slug: string): Promise<{ deletedSlug: string }>;
  };
  tastes: {
    list(): Promise<TasteManifest[]>;
    get(slug: string): Promise<TasteDetail | null>;
    upsert(input: UpsertTasteInput): Promise<TasteDetail>;
    delete(slug: string): Promise<{ deletedSlug: string }>;
  };
  components: {
    list(): Promise<ComponentMeta[]>;
    get(slug: string): Promise<ComponentDetail | null>;
    upsert(input: UpsertComponentInput): Promise<ComponentDetail>;
    delete(slug: string): Promise<{ deletedSlug: string }>;
  };
  secrets: {
    getAiKeyStatus(provider: AiProviderId): Promise<AiKeyStatus>;
    setAiApiKey(provider: AiProviderId, apiKey: string): Promise<AiKeyStatus>;
    deleteAiApiKey(provider: AiProviderId): Promise<AiKeyStatus>;
  };
  media: {
    getBlobUrl(sha256: string): string;
    getThumbUrl(sha256: string): string;
  };
}
