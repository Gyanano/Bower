import {
  BRIDGE_SECRET_REGEX,
  BridgeError,
  DEFAULT_BRIDGE_PORT,
  SAFE_ID_REGEX,
  SHA256_HEX_REGEX,
} from "./protocol.js";

export const STORAGE_KEYS = Object.freeze({
  PAIRING: "bower_bridge_pairing_v1",
  PAIRED_VAULT: "bower_paired_vault_v1",
  BRIDGE_PORT: "bower_bridge_port_v1",
  UI_LANGUAGE: "bower_ui_language_v1",
  UNPAIRED_CONFIRMATION: "bower_unpaired_confirmation_v1",
});

function getLocalArea(chromeApi) {
  const local = chromeApi?.storage?.local;
  if (!local) {
    throw new Error("chrome.storage.local is unavailable");
  }
  return local;
}

function invokeStorage(local, method, arg) {
  const fn = local[method];
  if (typeof fn !== "function") {
    return Promise.reject(new Error(`chrome.storage.local.${method} is unavailable`));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const callback = (result) => {
      if (settled) {
        return;
      }
      settled = true;
      const runtimeError = globalThis.chrome?.runtime?.lastError;
      if (runtimeError) {
        reject(new Error(runtimeError.message || "Storage operation failed"));
        return;
      }
      resolve(result);
    };

    try {
      const maybePromise = arg === undefined ? fn.call(local, callback) : fn.call(local, arg, callback);
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(
          (val) => {
            if (!settled) {
              settled = true;
              resolve(val);
            }
          },
          (err) => {
            if (!settled) {
              settled = true;
              reject(err);
            }
          },
        );
      }
    } catch (err) {
      if (!settled) {
        settled = true;
        reject(err);
      }
    }
  });
}

/**
 * Restricts `chrome.storage.local` to trusted extension contexts (SW + Popup),
 * preventing content script exposure of `bridgeSecret` and `pairedVaultInstanceKey`.
 */
export async function ensureTrustedStorageAccess(chromeApi = globalThis.chrome) {
  const local = chromeApi?.storage?.local;
  if (!local || typeof local.setAccessLevel !== "function") {
    return false;
  }
  try {
    await local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
    return true;
  } catch {
    return false;
  }
}

export async function assertTrustedStorageAccess(chromeApi = globalThis.chrome) {
  if (!(await ensureTrustedStorageAccess(chromeApi))) {
    throw new BridgeError(
      "STORAGE_ACCESS_UNVERIFIED",
      "chrome.storage.local TRUSTED_CONTEXTS access restriction is unavailable",
    );
  }
}

export function normalizeBridgePort(rawPort) {
  const num = typeof rawPort === "number" ? rawPort : Number.parseInt(String(rawPort ?? ""), 10);
  if (Number.isInteger(num) && num >= 1024 && num <= 65535) {
    return num;
  }
  return null;
}

export async function getPairingConfig(chromeApi = globalThis.chrome) {
  const local = getLocalArea(chromeApi);
  const res = await invokeStorage(local, "get", [STORAGE_KEYS.PAIRING]);
  const raw = res?.[STORAGE_KEYS.PAIRING];
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const port = normalizeBridgePort(raw.port);
  if (
    port === null ||
    typeof raw.serverId !== "string" ||
    !SAFE_ID_REGEX.test(raw.serverId) ||
    typeof raw.bridgeSecret !== "string" ||
    !BRIDGE_SECRET_REGEX.test(raw.bridgeSecret)
  ) {
    return null;
  }
  return {
    port,
    serverId: raw.serverId,
    bridgeSecret: raw.bridgeSecret,
    pairedAt: typeof raw.pairedAt === "string" ? raw.pairedAt : null,
  };
}

export async function savePairingConfig(config, chromeApi = globalThis.chrome) {
  const local = getLocalArea(chromeApi);
  await assertTrustedStorageAccess(chromeApi);
  const port = normalizeBridgePort(config?.port);
  if (
    port === null ||
    typeof config?.serverId !== "string" ||
    !SAFE_ID_REGEX.test(config.serverId) ||
    typeof config?.bridgeSecret !== "string" ||
    !BRIDGE_SECRET_REGEX.test(config.bridgeSecret)
  ) {
    throw new Error("Invalid bridge pairing config");
  }
  const normalized = {
    port,
    serverId: config.serverId,
    bridgeSecret: config.bridgeSecret,
    pairedAt: typeof config.pairedAt === "string" ? config.pairedAt : new Date().toISOString(),
  };
  await invokeStorage(local, "set", {
    [STORAGE_KEYS.PAIRING]: normalized,
    [STORAGE_KEYS.BRIDGE_PORT]: port,
  });
  return normalized;
}

