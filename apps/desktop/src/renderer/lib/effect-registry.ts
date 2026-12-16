export type EffectCategory = "光影" | "形态" | "纹理" | "动效";

export type EffectParamValue = number | boolean | string;
export type EffectParams = Record<string, EffectParamValue>;

export interface EffectRangeControl {
  id: string;
  label: string;
  type: "range";
  min: number;
  max: number;
  step: number;
  default: number;
  unit?: string;
}

export interface EffectBooleanControl {
  id: string;
  label: string;
  type: "boolean";
  default: boolean;
}

export interface EffectSelectControl {
  id: string;
  label: string;
  type: "select";
  options: readonly string[];
  optionLabels?: Readonly<Record<string, string>>;
  default: string;
}

export type EffectControl = EffectRangeControl | EffectBooleanControl | EffectSelectControl;

export interface EffectRegistryEntry {
  id: string;
  title: string;
  componentName: string;
  category: EffectCategory;
  author: string;
  accentHex: string;
  usageCount: number;
  featuredOrder: number;
  description: string;
  tagline?: string;
  controls: readonly EffectControl[];
  source?: "seed" | "cloud";
}

export interface CommunityEffectsResult {
  source: "seed" | "cloud";
  effects: EffectRegistryEntry[];
  endpoint: string | null;
}

export interface CommunityEffectsConfig {
  endpoint?: string;
  signal?: AbortSignal;
  fetcher?: typeof fetch;
}

export const EFFECT_CATEGORIES: readonly EffectCategory[] = ["光影", "形态", "纹理", "动效"];

