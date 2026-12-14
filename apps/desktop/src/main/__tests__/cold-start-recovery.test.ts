import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  EncryptedFileSecretStore,
  resolveCanonicalPath,
  type SecretCipher,
  VaultManager,
} from "@bower/core";
import {
  type BowerErrorPayload,
  GEMINI_API_ORIGIN,
  IPC_CHANNELS,
  type IpcResult,
  type VaultStartupState,
  type VaultStatus,
} from "@bower/shared";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootstrapDesktopVault, DesktopStartupState } from "../bootstrap.js";
import { BridgeCredentialsStore } from "../bridge-credentials.js";
import { registerIpcHandlers } from "../ipc-handlers.js";
import { registerMediaProtocolHandler } from "../media-protocol.js";
import { type AllowedRendererEntry, resolveAllowedRendererEntry } from "../security.js";
import { AppSettingsStore } from "../settings-store.js";

const mockState = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
  dialogResult: { canceled: true, filePaths: [] as string[] },
  mediaHandler: null as null | ((request: { url: string }) => Promise<Response>),
}));

vi.mock("electron", () => ({
  app: {
    getName: () => "Bower",
    getVersion: () => "3.0.0-test",
    isPackaged: true,
  },
  dialog: {
    showOpenDialog: async () => mockState.dialogResult,
  },
  ipcMain: {
    handle: (
      channel: string,
      handler: (event: unknown, ...args: unknown[]) => Promise<unknown>,
    ) => {
      mockState.handlers.set(channel, handler);
    },
  },
  net: {
    fetch: async (url: string) => {
      const { readFile } = await import("node:fs/promises");
      const { fileURLToPath } = await import("node:url");
      const body = await readFile(fileURLToPath(url));
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      });
    },
  },
  protocol: {
    registerSchemesAsPrivileged: () => undefined,
    handle: (_scheme: string, handler: (request: { url: string }) => Promise<Response>) => {
      mockState.mediaHandler = handler;
    },
  },
  shell: {
    openExternal: async () => undefined,
  },
}));

function createMockCipher(): SecretCipher {
  return {
    isAvailable: () => true,
    encrypt: (plaintext: string) => Buffer.from(`enc:${plaintext}`, "utf8").toString("base64"),
    decrypt: (ciphertext: string) => {
      const decoded = Buffer.from(ciphertext, "base64").toString("utf8");
      return decoded.startsWith("enc:") ? decoded.slice(4) : decoded;
    },
  };
}

