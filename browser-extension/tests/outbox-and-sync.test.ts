import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  BADGE_WARNING_COLOR,
  createExtensionServiceWorker,
  FLUSH_ALARM_NAME,
} from "../background.js";
import { OUTBOX_LEASE_MS, OUTBOX_MAX_ITEMS, OUTBOX_STATUS, OutboxStore } from "../lib/outbox.js";
import { BridgeError } from "../lib/protocol.js";
import {
  getPairedVault,
  getUnpairedConfirmationRequired,
  savePairedVault,
  savePairingConfig,
  setUnpairedConfirmationRequired,
  STORAGE_KEYS,
} from "../lib/storage.js";
import { createMockChrome } from "./helpers/mock-chrome.js";
import { MockIndexedDBFactory } from "./helpers/mock-idb.js";

function makePng(markerByte: number) {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, markerByte, 0x48, 0x44, 0x52,
  ]);
}

function shaHex(bytes: Uint8Array) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

describe("IndexedDB atomic lease outbox, concurrent flush safety, vault mismatch pause, and alarms", () => {
  it("atomically claims in single readwrite tx, recovers after 30s lease expiry, and blocks stale lease deletion", async () => {
    const mockIdb = new MockIndexedDBFactory();
    const outbox = new OutboxStore({ indexedDB: mockIdb });
    const png1 = makePng(1);
    const sha1 = shaHex(png1);
    const vaultA = "a".repeat(64);

    const enq = await outbox.enqueueClip({
      clientClipId: "clip_lease_1",
      targetVaultInstanceKey: vaultA,
      contentSha256: sha1,
      bytes: png1,
      mimeType: "image/png",
      ext: "png",
      now: 1000,
    });
    expect(enq.deduplicated).toBe(false);

    // Duplicate contentSha256 merges via dedup
    const dup = await outbox.enqueueClip({
      clientClipId: "clip_lease_dup",
      targetVaultInstanceKey: vaultA,
      contentSha256: sha1,
      bytes: png1,
      mimeType: "image/png",
      ext: "png",
      now: 1100,
    });
    expect(dup.deduplicated).toBe(true);
    expect(dup.totalCount).toBe(1);

    // Concurrent claimNextDue returns item to only ONE worker
    const [claim1, claim2] = await Promise.all([
      outbox.claimNextDue({ now: 2000, leaseMs: OUTBOX_LEASE_MS }),
      outbox.claimNextDue({ now: 2000, leaseMs: OUTBOX_LEASE_MS }),
    ]);
    expect(claim1).not.toBeNull();
    expect(claim2).toBeNull();

    // Before 30s expires, still not reclaimable
    expect(await outbox.claimNextDue({ now: 2000 + OUTBOX_LEASE_MS - 1 })).toBeNull();

    // After 30s expires, reclaimed with a NEW leaseId
    const reclaimed = await outbox.claimNextDue({ now: 2000 + OUTBOX_LEASE_MS });
    expect(reclaimed).not.toBeNull();
    expect(reclaimed!.leaseId).not.toBe(claim1!.leaseId);

    // Stale leaseId cannot delete reclaimed item
    const staleDel = await outbox.completeClaimed({
      clientClipId: "clip_lease_1",
      leaseId: claim1!.leaseId!,
      targetVaultInstanceKey: vaultA,
      contentSha256: sha1,
    });
    expect(staleDel.deleted).toBe(false);

    // Mismatched vault key or sha cannot delete item
    const wrongVaultDel = await outbox.completeClaimed({
      clientClipId: "clip_lease_1",
      leaseId: reclaimed!.leaseId!,
      targetVaultInstanceKey: "b".repeat(64),
      contentSha256: sha1,
    });
    expect(wrongVaultDel.deleted).toBe(false);

    // Exact match deletes cleanly
    const validDel = await outbox.completeClaimed({
      clientClipId: "clip_lease_1",
      leaseId: reclaimed!.leaseId!,
      targetVaultInstanceKey: vaultA,
      contentSha256: sha1,
    });
    expect(validDel.deleted).toBe(true);
    expect((await outbox.listItems()).length).toBe(0);
  });

  it("enforces 100-item quota", async () => {
    const outbox = new OutboxStore({ indexedDB: new MockIndexedDBFactory() });
    const vaultA = "a".repeat(64);
    for (let i = 0; i < OUTBOX_MAX_ITEMS; i += 1) {
      const bytes = makePng(i);
      // vary bytes length/content so each sha is unique
      const unique = new Uint8Array([...bytes, i & 0xff, (i >> 8) & 0xff]);
      await outbox.enqueueClip({
        clientClipId: `clip_q_${i}`,
        targetVaultInstanceKey: vaultA,
        contentSha256: shaHex(unique),
        bytes: unique,
        mimeType: "image/png",
      });
    }
    const extra = new Uint8Array([...makePng(255), 0xaa, 0xbb]);
    await expect(
      outbox.enqueueClip({
        clientClipId: "clip_q_overflow",
        targetVaultInstanceKey: vaultA,
        contentSha256: shaHex(extra),
        bytes: extra,
        mimeType: "image/png",
      }),
    ).rejects.toMatchObject({ code: "OUTBOX_QUOTA_EXCEEDED" });
  });

  it("ensures concurrent dual flush executes only 1 upload and 1 deletion", async () => {
    const mockIdb = new MockIndexedDBFactory();
    const outbox = new OutboxStore({ indexedDB: mockIdb });
    const vaultA = "a".repeat(64);
    const png = makePng(7);
    const sha = shaHex(png);

    await outbox.enqueueClip({
      clientClipId: "clip_dual_1",
      targetVaultInstanceKey: vaultA,
      contentSha256: sha,
      bytes: png,
      mimeType: "image/png",
      now: 100,
    });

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

    let uploadCalls = 0;
    const fakeBridgeClient = {
      resetSession: () => undefined,
      openSession: async () => ({
        ok: true,
        vaultOpen: true,
        vaultInstanceKey: vaultA,
        vaultLabel: "Vault A",
        pairedAt: "2026-12-14T00:00:00.000Z",
      }),
      uploadClip: async (_pairing: unknown, req: { meta: { clientClipId: string; contentSha256: string }; targetVaultInstanceKey: string }) => {
        uploadCalls += 1;
        await new Promise((r) => setTimeout(r, 20));
        return {
          ok: true,
          targetVaultInstanceKey: req.targetVaultInstanceKey,
          clientClipId: req.meta.clientClipId,
          contentSha256: req.meta.contentSha256,
          outcome: "created",
          idempotentHit: false,
          alreadyExists: false,
          inspirationId: "insp_1",
        };
      },
    };

    const sw = createExtensionServiceWorker({
      chromeApi,
      outbox,
      bridgeClient: fakeBridgeClient,
      nowFn: () => 1000,
    });

    await Promise.all([sw.flushOutbox(), sw.flushOutbox()]);
    expect(uploadCalls).toBe(1);
    expect((await outbox.listItems()).length).toBe(0);
  });

  it("pauses queue with orange ! badge on 409 VAULT_TARGET_MISMATCH and supports resume-original and retarget actions", async () => {
    const mockIdb = new MockIndexedDBFactory();
    const outbox = new OutboxStore({ indexedDB: mockIdb });
    const vaultA = "a".repeat(64);
    const vaultB = "b".repeat(64);
    const png1 = makePng(11);
    const png2 = makePng(12);

    await outbox.enqueueClip({
      clientClipId: "clip_mismatch_1",
      targetVaultInstanceKey: vaultA,
      contentSha256: shaHex(png1),
      bytes: png1,
      mimeType: "image/png",
      now: 100,
    });
    await outbox.enqueueClip({
      clientClipId: "clip_mismatch_2",
      targetVaultInstanceKey: vaultA,
      contentSha256: shaHex(png2),
      bytes: png2,
      mimeType: "image/png",
      now: 200,
    });

    const { chromeApi, state } = createMockChrome({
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

    let activeDesktopVault = vaultB;
    const fakeBridgeClient = {
      resetSession: () => undefined,
      openSession: async () => ({
        ok: true,
        vaultOpen: true,
        vaultInstanceKey: activeDesktopVault,
        vaultLabel: activeDesktopVault === vaultB ? "Vault B" : "Vault A",
        pairedAt: "2026-12-14T00:00:00.000Z",
      }),
      uploadClip: async (
        _pairing: unknown,
        req: { meta: { clientClipId: string; contentSha256: string }; targetVaultInstanceKey: string },
      ) => {
        if (req.targetVaultInstanceKey !== activeDesktopVault) {
          throw new BridgeError("VAULT_TARGET_MISMATCH", "Desktop vault switched", {
            status: 409,
            details: {
              activeVaultInstanceKey: activeDesktopVault,
              activeVaultLabel: "Vault B",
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
      outbox,
      bridgeClient: fakeBridgeClient,
      nowFn: () => 500,
    });
    await sw.boot();
    await sw.flushOutbox();

    expect(state.badgeText).toBe("!");
    expect(state.badgeColor).toBe(BADGE_WARNING_COLOR);
    const itemsAfterPause = await outbox.listItems();
    expect(itemsAfterPause.every((i) => i.status === OUTBOX_STATUS.PAUSED_VAULT_MISMATCH)).toBe(
      true,
    );

    const popupSender = {
      id: state.runtimeId,
      url: `chrome-extension://${state.runtimeId}/popup.html`,
    };

    // Option 1: user switches back to Vault A and clicks "切回原库继续同步"
    activeDesktopVault = vaultA;
    await sw.handleMessage({ type: "bower:popup:resume-original-vault" }, popupSender);
    expect((await outbox.listItems()).length).toBe(0);
    expect(state.badgeText).toBe("");

    // Re-seed paused item and test Option 2: user clicks "显式改投当前库" (Vault B)
    activeDesktopVault = vaultB;
    await outbox.enqueueClip({
      clientClipId: "clip_retarget_1",
      targetVaultInstanceKey: vaultA,
      contentSha256: shaHex(png1),
      bytes: png1,
      mimeType: "image/png",
      now: 400,
    });
    await sw.flushOutbox();
    expect(state.badgeText).toBe("!");

    await sw.handleMessage(
      {
        type: "bower:popup:retarget-current-vault",
        vaultInstanceKey: vaultB,
        vaultLabel: "Vault B",
      },
      popupSender,
    );
    expect((await outbox.listItems()).length).toBe(0);
    expect(state.badgeText).toBe("");
  });

  it("idempotently schedules 1-minute chrome.alarms flush", async () => {
    const { chromeApi, state } = createMockChrome();
    const outbox = new OutboxStore({ indexedDB: new MockIndexedDBFactory() });
    const sw = createExtensionServiceWorker({ chromeApi, outbox });

    await sw.boot();
    expect(state.alarms.get(FLUSH_ALARM_NAME)).toEqual({
      name: FLUSH_ALARM_NAME,
      periodInMinutes: 1,
    });

    const createdSecondTime = await sw.ensureFlushAlarm();
    expect(createdSecondTime).toBe(false);
    expect(state.alarms.size).toBe(1);
  });

  it("deduplicates queued clips only within the same target Vault", async () => {
    const outbox = new OutboxStore({ indexedDB: new MockIndexedDBFactory() });
    const png = makePng(31);
    const sha = shaHex(png);
    const vaultA = "a".repeat(64);
    const vaultB = "b".repeat(64);

    const firstA = await outbox.enqueueClip({
      clientClipId: "clip_dedupe_a1",
      targetVaultInstanceKey: vaultA,
      contentSha256: sha,
      bytes: png,
      now: 10,
    });
    expect(firstA.deduplicated).toBe(false);
    const secondA = await outbox.enqueueClip({
      clientClipId: "clip_dedupe_a2",
      targetVaultInstanceKey: vaultA,
      contentSha256: sha,
      bytes: png,
      now: 20,
    });
    expect(secondA.deduplicated).toBe(true);

    const firstB = await outbox.enqueueClip({
      clientClipId: "clip_dedupe_b1",
      targetVaultInstanceKey: vaultB,
      contentSha256: sha,
      bytes: png,
      now: 30,
    });
    expect(firstB.deduplicated).toBe(false);

    const firstUnbound = await outbox.enqueueClip({
      clientClipId: "clip_dedupe_u1",
      contentSha256: sha,
      bytes: png,
      now: 40,
    });
    expect(firstUnbound.deduplicated).toBe(false);
    const secondUnbound = await outbox.enqueueClip({
      clientClipId: "clip_dedupe_u2",
      contentSha256: sha,
      bytes: png,
      now: 50,
    });
    expect(secondUnbound.deduplicated).toBe(true);
    expect((await outbox.listItems()).length).toBe(3);
  });

  it("binds retarget mutations to the displayed source group and verifies the live destination", async () => {
    const outbox = new OutboxStore({ indexedDB: new MockIndexedDBFactory() });
    const vaultA = "a".repeat(64);
    const vaultB = "b".repeat(64);
    const vaultC = "c".repeat(64);
    const pngA1 = makePng(41);
    const pngA2 = makePng(42);
    const pngB1 = makePng(43);
    await outbox.enqueueClip({
      clientClipId: "clip_group_a1",
      targetVaultInstanceKey: vaultA,
      contentSha256: shaHex(pngA1),
      bytes: pngA1,
      now: 100,
    });
    await outbox.enqueueClip({
      clientClipId: "clip_group_a2",
      targetVaultInstanceKey: vaultA,
      contentSha256: shaHex(pngA2),
      bytes: pngA2,
      now: 200,
    });
    await outbox.enqueueClip({
      clientClipId: "clip_group_b1",
      targetVaultInstanceKey: vaultB,
      contentSha256: shaHex(pngB1),
      bytes: pngB1,
      now: 300,
    });
    const claimA = await outbox.claimNextDue({ now: 400 });
    if (!claimA) throw new Error("Expected claim for Vault A");
    await outbox.pauseForVaultMismatch({
      clientClipId: claimA.clientClipId,
      leaseId: claimA.leaseId,
      errorMessage: "Desktop switched",
    });
    const claimB = await outbox.claimNextDue({ now: 500 });
    if (!claimB) throw new Error("Expected claim for Vault B");
    expect(claimB.clientClipId).toBe("clip_group_b1");
    await outbox.pauseForVaultMismatch({
      clientClipId: claimB.clientClipId,
      leaseId: claimB.leaseId,
      errorMessage: "Desktop switched",
    });
    expect(
      (await outbox.listItems()).every(
        (item) => item.status === OUTBOX_STATUS.PAUSED_VAULT_MISMATCH,
      ),
    ).toBe(true);

    const { chromeApi, state } = createMockChrome({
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
    const uploadedTargets: string[] = [];
    const fakeBridgeClient = {
      resetSession: () => undefined,
      openSession: async () => ({
        ok: true,
        vaultOpen: true,
        vaultInstanceKey: vaultC,
        vaultLabel: "Vault C",
        pairedAt: "2026-12-14T00:00:00.000Z",
      }),
      uploadClip: async (
        _pairing: unknown,
        req: {
          targetVaultInstanceKey: string;
          meta: { clientClipId: string; contentSha256: string };
        },
      ) => {
        uploadedTargets.push(req.targetVaultInstanceKey);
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
      outbox,
      bridgeClient: fakeBridgeClient,
      nowFn: () => 1000,
    });
    await sw.boot();
    const popupSender = {
      id: state.runtimeId,
      url: `chrome-extension://${state.runtimeId}/popup.html`,
    };

    await expect(
      sw.handleMessage(
        {
          type: "bower:popup:retarget-current-vault",
          vaultInstanceKey: vaultA,
          vaultLabel: "Vault A",
        },
        popupSender,
      ),
    ).rejects.toMatchObject({ code: "VAULT_DESTINATION_CHANGED" });
    expect((await outbox.listItems()).length).toBe(3);

    const response = await sw.handleMessage(
      {
        type: "bower:popup:retarget-current-vault",
        vaultInstanceKey: vaultC,
        vaultLabel: "Vault C",
        sourceVaultInstanceKey: vaultA,
      },
      popupSender,
    );
    expect(response).toMatchObject({ ok: true });
    expect(uploadedTargets).toEqual([vaultC, vaultC]);
    const remaining = await outbox.listItems();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toMatchObject({
      clientClipId: "clip_group_b1",
      targetVaultInstanceKey: vaultB,
      status: OUTBOX_STATUS.PAUSED_VAULT_MISMATCH,
    });
  });

  it("auto-binds unbound clips only when pre-pair confirmation is not required", async () => {
    const vaultC = "c".repeat(64);
    const png = makePng(51);
    const sha = shaHex(png);
    const pairing = {
      port: 39482,
      serverId: "srv_1",
      bridgeSecret: "BridgeSecret_1234567890",
    };

    const runFlush = async (confirmationRequired: boolean) => {
      const outbox = new OutboxStore({ indexedDB: new MockIndexedDBFactory() });
      await outbox.enqueueClip({
        clientClipId: `clip_unbound_${confirmationRequired ? "pending" : "auto"}`,
        contentSha256: sha,
        bytes: png,
        now: 10,
      });
      const { chromeApi } = createMockChrome({
        initialLocal: {
          [STORAGE_KEYS.PAIRING]: pairing,
          ...(confirmationRequired ? { [STORAGE_KEYS.UNPAIRED_CONFIRMATION]: true } : {}),
        },
      });
      let uploaded = 0;
      const fakeBridgeClient = {
        resetSession: () => undefined,
        openSession: async () => ({
          ok: true,
          vaultOpen: true,
          vaultInstanceKey: vaultC,
          vaultLabel: "Vault C",
          pairedAt: "2026-12-14T00:00:00.000Z",
        }),
        uploadClip: async (
          _pairing: unknown,
          req: {
            targetVaultInstanceKey: string;
            meta: { clientClipId: string; contentSha256: string };
          },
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
        outbox,
        bridgeClient: fakeBridgeClient,
        nowFn: () => 1000,
      });
      await sw.boot();
      await sw.flushOutbox();
      return { outbox, chromeApi, uploaded };
    };

    const auto = await runFlush(false);
    expect(auto.uploaded).toBe(1);
    expect((await auto.outbox.listItems()).length).toBe(0);
    expect((await getPairedVault(auto.chromeApi))?.vaultInstanceKey).toBe(vaultC);

    const pending = await runFlush(true);
    expect(pending.uploaded).toBe(0);
    const pendingItems = await pending.outbox.listItems();
    expect(pendingItems).toHaveLength(1);
    expect(pendingItems[0]?.targetVaultInstanceKey).toBeNull();
    expect(await getPairedVault(pending.chromeApi)).toBeNull();

    const { chromeApi: confirmChrome } = createMockChrome({
      initialLocal: { [STORAGE_KEYS.PAIRING]: pairing },
    });
    await setUnpairedConfirmationRequired(true, confirmChrome);
    expect(await getUnpairedConfirmationRequired(confirmChrome)).toBe(true);
    await setUnpairedConfirmationRequired(false, confirmChrome);
    expect(await getUnpairedConfirmationRequired(confirmChrome)).toBe(false);
  });

  it("fails closed when TRUSTED_CONTEXTS storage restriction is unavailable and retries failed boot", async () => {
    const { chromeApi, state } = createMockChrome();
    const originalSetAccessLevel = chromeApi.storage.local.setAccessLevel;
    let restrictionFails = true;
    chromeApi.storage.local.setAccessLevel = async (opts: { accessLevel: string }) => {
      if (restrictionFails) {
        throw new Error("setAccessLevel rejected");
      }
      return originalSetAccessLevel(opts);
    };

    await expect(
      savePairingConfig(
        { port: 39482, serverId: "srv_1", bridgeSecret: "SecretToken_1234567890" },
        chromeApi,
      ),
    ).rejects.toMatchObject({ code: "STORAGE_ACCESS_UNVERIFIED" });
    await expect(
      savePairedVault({ vaultInstanceKey: "b".repeat(64), vaultLabel: "Vault B" }, chromeApi),
    ).rejects.toMatchObject({ code: "STORAGE_ACCESS_UNVERIFIED" });
    expect(state.localStore.size).toBe(0);

    const outbox = new OutboxStore({ indexedDB: new MockIndexedDBFactory() });
    const sw = createExtensionServiceWorker({ chromeApi, outbox });
    await expect(sw.boot()).rejects.toMatchObject({ code: "STORAGE_ACCESS_UNVERIFIED" });

    restrictionFails = false;
    await expect(sw.boot()).resolves.toBeUndefined();
    await savePairingConfig(
      { port: 39482, serverId: "srv_1", bridgeSecret: "SecretToken_1234567890" },
      chromeApi,
    );
    expect(state.localStore.has(STORAGE_KEYS.PAIRING)).toBe(true);
  });

  it("clears cached boot failure after transient DNR initialization failure", async () => {
    const { chromeApi } = createMockChrome();
    const originalGetSessionRules = chromeApi.declarativeNetRequest.getSessionRules;
    let failDnr = true;
    chromeApi.declarativeNetRequest.getSessionRules = async () => {
      if (failDnr) {
        failDnr = false;
        throw new Error("DNR initialization failed");
      }
      return originalGetSessionRules();
    };
    const sw = createExtensionServiceWorker({
      chromeApi,
      outbox: new OutboxStore({ indexedDB: new MockIndexedDBFactory() }),
    });
    await expect(sw.boot()).rejects.toThrow("DNR initialization failed");
    await expect(sw.boot()).resolves.toBeUndefined();
  });
});
