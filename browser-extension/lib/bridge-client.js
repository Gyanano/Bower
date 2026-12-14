import {
  BRIDGE_CLIENT_HEADER,
  BRIDGE_DIRECTIONS,
  BRIDGE_HKDF_INFO_CLIENT_ENC,
  BRIDGE_HKDF_INFO_SERVER_ENC,
  BRIDGE_HKDF_INFO_SSE_ENC,
  BridgeError,
  buildBridgeAad,
  buildDeterministicIv,
  base64ToBytes,
  bytesToHex,
  concatBytes,
  constantTimeEqualBytes,
  encodeBridgeBinaryFrame,
  hexToBytes,
  NONCE_HEX_REGEX,
  parseBridgePairingCode,
  PROOF_HEX_REGEX,
  SAFE_ID_REGEX,
  sanitizePublicHttpUrl,
  SHA256_HEX_REGEX,
  utf8Decode,
  utf8Encode,
} from "./protocol.js";

const DEFAULT_REQUEST_TIMEOUT_MS = 12_000;
const ALLOWED_SSE_EVENT_TYPES = new Set([
  "bridge:status",
  "vault:availability",
  "clip:synced",
]);

function getSubtleCrypto() {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new BridgeError("BRIDGE_AUTH_FAILED", "WebCrypto SubtleCrypto is unavailable");
  }
  return subtle;
}

function assertPlainObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new BridgeError("BRIDGE_AUTH_FAILED", `Invalid ${label}: expected object`);
  }
}

function assertExactKeys(obj, requiredKeys, optionalKeys, label) {
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  for (const key of requiredKeys) {
    if (!Object.hasOwn(obj, key)) {
      throw new BridgeError("BRIDGE_AUTH_FAILED", `Missing ${label} field: ${key}`);
    }
  }
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new BridgeError("BRIDGE_AUTH_FAILED", `Unexpected ${label} field: ${key}`);
    }
  }
}

/**
 * Generates a 32-byte (64-hex) cryptographically random client challenge nonce.
 */
export function generateClientNonceHex() {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

/**
 * Computes HMAC-SHA256 mutual-auth proof matching @bower/core `bridge-crypto.ts`.
 */
export async function computeBridgeProofHex({
  bridgeSecret,
  role,
  sessionId,
  serverId,
  clientNonceHex,
  serverNonceHex,
}) {
  if (role !== "server-proof" && role !== "client-proof") {
    throw new BridgeError("BRIDGE_AUTH_FAILED", `Unsupported proof role: ${role}`);
  }
  if (!NONCE_HEX_REGEX.test(clientNonceHex) || !NONCE_HEX_REGEX.test(serverNonceHex)) {
    throw new BridgeError("BRIDGE_AUTH_FAILED", "Invalid challenge nonce format");
  }
  const subtle = getSubtleCrypto();
  const hmacKey = await subtle.importKey(
    "raw",
    utf8Encode(bridgeSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const payload = `${role}|${sessionId}|${serverId}|${clientNonceHex}|${serverNonceHex}`;
  const signature = await subtle.sign("HMAC", hmacKey, utf8Encode(payload));
  return bytesToHex(new Uint8Array(signature));
}

/**
 * Verifies the desktop server's HMAC proof in constant time before any secret proof or image leaves.
 */
export async function verifyServerProofConstantTime({
  bridgeSecret,
  sessionId,
  serverId,
  clientNonceHex,
  serverNonceHex,
  serverProofHex,
}) {
  if (typeof serverProofHex !== "string" || !PROOF_HEX_REGEX.test(serverProofHex)) {
    throw new BridgeError("SERVER_AUTH_FAILED", "Malformed server authentication proof");
  }
  if (!NONCE_HEX_REGEX.test(clientNonceHex) || !NONCE_HEX_REGEX.test(serverNonceHex)) {
    throw new BridgeError("SERVER_AUTH_FAILED", "Malformed challenge nonce");
  }
  const subtle = getSubtleCrypto();
  const hmacKey = await subtle.importKey(
    "raw",
    utf8Encode(bridgeSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  const payloadBytes = utf8Encode(
    `server-proof|${sessionId}|${serverId}|${clientNonceHex}|${serverNonceHex}`,
  );
  const actualProofBytes = hexToBytes(serverProofHex);
  const expectedProofBytes = new Uint8Array(await subtle.sign("HMAC", hmacKey, payloadBytes));
  const verified = await subtle.verify("HMAC", hmacKey, actualProofBytes, payloadBytes);
  if (!verified || !constantTimeEqualBytes(expectedProofBytes, actualProofBytes)) {
    throw new BridgeError("SERVER_AUTH_FAILED", "Desktop bridge proof verification failed");
  }
}

/**
 * Derives three independent 256-bit AES-GCM keys via HKDF-SHA256 matching @bower/core.
 */
export async function deriveBridgeSessionKeys({
  bridgeSecret,
  sessionId,
  clientNonceHex,
  serverNonceHex,
}) {
  if (!NONCE_HEX_REGEX.test(clientNonceHex) || !NONCE_HEX_REGEX.test(serverNonceHex)) {
    throw new BridgeError("BRIDGE_AUTH_FAILED", "Invalid challenge nonce format for HKDF");
  }
  const subtle = getSubtleCrypto();
  const ikm = await subtle.importKey("raw", utf8Encode(bridgeSecret), "HKDF", false, ["deriveKey"]);
  const salt = utf8Encode(`${clientNonceHex}:${serverNonceHex}:${sessionId}`);

  const [kClientEnc, kServerEnc, kSseEnc] = await Promise.all([
    subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt, info: utf8Encode(BRIDGE_HKDF_INFO_CLIENT_ENC) },
      ikm,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt"],
    ),
    subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt, info: utf8Encode(BRIDGE_HKDF_INFO_SERVER_ENC) },
      ikm,
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"],
    ),
    subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt, info: utf8Encode(BRIDGE_HKDF_INFO_SSE_ENC) },
      ikm,
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"],
    ),
  ]);

  return { kClientEnc, kServerEnc, kSseEnc };
}

