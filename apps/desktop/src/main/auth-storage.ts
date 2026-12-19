import fs from "node:fs";
import path from "node:path";
import {
  type AuthSessionRemovalMatch,
  type AuthStorageRemovalOutcome,
  type AuthStorageRemovalResult,
  type AuthStorageStatus,
  evaluateAuthStorageRemovalWithParent,
  hasAuthSessionRemovalCriteria,
  isAuthSessionUserStorageKey,
} from "@bower/shared";

export const AUTH_STORAGE_FILENAME = "auth-session.enc.json";
export const MAX_AUTH_STORAGE_KEY_CHARS = 200;
export const MAX_AUTH_STORAGE_VALUE_BYTES = 64 * 1024;
const MAX_AUTH_REVOCATIONS = 64;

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
  registerSessionRevocation(key: string, match: AuthSessionRemovalMatch): AuthStorageRemovalResult;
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
  revocations?: string[];
}

interface SessionRevocationRecord {
  key: string;
  match: AuthSessionRemovalMatch;
}

interface PersistedAuthStorageData {
  entries: Record<string, unknown>;
  revocations: unknown;
}

function readPersistedStorage(filePath: string): PersistedAuthStorageData | null {
  if (!fs.existsSync(filePath)) {
    return { entries: {}, revocations: undefined };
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
    return {
      entries: (parsed as { entries: Record<string, unknown> }).entries,
      revocations: (parsed as { revocations?: unknown }).revocations,
    };
  } catch {
    return null;
  }
}

function isValidPersistedRevocation(value: unknown): value is SessionRevocationRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const record = value as { key?: unknown; match?: unknown };
  if (typeof record.key !== "string" || record.key.length === 0) {
    return false;
  }
  if (record.key.length > MAX_AUTH_STORAGE_KEY_CHARS) {
    return false;
  }
  try {
    validateAuthSessionStorageKey(record.key);
  } catch {
    return false;
  }
  if (!record.match || typeof record.match !== "object" || Array.isArray(record.match)) {
    return false;
  }
  return hasAuthSessionRemovalCriteria(record.match as AuthSessionRemovalMatch);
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
  let revocations: SessionRevocationRecord[] = [];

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
    const encryptedRevocations = revocations.map((record) =>
      safeStorage.encryptString(JSON.stringify(record)).toString("base64"),
    );
    const payload: PersistedAuthStorageFile = {
      version: 1,
      entries,
      ...(encryptedRevocations.length > 0 ? { revocations: encryptedRevocations } : {}),
    };
    fs.mkdirSync(userDataDir, { recursive: true });
    try {
      fs.writeFileSync(tmpPath, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmpPath, filePath);
    } catch (error) {
      removeFileQuietly(tmpPath);
      throw error;
    }
  };

  const readParentRaw = (key: string): string | null =>
    isAuthSessionUserStorageKey(key) ? (memory.get(key.slice(0, -"-user".length)) ?? null) : null;

  const evaluateRevocationsForKey = (
    key: string,
    raw: string | null,
    parentRaw: string | null,
  ): AuthStorageRemovalOutcome => {
    if (raw === null || raw === "") {
      return "absent";
    }
    let matchedRule = false;
    let sawUnparseable = false;
    for (const record of revocations) {
      if (record.key !== key) {
        continue;
      }
      matchedRule = true;
      const outcome = evaluateAuthStorageRemovalWithParent(key, raw, parentRaw, record.match);
      if (outcome === "removed") {
        return "removed";
      }
      if (outcome === "unparseable") {
        sawUnparseable = true;
      }
    }
    if (!matchedRule) {
      return "absent";
    }
    return sawUnparseable ? "unparseable" : "preserved";
  };

  const deleteRevokedEntries = (): boolean => {
    let changed = false;
    for (const key of [...memory.keys()]) {
      const raw = memory.get(key) ?? null;
      if (raw === null) {
        continue;
      }
      const outcome = evaluateRevocationsForKey(key, raw, readParentRaw(key));
      if (outcome === "removed") {
        memory.delete(key);
        changed = true;
      }
    }
    return changed;
  };

  if (encryptedMode) {
    const persisted = readPersistedStorage(filePath);
    if (persisted === null) {
      // Corrupt or unexpected file structure: recover with an empty store.
      removeFileQuietly(filePath);
    } else {
      let hadCorruptEntry = false;
      for (const [key, payload] of Object.entries(persisted.entries)) {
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
      if (Array.isArray(persisted.revocations)) {
        for (const encrypted of persisted.revocations) {
          if (typeof encrypted !== "string" || encrypted.length === 0) {
            hadCorruptEntry = true;
            continue;
          }
          try {
            const plaintext = safeStorage.decryptString(Buffer.from(encrypted, "base64"));
            const parsed: unknown = JSON.parse(plaintext);
            if (!isValidPersistedRevocation(parsed)) {
              hadCorruptEntry = true;
              continue;
            }
            if (revocations.length < MAX_AUTH_REVOCATIONS) {
              revocations.push({ key: parsed.key, match: parsed.match });
            }
          } catch {
            hadCorruptEntry = true;
          }
        }
      } else if (persisted.revocations !== undefined) {
        hadCorruptEntry = true;
      }
      const removedRevokedEntries = deleteRevokedEntries();
      if (hadCorruptEntry || removedRevokedEntries) {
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
      const raw = memory.get(key) ?? null;
      if (raw !== null) {
        const outcome = evaluateRevocationsForKey(key, raw, readParentRaw(key));
        if (outcome === "removed") {
          memory.delete(key);
          if (encryptedMode) {
            try {
              persist();
            } catch {
              // The revoked session is still hidden from readers even if persist fails.
            }
          }
          return null;
        }
      }
      return raw;
    },
    setItem(key, value) {
      validateAuthStorageKey(key);
      validateAuthStorageValue(value);
      const outcome = evaluateRevocationsForKey(key, value, readParentRaw(key));
      if (outcome === "removed") {
        // A revoked session identity is never accepted back into storage (late canceled
        // login write), even while the original slot is absent.
        return;
      }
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
    registerSessionRevocation(key, match) {
      validateAuthSessionStorageKey(key);
      if (!hasAuthSessionRemovalCriteria(match)) {
        throw new RangeError("Session revocation match criteria required");
      }
      const record: SessionRevocationRecord = { key, match };
      const alreadyRegistered = revocations.some(
        (existing) =>
          existing.key === key && JSON.stringify(existing.match) === JSON.stringify(match),
      );
      if (!alreadyRegistered) {
        if (revocations.length >= MAX_AUTH_REVOCATIONS) {
          revocations.shift();
        }
        revocations.push(record);
      }
      if (encryptedMode) {
        persist();
      }
      const raw = memory.get(key) ?? null;
      const outcome = evaluateAuthStorageRemovalWithParent(key, raw, readParentRaw(key), match);
      if (outcome === "removed") {
        memory.delete(key);
        if (encryptedMode) {
          try {
            persist();
          } catch {
            // The revocation remains effective in memory and is hidden from readers.
          }
        }
        return { removed: true, outcome } as const;
      }
      return { removed: false, outcome } as const;
    },
    clear() {
      memory.clear();
      revocations = [];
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
