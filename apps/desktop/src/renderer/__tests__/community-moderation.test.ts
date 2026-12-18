import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import {
  appealCommunityEffect,
  COMMUNITY_MODERATION_CONTRACT,
  COMMUNITY_MODERATION_MIGRATION_MESSAGE,
  clampModerationNoticeLimit,
  listMyModerationNotices,
  MODERATION_NOTICE_KINDS,
  PUBLISH_FORM_CONTRACT,
  PUBLISH_REJECT_CODES,
  PUBLISH_REJECT_MESSAGES,
  PUBLISH_REVIEW_FLAGS,
  PUBLISH_SOURCE_KINDS,
  PublishRejectCode,
  REPORT_REASON_LABELS,
  REPORT_REASONS,
  ReportReason,
  reportCommunityEffect,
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
    expect(PUBLISH_REJECT_CODES).toHaveLength(22);
    expect(PUBLISH_REJECT_CODES).toEqual(
      expect.arrayContaining([
        PublishRejectCode.AUTH_REQUIRED,
        PublishRejectCode.INVALID_INPUT,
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
        PublishRejectCode.UNKNOWN,
      ]),
    );
    expect(Object.keys(PUBLISH_REJECT_MESSAGES).sort()).toEqual([...PUBLISH_REJECT_CODES].sort());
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
    expect(PUBLISH_REJECT_MESSAGES.G0_SAME_AUTHOR_DUPLICATE).toContain("重复");
    expect(REPORT_REASON_LABELS[ReportReason.plagiarism]).toBe("抄袭他人作品");

    expect(COMMUNITY_MODERATION_CONTRACT.rpcNames).toEqual([
      "submit_community_effect",
      "report_community_effect",
      "appeal_community_effect",
      "moderate_community_effect",
      "set_author_restriction",
    ]);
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
    expect(COMMUNITY_MODERATION_CONTRACT.messages.reject).toBe(PUBLISH_REJECT_MESSAGES);
    expect(COMMUNITY_MODERATION_CONTRACT.messages.pending).toBe(
      "已提交人工审核，审核通过后公开，结果见通知",
    );
    expect(PUBLISH_FORM_CONTRACT.category.required).toBe(true);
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
        category: "micro-interaction",
        rightsDeclared: true,
        sourceKind: "original",
      }),
    ).toEqual({ ok: true });

    expect(
      validatePublishFormContract({
        title: "Prism Card",
        summary: "Glass prism hover card",
        category: "micro-interaction",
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
        category: "micro-interaction",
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
        category: "micro-interaction",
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
        category: "micro-interaction",
        rightsDeclared: true,
        sourceKind: "original",
      }),
    ).toMatchObject({ ok: false, field: "title", code: "INVALID_INPUT" });

    expect(
      validatePublishFormContract({
        title: "Title",
        summary: "",
        category: "micro-interaction",
        rightsDeclared: true,
        sourceKind: "original",
      }),
    ).toMatchObject({ ok: false, field: "summary", code: "INVALID_INPUT" });

    expect(
      validatePublishFormContract({
        title: "Title",
        summary: "Summary",
        category: "  ",
        rightsDeclared: true,
        sourceKind: "original",
      }),
    ).toMatchObject({ ok: false, field: "category", code: "INVALID_INPUT" });

    expect(
      validatePublishFormContract({
        title: "Title",
        summary: "Summary",
        category: "micro-interaction",
        rightsDeclared: true,
        sourceKind: "future-source-kind" as never,
      }),
    ).toMatchObject({ ok: false, field: "sourceKind", code: "INVALID_SOURCE" });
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
    expect(SUPABASE_UNCONFIGURED_MESSAGE).toContain("VITE_SUPABASE_URL");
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
