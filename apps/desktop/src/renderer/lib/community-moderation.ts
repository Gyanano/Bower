import type { SupabaseClient } from "@supabase/supabase-js";
import { type PublishRequestAuthOptions, pinPublishAuthHeader } from "@/lib/publish-auth";
import {
  type NormalizedSupabaseError,
  type NormalizedSupabaseErrorKind,
  normalizeSupabaseError,
} from "@/lib/quota-state";

// ---------------------------------------------------------------------------
// Shared community moderation contract (P0)
// Field names in the RPC parameter maps must stay in lockstep with SQL.
// ---------------------------------------------------------------------------

export const PublishSourceKind = {
  original: "original",
  remix: "remix",
  oss: "oss",
} as const;
export type PublishSourceKind = (typeof PublishSourceKind)[keyof typeof PublishSourceKind];

export const PUBLISH_SOURCE_KINDS: readonly PublishSourceKind[] = [
  PublishSourceKind.original,
  PublishSourceKind.remix,
  PublishSourceKind.oss,
];

export const PublishCategory = {
  button: "button",
  text: "text",
  number: "number",
  card: "card",
  nav: "nav",
  feedback: "feedback",
  surface: "surface",
} as const;
export type PublishCategory = (typeof PublishCategory)[keyof typeof PublishCategory];

export const PUBLISH_CATEGORIES: readonly PublishCategory[] = [
  PublishCategory.button,
  PublishCategory.text,
  PublishCategory.number,
  PublishCategory.card,
  PublishCategory.nav,
  PublishCategory.feedback,
  PublishCategory.surface,
];

export const PUBLISH_CATEGORY_LABELS: Readonly<Record<PublishCategory, string>> = {
  button: "按钮",
  text: "文字",
  number: "数字与进度",
  card: "卡片",
  nav: "导航",
  feedback: "反馈与控件",
  surface: "背景与画面",
};

export const PublishRejectCode = {
  AUTH_REQUIRED: "AUTH_REQUIRED",
  INVALID_INPUT: "INVALID_INPUT",
  INVALID_RESPONSE: "INVALID_RESPONSE",
  INVALID_SOURCE: "INVALID_SOURCE",
  DECLARATION_REQUIRED: "DECLARATION_REQUIRED",
  REMIX_SOURCE_REQUIRED: "REMIX_SOURCE_REQUIRED",
  ACCOUNT_SUSPENDED: "ACCOUNT_SUSPENDED",
  DAILY_LIMIT: "DAILY_LIMIT",
  G0_OFFICIAL_SOURCE: "G0_OFFICIAL_SOURCE",
  G0_OFFICIAL_TEMPLATE: "G0_OFFICIAL_TEMPLATE",
  G0_OFFICIAL_COVER: "G0_OFFICIAL_COVER",
  G0_OFFICIAL_SAMPLE: "G0_OFFICIAL_SAMPLE",
  G0_BLACKLIST: "G0_BLACKLIST",
  G0_DUPLICATE_SITE: "G0_DUPLICATE_SITE",
  G0_SAME_AUTHOR_DUPLICATE: "G0_SAME_AUTHOR_DUPLICATE",
  SLUG_CONFLICT: "SLUG_CONFLICT",
  EFFECT_NOT_REPORTABLE: "EFFECT_NOT_REPORTABLE",
  CANNOT_REPORT_OWN: "CANNOT_REPORT_OWN",
  INVALID_REASON: "INVALID_REASON",
  NOT_FOUND: "NOT_FOUND",
  NOT_APPEALABLE: "NOT_APPEALABLE",
  ALREADY_APPEALING: "ALREADY_APPEALING",
  NOT_EDITABLE: "NOT_EDITABLE",
  STATE_CHANGED: "STATE_CHANGED",
  UNKNOWN: "UNKNOWN",
} as const;
export type PublishRejectCode = (typeof PublishRejectCode)[keyof typeof PublishRejectCode];

export const PUBLISH_REJECT_CODES: readonly PublishRejectCode[] = [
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
];

export const PublishReviewFlag = {
  NEW_ACCOUNT: "NEW_ACCOUNT",
  DISCLOSED_SOURCE: "DISCLOSED_SOURCE",
  KEYWORD_FLAG: "KEYWORD_FLAG",
} as const;
export type PublishReviewFlag = (typeof PublishReviewFlag)[keyof typeof PublishReviewFlag];

export const PUBLISH_REVIEW_FLAGS: readonly PublishReviewFlag[] = [
  PublishReviewFlag.NEW_ACCOUNT,
  PublishReviewFlag.DISCLOSED_SOURCE,
  PublishReviewFlag.KEYWORD_FLAG,
];

export const ReportReason = {
  plagiarism: "plagiarism",
  repost: "repost",
  copyright: "copyright",
  low_quality: "low_quality",
} as const;
export type ReportReason = (typeof ReportReason)[keyof typeof ReportReason];

