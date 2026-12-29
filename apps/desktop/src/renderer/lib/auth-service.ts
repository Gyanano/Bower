import type { BowerHostBridge } from "@bower/shared";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import {
  type AccountProfile,
  type NormalizedSupabaseError,
  normalizeSupabaseError,
  SUPABASE_GENERIC_MESSAGE,
  SUPABASE_MIGRATION_MESSAGE,
} from "@/lib/quota-state";

export interface AuthActionResult {
  ok: boolean;
  message: string;
  session?: Session | null;
  requiresEmailConfirmation?: boolean;
  normalizedError?: NormalizedSupabaseError;
}

function fail(message: string, normalizedError?: NormalizedSupabaseError): AuthActionResult {
  return { ok: false, message, ...(normalizedError ? { normalizedError } : {}) };
}

function failFromError(error: unknown): AuthActionResult {
  const normalized = normalizeSupabaseError(error);
  return fail(normalized.message, normalized);
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export async function sendEmailOtp(
  client: SupabaseClient,
  rawEmail: string,
  onBeforeSend?: () => void,
): Promise<AuthActionResult> {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) {
    return fail("请输入有效的邮箱地址");
  }
  onBeforeSend?.();
  try {
    const { error } = await client.auth.signInWithOtp({
      email,
      options: { shouldCreateUser: true },
    });
    if (error) {
      return failFromError(error);
    }
    return { ok: true, message: "6 位验证码已发送至邮箱，请查收" };
  } catch (error) {
    return failFromError(error);
  }
}

export async function verifyEmailOtp(
  client: SupabaseClient,
  rawEmail: string,
  rawToken: string,
): Promise<AuthActionResult> {
  const email = normalizeEmail(rawEmail);
  const token = rawToken.trim();
  if (!isValidEmail(email)) {
    return fail("请输入有效的邮箱地址");
  }
  if (!/^\d{6}$/.test(token)) {
    return fail("请输入 6 位数字验证码");
  }
  try {
    const { data, error } = await client.auth.verifyOtp({
      email,
      token,
      type: "email",
    });
    if (error) {
      return failFromError(error);
    }
    if (!data.session) {
      return fail("验证成功但未建立会话，请稍后重试");
    }
    return { ok: true, message: "邮箱验证成功", session: data.session };
  } catch (error) {
    return failFromError(error);
  }
}

export async function signInWithPassword(
  client: SupabaseClient,
  rawEmail: string,
  password: string,
): Promise<AuthActionResult> {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) {
    return fail("请输入有效的邮箱地址");
  }
  if (!password) {
    return fail("请输入密码");
  }
  try {
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) {
      return failFromError(error);
    }
    if (!data.session) {
      return fail("请先完成邮箱验证，或使用 6 位邮箱验证码登录");
    }
    return { ok: true, message: "登录成功", session: data.session };
  } catch (error) {
    return failFromError(error);
  }
}

export async function signUpWithPassword(
  client: SupabaseClient,
  rawEmail: string,
  password: string,
): Promise<AuthActionResult> {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) {
    return fail("请输入有效的邮箱地址");
  }
  if (password.length < 6) {
    return fail("密码至少需要 6 位");
  }
  try {
    const { data, error } = await client.auth.signUp({ email, password });
    if (error) {
      return failFromError(error);
    }
    if (!data.session) {
      return {
        ok: false,
        requiresEmailConfirmation: true,
        session: null,
        message: "注册成功，请先查收验证邮件完成确认，或返回使用 6 位邮箱验证码登录。",
      };
    }
    return { ok: true, message: "注册并登录成功", session: data.session };
  } catch (error) {
    return failFromError(error);
  }
}

export type GitHubAuthBridge = Pick<
  BowerHostBridge["auth"],
  "startOAuth" | "waitOAuthCallback" | "cancelOAuth" | "openExternalUrl"
>;

function normalizedOAuthError(error: unknown): AuthActionResult {
  if (error && typeof error === "object") {
    const record = error as {
      code?: string;
      message?: string;
      details?: { reason?: string };
    };
    const reason = record.details?.reason ?? record.code;
    if (reason === "oauth_timeout") {
      return fail("GitHub 登录超时，请重试");
    }
    if (reason === "oauth_cancelled") {
      return fail("已取消 GitHub 登录");
    }
    if (reason === "oauth_provider_error") {
      return fail("GitHub 授权未完成，请重试");
    }
    if (reason === "oauth_external_url_blocked" || record.code === "EXTERNAL_URL_BLOCKED") {
      return fail("登录地址无效，请重新发起登录");
    }
    if (reason === "oauth_no_active_flow") {
      return fail("GitHub 登录流程尚未开始，请重试");
    }
  }
  const normalized = normalizeSupabaseError(error);
  return fail(normalized.message, normalized);
}

