import {
  type AuthSessionRemovalMatch,
  type BowerHostBridge,
  createAuthSessionRemovalMatch,
  evaluateAuthStorageRemovalWithParent,
  isAuthSessionUserStorageKey,
} from "@bower/shared";
import type { SupabaseClient, SupportedStorage } from "@supabase/supabase-js";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PublishComponentDrawer } from "@/components/lab/PublishComponentDrawer";
import { AuthDialog, ZeroQuotaDialog } from "@/components/lab/QuotaDialogs";
import {
  describeAuthError,
  fetchAccountProfile,
  sendEmailOtp,
  signInWithGitHub,
  signInWithPassword,
  signOutAccount,
  signUpWithPassword,
  verifyEmailOtp,
} from "@/lib/auth-service";
import {
  COMMUNITY_MODERATION_MIGRATION_MESSAGE,
  listMyCommunityEffects,
  PUBLISH_CATEGORIES,
  PUBLISH_EMPTY_CODE_MESSAGE,
  PUBLISH_INVALID_CATEGORY_MESSAGE,
  PUBLISH_INVALID_SUMMARY_MESSAGE,
  PUBLISH_INVALID_TITLE_MESSAGE,
  PUBLISH_PENDING_NOTICE,
  PUBLISH_REJECT_CODES,
  PUBLISH_REJECT_MESSAGES,
  PublishRejectCode,
  SUBMIT_PUBLISH_UNCONFIGURED_MESSAGE,
  submitCommunityEffect,
  updateMyCommunityEffect,
} from "@/lib/community-publish";
import { buildAiPrompt, buildReactSnippet } from "@/lib/effect-registry";
import {
  createInitialQuotaState,
  createSingleFlightRunner,
  executeQuotaCopy,
  gateCopyRequest,
  getQuotaBalanceCopy,
  OFFLINE_BLOCKED_MESSAGE,
  type PendingCopyAction,
  quotaStateFromProfile,
  SUPABASE_GENERIC_MESSAGE,
  SUPABASE_LEGACY_PUBLISH_DISABLED_MESSAGE,
  SUPABASE_MIGRATION_MESSAGE,
  SUPABASE_OFFLINE_MESSAGE,
  SUPABASE_UNCONFIGURED_MESSAGE,
  type SupabaseRpcLike,
} from "@/lib/quota-state";
import {
  createPkceSafeStorage,
  createPreloadStorageAdapter,
  createRendererSupabaseClient,
  isSessionExpired,
  isSessionRevokedForClient,
  readStoredAuthSession,
  resolveSupabaseConfig,
  revokeStoredAuthSession,
  signOutLocalSessionIfSessionMatches,
} from "@/lib/supabase-client";
import { authFeedback } from "../components/lab/QuotaDialogs";
import { normalizeSupabaseError } from "../lib/quota-state";

function makeClient(rpcImpl: SupabaseRpcLike["rpc"]): SupabaseRpcLike {
  return { rpc: rpcImpl };
}

function makeProfileState(overrides?: {
  tier?: "free" | "pro";
  freeCopyQuota?: number;
  bonusQuota?: number;
  pending?: PendingCopyAction | null;
}) {
  return quotaStateFromProfile(
    {
      id: "user-1",
      email: "maker@example.com",
      displayName: "Maker",
      tier: overrides?.tier ?? "free",
      freeCopyQuota: overrides?.freeCopyQuota ?? 2,
      bonusQuota: overrides?.bonusQuota ?? 0,
    },
    { pending: overrides?.pending ?? null },
  );
}

const SAMPLE_PENDING: PendingCopyAction = {
  actionId: "copy-action-sample",
  effectSlug: "darkroom-compare-curtain",
  copyKind: "react",
  sourceApp: "desktop",
  content: "export function DarkroomCompareCurtain() {}",
  paramsSnapshot: { handleStyle: "lens", scrollProgress: 0.63 },
};

