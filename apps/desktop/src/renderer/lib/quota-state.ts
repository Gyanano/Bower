import type { EffectParamValue } from "@/lib/effect-registry";
import { pinVerifiedAuthHeader } from "@/lib/publish-auth";

export type AccountMode = "Guest" | "Free" | "Pro" | "Offline";
export type AccountTier = "free" | "pro";
export type QuotaCopyKind = "react" | "prompt";
export type AuthStorageMode = "encrypted" | "memory-only";

export interface PendingCopyAction {
  actionId: string;
  effectSlug: string;
  copyKind: QuotaCopyKind;
  sourceApp: "desktop";
  content: string;
  paramsSnapshot: Record<string, EffectParamValue>;
}

export interface CopyRequestInput {
  effectSlug: string;
  copyKind: QuotaCopyKind;
  content: string;
  paramsSnapshot: Readonly<Record<string, EffectParamValue>>;
}

export interface AccountProfile {
  id: string;
  email: string | null;
  displayName: string | null;
  tier: AccountTier;
  freeCopyQuota: number;
  bonusQuota: number;
  purchasedQuota?: number;
  proExpiresAt?: string | null;
}

export interface QuotaState {
  mode: AccountMode;
  authenticated: boolean;
  userId: string | null;
  email: string | null;
  displayName: string | null;
  tier: AccountTier;
  quota: number;
  freeQuota: number;
  bonusQuota: number;
  purchasedQuota: number;
  offline: boolean;
  storageMode: AuthStorageMode;
  pending: PendingCopyAction | null;
}

export type QuotaGateResult =
  | {
      kind: "login-required";
      state: QuotaState;
      pending: PendingCopyAction;
      message: string;
    }
  | {
      kind: "ready";
      state: QuotaState;
      pending: PendingCopyAction;
    };

export const QUOTA_STORAGE_KEY = "bower.effect-lab.quota.v1";
export const FREE_INITIAL_QUOTA = 2;
export const OFFLINE_BLOCKED_MESSAGE = "离线中 · 云端操作暂停，暗房仍可使用";
export const SUPABASE_OFFLINE_MESSAGE = "当前离线或无法连接账号服务，请联网后重试";
export const SUPABASE_MIGRATION_MESSAGE = "账号服务尚未就绪，请稍后重试";
export const SUPABASE_UNCONFIGURED_MESSAGE = "暂时无法登录，请稍后重试";
export const SUPABASE_GENERIC_MESSAGE = "账号服务暂不可用，请稍后重试";
export const SUPABASE_LEGACY_PUBLISH_DISABLED_MESSAGE =
  "旧版发布通道已停用，请升级到最新版 Bower 后再发布组件。";

export const PRO_PRICING = {
  monthlyUsd: 5,
  yearlyUsd: 50,
  yearlyMonthsFree: 2,
  yearlyLabel: "$5 / 月 · $50 / 年",
} as const;

export const PUBLISH_QUOTA_RULES = {
  firstOrder: "5:1",
  steady: "10:1",
  featuredBonus: 2,
  perComponentDailyCap: 10,
  dailySoftCap: 15,
  summary: "首单破冰 5:1 → 稳态 10:1 · 编辑精选 +2 · 单件 10 次/天 · 每日 15 次软上限",
  dailyReset: "每日 0 点重置",
  creditsNeverExpire: true,
  summaryNote: "创作者组件所得次数永不清零、不过期，Pro 过期后仍可用",
} as const;

/** Board-approved Fable quota/economy policy (shared by UI copy, local state and SQL migration). */
export const QUOTA_ECONOMY = {
  freeInitial: FREE_INITIAL_QUOTA,
  freeOneTime: true,
  freeClearedOnPaid: true,
  proUnlimited: true,
  creatorCreditsNeverExpire: true,
} as const;