export const SEED_EFFECTS: readonly [EffectRegistryEntry, ...EffectRegistryEntry[]] = [
  {
    id: "studio-light-beam",
    title: "摄影棚体积顶光",
    componentName: "StudioLightBeam",
    category: "光影",
    author: "Sora",
    accentHex: "#E2E8F0",
    usageCount: 847,
    featuredOrder: 1,
    tagline: "Shape a volume of light with a single gesture.",
    description:
      "居中影棚体积光：WebGL2 体积光束与微尘散射场在 #09090b 暗房基底上随指针倾角与滚动衰减呼吸，呈现摄影棚顶光的空气感。",
    controls: [
      {
        id: "intensity",
        label: "光束强度",
        type: "range",
        min: 0,
        max: 2,
        step: 0.01,
        default: 1,
        unit: "×",
      },
      {
        id: "beamWidth",
        label: "光束束宽",
        type: "range",
        min: 0.1,
        max: 1,
        step: 0.01,
        default: 0.55,
      },
      {
        id: "dispersion",
        label: "边缘色散",
        type: "range",
        min: 0,
        max: 1,
        step: 0.01,
        default: 0.45,
      },
      {
        id: "dustDensity",
        label: "微尘密度",
        type: "range",
        min: 0,
        max: 1,
        step: 0.01,
        default: 0.35,
      },
      {
        id: "beamAngle",
        label: "入射角度",
        type: "range",
        min: -45,
        max: 45,
        step: 1,
        default: 0,
        unit: "°",
      },
      {
        id: "tint",
        label: "光源色温",
        type: "select",
        options: ["alabaster", "tungsten", "daylight"],
        optionLabels: { alabaster: "雪花石膏", tungsten: "钨丝暖光", daylight: "日光冷白" },
        default: "alabaster",
      },
      {
        id: "scrollProgress",
        label: "滚动收束度",
        type: "range",
        min: 0,
        max: 1,
        step: 0.01,
        default: 0,
      },
      { id: "interactive", label: "指针随动", type: "boolean", default: true },
      { id: "paused", label: "暂停演播", type: "boolean", default: false },
      { id: "forceReducedMotion", label: "强制减动效", type: "boolean", default: false },
    ],
  },
  {
    id: "darkroom-compare-curtain",
    title: "双相暗房对比光幕",
    componentName: "DarkroomCompareCurtain",
    category: "光影",
    author: "Kaito",
    accentHex: "#98D5C5",
    usageCount: 1632,
    featuredOrder: 2,
    tagline: "One collection, two lighting conditions.",
    description:
      "日蚀山海等高线对比帘：半隐式欧拉弹簧驱动的双相光幕，在暗房黑与暖纸白昼间物理裁切对比，57 条山海等高线在日蚀与建筑/雕塑主题间切换。",
    controls: [
      {
        id: "scrollProgress",
        label: "光幕裁切位置",
        type: "range",
        min: 0,
        max: 1,
        step: 0.01,
        default: 0.5,
      },
      {
        id: "handleStyle",
        label: "光幕手柄",
        type: "select",
        options: ["minimal", "lens"],
        optionLabels: { minimal: "极简细柄", lens: "光学拨盘" },
        default: "minimal",
      },
      { id: "magneticCenter", label: "中心磁吸校准", type: "boolean", default: true },
      {
        id: "darkContent",
        label: "暗房侧样本",
        type: "select",
        options: ["Landscape", "Sculpture", "Architecture"],
        optionLabels: {
          Landscape: "山海等高线",
          Sculpture: "雕塑层叠",
          Architecture: "建筑拱门",
        },
        default: "Landscape",
      },
      {
        id: "lightContent",
        label: "白昼侧样本",
        type: "select",
        options: ["Landscape", "Sculpture", "Architecture"],
        optionLabels: {
          Landscape: "山海等高线",
          Sculpture: "雕塑层叠",
          Architecture: "建筑拱门",
        },
        default: "Landscape",
      },
      { id: "forceReducedMotion", label: "强制减动效", type: "boolean", default: false },
    ],
  },
  {
    id: "optical-prism-card",
    title: "光学棱镜卡片",
    componentName: "OpticalPrismCard",
    category: "纹理",
    author: "Mika",
    accentHex: "#A8C7FA",
    usageCount: 1980,
    featuredOrder: 3,
    tagline: "Obsidian glass surface with Fresnel edge arc and AI prism aura.",
    description:
      "黑曜石棱镜卡：暗房黑曜石质感卡片，兼具 1px 跟随高光弧、3D 阻尼微倾角与 AI 珍珠棱镜焦散，捕捉暗房中的细微光线。",
    controls: [
      { id: "aiActive", label: "AI 棱镜激活态", type: "boolean", default: true },
      {
        id: "prismSpeedSec",
        label: "棱镜扫掠周期",
        type: "range",
        min: 1.5,
        max: 20,
        step: 0.5,
        default: 7,
        unit: "s",
      },
      {
        id: "prismIntensity",
        label: "棱镜光强",
        type: "range",
        min: 0,
        max: 1,
        step: 0.05,
        default: 1,
      },
      {
        id: "prismArcDeg",
        label: "棱镜弧宽",
        type: "range",
        min: 90,
        max: 120,
        step: 1,
        default: 105,
        unit: "°",
      },
      { id: "borderGlowEnabled", label: "边框跟随高光", type: "boolean", default: true },
      {
        id: "borderIntensity",
        label: "边框高光强度",
        type: "range",
        min: 0,
        max: 1,
        step: 0.05,
        default: 1,
      },
      { id: "spotlightEnabled", label: "内表面微聚光", type: "boolean", default: true },
      {
        id: "spotlightOpacity",
        label: "微聚光透明度",
        type: "range",
        min: 0,
        max: 0.3,
        step: 0.005,
        default: 0.06,
      },
      { id: "tiltEnabled", label: "3D 物理微倾角", type: "boolean", default: true },
      {
        id: "maxTiltDeg",
        label: "最大倾角",
        type: "range",
        min: 0,
        max: 20,
        step: 0.5,
        default: 5,
        unit: "°",
      },
      {
        id: "hoverScale",
        label: "悬停缩放比",
        type: "range",
        min: 1,
        max: 1.08,
        step: 0.002,
        default: 1.012,
      },
      { id: "surfaceGlareEnabled", label: "棚拍斜向反光面", type: "boolean", default: true },
      {
        id: "glareOpacity",
        label: "反光面透明度",
        type: "range",
        min: 0,
        max: 0.3,
        step: 0.005,
        default: 0.085,
      },
      {
        id: "grainOpacity",
        label: "暗房微粒噪点",
        type: "range",
        min: 0,
        max: 0.2,
        step: 0.005,
        default: 0.035,
      },
      {
        id: "radius",
        label: "卡片圆角",
        type: "range",
        min: 0,
        max: 36,
        step: 1,
        default: 15,
        unit: "px",
      },
    ],
  },
  {
    id: "magnetic-dock-pill",
    title: "磁吸暗房胶囊",
    componentName: "MagneticDockPill",
    category: "形态",
    author: "Riku",
    accentHex: "#B7A7F9",
    usageCount: 1455,
    featuredOrder: 4,
    tagline: "Spring-coupled magnetic capsule with perimeter light filament.",
    description:
      "珍珠磁吸胶囊：耦合磁吸外场、壳体与标签视差弹簧、周长游走光丝与快门按压反馈的交互胶囊按钮。",
    controls: [
      {
        id: "variant",
        label: "表面材质",
        type: "select",
        options: ["obsidian", "glass", "pearl"],
        optionLabels: { obsidian: "黑曜石", glass: "烟熏玻璃", pearl: "珍珠白" },
        default: "pearl",
      },
      {
        id: "size",
        label: "胶囊尺寸",
        type: "select",
        options: ["sm", "md", "lg"],
        optionLabels: { sm: "小号", md: "中号", lg: "大号" },
        default: "md",
      },
      {
        id: "filamentMode",
        label: "光丝显隐策略",
        type: "select",
        options: ["always", "hover", "idle"],
        optionLabels: { always: "常亮", hover: "悬停显示", idle: "静止显示" },
        default: "always",
      },
      {
        id: "filamentSpeedSec",
        label: "光丝巡航周期",
        type: "range",
        min: 0.8,
        max: 16,
        step: 0.2,
        default: 4.8,
        unit: "s",
      },
      {
        id: "magnetPadding",
        label: "磁吸捕获半径",
        type: "range",
        min: 0,
        max: 96,
        step: 2,
        default: 36,
        unit: "px",
      },
      {
        id: "maxOffset",
        label: "最大磁吸位移",
        type: "range",
        min: 0,
        max: 24,
        step: 1,
        default: 10,
        unit: "px",
      },
      {
        id: "parallaxRatio",
        label: "文字视差倍率",
        type: "range",
        min: 1,
        max: 2,
        step: 0.02,
        default: 1.32,
      },
      {
        id: "stiffness",
        label: "弹簧刚度",
        type: "range",
        min: 60,
        max: 420,
        step: 10,
        default: 170,
      },
      {
        id: "damping",
        label: "弹簧阻尼",
        type: "range",
        min: 8,
        max: 48,
        step: 1,
        default: 18,
      },
      {
        id: "pressScale",
        label: "快门按压缩放",
        type: "range",
        min: 0.85,
        max: 1,
        step: 0.002,
        default: 0.966,
      },
      { id: "loading", label: "加载脉冲态", type: "boolean", default: false },
      { id: "disabled", label: "禁用态", type: "boolean", default: false },
    ],
  },
  {
    id: "chromatic-reveal-text",
    title: "色散裂隙文字显影",
    componentName: "ChromaticRevealText",
    category: "动效",
    author: "Bower Studio",
    accentHex: "#EFADCA",
    usageCount: 1268,
    featuredOrder: 5,
    tagline: "Velocity-coupled optical slit reveal with chromatic split and studio sheen.",
    description:
      "双色字缘显影：文字自光学狭缝升起，速度实时驱动微米级 RGB 色散、失焦景深与 45° 银光扫掠，适合标题与品牌宣言。",
    controls: [
      {
        id: "text",
        label: "显影文本",
        type: "select",
        options: ["收集微光，雕琢直觉。", "光在暗房里显影。", "Bower NEXT", "Lumière"],
        default: "收集微光，雕琢直觉。",
      },
      {
        id: "splitBy",
        label: "切分粒度",
        type: "select",
        options: ["chars", "words", "lines"],
        optionLabels: { chars: "按字符", words: "按词", lines: "按行" },
        default: "chars",
      },
      {
        id: "direction",
        label: "显影方向",
        type: "select",
        options: ["up", "down"],
        optionLabels: { up: "自下而上", down: "自上而下" },
        default: "up",
      },
      {
        id: "staggerFrom",
        label: "波浪起点",
        type: "select",
        options: ["start", "center", "end"],
        optionLabels: { start: "起始端", center: "中心", end: "末端" },
        default: "start",
      },
      {
        id: "staggerMs",
        label: "逐字错峰",
        type: "range",
        min: 0,
        max: 160,
        step: 2,
        default: 28,
        unit: "ms",
      },
      {
        id: "dispersion",
        label: "速度色散",
        type: "range",
        min: 0,
        max: 2,
        step: 0.05,
        default: 0.75,
        unit: "px",
      },
      {
        id: "blur",
        label: "起始失焦",
        type: "range",
        min: 0,
        max: 24,
        step: 0.5,
        default: 10,
        unit: "px",
      },
      {
        id: "tilt",
        label: "仰角翻起",
        type: "range",
        min: 0,
        max: 45,
        step: 1,
        default: 16,
        unit: "°",
      },
      {
        id: "travel",
        label: "狭缝行程",
        type: "range",
        min: 20,
        max: 180,
        step: 4,
        default: 112,
        unit: "%",
      },
      {
        id: "stiffness",
        label: "弹簧刚度",
        type: "range",
        min: 60,
        max: 320,
        step: 5,
        default: 140,
      },
      {
        id: "damping",
        label: "弹簧阻尼",
        type: "range",
        min: 8,
        max: 40,
        step: 1,
        default: 20,
      },
      {
        id: "sheen",
        label: "银光扫掠策略",
        type: "select",
        options: ["once", "hover", "loop", "none"],
        optionLabels: { once: "显影后一次", hover: "悬停触发", loop: "循环", none: "关闭" },
        default: "once",
      },
      {
        id: "sheenAngle",
        label: "扫掠角度",
        type: "range",
        min: 0,
        max: 180,
        step: 1,
        default: 45,
        unit: "°",
      },
      {
        id: "sheenIntensity",
        label: "银光强度",
        type: "range",
        min: 0,
        max: 1,
        step: 0.05,
        default: 0.9,
      },
      { id: "opticalKerning", label: "光学字距补偿", type: "boolean", default: true },
    ],
  },
];