describe("Stage 5A real auth & atomic quota flow", () => {
  it("stashes pending copies while logged out and auto-resumes losslessly with consume_copy_quota after login", async () => {
    const guest = createInitialQuotaState();
    const gated = gateCopyRequest(guest, {
      effectSlug: SAMPLE_PENDING.effectSlug,
      copyKind: "react",
      content: SAMPLE_PENDING.content,
      paramsSnapshot: SAMPLE_PENDING.paramsSnapshot,
    });
    expect(gated.kind).toBe("login-required");
    if (gated.kind !== "login-required") throw new Error("expected login gate");
    expect(gated.pending).toMatchObject({
      ...SAMPLE_PENDING,
      actionId: expect.any(String),
    });
    expect(typeof gated.pending.actionId).toBe("string");
    expect(gated.pending.actionId.length).toBeGreaterThan(0);
    expect(gated.pending.actionId).not.toBe(SAMPLE_PENDING.actionId);
    expect(gated.state.pending).toEqual(gated.pending);

    const loggedIn = makeProfileState({ pending: gated.state.pending });
    expect(loggedIn.pending).toEqual(gated.pending);

    const rpc = vi.fn(async () => ({
      data: {
        allowed: true,
        remaining: 1,
        free_remaining: 1,
        bonus_remaining: 0,
        tier: "free",
        reason: "consumed",
      },
      error: null,
    }));
    const writeClipboard = vi.fn(async () => true);
    const guard = createSingleFlightRunner();
    const [first, second] = await Promise.all([
      guard.run("resume", () =>
        executeQuotaCopy(loggedIn, SAMPLE_PENDING, { client: makeClient(rpc), writeClipboard }),
      ),
      guard.run("resume", () =>
        executeQuotaCopy(loggedIn, SAMPLE_PENDING, { client: makeClient(rpc), writeClipboard }),
      ),
    ]);
    expect([first.ran, second.ran].filter(Boolean)).toHaveLength(1);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("consume_copy_quota", {
      p_effect_slug: SAMPLE_PENDING.effectSlug,
      p_copy_kind: "react",
      p_source_app: "desktop",
    });
    expect(writeClipboard).toHaveBeenCalledWith(SAMPLE_PENDING.content);
    const result = first.ran ? first.value : second.ran ? second.value : null;
    expect(result?.outcome).toBe("allowed");
    expect(result?.state.quota).toBe(1);
    expect(result?.state.freeQuota).toBe(1);
    expect(result?.state.bonusQuota).toBe(0);
    expect(result?.state.pending).toBeNull();
    expect(result?.wroteClipboard).toBe(true);
  });

  it("passes through Pro unlimited copy using RPC tier/remaining fields", async () => {
    const state = makeProfileState({ tier: "pro", freeCopyQuota: 0, bonusQuota: 0 });
    const rpc = vi.fn(async () => ({
      data: {
        allowed: true,
        remaining: -1,
        free_remaining: 0,
        bonus_remaining: 0,
        tier: "pro",
        reason: "pro_unlimited",
      },
      error: null,
    }));
    const writeClipboard = vi.fn(async () => true);
    const result = await executeQuotaCopy(state, SAMPLE_PENDING, {
      client: makeClient(rpc),
      writeClipboard,
    });
    expect(result.outcome).toBe("allowed");
    expect(result.state.mode).toBe("Pro");
    expect(result.state.tier).toBe("pro");
    expect(result.state.quota).toBe(0);
    expect(result.wroteClipboard).toBe(true);
    expect(writeClipboard).toHaveBeenCalledWith(SAMPLE_PENDING.content);
    expect(getQuotaBalanceCopy(result.state.mode, result.state.quota)).toBe("Pro · 不限次数");
  });

  it("updates quota to zero and opens the real dual-track exhausted modal on quota_exhausted", async () => {
    const state = makeProfileState({ freeCopyQuota: 1, bonusQuota: 0, pending: SAMPLE_PENDING });
    const rpc = vi.fn(async () => ({
      data: {
        allowed: false,
        remaining: 0,
        free_remaining: 0,
        bonus_remaining: 0,
        tier: "free",
        reason: "quota_exhausted",
      },
      error: null,
    }));
    const writeClipboard = vi.fn(async () => true);
    const result = await executeQuotaCopy(state, SAMPLE_PENDING, {
      client: makeClient(rpc),
      writeClipboard,
    });
    expect(result.outcome).toBe("quota-exhausted");
    expect(result.state.quota).toBe(0);
    expect(result.state.freeQuota).toBe(0);
    expect(result.state.bonusQuota).toBe(0);
    expect(result.state.pending).toBeNull();
    expect(result.wroteClipboard).toBe(false);
    expect(writeClipboard).not.toHaveBeenCalled();

    const onUpgradePro = vi.fn();
    const onOpenPublish = vi.fn();
    const html = renderToStaticMarkup(
      React.createElement(ZeroQuotaDialog, {
        open: true,
        onClose: () => undefined,
        onUpgradePro,
        onOpenPublish,
      }),
    );
    expect(html).toContain('data-testid="zero-quota-dialog"');
    expect(html).toContain('data-testid="zero-upgrade-pro"');
    expect(html).toContain('data-testid="zero-open-publish"');
    expect(html).toContain("Pro 订阅");
    expect(html).toContain("发布组件换次");
    expect(html).toContain("单件 10");
    expect(html).toContain("每个账号每日最多获 15 次");
    expect(html).toContain("每日 0 点重置");
    expect(html).not.toContain("次 / 月");
    expect(html).not.toContain("月 15");
    expect(html).toContain("剩余次数以账号显示为准");
    expect(html).not.toContain(["模拟", "开通"].join(""));
    expect(onUpgradePro).not.toHaveBeenCalled();
    expect(onOpenPublish).not.toHaveBeenCalled();
  });

  it("preserves params/quota and skips clipboard on network/offline failures", async () => {
    const state = makeProfileState({ pending: SAMPLE_PENDING });
    const writeClipboard = vi.fn(async () => true);

    const networkRpc = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const networkResult = await executeQuotaCopy(state, SAMPLE_PENDING, {
      client: makeClient(networkRpc),
      writeClipboard,
    });
    expect(networkResult.outcome).toBe("error");
    expect(networkResult.error?.kind).toBe("offline");
    expect(networkResult.message).toBe(SUPABASE_OFFLINE_MESSAGE);
    expect(networkResult.message).toBe("当前离线或无法连接账号服务，请联网后重试");
    expect(networkResult.state.quota).toBe(state.quota);
    expect(networkResult.state.pending).toEqual(SAMPLE_PENDING);
    expect(networkResult.wroteClipboard).toBe(false);
    expect(writeClipboard).not.toHaveBeenCalled();

    const offlineRpc = vi.fn(async () => ({ data: null, error: null }));
    const offlineResult = await executeQuotaCopy(state, SAMPLE_PENDING, {
      client: makeClient(offlineRpc),
      writeClipboard,
      isOnline: () => false,
    });
    expect(offlineResult.outcome).toBe("error");
    expect(offlineResult.error?.kind).toBe("offline");
    expect(offlineResult.message).toBe(SUPABASE_OFFLINE_MESSAGE);
    expect(offlineRpc).not.toHaveBeenCalled();
    expect(offlineResult.state.quota).toBe(state.quota);
    expect(offlineResult.state.pending).toEqual(SAMPLE_PENDING);
    expect(writeClipboard).not.toHaveBeenCalled();
  });

  it("reports missing Supabase migration for all Postgres/PostgREST error codes without clipboard or decrement", async () => {
    const state = makeProfileState({ pending: SAMPLE_PENDING });
    const writeClipboard = vi.fn(async () => true);
    for (const code of ["42P01", "PGRST205", "PGRST202", "42883"]) {
      const rpc = vi.fn(async () => ({
        data: null,
        error: { code, message: `relation or function missing (${code})` },
      }));
      const result = await executeQuotaCopy(state, SAMPLE_PENDING, {
        client: makeClient(rpc),
        writeClipboard,
      });
      expect(result.outcome).toBe("error");
      expect(result.error?.kind).toBe("migration-missing");
      expect(result.message).toBe(SUPABASE_MIGRATION_MESSAGE);
      expect(result.message).toContain("账号服务尚未就绪");
      expect(result.state.quota).toBe(state.quota);
      expect(result.state.pending).toEqual(SAMPLE_PENDING);
      expect(result.wroteClipboard).toBe(false);
    }
    expect(writeClipboard).not.toHaveBeenCalled();
  });

  it("normalizes missing env config without crashing and returns null clients", async () => {
    expect(resolveSupabaseConfig({})).toBeNull();
    expect(resolveSupabaseConfig({ VITE_SUPABASE_URL: "http://insecure.example" })).toBeNull();
    const config = resolveSupabaseConfig({
      VITE_SUPABASE_URL: "https://bdadzkihfhhcbtfdibkw.supabase.co/",
      VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test_key",
    });
    expect(config).toEqual({
      url: "https://bdadzkihfhhcbtfdibkw.supabase.co",
      origin: "https://bdadzkihfhhcbtfdibkw.supabase.co",
      publishableKey: "sb_publishable_test_key",
    });
    expect(createRendererSupabaseClient({ config: null })).toBeNull();

    const result = await executeQuotaCopy(createInitialQuotaState(), SAMPLE_PENDING, {
      client: null,
      writeClipboard: vi.fn(async () => true),
    });
    expect(result.outcome).toBe("error");
    expect(result.error?.kind).toBe("unconfigured");
    expect(result.message).toBe(SUPABASE_UNCONFIGURED_MESSAGE);
    expect(result.message).toContain("暂时无法登录");
    expect(result.wroteClipboard).toBe(false);
  });

  it("drives real email OTP, password signup confirmation, GitHub PKCE and profile fetch through Supabase client contracts", async () => {
    const signInWithOtp = vi.fn(async () => ({ data: {}, error: null }));
    const verifyOtp = vi.fn(async () => ({
      data: { session: { access_token: "session-token" } },
      error: null,
    }));
    const authClient = { auth: { signInWithOtp, verifyOtp } } as unknown as SupabaseClient;
    const otpSent = await sendEmailOtp(authClient, "  Maker@Example.COM ");
    expect(otpSent.ok).toBe(true);
    expect(signInWithOtp).toHaveBeenCalledWith({
      email: "maker@example.com",
      options: { shouldCreateUser: true },
    });
    const verified = await verifyEmailOtp(authClient, "maker@example.com", "123456");
    expect(verified.ok).toBe(true);
    expect(verifyOtp).toHaveBeenCalledWith({
      email: "maker@example.com",
      token: "123456",
      type: "email",
    });

    const signUp = vi.fn(async () => ({
      data: { user: { id: "new-user" }, session: null },
      error: null,
    }));
    const signupClient = { auth: { signUp } } as unknown as SupabaseClient;
    const signupResult = await signUpWithPassword(signupClient, "new@example.com", "secret1");
    expect(signupResult.ok).toBe(false);
    expect(signupResult.requiresEmailConfirmation).toBe(true);
    expect(signupResult.session ?? null).toBeNull();
    expect(signupResult.message).toContain("验证邮件");

    const calls: string[] = [];
    const signInWithOAuth = vi.fn(async (args: unknown) => {
      calls.push("signInWithOAuth");
      expect(args).toMatchObject({
        provider: "github",
        options: {
          redirectTo: "http://127.0.0.1:4321/auth/callback?nonce=n",
          skipBrowserRedirect: true,
        },
      });
      return {
        data: { url: "https://bdadzkihfhhcbtfdibkw.supabase.co/auth/v1/authorize?provider=github" },
        error: null,
      };
    });
    const exchangeCodeForSession = vi.fn(async (code: string) => {
      calls.push(`exchange:${code}`);
      return { data: { session: { access_token: "github-session" } }, error: null };
    });
    const githubClient = {
      auth: { signInWithOAuth, exchangeCodeForSession },
    } as unknown as SupabaseClient;
    const bridge = {
      startOAuth: vi.fn(async () => {
        calls.push("start");
        return { redirectUrl: "http://127.0.0.1:4321/auth/callback?nonce=n" };
      }),
      openExternalUrl: vi.fn(async (url: string) => {
        calls.push(`open:${url}`);
      }),
      waitOAuthCallback: vi.fn(async () => {
        calls.push("wait");
        return { code: "oauth-code-1" };
      }),
      cancelOAuth: vi.fn(async () => {
        calls.push("cancel");
      }),
    };
    const githubResult = await signInWithGitHub(githubClient, bridge);
    expect(githubResult.ok).toBe(true);
    expect(calls[0]).toBe("start");
    expect(calls[1]).toBe("signInWithOAuth");
    expect(calls[2]).toContain("open:https://bdadzkihfhhcbtfdibkw.supabase.co/auth/v1/authorize");
    expect(calls[3]).toBe("wait");
    expect(calls[4]).toBe("exchange:oauth-code-1");

    const maybeSingle = vi.fn(async () => ({
      data: {
        id: "user-1",
        email: "maker@example.com",
        display_name: "Maker",
        tier: "pro",
        free_copy_quota: 4,
        bonus_quota: 1,
      },
      error: null,
    }));
    const eq = vi.fn(() => ({ maybeSingle }));
    const select = vi.fn(() => ({ eq }));
    const from = vi.fn(() => ({ select }));
    const profileClient = { from } as unknown as SupabaseClient;
    const profile = await fetchAccountProfile(profileClient, "user-1");
    expect(profile.ok).toBe(true);
    if (profile.ok) {
      expect(profile.profile).toMatchObject({
        id: "user-1",
        email: "maker@example.com",
        displayName: "Maker",
        tier: "pro",
        freeCopyQuota: 4,
        bonusQuota: 1,
      });
    }
    expect(from).toHaveBeenCalledWith("profiles");
    expect(select).toHaveBeenCalledWith(
      "id, email, display_name, tier, free_copy_quota, bonus_quota, purchased_quota, pro_expires_at",
    );
  });

  it("submits community effects through the submit_community_effect RPC with declaration and source fields", async () => {
    const rpc = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({
      data: {
        ok: true,
        id: "effect-row-1",
        slug: "optical-prism-card-abc",
        status: "published",
        reviewFlags: ["DISCLOSED_SOURCE", "NOT_A_FLAG"],
      },
      error: null,
    }));
    const from = vi.fn();
    const client = { rpc, from } as unknown as SupabaseClient;
    const result = await submitCommunityEffect(client, {
      userId: "user-1",
      effectId: "optical-prism-card",
      name: "  Optical Prism Card  ",
      summary: "  Glass prism hover card  ",
      tags: ["prism"],
      params: { tilt: 8 },
      accentHex: "#71cfb7",
      category: "card",
      rightsDeclared: true,
      sourceKind: "remix",
      sourceRef: "component:glass-card-01",
      sourceCredit: "Glass UI OSS (MIT)",
      coverSha256: "sha256-cover",
      coverPhash: "phash-cover",
    });
    expect(from).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledTimes(1);
    const [rpcName, args] = rpc.mock.calls[0] ?? ["", {}];
    expect(rpcName).toBe("submit_community_effect");
    expect(args).toMatchObject({
      p_title: "Optical Prism Card",
      p_category: "card",
      p_summary: "Glass prism hover card",
      p_rights_declared: true,
      p_source_kind: "remix",
      p_source_ref: "component:glass-card-01",
      p_source_credit: "Glass UI OSS (MIT)",
      p_cover_sha256: "sha256-cover",
      p_cover_phash: "phash-cover",
    });
    expect(Object.keys(args).sort()).toEqual(
      [
        "p_category",
        "p_code_tsx",
        "p_cover_phash",
        "p_cover_sha256",
        "p_prompt_template",
        "p_rights_declared",
        "p_slug",
        "p_source_credit",
        "p_source_kind",
        "p_source_ref",
        "p_summary",
        "p_title",
      ].sort(),
    );
    expect(args).not.toHaveProperty("user_id");
    expect(args).not.toHaveProperty("author_user_id");
    expect(args).not.toHaveProperty("p_user_id");
    expect(typeof args.p_slug).toBe("string");
    expect((args.p_slug as string).length).toBeLessThanOrEqual(120);
    expect(typeof args.p_code_tsx).toBe("string");
    expect((args.p_code_tsx as string).length).toBeGreaterThan(0);
    expect(typeof args.p_prompt_template).toBe("string");
    expect((args.p_prompt_template as string).length).toBeGreaterThan(0);
    expect(result).toEqual({
      ok: true,
      id: "effect-row-1",
      slug: "optical-prism-card-abc",
      status: "published",
      reviewFlags: ["DISCLOSED_SOURCE"],
    });
  });

  it("pins the verified Authorization header on submit, update, and list requests when accessToken is provided", async () => {
    const headers: Array<{ request: string; name: string; value: string }> = [];
    const createBuilder = <T>(request: string, result: T) => {
      const builder = {
        setHeader(name: string, value: string) {
          headers.push({ request, name, value });
          return builder;
        },
        // biome-ignore lint/suspicious/noThenProperty: mimics a PostgREST thenable query builder for await
        then<TResult1 = T, TResult2 = never>(
          onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null,
          onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
        ) {
          return Promise.resolve(result).then(onfulfilled ?? undefined, onrejected ?? undefined);
        },
      };
      return builder;
    };
    const rpc = vi.fn((name: string) =>
      createBuilder(
        name,
        name === "submit_community_effect"
          ? {
              data: {
                ok: true,
                id: "effect-pinned",
                slug: "pinned",
                status: "published",
                reviewFlags: [],
              },
              error: null,
            }
          : {
              data: {
                ok: true,
                id: "own",
                status: "draft",
                title: "T",
                category: "nav",
                summary: "",
              },
              error: null,
            },
      ),
    );
    const from = vi.fn(() => ({
      select: () => ({
        eq: () => ({
          order: () => createBuilder("community_effects_list", { data: [], error: null }),
        }),
      }),
    }));
    const client = { rpc, from } as unknown as SupabaseClient;
    const submitted = await submitCommunityEffect(
      client,
      {
        userId: "user-1",
        effectId: "optical-prism-card",
        name: "Pinned",
        summary: "",
        tags: [],
        category: "text",
        rightsDeclared: true,
      },
      { accessToken: "verified-token-a" },
    );
    expect(submitted.ok).toBe(true);
    const updated = await updateMyCommunityEffect(
      client,
      { effectId: "own", title: "T", category: "nav", summary: "" },
      { accessToken: "verified-token-a" },
    );
    expect(updated.ok).toBe(true);
    const listed = await listMyCommunityEffects(client, "user-1", {
      accessToken: "verified-token-a",
    });
    expect(listed).toEqual({ ok: true, effects: [] });
    expect(headers).toEqual([
      {
        request: "submit_community_effect",
        name: "Authorization",
        value: "Bearer verified-token-a",
      },
      {
        request: "update_my_community_effect",
        name: "Authorization",
        value: "Bearer verified-token-a",
      },
      {
        request: "community_effects_list",
        name: "Authorization",
        value: "Bearer verified-token-a",
      },
    ]);
  });

  it("pins the verified Authorization header on consume_copy_quota and fails closed on empty or mismatched identity", async () => {
    const state = makeProfileState({ pending: SAMPLE_PENDING });
    const headers: Array<{ name: string; value: string }> = [];
    const createBuilder = <T>(result: T) => {
      const builder = {
        setHeader(name: string, value: string) {
          headers.push({ name, value });
          return builder;
        },
        // biome-ignore lint/suspicious/noThenProperty: mimics a PostgREST thenable query builder for await
        then<TResult1 = T, TResult2 = never>(
          onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null,
          onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
        ) {
          return Promise.resolve(result).then(onfulfilled ?? undefined, onrejected ?? undefined);
        },
      };
      return builder;
    };
    const rpc = vi.fn(() =>
      createBuilder({
        data: {
          allowed: true,
          remaining: 1,
          free_remaining: 1,
          bonus_remaining: 0,
          tier: "free",
          reason: "consumed",
        },
        error: null,
      }),
    );
    const clipboard = vi.fn(async () => true);
    const result = await executeQuotaCopy(state, SAMPLE_PENDING, {
      client: { rpc: rpc as unknown as SupabaseRpcLike["rpc"] },
      writeClipboard: clipboard,
      accessToken: "verified-token-c",
      verifyIdentity: () => true,
    });
    expect(result.outcome).toBe("allowed");
    expect(result.wroteClipboard).toBe(true);
    expect(clipboard).toHaveBeenCalledWith(SAMPLE_PENDING.content);
    expect(headers).toEqual([{ name: "Authorization", value: "Bearer verified-token-c" }]);

    const emptyClipboard = vi.fn(async () => true);
    const emptyRpc = vi.fn(async () => ({ data: null, error: null }));
    const emptyResult = await executeQuotaCopy(state, SAMPLE_PENDING, {
      client: makeClient(emptyRpc),
      writeClipboard: emptyClipboard,
      accessToken: "   ",
      verifyIdentity: () => true,
    });
    expect(emptyResult.outcome).toBe("auth-required");
    expect(emptyResult.wroteClipboard).toBe(false);
    expect(emptyRpc).not.toHaveBeenCalled();
    expect(emptyClipboard).not.toHaveBeenCalled();

    const mismatchClipboard = vi.fn(async () => true);
    let verifyCalls = 0;
    const mismatchResult = await executeQuotaCopy(state, SAMPLE_PENDING, {
      client: makeClient(rpc as unknown as SupabaseRpcLike["rpc"]),
      writeClipboard: mismatchClipboard,
      accessToken: "verified-token-c",
      verifyIdentity: () => {
        verifyCalls += 1;
        return verifyCalls === 1;
      },
    });
    expect(mismatchResult.outcome).toBe("identity-changed");
    expect(mismatchResult.wroteClipboard).toBe(false);
    expect(mismatchResult.state.pending).toBeNull();
    expect(mismatchClipboard).not.toHaveBeenCalled();
  });

  it("preserves a pending GitHub PKCE verifier across a local stale-session signOut so retry exchange succeeds", async () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: async (key: string) => store.get(key) ?? null,
      setItem: async (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: async (key: string) => {
        store.delete(key);
      },
    };
    let tokenRequests = 0;
    const fetchStub = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/token")) {
        tokenRequests += 1;
        return new Response(
          JSON.stringify({
            access_token: "c-token",
            token_type: "bearer",
            expires_in: 3600,
            refresh_token: "c-refresh",
            user: {
              id: "user-c",
              aud: "authenticated",
              role: "authenticated",
              email: "c@example.com",
              app_metadata: {},
              user_metadata: {},
              created_at: "2026-12-19T00:00:00.000Z",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    const client = createRendererSupabaseClient({
      config: {
        url: "https://test.supabase.co",
        origin: "https://test.supabase.co",
        publishableKey: "sb_publishable_test",
      },
      storage,
      fetch: fetchStub,
    });
    expect(client).not.toBeNull();
    if (!client) throw new Error("expected client");
    const oauth = await client.auth.signInWithOAuth({
      provider: "github",
      options: { redirectTo: "http://127.0.0.1:4321/auth/callback", skipBrowserRedirect: true },
    });
    expect(oauth.error).toBeNull();
    const flowId = (oauth.data as { flowId?: string }).flowId;
    expect([...store.keys()].some((key) => key.includes("code-verifier"))).toBe(true);

    await client.auth.signOut({ scope: "local" });
    expect([...store.keys()].some((key) => key.includes("code-verifier"))).toBe(true);

    const exchanged = await client.auth.exchangeCodeForSession(
      "oauth-code-c",
      flowId ? { flowId } : undefined,
    );
    expect(exchanged.error).toBeNull();
    expect(tokenRequests).toBe(1);
    expect(exchanged.data.session?.access_token).toBe("c-token");
  });

  it("rejects missing or false rights declaration before RPC with Chinese INVALID_INPUT", async () => {
    for (const rightsDeclared of [undefined, false, "true" as never]) {
      const rpc = vi.fn();
      const result = await submitCommunityEffect({ rpc } as unknown as SupabaseClient, {
        userId: "user-1",
        effectId: "optical-prism-card",
        name: "Undeclared Card",
        summary: "Undeclared summary",
        tags: [],
        category: "text",
        ...(rightsDeclared === undefined ? {} : { rightsDeclared }),
      });
      expect(rpc).not.toHaveBeenCalled();
      expect(result).toEqual({
        ok: false,
        code: PublishRejectCode.INVALID_INPUT,
        message: PUBLISH_REJECT_MESSAGES.INVALID_INPUT,
        error: {
          kind: "rejected",
          code: PublishRejectCode.INVALID_INPUT,
          message: PUBLISH_REJECT_MESSAGES.INVALID_INPUT,
        },
      });
      expect(!result.ok ? result.message : "").toMatch(/[\u4e00-\u9fff]/);
    }
  });

  it("accepts JSON-string pending responses with explicit declaration and review flags", async () => {
    const rpc = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({
      data: JSON.stringify({
        ok: true,
        id: "effect-row-2",
        slug: "legacy-card-xyz",
        status: "pending",
        reviewFlags: ["NEW_ACCOUNT", "KEYWORD_FLAG", "NOT_A_FLAG"],
      }),
      error: null,
    }));
    const client = { rpc } as unknown as SupabaseClient;
    const result = await submitCommunityEffect(client, {
      userId: "user-1",
      effectId: "optical-prism-card",
      name: "Legacy Card",
      summary: "Legacy summary",
      tags: [],
      category: "text",
      rightsDeclared: true,
    });
    const args = rpc.mock.calls[0]?.[1] ?? {};
    expect(args).toMatchObject({
      p_title: "Legacy Card",
      p_category: "text",
      p_summary: "Legacy summary",
      p_rights_declared: true,
      p_source_kind: "original",
      p_source_ref: "",
      p_source_credit: "",
      p_cover_sha256: null,
      p_cover_phash: null,
    });
    expect(result).toEqual({
      ok: true,
      id: "effect-row-2",
      slug: "legacy-card-xyz",
      status: "pending",
      reviewFlags: ["NEW_ACCOUNT", "KEYWORD_FLAG"],
    });
    expect(PUBLISH_PENDING_NOTICE).toBe("已提交人工审核，审核通过后公开，结果见通知");
  });

  it("rejects blank remix provenance before RPC and trims source metadata consistently", async () => {
    for (const sourceRef of [undefined, "", "   \n\t "]) {
      const rpc = vi.fn();
      const result = await submitCommunityEffect({ rpc } as unknown as SupabaseClient, {
        userId: "user-1",
        name: "Remix Card",
        summary: "Remix summary",
        tags: [],
        category: "card",
        rightsDeclared: true,
        sourceKind: "remix",
        ...(sourceRef === undefined ? {} : { sourceRef }),
      });
      expect(rpc).not.toHaveBeenCalled();
      expect(result).toEqual({
        ok: false,
        code: PublishRejectCode.REMIX_SOURCE_REQUIRED,
        message: PUBLISH_REJECT_MESSAGES.REMIX_SOURCE_REQUIRED,
        error: {
          kind: "rejected",
          code: PublishRejectCode.REMIX_SOURCE_REQUIRED,
          message: PUBLISH_REJECT_MESSAGES.REMIX_SOURCE_REQUIRED,
        },
      });
    }
    const rpc = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({
      data: { ok: true, id: "remix-id", slug: "remix-card", status: "published", reviewFlags: [] },
      error: null,
    }));
    const accepted = await submitCommunityEffect({ rpc } as unknown as SupabaseClient, {
      userId: "user-1",
      name: "Remix Card",
      summary: "Remix summary",
      tags: [],
      category: "card",
      rightsDeclared: true,
      sourceKind: "remix",
      sourceRef: "  component:glass-card-01  ",
      sourceCredit: "  Glass UI OSS (MIT)  ",
    });
    expect(accepted.ok).toBe(true);
    expect(rpc.mock.calls[0]?.[1]).toMatchObject({
      p_source_kind: "remix",
      p_source_ref: "component:glass-card-01",
      p_source_credit: "Glass UI OSS (MIT)",
    });
  });

  it("rejects missing or non-whitelisted publish categories before RPC and accepts all seven categories", async () => {
    for (const category of [undefined, "", "micro-interaction", "data-display"] as const) {
      const rpc = vi.fn();
      const result = await submitCommunityEffect({ rpc } as unknown as SupabaseClient, {
        userId: "user-1",
        name: "Category Card",
        summary: "Category summary",
        tags: [],
        category: category as never,
        rightsDeclared: true,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(PublishRejectCode.INVALID_INPUT);
        expect(result.message).toBe(PUBLISH_INVALID_CATEGORY_MESSAGE);
        expect(result.message).toBe(
          "请选择有效分类（按钮、文字、数字与进度、卡片、导航、反馈与控件、背景与画面）。",
        );
        expect(result.error).toEqual({
          kind: "rejected",
          code: PublishRejectCode.INVALID_INPUT,
          message: PUBLISH_INVALID_CATEGORY_MESSAGE,
        });
      }
      expect(rpc).not.toHaveBeenCalled();
    }
    for (const category of PUBLISH_CATEGORIES) {
      const rpc = vi.fn(
        async (
          _name: string,
          _args: Record<string, unknown>,
        ): Promise<{
          data: unknown;
          error: unknown;
        }> => ({
          data: {
            ok: true,
            id: "cat-id",
            slug: "category-card",
            status: "pending",
            reviewFlags: [],
          },
          error: null,
        }),
      );
      const result = await submitCommunityEffect({ rpc } as unknown as SupabaseClient, {
        userId: "user-1",
        name: "Category Card",
        summary: "Category summary",
        tags: [],
        category,
        rightsDeclared: true,
      });
      expect(result.ok).toBe(true);
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(rpc.mock.calls[0]?.[1]?.p_category).toBe(category);
    }
  });

  it("accepts explicit codeTsx with optional promptTemplate, defaults blank to empty string, and never falls back to old generation", async () => {
    const baseInput = {
      userId: "user-1",
      name: "Workshop Card",
      summary: "Workshop summary",
      tags: [],
      category: "card" as const,
      rightsDeclared: true,
    };
    const explicitCode = "export function WorkshopCard() { return <div />; }";
    const rpc = vi.fn(
      async (
        _name: string,
        _args: Record<string, unknown>,
      ): Promise<{
        data: unknown;
        error: unknown;
      }> => ({
        data: {
          ok: true,
          id: "explicit-id",
          slug: "workshop-card",
          status: "pending",
          reviewFlags: ["KEYWORD_FLAG"],
        },
        error: null,
      }),
    );
    const client = { rpc } as unknown as SupabaseClient;
    const variants = [
      baseInput,
      {
        ...baseInput,
        effectId: "optical-prism-card",
        params: { tilt: 12 },
        accentHex: "#ffffff",
      },
    ];
    for (const variant of variants) {
      for (const promptTemplate of [undefined, "", "   "] as const) {
        rpc.mockClear();
        const result = await submitCommunityEffect(client, {
          ...variant,
          codeTsx: explicitCode,
          ...(promptTemplate !== undefined ? { promptTemplate } : {}),
        });
        expect(result.ok).toBe(true);
        expect(rpc).toHaveBeenCalledTimes(1);
        const args = rpc.mock.calls[0]?.[1] ?? {};
        expect(args.p_code_tsx).toBe(explicitCode);
        expect(args.p_prompt_template).toBe("");
        expect(args.p_code_tsx).not.toBe(
          buildReactSnippet("optical-prism-card", { tilt: 12 }, { vaultAccentHex: "#ffffff" }),
        );
        expect(args.p_prompt_template).not.toBe(
          buildAiPrompt("optical-prism-card", { tilt: 12 }, { vaultAccentHex: "#ffffff" }),
        );
      }
    }

    const rawExplicitCode = "  export function WorkshopCard() { return <div />; }  ";
    const rawExplicitPrompt = "  Workshop-only prompt snapshot\n  ";
    rpc.mockClear();
    const rawResult = await submitCommunityEffect(client, {
      ...baseInput,
      effectId: "optical-prism-card",
      params: { tilt: 99 },
      accentHex: "#ffffff",
      codeTsx: rawExplicitCode,
      promptTemplate: rawExplicitPrompt,
    });
    expect(rawResult.ok).toBe(true);
    const rawArgs = rpc.mock.calls[0]?.[1] ?? {};
    expect(rawArgs.p_code_tsx).toBe(rawExplicitCode);
    expect(rawArgs.p_prompt_template).toBe(rawExplicitPrompt);
    expect(rawArgs.p_code_tsx).not.toBe(
      buildReactSnippet("optical-prism-card", { tilt: 99 }, { vaultAccentHex: "#ffffff" }),
    );
    expect(rawArgs.p_prompt_template).not.toBe(
      buildAiPrompt("optical-prism-card", { tilt: 99 }, { vaultAccentHex: "#ffffff" }),
    );

    // Same explicit code with different/empty prompts still calls RPC; dedupe is decided by backend code_norm_sha256.
    rpc.mockClear();
    await submitCommunityEffect(client, {
      ...baseInput,
      codeTsx: explicitCode,
      promptTemplate: "prompt A",
    });
    await submitCommunityEffect(client, {
      ...baseInput,
      codeTsx: explicitCode,
      promptTemplate: "prompt B",
    });
    await submitCommunityEffect(client, {
      ...baseInput,
      codeTsx: explicitCode,
      promptTemplate: "   ",
    });
    expect(rpc).toHaveBeenCalledTimes(3);
    expect(rpc.mock.calls.map((call) => call[1]?.p_code_tsx)).toEqual([
      explicitCode,
      explicitCode,
      explicitCode,
    ]);
    expect(rpc.mock.calls.map((call) => call[1]?.p_prompt_template)).toEqual([
      "prompt A",
      "prompt B",
      "",
    ]);
  });

  it("rejects blank explicit codeTsx before RPC with the empty-code guidance", async () => {
    const baseInput = {
      userId: "user-1",
      name: "Workshop Card",
      summary: "Workshop summary",
      tags: [],
      category: "card" as const,
      rightsDeclared: true,
    };
    for (const variant of [
      baseInput,
      { ...baseInput, effectId: "optical-prism-card", params: { tilt: 12 } },
    ]) {
      for (const codeTsx of ["", "   \n\t "]) {
        for (const promptTemplate of [undefined, "custom prompt"]) {
          const rpc = vi.fn();
          const result = await submitCommunityEffect({ rpc } as unknown as SupabaseClient, {
            ...variant,
            codeTsx,
            ...(promptTemplate !== undefined ? { promptTemplate } : {}),
          });
          expect(result.ok).toBe(false);
          expect(rpc).not.toHaveBeenCalled();
          if (!result.ok) {
            expect(result.code).toBe(PublishRejectCode.INVALID_INPUT);
            expect(result.message).toBe(PUBLISH_EMPTY_CODE_MESSAGE);
            expect(result.message).toBe("请填写组件源码。");
            expect(result.error).toEqual({
              kind: "rejected",
              code: PublishRejectCode.INVALID_INPUT,
              message: PUBLISH_EMPTY_CODE_MESSAGE,
            });
          }
        }
      }
    }
  });

  it("validates title 1–120 and summary 0–2000 by Unicode code points without silent truncation", async () => {
    const rpc = vi.fn(
      async (
        _name: string,
        _args: Record<string, unknown>,
      ): Promise<{
        data: unknown;
        error: unknown;
      }> => ({
        data: {
          ok: true,
          id: "bounded-id",
          slug: "bounded-card",
          status: "pending",
          reviewFlags: [],
        },
        error: null,
      }),
    );
    const client = { rpc } as unknown as SupabaseClient;
    const base = {
      userId: "user-1",
      effectId: "optical-prism-card",
      name: "Bounded Card",
      summary: "Summary",
      tags: [],
      category: "card" as const,
      rightsDeclared: true,
    };

    const title120 = "😀".repeat(120);
    expect(title120.length).toBe(240);
    const titleAccepted = await submitCommunityEffect(client, {
      ...base,
      name: `  ${title120}  `,
      summary: "  😀简介混排  ",
    });
    expect(titleAccepted.ok).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(1);
    let args = rpc.mock.calls[0]?.[1] ?? {};
    expect(args.p_title).toBe(title120);
    expect([...(args.p_title as string)]).toHaveLength(120);
    expect(args.p_summary).toBe("😀简介混排");

    const mixedTitle = "组件😀".repeat(40);
    expect([...mixedTitle]).toHaveLength(120);
    expect(mixedTitle.length).toBe(160);
    const mixedAccepted = await submitCommunityEffect(client, {
      ...base,
      name: mixedTitle,
      summary: "",
    });
    expect(mixedAccepted.ok).toBe(true);
    args = rpc.mock.calls[1]?.[1] ?? {};
    expect(args.p_title).toBe(mixedTitle);
    expect(args.p_summary).toBe("");

    const whitespaceSummary = await submitCommunityEffect(client, {
      ...base,
      summary: "   ",
    });
    expect(whitespaceSummary.ok).toBe(true);
    expect(rpc.mock.calls[2]?.[1]?.p_summary).toBe("");

    const summary2000 = "😀".repeat(2000);
    expect([...summary2000]).toHaveLength(2000);
    expect(summary2000.length).toBe(4000);
    const summaryAccepted = await submitCommunityEffect(client, {
      ...base,
      summary: `  ${summary2000}  `,
    });
    expect(summaryAccepted.ok).toBe(true);
    args = rpc.mock.calls[3]?.[1] ?? {};
    expect(args.p_summary).toBe(summary2000);
    expect([...(args.p_summary as string)]).toHaveLength(2000);

    const mixedSummary2000 = "简😀".repeat(1000);
    expect([...mixedSummary2000]).toHaveLength(2000);
    const mixedSummaryAccepted = await submitCommunityEffect(client, {
      ...base,
      summary: mixedSummary2000,
    });
    expect(mixedSummaryAccepted.ok).toBe(true);
    expect(rpc.mock.calls[4]?.[1]?.p_summary).toBe(mixedSummary2000);

    for (const invalidTitle of ["", "   ", "😀".repeat(121), `${"组件😀".repeat(40)}x`]) {
      const blockedRpc = vi.fn();
      const result = await submitCommunityEffect({ rpc: blockedRpc } as unknown as SupabaseClient, {
        ...base,
        name: invalidTitle,
      });
      expect(result).toEqual({
        ok: false,
        code: PublishRejectCode.INVALID_INPUT,
        message: PUBLISH_INVALID_TITLE_MESSAGE,
        error: {
          kind: "rejected",
          code: PublishRejectCode.INVALID_INPUT,
          message: PUBLISH_INVALID_TITLE_MESSAGE,
        },
      });
      expect(result).not.toHaveProperty("status");
      expect(blockedRpc).not.toHaveBeenCalled();
    }

    for (const invalidSummary of ["😀".repeat(2001), `${"简😀".repeat(1000)}x`]) {
      const blockedRpc = vi.fn();
      const result = await submitCommunityEffect({ rpc: blockedRpc } as unknown as SupabaseClient, {
        ...base,
        summary: invalidSummary,
      });
      expect(result).toEqual({
        ok: false,
        code: PublishRejectCode.INVALID_INPUT,
        message: PUBLISH_INVALID_SUMMARY_MESSAGE,
        error: {
          kind: "rejected",
          code: PublishRejectCode.INVALID_INPUT,
          message: PUBLISH_INVALID_SUMMARY_MESSAGE,
        },
      });
      expect(blockedRpc).not.toHaveBeenCalled();
    }
  });

  it("strictly accepts only published or pending status and returns INVALID_RESPONSE without retry", async () => {
    const base = {
      userId: "user-1",
      name: "Status Card",
      summary: "Status summary",
      tags: [],
      category: "card" as const,
      rightsDeclared: true,
    };
    for (const status of ["published", "pending"] as const) {
      const rpc = vi.fn(
        async (
          _name: string,
          _args: Record<string, unknown>,
        ): Promise<{
          data: unknown;
          error: unknown;
        }> => ({
          data: {
            ok: true,
            id: "status-id",
            slug: "status-card",
            status,
            reviewFlags: status === "pending" ? ["NEW_ACCOUNT"] : [],
          },
          error: null,
        }),
      );
      const result = await submitCommunityEffect({ rpc } as unknown as SupabaseClient, base);
      expect(result).toEqual({
        ok: true,
        id: "status-id",
        slug: "status-card",
        status,
        reviewFlags: status === "pending" ? ["NEW_ACCOUNT"] : [],
      });
      expect(rpc).toHaveBeenCalledTimes(1);
    }

    for (const status of [
      undefined,
      null,
      "",
      "   ",
      "draft",
      "approved",
      "PUBLISHED",
      "pending ",
    ]) {
      const rpc = vi.fn(
        async (
          _name: string,
          _args: Record<string, unknown>,
        ): Promise<{
          data: unknown;
          error: unknown;
        }> => ({
          data: {
            ok: true,
            id: "bad-id",
            slug: "bad-card",
            status,
            reviewFlags: ["NEW_ACCOUNT"],
          },
          error: null,
        }),
      );
      const result = await submitCommunityEffect({ rpc } as unknown as SupabaseClient, base);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(PublishRejectCode.INVALID_RESPONSE);
        expect(result.message).toBe("发布返回状态异常，请检查投稿记录后再试。");
        expect(result.error).toEqual({
          kind: "rejected",
          code: PublishRejectCode.INVALID_RESPONSE,
          message: "发布返回状态异常，请检查投稿记录后再试。",
        });
        expect(result).not.toHaveProperty("status");
        expect(result).not.toHaveProperty("id");
        expect(result).not.toHaveProperty("slug");
        expect(result).not.toHaveProperty("reviewFlags");
      }
      expect(rpc).toHaveBeenCalledTimes(1);
    }
  });

  it("keeps generated snippet/prompt fallback for legacy effects and lets explicit prompt override only the prompt", async () => {
    const rpc = vi.fn(
      async (
        _name: string,
        _args: Record<string, unknown>,
      ): Promise<{
        data: unknown;
        error: unknown;
      }> => ({
        data: {
          ok: true,
          id: "legacy-id",
          slug: "legacy-card",
          status: "pending",
          reviewFlags: [],
        },
        error: null,
      }),
    );
    const params = { tilt: 14 };
    await submitCommunityEffect({ rpc } as unknown as SupabaseClient, {
      userId: "user-1",
      effectId: "optical-prism-card",
      name: "Legacy Generated",
      summary: "Summary",
      tags: [],
      category: "button",
      params,
      accentHex: "#71cfb7",
      rightsDeclared: true,
    });
    const firstArgs = rpc.mock.calls[0]?.[1] ?? {};
    expect(firstArgs.p_code_tsx).toBe(
      buildReactSnippet("optical-prism-card", params, { vaultAccentHex: "#71cfb7" }),
    );
    expect(firstArgs.p_prompt_template).toBe(
      buildAiPrompt("optical-prism-card", params, { vaultAccentHex: "#71cfb7" }),
    );

    await submitCommunityEffect({ rpc } as unknown as SupabaseClient, {
      userId: "user-1",
      effectId: "optical-prism-card",
      name: "Prompt Override",
      summary: "Summary",
      tags: [],
      category: "button",
      params,
      accentHex: "#71cfb7",
      rightsDeclared: true,
      promptTemplate: "  explicit prompt override  ",
    });
    const secondArgs = rpc.mock.calls[1]?.[1] ?? {};
    expect(secondArgs.p_prompt_template).toBe("  explicit prompt override  ");
    expect(secondArgs.p_code_tsx).toBe(
      buildReactSnippet("optical-prism-card", params, { vaultAccentHex: "#71cfb7" }),
    );

    await submitCommunityEffect({ rpc } as unknown as SupabaseClient, {
      userId: "user-1",
      effectId: "optical-prism-card",
      name: "Blank Prompt Fallback",
      summary: "Summary",
      tags: [],
      category: "button",
      params,
      accentHex: "#71cfb7",
      rightsDeclared: true,
      promptTemplate: "   ",
    });
    const thirdArgs = rpc.mock.calls[2]?.[1] ?? {};
    expect(thirdArgs.p_prompt_template).toBe(
      buildAiPrompt("optical-prism-card", params, { vaultAccentHex: "#71cfb7" }),
    );
  });

  it("maps submit_community_effect rejection payloads to reject codes and Chinese guidance", async () => {
    for (const code of PUBLISH_REJECT_CODES) {
      const rpc = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({
        data: { ok: false, code },
        error: null,
      }));
      const result = await submitCommunityEffect({ rpc } as unknown as SupabaseClient, {
        userId: "user-1",
        name: "Rejected Card",
        summary: "Rejected summary",
        tags: [],
        category: "button",
        rightsDeclared: true,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(code);
        expect(result.error).toEqual({
          kind: "rejected",
          code,
          message: PUBLISH_REJECT_MESSAGES[code],
        });
        expect(result.message).toBe(PUBLISH_REJECT_MESSAGES[code]);
        expect(result.message.length).toBeGreaterThan(0);
      }
    }
    expect(PUBLISH_REJECT_MESSAGES.DECLARATION_REQUIRED).toBe(
      "发布前请确认原创或授权声明（不含付费库源码、保留第三方 OSS 署名）。",
    );
    expect(PUBLISH_REJECT_MESSAGES.REMIX_SOURCE_REQUIRED).toBe("改编作品请填写来源组件或出处。");
    expect(PUBLISH_REJECT_MESSAGES.DAILY_LIMIT).toContain("每日 0 点（北京时间）重置");
    expect(PUBLISH_REJECT_MESSAGES.ACCOUNT_SUSPENDED.length).toBeGreaterThan(0);
    for (const code of [
      "G0_OFFICIAL_SOURCE",
      "G0_OFFICIAL_TEMPLATE",
      "G0_OFFICIAL_COVER",
      "G0_OFFICIAL_SAMPLE",
      "G0_BLACKLIST",
      "G0_DUPLICATE_SITE",
      "G0_SAME_AUTHOR_DUPLICATE",
    ] as const) {
      expect(PUBLISH_REJECT_MESSAGES[code].length).toBeGreaterThan(0);
    }
  });

  it("keeps backend rejection messages, payload metadata and unknown-code fallback", async () => {
    const conflictRpc = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({
      data: JSON.stringify({
        ok: false,
        code: "SLUG_CONFLICT",
        message: "slug already exists, please retry",
        id: "existing-id",
        slug: "optical-prism-card-abc",
        status: "pending",
      }),
      error: null,
    }));
    const conflict = await submitCommunityEffect(
      { rpc: conflictRpc } as unknown as SupabaseClient,
      {
        userId: "user-1",
        name: "Conflict Card",
        summary: "Conflict summary",
        tags: [],
        category: "surface",
        rightsDeclared: true,
      },
    );
    expect(conflict).toMatchObject({
      ok: false,
      code: PublishRejectCode.SLUG_CONFLICT,
      message: "slug already exists, please retry",
      id: "existing-id",
      slug: "optical-prism-card-abc",
      status: "pending",
      error: {
        kind: "rejected",
        code: "SLUG_CONFLICT",
        message: "slug already exists, please retry",
      },
    });

    const unknownRpc = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({
      data: { ok: false, code: "FUTURE_REJECT_CODE" },
      error: null,
    }));
    const unknown = await submitCommunityEffect({ rpc: unknownRpc } as unknown as SupabaseClient, {
      userId: "user-1",
      name: "Unknown Reject Card",
      summary: "Unknown summary",
      tags: [],
      category: "nav",
      rightsDeclared: true,
    });
    expect(unknown).toMatchObject({
      ok: false,
      code: "UNKNOWN",
      message: PUBLISH_REJECT_MESSAGES.UNKNOWN,
      error: {
        kind: "rejected",
        code: "UNKNOWN",
        message: PUBLISH_REJECT_MESSAGES.UNKNOWN,
      },
    });
  });

  it("normalizes submit RPC transport errors, missing migrations, malformed payloads and unconfigured clients", async () => {
    for (const code of ["PGRST202", "42883"]) {
      const rpc = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({
        data: null,
        error: {
          code,
          message: `Could not find the function public.submit_community_effect (${code})`,
        },
      }));
      const result = await submitCommunityEffect({ rpc } as unknown as SupabaseClient, {
        userId: "user-1",
        name: "Migration Card",
        summary: "Needs migration",
        tags: [],
        category: "feedback",
        rightsDeclared: true,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(code);
        expect(result.error).toMatchObject({ kind: "migration-missing", code });
        expect(result.error.message).toBe(COMMUNITY_MODERATION_MIGRATION_MESSAGE);
        expect(result.message).toContain("升级");
        expect(result.message).toContain("迁移");
      }
    }

    const throwingRpc = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const offline = await submitCommunityEffect({ rpc: throwingRpc } as unknown as SupabaseClient, {
      userId: "user-1",
      name: "Offline Card",
      summary: "Offline summary",
      tags: [],
      category: "number",
      rightsDeclared: true,
    });
    expect(offline.ok).toBe(false);
    if (!offline.ok) {
      expect(offline.error.kind).toBe("offline");
      expect(offline.error.message).toBe(SUPABASE_OFFLINE_MESSAGE);
      expect(offline.code).toBe("SUPABASE_OFFLINE");
    }

    const malformedRpc = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({
      data: "not-json",
      error: null,
    }));
    const malformed = await submitCommunityEffect(
      { rpc: malformedRpc } as unknown as SupabaseClient,
      {
        userId: "user-1",
        name: "Malformed Card",
        summary: "Malformed summary",
        tags: [],
        category: "text",
        rightsDeclared: true,
      },
    );
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) {
      expect(malformed.error.kind).toBe("rpc");
      expect(malformed.code).toBe("INVALID_RPC_RESPONSE");
    }

    const unconfigured = await submitCommunityEffect(null, {
      userId: "user-1",
      name: "No Client Card",
      summary: "No client summary",
      tags: [],
      category: "text",
      rightsDeclared: true,
    });
    expect(unconfigured.ok).toBe(false);
    if (!unconfigured.ok) {
      expect(unconfigured.code).toBe("SUPABASE_UNCONFIGURED");
      expect(unconfigured.message).toBe(SUBMIT_PUBLISH_UNCONFIGURED_MESSAGE);
      expect(unconfigured.error).toMatchObject({
        kind: "unconfigured",
        code: "SUPABASE_UNCONFIGURED",
        message: SUBMIT_PUBLISH_UNCONFIGURED_MESSAGE,
      });
    }
  });

  it("falls back to local signOut and clears storage when global signOut returns an error", async () => {
    const signOut = vi.fn(async (options?: { scope?: string }) => {
      if (options?.scope === "local") {
        return { error: null };
      }
      return { error: new Error("offline") };
    });
    const client = { auth: { signOut } } as unknown as SupabaseClient;
    const storageClear = vi.fn(async () => undefined);
    await signOutAccount(client, storageClear);
    expect(signOut).toHaveBeenNthCalledWith(1);
    expect(signOut).toHaveBeenNthCalledWith(2, { scope: "local" });
    expect(storageClear).toHaveBeenCalledTimes(1);
  });

  it("falls back to local signOut and clears storage when global signOut throws", async () => {
    const signOut = vi.fn(async (options?: { scope?: string }) => {
      if (options?.scope === "local") {
        return { error: null };
      }
      throw new TypeError("Failed to fetch");
    });
    const client = { auth: { signOut } } as unknown as SupabaseClient;
    const storageClear = vi.fn(async () => undefined);
    await signOutAccount(client, storageClear);
    expect(signOut).toHaveBeenNthCalledWith(1);
    expect(signOut).toHaveBeenNthCalledWith(2, { scope: "local" });
    expect(storageClear).toHaveBeenCalledTimes(1);
  });

  it("reports honest clipboard write failure after cloud quota consumption and still updates remaining quota", async () => {
    const state = makeProfileState({ pending: SAMPLE_PENDING });
    const rpc = vi.fn(async () => ({
      data: {
        allowed: true,
        remaining: 1,
        free_remaining: 1,
        bonus_remaining: 0,
        tier: "free",
        reason: "consumed",
      },
      error: null,
    }));
    const failedWrite = await executeQuotaCopy(state, SAMPLE_PENDING, {
      client: makeClient(rpc),
      writeClipboard: vi.fn(async () => false),
    });
    expect(failedWrite.outcome).toBe("allowed");
    expect(failedWrite.wroteClipboard).toBe(false);
    expect(failedWrite.state.quota).toBe(1);
    expect(failedWrite.message).toBe("云端额度已扣减，但写入剪贴板失败，请检查剪贴板权限后重试");
    expect(failedWrite.message).not.toContain("已复制带参");

    const thrownWrite = await executeQuotaCopy(state, SAMPLE_PENDING, {
      client: makeClient(rpc),
      writeClipboard: vi.fn(async () => {
        throw new Error("clipboard denied");
      }),
    });
    expect(thrownWrite.outcome).toBe("allowed");
    expect(thrownWrite.wroteClipboard).toBe(false);
    expect(thrownWrite.message).toBe("云端额度已扣减，但写入剪贴板失败，请检查剪贴板权限后重试");
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("renders PublishComponentDrawer offline banner and disabled submit from explicit offline state", () => {
    const html = renderToStaticMarkup(
      React.createElement(PublishComponentDrawer, {
        open: true,
        defaultName: "Optical Prism Card",
        accountMode: "Free",
        offline: true,
        onClose: () => undefined,
      }),
    );
    expect(html).toContain(OFFLINE_BLOCKED_MESSAGE);
    expect(html).toContain('data-testid="publish-component-drawer"');
    expect(html).toMatch(/data-testid="publish-next-button"[^>]*disabled/);
  });

  it("preserves pending copy details without preemptive errors in the login dialog", () => {
    const baseProps = {
      open: true,
      pending: SAMPLE_PENDING,
      configured: true,
      onClose: () => undefined,
      onSendEmailOtp: async () => ({ ok: true, message: "sent" }),
      onVerifyEmailOtp: async () => ({ ok: true, message: "ok" }),
      onSignInWithPassword: async () => ({ ok: true, message: "ok" }),
      onSignUpWithPassword: async () => ({ ok: true, message: "ok" }),
      onSignInWithGitHub: async () => ({ ok: true, message: "ok" }),
      onCancelGitHub: async () => undefined,
    };
    const html = renderToStaticMarkup(
      React.createElement(AuthDialog, {
        ...baseProps,
        storageMode: "memory-only",
      }),
    );
    expect(html).toContain('data-testid="quota-login-dialog"');
    expect(html).toContain("登录后继续复制");
    expect(html).toContain("已暂存");
    expect(html).toContain('data-testid="login-stashed-summary"');
    expect(html).toContain("光幕裁切位置 0.63");
    expect(html).toContain("双相暗房对比光幕");
    expect(html).not.toContain("登录信息不会写入素材库");
    expect(html).toContain("使用 GitHub 登录");
    expect(html).not.toMatch(/Supabase|PKCE|VITE_/i);
    expect(html).toContain("邮箱验证码");
    expect(html).not.toContain("本地登录");
    expect(html).not.toContain(["模拟", "登录"].join(""));

    const unconfiguredHtml = renderToStaticMarkup(
      React.createElement(AuthDialog, {
        ...baseProps,
        configured: false,
      }),
    );
    expect(unconfiguredHtml).not.toMatch(
      /auth-unconfigured-warning|暂时无法登录|自动恢复当前参数|Pro 订阅|登录信息不会写入素材库|role="alert"/,
    );
    expect(unconfiguredHtml).toContain('data-testid="auth-send-otp-button"');
    expect(unconfiguredHtml).not.toMatch(/<button[^>]* disabled=/);
  });
});