export const QUOTA_ECONOMY_RULES = [
  {
    id: "pro-unlimited",
    title: "早鸟 Pro 订阅后不扣次",
    detail: "Pro 订阅期内复制 React 源码 / AI Prompt 不再消耗任何次数。",
  },
  {
    id: "free-one-time",
    title: "免费 2 次是一次性额度",
    detail: "未用或用 1 次后立刻订阅 / 充值，剩余免费次数直接清零，不结转。",
  },
  {
    id: "creator-credits",
    title: "创作者组件所得次数永久有效",
    detail: "通过发布组件换来的次数永不清零、不过期，Pro 过期后仍保留可用。",
  },
] as const;

export interface QuotaWalletView {
  proUnlimited: boolean;
  freeOneTime: number;
  creatorCredits: number;
  purchasedCredits: number;
  total: number;
  hasCopiesAvailable: boolean;
}

export function quotaWallet(state: QuotaState): QuotaWalletView {
  const proUnlimited = state.tier === "pro";
  const freeOneTime = proUnlimited ? 0 : normalizeCount(state.freeQuota);
  const creatorCredits = normalizeCount(state.bonusQuota);
  const purchasedCredits = normalizeCount(state.purchasedQuota);
  const total = freeOneTime + creatorCredits + purchasedCredits;
  return {
    proUnlimited,
    freeOneTime,
    creatorCredits,
    purchasedCredits,
    total,
    hasCopiesAvailable: proUnlimited || total > 0,
  };
}

export function describeQuotaWallet(state: QuotaState): {
  balance: string;
  detail: string;
  cost: string;
  actionLabel: string | null;
} {
  if (state.mode === "Offline") {
    return {
      balance: "当前离线",
      detail: "试玩和调参仍可用；复制代码需要联网验证账号与次数。",
      cost: "联网后按账号额度计算，离线时不会写入剪贴板",
      actionLabel: "查看次数规则",
    };
  }
  if (!state.authenticated) {
    return {
      balance: "试玩和调参都不用登录",
      detail: `复制代码时登录；新账号有 ${FREE_INITIAL_QUOTA} 次一次性免费复制。`,
      cost: "登录后继续刚才的复制，参数保持不变",
      actionLabel: "查看怎么拿次数",
    };
  }
  const wallet = quotaWallet(state);
  if (wallet.proUnlimited) {
    return {
      balance: "早鸟 Pro · 无限次数",
      detail:
        wallet.purchasedCredits > 0
          ? `订阅期内复制不扣次；此前创作者组件所得与 ${wallet.purchasedCredits} 次购买次数也永久保留。`
          : "订阅期内复制不扣次；此前创作者组件所得的次数也永久保留。",
      cost: "已是早鸟 Pro，复制不再扣次",
      actionLabel: "查看权益",
    };
  }
  if (wallet.freeOneTime > 0 || wallet.creatorCredits > 0 || wallet.purchasedCredits > 0) {
    const detailParts: string[] = [];
    if (wallet.freeOneTime > 0) {
      detailParts.push(`${wallet.freeOneTime} 次一次性免费（订阅或充值后剩余不结转）`);
    }
    if (wallet.creatorCredits > 0) {
      detailParts.push(`${wallet.creatorCredits} 次创作者所得（永久有效）`);
    }
    if (wallet.purchasedCredits > 0) {
      detailParts.push(`${wallet.purchasedCredits} 次购买次数（永久有效）`);
    }
    return {
      balance: `还剩 ${wallet.total} 次`,
      detail: detailParts.join(" · "),
      cost: `扣 1 次，还剩 ${wallet.total} 次`,
      actionLabel: "怎么拿到更多次数",
    };
  }
  return {
    balance: "免费次数用完了",
    detail: "试玩和调参不受影响；开通 Pro 或发布组件获得次数。",
    cost: "免费次数已用完，看怎么拿次数",
    actionLabel: "怎么拿到更多次数",
  };
}

