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
  FABLE_EFFECT_DEMOS,
  FABLE_EFFECTS,
  FABLE_TRY_IT,
  getFableEffect,
  resolveFableCategoryName,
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
];

const freeState = () =>
  quotaStateFromProfile({
    id: "user-1",
    email: "maker@example.com",
    displayName: "Maker",
    tier: "free",
    freeCopyQuota: 2,
    bonusQuota: 0,
  });

describe("Fable 5.2 Stage 2 effects library", () => {
  it("ships 19 real ported components with Bower attribution, params, demos, and raw sources", () => {
    expect(FABLE_EFFECTS.map((effect) => effect.id)).toEqual(EXPECTED_EFFECT_IDS);
    expect(FABLE_EFFECTS).toHaveLength(19);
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
    expect(getFableEffect("missing")).toBeNull();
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

  it("renders all 19 real effect components inside the preview wrapper in gallery mode", () => {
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
    expect(nextGalleryBatchCount(12, 19)).toBe(19);
    expect(nextGalleryBatchCount(19, 19)).toBe(19);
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
    expect(galleryHtml).toContain('data-total="19"');
    expect(galleryHtml).toContain("加载更多特效（还有 7 个）");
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
