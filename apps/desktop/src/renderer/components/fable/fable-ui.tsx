import * as React from "react";
import { createPortal } from "react-dom";
import { useOverlayLayer } from "@/lib/overlay-stack";
import { clamp, cx, oklchToHex } from "./fable-color";

/* ---------- 16-grid folded-line icon set (ported from the Fable 5.2 prototype) ---------- */
const GLYPHS: Record<string, string> = {
  all: "M2.7 2.7h4v4h-4zM9.3 2.7h4v4h-4zM2.7 9.3h4v4h-4zM9.3 9.3h4v4h-4z",
  recent: "M8 2.2a5.8 5.8 0 1 0 0 11.6A5.8 5.8 0 0 0 8 2.2zM8 4.8V8l2.4 1.7",
  motion: "M1.6 8c1.1-4.6 2.2-4.6 3.3 0s2.1 4.6 3.1 0 2.1-4.6 3.1 0 2.2 4.6 3.3 0",
  tray: "M2.5 9.2v4.1h11V9.2M2.5 9.2h3.2l.9 1.7h2.8l.9-1.7h3.2M8 2.2v5M5.9 5.3 8 7.4l2.1-2.1",
  untagged: "M2.6 2.6h5l5.8 5.8-5 5-5.8-5.8zM5.2 5.1v.3M3.2 13.6 13.4 3.4",
  trash: "M2.8 4.4h10.4M6 4.2V2.5h4v1.7M4.1 4.6l.6 8.9h6.6l.6-8.9",
  plus: "M8 3v10M3 8h10",
  minus: "M3 8h10",
  close: "M3.8 3.8l8.4 8.4M12.2 3.8l-8.4 8.4",
  check: "M3 8.4l3.3 3.3L13 4.6",
  right: "M6 3.6 10.4 8 6 12.4",
  down: "M3.6 6 8 10.4 12.4 6",
  left: "M10 3.6 5.6 8l4.4 4.4",
  search: "M7 2.6a4.4 4.4 0 1 0 0 8.8 4.4 4.4 0 0 0 0-8.8zM10.2 10.2l3.4 3.4",
  sun: "M8 5.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6zM8 1.4v1.9M8 12.7v1.9M1.4 8h1.9M12.7 8h1.9M3.3 3.3l1.4 1.4M11.3 11.3l1.4 1.4M12.7 3.3l-1.4 1.4M4.7 11.3l-1.4 1.4",
  moon: "M13 9.6A5.6 5.6 0 0 1 6.4 3 5.6 5.6 0 1 0 13 9.6z",
  paneLeft: "M2.4 3h11.2v10H2.4zM6.2 3v10",
  paneRight: "M2.4 3h11.2v10H2.4zM9.8 3v10",
  rows: "M2.4 3h6.4v4.2H2.4zM10.4 3h3.2v4.2h-3.2zM2.4 8.8h3.4V13H2.4zM7.4 8.8h6.2V13H7.4z",
  columns: "M2.4 3h4.8v6.4H2.4zM8.8 3h4.8v3.6H8.8zM2.4 11h4.8v2H2.4zM8.8 8.2h4.8V13H8.8z",
  play: "M4.6 2.8v10.4L13 8z",
  pause: "M5.2 3v10M10.8 3v10",
  stepBack: "M11.6 3.4v9.2L5.4 8zM4 3.4v9.2",
  stepFwd: "M4.4 3.4v9.2L10.6 8zM12 3.4v9.2",
  compare: "M2.4 3.4h4.8v9.2H2.4zM8.8 3.4h4.8v9.2H8.8z",
  overlay: "M2.4 2.6h7.6v7.6H2.4zM6 5.8h7.6v7.6H6z",
  expand: "M9.4 2.8h3.8v3.8M6.6 13.2H2.8V9.4M13 3 9.2 6.8M3 13l3.8-3.8",
  copy: "M5.4 5.4h7.8v7.8H5.4zM10.4 5.2V2.8H2.8v7.6h2.4",
  bench: "M2.4 3h4.9v10H2.4zM9.6 5.4 12.4 8l-2.8 2.6",
  dna: "M4.4 2c0 5 7.2 7 7.2 12M11.6 2c0 5-7.2 7-7.2 12M5.4 4.4h5.2M5.4 11.6h5.2",
  user: "M8 2.6a2.7 2.7 0 1 0 0 5.4 2.7 2.7 0 0 0 0-5.4zM2.8 13.6c.6-2.7 2.5-4 5.2-4s4.6 1.3 5.2 4",
  color: "M8 2.2a5.8 5.8 0 1 0 0 11.6A5.8 5.8 0 0 0 8 2.2zM8 2.2v11.6M2.2 8H8",
  shape: "M2.4 4.4h8v5.4h-8zM12.2 4.4h1.4v7.4H5.6v-1",
  kind: "M2.4 3h11.2v10H2.4zM2.6 10.6 6 7.4l2.6 2.4 1.8-1.6 3 2.6",
  calendar: "M2.6 3.8h10.8v9.4H2.6zM2.6 6.8h10.8M5.4 2.4v2.4M10.6 2.4v2.4",
  upload: "M8 10.4V2.8M5 5.8l3-3 3 3M2.8 10.4v2.8h10.4v-2.8",
  reset: "M3.2 6.4h6.2a3.4 3.4 0 1 1 0 6.8H5.6M5.8 3.8 3.2 6.4 5.8 9",
  offline:
    "M2 5.8C5.4 2.8 10.6 2.8 14 5.8M4.4 8.4c2-1.7 5.2-1.7 7.2 0M6.6 10.9c.8-.7 2-.7 2.8 0M2.8 13.4 13.2 2.6",
  code: "M5.6 4.4 2 8l3.6 3.6M10.4 4.4 14 8l-3.6 3.6",
  sort: "M4.6 3v10M2.4 10.8 4.6 13l2.2-2.2M11.4 13V3M9.2 5.2 11.4 3l2.2 2.2",
  eye: "M1.6 8c1.7-2.8 3.8-4.2 6.4-4.2S12.7 5.2 14.4 8c-1.7 2.8-3.8 4.2-6.4 4.2S3.3 10.8 1.6 8zM8 6.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6z",
  folder: "M2.4 3.4h4l1.4 1.8h5.8v7.8H2.4z",
  restore: "M8 13.4V5.8M5 8.8l3-3 3 3M2.8 3h10.4",
};