/**
 * Encrypts a binary clip frame as `[12B deterministic IV][ciphertext][16B GCM authTag]`.
 */
export async function encryptClientBinaryFrame({
  kClientEnc,
  sessionId,
  seq,
  method,
  path,
  plaintextBytes,
}) {
  const iv = buildDeterministicIv(BRIDGE_DIRECTIONS.CLIENT_TO_SERVER, seq);
  const aad = utf8Encode(
    buildBridgeAad({
      sessionId,
      direction: BRIDGE_DIRECTIONS.CLIENT_TO_SERVER,
      seq,
      method,
      path,
    }),
  );
  const subtle = getSubtleCrypto();
  const cipherAndTag = new Uint8Array(
    await subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad, tagLength: 128 },
      kClientEnc,
      plaintextBytes,
    ),
  );
  return concatBytes(iv, cipherAndTag);
}

/**
 * Strictly monotonic inbound sequence guard. Advances only after AEAD verification succeeds.
 */
export class BridgeReplayGuard {
  constructor() {
    this.lastAcceptedSeq = 0;
  }

  getLastAcceptedSeq() {
    return this.lastAcceptedSeq;
  }

  assertAcceptable(seq) {
    if (!Number.isSafeInteger(seq) || seq <= this.lastAcceptedSeq) {
      throw new BridgeError(
        "BRIDGE_AUTH_FAILED",
        `Replayed or out-of-order bridge sequence ${seq} (last accepted ${this.lastAcceptedSeq})`,
      );
    }
  }

  commit(seq) {
    this.assertAcceptable(seq);
    this.lastAcceptedSeq = seq;
  }
}

export function parseBridgeEnvelope(rawEnvelope) {
  assertPlainObject(rawEnvelope, "encrypted envelope");
  assertExactKeys(
    rawEnvelope,
    ["seq", "ivBase64", "ciphertextBase64", "tagBase64"],
    [],
    "encrypted envelope",
  );
  if (!Number.isSafeInteger(rawEnvelope.seq) || rawEnvelope.seq < 1) {
    throw new BridgeError("BRIDGE_AUTH_FAILED", "Invalid encrypted envelope sequence number");
  }
  const iv = base64ToBytes(rawEnvelope.ivBase64);
  if (iv.byteLength !== 12) {
    throw new BridgeError("BRIDGE_AUTH_FAILED", "Bridge IV must be 12 bytes");
  }
  const ciphertext =
    rawEnvelope.ciphertextBase64 === ""
      ? new Uint8Array(0)
      : base64ToBytes(rawEnvelope.ciphertextBase64);
  const tag = base64ToBytes(rawEnvelope.tagBase64);
  if (tag.byteLength !== 16) {
    throw new BridgeError("BRIDGE_AUTH_FAILED", "Bridge AES-GCM auth tag must be 16 bytes");
  }
  return { seq: rawEnvelope.seq, iv, ciphertext, tag };
}

