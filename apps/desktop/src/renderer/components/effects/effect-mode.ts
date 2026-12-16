import * as React from "react";

export type EffectRenderMode = "gallery" | "interactive";

export function resolveEffectMode(mode?: EffectRenderMode | null): EffectRenderMode {
  return mode === "gallery" ? "gallery" : "interactive";
}

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = React.useState(false);
  React.useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(Boolean(media.matches));
    update();
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", update);
      return () => media.removeEventListener("change", update);
    }
    media.addListener?.(update);
    return () => media.removeListener?.(update);
  }, []);
  return reduced;
}

export function useInViewport<T extends Element>(
  ref: React.RefObject<T | null>,
  enabled: boolean,
): boolean {
  const [inView, setInView] = React.useState(!enabled);
  React.useEffect(() => {
    if (!enabled) {
      setInView(true);
      return;
    }
    const node = ref.current;
    if (!node || typeof IntersectionObserver !== "function") {
      setInView(true);
      return;
    }
    setInView(false);
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        setInView(entry.isIntersecting && entry.intersectionRatio > 0);
      },
      { threshold: 0.01 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled, ref]);
  return inView;
}

export function usePageVisible(): boolean {
  const [visible, setVisible] = React.useState(true);
  React.useEffect(() => {
    if (typeof document === "undefined") return;
    const update = () => setVisible(!document.hidden);
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return visible;
}

export interface EffectMotionGate {
  allowMotion: boolean;
  reduced: boolean;
  inView: boolean;
}

export function useEffectMotionGate<T extends Element>(
  ref: React.RefObject<T | null>,
  enabled: boolean,
  forceReducedMotion = false,
): EffectMotionGate {
  const systemReduced = usePrefersReducedMotion();
  const reduced = forceReducedMotion || systemReduced;
  const inView = useInViewport(ref, enabled);
  const pageVisible = usePageVisible();
  const allowMotion = enabled && !reduced && inView && pageVisible;
  return { allowMotion, reduced, inView };
}

export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
