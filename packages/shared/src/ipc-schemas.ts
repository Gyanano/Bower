import { z } from "zod";
import type { CatalogDetailRecord, CatalogStatus } from "./catalog.js";
import { paletteOklchToDisplayHex } from "./color-oklch.js";
import {
  APP_THEME_BACKGROUND_COLORS,
  MAX_COMPONENT_SOURCE_CHARS,
  MAX_IMAGE_BASE64_CHARS,
  MAX_IMAGE_BYTES,
  SANDBOX_PREVIEW_ASSETS,
} from "./constants.js";
import type { BowerErrorCode } from "./errors.js";
import { isKebabCaseSlug, OFFICIAL_LOCALES } from "./official-effects.js";
import {
  AiProviderIdSchema,
  type BoardEntity,
  BoardEntitySchema,
  type BoardMeta,
  CaptureSourceSchema,
  ComponentAiReplicationSchema,
  type ComponentDetail,
  ComponentDetailSchema,
  type ComponentMeta,
  ComponentMetaSchema,
  ComponentOriginSchema,
  ComponentPreviewParamsSchema,
  ComponentPublicationSchema,
  ComponentRuntimeDepSchema,
  ComponentStatusSchema,
  DesignTokensDtcgSchema,
  DimensionTagSchema,
  ElevationScaleSchema,
  HttpUrlSchema,
  InspirationAiAnalysisSchema,
  type InspirationMeta,
  InspirationMetaSchema,
  InspirationStatusSchema,
  IsoDateTimeSchema,
  MediaKindSchema,
  NeutralWarmthSchema,
  RadiusScaleSchema,
  SafeIdSchema,
  SafeSlugSchema,
  Sha256HexSchema,
  SpacingScaleSchema,
  type TasteDetail,
  type TasteManifest,
  TasteManifestSchema,
  type TasteSummary,
  TasteSwatchOverridesSchema,
  type VaultManifest,
} from "./schemas.js";

export const BowerPlatformSchema = z.enum(["win32", "darwin", "linux", "other"]);
export type BowerPlatform = z.infer<typeof BowerPlatformSchema>;

export function normalizeBowerPlatform(raw: string): BowerPlatform {
  if (raw === "win32" || raw === "darwin" || raw === "linux") {
    return raw;
  }
  return "other";
}

export interface AppInfo {
  name: string;
  version: string;
  platform: BowerPlatform;
  arch: string;
  electronVersion: string;
  nodeVersion: string;
  isPackaged: boolean;
}

export const OpenExternalInputSchema = z.strictObject({
  url: HttpUrlSchema,
});
export type OpenExternalInput = z.infer<typeof OpenExternalInputSchema>;

export const AppThemePreferenceSchema = z.enum(["light", "dark", "system"]);
export type AppThemePreference = z.infer<typeof AppThemePreferenceSchema>;
export type AppTheme = AppThemePreference;

export const ResolvedAppThemeSchema = z.enum(["light", "dark"]);
export type ResolvedAppTheme = z.infer<typeof ResolvedAppThemeSchema>;

export const AppThemeBackgroundColorSchema = z.enum([
  APP_THEME_BACKGROUND_COLORS.light,
  APP_THEME_BACKGROUND_COLORS.dark,
]);
export type AppThemeBackgroundColor = z.infer<typeof AppThemeBackgroundColorSchema>;

export const AppThemeStateSchema = z.strictObject({
  theme: AppThemePreferenceSchema,
  resolvedTheme: ResolvedAppThemeSchema,
  backgroundColor: AppThemeBackgroundColorSchema,
});
export type AppThemeState = z.infer<typeof AppThemeStateSchema>;

export const SetAppThemeInputSchema = z.strictObject({
  theme: AppThemePreferenceSchema,
});
export type SetAppThemeInput = z.infer<typeof SetAppThemeInputSchema>;

export function resolveAppThemeState(
  theme: AppThemePreference,
  systemShouldUseDarkColors: boolean,
): AppThemeState {
  const resolvedTheme: ResolvedAppTheme =
    theme === "system" ? (systemShouldUseDarkColors ? "dark" : "light") : theme;
  return {
    theme,
    resolvedTheme,
    backgroundColor: APP_THEME_BACKGROUND_COLORS[resolvedTheme],
  };
}

export const ColdStartPerfSchema = z.strictObject({
  processStartTimeMs: z.number().nonnegative(),
  whenReadyMs: z.number().nonnegative().nullable(),
  windowCreatedMs: z.number().nonnegative().nullable(),
  readyToShowMs: z.number().nonnegative().nullable(),
  didFinishLoadMs: z.number().nonnegative().nullable(),
  vaultReadyMs: z.number().nonnegative().nullable(),
});

export const MediaHotPathPerfSchema = z.strictObject({
  hits: z.number().int().nonnegative(),
  misses: z.number().int().nonnegative(),
  notModifiedCount: z.number().int().nonnegative(),
  hitP95Ms: z.number().nonnegative(),
  lruSize: z.number().int().nonnegative(),
  lruCapacity: z.number().int().positive(),
});

export const IpcChannelPerfSchema = z.strictObject({
  channel: z.string(),
  calls: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
});

export const IpcPerfSchema = z.strictObject({
  totalCalls: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  channels: z.array(IpcChannelPerfSchema),
});

export const PerfDiagnosticsSchema = z.strictObject({
  whenReadyMs: z.number().nonnegative().nullable(),
  windowCreatedMs: z.number().nonnegative().nullable(),
  readyToShowMs: z.number().nonnegative().nullable(),
  didFinishLoadMs: z.number().nonnegative().nullable(),
  hits: z.number().int().nonnegative(),
  misses: z.number().int().nonnegative(),
  hitP95Ms: z.number().nonnegative(),
  coldStart: ColdStartPerfSchema,
  media: MediaHotPathPerfSchema,
  ipc: IpcPerfSchema,
});
export type PerfDiagnostics = z.infer<typeof PerfDiagnosticsSchema>;

