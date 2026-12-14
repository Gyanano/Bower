import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  computeSha256,
  type SecretCipher,
  VaultManager,
  type VaultManagerOptions,
} from "@bower/core";
import { BowerError, BridgeSseEventSchema, type VaultEvent } from "@bower/shared";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMockChrome } from "../../../../../browser-extension/tests/helpers/mock-chrome.js";
import { MockIndexedDBFactory } from "../../../../../browser-extension/tests/helpers/mock-idb.js";
import { BridgeCredentialsStore } from "../bridge-credentials.js";
import { ExtensionBridgeServer } from "../extension-bridge.js";
import { AppSettingsStore } from "../settings-store.js";

const VALID_EXTENSION_ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const REPO_ROOT = path.resolve(import.meta.dirname, "../../../../..");

interface BridgePairingConfig {
  port: number;
  serverId: string;
  bridgeSecret: string;
  pairedAt?: string | null;
}

interface BridgeClientInstance {
  resetSession(): void;
  checkHealth(port: number): Promise<Record<string, unknown>>;
  pairWithCode(rawPairingCode: string): Promise<{
    pairing: BridgePairingConfig & { pairedAt: string };
    vault: { vaultOpen: boolean; vaultInstanceKey: string | null; vaultLabel: string | null };
    sessionId: string;
  }>;
  openSession(pairingConfig: BridgePairingConfig): Promise<Record<string, unknown>>;
  uploadClip(
    pairingConfig: BridgePairingConfig,
    payload: {
      targetVaultInstanceKey: string;
      meta: {
        clientClipId: string;
        contentSha256: string;
        fileName?: string;
        title?: string;
        notes?: string;
        sourcePageUrl?: string;
        sourceImageUrl?: string;
      };
      rawBytes: Uint8Array;
    },
  ): Promise<{
    ok: boolean;
    targetVaultInstanceKey: string;
    clientClipId: string;
    contentSha256: string;
    outcome: "created" | "deduped_existing";
    idempotentHit: boolean;
    alreadyExists: boolean;
    inspirationId: string;
  }>;
  subscribeEvents(
    pairingConfig: BridgePairingConfig,
    options?: {
      signal?: AbortSignal;
      onEvent?: (event: Record<string, unknown>) => void;
      onError?: (error: unknown) => void;
    },
  ): Promise<void>;
}

interface OutboxStoreInstance {
  enqueueClip(input: {
    clientClipId: string;
    targetVaultInstanceKey: string;
    contentSha256: string;
    bytes: Uint8Array;
    mimeType: string;
    title?: string;
    now?: number;
  }): Promise<unknown>;
  listItems(): Promise<Array<{ clientClipId: string; status: string }>>;
}

async function loadRealExtensionModules() {
  const bridgeClientMod = (await import(
    /* @vite-ignore */ pathToFileURL(path.join(REPO_ROOT, "browser-extension/lib/bridge-client.js"))
      .href
  )) as {
    BridgeClient: new (options?: {
      fetchImpl?: typeof fetch;
      timeoutMs?: number;
    }) => BridgeClientInstance;
  };
  const outboxMod = (await import(
    /* @vite-ignore */ pathToFileURL(path.join(REPO_ROOT, "browser-extension/lib/outbox.js")).href
  )) as {
    OutboxStore: new (options?: { indexedDB?: unknown; dbName?: string }) => OutboxStoreInstance;
  };
  const storageMod = (await import(
    /* @vite-ignore */ pathToFileURL(path.join(REPO_ROOT, "browser-extension/lib/storage.js")).href
  )) as {
    STORAGE_KEYS: { PAIRING: string; PAIRED_VAULT: string };
  };
  const backgroundMod = (await import(
    /* @vite-ignore */ pathToFileURL(path.join(REPO_ROOT, "browser-extension/background.js")).href
  )) as {
    createExtensionServiceWorker: (deps: {
      chromeApi: unknown;
      outbox: OutboxStoreInstance;
      bridgeClient: BridgeClientInstance;
      nowFn?: () => number;
    }) => {
      flushOutbox(): Promise<{ authFailed: boolean; offline: boolean }>;
    };
  };
  return {
    BridgeClient: bridgeClientMod.BridgeClient,
    OutboxStore: outboxMod.OutboxStore,
    STORAGE_KEYS: storageMod.STORAGE_KEYS,
    createExtensionServiceWorker: backgroundMod.createExtensionServiceWorker,
  };
}

function createMockCipher(): SecretCipher {
  return {
    isAvailable: () => true,
    encrypt: (plaintext: string) => Buffer.from(`enc:${plaintext}`, "utf8").toString("base64"),
    decrypt: (ciphertext: string) => {
      const decoded = Buffer.from(ciphertext, "base64").toString("utf8");
      return decoded.startsWith("enc:") ? decoded.slice(4) : decoded;
    },
  };
}

interface CapturedWireRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  bodyBytes: Uint8Array;
}

function createExtensionFetch(options?: {
  origin?: string;
  onCapture?: (req: CapturedWireRequest) => void;
}): typeof fetch {
  const origin = options?.origin ?? VALID_EXTENSION_ORIGIN;
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers ?? {});
    headers.set("Origin", origin);

    let capturedBody = new Uint8Array(0);
    if (init?.body !== undefined && init.body !== null) {
      if (typeof init.body === "string") {
        capturedBody = new TextEncoder().encode(init.body);
      } else if (init.body instanceof Uint8Array) {
        capturedBody = new Uint8Array(init.body);
      } else if (init.body instanceof ArrayBuffer) {
        capturedBody = new Uint8Array(init.body);
      }
    }

    if (options?.onCapture) {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const flatHeaders: Record<string, string> = {};
      headers.forEach((value, key) => {
        flatHeaders[key.toLowerCase()] = value;
      });
      options.onCapture({
        url,
        method: (init?.method ?? "GET").toUpperCase(),
        headers: flatHeaders,
        bodyBytes: capturedBody,
      });
    }

    return globalThis.fetch(input, { ...init, headers });
  };
}

