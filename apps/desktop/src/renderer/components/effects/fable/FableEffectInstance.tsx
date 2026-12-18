import * as React from "react";
import { usePrefersReducedMotion } from "@/components/effects/effect-mode";
import { FABLE_EFFECT_COMPONENTS } from "@/components/effects/fable/fable-effect-components";
import { cx } from "@/components/fable/fable-color";
import {
  FABLE_EFFECT_DEMOS,
  type FableDemoDriver,
  type FableEffectParams,
  getFableEffect,
  mergeFableParams,
} from "@/components/fable/fable-effects";

function easeInOut(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2;
}

class DemoDriver implements FableDemoDriver {
  private readonly host: HTMLElement;
  private readonly ring: HTMLElement | null;
  private readonly box: HTMLElement;
  private at: [number, number] = [0.5, 0.5];
  private over: Element | null = null;
  private held = false;
  private dead = false;
  private raf = 0;
  private timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(host: HTMLElement, ring: HTMLElement | null, box: HTMLElement) {
    this.host = host;
    this.ring = ring;
    this.box = box;
  }

  private get root(): HTMLElement | null {
    return this.host.firstElementChild as HTMLElement | null;
  }

  async loop(script: (d: FableDemoDriver) => Promise<void>): Promise<void> {
    await this.wait(200 + Math.random() * 900);
    while (!this.dead && this.root) {
      const started = performance.now();
      await script(this);
      if (!this.dead && this.root && performance.now() - started < 40) await this.wait(120);
    }
  }

  stop(): void {
    this.leave();
    this.dead = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      if (this.dead) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        resolve();
      }, ms);
      this.timers.add(timer);
    });
  }

  private client(): [number, number] {
    const root = this.root;
    if (!root) return [0, 0];
    const box = root.getBoundingClientRect();
    return [box.left + this.at[0] * box.width, box.top + this.at[1] * box.height];
  }

  private hit([x, y]: [number, number], element: Element | null = this.root): Element | null {
    if (!element) return null;
    for (let i = element.children.length - 1; i >= 0; i -= 1) {
      const child = element.children[i];
      if (!child) continue;
      // Only descend into HTML elements; SVG leaves are visual content of their parent button.
      if (!child.namespaceURI?.endsWith("xhtml")) continue;
      const box = child.getBoundingClientRect();
      if (
        box.width > 0 &&
        box.height > 0 &&
        x >= box.left &&
        x <= box.right &&
        y >= box.top &&
        y <= box.bottom
      ) {
        return this.hit([x, y], child) ?? child;
      }
    }
    return element;
  }

  private send(type: string, target: Element | null = this.hit(this.client())): void {
    if (this.dead || !target) return;
    const [clientX, clientY] = this.client();
    const init: PointerEventInit = {
      bubbles: true,
      cancelable: true,
      clientX,
      clientY,
      pointerId: 1,
      isPrimary: true,
      pointerType: "mouse",
      buttons: this.held ? 1 : 0,
    };
    target.dispatchEvent(new PointerEvent(type, init));
  }

  private draw(): void {
    if (!this.ring) return;
    const [x, y] = this.client();
    const box = this.box.getBoundingClientRect();
    this.ring.style.transform = `translate(${x - box.left}px, ${y - box.top}px) scale(${this.held ? 0.7 : 1})`;
    this.ring.classList.add("is-on");
  }

  enter(): void {
    if (!this.over && this.root) {
      this.over = this.hit(this.client());
      this.send("pointerover", this.over);
    }
  }

  leave(): void {
    if (this.over && this.root) {
      this.send("pointerout", this.root);
      this.over = null;
    }
    this.ring?.classList.remove("is-on");
  }

  down(): void {
    this.held = true;
    this.draw();
    this.send("pointerdown");
  }

  up(): void {
    this.send("pointerup");
    this.held = false;
    this.draw();
  }

  click(selector?: string): void {
    const root = this.root;
    if (!root) return;
    let el: Element | null = selector ? root.querySelector(selector) : null;
    if (!el) {
      const hit = this.hit(this.client());
      el = hit?.closest("button,[role=button]") ?? root;
    }
    this.send("click", this.host.contains(el) ? el : root);
  }

  move(u: number, v: number, ms = 0, ease?: "linear"): Promise<void> {
    if (!ms) {
      this.at = [u, v];
      if (this.root) {
        this.enter();
        this.send("pointermove");
        this.draw();
      }
      return Promise.resolve();
    }
    const from = this.at;
    const curve = ease === "linear" ? (x: number) => Math.max(0, Math.min(1, x)) : easeInOut;
    return new Promise((resolve) => {
      const start = performance.now();
      const step = (now: number) => {
        if (this.dead || !this.root) {
          resolve();
          return;
        }
        const t = Math.min(1, (now - start) / ms);
        const k = curve(t);
        this.at = [from[0] + (u - from[0]) * k, from[1] + (v - from[1]) * k];
        this.enter();
        this.send("pointermove");
        this.draw();
        if (t >= 1) {
          resolve();
          return;
        }
        this.raf = requestAnimationFrame(step);
      };
      this.raf = requestAnimationFrame(step);
    });
  }
}

