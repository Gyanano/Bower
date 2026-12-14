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
  assertSafeOpenAiCompatibleEndpoint,
  type FetchLike,
  fetchWithNoRedirect,
} from "./url-guard.js";

export const DEFAULT_OPENAI_COMPATIBLE_MODEL = "gpt-4.1-mini";
export const MAX_OPENAI_COMPATIBLE_HTTP_ATTEMPTS = 4;

type FormatMode = "json_schema" | "json_object" | "prompt_only";

interface OpenAiChatResponse {
  choices?: Array<{
    finish_reason?: string;
    message?: {
      content?: string | Array<{ type?: string; text?: string }>;
    };
  }>;
}

function isFormatUnsupportedResponse(status: number, bodyText: string): boolean {
  if (status !== 400 && status !== 422) {
    return false;
  }
  const lower = bodyText.toLowerCase();
  const mentionsFormat =
    lower.includes("response_format") ||
    lower.includes("json_schema") ||
    lower.includes("json_object") ||
    lower.includes("structured");
  const indicatesUnsupported =
    lower.includes("unsupported") ||
    lower.includes("not support") ||
    lower.includes("unknown") ||
    lower.includes("invalid parameter") ||
    lower.includes("unrecognized");
  return (
    mentionsFormat && (indicatesUnsupported || status === 422 || lower.includes("response_format"))
  );
}

function extractMessageText(payload: OpenAiChatResponse): string {
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content === "string") {
    return content.trim();
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part.text === "string" ? part.text : ""))
      .join("")
      .trim();
  }
  return "";
}

export type OpenAiCompatibleMessage = Record<string, unknown>;

export interface OpenAiCompatibleJsonSessionParams {
  apiKey: string;
  baseUrl: string;
  model: string;
  allowLocalLoopback?: boolean;
  boundOrigin?: string;
  schemaName: string;
  jsonSchema: Record<string, unknown>;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
}

export interface OpenAiCompatibleJsonRequestOptions {
  maxOutputTokens?: number;
}

export interface OpenAiCompatibleJsonSession {
  requestJson(
    messages: OpenAiCompatibleMessage[],
    options?: OpenAiCompatibleJsonRequestOptions,
  ): Promise<string>;
  getAttemptCount(): number;
  getMaxAttempts(): number;
  getMode(): FormatMode;
}

