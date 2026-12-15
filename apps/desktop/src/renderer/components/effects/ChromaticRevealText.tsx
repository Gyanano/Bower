// biome-ignore-all lint/suspicious/noArrayIndexKey: token indices are stable per text value and used for DOM pairing
// biome-ignore-all lint/suspicious/noMisleadingCharacterClass: explicit grapheme/word fallback regexes intentionally include ZWJ and variation selectors
"use client";

/**
 * ChromaticRevealText
 * Bower v3 flagship headline primitive (Obsidian Darkroom visual language).
 *
 * Grapheme-safe split text that rises out of a hairline optical slit on a
 * second-order damped spring. At peak velocity each unit carries a 0.6px
 * transient ice-cyan / warm-silver dispersion. On landing it collapses back to
 * razor-sharp ink with zero residual fringe, then a single 45-degree studio
 * sheen passes across the settled glyphs.
 *
 * Engineering contract
 * - Imports React only. No animation, class-merging or utility libraries.
 * - Every per-frame write goes through element.style or CSS custom properties
 *   inside requestAnimationFrame. React state is never set from a frame.
 * - The frame loop stops as soon as every spring satisfies
 *   |v| < 0.01 and |dx| < 0.01, so the resting component costs 0% CPU.
 *   Waits longer than two frames (delayMs, stagger gaps, sheen pauses) use a
 *   timer, not an idle frame loop.
 * - Unmount cancels every frame, timer, IntersectionObserver, ResizeObserver,
 *   matchMedia listener, FontFaceSet listener and scroll / resize listener.
 * - SSR safe. Server markup ships hidden units plus a scoped stylesheet with a
 *   prefers-reduced-motion override, so nothing flashes during hydration.
 * - prefers-reduced-motion: reduce is tracked live and renders static, sharp,
 *   high-contrast text with no translate, blur, dispersion or sheen.
 * - SVG is not used. The only generated identifier is the scoped
 *   data-crt-root value, derived from useId() and sanitised to [A-Za-z0-9_-].
 *
 * Example
 *   <ChromaticRevealText
 *     as="h1"
 *     text={'Light, developed.\nIn the dark room.'}
 *     className="text-6xl font-semibold leading-none md:text-8xl"
 *     splitBy="chars"
 *     trigger="viewport"
 *     sheen="once"
 *     onRevealComplete={() => console.log('settled')}
 *   />
 */

import type { CSSProperties, RefObject } from "react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

/* -------------------------------------------------------------------------- */
/* Public types                                                               */
/* -------------------------------------------------------------------------- */

/** Element rendered as the root. */
export type ChromaticRevealTag = "h1" | "h2" | "h3" | "h4" | "p" | "span" | "div";

/** Unit of the reveal. */
export type ChromaticRevealSplit = "chars" | "words" | "lines";

/** What starts the reveal. */
export type ChromaticRevealTrigger = "viewport" | "mount" | "scroll" | "manual";

/** When the 45-degree studio sheen runs. */
export type ChromaticRevealSheen = "once" | "hover" | "loop" | "none";

/** Side of the optical slit the units travel from. */
export type ChromaticRevealDirection = "up" | "down";

/** Unit that starts the stagger wave. */
export type ChromaticRevealStaggerFrom = "start" | "center" | "end";

/** Source of the pair-kerning compensation used in `splitBy="chars"`. */
export type ChromaticRevealKerningSource = "measure" | "table";

export interface ChromaticRevealTextProps {
  /** Text to reveal. `\n` forces a line break. Natural spaces are preserved. */
  text: string;

  /** Root element. @default 'h1' */
  as?: ChromaticRevealTag;
  /** `id` of the root element. */
  id?: string;
  /** Class names for the root element (Tailwind utilities welcome). */
  className?: string;
  /** Inline style for the root element. Merged last, so it wins. */
  style?: CSSProperties;

  /**
   * Reveal unit.
   * - `chars`: one unit per grapheme cluster (Intl.Segmenter with a safe
   *   fallback), grouped per word so words never break mid-line.
   * - `words`: one unit per word. CJK text is segmented into natural words.
   * - `lines`: one unit per rendered line, re-measured on resize and font load.
   * @default 'chars'
   */
  splitBy?: ChromaticRevealSplit;
  /**
   * BCP 47 locale for Intl.Segmenter. A fixed default keeps server and client
   * segmentation identical, which keeps hydration stable.
   * @default 'en'
   */
  locale?: string;

  /**
   * Display-size optical spacing: applies `tracking`, `font-kerning: normal`
   * and, in `chars` mode, restores pair kerning lost by splitting.
   * @default true
   */
  opticalKerning?: boolean;
  /**
   * Letter-spacing for the whole headline. An explicit value always applies.
   * Without it, `-0.035em` applies while `opticalKerning` is on.
   */
  tracking?: string;
  /**
   * Pair-kerning source for `chars` mode.
   * - `measure`: reads the real kerning of the rendered font from the DOM after
   *   fonts load (falls back to the table before that and when measuring fails).
   * - `table`: built-in display pairs only (AV, WA, To, Tr, Ty, Yo, Ly, LT, fi, fl).
   * @default 'measure'
   */
  kerningSource?: ChromaticRevealKerningSource;

  /**
   * Reveal trigger.
   * - `viewport`: IntersectionObserver with `threshold`, `rootMargin`, `once`.
   * - `mount`: reveals on mount after `delayMs`.
   * - `scroll`: scrubs the reveal with scroll position between `scrollStart`
   *   and `scrollEnd`, smoothed by the per-unit springs.
   * - `manual`: follows `revealed`; `replayKey` replays.
   * @default 'viewport'
   */
  trigger?: ChromaticRevealTrigger;
  /** Visible fraction that counts as "in view" (`viewport`). @default 0.2 */
  threshold?: number;
  /** IntersectionObserver root margin (`viewport`). @default '0px 0px -10% 0px' */
  rootMargin?: string;
  /**
   * `viewport` only. `true` reveals once and stops observing. `false` hides
   * again when the element leaves the viewport.
   * @default true
   */
  once?: boolean;
  /**
   * `scroll` only. Viewport-height fraction (0 = top, 1 = bottom) that the
   * element's top edge must reach for the scrub to start.
   * @default 0.9
   */
  scrollStart?: number;
  /**
   * `scroll` only. Viewport-height fraction that the element's top edge must
   * reach for the reveal to be complete.
   * @default 0.4
   */
  scrollEnd?: number;
  /** Delay in ms between the trigger and the first unit. @default 0 */
  delayMs?: number;
  /**
   * `manual` only. `true` reveals, `false` hides. Pass `false` initially to
   * mount hidden.
   * @default true
   */
  revealed?: boolean;
  /**
   * Changing this value snaps every unit back into the slit and replays the
   * reveal when the trigger condition holds. Ignored by `scroll`.
   */
  replayKey?: string | number;

  /** `up` rises from below the slit, `down` drops from above it. @default 'up' */
  direction?: ChromaticRevealDirection;
  /** Spring stiffness k. @default 140 */
  stiffness?: number;
  /** Spring damping c. Default gives a damping ratio of about 0.85. @default 20 */
  damping?: number;
  /** Spring mass m. @default 1 */
  mass?: number;
  /**
   * Delay in ms between consecutive units.
   * @default 28 for chars, 70 for words, 120 for lines
   */
  staggerMs?: number;
  /** Unit that leads the stagger wave. @default 'start' */
  staggerFrom?: ChromaticRevealStaggerFrom;
  /** Hidden offset as a percentage of the unit height. @default 112 */
  travel?: number;
  /** Hidden elevation angle in degrees (rotateX). @default 16 */
  tilt?: number;
  /** Hidden defocus in px. @default 10 */
  blur?: number;
  /** Peak chromatic split in px, reached only at peak velocity. @default 0.6 */
  dispersion?: number;
  /** Settled ink colour. @default '#F4F9FF' */
  inkColor?: string;

