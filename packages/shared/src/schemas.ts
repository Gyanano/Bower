import { z } from "zod";
import { AI_PROVIDER_IDS } from "./constants.js";
import { SAFE_ID_REGEX, SAFE_SLUG_REGEX, SHA256_HEX_REGEX } from "./validation.js";

export const SafeSlugSchema = z.string().regex(SAFE_SLUG_REGEX, "Invalid slug");
export const SlugSchema = SafeSlugSchema;
export const SafeIdSchema = z.string().regex(SAFE_ID_REGEX, "Invalid id");
export const Sha256HexSchema = z.string().regex(SHA256_HEX_REGEX, "Invalid sha256 hex digest");
export const IsoDateTimeSchema = z.iso.datetime({ offset: true });
export const ThumbSizeSchema = z.union([
  z.literal(96),
  z.literal(240),
  z.literal(480),
  z.literal(960),
]);

export const HttpUrlSchema = z.string().refine((value) => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}, "Expected an http:// or https:// URL");

export const AiProviderIdSchema = z.enum(AI_PROVIDER_IDS);
export type AiProviderId = z.infer<typeof AiProviderIdSchema>;

export const DimensionTagSchema = z.enum(["color", "layout", "texture", "component"]);
export const DimensionSchema = DimensionTagSchema;
export type DimensionTag = z.infer<typeof DimensionTagSchema>;

export const InspirationAiAnalysisSchema = z.strictObject({
  summary: z.string().trim().min(1).max(2000),
  suggestedTags: z.array(z.string().trim().min(1).max(64)).max(24).default([]),
  suggestedDimensions: z.array(DimensionTagSchema).max(4).default([]),
  notes: z.string().max(4000).default(""),
  provider: AiProviderIdSchema,
  model: z.string().trim().min(1).max(160),
  analyzedAt: IsoDateTimeSchema,
});
export type InspirationAiAnalysis = z.infer<typeof InspirationAiAnalysisSchema>;

/**
 * Vault root manifest (`vault.json`). `.strict()` forbids credentials or unknown fields.
 */
