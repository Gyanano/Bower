import { BridgeClient } from "./lib/bridge-client.js";
import { CAPTURE_FAILURE_MESSAGE, CaptureEngine, validateContentSender } from "./lib/capture.js";
import { OUTBOX_STATUS, OutboxStore } from "./lib/outbox.js";
import { BridgeError, computeSha256Hex, SHA256_HEX_REGEX } from "./lib/protocol.js";
import {
  assertTrustedStorageAccess,
  clearPairingConfig,
  getBridgePort,
  getPairedVault,
  getPairingConfig,
  getUnpairedConfirmationRequired,
  savePairedVault,
  setUnpairedConfirmationRequired,
} from "./lib/storage.js";

export const CONTEXT_MENU_CLIP_ID = "bower-clip-image";
export const FLUSH_ALARM_NAME = "bower-outbox-flush";
export const BADGE_WARNING_COLOR = "#F59E0B";
export const BADGE_QUEUE_COLOR = "#0071E3";

const PERMANENT_ERROR_CODES = new Set([
  "VALIDATION_ERROR",
  "UNSUPPORTED_IMAGE_FORMAT",
  "FILE_TOO_LARGE",
  "IDEMPOTENCY_KEY_CONFLICT",
]);

function isTrustedExtensionPopupSender(sender, runtimeId) {
  if (!sender || typeof sender !== "object") {
    return false;
  }
  if (runtimeId && sender.id !== runtimeId) {
    return false;
  }
  if (sender.tab) {
    return false;
  }
  if (typeof sender.url !== "string") {
    return false;
  }
  return sender.url.startsWith("chrome-extension://");
}

function resolveTabContextImage(chromeApi, tabId, frameId) {
  const sendMessage = chromeApi?.tabs?.sendMessage;
  if (typeof sendMessage !== "function") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const opts = Number.isInteger(frameId) && frameId >= 0 ? { frameId } : undefined;
    try {
      const maybePromise = sendMessage.call(
        chromeApi.tabs,
        tabId,
        { type: "bower:resolve-context-image" },
        opts,
        (response) => {
          void chromeApi?.runtime?.lastError;
          resolve(response && typeof response === "object" ? response : null);
        },
      );
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(
          (res) => resolve(res && typeof res === "object" ? res : null),
          () => resolve(null),
        );
      }
    } catch {
      resolve(null);
    }
  });
}

function sendFeedbackToTab(chromeApi, tabId, frameId, feedback) {
  const sendMessage = chromeApi?.tabs?.sendMessage;
  if (typeof sendMessage !== "function" || !Number.isInteger(tabId) || tabId < 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const opts = Number.isInteger(frameId) && frameId >= 0 ? { frameId } : undefined;
    try {
      const maybePromise = sendMessage.call(
        chromeApi.tabs,
        tabId,
        { type: "bower:clip-feedback", feedback },
        opts,
        () => {
          void chromeApi?.runtime?.lastError;
          resolve();
        },
      );
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(
          () => resolve(),
          () => resolve(),
        );
      }
    } catch {
      resolve();
    }
  });
}

function alarmGet(chromeApi, name) {
  const fn = chromeApi?.alarms?.get;
  if (typeof fn !== "function") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let settled = false;
    const cb = (alarm) => {
      if (!settled) {
        settled = true;
        resolve(alarm ?? null);
      }
    };
    try {
      const maybePromise = fn.call(chromeApi.alarms, name, cb);
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(
          (val) => {
            if (!settled) {
              settled = true;
              resolve(val ?? null);
            }
          },
          () => {
            if (!settled) {
              settled = true;
              resolve(null);
            }
          },
        );
      }
    } catch {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }
  });
}

