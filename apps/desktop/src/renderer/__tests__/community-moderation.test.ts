import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import {
  appealCommunityEffect,
  COMMUNITY_MODERATION_CONTRACT,
  COMMUNITY_MODERATION_MIGRATION_MESSAGE,
  clampModerationNoticeLimit,
  listMyCommunityEffects,
  listMyModerationNotices,
  MODERATION_NOTICE_KINDS,
  mapCommunityPublishError,
  PUBLISH_CATEGORIES,
  PUBLISH_CATEGORY_LABELS,
  PUBLISH_EMPTY_CODE_MESSAGE,
  PUBLISH_FORM_CONTRACT,
  PUBLISH_INVALID_CATEGORY_MESSAGE,
  PUBLISH_INVALID_SUMMARY_MESSAGE,
  PUBLISH_INVALID_TITLE_MESSAGE,
  PUBLISH_REJECT_CODES,
  PUBLISH_REJECT_MESSAGES,
  PUBLISH_REVIEW_FLAGS,
  PUBLISH_SOURCE_KINDS,
  type PublishCategory,
  PublishRejectCode,
  REPORT_REASON_LABELS,
  REPORT_REASONS,
  ReportReason,
  reportCommunityEffect,
  updateMyCommunityEffect,
  validatePublishFormContract,
} from "@/lib/community-moderation";
import { submitCommunityEffect } from "@/lib/community-publish";
import { SUPABASE_OFFLINE_MESSAGE, SUPABASE_UNCONFIGURED_MESSAGE } from "@/lib/quota-state";

type RpcResponse = { data: unknown; error: unknown };

function makeRpcClient(
  impl: (name: string, args: Record<string, unknown>) => Promise<RpcResponse>,
) {
  const rpc = vi.fn(impl);
  const from = vi.fn();
  return { rpc, from, client: { rpc, from } as unknown as SupabaseClient };
}

function makeNoticesClient(result: RpcResponse) {
  const limit = vi.fn(async (_count: number) => result);
  const order = vi.fn((_column: string, _options: { ascending: boolean }) => ({ limit }));
  const select = vi.fn((_columns: string) => ({ order }));
  const from = vi.fn((_table: string) => ({ select }));
  const client = { from } as unknown as SupabaseClient;
  return { client, from, select, order, limit };
}