export interface IconProps {
  name: string;
  size?: number;
}

export function Icon({ name, size = 16 }: IconProps): React.ReactElement {
  const filled = ["play", "stepBack", "stepFwd", "pause"].includes(name);
  return (
    <svg
      className="icon"
      viewBox="0 0 16 16"
      width={size}
      height={size}
      aria-hidden="true"
      style={
        filled
          ? {
              fill: name === "pause" ? "none" : "currentColor",
              strokeWidth: name === "pause" ? 2.6 : 1.2,
            }
          : undefined
      }
    >
      <path d={GLYPHS[name] ?? GLYPHS.all} />
    </svg>
  );
}

/** Official P2 folded-paper B — same path data as BowerMark. */
export function Mark({ size = 18 }: { size?: number }): React.ReactElement {
  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      fill="currentColor"
      role="img"
      aria-label="Bower"
    >
      <path d="M32.5 17.5 L43.5 5.5 L54.5 9.8 L60.0 17.2 L46.8 23.2 Z" />
      <path d="M31.8 21.0 L35.6 22.3 L35.6 50.8 L4.0 60.5 Z" />
      <path d="M39.0 23.5 L50.6 27.4 L54.0 39.0 L39.0 60.0 Z" />
    </svg>
  );
}

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  kind?: "plain" | "primary" | "danger";
  size?: "s" | "l";
  icon?: string;
}

export function Button({
  kind = "plain",
  size,
  icon,
  children,
  className,
  ...rest
}: ButtonProps): React.ReactElement {
  return (
    <button
      type="button"
      className={cx("btn", `btn--${kind}`, size && `btn--${size}`, className)}
      {...rest}
    >
      {icon && <Icon name={icon} />}
      {children}
    </button>
  );
}

export interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  icon: string;
  label: string;
  hint?: string;
  active?: boolean;
}

export function IconButton({
  icon,
  label,
  hint,
  active,
  className,
  ...rest
}: IconButtonProps): React.ReactElement {
  return (
    <button
      type="button"
      className={cx("iconbtn", active && "is-on", className)}
      aria-label={label}
      aria-pressed={active}
      data-tip={hint ? `${label}  ${hint}` : label}
      {...rest}
    >
      <Icon name={icon} />
    </button>
  );
}

