"use client";

/**
 * OpticalPrismCard
 *
 * Bower「黑曜石暗房」旗舰光学卡片。参考 React Bits 的 SpotlightCard、TiltedCard、BorderBeam，
 * 按暗房棚拍的光学逻辑重做。
 *
 * 视觉分 5 层，自下而上：
 * 1. 外部焦散光晕：只在 `aiActive` 时出现，透明度上限 0.18。
 * 2. 暗房表面：深色底、阳极氧化微粒噪点、内表面微聚光、斜向棚拍反光面。
 * 3. 内容层：`children`。
 * 4. 1px 边框层：静态细线、指针局部高光弧段、AI 珍珠棱镜弧光。三层共用同一个 1px 镂空蒙版。
 * 5. 顶部 1px 倒角高光线、`focus-visible` 光学外圈。
 *
 * 运行约定：
 * - 只依赖 `react`，不依赖任何动画库或工具库。
 * - 指针坐标、高光强弱、3D 倾角、反光面位移由同一个 RAF 循环驱动。循环直接写 DOM `style`，不调用 `setState`。
 * - 所有弹簧满足收敛条件后，循环自动停止。静止时不占 CPU。
 * - 棱镜弧光用 CSS 关键帧旋转，在合成线程运行。`aiActive` 为 `false` 或卡片离屏时，动画暂停。
 * - 倾角开启后，根节点的 `transform` 由组件接管。不要再通过 `style.transform` 设置它。
 *
 * @example
 * ```tsx
 * <OpticalPrismCard className="w-[360px] p-7" aiActive tabIndex={0}>
 *   <p className="text-[13px] text-[#9CD3FF]">Darkroom</p>
 *   <h3 className="mt-2 text-[17px] font-medium text-[#F4F9FF]">暗房导入</h3>
 * </OpticalPrismCard>
 * ```
 */

import {
  type CSSProperties,
  type HTMLAttributes,
  type ReactElement,
  type Ref,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
} from "react";

/* ------------------------------------------------------------------------------------------------
 * 公共类型
 * ---------------------------------------------------------------------------------------------- */

/** `OpticalPrismCard` 的属性。继承标准 `<div>` 属性。 */
export interface OpticalPrismCardProps extends HTMLAttributes<HTMLDivElement> {
  /** React 19 ref 透传，指向根 `<div>`。 */
  ref?: Ref<HTMLDivElement>;
  /** 圆角半径，单位 px。默认 `20`。 */
  radius?: number;
  /** 内容容器的类名。根节点的 `className` 管外框：尺寸、内边距、布局。 */
  contentClassName?: string;
  /** 内容容器的内联样式。 */
  contentStyle?: CSSProperties;
  /** 暗房表面背景，取任意 CSS `background` 值。默认是 `#11141B → #0C0E13 → #07080B` 纵向渐变，叠一层顶部冰青柔光。 */
  surfaceBackground?: string;

  /** 是否开启指针跟随的 1px 边框高光弧段。默认 `true`。 */
  borderGlowEnabled?: boolean;
  /** 边框高光的锐利内核半径，单位 px。默认 `135`。 */
  borderCoreRadius?: number;
  /** 边框高光的柔过渡外刃半径，单位 px。默认 `300`。小于内核半径时，按内核半径加 1 处理。 */
  borderSoftRadius?: number;
  /** 边框高光强度，范围 0–1。默认 `1`。 */
  borderIntensity?: number;

  /** 是否开启内表面微聚光。默认 `true`。 */
  spotlightEnabled?: boolean;
  /** 内表面微聚光的最大透明度，范围 0–1。默认 `0.06`。 */
  spotlightOpacity?: number;
  /** 内表面微聚光半径，单位 px。默认 `420`。 */
  spotlightRadius?: number;

  /** 是否开启 3D 微倾角。默认 `true`。触摸输入、粗指针设备、减弱动态效果时自动跳过。 */
  tiltEnabled?: boolean;
  /** 最大倾角，单位度。默认 `5`，范围 0–20。 */
  maxTiltDeg?: number;
  /** 透视距离，单位 px。默认 `1100`。 */
  perspective?: number;
  /** 悬停缩放倍数。默认 `1.012`，范围 1–1.08。只在倾角生效时使用。 */
  hoverScale?: number;
  /** 倾角弹簧刚度。默认 `170`，范围 20–1200。指针坐标与高光强度的弹簧按它等比推导。 */
  stiffness?: number;
  /**
   * 倾角弹簧阻尼。默认 `22`。
   * 取值低于临界阻尼的 20% 时按 20% 处理，高于临界阻尼的 150% 时按 150% 处理，保证数值稳定且一定收敛停帧。
   */
  damping?: number;

  /** 是否开启斜向棚拍反光面。默认 `true`。 */
  surfaceGlareEnabled?: boolean;
  /** 反光面最大透明度，范围 0–1。默认 `0.085`。 */
  glareOpacity?: number;

  /** 微粒噪点透明度，范围 0–0.2。默认 `0.035`。设为 `0` 时不渲染噪点层。 */
  grainOpacity?: number;
  /** 是否显示顶部 1px 倒角高光线。默认 `true`。 */
  bevelEnabled?: boolean;

  /** AI 激活态：沿 1px 边框扫掠一道珍珠棱镜弧光，并显示外部焦散光晕。默认 `false`。 */
  aiActive?: boolean;
  /** 棱镜弧光转一圈的秒数。默认 `7`，范围 1.5–60。 */
  prismSpeedSec?: number;
  /** 棱镜弧光强度，范围 0–1。默认 `1`。外部焦散光晕的透明度上限固定为 `0.18`。 */
  prismIntensity?: number;
  /** 棱镜弧光角宽，单位度。默认 `105`，范围 90–120。其余角度完全透明。 */
  prismArcDeg?: number;