/** Local mirror of the SQL paid-entitlement rule: any paid action clears the one-time free quota. */
export function applyLocalPaidEntitlement(
  state: QuotaState,
  kind: "pro" | "credits",
  credits = 0,
): QuotaState {
  const purchasedQuota = normalizeCount(state.purchasedQuota);
  const bonus =
    normalizeCount(state.bonusQuota) + (kind === "credits" ? normalizeCount(credits) : 0);
  if (kind === "pro") {
    return {
      ...state,
      authenticated: true,
      tier: "pro",
      mode: "Pro",
      freeQuota: 0,
      bonusQuota: normalizeCount(state.bonusQuota),
      purchasedQuota,
      quota: normalizeCount(state.bonusQuota) + purchasedQuota,
    };
  }
  return {
    ...state,
    freeQuota: 0,
    bonusQuota: bonus,
    purchasedQuota,
    quota: bonus + purchasedQuota,
  };
}

export const QUALIFIED_USE_RULES = [
  {
    id: "real-integration",
    title: "真实项目集成",
    detail: "被复制的组件须进入已保存项目或页面并产生真实引用，才算一次有效使用。",
  },
  {
    id: "dedupe-window",
    title: "同源去重",
    detail: "同一账号 / 工作区 / 设备 24 小时内的重复使用只计 1 次，防止刷新刷量。",
  },
  {
    id: "official-copy",
    title: "官方复制链路",
    detail: "仅统计通过「复制带参 React / AI Prompt」成功写入系统剪贴板的使用。",
  },
  {
    id: "no-automation",
    title: "拒绝脚本与自动化",
    detail: "批量请求、无头浏览器与异常高频调用触发风控，不计入换次。",
  },
  {
    id: "healthy-original",
    title: "健康检查与原创",
    detail: "组件须通过代码可编译、依赖完整、预览可用、参数可复现检查，且无重复上架。",
  },
  {
    id: "delayed-review",
    title: "延迟结算可申诉",
    detail: "使用数据 T+1 对账，异常计数可申诉撤销，作弊记录永久清零。",
  },
] as const;

function normalizeCount(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : fallback;
}

export function createInitialQuotaState(overrides: Partial<QuotaState> = {}): QuotaState {
  const base: QuotaState = {
    mode: "Guest",
    authenticated: false,
    userId: null,
    email: null,
    displayName: null,
    tier: "free",
    quota: 0,
    freeQuota: FREE_INITIAL_QUOTA,
    bonusQuota: 0,
    purchasedQuota: 0,
    offline: false,
    storageMode: "encrypted",
    pending: null,
  };
  return { ...base, ...overrides };
}

export function isProEntitlementActive(
  profile: Pick<AccountProfile, "tier" | "proExpiresAt">,
  now: number = Date.now(),
): boolean {
  if (profile.tier !== "pro") return false;
  if (!profile.proExpiresAt) return true;
  const expiresAt = Date.parse(profile.proExpiresAt);
  if (!Number.isFinite(expiresAt)) return false;
  return expiresAt > now;
}

export function quotaStateFromProfile(
  profile: AccountProfile,
  options?: {
    pending?: PendingCopyAction | null;
    offline?: boolean;
    storageMode?: AuthStorageMode;
    now?: number;
  },
): QuotaState {
  const now = options?.now ?? Date.now();
  const tier: AccountTier = isProEntitlementActive(profile, now) ? "pro" : "free";
  // Paid Pro activates the one-time free quota reset: leftover free copies never carry over.
  // An expired Pro entitlement also keeps free_copy_quota at 0 while bonus/purchased survive.
  const freeQuota =
    tier === "pro" || profile.tier === "pro" ? 0 : normalizeCount(profile.freeCopyQuota);
  const bonusQuota = normalizeCount(profile.bonusQuota);
  const purchasedQuota = normalizeCount(profile.purchasedQuota);
  return {
    mode: tier === "pro" ? "Pro" : "Free",
    authenticated: true,
    userId: profile.id,
    email: profile.email,
    displayName: profile.displayName,
    tier,
    quota: freeQuota + bonusQuota + purchasedQuota,
    freeQuota,
    bonusQuota,
    purchasedQuota,
    offline: options?.offline ?? false,
    storageMode: options?.storageMode ?? "encrypted",
    pending: options?.pending ?? null,
  };
}

