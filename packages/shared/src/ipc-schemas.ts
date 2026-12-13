import { z } from "zod";
import type { BowerErrorCode } from "./errors.js";
import {
  AiProviderIdSchema,
  type BoardEntity,
  CaptureSourceSchema,
  type ComponentDetail,
  type ComponentMeta,
  ComponentStatusSchema,
  DesignTokensDtcgSchema,
  HttpUrlSchema,
  type InspirationMeta,
  InspirationStatusSchema,
  SafeIdSchema,
  SafeSlugSchema,
  type TasteDetail,
  type TasteManifest,
  type VaultManifest,
} from "./schemas.js";

export interface AppInfo {
  name: string;
  version: string;
  platform: NodeJS.Platform;
  arch: string;
  electronVersion: string;
  nodeVersion: string;
  isPackaged: boolean;
}

export const OpenExternalInputSchema = z.strictObject({
  url: HttpUrlSchema,
});
export type OpenExternalInput = z.infer<typeof OpenExternalInputSchema>;

export interface VaultCounts {
  inspirations: number;
  boards: number;
  tastes: number;
  components: number;
}

export interface VaultStatus {
  isOpen: boolean;
  vaultDir: string | null;
  cacheDir: string | null;
  indexDbPath: string | null;
  manifest: VaultManifest | null;
  counts: VaultCounts;
  lastReconciledAt: string | null;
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

export interface ClearDemoBoardResult {
  removedBoardSlugs: string[];
  removedInspirationIds: string[];
  removedBlobCount: number;
}

export const ListInspirationsQuerySchema = z.strictObject({
  boardSlug: SafeSlugSchema.optional(),
  status: InspirationStatusSchema.optional(),
  tag: z.string().trim().min(1).max(64).optional(),
  includeDemo: z.boolean().default(true),
  limit: z.number().int().min(1).max(500).default(200),
  offset: z.number().int().min(0).default(0),
});
export type ListInspirationsQuery = z.input<typeof ListInspirationsQuerySchema>;

export const GetInspirationInputSchema = z.strictObject({
  id: SafeIdSchema,
});

export const ImportImageInputSchema = z
  .strictObject({
    filePath: z.string().min(1).optional(),
    bytesBase64: z.string().min(1).optional(),
    fileName: z.string().max(255).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    notes: z.string().max(10000).optional(),
    sourcePageUrl: HttpUrlSchema.optional(),
    sourceImageUrl: HttpUrlSchema.optional(),
    captureSource: CaptureSourceSchema.default("manual"),
    boardSlugs: z.array(SafeSlugSchema).default([]),
    tags: z.array(z.string().trim().min(1).max(64)).default([]),
    paletteOklch: z.array(z.string().trim().min(1).max(64)).default([]),
    isDemo: z.boolean().optional(),
  })
  .refine((value) => Boolean(value.filePath || value.bytesBase64), {
    message: "Either filePath or bytesBase64 must be provided",
  });
export type ImportImageInput = z.input<typeof ImportImageInputSchema>;

export interface ImportImageResult {
  inspiration: InspirationMeta;
  deduplicated: boolean;
  thumbGenerated: boolean;
}

export const UpdateInspirationInputSchema = z.strictObject({
  id: SafeIdSchema,
  title: z.string().trim().min(1).max(200).optional(),
  notes: z.string().max(10000).optional(),
  boardSlugs: z.array(SafeSlugSchema).optional(),
  tags: z.array(z.string().trim().min(1).max(64)).optional(),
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

export const SearchInspirationsInputSchema = z.strictObject({
  query: z.string().max(200),
  boardSlug: SafeSlugSchema.optional(),
  status: InspirationStatusSchema.optional(),
  limit: z.number().int().min(1).max(200).default(100),
});
export type SearchInspirationsInput = z.input<typeof SearchInspirationsInputSchema>;

export const UpsertBoardInputSchema = z.strictObject({
  slug: SafeSlugSchema,
  name: z.string().trim().min(1).max(120),
  description: z.string().max(1000).optional(),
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
  tokens: DesignTokensDtcgSchema,
  customNotes: z.string().max(20000).optional(),
});
export type UpsertTasteInput = z.input<typeof UpsertTasteInputSchema>;

export const DeleteTasteInputSchema = z.strictObject({
  slug: SafeSlugSchema,
});

export const GetComponentInputSchema = z.strictObject({
  slug: SafeSlugSchema,
});

export const UpsertComponentInputSchema = z.strictObject({
  slug: SafeSlugSchema,
  name: z.string().trim().min(1).max(120),
  category: z.string().trim().min(1).max(80),
  tasteSlug: SafeSlugSchema.optional(),
  sourceInspirationIds: z.array(SafeIdSchema).default([]),
  isStarterTemplate: z.boolean().optional(),
  status: ComponentStatusSchema.default("draft"),
  code: z.string().min(1).max(500000),
});
export type UpsertComponentInput = z.input<typeof UpsertComponentInputSchema>;

export const DeleteComponentInputSchema = z.strictObject({
  slug: SafeSlugSchema,
});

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
});
export type SetAiApiKeyInput = z.infer<typeof SetAiApiKeyInputSchema>;

export const DeleteAiApiKeyInputSchema = z.strictObject({
  provider: AiProviderIdSchema,
});

export type {
  BoardEntity,
  ComponentDetail,
  ComponentMeta,
  InspirationMeta,
  TasteDetail,
  TasteManifest,
};