export async function clearPairingConfig(chromeApi = globalThis.chrome) {
  const local = getLocalArea(chromeApi);
  await invokeStorage(local, "remove", [
    STORAGE_KEYS.PAIRING,
    STORAGE_KEYS.PAIRED_VAULT,
    STORAGE_KEYS.UNPAIRED_CONFIRMATION,
  ]);
}

export async function getPairedVault(chromeApi = globalThis.chrome) {
  const local = getLocalArea(chromeApi);
  const res = await invokeStorage(local, "get", [STORAGE_KEYS.PAIRED_VAULT]);
  const raw = res?.[STORAGE_KEYS.PAIRED_VAULT];
  if (!raw || typeof raw !== "object") {
    return null;
  }
  if (typeof raw.vaultInstanceKey !== "string" || !SHA256_HEX_REGEX.test(raw.vaultInstanceKey)) {
    return null;
  }
  return {
    vaultInstanceKey: raw.vaultInstanceKey,
    vaultLabel: typeof raw.vaultLabel === "string" && raw.vaultLabel.trim() ? raw.vaultLabel.trim() : null,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null,
  };
}

export async function savePairedVault(vault, chromeApi = globalThis.chrome) {
  const local = getLocalArea(chromeApi);
  await assertTrustedStorageAccess(chromeApi);
  if (typeof vault?.vaultInstanceKey !== "string" || !SHA256_HEX_REGEX.test(vault.vaultInstanceKey)) {
    throw new Error("Invalid paired vaultInstanceKey");
  }
  const normalized = {
    vaultInstanceKey: vault.vaultInstanceKey,
    vaultLabel:
      typeof vault.vaultLabel === "string" && vault.vaultLabel.trim()
        ? vault.vaultLabel.trim()
        : null,
    updatedAt: typeof vault.updatedAt === "string" ? vault.updatedAt : new Date().toISOString(),
  };
  await invokeStorage(local, "set", { [STORAGE_KEYS.PAIRED_VAULT]: normalized });
  return normalized;
}

export async function clearPairedVault(chromeApi = globalThis.chrome) {
  const local = getLocalArea(chromeApi);
  await invokeStorage(local, "remove", [STORAGE_KEYS.PAIRED_VAULT]);
}

export async function getBridgePort(chromeApi = globalThis.chrome) {
  const local = getLocalArea(chromeApi);
  const res = await invokeStorage(local, "get", [STORAGE_KEYS.BRIDGE_PORT, STORAGE_KEYS.PAIRING]);
  const explicit = normalizeBridgePort(res?.[STORAGE_KEYS.BRIDGE_PORT]);
  if (explicit !== null) {
    return explicit;
  }
  const fromPairing = normalizeBridgePort(res?.[STORAGE_KEYS.PAIRING]?.port);
  return fromPairing ?? DEFAULT_BRIDGE_PORT;
}

export async function setBridgePort(port, chromeApi = globalThis.chrome) {
  const local = getLocalArea(chromeApi);
  await assertTrustedStorageAccess(chromeApi);
  const normalized = normalizeBridgePort(port);
  if (normalized === null) {
    throw new Error("Bridge port must be an integer between 1024 and 65535");
  }
  const existingPairing = await getPairingConfig(chromeApi);
  const updates = { [STORAGE_KEYS.BRIDGE_PORT]: normalized };
  if (existingPairing) {
    updates[STORAGE_KEYS.PAIRING] = { ...existingPairing, port: normalized };
  }
  await invokeStorage(local, "set", updates);
  return normalized;
}

export async function getUnpairedConfirmationRequired(chromeApi = globalThis.chrome) {
  const local = getLocalArea(chromeApi);
  const res = await invokeStorage(local, "get", [STORAGE_KEYS.UNPAIRED_CONFIRMATION]);
  return res?.[STORAGE_KEYS.UNPAIRED_CONFIRMATION] === true;
}

export async function setUnpairedConfirmationRequired(required, chromeApi = globalThis.chrome) {
  const local = getLocalArea(chromeApi);
  await assertTrustedStorageAccess(chromeApi);
  if (required) {
    await invokeStorage(local, "set", { [STORAGE_KEYS.UNPAIRED_CONFIRMATION]: true });
    return;
  }
  await invokeStorage(local, "remove", [STORAGE_KEYS.UNPAIRED_CONFIRMATION]);
}

export async function getUiLanguage(chromeApi = globalThis.chrome) {
  const local = getLocalArea(chromeApi);
  const res = await invokeStorage(local, "get", [STORAGE_KEYS.UI_LANGUAGE]);
  const val = res?.[STORAGE_KEYS.UI_LANGUAGE];
  return val === "zh" || val === "en" || val === "auto" ? val : "auto";
}

export async function setUiLanguage(language, chromeApi = globalThis.chrome) {
  const local = getLocalArea(chromeApi);
  const normalized = language === "zh" || language === "en" ? language : "auto";
  await invokeStorage(local, "set", { [STORAGE_KEYS.UI_LANGUAGE]: normalized });
  return normalized;
}