export const REPORT_REASONS: readonly ReportReason[] = [
  ReportReason.plagiarism,
  ReportReason.repost,
  ReportReason.copyright,
  ReportReason.low_quality,
];

export const ModerationNoticeKind = {
  approved: "approved",
  rejected: "rejected",
  hidden: "hidden",
  restored: "restored",
  appealed: "appealed",
  strike: "strike",
  info: "info",
} as const;
export type ModerationNoticeKind = (typeof ModerationNoticeKind)[keyof typeof ModerationNoticeKind];

export const MODERATION_NOTICE_KINDS: readonly ModerationNoticeKind[] = [
  ModerationNoticeKind.approved,
  ModerationNoticeKind.rejected,
  ModerationNoticeKind.hidden,
  ModerationNoticeKind.restored,
  ModerationNoticeKind.appealed,
  ModerationNoticeKind.strike,
  ModerationNoticeKind.info,
];

export const PUBLISH_PENDING_NOTICE = "已提交人工审核，审核通过后公开，结果见通知";

export const PUBLISH_REJECT_MESSAGES: Readonly<Record<PublishRejectCode, string>> = {
  AUTH_REQUIRED: "请先登录账号后再提交发布。",
  INVALID_INPUT: "发布内容不完整或格式不正确，请检查标题、简介与分类。",
  INVALID_RESPONSE: "发布返回状态异常，请检查投稿记录后再试。",
  INVALID_SOURCE: "来源信息无效，请选择原创、改编或开源署名并填写有效来源。",
  DECLARATION_REQUIRED: "发布前请确认原创或授权声明（不含付费库源码、保留第三方 OSS 署名）。",
  REMIX_SOURCE_REQUIRED: "改编作品请填写来源组件或出处。",
  ACCOUNT_SUSPENDED: "账号当前处于限制状态，暂不能发布或互动，请查看通知或联系管理员。",
  DAILY_LIMIT: "今日发布次数已达上限，每日 0 点（北京时间）重置。",
  G0_OFFICIAL_SOURCE: "检测到内容与官方组件源码高度相似，不能作为原创社区组件发布。",
  G0_OFFICIAL_TEMPLATE: "检测到 AI Prompt 模板与官方模板高度相似，请重写后再发布。",
  G0_OFFICIAL_COVER: "检测到封面与官方组件封面重复，请更换封面后再发布。",
  G0_OFFICIAL_SAMPLE: "检测到示例与官方示例重复，请调整示例后再发布。",
  G0_BLACKLIST: "内容命中黑名单或不当关键词，请修改后再发布。",
  G0_DUPLICATE_SITE: "站内已存在相同或高度相似的作品，请发布原创内容。",
  G0_SAME_AUTHOR_DUPLICATE: "你已提交过相同实现的组件，请到「我发布的」查看状态。",
  SLUG_CONFLICT: "作品链接标识冲突，请稍后重试或修改标题。",
  EFFECT_NOT_REPORTABLE: "该作品当前不可举报。",
  CANNOT_REPORT_OWN: "不能举报自己发布的作品。",
  INVALID_REASON: "请选择有效的举报理由。",
  NOT_FOUND: "未找到对应的作品或记录。",
  NOT_APPEALABLE: "该处理结果当前不可申诉。",
  ALREADY_APPEALING: "该作品已有申诉正在处理中，请等待结果。",
  NOT_EDITABLE: "只有草稿或待审核组件可以修改元信息，已公开/已下架稿件需走审核或申诉。",
  STATE_CHANGED: "记录状态已变化，请刷新后重试。",
  UNKNOWN: "操作失败，请稍后重试。",
};

export const PUBLISH_REVIEW_FLAG_MESSAGES: Readonly<Record<PublishReviewFlag, string>> = {
  NEW_ACCOUNT: "新账号首次发布，已进入人工审核。",
  DISCLOSED_SOURCE: "已声明改编或开源来源，等待人工审核。",
  KEYWORD_FLAG: "内容命中关键词复核规则，等待人工审核。",
};

export const REPORT_REASON_LABELS: Readonly<Record<ReportReason, string>> = {
  plagiarism: "抄袭他人作品",
  repost: "未经授权搬运或转载",
  copyright: "侵犯版权或授权",
  low_quality: "低质量或垃圾内容",
};

export const COMMUNITY_MODERATION_MIGRATION_MESSAGE =
  "社区审核功能需要升级数据库迁移：Supabase 迁移尚未执行，请先在 SQL Editor 运行包含社区审核 RPC（submit_community_effect / update_my_community_effect / report_community_effect / appeal_community_effect）与 moderation_notices 的最新迁移后重试。";

export const SUBMIT_PUBLISH_UNCONFIGURED_MESSAGE = "账号服务暂不可用，无法提交审核";

