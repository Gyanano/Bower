import type { SupabaseClient } from "@supabase/supabase-js";
import {
  isPublishCategory,
  isPublishRejectCode,
  isPublishReviewFlag,
  normalizeCommunityRpcError,
  normalizePublishSource,
  PUBLISH_EMPTY_CODE_MESSAGE,
  PUBLISH_INVALID_CATEGORY_MESSAGE,
  PUBLISH_INVALID_SUMMARY_MESSAGE,
  PUBLISH_INVALID_TITLE_MESSAGE,
  PUBLISH_REJECT_MESSAGES,
  type PublishCategory,
  PublishRejectCode,
  type PublishReviewFlag,
  type PublishSourceKind,
  parseRpcJson,
  SUBMIT_PUBLISH_UNCONFIGURED_MESSAGE,
  unicodeCodePointLength,
} from "@/lib/community-moderation";
import {
  buildAiPrompt,
  buildReactSnippet,
  type EffectParamValue,
  getEffectById,
  SEED_EFFECTS,
} from "@/lib/effect-registry";
import { type PublishRequestAuthOptions, pinPublishAuthHeader } from "@/lib/publish-auth";
import type { NormalizedSupabaseError, NormalizedSupabaseErrorKind } from "@/lib/quota-state";

export * from "@/lib/community-moderation";

export interface PublishCommunityEffectInput {
  /** Kept for existing callers; the RPC binds the author to auth.uid() and never receives this. */
  userId: string;
  effectId?: string;
  name: string;
  summary: string;
  tags: string[];
  params?: Readonly<Record<string, EffectParamValue>>;
  accentHex?: string | null;
  category?: PublishCategory;
  rightsDeclared?: boolean;
  sourceKind?: PublishSourceKind;
  sourceRef?: string;
  sourceCredit?: string;
  coverSha256?: string | null;
  coverPhash?: string | null;
  /** Explicit workshop snapshot; promptTemplate is optional (defaults to ""), no old-effect generation runs. */
  codeTsx?: string;
  promptTemplate?: string;
}

export type PublishCommunityStatus = "published" | "pending";

export interface PublishCommunityEffectError {
  kind: NormalizedSupabaseErrorKind | "rejected" | "rpc";
  code: string;
  message: string;
}

export type PublishCommunityEffectResult =
  | {
      ok: true;
      id: string;
      slug: string;
      status: PublishCommunityStatus;
      reviewFlags: PublishReviewFlag[];
    }
  | {
      ok: false;
      code: string;
      message: string;
      error: PublishCommunityEffectError;
      id?: string;
      slug?: string;
      status?: string;
    };

function failFromNormalized(error: NormalizedSupabaseError): PublishCommunityEffectResult {
  return {
    ok: false,
    code: error.code,
    message: error.message,
    error: { kind: error.kind, code: error.code, message: error.message },
  };
}

function rejectPublish(code: PublishRejectCode, message: string): PublishCommunityEffectResult {
  return {
    ok: false,
    code,
    message,
    error: { kind: "rejected", code, message },
  };
}

function buildCommunitySlug(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  const safeBase = base.length > 0 ? base : "community-effect";
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return `${safeBase}-${suffix}`.slice(0, 120);
}