export const VaultSessionRefSchema = z.strictObject({
  vaultInstanceKey: Sha256HexSchema,
  vaultEpoch: z.number().int().nonnegative(),
});
export type VaultSessionRef = z.infer<typeof VaultSessionRefSchema>;

export const VaultCountsSchema = z.strictObject({
  inspirations: z.number().int().nonnegative(),
  boards: z.number().int().nonnegative(),
  tastes: z.number().int().nonnegative(),
  components: z.number().int().nonnegative(),
});
export type VaultCounts = z.infer<typeof VaultCountsSchema>;

export const InspirationScopeCountsSchema = z.strictObject({
  all: z.number().int().nonnegative(),
  inbox: z.number().int().nonnegative(),
  personalTotal: z.number().int().nonnegative(),
  personalEvidence: z.number().int().nonnegative(),
  byBoard: z.record(z.string(), z.number().int().nonnegative()),
});
export type InspirationScopeCounts = z.infer<typeof InspirationScopeCountsSchema>;

export interface VaultStatus {
  /** True only during the open that created vault.json. Never persisted. */
  createdThisSession?: boolean;
  isOpen: boolean;
  vaultDir: string | null;
  cacheDir: string | null;
  indexDbPath: string | null;
  manifest: VaultManifest | null;
  counts: VaultCounts;
  scopeCounts?: InspirationScopeCounts;
  lastReconciledAt: string | null;
  vaultInstanceKey: string;
  vaultEpoch: number;
  demoClearGeneration: number;
}

export type VaultStartupState =
  | {
      status: "ready";
      vault: VaultStatus;
    }
  | {
      status: "error";
      vaultDir: string;
      code: BowerErrorCode;
      message: string;
    };

export const OpenVaultInputSchema = z.strictObject({
  vaultDir: z.string().min(1),
  createIfMissing: z.boolean().default(true),
  name: z.string().trim().min(1).max(120).optional(),
});
export type OpenVaultInput = z.input<typeof OpenVaultInputSchema>;

export interface SelectVaultDirectoryResult {
  canceled: boolean;
  vaultDir: string | null;
}

export interface RebuildIndexResult {
  rebuiltAt: string;
  durationMs: number;
  counts: VaultCounts;
}

export const ClearDemoBoardInputSchema = z.strictObject({
  session: VaultSessionRefSchema,
});
export type ClearDemoBoardInput = z.input<typeof ClearDemoBoardInputSchema>;

export interface ClearDemoBoardResult {
  removedBoardSlugs: string[];
  removedInspirationIds: string[];
  removedTasteSlugs: string[];
  removedComponentSlugs: string[];
  removedBlobCount: number;
  clearedCount: number;
  vaultInstanceKey: string;
  vaultEpoch: number;
  clearGeneration: number;
}

export const RestoreDemoBoardInputSchema = z.strictObject({
  expectedSession: VaultSessionRefSchema,
  expectedClearGeneration: z.number().int().nonnegative().optional(),
});
export type RestoreDemoBoardInput = z.input<typeof RestoreDemoBoardInputSchema>;

export type RestoreDemoBoardResult =
  | {
      restored: true;
      restoredBoardSlugs: string[];
      restoredInspirationIds: string[];
      restoredTasteSlugs: string[];
      restoredComponentSlugs: string[];
      vaultInstanceKey: string;
      vaultEpoch: number;
      clearGeneration: number;
    }
  | {
      restored: false;
      skippedReason: "DEMO_SEED_OCCUPIED";
      occupiedTargets: string[];
      vaultInstanceKey: string;
      vaultEpoch: number;
      clearGeneration: number;
    };

export const ListInspirationsQuerySchema = z.strictObject({
  boardSlug: SafeSlugSchema.optional(),
  unassignedOnly: z.boolean().optional(),
  status: InspirationStatusSchema.optional(),
  tag: z.string().trim().min(1).max(64).optional(),
  dimension: DimensionTagSchema.optional(),
  excludedFromTaste: z.boolean().optional(),
  mediaKind: MediaKindSchema.optional(),
  onlyTrashed: z.boolean().optional(),
  includeTrashed: z.boolean().optional(),
  includeDemo: z.boolean().default(true),
  limit: z.number().int().min(1).max(500).default(200),
  offset: z.number().int().min(0).default(0),
});
export type ListInspirationsQuery = z.input<typeof ListInspirationsQuerySchema>;

export const INSPIRATION_COMPACT_NOTES_MAX_CHARS = 200;

export const InspirationListItemSchema = InspirationMetaSchema.extend({
  trashedAt: IsoDateTimeSchema.nullable().optional(),
  paletteHex: z.array(z.string()).optional(),
});
export type InspirationListItem = z.infer<typeof InspirationListItemSchema>;

export function toInspirationListItem(meta: InspirationMeta, compact = true): InspirationListItem {
  const paletteHex = paletteOklchToDisplayHex(meta.paletteOklch);
  if (!compact) {
    return {
      ...meta,
      paletteHex,
    };
  }
  const { aiAnalysis: _omittedAiAnalysis, ...rest } = meta;
  return {
    ...rest,
    notes:
      meta.notes.length > INSPIRATION_COMPACT_NOTES_MAX_CHARS
        ? meta.notes.slice(0, INSPIRATION_COMPACT_NOTES_MAX_CHARS)
        : meta.notes,
    paletteHex,
  };
}

export const InspirationListPageInputSchema = z.strictObject({
  boardSlug: SafeSlugSchema.optional(),
  unassignedOnly: z.boolean().optional(),
  status: InspirationStatusSchema.optional(),
  tag: z.string().trim().min(1).max(64).optional(),
  dimension: DimensionTagSchema.optional(),
  excludedFromTaste: z.boolean().optional(),
  mediaKind: MediaKindSchema.optional(),
  onlyTrashed: z.boolean().optional(),
  includeTrashed: z.boolean().optional(),
  includeDemo: z.boolean().default(true),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(500).default(60),
  compact: z.boolean().default(true),
});
export type InspirationListPageInput = z.input<typeof InspirationListPageInputSchema>;

