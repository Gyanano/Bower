import {
  COMPONENT_RUNTIME_DEPENDENCIES,
  type ComponentPreviewParams,
  ComponentPreviewParamsSchema,
  type ComponentRuntimeDep,
  ComponentRuntimeDepSchema,
  MAX_COMPONENT_SOURCE_CHARS,
} from "@bower/shared";
import { z } from "zod";

export const ComponentGenerationOutputSchema = z.strictObject({
  summary: z.string().trim().min(1).max(1000),
  code: z.string().min(1).max(MAX_COMPONENT_SOURCE_CHARS),
  runtimeDeps: z.array(ComponentRuntimeDepSchema).min(1).max(8),
  previewParams: ComponentPreviewParamsSchema.optional(),
  aestheticTags: z.array(z.string().trim().min(1).max(64)).max(24).default([]),
  designNotes: z.string().max(2000).optional(),
});
export type ComponentGenerationOutput = z.infer<typeof ComponentGenerationOutputSchema>;

export const ComponentRefineOutputSchema = z.strictObject({
  summary: z.string().trim().min(1).max(1000),
  code: z.string().min(1).max(MAX_COMPONENT_SOURCE_CHARS),
  runtimeDeps: z.array(ComponentRuntimeDepSchema).min(1).max(8),
  previewParams: ComponentPreviewParamsSchema.optional(),
  aestheticTags: z.array(z.string().trim().min(1).max(64)).max(24).default([]),
  changeSummary: z.string().trim().min(1).max(500),
  designNotes: z.string().max(2000).optional(),
});
export type ComponentRefineOutput = z.infer<typeof ComponentRefineOutputSchema>;

export type ComponentGenerationPayload = ComponentGenerationOutput | ComponentRefineOutput;

export const COMPONENT_PREVIEW_PARAMS_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    viewport: {
      type: "object",
      additionalProperties: false,
      properties: {
        width: { type: "integer", minimum: 160, maximum: 1920 },
        height: { type: "integer", minimum: 120, maximum: 1200 },
      },
    },
    background: { type: "string", enum: ["host", "light", "dark", "taste"] },
    scale: { type: "number", minimum: 0.25, maximum: 2 },
    defaultProps: { type: "object" },
    autoplay: { type: "boolean" },
    respectReducedMotion: { type: "boolean" },
  },
} as const;

const COMPONENT_COMMON_PROPERTIES = {
  summary: { type: "string", minLength: 1, maxLength: 1000 },
  code: { type: "string", minLength: 1, maxLength: MAX_COMPONENT_SOURCE_CHARS },
  runtimeDeps: {
    type: "array",
    minItems: 1,
    maxItems: 8,
    items: { type: "string", enum: [...COMPONENT_RUNTIME_DEPENDENCIES] },
  },
  previewParams: COMPONENT_PREVIEW_PARAMS_JSON_SCHEMA,
  aestheticTags: {
    type: "array",
    maxItems: 24,
    items: { type: "string", minLength: 1, maxLength: 64 },
  },
  designNotes: { type: "string", maxLength: 2000 },
} as const;

export const COMPONENT_GENERATION_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "code", "runtimeDeps", "aestheticTags"],
  properties: COMPONENT_COMMON_PROPERTIES,
} as const;

export const COMPONENT_REFINE_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "code", "runtimeDeps", "aestheticTags", "changeSummary"],
  properties: {
    ...COMPONENT_COMMON_PROPERTIES,
    changeSummary: { type: "string", minLength: 1, maxLength: 500 },
  },
} as const;

export interface NormalizedComponentPayload {
  summary: string;
  code: string;
  runtimeDeps: ComponentRuntimeDep[];
  previewParams?: ComponentPreviewParams;
  aestheticTags: string[];
  designNotes?: string;
  changeSummary?: string;
}

export function normalizeComponentPayload(
  payload: ComponentGenerationPayload,
): NormalizedComponentPayload {
  const base = {
    summary: payload.summary,
    code: payload.code,
    runtimeDeps: [...new Set(payload.runtimeDeps)],
    ...(payload.previewParams !== undefined ? { previewParams: payload.previewParams } : {}),
    aestheticTags: [...new Set(payload.aestheticTags)],
    ...(payload.designNotes !== undefined ? { designNotes: payload.designNotes } : {}),
  };
  if ("changeSummary" in payload) {
    return { ...base, changeSummary: payload.changeSummary };
  }
  return base;
}