export const PUBLISH_INVALID_CATEGORY_MESSAGE =
  "请选择有效分类（按钮、文字、数字与进度、卡片、导航、反馈与控件、背景与画面）。";

export const PUBLISH_EMPTY_CODE_MESSAGE = "请填写组件源码。";

export const PUBLISH_INVALID_TITLE_MESSAGE = "标题需为 1–120 个字符（按 Unicode 码点计）。";

export const PUBLISH_INVALID_SUMMARY_MESSAGE =
  "简介不能超过 2000 个字符（按 Unicode 码点计，可为空）。";

export interface PublishFormContract {
  title: string;
  summary?: string;
  category: PublishCategory;
  rightsDeclared: true;
  sourceKind: PublishSourceKind;
  sourceRef?: string;
  sourceCredit?: string;
  coverSha256?: string | null;
  coverPhash?: string | null;
}

export const PUBLISH_FORM_CONTRACT = {
  title: { required: true, minLength: 1, maxLength: 120 },
  summary: { required: false, minLength: 0, maxLength: 2000, default: "" },
  category: { required: true, enum: PUBLISH_CATEGORIES },
  rightsDeclared: { required: true, mustBe: true },
  sourceKind: {
    required: true,
    enum: PUBLISH_SOURCE_KINDS,
    default: PublishSourceKind.original,
  },
  sourceRef: { requiredWhen: "sourceKind === 'remix'", default: "" },
  sourceCredit: { required: false, default: "" },
  coverSha256: { required: false, nullable: true, default: null },
  coverPhash: { required: false, nullable: true, default: null },
} as const;

export type PublishFormField =
  "title" | "summary" | "category" | "rightsDeclared" | "sourceKind" | "sourceRef";

export type PublishFormValidationResult =
  { ok: true } | { ok: false; field: PublishFormField; code: PublishRejectCode; message: string };

export type PublishSourceValidationResult =
  | { ok: true; sourceKind: PublishSourceKind; sourceRef: string; sourceCredit: string }
  | { ok: false; field: "sourceKind" | "sourceRef"; code: PublishRejectCode; message: string };

/** Shared source-kind / remix provenance validation used by form and submit paths. */
export function normalizePublishSource(input: {
  sourceKind?: PublishSourceKind;
  sourceRef?: string;
  sourceCredit?: string;
}): PublishSourceValidationResult {
  const sourceKind = input.sourceKind ?? PublishSourceKind.original;
  if (!PUBLISH_SOURCE_KINDS.includes(sourceKind)) {
    return {
      ok: false,
      field: "sourceKind",
      code: PublishRejectCode.INVALID_SOURCE,
      message: PUBLISH_REJECT_MESSAGES.INVALID_SOURCE,
    };
  }
  const sourceRef = (input.sourceRef ?? "").trim();
  const sourceCredit = (input.sourceCredit ?? "").trim();
  if (sourceKind === PublishSourceKind.remix && !sourceRef) {
    return {
      ok: false,
      field: "sourceRef",
      code: PublishRejectCode.REMIX_SOURCE_REQUIRED,
      message: PUBLISH_REJECT_MESSAGES.REMIX_SOURCE_REQUIRED,
    };
  }
  return { ok: true, sourceKind, sourceRef, sourceCredit };
}

/** Runtime companion to PublishFormContract for UI-side validation before submit. */
export function validatePublishFormContract(form: {
  title?: string;
  summary?: string;
  category?: string;
  rightsDeclared?: boolean;
  sourceKind?: PublishSourceKind;
  sourceRef?: string;
  sourceCredit?: string;
  coverSha256?: string | null;
  coverPhash?: string | null;
}): PublishFormValidationResult {
  const title = form.title?.trim() ?? "";
  const summary = form.summary?.trim() ?? "";
  if (!title || unicodeCodePointLength(title) > 120) {
    return {
      ok: false,
      field: "title",
      code: PublishRejectCode.INVALID_INPUT,
      message: PUBLISH_INVALID_TITLE_MESSAGE,
    };
  }
  if (unicodeCodePointLength(summary) > 2000) {
    return {
      ok: false,
      field: "summary",
      code: PublishRejectCode.INVALID_INPUT,
      message: PUBLISH_INVALID_SUMMARY_MESSAGE,
    };
  }
  if (!isPublishCategory(form.category)) {
    return {
      ok: false,
      field: "category",
      code: PublishRejectCode.INVALID_INPUT,
      message: PUBLISH_INVALID_CATEGORY_MESSAGE,
    };
  }
  if (form.rightsDeclared !== true) {
    return {
      ok: false,
      field: "rightsDeclared",
      code: PublishRejectCode.DECLARATION_REQUIRED,
      message: PUBLISH_REJECT_MESSAGES.DECLARATION_REQUIRED,
    };
  }
  const source = normalizePublishSource(form);
  if (!source.ok) return source;
  return { ok: true };
}