describe("community moderation P0 contract", () => {
  it("exports SQL-aligned enums, messages, form contract and RPC metadata", () => {
    expect(PUBLISH_CATEGORIES).toEqual([
      "button",
      "text",
      "number",
      "card",
      "nav",
      "feedback",
      "surface",
    ]);
    expect(PUBLISH_CATEGORY_LABELS).toEqual({
      button: "按钮",
      text: "文字",
      number: "数字与进度",
      card: "卡片",
      nav: "导航",
      feedback: "反馈与控件",
      surface: "背景与画面",
    });
    expect(PUBLISH_SOURCE_KINDS).toEqual(["original", "remix", "oss"]);
    expect(PUBLISH_REVIEW_FLAGS).toEqual(["NEW_ACCOUNT", "DISCLOSED_SOURCE", "KEYWORD_FLAG"]);
    expect(REPORT_REASONS).toEqual(["plagiarism", "repost", "copyright", "low_quality"]);
    expect(MODERATION_NOTICE_KINDS).toEqual([
      "approved",
      "rejected",
      "hidden",
      "restored",
      "appealed",
      "strike",
      "info",
    ]);
    expect(PUBLISH_REJECT_CODES).toHaveLength(25);
    expect(PUBLISH_REJECT_CODES).toEqual(
      expect.arrayContaining([
        PublishRejectCode.AUTH_REQUIRED,
        PublishRejectCode.INVALID_INPUT,
        PublishRejectCode.INVALID_RESPONSE,
        PublishRejectCode.INVALID_SOURCE,
        PublishRejectCode.DECLARATION_REQUIRED,
        PublishRejectCode.REMIX_SOURCE_REQUIRED,
        PublishRejectCode.ACCOUNT_SUSPENDED,
        PublishRejectCode.DAILY_LIMIT,
        PublishRejectCode.G0_OFFICIAL_SOURCE,
        PublishRejectCode.G0_OFFICIAL_TEMPLATE,
        PublishRejectCode.G0_OFFICIAL_COVER,
        PublishRejectCode.G0_OFFICIAL_SAMPLE,
        PublishRejectCode.G0_BLACKLIST,
        PublishRejectCode.G0_DUPLICATE_SITE,
        PublishRejectCode.G0_SAME_AUTHOR_DUPLICATE,
        PublishRejectCode.SLUG_CONFLICT,
        PublishRejectCode.EFFECT_NOT_REPORTABLE,
        PublishRejectCode.CANNOT_REPORT_OWN,
        PublishRejectCode.INVALID_REASON,
        PublishRejectCode.NOT_FOUND,
        PublishRejectCode.NOT_APPEALABLE,
        PublishRejectCode.ALREADY_APPEALING,
        PublishRejectCode.NOT_EDITABLE,
        PublishRejectCode.STATE_CHANGED,
        PublishRejectCode.UNKNOWN,
      ]),
    );
    expect(Object.keys(PUBLISH_REJECT_MESSAGES).sort()).toEqual([...PUBLISH_REJECT_CODES].sort());
    expect(PUBLISH_REJECT_MESSAGES.STATE_CHANGED).toBe("记录状态已变化，请刷新后重试。");
    expect(PUBLISH_REJECT_MESSAGES.NOT_EDITABLE).toBe(
      "只有草稿或待审核组件可以修改元信息，已公开/已下架稿件需走审核或申诉。",
    );
    expect(PUBLISH_EMPTY_CODE_MESSAGE).toBe("请填写组件源码。");
    expect(PUBLISH_INVALID_CATEGORY_MESSAGE).toBe(
      "请选择有效分类（按钮、文字、数字与进度、卡片、导航、反馈与控件、背景与画面）。",
    );
    expect(PUBLISH_INVALID_TITLE_MESSAGE).toBe("标题需为 1–120 个字符（按 Unicode 码点计）。");
    expect(PUBLISH_INVALID_SUMMARY_MESSAGE).toBe(
      "简介不能超过 2000 个字符（按 Unicode 码点计，可为空）。",
    );
    expect(PUBLISH_REJECT_MESSAGES.INVALID_RESPONSE).toBe(
      "发布返回状态异常，请检查投稿记录后再试。",
    );
    expect(PUBLISH_REJECT_MESSAGES.DECLARATION_REQUIRED).toBe(
      "发布前请确认原创或授权声明（不含付费库源码、保留第三方 OSS 署名）。",
    );
    expect(PUBLISH_REJECT_MESSAGES.REMIX_SOURCE_REQUIRED).toBe("改编作品请填写来源组件或出处。");
    expect(PUBLISH_REJECT_MESSAGES.DAILY_LIMIT).toContain("每日 0 点（北京时间）重置");
    expect(PUBLISH_REJECT_MESSAGES.ACCOUNT_SUSPENDED).toContain("限制");
    expect(PUBLISH_REJECT_MESSAGES.G0_OFFICIAL_SOURCE).toContain("官方");
    expect(PUBLISH_REJECT_MESSAGES.G0_OFFICIAL_TEMPLATE).toContain("模板");
    expect(PUBLISH_REJECT_MESSAGES.G0_OFFICIAL_COVER).toContain("封面");
    expect(PUBLISH_REJECT_MESSAGES.G0_OFFICIAL_SAMPLE).toContain("示例");
    expect(PUBLISH_REJECT_MESSAGES.G0_BLACKLIST).toContain("黑名单");
    expect(PUBLISH_REJECT_MESSAGES.G0_DUPLICATE_SITE).toContain("站内");
    expect(PUBLISH_REJECT_MESSAGES.G0_SAME_AUTHOR_DUPLICATE).toBe(
      "你已提交过相同实现的组件，请到「我发布的」查看状态。",
    );
    expect(REPORT_REASON_LABELS[ReportReason.plagiarism]).toBe("抄袭他人作品");

    expect(COMMUNITY_MODERATION_CONTRACT.rpcNames).toEqual([
      "submit_community_effect",
      "update_my_community_effect",
      "report_community_effect",
      "appeal_community_effect",
      "moderate_community_effect",
      "set_author_restriction",
    ]);
    expect(COMMUNITY_MODERATION_CONTRACT.submitRpc).toBe("submit_community_effect");
    expect(COMMUNITY_MODERATION_CONTRACT.updateRpc).toBe("update_my_community_effect");
    expect(COMMUNITY_MODERATION_CONTRACT.reportRpc).toBe("report_community_effect");
    expect(COMMUNITY_MODERATION_CONTRACT.appealRpc).toBe("appeal_community_effect");
    expect(COMMUNITY_MODERATION_CONTRACT.noticesTable).toBe("moderation_notices");
    expect(COMMUNITY_MODERATION_CONTRACT.communityEffectsTable).toBe("community_effects");
    expect(Object.keys(COMMUNITY_MODERATION_CONTRACT.inputFields)).toEqual([
      "codeTsx",
      "promptTemplate",
      "category",
      "rightsDeclared",
      "sourceKind",
      "sourceRef",
      "sourceCredit",
      "coverSha256",
      "coverPhash",
    ]);
    expect(COMMUNITY_MODERATION_CONTRACT.recommendedUsage.workshopExplicit).toContain(
      "promptTemplate?",
    );
    expect(COMMUNITY_MODERATION_CONTRACT.recommendedUsage.workshopExplicit).toContain("''");
    expect(COMMUNITY_MODERATION_CONTRACT.recommendedUsage.legacyEffect).toContain("effectId");
    expect(COMMUNITY_MODERATION_CONTRACT.rpc.submitCommunityEffect.explicitCodeRule).toContain(
      "promptTemplate is optional",
    );
    expect(COMMUNITY_MODERATION_CONTRACT.rpc.submitCommunityEffect.dedupeNote).toContain(
      "code_norm_sha256",
    );
    expect(COMMUNITY_MODERATION_CONTRACT.rpc.submitCommunityEffect.name).toBe(
      "submit_community_effect",
    );
    expect(
      Object.keys(COMMUNITY_MODERATION_CONTRACT.rpc.submitCommunityEffect.params).sort(),
    ).toEqual(
      [
        "p_slug",
        "p_title",
        "p_category",
        "p_summary",
        "p_code_tsx",
        "p_prompt_template",
        "p_rights_declared",
        "p_source_kind",
        "p_source_ref",
        "p_source_credit",
        "p_cover_sha256",
        "p_cover_phash",
      ].sort(),
    );
    expect(COMMUNITY_MODERATION_CONTRACT.rpc.updateMyCommunityEffect.name).toBe(
      "update_my_community_effect",
    );
    expect(COMMUNITY_MODERATION_CONTRACT.rpc.updateMyCommunityEffect.editableStatuses).toEqual([
      "draft",
      "pending",
    ]);
    expect(Object.keys(COMMUNITY_MODERATION_CONTRACT.rpc.updateMyCommunityEffect.params)).toEqual([
      "p_effect_id",
      "p_title",
      "p_category",
      "p_summary",
    ]);
    expect(COMMUNITY_MODERATION_CONTRACT.rpc.updateMyCommunityEffect.immutableFields).toEqual(
      expect.arrayContaining([
        "source_kind",
        "source_ref",
        "source_credit",
        "rights_declared",
        "code_tsx",
        "prompt_template",
        "slug",
        "author_user_id",
        "status",
        "flags",
        "stats",
      ]),
    );
    expect(COMMUNITY_MODERATION_CONTRACT.rpc.reportCommunityEffect.name).toBe(
      "report_community_effect",
    );
    expect(Object.keys(COMMUNITY_MODERATION_CONTRACT.rpc.reportCommunityEffect.params)).toEqual([
      "p_effect_id",
      "p_reason",
      "p_detail",
    ]);
    expect(COMMUNITY_MODERATION_CONTRACT.rpc.appealCommunityEffect.name).toBe(
      "appeal_community_effect",
    );
    expect(Object.keys(COMMUNITY_MODERATION_CONTRACT.rpc.appealCommunityEffect.params)).toEqual([
      "p_effect_id",
      "p_reason",
    ]);
    expect(COMMUNITY_MODERATION_CONTRACT.rpc.moderateCommunityEffect.name).toBe(
      "moderate_community_effect",
    );
    expect(COMMUNITY_MODERATION_CONTRACT.rpc.setAuthorRestriction.name).toBe(
      "set_author_restriction",
    );
    expect(COMMUNITY_MODERATION_CONTRACT.tables.moderationNotices.select).toBe(
      "id,effect_id,case_id,kind,message,created_at,read_at",
    );
    expect(COMMUNITY_MODERATION_CONTRACT.tables.moderationNotices.order).toBe("created_at desc");
    expect(COMMUNITY_MODERATION_CONTRACT.tables.moderationNotices.fields.effect_id).toBe(
      "string | null",
    );
    expect(COMMUNITY_MODERATION_CONTRACT.tables.moderationNotices.fields.case_id).toBe(
      "string | null",
    );
    expect(COMMUNITY_MODERATION_CONTRACT.tables.myCommunityEffects.select).toBe(
      "id, slug, title, category, summary, status, updated_at",
    );
    expect(COMMUNITY_MODERATION_CONTRACT.messages.reject).toBe(PUBLISH_REJECT_MESSAGES);
    expect(COMMUNITY_MODERATION_CONTRACT.messages.pending).toBe(
      "已提交人工审核，审核通过后公开，结果见通知",
    );
    expect(COMMUNITY_MODERATION_CONTRACT.messages.categoryInvalid).toBe(
      PUBLISH_INVALID_CATEGORY_MESSAGE,
    );
    expect(COMMUNITY_MODERATION_CONTRACT.messages.emptyCode).toBe(PUBLISH_EMPTY_CODE_MESSAGE);
    expect(COMMUNITY_MODERATION_CONTRACT.messages.titleInvalid).toBe(PUBLISH_INVALID_TITLE_MESSAGE);
    expect(COMMUNITY_MODERATION_CONTRACT.messages.summaryInvalid).toBe(
      PUBLISH_INVALID_SUMMARY_MESSAGE,
    );
    expect(COMMUNITY_MODERATION_CONTRACT.messages.invalidResponse).toBe(
      PUBLISH_REJECT_MESSAGES.INVALID_RESPONSE,
    );
    expect(COMMUNITY_MODERATION_CONTRACT.validation.title).toContain("without truncation");
    expect(COMMUNITY_MODERATION_CONTRACT.validation.summary).toContain("empty allowed");
    expect(COMMUNITY_MODERATION_CONTRACT.validation.responseStatus).toContain("INVALID_RESPONSE");
    expect(COMMUNITY_MODERATION_CONTRACT.rpc.submitCommunityEffect.statusRule).toContain(
      "INVALID_RESPONSE",
    );
    expect(COMMUNITY_MODERATION_CONTRACT.enums.publishCategories).toEqual(PUBLISH_CATEGORIES);
    expect(PUBLISH_FORM_CONTRACT.title).toMatchObject({
      required: true,
      minLength: 1,
      maxLength: 120,
    });
    expect(PUBLISH_FORM_CONTRACT.summary).toMatchObject({
      required: false,
      minLength: 0,
      maxLength: 2000,
      default: "",
    });
    expect(PUBLISH_FORM_CONTRACT.category.required).toBe(true);
    expect(PUBLISH_FORM_CONTRACT.category.enum).toEqual(PUBLISH_CATEGORIES);
    expect(PUBLISH_FORM_CONTRACT.rightsDeclared.mustBe).toBe(true);
    expect(PUBLISH_FORM_CONTRACT.sourceKind.enum).toEqual(["original", "remix", "oss"]);
    expect(PUBLISH_FORM_CONTRACT.sourceRef.requiredWhen).toBe("sourceKind === 'remix'");
    expect(PUBLISH_FORM_CONTRACT.sourceCredit.required).toBe(false);
  });

  it("validates the PublishFormContract before submit", () => {
    expect(
      validatePublishFormContract({
        title: "Prism Card",
        summary: "Glass prism hover card",
        category: "card",
        rightsDeclared: true,
        sourceKind: "original",
      }),
    ).toEqual({ ok: true });

    for (const category of PUBLISH_CATEGORIES) {
      expect(
        validatePublishFormContract({
          title: "Prism Card",
          summary: "Glass prism hover card",
          category,
          rightsDeclared: true,
          sourceKind: "original",
        }),
      ).toEqual({ ok: true });
    }

    expect(
      validatePublishFormContract({
        title: "Prism Card",
        summary: "Glass prism hover card",
        category: "card",
        rightsDeclared: false,
        sourceKind: "original",
      }),
    ).toMatchObject({
      ok: false,
      field: "rightsDeclared",
      code: "DECLARATION_REQUIRED",
      message: PUBLISH_REJECT_MESSAGES.DECLARATION_REQUIRED,
    });

    expect(
      validatePublishFormContract({
        title: "Remix Card",
        summary: "Adapted card",
        category: "card",
        rightsDeclared: true,
        sourceKind: "remix",
      }),
    ).toMatchObject({
      ok: false,
      field: "sourceRef",
      code: "REMIX_SOURCE_REQUIRED",
      message: PUBLISH_REJECT_MESSAGES.REMIX_SOURCE_REQUIRED,
    });

    expect(
      validatePublishFormContract({
        title: "Remix Card",
        summary: "Adapted card",
        category: "card",
        rightsDeclared: true,
        sourceKind: "remix",
        sourceRef: "component:glass-card-01",
        sourceCredit: "Glass UI OSS (MIT)",
      }),
    ).toEqual({ ok: true });

    expect(
      validatePublishFormContract({
        title: "   ",
        summary: "Summary",
        category: "card",
        rightsDeclared: true,
        sourceKind: "original",
      }),
    ).toMatchObject({
      ok: false,
      field: "title",
      code: "INVALID_INPUT",
      message: PUBLISH_INVALID_TITLE_MESSAGE,
    });

    expect(
      validatePublishFormContract({
        title: "😀".repeat(120),
        summary: "Summary",
        category: "card",
        rightsDeclared: true,
        sourceKind: "original",
      }),
    ).toEqual({ ok: true });
    expect(
      validatePublishFormContract({
        title: "😀".repeat(121),
        summary: "Summary",
        category: "card",
        rightsDeclared: true,
        sourceKind: "original",
      }),
    ).toMatchObject({
      ok: false,
      field: "title",
      code: "INVALID_INPUT",
      message: PUBLISH_INVALID_TITLE_MESSAGE,
    });

    // Backend allows empty summary (summary text NOT NULL DEFAULT ''), only <=2000 code points.
    expect(
      validatePublishFormContract({
        title: "Title",
        summary: "",
        category: "card",
        rightsDeclared: true,
        sourceKind: "original",
      }),
    ).toEqual({ ok: true });
    expect(
      validatePublishFormContract({
        title: "Title",
        category: "card",
        rightsDeclared: true,
        sourceKind: "original",
      }),
    ).toEqual({ ok: true });
    expect(
      validatePublishFormContract({
        title: "Title",
        summary: "   ",
        category: "card",
        rightsDeclared: true,
        sourceKind: "original",
      }),
    ).toEqual({ ok: true });
    expect(
      validatePublishFormContract({
        title: "Title",
        summary: "简😀".repeat(1000),
        category: "card",
        rightsDeclared: true,
        sourceKind: "original",
      }),
    ).toEqual({ ok: true });
    expect(
      validatePublishFormContract({
        title: "Title",
        summary: `${"简😀".repeat(1000)}a`,
        category: "card",
        rightsDeclared: true,
        sourceKind: "original",
      }),
    ).toMatchObject({
      ok: false,
      field: "summary",
      code: "INVALID_INPUT",
      message: PUBLISH_INVALID_SUMMARY_MESSAGE,
    });

    for (const invalidCategory of ["", "  ", "micro-interaction", "data-display"]) {
      expect(
        validatePublishFormContract({
          title: "Title",
          summary: "Summary",
          category: invalidCategory,
          rightsDeclared: true,
          sourceKind: "original",
        }),
      ).toMatchObject({
        ok: false,
        field: "category",
        code: "INVALID_INPUT",
        message: PUBLISH_INVALID_CATEGORY_MESSAGE,
      });
    }

    expect(
      validatePublishFormContract({
        title: "Title",
        summary: "Summary",
        category: "card",
        rightsDeclared: true,
        sourceKind: "future-source-kind" as never,
      }),
    ).toMatchObject({ ok: false, field: "sourceKind", code: "INVALID_SOURCE" });
  });

  it("maps community publish error codes to Chinese guidance with fallback support", () => {
    expect(mapCommunityPublishError("DECLARATION_REQUIRED")).toBe(
      PUBLISH_REJECT_MESSAGES.DECLARATION_REQUIRED,
    );
    expect(mapCommunityPublishError(PublishRejectCode.STATE_CHANGED)).toBe(
      "记录状态已变化，请刷新后重试。",
    );
    expect(mapCommunityPublishError("INVALID_RESPONSE")).toBe(
      "发布返回状态异常，请检查投稿记录后再试。",
    );
    expect(mapCommunityPublishError("UNKNOWN_CODE")).toBe(PUBLISH_REJECT_MESSAGES.UNKNOWN);
    expect(mapCommunityPublishError("UNKNOWN_CODE", "后端返回的原始提示")).toBe(
      "后端返回的原始提示",
    );
    expect(mapCommunityPublishError({ code: "NOT_EDITABLE" })).toBe(
      PUBLISH_REJECT_MESSAGES.NOT_EDITABLE,
    );
    expect(mapCommunityPublishError({ code: "FUTURE", message: "原始错误" })).toBe("原始错误");
    expect(mapCommunityPublishError(null, "  fallback  ")).toBe("fallback");
  });
});

