import { z } from "zod";
import { AI_PROVIDER_IDS, COMPONENT_RUNTIME_DEPENDENCIES } from "./constants.js";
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

export const MediaKindSchema = z.enum(["image", "gif", "video"]);
export type MediaKind = z.infer<typeof MediaKindSchema>;

export const MediaMimeTypeSchema = z.enum([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
  "video/mp4",
  "video/webm",
]);
export type MediaMimeType = z.infer<typeof MediaMimeTypeSchema>;

export const MediaExtSchema = z.enum(["png", "jpg", "jpeg", "webp", "gif", "avif", "mp4", "webm"]);
export type MediaExt = z.infer<typeof MediaExtSchema>;

export const ImageMimeTypeSchema = MediaMimeTypeSchema;
export type ImageMimeType = MediaMimeType;

export const ImageExtSchema = MediaExtSchema;
export type ImageExt = MediaExt;

/**
 * Per-inspiration SSOT metadata (`inspirations/meta/<id>.json`).
 */
export const InspirationMetaSchema = z.strictObject({
  id: SafeIdSchema,
  instanceUid: z.uuid().optional(),
  blobSha256: Sha256HexSchema,
  mimeType: MediaMimeTypeSchema,
  ext: MediaExtSchema,
  sizeBytes: z.number().int().positive(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  mediaKind: MediaKindSchema.optional(),
  durationMs: z.number().int().nonnegative().optional(),
  frameCount: z.number().int().positive().optional(),
  posterSha256: Sha256HexSchema.optional(),
  hasAudio: z.boolean().optional(),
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
  trashedAt: IsoDateTimeSchema.nullable().optional(),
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
  parentId: z.string().min(1).nullable().optional().default(null),
  isDemo: z.boolean().optional(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type BoardEntity = Omit<z.infer<typeof BoardEntitySchema>, "parentId"> & {
  parentId?: string | null;
};
export type BoardMeta = BoardEntity;

export const CreateBoardInputSchema = z.strictObject({
  slug: SafeSlugSchema,
  name: z.string().trim().min(1).max(120),
  description: z.string().max(1000).optional(),
  parentId: z.string().min(1).nullable().optional().default(null),
  isDemo: z.boolean().optional(),
});
export type CreateBoardInput = z.input<typeof CreateBoardInputSchema>;

export const UpdateBoardInputSchema = z.strictObject({
  slug: SafeSlugSchema,
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(1000).optional(),
  parentId: z.string().min(1).nullable().optional(),
  isDemo: z.boolean().optional(),
});
export type UpdateBoardInput = z.input<typeof UpdateBoardInputSchema>;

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

const LEGACY_SPACING_SCALE_MAP: Record<string, string> = {
  comfortable: "balanced",
  spacious: "airy",
};

const LEGACY_RADIUS_SCALE_MAP: Record<string, string> = {
  subtle: "restrained",
  pill: "rounded",
};

const LEGACY_ELEVATION_SCALE_MAP: Record<string, string> = {
  subtle: "glass",
  layered: "elevated",
};

const CURRENT_RADIUS_SCALES: readonly string[] = RadiusScaleSchema.options;
const CURRENT_ELEVATION_SCALES: readonly string[] = ElevationScaleSchema.options;
const CURRENT_SPACING_SCALES: readonly string[] = SpacingScaleSchema.options;

function normalizeLegacyScale(
  value: unknown,
  legacyMap: Record<string, string>,
  currentValues: readonly string[],
): unknown {
  // A value already valid in the current enum must never be remapped as a legacy alias.
  // GYA-32: `rounded` is a current RadiusScale and must stay `rounded`, not downgrade to `soft`.
  if (typeof value !== "string") return value;
  if (currentValues.includes(value)) return value;
  return legacyMap[value] ?? value;
}

export function normalizeLegacyDesignTokens(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return raw;
  }
  const input = raw as Record<string, unknown>;
  const spacingScale = normalizeLegacyScale(
    input.spacingScale,
    LEGACY_SPACING_SCALE_MAP,
    CURRENT_SPACING_SCALES,
  );
  const radiusScale = normalizeLegacyScale(
    input.radiusScale,
    LEGACY_RADIUS_SCALE_MAP,
    CURRENT_RADIUS_SCALES,
  );
  const elevationScale = normalizeLegacyScale(
    input.elevationScale,
    LEGACY_ELEVATION_SCALE_MAP,
    CURRENT_ELEVATION_SCALES,
  );
  if (
    spacingScale === input.spacingScale &&
    radiusScale === input.radiusScale &&
    elevationScale === input.elevationScale
  ) {
    return raw;
  }
  return {
    ...input,
    spacingScale,
    radiusScale,
    elevationScale,
  };
}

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
  surface: z.record(z.string(), DtcgTokenLeafSchema).default({}),
  border: z.record(z.string(), DtcgTokenLeafSchema).default({}),
  typography: z.record(z.string(), DtcgTokenLeafSchema).default({}),
  spacing: z.record(z.string(), DtcgTokenLeafSchema).default({}),
  radius: z.record(z.string(), DtcgTokenLeafSchema).default({}),
  elevation: z.record(z.string(), DtcgTokenLeafSchema).default({}),
  motion: z.record(z.string(), DtcgTokenLeafSchema).default({}),
});
export type DesignTokensDtcg = z.infer<typeof DesignTokensDtcgSchema>;
export type DesignTokensDtcgInput = z.input<typeof DesignTokensDtcgSchema>;
export type TasteTokens = DesignTokensDtcg;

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

export const ComponentRuntimeDepSchema = z.enum(COMPONENT_RUNTIME_DEPENDENCIES);
export type ComponentRuntimeDep = z.infer<typeof ComponentRuntimeDepSchema>;

export const ComponentPreviewViewportSchema = z.strictObject({
  width: z.number().int().min(160).max(1920).default(720),
  height: z.number().int().min(120).max(1200).default(480),
});
export type ComponentPreviewViewport = z.infer<typeof ComponentPreviewViewportSchema>;

export const ComponentPreviewBackgroundSchema = z.enum([
  "host",
  "light",
  "dark",
  "taste",
  "checker",
]);
export type ComponentPreviewBackground = z.infer<typeof ComponentPreviewBackgroundSchema>;

export const ComponentPreviewPropValueSchema = z.union([
  z.string().max(500),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
export type ComponentPreviewPropValue = z.infer<typeof ComponentPreviewPropValueSchema>;

export const ComponentPreviewParamsSchema = z.strictObject({
  viewport: ComponentPreviewViewportSchema.default({ width: 720, height: 480 }),
  background: ComponentPreviewBackgroundSchema.default("taste"),
  scale: z.number().min(0.25).max(2).default(1),
  defaultProps: z.record(z.string().max(64), ComponentPreviewPropValueSchema).default({}),
  autoplay: z.boolean().default(true),
  respectReducedMotion: z.boolean().default(true),
});
export type ComponentPreviewParams = z.infer<typeof ComponentPreviewParamsSchema>;

export const ComponentAiSourceFrameSchema = z.strictObject({
  inspirationId: SafeIdSchema,
  timeMs: z.number().int().nonnegative().optional(),
});
export type ComponentAiSourceFrame = z.infer<typeof ComponentAiSourceFrameSchema>;

export const ComponentAiReplicationSchema = z.strictObject({
  sourceInspirationIds: z.array(SafeIdSchema).min(1).max(8),
  sourceFrames: z.array(ComponentAiSourceFrameSchema).max(8).optional(),
  provider: AiProviderIdSchema,
  model: z.string().trim().min(1).max(160),
  promptHash: Sha256HexSchema,
  promptVersion: z.string().trim().min(1).max(32).optional(),
  brief: z.string().trim().min(1).max(500).optional(),
  createdAt: IsoDateTimeSchema,
  baseComponentSlug: SafeSlugSchema.optional(),
  baseComponentVersion: z.number().int().min(1).optional(),
  jobId: SafeIdSchema.optional(),
});
export type ComponentAiReplication = z.infer<typeof ComponentAiReplicationSchema>;

export const ComponentPublicationVisibilitySchema = z.enum(["private", "public"]);
export type ComponentPublicationVisibility = z.infer<typeof ComponentPublicationVisibilitySchema>;

export const ComponentPricingTierSchema = z.enum(["free", "pro"]);
export type ComponentPricingTier = z.infer<typeof ComponentPricingTierSchema>;

export const ComponentPublicationSchema = z.strictObject({
  visibility: ComponentPublicationVisibilitySchema.default("private"),
  slug: SafeSlugSchema.optional(),
  freeCopyQuota: z.number().int().min(0).max(100).optional(),
  pricingTier: ComponentPricingTierSchema.default("free"),
  publishedAt: IsoDateTimeSchema.optional(),
});
export type ComponentPublication = z.infer<typeof ComponentPublicationSchema>;

export const ComponentOriginSchema = z.enum(["manual", "ai-replicate", "starter"]);
export type ComponentOrigin = z.infer<typeof ComponentOriginSchema>;

/**
 * Component metadata (`components/<slug>/meta.json`).
 */
export const ComponentMetaSchema = z.strictObject({
  slug: SafeSlugSchema,
  instanceUid: z.uuid().optional(),
  name: z.string().trim().min(1).max(120),
  category: z.string().trim().min(1).max(80),
  framework: z.literal("react-tailwind"),
  tasteSlug: SafeSlugSchema.optional(),
  sourceInspirationIds: z.array(SafeIdSchema).default([]),
  summary: z.string().max(1000).optional(),
  tags: z.array(z.string().trim().min(1).max(64)).max(24).optional(),
  origin: ComponentOriginSchema.optional(),
  runtimeDeps: z.array(ComponentRuntimeDepSchema).max(8).optional(),
  previewParams: ComponentPreviewParamsSchema.optional(),
  aiReplication: ComponentAiReplicationSchema.optional(),
  publication: ComponentPublicationSchema.optional(),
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
