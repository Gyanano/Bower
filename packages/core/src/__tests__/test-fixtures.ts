import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { type SecretCipher, VaultManager } from "../index.js";

/** Test-only credential value that must never be written into a Vault file. */
export const TEST_API_KEY = "sk-test-secret-do-not-leak-999";

export interface TestWorkspace {
  root: string;
  vaultDir: string;
  cacheRoot: string;
  credentialsDir: string;
}

const workspaces: TestWorkspace[] = [];
const openedVaults: VaultManager[] = [];

/**
 * Creates an isolated temp workspace under `os.tmpdir()` with Vault, OS-cache and credentials roots.
 */
export async function createTempWorkspace(): Promise<TestWorkspace> {
  const rawRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-v3-s2b-"));
  const root = await fsp.realpath(rawRoot);
  const workspace: TestWorkspace = {
    root,
    vaultDir: path.join(root, "vault"),
    cacheRoot: path.join(root, "os-cache"),
    credentialsDir: path.join(root, "credentials"),
  };
  workspaces.push(workspace);
  return workspace;
}

/**
 * Opens a VaultManager on the workspace and tracks it for teardown.
 */
export async function openTestVault(
  workspace: TestWorkspace,
  options: { name?: string; createIfMissing?: boolean } = {},
): Promise<VaultManager> {
  const vault = new VaultManager({ cacheRootOverride: workspace.cacheRoot });
  openedVaults.push(vault);
  await vault.open(workspace.vaultDir, {
    createIfMissing: options.createIfMissing ?? true,
    name: options.name,
  });
  return vault;
}

/**
 * Closes every tracked SQLite handle, then removes temp roots (important for Windows EPERM locks).
 */
export async function cleanupTestEnvironment(): Promise<void> {
  for (const vault of openedVaults.splice(0)) {
    try {
      vault.close();
    } catch {
      // A leaked handle must not fail teardown of other workspaces.
    }
  }
  for (const workspace of workspaces.splice(0)) {
    await removeDirWithRetry(workspace.root);
  }
}

async function removeDirWithRetry(dirPath: string): Promise<void> {
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      await fsp.rm(dirPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
      return;
    } catch (err) {
      if (attempt === 5) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
    }
  }
}

/** Generates a real in-memory PNG via libvips. */
export async function createSamplePng(options: {
  width: number;
  height: number;
  rgb?: [number, number, number];
}): Promise<Buffer> {
  const [r, g, b] = options.rgb ?? [32, 118, 214];
  return sharp({
    create: {
      width: options.width,
      height: options.height,
      channels: 3,
      background: { r, g, b },
    },
  })
    .png()
    .toBuffer();
}

/** Returns every file (not directory) below `dirPath`, recursively. */
export function collectFilesRecursive(dirPath: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dirPath)) {
    return results;
  }
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(fullPath));
    } else {
      results.push(fullPath);
    }
  }
  return results;
}

/** Returns every regular file below `dirPath` as a `/`-normalized relative path. */
export function listRelativeFiles(dirPath: string): string[] {
  return collectFilesRecursive(dirPath)
    .map((filePath) => path.relative(dirPath, filePath).split(path.sep).join("/"))
    .sort();
}

/** Returns the CAS blob file names stored under `inspirations/blobs`, relative to the Vault. */
export function listBlobRelativePaths(vaultDir: string): string[] {
  const blobsRoot = path.join(vaultDir, "inspirations", "blobs");
  return listRelativeFiles(blobsRoot).filter((relPath) => !relPath.endsWith("/"));
}

/** Deterministic reversible test cipher standing in for OS-safeStorage. */
export function createTestCipher(): SecretCipher {
  return {
    isAvailable: () => true,
    encrypt: (plaintext) => Buffer.from(`enc:${plaintext}`, "utf8").toString("base64"),
    decrypt: (ciphertext) => {
      const decoded = Buffer.from(ciphertext, "base64").toString("utf8");
      if (!decoded.startsWith("enc:")) {
        throw new Error("Invalid test ciphertext");
      }
      return decoded.slice(4);
    },
  };
}

export async function readJson<T = unknown>(filePath: string): Promise<T> {
  return JSON.parse(await fsp.readFile(filePath, "utf8")) as T;
}
