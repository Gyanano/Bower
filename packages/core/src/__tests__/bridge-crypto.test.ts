import crypto from "node:crypto";
import {
  BowerError,
  BRIDGE_DIRECTIONS,
  BRIDGE_MAX_CLIP_BYTES,
  BRIDGE_MAX_FRAME_BYTES,
  buildBridgeAad,
} from "@bower/shared";
import { describe, expect, it } from "vitest";
import {
  BridgeReplayGuard,
  BridgeSessionCrypto,
  buildDeterministicIv,
  computeBridgeClientProof,
  createBridgeChallenge,
  decodeBridgeBinaryFrame,
  decodeBridgeClipFrame,
  decryptBridgePayload,
  deriveBridgeSessionKeys,
  encodeBridgeBinaryFrame,
  encryptBridgePayload,
  verifyBridgeProof,
} from "../index.js";

describe("[B1] extension bridge mutual auth, HKDF key separation, AEAD, anti-replay, and binary frames", () => {
  const serverId = "srv_test_bridge";
  const bridgeSecret = "BowerTestBridgeSecret_0123456789";

  it("performs mutual HMAC challenge-response and rejects wrong secrets", () => {
    const clientNonceHex = crypto.randomBytes(32).toString("hex");
    const challenge = createBridgeChallenge({
      serverId,
      bridgeSecret,
      clientNonceHex,
    });

    const clientProof = computeBridgeClientProof({
      bridgeSecret,
      sessionId: challenge.sessionId,
      serverId,
      clientNonceHex,
      serverNonceHex: challenge.serverNonceHex,
    });

    expect(() => verifyBridgeProof(clientProof, clientProof, "client proof")).not.toThrow();

    const badProof = computeBridgeClientProof({
      bridgeSecret: "WrongSecretValue_000000000000000",
      sessionId: challenge.sessionId,
      serverId,
      clientNonceHex,
      serverNonceHex: challenge.serverNonceHex,
    });
    expect(() => verifyBridgeProof(clientProof, badProof, "client proof")).toThrow(BowerError);
    try {
      verifyBridgeProof(clientProof, badProof, "client proof");
    } catch (err) {
      expect(err).toMatchObject({ code: "BRIDGE_AUTH_FAILED" });
    }
  });

  it("derives three distinct 256-bit HKDF keys and deterministic RFC 5116 IVs", () => {
    const keys = deriveBridgeSessionKeys({
      bridgeSecret,
      sessionId: "bsess_01",
      clientNonceHex: "a".repeat(64),
      serverNonceHex: "b".repeat(64),
    });

    expect(keys.kClientEnc.byteLength).toBe(32);
    expect(keys.kServerEnc.byteLength).toBe(32);
    expect(keys.kSseEnc.byteLength).toBe(32);
    expect(Buffer.from(keys.kClientEnc).equals(Buffer.from(keys.kServerEnc))).toBe(false);
    expect(Buffer.from(keys.kClientEnc).equals(Buffer.from(keys.kSseEnc))).toBe(false);
    expect(Buffer.from(keys.kServerEnc).equals(Buffer.from(keys.kSseEnc))).toBe(false);

    const iv1 = buildDeterministicIv(BRIDGE_DIRECTIONS.CLIENT_TO_SERVER, 1);
    const iv2 = buildDeterministicIv(BRIDGE_DIRECTIONS.CLIENT_TO_SERVER, 2);
    const ivServer1 = buildDeterministicIv(BRIDGE_DIRECTIONS.SERVER_TO_CLIENT, 1);
    expect(iv1.byteLength).toBe(12);
    expect(Buffer.from(iv1).equals(Buffer.from(iv2))).toBe(false);
    expect(Buffer.from(iv1).equals(Buffer.from(ivServer1))).toBe(false);
  });

  it("rejects tampered ciphertext, auth tags, AAD mismatches, cross-direction keys, and replays without poisoning seq", () => {
    const keys = deriveBridgeSessionKeys({
      bridgeSecret,
      sessionId: "bsess_02",
      clientNonceHex: "1".repeat(64),
      serverNonceHex: "2".repeat(64),
    });
    const session = new BridgeSessionCrypto("bsess_02", keys);

    const packet1 = session.encrypt({
      direction: BRIDGE_DIRECTIONS.CLIENT_TO_SERVER,
      method: "POST",
      path: "/v1/clips",
      plaintext: Buffer.from("hello-clip-1", "utf8"),
    });

    // Tampered ciphertext rejected
    const badCipher = new Uint8Array(packet1.ciphertext);
    badCipher[0] = (badCipher[0] ?? 0) ^ 0xff;
    expect(() =>
      session.decrypt({
        direction: BRIDGE_DIRECTIONS.CLIENT_TO_SERVER,
        seq: packet1.seq,
        iv: packet1.iv,
        ciphertext: badCipher,
        tag: packet1.tag,
        method: "POST",
        path: "/v1/clips",
      }),
    ).toThrow(BowerError);

    // Tampered AAD (path/method mismatch) rejected
    expect(() =>
      session.decrypt({
        direction: BRIDGE_DIRECTIONS.CLIENT_TO_SERVER,
        seq: packet1.seq,
        iv: packet1.iv,
        ciphertext: packet1.ciphertext,
        tag: packet1.tag,
        method: "POST",
        path: "/v1/other",
      }),
    ).toThrow(BowerError);

    // Cross-direction key fails
    const aad = buildBridgeAad({
      sessionId: "bsess_02",
      direction: BRIDGE_DIRECTIONS.CLIENT_TO_SERVER,
      seq: packet1.seq,
      method: "POST",
      path: "/v1/clips",
    });
    expect(() =>
      decryptBridgePayload({
        key: keys.kServerEnc,
        direction: BRIDGE_DIRECTIONS.CLIENT_TO_SERVER,
        seq: packet1.seq,
        iv: packet1.iv,
        ciphertext: packet1.ciphertext,
        tag: packet1.tag,
        aad,
      }),
    ).toThrow(BowerError);

    // Tampered packet with future seq=999 must fail AND must NOT advance replay window!
    expect(() =>
      session.decrypt({
        direction: BRIDGE_DIRECTIONS.CLIENT_TO_SERVER,
        seq: 999,
        iv: buildDeterministicIv(BRIDGE_DIRECTIONS.CLIENT_TO_SERVER, 999),
        ciphertext: packet1.ciphertext,
        tag: packet1.tag,
        method: "POST",
        path: "/v1/clips",
      }),
    ).toThrow(BowerError);

    // Valid packet seq=1 still decrypts cleanly
    const plain1 = session.decrypt({
      direction: BRIDGE_DIRECTIONS.CLIENT_TO_SERVER,
      seq: packet1.seq,
      iv: packet1.iv,
      ciphertext: packet1.ciphertext,
      tag: packet1.tag,
      method: "POST",
      path: "/v1/clips",
    });
    expect(Buffer.from(plain1).toString("utf8")).toBe("hello-clip-1");

    // Replaying seq=1 fails with BRIDGE_AUTH_FAILED
    expect(() =>
      session.decrypt({
        direction: BRIDGE_DIRECTIONS.CLIENT_TO_SERVER,
        seq: packet1.seq,
        iv: packet1.iv,
        ciphertext: packet1.ciphertext,
        tag: packet1.tag,
        method: "POST",
        path: "/v1/clips",
      }),
    ).toThrow(BowerError);

    // Direct ReplayGuard monotonic check
    const guard = new BridgeReplayGuard();
    guard.commit(1);
    guard.commit(3);
    expect(() => guard.assertAcceptable(2)).toThrow(BowerError);
    expect(() => guard.assertAcceptable(3)).toThrow(BowerError);
  });

  it("encodes, encrypts, decrypts, and decodes a full 25 MiB binary clip frame under 26 MiB", () => {
    const rawBytes = new Uint8Array(BRIDGE_MAX_CLIP_BYTES);
    rawBytes[0] = 0x89;
    rawBytes[1] = 0x50;
    rawBytes[rawBytes.length - 1] = 0x42;

    const meta = {
      clientClipId: "clip_full_25mb",
      contentSha256: "a".repeat(64),
      targetVaultInstanceKey: "e".repeat(64),
      title: "Full 25 MiB Frame",
      captureSource: "extension",
      boardSlugs: ["inspiration"],
      tags: ["heavy"],
      dimensions: ["texture"],
    };

    const frame = encodeBridgeBinaryFrame(meta, rawBytes);
    expect(frame.byteLength).toBeLessThan(BRIDGE_MAX_FRAME_BYTES);
    expect(frame.byteLength).toBeGreaterThan(BRIDGE_MAX_CLIP_BYTES);

    const keys = deriveBridgeSessionKeys({
      bridgeSecret,
      sessionId: "bsess_25mb",
      clientNonceHex: "c".repeat(64),
      serverNonceHex: "d".repeat(64),
    });
    const aad = buildBridgeAad({
      sessionId: "bsess_25mb",
      direction: BRIDGE_DIRECTIONS.CLIENT_TO_SERVER,
      seq: 1,
      method: "POST",
      path: "/v1/clips",
    });

    const encrypted = encryptBridgePayload({
      key: keys.kClientEnc,
      direction: BRIDGE_DIRECTIONS.CLIENT_TO_SERVER,
      seq: 1,
      aad,
      plaintext: frame,
    });

    const decryptedFrame = decryptBridgePayload({
      key: keys.kClientEnc,
      direction: BRIDGE_DIRECTIONS.CLIENT_TO_SERVER,
      seq: 1,
      iv: encrypted.iv,
      ciphertext: encrypted.ciphertext,
      tag: encrypted.tag,
      aad,
    });

    const decodedClip = decodeBridgeClipFrame(decryptedFrame);
    expect(decodedClip.meta.clientClipId).toBe("clip_full_25mb");
    expect(decodedClip.meta.targetVaultInstanceKey).toBe("e".repeat(64));
    expect(decodedClip.rawBytes.byteLength).toBe(BRIDGE_MAX_CLIP_BYTES);
    expect(decodedClip.rawBytes[0]).toBe(0x89);
    expect(decodedClip.rawBytes[decodedClip.rawBytes.length - 1]).toBe(0x42);

    // Reject oversized raw payload > 25 MiB
    expect(() => encodeBridgeBinaryFrame(meta, new Uint8Array(BRIDGE_MAX_CLIP_BYTES + 1))).toThrow(
      BowerError,
    );

    // Generic raw decode also works
    expect(decodeBridgeBinaryFrame(frame).rawBytes.byteLength).toBe(BRIDGE_MAX_CLIP_BYTES);
  });
});
