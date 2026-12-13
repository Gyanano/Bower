export const DEFAULT_BRIDGE_PORT = 39482;
export const BRIDGE_CLIENT_HEADER = "bower-extension";
export const BRIDGE_PAIRING_PREFIX = "bower-pair:v1";

export const BRIDGE_HKDF_INFO_CLIENT_ENC = "bower-bridge-v1:client-to-server";
export const BRIDGE_HKDF_INFO_SERVER_ENC = "bower-bridge-v1:server-to-client";
export const BRIDGE_HKDF_INFO_SSE_ENC = "bower-bridge-v1:sse-events";

export const BRIDGE_DIRECTIONS = Object.freeze({
  CLIENT_TO_SERVER: 1,
  SERVER_TO_CLIENT: 2,
  SSE: 3,
});

export const BRIDGE_FRAME_HEADER_BYTES = 4;
export const BRIDGE_MAX_META_BYTES = 64 * 1024;
export const BRIDGE_MAX_CLIP_BYTES = 25 * 1024 * 1024;
export const BRIDGE_MAX_FRAME_BYTES = 26 * 1024 * 1024;

export const SAFE_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
export const SAFE_SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
export const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;
export const BRIDGE_SECRET_REGEX = /^[A-Za-z0-9_-]{16,128}$/;
export const NONCE_HEX_REGEX = /^[0-9a-f]{32,64}$/;
export const PROOF_HEX_REGEX = /^[0-9a-f]{64}$/;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

export class BridgeError extends Error {
  /**
   * Typed bridge/extension error carrying machine-readable code and optional metadata.
   */
  constructor(code, message, options = {}) {
    super(message);
    this.name = "BridgeError";
    this.code = code;
    this.status = options.status;
    this.details = options.details;
  }
}

export function utf8Encode(value) {
  return textEncoder.encode(String(value));
}

export function utf8Decode(bytes) {
  return textDecoder.decode(bytes);
}

