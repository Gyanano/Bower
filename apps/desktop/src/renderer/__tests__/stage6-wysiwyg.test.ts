import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EffectInstance } from "@/components/effects/EffectInstance";
import { ExploreView } from "@/components/explore/ExploreView";
import { EffectLabView } from "@/components/lab/EffectLabView";
import {
  buildAiPrompt,
  buildReactSnippet,
  getEffectDefaults,
  SEED_EFFECTS,
} from "@/lib/effect-registry";
import { createInitialQuotaState, FREE_INITIAL_QUOTA } from "@/lib/quota-state";

const RENDERER_ROOT = path.resolve(import.meta.dirname, "..");
const EFFECT_IDS = [
  "studio-light-beam",
  "darkroom-compare-curtain",
  "optical-prism-card",
  "magnetic-dock-pill",
  "chromatic-reveal-text",
] as const;

const BANNED_BRAND = [["Mountain", "ToLogoFinale"].join(""), ["codex", "-", "01"].join("")];
const WARM_TOKENS = [
  [0xff, 0xca, 0x79],
  [0xff, 0xcd, 0x81],
  [0xf5, 0xc9, 0x7b],
  [0xea, 0xb8, 0x66],
  [0xf8, 0xf5, 0xef],
  [0xff, 0xfd, 0xf9],
  [0xed, 0xea, 0xe4],
  [0xe4, 0xdf, 0xd7],
  [0x99, 0x51, 0x0d],
  [0x30, 0x24, 0x15],
  [0xff, 0xf3, 0xdd],
  [0x21, 0x16, 0x0a],
  [0x25, 0x18, 0x05],
].map((bytes) => `#${bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("")}`);

function expectNoBannedOrWarmTokens(value: string) {
  for (const banned of BANNED_BRAND) {
    expect(value).not.toContain(banned);
  }
  const lower = value.toLowerCase();
  for (const token of WARM_TOKENS) {
    expect(lower).not.toContain(token);
  }
  expect(lower).not.toMatch(/\b(?:bg|text|border)-(?:amber|yellow|orange)-\d/);
}

function stageMarkup(html: string, effectId: string): string {
  const marker = `data-effect-card="${effectId}"`;
  const start = html.indexOf(marker);
  expect(start).toBeGreaterThanOrEqual(0);
  const nextCard = html.indexOf("data-effect-card=", start + marker.length);
  return html.slice(start, nextCard === -1 ? undefined : nextCard);
}

