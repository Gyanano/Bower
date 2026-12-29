import { BowerError } from "./errors.js";
import { assertSha256Hex } from "./validation.js";

export const BOWER_DEEP_LINK_SCHEME = "bower";
export const BOWER_MEDIA_SCHEME = "bower-media";
export const BOWER_SANDBOX_SCHEME = "bower-sandbox";
export const PREVIEW_SCHEME = BOWER_SANDBOX_SCHEME;

export const SANDBOX_PREVIEW_ASSETS = [
  "index.html",
  "bundle.js",
  "tokens.css",
  "preview-base.css",
] as const;
export type SandboxPreviewAsset = (typeof SANDBOX_PREVIEW_ASSETS)[number];

export const GEMINI_API_ORIGIN = "https://generativelanguage.googleapis.com" as const;

export function normalizeHttpOrigin(rawUrlOrOrigin: string): string {
  const trimmed = rawUrlOrOrigin.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BowerError(
      "VALIDATION_ERROR",
      `Malformed HTTP(S) endpoint URL or origin: ${trimmed}`,
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new BowerError(
      "VALIDATION_ERROR",
      `Unsupported AI endpoint protocol: ${parsed.protocol}`,
    );
  }
  return parsed.origin;
}

export const DESIGN_MD_DERIVED_START =
  "<!-- bower:derived:start (auto-generated from tokens.json — do not edit above end marker) -->";
export const DESIGN_MD_DERIVED_END = "<!-- bower:derived:end -->";

/** Supported AI providers in Bower v3 (strictly capped to 2). */
export const AI_PROVIDER_IDS = ["openai-compatible", "gemini"] as const;

/** Supported thumbnail widths in pixels. */
export const THUMB_SIZES = [96, 240, 480, 960] as const;
export type ThumbSize = (typeof THUMB_SIZES)[number];
export const DEFAULT_THUMB_SIZE: ThumbSize = 480;
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
export const MAX_IMAGE_BASE64_CHARS = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 64;
export const MAX_GIF_BYTES = MAX_IMAGE_BYTES;
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;
export const MAX_VIDEO_DURATION_MS = 60_000;
export const MAX_VIDEO_EDGE = 3840;
export const VIDEO_PROBE_TIMEOUT_MS = 8_000;
export const MAX_COMPONENT_SOURCE_CHARS = 64 * 1024;
export const MAX_COMPONENT_BUNDLE_BYTES = 1_572_864;
export const COMPONENT_COMPILE_TIMEOUT_MS = 5_000;

export const COMPONENT_RUNTIME_DEPENDENCIES = [
  "react",
  "react-dom",
  "lucide-react",
  "motion",
] as const;

export function isThumbSize(value: unknown): value is ThumbSize {
  return value === 96 || value === 240 || value === 480 || value === 960;
}

export const APP_THEME_BACKGROUND_COLORS = {
  light: "#F8F5EF",
  dark: "#09090B",
} as const;

