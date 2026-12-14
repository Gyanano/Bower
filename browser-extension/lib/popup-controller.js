import { BridgeClient } from "./bridge-client.js";
import { BridgeError, DEFAULT_BRIDGE_PORT, parseBridgePairingCode } from "./protocol.js";
import {
  assertTrustedStorageAccess,
  getBridgePort,
  getPairedVault,
  getPairingConfig,
  normalizeBridgePort,
  savePairedVault,
  savePairingConfig,
  setBridgePort,
  setUnpairedConfirmationRequired,
} from "./storage.js";

function sendPopupMessage(chromeApi, message) {
  const sendMessage = chromeApi?.runtime?.sendMessage;
  if (typeof sendMessage !== "function") {
    return Promise.resolve(null);
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const cb = (response) => {
      if (settled) {
        return;
      }
      settled = true;
      if (chromeApi?.runtime?.lastError) {
        reject(new Error(chromeApi.runtime.lastError.message));
        return;
      }
      resolve(response ?? null);
    };
    try {
      const maybePromise = sendMessage.call(chromeApi.runtime, message, cb);
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(
          (val) => {
            if (!settled) {
              settled = true;
              resolve(val ?? null);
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

function clearElement(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function formatStatusLabel(status) {
  switch (status) {
    case "pending":
      return "等待同步";
    case "syncing":
      return "同步中";
    case "paused_vault_mismatch":
      return "已暂停（切库）";
    case "failed_permanent":
      return "已失败";
    default:
      return status || "未知";
  }
}

/**
 * Popup controller managing 1-step pairing, vault confirmation, encrypted SSE status stream,
 * cross-vault mismatch actions, and outbox queue controls using safe DOM builders and fetch streams.
 */
export function createPopupController(deps = {}) {
  const doc = deps.document ?? globalThis.document;
  const chromeApi = deps.chromeApi ?? globalThis.chrome;
  const bridgeClient = deps.bridgeClient ?? new BridgeClient({ fetchImpl: deps.fetchImpl });

  const state = {
    pairing: null,
    pairedVault: null,
    port: DEFAULT_BRIDGE_PORT,
    summary: {
      totalCount: 0,
      pendingCount: 0,
      syncingCount: 0,
      pausedCount: 0,
      failedCount: 0,
      unpairedCount: 0,
    },
    items: [],
    connectionState: "checking",
    activeVaultLabel: null,
    activeVaultInstanceKey: null,
    vaultOpen: false,
    vaultIdentityReady: false,
    syncedCount: 0,
    pendingPairConfirmation: null,
    sseAbortController: null,
    busyPairing: false,
  };

  function el(id) {
    return doc.getElementById(id);
  }

  function renderStatusCard() {
    const dot = el("status-dot");
    const badge = el("status-badge");
    const detail = el("status-detail");
    const syncedBadge = el("synced-count-badge");
    const openLink = el("open-bower-link");

    dot.classList.remove("is-online", "is-offline", "is-warning");
    badge.classList.remove("is-online", "is-offline", "is-warning");

    if (state.connectionState === "online") {
      dot.classList.add("is-online");
      badge.classList.add("is-online");
      badge.textContent = "已连接";
      detail.textContent = state.vaultOpen
        ? `当前库：${state.activeVaultLabel || "已打开"}`
        : "Bower 桌面端已连接（当前未打开库）";
      openLink.hidden = true;
    } else if (state.connectionState === "auth_failed") {
      dot.classList.add("is-warning");
      badge.classList.add("is-warning");
      badge.textContent = "认证失效";
      detail.textContent = "服务端校验或配对密钥未通过，请重新粘贴配对码";
      openLink.hidden = true;
    } else if (state.connectionState === "unpaired") {
      dot.classList.add("is-offline");
      badge.classList.add("is-offline");
      badge.textContent = "未配对";
      detail.textContent = "粘贴桌面端「扩展配对码」即可开始自动同步";
      openLink.hidden = false;
      openLink.href = "bower://pair?source=extension";
      openLink.textContent = "去配对";
    } else if (state.connectionState === "offline") {
      dot.classList.add("is-offline");
      badge.classList.add("is-offline");
      badge.textContent = "未连接";
      detail.textContent = "打开 Bower 桌面端后将自动同步待传图片";
      openLink.hidden = false;
      openLink.href = "bower://open?source=extension&action=sync";
      openLink.textContent = "打开 Bower";
    } else {
      badge.textContent = "连接中...";
      detail.textContent = `127.0.0.1:${state.port}`;
      openLink.hidden = true;
    }

    syncedBadge.textContent = `本次已同步 ${state.syncedCount}`;
  }

  function resolveDisplayedPausedGroup() {
    const pausedItems = state.items.filter(
      (item) => item.status === "paused_vault_mismatch",
    );
    if (pausedItems.length === 0) {
      return null;
    }
    const counts = new Map();
    for (const item of pausedItems) {
      if (typeof item.targetVaultInstanceKey === "string" && item.targetVaultInstanceKey) {
        counts.set(
          item.targetVaultInstanceKey,
          (counts.get(item.targetVaultInstanceKey) ?? 0) + 1,
        );
      }
    }
    if (counts.size === 0) {
      return { sourceVaultInstanceKey: null, count: pausedItems.length, label: "原目标库" };
    }
    const pairedKey = state.pairedVault?.vaultInstanceKey ?? null;
    const sourceKey =
      pairedKey && counts.has(pairedKey) ? pairedKey : counts.keys().next().value ?? null;
    if (!sourceKey) {
      return { sourceVaultInstanceKey: null, count: pausedItems.length, label: "原目标库" };
    }
    const label =
      sourceKey === pairedKey
        ? state.pairedVault?.vaultLabel || "原库"
        : `Vault ${sourceKey.slice(0, 8)}`;
    return {
      sourceVaultInstanceKey: sourceKey,
      count: counts.get(sourceKey) ?? 0,
      label,
    };
  }

  function renderSections() {
    const pairingSection = el("pairing-section");
    const confirmCard = el("pair-confirm-card");
    const confirmLabel = el("pair-confirm-vault-label");
    const mismatchCard = el("mismatch-card");
    const mismatchMsg = el("mismatch-message");
    const retargetBtn = el("retarget-vault-btn");
    const unpairBtn = el("unpair-btn");

    pairingSection.hidden = Boolean(state.pairing);
    unpairBtn.hidden = !state.pairing;
    retargetBtn.disabled = !(
      state.vaultOpen &&
      state.activeVaultInstanceKey &&
      state.vaultIdentityReady
    );

    if (state.pendingPairConfirmation) {
      confirmCard.hidden = false;
      const count =
        state.summary.unpairedCount > 0
          ? state.summary.unpairedCount
          : state.summary.totalCount;
      const label = state.pendingPairConfirmation.vault.vaultLabel || "当前 Bower 库";
      confirmLabel.textContent = `确认将已暂存的 ${count} 张图片绑定并同步到「${label}」`;
    } else {
      confirmCard.hidden = true;
    }

    const displayedPausedGroup = resolveDisplayedPausedGroup();
    const hasMismatch =
      state.vaultIdentityReady &&
      (displayedPausedGroup !== null ||
        (state.pairing &&
          state.vaultOpen &&
          state.activeVaultInstanceKey &&
          state.pairedVault?.vaultInstanceKey &&
          state.activeVaultInstanceKey !== state.pairedVault.vaultInstanceKey &&
          state.summary.totalCount > 0));

    if (hasMismatch) {
      mismatchCard.hidden = false;
      const curLabel = state.activeVaultLabel || "当前库";
      if (displayedPausedGroup) {
        const otherCount = Math.max(
          0,
          state.summary.pausedCount - displayedPausedGroup.count,
        );
        mismatchMsg.textContent = `桌面已切换到「${curLabel}」，队列中有 ${displayedPausedGroup.count} 张图片原目标为「${displayedPausedGroup.label}」${otherCount > 0 ? `，另有 ${otherCount} 张属于其他目标库` : ""}。`;
      } else {
        const oldLabel = state.pairedVault?.vaultLabel || "原库";
        mismatchMsg.textContent = `桌面已切换到「${curLabel}」，队列中有 ${state.summary.pausedCount || state.summary.totalCount} 张图片原目标为「${oldLabel}」。`;
      }
    } else {
      mismatchCard.hidden = true;
    }
  }

  function renderOutboxList() {
    const list = el("outbox-list");
    const countPill = el("outbox-count-pill");
    const retryAllBtn = el("retry-all-btn");

    countPill.textContent = `${state.items.length}`;
    retryAllBtn.disabled = state.items.length === 0;
    clearElement(list);

    if (state.items.length === 0) {
      const empty = doc.createElement("div");
      empty.className = "empty-box";
      empty.textContent = "暂无待同步图片。";
      list.appendChild(empty);
      return;
    }

    for (const item of state.items) {
      const row = doc.createElement("article");
      row.className = "queue-item";

      const meta = doc.createElement("div");
      meta.className = "queue-meta";

      const title = doc.createElement("div");
      title.className = "queue-title";
      title.textContent = item.title || item.fileName || item.clientClipId;
      meta.appendChild(title);

      const sub = doc.createElement("div");
      sub.className = "queue-sub";
      sub.textContent = `${formatStatusLabel(item.status)} · ${Math.max(1, Math.round((item.sizeBytes || 0) / 1024))} KB`;
      meta.appendChild(sub);

      const actions = doc.createElement("div");
      actions.className = "queue-actions";

      const retryBtn = doc.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "mini-btn";
      retryBtn.textContent = "重试";
      retryBtn.addEventListener("click", () => {
        void retrySingleItem(item.clientClipId);
      });
      actions.appendChild(retryBtn);

      const delBtn = doc.createElement("button");
      delBtn.type = "button";
      delBtn.className = "mini-btn is-danger";
      delBtn.textContent = "移除";
      delBtn.addEventListener("click", () => {
        void removeSingleItem(item.clientClipId);
      });
      actions.appendChild(delBtn);

      row.appendChild(meta);
      row.appendChild(actions);
      list.appendChild(row);
    }
  }

  function renderAll() {
    el("port-input").value = String(state.port);
    el("port-pill").textContent = `127.0.0.1:${state.port}`;
    renderStatusCard();
    renderSections();
    renderOutboxList();
  }

  function stopSseStream() {
    if (state.sseAbortController) {
      state.sseAbortController.abort();
      state.sseAbortController = null;
    }
  }

  async function refreshSwState() {
    const swState = await sendPopupMessage(chromeApi, { type: "bower:popup:get-state" });
    if (swState?.ok) {
      state.pairedVault = swState.pairedVault ?? state.pairedVault;
      state.summary = swState.summary ?? state.summary;
      state.items = Array.isArray(swState.items) ? swState.items : [];
      if (typeof swState.port === "number") {
        state.port = swState.port;
      }
    }
  }

  async function startAuthenticatedSse(pairing, options = {}) {
    stopSseStream();
    const controller = new AbortController();
    state.sseAbortController = controller;

    state.vaultIdentityReady = false;
    state.connectionState = "checking";
    renderAll();

    try {
      const sessionInfo =
        options.refreshIdentity || typeof bridgeClient.ensureSessionInfo !== "function"
          ? await bridgeClient.openSession(pairing)
          : await bridgeClient.ensureSessionInfo(pairing);
      if (controller.signal.aborted) {
        return;
      }
      state.connectionState = "online";
      state.vaultOpen = Boolean(sessionInfo.vaultOpen);
      state.activeVaultInstanceKey = sessionInfo.vaultInstanceKey ?? null;
      state.activeVaultLabel = sessionInfo.vaultLabel ?? null;
      await refreshSwState();
      if (controller.signal.aborted) {
        return;
      }
      if (!state.pairedVault && sessionInfo.vaultOpen && sessionInfo.vaultInstanceKey) {
        const unpairedCount =
          state.summary.unpairedCount > 0
            ? state.summary.unpairedCount
            : state.items.filter((item) => !item.targetVaultInstanceKey).length;
        if (unpairedCount > 0) {
          state.pendingPairConfirmation = {
            pairing,
            vault: {
              vaultOpen: true,
              vaultInstanceKey: sessionInfo.vaultInstanceKey,
              vaultLabel: sessionInfo.vaultLabel,
            },
          };
        } else {
          state.pairedVault = await savePairedVault(
            {
              vaultInstanceKey: sessionInfo.vaultInstanceKey,
              vaultLabel: sessionInfo.vaultLabel,
            },
            chromeApi,
          );
        }
      }
      state.vaultIdentityReady = true;
      renderAll();

      if (!state.pendingPairConfirmation) {
        void sendPopupMessage(chromeApi, { type: "bower:popup:flush" }).then(() =>
          refreshSwState().then(renderAll),
        );
      }

      void bridgeClient
        .subscribeEvents(pairing, {
          signal: controller.signal,
          onEvent: (event) => {
            if (controller.signal.aborted) {
              return;
            }
            const availabilityChanged = event.vaultOpen !== state.vaultOpen;
            state.vaultOpen = event.vaultOpen;
            if (event.type === "vault:availability" || availabilityChanged) {
              void startAuthenticatedSse(pairing, { refreshIdentity: true });
              return;
            }
            if (typeof event.syncedCountDelta === "number" && event.syncedCountDelta > 0) {
              state.syncedCount += event.syncedCountDelta;
              void refreshSwState().then(renderAll);
            } else {
              renderAll();
            }
          },
          onError: (err) => {
            if (controller.signal.aborted) {
              return;
            }
            state.vaultIdentityReady = false;
            if (
              err instanceof BridgeError &&
              (err.code === "BRIDGE_AUTH_FAILED" || err.code === "SERVER_AUTH_FAILED")
            ) {
              state.connectionState = "auth_failed";
            } else {
              state.connectionState = "offline";
            }
            renderAll();
          },
        })
        .catch(() => undefined);
    } catch (err) {
      if (controller.signal.aborted) {
        return;
      }
      state.vaultIdentityReady = false;
      if (
        err instanceof BridgeError &&
        (err.code === "SERVER_AUTH_FAILED" || err.code === "BRIDGE_AUTH_FAILED")
      ) {
        state.connectionState = "auth_failed";
      } else {
        state.connectionState = "offline";
      }
      renderAll();
    }
  }

  async function finalizePairingBinding({ pairing, vault }) {
    await savePairingConfig(pairing, chromeApi);
    if (vault.vaultOpen && vault.vaultInstanceKey) {
      state.pairedVault = await savePairedVault(
        {
          vaultInstanceKey: vault.vaultInstanceKey,
          vaultLabel: vault.vaultLabel,
        },
        chromeApi,
      );
    }
    await setUnpairedConfirmationRequired(
      !(vault.vaultOpen && vault.vaultInstanceKey) && state.summary.totalCount > 0,
      chromeApi,
    );
    state.pairing = pairing;
    state.pendingPairConfirmation = null;
    state.port = pairing.port;

    await sendPopupMessage(chromeApi, { type: "bower:popup:pair-confirm" });
    await refreshSwState();
    await startAuthenticatedSse(pairing);
  }

  async function handlePairingCodeInput(rawCode) {
    if (state.busyPairing) {
      return;
    }
    const trimmed = String(rawCode || "").trim();
    if (!trimmed) {
      return;
    }
    const feedback = el("pairing-feedback");
    let parsed;
    try {
      parsed = parseBridgePairingCode(trimmed);
    } catch {
      feedback.textContent = "配对码格式无效，应为 bower-pair:v1:<port>:<serverId>:<secret>";
      feedback.className = "feedback is-error";
      return;
    }

    state.busyPairing = true;
    feedback.textContent = "正在验证桌面端签名...";
    feedback.className = "feedback";

    try {
      const result = await bridgeClient.pairWithCode(
        `bower-pair:v1:${parsed.port}:${parsed.serverId}:${parsed.bridgeSecret}`,
      );
      await refreshSwState();
      if (state.summary.totalCount > 0 && result.vault.vaultOpen && result.vault.vaultInstanceKey) {
        state.pendingPairConfirmation = result;
        feedback.textContent = `已验证桌面「${result.vault.vaultLabel || "Bower Vault"}」，请确认绑定后同步`;
        feedback.className = "feedback is-ok";
        renderAll();
        return;
      }
      await finalizePairingBinding(result);
      feedback.textContent = "配对成功";
      feedback.className = "feedback is-ok";
    } catch (err) {
      feedback.textContent =
        err instanceof Error ? `配对失败：${err.message}` : "配对失败，请确认 Bower 桌面端正在运行";
      feedback.className = "feedback is-error";
    } finally {
      state.busyPairing = false;
    }
  }

  async function retrySingleItem(clientClipId) {
    await sendPopupMessage(chromeApi, { type: "bower:popup:retry-item", clientClipId });
    await refreshSwState();
    renderAll();
  }

  async function removeSingleItem(clientClipId) {
    await sendPopupMessage(chromeApi, { type: "bower:popup:delete-item", clientClipId });
    await refreshSwState();
    renderAll();
  }

  async function init() {
    try {
      await assertTrustedStorageAccess(chromeApi);
    } catch {
      state.connectionState = "auth_failed";
      state.pendingPairConfirmation = null;
      renderAll();
      return;
    }
    state.pairing = await getPairingConfig(chromeApi);
    state.pairedVault = await getPairedVault(chromeApi);
    state.port = await getBridgePort(chromeApi);
    await refreshSwState();

    const pairInput = el("pairing-code-input");
    pairInput.addEventListener("input", () => {
      const value = pairInput.value.trim();
      try {
        parseBridgePairingCode(value);
        void handlePairingCodeInput(value);
      } catch {
        // wait until user finishes typing or pastes full pairing code
      }
    });

    el("pair-submit-btn").addEventListener("click", () => {
      void handlePairingCodeInput(pairInput.value);
    });

    el("pair-confirm-btn").addEventListener("click", () => {
      if (state.pendingPairConfirmation) {
        void finalizePairingBinding(state.pendingPairConfirmation);
      }
    });

    el("pair-cancel-btn").addEventListener("click", () => {
      state.pendingPairConfirmation = null;
      bridgeClient.resetSession();
      renderAll();
    });

    el("resume-original-vault-btn").addEventListener("click", async () => {
      await sendPopupMessage(chromeApi, { type: "bower:popup:resume-original-vault" });
      await refreshSwState();
      renderAll();
    });

    el("retarget-vault-btn").addEventListener("click", async () => {
      const displayedPausedGroup = resolveDisplayedPausedGroup();
      const response = await sendPopupMessage(chromeApi, {
        type: "bower:popup:retarget-current-vault",
        vaultInstanceKey: state.activeVaultInstanceKey,
        vaultLabel: state.activeVaultLabel,
        ...(displayedPausedGroup?.sourceVaultInstanceKey
          ? { sourceVaultInstanceKey: displayedPausedGroup.sourceVaultInstanceKey }
          : {}),
      });
      if (response && response.ok === false) {
        if (state.pairing) {
          await startAuthenticatedSse(state.pairing, { refreshIdentity: true });
        }
        await refreshSwState();
        renderAll();
        return;
      }
      await refreshSwState();
      renderAll();
    });

    el("retry-all-btn").addEventListener("click", async () => {
      await sendPopupMessage(chromeApi, { type: "bower:popup:flush" });
      await refreshSwState();
      renderAll();
    });

    el("port-save-btn").addEventListener("click", async () => {
      const normalized = normalizeBridgePort(el("port-input").value);
      const portFeedback = el("port-feedback");
      if (normalized === null) {
        portFeedback.textContent = "端口必须是 1024-65535 的整数";
        portFeedback.className = "feedback is-error";
        return;
      }
      state.port = await setBridgePort(normalized, chromeApi);
      if (state.pairing) {
        state.pairing = await getPairingConfig(chromeApi);
        await startAuthenticatedSse(state.pairing);
      }
      portFeedback.textContent = `已保存端口 ${state.port}`;
      portFeedback.className = "feedback is-ok";
      renderAll();
    });

    el("unpair-btn").addEventListener("click", async () => {
      stopSseStream();
      bridgeClient.resetSession();
      await sendPopupMessage(chromeApi, { type: "bower:popup:unpair" });
      state.pairing = null;
      state.pairedVault = null;
      state.pendingPairConfirmation = null;
      state.vaultIdentityReady = false;
      state.connectionState = "unpaired";
      await refreshSwState();
      renderAll();
      el("pairing-code-input").focus();
    });

    globalThis.addEventListener?.("pagehide", stopSseStream);
    globalThis.addEventListener?.("unload", stopSseStream);

    if (state.pairing) {
      await startAuthenticatedSse(state.pairing);
    } else {
      state.connectionState = "unpaired";
      renderAll();
      pairInput.focus();
    }
  }

  return {
    init,
    getState: () => state,
    handlePairingCodeInput,
    startAuthenticatedSse,
    stopSseStream,
    finalizePairingBinding,
    refreshSwState,
  };
}
