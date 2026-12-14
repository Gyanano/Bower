import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { createExtensionServiceWorker } from "../background.js";
import { OutboxStore } from "../lib/outbox.js";
import { createPopupController } from "../lib/popup-controller.js";
import { BridgeError, bytesToBase64 } from "../lib/protocol.js";
import {
  getPairedVault,
  getUnpairedConfirmationRequired,
  STORAGE_KEYS,
} from "../lib/storage.js";
import { createMockChrome } from "./helpers/mock-chrome.js";
import { MockDocument, MockEvent } from "./helpers/mock-dom.js";
import { MockIndexedDBFactory } from "./helpers/mock-idb.js";

const EXT_ROOT = path.resolve(import.meta.dirname, "..");

function buildPopupDocument() {
  const doc = new MockDocument();
  const ids = [
    "status-dot",
    "status-badge",
    "status-detail",
    "synced-count-badge",
    "open-bower-link",
    "unpair-btn",
    "pairing-section",
    "pairing-code-input",
    "pair-submit-btn",
    "pairing-feedback",
    "pair-confirm-card",
    "pair-confirm-vault-label",
    "pair-confirm-btn",
    "pair-cancel-btn",
    "mismatch-card",
    "mismatch-message",
    "resume-original-vault-btn",
    "retarget-vault-btn",
    "outbox-count-pill",
    "retry-all-btn",
    "outbox-list",
    "port-pill",
    "port-input",
    "port-save-btn",
    "port-feedback",
  ];
  for (const id of ids) {
    const tag = id.includes("btn")
      ? "button"
      : id.includes("input")
        ? "input"
        : id === "open-bower-link"
          ? "a"
          : "div";
    const el = doc.createElement(tag);
    el.setAttribute("id", id);
    doc.body.appendChild(el);
  }
  return doc;
}

