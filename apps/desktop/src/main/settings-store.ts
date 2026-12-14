import fs from "node:fs";
import path from "node:path";
import {
  AsyncMutex,
  assertCanonicalPathInside,
  assertCredentialsOutsideVault,
  assertSafeOpenAiCompatibleEndpoint,
  normalizePathForComparison,
  readJsonFile,
  resolveCanonicalPath,
  writeJsonAtomic,
} from "@bower/core";
import {
  type AiSettings,
  AiSettingsSchema,
  type AppThemePreference,
  AppThemePreferenceSchema,
  BowerError,
  IsoDateTimeSchema,
  type UpdateAiSettingsInput,
  UpdateAiSettingsInputSchema,
} from "@bower/shared";
import { z } from "zod";

export const DEFAULT_BRIDGE_PORT = 19471;

const SETTINGS_FILE_LOCKS = new Map<string, AsyncMutex>();

function getSettingsFileLock(filePath: string): AsyncMutex {
  const key = normalizePathForComparison(resolveCanonicalPath(filePath));
  let mutex = SETTINGS_FILE_LOCKS.get(key);
  if (!mutex) {
    mutex = new AsyncMutex();
    SETTINGS_FILE_LOCKS.set(key, mutex);
  }
  return mutex;
}

export const AppSettingsSchema = z.strictObject({
  schemaVersion: z.literal(1).default(1),
  bridgePort: z.number().int().min(1024).max(65535).default(DEFAULT_BRIDGE_PORT),
  pairedExtensionOrigin: z.string().min(1).optional(),
  pairedAt: IsoDateTimeSchema.optional(),
  theme: AppThemePreferenceSchema.default("light"),
  ai: AiSettingsSchema.default({
    activeProvider: "gemini",
    openaiCompatible: {
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4.1-mini",
      allowLocalLoopback: false,
    },
    gemini: {
      model: "gemini-2.5-flash",
    },
  }),
});
export type AppSettings = z.infer<typeof AppSettingsSchema>;

export interface PairingInfo {
  pairedExtensionOrigin?: string;
  pairedAt?: string;
}

/**
 * Atomically persists non-secret device-level settings in `<userData>/settings.json`,
 * strictly isolated outside the Vault directory.
 */
export class AppSettingsStore {
  readonly userDataDir: string;
  readonly filePath: string;
  private guardVaultDir: string | null;

  constructor(userDataDir: string, vaultDirToGuard?: string) {
    this.userDataDir = resolveCanonicalPath(userDataDir);
    this.filePath = assertCanonicalPathInside(
      this.userDataDir,
      path.join(this.userDataDir, "settings.json"),
    );
    this.guardVaultDir = vaultDirToGuard ? resolveCanonicalPath(vaultDirToGuard) : null;
    if (this.guardVaultDir) {
      assertCredentialsOutsideVault(this.guardVaultDir, this.userDataDir);
    }
  }