  /**
   * Studio sheen.
   * - `once`: one pass after the reveal lands.
   * - `hover`: one pass per pointer enter.
   * - `loop`: repeats every `sheenRepeatDelayMs` while on screen.
   * - `none`: off.
   * @default 'once'
   */
  sheen?: ChromaticRevealSheen;
  /** Sheen gradient angle in degrees (CSS convention, 0 = to top). @default 45 */
  sheenAngle?: number;
  /** Duration of one sheen pass in ms. @default 1500 */
  sheenDurationMs?: number;
  /** Pause in ms between the reveal landing and the first pass. @default 160 */
  sheenDelayMs?: number;
  /** `loop` only. Pause in ms between passes. @default 2800 */
  sheenRepeatDelayMs?: number;
  /** Sheen opacity multiplier, 0 to 1. @default 0.9 */
  sheenIntensity?: number;

  /**
   * Called when every unit has come fully to rest in the revealed state.
   * Fires again after each replay or re-entry.
   */
  onRevealComplete?: () => void;
  /** Optional Bower vault accent hex used as the default settled ink colour. */
  accentHex?: string | null;
}

/* -------------------------------------------------------------------------- */
/* Design tokens                                                              */
/* -------------------------------------------------------------------------- */

const PALETTE = {
  ink: "#F4F9FF",
  /** #9CD3FF ice-cyan key light */
  ice: "156, 211, 255",
  /** #D4EEFF frost highlight */
  frost: "212, 238, 255",
  /** #E8F6FF pearl step 0 */
  pearl0: "232, 246, 255",
  /** #C6E6FF pearl step 1 */
  pearl1: "198, 230, 255",
  /** #DBD7FF pearl step 2 */
  pearl2: "219, 215, 255",
  /** #F4E5D6 warm silver, pearl step 3 */
  pearl3: "244, 229, 214",
} as const;

/** Optical bleed above and below each slit, so g / y / p / q and accents never clip. */
const BLEED = "0.14em";
/** Horizontal clip relief, so italic overhang and defocus are never cut sideways. */
const SIDE_BLEED = "-0.35em";
/** Perspective for the elevation tilt, relative to the unit's own font size. */
const PERSPECTIVE = "8em";

const SPRING_STEP = 1 / 240;
const REST_SPEED = 0.01;
const REST_DELTA = 0.01;
const MAX_FRAME_SECONDS = 0.064;
const NEAR_DELTA = 0.8;
const NEAR_SPEED = 40;
const PAIR_JOIN = "\u0000";
const MAX_KERN_PAIRS = 512;

/**
 * Display kerning pairs in em, used when the font cannot be measured. They
 * restore the tightness that splitting into separate boxes removes.
 */
const KERN_TABLE: Readonly<Record<string, number>> = {
  AT: -0.06,
  AV: -0.075,
  AW: -0.05,
  AY: -0.07,
  Av: -0.03,
  Aw: -0.025,
  Ay: -0.03,
  FA: -0.05,
  Fa: -0.035,
  Fe: -0.03,
  Fo: -0.035,
  "F,": -0.09,
  "F.": -0.09,
  LT: -0.075,
  LV: -0.065,
  LW: -0.05,
  LY: -0.075,
  Ly: -0.04,
  PA: -0.05,
  Pa: -0.02,
  "P,": -0.1,
  "P.": -0.1,
  TA: -0.06,
  Ta: -0.07,
  Tc: -0.07,
  Te: -0.07,
  To: -0.07,
  Tr: -0.05,
  Tu: -0.05,
  Tw: -0.05,
  Ty: -0.055,
  "T,": -0.075,
  "T.": -0.075,
  VA: -0.075,
  Va: -0.05,
  Ve: -0.05,
  Vo: -0.05,
  "V,": -0.08,
  "V.": -0.08,
  WA: -0.05,
  Wa: -0.04,
  We: -0.04,
  Wo: -0.04,
  "W,": -0.06,
  "W.": -0.06,
  YA: -0.07,
  Ya: -0.06,
  Ye: -0.06,
  Yo: -0.07,
  Yu: -0.05,
  "Y,": -0.085,
  "Y.": -0.085,
  fi: -0.015,
  fl: -0.012,
  ff: -0.01,
  "r,": -0.04,
  "r.": -0.04,
  "v,": -0.035,
  "v.": -0.035,
  "w,": -0.03,
  "w.": -0.03,
  "y,": -0.035,
  "y.": -0.035,
};

/* -------------------------------------------------------------------------- */
/* Static styles                                                              */
/* -------------------------------------------------------------------------- */

const SR_ONLY_STYLE: CSSProperties = {
  position: "absolute",
  width: "1px",
  height: "1px",
  padding: 0,
  margin: "-1px",
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
  border: 0,
  userSelect: "none",
  WebkitUserSelect: "none",
};

const WORD_STYLE: CSSProperties = { display: "inline-block", whiteSpace: "nowrap" };

const SPACE_STYLE: CSSProperties = { whiteSpace: "pre-wrap" };

/**
 * The slit. clip-path instead of overflow:hidden keeps the inline-block
 * baseline on the text (overflow:hidden would move it to the bottom margin
 * edge) and lets the clip extend sideways while staying tight vertically.
 */
const MASK_INLINE_STYLE: CSSProperties = {
  display: "inline-block",
  paddingTop: BLEED,
  paddingBottom: BLEED,
  marginTop: `-${BLEED}`,
  marginBottom: `-${BLEED}`,
  clipPath: `inset(0 ${SIDE_BLEED})`,
};

const MASK_BLOCK_STYLE: CSSProperties = Object.assign({}, MASK_INLINE_STYLE, {
  display: "block",
});

const GHOST_STYLE: CSSProperties = {
  position: "absolute",
  left: 0,
  right: 0,
  top: 0,
  height: 0,
  margin: 0,
  border: 0,
  padding: "inherit",
  overflow: "hidden",
  visibility: "hidden",
  pointerEvents: "none",
  userSelect: "none",
  WebkitUserSelect: "none",
};

/* -------------------------------------------------------------------------- */
/* Small helpers                                                              */
/* -------------------------------------------------------------------------- */

const useIsoLayoutEffect: typeof useLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

function directionSign(direction: ChromaticRevealDirection): number {
  return direction === "down" ? -1 : 1;
}

function hiddenTransform(
  travel: number,
  tilt: number,
  direction: ChromaticRevealDirection,
): string {
  const sign = directionSign(direction);
  return `perspective(${PERSPECTIVE}) translate3d(0, ${travel * sign}%, 0) rotateX(${tilt * sign}deg)`;
}