export interface InspirationListPageOutput {
  items: InspirationListItem[];
  total: number;
  hasMore: boolean;
  nextOffset: number | null;
}

export const GetInspirationInputSchema = z.strictObject({
  id: SafeIdSchema,
});

function toBinaryUint8Array(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) {
    return value.byteLength > 0 ? value : null;
  }
  if (value instanceof ArrayBuffer) {
    return value.byteLength > 0 ? new Uint8Array(value) : null;
  }
  if (ArrayBuffer.isView(value)) {
    return value.byteLength > 0
      ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
      : null;
  }
  return null;
}

export const BinaryImageBytesSchema = z
  .custom<Uint8Array>((value) => {
    const converted = toBinaryUint8Array(value);
    return converted !== null && converted.byteLength <= MAX_IMAGE_BYTES;
  }, `Image bytes must be a non-empty Uint8Array or ArrayBuffer not exceeding ${MAX_IMAGE_BYTES} bytes`)
  .transform((value) => {
    const converted = toBinaryUint8Array(value);
    if (!converted || converted.byteLength > MAX_IMAGE_BYTES) {
      throw new Error(
        `Image bytes must be a non-empty Uint8Array or ArrayBuffer not exceeding ${MAX_IMAGE_BYTES} bytes`,
      );
    }
    return converted;
  });

export const ImportImageInputSchema = z
  .strictObject({
    filePath: z.string().min(1).optional(),
    bytesBase64: z.string().min(1).max(MAX_IMAGE_BASE64_CHARS).optional(),
    bytes: BinaryImageBytesSchema.optional(),
    fileName: z.string().max(255).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    notes: z.string().max(10000).optional(),
    sourcePageUrl: HttpUrlSchema.optional(),
    sourceImageUrl: HttpUrlSchema.optional(),
    captureSource: CaptureSourceSchema.default("manual"),
    boardSlugs: z.array(SafeSlugSchema).default([]),
    tags: z.array(z.string().trim().min(1).max(64)).default([]),
    dimensions: z.array(DimensionTagSchema).default([]),
    excludedFromTaste: z.boolean().optional(),
    paletteOklch: z.array(z.string().trim().min(1).max(64)).default([]),
    isDemo: z.boolean().optional(),
    expectedSession: VaultSessionRefSchema.optional(),
  })
  .refine((value) => Boolean(value.bytes || value.filePath || value.bytesBase64), {
    message: "One of bytes, filePath, or bytesBase64 must be provided",
  });
export type ImportImageInput = z.input<typeof ImportImageInputSchema>;

export interface ImportImageResult {
  inspiration: InspirationMeta;
  deduplicated: boolean;
  thumbGenerated: boolean;
}

export const ImportMediaInputSchema = z.strictObject({
  filePath: z.string().min(1).max(4096),
  fileName: z.string().max(255).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  notes: z.string().max(10000).optional(),
  sourcePageUrl: HttpUrlSchema.optional(),
  sourceImageUrl: HttpUrlSchema.optional(),
  captureSource: CaptureSourceSchema.default("manual"),
  boardSlugs: z.array(SafeSlugSchema).default([]),
  tags: z.array(z.string().trim().min(1).max(64)).default([]),
  dimensions: z.array(DimensionTagSchema).default([]),
  excludedFromTaste: z.boolean().optional(),
  isDemo: z.boolean().optional(),
  expectedSession: VaultSessionRefSchema.optional(),
});
export type ImportMediaInput = z.input<typeof ImportMediaInputSchema>;
export type ImportMediaResult = ImportImageResult;

export const UpdateInspirationInputSchema = z.strictObject({
  id: SafeIdSchema,
  title: z.string().trim().min(1).max(200).optional(),
  notes: z.string().max(10000).optional(),
  boardSlugs: z.array(SafeSlugSchema).optional(),
  tags: z.array(z.string().trim().min(1).max(64)).optional(),
  dimensions: z.array(DimensionTagSchema).optional(),
  excludedFromTaste: z.boolean().optional(),
  paletteOklch: z.array(z.string().trim().min(1).max(64)).optional(),
  status: InspirationStatusSchema.optional(),
  sourcePageUrl: HttpUrlSchema.nullable().optional(),
  sourceImageUrl: HttpUrlSchema.nullable().optional(),
});
export type UpdateInspirationInput = z.input<typeof UpdateInspirationInputSchema>;

export const DeleteInspirationInputSchema = z.strictObject({
  id: SafeIdSchema,
  collectGarbage: z.boolean().default(true),
});
export type DeleteInspirationInput = z.input<typeof DeleteInspirationInputSchema>;

export interface DeleteInspirationResult {
  deletedId: string;
  removedBlobCount: number;
}

export const TrashInspirationInputSchema = z.strictObject({
  id: SafeIdSchema,
});
export type TrashInspirationInput = z.input<typeof TrashInspirationInputSchema>;

export interface EmptyTrashResult {
  removedIds: string[];
  clearedCount: number;
  removedBlobCount: number;
}

export const SearchInspirationsInputSchema = z.strictObject({
  query: z.string().max(200),
  boardSlug: SafeSlugSchema.optional(),
  status: InspirationStatusSchema.optional(),
  onlyTrashed: z.boolean().optional(),
  includeTrashed: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).default(100),
});
export type SearchInspirationsInput = z.input<typeof SearchInspirationsInputSchema>;

