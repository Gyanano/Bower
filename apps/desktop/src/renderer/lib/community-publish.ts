import type { SupabaseClient } from "@supabase/supabase-js";
import {
  buildAiPrompt,
  buildReactSnippet,
  type EffectParamValue,
  getEffectById,
  SEED_EFFECTS,
} from "@/lib/effect-registry";
import { type NormalizedSupabaseError, normalizeSupabaseError } from "@/lib/quota-state";

export interface PublishCommunityEffectInput {
  userId: string;
  effectId?: string;
  name: string;
  summary: string;
  tags: string[];
  params?: Readonly<Record<string, EffectParamValue>>;
  accentHex?: string | null;
}

export type PublishCommunityEffectResult =
  | { ok: true; id: string; slug: string; status: string }
  | { ok: false; error: NormalizedSupabaseError };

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
): Promise<PublishCommunityEffectResult> {
  if (!client) {
    return {
      ok: false,
      error: {
        kind: "unconfigured",
        code: "SUPABASE_UNCONFIGURED",
        message: "Supabase 环境变量未配置，无法提交组件审核",
      },
    };
  }
  const requestedEffectId = input.effectId?.trim() || "";
  const effectId = getEffectById(requestedEffectId)
    ? requestedEffectId
    : (SEED_EFFECTS[0]?.id ?? "studio-light-beam");
  const params = input.params ?? {};
  const codeTsx = buildReactSnippet(effectId, params, {
    vaultAccentHex: input.accentHex ?? undefined,
  });
  const promptTemplate = buildAiPrompt(effectId, params, {
    vaultAccentHex: input.accentHex ?? undefined,
  });
  const slug = buildCommunitySlug(input.name);
  try {
    const { data, error } = await client
      .from("community_effects")
      .insert({
        slug,
        author_user_id: input.userId,
        title: input.name.trim().slice(0, 120),
        category: "micro-interaction",
        summary: input.summary.trim().slice(0, 2000),
        code_tsx: codeTsx,
        prompt_template: promptTemplate,
        status: "pending",
      })
      .select("id, slug, status")
      .single();
    if (error) {
      return { ok: false, error: normalizeSupabaseError(error) };
    }
    const row = (data ?? {}) as Record<string, unknown>;
    return {
      ok: true,
      id: typeof row.id === "string" ? row.id : "",
      slug: typeof row.slug === "string" ? row.slug : slug,
      status: typeof row.status === "string" ? row.status : "pending",
    };
  } catch (error) {
    return { ok: false, error: normalizeSupabaseError(error) };
  }
}