export const VaultManifestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  vaultId: z.uuid(),
  name: z.string().trim().min(1).max(120),
  starterDemoSeeded: z.boolean().optional(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type VaultManifest = z.infer<typeof VaultManifestSchema>;

export const CaptureSourceSchema = z.enum(["manual", "paste", "drop", "extension", "demo"]);
export type CaptureSource = z.infer<typeof CaptureSourceSchema>;

export const InspirationStatusSchema = z.enum(["active", "archived"]);
export type InspirationStatus = z.infer<typeof InspirationStatusSchema>;

export const ImageMimeTypeSchema = z.enum([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
]);
export type ImageMimeType = z.infer<typeof ImageMimeTypeSchema>;

export const ImageExtSchema = z.enum(["png", "jpg", "jpeg", "webp", "gif", "avif"]);
export type ImageExt = z.infer<typeof ImageExtSchema>;

/**
 * Per-inspiration SSOT metadata (`inspirations/meta/<id>.json`).
 */
export const InspirationMetaSchema = z.strictObject({
  id: SafeIdSchema,
  instanceUid: z.uuid().optional(),
  blobSha256: Sha256HexSchema,
  mimeType: ImageMimeTypeSchema,
  ext: ImageExtSchema,
  sizeBytes: z.number().int().positive(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  title: z.string().trim().min(1).max(200),
  notes: z.string().max(10000).default(""),
  sourcePageUrl: HttpUrlSchema.optional(),
  sourceImageUrl: HttpUrlSchema.optional(),
  captureSource: CaptureSourceSchema,
  boardSlugs: z.array(SafeSlugSchema).default([]),
  tags: z.array(z.string().trim().min(1).max(64)).default([]),
  dimensions: z.array(DimensionTagSchema).optional(),
  excludedFromTaste: z.boolean().optional(),
  clientClipId: SafeIdSchema.optional(),
  paletteOklch: z.array(z.string().trim().min(1).max(64)).default([]),
  aiAnalysis: InspirationAiAnalysisSchema.optional(),
  isDemo: z.boolean().optional(),
  status: InspirationStatusSchema.default("active"),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type InspirationMeta = z.infer<typeof InspirationMetaSchema>;

/**
 * Extension clip idempotency receipt (`inspirations/clip-receipts/<clientClipId>.json`).
 */
export const ClipReceiptOutcomeSchema = z.enum(["created", "deduped_existing"]);
export type ClipReceiptOutcome = z.infer<typeof ClipReceiptOutcomeSchema>;

export const ClipReceiptSchema = z.strictObject({
  schemaVersion: z.literal(1),
  clientClipId: SafeIdSchema,
  contentSha256: Sha256HexSchema,
  outcome: ClipReceiptOutcomeSchema,
  inspirationId: SafeIdSchema,
  createdAt: IsoDateTimeSchema,
});
export type ClipReceipt = z.infer<typeof ClipReceiptSchema>;

/**
 * Board entity (`boards/<slug>.json`).
 */
export const BoardEntitySchema = z.strictObject({
  slug: SafeSlugSchema,
  name: z.string().trim().min(1).max(120),
  description: z.string().max(1000).optional(),
  isDemo: z.boolean().optional(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type BoardEntity = z.infer<typeof BoardEntitySchema>;
export type BoardMeta = BoardEntity;

export const NeutralWarmthSchema = z.enum(["cool", "neutral", "warm"]);
export type NeutralWarmth = z.infer<typeof NeutralWarmthSchema>;

export const SpacingScaleSchema = z.enum(["compact", "balanced", "airy"]);
export type SpacingScale = z.infer<typeof SpacingScaleSchema>;

export const RadiusScaleSchema = z.enum(["sharp", "restrained", "soft", "rounded"]);
export type RadiusScale = z.infer<typeof RadiusScaleSchema>;

export const ElevationScaleSchema = z.enum(["flat", "glass", "elevated"]);
export type ElevationScale = z.infer<typeof ElevationScaleSchema>;

export const DtcgTokenLeafSchema = z.strictObject({
  $value: z.union([z.string(), z.number()]),
  $type: z.string().min(1).optional(),
  $description: z.string().optional(),
});
export type DtcgTokenLeaf = z.infer<typeof DtcgTokenLeafSchema>;

/**
 * Taste DTCG tokens (`tastes/<slug>/tokens.json`) with discrete layout scales and OKLCH contrast guardrail.
 */
export const DesignTokensDtcgSchema = z.strictObject({
  $schema: z.string().optional(),
  spacingScale: SpacingScaleSchema,
  radiusScale: RadiusScaleSchema,
  elevationScale: ElevationScaleSchema,
  neutralWarmth: NeutralWarmthSchema,
  minContrastRatio: z.number().min(4.5).default(4.5),
  color: z.record(z.string(), DtcgTokenLeafSchema).default({}),
  typography: z.record(z.string(), DtcgTokenLeafSchema).default({}),
  spacing: z.record(z.string(), DtcgTokenLeafSchema).default({}),
  radius: z.record(z.string(), DtcgTokenLeafSchema).default({}),
  elevation: z.record(z.string(), DtcgTokenLeafSchema).default({}),
  motion: z.record(z.string(), DtcgTokenLeafSchema).default({}),
});
export type DesignTokensDtcg = z.infer<typeof DesignTokensDtcgSchema>;
export type DesignTokensDtcgInput = z.input<typeof DesignTokensDtcgSchema>;

export const TasteSwatchOverridesSchema = z.strictObject({
  primary: z.string().trim().min(1).max(64).optional(),
  background: z.string().trim().min(1).max(64).optional(),
});
export type TasteSwatchOverrides = z.infer<typeof TasteSwatchOverridesSchema>;

/**
 * Taste manifest (`tastes/<slug>/manifest.json`).
 * Note: Personal Do/Don't rules live solely in `DESIGN.md` — never duplicated here.
 */
export const TasteManifestSchema = z.strictObject({
  slug: SafeSlugSchema,
  instanceUid: z.uuid().optional(),
  name: z.string().trim().min(1).max(120),
  summary: z.string().max(2000).default(""),
  sourceInspirationIds: z.array(SafeIdSchema).default([]),
  tags: z.array(z.string().trim().min(1).max(64)).default([]),
  isDemo: z.boolean().optional(),
  swatchOverrides: TasteSwatchOverridesSchema.optional(),
  version: z.number().int().min(1).default(1),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type TasteManifest = z.infer<typeof TasteManifestSchema>;
export type TasteSummary = TasteManifest;

export const TasteDetailSchema = z.strictObject({
  manifest: TasteManifestSchema,
  tokens: DesignTokensDtcgSchema,
  designMd: z.string(),
});
export type TasteDetail = z.infer<typeof TasteDetailSchema>;

export const ComponentStatusSchema = z.enum(["draft", "canonical", "archived"]);
export type ComponentStatus = z.infer<typeof ComponentStatusSchema>;

/**
 * Component metadata (`components/<slug>/meta.json`).
 */
export const ComponentMetaSchema = z.strictObject({
  slug: SafeSlugSchema,
  name: z.string().trim().min(1).max(120),
  category: z.string().trim().min(1).max(80),
  framework: z.literal("react-tailwind"),
  tasteSlug: SafeSlugSchema.optional(),
  sourceInspirationIds: z.array(SafeIdSchema).default([]),
  isStarterTemplate: z.boolean().optional(),
  isDemo: z.boolean().optional(),
  status: ComponentStatusSchema.default("draft"),
  version: z.number().int().min(1).default(1),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type ComponentMeta = z.infer<typeof ComponentMetaSchema>;

export const ComponentDetailSchema = z.strictObject({
  meta: ComponentMetaSchema,
  code: z.string(),
});
export type ComponentDetail = z.infer<typeof ComponentDetailSchema>;

export const BowerDeepLinkActionSchema = z.enum([
  "open",
  "inspiration",
  "board",
  "taste",
  "component",
  "import",
  "settings",
  "pair",
]);
export type BowerDeepLinkAction = z.infer<typeof BowerDeepLinkActionSchema>;

export const BowerDeepLinkSchema = z.strictObject({
  rawUrl: z.string().min(1),
  action: BowerDeepLinkActionSchema,
  id: SafeIdSchema.optional(),
  slug: SafeSlugSchema.optional(),
  boardSlug: SafeSlugSchema.optional(),
  query: z.string().max(200).optional(),
  sourceUrl: HttpUrlSchema.optional(),
  params: z.record(z.string(), z.string()),
});
export type BowerDeepLink = z.infer<typeof BowerDeepLinkSchema>;