export const FilterInspirationsByColorInputSchema = z.strictObject({
  targetOklch: z.string().trim().min(1).max(64),
  maxDistance: z.number().positive().max(2).default(0.16),
  boardSlug: SafeSlugSchema.optional(),
  status: InspirationStatusSchema.optional(),
  dimension: DimensionTagSchema.optional(),
  onlyTrashed: z.boolean().optional(),
  includeTrashed: z.boolean().optional(),
  includeDemo: z.boolean().default(true),
  limit: z.number().int().min(1).max(500).default(200),
});
export type FilterInspirationsByColorInput = z.input<typeof FilterInspirationsByColorInputSchema>;

export interface ColorFilteredInspirationItem {
  inspiration: InspirationMeta;
  minDistance: number;
  matchedColorOklch: string;
}

export const DimensionBatchModeSchema = z.enum(["set", "add", "remove"]);
export type DimensionBatchMode = z.infer<typeof DimensionBatchModeSchema>;

export const BatchUpdateInspirationDimensionsInputSchema = z.strictObject({
  session: VaultSessionRefSchema,
  inspirationIds: z.array(SafeIdSchema).min(1).max(500),
  dimensions: z.array(DimensionTagSchema).max(4),
  mode: DimensionBatchModeSchema.default("set"),
});
export type BatchUpdateInspirationDimensionsInput = z.input<
  typeof BatchUpdateInspirationDimensionsInputSchema
>;

export interface BatchUpdateInspirationDimensionsResult {
  updatedIds: string[];
  inspirations: InspirationMeta[];
}

export const UpsertBoardInputSchema = z.strictObject({
  slug: SafeSlugSchema,
  name: z.string().trim().min(1).max(120),
  description: z.string().max(1000).optional(),
  parentId: z.string().min(1).nullable().optional(),
  isDemo: z.boolean().optional(),
});
export type UpsertBoardInput = z.input<typeof UpsertBoardInputSchema>;

export const DeleteBoardInputSchema = z.strictObject({
  slug: SafeSlugSchema,
});

export const GetTasteInputSchema = z.strictObject({
  slug: SafeSlugSchema,
});

export const UpsertTasteInputSchema = z.strictObject({
  slug: SafeSlugSchema,
  name: z.string().trim().min(1).max(120),
  summary: z.string().max(2000).default(""),
  sourceInspirationIds: z.array(SafeIdSchema).default([]),
  tags: z.array(z.string().trim().min(1).max(64)).default([]),
  isDemo: z.boolean().optional(),
  swatchOverrides: TasteSwatchOverridesSchema.optional(),
  tokens: DesignTokensDtcgSchema,
  customNotes: z.string().max(20000).optional(),
  session: VaultSessionRefSchema.optional(),
  expectedInstanceUid: z.uuid().optional(),
  expectedVersion: z.number().int().min(1).optional(),
  createOnly: z.boolean().optional(),
});
export type UpsertTasteInput = z.input<typeof UpsertTasteInputSchema>;

export const DeleteTasteInputSchema = z.strictObject({
  slug: SafeSlugSchema,
});

export const TasteAiProposalPatchSchema = z.strictObject({
  name: z.string().trim().min(1).max(120).optional(),
  summary: z.string().max(2000).optional(),
  sourceInspirationIds: z.array(SafeIdSchema).optional(),
  tags: z.array(z.string().trim().min(1).max(64)).optional(),
  swatchOverrides: TasteSwatchOverridesSchema.nullable().optional(),
  tokens: DesignTokensDtcgSchema,
  personalDo: z.array(z.string().trim().min(1).max(300)).optional(),
  personalDont: z.array(z.string().trim().min(1).max(300)).optional(),
  customNotes: z.string().max(20000).optional(),
});
export type TasteAiProposalPatch = z.input<typeof TasteAiProposalPatchSchema>;

export const ApplyTasteAiProposalInputSchema = z.strictObject({
  session: VaultSessionRefSchema,
  slug: SafeSlugSchema,
  expectedInstanceUid: z.uuid(),
  expectedVersion: z.number().int().min(1),
  patch: TasteAiProposalPatchSchema,
});
export type ApplyTasteAiProposalInput = z.input<typeof ApplyTasteAiProposalInputSchema>;

export const ApplyInspirationAiAnalysisInputSchema = z.strictObject({
  session: VaultSessionRefSchema,
  inspirationId: SafeIdSchema,
  expectedInstanceUid: z.uuid(),
  aiAnalysis: InspirationAiAnalysisSchema,
  mergeSuggestedTags: z.boolean().default(true),
  mergeSuggestedDimensions: z.boolean().default(true),
});
export type ApplyInspirationAiAnalysisInput = z.input<typeof ApplyInspirationAiAnalysisInputSchema>;

export const GetComponentInputSchema = z.strictObject({
  slug: SafeSlugSchema,
});

export const UpsertComponentInputSchema = z.strictObject({
  slug: SafeSlugSchema,
  instanceUid: z.uuid().optional(),
  name: z.string().trim().min(1).max(120),
  category: z.string().trim().min(1).max(80),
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
  session: VaultSessionRefSchema.optional(),
  expectedVersion: z.number().int().min(1).optional(),
  expectedInstanceUid: z.uuid().optional(),
  createOnly: z.boolean().optional(),
  code: z.string().min(1).max(500000),
});
export type UpsertComponentInput = z.input<typeof UpsertComponentInputSchema>;

export const DeleteComponentInputSchema = z.strictObject({
  slug: SafeSlugSchema,
});

export const CompileComponentPreviewInputSchema = z
  .strictObject({
    session: VaultSessionRefSchema.optional(),
    slug: SafeSlugSchema.optional(),
    code: z.string().min(1).max(MAX_COMPONENT_SOURCE_CHARS).optional(),
    runtimeDeps: z.array(ComponentRuntimeDepSchema).max(8).optional(),
    previewParams: ComponentPreviewParamsSchema.optional(),
    tasteSlug: SafeSlugSchema.optional(),
    hostTheme: ResolvedAppThemeSchema.optional(),
    forceRecompile: z.boolean().default(false),
  })
  .refine((value) => Boolean(value.slug || value.code), {
    message: "Either slug or code must be provided",
  });