it("maps only the exact legacy publish-disabled 42501 copy to a fixed safe upgrade hint", async () => {
  const normalized = normalizeSupabaseError({
    code: "42501",
    message: SUPABASE_LEGACY_PUBLISH_DISABLED_MESSAGE,
  });
  expect(normalized).toEqual({
    kind: "unknown",
    code: "42501",
    message: SUPABASE_LEGACY_PUBLISH_DISABLED_MESSAGE,
  });
  expect(normalized.message).not.toBe(SUPABASE_GENERIC_MESSAGE);
  expect(normalized.message).toContain("升级");
  expect(normalized.message).toContain("最新版 Bower");

  for (const nearMiss of [
    "旧版发布通道已停用，请升级到最新版 Bower 后再发布组件",
    "permission denied: 旧版发布通道已停用，请升级到最新版 Bower 后再发布组件。",
    "旧版 Bower 升级后仍无 user_profiles 读取权限",
    "permission denied for user_profiles; 旧版发布通道已停用，请升级到最新版 Bower 后再发布组件。",
  ]) {
    const near = normalizeSupabaseError({ code: "42501", message: nearMiss });
    expect(near).toEqual({
      kind: "unknown",
      code: "42501",
      message: SUPABASE_GENERIC_MESSAGE,
    });
    expect(near.message).not.toContain(nearMiss);
  }

  const state = makeProfileState({ pending: SAMPLE_PENDING });
  const writeClipboard = vi.fn(async () => true);
  const rpc = vi.fn(async () => ({
    data: null,
    error: {
      code: "42501",
      message: SUPABASE_LEGACY_PUBLISH_DISABLED_MESSAGE,
    },
  }));
  const result = await executeQuotaCopy(state, SAMPLE_PENDING, {
    client: makeClient(rpc),
    writeClipboard,
  });
  expect(result.outcome).toBe("error");
  expect(result.message).toBe(SUPABASE_LEGACY_PUBLISH_DISABLED_MESSAGE);
  expect(result.error).toEqual({
    kind: "unknown",
    code: "42501",
    message: SUPABASE_LEGACY_PUBLISH_DISABLED_MESSAGE,
  });
  expect(writeClipboard).not.toHaveBeenCalled();
});

