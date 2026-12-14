import {
  type AiComponentProposal,
  AiComponentProposalSchema,
  BowerError,
  type ComponentPreviewParams,
  type ComponentRuntimeDep,
} from "@bower/shared";
import type { z } from "zod";
import { validateComponentSource } from "../vault.js";
import {
  buildComponentRefinePrompt,
  buildComponentReplicationPrompt,
  buildComponentTasteSummary,
  type ComponentHistoryEntry,
  type ComponentReplicationPromptParams,
  type ComponentSourceSummary,
  type ComponentTasteSummaryInput,
} from "./component-prompts.js";
import {
  COMPONENT_GENERATION_JSON_SCHEMA,
  COMPONENT_REFINE_JSON_SCHEMA,
  ComponentGenerationOutputSchema,
  ComponentRefineOutputSchema,
  normalizeComponentPayload,
} from "./component-schemas.js";
import { createGeminiJsonSession, DEFAULT_GEMINI_MODEL } from "./gemini.js";
import { type PreparedAiImage, prepareImagesForAi } from "./image-prep.js";
import {
  createOpenAiCompatibleJsonSession,
  DEFAULT_OPENAI_COMPATIBLE_MODEL,
} from "./openai-compatible.js";
import { parseAndValidateAiJson } from "./schemas.js";
import type { FetchLike } from "./url-guard.js";

export const COMPONENT_AI_MAX_IMAGES = 8;
export const COMPONENT_AI_DEFAULT_MAX_OUTPUT_TOKENS = 8192;

export interface ComponentCompileCheckInput {
  source: string;
  runtimeDeps: readonly ComponentRuntimeDep[];
}

export type ComponentCompileCheck = (
  input: ComponentCompileCheckInput,
) => Promise<{ warnings?: readonly string[] } | undefined>;

interface ComponentAdapterCommonParams {
  apiKey: string;
  model?: string;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
  tasteSummary?: string;
  tasteContext?: ComponentTasteSummaryInput;
  recentComponents?: readonly ComponentHistoryEntry[];
  compileCheck?: ComponentCompileCheck;
  maxOutputTokens?: number;
}

export interface ComponentReplicationOpenAiParams extends ComponentAdapterCommonParams {
  baseUrl: string;
  allowLocalLoopback?: boolean;
  boundOrigin?: string;
  images: readonly Uint8Array[];
  brief: string;
  sourceSummaries?: readonly ComponentSourceSummary[];
  targetContext?: ComponentReplicationPromptParams["targetContext"];
}

export interface ComponentReplicationGeminiParams extends ComponentAdapterCommonParams {
  baseUrl?: string;
  images: readonly Uint8Array[];
  brief: string;
  sourceSummaries?: readonly ComponentSourceSummary[];
  targetContext?: ComponentReplicationPromptParams["targetContext"];
}

export interface ComponentRefineOpenAiParams extends ComponentAdapterCommonParams {
  baseUrl: string;
  allowLocalLoopback?: boolean;
  boundOrigin?: string;
  images?: readonly Uint8Array[];
  instruction: string;
  currentCode: string;
  previewParams?: ComponentPreviewParams;
  componentMeta?: {
    slug?: string;
    name?: string;
    version?: number;
    summary?: string;
    tags?: readonly string[];
  };
  lastCompileErrors?: string | null;
}

export interface ComponentRefineGeminiParams extends ComponentAdapterCommonParams {
  baseUrl?: string;
  images?: readonly Uint8Array[];
  instruction: string;
  currentCode: string;
  previewParams?: ComponentPreviewParams;
  componentMeta?: {
    slug?: string;
    name?: string;
    version?: number;
    summary?: string;
    tags?: readonly string[];
  };
  lastCompileErrors?: string | null;
}

interface ComponentProviderSession {
  send(input: {
    prompt: string;
    images: readonly PreparedAiImage[];
    repair?: { previousText: string; feedback: string; truncated: boolean };
  }): Promise<string>;
  canRetryHttp(): boolean;
}

