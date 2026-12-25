import type { EffectParamValue } from "@/lib/effect-registry";

export type FableEffectParamValue = EffectParamValue;
export type FableEffectParams = Readonly<Record<string, FableEffectParamValue>>;

export type FableEffectOrigin = "effects" | "controls" | "motion";

export interface FableEffectTranslation {
  readonly zh: string;
  readonly en: string;
  readonly ja: string;
}

export interface FableEffectPreset {
  readonly id: string;
  readonly label: FableEffectTranslation;
  readonly values: Readonly<Record<string, number>>;
}

export interface FableEffectArtboard {
  readonly width: number;
  readonly height: number;
  readonly background: string;
}

export interface FableEffectParam {
  readonly key: string;
  readonly label: string;
  readonly labelI18n?: FableEffectTranslation;
  readonly description?: FableEffectTranslation;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly value: number;
  readonly unit: string;
}

export interface FableEffect {
  readonly id: string;
  readonly name: string;
  readonly nameI18n?: FableEffectTranslation;
  readonly hintI18n?: FableEffectTranslation;
  readonly cat: Exclude<FableEffectCategory, "all" | "pick" | "mine">;
  readonly by: string;
  readonly pick: boolean;
  readonly origin?: FableEffectOrigin;
  readonly params: readonly FableEffectParam[];
  readonly presets?: readonly FableEffectPreset[];
  readonly artboard?: FableEffectArtboard;
}

export type FableEffectCategory =
  "all" | "pick" | "mine" | "button" | "text" | "number" | "card" | "nav" | "feedback" | "surface";

export interface FableDemoDriver {
  wait(ms: number): Promise<void>;
  move(u: number, v: number, ms?: number, ease?: "linear"): Promise<void>;
  click(selector?: string): void;
  down(): void;
  up(): void;
  enter(): void;
  leave(): void;
}

export const FABLE_EFFECT_CATEGORIES: ReadonlyArray<readonly [FableEffectCategory, string]> = [
  ["all", "全部"],
  ["button", "按钮"],
  ["text", "文字"],
  ["number", "数字与进度"],
  ["card", "卡片"],
  ["nav", "导航"],
  ["feedback", "反馈与控件"],
  ["surface", "背景与画面"],
];