  prepareVaultDirGuard(vaultDir: string | null): () => void {
    const nextGuard = vaultDir ? resolveCanonicalPath(vaultDir) : null;
    if (nextGuard) {
      assertCredentialsOutsideVault(nextGuard, this.userDataDir);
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
    assertCanonicalPathInside(this.userDataDir, this.filePath);
    if (this.guardVaultDir) {
      assertCredentialsOutsideVault(this.guardVaultDir, this.userDataDir);
    }
  }

  private async loadUnlocked(): Promise<AppSettings> {
    this.assertOutsideGuard();
    const canonicalFilePath = assertCanonicalPathInside(this.userDataDir, this.filePath);
    if (!fs.existsSync(canonicalFilePath)) {
      return AppSettingsSchema.parse({});
    }
    let raw: unknown;
    try {
      raw = await readJsonFile(canonicalFilePath);
    } catch (err) {
      throw new BowerError("VALIDATION_ERROR", "Failed to read settings.json", {
        cause: err instanceof Error ? err.message : String(err),
      });
    }
    const parsed = AppSettingsSchema.safeParse(raw);
    if (!parsed.success) {
      throw new BowerError("VALIDATION_ERROR", "settings.json failed validation", {
        issues: parsed.error.issues,
      });
    }
    return parsed.data;
  }

  private async saveUnlocked(settings: AppSettings): Promise<AppSettings> {
    this.assertOutsideGuard();
    const validated = AppSettingsSchema.parse(settings);
    await writeJsonAtomic(this.filePath, validated, { rootDir: this.userDataDir });
    return validated;
  }

  async load(): Promise<AppSettings> {
    return getSettingsFileLock(this.filePath).runExclusive(() => this.loadUnlocked());
  }

  async runWithAiConfigLock<T>(
    work: (currentAiSettings: AiSettings) => Promise<T> | T,
  ): Promise<T> {
    return getSettingsFileLock(this.filePath).runExclusive(async () => {
      const current = await this.loadUnlocked();
      return work(current.ai);
    });
  }

  async getAiSettings(): Promise<AiSettings> {
    const settings = await this.load();
    return settings.ai;
  }

  async updateAiSettings(rawInput: UpdateAiSettingsInput): Promise<AiSettings> {
    const input = UpdateAiSettingsInputSchema.parse(rawInput);
    return getSettingsFileLock(this.filePath).runExclusive(async () => {
      const current = await this.loadUnlocked();
      const nextAi = AiSettingsSchema.parse({
        activeProvider: input.activeProvider ?? current.ai.activeProvider,
        openaiCompatible: {
          ...current.ai.openaiCompatible,
          ...input.openaiCompatible,
        },
        gemini: {
          ...current.ai.gemini,
          ...input.gemini,
        },
      });

      assertSafeOpenAiCompatibleEndpoint(nextAi.openaiCompatible.baseUrl, {
        allowLocalLoopback: nextAi.openaiCompatible.allowLocalLoopback,
      });

      const saved = await this.saveUnlocked({
        ...current,
        ai: nextAi,
      });
      return saved.ai;
    });
  }

  async getTheme(): Promise<AppThemePreference> {
    const settings = await this.load();
    return settings.theme;
  }

  async setTheme(rawTheme: AppThemePreference): Promise<AppThemePreference> {
    const theme = AppThemePreferenceSchema.parse(rawTheme);
    return getSettingsFileLock(this.filePath).runExclusive(async () => {
      const current = await this.loadUnlocked();
      const saved = await this.saveUnlocked({
        ...current,
        theme,
      });
      return saved.theme;
    });
  }

  async getBridgePort(): Promise<number> {
    const settings = await this.load();
    return settings.bridgePort;
  }

  async setBridgePort(port: number): Promise<number> {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new BowerError("VALIDATION_ERROR", `Invalid bridge port: ${port}`, { port });
    }
    return getSettingsFileLock(this.filePath).runExclusive(async () => {
      const current = await this.loadUnlocked();
      const saved = await this.saveUnlocked({
        ...current,
        bridgePort: port,
      });
      return saved.bridgePort;
    });
  }

  async getPairingInfo(): Promise<PairingInfo> {
    const settings = await this.load();
    return {
      pairedExtensionOrigin: settings.pairedExtensionOrigin,
      pairedAt: settings.pairedAt,
    };
  }

  async setPairedExtensionOrigin(origin: string | null, pairedAt?: string): Promise<void> {
    await getSettingsFileLock(this.filePath).runExclusive(async () => {
      const current = await this.loadUnlocked();
      if (origin === null) {
        const next: AppSettings = {
          schemaVersion: current.schemaVersion,
          bridgePort: current.bridgePort,
          theme: current.theme,
          ai: current.ai,
        };
        await this.saveUnlocked(next);
        return;
      }

      const trimmedOrigin = origin.trim();
      if (!trimmedOrigin) {
        throw new BowerError("VALIDATION_ERROR", "Paired extension origin cannot be empty");
      }

      const nextPairedAt = pairedAt ?? new Date().toISOString();
      await this.saveUnlocked({
        ...current,
        pairedExtensionOrigin: trimmedOrigin,
        pairedAt: nextPairedAt,
      });
    });
  }
}
