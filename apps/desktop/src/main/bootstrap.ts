import path from "node:path";
import {
  type EncryptedFileSecretStore,
  resolveCanonicalPath,
  type StarterDemoImagesMap,
  type VaultManager,
} from "@bower/core";
import { BowerError, type BowerErrorCode, type VaultStartupState } from "@bower/shared";

export interface StartupVaultError {
  vaultDir: string;
  code: BowerErrorCode;
  message: string;
}

/**
 * Holds main-process cold-start Vault bootstrap outcome so the renderer can recover
 * when the default Vault fails validation (e.g. VAULT_CONFLICT_DETECTED).
 */
export class DesktopStartupState {
  private startupError: StartupVaultError | null = null;

  setError(error: StartupVaultError): void {
    this.startupError = error;
  }

  clearError(): void {
    this.startupError = null;
  }

  getError(): StartupVaultError | null {
    return this.startupError;
  }

  getState(vaultManager: VaultManager): VaultStartupState {
    const status = vaultManager.getStatus();
    if (status.isOpen) {
      return {
        status: "ready",
        vault: status,
      };
    }
    if (this.startupError) {
      return {
        status: "error",
        vaultDir: this.startupError.vaultDir,
        code: this.startupError.code,
        message: this.startupError.message,
      };
    }
    return {
      status: "error",
      vaultDir: "",
      code: "VAULT_NOT_OPEN",
      message: "No Vault is currently open",
    };
  }
}

function safeResolveVaultDir(vaultDir: string): string {
  try {
    return resolveCanonicalPath(vaultDir);
  } catch {
    return path.resolve(vaultDir);
  }
}

/**
 * Initializes the OS secret-store guard against `defaultVaultDir` and attempts to open it
 * without letting startup Vault errors crash main-process window creation.
 */
export async function bootstrapDesktopVault(deps: {
  vaultManager: VaultManager;
  secretStore: EncryptedFileSecretStore;
  startupState: DesktopStartupState;
  defaultVaultDir: string;
  name?: string;
  forbiddenDirs?: readonly string[];
  validateVaultDir?: (canonicalVaultDir: string) => void;
  seedStarterDemo?: boolean;
  deferStarterDemo?: boolean;
  demoImages?: StarterDemoImagesMap;
  onVaultCommitted?: (committedVaultDir: string) => void;
}): Promise<VaultStartupState> {
  const { vaultManager, secretStore, startupState, defaultVaultDir, name = "Bower Vault" } = deps;
  const recordedVaultDir = safeResolveVaultDir(defaultVaultDir);

  try {
    // Establish credential boundary protection against defaultVaultDir BEFORE opening or
    // touching any Vault files; never clear or relax this guard on open failure.
    secretStore.setVaultDirGuard(defaultVaultDir);
    const status = await vaultManager.open(defaultVaultDir, {
      createIfMissing: true,
      name,
      credentialsDir: secretStore.credentialsDir,
      forbiddenDirs: deps.forbiddenDirs,
      validateVaultDir: deps.validateVaultDir,
      seedStarterDemo: deps.seedStarterDemo ?? true,
      deferStarterDemo: deps.deferStarterDemo ?? false,
      demoImages: deps.demoImages,
      onBeforeCommit: (candidateVaultDir) => {
        const applySecretGuard = secretStore.prepareVaultDirGuard(candidateVaultDir);
        return () => {
          applySecretGuard();
          try {
            deps.onVaultCommitted?.(candidateVaultDir);
          } catch {
            // Auxiliary guard callbacks must not fail an already committed Vault open.
          }
        };
      },
    });
    startupState.clearError();
    return {
      status: "ready",
      vault: status,
    };
  } catch (err) {
    const bowerErr = BowerError.isBowerError(err)
      ? err
      : BowerError.fromUnknown(err, "VAULT_INVALID");
    startupState.setError({
      vaultDir: recordedVaultDir,
      code: bowerErr.code,
      message: bowerErr.message,
    });
    return {
      status: "error",
      vaultDir: recordedVaultDir,
      code: bowerErr.code,
      message: bowerErr.message,
    };
  }
}
