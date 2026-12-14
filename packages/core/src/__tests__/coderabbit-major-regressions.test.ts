import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { BowerError, type DesignTokensDtcgInput, type VaultManifest } from "@bower/shared";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_PERSONAL_TASTE_SLUG, VaultManager } from "../index.js";
import {
  cleanupTestEnvironment,
  createSamplePng,
  createTempWorkspace,
  openTestVault,
  readJson,
} from "./test-fixtures.js";

function makeBaseTokens(overrides: Partial<DesignTokensDtcgInput> = {}): DesignTokensDtcgInput {
  return {
    spacingScale: "balanced",
    radiusScale: "restrained",
    elevationScale: "glass",
    neutralWarmth: "neutral",
    ...overrides,
  };
}

afterEach(async () => {
  await cleanupTestEnvironment();
});

describe("CodeRabbit PR #18 major regressions", () => {
  it("reads legacy Taste token scales with compatibility mapping and preserves personal notes", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "Legacy Taste Vault" });

    await vault.upsertTaste({
      slug: "legacy-taste",
      name: "Legacy Taste",
      tokens: makeBaseTokens(),
      customNotes: "Keep the personal note intact.",
    });
    const tokensPath = path.join(workspace.vaultDir, "tastes", "legacy-taste", "tokens.json");
    const rawTokens = await readJson<Record<string, unknown>>(tokensPath);
    await fsp.writeFile(
      tokensPath,
      JSON.stringify({
        ...rawTokens,
        spacingScale: "comfortable",
        radiusScale: "subtle",
        elevationScale: "layered",
      }),
      "utf8",
    );

    const detail = await vault.getTaste("legacy-taste");
    expect(detail?.tokens.spacingScale).toBe("balanced");
    expect(detail?.tokens.radiusScale).toBe("restrained");
    expect(detail?.tokens.elevationScale).toBe("elevated");
    expect(detail?.designMd).toContain("Keep the personal note intact.");
  });

  it("keeps a committed Vault open when starter demo seeding fails and retries cleanly on reopen", async () => {
    const workspace = await createTempWorkspace();
    let failOnce = true;
    const vault = new VaultManager({
      cacheRootOverride: workspace.cacheRoot,
      testHooks: {
        beforeStarterDemoWrite: ({ target, id }) => {
          if (failOnce && target === "inspiration" && id === "demo-insp-02") {
            failOnce = false;
            throw new BowerError("ATOMIC_WRITE_FAILED", "Simulated starter demo write failure");
          }
        },
      },
    });
    try {
      const status = await vault.open(workspace.vaultDir, {
        name: "Seed Retry Vault",
        createIfMissing: true,
        seedStarterDemo: true,
      });
      expect(status.isOpen).toBe(true);
      expect(status.manifest?.starterDemoSeeded).toBeUndefined();
      const manifest = await readJson<VaultManifest>(path.join(workspace.vaultDir, "vault.json"));
      expect(manifest.starterDemoSeeded).toBeUndefined();
      expect(vault.listBoards().map((board) => board.slug)).toContain("starter-demo");
    } finally {
      vault.close();
    }

    const reopened = new VaultManager({ cacheRootOverride: workspace.cacheRoot });
    try {
      const reopenedStatus = await reopened.open(workspace.vaultDir, {
        createIfMissing: false,
        seedStarterDemo: true,
      });
      expect(reopenedStatus.isOpen).toBe(true);
      expect(reopenedStatus.manifest?.starterDemoSeeded).toBe(true);
      expect(reopenedStatus.counts.inspirations).toBe(5);
    } finally {
      reopened.close();
    }
  });

  it("does not overwrite personal assets when retrying an incomplete starter demo seed", async () => {
    const workspace = await createTempWorkspace();
    let failOnce = true;
    const vault = new VaultManager({
      cacheRootOverride: workspace.cacheRoot,
      testHooks: {
        beforeStarterDemoWrite: ({ target, id }) => {
          if (failOnce && target === "inspiration" && id === "demo-insp-02") {
            failOnce = false;
            throw new BowerError("ATOMIC_WRITE_FAILED", "Simulated starter demo write failure");
          }
        },
      },
    });
    try {
      await vault.open(workspace.vaultDir, {
        name: "Seed Preservation Vault",
        createIfMissing: true,
        seedStarterDemo: true,
      });
      const png = await createSamplePng({ width: 80, height: 80 });
      const imported = await vault.importImage({
        bytesBase64: png.toString("base64"),
        title: "Personal Sentinel",
      });
      expect(imported.inspiration.title).toBe("Personal Sentinel");
    } finally {
      vault.close();
    }

    const reopened = new VaultManager({ cacheRootOverride: workspace.cacheRoot });
    try {
      await reopened.open(workspace.vaultDir, {
        createIfMissing: false,
        seedStarterDemo: true,
      });
      expect(reopened.getStatus().manifest?.starterDemoSeeded).toBeUndefined();
      expect(
        reopened
          .listInspirations({ includeDemo: true })
          .some((item) => item.title === "Personal Sentinel"),
      ).toBe(true);
      expect(reopened.getStatus().counts.inspirations).toBeLessThan(5);
    } finally {
      reopened.close();
    }
  });

  it("keeps optional personal Taste setup failure from failing a committed import and stays retryable", async () => {
    const workspace = await createTempWorkspace();
    let failOnce = true;
    const vault = new VaultManager({
      cacheRootOverride: workspace.cacheRoot,
      testHooks: {
        beforeAutoTasteWrite: ({ file }) => {
          if (failOnce && file === "tokens.json") {
            failOnce = false;
            throw new BowerError("ATOMIC_WRITE_FAILED", "Simulated Taste tokens failure");
          }
        },
      },
    });
    try {
      await vault.open(workspace.vaultDir, {
        name: "Taste Setup Failure Vault",
        createIfMissing: true,
        seedStarterDemo: false,
      });
      const png = await createSamplePng({ width: 90, height: 90, rgb: [20, 90, 200] });
      const first = await vault.importImage({
        bytesBase64: png.toString("base64"),
        title: "Committed Import",
      });
      expect(first.inspiration.title).toBe("Committed Import");
      expect(await vault.getTaste(DEFAULT_PERSONAL_TASTE_SLUG)).toBeNull();
      expect(
        fs.existsSync(
          path.join(workspace.vaultDir, "tastes", DEFAULT_PERSONAL_TASTE_SLUG, "manifest.json"),
        ),
      ).toBe(false);

      const secondPng = await createSamplePng({ width: 90, height: 90, rgb: [200, 80, 20] });
      await vault.importImage({
        bytesBase64: secondPng.toString("base64"),
        title: "Second Import",
      });
      const taste = await vault.getTaste(DEFAULT_PERSONAL_TASTE_SLUG);
      expect(taste?.manifest.version).toBe(1);
    } finally {
      vault.close();
    }
  });

  it("rejects locked Taste edits after deletion while keeping unlocked creation available", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "Taste Lock Vault" });
    const created = await vault.upsertTaste({
      slug: "locked-taste",
      name: "Locked Taste",
      tokens: makeBaseTokens(),
    });
    const instanceUid = created.manifest.instanceUid;
    if (!instanceUid) {
      throw new Error("Expected created Taste instanceUid");
    }
    await vault.deleteTaste("locked-taste");

    await expect(
      vault.upsertTaste({
        slug: "locked-taste",
        name: "Stale Locked Taste",
        tokens: makeBaseTokens(),
        expectedInstanceUid: instanceUid,
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: "ENTITY_INSTANCE_MISMATCH" });

    await expect(
      vault.upsertTaste({
        slug: "locked-taste",
        name: "Stale Version Taste",
        tokens: makeBaseTokens(),
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });

    const unlocked = await vault.upsertTaste({
      slug: "locked-taste",
      name: "Unlocked Recreate",
      tokens: makeBaseTokens(),
    });
    expect(unlocked.manifest.version).toBe(1);
    expect(unlocked.manifest.instanceUid).not.toBe(instanceUid);
  });
});