class FableEffectBoundary extends React.Component<
  { resetKey: string; children: React.ReactNode },
  { error: boolean }
> {
  constructor(props: { resetKey: string; children: React.ReactNode }) {
    super(props);
    this.state = { error: false };
  }

  static getDerivedStateFromError(): { error: boolean } {
    return { error: true };
  }

  override componentDidUpdate(prevProps: { resetKey: string }): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: false });
    }
  }

  override render(): React.ReactNode {
    return this.state.error ? null : this.props.children;
  }
}

function useNearViewport(ref: React.RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = React.useState(false);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => setNear(Boolean(entries[0]?.isIntersecting)),
      { threshold: 0.35 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return near;
}

export interface FableEffectInstanceProps {
  effectId: string;
  params?: FableEffectParams | null;
  width: number;
  height: number;
  scale?: number;
  mode?: "gallery" | "interactive";
  demo?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

export function FableEffectInstance({
  effectId,
  params,
  width,
  height,
  scale,
  mode = "gallery",
  demo = true,
  className,
  style,
}: FableEffectInstanceProps): React.ReactElement | null {
  const effect = getFableEffect(effectId);
  const Component = FABLE_EFFECT_COMPONENTS[effectId];
  const boxRef = React.useRef<HTMLDivElement>(null);
  const hostRef = React.useRef<HTMLSpanElement>(null);
  const ringRef = React.useRef<HTMLElement>(null);
  const reducedMotion = usePrefersReducedMotion();
  const near = useNearViewport(boxRef);
  const merged = React.useMemo(
    () => (effect ? mergeFableParams(effect, params) : {}),
    [effect, params],
  );
  const safeWidth = width > 0 ? width : 400;
  const safeHeight = height > 0 ? height : 270;
  const fit = scale ?? Math.min(safeWidth / 400, safeHeight / 270);
  const runningDemo = Boolean(
    demo && effect && mode === "gallery" && near && !reducedMotion && FABLE_EFFECT_DEMOS[effectId],
  );

  React.useEffect(() => {
    if (!runningDemo) return;
    const host = hostRef.current;
    const box = boxRef.current;
    const script = FABLE_EFFECT_DEMOS[effectId];
    if (!host || !box || !script) return;
    const driver = new DemoDriver(host, ringRef.current, box);
    void driver.loop(script);
    return () => driver.stop();
  }, [effectId, runningDemo]);

  if (!effect || !Component) return null;

  return (
    <div
      ref={boxRef}
      className={cx("fxbox", mode === "gallery" && "is-demo", className)}
      style={{ width: safeWidth, height: safeHeight, ...style }}
      data-fable-effect-stage={effectId}
      data-fable-effect-mode={mode}
      aria-hidden={mode === "gallery" ? true : undefined}
    >
      <span className="fxbox__scale" style={{ transform: `scale(${fit})` }}>
        <span
          ref={hostRef}
          className="fx"
          data-fable-effect={effectId}
          data-mode={mode}
          inert={mode === "gallery" ? true : undefined}
        >
          <FableEffectBoundary resetKey={`${effectId}:${JSON.stringify(merged)}`}>
            <Component key={effectId} {...merged} />
          </FableEffectBoundary>
        </span>
      </span>
      {mode === "gallery" && <i className="fxbox__ring" ref={ringRef} />}
    </div>
  );
}