export const COMMUNITY_MODERATION_CONTRACT = {
  version: "p0",
  submitRpc: "submit_community_effect",
  updateRpc: "update_my_community_effect",
  reportRpc: "report_community_effect",
  appealRpc: "appeal_community_effect",
  noticesTable: "moderation_notices",
  communityEffectsTable: "community_effects",
  inputFields: {
    codeTsx:
      "string? (explicit source snapshot; never falls back to old effect generation when set)",
    promptTemplate:
      "string? (optional for explicit code: missing/blank => '', explicit non-empty sent raw as-is)",
    category: "PublishCategory (7 values, required; missing/invalid rejected before RPC)",
    rightsDeclared: "boolean",
    sourceKind: "PublishSourceKind",
    sourceRef: "string",
    sourceCredit: "string",
    coverSha256: "string | null",
    coverPhash: "string | null",
  },
  recommendedUsage: {
    workshopExplicit:
      "{ codeTsx, promptTemplate? }: explicit workshop snapshot; promptTemplate is optional and defaults to ''",
    legacyEffect:
      "{ effectId, params, accentHex? }: old effect entry keeps buildReactSnippet + buildAiPrompt generation",
  },
  validation: {
    title:
      "trim then 1..120 Unicode code points; empty or over-limit rejects INVALID_INPUT before RPC, full trimmed value sent without truncation",
    summary:
      "trim then 0..2000 Unicode code points (empty allowed; empty/blank normalized to ''); over-limit rejects INVALID_INPUT before RPC, full trimmed value sent without truncation; applies to new drafts and metadata updates",
    responseStatus:
      "ok:true only accepts status === 'published' || status === 'pending'; missing/empty/unknown => INVALID_RESPONSE, no guessing to pending and no retry",
  },
  rpcNames: [
    "submit_community_effect",
    "update_my_community_effect",
    "report_community_effect",
    "appeal_community_effect",
    "moderate_community_effect",
    "set_author_restriction",
  ],
  defaults: {
    category: null,
    rightsDeclared: false,
    sourceKind: PublishSourceKind.original,
    sourceRef: "",
    sourceCredit: "",
    coverSha256: null,
    coverPhash: null,
    noticeLimit: 50,
    noticeLimitMin: 1,
    noticeLimitMax: 100,
  },
  rpc: {
    submitCommunityEffect: {
      name: "submit_community_effect",
      auth: "author bound to auth.uid(); client userId is never sent",
      params: {
        p_slug: "string",
        p_title: "string (trimmed 1..120 Unicode code points, full value sent without truncation)",
        p_category: "PublishCategory (7 values, required; missing/invalid rejected before RPC)",
        p_summary:
          "string (trimmed 0..2000 Unicode code points, empty/blank normalized to '', full value sent without truncation; applies to new and updated drafts)",
        p_code_tsx:
          "string (explicit code raw when codeTsx provided, else generated legacy snippet)",
        p_prompt_template:
          "string (optional for explicit code: '' when missing/blank, raw non-empty; generated for legacy effect)",
        p_rights_declared: "boolean",
        p_source_kind: "PublishSourceKind",
        p_source_ref: "string",
        p_source_credit: "string",
        p_cover_sha256: "string | null",
        p_cover_phash: "string | null",
      },
      explicitCodeRule:
        "codeTsx !== undefined enters the explicit workshop branch: trimmed codeTsx must be non-empty; promptTemplate is optional (missing/blank => '', explicit non-empty sent raw); explicit branch never calls buildReactSnippet/buildAiPrompt and never falls back to SEED_EFFECTS/effectId",
      statusRule:
        "ok:true only accepts status === 'published' or 'pending'; missing/empty/unknown status returns INVALID_RESPONSE without retry and without status field",
      dedupeNote:
        "前端只透传 codeTsx/promptTemplate，不因 promptTemplate 不同而跳过 RPC；后端按 code_norm_sha256 命中官方/站内/同作者重复即拒（即使 promptTemplate 不同或为空）",
      returns: {
        success: {
          ok: true,
          id: "string",
          slug: "string",
          status: "published | pending",
          reviewFlags: "PublishReviewFlag[]",
        },
        failure: {
          ok: false,
          code: "PublishRejectCode",
          message: "string",
          id: "string?",
          slug: "string?",
          status: "string?",
        },
        encoding: "jsonb (object or JSON string)",
      },
    },
    updateMyCommunityEffect: {
      name: "update_my_community_effect",
      auth: "author bound to auth.uid()",
      editableStatuses: ["draft", "pending"],
      errors: [
        "AUTH_REQUIRED",
        "INVALID_INPUT",
        "NOT_FOUND",
        "NOT_EDITABLE",
        "STATE_CHANGED",
        "UNKNOWN",
      ],
      params: {
        p_effect_id: "string",
        p_title: "string (trimmed 1..120 Unicode code points)",
        p_category: "PublishCategory (7 values)",
        p_summary:
          "string (trimmed 0..2000 Unicode code points, empty/blank normalized to '', full value sent without truncation; applies to new and updated drafts)",
      },
      immutableFields: [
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
      ],
      note: "仅本人 draft|pending 作品可改 title/category/summary；不重投稿、不重传源码，四参数以外的字段一律不可修改",
      returns: {
        success: {
          ok: true,
          id: "string",
          status: "draft | pending",
          title: "string",
          category: "PublishCategory",
          summary: "string",
          updatedAt: "string",
        },
        failure: {
          ok: false,
          code: "PublishRejectCode",
          message: "string",
        },
        encoding: "jsonb (object or JSON string)",
      },
    },
    reportCommunityEffect: {
      name: "report_community_effect",
      params: {
        p_effect_id: "string",
        p_reason: "ReportReason",
        p_detail: "string",
      },
      returns: {
        ok: "boolean",
        case_id: "string?",
        duplicate: "boolean?",
        code: "PublishRejectCode?",
        message: "string?",
      },
    },
    appealCommunityEffect: {
      name: "appeal_community_effect",
      params: {
        p_effect_id: "string",
        p_reason: "string",
      },
      returns: {
        ok: "boolean",
        case_id: "string?",
        status: "string?",
        code: "PublishRejectCode?",
        message: "string?",
      },
    },
    moderateCommunityEffect: {
      name: "moderate_community_effect",
      note: "服务端审核 RPC，桌面客户端不直接调用",
    },
    setAuthorRestriction: {
      name: "set_author_restriction",
      note: "服务端风控 RPC，桌面客户端不直接调用",
    },
  },
  tables: {
    moderationNotices: {
      name: "moderation_notices",
      select: "id,effect_id,case_id,kind,message,created_at,read_at",
      order: "created_at desc",
      limit: "clamped 1..100",
      rls: "SELECT 仅本人（user_id = auth.uid()）",
      fields: {
        id: "string",
        // moderation_notices.effect_id is nullable for account/case-level notices.
        effect_id: "string | null",
        case_id: "string | null",
        kind: "ModerationNoticeKind",
        message: "string",
        created_at: "string",
        read_at: "string | null",
      },
    },
    myCommunityEffects: {
      name: "community_effects",
      select: "id, slug, title, category, summary, status, updated_at",
      filter: "author_user_id = userId (RLS own rows)",
      order: "updated_at desc",
      excludes: "code_tsx, prompt_template (never selected)",
    },
  },
  enums: {
    publishCategories: PUBLISH_CATEGORIES,
    publishCategoryLabels: PUBLISH_CATEGORY_LABELS,
    publishSourceKinds: PUBLISH_SOURCE_KINDS,
    publishRejectCodes: PUBLISH_REJECT_CODES,
    publishReviewFlags: PUBLISH_REVIEW_FLAGS,
    reportReasons: REPORT_REASONS,
    moderationNoticeKinds: MODERATION_NOTICE_KINDS,
  },
  messages: {
    reject: PUBLISH_REJECT_MESSAGES,
    pending: PUBLISH_PENDING_NOTICE,
    reviewFlags: PUBLISH_REVIEW_FLAG_MESSAGES,
    reportReasons: REPORT_REASON_LABELS,
    categories: PUBLISH_CATEGORY_LABELS,
    categoryInvalid: PUBLISH_INVALID_CATEGORY_MESSAGE,
    titleInvalid: PUBLISH_INVALID_TITLE_MESSAGE,
    summaryInvalid: PUBLISH_INVALID_SUMMARY_MESSAGE,
    emptyCode: PUBLISH_EMPTY_CODE_MESSAGE,
    invalidResponse: PUBLISH_REJECT_MESSAGES.INVALID_RESPONSE,
    migration: COMMUNITY_MODERATION_MIGRATION_MESSAGE,
  },
  form: PUBLISH_FORM_CONTRACT,
} as const;