describe("community moderation RPC wrappers", () => {
  it("reports via report_community_effect and parses object and JSON-string responses", async () => {
    const m = makeRpcClient(async () => ({
      data: { ok: true, case_id: "case-1", duplicate: false },
      error: null,
    }));
    const result = await reportCommunityEffect(m.client, {
      effectId: "effect-1",
      reason: "plagiarism",
    });
    expect(m.from).not.toHaveBeenCalled();
    expect(m.rpc).toHaveBeenCalledWith("report_community_effect", {
      p_effect_id: "effect-1",
      p_reason: "plagiarism",
      p_detail: "",
    });
    expect(result).toEqual({ ok: true, caseId: "case-1", duplicate: false });

    m.rpc.mockImplementationOnce(async () => ({
      data: JSON.stringify({ ok: true, case_id: "case-2", duplicate: true }),
      error: null,
    }));
    const second = await reportCommunityEffect(m.client, {
      effectId: "effect-2",
      reason: "copyright",
      detail: "stolen asset in repository",
    });
    expect(m.rpc).toHaveBeenLastCalledWith("report_community_effect", {
      p_effect_id: "effect-2",
      p_reason: "copyright",
      p_detail: "stolen asset in repository",
    });
    expect(second).toEqual({ ok: true, caseId: "case-2", duplicate: true });
  });

  it("maps report rejections, fallback messages, rpc errors, malformed payloads and unconfigured clients", async () => {
    const reject = makeRpcClient(async () => ({
      data: { ok: false, code: "CANNOT_REPORT_OWN" },
      error: null,
    }));
    const rejected = await reportCommunityEffect(reject.client, {
      effectId: "effect-1",
      reason: "repost",
    });
    expect(rejected).toEqual({
      ok: false,
      code: "CANNOT_REPORT_OWN",
      message: PUBLISH_REJECT_MESSAGES.CANNOT_REPORT_OWN,
      error: {
        kind: "rejected",
        code: "CANNOT_REPORT_OWN",
        message: PUBLISH_REJECT_MESSAGES.CANNOT_REPORT_OWN,
      },
    });

    const explicit = makeRpcClient(async () => ({
      data: JSON.stringify({
        ok: false,
        code: "EFFECT_NOT_REPORTABLE",
        message: "该作品已下架，无法举报",
      }),
      error: null,
    }));
    const explicitResult = await reportCommunityEffect(explicit.client, {
      effectId: "effect-1",
      reason: "plagiarism",
    });
    expect(explicitResult).toMatchObject({
      ok: false,
      code: "EFFECT_NOT_REPORTABLE",
      message: "该作品已下架，无法举报",
      error: { kind: "rejected", code: "EFFECT_NOT_REPORTABLE" },
    });

    const missing = makeRpcClient(async () => ({
      data: null,
      error: {
        code: "PGRST202",
        message: "Could not find the function public.report_community_effect",
      },
    }));
    const missingResult = await reportCommunityEffect(missing.client, {
      effectId: "effect-1",
      reason: "plagiarism",
    });
    expect(missingResult).toMatchObject({
      ok: false,
      code: "PGRST202",
      message: COMMUNITY_MODERATION_MIGRATION_MESSAGE,
      error: {
        kind: "migration-missing",
        code: "PGRST202",
        message: COMMUNITY_MODERATION_MIGRATION_MESSAGE,
      },
    });

    const offlineRpc = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const offline = await reportCommunityEffect({ rpc: offlineRpc } as unknown as SupabaseClient, {
      effectId: "effect-1",
      reason: "low_quality",
    });
    expect(offline).toMatchObject({
      ok: false,
      code: "SUPABASE_OFFLINE",
      message: SUPABASE_OFFLINE_MESSAGE,
      error: { kind: "offline", message: SUPABASE_OFFLINE_MESSAGE },
    });

    const malformed = makeRpcClient(async () => ({ data: "not-json", error: null }));
    const bad = await reportCommunityEffect(malformed.client, {
      effectId: "effect-1",
      reason: "plagiarism",
    });
    expect(bad).toMatchObject({
      ok: false,
      code: "INVALID_RPC_RESPONSE",
      error: { kind: "rpc", code: "INVALID_RPC_RESPONSE" },
    });

    const unconfigured = await reportCommunityEffect(null, {
      effectId: "effect-1",
      reason: "plagiarism",
    });
    expect(unconfigured).toMatchObject({
      ok: false,
      code: "SUPABASE_UNCONFIGURED",
      error: { kind: "unconfigured", code: "SUPABASE_UNCONFIGURED" },
    });
    expect(unconfigured.message).toContain("无法提交举报");
  });

  it("appeals via appeal_community_effect and maps success, rejection and transport errors", async () => {
    const m = makeRpcClient(async () => ({
      data: { ok: true, case_id: "appeal-1", status: "appealing" },
      error: null,
    }));
    const result = await appealCommunityEffect(m.client, {
      effectId: "effect-1",
      reason: "moderation mistaken identity",
    });
    expect(m.rpc).toHaveBeenCalledWith("appeal_community_effect", {
      p_effect_id: "effect-1",
      p_reason: "moderation mistaken identity",
    });
    expect(result).toEqual({ ok: true, caseId: "appeal-1", status: "appealing" });

    m.rpc.mockImplementationOnce(async () => ({
      data: JSON.stringify({ ok: false, code: "ALREADY_APPEALING" }),
      error: null,
    }));
    const rejected = await appealCommunityEffect(m.client, {
      effectId: "effect-1",
      reason: "appeal again",
    });
    expect(rejected).toEqual({
      ok: false,
      code: "ALREADY_APPEALING",
      message: PUBLISH_REJECT_MESSAGES.ALREADY_APPEALING,
      error: {
        kind: "rejected",
        code: "ALREADY_APPEALING",
        message: PUBLISH_REJECT_MESSAGES.ALREADY_APPEALING,
      },
    });

    m.rpc.mockImplementationOnce(async () => ({
      data: { ok: false, code: "NOT_APPEALABLE", message: "该记录不可申诉" },
      error: null,
    }));
    const notAppealable = await appealCommunityEffect(m.client, {
      effectId: "effect-1",
      reason: "appeal",
    });
    expect(notAppealable).toMatchObject({
      ok: false,
      code: "NOT_APPEALABLE",
      message: "该记录不可申诉",
      error: { kind: "rejected", code: "NOT_APPEALABLE" },
    });

    const unconfigured = await appealCommunityEffect(null, {
      effectId: "effect-1",
      reason: "appeal",
    });
    expect(unconfigured).toMatchObject({
      ok: false,
      code: "SUPABASE_UNCONFIGURED",
      error: { kind: "unconfigured", code: "SUPABASE_UNCONFIGURED" },
    });
    expect(unconfigured.message).toContain("无法提交申诉");

    const throwingRpc = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const offline = await appealCommunityEffect({ rpc: throwingRpc } as unknown as SupabaseClient, {
      effectId: "effect-1",
      reason: "appeal",
    });
    expect(offline).toMatchObject({
      ok: false,
      code: "SUPABASE_OFFLINE",
      message: SUPABASE_OFFLINE_MESSAGE,
      error: { kind: "offline", message: SUPABASE_OFFLINE_MESSAGE },
    });
  });

  it("lists own moderation notices with explicit columns, desc order and clamped limit", async () => {
    const rows = [
      {
        id: "notice-1",
        effect_id: "effect-1",
        case_id: "case-1",
        kind: "approved",
        message: "作品已通过审核并公开",
        created_at: "2026-12-19T10:00:00.000Z",
        read_at: null,
      },
      {
        id: "notice-2",
        effect_id: "effect-2",
        case_id: null,
        kind: "future_kind",
        message: "未知通知类型降级为 info",
        created_at: "2026-12-18T10:00:00.000Z",
        read_at: "2026-12-18T11:00:00.000Z",
      },
      {
        id: "notice-3",
        effect_id: null,
        case_id: null,
        kind: "strike",
        message: "账号级通知不绑定具体组件",
        created_at: "2026-12-17T10:00:00.000Z",
        read_at: null,
      },
    ];
    const m = makeNoticesClient({ data: rows, error: null });
    const result = await listMyModerationNotices(m.client);
    expect(m.from).toHaveBeenCalledWith("moderation_notices");
    expect(m.select).toHaveBeenCalledWith("id,effect_id,case_id,kind,message,created_at,read_at");
    expect(m.order).toHaveBeenCalledWith("created_at", { ascending: false });
    expect(m.limit).toHaveBeenCalledWith(50);
    expect(result).toEqual({
      ok: true,
      notices: [
        {
          id: "notice-1",
          effectId: "effect-1",
          caseId: "case-1",
          kind: "approved",
          message: "作品已通过审核并公开",
          createdAt: "2026-12-19T10:00:00.000Z",
          readAt: null,
        },
        {
          id: "notice-2",
          effectId: "effect-2",
          caseId: null,
          kind: "info",
          message: "未知通知类型降级为 info",
          createdAt: "2026-12-18T10:00:00.000Z",
          readAt: "2026-12-18T11:00:00.000Z",
        },
        {
          id: "notice-3",
          effectId: null,
          caseId: null,
          kind: "strike",
          message: "账号级通知不绑定具体组件",
          createdAt: "2026-12-17T10:00:00.000Z",
          readAt: null,
        },
      ],
    });

    const limitCases: Array<[number | undefined, number]> = [
      [0, 1],
      [-5, 1],
      [1, 1],
      [50, 50],
      [100, 100],
      [200, 100],
      [Number.NaN, 50],
      [undefined, 50],
    ];
    for (const [input, expected] of limitCases) {
      const call = makeNoticesClient({ data: [], error: null });
      await listMyModerationNotices(call.client, input);
      expect(call.limit).toHaveBeenCalledWith(expected);
    }
    expect(clampModerationNoticeLimit(0)).toBe(1);
    expect(clampModerationNoticeLimit(-1)).toBe(1);
    expect(clampModerationNoticeLimit(101)).toBe(100);
    expect(clampModerationNoticeLimit(Number.POSITIVE_INFINITY)).toBe(50);
  });

  it("returns normalized errors for moderation notice reads and unconfigured clients", async () => {
    const missing = makeNoticesClient({
      data: null,
      error: { code: "42P01", message: 'relation "public.moderation_notices" does not exist' },
    });
    expect(await listMyModerationNotices(missing.client)).toEqual({
      ok: false,
      error: {
        kind: "migration-missing",
        code: "42P01",
        message: COMMUNITY_MODERATION_MIGRATION_MESSAGE,
      },
    });

    const throwingFrom = vi.fn(() => {
      throw new TypeError("Failed to fetch");
    });
    const offline = await listMyModerationNotices({
      from: throwingFrom,
    } as unknown as SupabaseClient);
    expect(offline).toEqual({
      ok: false,
      error: {
        kind: "offline",
        code: "SUPABASE_OFFLINE",
        message: SUPABASE_OFFLINE_MESSAGE,
      },
    });

    const unconfigured = await listMyModerationNotices(null);
    expect(unconfigured.ok).toBe(false);
    if (!unconfigured.ok) {
      expect(unconfigured.error.kind).toBe("unconfigured");
      expect(unconfigured.error.code).toBe("SUPABASE_UNCONFIGURED");
      expect(unconfigured.error.message).toContain("无法读取审核通知");
    }
    expect(SUPABASE_UNCONFIGURED_MESSAGE).not.toContain("VITE_SUPABASE_URL");
  });

  it("keeps submitCommunityEffect free of direct community_effects table access", async () => {
    const m = makeRpcClient(async () => ({
      data: { ok: true, id: "effect-1", slug: "card-abc", status: "pending", reviewFlags: [] },
      error: null,
    }));
    const result = await submitCommunityEffect(m.client, {
      userId: "user-1",
      name: "RPC Only Card",
      summary: "Must use RPC",
      tags: [],
      category: "card",
      rightsDeclared: true,
    });
    expect(m.from).not.toHaveBeenCalled();
    expect(m.rpc).toHaveBeenCalledTimes(1);
    expect(m.rpc.mock.calls[0]?.[0]).toBe("submit_community_effect");
    expect(result).toMatchObject({
      ok: true,
      id: "effect-1",
      slug: "card-abc",
      status: "pending",
      reviewFlags: [],
    });
  });
});