/** Typed IPC channel directory shared between Electron main and preload. */
export const IPC_CHANNELS = {
  app: {
    getInfo: "bower:app:getInfo",
    openExternal: "bower:app:openExternal",
    deepLink: "bower:app:deepLink",
    signalDeepLinkReady: "bower:app:signalDeepLinkReady",
    getTheme: "bower:app:get-theme",
    setTheme: "bower:app:set-theme",
    getZoomFactor: "bower:app:get-zoom-factor",
    getPerfDiagnostics: "bower:app:get-perf-diagnostics",
  },
  events: {
    vaultEvent: "bower:events:vaultEvent",
  },
  vault: {
    getStatus: "bower:vault:getStatus",
    getStartupState: "bower:vault:getStartupState",
    openVault: "bower:vault:openVault",
    selectVaultDirectory: "bower:vault:selectVaultDirectory",
    openVaultDirectory: "bower:vault:openVaultDirectory",
    rebuildIndex: "bower:vault:rebuildIndex",
    clearDemoBoard: "bower:vault:clearDemoBoard",
    restoreDemoBoard: "bower:vault:restoreDemoBoard",
  },
  inspirations: {
    list: "bower:inspirations:list",
    listPage: "bower:inspirations:list-page",
    get: "bower:inspirations:get",
    importImage: "bower:inspirations:importImage",
    importMedia: "bower:inspirations:importMedia",
    update: "bower:inspirations:update",
    delete: "bower:inspirations:delete",
    search: "bower:inspirations:search",
    filterByColor: "bower:inspirations:filterByColor",
    batchUpdateDimensions: "bower:inspirations:batchUpdateDimensions",
    trash: "bower:inspirations:trash",
    restore: "bower:inspirations:restore",
    emptyTrash: "bower:inspirations:emptyTrash",
  },
  boards: {
    list: "bower:boards:list",
    create: "bower:boards:create",
    update: "bower:boards:update",
    upsert: "bower:boards:upsert",
    delete: "bower:boards:delete",
  },
  tastes: {
    list: "bower:tastes:list",
    get: "bower:tastes:get",
    upsert: "bower:tastes:upsert",
    delete: "bower:tastes:delete",
    applyAiProposal: "bower:tastes:applyAiProposal",
  },
  components: {
    list: "bower:components:list",
    get: "bower:components:get",
    upsert: "bower:components:upsert",
    delete: "bower:components:delete",
    compilePreview: "bower:components:compilePreview",
    applyAiProposal: "bower:components:applyAiProposal",
    exportBundle: "bower:components:exportBundle",
  },
  secrets: {
    getAiKeyStatus: "bower:secrets:getAiKeyStatus",
    setAiApiKey: "bower:secrets:setAiApiKey",
    deleteAiApiKey: "bower:secrets:deleteAiApiKey",
  },
  ai: {
    getSettings: "bower:ai:getSettings",
    updateSettings: "bower:ai:updateSettings",
    startImageAnalysis: "bower:ai:startImageAnalysis",
    startTasteDistillation: "bower:ai:startTasteDistillation",
    startComponentReplication: "bower:ai:startComponentReplication",
    startComponentRefine: "bower:ai:startComponentRefine",
    cancelJob: "bower:ai:cancelJob",
    listJobs: "bower:ai:listJobs",
  },
  extensionBridge: {
    getStatus: "bower:extensionBridge:getStatus",
    getPairingCode: "bower:extensionBridge:getPairingCode",
    setPort: "bower:extensionBridge:setPort",
    rotatePairingToken: "bower:extensionBridge:rotatePairingToken",
  },
  auth: {
    storageGetItem: "bower:auth:storageGetItem",
    storageSetItem: "bower:auth:storageSetItem",
    storageRemoveItem: "bower:auth:storageRemoveItem",
    storageRemoveSessionIfMatches: "bower:auth:storageRemoveSessionIfMatches",
    storageRegisterSessionRevocation: "bower:auth:storageRegisterSessionRevocation",
    storageClear: "bower:auth:storageClear",
    storageStatus: "bower:auth:storageStatus",
    startOAuth: "bower:auth:startOAuth",
    waitOAuthCallback: "bower:auth:waitOAuthCallback",
    cancelOAuth: "bower:auth:cancelOAuth",
    openExternalUrl: "bower:auth:openExternalUrl",
  },
  officialView: {
    getStatus: "bower:officialView:getStatus",
    load: "bower:officialView:load",
    setBounds: "bower:officialView:setBounds",
    setHostState: "bower:officialView:setHostState",
    navigateHash: "bower:officialView:navigateHash",
    retry: "bower:officialView:retry",
    focus: "bower:officialView:focus",
    openExternal: "bower:officialView:openExternal",
    clearSession: "bower:officialView:clearSession",
    stateChanged: "bower:officialView:stateChanged",
    paletteRequested: "bower:officialView:paletteRequested",
    externalLink: "bower:officialView:externalLink",
  },
  catalog: {
    getStatus: "bower:catalog:getStatus",
    refresh: "bower:catalog:refresh",
    touch: "bower:catalog:touch",
    getDetail: "bower:catalog:getDetail",
    getMedia: "bower:catalog:getMedia",
    statusChanged: "bower:catalog:statusChanged",
  },
} as const;

const MEDIA_SESSION_KEY_REGEX = /^[1-9][0-9]*-[0-9a-f]{12}$/;

/**
 * Formats the per-session cache-buster token (`<vaultEpoch>-<vaultInstanceKey[0..12]>`)
 * used to isolate Chromium immutable media caches across Vault instances and epochs.
 */
