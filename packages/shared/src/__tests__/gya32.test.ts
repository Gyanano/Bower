import { describe, expect, it } from "vitest";
import { DesignTokensDtcgSchema, normalizeLegacyDesignTokens } from "../index.js";

function baseTokens(overrides: Record<string, unknown> = {}) {
  return {
    spacingScale: "balanced",
    radiusScale: "restrained",
    elevationScale: "glass",
    neutralWarmth: "neutral",
    ...overrides,
  };
}

describe("GYA-32 radiusScale rounded compatibility", () => {
  it("keeps the current valid rounded value instead of downgrading it to soft", () => {
    const normalized = normalizeLegacyDesignTokens(
      baseTokens({ radiusScale: "rounded" }),
    ) as Record<string, unknown>;
    expect(normalized.radiusScale).toBe("rounded");
    expect(DesignTokensDtcgSchema.parse(baseTokens({ radiusScale: "rounded" })).radiusScale).toBe(
      "rounded",
    );
  });

  it("still maps legacy radius aliases without clobbering current enum values", () => {
    const legacy = normalizeLegacyDesignTokens(
      baseTokens({ radiusScale: "pill", spacingScale: "spacious", elevationScale: "layered" }),
    ) as Record<string, unknown>;
    expect(legacy.radiusScale).toBe("rounded");
    expect(legacy.spacingScale).toBe("airy");
    expect(legacy.elevationScale).toBe("elevated");

    const subtle = normalizeLegacyDesignTokens(baseTokens({ radiusScale: "subtle" })) as Record<
      string,
      unknown
    >;
    expect(subtle.radiusScale).toBe("restrained");

    const soft = normalizeLegacyDesignTokens(baseTokens({ radiusScale: "soft" })) as Record<
      string,
      unknown
    >;
    expect(soft.radiusScale).toBe("soft");
  });
});
