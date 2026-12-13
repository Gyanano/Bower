import crypto from "node:crypto";
import {
  BowerError,
  BRIDGE_DIRECTIONS,
  BRIDGE_FRAME_HEADER_BYTES,
  BRIDGE_HKDF_INFO_CLIENT_ENC,
  BRIDGE_HKDF_INFO_SERVER_ENC,
  BRIDGE_HKDF_INFO_SSE_ENC,
  BRIDGE_MAX_CLIP_BYTES,
  BRIDGE_MAX_FRAME_BYTES,
  BRIDGE_MAX_META_BYTES,
  type BridgeClipMeta,
  BridgeClipMetaSchema,
  type BridgeDirectionCode,
  buildBridgeAad,
} from "@bower/shared";

export interface BridgeChallengeResult {
  sessionId: string;
  serverId: string;
  clientNonceHex: string;
  serverNonceHex: string;
  serverProofHex: string;
}

export interface BridgeSessionKeys {
  kClientEnc: Uint8Array;
  kServerEnc: Uint8Array;
  kSseEnc: Uint8Array;
}

export interface BridgeEncryptedBlob {
  seq: number;
  iv: Uint8Array;
  ciphertext: Uint8Array;
  tag: Uint8Array;
  ivBase64: string;
  ciphertextBase64: string;
  tagBase64: string;
}

const NONCE_HEX_REGEX = /^[0-9a-f]{32,64}$/;
const PROOF_HEX_REGEX = /^[0-9a-f]{64}$/;

function assertValidNonceHex(nonceHex: string, label: string): string {
  if (!NONCE_HEX_REGEX.test(nonceHex)) {
    throw new BowerError("BRIDGE_AUTH_FAILED", `Invalid ${label} format`);
  }
  return nonceHex;
}

function hmacSha256Hex(secret: string, message: string): string {
  return crypto
    .createHmac("sha256", Buffer.from(secret, "utf8"))
    .update(message, "utf8")
    .digest("hex");
}

export function computeBridgeServerProof(params: {
  bridgeSecret: string;
  sessionId: string;
  serverId: string;
  clientNonceHex: string;
  serverNonceHex: string;
}): string {
  assertValidNonceHex(params.clientNonceHex, "clientNonceHex");
  assertValidNonceHex(params.serverNonceHex, "serverNonceHex");
  const payload = `server-proof|${params.sessionId}|${params.serverId}|${params.clientNonceHex}|${params.serverNonceHex}`;
  return hmacSha256Hex(params.bridgeSecret, payload);
}

export function computeBridgeClientProof(params: {
  bridgeSecret: string;
  sessionId: string;
  serverId: string;
  clientNonceHex: string;
  serverNonceHex: string;
}): string {
  assertValidNonceHex(params.clientNonceHex, "clientNonceHex");
  assertValidNonceHex(params.serverNonceHex, "serverNonceHex");
  const payload = `client-proof|${params.sessionId}|${params.serverId}|${params.clientNonceHex}|${params.serverNonceHex}`;
  return hmacSha256Hex(params.bridgeSecret, payload);
}

export function verifyBridgeProof(expectedHex: string, actualHex: string, label = "proof"): void {
  if (!PROOF_HEX_REGEX.test(expectedHex) || !PROOF_HEX_REGEX.test(actualHex)) {
    throw new BowerError("BRIDGE_AUTH_FAILED", `Malformed ${label} digest`);
  }
  const expectedBuf = Buffer.from(expectedHex, "hex");
  const actualBuf = Buffer.from(actualHex, "hex");
  if (
    expectedBuf.byteLength !== actualBuf.byteLength ||
    !crypto.timingSafeEqual(expectedBuf, actualBuf)
  ) {
    throw new BowerError("BRIDGE_AUTH_FAILED", `Bridge ${label} verification failed`);
  }
}

export function createBridgeChallenge(params: {
  serverId: string;
  bridgeSecret: string;
  clientNonceHex: string;
}): BridgeChallengeResult {
  const clientNonceHex = assertValidNonceHex(params.clientNonceHex, "clientNonceHex");
  const sessionId = `bsess_${crypto.randomBytes(16).toString("hex")}`;
  const serverNonceHex = crypto.randomBytes(32).toString("hex");
  const serverProofHex = computeBridgeServerProof({
    bridgeSecret: params.bridgeSecret,
    sessionId,
    serverId: params.serverId,
    clientNonceHex,
    serverNonceHex,
  });

  return {
    sessionId,
    serverId: params.serverId,
    clientNonceHex,
    serverNonceHex,
    serverProofHex,
  };
}