// ---------------------------------------------------------------------------
// Report / appeal / moderation notice wrappers
// ---------------------------------------------------------------------------

export type CommunityModerationErrorKind = NormalizedSupabaseErrorKind | "rejected" | "rpc";

export interface CommunityModerationError {
  kind: CommunityModerationErrorKind;
  code: string;
  message: string;
}

export interface ReportCommunityEffectInput {
  effectId: string;
  reason: ReportReason;
  detail?: string;
}

export interface ReportCommunityEffectResult {
  ok: boolean;
  caseId?: string;
  duplicate?: boolean;
  code?: string;
  message?: string;
  error?: CommunityModerationError;
}

export interface AppealCommunityEffectInput {
  effectId: string;
  reason: string;
}

export interface AppealCommunityEffectResult {
  ok: boolean;
  caseId?: string;
  status?: string;
  code?: string;
  message?: string;
  error?: CommunityModerationError;
}

export interface ModerationNotice {
  id: string;
  effectId: string | null;
  caseId: string | null;
  kind: ModerationNoticeKind;
  message: string;
  createdAt: string;
  readAt: string | null;
}

export type ListMyModerationNoticesResult =
  { ok: true; notices: ModerationNotice[] } | { ok: false; error: NormalizedSupabaseError };

export interface UpdateCommunityEffectInput {
  effectId: string;
  title: string;
  category: PublishCategory;
  summary: string;
}

