import type {
  BoardEntity,
  ComponentMeta,
  DesignTokensDtcgInput,
  InspirationMeta,
  TasteManifest,
  VaultManifest,
} from "../index.js";

/** Fixed, schema-valid lowercase SHA-256 digest used across shared fixtures. */
export const VALID_SHA256 = "9f2c4d1b7a5e8036c4b2a1908f7e6d5c4b3a291807f6e5d4c3b2a1908f7e6d5c";

/** Second distinct digest for "two blobs" scenarios. */
export const SECOND_SHA256 = "0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9";

export const VALID_VAULT_ID = "550e8400-e29b-41d4-a716-446655440000";

export const FIXED_TIMESTAMP = "2026-12-14T00:00:00.000Z";
export const SECOND_TIMESTAMP = "2026-12-14T06:30:00.000Z";

export function makeVaultManifest(overrides: Partial<VaultManifest> = {}): VaultManifest {
  return {
    schemaVersion: 1,
    vaultId: VALID_VAULT_ID,
    name: "Studio Vault",
    createdAt: FIXED_TIMESTAMP,
    updatedAt: SECOND_TIMESTAMP,
    ...overrides,
  };
}

export function makeDesignTokens(
  overrides: Partial<DesignTokensDtcgInput> = {},
): DesignTokensDtcgInput {
  return {
    spacingScale: "comfortable",
    radiusScale: "subtle",
    elevationScale: "layered",
    neutralWarmth: "neutral",
    minContrastRatio: 4.5,
    color: {
      primary: { $value: "oklch(0.55 0.2 255)", $type: "color" },
      surface: { $value: "oklch(0.97 0.01 250)", $type: "color", $description: "Page base" },
    },
    typography: {
      "body-md": { $value: "600 16px/1.5 Inter", $type: "typography" },
    },
    spacing: {
      "space-4": { $value: 16, $type: "dimension" },
    },
    radius: {
      "radius-md": { $value: "12px", $type: "dimension" },
    },
    elevation: {
      "shadow-1": { $value: "0 1px 2px rgb(0 0 0 / 0.06)", $type: "shadow" },
    },
    motion: {
      "ease-out": { $value: "cubic-bezier(0.16, 1, 0.3, 1)", $type: "cubicBezier" },
    },
    ...overrides,
  };
}

export function makeInspirationMeta(overrides: Partial<InspirationMeta> = {}): InspirationMeta {
  return {
    id: "insp_01abcdef",
    blobSha256: VALID_SHA256,
    mimeType: "image/png",
    ext: "png",
    sizeBytes: 204_800,
    width: 1200,
    height: 800,
    title: "Minimal Grid Card",
    notes: "hairline border with soft shadow",
    captureSource: "manual",
    boardSlugs: ["minimal-grid"],
    tags: ["minimal", "card"],
    paletteOklch: ["oklch(0.55 0.2 255)"],
    status: "active",
    createdAt: FIXED_TIMESTAMP,
    updatedAt: FIXED_TIMESTAMP,
    ...overrides,
  };
}

export function makeBoardEntity(overrides: Partial<BoardEntity> = {}): BoardEntity {
  return {
    slug: "minimal-grid",
    name: "Minimal Grid",
    description: "Clean modular surfaces",
    createdAt: FIXED_TIMESTAMP,
    updatedAt: FIXED_TIMESTAMP,
    ...overrides,
  };
}

export function makeTasteManifest(overrides: Partial<TasteManifest> = {}): TasteManifest {
  return {
    slug: "apple-studio",
    name: "Apple Studio",
    summary: "Crisp light surface system",
    sourceInspirationIds: ["insp_01abcdef"],
    tags: ["apple", "studio"],
    version: 1,
    createdAt: FIXED_TIMESTAMP,
    updatedAt: FIXED_TIMESTAMP,
    ...overrides,
  };
}

export function makeComponentMeta(overrides: Partial<ComponentMeta> = {}): ComponentMeta {
  return {
    slug: "studio-card",
    name: "Studio Card",
    category: "surfaces",
    framework: "react-tailwind",
    tasteSlug: "apple-studio",
    sourceInspirationIds: ["insp_01abcdef"],
    status: "canonical",
    version: 1,
    createdAt: FIXED_TIMESTAMP,
    updatedAt: FIXED_TIMESTAMP,
    ...overrides,
  };
}
