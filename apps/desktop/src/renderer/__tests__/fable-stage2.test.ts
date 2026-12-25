import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { FableEffectInstance } from "@/components/effects/fable/FableEffectInstance";
import { FABLE_EFFECT_COMPONENTS } from "@/components/effects/fable/fable-effect-components";
import {
  applyFableParamsToSource,
  buildFableAiPrompt,
  extractFableSignature,
  formatFableParamValue,
} from "@/components/effects/fable/fable-effect-copy";
import {
  FableCommandPalette,
  type FablePaletteAsset,
  type FablePaletteCommand,
} from "@/components/fable/FableCommandPalette";
import {
  FableEffectsPage,
  GALLERY_BATCH_SIZE,
  nextGalleryBatchCount,
} from "@/components/fable/FableEffectsPage";
import { FableQuotaDialog } from "@/components/fable/FableQuotaDialog";
import { FABLE_EFFECT_SOURCES } from "@/components/fable/fable-effect-sources";
import {
  FABLE_EFFECT_CATEGORIES,
  FABLE_EFFECT_COUNT,
  FABLE_EFFECT_DEMOS,
  FABLE_EFFECTS,
  FABLE_TRY_IT,
  getFableEffect,
  resolveFableCategoryName,
  resolveFableEffectHint,
  resolveFableEffectName,
  resolveFableParamLabel,
} from "@/components/fable/fable-effects";
import { fuzzyMatch, fuzzyMatchFields, fuzzyScore } from "@/components/fable/fable-fuzzy";
import { Scale } from "@/components/fable/fable-ui";
import { AuthDialog } from "@/components/lab/QuotaDialogs";
import {
  applyLocalPaidEntitlement,
  createInitialQuotaState,
  describeQuotaWallet,
  executeQuotaCopy,
  gateCopyRequest,
  getQuotaCostCopy,
  PUBLISH_QUOTA_RULES,
  quotaStateFromProfile,
  quotaWallet,
  type SupabaseRpcLike,
} from "@/lib/quota-state";

const RENDERER_ROOT = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(RENDERER_ROOT, "../../../..");

const EXPECTED_EFFECT_IDS = [
  "magnetic",
  "loupe",
  "weight",
  "shutter",
  "tabs",
  "tilt",
  "odometer",
  "menu",
  "hold",
  "ripple",
  "lines",
  "dock",
  "tickring",
  "foldcard",
  "submit",
  "tickslider",
  "dotphase",
  "toasts",
  "decode",
  "undo-seam",
  "span-measure",
];

const NEW_EFFECT_IDS = ["undo-seam", "span-measure"] as const;
const LOCALES = ["zh", "en", "ja"] as const;

const NEW_EFFECT_EXPECTED = {
  "undo-seam": {
    name: "撤销缝",
    names: { zh: "撤销缝", en: "Undo Seam", ja: "元に戻せる継ぎ目" },
    hint: {
      zh: "移除一行，趁横线没收完点撤销",
      en: "Remove a row, then undo it before the line runs out",
      ja: "行を外し、線が縮みきる前に元に戻す",
    },
    category: "feedback",
    origin: "motion",
    pick: false,
    artboard: { width: 400, height: 270, background: "#121315" },
    params: [
      {
        key: "wait",
        label: "撤销时限",
        labelI18n: { zh: "撤销时限", en: "Time to undo", ja: "取り消せる時間" },
        description: {
          zh: "移除一行后，有多久可以撤销。调大后，「撤销」左边的横线收得更慢。指针停在「撤销」上时，横线停住不动。",
          en: "How long you can undo after removing a row. Higher shrinks the line beside Undo more slowly. Pointing at Undo pauses it.",
          ja: "行を外したあと、元に戻せる時間。大きくすると、「元に戻す」の左の線がゆっくり縮みます。「元に戻す」にポインターを置いている間、線は止まります。",
        },
        min: 2,
        max: 10,
        step: 0.5,
        value: 5,
        unit: "s",
      },
      {
        key: "seam",
        label: "缝的高度",
        labelI18n: { zh: "缝的高度", en: "Seam height", ja: "継ぎ目の高さ" },
        description: {
          zh: "移除一行后，留下的缝有多高。调大后，缝接近一整行的高度。调小后，缝更窄，下面的行更靠上。",
          en: "How tall the seam left by a removed row is. Higher is nearly a full row. Lower is thinner, so the rows below sit higher.",
          ja: "行を外したあとに残る継ぎ目の高さ。大きくすると、ほぼ1行分になります。小さくすると細くなり、下の行が上に寄ります。",
        },
        min: 24,
        max: 42,
        step: 1,
        value: 28,
        unit: "px",
      },
      {
        key: "close",
        label: "合拢时长",
        labelI18n: { zh: "合拢时长", en: "Closing time", ja: "閉じる時間" },
        description: {
          zh: "缝合拢用多久，移除和撤销时的移动也一样。调大后，动得更慢。调小后，动得更快。",
          en: "How long the seam takes to close. Removing and undoing move at the same pace. Higher is slower, lower is faster.",
          ja: "継ぎ目が閉じるまでの時間。外すときと元に戻すときの動きも同じです。大きくするとゆっくり、小さくすると素早く動きます。",
        },
        min: 160,
        max: 900,
        step: 20,
        value: 420,
        unit: "ms",
      },
    ],
    presets: [
      {
        id: "brisk",
        label: { zh: "利落", en: "Brisk", ja: "きびきび" },
        values: { wait: 3, seam: 24, close: 260 },
      },
      {
        id: "lenient",
        label: { zh: "宽裕", en: "Lenient", ja: "余裕あり" },
        values: { wait: 9, seam: 32, close: 560 },
      },
    ],
    demo: [
      ["wait", 600],
      ["click", "li:nth-child(2) button"],
      ["wait", 1700],
      ["click", "li:nth-child(2) > div:last-child button"],
      ["wait", 900],
      ["click", "li:nth-child(3) button"],
      ["wait", 1500],
      ["click", "li:nth-child(3) > div:last-child button"],
      ["wait", 900],
    ],
  },
  "span-measure": {
    name: "区间量尺",
    names: { zh: "区间量尺", en: "Span Measure", ja: "区間メジャー" },
    hint: {
      zh: "在折线上按住拖动，单击还原",
      en: "Press and drag on the line, click to reset",
      ja: "折れ線の上をドラッグ、クリックで全期間に戻す",
    },
    category: "number",
    origin: "motion",
    pick: false,
    artboard: { width: 400, height: 270, background: "#121315" },
    params: [
      {
        key: "step",
        label: "取样间隔",
        labelI18n: { zh: "取样间隔", en: "Snap interval", ja: "目盛りの間隔" },
        description: {
          zh: "拖动时，被拖的圆点一次跳几天。调大后，每次跳得更远。调到 1，圆点可以停在任何一天。",
          en: "How many days an end dot jumps at a time as you drag. Higher makes bigger jumps. At 1 it can stop on any day.",
          ja: "ドラッグするとき、動かしている丸が一度に何日分動くか。大きくすると、大きく飛びます。1 ではどの日にも止められます。",
        },
        min: 1,
        max: 14,
        step: 1,
        value: 1,
        unit: "",
      },
      {
        key: "glide",
        label: "跟随时长",
        labelI18n: { zh: "跟随时长", en: "Follow time", ja: "追従時間" },
        description: {
          zh: "拖动时，图上的亮线和两端圆点追上指针用多久。调大后，它们拖在指针后面。调到 0，它们立刻到位。上方的数字不会变慢。",
          en: "As you drag, how long the bright line and end dots take to catch up. Higher lags more, 0 is instant. Numbers never lag.",
          ja: "ドラッグするとき、明るい線と両端の丸がポインターに追いつくまでの時間。大きくすると遅れてついてきます。0 ではすぐに動きます。上の数字は遅れません。",
        },
        min: 0,
        max: 500,
        step: 10,
        value: 120,
        unit: "ms",
      },
      {
        key: "dim",
        label: "区间外浓度",
        labelI18n: { zh: "区间外浓度", en: "Ink outside the span", ja: "区間外の濃さ" },
        description: {
          zh: "没选中的那段折线有多明显。调大后更清楚，调小后更淡。选中整条线时看不出差别。",
          en: "How visible the line is outside the selected span. Higher is clearer, lower is fainter. No effect when all is selected.",
          ja: "選んでいない部分の折れ線の濃さ。大きくするとはっきり、小さくすると薄くなります。全体を選んでいるときは違いが見えません。",
        },
        min: 12,
        max: 70,
        step: 2,
        value: 34,
        unit: "%",
      },
      {
        key: "stroke",
        label: "线宽",
        labelI18n: { zh: "线宽", en: "Line weight", ja: "線の太さ" },
        description: {
          zh: "折线有多粗。调大后更粗，没选中的那段也跟着变粗。",
          en: "How thick the line is. Higher is thicker, including the part outside the span you select.",
          ja: "折れ線の太さ。大きくすると太くなり、選んでいない部分も一緒に太くなります。",
        },
        min: 1,
        max: 4,
        step: 0.25,
        value: 2,
        unit: "px",
      },
    ],
    presets: [
      {
        id: "weekly",
        label: { zh: "按周", en: "Weekly", ja: "週単位" },
        values: { step: 7, glide: 220 },
      },
      {
        id: "fine",
        label: { zh: "细线", en: "Hairline", ja: "細線" },
        values: { stroke: 1.25, dim: 26, glide: 80 },
      },
    ],
    demo: [
      ["wait", 600],
      ["move", 0.2, 0.7, 0],
      ["down"],
      ["move", 0.56, 0.7, 1200],
      ["move", 0.8, 0.62, 1000],
      ["up"],
      ["wait", 900],
      ["move", 0.62, 0.7, 500],
      ["down"],
      ["move", 0.36, 0.7, 900],
      ["up"],
      ["wait", 900],
      ["down"],
      ["up"],
      ["wait", 900],
    ],
  },
} as const;

