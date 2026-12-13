import { describe, expect, it } from "vitest";
import {
  AI_PROVIDER_IDS,
  AiProviderIdSchema,
  assertSafeId,
  assertSafeSlug,
  assertSha256Hex,
  BoardEntitySchema,
  BowerError,
  buildMediaBlobUrl,
  buildMediaThumbUrl,
  ComponentMetaSchema,
  DesignTokensDtcgSchema,
  InspirationMetaSchema,
  isSafeId,
  isSafeSlug,
  isSha256Hex,
  SAFE_ID_REGEX,
  SAFE_SLUG_REGEX,
  SHA256_HEX_REGEX,
  TasteManifestSchema,
  VaultManifestSchema,
} from "../index.js";
import {
  FIXED_TIMESTAMP,
  makeBoardEntity,
  makeComponentMeta,
  makeDesignTokens,
  makeInspirationMeta,
  makeTasteManifest,
  makeVaultManifest,
  SECOND_SHA256,
  SECOND_TIMESTAMP,
  VALID_SHA256,
} from "./test-fixtures.js";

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

describe("VaultManifest strict schema", () => {
  it("accepts a valid vault.json payload", () => {
    const parsed = VaultManifestSchema.parse(makeVaultManifest());
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.name).toBe("Studio Vault");
    expect(parsed.updatedAt).toBe(SECOND_TIMESTAMP);
  });

  it.each(["apiKey", "secret", "token"])("rejects extra credential field %s", (field) => {
    const result = VaultManifestSchema.safeParse({ ...makeVaultManifest(), [field]: "sk-secret" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.code).toBe("unrecognized_keys");
    }
  });

  it("rejects wrong schemaVersion, non-uuid vaultId, blank name and bad timestamps", () => {
    expect(
      VaultManifestSchema.safeParse({ ...makeVaultManifest(), schemaVersion: 2 }).success,
    ).toBe(false);
    expect(
      VaultManifestSchema.safeParse({ ...makeVaultManifest(), vaultId: "not-a-uuid" }).success,
    ).toBe(false);
    expect(VaultManifestSchema.safeParse({ ...makeVaultManifest(), name: "   " }).success).toBe(
      false,
    );
    expect(
      VaultManifestSchema.safeParse({ ...makeVaultManifest(), createdAt: "2026-12-14 00:00:00" })
        .success,
    ).toBe(false);
    expect(
      VaultManifestSchema.safeParse({ ...makeVaultManifest(), name: "x".repeat(121) }).success,
    ).toBe(false);
  });
});

describe("path-safety regexes and assert helpers", () => {
  it("SAFE_SLUG_REGEX accepts 1-64 char lowercase slugs and rejects traversal", () => {
    const maxSlug = `a${"b".repeat(62)}c`;
    expect(maxSlug).toHaveLength(64);

    for (const valid of ["a", "a1", "apple-studio-v3", maxSlug]) {
      expect(SAFE_SLUG_REGEX.test(valid)).toBe(true);
      expect(isSafeSlug(valid)).toBe(true);
    }

    const invalid = [
      "",
      "../escape",
      "..",
      "a/b",
      "a\\b",
      "Upper_Case",
      "-leading",
      "trailing-",
      "with space",
      `${maxSlug}d`,
      "café",
    ];
    for (const value of invalid) {
      expect(SAFE_SLUG_REGEX.test(value)).toBe(false);
      expect(isSafeSlug(value)).toBe(false);
    }
    expect(maxSlug.length + 1).toBe(65);
  });

  it("SAFE_ID_REGEX accepts alphanumeric ids with inner _ and - and rejects escapes", () => {
    const maxId = "a".repeat(64);
    for (const valid of ["a", "insp_01ABCDEF", "abc-DEF_09", maxId]) {
      expect(SAFE_ID_REGEX.test(valid)).toBe(true);
      expect(isSafeId(valid)).toBe(true);
    }

    for (const invalid of [
      "",
      "../bad",
      "a b",
      "a/b",
      "a\\b",
      "_leading",
      "-leading",
      `${maxId}a`,
    ]) {
      expect(SAFE_ID_REGEX.test(invalid)).toBe(false);
      expect(isSafeId(invalid)).toBe(false);
    }
  });

  it("SHA256_HEX_REGEX accepts only 64 lowercase hex chars", () => {
    expect(SHA256_HEX_REGEX.test(VALID_SHA256)).toBe(true);
    expect(SHA256_HEX_REGEX.test(SECOND_SHA256)).toBe(true);
    expect(isSha256Hex(VALID_SHA256)).toBe(true);

    const invalid = [
      "",
      "abc",
      VALID_SHA256.toUpperCase(),
      VALID_SHA256.slice(0, 63),
      `${VALID_SHA256}0`,
      `../${VALID_SHA256}`,
      `${VALID_SHA256}/../x`,
      ` ${VALID_SHA256}`,
      "g".repeat(64),
    ];
    for (const value of invalid) {
      expect(SHA256_HEX_REGEX.test(value)).toBe(false);
      expect(isSha256Hex(value)).toBe(false);
    }
  });

  it("assert helpers throw typed BowerErrors", () => {
    expect(assertSafeSlug("minimal-grid")).toBe("minimal-grid");
    expect(assertSafeId("insp_01abcdef")).toBe("insp_01abcdef");
    expect(assertSha256Hex(VALID_SHA256)).toBe(VALID_SHA256);

    expectBowerError(() => assertSafeSlug("../escape"), "INVALID_SLUG");
    expectBowerError(() => assertSafeId("../../etc/passwd"), "INVALID_ID");
    expectBowerError(() => assertSha256Hex("A".repeat(64)), "INVALID_SHA256");
  });
});