  /** 根节点处于 `:focus-visible` 时是否显示光学外圈。默认 `true`。根节点需要可聚焦时，传入 `tabIndex`。 */
  focusRingEnabled?: boolean;
  /** Optional Bower vault accent hex tinting the prism aura and edge arc. */
  accentHex?: string | null;
}

/* ------------------------------------------------------------------------------------------------
 * 常量
 * ---------------------------------------------------------------------------------------------- */

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const COARSE_POINTER_QUERY = "(pointer: coarse)";

/** 弹簧积分子步长，单位秒。刚度与阻尼都有上限，这个步长下半隐式欧拉法保持稳定。 */
const SUBSTEP_S = 1 / 240;
/** 单帧最大时间步，单位秒。标签页切回时防止弹簧跳变。 */
const MAX_FRAME_DT_S = 1 / 20;

/** 收敛阈值：像素通道按 `|v| < 0.01 && |dx| < 0.01` 判断。 */
const EPS_PX = 0.01;
/** 收敛阈值：归一化通道（倾角、反光、高光）。0.001 × 5° = 0.005°，比 0.01° 更严。 */
const EPS_UNIT = 0.001;
/** 收敛阈值：缩放通道。 */
const EPS_SCALE = 0.0001;

/** 指针进入时高光强度低于这个值，就把光斑直接放到指针处，不从上次离开的位置滑过来。 */
const SNAP_BELOW = 0.04;
/** 反光面随倾角反向滑动的行程，单位是反光层自身尺寸的百分比。 */
const GLARE_TRAVEL_PCT = 14;
/** 减弱动态效果时，棱镜弧光固定的角度（左上斜角）。 */
const PRISM_STATIC_ANGLE_DEG = -45;
/** 外部焦散光晕透明度上限。 */
const AURA_OPACITY_CAP = 0.18;
/** 外部焦散光晕模糊半径，单位 px。 */
const AURA_BLUR_PX = 18;

const DEFAULT_SURFACE_BACKGROUND =
  "radial-gradient(120% 70% at 50% -12%, rgba(156, 211, 255, 0.055) 0%, rgba(156, 211, 255, 0) 62%), " +
  "linear-gradient(180deg, #11141B 0%, #0C0E13 46%, #07080B 100%)";

const SURFACE_SHADOW =
  "inset 0 1px 0 rgba(255, 255, 255, 0.025), " +
  "0 1px 1px rgba(0, 0, 0, 0.35), " +
  "0 14px 32px -14px rgba(0, 0, 0, 0.7), " +
  "0 44px 88px -44px rgba(0, 0, 0, 0.65)";

const HAIRLINE_GRADIENT =
  "linear-gradient(180deg, rgba(255, 255, 255, 0.13) 0%, rgba(255, 255, 255, 0.075) 30%, " +
  "rgba(255, 255, 255, 0.06) 72%, rgba(255, 255, 255, 0.085) 100%)";

const SPOTLIGHT_GRADIENT =
  "radial-gradient(circle closest-side, rgba(212, 238, 255, 1) 0%, rgba(198, 230, 255, 0.55) 38%, " +
  "rgba(156, 211, 255, 0.18) 66%, rgba(156, 211, 255, 0) 100%)";

const GLARE_GRADIENT =
  "linear-gradient(112deg, rgba(244, 249, 255, 0) 34%, rgba(244, 249, 255, 0.5) 44%, " +
  "rgba(232, 246, 255, 1) 48.5%, rgba(212, 238, 255, 0.45) 52.5%, rgba(212, 238, 255, 0) 62%)";

const BEVEL_GRADIENT =
  "linear-gradient(90deg, rgba(244, 249, 255, 0) 0%, rgba(244, 249, 255, 0.2) 20%, " +
  "rgba(244, 249, 255, 0.42) 50%, rgba(244, 249, 255, 0.2) 80%, rgba(244, 249, 255, 0) 100%)";

const FOCUS_RING_SHADOW =
  "0 0 0 1px rgba(212, 238, 255, 0.72), 0 0 0 4px rgba(156, 211, 255, 0.14), 0 0 22px rgba(156, 211, 255, 0.12)";

/* ------------------------------------------------------------------------------------------------
 * 内部类型
 * ---------------------------------------------------------------------------------------------- */

/** 一维弹簧：`x` 当前值，`v` 速度，`t` 目标值。 */
interface Spring {
  x: number;
  v: number;
  t: number;
}

/** RAF 循环的全部可变状态。只存在于 ref 中，从不进入 React 渲染。 */
interface SimulationState {
  /** 指针在卡片内的局部坐标，单位 px。 */
  px: Spring;
  py: Spring;
  /** 高光强度，0–1。 */
  hl: Spring;
  /** 反光面位移，归一化到 -1–1。 */
  gx: Spring;
  gy: Spring;
  /** 3D 倾角，归一化到 -1–1，乘以 `maxTiltDeg` 得到角度。 */
  tx: Spring;
  ty: Spring;
  /** 缩放。 */
  sc: Spring;
  /** 指针归一化坐标，-1–1。 */
  nx: number;
  ny: number;
  inside: boolean;
  dirty: boolean;
  snap: boolean;
  clientX: number;
  clientY: number;
  pointerType: string;
  /** 未变换的布局尺寸，由 ResizeObserver 写入。 */
  width: number;
  height: number;
  reducedMotion: boolean;
  coarsePointer: boolean;
  /** 组件是否写过根节点 `transform`。没写过就不清空，保留调用方的样式。 */
  ownsTransform: boolean;
  lastTime: number;
  raf: number;
}

/** 规范化后的配置。RAF 循环每帧读取它。 */
interface ResolvedConfig {
  borderGlowEnabled: boolean;
  borderSoftRadius: number;
  borderIntensity: number;
  spotlightEnabled: boolean;
  spotlightOpacity: number;
  spotlightRadius: number;
  tiltEnabled: boolean;
  maxTiltDeg: number;
  perspective: number;
  hoverScale: number;
  stiffness: number;
  damping: number;
  surfaceGlareEnabled: boolean;
  glareOpacity: number;
}