let pendingCopyActionSeq = 0;

function createCopyActionId(): string {
  pendingCopyActionSeq += 1;
  const randomPart =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `copy-${pendingCopyActionSeq}-${randomPart}`;
}

export function createPendingCopy(input: CopyRequestInput): PendingCopyAction {
  const paramsSnapshot: Record<string, EffectParamValue> = {};
  for (const [key, value] of Object.entries(input.paramsSnapshot ?? {})) {
    paramsSnapshot[key] = value;
  }
  return {
    actionId: createCopyActionId(),
    effectSlug: input.effectSlug,
    copyKind: input.copyKind,
    sourceApp: "desktop",
    content: input.content,
    paramsSnapshot,
  };
}

export function gateCopyRequest(state: QuotaState, input: CopyRequestInput): QuotaGateResult {
  const pending = createPendingCopy(input);
  if (!state.authenticated) {
    return {
      kind: "login-required",
      state: { ...state, pending },
      pending,
      message: "登录后自动继续并完成本次复制，当前参数已无损暂存",
    };
  }
  return { kind: "ready", state, pending };
}

function actionLabel(kind: QuotaCopyKind): string {
  return kind === "prompt" ? "AI Prompt" : "React";
}

export function getQuotaBalanceCopy(mode: AccountMode, quota: number): string {
  if (mode === "Guest") return `登录后可用 ${FREE_INITIAL_QUOTA} 次`;
  if (mode === "Pro") return "Pro · 不限次数";
  if (mode === "Offline") return "离线 · 仅本地可用";
  return `Free · ${Math.max(0, quota)} 次`;
}

export function getQuotaCostCopy(mode: AccountMode): string {
  if (mode === "Guest") return "每次复制扣 1 次，登录后自动继续并保留当前参数";
  if (mode === "Pro") return "早鸟 Pro 订阅期内复制不扣次；创作者组件所得次数永久保留";
  if (mode === "Offline") return "复制与云端同步已暂停，重新联网后可用";
  return "每次复制扣 1 次；免费 2 次为一次性额度，订阅或充值后剩余不结转";
}

// ---------------------------------------------------------------------------
// Supabase auth/quota error normalization
// ---------------------------------------------------------------------------

export type NormalizedSupabaseErrorKind =
  "offline" | "migration-missing" | "unconfigured" | "auth" | "unknown";

export interface NormalizedSupabaseError {
  kind: NormalizedSupabaseErrorKind;
  code: string;
  message: string;
}

const MIGRATION_ERROR_CODES = new Set(["42P01", "PGRST205", "PGRST202", "42883"]);

function readErrorFields(error: unknown): {
  name?: string;
  code?: string;
  message?: string;
} {
  if (error instanceof Error) {
    const withMeta = error as Error & { code?: unknown; name?: string };
    return {
      name: withMeta.name,
      code: typeof withMeta.code === "string" ? withMeta.code : undefined,
      message: withMeta.message,
    };
  }
  if (typeof error === "string") {
    return { message: error };
  }
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    return {
      name: typeof record.name === "string" ? record.name : undefined,
      code: typeof record.code === "string" ? record.code : undefined,
      message: typeof record.message === "string" ? record.message : undefined,
    };
  }
  return {};
}

function isNetworkFailureText(text: string): boolean {
  return /failed to fetch|networkerror|network error|fetch failed|load failed|network request failed|err_network|econnrefused|enotfound|etimedout|econnreset|socket hang up|timed out|timeout|abort(ed)?|offline/i.test(
    text,
  );
}

function isMigrationMissingText(text: string): boolean {
  return /relation\s+.+does not exist|could not find the function|function\s+public\.consume_copy_quota|schema cache|does not exist.*consume_copy_quota/i.test(
    text,
  );
}

