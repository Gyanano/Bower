"use client";

import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  type EffectRenderMode,
  resolveEffectMode,
  useEffectMotionGate,
} from "@/components/effects/effect-mode";

export type MagneticDockPillVariant = "obsidian" | "glass" | "pearl";
export type MagneticDockPillSize = "sm" | "md" | "lg";
export type MagneticDockPillFilamentMode = "always" | "hover" | "idle";
export type MagneticDockPillDataAttributes = {
  [key: `data-${string}`]: string | number | boolean | undefined;
};

export interface MagneticDockPillBaseProps {
  children?: ReactNode;
  /** Visible label. Defaults to the WYSIWYG `进入暗房` CTA. */
  label?: string;
  variant?: MagneticDockPillVariant;
  size?: MagneticDockPillSize;
  leadingIcon?: ReactNode;
  trailingIcon?: ReactNode;
  disabled?: boolean;
  loading?: boolean;
  loadingLabel?: string;
  fullWidth?: boolean;
  magnetPadding?: number;
  maxOffset?: number;
  stiffness?: number;
  damping?: number;
  parallaxRatio?: number;
  pressScale?: number;
  filamentMode?: MagneticDockPillFilamentMode;
  filamentSpeedSec?: number;
  filamentPhase?: number;
  ringGapColor?: string;
  accentHex?: string | null;
  /** `gallery` runs the showcase pull loop with zero pointer listeners; `interactive` adds magnetic pointer tracking. */
  mode?: EffectRenderMode;
  forceReducedMotion?: boolean;
  className?: string;
  style?: CSSProperties;
  pillClassName?: string;
  id?: string;
  title?: string;
  "aria-label"?: string;
  onClick?: () => void;
}

export type MagneticDockPillButtonNativeProps = MagneticDockPillDataAttributes & {
  type?: "button" | "submit" | "reset";
  id?: string;
  title?: string;
  "aria-label"?: string;
};

export type MagneticDockPillAnchorNativeProps = MagneticDockPillDataAttributes & {
  href?: string;
  target?: string;
  rel?: string;
  download?: boolean | string;
  id?: string;
  title?: string;
  "aria-label"?: string;
};

export interface MagneticDockPillProps extends MagneticDockPillBaseProps {
  href?: string;
  target?: string;
  rel?: string;
  download?: boolean | string;
}

export interface MagneticDockPillButtonProps
  extends MagneticDockPillBaseProps,
    MagneticDockPillButtonNativeProps {}

export interface MagneticDockPillLinkProps
  extends MagneticDockPillBaseProps,
    MagneticDockPillAnchorNativeProps {
  href: string;
}