/** RAF 循环需要直接写入的 DOM 节点。 */
interface Parts {
  root: HTMLDivElement | null;
  slop: HTMLDivElement | null;
  arc: HTMLDivElement | null;
  spot: HTMLDivElement | null;
  glare: HTMLDivElement | null;
  prismSpin: HTMLDivElement | null;
  auraSpin: HTMLDivElement | null;
}

/* ------------------------------------------------------------------------------------------------
 * 工具函数
 * ---------------------------------------------------------------------------------------------- */

/** 服务端渲染时退回 `useEffect`，避免布局副作用在服务端执行。 */
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

function noop(): void {
  /* 空操作：组件卸载后 kick 指向这里。 */
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" ");
}

/** 把 `useId()` 的返回值清洗成只含 `[A-Za-z0-9_-]` 的安全标识，用作类名、关键帧名、SVG `id`。 */
function toSafeId(rawId: string): string {
  return `opc-${rawId.replace(/[^A-Za-z0-9_-]/g, "")}`;
}

/** 惰性初始化、引用稳定的可变对象。 */
function useLazyRef<T>(factory: () => T): T {
  const ref = useRef<T | null>(null);
  if (ref.current === null) {
    ref.current = factory();
  }
  return ref.current;
}

/** 把节点写入调用方的 ref。函数 ref 返回清理函数时，原样带回。 */
function assignRef<T>(ref: Ref<T> | undefined, value: T | null): (() => void) | undefined {
  if (typeof ref === "function") {
    const cleanup = ref(value);
    if (typeof cleanup === "function") {
      return () => {
        cleanup();
      };
    }
    return undefined;
  }
  if (ref) {
    ref.current = value;
  }
  return undefined;
}

function createSpring(value: number): Spring {
  return { x: value, v: 0, t: value };
}

function createSimulationState(): SimulationState {
  return {
    px: createSpring(0),
    py: createSpring(0),
    hl: createSpring(0),
    gx: createSpring(0),
    gy: createSpring(0),
    tx: createSpring(0),
    ty: createSpring(0),
    sc: createSpring(1),
    nx: 0,
    ny: 0,
    inside: false,
    dirty: false,
    snap: false,
    clientX: 0,
    clientY: 0,
    pointerType: "mouse",
    width: 0,
    height: 0,
    reducedMotion: false,
    coarsePointer: false,
    ownsTransform: false,
    lastTime: 0,
    raf: 0,
  };
}

/** 半隐式欧拉：先用加速度更新速度，再用新速度更新位置。 */
function stepSpring(spring: Spring, stiffness: number, damping: number, h: number): void {
  const acceleration = stiffness * (spring.t - spring.x) - damping * spring.v;
  spring.v += acceleration * h;
  spring.x += spring.v * h;
}

function springAtRest(spring: Spring, eps: number): boolean {
  return Math.abs(spring.v) < eps && Math.abs(spring.t - spring.x) < eps;
}

function settleSpring(spring: Spring): void {
  spring.x = spring.t;
  spring.v = 0;
}

function sameConfig(a: ResolvedConfig, b: ResolvedConfig): boolean {
  const keys = Object.keys(a) as Array<keyof ResolvedConfig>;
  return keys.every((key) => a[key] === b[key]);
}

/**
 * 当前指针是否允许 3D 倾角。
 * 触摸输入一律跳过。主指针为粗指针时，只放行鼠标（例如平板外接触控板）。
 */
function tiltAllowed(sim: SimulationState, cfg: ResolvedConfig): boolean {
  if (!cfg.tiltEnabled || cfg.maxTiltDeg <= 0 || sim.reducedMotion) return false;
  if (sim.pointerType === "touch") return false;
  if (sim.coarsePointer && sim.pointerType !== "mouse") return false;
  return true;
}

function parseAccentRgb(value: string | null | undefined): [number, number, number] | null {
  if (!value) return null;
  const match = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (!match?.[1]) return null;
  const hex = match[1];
  return [
    Number.parseInt(hex.slice(0, 2), 16),
    Number.parseInt(hex.slice(2, 4), 16),
    Number.parseInt(hex.slice(4, 6), 16),
  ];
}

/** 珍珠棱镜弧光：只占 `arcDeg` 度，暖香槟尾、银白亮核、冰青头，其余角度完全透明。 */
function buildPrismGradient(arcDeg: number, accentHex?: string | null): string {
  const at = (fraction: number): string => `${round(arcDeg * fraction, 3)}deg`;
  const accent = parseAccentRgb(accentHex);
  if (accent) {
    const c = (alpha: number): string => `rgba(${accent[0]}, ${accent[1]}, ${accent[2]}, ${alpha})`;
    return (
      `conic-gradient(from ${round(-arcDeg / 2, 3)}deg at 50% 50%, ` +
      `${c(0)} 0deg, ` +
      `${c(0.45)} ${at(0.2)}, ` +
      `${c(0.72)} ${at(0.34)}, ` +
      `${c(0.92)} ${at(0.44)}, ` +
      `${c(1)} ${at(0.5)}, ` +
      `${c(0.85)} ${at(0.6)}, ` +
      `${c(0.42)} ${at(0.78)}, ` +
      `${c(0)} ${at(1)}, ` +
      `${c(0)} 360deg)`
    );
  }
  return (
    `conic-gradient(from ${round(-arcDeg / 2, 3)}deg at 50% 50%, ` +
    "rgba(239, 224, 208, 0) 0deg, " +
    `rgba(239, 224, 208, 0.45) ${at(0.2)}, ` +
    `rgba(244, 229, 214, 0.72) ${at(0.34)}, ` +
    `rgba(232, 246, 255, 0.92) ${at(0.44)}, ` +
    `rgba(245, 250, 255, 1) ${at(0.5)}, ` +
    `rgba(212, 238, 255, 0.85) ${at(0.6)}, ` +
    `rgba(184, 226, 255, 0.42) ${at(0.78)}, ` +
    `rgba(184, 226, 255, 0) ${at(1)}, ` +
    "rgba(184, 226, 255, 0) 360deg)"
  );
}

