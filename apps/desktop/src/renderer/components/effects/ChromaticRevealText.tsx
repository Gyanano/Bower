// biome-ignore-all lint/suspicious/noArrayIndexKey: rendered text units are positional and keyed with content prefix
"use client";

import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  clampUnit,
  type EffectRenderMode,
  resolveEffectMode,
  useEffectMotionGate,
} from "@/components/effects/effect-mode";

/** Element rendered as the root. */
export type ChromaticRevealTag = "h1" | "h2" | "h3" | "h4" | "p" | "span" | "div";
/** Unit of the reveal. */
export type ChromaticRevealSplit = "chars" | "words" | "lines";
/** Compatibility trigger union (motion is driven by `mode` and viewport visibility). */
export type ChromaticRevealTrigger = "viewport" | "mount" | "scroll" | "manual";
/** When the studio sheen runs. */
export type ChromaticRevealSheen = "once" | "hover" | "loop" | "none";
/** Side the units travel from. */
export type ChromaticRevealDirection = "up" | "down" | "left" | "right";
/** Unit that starts the stagger wave. */
export type ChromaticRevealStaggerFrom = "start" | "center" | "end" | "edges" | "random";
/** Compatibility type retained for existing consumers. */
export type ChromaticRevealKerningSource = "measure" | "table";

export interface ChromaticRevealTextProps {
  /** Text to reveal. `\n` forces a line break. */
  text: string;
  as?: ChromaticRevealTag;
  id?: string;
  className?: string;
  style?: CSSProperties;
  splitBy?: ChromaticRevealSplit;
  locale?: string;
  opticalKerning?: boolean;
  tracking?: string;
  kerningSource?: ChromaticRevealKerningSource;
  trigger?: ChromaticRevealTrigger;
  threshold?: number;
  rootMargin?: string;
  once?: boolean;
  scrollStart?: number;
  scrollEnd?: number;
  delayMs?: number;
  revealed?: boolean;
  replayKey?: string | number;
  direction?: ChromaticRevealDirection;
  stiffness?: number;
  damping?: number;
  mass?: number;
  staggerMs?: number;
  staggerFrom?: ChromaticRevealStaggerFrom;
  travel?: number;
  tilt?: number;
  blur?: number;
  dispersion?: number;
  inkColor?: string;
  sheen?: ChromaticRevealSheen;
  sheenAngle?: number;
  sheenDurationMs?: number;
  sheenDelayMs?: number;
  sheenRepeatDelayMs?: number;
  sheenIntensity?: number;
  /** `gallery` loops the showcase cycle when visible; `interactive` supports pointer scrub + click replay. */
  mode?: EffectRenderMode;
  forceReducedMotion?: boolean;
  /** Optional Bower vault accent hex tinting the warm chromatic edge. */
  accentHex?: string | null;
  onRevealComplete?: () => void;
}

const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

function splitLine(line: string, mode: ChromaticRevealSplit): string[] {
  if (mode === "lines") return [line];
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter(undefined, {
      granularity: mode === "words" ? "word" : "grapheme",
    });
    return Array.from(segmenter.segment(line), (part) => part.segment);
  }
  return mode === "words" ? line.split(/(\s+)/) : Array.from(line);
}

function orderIndex(index: number, end: number, staggerFrom: ChromaticRevealStaggerFrom) {
  if (staggerFrom === "end") return end - index;
  if (staggerFrom === "center") return Math.abs(index - end / 2);
  if (staggerFrom === "edges") return Math.min(index, end - index);
  if (staggerFrom === "random") return (((index + 1) * 0.618034) % 1) * end;
  return index;
}

function smoothstep(value: number): number {
  const t = clampUnit(value);
  return t * t * (3 - 2 * t);
}

function easeOutCubic(value: number): number {
  const t = clampUnit(value);
  return 1 - (1 - t) ** 3;
}

interface UnitFrame {
  x: number;
  y: number;
  rotate: number;
  opacity: number;
  blur: number;
  lift?: boolean;
}