export function describeComponentValidationError(error: unknown): string {
  const bowerErr = BowerError.isBowerError(error)
    ? error
    : BowerError.fromUnknown(error, "INTERNAL_ERROR");
  const parts = [`${bowerErr.code}: ${bowerErr.message}`];
  const details = bowerErr.details;
  if (details && typeof details === "object") {
    const errors = (details as { errors?: unknown }).errors;
    if (Array.isArray(errors)) {
      for (const entry of errors.slice(0, 6)) {
        if (!entry || typeof entry !== "object") {
          continue;
        }
        const record = entry as {
          text?: unknown;
          location?: { line?: unknown; column?: unknown } | null;
        };
        const location = record.location;
        const text = typeof record.text === "string" ? record.text : "Compile error";
        if (location && typeof location.line === "number") {
          const columnPart =
            typeof location.column === "number" ? `, column ${location.column}` : "";
          parts.push(`- ${text} (line ${location.line}${columnPart})`);
        } else {
          parts.push(`- ${text}`);
        }
      }
    }
    const issues = (details as { issues?: unknown }).issues;
    if (Array.isArray(issues)) {
      for (const issue of issues.slice(0, 8)) {
        parts.push(`- ${JSON.stringify(issue)}`);
      }
    }
    const rule = (details as { rule?: unknown }).rule;
    if (typeof rule === "string") {
      parts.push(`- rule: ${rule}`);
    }
    const specifier = (details as { specifier?: unknown }).specifier;
    if (typeof specifier === "string") {
      parts.push(`- specifier: ${specifier}`);
    }
  }
  return parts.join("\n");
}

function isRepairableComponentError(error: unknown, allowGenericResponseInvalid = false): boolean {
  if (!BowerError.isBowerError(error)) {
    return false;
  }
  if (error.code === "AI_RESPONSE_INVALID") {
    return allowGenericResponseInvalid || error.details?.truncated === true;
  }
  return (
    error.code === "AI_SCHEMA_VALIDATION_FAILED" ||
    error.code === "COMPONENT_SOURCE_INVALID" ||
    error.code === "COMPONENT_IMPORT_NOT_ALLOWED" ||
    error.code === "COMPONENT_COMPILE_FAILED"
  );
}

function buildRepairInstruction(feedback: string, jsonSchema: Record<string, unknown>): string {
  return [
    "Your previous component output failed local validation:",
    feedback,
    "Fix every issue above and return ONLY a single valid JSON object matching:",
    JSON.stringify(jsonSchema),
  ].join("\n");
}

async function prepareComponentImages(
  images: readonly Uint8Array[] | undefined,
  requireAtLeastOne: boolean,
): Promise<PreparedAiImage[]> {
  const list = images ?? [];
  if (list.length > COMPONENT_AI_MAX_IMAGES) {
    throw new BowerError(
      "VALIDATION_ERROR",
      `Too many source images for component generation (${list.length} > ${COMPONENT_AI_MAX_IMAGES})`,
      { count: list.length, maxImages: COMPONENT_AI_MAX_IMAGES },
    );
  }
  if (requireAtLeastOne && list.length === 0) {
    throw new BowerError(
      "VALIDATION_ERROR",
      "At least one source image is required for component replication",
    );
  }
  if (list.length === 0) {
    return [];
  }
  return prepareImagesForAi(list, { maxImages: COMPONENT_AI_MAX_IMAGES });
}

function resolveTasteSummary(params: ComponentAdapterCommonParams): string {
  if (params.tasteContext) {
    return buildComponentTasteSummary({
      ...params.tasteContext,
      recentComponents: params.tasteContext.recentComponents ?? params.recentComponents ?? [],
    });
  }
  return params.tasteSummary?.trim() ?? "";
}

function createOpenAiSession(
  params: {
    apiKey: string;
    baseUrl: string;
    model: string;
    allowLocalLoopback?: boolean;
    boundOrigin?: string;
    jsonSchema: Record<string, unknown>;
    schemaName: string;
    signal?: AbortSignal;
    fetchImpl?: FetchLike;
    maxOutputTokens: number;
  },
  buildMessages: (
    prompt: string,
    images: readonly PreparedAiImage[],
    repair?: { previousText: string; feedback: string; truncated: boolean },
  ) => Array<Record<string, unknown>>,
): ComponentProviderSession {
  const session = createOpenAiCompatibleJsonSession({
    apiKey: params.apiKey,
    baseUrl: params.baseUrl,
    model: params.model,
    allowLocalLoopback: params.allowLocalLoopback,
    boundOrigin: params.boundOrigin,
    schemaName: params.schemaName,
    jsonSchema: params.jsonSchema,
    signal: params.signal,
    fetchImpl: params.fetchImpl,
  });
  return {
    send: ({ prompt, images, repair }) =>
      session.requestJson(buildMessages(prompt, images, repair), {
        maxOutputTokens: params.maxOutputTokens,
      }),
    canRetryHttp: () => session.getAttemptCount() < session.getMaxAttempts(),
  };
}

