import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  AsyncMutex,
  assertCanonicalPathInside,
  assertCredentialsOutsideVault,
  normalizePathForComparison,
  readJsonFile,
  resolveCanonicalPath,
  type SecretCipher,
  writeJsonAtomic,
} from "@bower/core";
import { BowerError, IsoDateTimeSchema } from "@bower/shared";
import { z } from "zod";
import { ElectronSafeStorageCipher } from "./safe-storage.js";

const BRIDGE_SECRET_REGEX = /^[A-Za-z0-9_-]{16,128}$/;

const BRIDGE_CREDENTIAL_LOCKS = new Map<string, AsyncMutex>();

function getBridgeCredentialLock(filePath: string): AsyncMutex {
  const key = normalizePathForComparison(resolveCanonicalPath(filePath));
  let mutex = BRIDGE_CREDENTIAL_LOCKS.get(key);
  if (!mutex) {
    mutex = new AsyncMutex();
    BRIDGE_CREDENTIAL_LOCKS.set(key, mutex);
  }
  return mutex;
}

const EncryptedBridgeTokenFileSchema = z.strictObject({
  schemaVersion: z.literal(1),
  serverId: z.uuid(),
  encryptedPayloadBase64: z.string().min(1),
  rotatedAt: IsoDateTimeSchema,
});
type EncryptedBridgeTokenFile = z.infer<typeof EncryptedBridgeTokenFileSchema>;

const DecryptedBridgeTokenPayloadSchema = z.strictObject({
  serverId: z.uuid(),
  bridgeSecret: z.string().regex(BRIDGE_SECRET_REGEX),
});

export interface BridgeCredentials {
  serverId: string;
  bridgeSecret: string;
  rotatedAt: string;
}

function generateBridgeSecret(): string {
  return crypto.randomBytes(32).toString("base64url");
}

/**
 * Manages the desktop extension-bridge trust anchor (`serverId` + 32-byte `bridgeSecret`)
 * encrypted via OS `safeStorage` at `<userData>/credentials/bridge-token.enc.json`.
 */
export class BridgeCredentialsStore {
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
      path.join(this.credentialsDir, "bridge-token.enc.json"),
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

  private async readExistingFileUnlocked(): Promise<EncryptedBridgeTokenFile | null> {
    this.assertOutsideGuard();
    const canonicalFilePath = assertCanonicalPathInside(this.credentialsDir, this.filePath);
    if (!fs.existsSync(canonicalFilePath)) {
      return null;
    }
    const raw = await readJsonFile(canonicalFilePath);
    const parsed = EncryptedBridgeTokenFileSchema.safeParse(raw);
    if (!parsed.success) {
      throw new BowerError("SECRET_STORE_UNAVAILABLE", "Encrypted bridge token file is invalid");
    }
    return parsed.data;
  }

  private async writeCredentialsUnlocked(params: {
    serverId: string;
    bridgeSecret: string;
    rotatedAt: string;
  }): Promise<BridgeCredentials> {
    this.assertOutsideGuard();
    if (!this.cipher.isAvailable()) {
      throw new BowerError(
        "SECRET_STORE_UNAVAILABLE",
        "OS secret encryption is unavailable in this environment",
      );
    }

    const secretPayload = DecryptedBridgeTokenPayloadSchema.parse({
      serverId: params.serverId,
      bridgeSecret: params.bridgeSecret,
    });
    const encryptedPayloadBase64 = await this.cipher.encrypt(JSON.stringify(secretPayload));
    const filePayload: EncryptedBridgeTokenFile = {
      schemaVersion: 1,
      serverId: params.serverId,
      encryptedPayloadBase64,
      rotatedAt: params.rotatedAt,
    };

    await writeJsonAtomic(this.filePath, filePayload, { rootDir: this.credentialsDir });
    return {
      serverId: params.serverId,
      bridgeSecret: params.bridgeSecret,
      rotatedAt: params.rotatedAt,
    };
  }

  async loadOrCreate(): Promise<BridgeCredentials> {
    return getBridgeCredentialLock(this.filePath).runExclusive(async () => {
      const existing = await this.readExistingFileUnlocked();
      if (!existing) {
        return this.writeCredentialsUnlocked({
          serverId: crypto.randomUUID(),
          bridgeSecret: generateBridgeSecret(),
          rotatedAt: new Date().toISOString(),
        });
      }

      if (!this.cipher.isAvailable()) {
        throw new BowerError(
          "SECRET_STORE_UNAVAILABLE",
          "OS secret decryption is unavailable in this environment",
        );
      }

      let decryptedRaw: string;
      try {
        decryptedRaw = await this.cipher.decrypt(existing.encryptedPayloadBase64);
      } catch (err) {
        throw new BowerError("SECRET_STORE_UNAVAILABLE", "Failed to decrypt bridge credentials", {
          cause: err instanceof Error ? err.message : String(err),
        });
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(decryptedRaw);
      } catch {
        throw new BowerError(
          "SECRET_STORE_UNAVAILABLE",
          "Decrypted bridge credentials are corrupt",
        );
      }

      const parsed = DecryptedBridgeTokenPayloadSchema.safeParse(parsedJson);
      if (!parsed.success || parsed.data.serverId !== existing.serverId) {
        throw new BowerError(
          "SECRET_STORE_UNAVAILABLE",
          "Decrypted bridge credentials failed integrity check",
        );
      }

      return {
        serverId: parsed.data.serverId,
        bridgeSecret: parsed.data.bridgeSecret,
        rotatedAt: existing.rotatedAt,
      };
    });
  }

  async rotate(): Promise<BridgeCredentials> {
    return getBridgeCredentialLock(this.filePath).runExclusive(async () => {
      const existing = await this.readExistingFileUnlocked();
      const serverId = existing?.serverId ?? crypto.randomUUID();
      return this.writeCredentialsUnlocked({
        serverId,
        bridgeSecret: generateBridgeSecret(),
        rotatedAt: new Date().toISOString(),
      });
    });
  }

  async restore(credentials: BridgeCredentials): Promise<BridgeCredentials> {
    return getBridgeCredentialLock(this.filePath).runExclusive(async () =>
      this.writeCredentialsUnlocked({
        serverId: credentials.serverId,
        bridgeSecret: credentials.bridgeSecret,
        rotatedAt: credentials.rotatedAt,
      }),
    );
  }
}

export function createElectronBridgeCredentialsStore(
  userDataDir: string,
  vaultDirToGuard?: string,
): BridgeCredentialsStore {
  return new BridgeCredentialsStore({
    credentialsDir: path.join(userDataDir, "credentials"),
    cipher: new ElectronSafeStorageCipher(),
    guardVaultDir: vaultDirToGuard,
  });
}