/** 边框高光：锐利银冰内核 + 柔过渡二次刃口。`core` 与 `soft` 是半径，单位 px。 */
function buildArcGradient(core: number, soft: number, accentHex?: string | null): string {
  const edge = (core / soft) * 100;
  const at = (percent: number): string => `${round(percent, 3)}%`;
  const accent = parseAccentRgb(accentHex);
  if (accent) {
    const c = (alpha: number): string => `rgba(${accent[0]}, ${accent[1]}, ${accent[2]}, ${alpha})`;
    return (
      "radial-gradient(circle closest-side, " +
      `${c(1)} 0%, ` +
      `${c(0.92)} ${at(edge * 0.3)}, ` +
      `${c(0.62)} ${at(edge * 0.62)}, ` +
      `${c(0.26)} ${at(edge)}, ` +
      `${c(0.1)} ${at(edge + (100 - edge) * 0.4)}, ` +
      `${c(0)} 100%)`
    );
  }
  return (
    "radial-gradient(circle closest-side, " +
    "rgba(245, 250, 255, 1) 0%, " +
    `rgba(232, 246, 255, 0.92) ${at(edge * 0.3)}, ` +
    `rgba(212, 238, 255, 0.62) ${at(edge * 0.62)}, ` +
    `rgba(156, 211, 255, 0.26) ${at(edge)}, ` +
    `rgba(156, 211, 255, 0.1) ${at(edge + (100 - edge) * 0.4)}, ` +
    "rgba(156, 211, 255, 0) 100%)"
  );
}

/** 组件作用域内的样式：蒙版、关键帧、状态切换、媒体查询。所有选择器都带实例类名前缀。 */
function buildScopedCss(
  c: string,
  prismSpeedSec: number,
  prismOpacity: number,
  auraOpacity: number,
  focusRingEnabled: boolean,
): string {
  const rules: string[] = [
    `:where(.${c}){position:relative;isolation:isolate;color:#E6EBF2;-webkit-tap-highlight-color:transparent;}`,
    `.${c}__ring{padding:1px;box-sizing:border-box;` +
      "-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);" +
      "-webkit-mask-composite:xor;" +
      "mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);" +
      "mask-composite:exclude;}",
    `.${c}__light{mix-blend-mode:plus-lighter;}`,
    `.${c}__arc,.${c}__spot,.${c}__glare{opacity:0;}`,
    `@keyframes ${c}-spin{from{transform:translate(-50%,-50%) rotate(0deg);}to{transform:translate(-50%,-50%) rotate(360deg);}}`,
    `.${c}__spin{position:absolute;left:50%;top:50%;width:300%;aspect-ratio:1/1;` +
      "transform:translate(-50%,-50%) rotate(0deg);" +
      `animation:${c}-spin ${prismSpeedSec}s linear infinite;animation-play-state:paused;}`,
    `.${c}[data-opc-ai="on"]:not([data-opc-offscreen="true"]) .${c}__spin{animation-play-state:running;}`,
    `.${c}__prism,.${c}__aura{opacity:0;transition:opacity 720ms cubic-bezier(0.22,1,0.36,1);}`,
    `.${c}[data-opc-ai="on"] .${c}__prism{opacity:${prismOpacity};}`,
    `.${c}[data-opc-ai="on"] .${c}__aura{opacity:${auraOpacity};}`,
    `@media ${REDUCED_MOTION_QUERY}{` +
      `.${c}__spin{animation:none;transform:translate(-50%,-50%) rotate(${PRISM_STATIC_ANGLE_DEG}deg);}` +
      `.${c}__prism,.${c}__aura,.${c}__focus{transition:none;}}`,
    "@media (forced-colors: active){" +
      `.${c}__aura,.${c}__ring,.${c}__bevel,.${c}__grain,.${c}__spot,.${c}__glare{display:none;}` +
      `.${c}__surface{background:Canvas;border:1px solid CanvasText;box-shadow:none;}}`,
  ];
  if (focusRingEnabled) {
    rules.push(
      `.${c}:focus-visible{outline:none;}`,
      `.${c}__focus{opacity:0;transition:opacity 200ms ease;}`,
      `.${c}:focus-visible>.${c}__focus{opacity:1;}`,
    );
  }
  return rules.join("");
}

/* ------------------------------------------------------------------------------------------------
 * RAF 循环的各阶段（纯函数，只读写传入的对象）
 * ---------------------------------------------------------------------------------------------- */

/** 读取布局尺寸，写入旋转层尺寸与悬停容差带。只在挂载、尺寸变化、配置变化时调用。 */
function applyGeometry(parts: Parts, sim: SimulationState, cfg: ResolvedConfig): void {
  const { root } = parts;
  if (!root) return;
  const width = root.offsetWidth;
  const height = root.offsetHeight;
  sim.width = width;
  sim.height = height;

  // 旋转层边长取对角线，保证任意角度都覆盖整张卡片。
  const diagonal = Math.ceil(Math.hypot(width, height)) + 4;
  for (const spin of [parts.prismSpin, parts.auraSpin]) {
    if (spin) {
      spin.style.width = `${diagonal}px`;
      spin.style.height = `${diagonal}px`;
    }
  }

  // 悬停容差带：卡片倾斜后边缘向内收缩。容差带宽度等于最大收缩量加 2px，防止指针贴边时反复进出造成抖动。
  if (parts.slop) {
    const half = Math.max(width, height) / 2;
    const angle = (cfg.maxTiltDeg * Math.PI) / 180;
    const depth = half * Math.sin(angle);
    const shrink =
      half * (1 - Math.cos(angle)) + half * (1 - cfg.perspective / (cfg.perspective + depth));
    parts.slop.style.inset = `${-(Math.ceil(shrink) + 2)}px`;
  }
}

