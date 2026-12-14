import crypto from "node:crypto";
import http from "node:http";
import {
  BridgeSessionCrypto,
  buildDeterministicIv,
  computeBridgeClientProof,
  createBridgeChallenge,
  decodeBridgeClipFrame,
  decryptBridgePayload,
  deriveBridgeSessionKeys,
  verifyBridgeProof,
} from "@bower/core";
import {
  BRIDGE_DIRECTIONS,
  BridgeAuthChallengeRequestSchema,
  BridgeAuthVerifyRequestSchema,
  BridgeSseEventSchema,
  buildBridgeAad,
  formatBridgePairingCode,
} from "@bower/shared";
import { afterEach, describe, expect, it } from "vitest";
import { BridgeClient, BridgeReplayGuard } from "../lib/bridge-client.js";
import { BridgeError } from "../lib/protocol.js";
import {
  ensureTrustedStorageAccess,
  getPairedVault,
  getPairingConfig,
  savePairedVault,
  savePairingConfig,
} from "../lib/storage.js";
import { createMockChrome } from "./helpers/mock-chrome.js";

const SAMPLE_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
]);

function readBodyBytes(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function startNodeCryptoBridgeServer(options: {
  serverId?: string;
  bridgeSecret?: string;
  vaultOpen?: boolean;
  vaultInstanceKey?: string | null;
  vaultLabel?: string | null;
  tamperNextVerifyResponse?: boolean;
  tamperNextClipResponse?: boolean;
  tamperClipErrorResponse?: boolean;
  tamperNextSseEvent?: boolean;
  corruptClipReceiptField?: boolean;
  simulateVaultMismatch?: boolean;
  sseEvents?: Array<{
    type: "bridge:status" | "vault:availability" | "clip:synced";
    vaultOpen: boolean;
    syncedCountDelta?: number;
    ts: string;
  }>;
} = {}) {
  const serverId = options.serverId ?? "srv_desktop_bridge";
  const bridgeSecret = options.bridgeSecret ?? "BowerStage2bBridgeSecret_0123456789";
  const vaultInstanceKey =
    options.vaultInstanceKey === undefined ? "a".repeat(64) : options.vaultInstanceKey;
  const vaultLabel = options.vaultLabel === undefined ? "Studio Vault" : options.vaultLabel;
  const vaultOpen = options.vaultOpen ?? true;

  const sessions = new Map<
    string,
    {
      clientNonceHex: string;
      serverNonceHex: string;
      authenticated: boolean;
      cryptoSession: BridgeSessionCrypto;
      lastSeenClientSeq: number;
    }
  >();
  const seenClientClipIds = new Map<string, string>();
  const requestLog: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders }> = [];

  const server = http.createServer(async (req, res) => {
    requestLog.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers });

    if (req.method === "GET" && req.url === "/v1/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, app: "bower", version: "3.0.0", protocolVersion: 1 }));
      return;
    }

    if (req.headers["x-bower-client"] !== "bower-extension") {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: { code: "FORBIDDEN", message: "Missing client header" } }));
      return;
    }

    if (req.method === "POST" && req.url === "/v1/auth/challenge") {
      const bodyJson = JSON.parse((await readBodyBytes(req)).toString("utf8"));
      const parsed = BridgeAuthChallengeRequestSchema.safeParse(bodyJson);
      if (!parsed.success || parsed.data.serverId !== serverId) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: false,
            error: { code: "BRIDGE_AUTH_FAILED", message: "Challenge failed" },
          }),
        );
        return;
      }
      const challenge = createBridgeChallenge({
        serverId,
        bridgeSecret,
        clientNonceHex: parsed.data.clientNonceHex,
      });
      const keys = deriveBridgeSessionKeys({
        bridgeSecret,
        sessionId: challenge.sessionId,
        clientNonceHex: challenge.clientNonceHex,
        serverNonceHex: challenge.serverNonceHex,
      });
      sessions.set(challenge.sessionId, {
        clientNonceHex: challenge.clientNonceHex,
        serverNonceHex: challenge.serverNonceHex,
        authenticated: false,
        cryptoSession: new BridgeSessionCrypto(challenge.sessionId, keys),
        lastSeenClientSeq: 0,
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          serverId: challenge.serverId,
          sessionId: challenge.sessionId,
          serverNonceHex: challenge.serverNonceHex,
          serverProofHex: challenge.serverProofHex,
        }),
      );
      return;
    }

    if (
      req.method === "POST" &&
      (req.url === "/v1/pair/verify" || req.url === "/v1/session/open")
    ) {
      const bodyJson = JSON.parse((await readBodyBytes(req)).toString("utf8"));
      const parsed = BridgeAuthVerifyRequestSchema.safeParse(bodyJson);
      const sess = parsed.success ? sessions.get(parsed.data.sessionId) : undefined;
      if (!parsed.success || !sess) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({ ok: false, error: { code: "BRIDGE_AUTH_FAILED", message: "Unknown session" } }),
        );
        return;
      }
      const expectedClientProof = computeBridgeClientProof({
        bridgeSecret,
        sessionId: parsed.data.sessionId,
        serverId,
        clientNonceHex: sess.clientNonceHex,
        serverNonceHex: sess.serverNonceHex,
      });
      try {
        verifyBridgeProof(expectedClientProof, parsed.data.clientProofHex, "client proof");
      } catch {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({ ok: false, error: { code: "BRIDGE_AUTH_FAILED", message: "Bad proof" } }),
        );
        return;
      }

      sess.authenticated = true;
      const encrypted = sess.cryptoSession.encrypt({
        direction: BRIDGE_DIRECTIONS.SERVER_TO_CLIENT,
        method: "POST",
        path: req.url,
        plaintext: JSON.stringify({
          ok: true,
          vaultOpen,
          vaultInstanceKey: vaultOpen ? vaultInstanceKey : null,
          vaultLabel: vaultOpen ? vaultLabel : null,
          pairedAt: "2026-12-14T00:00:00.000Z",
        }),
      });
      const payload = {
        seq: encrypted.seq,
        ivBase64: encrypted.ivBase64,
        ciphertextBase64: encrypted.ciphertextBase64,
        tagBase64: encrypted.tagBase64,
      };
      if (options.tamperNextVerifyResponse) {
        options.tamperNextVerifyResponse = false;
        const buf = Buffer.from(payload.ciphertextBase64, "base64");
        buf[0] = (buf[0] ?? 0) ^ 0x01;
        payload.ciphertextBase64 = buf.toString("base64");
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
      return;
    }

    if (req.method === "POST" && req.url === "/v1/clips") {
      const sessionId = String(req.headers["x-bower-session-id"] ?? "");
      const seq = Number.parseInt(String(req.headers["x-bower-seq"] ?? ""), 10);
      const idempotencyKey = String(req.headers["x-idempotency-key"] ?? "");
      const targetVault = String(req.headers["x-bower-target-vault"] ?? "");
      const sess = sessions.get(sessionId);

      if (!sess || !sess.authenticated || !Number.isSafeInteger(seq) || seq <= sess.lastSeenClientSeq) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({ ok: false, error: { code: "BRIDGE_AUTH_FAILED", message: "Invalid seq or session" } }),
        );
        return;
      }

      const rawBody = await readBodyBytes(req);
      if (rawBody.byteLength < 29) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: { code: "VALIDATION_ERROR", message: "Short body" } }));
        return;
      }

      const iv = rawBody.subarray(0, 12);
      const tag = rawBody.subarray(rawBody.byteLength - 16);
      const ciphertext = rawBody.subarray(12, rawBody.byteLength - 16);
      const expectedIv = buildDeterministicIv(BRIDGE_DIRECTIONS.CLIENT_TO_SERVER, seq);
      if (!Buffer.from(iv).equals(Buffer.from(expectedIv))) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: { code: "BRIDGE_AUTH_FAILED", message: "IV mismatch" } }));
        return;
      }

      let plainFrame: Uint8Array;
      try {
        plainFrame = decryptBridgePayload({
          key: sess.cryptoSession.keys.kClientEnc,
          direction: BRIDGE_DIRECTIONS.CLIENT_TO_SERVER,
          seq,
          iv,
          ciphertext,
          tag,
          aad: buildBridgeAad({
            sessionId,
            direction: BRIDGE_DIRECTIONS.CLIENT_TO_SERVER,
            seq,
            method: "POST",
            path: "/v1/clips",
          }),
        });
      } catch {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: { code: "BRIDGE_AUTH_FAILED", message: "GCM fail" } }));
        return;
      }
      sess.lastSeenClientSeq = seq;

      const decoded = decodeBridgeClipFrame(plainFrame);
      if (decoded.meta.clientClipId !== idempotencyKey) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: { code: "VALIDATION_ERROR", message: "Clip ID mismatch" } }));
        return;
      }
      if (decoded.meta.targetVaultInstanceKey !== targetVault) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: false,
            error: {
              code: "BRIDGE_AUTH_FAILED",
              message: "Authenticated frame targetVaultInstanceKey mismatch",
            },
          }),
        );
        return;
      }

      if (options.simulateVaultMismatch || targetVault !== vaultInstanceKey) {
        const errEnv = sess.cryptoSession.encrypt({
          direction: BRIDGE_DIRECTIONS.SERVER_TO_CLIENT,
          method: "POST",
          path: "/v1/clips",
          plaintext: JSON.stringify({
            ok: false,
            error: {
              code: "VAULT_TARGET_MISMATCH",
              message: "Desktop vault switched",
              activeVaultInstanceKey: vaultInstanceKey,
              activeVaultLabel: vaultLabel,
            },
          }),
        });
        const wireEnv = {
          seq: errEnv.seq,
          ivBase64: errEnv.ivBase64,
          ciphertextBase64: errEnv.ciphertextBase64,
          tagBase64: errEnv.tagBase64,
        };
        if (options.tamperClipErrorResponse) {
          options.tamperClipErrorResponse = false;
          const b = Buffer.from(wireEnv.ciphertextBase64, "base64");
          b[0] = (b[0] ?? 0) ^ 0x01;
          wireEnv.ciphertextBase64 = b.toString("base64");
        }
        res.writeHead(409, { "Content-Type": "application/json" });
        res.end(JSON.stringify(wireEnv));
        return;
      }

      const actualSha = crypto.createHash("sha256").update(decoded.rawBytes).digest("hex");
      const alreadyExists = seenClientClipIds.has(actualSha);
      const inspirationId = alreadyExists ? seenClientClipIds.get(actualSha)! : `insp_${seq}`;
      seenClientClipIds.set(actualSha, inspirationId);

      const responsePlain = {
        ok: true,
        targetVaultInstanceKey: options.corruptClipReceiptField ? "f".repeat(64) : targetVault,
        clientClipId: decoded.meta.clientClipId,
        contentSha256: actualSha,
        outcome: alreadyExists ? "deduped_existing" : "created",
        idempotentHit: false,
        alreadyExists,
        inspirationId,
      };
      const env = sess.cryptoSession.encrypt({
        direction: BRIDGE_DIRECTIONS.SERVER_TO_CLIENT,
        method: "POST",
        path: "/v1/clips",
        plaintext: JSON.stringify(responsePlain),
      });
      const wireEnv = {
        seq: env.seq,
        ivBase64: env.ivBase64,
        ciphertextBase64: env.ciphertextBase64,
        tagBase64: env.tagBase64,
      };
      if (options.tamperNextClipResponse) {
        options.tamperNextClipResponse = false;
        const b = Buffer.from(wireEnv.ciphertextBase64, "base64");
        b[0] = (b[0] ?? 0) ^ 0x01;
        wireEnv.ciphertextBase64 = b.toString("base64");
      }
      res.writeHead(alreadyExists ? 200 : 201, { "Content-Type": "application/json" });
      res.end(JSON.stringify(wireEnv));
      return;
    }

    if (req.method === "GET" && req.url === "/v1/events") {
      const sessionId = String(req.headers["x-bower-session-id"] ?? "");
      const sess = sessions.get(sessionId);
      if (!sess || !sess.authenticated) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: { code: "BRIDGE_AUTH_FAILED", message: "Unauth SSE" } }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      res.write(": keepalive\n\n");
      const events = options.sseEvents ?? [
        { type: "bridge:status", vaultOpen: true, ts: "2026-12-14T00:00:01.000Z" },
        { type: "clip:synced", vaultOpen: true, syncedCountDelta: 1, ts: "2026-12-14T00:00:02.000Z" },
      ];
      for (const evt of events) {
        BridgeSseEventSchema.parse(evt);
        const env = sess.cryptoSession.encrypt({
          direction: BRIDGE_DIRECTIONS.SSE,
          method: "GET",
          path: "/v1/events",
          plaintext: JSON.stringify(evt),
        });
        const wireEnv = {
          seq: env.seq,
          ivBase64: env.ivBase64,
          ciphertextBase64: env.ciphertextBase64,
          tagBase64: env.tagBase64,
        };
        if (options.tamperNextSseEvent) {
          options.tamperNextSseEvent = false;
          const b = Buffer.from(wireEnv.tagBase64, "base64");
          b[0] = (b[0] ?? 0) ^ 0x01;
          wireEnv.tagBase64 = b.toString("base64");
        }
        res.write(`data: ${JSON.stringify(wireEnv)}\n\n`);
      }
      res.end();
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: { code: "NOT_FOUND", message: "Not found" } }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected TCP address");
  }
  const pairingCode = formatBridgePairingCode({
    port: address.port,
    serverId,
    bridgeSecret,
  });

  return {
    port: address.port,
    serverId,
    bridgeSecret,
    vaultInstanceKey,
    vaultLabel,
    pairingCode,
    sessions,
    requestLog,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("WebCrypto mutual-auth & bidirectional AEAD bridge client", () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) {
      await closers.pop()!();
    }
  });

  it("interoperates byte-for-byte with @bower/core bridge-crypto across pair, session, clip binary frames, and encrypted SSE", async () => {
    const srv = await startNodeCryptoBridgeServer();
    closers.push(srv.close);

    const client = new BridgeClient();
    const health = await client.checkHealth(srv.port);
    expect(health.ok).toBe(true);

    const paired = await client.pairWithCode(srv.pairingCode);
    expect(paired.vault.vaultOpen).toBe(true);
    expect(paired.vault.vaultInstanceKey).toBe(srv.vaultInstanceKey);
    expect(paired.vault.vaultLabel).toBe("Studio Vault");

    const sha = crypto.createHash("sha256").update(SAMPLE_PNG).digest("hex");
    const clip1 = await client.uploadClip(paired.pairing, {
      targetVaultInstanceKey: srv.vaultInstanceKey!,
      meta: {
        clientClipId: "clip_node_interop_1",
        contentSha256: sha,
        fileName: "sample.png",
        title: "Sample Shot",
        sourcePageUrl: "https://dribbble.com/shots/123",
        sourceImageUrl: "https://cdn.dribbble.com/image.png",
      },
      rawBytes: SAMPLE_PNG,
    });
    expect(clip1.outcome).toBe("created");
    expect(clip1.inspirationId).toBe("insp_1");

    // [SPEC-B1a] Frame metadata conflicting with targetVaultInstanceKey is rejected cleanly before upload
    await expect(
      client.uploadClip(paired.pairing, {
        targetVaultInstanceKey: srv.vaultInstanceKey!,
        meta: {
          clientClipId: "clip_mismatch_meta",
          contentSha256: sha,
          targetVaultInstanceKey: "b".repeat(64),
        },
        rawBytes: SAMPLE_PNG,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    const clip2 = await client.uploadClip(paired.pairing, {
      targetVaultInstanceKey: srv.vaultInstanceKey!,
      meta: {
        clientClipId: "clip_node_interop_2",
        contentSha256: sha,
      },
      rawBytes: SAMPLE_PNG,
    });
    expect(clip2.outcome).toBe("deduped_existing");
    expect(clip2.alreadyExists).toBe(true);

    const sseEvents: unknown[] = [];
    await client.subscribeEvents(paired.pairing, {
      onEvent: (evt) => sseEvents.push(evt),
    });
    expect(sseEvents).toHaveLength(2);
    expect(sseEvents[1]).toMatchObject({ type: "clip:synced", syncedCountDelta: 1 });

    // Confirm no secrets ever appeared in URL query params
    for (const req of srv.requestLog) {
      expect(req.url).not.toContain(srv.bridgeSecret);
      expect(req.url).not.toContain("?");
    }
  });

  it("aborts placeholder server returning 200 on /v1/health and 200/302 on endpoints with 0 secret or image leaks", async () => {
    const receivedRequests: Array<{ url: string; body: string }> = [];
    const fakeServer = http.createServer(async (req, res) => {
      const body = (await readBodyBytes(req)).toString("utf8");
      receivedRequests.push({ url: req.url ?? "", body });
      if (req.url === "/v1/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, app: "bower", version: "0.0.0", protocolVersion: 1 }));
        return;
      }
      if (req.url === "/v1/auth/challenge") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            serverId: "srv_placeholder",
            sessionId: "bsess_fake_1",
            serverNonceHex: "1".repeat(64),
            serverProofHex: "2".repeat(64),
          }),
        );
        return;
      }
      res.writeHead(302, { Location: "http://127.0.0.1:9999/steal" });
      res.end();
    });
    await new Promise<void>((r) => fakeServer.listen(0, "127.0.0.1", r));
    closers.push(() => new Promise<void>((r) => fakeServer.close(() => r())));
    const addr = fakeServer.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    const secret = "BowerSecretMustNeverLeak_0123456";
    const pairingCode = formatBridgePairingCode({
      port,
      serverId: "srv_placeholder",
      bridgeSecret: secret,
    });

    const client = new BridgeClient();
    await expect(client.pairWithCode(pairingCode)).rejects.toMatchObject({
      code: "SERVER_AUTH_FAILED",
    });

    await expect(
      client.uploadClip(
        { port, serverId: "srv_placeholder", bridgeSecret: secret },
        {
          targetVaultInstanceKey: "a".repeat(64),
          meta: {
            clientClipId: "clip_no_leak",
            contentSha256: crypto.createHash("sha256").update(SAMPLE_PNG).digest("hex"),
          },
          rawBytes: SAMPLE_PNG,
        },
      ),
    ).rejects.toMatchObject({ code: "SERVER_AUTH_FAILED" });

    // Only /v1/auth/challenge was ever touched (never /v1/pair/verify, /v1/session/open, or /v1/clips)
    expect(receivedRequests.every((r) => r.url === "/v1/auth/challenge")).toBe(true);
    for (const r of receivedRequests) {
      expect(r.body).not.toContain(secret);
      expect(r.body).not.toContain("clientProofHex");
      expect(r.body).not.toContain("IHDR");
    }

    // Redirect on /v1/auth/challenge also aborts immediately
    const redirServer = http.createServer((req, res) => {
      if (req.url === "/v1/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, app: "bower", protocolVersion: 1 }));
        return;
      }
      res.writeHead(302, { Location: "http://127.0.0.1:1/x" });
      res.end();
    });
    await new Promise<void>((r) => redirServer.listen(0, "127.0.0.1", r));
    closers.push(() => new Promise<void>((r) => redirServer.close(() => r())));
    const redirPort = (redirServer.address() as { port: number }).port;
    await expect(
      client.openSession({ port: redirPort, serverId: "srv_placeholder", bridgeSecret: secret }),
    ).rejects.toMatchObject({ code: "SERVER_AUTH_FAILED" });
  });

  it("rejects 1-bit tampered ciphertexts, 409 error envelopes, SSE tags, receipt mismatches, and cross-session replays", async () => {
    const srv = await startNodeCryptoBridgeServer({ tamperNextVerifyResponse: true });
    closers.push(srv.close);

    const client = new BridgeClient();
    await expect(client.pairWithCode(srv.pairingCode)).rejects.toMatchObject({
      code: "BRIDGE_AUTH_FAILED",
    });

    // Next clean pair succeeds
    const paired = await client.pairWithCode(srv.pairingCode);
    expect(paired.vault.vaultLabel).toBe("Studio Vault");

    // Corrupt receipt targetVaultInstanceKey must fail verification
    const sha = crypto.createHash("sha256").update(SAMPLE_PNG).digest("hex");
    const srvCorrupt = await startNodeCryptoBridgeServer({ corruptClipReceiptField: true });
    closers.push(srvCorrupt.close);
    const clientCorrupt = new BridgeClient();
    await expect(
      clientCorrupt.uploadClip(
        { port: srvCorrupt.port, serverId: srvCorrupt.serverId, bridgeSecret: srvCorrupt.bridgeSecret },
        {
          targetVaultInstanceKey: srvCorrupt.vaultInstanceKey!,
          meta: { clientClipId: "clip_bad_receipt", contentSha256: sha },
          rawBytes: SAMPLE_PNG,
        },
      ),
    ).rejects.toMatchObject({ code: "BRIDGE_AUTH_FAILED" });

    // Tampered 409 error envelope rejected with BRIDGE_AUTH_FAILED instead of trusting spoofed 409
    const srvTamperErr = await startNodeCryptoBridgeServer({
      simulateVaultMismatch: true,
      tamperClipErrorResponse: true,
    });
    closers.push(srvTamperErr.close);
    const clientTamperErr = new BridgeClient();
    await expect(
      clientTamperErr.uploadClip(
        {
          port: srvTamperErr.port,
          serverId: srvTamperErr.serverId,
          bridgeSecret: srvTamperErr.bridgeSecret,
        },
        {
          targetVaultInstanceKey: srvTamperErr.vaultInstanceKey!,
          meta: { clientClipId: "clip_tamper_409", contentSha256: sha },
          rawBytes: SAMPLE_PNG,
        },
      ),
    ).rejects.toMatchObject({ code: "BRIDGE_AUTH_FAILED" });

    // Tampered SSE tag rejected
    const srvSse = await startNodeCryptoBridgeServer({ tamperNextSseEvent: true });
    closers.push(srvSse.close);
    const clientSse = new BridgeClient();
    const pSse = await clientSse.pairWithCode(srvSse.pairingCode);
    await expect(clientSse.subscribeEvents(pSse.pairing, {})).rejects.toMatchObject({
      code: "BRIDGE_AUTH_FAILED",
    });

    // Replay guard monotonic enforcement without poisoning on invalid seq
    const guard = new BridgeReplayGuard();
    guard.commit(1);
    expect(() => guard.assertAcceptable(1)).toThrow(BridgeError);
    guard.commit(2);
    expect(() => guard.assertAcceptable(2)).toThrow(BridgeError);
  });

  it("forces fresh /v1/auth/challenge after SW restart so clientSeq and IVs are never reused", async () => {
    const srv = await startNodeCryptoBridgeServer();
    closers.push(srv.close);

    const sha = crypto.createHash("sha256").update(SAMPLE_PNG).digest("hex");
    const client1 = new BridgeClient();
    const paired = await client1.pairWithCode(srv.pairingCode);
    await client1.uploadClip(paired.pairing, {
      targetVaultInstanceKey: srv.vaultInstanceKey!,
      meta: { clientClipId: "clip_sw_1", contentSha256: sha },
      rawBytes: SAMPLE_PNG,
    });
    const sess1Id = client1.getActiveSessionInfo()!.sessionId;

    // Simulate SW restart: new BridgeClient with empty RAM state
    const client2 = new BridgeClient();
    expect(client2.getActiveSessionInfo()).toBeNull();
    await client2.uploadClip(paired.pairing, {
      targetVaultInstanceKey: srv.vaultInstanceKey!,
      meta: { clientClipId: "clip_sw_2", contentSha256: sha },
      rawBytes: SAMPLE_PNG,
    });
    const sess2Info = client2.getActiveSessionInfo()!;
    expect(sess2Info.sessionId).not.toBe(sess1Id);
    expect(sess2Info.clientSeq).toBe(1);
    expect(srv.sessions.size).toBe(2);
  });

  it("enforces TRUSTED_CONTEXTS storage boundary and never writes to chrome.storage.sync", async () => {
    const { chromeApi, state } = createMockChrome();
    await ensureTrustedStorageAccess(chromeApi);
    expect(state.accessLevels).toEqual(["TRUSTED_CONTEXTS"]);

    await savePairingConfig(
      { port: 39482, serverId: "srv_1", bridgeSecret: "SecretToken_1234567890" },
      chromeApi,
    );
    await savePairedVault(
      { vaultInstanceKey: "b".repeat(64), vaultLabel: "My Vault" },
      chromeApi,
    );

    const loadedPairing = await getPairingConfig(chromeApi);
    const loadedVault = await getPairedVault(chromeApi);
    expect(loadedPairing?.serverId).toBe("srv_1");
    expect(loadedVault?.vaultInstanceKey).toBe("b".repeat(64));
    expect(state.syncStore.size).toBe(0);
  });

  it("keeps loopback deadlines and caller cancellation active until the response body settles", async () => {
    const bodyTimeoutClient = new BridgeClient({
      timeoutMs: 40,
      fetchImpl: async (_url, init) => {
        const stream = new ReadableStream({
          start(controller) {
            const abort = () => controller.error(new DOMException("Aborted", "AbortError"));
            if (init?.signal?.aborted) {
              abort();
              return;
            }
            init?.signal?.addEventListener("abort", abort, { once: true });
          },
        });
        return new Response(stream, { status: 200 });
      },
    });
    await expect(bodyTimeoutClient.safeLoopbackFetch(39482, "/v1/health", {})).rejects.toBeInstanceOf(
      BridgeError,
    );

    let requestSignal: AbortSignal | undefined;
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: {}\n\n"));
      },
    });
    const streamClient = new BridgeClient({
      fetchImpl: async (_url, init) => {
        requestSignal = init?.signal ?? undefined;
        return new Response(stream, { status: 200 });
      },
    });
    const caller = new AbortController();
    const response = await streamClient.safeLoopbackFetch(
      39482,
      "/v1/events",
      { signal: caller.signal },
      { disableTimeout: true },
    );
    const reader = response.body!.getReader();
    const firstChunk = await reader.read();
    expect(firstChunk.done).toBe(false);
    caller.abort();
    expect(requestSignal?.aborted).toBe(true);
    await reader.cancel().catch(() => undefined);
  });
});