export function bytesToHex(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = "";
  for (let i = 0; i < arr.byteLength; i += 1) {
    out += arr[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex) {
  if (typeof hex !== "string" || hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new BridgeError("VALIDATION_ERROR", "Invalid hexadecimal string");
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.byteLength; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const chunkSize = 0x8000;
  const parts = [];
  for (let offset = 0; offset < arr.byteLength; offset += chunkSize) {
    const slice = arr.subarray(offset, offset + chunkSize);
    let chunk = "";
    for (let i = 0; i < slice.byteLength; i += 1) {
      chunk += String.fromCharCode(slice[i]);
    }
    parts.push(chunk);
  }
  return btoa(parts.join(""));
}

export function base64ToBytes(base64) {
  if (typeof base64 !== "string" || base64.length === 0 || /\s/.test(base64)) {
    throw new BridgeError("VALIDATION_ERROR", "Malformed base64 payload");
  }
  let binary;
  try {
    binary = atob(base64);
  } catch {
    throw new BridgeError("VALIDATION_ERROR", "Invalid base64 encoding");
  }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function constantTimeEqualBytes(a, b) {
  const left = a instanceof Uint8Array ? a : new Uint8Array(a);
  const right = b instanceof Uint8Array ? b : new Uint8Array(b);
  if (left.byteLength !== right.byteLength) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < left.byteLength; i += 1) {
    diff |= left[i] ^ right[i];
  }
  return diff === 0;
}

export function concatBytes(...arrays) {
  let total = 0;
  for (const arr of arrays) {
    total += arr.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr instanceof Uint8Array ? arr : new Uint8Array(arr), offset);
    offset += arr.byteLength;
  }
  return out;
}

export async function computeSha256Hex(bytes) {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", input);
  return bytesToHex(new Uint8Array(digest));
}

export function generateSafeId(prefix = "clip") {
  const cleanPrefix = SAFE_ID_REGEX.test(prefix) ? prefix : "clip";
  const random = new Uint8Array(12);
  globalThis.crypto.getRandomValues(random);
  const id = `${cleanPrefix}_${bytesToHex(random)}`;
  return id.slice(0, 64);
}

/**
 * Parses `bower-pair:v1:<port>:<serverId>:<bridgeSecret>` strictly matching @bower/shared.
 */
export function parseBridgePairingCode(rawCode) {
  if (typeof rawCode !== "string") {
    throw new BridgeError("BRIDGE_AUTH_FAILED", "Pairing code must be a string");
  }
  const trimmed = rawCode.trim();
  const parts = trimmed.split(":");
  if (parts.length !== 5 || parts[0] !== "bower-pair" || parts[1] !== "v1") {
    throw new BridgeError("BRIDGE_AUTH_FAILED", "Malformed bridge pairing code");
  }
  const rawPort = parts[2] ?? "";
  if (!/^\d+$/.test(rawPort)) {
    throw new BridgeError("BRIDGE_AUTH_FAILED", "Invalid bridge port in pairing code");
  }
  const port = Number.parseInt(rawPort, 10);
  if (port < 1024 || port > 65535) {
    throw new BridgeError("BRIDGE_AUTH_FAILED", "Bridge pairing port out of allowed range");
  }
  const serverId = parts[3] ?? "";
  if (!SAFE_ID_REGEX.test(serverId)) {
    throw new BridgeError("BRIDGE_AUTH_FAILED", "Invalid bridge serverId in pairing code");
  }
  const bridgeSecret = parts[4] ?? "";
  if (!BRIDGE_SECRET_REGEX.test(bridgeSecret)) {
    throw new BridgeError("BRIDGE_AUTH_FAILED", "Invalid bridge secret in pairing code");
  }
  return { port, serverId, bridgeSecret };
}

/**
 * Constructs canonical AEAD Associated Data matching @bower/shared buildBridgeAad.
 */
export function buildBridgeAad({ sessionId, direction, seq, method, path }) {
  const cleanMethod = String(method).trim().toUpperCase();
  const cleanPath = String(path).trim();
  return `bower-bridge-v1|${sessionId}|${direction}|${seq}|${cleanMethod}|${cleanPath}`;
}

/**
 * RFC 5116 §2.1 deterministic 96-bit IV: `[uint32_be directionCode][uint64_be seq]`.
 */
export function buildDeterministicIv(direction, seq) {
  if (
    direction !== BRIDGE_DIRECTIONS.CLIENT_TO_SERVER &&
    direction !== BRIDGE_DIRECTIONS.SERVER_TO_CLIENT &&
    direction !== BRIDGE_DIRECTIONS.SSE
  ) {
    throw new BridgeError("BRIDGE_AUTH_FAILED", `Invalid bridge direction code: ${direction}`);
  }
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw new BridgeError("BRIDGE_AUTH_FAILED", `Invalid bridge sequence number: ${seq}`);
  }
  const iv = new Uint8Array(12);
  const view = new DataView(iv.buffer);
  view.setUint32(0, direction, false);
  view.setBigUint64(4, BigInt(seq), false);
  return iv;
}

/**
 * Encodes `[uint32_be metaLen][metaJson][rawBytes]` binary clip frame within the 26 MiB limit.
 */
export function encodeBridgeBinaryFrame(meta, rawBytes) {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  if (bytes.byteLength > BRIDGE_MAX_CLIP_BYTES) {
    throw new BridgeError(
      "FILE_TOO_LARGE",
      `Bridge frame raw payload exceeds ${BRIDGE_MAX_CLIP_BYTES} bytes`,
      { details: { sizeBytes: bytes.byteLength, maxBytes: BRIDGE_MAX_CLIP_BYTES } },
    );
  }
  const metaBytes = utf8Encode(JSON.stringify(meta));
  if (metaBytes.byteLength === 0 || metaBytes.byteLength > BRIDGE_MAX_META_BYTES) {
    throw new BridgeError(
      "VALIDATION_ERROR",
      `Bridge frame metadata size out of range: ${metaBytes.byteLength} bytes`,
      { details: { metaBytes: metaBytes.byteLength, maxMetaBytes: BRIDGE_MAX_META_BYTES } },
    );
  }
  const totalLength = BRIDGE_FRAME_HEADER_BYTES + metaBytes.byteLength + bytes.byteLength;
  if (totalLength > BRIDGE_MAX_FRAME_BYTES) {
    throw new BridgeError(
      "FILE_TOO_LARGE",
      `Total bridge binary frame exceeds ${BRIDGE_MAX_FRAME_BYTES} bytes`,
      { details: { totalBytes: totalLength, maxFrameBytes: BRIDGE_MAX_FRAME_BYTES } },
    );
  }
  const frame = new Uint8Array(totalLength);
  new DataView(frame.buffer).setUint32(0, metaBytes.byteLength, false);
  frame.set(metaBytes, BRIDGE_FRAME_HEADER_BYTES);
  frame.set(bytes, BRIDGE_FRAME_HEADER_BYTES + metaBytes.byteLength);
  return frame;
}

export function decodeBridgeBinaryFrame(frameBytes) {
  const bytes = frameBytes instanceof Uint8Array ? frameBytes : new Uint8Array(frameBytes);
  if (
    bytes.byteLength < BRIDGE_FRAME_HEADER_BYTES + 2 ||
    bytes.byteLength > BRIDGE_MAX_FRAME_BYTES
  ) {
    throw new BridgeError(
      "VALIDATION_ERROR",
      `Bridge binary frame length out of bounds: ${bytes.byteLength}`,
    );
  }
  const metaLen = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, false);
  if (
    metaLen === 0 ||
    metaLen > BRIDGE_MAX_META_BYTES ||
    BRIDGE_FRAME_HEADER_BYTES + metaLen > bytes.byteLength
  ) {
    throw new BridgeError("VALIDATION_ERROR", `Invalid bridge binary frame header length: ${metaLen}`);
  }
  const metaSlice = bytes.subarray(BRIDGE_FRAME_HEADER_BYTES, BRIDGE_FRAME_HEADER_BYTES + metaLen);
  const rawSlice = bytes.subarray(BRIDGE_FRAME_HEADER_BYTES + metaLen);
  if (rawSlice.byteLength > BRIDGE_MAX_CLIP_BYTES) {
    throw new BridgeError(
      "FILE_TOO_LARGE",
      `Bridge frame raw payload exceeds ${BRIDGE_MAX_CLIP_BYTES} bytes`,
    );
  }
  let meta;
  try {
    meta = JSON.parse(utf8Decode(metaSlice));
  } catch {
    throw new BridgeError("VALIDATION_ERROR", "Bridge binary frame metadata is not valid JSON");
  }
  return { meta, rawBytes: new Uint8Array(rawSlice) };
}