it("classifies ordinary 42501 permission errors as generic without raw auth-style passthrough", async () => {
  for (const entry of [
    {
      error: { code: "42501", message: "permission denied for table user_profiles" },
      code: "42501",
    },
    {
      error: {
        code: "42501",
        message: "new row violates row-level security policy for table user_profiles",
      },
      code: "42501",
    },
    {
      error: {
        code: "42501",
        message:
          "permission denied for table user_profiles: 旧版 Bower 升级后需要重新发布组件并升级 Bower",
      },
      code: "42501",
    },
    {
      error: { code: "42501", message: "旧版发布通道已停用，请升级到最新版 Bower 后再发布组件" },
      code: "42501",
    },
  ]) {
    const normalized = normalizeSupabaseError(entry.error);
    expect(normalized).toEqual({
      kind: "unknown",
      code: entry.code,
      message: SUPABASE_GENERIC_MESSAGE,
    });
    expect(normalized.kind).not.toBe("auth");
    expect(normalized.message).not.toContain(entry.error.message);
    expect(normalized.message).not.toContain("user_profiles");
    expect(normalized.message).not.toContain("升级");
  }

  const missingProfileClient = {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: null,
            error: { code: "42501", message: "permission denied for table user_profiles" },
          }),
        }),
      }),
    }),
  } as unknown as SupabaseClient;
  const profileResult = await fetchAccountProfile(missingProfileClient, "user-1");
  expect(profileResult).toEqual({
    ok: false,
    error: {
      kind: "unknown",
      code: "42501",
      message: SUPABASE_GENERIC_MESSAGE,
    },
  });
  if (!profileResult.ok) {
    expect(profileResult.error.message).not.toContain("user_profiles");
    expect(profileResult.error.message).not.toContain("permission denied");
  }
});

it("does not expose other 42501 or unknown errors and falls back to generic messages", async () => {
  for (const raw of [
    "community_effects protected moderation fields cannot be changed by client sessions",
    "permission denied for function consume_copy_quota",
    "permission denied for table community_effects",
    "permission denied for table user_profiles",
    "new row violates row-level security policy for table community_effects",
    "unexpected internal database failure",
  ]) {
    const normalized = normalizeSupabaseError({ code: "42501", message: raw });
    expect(normalized).toEqual({
      kind: "unknown",
      code: "42501",
      message: SUPABASE_GENERIC_MESSAGE,
    });
    expect(normalized.message).not.toContain(raw);
  }

  for (const raw of [
    "旧版发布通道已停用，请升级到最新版 Bower 后再发布组件。",
    "permission denied for user_profiles",
    "unexpected internal database failure",
  ]) {
    const normalized = normalizeSupabaseError({ code: "XX000", message: raw });
    expect(normalized).toEqual({
      kind: "unknown",
      code: "XX000",
      message: SUPABASE_GENERIC_MESSAGE,
    });
    expect(normalized.message).not.toContain(raw);
  }

  const state = makeProfileState({ pending: SAMPLE_PENDING });
  const writeClipboard = vi.fn(async () => true);
  const rpc = vi.fn(async () => ({
    data: null,
    error: {
      code: "42501",
      message: "permission denied for function consume_copy_quota",
    },
  }));
  const result = await executeQuotaCopy(state, SAMPLE_PENDING, {
    client: makeClient(rpc),
    writeClipboard,
  });
  expect(result.outcome).toBe("error");
  expect(result.error).toEqual({
    kind: "unknown",
    code: "42501",
    message: SUPABASE_GENERIC_MESSAGE,
  });
  expect(result.message).toBe(SUPABASE_GENERIC_MESSAGE);
  expect(result.message).not.toContain("permission denied");
  expect(result.state.quota).toBe(state.quota);
  expect(result.state.pending).toEqual(SAMPLE_PENDING);
  expect(result.wroteClipboard).toBe(false);
  expect(writeClipboard).not.toHaveBeenCalled();
});

it("maps unknown AuthApiError text to generic copy so no toast or dialog can expose the raw error", async () => {
  const raw = "unexpected token in callback?code=private-data";
  const error = { name: "AuthApiError", code: "AUTH_799", message: raw };
  const result = normalizeSupabaseError(error);
  expect(result).toEqual({
    kind: "auth",
    code: "AUTH_799",
    message: SUPABASE_GENERIC_MESSAGE,
  });
  expect(result.message).not.toContain(raw);
  expect(result.message).not.toContain("private-data");
  expect(describeAuthError(error)).toBe(SUPABASE_GENERIC_MESSAGE);
  expect(authFeedback({ ok: false, message: result.message })).toBe("暂时无法登录，请稍后重试");
  expect(authFeedback({ ok: false, message: describeAuthError(error) })).toBe(
    "暂时无法登录，请稍后重试",
  );
  expect(authFeedback({ ok: false, message: "验证码不正确或已过期，请重新获取" })).toBe(
    "验证码不正确或已过期，请重新获取",
  );
  const authishErrors = [
    { code: "AUTH_800", message: raw },
    { name: "AuthRetryableFetchError", message: "unexpected auth provider body" },
  ];
  for (const authish of authishErrors) {
    const normalized = normalizeSupabaseError(authish);
    expect(normalized.kind).toBe("auth");
    expect(normalized.message).toBe(SUPABASE_GENERIC_MESSAGE);
    expect(normalized.message).not.toMatch(/private|unexpected auth provider/);
  }
  const unknown = normalizeSupabaseError({ code: "XX000", message: raw });
  expect(unknown.message).toBe(SUPABASE_GENERIC_MESSAGE);
  expect(unknown.message).not.toContain(raw);

  const failingClient = {
    auth: {
      signInWithPassword: async () => {
        throw error;
      },
    },
  } as unknown as SupabaseClient;
  const serviceResult = await signInWithPassword(failingClient, "maker@example.com", "secret");
  expect(serviceResult.ok).toBe(false);
  expect(serviceResult.message).toBe(SUPABASE_GENERIC_MESSAGE);
  expect(serviceResult.message).not.toContain(raw);
  expect(authFeedback(serviceResult)).toBe("暂时无法登录，请稍后重试");
});

it("maps jwt and refresh auth keywords to fixed copy without leaking raw backend text", () => {
  const rawMessages = [
    "jwt expired: secret-detail-1",
    "invalid jwt: secret-detail-2",
    "refresh token secret-detail-3 expired",
  ];
  for (const raw of rawMessages) {
    const normalized = normalizeSupabaseError({ code: "XX000", message: raw });
    expect(normalized).toEqual({
      kind: "auth",
      code: "XX000",
      message: "登录状态已过期，请重新登录",
    });
    expect(normalized.message).not.toContain("secret-detail");
    expect(normalized.message).not.toContain(raw);
  }
  for (const message of [
    "Too Many Requests: retry after 12345",
    "over_email_send_rate_limit: private-email@example.com",
  ]) {
    const normalized = normalizeSupabaseError({ code: "XX000", message });
    expect(normalized.kind).toBe("auth");
    expect(normalized.message).toBe("请求过于频繁，请稍后再试");
    expect(normalized.message).not.toContain(message);
  }
});

it("assigns a unique actionId per copy action and marks dispatched before consume_copy_quota is sent", async () => {
  const first = gateCopyRequest(createInitialQuotaState(), {
    effectSlug: "darkroom-compare-curtain",
    copyKind: "prompt",
    content: "prompt one",
    paramsSnapshot: {},
  });
  const second = gateCopyRequest(createInitialQuotaState(), {
    effectSlug: "darkroom-compare-curtain",
    copyKind: "prompt",
    content: "prompt one",
    paramsSnapshot: {},
  });
  expect(first.pending.actionId).not.toBe(second.pending.actionId);

  const order: string[] = [];
  const rpc = vi.fn(async () => {
    order.push("rpc");
    return {
      data: {
        allowed: true,
        remaining: 1,
        free_remaining: 1,
        bonus_remaining: 0,
        tier: "free",
        reason: "consumed",
      },
      error: null,
    };
  });
  await executeQuotaCopy(makeProfileState({ pending: first.pending }), first.pending, {
    client: makeClient(rpc),
    writeClipboard: async () => true,
    beforeConsume: () => order.push("beforeConsume"),
  });
  expect(order).toEqual(["beforeConsume", "rpc"]);
});

it("token-guarded local signOut deletes only the actual expected session and preserves a newer C write", async () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
  const pkceSafe = createPkceSafeStorage(storage);
  const sessionKey = "sb-test-auth-token";
  const verifierKey = "sb-test-auth-code-verifier";
  store.set(sessionKey, JSON.stringify({ access_token: "token-a" }));
  store.set(`${sessionKey}-user`, JSON.stringify({ id: "user-a" }));
  store.set(verifierKey, "pkce-verifier");

  pkceSafe.beginLocalSignOut(["token-a"]);
  // A newer C session lands after the last read but before removeItem executes.
  store.set(sessionKey, JSON.stringify({ access_token: "token-c" }));
  await pkceSafe.storage.removeItem(sessionKey);
  await pkceSafe.storage.removeItem(`${sessionKey}-user`);
  expect(store.get(sessionKey)).toBe(JSON.stringify({ access_token: "token-c" }));
  expect(pkceSafe.didPreserveDifferentSession()).toBe(true);
  pkceSafe.endLocalSignOut();
  expect(store.get(verifierKey)).toBe("pkce-verifier");

  // Once matched against the actual current token, removal proceeds and verifier survives.
  pkceSafe.beginLocalSignOut(["token-c"]);
  await pkceSafe.storage.removeItem(sessionKey);
  expect(store.has(sessionKey)).toBe(false);
  expect(pkceSafe.didPreserveDifferentSession()).toBe(false);
  pkceSafe.endLocalSignOut();
  expect(store.get(verifierKey)).toBe("pkce-verifier");
});

const TEST_SUPABASE_CONFIG = {
  url: "https://test.supabase.co",
  origin: "https://test.supabase.co",
  publishableKey: "sb_publishable_test",
};

