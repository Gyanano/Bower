// biome-ignore-all lint/suspicious/noArrayIndexKey: static SVG contour studies are positional decorative loops
"use client";

import {
  type CSSProperties,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  clampUnit,
  type EffectRenderMode,
  resolveEffectMode,
  useEffectMotionGate,
} from "@/components/effects/effect-mode";

export type DarkroomCurtainHandleStyle = "minimal" | "lens";
export type DarkroomCurtainSubject = "Landscape" | "Sculpture" | "Architecture";

export interface DarkroomCompareCurtainProps {
  scrollProgress?: number;
  /** Handle treatment: restrained hairline + glow node (`minimal`, default) or rotary lens dial (`lens`). */
  handleStyle?: DarkroomCurtainHandleStyle;
  magneticCenter?: boolean;
  forceReducedMotion?: boolean;
  /** Optional Bower vault accent hex tinting the outer stage ring. */
  accentHex?: string | null;
  /** Subject key or custom React node for the darkroom side. */
  darkContent?: ReactNode;
  /** Subject key or custom React node for the daylight paper side. */
  lightContent?: ReactNode;
  /** `gallery` auto-loops the sweep when in view; `interactive` exposes drag/keyboard scrubbing. */
  mode?: EffectRenderMode;
  onProgress?: (value: number) => void;
  className?: string;
  label?: string;
  "aria-label"?: string;
}

function isCurtainSubject(value: string): value is DarkroomCurtainSubject {
  return value === "Landscape" || value === "Sculpture" || value === "Architecture";
}

function Landscape({
  subject = "Landscape",
  light = false,
}: {
  subject?: DarkroomCurtainSubject;
  light?: boolean;
}) {
  return (
    <svg
      aria-hidden="true"
      data-light={light || undefined}
      viewBox="0 0 400 210"
      preserveAspectRatio="xMidYMid slice"
      fill="none"
      stroke="currentColor"
      strokeWidth=".8"
    >
      {subject === "Architecture" ? (
        <path
          d="M212 109V66a32 32 0 0 1 64 0v19l-13 7V66a19 19 0 0 0-38 0v39Z"
          fill="currentColor"
        />
      ) : subject === "Sculpture" ? (
        <g transform="translate(253 58) rotate(32)">
          {Array.from({ length: 13 }, (_, i) => (
            <ellipse key={i} rx={9 + i} ry="34" cx={i * 1.3 - 8} />
          ))}
        </g>
      ) : (
        <circle cx="261" cy="62" r="25" fill="currentColor" stroke="none" />
      )}
      {Array.from({ length: 57 }, (_, i) => (
        <path
          key={i}
          d={`M-10 ${78 + i * 3} C95 ${-16 + i * 5} 119 ${164 + i} 218 ${114 + 1.7 * i} S350 ${60 + i * 4} 410 ${104 + i * 2.6}`}
        />
      ))}
    </svg>
  );
}

function renderLayer(content: ReactNode, light: boolean) {
  if (typeof content === "string") {
    return <Landscape subject={isCurtainSubject(content) ? content : "Landscape"} light={light} />;
  }
  if (content !== null && content !== undefined && content !== false) {
    return <>{content}</>;
  }
  return <Landscape light={light} />;
}