function makeMyEffectsClient(result: RpcResponse) {
  const order = vi.fn(async (_column: string, _options: { ascending: boolean }) => result);
  const eq = vi.fn((_column: string, _value: string) => ({ order }));
  const select = vi.fn((_columns: string) => ({ eq }));
  const from = vi.fn((_table: string) => ({ select }));
  const client = { from } as unknown as SupabaseClient;
  return { client, from, select, eq, order };
}

describe("updateMyCommunityEffect", () => {
  it("calls update_my_community_effect with trimmed metadata and maps success responses", async () => {
    const rpc = vi.fn(
      async (_name: string, _args: Record<string, unknown>): Promise<RpcResponse> => ({
        data: {
          ok: true,
          id: "effect-1",
          status: "pending",
          title: "Updated Title",
          category: "button",
          summary: "Updated summary",
          updatedAt: "2026-12-19T12:00:00.000Z",
        },
        error: null,
      }),
    );
    const client = { rpc } as unknown as SupabaseClient;
    const result = await updateMyCommunityEffect(client, {
      effectId: " effect-1 ",
      title: "  Updated Title  ",
      category: "button",
      summary: "  Updated summary  ",
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("update_my_community_effect", {
      p_effect_id: "effect-1",
      p_title: "Updated Title",
      p_category: "button",
      p_summary: "Updated summary",
    });
    expect(result).toEqual({
      ok: true,
      id: "effect-1",
      status: "pending",
      title: "Updated Title",
      category: "button",
      summary: "Updated summary",
      updatedAt: "2026-12-19T12:00:00.000Z",
    });

    rpc.mockImplementationOnce(async () => ({
      data: JSON.stringify({
        ok: true,
        id: "effect-2",
        status: "draft",
        title: "Draft Title",
        category: "text",
        summary: "",
        updated_at: "2026-12-19T13:00:00.000Z",
      }),
      error: null,
    }));
    const emptySummary = await updateMyCommunityEffect(client, {
      effectId: "effect-2",
      title: "Draft Title",
      category: "text",
      summary: "   ",
    });
    expect(rpc).toHaveBeenLastCalledWith("update_my_community_effect", {
      p_effect_id: "effect-2",
      p_title: "Draft Title",
      p_category: "text",
      p_summary: "",
    });
    expect(emptySummary).toEqual({
      ok: true,
      id: "effect-2",
      status: "draft",
      title: "Draft Title",
      category: "text",
      summary: "",
      updatedAt: "2026-12-19T13:00:00.000Z",
    });

    rpc.mockImplementationOnce(async () => ({
      data: {
        ok: true,
        id: "effect-3",
        status: "draft",
        title: "Draft Title",
        category: "text",
        summary: "",
        updatedAt: "2026-12-19T14:00:00.000Z",
      },
      error: null,
    }));
    const clearedSummary = await updateMyCommunityEffect(client, {
      effectId: " effect-3 ",
      title: "  Draft Title  ",
      category: "text",
      summary: "",
    });
    const clearedParams = rpc.mock.calls[rpc.mock.calls.length - 1]?.[1] ?? {};
    expect(Object.keys(clearedParams).sort()).toEqual([
      "p_category",
      "p_effect_id",
      "p_summary",
      "p_title",
    ]);
    expect(clearedParams).toEqual({
      p_effect_id: "effect-3",
      p_title: "Draft Title",
      p_category: "text",
      p_summary: "",
    });
    expect(clearedSummary).toEqual({
      ok: true,
      id: "effect-3",
      status: "draft",
      title: "Draft Title",
      category: "text",
      summary: "",
      updatedAt: "2026-12-19T14:00:00.000Z",
    });
  });

  it("validates title by Unicode code points (1..120) with emoji boundaries", async () => {
    const title120 = "😀".repeat(120);
    expect(title120.length).toBe(240);
    expect([...title120]).toHaveLength(120);
    const rpc = vi.fn(
      async (_name: string, _args: Record<string, unknown>): Promise<RpcResponse> => ({
        data: {
          ok: true,
          id: "effect-1",
          status: "pending",
          title: title120,
          category: "card",
          summary: "Summary",
          updatedAt: "2026-12-19T12:00:00.000Z",
        },
        error: null,
      }),
    );
    const client = { rpc } as unknown as SupabaseClient;
    const accepted = await updateMyCommunityEffect(client, {
      effectId: "effect-1",
      title: `  ${title120}  `,
      category: "card",
      summary: "Summary",
    });
    expect(accepted.ok).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0]?.[1]?.p_title).toBe(title120);

    for (const invalidTitle of ["", "   ", "😀".repeat(121), "a".repeat(121)]) {
      const blockedRpc = vi.fn();
      const rejected = await updateMyCommunityEffect(
        { rpc: blockedRpc } as unknown as SupabaseClient,
        {
          effectId: "effect-1",
          title: invalidTitle,
          category: "card",
          summary: "Summary",
        },
      );
      expect(rejected).toEqual({
        ok: false,
        code: PublishRejectCode.INVALID_INPUT,
        message: PUBLISH_REJECT_MESSAGES.INVALID_INPUT,
        error: {
          kind: "rejected",
          code: PublishRejectCode.INVALID_INPUT,
          message: PUBLISH_REJECT_MESSAGES.INVALID_INPUT,
        },
      });
      expect(blockedRpc).not.toHaveBeenCalled();
    }
  });

  it("accepts only the seven publish categories and passes the whitelisted value", async () => {
    for (const category of PUBLISH_CATEGORIES) {
      const rpc = vi.fn(
        async (_name: string, _args: Record<string, unknown>): Promise<RpcResponse> => ({
          data: {
            ok: true,
            id: "effect-1",
            status: "pending",
            title: "Title",
            category,
            summary: "Summary",
            updatedAt: "2026-12-19T12:00:00.000Z",
          },
          error: null,
        }),
      );
      const result = await updateMyCommunityEffect({ rpc } as unknown as SupabaseClient, {
        effectId: "effect-1",
        title: "Title",
        category,
        summary: "Summary",
      });
      expect(result.ok).toBe(true);
      expect(rpc.mock.calls[0]?.[1]?.p_category).toBe(category);
    }

    for (const invalidCategory of [
      undefined,
      "",
      "micro-interaction",
      "data-display",
      "CARD",
    ] as const) {
      const blockedRpc = vi.fn();
      const rejected = await updateMyCommunityEffect(
        { rpc: blockedRpc } as unknown as SupabaseClient,
        {
          effectId: "effect-1",
          title: "Title",
          category: invalidCategory as unknown as PublishCategory,
          summary: "Summary",
        },
      );
      expect(rejected.ok).toBe(false);
      if (!rejected.ok) {
        expect(rejected.code).toBe(PublishRejectCode.INVALID_INPUT);
        expect(rejected.message).toBe(PUBLISH_REJECT_MESSAGES.INVALID_INPUT);
      }
      expect(blockedRpc).not.toHaveBeenCalled();
    }
  });

  it("validates summary by Unicode code points (trimmed <= 2000, empty allowed)", async () => {
    const summary2000 = "😀".repeat(2000);
    expect(summary2000.length).toBe(4000);
    const rpc = vi.fn(
      async (_name: string, _args: Record<string, unknown>): Promise<RpcResponse> => ({
        data: {
          ok: true,
          id: "effect-1",
          status: "pending",
          title: "Title",
          category: "surface",
          summary: summary2000,
          updatedAt: "2026-12-19T12:00:00.000Z",
        },
        error: null,
      }),
    );
    const client = { rpc } as unknown as SupabaseClient;
    const accepted = await updateMyCommunityEffect(client, {
      effectId: "effect-1",
      title: "Title",
      category: "surface",
      summary: `  ${summary2000}  `,
    });
    expect(accepted.ok).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0]?.[1]?.p_summary).toBe(summary2000);

    for (const invalidSummary of ["😀".repeat(2001), "a".repeat(2001)]) {
      const blockedRpc = vi.fn();
      const rejected = await updateMyCommunityEffect(
        { rpc: blockedRpc } as unknown as SupabaseClient,
        {
          effectId: "effect-1",
          title: "Title",
          category: "surface",
          summary: invalidSummary,
        },
      );
      expect(rejected.ok).toBe(false);
      if (!rejected.ok) {
        expect(rejected.code).toBe(PublishRejectCode.INVALID_INPUT);
        expect(rejected.message).toBe(PUBLISH_REJECT_MESSAGES.INVALID_INPUT);
      }
      expect(blockedRpc).not.toHaveBeenCalled();
    }

    const emptyRpc = vi.fn(
      async (_name: string, _args: Record<string, unknown>): Promise<RpcResponse> => ({
        data: {
          ok: true,
          id: "effect-1",
          status: "pending",
          title: "Title",
          category: "surface",
          summary: "",
          updatedAt: "2026-12-19T12:00:00.000Z",
        },
        error: null,
      }),
    );
    const emptySummary = await updateMyCommunityEffect(
      { rpc: emptyRpc } as unknown as SupabaseClient,
      {
        effectId: "effect-1",
        title: "Title",
        category: "surface",
        summary: "",
      },
    );
    expect(emptySummary.ok).toBe(true);
    expect(emptyRpc.mock.calls[0]?.[1]?.p_summary).toBe("");
  });

  it("maps update rejection codes, STATE_CHANGED guidance and backend messages", async () => {
    for (const code of [
      PublishRejectCode.AUTH_REQUIRED,
      PublishRejectCode.INVALID_INPUT,
      PublishRejectCode.NOT_FOUND,
      PublishRejectCode.NOT_EDITABLE,
      PublishRejectCode.STATE_CHANGED,
      PublishRejectCode.UNKNOWN,
    ]) {
      const rpc = vi.fn(
        async (_name: string, _args: Record<string, unknown>): Promise<RpcResponse> => ({
          data: { ok: false, code },
          error: null,
        }),
      );
      const result = await updateMyCommunityEffect({ rpc } as unknown as SupabaseClient, {
        effectId: "effect-1",
        title: "Title",
        category: "nav",
        summary: "Summary",
      });
      expect(result).toEqual({
        ok: false,
        code,
        message: PUBLISH_REJECT_MESSAGES[code],
        error: { kind: "rejected", code, message: PUBLISH_REJECT_MESSAGES[code] },
      });
    }
    expect(PUBLISH_REJECT_MESSAGES.STATE_CHANGED).toBe("记录状态已变化，请刷新后重试。");

    const explicitRpc = vi.fn(
      async (_name: string, _args: Record<string, unknown>): Promise<RpcResponse> => ({
        data: JSON.stringify({
          ok: false,
          code: "NOT_EDITABLE",
          message: "作品已通过审核，不能修改元数据",
        }),
        error: null,
      }),
    );
    const explicit = await updateMyCommunityEffect(
      { rpc: explicitRpc } as unknown as SupabaseClient,
      {
        effectId: "effect-1",
        title: "Title",
        category: "nav",
        summary: "Summary",
      },
    );
    expect(explicit).toEqual({
      ok: false,
      code: "NOT_EDITABLE",
      message: "作品已通过审核，不能修改元数据",
      error: {
        kind: "rejected",
        code: "NOT_EDITABLE",
        message: "作品已通过审核，不能修改元数据",
      },
    });

    const unknownRpc = vi.fn(
      async (_name: string, _args: Record<string, unknown>): Promise<RpcResponse> => ({
        data: { ok: false, code: "FUTURE_UPDATE_CODE" },
        error: null,
      }),
    );
    const unknown = await updateMyCommunityEffect(
      { rpc: unknownRpc } as unknown as SupabaseClient,
      {
        effectId: "effect-1",
        title: "Title",
        category: "nav",
        summary: "Summary",
      },
    );
    expect(unknown).toMatchObject({
      ok: false,
      code: "UNKNOWN",
      message: PUBLISH_REJECT_MESSAGES.UNKNOWN,
    });
  });

  it("normalizes update RPC errors, malformed payloads and unconfigured clients", async () => {
    const missingRpc = vi.fn(
      async (_name: string, _args: Record<string, unknown>): Promise<RpcResponse> => ({
        data: null,
        error: {
          code: "PGRST202",
          message: "Could not find the function public.update_my_community_effect",
        },
      }),
    );
    const missing = await updateMyCommunityEffect(
      { rpc: missingRpc } as unknown as SupabaseClient,
      {
        effectId: "effect-1",
        title: "Title",
        category: "nav",
        summary: "Summary",
      },
    );
    expect(missing).toMatchObject({
      ok: false,
      code: "PGRST202",
      message: COMMUNITY_MODERATION_MIGRATION_MESSAGE,
      error: {
        kind: "migration-missing",
        code: "PGRST202",
        message: COMMUNITY_MODERATION_MIGRATION_MESSAGE,
      },
    });

    const offlineRpc = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const offline = await updateMyCommunityEffect(
      { rpc: offlineRpc } as unknown as SupabaseClient,
      {
        effectId: "effect-1",
        title: "Title",
        category: "nav",
        summary: "Summary",
      },
    );
    expect(offline).toMatchObject({
      ok: false,
      code: "SUPABASE_OFFLINE",
      error: { kind: "offline", message: SUPABASE_OFFLINE_MESSAGE },
    });

    const malformedRpc = vi.fn(
      async (_name: string, _args: Record<string, unknown>): Promise<RpcResponse> => ({
        data: "not-json",
        error: null,
      }),
    );
    const malformed = await updateMyCommunityEffect(
      { rpc: malformedRpc } as unknown as SupabaseClient,
      {
        effectId: "effect-1",
        title: "Title",
        category: "nav",
        summary: "Summary",
      },
    );
    expect(malformed).toMatchObject({
      ok: false,
      code: "INVALID_RPC_RESPONSE",
      error: { kind: "rpc", code: "INVALID_RPC_RESPONSE" },
    });

    const unconfigured = await updateMyCommunityEffect(null, {
      effectId: "effect-1",
      title: "Title",
      category: "nav",
      summary: "Summary",
    });
    expect(unconfigured).toMatchObject({
      ok: false,
      code: "SUPABASE_UNCONFIGURED",
      error: { kind: "unconfigured", code: "SUPABASE_UNCONFIGURED" },
    });
    expect(unconfigured.ok === false ? unconfigured.message : "").toContain("无法更新组件信息");
  });
});

