import { describe, expect, it } from "vitest";
import {
  adjustLightnessForContrast,
  BowerError,
  BridgeSseEventSchema,
  ClearDemoBoardInputSchema,
  ClipReceiptSchema,
  clampOklchToSrgbGamut,
  contrastRatioOklch,
  createMockBowerHostBridge,
  DESIGN_MD_DERIVED_END,
  DESIGN_MD_DERIVED_START,
  DimensionTagSchema,
  deriveTasteTokens,
  formatBridgePairingCode,
  formatOklch,
  hexToSrgb,
  ImportImageInputSchema,
  InspirationAiAnalysisSchema,
  normalizeBowerPlatform,
  parseBridgePairingCode,
  parseColorToOklch,
  parseOklchString,
  parsePersonalRulesFromDesignMd,
  RestoreDemoBoardInputSchema,
  renderTasteCssVariables,
  srgbToOklch,
  TasteManifestSchema,
  updatePersonalRulesInDesignMd,
  VaultEventSchema,
} from "../index.js";
import { FIXED_TIMESTAMP, makeTasteManifest, VALID_SHA256 } from "./test-fixtures.js";

describe("OKLCH color math and WCAG 2.1 contrast guardrails", () => {
  it("clips out-of-gamut colors while preserving L and H", () => {
    const outOfGamut = { L: 0.72, C: 0.42, H: 145 };
    const clipped = clampOklchToSrgbGamut(outOfGamut);
    expect(clipped.L).toBeCloseTo(0.72, 4);
    expect(clipped.H).toBeCloseTo(145, 4);
    expect(clipped.C).toBeGreaterThan(0.1);
    expect(clipped.C).toBeLessThan(outOfGamut.C);
  });

  it("adjusts foreground lightness while preserving Hue to reach >= 4.5:1", () => {
    const creamYellow = parseColorToOklch("#FDE68A");
    const lightBg = parseColorToOklch("#F7F6F2");

    expect(contrastRatioOklch(creamYellow, lightBg)).toBeLessThan(1.5);
    const readableAccentText = adjustLightnessForContrast(creamYellow, lightBg, 4.5);
    expect(readableAccentText.H).toBeCloseTo(creamYellow.H, 1);
    expect(
      contrastRatioOklch(parseOklchString(formatOklch(readableAccentText)), lightBg),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("rejects malformed OKLCH strings with VALIDATION_ERROR", () => {
    for (const bad of ["not-a-color", "oklch(1.5 0.2 120)", "oklch(0.5 -0.1 120)", "rgb(1,2,3)"]) {
      expect(() => parseOklchString(bad)).toThrow(BowerError);
    }
  });
});

describe("[T-B3] deriveTasteTokens polarity, warmth, and cream-yellow / neon-green fidelity", () => {
  it("keeps cream yellow #FDE68A 100% faithful on accent.primary while auto-flipping accent.fg and adjusting accent.text", () => {
    const creamHex = "#FDE68A";
    const expectedPrimary = formatOklch(clampOklchToSrgbGamut(srgbToOklch(hexToSrgb(creamHex))));

    const result = deriveTasteTokens({
      swatchOverrides: {
        primary: creamHex,
        background: "#F5F5F7",
      },
      spacingScale: "balanced",
      radiusScale: "restrained",
      elevationScale: "glass",
      neutralWarmth: "neutral",
    });

    expect(result.polarity).toBe("light");
    expect(result.tokens.color["accent.primary"]?.$value).toBe(expectedPrimary);
    expect(parseOklchString(String(result.tokens.color["accent.fg"]?.$value)).L).toBeLessThan(0.25);

    const auditFg = result.contrastAudit.find((a) => a.pair === "accent.fg on accent.primary");
    const auditAccentText = result.contrastAudit.find(
      (a) => a.pair === "accent.text on bg.surface",
    );
    expect(auditFg?.passed).toBe(true);
    expect(auditFg?.ratio).toBeGreaterThanOrEqual(4.5);
    expect(auditAccentText?.passed).toBe(true);
    expect(auditAccentText?.ratio).toBeGreaterThanOrEqual(4.5);
    expect(result.contrastAudit.every((item) => item.passed)).toBe(true);
  });

  it("keeps neon green #39FF14 100% faithful on accent.primary and passes all contrast audits", () => {
    const neonGreen = "#39FF14";
    const expectedPrimary = formatOklch(clampOklchToSrgbGamut(srgbToOklch(hexToSrgb(neonGreen))));

    const result = deriveTasteTokens({
      swatchOverrides: {
        primary: neonGreen,
        background: "#121318",
      },
      spacingScale: "airy",
      radiusScale: "rounded",
      elevationScale: "elevated",
      neutralWarmth: "cool",
    });

    expect(result.polarity).toBe("dark");
    expect(result.tokens.color["accent.primary"]?.$value).toBe(expectedPrimary);
    expect(parseOklchString(String(result.tokens.color["accent.fg"]?.$value)).L).toBeLessThan(0.25);
    expect(result.contrastAudit.every((item) => item.passed)).toBe(true);
  });

  it("auto-selects dark vs light surface system based on background L < 0.52 and never flips polarity under neutralWarmth", () => {
    for (const warmth of ["cool", "neutral", "warm"] as const) {
      const darkResult = deriveTasteTokens({
        swatchOverrides: { background: "#161820", primary: "#1E3A8A" },
        neutralWarmth: warmth,
        elevationScale: "glass",
      });
      expect(darkResult.polarity).toBe("dark");
      const darkCanvas = parseOklchString(String(darkResult.tokens.color["bg.canvas"]?.$value));
      const darkSurface = parseOklchString(String(darkResult.tokens.color["bg.surface"]?.$value));
      expect(darkCanvas.L).toBeLessThan(0.52);
      expect(darkSurface.L).toBeLessThan(0.52);
      expect(darkSurface.C).toBeLessThanOrEqual(0.014);
      expect(darkResult.contrastAudit.every((item) => item.passed)).toBe(true);

      // Deep blue primary flips accent.fg to bright white
      expect(
        parseOklchString(String(darkResult.tokens.color["accent.fg"]?.$value)).L,
      ).toBeGreaterThan(0.9);

      const lightResult = deriveTasteTokens({
        swatchOverrides: { background: "#F8F7F4", primary: "#1E3A8A" },
        neutralWarmth: warmth,
        elevationScale: "glass",
      });
      expect(lightResult.polarity).toBe("light");
      const lightCanvas = parseOklchString(String(lightResult.tokens.color["bg.canvas"]?.$value));
      const lightSurface = parseOklchString(String(lightResult.tokens.color["bg.surface"]?.$value));
      expect(lightCanvas.L).toBeGreaterThanOrEqual(0.52);
      expect(lightSurface.L).toBeGreaterThanOrEqual(0.52);
      expect(lightSurface.C).toBeLessThanOrEqual(0.014);
      expect(lightResult.contrastAudit.every((item) => item.passed)).toBe(true);
    }
  });

  it("emits semantic radius, spacing (0.85/1.0/1.2), glass borders, and :root CSS variables", () => {
    const compact = deriveTasteTokens({
      spacingScale: "compact",
      radiusScale: "sharp",
      elevationScale: "glass",
    });
    const airy = deriveTasteTokens({
      spacingScale: "airy",
      radiusScale: "rounded",
      elevationScale: "flat",
    });

    expect(compact.tokens.spacing.md?.$value).toBe("14px");
    expect(airy.tokens.spacing.md?.$value).toBe("19px");
    expect(compact.tokens.radius.md?.$value).toBe("4px");
    expect(airy.tokens.radius.md?.$value).toBe("20px");
    expect(airy.tokens.radius.sm?.$value).toBe("12px");
    expect(airy.tokens.radius.lg?.$value).toBe("28px");
    expect(String(compact.tokens.elevation.surface?.$value)).toContain("1px solid");

    const css = renderTasteCssVariables(compact.tokens);
    expect(css).toContain(":root {");
    expect(css).toContain("--bower-color-accent-primary:");
    expect(css).toContain("--bower-spacing-md: 14px;");
    expect(css).toContain("--bower-radius-pill: 9999px;");
  });
});

describe("DESIGN.md Personal Do/Don't sole write-source helpers", () => {
  it("parses and updates Personal Do / Don't while leaving derived upper block and freeform notes intact", () => {
    const initial = [
      DESIGN_MD_DERIVED_START,
      "# Studio Taste",
      "",
      "- **Version**: v1",
      DESIGN_MD_DERIVED_END,
      "",
      "## Custom Design Notes",
      "",
      "Keep hairline borders at 1px.",
      "",
      "## Personal Do",
      "",
      "- Old Do Rule",
      "",
      "## Personal Don't",
      "",
      "- Old Dont Rule",
      "",
    ].join("\r\n");

    expect(parsePersonalRulesFromDesignMd(initial)).toEqual({
      doRules: ["Old Do Rule"],
      dontRules: ["Old Dont Rule"],
    });

    const updated = updatePersonalRulesInDesignMd(initial, {
      doRules: ["Use tabular figures for metrics", "Keep 16px card padding"],
      dontRules: ["Never hide focus rings"],
    });

    expect(updated.startsWith(`${DESIGN_MD_DERIVED_START}\r\n# Studio Taste`)).toBe(true);
    expect(updated).toContain("Keep hairline borders at 1px.");
    expect(updated).toContain("\r\n## Personal Do\r\n");
    expect(parsePersonalRulesFromDesignMd(updated)).toEqual({
      doRules: ["Use tabular figures for metrics", "Keep 16px card padding"],
      dontRules: ["Never hide focus rings"],
    });
  });
});

describe("Phase 1 shared schemas, platform normalizer, bridge protocol, and mock bridge", () => {
  it("normalizes platforms cleanly without any Node runtime type dependency", () => {
    expect(normalizeBowerPlatform("win32")).toBe("win32");
    expect(normalizeBowerPlatform("darwin")).toBe("darwin");
    expect(normalizeBowerPlatform("linux")).toBe("linux");
    expect(normalizeBowerPlatform("freebsd")).toBe("other");
  });

  it("enforces TasteManifestSchema strictness (forbids personalRules) and validates new Phase 1 schemas", () => {
    expect(
      TasteManifestSchema.safeParse({
        ...makeTasteManifest(),
        personalRules: ["forbid duplicate source"],
      }).success,
    ).toBe(false);

    expect(
      TasteManifestSchema.parse({
        ...makeTasteManifest(),
        instanceUid: "550e8400-e29b-41d4-a716-446655440000",
        isDemo: false,
        swatchOverrides: { primary: "#FDE68A", background: "#121318" },
      }).swatchOverrides?.primary,
    ).toBe("#FDE68A");

    expect(DimensionTagSchema.safeParse("color").success).toBe(true);
    expect(DimensionTagSchema.safeParse("typography").success).toBe(false);

    expect(
      InspirationAiAnalysisSchema.parse({
        summary: "Warm editorial card",
        suggestedTags: ["editorial"],
        suggestedDimensions: ["layout"],
        provider: "gemini",
        model: "gemini-2.5-flash",
        analyzedAt: FIXED_TIMESTAMP,
      }).notes,
    ).toBe("");

    expect(
      ClipReceiptSchema.parse({
        schemaVersion: 1,
        clientClipId: "clip_01",
        contentSha256: VALID_SHA256,
        outcome: "created",
        inspirationId: "insp_01",
        createdAt: FIXED_TIMESTAMP,
      }).outcome,
    ).toBe("created");
  });

  it("validates VaultEvent, BridgeSseEvent privacy, pairing codes, and MockBowerHostBridge", async () => {
    expect(
      VaultEventSchema.safeParse({
        type: "vault:reconciled",
        vaultInstanceKey: VALID_SHA256,
        vaultEpoch: 2,
        ts: FIXED_TIMESTAMP,
        backfilledReceipts: 1,
        counts: { inspirations: 3, boards: 1, tastes: 1, components: 0 },
      }).success,
    ).toBe(true);

    expect(
      BridgeSseEventSchema.safeParse({
        type: "clip:synced",
        vaultOpen: true,
        syncedCountDelta: 1,
        ts: FIXED_TIMESTAMP,
      }).success,
    ).toBe(true);

    // BridgeSseEvent strictly rejects title/url/notes leakage
    expect(
      BridgeSseEventSchema.safeParse({
        type: "clip:synced",
        vaultOpen: true,
        ts: FIXED_TIMESTAMP,
        title: "Secret Inspiration Title",
      }).success,
    ).toBe(false);

    const code = formatBridgePairingCode({
      port: 39482,
      serverId: "srv_01",
      bridgeSecret: "BridgeSecretToken_123456",
    });
    expect(code).toBe("bower-pair:v1:39482:srv_01:BridgeSecretToken_123456");
    expect(parseBridgePairingCode(code)).toEqual({
      port: 39482,
      serverId: "srv_01",
      bridgeSecret: "BridgeSecretToken_123456",
    });
    expect(() => parseBridgePairingCode("bower-pair:v2:80:srv:secret")).toThrow(BowerError);

    const mock = createMockBowerHostBridge({ seedStarterDemo: true });
    const status = await mock.bridge.vault.getStatus();
    expect(status.isOpen).toBe(true);
    expect(status.counts.inspirations).toBe(2);
    const bridgeStatus = await mock.bridge.extensionBridge.getStatus();
    expect("pairingPayload" in bridgeStatus).toBe(false);
    expect("bridgeSecret" in bridgeStatus).toBe(false);

    // [A-N1] ImportImageInputSchema forbids direct clientClipId injection
    expect(
      ImportImageInputSchema.safeParse({
        bytesBase64: "AAAA",
        clientClipId: "clip_forbidden",
      }).success,
    ).toBe(false);

    // [B-1] ClearDemoBoardInputSchema requires session and MockBowerHostBridge enforces session match
    expect(ClearDemoBoardInputSchema.safeParse({}).success).toBe(false);
    await expect(
      mock.bridge.vault.clearDemoBoard({
        session: { vaultInstanceKey: status.vaultInstanceKey, vaultEpoch: status.vaultEpoch + 1 },
      }),
    ).rejects.toMatchObject({ code: "VAULT_TARGET_MISMATCH" });
    const clearedMock = await mock.bridge.vault.clearDemoBoard({
      session: { vaultInstanceKey: status.vaultInstanceKey, vaultEpoch: status.vaultEpoch },
    });
    expect(clearedMock.clearedCount).toBeGreaterThan(0);

    // [R2-N1] RestoreDemoBoardInputSchema and mock bridge enforce required expectedSession
    expect(RestoreDemoBoardInputSchema.safeParse(undefined).success).toBe(false);
    expect(RestoreDemoBoardInputSchema.safeParse({}).success).toBe(false);
    await expect(
      mock.bridge.vault.restoreDemoBoard(
        undefined as unknown as Parameters<typeof mock.bridge.vault.restoreDemoBoard>[0],
      ),
    ).rejects.toThrow();
    await expect(
      mock.bridge.vault.restoreDemoBoard({
        expectedSession: {
          vaultInstanceKey: status.vaultInstanceKey,
          vaultEpoch: status.vaultEpoch + 1,
        },
      }),
    ).rejects.toMatchObject({ code: "VAULT_TARGET_MISMATCH" });
    const restoredMock = await mock.bridge.vault.restoreDemoBoard({
      expectedSession: {
        vaultInstanceKey: status.vaultInstanceKey,
        vaultEpoch: status.vaultEpoch,
      },
    });
    expect(restoredMock.restored).toBe(true);
  });
});