function makeSessionJwt(payload: Record<string, unknown>, suffix = "sig"): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}.${suffix}`;
}

function makeStoredSession(userId: string, sessionId: string, label: string) {
  const now = Math.floor(Date.now() / 1000);
  return {
    access_token: makeSessionJwt({ sub: userId, session_id: sessionId, exp: now + 3600 }, label),
    refresh_token: `${userId}-refresh-${label}`,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: now + 3600,
    user: {
      id: userId,
      email: `${userId}@example.com`,
      aud: "authenticated",
      role: "authenticated",
      app_metadata: {},
      user_metadata: {},
      created_at: "2026-12-19T00:00:00.000Z",
    },
  };
}

const okAuthFetch = (async (input: RequestInfo | URL) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.includes("/token")) {
    return new Response(
      JSON.stringify({
        access_token: "c-token",
        token_type: "bearer",
        expires_in: 3600,
        refresh_token: "c-refresh",
        user: {
          id: "user-c",
          aud: "authenticated",
          role: "authenticated",
          email: "c@example.com",
          app_metadata: {},
          user_metadata: {},
          created_at: "2026-12-19T00:00:00.000Z",
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }
  return new Response("{}", {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}) as typeof fetch;

/**
 * Fake main-process auth storage bridge. `storageRemoveSessionIfMatches` models the real
 * synchronous compare-and-remove critical section; `storageRemoveItem` is the legacy blind
 * delete and records calls so tests can prove the guarded path never falls back to it.
 */
function createAtomicBridgeHarness(options?: {
  onGetItem?: (key: string, value: string | null, callIndex: number) => Promise<void> | void;
  beforeAtomicRemove?: (key: string, match: AuthSessionRemovalMatch) => Promise<void> | void;
  delayMs?: number;
  omitAtomicPrimitive?: boolean;
  omitRevocationPrimitive?: boolean;
  atomicError?: unknown;
}) {
  const store = new Map<string, string>();
  const getCalls: string[] = [];
  const legacyRemoveCalls: string[] = [];
  const atomicCalls: Array<{ key: string; match: AuthSessionRemovalMatch }> = [];
  const revocationCalls: Array<{ key: string; match: AuthSessionRemovalMatch }> = [];
  const revocations: Array<{ key: string; match: AuthSessionRemovalMatch }> = [];
  const parentRawFor = (key: string) =>
    isAuthSessionUserStorageKey(key) ? (store.get(key.slice(0, -"-user".length)) ?? null) : null;
  const revokedOutcome = (key: string, raw: string | null) => {
    if (raw === null || raw === "") return "absent" as const;
    let matched = false;
    for (const record of revocations) {
      if (record.key !== key) continue;
      matched = true;
      const outcome = evaluateAuthStorageRemovalWithParent(
        key,
        raw,
        parentRawFor(key),
        record.match,
      );
      if (outcome === "removed") return outcome;
    }
    return matched ? ("preserved" as const) : ("absent" as const);
  };
  const wait = async () => {
    if (options?.delayMs) {
      await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    }
  };
  const auth = {
    storageStatus: async () => ({ available: true, mode: "encrypted" }),
    storageGetItem: async (key: string) => {
      const value = store.get(key) ?? null;
      getCalls.push(key);
      await options?.onGetItem?.(key, value, getCalls.length);
      await wait();
      if (value !== null && revokedOutcome(key, value) === "removed") {
        store.delete(key);
        return null;
      }
      return value;
    },
    storageSetItem: async (key: string, value: string) => {
      if (revokedOutcome(key, value) === "removed") {
        return;
      }
      store.set(key, value);
    },
    storageRemoveItem: async (key: string) => {
      legacyRemoveCalls.push(key);
      store.delete(key);
    },
    ...(options?.omitAtomicPrimitive
      ? {}
      : {
          storageRemoveSessionIfMatches: async (key: string, match: AuthSessionRemovalMatch) => {
            atomicCalls.push({ key, match });
            if (options?.atomicError !== undefined) {
              throw options.atomicError;
            }
            await options?.beforeAtomicRemove?.(key, match);
            await wait();
            // Main handler critical section: synchronous read -> compare -> delete.
            const parentRaw = isAuthSessionUserStorageKey(key)
              ? (store.get(key.slice(0, -"-user".length)) ?? null)
              : null;
            const outcome = evaluateAuthStorageRemovalWithParent(
              key,
              store.get(key) ?? null,
              parentRaw,
              match,
            );
            if (outcome === "removed") {
              store.delete(key);
              return { removed: true, outcome };
            }
            return { removed: false, outcome };
          },
        }),
    ...(options?.omitRevocationPrimitive
      ? {}
      : {
          storageRegisterSessionRevocation: async (key: string, match: AuthSessionRemovalMatch) => {
            revocationCalls.push({ key, match });
            if (
              !revocations.some(
                (record) =>
                  record.key === key && JSON.stringify(record.match) === JSON.stringify(match),
              )
            ) {
              revocations.push({ key, match });
            }
            const outcome = evaluateAuthStorageRemovalWithParent(
              key,
              store.get(key) ?? null,
              parentRawFor(key),
              match,
            );
            if (outcome === "removed") {
              store.delete(key);
              return { removed: true, outcome };
            }
            return { removed: false, outcome };
          },
        }),
    storageClear: async () => {
      store.clear();
      revocations.length = 0;
    },
  };
  return {
    bridge: { auth } as unknown as Pick<BowerHostBridge, "auth">,
    store,
    getCalls,
    legacyRemoveCalls,
    atomicCalls,
    revocationCalls,
  };
}

function buildTestRendererClient(
  bridge: Pick<BowerHostBridge, "auth">,
  fetchImpl: typeof fetch = okAuthFetch,
): SupabaseClient {
  const client = createRendererSupabaseClient({
    config: TEST_SUPABASE_CONFIG,
    bridge,
    fetch: fetchImpl,
  });
  if (!client) {
    throw new Error("expected renderer client");
  }
  return client;
}

function makeExpiredStoredSession(userId: string, sessionId: string, label: string) {
  const now = Math.floor(Date.now() / 1000);
  const session = makeStoredSession(userId, sessionId, label);
  session.access_token = makeSessionJwt(
    { sub: userId, session_id: sessionId, exp: now - 3600 },
    label,
  );
  session.expires_at = now - 3600;
  return session;
}

const invalidGrantFetch = (async (input: RequestInfo | URL) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.includes("/token")) {
    return new Response(
      JSON.stringify({
        code: "invalid_grant",
        error: "invalid_grant",
        msg: "Invalid Refresh Token: Refresh Token Not Found",
      }),
      { status: 400, headers: { "content-type": "application/json" } },
    );
  }
  return new Response("{}", {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}) as typeof fetch;

async function waitForCondition(
  predicate: () => boolean,
  message = "condition not met",
  attempts = 200,
): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(message);
}

it("production adapter atomic removal preserves C written after async getItem read and before delete (B1)", async () => {
  const sessionKey = "sb-test-auth-token";
  const storedA = makeStoredSession("user-a", "sess-a", "a");
  const sessionC = makeStoredSession("user-c", "sess-c", "c");
  let cWritten = false;
  const harness = createAtomicBridgeHarness({
    delayMs: 5,
    beforeAtomicRemove: async (key) => {
      if (key === sessionKey && !cWritten) {
        // C lands after the renderer's last storage read (the SDK getItem that returned A)
        // and before the main-process atomic compare-and-remove executes.
        harness.store.set(sessionKey, JSON.stringify(sessionC));
        cWritten = true;
      }
    },
  });
  harness.store.set(sessionKey, JSON.stringify(storedA));
  const client = buildTestRendererClient(harness.bridge);

  const result = await signOutLocalSessionIfSessionMatches(
    client,
    createAuthSessionRemovalMatch({ sessions: [storedA] }),
  );
  expect(cWritten).toBe(true);
  expect(result.preservedDifferentSession).toBe(true);
  expect(harness.store.get(sessionKey)).toBe(JSON.stringify(sessionC));
  expect(harness.atomicCalls.some((call) => call.key === sessionKey)).toBe(true);
  expect(harness.legacyRemoveCalls).not.toContain(sessionKey);
});

it("preload adapter + pkce-safe storage keep C written after the getItem that returned A and before removeItem (B1)", async () => {
  const sessionKey = "sb-test-auth-token";
  const storedA = makeStoredSession("user-a", "sess-a", "a");
  const sessionC = makeStoredSession("user-c", "sess-c", "c");
  let cWritten = false;
  const harness = createAtomicBridgeHarness({
    delayMs: 5,
    onGetItem: async (key) => {
      if (key !== sessionKey || cWritten) {
        return;
      }
      // The bridge captured A as the getItem result; C is written to the slot before the
      // promise resolves, i.e. after the read and before a (legacy) removeItem could run.
      harness.store.set(sessionKey, JSON.stringify(sessionC));
      cWritten = true;
    },
    beforeAtomicRemove: async (key) => {
      if (key === sessionKey && !cWritten) {
        harness.store.set(sessionKey, JSON.stringify(sessionC));
        cWritten = true;
      }
    },
  });
  harness.store.set(sessionKey, JSON.stringify(storedA));
  const pkceSafe = createPkceSafeStorage(createPreloadStorageAdapter(harness.bridge));
  const context = pkceSafe.beginLocalSignOut(
    createAuthSessionRemovalMatch({ sessions: [storedA] }),
  );
  try {
    await pkceSafe.storage.removeItem(sessionKey);
    expect(context.preservedDifferentSession).toBe(true);
    expect(harness.store.get(sessionKey)).toBe(JSON.stringify(sessionC));
    expect(harness.atomicCalls.some((call) => call.key === sessionKey)).toBe(true);
    expect(harness.legacyRemoveCalls).not.toContain(sessionKey);
  } finally {
    pkceSafe.endLocalSignOut();
  }
});

it("production adapter cleanup fails closed on non-JSON and unknown session formats (M1)", async () => {
  const sessionKey = "sb-test-auth-token";
  const sessionA = makeStoredSession("user-a", "sess-a", "a");
  const matchA = createAuthSessionRemovalMatch({ sessions: [sessionA] });
  for (const raw of [
    "opaque-token-c",
    JSON.stringify({ foo: "bar" }),
    JSON.stringify({ access_token: 42 }),
    "[]",
  ]) {
    const harness = createAtomicBridgeHarness();
    harness.store.set(sessionKey, raw);
    const client = buildTestRendererClient(harness.bridge);
    const result = await signOutLocalSessionIfSessionMatches(client, matchA);
    expect(result.preservedUnparseableSession).toBe(true);
    expect(result.preservedDifferentSession).toBe(true);
    expect(harness.store.get(sessionKey)).toBe(raw);
    expect(harness.legacyRemoveCalls).not.toContain(sessionKey);
  }
});

it("production adapter removes same-lineage rotated A' but preserves same-account new login C (M2)", async () => {
  const sessionKey = "sb-test-auth-token";
  const sessionA = makeStoredSession("user-a", "sess-a", "a");
  const rotatedA = makeStoredSession("user-a", "sess-a", "a-rotated");
  const newLoginC = makeStoredSession("user-a", "sess-c", "c-new-login");
  const staleMatch = createAuthSessionRemovalMatch({ sessions: [sessionA] });

  // A' carries new access/refresh tokens but the same userId + session_id lineage.
  const rotatedHarness = createAtomicBridgeHarness();
  rotatedHarness.store.set(sessionKey, JSON.stringify(rotatedA));
  const rotatedClient = buildTestRendererClient(rotatedHarness.bridge);
  await signOutLocalSessionIfSessionMatches(rotatedClient, staleMatch);
  expect(rotatedHarness.store.get(sessionKey)).toBeUndefined();

  // Same account, fresh login: new session_id must not be deleted by the old cleanup.
  const newLoginHarness = createAtomicBridgeHarness();
  newLoginHarness.store.set(sessionKey, JSON.stringify(newLoginC));
  const newLoginClient = buildTestRendererClient(newLoginHarness.bridge);
  const preserved = await signOutLocalSessionIfSessionMatches(newLoginClient, staleMatch);
  expect(preserved.preservedDifferentSession).toBe(true);
  expect(newLoginHarness.store.get(sessionKey)).toBe(JSON.stringify(newLoginC));
  expect(newLoginHarness.legacyRemoveCalls).not.toContain(sessionKey);
});

it("production adapter serializes concurrent local sign-outs so each keeps its own match context (N1)", async () => {
  const sessionKey = "sb-test-auth-token";
  const sessionA = makeStoredSession("user-a", "sess-a", "a");
  const sessionC = makeStoredSession("user-c", "sess-c", "c");
  const harness = createAtomicBridgeHarness({ delayMs: 5 });
  harness.store.set(sessionKey, JSON.stringify(sessionA));
  const client = buildTestRendererClient(harness.bridge);
  const matchC = createAuthSessionRemovalMatch({ sessions: [sessionC] });
  const matchA = createAuthSessionRemovalMatch({ sessions: [sessionA] });

  const [first, second] = await Promise.all([
    signOutLocalSessionIfSessionMatches(client, matchC),
    signOutLocalSessionIfSessionMatches(client, matchA),
  ]);
  // The first call keeps its own (mismatching) expected session and preserves A; only the
  // second call, with A's own match, removes it. Without serialization the shared context
  // stack would let the first call borrow A's match and report a wrong result.
  expect(first.preservedDifferentSession).toBe(true);
  expect(second.attempted).toBe(true);
  expect(harness.store.get(sessionKey)).toBeUndefined();
  expect(harness.atomicCalls.length).toBeGreaterThanOrEqual(2);
  expect(harness.atomicCalls[0]?.match.accessTokens).toEqual([sessionC.access_token]);
  expect(harness.atomicCalls[1]?.match.accessTokens).toEqual([sessionA.access_token]);
});

it("real SDK readback preserves malformed JSON/non-JSON slots and PKCE verifiers without self-cleaning (M1)", async () => {
  const sessionKey = "sb-test-auth-token";
  const userKey = `${sessionKey}-user`;
  const verifierKeys = [
    `${sessionKey}-code-verifier`,
    `${sessionKey}-flows-code-verifier`,
    `${sessionKey}-flow-abc12345-code-verifier`,
  ];
  const sessionA = makeStoredSession("user-a", "sess-a", "a");
  const matchA = createAuthSessionRemovalMatch({ sessions: [sessionA] });
  const malformedRawValues = [
    "opaque-token-c",
    "{broken-json",
    JSON.stringify({ foo: "bar" }),
    "[]",
    JSON.stringify({ access_token: 42 }),
    JSON.stringify({ access_token: "" }),
    JSON.stringify({ access_token: "token-missing-fields" }),
    "",
  ];
  for (const raw of malformedRawValues) {
    const harness = createAtomicBridgeHarness();
    const userRaw = JSON.stringify({ user: { id: "user-a" } });
    harness.store.set(sessionKey, raw);
    harness.store.set(userKey, userRaw);
    for (const [index, key] of verifierKeys.entries()) {
      harness.store.set(key, JSON.stringify(`verifier-${index}`));
    }
    const client = buildTestRendererClient(harness.bridge);
    // Let SDK auto-initialization settle; malformed storage must never be self-cleaned.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const read = await readStoredAuthSession(client);
    expect(read.managed).toBe(true);
    expect(read.raw).toBe(raw);
    expect(read.session).toBeNull();
    expect(read.unparseable).toBe(raw !== "");

    // Even a direct SDK getSession() read (the old App readback path) must not trigger
    // `_removeSession` on the malformed slot or wipe PKCE verifier / `-user` companions.
    const sdkSession = await client.auth.getSession();
    expect(sdkSession.data.session).toBeNull();
    expect(harness.store.get(sessionKey)).toBe(raw);
    expect(harness.store.get(userKey)).toBe(userRaw);

    // Guarded local cleanup also fails closed and preserves the raw slot + companions.
    const signOutResult = await signOutLocalSessionIfSessionMatches(client, matchA);
    if (raw !== "") {
      expect(signOutResult.preservedDifferentSession).toBe(true);
      expect(harness.store.get(userKey)).toBe(userRaw);
    }
    expect(harness.store.get(sessionKey)).toBe(raw);
    for (const [index, key] of verifierKeys.entries()) {
      expect(harness.store.get(key)).toBe(JSON.stringify(`verifier-${index}`));
    }
    expect(harness.legacyRemoveCalls).toEqual([]);
  }

  // A valid owned stale session still deletes normally while keeping pending PKCE verifiers.
  const validHarness = createAtomicBridgeHarness();
  const verifierKey = `${sessionKey}-code-verifier`;
  validHarness.store.set(sessionKey, JSON.stringify(sessionA));
  validHarness.store.set(userKey, JSON.stringify({ user: sessionA.user }));
  validHarness.store.set(verifierKey, JSON.stringify("pending-verifier"));
  const validClient = buildTestRendererClient(validHarness.bridge);
  const removed = await signOutLocalSessionIfSessionMatches(validClient, matchA);
  expect(removed.attempted).toBe(true);
  expect(removed.preservedDifferentSession).toBe(false);
  expect(validHarness.store.get(sessionKey)).toBeUndefined();
  expect(validHarness.store.get(userKey)).toBeUndefined();
  expect(validHarness.store.get(verifierKey)).toBe(JSON.stringify("pending-verifier"));
  expect(validHarness.legacyRemoveCalls).not.toContain(sessionKey);
});

it("preload adapter without the atomic primitive fails closed instead of non-atomic delete (N1)", async () => {
  const sessionKey = "sb-test-auth-token";
  const storedA = makeStoredSession("user-a", "sess-a", "a");
  const sessionC = makeStoredSession("user-c", "sess-c", "c");
  const matchA = createAuthSessionRemovalMatch({ sessions: [storedA] });
  let cWritten = false;
  const harness = createAtomicBridgeHarness({
    omitAtomicPrimitive: true,
    onGetItem: (key) => {
      if (key === sessionKey && !cWritten) {
        // A newer C lands after the getItem snapshot that returned A.
        harness.store.set(sessionKey, JSON.stringify(sessionC));
        cWritten = true;
      }
    },
  });
  harness.store.set(sessionKey, JSON.stringify(storedA));
  const adapter = createPreloadStorageAdapter(harness.bridge);
  expect(typeof adapter.removeSessionIfMatches).toBe("function");
  expect(await adapter.removeSessionIfMatches?.(sessionKey, matchA)).toEqual({
    removed: false,
    outcome: "unparseable",
  });
  const pkceSafe = createPkceSafeStorage(adapter);
  const context = pkceSafe.beginLocalSignOut(matchA);
  try {
    const raw = await pkceSafe.storage.getItem(sessionKey);
    expect(raw).toBe(JSON.stringify(storedA));
    expect(cWritten).toBe(true);
    await pkceSafe.storage.removeItem(sessionKey);
    expect(context.preservedUnparseableSession).toBe(true);
    expect(context.preservedDifferentSession).toBe(true);
    expect(harness.store.get(sessionKey)).toBe(JSON.stringify(sessionC));
    expect(harness.legacyRemoveCalls).not.toContain(sessionKey);
  } finally {
    pkceSafe.endLocalSignOut();
  }
});

it("atomic removal IPC errors fail closed and preserve the stored session (N1)", async () => {
  const sessionKey = "sb-test-auth-token";
  const userKey = `${sessionKey}-user`;
  const verifierKey = `${sessionKey}-code-verifier`;
  const storedA = makeStoredSession("user-a", "sess-a", "a");
  const matchA = createAuthSessionRemovalMatch({ sessions: [storedA] });
  const harness = createAtomicBridgeHarness({ atomicError: new Error("ipc unavailable") });
  harness.store.set(sessionKey, JSON.stringify(storedA));
  harness.store.set(userKey, JSON.stringify({ user: storedA.user }));
  harness.store.set(verifierKey, JSON.stringify("pending-verifier"));
  const client = buildTestRendererClient(harness.bridge);
  const result = await signOutLocalSessionIfSessionMatches(client, matchA);
  expect(result.preservedDifferentSession).toBe(true);
  expect(result.preservedUnparseableSession).toBe(true);
  expect(harness.store.get(sessionKey)).toBe(JSON.stringify(storedA));
  expect(harness.store.get(userKey)).toBe(JSON.stringify({ user: storedA.user }));
  expect(harness.store.get(verifierKey)).toBe(JSON.stringify("pending-verifier"));
  expect(harness.legacyRemoveCalls).not.toContain(sessionKey);
});

it("global signOut is serialized with guarded local cleanup and clears all own auth slots (N2)", async () => {
  const sessionKey = "sb-test-auth-token";
  const userKey = `${sessionKey}-user`;
  const verifierKey = `${sessionKey}-code-verifier`;
  const storedA = makeStoredSession("user-a", "sess-a", "a");
  const sessionC = makeStoredSession("user-c", "sess-c", "c");
  const matchC = createAuthSessionRemovalMatch({ sessions: [sessionC] });
  let signalStarted!: () => void;
  let releaseGate!: () => void;
  const started = new Promise<void>((resolve) => {
    signalStarted = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  let intercepted = false;
  const harness = createAtomicBridgeHarness({
    beforeAtomicRemove: async (key) => {
      if (key === sessionKey && !intercepted) {
        intercepted = true;
        signalStarted();
        await gate;
      }
    },
  });
  harness.store.set(sessionKey, JSON.stringify(storedA));
  harness.store.set(userKey, JSON.stringify({ user: storedA.user }));
  harness.store.set(verifierKey, JSON.stringify("pending-verifier"));
  const client = buildTestRendererClient(harness.bridge);

  // Local guarded cleanup (mismatching matchC) holds the shared sign-out chain on A.
  const localPromise = signOutLocalSessionIfSessionMatches(client, matchC);
  await started;
  let globalSettled = false;
  const globalPromise = client.auth.signOut().then((result) => {
    globalSettled = true;
    return result;
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  // Global signOut must wait for the active local context instead of racing under it.
  expect(globalSettled).toBe(false);
  expect(harness.store.get(sessionKey)).toBe(JSON.stringify(storedA));
  releaseGate();

  const [localResult, globalResult] = await Promise.all([localPromise, globalPromise]);
  expect(localResult.preservedDifferentSession).toBe(true);
  expect(globalResult.error).toBeNull();
  // Explicit global sign-out owns all auth slots, including PKCE verifier and `-user`.
  expect(harness.store.get(sessionKey)).toBeUndefined();
  expect(harness.store.get(userKey)).toBeUndefined();
  expect(harness.store.get(verifierKey)).toBeUndefined();
  expect(harness.legacyRemoveCalls).toContain(sessionKey);
});

it("real SDK failed refresh preserves malformed token-bearing session, -user and PKCE verifiers (M1)", async () => {
  const sessionKey = "sb-test-auth-token";
  const userKey = `${sessionKey}-user`;
  const verifierEntries = [
    [`${sessionKey}-code-verifier`, JSON.stringify("verifier-legacy")],
    [`${sessionKey}-flows-code-verifier`, JSON.stringify(["flow-1"])],
    [`${sessionKey}-flow-flow1-code-verifier`, JSON.stringify("verifier-flow-1")],
  ] as const;
  const malformedRawValues = [
    JSON.stringify({ access_token: "token-missing-fields" }),
    JSON.stringify({ access_token: "token-missing-expires", refresh_token: "r" }),
    JSON.stringify({ access_token: "token-bad-expires", refresh_token: "r", expires_at: "soon" }),
    JSON.stringify({ access_token: "token-null-expires", refresh_token: "r", expires_at: null }),
    JSON.stringify({
      access_token: "token-bad-refresh",
      refresh_token: 42,
      expires_at: 9_999_999_999,
    }),
  ];
  for (const raw of malformedRawValues) {
    const harness = createAtomicBridgeHarness();
    const userRaw = JSON.stringify({ user: { id: "user-a" } });
    harness.store.set(sessionKey, raw);
    harness.store.set(userKey, userRaw);
    for (const [key, value] of verifierEntries) {
      harness.store.set(key, value);
    }
    const client = buildTestRendererClient(harness.bridge, invalidGrantFetch);
    const result = await client.auth.refreshSession({ refresh_token: "dead-refresh" });
    expect(result.error).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Malformed-with-token raw must never be self-matched by no-context `_removeSession`.
    expect(harness.store.get(sessionKey)).toBe(raw);
    expect(harness.store.get(userKey)).toBe(userRaw);
    for (const [key, value] of verifierEntries) {
      expect(harness.store.get(key)).toBe(value);
    }
    expect(harness.legacyRemoveCalls).not.toContain(sessionKey);
  }
});

it("real SDK expired session refresh failure preserves concurrently written OAuth PKCE verifiers (M1)", async () => {
  const sessionKey = "sb-test-auth-token";
  const userKey = `${sessionKey}-user`;
  const harness = createAtomicBridgeHarness();
  const expiredA = makeExpiredStoredSession("user-a", "sess-a", "expired-a");
  harness.store.set(sessionKey, JSON.stringify(expiredA));
  harness.store.set(userKey, JSON.stringify({ user: expiredA.user }));
  let releaseFetch!: () => void;
  const fetchGate = new Promise<void>((resolve) => {
    releaseFetch = resolve;
  });
  let signalStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    signalStarted = resolve;
  });
  const deferredInvalidGrantFetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/token")) {
      signalStarted();
      await fetchGate;
      return new Response(
        JSON.stringify({
          code: "invalid_grant",
          error: "invalid_grant",
          msg: "Invalid Refresh Token: Refresh Token Not Found",
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const client = buildTestRendererClient(harness.bridge, deferredInvalidGrantFetch);
  const events: string[] = [];
  const { data: subscription } = client.auth.onAuthStateChange((event) => {
    events.push(event);
  });
  await started;
  // A concurrent new OAuth login writes its PKCE verifier slots while the old session's
  // refresh request is still in flight.
  const concurrentVerifierEntries = [
    [`${sessionKey}-code-verifier`, JSON.stringify("new-flow-verifier")],
    [`${sessionKey}-flows-code-verifier`, JSON.stringify(["flow-newflow1"])],
    [`${sessionKey}-flow-newflow1-code-verifier`, JSON.stringify("new-flow1-verifier")],
  ] as const;
  for (const [key, value] of concurrentVerifierEntries) {
    harness.store.set(key, value);
  }
  releaseFetch();
  await waitForCondition(
    () => events.includes("SIGNED_OUT") && harness.store.get(sessionKey) === undefined,
    "expired session refresh teardown did not settle",
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  // The fully readable owned expired session is cleaned up, but the concurrent verifiers survive.
  expect(harness.store.get(userKey)).toBeUndefined();
  for (const [key, value] of concurrentVerifierEntries) {
    expect(harness.store.get(key)).toBe(value);
  }
  expect(events).toContain("SIGNED_OUT");
  subscription.subscription.unsubscribe();
});

it("real SDK readable owned session teardown still works while changed/malformed slots fail closed (M1)", async () => {
  const sessionKey = "sb-test-auth-token";
  const userKey = `${sessionKey}-user`;
  const storedA = makeStoredSession("user-a", "sess-a", "a");
  const storedC = makeStoredSession("user-c", "sess-c", "c");

  const harness = createAtomicBridgeHarness();
  harness.store.set(sessionKey, JSON.stringify(storedA));
  harness.store.set(userKey, JSON.stringify({ user: storedA.user }));
  const client = buildTestRendererClient(harness.bridge, okAuthFetch);
  const loaded = await client.auth.getSession();
  expect(loaded.data.session?.user.id).toBe("user-a");
  expect(harness.store.get(sessionKey)).toBe(JSON.stringify(storedA));
  const verifierKey = `${sessionKey}-code-verifier`;
  harness.store.set(verifierKey, JSON.stringify("pending-verifier"));
  await (client.auth as unknown as { _removeSession: () => Promise<void> })._removeSession();
  expect(harness.store.get(sessionKey)).toBeUndefined();
  expect(harness.store.get(userKey)).toBeUndefined();
  expect(harness.store.get(verifierKey)).toBe(JSON.stringify("pending-verifier"));

  // A different session written directly into storage after the SDK snapshot was loaded is
  // never self-matched/deleted by an internal no-context teardown.
  const concurrentHarness = createAtomicBridgeHarness();
  concurrentHarness.store.set(sessionKey, JSON.stringify(storedA));
  concurrentHarness.store.set(userKey, JSON.stringify({ user: storedA.user }));
  concurrentHarness.store.set(verifierKey, JSON.stringify("pending-verifier"));
  const concurrentClient = buildTestRendererClient(concurrentHarness.bridge, okAuthFetch);
  expect((await concurrentClient.auth.getSession()).data.session?.user.id).toBe("user-a");
  concurrentHarness.store.set(sessionKey, JSON.stringify(storedC));
  await (
    concurrentClient.auth as unknown as { _removeSession: () => Promise<void> }
  )._removeSession();
  expect(concurrentHarness.store.get(sessionKey)).toBe(JSON.stringify(storedC));
  expect(concurrentHarness.store.get(userKey)).toBe(JSON.stringify({ user: storedA.user }));
  expect(concurrentHarness.store.get(verifierKey)).toBe(JSON.stringify("pending-verifier"));
});

it("real SDK successful PKCE code exchange clears the exchanged flow verifier state and keeps concurrent flows (R1)", async () => {
  const sessionKey = "sb-test-auth-token";
  const indexKey = `${sessionKey}-flows-code-verifier`;
  const legacyKey = `${sessionKey}-code-verifier`;
  const slotKey = (flowId: string) => `${sessionKey}-flow-${flowId}-code-verifier`;
  const harness = createAtomicBridgeHarness();
  const client = buildTestRendererClient(harness.bridge, okAuthFetch);

  const first = await client.auth.signInWithOAuth({
    provider: "github",
    options: { redirectTo: "http://127.0.0.1:4321/auth/callback", skipBrowserRedirect: true },
  });
  expect(first.error).toBeNull();
  const firstFlowId = (first.data as { flowId?: string }).flowId;
  expect(firstFlowId).toBeTruthy();
  const second = await client.auth.signInWithOAuth({
    provider: "github",
    options: { redirectTo: "http://127.0.0.1:4321/auth/callback", skipBrowserRedirect: true },
  });
  expect(second.error).toBeNull();
  const secondFlowId = (second.data as { flowId?: string }).flowId;
  expect(secondFlowId).toBeTruthy();
  if (!firstFlowId || !secondFlowId) throw new Error("expected flow ids");
  expect(JSON.parse(harness.store.get(indexKey) ?? "null")).toEqual([firstFlowId, secondFlowId]);
  expect(harness.store.has(slotKey(firstFlowId))).toBe(true);
  expect(harness.store.has(slotKey(secondFlowId))).toBe(true);
  const legacyBefore = harness.store.get(legacyKey);
  expect(legacyBefore).toBeTruthy();

  const exchangedFirst = await client.auth.exchangeCodeForSession("oauth-code-1", {
    flowId: firstFlowId,
  });
  expect(exchangedFirst.error).toBeNull();
  // Only the exchanged flow's slot/index entry is removed; the other pending flow stays.
  expect(harness.store.has(slotKey(firstFlowId))).toBe(false);
  expect(JSON.parse(harness.store.get(indexKey) ?? "null")).toEqual([secondFlowId]);
  expect(harness.store.has(slotKey(secondFlowId))).toBe(true);
  expect(harness.store.get(legacyKey)).toBe(legacyBefore);

  const exchangedSecond = await client.auth.exchangeCodeForSession("oauth-code-2", {
    flowId: secondFlowId,
  });
  expect(exchangedSecond.error).toBeNull();
  expect(harness.store.has(slotKey(secondFlowId))).toBe(false);
  expect(harness.store.has(indexKey)).toBe(false);
  expect(harness.store.has(legacyKey)).toBe(false);
  expect([...harness.store.keys()].filter((key) => key.includes("code-verifier"))).toEqual([]);
});

it("real SDK failed PKCE code exchange also clears the failed flow verifier state without touching other flows (R1)", async () => {
  const sessionKey = "sb-test-auth-token";
  const indexKey = `${sessionKey}-flows-code-verifier`;
  const legacyKey = `${sessionKey}-code-verifier`;
  const slotKey = (flowId: string) => `${sessionKey}-flow-${flowId}-code-verifier`;
  const failingExchangeFetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/token")) {
      return new Response(
        JSON.stringify({
          code: "invalid_grant",
          error: "invalid_grant",
          msg: "Invalid PKCE code verifier",
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const harness = createAtomicBridgeHarness();
  const client = buildTestRendererClient(harness.bridge, failingExchangeFetch);
  const oauth = (flow: number) =>
    client.auth.signInWithOAuth({
      provider: "github",
      options: {
        redirectTo: `http://127.0.0.1:4321/auth/callback?attempt=${flow}`,
        skipBrowserRedirect: true,
      },
    });
  const first = await oauth(1);
  const second = await oauth(2);
  const firstFlowId = (first.data as { flowId?: string }).flowId;
  const secondFlowId = (second.data as { flowId?: string }).flowId;
  expect(firstFlowId).toBeTruthy();
  expect(secondFlowId).toBeTruthy();
  if (!firstFlowId || !secondFlowId) throw new Error("expected flow ids");
  expect(JSON.parse(harness.store.get(indexKey) ?? "null")).toEqual([firstFlowId, secondFlowId]);

  const failedFirst = await client.auth.exchangeCodeForSession("bad-code-1", {
    flowId: firstFlowId,
  });
  expect(failedFirst.error).toBeTruthy();
  expect(harness.store.has(slotKey(firstFlowId))).toBe(false);
  expect(JSON.parse(harness.store.get(indexKey) ?? "null")).toEqual([secondFlowId]);
  expect(harness.store.has(slotKey(secondFlowId))).toBe(true);
  expect(harness.store.has(legacyKey)).toBe(true);

  const failedSecond = await client.auth.exchangeCodeForSession("bad-code-2", {
    flowId: secondFlowId,
  });
  expect(failedSecond.error).toBeTruthy();
  expect([...harness.store.keys()].filter((key) => key.includes("code-verifier"))).toEqual([]);
});