function staggerOrder(index: number, count: number, from: ChromaticRevealStaggerFrom): number {
  if (from === "end") return count - 1 - index;
  if (from === "center") return Math.abs(index - (count - 1) / 2);
  return index;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

/** Layout offset of `el` inside `root`, ignoring transforms on the way. */
function offsetWithin(el: HTMLElement, root: HTMLElement): Point | null {
  let x = 0;
  let y = 0;
  let node: HTMLElement | null = el;
  while (node !== null && node !== root) {
    x += node.offsetLeft;
    y += node.offsetTop;
    const parent: Element | null = node.offsetParent;
    node = parent instanceof HTMLElement ? parent : null;
  }
  return node === root ? { x, y } : null;
}

function rectOffset(el: HTMLElement, rootBox: DOMRect, scale: number): Point {
  const box = el.getBoundingClientRect();
  const safe = scale > 0 ? scale : 1;
  return { x: (box.left - rootBox.left) / safe, y: (box.top - rootBox.top) / safe };
}

/**
 * Low-saturation silver / ice-cyan specular band. Stop positions follow two
 * custom properties written by the frame loop:
 *   --crt-sheen-c  band centre along the gradient line, px
 *   --crt-sheen-b  band half-width, px
 */
function buildSheenGradient(angle: number, intensity: number): string {
  const k = clamp(intensity, 0, 1);
  const at = (factor: number): string =>
    factor === 0
      ? "var(--crt-sheen-c, -100000px)"
      : `calc(var(--crt-sheen-c, -100000px) + var(--crt-sheen-b, 48px) * ${factor})`;
  const stop = (rgb: string, alpha: number, factor: number): string =>
    `rgba(${rgb}, ${(alpha * k).toFixed(3)}) ${at(factor)}`;
  const stops = [
    stop(PALETTE.pearl0, 0, -1),
    stop(PALETTE.pearl2, 0.1, -0.72),
    stop(PALETTE.ice, 0.42, -0.42),
    stop(PALETTE.frost, 0.78, -0.14),
    stop("255, 255, 255", 0.98, 0),
    stop(PALETTE.pearl0, 0.74, 0.16),
    stop(PALETTE.pearl1, 0.36, 0.44),
    stop(PALETTE.pearl3, 0.12, 0.74),
    stop(PALETTE.pearl3, 0, 1),
  ];
  return `linear-gradient(${angle}deg, ${stops.join(", ")})`;
}

/* -------------------------------------------------------------------------- */
/* Grapheme-safe segmentation                                                 */
/* -------------------------------------------------------------------------- */

interface SegmentDataLike {
  readonly segment: string;
  readonly isWordLike?: boolean;
}

interface SegmenterLike {
  segment(input: string): Iterable<SegmentDataLike>;
}

type SegmenterCtor = new (
  locales?: string,
  options?: { granularity?: "grapheme" | "word" | "sentence" },
) => SegmenterLike;

/**
 * Fallback grapheme matcher for runtimes without Intl.Segmenter: regional
 * indicator pairs, combining marks, variation selectors, skin-tone modifiers,
 * tag sequences and ZWJ sequences stay in one cluster.
 */
const GRAPHEME_FALLBACK =
  /\p{Regional_Indicator}{2}|[\s\S](?:[\p{M}︎️\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]|‍[\s\S][\p{M}︎️\u{1F3FB}-\u{1F3FF}]*)*/gu;

/** Fallback word matcher: whitespace runs, single CJK ideographs / kana, letter runs, single other code points. */
const WORD_FALLBACK =
  /(\s+)|([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])|([\p{L}\p{N}\p{M}‍’'_-]+)|([\s\S])/gu;

const WHITESPACE = /^\s+$/u;
const OPENING_PUNCT = /^[\p{Ps}\p{Pi}¿¡]+$/u;
const STRAIGHT_QUOTES = /^["']+$/u;
const PICTOGRAPHIC = /\p{Extended_Pictographic}/u;

/**
 * Scripts that need contextual shaping or stacking. Splitting them into
 * separate boxes breaks joining, so in `chars` mode such a word animates as one
 * unit.
 */
const COMPLEX_SCRIPT =
  /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Mongolian}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Tibetan}\p{Script=Myanmar}\p{Script=Khmer}\p{Script=Thai}\p{Script=Lao}]/u;

const segmenterCache = new Map<string, SegmenterLike | null>();

function getSegmenter(locale: string, granularity: "grapheme" | "word"): SegmenterLike | null {
  const cacheKey = `${locale}|${granularity}`;
  const cached = segmenterCache.get(cacheKey);
  if (cached !== undefined) return cached;
  let made: SegmenterLike | null = null;
  if (typeof Intl !== "undefined") {
    const Ctor = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter;
    if (typeof Ctor === "function") {
      try {
        made = new Ctor(locale, { granularity });
      } catch {
        made = null;
      }
    }
  }
  segmenterCache.set(cacheKey, made);
  return made;
}

function splitGraphemes(value: string, locale: string): string[] {
  if (value.length === 0) return [];
  const segmenter = getSegmenter(locale, "grapheme");
  if (segmenter !== null) return Array.from(segmenter.segment(value), (part) => part.segment);
  return value.match(GRAPHEME_FALLBACK) ?? Array.from(value);
}

interface RawSegment {
  readonly text: string;
  readonly type: "word" | "space" | "punct";
}

function segmentWords(paragraph: string, locale: string): RawSegment[] {
  const out: RawSegment[] = [];
  if (paragraph.length === 0) return out;
  const segmenter = getSegmenter(locale, "word");
  if (segmenter !== null) {
    for (const part of segmenter.segment(paragraph)) {
      const piece = part.segment;
      if (WHITESPACE.test(piece)) out.push({ text: piece, type: "space" });
      else if (part.isWordLike === true) out.push({ text: piece, type: "word" });
      else out.push({ text: piece, type: "punct" });
    }
    return out;
  }
  for (const match of paragraph.matchAll(WORD_FALLBACK)) {
    const piece = match[0];
    if (match[1] !== undefined) out.push({ text: piece, type: "space" });
    else if (match[2] !== undefined || match[3] !== undefined)
      out.push({ text: piece, type: "word" });
    else out.push({ text: piece, type: "punct" });
  }
  return out;
}

interface WordToken {
  readonly kind: "word";
  readonly text: string;
  readonly graphemes: readonly string[];
  /** Complex-script word that must not be split into graphemes. */
  readonly atomic: boolean;
  /** Per grapheme: colour emoji, which gets no sheen layer. */
  readonly pictographic: readonly boolean[];
}

interface SpaceToken {
  readonly kind: "space";
  readonly text: string;
}

interface BreakToken {
  readonly kind: "break";
}

type Token = WordToken | SpaceToken | BreakToken;

interface WordDraft {
  readonly kind: "word";
  text: string;
}

/**
 * Splits text into words, whitespace runs and hard breaks. Closing punctuation
 * and emoji attach to the preceding word, opening punctuation to the following
 * word, so no line ever starts with a comma or ends with an opening bracket.
 */
function tokenize(text: string, locale: string): Token[] {
  const drafts: Array<WordDraft | SpaceToken | BreakToken> = [];
  const paragraphs = text.replace(/\r\n?/g, "\n").split("\n");

  paragraphs.forEach((paragraph, index) => {
    if (index > 0) drafts.push({ kind: "break" });
    let prefix = "";
    let glued = false;
    const pushWord = (value: string): void => {
      drafts.push({ kind: "word", text: value });
      glued = true;
    };

    for (const segment of segmentWords(paragraph, locale)) {
      if (segment.type === "space") {
        if (prefix.length > 0) {
          pushWord(prefix);
          prefix = "";
        }
        const previous = drafts[drafts.length - 1];
        if (previous !== undefined && previous.kind === "space") {
          drafts[drafts.length - 1] = { kind: "space", text: previous.text + segment.text };
        } else {
          drafts.push({ kind: "space", text: segment.text });
        }
        glued = false;
        continue;
      }
      if (segment.type === "punct") {
        const opening =
          OPENING_PUNCT.test(segment.text) || (!glued && STRAIGHT_QUOTES.test(segment.text));
        if (opening) {
          prefix += segment.text;
          continue;
        }
        const previous = drafts[drafts.length - 1];
        if (prefix.length === 0 && glued && previous !== undefined && previous.kind === "word") {
          previous.text += segment.text;
          continue;
        }
        pushWord(prefix + segment.text);
        prefix = "";
        continue;
      }
      pushWord(prefix + segment.text);
      prefix = "";
    }
    if (prefix.length > 0) pushWord(prefix);
  });

  return drafts.map((draft): Token => {
    if (draft.kind !== "word") return draft;
    const graphemes = splitGraphemes(draft.text, locale);
    return {
      kind: "word",
      text: draft.text,
      graphemes,
      atomic: COMPLEX_SCRIPT.test(draft.text),
      pictographic: graphemes.map((grapheme) => PICTOGRAPHIC.test(grapheme)),
    };
  });
}

/* -------------------------------------------------------------------------- */
/* Optical kerning                                                            */
/* -------------------------------------------------------------------------- */

interface KernPair {
  readonly a: string;
  readonly b: string;
}

interface KernState {
  readonly key: string;
  readonly map: Readonly<Record<string, number>>;
}

function tableKern(a: string, b: string): number {
  return KERN_TABLE[a + b] ?? 0;
}

function collectPairs(tokens: readonly Token[]): KernPair[] {
  const seen = new Set<string>();
  const out: KernPair[] = [];
  for (const token of tokens) {
    if (token.kind !== "word" || token.atomic) continue;
    for (let i = 0; i + 1 < token.graphemes.length; i += 1) {
      const a = token.graphemes[i];
      const b = token.graphemes[i + 1];
      if (a === undefined || b === undefined) continue;
      const key = a + PAIR_JOIN + b;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ a, b });
      if (out.length >= MAX_KERN_PAIRS) return out;
    }
  }
  return out;
}

/**
 * Measures the rendered font's own pair kerning, in em:
 *   kern(ab) = width(ab) - width(a) - width(b)
 * The probe inherits the root's family, weight, size, optical size, features
 * and text-transform, with letter-spacing forced to 0. One layout pass covers
 * every pair. Ancestor transforms are cancelled with a reference ratio.
 */
