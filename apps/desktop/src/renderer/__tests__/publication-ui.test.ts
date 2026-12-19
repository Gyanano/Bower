import fs from "node:fs";
import path from "node:path";
import {
  type AuthSessionRemovalMatch,
  type BowerHostBridge,
  type ComponentDetail,
  type ComponentMeta,
  doesSessionMatchRemoval,
  evaluateAuthStorageRemovalWithParent,
  isAuthSessionUserStorageKey,
  type VaultSessionRef,
} from "@bower/shared";
import type { Session, SupabaseClient, SupportedStorage } from "@supabase/supabase-js";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { App } from "@/App";
import { createSwitchCopy } from "@/components/fable/studio-selection";
import { PublishComponentDrawer } from "@/components/lab/PublishComponentDrawer";
import {
  buildSubmission,
  categoryFor,
  changeKind,
  initialForm,
  safeFeedback,
} from "@/components/lab/publication-form";
import type { PublicationContext, PublicationSource } from "@/components/lab/publication-source";
import { PublicationPanel } from "@/components/studio/PublicationPanel";
import {
  type MyCommunityEffectSummary,
  PUBLISH_CATEGORIES,
  PUBLISH_PENDING_NOTICE,
  PUBLISH_REJECT_MESSAGES,
  submitCommunityEffect,
  updateMyCommunityEffect,
} from "@/lib/community-publish";
import { SEED_EFFECTS } from "@/lib/effect-registry";
import {
  createMiniDispatchEvent,
  findMiniElements,
  MiniElement,
  setupMiniDom,
} from "./mini-dom-harness";

const supabaseMock = vi.hoisted(() => ({ current: null as SupabaseClient | null }));

