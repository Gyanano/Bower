"use client";

/**
 * MagneticDockPill
 * ================
 * Bower v3 · Obsidian Darkroom flagship capsule control.
 *
 * Lineage: React Bits `Magnet` (pointer magnetism) and `StarBorder` (travelling
 * edge light), rebuilt from first principles for a studio-lit, hairline-precise
 * capsule that can live on the marketing site, inside the Electron desktop app
 * and in the public share gallery with zero extra dependencies.
 *
 * Feedback layers
 * 1. Magnetic spring and inner optical parallax. A capsule-conformal capture
 *    field (computed, not a DOM hit area, so neighbouring dock items stay
 *    clickable) pulls the shell through a C2-smooth radial falloff. The label
 *    layer leads the shell by `parallaxRatio`, which reads as optical depth.
 * 2. Perimeter-hugging micro-filament. A 1px SVG capsule measured by
 *    ResizeObserver with `pathLength=100`. Stacked dash layers share one dash
 *    offset animation and form an 18% fading ice-silver filament with a 4%
 *    high-density core and a needle tip, travelling at constant speed along
 *    both straight edges and both semicircular ends.
 * 3. Optical shutter compression. A pointer press or Enter/Space compresses the
 *    shell to `pressScale` through a damped spring, closes a faint inset shadow,
 *    sweeps one clean diagonal iris glint, and releases on a critically damped
 *    spring.
 *
 * Engineering contract
 * - Only `react` is imported. Tailwind provides structural utilities that are
 *   identical in v3 and v4. Precise visuals live in SVG, inline styles, CSS
 *   variables and one namespaced stylesheet that React 19 hoists and
 *   deduplicates (`<style href precedence>`).
 * - Every SVG `<defs>` id is derived from `useId()` and sanitised, so an
 *   unlimited number of instances can coexist on one page. Pages that mount
 *   several React roots should give each root its own `identifierPrefix`.
 * - Continuous motion runs in one requestAnimationFrame loop per instance. The
 *   loop writes `style.transform` and `style.opacity` directly and never calls
 *   React `setState`. The loop stops once every spring settles
 *   (|v| < 0.01 and |x - target| < 0.01 for pixel channels), so an idle pill
 *   costs 0% CPU. Unmount releases every RAF handle, observer, Web Animation
 *   and listener.
 * - SSR safe: render never touches the DOM. Media queries resolve through
 *   `useSyncExternalStore` with a server snapshot of `false`.
 * - `(prefers-reduced-motion: reduce)` is tracked live. Magnetism, filament and
 *   glint switch off. A static 1px silver top edge and tonal press feedback
 *   replace them.
 * - `(pointer: coarse)` disables hover magnetism and keeps the shutter press.
 * - Tailwind must scan this file (v4 does this automatically; in v3 add the
 *   component folder to `content`).
 *
 * Usage
 *   <MagneticDockPill variant="pearl" size="lg" href="/download" trailingIcon={<ArrowIcon />}>
 *     Download Bower
 *   </MagneticDockPill>
 *
 *   <MagneticDockPill variant="obsidian" leadingIcon={<SparkIcon />} onClick={openPalette}>
 *     Command
 *   </MagneticDockPill>
 */