export function getEffectById(effectId: string): EffectRegistryEntry | null {
  return SEED_EFFECTS.find((effect) => effect.id === effectId) ?? null;
}

export function getEffectDefaults(effectId: string): EffectParams {
  const effect = getEffectById(effectId);
  if (!effect) return {};
  const defaults: EffectParams = {};
  for (const control of effect.controls) {
    defaults[control.id] = control.default;
  }
  return defaults;
}

export function mergeEffectParams(
  effectId: string,
  overrides?: Readonly<EffectParams> | null,
): EffectParams {
  return { ...getEffectDefaults(effectId), ...(overrides ?? {}) };
}

export function formatControlValue(control: EffectControl, value: EffectParamValue): string {
  if (control.type === "boolean") {
    return value ? "开" : "关";
  }
  if (control.type === "select") {
    const raw = String(value);
    const label = control.optionLabels?.[raw];
    return label ? `${label} (${raw})` : raw;
  }
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return String(value);
  const decimals = decimalsForStep(control.step);
  const formatted = decimals > 0 ? numeric.toFixed(decimals) : String(Math.round(numeric));
  return `${formatted}${control.unit ?? ""}`;
}

export function summarizeEffectParams(effectId: string, params?: Readonly<EffectParams> | null) {
  const effect = getEffectById(effectId);
  if (!effect) return "";
  const merged = mergeEffectParams(effectId, params);
  return effect.controls
    .map(
      (control) =>
        `${control.label} ${formatControlValue(control, merged[control.id] ?? control.default)}`,
    )
    .join(" · ");
}

