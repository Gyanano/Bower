import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DarkroomCompareCurtain } from "@/components/effects/DarkroomCompareCurtain";
import { EffectLabView } from "@/components/lab/EffectLabView";
import { BowerNextShell } from "@/components/shell";
import {
  buildAiPrompt,
  buildReactSnippet,
  fetchCommunityEffects,
  getEffectById,
  getEffectDefaults,
  SEED_EFFECTS,
} from "@/lib/effect-registry";
import {
  createInitialQuotaState,
  createSingleFlightRunner,
  executeQuotaCopy,
  FREE_INITIAL_QUOTA,
  gateCopyRequest,
  getQuotaBalanceCopy,
  quotaStateFromProfile,
  SUPABASE_OFFLINE_MESSAGE,
} from "@/lib/quota-state";

const RENDERER_ROOT = path.resolve(import.meta.dirname, "..");
const EXPECTED_IDS = [
  "studio-light-beam",
  "darkroom-compare-curtain",
  "optical-prism-card",
  "magnetic-dock-pill",
  "chromatic-reveal-text",
];
const BANNED_FINALE = ["Mountain", "ToLogoFinale"].join("");
const BANNED_PETALS = ["BOWER", "CODEX01", "PETALS"].join("_");
const BANNED_CODEX_ID = ["codex", "01"].join("-");

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe("Stage 2B effect registry", () => {
  it("registers strictly the 5 flagship effects and never includes the forbidden finale assets", () => {
    expect(SEED_EFFECTS.map((effect) => effect.id)).toEqual(EXPECTED_IDS);
    expect(new Set(SEED_EFFECTS.map((effect) => effect.id)).size).toBe(5);

    for (const effect of SEED_EFFECTS) {
      expect(effect.title.length).toBeGreaterThan(0);
      expect(["光影", "形态", "纹理", "动效"]).toContain(effect.category);
      expect(effect.author.length).toBeGreaterThan(0);
      expect(effect.accentHex).toMatch(/^#[0-9a-f]{6}$/i);
      expect(effect.usageCount).toBeGreaterThan(0);
      expect(effect.featuredOrder).toBeGreaterThan(0);
      expect(effect.description.length).toBeGreaterThan(0);
      expect(effect.controls.length).toBeGreaterThan(0);
      for (const control of effect.controls) {
        expect(["range", "boolean", "select"]).toContain(control.type);
        if (control.type === "range") {
          expect(control.max).toBeGreaterThan(control.min);
          expect(control.default).toBeGreaterThanOrEqual(control.min);
          expect(control.default).toBeLessThanOrEqual(control.max);
        } else if (control.type === "select") {
          expect(control.options).toContain(control.default);
        }
      }
    }

    const curtain = getEffectById("darkroom-compare-curtain");
    expect(curtain).not.toBeNull();
    const handleControl = curtain?.controls.find((control) => control.id === "handleStyle");
    expect(handleControl).toMatchObject({
      type: "select",
      options: ["minimal", "lens"],
      default: "minimal",
    });

    const files = [
      ...collectFiles(path.join(RENDERER_ROOT, "components/effects")),
      ...collectFiles(path.join(RENDERER_ROOT, "components/explore")),
      ...collectFiles(path.join(RENDERER_ROOT, "components/lab")),
      ...collectFiles(path.join(RENDERER_ROOT, "components/studio")),
      path.join(RENDERER_ROOT, "lib/effect-registry.ts"),
      path.join(RENDERER_ROOT, "lib/quota-state.ts"),
      path.join(RENDERER_ROOT, "components/explore/ExploreView.tsx"),
      path.join(RENDERER_ROOT, "components/lab/EffectLabView.tsx"),
    ];
    const effectFileNames = fs.readdirSync(path.join(RENDERER_ROOT, "components/effects"));
    expect(effectFileNames.some((name) => name.includes(BANNED_FINALE))).toBe(false);
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      expect(content).not.toContain(BANNED_FINALE);
      expect(content).not.toContain(BANNED_PETALS);
      expect(content).not.toContain(BANNED_CODEX_ID);
      expect(content).not.toMatch(/山脉变身|山脉聚光/);
    }
  });

  it("defaults DarkroomCompareCurtain to the minimal handle and supports the lens dial", () => {
    const minimalHtml = renderToStaticMarkup(
      React.createElement(DarkroomCompareCurtain, { scrollProgress: 0.4 }),
    );
    expect(minimalHtml).toContain('data-handle-style="minimal"');
    expect(minimalHtml).not.toContain('data-handle-style="lens"');

    const lensHtml = renderToStaticMarkup(
      React.createElement(DarkroomCompareCurtain, { scrollProgress: 0.4, handleStyle: "lens" }),
    );
    expect(lensHtml).toContain('data-handle-style="lens"');
    expect(lensHtml).toContain("<svg");

    const defaults = getEffectDefaults("darkroom-compare-curtain");
    expect(defaults.handleStyle).toBe("minimal");
  });

  it("builds parameterized React snippets and AI prompts with optional vault accent and taste summary", () => {
    const reactSnippet = buildReactSnippet(
      "darkroom-compare-curtain",
      { scrollProgress: 0.72, handleStyle: "lens", magneticCenter: false },
      { vaultAccentHex: "#71cfb7" },
    );
    expect(reactSnippet).toContain(
      'import { DarkroomCompareCurtain } from "@/components/effects/DarkroomCompareCurtain"',
    );
    expect(reactSnippet).toContain('handleStyle="lens"');
    expect(reactSnippet).toContain("scrollProgress={0.72}");
    expect(reactSnippet).toContain("magneticCenter={false}");
    expect(reactSnippet).toContain('accentHex="#71cfb7"');
    expect(reactSnippet).not.toContain(BANNED_FINALE);

    const defaultSnippet = buildReactSnippet("darkroom-compare-curtain");
    expect(defaultSnippet).toContain('handleStyle="minimal"');
    expect(defaultSnippet).not.toContain("accentHex");

    const prompt = buildAiPrompt(
      "darkroom-compare-curtain",
      { handleStyle: "minimal", scrollProgress: 0.5 },
      { vaultAccentHex: "#71cfb7", tasteSummary: "薄荷绿 · 柔和对比 · 几何线条" },
    );
    expect(prompt).toContain("双相暗房对比光幕");
    expect(prompt).toContain("极简细柄 (minimal)");
    expect(prompt).toContain("#71cfb7");
    expect(prompt).toContain("薄荷绿 · 柔和对比 · 几何线条");
    expect(buildReactSnippet("optical-prism-card")).toContain("<OpticalPrismCard");
    expect(buildReactSnippet("magnetic-dock-pill")).toContain("进入暗房");
    expect(buildReactSnippet("chromatic-reveal-text")).toContain("收集微光，雕琢直觉。");
  });

  it("falls back to the local 5-effect seed pack and accepts a cloud extension pack", async () => {
    const seedResult = await fetchCommunityEffects({ endpoint: "" });
    expect(seedResult.source).toBe("seed");
    expect(seedResult.effects.map((effect) => effect.id)).toEqual(EXPECTED_IDS);
    expect(seedResult.effects.every((effect) => effect.source === "seed")).toBe(true);

    const failed = await fetchCommunityEffects({
      endpoint: "https://community.bower.example",
      fetcher: vi.fn(async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch,
    });
    expect(failed.source).toBe("seed");
    expect(failed.effects).toHaveLength(5);

    const fetcher = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        effects: [
          {
            id: "cloud-aurora-veil",
            title: "极光薄幕",
            category: "光影",
            author: "社区创作者",
            accentHex: "#9CD3FF",
            usageCount: 321,
            featuredOrder: 0,
            description: "云端扩展特效",
            controls: [],
          },
        ],
      }),
    })) as unknown as typeof fetch;
    const cloud = await fetchCommunityEffects({
      endpoint: "https://community.bower.example/",
      fetcher,
    });
    expect(fetcher).toHaveBeenCalledWith(
      "https://community.bower.example/v1/effects",
      expect.objectContaining({ method: "GET" }),
    );
    expect(cloud.source).toBe("cloud");
    expect(cloud.effects).toHaveLength(1);
    expect(cloud.effects[0]).toMatchObject({
      id: "cloud-aurora-veil",
      source: "cloud",
    });
  });
});