function createGeminiSession(
  params: {
    apiKey: string;
    model: string;
    baseUrl?: string;
    jsonSchema: Record<string, unknown>;
    signal?: AbortSignal;
    fetchImpl?: FetchLike;
    maxOutputTokens: number;
  },
  buildParts: (
    prompt: string,
    images: readonly PreparedAiImage[],
    repair?: { previousText: string; feedback: string; truncated: boolean },
  ) => Array<Record<string, unknown>>,
): ComponentProviderSession {
  const session = createGeminiJsonSession({
    apiKey: params.apiKey,
    model: params.model,
    baseUrl: params.baseUrl,
    jsonSchema: params.jsonSchema,
    signal: params.signal,
    fetchImpl: params.fetchImpl,
  });
  return {
    send: ({ prompt, images, repair }) =>
      session.requestJson(buildParts(prompt, images, repair), {
        maxOutputTokens: params.maxOutputTokens,
      }),
    canRetryHttp: () => true,
  };
}

async function runComponentGeneration(params: {
  session: ComponentProviderSession;
  prompt: string;
  images: readonly PreparedAiImage[];
  jsonSchema: Record<string, unknown>;
  outputSchema: z.ZodType<
    z.infer<typeof ComponentGenerationOutputSchema> | z.infer<typeof ComponentRefineOutputSchema>
  >;
  mode: "replication" | "refine";
  compileCheck?: ComponentCompileCheck;
}): Promise<AiComponentProposal> {
  let repairsUsed = 0;
  let lastFeedback: string | null = null;
  let previousText = "";
  let truncated = false;

  while (true) {
    let responseText: string;
    try {
      responseText = await params.session.send({
        prompt: params.prompt,
        images: params.images,
        ...(lastFeedback !== null
          ? { repair: { previousText, feedback: lastFeedback, truncated } }
          : {}),
      });
    } catch (error) {
      if (isRepairableComponentError(error) && repairsUsed < 1 && params.session.canRetryHttp()) {
        const bowerErr = error as BowerError;
        repairsUsed += 1;
        previousText = "";
        lastFeedback = `${bowerErr.message}\nReturn a complete but more concise component so the output fits within the token limit.`;
        truncated = true;
        continue;
      }
      throw error;
    }

    previousText = responseText;
    try {
      const parsed = parseAndValidateAiJson(responseText, params.outputSchema);
      const normalized = normalizeComponentPayload(parsed);
      validateComponentSource(normalized.code, { runtimeDeps: normalized.runtimeDeps });
      const warnings: string[] = [];
      if (params.compileCheck) {
        let compileOutcome: { warnings?: readonly string[] } | undefined;
        try {
          compileOutcome = await params.compileCheck({
            source: normalized.code,
            runtimeDeps: normalized.runtimeDeps,
          });
        } catch (compileError) {
          if (BowerError.isBowerError(compileError)) {
            throw compileError;
          }
          throw new BowerError(
            "COMPONENT_COMPILE_FAILED",
            compileError instanceof Error ? compileError.message : "Component compile failed",
          );
        }
        for (const warning of compileOutcome?.warnings ?? []) {
          const trimmed = String(warning).trim().slice(0, 500);
          if (trimmed && warnings.length < 16) {
            warnings.push(trimmed);
          }
        }
      }
      if (params.mode === "refine" && "changeSummary" in normalized) {
        const changeSummary = normalized.changeSummary ?? "";
        const combined = normalized.designNotes
          ? `${changeSummary}\n${normalized.designNotes}`.trim()
          : changeSummary;
        return AiComponentProposalSchema.parse({
          summary: normalized.summary,
          code: normalized.code,
          runtimeDeps: normalized.runtimeDeps,
          ...(normalized.previewParams !== undefined
            ? { previewParams: normalized.previewParams }
            : {}),
          aestheticTags: normalized.aestheticTags,
          ...(combined ? { designNotes: combined.slice(0, 2000) } : {}),
          warnings,
        });
      }
      return AiComponentProposalSchema.parse({
        summary: normalized.summary,
        code: normalized.code,
        runtimeDeps: normalized.runtimeDeps,
        ...(normalized.previewParams !== undefined
          ? { previewParams: normalized.previewParams }
          : {}),
        aestheticTags: normalized.aestheticTags,
        ...(normalized.designNotes ? { designNotes: normalized.designNotes } : {}),
        warnings,
      });
    } catch (error) {
      if (
        !isRepairableComponentError(error, true) ||
        repairsUsed >= 1 ||
        !params.session.canRetryHttp()
      ) {
        throw error;
      }
      repairsUsed += 1;
      lastFeedback = describeComponentValidationError(error);
      truncated = false;
    }
  }
}