export async function signInWithGitHub(
  client: SupabaseClient,
  bridge: GitHubAuthBridge,
): Promise<AuthActionResult> {
  try {
    const { redirectUrl } = await bridge.startOAuth();
    const { data, error } = await client.auth.signInWithOAuth({
      provider: "github",
      options: {
        redirectTo: redirectUrl,
        skipBrowserRedirect: true,
      },
    });
    if (error) {
      await bridge.cancelOAuth().catch(() => undefined);
      return failFromError(error);
    }
    if (!data?.url) {
      await bridge.cancelOAuth().catch(() => undefined);
      return fail("GitHub 授权地址生成失败，请重试");
    }
    if (!/^https:\/\//i.test(data.url)) {
      await bridge.cancelOAuth().catch(() => undefined);
      return fail("GitHub 授权地址必须是 HTTPS");
    }
    const flowId =
      typeof (data as { flowId?: unknown }).flowId === "string" &&
      /^[a-zA-Z0-9_-]{8,64}$/.test((data as { flowId: string }).flowId)
        ? (data as { flowId: string }).flowId
        : null;
    await bridge.openExternalUrl(data.url);
    const callback = await bridge.waitOAuthCallback();
    if (!callback.code) {
      await bridge.cancelOAuth().catch(() => undefined);
      return fail("GitHub 登录回调缺少授权码，请重试");
    }
    const { data: exchanged, error: exchangeError } = flowId
      ? await client.auth.exchangeCodeForSession(callback.code, { flowId })
      : await client.auth.exchangeCodeForSession(callback.code);
    if (exchangeError) {
      return failFromError(exchangeError);
    }
    if (!exchanged.session) {
      return fail("GitHub 登录未返回会话，请重试");
    }
    return { ok: true, message: "已通过 GitHub 登录", session: exchanged.session };
  } catch (error) {
    await bridge.cancelOAuth().catch(() => undefined);
    return normalizedOAuthError(error);
  }
}

export async function cancelGitHubSignIn(
  bridge: Pick<GitHubAuthBridge, "cancelOAuth">,
): Promise<void> {
  try {
    await bridge.cancelOAuth();
  } catch {
    // Cancel is best-effort cleanup.
  }
}

export type FetchAccountProfileResult =
  { ok: true; profile: AccountProfile } | { ok: false; error: NormalizedSupabaseError };

export async function fetchAccountProfile(
  client: SupabaseClient,
  userId: string,
): Promise<FetchAccountProfileResult> {
  try {
    const { data, error } = await client
      .from("profiles")
      .select(
        "id, email, display_name, tier, free_copy_quota, bonus_quota, purchased_quota, pro_expires_at",
      )
      .eq("id", userId)
      .maybeSingle();
    if (error) {
      const normalized = normalizeSupabaseError(error);
      return { ok: false, error: normalized };
    }
    if (!data) {
      return {
        ok: false,
        error: {
          kind: "migration-missing",
          code: "PROFILE_NOT_FOUND",
          message: "未找到账号资料，请稍后重新登录",
        },
      };
    }
    const row = data as Record<string, unknown>;
    const tier = row.tier === "pro" ? "pro" : "free";
    const freeRaw = typeof row.free_copy_quota === "number" ? row.free_copy_quota : 0;
    const bonusRaw = typeof row.bonus_quota === "number" ? row.bonus_quota : 0;
    const purchasedRaw = typeof row.purchased_quota === "number" ? row.purchased_quota : 0;
    const proExpiresRaw =
      typeof row.pro_expires_at === "string" && row.pro_expires_at.trim().length > 0
        ? row.pro_expires_at
        : null;
    return {
      ok: true,
      profile: {
        id: typeof row.id === "string" ? row.id : userId,
        email: typeof row.email === "string" ? row.email : null,
        displayName:
          typeof row.display_name === "string" && row.display_name.trim().length > 0
            ? row.display_name.trim()
            : null,
        tier,
        freeCopyQuota: Number.isFinite(freeRaw) ? Math.max(0, Math.floor(freeRaw)) : 0,
        bonusQuota: Number.isFinite(bonusRaw) ? Math.max(0, Math.floor(bonusRaw)) : 0,
        purchasedQuota: Number.isFinite(purchasedRaw) ? Math.max(0, Math.floor(purchasedRaw)) : 0,
        proExpiresAt: proExpiresRaw,
      },
    };
  } catch (error) {
    return { ok: false, error: normalizeSupabaseError(error) };
  }
}

export async function signOutAccount(
  client: SupabaseClient | null,
  clearStorage: (() => Promise<void>) | null,
): Promise<void> {
  if (client) {
    let needsLocalFallback = false;
    try {
      const { error } = await client.auth.signOut();
      needsLocalFallback = Boolean(error);
    } catch {
      needsLocalFallback = true;
    }
    if (needsLocalFallback) {
      // Global signOut leaves the in-memory session and auto-refresh timer alive
      // when offline or when /logout returns 5xx; always fall back to local-only
      // signOut so GoTrueClient clears currentSession and stops refreshing.
      try {
        await client.auth.signOut({ scope: "local" });
      } catch {
        // Local auth state must still be cleared when the network is unavailable.
      }
    }
  }
  if (clearStorage) {
    try {
      await clearStorage();
    } catch {
      // Best-effort storage wipe.
    }
  }
}

export function describeAuthError(error: unknown): string {
  const normalized = normalizeSupabaseError(error);
  return normalized.kind === "unknown" && !normalized.message
    ? SUPABASE_GENERIC_MESSAGE
    : normalized.message;
}

export const AUTH_MIGRATION_HINT = SUPABASE_MIGRATION_MESSAGE;