export function createOpenAiCompatibleJsonSession(
  params: OpenAiCompatibleJsonSessionParams,
): OpenAiCompatibleJsonSession {
  const initialParsed = assertSafeOpenAiCompatibleEndpoint(params.baseUrl, {
    allowLocalLoopback: params.allowLocalLoopback,
    boundOrigin: params.boundOrigin,
  });
  const boundOrigin = params.boundOrigin ?? initialParsed.origin;
  const endpointUrl = `${initialParsed.href.replace(/\/+$/, "")}/chat/completions`;
  const fetchImpl = params.fetchImpl ?? globalThis.fetch;

  let httpAttempts = 0;
  let mode: FormatMode = "json_schema";

  const nextDowngradeMode = (current: FormatMode): FormatMode | null => {
    if (current === "json_schema") return "json_object";
    if (current === "json_object") return "prompt_only";
    return null;
  };

  const buildRequestBody = (
    activeMode: FormatMode,
    messages: OpenAiCompatibleMessage[],
    maxOutputTokens?: number,
  ): Record<string, unknown> => {
    const body: Record<string, unknown> = {
      model: params.model,
      messages,
      temperature: 0.2,
    };
    if (maxOutputTokens !== undefined) {
      body.max_tokens = maxOutputTokens;
    }
    if (activeMode === "json_schema") {
      body.response_format = {
        type: "json_schema",
        json_schema: {
          name: params.schemaName,
          strict: true,
          schema: params.jsonSchema,
        },
      };
    } else if (activeMode === "json_object") {
      body.response_format = { type: "json_object" };
    }
    return body;
  };

  const requestJson = async (
    messages: OpenAiCompatibleMessage[],
    options?: OpenAiCompatibleJsonRequestOptions,
  ): Promise<string> => {
    while (httpAttempts < MAX_OPENAI_COMPATIBLE_HTTP_ATTEMPTS) {
      assertSafeOpenAiCompatibleEndpoint(endpointUrl, {
        allowLocalLoopback: params.allowLocalLoopback,
        boundOrigin,
      });

      httpAttempts += 1;
      const response = await fetchWithNoRedirect(fetchImpl, endpointUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${params.apiKey}`,
        },
        body: JSON.stringify(buildRequestBody(mode, messages, options?.maxOutputTokens)),
        signal: params.signal,
      });

      const bodyText = await response.text();
      if (!response.ok) {
        if (isFormatUnsupportedResponse(response.status, bodyText)) {
          const downgraded = nextDowngradeMode(mode);
          if (downgraded) {
            mode = downgraded;
            continue;
          }
        }
        throw new BowerError(
          "AI_RESPONSE_INVALID",
          `OpenAI-compatible API returned HTTP ${response.status}: ${bodyText.slice(0, 300)}`,
          { status: response.status, mode },
        );
      }

      let payload: OpenAiChatResponse;
      try {
        payload = JSON.parse(bodyText) as OpenAiChatResponse;
      } catch {
        throw new BowerError(
          "AI_RESPONSE_INVALID",
          "OpenAI-compatible response was not valid JSON",
        );
      }

      const choice = payload.choices?.[0];
      if (!choice) {
        throw new BowerError("AI_RESPONSE_INVALID", "OpenAI-compatible response had no choices");
      }
      if (choice.finish_reason === "length") {
        throw new BowerError(
          "AI_RESPONSE_INVALID",
          "OpenAI-compatible response truncated at token limit",
          { truncated: true },
        );
      }

      const text = extractMessageText(payload);
      if (!text) {
        throw new BowerError("AI_RESPONSE_INVALID", "OpenAI-compatible choice had empty content");
      }
      return text;
    }

    throw new BowerError(
      "AI_RESPONSE_INVALID",
      `Exceeded max AI HTTP attempt budget (${MAX_OPENAI_COMPATIBLE_HTTP_ATTEMPTS})`,
    );
  };

  return {
    requestJson,
    getAttemptCount: () => httpAttempts,
    getMaxAttempts: () => MAX_OPENAI_COMPATIBLE_HTTP_ATTEMPTS,
    getMode: () => mode,
  };
}

async function callOpenAiCompatibleStructured<T>(params: {
  apiKey: string;
  baseUrl: string;
  model: string;
  allowLocalLoopback?: boolean;
  boundOrigin?: string;
  schemaName: string;
  prompt: string;
  images: ReadonlyArray<{ mimeType: "image/jpeg"; base64: string }>;
  jsonSchema: Record<string, unknown>;
  outputSchema: z.ZodType<T>;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
}): Promise<T> {
  const session = createOpenAiCompatibleJsonSession(params);

  const baseUserMessage: OpenAiCompatibleMessage = {
    role: "user",
    content: [
      {
        type: "text",
        text: `${params.prompt}\nRespond strictly with JSON conforming to:\n${JSON.stringify(params.jsonSchema)}`,
      },
      ...params.images.map((img) => ({
        type: "image_url",
        image_url: {
          url: `data:${img.mimeType};base64,${img.base64}`,
        },
      })),
    ],
  };

  const firstText = await session.requestJson([baseUserMessage]);
  try {
    return parseAndValidateAiJson(firstText, params.outputSchema);
  } catch (firstErr) {
    if (
      !BowerError.isBowerError(firstErr) ||
      (firstErr.code !== "AI_RESPONSE_INVALID" && firstErr.code !== "AI_SCHEMA_VALIDATION_FAILED")
    ) {
      throw firstErr;
    }
    if (session.getAttemptCount() >= session.getMaxAttempts()) {
      throw firstErr;
    }
    const repairText = await session.requestJson([
      baseUserMessage,
      { role: "assistant", content: firstText.slice(0, 2000) },
      {
        role: "user",
        content: `Your previous JSON failed validation (${firstErr.message}). Return ONLY a valid JSON object matching:\n${JSON.stringify(params.jsonSchema)}`,
      },
    ]);
    return parseAndValidateAiJson(repairText, params.outputSchema);
  }
}

export async function analyzeImageWithOpenAiCompatible(params: {
  apiKey: string;
  baseUrl: string;
  imageBytes: Uint8Array;
  model?: string;
  allowLocalLoopback?: boolean;
  boundOrigin?: string;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
}): Promise<InspirationAiAnalysis> {
  if (!params.apiKey.trim()) {
    throw new BowerError("AI_NOT_CONFIGURED", "OpenAI-compatible API key is not configured");
  }
  const model = params.model?.trim() || DEFAULT_OPENAI_COMPATIBLE_MODEL;
  const prepared = await prepareImageForAi(params.imageBytes);
  const output = await callOpenAiCompatibleStructured({
    apiKey: params.apiKey,
    baseUrl: params.baseUrl,
    model,
    allowLocalLoopback: params.allowLocalLoopback,
    boundOrigin: params.boundOrigin,
    schemaName: "bower_image_analysis",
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
    provider: "openai-compatible",
    model,
    analyzedAt: new Date().toISOString(),
  };
}

export async function distillTasteWithOpenAiCompatible(params: {
  apiKey: string;
  baseUrl: string;
  images: readonly Uint8Array[];
  model?: string;
  allowLocalLoopback?: boolean;
  boundOrigin?: string;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
}): Promise<AiTasteDistillationProposal> {
  if (!params.apiKey.trim()) {
    throw new BowerError("AI_NOT_CONFIGURED", "OpenAI-compatible API key is not configured");
  }
  const model = params.model?.trim() || DEFAULT_OPENAI_COMPATIBLE_MODEL;
  const prepared = await prepareImagesForAi(params.images);

  return callOpenAiCompatibleStructured({
    apiKey: params.apiKey,
    baseUrl: params.baseUrl,
    model,
    allowLocalLoopback: params.allowLocalLoopback,
    boundOrigin: params.boundOrigin,
    schemaName: "bower_taste_distillation",
    prompt:
      "Distill a cohesive visual taste system from these reference inspirations. Return JSON with suggestedName, summary, tags, spacingScale (compact|balanced|airy), radiusScale (sharp|restrained|soft|rounded), elevationScale (flat|glass|elevated), neutralWarmth (cool|neutral|warm), optional primaryColorHexOrOklch/backgroundColorHexOrOklch, personalDo, and personalDont.",
    images: prepared,
    jsonSchema: TASTE_DISTILLATION_JSON_SCHEMA,
    outputSchema: AiTasteDistillationProposalSchema,
    signal: params.signal,
    fetchImpl: params.fetchImpl,
  });
}
