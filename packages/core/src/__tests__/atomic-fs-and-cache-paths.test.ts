import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BowerError } from "@bower/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertCacheOutsideVault,
  assertPathInside,
  getIndexDbPath,
  getThumbPath,
  getThumbsRootDir,
  readJsonFile,
  removeFileIfExists,
  resolveOsCacheBaseDir,
  resolveSafeVaultPath,
  resolveVaultCacheDir,
  writeFileAtomic,
  writeJsonAtomic,
} from "../index.js";
import { cleanupTestEnvironment, createTempWorkspace } from "./test-fixtures.js";

const VAULT_ID = "550e8400-e29b-41d4-a716-446655440000";
const SAMPLE_SHA = "9f2c4d1b7a5e8036c4b2a1908f7e6d5c4b3a291807f6e5d4c3b2a1908f7e6d5c";

function expectBowerError(fn: () => unknown, code: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(BowerError.isBowerError(caught)).toBe(true);
  if (!BowerError.isBowerError(caught)) {
    throw new Error(`Expected BowerError with code ${code}`);
  }
  expect(caught.code).toBe(code);
}

afterEach(async () => {
  await cleanupTestEnvironment();
});

describe("writeFileAtomic", () => {
  it("writes, overwrites, and leaves no .tmp residue or duplicate files", async () => {
    const workspace = await createTempWorkspace();
    const target = path.join(workspace.root, "nested", "deeper", "sample.json");

    await writeFileAtomic(target, JSON.stringify({ version: 1 }));
    expect(await fsp.readFile(target, "utf8")).toBe('{"version":1}');

    await writeFileAtomic(target, JSON.stringify({ version: 2, note: "overwritten" }));
    expect(JSON.parse(await fsp.readFile(target, "utf8"))).toEqual({
      version: 2,
      note: "overwritten",
    });

    const dirEntries = await fsp.readdir(path.dirname(target));
    expect(dirEntries).toEqual(["sample.json"]);
    expect(dirEntries.some((entry) => entry.includes(".tmp"))).toBe(false);
  });

  it("writes binary Uint8Array payloads byte-for-byte", async () => {
    const workspace = await createTempWorkspace();
    const target = path.join(workspace.root, "blob.bin");
    const payload = Uint8Array.from([0, 1, 2, 253, 254, 255]);

    await writeFileAtomic(target, payload);

    const written = new Uint8Array(await fsp.readFile(target));
    expect(Array.from(written)).toEqual(Array.from(payload));
  });

  it("refuses null-byte file paths with PATH_TRAVERSAL", async () => {
    const workspace = await createTempWorkspace();
    await expect(
      writeFileAtomic(path.join(workspace.root, "bad\0.json"), "x"),
    ).rejects.toMatchObject({ code: "PATH_TRAVERSAL" });
  });

  it("keeps writeJsonAtomic/readJsonFile/removeFileIfExists coherent", async () => {
    const workspace = await createTempWorkspace();
    const target = path.join(workspace.root, "vault.json");

    await writeJsonAtomic(target, { schemaVersion: 1, name: "Vault" });
    expect(await readJsonFile(target)).toEqual({ schemaVersion: 1, name: "Vault" });
    expect(await fsp.readFile(target, "utf8")).toBe(
      `${JSON.stringify({ schemaVersion: 1, name: "Vault" }, null, 2)}\n`,
    );

    expect(await removeFileIfExists(target)).toBe(true);
    expect(await removeFileIfExists(target)).toBe(false);
    expect(fs.existsSync(target)).toBe(false);
  });
});

describe("assertPathInside / resolveSafeVaultPath", () => {
  it("returns resolved in-bounds paths and blocks traversal or root equality", () => {
    const root = path.resolve(os.tmpdir(), "bower-guard-root");

    expect(assertPathInside(root, path.join(root, "boards", "ui.json"))).toBe(
      path.resolve(root, "boards", "ui.json"),
    );
    expect(assertPathInside(root, path.join(root, "deeper", "..", "a.json"))).toBe(
      path.resolve(root, "a.json"),
    );
    expect(assertPathInside(root, root, { allowSelf: true })).toBe(root);

    expectBowerError(
      () => assertPathInside(root, path.join(root, "..", "outside.json")),
      "PATH_TRAVERSAL",
    );
    expectBowerError(
      () =>
        assertPathInside(root, path.resolve(root, "..", `${path.basename(root)}-evil`, "x.json")),
      "PATH_TRAVERSAL",
    );
    expectBowerError(() => assertPathInside(root, root), "PATH_TRAVERSAL");
    expectBowerError(
      () => assertPathInside(path.join(root, "a\0b"), path.join(root, "a.json")),
      "PATH_TRAVERSAL",
    );
  });

  it("blocks absolute out-of-vault targets and empty path segments", () => {
    const workspace = {
      vaultDir: path.resolve(os.tmpdir(), "bower-guard-vault"),
      outside: path.resolve(os.tmpdir(), "bower-guard-outside", "secret.json"),
    };

    expectBowerError(
      () => assertPathInside(workspace.vaultDir, workspace.outside),
      "PATH_TRAVERSAL",
    );
    expectBowerError(
      () => resolveSafeVaultPath(workspace.vaultDir, "..", "secret.json"),
      "PATH_TRAVERSAL",
    );
    expectBowerError(() => resolveSafeVaultPath(workspace.vaultDir, ""), "PATH_TRAVERSAL");
    expectBowerError(
      () => resolveSafeVaultPath(workspace.vaultDir, "inspirations", "meta\0.json"),
      "PATH_TRAVERSAL",
    );

    expect(resolveSafeVaultPath(workspace.vaultDir, "boards", "ui.json")).toBe(
      path.join(workspace.vaultDir, "boards", "ui.json"),
    );
  });
});