export interface SegmentedProps<T extends string | number> {
  value: T;
  options: ReadonlyArray<readonly [T, string, string?]>;
  onChange: (value: T) => void;
  label: string;
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label,
}: SegmentedProps<T>): React.ReactElement {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map(([id, text, icon]) => (
        // biome-ignore lint/a11y/useSemanticElements: segmented control uses radio role with roving button styling
        <button
          key={String(id)}
          type="button"
          role="radio"
          aria-checked={value === id}
          className="seg__item"
          onClick={() => onChange(id)}
          {...(icon ? { "aria-label": text, "data-tip": text } : {})}
        >
          {icon ? <Icon name={icon} /> : text}
        </button>
      ))}
    </div>
  );
}

export interface ScaleProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  origin?: number;
  onChange: (value: number) => void;
  onHover?: (hovering: boolean) => void;
}

/** The single tick-ruler control for continuous values. */
export function Scale({
  label,
  value,
  min,
  max,
  step = 1,
  origin,
  onChange,
  onHover,
}: ScaleProps): React.ReactElement {
  const at = (v: number) => clamp((v - min) / (max - min));
  return (
    <span
      className="scale"
      style={{ "--p": at(value) } as React.CSSProperties}
      onPointerEnter={() => onHover?.(true)}
      onPointerLeave={() => onHover?.(false)}
    >
      <i className="scale__origin" aria-hidden="true" />
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        onDoubleClick={() => origin != null && onChange(origin)}
      />
      <i className="scale__needle" />
    </span>
  );
}

export interface ParamRowProps extends Omit<ScaleProps, "value" | "onChange"> {
  unit?: string;
  value: number;
  format?: (value: number) => string;
  onChange: (value: number) => void;
}

export function ParamRow({
  label,
  unit = "",
  value,
  format,
  ...scale
}: ParamRowProps): React.ReactElement {
  return (
    <div className="param">
      <span className="param__label">{label}</span>
      <output className="param__value">
        {format ? format(value) : value}
        {unit && <small>{unit}</small>}
      </output>
      <Scale label={label} value={value} {...scale} />
    </div>
  );
}

/* ---------- Popover / Menu ---------- */
export interface PopoverAnchor {
  getBoundingClientRect: () => {
    left: number;
    right: number;
    top: number;
    bottom: number;
    width: number;
    height: number;
  };
  contains?: (node: Node | null) => boolean;
  focus?: () => void;
}

export interface PopoverProps {
  anchor: PopoverAnchor;
  onClose: () => void;
  align?: "start" | "end" | "center";
  label: string;
  className?: string;
  children: React.ReactNode;
}

export function Popover({
  anchor,
  onClose,
  align = "start",
  label,
  className,
  children,
}: PopoverProps): React.ReactElement | null {
  const ref = React.useRef<HTMLDivElement>(null);
  const overlayId = React.useId();
  useOverlayLayer(true, `fable-popover-${overlayId}`, onClose);
  const [pos, setPos] = React.useState({ x: -9999, y: 0 });
  React.useLayoutEffect(() => {
    const place = () => {
      const el = ref.current;
      if (!el) return;
      const a = anchor.getBoundingClientRect();
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const x =
        align === "end" ? a.right - w : align === "center" ? a.left + a.width / 2 - w / 2 : a.left;
      const below = a.bottom + 6;
      const maxW = typeof window !== "undefined" ? window.innerWidth : 1440;
      const maxH = typeof window !== "undefined" ? window.innerHeight : 900;
      setPos({
        x: clamp(x, 8, maxW - w - 8),
        y: below + h > maxH - 8 ? Math.max(8, a.top - h - 6) : below,
      });
    };
    place();
    const grow = typeof ResizeObserver !== "undefined" ? new ResizeObserver(place) : null;
    if (grow && ref.current) grow.observe(ref.current);
    window.addEventListener("resize", place);
    return () => {
      grow?.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [anchor, align]);

  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.querySelector<HTMLElement>("[data-autofocus],button,input")?.focus({ preventScroll: true });
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!el.contains(target) && !anchor.contains?.(target)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        event.preventDefault();
        onClose();
        anchor.focus?.();
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [anchor, onClose]);

  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={ref}
      className={cx("pop", className)}
      role="dialog"
      aria-label={label}
      style={{ position: "fixed", left: pos.x, top: pos.y }}
    >
      {children}
    </div>,
    document.body,
  );
}

export interface MenuProps {
  trigger: (props: {
    open: boolean;
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  }) => React.ReactNode;
  align?: "start" | "end" | "center";
  label: string;
  className?: string;
  children: React.ReactNode | ((close: () => void) => React.ReactNode);
}