export function DarkroomCompareCurtain({
  scrollProgress = 0.5,
  handleStyle = "minimal",
  magneticCenter = true,
  forceReducedMotion = false,
  accentHex = null,
  darkContent = "Landscape",
  lightContent = "Landscape",
  mode: modeProp,
  onProgress,
  className,
  label,
  "aria-label": ariaLabel,
}: DarkroomCompareCurtainProps) {
  const mode = resolveEffectMode(modeProp);
  const interactive = mode === "interactive";
  const rootRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [local, setLocal] = useState(() => clampUnit(scrollProgress));
  const gate = useEffectMotionGate(rootRef, mode === "gallery", forceReducedMotion);
  const reduced = gate.reduced;

  useEffect(() => {
    if (!onProgress) setLocal(clampUnit(scrollProgress));
  }, [onProgress, scrollProgress]);

  const position = onProgress ? clampUnit(scrollProgress) : local;
  const currentLabel = ariaLabel ?? label ?? "Darkroom coverage";

  function move(nextValue: number) {
    const next = clampUnit(nextValue);
    if (onProgress) onProgress(next);
    else setLocal(next);
  }

  function dragFromPointer(event: ReactPointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0) return;
    const raw = (event.clientX - bounds.left) / bounds.width;
    move(magneticCenter && Math.abs(raw - 0.5) < 0.025 ? 0.5 : raw);
  }

  // Gallery mode: looping showcase sweep gated by IntersectionObserver, visibility and reduced-motion.
  useEffect(() => {
    if (mode !== "gallery") return;
    const root = rootRef.current;
    if (!root) return;
    const origin = clampUnit(scrollProgress);
    root.style.setProperty("--fx-origin", `${origin * 100}%`);
    if (!gate.allowMotion) {
      root.style.setProperty("--fx-split", `${origin * 100}%`);
      return;
    }
    const start = performance.now();
    let frame = 0;
    const paint = (now: number) => {
      const seconds = ((now - start) / 1000) % 7;
      const wave = Math.sin((seconds / 7) * Math.PI * 2);
      const next = Math.min(0.91, Math.max(0.09, origin + 0.21 * wave));
      root.style.setProperty("--fx-split", `${next * 100}%`);
      frame = requestAnimationFrame(paint);
    };
    root.style.setProperty("--fx-split", `${origin * 100}%`);
    frame = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(frame);
  }, [gate.allowMotion, mode, scrollProgress]);

  const rootStyle = {
    "--fx-origin": `${position * 100}%`,
    "--fx-split": `${position * 100}%`,
    "--fx-curtain-shadow": accentHex
      ? `0 0 0 1px ${accentHex}55, 0 8px 32px #0004, 0 0 24px ${accentHex}22`
      : undefined,
    pointerEvents: mode === "gallery" ? "none" : undefined,
  } as CSSProperties;

  return (
    <div className={className ? `fx-curtain-mat ${className}` : "fx-curtain-mat"}>
      <div
        ref={rootRef}
        className="fx-curtain-print"
        style={rootStyle}
        data-mode={mode}
        data-demo={mode === "gallery"}
        data-ease={interactive && !dragging && !reduced}
        data-handle={handleStyle}
        data-handle-style={handleStyle}
        data-reduced-motion={reduced}
        data-curtain-position={position.toFixed(5)}
        role="slider"
        tabIndex={interactive ? 0 : -1}
        aria-label={currentLabel}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(position * 100)}
        onPointerDown={
          interactive
            ? (event) => {
                if (!event.isPrimary || event.button !== 0) return;
                event.currentTarget.setPointerCapture?.(event.pointerId);
                draggingRef.current = true;
                setDragging(true);
                dragFromPointer(event);
              }
            : undefined
        }
        onPointerMove={
          interactive
            ? (event) => {
                if (!draggingRef.current) return;
                if (event.currentTarget.hasPointerCapture?.(event.pointerId))
                  dragFromPointer(event);
              }
            : undefined
        }
        onLostPointerCapture={
          interactive
            ? () => {
                draggingRef.current = false;
                setDragging(false);
              }
            : undefined
        }
        onPointerUp={
          interactive
            ? () => {
                draggingRef.current = false;
                setDragging(false);
              }
            : undefined
        }
        onKeyDown={
          interactive
            ? (event) => {
                const step = event.shiftKey ? 0.1 : 0.01;
                let next: number | null = null;
                switch (event.key) {
                  case "ArrowLeft":
                  case "ArrowDown":
                    next = position - step;
                    break;
                  case "ArrowRight":
                  case "ArrowUp":
                    next = position + step;
                    break;
                  case "Home":
                    next = 0;
                    break;
                  case "End":
                    next = 1;
                    break;
                  default:
                    return;
                }
                event.preventDefault();
                move(next);
              }
            : undefined
        }
      >
        {renderLayer(darkContent, false)}
        {renderLayer(lightContent, true)}
        <span aria-hidden="true" />
      </div>
    </div>
  );
}

export default DarkroomCompareCurtain;