function measureKerning(
  root: HTMLElement,
  pairs: readonly KernPair[],
): Record<string, number> | null {
  if (typeof document === "undefined" || typeof window === "undefined" || pairs.length === 0) {
    return null;
  }
  const probe = document.createElement("span");
  probe.setAttribute("aria-hidden", "true");
  const probeStyle = probe.style;
  probeStyle.position = "absolute";
  probeStyle.left = "0";
  probeStyle.top = "0";
  probeStyle.height = "0";
  probeStyle.overflow = "hidden";
  probeStyle.visibility = "hidden";
  probeStyle.pointerEvents = "none";
  probeStyle.whiteSpace = "pre";
  probeStyle.letterSpacing = "0px";
  probeStyle.fontKerning = "normal";

  const make = (value: string): HTMLSpanElement => {
    const span = document.createElement("span");
    span.textContent = value;
    span.style.display = "inline-block";
    probe.appendChild(span);
    return span;
  };

  const reference = make("HHHHHHHHHH");
  const rows = pairs.map((pair) => ({
    key: pair.a + PAIR_JOIN + pair.b,
    ab: make(pair.a + pair.b),
    a: make(pair.a),
    b: make(pair.b),
  }));

  root.appendChild(probe);
  try {
    const fontSize = parseFloat(window.getComputedStyle(probe).fontSize);
    const layoutWidth = reference.offsetWidth;
    const visualWidth = reference.getBoundingClientRect().width;
    if (!(fontSize > 0) || layoutWidth <= 0 || visualWidth <= 0) return null;
    const scale = visualWidth / layoutWidth;
    const map: Record<string, number> = {};
    for (const row of rows) {
      const delta =
        (row.ab.getBoundingClientRect().width -
          row.a.getBoundingClientRect().width -
          row.b.getBoundingClientRect().width) /
        scale /
        fontSize;
      if (Number.isFinite(delta) && Math.abs(delta) >= 0.002) {
        map[row.key] = Math.round(clamp(delta, -0.3, 0.15) * 10000) / 10000;
      }
    }
    return map;
  } finally {
    root.removeChild(probe);
  }
}

function sameKern(
  a: Readonly<Record<string, number>>,
  b: Readonly<Record<string, number>>,
): boolean {
  const keysA = Object.keys(a);
  if (keysA.length !== Object.keys(b).length) return false;
  for (const key of keysA) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

/* -------------------------------------------------------------------------- */
/* Line measurement                                                           */
/* -------------------------------------------------------------------------- */

type LineRange = readonly [number, number];

interface LineState {
  readonly key: string;
  readonly signature: string;
  readonly ranges: readonly LineRange[];
}

/**
 * Groups word tokens into rendered lines by reading offsetTop from an
 * invisible ghost copy that wraps exactly like the visible text. Hard breaks
 * always end a line. Consecutive hard breaks produce empty lines.
 */
function measureLines(tokens: readonly Token[], ghost: HTMLElement): LineRange[] {
  const tops = new Map<number, number>();
  ghost.querySelectorAll<HTMLElement>("[data-crt-g]").forEach((el) => {
    tops.set(Number(el.getAttribute("data-crt-g")), el.offsetTop);
  });
  const fontSize = parseFloat(window.getComputedStyle(ghost).fontSize);
  const tolerance = Number.isFinite(fontSize) && fontSize > 0 ? fontSize * 0.5 : 4;

  const ranges: LineRange[] = [];
  let current: { from: number; to: number; top: number } | null = null;
  let afterBreak = true;

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined) continue;
    if (token.kind === "break") {
      if (current !== null) {
        ranges.push([current.from, current.to]);
        current = null;
      } else if (afterBreak) {
        ranges.push([index, index]);
      }
      afterBreak = true;
      continue;
    }
    afterBreak = false;
    if (token.kind === "space") {
      if (current !== null) current.to = index + 1;
      continue;
    }
    const top = tops.get(index) ?? 0;
    if (current !== null && Math.abs(top - current.top) < tolerance) {
      current.to = index + 1;
      continue;
    }
    if (current !== null) ranges.push([current.from, current.to]);
    current = { from: index, to: index + 1, top };
  }

  if (current !== null) ranges.push([current.from, current.to]);
  return ranges;
}

function lineText(tokens: readonly Token[], from: number, to: number): string {
  let out = "";
  for (let i = from; i < to; i += 1) {
    const token = tokens[i];
    if (token !== undefined && token.kind !== "break") out += token.text;
  }
  return out.replace(/^\s+|\s+$/gu, "");
}

/* -------------------------------------------------------------------------- */
/* prefers-reduced-motion                                                     */
/* -------------------------------------------------------------------------- */

const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";

function reducedQuery(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  return window.matchMedia(REDUCED_QUERY);
}

function subscribeReduced(onChange: () => void): () => void {
  const query = reducedQuery();
  if (query === null) return () => undefined;
  if (typeof query.addEventListener === "function") {
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }
  query.addListener(onChange);
  return () => query.removeListener(onChange);
}

function readReduced(): boolean {
  const query = reducedQuery();
  return query?.matches ?? false;
}

function readReducedOnServer(): boolean {
  return false;
}

function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReduced, readReduced, readReducedOnServer);
}

/* -------------------------------------------------------------------------- */
/* Reveal engine (imperative, frame-driven, React-free)                       */
/* -------------------------------------------------------------------------- */

interface EngineConfig {
  readonly trigger: ChromaticRevealTrigger;
  readonly direction: ChromaticRevealDirection;
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
  readonly staggerMs: number;
  readonly staggerFrom: ChromaticRevealStaggerFrom;
  readonly delayMs: number;
  readonly travel: number;
  readonly tilt: number;
  readonly blur: number;
  readonly dispersion: number;
  readonly scrollStart: number;
  readonly scrollEnd: number;
  readonly sheen: ChromaticRevealSheen;
  readonly sheenAngle: number;
  readonly sheenDurationMs: number;
  readonly sheenDelayMs: number;
  readonly sheenRepeatDelayMs: number;
  readonly onRevealComplete: (() => void) | undefined;
}

/**
 * One spring per unit. `x` is the remaining travel in percent:
 * 100 = hidden inside the slit, 0 = landed. Rest thresholds apply to this
 * scale, so the final snap is at most 0.01% of the travel (sub-pixel).
 */
interface Sim {
  readonly el: HTMLElement;
  readonly order: number;
  x: number;
  v: number;
  target: number;
  startAt: number;
  moving: boolean;
  promoted: boolean;
}

interface RevealEngine {
  init(contentKey: string): void;
  refresh(): void;
  show(): void;
  hide(): void;
  replay(showAfter: boolean): void;
  setReduced(reduced: boolean): void;
  setInView(inView: boolean): void;
  isInView(): boolean;
  setSheenVisible(visible: boolean): void;
  markScroll(): void;
  hoverSheen(): void;
  destroy(): void;
}

