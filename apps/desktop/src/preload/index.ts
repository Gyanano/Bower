import {
  type AiProviderId,
  type BowerDeepLink,
  BowerError,
  type BowerHostBridge,
  buildMediaBlobUrl,
  buildThumbUrl,
  IPC_CHANNELS,
  type IpcResult,
  type ThumbSize,
  type VaultEvent,
} from "@bower/shared";
import { contextBridge, type IpcRendererEvent, ipcRenderer, webUtils } from "electron";

async function invokeIpc<T>(channel: string, ...args: unknown[]): Promise<T> {
  const result = (await ipcRenderer.invoke(channel, ...args)) as IpcResult<T>;
  if (!result.ok) {
    throw BowerError.fromPayload(result.error);
  }
  return result.data;
}

const bowerBridge: BowerHostBridge = {
  app: {
    getInfo: () => invokeIpc(IPC_CHANNELS.app.getInfo),
    openExternal: (url) => invokeIpc(IPC_CHANNELS.app.openExternal, { url }),
    onDeepLink: (listener) => {
      const handler = (_event: IpcRendererEvent, link: BowerDeepLink) => {
        listener(link);
      };
      ipcRenderer.on(IPC_CHANNELS.app.deepLink, handler);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.app.deepLink, handler);
      };
    },
    signalDeepLinkReady: () => invokeIpc(IPC_CHANNELS.app.signalDeepLinkReady),
    getTheme: () => invokeIpc(IPC_CHANNELS.app.getTheme),
    setTheme: (theme) => invokeIpc(IPC_CHANNELS.app.setTheme, { theme }),
    getZoomFactor: () => invokeIpc(IPC_CHANNELS.app.getZoomFactor),
    getPerfDiagnostics: () => invokeIpc(IPC_CHANNELS.app.getPerfDiagnostics),
  },
  events: {
    onVaultEvent: (listener) => {
      const handler = (_event: IpcRendererEvent, event: VaultEvent) => {
        listener(event);
      };
      ipcRenderer.on(IPC_CHANNELS.events.vaultEvent, handler);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.events.vaultEvent, handler);
      };
    },
  },
  vault: {
    getStatus: () => invokeIpc(IPC_CHANNELS.vault.getStatus),
    getStartupState: () => invokeIpc(IPC_CHANNELS.vault.getStartupState),
    openVault: (input) => invokeIpc(IPC_CHANNELS.vault.openVault, input),
    selectVaultDirectory: () => invokeIpc(IPC_CHANNELS.vault.selectVaultDirectory),
    openVaultDirectory: () => invokeIpc(IPC_CHANNELS.vault.openVaultDirectory),
    rebuildIndex: () => invokeIpc(IPC_CHANNELS.vault.rebuildIndex),
    clearDemoBoard: (input) => invokeIpc(IPC_CHANNELS.vault.clearDemoBoard, input),
    restoreDemoBoard: (input) => invokeIpc(IPC_CHANNELS.vault.restoreDemoBoard, input),
  },
  inspirations: {
    list: (query) => invokeIpc(IPC_CHANNELS.inspirations.list, query),
    listPage: (input) => invokeIpc(IPC_CHANNELS.inspirations.listPage, input),
    get: (id) => invokeIpc(IPC_CHANNELS.inspirations.get, { id }),
    importImage: (input) => invokeIpc(IPC_CHANNELS.inspirations.importImage, input),
    importMedia: (input) => invokeIpc(IPC_CHANNELS.inspirations.importMedia, input),
    update: (input) => invokeIpc(IPC_CHANNELS.inspirations.update, input),
    delete: (input) => invokeIpc(IPC_CHANNELS.inspirations.delete, input),
    search: (input) => invokeIpc(IPC_CHANNELS.inspirations.search, input),
    filterByColor: (input) => invokeIpc(IPC_CHANNELS.inspirations.filterByColor, input),
    batchUpdateDimensions: (input) =>
      invokeIpc(IPC_CHANNELS.inspirations.batchUpdateDimensions, input),
    trash: (id) => invokeIpc(IPC_CHANNELS.inspirations.trash, { id }),
    restore: (id) => invokeIpc(IPC_CHANNELS.inspirations.restore, { id }),
    emptyTrash: () => invokeIpc(IPC_CHANNELS.inspirations.emptyTrash),
  },
  boards: {
    list: () => invokeIpc(IPC_CHANNELS.boards.list),
    create: (input) => invokeIpc(IPC_CHANNELS.boards.create, input),
    update: (input) => invokeIpc(IPC_CHANNELS.boards.update, input),
    upsert: (input) => invokeIpc(IPC_CHANNELS.boards.upsert, input),
    delete: (slug) => invokeIpc(IPC_CHANNELS.boards.delete, { slug }),
  },
  tastes: {
    list: () => invokeIpc(IPC_CHANNELS.tastes.list),
    get: (slug) => invokeIpc(IPC_CHANNELS.tastes.get, { slug }),
    upsert: (input) => invokeIpc(IPC_CHANNELS.tastes.upsert, input),
    delete: (slug) => invokeIpc(IPC_CHANNELS.tastes.delete, { slug }),
    applyAiProposal: (input) => invokeIpc(IPC_CHANNELS.tastes.applyAiProposal, input),
  },
  components: {
    list: () => invokeIpc(IPC_CHANNELS.components.list),
    get: (slug) => invokeIpc(IPC_CHANNELS.components.get, { slug }),
    upsert: (input) => invokeIpc(IPC_CHANNELS.components.upsert, input),
    delete: (slug) => invokeIpc(IPC_CHANNELS.components.delete, { slug }),
    compilePreview: (input) => invokeIpc(IPC_CHANNELS.components.compilePreview, input),
    applyAiProposal: (input) => invokeIpc(IPC_CHANNELS.components.applyAiProposal, input),
    exportBundle: (input) => invokeIpc(IPC_CHANNELS.components.exportBundle, input),
  },
  secrets: {
    getAiKeyStatus: (provider: AiProviderId) =>
      invokeIpc(IPC_CHANNELS.secrets.getAiKeyStatus, { provider }),
    setAiApiKey: (provider: AiProviderId, apiKey: string, expectedOrigin: string) =>
      invokeIpc(IPC_CHANNELS.secrets.setAiApiKey, { provider, apiKey, expectedOrigin }),
    deleteAiApiKey: (provider: AiProviderId) =>
      invokeIpc(IPC_CHANNELS.secrets.deleteAiApiKey, { provider }),
  },
  ai: {
    getSettings: () => invokeIpc(IPC_CHANNELS.ai.getSettings),
    updateSettings: (input) => invokeIpc(IPC_CHANNELS.ai.updateSettings, input),
    startImageAnalysis: (input) => invokeIpc(IPC_CHANNELS.ai.startImageAnalysis, input),
    startTasteDistillation: (input) => invokeIpc(IPC_CHANNELS.ai.startTasteDistillation, input),
    startComponentReplication: (input) =>
      invokeIpc(IPC_CHANNELS.ai.startComponentReplication, input),
    startComponentRefine: (input) => invokeIpc(IPC_CHANNELS.ai.startComponentRefine, input),
    cancelJob: (jobId) => invokeIpc(IPC_CHANNELS.ai.cancelJob, { jobId }),
    listJobs: (input) => invokeIpc(IPC_CHANNELS.ai.listJobs, input),
  },
  extensionBridge: {
    getStatus: () => invokeIpc(IPC_CHANNELS.extensionBridge.getStatus),
    getPairingCode: () => invokeIpc(IPC_CHANNELS.extensionBridge.getPairingCode),
    setPort: (port) => invokeIpc(IPC_CHANNELS.extensionBridge.setPort, { port }),
    rotatePairingToken: () => invokeIpc(IPC_CHANNELS.extensionBridge.rotatePairingToken),
  },
  auth: {
    storageGetItem: (key) => invokeIpc(IPC_CHANNELS.auth.storageGetItem, { key }),
    storageSetItem: (key, value) => invokeIpc(IPC_CHANNELS.auth.storageSetItem, { key, value }),
    storageRemoveItem: (key) => invokeIpc(IPC_CHANNELS.auth.storageRemoveItem, { key }),
    storageRemoveSessionIfMatches: (key, match) =>
      invokeIpc(IPC_CHANNELS.auth.storageRemoveSessionIfMatches, { key, match }),
    storageRegisterSessionRevocation: (key, match) =>
      invokeIpc(IPC_CHANNELS.auth.storageRegisterSessionRevocation, { key, match }),
    storageClear: () => invokeIpc(IPC_CHANNELS.auth.storageClear),
    storageStatus: () => invokeIpc(IPC_CHANNELS.auth.storageStatus),
    startOAuth: () => invokeIpc(IPC_CHANNELS.auth.startOAuth),
    waitOAuthCallback: () => invokeIpc(IPC_CHANNELS.auth.waitOAuthCallback),
    cancelOAuth: () => invokeIpc(IPC_CHANNELS.auth.cancelOAuth),
    openExternalUrl: (url) => invokeIpc(IPC_CHANNELS.auth.openExternalUrl, { url }),
  },
  media: {
    getBlobUrl: (sha256: string, sessionKey?: string) => buildMediaBlobUrl(sha256, sessionKey),
    getThumbUrl: (sha256: string, size?: ThumbSize, sessionKey?: string) =>
      buildThumbUrl(sha256, size, sessionKey),
  },
  officialView: {
    getStatus: () => invokeIpc(IPC_CHANNELS.officialView.getStatus),
    load: (input) => invokeIpc(IPC_CHANNELS.officialView.load, input),
    setBounds: (bounds) => invokeIpc(IPC_CHANNELS.officialView.setBounds, bounds),
    setHostState: (input) => invokeIpc(IPC_CHANNELS.officialView.setHostState, input),
    navigateHash: (input) => invokeIpc(IPC_CHANNELS.officialView.navigateHash, input),
    retry: () => invokeIpc(IPC_CHANNELS.officialView.retry),
    focus: () => invokeIpc(IPC_CHANNELS.officialView.focus),
    openExternal: (input) => invokeIpc(IPC_CHANNELS.officialView.openExternal, input),
    clearSession: () => invokeIpc(IPC_CHANNELS.officialView.clearSession),
    onStateChange: (listener) => {
      const handler = (_event: IpcRendererEvent, state: Parameters<typeof listener>[0]) => {
        listener(state);
      };
      ipcRenderer.on(IPC_CHANNELS.officialView.stateChanged, handler);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.officialView.stateChanged, handler);
      };
    },
    onPaletteRequested: (listener) => {
      const handler = () => {
        listener();
      };
      ipcRenderer.on(IPC_CHANNELS.officialView.paletteRequested, handler);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.officialView.paletteRequested, handler);
      };
    },
    onExternalLink: (listener) => {
      const handler = (_event: IpcRendererEvent, link: Parameters<typeof listener>[0]) => {
        listener(link);
      };
      ipcRenderer.on(IPC_CHANNELS.officialView.externalLink, handler);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.officialView.externalLink, handler);
      };
    },
  },
  catalog: {
    getStatus: () => invokeIpc(IPC_CHANNELS.catalog.getStatus),
    refresh: (input) => invokeIpc(IPC_CHANNELS.catalog.refresh, input ?? { manual: false }),
    touch: (input) => invokeIpc(IPC_CHANNELS.catalog.touch, input),
    getDetail: (input) => invokeIpc(IPC_CHANNELS.catalog.getDetail, input),
    getMedia: (input) => invokeIpc(IPC_CHANNELS.catalog.getMedia, input),
    onStatusChange: (listener) => {
      const handler = (_event: IpcRendererEvent, status: Parameters<typeof listener>[0]) => {
        listener(status);
      };
      ipcRenderer.on(IPC_CHANNELS.catalog.statusChanged, handler);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.catalog.statusChanged, handler);
      };
    },
  },
};

const bowerBridgeWithFilePaths = {
  ...bowerBridge,
  getPathForFile: (file: File): string => {
    try {
      if (!webUtils || typeof webUtils.getPathForFile !== "function") {
        return "";
      }
      const resolved = webUtils.getPathForFile(file);
      return typeof resolved === "string" ? resolved : "";
    } catch {
      return "";
    }
  },
} as BowerHostBridge & { getPathForFile: (file: File) => string };

contextBridge.exposeInMainWorld("bowerBridge", bowerBridgeWithFilePaths);