import type {
  AnchorHTMLAttributes,
  ButtonHTMLAttributes,
  CSSProperties,
  HTMLAttributeAnchorTarget,
  JSX,
  MouseEventHandler,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
  PointerEvent as ReactPointerEvent,
  Ref,
  RefCallback,
} from "react";
import {
  createElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

/* -------------------------------------------------------------------------- */
/*                                 Public API                                 */
/* -------------------------------------------------------------------------- */

/**
 * Surface treatment.
 * - `obsidian`: darkroom primary control, graphite body with a studio softbox falloff.
 * - `glass`: smoked optical glass with a backdrop blur, for floating docks and toolbars.
 * - `pearl`: high-contrast pearl-white primary call to action.
 */
export type MagneticDockPillVariant = "obsidian" | "glass" | "pearl";

/** Capsule height scale: `sm` 32px, `md` 40px, `lg` 48px. */
export type MagneticDockPillSize = "sm" | "md" | "lg";

/**
 * Filament visibility policy.
 * - `always`: the filament orbits at rest; hover brightens it and speeds it up.
 * - `hover`: the filament appears only on hover or keyboard focus; otherwise its animation is paused.
 * - `idle`: the filament orbits at rest and fades out while the pill is hovered or pressed.
 * A loading pill always shows the filament at loading cadence.
 */
export type MagneticDockPillFilamentMode = "always" | "hover" | "idle";

/** `data-*` attributes accepted by the native passthrough props. */
export type MagneticDockPillDataAttributes = {
  [key: `data-${string}`]: string | number | boolean | undefined;
};

type OwnedNativeKey =
  | "children"
  | "className"
  | "style"
  | "disabled"
  | "href"
  | "type"
  | "onClick"
  | "dangerouslySetInnerHTML";

/** Extra native attributes and handlers forwarded to the `<button>` element. */
export type MagneticDockPillButtonNativeProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  OwnedNativeKey
> &
  MagneticDockPillDataAttributes;

/** Extra native attributes and handlers forwarded to the `<a>` element. */
export type MagneticDockPillAnchorNativeProps = Omit<
  AnchorHTMLAttributes<HTMLAnchorElement>,
  OwnedNativeKey | "target" | "rel" | "download"
> &
  MagneticDockPillDataAttributes;

/** Props shared by the button mode and the link mode. */
export interface MagneticDockPillBaseProps {
  /** Visible label. Keep it short: the capsule never wraps. */
  children?: ReactNode;
  /** Surface treatment. Default `'obsidian'`. */
  variant?: MagneticDockPillVariant;
  /** Capsule height scale. Default `'md'`. */
  size?: MagneticDockPillSize;
  /** Icon before the label. A child `<svg>` is sized to the icon box automatically. */
  leadingIcon?: ReactNode;
  /** Icon after the label. It nudges 2px forward on hover. */
  trailingIcon?: ReactNode;
  /** Disables the control. Buttons use the native `disabled`; links drop `href` and leave the tab order. */
  disabled?: boolean;
  /**
   * Busy state. The label fades out (its width is kept), a three-dot shutter
   * pulse appears, the filament runs at loading cadence, clicks are blocked and
   * focus is kept.
   */
  loading?: boolean;
  /** Screen-reader text announced with the label while `loading`. Default `'Loading'`. */
  loadingLabel?: string;
  /** Stretches the capsule to the width of its container. Default `false`. */
  fullWidth?: boolean;
  /** Width of the invisible capture field around the capsule edge, in px. Default `36`. */
  magnetPadding?: number;
  /** Maximum shell displacement, in px. `0` turns magnetism off. Default `10`. */
  maxOffset?: number;
  /** Magnetic spring stiffness (mass = 1). Default `170`. */
  stiffness?: number;
  /** Magnetic spring damping (mass = 1). Default `18`, a damping ratio of about 0.69. */
  damping?: number;
  /** Label travel relative to the shell. `1` locks the label to the shell. Default `1.32`. */
  parallaxRatio?: number;
  /** Shell scale at full shutter compression. Clamped to 0.8 to 1. Default `0.966`. */
  pressScale?: number;
  /** Filament visibility policy. Default `'always'`. */
  filamentMode?: MagneticDockPillFilamentMode;
  /** Seconds for one filament orbit at rest. Default `4.8`. */
  filamentSpeedSec?: number;
  /**
   * Starting position of the filament on the perimeter, 0 to 1. By default a
   * stable value is derived from the instance id, so the pills in one dock do
   * not orbit in lockstep.
   */
  filamentPhase?: number;
  /** Colour of the gap ring between the two focus rings. Match the page background. Default `'#07080B'`. */
  ringGapColor?: string;
  /** Optional Bower vault accent hex tinting the perimeter filament. */
  accentHex?: string | null;
  /** Class names for the outer layout box (margins, grid placement). */
  className?: string;
  /** Inline style for the outer layout box. */
  style?: CSSProperties;
  /** Class names for the interactive capsule element itself. */
  pillClassName?: string;
  /** `id` of the interactive element. */
  id?: string;
  /** `title` of the interactive element. */
  title?: string;
  /** Accessible name. Required when the pill shows only an icon. */
  "aria-label"?: string;
}

/** Button mode: rendered as `<button type="button">` unless `type` says otherwise. */
export interface MagneticDockPillButtonProps extends MagneticDockPillBaseProps {
  href?: undefined;
  /** Native button type. Default `'button'`. */
  type?: "button" | "submit" | "reset";
  onClick?: MouseEventHandler<HTMLButtonElement>;
  /** React 19 ref-as-prop, attached to the `<button>`. */
  ref?: Ref<HTMLButtonElement>;
  /** Extra native attributes and handlers. Handlers run before the pill's own handlers. */
  buttonProps?: MagneticDockPillButtonNativeProps;
  target?: undefined;
  rel?: undefined;
  download?: undefined;
  anchorProps?: undefined;
}

/** Link mode: rendered as `<a href>`. */
export interface MagneticDockPillLinkProps extends MagneticDockPillBaseProps {
  /** Destination URL. Passing it switches the pill to link mode. */
  href: string;
  /** Browsing context. `_blank` adds `rel="noopener noreferrer"` unless `rel` is given. */
  target?: HTMLAttributeAnchorTarget;
  rel?: string;
  download?: boolean | string;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
  /** React 19 ref-as-prop, attached to the `<a>`. */
  ref?: Ref<HTMLAnchorElement>;
  /** Extra native attributes and handlers. Handlers run before the pill's own handlers. */
  anchorProps?: MagneticDockPillAnchorNativeProps;
  type?: undefined;
  buttonProps?: undefined;
}

/** Props of {@link MagneticDockPill}: button mode without `href`, link mode with `href`. */
export type MagneticDockPillProps = MagneticDockPillButtonProps | MagneticDockPillLinkProps;

/* -------------------------------------------------------------------------- */
/*                               Design tokens                                */
/* -------------------------------------------------------------------------- */

interface SizeToken {
  readonly height: number;
  readonly padX: number;
  readonly gap: number;
  readonly fontSize: number;
  readonly icon: number;
  readonly tracking: string;
  readonly dotGap: number;
}

const SIZE_TOKENS: Readonly<Record<MagneticDockPillSize, SizeToken>> = {
  sm: { height: 32, padX: 14, gap: 6, fontSize: 13, icon: 14, tracking: "-0.003em", dotGap: 3 },
  md: { height: 40, padX: 18, gap: 8, fontSize: 14, icon: 16, tracking: "-0.006em", dotGap: 4 },
  lg: { height: 48, padX: 22, gap: 10, fontSize: 15, icon: 18, tracking: "-0.01em", dotGap: 5 },
};

interface FilamentTone {
  /** Tail tints from the far end of the filament to the head: pearl prism dispersion. */
  readonly tail: readonly [string, string, string, string];
  readonly core: string;
  readonly tip: string;
  readonly glow: string;
  readonly glowOpacity: number;
  /** Multiplier for the tail layer opacities. */
  readonly gain: number;
}

interface VariantTone {
  readonly text: string;
  readonly textShadow: string;
  readonly surface: string;
  readonly surfaceInset: string;
  readonly backdrop: string | undefined;
  readonly hoverTone: string;
  readonly pressTone: string;
  readonly pressInset: string;
  readonly dropShadow: string;
  readonly specular: string;
  readonly glint: string;
  readonly glintBlend: CSSProperties["mixBlendMode"];
  readonly hairline: string;
  readonly hairlineHover: string;
  readonly edgeStops: readonly [string, string, string];
  readonly filament: FilamentTone;
}

const ICE_FILAMENT: FilamentTone = {
  tail: ["#F4E5D6", "#DBD7FF", "#C6E6FF", "#E8F6FF"],
  core: "#F4F9FF",
  tip: "#FFFFFF",
  glow: "#9CD3FF",
  glowOpacity: 0.62,
  gain: 1,
};

const VARIANT_TONES: Readonly<Record<MagneticDockPillVariant, VariantTone>> = {
  obsidian: {
    text: "#EAF2FB",
    textShadow: "0 1px 0 rgba(0, 0, 0, 0.55)",
    surface:
      "radial-gradient(120% 150% at 50% -30%, rgba(212, 238, 255, 0.075) 0%, rgba(212, 238, 255, 0) 58%), linear-gradient(180deg, #161A22 0%, #11141B 48%, #0C0E13 100%)",
    surfaceInset: "inset 0 1px 0 rgba(255, 255, 255, 0.06), inset 0 -1px 0 rgba(0, 0, 0, 0.5)",
    backdrop: undefined,
    hoverTone: "rgba(212, 238, 255, 0.045)",
    pressTone: "rgba(0, 0, 0, 0.28)",
    pressInset: "inset 0 2px 6px rgba(0, 0, 0, 0.6), inset 0 0 0 1px rgba(0, 0, 0, 0.35)",
    dropShadow:
      "0 0 0 0.5px rgba(0, 0, 0, 0.6), 0 1px 1px rgba(0, 0, 0, 0.5), 0 10px 26px -12px rgba(0, 0, 0, 0.9)",
    specular:
      "radial-gradient(closest-side, rgba(212, 238, 255, 0.13) 0%, rgba(212, 238, 255, 0.04) 55%, rgba(212, 238, 255, 0) 100%)",
    glint:
      "linear-gradient(90deg, rgba(244, 229, 214, 0) 0%, rgba(244, 229, 214, 0.1) 30%, rgba(244, 249, 255, 0.42) 47%, rgba(255, 255, 255, 0.64) 50%, rgba(198, 230, 255, 0.2) 56%, rgba(219, 215, 255, 0.06) 70%, rgba(232, 246, 255, 0) 100%)",
    glintBlend: "screen",
    hairline: "rgba(255, 255, 255, 0.08)",
    hairlineHover: "rgba(255, 255, 255, 0.14)",
    edgeStops: ["rgba(244, 249, 255, 0.62)", "rgba(212, 238, 255, 0.18)", "rgba(212, 238, 255, 0)"],
    filament: ICE_FILAMENT,
  },
  glass: {
    text: "#E3EEF9",
    textShadow: "0 1px 0 rgba(0, 0, 0, 0.35)",
    surface:
      "linear-gradient(180deg, rgba(255, 255, 255, 0.075) 0%, rgba(255, 255, 255, 0.02) 50%, rgba(255, 255, 255, 0.008) 100%), rgba(17, 20, 27, 0.48)",
    surfaceInset: "inset 0 1px 0 rgba(255, 255, 255, 0.08), inset 0 -1px 0 rgba(0, 0, 0, 0.25)",
    backdrop: "blur(14px) saturate(1.25)",
    hoverTone: "rgba(212, 238, 255, 0.06)",
    pressTone: "rgba(0, 0, 0, 0.22)",
    pressInset: "inset 0 2px 6px rgba(0, 0, 0, 0.45)",
    dropShadow: "0 1px 1px rgba(0, 0, 0, 0.35), 0 12px 30px -16px rgba(0, 0, 0, 0.85)",
    specular:
      "radial-gradient(closest-side, rgba(212, 238, 255, 0.16) 0%, rgba(212, 238, 255, 0.05) 55%, rgba(212, 238, 255, 0) 100%)",
    glint:
      "linear-gradient(90deg, rgba(244, 229, 214, 0) 0%, rgba(244, 229, 214, 0.08) 30%, rgba(244, 249, 255, 0.36) 47%, rgba(255, 255, 255, 0.56) 50%, rgba(198, 230, 255, 0.18) 56%, rgba(219, 215, 255, 0.05) 70%, rgba(232, 246, 255, 0) 100%)",
    glintBlend: "screen",
    hairline: "rgba(255, 255, 255, 0.1)",
    hairlineHover: "rgba(255, 255, 255, 0.18)",
    edgeStops: ["rgba(244, 249, 255, 0.55)", "rgba(212, 238, 255, 0.16)", "rgba(212, 238, 255, 0)"],
    filament: {
      tail: ICE_FILAMENT.tail,
      core: "#F4F9FF",
      tip: "#FFFFFF",
      glow: "#9CD3FF",
      glowOpacity: 0.52,
      gain: 0.9,
    },
  },
  pearl: {
    text: "#0A0C10",
    textShadow: "0 1px 0 rgba(255, 255, 255, 0.7)",
    surface:
      "linear-gradient(100deg, rgba(232, 246, 255, 0) 0%, rgba(219, 215, 255, 0.16) 38%, rgba(244, 229, 214, 0.14) 62%, rgba(232, 246, 255, 0) 100%), linear-gradient(180deg, #FBFDFF 0%, #EEF4FA 44%, #E1E9F2 100%)",
    surfaceInset:
      "inset 0 1px 0 rgba(255, 255, 255, 1), inset 0 -1px 0 rgba(7, 8, 11, 0.12), inset 0 -6px 12px -8px rgba(156, 211, 255, 0.35)",
    backdrop: undefined,
    hoverTone: "rgba(255, 255, 255, 0.45)",
    pressTone: "rgba(7, 8, 11, 0.07)",
    pressInset: "inset 0 2px 5px rgba(7, 8, 11, 0.18), inset 0 0 0 1px rgba(7, 8, 11, 0.05)",
    dropShadow:
      "0 0 0 0.5px rgba(0, 0, 0, 0.5), 0 1px 1px rgba(0, 0, 0, 0.45), 0 10px 28px -12px rgba(0, 0, 0, 0.75)",
    specular:
      "radial-gradient(closest-side, rgba(255, 255, 255, 0.9) 0%, rgba(255, 255, 255, 0.25) 55%, rgba(255, 255, 255, 0) 100%)",
    glint:
      "linear-gradient(90deg, rgba(156, 211, 255, 0) 0%, rgba(156, 211, 255, 0.18) 34%, rgba(255, 255, 255, 0.95) 50%, rgba(219, 215, 255, 0.16) 62%, rgba(232, 246, 255, 0) 100%)",
    glintBlend: "normal",
    hairline: "rgba(7, 8, 11, 0.1)",
    hairlineHover: "rgba(7, 8, 11, 0.16)",
    edgeStops: ["rgba(255, 255, 255, 1)", "rgba(255, 255, 255, 0.5)", "rgba(255, 255, 255, 0)"],
    // On a pearl body a bright filament would vanish and a dark one reads as dirt,
    // so the filament becomes a cool ice reflection travelling along the glass edge.
    filament: {
      tail: ["#D9C7B1", "#B7B2E6", "#8CC3F0", "#7CB9EE"],
      core: "#6FAEE2",
      tip: "#4F97D6",
      glow: "#9CD3FF",
      glowOpacity: 0.75,
      gain: 1.8,
    },
  },
};

/* -------------------------------------------------------------------------- */
/*                            Filament geometry                               */
/* -------------------------------------------------------------------------- */

/** Head of every dash layer, in `pathLength` units, at a dash offset of 0. */
const FILAMENT_HEAD = 18;

interface FilamentLayer {
  readonly length: number;
  readonly opacity: number;
  readonly tone: 0 | 1 | 2 | 3;
}

/**
 * Overlapping tail layers that all end at the head. Their opacities accumulate
 * towards the head (about 0.09 at the far end, about 0.67 just behind the core),
 * which turns nine flat dashes into one fading filament with steps of roughly 2%
 * of the perimeter.
 */
const FILAMENT_TAIL: readonly FilamentLayer[] = [
  { length: 18, opacity: 0.09, tone: 0 },
  { length: 16, opacity: 0.09, tone: 0 },
  { length: 14, opacity: 0.1, tone: 0 },
  { length: 12, opacity: 0.1, tone: 1 },
  { length: 10, opacity: 0.11, tone: 1 },
  { length: 8.4, opacity: 0.12, tone: 2 },
  { length: 6.8, opacity: 0.13, tone: 2 },
  { length: 5.5, opacity: 0.14, tone: 3 },
  { length: 4.4, opacity: 0.16, tone: 3 },
];

/**
 * The 4% core is built from three 1px layers of rising density, so the head
 * reads as a needle of light rather than a wider bar. Every filament stroke is
 * exactly 1px, the same as the hairline it travels on.
 */
const FILAMENT_CORE_LAYERS: readonly {
  readonly length: number;
  readonly opacity: number;
  readonly hot: boolean;
}[] = [
  { length: 4, opacity: 0.72, hot: false },
  { length: 2.2, opacity: 0.92, hot: false },
  { length: 0.9, opacity: 1, hot: true },
];

const FILAMENT_GLOW_LENGTH = 7;

/**
 * Dash pattern `0, gap, length, rest` (sum 100) that places one dash of `length`
 * so that it ends exactly at `FILAMENT_HEAD`. Every layer therefore shares the
 * dash offset inherited from the animated group and stays aligned.
 */
function filamentDash(length: number): string {
  return `0 ${fmt(FILAMENT_HEAD - length)} ${fmt(length)} ${fmt(100 - FILAMENT_HEAD)}`;
}

/* -------------------------------------------------------------------------- */
/*                              Physics constants                             */
/* -------------------------------------------------------------------------- */

const POSITION_EPSILON = 0.01;
const ENGAGE_EPSILON = 0.001;
const PRESS_EPSILON = 0.0005;
const SUBSTEP_SECONDS = 1 / 240;
const FIRST_FRAME_SECONDS = 1 / 60;
const MAX_FRAME_SECONDS = 1 / 24;
const ENGAGE_STIFFNESS = 140;
const ENGAGE_DAMPING = 2 * Math.sqrt(ENGAGE_STIFFNESS);
const PRESS_IN_STIFFNESS = 1500;
const PRESS_IN_DAMPING = 2 * 0.74 * Math.sqrt(PRESS_IN_STIFFNESS);
const PRESS_OUT_STIFFNESS = 820;
const PRESS_OUT_DAMPING = 2 * Math.sqrt(PRESS_OUT_STIFFNESS);
const PRESS_MIN_HOLD_MS = 90;
const RECT_TTL_MS = 320;
const FILAMENT_RATE_HOVER = 1.28;
const FILAMENT_RATE_LOADING = 2.1;

const GLINT_KEYFRAMES: Keyframe[] = [
  { transform: "translate3d(-140%, 0, 0) skewX(-18deg)", opacity: 0 },
  { opacity: 1, offset: 0.22 },
  { opacity: 0.85, offset: 0.62 },
  { transform: "translate3d(250%, 0, 0) skewX(-18deg)", opacity: 0 },
];

const GLINT_TIMING: KeyframeAnimationOptions = {
  duration: 380,
  easing: "cubic-bezier(0.16, 0.84, 0.3, 1)",
};

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const COARSE_POINTER_QUERY = "(pointer: coarse)";

/* -------------------------------------------------------------------------- */
/*                                 Stylesheet                                 */
/* -------------------------------------------------------------------------- */

const STYLE_HREF = "bower-magnetic-dock-pill-v3";
const STYLE_PRECEDENCE = "bower-components";
const FILAMENT_KEYFRAMES =
  "@keyframes bdp-filament-orbit" + "{from{stroke-dashoffset:0}to{stroke-dashoffset:-100}}";

/** Shared, namespaced, static rules. React 19 hoists this once per document. */
const STYLE_SHEET = `
.bdp-pill{border:0;margin:0;padding-top:0;padding-bottom:0;background:transparent;font:inherit;font-weight:500;line-height:1;text-decoration:none;cursor:pointer;outline:none;-webkit-tap-highlight-color:transparent;touch-action:manipulation;transform-origin:50% 50%;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}
.bdp-pill:focus-visible{box-shadow:0 0 0 1px rgba(244,249,255,.7),0 0 0 3px var(--bdp-ring-gap,#07080B),0 0 0 4.5px rgba(156,211,255,.95)}
.bdp-pill[data-bdp-variant="pearl"]:focus-visible{box-shadow:0 0 0 2px var(--bdp-ring-gap,#07080B),0 0 0 3.5px rgba(244,249,255,.96),0 0 0 5px rgba(156,211,255,.5)}
.bdp-pill[data-bdp-disabled]{cursor:not-allowed;opacity:.42}
.bdp-pill[data-bdp-loading]{cursor:progress}
.bdp-spec,.bdp-inset,.bdp-glint,.bdp-hover-tone,.bdp-press-tone{opacity:0}
.bdp-glint{transform:translate3d(-140%,0,0) skewX(-18deg)}
.bdp-hover-tone{transition:opacity 280ms cubic-bezier(.2,.7,.2,1)}
.bdp-pill[data-bdp-hover]:not([data-bdp-disabled]):not([data-bdp-loading]) .bdp-hover-tone{opacity:1}
.bdp-press-tone{transition:opacity 90ms linear}
.bdp-pill[data-bdp-reduced][data-bdp-pressed] .bdp-press-tone{opacity:1}
.bdp-hairline{fill:none;stroke:var(--bdp-hairline);transition:stroke 280ms cubic-bezier(.2,.7,.2,1)}
.bdp-pill[data-bdp-hover]:not([data-bdp-disabled]) .bdp-hairline{stroke:var(--bdp-hairline-hover)}
.bdp-edge{opacity:.42;transition:opacity 280ms cubic-bezier(.2,.7,.2,1)}
.bdp-pill[data-bdp-reduced] .bdp-edge{opacity:1}
.bdp-fil-wrap{opacity:.82;transition:opacity 420ms cubic-bezier(.2,.7,.2,1)}
.bdp-fil{animation:bdp-filament-orbit var(--bdp-fil-dur,4.8s) linear var(--bdp-fil-delay,0s) infinite both}
${FILAMENT_KEYFRAMES}
.bdp-pill[data-bdp-hover] .bdp-fil-wrap{opacity:1}
.bdp-pill[data-bdp-filament="hover"] .bdp-fil-wrap{opacity:0}
.bdp-pill[data-bdp-filament="hover"][data-bdp-hover] .bdp-fil-wrap,.bdp-pill[data-bdp-filament="hover"]:focus-visible .bdp-fil-wrap{opacity:1}
.bdp-pill[data-bdp-filament="hover"]:not([data-bdp-hover]):not(:focus-visible):not([data-bdp-loading]) .bdp-fil{animation-play-state:paused}
.bdp-pill[data-bdp-filament="idle"][data-bdp-hover] .bdp-fil-wrap,.bdp-pill[data-bdp-filament="idle"][data-bdp-pressed] .bdp-fil-wrap{opacity:0}
.bdp-pill[data-bdp-loading] .bdp-fil-wrap.bdp-fil-wrap{opacity:1}
.bdp-pill[data-bdp-offscreen] .bdp-fil{animation-play-state:paused}
.bdp-pill[data-bdp-reduced] .bdp-fil-wrap,.bdp-pill[data-bdp-disabled] .bdp-fil-wrap{display:none}
.bdp-icon{display:inline-flex;flex-shrink:0;align-items:center;justify-content:center}
.bdp-icon>svg{display:block;width:100%;height:100%}
.bdp-trail{transition:transform 380ms cubic-bezier(.2,.8,.2,1)}
.bdp-pill[data-bdp-hover]:not([data-bdp-reduced]):not([data-bdp-disabled]):not([data-bdp-loading]) .bdp-trail{transform:translate3d(2px,0,0)}
.bdp-content{transition:opacity 220ms cubic-bezier(.2,.7,.2,1)}
.bdp-pill[data-bdp-loading] .bdp-content{opacity:0}
.bdp-loader{opacity:0;transition:opacity 220ms cubic-bezier(.2,.7,.2,1)}
.bdp-pill[data-bdp-loading] .bdp-loader{opacity:1}
.bdp-dot{display:block;width:3px;height:3px;border-radius:9999px;background:currentColor;opacity:.32}
.bdp-pill[data-bdp-loading]:not([data-bdp-reduced]) .bdp-dot{animation:bdp-dot-pulse 1080ms cubic-bezier(.4,0,.2,1) infinite}
.bdp-pill[data-bdp-loading]:not([data-bdp-reduced]) .bdp-dot:nth-child(2){animation-delay:140ms}
.bdp-pill[data-bdp-loading]:not([data-bdp-reduced]) .bdp-dot:nth-child(3){animation-delay:280ms}
.bdp-pill[data-bdp-reduced] .bdp-dot:nth-child(1){opacity:.95}
.bdp-pill[data-bdp-reduced] .bdp-dot:nth-child(2){opacity:.62}
.bdp-pill[data-bdp-reduced] .bdp-dot:nth-child(3){opacity:.34}
@keyframes bdp-dot-pulse{0%,100%{opacity:.28;transform:scale(.78)}40%{opacity:1;transform:scale(1)}}
@media (prefers-reduced-motion:reduce){.bdp-fil-wrap{display:none}.bdp-edge{opacity:1}.bdp-dot{animation:none!important}.bdp-trail{transition:none}}
@media (forced-colors:active){.bdp-pill{border:1px solid ButtonText}.bdp-pill:focus-visible{outline:2px solid Highlight;outline-offset:2px}.bdp-fil-wrap,.bdp-glint,.bdp-spec{display:none}}
`;

/* -------------------------------------------------------------------------- */
/*                                  Utilities                                 */
/* -------------------------------------------------------------------------- */

type PillElement = HTMLButtonElement | HTMLAnchorElement;
type PressSource = "pointer" | "keyboard";
type StyleWithVars = CSSProperties & { [key: `--${string}`]: string | number };

interface NodeRef<T> {
  readonly current: T | null;
}

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteOr(value: number, fallback: number, min: number, max: number): number {
  return Number.isFinite(value) ? clamp(value, min, max) : fallback;
}

/** Rounds for style strings and avoids `-0`. */
function fmt(value: number, digits = 3): string {
  const factor = 10 ** digits;
  const rounded = Math.round(value * factor) / factor;
  return rounded === 0 ? "0" : String(rounded);
}

/** C2-continuous ease: zero velocity and zero acceleration at both ends. */
function smootherstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

/** Stable 0..1 value from a string (FNV-1a), identical on server and client. */
function hashToUnit(input: string): number {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % 997) / 997;
}

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function toggleAttribute(element: Element, name: string, on: boolean): void {
  if (on) {
    if (!element.hasAttribute(name)) element.setAttribute(name, "");
  } else if (element.hasAttribute(name)) {
    element.removeAttribute(name);
  }
}

