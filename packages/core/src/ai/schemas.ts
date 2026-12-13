import { AiTasteDistillationProposalSchema, BowerError, DimensionTagSchema } from "@bower/shared";
import { z } from "zod";

export const AiImageAnalysisOutputSchema = z.strictObject({
  summary: z.string().trim().min(1).max(2000),
  suggestedTags: z.array(z.string().trim().min(1).max(64)).max(24).default([]),
  suggestedDimensions: z.array(DimensionTagSchema).max(4).default([]),
  notes: z.string().max(4000).default(""),
});
export type AiImageAnalysisOutput = z.infer<typeof AiImageAnalysisOutputSchema>;

export const IMAGE_ANALYSIS_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "suggestedTags", "suggestedDimensions", "notes"],
  properties: {
    summary: { type: "string", minLength: 1, maxLength: 2000 },
    suggestedTags: {
      type: "array",
      maxItems: 24,
      items: { type: "string", minLength: 1, maxLength: 64 },
    },
    suggestedDimensions: {
      type: "array",
      maxItems: 4,
      items: { type: "string", enum: ["color", "layout", "texture", "component"] },
    },
    notes: { type: "string", maxLength: 4000 },
  },
} as const;

export const TASTE_DISTILLATION_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "summary",
    "tags",
    "spacingScale",
    "radiusScale",
    "elevationScale",
    "neutralWarmth",
    "personalDo",
    "personalDont",
  ],
  properties: {
    suggestedName: { type: "string", minLength: 1, maxLength: 120 },
    summary: { type: "string", minLength: 1, maxLength: 2000 },
    tags: {
      type: "array",
      maxItems: 24,
      items: { type: "string", minLength: 1, maxLength: 64 },
    },
    spacingScale: { type: "string", enum: ["compact", "balanced", "airy"] },
    radiusScale: { type: "string", enum: ["sharp", "restrained", "soft", "rounded"] },
    elevationScale: { type: "string", enum: ["flat", "glass", "elevated"] },
    neutralWarmth: { type: "string", enum: ["cool", "neutral", "warm"] },
    primaryColorHexOrOklch: { type: "string", minLength: 1, maxLength: 64 },
    backgroundColorHexOrOklch: { type: "string", minLength: 1, maxLength: 64 },
    personalDo: {
      type: "array",
      maxItems: 12,
      items: { type: "string", minLength: 1, maxLength: 300 },
    },
    personalDont: {
      type: "array",
      maxItems: 12,
      items: { type: "string", minLength: 1, maxLength: 300 },
    },
  },
} as const;

export { AiTasteDistillationProposalSchema };

/**
 * Extracts the first balanced top-level `{ ... }` JSON object from raw model text,
 * correctly ignoring braces inside JSON string literals and markdown fences.
 */
export function extractFirstBalancedJsonObject(rawText: string): string {
  const start = rawText.indexOf("{");
  if (start === -1) {
    throw new BowerError("AI_RESPONSE_INVALID", "AI response did not contain a JSON object");
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < rawText.length; i += 1) {
    const ch = rawText[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return rawText.slice(start, i + 1);
      }
    }
  }

  throw new BowerError("AI_RESPONSE_INVALID", "AI response contained an unterminated JSON object");
}

export function parseAndValidateAiJson<T>(rawText: string, schema: z.ZodType<T>): T {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new BowerError("AI_RESPONSE_INVALID", "AI response text was empty");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    const extracted = extractFirstBalancedJsonObject(trimmed);
    try {
      parsed = JSON.parse(extracted);
    } catch (err) {
      throw new BowerError("AI_RESPONSE_INVALID", "Failed to parse AI JSON output", {
        cause: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const validated = schema.safeParse(parsed);
  if (!validated.success) {
    throw new BowerError("AI_SCHEMA_VALIDATION_FAILED", "AI JSON output failed schema validation", {
      issues: validated.error.issues,
    });
  }
  return validated.data;
}
