import fsp from "node:fs/promises";
import path from "node:path";
import { type DesignTokensDtcgInput, deriveTasteTokens } from "@bower/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanupTestEnvironment,
  createTempWorkspace,
  openTestVault,
  readJson,
} from "./test-fixtures.js";

afterEach(async () => {
  await cleanupTestEnvironment();
});

function makeTokens(overrides: Partial<DesignTokensDtcgInput> = {}): DesignTokensDtcgInput {
  return {
    spacingScale: "balanced",
    radiusScale: "rounded",
    elevationScale: "glass",
    neutralWarmth: "neutral",
    ...overrides,
  };
}

describe("GYA-32 saved rounded radius survives reopen", () => {
  it("persists rounded and reads it back as rounded", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "GYA-32 Rounded Vault" });
    const tokens = deriveTasteTokens({
      paletteOklch: ["oklch(0.55 0.19 255)", "oklch(0.9 0.02 100)"],
      spacingScale: "balanced",
      radiusScale: "rounded",
      elevationScale: "glass",
      neutralWarmth: "neutral",
    }).tokens;
    await vault.upsertTaste({
      slug: "rounded-taste",
      name: "Rounded Taste",
      tokens,
      customNotes: "Keep rounded.",
    });
    const disk = await readJson<Record<string, unknown>>(
      path.join(workspace.vaultDir, "tastes", "rounded-taste", "tokens.json"),
    );
    expect(disk.radiusScale).toBe("rounded");

    const detail = await vault.getTaste("rounded-taste");
    expect(detail?.tokens.radiusScale).toBe("rounded");

    // Legacy alias `pill` still maps to rounded; legacy `subtle` maps to restrained.
    const tokensPath = path.join(workspace.vaultDir, "tastes", "rounded-taste", "tokens.json");
    await fsp.writeFile(tokensPath, JSON.stringify({ ...disk, radiusScale: "pill" }), "utf8");
    const pill = await vault.getTaste("rounded-taste");
    expect(pill?.tokens.radiusScale).toBe("rounded");

    await fsp.writeFile(tokensPath, JSON.stringify({ ...disk, radiusScale: "subtle" }), "utf8");
    const subtle = await vault.getTaste("rounded-taste");
    expect(subtle?.tokens.radiusScale).toBe("restrained");
  });

  it("accepts rounded through upsertTaste schema validation", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "GYA-32 Schema Vault" });
    const detail = await vault.upsertTaste({
      slug: "rounded-two",
      name: "Rounded Two",
      tokens: makeTokens({ radiusScale: "rounded" }),
    });
    expect(detail.tokens.radiusScale).toBe("rounded");
  });
});