export type CompileComponentPreviewInput = z.input<typeof CompileComponentPreviewInputSchema>;

export const CompileComponentPreviewResultSchema = z.strictObject({
  cacheKey: Sha256HexSchema,
  previewUrl: z.string().regex(/^bower-sandbox:\/\/preview\/[0-9a-f]{64}\/index\.html$/),
  compiledAt: IsoDateTimeSchema,
  durationMs: z.number().nonnegative(),
  bundleBytes: z.number().int().positive(),
  warnings: z.array(z.string().max(500)).max(16).default([]),
});
export type CompileComponentPreviewResult = z.infer<typeof CompileComponentPreviewResultSchema>;

export const ComponentExportFileNameSchema = z.enum([...SANDBOX_PREVIEW_ASSETS, "meta.json"]);
export type ComponentExportFileName = z.infer<typeof ComponentExportFileNameSchema>;

export const ExportComponentBundleInputSchema = z.strictObject({
  session: VaultSessionRefSchema,
  slug: SafeSlugSchema,
  targetDir: z.string().min(1).max(4096).optional(),
});
export type ExportComponentBundleInput = z.input<typeof ExportComponentBundleInputSchema>;

export const ExportComponentBundleResultSchema = z.strictObject({
  slug: SafeSlugSchema,
  exportDir: z.string().min(1),
  files: z.array(ComponentExportFileNameSchema).min(1),
  exportedAt: IsoDateTimeSchema,
});
export type ExportComponentBundleResult = z.infer<typeof ExportComponentBundleResultSchema>;

export const AiComponentProposalSchema = z.strictObject({
  summary: z.string().trim().min(1).max(1000),
  code: z.string().min(1).max(MAX_COMPONENT_SOURCE_CHARS),
  runtimeDeps: z.array(ComponentRuntimeDepSchema).min(1).max(8),
  previewParams: ComponentPreviewParamsSchema.optional(),
  aestheticTags: z.array(z.string().trim().min(1).max(64)).max(24).default([]),
  designNotes: z.string().max(2000).optional(),
  warnings: z.array(z.string().trim().min(1).max(500)).max(16).default([]),
});
export type AiComponentProposal = z.infer<typeof AiComponentProposalSchema>;

export const StartComponentReplicationInputSchema = z.strictObject({
  session: VaultSessionRefSchema,
  sourceInspirationIds: z.array(SafeIdSchema).min(1).max(4),
  brief: z.string().trim().min(1).max(500),
  tasteSlug: SafeSlugSchema.optional(),
  provider: AiProviderIdSchema.optional(),
  keyframeTimes: z.array(z.number().int().nonnegative()).max(8).optional(),
  targetSlug: SafeSlugSchema.optional(),
  expectedInstanceUid: z.uuid().optional(),
  expectedVersion: z.number().int().min(1).optional(),
});
export type StartComponentReplicationInput = z.input<typeof StartComponentReplicationInputSchema>;

export const StartComponentRefineInputSchema = z.strictObject({
  session: VaultSessionRefSchema,
  componentSlug: SafeSlugSchema,
  instruction: z.string().trim().min(1).max(500),
  provider: AiProviderIdSchema.optional(),
  expectedInstanceUid: z.uuid().optional(),
  expectedVersion: z.number().int().min(1).optional(),
});
export type StartComponentRefineInput = z.input<typeof StartComponentRefineInputSchema>;

export const ApplyComponentAiProposalInputSchema = z.strictObject({
  session: VaultSessionRefSchema,
  proposalId: SafeIdSchema,
  slug: SafeSlugSchema.optional(),
  expectedInstanceUid: z.uuid().optional(),
  expectedVersion: z.number().int().min(1).optional(),
});
export type ApplyComponentAiProposalInput = z.input<typeof ApplyComponentAiProposalInputSchema>;

export const ApplyComponentAiProposalResultSchema = ComponentDetailSchema;
export type ApplyComponentAiProposalResult = ComponentDetail;

export interface AiKeyStatus {
  provider: z.infer<typeof AiProviderIdSchema>;
  configured: boolean;
  updatedAt: string | null;
  keyHint: string | null;
}

export const GetAiKeyStatusInputSchema = z.strictObject({
  provider: AiProviderIdSchema,
});

export const SetAiApiKeyInputSchema = z.strictObject({
  provider: AiProviderIdSchema,
  apiKey: z.string().trim().min(1).max(512),
  expectedOrigin: z.string().trim().min(1).max(512),
});
export type SetAiApiKeyInput = z.infer<typeof SetAiApiKeyInputSchema>;

export const DeleteAiApiKeyInputSchema = z.strictObject({
  provider: AiProviderIdSchema,
});

export const OpenAiCompatibleSettingsSchema = z.strictObject({
  baseUrl: HttpUrlSchema.default("https://api.openai.com/v1"),
  model: z.string().trim().min(1).max(160).default("gpt-4.1-mini"),
  allowLocalLoopback: z.boolean().default(false),
});
export type OpenAiCompatibleSettings = z.infer<typeof OpenAiCompatibleSettingsSchema>;

export const GeminiSettingsSchema = z.strictObject({
  model: z.string().trim().min(1).max(160).default("gemini-2.5-flash"),
});
export type GeminiSettings = z.infer<typeof GeminiSettingsSchema>;

export const AiSettingsSchema = z.strictObject({
  activeProvider: AiProviderIdSchema.default("gemini"),
  openaiCompatible: OpenAiCompatibleSettingsSchema.default({
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4.1-mini",
    allowLocalLoopback: false,
  }),
  gemini: GeminiSettingsSchema.default({
    model: "gemini-2.5-flash",
  }),
});
export type AiSettings = z.infer<typeof AiSettingsSchema>;