export function MagneticDockPill({
  children,
  label,
  variant = "pearl",
  size = "md",
  filamentMode = "always",
  filamentSpeedSec = 4,
  magnetPadding = 48,
  maxOffset = 10,
  parallaxRatio = 0.4,
  stiffness = 180,
  damping = 20,
  pressScale = 0.96,
  loading = false,
  disabled = false,
  mode: modeProp,
  forceReducedMotion = false,
  accentHex = null,
  className,
  style: styleProp,
  pillClassName,
  id,
  title,
  "aria-label": ariaLabel,
  onClick,
}: MagneticDockPillProps) {
  const mode = resolveEffectMode(modeProp);
  const interactive = mode === "interactive";
  const surface = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLButtonElement>(null);
  const [pressed, setPressed] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const gate = useEffectMotionGate(surface, true, forceReducedMotion);
  const reduced = gate.reduced;
  const locked = loading || disabled;

  useEffect(
    () => () => {
      if (timer.current !== undefined) window.clearTimeout(timer.current);
    },
    [],
  );

  const press = useCallback(() => {
    if (!interactive || disabled || loading) return;
    setPressed(true);
    if (timer.current !== undefined) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setPressed(false), 720);
    onClick?.();
  }, [disabled, interactive, loading, onClick]);

  // Perimeter filament orbit: drive the conic gradient angle only while visible & motion is allowed.
  useEffect(() => {
    const root = surface.current;
    if (!root || !gate.allowMotion) return;
    const speed = Math.max(0.2, filamentSpeedSec) * 1000;
    const start = performance.now();
    let frame = 0;
    const paint = (now: number) => {
      const angle = (((now - start) / speed) * 360) % 360;
      root.style.setProperty("--fx-thread", `${angle}deg`);
      frame = requestAnimationFrame(paint);
    };
    frame = requestAnimationFrame(paint);
    return () => {
      cancelAnimationFrame(frame);
      root.style.setProperty("--fx-thread", "0deg");
    };
  }, [filamentSpeedSec, gate.allowMotion]);

  // Magnetic pointer tracking is attached only in interactive mode. Gallery mode adds zero listeners.
  useEffect(() => {
    if (!interactive || locked || reduced || forceReducedMotion) return;
    const area = surface.current;
    const button = pill.current;
    if (!area || !button) return;
    const content = button.querySelector("span");
    if (!content) return;
    const quiet = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let last = 0;
    let x = 0;
    let y = 0;
    let vx = 0;
    let vy = 0;
    let tx = 0;
    let ty = 0;

    const animate = (now: number) => {
      // Subdivide delayed frames to keep stiff springs stable.
      let remaining = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
      last = now;
      while (remaining > 0) {
        const dt = Math.min(1 / 240, remaining);
        vx += (Math.max(1, stiffness) * (tx - x) - Math.max(1, damping) * vx) * dt;
        vy += (Math.max(1, stiffness) * (ty - y) - Math.max(1, damping) * vy) * dt;
        x += vx * dt;
        y += vy * dt;
        remaining -= dt;
      }
      const resting = Math.hypot(tx - x, ty - y, vx, vy) < 0.03;
      if (resting) {
        x = tx;
        y = ty;
        vx = 0;
        vy = 0;
        last = 0;
      }
      button.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      (content as HTMLElement).style.transform =
        `translate3d(${x * parallaxRatio}px, ${y * parallaxRatio}px, 0)`;
      frame = resting ? 0 : requestAnimationFrame(animate);
    };

    const target = (dx: number, dy: number) => {
      if (dx === tx && dy === ty) return;
      tx = dx;
      ty = dy;
      if (!frame) frame = requestAnimationFrame(animate);
    };
    const leave = () => target(0, 0);
    const follow = (event: PointerEvent) => {
      if (quiet?.matches || event.pointerType === "touch") return;
      const rect = area.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dx = event.clientX - rect.left - rect.width / 2;
      const dy = event.clientY - rect.top - rect.height / 2;
      const rx = button.offsetWidth / 2 + magnetPadding;
      const ry = button.offsetHeight / 2 + magnetPadding;
      if (Math.abs(dx) > rx || Math.abs(dy) > ry) {
        leave();
        return;
      }
      target((maxOffset * dx) / rx, (maxOffset * dy) / ry);
    };
    const reset = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      last = 0;
      x = 0;
      y = 0;
      vx = 0;
      vy = 0;
      tx = 0;
      ty = 0;
      button.style.transform = "";
      (content as HTMLElement).style.transform = "";
    };

    area.addEventListener("pointermove", follow);
    area.addEventListener("pointerleave", leave);
    area.addEventListener("pointercancel", leave);
    window.addEventListener("blur", leave);
    quiet?.addEventListener("change", reset);
    return () => {
      reset();
      area.removeEventListener("pointermove", follow);
      area.removeEventListener("pointerleave", leave);
      area.removeEventListener("pointercancel", leave);
      window.removeEventListener("blur", leave);
      quiet?.removeEventListener("change", reset);
    };
  }, [
    damping,
    forceReducedMotion,
    interactive,
    locked,
    magnetPadding,
    maxOffset,
    parallaxRatio,
    reduced,
    stiffness,
  ]);

  const style = {
    "--size": size === "lg" ? 1.15 : size === "sm" ? 0.87 : 1,
    "--period": `${filamentSpeedSec}s`,
    "--press": pressScale,
    "--pull": `${maxOffset}px`,
    "--fx-thread": "0deg",
    "--fx-filament-accent": accentHex ?? "#d6ccff",
    pointerEvents: mode === "gallery" ? "none" : undefined,
    ...styleProp,
  } as CSSProperties;

  const labelContent = label ?? children ?? "进入暗房";

  return (
    <div
      ref={surface}
      className={className ? `fx-dock-print ${className}` : "fx-dock-print"}
      style={style}
      data-mode={mode}
      data-demo={mode === "gallery"}
      data-live={!reduced}
    >
      <button
        ref={pill}
        id={id}
        type="button"
        title={title}
        aria-label={ariaLabel}
        className={pillClassName ? `fx-pill ${pillClassName}` : "fx-pill"}
        disabled={locked}
        aria-busy={loading}
        data-material={variant}
        data-filament-mode={filamentMode}
        onClick={interactive ? press : undefined}
        tabIndex={interactive ? 0 : -1}
      >
        <span>
          {labelContent}
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            {loading ? (
              <path d="M12 3a9 9 0 1 1-9 9" />
            ) : pressed ? (
              <path d="m4 12 5 5 11-11" />
            ) : (
              <path d="M7 17 17 7M7 7h10v10" />
            )}
          </svg>
        </span>
      </button>
    </div>
  );
}

export default MagneticDockPill;