export type UpdateCommunityEffectResult =
  | {
      ok: true;
      id: string;
      status: string;
      title: string;
      category: PublishCategory;
      summary: string;
      updatedAt: string;
    }
  | {
      ok: false;
      code: string;
      message: string;
      error: CommunityModerationError;
    };

export interface MyCommunityEffectSummary {
  id: string;
  slug: string;
  title: string;
  category: string;
  summary: string;
  status: string;
  updatedAt: string;
}

export type ListMyCommunityEffectsResult =
  { ok: true; effects: MyCommunityEffectSummary[] } | { ok: false; error: NormalizedSupabaseError };

export function isPublishCategory(value: unknown): value is PublishCategory {
  return typeof value === "string" && (PUBLISH_CATEGORIES as readonly string[]).includes(value);
}

export function isPublishRejectCode(value: unknown): value is PublishRejectCode {
  return typeof value === "string" && (PUBLISH_REJECT_CODES as readonly string[]).includes(value);
}

export function isPublishReviewFlag(value: unknown): value is PublishReviewFlag {
  return typeof value === "string" && (PUBLISH_REVIEW_FLAGS as readonly string[]).includes(value);
}

export function isModerationNoticeKind(value: unknown): value is ModerationNoticeKind {
  return (
    typeof value === "string" && (MODERATION_NOTICE_KINDS as readonly string[]).includes(value)
  );
}

export function rejectMessageForCode(code: string): string {
  return isPublishRejectCode(code)
    ? PUBLISH_REJECT_MESSAGES[code]
    : PUBLISH_REJECT_MESSAGES[PublishRejectCode.UNKNOWN];
}

export function mapCommunityPublishError(codeOrUnknown: unknown, fallback?: string): string {
  let rawCode = "";
  let rawMessage = "";
  if (typeof codeOrUnknown === "string") {
    rawCode = codeOrUnknown.trim();
  } else if (codeOrUnknown && typeof codeOrUnknown === "object") {
    const record = codeOrUnknown as Record<string, unknown>;
    if (typeof record.code === "string") rawCode = record.code.trim();
    if (typeof record.message === "string") rawMessage = record.message.trim();
  }
  if (isPublishRejectCode(rawCode)) return PUBLISH_REJECT_MESSAGES[rawCode];
  const fallbackText = typeof fallback === "string" ? fallback.trim() : "";
  return fallbackText.length > 0 ? fallbackText : rawMessage || PUBLISH_REJECT_MESSAGES.UNKNOWN;
}

export function parseRpcJson(data: unknown): Record<string, unknown> | null {
  let value = data;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    try {
      value = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function normalizeCommunityRpcError(error: unknown): NormalizedSupabaseError {
  const normalized = normalizeSupabaseError(error);
  if (normalized.kind === "migration-missing") {
    return { ...normalized, message: COMMUNITY_MODERATION_MIGRATION_MESSAGE };
  }
  return normalized;
}

function readString(record: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

function readBoolean(record: Record<string, unknown>, ...keys: string[]): boolean | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "boolean") return value;
  }
  return undefined;
}

function unconfiguredModerationError(action: string): {
  code: string;
  message: string;
  error: CommunityModerationError;
} {
  const message = `账号服务暂不可用，无法${action}`;
  return {
    code: "SUPABASE_UNCONFIGURED",
    message,
    error: { kind: "unconfigured", code: "SUPABASE_UNCONFIGURED", message },
  };
}

function malformedRpcError(action: string): {
  code: string;
  message: string;
  error: CommunityModerationError;
} {
  const message = `${action}服务返回异常，请稍后重试或升级客户端`;
  return {
    code: "INVALID_RPC_RESPONSE",
    message,
    error: { kind: "rpc", code: "INVALID_RPC_RESPONSE", message },
  };
}

