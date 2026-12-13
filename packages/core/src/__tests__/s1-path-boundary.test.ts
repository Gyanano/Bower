import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BowerError } from "@bower/shared";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertCacheOutsideVault,
  assertCredentialsOutsideVault,
  assertPathInside,
  CasStore,
  isPathInsideOrEqual,
  resolveCanonicalPath,
  SqliteIndexManager,
  VaultManager,
  writeFileAtomic,
} from "../index.js";

const LINK_TYPE = process.platform === "win32" ? "junction" : "dir";

describe("[S1] canonical path boundary & symlink/junction isolation", () => {
  const tempRoots: string[] = [];
  const openVaults: VaultManager[] = [];

  async function makeTempRoot(): Promise<string> {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-s1-"));
    tempRoots.push(dir);
    return dir;
  }

  afterEach(async () => {
    for (const vm of openVaults.splice(0)) {
      vm.close();
    }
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

  it("[S1c] refuses deleting symlink/junction aliases inside tastes/components without touching real targets", async () => {
    const root = await makeTempRoot();
    const vaultDir = path.join(root, "vault");
    const cacheRoot = path.join(root, "cache");
    const vault = new VaultManager({ cacheRootOverride: cacheRoot });
    openVaults.push(vault);
    await vault.open(vaultDir, { name: "S1c Vault", createIfMissing: true });

    const png = await sharp({
      create: { width: 120, height: 90, channels: 3, background: { r: 20, g: 130, b: 240 } },
    })
      .png()
      .toBuffer();
    const imported = await vault.importImage({
      bytesBase64: png.toString("base64"),
      fileName: "anchor.png",
      title: "Anchor Blob",
    });

    await vault.upsertTaste({
      slug: "real-taste",
      name: "Real Taste",
      tokens: {
        spacingScale: "comfortable",
        radiusScale: "subtle",
        elevationScale: "layered",
        neutralWarmth: "neutral",
      },
    });
    await vault.upsertComponent({
      slug: "real-comp",
      name: "Real Comp",
      category: "surfaces",
      code: "export function RealComp() { return <div />; }\n",
    });

    const realTasteManifest = await fsp.readFile(
      path.join(vaultDir, "tastes", "real-taste", "manifest.json"),
    );
    const realCompCode = await fsp.readFile(
      path.join(vaultDir, "components", "real-comp", "Component.tsx"),
    );
    const realBlobPath = vault.resolveBlobFile(imported.inspiration.blobSha256).absPath;
    const realBlobBytes = await fsp.readFile(realBlobPath);

    // Create junction/symlink aliases pointing both to sibling entities and to inspirations/blobs.
    fs.symlinkSync(
      path.join(vaultDir, "tastes", "real-taste"),
      path.join(vaultDir, "tastes", "alias-taste"),
      LINK_TYPE,
    );
    fs.symlinkSync(
      path.join(vaultDir, "inspirations", "blobs"),
      path.join(vaultDir, "tastes", "blobs-alias"),
      LINK_TYPE,
    );
    fs.symlinkSync(
      path.join(vaultDir, "components", "real-comp"),
      path.join(vaultDir, "components", "alias-comp"),
      LINK_TYPE,
    );
    fs.symlinkSync(
      path.join(vaultDir, "inspirations", "blobs"),
      path.join(vaultDir, "components", "blobs-alias"),
      LINK_TYPE,
    );

    await expect(vault.deleteTaste("alias-taste")).rejects.toMatchObject({
      code: "PATH_TRAVERSAL",
    });
    await expect(vault.deleteTaste("blobs-alias")).rejects.toMatchObject({
      code: "PATH_TRAVERSAL",
    });
    await expect(vault.deleteComponent("alias-comp")).rejects.toMatchObject({
      code: "PATH_TRAVERSAL",
    });
    await expect(vault.deleteComponent("blobs-alias")).rejects.toMatchObject({
      code: "PATH_TRAVERSAL",
    });

    expect(
      (await fsp.readFile(path.join(vaultDir, "tastes", "real-taste", "manifest.json"))).equals(
        realTasteManifest,
      ),
    ).toBe(true);
    expect(
      (await fsp.readFile(path.join(vaultDir, "components", "real-comp", "Component.tsx"))).equals(
        realCompCode,
      ),
    ).toBe(true);
    expect((await fsp.readFile(realBlobPath)).equals(realBlobBytes)).toBe(true);
  });

  it("[S1a] rejects <cacheDir>/thumbs symlinked/junctioned outside cache or into Vault during import & GC", async () => {
    const root = await makeTempRoot();
    const vaultDir = path.join(root, "vault");
    const cacheRoot = path.join(root, "cache");
    const externalDir = path.join(root, "external-thumbs-target");
    await fsp.mkdir(externalDir, { recursive: true });
    await fsp.writeFile(path.join(externalDir, "sentinel.txt"), "keep-me-intact", "utf8");

    const vault = new VaultManager({ cacheRootOverride: cacheRoot });
    openVaults.push(vault);
    const status = await vault.open(vaultDir, { name: "S1a Vault", createIfMissing: true });
    const cacheDir = status.cacheDir;
    if (!cacheDir) throw new Error("Expected cacheDir");

    const pngA = await sharp({
      create: { width: 160, height: 120, channels: 3, background: { r: 240, g: 80, b: 20 } },
    })
      .png()
      .toBuffer();
    const pngB = await sharp({
      create: { width: 160, height: 120, channels: 3, background: { r: 30, g: 190, b: 90 } },
    })
      .png()
      .toBuffer();
    const first = await vault.importImage({
      bytesBase64: pngA.toString("base64"),
      fileName: "a.png",
      title: "First",
    });

    // Replace <cacheDir>/thumbs with a junction to externalDir containing sentinel.txt.
    const thumbsRoot = path.join(cacheDir, "thumbs");
    await fsp.rm(thumbsRoot, { recursive: true, force: true });
    fs.symlinkSync(externalDir, thumbsRoot, LINK_TYPE);

    await expect(
      vault.importImage({
        bytesBase64: pngB.toString("base64"),
        fileName: "b.png",
        title: "Second",
      }),
    ).rejects.toMatchObject({ code: "PATH_TRAVERSAL" });
    expect(await fsp.readdir(externalDir)).toEqual(["sentinel.txt"]);

    // GC must also fail closed without touching sentinel.txt.
    await vault.deleteInspiration({ id: first.inspiration.id, collectGarbage: false });
    await expect(vault.collectGarbage()).rejects.toMatchObject({ code: "PATH_TRAVERSAL" });
    expect(await fsp.readFile(path.join(externalDir, "sentinel.txt"), "utf8")).toBe(
      "keep-me-intact",
    );

    // Pointing <cacheDir>/thumbs back into Vault via junction/symlink must also fail closed.
    await fsp.rm(thumbsRoot, { recursive: true, force: true });
    fs.symlinkSync(path.join(vaultDir, "boards"), thumbsRoot, LINK_TYPE);
    await expect(vault.collectGarbage()).rejects.toMatchObject({ code: "PATH_TRAVERSAL" });
    expect(fs.existsSync(path.join(vaultDir, "boards"))).toBe(true);
  });

  it("[S1b] validates all Vault layout subpaths BEFORE any mkdir so escaping inspirations creates zero dirs", async () => {
    const root = await makeTempRoot();
    const candidateVaultDir = path.join(root, "candidate-vault");
    const outsideEmptyDir = path.join(root, "outside-empty");
    const cacheRoot = path.join(root, "cache");
    await fsp.mkdir(candidateVaultDir, { recursive: true });
    await fsp.mkdir(outsideEmptyDir, { recursive: true });

    fs.symlinkSync(outsideEmptyDir, path.join(candidateVaultDir, "inspirations"), LINK_TYPE);

    const vault = new VaultManager({ cacheRootOverride: cacheRoot });
    openVaults.push(vault);
    await expect(
      vault.open(candidateVaultDir, { name: "Evil Layout", createIfMissing: true }),
    ).rejects.toMatchObject({ code: "PATH_TRAVERSAL" });

    expect(await fsp.readdir(outsideEmptyDir)).toEqual([]);
    expect(fs.existsSync(path.join(candidateVaultDir, "vault.json"))).toBe(false);
    expect(fs.existsSync(path.join(candidateVaultDir, "boards"))).toBe(false);
  });
});