it("preload adapter propagates IPC read failures and preserves A/-user/verifier fail-closed (P2-1)", async () => {
  const sessionKey = "sb-test-auth-token";
  const userKey = `${sessionKey}-user`;
  const verifierKey = `${sessionKey}-code-verifier`;
  const storedA = makeStoredSession("user-a", "sess-a", "a");
  const sessionRaw = JSON.stringify(storedA);
  const userRaw = JSON.stringify({ user: storedA.user });

  // Read failure must reject instead of being converted into an absent (null) slot.
  let failSessionRead = false;
  const adapterHarness = createAtomicBridgeHarness({
    onGetItem: (key) => {
      if (failSessionRead && key === sessionKey) {
        throw new Error("auth storage read IPC unavailable");
      }
    },
  });
  adapterHarness.store.set(sessionKey, sessionRaw);
  adapterHarness.store.set(userKey, userRaw);
  adapterHarness.store.set(verifierKey, JSON.stringify("pending-verifier"));
  const adapter = createPreloadStorageAdapter(adapterHarness.bridge);
  failSessionRead = true;
  await expect(adapter.getItem(sessionKey)).rejects.toThrow("auth storage read IPC unavailable");
  const readClient = buildTestRendererClient(adapterHarness.bridge);
  const read = await readStoredAuthSession(readClient);
  expect(read.managed).toBe(true);
  expect(read.readFailed).toBe(true);
  expect(read.unparseable).toBe(true);
  expect(read.session).toBeNull();
  expect(adapterHarness.store.get(sessionKey)).toBe(sessionRaw);

  // No-context teardown with a failing session read preserves valid A and companions.
  failSessionRead = false;
  const teardownHarness = createAtomicBridgeHarness({
    onGetItem: (key) => {
      if (failSessionRead && key === sessionKey) {
        throw new Error("auth storage read IPC unavailable");
      }
    },
  });
  teardownHarness.store.set(sessionKey, sessionRaw);
  teardownHarness.store.set(userKey, userRaw);
  teardownHarness.store.set(verifierKey, JSON.stringify("pending-verifier"));
  const teardownPkce = createPkceSafeStorage(createPreloadStorageAdapter(teardownHarness.bridge));
  expect(await teardownPkce.storage.getItem(sessionKey)).toBe(sessionRaw);
  failSessionRead = true;
  await teardownPkce.storage.removeItem(sessionKey);
  await teardownPkce.storage.removeItem(userKey);
  await teardownPkce.storage.removeItem(verifierKey);
  expect(teardownHarness.store.get(sessionKey)).toBe(sessionRaw);
  expect(teardownHarness.store.get(userKey)).toBe(userRaw);
  expect(teardownHarness.store.get(verifierKey)).toBe(JSON.stringify("pending-verifier"));
  expect(teardownHarness.legacyRemoveCalls).not.toContain(sessionKey);
  expect(teardownHarness.legacyRemoveCalls).not.toContain(userKey);
  expect(teardownHarness.legacyRemoveCalls).not.toContain(verifierKey);

  // Companion cleanup after old A was removed must preserve -user when the parent-session
  // read throws (previously the adapter turned this into null and deleted the companion).
  failSessionRead = false;
  const companionHarness = createAtomicBridgeHarness({
    onGetItem: (key) => {
      if (failSessionRead && key === sessionKey) {
        throw new Error("auth storage read IPC unavailable");
      }
    },
  });
  companionHarness.store.set(sessionKey, sessionRaw);
  companionHarness.store.set(userKey, userRaw);
  companionHarness.store.set(verifierKey, JSON.stringify("pending-verifier"));
  const companionPkce = createPkceSafeStorage(createPreloadStorageAdapter(companionHarness.bridge));
  expect(await companionPkce.storage.getItem(sessionKey)).toBe(sessionRaw);
  await companionPkce.storage.removeItem(sessionKey);
  expect(companionHarness.store.has(sessionKey)).toBe(false);
  failSessionRead = true;
  await companionPkce.storage.removeItem(userKey);
  expect(companionHarness.store.get(userKey)).toBe(userRaw);
  expect(companionHarness.store.get(verifierKey)).toBe(JSON.stringify("pending-verifier"));
  expect(companionHarness.legacyRemoveCalls).not.toContain(userKey);
});