export async function reportCommunityEffect(
  client: SupabaseClient | null,
  input: ReportCommunityEffectInput,
): Promise<ReportCommunityEffectResult> {
  if (!client) {
    return { ok: false, ...unconfiguredModerationError("提交举报") };
  }
  try {
    const { data, error } = await client.rpc("report_community_effect", {
      p_effect_id: input.effectId,
      p_reason: input.reason,
      p_detail: input.detail ?? "",
    });
    if (error) {
      const normalized = normalizeCommunityRpcError(error);
      return {
        ok: false,
        code: normalized.code,
        message: normalized.message,
        error: normalized,
      };
    }
    const payload = parseRpcJson(data);
    if (!payload || typeof payload.ok !== "boolean") {
      return { ok: false, ...malformedRpcError("举报") };
    }
    if (payload.ok) {
      const caseId = readString(payload, "case_id", "caseId");
      const duplicate = readBoolean(payload, "duplicate");
      return {
        ok: true,
        ...(caseId !== undefined ? { caseId } : {}),
        ...(duplicate !== undefined ? { duplicate } : {}),
      };
    }
    const code = readString(payload, "code") ?? PublishRejectCode.UNKNOWN;
    const message = readString(payload, "message") ?? rejectMessageForCode(code);
    return {
      ok: false,
      code,
      message,
      error: { kind: "rejected", code, message },
    };
  } catch (error) {
    const normalized = normalizeCommunityRpcError(error);
    return {
      ok: false,
      code: normalized.code,
      message: normalized.message,
      error: normalized,
    };
  }
}

export async function appealCommunityEffect(
  client: SupabaseClient | null,
  input: AppealCommunityEffectInput,
): Promise<AppealCommunityEffectResult> {
  if (!client) {
    return { ok: false, ...unconfiguredModerationError("提交申诉") };
  }
  try {
    const { data, error } = await client.rpc("appeal_community_effect", {
      p_effect_id: input.effectId,
      p_reason: input.reason,
    });
    if (error) {
      const normalized = normalizeCommunityRpcError(error);
      return {
        ok: false,
        code: normalized.code,
        message: normalized.message,
        error: normalized,
      };
    }
    const payload = parseRpcJson(data);
    if (!payload || typeof payload.ok !== "boolean") {
      return { ok: false, ...malformedRpcError("申诉") };
    }
    if (payload.ok) {
      const caseId = readString(payload, "case_id", "caseId");
      const status = readString(payload, "status");
      return {
        ok: true,
        ...(caseId !== undefined ? { caseId } : {}),
        ...(status !== undefined ? { status } : {}),
      };
    }
    const code = readString(payload, "code") ?? PublishRejectCode.UNKNOWN;
    const message = readString(payload, "message") ?? rejectMessageForCode(code);
    return {
      ok: false,
      code,
      message,
      error: { kind: "rejected", code, message },
    };
  } catch (error) {
    const normalized = normalizeCommunityRpcError(error);
    return {
      ok: false,
      code: normalized.code,
      message: normalized.message,
      error: normalized,
    };
  }
}

export function clampModerationNoticeLimit(limit: number | undefined): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) return 50;
  return Math.min(100, Math.max(1, Math.trunc(limit)));
}

function mapModerationNotice(row: unknown): ModerationNotice {
  const record = row && typeof row === "object" ? (row as Record<string, unknown>) : {};
  const rawKind = typeof record.kind === "string" ? record.kind : "";
  const kind = isModerationNoticeKind(rawKind) ? rawKind : ModerationNoticeKind.info;
  return {
    id: typeof record.id === "string" ? record.id : "",
    effectId: typeof record.effect_id === "string" ? record.effect_id : null,
    caseId: typeof record.case_id === "string" ? record.case_id : null,
    kind,
    message: typeof record.message === "string" ? record.message : "",
    createdAt: typeof record.created_at === "string" ? record.created_at : "",
    readAt: typeof record.read_at === "string" ? record.read_at : null,
  };
}

export function unicodeCodePointLength(value: string): number {
  return [...value].length;
}

function updateValidationFailure(
  code: PublishRejectCode,
  message: string,
): UpdateCommunityEffectResult {
  return {
    ok: false,
    code,
    message,
    error: { kind: "rejected", code, message },
  };
}