function buildOpenAiMessages(
  jsonSchema: Record<string, unknown>,
  prompt: string,
  images: readonly PreparedAiImage[],
  repair?: { previousText: string; feedback: string; truncated: boolean },
): Array<Record<string, unknown>> {
  const promptWithSchema = `${prompt}\nRespond strictly with JSON conforming to:\n${JSON.stringify(jsonSchema)}`;
  const baseMessage: Record<string, unknown> = {
    role: "user",
    content: [
      { type: "text", text: promptWithSchema },
      ...images.map((image) => ({
        type: "image_url",
        image_url: { url: `data:${image.mimeType};base64,${image.base64}` },
      })),
    ],
  };
  if (!repair) {
    return [baseMessage];
  }
  const instruction = repair.truncated
    ? `${repair.feedback}\nReturn ONLY a valid JSON object matching:\n${JSON.stringify(jsonSchema)}`
    : buildRepairInstruction(repair.feedback, jsonSchema);
  return [
    baseMessage,
    { role: "assistant", content: repair.previousText.slice(0, 4000) },
    { role: "user", content: instruction },
  ];
}

function buildGeminiParts(
  jsonSchema: Record<string, unknown>,
  prompt: string,
  images: readonly PreparedAiImage[],
  repair?: { previousText: string; feedback: string; truncated: boolean },
): Array<Record<string, unknown>> {
  const promptWithSchema = `${prompt}\nRespond strictly with JSON conforming to:\n${JSON.stringify(jsonSchema)}`;
  const baseParts: Array<Record<string, unknown>> = [
    { text: promptWithSchema },
    ...images.map((image) => ({
      inlineData: { mimeType: image.mimeType, data: image.base64 },
    })),
  ];
  if (!repair) {
    return baseParts;
  }
  const instruction = repair.truncated
    ? `${repair.feedback}\nReturn ONLY a single valid JSON object matching:\n${JSON.stringify(jsonSchema)}`
    : buildRepairInstruction(repair.feedback, jsonSchema);
  return [
    ...baseParts,
    { text: `Previous invalid output:\n${repair.previousText.slice(0, 4000)}` },
    { text: instruction },
  ];
}

export async function replicateComponentWithOpenAiCompatible(
  params: ComponentReplicationOpenAiParams,
): Promise<AiComponentProposal> {
  if (!params.apiKey.trim()) {
    throw new BowerError("AI_NOT_CONFIGURED", "OpenAI-compatible API key is not configured");
  }
  const model = params.model?.trim() || DEFAULT_OPENAI_COMPATIBLE_MODEL;
  const images = await prepareComponentImages(params.images, true);
  const prompt = buildComponentReplicationPrompt({
    brief: params.brief,
    tasteSummary: resolveTasteSummary(params),
    sourceSummaries: params.sourceSummaries,
    targetContext: params.targetContext,
  });
  const session = createOpenAiSession(
    {
      apiKey: params.apiKey,
      baseUrl: params.baseUrl,
      model,
      allowLocalLoopback: params.allowLocalLoopback,
      boundOrigin: params.boundOrigin,
      jsonSchema: COMPONENT_GENERATION_JSON_SCHEMA,
      schemaName: "bower_component_replication",
      signal: params.signal,
      fetchImpl: params.fetchImpl,
      maxOutputTokens: params.maxOutputTokens ?? COMPONENT_AI_DEFAULT_MAX_OUTPUT_TOKENS,
    },
    (activePrompt, activeImages, repair) =>
      buildOpenAiMessages(COMPONENT_GENERATION_JSON_SCHEMA, activePrompt, activeImages, repair),
  );
  return runComponentGeneration({
    session,
    prompt,
    images,
    jsonSchema: COMPONENT_GENERATION_JSON_SCHEMA,
    outputSchema: ComponentGenerationOutputSchema,
    mode: "replication",
    compileCheck: params.compileCheck,
  });
}