export const UpdateAiSettingsInputSchema = z.strictObject({
  activeProvider: AiProviderIdSchema.optional(),
  openaiCompatible: OpenAiCompatibleSettingsSchema.partial().optional(),
  gemini: GeminiSettingsSchema.partial().optional(),
});
export type UpdateAiSettingsInput = z.input<typeof UpdateAiSettingsInputSchema>;

export const AiJobKindSchema = z.enum([
  "image-analysis",
  "taste-distillation",
  "component-replication",
  "component-refine",
]);
export type AiJobKind = z.infer<typeof AiJobKindSchema>;

export const AiJobStatusSchema = z.enum(["queued", "running", "succeeded", "failed", "cancelled"]);
export type AiJobStatus = z.infer<typeof AiJobStatusSchema>;

export const AiTasteDistillationProposalSchema = z.strictObject({
  suggestedName: z.string().trim().min(1).max(120).optional(),
  summary: z.string().trim().min(1).max(2000),
  tags: z.array(z.string().trim().min(1).max(64)).max(24).default([]),
  spacingScale: SpacingScaleSchema,
  radiusScale: RadiusScaleSchema,
  elevationScale: ElevationScaleSchema,
  neutralWarmth: NeutralWarmthSchema,
  primaryColorHexOrOklch: z.string().trim().min(1).max(64).optional(),
  backgroundColorHexOrOklch: z.string().trim().min(1).max(64).optional(),
  personalDo: z.array(z.string().trim().min(1).max(300)).max(12).default([]),
  personalDont: z.array(z.string().trim().min(1).max(300)).max(12).default([]),
});
export type AiTasteDistillationProposal = z.infer<typeof AiTasteDistillationProposalSchema>;

export const AiJobRecordSchema = z.strictObject({
  jobId: SafeIdSchema,
  kind: AiJobKindSchema,
  status: AiJobStatusSchema,
  provider: AiProviderIdSchema,
  model: z.string().trim().min(1).max(160),
  vaultInstanceKey: Sha256HexSchema,
  vaultEpoch: z.number().int().nonnegative(),
  targetIdOrSlug: z.string().trim().min(1).max(128),
  targetInstanceUid: z.uuid(),
  targetBaseVersion: z.number().int().min(1).optional(),
  sourceInspirationIds: z.array(SafeIdSchema).max(8).default([]),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  startedAt: IsoDateTimeSchema.optional(),
  completedAt: IsoDateTimeSchema.optional(),
  errorCode: z.string().optional(),
  errorMessage: z.string().optional(),
  imageAnalysisResult: InspirationAiAnalysisSchema.optional(),
  tasteDistillationResult: AiTasteDistillationProposalSchema.optional(),
  componentReplicationResult: AiComponentProposalSchema.optional(),
  componentRefineResult: AiComponentProposalSchema.optional(),
});
export type AiJobRecord = z.infer<typeof AiJobRecordSchema>;

export const StartImageAnalysisInputSchema = z.strictObject({
  session: VaultSessionRefSchema,
  inspirationId: SafeIdSchema,
  provider: AiProviderIdSchema.optional(),
});
export type StartImageAnalysisInput = z.input<typeof StartImageAnalysisInputSchema>;

export const StartTasteDistillationInputSchema = z.strictObject({
  session: VaultSessionRefSchema,
  tasteSlug: SafeSlugSchema,
  inspirationIds: z.array(SafeIdSchema).min(1).max(8),
  provider: AiProviderIdSchema.optional(),
});
export type StartTasteDistillationInput = z.input<typeof StartTasteDistillationInputSchema>;

export const CancelAiJobInputSchema = z.strictObject({
  jobId: SafeIdSchema,
  session: VaultSessionRefSchema.optional(),
});
export type CancelAiJobInput = z.infer<typeof CancelAiJobInputSchema>;

export const ListAiJobsInputSchema = z.strictObject({
  session: VaultSessionRefSchema.optional(),
  kind: AiJobKindSchema.optional(),
  limit: z.number().int().min(1).max(200).default(50),
});
export type ListAiJobsInput = z.input<typeof ListAiJobsInputSchema>;

export const ExtensionBridgeStatusSchema = z.strictObject({
  running: z.boolean(),
  host: z.literal("127.0.0.1"),
  port: z.number().int().min(1024).max(65535),
  serverId: SafeIdSchema,
  activeClientCount: z.number().int().nonnegative(),
  vaultOpen: z.boolean(),
  lastClipAt: IsoDateTimeSchema.nullable(),
  lastError: z.string().nullable(),
});
export type ExtensionBridgeStatus = z.infer<typeof ExtensionBridgeStatusSchema>;

export const ExtensionBridgePairingCodeSchema = z.strictObject({
  pairingCode: z.string().min(1),
  port: z.number().int().min(1024).max(65535),
  serverId: SafeIdSchema,
  rotatedAt: IsoDateTimeSchema,
});
export type ExtensionBridgePairingCode = z.infer<typeof ExtensionBridgePairingCodeSchema>;

export const SetExtensionBridgePortInputSchema = z.strictObject({
  port: z.number().int().min(1024).max(65535),
});
export type SetExtensionBridgePortInput = z.infer<typeof SetExtensionBridgePortInputSchema>;

export const VaultEventEntitySchema = z.enum([
  "inspiration",
  "board",
  "taste",
  "component",
  "vault",
]);
export type VaultEventEntity = z.infer<typeof VaultEventEntitySchema>;

export const VaultEventActionSchema = z.enum([
  "created",
  "updated",
  "deleted",
  "batch-updated",
  "reconciled",
  "demo-cleared",
  "demo-restored",
]);
export type VaultEventAction = z.infer<typeof VaultEventActionSchema>;

