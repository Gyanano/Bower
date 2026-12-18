import fs from "node:fs";
import path from "node:path";
import type { AuthStorageStatus } from "@bower/shared";

export const AUTH_STORAGE_FILENAME = "auth-session.enc.json";
export const MAX_AUTH_STORAGE_KEY_CHARS = 200;
export const MAX_AUTH_STORAGE_VALUE_BYTES = 64 * 1024;

// Only Supabase auth session slots may be removed through the compare-and-remove IPC.
const GUARDABLE_AUTH_SESSION_KEY_PATTERN = /^sb-[A-Za-z0-9._-]+-auth-token(?:-user)?$/;

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface AuthStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  clear(): void;
  status(): AuthStorageStatus;
}

export function validateAuthStorageKey(key: unknown): asserts key is string {
  if (typeof key !== "string" || key.length === 0 || key.length > MAX_AUTH_STORAGE_KEY_CHARS) {
    throw new RangeError(
      `Invalid auth storage key: expected 1-${MAX_AUTH_STORAGE_KEY_CHARS} characters`,
    );
  }
}

/**
 * Stricter key whitelist for the atomic compare-and-remove IPC: only the Supabase
 * session slot (`sb-<ref>-auth-token`) and its legacy `-user` companion are allowed.
 */
export function validateAuthSessionStorageKey(key: unknown): asserts key is string {
  validateAuthStorageKey(key);
  if (key.length > MAX_AUTH_STORAGE_KEY_CHARS || !GUARDABLE_AUTH_SESSION_KEY_PATTERN.test(key)) {
    throw new RangeError("Invalid auth session storage key");
  }
}

export function validateAuthStorageValue(value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    Buffer.byteLength(value, "utf8") > MAX_AUTH_STORAGE_VALUE_BYTES
  ) {
    throw new RangeError(
      `Invalid auth storage value: expected a string up to ${MAX_AUTH_STORAGE_VALUE_BYTES} bytes`,
    );
  }
}

interface PersistedAuthStorageFile {
  version: 1;
  entries: Record<string, string>;
}

function readPersistedEntries(filePath: string): Record<string, unknown> | null {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      (parsed as { version?: unknown }).version !== 1 ||
      !("entries" in parsed) ||
      !(parsed as { entries?: unknown }).entries ||
      typeof (parsed as { entries?: unknown }).entries !== "object" ||
      Array.isArray((parsed as { entries?: unknown }).entries)
    ) {
      return null;
    }
    return (parsed as { entries: Record<string, unknown> }).entries;
  } catch {
    return null;
  }
}

function removeFileQuietly(filePath: string): void {
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    // Best-effort cleanup for corrupt or cleared session files.
  }
}

/**
 * Encrypted-at-rest auth session storage backed by Electron `safeStorage`.
 * When OS encryption is unavailable, keys live strictly in memory and are never
 * written to disk as plaintext.
 */
export function createAuthStorage(options: {
  userDataDir: string;
  safeStorage: SafeStorageLike;
}): AuthStorage {
  const { userDataDir, safeStorage } = options;
  const filePath = path.join(userDataDir, AUTH_STORAGE_FILENAME);
  const tmpPath = `${filePath}.tmp`;
  const memory = new Map<string, string>();

  let encryptedMode = false;
  try {
    encryptedMode = Boolean(safeStorage?.isEncryptionAvailable());
  } catch {
    encryptedMode = false;
  }

  const persist = (): void => {
    if (!encryptedMode) {
      return;
    }
    const entries: Record<string, string> = {};
    for (const [key, value] of memory.entries()) {
      entries[key] = safeStorage.encryptString(value).toString("base64");
    }
    const payload: PersistedAuthStorageFile = { version: 1, entries };
    fs.mkdirSync(userDataDir, { recursive: true });
    try {
      fs.writeFileSync(tmpPath, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmpPath, filePath);
    } catch (error) {
      removeFileQuietly(tmpPath);
      throw error;
    }
  };

  if (encryptedMode) {
    const entries = readPersistedEntries(filePath);
    if (entries === null) {
      // Corrupt or unexpected file structure: recover with an empty store.
      removeFileQuietly(filePath);
    } else {
      let hadCorruptEntry = false;
      for (const [key, payload] of Object.entries(entries)) {
        if (
          typeof key !== "string" ||
          key.length === 0 ||
          key.length > MAX_AUTH_STORAGE_KEY_CHARS ||
          typeof payload !== "string" ||
          payload.length === 0
        ) {
          hadCorruptEntry = true;
          continue;
        }
        try {
          const plaintext = safeStorage.decryptString(Buffer.from(payload, "base64"));
          if (typeof plaintext !== "string") {
            hadCorruptEntry = true;
            continue;
          }
          memory.set(key, plaintext);
        } catch {
          // Drop entries that cannot be decrypted instead of crashing app startup.
          hadCorruptEntry = true;
        }
      }
      if (hadCorruptEntry) {
        try {
          persist();
        } catch {
          // Recovery persistence is best-effort; drop the corrupt file if needed.
          removeFileQuietly(filePath);
        }
      }
    }
  }

  return {
    getItem(key) {
      validateAuthStorageKey(key);
      return memory.get(key) ?? null;
    },
    setItem(key, value) {
      validateAuthStorageKey(key);
      validateAuthStorageValue(value);
      memory.set(key, value);
      if (encryptedMode) {
        persist();
      }
    },
    removeItem(key) {
      validateAuthStorageKey(key);
      if (!memory.delete(key)) {
        return;
      }
      if (encryptedMode) {
        persist();
      }
    },
    clear() {
      memory.clear();
      removeFileQuietly(tmpPath);
      removeFileQuietly(filePath);
    },
    status() {
      return encryptedMode
        ? { available: true, mode: "encrypted" }
        : { available: false, mode: "memory-only" };
    },
  };
}