function createRevealEngine(
  rootRef: RefObject<HTMLElement | null>,
  cfgRef: RefObject<EngineConfig>,
): RevealEngine {
  let sims: Sim[] = [];
  let maxOrder = 0;
  let raf = 0;
  let wakeTimer = 0;
  let sheenTimer = 0;
  let last = 0;
  let logical: "hidden" | "shown" = "hidden";
  let revealBase = 0;
  let complete = false;
  let reduced = false;
  let inView = false;
  let sheenVisible = true;
  let sheenArmed = false;
  let sheenStart = -1;
  let sheenSpan = 0;
  let sheenBand = 0;
  let scrollDirty = false;
  let scrollProgress = 0;
  let lastContentKey: string | null = null;

  const hasWindow = (): boolean => typeof window !== "undefined";
  const clock = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());
  const cfg = (): EngineConfig => cfgRef.current;
  const omegaOf = (c: EngineConfig): number =>
    Math.sqrt(Math.max(1, c.stiffness) / Math.max(0.01, c.mass));
  const allLanded = (): boolean => sims.length > 0 && sims.every((s) => !s.moving && s.x === 0);

  const fireComplete = (): void => {
    complete = true;
    const callback = cfg().onRevealComplete;
    if (callback !== undefined) callback();
  };

  /* ---- style writers --------------------------------------------------- */

  const writeShown = (s: Sim): void => {
    const st = s.el.style;
    st.transform = "none";
    st.opacity = "1";
    st.filter = "none";
    st.textShadow = "none";
    st.willChange = "auto";
    s.promoted = false;
  };

  const writeHidden = (s: Sim): void => {
    const c = cfg();
    const st = s.el.style;
    if (reduced) {
      st.transform = "none";
      st.filter = "none";
    } else {
      st.transform = hiddenTransform(c.travel, c.tilt, c.direction);
      st.filter = c.blur > 0 ? `blur(${c.blur}px)` : "none";
    }
    st.opacity = "0";
    st.textShadow = "none";
    st.willChange = "auto";
    s.promoted = false;
  };

  const writeMotion = (s: Sim, omega: number, resting: boolean): void => {
    const c = cfg();
    const st = s.el.style;
    const sign = directionSign(c.direction);
    const remaining = s.x / 100;
    const progress = 1 - remaining;

    if (!resting && !s.promoted) {
      st.willChange = "transform, opacity, filter";
      s.promoted = true;
    } else if (resting && s.promoted) {
      st.willChange = "auto";
      s.promoted = false;
    }

    st.transform = `perspective(${PERSPECTIVE}) translate3d(0, ${(remaining * c.travel * sign).toFixed(3)}%, 0) rotateX(${(remaining * c.tilt * sign).toFixed(3)}deg)`;
    const defocus = Math.max(0, remaining) * c.blur;
    st.filter = defocus > 0.04 ? `blur(${defocus.toFixed(2)}px)` : "none";
    st.opacity = clamp(progress * 1.3 - 0.08, 0, 1).toFixed(3);

    // Transient dispersion: proportional to |v| relative to the theoretical
    // peak speed of a critically damped full-travel move (100 * omega / e).
    const peak = 100 * omega * 0.3679;
    const speed = peak > 0 ? clamp(Math.abs(s.v) / peak, 0, 1) : 0;
    const split = c.dispersion * speed;
    if (resting || split < 0.02) {
      st.textShadow = "none";
      return;
    }
    const heading = (s.v < 0 ? -1 : 1) * sign;
    const alpha = (0.72 * speed).toFixed(3);
    st.textShadow =
      `${(-0.5 * split).toFixed(3)}px ${(heading * split).toFixed(3)}px 0 rgba(${PALETTE.ice}, ${alpha}), ` +
      `${(0.5 * split).toFixed(3)}px ${(-heading * split).toFixed(3)}px 0 rgba(${PALETTE.pearl3}, ${alpha})`;
  };

  const writeRest = (s: Sim, omega: number): void => {
    if (s.x <= 0) writeShown(s);
    else if (s.x >= 100) writeHidden(s);
    else writeMotion(s, omega, true);
  };

  /* ---- scheduling ------------------------------------------------------ */

  const wake = (): void => {
    if (!hasWindow() || raf !== 0) return;
    if (wakeTimer !== 0) {
      window.clearTimeout(wakeTimer);
      wakeTimer = 0;
    }
    raf = window.requestAnimationFrame(tick);
  };

  const retarget = (s: Sim, target: number, startAt: number, now: number): void => {
    if (!s.moving && s.x === target && s.v === 0) {
      s.target = target;
      return;
    }
    // A unit already in flight reverses at once; a resting unit honours the stagger.
    const inFlight = s.v !== 0 || (s.x > 0 && s.x < 100);
    s.target = target;
    s.startAt = inFlight ? now : startAt;
    s.moving = true;
  };

  const snapAll = (): void => {
    const target = logical === "shown" ? 0 : 100;
    for (const s of sims) {
      s.x = target;
      s.v = 0;
      s.target = target;
      s.moving = false;
      if (target === 0) writeShown(s);
      else writeHidden(s);
    }
    if (logical === "shown" && sims.length > 0 && !complete) fireComplete();
  };

  /* ---- sheen ----------------------------------------------------------- */

  const clearSheenTimer = (): void => {
    if (sheenTimer !== 0 && hasWindow()) window.clearTimeout(sheenTimer);
    sheenTimer = 0;
  };

  const cancelSheen = (): void => {
    clearSheenTimer();
    if (sheenStart >= 0) {
      sheenStart = -1;
      const root = rootRef.current;
      if (root !== null) root.style.setProperty("--crt-sheen-o", "0");
    }
  };

  const startSheen = (): void => {
    const root = rootRef.current;
    const c = cfg();
    if (root === null || !hasWindow() || reduced || c.sheen === "none" || logical !== "shown")
      return;
    const width = root.offsetWidth;
    const height = root.offsetHeight;
    if (width <= 0 || height <= 0) return;

    // Gradient line length of a width x height box at the sheen angle.
    const angle = (c.sheenAngle * Math.PI) / 180;
    sheenSpan = Math.abs(width * Math.sin(angle)) + Math.abs(height * Math.cos(angle));
    const fontSize = parseFloat(window.getComputedStyle(root).fontSize);
    sheenBand = (Number.isFinite(fontSize) && fontSize > 0 ? fontSize : 16) * 0.9;

    // Every sheen layer paints one shared root-sized gradient, offset by its
    // own layout position, so the band stays continuous across units.
    const rootBox = root.getBoundingClientRect();
    const scale = rootBox.width / width;
    root.querySelectorAll<HTMLElement>("[data-crt-v] [data-crt-s]").forEach((layer) => {
      const offset = offsetWithin(layer, root) ?? rectOffset(layer, rootBox, scale);
      layer.style.backgroundSize = `${width}px ${height}px`;
      layer.style.backgroundPosition = `${(-offset.x).toFixed(2)}px ${(-offset.y).toFixed(2)}px`;
    });

    root.style.setProperty("--crt-sheen-b", `${sheenBand.toFixed(2)}px`);
    root.style.setProperty("--crt-sheen-c", `${(-sheenBand).toFixed(2)}px`);
    root.style.setProperty("--crt-sheen-o", "1");
    sheenStart = clock();
    wake();
  };

  const scheduleSheen = (delay: number): void => {
    const c = cfg();
    if (!hasWindow() || reduced || (c.sheen !== "once" && c.sheen !== "loop")) return;
    clearSheenTimer();
    sheenTimer = window.setTimeout(
      () => {
        sheenTimer = 0;
        startSheen();
      },
      Math.max(0, delay),
    );
  };

  const stepSheen = (now: number, root: HTMLElement): boolean => {
    const c = cfg();
    const t = (now - sheenStart) / Math.max(120, c.sheenDurationMs);
    if (t >= 1) {
      sheenStart = -1;
      root.style.setProperty("--crt-sheen-c", `${(sheenSpan + sheenBand).toFixed(2)}px`);
      root.style.setProperty("--crt-sheen-o", "0");
      if (c.sheen === "loop" && sheenVisible && logical === "shown") {
        scheduleSheen(c.sheenRepeatDelayMs);
      }
      return false;
    }
    const eased = easeInOutCubic(clamp(t, 0, 1));
    const centre = -sheenBand + eased * (sheenSpan + 2 * sheenBand);
    root.style.setProperty("--crt-sheen-c", `${centre.toFixed(2)}px`);
    return true;
  };

  /* ---- scroll scrub ---------------------------------------------------- */

  const measureScroll = (root: HTMLElement, snap: boolean): void => {
    if (!hasWindow()) return;
    const c = cfg();
    const box = root.getBoundingClientRect();
    const viewport = window.innerHeight || document.documentElement.clientHeight || 1;
    const startY = viewport * c.scrollStart;
    const endY = viewport * c.scrollEnd;
    const range = startY - endY;
    const raw = range !== 0 ? (startY - box.top) / range : box.top <= endY ? 1 : 0;
    const progress = clamp(raw, 0, 1);
    const previous = scrollProgress;
    scrollProgress = progress;

    if (progress >= 1 && previous < 1) {
      logical = "shown";
      sheenArmed = c.sheen === "once" || c.sheen === "loop";
    } else if (progress < 1 && previous >= 1) {
      logical = "hidden";
      complete = false;
      sheenArmed = false;
      cancelSheen();
    }

    // Wave: each unit owns a window of `spread` slots along the progress axis.
    const omega = omegaOf(c);
    const spread = Math.max(1, Math.min(maxOrder + 1, 2.5 + (maxOrder + 1) * 0.18));
    for (const s of sims) {
      const local = clamp((progress * (maxOrder + spread) - s.order) / spread, 0, 1);
      const target = (1 - smoothstep(local)) * 100;
      if (snap) {
        s.x = target;
        s.v = 0;
        s.target = target;
        s.moving = false;
        writeRest(s, omega);
      } else if (Math.abs(target - s.target) > 0.0005) {
        s.target = target;
        s.startAt = 0;
        s.moving = true;
      }
    }
  };

  /* ---- frame loop ------------------------------------------------------ */

  function tick(now: number): void {
    raf = 0;
    const root = rootRef.current;
    if (root === null || !root.isConnected) {
      last = 0;
      return;
    }
    const c = cfg();
    const dt = last > 0 ? clamp((now - last) / 1000, 0, MAX_FRAME_SECONDS) : 1 / 60;
    last = now;

    if (c.trigger === "scroll" && scrollDirty && !reduced) {
      scrollDirty = false;
      measureScroll(root, false);
    }
    scrollDirty = false;

    // Second-order damped spring, semi-implicit Euler at a fixed 240 Hz step.
    const k = Math.max(1, c.stiffness);
    const damping = Math.max(0, c.damping);
    const mass = Math.max(0.01, c.mass);
    const omega = Math.sqrt(k / mass);
    const steps = Math.max(1, Math.ceil(dt / SPRING_STEP));
    const h = dt / steps;

    let integrating = false;
    let nextStart = Number.POSITIVE_INFINITY;
    let near = sims.length > 0;

    for (const s of sims) {
      if (!s.moving) {
        if (s.x !== 0) near = false;
        continue;
      }
      if (now < s.startAt) {
        if (s.startAt < nextStart) nextStart = s.startAt;
        near = false;
        continue;
      }
      for (let i = 0; i < steps; i += 1) {
        const acceleration = (-k * (s.x - s.target) - damping * s.v) / mass;
        s.v += acceleration * h;
        s.x += s.v * h;
      }
      if (Math.abs(s.v) < REST_SPEED && Math.abs(s.x - s.target) < REST_DELTA) {
        s.x = s.target;
        s.v = 0;
        s.moving = false;
        writeRest(s, omega);
      } else {
        integrating = true;
        writeMotion(s, omega, false);
      }
      if (Math.abs(s.x) > NEAR_DELTA || Math.abs(s.v) > NEAR_SPEED) near = false;
    }

    if (logical === "shown") {
      // The sheen starts on perceptual landing; the callback waits for true rest.
      if (sheenArmed && near) {
        sheenArmed = false;
        scheduleSheen(c.sheenDelayMs);
      }
      if (!complete && allLanded()) fireComplete();
    }

    const sweeping = sheenStart >= 0 ? stepSheen(now, root) : false;

    if (integrating || sweeping || scrollDirty) {
      raf = window.requestAnimationFrame(tick);
      return;
    }
    last = 0;
    if (nextStart !== Number.POSITIVE_INFINITY) {
      const wait = nextStart - now;
      if (wait <= 34) {
        raf = window.requestAnimationFrame(tick);
      } else {
        wakeTimer = window.setTimeout(() => {
          wakeTimer = 0;
          wake();
        }, wait - 16);
      }
    }
  }

  /* ---- public API ------------------------------------------------------ */

  const init = (contentKey: string): void => {
    const root = rootRef.current;
    const c = cfg();
    const contentChanged = lastContentKey !== contentKey;
    lastContentKey = contentKey;
    const wasComplete = complete;
    if (root === null) {
      sims = [];
      return;
    }

    const nodes = Array.from(root.querySelectorAll<HTMLElement>("[data-crt-v] [data-crt-i]"));
    const count = nodes.length;
    maxOrder = 0;
    sims = nodes.map((el, index) => {
      const order = staggerOrder(index, count, c.staggerFrom);
      if (order > maxOrder) maxOrder = order;
      return { el, order, x: 100, v: 0, target: 100, startAt: 0, moving: false, promoted: false };
    });

    if (c.trigger === "scroll") {
      if (reduced) {
        logical = "shown";
        snapAll();
        return;
      }
      if (contentChanged) {
        for (const s of sims) writeHidden(s);
      } else {
        measureScroll(root, true);
      }
      scrollDirty = true;
      wake();
      return;
    }

    if (reduced) {
      snapAll();
      return;
    }

    // Re-measured lines of an already-landed headline: stay landed, no replay.
    if (!contentChanged && wasComplete && logical === "shown") {
      for (const s of sims) {
        s.x = 0;
        s.target = 0;
        writeShown(s);
      }
      return;
    }

    for (const s of sims) writeHidden(s);
    if (logical !== "shown") return;

    const now = clock();
    if (contentChanged) {
      revealBase = now + Math.max(0, c.delayMs);
      complete = false;
      cancelSheen();
      sheenArmed = c.sheen === "once" || c.sheen === "loop";
    }
    for (const s of sims) retarget(s, 0, revealBase + s.order * c.staggerMs, now);
    wake();
  };

  const refresh = (): void => {
    const omega = omegaOf(cfg());
    for (const s of sims) {
      if (!s.moving) writeRest(s, omega);
    }
  };

  const show = (): void => {
    if (logical === "shown" && allLanded()) return;
    logical = "shown";
    if (reduced) {
      snapAll();
      return;
    }
    const c = cfg();
    const now = clock();
    revealBase = now + Math.max(0, c.delayMs);
    complete = false;
    sheenArmed = c.sheen === "once" || c.sheen === "loop";
    for (const s of sims) retarget(s, 0, revealBase + s.order * c.staggerMs, now);
    wake();
  };

  const hide = (): void => {
    if (logical === "hidden") return;
    logical = "hidden";
    complete = false;
    sheenArmed = false;
    cancelSheen();
    if (reduced) {
      snapAll();
      return;
    }
    const c = cfg();
    const now = clock();
    for (const s of sims) {
      retarget(s, 100, now + (maxOrder - s.order) * c.staggerMs * 0.45, now);
    }
    wake();
  };

  const replay = (showAfter: boolean): void => {
    cancelSheen();
    complete = false;
    sheenArmed = false;
    logical = "hidden";
    for (const s of sims) {
      s.x = 100;
      s.v = 0;
      s.target = 100;
      s.moving = false;
      writeHidden(s);
    }
    if (showAfter) show();
  };

  const destroy = (): void => {
    if (hasWindow()) {
      if (raf !== 0) window.cancelAnimationFrame(raf);
      if (wakeTimer !== 0) window.clearTimeout(wakeTimer);
      if (sheenTimer !== 0) window.clearTimeout(sheenTimer);
    }
    raf = 0;
    wakeTimer = 0;
    sheenTimer = 0;
    last = 0;
    sheenStart = -1;
  };

  const setReduced = (next: boolean): void => {
    if (next === reduced) return;
    reduced = next;
    if (!next) return;
    destroy();
    cancelSheen();
    sheenArmed = false;
    if (cfg().trigger !== "manual") logical = "shown";
    snapAll();
  };

  const setSheenVisible = (visible: boolean): void => {
    sheenVisible = visible;
    const c = cfg();
    if (c.sheen !== "loop") return;
    if (!visible) {
      clearSheenTimer();
      return;
    }
    if (complete && sheenStart < 0 && sheenTimer === 0) scheduleSheen(c.sheenDelayMs);
  };

  return {
    init,
    refresh,
    show,
    hide,
    replay,
    setReduced,
    setInView: (value: boolean) => {
      inView = value;
    },
    isInView: () => inView,
    setSheenVisible,
    markScroll: () => {
      if (reduced) return;
      scrollDirty = true;
      wake();
    },
    hoverSheen: () => {
      if (cfg().sheen !== "hover" || sheenStart >= 0) return;
      startSheen();
    },
    destroy,
  };
}

