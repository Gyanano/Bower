import { z } from "zod";
import { BowerError } from "./errors.js";
import {
  CaptureSourceSchema,
  DimensionTagSchema,
  HttpUrlSchema,
  IsoDateTimeSchema,
  SafeIdSchema,
  SafeSlugSchema,
  Sha256HexSchema,
} from "./schemas.js";

export const BRIDGE_PAIRING_PREFIX = "bower-pair:v1";

export const BRIDGE_HKDF_INFO_CLIENT_ENC = "bower-bridge-v1:client-to-server";
export const BRIDGE_HKDF_INFO_SERVER_ENC = "bower-bridge-v1:server-to-client";
export const BRIDGE_HKDF_INFO_SSE_ENC = "bower-bridge-v1:sse-events";

export const BRIDGE_DIRECTIONS = {
  CLIENT_TO_SERVER: 1,
  SERVER_TO_CLIENT: 2,
  SSE: 3,
} as const;
export type BridgeDirectionCode = (typeof BRIDGE_DIRECTIONS)[keyof typeof BRIDGE_DIRECTIONS];

export const BRIDGE_FRAME_HEADER_BYTES = 4;
export const BRIDGE_MAX_META_BYTES = 64 * 1024;
export const BRIDGE_MAX_CLIP_BYTES = 25 * 1024 * 1024;
export const BRIDGE_MAX_FRAME_BYTES = 26 * 1024 * 1024;

export interface ParsedBridgePairingCode {
  port: number;
  serverId: string;
  bridgeSecret: string;
}

const BRIDGE_SECRET_REGEX = /^[A-Za-z0-9_-]{16,128}$/;

export function formatBridgePairingCode(input: ParsedBridgePairingCode): string {
  if (!Number.isInteger(input.port) || input.port < 1024 || input.port > 65535) {
    throw new BowerError("BRIDGE_AUTH_FAILED", `Invalid bridge port: ${input.port}`);
  }
  const serverId = SafeIdSchema.parse(input.serverId);
  if (!BRIDGE_SECRET_REGEX.test(input.bridgeSecret)) {
    throw new BowerError("BRIDGE_AUTH_FAILED", "Invalid bridge pairing secret format");
  }
  return `${BRIDGE_PAIRING_PREFIX}:${input.port}:${serverId}:${input.bridgeSecret}`;
}

export function parseBridgePairingCode(rawCode: string): ParsedBridgePairingCode {
  const trimmed = rawCode.trim();
  const parts = trimmed.split(":");
  if (parts.length !== 5 || parts[0] !== "bower-pair" || parts[1] !== "v1") {
    throw new BowerError("BRIDGE_AUTH_FAILED", "Malformed bridge pairing code");
  }
  const rawPort = parts[2] ?? "";
  if (!/^\d+$/.test(rawPort)) {
    throw new BowerError("BRIDGE_AUTH_FAILED", "Invalid bridge port in pairing code");
  }
  const port = Number.parseInt(rawPort, 10);
  if (port < 1024 || port > 65535) {
    throw new BowerError("BRIDGE_AUTH_FAILED", "Bridge pairing port out of allowed range");
  }
  const parsedServerId = SafeIdSchema.safeParse(parts[3]);
  if (!parsedServerId.success) {
    throw new BowerError("BRIDGE_AUTH_FAILED", "Invalid bridge serverId in pairing code");
  }
  const bridgeSecret = parts[4] ?? "";
  if (!BRIDGE_SECRET_REGEX.test(bridgeSecret)) {
    throw new BowerError("BRIDGE_AUTH_FAILED", "Invalid bridge secret in pairing code");
  }
  return {
    port,
    serverId: parsedServerId.data,
    bridgeSecret,
  };
}

export interface BridgeAadParams {
  sessionId: string;
  direction: BridgeDirectionCode;
  seq: number;
  method: string;
  path: string;
}

/**
 * Constructs canonical AEAD Associated Data binding ciphertext to session, direction, seq, method, and path.
 */
export function buildBridgeAad(params: BridgeAadParams): string {
  const method = params.method.trim().toUpperCase();
  const path = params.path.trim();
  return `bower-bridge-v1|${params.sessionId}|${params.direction}|${params.seq}|${method}|${path}`;
}

/**
 * Minimal SSE status event transmitted to paired browser extensions.
 * Strictly forbids inspiration titles, URLs, notes, tags, or vault entity payloads.
 */
export const BridgeSseEventSchema = z.strictObject({
  type: z.enum(["bridge:status", "vault:availability", "clip:synced"]),
  vaultOpen: z.boolean(),
  syncedCountDelta: z.number().int().nonnegative().optional(),
  ts: IsoDateTimeSchema,
});
export type BridgeSseEvent = z.infer<typeof BridgeSseEventSchema>;

export const BridgeClipMetaSchema = z.strictObject({
  clientClipId: SafeIdSchema,
  contentSha256: Sha256HexSchema,
  targetVaultInstanceKey: Sha256HexSchema,
  fileName: z.string().max(255).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  notes: z.string().max(10000).optional(),
  sourcePageUrl: HttpUrlSchema.optional(),
  sourceImageUrl: HttpUrlSchema.optional(),
  captureSource: CaptureSourceSchema.default("extension"),
  boardSlugs: z.array(SafeSlugSchema).default([]),
  tags: z.array(z.string().trim().min(1).max(64)).default([]),
  dimensions: z.array(DimensionTagSchema).default([]),
});
export type BridgeClipMeta = z.infer<typeof BridgeClipMetaSchema>;

export const BridgeAuthChallengeRequestSchema = z.strictObject({
  serverId: SafeIdSchema,
  clientNonceHex: z.string().regex(/^[0-9a-f]{32,64}$/),
});
export type BridgeAuthChallengeRequest = z.infer<typeof BridgeAuthChallengeRequestSchema>;

export const BridgeAuthChallengeResponseSchema = z.strictObject({
  sessionId: SafeIdSchema,
  serverId: SafeIdSchema,
  serverNonceHex: z.string().regex(/^[0-9a-f]{32,64}$/),
  serverProofHex: z.string().regex(/^[0-9a-f]{64}$/),
});
export type BridgeAuthChallengeResponse = z.infer<typeof BridgeAuthChallengeResponseSchema>;

export const BridgeAuthVerifyRequestSchema = z.strictObject({
  sessionId: SafeIdSchema,
  clientProofHex: z.string().regex(/^[0-9a-f]{64}$/),
});
export type BridgeAuthVerifyRequest = z.infer<typeof BridgeAuthVerifyRequestSchema>;

export const BridgeEncryptedEnvelopeSchema = z.strictObject({
  seq: z.number().int().positive(),
  ivBase64: z.string().min(1),
  ciphertextBase64: z.string(),
  tagBase64: z.string().min(1),
});
export type BridgeEncryptedEnvelope = z.infer<typeof BridgeEncryptedEnvelopeSchema>;