export function Menu({
  trigger,
  align,
  label,
  className,
  children,
}: MenuProps): React.ReactElement {
  const [anchor, setAnchor] = React.useState<HTMLElement | null>(null);
  const close = React.useCallback(() => setAnchor(null), []);
  return (
    <>
      {trigger({
        open: Boolean(anchor),
        onClick: (event) => {
          event.preventDefault();
          setAnchor(anchor ? null : event.currentTarget);
        },
      })}
      {anchor && (
        <Popover anchor={anchor} align={align} label={label} className={className} onClose={close}>
          {typeof children === "function" ? children(close) : children}
        </Popover>
      )}
    </>
  );
}

export interface MenuItemProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  icon?: string;
  hint?: string;
  checked?: boolean;
  danger?: boolean;
}

export function MenuItem({
  icon,
  hint,
  checked,
  danger,
  children,
  className,
  ...rest
}: MenuItemProps): React.ReactElement {
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: button acts as menuitemcheckbox with aria-checked
    <button
      type="button"
      className={cx("menuitem", checked && "is-on", className)}
      role={checked == null ? undefined : "menuitemcheckbox"}
      aria-checked={checked}
      style={danger ? { color: "var(--live)" } : undefined}
      {...rest}
    >
      {icon && <Icon name={icon} />}
      <span>{children}</span>
      {checked && <Icon name="check" />}
      {hint && <kbd>{hint}</kbd>}
    </button>
  );
}

/* ---------- 8-dimension glyphs ---------- */
export function DimGlyph({
  id,
  p,
  colors,
}: {
  id: string;
  p: Record<string, number | readonly number[]>;
  colors?: readonly string[];
}): React.ReactElement {
  const light = Number(p.light ?? 0.55);
  const chroma = Number(p.chroma ?? 0.12);
  const hue = Number(p.hue ?? 250);
  const weight = clamp(Number(p.weight ?? 500), 300, 800);
  const radius = clamp(Number(p.radius ?? 8) * 0.8, 0, 14);
  const unit = clamp(Number(p.unit ?? 4) * 1.15, 3, 10);
  const elev = Number(p.elev ?? 1);
  const ease = Array.isArray(p.ease) ? p.ease : [0.16, 1, 0.3, 1];
  const mapX = (v: number) => 3 + v * 22;
  const mapY = (v: number) => 17 - v * 14;
  let shape: React.ReactNode = null;
  switch (id) {
    case "color": {
      const palette =
        colors && colors.length >= 3
          ? colors.slice(0, 3)
          : [light - 0.14, light, light + 0.14].map((l) => oklchToHex(clamp(l), chroma, hue));
      shape = palette.map((hex, index) => (
        <rect key={hex} x={3 + index * 7.5} y="3" width="7" height="14" fill={hex} stroke="none" />
      ));
      break;
    }
    case "surface":
      shape = [0, 1, 2].map((i) => (
        <rect
          key={i}
          x={2 + i * 5}
          y={12 - i * 4.5}
          width="14"
          height="5.5"
          fill="currentColor"
          fillOpacity={clamp(0.2 + i * (0.04 + Number(p.step ?? 2) * 0.05))}
          stroke="none"
        />
      ));
      break;
    case "border":
      shape = p.line ? (
        <rect
          x="4"
          y="3"
          width="20"
          height="14"
          strokeWidth={Math.max(0.7, Number(p.line) * 1.2)}
        />
      ) : (
        <rect x="4" y="3" width="20" height="14" strokeDasharray="1.5 3" />
      );
      break;
    case "type":
      shape = (
        <text
          x="14"
          y="16"
          textAnchor="middle"
          fill="currentColor"
          stroke="none"
          style={{ font: `${weight} 16px var(--font-ui)`, letterSpacing: "-.04em" }}
        >
          Ag
        </text>
      );
      break;
    case "radius":
      shape = (
        <path
          d={
            radius
              ? `M4 18V${3 + radius}A${radius} ${radius} 0 0 1 ${4 + radius} 3H25`
              : "M4 18V3H25"
          }
        />
      );
      break;
    case "space":
      shape = [0, 1, 2, 3].map((i) => <path key={i} d={`M${4 + i * unit} 4V16`} />);
      break;
    case "elev":
      shape = (
        <>
          <rect
            x={5 + elev * 1.1}
            y={4 + elev * 1.1}
            width="14"
            height="10"
            fill="currentColor"
            fillOpacity=".28"
            stroke="none"
          />
          <rect x="5" y="3" width="14" height="10" fill="var(--glyph-face, var(--body))" />
        </>
      );
      break;
    case "motion":
      shape = (
        <path
          d={`M3 17C${mapX(ease[0] ?? 0.16)} ${mapY(ease[1] ?? 1)} ${mapX(ease[2] ?? 0.3)} ${mapY(ease[3] ?? 1)} 25 3`}
        />
      );
      break;
    default:
      shape = <rect x="4" y="4" width="20" height="12" />;
  }
  return (
    <svg className="glyph" viewBox="0 0 28 20" width="28" height="20" aria-hidden="true">
      {shape}
    </svg>
  );
}