/**
 * Verifies deterministic IV, monotonic replay guard, AAD binding, and GCM tag before returning JSON.
 */
export async function decryptServerEnvelope({
  key,
  sessionId,
  direction,
  rawEnvelope,
  method,
  path,
  replayGuard,
}) {
  const envelope = parseBridgeEnvelope(rawEnvelope);
  replayGuard.assertAcceptable(envelope.seq);

  const expectedIv = buildDeterministicIv(direction, envelope.seq);
  if (!constantTimeEqualBytes(envelope.iv, expectedIv)) {
    throw new BridgeError("BRIDGE_AUTH_FAILED", "Bridge deterministic IV mismatch");
  }

  const aad = utf8Encode(
    buildBridgeAad({
      sessionId,
      direction,
      seq: envelope.seq,
      method,
      path,
    }),
  );
  const combined = concatBytes(envelope.ciphertext, envelope.tag);
  const subtle = getSubtleCrypto();
  let plainBytes;
  try {
    const plainBuffer = await subtle.decrypt(
      { name: "AES-GCM", iv: expectedIv, additionalData: aad, tagLength: 128 },
      key,
      combined,
    );
    plainBytes = new Uint8Array(plainBuffer);
  } catch {
    throw new BridgeError(
      "BRIDGE_AUTH_FAILED",
      "Bridge response failed AEAD decryption or authentication",
    );
  }

  replayGuard.commit(envelope.seq);
  try {
    return JSON.parse(utf8Decode(plainBytes));
  } catch {
    throw new BridgeError("BRIDGE_AUTH_FAILED", "Decrypted bridge payload is not valid JSON");
  }
}

function validateVaultOpenPayload(payload, label) {
  assertPlainObject(payload, label);
  assertExactKeys(
    payload,
    ["ok", "vaultOpen", "vaultInstanceKey", "vaultLabel", "pairedAt"],
    [],
    label,
  );
  if (payload.ok !== true || typeof payload.vaultOpen !== "boolean") {
    throw new BridgeError("BRIDGE_AUTH_FAILED", `Invalid ${label} ok/vaultOpen flag`);
  }
  if (typeof payload.pairedAt !== "string" || payload.pairedAt.length === 0) {
    throw new BridgeError("BRIDGE_AUTH_FAILED", `Invalid ${label} pairedAt timestamp`);
  }
  if (payload.vaultOpen) {
    if (
      typeof payload.vaultInstanceKey !== "string" ||
      !SHA256_HEX_REGEX.test(payload.vaultInstanceKey)
    ) {
      throw new BridgeError("BRIDGE_AUTH_FAILED", `Invalid ${label} vaultInstanceKey`);
    }
    if (payload.vaultLabel !== null && typeof payload.vaultLabel !== "string") {
      throw new BridgeError("BRIDGE_AUTH_FAILED", `Invalid ${label} vaultLabel`);
    }
  } else if (payload.vaultInstanceKey !== null || payload.vaultLabel !== null) {
    throw new BridgeError(
      "BRIDGE_AUTH_FAILED",
      `${label} must return null vault metadata when vaultOpen is false`,
    );
  }
  return {
    ok: true,
    vaultOpen: payload.vaultOpen,
    vaultInstanceKey: payload.vaultInstanceKey,
    vaultLabel: payload.vaultLabel,
    pairedAt: payload.pairedAt,
  };
}

function validateClipSuccessPayload(payload, expected) {
  assertPlainObject(payload, "clip response");
  assertExactKeys(
    payload,
    [
      "ok",
      "targetVaultInstanceKey",
      "clientClipId",
      "contentSha256",
      "outcome",
      "idempotentHit",
      "alreadyExists",
      "inspirationId",
    ],
    [],
    "clip response",
  );
  if (payload.ok !== true) {
    throw new BridgeError("BRIDGE_AUTH_FAILED", "Clip response ok flag is not true");
  }
  if (payload.targetVaultInstanceKey !== expected.targetVaultInstanceKey) {
    throw new BridgeError(
      "BRIDGE_AUTH_FAILED",
      "Clip receipt targetVaultInstanceKey does not match claimed item",
    );
  }
  if (payload.clientClipId !== expected.clientClipId) {
    throw new BridgeError(
      "BRIDGE_AUTH_FAILED",
      "Clip receipt clientClipId does not match claimed item",
    );
  }
  if (payload.contentSha256 !== expected.contentSha256) {
    throw new BridgeError(
      "BRIDGE_AUTH_FAILED",
      "Clip receipt contentSha256 does not match claimed item",
    );
  }
  if (payload.outcome !== "created" && payload.outcome !== "deduped_existing") {
    throw new BridgeError("BRIDGE_AUTH_FAILED", "Invalid clip receipt outcome");
  }
  if (typeof payload.inspirationId !== "string" || !SAFE_ID_REGEX.test(payload.inspirationId)) {
    throw new BridgeError("BRIDGE_AUTH_FAILED", "Invalid clip receipt inspirationId");
  }
  return payload;
}