describe("Stage 5A real Supabase auth + atomic quota state", () => {
  it("stashes Guest copies losslessly and resumes them only after real login", () => {
    const state = createInitialQuotaState();
    const params = { handleStyle: "lens", scrollProgress: 0.63 };
    const gated = gateCopyRequest(state, {
      effectSlug: "darkroom-compare-curtain",
      copyKind: "react",
      content: "/** copied react snippet */",
      paramsSnapshot: params,
    });
    expect(gated.kind).toBe("login-required");
    if (gated.kind !== "login-required") throw new Error("expected login gate");
    expect(gated.pending).toEqual({
      actionId: expect.any(String),
      effectSlug: "darkroom-compare-curtain",
      copyKind: "react",
      sourceApp: "desktop",
      content: "/** copied react snippet */",
      paramsSnapshot: params,
    });
    expect(gated.state.pending).toEqual(gated.pending);
    params.handleStyle = "minimal";
    expect(gated.pending.paramsSnapshot.handleStyle).toBe("lens");

    const authed = quotaStateFromProfile(
      {
        id: "user-1",
        email: "maker@example.com",
        displayName: "Maker",
        tier: "free",
        freeCopyQuota: FREE_INITIAL_QUOTA,
        bonusQuota: 0,
      },
      { pending: gated.state.pending },
    );
    expect(authed.authenticated).toBe(true);
    expect(authed.mode).toBe("Free");
    expect(authed.quota).toBe(FREE_INITIAL_QUOTA);
    expect(authed.pending).toEqual(gated.pending);
  });

  it("executes consume_copy_quota once through a single-flight guard and updates remaining quota", async () => {
    const state = quotaStateFromProfile({
      id: "user-1",
      email: "maker@example.com",
      displayName: "Maker",
      tier: "free",
      freeCopyQuota: 2,
      bonusQuota: 0,
    });
    const pending = {
      actionId: "copy-action-effect-lab-unit",
      effectSlug: "darkroom-compare-curtain",
      copyKind: "prompt" as const,
      sourceApp: "desktop" as const,
      content: "AI prompt content",
      paramsSnapshot: { scrollProgress: 0.7 },
    };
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
        executeQuotaCopy(state, pending, { client: { rpc }, writeClipboard }),
      ),
      guard.run("resume", () =>
        executeQuotaCopy(state, pending, { client: { rpc }, writeClipboard }),
      ),
    ]);
    expect([first.ran, second.ran].filter(Boolean)).toHaveLength(1);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("consume_copy_quota", {
      p_effect_slug: "darkroom-compare-curtain",
      p_copy_kind: "prompt",
      p_source_app: "desktop",
    });
    expect(writeClipboard).toHaveBeenCalledWith("AI prompt content");
    const result = first.ran ? first.value : second.ran ? second.value : null;
    expect(result?.outcome).toBe("allowed");
    expect(result?.state.quota).toBe(1);
    expect(result?.state.pending).toBeNull();
    expect(result?.wroteClipboard).toBe(true);
  });

  it("lets Pro copy without deducting through the RPC response", async () => {
    const state = quotaStateFromProfile({
      id: "user-pro",
      email: "pro@example.com",
      displayName: "Pro Maker",
      tier: "pro",
      freeCopyQuota: 0,
      bonusQuota: 0,
    });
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
    const result = await executeQuotaCopy(
      state,
      {
        actionId: "copy-action-effect-lab-pro",
        effectSlug: "magnetic-dock-pill",
        copyKind: "react",
        sourceApp: "desktop",
        content: "pro react snippet",
        paramsSnapshot: { variant: "pearl" },
      },
      { client: { rpc }, writeClipboard: async () => true },
    );
    expect(result.outcome).toBe("allowed");
    expect(result.state.mode).toBe("Pro");
    expect(result.state.tier).toBe("pro");
    expect(result.wroteClipboard).toBe(true);
    expect(getQuotaBalanceCopy(result.state.mode, result.state.quota)).toBe("Pro · 不限次数");
  });

  it("blocks cloud copy while offline without calling the RPC or clipboard", async () => {
    const state = createInitialQuotaState({ mode: "Offline", offline: true });
    const rpc = vi.fn(async () => ({ data: null, error: null }));
    const writeClipboard = vi.fn(async () => true);
    const result = await executeQuotaCopy(
      state,
      {
        actionId: "copy-action-effect-lab-offline",
        effectSlug: "chromatic-reveal-text",
        copyKind: "react",
        sourceApp: "desktop",
        content: "text",
        paramsSnapshot: { text: "Bower NEXT" },
      },
      { client: { rpc }, writeClipboard, isOnline: () => false },
    );
    expect(result.outcome).toBe("error");
    expect(result.error?.kind).toBe("offline");
    expect(result.message).toBe(SUPABASE_OFFLINE_MESSAGE);
    expect(result.message).toBe("当前离线或无法连接账号服务，请联网后重试");
    expect(rpc).not.toHaveBeenCalled();
    expect(writeClipboard).not.toHaveBeenCalled();
    expect(result.state.quota).toBe(state.quota);
  });

  it("shares one real quota state between the shell capsule and Effect Lab dock", () => {
    const state = quotaStateFromProfile({
      id: "user-1",
      email: "maker@example.com",
      displayName: null,
      tier: "free",
      freeCopyQuota: 1,
      bonusQuota: 0,
    });
    expect(state.mode).toBe("Free");
    expect(state.quota).toBe(1);

    const shellHtml = renderToStaticMarkup(
      React.createElement(BowerNextShell, {
        view: "lab",
        account: {
          authenticated: true,
          planLabel: "Free",
          quotaRemaining: state.quota,
        },
      }),
    );
    expect(shellHtml).toContain("Free · 1 次");

    const labHtml = renderToStaticMarkup(
      React.createElement(EffectLabView, {
        effectId: "darkroom-compare-curtain",
        onBack: () => undefined,
        quotaState: state,
      }),
    );
    expect(labHtml).toContain("Free · 1 次");
    expect(labHtml).not.toContain("剩余 2 次");

    const appSrc = fs.readFileSync(path.join(RENDERER_ROOT, "App.tsx"), "utf8");
    expect(appSrc).toContain("quotaState={quotaState}");
    expect(appSrc).toContain("onRequestCopy={handleCopyRequest}");
    expect(appSrc).toContain("quotaRemaining: quotaState.quota");
    expect(appSrc).not.toContain("createQuotaMachine");
    expect(appSrc).not.toContain("window.localStorage");
  });

  it("renders the Effect Lab shell with sticky dock copy actions and real guest quota copy", () => {
    const html = renderToStaticMarkup(
      React.createElement(EffectLabView, {
        effectId: "darkroom-compare-curtain",
        onBack: () => undefined,
      }),
    );
    expect(html).toContain('data-testid="effect-lab-view"');
    expect(html).toContain('data-testid="effect-lab-dock"');
    expect(html).toContain("复制带参 AI Prompt");
    expect(html).toContain("复制带参 React");
    expect(html).toContain("登录后可用 2 次");
    expect(html).toContain("套用暗房主色");
    expect(html).toContain("handleStyle");
    expect(html).toContain("minimal");
    expect(html).toContain("lens");
  });
});