/**
 * Inspects file magic bytes to verify PNG/JPEG/WebP/GIF/AVIF matching @bower/core CasStore.
 */
export function detectImageFormat(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (arr.byteLength < 12) {
    throw new BridgeError("UNSUPPORTED_IMAGE_FORMAT", "Image payload is too small or unsupported");
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    arr[0] === 0x89 &&
    arr[1] === 0x50 &&
    arr[2] === 0x4e &&
    arr[3] === 0x47 &&
    arr[4] === 0x0d &&
    arr[5] === 0x0a &&
    arr[6] === 0x1a &&
    arr[7] === 0x0a
  ) {
    return { mimeType: "image/png", ext: "png" };
  }

  // JPEG: FF D8 FF
  if (arr[0] === 0xff && arr[1] === 0xd8 && arr[2] === 0xff) {
    return { mimeType: "image/jpeg", ext: "jpg" };
  }

  // WEBP: "RIFF" .... "WEBP"
  const riff = String.fromCharCode(arr[0], arr[1], arr[2], arr[3]);
  const webp = String.fromCharCode(arr[8], arr[9], arr[10], arr[11]);
  if (riff === "RIFF" && webp === "WEBP") {
    return { mimeType: "image/webp", ext: "webp" };
  }

  // GIF: "GIF87a" or "GIF89a"
  const gif = String.fromCharCode(arr[0], arr[1], arr[2], arr[3], arr[4], arr[5]);
  if (gif === "GIF87a" || gif === "GIF89a") {
    return { mimeType: "image/gif", ext: "gif" };
  }

  // AVIF: ISO BMFF `ftypavif` or `ftypavis`
  const ftyp = String.fromCharCode(arr[4], arr[5], arr[6], arr[7]);
  const brand = String.fromCharCode(arr[8], arr[9], arr[10], arr[11]);
  if (ftyp === "ftyp" && (brand === "avif" || brand === "avis")) {
    return { mimeType: "image/avif", ext: "avif" };
  }

  throw new BridgeError("UNSUPPORTED_IMAGE_FORMAT", "Unsupported image file signature");
}