describe("Stage 6 WYSIWYG effects parity", () => {
  it("renders 4 uniform #0e0e11 component stages and 1 full-bleed ambient StudioLightBeam in Explore", () => {
    const html = renderToStaticMarkup(
      React.createElement(ExploreView, { onOpenEffect: () => undefined }),
    );
    expect(html).toContain('data-testid="explore-view"');
    // Stage 4B seamless hero feathering stays intact.
    expect(html).toContain("linear-gradient(90deg, #0D0D11 0%");

    for (const id of EFFECT_IDS) {
      const card = stageMarkup(html, id);
      expect(card, id).toContain("pointer-events-none");
      expect(card, id).toContain("pointer-events:none");
      expect(card, id).toContain(`data-effect-instance="${id}"`);
      expect(card, id).toContain('data-effect-mode="gallery"');
    }

    for (const id of [
      "darkroom-compare-curtain",
      "optical-prism-card",
      "magnetic-dock-pill",
      "chromatic-reveal-text",
    ]) {
      const card = stageMarkup(html, id);
      expect(card, id).toContain('data-stage-kind="component"');
      expect(card, id).toContain("background:#0e0e11");
      expect(card, id).not.toContain("data-full-bleed");
    }

    const ambientCard = stageMarkup(html, "studio-light-beam");
    expect(ambientCard).toContain('data-stage-kind="ambient"');
    expect(ambientCard).toContain('data-full-bleed="true"');
    expect(ambientCard).toContain("background:#09090b");
    expect(ambientCard).toContain('class="fx-beam"');
    expect(ambientCard).toContain('class="fx-orb"');

    // Each shared effect receives the explicit gallery mode.
    expect(html).toContain('class="fx-curtain-print"');
    expect(html).toContain('data-mode="gallery"');
    expect(html).toContain('class="fx-prism-print h-full w-full"');
    expect(html).toContain('class="fx-dock-print h-full w-full"');
    expect(html).toContain('data-material="pearl"');
    expect(html).toContain("进入暗房");
    expect(html).toContain('class="fx-type-print h-full w-full"');
    expect(html).toContain("收集微光，雕琢直觉。");
  });

  it("renders EffectLabView with an interactive WYSIWYG stage and live controls", () => {
    const quotaState = createInitialQuotaState({
      authenticated: true,
      mode: "Free",
      quota: FREE_INITIAL_QUOTA,
      email: "maker@example.com",
      displayName: "Maker",
    });
    const curtainHtml = renderToStaticMarkup(
      React.createElement(EffectLabView, {
        effectId: "darkroom-compare-curtain",
        quotaState,
        onBack: () => undefined,
      }),
    );
    expect(curtainHtml).toContain('data-testid="effect-lab-monitor"');
    expect(curtainHtml).toContain('data-stage-kind="component"');
    expect(curtainHtml).toContain("background:#0e0e11");
    expect(curtainHtml).toContain('data-effect-mode="interactive"');
    expect(curtainHtml).toContain('data-testid="effect-lab-dock"');
    expect(curtainHtml).toContain("Free · 2 次");
    expect(curtainHtml).toContain("handleStyle");
    expect(curtainHtml).toContain("darkContent");
    expect(curtainHtml).toContain("lightContent");
    expect(curtainHtml).toContain("Landscape");
    expect(curtainHtml).toContain('data-handle-style="minimal"');
    expect(curtainHtml).toContain('role="slider"');
    expect(curtainHtml).toContain('tabindex="0"');
    expect(curtainHtml).not.toMatch(
      /data-effect-instance="darkroom-compare-curtain"[^>]*pointer-events:none/,
    );

    const prismGallery = renderToStaticMarkup(
      React.createElement(EffectInstance, { effectId: "optical-prism-card", mode: "gallery" }),
    );
    const prismLab = renderToStaticMarkup(
      React.createElement(EffectInstance, { effectId: "optical-prism-card", mode: "interactive" }),
    );
    for (const html of [prismGallery, prismLab]) {
      expect(html).toContain('class="fx-prism-object"');
      expect(html).toContain('class="fx-prism-rim"');
      expect(html).toContain('class="fx-prism-face">Bower</div>');
      expect(html).toContain("--radius:15px");
    }
    expect(prismGallery).toContain('data-mode="gallery"');
    expect(prismGallery).toContain("pointer-events:none");
    expect(prismLab).toContain('data-mode="interactive"');
    expect(prismLab).not.toContain("pointer-events:none");

    const beamLab = renderToStaticMarkup(
      React.createElement(EffectLabView, {
        effectId: "studio-light-beam",
        quotaState,
        onBack: () => undefined,
      }),
    );
    expect(beamLab).toContain('data-stage-kind="ambient"');
    expect(beamLab).toContain("background:#09090b");
    expect(beamLab).toContain('class="fx-beam"');
    expect(beamLab).toContain('class="fx-orb"');
    expect(beamLab).toContain('data-effect-mode="interactive"');

    const labSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/lab/EffectLabView.tsx"),
      "utf8",
    );
    expect(labSrc).toContain('mode="interactive"');
    expect(labSrc).toContain("onParamChange={updateParamById}");
    expect(labSrc).toContain("sticky bottom-0");

    const exploreSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/explore/ExploreView.tsx"),
      "utf8",
    );
    expect(exploreSrc).toContain('mode="gallery"');
    expect(exploreSrc).toContain("data-stage-kind={stageKind}");
    expect(exploreSrc).toContain("#0e0e11");
    expect(exploreSrc).toContain("onClick={() => onOpenEffect(effect.id)}");
    expectNoBannedOrWarmTokens(exploreSrc);
    expectNoBannedOrWarmTokens(labSrc);
  });

  it("keeps gallery components pointer-passive and gates interactive listeners behind mode", () => {
    const galleryCurtain = renderToStaticMarkup(
      React.createElement(EffectInstance, {
        effectId: "darkroom-compare-curtain",
        mode: "gallery",
      }),
    );
    const interactiveCurtain = renderToStaticMarkup(
      React.createElement(EffectInstance, {
        effectId: "darkroom-compare-curtain",
        mode: "interactive",
      }),
    );
    expect(galleryCurtain).toContain('data-effect-mode="gallery"');
    expect(galleryCurtain).toContain("pointer-events:none");
    expect(galleryCurtain).toContain('tabindex="-1"');
    expect(interactiveCurtain).toContain('data-effect-mode="interactive"');
    expect(interactiveCurtain).toContain('tabindex="0"');
    expect(interactiveCurtain).not.toContain("pointer-events:none");

    for (const id of EFFECT_IDS) {
      const gallery = renderToStaticMarkup(
        React.createElement(EffectInstance, { effectId: id, mode: "gallery" }),
      );
      expect(gallery, id).toContain("pointer-events:none");
      expect(gallery, id).toContain('data-effect-mode="gallery"');
      expect(gallery, id).toContain('data-mode="gallery"');
    }

    const dockSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/effects/MagneticDockPill.tsx"),
      "utf8",
    );
    expect(dockSrc).toContain("Gallery mode adds zero listeners");
    expect(dockSrc).toMatch(/if \(!interactive \|\| locked \|\| reduced/);
    expect(dockSrc).toContain('addEventListener("pointermove", follow)');

    const typeSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/effects/ChromaticRevealText.tsx"),
      "utf8",
    );
    expect(typeSrc).toContain("if (interactive) {");
    expect(typeSrc).toContain('root.addEventListener("pointermove", handlePointerMove)');

    const beamSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/effects/StudioLightBeam.tsx"),
      "utf8",
    );
    expect(beamSrc).toContain('const pointerEnabled = mode === "interactive" && interactive');
    expect(beamSrc).toContain("if (input) {");
  });

  it("aligns registry defaults and WYSIWYG classes with bower-web 7790000", () => {
    const beamDefaults = getEffectDefaults("studio-light-beam");
    expect(beamDefaults.beamAngle).toBe(0);
    expect(beamDefaults.tint).toBe("alabaster");

    const curtainDefaults = getEffectDefaults("darkroom-compare-curtain");
    expect(curtainDefaults.scrollProgress).toBe(0.5);
    expect(curtainDefaults.handleStyle).toBe("minimal");
    expect(curtainDefaults.darkContent).toBe("Landscape");
    expect(curtainDefaults.lightContent).toBe("Landscape");

    const prismDefaults = getEffectDefaults("optical-prism-card");
    expect(prismDefaults.aiActive).toBe(true);
    expect(prismDefaults.radius).toBe(15);

    const dockDefaults = getEffectDefaults("magnetic-dock-pill");
    expect(dockDefaults.variant).toBe("pearl");
    expect(dockDefaults.size).toBe("md");

    const typeDefaults = getEffectDefaults("chromatic-reveal-text");
    expect(typeDefaults.text).toBe("收集微光，雕琢直觉。");
    expect(typeDefaults.dispersion).toBe(0.75);

    expect(SEED_EFFECTS.map((effect) => effect.id)).toEqual([...EFFECT_IDS]);

    const globalsCss = fs.readFileSync(path.join(RENDERER_ROOT, "styles/globals.css"), "utf8");
    for (const selector of [
      ".fx-curtain-mat",
      ".fx-curtain-print",
      ".fx-prism-print",
      ".fx-prism-object",
      ".fx-prism-face",
      ".fx-dock-print",
      ".fx-pill",
      ".fx-type-print",
      ".fx-type-line",
      ".fx-type-unit",
      ".fx-beam",
      ".fx-orb",
    ]) {
      expect(globalsCss, selector).toContain(selector);
    }
  });

  it("builds WYSIWYG React snippets and AI prompts with live params and zero banned/warm tokens", () => {
    const cases: Array<{
      id: (typeof EFFECT_IDS)[number];
      params: Record<string, string | number | boolean>;
      snippetChecks: string[];
      promptChecks: string[];
    }> = [
      {
        id: "studio-light-beam",
        params: { intensity: 0.56, beamWidth: 0.56, beamAngle: 14, tint: "daylight" },
        snippetChecks: [
          "<StudioLightBeam",
          'mode="interactive"',
          "intensity={0.56}",
          "beamWidth={0.56}",
          "beamAngle={14}",
          'tint="daylight"',
          'className="fx-orb"',
          'background: "#09090b"',
          ".fx-beam / .fx-orb",
        ],
        promptChecks: [
          "#09090b",
          "WebGL2",
          "IntersectionObserver",
          "prefers-reduced-motion",
          "光束强度（intensity）：0.56×",
        ],
      },
      {
        id: "darkroom-compare-curtain",
        params: { scrollProgress: 0.72, handleStyle: "lens", magneticCenter: false },
        snippetChecks: [
          'import { DarkroomCompareCurtain } from "@/components/effects/DarkroomCompareCurtain"',
          'mode="interactive"',
          "scrollProgress={0.72}",
          'handleStyle="lens"',
          "magneticCenter={false}",
          'darkContent="Landscape"',
          'background: "#0e0e11"',
          ".fx-curtain-mat / .fx-curtain-print",
        ],
        promptChecks: [
          "#0e0e11",
          "光学拨盘 (lens)",
          "IntersectionObserver",
          "pointer-events",
          "scrollProgress",
        ],
      },
      {
        id: "optical-prism-card",
        params: { aiActive: false, prismArcDeg: 112, radius: 18 },
        snippetChecks: [
          "<OpticalPrismCard",
          "aiActive={false}",
          "prismArcDeg={112}",
          "radius={18}",
          'background: "#0e0e11"',
          ".fx-prism-print / .fx-prism-object / .fx-prism-face",
        ],
        promptChecks: [
          "黑曜石棱镜卡",
          "#0e0e11",
          "conic-gradient",
          "AI 棱镜激活态（aiActive）：关",
          "棱镜弧宽（prismArcDeg）：112°",
          "卡片圆角（radius）：18px",
        ],
      },
      {
        id: "magnetic-dock-pill",
        params: { variant: "glass", filamentSpeedSec: 3.6, loading: true },
        snippetChecks: [
          "<MagneticDockPill",
          'variant="glass"',
          "filamentSpeedSec={3.6}",
          "loading={true}",
          'label="进入暗房"',
          'background: "#0e0e11"',
          ".fx-dock-print / .fx-pill",
        ],
        promptChecks: [
          "珍珠磁吸胶囊",
          "#0e0e11",
          "conic-gradient",
          "表面材质（variant）：烟熏玻璃 (glass)",
          "光丝巡航周期（filamentSpeedSec）：3.6s",
          "加载脉冲态（loading）：开",
        ],
      },
      {
        id: "chromatic-reveal-text",
        params: { text: "Bower NEXT", dispersion: 1.1, sheen: "loop" },
        snippetChecks: [
          "<ChromaticRevealText",
          'text="Bower NEXT"',
          "dispersion={1.1}",
          'sheen="loop"',
          'background: "#0e0e11"',
          ".fx-type-print / .fx-type-line / .fx-type-unit",
        ],
        promptChecks: [
          "双色字缘显影",
          "#0e0e11",
          "Baskerville",
          "显影文本（text）：Bower NEXT",
          "速度色散（dispersion）：1.10px",
          "银光扫掠策略（sheen）：循环 (loop)",
        ],
      },
    ];

    for (const item of cases) {
      const snippet = buildReactSnippet(item.id, item.params, { vaultAccentHex: "#71cfb7" });
      expect(snippet, item.id).toContain('accentHex="#71cfb7"');
      expect(snippet, item.id).toContain("'use client';");
      for (const check of item.snippetChecks) {
        expect(snippet, `${item.id} snippet missing ${check}`).toContain(check);
      }
      expectNoBannedOrWarmTokens(snippet);

      const prompt = buildAiPrompt(item.id, item.params, {
        vaultAccentHex: "#71cfb7",
        tasteSummary: "薄荷绿 · 柔和对比 · 几何线条",
      });
      expect(prompt, item.id).toContain("#71cfb7");
      expect(prompt, item.id).toContain("薄荷绿 · 柔和对比 · 几何线条");
      expect(prompt, item.id).toContain("IntersectionObserver");
      expect(prompt, item.id).toContain("pointer-events: none");
      for (const check of item.promptChecks) {
        expect(prompt, `${item.id} prompt missing ${check}`).toContain(check);
      }
      expectNoBannedOrWarmTokens(prompt);
    }

    const defaultSnippet = buildReactSnippet("darkroom-compare-curtain");
    expect(defaultSnippet).toContain('handleStyle="minimal"');
    expect(defaultSnippet).not.toContain("accentHex");
    expect(buildReactSnippet("chromatic-reveal-text")).toContain("收集微光，雕琢直觉。");
  });
});
