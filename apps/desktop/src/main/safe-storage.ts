import path from "node:path";
import { EncryptedFileSecretStore, type SecretCipher } from "@bower/core";
import { BowerError } from "@bower/shared";
import { safeStorage } from "electron";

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