/** 指针在卡片内且允许倾角时，打开悬停容差带。 */
function syncHitSlop(parts: Parts, sim: SimulationState, cfg: ResolvedConfig): void {
  if (parts.slop) {
    parts.slop.style.pointerEvents = sim.inside && tiltAllowed(sim, cfg) ? "auto" : "";
  }
}

function setLive(root: HTMLDivElement | null, live: boolean): void {
  if (!root) return;
  if (live) {
    root.dataset.opcLive = "true";
  } else {
    delete root.dataset.opcLive;
  }
}

/** 根据指针状态设置各弹簧的目标值。只在指针移动或滚动后读取一次 `getBoundingClientRect`。 */
function resolveTargets(
  sim: SimulationState,
  cfg: ResolvedConfig,
  root: HTMLDivElement | null,
): void {
  if (!sim.inside) {
    sim.dirty = false;
    sim.hl.t = 0;
    sim.gx.t = 0;
    sim.gy.t = 0;
    sim.tx.t = 0;
    sim.ty.t = 0;
    sim.sc.t = 1;
    return;
  }

  if (sim.dirty && root) {
    const rect = root.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const width = sim.width > 0 ? sim.width : rect.width;
      const height = sim.height > 0 ? sim.height : rect.height;
      // 包围盒含倾斜变换；按比例换算回未变换的局部坐标。
      const localX = ((sim.clientX - rect.left) / rect.width) * width;
      const localY = ((sim.clientY - rect.top) / rect.height) * height;
      sim.px.t = localX;
      sim.py.t = localY;
      sim.nx = clamp((localX / width) * 2 - 1, -1, 1);
      sim.ny = clamp((localY / height) * 2 - 1, -1, 1);
      if (sim.snap) {
        settleSpring(sim.px);
        settleSpring(sim.py);
        sim.snap = false;
      }
    }
    sim.dirty = false;
  }

  const motion = !sim.reducedMotion;
  const tilt = tiltAllowed(sim, cfg);
  sim.hl.t = 1;
  sim.gx.t = motion ? sim.nx : 0;
  sim.gy.t = motion ? sim.ny : 0;
  sim.tx.t = tilt ? sim.nx : 0;
  sim.ty.t = tilt ? sim.ny : 0;
  sim.sc.t = tilt ? cfg.hoverScale : 1;
}

/** 推进全部弹簧。倾角、反光、缩放共用同一组参数，因此离开卡片后同步回弹归零。 */
function integrate(sim: SimulationState, cfg: ResolvedConfig, dt: number): void {
  if (dt <= 0) return;
  const steps = Math.max(1, Math.ceil(dt / SUBSTEP_S));
  const h = dt / steps;

  const kTilt = cfg.stiffness;
  const cTilt = cfg.damping;
  // 指针坐标：更快、阻尼比固定 0.9，跟手但没有锯齿。
  const kPointer = kTilt * 2.2;
  const cPointer = 1.8 * Math.sqrt(kPointer);
  // 高光强度：临界阻尼，亮起与熄灭都不过冲。
  const kLight = kTilt * 0.85;
  const cLight = 2 * Math.sqrt(kLight);

  for (let i = 0; i < steps; i += 1) {
    stepSpring(sim.px, kPointer, cPointer, h);
    stepSpring(sim.py, kPointer, cPointer, h);
    stepSpring(sim.hl, kLight, cLight, h);
    stepSpring(sim.gx, kTilt, cTilt, h);
    stepSpring(sim.gy, kTilt, cTilt, h);
    stepSpring(sim.tx, kTilt, cTilt, h);
    stepSpring(sim.ty, kTilt, cTilt, h);
    stepSpring(sim.sc, kTilt, cTilt, h);
  }
}

function atRest(sim: SimulationState): boolean {
  return (
    springAtRest(sim.px, EPS_PX) &&
    springAtRest(sim.py, EPS_PX) &&
    springAtRest(sim.hl, EPS_UNIT) &&
    springAtRest(sim.gx, EPS_UNIT) &&
    springAtRest(sim.gy, EPS_UNIT) &&
    springAtRest(sim.tx, EPS_UNIT) &&
    springAtRest(sim.ty, EPS_UNIT) &&
    springAtRest(sim.sc, EPS_SCALE)
  );
}

function settleAll(sim: SimulationState): void {
  settleSpring(sim.px);
  settleSpring(sim.py);
  settleSpring(sim.hl);
  settleSpring(sim.gx);
  settleSpring(sim.gy);
  settleSpring(sim.tx);
  settleSpring(sim.ty);
  settleSpring(sim.sc);
}