it("atomic companion removal preserves a concurrent same-user login persisted after final read (P2-1)", async () => {
  const sessionKey = "sb-test-auth-token";
  const userKey = `${sessionKey}-user`;
  const storedA = makeStoredSession("user-a", "sess-a", "a");
  const storedA2 = makeStoredSession("user-a", "sess-a2", "new-login-same-user");
  const oldUserRaw = JSON.stringify({ user: storedA.user });
  const newUserRaw = JSON.stringify({
    user: { ...storedA2.user, email: "new-login@example.com" },
  });
  let planted = false;
  const harness = createAtomicBridgeHarness({
    beforeAtomicRemove: (key) => {
      if (key === userKey && !planted) {
        // A concurrent new same-user login persists its full session and companion after the
        // renderer's final session read but before the main-process atomic -user removal.
        planted = true;
        harness.store.set(sessionKey, JSON.stringify(storedA2));
        harness.store.set(userKey, newUserRaw);
      }
    },
  });
  harness.store.set(sessionKey, JSON.stringify(storedA));
  harness.store.set(userKey, oldUserRaw);
  const pkce = createPkceSafeStorage(createPreloadStorageAdapter(harness.bridge));
  expect(await pkce.storage.getItem(sessionKey)).toBe(JSON.stringify(storedA));
  await pkce.storage.removeItem(sessionKey);
  expect(harness.store.has(sessionKey)).toBe(false);
  await pkce.storage.removeItem(userKey);
  expect(planted).toBe(true);
  expect(harness.store.get(sessionKey)).toBe(JSON.stringify(storedA2));
  expect(harness.store.get(userKey)).toBe(newUserRaw);
});