function isLegacyPublishDisabledError(rawCode: string, rawMessage: string): boolean {
  if (rawCode !== "42501") return false;
  return rawMessage === SUPABASE_LEGACY_PUBLISH_DISABLED_MESSAGE;
}

const AUTH_ERROR_MESSAGE_PATTERN =
  /invalid login credentials|invalid credentials|email not confirmed|email_not_confirmed|user already registered|already been registered|token has expired|otp.*expired|invalid.*otp|invalid.*token|rate limit|too many requests|over_email_send_rate_limit|signup.*disabled|signups not allowed|jwt expired|invalid jwt|refresh token/i;

function translateAuthMessage(rawMessage: string): string {
  const lower = rawMessage.toLowerCase();
  if (/invalid login credentials|invalid credentials/.test(lower)) {
    return "邮箱或密码不正确";
  }
  if (/email not confirmed|email_not_confirmed/.test(lower)) {
    return "请先完成邮箱验证，或使用 6 位邮箱验证码登录";
  }
  if (/user already registered|already been registered/.test(lower)) {
    return "该邮箱已注册，请直接登录或使用验证码登录";
  }
  if (/token has expired|otp.*expired|invalid.*otp|invalid.*token/.test(lower)) {
    return "验证码不正确或已过期，请重新获取";
  }
  if (/rate limit|too many requests|over_email_send_rate_limit/.test(lower)) {
    return "请求过于频繁，请稍后再试";
  }
  if (/signup.*disabled|signups not allowed/.test(lower)) {
    return "当前账号服务暂未开放注册，请稍后再试";
  }
  if (/jwt expired|invalid jwt|refresh token/.test(lower)) {
    return "登录状态已过期，请重新登录";
  }
  // Unknown auth/credential failures must never surface raw provider text in toasts/dialogs.
  return SUPABASE_GENERIC_MESSAGE;
}

export function normalizeSupabaseError(error: unknown): NormalizedSupabaseError {
  const { name, code, message } = readErrorFields(error);
  const rawCode = code?.trim() ?? "";
  const rawMessage = message?.trim() ?? "";
  const combined = `${name ?? ""} ${rawMessage}`;

  if (rawCode === "SUPABASE_UNCONFIGURED" || /Supabase 环境变量未配置/.test(rawMessage)) {
    return {
      kind: "unconfigured",
      code: "SUPABASE_UNCONFIGURED",
      message: SUPABASE_UNCONFIGURED_MESSAGE,
    };
  }
  if (MIGRATION_ERROR_CODES.has(rawCode) || isMigrationMissingText(rawMessage)) {
    return {
      kind: "migration-missing",
      code: rawCode || "MIGRATION_MISSING",
      message: SUPABASE_MIGRATION_MESSAGE,
    };
  }
  if (isNetworkFailureText(combined) || isNetworkFailureText(rawCode)) {
    return {
      kind: "offline",
      code: rawCode || "SUPABASE_OFFLINE",
      message: SUPABASE_OFFLINE_MESSAGE,
    };
  }
  // Permission errors are handled before auth heuristics so ordinary table/RLS
  // failures (for example on user_profiles) can never leak raw SQL text into UI.
  if (rawCode === "42501") {
    return {
      kind: "unknown",
      code: rawCode,
      message: isLegacyPublishDisabledError(rawCode, rawMessage)
        ? SUPABASE_LEGACY_PUBLISH_DISABLED_MESSAGE
        : SUPABASE_GENERIC_MESSAGE,
    };
  }
  if (rawCode.startsWith("PGRST") || rawMessage.length > 0) {
    const looksLikeAuth =
      AUTH_ERROR_MESSAGE_PATTERN.test(rawMessage) ||
      /auth/i.test(name ?? "") ||
      /auth/i.test(rawCode);
    if (looksLikeAuth) {
      return {
        kind: "auth",
        code: rawCode || "AUTH_ERROR",
        message: translateAuthMessage(rawMessage),
      };
    }
  }
  return {
    kind: "unknown",
    code: rawCode || "SUPABASE_ERROR",
    message: SUPABASE_GENERIC_MESSAGE,
  };
}