function validateSseEventPayload(payload) {
  assertPlainObject(payload, "SSE event");
  assertExactKeys(payload, ["type", "vaultOpen", "ts"], ["syncedCountDelta"], "SSE event");
  if (!ALLOWED_SSE_EVENT_TYPES.has(payload.type)) {
    throw new BridgeError("BRIDGE_AUTH_FAILED", `Unexpected SSE event type: ${payload.type}`);
  }
  if (typeof payload.vaultOpen !== "boolean") {
    throw new BridgeError("BRIDGE_AUTH_FAILED", "SSE event vaultOpen must be boolean");
  }
  if (
    payload.syncedCountDelta !== undefined &&
    (!Number.isInteger(payload.syncedCountDelta) || payload.syncedCountDelta < 0)
  ) {
    throw new BridgeError("BRIDGE_AUTH_FAILED", "SSE event syncedCountDelta must be non-negative");
  }
  if (typeof payload.ts !== "string" || payload.ts.length === 0) {
    throw new BridgeError("BRIDGE_AUTH_FAILED", "SSE event timestamp missing");
  }
  return payload;
}

function buildStrictClipMeta(meta, targetVaultInstanceKey) {
  if (!meta || typeof meta !== "object") {
    throw new BridgeError("VALIDATION_ERROR", "Clip metadata is required");
  }
  if (!SAFE_ID_REGEX.test(meta.clientClipId)) {
    throw new BridgeError("VALIDATION_ERROR", "Invalid clientClipId");
  }
  if (!SHA256_HEX_REGEX.test(meta.contentSha256)) {
    throw new BridgeError("VALIDATION_ERROR", "Invalid contentSha256");
  }
  if (!SHA256_HEX_REGEX.test(targetVaultInstanceKey)) {
    throw new BridgeError("VALIDATION_ERROR", "Missing or invalid targetVaultInstanceKey");
  }
  if (
    meta.targetVaultInstanceKey !== undefined &&
    meta.targetVaultInstanceKey !== targetVaultInstanceKey
  ) {
    throw new BridgeError(
      "VALIDATION_ERROR",
      "Clip metadata targetVaultInstanceKey conflicts with upload target",
    );
  }
  const strict = {
    clientClipId: meta.clientClipId,
    contentSha256: meta.contentSha256,
    targetVaultInstanceKey,
    captureSource: "extension",
    boardSlugs: [],
    tags: [],
    dimensions: [],
  };
  if (typeof meta.fileName === "string" && meta.fileName.length > 0) {
    strict.fileName = meta.fileName.slice(0, 255);
  }
  if (typeof meta.title === "string" && meta.title.trim().length > 0) {
    strict.title = meta.title.trim().slice(0, 200);
  }
  if (typeof meta.notes === "string" && meta.notes.length > 0) {
    strict.notes = meta.notes.slice(0, 10_000);
  }
  const cleanPageUrl = sanitizePublicHttpUrl(meta.sourcePageUrl, { rejectPrivate: false });
  if (cleanPageUrl) {
    strict.sourcePageUrl = cleanPageUrl;
  }
  const cleanImageUrl = sanitizePublicHttpUrl(meta.sourceImageUrl, { rejectPrivate: true });
  if (cleanImageUrl) {
    strict.sourceImageUrl = cleanImageUrl;
  }
  return strict;
}

function parsePlaintextError(rawJson, fallbackMessage) {
  if (rawJson && typeof rawJson === "object" && rawJson.error && typeof rawJson.error === "object") {
    return {
      code: typeof rawJson.error.code === "string" ? rawJson.error.code : "BRIDGE_REQUEST_FAILED",
      message:
        typeof rawJson.error.message === "string" ? rawJson.error.message : fallbackMessage,
    };
  }
  return { code: "BRIDGE_REQUEST_FAILED", message: fallbackMessage };
}