export async function updateMyCommunityEffect(
  client: SupabaseClient | null,
  input: UpdateCommunityEffectInput,
  options?: PublishRequestAuthOptions,
): Promise<UpdateCommunityEffectResult> {
  if (!client) {
    const unconfigured = unconfiguredModerationError("更新组件信息");
    return {
      ok: false,
      code: unconfigured.code,
      message: unconfigured.message,
      error: unconfigured.error,
    };
  }
  const effectId = typeof input.effectId === "string" ? input.effectId.trim() : "";
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const summary = typeof input.summary === "string" ? input.summary.trim() : "";
  const titleLength = unicodeCodePointLength(title);
  const summaryLength = unicodeCodePointLength(summary);
  if (
    !effectId ||
    titleLength < 1 ||
    titleLength > 120 ||
    !isPublishCategory(input.category) ||
    summaryLength > 2000
  ) {
    return updateValidationFailure(
      PublishRejectCode.INVALID_INPUT,
      PUBLISH_REJECT_MESSAGES.INVALID_INPUT,
    );
  }
  try {
    const request = pinPublishAuthHeader(
      client.rpc("update_my_community_effect", {
        p_effect_id: effectId,
        p_title: title,
        p_category: input.category,
        p_summary: summary,
      }),
      options?.accessToken,
    );
    const { data, error } = await request;
    if (error) {
      const normalized = normalizeCommunityRpcError(error);
      return {
        ok: false,
        code: normalized.code,
        message: normalized.message,
        error: normalized,
      };
    }
    const payload = parseRpcJson(data);
    if (!payload || typeof payload.ok !== "boolean") {
      return { ok: false, ...malformedRpcError("更新") };
    }
    if (payload.ok) {
      const responseCategory = isPublishCategory(payload.category)
        ? payload.category
        : input.category;
      return {
        ok: true,
        id: typeof payload.id === "string" && payload.id.length > 0 ? payload.id : effectId,
        status: typeof payload.status === "string" ? payload.status : "",
        title: typeof payload.title === "string" ? payload.title : title,
        category: responseCategory,
        summary: typeof payload.summary === "string" ? payload.summary : summary,
        updatedAt: readString(payload, "updatedAt", "updated_at") ?? "",
      };
    }
    const rawCode = typeof payload.code === "string" ? payload.code.trim() : "";
    const code: PublishRejectCode = isPublishRejectCode(rawCode)
      ? rawCode
      : PublishRejectCode.UNKNOWN;
    const rawMessage = typeof payload.message === "string" ? payload.message.trim() : "";
    const message = rawMessage.length > 0 ? rawMessage : PUBLISH_REJECT_MESSAGES[code];
    return {
      ok: false,
      code,
      message,
      error: { kind: "rejected", code, message },
    };
  } catch (error) {
    const normalized = normalizeCommunityRpcError(error);
    return {
      ok: false,
      code: normalized.code,
      message: normalized.message,
      error: normalized,
    };
  }
}

function mapMyCommunityEffectSummary(row: unknown): MyCommunityEffectSummary {
  const record = row && typeof row === "object" ? (row as Record<string, unknown>) : {};
  return {
    id: typeof record.id === "string" ? record.id : "",
    slug: typeof record.slug === "string" ? record.slug : "",
    title: typeof record.title === "string" ? record.title : "",
    category: typeof record.category === "string" ? record.category : "",
    summary: typeof record.summary === "string" ? record.summary : "",
    status: typeof record.status === "string" ? record.status : "",
    updatedAt: typeof record.updated_at === "string" ? record.updated_at : "",
  };
}

export async function listMyCommunityEffects(
  client: SupabaseClient | null,
  userId: string,
  options?: PublishRequestAuthOptions,
): Promise<ListMyCommunityEffectsResult> {
  if (!client) {
    const unconfigured = unconfiguredModerationError("读取我的社区作品");
    return {
      ok: false,
      error: {
        kind: "unconfigured",
        code: unconfigured.code,
        message: unconfigured.message,
      },
    };
  }
  try {
    const request = pinPublishAuthHeader(
      client
        .from("community_effects")
        .select("id, slug, title, category, summary, status, updated_at")
        .eq("author_user_id", userId)
        .order("updated_at", { ascending: false }),
      options?.accessToken,
    );
    const { data, error } = await request;
    if (error) {
      return { ok: false, error: normalizeCommunityRpcError(error) };
    }
    const rows = Array.isArray(data) ? data : [];
    return { ok: true, effects: rows.map(mapMyCommunityEffectSummary) };
  } catch (error) {
    return { ok: false, error: normalizeCommunityRpcError(error) };
  }
}

export function decisionStatus(kind: ModerationNoticeKind) {
  if (kind === "approved" || kind === "restored") return "published";
  if (kind === "rejected" || kind === "hidden") return kind;
  return null;
}

export async function listMyModerationNotices(
  client: SupabaseClient | null,
  limit = 50,
  options?: PublishRequestAuthOptions & { offset?: number },
): Promise<ListMyModerationNoticesResult> {
  if (!client) {
    const unconfigured = unconfiguredModerationError("读取审核通知");
    return {
      ok: false,
      error: {
        kind: "unconfigured",
        code: unconfigured.code,
        message: unconfigured.message,
      },
    };
  }
  try {
    const size = clampModerationNoticeLimit(limit);
    const query = client
      .from("moderation_notices")
      .select("id,effect_id,case_id,kind,message,created_at,read_at")
      .order("created_at", { ascending: false });
    const offset = options?.offset;
    const { data, error } = await pinPublishAuthHeader(
      offset === undefined
        ? query.limit(size)
        : query.order("id", { ascending: false }).range(offset, offset + size - 1),
      options?.accessToken,
    );
    if (error) {
      return { ok: false, error: normalizeCommunityRpcError(error) };
    }
    const rows = Array.isArray(data) ? data : [];
    return { ok: true, notices: rows.map(mapModerationNotice) };
  } catch (error) {
    return { ok: false, error: normalizeCommunityRpcError(error) };
  }
}
