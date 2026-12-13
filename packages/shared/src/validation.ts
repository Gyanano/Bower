import { BowerError } from "./errors.js";

/** Lowercase URL/filesystem-safe slug (1-64 chars, alphanumeric + inner hyphens). */
export const SAFE_SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/** Safe entity identifier (1-64 chars, starts alphanumeric, allows `_` and `-`). */
export const SAFE_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

/** Lowercase 64-character SHA-256 hex digest. */
export const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;

export function isSafeSlug(value: string): boolean {
  return SAFE_SLUG_REGEX.test(value);
}

export function isSafeId(value: string): boolean {
  return SAFE_ID_REGEX.test(value);
}

export function isSha256Hex(value: string): boolean {
  return SHA256_HEX_REGEX.test(value);
}

export function assertSafeSlug(value: string, label = "slug"): string {
  if (!isSafeSlug(value)) {
    throw new BowerError("INVALID_SLUG", `Invalid ${label}: "${value}"`, { label, value });
  }
  return value;
}

export function assertSafeId(value: string, label = "id"): string {
  if (!isSafeId(value)) {
    throw new BowerError("INVALID_ID", `Invalid ${label}: "${value}"`, { label, value });
  }
  return value;
}

export function assertSha256Hex(value: string, label = "sha256"): string {
  if (!isSha256Hex(value)) {
    throw new BowerError("INVALID_SHA256", `Invalid ${label}: "${value}"`, { label, value });
  }
  return value;
}