/**
 * WebCrypto mutual-auth & bidirectional AEAD client for the desktop loopback bridge.
 * Ephemeral session keys and monotonic `clientSeq` live solely in RAM and never persist to storage.
 */
export class BridgeClient {
  constructor(options = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.activeSession = null;
    this.activeVaultInfo = null;
    this.openingPromise = null;
  }

  resetSession() {
    this.activeSession = null;
    this.activeVaultInfo = null;
  }

  getActiveSessionInfo() {
    if (!this.activeSession) {
      return null;
    }
    return {
      sessionId: this.activeSession.sessionId,
      port: this.activeSession.port,
      serverId: this.activeSession.serverId,
      clientSeq: this.activeSession.clientSeq,
      authenticated: this.activeSession.authenticated,
    };
  }

  async safeLoopbackFetch(port, path, init = {}, options = {}) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new BridgeError("VALIDATION_ERROR", `Invalid bridge port: ${port}`);
    }
    const url = `http://127.0.0.1:${port}${path}`;
    const headers = new Headers(init.headers ?? {});
    if (options.includeClientHeader !== false) {
      headers.set("X-Bower-Client", BRIDGE_CLIENT_HEADER);
    }

    const controller = new AbortController();
    const externalSignal = init.signal;
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        throw new BridgeError("ABORTED", "Bridge request aborted");
      }
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }

    let timeoutId = null;
    if (options.disableTimeout !== true) {
      timeoutId = globalThis.setTimeout(() => controller.abort(), this.timeoutMs);
    }
    let cleanedUp = false;
    const cleanup = () => {
      if (cleanedUp) {
        return;
      }
      cleanedUp = true;
      if (timeoutId !== null) {
        globalThis.clearTimeout(timeoutId);
      }
      externalSignal?.removeEventListener("abort", onExternalAbort);
    };
    let keepAliveAfterReturn = false;

    try {
      const response = await this.fetchImpl(url, {
        ...init,
        headers,
        redirect: "error",
        cache: "no-store",
        signal: controller.signal,
      });

      if (response.redirected || (response.status >= 300 && response.status < 400)) {
        throw new BridgeError(
          "SERVER_AUTH_FAILED",
          `Bridge returned forbidden redirect (${response.status})`,
          { status: response.status },
        );
      }

      if (options.disableTimeout === true && response.body) {
        keepAliveAfterReturn = true;
        const reader = response.body.getReader();
        const stream = new ReadableStream({
          async pull(streamController) {
            try {
              const { done, value } = await reader.read();
              if (done) {
                cleanup();
                streamController.close();
                return;
              }
              streamController.enqueue(value);
            } catch (err) {
              cleanup();
              streamController.error(err);
            }
          },
          async cancel(reason) {
            cleanup();
            try {
              await reader.cancel(reason);
            } catch {
              // Ignore stream cancellation errors.
            }
          },
        });
        return new Response(stream, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
      }

      const bodyBuffer = response.body ? await response.arrayBuffer() : null;
      if (externalSignal?.aborted) {
        throw new BridgeError("ABORTED", "Bridge request aborted");
      }
      return new Response(bodyBuffer, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    } catch (err) {
      if (err instanceof BridgeError) {
        throw err;
      }
      if (externalSignal?.aborted) {
        throw new BridgeError("ABORTED", "Bridge request aborted");
      }
      const msg = err instanceof Error ? err.message : String(err);
      const causeMsg = err?.cause instanceof Error ? err.cause.message : String(err?.cause ?? "");
      const combinedMsg = `${msg} ${causeMsg}`.trim();
      if (/redirect/i.test(combinedMsg) || err?.cause?.code === "UND_ERR_REDIRECT") {
        throw new BridgeError("SERVER_AUTH_FAILED", `Bridge HTTP redirect blocked: ${combinedMsg}`);
      }
      throw new BridgeError("BRIDGE_UNREACHABLE", `Unable to reach Bower bridge: ${msg}`);
    } finally {
      if (!keepAliveAfterReturn) {
        cleanup();
      }
    }
  }

  async checkHealth(port) {
    const response = await this.safeLoopbackFetch(
      port,
      "/v1/health",
      { method: "GET" },
      { includeClientHeader: false },
    );
    if (!response.ok) {
      throw new BridgeError("BRIDGE_UNREACHABLE", `Health endpoint returned ${response.status}`, {
        status: response.status,
      });
    }
    const json = await response.json().catch(() => null);
    if (!json || json.ok !== true || json.app !== "bower" || json.protocolVersion !== 1) {
      throw new BridgeError("SERVER_AUTH_FAILED", "Unexpected /v1/health response payload");
    }
    return json;
  }

  async runChallenge({ port, serverId, bridgeSecret }) {
    if (!SAFE_ID_REGEX.test(serverId)) {
      throw new BridgeError("BRIDGE_AUTH_FAILED", "Invalid serverId");
    }
    const clientNonceHex = generateClientNonceHex();
    const response = await this.safeLoopbackFetch(port, "/v1/auth/challenge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverId, clientNonceHex }),
    });

    if (!response.ok) {
      const errJson = await response.json().catch(() => null);
      const parsedErr = parsePlaintextError(
        errJson,
        `Bridge challenge rejected (${response.status})`,
      );
      throw new BridgeError("SERVER_AUTH_FAILED", parsedErr.message, {
        status: response.status,
        details: { upstreamCode: parsedErr.code },
      });
    }

    const body = await response.json().catch(() => null);
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      body.serverId !== serverId ||
      typeof body.sessionId !== "string" ||
      !SAFE_ID_REGEX.test(body.sessionId) ||
      typeof body.serverNonceHex !== "string" ||
      !NONCE_HEX_REGEX.test(body.serverNonceHex) ||
      typeof body.serverProofHex !== "string" ||
      !PROOF_HEX_REGEX.test(body.serverProofHex)
    ) {
      throw new BridgeError("SERVER_AUTH_FAILED", "Invalid challenge response from bridge");
    }

    await verifyServerProofConstantTime({
      bridgeSecret,
      sessionId: body.sessionId,
      serverId,
      clientNonceHex,
      serverNonceHex: body.serverNonceHex,
      serverProofHex: body.serverProofHex,
    });

    const keys = await deriveBridgeSessionKeys({
      bridgeSecret,
      sessionId: body.sessionId,
      clientNonceHex,
      serverNonceHex: body.serverNonceHex,
    });

    const clientProofHex = await computeBridgeProofHex({
      bridgeSecret,
      role: "client-proof",
      sessionId: body.sessionId,
      serverId,
      clientNonceHex,
      serverNonceHex: body.serverNonceHex,
    });

    return {
      port,
      serverId,
      bridgeSecret,
      sessionId: body.sessionId,
      keys,
      clientProofHex,
      clientSeq: 0,
      serverReplayGuard: new BridgeReplayGuard(),
      sseReplayGuard: new BridgeReplayGuard(),
      authenticated: false,
    };
  }

  async completeHandshake(pairingConfig, endpointPath) {
    this.resetSession();
    const session = await this.runChallenge(pairingConfig);
    const response = await this.safeLoopbackFetch(pairingConfig.port, endpointPath, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: session.sessionId,
        clientProofHex: session.clientProofHex,
      }),
    });

    if (!response.ok) {
      const errJson = await response.json().catch(() => null);
      const parsedErr = parsePlaintextError(
        errJson,
        `Bridge handshake rejected (${response.status})`,
      );
      throw new BridgeError("BRIDGE_AUTH_FAILED", parsedErr.message, {
        status: response.status,
      });
    }

    const rawEnvelope = await response.json().catch(() => null);
    const decrypted = await decryptServerEnvelope({
      key: session.keys.kServerEnc,
      sessionId: session.sessionId,
      direction: BRIDGE_DIRECTIONS.SERVER_TO_CLIENT,
      rawEnvelope,
      method: "POST",
      path: endpointPath,
      replayGuard: session.serverReplayGuard,
    });
    const vaultInfo = validateVaultOpenPayload(decrypted, endpointPath);

    session.authenticated = true;
    session.clientProofHex = "";
    this.activeSession = session;
    this.activeVaultInfo = vaultInfo;

    return {
      ...vaultInfo,
      sessionId: session.sessionId,
    };
  }

  async pairWithCode(rawPairingCode) {
    const parsed = parseBridgePairingCode(rawPairingCode);
    const vaultInfo = await this.completeHandshake(parsed, "/v1/pair/verify");
    return {
      pairing: {
        port: parsed.port,
        serverId: parsed.serverId,
        bridgeSecret: parsed.bridgeSecret,
        pairedAt: vaultInfo.pairedAt,
      },
      vault: {
        vaultOpen: vaultInfo.vaultOpen,
        vaultInstanceKey: vaultInfo.vaultInstanceKey,
        vaultLabel: vaultInfo.vaultLabel,
      },
      sessionId: vaultInfo.sessionId,
    };
  }

  async openSession(pairingConfig) {
    return this.completeHandshake(pairingConfig, "/v1/session/open");
  }

  async ensureAuthenticatedSession(pairingConfig) {
    if (
      this.activeSession &&
      this.activeSession.authenticated &&
      this.activeSession.port === pairingConfig.port &&
      this.activeSession.serverId === pairingConfig.serverId &&
      this.activeSession.bridgeSecret === pairingConfig.bridgeSecret
    ) {
      return this.activeSession;
    }

    if (!this.openingPromise) {
      this.openingPromise = this.openSession(pairingConfig).finally(() => {
        this.openingPromise = null;
      });
    }
    await this.openingPromise;
    if (!this.activeSession || !this.activeSession.authenticated) {
      throw new BridgeError("BRIDGE_AUTH_FAILED", "Unable to establish authenticated bridge session");
    }
    return this.activeSession;
  }

  async ensureSessionInfo(pairingConfig) {
    await this.ensureAuthenticatedSession(pairingConfig);
    if (this.activeVaultInfo) {
      return { ...this.activeVaultInfo, sessionId: this.activeSession?.sessionId };
    }
    return this.openSession(pairingConfig);
  }

  async uploadClip(pairingConfig, { targetVaultInstanceKey, meta, rawBytes }) {
    if (!SHA256_HEX_REGEX.test(targetVaultInstanceKey)) {
      throw new BridgeError("VALIDATION_ERROR", "Missing or invalid targetVaultInstanceKey");
    }
    const strictMeta = buildStrictClipMeta(meta, targetVaultInstanceKey);
    const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);

    const session = await this.ensureAuthenticatedSession(pairingConfig);
    const seq = session.clientSeq + 1;
    session.clientSeq = seq;

    const frame = encodeBridgeBinaryFrame(strictMeta, bytes);
    const encryptedBody = await encryptClientBinaryFrame({
      kClientEnc: session.keys.kClientEnc,
      sessionId: session.sessionId,
      seq,
      method: "POST",
      path: "/v1/clips",
      plaintextBytes: frame,
    });

    const response = await this.safeLoopbackFetch(pairingConfig.port, "/v1/clips", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Bower-Session-Id": session.sessionId,
        "X-Bower-Seq": String(seq),
        "X-Idempotency-Key": strictMeta.clientClipId,
        "X-Bower-Target-Vault": targetVaultInstanceKey,
      },
      body: encryptedBody,
    });

    if (response.status === 401 || response.status === 403) {
      const errJson = await response.json().catch(() => null);
      const parsed = parsePlaintextError(errJson, `Bridge auth failed (${response.status})`);
      this.resetSession();
      throw new BridgeError("BRIDGE_AUTH_FAILED", parsed.message, { status: response.status });
    }

    if (response.status === 413 || response.status === 429) {
      const errJson = await response.json().catch(() => null);
      const parsed = parsePlaintextError(errJson, `Bridge transport rejected (${response.status})`);
      throw new BridgeError(
        response.status === 413 ? "FILE_TOO_LARGE" : "RATE_LIMITED",
        parsed.message,
        { status: response.status },
      );
    }

    if (response.status === 409 || response.status === 503 || response.status === 400) {
      const rawEnvelope = await response.json().catch(() => null);
      let decrypted;
      try {
        decrypted = await decryptServerEnvelope({
          key: session.keys.kServerEnc,
          sessionId: session.sessionId,
          direction: BRIDGE_DIRECTIONS.SERVER_TO_CLIENT,
          rawEnvelope,
          method: "POST",
          path: "/v1/clips",
          replayGuard: session.serverReplayGuard,
        });
      } catch (err) {
        this.resetSession();
        throw err;
      }

      if (
        !decrypted ||
        decrypted.ok !== false ||
        !decrypted.error ||
        typeof decrypted.error !== "object"
      ) {
        this.resetSession();
        throw new BridgeError("BRIDGE_AUTH_FAILED", "Malformed encrypted clip error envelope");
      }

      const errCode =
        typeof decrypted.error.code === "string" ? decrypted.error.code : "BRIDGE_REQUEST_FAILED";
      const errMessage =
        typeof decrypted.error.message === "string"
          ? decrypted.error.message
          : `Clip request failed (${response.status})`;

      if (errCode === "VAULT_TARGET_MISMATCH") {
        const activeKey = decrypted.error.activeVaultInstanceKey ?? null;
        const activeLabel = decrypted.error.activeVaultLabel ?? null;
        if (
          activeKey !== null &&
          (typeof activeKey !== "string" || !SHA256_HEX_REGEX.test(activeKey))
        ) {
          this.resetSession();
          throw new BridgeError("BRIDGE_AUTH_FAILED", "Invalid activeVaultInstanceKey in 409");
        }
        if (activeLabel !== null && typeof activeLabel !== "string") {
          this.resetSession();
          throw new BridgeError("BRIDGE_AUTH_FAILED", "Invalid activeVaultLabel in 409");
        }
        throw new BridgeError("VAULT_TARGET_MISMATCH", errMessage, {
          status: response.status,
          details: {
            activeVaultInstanceKey: activeKey,
            activeVaultLabel: activeLabel,
          },
        });
      }

      throw new BridgeError(errCode, errMessage, { status: response.status });
    }

    if (!response.ok) {
      throw new BridgeError(
        "BRIDGE_REQUEST_FAILED",
        `Unexpected bridge clip status: ${response.status}`,
        { status: response.status },
      );
    }

    const rawEnvelope = await response.json().catch(() => null);
    let decrypted;
    try {
      decrypted = await decryptServerEnvelope({
        key: session.keys.kServerEnc,
        sessionId: session.sessionId,
        direction: BRIDGE_DIRECTIONS.SERVER_TO_CLIENT,
        rawEnvelope,
        method: "POST",
        path: "/v1/clips",
        replayGuard: session.serverReplayGuard,
      });
    } catch (err) {
      this.resetSession();
      throw err;
    }

    return validateClipSuccessPayload(decrypted, {
      targetVaultInstanceKey,
      clientClipId: strictMeta.clientClipId,
      contentSha256: strictMeta.contentSha256,
    });
  }

  /**
   * Connects to `GET /v1/events` via `fetch` + `ReadableStream`, decrypting AEAD SSE frames.
   * Never sends secrets in URL query parameters.
   */
  async subscribeEvents(pairingConfig, { signal, onEvent, onError } = {}) {
    const session = await this.ensureAuthenticatedSession(pairingConfig);
    const response = await this.safeLoopbackFetch(
      pairingConfig.port,
      "/v1/events",
      {
        method: "GET",
        headers: {
          "X-Bower-Session-Id": session.sessionId,
          Accept: "text/event-stream",
        },
        signal,
      },
      { disableTimeout: true },
    );

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        this.resetSession();
      }
      const errJson = await response.json().catch(() => null);
      const parsed = parsePlaintextError(
        errJson,
        `Bridge event stream rejected (${response.status})`,
      );
      throw new BridgeError(
        response.status === 401 || response.status === 403
          ? "BRIDGE_AUTH_FAILED"
          : parsed.code,
        parsed.message,
        { status: response.status },
      );
    }

    if (!response.body) {
      throw new BridgeError("BRIDGE_UNREACHABLE", "Event stream missing ReadableStream body");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    const processEventBlock = async (block) => {
      const dataLines = [];
      for (const line of block.split("\n")) {
        if (!line || line.startsWith(":")) {
          continue;
        }
        if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      if (dataLines.length === 0) {
        return;
      }
      const rawJson = JSON.parse(dataLines.join("\n"));
      const decrypted = await decryptServerEnvelope({
        key: session.keys.kSseEnc,
        sessionId: session.sessionId,
        direction: BRIDGE_DIRECTIONS.SSE,
        rawEnvelope: rawJson,
        method: "GET",
        path: "/v1/events",
        replayGuard: session.sseReplayGuard,
      });
      const event = validateSseEventPayload(decrypted);
      onEvent?.(event);
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        buffer += decoder.decode(value, { stream: true }).replaceAll("\r\n", "\n");
        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          await processEventBlock(block);
          boundary = buffer.indexOf("\n\n");
        }
      }
      buffer += decoder.decode().replaceAll("\r\n", "\n");
      if (buffer.trim()) {
        await processEventBlock(buffer);
      }
    } catch (err) {
      if (signal?.aborted) {
        return;
      }
      if (err instanceof BridgeError && err.code === "BRIDGE_AUTH_FAILED") {
        this.resetSession();
      }
      onError?.(err);
      throw err;
    } finally {
      try {
        await reader.cancel();
      } catch {
        // ignore stream cancel errors on shutdown
      }
    }
  }
}