describe("listMyCommunityEffects", () => {
  it("selects only authorized metadata columns and maps rows to camelCase summaries", async () => {
    const rows = [
      {
        id: "effect-1",
        slug: "glass-card",
        title: "Glass Card",
        category: "card",
        summary: "Frosted card",
        status: "pending",
        updated_at: "2026-12-19T10:00:00.000Z",
      },
      {
        id: "effect-2",
        slug: "slide-nav",
        title: "Slide Nav",
        category: "nav",
        summary: "Sliding navigation",
        status: "draft",
        updated_at: "2026-12-18T10:00:00.000Z",
      },
    ];
    const m = makeMyEffectsClient({ data: rows, error: null });
    const result = await listMyCommunityEffects(m.client, "user-1");
    expect(m.from).toHaveBeenCalledWith("community_effects");
    expect(m.select).toHaveBeenCalledTimes(1);
    const selected = m.select.mock.calls[0]?.[0] ?? "";
    expect(selected).toBe("id, slug, title, category, summary, status, updated_at");
    expect(selected).not.toContain("code_tsx");
    expect(selected).not.toContain("prompt_template");
    expect(m.eq).toHaveBeenCalledWith("author_user_id", "user-1");
    expect(m.order).toHaveBeenCalledWith("updated_at", { ascending: false });
    expect(result).toEqual({
      ok: true,
      effects: [
        {
          id: "effect-1",
          slug: "glass-card",
          title: "Glass Card",
          category: "card",
          summary: "Frosted card",
          status: "pending",
          updatedAt: "2026-12-19T10:00:00.000Z",
        },
        {
          id: "effect-2",
          slug: "slide-nav",
          title: "Slide Nav",
          category: "nav",
          summary: "Sliding navigation",
          status: "draft",
          updatedAt: "2026-12-18T10:00:00.000Z",
        },
      ],
    });
  });

  it("returns normalized errors and handles unconfigured clients for own effect list reads", async () => {
    const missing = makeMyEffectsClient({
      data: null,
      error: { code: "42P01", message: 'relation "public.community_effects" does not exist' },
    });
    expect(await listMyCommunityEffects(missing.client, "user-1")).toEqual({
      ok: false,
      error: {
        kind: "migration-missing",
        code: "42P01",
        message: COMMUNITY_MODERATION_MIGRATION_MESSAGE,
      },
    });

    const empty = makeMyEffectsClient({ data: null, error: null });
    expect(await listMyCommunityEffects(empty.client, "user-1")).toEqual({
      ok: true,
      effects: [],
    });

    const throwingClient = {
      from: vi.fn(() => {
        throw new TypeError("Failed to fetch");
      }),
    } as unknown as SupabaseClient;
    expect(await listMyCommunityEffects(throwingClient, "user-1")).toEqual({
      ok: false,
      error: {
        kind: "offline",
        code: "SUPABASE_OFFLINE",
        message: SUPABASE_OFFLINE_MESSAGE,
      },
    });

    const unconfigured = await listMyCommunityEffects(null, "user-1");
    expect(unconfigured.ok).toBe(false);
    if (!unconfigured.ok) {
      expect(unconfigured.error.kind).toBe("unconfigured");
      expect(unconfigured.error.code).toBe("SUPABASE_UNCONFIGURED");
      expect(unconfigured.error.message).toContain("无法读取我的社区作品");
    }
  });
});