// ---------------------------------------------------------------------------
// Atomic consume_copy_quota RPC orchestration
// ---------------------------------------------------------------------------

export interface SupabaseRpcResponse {
  data: unknown;
  error: unknown;
}

export interface SupabaseRpcLike {
  rpc(
    functionName: "consume_copy_quota",
    args: {
      p_effect_slug: string;
      p_copy_kind: QuotaCopyKind;
      p_source_app: "desktop";
    },
  ): PromiseLike<SupabaseRpcResponse> | SupabaseRpcResponse;
}

export interface ConsumeCopyQuotaData {
  allowed: boolean;
  remaining: number;
  free_remaining: number;
  bonus_remaining: number;
  purchased_remaining?: number;
  tier: "free" | "pro" | "anonymous";
  reason: string;
}

function parseQuotaRpcData(raw: unknown): ConsumeCopyQuotaData | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.allowed !== "boolean") {
    return null;
  }
  if (
    typeof record.remaining !== "number" ||
    !Number.isFinite(record.remaining) ||
    typeof record.free_remaining !== "number" ||
    !Number.isFinite(record.free_remaining) ||
    typeof record.bonus_remaining !== "number" ||
    !Number.isFinite(record.bonus_remaining) ||
    typeof record.reason !== "string"
  ) {
    return null;
  }
  const tier = record.tier === "pro" ? "pro" : record.tier === "free" ? "free" : "anonymous";
  return {
    allowed: record.allowed,
    remaining: record.remaining,
    free_remaining: record.free_remaining,
    bonus_remaining: record.bonus_remaining,
    ...(typeof record.purchased_remaining === "number" &&
    Number.isFinite(record.purchased_remaining)
      ? { purchased_remaining: record.purchased_remaining }
      : {}),
    tier,
    reason: record.reason,
  };
}

export type QuotaCopyOutcome =
  "allowed" | "quota-exhausted" | "auth-required" | "rejected" | "error" | "identity-changed";

export interface QuotaCopyExecutionResult {
  outcome: QuotaCopyOutcome;
  state: QuotaState;
  message: string;
  wroteClipboard: boolean;
  data?: ConsumeCopyQuotaData;
  error?: NormalizedSupabaseError;
  reason?: string;
}

export interface QuotaCopyDeps {
  client: SupabaseRpcLike | null;
  writeClipboard: (text: string) => Promise<boolean>;
  isOnline?: () => boolean;
  /**
   * Previously verified access token for the exact userId/authEpoch this copy belongs to.
   * When supplied, `consume_copy_quota` pins it with PostgREST `setHeader` so a late shared
   * storage write by a stale login can never charge another account. Empty/invalid tokens
   * fail closed without falling back to shared storage.
   */
  accessToken?: string;
  /**
   * Re-checks the live active identity/userId/token/authEpoch before consuming and again
   * immediately before writing the clipboard. Returning false aborts without fallback.
   */
  verifyIdentity?: () => boolean | Promise<boolean>;
  /**
   * Invoked synchronously immediately before consume_copy_quota is sent over the wire.
   * Callers use this to durably mark the copy action as dispatched so an identity change
   * or UI reset can never cause the same user copy action to be charged twice.
   */
  beforeConsume?: () => void;
}

