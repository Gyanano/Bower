import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  BridgeSessionCrypto,
  computeBridgeClientProof,
  computeBridgeServerProof,
  computeSha256,
  deriveBridgeSessionKeys,
  encodeBridgeBinaryFrame,
  type SecretCipher,
  VaultManager,
  type VaultManagerOptions,
  verifyBridgeProof,
} from "@bower/core";
import {
  BowerError,
  BRIDGE_DIRECTIONS,
  BRIDGE_MAX_CLIP_BYTES,
  BRIDGE_MAX_FRAME_BYTES,
  BridgeAuthChallengeResponseSchema,
  BridgeEncryptedEnvelopeSchema,
  BridgeSseEventSchema,
  parseBridgePairingCode,
  type VaultEvent,
} from "@bower/shared";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BridgeCredentialsStore } from "../bridge-credentials.js";
import { ExtensionBridgeServer } from "../extension-bridge.js";
import { AppSettingsStore } from "../settings-store.js";

const VALID_EXTENSION_ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const OTHER_EXTENSION_ORIGIN = "chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba";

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

async function createSamplePng(rgb: [number, number, number] = [24, 110, 220]): Promise<Buffer> {
  return sharp({
    create: { width: 96, height: 72, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } },
  })
    .png()
    .toBuffer();
}

async function createExactSizedValidPng(targetBytes: number): Promise<Uint8Array> {
  const basePng = await createSamplePng([64, 140, 210]);
  if (basePng.byteLength >= targetBytes) {
    throw new Error(`Base PNG (${basePng.byteLength}) already exceeds ${targetBytes}`);
  }
  const out = Buffer.alloc(targetBytes, 0);
  basePng.copy(out, 0);
  return new Uint8Array(out);
}

function decryptEnvelopeJson(
  clientCrypto: BridgeSessionCrypto,
  direction: typeof BRIDGE_DIRECTIONS.SERVER_TO_CLIENT | typeof BRIDGE_DIRECTIONS.SSE,
  method: string,
  reqPath: string,
  rawEnvelope: unknown,
): Record<string, unknown> {
  const env = BridgeEncryptedEnvelopeSchema.parse(rawEnvelope);
  const plain = clientCrypto.decrypt({
    direction,
    seq: env.seq,
    iv: Buffer.from(env.ivBase64, "base64"),
    ciphertext: Buffer.from(env.ciphertextBase64, "base64"),
    tag: Buffer.from(env.tagBase64, "base64"),
    method,
    path: reqPath,
  });
  return JSON.parse(Buffer.from(plain).toString("utf8")) as Record<string, unknown>;
}

async function performAuthenticatedHandshake(params: {
  baseUrl: string;
  pairingCode: string;
  origin?: string;
  verifyPath?: "/v1/pair/verify" | "/v1/session/open";
}): Promise<{
  sessionId: string;
  clientCrypto: BridgeSessionCrypto;
  verifyPayload: Record<string, unknown>;
}> {
  const origin = params.origin ?? VALID_EXTENSION_ORIGIN;
  const verifyPath = params.verifyPath ?? "/v1/pair/verify";
  const parsedPairing = parseBridgePairingCode(params.pairingCode);
  const clientNonceHex = crypto.randomBytes(32).toString("hex");

  const challengeRes = await fetch(`${params.baseUrl}/v1/auth/challenge`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Bower-Client": "bower-extension",
      Origin: origin,
    },
    body: JSON.stringify({
      serverId: parsedPairing.serverId,
      clientNonceHex,
    }),
  });
  expect(challengeRes.status).toBe(200);
  const challengeJson = BridgeAuthChallengeResponseSchema.parse(await challengeRes.json());
  expect(challengeJson.serverId).toBe(parsedPairing.serverId);

  const expectedServerProof = computeBridgeServerProof({
    bridgeSecret: parsedPairing.bridgeSecret,
    sessionId: challengeJson.sessionId,
    serverId: parsedPairing.serverId,
    clientNonceHex,
    serverNonceHex: challengeJson.serverNonceHex,
  });
  verifyBridgeProof(expectedServerProof, challengeJson.serverProofHex, "server proof");

  const clientProofHex = computeBridgeClientProof({
    bridgeSecret: parsedPairing.bridgeSecret,
    sessionId: challengeJson.sessionId,
    serverId: parsedPairing.serverId,
    clientNonceHex,
    serverNonceHex: challengeJson.serverNonceHex,
  });

  const keys = deriveBridgeSessionKeys({
    bridgeSecret: parsedPairing.bridgeSecret,
    sessionId: challengeJson.sessionId,
    clientNonceHex,
    serverNonceHex: challengeJson.serverNonceHex,
  });
  const clientCrypto = new BridgeSessionCrypto(challengeJson.sessionId, keys);

  const verifyRes = await fetch(`${params.baseUrl}${verifyPath}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Bower-Client": "bower-extension",
      Origin: origin,
    },
    body: JSON.stringify({
      sessionId: challengeJson.sessionId,
      clientProofHex,
    }),
  });
  expect(verifyRes.status).toBe(200);
  const verifyPayload = decryptEnvelopeJson(
    clientCrypto,
    BRIDGE_DIRECTIONS.SERVER_TO_CLIENT,
    "POST",
    verifyPath,
    await verifyRes.json(),
  );
  return {
    sessionId: challengeJson.sessionId,
    clientCrypto,
    verifyPayload,
  };
}

function buildEncryptedClipWireBody(params: {
  clientCrypto: BridgeSessionCrypto;
  meta: Record<string, unknown>;
  rawBytes: Uint8Array;
}): { seq: number; body: Buffer } {
  const frame = encodeBridgeBinaryFrame(params.meta, params.rawBytes);
  const encrypted = params.clientCrypto.encrypt({
    direction: BRIDGE_DIRECTIONS.CLIENT_TO_SERVER,
    method: "POST",
    path: "/v1/clips",
    plaintext: frame,
  });
  return {
    seq: encrypted.seq,
    body: Buffer.concat([
      Buffer.from(encrypted.iv),
      Buffer.from(encrypted.ciphertext),
      Buffer.from(encrypted.tag),
    ]),
  };
}

async function rawHttpRequest(options: {
  port: number;
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: Buffer | string;
}): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; bodyText: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            bodyText: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

const cleanupList: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const fn of cleanupList.splice(0).reverse()) {
    await fn();
  }
});

async function createBridgeHarness(options?: {
  portOverride?: number;
  maxConcurrentBodyReads?: number;
  maxInFlightBodyBytes?: number;
  maxSessions?: number;
  beforeClipReceiptWrite?: () => void;
  vaultTestHooks?: VaultManagerOptions["testHooks"];
}) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-bridge-test-"));
  const cacheRoot = path.join(root, "cache");
  const vaultDir = path.join(root, "vault");
  const userDataDir = path.join(root, "user-data");
  const credentialsDir = path.join(userDataDir, "credentials");

  const vaultEvents: VaultEvent[] = [];
  const mergedHooks: VaultManagerOptions["testHooks"] | undefined =
    options?.beforeClipReceiptWrite || options?.vaultTestHooks
      ? {
          ...(options.beforeClipReceiptWrite
            ? { beforeClipReceiptWrite: options.beforeClipReceiptWrite }
            : {}),
          ...options.vaultTestHooks,
        }
      : undefined;
  const vaultManager = new VaultManager({
    cacheRootOverride: cacheRoot,
    credentialsDir,
    testHooks: mergedHooks,
  });
  vaultManager.onVaultEvent((ev) => vaultEvents.push(ev));
  await vaultManager.open(vaultDir, { name: "Test Studio Vault", createIfMissing: true });

  const settingsStore = new AppSettingsStore(userDataDir, vaultDir);
  const credentialsStore = new BridgeCredentialsStore({
    credentialsDir,
    cipher: createMockCipher(),
    guardVaultDir: vaultDir,
  });
  const bridge = new ExtensionBridgeServer({
    vaultManager,
    settingsStore,
    credentialsStore,
    appVersion: "3.0.0-test",
    onVaultEvent: (ev) => vaultEvents.push(ev),
    portOverride: options?.portOverride ?? 0,
    heartbeatIntervalMs: 60_000,
    maxConcurrentBodyReads: options?.maxConcurrentBodyReads,
    maxInFlightBodyBytes: options?.maxInFlightBodyBytes,
    ...(options?.maxSessions !== undefined ? { maxSessions: options.maxSessions } : {}),
  });

  cleanupList.push(async () => {
    bridge.forceCloseSync();
    await bridge.stop();
    vaultManager.close();
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  const status = await bridge.start();
  return {
    root,
    cacheRoot,
    vaultDir,
    userDataDir,
    credentialsDir,
    vaultManager,
    settingsStore,
    credentialsStore,
    bridge,
    status,
    baseUrl: `http://127.0.0.1:${status.port}`,
    vaultEvents,
  };
}