function joinClasses(base: string, extra: string | undefined): string {
  return extra ? `${base} ${extra}` : base;
}

/** Copies only the keys whose value is not `undefined`. */
function definedOnly<T extends object>(source: T): Partial<T> {
  const output: Partial<T> = {};
  const keys = Object.keys(source) as Array<keyof T>;
  for (const key of keys) {
    const value = source[key];
    if (value !== undefined) output[key] = value;
  }
  return output;
}

/** Runs the consumer handler first, then the pill handler. */
function chain<E>(
  theirs: ((event: E) => void) | undefined,
  ours: (event: E) => void,
): (event: E) => void {
  return (event: E) => {
    if (theirs) theirs(event);
    ours(event);
  };
}

function isPressKey(key: string, isLink: boolean): boolean {
  return key === "Enter" || (!isLink && key === " ");
}

/* ------------------------------ Media queries ----------------------------- */

function readMediaQuery(query: string): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(query).matches;
}

function subscribeMediaQuery(query: string, onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function")
    return () => undefined;
  const list = window.matchMedia(query);
  if (typeof list.addEventListener === "function") {
    list.addEventListener("change", onChange);
    return () => list.removeEventListener("change", onChange);
  }
  list.addListener(onChange);
  return () => list.removeListener(onChange);
}

