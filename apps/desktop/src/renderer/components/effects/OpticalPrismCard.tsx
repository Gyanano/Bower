"use client";

import { type CSSProperties, type ReactNode, useEffect, useRef } from "react";
import {
  type EffectRenderMode,
  resolveEffectMode,
  useEffectMotionGate,
} from "@/components/effects/effect-mode";

export interface OpticalPrismCardProps {
  /** Whether the prism aura, border conic gradient and orbit animation are active. */
  aiActive?: boolean;
  prismSpeedSec?: number;
  prismIntensity?: number;
  prismArcDeg?: number;
  borderGlowEnabled?: boolean;
  borderIntensity?: number;
  spotlightEnabled?: boolean;
  spotlightOpacity?: number;
  tiltEnabled?: boolean;
  maxTiltDeg?: number;
  hoverScale?: number;
  surfaceGlareEnabled?: boolean;
  glareOpacity?: number;
  grainOpacity?: number;
  radius?: number;
  /** `gallery` auto-tilts when visible; `interactive` tracks pointer tilt/glare. */
  mode?: EffectRenderMode;
  forceReducedMotion?: boolean;
  /** Optional Bower vault accent hex tinting the rim. */
  accentHex?: string | null;
  /** Face content; defaults to the WYSIWYG "Bower" wordmark. */
  children?: ReactNode;
  className?: string;
  /** Legacy desktop props kept optional for backwards compatibility. */
  borderCoreRadius?: number;
  borderSoftRadius?: number;
  spotlightRadius?: number;
  perspective?: number;
  stiffness?: number;
  damping?: number;
  bevelEnabled?: boolean;
  focusRingEnabled?: boolean;
  surfaceBackground?: string;
  contentClassName?: string;
  contentStyle?: CSSProperties;
}

const TILT_PERIOD_MS = 6500;
const TILT_KEYS: readonly [number, number, number][] = [
  [0, 0, 0],
  [0.25, 0.8, -0.45],
  [0.65, -0.65, 0.55],
  [1, 0, 0],
];

function smoothstep(value: number): number {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
}

function sampleTilt(progress: number): { x: number; y: number } {
  const t = ((progress % 1) + 1) % 1;
  for (let index = 0; index < TILT_KEYS.length - 1; index += 1) {
    const from = TILT_KEYS[index];
    const to = TILT_KEYS[index + 1];
    if (!from || !to) continue;
    if (t >= from[0] && t <= to[0]) {
      const span = to[0] - from[0] || 1;
      const eased = smoothstep((t - from[0]) / span);
      return {
        x: from[1] + (to[1] - from[1]) * eased,
        y: from[2] + (to[2] - from[2]) * eased,
      };
    }
  }
  return { x: 0, y: 0 };
}

export function OpticalPrismCard({
  aiActive = true,
  prismSpeedSec = 6.5,
  prismIntensity = 1,
  prismArcDeg = 108,
  borderGlowEnabled = true,
  borderIntensity = 1,
  spotlightEnabled = true,
  spotlightOpacity = 0.08,
  tiltEnabled = true,
  maxTiltDeg = 7,
  hoverScale = 1.025,
  surfaceGlareEnabled = true,
  glareOpacity = 0.12,
  grainOpacity = 0.035,
  radius = 15,
  mode: modeProp,
  forceReducedMotion = false,
  accentHex = null,
  children,
  className,
}: OpticalPrismCardProps) {
  const mode = resolveEffectMode(modeProp);
  const interactive = mode === "interactive";
  const rootRef = useRef<HTMLDivElement>(null);
  const gate = useEffectMotionGate(rootRef, mode === "gallery", forceReducedMotion);
  const reduced = gate.reduced;

  useEffect(() => {
    if (mode !== "gallery") return;
    const root = rootRef.current;
    if (!root) return;
    if (!gate.allowMotion) {
      root.style.setProperty("--fx-prism-x", "0");
      root.style.setProperty("--fx-prism-y", "0");
      root.style.setProperty("--lit", "0");
      return;
    }
    root.style.setProperty("--lit", "1");
    const start = performance.now();
    const paint = (now: number) => {
      const sample = sampleTilt((now - start) / TILT_PERIOD_MS);
      root.style.setProperty("--fx-prism-x", String(sample.x));
      root.style.setProperty("--fx-prism-y", String(sample.y));
    };
    paint(start);
    let frame = requestAnimationFrame(function tick(now: number) {
      paint(now);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [gate.allowMotion, mode]);

  function resetTilt(element: HTMLDivElement) {
    element.style.removeProperty("--fx-prism-x");
    element.style.removeProperty("--fx-prism-y");
    element.style.removeProperty("--lit");
  }

  const style = {
    "--scale": hoverScale,
    "--radius": `${radius}px`,
    "--period": `${prismSpeedSec}s`,
    "--strength": aiActive ? prismIntensity : 0,
    "--arc": `${prismArcDeg}deg`,
    "--arc-half": `${prismArcDeg / 2}deg`,
    "--glow": borderGlowEnabled ? borderIntensity : 0,
    "--tilt": `${tiltEnabled ? maxTiltDeg : 0}deg`,
    "--spot": spotlightEnabled ? spotlightOpacity : 0,
    "--glare": surfaceGlareEnabled ? glareOpacity : 0,
    "--grain": grainOpacity,
    "--fx-accent": accentHex ?? "transparent",
    pointerEvents: mode === "gallery" ? "none" : undefined,
  } as CSSProperties;

  return (
    <div
      ref={rootRef}
      className={className ? `fx-prism-print ${className}` : "fx-prism-print"}
      style={style}
      data-mode={mode}
      data-demo={mode === "gallery"}
      data-motion={!reduced}
      data-active={aiActive}
      onPointerMove={
        interactive
          ? (event) => {
              if (reduced) return;
              const element = event.currentTarget;
              const rect = element.getBoundingClientRect();
              if (rect.width <= 0 || rect.height <= 0) return;
              element.style.setProperty(
                "--fx-prism-x",
                String((2 * (event.clientX - rect.left)) / rect.width - 1),
              );
              element.style.setProperty(
                "--fx-prism-y",
                String((2 * (event.clientY - rect.top)) / rect.height - 1),
              );
              element.style.setProperty("--lit", "1");
            }
          : undefined
      }
      onPointerLeave={interactive ? (event) => resetTilt(event.currentTarget) : undefined}
      onPointerCancel={interactive ? (event) => resetTilt(event.currentTarget) : undefined}
    >
      <div className="fx-prism-object">
        <span className="fx-prism-rim" aria-hidden="true" />
        <div className="fx-prism-face">{children ?? "Bower"}</div>
      </div>
    </div>
  );
}

export default OpticalPrismCard;