describe("AiProviderId v1 allow-list", () => {
  it("exports exactly the two supported providers", () => {
    expect(AI_PROVIDER_IDS).toEqual(["openai-compatible", "gemini"]);
  });

  it("accepts openai-compatible and gemini only", () => {
    expect(AiProviderIdSchema.parse("openai-compatible")).toBe("openai-compatible");
    expect(AiProviderIdSchema.parse("gemini")).toBe("gemini");

    for (const rejected of [
      "anthropic",
      "ark",
      "openai",
      "gemini-pro",
      "Gemini",
      "",
      "volcengine",
    ]) {
      expect(AiProviderIdSchema.safeParse(rejected).success).toBe(false);
    }
  });
});

describe("DesignTokensDtcg discrete scales and contrast guardrail", () => {
  it("parses a full DTCG token set", () => {
    const tokens = DesignTokensDtcgSchema.parse(makeDesignTokens());
    expect(tokens.spacingScale).toBe("comfortable");
    expect(tokens.radiusScale).toBe("subtle");
    expect(tokens.elevationScale).toBe("layered");
    expect(tokens.neutralWarmth).toBe("neutral");
    expect(tokens.minContrastRatio).toBe(4.5);
    expect(Object.keys(tokens.color)).toEqual(["primary", "surface"]);
  });

  it("defaults minContrastRatio to 4.5 and empty token groups", () => {
    const tokens = DesignTokensDtcgSchema.parse({
      spacingScale: "compact",
      radiusScale: "sharp",
      elevationScale: "flat",
      neutralWarmth: "cool",
    });
    expect(tokens.minContrastRatio).toBe(4.5);
    expect(tokens.color).toEqual({});
    expect(tokens.typography).toEqual({});
    expect(tokens.motion).toEqual({});
  });

  it("supports exactly three neutral warmth levels", () => {
    for (const warmth of ["cool", "neutral", "warm"] as const) {
      expect(
        DesignTokensDtcgSchema.safeParse(makeDesignTokens({ neutralWarmth: warmth })).success,
      ).toBe(true);
    }
    expect(
      DesignTokensDtcgSchema.safeParse(makeDesignTokens({ neutralWarmth: "hot" as never })).success,
    ).toBe(false);
  });

  it("rejects off-scale discrete values", () => {
    for (const patch of [
      { spacingScale: "huge" },
      { radiusScale: "blob" },
      { elevationScale: "max" },
    ]) {
      expect(DesignTokensDtcgSchema.safeParse(makeDesignTokens(patch as never)).success).toBe(
        false,
      );
    }
  });

  it("enforces the 4.5:1 contrast guardrail floor", () => {
    expect(
      DesignTokensDtcgSchema.safeParse(makeDesignTokens({ minContrastRatio: 4.499 })).success,
    ).toBe(false);
    expect(
      DesignTokensDtcgSchema.safeParse(makeDesignTokens({ minContrastRatio: 4.5 })).success,
    ).toBe(true);
    expect(
      DesignTokensDtcgSchema.safeParse(makeDesignTokens({ minContrastRatio: 7 })).success,
    ).toBe(true);
  });

  it("rejects unknown top-level keys and malformed token leaves", () => {
    expect(
      DesignTokensDtcgSchema.safeParse({ ...makeDesignTokens(), extraGroup: {} }).success,
    ).toBe(false);
    expect(
      DesignTokensDtcgSchema.safeParse(makeDesignTokens({ color: { broken: {} as never } }))
        .success,
    ).toBe(false);
  });
});