describe("Shadow DOM overlay isolation, 4+1 states, popup SSE/1-step pairing, and asset hygiene", () => {
  it("isolates content UI inside #bower-ext-root Shadow DOM with :host { all: initial; }, 0 global styles, and 5s deep-link cooldown", () => {
    const doc = new MockDocument();
    const sentMessages: unknown[] = [];
    const chromeMock = {
      runtime: {
        id: "ext-test",
        lastError: null,
        onMessage: { addListener: () => undefined },
        sendMessage: (msg: unknown, cb?: (res: unknown) => void) => {
          sentMessages.push(msg);
          cb?.({ ok: true, state: "synced" });
        },
      },
    };

    const contentSource = fs.readFileSync(path.join(EXT_ROOT, "content.js"), "utf8");
    const sandbox = {
      document: doc,
      chrome: chromeMock,
      location: { href: "https://dribbble.com/shots/999" },
      Element: doc.body.constructor,
      setTimeout,
      clearTimeout,
      Date,
      Math,
    };
    vm.runInNewContext(contentSource, sandbox);

    const api = (sandbox as Record<string, unknown>).__BOWER_CLIPPER_CONTENT__ as {
      ROOT_ID: string;
      renderFeedback: (fb: { state: string; pendingCount?: number; message?: string }) => void;
      positionHoverButton: (img: unknown) => void;
    };

    // Render all 4+1 + failure states into Shadow DOM
    api.renderFeedback({ state: "synced" });
    const host = doc.getElementById("bower-ext-root")!;
    expect(host).not.toBeNull();
    expect(host.shadowRoot).not.toBeNull();
    expect(host.shadowRoot!.mode).toBe("open");

    // Zero global <style> tags injected into document.head or document.body
    expect(doc.head.querySelectorAll("style")).toHaveLength(0);
    expect(doc.body.querySelectorAll("style")).toHaveLength(0);
    const shadowStyles = host.shadowRoot!.querySelectorAll("style");
    expect(shadowStyles).toHaveLength(1);
    expect(shadowStyles[0]!.textContent).toContain(":host {");
    expect(shadowStyles[0]!.textContent).toContain("all: initial;");

    expect(host.shadowRoot!.querySelector(".bower-toast-msg")!.textContent).toBe("✓ 已收进 Bower");

    api.renderFeedback({ state: "deduped" });
    expect(host.shadowRoot!.querySelector(".bower-toast-msg")!.textContent).toBe("已在库中（自动去重）");

    api.renderFeedback({ state: "queued_offline", pendingCount: 3 });
    expect(host.shadowRoot!.querySelector(".bower-toast-msg")!.textContent).toBe(
      "已暂存（3 张）· 打开 Bower 自动入库",
    );
    const openLink = host.shadowRoot!.querySelector(".bower-toast-link")!;
    expect(openLink.href).toBe("bower://open?source=extension&action=sync");

    // Synchronous 5s deep-link cooldown without await
    const firstClick = openLink.click({ isTrusted: true });
    expect(firstClick.defaultPrevented).toBe(false);
    const rapidSecondClick = openLink.click({ isTrusted: true });
    expect(rapidSecondClick.defaultPrevented).toBe(true);

    api.renderFeedback({ state: "queued_unpaired", pendingCount: 2 });
    expect(host.shadowRoot!.querySelector(".bower-toast-msg")!.textContent).toBe(
      "已暂存（2 张）· 首次使用需配对 1 次",
    );
    expect(host.shadowRoot!.querySelector(".bower-toast-link")!.href).toBe(
      "bower://pair?source=extension",
    );

    api.renderFeedback({ state: "paused_mismatch" });
    expect(host.shadowRoot!.querySelector(".bower-toast-msg")!.textContent).toBe(
      "待确认：桌面已切库，请点扩展图标选择投递目标",
    );

    api.renderFeedback({ state: "capture_failed" });
    expect(host.shadowRoot!.querySelector(".bower-toast-msg")!.textContent).toContain(
      "Ctrl+V 粘贴",
    );

    // Real <img> hover button click guard: untrusted click ignored, trusted click sends clip message
    const img = doc.createElement("img");
    img.src = "https://cdn.example.com/fallback.png";
    img.currentSrc = "https://cdn.example.com/webp-current.webp";
    img.setAttribute("alt", "Hero Shot");
    doc.body.appendChild(img);
    api.positionHoverButton(img);

    const floatBtn = host.shadowRoot!.querySelector(".bower-float-btn")!;
    floatBtn.click({ isTrusted: false });
    expect(sentMessages).toHaveLength(0);

    floatBtn.click({ isTrusted: true });
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0]).toMatchObject({
      type: "bower:clip-image",
      trigger: "overlay-button",
      userAction: true,
      imgBound: true,
      imageUrl: "https://cdn.example.com/webp-current.webp",
    });
  });

  it("hides bower://open when paired online, streams encrypted SSE, and shows vaultLabel confirmation for pre-paired clips", async () => {
    const validPng = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]);
    const dataUrl = `data:image/png;base64,${bytesToBase64(validPng)}`;
    const mockIdb = new MockIndexedDBFactory();
    const { chromeApi, state } = createMockChrome();

    const fakeBridgeClient = {
      resetSession: () => undefined,
      pairWithCode: async () => ({
        pairing: {
          port: 39482,
          serverId: "srv_1",
          bridgeSecret: "BridgeSecret_1234567890",
          pairedAt: "2026-12-14T00:00:00.000Z",
        },
        vault: {
          vaultOpen: true,
          vaultInstanceKey: "c".repeat(64),
          vaultLabel: "Design Vault C",
        },
      }),
      openSession: async () => ({
        ok: true,
        vaultOpen: true,
        vaultInstanceKey: "c".repeat(64),
        vaultLabel: "Design Vault C",
        pairedAt: "2026-12-14T00:00:00.000Z",
      }),
      subscribeEvents: async (
        _pairing: unknown,
        { onEvent }: { onEvent: (e: { type: string; vaultOpen: boolean; syncedCountDelta?: number; ts: string }) => void },
      ) => {
        onEvent({
          type: "clip:synced",
          vaultOpen: true,
          syncedCountDelta: 2,
          ts: "2026-12-14T00:00:03.000Z",
        });
      },
      uploadClip: async (
        _pairing: unknown,
        req: { targetVaultInstanceKey: string; meta: { clientClipId: string; contentSha256: string } },
      ) => ({
        ok: true,
        targetVaultInstanceKey: req.targetVaultInstanceKey,
        clientClipId: req.meta.clientClipId,
        contentSha256: req.meta.contentSha256,
        outcome: "created",
        idempotentHit: false,
        alreadyExists: false,
        inspirationId: "insp_pre_1",
      }),
    };

    const sw = createExtensionServiceWorker({
      chromeApi,
      outbox: new OutboxStore({ indexedDB: mockIdb }),
      bridgeClient: fakeBridgeClient,
    });
    sw.registerListeners();
    await sw.boot();

    // Capture a clip while unpaired -> queued_unpaired in IDB
    const clipRes = await sw.handleClipAction({
      tabId: 1,
      frameId: 0,
      imageUrl: dataUrl,
      pageUrl: "https://example.com/",
      title: "Pre-pair Shot",
    });
    expect(clipRes.state).toBe("queued_unpaired");
    expect(clipRes.pendingCount).toBe(1);

    const doc = buildPopupDocument();
    const popup = createPopupController({
      document: doc,
      chromeApi,
      bridgeClient: fakeBridgeClient,
    });
    await popup.init();

    // Unpaired state auto-focuses input
    const input = doc.getElementById("pairing-code-input")!;
    expect(input.focused).toBe(true);

    // Pasting pairing code triggers challenge + shows decrypted vaultLabel confirmation card
    input.value = "bower-pair:v1:39482:srv_1:BridgeSecret_1234567890";
    input.dispatchEvent(new MockEvent("input", { target: input }));
    await new Promise((r) => setTimeout(r, 20));

    const confirmCard = doc.getElementById("pair-confirm-card")!;
    expect(confirmCard.hidden).toBe(false);
    expect(doc.getElementById("pair-confirm-vault-label")!.textContent).toContain("Design Vault C");

    // Confirming binds vault and flushes 0ms -> online SSE updates synced count and hides bower://open
    doc.getElementById("pair-confirm-btn")!.click();
    await new Promise((r) => setTimeout(r, 30));

    expect(state.localStore.has(STORAGE_KEYS.PAIRING)).toBe(true);
    expect(doc.getElementById("open-bower-link")!.hidden).toBe(true);
    expect(doc.getElementById("status-badge")!.textContent).toBe("已连接");
    expect(doc.getElementById("synced-count-badge")!.textContent).toBe("本次已同步 2");
    expect((await sw.outbox.listItems()).length).toBe(0);
  });

  it("keeps pre-pair clips unbound until the user confirms the newly opened Vault, then binds and syncs", async () => {
    const validPng = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52,
    ]);
    const dataUrl = `data:image/png;base64,${bytesToBase64(validPng)}`;
    const mockIdb = new MockIndexedDBFactory();
    const { chromeApi, state } = createMockChrome();
    let liveVaultOpen = false;
    let uploaded = 0;
    const vaultC = "c".repeat(64);
    const fakeBridgeClient = {
      resetSession: () => undefined,
      pairWithCode: async () => ({
        pairing: {
          port: 39482,
          serverId: "srv_1",
          bridgeSecret: "BridgeSecret_1234567890",
          pairedAt: "2026-12-14T00:00:00.000Z",
        },
        vault: { vaultOpen: false, vaultInstanceKey: null, vaultLabel: null },
        sessionId: "sess_pair",
      }),
      openSession: async () => ({
        ok: true,
        vaultOpen: liveVaultOpen,
        vaultInstanceKey: liveVaultOpen ? vaultC : null,
        vaultLabel: liveVaultOpen ? "Design Vault C" : null,
        pairedAt: "2026-12-14T00:00:00.000Z",
      }),
      subscribeEvents: async () => undefined,
      uploadClip: async (
        _pairing: unknown,
        req: { targetVaultInstanceKey: string; meta: { clientClipId: string; contentSha256: string } },
      ) => {
        uploaded += 1;
        return {
          ok: true,
          targetVaultInstanceKey: req.targetVaultInstanceKey,
          clientClipId: req.meta.clientClipId,
          contentSha256: req.meta.contentSha256,
          outcome: "created",
          idempotentHit: false,
          alreadyExists: false,
          inspirationId: `insp_${req.meta.clientClipId}`,
        };
      },
    };
    const sw = createExtensionServiceWorker({
      chromeApi,
      outbox: new OutboxStore({ indexedDB: mockIdb }),
      bridgeClient: fakeBridgeClient,
    });
    sw.registerListeners();
    await sw.boot();
    const clipRes = await sw.handleClipAction({
      tabId: 1,
      frameId: 0,
      imageUrl: dataUrl,
      pageUrl: "https://example.com/",
      title: "Pre-pair Clip",
    });
    expect(clipRes.state).toBe("queued_unpaired");

    const doc = buildPopupDocument();
    const popup = createPopupController({
      document: doc,
      chromeApi,
      bridgeClient: fakeBridgeClient,
    });
    await popup.init();
    const input = doc.getElementById("pairing-code-input")!;
    input.value = "bower-pair:v1:39482:srv_1:BridgeSecret_1234567890";
    input.dispatchEvent(new MockEvent("input", { target: input }));
    await new Promise((r) => setTimeout(r, 30));

    expect(state.localStore.has(STORAGE_KEYS.PAIRING)).toBe(true);
    expect(state.localStore.has(STORAGE_KEYS.PAIRED_VAULT)).toBe(false);
    expect(await getUnpairedConfirmationRequired(chromeApi)).toBe(true);
    expect(uploaded).toBe(0);
    const queuedItems = await sw.outbox.listItems();
    expect(queuedItems).toHaveLength(1);
    expect(queuedItems[0]?.targetVaultInstanceKey).toBeNull();

    liveVaultOpen = true;
    const doc2 = buildPopupDocument();
    const popup2 = createPopupController({
      document: doc2,
      chromeApi,
      bridgeClient: fakeBridgeClient,
    });
    await popup2.init();
    await new Promise((r) => setTimeout(r, 30));

    expect(doc2.getElementById("pair-confirm-card")!.hidden).toBe(false);
    expect(doc2.getElementById("pair-confirm-vault-label")!.textContent).toContain("Design Vault C");
    expect(uploaded).toBe(0);
    expect((await sw.outbox.listItems()).length).toBe(1);
    expect(state.localStore.has(STORAGE_KEYS.PAIRED_VAULT)).toBe(false);

    doc2.getElementById("pair-confirm-btn")!.click();
    await new Promise((r) => setTimeout(r, 50));
    expect(uploaded).toBe(1);
    expect((await sw.outbox.listItems()).length).toBe(0);
    expect(await getUnpairedConfirmationRequired(chromeApi)).toBe(false);
    expect((await getPairedVault(chromeApi))?.vaultInstanceKey).toBe(vaultC);
  });

  it("refreshes the active Vault identity on SSE availability changes before enabling retarget", async () => {
    const validPng = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52,
    ]);
    const vaultA = "a".repeat(64);
    const vaultB = "b".repeat(64);
    const mockIdb = new MockIndexedDBFactory();
    const { chromeApi } = createMockChrome({
      initialLocal: {
        [STORAGE_KEYS.PAIRING]: {
          port: 39482,
          serverId: "srv_1",
          bridgeSecret: "BridgeSecret_1234567890",
        },
        [STORAGE_KEYS.PAIRED_VAULT]: {
          vaultInstanceKey: vaultA,
          vaultLabel: "Vault A",
        },
      },
    });
    let activeVault = { key: vaultA, label: "Vault A" };
    let identityGate: Promise<void> | null = null;
    let capturedOnEvent:
      | ((event: { type: string; vaultOpen: boolean; ts: string }) => void)
      | null = null;
    const fakeBridgeClient = {
      resetSession: () => undefined,
      openSession: async () => {
        if (identityGate) {
          await identityGate;
        }
        return {
          ok: true,
          vaultOpen: true,
          vaultInstanceKey: activeVault.key,
          vaultLabel: activeVault.label,
          pairedAt: "2026-12-14T00:00:00.000Z",
        };
      },
      subscribeEvents: async (
        _pairing: unknown,
        handlers: {
          signal?: AbortSignal;
          onEvent?: (event: { type: string; vaultOpen: boolean; ts: string }) => void;
        },
      ) => {
        capturedOnEvent = handlers.onEvent ?? null;
        await new Promise<void>((resolve) => {
          if (handlers.signal?.aborted) {
            resolve();
            return;
          }
          handlers.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
      },
      uploadClip: async (
        _pairing: unknown,
        req: { targetVaultInstanceKey: string; meta: { clientClipId: string; contentSha256: string } },
      ) => {
        if (req.targetVaultInstanceKey !== activeVault.key) {
          throw new BridgeError("VAULT_TARGET_MISMATCH", "Desktop vault switched", {
            status: 409,
            details: {
              activeVaultInstanceKey: activeVault.key,
              activeVaultLabel: activeVault.label,
            },
          });
        }
        return {
          ok: true,
          targetVaultInstanceKey: req.targetVaultInstanceKey,
          clientClipId: req.meta.clientClipId,
          contentSha256: req.meta.contentSha256,
          outcome: "created",
          idempotentHit: false,
          alreadyExists: false,
          inspirationId: `insp_${req.meta.clientClipId}`,
        };
      },
    };
    const sw = createExtensionServiceWorker({
      chromeApi,
      outbox: new OutboxStore({ indexedDB: mockIdb }),
      bridgeClient: fakeBridgeClient,
    });
    sw.registerListeners();
    await sw.boot();
    const doc = buildPopupDocument();
    const popup = createPopupController({
      document: doc,
      chromeApi,
      bridgeClient: fakeBridgeClient,
    });
    await popup.init();
    await new Promise((r) => setTimeout(r, 20));
    expect(popup.getState().activeVaultInstanceKey).toBe(vaultA);
    expect(doc.getElementById("mismatch-card")!.hidden).toBe(true);
    expect(capturedOnEvent).not.toBeNull();

    await sw.outbox.enqueueClip({
      clientClipId: "clip_switch_1",
      targetVaultInstanceKey: vaultA,
      contentSha256: crypto.createHash("sha256").update(validPng).digest("hex"),
      bytes: validPng,
      mimeType: "image/png",
      ext: "png",
      now: 100,
    });
    activeVault = { key: vaultB, label: "Vault B" };
    let releaseIdentity!: () => void;
    identityGate = new Promise<void>((resolve) => {
      releaseIdentity = resolve;
    });
    capturedOnEvent?.({
      type: "vault:availability",
      vaultOpen: true,
      ts: "2026-12-14T00:00:05.000Z",
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(popup.getState().activeVaultInstanceKey).toBe(vaultA);
    expect(popup.getState().vaultIdentityReady).toBe(false);
    expect(doc.getElementById("mismatch-card")!.hidden).toBe(true);
    expect(doc.getElementById("retarget-vault-btn")!.disabled).toBe(true);

    releaseIdentity();
    await new Promise((r) => setTimeout(r, 30));
    expect(popup.getState().activeVaultInstanceKey).toBe(vaultB);
    expect(popup.getState().vaultIdentityReady).toBe(true);
    expect(doc.getElementById("mismatch-card")!.hidden).toBe(false);
    expect(doc.getElementById("retarget-vault-btn")!.disabled).toBe(false);

    doc.getElementById("retarget-vault-btn")!.click();
    await new Promise((r) => setTimeout(r, 50));
    expect((await getPairedVault(chromeApi))?.vaultInstanceKey).toBe(vaultB);
  });

  it("aborts popup initialization when trusted storage access cannot be restricted", async () => {
    const { chromeApi } = createMockChrome();
    chromeApi.storage.local.setAccessLevel = async () => {
      throw new Error("storage restriction unavailable");
    };
    const doc = buildPopupDocument();
    const popup = createPopupController({
      document: doc,
      chromeApi,
      bridgeClient: {
        resetSession: () => undefined,
        openSession: async () => ({
          ok: true,
          vaultOpen: false,
          vaultInstanceKey: null,
          vaultLabel: null,
          pairedAt: "2026-12-14T00:00:00.000Z",
        }),
        subscribeEvents: async () => undefined,
      },
    });
    await popup.init();
    expect(popup.getState().connectionState).toBe("auth_failed");
    expect(popup.getState().pairing).toBeNull();
    expect(doc.getElementById("status-badge")!.textContent).toBe("认证失效");
  });

  it("verifies slim icons (<30 KB total, BowerLogo.png deleted), manifest v0.3.0, zero telemetry, and zero innerHTML/EventSource/sync", () => {
    expect(fs.existsSync(path.join(EXT_ROOT, "BowerLogo.png"))).toBe(false);

    const sizes = [16, 32, 48, 128];
    let totalBytes = 0;
    for (const s of sizes) {
      const iconPath = path.join(EXT_ROOT, "icons", `icon-${s}.png`);
      expect(fs.existsSync(iconPath)).toBe(true);
      const buf = fs.readFileSync(iconPath);
      expect(buf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      totalBytes += buf.byteLength;
    }
    expect(totalBytes).toBeLessThan(30 * 1024);

    const manifest = JSON.parse(fs.readFileSync(path.join(EXT_ROOT, "manifest.json"), "utf8"));
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.version).toBe("0.3.0");
    expect(manifest.permissions).toEqual([
      "contextMenus",
      "storage",
      "scripting",
      "alarms",
      "declarativeNetRequestWithHostAccess",
    ]);
    expect(manifest.host_permissions).toEqual([
      "http://127.0.0.1/*",
      "http://localhost/*",
      "http://*/*",
      "https://*/*",
    ]);
    expect(JSON.stringify(manifest)).not.toContain("BowerLogo.png");

    // Static hygiene scan over all production extension files (excluding tests/)
    const prodFiles = [
      "manifest.json",
      "background.js",
      "content.js",
      "popup.html",
      "popup.js",
      "lib/protocol.js",
      "lib/storage.js",
      "lib/bridge-client.js",
      "lib/capture.js",
      "lib/outbox.js",
      "lib/popup-controller.js",
    ];
    for (const rel of prodFiles) {
      const src = fs.readFileSync(path.join(EXT_ROOT, rel), "utf8");
      expect(src).not.toMatch(/telemetry|system\/logs|emitExtensionTelemetry/i);
      expect(src).not.toContain("BowerLogo.png");
      expect(src).not.toContain("chrome.storage.sync");
      expect(src).not.toContain("EventSource");
      expect(src).not.toContain("innerHTML");
    }
  });
});