function serverMediaSnapshot(): boolean {
  return false;
}

/** Live media query. Returns `false` on the server and during hydration. */
function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => subscribeMediaQuery(query, onChange),
    [query],
  );
  const getSnapshot = useCallback(() => readMediaQuery(query), [query]);
  return useSyncExternalStore(subscribe, getSnapshot, serverMediaSnapshot);
}

/* ------------------------------- Ref merging ------------------------------ */

function useMergedPillRef(
  userRef: Ref<PillElement> | undefined,
  internalRef: { current: PillElement | null },
): RefCallback<PillElement> {
  return useCallback(
    (node: PillElement | null) => {
      internalRef.current = node;
      let userCleanup: (() => void) | undefined;
      if (typeof userRef === "function") {
        const result = userRef(node);
        if (typeof result === "function") userCleanup = result;
      } else if (userRef) {
        userRef.current = node;
      }
      return () => {
        internalRef.current = null;
        if (typeof userRef === "function") {
          if (userCleanup) userCleanup();
          else userRef(null);
        } else if (userRef) {
          userRef.current = null;
        }
      };
    },
    [userRef, internalRef],
  );
}

/* -------------------------------------------------------------------------- */
/*                         Spring engine (imperative)                         */
/* -------------------------------------------------------------------------- */

