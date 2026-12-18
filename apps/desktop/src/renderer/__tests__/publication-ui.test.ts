import fs from "node:fs";
import path from "node:path";
import type {
  BowerHostBridge,
  ComponentDetail,
  ComponentMeta,
  VaultSessionRef,
} from "@bower/shared";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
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

class FakeSupabaseClient {
  currentSession: Session | null = null;
  profileRequests: string[] = [];
  listRequests: string[] = [];
  passwordStarts: string[] = [];
  rpcCalls: Array<{
    name: string;
    args: Record<string, unknown>;
    sessionUserId: string | null;
  }> = [];
  rpcResponses = new Map<string, FakeRpcResponse>();
  rpcGate: ReturnType<typeof createDeferred<void>> | null = null;
  private passwordGates = new Map<string, ReturnType<typeof createDeferred<Session>>>();
  private profileGates = new Map<string, ReturnType<typeof createDeferred<FakeProfileResult>>>();
  private sessionsByToken = new Map<string, Session>();
  private listeners = new Set<(event: string, session: Session | null) => void>();
  private sessionSeq = 0;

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
    const session = {
      access_token: `${user.id}-token-${this.sessionSeq}`,
      refresh_token: `${user.id}-refresh-${this.sessionSeq}`,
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

  async activateSession(session: Session, event = "SIGNED_IN") {
    this.currentSession = session;
    this.sessionsByToken.set(session.access_token, session);
    for (const listener of [...this.listeners]) {
      await listener(event, session);
    }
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
    signInWithOAuth: async () => ({ data: { url: "https://example.test/oauth" }, error: null }),
    exchangeCodeForSession: async () => ({
      data: { user: null, session: null },
      error: { message: "not supported" },
    }),
    signOut: async () => {
      this.currentSession = null;
      for (const listener of [...this.listeners]) {
        await listener("SIGNED_OUT", null);
      }
      return { error: null };
    },
    getSession: async () => ({ data: { session: this.currentSession }, error: null }),
    setSession: async (input: { access_token: string; refresh_token: string }) => {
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

  readonly from = (table: string) => {
    if (table === "profiles") {
      return {
        select: (_columns: string) => ({
          eq: (_column: string, userId: string) => ({
            maybeSingle: async (): Promise<FakeProfileResult> => {
              this.profileRequests.push(userId);
              const gate = this.profileGates.get(userId);
              if (gate) return gate.promise;
              return { data: this.profileRow(userId), error: null };
            },
          }),
        }),
      };
    }
    if (table === "community_effects") {
      return {
        select: (_columns: string) => ({
          eq: (_column: string, userId: string) => ({
            order: async (_column: string, _options?: unknown) => {
              this.listRequests.push(userId);
              return { data: [], error: null };
            },
          }),
        }),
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

  readonly rpc = async (name: string, args: Record<string, unknown>) => {
    this.rpcCalls.push({
      name,
      args,
      sessionUserId: this.currentSession?.user.id ?? null,
    });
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
  };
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
    await closeAuthDialog(dom);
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
    expect(dom.container.textContent).not.toContain("raw-source-message");
  } finally {
    dom.restore();
  }
});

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
  expect(appSrc).toContain("client.auth.getSession()");
  expect(appSrc).toContain("profileReadyRef.current");
  expect(appSrc).toContain("handleUnexpectedSession");
  expect(fableSrc).toMatch(/useWorkshopSource\(\s*publicationSourceRef/);
  expect(fableSrc).toContain('data-testid="fstudio-publish"');
  expect(studioSrc).toMatch(/useWorkshopSource\(\s*publicationSourceRef/);
  expect(studioSrc).toContain('data-testid="studio-open-publish"');
});
