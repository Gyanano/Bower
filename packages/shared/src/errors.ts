/**
 * Canonical error codes and serializable IPC envelope types for Bower v3.
 * Must stay free of Node.js or Electron imports so preload and renderer share it safely.
 */
export type BowerErrorCode =
  | "VALIDATION_ERROR"
  | "INVALID_SLUG"
  | "INVALID_ID"
  | "INVALID_SHA256"
  | "PATH_TRAVERSAL"
  | "CACHE_INSIDE_VAULT"
  | "VAULT_NOT_OPEN"
  | "VAULT_INVALID"
  | "VAULT_CORRUPT_MANIFEST"
  | "VAULT_CONFLICT_DETECTED"
  | "VAULT_TARGET_MISMATCH"
  | "VAULT_RECOVERY_REQUIRED"
  | "INDEX_OUT_OF_SYNC"
  | "IDEMPOTENCY_KEY_CONFLICT"
  | "ENTITY_INSTANCE_MISMATCH"
  | "VERSION_CONFLICT"
  | "DEMO_ASSET_READONLY_FOR_AI"
  | "DEMO_SEED_OCCUPIED"
  | "AI_NOT_CONFIGURED"
  | "AI_ENDPOINT_ORIGIN_CHANGED"
  | "AI_RESPONSE_INVALID"
  | "AI_SCHEMA_VALIDATION_FAILED"
  | "AI_JOB_CANCELLED"
  | "BRIDGE_AUTH_FAILED"
  | "NOT_FOUND"
  | "INSPIRATION_NOT_FOUND"
  | "BOARD_NOT_FOUND"
  | "TASTE_NOT_FOUND"
  | "COMPONENT_NOT_FOUND"
  | "BLOB_NOT_FOUND"
  | "UNSUPPORTED_IMAGE_FORMAT"
  | "UNSUPPORTED_MEDIA_FORMAT"
  | "MEDIA_PROBE_FAILED"
  | "MEDIA_TOO_LONG"
  | "MEDIA_TOO_LARGE"
  | "MEDIA_DIMENSIONS_UNSUPPORTED"
  | "COMPONENT_IMPORT_NOT_ALLOWED"
  | "COMPONENT_SOURCE_INVALID"
  | "COMPONENT_COMPILE_FAILED"
  | "NOT_IMPLEMENTED"
  | "FILE_TOO_LARGE"
  | "ATOMIC_WRITE_FAILED"
  | "INDEX_ERROR"
  | "SECRET_STORE_UNAVAILABLE"
  | "SECRET_NOT_FOUND"
  | "INVALID_DEEP_LINK"
  | "EXTERNAL_URL_BLOCKED"
  | "OFFICIAL_VIEW_UNAVAILABLE"
  | "CATALOG_UNAVAILABLE"
  | "AUTH_ERROR"
  | "IPC_ERROR"
  | "INTERNAL_ERROR";

export interface BowerErrorPayload {
  code: BowerErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: BowerErrorPayload };

/**
 * Typed domain error shared across core, Electron main, preload, and renderer.
 */
export class BowerError extends Error {
  readonly code: BowerErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: BowerErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "BowerError";
    this.code = code;
    this.details = details;
  }

  toPayload(): BowerErrorPayload {
    return this.details === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, details: this.details };
  }

  static isBowerError(value: unknown): value is BowerError {
    return value instanceof BowerError;
  }

  static fromPayload(payload: BowerErrorPayload): BowerError {
    return new BowerError(payload.code, payload.message, payload.details);
  }

  static fromUnknown(error: unknown, fallbackCode: BowerErrorCode = "INTERNAL_ERROR"): BowerError {
    if (error instanceof BowerError) {
      return error;
    }
    if (error instanceof Error) {
      return new BowerError(fallbackCode, error.message);
    }
    return new BowerError(fallbackCode, typeof error === "string" ? error : "Unknown error");
  }
}