describe("resolveOsCacheBaseDir / resolveVaultCacheDir", () => {
  it("resolves Windows %LOCALAPPDATA%/Bower/cache/<vault-id>", () => {
    const localAppData = "C:\\Users\\Test\\AppData\\Local";
    const base = resolveOsCacheBaseDir("win32", { LOCALAPPDATA: localAppData }, "C:\\Users\\Test");

    expect(base).toBe(path.join(localAppData, "Bower", "cache"));
    expect(
      resolveVaultCacheDir(VAULT_ID, {
        platform: "win32",
        env: { LOCALAPPDATA: localAppData },
        homeDir: "C:\\Users\\Test",
      }),
    ).toBe(path.join(localAppData, "Bower", "cache", VAULT_ID));
  });

  it("falls back to ~/AppData/Local on Windows when LOCALAPPDATA is blank", () => {
    const homeDir = "C:\\Users\\Test";
    expect(resolveOsCacheBaseDir("win32", { LOCALAPPDATA: "   " }, homeDir)).toBe(
      path.join(homeDir, "AppData", "Local", "Bower", "cache"),
    );
  });

  it("resolves macOS ~/Library/Caches/Bower/<vault-id>", () => {
    const homeDir = "/Users/alice";
    expect(resolveOsCacheBaseDir("darwin", {}, homeDir)).toBe(
      path.join(homeDir, "Library", "Caches", "Bower"),
    );
    expect(resolveVaultCacheDir(VAULT_ID, { platform: "darwin", env: {}, homeDir })).toBe(
      path.join(homeDir, "Library", "Caches", "Bower", VAULT_ID),
    );
  });

  it("resolves Linux XDG cache dirs and validates the vault id", () => {
    expect(
      resolveOsCacheBaseDir("linux", { XDG_CACHE_HOME: "/home/alice/.xdg-cache" }, "/home/alice"),
    ).toBe(path.join("/home/alice/.xdg-cache", "Bower"));
    expect(resolveOsCacheBaseDir("linux", {}, "/home/alice")).toBe(
      path.join("/home/alice", ".cache", "Bower"),
    );

    expectBowerError(() => resolveVaultCacheDir("../escape"), "INVALID_ID");
  });

  it("honors cacheRootOverride and exposes stable index/thumb paths", async () => {
    const workspace = await createTempWorkspace();
    const override = path.join(workspace.root, "override-cache");

    const cacheDir = resolveVaultCacheDir(VAULT_ID, { cacheRootOverride: override });
    expect(cacheDir).toBe(path.resolve(override, VAULT_ID));
    expect(getIndexDbPath(cacheDir)).toBe(path.join(cacheDir, "index.sqlite"));
    expect(getThumbsRootDir(cacheDir)).toBe(path.join(cacheDir, "thumbs"));
    expect(getThumbPath(cacheDir, SAMPLE_SHA)).toBe(
      path.join(cacheDir, "thumbs", SAMPLE_SHA.slice(0, 2), `${SAMPLE_SHA}_480.webp`),
    );
  });
});

describe("assertCacheOutsideVault", () => {
  it("rejects a cache directory equal to or inside the Vault", async () => {
    const workspace = await createTempWorkspace();
    const vaultDir = workspace.vaultDir;

    for (const cacheDir of [
      vaultDir,
      path.join(vaultDir, ".cache"),
      path.join(vaultDir, "cache", "index"),
      path.join(vaultDir, "..", path.basename(vaultDir), "nested"),
    ]) {
      expectBowerError(() => assertCacheOutsideVault(vaultDir, cacheDir), "CACHE_INSIDE_VAULT");
    }

    await expect(async () => {
      assertCacheOutsideVault(vaultDir, path.join(vaultDir, "cache"));
    }).rejects.toMatchObject({ code: "CACHE_INSIDE_VAULT" });
  });

  it("accepts sibling and parent cache roots", async () => {
    const workspace = await createTempWorkspace();
    const vaultDir = workspace.vaultDir;

    expect(() => assertCacheOutsideVault(vaultDir, workspace.cacheRoot)).not.toThrow();
    expect(() =>
      assertCacheOutsideVault(vaultDir, path.join(workspace.root, "other")),
    ).not.toThrow();
    expect(() =>
      assertCacheOutsideVault(vaultDir, path.join(workspace.root, "..", "elsewhere")),
    ).not.toThrow();
  });
});