export function formatMediaSessionKey(session: {
  vaultEpoch: number;
  vaultInstanceKey: string;
}): string {
  if (!Number.isInteger(session.vaultEpoch) || session.vaultEpoch < 1) {
    throw new BowerError(
      "VALIDATION_ERROR",
      `Invalid media session epoch: ${String(session.vaultEpoch)}`,
    );
  }
  const normalizedKey = session.vaultInstanceKey.trim();
  if (!/^[0-9a-f]{12,}$/.test(normalizedKey)) {
    throw new BowerError(
      "VALIDATION_ERROR",
      "Invalid media session vaultInstanceKey: expected lowercase hex digest",
    );
  }
  return `${session.vaultEpoch}-${normalizedKey.slice(0, 12)}`;
}

function appendMediaSessionQuery(baseUrl: string, sessionKey?: string): string {
  if (sessionKey === undefined) {
    return baseUrl;
  }
  const trimmed = sessionKey.trim();
  if (!trimmed) {
    return baseUrl;
  }
  if (!MEDIA_SESSION_KEY_REGEX.test(trimmed)) {
    throw new BowerError("VALIDATION_ERROR", `Invalid media session key: ${trimmed}`);
  }
  return `${baseUrl}?v=${trimmed}`;
}

export function buildBlobUrl(sha256: string, sessionKey?: string): string {
  const safeHex = assertSha256Hex(sha256, "blobSha256");
  return appendMediaSessionQuery(`${BOWER_MEDIA_SCHEME}://blob/${safeHex}`, sessionKey);
}

export function buildMediaBlobUrl(sha256: string, sessionKey?: string): string {
  return buildBlobUrl(sha256, sessionKey);
}

const MEDIA_PROBE_TOKEN_REGEX = /^[0-9a-f]{32,128}$/;

export function buildMediaProbeUrl(
  sha256: string,
  sessionKey?: string,
  probeToken?: string,
): string {
  const base = buildMediaBlobUrl(sha256, sessionKey);
  if (probeToken === undefined) {
    return base;
  }
  const trimmed = probeToken.trim();
  if (!MEDIA_PROBE_TOKEN_REGEX.test(trimmed)) {
    throw new BowerError("VALIDATION_ERROR", "Invalid media probe token");
  }
  const separator = base.includes("?") ? "&" : "?";
  return `${base}${separator}probeToken=${trimmed}`;
}

export function buildThumbUrl(sha256: string, size?: ThumbSize, sessionKey?: string): string {
  const safeHex = assertSha256Hex(sha256, "thumbSha256");
  if (size !== undefined && !isThumbSize(size)) {
    throw new BowerError("VALIDATION_ERROR", `Unsupported thumbnail size: ${String(size)}`, {
      size,
      supportedSizes: THUMB_SIZES,
    });
  }
  const baseUrl =
    size === undefined || size === DEFAULT_THUMB_SIZE
      ? `${BOWER_MEDIA_SCHEME}://thumb/${safeHex}`
      : `${BOWER_MEDIA_SCHEME}://thumb/${safeHex}/${size}`;
  return appendMediaSessionQuery(baseUrl, sessionKey);
}

export function buildMediaThumbUrl(sha256: string, size?: ThumbSize, sessionKey?: string): string {
  return buildThumbUrl(sha256, size, sessionKey);
}

export function isSandboxPreviewAsset(value: unknown): value is SandboxPreviewAsset {
  return typeof value === "string" && (SANDBOX_PREVIEW_ASSETS as readonly string[]).includes(value);
}

export function buildSandboxPreviewUrl(
  cacheKey: string,
  asset: SandboxPreviewAsset = "index.html",
): string {
  const safeKey = assertSha256Hex(cacheKey, "previewCacheKey");
  if (!isSandboxPreviewAsset(asset)) {
    throw new BowerError(
      "VALIDATION_ERROR",
      `Unsupported sandbox preview asset: ${String(asset)}`,
      {
        asset,
        supportedAssets: SANDBOX_PREVIEW_ASSETS,
      },
    );
  }
  return `${BOWER_SANDBOX_SCHEME}://preview/${safeKey}/${asset}`;
}
