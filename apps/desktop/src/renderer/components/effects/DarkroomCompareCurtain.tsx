// biome-ignore-all lint/style/useTemplate: ported lab component keeps explicit string concat style
// biome-ignore-all lint/complexity/noUselessFragments: ported SVG optical studies markup
// biome-ignore-all lint/suspicious/noArrayIndexKey: static decorative study loops
// biome-ignore-all lint/a11y/noSvgWithoutTitle: decorative handle glyph lives inside an aria-labeled slider
import { memo, type PointerEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";

export type DarkroomCurtainHandleStyle = "minimal" | "lens";

export interface DarkroomCompareCurtainProps {
  scrollProgress?: number;
  /** Handle treatment: restrained hairline + glow node (`minimal`, default) or rotary lens dial (`lens`). */
  handleStyle?: DarkroomCurtainHandleStyle;
  magneticCenter?: boolean;
  forceReducedMotion?: boolean;
  /** Optional Bower vault accent hex tinting the handle, divider glow and sample brand. */
  accentHex?: string | null;
  darkContent?: ReactNode;
  lightContent?: ReactNode;
  className?: string;
  "aria-label"?: string;
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const titles = [
  "Folded silence",
  "Solar study",
  "Inner court",
  "Long exposure",
  "Soft strata",
  "Afterimage",
];

// Original vector studies. Each instance has a private paint server.
export const OpticalStudy = memo(function OpticalStudy({ index }: { index: number }) {
  const id = useId().replace(/:/g, "");
  const fallbackPalette: readonly [string, string, string] = ["#110f0f", "#92796a", "#ffe6cb"];
  const palettes: ReadonlyArray<readonly [string, string, string]> = [
    fallbackPalette,
    ["#22140f", "#ae4827", "#ffcf83"],
    ["#18191c", "#858587", "#fff9ef"],
    ["#0c1416", "#566d75", "#cee0e2"],
    ["#291915", "#9e745a", "#f8d9ac"],
    ["#181718", "#837f85", "#ece8df"],
  ];
  const [low, mid, high] = palettes[index % 6] ?? fallbackPalette;
  const ink = "url(#" + id + ")",
    sky = "url(#" + id + "sky)";
  return (
    <svg
      viewBox="0 0 300 210"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden
      style={{ display: "block", width: "100%", height: "100%" }}
    >
      <defs>
        <linearGradient id={id} x2="1" y2=".36">
          <stop stopColor={low} />
          <stop offset=".48" stopColor={mid} />
          <stop offset=".78" stopColor={high} />
          <stop offset="1" stopColor={low} />
        </linearGradient>
        <radialGradient id={id + "sky"} cx=".68" cy=".39" r=".75">
          <stop stopColor={high} />
          <stop offset=".45" stopColor={mid} />
          <stop offset="1" stopColor={low} />
        </radialGradient>
      </defs>
      <rect width="300" height="210" fill={sky} />
      {index === 1 ? (
        <>
          <circle cx="155" cy="102" r="72" fill={low} stroke={high} strokeWidth="1" />
          <circle cx="157" cy="99" r="72" fill={low} />
          {Array.from({ length: 36 }, (_, i) => (
            <path
              key={i}
              d={`M0 ${150 + i * 2}h300`}
              stroke={i % 3 === 0 ? mid : low}
              strokeWidth={1 + i / 24}
            />
          ))}
        </>
      ) : index === 2 ? (
        <>
          {Array.from({ length: 8 }, (_, i) => (
            <path
              key={i}
              fill={ink}
              fillRule="evenodd"
              transform={`translate(195 119) scale(${0.72 ** i}) translate(-195 -119)`}
              d="M-20 -30H320V225H-20Z M105 220V114A76 76 0 0 1 257 114V220Z"
            />
          ))}
        </>
      ) : index === 3 || index === 4 ? (
        <>
          {Array.from({ length: 22 }, (_, i) => (
            <path
              key={i}
              fill={ink}
              stroke={high}
              strokeOpacity=".26"
              strokeWidth=".45"
              d={`M-10 ${30 + i * 8} Q80 ${-23 + i * 14} 171 ${120 + Math.cos(i * 0.23) * 50 + i * 3} T320 ${30 + i * 9}V240H-10Z`}
            />
          ))}
        </>
      ) : (
        <>
          <rect width="300" height="210" fill={low} />
          {Array.from({ length: 54 }, (_, i) => (
            <ellipse
              key={i}
              cx="150"
              cy="105"
              rx={index ? 106 : 119}
              ry={index ? 51 : 46}
              transform={`rotate(${i * 2.25 - 50} 150 105) translate(${Math.cos(i * 0.07) * 55} 0)`}
              fill={ink}
              stroke={high}
              strokeWidth=".45"
              strokeOpacity=".6"
            />
          ))}
        </>
      )}
    </svg>
  );
});

const Sample = memo(function Sample({ day, accent }: { day: boolean; accent?: string | null }) {
  const paper = day ? "#fffefa" : "#151518",
    muted = day ? "#736956" : "#aaa9a5";
  const rule = "1px solid " + (day ? "#17161418" : "#ffffff14");
  const brandColor = accent || undefined;
  return (
    <div
      style={{
        background: day ? "#f8f5ef" : "#09090b",
        color: day ? "#171614" : "#f4f4f5",
        height: "100%",
        boxSizing: "border-box",
        padding: "3.5cqw 4cqw",
        font: "1.6cqw/1.25 Arial,sans-serif",
        display: "flex",
        flexDirection: "column",
        gap: "2.6cqw",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "1.6cqw" }}>
        <strong style={{ font: "bold 3cqw Georgia", letterSpacing: "-.12cqw", color: brandColor }}>
          Bower
        </strong>
        <span style={{ color: muted }}> /　 Personal studio</span>
        <span style={{ marginLeft: "auto", fontSize: "1.4cqw" }}>
          Library　　 Collections　　 <b>•••</b>
        </span>
      </div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "2cqw",
          border: rule,
          background: day ? "#f2ece1" : "#111112",
          padding: "1.6cqw",
          borderRadius: "1.5cqw",
        }}
      >
        <div style={{ width: "10cqw", height: "8cqw", borderRadius: ".9cqw", overflow: "hidden" }}>
          <OpticalStudy index={3} />
        </div>
        <div>
          <small style={{ letterSpacing: ".22cqw", color: muted }}>STYLE　 /　01</small>
          <div style={{ font: "3cqw Georgia", marginTop: ".4cqw" }}>Quiet contrast</div>
        </div>
        <span
          style={{
            marginLeft: "auto",
            marginRight: ".5cqw",
            borderRadius: "1cqw",
            padding: "1.45cqw .8cqw",
            whiteSpace: "nowrap",
            background: day ? "#171614" : "#f5f2eb",
            color: day ? "#f8f5ef" : "#141416",
            fontWeight: 600,
            fontSize: "1.55cqw",
            width: "20cqw",
            textAlign: "center",
            boxSizing: "border-box",
            cursor: "pointer",
            boxShadow: "0 2px 6px #0002",
          }}
        >
          ⧉　Copy for AI Agent
        </span>
      </div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <b style={{ fontSize: "2cqw" }}>Collected studies</b>
        <span style={{ color: muted }}>03　 /　 12</span>
      </div>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(3,minmax(0,1fr))",
          gap: "1.7cqw",
          flex: 1,
          minHeight: 0,
        }}
      >
        {titles.slice(0, 3).map((title, i) => (
          <div
            key={title}
            style={{
              background: paper,
              borderRadius: "1.35cqw",
              border: rule,
              boxShadow: day ? "0 .65cqw 1.8cqw #4c351510" : "none",
              padding: ".85cqw",
              display: "flex",
              flexDirection: "column",
              gap: "1cqw",
            }}
          >
            <div
              style={{
                flex: 1,
                minHeight: 0,
                overflow: "hidden",
                borderRadius: ".75cqw",
                position: "relative",
              }}
            >
              <div style={{ position: "absolute", inset: 0 }}>
                <OpticalStudy index={i} />
              </div>
            </div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: ".8cqw",
                padding: ".3cqw .55cqw .6cqw",
              }}
            >
              <span style={{ whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden" }}>
                {title}
              </span>
              <i
                style={{
                  marginLeft: "auto",
                  width: ".85cqw",
                  height: ".85cqw",
                  borderRadius: "50%",
                  background: ["#ad8768", "#ce6936", day ? "#8a6d3b" : "#aaaab2"][i],
                }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
});

export const studyPrompt =
  "Quiet contrast — soft side lighting, warm graphite, muted ivory, copper highlights. Frame each visual with a narrow mat and one line of type.";

export function DarkroomCompareCurtain({
  scrollProgress,
  handleStyle = "minimal",
  magneticCenter = true,
  forceReducedMotion = false,
  accentHex = null,
  darkContent,
  lightContent,
  className,
  "aria-label": label = "Darkroom coverage",
}: DarkroomCompareCurtainProps) {
  const accent = accentHex || "#eac187";
  const el = useRef<HTMLDivElement>(null);
  const [system, setSystem] = useState(false);
  const reduced = forceReducedMotion || system;
  const [held, setHeld] = useState(false);
  const [notice, setNotice] = useState("");
  const [position, setPosition] = useState(() => clamp(scrollProgress ?? 0.5));
  const motion = useRef({
    pos: position,
    target: position,
    speed: 0,
    raf: 0,
    time: 0,
    id: -1,
    offset: 0,
    locked: false,
  });
  const timer = useRef<number>(0);
  const state = motion.current;

  function paint() {
    setPosition(state.pos);
    el.current?.style.setProperty("--glow", Math.min(30, Math.abs(state.speed) * 12) + "px");
  }
  function tick(now: number) {
    let dt = state.time ? Math.min(0.05, (now - state.time) / 1000) : 0.016;
    state.time = now;
    // Semi-implicit Euler with bounded substeps, including on slow displays.
    while (dt > 0) {
      const h = Math.min(dt, 1 / 180);
      const k = state.id === -1 ? 330 : 940;
      state.speed +=
        ((state.target - state.pos) * k - state.speed * Math.sqrt(k) * (state.locked ? 2 : 1.68)) *
        h;
      state.pos = clamp(state.pos + h * state.speed);
      dt -= h;
    }
    if (Math.abs(state.pos - state.target) < 0.0001 && Math.abs(state.speed) < 0.002) {
      state.pos = state.target;
      state.speed = state.raf = state.time = 0;
    } else state.raf = requestAnimationFrame(tick);
    paint();
  }
  function aim(value: number, snap = false) {
    state.locked = snap && magneticCenter && Math.abs(value - 0.5) < (state.locked ? 0.034 : 0.019);
    state.target = state.locked ? 0.5 : clamp(value);
    if (reduced) {
      cancelAnimationFrame(state.raf);
      state.raf = state.speed = state.time = 0;
      state.pos = state.target;
      paint();
    } else if (!state.raf) state.raf = requestAnimationFrame(tick);
  }
  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setSystem(media.matches);
    update();
    media.addEventListener("change", update);
    return () => {
      cancelAnimationFrame(state.raf);
      state.raf = state.time = 0;
      clearTimeout(timer.current);
      media.removeEventListener("change", update);
    };
  }, [state]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrollProgress prop is the only external driver for the spring target
  useEffect(() => {
    if (state.id === -1 && scrollProgress != null) aim(scrollProgress);
  }, [scrollProgress]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reduced motion toggle snaps the current spring target
  useEffect(() => {
    if (reduced) aim(state.target);
  }, [reduced]);
  function relative(e: PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    return (e.clientX - rect.left) / rect.width;
  }
  function release(e: PointerEvent<HTMLDivElement>) {
    if (state.id !== e.pointerId) return;
    state.id = -1;
    setHeld(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(studyPrompt);
      setNotice("Copied ✓");
    } catch {
      setNotice("Clipboard unavailable");
    }
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setNotice(""), 1650);
  }
  const cut = position * 100 + "%";
  const centered = magneticCenter && Math.abs(position - 0.5) < 0.005;
  return (
    <div
      className={className}
      style={{ position: "relative", isolation: "isolate", containerType: "inline-size" }}
    >
      <div
        ref={el}
        role="slider"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        tabIndex={0}
        aria-valuenow={Math.round(position * 100)}
        data-curtain-position={position.toFixed(5)}
        data-handle-style={handleStyle}
        data-reduced-motion={reduced}
        style={{
          position: "relative",
          aspectRatio: "1.8",
          touchAction: "pan-y",
          userSelect: "none",
          cursor: held ? "grabbing" : "ew-resize",
          boxShadow: "0 0 0 1px #8883",
          overflow: "hidden",
          borderRadius: "2cqw",
          outlineOffset: 4,
        }}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 0.1 : 0.02;
          const value = (
            {
              ArrowLeft: state.target - step,
              ArrowRight: state.target + step,
              Home: 0,
              End: 1,
            } as Record<string, number>
          )[e.key];
          if (typeof value === "number") {
            e.preventDefault();
            aim(value);
          }
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 || state.id !== -1) return;
          e.currentTarget.focus({ preventScroll: true });
          e.currentTarget.setPointerCapture(e.pointerId);
          state.id = e.pointerId;
          state.offset = (e.target as Element).closest("[data-dial]") ? relative(e) - state.pos : 0;
          setHeld(true);
          aim(relative(e) - state.offset, true);
        }}
        onPointerMove={(e) => {
          if (e.pointerId === state.id) aim(relative(e) - state.offset, true);
        }}
        onLostPointerCapture={release}
        onPointerCancel={release}
        onPointerUp={release}
      >
        <div aria-hidden style={{ position: "absolute", inset: 0 }}>
          {lightContent ?? <Sample day accent={accentHex} />}
        </div>
        <div
          aria-hidden
          style={{
            position: "absolute",
            inset: 0,
            clipPath: `inset(0 ${100 - position * 100}% 0 0)`,
          }}
        >
          {darkContent ?? <Sample day={false} accent={accentHex} />}
        </div>
        <div
          style={{
            position: "absolute",
            left: cut,
            top: 0,
            bottom: 0,
            width: 1,
            background: "#fffefa",
            boxShadow: `-1px 0 1px #a4deff99,-3px 0 12px 1px ${accent}80,1px 0 #bc8d55aa`,
          }}
        >
          <div
            style={{
              position: "absolute",
              inset: "0 auto 0 0",
              width: "calc(28px + var(--glow,0px))",
              background: "linear-gradient(90deg,#261d174f,transparent)",
            }}
          />
          <div
            style={{
              position: "absolute",
              inset: "0 0 0 auto",
              width: "calc(22px + var(--glow,0px))",
              background: "linear-gradient(270deg,#d4edff36,transparent)",
            }}
          />
          {handleStyle === "lens" ? (
            <div
              data-dial=""
              data-handle-style="lens"
              style={{
                position: "absolute",
                top: "50%",
                left: 0,
                transform: `translate(-50%,-50%) scale(${held && !reduced ? 1.08 : 1})`,
                width: "clamp(32px,6.2cqw,56px)",
                aspectRatio: "1",
                padding: 4,
                boxSizing: "border-box",
                borderRadius: "50%",
                cursor: held ? "grabbing" : "grab",
                background: "repeating-conic-gradient(#b4b2ae 0 1deg,#383736 2deg 6deg)",
                border: "1px solid #827f79",
                boxShadow: "0 4px 14px #0008, inset 0 0 0 1px #161616",
                transition: reduced ? "none" : "transform .18s",
              }}
            >
              <svg
                viewBox="0 0 40 40"
                style={{
                  width: "100%",
                  height: "100%",
                  display: "block",
                  background: "linear-gradient(145deg,#414143,#111113 78%)",
                  borderRadius: "50%",
                }}
              >
                <path d="m13 16-4 4 4 4m14-8 4 4-4 4" fill="none" stroke="#fff" strokeWidth="1.6" />
                <path d="M20 13V27" stroke={centered ? accent : "#aaa"} strokeWidth="1.4" />
              </svg>
            </div>
          ) : (
            <div
              data-handle-style="minimal"
              style={{
                position: "absolute",
                top: "50%",
                left: 0,
                transform: `translate(-50%,-50%) scale(${held && !reduced ? 1.06 : 1})`,
                width: "clamp(10px,2.2cqw,18px)",
                height: "clamp(44px,9cqw,76px)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: held ? "grabbing" : "ew-resize",
                pointerEvents: "none",
                transition: reduced ? "none" : "transform .18s",
              }}
            >
              <span
                style={{
                  position: "absolute",
                  top: 0,
                  bottom: 0,
                  left: "50%",
                  width: 1,
                  transform: "translateX(-50%)",
                  background:
                    "linear-gradient(180deg,transparent,#fffefa 18%,#fffefa 82%,transparent)",
                  boxShadow: `0 0 8px ${accent}88`,
                }}
              />
              <span
                style={{
                  position: "relative",
                  width: 6,
                  height: 6,
                  borderRadius: "50%",
                  background: accent,
                  border: "1px solid #fffefaCC",
                  boxShadow: `0 0 0 3px ${accent}22, 0 0 14px 6px ${accent}99`,
                }}
              />
            </div>
          )}
        </div>
      </div>
      {/* One native button above both clipped copies keeps a single tab stop. */}
      {((!darkContent && position > 0.74) || (!lightContent && position < 0.94)) && (
        <button
          type="button"
          aria-label="Copy for AI Agent"
          onClick={copy}
          style={{
            position: "absolute",
            top: "12.9cqw",
            right: "6.25cqw",
            width: "20cqw",
            height: "4.9cqw",
            border: 0,
            cursor: "pointer",
            background: "transparent",
            borderRadius: "1cqw",
            outlineOffset: 3,
            transition: reduced ? "none" : "box-shadow .2s",
          }}
          onPointerEnter={(e) => {
            e.currentTarget.style.boxShadow = "0 0 0 .32cqw #bf98639c";
          }}
          onPointerLeave={(e) => {
            e.currentTarget.style.boxShadow = "none";
          }}
        />
      )}
      <span
        role="status"
        style={{
          position: "absolute",
          top: "3%",
          right: "4%",
          background: "#171614",
          color: "#fff",
          fontSize: 13,
          padding: notice ? "6px 12px" : 0,
          borderRadius: 8,
          pointerEvents: "none",
        }}
      >
        {notice}
      </span>
    </div>
  );
}
export default DarkroomCompareCurtain;
