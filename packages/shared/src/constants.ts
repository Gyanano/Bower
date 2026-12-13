import { assertSha256Hex } from "./validation.js";

export const BOWER_DEEP_LINK_SCHEME = "bower";
export const BOWER_MEDIA_SCHEME = "bower-media";

export const DESIGN_MD_DERIVED_START =
  "<!-- bower:derived:start (auto-generated from tokens.json — do not edit above end marker) -->";
export const DESIGN_MD_DERIVED_END = "<!-- bower:derived:end -->";

/** Supported AI providers in Bower v3 (strictly capped to 2). */
export const AI_PROVIDER_IDS = ["openai-compatible", "gemini"] as const;

/** Typed IPC channel directory shared between Electron main and preload. */
export const IPC_CHANNELS = {
  app: {
    getInfo: "bower:app:getInfo",
    openExternal: "bower:app:openExternal",
    deepLink: "bower:app:deepLink",
  },
  vault: {
    getStatus: "bower:vault:getStatus",
    getStartupState: "bower:vault:getStartupState",
    openVault: "bower:vault:openVault",
    selectVaultDirectory: "bower:vault:selectVaultDirectory",
    rebuildIndex: "bower:vault:rebuildIndex",
    clearDemoBoard: "bower:vault:clearDemoBoard",
  },
  inspirations: {
    list: "bower:inspirations:list",
    get: "bower:inspirations:get",
    importImage: "bower:inspirations:importImage",
    update: "bower:inspirations:update",
    delete: "bower:inspirations:delete",
    search: "bower:inspirations:search",
  },
  boards: {
    list: "bower:boards:list",
    upsert: "bower:boards:upsert",
    delete: "bower:boards:delete",
  },
  tastes: {
    list: "bower:tastes:list",
    get: "bower:tastes:get",
    upsert: "bower:tastes:upsert",
    delete: "bower:tastes:delete",
  },
  components: {
    list: "bower:components:list",
    get: "bower:components:get",
    upsert: "bower:components:upsert",
    delete: "bower:components:delete",
  },
  secrets: {
    getAiKeyStatus: "bower:secrets:getAiKeyStatus",
    setAiApiKey: "bower:secrets:setAiApiKey",
    deleteAiApiKey: "bower:secrets:deleteAiApiKey",
  },
} as const;

export function buildMediaBlobUrl(sha256: string): string {
  const safeHex = assertSha256Hex(sha256, "blobSha256");
  return `${BOWER_MEDIA_SCHEME}://blob/${safeHex}`;
}

export function buildMediaThumbUrl(sha256: string): string {
  const safeHex = assertSha256Hex(sha256, "thumbSha256");
  return `${BOWER_MEDIA_SCHEME}://thumb/${safeHex}`;
}
