import { describe, expect, it } from "vitest";
import {
  AiProviderIdSchema,
  BowerError,
  buildMediaBlobUrl,
  buildMediaThumbUrl,
  DesignTokensDtcgSchema,
  isSafeId,
  isSafeSlug,
  isSha256Hex,
  VaultManifestSchema,
} from "./index.js";

describe("@bower/shared schemas & validation", () => {
  it("validates strict VaultManifestSchema and rejects credential fields", () => {
    const valid = VaultManifestSchema.safeParse({
      schemaVersion: 1,
      vaultId: "550e8400-e29b-41d4-a716-446655440000",
      name: "Studio Vault",
      createdAt: "2026-12-14T00:00:00.000Z",
      updatedAt: "2026-12-14T00:00:00.000Z",
    });
    expect(valid.success).toBe(true);

    const withApiKey = VaultManifestSchema.safeParse({
      schemaVersion: 1,
      vaultId: "550e8400-e29b-41d4-a716-446655440000",
      name: "Studio Vault",
      createdAt: "2026-12-14T00:00:00.000Z",
      updatedAt: "2026-12-14T00:00:00.000Z",
      apiKey: "sk-secret",
    });
    expect(withApiKey.success).toBe(false);
  });

  it("enforces DesignTokensDtcgSchema discrete scales and contrast guardrail", () => {
    const valid = DesignTokensDtcgSchema.parse({
      spacingScale: "comfortable",
      radiusScale: "subtle",
      elevationScale: "layered",
      neutralWarmth: "neutral",
      color: {
        primary: { $value: "oklch(0.55 0.2 255)", $type: "color" },
      },
    });
    expect(valid.minContrastRatio).toBe(4.5);
    expect(valid.neutralWarmth).toBe("neutral");

    const lowContrast = DesignTokensDtcgSchema.safeParse({
      spacingScale: "compact",
      radiusScale: "sharp",
      elevationScale: "flat",
      neutralWarmth: "cool",
      minContrastRatio: 3.0,
    });
    expect(lowContrast.success).toBe(false);
  });

  it("restricts AiProviderIdSchema strictly to openai-compatible and gemini", () => {
    expect(AiProviderIdSchema.safeParse("openai-compatible").success).toBe(true);
    expect(AiProviderIdSchema.safeParse("gemini").success).toBe(true);
    expect(AiProviderIdSchema.safeParse("anthropic").success).toBe(false);
    expect(AiProviderIdSchema.safeParse("openai").success).toBe(false);
    expect(AiProviderIdSchema.safeParse("volcengine").success).toBe(false);
  });

  it("validates slug, id, sha256, and bower-media URLs", () => {
    expect(isSafeSlug("apple-studio-v3")).toBe(true);
    expect(isSafeSlug("../escape")).toBe(false);
    expect(isSafeSlug("Upper_Case")).toBe(false);

    expect(isSafeId("insp_01ABCDEF")).toBe(true);
    expect(isSafeId("../bad")).toBe(false);

    const sha = "a".repeat(64);
    expect(isSha256Hex(sha)).toBe(true);
    expect(isSha256Hex("A".repeat(64))).toBe(false);
    expect(isSha256Hex("abc")).toBe(false);

    expect(buildMediaBlobUrl(sha)).toBe(`bower-media://blob/${sha}`);
    expect(buildMediaThumbUrl(sha)).toBe(`bower-media://thumb/${sha}`);
    expect(() => buildMediaBlobUrl("not-a-sha")).toThrow(BowerError);
  });
});