interface Spring {
  x: number;
  v: number;
  t: number;
}

function createSpring(): Spring {
  return { x: 0, v: 0, t: 0 };
}

/** Semi-implicit Euler step of a unit-mass damped spring. */
function stepSpring(spring: Spring, stiffness: number, damping: number, dt: number): void {
  const acceleration = -stiffness * (spring.x - spring.t) - damping * spring.v;
  spring.v += acceleration * dt;
  spring.x += spring.v * dt;
}

function springSettled(spring: Spring, epsilon: number): boolean {
  return Math.abs(spring.v) < epsilon && Math.abs(spring.x - spring.t) < epsilon;
}

function snapSpring(spring: Spring): void {
  spring.x = spring.t;
  spring.v = 0;
}

function zeroSpring(spring: Spring): void {
  spring.x = 0;
  spring.v = 0;
  spring.t = 0;
}

interface EngineNodes {
  readonly root: NodeRef<HTMLSpanElement>;
  readonly pill: NodeRef<PillElement>;
  readonly content: NodeRef<HTMLSpanElement>;
  readonly specular: NodeRef<HTMLSpanElement>;
  readonly inset: NodeRef<HTMLSpanElement>;
  readonly glint: NodeRef<HTMLSpanElement>;
  readonly filament: NodeRef<SVGGElement>;
}

interface EngineConfig {
  readonly magnetPadding: number;
  readonly maxOffset: number;
  readonly stiffness: number;
  readonly damping: number;
  readonly parallaxRatio: number;
  readonly pressScale: number;
  readonly reducedMotion: boolean;
  readonly loading: boolean;
}

const INITIAL_ENGINE_CONFIG: EngineConfig = {
  magnetPadding: 36,
  maxOffset: 10,
  stiffness: 170,
  damping: 18,
  parallaxRatio: 1.32,
  pressScale: 0.966,
  reducedMotion: false,
  loading: false,
};

/**
 * Owns every per-frame write. React renders the structure once; this engine
 * moves it. One instance per pill, created lazily and kept across renders.
 */
class DockPillEngine {
  private readonly nodes: EngineNodes;
  private config: EngineConfig = INITIAL_ENGINE_CONFIG;
  private readonly offsetX: Spring = createSpring();
  private readonly offsetY: Spring = createSpring();
  private readonly engage: Spring = createSpring();
  private readonly press: Spring = createSpring();
  private frameHandle = 0;
  private lastFrame = 0;
  private pressed = false;
  private pressedAt = Number.NEGATIVE_INFINITY;
  private releaseBound = false;
  private hovered = false;
  private inField = false;
  private hasPointer = false;
  private pointerX = 0;
  private pointerY = 0;
  private rect: DOMRect | null = null;
  private rectReadAt = Number.NEGATIVE_INFINITY;
  private rectDirty = true;
  private width = 0;
  private height = 0;
  private glintAnimation: Animation | null = null;

  constructor(nodes: EngineNodes) {
    this.nodes = nodes;
  }

  setConfig(next: EngineConfig): void {
    this.config = next;
  }

