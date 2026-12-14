import fs from "node:fs";
import path from "node:path";
import {
  AI_PROVIDER_IDS,
  type AiKeyStatus,
  type AiProviderId,
  AiProviderIdSchema,
  BowerError,
} from "@bower/shared";
import { z } from "zod";
import { GEMINI_ALLOWED_ORIGIN } from "./ai/url-guard.js";
import { AsyncMutex } from "./async-mutex.js";
import { readJsonFile, writeJsonAtomic } from "./atomic-fs.js";
import { assertCredentialsOutsideVault } from "./cache-paths.js";
import {
  assertCanonicalPathInside,
  normalizePathForComparison,
  resolveCanonicalPath,
} from "./path-boundary.js";

const SECRET_FILE_LOCKS = new Map<string, AsyncMutex>();

function getSecretFileLock(filePath: string): AsyncMutex {
  const key = normalizePathForComparison(resolveCanonicalPath(filePath));
  let mutex = SECRET_FILE_LOCKS.get(key);
  if (!mutex) {
    mutex = new AsyncMutex();
    SECRET_FILE_LOCKS.set(key, mutex);
  }
  return mutex;
}

export interface SecretCipher {
  isAvailable(): boolean;
  encrypt(plaintext: string): string | Promise<string>;
  decrypt(ciphertext: string): string | Promise<string>;
}