function sanitizeOutboxItemForPopup(item) {
  return {
    clientClipId: item.clientClipId,
    targetVaultInstanceKey: item.targetVaultInstanceKey,
    contentSha256: item.contentSha256,
    sizeBytes: item.sizeBytes,
    mimeType: item.mimeType,
    ext: item.ext,
    fileName: item.fileName,
    title: item.title,
    sourcePageUrl: item.sourcePageUrl,
    sourceImageUrl: item.sourceImageUrl,
    capturedAt: item.capturedAt,
    status: item.status,
    retryCount: item.retryCount,
    nextRetryAt: item.nextRetryAt,
    lastError: item.lastError,
  };
}

/**
 * Creates the MV3 Service Worker controller with dependency injection for unit/integration tests.
 */
export function createExtensionServiceWorker(deps = {}) {
  const chromeApi = deps.chromeApi ?? globalThis.chrome;
  const bridgeClient = deps.bridgeClient ?? new BridgeClient({ fetchImpl: deps.fetchImpl });
  const outbox = deps.outbox ?? new OutboxStore({ indexedDB: deps.indexedDB });
  const captureEngine =
    deps.captureEngine ??
    new CaptureEngine({
      chromeApi,
      fetchImpl: deps.fetchImpl,
    });
  const nowFn = deps.nowFn ?? (() => Date.now());

  let lastMismatch = null;
  let flushInFlight = null;
  let flushRequestedAgain = false;
  let bootPromise = null;

  async function ensureFlushAlarm() {
    if (!chromeApi?.alarms?.create) {
      return false;
    }
    const existing = await alarmGet(chromeApi, FLUSH_ALARM_NAME);
    if (!existing) {
      await chromeApi.alarms.create(FLUSH_ALARM_NAME, { periodInMinutes: 1 });
      return true;
    }
    return false;
  }

  function createContextMenu() {
    if (!chromeApi?.contextMenus?.create) {
      return;
    }
    const createMenu = () => {
      chromeApi.contextMenus.create({
        id: CONTEXT_MENU_CLIP_ID,
        title: "收进 Bower / Clip to Bower",
        contexts: ["image"],
      });
    };
    if (typeof chromeApi.contextMenus.removeAll === "function") {
      try {
        const res = chromeApi.contextMenus.removeAll(() => {
          void chromeApi?.runtime?.lastError;
          createMenu();
        });
        if (res && typeof res.then === "function") {
          res.then(createMenu, createMenu);
        }
      } catch {
        createMenu();
      }
    } else {
      createMenu();
    }
  }

  async function refreshBadge() {
    const summary = await outbox.getSummary().catch(() => ({
      totalCount: 0,
      pausedCount: 0,
    }));
    const action = chromeApi?.action;
    if (!action) {
      return summary;
    }
    if (summary.pausedCount > 0) {
      await action.setBadgeText?.({ text: "!" });
      await action.setBadgeBackgroundColor?.({ color: BADGE_WARNING_COLOR });
    } else if (summary.totalCount > 0) {
      await action.setBadgeText?.({ text: String(summary.totalCount) });
      await action.setBadgeBackgroundColor?.({ color: BADGE_QUEUE_COLOR });
    } else {
      await action.setBadgeText?.({ text: "" });
    }
    return summary;
  }

  async function boot() {
    if (!bootPromise) {
      const promise = (async () => {
        await assertTrustedStorageAccess(chromeApi);
        await captureEngine.init();
        await ensureFlushAlarm();
        await refreshBadge();
      })();
      bootPromise = promise;
      promise.catch(() => {
        if (bootPromise === promise) {
          bootPromise = null;
        }
      });
    }
    return bootPromise;
  }

  async function runFlushPass() {
    await assertTrustedStorageAccess(chromeApi);
    const pairing = await getPairingConfig(chromeApi);
    let pairedVault = await getPairedVault(chromeApi);
    const outcomesByClipId = new Map();

    if (!pairing) {
      const summary = await refreshBadge();
      return {
        pairingPresent: false,
        authFailed: false,
        offline: false,
        vaultMismatch: null,
        outcomesByClipId,
        summary,
      };
    }

    let authFailed = false;
    let offline = false;
    let vaultMismatch = null;

    if (pairedVault?.vaultInstanceKey) {
      await outbox.bindUnpairedItemsToVault(pairedVault.vaultInstanceKey);
    } else {
      const unpairedSummary = await outbox.getSummary();
      if (unpairedSummary.unpairedCount > 0) {
        const confirmationRequired = await getUnpairedConfirmationRequired(chromeApi);
        if (!confirmationRequired) {
          try {
            const session = await bridgeClient.openSession(pairing);
            if (session?.vaultOpen && session.vaultInstanceKey) {
              pairedVault = await savePairedVault(
                {
                  vaultInstanceKey: session.vaultInstanceKey,
                  vaultLabel: session.vaultLabel,
                },
                chromeApi,
              );
              await outbox.bindUnpairedItemsToVault(session.vaultInstanceKey);
            }
          } catch (err) {
            if (
              err instanceof BridgeError &&
              (err.code === "SERVER_AUTH_FAILED" || err.code === "BRIDGE_AUTH_FAILED")
            ) {
              bridgeClient.resetSession();
              authFailed = true;
            } else {
              offline = true;
            }
          }
        }
      }
    }

    while (true) {
      const claimed = await outbox.claimNextDue({ now: nowFn() });
      if (!claimed) {
        break;
      }

      try {
        const rawBuffer = await claimed.bytes.arrayBuffer();
        const rawBytes = new Uint8Array(rawBuffer);
        const receipt = await bridgeClient.uploadClip(pairing, {
          targetVaultInstanceKey: claimed.targetVaultInstanceKey,
          meta: {
            clientClipId: claimed.clientClipId,
            contentSha256: claimed.contentSha256,
            fileName: claimed.fileName,
            title: claimed.title,
            sourcePageUrl: claimed.sourcePageUrl,
            sourceImageUrl: claimed.sourceImageUrl,
          },
          rawBytes,
        });

        const completion = await outbox.completeClaimed({
          clientClipId: receipt.clientClipId,
          leaseId: claimed.leaseId,
          targetVaultInstanceKey: receipt.targetVaultInstanceKey,
          contentSha256: receipt.contentSha256,
        });
        outcomesByClipId.set(claimed.clientClipId, {
          outcome: receipt.outcome,
          alreadyExists: receipt.alreadyExists,
          idempotentHit: receipt.idempotentHit,
          inspirationId: receipt.inspirationId,
          deleted: completion.deleted,
        });
      } catch (err) {
        if (err instanceof BridgeError && err.code === "VAULT_TARGET_MISMATCH") {
          const activeVaultInstanceKey = err.details?.activeVaultInstanceKey ?? null;
          const activeVaultLabel = err.details?.activeVaultLabel ?? null;
          await outbox.pauseForVaultMismatch({
            clientClipId: claimed.clientClipId,
            leaseId: claimed.leaseId,
            errorMessage: err.message,
          });
          vaultMismatch = {
            targetVaultInstanceKey: claimed.targetVaultInstanceKey,
            activeVaultInstanceKey,
            activeVaultLabel,
            message: err.message,
          };
          lastMismatch = vaultMismatch;
          break;
        }

        if (
          err instanceof BridgeError &&
          (err.code === "SERVER_AUTH_FAILED" || err.code === "BRIDGE_AUTH_FAILED")
        ) {
          bridgeClient.resetSession();
          await outbox.releaseForRetry({
            clientClipId: claimed.clientClipId,
            leaseId: claimed.leaseId,
            errorMessage: err.message,
            now: nowFn(),
          });
          authFailed = true;
          break;
        }

        if (
          err instanceof BridgeError &&
          (PERMANENT_ERROR_CODES.has(err.code) || err.status === 400 || err.status === 413)
        ) {
          await outbox.markPermanentFailure({
            clientClipId: claimed.clientClipId,
            leaseId: claimed.leaseId,
            errorMessage: err.message,
          });
          outcomesByClipId.set(claimed.clientClipId, {
            outcome: "failed_permanent",
            error: err.message,
          });
          continue;
        }

        await outbox.releaseForRetry({
          clientClipId: claimed.clientClipId,
          leaseId: claimed.leaseId,
          errorMessage: err instanceof Error ? err.message : String(err),
          now: nowFn(),
        });
        offline = true;
        break;
      }
    }

    const summary = await refreshBadge();
    return {
      pairingPresent: true,
      authFailed,
      offline,
      vaultMismatch,
      outcomesByClipId,
      summary,
    };
  }

  async function flushOutbox() {
    if (flushInFlight) {
      flushRequestedAgain = true;
      return flushInFlight;
    }

    flushInFlight = (async () => {
      let lastResult = await runFlushPass();
      while (flushRequestedAgain) {
        flushRequestedAgain = false;
        lastResult = await runFlushPass();
      }
      return lastResult;
    })().finally(() => {
      flushInFlight = null;
    });

    return flushInFlight;
  }

  async function handleClipAction({ tabId, frameId = 0, imageUrl, pageUrl, title }) {
    await boot();

    let captured;
    try {
      captured = await captureEngine.captureImage({
        tabId,
        frameId,
        imageUrl,
        pageUrl,
      });
    } catch (err) {
      if (err instanceof BridgeError && err.code === "CAPTURE_IN_FLIGHT") {
        return {
          ok: false,
          state: "in_flight",
          message: err.message,
        };
      }
      return {
        ok: false,
        state: "capture_failed",
        message: CAPTURE_FAILURE_MESSAGE,
      };
    }

    const contentSha256 = await computeSha256Hex(captured.bytes);
    const pairing = await getPairingConfig(chromeApi);
    const pairedVault = await getPairedVault(chromeApi);

    let enqueueResult;
    try {
      enqueueResult = await outbox.enqueueClip({
        targetVaultInstanceKey: pairedVault?.vaultInstanceKey ?? null,
        contentSha256,
        bytes: captured.bytes,
        mimeType: captured.mimeType,
        ext: captured.ext,
        fileName: captured.fileName,
        title,
        sourcePageUrl: captured.sourcePageUrl,
        sourceImageUrl: captured.sourceImageUrl,
        now: nowFn(),
      });
    } catch (err) {
      return {
        ok: false,
        state: "capture_failed",
        message: err instanceof Error ? err.message : CAPTURE_FAILURE_MESSAGE,
      };
    }

    if (!pairing || !pairedVault?.vaultInstanceKey) {
      const summary = await refreshBadge();
      return {
        ok: true,
        state: "queued_unpaired",
        pendingCount: summary.totalCount,
        clientClipId: enqueueResult.entry.clientClipId,
      };
    }

    if (enqueueResult.entry.status === OUTBOX_STATUS.PAUSED_VAULT_MISMATCH) {
      const summary = await refreshBadge();
      return {
        ok: true,
        state: "paused_mismatch",
        pendingCount: summary.totalCount,
        clientClipId: enqueueResult.entry.clientClipId,
      };
    }

    const flushResult = await flushOutbox();
    const outcome = flushResult.outcomesByClipId.get(enqueueResult.entry.clientClipId);

    if (outcome) {
      if (outcome.outcome === "deduped_existing" || outcome.alreadyExists) {
        return {
          ok: true,
          state: "deduped",
          pendingCount: flushResult.summary.totalCount,
          inspirationId: outcome.inspirationId,
        };
      }
      if (outcome.outcome === "created") {
        return {
          ok: true,
          state: "synced",
          pendingCount: flushResult.summary.totalCount,
          inspirationId: outcome.inspirationId,
        };
      }
    }

    if (flushResult.vaultMismatch || flushResult.summary.pausedCount > 0) {
      return {
        ok: true,
        state: "paused_mismatch",
        pendingCount: flushResult.summary.totalCount,
      };
    }

    if (flushResult.authFailed) {
      return {
        ok: true,
        state: "queued_unpaired",
        pendingCount: flushResult.summary.totalCount,
        authFailed: true,
      };
    }

    return {
      ok: true,
      state: "queued_offline",
      pendingCount: flushResult.summary.totalCount,
    };
  }

  async function getPopupState() {
    await boot();
    const [pairing, pairedVault, port, summary, items] = await Promise.all([
      getPairingConfig(chromeApi),
      getPairedVault(chromeApi),
      getBridgePort(chromeApi),
      outbox.getSummary(),
      outbox.listItems(),
    ]);
    return {
      ok: true,
      paired: Boolean(pairing),
      pairingMeta: pairing
        ? { port: pairing.port, serverId: pairing.serverId, pairedAt: pairing.pairedAt }
        : null,
      pairedVault,
      port,
      summary,
      items: items.map(sanitizeOutboxItemForPopup),
      lastMismatch,
    };
  }

  async function handleMessage(message, sender) {
    if (!message || typeof message !== "object" || typeof message.type !== "string") {
      return { ok: false, error: "Invalid message" };
    }

    if (message.type === "bower:clip-image") {
      const validated = validateContentSender(sender, message, chromeApi?.runtime?.id);
      return handleClipAction({
        tabId: validated.tabId,
        frameId: validated.frameId,
        imageUrl: validated.validatedUrl.url,
        pageUrl: typeof message.pageUrl === "string" ? message.pageUrl : validated.senderUrl,
        title: typeof message.title === "string" ? message.title : undefined,
      });
    }

    if (!message.type.startsWith("bower:popup:")) {
      return { ok: false, error: "Unsupported message type" };
    }

    if (!isTrustedExtensionPopupSender(sender, chromeApi?.runtime?.id)) {
      throw new BridgeError("FORBIDDEN_SENDER", "Popup action rejected from untrusted sender");
    }

    await boot();

    switch (message.type) {
      case "bower:popup:get-state":
        return getPopupState();
      case "bower:popup:flush": {
        const result = await flushOutbox();
        return { ok: true, summary: result.summary, vaultMismatch: result.vaultMismatch };
      }
      case "bower:popup:pair-confirm": {
        const pairedVault = await getPairedVault(chromeApi);
        if (pairedVault?.vaultInstanceKey) {
          await outbox.bindUnpairedItemsToVault(pairedVault.vaultInstanceKey);
          await setUnpairedConfirmationRequired(false, chromeApi);
        }
        lastMismatch = null;
        const result = await flushOutbox();
        return { ok: true, summary: result.summary, vaultMismatch: result.vaultMismatch };
      }
      case "bower:popup:retry-item": {
        await outbox.retryItemNow(message.clientClipId);
        const result = await flushOutbox();
        return { ok: true, summary: result.summary };
      }
      case "bower:popup:delete-item": {
        await outbox.deleteItem(message.clientClipId);
        const summary = await refreshBadge();
        return { ok: true, summary };
      }
      case "bower:popup:resume-original-vault": {
        await outbox.resumePausedItems();
        lastMismatch = null;
        const result = await flushOutbox();
        return { ok: true, summary: result.summary, vaultMismatch: result.vaultMismatch };
      }
      case "bower:popup:retarget-current-vault": {
        const pairing = await getPairingConfig(chromeApi);
        if (!pairing) {
          throw new BridgeError("BRIDGE_AUTH_FAILED", "Extension is not paired");
        }
        const session = await bridgeClient.openSession(pairing);
        if (!session.vaultOpen || !session.vaultInstanceKey) {
          throw new BridgeError("VAULT_NOT_OPEN", "No vault open in Bower desktop");
        }
        let requestedKey = null;
        if (message.vaultInstanceKey !== undefined && message.vaultInstanceKey !== null) {
          if (
            typeof message.vaultInstanceKey !== "string" ||
            !SHA256_HEX_REGEX.test(message.vaultInstanceKey)
          ) {
            throw new BridgeError("VALIDATION_ERROR", "Invalid vaultInstanceKey");
          }
          requestedKey = message.vaultInstanceKey;
        }
        if (requestedKey && requestedKey !== session.vaultInstanceKey) {
          throw new BridgeError(
            "VAULT_DESTINATION_CHANGED",
            "Bower 当前打开的 Vault 已变化，请刷新后重新确认改投目标",
          );
        }
        let sourceVaultInstanceKey;
        if (message.sourceVaultInstanceKey !== undefined && message.sourceVaultInstanceKey !== null) {
          if (
            typeof message.sourceVaultInstanceKey !== "string" ||
            !SHA256_HEX_REGEX.test(message.sourceVaultInstanceKey)
          ) {
            throw new BridgeError("VALIDATION_ERROR", "Invalid sourceVaultInstanceKey");
          }
          sourceVaultInstanceKey = message.sourceVaultInstanceKey;
        } else {
          const storedPairedVault = await getPairedVault(chromeApi);
          sourceVaultInstanceKey = storedPairedVault?.vaultInstanceKey;
        }
        await savePairedVault(
          {
            vaultInstanceKey: session.vaultInstanceKey,
            vaultLabel: session.vaultLabel,
          },
          chromeApi,
        );
        await outbox.retargetPausedItems(
          session.vaultInstanceKey,
          sourceVaultInstanceKey ? { sourceVaultInstanceKey } : undefined,
        );
        lastMismatch = null;
        const result = await flushOutbox();
        return { ok: true, summary: result.summary, vaultMismatch: result.vaultMismatch };
      }
      case "bower:popup:unpair": {
        bridgeClient.resetSession();
        lastMismatch = null;
        await clearPairingConfig(chromeApi);
        const summary = await refreshBadge();
        return { ok: true, summary };
      }
      default:
        return { ok: false, error: `Unknown popup action: ${message.type}` };
    }
  }

  function registerListeners() {
    chromeApi?.runtime?.onInstalled?.addListener?.(() => {
      createContextMenu();
      void boot();
    });

    chromeApi?.runtime?.onStartup?.addListener?.(() => {
      void boot().then(() => flushOutbox());
    });

    chromeApi?.alarms?.onAlarm?.addListener?.((alarm) => {
      if (alarm?.name === FLUSH_ALARM_NAME) {
        void boot().then(() => flushOutbox());
      }
    });

    chromeApi?.contextMenus?.onClicked?.addListener?.(async (info, tab) => {
      if (info?.menuItemId !== CONTEXT_MENU_CLIP_ID || !tab?.id) {
        return;
      }
      const frameId = Number.isInteger(info.frameId) && info.frameId >= 0 ? info.frameId : 0;
      const resolved = await resolveTabContextImage(chromeApi, tab.id, frameId);
      const imageUrl = resolved?.currentSrc || info.srcUrl || "";
      const pageUrl = resolved?.pageUrl || info.pageUrl || tab.url || "";
      const title = resolved?.alt || resolved?.pageTitle || tab.title || "";
      const feedback = await handleClipAction({
        tabId: tab.id,
        frameId,
        imageUrl,
        pageUrl,
        title,
      });
      await sendFeedbackToTab(chromeApi, tab.id, frameId, feedback);
    });

    chromeApi?.runtime?.onMessage?.addListener?.((message, sender, sendResponse) => {
      handleMessage(message, sender)
        .then((res) => sendResponse(res))
        .catch((err) => {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            code: err instanceof BridgeError ? err.code : "INTERNAL_ERROR",
          });
        });
      return true;
    });
  }

  return {
    boot,
    createContextMenu,
    ensureFlushAlarm,
    refreshBadge,
    flushOutbox,
    handleClipAction,
    handleMessage,
    registerListeners,
    bridgeClient,
    outbox,
    captureEngine,
  };
}

if (
  globalThis.chrome?.runtime?.onInstalled &&
  !globalThis.__BOWER_SW_DISABLE_AUTO_INIT__
) {
  const sw = createExtensionServiceWorker();
  sw.registerListeners();
  void sw.boot();
  globalThis.__BOWER_EXTENSION_SW__ = sw;
}