const incrementalMutationCommonFields = {
  entity: VaultEventEntitySchema.optional(),
  action: VaultEventActionSchema.optional(),
  id: SafeIdSchema.optional(),
  slug: SafeSlugSchema.optional(),
  inspiration: InspirationListItemSchema.optional(),
  board: BoardEntitySchema.optional(),
  tasteSummary: TasteManifestSchema.optional(),
  component: ComponentMetaSchema.optional(),
  counts: VaultCountsSchema.optional(),
  scopeCounts: InspirationScopeCountsSchema.optional(),
  requiresFullRefresh: z.boolean().optional(),
};

export const VaultEventSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...incrementalMutationCommonFields,
    type: z.literal("entity-mutation"),
    vaultInstanceKey: Sha256HexSchema,
    vaultEpoch: z.number().int().nonnegative(),
    ts: IsoDateTimeSchema,
  }),
  z.strictObject({
    ...incrementalMutationCommonFields,
    type: z.literal("inspiration:created"),
    vaultInstanceKey: Sha256HexSchema,
    vaultEpoch: z.number().int().nonnegative(),
    ts: IsoDateTimeSchema,
    inspiration: InspirationListItemSchema,
  }),
  z.strictObject({
    ...incrementalMutationCommonFields,
    type: z.literal("inspiration:updated"),
    vaultInstanceKey: Sha256HexSchema,
    vaultEpoch: z.number().int().nonnegative(),
    ts: IsoDateTimeSchema,
    inspiration: InspirationListItemSchema,
  }),
  z.strictObject({
    ...incrementalMutationCommonFields,
    type: z.literal("inspiration:deleted"),
    vaultInstanceKey: Sha256HexSchema,
    vaultEpoch: z.number().int().nonnegative(),
    ts: IsoDateTimeSchema,
    id: SafeIdSchema,
  }),
  z.strictObject({
    ...incrementalMutationCommonFields,
    type: z.literal("board:upserted"),
    vaultInstanceKey: Sha256HexSchema,
    vaultEpoch: z.number().int().nonnegative(),
    ts: IsoDateTimeSchema,
    board: BoardEntitySchema,
  }),
  z.strictObject({
    ...incrementalMutationCommonFields,
    type: z.literal("board:deleted"),
    vaultInstanceKey: Sha256HexSchema,
    vaultEpoch: z.number().int().nonnegative(),
    ts: IsoDateTimeSchema,
    slug: SafeSlugSchema,
  }),
  z.strictObject({
    ...incrementalMutationCommonFields,
    type: z.literal("taste:upserted"),
    vaultInstanceKey: Sha256HexSchema,
    vaultEpoch: z.number().int().nonnegative(),
    ts: IsoDateTimeSchema,
    taste: TasteManifestSchema,
  }),
  z.strictObject({
    ...incrementalMutationCommonFields,
    type: z.literal("taste:deleted"),
    vaultInstanceKey: Sha256HexSchema,
    vaultEpoch: z.number().int().nonnegative(),
    ts: IsoDateTimeSchema,
    slug: SafeSlugSchema,
  }),
  z.strictObject({
    ...incrementalMutationCommonFields,
    type: z.literal("component:upserted"),
    vaultInstanceKey: Sha256HexSchema,
    vaultEpoch: z.number().int().nonnegative(),
    ts: IsoDateTimeSchema,
    component: ComponentMetaSchema,
  }),
  z.strictObject({
    ...incrementalMutationCommonFields,
    type: z.literal("component:deleted"),
    vaultInstanceKey: Sha256HexSchema,
    vaultEpoch: z.number().int().nonnegative(),
    ts: IsoDateTimeSchema,
    slug: SafeSlugSchema,
  }),
  z.strictObject({
    type: z.literal("vault:switched"),
    vaultInstanceKey: Sha256HexSchema,
    vaultEpoch: z.number().int().nonnegative(),
    ts: IsoDateTimeSchema,
    vaultDir: z.string().min(1),
    vaultId: z.uuid(),
    demoClearGeneration: z.number().int().nonnegative(),
  }),
  z.strictObject({
    type: z.literal("vault:reconciled"),
    vaultInstanceKey: Sha256HexSchema,
    vaultEpoch: z.number().int().nonnegative(),
    ts: IsoDateTimeSchema,
    backfilledReceipts: z.number().int().nonnegative(),
    counts: VaultCountsSchema,
    scopeCounts: InspirationScopeCountsSchema.optional(),
    entity: VaultEventEntitySchema.optional(),
    action: VaultEventActionSchema.optional(),
    requiresFullRefresh: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal("vault:closed"),
    vaultInstanceKey: Sha256HexSchema,
    vaultEpoch: z.number().int().nonnegative(),
    ts: IsoDateTimeSchema,
  }),
  z.strictObject({
    type: z.literal("ai:job:updated"),
    vaultInstanceKey: Sha256HexSchema,
    vaultEpoch: z.number().int().nonnegative(),
    ts: IsoDateTimeSchema,
    job: AiJobRecordSchema,
  }),
  z.strictObject({
    type: z.literal("extension:activity"),
    vaultInstanceKey: Sha256HexSchema,
    vaultEpoch: z.number().int().nonnegative(),
    ts: IsoDateTimeSchema,
    kind: z.enum(["paired", "clip:created", "clip:deduped", "status_changed"]),
    inspirationId: SafeIdSchema.optional(),
    clientClipId: SafeIdSchema.optional(),
    message: z.string().optional(),
  }),
]);
export type VaultEvent = z.infer<typeof VaultEventSchema>;

export type EntityMutationVaultEvent = Extract<
  VaultEvent,
  {
    type:
      | "entity-mutation"
      | "inspiration:created"
      | "inspiration:updated"
      | "inspiration:deleted"
      | "board:upserted"
      | "board:deleted"
      | "taste:upserted"
      | "taste:deleted"
      | "component:upserted"
      | "component:deleted";
  }
>;