function decimalsForStep(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 0;
  const text = String(step);
  if (text.includes("e-")) {
    const [, exp] = text.split("e-");
    return Number.parseInt(exp ?? "0", 10);
  }
  const dot = text.indexOf(".");
  return dot >= 0 ? Math.min(4, text.length - dot - 1) : 0;
}

function jsxPropValue(value: EffectParamValue): string {
  if (typeof value === "string") return `"${escapeJsxString(value)}"`;
  if (typeof value === "boolean") return `{${value ? "true" : "false"}}`;
  return `{${Number.isFinite(value) ? value : 0}}`;
}

function escapeJsxString(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

function escapeHtmlAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

const EFFECT_STAGE_BACKGROUND: Readonly<Record<string, string>> = {
  "studio-light-beam": "#09090b",
};

const EFFECT_WYSIWYG_STYLE: Readonly<Record<string, string>> = {
  "studio-light-beam":
    "WebGL2 片元着色器体积光束 + 居中暗色球体 .fx-orb；基底 #09090b；trilinear 尘粒、Fresnel 边缘色散与 alabaster/tungsten/daylight 色温。",
  "darkroom-compare-curtain":
    "57 条山海等高线矢量叠加层 .fx-curtain-print；暗房 #1f252b 与暖纸 #d8ceba 双面裁切；minimal 细柄 / lens 光学拨盘；弹簧阻尼拖拽与中心磁吸。",
  "optical-prism-card":
    "黑曜石棱镜 .fx-prism-print 1.62 画幅卡片；conic-gradient 高光弧、3D 微倾角、spotlight 内聚光、斜向反光面与微粒噪点。",
  "magnetic-dock-pill":
    "珍珠磁吸胶囊 .fx-dock-print / .fx-pill；conic-gradient 周长光丝、磁吸弹簧位移、文字视差与快门按压缩放。",
  "chromatic-reveal-text":
    "双色字缘显影 .fx-type-print；Baskerville 斜体衬线、逐字弹簧升起、珊瑚红 #f07c5e 与青绿 #6dcaba 色散、银光扫掠与 ResizeObserver 自适应缩放。",
};

const EFFECT_WYSIWYG_MOTION: Readonly<Record<string, string>> = {
  "studio-light-beam":
    "gallery 模式不绑定 pointermove/pointerleave 监听并由 IntersectionObserver、document.hidden 与 prefers-reduced-motion 暂停 RAF；interactive 模式启用指针视差与全部滑块实时 uniform 更新；WebGL2 不可用时回退多层 CSS 径向渐变光束。",
  "darkroom-compare-curtain":
    "gallery 模式由 IntersectionObserver 门控 7s 循环扫掠且 pointer-events: none；interactive 模式启用 pointer capture 拖拽、方向键/Home/End 与 scrollProgress 滑块 1:1 同步；prefers-reduced-motion 立即定格。",
  "optical-prism-card":
    "gallery 模式在视口内自动 6.5s 倾斜循环且不绑定指针监听；interactive 模式 pointermove 实时更新 --fx-prism-x/--fx-prism-y 与高光弧；prefers-reduced-motion 停用倾斜/缩放/反光并保留内容。",
  "magnetic-dock-pill":
    "gallery 模式自动播放磁吸拉近循环且仅用 CSS transform 动画、零指针监听；interactive 模式绑定 pointermove 弹簧磁吸、视差与按压反馈；prefers-reduced-motion 关闭磁吸位移。",
  "chromatic-reveal-text":
    "gallery 模式由 IntersectionObserver 门控循环显影（transform/opacity/blur，不使用非合成关键帧）；interactive 模式 pointermove 擦除显影进度、点击重播并由 replayKey 响应滑块；prefers-reduced-motion 直接显示清晰终态。",
};

const EFFECT_CLASS_REF: Readonly<Record<string, string>> = {
  "studio-light-beam": ".fx-beam / .fx-orb",
  "darkroom-compare-curtain": ".fx-curtain-mat / .fx-curtain-print",
  "optical-prism-card": ".fx-prism-print / .fx-prism-object / .fx-prism-face",
  "magnetic-dock-pill": ".fx-dock-print / .fx-pill",
  "chromatic-reveal-text": ".fx-type-print / .fx-type-line / .fx-type-unit",
};

export function buildReactSnippet(
  effectId: string,
  params?: Readonly<EffectParams> | null,
  options?: { vaultAccentHex?: string | null },
): string {
  const effect = getEffectById(effectId);
  if (!effect) return "";
  const merged = mergeEffectParams(effectId, params);
  const accent = options?.vaultAccentHex?.trim() || null;
  const propLines = ['      mode="interactive"'];
  for (const control of effect.controls) {
    const value = merged[control.id] ?? control.default;
    propLines.push(`      ${control.id}=${jsxPropValue(value)}`);
  }
  if (accent) {
    propLines.push(`      accentHex="${escapeHtmlAttribute(accent)}"`);
  }
  if (effectId === "magnetic-dock-pill") {
    propLines.push('      label="进入暗房"');
  }
  const props = propLines.join("\n");
  const tagName = effect.componentName;
  const isBeam = effectId === "studio-light-beam";
  let element = `<${tagName}\n${props}\n    />`;
  if (isBeam) {
    element = `<${tagName}\n${props}\n    >\n      <span className="fx-orb" aria-hidden="true" />\n    </${tagName}>`;
  }
  const stageBackground = EFFECT_STAGE_BACKGROUND[effectId] ?? "#0e0e11";
  const styleRef = EFFECT_WYSIWYG_STYLE[effectId] ?? "";
  const motionRef = EFFECT_WYSIWYG_MOTION[effectId] ?? "";
  const classRef = EFFECT_CLASS_REF[effectId] ?? "";
  return `'use client';

import { ${tagName} } from "@/components/effects/${tagName}";

// ${effect.title} · ${effect.tagline ?? effect.description}
// WYSIWYG stage: ${stageBackground}; shared tokens/classes: ${classRef}.
// ${styleRef}
// ${motionRef}
export default function BowerEffectDemo() {
  return (
    <div
      style={{
        width: "100%",
        aspectRatio: "400 / 210",
        overflow: "hidden",
        isolation: "isolate",
        background: "${stageBackground}",
      }}
    >
    ${element.replaceAll("\n", "\n    ")}
    </div>
  );
}
`;
}

export function buildAiPrompt(
  effectId: string,
  params?: Readonly<EffectParams> | null,
  options?: { vaultAccentHex?: string | null; tasteSummary?: string | null },
): string {
  const effect = getEffectById(effectId);
  if (!effect) return "";
  const merged = mergeEffectParams(effectId, params);
  const stageBackground = EFFECT_STAGE_BACKGROUND[effectId] ?? "#0e0e11";
  const lines: string[] = [
    `请在 React + TypeScript + Tailwind CSS 项目中复刻 Bower 旗舰特效「${effect.title}」（${effect.componentName}），严格保持 1:1 WYSIWYG 视觉与动效。`,
    `视觉目标：${effect.description}`,
    `舞台与样式：舞台基底 ${stageBackground}，共享样式类 ${EFFECT_CLASS_REF[effectId] ?? ""}（与 apps/desktop/src/renderer/styles/globals.css 中的 .fx-* 定义一致）。`,
    `视觉实现：${EFFECT_WYSIWYG_STYLE[effectId] ?? ""}`,
    `动效与分层：${EFFECT_WYSIWYG_MOTION[effectId] ?? ""}`,
    "参数要求：",
  ];
  for (const control of effect.controls) {
    const value = merged[control.id] ?? control.default;
    lines.push(`- ${control.label}（${control.id}）：${formatControlValue(control, value)}`);
  }
  const accent = options?.vaultAccentHex?.trim();
  if (accent) {
    lines.push(`暗房主色：${accent}（作为 accentHex 传入并融入高光、光丝与边框）。`);
  }
  const tasteSummary = options?.tasteSummary?.trim();
  if (tasteSummary) {
    lines.push(`个人风格摘要：${tasteSummary}`);
  }
  lines.push(
    "工程要求：组件可直接运行、所有参数实时响应、支持 prefers-reduced-motion，并保持 Bower 光学暗房的暗黑与白昼双主题质感；Gallery 模式由 IntersectionObserver 控制循环演示并保持 pointer-events: none，Interactive 模式提供完整指针/键盘交互与滑块 1:1 绑定。",
  );
  return lines.join("\n");
}

function readConfiguredEndpoint(): string | null {
  try {
    const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
    const fromMeta =
      metaEnv?.VITE_BOWER_COMMUNITY_API ??
      metaEnv?.VITE_BOWER_COMMUNITY_ENDPOINT ??
      metaEnv?.BOWER_COMMUNITY_API;
    if (typeof fromMeta === "string" && fromMeta.trim()) {
      return fromMeta.trim();
    }
  } catch {
    // import.meta.env is not available in every runtime.
  }
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  const fromProcess =
    proc?.env?.VITE_BOWER_COMMUNITY_API ??
    proc?.env?.VITE_BOWER_COMMUNITY_ENDPOINT ??
    proc?.env?.BOWER_COMMUNITY_API;
  return typeof fromProcess === "string" && fromProcess.trim() ? fromProcess.trim() : null;
}

function buildEffectsEndpoint(base: string): string {
  const trimmed = base.replace(/\/+$/, "");
  if (/\/effects(?:\?|$)/.test(trimmed)) return trimmed;
  return `${trimmed}/v1/effects`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeCloudEffect(raw: unknown, index: number): EffectRegistryEntry | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  const category = raw.category;
  if (!id || !title) return null;
  if (!EFFECT_CATEGORIES.includes(category as EffectCategory)) return null;
  const componentName =
    typeof raw.componentName === "string" && raw.componentName.trim()
      ? raw.componentName.trim()
      : "CommunityEffect";
  const controls = Array.isArray(raw.controls)
    ? raw.controls.filter((control): control is EffectControl => {
        if (!isRecord(control)) return false;
        if (typeof control.id !== "string" || typeof control.label !== "string") return false;
        return control.type === "range" || control.type === "boolean" || control.type === "select";
      })
    : [];
  return {
    id,
    title,
    componentName,
    category: category as EffectCategory,
    author: typeof raw.author === "string" && raw.author.trim() ? raw.author.trim() : "社区创作者",
    accentHex:
      typeof raw.accentHex === "string" && /^#[0-9a-f]{3,8}$/i.test(raw.accentHex.trim())
        ? raw.accentHex.trim()
        : "#E2E8F0",
    usageCount:
      typeof raw.usageCount === "number" && Number.isFinite(raw.usageCount)
        ? Math.max(0, Math.round(raw.usageCount))
        : 0,
    featuredOrder:
      typeof raw.featuredOrder === "number" && Number.isFinite(raw.featuredOrder)
        ? raw.featuredOrder
        : index + 100,
    description: typeof raw.description === "string" ? raw.description : "",
    tagline: typeof raw.tagline === "string" ? raw.tagline : undefined,
    controls,
    source: "cloud",
  };
}

function seedResult(endpoint: string | null): CommunityEffectsResult {
  return {
    source: "seed",
    effects: SEED_EFFECTS.map((effect) => ({ ...effect, source: "seed" })),
    endpoint,
  };
}

export async function fetchCommunityEffects(
  config: CommunityEffectsConfig = {},
): Promise<CommunityEffectsResult> {
  const endpoint = config.endpoint?.trim() || readConfiguredEndpoint();
  if (!endpoint) {
    return seedResult(null);
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return seedResult(endpoint);
  }
  const fetcher = config.fetcher ?? globalThis.fetch;
  if (typeof fetcher !== "function") {
    return seedResult(endpoint);
  }
  try {
    const response = await fetcher(buildEffectsEndpoint(endpoint), {
      method: "GET",
      headers: { accept: "application/json" },
      signal: config.signal,
    });
    if (!response.ok) {
      return seedResult(endpoint);
    }
    const payload: unknown = await response.json();
    const rawList = Array.isArray(payload)
      ? payload
      : isRecord(payload) && Array.isArray(payload.effects)
        ? payload.effects
        : isRecord(payload) && Array.isArray(payload.items)
          ? payload.items
          : [];
    const cloudEffects = rawList
      .map((item, index) => normalizeCloudEffect(item, index))
      .filter((item): item is EffectRegistryEntry => item !== null)
      .sort((a, b) => a.featuredOrder - b.featuredOrder || b.usageCount - a.usageCount);
    if (cloudEffects.length === 0) {
      return seedResult(endpoint);
    }
    return { source: "cloud", effects: cloudEffects, endpoint };
  } catch {
    return seedResult(endpoint);
  }
}

export function listSeedEffects(): EffectRegistryEntry[] {
  return SEED_EFFECTS.map((effect) => ({ ...effect }));
}