  setSize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.rectDirty = true;
  }

  invalidateRect(): void {
    this.rectDirty = true;
  }

  trackPointer(clientX: number, clientY: number): void {
    this.pointerX = clientX;
    this.pointerY = clientY;
    this.hasPointer = true;
    this.evaluateField();
  }

  handleScroll(): void {
    this.rectDirty = true;
    if (this.inField && this.hasPointer) this.evaluateField();
  }

  releaseMagnet(): void {
    this.hasPointer = false;
    this.inField = false;
    this.retarget(0, 0, 0);
  }

  setHover(on: boolean): void {
    if (this.hovered === on) return;
    this.hovered = on;
    const pill = this.nodes.pill.current;
    if (pill) toggleAttribute(pill, "data-bdp-hover", on);
    this.syncFilamentRate();
  }

  /** Applies hover and loading cadence without restarting the orbit (no positional jump). */
  syncFilamentRate(): void {
    const group = this.nodes.filament.current;
    if (!group || typeof group.getAnimations !== "function") return;
    const rate = this.config.loading
      ? FILAMENT_RATE_LOADING
      : this.hovered
        ? FILAMENT_RATE_HOVER
        : 1;
    const animations = group.getAnimations();
    for (const animation of animations) {
      if (animation.playbackRate === rate) continue;
      if (typeof animation.updatePlaybackRate === "function") animation.updatePlaybackRate(rate);
      else animation.playbackRate = rate;
    }
  }

  pressStart(source: PressSource): void {
    if (this.pressed) return;
    this.pressed = true;
    this.pressedAt = nowMs();
    const pill = this.nodes.pill.current;
    if (pill) toggleAttribute(pill, "data-bdp-pressed", true);
    if (source === "pointer") this.bindRelease();
    if (this.config.reducedMotion) return;
    this.fireGlint();
    this.kick();
  }

  pressEnd(): void {
    this.unbindRelease();
    if (!this.pressed) return;
    this.pressed = false;
    const pill = this.nodes.pill.current;
    if (pill) toggleAttribute(pill, "data-bdp-pressed", false);
    if (!this.config.reducedMotion) this.kick();
  }

  /** Snaps every channel to rest immediately (used when reduced motion turns on). */
  reset(): void {
    this.cancelFrame();
    zeroSpring(this.offsetX);
    zeroSpring(this.offsetY);
    zeroSpring(this.engage);
    zeroSpring(this.press);
    this.inField = false;
    this.cancelGlint();
    this.paint();
    this.setWillChange(false);
  }

  /** Releases frames, listeners and animations. The engine stays reusable (StrictMode remounts). */
  destroy(): void {
    this.cancelFrame();
    this.unbindRelease();
    this.cancelGlint();
    this.pressed = false;
    this.hovered = false;
    this.inField = false;
    this.hasPointer = false;
  }

  private readRect(): DOMRect | null {
    const now = nowMs();
    if (this.rect && !this.rectDirty && now - this.rectReadAt < RECT_TTL_MS) return this.rect;
    const root = this.nodes.root.current;
    if (!root) return null;
    this.rect = root.getBoundingClientRect();
    this.rectReadAt = now;
    this.rectDirty = false;
    return this.rect;
  }

  /**
   * Capsule-conformal field. The distance is measured to the stadium shape
   * itself (segment spine plus radius), not to its bounding box, so the field
   * hugs the rounded ends. The untransformed layout box is measured, so the
   * moving shell never feeds back into its own field.
   */
  private evaluateField(): void {
    const rect = this.readRect();
    if (!rect) return;
    const halfWidth = rect.width / 2;
    const halfHeight = rect.height / 2;
    if (halfWidth <= 0 || halfHeight <= 0) return;
    const cfg = this.config;
    const relX = this.pointerX - (rect.left + halfWidth);
    const relY = this.pointerY - (rect.top + halfHeight);
    const radius = Math.min(halfWidth, halfHeight);
    const spine = Math.abs(halfWidth - halfHeight);
    const horizontal = halfWidth >= halfHeight;
    const qx = horizontal ? relX - clamp(relX, -spine, spine) : relX;
    const qy = horizontal ? relY : relY - clamp(relY, -spine, spine);
    const distance = Math.max(Math.hypot(qx, qy) - radius, 0);
    const pad = cfg.magnetPadding;
    let influence = 0;
    if (pad <= 0) influence = distance <= 0 ? 1 : 0;
    else if (distance < pad) influence = smootherstep(1 - distance / pad);
    if (influence <= 0) {
      if (this.inField) {
        this.inField = false;
        this.retarget(0, 0, 0);
      }
      return;
    }
    this.inField = true;
    const nx = clamp(relX / (halfWidth + pad), -1, 1);
    const ny = clamp(relY / (halfHeight + pad), -1, 1);
    this.retarget(nx * cfg.maxOffset * influence, ny * cfg.maxOffset * influence, influence);
  }

  private retarget(x: number, y: number, engage: number): void {
    if (this.config.reducedMotion) return;
    if (this.offsetX.t === x && this.offsetY.t === y && this.engage.t === engage) return;
    this.offsetX.t = x;
    this.offsetY.t = y;
    this.engage.t = engage;
    this.kick();
  }

  private kick(): void {
    if (this.frameHandle !== 0) return;
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") return;
    this.setWillChange(true);
    this.lastFrame = 0;
    this.frameHandle = window.requestAnimationFrame(this.frame);
  }

  private cancelFrame(): void {
    if (this.frameHandle !== 0 && typeof window !== "undefined") {
      window.cancelAnimationFrame(this.frameHandle);
    }
    this.frameHandle = 0;
    this.lastFrame = 0;
  }

  private readonly frame = (now: number): void => {
    this.frameHandle = 0;
    const cfg = this.config;
    const dt =
      this.lastFrame === 0
        ? FIRST_FRAME_SECONDS
        : clamp((now - this.lastFrame) / 1000, 0, MAX_FRAME_SECONDS);
    this.lastFrame = now;

    const holding = this.pressed || now - this.pressedAt < PRESS_MIN_HOLD_MS;
    this.press.t = holding ? 1 : 0;
    const pressStiffness = holding ? PRESS_IN_STIFFNESS : PRESS_OUT_STIFFNESS;
    const pressDamping = holding ? PRESS_IN_DAMPING : PRESS_OUT_DAMPING;

    let remaining = dt;
    while (remaining > 0) {
      const step = Math.min(remaining, SUBSTEP_SECONDS);
      remaining -= step;
      stepSpring(this.offsetX, cfg.stiffness, cfg.damping, step);
      stepSpring(this.offsetY, cfg.stiffness, cfg.damping, step);
      stepSpring(this.engage, ENGAGE_STIFFNESS, ENGAGE_DAMPING, step);
      stepSpring(this.press, pressStiffness, pressDamping, step);
    }

    const holdPending = !this.pressed && holding;
    const settled =
      !holdPending &&
      springSettled(this.offsetX, POSITION_EPSILON) &&
      springSettled(this.offsetY, POSITION_EPSILON) &&
      springSettled(this.engage, ENGAGE_EPSILON) &&
      springSettled(this.press, PRESS_EPSILON);

    if (settled) {
      snapSpring(this.offsetX);
      snapSpring(this.offsetY);
      snapSpring(this.engage);
      snapSpring(this.press);
      this.paint();
      this.setWillChange(false);
      this.lastFrame = 0;
      return;
    }

    this.paint();
    this.frameHandle = window.requestAnimationFrame(this.frame);
  };

  /** Direct DOM writes only: transform and opacity, both compositor friendly. */
  private paint(): void {
    const pill = this.nodes.pill.current;
    if (!pill) return;
    const cfg = this.config;
    const x = this.offsetX.x;
    const y = this.offsetY.x;
    const press = this.press.x;
    const shellX = fmt(x);
    const shellY = fmt(y);
    const shellScale = fmt(1 - press * (1 - cfg.pressScale), 5);

    // When the rounded pose is the identity the transform is cleared, so text lands back on the pixel grid.
    pill.style.transform =
      shellX !== "0" || shellY !== "0" || shellScale !== "1"
        ? `translate3d(${shellX}px, ${shellY}px, 0) scale(${shellScale})`
        : "";

    const content = this.nodes.content.current;
    if (content) {
      const lead = cfg.parallaxRatio - 1;
      const leadX = fmt(x * lead);
      const leadY = fmt(y * lead);
      content.style.transform =
        leadX !== "0" || leadY !== "0" ? `translate3d(${leadX}px, ${leadY}px, 0)` : "";
    }

    const inset = this.nodes.inset.current;
    if (inset) inset.style.opacity = press === 0 ? "" : fmt(clamp(press, 0, 1), 4);

    const specular = this.nodes.specular.current;
    if (specular) {
      const engage = clamp(this.engage.x, 0, 1);
      const reach = cfg.maxOffset > 0 ? 1 / cfg.maxOffset : 0;
      specular.style.opacity = engage === 0 ? "" : fmt(engage, 4);
      specular.style.transform =
        engage === 0
          ? ""
          : `translate3d(${fmt(x * reach * this.width * 0.28)}px, ${fmt(y * reach * this.height * 0.4)}px, 0)`;
    }
  }

  private setWillChange(on: boolean): void {
    const pill = this.nodes.pill.current;
    if (pill) pill.style.willChange = on ? "transform" : "";
  }

  private fireGlint(): void {
    const glint = this.nodes.glint.current;
    if (!glint || typeof glint.animate !== "function") return;
    this.cancelGlint();
    this.glintAnimation = glint.animate(GLINT_KEYFRAMES, GLINT_TIMING);
  }

  private cancelGlint(): void {
    if (this.glintAnimation) {
      this.glintAnimation.cancel();
      this.glintAnimation = null;
    }
  }

  private readonly onWindowRelease = (): void => {
    this.pressEnd();
  };

  private bindRelease(): void {
    if (this.releaseBound || typeof window === "undefined") return;
    window.addEventListener("pointerup", this.onWindowRelease, true);
    window.addEventListener("pointercancel", this.onWindowRelease, true);
    this.releaseBound = true;
  }

  private unbindRelease(): void {
    if (!this.releaseBound || typeof window === "undefined") return;
    window.removeEventListener("pointerup", this.onWindowRelease, true);
    window.removeEventListener("pointercancel", this.onWindowRelease, true);
    this.releaseBound = false;
  }
}

/* -------------------------------------------------------------------------- */
/*                                 Component                                  */
/* -------------------------------------------------------------------------- */

/**
 * Magnetic capsule button or link with a perimeter-hugging micro-filament and
 * optical shutter press feedback. Renders `<button>` without `href` and `<a>`
 * with `href`. See {@link MagneticDockPillProps} for every option.
 */