/** 把弹簧当前值写入 DOM。只写 `transform` 与 `opacity`，不触发布局。 */
function paint(parts: Parts, sim: SimulationState, cfg: ResolvedConfig): void {
  const light = clamp(sim.hl.x, 0, 1);

  if (parts.arc) {
    const r = cfg.borderSoftRadius;
    parts.arc.style.transform = `translate3d(${(sim.px.x - r).toFixed(2)}px, ${(sim.py.x - r).toFixed(2)}px, 0)`;
    parts.arc.style.opacity = cfg.borderGlowEnabled
      ? (light * cfg.borderIntensity).toFixed(4)
      : "0";
  }

  if (parts.spot) {
    const r = cfg.spotlightRadius;
    parts.spot.style.transform = `translate3d(${(sim.px.x - r).toFixed(2)}px, ${(sim.py.x - r).toFixed(2)}px, 0)`;
    parts.spot.style.opacity = cfg.spotlightEnabled
      ? (light * cfg.spotlightOpacity).toFixed(4)
      : "0";
  }

  if (parts.glare) {
    // 反光面与指针反向滑动；倾得越深，光泽越亮。
    const magnitude = Math.min(1, Math.hypot(sim.gx.x, sim.gy.x));
    parts.glare.style.transform = `translate3d(${(-sim.gx.x * GLARE_TRAVEL_PCT).toFixed(3)}%, ${(-sim.gy.x * GLARE_TRAVEL_PCT).toFixed(3)}%, 0)`;
    parts.glare.style.opacity = cfg.surfaceGlareEnabled
      ? (cfg.glareOpacity * light * (0.4 + 0.6 * magnitude)).toFixed(4)
      : "0";
  }

  if (parts.root) {
    // 指针在右侧时右缘后退，在下方时下缘后退：光标所在处被轻轻按下。
    const rotateX = -sim.ty.x * cfg.maxTiltDeg;
    const rotateY = sim.tx.x * cfg.maxTiltDeg;
    const scale = sim.sc.x;
    const identity =
      Math.abs(rotateX) < 0.001 && Math.abs(rotateY) < 0.001 && Math.abs(scale - 1) < EPS_SCALE;
    if (!identity) {
      parts.root.style.transform =
        `perspective(${cfg.perspective}px) rotateX(${rotateX.toFixed(3)}deg) rotateY(${rotateY.toFixed(3)}deg) ` +
        `scale3d(${scale.toFixed(4)}, ${scale.toFixed(4)}, 1)`;
      sim.ownsTransform = true;
    } else if (sim.ownsTransform) {
      // 回到静止后移除 3D 变换，让文字回到像素对齐的清晰渲染。
      parts.root.style.transform = "";
      sim.ownsTransform = false;
    }
  }
}

/* ------------------------------------------------------------------------------------------------
 * 组件
 * ---------------------------------------------------------------------------------------------- */

/**
 * Bower 旗舰光学卡片。
 *
 * - 指针跟随的 1px 局部边框高光弧段，加内表面微聚光。
 * - 物理阻尼 3D 微倾角，加反向滑动的棚拍反光面。
 * - `useId()` 隔离的 SVG 微粒噪点，加顶部 1px 倒角高光线。
 * - `aiActive` 时显示单道 90°–120° 珍珠棱镜弧光与外部焦散光晕。
 */