/* ---------- Hooks ---------- */
export function useInView(ref: React.RefObject<HTMLElement | null>): boolean {
  const [inView, setInView] = React.useState(false);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const io = new IntersectionObserver(([entry]) => setInView(Boolean(entry?.isIntersecting)), {
      rootMargin: "120px",
    });
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return inView;
}

export function useSize(ref: React.RefObject<HTMLElement | null>): { w: number; h: number } {
  const [size, setSize] = React.useState({ w: 0, h: 0 });
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

/* ---------- Time ruler (red = time) ---------- */
export interface TimeRulerProps {
  duration: number;
  currentTime: number;
  onSeek: (time: number) => void;
  label?: string;
  children?: React.ReactNode;
}

export function TimeRuler({
  duration,
  currentTime,
  onSeek,
  label = "时间",
  children,
}: TimeRulerProps): React.ReactElement {
  const track = React.useRef<HTMLDivElement>(null);
  const safeDuration = Math.max(duration, 0.001);
  const step = safeDuration > 3 ? 1 : 0.5;
  const marks = Array.from(
    { length: Math.floor(safeDuration / step + 1e-6) + 1 },
    (_, i) => i * step,
  );
  const seek = (clientX: number) => {
    const el = track.current;
    if (!el) return;
    const b = el.getBoundingClientRect();
    onSeek(clamp((clientX - b.left) / b.width, 0, 0.9999) * safeDuration);
  };
  const pct = clamp(currentTime / safeDuration) * 100;
  return (
    <div
      className="ruler"
      ref={track}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={Number(safeDuration.toFixed(2))}
      aria-valuenow={Number(currentTime.toFixed(2))}
      style={
        {
          "--minor": `${10 / safeDuration}%`,
          "--major": `${(step * 100) / safeDuration}%`,
        } as React.CSSProperties
      }
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        seek(event.clientX);
      }}
      onPointerMove={(event) => {
        if (event.buttons) seek(event.clientX);
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          onSeek(clamp(currentTime - step, 0, safeDuration));
        }
        if (event.key === "ArrowRight") {
          event.preventDefault();
          onSeek(clamp(currentTime + step, 0, safeDuration));
        }
      }}
    >
      {children}
      <span className="ruler__ticks" />
      {marks.map((m) => (
        <span key={m} className="ruler__mark" style={{ left: `${(m / safeDuration) * 100}%` }}>
          {m.toFixed(step < 1 ? 1 : 0)}s
        </span>
      ))}
      <i className="ruler__needle" style={{ left: `${pct}%` }} />
    </div>
  );
}

/* ---------- Dialog ---------- */
export interface DialogProps {
  title: string;
  onClose: () => void;
  className?: string;
  children: React.ReactNode;
}

export function Dialog({ title, onClose, className, children }: DialogProps): React.ReactElement {
  const ref = React.useRef<HTMLDivElement>(null);
  const overlayId = React.useId();
  useOverlayLayer(true, `fable-dialog-${overlayId}`, onClose);
  React.useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    const el = ref.current;
    (el?.querySelector<HTMLElement>("[data-autofocus]") ?? el)?.focus({ preventScroll: true });
    return () => {
      if (back?.isConnected) back.focus?.({ preventScroll: true });
    };
  }, []);
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const el = ref.current;
    if (!el) return;
    const stops = [
      ...el.querySelectorAll<HTMLElement>("button:not(:disabled),input,textarea,select,a[href]"),
    ].filter((node) => node.offsetParent);
    const first = stops[0];
    const last = stops[stops.length - 1];
    if (!first || !last) return;
    if (
      event.shiftKey
        ? document.activeElement === first || document.activeElement === ref.current
        : document.activeElement === last
    ) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  };
  return (
    <div
      className="scrim"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        className={cx("dialog", className)}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        {children}
      </div>
    </div>
  );
}