function makeFakeSessionJwt(payload: Record<string, unknown>, suffix: string): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}.${suffix}`;
}
vi.mock("@/lib/supabase-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/supabase-client")>();
  return {
    ...actual,
    createRendererSupabaseClient: () => supabaseMock.current,
  };
});

const session = { vaultInstanceKey: "a".repeat(64), vaultEpoch: 3 };
const workshop = {
  kind: "workshop",
  slug: "manual",
  instanceUid: "abc",
  name: "手写组件",
  code: "  export default function Demo(){ return null }\n",
  version: 3,
  generation: 1,
  category: "navigation",
  summary: "",
  session,
} as const;
const context = (source: PublicationSource | null = workshop): PublicationContext => ({
  source,
  session,
  slug: "manual",
  instanceUid: "abc",
  version: 3,
  userId: "author",
});
const fields = {
  ...initialForm({ title: "  名称  ", category: "navigation", summary: "   " }),
  rightsDeclared: true,
};
const mine: MyCommunityEffectSummary = {
  id: "own",
  slug: "old",
  title: "旧稿",
  summary: "已有简介",
  category: "legacy",
  status: "draft",
  updatedAt: "2026-01-01",
};
function api() {
  const rpc = vi.fn(async (_name: string, _params: Record<string, unknown>) => ({
    data: { ok: true, id: "own", slug: "local", status: "pending" },
    error: null,
  }));
  const client = { rpc } as unknown as SupabaseClient;
  return {
    rpc,
    async confirm(
      opened: PublicationContext,
      current = opened,
      form = fields,
      id: string | null = null,
      records = [mine],
    ) {
      const payload = buildSubmission(opened, current, form, id, records);
      if (payload.kind === "error") return payload;
      if (payload.kind === "edit") return updateMyCommunityEffect(client, payload.input);
      return submitCommunityEffect(client, payload.input);
    },
  };
}
it("submits only explicitly selected code including a saved switch, preserving whitespace and keeping an omitted prompt empty", async () => {
  for (const code of [workshop.code, createSwitchCopy().code]) {
    for (const promptTemplate of ["", "   ", "  复现这一版\n"]) {
      const { confirm, rpc } = api();
      const opened = context({ ...workshop, code });
      await confirm(opened, opened, { ...fields, promptTemplate });
      expect(rpc).toHaveBeenCalledOnce();
      expect(rpc).toHaveBeenCalledWith(
        "submit_community_effect",
        expect.objectContaining({
          p_title: "名称",
          p_summary: "",
          p_category: "nav",
          p_code_tsx: code,
          p_prompt_template: promptTemplate.trim() ? promptTemplate : "",
          p_rights_declared: true,
          p_source_kind: "original",
          p_cover_sha256: null,
          p_cover_phash: null,
        }),
      );
    }
  }
});
it("prevents seed fallback, stale confirmation, undeclared use, and missing remix provenance before a single request", async () => {
  const { confirm, rpc } = api();
  for (const code of [undefined, "", "  \n "]) {
    for (const effectId of [undefined, SEED_EFFECTS[0]?.id]) {
      const invalid = context({ ...workshop, code, effectId } as unknown as PublicationSource);
      await confirm(invalid);
    }
  }
  const opened = context();
  for (const current of [
    context(null),
    context({ ...workshop, code: "later" }),
    context({ ...workshop, generation: 2 }),
    { ...opened, userId: null },
    { ...opened, userId: "another" },
    { ...opened, session: { ...session, vaultEpoch: 4 } },
    { ...opened, session: { ...session, vaultInstanceKey: "b".repeat(64) } },
    { ...opened, slug: "another" },
    { ...opened, instanceUid: "xyz" },
    { ...opened, version: 4 },
  ])
    await confirm(opened, current);
  await confirm(opened, opened, { ...fields, rightsDeclared: false });
  await confirm(opened, opened, { ...fields, sourceKind: "remix", sourceRef: " " });
  expect(rpc).not.toHaveBeenCalled();
});
it("keeps seven editable categories, clears unrelated values and checks Unicode limits without truncation", async () => {
  expect(PUBLISH_CATEGORIES).toEqual([
    "button",
    "text",
    "number",
    "card",
    "nav",
    "feedback",
    "surface",
  ]);
  expect(
    ["navigation", "surfaces", "data-display", "all", "pick", "mine", "unknown", ""].map(
      categoryFor,
    ),
  ).toEqual(["nav", "surface", "number", "", "", "", "", ""]);
  expect(
    changeKind(
      { ...fields, sourceRef: "link", sourceCredit: "licence", promptTemplate: "old" },
      "oss",
    ),
  ).toMatchObject({ rightsDeclared: false, sourceRef: "", sourceCredit: "", promptTemplate: "" });
  const { confirm, rpc } = api();
  const opened = context();
  for (const title of [" ", "🌿".repeat(121)]) await confirm(opened, opened, { ...fields, title });
  await confirm(opened, opened, { ...fields, summary: "🌿".repeat(2001) });
  expect(rpc).not.toHaveBeenCalled();
  const title = "🌿".repeat(120),
    summary = "🌻".repeat(2000);
  await confirm(opened, opened, {
    ...fields,
    title,
    summary,
    sourceKind: "remix",
    sourceRef: "example",
    sourceCredit: "by",
  });
  expect(rpc).toHaveBeenCalledWith(
    "submit_community_effect",
    expect.objectContaining({
      p_title: title,
      p_summary: summary,
      p_source_ref: "example",
      p_source_credit: "by",
    }),
  );
});
it("never resubmits a cloud draft, never sends the local source and allows clearing the summary", async () => {
  const { confirm, rpc } = api(),
    opened = context();
  for (const id of ["", "not-mine"]) await confirm(opened, opened, fields, id);
  for (const status of ["published", "rejected", "removed"])
    await confirm(opened, opened, fields, "own", [{ ...mine, status }]);
  expect(rpc).not.toHaveBeenCalled();
  for (const status of ["pending", "draft"]) {
    await confirm(
      opened,
      opened,
      { ...fields, rightsDeclared: false, promptTemplate: "old" },
      "own",
      [{ ...mine, status }],
    );
    expect(rpc).toHaveBeenLastCalledWith("update_my_community_effect", {
      p_effect_id: "own",
      p_title: "名称",
      p_category: "nav",
      p_summary: "",
    });
  }
  expect(rpc).toHaveBeenCalledTimes(2);
});
it("keeps the legacy effect input path independent", async () => {
  const effectId = SEED_EFFECTS[0]?.id ?? "";
  const opened = context({
    kind: "effect",
    effectId,
    params: { size: 16 },
    accentHex: null,
    name: "effect",
    category: "feedback",
    summary: "",
  });
  const payload = buildSubmission(
    opened,
    opened,
    { ...fields, promptTemplate: "wrong prompt" },
    null,
    [],
  );
  expect(payload).toMatchObject({ kind: "create", input: { effectId, params: { size: 16 } } });
  if (payload.kind === "create") {
    expect(payload.input).not.toHaveProperty("codeTsx");
    expect(payload.input).not.toHaveProperty("promptTemplate");
  }
  const { rpc, confirm } = api();
  await confirm(opened);
  const args = rpc.mock.calls[0]?.[1];
  expect(args?.p_code_tsx).toBeTruthy();
  expect(args?.p_prompt_template).toBeTruthy();
});
it("renders unselected fallback category, optional summary, and unchecked declaration with padded button labels", () => {
  const html = renderToStaticMarkup(
    React.createElement(PublishComponentDrawer, {
      open: true,
      request: context({ ...workshop, category: "old" }),
      onClose: () => undefined,
    }),
  );
  expect(html).toContain('<option value="" disabled="" selected="">请选择分类</option>');
  expect(html).not.toContain('value="feedback" selected=""');
  expect(html).toContain("简介（选填）");
  expect(html).toContain("提示词（选填");
  expect(html).toContain('data-testid="publish-rights"');
  expect(html).not.toMatch(/type="checkbox"[^>]*checked/);
  const nextButton = /<button[^>]*data-testid="publish-next-button"[^>]*>/.exec(html)?.[0] ?? "";
  expect(nextButton).toContain("px-5");
  expect(nextButton).toContain("text-center");
  const legacy = renderToStaticMarkup(
    React.createElement(PublicationPanel, {
      publication: undefined,
      componentSlug: "one",
      onChange: () => undefined,
      onOpenPublishDrawer: () => undefined,
    }),
  );
  expect(legacy).toContain("投稿或编辑已有稿件");
  for (const [code, message] of Object.entries(PUBLISH_REJECT_MESSAGES)) {
    if (!["UNKNOWN", "INVALID_RESPONSE"].includes(code)) expect(safeFeedback(code)).toBe(message);
  }
  for (const code of [
    "UNKNOWN",
    "raw issue",
    "SUPABASE_UNCONFIGURED",
    "NEW_ACCOUNT",
    "DISCLOSED_SOURCE",
    "KEYWORD_FLAG",
  ])
    expect(safeFeedback(code)).toBe("暂时无法完成操作，请稍后重试。");
  expect(safeFeedback("INVALID_RESPONSE")).toBe("请查看投稿记录，确认本次操作结果。");
});

const entrySession: VaultSessionRef = { vaultInstanceKey: "a".repeat(64), vaultEpoch: 3 };

function makeEntryDetail(
  metaOverrides: Partial<ComponentMeta> = {},
  code = "export default function EntryDemo() { return <div>entry demo</div>; }\n",
): ComponentDetail {
  return {
    meta: {
      slug: "entry-card",
      instanceUid: "11111111-1111-4111-8111-111111111111",
      name: "Entry Card",
      category: "navigation",
      framework: "react-tailwind",
      sourceInspirationIds: [],
      summary: "",
      tags: [],
      origin: "manual",
      runtimeDeps: ["react"],
      status: "draft",
      version: 3,
      createdAt: "2026-12-19T00:00:00.000Z",
      updatedAt: "2026-12-19T00:00:00.000Z",
      ...metaOverrides,
    },
    code,
  };
}

function byTestId(root: Parameters<typeof findMiniElements>[0], testId: string): MiniElement[] {
  return findMiniElements(root, (el) => el.getAttribute("data-testid") === testId);
}

const miniValueSetter = Object.getOwnPropertyDescriptor(MiniElement.prototype, "value")?.set;

function setFieldValue(element: MiniElement | undefined, value: string) {
  expect(element).toBeDefined();
  if (!element) return;
  React.act(() => {
    element.dispatchEvent(createMiniDispatchEvent("focusin", { bubbles: true }));
    miniValueSetter?.call(element, value);
    element.dispatchEvent(createMiniDispatchEvent("input", { bubbles: true }));
    element.dispatchEvent(createMiniDispatchEvent("keyup", { bubbles: true }));
    element.dispatchEvent(createMiniDispatchEvent("focusout", { bubbles: true }));
  });
}

function setSelectValue(element: MiniElement | undefined, value: string) {
  expect(element).toBeDefined();
  if (!element) return;
  React.act(() => {
    miniValueSetter?.call(element, value);
    element.dispatchEvent(createMiniDispatchEvent("change", { bubbles: true }));
  });
}

function checkRights(element: MiniElement | undefined) {
  expect(element).toBeDefined();
  if (!element) return;
  React.act(() => {
    (element as unknown as { checked: boolean }).checked = true;
    element.dispatchEvent(createMiniDispatchEvent("click", { bubbles: true }));
  });
}

async function clickElement(element: MiniElement | undefined) {
  expect(element).toBeDefined();
  if (!element) return;
  await React.act(async () => {
    element.dispatchEvent(createMiniDispatchEvent("click", { bubbles: true }));
    await Promise.resolve();
  });
}

async function flushAct() {
  await React.act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const FAKE_USERS: Record<string, { id: string; name: string }> = {
  "a@example.com": { id: "user-a", name: "Alice" },
  "b@example.com": { id: "user-b", name: "Bob" },
  "c@example.com": { id: "user-c", name: "Carol" },
};

interface FakeProfileRow {
  id: string;
  email: string;
  display_name: string;
  tier: "free" | "pro";
  free_copy_quota: number;
  bonus_quota: number;
}

interface FakeProfileResult {
  data: FakeProfileRow | null;
  error: unknown;
}

interface FakeRpcResponse {
  data: unknown;
  error: unknown;
}

class FakeRequestBuilder<T> implements PromiseLike<T> {
  private readonly headers = new Map<string, string>();

  constructor(private readonly execute: (headers: Map<string, string>) => Promise<T>) {}

  setHeader(name: string, value: string): this {
    this.headers.set(name.toLowerCase(), value);
    return this;
  }

  // biome-ignore lint/suspicious/noThenProperty: mimics a PostgREST thenable query builder for await
  then<TResult1 = T, TResult2 = never>(
    onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.execute(this.headers).then(onfulfilled ?? undefined, onrejected ?? undefined);
  }
}

class FakeSupabaseClient {
  currentSession: Session | null = null;
  profileRequests: string[] = [];
  listRequests: string[] = [];
  listCalls: Array<{
    userId: string;
    sessionUserId: string | null;
    authHeader?: string;
    fetchedTokenUserId: string | null;
  }> = [];
  passwordStarts: string[] = [];
  exchangeCodes: string[] = [];
  signOutCalls = 0;
  setSessionCalls: Array<{ access_token: string; refresh_token: string }> = [];
  rpcCalls: Array<{
    name: string;
    args: Record<string, unknown>;
    sessionUserId: string | null;
    authHeader?: string;
    fetchedTokenUserId?: string | null;
  }> = [];
  rpcResponses = new Map<string, FakeRpcResponse>();
  rpcGate: ReturnType<typeof createDeferred<void>> | null = null;
  setSessionGate: ReturnType<typeof createDeferred<void>> | null = null;
  beforeRequestTokenFetch: (() => Promise<void> | void) | null = null;
  storageHooks: {
    beforeRead?: () => Promise<void> | void;
    beforeWrite?: (session: Session | null) => Promise<void> | void;
  } = {};
  beforeGuardedSignOutLocal: (() => Promise<void> | void) | null = null;
  mineByUser: Record<string, Array<Record<string, string>>> = {};
  profileErrors = new Map<string, unknown>();
  private passwordGates = new Map<string, ReturnType<typeof createDeferred<Session>>>();
  private profileGates = new Map<string, ReturnType<typeof createDeferred<FakeProfileResult>>>();
  private exchangeGates: Array<ReturnType<typeof createDeferred<Session>>> = [];
  private setSessionErrors: unknown[] = [];
  private setSessionErrorsByToken = new Map<string, unknown>();
  private sessionsByToken = new Map<string, Session>();
  private listeners = new Set<(event: string, session: Session | null) => void>();
  private sessionSeq = 0;
  private jwtLineageByEmail = new Map<string, string>();

  /** Makes subsequent password/otp sessions for this email carry a JWT session_id claim. */
  useJwtLineage(email: string, sessionId: string) {
    this.jwtLineageByEmail.set(email.trim().toLowerCase(), sessionId);
  }

  private userIdentity(email: string) {
    const normalized = email.trim().toLowerCase();
    const known = FAKE_USERS[normalized];
    if (known) return known;
    const local = normalized.split("@")[0] || "user";
    return { id: `user-${local}`, name: local };
  }

  createSessionForEmail(email: string): Session {
    const normalized = email.trim().toLowerCase();
    const user = this.userIdentity(normalized);
    this.sessionSeq += 1;
    const lineage = this.jwtLineageByEmail.get(normalized);
    const accessToken = lineage
      ? makeFakeSessionJwt(
          {
            sub: user.id,
            session_id: lineage,
            exp: Math.floor(Date.now() / 1000) + 3600,
          },
          `sig-${this.sessionSeq}`,
        )
      : `${user.id}-token-${this.sessionSeq}`;
    const refreshToken = lineage
      ? `${user.id}-refresh-${lineage}-${this.sessionSeq}`
      : `${user.id}-refresh-${this.sessionSeq}`;
    const session = {
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: {
        id: user.id,
        email: normalized,
        aud: "authenticated",
        role: "authenticated",
        app_metadata: {},
        user_metadata: { full_name: user.name },
        created_at: "2026-12-19T00:00:00.000Z",
      },
    } as unknown as Session;
    this.sessionsByToken.set(session.access_token, session);
    return session;
  }

  /**
   * Session whose access token is an unsigned JWT carrying Supabase's `sub` + `session_id`
   * claims. A refresh rotation keeps `session_id`; a new login gets a new one.
   */
  createJwtSessionForEmail(email: string, sessionId: string): Session {
    const normalized = email.trim().toLowerCase();
    const user = this.userIdentity(normalized);
    this.sessionSeq += 1;
    const accessToken = makeFakeSessionJwt(
      {
        sub: user.id,
        session_id: sessionId,
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      `sig-${this.sessionSeq}`,
    );
    const session = {
      access_token: accessToken,
      refresh_token: `${user.id}-refresh-${sessionId}-${this.sessionSeq}`,
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: {
        id: user.id,
        email: normalized,
        aud: "authenticated",
        role: "authenticated",
        app_metadata: {},
        user_metadata: { full_name: user.name },
        created_at: "2026-12-19T00:00:00.000Z",
      },
    } as unknown as Session;
    this.sessionsByToken.set(session.access_token, session);
    return session;
  }

  /** Simulates a token refresh rotation: new access/refresh tokens, same session_id. */
  rotateSessionLineage(session: Session, sessionId: string): Session {
    const rotated = this.createJwtSessionForEmail(session.user.email ?? "a@example.com", sessionId);
    return rotated;
  }

  private userIdForAccessToken(token: string | null): string | null {
    if (!token) return null;
    const known = this.sessionsByToken.get(token);
    if (known) return known.user.id;
    const match = /^(user-[^-]+)-token-/.exec(token);
    return match?.[1] ?? null;
  }

  private userIdForAuthHeader(header: string | undefined): string | null {
    if (!header) return null;
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    return this.userIdForAccessToken(match?.[1] ?? header.trim());
  }

  deferPassword(email: string) {
    const gate = createDeferred<Session>();
    this.passwordGates.set(email.trim().toLowerCase(), gate);
    return gate;
  }

  deferProfile(userId: string) {
    const gate = createDeferred<FakeProfileResult>();
    this.profileGates.set(userId, gate);
    return gate;
  }

  deferSetSession() {
    const gate = createDeferred<void>();
    this.setSessionGate = gate;
    return gate;
  }

  deferExchange() {
    const gate = createDeferred<Session>();
    this.exchangeGates.push(gate);
    return gate;
  }

  failNextSetSession(
    error: unknown = {
      name: "AuthApiError",
      code: "AUTH_SESSION_ERROR",
      message: "setSession failed",
    },
  ) {
    this.setSessionErrors.push(error);
  }

  failProfile(userId: string, error: unknown) {
    this.profileErrors.set(userId, error);
  }

  failSetSessionForToken(accessToken: string, error: unknown) {
    this.setSessionErrorsByToken.set(accessToken, error);
  }

  resolveProfile(userId: string, row: FakeProfileRow | null = this.profileRow(userId)) {
    const gate = this.profileGates.get(userId);
    if (!gate) throw new Error(`no profile gate for ${userId}`);
    this.profileGates.delete(userId);
    gate.resolve({ data: row, error: null });
  }

  profileRow(userId: string): FakeProfileRow {
    const entry = Object.entries(FAKE_USERS).find(([, user]) => user.id === userId);
    const email = entry?.[0] ?? `${userId}@example.com`;
    const name = entry?.[1].name ?? userId;
    return {
      id: userId,
      email,
      display_name: name,
      tier: "free",
      free_copy_quota: 2,
      bonus_quota: 0,
    };
  }

  private async persistSession(session: Session | null) {
    if (this.storageHooks.beforeWrite) {
      await this.storageHooks.beforeWrite(session);
    }
    this.currentSession = session;
    if (session) {
      this.sessionsByToken.set(session.access_token, session);
    }
  }

  private async notify(event: string, session: Session | null) {
    for (const listener of [...this.listeners]) {
      await listener(event, session);
    }
  }

  emitAuthEvent(event: string, session: Session | null) {
    for (const listener of [...this.listeners]) {
      listener(event, session);
    }
  }

  async activateSession(session: Session, event = "SIGNED_IN") {
    await this.persistSession(session);
    await this.notify(event, session);
  }

  setCurrentSessionSilently(session: Session | null) {
    this.currentSession = session;
    if (session) this.sessionsByToken.set(session.access_token, session);
  }

  readonly auth = {
    signInWithPassword: async (input: { email: string; password: string }) => {
      const email = input.email.trim().toLowerCase();
      this.passwordStarts.push(email);
      const gate = this.passwordGates.get(email);
      if (gate) {
        this.passwordGates.delete(email);
        const session = await gate.promise;
        await this.activateSession(session, "SIGNED_IN");
        return { data: { user: session.user, session }, error: null };
      }
      const session = this.createSessionForEmail(email);
      await this.activateSession(session, "SIGNED_IN");
      return { data: { user: session.user, session }, error: null };
    },
    signInWithOtp: async () => ({ data: {}, error: null }),
    verifyOtp: async (input: { email: string }) => {
      const session = this.createSessionForEmail(input.email);
      await this.activateSession(session, "SIGNED_IN");
      return { data: { user: session.user, session }, error: null };
    },
    signUp: async (input: { email: string }) => {
      const session = this.createSessionForEmail(input.email);
      await this.activateSession(session, "SIGNED_IN");
      return { data: { user: session.user, session }, error: null };
    },
    signInWithOAuth: async () => ({
      data: { url: "https://example.test/oauth" },
      error: null,
    }),
    exchangeCodeForSession: async (code: string) => {
      this.exchangeCodes.push(code);
      const gate = this.exchangeGates.shift();
      if (!gate) {
        return {
          data: { user: null, session: null },
          error: { message: "not supported" },
        };
      }
      const session = await gate.promise;
      await this.activateSession(session, "SIGNED_IN");
      return { data: { user: session.user, session }, error: null };
    },
    signOut: async (_options?: { scope?: string }) => {
      this.signOutCalls += 1;
      await this.persistSession(null);
      await this.notify("SIGNED_OUT", null);
      return { error: null };
    },
    signOutLocalIfSessionMatches: async (match: AuthSessionRemovalMatch) => {
      if (this.beforeGuardedSignOutLocal) {
        const hook = this.beforeGuardedSignOutLocal;
        this.beforeGuardedSignOutLocal = null;
        await hook();
      }
      const current = this.currentSession;
      if (!current) {
        return { attempted: false, preservedDifferentSession: false };
      }
      if (!doesSessionMatchRemoval(current, match)) {
        return { attempted: false, preservedDifferentSession: true };
      }
      this.signOutCalls += 1;
      await this.persistSession(null);
      await this.notify("SIGNED_OUT", null);
      return { attempted: true, preservedDifferentSession: false };
    },
    signOutLocalIfTokenMatches: async (expectedAccessTokens: ReadonlySet<string>) => {
      if (this.beforeGuardedSignOutLocal) {
        const hook = this.beforeGuardedSignOutLocal;
        this.beforeGuardedSignOutLocal = null;
        await hook();
      }
      const current = this.currentSession;
      if (!current) {
        return { attempted: false, preservedDifferentSession: false };
      }
      const token = current.access_token ?? "";
      if (!token || !expectedAccessTokens.has(token)) {
        return { attempted: false, preservedDifferentSession: Boolean(token) };
      }
      this.signOutCalls += 1;
      await this.persistSession(null);
      await this.notify("SIGNED_OUT", null);
      return { attempted: true, preservedDifferentSession: false };
    },
    getSession: async () => {
      if (this.storageHooks.beforeRead) {
        await this.storageHooks.beforeRead();
      }
      return { data: { session: this.currentSession }, error: null };
    },
    setSession: async (input: { access_token: string; refresh_token: string }) => {
      this.setSessionCalls.push(input);
      if (this.setSessionGate) {
        const gate = this.setSessionGate;
        this.setSessionGate = null;
        await gate.promise;
      }
      if (this.setSessionErrorsByToken.has(input.access_token)) {
        return {
          data: { user: null, session: null },
          error: this.setSessionErrorsByToken.get(input.access_token),
        };
      }
      if (this.setSessionErrors.length > 0) {
        return {
          data: { user: null, session: null },
          error: this.setSessionErrors.shift(),
        };
      }
      const session = this.sessionsByToken.get(input.access_token) ?? null;
      if (!session) {
        return {
          data: { user: null, session: null },
          error: { message: "session not found" },
        };
      }
      await this.activateSession(session, "SIGNED_IN");
      return { data: { user: session.user, session }, error: null };
    },
    onAuthStateChange: (callback: (event: string, session: Session | null) => void) => {
      this.listeners.add(callback);
      return {
        data: {
          subscription: {
            unsubscribe: () => {
              this.listeners.delete(callback);
            },
          },
        },
      };
    },
  };

  private async resolveRequestIdentity(headers: Map<string, string>) {
    if (this.beforeRequestTokenFetch) {
      await this.beforeRequestTokenFetch();
    }
    const { data } = await this.auth.getSession();
    const fetchedToken = data.session?.access_token ?? null;
    const explicitAuthHeader = headers.get("authorization");
    const authHeader = explicitAuthHeader ?? (fetchedToken ? `Bearer ${fetchedToken}` : undefined);
    return {
      authHeader,
      fetchedTokenUserId: this.userIdForAccessToken(fetchedToken),
      sessionUserId: this.userIdForAuthHeader(authHeader),
    };
  }

  readonly from = (table: string) => {
    if (table === "profiles") {
      return {
        select: (_columns: string) => ({
          eq: (_column: string, userId: string) => ({
            maybeSingle: async (): Promise<FakeProfileResult> => {
              this.profileRequests.push(userId);
              const gate = this.profileGates.get(userId);
              if (gate) return gate.promise;
              if (this.profileErrors.has(userId)) {
                return { data: null, error: this.profileErrors.get(userId) };
              }
              return { data: this.profileRow(userId), error: null };
            },
          }),
        }),
      };
    }
    if (table === "community_effects") {
      let filterUserId = "";
      const createBuilder = () =>
        new FakeRequestBuilder<{ data: unknown; error: unknown }>(async (headers) => {
          const identity = await this.resolveRequestIdentity(headers);
          this.listRequests.push(filterUserId);
          this.listCalls.push({ userId: filterUserId, ...identity });
          return { data: this.mineByUser[filterUserId] ?? [], error: null };
        });
      let builder = createBuilder();
      const chain = {
        select: (_columns: string) => chain,
        eq: (_column: string, userId: string) => {
          filterUserId = userId;
          return chain;
        },
        order: (_column: string, _options?: unknown) => {
          builder = createBuilder();
          return builder;
        },
      };
      return {
        select: (columns: string) => {
          chain.select(columns);
          return chain;
        },
      };
    }
    return {
      select: (_columns: string) => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: null }),
          order: async () => ({ data: [], error: null }),
        }),
        order: async () => ({ data: [], error: null }),
        limit: async () => ({ data: [], error: null }),
      }),
    };
  };

  readonly rpc = (name: string, args: Record<string, unknown>) =>
    new FakeRequestBuilder<FakeRpcResponse>(async (headers) => {
      const identity = await this.resolveRequestIdentity(headers);
      this.rpcCalls.push({ name, args, ...identity });
      if (this.rpcGate) await this.rpcGate.promise;
      const configured = this.rpcResponses.get(name);
      if (configured) return configured;
      if (name === "update_my_community_effect") {
        return {
          data: {
            ok: true,
            id: args.p_effect_id,
            status: "draft",
            title: args.p_title,
            category: args.p_category,
            summary: args.p_summary,
            updated_at: "2026-12-19T00:00:00.000Z",
          },
          error: null,
        };
      }
      return {
        data: {
          ok: true,
          id: "effect-new",
          slug: "new-effect",
          status: "published",
          reviewFlags: [],
        },
        error: null,
      };
    });
}

function createFakeHostBridge(
  detail: ComponentDetail,
  vaultSession: VaultSessionRef,
): BowerHostBridge {
  const status = {
    isOpen: true,
    vaultInstanceKey: vaultSession.vaultInstanceKey,
    vaultEpoch: vaultSession.vaultEpoch,
    counts: { inspirations: 0, boards: 0, tastes: 0, components: 1, trashed: 0 },
  };
  return {
    app: {
      getInfo: async () => ({
        name: "Bower",
        version: "3.0.0-test",
        platform: "win32",
        arch: "x64",
      }),
      getTheme: async () => null,
      setTheme: async () => ({}),
      onDeepLink: () => () => undefined,
      signalDeepLinkReady: async () => undefined,
      openExternal: async () => undefined,
    },
    vault: {
      getStartupState: async () => ({ status: "ready", vault: status }),
      getStatus: async () => status,
      openVaultDirectory: async () => undefined,
      openVault: async () => ({ status: "ready", vault: status }),
      rebuildIndex: async () => ({}),
    },
    boards: { list: async () => [], upsert: async () => ({}), delete: async () => undefined },
    inspirations: {
      listPage: async () => ({ items: [], hasMore: false, total: 0 }),
      get: async () => null,
      search: async () => [],
      filterByColor: async () => [],
      update: async () => ({}),
      trash: async () => ({}),
      restore: async () => ({}),
      emptyTrash: async () => undefined,
      batchUpdateDimensions: async () => ({}),
    },
    tastes: {
      list: async () => [],
      get: async () => null,
      upsert: async () => ({}),
      applyAiProposal: async () => ({}),
    },
    components: {
      list: async () => [detail.meta],
      get: async (slug: string) => (slug === detail.meta.slug ? detail : null),
      upsert: async () => detail,
      delete: async () => undefined,
    },
    ai: {
      getSettings: async () => ({ activeProvider: "openai-compatible" }),
      listJobs: async () => [],
      updateSettings: async () => ({}),
      startTasteDistillation: async () => ({}),
    },
    secrets: {
      getAiKeyStatus: async (provider: string) => ({
        provider,
        configured: false,
        updatedAt: null,
      }),
      setAiApiKey: async () => ({}),
      deleteAiApiKey: async () => ({}),
    },
    extensionBridge: {
      getStatus: async () => ({ connected: false }),
      setPort: async () => ({}),
      rotatePairingToken: async () => ({}),
      getPairingCode: async () => ({}),
    },
    events: { onVaultEvent: () => () => undefined },
    auth: {
      storageStatus: async () => ({ mode: "encrypted" }),
      storageGetItem: async () => null,
      storageSetItem: async () => undefined,
      storageRemoveItem: async () => undefined,
      storageRemoveSessionIfMatches: async () => ({ removed: false, outcome: "absent" }),
      storageClear: async () => undefined,
      startOAuth: async () => ({ redirectUrl: "http://127.0.0.1/callback" }),
      waitOAuthCallback: async () => ({ code: "oauth-code" }),
      cancelOAuth: async () => undefined,
      openExternalUrl: async () => undefined,
    },
  } as unknown as BowerHostBridge;
}

async function flushApp(rounds = 8) {
  for (let round = 0; round < rounds; round += 1) {
    await React.act(async () => {
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function waitForRecoveryTimeout() {
  await React.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1700));
  });
  await flushApp(6);
}

async function waitForMini(
  predicate: () => boolean,
  message = "timed out waiting for UI state",
  attempts = 120,
) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (predicate()) return;
    await flushApp(1);
  }
  throw new Error(message);
}

function hasAttribute(el: MiniElement, name: string, value?: string): boolean {
  const attr = el.getAttribute(name);
  return value === undefined ? attr !== null : attr === value;
}

async function mountRealApp(options: {
  entry: "fable" | "studio";
  detail: ComponentDetail;
  client: FakeSupabaseClient;
}) {
  const dom = setupMiniDom();
  const win = dom.doc.defaultView as Record<string, unknown>;
  if (options.entry === "fable") {
    const storage = win.localStorage as { setItem: (key: string, value: string) => void };
    storage.setItem("bower:fable:prefs:v1", JSON.stringify({ view: "studio" }));
  } else {
    (win.location as { search: string }).search = "?legacy";
  }
  win.bowerBridge = createFakeHostBridge(options.detail, entrySession);
  supabaseMock.current = options.client as unknown as SupabaseClient;
  dom.mount(React.createElement(App));
  await flushApp(6);

  if (options.entry === "fable") {
    const studioNav = findMiniElements(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "组件工坊",
    )[0];
    expect(studioNav).toBeDefined();
    await clickElement(studioNav);
    await flushApp(4);
    await waitForMini(
      () => byTestId(dom.container, "fstudio-publish").length > 0,
      "fable studio publish button did not appear",
    );
  } else {
    await waitForMini(
      () =>
        findMiniElements(dom.container, (el) => hasAttribute(el, "data-bower-view", "studio"))
          .length > 0,
      "legacy shell studio nav did not appear",
    );
    const studioNav = findMiniElements(dom.container, (el) =>
      hasAttribute(el, "data-bower-view", "studio"),
    )[0];
    await clickElement(studioNav);
    await flushApp(4);
    await waitForMini(
      () => byTestId(dom.container, "studio-open-publish").length > 0,
      "component studio publish button did not appear",
    );
  }
  return { dom, win };
}

function accountButton(dom: ReturnType<typeof setupMiniDom>): MiniElement | undefined {
  return findMiniElements(
    dom.container,
    (el) =>
      el.tagName === "BUTTON" &&
      (hasAttribute(el, "data-bn-account-state") || el.className.split(/\s+/).includes("account")),
  )[0];
}

async function waitForAccountAuthenticated(
  dom: ReturnType<typeof setupMiniDom>,
  displayName: string,
) {
  await waitForMini(() => {
    const button = accountButton(dom);
    if (!button) return false;
    return (
      button.getAttribute("data-bn-account-state") === "authenticated" ||
      (button.getAttribute("aria-label") ?? "").includes(displayName)
    );
  }, `account ${displayName} did not become authenticated`);
}

async function openAuthDialog(dom: ReturnType<typeof setupMiniDom>) {
  const button = accountButton(dom);
  expect(button).toBeDefined();
  await clickElement(button);
  await flushApp(2);
  await waitForMini(
    () => byTestId(dom.container, "quota-login-dialog").length > 0,
    "auth dialog did not open",
  );
}

async function submitPasswordLogin(
  dom: ReturnType<typeof setupMiniDom>,
  email: string,
  password: string,
) {
  await clickElement(byTestId(dom.container, "auth-tab-password")[0]);
  setFieldValue(byTestId(dom.container, "auth-password-email-input")[0], email);
  setFieldValue(byTestId(dom.container, "auth-password-input")[0], password);
  await flushApp(1);
  const submit = byTestId(dom.container, "auth-password-submit")[0];
  expect(submit).toBeDefined();
  const form = submit?.closest("form");
  expect(form).toBeDefined();
  await React.act(async () => {
    form?.dispatchEvent(createMiniDispatchEvent("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
}

async function loginWithPassword(
  dom: ReturnType<typeof setupMiniDom>,
  email: string,
  password: string,
  displayName: string,
) {
  await openAuthDialog(dom);
  await submitPasswordLogin(dom, email, password);
  await flushApp(4);
  await waitForAccountAuthenticated(dom, displayName);
}

async function closeAuthDialog(dom: ReturnType<typeof setupMiniDom>) {
  const dialog = byTestId(dom.container, "quota-login-dialog")[0];
  expect(dialog).toBeDefined();
  if (!dialog) throw new Error("auth dialog missing");
  const close = findMiniElements(dialog, (el) => el.getAttribute("aria-label") === "关闭")[0];
  expect(close).toBeDefined();
  await clickElement(close);
  await flushApp(2);
  await waitForMini(
    () => byTestId(dom.container, "quota-login-dialog").length === 0,
    "auth dialog did not close",
  );
}

async function openPublishConfirmPage(
  dom: ReturnType<typeof setupMiniDom>,
  entry: "fable" | "studio",
) {
  const trigger =
    entry === "fable"
      ? byTestId(dom.container, "fstudio-publish")[0]
      : byTestId(dom.container, "studio-open-publish")[0];
  await clickElement(trigger);
  await flushApp(2);
  await waitForMini(
    () => byTestId(dom.container, "publish-component-drawer").length > 0,
    "publish drawer did not open",
  );
  const rights = byTestId(dom.container, "publish-rights")[0];
  checkRights(rights);
  await flushApp(1);
  await clickElement(byTestId(dom.container, "publish-next-button")[0]);
  await flushApp(2);
  expect(dom.container.textContent).toContain("确认投稿");
}

async function reconfirmAndSubmitAsA(
  dom: ReturnType<typeof setupMiniDom>,
  entry: "fable" | "studio",
  expectedCode: string,
) {
  await openPublishConfirmPage(dom, entry);
  await clickElement(byTestId(dom.container, "publish-next-button")[0]);
  await flushApp(4);
  const rpc = supabaseMock.current as unknown as FakeSupabaseClient;
  expect(rpc.rpcCalls).toHaveLength(1);
  const call = rpc.rpcCalls[0];
  if (!call) throw new Error("expected submit RPC call");
  expect(call.name).toBe("submit_community_effect");
  expect(call?.sessionUserId).toBe("user-a");
  expect(call?.args).toMatchObject({
    p_title: entry === "fable" ? "Fable Draft" : "Studio Draft",
    p_category: "nav",
    p_code_tsx: expectedCode,
  });
  return call;
}

function findButtonByText(root: Parameters<typeof findMiniElements>[0], text: string) {
  return findMiniElements(
    root,
    (el) => el.tagName === "BUTTON" && el.textContent.trim() === text,
  )[0];
}

function installFakeClipboard() {
  const writes: string[] = [];
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const original = globalThis.navigator;
  const mockNavigator = {
    userAgent: original?.userAgent ?? "node",
    platform: original?.platform ?? "Win32",
    onLine: true,
    clipboard: {
      writeText: async (text: string) => {
        writes.push(text);
      },
    },
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: mockNavigator,
  });
  return {
    writes,
    restore() {
      if (descriptor) {
        Object.defineProperty(globalThis, "navigator", descriptor);
      } else {
        Reflect.deleteProperty(globalThis, "navigator");
      }
    },
  };
}

async function openFablePromptCopyForGuest(dom: ReturnType<typeof setupMiniDom>) {
  const effectsNav = findMiniElements(
    dom.container,
    (el) => el.tagName === "BUTTON" && el.textContent.trim() === "特效库",
  )[0];
  expect(effectsNav).toBeDefined();
  await clickElement(effectsNav);
  await flushApp(4);
  await waitForMini(
    () => byTestId(dom.container, "fable-effects-page").length > 0,
    "fable effects page did not open",
  );
  const card = findMiniElements(
    dom.container,
    (el) => el.tagName === "BUTTON" && (el.getAttribute("aria-label") ?? "").startsWith("打开 "),
  )[0];
  expect(card).toBeDefined();
  await clickElement(card);
  await flushApp(4);
  await waitForMini(
    () => findButtonByText(dom.container, "复制 AI Prompt") !== undefined,
    "copy AI prompt button did not appear",
  );
  await clickElement(findButtonByText(dom.container, "复制 AI Prompt"));
  await flushApp(3);
  await waitForMini(
    () => byTestId(dom.container, "quota-login-dialog").length > 0,
    "copy login dialog did not open",
  );
}

async function openFablePromptCopyButton(dom: ReturnType<typeof setupMiniDom>) {
  const effectsNav = findMiniElements(
    dom.container,
    (el) => el.tagName === "BUTTON" && el.textContent.trim() === "特效库",
  )[0];
  if (effectsNav) {
    await clickElement(effectsNav);
    await flushApp(4);
  }
  await waitForMini(
    () => byTestId(dom.container, "fable-effects-page").length > 0,
    "fable effects page did not open",
  );
  const card = findMiniElements(
    dom.container,
    (el) => el.tagName === "BUTTON" && (el.getAttribute("aria-label") ?? "").startsWith("打开 "),
  )[0];
  if (card) {
    await clickElement(card);
    await flushApp(4);
  }
  await waitForMini(
    () => findButtonByText(dom.container, "复制 AI Prompt") !== undefined,
    "copy AI prompt button did not appear",
  );
  const button = findButtonByText(dom.container, "复制 AI Prompt");
  if (!button) throw new Error("copy button missing");
  return button;
}

const ALLOWED_COPY_RESPONSE: FakeRpcResponse = {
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

function findSelectWithOption(root: Parameters<typeof findMiniElements>[0], optionValue: string) {
  return findMiniElements(
    root,
    (el) =>
      el.tagName === "SELECT" &&
      el.options.some(
        (option) => option.value === optionValue || option.getAttribute("value") === optionValue,
      ),
  )[0];
}

async function openAccountPopover(dom: ReturnType<typeof setupMiniDom>) {
  const button = accountButton(dom);
  expect(button).toBeDefined();
  await clickElement(button);
  await flushApp(2);
  await waitForMini(
    () => byTestId(dom.container, "account-quota-popover").length > 0,
    "account popover did not open",
  );
}

it("blocks missing snapshot, remix provenance, invalid category, and undeclared rights before RPC", async () => {
  const { confirm, rpc } = api();
  const opened = context();
  for (const code of [undefined, "", "  \n\t "]) {
    const blank = context({ ...workshop, code } as unknown as PublicationSource);
    const result = await confirm(blank, blank);
    expect(result).toMatchObject({ kind: "error", message: "请先选择并填写当前组件的源码。" });
  }
  const badCategory = await confirm(opened, opened, {
    ...fields,
    category: "legacy" as never,
  });
  expect(badCategory).toMatchObject({ kind: "error", message: "请选择分类。" });
  const unselectedCategory = await confirm(opened, opened, {
    ...fields,
    category: "" as never,
  });
  expect(unselectedCategory).toMatchObject({ kind: "error", message: "请选择分类。" });
  const remixBlank = await confirm(opened, opened, {
    ...fields,
    sourceKind: "remix",
    sourceRef: "   ",
  });
  expect(remixBlank).toMatchObject({
    kind: "error",
    message: PUBLISH_REJECT_MESSAGES.REMIX_SOURCE_REQUIRED,
  });
  const undeclared = await confirm(opened, opened, { ...fields, rightsDeclared: false });
  expect(undeclared).toMatchObject({
    kind: "error",
    message: PUBLISH_REJECT_MESSAGES.DECLARATION_REQUIRED,
  });
  expect(rpc).not.toHaveBeenCalled();
});

it("walks FableStudioPage publish entry through real App auth, drawer, and RPC with published feedback", async () => {
  const fake = new FakeSupabaseClient();
  fake.rpcResponses.set("submit_community_effect", {
    data: {
      ok: true,
      id: "effect-fable",
      slug: "fable-draft",
      status: "published",
      reviewFlags: [],
    },
    error: null,
  });
  const originalCode = "export default function EntryV1() { return <div>v1</div>; }\n";
  const snapshot = "export default function EntryV2() { return <div>snapshot v2</div>; }\n";
  const detail = makeEntryDetail(
    {
      slug: "fable-entry",
      name: "Fable Draft",
      category: "navigation",
      summary: "   ",
    },
    originalCode,
  );
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    const editor = byTestId(dom.container, "fstudio-code-editor")[0];
    setFieldValue(editor, snapshot);
    await flushApp(2);
    await clickElement(byTestId(dom.container, "fstudio-publish")[0]);
    await flushApp(2);
    expect(byTestId(dom.container, "publish-component-drawer")).toHaveLength(1);
    expect(byTestId(dom.container, "publish-rights")[0]).toBeDefined();
    expect(
      (byTestId(dom.container, "publish-rights")[0] as unknown as { checked: boolean }).checked,
    ).toBeFalsy();

    // First click without the actively checked declaration is blocked.
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushApp(1);
    expect(fake.rpcCalls).toHaveLength(0);
    expect(dom.container.textContent).toContain(PUBLISH_REJECT_MESSAGES.DECLARATION_REQUIRED);

    checkRights(byTestId(dom.container, "publish-rights")[0]);
    await flushApp(1);
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushApp(2);
    expect(dom.container.textContent).toContain("确认投稿");
    expect(dom.container.textContent).toContain("snapshot v2");
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushApp(4);
    expect(fake.rpcCalls).toHaveLength(1);
    const call = fake.rpcCalls[0];
    expect(call?.name).toBe("submit_community_effect");
    expect(call?.sessionUserId).toBe("user-a");
    const args = call?.args ?? {};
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
    expect(args).toMatchObject({
      p_title: "Fable Draft",
      p_category: "nav",
      p_summary: "",
      p_code_tsx: snapshot,
      p_prompt_template: "",
      p_rights_declared: true,
      p_source_kind: "original",
      p_source_ref: "",
      p_source_credit: "",
      p_cover_sha256: null,
      p_cover_phash: null,
    });
    expect(typeof args.p_slug).toBe("string");
    expect((args.p_slug as string).length).toBeGreaterThan(0);
    expect(dom.container.textContent).toContain("组件已公开。");
    expect(dom.container.textContent).toContain("特效库 → 我发布的");
  } finally {
    dom.restore();
  }
});

it("walks ComponentStudio publish entry through real App auth, drawer, and RPC with pending feedback after explicit category selection", async () => {
  const fake = new FakeSupabaseClient();
  fake.rpcResponses.set("submit_community_effect", {
    data: JSON.stringify({
      ok: true,
      id: "effect-studio",
      slug: "studio-draft",
      status: "pending",
      reviewFlags: ["NEW_ACCOUNT", "UNKNOWN_FLAG"],
    }),
    error: null,
  });
  const code = "export default function StudioEntry() { return <div>studio snapshot</div>; }\n";
  const detail = makeEntryDetail(
    {
      slug: "studio-entry",
      name: "Studio Draft",
      category: "micro-interaction",
      summary: "  Studio summary  ",
    },
    code,
  );
  const { dom } = await mountRealApp({ entry: "studio", detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    await clickElement(byTestId(dom.container, "studio-open-publish")[0]);
    await flushApp(2);
    expect(byTestId(dom.container, "publish-component-drawer")).toHaveLength(1);
    const categorySelect = byTestId(dom.container, "publish-category")[0];
    expect(categorySelect?.value).toBe("");
    checkRights(byTestId(dom.container, "publish-rights")[0]);
    await flushApp(1);
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushApp(1);
    expect(fake.rpcCalls).toHaveLength(0);
    expect(dom.container.textContent).toContain("请选择分类。");

    setSelectValue(categorySelect, "card");
    await flushApp(1);
    setFieldValue(byTestId(dom.container, "publish-prompt-input")[0], "   ");
    await flushApp(1);
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushApp(2);
    expect(dom.container.textContent).toContain("确认投稿");
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushApp(4);
    expect(fake.rpcCalls).toHaveLength(1);
    const call = fake.rpcCalls[0];
    expect(call?.name).toBe("submit_community_effect");
    expect(call?.sessionUserId).toBe("user-a");
    const args = call?.args ?? {};
    expect(args).toMatchObject({
      p_title: "Studio Draft",
      p_category: "card",
      p_summary: "Studio summary",
      p_code_tsx: code,
      p_prompt_template: "",
      p_rights_declared: true,
      p_source_kind: "original",
      p_source_ref: "",
      p_source_credit: "",
    });
    expect(dom.container.textContent).toContain(`${PUBLISH_PENDING_NOTICE}。`);
    expect(dom.container.textContent).toContain("特效库 → 我发布的");
  } finally {
    dom.restore();
  }
});

async function runOutOfOrderLoginScenario(entry: "fable" | "studio") {
  const fake = new FakeSupabaseClient();
  const code =
    entry === "fable"
      ? "export default function FableRaceDraft() { return <div>alice fable draft</div>; }\n"
      : "export default function StudioRaceDraft() { return <div>alice studio draft</div>; }\n";
  const detail = makeEntryDetail(
    {
      slug: `${entry}-race-entry`,
      name: entry === "fable" ? "Fable Draft" : "Studio Draft",
      category: "navigation",
      summary: "  ",
    },
    code,
  );
  const { dom } = await mountRealApp({ entry, detail, client: fake });
  try {
    // Canceled B password login stays pending while A logs in and opens the confirm page.
    const bGate = fake.deferPassword("b@example.com");
    fake.deferProfile("user-b");
    await openAuthDialog(dom);
    await submitPasswordLogin(dom, "b@example.com", "secret-b");
    await flushApp(1);
    expect(fake.passwordStarts).toEqual(["b@example.com"]);
    await closeAuthDialog(dom);

    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    await openPublishConfirmPage(dom, entry);

    // B's canceled login response arrives late: SDK switches to B and emits SIGNED_IN late.
    const bSession = fake.createSessionForEmail("b@example.com");
    bGate.resolve(bSession);
    await flushApp(2);
    // B profile is deliberately delayed; even if requested it must never unblock a submit.
    expect(fake.profileRequests).not.toContain("user-b");

    // The old A confirmation is invalidated; a stale click must issue 0 submit RPCs.
    const staleNext = byTestId(dom.container, "publish-next-button")[0];
    if (staleNext) await clickElement(staleNext);
    await flushApp(4);
    expect(fake.rpcCalls.filter((call) => call.name === "submit_community_effect")).toHaveLength(0);
    expect(dom.container.textContent).toContain("登录状态已变化");

    // Resolve the delayed B profile if a buggy path ever requested it, then ensure A is current again.
    fake.resolveProfile("user-b");
    await flushApp(6);
    await waitForAccountAuthenticated(dom, "Alice");

    // A can explicitly re-confirm and submit exactly once with A identity and A draft code.
    const call = await reconfirmAndSubmitAsA(dom, entry, code);
    expect(call.sessionUserId).toBe("user-a");
    expect(call.args.p_code_tsx).toBe(code);
    expect(fake.rpcCalls.filter((item) => item.name === "submit_community_effect")).toHaveLength(1);
  } finally {
    dom.restore();
  }
}

it("blocks FableStudioPage publish with 0 RPC when a canceled B login arrives late after A confirmation", async () => {
  await runOutOfOrderLoginScenario("fable");
});

it("blocks ComponentStudio publish with 0 RPC when a canceled B login arrives late after A confirmation", async () => {
  await runOutOfOrderLoginScenario("studio");
});

it("blocks submit with 0 RPC when the SDK session silently changes before confirmation and invalidates on sign-out", async () => {
  const fake = new FakeSupabaseClient();
  const code =
    "export default function SilentSwitchDraft() { return <div>alice silent draft</div>; }\n";
  const detail = makeEntryDetail(
    {
      slug: "fable-silent-switch",
      name: "Fable Draft",
      category: "navigation",
      summary: "  ",
    },
    code,
  );
  fake.deferProfile("user-a");
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    // Profile not ready: session exists, but publishing must be blocked.
    await openAuthDialog(dom);
    await submitPasswordLogin(dom, "a@example.com", "secret-a");
    await flushApp(2);
    await clickElement(byTestId(dom.container, "fstudio-publish")[0]);
    await flushApp(2);
    checkRights(byTestId(dom.container, "publish-rights")[0]);
    await flushApp(1);
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushApp(1);
    expect(fake.rpcCalls).toHaveLength(0);
    expect(dom.container.textContent).toContain(PUBLISH_REJECT_MESSAGES.AUTH_REQUIRED);

    fake.resolveProfile("user-a");
    await flushApp(6);
    await waitForAccountAuthenticated(dom, "Alice");
    await waitForMini(
      () => byTestId(dom.container, "publish-component-drawer").length === 0,
      "publish drawer did not close when profile became ready",
    );

    // Open confirmation as A, then silently switch the SDK session to B before clicking confirm.
    await openPublishConfirmPage(dom, "fable");
    fake.setCurrentSessionSilently(fake.createSessionForEmail("b@example.com"));
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushApp(6);
    expect(fake.rpcCalls.filter((call) => call.name === "submit_community_effect")).toHaveLength(0);
    expect(dom.container.textContent).toContain("登录状态已变化");
    await waitForAccountAuthenticated(dom, "Alice");

    // Signing out invalidates an open confirmation page before any submit.
    await openPublishConfirmPage(dom, "fable");
    await fake.auth.signOut();
    await flushApp(6);
    await waitForMini(
      () => byTestId(dom.container, "publish-component-drawer").length === 0,
      "publish drawer survived sign-out",
    );
    expect(fake.rpcCalls.filter((call) => call.name === "submit_community_effect")).toHaveLength(0);

    // A fresh A login and confirmation succeeds with A identity and A draft.
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    const call = await reconfirmAndSubmitAsA(dom, "fable", code);
    expect(call.sessionUserId).toBe("user-a");
    expect(call.args.p_code_tsx).toBe(code);
  } finally {
    dom.restore();
  }
});

it("does not apply an in-flight submit response after the session changes", async () => {
  const fake = new FakeSupabaseClient();
  const code =
    "export default function InFlightDraft() { return <div>alice inflight draft</div>; }\n";
  const detail = makeEntryDetail(
    {
      slug: "fable-inflight",
      name: "Fable Draft",
      category: "navigation",
      summary: "  ",
    },
    code,
  );
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    await openPublishConfirmPage(dom, "fable");
    const rpcGate = createDeferred<void>();
    fake.rpcGate = rpcGate;
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushApp(2);
    expect(fake.rpcCalls).toHaveLength(1);
    expect(fake.rpcCalls[0]?.sessionUserId).toBe("user-a");

    // Session changes while A's submit RPC is still in flight.
    await fake.auth.signOut();
    await flushApp(4);
    expect(byTestId(dom.container, "publish-component-drawer")).toHaveLength(0);

    rpcGate.resolve();
    fake.rpcGate = null;
    await flushApp(6);
    expect(fake.rpcCalls).toHaveLength(1);
    expect(dom.container.textContent).not.toContain("组件已公开。");
    // A fresh login still works and shows a clean state for the new user.
    await loginWithPassword(dom, "b@example.com", "secret-b", "Bob");
    expect(byTestId(dom.container, "publish-component-drawer")).toHaveLength(0);
  } finally {
    dom.restore();
  }
});

it("shows localized rejection guidance from the submit RPC without request fallback", async () => {
  const dom = setupMiniDom();
  try {
    const rpc = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({
      data: { ok: false, code: "G0_OFFICIAL_SOURCE", message: "raw-source-message" },
      error: null,
    }));
    const client = { rpc } as unknown as SupabaseClient;
    const opened = context({ ...workshop, category: "navigation" });
    dom.mount(
      React.createElement(PublishComponentDrawer, {
        open: true,
        request: opened,
        current: () => opened,
        onList: async () => ({ ok: true as const, effects: [] }),
        onSubmit: (payload) =>
          payload.kind === "edit"
            ? updateMyCommunityEffect(client, payload.input)
            : submitCommunityEffect(client, payload.input),
        onClose: () => undefined,
      }),
    );
    await flushAct();
    checkRights(byTestId(dom.container, "publish-rights")[0]);
    await flushAct();
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushAct();
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushAct();
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(dom.container.textContent).toContain(PUBLISH_REJECT_MESSAGES.G0_OFFICIAL_SOURCE);
    expect(dom.container.textContent).toContain("特效库 → 我发布的");
    expect(dom.container.textContent).not.toContain("raw-source-message");
  } finally {
    dom.restore();
  }
});

async function runPinnedTokenSubmitScenario(entry: "fable" | "studio") {
  const fake = new FakeSupabaseClient();
  fake.storageHooks.beforeRead = async () => {
    await Promise.resolve();
  };
  fake.storageHooks.beforeWrite = async () => {
    await Promise.resolve();
  };
  const code =
    entry === "fable"
      ? "export default function PinnedFableDraft() { return <div>pinned fable</div>; }\n"
      : "export default function PinnedStudioDraft() { return <div>pinned studio</div>; }\n";
  const detail = makeEntryDetail(
    {
      slug: `${entry}-pinned-draft`,
      name: entry === "fable" ? "Fable Draft" : "Studio Draft",
      category: "navigation",
      summary: "  ",
    },
    code,
  );
  const { dom } = await mountRealApp({ entry, detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    const aSession = fake.currentSession;
    expect(aSession?.user.id).toBe("user-a");
    await openPublishConfirmPage(dom, entry);

    const bSession = fake.createSessionForEmail("b@example.com");
    let switched = false;
    // Simulates B's canceled login completing _saveSession(B) after verify's getSession
    // read A but before fetchWithAuth performs its own getSession when sending the RPC.
    fake.beforeRequestTokenFetch = async () => {
      await Promise.resolve();
      if (!switched) {
        switched = true;
        fake.setCurrentSessionSilently(bSession);
      }
    };

    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushApp(8);

    const submitCalls = fake.rpcCalls.filter((call) => call.name === "submit_community_effect");
    expect(submitCalls).toHaveLength(1);
    const call = submitCalls[0];
    if (!call || !aSession) throw new Error("expected a pinned submit RPC call");
    expect(call.fetchedTokenUserId).toBe("user-b");
    expect(call.sessionUserId).toBe("user-a");
    expect(call.authHeader).toBe(`Bearer ${aSession.access_token}`);
    expect(call.args.p_code_tsx).toBe(code);
    expect(fake.rpcCalls.filter((item) => item.sessionUserId === "user-b")).toHaveLength(0);
    expect(dom.container.textContent).toContain("组件已公开。");
  } finally {
    dom.restore();
  }
}

it("pins the verified A token while a late B storage write lands before fetchWithAuth token read (FableStudioPage submit)", async () => {
  await runPinnedTokenSubmitScenario("fable");
});

it("pins the verified A token while a late B storage write lands before fetchWithAuth token read (ComponentStudio submit)", async () => {
  await runPinnedTokenSubmitScenario("studio");
});

it("pins the verified A token on listMyCommunityEffects even if storage switches to B before token read", async () => {
  const fake = new FakeSupabaseClient();
  fake.mineByUser["user-a"] = [
    {
      id: "own",
      slug: "old-draft",
      title: "旧稿",
      category: "nav",
      summary: "已有简介",
      status: "draft",
      updated_at: "2026-01-01T00:00:00.000Z",
    },
  ];
  const detail = makeEntryDetail({ slug: "fable-list-pin", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    const aSession = fake.currentSession;
    await clickElement(byTestId(dom.container, "fstudio-publish")[0]);
    await flushApp(2);
    const bSession = fake.createSessionForEmail("b@example.com");
    let switched = false;
    fake.beforeRequestTokenFetch = async () => {
      await Promise.resolve();
      if (!switched) {
        switched = true;
        fake.setCurrentSessionSilently(bSession);
      }
    };
    const editButton = findButtonByText(dom.container, "编辑已有稿件");
    expect(editButton).toBeDefined();
    await clickElement(editButton);
    await flushApp(8);
    expect(fake.listCalls).toHaveLength(1);
    const call = fake.listCalls[0];
    if (!call || !aSession) throw new Error("expected a pinned list request");
    expect(call.fetchedTokenUserId).toBe("user-b");
    expect(call.sessionUserId).toBe("user-a");
    expect(call.authHeader).toBe(`Bearer ${aSession.access_token}`);
    expect(call.userId).toBe("user-a");
    expect(fake.listCalls.filter((item) => item.sessionUserId === "user-b")).toHaveLength(0);
    expect(findSelectWithOption(dom.container, "own")).toBeDefined();
  } finally {
    dom.restore();
  }
});

it("pins the verified A token on updateMyCommunityEffect even if storage switches to B before token read", async () => {
  const fake = new FakeSupabaseClient();
  fake.mineByUser["user-a"] = [
    {
      id: "own",
      slug: "old-draft",
      title: "旧稿",
      category: "nav",
      summary: "已有简介",
      status: "draft",
      updated_at: "2026-01-01T00:00:00.000Z",
    },
  ];
  const detail = makeEntryDetail({ slug: "fable-update-pin", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    const aSession = fake.currentSession;
    await clickElement(byTestId(dom.container, "fstudio-publish")[0]);
    await flushApp(2);
    await clickElement(findButtonByText(dom.container, "编辑已有稿件"));
    await flushApp(6);
    expect(fake.listCalls).toHaveLength(1);
    const draftSelect = findSelectWithOption(dom.container, "own");
    expect(draftSelect).toBeDefined();
    setSelectValue(draftSelect, "own");
    await flushApp(2);
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushApp(2);
    expect(dom.container.textContent).toContain("保存修改");

    const bSession = fake.createSessionForEmail("b@example.com");
    let switched = false;
    fake.beforeRequestTokenFetch = async () => {
      await Promise.resolve();
      if (!switched) {
        switched = true;
        fake.setCurrentSessionSilently(bSession);
      }
    };
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushApp(8);

    const updateCalls = fake.rpcCalls.filter((call) => call.name === "update_my_community_effect");
    expect(updateCalls).toHaveLength(1);
    const call = updateCalls[0];
    if (!call || !aSession) throw new Error("expected a pinned update RPC call");
    expect(call.fetchedTokenUserId).toBe("user-b");
    expect(call.sessionUserId).toBe("user-a");
    expect(call.authHeader).toBe(`Bearer ${aSession.access_token}`);
    expect(call.args.p_effect_id).toBe("own");
    expect(fake.rpcCalls.filter((item) => item.sessionUserId === "user-b")).toHaveLength(0);
  } finally {
    dom.restore();
  }
});

async function runUnsettledAttemptBlockScenario(entry: "fable" | "studio") {
  const fake = new FakeSupabaseClient();
  const detail = makeEntryDetail({
    slug: `${entry}-unsettled-block`,
    name: entry === "fable" ? "Fable Draft" : "Studio Draft",
    category: "navigation",
  });
  const { dom } = await mountRealApp({ entry, detail, client: fake });
  try {
    const bGate = fake.deferPassword("b@example.com");
    fake.deferProfile("user-b");
    await openAuthDialog(dom);
    await submitPasswordLogin(dom, "b@example.com", "secret-b");
    await flushApp(1);
    await closeAuthDialog(dom);
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");

    const trigger =
      entry === "fable"
        ? byTestId(dom.container, "fstudio-publish")[0]
        : byTestId(dom.container, "studio-open-publish")[0];
    await clickElement(trigger);
    await flushApp(2);
    const editButton = findButtonByText(dom.container, "编辑已有稿件");
    expect(editButton).toBeDefined();
    await clickElement(editButton);
    await flushApp(4);
    expect(fake.listCalls).toHaveLength(0);
    expect(fake.rpcCalls).toHaveLength(0);
    expect(dom.container.textContent).toContain("登录状态已变化");
    expect(dom.container.textContent).toContain("正在取消旧登录");
    await waitForMini(
      () => byTestId(dom.container, "publish-component-drawer").length === 0,
      "blocked list should close the publish drawer",
    );

    await clickElement(trigger);
    await flushApp(2);
    checkRights(byTestId(dom.container, "publish-rights")[0]);
    await flushApp(1);
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushApp(2);
    expect(dom.container.textContent).toContain("确认投稿");
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushApp(4);
    expect(fake.rpcCalls.filter((call) => call.name === "submit_community_effect")).toHaveLength(0);
    expect(dom.container.textContent).toContain("登录状态已变化");

    // Let the canceled background login settle so the test leaves no pending promise behind.
    bGate.resolve(fake.createSessionForEmail("b@example.com"));
    await flushApp(6);
  } finally {
    dom.restore();
  }
}

it("blocks FableStudioPage list and submit with 0 requests while a canceled password login is still unsettled", async () => {
  await runUnsettledAttemptBlockScenario("fable");
});

it("blocks ComponentStudio list and submit with 0 requests while a canceled password login is still unsettled", async () => {
  await runUnsettledAttemptBlockScenario("studio");
});

it("rejects applying a submit response when TOKEN_REFRESHED arrives after verify before the pinned RPC completes", async () => {
  const fake = new FakeSupabaseClient();
  const detail = makeEntryDetail({ slug: "fable-refresh-boundary", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    const oldSession = fake.currentSession;
    await openPublishConfirmPage(dom, "fable");
    const refreshed = fake.createSessionForEmail("a@example.com");
    let refreshedOnce = false;
    fake.beforeRequestTokenFetch = async () => {
      if (!refreshedOnce) {
        refreshedOnce = true;
        await fake.activateSession(refreshed, "TOKEN_REFRESHED");
      }
    };
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushApp(10);
    const submitCalls = fake.rpcCalls.filter((call) => call.name === "submit_community_effect");
    expect(submitCalls).toHaveLength(1);
    expect(submitCalls[0]?.sessionUserId).toBe("user-a");
    expect(submitCalls[0]?.authHeader).toBe(`Bearer ${oldSession?.access_token}`);
    expect(dom.container.textContent).not.toContain("组件已公开。");
    expect(dom.container.textContent).toContain("登录状态已变化");
    expect(fake.currentSession?.access_token).toBe(refreshed.access_token);
  } finally {
    dom.restore();
  }
});

it("canceling GitHub sign-in invalidates the App attempt so a late code exchange cannot log in", async () => {
  const fake = new FakeSupabaseClient();
  const detail = makeEntryDetail({ slug: "fable-github-cancel", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await openAuthDialog(dom);
    const exchangeGate = fake.deferExchange();
    await clickElement(byTestId(dom.container, "auth-github-button")[0]);
    await flushApp(2);
    await waitForMini(() => fake.exchangeCodes.length === 1, "GitHub exchange did not start");
    expect(byTestId(dom.container, "auth-oauth-waiting")).toHaveLength(1);
    await clickElement(byTestId(dom.container, "auth-cancel-oauth")[0]);
    await flushApp(2);
    expect(dom.container.textContent).toContain("已取消 GitHub 登录");

    exchangeGate.resolve(fake.createSessionForEmail("b@example.com"));
    await flushApp(12);

    expect(fake.profileRequests).not.toContain("user-b");
    expect(fake.currentSession).toBeNull();
    const account = accountButton(dom);
    expect(account?.getAttribute("data-bn-account-state") ?? "").not.toBe("authenticated");
    await waitForMini(
      () => (accountButton(dom)?.getAttribute("data-bn-account-state") ?? "") !== "authenticated",
      "late GitHub exchange must not authenticate",
    );
    expect(dom.container.textContent).not.toContain("Bob");
  } finally {
    dom.restore();
  }
});

it("canceling slow GitHub then starting a new GitHub attempt rejects the old exchange while the new attempt fails", async () => {
  const fake = new FakeSupabaseClient();
  const detail = makeEntryDetail({ slug: "fable-github-cancel-refail", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await openAuthDialog(dom);
    const firstExchange = fake.deferExchange();
    const secondExchange = fake.deferExchange();
    await clickElement(byTestId(dom.container, "auth-github-button")[0]);
    await flushApp(2);
    await waitForMini(() => fake.exchangeCodes.length === 1, "first GitHub exchange did not start");
    await clickElement(byTestId(dom.container, "auth-cancel-oauth")[0]);
    await flushApp(2);
    expect(dom.container.textContent).toContain("已取消 GitHub 登录");

    await clickElement(byTestId(dom.container, "auth-github-button")[0]);
    await flushApp(2);
    await waitForMini(
      () => fake.exchangeCodes.length === 2,
      "second GitHub exchange did not start",
    );
    firstExchange.resolve(fake.createSessionForEmail("b@example.com"));
    await flushApp(8);
    expect(fake.profileRequests).not.toContain("user-b");
    expect(fake.currentSession).toBeNull();

    secondExchange.reject({ code: "oauth_timeout" });
    await flushApp(12);
    expect(fake.profileRequests).not.toContain("user-b");
    expect(fake.currentSession).toBeNull();
    expect(accountButton(dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(dom.container.textContent).not.toContain("Bob");
  } finally {
    dom.restore();
  }
});

it("a normal new GitHub login after canceling a slow exchange still authenticates its own session", async () => {
  const fake = new FakeSupabaseClient();
  const detail = makeEntryDetail({ slug: "fable-github-cancel-resuccess", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await openAuthDialog(dom);
    const firstExchange = fake.deferExchange();
    const secondExchange = fake.deferExchange();
    await clickElement(byTestId(dom.container, "auth-github-button")[0]);
    await flushApp(2);
    await waitForMini(() => fake.exchangeCodes.length === 1, "first GitHub exchange did not start");
    await clickElement(byTestId(dom.container, "auth-cancel-oauth")[0]);
    await flushApp(2);
    await clickElement(byTestId(dom.container, "auth-github-button")[0]);
    await flushApp(2);
    await waitForMini(
      () => fake.exchangeCodes.length === 2,
      "second GitHub exchange did not start",
    );

    firstExchange.resolve(fake.createSessionForEmail("b@example.com"));
    await flushApp(8);
    expect(fake.currentSession).toBeNull();
    expect(fake.profileRequests).not.toContain("user-b");

    secondExchange.resolve(fake.createSessionForEmail("c@example.com"));
    await flushApp(12);
    await waitForAccountAuthenticated(dom, "Carol");
    expect(fake.currentSession?.user.id).toBe("user-c");
    expect(fake.profileRequests).not.toContain("user-b");
    expect(fake.profileRequests).toContain("user-c");
    expect(dom.container.textContent).not.toContain("Bob");
  } finally {
    dom.restore();
  }
});

it("a late canceled GitHub exchange arriving after a new GitHub success keeps the new account", async () => {
  const fake = new FakeSupabaseClient();
  const detail = makeEntryDetail({ slug: "fable-github-late-after-success", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await openAuthDialog(dom);
    const firstExchange = fake.deferExchange();
    const secondExchange = fake.deferExchange();
    await clickElement(byTestId(dom.container, "auth-github-button")[0]);
    await flushApp(2);
    await waitForMini(() => fake.exchangeCodes.length === 1, "first GitHub exchange did not start");
    await clickElement(byTestId(dom.container, "auth-cancel-oauth")[0]);
    await flushApp(2);
    await clickElement(byTestId(dom.container, "auth-github-button")[0]);
    await flushApp(2);
    await waitForMini(
      () => fake.exchangeCodes.length === 2,
      "second GitHub exchange did not start",
    );
    secondExchange.resolve(fake.createSessionForEmail("c@example.com"));
    await flushApp(12);
    await waitForAccountAuthenticated(dom, "Carol");
    expect(fake.currentSession?.user.id).toBe("user-c");

    firstExchange.resolve(fake.createSessionForEmail("b@example.com"));
    await flushApp(12);
    await waitForAccountAuthenticated(dom, "Carol");
    expect(fake.currentSession?.user.id).toBe("user-c");
    expect(fake.profileRequests).not.toContain("user-b");
    expect(dom.container.textContent).not.toContain("Bob");
  } finally {
    dom.restore();
  }
});

it("canceling a slow password login then starting GitHub cannot authenticate the old password session", async () => {
  const fake = new FakeSupabaseClient();
  const detail = makeEntryDetail({ slug: "fable-password-cancel-github", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await openAuthDialog(dom);
    const passwordGate = fake.deferPassword("b@example.com");
    await submitPasswordLogin(dom, "b@example.com", "secret-b");
    await flushApp(2);
    expect(fake.passwordStarts).toEqual(["b@example.com"]);
    await closeAuthDialog(dom);

    const ghExchange = fake.deferExchange();
    await openAuthDialog(dom);
    await clickElement(byTestId(dom.container, "auth-github-button")[0]);
    await flushApp(2);
    await waitForMini(() => fake.exchangeCodes.length === 1, "GitHub exchange did not start");
    passwordGate.resolve(fake.createSessionForEmail("b@example.com"));
    await flushApp(8);
    expect(fake.profileRequests).not.toContain("user-b");
    expect(fake.currentSession).toBeNull();

    ghExchange.reject({ code: "oauth_timeout" });
    await flushApp(12);
    expect(fake.profileRequests).not.toContain("user-b");
    expect(fake.currentSession).toBeNull();
    expect(accountButton(dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(dom.container.textContent).not.toContain("Bob");
  } finally {
    dom.restore();
  }
});

it("recovery setSession timeout followed by a late completion leaves no stale session or auto-login", async () => {
  const fake = new FakeSupabaseClient();
  const detail = makeEntryDetail({ slug: "fable-recovery-timeout-late", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    const setGate = fake.deferSetSession();
    const lateSession = fake.createSessionForEmail("c@example.com");
    await fake.activateSession(lateSession, "SIGNED_IN");
    await flushApp(4);
    expect(fake.setSessionCalls.length).toBeGreaterThanOrEqual(1);

    await waitForRecoveryTimeout();
    expect(fake.currentSession).toBeNull();
    expect(accountButton(dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(dom.container.textContent).not.toContain("Alice");

    setGate.resolve();
    await flushApp(12);
    expect(fake.currentSession).toBeNull();
    expect(fake.profileRequests.filter((id) => id === "user-a")).toHaveLength(1);
    expect(accountButton(dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(dom.container.textContent).not.toContain("Alice");
  } finally {
    dom.restore();
  }
}, 15000);

it("a setSession restore completing while a new login is pending is cleared and cannot survive its failure", async () => {
  const fake = new FakeSupabaseClient();
  const detail = makeEntryDetail({ slug: "fable-recovery-pending-fail", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    const setGate = fake.deferSetSession();
    await fake.activateSession(fake.createSessionForEmail("c@example.com"), "SIGNED_IN");
    await flushApp(4);
    const bGate = fake.deferPassword("b@example.com");
    await openAuthDialog(dom);
    await submitPasswordLogin(dom, "b@example.com", "secret-b");
    await flushApp(2);
    expect(fake.passwordStarts).toContain("b@example.com");

    await React.act(async () => {
      setGate.resolve();
      await Promise.resolve();
    });
    await flushApp(12);
    expect(fake.currentSession).toBeNull();
    expect(fake.profileRequests).not.toContain("user-b");
    expect(accountButton(dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(dom.container.textContent).not.toContain("Bob");

    bGate.reject(new Error("network down"));
    await flushApp(12);
    expect(fake.currentSession).toBeNull();
    expect(fake.profileRequests).not.toContain("user-b");
    expect(accountButton(dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(dom.container.textContent).not.toContain("Bob");
  } finally {
    dom.restore();
  }
});

it("recovery timeout with a canceled pending login clears storage even when setSession resolves late", async () => {
  const fake = new FakeSupabaseClient();
  const detail = makeEntryDetail({ slug: "fable-recovery-timeout-cancel", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    const setGate = fake.deferSetSession();
    await fake.activateSession(fake.createSessionForEmail("c@example.com"), "SIGNED_IN");
    await flushApp(4);
    const bGate = fake.deferPassword("b@example.com");
    await openAuthDialog(dom);
    await submitPasswordLogin(dom, "b@example.com", "secret-b");
    await flushApp(2);

    await waitForRecoveryTimeout();
    expect(fake.currentSession).toBeNull();
    await closeAuthDialog(dom);
    bGate.reject(new Error("cancelled"));
    await flushApp(10);
    expect(fake.currentSession).toBeNull();
    expect(accountButton(dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );

    setGate.resolve();
    await flushApp(12);
    expect(fake.currentSession).toBeNull();
    expect(fake.profileRequests).not.toContain("user-b");
    expect(fake.profileRequests.filter((id) => id === "user-a")).toHaveLength(1);
    expect(accountButton(dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(dom.container.textContent).not.toContain("Alice");
  } finally {
    dom.restore();
  }
}, 15000);

it("a new login completing after recovery timeout keeps its session when the old setSession resolves late", async () => {
  const fake = new FakeSupabaseClient();
  const detail = makeEntryDetail({ slug: "fable-recovery-timeout-success", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    const setGate = fake.deferSetSession();
    await fake.activateSession(fake.createSessionForEmail("c@example.com"), "SIGNED_IN");
    await flushApp(4);
    await waitForRecoveryTimeout();
    expect(fake.currentSession).toBeNull();

    await loginWithPassword(dom, "b@example.com", "secret-b", "Bob");
    expect(fake.currentSession?.user.id).toBe("user-b");
    const signOutsAfterB = fake.signOutCalls;

    setGate.resolve();
    await flushApp(12);
    expect(fake.signOutCalls).toBe(signOutsAfterB);
    await waitForAccountAuthenticated(dom, "Bob");
    expect(fake.currentSession?.user.id).toBe("user-b");
    expect(fake.profileRequests.filter((id) => id === "user-a")).toHaveLength(1);
    expect(dom.container.textContent).not.toContain("Alice");
  } finally {
    dom.restore();
  }
}, 15000);

it("a setSession restore error during recovery does not sign out a legitimate active login", async () => {
  const fake = new FakeSupabaseClient();
  const detail = makeEntryDetail({ slug: "fable-recovery-error-active", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    const setGate = fake.deferSetSession();
    fake.failNextSetSession();
    await fake.activateSession(fake.createSessionForEmail("c@example.com"), "SIGNED_IN");
    await flushApp(4);
    expect(fake.setSessionCalls.length).toBeGreaterThanOrEqual(1);

    await loginWithPassword(dom, "b@example.com", "secret-b", "Bob");
    expect(fake.currentSession?.user.id).toBe("user-b");
    const signOutsAfterB = fake.signOutCalls;

    setGate.resolve();
    await flushApp(12);
    expect(fake.signOutCalls).toBe(signOutsAfterB);
    await waitForAccountAuthenticated(dom, "Bob");
    expect(fake.currentSession?.user.id).toBe("user-b");
    expect(fake.profileRequests.filter((id) => id === "user-a")).toHaveLength(1);
    expect(dom.container.textContent).not.toContain("Alice");
  } finally {
    dom.restore();
  }
});

it("signing out during recovery immediately aborts the stale restore and stays signed out", async () => {
  const fake = new FakeSupabaseClient();
  const detail = makeEntryDetail({ slug: "fable-recovery-signout", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    await openAccountPopover(dom);
    const bSession = fake.createSessionForEmail("b@example.com");
    fake.setCurrentSessionSilently(bSession);

    // Trigger unexpected-session recovery while the account popover still exposes logout
    // in the same tick (before React re-renders the guest popover).
    fake.emitAuthEvent("SIGNED_IN", bSession);
    const signout = byTestId(dom.container, "account-signout-button")[0];
    expect(signout).toBeDefined();
    await React.act(async () => {
      signout?.dispatchEvent(createMiniDispatchEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    await flushApp(10);

    expect(fake.currentSession).toBeNull();
    expect(fake.profileRequests.filter((id) => id === "user-a")).toHaveLength(1);
    expect(accountButton(dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(dom.container.textContent).not.toContain("Alice");
  } finally {
    dom.restore();
  }
});

it("sign-out event during recovery ends the restore and does not revive the old session after setSession resolves", async () => {
  const fake = new FakeSupabaseClient();
  const detail = makeEntryDetail({ slug: "fable-recovery-signout-gated", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    const setGate = fake.deferSetSession();
    const bSession = fake.createSessionForEmail("b@example.com");
    await fake.activateSession(bSession, "SIGNED_IN");
    await flushApp(4);
    expect(fake.setSessionCalls.length).toBeGreaterThanOrEqual(1);

    await fake.auth.signOut();
    await flushApp(4);
    setGate.resolve();
    await flushApp(12);

    expect(fake.currentSession).toBeNull();
    expect(fake.profileRequests.filter((id) => id === "user-a")).toHaveLength(1);
    expect(accountButton(dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(dom.container.textContent).not.toContain("Alice");
  } finally {
    dom.restore();
  }
});

it("a new login B started during recovery wins over the stale A restore", async () => {
  const fake = new FakeSupabaseClient();
  const detail = makeEntryDetail({ slug: "fable-recovery-new-login", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    const setGate = fake.deferSetSession();
    const lateSession = fake.createSessionForEmail("b@example.com");
    await fake.activateSession(lateSession, "SIGNED_IN");
    await flushApp(4);
    expect(fake.setSessionCalls.length).toBeGreaterThanOrEqual(1);

    // Recovery already synchronously cleared authenticated state, so the guest account
    // button opens the auth dialog and B can log in while setSession(A) is still pending.
    await loginWithPassword(dom, "b@example.com", "secret-b", "Bob");
    expect(fake.profileRequests).toContain("user-b");

    setGate.resolve();
    await flushApp(12);

    await waitForAccountAuthenticated(dom, "Bob");
    expect(dom.container.textContent).not.toContain("Alice");
    expect(fake.profileRequests.filter((id) => id === "user-a")).toHaveLength(1);
    expect(fake.currentSession?.user.id).toBe("user-b");
  } finally {
    dom.restore();
  }
});

it("closing AuthDialog while the profile fetch is pending cancels the sync and does not log in", async () => {
  const fake = new FakeSupabaseClient();
  fake.deferProfile("user-a");
  const detail = makeEntryDetail({ slug: "fable-close-slow-profile", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await openAuthDialog(dom);
    await submitPasswordLogin(dom, "a@example.com", "secret-a");
    await flushApp(2);
    expect(fake.profileRequests).toContain("user-a");
    await closeAuthDialog(dom);
    fake.resolveProfile("user-a");
    await flushApp(10);

    expect(dom.container.textContent).not.toContain("Alice");
    expect(accountButton(dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(fake.currentSession).toBeNull();
    expect(fake.rpcCalls).toHaveLength(0);
  } finally {
    dom.restore();
  }
});

it("a new attempt after closing cannot let the old slow-profile sync authenticate", async () => {
  const fake = new FakeSupabaseClient();
  fake.deferProfile("user-a");
  const detail = makeEntryDetail({ slug: "fable-stale-sync", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await openAuthDialog(dom);
    await submitPasswordLogin(dom, "a@example.com", "secret-a");
    await flushApp(2);
    expect(fake.profileRequests).toContain("user-a");
    await closeAuthDialog(dom);
    await flushApp(2);

    // A later failed attempt starts a newer attempt generation but never starts a new
    // sync; the old slow-profile sync must stay canceled instead of authenticating A.
    await openAuthDialog(dom);
    await submitPasswordLogin(dom, "not-an-email", "secret-c");
    await flushApp(2);
    fake.resolveProfile("user-a");
    await flushApp(12);

    expect(dom.container.textContent).not.toContain("Alice");
    expect(accountButton(dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(fake.profileRequests.filter((id) => id === "user-a")).toHaveLength(1);
    expect(fake.currentSession).toBeNull();
  } finally {
    dom.restore();
  }
});

it("copy AI Prompt login canceled then GitHub retry failure never consumes quota or writes clipboard for the stale exchange account", async () => {
  const fake = new FakeSupabaseClient();
  fake.rpcResponses.set("consume_copy_quota", ALLOWED_COPY_RESPONSE);
  const clipboard = installFakeClipboard();
  const detail = makeEntryDetail({ slug: "fable-copy-retry-fail", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await openFablePromptCopyForGuest(dom);
    const firstExchange = fake.deferExchange();
    const secondExchange = fake.deferExchange();
    await clickElement(byTestId(dom.container, "auth-github-button")[0]);
    await flushApp(2);
    await waitForMini(() => fake.exchangeCodes.length === 1, "first GitHub exchange did not start");
    await clickElement(byTestId(dom.container, "auth-cancel-oauth")[0]);
    await flushApp(2);
    await clickElement(byTestId(dom.container, "auth-github-button")[0]);
    await flushApp(2);
    await waitForMini(
      () => fake.exchangeCodes.length === 2,
      "second GitHub exchange did not start",
    );
    firstExchange.resolve(fake.createSessionForEmail("b@example.com"));
    await flushApp(10);
    secondExchange.reject({ code: "oauth_timeout" });
    await flushApp(14);

    expect(fake.profileRequests).not.toContain("user-b");
    expect(fake.currentSession).toBeNull();
    expect(clipboard.writes).toHaveLength(0);
    expect(fake.rpcCalls.filter((call) => call.name === "consume_copy_quota")).toHaveLength(0);
    expect(fake.rpcCalls.filter((call) => call.name === "submit_community_effect")).toHaveLength(0);
    expect(fake.rpcCalls.filter((call) => call.name === "update_my_community_effect")).toHaveLength(
      0,
    );
    expect(fake.listCalls).toHaveLength(0);
    expect(accountButton(dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(dom.container.textContent).not.toContain("Bob");
    expect(dom.container.textContent).not.toContain("已复制带参");
  } finally {
    clipboard.restore();
    dom.restore();
  }
});

it("copy AI Prompt login cancel then GitHub retry success resumes once only for the new exchange account", async () => {
  const fake = new FakeSupabaseClient();
  fake.rpcResponses.set("consume_copy_quota", ALLOWED_COPY_RESPONSE);
  const clipboard = installFakeClipboard();
  const detail = makeEntryDetail({ slug: "fable-copy-retry-success", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await openFablePromptCopyForGuest(dom);
    const firstExchange = fake.deferExchange();
    const secondExchange = fake.deferExchange();
    await clickElement(byTestId(dom.container, "auth-github-button")[0]);
    await flushApp(2);
    await waitForMini(() => fake.exchangeCodes.length === 1, "first GitHub exchange did not start");
    await clickElement(byTestId(dom.container, "auth-cancel-oauth")[0]);
    await flushApp(2);
    await clickElement(byTestId(dom.container, "auth-github-button")[0]);
    await flushApp(2);
    await waitForMini(
      () => fake.exchangeCodes.length === 2,
      "second GitHub exchange did not start",
    );
    firstExchange.resolve(fake.createSessionForEmail("b@example.com"));
    await flushApp(10);
    expect(fake.currentSession).toBeNull();
    expect(clipboard.writes).toHaveLength(0);
    expect(fake.rpcCalls.filter((call) => call.name === "consume_copy_quota")).toHaveLength(0);

    secondExchange.resolve(fake.createSessionForEmail("c@example.com"));
    await flushApp(16);
    await waitForAccountAuthenticated(dom, "Carol");
    expect(fake.currentSession?.user.id).toBe("user-c");
    expect(fake.profileRequests).not.toContain("user-b");
    expect(fake.profileRequests).toContain("user-c");
    const consumeCalls = fake.rpcCalls.filter((call) => call.name === "consume_copy_quota");
    expect(consumeCalls).toHaveLength(1);
    expect(consumeCalls[0]?.sessionUserId).toBe("user-c");
    expect(consumeCalls[0]?.fetchedTokenUserId).toBe("user-c");
    expect(consumeCalls[0]?.args).toMatchObject({
      p_copy_kind: "prompt",
      p_source_app: "desktop",
    });
    expect(clipboard.writes).toHaveLength(1);
    expect(clipboard.writes[0]?.length).toBeGreaterThan(0);
    expect(fake.rpcCalls.filter((call) => call.name === "submit_community_effect")).toHaveLength(0);
    expect(fake.rpcCalls.filter((call) => call.name === "update_my_community_effect")).toHaveLength(
      0,
    );
    expect(fake.listCalls).toHaveLength(0);
    expect(dom.container.textContent).not.toContain("Bob");
    expect(dom.container.textContent).toContain("已复制带参");
  } finally {
    clipboard.restore();
    dom.restore();
  }
});

it("an unknown AuthApiError from profile fetch is shown as generic copy and never leaks raw text", async () => {
  const fake = new FakeSupabaseClient();
  const raw = "unexpected profile token?code=private-profile";
  fake.failProfile("user-a", { name: "AuthApiError", code: "AUTH_799", message: raw });
  const detail = makeEntryDetail({ slug: "fable-profile-auth-error", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await openAuthDialog(dom);
    await submitPasswordLogin(dom, "a@example.com", "secret-a");
    await flushApp(12);
    expect(fake.profileRequests).toContain("user-a");
    expect(dom.container.textContent).toContain("读取账号资料失败");
    expect(dom.container.textContent).toContain("账号服务暂不可用，请稍后重试");
    expect(dom.container.textContent).not.toContain(raw);
    expect(dom.container.textContent).not.toContain("private-profile");
    expect(dom.container.textContent).not.toContain("unexpected profile");
  } finally {
    dom.restore();
  }
});

it("a late recovery restore after timeout cannot preseed a fresh Guest login as A", async () => {
  const fake = new FakeSupabaseClient();
  const detail = makeEntryDetail({ slug: "fable-recovery-timeout-guest", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    const setGate = fake.deferSetSession();
    await fake.activateSession(fake.createSessionForEmail("c@example.com"), "SIGNED_IN");
    await flushApp(4);
    await waitForRecoveryTimeout();
    expect(fake.currentSession).toBeNull();

    setGate.resolve();
    await flushApp(12);
    expect(fake.currentSession).toBeNull();
    expect(accountButton(dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(dom.container.textContent).not.toContain("Alice");

    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    await waitForAccountAuthenticated(dom, "Alice");
    expect(fake.currentSession?.user.id).toBe("user-a");
    expect(fake.profileRequests.filter((id) => id === "user-a")).toHaveLength(2);
  } finally {
    dom.restore();
  }
}, 15000);

async function runCopyCancelRetryLateBRace(kind: "github-retry" | "password-to-github") {
  const fake = new FakeSupabaseClient();
  fake.rpcResponses.set("consume_copy_quota", ALLOWED_COPY_RESPONSE);
  const clipboard = installFakeClipboard();
  const detail = makeEntryDetail({ slug: `fable-copy-late-b-${kind}`, name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await openFablePromptCopyForGuest(dom);
    let firstExchange: ReturnType<typeof createDeferred<Session>> | null = null;
    let secondExchange: ReturnType<typeof createDeferred<Session>> | null = null;
    let bPasswordGate: ReturnType<typeof createDeferred<Session>> | null = null;
    if (kind === "github-retry") {
      firstExchange = fake.deferExchange();
      secondExchange = fake.deferExchange();
      await clickElement(byTestId(dom.container, "auth-github-button")[0]);
      await flushApp(2);
      await waitForMini(
        () => fake.exchangeCodes.length === 1,
        "first GitHub exchange did not start",
      );
      await clickElement(byTestId(dom.container, "auth-cancel-oauth")[0]);
      await flushApp(2);
      await clickElement(byTestId(dom.container, "auth-github-button")[0]);
      await flushApp(2);
      await waitForMini(
        () => fake.exchangeCodes.length === 2,
        "second GitHub exchange did not start",
      );
    } else {
      bPasswordGate = fake.deferPassword("b@example.com");
      await submitPasswordLogin(dom, "b@example.com", "secret-b");
      await flushApp(2);
      expect(fake.passwordStarts).toEqual(["b@example.com"]);
      await closeAuthDialog(dom);
      await openAuthDialog(dom);
      secondExchange = fake.deferExchange();
      await clickElement(byTestId(dom.container, "auth-github-button")[0]);
      await flushApp(2);
      await waitForMini(() => fake.exchangeCodes.length === 1, "GitHub exchange did not start");
    }

    // C login succeeds, but its profile response is deliberately held while C's setSession restore
    // is still pending. This is the exact window where a late B storage write used to charge B.
    fake.deferProfile("user-c");
    const setGate = fake.deferSetSession();
    const cSession = fake.createSessionForEmail("c@example.com");
    const bSession = fake.createSessionForEmail("b@example.com");
    if (kind === "github-retry") {
      secondExchange?.resolve(cSession);
    } else {
      secondExchange?.resolve(cSession);
    }
    await flushApp(8);
    expect(fake.profileRequests).toContain("user-c");
    expect(fake.currentSession?.user.id).toBe("user-c");

    // Late B write lands in shared storage while C's profile is still pending.
    if (kind === "github-retry") {
      firstExchange?.resolve(bSession);
    } else {
      bPasswordGate?.resolve(bSession);
    }
    await flushApp(10);
    await waitForMini(
      () => fake.setSessionCalls.length >= 1,
      "C restore setSession did not start during late B write",
    );

    // Release C's profile while C's setSession restore is still gated: old B must stay at zero
    // consume/clipboard/publish and C auto-copy must stay paused.
    fake.resolveProfile("user-c");
    await flushApp(10);
    expect(fake.profileRequests).not.toContain("user-b");
    expect(fake.rpcCalls.filter((call) => call.name === "consume_copy_quota")).toHaveLength(0);
    expect(fake.rpcCalls.filter((call) => call.name === "submit_community_effect")).toHaveLength(0);
    expect(fake.rpcCalls.filter((call) => call.name === "update_my_community_effect")).toHaveLength(
      0,
    );
    expect(fake.listCalls).toHaveLength(0);
    expect(clipboard.writes).toHaveLength(0);

    // Safe recovery completes C restore; auto-copy then runs exactly once, pinned to C.
    setGate.resolve();
    await flushApp(16);
    await waitForMini(
      () => clipboard.writes.length === 1,
      "C safe recovery did not resume the pending copy once",
    );
    const consumeCalls = fake.rpcCalls.filter((call) => call.name === "consume_copy_quota");
    expect(consumeCalls).toHaveLength(1);
    expect(consumeCalls[0]?.sessionUserId).toBe("user-c");
    expect(consumeCalls[0]?.fetchedTokenUserId).toBe("user-c");
    expect(consumeCalls[0]?.authHeader).toBe(`Bearer ${cSession.access_token}`);
    expect(clipboard.writes).toHaveLength(1);
    expect(fake.rpcCalls.filter((call) => call.name === "submit_community_effect")).toHaveLength(0);
    expect(fake.rpcCalls.filter((call) => call.name === "update_my_community_effect")).toHaveLength(
      0,
    );
    expect(fake.listCalls).toHaveLength(0);
    expect(fake.profileRequests).not.toContain("user-b");
    expect(dom.container.textContent).not.toContain("Bob");
    expect(fake.currentSession?.user.id).toBe("user-c");
  } finally {
    clipboard.restore();
    dom.restore();
  }
}

it("copy AI Prompt GitHub cancel+retry pauses auto-copy during late B storage write and resumes once for C", async () => {
  await runCopyCancelRetryLateBRace("github-retry");
});

it("copy AI Prompt password cancel then GitHub pauses auto-copy during late B storage write and resumes once for C", async () => {
  await runCopyCancelRetryLateBRace("password-to-github");
});

it("copy pins the verified C token on consume and skips clipboard when storage switches during the RPC", async () => {
  const fake = new FakeSupabaseClient();
  fake.rpcResponses.set("consume_copy_quota", ALLOWED_COPY_RESPONSE);
  const clipboard = installFakeClipboard();
  const detail = makeEntryDetail({ slug: "fable-copy-clipboard-recheck", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await openFablePromptCopyForGuest(dom);
    let cToken = "";
    fake.beforeRequestTokenFetch = async () => {
      await Promise.resolve();
      const current = fake.currentSession;
      if (current?.user.id === "user-c" && !cToken) {
        cToken = current.access_token;
        fake.setCurrentSessionSilently(fake.createSessionForEmail("b@example.com"));
      }
    };
    await submitPasswordLogin(dom, "c@example.com", "secret-c");
    await flushApp(16);
    const consumeCalls = fake.rpcCalls.filter((call) => call.name === "consume_copy_quota");
    expect(consumeCalls).toHaveLength(1);
    expect(consumeCalls[0]?.sessionUserId).toBe("user-c");
    expect(consumeCalls[0]?.fetchedTokenUserId).toBe("user-b");
    expect(consumeCalls[0]?.authHeader).toBe(`Bearer ${cToken}`);
    expect(clipboard.writes).toHaveLength(0);
    expect(dom.container.textContent).not.toContain("已复制带参");
  } finally {
    clipboard.restore();
    dom.restore();
  }
});

it("timeout A late write then failed C restore cleanup clears both UI and storage and requires reauth on remount", async () => {
  const fake = new FakeSupabaseClient();
  const detail = makeEntryDetail({ slug: "fable-late-a-failed-c", name: "Fable Draft" });
  let mounted = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(mounted.dom, "a@example.com", "secret-a", "Alice");
    const setGate = fake.deferSetSession();
    await fake.activateSession(fake.createSessionForEmail("c@example.com"), "SIGNED_IN");
    await flushApp(4);
    expect(fake.setSessionCalls.length).toBeGreaterThanOrEqual(1);
    await waitForRecoveryTimeout();
    expect(fake.currentSession).toBeNull();

    // C logs in while the old A setSession is still pending, then settling A writes storage
    // before C's re-assert fails. UI must not keep showing C while storage/remount has A.
    await loginWithPassword(mounted.dom, "c@example.com", "secret-c", "Carol");
    const cSession = fake.currentSession;
    if (!cSession) throw new Error("expected C session before late A write");
    fake.failSetSessionForToken(cSession.access_token, {
      name: "AuthApiError",
      code: "AUTH_SESSION_ERROR",
      message: "reassert C failed",
    });
    setGate.resolve();
    await flushApp(16);

    expect(fake.currentSession).toBeNull();
    expect(accountButton(mounted.dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(mounted.dom.container.textContent).not.toContain("Carol");

    // Remount must be guest (neither stale A nor mismatched C), and cannot submit before reauth.
    mounted.dom.restore();
    mounted = await mountRealApp({ entry: "fable", detail, client: fake });
    await flushApp(8);
    expect(fake.currentSession).toBeNull();
    expect(accountButton(mounted.dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(mounted.dom.container.textContent).not.toContain("Alice");
    expect(mounted.dom.container.textContent).not.toContain("Carol");
    const submitBefore = fake.rpcCalls.filter((call) => call.name === "submit_community_effect");
    expect(submitBefore).toHaveLength(0);
    expect(fake.listCalls).toHaveLength(0);
    expect(fake.profileRequests.filter((id) => id === "user-a")).toHaveLength(1);
    expect(fake.profileRequests.filter((id) => id === "user-c")).toHaveLength(1);
  } finally {
    mounted.dom.restore();
  }
}, 20000);

async function runStaleAllowedCopyReloginRegression(
  reloginEmail: "a@example.com" | "c@example.com",
) {
  const fake = new FakeSupabaseClient();
  fake.rpcResponses.set("consume_copy_quota", ALLOWED_COPY_RESPONSE);
  const clipboard = installFakeClipboard();
  const detail = makeEntryDetail({
    slug: `fable-copy-stale-allowed-${reloginEmail.split("@")[0]}`,
    name: "Fable Draft",
  });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    // Recovery of A times out after a stale C sign-in event; the old setSession(A) is still pending.
    const setGate = fake.deferSetSession();
    await fake.activateSession(fake.createSessionForEmail("c@example.com"), "SIGNED_IN");
    await flushApp(4);
    expect(fake.setSessionCalls.length).toBeGreaterThanOrEqual(1);
    await waitForRecoveryTimeout();
    expect(fake.currentSession).toBeNull();

    // Guest clicks copy exactly once and signs in as C. Hold C's consume response.
    await openFablePromptCopyForGuest(dom);
    const rpcGate = createDeferred<void>();
    fake.rpcGate = rpcGate;
    await submitPasswordLogin(dom, "c@example.com", "secret-c");
    await flushApp(8);
    await waitForMini(() => fake.rpcCalls.some((call) => call.name === "consume_copy_quota"));
    expect(fake.rpcCalls.filter((call) => call.name === "consume_copy_quota")).toHaveLength(1);
    expect(clipboard.writes).toHaveLength(0);
    const cSession = fake.currentSession;
    if (!cSession) throw new Error("expected C session");
    fake.failSetSessionForToken(cSession.access_token, {
      name: "AuthApiError",
      code: "AUTH_SESSION_ERROR",
      message: "reassert C failed",
    });

    // A's late restore writes storage back to A; reasserting C fails and clears the UI.
    await React.act(async () => {
      setGate.resolve();
      await Promise.resolve();
    });
    await waitForMini(
      () =>
        fake.currentSession === null &&
        (accountButton(dom)?.getAttribute("data-bn-account-state") ?? "") !== "authenticated",
      "failed C reassert did not clear to guest",
    );
    expect(accountButton(dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(dom.container.textContent).not.toContain("Carol");

    // Return C's allowed response while Guest: response is stale, clipboard stays empty,
    // and the pending action must be cleared by actionId while its sent mark remains.
    await React.act(async () => {
      rpcGate.resolve();
      await Promise.resolve();
    });
    fake.rpcGate = null;
    await flushApp(12);
    expect(clipboard.writes).toHaveLength(0);
    expect(fake.rpcCalls.filter((call) => call.name === "consume_copy_quota")).toHaveLength(1);
    expect(dom.container.textContent).not.toContain("已复制带参");

    // Logging in again without clicking copy must never re-send consume_copy_quota.
    const displayName = reloginEmail === "a@example.com" ? "Alice" : "Carol";
    await loginWithPassword(dom, reloginEmail, "secret", displayName);
    await flushApp(12);
    expect(fake.rpcCalls.filter((call) => call.name === "consume_copy_quota")).toHaveLength(1);
    expect(clipboard.writes).toHaveLength(0);
    expect(fake.rpcCalls.filter((call) => call.name === "submit_community_effect")).toHaveLength(0);
    expect(fake.listCalls).toHaveLength(0);
  } finally {
    clipboard.restore();
    dom.restore();
  }
}

it("single Guest copy click never double-consumes after C allowed response returns stale then same-account C relogin", async () => {
  await runStaleAllowedCopyReloginRegression("c@example.com");
});

it("single Guest copy click never double-consumes after C allowed response returns stale then switch-account A relogin", async () => {
  await runStaleAllowedCopyReloginRegression("a@example.com");
});

it("single Guest copy click with a valid allowed response consumes once and writes clipboard once", async () => {
  const fake = new FakeSupabaseClient();
  fake.rpcResponses.set("consume_copy_quota", ALLOWED_COPY_RESPONSE);
  const clipboard = installFakeClipboard();
  const detail = makeEntryDetail({ slug: "fable-copy-single-valid", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await openFablePromptCopyForGuest(dom);
    await submitPasswordLogin(dom, "c@example.com", "secret-c");
    await flushApp(16);
    await waitForAccountAuthenticated(dom, "Carol");
    await waitForMini(
      () => clipboard.writes.length === 1,
      "valid copy did not write clipboard once",
    );
    expect(fake.rpcCalls.filter((call) => call.name === "consume_copy_quota")).toHaveLength(1);
    expect(clipboard.writes).toHaveLength(1);
  } finally {
    clipboard.restore();
    dom.restore();
  }
});

async function runRecoveryUnlockResumesOnceAfterCProfileFirst(
  kind: "github-retry" | "password-to-github",
) {
  const fake = new FakeSupabaseClient();
  fake.rpcResponses.set("consume_copy_quota", ALLOWED_COPY_RESPONSE);
  const clipboard = installFakeClipboard();
  const detail = makeEntryDetail({
    slug: `fable-recovery-unlock-resume-${kind}`,
    name: "Fable Draft",
  });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await openFablePromptCopyForGuest(dom);
    let firstExchange: ReturnType<typeof createDeferred<Session>> | null = null;
    let secondExchange: ReturnType<typeof createDeferred<Session>> | null = null;
    let bPasswordGate: ReturnType<typeof createDeferred<Session>> | null = null;
    if (kind === "github-retry") {
      firstExchange = fake.deferExchange();
      secondExchange = fake.deferExchange();
      await clickElement(byTestId(dom.container, "auth-github-button")[0]);
      await flushApp(2);
      await waitForMini(
        () => fake.exchangeCodes.length === 1,
        "first GitHub exchange did not start",
      );
      await clickElement(byTestId(dom.container, "auth-cancel-oauth")[0]);
      await flushApp(2);
      await clickElement(byTestId(dom.container, "auth-github-button")[0]);
      await flushApp(2);
      await waitForMini(
        () => fake.exchangeCodes.length === 2,
        "second GitHub exchange did not start",
      );
    } else {
      bPasswordGate = fake.deferPassword("b@example.com");
      await submitPasswordLogin(dom, "b@example.com", "secret-b");
      await flushApp(2);
      await closeAuthDialog(dom);
      await openAuthDialog(dom);
      secondExchange = fake.deferExchange();
      await clickElement(byTestId(dom.container, "auth-github-button")[0]);
      await flushApp(2);
      await waitForMini(() => fake.exchangeCodes.length === 1, "GitHub exchange did not start");
    }

    const cSession = fake.createSessionForEmail("c@example.com");
    const bSession = fake.createSessionForEmail("b@example.com");
    // C's profile returns first and C authenticates before the canceled B attempt lands late.
    secondExchange?.resolve(cSession);
    await waitForMini(
      () => fake.profileRequests.includes("user-c"),
      "C profile fetch did not start",
    );
    await waitForAccountAuthenticated(dom, "Carol");
    await flushApp(6);
    expect(fake.currentSession?.user.id).toBe("user-c");

    // B arrives late from the canceled first attempt, starting recovery of C while the
    // pending copy still has not been dispatched.
    if (kind === "github-retry") {
      firstExchange?.resolve(bSession);
    } else {
      bPasswordGate?.resolve(bSession);
    }
    await flushApp(12);
    await waitForAccountAuthenticated(dom, "Carol");
    await waitForMini(
      () => clipboard.writes.length === 1,
      "recovery unlock did not resume the pending copy once for C",
    );
    const consumeCalls = fake.rpcCalls.filter((call) => call.name === "consume_copy_quota");
    expect(consumeCalls).toHaveLength(1);
    expect(consumeCalls[0]?.sessionUserId).toBe("user-c");
    expect(consumeCalls[0]?.fetchedTokenUserId).toBe("user-c");
    expect(consumeCalls[0]?.authHeader).toBe(`Bearer ${cSession.access_token}`);
    expect(clipboard.writes).toHaveLength(1);
    expect(fake.profileRequests).not.toContain("user-b");
    expect(fake.profileRequests).toContain("user-c");
    expect(fake.rpcCalls.filter((call) => call.sessionUserId === "user-b")).toHaveLength(0);
    expect(dom.container.textContent).not.toContain("Bob");
    expect(fake.currentSession?.user.id).toBe("user-c");
  } finally {
    clipboard.restore();
    dom.restore();
  }
}

it("recovery unlock resumes pending copy once for GitHub cancel+retry when C profile returns before late B", async () => {
  await runRecoveryUnlockResumesOnceAfterCProfileFirst("github-retry");
});

it("recovery unlock resumes pending copy once for password-cancel then GitHub when C profile returns before late B", async () => {
  await runRecoveryUnlockResumesOnceAfterCProfileFirst("password-to-github");
});

it("failed C reassert cleanup inside recovery lock clears late A storage so remount stays Guest", async () => {
  const fake = new FakeSupabaseClient();
  const detail = makeEntryDetail({ slug: "fable-in-window-cleanup", name: "Fable Draft" });
  let mounted = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(mounted.dom, "a@example.com", "secret-a", "Alice");
    const setGate = fake.deferSetSession();
    await fake.activateSession(fake.createSessionForEmail("c@example.com"), "SIGNED_IN");
    await flushApp(4);
    expect(fake.setSessionCalls.length).toBeGreaterThanOrEqual(1);

    // Start C login while recovery(setSession A) is still pending, within the 1.5s window.
    await loginWithPassword(mounted.dom, "c@example.com", "secret-c", "Carol");
    const cSession = fake.currentSession;
    if (!cSession) throw new Error("expected C session");
    fake.failSetSessionForToken(cSession.access_token, {
      name: "AuthApiError",
      code: "AUTH_SESSION_ERROR",
      message: "reassert C failed",
    });
    await React.act(async () => {
      setGate.resolve();
      await Promise.resolve();
    });
    await flushApp(16);

    expect(fake.currentSession).toBeNull();
    expect(accountButton(mounted.dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(mounted.dom.container.textContent).not.toContain("Carol");

    mounted.dom.restore();
    mounted = await mountRealApp({ entry: "fable", detail, client: fake });
    await flushApp(10);
    expect(fake.currentSession).toBeNull();
    expect(accountButton(mounted.dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(mounted.dom.container.textContent).not.toContain("Alice");
    expect(mounted.dom.container.textContent).not.toContain("Carol");
    expect(fake.profileRequests.filter((id) => id === "user-a")).toHaveLength(1);
  } finally {
    mounted.dom.restore();
  }
}, 15000);

it("token-guarded cleanup preserves a newer C session written after the last read and remounts as C", async () => {
  const fake = new FakeSupabaseClient();
  const detail = makeEntryDetail({ slug: "fable-narrow-token-cleanup", name: "Fable Draft" });
  let mounted = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(mounted.dom, "a@example.com", "secret-a", "Alice");
    const setGate = fake.deferSetSession();
    await fake.activateSession(fake.createSessionForEmail("c@example.com"), "SIGNED_IN");
    await flushApp(4);
    await loginWithPassword(mounted.dom, "c@example.com", "secret-c", "Carol");
    const cSession = fake.currentSession;
    if (!cSession) throw new Error("expected C session");
    fake.failSetSessionForToken(cSession.access_token, {
      name: "AuthApiError",
      code: "AUTH_SESSION_ERROR",
      message: "reassert C failed",
    });
    const newerCSession = fake.createSessionForEmail("c@example.com");
    fake.beforeGuardedSignOutLocal = () => {
      // C lands in storage after cleanup's last read but before atomic removal.
      fake.setCurrentSessionSilently(newerCSession);
    };
    await React.act(async () => {
      setGate.resolve();
      await Promise.resolve();
    });
    await flushApp(16);

    expect(fake.currentSession?.access_token).toBe(newerCSession.access_token);
    expect(fake.currentSession?.user.id).toBe("user-c");

    mounted.dom.restore();
    mounted = await mountRealApp({ entry: "fable", detail, client: fake });
    await waitForAccountAuthenticated(mounted.dom, "Carol");
    expect(fake.currentSession?.access_token).toBe(newerCSession.access_token);
    expect(mounted.dom.container.textContent).not.toContain("Alice");
    expect(fake.profileRequests.filter((id) => id === "user-a")).toHaveLength(1);
    expect(fake.profileRequests).toContain("user-c");
  } finally {
    mounted.dom.restore();
  }
}, 15000);

it("cleanup removes a same-lineage rotated session A' so remount stays Guest (M2)", async () => {
  const fake = new FakeSupabaseClient();
  fake.useJwtLineage("a@example.com", "sess-a");
  const detail = makeEntryDetail({ slug: "fable-m2-rotated-cleanup", name: "Fable Draft" });
  let mounted = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(mounted.dom, "a@example.com", "secret-a", "Alice");
    const setGate = fake.deferSetSession();
    await fake.activateSession(fake.createSessionForEmail("c@example.com"), "SIGNED_IN");
    await flushApp(4);
    await loginWithPassword(mounted.dom, "c@example.com", "secret-c", "Carol");
    const cSession = fake.currentSession;
    if (!cSession) throw new Error("expected C session");
    fake.failSetSessionForToken(cSession.access_token, {
      name: "AuthApiError",
      code: "AUTH_SESSION_ERROR",
      message: "reassert C failed",
    });
    // The stale session is rotated by SDK refresh during cleanup: new access/refresh
    // tokens, same userId + session_id lineage as old A.
    const rotatedA = fake.createJwtSessionForEmail("a@example.com", "sess-a");
    fake.beforeGuardedSignOutLocal = () => {
      fake.setCurrentSessionSilently(rotatedA);
    };
    await React.act(async () => {
      setGate.resolve();
      await Promise.resolve();
    });
    await flushApp(16);

    expect(fake.currentSession).toBeNull();
    expect(accountButton(mounted.dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(mounted.dom.container.textContent).not.toContain("Alice");

    mounted.dom.restore();
    mounted = await mountRealApp({ entry: "fable", detail, client: fake });
    await flushApp(10);
    expect(fake.currentSession).toBeNull();
    expect(accountButton(mounted.dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(mounted.dom.container.textContent).not.toContain("Alice");
  } finally {
    mounted.dom.restore();
  }
}, 15000);

it("cleanup preserves a same-account fresh login C with a new session_id and remounts as C (M2)", async () => {
  const fake = new FakeSupabaseClient();
  fake.useJwtLineage("a@example.com", "sess-a");
  const detail = makeEntryDetail({ slug: "fable-m2-same-account-relogin", name: "Fable Draft" });
  let mounted = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(mounted.dom, "a@example.com", "secret-a", "Alice");
    const setGate = fake.deferSetSession();
    await fake.activateSession(fake.createSessionForEmail("c@example.com"), "SIGNED_IN");
    await flushApp(4);
    await loginWithPassword(mounted.dom, "c@example.com", "secret-c", "Carol");
    const cSession = fake.currentSession;
    if (!cSession) throw new Error("expected C session");
    fake.failSetSessionForToken(cSession.access_token, {
      name: "AuthApiError",
      code: "AUTH_SESSION_ERROR",
      message: "reassert C failed",
    });
    // Fresh login for the old account: same userId as A but a brand-new session_id.
    const freshSameAccountLogin = fake.createJwtSessionForEmail("a@example.com", "sess-c-new");
    fake.beforeGuardedSignOutLocal = () => {
      fake.setCurrentSessionSilently(freshSameAccountLogin);
    };
    await React.act(async () => {
      setGate.resolve();
      await Promise.resolve();
    });
    await flushApp(16);

    // The old cleanup (C failed + stale A) must not delete the fresh same-account login.
    expect(fake.currentSession?.access_token).toBe(freshSameAccountLogin.access_token);

    mounted.dom.restore();
    mounted = await mountRealApp({ entry: "fable", detail, client: fake });
    await flushApp(12);
    await waitForAccountAuthenticated(mounted.dom, "Alice");
    expect(fake.currentSession?.access_token).toBe(freshSameAccountLogin.access_token);
    expect(fake.currentSession?.user.id).toBe("user-a");
  } finally {
    mounted.dom.restore();
  }
}, 15000);

it("single-flight busy resume is queued and a manual copy after old A fails does not double-consume (M3)", async () => {
  const fake = new FakeSupabaseClient();
  fake.rpcResponses.set("consume_copy_quota", ALLOWED_COPY_RESPONSE);
  const clipboard = installFakeClipboard();
  const detail = makeEntryDetail({ slug: "fable-m3-guard-busy", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    const copyButtonA = await openFablePromptCopyButton(dom);
    const rpcGateA = createDeferred<void>();
    fake.rpcGate = rpcGateA;
    await clickElement(copyButtonA);
    await flushApp(4);
    await waitForMini(
      () => fake.rpcCalls.filter((call) => call.name === "consume_copy_quota").length === 1,
      "stale A consume did not start",
    );
    expect(
      fake.rpcCalls.filter((call) => call.name === "consume_copy_quota")[0]?.sessionUserId,
    ).toBe("user-a");

    // Switch to Guest while A's consume still owns the single-flight copy guard.
    await openAccountPopover(dom);
    const signout = byTestId(dom.container, "account-signout-button")[0];
    expect(signout).toBeDefined();
    await clickElement(signout);
    await flushApp(10);
    expect(accountButton(dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );

    // Guest clicks copy (P1 pending), then C logs in while the guard is still busy.
    const guestCopyButton = findButtonByText(dom.container, "复制 AI Prompt");
    expect(guestCopyButton).toBeDefined();
    await clickElement(guestCopyButton);
    await flushApp(3);
    await waitForMini(
      () => byTestId(dom.container, "quota-login-dialog").length > 0,
      "copy login dialog did not open",
    );
    await submitPasswordLogin(dom, "c@example.com", "secret-c");
    await flushApp(8);
    await waitForAccountAuthenticated(dom, "Carol");
    expect(clipboard.writes).toHaveLength(0);
    expect(
      fake.rpcCalls.filter(
        (call) => call.name === "consume_copy_quota" && call.sessionUserId === "user-c",
      ),
    ).toHaveLength(0);

    // Release A and click copy manually once before the queued resume can dispatch P1.
    const manualCopyButton = findButtonByText(dom.container, "复制 AI Prompt");
    expect(manualCopyButton).toBeDefined();
    fake.rpcGate = null;
    await React.act(async () => {
      rpcGateA.resolve();
      manualCopyButton?.dispatchEvent(
        createMiniDispatchEvent("click", { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    await flushApp(16);
    await waitForMini(
      () => clipboard.writes.length === 1,
      "manual copy after guard release did not write the clipboard once",
    );

    const cConsumeCalls = () =>
      fake.rpcCalls.filter(
        (call) =>
          call.name === "consume_copy_quota" &&
          (call.sessionUserId === "user-c" || call.fetchedTokenUserId === "user-c"),
      );
    expect(cConsumeCalls()).toHaveLength(1);
    expect(clipboard.writes).toHaveLength(1);
    const consumesAfterManual = fake.rpcCalls.filter(
      (call) => call.name === "consume_copy_quota",
    ).length;
    expect(consumesAfterManual).toBe(2); // stale A (discarded) + one C consume

    // Further login/recovery triggers must never re-dispatch the old pending P1.
    await fake.auth.signOut();
    await flushApp(8);
    await loginWithPassword(dom, "c@example.com", "secret-c", "Carol");
    await flushApp(12);
    expect(fake.rpcCalls.filter((call) => call.name === "consume_copy_quota")).toHaveLength(
      consumesAfterManual,
    );
    expect(cConsumeCalls()).toHaveLength(1);
    expect(clipboard.writes).toHaveLength(1);
  } finally {
    clipboard.restore();
    dom.restore();
  }
}, 20000);

it("older copy verification failure cannot overwrite a newer manual pending prompt (P2-2)", async () => {
  const fake = new FakeSupabaseClient();
  fake.rpcResponses.set("consume_copy_quota", ALLOWED_COPY_RESPONSE);
  const clipboard = installFakeClipboard();
  const detail = makeEntryDetail({ slug: "fable-p2-2-newer-pending", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    await openFablePromptCopyButton(dom);
    const reactButton = findMiniElements(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("React"),
    )[0];
    const promptButton = findMiniElements(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("AI Prompt"),
    )[0];
    expect(reactButton).toBeDefined();
    expect(promptButton).toBeDefined();

    const verifyGate = createDeferred<void>();
    let verifyEntered = false;
    fake.storageHooks.beforeRead = async () => {
      if (!verifyEntered) {
        verifyEntered = true;
        await verifyGate.promise;
      }
    };
    // First click (old React action) starts identity verification and waits on the gate.
    await clickElement(reactButton);
    await waitForMini(() => verifyEntered, "first copy verification did not start");
    // Second click (new AI Prompt action) becomes the current pending action immediately.
    await clickElement(promptButton);
    await flushApp(2);

    // Fail the old verification after the newer pending action exists.
    fake.storageHooks.beforeRead = undefined;
    await React.act(async () => {
      verifyGate.reject(new Error("transient auth storage read failure"));
      await Promise.resolve();
    });
    await flushApp(20);
    await waitForMini(
      () => clipboard.writes.length === 1,
      "newer pending prompt was not copied once after old verification failure",
    );
    const consumeCalls = fake.rpcCalls.filter((call) => call.name === "consume_copy_quota");
    expect(consumeCalls).toHaveLength(1);
    expect(consumeCalls[0]?.args).toMatchObject({
      p_copy_kind: "prompt",
      p_effect_slug: "magnetic",
    });
    expect(clipboard.writes).toHaveLength(1);
    expect(fake.rpcCalls.filter((call) => call.name === "submit_community_effect")).toHaveLength(0);
    expect(fake.rpcCalls.filter((call) => call.name === "update_my_community_effect")).toHaveLength(
      0,
    );
    expect(fake.listCalls).toHaveLength(0);
  } finally {
    clipboard.restore();
    dom.restore();
  }
}, 15000);

it("IPC read failure during copy/publish verification preserves valid A without sign-out or cleanup (P2-1)", async () => {
  const fake = new FakeSupabaseClient();
  const clipboard = installFakeClipboard();
  const detail = makeEntryDetail({ slug: "fable-p2-1-read-failed", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    expect(accountButton(dom)?.getAttribute("aria-label") ?? "").toContain("Alice");
    const signOutsBefore = fake.signOutCalls;

    // A read failure during publish identity verification must not be mistaken for a
    // different/absent session and trigger unexpected-session cleanup of A.
    await openPublishConfirmPage(dom, "fable");
    fake.storageHooks.beforeRead = async () => {
      throw new Error("auth storage read IPC failed");
    };
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushApp(8);
    expect(fake.rpcCalls.filter((call) => call.name === "submit_community_effect")).toHaveLength(0);
    expect(fake.signOutCalls).toBe(signOutsBefore);
    expect(accountButton(dom)?.getAttribute("aria-label") ?? "").toContain("Alice");
    await waitForAccountAuthenticated(dom, "Alice");

    // A read failure during copy verification fails closed (no consume/clipboard) while A
    // stays authenticated and its pending action remains intact.
    const copyButton = await openFablePromptCopyButton(dom);
    fake.rpcResponses.set("consume_copy_quota", ALLOWED_COPY_RESPONSE);
    await clickElement(copyButton);
    await flushApp(8);
    expect(fake.rpcCalls.filter((call) => call.name === "consume_copy_quota")).toHaveLength(0);
    expect(clipboard.writes).toHaveLength(0);
    expect(fake.signOutCalls).toBe(signOutsBefore);
    expect(accountButton(dom)?.getAttribute("aria-label") ?? "").toContain("Alice");
    await waitForAccountAuthenticated(dom, "Alice");

    // Once storage reads recover, A can still copy normally with the retained pending action.
    fake.storageHooks.beforeRead = undefined;
    await clickElement(findButtonByText(dom.container, "复制 AI Prompt"));
    await flushApp(16);
    await waitForMini(
      () => clipboard.writes.length === 1,
      "valid A did not recover copy after read failure",
    );
    expect(fake.rpcCalls.filter((call) => call.name === "consume_copy_quota")).toHaveLength(1);
    expect(fake.signOutCalls).toBe(signOutsBefore);
  } finally {
    fake.storageHooks.beforeRead = undefined;
    clipboard.restore();
    dom.restore();
  }
}, 20000);

it("stale auth result cleanup removes same-lineage rotated A' even while a newer login is pending (N3)", async () => {
  const fake = new FakeSupabaseClient();
  fake.useJwtLineage("a@example.com", "sess-a");
  const detail = makeEntryDetail({ slug: "fable-n3-stale-lineage", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await openAuthDialog(dom);
    const aGate = fake.deferPassword("a@example.com");
    await submitPasswordLogin(dom, "a@example.com", "secret-a");
    await flushApp(2);
    expect(fake.passwordStarts).toContain("a@example.com");
    await closeAuthDialog(dom);

    const bGate = fake.deferExchange();
    await openAuthDialog(dom);
    await clickElement(byTestId(dom.container, "auth-github-button")[0]);
    await flushApp(2);
    await waitForMini(() => fake.exchangeCodes.length === 1, "newer GitHub attempt did not start");

    const originalA = fake.createJwtSessionForEmail("a@example.com", "sess-a");
    const rotatedA = fake.createJwtSessionForEmail("a@example.com", "sess-a");
    expect(originalA.access_token).not.toBe(rotatedA.access_token);
    let swapped = false;
    fake.storageHooks.beforeRead = () => {
      if (!swapped) {
        swapped = true;
        fake.setCurrentSessionSilently(rotatedA);
      }
    };
    aGate.resolve(originalA);
    await flushApp(12);
    expect(swapped).toBe(true);
    // Old exact-token precheck saw A' != A and skipped cleanup while B was pending.
    expect(fake.currentSession).toBeNull();
    expect(fake.profileRequests).not.toContain("user-a");

    bGate.resolve(fake.createSessionForEmail("c@example.com"));
    await flushApp(16);
    await waitForAccountAuthenticated(dom, "Carol");
    expect(fake.currentSession?.user.id).toBe("user-c");
  } finally {
    fake.storageHooks.beforeRead = undefined;
    dom.restore();
  }
}, 15000);

it("failed login cleanup with a newer pending attempt removes same-lineage rotated A' (N3)", async () => {
  const fake = new FakeSupabaseClient();
  fake.useJwtLineage("a@example.com", "sess-a");
  fake.deferProfile("user-a");
  const detail = makeEntryDetail({ slug: "fable-n3-failed-lineage", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await openAuthDialog(dom);
    await submitPasswordLogin(dom, "a@example.com", "secret-a");
    await flushApp(4);
    expect(fake.profileRequests).toContain("user-a");

    // Cancel the slow A sync (profile still pending), then seed rotated A' storage.
    await closeAuthDialog(dom);
    await flushApp(6);
    expect(fake.currentSession).toBeNull();
    const rotatedA = fake.createJwtSessionForEmail("a@example.com", "sess-a");
    fake.setCurrentSessionSilently(rotatedA);

    // Start a newer login attempt B that stays pending.
    const bGate = fake.deferPassword("b@example.com");
    await openAuthDialog(dom);
    await submitPasswordLogin(dom, "b@example.com", "secret-b");
    await flushApp(2);
    expect(fake.passwordStarts).toContain("b@example.com");

    // Resolving A's profile makes sync fail against newer attempt B and enter
    // cleanupFailedLoginAttempt(attemptA, sessionA) with pendingNow = B.
    fake.resolveProfile("user-a");
    await flushApp(12);
    // Old exact-token precheck skipped cleanup because storage held rotated A'.
    expect(fake.currentSession).toBeNull();

    bGate.reject(new Error("network down"));
    await flushApp(12);
    expect(fake.currentSession).toBeNull();
    expect(fake.profileRequests).not.toContain("user-b");
    expect(accountButton(dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
  } finally {
    dom.restore();
  }
}, 15000);

it("auth-required result keeps a newer manual pending copy instead of overwriting it with settled P1 (N3)", async () => {
  const fake = new FakeSupabaseClient();
  const clipboard = installFakeClipboard();
  const detail = makeEntryDetail({ slug: "fable-n3-auth-required-pending", name: "Fable Draft" });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await loginWithPassword(dom, "a@example.com", "secret-a", "Alice");
    const copyButton = await openFablePromptCopyButton(dom);
    fake.rpcResponses.set("consume_copy_quota", {
      data: {
        allowed: false,
        remaining: 2,
        free_remaining: 2,
        bonus_remaining: 0,
        tier: "free",
        reason: "unauthenticated",
      },
      error: null,
    });
    const rpcGate = createDeferred<void>();
    fake.rpcGate = rpcGate;
    await clickElement(copyButton);
    await flushApp(4);
    await waitForMini(
      () => fake.rpcCalls.filter((call) => call.name === "consume_copy_quota").length === 1,
      "P1 consume did not start",
    );

    // Manual click while P1 is in flight stores newer pending P2 (queued behind busy guard).
    const copyButton2 = findMiniElements(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("AI Prompt"),
    )[0];
    expect(copyButton2).toBeDefined();
    await clickElement(copyButton2);
    await flushApp(2);

    fake.rpcGate = null;
    await React.act(async () => {
      rpcGate.resolve();
      await Promise.resolve();
    });
    await flushApp(16);
    await waitForMini(
      () => byTestId(dom.container, "quota-login-dialog").length > 0,
      "auth-required login dialog did not open",
    );
    expect(clipboard.writes).toHaveLength(0);

    // After re-login the newer P2 must resume exactly once; old P1 (settled) must not win.
    fake.rpcResponses.set("consume_copy_quota", ALLOWED_COPY_RESPONSE);
    await submitPasswordLogin(dom, "c@example.com", "secret-c");
    await flushApp(20);
    await waitForMini(
      () => clipboard.writes.length === 1,
      "newer pending copy P2 was lost after auth-required",
    );
    await waitForAccountAuthenticated(dom, "Carol");
    const consumeCalls = fake.rpcCalls.filter((call) => call.name === "consume_copy_quota");
    expect(consumeCalls).toHaveLength(2);
    expect(
      consumeCalls.filter(
        (call) => call.sessionUserId === "user-c" || call.fetchedTokenUserId === "user-c",
      ),
    ).toHaveLength(1);
    expect(clipboard.writes).toHaveLength(1);
  } finally {
    clipboard.restore();
    dom.restore();
  }
}, 20000);

it("keeps App guest for an expired persisted session and never syncs it as authenticated Free 0 (M2)", async () => {
  const fake = new FakeSupabaseClient();
  const expired = fake.createSessionForEmail("a@example.com");
  expired.expires_at = Math.floor(Date.now() / 1000) - 3600;
  fake.setCurrentSessionSilently(expired);
  const detail = makeEntryDetail({
    slug: "fable-expired-session-mount",
    name: "Fable Draft",
  });
  const { dom } = await mountRealApp({ entry: "fable", detail, client: fake });
  try {
    await flushApp(10);
    expect(fake.profileRequests).not.toContain("user-a");
    expect(accountButton(dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(dom.container.textContent).not.toContain("Free 0");

    // An INITIAL_SESSION event carrying the same expired session must also be rejected
    // at the syncAuthSession entry instead of syncing authenticated Free 0.
    fake.emitAuthEvent("INITIAL_SESSION", expired);
    await flushApp(10);
    expect(fake.profileRequests).not.toContain("user-a");
    expect(accountButton(dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(dom.container.textContent).not.toContain("Free 0");

    // When the SDK successfully refreshes that session, TOKEN_REFRESHED with a valid
    // session establishes the authenticated identity normally.
    const refreshed = fake.createSessionForEmail("a@example.com");
    fake.setCurrentSessionSilently(refreshed);
    fake.emitAuthEvent("TOKEN_REFRESHED", refreshed);
    await flushApp(12);
    expect(fake.profileRequests).toContain("user-a");
    await waitForAccountAuthenticated(dom, "Alice");
  } finally {
    dom.restore();
  }

  // A valid unexpired persisted session still syncs normally.
  const validFake = new FakeSupabaseClient();
  const validSession = validFake.createSessionForEmail("a@example.com");
  validFake.setCurrentSessionSilently(validSession);
  const validMount = await mountRealApp({ entry: "fable", detail, client: validFake });
  try {
    await waitForAccountAuthenticated(validMount.dom, "Alice");
    expect(validFake.profileRequests).toContain("user-a");
  } finally {
    validMount.dom.restore();
  }
});

it("real SDK delayed out-of-order startup keeps a valid persisted session when bootstrap SIGNED_IN arrives before the initial readback (R2)", async () => {
  const actualSupabase =
    await vi.importActual<typeof import("@/lib/supabase-client")>("@/lib/supabase-client");
  const sessionKey = "sb-test-auth-token";
  const now = Math.floor(Date.now() / 1000);
  const validSession: Session = {
    access_token: makeFakeSessionJwt(
      { sub: "user-a", session_id: "sess-a", exp: now + 3600, email: "a@example.com" },
      "r2-a",
    ),
    refresh_token: "a-refresh",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: now + 3600,
    user: {
      id: "user-a",
      email: "a@example.com",
      aud: "authenticated",
      role: "authenticated",
      app_metadata: {},
      user_metadata: { full_name: "Alice" },
      created_at: "2026-12-19T00:00:00.000Z",
    },
  };
  const initialRaw = JSON.stringify(validSession);
  const backing = new Map<string, string>([[sessionKey, initialRaw]]);
  let sessionReads = 0;
  const delayedStorage: SupportedStorage = {
    getItem: async (key) => {
      if (key === sessionKey) {
        sessionReads += 1;
        // The SDK initialize() recovery read resolves fast; the App's initial readback
        // (and any later read) resolves slowly so the SDK's bootstrap SIGNED_IN is
        // delivered while the initial readback is still in flight.
        await new Promise((resolve) => setTimeout(resolve, sessionReads === 1 ? 5 : 80));
      }
      return backing.get(key) ?? null;
    },
    setItem: async (key, value) => {
      backing.set(key, value);
    },
    removeItem: async (key) => {
      backing.delete(key);
    },
  };
  const profileRequests: string[] = [];
  const realFetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/rest/v1/profiles")) {
      profileRequests.push(url);
      return new Response(
        JSON.stringify({
          id: "user-a",
          email: "a@example.com",
          display_name: "Alice",
          tier: "free",
          free_copy_quota: 2,
          bonus_quota: 0,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const client = actualSupabase.createRendererSupabaseClient({
    config: {
      url: "https://test.supabase.co",
      origin: "https://test.supabase.co",
      publishableKey: "sb_publishable_test",
    },
    storage: delayedStorage,
    fetch: realFetch,
  });
  expect(client).not.toBeNull();
  if (!client) throw new Error("expected real renderer client");
  const events: string[] = [];
  const { data: subscription } = client.auth.onAuthStateChange((event) => {
    events.push(event);
  });
  let guardedSignOutCalls = 0;
  const guardedAuth = client.auth as unknown as {
    signOutLocalIfSessionMatches?: (match: AuthSessionRemovalMatch) => Promise<unknown>;
  };
  const originalGuardedSignOut = guardedAuth.signOutLocalIfSessionMatches;
  if (originalGuardedSignOut) {
    guardedAuth.signOutLocalIfSessionMatches = async (match) => {
      guardedSignOutCalls += 1;
      return originalGuardedSignOut(match);
    };
  }

  const detail = makeEntryDetail({ slug: "fable-r2-bootstrap-race", name: "Fable Draft" });
  const { dom } = await mountRealApp({
    entry: "fable",
    detail,
    client: client as unknown as FakeSupabaseClient,
  });
  try {
    await waitForAccountAuthenticated(dom, "Alice");
    await waitForMini(() => profileRequests.length > 0, "profile request did not start");
    expect(events[0]).toBe("SIGNED_IN");
    expect(events).toContain("INITIAL_SESSION");
    expect(guardedSignOutCalls).toBe(0);
    expect(backing.get(sessionKey)).toBe(initialRaw);
    expect(profileRequests.some((url) => url.includes("id=eq.user-a"))).toBe(true);
    // Stay settled after the delayed initial readback: no late cleanup/sign-out or Guest flip.
    await flushApp(20);
    expect(guardedSignOutCalls).toBe(0);
    expect(backing.get(sessionKey)).toBe(initialRaw);
    expect(events).not.toContain("SIGNED_OUT");
    expect(dom.container.textContent).not.toContain("登录或注册 Bower 账号");
  } finally {
    subscription.subscription.unsubscribe();
    dom.restore();
  }
}, 15000);

function makeRealSdkStoredSession(input: {
  userId: string;
  email: string;
  fullName: string;
  sessionId: string;
  label: string;
}): Session {
  const now = Math.floor(Date.now() / 1000);
  return {
    access_token: makeFakeSessionJwt(
      {
        sub: input.userId,
        session_id: input.sessionId,
        exp: now + 3600,
        email: input.email,
      },
      input.label,
    ),
    refresh_token: `${input.label}-refresh`,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: now + 3600,
    user: {
      id: input.userId,
      email: input.email,
      aud: "authenticated",
      role: "authenticated",
      app_metadata: {},
      user_metadata: { full_name: input.fullName },
      created_at: "2026-12-19T00:00:00.000Z",
    },
  };
}

it("real SDK delayed initialize session stays authenticated after a transient initial readback failure (R2/NB3)", async () => {
  const actualSupabase =
    await vi.importActual<typeof import("@/lib/supabase-client")>("@/lib/supabase-client");
  const sessionKey = "sb-test-auth-token";
  const validSession = makeRealSdkStoredSession({
    userId: "user-a",
    email: "a@example.com",
    fullName: "Alice",
    sessionId: "sess-a",
    label: "r2-nb3-transient",
  });
  const initialRaw = JSON.stringify(validSession);
  const backing = new Map<string, string>([[sessionKey, initialRaw]]);
  let sessionReads = 0;
  const storage: SupportedStorage = {
    getItem: async (key) => {
      if (key === sessionKey) {
        sessionReads += 1;
        if (sessionReads === 1) {
          // SDK initialize() read resolves late with the valid persisted session.
          await new Promise((resolve) => setTimeout(resolve, 60));
          return backing.get(key) ?? null;
        }
        if (sessionReads === 2) {
          // The App's initial readback hits a transient one-shot IPC failure.
          throw new Error("transient auth storage IPC failure");
        }
      }
      return backing.get(key) ?? null;
    },
    setItem: async (key, value) => {
      backing.set(key, value);
    },
    removeItem: async (key) => {
      backing.delete(key);
    },
  };
  const profileRequests: string[] = [];
  const realFetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/rest/v1/profiles")) {
      profileRequests.push(url);
      return new Response(
        JSON.stringify({
          id: "user-a",
          email: "a@example.com",
          display_name: "Alice",
          tier: "free",
          free_copy_quota: 2,
          bonus_quota: 0,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const client = actualSupabase.createRendererSupabaseClient({
    config: {
      url: "https://test.supabase.co",
      origin: "https://test.supabase.co",
      publishableKey: "sb_publishable_test",
    },
    storage,
    fetch: realFetch,
  });
  expect(client).not.toBeNull();
  if (!client) throw new Error("expected real renderer client");
  const events: string[] = [];
  const { data: subscription } = client.auth.onAuthStateChange((event) => {
    events.push(event);
  });
  let guardedSignOutCalls = 0;
  const guardedAuth = client.auth as unknown as {
    signOutLocalIfSessionMatches?: (match: AuthSessionRemovalMatch) => Promise<unknown>;
  };
  const originalGuardedSignOut = guardedAuth.signOutLocalIfSessionMatches;
  if (originalGuardedSignOut) {
    guardedAuth.signOutLocalIfSessionMatches = async (match) => {
      guardedSignOutCalls += 1;
      return originalGuardedSignOut(match);
    };
  }

  const detail = makeEntryDetail({ slug: "fable-r2-transient-readback", name: "Fable Draft" });
  const { dom } = await mountRealApp({
    entry: "fable",
    detail,
    client: client as unknown as FakeSupabaseClient,
  });
  try {
    await waitForAccountAuthenticated(dom, "Alice");
    await waitForMini(() => profileRequests.length > 0, "profile request did not start");
    await flushApp(20);
    expect(sessionReads).toBeGreaterThanOrEqual(2);
    expect(events).toContain("SIGNED_IN");
    expect(events).not.toContain("SIGNED_OUT");
    expect(guardedSignOutCalls).toBe(0);
    expect(backing.get(sessionKey)).toBe(initialRaw);
    expect(profileRequests.some((url) => url.includes("id=eq.user-a"))).toBe(true);
    expect(dom.container.textContent).not.toContain("登录或注册 Bower 账号");
  } finally {
    subscription.subscription.unsubscribe();
    dom.restore();
  }
}, 15000);

it("real SDK early bootstrap active session is not overwritten by a delayed stale initial readback (R2/NB3)", async () => {
  const actualSupabase =
    await vi.importActual<typeof import("@/lib/supabase-client")>("@/lib/supabase-client");
  const sessionKey = "sb-test-auth-token";
  const activeSession = makeRealSdkStoredSession({
    userId: "user-c",
    email: "c@example.com",
    fullName: "Carol",
    sessionId: "sess-c",
    label: "r2-nb3-active-c",
  });
  const staleSession = makeRealSdkStoredSession({
    userId: "user-a",
    email: "a@example.com",
    fullName: "Alice",
    sessionId: "sess-a",
    label: "r2-nb3-stale-a",
  });
  const activeRaw = JSON.stringify(activeSession);
  const staleRaw = JSON.stringify(staleSession);
  const backing = new Map<string, string>([[sessionKey, activeRaw]]);
  let sessionReads = 0;
  const storage: SupportedStorage = {
    getItem: async (key) => {
      if (key === sessionKey) {
        sessionReads += 1;
        if (sessionReads === 1) {
          // SDK initialize() reads the current persisted session C quickly.
          await new Promise((resolve) => setTimeout(resolve, 5));
          return backing.get(key) ?? null;
        }
        if (sessionReads === 2) {
          // App initial readback resolves later with a stale/different persisted session A.
          await new Promise((resolve) => setTimeout(resolve, 80));
          return staleRaw;
        }
      }
      return backing.get(key) ?? null;
    },
    setItem: async (key, value) => {
      backing.set(key, value);
    },
    removeItem: async (key) => {
      backing.delete(key);
    },
  };
  const profileRequests: string[] = [];
  const realFetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/rest/v1/profiles")) {
      profileRequests.push(url);
      const userId = /[?&]id=eq\.([^&]+)/.exec(url)?.[1] ?? "user-c";
      const isCarol = userId === "user-c";
      return new Response(
        JSON.stringify({
          id: userId,
          email: isCarol ? "c@example.com" : "a@example.com",
          display_name: isCarol ? "Carol" : "Alice",
          tier: "free",
          free_copy_quota: 2,
          bonus_quota: 0,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const client = actualSupabase.createRendererSupabaseClient({
    config: {
      url: "https://test.supabase.co",
      origin: "https://test.supabase.co",
      publishableKey: "sb_publishable_test",
    },
    storage,
    fetch: realFetch,
  });
  expect(client).not.toBeNull();
  if (!client) throw new Error("expected real renderer client");
  const events: string[] = [];
  const { data: subscription } = client.auth.onAuthStateChange((event) => {
    events.push(event);
  });
  let guardedSignOutCalls = 0;
  const guardedAuth = client.auth as unknown as {
    signOutLocalIfSessionMatches?: (match: AuthSessionRemovalMatch) => Promise<unknown>;
  };
  const originalGuardedSignOut = guardedAuth.signOutLocalIfSessionMatches;
  if (originalGuardedSignOut) {
    guardedAuth.signOutLocalIfSessionMatches = async (match) => {
      guardedSignOutCalls += 1;
      return originalGuardedSignOut(match);
    };
  }

  const detail = makeEntryDetail({ slug: "fable-r2-stale-readback", name: "Fable Draft" });
  const { dom } = await mountRealApp({
    entry: "fable",
    detail,
    client: client as unknown as FakeSupabaseClient,
  });
  try {
    await waitForAccountAuthenticated(dom, "Carol");
    await waitForMini(() => profileRequests.length > 0, "profile request did not start");
    // Wait past the delayed stale readback so it has fully resolved and been ignored.
    await new Promise((resolve) => setTimeout(resolve, 120));
    await flushApp(20);
    expect(sessionReads).toBeGreaterThanOrEqual(2);
    expect(events).not.toContain("SIGNED_OUT");
    expect(guardedSignOutCalls).toBe(0);
    expect(backing.get(sessionKey)).toBe(activeRaw);
    expect(profileRequests.some((url) => url.includes("id=eq.user-c"))).toBe(true);
    expect(profileRequests.some((url) => url.includes("id=eq.user-a"))).toBe(false);
    await waitForAccountAuthenticated(dom, "Carol");
    expect(dom.container.textContent).not.toContain("登录或注册 Bower 账号");
  } finally {
    subscription.subscription.unsubscribe();
    dom.restore();
  }
}, 15000);

type P1BootstrapCondition = "normal-start" | "bad-json" | "access-token-only" | "delayed-readback";

async function runCanceledBootstrapLoginRegression(
  condition: P1BootstrapCondition,
  path: "github" | "password",
) {
  const actualSupabase =
    await vi.importActual<typeof import("@/lib/supabase-client")>("@/lib/supabase-client");
  const sessionKey = "sb-test-auth-token";
  const backing = new Map<string, string>();
  if (condition === "bad-json") {
    backing.set(sessionKey, "{broken-json");
  } else if (condition === "access-token-only") {
    backing.set(sessionKey, JSON.stringify({ access_token: "token-only-record" }));
  }
  let sessionReads = 0;
  const readbackGate = createDeferred<void>();
  const storage: SupportedStorage = {
    getItem: async (key) => {
      if (key === sessionKey) {
        sessionReads += 1;
        if (condition === "delayed-readback" && sessionReads === 2) {
          // App startup readback stays pending while the guest starts an interactive login.
          await readbackGate.promise;
        }
      }
      return backing.get(key) ?? null;
    },
    setItem: async (key, value) => {
      backing.set(key, value);
    },
    removeItem: async (key) => {
      backing.delete(key);
    },
  };
  const tokenFetchStarted = createDeferred<void>();
  const tokenGate = createDeferred<Response>();
  const profileRequests: string[] = [];
  const rpcCalls: Array<{ name: string }> = [];
  let listCalls = 0;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const realFetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/auth/v1/token")) {
      tokenFetchStarted.resolve();
      return await tokenGate.promise;
    }
    if (url.includes("/rest/v1/profiles")) {
      profileRequests.push(url);
      const userId = /[?&]id=eq\.([^&]+)/.exec(url)?.[1] ?? "";
      const isBob = userId === "user-b";
      return json({
        id: userId,
        email: isBob ? "b@example.com" : "a@example.com",
        display_name: isBob ? "Bob" : "Alice",
        tier: "free",
        free_copy_quota: 2,
        bonus_quota: 0,
      });
    }
    if (url.includes("/rest/v1/rpc/")) {
      const name = /\/rest\/v1\/rpc\/([^?]+)/.exec(url)?.[1] ?? "";
      rpcCalls.push({ name });
      if (name === "consume_copy_quota") {
        return json({
          allowed: true,
          remaining: 1,
          free_remaining: 1,
          bonus_remaining: 0,
          tier: "free",
          reason: "consumed",
        });
      }
      return json({ ok: true, id: "effect", slug: "effect", status: "published", reviewFlags: [] });
    }
    if (url.includes("/rest/v1/community_effects")) {
      listCalls += 1;
      return json([]);
    }
    return json({});
  }) as typeof fetch;
  const client = actualSupabase.createRendererSupabaseClient({
    config: {
      url: "https://test.supabase.co",
      origin: "https://test.supabase.co",
      publishableKey: "sb_publishable_test",
    },
    storage,
    fetch: realFetch,
  });
  if (!client) throw new Error("expected real renderer client");
  const detail = makeEntryDetail({
    slug: `fable-p1-${condition}-${path}`,
    name: "Fable Draft",
  });
  const clipboard = installFakeClipboard();
  let mountedDom: ReturnType<typeof setupMiniDom> | null = null;
  let remountedDom: ReturnType<typeof setupMiniDom> | null = null;
  try {
    const mounted = await mountRealApp({
      entry: "fable",
      detail,
      client: client as unknown as FakeSupabaseClient,
    });
    mountedDom = mounted.dom;
    await openFablePromptCopyForGuest(mounted.dom);
    if (path === "github") {
      await clickElement(byTestId(mounted.dom.container, "auth-github-button")[0]);
      let tokenStarted = false;
      void tokenFetchStarted.promise.then(() => {
        tokenStarted = true;
      });
      await waitForMini(() => tokenStarted, "github token exchange did not start");
      await waitForMini(
        () => byTestId(mounted.dom.container, "auth-cancel-oauth").length > 0,
        "github cancel control did not appear",
      );
      await clickElement(byTestId(mounted.dom.container, "auth-cancel-oauth")[0]);
      await flushApp(4);
    } else {
      await submitPasswordLogin(mounted.dom, "b@example.com", "secret-b");
      let tokenStarted = false;
      void tokenFetchStarted.promise.then(() => {
        tokenStarted = true;
      });
      await waitForMini(() => tokenStarted, "password token request did not start");
      await closeAuthDialog(mounted.dom);
    }

    const bSession = makeRealSdkStoredSession({
      userId: "user-b",
      email: "b@example.com",
      fullName: "Bob",
      sessionId: "sess-b",
      label: `p1-canceled-b-${condition}-${path}`,
    });
    tokenGate.resolve(
      json({
        access_token: bSession.access_token,
        token_type: "bearer",
        expires_in: 3600,
        expires_at: bSession.expires_at,
        refresh_token: bSession.refresh_token,
        user: bSession.user,
      }),
    );
    await flushApp(30);
    await waitForMini(
      () =>
        !backing.has(sessionKey) &&
        (accountButton(mounted.dom)?.getAttribute("data-bn-account-state") ?? "") !==
          "authenticated",
      "canceled B session was not rejected/cleaned",
      200,
    );
    expect(profileRequests).toHaveLength(0);
    expect(rpcCalls).toHaveLength(0);
    expect(listCalls).toBe(0);
    expect(clipboard.writes).toHaveLength(0);
    expect(backing.has(sessionKey)).toBe(false);
    expect(accountButton(mounted.dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(mounted.dom.container.textContent).not.toContain("Bob");
    expect(mounted.dom.container.textContent).not.toContain("已复制带参");

    // Let any delayed startup readback resolve late: it must still never accept canceled B.
    readbackGate.resolve();
    await flushApp(20);
    expect(profileRequests).toHaveLength(0);
    expect(rpcCalls).toHaveLength(0);
    expect(listCalls).toBe(0);
    expect(clipboard.writes).toHaveLength(0);
    expect(backing.has(sessionKey)).toBe(false);
    expect(accountButton(mounted.dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(mounted.dom.container.textContent).not.toContain("Bob");

    // Remount stays Guest with zero requests and no Bob identity.
    mounted.dom.restore();
    mountedDom = null;
    const remounted = await mountRealApp({
      entry: "fable",
      detail,
      client: client as unknown as FakeSupabaseClient,
    });
    remountedDom = remounted.dom;
    await flushApp(12);
    expect(profileRequests).toHaveLength(0);
    expect(rpcCalls).toHaveLength(0);
    expect(listCalls).toBe(0);
    expect(clipboard.writes).toHaveLength(0);
    expect(accountButton(remounted.dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(remounted.dom.container.textContent).not.toContain("Bob");
  } finally {
    readbackGate.resolve();
    clipboard.restore();
    mountedDom?.restore();
    remountedDom?.restore();
  }
}

for (const condition of ["bad-json", "access-token-only", "delayed-readback"] as const) {
  it(`rejects canceled GitHub B login under ${condition} bootstrap condition (P1)`, async () => {
    await runCanceledBootstrapLoginRegression(condition, "github");
  }, 25000);
  it(`rejects canceled password B login under ${condition} bootstrap condition (P1)`, async () => {
    await runCanceledBootstrapLoginRegression(condition, "password");
  }, 25000);
}

function createRealSdkBridgeHarness() {
  const sessionKey = "sb-test-auth-token";
  const backing = new Map<string, string>();
  const revocations: Array<{ key: string; match: AuthSessionRemovalMatch }> = [];
  const atomicCalls: Array<{ key: string; match: AuthSessionRemovalMatch }> = [];
  const revocationCalls: Array<{ key: string; match: AuthSessionRemovalMatch }> = [];
  const sessionReadCounts: string[] = [];
  let failOnSessionReadNumber: number | null = null;
  let armOnBWrite = false;
  let readsAfterBWrite = 0;
  let readErrorsInjected = 0;
  const bWritten = createDeferred<void>();
  const parentRaw = (key: string): string | null =>
    isAuthSessionUserStorageKey(key) ? (backing.get(key.slice(0, -"-user".length)) ?? null) : null;
  const revokedOutcome = (key: string, raw: string | null) => {
    if (raw === null || raw === "") return "absent" as const;
    for (const record of revocations) {
      if (record.key !== key) continue;
      const outcome = evaluateAuthStorageRemovalWithParent(key, raw, parentRaw(key), record.match);
      if (outcome === "removed") return outcome;
    }
    return "preserved" as const;
  };
  const auth = {
    storageStatus: async () => ({ available: true, mode: "encrypted" }),
    storageGetItem: async (key: string) => {
      if (key === sessionKey) {
        sessionReadCounts.push(key);
        if (armOnBWrite) {
          readsAfterBWrite += 1;
          if (failOnSessionReadNumber === readsAfterBWrite) {
            failOnSessionReadNumber = null;
            readErrorsInjected += 1;
            throw new Error("transient auth storage IPC read failure");
          }
        }
      }
      const raw = backing.get(key) ?? null;
      if (raw !== null && revokedOutcome(key, raw) === "removed") {
        backing.delete(key);
        return null;
      }
      return raw;
    },
    storageSetItem: async (key: string, value: string) => {
      if (key === sessionKey && !armOnBWrite) {
        try {
          const parsed = JSON.parse(value) as { user?: { id?: string } };
          if (parsed.user?.id === "user-b") {
            armOnBWrite = true;
            readsAfterBWrite = 0;
            failOnSessionReadNumber = 3;
            bWritten.resolve();
          }
        } catch {
          // Non-JSON writes are irrelevant to the cancellation test.
        }
      }
      if (revokedOutcome(key, value) === "removed") {
        return;
      }
      backing.set(key, value);
    },
    storageRemoveItem: async (key: string) => {
      backing.delete(key);
    },
    storageRemoveSessionIfMatches: async (key: string, match: AuthSessionRemovalMatch) => {
      atomicCalls.push({ key, match });
      const raw = backing.get(key) ?? null;
      const outcome = evaluateAuthStorageRemovalWithParent(key, raw, parentRaw(key), match);
      if (outcome === "removed") {
        backing.delete(key);
        return { removed: true, outcome };
      }
      return { removed: false, outcome };
    },
    storageRegisterSessionRevocation: async (key: string, match: AuthSessionRemovalMatch) => {
      revocationCalls.push({ key, match });
      if (
        !revocations.some(
          (record) => record.key === key && JSON.stringify(record.match) === JSON.stringify(match),
        )
      ) {
        revocations.push({ key, match });
      }
      const raw = backing.get(key) ?? null;
      const outcome = evaluateAuthStorageRemovalWithParent(key, raw, parentRaw(key), match);
      if (outcome === "removed") {
        backing.delete(key);
        return { removed: true, outcome };
      }
      return { removed: false, outcome };
    },
    storageClear: async () => {
      backing.clear();
      revocations.length = 0;
    },
  };
  return {
    bridge: { auth } as unknown as Pick<BowerHostBridge, "auth">,
    backing,
    atomicCalls,
    revocationCalls,
    sessionReadCounts,
    get readErrorsInjected() {
      return readErrorsInjected;
    },
    bWritten: bWritten.promise,
  };
}

async function runCanceledBootstrapSingleReadErrorRegression(
  condition: P1BootstrapCondition,
  path: "github" | "password",
) {
  const actualSupabase =
    await vi.importActual<typeof import("@/lib/supabase-client")>("@/lib/supabase-client");
  const sessionKey = "sb-test-auth-token";
  const harness = createRealSdkBridgeHarness();
  if (condition === "bad-json") {
    harness.backing.set(sessionKey, "{broken-json");
  } else if (condition === "access-token-only") {
    harness.backing.set(sessionKey, JSON.stringify({ access_token: "token-only-record" }));
  }
  const readbackGate = createDeferred<void>();
  const originalBridge = harness.bridge;
  const originalGetItem = originalBridge.auth.storageGetItem;
  let delayedStartupReads = 0;
  originalBridge.auth.storageGetItem = async (key: string) => {
    if (condition === "delayed-readback" && key === sessionKey) {
      delayedStartupReads += 1;
      if (delayedStartupReads === 2) {
        await readbackGate.promise;
      }
    }
    return originalGetItem(key);
  };
  const tokenFetchStarted = createDeferred<void>();
  const tokenGate = createDeferred<Response>();
  const profileRequests: string[] = [];
  const rpcCalls: Array<{ name: string }> = [];
  let listCalls = 0;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const realFetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/auth/v1/token")) {
      tokenFetchStarted.resolve();
      return await tokenGate.promise;
    }
    if (url.includes("/rest/v1/profiles")) {
      profileRequests.push(url);
      const userId = /[?&]id=eq\.([^&]+)/.exec(url)?.[1] ?? "";
      const isBob = userId === "user-b";
      const isCarol = userId === "user-c";
      return json({
        id: userId,
        email: isBob ? "b@example.com" : isCarol ? "c@example.com" : "a@example.com",
        display_name: isBob ? "Bob" : isCarol ? "Carol" : "Alice",
        tier: "free",
        free_copy_quota: 2,
        bonus_quota: 0,
      });
    }
    if (url.includes("/rest/v1/rpc/")) {
      const name = /\/rest\/v1\/rpc\/([^?]+)/.exec(url)?.[1] ?? "";
      rpcCalls.push({ name });
      if (name === "consume_copy_quota") {
        return json({
          allowed: true,
          remaining: 1,
          free_remaining: 1,
          bonus_remaining: 0,
          tier: "free",
          reason: "consumed",
        });
      }
      return json({ ok: true, id: "effect", slug: "effect", status: "published", reviewFlags: [] });
    }
    if (url.includes("/rest/v1/community_effects")) {
      listCalls += 1;
      return json([]);
    }
    return json({});
  }) as typeof fetch;
  const makeClient = () => {
    const client = actualSupabase.createRendererSupabaseClient({
      config: {
        url: "https://test.supabase.co",
        origin: "https://test.supabase.co",
        publishableKey: "sb_publishable_test",
      },
      bridge: harness.bridge,
      fetch: realFetch,
    });
    if (!client) throw new Error("expected real renderer client");
    return client;
  };
  const client = makeClient();
  const detail = makeEntryDetail({
    slug: `fable-p1-readerr-${condition}-${path}`,
    name: "Fable Draft",
  });
  const clipboard = installFakeClipboard();
  let mountedDom: ReturnType<typeof setupMiniDom> | null = null;
  let remountedDom: ReturnType<typeof setupMiniDom> | null = null;
  let cDom: ReturnType<typeof setupMiniDom> | null = null;
  try {
    const mounted = await mountRealApp({
      entry: "fable",
      detail,
      client: client as unknown as FakeSupabaseClient,
    });
    mountedDom = mounted.dom;
    await openFablePromptCopyForGuest(mounted.dom);
    if (path === "github") {
      await clickElement(byTestId(mounted.dom.container, "auth-github-button")[0]);
      let tokenStarted = false;
      void tokenFetchStarted.promise.then(() => {
        tokenStarted = true;
      });
      await waitForMini(() => tokenStarted, "github token exchange did not start");
      await waitForMini(
        () => byTestId(mounted.dom.container, "auth-cancel-oauth").length > 0,
        "github cancel control did not appear",
      );
      await clickElement(byTestId(mounted.dom.container, "auth-cancel-oauth")[0]);
      await flushApp(4);
    } else {
      await submitPasswordLogin(mounted.dom, "b@example.com", "secret-b");
      let tokenStarted = false;
      void tokenFetchStarted.promise.then(() => {
        tokenStarted = true;
      });
      await waitForMini(() => tokenStarted, "password token request did not start");
      await closeAuthDialog(mounted.dom);
    }

    const bSession = makeRealSdkStoredSession({
      userId: "user-b",
      email: "b@example.com",
      fullName: "Bob",
      sessionId: "sess-b",
      label: `p1-readerr-b-${condition}-${path}`,
    });
    tokenGate.resolve(
      json({
        access_token: bSession.access_token,
        token_type: "bearer",
        expires_in: 3600,
        expires_at: bSession.expires_at,
        refresh_token: bSession.refresh_token,
        user: bSession.user,
      }),
    );
    await harness.bWritten;
    await flushApp(40);
    await waitForMini(
      () =>
        !harness.backing.has(sessionKey) &&
        (accountButton(mounted.dom)?.getAttribute("data-bn-account-state") ?? "") !==
          "authenticated",
      "canceled B session was not revoked/cleaned under transient read error",
      250,
    );
    expect(profileRequests).toHaveLength(0);
    expect(rpcCalls).toHaveLength(0);
    expect(listCalls).toBe(0);
    expect(clipboard.writes).toHaveLength(0);
    expect(harness.backing.has(sessionKey)).toBe(false);
    expect(harness.backing.has(`${sessionKey}-user`)).toBe(false);
    expect(harness.readErrorsInjected).toBeGreaterThanOrEqual(1);
    expect(accountButton(mounted.dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(mounted.dom.container.textContent).not.toContain("Bob");
    expect(mounted.dom.container.textContent).not.toContain("已复制带参");

    // Release any delayed startup readback: the canceled B session must still be rejected.
    readbackGate.resolve();
    await flushApp(20);
    expect(profileRequests).toHaveLength(0);
    expect(rpcCalls).toHaveLength(0);
    expect(listCalls).toBe(0);
    expect(clipboard.writes).toHaveLength(0);
    expect(harness.backing.has(sessionKey)).toBe(false);
    expect(accountButton(mounted.dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(mounted.dom.container.textContent).not.toContain("Bob");

    // Rebuild the SDK client and remount: still Guest, zero requests, no B session/profile.
    mounted.dom.restore();
    mountedDom = null;
    const rebuiltClient = makeClient();
    const remounted = await mountRealApp({
      entry: "fable",
      detail,
      client: rebuiltClient as unknown as FakeSupabaseClient,
    });
    remountedDom = remounted.dom;
    await flushApp(16);
    expect(profileRequests).toHaveLength(0);
    expect(rpcCalls).toHaveLength(0);
    expect(listCalls).toBe(0);
    expect(clipboard.writes).toHaveLength(0);
    expect(harness.backing.has(sessionKey)).toBe(false);
    expect(harness.backing.has(`${sessionKey}-user`)).toBe(false);
    expect(accountButton(remounted.dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(remounted.dom.container.textContent).not.toContain("Bob");

    // A different new login C (different sid/token) is preserved and authenticates normally.
    const cSession = makeRealSdkStoredSession({
      userId: "user-c",
      email: "c@example.com",
      fullName: "Carol",
      sessionId: "sess-c",
      label: `p1-readerr-c-${condition}-${path}`,
    });
    await harness.bridge.auth.storageSetItem(sessionKey, JSON.stringify(cSession));
    expect(harness.backing.get(sessionKey)).toBe(JSON.stringify(cSession));
    remounted.dom.restore();
    remountedDom = null;
    const cClient = makeClient();
    const mountedC = await mountRealApp({
      entry: "fable",
      detail,
      client: cClient as unknown as FakeSupabaseClient,
    });
    cDom = mountedC.dom;
    await waitForAccountAuthenticated(mountedC.dom, "Carol");
    expect(profileRequests.some((url) => url.includes("id=eq.user-c"))).toBe(true);
    expect(profileRequests.some((url) => url.includes("id=eq.user-b"))).toBe(false);
    expect(mountedC.dom.container.textContent).not.toContain("Bob");
  } finally {
    readbackGate.resolve();
    clipboard.restore();
    mountedDom?.restore();
    remountedDom?.restore();
    cDom?.restore();
  }
}

for (const condition of [
  "normal-start",
  "bad-json",
  "access-token-only",
  "delayed-readback",
] as const) {
  it(`revokes canceled GitHub B after a single read error under ${condition} and keeps new C (P1)`, async () => {
    await runCanceledBootstrapSingleReadErrorRegression(condition, "github");
  }, 30000);
  it(`revokes canceled password B after a single read error under ${condition} and keeps new C (P1)`, async () => {
    await runCanceledBootstrapSingleReadErrorRegression(condition, "password");
  }, 30000);
}

async function runDelayedStartupDialogClose(trigger: "account" | "copy") {
  const actualSupabase =
    await vi.importActual<typeof import("@/lib/supabase-client")>("@/lib/supabase-client");
  const sessionKey = "sb-test-auth-token";
  const sessionA = makeRealSdkStoredSession({
    userId: "user-a",
    email: "a@example.com",
    fullName: "Alice",
    sessionId: "sess-a",
    label: `p2-dialog-${trigger}-a`,
  });
  const backing = new Map<string, string>([[sessionKey, JSON.stringify(sessionA)]]);
  const gate = createDeferred<void>();
  let sessionReads = 0;
  const storage: SupportedStorage = {
    getItem: async (key) => {
      if (key === sessionKey) {
        sessionReads += 1;
        if (sessionReads <= 2) {
          await gate.promise;
        }
      }
      return backing.get(key) ?? null;
    },
    setItem: async (key, value) => {
      backing.set(key, value);
    },
    removeItem: async (key) => {
      backing.delete(key);
    },
  };
  const profileRequests: string[] = [];
  const rpcCalls: string[] = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/auth/v1/token")) {
      return json({ error: "unexpected token request" }, 400);
    }
    if (url.includes("/rest/v1/rpc/")) {
      rpcCalls.push(url);
      return json({
        allowed: true,
        remaining: 1,
        free_remaining: 1,
        bonus_remaining: 0,
        tier: "free",
      });
    }
    if (url.includes("/rest/v1/profiles")) {
      profileRequests.push(url);
      const userId = /[?&]id=eq\.([^&]+)/.exec(url)?.[1] ?? "user-a";
      return json({
        id: userId,
        email: "a@example.com",
        display_name: "Alice",
        tier: "free",
        free_copy_quota: 2,
        bonus_quota: 0,
      });
    }
    return json({});
  }) as typeof fetch;
  const client = actualSupabase.createRendererSupabaseClient({
    config: {
      url: "https://test.supabase.co",
      origin: "https://test.supabase.co",
      publishableKey: "sb_publishable_test",
    },
    storage,
    fetch: fetchImpl,
  });
  if (!client) throw new Error("expected real renderer client");
  const detail = makeEntryDetail({
    slug: `fable-p2-dialog-${trigger}`,
    name: "Fable Draft",
  });
  const mounted = await mountRealApp({
    entry: "fable",
    detail,
    client: client as unknown as FakeSupabaseClient,
  });
  try {
    if (trigger === "account") {
      await openAuthDialog(mounted.dom);
    } else {
      await openFablePromptCopyForGuest(mounted.dom);
    }
    await closeAuthDialog(mounted.dom);
    // Closing the auth dialog without starting any login attempt must not invalidate the
    // startup trust generation; releasing the delayed reads authenticates valid A normally.
    expect(sessionReads).toBeGreaterThanOrEqual(2);
    gate.resolve();
    await waitForAccountAuthenticated(mounted.dom, "Alice");
    await flushApp(12);
    expect(profileRequests.some((url) => url.includes("id=eq.user-a"))).toBe(true);
    expect(profileRequests).toHaveLength(1);
    expect(rpcCalls.length).toBeLessThanOrEqual(1);
    expect(backing.get(sessionKey)).toBe(JSON.stringify(sessionA));
    expect(accountButton(mounted.dom)?.getAttribute("aria-label") ?? "").toContain("Alice");
  } finally {
    gate.resolve();
    mounted.dom.restore();
  }
}

it("delayed valid A startup: opening and closing the account dialog without login keeps A authenticated (P2)", async () => {
  await runDelayedStartupDialogClose("account");
}, 20000);

it("delayed valid A startup: opening and closing the copy prompt dialog without login keeps A authenticated (P2)", async () => {
  await runDelayedStartupDialogClose("copy");
}, 20000);

it("delayed valid A startup: actually starting then canceling a login attempt still rejects A (P2)", async () => {
  const actualSupabase =
    await vi.importActual<typeof import("@/lib/supabase-client")>("@/lib/supabase-client");
  const sessionKey = "sb-test-auth-token";
  const sessionA = makeRealSdkStoredSession({
    userId: "user-a",
    email: "a@example.com",
    fullName: "Alice",
    sessionId: "sess-a",
    label: "p2-attempt-cancel-a",
  });
  const backing = new Map<string, string>([[sessionKey, JSON.stringify(sessionA)]]);
  const gate = createDeferred<void>();
  let sessionReads = 0;
  const storage: SupportedStorage = {
    getItem: async (key) => {
      if (key === sessionKey) {
        sessionReads += 1;
        if (sessionReads <= 2) {
          await gate.promise;
        }
      }
      return backing.get(key) ?? null;
    },
    setItem: async (key, value) => {
      backing.set(key, value);
    },
    removeItem: async (key) => {
      backing.delete(key);
    },
  };
  const tokenStarted = createDeferred<void>();
  const tokenGate = createDeferred<Response>();
  const profileRequests: string[] = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/auth/v1/token")) {
      tokenStarted.resolve();
      return await tokenGate.promise;
    }
    if (url.includes("/rest/v1/profiles")) {
      profileRequests.push(url);
      return json({
        id: "user-a",
        email: "a@example.com",
        display_name: "Alice",
        tier: "free",
        free_copy_quota: 2,
        bonus_quota: 0,
      });
    }
    return json({});
  }) as typeof fetch;
  const client = actualSupabase.createRendererSupabaseClient({
    config: {
      url: "https://test.supabase.co",
      origin: "https://test.supabase.co",
      publishableKey: "sb_publishable_test",
    },
    storage,
    fetch: fetchImpl,
  });
  if (!client) throw new Error("expected real renderer client");
  const detail = makeEntryDetail({ slug: "fable-p2-attempt-cancel", name: "Fable Draft" });
  const mounted = await mountRealApp({
    entry: "fable",
    detail,
    client: client as unknown as FakeSupabaseClient,
  });
  try {
    await openAuthDialog(mounted.dom);
    await submitPasswordLogin(mounted.dom, "b@example.com", "secret-b");
    await tokenStarted.promise;
    expect(sessionReads).toBeGreaterThanOrEqual(2);
    await closeAuthDialog(mounted.dom);
    gate.resolve();
    await flushApp(20);
    expect(profileRequests).toHaveLength(0);
    expect(accountButton(mounted.dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(accountButton(mounted.dom)?.getAttribute("aria-label") ?? "").not.toContain("Alice");
  } finally {
    gate.resolve();
    tokenGate.resolve(json({ error: "canceled" }, 400));
    mounted.dom.restore();
  }
}, 20000);

it("startup controls: bad/delayed bootstrap stays Guest and valid/refreshed persisted sessions authenticate normally", async () => {
  const actualSupabase =
    await vi.importActual<typeof import("@/lib/supabase-client")>("@/lib/supabase-client");
  const sessionKey = "sb-test-auth-token";
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const runControl = async (options: {
    seedRaw?: string;
    delayAppReadback?: boolean;
    refreshTo?: ReturnType<typeof makeRealSdkStoredSession>;
    expectedName: string | null;
  }) => {
    const backing = new Map<string, string>();
    if (options.seedRaw) backing.set(sessionKey, options.seedRaw);
    let sessionReads = 0;
    const gate = createDeferred<void>();
    const storage: SupportedStorage = {
      getItem: async (key) => {
        if (key === sessionKey) {
          sessionReads += 1;
          if (options.delayAppReadback && sessionReads === 2) {
            await gate.promise;
          }
        }
        return backing.get(key) ?? null;
      },
      setItem: async (key, value) => {
        backing.set(key, value);
      },
      removeItem: async (key) => {
        backing.delete(key);
      },
    };
    const profileRequests: string[] = [];
    const tokenRefreshCalls: string[] = [];
    const rpcCalls: Array<{ name: string }> = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/auth/v1/token")) {
        tokenRefreshCalls.push(url);
        if (options.refreshTo) {
          return json({
            access_token: options.refreshTo.access_token,
            token_type: "bearer",
            expires_in: 3600,
            expires_at: options.refreshTo.expires_at,
            refresh_token: options.refreshTo.refresh_token,
            user: options.refreshTo.user,
          });
        }
        return json({ error: "unexpected refresh" }, 400);
      }
      if (url.includes("/rest/v1/profiles")) {
        profileRequests.push(url);
        const userId = /[?&]id=eq\.([^&]+)/.exec(url)?.[1] ?? "user-a";
        return json({
          id: userId,
          email: "a@example.com",
          display_name: "Alice",
          tier: "free",
          free_copy_quota: 2,
          bonus_quota: 0,
        });
      }
      if (url.includes("/rest/v1/rpc/")) {
        const name = /\/rest\/v1\/rpc\/([^?]+)/.exec(url)?.[1] ?? "";
        rpcCalls.push({ name });
        return json({});
      }
      return json({});
    }) as typeof fetch;
    const client = actualSupabase.createRendererSupabaseClient({
      config: {
        url: "https://test.supabase.co",
        origin: "https://test.supabase.co",
        publishableKey: "sb_publishable_test",
      },
      storage,
      fetch: fetchImpl,
    });
    if (!client) throw new Error("expected real renderer client");
    const detail = makeEntryDetail({
      slug: "fable-p1-control",
      name: "Fable Draft",
    });
    const { dom } = await mountRealApp({
      entry: "fable",
      detail,
      client: client as unknown as FakeSupabaseClient,
    });
    try {
      await flushApp(10);
      if (options.expectedName) {
        await waitForAccountAuthenticated(dom, options.expectedName);
      }
      gate.resolve();
      await flushApp(16);
      if (options.expectedName) {
        await waitForAccountAuthenticated(dom, options.expectedName);
        expect(profileRequests.some((url) => url.includes("id=eq.user-a"))).toBe(true);
      } else {
        expect(profileRequests).toHaveLength(0);
        expect(accountButton(dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
          "authenticated",
        );
      }
      expect(rpcCalls).toHaveLength(0);
      if (options.refreshTo) {
        expect(tokenRefreshCalls.length).toBeGreaterThan(0);
      }
    } finally {
      dom.restore();
    }
  };

  // Bad JSON and delayed readback without any interactive login remain Guest, zero requests.
  await runControl({ seedRaw: "{broken-json", expectedName: null });
  await runControl({ delayAppReadback: true, expectedName: null });

  // Normal valid persisted session authenticates without quota/board writes.
  const validSession = makeRealSdkStoredSession({
    userId: "user-a",
    email: "a@example.com",
    fullName: "Alice",
    sessionId: "sess-a",
    label: "p1-control-valid",
  });
  await runControl({ seedRaw: JSON.stringify(validSession), expectedName: "Alice" });

  // Near-expiry persisted session refresh success also authenticates normally.
  const now = Math.floor(Date.now() / 1000);
  const nearExpiry = makeRealSdkStoredSession({
    userId: "user-a",
    email: "a@example.com",
    fullName: "Alice",
    sessionId: "sess-a",
    label: "p1-control-near-expiry",
  });
  nearExpiry.access_token = makeFakeSessionJwt(
    { sub: "user-a", session_id: "sess-a", exp: now + 10, email: "a@example.com" },
    "p1-control-near-expiry",
  );
  nearExpiry.expires_at = now + 10;
  const refreshed = makeRealSdkStoredSession({
    userId: "user-a",
    email: "a@example.com",
    fullName: "Alice",
    sessionId: "sess-a",
    label: "p1-control-refreshed",
  });
  await runControl({
    seedRaw: JSON.stringify(nearExpiry),
    refreshTo: refreshed,
    expectedName: "Alice",
  });
}, 30000);

it("wires App, both studio entries, and the drawer through the same publication source and submit handler", () => {
  const rendererRoot = path.resolve(import.meta.dirname, "..");
  const appSrc = fs.readFileSync(path.join(rendererRoot, "App.tsx"), "utf8");
  const fableSrc = fs.readFileSync(
    path.join(rendererRoot, "components/fable/FableStudioPage.tsx"),
    "utf8",
  );
  const studioSrc = fs.readFileSync(
    path.join(rendererRoot, "components/studio/ComponentStudio.tsx"),
    "utf8",
  );
  const gallerySrc = fs.readFileSync(
    path.join(rendererRoot, "components/workbench/components-gallery.tsx"),
    "utf8",
  );
  const fableElement = /<FableStudioPage[\s\S]*?\/>/.exec(appSrc)?.[0] ?? "";
  expect(fableElement).toContain("publicationSourceRef={publicationSourceRef}");
  expect(fableElement).toContain("onOpenPublishDrawer={openPublishDrawer}");
  const galleryElement = /<ComponentsGallery[\s\S]*?\/>/.exec(appSrc)?.[0] ?? "";
  expect(galleryElement).toContain("publicationSourceRef={publicationSourceRef}");
  expect(galleryElement).toContain("onOpenPublishDrawer={openPublishDrawer}");
  const studioElements = gallerySrc.match(/<ComponentStudio[\s\S]*?\/>/g) ?? [];
  expect(studioElements).toHaveLength(2);
  for (const element of studioElements) {
    expect(element).toContain("publicationSourceRef={publicationSourceRef}");
    expect(element).toContain("onOpenPublishDrawer={onOpenPublishDrawer}");
  }
  const drawerElement = /<PublishComponentDrawer[\s\S]*?\/>/.exec(appSrc)?.[0] ?? "";
  expect(drawerElement).toContain("request={publishRequest}");
  expect(drawerElement).toContain("current={getPublicationContext}");
  expect(drawerElement).toContain("onList={handlePublishList}");
  expect(drawerElement).toContain("onSubmit={handlePublishSubmit}");
  expect(appSrc).toContain("authEpochRef");
  expect(appSrc).toContain("authEpoch: authEpochRef.current");
  expect(appSrc).toContain("readClientSession");
  expect(appSrc).toContain("readStoredAuthSession");
  expect(appSrc).not.toContain("auth.getSession()");
  expect(appSrc).toContain("profileReadyRef.current");
  expect(appSrc).toContain("handleUnexpectedSession");
  expect(fableSrc).toMatch(/useWorkshopSource\(\s*publicationSourceRef/);
  expect(fableSrc).toContain('data-testid="fstudio-publish"');
  expect(studioSrc).toMatch(/useWorkshopSource\(\s*publicationSourceRef/);
  expect(studioSrc).toContain('data-testid="studio-open-publish"');
});

async function runLateCanceledSameAccountLogin(path: "github-retry" | "password-to-github") {
  const fake = new FakeSupabaseClient();
  fake.rpcResponses.set("consume_copy_quota", ALLOWED_COPY_RESPONSE);
  const clipboard = installFakeClipboard();
  const detail = makeEntryDetail({
    slug: `fable-same-account-late-canceled-${path}`,
    name: "Fable Draft",
  });
  let dom = (await mountRealApp({ entry: "fable", detail, client: fake })).dom;
  try {
    await openFablePromptCopyForGuest(dom);
    let bGate: ReturnType<typeof createDeferred<Session>>;
    let cGate: ReturnType<typeof createDeferred<Session>>;
    if (path === "github-retry") {
      bGate = fake.deferExchange();
      cGate = fake.deferExchange();
      await clickElement(byTestId(dom.container, "auth-github-button")[0]);
      await flushApp(2);
      await waitForMini(
        () => fake.exchangeCodes.length === 1,
        "first GitHub exchange did not start",
      );
      await clickElement(byTestId(dom.container, "auth-cancel-oauth")[0]);
      await flushApp(2);
      await clickElement(byTestId(dom.container, "auth-github-button")[0]);
      await flushApp(2);
      await waitForMini(
        () => fake.exchangeCodes.length === 2,
        "second GitHub exchange did not start",
      );
    } else {
      bGate = fake.deferPassword("a@example.com");
      await submitPasswordLogin(dom, "a@example.com", "secret-b");
      await flushApp(2);
      expect(fake.passwordStarts).toEqual(["a@example.com"]);
      await closeAuthDialog(dom);
      await openAuthDialog(dom);
      cGate = fake.deferExchange();
      await clickElement(byTestId(dom.container, "auth-github-button")[0]);
      await flushApp(2);
      await waitForMini(() => fake.exchangeCodes.length === 1, "GitHub exchange did not start");
    }

    const bSession = fake.createJwtSessionForEmail("a@example.com", "sess-b");
    const cSession = fake.createJwtSessionForEmail("a@example.com", "sess-c");
    cGate.resolve(cSession);
    await flushApp(16);
    await waitForAccountAuthenticated(dom, "Alice");
    expect(fake.currentSession?.access_token).toBe(cSession.access_token);
    // Canceled B is still in flight, so the pending copy stays paused (zero consume).
    expect(clipboard.writes).toHaveLength(0);
    expect(fake.rpcCalls.filter((call) => call.name === "consume_copy_quota")).toHaveLength(0);

    // Late canceled B (same account, different sid/token) must never replace released C.
    bGate.resolve(bSession);
    await flushApp(20);
    expect(fake.currentSession?.access_token).toBe(cSession.access_token);
    expect(fake.currentSession?.access_token).not.toBe(bSession.access_token);
    await waitForAccountAuthenticated(dom, "Alice");
    // Once late B settles/rejects, the paused pending copy resumes exactly once for C.
    await waitForMini(() => clipboard.writes.length === 1, "pending copy did not resume for C");
    expect(fake.currentSession?.access_token).toBe(cSession.access_token);
    const resumeConsume = fake.rpcCalls.filter((call) => call.name === "consume_copy_quota");
    expect(resumeConsume).toHaveLength(1);
    expect(resumeConsume[0]?.authHeader).toBe(`Bearer ${cSession.access_token}`);
    expect(resumeConsume[0]?.sessionUserId).toBe("user-a");
    expect(resumeConsume[0]?.fetchedTokenUserId).toBe("user-a");
    await flushApp(12);
    expect(fake.currentSession?.access_token).toBe(cSession.access_token);

    // A later write action is pinned to C, never to the canceled B.
    const copyButton = findButtonByText(dom.container, "复制 AI Prompt");
    expect(copyButton).toBeDefined();
    await clickElement(copyButton);
    await flushApp(16);
    await waitForMini(() => clipboard.writes.length === 2, "second copy did not write clipboard");
    const consumeCalls = fake.rpcCalls.filter((call) => call.name === "consume_copy_quota");
    expect(consumeCalls).toHaveLength(2);
    for (const call of consumeCalls) {
      expect(call.authHeader).toBe(`Bearer ${cSession.access_token}`);
      expect(call.sessionUserId).toBe("user-a");
      expect(call.fetchedTokenUserId).toBe("user-a");
    }
    expect(
      fake.rpcCalls.filter((call) => call.authHeader === `Bearer ${bSession.access_token}`),
    ).toHaveLength(0);

    // Remount stays authenticated as C (no B residue).
    dom.restore();
    dom = (await mountRealApp({ entry: "fable", detail, client: fake })).dom;
    await waitForAccountAuthenticated(dom, "Alice");
    await flushApp(8);
    expect(fake.currentSession?.access_token).toBe(cSession.access_token);

    // Account isolation: signing out C and logging into a different account works normally.
    const account = accountButton(dom);
    expect(account).toBeDefined();
    await clickElement(account);
    await flushApp(2);
    const signOutButton = byTestId(dom.container, "account-signout-button")[0];
    expect(signOutButton).toBeDefined();
    await clickElement(signOutButton);
    await flushApp(4);
    expect(fake.currentSession).toBeNull();
    await loginWithPassword(dom, "b@example.com", "secret-bob", "Bob");
    expect(fake.currentSession?.user.id).toBe("user-b");
    expect(fake.currentSession?.access_token).not.toBe(cSession.access_token);
    await flushApp(8);
    expect(fake.profileRequests).toContain("user-b");
  } finally {
    clipboard.restore();
    dom.restore();
  }
}

it("late canceled same-account GitHub B (different sid) after retry C never overwrites C, writes stay C, remount stays C (P1)", async () => {
  await runLateCanceledSameAccountLogin("github-retry");
}, 20000);

it("late canceled same-account password B (different sid) after dialog close and GitHub C never overwrites C (P1)", async () => {
  await runLateCanceledSameAccountLogin("password-to-github");
}, 20000);

async function runDelayedStartupInvalidEmailOtp() {
  const actualSupabase =
    await vi.importActual<typeof import("@/lib/supabase-client")>("@/lib/supabase-client");
  const sessionKey = "sb-test-auth-token";
  const sessionA = makeRealSdkStoredSession({
    userId: "user-a",
    email: "a@example.com",
    fullName: "Alice",
    sessionId: "sess-a",
    label: "p2-invalid-email-a",
  });
  const backing = new Map<string, string>([[sessionKey, JSON.stringify(sessionA)]]);
  const gate = createDeferred<void>();
  let sessionReads = 0;
  const storage: SupportedStorage = {
    getItem: async (key) => {
      if (key === sessionKey) {
        sessionReads += 1;
        if (sessionReads <= 2) {
          await gate.promise;
        }
      }
      return backing.get(key) ?? null;
    },
    setItem: async (key, value) => {
      backing.set(key, value);
    },
    removeItem: async (key) => {
      backing.delete(key);
    },
  };
  const tokenCalls: string[] = [];
  const profileRequests: string[] = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/auth/v1/token")) {
      tokenCalls.push(url);
      return json({ error: "unexpected token request" }, 400);
    }
    if (url.includes("/rest/v1/profiles")) {
      profileRequests.push(url);
      return json({
        id: "user-a",
        email: "a@example.com",
        display_name: "Alice",
        tier: "free",
        free_copy_quota: 2,
        bonus_quota: 0,
      });
    }
    return json({});
  }) as typeof fetch;
  const client = actualSupabase.createRendererSupabaseClient({
    config: {
      url: "https://test.supabase.co",
      origin: "https://test.supabase.co",
      publishableKey: "sb_publishable_test",
    },
    storage,
    fetch: fetchImpl,
  });
  if (!client) throw new Error("expected real renderer client");
  const detail = makeEntryDetail({ slug: "fable-p2-invalid-email-otp", name: "Fable Draft" });
  const mounted = await mountRealApp({
    entry: "fable",
    detail,
    client: client as unknown as FakeSupabaseClient,
  });
  try {
    await openAuthDialog(mounted.dom);
    setFieldValue(byTestId(mounted.dom.container, "auth-email-input")[0], "bad");
    await flushApp(1);
    await clickElement(byTestId(mounted.dom.container, "auth-send-otp-button")[0]);
    await flushApp(4);
    expect(tokenCalls).toHaveLength(0);
    expect(mounted.dom.container.textContent).toContain("请输入有效的邮箱地址");
    await closeAuthDialog(mounted.dom);
    gate.resolve();
    await waitForAccountAuthenticated(mounted.dom, "Alice");
    await flushApp(12);
    expect(tokenCalls).toHaveLength(0);
    expect(profileRequests.some((url) => url.includes("id=eq.user-a"))).toBe(true);
    expect(profileRequests).toHaveLength(1);
    expect(backing.get(sessionKey)).toBe(JSON.stringify(sessionA));
    expect(accountButton(mounted.dom)?.getAttribute("aria-label") ?? "").toContain("Alice");
  } finally {
    gate.resolve();
    mounted.dom.restore();
  }
}

it("delayed valid A startup: invalid email OTP validation failure makes zero requests and keeps A authenticated (P2)", async () => {
  await runDelayedStartupInvalidEmailOtp();
}, 20000);

async function runDelayedStartupValidEmailOtpStillInvalidates() {
  const actualSupabase =
    await vi.importActual<typeof import("@/lib/supabase-client")>("@/lib/supabase-client");
  const sessionKey = "sb-test-auth-token";
  const sessionA = makeRealSdkStoredSession({
    userId: "user-a",
    email: "a@example.com",
    fullName: "Alice",
    sessionId: "sess-a",
    label: "p2-valid-email-a",
  });
  const backing = new Map<string, string>([[sessionKey, JSON.stringify(sessionA)]]);
  const gate = createDeferred<void>();
  let sessionReads = 0;
  const storage: SupportedStorage = {
    getItem: async (key) => {
      if (key === sessionKey) {
        sessionReads += 1;
        if (sessionReads <= 2) {
          await gate.promise;
        }
      }
      return backing.get(key) ?? null;
    },
    setItem: async (key, value) => {
      backing.set(key, value);
    },
    removeItem: async (key) => {
      backing.delete(key);
    },
  };
  const tokenCalls: string[] = [];
  const otpCalls: string[] = [];
  const profileRequests: string[] = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/auth/v1/token")) {
      tokenCalls.push(url);
      return json({ error: "unexpected token request" }, 400);
    }
    if (url.includes("/auth/v1/otp")) {
      otpCalls.push(url);
      return json({});
    }
    if (url.includes("/rest/v1/profiles")) {
      profileRequests.push(url);
      return json({});
    }
    return json({});
  }) as typeof fetch;
  const client = actualSupabase.createRendererSupabaseClient({
    config: {
      url: "https://test.supabase.co",
      origin: "https://test.supabase.co",
      publishableKey: "sb_publishable_test",
    },
    storage,
    fetch: fetchImpl,
  });
  if (!client) throw new Error("expected real renderer client");
  const detail = makeEntryDetail({ slug: "fable-p2-valid-email-otp", name: "Fable Draft" });
  const mounted = await mountRealApp({
    entry: "fable",
    detail,
    client: client as unknown as FakeSupabaseClient,
  });
  try {
    await openAuthDialog(mounted.dom);
    setFieldValue(byTestId(mounted.dom.container, "auth-email-input")[0], "maker@example.com");
    await flushApp(1);
    await clickElement(byTestId(mounted.dom.container, "auth-send-otp-button")[0]);
    await flushApp(4);
    expect(otpCalls).toHaveLength(1);
    expect(tokenCalls).toHaveLength(0);
    gate.resolve();
    await flushApp(16);
    expect(profileRequests).toHaveLength(0);
    expect(tokenCalls).toHaveLength(0);
    expect(accountButton(mounted.dom)?.getAttribute("data-bn-account-state") ?? "").not.toBe(
      "authenticated",
    );
    expect(mounted.dom.container.textContent).not.toContain("Alice");
  } finally {
    gate.resolve();
    mounted.dom.restore();
  }
}

it("delayed valid A startup: a valid email OTP send still invalidates startup trust exactly once (P2)", async () => {
  await runDelayedStartupValidEmailOtpStillInvalidates();
}, 20000);

async function runRealSdkSameAccountLateCanceledLogin(path: "github-retry" | "password-to-github") {
  const actualSupabase =
    await vi.importActual<typeof import("@/lib/supabase-client")>("@/lib/supabase-client");
  const sessionKey = "sb-test-auth-token";
  const harness = createRealSdkBridgeHarness();
  const tokenRequests: string[] = [];
  const tokenStarted = createDeferred<void>();
  const firstTokenGate = createDeferred<Response>();
  let firstTokenType = "";
  const profileRequests: string[] = [];
  const rpcCalls: Array<{ name: string; authHeader: string | null }> = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const tokenResponse = (session: Session) =>
    json({
      access_token: session.access_token,
      token_type: "bearer",
      expires_in: 3600,
      expires_at: session.expires_at,
      refresh_token: session.refresh_token,
      user: session.user,
    });
  const realFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/auth/v1/token")) {
      tokenRequests.push(url);
      if (tokenRequests.length === 1) {
        firstTokenType = new URL(url).searchParams.get("grant_type") ?? "";
        tokenStarted.resolve();
        return await firstTokenGate.promise;
      }
      if (tokenRequests.length === 2) {
        return tokenResponse(cSession);
      }
      return json({ error: "unexpected extra token request" }, 400);
    }
    if (url.includes("/auth/v1/signup")) {
      return json({ error: "unexpected signup request" }, 400);
    }
    if (url.includes("/auth/v1/user")) {
      const authHeader = new Headers(init?.headers).get("authorization") ?? "";
      if (authHeader === `Bearer ${cSession.access_token}`) {
        return json(cSession.user);
      }
      if (authHeader === `Bearer ${bSession.access_token}`) {
        return json(bSession.user);
      }
      return json({ error: "unknown user token" }, 401);
    }
    if (url.includes("/rest/v1/profiles")) {
      profileRequests.push(url);
      return json({
        id: "user-a",
        email: "a@example.com",
        display_name: "Alice",
        tier: "free",
        free_copy_quota: 2,
        bonus_quota: 0,
      });
    }
    if (url.includes("/rest/v1/rpc/")) {
      const name = /\/rest\/v1\/rpc\/([^?]+)/.exec(url)?.[1] ?? "";
      const authHeader = new Headers(init?.headers).get("authorization");
      rpcCalls.push({ name, authHeader });
      if (name === "consume_copy_quota") {
        return json({
          allowed: true,
          remaining: 1,
          free_remaining: 1,
          bonus_remaining: 0,
          tier: "free",
          reason: "consumed",
        });
      }
      return json({ ok: true, id: "effect", slug: "effect", status: "published", reviewFlags: [] });
    }
    if (url.includes("/rest/v1/community_effects")) {
      return json([]);
    }
    return json({});
  }) as typeof fetch;
  const makeClient = () => {
    const client = actualSupabase.createRendererSupabaseClient({
      config: {
        url: "https://test.supabase.co",
        origin: "https://test.supabase.co",
        publishableKey: "sb_publishable_test",
      },
      bridge: harness.bridge,
      fetch: realFetch,
    });
    if (!client) throw new Error("expected real renderer client");
    return client;
  };
  const bSession = makeRealSdkStoredSession({
    userId: "user-a",
    email: "a@example.com",
    fullName: "Alice",
    sessionId: "sess-b",
    label: "real-same-account-b",
  });
  const cSession = makeRealSdkStoredSession({
    userId: "user-a",
    email: "a@example.com",
    fullName: "Alice",
    sessionId: "sess-c",
    label: "real-same-account-c",
  });
  const client = makeClient();
  const detail = makeEntryDetail({
    slug: `fable-real-same-account-late-${path}`,
    name: "Fable Draft",
  });
  const clipboard = installFakeClipboard();
  let dom: ReturnType<typeof setupMiniDom> | null = null;
  let remountedDom: ReturnType<typeof setupMiniDom> | null = null;
  try {
    const mounted = await mountRealApp({
      entry: "fable",
      detail,
      client: client as unknown as FakeSupabaseClient,
    });
    const appDom = mounted.dom;
    dom = appDom;
    await openFablePromptCopyForGuest(appDom);
    if (path === "github-retry") {
      await clickElement(byTestId(appDom.container, "auth-github-button")[0]);
      await waitForMini(
        () => tokenRequests.length >= 1,
        "first GitHub token exchange did not start",
      );
      await flushApp(2);
      await waitForMini(
        () => byTestId(appDom.container, "auth-cancel-oauth").length > 0,
        "GitHub cancel control did not appear",
      );
      await clickElement(byTestId(appDom.container, "auth-cancel-oauth")[0]);
      await flushApp(2);
      await clickElement(byTestId(appDom.container, "auth-github-button")[0]);
      await waitForMini(() => tokenRequests.length >= 2, "second GitHub exchange did not start");
    } else {
      await submitPasswordLogin(appDom, "a@example.com", "secret-b");
      await waitForMini(() => tokenRequests.length >= 1, "password token request did not start");
      await closeAuthDialog(appDom);
      await openAuthDialog(appDom);
      await clickElement(byTestId(appDom.container, "auth-github-button")[0]);
      await waitForMini(() => tokenRequests.length >= 2, "GitHub exchange did not start");
    }
    await flushApp(16);
    await waitForAccountAuthenticated(appDom, "Alice");
    await waitForMini(() => {
      const raw = harness.backing.get(sessionKey);
      if (!raw) return false;
      return JSON.parse(raw).access_token === cSession.access_token;
    }, "released C session was not persisted");
    expect(clipboard.writes).toHaveLength(0);
    expect(rpcCalls.filter((call) => call.name === "consume_copy_quota")).toHaveLength(0);

    // Release late canceled same-account B: it must be revoked and C restored in storage/SDK.
    firstTokenGate.resolve(tokenResponse(bSession));
    await flushApp(30);
    await waitForMini(
      () => {
        const raw = harness.backing.get(sessionKey);
        if (!raw) return false;
        return JSON.parse(raw).access_token === cSession.access_token;
      },
      "late canceled B overwrote C in real storage",
      200,
    );
    await waitForAccountAuthenticated(appDom, "Alice");
    await waitForMini(
      () => clipboard.writes.length === 1,
      "pending copy did not resume once for C after late B cleanup",
    );
    const rawAfterB = harness.backing.get(sessionKey);
    expect(rawAfterB).toBeDefined();
    expect(JSON.parse(rawAfterB ?? "{}").access_token).toBe(cSession.access_token);
    for (const value of harness.backing.values()) {
      expect(value).not.toContain(bSession.access_token);
      expect(value).not.toContain(bSession.refresh_token);
    }
    expect(
      Array.from(harness.backing.keys()).some((key) =>
        (harness.backing.get(key) ?? "").includes("sess-b"),
      ),
    ).toBe(false);
    const consumeCalls = rpcCalls.filter((call) => call.name === "consume_copy_quota");
    expect(consumeCalls).toHaveLength(1);
    expect(consumeCalls[0]?.authHeader).toBe(`Bearer ${cSession.access_token}`);
    expect(profileRequests.some((url) => url.includes("id=eq.user-a"))).toBe(true);
    expect(firstTokenType).not.toBe("");
    await flushApp(12);
    const rawStillC = harness.backing.get(sessionKey);
    expect(JSON.parse(rawStillC ?? "{}").access_token).toBe(cSession.access_token);

    // Rebuild storage client/SDK and remount: stays C, no B residue, and a fresh write uses C.
    dom.restore();
    dom = null;
    const rebuilt = makeClient();
    const remounted = await mountRealApp({
      entry: "fable",
      detail,
      client: rebuilt as unknown as FakeSupabaseClient,
    });
    remountedDom = remounted.dom;
    await waitForAccountAuthenticated(remountedDom, "Alice");
    await flushApp(8);
    expect(JSON.parse(harness.backing.get(sessionKey) ?? "{}").access_token).toBe(
      cSession.access_token,
    );
    // The rebuilt SDK keeps the restored C session usable after the late B exchange.
    const rebuiltSession = await rebuilt.auth.getSession();
    expect(rebuiltSession.data.session?.access_token).toBe(cSession.access_token);
    expect(rebuiltSession.data.session?.user.id).toBe("user-a");

    // Isolation: B's same-account revocation does not block a later different-account D.
    const dSession = makeRealSdkStoredSession({
      userId: "user-d",
      email: "d@example.com",
      fullName: "Dana",
      sessionId: "sess-d",
      label: "real-same-account-d",
    });
    await harness.bridge.auth.storageSetItem(sessionKey, JSON.stringify(dSession));
    expect(harness.backing.get(sessionKey)).toBe(JSON.stringify(dSession));
    const freshD = makeClient();
    const readD = await actualSupabase.readStoredAuthSession(freshD);
    expect(readD.session?.user.id).toBe("user-d");
    expect(readD.session?.access_token).toBe(dSession.access_token);
    expect(actualSupabase.isSessionRevokedForClient(freshD, dSession)).toBe(false);
    expect(actualSupabase.isSessionRevokedForClient(freshD, cSession)).toBe(false);
  } finally {
    firstTokenGate.resolve(tokenResponse(bSession));
    clipboard.restore();
    dom?.restore();
    remountedDom?.restore();
  }
}

it("real SDK late canceled same-account GitHub B (different sid) is revoked before restoring released C; remount and writes stay C (P1)", async () => {
  await runRealSdkSameAccountLateCanceledLogin("github-retry");
}, 30000);

it("real SDK late canceled same-account password B (different sid) after dialog close is revoked and released GitHub C survives remount/write (P1)", async () => {
  await runRealSdkSameAccountLateCanceledLogin("password-to-github");
}, 30000);