/**
 * Derives three independent 256-bit AES-GCM keys via HKDF-SHA256 for client->server,
 * server->client, and SSE streams.
 */
export function deriveBridgeSessionKeys(params: {
  bridgeSecret: string;
  sessionId: string;
  clientNonceHex: string;
  serverNonceHex: string;
}): BridgeSessionKeys {
  const clientNonceHex = assertValidNonceHex(params.clientNonceHex, "clientNonceHex");
  const serverNonceHex = assertValidNonceHex(params.serverNonceHex, "serverNonceHex");
  const ikm = Buffer.from(params.bridgeSecret, "utf8");
  const salt = Buffer.from(`${clientNonceHex}:${serverNonceHex}:${params.sessionId}`, "utf8");

  const kClientEnc = new Uint8Array(
    crypto.hkdfSync("sha256", ikm, salt, Buffer.from(BRIDGE_HKDF_INFO_CLIENT_ENC, "utf8"), 32),
  );
  const kServerEnc = new Uint8Array(
    crypto.hkdfSync("sha256", ikm, salt, Buffer.from(BRIDGE_HKDF_INFO_SERVER_ENC, "utf8"), 32),
  );
  const kSseEnc = new Uint8Array(
    crypto.hkdfSync("sha256", ikm, salt, Buffer.from(BRIDGE_HKDF_INFO_SSE_ENC, "utf8"), 32),
  );

  return { kClientEnc, kServerEnc, kSseEnc };
}

/**
 * RFC 5116 §2.1 deterministic 96-bit IV: `[uint32_be directionCode][uint64_be seq]`.
 */
export function buildDeterministicIv(direction: BridgeDirectionCode, seq: number): Uint8Array {
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw new BowerError("BRIDGE_AUTH_FAILED", `Invalid bridge sequence number: ${seq}`);
  }
  const iv = Buffer.alloc(12);
  iv.writeUInt32BE(direction, 0);
  iv.writeBigUInt64BE(BigInt(seq), 4);
  return new Uint8Array(iv);
}