function updateStateFromAllowedRpc(current: QuotaState, data: ConsumeCopyQuotaData): QuotaState {
  const tier: AccountTier = data.tier === "pro" ? "pro" : current.tier;
  const proUnlimited = tier === "pro";
  // Creator credits live in bonusQuota and are never cleared; one-time free quota is always
  // zero for Pro (if a legacy RPC still reports free_remaining, it is ignored).
  const freeQuota = proUnlimited ? 0 : normalizeCount(data.free_remaining);
  const bonusQuota = normalizeCount(data.bonus_remaining);
  const hasServerPurchased = typeof data.purchased_remaining === "number";
  const purchasedQuota = hasServerPurchased
    ? normalizeCount(data.purchased_remaining)
    : normalizeCount(current.purchasedQuota);
  const computedTotal = freeQuota + bonusQuota + purchasedQuota;
  const serverRemaining = data.remaining >= 0 ? normalizeCount(data.remaining) : computedTotal;
  const remaining =
    hasServerPurchased || purchasedQuota === 0
      ? serverRemaining
      : Math.max(serverRemaining, computedTotal);
  return {
    ...current,
    authenticated: true,
    tier,
    mode: tier === "pro" ? "Pro" : "Free",
    freeQuota,
    bonusQuota,
    purchasedQuota,
    quota: remaining,
    offline: false,
    pending: null,
  };
}

function updateStateFromExhaustedRpc(current: QuotaState, data: ConsumeCopyQuotaData): QuotaState {
  const tier: AccountTier = data.tier === "pro" ? "pro" : current.tier;
  const purchasedQuota =
    typeof data.purchased_remaining === "number"
      ? normalizeCount(data.purchased_remaining)
      : normalizeCount(current.purchasedQuota);
  return {
    ...current,
    tier,
    mode: tier === "pro" ? "Pro" : "Free",
    freeQuota: 0,
    bonusQuota: 0,
    purchasedQuota,
    quota: purchasedQuota,
    offline: false,
    pending: null,
  };
}