async function createSampleWebp(rgb: [number, number, number]): Promise<Buffer> {
  const [r, g, b] = rgb;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100">
    <rect x="0" y="0" width="32" height="100" fill="rgb(${r},${g},${b})" />
    <rect x="32" y="0" width="26" height="100" fill="rgb(${Math.max(15, r - 80)},${Math.min(240, g + 45)},${Math.max(20, b - 20)})" />
    <rect x="58" y="0" width="26" height="100" fill="rgb(244,238,225)" />
    <rect x="84" y="0" width="26" height="100" fill="rgb(28,36,52)" />
    <rect x="110" y="0" width="25" height="100" fill="rgb(218,92,145)" />
    <rect x="135" y="0" width="25" height="100" fill="rgb(45,168,150)" />
  </svg>`;
  return sharp(Buffer.from(svg)).webp({ quality: 82 }).toBuffer();
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

async function createRealBridgeStack(options?: {
  vaultTestHooks?: VaultManagerOptions["testHooks"];
}) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-bridge-e2e-"));
  const cacheRoot = path.join(root, "cache");
  const vaultDir = path.join(root, "vault-a");
  const userDataDir = path.join(root, "user-data");
  const credentialsDir = path.join(userDataDir, "credentials");

  const vaultEvents: VaultEvent[] = [];
  const vaultManager = new VaultManager({
    cacheRootOverride: cacheRoot,
    credentialsDir,
    testHooks: options?.vaultTestHooks,
  });
  vaultManager.onVaultEvent((ev) => vaultEvents.push(ev));
  const statusA = await vaultManager.open(vaultDir, { name: "Vault Alpha", createIfMissing: true });

  const settingsStore = new AppSettingsStore(userDataDir, vaultDir);
  const credentialsStore = new BridgeCredentialsStore({
    credentialsDir,
    cipher: createMockCipher(),
    guardVaultDir: vaultDir,
  });
  const server = new ExtensionBridgeServer({
    vaultManager,
    settingsStore,
    credentialsStore,
    appVersion: "3.0.0-e2e",
    onVaultEvent: (ev) => vaultEvents.push(ev),
    portOverride: 0,
    heartbeatIntervalMs: 60_000,
  });

  cleanups.push(async () => {
    server.forceCloseSync();
    await server.stop();
    vaultManager.close();
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  const bridgeStatus = await server.start();
  const pairingCodeInfo = await server.getPairingCode();

  return {
    root,
    cacheRoot,
    vaultDir,
    userDataDir,
    credentialsDir,
    vaultManager,
    statusA,
    server,
    bridgeStatus,
    pairingCodeInfo,
    vaultEvents,
  };
}

describe("[Stage 3] Real Loopback ExtensionBridgeServer <-> extension/lib/bridge-client.js E2E", () => {
  it("loads the exact Stage 2b ESM module from browser-extension/lib/bridge-client.js and completes health -> pair -> AEAD upload -> replay reject -> new-session idempotency", async () => {
    const { BridgeClient } = await loadRealExtensionModules();
    expect(typeof BridgeClient).toBe("function");

    const stack = await createRealBridgeStack();
    const capturedClipReqs: CapturedWireRequest[] = [];
    const client = new BridgeClient({
      fetchImpl: createExtensionFetch({
        onCapture: (req) => {
          if (req.url.endsWith("/v1/clips") && req.method === "POST") {
            capturedClipReqs.push(req);
          }
        },
      }),
    });

    // 1. GET /v1/health contains zero vault metadata
    const health = await client.checkHealth(stack.bridgeStatus.port);
    expect(health).toEqual({
      ok: true,
      app: "bower",
      version: "3.0.0-e2e",
      protocolVersion: 1,
    });

    // 2. Pair via POST /v1/auth/challenge -> POST /v1/pair/verify
    const paired = await client.pairWithCode(stack.pairingCodeInfo.pairingCode);
    expect(paired.vault).toEqual({
      vaultOpen: true,
      vaultInstanceKey: stack.statusA.vaultInstanceKey,
      vaultLabel: "Vault Alpha",
    });

    // 3. Upload clip via real binary AEAD frame -> personal inspiration + receipt + 480px thumb + OKLCH palette
    const webpBytes = new Uint8Array(await createSampleWebp([215, 130, 58]));
    const sha256 = await computeSha256(webpBytes);
    const clientClipId = `clip_e2e_${crypto.randomBytes(6).toString("hex")}`;

    const receipt1 = await client.uploadClip(paired.pairing, {
      targetVaultInstanceKey: stack.statusA.vaultInstanceKey,
      meta: {
        clientClipId,
        contentSha256: sha256,
        fileName: "warm-sample.webp",
        title: "Warm Copper Specimen",
        notes: "Captured from E2E",
        sourcePageUrl: "https://design.example.com/copper",
        sourceImageUrl: "https://cdn.example.com/copper.webp",
      },
      rawBytes: webpBytes,
    });

    expect(receipt1.ok).toBe(true);
    expect(receipt1.outcome).toBe("created");
    expect(receipt1.idempotentHit).toBe(false);
    expect(receipt1.alreadyExists).toBe(false);
    expect(receipt1.targetVaultInstanceKey).toBe(stack.statusA.vaultInstanceKey);

    const personalItems = stack.vaultManager.listInspirations({ includeDemo: false });
    expect(personalItems).toHaveLength(1);
    const savedInsp = personalItems[0];
    if (!savedInsp) {
      throw new Error("Expected saved inspiration");
    }
    expect(savedInsp.id).toBe(receipt1.inspirationId);
    expect(savedInsp.clientClipId).toBe(clientClipId);
    expect(savedInsp.paletteOklch.length).toBeGreaterThanOrEqual(5);
    expect(savedInsp.paletteOklch.length).toBeLessThanOrEqual(6);

    const receiptFilePath = path.join(
      stack.vaultDir,
      "inspirations",
      "clip-receipts",
      `${clientClipId}.json`,
    );
    expect(fs.existsSync(receiptFilePath)).toBe(true);

    expect(stack.statusA.cacheDir).toBeTruthy();
    const thumbPath = path.join(
      stack.statusA.cacheDir ?? "",
      "thumbs",
      sha256.slice(0, 2),
      `${sha256}_480.webp`,
    );
    expect(fs.existsSync(thumbPath)).toBe(true);

    expect(
      stack.vaultEvents.filter(
        (ev) =>
          ev.type === "extension:activity" &&
          ev.kind === "clip:created" &&
          ev.clientClipId === clientClipId,
      ),
    ).toHaveLength(1);
    expect(
      stack.vaultEvents.filter(
        (ev) =>
          ev.type === "extension:activity" &&
          (ev.kind === "clip:created" || ev.kind === "clip:deduped"),
      ),
    ).toHaveLength(1);

    // 4. Exact same-session sequence replay MUST be rejected (401 BRIDGE_AUTH_FAILED)
    expect(capturedClipReqs).toHaveLength(1);
    const wireReplay = capturedClipReqs[0];
    if (!wireReplay) {
      throw new Error("Expected captured clip request");
    }
    const replayRes = await globalThis.fetch(wireReplay.url, {
      method: "POST",
      headers: wireReplay.headers,
      body: wireReplay.bodyBytes,
    });
    expect(replayRes.status).toBe(401);
    const replayJson = (await replayRes.json()) as { ok: boolean; error: { code: string } };
    expect(replayJson.ok).toBe(false);
    expect(replayJson.error.code).toBe("BRIDGE_AUTH_FAILED");

    // 5. New session + same clientClipId -> idempotent hit, zero duplicate meta/receipt files, zero extension:activity
    client.resetSession();
    const receipt2 = await client.uploadClip(paired.pairing, {
      targetVaultInstanceKey: stack.statusA.vaultInstanceKey,
      meta: {
        clientClipId,
        contentSha256: sha256,
        fileName: "warm-sample.webp",
      },
      rawBytes: webpBytes,
    });
    expect(receipt2.idempotentHit).toBe(true);
    expect(receipt2.alreadyExists).toBe(true);
    expect(receipt2.inspirationId).toBe(receipt1.inspirationId);
    expect(stack.vaultManager.listInspirations({ includeDemo: false })).toHaveLength(1);
    expect(
      stack.vaultEvents.filter(
        (ev) =>
          ev.type === "extension:activity" &&
          (ev.kind === "clip:created" || ev.kind === "clip:deduped"),
      ),
    ).toHaveLength(1);

    const metaFiles = await fsp.readdir(path.join(stack.vaultDir, "inspirations", "meta"));
    const receiptFiles = await fsp.readdir(
      path.join(stack.vaultDir, "inspirations", "clip-receipts"),
    );
    expect(metaFiles.filter((f) => f.endsWith(".json"))).toHaveLength(1);
    expect(receiptFiles.filter((f) => f.endsWith(".json"))).toHaveLength(1);

    // 6. [A-N2] Delete clipped inspiration, then replay same clientClipId via Outbox + ServiceWorker:
    // server returns encrypted 200 idempotentHit without resurrecting, and extension clears outbox item.
    await stack.vaultManager.deleteInspiration({ id: receipt1.inspirationId });
    expect(await stack.vaultManager.getInspiration(receipt1.inspirationId)).toBeNull();

    const { OutboxStore, STORAGE_KEYS, createExtensionServiceWorker } =
      await loadRealExtensionModules();
    const mockIdb = new MockIndexedDBFactory();
    const outbox = new OutboxStore({ indexedDB: mockIdb });
    await outbox.enqueueClip({
      clientClipId,
      targetVaultInstanceKey: stack.statusA.vaultInstanceKey,
      contentSha256: sha256,
      bytes: webpBytes,
      mimeType: "image/webp",
      title: "Warm Copper Specimen",
      now: 1000,
    });
    const { chromeApi } = createMockChrome({
      initialLocal: {
        [STORAGE_KEYS.PAIRING]: paired.pairing,
        [STORAGE_KEYS.PAIRED_VAULT]: {
          vaultInstanceKey: stack.statusA.vaultInstanceKey,
          vaultLabel: "Vault Alpha",
        },
      },
    });
    const sw = createExtensionServiceWorker({
      chromeApi,
      outbox,
      bridgeClient: new BridgeClient({ fetchImpl: createExtensionFetch() }),
      nowFn: () => 2000,
    });
    const activityEventsBeforeDeleteReplay = stack.vaultEvents.filter(
      (ev) => ev.type === "extension:activity",
    ).length;
    const flushAfterDelete = await sw.flushOutbox();
    expect(flushAfterDelete.authFailed).toBe(false);
    expect(flushAfterDelete.offline).toBe(false);
    expect(await outbox.listItems()).toHaveLength(0);
    expect(await stack.vaultManager.getInspiration(receipt1.inspirationId)).toBeNull();
    expect(fs.existsSync(receiptFilePath)).toBe(true);
    // [R2-N9] Deleted-clip replay returns HTTP 200 for outbox purge WITHOUT firing misleading inbox toast event
    expect(stack.vaultEvents.filter((ev) => ev.type === "extension:activity")).toHaveLength(
      activityEventsBeforeDeleteReplay,
    );
  });

  it("returns encrypted 409 VAULT_TARGET_MISMATCH and writes zero files to Vault B (even when Vault B shares identical vaultId)", async () => {
    const { BridgeClient } = await loadRealExtensionModules();
    const stack = await createRealBridgeStack();
    const client = new BridgeClient({ fetchImpl: createExtensionFetch() });

    const paired = await client.pairWithCode(stack.pairingCodeInfo.pairingCode);

    // Copy Vault A's vault.json verbatim into a new path -> same vaultId, distinct vaultInstanceKey!
    const vaultDirB = path.join(stack.root, "vault-b-same-id");
    await fsp.mkdir(vaultDirB, { recursive: true });
    await fsp.copyFile(path.join(stack.vaultDir, "vault.json"), path.join(vaultDirB, "vault.json"));

    const statusB = await stack.vaultManager.open(vaultDirB, {
      createIfMissing: false,
      credentialsDir: stack.credentialsDir,
    });
    expect(statusB.manifest?.vaultId).toBe(stack.statusA.manifest?.vaultId);
    expect(statusB.vaultInstanceKey).not.toBe(stack.statusA.vaultInstanceKey);

    const webpBytes = new Uint8Array(await createSampleWebp([40, 120, 195]));
    const sha256 = await computeSha256(webpBytes);
    let caughtError: unknown;
    try {
      await client.uploadClip(paired.pairing, {
        targetVaultInstanceKey: stack.statusA.vaultInstanceKey,
        meta: {
          clientClipId: `clip_mismatch_${crypto.randomBytes(6).toString("hex")}`,
          contentSha256: sha256,
          title: "Should Not Land In B",
        },
        rawBytes: webpBytes,
      });
    } catch (err) {
      caughtError = err;
    }

    expect(caughtError).toBeDefined();
    const bridgeErr = caughtError as {
      code?: string;
      status?: number;
      details?: { activeVaultInstanceKey?: string; activeVaultLabel?: string };
    };
    expect(bridgeErr.code).toBe("VAULT_TARGET_MISMATCH");
    expect(bridgeErr.status).toBe(409);
    expect(bridgeErr.details?.activeVaultInstanceKey).toBe(statusB.vaultInstanceKey);
    expect(bridgeErr.details?.activeVaultLabel).toBe("Vault Alpha");

    // Verify zero writes in Vault B
    expect(stack.vaultManager.listInspirations({ includeDemo: true })).toHaveLength(0);
    const metaDirB = path.join(vaultDirB, "inspirations", "meta");
    const receiptsDirB = path.join(vaultDirB, "inspirations", "clip-receipts");
    const metaEntriesB = fs.existsSync(metaDirB) ? await fsp.readdir(metaDirB) : [];
    const receiptEntriesB = fs.existsSync(receiptsDirB) ? await fsp.readdir(receiptsDirB) : [];
    expect(metaEntriesB).toHaveLength(0);
    expect(receiptEntriesB).toHaveLength(0);
  });

  it("streams privacy-minimal encrypted SSE events and tears down old SSE <200ms on rotatePairingToken() with 401 for old sessions", async () => {
    const { BridgeClient } = await loadRealExtensionModules();
    const stack = await createRealBridgeStack();
    const client = new BridgeClient({ fetchImpl: createExtensionFetch() });

    const paired = await client.pairWithCode(stack.pairingCodeInfo.pairingCode);
    const oldSessionId = paired.sessionId;

    const receivedEvents: Array<Record<string, unknown>> = [];
    const sseAbort = new AbortController();
    const ssePromise = client.subscribeEvents(paired.pairing, {
      signal: sseAbort.signal,
      onEvent: (event: Record<string, unknown>) => {
        receivedEvents.push(event);
      },
    });

    await expect.poll(() => receivedEvents.length, { timeout: 2500 }).toBeGreaterThanOrEqual(1);
    const parsedInitial = BridgeSseEventSchema.parse(receivedEvents[0]);
    expect(parsedInitial.type).toBe("bridge:status");
    expect(parsedInitial.vaultOpen).toBe(true);

    // Upload sensitive-titled clip and confirm encrypted SSE emits zero content fields
    const webpBytes = new Uint8Array(await createSampleWebp([25, 165, 130]));
    const sha256 = await computeSha256(webpBytes);
    await client.uploadClip(paired.pairing, {
      targetVaultInstanceKey: stack.statusA.vaultInstanceKey,
      meta: {
        clientClipId: `clip_sse_${crypto.randomBytes(6).toString("hex")}`,
        contentSha256: sha256,
        title: "Secret Confidential Prototype Name",
        notes: "Internal confidential design notes",
        sourcePageUrl: "https://internal.example.com/secret-project",
      },
      rawBytes: webpBytes,
    });

    await expect
      .poll(() => receivedEvents.some((ev) => ev.type === "clip:synced"), { timeout: 2500 })
      .toBe(true);
    const clipEventRaw = receivedEvents.find((ev) => ev.type === "clip:synced");
    if (!clipEventRaw) {
      throw new Error("Expected clip:synced SSE event");
    }
    const clipEvent = BridgeSseEventSchema.parse(clipEventRaw);
    expect(clipEvent.syncedCountDelta).toBe(1);
    const serializedAllSse = JSON.stringify(receivedEvents);
    expect(serializedAllSse).not.toContain("Secret Confidential Prototype Name");
    expect(serializedAllSse).not.toContain("Internal confidential design notes");
    expect(serializedAllSse).not.toContain("internal.example.com");

    // Rotate token and verify active SSE stream disconnects within <200ms
    let sseClosedMs = 0;
    const sseClosedPromise = ssePromise.finally(() => {
      sseClosedMs = performance.now();
    });
    const rotateStartMs = performance.now();
    const rotatePromise = stack.server.rotatePairingToken();
    await sseClosedPromise;
    const teardownDurationMs = sseClosedMs - rotateStartMs;
    const rotated = await rotatePromise;
    expect(teardownDurationMs).toBeLessThan(200);
    expect(rotated.serverId).toBe(stack.pairingCodeInfo.serverId);
    expect(rotated.pairingCode).not.toBe(stack.pairingCodeInfo.pairingCode);

    // Old session ID MUST receive 401 on both /v1/events and /v1/clips
    const oldSseRes = await globalThis.fetch(
      `http://127.0.0.1:${stack.bridgeStatus.port}/v1/events`,
      {
        method: "GET",
        headers: {
          Origin: VALID_EXTENSION_ORIGIN,
          "X-Bower-Client": "bower-extension",
          "X-Bower-Session-Id": oldSessionId,
        },
      },
    );
    expect(oldSseRes.status).toBe(401);

    const oldClipRes = await globalThis.fetch(
      `http://127.0.0.1:${stack.bridgeStatus.port}/v1/clips`,
      {
        method: "POST",
        headers: {
          Origin: VALID_EXTENSION_ORIGIN,
          "X-Bower-Client": "bower-extension",
          "Content-Type": "application/octet-stream",
          "X-Bower-Session-Id": oldSessionId,
          "X-Bower-Seq": "99",
          "X-Idempotency-Key": "clip_old_session",
          "X-Bower-Target-Vault": stack.statusA.vaultInstanceKey,
        },
        body: new Uint8Array(40),
      },
    );
    expect(oldClipRes.status).toBe(401);

    // Old pairing secret fails challenge proof check; fresh pairing code works cleanly
    await expect(client.openSession(paired.pairing)).rejects.toMatchObject({
      code: "SERVER_AUTH_FAILED",
    });
    const rePaired = await client.pairWithCode(rotated.pairingCode);
    expect(rePaired.vault.vaultInstanceKey).toBe(stack.statusA.vaultInstanceKey);
  });

  it("leaks zero secrets or clip bytes and refuses to delete queued outbox clips against imposter 200 and 302 spoof servers", async () => {
    const { BridgeClient, OutboxStore, STORAGE_KEYS, createExtensionServiceWorker } =
      await loadRealExtensionModules();
    interface SpoofLog {
      url: string;
      method: string;
      bodyUtf8: string;
      bodyHex: string;
    }

    const startSpoofServer = async (mode: "fake-200" | "redirect-302") => {
      const logs: SpoofLog[] = [];
      const srv = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          const buf = Buffer.concat(chunks);
          logs.push({
            url: req.url ?? "/",
            method: req.method ?? "GET",
            bodyUtf8: buf.toString("utf8"),
            bodyHex: buf.toString("hex"),
          });

          if (req.url === "/v1/health") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, app: "bower", protocolVersion: 1 }));
            return;
          }

          if (mode === "redirect-302") {
            res.writeHead(302, { Location: "http://127.0.0.1:9999/exfiltrate" });
            res.end();
            return;
          }

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ok: true,
              vaultOpen: true,
              vaultInstanceKey: "f".repeat(64),
              vaultLabel: "Fake Vault",
              serverId: "srv_imposter",
              sessionId: "bsess_imposter",
              serverNonceHex: "ab".repeat(32),
              serverProofHex: "cd".repeat(32),
            }),
          );
        });
      });

      await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
      cleanups.push(
        () =>
          new Promise<void>((resolve) => {
            srv.close(() => resolve());
          }),
      );
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      return { port, logs };
    };

    const bridgeSecret = "TopSecretBridgeCredential_9876543210";
    const sentinelMarker = "SENSITIVE_CANARY_PIXELS_DO_NOT_EXFILTRATE";
    const pngBase = await createSampleWebp([250, 90, 40]);
    const clipBytes = new Uint8Array(Buffer.concat([pngBase, Buffer.from(sentinelMarker, "utf8")]));
    const clipSha = await computeSha256(clipBytes);
    const clipHexMarker = Buffer.from(sentinelMarker, "utf8").toString("hex");
    const targetVaultKey = "e".repeat(64);

    for (const mode of ["fake-200", "redirect-302"] as const) {
      const spoof = await startSpoofServer(mode);
      const client = new BridgeClient({ fetchImpl: createExtensionFetch() });
      const pairing = { port: spoof.port, serverId: "srv_imposter", bridgeSecret };

      // 1. Direct uploadClip fails during server challenge auth or redirect guard before sending proof or image
      await expect(
        client.uploadClip(pairing, {
          targetVaultInstanceKey: targetVaultKey,
          meta: { clientClipId: `clip_spoof_${mode}`, contentSha256: clipSha },
          rawBytes: clipBytes,
        }),
      ).rejects.toMatchObject({ code: "SERVER_AUTH_FAILED" });

      // 2. Service worker outbox keeps queued item intact and never deletes it on spoof failure
      const mockIdb = new MockIndexedDBFactory();
      const outbox = new OutboxStore({ indexedDB: mockIdb });
      const clientClipId = `clip_queue_${mode}`;
      await outbox.enqueueClip({
        clientClipId,
        targetVaultInstanceKey: targetVaultKey,
        contentSha256: clipSha,
        bytes: clipBytes,
        mimeType: "image/webp",
        title: "Queued Before Spoof",
        now: 1000,
      });

      const { chromeApi } = createMockChrome({
        initialLocal: {
          [STORAGE_KEYS.PAIRING]: pairing,
          [STORAGE_KEYS.PAIRED_VAULT]: {
            vaultInstanceKey: targetVaultKey,
            vaultLabel: "Trusted Vault",
          },
        },
      });
      const sw = createExtensionServiceWorker({
        chromeApi,
        outbox,
        bridgeClient: new BridgeClient({ fetchImpl: createExtensionFetch() }),
        nowFn: () => 2000,
      });

      const flushResult = await sw.flushOutbox();
      expect(flushResult.authFailed).toBe(true);
      const remaining = await outbox.listItems();
      expect(remaining).toHaveLength(1);
      expect(remaining[0]?.clientClipId).toBe(clientClipId);

      // Verify zero secret / proof / image leaks in EVERY recorded request to spoof server
      for (const entry of spoof.logs) {
        expect(entry.bodyUtf8).not.toContain(bridgeSecret);
        expect(entry.bodyUtf8).not.toContain("clientProofHex");
        expect(entry.bodyUtf8).not.toContain(sentinelMarker);
        expect(entry.bodyHex).not.toContain(clipHexMarker);
        expect(entry.url).not.toContain("clips");
        expect(entry.url).not.toContain("pair/verify");
        expect(entry.url).not.toContain("session/open");
      }
    }
  });

  it("[SPEC-B1a][SPEC-NB7] rejects header-tampered cross-vault clip frames with 403 BRIDGE_AUTH_FAILED and emits extension:activity only for non-idempotent new/deduped clips", async () => {
    const { BridgeClient } = await loadRealExtensionModules();
    let failReceipt = false;
    const stack = await createRealBridgeStack({
      vaultTestHooks: {
        beforeClipReceiptWrite: () => {
          if (failReceipt) {
            throw new BowerError("ATOMIC_WRITE_FAILED", "Injected E2E receipt write failure");
          }
        },
      },
    });

    // Part A [SPEC-B1a]: capture unused AEAD clip targeting Vault A, switch to Vault B (same vaultId),
    // tamper X-Bower-Target-Vault header to Vault B, and assert 403 BRIDGE_AUTH_FAILED + zero Vault B writes.
    const heldClipReqs: CapturedWireRequest[] = [];
    const baseFetch = createExtensionFetch();
    const interceptingFetch: typeof fetch = async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/v1/clips")) {
        const headers = new Headers(init?.headers ?? {});
        headers.set("Origin", VALID_EXTENSION_ORIGIN);
        const flatHeaders: Record<string, string> = {};
        headers.forEach((v, k) => {
          flatHeaders[k.toLowerCase()] = v;
        });
        const bodyBytes =
          init?.body instanceof Uint8Array
            ? new Uint8Array(init.body)
            : init?.body instanceof ArrayBuffer
              ? new Uint8Array(init.body)
              : new Uint8Array(0);
        heldClipReqs.push({ url, method: "POST", headers: flatHeaders, bodyBytes });
        return new Response(JSON.stringify({ ok: false, error: { code: "INTERCEPTED" } }), {
          status: 599,
          headers: { "Content-Type": "application/json" },
        });
      }
      return baseFetch(input, init);
    };

    const interceptClient = new BridgeClient({ fetchImpl: interceptingFetch });
    const pairedA = await interceptClient.pairWithCode(stack.pairingCodeInfo.pairingCode);
    const webpTamper = new Uint8Array(await createSampleWebp([45, 110, 210]));
    await expect(
      interceptClient.uploadClip(pairedA.pairing, {
        targetVaultInstanceKey: stack.statusA.vaultInstanceKey,
        meta: {
          clientClipId: "clip_spec_b1a_tamper",
          contentSha256: await computeSha256(webpTamper),
          title: "Bound To A",
        },
        rawBytes: webpTamper,
      }),
    ).rejects.toBeDefined();
    const heldClipReq = heldClipReqs[0];
    expect(heldClipReq).toBeDefined();
    if (!heldClipReq) throw new Error("Expected held clip request");

    const vaultDirB = path.join(stack.root, "vault-b-same-id-tamper");
    await fsp.mkdir(vaultDirB, { recursive: true });
    await fsp.copyFile(path.join(stack.vaultDir, "vault.json"), path.join(vaultDirB, "vault.json"));
    const statusB = await stack.vaultManager.open(vaultDirB, {
      createIfMissing: false,
      credentialsDir: stack.credentialsDir,
    });

    const tamperedRes = await globalThis.fetch(heldClipReq.url, {
      method: "POST",
      headers: {
        ...heldClipReq.headers,
        "x-bower-target-vault": statusB.vaultInstanceKey,
      },
      body: heldClipReq.bodyBytes,
    });
    expect(tamperedRes.status).toBe(403);
    const tamperedJson = (await tamperedRes.json()) as { ok: boolean; error: { code: string } };
    expect(tamperedJson.ok).toBe(false);
    expect(tamperedJson.error.code).toBe("BRIDGE_AUTH_FAILED");
    expect(stack.vaultManager.listInspirations({ includeDemo: true })).toHaveLength(0);

    // Switch back to Vault A for [SPEC-NB7] activity accounting
    await stack.vaultManager.open(stack.vaultDir, {
      createIfMissing: false,
      credentialsDir: stack.credentialsDir,
    });
    const client = new BridgeClient({ fetchImpl: createExtensionFetch() });
    const paired = await client.pairWithCode(stack.pairingCodeInfo.pairingCode);

    // 1. Fresh clip -> 1 clip:created extension:activity
    stack.vaultEvents.length = 0;
    const webp1 = new Uint8Array(await createSampleWebp([180, 90, 45]));
    const sha1 = await computeSha256(webp1);
    const createdRes = await client.uploadClip(paired.pairing, {
      targetVaultInstanceKey: stack.statusA.vaultInstanceKey,
      meta: { clientClipId: "clip_nb7_created", contentSha256: sha1, title: "NB7 First" },
      rawBytes: webp1,
    });
    expect(createdRes.outcome).toBe("created");
    expect(createdRes.idempotentHit).toBe(false);
    expect(stack.vaultEvents.filter((ev) => ev.type === "extension:activity")).toHaveLength(1);
    expect(stack.vaultEvents.find((ev) => ev.type === "extension:activity")).toMatchObject({
      kind: "clip:created",
      clientClipId: "clip_nb7_created",
    });

    // 2. Genuine new clientClipId with identical bytes -> 1 clip:deduped extension:activity
    stack.vaultEvents.length = 0;
    const dedupRes = await client.uploadClip(paired.pairing, {
      targetVaultInstanceKey: stack.statusA.vaultInstanceKey,
      meta: { clientClipId: "clip_nb7_deduped", contentSha256: sha1, title: "NB7 Dedup" },
      rawBytes: webp1,
    });
    expect(dedupRes.outcome).toBe("deduped_existing");
    expect(dedupRes.idempotentHit).toBe(false);
    expect(stack.vaultEvents.filter((ev) => ev.type === "extension:activity")).toHaveLength(1);
    expect(stack.vaultEvents.find((ev) => ev.type === "extension:activity")).toMatchObject({
      kind: "clip:deduped",
      clientClipId: "clip_nb7_deduped",
    });

    // 3. B4 receipt fault recovery replay -> emits vault:reconciled and ZERO extension:activity
    stack.vaultEvents.length = 0;
    failReceipt = true;
    const webp2 = new Uint8Array(await createSampleWebp([30, 155, 195]));
    const sha2 = await computeSha256(webp2);
    await expect(
      client.uploadClip(paired.pairing, {
        targetVaultInstanceKey: stack.statusA.vaultInstanceKey,
        meta: { clientClipId: "clip_nb7_b4_heal", contentSha256: sha2, title: "NB7 B4 Heal" },
        rawBytes: webp2,
      }),
    ).rejects.toMatchObject({ name: "BridgeError", code: "BRIDGE_REQUEST_FAILED" });
    expect(stack.vaultEvents.filter((ev) => ev.type === "extension:activity")).toHaveLength(0);

    failReceipt = false;
    const healRes = await client.uploadClip(paired.pairing, {
      targetVaultInstanceKey: stack.statusA.vaultInstanceKey,
      meta: { clientClipId: "clip_nb7_b4_heal", contentSha256: sha2, title: "NB7 B4 Heal" },
      rawBytes: webp2,
    });
    expect(healRes.idempotentHit).toBe(true);
    expect(stack.vaultEvents.some((ev) => ev.type === "vault:reconciled")).toBe(true);
    expect(stack.vaultEvents.filter((ev) => ev.type === "extension:activity")).toHaveLength(0);
    expect(stack.vaultManager.listInspirations({ includeDemo: false })).toHaveLength(2);
  });

  it("[SPEC-R2-1] aborts with 401 and zero writes/leaks when rotatePairingToken() fires during reconcileAuthoritativeState, pre-meta commit, reused-blob pre-meta commit, or deduped_existing receipt write", async () => {
    const { BridgeClient } = await loadRealExtensionModules();
    let failClipIds = new Set<string>();
    let pauseClipIds = new Set<string>();
    let pauseMetaCommit = false;
    let hookEnteredResolve: (() => void) | null = null;
    let hookReleasePromise: Promise<void> | null = null;

    const armHookPause = () => {
      let resolveRelease!: () => void;
      hookReleasePromise = new Promise<void>((resolve) => {
        resolveRelease = resolve;
      });
      const enteredPromise = new Promise<void>((resolve) => {
        hookEnteredResolve = resolve;
      });
      return { enteredPromise, release: resolveRelease };
    };

    const stack = await createRealBridgeStack({
      vaultTestHooks: {
        beforeClipReceiptWrite: async ({ clientClipId }) => {
          if (failClipIds.has(clientClipId)) {
            throw new BowerError("ATOMIC_WRITE_FAILED", `Injected fail for ${clientClipId}`);
          }
          if (pauseClipIds.has(clientClipId) && hookEnteredResolve && hookReleasePromise) {
            const notify = hookEnteredResolve;
            hookEnteredResolve = null;
            notify();
            await hookReleasePromise;
          }
        },
        beforeImportMetaCommit: async () => {
          if (pauseMetaCommit && hookEnteredResolve && hookReleasePromise) {
            const notify = hookEnteredResolve;
            hookEnteredResolve = null;
            notify();
            await hookReleasePromise;
          }
        },
      },
    });

    const recordedClipStatuses: number[] = [];
    const hasClipActivityOrCreate = (events: VaultEvent[]) =>
      events.some(
        (ev) =>
          ev.type === "inspiration:created" ||
          (ev.type === "extension:activity" &&
            (ev.kind === "clip:created" || ev.kind === "clip:deduped")),
      );
    const baseFetch = createExtensionFetch();
    const recordingFetch: typeof fetch = async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const res = await baseFetch(input, init);
      if (url.endsWith("/v1/clips")) {
        recordedClipStatuses.push(res.status);
      }
      return res;
    };
    const client = new BridgeClient({ fetchImpl: recordingFetch });

    // (a) Pause inside reconcileAuthoritativeState (repairing historical receipt):
    // historical receipt MUST remain repaired while incoming clip MUST return 401 with zero write.
    let paired = await client.pairWithCode(stack.pairingCodeInfo.pairingCode);
    const webpHist = new Uint8Array(await createSampleWebp([40, 120, 210]));
    const shaHist = await computeSha256(webpHist);
    failClipIds = new Set(["clip_r2_hist_missing"]);
    await expect(
      client.uploadClip(paired.pairing, {
        targetVaultInstanceKey: stack.statusA.vaultInstanceKey,
        meta: { clientClipId: "clip_r2_hist_missing", contentSha256: shaHist, title: "Hist Meta" },
        rawBytes: webpHist,
      }),
    ).rejects.toMatchObject({ name: "BridgeError", code: "BRIDGE_REQUEST_FAILED" });
    failClipIds.clear();

    const histReceiptPath = path.join(
      stack.vaultDir,
      "inspirations",
      "clip-receipts",
      "clip_r2_hist_missing.json",
    );
    expect(fs.existsSync(histReceiptPath)).toBe(false);

    pauseClipIds = new Set(["clip_r2_hist_missing"]);
    const reconcileGate = armHookPause();
    stack.vaultEvents.length = 0;
    const webpNext = new Uint8Array(await createSampleWebp([210, 60, 80]));
    const shaNext = await computeSha256(webpNext);
    const reconcileAbortReq = client.uploadClip(paired.pairing, {
      targetVaultInstanceKey: stack.statusA.vaultInstanceKey,
      meta: {
        clientClipId: "clip_r2_blocked_after_reconcile",
        contentSha256: shaNext,
        title: "Blocked After Reconcile",
      },
      rawBytes: webpNext,
    });
    await reconcileGate.enteredPromise;
    await stack.server.rotatePairingToken();
    reconcileGate.release();
    await expect(reconcileAbortReq).rejects.toMatchObject({
      name: "BridgeError",
      code: "BRIDGE_AUTH_FAILED",
    });
    pauseClipIds.clear();
    expect(recordedClipStatuses.at(-1)).toBe(401);
    expect(fs.existsSync(histReceiptPath)).toBe(true);
    expect(stack.vaultManager.listInspirations({ includeDemo: true })).toHaveLength(1);
    expect(
      fs.existsSync(
        path.join(
          stack.vaultDir,
          "inspirations",
          "clip-receipts",
          "clip_r2_blocked_after_reconcile.json",
        ),
      ),
    ).toBe(false);
    expect(hasClipActivityOrCreate(stack.vaultEvents)).toBe(false);

    // (b1) Pause right before writeJsonAtomic(metaPath) for fresh bytes -> 401 + cleans fresh blob & thumb
    const freshPairing = await stack.server.getPairingCode();
    paired = await client.pairWithCode(freshPairing.pairingCode);
    const webpFresh = new Uint8Array(await createSampleWebp([20, 190, 120]));
    const shaFresh = await computeSha256(webpFresh);
    const freshBlobPath = path.join(
      stack.vaultDir,
      "inspirations",
      "blobs",
      shaFresh.slice(0, 2),
      `${shaFresh}.webp`,
    );
    if (!stack.statusA.cacheDir) {
      throw new Error("Expected statusA.cacheDir");
    }
    const freshThumbPath = path.join(stack.statusA.cacheDir, "thumbs", `${shaFresh}.webp`);

    pauseMetaCommit = true;
    const metaGate = armHookPause();
    stack.vaultEvents.length = 0;
    const freshAbortReq = client.uploadClip(paired.pairing, {
      targetVaultInstanceKey: stack.statusA.vaultInstanceKey,
      meta: { clientClipId: "clip_r2_fresh_meta_abort", contentSha256: shaFresh, title: "Abort" },
      rawBytes: webpFresh,
    });
    await metaGate.enteredPromise;
    expect(fs.existsSync(freshBlobPath)).toBe(true);
    await stack.server.rotatePairingToken();
    metaGate.release();
    await expect(freshAbortReq).rejects.toMatchObject({
      name: "BridgeError",
      code: "BRIDGE_AUTH_FAILED",
    });
    pauseMetaCommit = false;
    expect(recordedClipStatuses.at(-1)).toBe(401);
    expect(fs.existsSync(freshBlobPath)).toBe(false);
    expect(fs.existsSync(freshThumbPath)).toBe(false);
    expect(stack.vaultManager.listInspirations({ includeDemo: true })).toHaveLength(1);
    expect(hasClipActivityOrCreate(stack.vaultEvents)).toBe(false);

    // (b2) Reused pre-existing blob aborted at pre-meta commit -> 401 & MUST preserve existing blob
    const pairingB2 = await stack.server.getPairingCode();
    paired = await client.pairWithCode(pairingB2.pairingCode);
    const archivedSeed = await stack.vaultManager.importImage({
      bytesBase64: Buffer.from(webpNext).toString("base64"),
      fileName: "archived-reused.webp",
      title: "Archived Reused Seed",
    });
    await stack.vaultManager.updateInspiration({
      id: archivedSeed.inspiration.id,
      status: "archived",
    });
    const reusedBlobPath = stack.vaultManager.resolveBlobFile(
      archivedSeed.inspiration.blobSha256,
    ).absPath;
    pauseMetaCommit = true;
    const reusedGate = armHookPause();
    const reusedAbortReq = client.uploadClip(paired.pairing, {
      targetVaultInstanceKey: stack.statusA.vaultInstanceKey,
      meta: { clientClipId: "clip_r2_reused_meta_abort", contentSha256: shaNext, title: "Reuse" },
      rawBytes: webpNext,
    });
    await reusedGate.enteredPromise;
    await stack.server.rotatePairingToken();
    reusedGate.release();
    await expect(reusedAbortReq).rejects.toMatchObject({
      name: "BridgeError",
      code: "BRIDGE_AUTH_FAILED",
    });
    pauseMetaCommit = false;
    expect(fs.existsSync(reusedBlobPath)).toBe(true);

    // (c) Pause right before deduped_existing receipt write -> 401, zero dedup receipt, zero activity
    const pairingC = await stack.server.getPairingCode();
    paired = await client.pairWithCode(pairingC.pairingCode);
    pauseClipIds = new Set(["clip_r2_dedup_revoked"]);
    const dedupGate = armHookPause();
    stack.vaultEvents.length = 0;
    const dedupAbortReq = client.uploadClip(paired.pairing, {
      targetVaultInstanceKey: stack.statusA.vaultInstanceKey,
      meta: {
        clientClipId: "clip_r2_dedup_revoked",
        contentSha256: shaHist,
        title: "Dedup Revoke",
      },
      rawBytes: webpHist,
    });
    await dedupGate.enteredPromise;
    await stack.server.rotatePairingToken();
    dedupGate.release();
    await expect(dedupAbortReq).rejects.toMatchObject({
      name: "BridgeError",
      code: "BRIDGE_AUTH_FAILED",
    });
    pauseClipIds.clear();
    expect(recordedClipStatuses.at(-1)).toBe(401);
    expect(
      fs.existsSync(
        path.join(stack.vaultDir, "inspirations", "clip-receipts", "clip_r2_dedup_revoked.json"),
      ),
    ).toBe(false);
    expect(hasClipActivityOrCreate(stack.vaultEvents)).toBe(false);
    expect(stack.vaultManager.listInspirations({ includeDemo: true })).toHaveLength(2);
  });

  it("[SPEC-R3-1] aborts with 401 on rename EBUSY retry after token rotation (new clip + deduped_existing) while finishing receipt/SQLite if meta rename committed first", async () => {
    const { BridgeClient } = await loadRealExtensionModules();
    const stack = await createRealBridgeStack();

    const recordedStatuses: number[] = [];
    const baseFetch = createExtensionFetch();
    const recordingFetch: typeof fetch = async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const res = await baseFetch(input, init);
      if (url.endsWith("/v1/clips")) {
        recordedStatuses.push(res.status);
      }
      return res;
    };
    const client = new BridgeClient({ fetchImpl: recordingFetch });

    const realRename = fsp.rename.bind(fsp);
    let mode: "none" | "new-ebusy-rotate" | "dedup-ebusy-rotate" | "meta-commit-then-rotate" =
      "none";
    let interceptFired = false;

    vi.spyOn(fsp, "rename").mockImplementation(async (src, dest) => {
      const destStr = String(dest);
      if (
        mode === "new-ebusy-rotate" &&
        !interceptFired &&
        /[\\/]inspirations[\\/]meta[\\/]insp_[^\\/]+\.json$/.test(destStr)
      ) {
        interceptFired = true;
        await stack.server.rotatePairingToken();
        throw Object.assign(new Error("EBUSY: simulated lock before meta publish"), {
          code: "EBUSY",
        });
      }
      if (
        mode === "dedup-ebusy-rotate" &&
        !interceptFired &&
        destStr.endsWith("clip_r3_1_dedup_abort.json")
      ) {
        interceptFired = true;
        await stack.server.rotatePairingToken();
        throw Object.assign(new Error("EBUSY: simulated lock before dedup receipt"), {
          code: "EBUSY",
        });
      }
      if (
        mode === "meta-commit-then-rotate" &&
        !interceptFired &&
        /[\\/]inspirations[\\/]meta[\\/]insp_[^\\/]+\.json$/.test(destStr)
      ) {
        interceptFired = true;
        await realRename(src, dest);
        await stack.server.rotatePairingToken();
        return;
      }
      return realRename(src, dest);
    });

    const hasClipEvent = (events: VaultEvent[]) =>
      events.some(
        (ev) =>
          ev.type === "inspiration:created" ||
          (ev.type === "extension:activity" &&
            (ev.kind === "clip:created" || ev.kind === "clip:deduped")),
      );

    // 1. New clip: EBUSY on 1st meta rename + token rotation -> 2nd attempt aborts -> 401, cleans .tmp/blob/thumb, needsReconcile intact
    let paired = await client.pairWithCode(stack.pairingCodeInfo.pairingCode);
    const webp1 = new Uint8Array(await createSampleWebp([25, 165, 220]));
    const sha1 = await computeSha256(webp1);
    if (!stack.statusA.cacheDir) throw new Error("Expected statusA cacheDir");
    const blob1Path = path.join(
      stack.vaultDir,
      "inspirations",
      "blobs",
      sha1.slice(0, 2),
      `${sha1}.webp`,
    );
    const thumb1Path = path.join(stack.statusA.cacheDir, "thumbs", `${sha1}.webp`);

    mode = "new-ebusy-rotate";
    interceptFired = false;
    stack.vaultEvents.length = 0;
    await expect(
      client.uploadClip(paired.pairing, {
        targetVaultInstanceKey: stack.statusA.vaultInstanceKey,
        meta: { clientClipId: "clip_r3_1_new_abort", contentSha256: sha1, title: "R3-1 New Abort" },
        rawBytes: webp1,
      }),
    ).rejects.toMatchObject({ name: "BridgeError", code: "BRIDGE_AUTH_FAILED" });
    mode = "none";

    expect(interceptFired).toBe(true);
    expect(recordedStatuses.at(-1)).toBe(401);
    expect(fs.existsSync(blob1Path)).toBe(false);
    expect(fs.existsSync(thumb1Path)).toBe(false);
    expect(await fsp.readdir(path.join(stack.vaultDir, "inspirations", "meta"))).toEqual([]);
    expect(await fsp.readdir(path.join(stack.vaultDir, "inspirations", "clip-receipts"))).toEqual(
      [],
    );
    expect(hasClipEvent(stack.vaultEvents)).toBe(false);

    // Seed clean base record & assert needsReconcile stayed false (write succeeds without recovery error)
    paired = await client.pairWithCode((await stack.server.getPairingCode()).pairingCode);
    const webpSeed = new Uint8Array(await createSampleWebp([220, 80, 40]));
    const shaSeed = await computeSha256(webpSeed);
    const seedRes = await client.uploadClip(paired.pairing, {
      targetVaultInstanceKey: stack.statusA.vaultInstanceKey,
      meta: { clientClipId: "clip_r3_1_seed", contentSha256: shaSeed, title: "R3-1 Seed" },
      rawBytes: webpSeed,
    });
    expect(seedRes.outcome).toBe("created");

    // 2. deduped_existing: EBUSY on 1st receipt rename + token rotation -> 401, cleans .tmp, zero receipt/activity
    mode = "dedup-ebusy-rotate";
    interceptFired = false;
    stack.vaultEvents.length = 0;
    await expect(
      client.uploadClip(paired.pairing, {
        targetVaultInstanceKey: stack.statusA.vaultInstanceKey,
        meta: {
          clientClipId: "clip_r3_1_dedup_abort",
          contentSha256: shaSeed,
          title: "Dedup Abort",
        },
        rawBytes: webpSeed,
      }),
    ).rejects.toMatchObject({ name: "BridgeError", code: "BRIDGE_AUTH_FAILED" });
    mode = "none";

    expect(interceptFired).toBe(true);
    expect(recordedStatuses.at(-1)).toBe(401);
    const receiptsAfterDedupAbort = await fsp.readdir(
      path.join(stack.vaultDir, "inspirations", "clip-receipts"),
    );
    expect(receiptsAfterDedupAbort).toEqual(["clip_r3_1_seed.json"]);
    expect(hasClipEvent(stack.vaultEvents)).toBe(false);

    // 3. Control group: metaPath rename succeeds BEFORE token rotates -> still completes receipt + SQLite + clears needsReconcile
    paired = await client.pairWithCode((await stack.server.getPairingCode()).pairingCode);
    const webpControl = new Uint8Array(await createSampleWebp([70, 200, 95]));
    const shaControl = await computeSha256(webpControl);
    mode = "meta-commit-then-rotate";
    interceptFired = false;
    const ctrlRes = await client.uploadClip(paired.pairing, {
      targetVaultInstanceKey: stack.statusA.vaultInstanceKey,
      meta: {
        clientClipId: "clip_r3_1_committed_then_rotate",
        contentSha256: shaControl,
        title: "Committed Before Rotate",
      },
      rawBytes: webpControl,
    });
    mode = "none";

    expect(interceptFired).toBe(true);
    expect(ctrlRes.outcome).toBe("created");
    expect(
      fs.existsSync(
        path.join(
          stack.vaultDir,
          "inspirations",
          "clip-receipts",
          "clip_r3_1_committed_then_rotate.json",
        ),
      ),
    ).toBe(true);
    expect(stack.vaultManager.listInspirations({ includeDemo: true })).toHaveLength(2);
    const followUpBoard = await stack.vaultManager.upsertBoard({
      slug: "post-r3-1-healthy",
      name: "Healthy",
    });
    expect(followUpBoard.slug).toBe("post-r3-1-healthy");
  });
});