function applyUnitFrame(element: HTMLSpanElement, frame: UnitFrame) {
  const transformed =
    Math.abs(frame.x) > 0.0001 ||
    Math.abs(frame.y) > 0.0001 ||
    Math.abs(frame.rotate) > 0.0001 ||
    frame.lift;
  element.style.transform = transformed
    ? `translate(${frame.x}%, ${frame.y}%) rotate(${frame.rotate}deg)${frame.lift ? " translateY(-0.12em)" : ""}`
    : "none";
  element.style.opacity = String(Math.min(1, Math.max(0, frame.opacity)));
  element.style.filter = frame.blur > 0.05 ? `blur(${frame.blur}px)` : "none";
}

function applyUnitSheen(element: HTMLSpanElement, opacity: number, position: number) {
  const clamped = clampUnit(position);
  element.style.setProperty("--fx-sheen-opacity", String(Math.min(1, Math.max(0, opacity))));
  element.style.setProperty("--fx-sheen-x", `${100 * (1 - clamped)}%`);
  element.style.setProperty("--fx-sheen-y", `${100 * (1 - clamped)}%`);
}

function evaluateGlint(localMs: number, duration: number): { opacity: number; position: number } {
  if (localMs <= 0 || localMs >= duration) return { opacity: 0, position: 0 };
  const progress = localMs / duration;
  if (progress < 0.42) {
    const pos = progress / 0.42;
    if (progress < 0.18) {
      return { opacity: smoothstep(progress / 0.18), position: pos };
    }
    return {
      opacity: 1 - smoothstep((progress - 0.18) / 0.24),
      position: pos,
    };
  }
  return { opacity: 0, position: 1 };
}