export function MagneticDockPill(props: MagneticDockPillProps): JSX.Element {
  const {
    children,
    variant = "obsidian",
    size = "md",
    leadingIcon,
    trailingIcon,
    disabled = false,
    loading = false,
    loadingLabel = "Loading",
    fullWidth = false,
    magnetPadding = 36,
    maxOffset = 10,
    stiffness = 170,
    damping = 18,
    parallaxRatio = 1.32,
    pressScale = 0.966,
    filamentMode = "always",
    filamentSpeedSec = 4.8,
    filamentPhase,
    ringGapColor = "#07080B",
    accentHex = null,
    className,
    style,
    pillClassName,
    id,
    title,
  } = props;
  const ariaLabel = props["aria-label"];
  const isLink = typeof props.href === "string";

  const safePadding = finiteOr(magnetPadding, 36, 0, 400);
  const safeOffset = finiteOr(maxOffset, 10, 0, 80);
  const safeStiffness = finiteOr(stiffness, 170, 1, 5000);
  const safeDamping = finiteOr(damping, 18, 0, 500);
  const safeParallax = finiteOr(parallaxRatio, 1.32, 0, 4);
  const safePressScale = finiteOr(pressScale, 0.966, 0.8, 1);
  const safeSpeed = finiteOr(filamentSpeedSec, 4.8, 0.6, 60);

  const reducedMotion = useMediaQuery(REDUCED_MOTION_QUERY);
  const coarsePointer = useMediaQuery(COARSE_POINTER_QUERY);
  const interactive = !disabled && !loading;
  const magnetEnabled = interactive && !reducedMotion && !coarsePointer && safeOffset > 0;
  const filamentLive = !reducedMotion && !disabled;

  const reactId = useId();
  const uid = `bdp-${reactId.replace(/[^A-Za-z0-9_-]/g, "")}`;
  const glowId = `${uid}-glow`;
  const edgeId = `${uid}-edge`;
  const phase =
    filamentPhase !== undefined && Number.isFinite(filamentPhase)
      ? clamp(filamentPhase, 0, 1)
      : hashToUnit(uid);

  const rootRef = useRef<HTMLSpanElement>(null);
  const pillRef = useRef<PillElement | null>(null);
  const contentRef = useRef<HTMLSpanElement>(null);
  const specularRef = useRef<HTMLSpanElement>(null);
  const insetRef = useRef<HTMLSpanElement>(null);
  const glintRef = useRef<HTMLSpanElement>(null);
  const filamentRef = useRef<SVGGElement>(null);

  const engineRef = useRef<DockPillEngine | null>(null);
  if (engineRef.current === null) {
    engineRef.current = new DockPillEngine({
      root: rootRef,
      pill: pillRef,
      content: contentRef,
      specular: specularRef,
      inset: insetRef,
      glint: glintRef,
      filament: filamentRef,
    });
  }
  const engine = engineRef.current;

  const userRef: Ref<PillElement> | undefined = props.ref;
  const setPillNode = useMergedPillRef(userRef, pillRef);

  const [box, setBox] = useState<{ readonly w: number; readonly h: number }>({ w: 0, h: 0 });
  const hasBox = box.w > 1 && box.h > 1;

  // Latest configuration for the engine, committed before effects read it.
  useIsomorphicLayoutEffect(() => {
    engine.setConfig({
      magnetPadding: safePadding,
      maxOffset: safeOffset,
      stiffness: safeStiffness,
      damping: safeDamping,
      parallaxRatio: safeParallax,
      pressScale: safePressScale,
      reducedMotion,
      loading,
    });
  });

  // Size: exact border box (unaffected by transforms) through ResizeObserver.
  useIsomorphicLayoutEffect(() => {
    const pill = pillRef.current;
    if (!pill) return undefined;
    const commit = (width: number, height: number): void => {
      engine.setSize(width, height);
      setBox((previous) =>
        Math.abs(previous.w - width) < 0.01 && Math.abs(previous.h - height) < 0.01
          ? previous
          : { w: width, h: height },
      );
    };
    commit(pill.offsetWidth, pill.offsetHeight);
    if (typeof ResizeObserver === "undefined") {
      const onResize = (): void => commit(pill.offsetWidth, pill.offsetHeight);
      window.addEventListener("resize", onResize);
      return () => window.removeEventListener("resize", onResize);
    }
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const borderBox = entry.borderBoxSize ? entry.borderBoxSize[0] : undefined;
        if (borderBox) commit(borderBox.inlineSize, borderBox.blockSize);
        else commit(pill.offsetWidth, pill.offsetHeight);
      }
    });
    observer.observe(pill, { box: "border-box" });
    return () => observer.disconnect();
  }, [engine]);

  // Magnetic capture field: window-level, passive, attached only while it can act.
  useEffect(() => {
    if (!magnetEnabled || typeof window === "undefined") return undefined;
    const onPointerMove = (event: PointerEvent): void => {
      if (event.pointerType === "touch") return;
      engine.trackPointer(event.clientX, event.clientY);
    };
    const onScroll = (): void => engine.handleScroll();
    const onResize = (): void => engine.invalidateRect();
    const onPointerOut = (event: PointerEvent): void => {
      if (event.relatedTarget === null) engine.releaseMagnet();
    };
    const onBlur = (): void => engine.releaseMagnet();
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });
    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("pointerout", onPointerOut, { passive: true });
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointerout", onPointerOut);
      window.removeEventListener("blur", onBlur);
      engine.releaseMagnet();
    };
  }, [engine, magnetEnabled]);

  // Offscreen pills pause their filament orbit.
  useEffect(() => {
    const pill = pillRef.current;
    const root = rootRef.current;
    if (!filamentLive || !pill || !root || typeof IntersectionObserver === "undefined")
      return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries)
          toggleAttribute(pill, "data-bdp-offscreen", !entry.isIntersecting);
      },
      { rootMargin: "64px" },
    );
    observer.observe(root);
    return () => {
      observer.disconnect();
      toggleAttribute(pill, "data-bdp-offscreen", false);
    };
  }, [filamentLive]);

  // Re-apply cadence whenever the filament animation may have been (re)created.
  // biome-ignore lint/correctness/useExhaustiveDependencies: these render values drive the engine cadence synced by this effect
  useEffect(() => {
    engine.syncFilamentRate();
  }, [engine, hasBox, filamentLive, loading, safeSpeed, filamentMode]);

  useEffect(() => {
    if (reducedMotion) engine.reset();
  }, [engine, reducedMotion]);

  useEffect(() => {
    if (!interactive) engine.pressEnd();
  }, [engine, interactive]);

  useEffect(() => () => engine.destroy(), [engine]);

  /* ------------------------------- Handlers ------------------------------- */

  const onPointerDown = (event: ReactPointerEvent<PillElement>): void => {
    if (!interactive || event.defaultPrevented) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    engine.pressStart("pointer");
  };
  const onPointerEnter = (event: ReactPointerEvent<PillElement>): void => {
    if (event.pointerType !== "touch") engine.setHover(true);
  };
  const onPointerLeave = (event: ReactPointerEvent<PillElement>): void => {
    if (event.pointerType !== "touch") engine.setHover(false);
  };
  const onKeyDown = (event: ReactKeyboardEvent<PillElement>): void => {
    if (!interactive || event.repeat || event.defaultPrevented) return;
    if (isPressKey(event.key, isLink)) engine.pressStart("keyboard");
  };
  const onKeyUp = (event: ReactKeyboardEvent<PillElement>): void => {
    if (isPressKey(event.key, isLink)) engine.pressEnd();
  };
  const onBlur = (): void => {
    engine.pressEnd();
  };
  /** Returns true when the click was swallowed because the pill is inert. */
  const swallowInertClick = (event: ReactMouseEvent<PillElement>): boolean => {
    if (interactive) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  };

  /* --------------------------------- Render -------------------------------- */

  const sizeToken = SIZE_TOKENS[size];
  const tone = VARIANT_TONES[variant];
  const accent = typeof accentHex === "string" && accentHex.trim() ? accentHex.trim() : null;
  const filamentTone: FilamentTone = accent
    ? {
        ...tone.filament,
        tail: [accent, accent, accent, accent],
        core: accent,
        tip: accent,
        glow: accent,
      }
    : tone.filament;

  const pillStyle: StyleWithVars = {
    height: sizeToken.height,
    minWidth: sizeToken.height,
    paddingLeft: sizeToken.padX,
    paddingRight: sizeToken.padX,
    fontSize: sizeToken.fontSize,
    letterSpacing: sizeToken.tracking,
    color: tone.text,
    textShadow: tone.textShadow,
    width: fullWidth ? "100%" : undefined,
    "--bdp-hairline": tone.hairline,
    "--bdp-hairline-hover": tone.hairlineHover,
    "--bdp-ring-gap": ringGapColor,
    "--bdp-fil-dur": `${fmt(safeSpeed)}s`,
    "--bdp-fil-delay": `${fmt(-phase * safeSpeed)}s`,
  };

  const stateAttributes: MagneticDockPillDataAttributes = {
    "data-bdp-variant": variant,
    "data-bdp-size": size,
    "data-bdp-filament": filamentMode,
    "data-bdp-reduced": reducedMotion ? "" : undefined,
    "data-bdp-disabled": disabled ? "" : undefined,
    "data-bdp-loading": loading ? "" : undefined,
  };

  const pillClasses = joinClasses(
    fullWidth
      ? "bdp-pill relative isolate flex w-full shrink-0 items-center justify-center select-none whitespace-nowrap rounded-full"
      : "bdp-pill relative isolate inline-flex shrink-0 items-center justify-center select-none whitespace-nowrap rounded-full",
    pillClassName,
  );

  const rectWidth = Math.max(box.w - 1, 0);
  const rectHeight = Math.max(box.h - 1, 0);
  const rectRadius = rectHeight / 2;

  const inner = (
    <>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-full"
        style={{ boxShadow: tone.dropShadow, zIndex: -1 }}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 isolate overflow-hidden rounded-full"
      >
        <span
          className="absolute inset-0 rounded-full"
          style={{
            background: tone.surface,
            boxShadow: tone.surfaceInset,
            backdropFilter: tone.backdrop,
            WebkitBackdropFilter: tone.backdrop,
          }}
        />
        <span
          className="bdp-hover-tone absolute inset-0 rounded-full"
          style={{ background: tone.hoverTone }}
        />
        <span
          ref={specularRef}
          className="bdp-spec absolute"
          style={{
            left: "12%",
            top: "-95%",
            width: "76%",
            height: "240%",
            background: tone.specular,
          }}
        />
        <span
          ref={insetRef}
          className="bdp-inset absolute inset-0 rounded-full"
          style={{ boxShadow: tone.pressInset }}
        />
        <span
          className="bdp-press-tone absolute inset-0 rounded-full"
          style={{ background: tone.pressTone }}
        />
        <span
          ref={glintRef}
          className="bdp-glint absolute"
          style={{
            top: "-20%",
            bottom: "-20%",
            left: 0,
            width: "46%",
            background: tone.glint,
            mixBlendMode: tone.glintBlend,
          }}
        />
      </span>
      {hasBox ? (
        <svg
          aria-hidden="true"
          focusable="false"
          className="pointer-events-none absolute left-0 top-0 overflow-visible"
          width={box.w}
          height={box.h}
          viewBox={`0 0 ${box.w} ${box.h}`}
          style={{ zIndex: 1 }}
        >
          <defs>
            <radialGradient id={edgeId} cx="0.5" cy="0" r="0.9" gradientUnits="objectBoundingBox">
              <stop offset="0" stopColor={tone.edgeStops[0]} />
              <stop offset="0.45" stopColor={tone.edgeStops[1]} />
              <stop offset="1" stopColor={tone.edgeStops[2]} />
            </radialGradient>
            <filter
              id={glowId}
              filterUnits="userSpaceOnUse"
              x={-10}
              y={-10}
              width={box.w + 20}
              height={box.h + 20}
              colorInterpolationFilters="sRGB"
            >
              <feGaussianBlur stdDeviation={1.5} />
            </filter>
          </defs>
          <rect
            className="bdp-hairline"
            x={0.5}
            y={0.5}
            width={rectWidth}
            height={rectHeight}
            rx={rectRadius}
            ry={rectRadius}
            strokeWidth={1}
          />
          <rect
            className="bdp-edge"
            x={0.5}
            y={0.5}
            width={rectWidth}
            height={rectHeight}
            rx={rectRadius}
            ry={rectRadius}
            fill="none"
            stroke={`url(#${edgeId})`}
            strokeWidth={1}
          />
          <g className="bdp-fil-wrap">
            <g ref={filamentRef} className="bdp-fil" fill="none" strokeLinecap="butt">
              <g filter={`url(#${glowId})`} opacity={filamentTone.glowOpacity}>
                <rect
                  x={0.5}
                  y={0.5}
                  width={rectWidth}
                  height={rectHeight}
                  rx={rectRadius}
                  ry={rectRadius}
                  pathLength={100}
                  stroke={filamentTone.glow}
                  strokeWidth={2.6}
                  strokeDasharray={filamentDash(FILAMENT_GLOW_LENGTH)}
                />
              </g>
              {FILAMENT_TAIL.map((layer) => (
                <rect
                  key={layer.length}
                  x={0.5}
                  y={0.5}
                  width={rectWidth}
                  height={rectHeight}
                  rx={rectRadius}
                  ry={rectRadius}
                  pathLength={100}
                  stroke={filamentTone.tail[layer.tone]}
                  strokeOpacity={clamp(layer.opacity * filamentTone.gain, 0, 1)}
                  strokeWidth={1}
                  strokeDasharray={filamentDash(layer.length)}
                />
              ))}
              {FILAMENT_CORE_LAYERS.map((layer) => (
                <rect
                  key={`core-${layer.length}`}
                  x={0.5}
                  y={0.5}
                  width={rectWidth}
                  height={rectHeight}
                  rx={rectRadius}
                  ry={rectRadius}
                  pathLength={100}
                  stroke={layer.hot ? filamentTone.tip : filamentTone.core}
                  strokeOpacity={layer.opacity}
                  strokeWidth={1}
                  strokeDasharray={filamentDash(layer.length)}
                />
              ))}
            </g>
          </g>
        </svg>
      ) : null}
      <span
        ref={contentRef}
        className="bdp-content relative inline-flex items-center justify-center"
        style={{ gap: sizeToken.gap, zIndex: 2 }}
      >
        {leadingIcon ? (
          <span
            className="bdp-icon"
            aria-hidden="true"
            style={{ width: sizeToken.icon, height: sizeToken.icon }}
          >
            {leadingIcon}
          </span>
        ) : null}
        {children !== undefined && children !== null && children !== false ? (
          <span className="bdp-label">{children}</span>
        ) : null}
        {trailingIcon ? (
          <span
            className="bdp-icon bdp-trail"
            aria-hidden="true"
            style={{ width: sizeToken.icon, height: sizeToken.icon }}
          >
            {trailingIcon}
          </span>
        ) : null}
      </span>
      <span
        aria-hidden="true"
        className="bdp-loader pointer-events-none absolute inset-0 flex items-center justify-center"
        style={{ gap: sizeToken.dotGap, zIndex: 2 }}
      >
        <span className="bdp-dot" />
        <span className="bdp-dot" />
        <span className="bdp-dot" />
      </span>
      {loading ? <span className="sr-only">{loadingLabel}</span> : null}
    </>
  );

  let pill: JSX.Element;
  if (typeof props.href === "string") {
    const native = props.anchorProps;
    const userClick = props.onClick;
    const target = props.target;
    const rel =
      props.rel !== undefined ? props.rel : target === "_blank" ? "noopener noreferrer" : undefined;
    const controlled = definedOnly({
      ref: setPillNode,
      className: pillClasses,
      style: pillStyle,
      id,
      title,
      "aria-label": ariaLabel,
      href: disabled ? undefined : props.href,
      target: disabled ? undefined : target,
      rel: disabled ? undefined : rel,
      download: disabled ? undefined : props.download,
      role: disabled ? "link" : undefined,
      tabIndex: disabled ? -1 : undefined,
      "aria-disabled": disabled || loading ? true : undefined,
      "aria-busy": loading ? true : undefined,
      onClick: (event: ReactMouseEvent<HTMLAnchorElement>) => {
        if (swallowInertClick(event)) return;
        if (userClick) userClick(event);
      },
      onPointerDown: chain(native ? native.onPointerDown : undefined, onPointerDown),
      onPointerEnter: chain(native ? native.onPointerEnter : undefined, onPointerEnter),
      onPointerLeave: chain(native ? native.onPointerLeave : undefined, onPointerLeave),
      onKeyDown: chain(native ? native.onKeyDown : undefined, onKeyDown),
      onKeyUp: chain(native ? native.onKeyUp : undefined, onKeyUp),
      onBlur: chain(native ? native.onBlur : undefined, onBlur),
    });
    pill = createElement(
      "a",
      Object.assign({}, native, controlled, definedOnly(stateAttributes)),
      inner,
    );
  } else {
    const native = props.buttonProps;
    const userClick = props.onClick;
    const controlled = definedOnly({
      ref: setPillNode,
      className: pillClasses,
      style: pillStyle,
      id,
      title,
      "aria-label": ariaLabel,
      type: props.type !== undefined ? props.type : "button",
      disabled,
      "aria-disabled": loading ? true : undefined,
      "aria-busy": loading ? true : undefined,
      onClick: (event: ReactMouseEvent<HTMLButtonElement>) => {
        if (swallowInertClick(event)) return;
        if (userClick) userClick(event);
      },
      onPointerDown: chain(native ? native.onPointerDown : undefined, onPointerDown),
      onPointerEnter: chain(native ? native.onPointerEnter : undefined, onPointerEnter),
      onPointerLeave: chain(native ? native.onPointerLeave : undefined, onPointerLeave),
      onKeyDown: chain(native ? native.onKeyDown : undefined, onKeyDown),
      onKeyUp: chain(native ? native.onKeyUp : undefined, onKeyUp),
      onBlur: chain(native ? native.onBlur : undefined, onBlur),
    });
    pill = createElement(
      // biome-ignore lint/a11y/useButtonType: controlled props always provide type (defaults to button)
      "button",
      Object.assign({}, native, controlled, definedOnly(stateAttributes)),
      inner,
    );
  }

  return (
    <span
      ref={rootRef}
      className={joinClasses(
        fullWidth ? "relative flex w-full" : "relative inline-flex align-middle",
        className,
      )}
      style={style}
      data-bower-component="magnetic-dock-pill"
      data-accent={accent ?? undefined}
    >
      <style href={STYLE_HREF} precedence={STYLE_PRECEDENCE}>
        {STYLE_SHEET}
      </style>
      {pill}
    </span>
  );
}

export default MagneticDockPill;