export async function submitCommunityEffect(
  client: SupabaseClient | null,
  input: PublishCommunityEffectInput,
  options?: PublishRequestAuthOptions,
): Promise<PublishCommunityEffectResult> {
  if (!client) {
    return {
      ok: false,
      code: "SUPABASE_UNCONFIGURED",
      message: SUBMIT_PUBLISH_UNCONFIGURED_MESSAGE,
      error: {
        kind: "unconfigured",
        code: "SUPABASE_UNCONFIGURED",
        message: SUBMIT_PUBLISH_UNCONFIGURED_MESSAGE,
      },
    };
  }
  const explicitCode = input.codeTsx;
  if (explicitCode !== undefined && explicitCode.trim().length === 0) {
    return rejectPublish(PublishRejectCode.INVALID_INPUT, PUBLISH_EMPTY_CODE_MESSAGE);
  }
  const category = input.category;
  if (!isPublishCategory(category)) {
    return rejectPublish(PublishRejectCode.INVALID_INPUT, PUBLISH_INVALID_CATEGORY_MESSAGE);
  }
  const title = input.name.trim();
  const titleLength = unicodeCodePointLength(title);
  if (titleLength < 1 || titleLength > 120) {
    return rejectPublish(PublishRejectCode.INVALID_INPUT, PUBLISH_INVALID_TITLE_MESSAGE);
  }
  const summary = (input.summary ?? "").trim();
  if (unicodeCodePointLength(summary) > 2000) {
    return rejectPublish(PublishRejectCode.INVALID_INPUT, PUBLISH_INVALID_SUMMARY_MESSAGE);
  }
  if (input.rightsDeclared !== true) {
    return rejectPublish(PublishRejectCode.INVALID_INPUT, PUBLISH_REJECT_MESSAGES.INVALID_INPUT);
  }
  const source = normalizePublishSource(input);
  if (!source.ok) {
    return rejectPublish(source.code, source.message);
  }
  let codeTsx: string;
  let promptTemplate: string;
  if (explicitCode !== undefined) {
    // Explicit workshop snapshot: raw code, prompt optional and defaults to "", never touch old generation.
    codeTsx = explicitCode;
    promptTemplate =
      input.promptTemplate && input.promptTemplate.trim().length > 0 ? input.promptTemplate : "";
  } else {
    const requestedEffectId = input.effectId?.trim() || "";
    const effectId = getEffectById(requestedEffectId)
      ? requestedEffectId
      : (SEED_EFFECTS[0]?.id ?? "studio-light-beam");
    const params = input.params ?? {};
    codeTsx = buildReactSnippet(effectId, params, {
      vaultAccentHex: input.accentHex ?? undefined,
    });
    promptTemplate =
      input.promptTemplate && input.promptTemplate.trim().length > 0
        ? input.promptTemplate
        : buildAiPrompt(effectId, params, {
            vaultAccentHex: input.accentHex ?? undefined,
          });
  }
  const slug = buildCommunitySlug(input.name);
  try {
    const request = pinPublishAuthHeader(
      client.rpc("submit_community_effect", {
        p_slug: slug,
        p_title: title,
        p_category: category,
        p_summary: summary,
        p_code_tsx: codeTsx,
        p_prompt_template: promptTemplate,
        p_rights_declared: true,
        p_source_kind: source.sourceKind,
        p_source_ref: source.sourceRef,
        p_source_credit: source.sourceCredit,
        p_cover_sha256: input.coverSha256 ?? null,
        p_cover_phash: input.coverPhash ?? null,
      }),
      options?.accessToken,
    );
    const { data, error } = await request;
    if (error) {
      return failFromNormalized(normalizeCommunityRpcError(error));
    }
    const payload = parseRpcJson(data);
    if (!payload || typeof payload.ok !== "boolean") {
      const message = "发布服务返回异常，请稍后重试或升级客户端";
      return {
        ok: false,
        code: "INVALID_RPC_RESPONSE",
        message,
        error: { kind: "rpc", code: "INVALID_RPC_RESPONSE", message },
      };
    }
    if (payload.ok) {
      const status = payload.status;
      if (status !== "published" && status !== "pending") {
        return rejectPublish(
          PublishRejectCode.INVALID_RESPONSE,
          PUBLISH_REJECT_MESSAGES.INVALID_RESPONSE,
        );
      }
      const rawFlags = payload.reviewFlags ?? payload.review_flags;
      const reviewFlags = Array.isArray(rawFlags) ? rawFlags.filter(isPublishReviewFlag) : [];
      return {
        ok: true,
        id: typeof payload.id === "string" ? payload.id : "",
        slug: typeof payload.slug === "string" && payload.slug.length > 0 ? payload.slug : slug,
        status,
        reviewFlags,
      };
    }
    const rawCode = typeof payload.code === "string" ? payload.code.trim() : "";
    const code: PublishRejectCode = isPublishRejectCode(rawCode)
      ? rawCode
      : PublishRejectCode.UNKNOWN;
    const rawMessage = typeof payload.message === "string" ? payload.message.trim() : "";
    const message = rawMessage.length > 0 ? rawMessage : PUBLISH_REJECT_MESSAGES[code];
    const rejectId = typeof payload.id === "string" ? payload.id : undefined;
    const rejectSlug = typeof payload.slug === "string" ? payload.slug : undefined;
    const rejectStatus = typeof payload.status === "string" ? payload.status : undefined;
    return {
      ok: false,
      code,
      message,
      error: { kind: "rejected", code, message },
      ...(rejectId !== undefined ? { id: rejectId } : {}),
      ...(rejectSlug !== undefined ? { slug: rejectSlug } : {}),
      ...(rejectStatus !== undefined ? { status: rejectStatus } : {}),
    };
  } catch (error) {
    return failFromNormalized(normalizeCommunityRpcError(error));
  }
}
