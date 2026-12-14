import {
  type AiTasteDistillationProposal,
  AiTasteDistillationProposalSchema,
  BowerError,
  type InspirationAiAnalysis,
} from "@bower/shared";
import type { z } from "zod";
import { prepareImageForAi, prepareImagesForAi } from "./image-prep.js";
import {
  AiImageAnalysisOutputSchema,
  IMAGE_ANALYSIS_JSON_SCHEMA,
  parseAndValidateAiJson,
  TASTE_DISTILLATION_JSON_SCHEMA,
} from "./schemas.js";
import {
  assertSafeGeminiEndpoint,
  type FetchLike,
  fetchWithNoRedirect,
  GEMINI_DEFAULT_BASE_URL,
} from "./url-guard.js";

export const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash";

interface GeminiApiResponse {
  candidates?: Array<{
    finishReason?: string;
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  error?: { message?: string };
}

function isGeminiJsonSchemaUnsupported(status: number, bodyText: string): boolean {
  if (status !== 400) {
    return false;
  }
  const lower = bodyText.toLowerCase();
  return (
    lower.includes("responsejsonschema") ||
    lower.includes("response_json_schema") ||
    lower.includes("response_schema") ||
    lower.includes("schema")
  );
}

export interface GeminiJsonSessionParams {
  apiKey: string;
  model: string;
  baseUrl?: string;
  jsonSchema: Record<string, unknown>;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
}

export interface GeminiJsonRequestOptions {
  maxOutputTokens?: number;
}

export interface GeminiJsonSession {
  requestJson(
    parts: Array<Record<string, unknown>>,
    options?: GeminiJsonRequestOptions,
  ): Promise<string>;
  hasResponseJsonSchema(): boolean;
}

export function createGeminiJsonSession(params: GeminiJsonSessionParams): GeminiJsonSession {
  const safeBase = assertSafeGeminiEndpoint(params.baseUrl ?? GEMINI_DEFAULT_BASE_URL);
  const cleanBase = safeBase.href.replace(/\/+$/, "");
  const url = `${cleanBase}/models/${encodeURIComponent(params.model)}:generateContent`;
  const fetchImpl = params.fetchImpl ?? globalThis.fetch;

  let includeResponseJsonSchema = true;

  const requestJson = async (
    parts: Array<Record<string, unknown>>,
    options?: GeminiJsonRequestOptions,
  ): Promise<string> => {
    const executeCall = async (activeParts: Array<Record<string, unknown>>): Promise<string> => {
      const generationConfig: Record<string, unknown> = {
        responseMimeType: "application/json",
      };
      if (includeResponseJsonSchema) {
        generationConfig.responseJsonSchema = params.jsonSchema;
      }
      if (options?.maxOutputTokens !== undefined) {
        generationConfig.maxOutputTokens = options.maxOutputTokens;
      }

      const response = await fetchWithNoRedirect(fetchImpl, url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": params.apiKey,
        },
        body: JSON.stringify({
          contents: [{ role: "user", parts: activeParts }],
          generationConfig,
        }),
        signal: params.signal,
      });

      const bodyText = await response.text();
      if (!response.ok) {
        if (includeResponseJsonSchema && isGeminiJsonSchemaUnsupported(response.status, bodyText)) {
          includeResponseJsonSchema = false;
          return executeCall(activeParts);
        }
        throw new BowerError(
          "AI_RESPONSE_INVALID",
          `Gemini API returned HTTP ${response.status}: ${bodyText.slice(0, 300)}`,
          { status: response.status },
        );
      }

      let payload: GeminiApiResponse;
      try {
        payload = JSON.parse(bodyText) as GeminiApiResponse;
      } catch {
        throw new BowerError("AI_RESPONSE_INVALID", "Gemini API returned non-JSON envelope");
      }

      const candidate = payload.candidates?.[0];
      if (!candidate) {
        throw new BowerError("AI_RESPONSE_INVALID", "Gemini response contained empty candidates");
      }
      if (candidate.finishReason === "MAX_TOKENS") {
        throw new BowerError("AI_RESPONSE_INVALID", "Gemini response truncated at MAX_TOKENS", {
          truncated: true,
        });
      }

      const text = (candidate.content?.parts ?? [])
        .map((part) => part.text ?? "")
        .join("")
        .trim();
      if (!text) {
        throw new BowerError("AI_RESPONSE_INVALID", "Gemini candidate contained no text");
      }
      return text;
    };