async function seedConflictedDefaultVault(defaultVaultDir: string, tempCacheRoot: string) {
  const setup = new VaultManager({ cacheRootOverride: tempCacheRoot });
  await setup.open(defaultVaultDir, { name: "Default Vault", createIfMissing: true });
  await setup.upsertBoard({ slug: "studio", name: "Studio Board" });

  const png = await sharp({
    create: { width: 180, height: 140, channels: 3, background: { r: 24, g: 118, b: 220 } },
  })
    .png()
    .toBuffer();

  const imported = await setup.importImage({
    bytesBase64: png.toString("base64"),
    fileName: "studio-shot.png",
    title: "Formal Studio Title",
    boardSlugs: ["studio"],
  });

  const metaDir = path.join(defaultVaultDir, "inspirations", "meta");
  const formalId = "insp-1";
  const formalMetaPath = path.join(metaDir, `${formalId}.json`);
  const formalMeta = { ...imported.inspiration, id: formalId };
  await fsp.writeFile(formalMetaPath, `${JSON.stringify(formalMeta, null, 2)}\n`, "utf8");
  await fsp.rm(path.join(metaDir, `${imported.inspiration.id}.json`));
  const blobPath = setup.resolveBlobFile(imported.inspiration.blobSha256).absPath;
  setup.close();

  // Drop sync conflict copy claiming same id="insp-1" with stale title.
  const conflictMetaPath = path.join(metaDir, "insp-1-conflict.json");
  await fsp.writeFile(
    conflictMetaPath,
    `${JSON.stringify(
      {
        ...formalMeta,
        title: "Stale Conflict Copy",
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  return {
    formalId,
    sha256: imported.inspiration.blobSha256,
    vaultJsonPath: path.join(defaultVaultDir, "vault.json"),
    boardPath: path.join(defaultVaultDir, "boards", "studio.json"),
    formalMetaPath,
    conflictMetaPath,
    blobPath,
  };
}

function createIpcInvoker(rendererIndexPath: string) {
  const allowedEntry: AllowedRendererEntry = resolveAllowedRendererEntry({
    isPackaged: true,
    rendererIndexPath,
  });
  const mainFrameUrl = allowedEntry.kind === "file" ? allowedEntry.fileUrl : allowedEntry.url;
  const mainFrame = { url: `${mainFrameUrl}#/` };
  const webContents = { mainFrame };
  const mainWindow = {
    isDestroyed: () => false,
    webContents,
  };

  async function invoke<T>(channel: string, ...args: unknown[]): Promise<IpcResult<T>> {
    const handler = mockState.handlers.get(channel);
    if (!handler) {
      throw new Error(`Missing IPC handler for ${channel}`);
    }
    return (await handler(
      { sender: webContents, senderFrame: mainFrame },
      ...args,
    )) as IpcResult<T>;
  }

  return {
    allowedEntry,
    mainWindow,
    invoke,
  };
}

const tempRoots: string[] = [];

afterEach(async () => {
  mockState.handlers.clear();
  mockState.mediaHandler = null;
  mockState.dialogResult = { canceled: true, filePaths: [] };
  for (const root of tempRoots.splice(0)) {
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe("[Blocker 1] cold-start conflict vault recovery without weakening secret boundaries", () => {
  it("enters main window recovery state on VAULT_CONFLICT_DETECTED, locks secret mutations until healthy Vault opens, and preserves conflicted files", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-cold-start-1-"));
    tempRoots.push(root);

    const cacheRoot = path.join(root, "cache");
    const defaultVaultDir = path.join(root, "default-vault");
    const healthyVaultDir = path.join(root, "healthy-vault");
    const credentialsParent = path.join(root, "user-data");
    const credentialsDir = path.join(credentialsParent, "credentials");
    const rendererIndexPath = path.join(root, "dist", "renderer", "index.html");
    await fsp.mkdir(path.dirname(rendererIndexPath), { recursive: true });
    await fsp.writeFile(rendererIndexPath, "<html><body></body></html>", "utf8");

    const seeded = await seedConflictedDefaultVault(defaultVaultDir, cacheRoot);
    const baselineBytes = {
      vaultJson: await fsp.readFile(seeded.vaultJsonPath),
      board: await fsp.readFile(seeded.boardPath),
      formalMeta: await fsp.readFile(seeded.formalMetaPath),
      conflictMeta: await fsp.readFile(seeded.conflictMetaPath),
      blob: await fsp.readFile(seeded.blobPath),
    };

    const vaultManager = new VaultManager({ cacheRootOverride: cacheRoot });
    const secretStore = new EncryptedFileSecretStore({
      credentialsDir,
      cipher: createMockCipher(),
    });
    const startupState = new DesktopStartupState();
    const { allowedEntry, mainWindow, invoke } = createIpcInvoker(rendererIndexPath);

    try {
      const bootResult = await bootstrapDesktopVault({
        vaultManager,
        secretStore,
        startupState,
        defaultVaultDir,
        name: "Bower Vault",
      });

      registerMediaProtocolHandler(vaultManager);
      registerIpcHandlers({
        vaultManager,
        secretStore,
        startupState,
        getMainWindow: () => mainWindow as never,
        allowedEntry,
      });

      expect(bootResult).toMatchObject({
        status: "error",
        vaultDir: resolveCanonicalPath(defaultVaultDir),
        code: "VAULT_CONFLICT_DETECTED",
      });

      // Renderer startup check reports conflict error while Vault remains safely closed.
      const startupRes = await invoke<VaultStartupState>(IPC_CHANNELS.vault.getStartupState);
      expect(startupRes.ok).toBe(true);
      if (startupRes.ok) {
        expect(startupRes.data).toMatchObject({
          status: "error",
          vaultDir: resolveCanonicalPath(defaultVaultDir),
          code: "VAULT_CONFLICT_DETECTED",
        });
      }

      const statusBefore = await invoke<VaultStatus>(IPC_CHANNELS.vault.getStatus);
      expect(statusBefore.ok).toBe(true);
      if (statusBefore.ok) {
        expect(statusBefore.data.isOpen).toBe(false);
        expect(statusBefore.data.vaultDir).toBeNull();
      }

      // Guard points to defaultVaultDir and secret writes stay refused until a safe Vault opens.
      expect(secretStore.getVaultDirGuard()).toBe(resolveCanonicalPath(defaultVaultDir));

      const setKeyWhileClosed = await invoke(IPC_CHANNELS.secrets.setAiApiKey, {
        provider: "openai-compatible",
        apiKey: "sk-blocked-before-vault",
        expectedOrigin: "https://api.openai.com",
      });
      expect(setKeyWhileClosed.ok).toBe(false);
      if (!setKeyWhileClosed.ok) {
        expect(setKeyWhileClosed.error.code).toBe("VAULT_NOT_OPEN");
      }

      const delKeyWhileClosed = await invoke(IPC_CHANNELS.secrets.deleteAiApiKey, {
        provider: "openai-compatible",
      });
      expect(delKeyWhileClosed.ok).toBe(false);
      if (!delKeyWhileClosed.ok) {
        expect(delKeyWhileClosed.error.code).toBe("VAULT_NOT_OPEN");
      }

      // Opening a directory enclosing credentialsDir must fail without relaxing guard.
      const overlappingOpen = await invoke(IPC_CHANNELS.vault.openVault, {
        vaultDir: credentialsParent,
        createIfMissing: true,
      });
      expect(overlappingOpen.ok).toBe(false);
      if (!overlappingOpen.ok) {
        expect(overlappingOpen.error.code).toBe("CACHE_INSIDE_VAULT");
      }
      expect(secretStore.getVaultDirGuard()).toBe(resolveCanonicalPath(defaultVaultDir));

      // Select and switch to a clean healthy Vault via IPC -> app enters ready state cleanly.
      mockState.dialogResult = { canceled: false, filePaths: [healthyVaultDir] };
      const picked = await invoke<{ canceled: boolean; vaultDir: string | null }>(
        IPC_CHANNELS.vault.selectVaultDirectory,
      );
      expect(picked.ok).toBe(true);
      if (!picked.ok || !picked.data.vaultDir) {
        throw new Error("Expected selected directory");
      }

      const openedHealthy = await invoke<VaultStatus>(IPC_CHANNELS.vault.openVault, {
        vaultDir: picked.data.vaultDir,
        createIfMissing: true,
      });
      expect(openedHealthy.ok).toBe(true);

      const startupAfterHealthy = await invoke<VaultStartupState>(
        IPC_CHANNELS.vault.getStartupState,
      );
      expect(startupAfterHealthy.ok).toBe(true);
      if (startupAfterHealthy.ok) {
        expect(startupAfterHealthy.data.status).toBe("ready");
        if (startupAfterHealthy.data.status === "ready") {
          expect(startupAfterHealthy.data.vault.vaultDir).toBe(
            resolveCanonicalPath(healthyVaultDir),
          );
        }
      }
      expect(secretStore.getVaultDirGuard()).toBe(resolveCanonicalPath(healthyVaultDir));

      // Normal reads/writes and secret saving work in the healthy Vault.
      const upsertRes = await invoke(IPC_CHANNELS.boards.upsert, {
        slug: "fresh-board",
        name: "Fresh Board",
      });
      expect(upsertRes.ok).toBe(true);

      const saveSecretRes = await invoke(IPC_CHANNELS.secrets.setAiApiKey, {
        provider: "openai-compatible",
        apiKey: "sk-healthy-vault-1234",
        expectedOrigin: "https://api.openai.com",
      });
      expect(saveSecretRes.ok).toBe(true);

      // Every single file inside the conflicted defaultVaultDir stayed byte-for-byte intact.
      expect((await fsp.readFile(seeded.vaultJsonPath)).equals(baselineBytes.vaultJson)).toBe(true);
      expect((await fsp.readFile(seeded.boardPath)).equals(baselineBytes.board)).toBe(true);
      expect((await fsp.readFile(seeded.formalMetaPath)).equals(baselineBytes.formalMeta)).toBe(
        true,
      );
      expect((await fsp.readFile(seeded.conflictMetaPath)).equals(baselineBytes.conflictMeta)).toBe(
        true,
      );
      expect((await fsp.readFile(seeded.blobPath)).equals(baselineBytes.blob)).toBe(true);
    } finally {
      vaultManager.close();
    }
  });

  it("recovers into the original default Vault once the conflict copy is removed and user retries openVault", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-cold-start-2-"));
    tempRoots.push(root);

    const cacheRoot = path.join(root, "cache");
    const defaultVaultDir = path.join(root, "default-vault");
    const credentialsDir = path.join(root, "user-data", "credentials");
    const rendererIndexPath = path.join(root, "dist", "renderer", "index.html");
    await fsp.mkdir(path.dirname(rendererIndexPath), { recursive: true });
    await fsp.writeFile(rendererIndexPath, "<html><body></body></html>", "utf8");

    const seeded = await seedConflictedDefaultVault(defaultVaultDir, cacheRoot);

    const vaultManager = new VaultManager({ cacheRootOverride: cacheRoot });
    const secretStore = new EncryptedFileSecretStore({
      credentialsDir,
      cipher: createMockCipher(),
    });
    const startupState = new DesktopStartupState();
    const { allowedEntry, mainWindow, invoke } = createIpcInvoker(rendererIndexPath);

    try {
      const bootResult = await bootstrapDesktopVault({
        vaultManager,
        secretStore,
        startupState,
        defaultVaultDir,
        name: "Bower Vault",
      });
      expect(bootResult.status).toBe("error");

      registerMediaProtocolHandler(vaultManager);
      registerIpcHandlers({
        vaultManager,
        secretStore,
        startupState,
        getMainWindow: () => mainWindow as never,
        allowedEntry,
      });

      // Retry before removing conflict copy still fails cleanly while preserving files.
      const retryStillConflicted = await invoke(IPC_CHANNELS.vault.openVault, {
        vaultDir: defaultVaultDir,
        createIfMissing: true,
      });
      expect(retryStillConflicted.ok).toBe(false);
      if (!retryStillConflicted.ok) {
        expect((retryStillConflicted.error as BowerErrorPayload).code).toBe(
          "VAULT_CONFLICT_DETECTED",
        );
      }

      // Remove conflict copy, then retry opening original defaultVaultDir.
      await fsp.rm(seeded.conflictMetaPath);
      expect(fs.existsSync(seeded.conflictMetaPath)).toBe(false);

      const retryRecovered = await invoke<VaultStatus>(IPC_CHANNELS.vault.openVault, {
        vaultDir: defaultVaultDir,
        createIfMissing: true,
      });
      expect(retryRecovered.ok).toBe(true);

      const startupReady = await invoke<VaultStartupState>(IPC_CHANNELS.vault.getStartupState);
      expect(startupReady.ok).toBe(true);
      if (startupReady.ok) {
        expect(startupReady.data.status).toBe("ready");
        if (startupReady.data.status === "ready") {
          expect(startupReady.data.vault.vaultDir).toBe(resolveCanonicalPath(defaultVaultDir));
        }
      }

      const listed = await invoke<Array<{ id: string; title: string }>>(
        IPC_CHANNELS.inspirations.list,
        { includeDemo: true },
      );
      expect(listed.ok).toBe(true);
      if (listed.ok) {
        expect(listed.data.map((item) => item.id)).toEqual([seeded.formalId]);
        expect(listed.data[0]?.title).toBe("Formal Studio Title");
      }

      const saveSecret = await invoke(IPC_CHANNELS.secrets.setAiApiKey, {
        provider: "gemini",
        apiKey: "AIza-recovered-vault-99",
        expectedOrigin: GEMINI_API_ORIGIN,
      });
      expect(saveSecret.ok).toBe(true);
      expect(mockState.mediaHandler).not.toBeNull();
      const mediaRes = await mockState.mediaHandler?.({
        url: `bower-media://blob/${seeded.sha256}`,
      });
      expect(mediaRes?.status).toBe(200);
    } finally {
      vaultManager.close();
    }
  });

  it("[STD-B1] rejects opening userData/credentials copies (both same-vaultId and different-vaultId) before any mkdir, vaultEpoch increment, or index swap", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-std-b1-"));
    tempRoots.push(root);

    const cacheRoot = path.join(root, "cache");
    const vaultADir = path.join(root, "vault-a");
    const userDataDir = path.join(root, "user-data");
    const credentialsDir = path.join(userDataDir, "credentials");
    const bridgeCredsDir = path.join(userDataDir, "bridge-credentials");
    const rendererIndexPath = path.join(root, "dist", "renderer", "index.html");
    await fsp.mkdir(path.dirname(rendererIndexPath), { recursive: true });
    await fsp.writeFile(rendererIndexPath, "<html><body></body></html>", "utf8");

    const cipher = createMockCipher();
    const forbiddenDirs = [userDataDir, credentialsDir, bridgeCredsDir];
    const vaultManager = new VaultManager({
      cacheRootOverride: cacheRoot,
      credentialsDir,
      forbiddenDirs,
    });
    const secretStore = new EncryptedFileSecretStore({
      credentialsDir,
      cipher,
      guardVaultDir: vaultADir,
    });
    const settingsStore = new AppSettingsStore(userDataDir, vaultADir);
    const bridgeCredentialsStore = new BridgeCredentialsStore({
      credentialsDir: bridgeCredsDir,
      cipher,
      guardVaultDir: vaultADir,
    });
    const startupState = new DesktopStartupState();
    const { allowedEntry, mainWindow, invoke } = createIpcInvoker(rendererIndexPath);

    try {
      const boot = await bootstrapDesktopVault({
        vaultManager,
        secretStore,
        startupState,
        defaultVaultDir: vaultADir,
        name: "Vault A Primary",
        forbiddenDirs,
        seedStarterDemo: false,
        onVaultCommitted: (committed) => {
          secretStore.setVaultDirGuard(committed);
          settingsStore.setVaultDirGuard(committed);
          bridgeCredentialsStore.setVaultDirGuard(committed);
        },
      });
      expect(boot.status).toBe("ready");

      registerIpcHandlers({
        vaultManager,
        secretStore,
        startupState,
        getMainWindow: () => mainWindow as never,
        allowedEntry,
        settingsStore,
        bridgeCredentialsStore,
      });

      const png = await sharp({
        create: { width: 120, height: 90, channels: 3, background: { r: 22, g: 130, b: 225 } },
      })
        .png()
        .toBuffer();
      const imported = await vaultManager.importImage({
        bytesBase64: png.toString("base64"),
        title: "Vault A Sentinel",
      });

      const statusBefore = vaultManager.getStatus();
      expect(statusBefore.vaultEpoch).toBe(1);

      // (a) Same-vaultId copy placed inside userDataDir MUST fail BEFORE any write or switch
      const sameIdCandidate = path.join(userDataDir, "vault-a-copy");
      await fsp.mkdir(sameIdCandidate, { recursive: true });
      const copiedManifestBytes = await fsp.readFile(path.join(vaultADir, "vault.json"));
      await fsp.writeFile(path.join(sameIdCandidate, "vault.json"), copiedManifestBytes);

      const sameIdRes = await invoke(IPC_CHANNELS.vault.openVault, {
        vaultDir: sameIdCandidate,
        createIfMissing: false,
      });
      expect(sameIdRes.ok).toBe(false);
      if (!sameIdRes.ok) {
        expect(sameIdRes.error.code).toBe("CACHE_INSIDE_VAULT");
      }
      expect(await fsp.readdir(sameIdCandidate)).toEqual(["vault.json"]);
      expect(
        (await fsp.readFile(path.join(sameIdCandidate, "vault.json"))).equals(copiedManifestBytes),
      ).toBe(true);

      // (b) Different-vaultId candidate placed inside credentialsDir MUST fail with zero dir creation
      const diffIdCandidate = path.join(credentialsDir, "nested-new-vault");
      expect(fs.existsSync(diffIdCandidate)).toBe(false);
      const diffIdRes = await invoke(IPC_CHANNELS.vault.openVault, {
        vaultDir: diffIdCandidate,
        createIfMissing: true,
        name: "Should Never Be Created",
      });
      expect(diffIdRes.ok).toBe(false);
      if (!diffIdRes.ok) {
        expect(diffIdRes.error.code).toBe("CACHE_INSIDE_VAULT");
      }
      expect(fs.existsSync(diffIdCandidate)).toBe(false);

      // Vault A epoch, instanceKey, SQLite search/list, and guards stay untouched
      const statusAfter = vaultManager.getStatus();
      expect(statusAfter.vaultEpoch).toBe(statusBefore.vaultEpoch);
      expect(statusAfter.vaultInstanceKey).toBe(statusBefore.vaultInstanceKey);
      expect(statusAfter.vaultDir).toBe(statusBefore.vaultDir);
      expect(vaultManager.listInspirations({ includeDemo: true }).map((i) => i.id)).toEqual([
        imported.inspiration.id,
      ]);
      expect(secretStore.getVaultDirGuard()).toBe(resolveCanonicalPath(vaultADir));
      expect(settingsStore.getVaultDirGuard()).toBe(resolveCanonicalPath(vaultADir));
    } finally {
      vaultManager.close();
    }
  });

  it("[STD-B1] rejects directory junctions under userData pointing to external valid vaults and external junctions pointing into userData with zero writes", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-std-b1-junction-"));
    tempRoots.push(root);

    const cacheRoot = path.join(root, "cache");
    const vaultADir = path.join(root, "vault-a");
    const userDataDir = path.join(root, "user-data");
    const credentialsDir = path.join(userDataDir, "credentials");
    const bridgeCredsDir = path.join(userDataDir, "bridge-credentials");
    const rendererIndexPath = path.join(root, "dist", "renderer", "index.html");
    await fsp.mkdir(path.dirname(rendererIndexPath), { recursive: true });
    await fsp.writeFile(rendererIndexPath, "<html><body></body></html>", "utf8");

    const cipher = createMockCipher();
    const forbiddenDirs = [userDataDir, credentialsDir, bridgeCredsDir];
    const vaultManager = new VaultManager({
      cacheRootOverride: cacheRoot,
      credentialsDir,
      forbiddenDirs,
    });
    const secretStore = new EncryptedFileSecretStore({
      credentialsDir,
      cipher,
      guardVaultDir: vaultADir,
    });
    const settingsStore = new AppSettingsStore(userDataDir, vaultADir);
    const bridgeCredentialsStore = new BridgeCredentialsStore({
      credentialsDir: bridgeCredsDir,
      cipher,
      guardVaultDir: vaultADir,
    });
    const startupState = new DesktopStartupState();
    const { allowedEntry, mainWindow, invoke } = createIpcInvoker(rendererIndexPath);

    try {
      const boot = await bootstrapDesktopVault({
        vaultManager,
        secretStore,
        startupState,
        defaultVaultDir: vaultADir,
        name: "Vault A Primary",
        forbiddenDirs,
        seedStarterDemo: false,
        onVaultCommitted: (committed) => {
          secretStore.setVaultDirGuard(committed);
          settingsStore.setVaultDirGuard(committed);
          bridgeCredentialsStore.setVaultDirGuard(committed);
        },
      });
      expect(boot.status).toBe("ready");

      registerIpcHandlers({
        vaultManager,
        secretStore,
        startupState,
        getMainWindow: () => mainWindow as never,
        allowedEntry,
        settingsStore,
        bridgeCredentialsStore,
      });

      const png = await sharp({
        create: { width: 120, height: 90, channels: 3, background: { r: 30, g: 110, b: 220 } },
      })
        .png()
        .toBuffer();
      const imported = await vaultManager.importImage({
        bytesBase64: png.toString("base64"),
        title: "Vault A Junction Sentinel",
      });
      const statusBefore = vaultManager.getStatus();
      const vaultAManifestBytes = await fsp.readFile(path.join(vaultADir, "vault.json"));

      // 1. Directory junction placed under userDataDir pointing OUT to an external valid Vault
      const externalValidVault = path.join(root, "external-valid-vault");
      await fsp.mkdir(externalValidVault, { recursive: true });
      await fsp.mkdir(userDataDir, { recursive: true });
      await fsp.writeFile(path.join(externalValidVault, "vault.json"), vaultAManifestBytes);
      const junctionUnderUserData = path.join(userDataDir, "vault-junction-out");
      fs.symlinkSync(
        externalValidVault,
        junctionUnderUserData,
        process.platform === "win32" ? "junction" : "dir",
      );

      const junctionOutRes = await invoke(IPC_CHANNELS.vault.openVault, {
        vaultDir: junctionUnderUserData,
        createIfMissing: false,
      });
      expect(junctionOutRes.ok).toBe(false);
      if (!junctionOutRes.ok) {
        expect(junctionOutRes.error.code).toBe("CACHE_INSIDE_VAULT");
      }
      expect(await fsp.readdir(externalValidVault)).toEqual(["vault.json"]);
      expect(
        (await fsp.readFile(path.join(externalValidVault, "vault.json"))).equals(
          vaultAManifestBytes,
        ),
      ).toBe(true);

      // 2. External directory junction pointing IN to a Vault inside userDataDir
      const insideUserDataTarget = path.join(userDataDir, "vault-inside-target");
      await fsp.mkdir(insideUserDataTarget, { recursive: true });
      await fsp.writeFile(path.join(insideUserDataTarget, "vault.json"), vaultAManifestBytes);
      const externalJunctionToUserData = path.join(root, "external-junction-in");
      fs.symlinkSync(
        insideUserDataTarget,
        externalJunctionToUserData,
        process.platform === "win32" ? "junction" : "dir",
      );

      const junctionInRes = await invoke(IPC_CHANNELS.vault.openVault, {
        vaultDir: externalJunctionToUserData,
        createIfMissing: false,
      });
      expect(junctionInRes.ok).toBe(false);
      if (!junctionInRes.ok) {
        expect(junctionInRes.error.code).toBe("CACHE_INSIDE_VAULT");
      }
      expect(await fsp.readdir(insideUserDataTarget)).toEqual(["vault.json"]);
      expect(
        (await fsp.readFile(path.join(insideUserDataTarget, "vault.json"))).equals(
          vaultAManifestBytes,
        ),
      ).toBe(true);

      // Active Vault A epoch, instanceKey, index, and store guards stay untouched
      const statusAfter = vaultManager.getStatus();
      expect(statusAfter.vaultEpoch).toBe(statusBefore.vaultEpoch);
      expect(statusAfter.vaultInstanceKey).toBe(statusBefore.vaultInstanceKey);
      expect(statusAfter.vaultDir).toBe(statusBefore.vaultDir);
      expect(vaultManager.listInspirations({ includeDemo: true }).map((i) => i.id)).toEqual([
        imported.inspiration.id,
      ]);
      expect(secretStore.getVaultDirGuard()).toBe(resolveCanonicalPath(vaultADir));
      expect(settingsStore.getVaultDirGuard()).toBe(resolveCanonicalPath(vaultADir));
    } finally {
      vaultManager.close();
    }
  });

  it("[STD-R2-1] rejects creating or opening a candidate vault inside Vault A cacheDir (direct path or junction alias) before any mkdir, vault.json write, or epoch change", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-std-r2-1-cache-"));
    tempRoots.push(root);

    const cacheRoot = path.join(root, "cache");
    const vaultADir = path.join(root, "vault-a");
    const userDataDir = path.join(root, "user-data");
    const credentialsDir = path.join(userDataDir, "credentials");
    const bridgeCredsDir = path.join(userDataDir, "bridge-credentials");
    const rendererIndexPath = path.join(root, "dist", "renderer", "index.html");
    await fsp.mkdir(path.dirname(rendererIndexPath), { recursive: true });
    await fsp.writeFile(rendererIndexPath, "<html><body></body></html>", "utf8");

    const cipher = createMockCipher();
    const forbiddenDirs = [userDataDir, credentialsDir, bridgeCredsDir];
    const vaultManager = new VaultManager({
      cacheRootOverride: cacheRoot,
      credentialsDir,
      forbiddenDirs,
    });
    const secretStore = new EncryptedFileSecretStore({
      credentialsDir,
      cipher,
      guardVaultDir: vaultADir,
    });
    const settingsStore = new AppSettingsStore(userDataDir, vaultADir);
    const bridgeCredentialsStore = new BridgeCredentialsStore({
      credentialsDir: bridgeCredsDir,
      cipher,
      guardVaultDir: vaultADir,
    });
    const startupState = new DesktopStartupState();
    const { allowedEntry, mainWindow, invoke } = createIpcInvoker(rendererIndexPath);

    try {
      const boot = await bootstrapDesktopVault({
        vaultManager,
        secretStore,
        startupState,
        defaultVaultDir: vaultADir,
        name: "Vault A Primary",
        forbiddenDirs,
        seedStarterDemo: false,
        onVaultCommitted: (committed) => {
          secretStore.setVaultDirGuard(committed);
          settingsStore.setVaultDirGuard(committed);
          bridgeCredentialsStore.setVaultDirGuard(committed);
        },
      });
      expect(boot.status).toBe("ready");

      registerIpcHandlers({
        vaultManager,
        secretStore,
        startupState,
        getMainWindow: () => mainWindow as never,
        allowedEntry,
        settingsStore,
        bridgeCredentialsStore,
      });

      const png = await sharp({
        create: { width: 120, height: 90, channels: 3, background: { r: 22, g: 130, b: 225 } },
      })
        .png()
        .toBuffer();
      const imported = await vaultManager.importImage({
        bytesBase64: png.toString("base64"),
        title: "Vault A Cache Guard Sentinel",
      });
      const statusBefore = vaultManager.getStatus();
      expect(statusBefore.cacheDir).toBeTruthy();
      const vaultACacheDir = statusBefore.cacheDir as string;

      // 1. Direct path inside Vault A's cacheDir
      const directCandidate = path.join(vaultACacheDir, "new-vault");
      expect(fs.existsSync(directCandidate)).toBe(false);
      const directRes = await invoke(IPC_CHANNELS.vault.openVault, {
        vaultDir: directCandidate,
        createIfMissing: true,
        name: "Nested Cache Vault",
      });
      expect(directRes.ok).toBe(false);
      if (!directRes.ok) {
        expect(directRes.error.code).toBe("CACHE_INSIDE_VAULT");
      }
      expect(fs.existsSync(directCandidate)).toBe(false);

      // 2. Windows directory junction alias pointing into Vault A's cacheDir
      const cacheAliasLink = path.join(root, "cache-alias-junction");
      fs.symlinkSync(
        vaultACacheDir,
        cacheAliasLink,
        process.platform === "win32" ? "junction" : "dir",
      );
      const aliasCandidate = path.join(cacheAliasLink, "new-vault-via-alias");
      const aliasRes = await invoke(IPC_CHANNELS.vault.openVault, {
        vaultDir: aliasCandidate,
        createIfMissing: true,
        name: "Alias Cache Vault",
      });
      expect(aliasRes.ok).toBe(false);
      if (!aliasRes.ok) {
        expect(aliasRes.error.code).toBe("CACHE_INSIDE_VAULT");
      }
      expect(fs.existsSync(aliasCandidate)).toBe(false);
      expect(fs.existsSync(path.join(vaultACacheDir, "new-vault-via-alias"))).toBe(false);

      // Vault A session, SQLite index, and path guards stay completely unchanged
      const statusAfter = vaultManager.getStatus();
      expect(statusAfter.vaultInstanceKey).toBe(statusBefore.vaultInstanceKey);
      expect(statusAfter.vaultEpoch).toBe(statusBefore.vaultEpoch);
      expect(vaultManager.listInspirations({ includeDemo: true }).map((i) => i.id)).toEqual([
        imported.inspiration.id,
      ]);
      expect(secretStore.getVaultDirGuard()).toBe(resolveCanonicalPath(vaultADir));
      expect(settingsStore.getVaultDirGuard()).toBe(resolveCanonicalPath(vaultADir));
    } finally {
      vaultManager.close();
    }
  });

  it("[SPEC-R3-3] openVault IPC succeeds and returns prebuilt VaultStatus even if post-switch getStatus() throws after vault:switched", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-spec-r3-3-ipc-"));
    tempRoots.push(root);

    const cacheRoot = path.join(root, "cache");
    const vaultADir = path.join(root, "vault-a");
    const vaultBDir = path.join(root, "vault-b");
    const userDataDir = path.join(root, "user-data");
    const credentialsDir = path.join(userDataDir, "credentials");
    const bridgeCredsDir = path.join(userDataDir, "bridge-credentials");
    const rendererIndexPath = path.join(root, "dist", "renderer", "index.html");
    await fsp.mkdir(path.dirname(rendererIndexPath), { recursive: true });
    await fsp.writeFile(rendererIndexPath, "<html><body></body></html>", "utf8");

    const cipher = createMockCipher();
    const forbiddenDirs = [userDataDir, credentialsDir, bridgeCredsDir];

    // Seed Vault B externally with 1 personal item
    const seedMgr = new VaultManager({ cacheRootOverride: cacheRoot });
    await seedMgr.open(vaultBDir, { name: "Vault B Prebuilt", createIfMissing: true });
    const pngB = await sharp({
      create: { width: 100, height: 80, channels: 3, background: { r: 220, g: 85, b: 60 } },
    })
      .png()
      .toBuffer();
    await seedMgr.importImage({
      bytesBase64: pngB.toString("base64"),
      title: "Vault B Prebuilt Item",
    });
    await seedMgr.close();

    const vaultManager = new VaultManager({
      cacheRootOverride: cacheRoot,
      credentialsDir,
      forbiddenDirs,
    });
    const secretStore = new EncryptedFileSecretStore({
      credentialsDir,
      cipher,
      guardVaultDir: vaultADir,
    });
    const settingsStore = new AppSettingsStore(userDataDir, vaultADir);
    const bridgeCredentialsStore = new BridgeCredentialsStore({
      credentialsDir: bridgeCredsDir,
      cipher,
      guardVaultDir: vaultADir,
    });
    const startupState = new DesktopStartupState();
    const { allowedEntry, mainWindow, invoke } = createIpcInvoker(rendererIndexPath);

    const switchedVaultDirs: string[] = [];
    vaultManager.onVaultEvent((ev) => {
      if (ev.type === "vault:switched") {
        switchedVaultDirs.push(ev.vaultDir);
      }
    });

    try {
      await bootstrapDesktopVault({
        vaultManager,
        secretStore,
        startupState,
        defaultVaultDir: vaultADir,
        name: "Vault A Primary",
        forbiddenDirs,
        seedStarterDemo: false,
        onVaultCommitted: (committed) => {
          secretStore.setVaultDirGuard(committed);
          settingsStore.setVaultDirGuard(committed);
          bridgeCredentialsStore.setVaultDirGuard(committed);
        },
      });
      registerIpcHandlers({
        vaultManager,
        secretStore,
        startupState,
        getMainWindow: () => mainWindow as never,
        allowedEntry,
        settingsStore,
        bridgeCredentialsStore,
      });

      const canonicalB = resolveCanonicalPath(vaultBDir);
      switchedVaultDirs.length = 0;

      const origGetStatus = vaultManager.getStatus.bind(vaultManager);
      const getStatusSpy = vi.spyOn(vaultManager, "getStatus").mockImplementation(() => {
        if (switchedVaultDirs.includes(canonicalB)) {
          throw new Error("Simulated post-switch getStatus SQL failure");
        }
        return origGetStatus();
      });

      const res = await invoke<VaultStatus>(IPC_CHANNELS.vault.openVault, {
        vaultDir: vaultBDir,
        createIfMissing: false,
      });
      getStatusSpy.mockRestore();

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.vaultDir).toBe(canonicalB);
        expect(res.data.counts.inspirations).toBe(1);
      }
      expect(switchedVaultDirs).toEqual([canonicalB]);
      expect(secretStore.getVaultDirGuard()).toBe(canonicalB);
      expect(settingsStore.getVaultDirGuard()).toBe(canonicalB);
      expect(bridgeCredentialsStore.getVaultDirGuard()).toBe(canonicalB);
    } finally {
      await vaultManager.close();
    }
  });

  it("reports an overlapping defaultVaultDir through DesktopStartupState instead of throwing before recovery", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-startup-overlap-"));
    tempRoots.push(root);
    const userDataDir = root;
    const credentialsDir = path.join(userDataDir, "credentials");
    const cacheRoot = path.join(root, "cache");
    const forbiddenDirs = [userDataDir, credentialsDir];
    const vaultManager = new VaultManager({ cacheRootOverride: cacheRoot });
    const secretStore = new EncryptedFileSecretStore({
      credentialsDir,
      cipher: createMockCipher(),
    });
    const startupState = new DesktopStartupState();
    try {
      const boot = await bootstrapDesktopVault({
        vaultManager,
        secretStore,
        startupState,
        defaultVaultDir: userDataDir,
        forbiddenDirs,
        seedStarterDemo: false,
      });
      expect(boot.status).toBe("error");
      if (boot.status === "error") {
        expect(boot.vaultDir).toBe(resolveCanonicalPath(userDataDir));
        expect(boot.code).toBe("CACHE_INSIDE_VAULT");
      }
      expect(vaultManager.getStatus().isOpen).toBe(false);
      expect(startupState.getState(vaultManager)).toMatchObject({
        status: "error",
        code: "CACHE_INSIDE_VAULT",
      });
    } finally {
      vaultManager.close();
    }
  });
});
