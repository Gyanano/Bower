import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BowerError } from "@bower/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertCacheOutsideVault,
  assertCredentialsOutsideVault,
  assertPathInside,
  CasStore,
  isPathInsideOrEqual,
  resolveCanonicalPath,
  SqliteIndexManager,
  writeFileAtomic,
} from "../index.js";

const LINK_TYPE = process.platform === "win32" ? "junction" : "dir";

describe("[S1] canonical path boundary & symlink/junction isolation", () => {
  const tempRoots: string[] = [];

  async function makeTempRoot(): Promise<string> {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-s1-"));
    tempRoots.push(dir);
    return dir;
  }

  afterEach(async () => {
    for (const dir of tempRoots.splice(0)) {
      await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("distinguishes full path segments so ..cache is inside Vault while siblings are outside", async () => {
    const root = await makeTempRoot();
    const vaultDir = path.join(root, "vault");
    await fsp.mkdir(vaultDir, { recursive: true });

    expect(isPathInsideOrEqual(vaultDir, path.join(vaultDir, "..cache"))).toBe(true);
    expect(isPathInsideOrEqual(vaultDir, path.join(vaultDir, "..cache", "nested"))).toBe(true);
    expect(isPathInsideOrEqual(vaultDir, path.join(root, "vault-cache"))).toBe(false);
    expect(isPathInsideOrEqual(vaultDir, path.join(root, "..sibling"))).toBe(false);

    expect(() => assertCacheOutsideVault(vaultDir, path.join(vaultDir, "..cache"))).toThrow(
      BowerError,
    );
    expect(() => assertCredentialsOutsideVault(vaultDir, path.join(vaultDir, "..cache"))).toThrow(
      BowerError,
    );
    expect(() => assertCacheOutsideVault(vaultDir, root)).toThrow(BowerError);

    expect(() => assertCacheOutsideVault(vaultDir, path.join(root, "vault-cache"))).not.toThrow();
    expect(() => assertCacheOutsideVault(vaultDir, path.join(root, "..sibling"))).not.toThrow();
  });

  it("blocks junctions/symlinks escaping Vault and uncreated nested dirs under them", async () => {
    const root = await makeTempRoot();
    const vaultDir = path.join(root, "vault");
    const outsideDir = path.join(root, "outside");
    await fsp.mkdir(path.join(vaultDir, "boards"), { recursive: true });
    await fsp.mkdir(outsideDir, { recursive: true });

    const escapeLink = path.join(vaultDir, "boards", "escape-link");
    fs.symlinkSync(outsideDir, escapeLink, LINK_TYPE);

    expect(() => assertPathInside(vaultDir, path.join(escapeLink, "evil.json"))).toThrow(
      BowerError,
    );
    expect(() =>
      assertPathInside(vaultDir, path.join(escapeLink, "uncreated", "deep", "evil.json")),
    ).toThrow(BowerError);

    await expect(
      writeFileAtomic(path.join(escapeLink, "uncreated", "deep", "evil.json"), "pwn", {
        rootDir: vaultDir,
      }),
    ).rejects.toMatchObject({ code: "PATH_TRAVERSAL" });
    expect(fs.existsSync(path.join(outsideDir, "uncreated"))).toBe(false);
  });

  it("blocks external junctions/symlinks pointing back into Vault for cache or SQLite", async () => {
    const root = await makeTempRoot();
    const vaultDir = path.join(root, "vault");
    const vaultSub = path.join(vaultDir, "sub");
    const outsideDir = path.join(root, "outside");
    await fsp.mkdir(vaultSub, { recursive: true });
    await fsp.mkdir(outsideDir, { recursive: true });

    const linkIntoVault = path.join(outsideDir, "into-vault");
    fs.symlinkSync(vaultSub, linkIntoVault, LINK_TYPE);

    expect(() => assertCacheOutsideVault(vaultDir, linkIntoVault)).toThrow(BowerError);
    expect(() =>
      assertCacheOutsideVault(vaultDir, path.join(linkIntoVault, "uncreated", "cache")),
    ).toThrow(BowerError);
    expect(() => new SqliteIndexManager(vaultDir, path.join(linkIntoVault, "nested"))).toThrow(
      BowerError,
    );
  });

  it("blocks dangling junctions/symlinks escaping Vault and symlinked CAS blobs", async () => {
    const root = await makeTempRoot();
    const vaultDir = path.join(root, "vault");
    const blobsDir = path.join(vaultDir, "inspirations", "blobs");
    const sha = "a".repeat(64);
    await fsp.mkdir(path.join(blobsDir, sha.slice(0, 2)), { recursive: true });

    const danglingTarget = path.join(root, "outside-dangling");
    const danglingLink = path.join(vaultDir, "dangling-escape");
    fs.symlinkSync(danglingTarget, danglingLink, LINK_TYPE);

    expect(resolveCanonicalPath(path.join(danglingLink, "nested", "x.json"))).toBe(
      path.join(resolveCanonicalPath(root), "outside-dangling", "nested", "x.json"),
    );
    expect(() => assertPathInside(vaultDir, path.join(danglingLink, "nested", "x.json"))).toThrow(
      BowerError,
    );

    // Symlinked/junctioned blob shard pointing outside blobs/ must fail closed.
    const externalShard = path.join(root, "external-shard");
    await fsp.mkdir(externalShard, { recursive: true });
    const fakeBlob = path.join(externalShard, `${sha}.png`);
    await fsp.writeFile(fakeBlob, "not-in-vault");

    const evilShardDir = path.join(blobsDir, "bb");
    fs.symlinkSync(externalShard, evilShardDir, LINK_TYPE);

    const cas = new CasStore(vaultDir);
    const evilSha = `bb${"a".repeat(62)}`;
    await fsp.writeFile(path.join(externalShard, `${evilSha}.png`), "evil");
    expect(() => cas.findBlobBySha256(evilSha)).toThrow(BowerError);
  });
});