export function OpticalPrismCard(props: OpticalPrismCardProps): ReactElement {
  const {
    ref,
    children,
    className,
    style,
    radius = 20,
    contentClassName,
    contentStyle,
    surfaceBackground = DEFAULT_SURFACE_BACKGROUND,
    borderGlowEnabled = true,
    borderCoreRadius = 135,
    borderSoftRadius = 300,
    borderIntensity = 1,
    spotlightEnabled = true,
    spotlightOpacity = 0.06,
    spotlightRadius = 420,
    tiltEnabled = true,
    maxTiltDeg = 5,
    perspective = 1100,
    hoverScale = 1.012,
    stiffness = 170,
    damping = 22,
    surfaceGlareEnabled = true,
    glareOpacity = 0.085,
    grainOpacity = 0.035,
    bevelEnabled = true,
    aiActive = false,
    prismSpeedSec = 7,
    prismIntensity = 1,
    prismArcDeg = 105,
    focusRingEnabled = true,
    accentHex = null,
    ...rest
  } = props;

  /* ---------- 标识 ---------- */
  const uid = toSafeId(useId());
  const grainFilterId = `${uid}-grain`;

  /* ---------- 规范化数值 ---------- */
  const r = Math.max(0, finiteOr(radius, 20));
  const coreRadius = clamp(finiteOr(borderCoreRadius, 135), 8, 1600);
  const softRadius = Math.max(coreRadius + 1, clamp(finiteOr(borderSoftRadius, 300), 8, 2400));
  const spotRadius = clamp(finiteOr(spotlightRadius, 420), 40, 2400);
  const stiffnessValue = clamp(finiteOr(stiffness, 170), 20, 1200);
  const criticalDamping = 2 * Math.sqrt(stiffnessValue);
  const dampingValue = clamp(finiteOr(damping, 22), criticalDamping * 0.2, criticalDamping * 1.5);
  const grain = clamp(finiteOr(grainOpacity, 0.035), 0, 0.2);
  const arcDeg = clamp(finiteOr(prismArcDeg, 105), 90, 120);
  const spinSeconds = round(clamp(finiteOr(prismSpeedSec, 7), 1.5, 60), 3);
  const prismStrength = clamp(finiteOr(prismIntensity, 1), 0, 1);
  const prismOpacity = round(0.92 * prismStrength, 4);
  const auraOpacity = round(Math.min(AURA_OPACITY_CAP, 0.13 * prismStrength), 4);
  const bevelInset = round(r * 0.9, 2);

  const cfg: ResolvedConfig = {
    borderGlowEnabled,
    borderSoftRadius: softRadius,
    borderIntensity: clamp(finiteOr(borderIntensity, 1), 0, 1),
    spotlightEnabled,
    spotlightOpacity: clamp(finiteOr(spotlightOpacity, 0.06), 0, 1),
    spotlightRadius: spotRadius,
    tiltEnabled,
    maxTiltDeg: clamp(finiteOr(maxTiltDeg, 5), 0, 20),
    perspective: clamp(finiteOr(perspective, 1100), 200, 6000),
    hoverScale: clamp(finiteOr(hoverScale, 1.012), 1, 1.08),
    stiffness: stiffnessValue,
    damping: dampingValue,
    surfaceGlareEnabled,
    glareOpacity: clamp(finiteOr(glareOpacity, 0.085), 0, 1),
  };

  /* ---------- 渲染期派生的样式字符串 ---------- */
  const prismGradient = buildPrismGradient(arcDeg, accentHex);
  const arcGradient = buildArcGradient(coreRadius, softRadius, accentHex);
  const scopedCss = buildScopedCss(uid, spinSeconds, prismOpacity, auraOpacity, focusRingEnabled);

  /* ---------- refs ---------- */
  const rootRef = useRef<HTMLDivElement>(null);
  const slopRef = useRef<HTMLDivElement>(null);
  const arcRef = useRef<HTMLDivElement>(null);
  const spotRef = useRef<HTMLDivElement>(null);
  const glareRef = useRef<HTMLDivElement>(null);
  const prismSpinRef = useRef<HTMLDivElement>(null);
  const auraSpinRef = useRef<HTMLDivElement>(null);

  const sim = useLazyRef(createSimulationState);
  const cfgRef = useRef<ResolvedConfig>(cfg);
  const kickRef = useRef<() => void>(noop);

  const readParts = useCallback(
    (): Parts => ({
      root: rootRef.current,
      slop: slopRef.current,
      arc: arcRef.current,
      spot: spotRef.current,
      glare: glareRef.current,
      prismSpin: prismSpinRef.current,
      auraSpin: auraSpinRef.current,
    }),
    [],
  );

  /** 同时写入内部 ref 与调用方 ref。兼容 React 19 的 ref 清理函数。 */
  const mergedRef = useCallback(
    (node: HTMLDivElement | null): (() => void) => {
      rootRef.current = node;
      const userCleanup = assignRef(ref, node);
      return () => {
        rootRef.current = null;
        if (userCleanup) {
          userCleanup();
        } else {
          assignRef(ref, null);
        }
      };
    },
    [ref],
  );

  /* ---------- 配置变化：同步给 RAF 循环 ---------- */
  useIsomorphicLayoutEffect(() => {
    const previous = cfgRef.current;
    cfgRef.current = cfg;
    if (sameConfig(previous, cfg)) return;
    const parts = readParts();
    applyGeometry(parts, sim, cfg);
    syncHitSlop(parts, sim, cfg);
    sim.dirty = true;
    kickRef.current();
  });

  /* ---------- 挂载：监听器、观察器、RAF 循环 ---------- */
  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof window === "undefined") return undefined;

    const tick = (now: number): void => {
      sim.raf = 0;
      const cfgNow = cfgRef.current;
      const parts = readParts();
      const dt = sim.lastTime > 0 ? clamp((now - sim.lastTime) / 1000, 0, MAX_FRAME_DT_S) : 1 / 60;
      sim.lastTime = now;

      resolveTargets(sim, cfgNow, parts.root);
      integrate(sim, cfgNow, dt);
      const rest = atRest(sim);
      if (rest) settleAll(sim);
      paint(parts, sim, cfgNow);

      if (rest) {
        // 全部收敛：停帧，静止时不占 CPU。
        sim.lastTime = 0;
        setLive(parts.root, false);
        return;
      }
      sim.raf = window.requestAnimationFrame(tick);
    };

    const kick = (): void => {
      if (sim.raf !== 0) return;
      setLive(rootRef.current, true);
      sim.lastTime = 0;
      sim.raf = window.requestAnimationFrame(tick);
    };
    kickRef.current = kick;

    const enter = (event: PointerEvent): void => {
      sim.pointerType = event.pointerType;
      sim.clientX = event.clientX;
      sim.clientY = event.clientY;
      if (!sim.inside && sim.hl.x < SNAP_BELOW) sim.snap = true;
      sim.inside = true;
      sim.dirty = true;
      syncHitSlop(readParts(), sim, cfgRef.current);
      kick();
    };

    const move = (event: PointerEvent): void => {
      if (!sim.inside) {
        enter(event);
        return;
      }
      sim.pointerType = event.pointerType;
      sim.clientX = event.clientX;
      sim.clientY = event.clientY;
      sim.dirty = true;
      kick();
    };

    const leave = (): void => {
      if (!sim.inside) return;
      sim.inside = false;
      sim.dirty = false;
      syncHitSlop(readParts(), sim, cfgRef.current);
      kick();
    };

    const release = (event: PointerEvent): void => {
      // 触摸抬起后熄灭，防止高光或倾角卡住。
      if (event.pointerType === "touch") leave();
    };

    const onScroll = (): void => {
      // 页面滚动时卡片相对指针移动，需要重新换算局部坐标。
      if (!sim.inside) return;
      sim.dirty = true;
      kick();
    };

    const reduceQuery =
      typeof window.matchMedia === "function" ? window.matchMedia(REDUCED_MOTION_QUERY) : null;
    const coarseQuery =
      typeof window.matchMedia === "function" ? window.matchMedia(COARSE_POINTER_QUERY) : null;
    const syncMedia = (): void => {
      sim.reducedMotion = reduceQuery ? reduceQuery.matches : false;
      sim.coarsePointer = coarseQuery ? coarseQuery.matches : false;
    };
    const onMediaChange = (): void => {
      syncMedia();
      sim.dirty = true;
      syncHitSlop(readParts(), sim, cfgRef.current);
      kick();
    };
    syncMedia();

    const listenerOptions: AddEventListenerOptions = { passive: true };
    root.addEventListener("pointerenter", enter, listenerOptions);
    root.addEventListener("pointermove", move, listenerOptions);
    root.addEventListener("pointerleave", leave, listenerOptions);
    root.addEventListener("pointerup", release, listenerOptions);
    root.addEventListener("pointercancel", leave, listenerOptions);
    window.addEventListener("blur", leave);
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });
    reduceQuery?.addEventListener("change", onMediaChange);
    coarseQuery?.addEventListener("change", onMediaChange);

    applyGeometry(readParts(), sim, cfgRef.current);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        applyGeometry(readParts(), sim, cfgRef.current);
      });
      resizeObserver.observe(root);
    }

    // 离屏时暂停棱镜弧光的 CSS 动画。
    let intersectionObserver: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      intersectionObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              delete root.dataset.opcOffscreen;
            } else {
              root.dataset.opcOffscreen = "true";
            }
          }
        },
        { rootMargin: "120px" },
      );
      intersectionObserver.observe(root);
    }

    return () => {
      if (sim.raf !== 0) {
        window.cancelAnimationFrame(sim.raf);
        sim.raf = 0;
      }
      sim.lastTime = 0;
      sim.inside = false;
      kickRef.current = noop;

      root.removeEventListener("pointerenter", enter);
      root.removeEventListener("pointermove", move);
      root.removeEventListener("pointerleave", leave);
      root.removeEventListener("pointerup", release);
      root.removeEventListener("pointercancel", leave);
      window.removeEventListener("blur", leave);
      window.removeEventListener("scroll", onScroll, { capture: true });
      reduceQuery?.removeEventListener("change", onMediaChange);
      coarseQuery?.removeEventListener("change", onMediaChange);

      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();

      setLive(root, false);
      delete root.dataset.opcOffscreen;
    };
  }, [readParts, sim]);

  /* ---------- 结构 ---------- */
  const layerRadius: CSSProperties = { borderRadius: "inherit" };

  return (
    <div
      {...rest}
      ref={mergedRef}
      className={cx(uid, className)}
      style={{ borderRadius: r, ...style }}
      data-opc-ai={aiActive ? "on" : "off"}
    >
      <style>{scopedCss}</style>

      {/* 悬停容差带：只在倾角生效时接收指针，消除贴边抖动。 */}
      <div
        ref={slopRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={layerRadius}
      />

      {/* 1. 外部焦散光晕（AI 激活态） */}
      <div
        aria-hidden="true"
        className={cx(`${uid}__aura`, "pointer-events-none absolute inset-0 overflow-hidden")}
        style={{ ...layerRadius, filter: `blur(${AURA_BLUR_PX}px)` }}
      >
        <div
          ref={auraSpinRef}
          className={`${uid}__spin`}
          style={{ backgroundImage: prismGradient }}
        />
      </div>

      {/* 2. 暗房表面 */}
      <div
        aria-hidden="true"
        className={cx(`${uid}__surface`, "pointer-events-none absolute inset-0 overflow-hidden")}
        style={{ ...layerRadius, background: surfaceBackground, boxShadow: SURFACE_SHADOW }}
      >
        {grain > 0 ? (
          <svg
            aria-hidden="true"
            focusable="false"
            className={cx(`${uid}__grain`, "absolute inset-0 h-full w-full mix-blend-overlay")}
            width="100%"
            height="100%"
            style={{ opacity: grain }}
          >
            <filter
              id={grainFilterId}
              x="0"
              y="0"
              width="100%"
              height="100%"
              colorInterpolationFilters="sRGB"
            >
              <feTurbulence
                type="fractalNoise"
                baseFrequency="0.82"
                numOctaves={3}
                stitchTiles="stitch"
              />
              <feColorMatrix type="saturate" values="0" />
            </filter>
            <rect width="100%" height="100%" filter={`url(#${grainFilterId})`} />
          </svg>
        ) : null}

        <div
          ref={spotRef}
          className={cx(`${uid}__spot`, "absolute left-0 top-0")}
          style={{
            width: spotRadius * 2,
            height: spotRadius * 2,
            borderRadius: "50%",
            backgroundImage: SPOTLIGHT_GRADIENT,
          }}
        />

        <div
          ref={glareRef}
          className={cx(`${uid}__glare`, "absolute mix-blend-screen")}
          style={{
            left: "-50%",
            top: "-50%",
            width: "200%",
            height: "200%",
            backgroundImage: GLARE_GRADIENT,
          }}
        />
      </div>

      {/* 3. 内容 */}
      <div className={cx("relative", contentClassName)} style={{ zIndex: 1, ...contentStyle }}>
        {children}
      </div>

      {/* 4a. 1px 静态细线 */}
      <div
        aria-hidden="true"
        className={cx(`${uid}__ring`, "pointer-events-none absolute inset-0")}
        style={{ ...layerRadius, zIndex: 2, backgroundImage: HAIRLINE_GRADIENT }}
      />

      {/* 4b. 指针局部 1px 高光弧段 */}
      <div
        aria-hidden="true"
        className={cx(
          `${uid}__ring`,
          `${uid}__light`,
          "pointer-events-none absolute inset-0 overflow-hidden",
        )}
        style={{ ...layerRadius, zIndex: 2 }}
      >
        <div
          ref={arcRef}
          className={cx(`${uid}__arc`, "absolute left-0 top-0")}
          style={{
            width: softRadius * 2,
            height: softRadius * 2,
            borderRadius: "50%",
            backgroundImage: arcGradient,
          }}
        />
      </div>

      {/* 4c. AI 珍珠棱镜弧光（单道，90°–120°） */}
      <div
        aria-hidden="true"
        className={cx(
          `${uid}__ring`,
          `${uid}__light`,
          `${uid}__prism`,
          "pointer-events-none absolute inset-0 overflow-hidden",
        )}
        style={{ ...layerRadius, zIndex: 2 }}
      >
        <div
          ref={prismSpinRef}
          className={`${uid}__spin`}
          style={{ backgroundImage: prismGradient }}
        />
      </div>

      {/* 5a. 顶部 1px 倒角高光线 */}
      {bevelEnabled ? (
        <div
          aria-hidden="true"
          className={cx(`${uid}__bevel`, "pointer-events-none absolute top-0")}
          style={{
            left: bevelInset,
            right: bevelInset,
            height: 1,
            zIndex: 2,
            backgroundImage: BEVEL_GRADIENT,
          }}
        />
      ) : null}

      {/* 5b. focus-visible 光学外圈 */}
      {focusRingEnabled ? (
        <div
          aria-hidden="true"
          className={cx(`${uid}__focus`, "pointer-events-none absolute")}
          style={{ inset: -3, borderRadius: r + 3, zIndex: 2, boxShadow: FOCUS_RING_SHADOW }}
        />
      ) : null}
    </div>
  );
}

export default OpticalPrismCard;