export function ChromaticRevealText({
  text,
  as: Tag = "div",
  id,
  className,
  style: styleProp,
  splitBy = "chars",
  direction = "up",
  staggerFrom = "start",
  staggerMs = 36,
  dispersion = 0.75,
  blur = 10,
  tilt = 12,
  travel = 100,
  stiffness = 160,
  damping = 20,
  sheen = "once",
  sheenAngle = 110,
  sheenIntensity = 0.75,
  opticalKerning = true,
  mode: modeProp,
  forceReducedMotion = false,
  accentHex = null,
  replayKey,
}: ChromaticRevealTextProps) {
  const mode = resolveEffectMode(modeProp);
  const interactive = mode === "interactive";
  const rootRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  const unitRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const gate = useEffectMotionGate(rootRef, true, forceReducedMotion);
  const reduced = gate.reduced;

  const units = useMemo(() => {
    const rows = text.split(/\r?\n/);
    return rows.flatMap((row, index) =>
      index ? ["\n", ...splitLine(row, splitBy)] : splitLine(row, splitBy),
    );
  }, [splitBy, text]);

  const end = Math.max(0, units.length - 1);
  const dx = direction === "left" ? travel : direction === "right" ? -travel : 0;
  const dy = direction === "up" ? travel : direction === "down" ? -travel : 0;
  const frequency = Math.sqrt(Math.max(1, stiffness));
  const bounce = Math.exp((-damping / frequency) * 2) * 0.8;
  const duration = Math.max(180, Math.min(1800, 7000 / frequency + damping * 4));
  const interval = Math.min(staggerMs, 1800 / Math.max(end, 1));
  const cycleDuration = duration * 2 + 3400 + interval * end;

  // Fit the type line inside 88% width / 80% height, matching the WYSIWYG preview.
  useIsoLayoutEffect(() => {
    const target = lineRef.current;
    const area = target?.parentElement;
    if (!target || !area) return;
    const fit = () => {
      const ratio = Math.min(
        1,
        (0.88 * area.clientWidth) / (target.offsetWidth || 1),
        (0.8 * area.clientHeight) / (target.offsetHeight || 1),
      );
      target.style.transform = `scale(${ratio})`;
    };
    fit();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(fit);
    observer.observe(area);
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: live parameters and replayKey intentionally restart the animation loop
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const elements = unitRefs.current;
    const delays = units.map((_, index) => interval * orderIndex(index, end, staggerFrom));

    const setFinal = () => {
      for (let index = 0; index < units.length; index += 1) {
        const element = elements[index];
        if (!element) continue;
        applyUnitFrame(element, { x: 0, y: 0, rotate: 0, opacity: 1, blur: 0 });
        applyUnitSheen(element, 0, 1);
      }
    };
    const setInitial = () => {
      for (let index = 0; index < units.length; index += 1) {
        const element = elements[index];
        if (!element) continue;
        applyUnitFrame(element, {
          x: dx,
          y: dy,
          rotate: tilt,
          opacity: 0,
          blur,
        });
        applyUnitSheen(element, 0, 0);
      }
    };

    if (reduced || forceReducedMotion) {
      setFinal();
      return;
    }
    if (!gate.allowMotion) {
      setInitial();
      return;
    }

    let frame = 0;
    let start = performance.now();
    let state: "gallery" | "develop" | "scrub" | "hoverSheen" | "settled" = interactive
      ? "develop"
      : "gallery";
    let hoverStart: number | null = null;

    const sheenFor = (
      index: number,
      elapsedMs: number,
      currentMode: "develop" | "gallery" | "scrub",
    ): { opacity: number; position: number } => {
      const delay = delays[index] ?? 0;
      if (sheen === "none" || sheenIntensity <= 0) return { opacity: 0, position: 0 };
      if (sheen === "loop") {
        const local = (((elapsedMs - delay) % 3000) + 3000) % 3000;
        const glint = evaluateGlint(local, 3000);
        return { opacity: glint.opacity * sheenIntensity, position: glint.position };
      }
      if (sheen === "hover") {
        if (currentMode !== "gallery" && hoverStart === null) {
          return { opacity: 0, position: 0 };
        }
        const origin = currentMode === "gallery" ? elapsedMs : elapsedMs - (hoverStart ?? 0);
        if (currentMode === "gallery") {
          const local = (((origin - delay) % 3000) + 3000) % 3000;
          const glint = evaluateGlint(local, 3000);
          return { opacity: glint.opacity * sheenIntensity, position: glint.position };
        }
        const local = origin - delay;
        const glint = evaluateGlint(local, 2200);
        return { opacity: glint.opacity * sheenIntensity, position: glint.position };
      }
      // once: one 2.2s pass starting from each unit's stagger delay.
      const local = elapsedMs - delay;
      const glint = evaluateGlint(local, 2200);
      return { opacity: glint.opacity * sheenIntensity, position: glint.position };
    };

    const renderDevelop = (elapsedMs: number) => {
      const bounceX = -dx * bounce;
      const bounceY = -dy * bounce;
      for (let index = 0; index < units.length; index += 1) {
        const element = elements[index];
        if (!element) continue;
        const delay = delays[index] ?? 0;
        const local = elapsedMs - delay;
        if (local <= 0) {
          applyUnitFrame(element, { x: dx, y: dy, rotate: tilt, opacity: 0, blur });
        } else if (local < duration) {
          const progress = local / duration;
          if (progress < 0.75) {
            const eased = easeOutCubic(progress / 0.75);
            applyUnitFrame(element, {
              x: dx + (bounceX - dx) * eased,
              y: dy + (bounceY - dy) * eased,
              rotate: tilt * (1 - eased),
              opacity: eased,
              blur: blur * (1 - eased),
            });
          } else {
            const eased = easeOutCubic((progress - 0.75) / 0.25);
            applyUnitFrame(element, {
              x: bounceX * (1 - eased),
              y: bounceY * (1 - eased),
              rotate: 0,
              opacity: 1,
              blur: 0,
            });
          }
        } else {
          applyUnitFrame(element, { x: 0, y: 0, rotate: 0, opacity: 1, blur: 0 });
        }
        const glintFrame = sheenFor(index, elapsedMs, "develop");
        applyUnitSheen(element, glintFrame.opacity, glintFrame.position);
      }
    };

    const renderCycle = (elapsedMs: number) => {
      for (let index = 0; index < units.length; index += 1) {
        const element = elements[index];
        if (!element) continue;
        const delay = delays[index] ?? 0;
        const raw = ((elapsedMs - delay) / cycleDuration) % 1;
        const progress = raw < 0 ? raw + 1 : raw;
        if (progress < 0.14) {
          const eased = smoothstep(progress / 0.14);
          applyUnitFrame(element, {
            x: dx * (1 - eased),
            y: dy * (1 - eased),
            rotate: tilt * (1 - eased),
            opacity: eased,
            blur: blur * (1 - eased),
          });
        } else if (progress < 0.8) {
          applyUnitFrame(element, { x: 0, y: 0, rotate: 0, opacity: 1, blur: 0 });
        } else if (progress < 0.93) {
          const eased = smoothstep((progress - 0.8) / 0.13);
          applyUnitFrame(element, {
            x: 0,
            y: 0,
            rotate: 0,
            opacity: 1 - eased,
            blur: blur * eased,
            lift: true,
          });
        } else {
          applyUnitFrame(element, {
            x: 0,
            y: 0,
            rotate: 0,
            opacity: 0,
            blur,
            lift: true,
          });
        }
        const glintFrame = sheenFor(index, elapsedMs, "gallery");
        applyUnitSheen(element, glintFrame.opacity, glintFrame.position);
      }
    };

    const renderScrub = (progress: number) => {
      const scrubTime = clampUnit(progress) * cycleDuration;
      for (let index = 0; index < units.length; index += 1) {
        const element = elements[index];
        if (!element) continue;
        const delay = delays[index] ?? 0;
        const raw = ((scrubTime - delay) / cycleDuration) % 1;
        const localProgress = raw < 0 ? raw + 1 : raw;
        if (localProgress < 0.14) {
          const eased = smoothstep(localProgress / 0.14);
          applyUnitFrame(element, {
            x: dx * (1 - eased),
            y: dy * (1 - eased),
            rotate: tilt * (1 - eased),
            opacity: eased,
            blur: blur * (1 - eased),
          });
        } else if (localProgress < 0.8) {
          applyUnitFrame(element, { x: 0, y: 0, rotate: 0, opacity: 1, blur: 0 });
        } else if (localProgress < 0.93) {
          const eased = smoothstep((localProgress - 0.8) / 0.13);
          applyUnitFrame(element, {
            x: 0,
            y: 0,
            rotate: 0,
            opacity: 1 - eased,
            blur: blur * eased,
            lift: true,
          });
        } else {
          applyUnitFrame(element, {
            x: 0,
            y: 0,
            rotate: 0,
            opacity: 0,
            blur,
            lift: true,
          });
        }
        const glint = evaluateGlint(localProgress * 3000, 3000);
        applyUnitSheen(element, glint.opacity * sheenIntensity, glint.position);
      }
    };

    const renderHoverSheen = (now: number) => {
      setFinal();
      if (hoverStart === null) return;
      const elapsed = now - hoverStart;
      for (let index = 0; index < units.length; index += 1) {
        const element = elements[index];
        if (!element) continue;
        const local = elapsed - (delays[index] ?? 0);
        const glint = evaluateGlint(local, 2200);
        applyUnitSheen(element, glint.opacity * sheenIntensity, glint.position);
      }
    };

    const tick = (now: number) => {
      frame = 0;
      if (state === "gallery") {
        renderCycle(now - start);
        frame = requestAnimationFrame(tick);
        return;
      }
      if (state === "develop") {
        const elapsed = now - start;
        renderDevelop(elapsed);
        const developDone = elapsed >= duration + interval * end + 60;
        const onceSheenDone = elapsed >= 2200 + interval * end + 60;
        const keepGoing =
          !developDone ||
          (sheen === "once" && !onceSheenDone) ||
          (sheen === "loop" && gate.allowMotion);
        if (keepGoing && gate.allowMotion) {
          frame = requestAnimationFrame(tick);
        } else {
          state = "settled";
          setFinal();
        }
        return;
      }
      if (state === "hoverSheen") {
        renderHoverSheen(now);
        const done = hoverStart !== null && now - hoverStart >= 2200 + interval * end + 60;
        if (!done) frame = requestAnimationFrame(tick);
        else {
          state = "settled";
          setFinal();
        }
      }
    };
    const ensureTick = () => {
      if (!frame && state !== "scrub" && state !== "settled") {
        frame = requestAnimationFrame(tick);
      }
    };

    setInitial();
    frame = requestAnimationFrame(tick);

    const handlePointerMove = (event: PointerEvent) => {
      if (sheen === "hover" && hoverStart === null) hoverStart = performance.now();
      const rect = root.getBoundingClientRect();
      if (rect.width <= 0) return;
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      state = "scrub";
      renderScrub((event.clientX - rect.left) / rect.width);
    };
    const handlePointerDown = () => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      hoverStart = null;
      state = "develop";
      start = performance.now();
      setInitial();
      ensureTick();
    };
    const handlePointerEnter = () => {
      if (sheen !== "hover") return;
      hoverStart = performance.now();
      if (state === "settled") {
        state = "hoverSheen";
        renderHoverSheen(performance.now());
        ensureTick();
      }
    };
    const handlePointerLeave = () => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      hoverStart = null;
      state = "settled";
      setFinal();
    };

    if (interactive) {
      root.addEventListener("pointermove", handlePointerMove);
      root.addEventListener("pointerdown", handlePointerDown);
      root.addEventListener("pointerenter", handlePointerEnter);
      root.addEventListener("pointerleave", handlePointerLeave);
    }
    return () => {
      if (frame) cancelAnimationFrame(frame);
      if (interactive) {
        root.removeEventListener("pointermove", handlePointerMove);
        root.removeEventListener("pointerdown", handlePointerDown);
        root.removeEventListener("pointerenter", handlePointerEnter);
        root.removeEventListener("pointerleave", handlePointerLeave);
      }
    };
  }, [
    blur,
    bounce,
    damping,
    direction,
    dispersion,
    dx,
    dy,
    end,
    forceReducedMotion,
    gate.allowMotion,
    interactive,
    interval,
    reduced,
    replayKey,
    sheen,
    sheenIntensity,
    staggerFrom,
    stiffness,
    tilt,
    travel,
    units,
    cycleDuration,
    duration,
  ]);

  const lineStyle = {
    letterSpacing: opticalKerning ? "-.06em" : "normal",
    fontKerning: opticalKerning ? "normal" : "none",
    "--angle": `${sheenAngle}deg`,
    "--sheen": sheenIntensity,
    "--fringe": `${dispersion * 0.59}cqw`,
    "--dx": `${dx}%`,
    "--dy": `${dy}%`,
    "--soft": `${blur}px`,
    "--turn": `${tilt}deg`,
    "--bounce-x": `${-dx * bounce}%`,
    "--bounce-y": `${-dy * bounce}%`,
    "--duration": `${duration}ms`,
    "--cycle": `${cycleDuration}ms`,
  } as CSSProperties;

  const rootStyle = {
    "--fx-type-accent": accentHex ?? "#f07c5e",
    pointerEvents: mode === "gallery" ? "none" : undefined,
    ...styleProp,
  } as CSSProperties;

  return (
    <Tag
      ref={rootRef as React.Ref<HTMLDivElement>}
      id={id}
      className={className ? `fx-type-print ${className}` : "fx-type-print"}
      style={rootStyle}
      data-mode={mode}
      data-demo={mode === "gallery"}
      data-motion={!reduced}
      data-render-mode={mode}
      role="img"
      aria-label={text}
    >
      <div
        ref={lineRef}
        className="fx-type-line"
        data-sheen={sheen}
        style={lineStyle}
        aria-hidden="true"
      >
        <span key={JSON.stringify([text, splitBy])}>
          {units.map((unit, index) =>
            unit === "\n" ? (
              <br key={`break-${index}`} />
            ) : (
              <span
                className="fx-type-unit"
                key={`${index}-${unit}`}
                data-text={unit}
                ref={(element) => {
                  unitRefs.current[index] = element;
                }}
                style={
                  {
                    "--delay": `${interval * orderIndex(index, end, staggerFrom)}ms`,
                    opacity: reduced ? 1 : 0,
                    transform: reduced ? undefined : `translate(${dx}%, ${dy}%) rotate(${tilt}deg)`,
                    filter: reduced ? undefined : `blur(${blur}px)`,
                    "--fx-sheen-opacity": 0,
                  } as CSSProperties
                }
              >
                {unit}
              </span>
            ),
          )}
        </span>
      </div>
    </Tag>
  );
}

export default ChromaticRevealText;