export function encryptBridgePayload(params: {
  key: Uint8Array;
  direction: BridgeDirectionCode;
  seq: number;
  aad: string;
  plaintext: Uint8Array | string;
}): BridgeEncryptedBlob {
  if (params.key.byteLength !== 32) {
    throw new BowerError("BRIDGE_AUTH_FAILED", "Bridge AES-256-GCM key must be 32 bytes");
  }
  if (!Number.isSafeInteger(params.seq) || params.seq < 1) {
    throw new BowerError("BRIDGE_AUTH_FAILED", `Bridge sequence must be >= 1, got ${params.seq}`);
  }

  const iv = buildDeterministicIv(params.direction, params.seq);
  const cipher = crypto.createCipheriv("aes-256-gcm", params.key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(params.aad, "utf8"));

  const input =
    typeof params.plaintext === "string"
      ? Buffer.from(params.plaintext, "utf8")
      : Buffer.from(params.plaintext);
  const encrypted = Buffer.concat([cipher.update(input), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    seq: params.seq,
    iv,
    ciphertext: new Uint8Array(encrypted),
    tag: new Uint8Array(tag),
    ivBase64: Buffer.from(iv).toString("base64"),
    ciphertextBase64: encrypted.toString("base64"),
    tagBase64: tag.toString("base64"),
  };
}

export function decryptBridgePayload(params: {
  key: Uint8Array;
  direction: BridgeDirectionCode;
  seq: number;
  iv: Uint8Array;
  ciphertext: Uint8Array;
  tag: Uint8Array;
  aad: string;
}): Uint8Array {
  if (params.key.byteLength !== 32) {
    throw new BowerError("BRIDGE_AUTH_FAILED", "Bridge AES-256-GCM key must be 32 bytes");
  }
  if (!Number.isSafeInteger(params.seq) || params.seq < 1) {
    throw new BowerError("BRIDGE_AUTH_FAILED", `Bridge sequence must be >= 1, got ${params.seq}`);
  }
  const expectedIv = buildDeterministicIv(params.direction, params.seq);
  if (
    params.iv.byteLength !== expectedIv.byteLength ||
    !crypto.timingSafeEqual(Buffer.from(params.iv), Buffer.from(expectedIv))
  ) {
    throw new BowerError("BRIDGE_AUTH_FAILED", "Bridge deterministic IV mismatch");
  }
  if (params.tag.byteLength !== 16) {
    throw new BowerError("BRIDGE_AUTH_FAILED", "Bridge AES-GCM auth tag must be 16 bytes");
  }

  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", params.key, expectedIv, {
      authTagLength: 16,
    });
    decipher.setAAD(Buffer.from(params.aad, "utf8"));
    decipher.setAuthTag(params.tag);
    const decrypted = Buffer.concat([decipher.update(params.ciphertext), decipher.final()]);
    return new Uint8Array(decrypted);
  } catch (err) {
    throw new BowerError(
      "BRIDGE_AUTH_FAILED",
      `Bridge payload authentication/decryption failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * Encodes `[uint32_be metaLen][metaJson][rawBytes]` binary clip frame within the 26 MiB limit.
 */
export function encodeBridgeBinaryFrame(meta: unknown, rawBytes: Uint8Array): Uint8Array {
  if (rawBytes.byteLength > BRIDGE_MAX_CLIP_BYTES) {
    throw new BowerError(
      "FILE_TOO_LARGE",
      `Bridge frame raw payload exceeds ${BRIDGE_MAX_CLIP_BYTES} bytes`,
      { sizeBytes: rawBytes.byteLength, maxBytes: BRIDGE_MAX_CLIP_BYTES },
    );
  }

  const metaBuf = Buffer.from(JSON.stringify(meta), "utf8");
  if (metaBuf.byteLength === 0 || metaBuf.byteLength > BRIDGE_MAX_META_BYTES) {
    throw new BowerError(
      "VALIDATION_ERROR",
      `Bridge frame metadata size out of range: ${metaBuf.byteLength} bytes`,
      { metaBytes: metaBuf.byteLength, maxMetaBytes: BRIDGE_MAX_META_BYTES },
    );
  }

  const totalLength = BRIDGE_FRAME_HEADER_BYTES + metaBuf.byteLength + rawBytes.byteLength;
  if (totalLength > BRIDGE_MAX_FRAME_BYTES) {
    throw new BowerError(
      "FILE_TOO_LARGE",
      `Total bridge binary frame exceeds ${BRIDGE_MAX_FRAME_BYTES} bytes`,
      { totalBytes: totalLength, maxFrameBytes: BRIDGE_MAX_FRAME_BYTES },
    );
  }

  const frame = Buffer.allocUnsafe(totalLength);
  frame.writeUInt32BE(metaBuf.byteLength, 0);
  metaBuf.copy(frame, BRIDGE_FRAME_HEADER_BYTES);
  Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength).copy(
    frame,
    BRIDGE_FRAME_HEADER_BYTES + metaBuf.byteLength,
  );
  return new Uint8Array(frame);
}

/**
 * Decodes a `[uint32_be metaLen][metaJson][rawBytes]` binary frame.
 */
export function decodeBridgeBinaryFrame(frameBytes: Uint8Array): {
  meta: unknown;
  rawBytes: Uint8Array;
} {
  if (
    frameBytes.byteLength < BRIDGE_FRAME_HEADER_BYTES + 2 ||
    frameBytes.byteLength > BRIDGE_MAX_FRAME_BYTES
  ) {
    throw new BowerError(
      "VALIDATION_ERROR",
      `Bridge binary frame length out of bounds: ${frameBytes.byteLength}`,
      { frameBytes: frameBytes.byteLength },
    );
  }

  const buf = Buffer.from(frameBytes.buffer, frameBytes.byteOffset, frameBytes.byteLength);
  const metaLen = buf.readUInt32BE(0);
  if (
    metaLen === 0 ||
    metaLen > BRIDGE_MAX_META_BYTES ||
    BRIDGE_FRAME_HEADER_BYTES + metaLen > buf.byteLength
  ) {
    throw new BowerError(
      "VALIDATION_ERROR",
      `Invalid bridge binary frame header length: ${metaLen}`,
      {
        metaLen,
      },
    );
  }

  const metaSlice = buf.subarray(BRIDGE_FRAME_HEADER_BYTES, BRIDGE_FRAME_HEADER_BYTES + metaLen);
  const rawSlice = buf.subarray(BRIDGE_FRAME_HEADER_BYTES + metaLen);
  if (rawSlice.byteLength > BRIDGE_MAX_CLIP_BYTES) {
    throw new BowerError(
      "FILE_TOO_LARGE",
      `Bridge frame raw payload exceeds ${BRIDGE_MAX_CLIP_BYTES} bytes`,
      { sizeBytes: rawSlice.byteLength, maxBytes: BRIDGE_MAX_CLIP_BYTES },
    );
  }

  let meta: unknown;
  try {
    meta = JSON.parse(metaSlice.toString("utf8"));
  } catch (err) {
    throw new BowerError("VALIDATION_ERROR", "Bridge binary frame metadata is not valid JSON", {
      cause: err instanceof Error ? err.message : String(err),
    });
  }

  return {
    meta,
    rawBytes: new Uint8Array(rawSlice),
  };
}

export function decodeBridgeClipFrame(frameBytes: Uint8Array): {
  meta: BridgeClipMeta;
  rawBytes: Uint8Array;
} {
  const decoded = decodeBridgeBinaryFrame(frameBytes);
  const parsed = BridgeClipMetaSchema.safeParse(decoded.meta);
  if (!parsed.success) {
    throw new BowerError("VALIDATION_ERROR", "Bridge clip metadata failed validation", {
      issues: parsed.error.issues,
    });
  }
  return {
    meta: parsed.data,
    rawBytes: decoded.rawBytes,
  };
}

/**
 * Strict monotonic replay guard. Must only advance via `commit(seq)` AFTER AEAD verification
 * succeeds so tampered frames cannot poison the sequence counter.
 */
export class BridgeReplayGuard {
  private lastAcceptedSeq = 0;

  getLastAcceptedSeq(): number {
    return this.lastAcceptedSeq;
  }

  assertAcceptable(seq: number): void {
    if (!Number.isSafeInteger(seq) || seq <= this.lastAcceptedSeq) {
      throw new BowerError(
        "BRIDGE_AUTH_FAILED",
        `Replayed or out-of-order bridge sequence ${seq} (last accepted ${this.lastAcceptedSeq})`,
        { seq, lastAcceptedSeq: this.lastAcceptedSeq },
      );
    }
  }

  commit(seq: number): void {
    this.assertAcceptable(seq);
    this.lastAcceptedSeq = seq;
  }
}

export class BridgeSessionCrypto {
  readonly sessionId: string;
  readonly keys: BridgeSessionKeys;
  private readonly inboundGuards = new Map<BridgeDirectionCode, BridgeReplayGuard>([
    [BRIDGE_DIRECTIONS.CLIENT_TO_SERVER, new BridgeReplayGuard()],
    [BRIDGE_DIRECTIONS.SERVER_TO_CLIENT, new BridgeReplayGuard()],
    [BRIDGE_DIRECTIONS.SSE, new BridgeReplayGuard()],
  ]);
  private readonly outboundSeqs = new Map<BridgeDirectionCode, number>([
    [BRIDGE_DIRECTIONS.CLIENT_TO_SERVER, 0],
    [BRIDGE_DIRECTIONS.SERVER_TO_CLIENT, 0],
    [BRIDGE_DIRECTIONS.SSE, 0],
  ]);

  constructor(sessionId: string, keys: BridgeSessionKeys) {
    this.sessionId = sessionId;
    this.keys = keys;
  }

  private keyForDirection(direction: BridgeDirectionCode): Uint8Array {
    switch (direction) {
      case BRIDGE_DIRECTIONS.CLIENT_TO_SERVER:
        return this.keys.kClientEnc;
      case BRIDGE_DIRECTIONS.SERVER_TO_CLIENT:
        return this.keys.kServerEnc;
      case BRIDGE_DIRECTIONS.SSE:
        return this.keys.kSseEnc;
    }
  }

  encrypt(params: {
    direction: BridgeDirectionCode;
    method: string;
    path: string;
    plaintext: Uint8Array | string;
  }): BridgeEncryptedBlob {
    const seq = (this.outboundSeqs.get(params.direction) ?? 0) + 1;
    this.outboundSeqs.set(params.direction, seq);
    const aad = buildBridgeAad({
      sessionId: this.sessionId,
      direction: params.direction,
      seq,
      method: params.method,
      path: params.path,
    });
    return encryptBridgePayload({
      key: this.keyForDirection(params.direction),
      direction: params.direction,
      seq,
      aad,
      plaintext: params.plaintext,
    });
  }

  decrypt(params: {
    direction: BridgeDirectionCode;
    seq: number;
    iv: Uint8Array;
    ciphertext: Uint8Array;
    tag: Uint8Array;
    method: string;
    path: string;
  }): Uint8Array {
    const guard = this.inboundGuards.get(params.direction);
    if (!guard) {
      throw new BowerError("BRIDGE_AUTH_FAILED", `Unknown bridge direction ${params.direction}`);
    }
    guard.assertAcceptable(params.seq);
    const aad = buildBridgeAad({
      sessionId: this.sessionId,
      direction: params.direction,
      seq: params.seq,
      method: params.method,
      path: params.path,
    });
    const plaintext = decryptBridgePayload({
      key: this.keyForDirection(params.direction),
      direction: params.direction,
      seq: params.seq,
      iv: params.iv,
      ciphertext: params.ciphertext,
      tag: params.tag,
      aad,
    });
    guard.commit(params.seq);
    return plaintext;
  }
}
