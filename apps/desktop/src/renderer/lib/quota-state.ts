import type { EffectParamValue } from "@/lib/effect-registry";

export type AccountMode = "Guest" | "Free" | "Pro" | "Offline";
export type AccountTier = "free" | "pro";
export type QuotaCopyKind = "react" | "prompt";
export type AuthStorageMode = "encrypted" | "memory-only";

export interface PendingCopyAction {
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
export const SUPABASE_MIGRATION_MESSAGE =
  "Supabase 迁移尚未执行，请先在 SQL Editor 运行 `supabase/migrations/20261216_001_bower_auth_and_quota.sql`";
export const SUPABASE_UNCONFIGURED_MESSAGE =
  "Supabase 环境变量未配置，请在 apps/desktop/.env.local 中填写 VITE_SUPABASE_URL 与 VITE_SUPABASE_PUBLISHABLE_KEY 后重试";
export const SUPABASE_GENERIC_MESSAGE = "账号服务暂不可用，请稍后重试";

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
  perComponentMonthlyCap: 10,
  monthlySoftCap: 15,
  summary: "首单破冰 5:1 → 稳态 10:1 · 编辑精选 +2 · 单件 10 次/月 · 月 15 次软上限",
} as const;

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
    offline: false,
    storageMode: "encrypted",
    pending: null,
  };
  return { ...base, ...overrides };
}

export function quotaStateFromProfile(
  profile: AccountProfile,
  options?: {
    pending?: PendingCopyAction | null;
    offline?: boolean;
    storageMode?: AuthStorageMode;
  },
): QuotaState {
  const tier: AccountTier = profile.tier === "pro" ? "pro" : "free";
  const freeQuota = normalizeCount(profile.freeCopyQuota);
  const bonusQuota = normalizeCount(profile.bonusQuota);
  return {
    mode: tier === "pro" ? "Pro" : "Free",
    authenticated: true,
    userId: profile.id,
    email: profile.email,
    displayName: profile.displayName,
    tier,
    quota: freeQuota + bonusQuota,
    freeQuota,
    bonusQuota,
    offline: options?.offline ?? false,
    storageMode: options?.storageMode ?? "encrypted",
    pending: options?.pending ?? null,
  };
}

export function createPendingCopy(input: CopyRequestInput): PendingCopyAction {
  const paramsSnapshot: Record<string, EffectParamValue> = {};
  for (const [key, value] of Object.entries(input.paramsSnapshot ?? {})) {
    paramsSnapshot[key] = value;
  }
  return {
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
  if (mode === "Pro") return "复制不扣次数";
  if (mode === "Offline") return "复制与云端同步已暂停，重新联网后可用";
  return "每次复制扣 1 次，同一组件重复复制也计次";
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
  return rawMessage.trim().length > 0 ? rawMessage : SUPABASE_GENERIC_MESSAGE;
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
  if (rawCode.startsWith("PGRST") || rawMessage.length > 0) {
    const looksLikeAuth =
      /invalid|credentials|email|password|otp|token|signup|rate limit|user/i.test(rawMessage) ||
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
    tier,
    reason: record.reason,
  };
}

export type QuotaCopyOutcome =
  "allowed" | "quota-exhausted" | "auth-required" | "rejected" | "error";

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
}

function updateStateFromAllowedRpc(current: QuotaState, data: ConsumeCopyQuotaData): QuotaState {
  const tier: AccountTier = data.tier === "pro" ? "pro" : current.tier;
  const freeQuota = normalizeCount(data.free_remaining);
  const bonusQuota = normalizeCount(data.bonus_remaining);
  const remaining = data.remaining >= 0 ? normalizeCount(data.remaining) : freeQuota + bonusQuota;
  return {
    ...current,
    authenticated: true,
    tier,
    mode: tier === "pro" ? "Pro" : "Free",
    freeQuota,
    bonusQuota,
    quota: remaining,
    offline: false,
    pending: null,
  };
}

function updateStateFromExhaustedRpc(current: QuotaState, data: ConsumeCopyQuotaData): QuotaState {
  const tier: AccountTier = data.tier === "pro" ? "pro" : current.tier;
  return {
    ...current,
    tier,
    mode: tier === "pro" ? "Pro" : "Free",
    freeQuota: 0,
    bonusQuota: 0,
    quota: 0,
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

  let response: SupabaseRpcResponse;
  try {
    response = await deps.client.rpc("consume_copy_quota", {
      p_effect_slug: pending.effectSlug,
      p_copy_kind: pending.copyKind,
      p_source_app: "desktop",
    });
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
          : "未找到账号资料，请确认已完成 Supabase 迁移后重新登录",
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