export async function executeQuotaCopy(
  current: QuotaState,
  pending: PendingCopyAction,
  deps: QuotaCopyDeps,
): Promise<QuotaCopyExecutionResult> {
  const checkOnline =
    deps.isOnline ?? (() => typeof navigator === "undefined" || navigator.onLine !== false);
  if (!checkOnline()) {
    return {
      outcome: "error",
      state: { ...current, offline: true },
      message: SUPABASE_OFFLINE_MESSAGE,
      wroteClipboard: false,
      error: { kind: "offline", code: "SUPABASE_OFFLINE", message: SUPABASE_OFFLINE_MESSAGE },
    };
  }
  if (!deps.client) {
    const normalized: NormalizedSupabaseError = {
      kind: "unconfigured",
      code: "SUPABASE_UNCONFIGURED",
      message: SUPABASE_UNCONFIGURED_MESSAGE,
    };
    return {
      outcome: "error",
      state: current,
      message: normalized.message,
      wroteClipboard: false,
      error: normalized,
    };
  }
  if (deps.accessToken !== undefined && deps.accessToken.trim().length === 0) {
    const normalized: NormalizedSupabaseError = {
      kind: "auth",
      code: "SUPABASE_AUTH_REQUIRED",
      message: "登录状态已失效，请重新登录后继续",
    };
    return {
      outcome: "auth-required",
      state: current,
      message: normalized.message,
      wroteClipboard: false,
      error: normalized,
    };
  }
  const verifyIdentity = async (): Promise<boolean> => {
    if (!deps.verifyIdentity) {
      return true;
    }
    try {
      return (await deps.verifyIdentity()) === true;
    } catch {
      return false;
    }
  };
  if (!(await verifyIdentity())) {
    return {
      outcome: "identity-changed",
      state: current,
      message: "登录状态正在确认，请稍候后再复制",
      wroteClipboard: false,
    };
  }

  let response: SupabaseRpcResponse;
  try {
    deps.beforeConsume?.();
    const request = pinVerifiedAuthHeader(
      deps.client.rpc("consume_copy_quota", {
        p_effect_slug: pending.effectSlug,
        p_copy_kind: pending.copyKind,
        p_source_app: "desktop",
      }),
      deps.accessToken,
    );
    response = await request;
  } catch (error) {
    const normalized = normalizeSupabaseError(error);
    return {
      outcome: "error",
      state: normalized.kind === "offline" ? { ...current, offline: true } : current,
      message: normalized.message,
      wroteClipboard: false,
      error: normalized,
    };
  }

  if (response.error) {
    const normalized = normalizeSupabaseError(response.error);
    return {
      outcome: "error",
      state: normalized.kind === "offline" ? { ...current, offline: true } : current,
      message: normalized.message,
      wroteClipboard: false,
      error: normalized,
    };
  }

  const data = parseQuotaRpcData(response.data);
  if (!data) {
    const normalized: NormalizedSupabaseError = {
      kind: "unknown",
      code: "SUPABASE_INVALID_RESPONSE",
      message: SUPABASE_GENERIC_MESSAGE,
    };
    return {
      outcome: "error",
      state: current,
      message: normalized.message,
      wroteClipboard: false,
      error: normalized,
    };
  }

  if (data.allowed) {
    const nextState = updateStateFromAllowedRpc(current, data);
    if (!(await verifyIdentity())) {
      // The quota RPC already succeeded for the verified identity, but the live session/user/
      // token/epoch no longer matches it. Never write the clipboard under another identity and
      // never leave the pending copy armed for an automatic double consume.
      return {
        outcome: "identity-changed",
        state: { ...nextState, pending: null },
        message: "登录状态已变化，剪贴板未写入，请重新确认登录状态后重试",
        wroteClipboard: false,
        data,
      };
    }
    let wroteClipboard = false;
    try {
      wroteClipboard = await deps.writeClipboard(pending.content);
    } catch {
      wroteClipboard = false;
    }
    const label = actionLabel(pending.copyKind);
    const isPro = data.tier === "pro" || nextState.mode === "Pro";
    const message = !wroteClipboard
      ? isPro
        ? "云端额度已确认（Pro 不扣次），但写入剪贴板失败，请检查剪贴板权限后重试"
        : "云端额度已扣减，但写入剪贴板失败，请检查剪贴板权限后重试"
      : isPro
        ? `已复制带参 ${label} · Pro 不扣次`
        : `已复制带参 ${label} · 扣 1 次，剩余 ${nextState.quota} 次`;
    return {
      outcome: "allowed",
      state: nextState,
      message,
      wroteClipboard,
      data,
    };
  }

  if (data.reason === "quota_exhausted") {
    return {
      outcome: "quota-exhausted",
      state: updateStateFromExhaustedRpc(current, data),
      message: "剩余 0 次 · 当前参数已保留，可继续调参或补充次数",
      wroteClipboard: false,
      data,
      reason: data.reason,
    };
  }

  if (data.reason === "unauthenticated" || data.reason === "profile_not_found") {
    return {
      outcome: "auth-required",
      state: current,
      message:
        data.reason === "unauthenticated"
          ? "登录状态已失效，请重新登录后继续"
          : "未找到账号资料，请稍后重新登录",
      wroteClipboard: false,
      data,
      reason: data.reason,
    };
  }

  return {
    outcome: "rejected",
    state: current,
    message: "复制请求未通过校验，请重试",
    wroteClipboard: false,
    data,
    reason: data.reason,
  };
}

export interface SingleFlightRunner {
  run<T>(key: string, task: () => Promise<T>): Promise<{ ran: true; value: T } | { ran: false }>;
  isInFlight(): boolean;
}

/**
 * Guards lossless post-login resume and direct copy execution against
 * double-invocation from React effects or stale closures.
 */
export function createSingleFlightRunner(): SingleFlightRunner {
  let activeKey: string | null = null;
  return {
    async run<T>(key: string, task: () => Promise<T>) {
      if (activeKey !== null) {
        return { ran: false } as const;
      }
      activeKey = key;
      try {
        const value = await task();
        return { ran: true, value } as const;
      } finally {
        activeKey = null;
      }
    },
    isInFlight: () => activeKey !== null,
  };
}