export const AiCredentialRecordSchema = z.strictObject({
  version: z.literal(2),
  apiKey: z.string().trim().min(1).max(512),
  boundOrigin: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type AiCredentialRecord = z.infer<typeof AiCredentialRecordSchema>;

export interface SetAiApiKeyOptions {
  boundOrigin?: string;
}

export interface SecretStoreTestHooks {
  beforeWriteAtomic?: (info: { provider: AiProviderId; filePath: string }) => Promise<void> | void;
}

export interface SecretStore {
  getAiKeyStatus(provider: AiProviderId): Promise<AiKeyStatus>;
  setAiApiKey(
    provider: AiProviderId,
    apiKey: string,
    options?: SetAiApiKeyOptions,
  ): Promise<AiKeyStatus>;
  deleteAiApiKey(provider: AiProviderId): Promise<AiKeyStatus>;
  getAiApiKeyForInternalUse(provider: AiProviderId): Promise<string | null>;
  getAiCredentialForInternalUse(provider: AiProviderId): Promise<AiCredentialRecord | null>;
}

function normalizeBoundOriginInput(
  provider: AiProviderId,
  rawBoundOrigin?: string,
): string | undefined {
  if (provider === "gemini") {
    if (rawBoundOrigin !== undefined) {
      let parsedOrigin: string;
      try {
        parsedOrigin = new URL(rawBoundOrigin.trim()).origin;
      } catch {
        throw new BowerError("VALIDATION_ERROR", "Malformed boundOrigin for Gemini", {
          boundOrigin: rawBoundOrigin,
        });
      }
      if (parsedOrigin !== GEMINI_ALLOWED_ORIGIN) {
        throw new BowerError(
          "EXTERNAL_URL_BLOCKED",
          `Gemini boundOrigin must be ${GEMINI_ALLOWED_ORIGIN}, got ${parsedOrigin}`,
          { origin: parsedOrigin, expectedOrigin: GEMINI_ALLOWED_ORIGIN },
        );
      }
    }
    return GEMINI_ALLOWED_ORIGIN;
  }

  if (rawBoundOrigin === undefined) {
    return undefined;
  }
  try {
    const parsed = new URL(rawBoundOrigin.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("Unsupported protocol");
    }
    return parsed.origin;
  } catch {
    throw new BowerError("VALIDATION_ERROR", `Invalid boundOrigin for ${provider}`, {
      provider,
      boundOrigin: rawBoundOrigin,
    });
  }
}

const StoredUnboundCredentialSchema = z.strictObject({
  version: z.literal(2),
  apiKey: z.string().trim().min(1).max(512),
  updatedAt: z.string().min(1),
});

function parseStoredSecretValue(rawDecrypted: string): {
  apiKey: string;
  record: AiCredentialRecord | null;
} {
  try {
    const parsedJson = JSON.parse(rawDecrypted) as unknown;
    const bound = AiCredentialRecordSchema.safeParse(parsedJson);
    if (bound.success) {
      const normalized = new URL(bound.data.boundOrigin).origin;
      if (normalized === bound.data.boundOrigin) {
        return { apiKey: bound.data.apiKey, record: bound.data };
      }
    }
    const unbound = StoredUnboundCredentialSchema.safeParse(parsedJson);
    if (unbound.success) {
      return { apiKey: unbound.data.apiKey, record: null };
    }
  } catch {
    // Legacy plaintext secret string stored before v2 envelope; treated as unbound (fail-closed).
  }
  return { apiKey: rawDecrypted, record: null };
}

function buildKeyHint(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length >= 8) {
    return `${trimmed.slice(0, 3)}••••${trimmed.slice(-4)}`;
  }
  return "••••";
}

function assertSupportedProvider(provider: AiProviderId): AiProviderId {
  return AiProviderIdSchema.parse(provider);
}

const CoreSetAiApiKeySchema = z.strictObject({
  provider: AiProviderIdSchema,
  apiKey: z.string().trim().min(1).max(512),
});

/**
 * Ephemeral in-memory secret store intended for unit and integration tests.
 */
export class InMemorySecretStore implements SecretStore {
  private readonly store = new Map<
    AiProviderId,
    { apiKey: string; boundOrigin?: string; updatedAt: string; keyHint: string }
  >();

  async getAiKeyStatus(provider: AiProviderId): Promise<AiKeyStatus> {
    const safeProvider = assertSupportedProvider(provider);
    const entry = this.store.get(safeProvider);
    return {
      provider: safeProvider,
      configured: entry !== undefined,
      updatedAt: entry?.updatedAt ?? null,
      keyHint: entry?.keyHint ?? null,
    };
  }

  async setAiApiKey(
    provider: AiProviderId,
    apiKey: string,
    options?: SetAiApiKeyOptions,
  ): Promise<AiKeyStatus> {
    const parsed = CoreSetAiApiKeySchema.parse({ provider, apiKey });
    const boundOrigin = normalizeBoundOriginInput(parsed.provider, options?.boundOrigin);
    const updatedAt = new Date().toISOString();
    const keyHint = buildKeyHint(parsed.apiKey);
    this.store.set(parsed.provider, {
      apiKey: parsed.apiKey,
      boundOrigin,
      updatedAt,
      keyHint,
    });
    return {
      provider: parsed.provider,
      configured: true,
      updatedAt,
      keyHint,
    };
  }

  async deleteAiApiKey(provider: AiProviderId): Promise<AiKeyStatus> {
    const safeProvider = assertSupportedProvider(provider);
    this.store.delete(safeProvider);
    return {
      provider: safeProvider,
      configured: false,
      updatedAt: null,
      keyHint: null,
    };
  }

  async getAiApiKeyForInternalUse(provider: AiProviderId): Promise<string | null> {
    const safeProvider = assertSupportedProvider(provider);
    return this.store.get(safeProvider)?.apiKey ?? null;
  }

  async getAiCredentialForInternalUse(provider: AiProviderId): Promise<AiCredentialRecord | null> {
    const safeProvider = assertSupportedProvider(provider);
    const entry = this.store.get(safeProvider);
    if (!entry) {
      return null;
    }
    if (!entry.boundOrigin) {
      throw new BowerError(
        "AI_ENDPOINT_ORIGIN_CHANGED",
        `Stored API key for "${safeProvider}" is missing a bound endpoint origin; re-save API key`,
        { provider: safeProvider, missingBoundOrigin: true },
      );
    }
    return {
      version: 2,
      apiKey: entry.apiKey,
      boundOrigin: entry.boundOrigin,
      updatedAt: entry.updatedAt,
    };
  }
}

const EncryptedEntrySchema = z.strictObject({
  encryptedBase64: z.string().min(1),
  updatedAt: z.string().min(1),
  keyHint: z.string().min(1),
});

const EncryptedFileSchema = z.strictObject({
  schemaVersion: z.literal(1),
  entries: z.record(z.string(), EncryptedEntrySchema),
});

type EncryptedFilePayload = z.infer<typeof EncryptedFileSchema>;

/**
 * Stores encrypted AI credentials strictly outside the Vault directory.
 */
export class EncryptedFileSecretStore implements SecretStore {
  readonly credentialsDir: string;
  readonly filePath: string;
  private readonly cipher: SecretCipher;
  private readonly testHooks?: SecretStoreTestHooks;
  private guardVaultDir: string | null;

  constructor(options: {
    credentialsDir: string;
    cipher: SecretCipher;
    guardVaultDir?: string;
    testHooks?: SecretStoreTestHooks;
  }) {
    this.credentialsDir = resolveCanonicalPath(options.credentialsDir);
    this.filePath = assertCanonicalPathInside(
      this.credentialsDir,
      path.join(this.credentialsDir, "ai-keys.enc.json"),
    );
    this.cipher = options.cipher;
    this.testHooks = options.testHooks;
    this.guardVaultDir = options.guardVaultDir ? resolveCanonicalPath(options.guardVaultDir) : null;

    if (this.guardVaultDir) {
      assertCredentialsOutsideVault(this.guardVaultDir, this.credentialsDir);
    }
  }

  prepareVaultDirGuard(vaultDir: string | null): () => void {
    const nextGuard = vaultDir ? resolveCanonicalPath(vaultDir) : null;
    if (nextGuard) {
      assertCredentialsOutsideVault(nextGuard, this.credentialsDir);
    }
    return () => {
      this.guardVaultDir = nextGuard;
    };
  }

  setVaultDirGuard(vaultDir: string | null): void {
    this.prepareVaultDirGuard(vaultDir)();
  }

  getVaultDirGuard(): string | null {
    return this.guardVaultDir;
  }

  private assertOutsideGuard(): void {
    assertCanonicalPathInside(this.credentialsDir, this.filePath);
    if (this.guardVaultDir) {
      assertCredentialsOutsideVault(this.guardVaultDir, this.credentialsDir);
    }
  }

  private async loadPayload(): Promise<EncryptedFilePayload> {
    this.assertOutsideGuard();
    const canonicalFilePath = assertCanonicalPathInside(this.credentialsDir, this.filePath);
    if (!fs.existsSync(canonicalFilePath)) {
      return { schemaVersion: 1, entries: {} };
    }
    const raw = await readJsonFile(canonicalFilePath);
    const parsed = EncryptedFileSchema.safeParse(raw);
    if (!parsed.success) {
      throw new BowerError("SECRET_STORE_UNAVAILABLE", "Encrypted credentials file is invalid");
    }
    return parsed.data;
  }

  async getAiKeyStatus(provider: AiProviderId): Promise<AiKeyStatus> {
    const safeProvider = assertSupportedProvider(provider);
    return getSecretFileLock(this.filePath).runExclusive(async () => {
      const payload = await this.loadPayload();
      const entry = payload.entries[safeProvider];
      return {
        provider: safeProvider,
        configured: entry !== undefined,
        updatedAt: entry?.updatedAt ?? null,
        keyHint: entry?.keyHint ?? null,
      };
    });
  }

  async setAiApiKey(
    provider: AiProviderId,
    apiKey: string,
    options?: SetAiApiKeyOptions,
  ): Promise<AiKeyStatus> {
    const parsed = CoreSetAiApiKeySchema.parse({ provider, apiKey });
    const boundOrigin = normalizeBoundOriginInput(parsed.provider, options?.boundOrigin);
    return getSecretFileLock(this.filePath).runExclusive(async () => {
      this.assertOutsideGuard();
      if (!this.cipher.isAvailable()) {
        throw new BowerError(
          "SECRET_STORE_UNAVAILABLE",
          "OS secret encryption is unavailable in this environment",
        );
      }
      const updatedAt = new Date().toISOString();
      const keyHint = buildKeyHint(parsed.apiKey);
      const plaintextPayload = boundOrigin
        ? JSON.stringify({
            version: 2,
            apiKey: parsed.apiKey,
            boundOrigin,
            updatedAt,
          } satisfies AiCredentialRecord)
        : JSON.stringify({
            version: 2,
            apiKey: parsed.apiKey,
            updatedAt,
          });
      const encryptedBase64 = await this.cipher.encrypt(plaintextPayload);
      const payload = await this.loadPayload();

      const nextEntries: EncryptedFilePayload["entries"] = {};
      for (const id of AI_PROVIDER_IDS) {
        if (id === parsed.provider) {
          nextEntries[id] = { encryptedBase64, updatedAt, keyHint };
        } else if (payload.entries[id]) {
          nextEntries[id] = payload.entries[id];
        }
      }

      await this.testHooks?.beforeWriteAtomic?.({
        provider: parsed.provider,
        filePath: this.filePath,
      });

      await writeJsonAtomic(
        this.filePath,
        {
          schemaVersion: 1,
          entries: nextEntries,
        } satisfies EncryptedFilePayload,
        { rootDir: this.credentialsDir },
      );

      return {
        provider: parsed.provider,
        configured: true,
        updatedAt,
        keyHint,
      };
    });
  }

  async deleteAiApiKey(provider: AiProviderId): Promise<AiKeyStatus> {
    const safeProvider = assertSupportedProvider(provider);
    return getSecretFileLock(this.filePath).runExclusive(async () => {
      const payload = await this.loadPayload();
      if (payload.entries[safeProvider]) {
        const nextEntries = { ...payload.entries };
        delete nextEntries[safeProvider];
        await writeJsonAtomic(
          this.filePath,
          {
            schemaVersion: 1,
            entries: nextEntries,
          } satisfies EncryptedFilePayload,
          { rootDir: this.credentialsDir },
        );
      }
      return {
        provider: safeProvider,
        configured: false,
        updatedAt: null,
        keyHint: null,
      };
    });
  }

  async getAiApiKeyForInternalUse(provider: AiProviderId): Promise<string | null> {
    const safeProvider = assertSupportedProvider(provider);
    return getSecretFileLock(this.filePath).runExclusive(async () => {
      const payload = await this.loadPayload();
      const entry = payload.entries[safeProvider];
      if (!entry) {
        return null;
      }
      if (!this.cipher.isAvailable()) {
        throw new BowerError(
          "SECRET_STORE_UNAVAILABLE",
          "OS secret decryption is unavailable in this environment",
        );
      }
      const decrypted = await this.cipher.decrypt(entry.encryptedBase64);
      return parseStoredSecretValue(decrypted).apiKey;
    });
  }

  async getAiCredentialForInternalUse(provider: AiProviderId): Promise<AiCredentialRecord | null> {
    const safeProvider = assertSupportedProvider(provider);
    return getSecretFileLock(this.filePath).runExclusive(async () => {
      const payload = await this.loadPayload();
      const entry = payload.entries[safeProvider];
      if (!entry) {
        return null;
      }
      if (!this.cipher.isAvailable()) {
        throw new BowerError(
          "SECRET_STORE_UNAVAILABLE",
          "OS secret decryption is unavailable in this environment",
        );
      }
      const decrypted = await this.cipher.decrypt(entry.encryptedBase64);
      const parsed = parseStoredSecretValue(decrypted);
      if (!parsed.record) {
        throw new BowerError(
          "AI_ENDPOINT_ORIGIN_CHANGED",
          `Stored API key for "${safeProvider}" is missing a bound endpoint origin; re-save API key`,
          { provider: safeProvider, missingBoundOrigin: true },
        );
      }
      if (safeProvider === "gemini" && parsed.record.boundOrigin !== GEMINI_ALLOWED_ORIGIN) {
        throw new BowerError(
          "AI_ENDPOINT_ORIGIN_CHANGED",
          `Stored Gemini key origin mismatch: expected ${GEMINI_ALLOWED_ORIGIN}`,
          {
            provider: safeProvider,
            expectedOrigin: GEMINI_ALLOWED_ORIGIN,
            actualOrigin: parsed.record.boundOrigin,
          },
        );
      }
      return parsed.record;
    });
  }
}