    return executeCall(parts);
  };

  return {
    requestJson,
    hasResponseJsonSchema: () => includeResponseJsonSchema,
  };
}

async function callGeminiStructured<T>(params: {
  apiKey: string;
  model: string;
  baseUrl?: string;
  prompt: string;
  images: ReadonlyArray<{ mimeType: "image/jpeg"; base64: string }>;
  jsonSchema: Record<string, unknown>;
  outputSchema: z.ZodType<T>;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
}): Promise<T> {
  const session = createGeminiJsonSession({
    apiKey: params.apiKey,
    model: params.model,
    baseUrl: params.baseUrl,
    jsonSchema: params.jsonSchema,
    signal: params.signal,
    fetchImpl: params.fetchImpl,
  });

  const baseParts: Array<Record<string, unknown>> = [
    { text: params.prompt },
    ...params.images.map((img) => ({
      inlineData: {
        mimeType: img.mimeType,
        data: img.base64,
      },
    })),
  ];

  const firstText = await session.requestJson(baseParts);
  try {
    return parseAndValidateAiJson(firstText, params.outputSchema);
  } catch (firstErr) {
    if (
      !BowerError.isBowerError(firstErr) ||
      (firstErr.code !== "AI_RESPONSE_INVALID" && firstErr.code !== "AI_SCHEMA_VALIDATION_FAILED")
    ) {
      throw firstErr;
    }
    const repairText = await session.requestJson([
      ...baseParts,
      {
        text: `${params.prompt}\n\nYour previous response failed JSON/schema validation (${firstErr.message}). Return ONLY a single valid JSON object matching the exact schema:\n${JSON.stringify(params.jsonSchema)}`,
      },
      { text: `Previous invalid output:\n${firstText.slice(0, 2000)}` },
    ]);
    return parseAndValidateAiJson(repairText, params.outputSchema);
  }
}

export async function analyzeImageWithGemini(params: {
  apiKey: string;
  imageBytes: Uint8Array;
  model?: string;
  baseUrl?: string;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
}): Promise<InspirationAiAnalysis> {
  if (!params.apiKey.trim()) {
    throw new BowerError("AI_NOT_CONFIGURED", "Gemini API key is not configured");
  }
  const model = params.model?.trim() || DEFAULT_GEMINI_MODEL;
  const prepared = await prepareImageForAi(params.imageBytes);
  const output = await callGeminiStructured({
    apiKey: params.apiKey,
    model,
    baseUrl: params.baseUrl,
    prompt:
      "Analyze this UI/visual design inspiration screenshot. Return JSON with summary, suggestedTags, suggestedDimensions (subset of color, layout, texture, component), and concise notes.",
    images: [prepared],
    jsonSchema: IMAGE_ANALYSIS_JSON_SCHEMA,
    outputSchema: AiImageAnalysisOutputSchema,
    signal: params.signal,
    fetchImpl: params.fetchImpl,
  });

  return {
    ...output,
    provider: "gemini",
    model,
    analyzedAt: new Date().toISOString(),
  };
}

export async function distillTasteWithGemini(params: {
  apiKey: string;
  images: readonly Uint8Array[];
  model?: string;
  baseUrl?: string;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
}): Promise<AiTasteDistillationProposal> {
  if (!params.apiKey.trim()) {
    throw new BowerError("AI_NOT_CONFIGURED", "Gemini API key is not configured");
  }
  const model = params.model?.trim() || DEFAULT_GEMINI_MODEL;
  const prepared = await prepareImagesForAi(params.images);

  return callGeminiStructured({
    apiKey: params.apiKey,
    model,
    baseUrl: params.baseUrl,
    prompt:
      "Distill a cohesive visual taste system from these reference inspirations. Return JSON with suggestedName, summary, tags, spacingScale (compact|balanced|airy), radiusScale (sharp|restrained|soft|rounded), elevationScale (flat|glass|elevated), neutralWarmth (cool|neutral|warm), optional primaryColorHexOrOklch/backgroundColorHexOrOklch, personalDo, and personalDont.",
    images: prepared,
    jsonSchema: TASTE_DISTILLATION_JSON_SCHEMA,
    outputSchema: AiTasteDistillationProposalSchema,
    signal: params.signal,
    fetchImpl: params.fetchImpl,
  });
}