export async function replicateComponentWithGemini(
  params: ComponentReplicationGeminiParams,
): Promise<AiComponentProposal> {
  if (!params.apiKey.trim()) {
    throw new BowerError("AI_NOT_CONFIGURED", "Gemini API key is not configured");
  }
  const model = params.model?.trim() || DEFAULT_GEMINI_MODEL;
  const images = await prepareComponentImages(params.images, true);
  const prompt = buildComponentReplicationPrompt({
    brief: params.brief,
    tasteSummary: resolveTasteSummary(params),
    sourceSummaries: params.sourceSummaries,
    targetContext: params.targetContext,
  });
  const session = createGeminiSession(
    {
      apiKey: params.apiKey,
      model,
      baseUrl: params.baseUrl,
      jsonSchema: COMPONENT_GENERATION_JSON_SCHEMA,
      signal: params.signal,
      fetchImpl: params.fetchImpl,
      maxOutputTokens: params.maxOutputTokens ?? COMPONENT_AI_DEFAULT_MAX_OUTPUT_TOKENS,
    },
    (activePrompt, activeImages, repair) =>
      buildGeminiParts(COMPONENT_GENERATION_JSON_SCHEMA, activePrompt, activeImages, repair),
  );
  return runComponentGeneration({
    session,
    prompt,
    images,
    jsonSchema: COMPONENT_GENERATION_JSON_SCHEMA,
    outputSchema: ComponentGenerationOutputSchema,
    mode: "replication",
    compileCheck: params.compileCheck,
  });
}

export async function refineComponentWithOpenAiCompatible(
  params: ComponentRefineOpenAiParams,
): Promise<AiComponentProposal> {
  if (!params.apiKey.trim()) {
    throw new BowerError("AI_NOT_CONFIGURED", "OpenAI-compatible API key is not configured");
  }
  const model = params.model?.trim() || DEFAULT_OPENAI_COMPATIBLE_MODEL;
  const images = await prepareComponentImages(params.images, false);
  const prompt = buildComponentRefinePrompt({
    instruction: params.instruction,
    currentCode: params.currentCode,
    previewParams: params.previewParams,
    componentMeta: params.componentMeta,
    lastCompileErrors: params.lastCompileErrors,
    tasteSummary: resolveTasteSummary(params),
  });
  const session = createOpenAiSession(
    {
      apiKey: params.apiKey,
      baseUrl: params.baseUrl,
      model,
      allowLocalLoopback: params.allowLocalLoopback,
      boundOrigin: params.boundOrigin,
      jsonSchema: COMPONENT_REFINE_JSON_SCHEMA,
      schemaName: "bower_component_refine",
      signal: params.signal,
      fetchImpl: params.fetchImpl,
      maxOutputTokens: params.maxOutputTokens ?? COMPONENT_AI_DEFAULT_MAX_OUTPUT_TOKENS,
    },
    (activePrompt, activeImages, repair) =>
      buildOpenAiMessages(COMPONENT_REFINE_JSON_SCHEMA, activePrompt, activeImages, repair),
  );
  return runComponentGeneration({
    session,
    prompt,
    images,
    jsonSchema: COMPONENT_REFINE_JSON_SCHEMA,
    outputSchema: ComponentRefineOutputSchema,
    mode: "refine",
    compileCheck: params.compileCheck,
  });
}

export const generateComponentWithOpenAiCompatible = replicateComponentWithOpenAiCompatible;
export const generateComponentWithGemini = replicateComponentWithGemini;

export async function refineComponentWithGemini(
  params: ComponentRefineGeminiParams,
): Promise<AiComponentProposal> {
  if (!params.apiKey.trim()) {
    throw new BowerError("AI_NOT_CONFIGURED", "Gemini API key is not configured");
  }
  const model = params.model?.trim() || DEFAULT_GEMINI_MODEL;
  const images = await prepareComponentImages(params.images, false);
  const prompt = buildComponentRefinePrompt({
    instruction: params.instruction,
    currentCode: params.currentCode,
    previewParams: params.previewParams,
    componentMeta: params.componentMeta,
    lastCompileErrors: params.lastCompileErrors,
    tasteSummary: resolveTasteSummary(params),
  });
  const session = createGeminiSession(
    {
      apiKey: params.apiKey,
      model,
      baseUrl: params.baseUrl,
      jsonSchema: COMPONENT_REFINE_JSON_SCHEMA,
      signal: params.signal,
      fetchImpl: params.fetchImpl,
      maxOutputTokens: params.maxOutputTokens ?? COMPONENT_AI_DEFAULT_MAX_OUTPUT_TOKENS,
    },
    (activePrompt, activeImages, repair) =>
      buildGeminiParts(COMPONENT_REFINE_JSON_SCHEMA, activePrompt, activeImages, repair),
  );
  return runComponentGeneration({
    session,
    prompt,
    images,
    jsonSchema: COMPONENT_REFINE_JSON_SCHEMA,
    outputSchema: ComponentRefineOutputSchema,
    mode: "refine",
    compileCheck: params.compileCheck,
  });
}