describe("[B1] Extension bridge mutual auth, AEAD, anti-replay, 25 MiB frames, SSE privacy, and rotation", () => {
  it("keeps /health and /challenge free of vault metadata, rejects bad secrets without pinning origin, and isolates trust anchor outside Vault", async () => {
    const h = await createBridgeHarness();

    // 1. Trust anchor exists encrypted outside Vault and is absent from getStatus()
    expect(fs.existsSync(path.join(h.credentialsDir, "bridge-token.enc.json"))).toBe(true);
    const rawTokenFile = await fsp.readFile(
      path.join(h.credentialsDir, "bridge-token.enc.json"),
      "utf8",
    );
    const pairing = await h.bridge.getPairingCode();
    const parsedPairing = parseBridgePairingCode(pairing.pairingCode);
    expect(rawTokenFile).not.toContain(parsedPairing.bridgeSecret);
    expect("pairingPayload" in h.status).toBe(false);
    expect("pairingCode" in h.status).toBe(false);
    expect("bridgeSecret" in h.status).toBe(false);

    // 2. /v1/health allows no-Origin SW checks, rejects http(s)/file/null Origins, and omits vault metadata
    const healthNoOrigin = await fetch(`${h.baseUrl}/v1/health`);
    expect(healthNoOrigin.status).toBe(200);
    const healthJson = (await healthNoOrigin.json()) as Record<string, unknown>;
    expect(healthJson).toEqual({
      ok: true,
      app: "bower",
      version: "3.0.0-test",
      protocolVersion: 1,
    });
    expect("vaultOpen" in healthJson).toBe(false);
    expect("vaultLabel" in healthJson).toBe(false);
    expect("vaultInstanceKey" in healthJson).toBe(false);
    expect("serverId" in healthJson).toBe(false);

    for (const badOrigin of [
      "https://evil.example.com",
      "http://localhost:5173",
      "file://",
      "null",
    ]) {
      const badHealth = await fetch(`${h.baseUrl}/v1/health`, {
        headers: { Origin: badOrigin },
      });
      expect(badHealth.status).toBe(403);
    }

    const healthWithExtOrigin = await fetch(`${h.baseUrl}/v1/health`, {
      headers: { Origin: VALID_EXTENSION_ORIGIN },
    });
    expect(healthWithExtOrigin.status).toBe(200);
    expect(healthWithExtOrigin.headers.get("access-control-allow-origin")).toBe(
      VALID_EXTENSION_ORIGIN,
    );
    expect(healthWithExtOrigin.headers.get("vary")).toBe("Origin");
    expect(healthWithExtOrigin.headers.get("access-control-allow-private-network")).toBe("true");
    expect(healthWithExtOrigin.headers.get("access-control-allow-credentials")).toBeNull();

    // 3. Mismatched Host header is rejected with 403
    const badHost = await rawHttpRequest({
      port: h.status.port,
      method: "GET",
      path: "/v1/health",
      headers: { Host: "evil.example.com:19471" },
    });
    expect(badHost.statusCode).toBe(403);

    // 4. /v1/auth/challenge rejects missing Origin / X-Bower-Client, rejects wrong serverId without leaking real serverId, and returns zero vault metadata
    const challengeNoOrigin = await fetch(`${h.baseUrl}/v1/auth/challenge`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bower-Client": "bower-extension" },
      body: JSON.stringify({
        serverId: parsedPairing.serverId,
        clientNonceHex: "a".repeat(64),
      }),
    });
    expect(challengeNoOrigin.status).toBe(403);

    const wrongServerIdRes = await fetch(`${h.baseUrl}/v1/auth/challenge`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
      },
      body: JSON.stringify({
        serverId: "wrong-server-id",
        clientNonceHex: "a".repeat(64),
      }),
    });
    expect(wrongServerIdRes.status).toBe(401);
    const wrongServerIdText = await wrongServerIdRes.text();
    expect(wrongServerIdText).not.toContain(parsedPairing.serverId);

    const challengeOk = await fetch(`${h.baseUrl}/v1/auth/challenge`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
      },
      body: JSON.stringify({
        serverId: parsedPairing.serverId,
        clientNonceHex: "b".repeat(64),
      }),
    });
    expect(challengeOk.status).toBe(200);
    const challengeBody = (await challengeOk.json()) as Record<string, unknown>;
    expect(BridgeAuthChallengeResponseSchema.safeParse(challengeBody).success).toBe(true);
    expect("vaultOpen" in challengeBody).toBe(false);
    expect("vaultLabel" in challengeBody).toBe(false);
    expect("vaultInstanceKey" in challengeBody).toBe(false);

    // 5. Wrong secret on /v1/pair/verify -> 401 zero leak and MUST NOT pin Origin
    const badProofHex = computeBridgeClientProof({
      bridgeSecret: "WrongSecret_00000000000000000000",
      sessionId: String(challengeBody.sessionId),
      serverId: parsedPairing.serverId,
      clientNonceHex: "b".repeat(64),
      serverNonceHex: String(challengeBody.serverNonceHex),
    });
    const badVerifyRes = await fetch(`${h.baseUrl}/v1/pair/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
      },
      body: JSON.stringify({
        sessionId: challengeBody.sessionId,
        clientProofHex: badProofHex,
      }),
    });
    expect(badVerifyRes.status).toBe(401);
    const badVerifyBody = await badVerifyRes.text();
    expect(badVerifyBody).toContain("BRIDGE_AUTH_FAILED");
    expect(badVerifyBody).not.toContain("Test Studio Vault");
    expect((await h.settingsStore.getPairingInfo()).pairedExtensionOrigin).toBeUndefined();

    // 6. Valid /v1/pair/verify pins pairedExtensionOrigin and rejects other extension Origins
    const paired = await performAuthenticatedHandshake({
      baseUrl: h.baseUrl,
      pairingCode: pairing.pairingCode,
      origin: VALID_EXTENSION_ORIGIN,
      verifyPath: "/v1/pair/verify",
    });
    expect(paired.verifyPayload).toMatchObject({
      ok: true,
      vaultOpen: true,
      vaultInstanceKey: h.vaultManager.getStatus().vaultInstanceKey,
      vaultLabel: "Test Studio Vault",
    });
    expect((await h.settingsStore.getPairingInfo()).pairedExtensionOrigin).toBe(
      VALID_EXTENSION_ORIGIN,
    );

    const otherOriginChallenge = await fetch(`${h.baseUrl}/v1/auth/challenge`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Bower-Client": "bower-extension",
        Origin: OTHER_EXTENSION_ORIGIN,
      },
      body: JSON.stringify({
        serverId: parsedPairing.serverId,
        clientNonceHex: "c".repeat(64),
      }),
    });
    expect(otherOriginChallenge.status).toBe(403);

    // 7. Subsequent /v1/session/open from paired Origin succeeds
    const reopened = await performAuthenticatedHandshake({
      baseUrl: h.baseUrl,
      pairingCode: pairing.pairingCode,
      origin: VALID_EXTENSION_ORIGIN,
      verifyPath: "/v1/session/open",
    });
    expect(reopened.verifyPayload.ok).toBe(true);
    expect(reopened.verifyPayload.vaultOpen).toBe(true);
  });

  it("rejects 1-bit tamper, cross-session replay, same-session seq replay, and url_fallback while accepting full 25 MiB frame and rejecting >26 MiB with 413", async () => {
    const h = await createBridgeHarness();
    const pairing = await h.bridge.getPairingCode();
    const vaultKey = h.vaultManager.getStatus().vaultInstanceKey;

    const sessionA = await performAuthenticatedHandshake({
      baseUrl: h.baseUrl,
      pairingCode: pairing.pairingCode,
    });
    const sessionB = await performAuthenticatedHandshake({
      baseUrl: h.baseUrl,
      pairingCode: pairing.pairingCode,
      verifyPath: "/v1/session/open",
    });

    // No url_fallback route or query mode
    for (const urlPath of [
      "/v1/clips/url-fallback",
      "/v1/url-fallback",
      "/v1/clips?mode=url_fallback",
    ]) {
      const fallbackRes = await fetch(`${h.baseUrl}${urlPath}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Bower-Client": "bower-extension",
          Origin: VALID_EXTENSION_ORIGIN,
        },
        body: JSON.stringify({ sourceImageUrl: "https://example.com/a.png" }),
      });
      expect(fallbackRes.status).toBe(400);
    }

    const pngBytes = new Uint8Array(await createSamplePng([18, 128, 232]));
    const pngSha = computeSha256(pngBytes);

    // Prepare valid seq=1 clip wire frame for sessionA
    const validWire1 = buildEncryptedClipWireBody({
      clientCrypto: sessionA.clientCrypto,
      meta: {
        targetVaultInstanceKey: vaultKey,
        clientClipId: "clip_b1_01",
        contentSha256: pngSha,
        title: "Secret Design Clip Title",
        notes: "Private notes should never leak on SSE",
        sourcePageUrl: "https://private.example.com/secret-board",
        sourceImageUrl: "https://cdn.example.com/private.png",
        captureSource: "extension",
      },
      rawBytes: pngBytes,
    });

    // 1. Flip 1 bit in ciphertext (after 12B IV) -> 401 AND does not advance replay guard!
    const tamperedBody = Buffer.from(validWire1.body);
    tamperedBody[14] = (tamperedBody[14] ?? 0) ^ 0x01;
    const tamperRes = await fetch(`${h.baseUrl}/v1/clips`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
        "X-Bower-Session-Id": sessionA.sessionId,
        "X-Bower-Seq": String(validWire1.seq),
        "X-Idempotency-Key": "clip_b1_01",
        "X-Bower-Target-Vault": vaultKey,
      },
      body: tamperedBody,
    });
    expect(tamperRes.status).toBe(401);

    // 2. Cross-session replay (sessionA's packet sent with sessionB's sessionId) -> 401
    const crossSessionRes = await fetch(`${h.baseUrl}/v1/clips`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
        "X-Bower-Session-Id": sessionB.sessionId,
        "X-Bower-Seq": String(validWire1.seq),
        "X-Idempotency-Key": "clip_b1_01",
        "X-Bower-Target-Vault": vaultKey,
      },
      body: validWire1.body,
    });
    expect(crossSessionRes.status).toBe(401);

    // 3. Original untampered seq=1 still succeeds (201) because tampered frame never poisoned seq!
    const validRes1 = await fetch(`${h.baseUrl}/v1/clips`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
        "X-Bower-Session-Id": sessionA.sessionId,
        "X-Bower-Seq": String(validWire1.seq),
        "X-Idempotency-Key": "clip_b1_01",
        "X-Bower-Target-Vault": vaultKey,
      },
      body: validWire1.body,
    });
    expect(validRes1.status).toBe(201);
    const clipReply1 = decryptEnvelopeJson(
      sessionA.clientCrypto,
      BRIDGE_DIRECTIONS.SERVER_TO_CLIENT,
      "POST",
      "/v1/clips",
      await validRes1.json(),
    );
    expect(clipReply1).toMatchObject({
      ok: true,
      targetVaultInstanceKey: vaultKey,
      clientClipId: "clip_b1_01",
      contentSha256: pngSha,
      outcome: "created",
      idempotentHit: false,
      alreadyExists: false,
    });

    // 4. Same-session exact replay (seq=1 repeated) -> 401!
    const replayRes = await fetch(`${h.baseUrl}/v1/clips`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
        "X-Bower-Session-Id": sessionA.sessionId,
        "X-Bower-Seq": String(validWire1.seq),
        "X-Idempotency-Key": "clip_b1_01",
        "X-Bower-Target-Vault": vaultKey,
      },
      body: validWire1.body,
    });
    expect(replayRes.status).toBe(401);

    // 5. Full 25 MiB valid image inside binary AEAD frame (<= 26 MiB) succeeds!
    const full25Mib = await createExactSizedValidPng(BRIDGE_MAX_CLIP_BYTES);
    const full25MibSha = computeSha256(full25Mib);
    const wire25Mib = buildEncryptedClipWireBody({
      clientCrypto: sessionA.clientCrypto,
      meta: {
        targetVaultInstanceKey: vaultKey,
        clientClipId: "clip_full_25mib",
        contentSha256: full25MibSha,
        title: "Full 25 MiB Image",
        captureSource: "extension",
      },
      rawBytes: full25Mib,
    });
    expect(wire25Mib.body.byteLength).toBeLessThanOrEqual(BRIDGE_MAX_FRAME_BYTES);
    const res25Mib = await fetch(`${h.baseUrl}/v1/clips`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
        "X-Bower-Session-Id": sessionA.sessionId,
        "X-Bower-Seq": String(wire25Mib.seq),
        "X-Idempotency-Key": "clip_full_25mib",
        "X-Bower-Target-Vault": vaultKey,
      },
      body: wire25Mib.body,
    });
    expect(res25Mib.status).toBe(201);
    const reply25Mib = decryptEnvelopeJson(
      sessionA.clientCrypto,
      BRIDGE_DIRECTIONS.SERVER_TO_CLIENT,
      "POST",
      "/v1/clips",
      await res25Mib.json(),
    );
    expect(reply25Mib).toMatchObject({
      ok: true,
      clientClipId: "clip_full_25mib",
      contentSha256: full25MibSha,
      outcome: "created",
    });

    // 6. >26 MiB request receives HTTP 413 cleanly before socket closes (both Content-Length and chunked)
    const oversizedBuf = Buffer.alloc(BRIDGE_MAX_FRAME_BYTES + 1024, 0xaa);
    const res413Fetch = await fetch(`${h.baseUrl}/v1/clips`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
        "X-Bower-Session-Id": sessionA.sessionId,
        "X-Bower-Seq": "99",
        "X-Idempotency-Key": "clip_oversized_fetch",
        "X-Bower-Target-Vault": vaultKey,
      },
      body: oversizedBuf,
    });
    expect(res413Fetch.status).toBe(413);
    expect(await res413Fetch.json()).toMatchObject({
      ok: false,
      error: { code: "FILE_TOO_LARGE" },
    });

    const res413Chunked = await rawHttpRequest({
      port: h.status.port,
      method: "POST",
      path: "/v1/clips",
      headers: {
        Host: `127.0.0.1:${h.status.port}`,
        "Content-Type": "application/octet-stream",
        "Transfer-Encoding": "chunked",
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
        "X-Bower-Session-Id": sessionA.sessionId,
        "X-Bower-Seq": "100",
        "X-Idempotency-Key": "clip_oversized_chunked",
        "X-Bower-Target-Vault": vaultKey,
      },
      body: oversizedBuf,
    });
    expect(res413Chunked.statusCode).toBe(413);
    expect(JSON.parse(res413Chunked.bodyText)).toMatchObject({
      ok: false,
      error: { code: "FILE_TOO_LARGE" },
    });
  }, 30_000);

  it("enforces SSE privacy + query rejection, rotates token & drops SSE <200ms, rejects cross-vault 409, and heals B4 recovery with 1 vault:reconciled", async () => {
    let failReceiptWrite = false;
    const h = await createBridgeHarness({
      beforeClipReceiptWrite: () => {
        if (failReceiptWrite) {
          throw new BowerError("ATOMIC_WRITE_FAILED", "Injected disk fault on clip receipt");
        }
      },
    });
    const pairing = await h.bridge.getPairingCode();
    const vaultKey = h.vaultManager.getStatus().vaultInstanceKey;

    const session = await performAuthenticatedHandshake({
      baseUrl: h.baseUrl,
      pairingCode: pairing.pairingCode,
    });

    // Query credentials on SSE must be rejected with 400
    const sseQueryRejected = await fetch(`${h.baseUrl}/v1/events?token=forbidden`, {
      headers: {
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
        "X-Bower-Session-Id": session.sessionId,
        Accept: "text/event-stream",
      },
    });
    expect(sseQueryRejected.status).toBe(400);

    // Open SSE stream
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${h.baseUrl}/v1/events`, {
      headers: {
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
        "X-Bower-Session-Id": session.sessionId,
        Accept: "text/event-stream",
      },
      signal: sseAbort.signal,
    });
    expect(sseRes.status).toBe(200);
    const sseBody = sseRes.body;
    if (!sseBody) {
      throw new Error("Expected SSE response body");
    }
    const reader = sseBody.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = "";
    const rawSseFrames: string[] = [];
    const decryptedSseEvents: Array<Record<string, unknown>> = [];

    let sseClosedAt = 0;
    const pumpSse = (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          sseBuffer += decoder.decode(value, { stream: true });
          const parts = sseBuffer.split("\n\n");
          sseBuffer = parts.pop() ?? "";
          for (const frame of parts) {
            rawSseFrames.push(frame);
            if (frame.startsWith("data: ")) {
              const envJson = JSON.parse(frame.slice(6)) as unknown;
              const eventObj = decryptEnvelopeJson(
                session.clientCrypto,
                BRIDGE_DIRECTIONS.SSE,
                "GET",
                "/v1/events",
                envJson,
              );
              BridgeSseEventSchema.parse(eventObj);
              decryptedSseEvents.push(eventObj);
            }
          }
        }
      } catch {
        // Closed on rotation or abort.
      } finally {
        sseClosedAt = performance.now();
      }
    })();

    // Wait for initial bridge:status SSE frame
    await new Promise((r) => setTimeout(r, 40));
    expect(decryptedSseEvents.some((e) => e.type === "bridge:status")).toBe(true);

    // Cross-vault mismatch -> encrypted 409 VAULT_TARGET_MISMATCH
    const wrongVaultKey = "f".repeat(64);
    const pngBytes = new Uint8Array(await createSamplePng([200, 60, 40]));
    const pngSha = computeSha256(pngBytes);
    const wrongVaultWire = buildEncryptedClipWireBody({
      clientCrypto: session.clientCrypto,
      meta: {
        targetVaultInstanceKey: wrongVaultKey,
        clientClipId: "clip_wrong_vault",
        contentSha256: pngSha,
        title: "Wrong Vault Clip",
      },
      rawBytes: pngBytes,
    });
    const wrongVaultRes = await fetch(`${h.baseUrl}/v1/clips`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
        "X-Bower-Session-Id": session.sessionId,
        "X-Bower-Seq": String(wrongVaultWire.seq),
        "X-Idempotency-Key": "clip_wrong_vault",
        "X-Bower-Target-Vault": wrongVaultKey,
      },
      body: wrongVaultWire.body,
    });
    expect(wrongVaultRes.status).toBe(409);
    const wrongVaultReply = decryptEnvelopeJson(
      session.clientCrypto,
      BRIDGE_DIRECTIONS.SERVER_TO_CLIENT,
      "POST",
      "/v1/clips",
      await wrongVaultRes.json(),
    );
    expect(wrongVaultReply).toMatchObject({
      ok: false,
      error: {
        code: "VAULT_TARGET_MISMATCH",
        activeVaultInstanceKey: vaultKey,
        activeVaultLabel: "Test Studio Vault",
      },
    });

    // B4 recovery: inject receipt fault -> dirty vault -> subsequent request returns encrypted 503 VAULT_RECOVERY_REQUIRED
    failReceiptWrite = true;
    const wireFault = buildEncryptedClipWireBody({
      clientCrypto: session.clientCrypto,
      meta: {
        targetVaultInstanceKey: vaultKey,
        clientClipId: "clip_b4_fault",
        contentSha256: pngSha,
        title: "Secret Sensitive Title",
        notes: "Secret Sensitive Notes",
        sourcePageUrl: "https://sensitive.example.com/board",
      },
      rawBytes: pngBytes,
    });
    const faultRes = await fetch(`${h.baseUrl}/v1/clips`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
        "X-Bower-Session-Id": session.sessionId,
        "X-Bower-Seq": String(wireFault.seq),
        "X-Idempotency-Key": "clip_b4_fault",
        "X-Bower-Target-Vault": vaultKey,
      },
      body: wireFault.body,
    });
    expect(faultRes.status).toBe(500);
    const faultReply = decryptEnvelopeJson(
      session.clientCrypto,
      BRIDGE_DIRECTIONS.SERVER_TO_CLIENT,
      "POST",
      "/v1/clips",
      await faultRes.json(),
    );
    expect(faultReply).toMatchObject({ ok: false, error: { code: "ATOMIC_WRITE_FAILED" } });

    // Next request while fault persists -> encrypted 503 VAULT_RECOVERY_REQUIRED
    const wireBlocked = buildEncryptedClipWireBody({
      clientCrypto: session.clientCrypto,
      meta: {
        targetVaultInstanceKey: vaultKey,
        clientClipId: "clip_b4_fault",
        contentSha256: pngSha,
        title: "Secret Sensitive Title",
      },
      rawBytes: pngBytes,
    });
    const blockedRes = await fetch(`${h.baseUrl}/v1/clips`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
        "X-Bower-Session-Id": session.sessionId,
        "X-Bower-Seq": String(wireBlocked.seq),
        "X-Idempotency-Key": "clip_b4_fault",
        "X-Bower-Target-Vault": vaultKey,
      },
      body: wireBlocked.body,
    });
    expect(blockedRes.status).toBe(503);
    const blockedReply = decryptEnvelopeJson(
      session.clientCrypto,
      BRIDGE_DIRECTIONS.SERVER_TO_CLIENT,
      "POST",
      "/v1/clips",
      await blockedRes.json(),
    );
    expect(blockedReply).toMatchObject({ ok: false, error: { code: "VAULT_RECOVERY_REQUIRED" } });

    // Clear fault in-process -> replay heals cleanly and emits exactly 1 vault:reconciled + clip:synced SSE
    failReceiptWrite = false;
    h.vaultEvents.length = 0;
    const wireHeal = buildEncryptedClipWireBody({
      clientCrypto: session.clientCrypto,
      meta: {
        targetVaultInstanceKey: vaultKey,
        clientClipId: "clip_b4_fault",
        contentSha256: pngSha,
        title: "Secret Sensitive Title",
      },
      rawBytes: pngBytes,
    });
    const healRes = await fetch(`${h.baseUrl}/v1/clips`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
        "X-Bower-Session-Id": session.sessionId,
        "X-Bower-Seq": String(wireHeal.seq),
        "X-Idempotency-Key": "clip_b4_fault",
        "X-Bower-Target-Vault": vaultKey,
      },
      body: wireHeal.body,
    });
    expect(healRes.status).toBe(200);
    const healReply = decryptEnvelopeJson(
      session.clientCrypto,
      BRIDGE_DIRECTIONS.SERVER_TO_CLIENT,
      "POST",
      "/v1/clips",
      await healRes.json(),
    );
    expect(healReply).toMatchObject({
      ok: true,
      idempotentHit: true,
      clientClipId: "clip_b4_fault",
    });
    expect(h.vaultEvents.filter((ev) => ev.type === "vault:reconciled")).toHaveLength(1);

    // Wait briefly for SSE clip:synced and verify zero sensitive title/URL/notes leaked
    await new Promise((r) => setTimeout(r, 40));
    expect(decryptedSseEvents.some((e) => e.type === "clip:synced")).toBe(true);
    const allSseText = `${rawSseFrames.join("\n")}\n${JSON.stringify(decryptedSseEvents)}`;
    expect(allSseText).not.toContain("Secret Sensitive Title");
    expect(allSseText).not.toContain("Secret Sensitive Notes");
    expect(allSseText).not.toContain("sensitive.example.com");

    // rotatePairingToken() disconnects active SSE in < 200ms, clears paired origin, and invalidates old session (401)
    const rotateStart = performance.now();
    const rotatedPromise = h.bridge.rotatePairingToken();
    await pumpSse;
    const disconnectMs = sseClosedAt - rotateStart;
    const rotated = await rotatedPromise;
    expect(disconnectMs).toBeLessThan(200);
    expect(rotated.pairingCode).not.toBe(pairing.pairingCode);
    expect((await h.settingsStore.getPairingInfo()).pairedExtensionOrigin).toBeUndefined();

    const oldSessionClipWire = buildEncryptedClipWireBody({
      clientCrypto: session.clientCrypto,
      meta: {
        targetVaultInstanceKey: vaultKey,
        clientClipId: "clip_after_rotate",
        contentSha256: pngSha,
      },
      rawBytes: pngBytes,
    });
    const staleSessionRes = await fetch(`${h.baseUrl}/v1/clips`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
        "X-Bower-Session-Id": session.sessionId,
        "X-Bower-Seq": String(oldSessionClipWire.seq),
        "X-Idempotency-Key": "clip_after_rotate",
        "X-Bower-Target-Vault": vaultKey,
      },
      body: oldSessionClipWire.body,
    });
    expect(staleSessionRes.status).toBe(401);
    sseAbort.abort();
  });

  it("reports port conflict without silently switching ports, rebinds on setPort, enforces admission 429, and returns 503 when Vault is closed", async () => {
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", () => resolve()));
    const blockerAddr = blocker.address() as net.AddressInfo;
    const occupiedPort = blockerAddr.port;
    cleanupList.push(() => new Promise<void>((resolve) => blocker.close(() => resolve())));

    const h = await createBridgeHarness({
      portOverride: occupiedPort,
      maxConcurrentBodyReads: 1,
    });
    expect(h.status.running).toBe(false);
    expect(h.status.port).toBe(occupiedPort);
    expect(h.status.lastError).toBeTruthy();
    await expect(h.bridge.getPairingCode()).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
    await expect(h.bridge.rotatePairingToken()).rejects.toMatchObject({ code: "INTERNAL_ERROR" });

    // Find a free port and rebind via setPort
    const probe = net.createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", () => resolve()));
    const freePort = (probe.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    const rebound = await h.bridge.setPort(freePort);
    expect(rebound.running).toBe(true);
    expect(rebound.port).toBe(freePort);
    expect(rebound.lastError).toBeNull();

    const activeBaseUrl = `http://127.0.0.1:${freePort}`;
    const pairing = await h.bridge.getPairingCode();
    const session = await performAuthenticatedHandshake({
      baseUrl: activeBaseUrl,
      pairingCode: pairing.pairingCode,
    });

    // Admission control: hold first body read open with slow socket, second gets 429 Retry-After: 2
    const vaultKey = h.vaultManager.getStatus().vaultInstanceKey;
    const heldReq = http.request({
      host: "127.0.0.1",
      port: freePort,
      method: "POST",
      path: "/v1/clips",
      headers: {
        Host: `127.0.0.1:${freePort}`,
        "Content-Type": "application/octet-stream",
        "Content-Length": "1024",
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
        "X-Bower-Session-Id": session.sessionId,
        "X-Bower-Seq": "1",
        "X-Idempotency-Key": "clip_held",
        "X-Bower-Target-Vault": vaultKey,
      },
    });
    heldReq.on("error", () => undefined);
    heldReq.write(Buffer.alloc(16, 1));
    await new Promise((r) => setTimeout(r, 40));

    const admitted429 = await fetch(`${activeBaseUrl}/v1/clips`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
        "X-Bower-Session-Id": session.sessionId,
        "X-Bower-Seq": "2",
        "X-Idempotency-Key": "clip_admit_429",
        "X-Bower-Target-Vault": vaultKey,
      },
      body: Buffer.alloc(64, 2),
    });
    expect(admitted429.status).toBe(429);
    expect(admitted429.headers.get("retry-after")).toBe("2");
    heldReq.destroy();
    await new Promise((r) => setTimeout(r, 30));

    // Closing Vault causes authenticated /v1/clips to return encrypted 503 VAULT_NOT_OPEN
    h.vaultManager.close();
    const pngBytes = new Uint8Array(await createSamplePng());
    const closedWire = buildEncryptedClipWireBody({
      clientCrypto: session.clientCrypto,
      meta: {
        targetVaultInstanceKey: vaultKey,
        clientClipId: "clip_closed_vault",
        contentSha256: computeSha256(pngBytes),
      },
      rawBytes: pngBytes,
    });
    const closedRes = await fetch(`${activeBaseUrl}/v1/clips`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
        "X-Bower-Session-Id": session.sessionId,
        "X-Bower-Seq": String(closedWire.seq),
        "X-Idempotency-Key": "clip_closed_vault",
        "X-Bower-Target-Vault": vaultKey,
      },
      body: closedWire.body,
    });
    expect(closedRes.status).toBe(503);
    const closedReply = decryptEnvelopeJson(
      session.clientCrypto,
      BRIDGE_DIRECTIONS.SERVER_TO_CLIENT,
      "POST",
      "/v1/clips",
      await closedRes.json(),
    );
    expect(closedReply).toMatchObject({ ok: false, error: { code: "VAULT_NOT_OPEN" } });
  });

  it("[SPEC-B1b] returns 401 and writes zero clips when rotatePairingToken() revokes a session mid-stream while reading POST /v1/clips body", async () => {
    const h = await createBridgeHarness();
    const pairing = await h.bridge.getPairingCode();
    const vaultKey = h.vaultManager.getSessionRef().vaultInstanceKey;
    const session = await performAuthenticatedHandshake({
      baseUrl: h.baseUrl,
      pairingCode: pairing.pairingCode,
    });
    const port = Number(new URL(h.baseUrl).port);

    const pngBytes = new Uint8Array(await createSamplePng([90, 140, 200]));
    const pngSha = computeSha256(pngBytes);
    const inFlightWire = buildEncryptedClipWireBody({
      clientCrypto: session.clientCrypto,
      meta: {
        targetVaultInstanceKey: vaultKey,
        clientClipId: "clip_inflight_rotate",
        contentSha256: pngSha,
        title: "Should Be Rejected After Rotation",
      },
      rawBytes: pngBytes,
    });

    const responsePromise = new Promise<{ statusCode: number; bodyText: string }>(
      (resolve, reject) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port,
            method: "POST",
            path: "/v1/clips",
            headers: {
              "Content-Type": "application/octet-stream",
              "Content-Length": String(inFlightWire.body.byteLength),
              "X-Bower-Client": "bower-extension",
              Origin: VALID_EXTENSION_ORIGIN,
              "X-Bower-Session-Id": session.sessionId,
              "X-Bower-Seq": String(inFlightWire.seq),
              "X-Idempotency-Key": "clip_inflight_rotate",
              "X-Bower-Target-Vault": vaultKey,
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (chunk) =>
              chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)),
            );
            res.on("end", () => {
              resolve({
                statusCode: res.statusCode ?? 0,
                bodyText: Buffer.concat(chunks).toString("utf8"),
              });
            });
          },
        );
        req.on("error", reject);

        // Send partial encrypted frame so server enters readBodyWithAdmission and awaits remaining bytes.
        req.write(inFlightWire.body.subarray(0, 16));
        void (async () => {
          await new Promise((r) => setTimeout(r, 35));
          await h.bridge.rotatePairingToken();
          req.write(inFlightWire.body.subarray(16));
          req.end();
        })();
      },
    );

    const outcome = await responsePromise;
    expect(outcome.statusCode).toBe(401);
    expect(JSON.parse(outcome.bodyText)).toMatchObject({
      ok: false,
      error: { code: "BRIDGE_AUTH_FAILED" },
    });
    expect(h.vaultManager.listInspirations({ includeDemo: true })).toHaveLength(0);
  });

  it("[Stage 4.1b] rejects /v1/pair/verify with 401 and leaves pairedExtensionOrigin unset when rotatePairingToken() fires mid-body", async () => {
    const h = await createBridgeHarness();
    const pairing = await h.bridge.getPairingCode();
    const parsedPairing = parseBridgePairingCode(pairing.pairingCode);
    const clientNonceHex = crypto.randomBytes(32).toString("hex");
    const port = Number(new URL(h.baseUrl).port);

    const challengeRes = await fetch(`${h.baseUrl}/v1/auth/challenge`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
      },
      body: JSON.stringify({ serverId: parsedPairing.serverId, clientNonceHex }),
    });
    expect(challengeRes.status).toBe(200);
    const challengeJson = BridgeAuthChallengeResponseSchema.parse(await challengeRes.json());
    const clientProofHex = computeBridgeClientProof({
      bridgeSecret: parsedPairing.bridgeSecret,
      sessionId: challengeJson.sessionId,
      serverId: parsedPairing.serverId,
      clientNonceHex,
      serverNonceHex: challengeJson.serverNonceHex,
    });
    const verifyBody = Buffer.from(
      JSON.stringify({ sessionId: challengeJson.sessionId, clientProofHex }),
      "utf8",
    );

    const resData = await new Promise<{ statusCode: number; bodyText: string }>(
      (resolve, reject) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port,
            method: "POST",
            path: "/v1/pair/verify",
            headers: {
              "Content-Type": "application/json",
              "Content-Length": String(verifyBody.byteLength),
              "X-Bower-Client": "bower-extension",
              Origin: VALID_EXTENSION_ORIGIN,
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
            res.on("end", () =>
              resolve({
                statusCode: res.statusCode ?? 0,
                bodyText: Buffer.concat(chunks).toString("utf8"),
              }),
            );
          },
        );
        req.on("error", reject);
        req.write(verifyBody.subarray(0, 12));
        void (async () => {
          await new Promise((r) => setTimeout(r, 35));
          await h.bridge.rotatePairingToken();
          req.write(verifyBody.subarray(12));
          req.end();
        })();
      },
    );

    expect(resData.statusCode).toBe(401);
    expect(JSON.parse(resData.bodyText)).toMatchObject({
      ok: false,
      error: { code: "BRIDGE_AUTH_FAILED" },
    });
    const pairingInfo = await h.settingsStore.getPairingInfo();
    expect(pairingInfo.pairedExtensionOrigin ?? null).toBeNull();
    expect(pairingInfo.pairedAt ?? null).toBeNull();
  });

  it("[Stage 4.1b] rejects queued POST /v1/clips with 401 and zero Vault writes/dirtiness when rotated while waiting on Vault mutex", async () => {
    let holderEntered!: () => void;
    const holderEnteredGate = new Promise<void>((resolve) => {
      holderEntered = resolve;
    });
    let releaseHolder!: () => void;
    const holderReleaseGate = new Promise<void>((resolve) => {
      releaseHolder = resolve;
    });
    let clipQueued!: () => void;
    const clipQueuedGate = new Promise<void>((resolve) => {
      clipQueued = resolve;
    });
    let blockHolderCommit = false;

    const h = await createBridgeHarness({
      vaultTestHooks: {
        beforeImportMetaCommit: async () => {
          if (blockHolderCommit) {
            holderEntered();
            await holderReleaseGate;
          }
        },
        onContextLockWait: () => {
          clipQueued();
        },
      },
    });

    const pairing = await h.bridge.getPairingCode();
    const vaultKey = h.vaultManager.getSessionRef().vaultInstanceKey;
    const session = await performAuthenticatedHandshake({
      baseUrl: h.baseUrl,
      pairingCode: pairing.pairingCode,
    });

    const holderPng = await createSamplePng([110, 120, 130]);
    blockHolderCommit = true;
    const holderPromise = h.vaultManager.importImage({
      bytesBase64: holderPng.toString("base64"),
      title: "Mutex Lock Holder",
    });
    await holderEnteredGate;

    const clipPng = new Uint8Array(await createSamplePng([18, 175, 95]));
    const queuedWire = buildEncryptedClipWireBody({
      clientCrypto: session.clientCrypto,
      meta: {
        targetVaultInstanceKey: vaultKey,
        clientClipId: "clip_lock_queue_revoke",
        contentSha256: computeSha256(clipPng),
        title: "Queued Must Be Aborted",
      },
      rawBytes: clipPng,
    });

    const clipResPromise = fetch(`${h.baseUrl}/v1/clips`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Bower-Client": "bower-extension",
        Origin: VALID_EXTENSION_ORIGIN,
        "X-Bower-Session-Id": session.sessionId,
        "X-Bower-Seq": String(queuedWire.seq),
        "X-Idempotency-Key": "clip_lock_queue_revoke",
        "X-Bower-Target-Vault": vaultKey,
      },
      body: queuedWire.body,
    });

    await clipQueuedGate;
    await h.bridge.rotatePairingToken();
    blockHolderCommit = false;
    releaseHolder();

    const [holderResult, clipRes] = await Promise.all([holderPromise, clipResPromise]);
    expect(holderResult.inspiration.title).toBe("Mutex Lock Holder");
    expect(clipRes.status).toBe(401);
    expect(await clipRes.json()).toMatchObject({
      ok: false,
      error: { code: "BRIDGE_AUTH_FAILED" },
    });

    expect(h.vaultManager.listInspirations({ includeDemo: true }).map((i) => i.title)).toEqual([
      "Mutex Lock Holder",
    ]);
    expect(
      fs.existsSync(
        path.join(h.vaultDir, "inspirations", "clip-receipts", "clip_lock_queue_revoke.json"),
      ),
    ).toBe(false);
    const cleanWrite = await h.vaultManager.upsertBoard({
      slug: "post-revoke-healthy",
      name: "Post Revoke Healthy",
    });
    expect(cleanWrite.slug).toBe("post-revoke-healthy");
  });

  it("reclaims popup SSE-only sessions on disconnect so repeated launches never exhaust the session cap", async () => {
    const h = await createBridgeHarness({ maxSessions: 2 });
    const pairing = await h.bridge.getPairingCode();
    const openAndClosePopupSession = async (verifyPath: "/v1/pair/verify" | "/v1/session/open") => {
      const session = await performAuthenticatedHandshake({
        baseUrl: h.baseUrl,
        pairingCode: pairing.pairingCode,
        verifyPath,
      });
      const ac = new AbortController();
      const res = await fetch(`${h.baseUrl}/v1/events`, {
        headers: {
          "X-Bower-Client": "bower-extension",
          Origin: VALID_EXTENSION_ORIGIN,
          "X-Bower-Session-Id": session.sessionId,
          Accept: "text/event-stream",
        },
        signal: ac.signal,
      });
      expect(res.status).toBe(200);
      const reader = res.body?.getReader();
      if (reader) {
        await reader.read();
        ac.abort();
        await reader.cancel().catch(() => undefined);
      }
      await new Promise((resolve) => setTimeout(resolve, 30));
    };

    await openAndClosePopupSession("/v1/pair/verify");
    await openAndClosePopupSession("/v1/session/open");
    await openAndClosePopupSession("/v1/session/open");
    await openAndClosePopupSession("/v1/session/open");
  });

  it("rolls back rotated credentials when clearing the paired Origin pin fails", async () => {
    const h = await createBridgeHarness();
    const before = await h.bridge.getPairingCode();
    await performAuthenticatedHandshake({
      baseUrl: h.baseUrl,
      pairingCode: before.pairingCode,
    });
    expect((await h.settingsStore.getPairingInfo()).pairedExtensionOrigin).toBe(
      VALID_EXTENSION_ORIGIN,
    );

    vi.spyOn(h.settingsStore, "setPairedExtensionOrigin").mockRejectedValueOnce(
      new BowerError("ATOMIC_WRITE_FAILED", "Simulated settings write failure"),
    );
    await expect(h.bridge.rotatePairingToken()).rejects.toMatchObject({
      code: "ATOMIC_WRITE_FAILED",
    });

    const after = await h.bridge.getPairingCode();
    expect(after.pairingCode).toBe(before.pairingCode);
    expect((await h.settingsStore.getPairingInfo()).pairedExtensionOrigin).toBe(
      VALID_EXTENSION_ORIGIN,
    );
    const session = await performAuthenticatedHandshake({
      baseUrl: h.baseUrl,
      pairingCode: after.pairingCode,
    });
    expect(session.sessionId).toBeTruthy();
  });
});
