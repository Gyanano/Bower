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
  completeLogin,
  createInitialQuotaState,
  createQuotaMachine,
  FREE_INITIAL_QUOTA,
  OFFLINE_BLOCKED_MESSAGE,
  type QuotaStorageLike,
  requestAction,
  setAccountMode,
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

function createMemoryStorage(): QuotaStorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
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

describe("Stage 2B quota state machine", () => {
  it("stashes Guest copies, restores params losslessly after login and deducts 2 -> 1 -> 0", () => {
    let state = createInitialQuotaState("Guest");
    expect(state.mode).toBe("Guest");
    const params = { handleStyle: "lens", scrollProgress: 0.63 };

    const blocked = requestAction(state, {
      effectId: "darkroom-compare-curtain",
      params,
      vaultAccentHex: "#71cfb7",
      action: "react",
    });
    expect(blocked.kind).toBe("login-required");
    if (blocked.kind !== "login-required") throw new Error("expected login gate");
    expect(blocked.stash).toEqual({
      effectId: "darkroom-compare-curtain",
      params,
      vaultAccentHex: "#71cfb7",
      action: "react",
    });
    expect(blocked.state.pending?.params).toEqual(params);
    params.handleStyle = "minimal";
    expect(blocked.state.pending?.params.handleStyle).toBe("lens");

    const login = completeLogin(blocked.state);
    expect(login.state.mode).toBe("Free");
    expect(login.state.quota).toBe(FREE_INITIAL_QUOTA);
    expect(login.restored).toMatchObject({
      effectId: "darkroom-compare-curtain",
      params: { handleStyle: "lens", scrollProgress: 0.63 },
      vaultAccentHex: "#71cfb7",
      action: "react",
    });

    state = login.state;
    const first = requestAction(state, login.restored ?? { effectId: "", params: {} });
    expect(first.kind).toBe("allowed");
    if (first.kind !== "allowed") throw new Error("expected first copy allowed");
    expect(first.deducted).toBe(true);
    expect(first.quotaAfter).toBe(1);
    expect(first.state.quota).toBe(1);
    state = first.state;

    // The same component repeated still deducts each real copy click.
    const second = requestAction(state, {
      effectId: "darkroom-compare-curtain",
      params: login.restored?.params ?? {},
      vaultAccentHex: "#71cfb7",
      action: "react",
    });
    expect(second.kind).toBe("allowed");
    if (second.kind !== "allowed") throw new Error("expected second copy allowed");
    expect(second.quotaAfter).toBe(0);
    expect(second.message).toContain("剩余 0 次");
    state = second.state;

    const exhausted = requestAction(state, {
      effectId: "darkroom-compare-curtain",
      params: { handleStyle: "lens" },
      vaultAccentHex: null,
      action: "prompt",
    });
    expect(exhausted.kind).toBe("quota-exhausted");
    if (exhausted.kind !== "quota-exhausted") throw new Error("expected quota exhausted");
    expect(exhausted.state.quota).toBe(0);
    expect(exhausted.state.mode).toBe("Free");
  });

  it("lets Pro copy without deducting and allows publish without copy deduction", () => {
    let state = createInitialQuotaState("Pro");
    for (let i = 0; i < 5; i += 1) {
      const result = requestAction(state, {
        effectId: "magnetic-dock-pill",
        params: { variant: "pearl" },
        action: i % 2 === 0 ? "react" : "prompt",
      });
      expect(result.kind).toBe("allowed");
      if (result.kind !== "allowed") throw new Error("expected pro allowed");
      expect(result.deducted).toBe(false);
      expect(result.message).toContain("Pro");
      state = result.state;
    }
    expect(state.quota).toBe(0);

    const freePublish = requestAction(createInitialQuotaState("Free"), {
      effectId: "optical-prism-card",
      params: {},
      action: "publish",
    });
    expect(freePublish.kind).toBe("allowed");
    if (freePublish.kind !== "allowed") throw new Error("expected publish allowed");
    expect(freePublish.deducted).toBe(false);
    expect(freePublish.state.quota).toBe(FREE_INITIAL_QUOTA);
  });

  it("blocks cloud actions while Offline with the exact user-facing notice", () => {
    const offline = setAccountMode(createInitialQuotaState("Free"), "Offline");
    const result = requestAction(offline, {
      effectId: "chromatic-reveal-text",
      params: { text: "Bower NEXT" },
      action: "react",
    });
    expect(result.kind).toBe("blocked-offline");
    if (result.kind !== "blocked-offline") throw new Error("expected offline block");
    expect(result.message).toBe(OFFLINE_BLOCKED_MESSAGE);
    expect(result.message).toBe("离线中 · 云端操作暂停，暗房仍可使用");
    expect(result.state).toBe(offline);
  });

  it("persists state through injected storage and restores quota on a fresh machine", () => {
    const storage = createMemoryStorage();
    const machine = createQuotaMachine({ storage, initialMode: "Free" });
    expect(machine.getState().quota).toBe(2);
    const first = machine.requestAction({
      effectId: "studio-light-beam",
      params: { intensity: 1.2 },
      action: "react",
    });
    expect(first.kind).toBe("allowed");
    expect(machine.getState().quota).toBe(1);
    expect(storage.data.size).toBe(1);

    const reloaded = createQuotaMachine({ storage });
    expect(reloaded.getState().mode).toBe("Free");
    expect(reloaded.getState().quota).toBe(1);

    const notifications: number[] = [];
    const unsubscribe = reloaded.subscribe((next) => notifications.push(next.quota));
    reloaded.requestAction({
      effectId: "studio-light-beam",
      params: { intensity: 1.5 },
      action: "prompt",
    });
    expect(reloaded.getState().quota).toBe(0);
    expect(notifications).toEqual([0]);
    unsubscribe();
  });

  it("never resets consumed Free quota across logout and local re-login, while reset() restores a fresh balance", () => {
    const storage = createMemoryStorage();
    const machine = createQuotaMachine({ storage, initialMode: "Guest" });

    // Guest -> local login claims the initial 2 copies, then consumes one (2 -> 1).
    const firstGate = machine.requestAction({
      effectId: "darkroom-compare-curtain",
      params: { scrollProgress: 0.63 },
      action: "prompt",
    });
    expect(firstGate.kind).toBe("login-required");
    machine.completeLogin();
    expect(machine.getState().mode).toBe("Free");
    expect(machine.getState().quota).toBe(2);
    const firstCopy = machine.requestAction({
      effectId: "darkroom-compare-curtain",
      params: { scrollProgress: 0.63 },
      action: "prompt",
    });
    expect(firstCopy.kind).toBe("allowed");
    expect(machine.getState().quota).toBe(1);

    // Logout -> local login must restore quota 1 rather than granting 2 again.
    machine.setAccountMode("Guest");
    expect(machine.getState().mode).toBe("Guest");
    const relogin = machine.completeLogin();
    expect(relogin.state.mode).toBe("Free");
    expect(relogin.state.quota).toBe(1);

    const secondCopy = machine.requestAction({
      effectId: "darkroom-compare-curtain",
      params: {},
      action: "react",
    });
    expect(secondCopy.kind).toBe("allowed");
    expect(machine.getState().quota).toBe(0);

    // Logout + re-login at 0 stays at 0, even after a fresh machine reload.
    machine.setAccountMode("Guest");
    machine.completeLogin();
    expect(machine.getState().quota).toBe(0);
    machine.setAccountMode("Guest");
    const reloaded = createQuotaMachine({ storage });
    expect(reloaded.getState().mode).toBe("Guest");
    reloaded.completeLogin();
    expect(reloaded.getState().mode).toBe("Free");
    expect(reloaded.getState().quota).toBe(0);

    // Explicit test reset helper still grants a clean Free balance.
    reloaded.reset("Free");
    expect(reloaded.getState().quota).toBe(FREE_INITIAL_QUOTA);
  });

  it("shares one quota state between the shell capsule and Effect Lab dock", () => {
    const machine = createQuotaMachine({ storage: null, initialMode: "Guest" });
    machine.completeLogin();
    machine.requestAction({
      effectId: "darkroom-compare-curtain",
      params: { scrollProgress: 0.5 },
      action: "react",
    });
    const state = machine.getState();
    expect(state.mode).toBe("Free");
    expect(state.quota).toBe(1);

    const shellHtml = renderToStaticMarkup(
      React.createElement(BowerNextShell, {
        view: "lab",
        account: {
          authenticated: true,
          planLabel: "Free",
          quotaUsed: 1,
          quotaLimit: 2,
          quotaRemaining: state.quota,
        },
      }),
    );
    expect(shellHtml).toContain("Free · 1 次");

    const labHtml = renderToStaticMarkup(
      React.createElement(EffectLabView, {
        effectId: "darkroom-compare-curtain",
        onBack: () => undefined,
        accountMode: state.mode,
        quotaMachine: machine,
        quotaState: state,
      }),
    );
    expect(labHtml).toContain("Free · 1 次");
    expect(labHtml).not.toContain("剩余 2 次");

    const appSrc = fs.readFileSync(path.join(RENDERER_ROOT, "App.tsx"), "utf8");
    expect(appSrc).toContain("quotaMachine={quotaMachine}");
    expect(appSrc).toContain("quotaState={quotaState}");
    expect(appSrc).toContain("quotaRemaining: quotaState.quota");
  });

  it("renders the Effect Lab shell with sticky dock copy actions and quota copy", () => {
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
