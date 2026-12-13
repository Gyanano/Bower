import fs from "node:fs";
import path from "node:path";
import {
  AI_PROVIDER_IDS,
  type AiKeyStatus,
  type AiProviderId,
  AiProviderIdSchema,
  BowerError,
  SetAiApiKeyInputSchema,
} from "@bower/shared";
import { z } from "zod";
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

export interface SecretStore {
  getAiKeyStatus(provider: AiProviderId): Promise<AiKeyStatus>;
  setAiApiKey(provider: AiProviderId, apiKey: string): Promise<AiKeyStatus>;
  deleteAiApiKey(provider: AiProviderId): Promise<AiKeyStatus>;
  getAiApiKeyForInternalUse(provider: AiProviderId): Promise<string | null>;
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

/**
 * Ephemeral in-memory secret store intended for unit and integration tests.
 */
export class InMemorySecretStore implements SecretStore {
  private readonly store = new Map<
    AiProviderId,
    { apiKey: string; updatedAt: string; keyHint: string }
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

  async setAiApiKey(provider: AiProviderId, apiKey: string): Promise<AiKeyStatus> {
    const parsed = SetAiApiKeyInputSchema.parse({ provider, apiKey });
    const updatedAt = new Date().toISOString();
    const keyHint = buildKeyHint(parsed.apiKey);
    this.store.set(parsed.provider, {
      apiKey: parsed.apiKey,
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
  private guardVaultDir: string | null;

  constructor(options: {
    credentialsDir: string;
    cipher: SecretCipher;
    guardVaultDir?: string;
  }) {
    this.credentialsDir = resolveCanonicalPath(options.credentialsDir);
    this.filePath = assertCanonicalPathInside(
      this.credentialsDir,
      path.join(this.credentialsDir, "ai-keys.enc.json"),
    );
    this.cipher = options.cipher;
    this.guardVaultDir = options.guardVaultDir ? resolveCanonicalPath(options.guardVaultDir) : null;

    if (this.guardVaultDir) {
      assertCredentialsOutsideVault(this.guardVaultDir, this.credentialsDir);
    }
  }

  setVaultDirGuard(vaultDir: string | null): void {
    const nextGuard = vaultDir ? resolveCanonicalPath(vaultDir) : null;
    if (nextGuard) {
      assertCredentialsOutsideVault(nextGuard, this.credentialsDir);
    }
    this.guardVaultDir = nextGuard;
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

  async setAiApiKey(provider: AiProviderId, apiKey: string): Promise<AiKeyStatus> {
    const parsed = SetAiApiKeyInputSchema.parse({ provider, apiKey });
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
      const encryptedBase64 = await this.cipher.encrypt(parsed.apiKey);
      const payload = await this.loadPayload();

      const nextEntries: EncryptedFilePayload["entries"] = {};
      for (const id of AI_PROVIDER_IDS) {
        if (id === parsed.provider) {
          nextEntries[id] = { encryptedBase64, updatedAt, keyHint };
        } else if (payload.entries[id]) {
          nextEntries[id] = payload.entries[id];
        }
      }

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
      return this.cipher.decrypt(entry.encryptedBase64);
    });
  }
}