const freeState = () =>
  quotaStateFromProfile({
    id: "user-1",
    email: "maker@example.com",
    displayName: "Maker",
    tier: "free",
    freeCopyQuota: 2,
    bonusQuota: 0,
  });

async function recordFableDemo(id: string): Promise<unknown[][]> {
  const script = FABLE_EFFECT_DEMOS[id];
  if (!script) throw new Error(`missing demo script: ${id}`);
  const steps: unknown[][] = [];
  await script({
    wait: async (ms) => {
      steps.push(["wait", ms]);
    },
    move: async (u, v, ms = 0, ease) => {
      steps.push(ease ? ["move", u, v, ms, ease] : ["move", u, v, ms]);
    },
    click: (selector) => {
      steps.push(selector === undefined ? ["click"] : ["click", selector]);
    },
    down: () => {
      steps.push(["down"]);
    },
    up: () => {
      steps.push(["up"]);
    },
    enter: () => {
      steps.push(["enter"]);
    },
    leave: () => {
      steps.push(["leave"]);
    },
  });
  return steps;
}

describe("Fable 5.2 Stage 2 effects library", () => {
  it("ships 21 real ported components with Bower attribution, params, demos, and raw sources", () => {
    expect(FABLE_EFFECT_COUNT).toBe(21);
    expect(FABLE_EFFECT_COUNT).toBe(FABLE_EFFECTS.length);
    expect(FABLE_EFFECTS.map((effect) => effect.id)).toEqual(EXPECTED_EFFECT_IDS);
    expect(FABLE_EFFECTS).toHaveLength(EXPECTED_EFFECT_IDS.length);
    expect(Object.keys(FABLE_EFFECT_COMPONENTS).sort()).toEqual([...EXPECTED_EFFECT_IDS].sort());
    expect(Object.keys(FABLE_EFFECT_SOURCES).sort()).toEqual([...EXPECTED_EFFECT_IDS].sort());
    expect(Object.keys(FABLE_EFFECT_DEMOS).sort()).toEqual(
      EXPECTED_EFFECT_IDS.filter((id) => id !== "dotphase").sort(),
    );
    expect(FABLE_EFFECTS.filter((effect) => effect.pick)).toHaveLength(4);
    expect(FABLE_EFFECT_CATEGORIES).toHaveLength(8);
    for (const effect of FABLE_EFFECTS) {
      expect(effect.name.length).toBeGreaterThan(0);
      expect(effect.by).toBe("Bower");
      expect(effect.params.length).toBeGreaterThan(0);
      expect(effect.params.every((param) => param.max > param.min && param.label.length > 0)).toBe(
        true,
      );
      expect(FABLE_EFFECT_SOURCES[effect.id]).toMatch(/export default (function|[A-Za-z_$][\w$]*)/);
      expect(FABLE_TRY_IT[effect.id]?.length ?? 0).toBeGreaterThan(0);
      expect(resolveFableCategoryName(effect.cat).length).toBeGreaterThan(0);
    }
    // No prototype fake author handles or savings copy leak into the real catalog.
    const serialized = JSON.stringify(FABLE_EFFECTS);
    for (const fakeHandle of [
      "halfpixel",
      "z_index",
      "kerning_off",
      "easeoutquint",
      "subgrid",
      "notch",
    ]) {
      expect(serialized).not.toContain(fakeHandle);
    }
    expect(getFableEffect("tilt")?.name).toBe("倾斜登机牌");
    expect(getFableEffect("undo-seam")?.name).toBe("撤销缝");
    expect(getFableEffect("span-measure")?.name).toBe("区间量尺");
    expect(getFableEffect("missing")).toBeNull();
  });

  it("aligns undo-seam and span-measure with bower-web@125d5b0 copy, params, presets, and demos", async () => {
    for (const id of NEW_EFFECT_IDS) {
      const effect = getFableEffect(id);
      const expected = NEW_EFFECT_EXPECTED[id];
      expect(effect, id).not.toBeNull();
      if (!effect) continue;
      expect(effect.by).toBe("Bower");
      expect(effect.name).toBe(expected.name);
      expect(effect.nameI18n).toEqual(expected.names);
      expect(effect.hintI18n).toEqual(expected.hint);
      expect(effect.cat).toBe(expected.category);
      expect(effect.origin).toBe(expected.origin);
      expect(effect.pick).toBe(expected.pick);
      expect(effect.artboard).toEqual(expected.artboard);
      expect(FABLE_TRY_IT[id]).toBe(expected.hint.zh);
      for (const locale of LOCALES) {
        expect(resolveFableEffectName(effect, locale)).toBe(expected.names[locale]);
        expect(resolveFableEffectHint(effect, locale)).toBe(expected.hint[locale]);
      }
      expect(
        effect.params.map(
          ({ key, label, labelI18n, description, min, max, step, value, unit }) => ({
            key,
            label,
            labelI18n,
            description,
            min,
            max,
            step,
            value,
            unit,
          }),
        ),
      ).toEqual(expected.params);
      for (const param of effect.params) {
        for (const locale of LOCALES) {
          expect(
            param.labelI18n?.[locale].length ?? 0,
            `${id}.${param.key}.${locale}`,
          ).toBeGreaterThan(0);
          const text = param.description?.[locale] ?? "";
          expect(text.length, `${id}.${param.key}.description.${locale}`).toBeGreaterThan(0);
          expect([...text].length, `${id}.${param.key}.description.${locale}`).toBeLessThanOrEqual(
            120,
          );
          expect(resolveFableParamLabel(param, locale)).toBe(param.labelI18n?.[locale]);
        }
      }
      expect(effect.presets).toEqual(expected.presets);
      for (const preset of effect.presets ?? []) {
        for (const locale of LOCALES) {
          expect(preset.label[locale].length, `${id}.${preset.id}.${locale}`).toBeGreaterThan(0);
        }
        for (const [key, value] of Object.entries(preset.values)) {
          const param = effect.params.find((entry) => entry.key === key);
          expect(param, `${id}.${preset.id}.${key}`).toBeDefined();
          if (!param) continue;
          expect(value).toBeGreaterThanOrEqual(param.min);
          expect(value).toBeLessThanOrEqual(param.max);
        }
      }
      expect(await recordFableDemo(id)).toEqual(expected.demo);
    }
  });

  it("keeps ids, localized names, components, and sources unique across the catalog", () => {
    expect(new Set(FABLE_EFFECTS.map((effect) => effect.id)).size).toBe(FABLE_EFFECT_COUNT);
    for (const locale of LOCALES) {
      const names = FABLE_EFFECTS.map((effect) => resolveFableEffectName(effect, locale));
      expect(
        names.every((name) => name.length > 0),
        locale,
      ).toBe(true);
      expect(new Set(names).size, locale).toBe(FABLE_EFFECT_COUNT);
    }
    expect(
      new Set(Object.values(FABLE_EFFECT_SOURCES).map((source) => source.replace(/\r\n/g, "\n")))
        .size,
    ).toBe(FABLE_EFFECT_COUNT);
    for (const source of Object.values(FABLE_EFFECT_SOURCES)) {
      expect(source).not.toMatch(/\bimport\s*\(/);
    }
    expect(new Set(Object.keys(FABLE_EFFECT_COMPONENTS)).size).toBe(FABLE_EFFECT_COUNT);
  });

  it("does not auto-demo dotphase or register immediate-resolve demo scripts", () => {
    // dotphase plays via its own CSS animation; it must not install a no-op demo handler
    // that would spin DemoDriver.loop as a microtask busy loop.
    expect(FABLE_EFFECT_DEMOS.dotphase).toBeUndefined();
    expect(Object.keys(FABLE_EFFECT_DEMOS).sort()).toEqual(
      EXPECTED_EFFECT_IDS.filter((id) => id !== "dotphase").sort(),
    );
    for (const [id, script] of Object.entries(FABLE_EFFECT_DEMOS)) {
      const source = script.toString();
      expect(source, id).not.toMatch(/=>\s*\{\s*(void\s+\w+\s*;?\s*)?\}/);
      expect(source, id).toMatch(/await\s+d\.(wait|move)\(/);
    }
    const driverSource = fs.readFileSync(
      path.join(RENDERER_ROOT, "components", "effects", "fable", "FableEffectInstance.tsx"),
      "utf8",
    );
    expect(driverSource).toContain("const started = performance.now();");
    expect(driverSource).toContain("performance.now() - started < 40");
    expect(driverSource).toContain("await this.wait(120);");
  });

  it("renders all 21 real effect components inside the preview wrapper in gallery mode", () => {
    for (const effect of FABLE_EFFECTS) {
      const html = renderToStaticMarkup(
        React.createElement(FableEffectInstance, {
          effectId: effect.id,
          width: 244,
          height: 166,
          mode: "gallery",
        }),
      );
      expect(html, effect.id).toContain('class="fxbox is-demo"');
      expect(html, effect.id).toContain(`data-fable-effect="${effect.id}"`);
      expect(html, effect.id).toContain('data-fable-effect-mode="gallery"');
      expect(html, effect.id).toContain("fxbox__scale");
      expect(html, effect.id).toContain("inert");
    }
    const interactive = renderToStaticMarkup(
      React.createElement(FableEffectInstance, {
        effectId: "tilt",
        width: 400,
        height: 300,
        mode: "interactive",
        demo: false,
      }),
    );
    expect(interactive).toContain('data-fable-effect-mode="interactive"');
    expect(interactive).not.toContain("is-demo");
    expect(interactive).not.toContain("inert");
    expect(interactive).toContain("CTU AKL");
  });

  it("bakes current params into the real source, extracts the signature, and builds AI prompts", () => {
    const effect = getFableEffect("tilt");
    if (!effect) throw new Error("tilt missing");
    const params = { angle: 22, depth: 46, settle: 900 };
    const source = applyFableParamsToSource("tilt", effect, params);
    expect(source).toContain("angle = 22,");
    expect(source).toContain("depth = 46,");
    expect(source).toContain("settle = 900,");
    expect(source).not.toContain("angle = 16,");
    expect(source).toContain("export default function TiltCard");
    const signature = extractFableSignature(source);
    expect(signature).toContain("function TiltCard({");
    expect(signature).toContain("angle = 22,");
    expect(signature).not.toContain("export default");
    const prompt = buildFableAiPrompt(effect, params, source);
    expect(prompt).toContain("倾斜登机牌");
    expect(prompt).toContain("最大倾角（angle）：22°");
    expect(prompt).toContain("回正时长（settle）：900ms");
    expect(prompt).toContain("angle = 22,");
    expect(prompt).toContain("React 函数组件 + Tailwind CSS");
    expect(prompt).not.toContain("halfpixel");
    expect(formatFableParamValue({ step: 0.1 }, 1.9)).toBe("1.9");
    expect(formatFableParamValue({ step: 10 }, 900)).toBe("900");
  });

  it("keeps dock and tickslider prototype-compatible and source-synced pending Mac optimization", () => {
    for (const [id, file] of [
      ["dock", "MagnifyDock.jsx"],
      ["tickslider", "TickSlider.jsx"],
    ] as const) {
      const ported = fs.readFileSync(
        path.join(RENDERER_ROOT, "components/effects/fable/ported", file),
        "utf8",
      );
      expect(FABLE_EFFECT_SOURCES[id]).toBe(ported);
    }
    const dockHtml = renderToStaticMarkup(
      React.createElement(FableEffectInstance, {
        effectId: "dock",
        width: 400,
        height: 270,
        mode: "gallery",
        demo: false,
      }),
    );
    expect(dockHtml).toContain('data-fable-effect="dock"');
    for (let i = 1; i <= 7; i += 1) expect(dockHtml).toContain(`aria-label="应用 ${i}"`);
    const tickHtml = renderToStaticMarkup(
      React.createElement(FableEffectInstance, {
        effectId: "tickslider",
        width: 400,
        height: 270,
        mode: "gallery",
        demo: false,
      }),
    );
    expect(tickHtml).toContain('data-fable-effect="tickslider"');
    expect(tickHtml).toContain('role="slider"');
  });

  it("ports undo-seam and span-measure with source sync, param baking, and rendered wiring", () => {
    for (const [id, file, component] of [
      ["undo-seam", "UndoSeam.jsx", "UndoSeam"],
      ["span-measure", "SpanMeasure.jsx", "SpanMeasure"],
    ] as const) {
      const ported = fs
        .readFileSync(path.join(RENDERER_ROOT, "components/effects/fable/ported", file), "utf8")
        .replace(/\r\n/g, "\n");
      expect(FABLE_EFFECT_SOURCES[id]?.replace(/\r\n/g, "\n")).toBe(ported);
      expect(ported).toMatch(new RegExp(`export default function ${component}\\(`));
      const imports = [...ported.matchAll(/^import .*$/gm)].map((match) => match[0]);
      expect(imports, id).toHaveLength(1);
      expect(imports[0], id).toMatch(/^import \{[^}]+\} from 'react'$/);
      expect(ported, id).not.toMatch(/\bimport\s*\(/);
      expect(ported, id).not.toMatch(/https?:\/\//);
    }

    const undo = getFableEffect("undo-seam");
    const span = getFableEffect("span-measure");
    if (!undo || !span) throw new Error("new effects missing");
    const undoSource = applyFableParamsToSource("undo-seam", undo, {
      wait: 2,
      seam: 42,
      close: 900,
    });
    expect(undoSource).toContain("wait = 2,");
    expect(undoSource).toContain("seam = 42,");
    expect(undoSource).toContain("close = 900");
    expect(undoSource).not.toContain("wait = 5,");
    const undoSig = extractFableSignature(undoSource);
    expect(undoSig).toContain("function UndoSeam({");
    expect(undoSig).toContain("wait = 2,");
    expect(undoSig).not.toContain("wait = 5,");

    const spanSource = applyFableParamsToSource("span-measure", span, {
      step: 7,
      glide: 500,
      dim: 70,
      stroke: 4,
    });
    expect(spanSource).toContain("step = 7,");
    expect(spanSource).toContain("glide = 500,");
    expect(spanSource).toContain("dim = 70,");
    expect(spanSource).toContain("stroke = 4 ");
    const spanSig = extractFableSignature(spanSource);
    expect(spanSig).toContain("function SpanMeasure({");
    expect(spanSig).toContain("stroke = 4");
    expect(spanSig).not.toContain("stroke = 2");

    expect(buildFableAiPrompt(undo, { wait: 2, seam: 42, close: 900 }, undoSource)).toContain(
      "撤销缝",
    );
    expect(
      buildFableAiPrompt(span, { step: 7, glide: 500, dim: 70, stroke: 4 }, spanSource),
    ).toContain("区间量尺");

    const undoHtml = renderToStaticMarkup(
      React.createElement(FableEffectInstance, {
        effectId: "undo-seam",
        width: 400,
        height: 270,
        mode: "interactive",
        demo: false,
      }),
    );
    expect(undoHtml).toContain("附件");
    expect(undoHtml).toContain("移除 合同终稿.pdf");
    expect(undoHtml).toContain("height:28px");
    expect(undoHtml).toContain("margin-top:-14px");
    expect(undoHtml).toContain("height 420ms");
    const undoChanged = renderToStaticMarkup(
      React.createElement(FableEffectInstance, {
        effectId: "undo-seam",
        width: 400,
        height: 270,
        mode: "interactive",
        demo: false,
        params: { wait: 2, seam: 42, close: 900 },
      }),
    );
    expect(undoChanged).not.toBe(undoHtml);
    expect(undoChanged).toContain("height:42px");
    expect(undoChanged).toContain("margin-top:-21px");
    expect(undoChanged).toContain("height 900ms");

    const spanHtml = renderToStaticMarkup(
      React.createElement(FableEffectInstance, {
        effectId: "span-measure",
        width: 400,
        height: 270,
        mode: "interactive",
        demo: false,
      }),
    );
    expect(spanHtml).toContain('role="slider"');
    expect(spanHtml).toContain('aria-label="区间起点"');
    expect(spanHtml).toContain('aria-label="区间终点"');
    expect(spanHtml).toContain("opacity:0.34");
    expect(spanHtml).toContain('stroke-width="1.5"');
    expect(spanHtml).toContain('stroke-width="2"');
    const spanChanged = renderToStaticMarkup(
      React.createElement(FableEffectInstance, {
        effectId: "span-measure",
        width: 400,
        height: 270,
        mode: "interactive",
        demo: false,
        params: { step: 7, glide: 500, dim: 70, stroke: 4 },
      }),
    );
    expect(spanChanged).not.toBe(spanHtml);
    expect(spanChanged).toContain("opacity:0.7");
    expect(spanChanged).toContain('stroke-width="3"');
    expect(spanChanged).toContain('stroke-width="4"');
  });

  it("binds the scale ruler triangle and highlighted ticks to the same current-value ratio", () => {
    const renderScale = (value: number, extra: { origin?: number } = {}) =>
      renderToStaticMarkup(
        React.createElement(Scale, {
          label: "卡片大小",
          value,
          min: 220,
          max: 440,
          step: 4,
          onChange: () => undefined,
          ...extra,
        }),
      );
    const initial = renderScale(268, { origin: 268 });
    const zoomed = renderScale(372, { origin: 268 });
    const noOrigin = renderScale(372);
    const ratio = (html: string) => {
      const match = /class="scale" style="--p:([0-9.]+)"/.exec(html);
      return Number(match?.[1]);
    };
    expect(ratio(initial)).toBeCloseTo((268 - 220) / (440 - 220), 6);
    expect(ratio(zoomed)).toBeCloseTo((372 - 220) / (440 - 220), 6);
    expect(ratio(zoomed)).toBeGreaterThan(ratio(initial));
    for (const html of [initial, zoomed, noOrigin]) {
      expect(html).toContain('class="scale__origin"');
      expect(html).toContain('class="scale__needle"');
      expect(html).not.toContain("--o:");
    }
    const css = fs.readFileSync(path.join(RENDERER_ROOT, "styles/fable/controls.css"), "utf8");
    const originRule = css.split("\n").find((line) => line.startsWith(".scale__origin ")) ?? "";
    const needleRule = css.split("\n").find((line) => line.startsWith(".scale__needle ")) ?? "";
    expect(originRule).toContain("left: calc(var(--p) * 100%)");
    expect(originRule).not.toContain("var(--o)");
    expect(needleRule).toContain("left: calc(var(--p) * 100%)");
    expect(GALLERY_BATCH_SIZE).toBe(12);
    expect(nextGalleryBatchCount(12, FABLE_EFFECT_COUNT)).toBe(FABLE_EFFECT_COUNT);
    expect(nextGalleryBatchCount(FABLE_EFFECT_COUNT, FABLE_EFFECT_COUNT)).toBe(FABLE_EFFECT_COUNT);
  });

  it("renders the Fable effects gallery and immersive stage with new quota copy", () => {
    const quota = createInitialQuotaState();
    const galleryHtml = renderToStaticMarkup(
      React.createElement(FableEffectsPage, {
        quotaState: quota,
        openEffectId: null,
        onOpenEffectChange: () => undefined,
      }),
    );
    expect(galleryHtml).toContain('data-testid="fable-effects-page"');
    expect(galleryHtml).toContain("全部特效");
    expect(galleryHtml).toContain("编辑精选");
    expect(galleryHtml).toContain("我发布的");
    expect(galleryHtml).toContain("按钮");
    expect(galleryHtml).toContain("反馈与控件");
    expect(galleryHtml.match(/class="fxcard"/g)?.length).toBe(GALLERY_BATCH_SIZE);
    expect(galleryHtml).toContain('data-loaded="12"');
    expect(galleryHtml).toContain(`data-total="${FABLE_EFFECT_COUNT}"`);
    expect(galleryHtml).toContain(
      `加载更多特效（还有 ${FABLE_EFFECT_COUNT - GALLERY_BATCH_SIZE} 个）`,
    );
    expect(galleryHtml).toContain("磁吸按钮");
    expect(galleryHtml).toContain("放大坞");
    expect(galleryHtml).not.toContain("刻度进度环");
    expect(galleryHtml).toContain("Bower");
    expect(galleryHtml).toContain("4 个参数");
    expect(galleryHtml).toContain("试玩和调参都不用登录");
    expect(galleryHtml).toContain("一次性免费");
    expect(galleryHtml).not.toContain("halfpixel");
    expect(galleryHtml).toContain('data-right="false"');

    const stageHtml = renderToStaticMarkup(
      React.createElement(FableEffectsPage, {
        quotaState: quota,
        openEffectId: "tilt",
        onOpenEffectChange: () => undefined,
      }),
    );
    expect(stageHtml).toContain('data-right="true"');
    expect(stageHtml).toContain("倾斜登机牌");
    expect(stageHtml).toContain("最大倾角");
    expect(stageHtml).toContain("写进代码的值");
    expect(stageHtml).toContain('class="scale__origin"');
    expect(stageHtml).not.toContain("--o:");
    expect(stageHtml).toContain("复制带参 React 代码");
    expect(stageHtml).toContain("复制 AI Prompt");
    expect(stageHtml).toContain("查看怎么拿次数");
    expect(stageHtml).toContain("指针在卡片上移动");
    expect(stageHtml).toContain("登录后继续刚才的复制");

    const undoStageHtml = renderToStaticMarkup(
      React.createElement(FableEffectsPage, {
        quotaState: quota,
        openEffectId: "undo-seam",
        onOpenEffectChange: () => undefined,
      }),
    );
    expect(undoStageHtml).toContain("撤销缝");
    expect(undoStageHtml).toContain("移除一行，趁横线没收完点撤销");
    expect(undoStageHtml).toContain("撤销时限");
    expect(undoStageHtml).toContain("缝的高度");
    expect(undoStageHtml).toContain("合拢时长");

    const spanStageHtml = renderToStaticMarkup(
      React.createElement(FableEffectsPage, {
        quotaState: quota,
        openEffectId: "span-measure",
        onOpenEffectChange: () => undefined,
      }),
    );
    expect(spanStageHtml).toContain("区间量尺");
    expect(spanStageHtml).toContain("在折线上按住拖动，单击还原");
    expect(spanStageHtml).toContain("取样间隔");
    expect(spanStageHtml).toContain("跟随时长");
    expect(spanStageHtml).toContain("区间外浓度");
    expect(spanStageHtml).toContain("线宽");

    const proState = quotaStateFromProfile({
      id: "user-2",
      email: "pro@example.com",
      displayName: "Pro Maker",
      tier: "pro",
      freeCopyQuota: 0,
      bonusQuota: 2,
    });
    const proHtml = renderToStaticMarkup(
      React.createElement(FableEffectsPage, {
        quotaState: proState,
        openEffectId: "tilt",
        onOpenEffectChange: () => undefined,
      }),
    );
    expect(proHtml).toContain("早鸟 Pro");
    expect(proHtml).toContain("订阅期内复制不扣次");
    expect(proHtml).toContain("2 次创作所得永久保留");
  });
});

describe("Fable 5.2 command palette", () => {
  const assets: FablePaletteAsset[] = [
    {
      id: "insp-1",
      title: "Alabaster Grid Editorial",
      meta: "图片",
      tags: ["editorial", "grid"],
      source: "local.example",
      thumbUrl: "bower-media://thumb/1/240",
      previewUrl: "bower-media://thumb/1/480",
      aspect: 1.5,
    },
    {
      id: "insp-2",
      title: "倾斜登机牌参考",
      meta: "图片",
      tags: ["卡片"],
      thumbUrl: "bower-media://thumb/2/240",
    },
  ];
  const commands: FablePaletteCommand[] = [
    { id: "nav-vault", icon: "all", name: "前往暗房", hint: "Ctrl+1", run: () => undefined },
    { id: "new-folder", icon: "plus", name: "新建文件夹", run: () => undefined },
  ];
  const baseProps = {
    onClose: () => undefined,
    commands,
    recentAssets: assets,
    assets,
    folders: [{ slug: "screens", name: "界面参考" }],
    tags: [{ name: "grid", count: 1 }],
    tastes: [{ slug: "my-taste", name: "我的审美", summary: "冷静克制" }],
    onOpenAsset: () => undefined,
    onTogglePick: () => undefined,
    onSearchVault: () => undefined,
    onOpenEffect: () => undefined,
    onOpenFolder: () => undefined,
    onFilterTag: () => undefined,
    onOpenTaste: () => undefined,
  };

  it("matches fuzzy subsequences and direct substrings with deterministic scores", () => {
    const direct = fuzzyMatch("卡片", "倾斜登机牌卡片");
    expect(direct).not.toBeNull();
    expect(direct?.positions.length).toBe(2);
    const sub = fuzzyMatch("tlt", "Tilt Card");
    expect(sub).not.toBeNull();
    expect(fuzzyMatch("zzz", "Tilt Card")).toBeNull();
    expect(fuzzyScore("", "anything")).toBe(0);
    expect(fuzzyMatchFields("tlt", ["名称", "tilt"])).toBeLessThan(Number.POSITIVE_INFINITY);
    expect(fuzzyMatchFields("zzzz", ["名称", "tilt"])).toBe(Number.POSITIVE_INFINITY);
  });

  it("renders the grouped empty-query palette with commands and recent real assets", () => {
    const html = renderToStaticMarkup(React.createElement(FableCommandPalette, { ...baseProps }));
    expect(html).toContain('class="dialog cmdk"');
    expect(html).toContain('role="combobox"');
    expect(html).toContain("搜素材、特效、命令");
    expect(html).toContain('aria-label="操作"');
    expect(html).toContain('aria-label="最近收进来"');
    expect(html).toContain("前往暗房");
    expect(html).toContain("Alabaster Grid Editorial");
    expect(html).toContain('class="cmdk__thumb"');
    expect(html).toContain("↑↓");
  });

  it("searches real assets/effects/folders/tags and renders live previews", () => {
    const effectHtml = renderToStaticMarkup(
      React.createElement(FableCommandPalette, {
        ...baseProps,
        effects: [
          {
            id: "tilt",
            name: "倾斜登机牌",
            categoryLabel: "卡片",
            description: "最大倾角，层深，回正时长",
          },
        ],
        initialQuery: "tlt",
      }),
    );
    expect(effectHtml).toContain('aria-label="特效"');
    expect(effectHtml).toContain("倾斜登机牌");
    expect(effectHtml).toContain('class="cmdk__preview"');
    expect(effectHtml).toContain('class="cmdk__frame cmdk__frame--fx"');
    expect(effectHtml).toContain("fxbox");

    const assetHtml = renderToStaticMarkup(
      React.createElement(FableCommandPalette, { ...baseProps, initialQuery: "Alabaster" }),
    );
    expect(assetHtml).toContain('aria-label="素材"');
    expect(assetHtml).toContain("Alabaster Grid Editorial");
    expect(assetHtml).toContain("editorial，grid");
    expect(assetHtml).toContain('class="cmdk__preview"');
    expect(assetHtml).toContain("bower-media://thumb/1/480");
    expect(assetHtml).not.toContain('aria-label="特效"');

    const folderHtml = renderToStaticMarkup(
      React.createElement(FableCommandPalette, { ...baseProps, initialQuery: "界面" }),
    );
    expect(folderHtml).toContain('aria-label="文件夹"');
    expect(folderHtml).toContain("界面参考");
    expect(folderHtml).not.toContain('aria-label="素材"');

    const noneHtml = renderToStaticMarkup(
      React.createElement(FableCommandPalette, { ...baseProps, initialQuery: "完全不存在xyz" }),
    );
    expect(noneHtml).toContain('class="cmdk__none"');
    expect(noneHtml).toContain("没有叫「完全不存在xyz」的素材、特效或命令");
  });
});

describe("Fable 5.2 quota economy rules", () => {
  it("clears one-time free quota on Pro activation/top-up while preserving creator credits", () => {
    const free = freeState();
    expect(free.freeQuota).toBe(2);
    expect(free.bonusQuota).toBe(0);
    expect(quotaWallet(free)).toMatchObject({
      proUnlimited: false,
      freeOneTime: 2,
      creatorCredits: 0,
      total: 2,
      hasCopiesAvailable: true,
    });

    const withCreator = quotaStateFromProfile({
      id: "user-2",
      email: "maker@example.com",
      displayName: "Maker",
      tier: "free",
      freeCopyQuota: 1,
      bonusQuota: 3,
    });
    expect(quotaWallet(withCreator)).toMatchObject({ freeOneTime: 1, creatorCredits: 3, total: 4 });

    const pro = applyLocalPaidEntitlement(withCreator, "pro");
    expect(pro.tier).toBe("pro");
    expect(pro.mode).toBe("Pro");
    expect(pro.freeQuota).toBe(0);
    expect(pro.bonusQuota).toBe(3);
    expect(pro.quota).toBe(3);
    expect(quotaWallet(pro)).toMatchObject({
      proUnlimited: true,
      freeOneTime: 0,
      creatorCredits: 3,
      total: 3,
      hasCopiesAvailable: true,
    });

    const topup = applyLocalPaidEntitlement(free, "credits", 2);
    expect(topup.freeQuota).toBe(0);
    expect(topup.bonusQuota).toBe(2);
    expect(topup.quota).toBe(2);
    expect(topup.tier).toBe("free");

    // Pro profile with legacy leftover free quota normalizes free to 0 and keeps creator credits.
    const legacyPro = quotaStateFromProfile({
      id: "user-3",
      email: "pro@example.com",
      displayName: "Pro",
      tier: "pro",
      freeCopyQuota: 2,
      bonusQuota: 4,
    });
    expect(legacyPro.freeQuota).toBe(0);
    expect(legacyPro.bonusQuota).toBe(4);
    expect(legacyPro.quota).toBe(4);
  });

  it("describes wallet/cost copy with the new rules", () => {
    const guest = createInitialQuotaState();
    expect(describeQuotaWallet(guest).balance).toBe("试玩和调参都不用登录");
    expect(describeQuotaWallet(guest).detail).toContain("2 次一次性免费");
    expect(describeQuotaWallet(freeState()).detail).toContain("订阅或充值后剩余不结转");
    const creatorOnly = quotaStateFromProfile({
      id: "u",
      email: null,
      displayName: null,
      tier: "free",
      freeCopyQuota: 0,
      bonusQuota: 2,
    });
    expect(describeQuotaWallet(creatorOnly).detail).toContain("永久有效");
    const exhausted = quotaStateFromProfile({
      id: "u",
      email: null,
      displayName: null,
      tier: "free",
      freeCopyQuota: 0,
      bonusQuota: 0,
    });
    expect(describeQuotaWallet(exhausted).balance).toBe("免费次数用完了");
    expect(getQuotaCostCopy("Pro")).toContain("不扣次");
    expect(getQuotaCostCopy("Pro")).toContain("永久保留");
    expect(getQuotaCostCopy("Free")).toContain("不结转");
  });

  it("keeps Pro unlimited without decrement and consumes free then creator credits atomically", async () => {
    const writeClipboard = vi.fn(async () => true);
    const pending = {
      actionId: "copy-action-fable-stage2-unit",
      effectSlug: "tilt",
      copyKind: "react" as const,
      sourceApp: "desktop" as const,
      content: "const angle = 22;",
      paramsSnapshot: { angle: 22, depth: 46, settle: 900 },
    };

    const proRpc = vi.fn(async () => ({
      data: {
        allowed: true,
        remaining: -1,
        // Legacy server may still report non-zero free_remaining; local state enforces the new rule.
        free_remaining: 2,
        bonus_remaining: 3,
        tier: "pro" as const,
        reason: "pro_unlimited",
      },
      error: null,
    }));
    const proState = quotaStateFromProfile({
      id: "user-pro",
      email: "pro@example.com",
      displayName: "Pro",
      tier: "pro",
      freeCopyQuota: 0,
      bonusQuota: 3,
    });
    const proResult = await executeQuotaCopy(proState, pending, {
      client: { rpc: proRpc } as unknown as SupabaseRpcLike,
      writeClipboard,
    });
    expect(proRpc).toHaveBeenCalledWith("consume_copy_quota", {
      p_effect_slug: "tilt",
      p_copy_kind: "react",
      p_source_app: "desktop",
    });
    expect(proResult.outcome).toBe("allowed");
    expect(proResult.state.freeQuota).toBe(0);
    expect(proResult.state.bonusQuota).toBe(3);
    expect(proResult.state.quota).toBe(3);
    expect(proResult.state.mode).toBe("Pro");
    expect(proResult.wroteClipboard).toBe(true);
    expect(writeClipboard).toHaveBeenCalledWith("const angle = 22;");

    const freeFirstRpc = vi.fn(async () => ({
      data: {
        allowed: true,
        remaining: 2,
        free_remaining: 0,
        bonus_remaining: 2,
        tier: "free" as const,
        reason: "consumed",
      },
      error: null,
    }));
    const freeFirst = await executeQuotaCopy(
      quotaStateFromProfile({
        id: "u",
        email: null,
        displayName: null,
        tier: "free",
        freeCopyQuota: 1,
        bonusQuota: 2,
      }),
      pending,
      { client: { rpc: freeFirstRpc } as unknown as SupabaseRpcLike, writeClipboard },
    );
    expect(freeFirst.state.freeQuota).toBe(0);
    expect(freeFirst.state.bonusQuota).toBe(2);
    expect(freeFirst.state.quota).toBe(2);

    const creatorRpc = vi.fn(async () => ({
      data: {
        allowed: true,
        remaining: 1,
        free_remaining: 0,
        bonus_remaining: 1,
        tier: "free" as const,
        reason: "consumed",
      },
      error: null,
    }));
    const creatorUse = await executeQuotaCopy(
      quotaStateFromProfile({
        id: "u",
        email: null,
        displayName: null,
        tier: "free",
        freeCopyQuota: 0,
        bonusQuota: 2,
      }),
      pending,
      { client: { rpc: creatorRpc } as unknown as SupabaseRpcLike, writeClipboard },
    );
    expect(creatorUse.state.bonusQuota).toBe(1);
    expect(creatorUse.state.freeQuota).toBe(0);
    expect(creatorUse.state.quota).toBe(1);
  });

  it("preserves a pending Fable effect copy across login and resumes it losslessly once", async () => {
    const request = {
      effectSlug: "tilt",
      copyKind: "prompt" as const,
      content: "Bower 倾斜登机牌 prompt with angle=22",
      paramsSnapshot: { angle: 22, depth: 46, settle: 900 },
    };
    const guestGate = gateCopyRequest(createInitialQuotaState(), request);
    expect(guestGate.kind).toBe("login-required");
    if (guestGate.kind !== "login-required") throw new Error("expected login gate");
    expect(guestGate.pending.paramsSnapshot).toEqual({ angle: 22, depth: 46, settle: 900 });

    const loggedIn = quotaStateFromProfile(
      {
        id: "user-1",
        email: "maker@example.com",
        displayName: "Maker",
        tier: "free",
        freeCopyQuota: 2,
        bonusQuota: 0,
      },
      { pending: guestGate.state.pending },
    );
    expect(loggedIn.pending).toEqual(guestGate.pending);
    const rpc = vi.fn(async () => ({
      data: {
        allowed: true,
        remaining: 1,
        free_remaining: 1,
        bonus_remaining: 0,
        tier: "free" as const,
        reason: "consumed",
      },
      error: null,
    }));
    const writeClipboard = vi.fn(async () => true);
    const pendingCopy = loggedIn.pending;
    if (!pendingCopy) throw new Error("expected pending copy");
    const result = await executeQuotaCopy(loggedIn, pendingCopy, {
      client: { rpc } as unknown as SupabaseRpcLike,
      writeClipboard,
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(writeClipboard).toHaveBeenCalledWith(request.content);
    expect(result.outcome).toBe("allowed");
    expect(result.state.pending).toBeNull();
    expect(result.state.freeQuota).toBe(1);
    expect(result.state.quota).toBe(1);
  });

  it("renders the Fable quota dialog and AuthDialog pending summary for a Fable effect", () => {
    const quotaHtml = renderToStaticMarkup(
      React.createElement(FableQuotaDialog, {
        open: true,
        quotaState: freeState(),
        onClose: () => undefined,
        onUpgradePro: () => undefined,
        onOpenPublish: () => undefined,
        onOpenLogin: () => undefined,
      }),
    );
    expect(quotaHtml).toContain('class="dialog fquota"');
    expect(quotaHtml).toContain("拿到更多次数");
    expect(quotaHtml).toContain("早鸟 Pro 订阅后不扣次");
    expect(quotaHtml).toContain("剩余免费次数直接清零，不结转");
    expect(quotaHtml).toContain("创作者组件所得次数永久有效");
    expect(quotaHtml).toContain("了解早鸟 Pro");
    expect(quotaHtml).toContain("去组件工坊");
    expect(quotaHtml).toContain("Pro 过期后仍可用");
    expect(quotaHtml).toContain("单件 10 次/天");
    expect(quotaHtml).toContain("每个账号每日最多获 15 次");
    expect(quotaHtml).toContain("每日 0 点重置");
    expect(quotaHtml).not.toContain("次/月");
    expect(quotaHtml).not.toContain("月 15");
    expect(PUBLISH_QUOTA_RULES.summary).toBe(
      "首单破冰 5:1 → 稳态 10:1 · 编辑精选 +2 · 单件 10 次/天 · 每日 15 次软上限",
    );
    expect(PUBLISH_QUOTA_RULES.perComponentDailyCap).toBe(10);
    expect(PUBLISH_QUOTA_RULES.dailySoftCap).toBe(15);
    expect(PUBLISH_QUOTA_RULES.dailyReset).toBe("每日 0 点重置");

    const authHtml = renderToStaticMarkup(
      React.createElement(AuthDialog, {
        open: true,
        pending: {
          actionId: "copy-action-fable-stage2-auth-dialog",
          effectSlug: "tilt",
          copyKind: "react",
          sourceApp: "desktop",
          content: "const angle = 22;",
          paramsSnapshot: { angle: 22, depth: 46, settle: 900 },
        },
        configured: true,
        onClose: () => undefined,
        onSendEmailOtp: async () => ({ ok: true, message: "sent" }),
        onVerifyEmailOtp: async () => ({ ok: true, message: "ok" }),
        onSignInWithPassword: async () => ({ ok: true, message: "ok" }),
        onSignUpWithPassword: async () => ({ ok: true, message: "ok" }),
        onSignInWithGitHub: async () => ({ ok: true, message: "ok" }),
        onCancelGitHub: async () => undefined,
      }),
    );
    expect(authHtml).toContain("登录后继续复制");
    expect(authHtml).toContain("倾斜登机牌");
    expect(authHtml).toContain("最大倾角 22°");
    expect(authHtml).toContain("层深 46px");
    expect(authHtml).toContain("回正时长 900ms");
    expect(authHtml).not.toContain(["模", "拟", "登", "录"].join(""));
  });

  it("ships an idempotent SQL migration enforcing the new Pro / free / creator-credit rules", () => {
    const sql = fs.readFileSync(
      path.join(REPO_ROOT, "supabase/migrations/20261217_001_fable_quota_economy.sql"),
      "utf8",
    );
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS pro_expires_at");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.consume_copy_quota");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.enforce_quota_economy");
    expect(sql).toContain("DROP TRIGGER IF EXISTS profiles_enforce_quota_economy");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.apply_paid_entitlement");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.expire_pro_entitlement");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.credit_creator_credits");
    expect(sql).toContain("'free_remaining', 0");
    expect(sql).toContain("free_copy_quota = 0");
    expect(sql).toContain("bonus_quota = bonus_quota + p_credits");
    expect(sql).toContain("'reason', 'pro_unlimited'");
    expect(sql).toContain("FROM PUBLIC, anon, authenticated");
    expect(sql).toContain(`TO ${["service", "_role"].join("")}`);
    expect(sql).not.toMatch(
      /GRANT EXECUTE ON FUNCTION public\.apply_paid_entitlement[^;]*TO (anon|authenticated)/i,
    );
    // Existing pending-copy auth tests keep passing; the new migration is additive.
    const baseMigration = fs.readFileSync(
      path.join(REPO_ROOT, "supabase/migrations/20261216_001_bower_auth_and_quota.sql"),
      "utf8",
    );
    expect(baseMigration).toContain("consume_copy_quota");
  });
});