export const FABLE_EFFECTS: readonly FableEffect[] = [
  {
    id: "magnetic",
    name: "磁吸按钮",
    cat: "button",
    by: "Bower",
    pick: true,
    params: [
      {
        key: "strength",
        label: "吸附强度",
        min: 0,
        max: 1,
        step: 0.05,
        value: 0.4,
        unit: "",
      },
      {
        key: "range",
        label: "感应半径",
        min: 40,
        max: 180,
        step: 5,
        value: 120,
        unit: "px",
      },
      {
        key: "settle",
        label: "回弹时长",
        min: 160,
        max: 1200,
        step: 20,
        value: 520,
        unit: "ms",
      },
      {
        key: "radius",
        label: "圆角",
        min: 0,
        max: 28,
        step: 1,
        value: 14,
        unit: "px",
      },
    ],
  },
  {
    id: "loupe",
    name: "放大镜",
    cat: "card",
    by: "Bower",
    pick: true,
    params: [
      {
        key: "zoom",
        label: "放大倍率",
        min: 1.2,
        max: 3,
        step: 0.1,
        value: 1.9,
        unit: "×",
      },
      {
        key: "size",
        label: "镜片直径",
        min: 60,
        max: 180,
        step: 2,
        value: 116,
        unit: "px",
      },
      {
        key: "follow",
        label: "跟随延迟",
        min: 0,
        max: 300,
        step: 10,
        value: 90,
        unit: "ms",
      },
    ],
  },
  {
    id: "weight",
    name: "字重波浪",
    cat: "text",
    by: "Bower",
    pick: false,
    params: [
      {
        key: "peak",
        label: "峰值字重",
        min: 400,
        max: 800,
        step: 10,
        value: 800,
        unit: "",
      },
      {
        key: "rest",
        label: "静止字重",
        min: 300,
        max: 600,
        step: 10,
        value: 300,
        unit: "",
      },
      {
        key: "spread",
        label: "影响范围",
        min: 24,
        max: 160,
        step: 2,
        value: 64,
        unit: "px",
      },
      {
        key: "size",
        label: "字号",
        min: 32,
        max: 80,
        step: 1,
        value: 64,
        unit: "px",
      },
    ],
  },
  {
    id: "shutter",
    name: "百叶翻转",
    cat: "surface",
    by: "Bower",
    pick: false,
    params: [
      {
        key: "slats",
        label: "叶片数",
        min: 4,
        max: 24,
        step: 1,
        value: 12,
        unit: "",
      },
      {
        key: "duration",
        label: "翻转时长",
        min: 240,
        max: 1400,
        step: 20,
        value: 620,
        unit: "ms",
      },
      {
        key: "stagger",
        label: "错峰",
        min: 0,
        max: 90,
        step: 2,
        value: 32,
        unit: "ms",
      },
    ],
  },
  {
    id: "tabs",
    name: "拉伸标签",
    cat: "nav",
    by: "Bower",
    pick: false,
    params: [
      {
        key: "lead",
        label: "前沿时长",
        min: 80,
        max: 600,
        step: 10,
        value: 220,
        unit: "ms",
      },
      {
        key: "trail",
        label: "后沿时长",
        min: 120,
        max: 900,
        step: 10,
        value: 420,
        unit: "ms",
      },
      {
        key: "radius",
        label: "圆角",
        min: 0,
        max: 22,
        step: 1,
        value: 12,
        unit: "px",
      },
    ],
  },
  {
    id: "tilt",
    name: "倾斜登机牌",
    cat: "card",
    by: "Bower",
    pick: true,
    params: [
      {
        key: "angle",
        label: "最大倾角",
        min: 4,
        max: 32,
        step: 1,
        value: 16,
        unit: "°",
      },
      {
        key: "depth",
        label: "层深",
        min: 0,
        max: 100,
        step: 2,
        value: 46,
        unit: "px",
      },
      {
        key: "settle",
        label: "回正时长",
        min: 160,
        max: 1400,
        step: 20,
        value: 640,
        unit: "ms",
      },
    ],
  },
  {
    id: "odometer",
    name: "滚轮数字",
    cat: "number",
    by: "Bower",
    pick: false,
    params: [
      {
        key: "duration",
        label: "滚动时长",
        min: 200,
        max: 2000,
        step: 20,
        value: 900,
        unit: "ms",
      },
      {
        key: "stagger",
        label: "逐位错峰",
        min: 0,
        max: 200,
        step: 5,
        value: 70,
        unit: "ms",
      },
      {
        key: "size",
        label: "字号",
        min: 40,
        max: 110,
        step: 1,
        value: 84,
        unit: "px",
      },
    ],
  },
  {
    id: "menu",
    name: "加号变菜单",
    cat: "nav",
    by: "Bower",
    pick: false,
    params: [
      {
        key: "duration",
        label: "展开时长",
        min: 160,
        max: 1000,
        step: 20,
        value: 460,
        unit: "ms",
      },
      {
        key: "stagger",
        label: "条目错峰",
        min: 0,
        max: 90,
        step: 2,
        value: 34,
        unit: "ms",
      },
      {
        key: "radius",
        label: "面板圆角",
        min: 4,
        max: 28,
        step: 1,
        value: 20,
        unit: "px",
      },
    ],
  },
  {
    id: "hold",
    name: "长按确认",
    cat: "button",
    by: "Bower",
    pick: false,
    params: [
      {
        key: "duration",
        label: "按住时长",
        min: 300,
        max: 2000,
        step: 50,
        value: 900,
        unit: "ms",
      },
      {
        key: "rewind",
        label: "松手回退",
        min: 80,
        max: 800,
        step: 10,
        value: 260,
        unit: "ms",
      },
      {
        key: "radius",
        label: "圆角",
        min: 0,
        max: 28,
        step: 1,
        value: 12,
        unit: "px",
      },
    ],
  },
  {
    id: "ripple",
    name: "点阵涟漪",
    cat: "surface",
    by: "Bower",
    pick: false,
    params: [
      {
        key: "gap",
        label: "点距",
        min: 12,
        max: 32,
        step: 1,
        value: 18,
        unit: "px",
      },
      {
        key: "reach",
        label: "影响半径",
        min: 30,
        max: 160,
        step: 2,
        value: 78,
        unit: "px",
      },
      {
        key: "force",
        label: "推力",
        min: 0,
        max: 48,
        step: 1,
        value: 20,
        unit: "px",
      },
    ],
  },
  {
    id: "lines",
    name: "逐行显影",
    cat: "text",
    by: "Bower",
    pick: false,
    params: [
      {
        key: "duration",
        label: "显影时长",
        min: 200,
        max: 1800,
        step: 20,
        value: 820,
        unit: "ms",
      },
      {
        key: "stagger",
        label: "行间错峰",
        min: 0,
        max: 260,
        step: 5,
        value: 90,
        unit: "ms",
      },
      {
        key: "tilt",
        label: "起始倾角",
        min: 0,
        max: 16,
        step: 1,
        value: 6,
        unit: "°",
      },
      {
        key: "size",
        label: "字号",
        min: 24,
        max: 56,
        step: 1,
        value: 40,
        unit: "px",
      },
    ],
  },
  {
    id: "dock",
    name: "放大坞",
    cat: "nav",
    by: "Bower",
    pick: false,
    params: [
      {
        key: "grow",
        label: "放大量",
        min: 0,
        max: 1.6,
        step: 0.05,
        value: 0.9,
        unit: "×",
      },
      {
        key: "spread",
        label: "影响范围",
        min: 24,
        max: 120,
        step: 2,
        value: 58,
        unit: "px",
      },
      {
        key: "base",
        label: "图标尺寸",
        min: 24,
        max: 42,
        step: 1,
        value: 34,
        unit: "px",
      },
    ],
  },
  {
    id: "tickring",
    name: "刻度进度环",
    cat: "number",
    by: "Bower",
    pick: false,
    params: [
      {
        key: "ticks",
        label: "刻度数",
        min: 24,
        max: 120,
        step: 4,
        value: 60,
        unit: "",
      },
      {
        key: "sweep",
        label: "扫描时长",
        min: 0,
        max: 2000,
        step: 50,
        value: 700,
        unit: "ms",
      },
      {
        key: "length",
        label: "刻度长度",
        min: 6,
        max: 34,
        step: 1,
        value: 16,
        unit: "px",
      },
    ],
  },
  {
    id: "foldcard",
    name: "折页卡",
    cat: "card",
    by: "Bower",
    pick: true,
    params: [
      {
        key: "duration",
        label: "翻折时长",
        min: 240,
        max: 1400,
        step: 20,
        value: 620,
        unit: "ms",
      },
      {
        key: "stagger",
        label: "逐折错峰",
        min: 0,
        max: 300,
        step: 10,
        value: 110,
        unit: "ms",
      },
      {
        key: "perspective",
        label: "透视距离",
        min: 400,
        max: 2000,
        step: 50,
        value: 900,
        unit: "px",
      },
    ],
  },
  {
    id: "submit",
    name: "提交变形",
    cat: "button",
    by: "Bower",
    pick: false,
    params: [
      {
        key: "morph",
        label: "变形时长",
        min: 160,
        max: 900,
        step: 20,
        value: 420,
        unit: "ms",
      },
      {
        key: "wait",
        label: "等待时长",
        min: 400,
        max: 3000,
        step: 100,
        value: 1100,
        unit: "ms",
      },
      {
        key: "width",
        label: "初始宽度",
        min: 120,
        max: 260,
        step: 4,
        value: 176,
        unit: "px",
      },
    ],
  },
  {
    id: "tickslider",
    name: "刻度滑杆",
    cat: "feedback",
    by: "Bower",
    pick: false,
    params: [
      {
        key: "ticks",
        label: "刻度数",
        min: 17,
        max: 65,
        step: 2,
        value: 41,
        unit: "",
      },
      {
        key: "lift",
        label: "抬升高度",
        min: 0,
        max: 56,
        step: 1,
        value: 30,
        unit: "px",
      },
      {
        key: "spread",
        label: "影响范围",
        min: 12,
        max: 90,
        step: 2,
        value: 34,
        unit: "px",
      },
    ],
  },
  {
    id: "dotphase",
    name: "点阵相位",
    cat: "number",
    by: "Bower",
    pick: false,
    params: [
      {
        key: "grid",
        label: "网格边长",
        min: 3,
        max: 9,
        step: 1,
        value: 7,
        unit: "",
      },
      {
        key: "period",
        label: "周期",
        min: 500,
        max: 3000,
        step: 50,
        value: 1400,
        unit: "ms",
      },
      {
        key: "gap",
        label: "间隙",
        min: 4,
        max: 18,
        step: 1,
        value: 12,
        unit: "px",
      },
      {
        key: "twist",
        label: "旋向",
        min: -2,
        max: 2,
        step: 1,
        value: 1,
        unit: "",
      },
    ],
  },
  {
    id: "toasts",
    name: "堆叠通知",
    cat: "feedback",
    by: "Bower",
    pick: false,
    params: [
      {
        key: "offset",
        label: "堆叠间距",
        min: 4,
        max: 24,
        step: 1,
        value: 12,
        unit: "px",
      },
      {
        key: "shrink",
        label: "缩小量",
        min: 0,
        max: 0.14,
        step: 0.01,
        value: 0.06,
        unit: "",
      },
      {
        key: "duration",
        label: "时长",
        min: 120,
        max: 1000,
        step: 20,
        value: 420,
        unit: "ms",
      },
    ],
  },
  {
    id: "decode",
    name: "解码文字",
    cat: "text",
    by: "Bower",
    pick: false,
    params: [
      {
        key: "speed",
        label: "每字间隔",
        min: 10,
        max: 120,
        step: 2,
        value: 46,
        unit: "ms",
      },
      {
        key: "tail",
        label: "乱码长度",
        min: 0,
        max: 12,
        step: 1,
        value: 5,
        unit: "",
      },
      {
        key: "size",
        label: "字号",
        min: 16,
        max: 28,
        step: 1,
        value: 26,
        unit: "px",
      },
    ],
  },
  {
    id: "undo-seam",
    name: "撤销缝",
    nameI18n: { zh: "撤销缝", en: "Undo Seam", ja: "元に戻せる継ぎ目" },
    hintI18n: {
      zh: "移除一行，趁横线没收完点撤销",
      en: "Remove a row, then undo it before the line runs out",
      ja: "行を外し、線が縮みきる前に元に戻す",
    },
    cat: "feedback",
    origin: "motion",
    by: "Bower",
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
  },
  {
    id: "span-measure",
    name: "区间量尺",
    nameI18n: { zh: "区间量尺", en: "Span Measure", ja: "区間メジャー" },
    hintI18n: {
      zh: "在折线上按住拖动，单击还原",
      en: "Press and drag on the line, click to reset",
      ja: "折れ線の上をドラッグ、クリックで全期間に戻す",
    },
    cat: "number",
    origin: "motion",
    by: "Bower",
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
  },
];

