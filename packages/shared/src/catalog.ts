import { z } from "zod";
import { isKebabCaseSlug, isOfficialStyleSlug } from "./official-effects.js";

export const CatalogTranslationSchema = z.strictObject({
  zh: z.string().min(1),
  en: z.string().min(1),
  ja: z.string().min(1),
});
export type CatalogTranslation = z.infer<typeof CatalogTranslationSchema>;

const CatalogTitleSchema = CatalogTranslationSchema;

export const CatalogMediaSchema = z.strictObject({
  cover: z.string().min(1).nullable().optional(),
  webm: z.string().min(1).nullable().optional(),
  mp4: z.string().min(1).nullable().optional(),
});
export type CatalogMedia = z.infer<typeof CatalogMediaSchema>;

const CatalogStyleSlugSchema = z
  .string()
  .min(1)
  .max(40)
  .refine((value) => isOfficialStyleSlug(value), "style must be kebab-case");
const CatalogEffectSlugSchema = z
  .string()
  .min(1)
  .max(64)
  .refine((value) => isKebabCaseSlug(value), "id must be kebab-case");

export const CatalogItemSchema = z
  .object({
    id: CatalogEffectSlugSchema,
    title: CatalogTitleSchema,
    category: z.string().min(1).max(64),
    style: CatalogStyleSlugSchema.optional(),
    origin: z.string().min(1).max(64),
    aspect: z.number().finite().positive().max(10).optional(),
    media: CatalogMediaSchema.optional().default({}),
    pick: z.boolean().default(false),
    hasDemo: z.boolean().default(false),
  })
  .loose();
export type CatalogItem = z.infer<typeof CatalogItemSchema>;

export const CatalogCategoriesSchema = z.record(
  z.string().min(1).max(64),
  CatalogTranslationSchema,
);
export type CatalogCategories = z.infer<typeof CatalogCategoriesSchema>;

export const CatalogStyleRegistryEntrySchema = z.strictObject({
  id: CatalogStyleSlugSchema,
  labels: CatalogTranslationSchema,
});
export type CatalogStyleRegistryEntry = z.infer<typeof CatalogStyleRegistryEntrySchema>;

export const CatalogStylesSchema = z.array(CatalogStyleRegistryEntrySchema).max(200);

export const CatalogPageSchema = z
  .object({
    items: z.array(CatalogItemSchema).max(500),
    nextCursor: z.string().min(1).max(2048).nullable(),
    total: z.number().int().min(0).max(100_000),
    limit: z.number().int().positive().max(500).optional(),
    categories: CatalogCategoriesSchema,
    styles: CatalogStylesSchema,
    catalogHash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .loose();
export type CatalogPage = z.infer<typeof CatalogPageSchema>;

export const CatalogControlSchema = z
  .object({
    type: z.string().min(1).max(32),
    default: z.union([z.number(), z.boolean(), z.string()]),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    step: z.number().finite().optional(),
    unit: z.string().max(32).optional(),
    label: CatalogTranslationSchema,
    description: CatalogTranslationSchema.optional(),
  })
  .loose();
export type CatalogControl = z.infer<typeof CatalogControlSchema>;

export const CatalogDetailSchema = z
  .object({
    id: CatalogEffectSlugSchema,
    title: CatalogTitleSchema,
    category: z.string().min(1).max(64),
    style: CatalogStyleSlugSchema.optional(),
    origin: z.string().min(1).max(64),
    aspect: z.number().finite().positive().max(10).optional(),
    media: CatalogMediaSchema.optional().default({}),
    pick: z.boolean().default(false),
    hasDemo: z.boolean().default(false),
    name: z.string().min(1).max(160).optional(),
    description: CatalogTranslationSchema.optional(),
    access: CatalogTranslationSchema.optional(),
    controls: z.record(z.string().min(1).max(64), CatalogControlSchema).optional().default({}),
    catalogHash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .loose();
export type CatalogDetail = z.infer<typeof CatalogDetailSchema>;

export const CatalogSnapshotSchema = z.strictObject({
  version: z.literal(1),
  catalogHash: z.string().regex(/^[0-9a-f]{64}$/),
  total: z.number().int().min(0),
  categories: CatalogCategoriesSchema,
  styles: CatalogStylesSchema,
  items: z.array(CatalogItemSchema),
  fetchedAt: z.string().min(1),
  lastCheckedAt: z.string().min(1).optional(),
});
export type CatalogSnapshot = z.infer<typeof CatalogSnapshotSchema>;

export const CatalogStatusSchema = z.strictObject({
  snapshot: CatalogSnapshotSchema.nullable(),
  lastCheckedAt: z.number().finite().nullable(),
  lastError: z.string().max(500).nullable(),
  refreshing: z.boolean(),
  revision: z.number().int().min(0),
});
export type CatalogStatus = z.infer<typeof CatalogStatusSchema>;

export type CatalogMediaKind = "cover" | "video";

export const CatalogGetMediaInputSchema = z.strictObject({
  slug: CatalogEffectSlugSchema,
  kind: z.enum(["cover", "video"]),
});
export type CatalogGetMediaInput = z.infer<typeof CatalogGetMediaInputSchema>;

export const CatalogGetDetailInputSchema = z.strictObject({
  slug: CatalogEffectSlugSchema,
});
export type CatalogGetDetailInput = z.infer<typeof CatalogGetDetailInputSchema>;

export const CatalogRefreshInputSchema = z.strictObject({
  manual: z.boolean().optional().default(false),
});
export type CatalogRefreshInput = z.infer<typeof CatalogRefreshInputSchema>;

export const CatalogTouchInputSchema = z.strictObject({
  source: z.enum(["enter-official", "network-resumed", "startup", "manual"]),
});
export type CatalogTouchInput = z.infer<typeof CatalogTouchInputSchema>;

export const CatalogMediaResultSchema = z.strictObject({
  slug: CatalogEffectSlugSchema,
  kind: z.enum(["cover", "video"]),
  contentType: z.enum(["image/webp", "video/mp4"]),
  bytes: z.instanceof(Uint8Array),
});
export type CatalogMediaResult = z.infer<typeof CatalogMediaResultSchema>;

export interface CatalogDetailRecord {
  slug: string;
  catalogHash: string;
  detail: CatalogDetail;
  fetchedAt: string;
}