describe("entity schemas are strict and path-safe", () => {
  it("InspirationMeta round-trips and applies defaults", () => {
    const meta = makeInspirationMeta();
    const parsed = InspirationMetaSchema.parse(meta);
    expect(parsed.status).toBe("active");
    expect(parsed.boardSlugs).toEqual(["minimal-grid"]);

    const minimal = InspirationMetaSchema.parse({
      id: "insp_01abcdef",
      blobSha256: VALID_SHA256,
      mimeType: "image/webp",
      ext: "webp",
      sizeBytes: 1,
      title: "Tiny",
      captureSource: "paste",
      createdAt: FIXED_TIMESTAMP,
      updatedAt: FIXED_TIMESTAMP,
    });
    expect(minimal.notes).toBe("");
    expect(minimal.tags).toEqual([]);
    expect(minimal.paletteOklch).toEqual([]);
    expect(minimal.status).toBe("active");
  });

  it("InspirationMeta rejects unsafe ids, bad digests, extra fields and non-positive sizes", () => {
    const cases: Array<Record<string, unknown>> = [
      { ...makeInspirationMeta(), id: "../escape" },
      { ...makeInspirationMeta(), blobSha256: "A".repeat(64) },
      { ...makeInspirationMeta(), sizeBytes: 0 },
      { ...makeInspirationMeta(), mimeType: "image/svg+xml" },
      { ...makeInspirationMeta(), ext: "svg" },
      { ...makeInspirationMeta(), captureSource: "webcam" },
      { ...makeInspirationMeta(), status: "deleted" },
      { ...makeInspirationMeta(), boardSlugs: ["../escape"] },
      { ...makeInspirationMeta(), apiKey: "sk-secret" },
      { ...makeInspirationMeta(), sourcePageUrl: "javascript:alert(1)" },
    ];
    for (const payload of cases) {
      expect(InspirationMetaSchema.safeParse(payload).success).toBe(false);
    }
  });

  it("BoardEntity accepts valid boards and rejects extra/unsafe fields", () => {
    expect(BoardEntitySchema.parse(makeBoardEntity()).slug).toBe("minimal-grid");
    expect(BoardEntitySchema.safeParse({ ...makeBoardEntity(), slug: "Bad Slug" }).success).toBe(
      false,
    );
    expect(BoardEntitySchema.safeParse({ ...makeBoardEntity(), extra: true }).success).toBe(false);
    expect(BoardEntitySchema.safeParse({ ...makeBoardEntity(), name: "" }).success).toBe(false);
  });

  it("TasteManifest applies defaults and rejects unknown keys", () => {
    const parsed = TasteManifestSchema.parse({
      slug: "apple-studio",
      name: "Apple Studio",
      createdAt: FIXED_TIMESTAMP,
      updatedAt: FIXED_TIMESTAMP,
    });
    expect(parsed.summary).toBe("");
    expect(parsed.version).toBe(1);
    expect(parsed.sourceInspirationIds).toEqual([]);
    expect(TasteManifestSchema.safeParse({ ...makeTasteManifest(), tokenFile: "x" }).success).toBe(
      false,
    );
    expect(TasteManifestSchema.safeParse({ ...makeTasteManifest(), version: 0 }).success).toBe(
      false,
    );
  });

  it("ComponentMeta enforces react-tailwind framework and draft default", () => {
    const parsed = ComponentMetaSchema.parse({
      slug: "studio-card",
      name: "Studio Card",
      category: "surfaces",
      framework: "react-tailwind",
      createdAt: FIXED_TIMESTAMP,
      updatedAt: FIXED_TIMESTAMP,
    });
    expect(parsed.status).toBe("draft");
    expect(parsed.version).toBe(1);
    expect(
      ComponentMetaSchema.safeParse({ ...makeComponentMeta(), framework: "vue-sfc" }).success,
    ).toBe(false);
    expect(ComponentMetaSchema.safeParse({ ...makeComponentMeta(), status: "live" }).success).toBe(
      false,
    );
    expect(
      ComponentMetaSchema.safeParse({ ...makeComponentMeta(), tasteSlug: "../escape" }).success,
    ).toBe(false);
  });
});

describe("bower-media URL builders", () => {
  it("builds canonical blob and thumb URLs", () => {
    expect(buildMediaBlobUrl(VALID_SHA256)).toBe(`bower-media://blob/${VALID_SHA256}`);
    expect(buildMediaThumbUrl(VALID_SHA256)).toBe(`bower-media://thumb/${VALID_SHA256}`);
  });

  it("refuses non-canonical digests before they reach the protocol handler", () => {
    const rejected = [
      VALID_SHA256.toUpperCase(),
      VALID_SHA256.slice(0, 63),
      `${VALID_SHA256}f`,
      `../${VALID_SHA256}`,
      `${VALID_SHA256}/../../etc/passwd`,
      "",
    ];
    for (const value of rejected) {
      expectBowerError(() => buildMediaBlobUrl(value), "INVALID_SHA256");
      expectBowerError(() => buildMediaThumbUrl(value), "INVALID_SHA256");
    }
  });
});