function isPrivateIpv4Octets(a, b, _c, _d) {
  if (a === 0 || a === 10 || a === 127) {
    return true;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return true;
  }
  if (a === 169 && b === 254) {
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }
  if (a === 192 && b === 168) {
    return true;
  }
  if (a === 192 && b === 0) {
    return true;
  }
  if (a === 198 && (b === 18 || b === 19)) {
    return true;
  }
  if (a >= 224) {
    return true;
  }
  return false;
}

function parseIpv4Dotted(host) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) {
    return null;
  }
  const octets = [
    Number.parseInt(match[1], 10),
    Number.parseInt(match[2], 10),
    Number.parseInt(match[3], 10),
    Number.parseInt(match[4], 10),
  ];
  if (octets.some((n) => n < 0 || n > 255)) {
    return null;
  }
  return octets;
}

function expandIpv6Groups(host) {
  if (!host.includes(":")) {
    return null;
  }
  let working = host;
  const lastColon = working.lastIndexOf(":");
  if (lastColon !== -1 && working.slice(lastColon + 1).includes(".")) {
    const ipv4 = parseIpv4Dotted(working.slice(lastColon + 1));
    if (!ipv4) {
      return null;
    }
    const hi = ((ipv4[0] << 8) | ipv4[1]).toString(16);
    const lo = ((ipv4[2] << 8) | ipv4[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const parts = working.split("::");
  if (parts.length > 2) {
    return null;
  }
  const left = parts[0] ? parts[0].split(":") : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
  const missing = 8 - (left.length + right.length);
  if (parts.length === 1 && left.length !== 8) {
    return null;
  }
  if (parts.length === 2 && missing < 1) {
    return null;
  }
  const rawGroups =
    parts.length === 1 ? left : [...left, ...new Array(missing).fill("0"), ...right];
  if (rawGroups.length !== 8) {
    return null;
  }
  const groups = [];
  for (const grp of rawGroups) {
    if (!/^[0-9a-f]{1,4}$/i.test(grp)) {
      return null;
    }
    groups.push(Number.parseInt(grp, 16));
  }
  return groups;
}

export function isPrivateOrLoopbackHost(rawHostname) {
  if (typeof rawHostname !== "string") {
    return true;
  }
  let host = rawHostname.trim().toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  const zoneIdx = host.indexOf("%");
  if (zoneIdx !== -1) {
    host = host.slice(0, zoneIdx);
  }
  host = host.replace(/\.+$/, "");
  if (!host) {
    return true;
  }

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".arpa") ||
    host === "metadata"
  ) {
    return true;
  }

  const ipv4 = parseIpv4Dotted(host);
  if (ipv4) {
    return isPrivateIpv4Octets(ipv4[0], ipv4[1], ipv4[2], ipv4[3]);
  }

  const ipv6 = expandIpv6Groups(host);
  if (ipv6) {
    const allZeroPrefix =
      ipv6[0] === 0 &&
      ipv6[1] === 0 &&
      ipv6[2] === 0 &&
      ipv6[3] === 0 &&
      ipv6[4] === 0 &&
      ipv6[5] === 0;
    if (allZeroPrefix && ipv6[6] === 0 && (ipv6[7] === 0 || ipv6[7] === 1)) {
      return true;
    }
    // IPv4-mapped (::ffff:0:0/96) or IPv4-compatible (::/96)
    if (
      ipv6[0] === 0 &&
      ipv6[1] === 0 &&
      ipv6[2] === 0 &&
      ipv6[3] === 0 &&
      ipv6[4] === 0 &&
      (ipv6[5] === 0xffff || ipv6[5] === 0)
    ) {
      const a = (ipv6[6] >> 8) & 0xff;
      const b = ipv6[6] & 0xff;
      const c = (ipv6[7] >> 8) & 0xff;
      const d = ipv6[7] & 0xff;
      return isPrivateIpv4Octets(a, b, c, d);
    }
    // Unique local fc00::/7
    if ((ipv6[0] & 0xfe00) === 0xfc00) {
      return true;
    }
    // Link-local fe80::/10
    if ((ipv6[0] & 0xffc0) === 0xfe80) {
      return true;
    }
    // Multicast ff00::/8
    if ((ipv6[0] & 0xff00) === 0xff00) {
      return true;
    }
  }

  return false;
}

const ALLOWED_IMAGE_PROTOCOLS = new Set(["http:", "https:", "blob:", "data:"]);

/**
 * Validates capture target URL against protocol allowlist (`http:`, `https:`, `blob:`, `data:`)
 * and blocks private networks, loopback hosts, metadata endpoints, `file:`, and `chrome:`.
 */
export function validateClipImageUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    throw new BridgeError("EXTERNAL_URL_BLOCKED", "Image URL must be a string");
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) {
    throw new BridgeError("EXTERNAL_URL_BLOCKED", "Invalid or empty image URL");
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BridgeError("EXTERNAL_URL_BLOCKED", "Malformed image URL");
  }
  if (!ALLOWED_IMAGE_PROTOCOLS.has(parsed.protocol)) {
    throw new BridgeError(
      "EXTERNAL_URL_BLOCKED",
      `Blocked image protocol: ${parsed.protocol}`,
    );
  }
  if (parsed.protocol === "http:" || parsed.protocol === "https:") {
    if (parsed.username || parsed.password) {
      throw new BridgeError("EXTERNAL_URL_BLOCKED", "Embedded credentials are forbidden");
    }
    if (isPrivateOrLoopbackHost(parsed.hostname)) {
      throw new BridgeError(
        "EXTERNAL_URL_BLOCKED",
        `Private or loopback host blocked: ${parsed.hostname}`,
      );
    }
  } else if (parsed.protocol === "blob:") {
    const innerRaw = parsed.pathname;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(innerRaw)) {
      let innerUrl;
      try {
        innerUrl = new URL(innerRaw);
      } catch {
        throw new BridgeError("EXTERNAL_URL_BLOCKED", "Malformed blob inner URL");
      }
      if (innerUrl.protocol !== "http:" && innerUrl.protocol !== "https:") {
        throw new BridgeError(
          "EXTERNAL_URL_BLOCKED",
          `Blocked blob inner protocol: ${innerUrl.protocol}`,
        );
      }
      if (innerUrl.username || innerUrl.password || isPrivateOrLoopbackHost(innerUrl.hostname)) {
        throw new BridgeError(
          "EXTERNAL_URL_BLOCKED",
          `Private or loopback blob origin blocked: ${innerUrl.hostname}`,
        );
      }
    }
  }
  return {
    protocol: parsed.protocol,
    url: parsed.toString(),
    parsed,
  };
}

/**
 * Returns a safe `http:`/`https:` URL string, or `undefined` for non-HTTP(S) / invalid URLs.
 */
export function sanitizePublicHttpUrl(rawUrl, options = {}) {
  if (typeof rawUrl !== "string") {
    return undefined;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) {
    return undefined;
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return undefined;
  }
  if (parsed.username || parsed.password) {
    return undefined;
  }
  if (options.rejectPrivate !== false && isPrivateOrLoopbackHost(parsed.hostname)) {
    return undefined;
  }
  return parsed.toString();
}