export const FABLE_EFFECT_COUNT = FABLE_EFFECTS.length;

export const FABLE_TRY_IT: Readonly<Record<string, string>> = {
  magnetic: "指针靠近按钮，再移开",
  loupe: "在画面上移动镜片",
  weight: "指针从左扫到右",
  shutter: "点一下翻转",
  tabs: "依次点四个标签",
  tilt: "指针在卡片上移动",
  odometer: "点一下换一个数",
  menu: "点加号展开",
  hold: "按住不放，或者中途松手",
  ripple: "指针划过点阵",
  lines: "点一下重新显影",
  dock: "指针划过图标",
  tickring: "点一下推进进度",
  foldcard: "点一下翻开",
  submit: "点一下提交",
  tickslider: "按住拖动",
  dotphase: "循环播放，改参数立即生效",
  toasts: "点一下新增，悬停展开",
  decode: "点一下换一句",
  "undo-seam": "移除一行，趁横线没收完点撤销",
  "span-measure": "在折线上按住拖动，单击还原",
};

export const FABLE_EFFECT_DEMOS: Readonly<Record<string, (d: FableDemoDriver) => Promise<void>>> = {
  magnetic: async (d: FableDemoDriver) => {
    await d.move(0.2, 0.86, 0);
    await d.move(0.36, 0.64, 620);
    await d.move(0.6, 0.38, 760);
    await d.move(0.66, 0.6, 560);
    await d.move(0.95, 0.92, 520);
    d.leave();
    await d.wait(900);
  },
  loupe: async (d: FableDemoDriver) => {
    await d.move(0.3, 0.42, 0);
    await d.move(0.66, 0.46, 1300);
    await d.move(0.5, 0.64, 900);
    await d.move(0.28, 0.58, 1000);
    d.leave();
    await d.wait(500);
  },
  weight: async (d: FableDemoDriver) => {
    await d.move(0.08, 0.6, 0);
    await d.move(0.92, 0.46, 1700, "linear");
    await d.move(0.2, 0.55, 1500, "linear");
    d.leave();
    await d.wait(700);
  },
  shutter: async (d: FableDemoDriver) => {
    await d.wait(700);
    d.click();
    await d.wait(2200);
    d.click();
    await d.wait(1600);
  },
  tabs: async (d: FableDemoDriver) => {
    for (const u of [0.35, 0.82, 0.65, 0.18]) {
      await d.move(u, 0.52, 420);
      d.click();
      await d.wait(720);
    }
  },
  tilt: async (d: FableDemoDriver) => {
    await d.move(0.24, 0.3, 0);
    await d.move(0.76, 0.32, 1000);
    await d.move(0.72, 0.74, 800);
    await d.move(0.28, 0.7, 1000);
    d.leave();
    await d.wait(900);
  },
  odometer: async (d: FableDemoDriver) => {
    await d.wait(700);
    d.click();
    await d.wait(1500);
  },
  menu: async (d: FableDemoDriver) => {
    await d.move(0.62, 0.86, 0);
    await d.wait(500);
    d.click("[aria-expanded]");
    await d.wait(2000);
    d.click("[aria-expanded]");
    await d.wait(700);
  },
  hold: async (d: FableDemoDriver) => {
    await d.move(0.5, 0.6, 0);
    await d.wait(300);
    d.down();
    await d.wait(520);
    d.up();
    await d.wait(700);
    d.down();
    await d.wait(1300);
    d.up();
    await d.wait(1300);
  },
  ripple: async (d: FableDemoDriver) => {
    await d.move(0.14, 0.66, 0);
    await d.move(0.46, 0.28, 1200);
    await d.move(0.8, 0.6, 1200);
    await d.move(0.4, 0.76, 1100);
    d.leave();
    await d.wait(500);
  },
  lines: async (d: FableDemoDriver) => {
    await d.wait(2100);
    d.click();
    await d.wait(500);
  },
  dock: async (d: FableDemoDriver) => {
    await d.move(0.18, 0.6, 0);
    await d.move(0.82, 0.6, 1600);
    await d.move(0.46, 0.6, 1100);
    await d.move(0.46, 0.96, 300);
    d.leave();
    await d.wait(700);
  },
  tickring: async (d: FableDemoDriver) => {
    await d.wait(800);
    d.click();
    await d.wait(1000);
  },
  foldcard: async (d: FableDemoDriver) => {
    await d.wait(700);
    d.click();
    await d.wait(2300);
    d.click();
    await d.wait(1300);
  },
  submit: async (d: FableDemoDriver) => {
    await d.move(0.5, 0.62, 0);
    await d.wait(600);
    d.click();
    await d.wait(3400);
  },
  tickslider: async (d: FableDemoDriver) => {
    await d.move(0.2, 0.7, 0);
    d.down();
    await d.move(0.78, 0.7, 1500);
    await d.move(0.44, 0.7, 1100);
    d.up();
    d.leave();
    await d.wait(700);
  },
  toasts: async (d: FableDemoDriver) => {
    await d.wait(600);
    d.click();
    await d.wait(800);
    d.click();
    await d.wait(700);
    await d.move(0.5, 0.62, 500);
    d.enter();
    await d.wait(1500);
    d.leave();
    await d.wait(800);
  },
  decode: async (d: FableDemoDriver) => {
    await d.wait(2600);
    d.click();
  },
  "undo-seam": async (d: FableDemoDriver) => {
    await d.wait(600);
    d.click("li:nth-child(2) button");
    await d.wait(1700);
    d.click("li:nth-child(2) > div:last-child button");
    await d.wait(900);
    d.click("li:nth-child(3) button");
    await d.wait(1500);
    d.click("li:nth-child(3) > div:last-child button");
    await d.wait(900);
  },
  "span-measure": async (d: FableDemoDriver) => {
    await d.wait(600);
    await d.move(0.2, 0.7, 0);
    d.down();
    await d.move(0.56, 0.7, 1200);
    await d.move(0.8, 0.62, 1000);
    d.up();
    await d.wait(900);
    await d.move(0.62, 0.7, 500);
    d.down();
    await d.move(0.36, 0.7, 900);
    d.up();
    await d.wait(900);
    d.down();
    d.up();
    await d.wait(900);
  },
};