it("real SDK delayed PKCE index read: concurrent exchange success cleans its own verifier and keeps other flow (NB1)", async () => {
  const sessionKey = "sb-test-auth-token";
  const indexKey = `${sessionKey}-flows-code-verifier`;
  const legacyKey = `${sessionKey}-code-verifier`;
  const slotKey = (flowId: string) => `${sessionKey}-flow-${flowId}-code-verifier`;
  const storedA = makeStoredSession("user-a", "sess-a", "a");
  let delayIndex = false;
  let releaseIndex!: () => void;
  const indexGate = new Promise<void>((resolve) => {
    releaseIndex = resolve;
  });
  let markIndexStarted!: () => void;
  const indexStarted = new Promise<void>((resolve) => {
    markIndexStarted = resolve;
  });
  const harness = createAtomicBridgeHarness({
    onGetItem: async (key) => {
      if (key === indexKey && delayIndex) {
        delayIndex = false;
        markIndexStarted();
        await indexGate;
      }
    },
  });
  harness.store.set(sessionKey, JSON.stringify(storedA));
  harness.store.set(`${sessionKey}-user`, JSON.stringify({ user: storedA.user }));
  const successFetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/token")) {
      const sessionB = makeStoredSession("user-b", "sess-b", "exchange-success");
      return new Response(
        JSON.stringify({
          access_token: sessionB.access_token,
          token_type: "bearer",
          expires_in: 3600,
          refresh_token: sessionB.refresh_token,
          user: sessionB.user,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const client = buildTestRendererClient(harness.bridge, successFetch);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const first = await client.auth.signInWithOAuth({
    provider: "github",
    options: { redirectTo: "http://127.0.0.1:4321/cb?f=1", skipBrowserRedirect: true },
  });
  const second = await client.auth.signInWithOAuth({
    provider: "github",
    options: { redirectTo: "http://127.0.0.1:4321/cb?f=2", skipBrowserRedirect: true },
  });
  const firstFlow = (first.data as { flowId?: string }).flowId;
  const secondFlow = (second.data as { flowId?: string }).flowId;
  if (!firstFlow || !secondFlow) throw new Error("expected two PKCE flow ids");
  expect(harness.store.has(slotKey(firstFlow))).toBe(true);
  expect(harness.store.has(slotKey(secondFlow))).toBe(true);

  delayIndex = true;
  const teardown = (
    client.auth as unknown as { _removeSession: () => Promise<void> }
  )._removeSession();
  await indexStarted;
  // Wait for the exchange (and its own verifier cleanup) to finish before releasing the
  // delayed teardown index read so the old race is actually exercised on both outcomes.
  const exchanged = await client.auth.exchangeCodeForSession("oauth-success-code", {
    flowId: firstFlow,
  });
  releaseIndex();
  await teardown;
  expect(exchanged.error).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 0));

  // Concurrent successful exchange owns the session it persisted; teardown's sweep did not
  // wipe the other in-flight flow or leave the exchanged flow's verifier behind.
  expect(harness.store.get(sessionKey)).toBeTruthy();
  expect(JSON.parse(harness.store.get(sessionKey) ?? "null").user?.id).toBe("user-b");
  expect(harness.store.has(slotKey(firstFlow))).toBe(false);
  expect(harness.store.has(slotKey(secondFlow))).toBe(true);
  expect(JSON.parse(harness.store.get(indexKey) ?? "null")).toEqual([secondFlow]);
  expect(harness.store.has(legacyKey)).toBe(true);
});

it("real SDK delayed PKCE index read: concurrent exchange failure cleans its own verifier and keeps other flow (NB1)", async () => {
  const sessionKey = "sb-test-auth-token";
  const indexKey = `${sessionKey}-flows-code-verifier`;
  const legacyKey = `${sessionKey}-code-verifier`;
  const slotKey = (flowId: string) => `${sessionKey}-flow-${flowId}-code-verifier`;
  const storedA = makeStoredSession("user-a", "sess-a", "a");
  let delayIndex = false;
  let releaseIndex!: () => void;
  const indexGate = new Promise<void>((resolve) => {
    releaseIndex = resolve;
  });
  let markIndexStarted!: () => void;
  const indexStarted = new Promise<void>((resolve) => {
    markIndexStarted = resolve;
  });
  const harness = createAtomicBridgeHarness({
    onGetItem: async (key) => {
      if (key === indexKey && delayIndex) {
        delayIndex = false;
        markIndexStarted();
        await indexGate;
      }
    },
  });
  harness.store.set(sessionKey, JSON.stringify(storedA));
  harness.store.set(`${sessionKey}-user`, JSON.stringify({ user: storedA.user }));
  const failingFetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/token")) {
      return new Response(
        JSON.stringify({
          code: "invalid_grant",
          error: "invalid_grant",
          msg: "Invalid PKCE code verifier",
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const client = buildTestRendererClient(harness.bridge, failingFetch);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const first = await client.auth.signInWithOAuth({
    provider: "github",
    options: { redirectTo: "http://127.0.0.1:4321/cb?f=1", skipBrowserRedirect: true },
  });
  const second = await client.auth.signInWithOAuth({
    provider: "github",
    options: { redirectTo: "http://127.0.0.1:4321/cb?f=2", skipBrowserRedirect: true },
  });
  const firstFlow = (first.data as { flowId?: string }).flowId;
  const secondFlow = (second.data as { flowId?: string }).flowId;
  if (!firstFlow || !secondFlow) throw new Error("expected two PKCE flow ids");

  delayIndex = true;
  const teardown = (
    client.auth as unknown as { _removeSession: () => Promise<void> }
  )._removeSession();
  await indexStarted;
  const exchanged = await client.auth.exchangeCodeForSession("oauth-failing-code", {
    flowId: firstFlow,
  });
  releaseIndex();
  await teardown;
  expect(exchanged.error).toBeTruthy();
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(harness.store.get(sessionKey)).toBeUndefined();
  expect(harness.store.has(slotKey(firstFlow))).toBe(false);
  expect(harness.store.has(slotKey(secondFlow))).toBe(true);
  expect(JSON.parse(harness.store.get(indexKey) ?? "null")).toEqual([secondFlow]);
  expect(harness.store.has(legacyKey)).toBe(true);
});

it("delayed teardown index return plus a read-only first-slot read never authorizes sweep deletion (narrow)", async () => {
  const sessionKey = "sb-test-auth-token";
  const indexKey = `${sessionKey}-flows-code-verifier`;
  const legacyKey = `${sessionKey}-code-verifier`;
  const userKey = `${sessionKey}-user`;
  const slotKey = (flowId: string) => `${sessionKey}-flow-${flowId}-code-verifier`;
  const storedA = makeStoredSession("user-a", "sess-a", "a");
  const map = new Map<string, string>([
    [sessionKey, JSON.stringify(storedA)],
    [userKey, JSON.stringify({ user: storedA.user })],
    [slotKey("flowB"), JSON.stringify("verifier-B")],
    [slotKey("flowC"), JSON.stringify("verifier-C")],
    [indexKey, JSON.stringify(["flowB", "flowC"])],
    [legacyKey, JSON.stringify("verifier-C")],
  ]);
  let delayIndex = false;
  let releaseIndex!: () => void;
  const indexGate = new Promise<void>((resolve) => {
    releaseIndex = resolve;
  });
  let markIndexStarted!: () => void;
  const indexStarted = new Promise<void>((resolve) => {
    markIndexStarted = resolve;
  });
  const backing: SupportedStorage = {
    getItem: async (key) => {
      if (key === indexKey && delayIndex) {
        delayIndex = false;
        markIndexStarted();
        await indexGate;
      }
      return map.get(key) ?? null;
    },
    setItem: async (key, value) => {
      map.set(key, value);
    },
    removeItem: async (key) => {
      map.delete(key);
    },
  };
  const pkce = createPkceSafeStorage(backing);
  // Snapshot the session through the adapter, then start a no-context `_removeSession`
  // style teardown whose index read is delayed.
  expect(await pkce.storage.getItem(sessionKey)).toBe(JSON.stringify(storedA));
  await pkce.storage.removeItem(sessionKey);
  expect(map.has(sessionKey)).toBe(false);

  delayIndex = true;
  const teardown = (async () => {
    const indexRaw = await pkce.storage.getItem(indexKey);
    const ids = JSON.parse(indexRaw ?? "[]") as string[];
    for (const id of ids) {
      await pkce.storage.removeItem(slotKey(id));
    }
    await pkce.storage.removeItem(indexKey);
    await pkce.storage.removeItem(legacyKey);
    await pkce.storage.removeItem(userKey);
  })();
  await indexStarted;
  releaseIndex();
  // Within 0-3 microtasks after the delayed teardown index returns, only read the first
  // slot (no cleanup removal by that flow). This must not authorize the sweep to delete it.
  const readOnlySlotRead = pkce.storage.getItem(slotKey("flowB"));
  await teardown;
  expect(await readOnlySlotRead).toBe(JSON.stringify("verifier-B"));

  expect(map.get(slotKey("flowB"))).toBe(JSON.stringify("verifier-B"));
  expect(map.get(slotKey("flowC"))).toBe(JSON.stringify("verifier-C"));
  expect(map.get(indexKey)).toBe(JSON.stringify(["flowB", "flowC"]));
  expect(map.get(legacyKey)).toBe(JSON.stringify("verifier-C"));
  expect(map.has(userKey)).toBe(false);
});

it("real SDK legacy split-user migration cleans up the companion -user record and keeps the session (N1)", async () => {
  const sessionKey = "sb-test-auth-token";
  const userKey = `${sessionKey}-user`;
  const harness = createAtomicBridgeHarness();
  const stored = makeStoredSession("user-a", "sess-a", "legacy-split");
  const user = stored.user;
  const legacySession = { ...stored } as Record<string, unknown>;
  delete legacySession.user;
  expect(legacySession).not.toHaveProperty("user");
  harness.store.set(sessionKey, JSON.stringify(legacySession));
  harness.store.set(userKey, JSON.stringify({ user }));

  buildTestRendererClient(harness.bridge, okAuthFetch);
  await waitForCondition(() => {
    if (harness.store.get(userKey) !== undefined) return false;
    const raw = harness.store.get(sessionKey);
    if (!raw) return false;
    try {
      const parsed = JSON.parse(raw) as { user?: { id?: string } };
      return parsed.user?.id === "user-a";
    } catch {
      return false;
    }
  }, "SDK legacy split-user migration did not complete");

  const migratedRaw = harness.store.get(sessionKey);
  expect(migratedRaw).toBeTruthy();
  const migrated = JSON.parse(migratedRaw ?? "null") as {
    access_token?: string;
    user?: { id?: string; email?: string };
  };
  expect(migrated.access_token).toBe(stored.access_token);
  expect(migrated.user?.id).toBe("user-a");
  expect(migrated.user?.email).toBe("user-a@example.com");
  expect(harness.store.get(userKey)).toBeUndefined();
  expect(harness.atomicCalls.some((call) => call.key === userKey)).toBe(true);
  expect(harness.legacyRemoveCalls).not.toContain(userKey);
});

it("no-context -user cleanup preserves a companion that does not belong to the loaded session (N1)", async () => {
  const sessionKey = "sb-test-auth-token";
  const userKey = `${sessionKey}-user`;
  const storedA = makeStoredSession("user-a", "sess-a", "a");
  const storedA2 = makeStoredSession("user-a", "sess-a2", "a-new-generation");

  // Different userId: a new login C's -user record must survive a stale cleanup.
  const otherUserHarness = createAtomicBridgeHarness();
  const userC = { ...storedA.user, id: "user-c", email: "user-c@example.com" };
  otherUserHarness.store.set(sessionKey, JSON.stringify(storedA));
  otherUserHarness.store.set(userKey, JSON.stringify({ user: userC }));
  const otherUserPkce = createPkceSafeStorage(createPreloadStorageAdapter(otherUserHarness.bridge));
  expect(await otherUserPkce.storage.getItem(sessionKey)).toBe(JSON.stringify(storedA));
  const otherUserRaw = JSON.stringify({ user: userC });
  await otherUserPkce.storage.removeItem(userKey);
  expect(otherUserHarness.store.get(userKey)).toBe(otherUserRaw);
  expect(otherUserHarness.atomicCalls.some((call) => call.key === userKey)).toBe(false);

  // Same userId but a newer login generation (session raw changed outside the SDK snapshot):
  // fail closed and keep the companion.
  const changedHarness = createAtomicBridgeHarness();
  const userRaw = JSON.stringify({ user: storedA.user });
  changedHarness.store.set(sessionKey, JSON.stringify(storedA));
  changedHarness.store.set(userKey, userRaw);
  const changedPkce = createPkceSafeStorage(createPreloadStorageAdapter(changedHarness.bridge));
  expect(await changedPkce.storage.getItem(sessionKey)).toBe(JSON.stringify(storedA));
  changedHarness.store.set(sessionKey, JSON.stringify(storedA2));
  await changedPkce.storage.removeItem(userKey);
  expect(changedHarness.store.get(userKey)).toBe(userRaw);
  expect(changedHarness.atomicCalls.some((call) => call.key === userKey)).toBe(false);
});

it("no-context teardown keeps other in-flight flow verifiers when concurrent slot/legacy reads span an async index read (NB1)", async () => {
  const sessionKey = "sb-test-auth-token";
  const indexKey = `${sessionKey}-flows-code-verifier`;
  const legacyKey = `${sessionKey}-code-verifier`;
  const slotKey = (flowId: string) => `${sessionKey}-flow-${flowId}-code-verifier`;
  const storedA = makeStoredSession("user-a", "sess-a", "a");
  const map = new Map<string, string>();
  map.set(sessionKey, JSON.stringify(storedA));
  map.set(slotKey("flowB"), JSON.stringify("verifier-B"));
  map.set(slotKey("flowC"), JSON.stringify("verifier-C"));
  map.set(indexKey, JSON.stringify(["flowB", "flowC"]));
  map.set(legacyKey, JSON.stringify("verifier-C"));
  map.set(`${sessionKey}-user`, JSON.stringify({ user: storedA.user }));

  let delayIndexRead = false;
  const backing: SupportedStorage = {
    getItem: async (key) => {
      if (key === indexKey && delayIndexRead) {
        // Production preload IPC reads are async; allow concurrent flow traffic while
        // removeAllPKCEVerifiers is awaiting the flow index.
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return map.get(key) ?? null;
    },
    setItem: async (key, value) => {
      map.set(key, value);
    },
    removeItem: async (key) => {
      map.delete(key);
    },
  };
  const pkce = createPkceSafeStorage(backing);
  expect(await pkce.storage.getItem(sessionKey)).toBe(JSON.stringify(storedA));

  const removeSequence = (async () => {
    // Mirrors SDK _removeSession: session key, removeAllPKCEVerifiers, trailing -user.
    await pkce.storage.removeItem(sessionKey);
    delayIndexRead = true;
    const indexRaw = await pkce.storage.getItem(indexKey);
    const ids = JSON.parse(indexRaw ?? "[]") as string[];
    for (const id of ids) {
      await pkce.storage.removeItem(slotKey(id));
    }
    await pkce.storage.removeItem(indexKey);
    await pkce.storage.removeItem(legacyKey);
    await pkce.storage.removeItem(`${sessionKey}-user`);
  })();
  const concurrentFlowReads = (async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    // Concurrent flow B retrieve/remove read its slot and legacy key during the teardown.
    expect(await pkce.storage.getItem(slotKey("flowB"))).toBe(JSON.stringify("verifier-B"));
    expect(await pkce.storage.getItem(legacyKey)).toBe(JSON.stringify("verifier-C"));
  })();
  await Promise.all([removeSequence, concurrentFlowReads]);

  // The concurrent reads must not close the suppression window: B, C, index and legacy stay.
  expect(map.get(slotKey("flowB"))).toBe(JSON.stringify("verifier-B"));
  expect(map.get(slotKey("flowC"))).toBe(JSON.stringify("verifier-C"));
  expect(map.get(indexKey)).toBe(JSON.stringify(["flowB", "flowC"]));
  expect(map.get(legacyKey)).toBe(JSON.stringify("verifier-C"));
  expect(map.has(`${sessionKey}-user`)).toBe(false);
});

it("bare session-key undo and empty-slot removal do not suppress same-task single-flow PKCE cleanup (NB4)", async () => {
  const sessionKey = "sb-test-auth-token";
  const indexKey = `${sessionKey}-flows-code-verifier`;
  const legacyKey = `${sessionKey}-code-verifier`;
  const slotKey = (flowId: string) => `${sessionKey}-flow-${flowId}-code-verifier`;
  const storedA = makeStoredSession("user-a", "sess-a", "a");

  const runSingleFlowCleanupAfterSessionRemove = async (seedSession: "undo" | "empty") => {
    const map = new Map<string, string>();
    map.set(slotKey("flowB"), JSON.stringify("verifier-B"));
    map.set(slotKey("flowC"), JSON.stringify("verifier-C"));
    map.set(indexKey, JSON.stringify(["flowB", "flowC"]));
    map.set(legacyKey, JSON.stringify("verifier-B"));
    map.set(`${sessionKey}-user`, JSON.stringify({ user: storedA.user }));
    const backing: SupportedStorage = {
      getItem: async (key) => map.get(key) ?? null,
      setItem: async (key, value) => {
        map.set(key, value);
      },
      removeItem: async (key) => {
        map.delete(key);
      },
    };
    const pkce = createPkceSafeStorage(backing);
    if (seedSession === "undo") {
      // Commit-guard undo shape: a just-saved session key is removed directly with no
      // trailing removeAllPKCEVerifiers/-user sequence.
      await pkce.storage.setItem(sessionKey, JSON.stringify(storedA));
    } else {
      expect(await pkce.storage.getItem(sessionKey)).toBeNull();
    }
    await pkce.storage.removeItem(sessionKey);
    // Same task/microtask single-flow cleanup (removePKCEVerifier for flowB), no timer wait.
    const slotRaw = await pkce.storage.getItem(slotKey("flowB"));
    expect(slotRaw).toBe(JSON.stringify("verifier-B"));
    await pkce.storage.removeItem(slotKey("flowB"));
    const indexRaw = await pkce.storage.getItem(indexKey);
    const remaining = (JSON.parse(indexRaw ?? "[]") as string[]).filter((id) => id !== "flowB");
    expect(remaining).toEqual(["flowC"]);
    await pkce.storage.setItem(indexKey, JSON.stringify(remaining));
    if ((await pkce.storage.getItem(legacyKey)) === slotRaw) {
      await pkce.storage.removeItem(legacyKey);
    }
    expect(map.get(slotKey("flowB"))).toBeUndefined();
    expect(map.get(slotKey("flowC"))).toBe(JSON.stringify("verifier-C"));
    expect(map.get(indexKey)).toBe(JSON.stringify(["flowC"]));
    expect(map.get(legacyKey)).toBeUndefined();
  };

  await runSingleFlowCleanupAfterSessionRemove("undo");
  await runSingleFlowCleanupAfterSessionRemove("empty");
});

it("no-context -user cleanup preserves same-user full-session and concurrent new-login companions (NB2)", async () => {
  const sessionKey = "sb-test-auth-token";
  const userKey = `${sessionKey}-user`;
  const storedA = makeStoredSession("user-a", "sess-a", "a");
  const fullRaw = JSON.stringify(storedA);
  const newUserRaw = JSON.stringify({
    user: { ...storedA.user, email: "new-login@example.com" },
  });

  // Legacy split-user exemption must not match a normal full session containing `user`
  // even when the companion has the same userId and no session was removed in sequence.
  const fullSessionHarness = createAtomicBridgeHarness();
  fullSessionHarness.store.set(sessionKey, fullRaw);
  fullSessionHarness.store.set(userKey, newUserRaw);
  const fullSessionPkce = createPkceSafeStorage(
    createPreloadStorageAdapter(fullSessionHarness.bridge),
  );
  expect(await fullSessionPkce.storage.getItem(sessionKey)).toBe(fullRaw);
  await fullSessionPkce.storage.removeItem(userKey);
  expect(fullSessionHarness.store.get(userKey)).toBe(newUserRaw);
  expect(fullSessionHarness.atomicCalls.some((call) => call.key === userKey)).toBe(false);

  // An old teardown removed session A, then a concurrent new login re-persisted a full
  // same-user session and its `-user` companion before the trailing `-user` cleanup.
  const concurrentHarness = createAtomicBridgeHarness();
  concurrentHarness.store.set(sessionKey, fullRaw);
  concurrentHarness.store.set(userKey, JSON.stringify({ user: storedA.user }));
  const concurrentPkce = createPkceSafeStorage(
    createPreloadStorageAdapter(concurrentHarness.bridge),
  );
  expect(await concurrentPkce.storage.getItem(sessionKey)).toBe(fullRaw);
  await concurrentPkce.storage.removeItem(sessionKey);
  expect(concurrentHarness.store.has(sessionKey)).toBe(false);
  const storedA2 = makeStoredSession("user-a", "sess-a2", "a2");
  const newSessionRaw = JSON.stringify(storedA2);
  concurrentHarness.store.set(sessionKey, newSessionRaw);
  concurrentHarness.store.set(userKey, newUserRaw);
  await concurrentPkce.storage.removeItem(userKey);
  expect(concurrentHarness.store.get(sessionKey)).toBe(newSessionRaw);
  expect(concurrentHarness.store.get(userKey)).toBe(newUserRaw);
  expect(concurrentHarness.atomicCalls.some((call) => call.key === userKey)).toBe(false);
});

it("real SDK expired persisted session reports expired and cleans up via SIGNED_OUT after rejected refresh (M2)", async () => {
  const sessionKey = "sb-test-auth-token";
  const userKey = `${sessionKey}-user`;
  const harness = createAtomicBridgeHarness();
  const expiredA = makeExpiredStoredSession("user-a", "sess-a", "expired-a");
  harness.store.set(sessionKey, JSON.stringify(expiredA));
  harness.store.set(userKey, JSON.stringify({ user: expiredA.user }));
  let releaseFetch!: () => void;
  const fetchGate = new Promise<void>((resolve) => {
    releaseFetch = resolve;
  });
  let signalStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    signalStarted = resolve;
  });
  const deferredInvalidGrantFetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/token")) {
      signalStarted();
      await fetchGate;
      return new Response(
        JSON.stringify({
          code: "invalid_grant",
          error: "invalid_grant",
          msg: "Invalid Refresh Token: Refresh Token Not Found",
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const client = buildTestRendererClient(harness.bridge, deferredInvalidGrantFetch);
  await started;
  const before = await readStoredAuthSession(client);
  expect(before.managed).toBe(true);
  expect(before.session?.user.id).toBe("user-a");
  expect(before.expired).toBe(true);
  expect(isSessionExpired(before.session)).toBe(true);
  const events: Array<[string, string | null]> = [];
  const { data: subscription } = client.auth.onAuthStateChange((event, session) => {
    events.push([event, session?.user?.id ?? null]);
  });
  releaseFetch();
  await waitForCondition(
    () =>
      events.some(([event]) => event === "SIGNED_OUT") &&
      events.some(([event, userId]) => event === "INITIAL_SESSION" && userId === null),
    "SDK rejected-refresh cleanup/SIGNED_OUT did not fire",
  );
  const after = await readStoredAuthSession(client);
  expect(after.session).toBeNull();
  expect(after.expired).toBe(false);
  expect(after.raw ?? null).toBeNull();
  expect(events).toContainEqual(["SIGNED_OUT", null]);
  subscription.subscription.unsubscribe();
});

it("real SDK readable unexpired session stays valid and a successful refresh produces a usable session (M2)", async () => {
  const sessionKey = "sb-test-auth-token";
  const userKey = `${sessionKey}-user`;
  const storedA = makeStoredSession("user-a", "sess-a", "a");

  const harness = createAtomicBridgeHarness();
  harness.store.set(sessionKey, JSON.stringify(storedA));
  harness.store.set(userKey, JSON.stringify({ user: storedA.user }));
  const client = buildTestRendererClient(harness.bridge, okAuthFetch);
  const read = await readStoredAuthSession(client);
  expect(read.expired).toBe(false);
  expect(read.session?.user.id).toBe("user-a");
  const loaded = await client.auth.getSession();
  expect(loaded.data.session?.user.id).toBe("user-a");
  expect(harness.store.get(sessionKey)).toBe(JSON.stringify(storedA));

  const now = Math.floor(Date.now() / 1000);
  const nearExpiry = makeStoredSession("user-a", "sess-a", "near");
  nearExpiry.access_token = makeSessionJwt(
    { sub: "user-a", session_id: "sess-a", exp: now + 10 },
    "near",
  );
  nearExpiry.expires_at = now + 10;
  const refreshed = makeStoredSession("user-a", "sess-a", "fresh");
  const refreshHarness = createAtomicBridgeHarness();
  refreshHarness.store.set(sessionKey, JSON.stringify(nearExpiry));
  refreshHarness.store.set(userKey, JSON.stringify({ user: nearExpiry.user }));
  const refreshFetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/token")) {
      return new Response(
        JSON.stringify({
          access_token: refreshed.access_token,
          token_type: "bearer",
          expires_in: 3600,
          refresh_token: refreshed.refresh_token,
          user: refreshed.user,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const refreshClient = buildTestRendererClient(refreshHarness.bridge, refreshFetch);
  const events: string[] = [];
  const { data: subscription } = refreshClient.auth.onAuthStateChange((event) => {
    events.push(event);
  });
  await waitForCondition(
    () => events.includes("TOKEN_REFRESHED"),
    "successful refresh did not emit TOKEN_REFRESHED",
  );
  const afterRefresh = await readStoredAuthSession(refreshClient);
  expect(afterRefresh.expired).toBe(false);
  expect(afterRefresh.session?.access_token).toBe(refreshed.access_token);
  expect(afterRefresh.session?.user.id).toBe("user-a");
  subscription.subscription.unsubscribe();
});

it("global signOut explicitly clears malformed auth slots while scope others leaves local slots untouched (N3)", async () => {
  const sessionKey = "sb-test-auth-token";
  const userKey = `${sessionKey}-user`;
  const verifierKey = `${sessionKey}-code-verifier`;

  const malformedHarness = createAtomicBridgeHarness();
  const malformedRaw = JSON.stringify({ access_token: "token-missing-fields" });
  const userRaw = JSON.stringify({ user: { id: "user-a" } });
  malformedHarness.store.set(sessionKey, malformedRaw);
  malformedHarness.store.set(userKey, userRaw);
  malformedHarness.store.set(verifierKey, JSON.stringify("pending-verifier"));
  const malformedClient = buildTestRendererClient(malformedHarness.bridge, okAuthFetch);
  const globalResult = await malformedClient.auth.signOut();
  expect(globalResult.error).toBeNull();
  expect(malformedHarness.store.get(sessionKey)).toBeUndefined();
  expect(malformedHarness.store.get(userKey)).toBeUndefined();
  expect(malformedHarness.store.get(verifierKey)).toBeUndefined();

  const otherHarness = createAtomicBridgeHarness();
  const validA = makeStoredSession("user-a", "sess-a", "a");
  const validRaw = JSON.stringify(validA);
  otherHarness.store.set(sessionKey, validRaw);
  otherHarness.store.set(userKey, JSON.stringify({ user: validA.user }));
  otherHarness.store.set(verifierKey, JSON.stringify("pending-verifier"));
  const otherClient = buildTestRendererClient(otherHarness.bridge, okAuthFetch);
  const othersResult = await otherClient.auth.signOut({ scope: "others" });
  expect(othersResult.error).toBeNull();
  // `others` only revokes other server sessions; the local session/-user/verifier stay.
  expect(otherHarness.store.get(sessionKey)).toBe(validRaw);
  expect(otherHarness.store.get(userKey)).toBe(JSON.stringify({ user: validA.user }));
  expect(otherHarness.store.get(verifierKey)).toBe(JSON.stringify("pending-verifier"));
});

it("revocation tombstones reject late canceled B, retry through a transient read error and preserve new C (P1)", async () => {
  const sessionKey = "sb-test-auth-token";
  const userKey = `${sessionKey}-user`;
  const storedB = makeStoredSession("user-b", "sess-b", "canceled-b");
  const storedC = makeStoredSession("user-a", "sess-c", "new-c-same-user");
  const matchB = createAuthSessionRemovalMatch({ sessions: [storedB] });

  // Production preload adapter path: main tombstone/atomic removal works even when a later
  // renderer read fails; a new SDK client sharing the bridge stays Guest; new C persists.
  const harness = createAtomicBridgeHarness();
  harness.store.set(sessionKey, JSON.stringify(storedB));
  harness.store.set(userKey, JSON.stringify({ user: storedB.user }));
  const client = buildTestRendererClient(harness.bridge, okAuthFetch);
  expect(isSessionRevokedForClient(client, storedB)).toBe(false);
  await revokeStoredAuthSession(client, matchB);
  expect(harness.revocationCalls.some((call) => call.key === sessionKey)).toBe(true);
  expect(harness.store.has(sessionKey)).toBe(false);
  expect(harness.store.has(userKey)).toBe(false);
  expect(isSessionRevokedForClient(client, storedB)).toBe(true);
  expect(isSessionRevokedForClient(client, storedC)).toBe(false);

  // Late canceled B write is neither accepted nor returned.
  await harness.bridge.auth.storageSetItem(sessionKey, JSON.stringify(storedB));
  expect(harness.store.has(sessionKey)).toBe(false);
  // A same-account new login C with a new sid/token is accepted and readable.
  await harness.bridge.auth.storageSetItem(sessionKey, JSON.stringify(storedC));
  expect(harness.store.get(sessionKey)).toBe(JSON.stringify(storedC));
  const rebuilt = buildTestRendererClient(harness.bridge, okAuthFetch);
  const rebuiltRead = await readStoredAuthSession(rebuilt);
  expect(rebuiltRead.session?.user.id).toBe("user-a");
  expect(rebuiltRead.session?.access_token).toBe(storedC.access_token);
  expect(isSessionRevokedForClient(rebuilt, storedC)).toBe(false);

  // Plain storage without atomic/revocation primitives still retries a one-shot read failure
  // and filters a revoked session before confirmed cleanup (guest, no usable session).
  const backing = new Map<string, string>();
  let failSessionReadOnce = false;
  let failRemoves = false;
  const storage: SupportedStorage = {
    getItem: async (key) => {
      if (key === sessionKey && failSessionReadOnce) {
        failSessionReadOnce = false;
        throw new Error("transient raw storage read failure");
      }
      return backing.get(key) ?? null;
    },
    setItem: async (key, value) => {
      backing.set(key, value);
    },
    removeItem: async (key) => {
      if (failRemoves) {
        throw new Error("storage remove failed");
      }
      backing.delete(key);
    },
  };
  const rawClient = createRendererSupabaseClient({
    config: TEST_SUPABASE_CONFIG,
    storage,
    bridge: null,
    fetch: okAuthFetch,
  });
  if (!rawClient) throw new Error("expected raw renderer client");
  // Let SDK initialization finish before seeding the canceled session and arming the
  // one-shot read failure for the cleanup retry.
  await new Promise((resolve) => setTimeout(resolve, 0));
  backing.set(sessionKey, JSON.stringify(storedB));
  backing.set(userKey, JSON.stringify({ user: storedB.user }));
  failSessionReadOnce = true;
  await revokeStoredAuthSession(rawClient, matchB);
  expect(backing.has(sessionKey)).toBe(false);
  expect(backing.has(userKey)).toBe(false);

  // Unconfirmed cleanup: even if physical removal keeps failing, the revoked session is
  // never accepted by a fresh SDK client/readback; a different new C write stays usable.
  backing.set(sessionKey, JSON.stringify(storedB));
  backing.set(userKey, JSON.stringify({ user: storedB.user }));
  const blockedStorage: SupportedStorage = {
    getItem: async (key) => backing.get(key) ?? null,
    setItem: async (key, value) => {
      backing.set(key, value);
    },
    removeItem: async () => {
      throw new Error("storage remove failed");
    },
  };
  const blockedClient = createRendererSupabaseClient({
    config: TEST_SUPABASE_CONFIG,
    storage: blockedStorage,
    bridge: null,
    fetch: okAuthFetch,
  });
  if (!blockedClient) throw new Error("expected blocked renderer client");
  await revokeStoredAuthSession(blockedClient, matchB);
  expect(backing.get(sessionKey)).toBe(JSON.stringify(storedB));
  const freshClient = createRendererSupabaseClient({
    config: TEST_SUPABASE_CONFIG,
    storage: blockedStorage,
    bridge: null,
    fetch: okAuthFetch,
  });
  if (!freshClient) throw new Error("expected fresh renderer client");
  const freshRead = await readStoredAuthSession(freshClient);
  expect(freshRead.session).toBeNull();
  expect(freshRead.raw ?? null).toBeNull();
  const sdkSession = await freshClient.auth.getSession();
  expect(sdkSession.data.session).toBeNull();
  expect(isSessionRevokedForClient(freshClient, storedB)).toBe(true);
  // New C overwrites B; the registry preserves it on read/backing even though removeItem fails.
  backing.set(sessionKey, JSON.stringify(storedC));
  expect((await readStoredAuthSession(freshClient)).session?.user.id).toBe("user-a");
  failSessionReadOnce = false;
  failRemoves = false;
});

it("keeps the missing profile diagnostic code without displaying SQL instructions", async () => {
  const client = {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
    }),
  } as unknown as SupabaseClient;
  expect(await fetchAccountProfile(client, "missing")).toEqual({
    ok: false,
    error: {
      kind: "migration-missing",
      code: "PROFILE_NOT_FOUND",
      message: "未找到账号资料，请稍后重新登录",
    },
  });
});