/* -------------------------------------------------------------------------- */
/* Component                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Awwwards-grade split-text reveal for display typography on the Bower
 * obsidian darkroom palette. See the module header for the engineering
 * contract and `ChromaticRevealTextProps` for every option.
 */
export function ChromaticRevealText(props: ChromaticRevealTextProps) {
  const {
    text,
    as: tag = "h1",
    id,
    className,
    style,
    splitBy = "chars",
    locale = "en",
    opticalKerning = true,
    tracking,
    kerningSource = "measure",
    trigger = "viewport",
    threshold = 0.2,
    rootMargin = "0px 0px -10% 0px",
    once = true,
    scrollStart = 0.9,
    scrollEnd = 0.4,
    delayMs = 0,
    revealed = true,
    replayKey,
    direction = "up",
    stiffness = 140,
    damping = 20,
    mass = 1,
    staggerMs,
    staggerFrom = "start",
    travel = 112,
    tilt = 16,
    blur = 10,
    dispersion = 0.6,
    inkColor,
    accentHex = null,
    sheen = "once",
    sheenAngle = 45,
    sheenDurationMs = 1500,
    sheenDelayMs = 160,
    sheenRepeatDelayMs = 2800,
    sheenIntensity = 0.9,
    onRevealComplete,
  } = props;

  const rawId = useId();
  const uid = useMemo(() => `crt-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`, [rawId]);
  const reduced = usePrefersReducedMotion();
  const resolvedInkColor = inkColor ?? accentHex ?? PALETTE.ink;

  const rootRef = useRef<HTMLElement | null>(null);
  const setRoot = useCallback((node: HTMLElement | null) => {
    rootRef.current = node;
  }, []);

  const resolvedStagger = Math.max(
    0,
    staggerMs ?? (splitBy === "lines" ? 120 : splitBy === "words" ? 70 : 28),
  );
  const safeBlur = Math.max(0, blur);

  const config: EngineConfig = {
    trigger,
    direction,
    stiffness,
    damping,
    mass,
    staggerMs: resolvedStagger,
    staggerFrom,
    delayMs,
    travel,
    tilt,
    blur: safeBlur,
    dispersion: Math.max(0, dispersion),
    scrollStart,
    scrollEnd,
    sheen,
    sheenAngle,
    sheenDurationMs,
    sheenDelayMs,
    sheenRepeatDelayMs,
    onRevealComplete,
  };
  const cfgRef = useRef<EngineConfig>(config);
  const engineRef = useRef<RevealEngine | null>(null);
  if (engineRef.current === null) engineRef.current = createRevealEngine(rootRef, cfgRef);
  const engine = engineRef.current;

  const tokens = useMemo(() => tokenize(text, locale), [text, locale]);
  const contentKey = `${splitBy}\u0001${locale}\u0001${text}`;
  const kernPairs = useMemo(
    () => (splitBy === "chars" && opticalKerning ? collectPairs(tokens) : []),
    [splitBy, opticalKerning, tokens],
  );

  const [kernState, setKernState] = useState<KernState | null>(null);
  const [lineState, setLineState] = useState<LineState | null>(null);

  const measuredKern =
    kerningSource === "measure" && kernState !== null && kernState.key === contentKey
      ? kernState.map
      : null;
  const linesReady = splitBy === "lines" && lineState !== null && lineState.key === contentKey;
  const unitsKey =
    splitBy === "lines"
      ? linesReady && lineState !== null
        ? `${contentKey}\u0002${lineState.signature}`
        : null
      : contentKey;

  /* ---- effects (declaration order is execution order) ------------------ */

  // 1. Latest props for the engine. Runs on every commit, before the others.
  useIsoLayoutEffect(() => {
    cfgRef.current = config;
  });

  // 2. Real pair kerning of the rendered font (chars mode).
  useIsoLayoutEffect(() => {
    if (kerningSource !== "measure" || kernPairs.length === 0) return undefined;
    const root = rootRef.current;
    if (root === null || typeof document === "undefined") return undefined;
    let alive = true;
    const run = (): void => {
      if (!alive) return;
      const map = measureKerning(root, kernPairs);
      if (map === null) return;
      setKernState((previous) =>
        previous !== null && previous.key === contentKey && sameKern(previous.map, map)
          ? previous
          : { key: contentKey, map },
      );
    };
    run();
    const fonts = "fonts" in document ? document.fonts : undefined;
    if (fonts !== undefined) {
      fonts.ready.then(run, () => undefined);
      fonts.addEventListener("loadingdone", run);
    }
    return () => {
      alive = false;
      if (fonts !== undefined) fonts.removeEventListener("loadingdone", run);
    };
  }, [kerningSource, kernPairs, contentKey, className]);

  // 3. Line grouping (lines mode): measured now, on width change and on font load.
  useIsoLayoutEffect(() => {
    if (splitBy !== "lines") return undefined;
    const root = rootRef.current;
    if (root === null) return undefined;
    let alive = true;
    const measure = (): void => {
      if (!alive) return;
      const ghost = root.querySelector<HTMLElement>("[data-crt-ghost]");
      if (ghost === null) return;
      const ranges = measureLines(tokens, ghost);
      const signature = ranges.map((range) => `${range[0]}:${range[1]}`).join(",");
      setLineState((previous) =>
        previous !== null && previous.key === contentKey && previous.signature === signature
          ? previous
          : { key: contentKey, signature, ranges },
      );
    };
    measure();
    let lastWidth = root.clientWidth;
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        const width = root.clientWidth;
        if (Math.abs(width - lastWidth) < 0.5) return;
        lastWidth = width;
        measure();
      });
      observer.observe(root);
    }
    const fonts =
      typeof document !== "undefined" && "fonts" in document ? document.fonts : undefined;
    if (fonts !== undefined) {
      fonts.ready.then(measure, () => undefined);
      fonts.addEventListener("loadingdone", measure);
    }
    return () => {
      alive = false;
      if (observer !== null) observer.disconnect();
      if (fonts !== undefined) fonts.removeEventListener("loadingdone", measure);
    };
  }, [splitBy, tokens, contentKey, className, tracking, opticalKerning]);

  // 4. Bind the engine to the current units.
  useIsoLayoutEffect(() => {
    if (unitsKey === null) return;
    engine.init(contentKey);
  }, [engine, unitsKey, contentKey]);

  // 5. Rewrite resting styles when the hidden pose changes.
  useIsoLayoutEffect(() => {
    engine.refresh();
  }, [engine, direction, travel, tilt, safeBlur]);

  // 6. Live prefers-reduced-motion.
  useIsoLayoutEffect(() => {
    engine.setReduced(reduced);
  }, [engine, reduced]);

  // 7a. viewport trigger.
  useIsoLayoutEffect(() => {
    if (trigger !== "viewport") return undefined;
    const root = rootRef.current;
    if (root === null) return undefined;
    if (typeof IntersectionObserver === "undefined") {
      engine.setInView(true);
      engine.show();
      return undefined;
    }
    const level = clamp(threshold, 0, 1);
    // Elements taller than the viewport can never reach a high ratio, so also
    // fire when the visible part covers `level` of the viewport height.
    const box = root.getBoundingClientRect();
    const viewport = window.innerHeight || 1;
    const tallRatio = box.height > 0 ? clamp((viewport * level) / box.height, 0, 1) : level;
    const thresholds = Array.from(new Set([0, Math.min(level, tallRatio), level])).sort(
      (a, b) => a - b,
    );
    let observer: IntersectionObserver;
    try {
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const bounds = entry.rootBounds;
            const visible =
              entry.isIntersecting &&
              (entry.intersectionRatio >= level - 0.001 ||
                (bounds !== null && entry.intersectionRect.height >= bounds.height * level - 0.5));
            engine.setInView(visible);
            if (visible) {
              engine.show();
              if (once) observer.disconnect();
            } else if (!once) {
              engine.hide();
            }
          }
        },
        { threshold: thresholds, rootMargin },
      );
    } catch {
      engine.setInView(true);
      engine.show();
      return undefined;
    }
    observer.observe(root);
    return () => observer.disconnect();
  }, [engine, trigger, threshold, rootMargin, once]);

  // 7b. mount trigger.
  useIsoLayoutEffect(() => {
    if (trigger === "mount") engine.show();
  }, [engine, trigger]);

  // 7c. manual trigger.
  useIsoLayoutEffect(() => {
    if (trigger !== "manual") return;
    if (revealed) engine.show();
    else engine.hide();
  }, [engine, trigger, revealed]);

  // 7d. scroll trigger: listeners only mark dirty; the frame loop reads layout once per frame.
  useIsoLayoutEffect(() => {
    if (trigger !== "scroll" || typeof window === "undefined") return undefined;
    const root = rootRef.current;
    if (root === null) return undefined;
    let near = true;
    const onScroll = (): void => {
      if (near) engine.markScroll();
    };
    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) near = entry.isIntersecting;
          engine.markScroll();
        },
        { rootMargin: "35% 0px 35% 0px" },
      );
      observer.observe(root);
    }
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });
    window.addEventListener("resize", onScroll, { passive: true });
    engine.markScroll();
    return () => {
      window.removeEventListener("scroll", onScroll, { capture: true });
      window.removeEventListener("resize", onScroll);
      if (observer !== null) observer.disconnect();
    };
  }, [engine, trigger]);

  // 7e. New scrub window: recompute targets.
  useIsoLayoutEffect(() => {
    if (trigger === "scroll") engine.markScroll();
  }, [engine, trigger, scrollStart, scrollEnd]);

  // 8. replayKey.
  const replayRef = useRef(replayKey);
  useIsoLayoutEffect(() => {
    if (replayRef.current === replayKey) return;
    replayRef.current = replayKey;
    if (trigger === "scroll") return;
    const showAfter = trigger === "mount" || (trigger === "manual" ? revealed : engine.isInView());
    engine.replay(showAfter);
  }, [engine, replayKey, trigger, revealed]);

  // 9. Pause the sheen loop while off screen.
  useIsoLayoutEffect(() => {
    if (sheen !== "loop" || typeof IntersectionObserver === "undefined") return undefined;
    const root = rootRef.current;
    if (root === null) return undefined;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) engine.setSheenVisible(entry.isIntersecting);
    });
    observer.observe(root);
    return () => {
      observer.disconnect();
      engine.setSheenVisible(true);
    };
  }, [engine, sheen]);

  // 10. Unmount: cancel every frame and timer.
  useIsoLayoutEffect(() => () => engine.destroy(), [engine]);

  const handlePointerEnter = useCallback(() => {
    engine.hoverSheen();
  }, [engine]);

  /* ---- styles ---------------------------------------------------------- */

  const rootStyle = useMemo<CSSProperties>(() => {
    const base: CSSProperties = {
      position: "relative",
      color: resolvedInkColor,
      fontKerning: opticalKerning ? "normal" : "auto",
      textRendering: "optimizeLegibility",
      WebkitFontSmoothing: "antialiased",
      MozOsxFontSmoothing: "grayscale",
    };
    const letterSpacing = tracking ?? (opticalKerning ? "-0.035em" : undefined);
    if (letterSpacing !== undefined) base.letterSpacing = letterSpacing;
    return Object.assign(base, style);
  }, [resolvedInkColor, opticalKerning, tracking, style]);

  const innerInlineStyle = useMemo<CSSProperties>(
    () => ({
      display: "inline-block",
      position: "relative",
      whiteSpace: "pre",
      transformOrigin: direction === "down" ? "50% 0%" : "50% 100%",
    }),
    [direction],
  );

  const innerBlockStyle = useMemo<CSSProperties>(
    () => Object.assign({}, innerInlineStyle, { display: "block" }),
    [innerInlineStyle],
  );

  const sheenLayerStyle = useMemo<CSSProperties>(
    () => ({
      position: "absolute",
      left: 0,
      top: 0,
      right: 0,
      bottom: 0,
      color: "transparent",
      WebkitTextFillColor: "transparent",
      backgroundImage: buildSheenGradient(sheenAngle, sheenIntensity),
      backgroundRepeat: "no-repeat",
      WebkitBackgroundClip: "text",
      backgroundClip: "text",
      opacity: "var(--crt-sheen-o, 0)",
      textShadow: "none",
      pointerEvents: "none",
      userSelect: "none",
      WebkitUserSelect: "none",
      whiteSpace: "inherit",
    }),
    [sheenAngle, sheenIntensity],
  );

  const css = useMemo(() => {
    const scope = `[data-crt-root="${uid}"]`;
    const hiddenPose = `opacity:0;transform:${hiddenTransform(travel, tilt, direction)};filter:${
      safeBlur > 0 ? `blur(${safeBlur}px)` : "none"
    }`;
    const reducedPose =
      trigger === "manual"
        ? "transform:none!important;filter:none!important;text-shadow:none!important"
        : "opacity:1!important;transform:none!important;filter:none!important;text-shadow:none!important";
    return (
      `${scope} [data-crt-i]{${hiddenPose}}` +
      `${scope} [data-crt-v] ::selection{background:rgba(${PALETTE.ice}, 0.26);color:#ffffff}` +
      `@media (prefers-reduced-motion: reduce){${scope} [data-crt-i]{${reducedPose}}${scope} [data-crt-s]{display:none}}`
    );
  }, [uid, travel, tilt, direction, safeBlur, trigger]);

  /* ---- markup ---------------------------------------------------------- */

  const sheenOn = sheen !== "none";
  const renderSheen = (content: string, allowed: boolean) =>
    sheenOn && allowed ? (
      <span data-crt-s="" style={sheenLayerStyle}>
        {content}
      </span>
    ) : null;

  const kernFor = (a: string, b: string): number => {
    if (measuredKern !== null) return measuredKern[a + PAIR_JOIN + b] ?? 0;
    return tableKern(a, b);
  };

  const renderWordUnit = (token: WordToken, key: string) => (
    <span key={key} data-crt-m="" style={MASK_INLINE_STYLE}>
      <span data-crt-i="" style={innerInlineStyle}>
        {token.text}
        {renderSheen(token.text, true)}
      </span>
    </span>
  );

  const renderFlow = (mode: "chars" | "words") =>
    tokens.map((token, index) => {
      if (token.kind === "break") return <br key={`b${index}`} />;
      if (token.kind === "space") {
        return (
          <span key={`s${index}`} style={SPACE_STYLE}>
            {token.text}
          </span>
        );
      }
      if (mode === "words" || token.atomic) return renderWordUnit(token, `w${index}`);
      return (
        <span key={`w${index}`} style={WORD_STYLE}>
          {token.graphemes.map((grapheme, gi) => {
            const next = token.graphemes[gi + 1];
            const kern = opticalKerning && next !== undefined ? kernFor(grapheme, next) : 0;
            const maskStyle =
              kern !== 0
                ? Object.assign({}, MASK_INLINE_STYLE, { marginInlineEnd: `${kern}em` })
                : MASK_INLINE_STYLE;
            return (
              <span key={gi} data-crt-m="" style={maskStyle}>
                <span data-crt-i="" style={innerInlineStyle}>
                  {grapheme}
                  {renderSheen(grapheme, token.pictographic[gi] !== true)}
                </span>
              </span>
            );
          })}
        </span>
      );
    });

  const renderLines = (ranges: readonly LineRange[]) =>
    ranges.map((range, index) => {
      const content = lineText(tokens, range[0], range[1]);
      if (content.length === 0) {
        return (
          <span key={`l${index}`} style={MASK_BLOCK_STYLE}>
            {" "}
          </span>
        );
      }
      return (
        <span key={`l${index}`} data-crt-m="" style={MASK_BLOCK_STYLE}>
          <span data-crt-i="" style={innerBlockStyle}>
            {content}
            {renderSheen(content, true)}
          </span>
        </span>
      );
    });

  let visual: ReturnType<typeof renderFlow>;
  if (splitBy === "lines") {
    // Until lines are measured (server render, first client pass) words stand in,
    // so the server markup already wraps and sizes exactly like the final text.
    visual = linesReady && lineState !== null ? renderLines(lineState.ranges) : renderFlow("words");
  } else {
    visual = renderFlow(splitBy);
  }

  const ghost =
    splitBy === "lines" ? (
      <span data-crt-ghost="" aria-hidden="true" style={GHOST_STYLE}>
        {tokens.map((token, index) => {
          if (token.kind === "break") return <br key={`gb${index}`} />;
          if (token.kind === "space") {
            return (
              <span key={`gs${index}`} style={SPACE_STYLE}>
                {token.text}
              </span>
            );
          }
          return (
            <span key={`gw${index}`} data-crt-g={index} style={WORD_STYLE}>
              {token.text}
            </span>
          );
        })}
      </span>
    ) : null;

  const Tag = tag;
  return (
    <Tag
      ref={setRoot}
      id={id}
      className={className}
      style={rootStyle}
      data-crt-root={uid}
      onPointerEnter={sheen === "hover" ? handlePointerEnter : undefined}
    >
      <span style={SR_ONLY_STYLE}>{text}</span>
      <span aria-hidden="true" data-crt-v="">
        {visual}
      </span>
      {ghost}
      <style>{css}</style>
    </Tag>
  );
}

export default ChromaticRevealText;