export function getFableEffect(id: string | null | undefined): FableEffect | null {
  if (!id) return null;
  return FABLE_EFFECTS.find((effect) => effect.id === id) ?? null;
}

export function defaultFableParams(effect: FableEffect): Record<string, FableEffectParamValue> {
  return Object.fromEntries(effect.params.map((param) => [param.key, param.value]));
}

export function mergeFableParams(
  effect: FableEffect,
  params?: FableEffectParams | null,
): Record<string, FableEffectParamValue> {
  return { ...defaultFableParams(effect), ...(params ?? {}) };
}

export function resolveFableCategoryName(cat: FableEffectCategory): string {
  return FABLE_EFFECT_CATEGORIES.find(([id]) => id === cat)?.[1] ?? "全部特效";
}

export function resolveFableEffectName(
  effect: FableEffect,
  locale: keyof FableEffectTranslation = "zh",
): string {
  return effect.nameI18n?.[locale] ?? effect.name;
}

export function resolveFableEffectHint(
  effect: FableEffect,
  locale: keyof FableEffectTranslation = "zh",
): string {
  return effect.hintI18n?.[locale] ?? FABLE_TRY_IT[effect.id] ?? "";
}

export function resolveFableParamLabel(
  param: FableEffectParam,
  locale: keyof FableEffectTranslation = "zh",
): string {
  return param.labelI18n?.[locale] ?? param.label;
}
