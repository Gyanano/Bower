import fs from "node:fs";
import path from "node:path";
import {
  AsyncMutex,
  assertCanonicalPathInside,
  assertCredentialsOutsideVault,
  EncryptedFileSecretStore,
  normalizePathForComparison,
  readJsonFile,
  resolveCanonicalPath,
  type SecretCipher,
  writeJsonAtomic,
} from "@bower/core";
import { type AiProviderId, AiProviderIdSchema, BowerError } from "@bower/shared";
import { safeStorage } from "electron";
import { z } from "zod";

const ORIGIN_BINDING_LOCKS = new Map<string, AsyncMutex>();

function getOriginBindingLock(filePath: string): AsyncMutex {
  const key = normalizePathForComparison(resolveCanonicalPath(filePath));
  let mutex = ORIGIN_BINDING_LOCKS.get(key);
  if (!mutex) {
    mutex = new AsyncMutex();
    ORIGIN_BINDING_LOCKS.set(key, mutex);
  }
  return mutex;
}

const EncryptedOriginBindingEntrySchema = z.strictObject({
  encryptedOriginBase64: z.string().min(1),
  updatedAt: z.string().min(1),
});

const EncryptedOriginBindingFileSchema = z.strictObject({
  schemaVersion: z.literal(1),
  entries: z.record(z.string(), EncryptedOriginBindingEntrySchema),
});

type EncryptedOriginBindingFile = z.infer<typeof EncryptedOriginBindingFileSchema>;

/**
 * Adapts Electron `safeStorage` (DPAPI on Windows, Keychain on macOS) to `SecretCipher`.
 */
export class ElectronSafeStorageCipher implements SecretCipher {
  isAvailable(): boolean {
    return safeStorage.isEncryptionAvailable();
  }

  encrypt(plaintext: string): string {
    if (!this.isAvailable()) {
      throw new BowerError("SECRET_STORE_UNAVAILABLE", "OS safeStorage is unavailable");
    }
    return safeStorage.encryptString(plaintext).toString("base64");
  }

  decrypt(ciphertext: string): string {
    if (!this.isAvailable()) {
      throw new BowerError("SECRET_STORE_UNAVAILABLE", "OS safeStorage is unavailable");
    }
    return safeStorage.decryptString(Buffer.from(ciphertext, "base64"));
  }
}

/**
 * Stores encrypted AI endpoint origin bindings (`ai-key-bindings.enc.json`) outside the Vault
 * so changing an OpenAI-compatible `baseUrl` to a new origin blocks reuse of the previous key.
 */
export class AiKeyOriginBindingStore {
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
      path.join(this.credentialsDir, "ai-key-bindings.enc.json"),
    );
    this.cipher = options.cipher;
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

  private async loadPayload(): Promise<EncryptedOriginBindingFile> {
    this.assertOutsideGuard();
    const canonicalFilePath = assertCanonicalPathInside(this.credentialsDir, this.filePath);
    if (!fs.existsSync(canonicalFilePath)) {
      return { schemaVersion: 1, entries: {} };
    }
    const raw = await readJsonFile(canonicalFilePath);
    const parsed = EncryptedOriginBindingFileSchema.safeParse(raw);
    if (!parsed.success) {
      throw new BowerError(
        "SECRET_STORE_UNAVAILABLE",
        "Encrypted AI origin binding file is invalid",
      );
    }
    return parsed.data;
  }

  async getBoundOrigin(provider: AiProviderId): Promise<string | null> {
    const safeProvider = AiProviderIdSchema.parse(provider);
    return getOriginBindingLock(this.filePath).runExclusive(async () => {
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
      return this.cipher.decrypt(entry.encryptedOriginBase64);
    });
  }

  async setBoundOrigin(provider: AiProviderId, origin: string): Promise<void> {
    const safeProvider = AiProviderIdSchema.parse(provider);
    const normalizedOrigin = new URL(origin).origin;
    await getOriginBindingLock(this.filePath).runExclusive(async () => {
      this.assertOutsideGuard();
      if (!this.cipher.isAvailable()) {
        throw new BowerError(
          "SECRET_STORE_UNAVAILABLE",
          "OS secret encryption is unavailable in this environment",
        );
      }
      const payload = await this.loadPayload();
      const encryptedOriginBase64 = await this.cipher.encrypt(normalizedOrigin);
      const nextEntries: EncryptedOriginBindingFile["entries"] = {
        ...payload.entries,
        [safeProvider]: {
          encryptedOriginBase64,
          updatedAt: new Date().toISOString(),
        },
      };
      await writeJsonAtomic(
        this.filePath,
        {
          schemaVersion: 1,
          entries: nextEntries,
        } satisfies EncryptedOriginBindingFile,
        { rootDir: this.credentialsDir },
      );
    });
  }

  async deleteBoundOrigin(provider: AiProviderId): Promise<void> {
    const safeProvider = AiProviderIdSchema.parse(provider);
    await getOriginBindingLock(this.filePath).runExclusive(async () => {
      const payload = await this.loadPayload();
      if (!payload.entries[safeProvider]) {
        return;
      }
      const nextEntries = { ...payload.entries };
      delete nextEntries[safeProvider];
      await writeJsonAtomic(
        this.filePath,
        {
          schemaVersion: 1,
          entries: nextEntries,
        } satisfies EncryptedOriginBindingFile,
        { rootDir: this.credentialsDir },
      );
    });
  }
}

export function createElectronSecretStore(
  userDataDir: string,
  vaultDirToGuard?: string,
): EncryptedFileSecretStore {
  return new EncryptedFileSecretStore({
    credentialsDir: path.join(userDataDir, "credentials"),
    cipher: new ElectronSafeStorageCipher(),
    guardVaultDir: vaultDirToGuard,
  });
}

export function createElectronAiKeyOriginStore(
  userDataDir: string,
  vaultDirToGuard?: string,
): AiKeyOriginBindingStore {
  return new AiKeyOriginBindingStore({
    credentialsDir: path.join(userDataDir, "credentials"),
    cipher: new ElectronSafeStorageCipher(),
    guardVaultDir: vaultDirToGuard,
  });
}