export function isEntityMutationEvent(event: VaultEvent): event is EntityMutationVaultEvent {
  return (
    event.type === "entity-mutation" ||
    event.type === "inspiration:created" ||
    event.type === "inspiration:updated" ||
    event.type === "inspiration:deleted" ||
    event.type === "board:upserted" ||
    event.type === "board:deleted" ||
    event.type === "taste:upserted" ||
    event.type === "taste:deleted" ||
    event.type === "component:upserted" ||
    event.type === "component:deleted"
  );
}

export interface AuthStorageStatus {
  available: boolean;
  mode: "encrypted" | "memory-only";
}

export const AuthStorageStatusSchema = z.strictObject({
  available: z.boolean(),
  mode: z.enum(["encrypted", "memory-only"]),
});

export const AuthStorageKeySchema = z.string().min(1).max(200);
export const AuthStorageValueSchema = z.string().max(64 * 1024);

export const AuthStorageGetInputSchema = z.strictObject({
  key: AuthStorageKeySchema,
});
export type AuthStorageGetInput = z.infer<typeof AuthStorageGetInputSchema>;

export const AuthStorageSetInputSchema = z.strictObject({
  key: AuthStorageKeySchema,
  value: AuthStorageValueSchema,
});
export type AuthStorageSetInput = z.infer<typeof AuthStorageSetInputSchema>;

export const AuthStorageRemoveInputSchema = z.strictObject({
  key: AuthStorageKeySchema,
});
export type AuthStorageRemoveInput = z.infer<typeof AuthStorageRemoveInputSchema>;

export const AuthSessionRemovalOwnerSchema = z.strictObject({
  userId: z.string().min(1).max(200),
  sessionId: z.string().min(1).max(200),
});
export const AuthSessionRemovalMatchSchema = z.strictObject({
  accessTokens: z.array(z.string().min(1).max(8192)).max(64).optional(),
  refreshTokens: z.array(z.string().min(1).max(8192)).max(64).optional(),
  userIds: z.array(z.string().min(1).max(200)).max(64).optional(),
  sessionOwners: z.array(AuthSessionRemovalOwnerSchema).max(64).optional(),
});
export const AuthStorageRemoveSessionIfMatchesInputSchema = z.strictObject({
  key: AuthStorageKeySchema,
  match: AuthSessionRemovalMatchSchema,
});
export type AuthStorageRemoveSessionIfMatchesInput = z.infer<
  typeof AuthStorageRemoveSessionIfMatchesInputSchema
>;
export const AuthStorageRegisterSessionRevocationInputSchema =
  AuthStorageRemoveSessionIfMatchesInputSchema;
export type AuthStorageRegisterSessionRevocationInput = AuthStorageRemoveSessionIfMatchesInput;

export const AuthStartOAuthResultSchema = z.strictObject({
  redirectUrl: z.string().min(1),
});
export type AuthStartOAuthResult = z.infer<typeof AuthStartOAuthResultSchema>;

export const AuthOAuthCallbackResultSchema = z.strictObject({
  code: z.string().min(1),
});
export type AuthOAuthCallbackResult = z.infer<typeof AuthOAuthCallbackResultSchema>;

export const AuthOpenExternalInputSchema = z.strictObject({
  url: z.string().min(1),
});
export type AuthOpenExternalInput = z.infer<typeof AuthOpenExternalInputSchema>;

export const OfficialLocaleSchema = z.enum(OFFICIAL_LOCALES);

export const OfficialViewBoundsSchema = z.strictObject({
  x: z.number().finite().min(-100_000).max(100_000),
  y: z.number().finite().min(-100_000).max(100_000),
  width: z.number().finite().min(0).max(100_000),
  height: z.number().finite().min(0).max(100_000),
});
export type OfficialViewBounds = z.infer<typeof OfficialViewBoundsSchema>;

export const OfficialViewSetHostStateInputSchema = z.strictObject({
  isOfficialEffectsRoute: z.boolean(),
  openHostOverlayCount: z.number().int().min(0).max(64),
});
export type OfficialViewSetHostStateInput = z.infer<typeof OfficialViewSetHostStateInputSchema>;

export const OfficialViewLoadInputSchema = z.strictObject({
  locale: OfficialLocaleSchema,
  slug: z
    .string()
    .max(64)
    .refine((value) => value === "" || isKebabCaseSlug(value))
    .optional()
    .default(""),
});
export type OfficialViewLoadInput = z.infer<typeof OfficialViewLoadInputSchema>;

export const OfficialViewNavigateHashInputSchema = z.strictObject({
  slug: z
    .string()
    .max(64)
    .refine((value) => isKebabCaseSlug(value)),
});
export type OfficialViewNavigateHashInput = z.infer<typeof OfficialViewNavigateHashInputSchema>;

export const OfficialViewOpenExternalInputSchema = z.strictObject({
  url: z.string().min(1).max(2048),
});
export type OfficialViewOpenExternalInput = z.infer<typeof OfficialViewOpenExternalInputSchema>;

export const OfficialViewPhaseSchema = z.enum([
  "idle",
  "loading",
  "ready",
  "unavailable",
  "crashed",
]);
export type OfficialViewPhase = z.infer<typeof OfficialViewPhaseSchema>;

export const OfficialViewStateSchema = z.strictObject({
  phase: OfficialViewPhaseSchema,
  url: z.string().max(2048).optional(),
  reason: z.string().max(200).optional(),
  attempt: z.number().int().min(0).optional(),
  navSeq: z.number().int().min(0).optional(),
});
export type OfficialViewState = z.infer<typeof OfficialViewStateSchema>;

export const OfficialViewExternalLinkSchema = z.strictObject({
  url: z.string().min(1).max(2048),
});
export type OfficialViewExternalLink = z.infer<typeof OfficialViewExternalLinkSchema>;

export type {
  BoardEntity,
  BoardMeta,
  CatalogDetailRecord,
  CatalogStatus,
  ComponentDetail,
  ComponentMeta,
  InspirationMeta,
  TasteDetail,
  TasteManifest,
  TasteSummary,
};
