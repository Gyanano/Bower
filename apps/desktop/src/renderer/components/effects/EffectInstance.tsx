import type * as React from "react";
import { ChromaticRevealText } from "@/components/effects/ChromaticRevealText";
import { DarkroomCompareCurtain } from "@/components/effects/DarkroomCompareCurtain";
import { MagneticDockPill } from "@/components/effects/MagneticDockPill";
import { OpticalPrismCard } from "@/components/effects/OpticalPrismCard";
import { StudioLightBeam } from "@/components/effects/StudioLightBeam";
import { type EffectParams, mergeEffectParams } from "@/lib/effect-registry";
import { cn } from "@/lib/utils";

export interface EffectInstanceProps {
  effectId: string;
  params?: Readonly<EffectParams> | null;
  accentHex?: string | null;
  className?: string;
  style?: React.CSSProperties;
  preview?: boolean;
}

function readNumber(params: Readonly<EffectParams>, key: string, fallback: number): number {
  const value = params[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function readBoolean(params: Readonly<EffectParams>, key: string, fallback: boolean): boolean {
  const value = params[key];
  return typeof value === "boolean" ? value : fallback;
}

function readString(params: Readonly<EffectParams>, key: string, fallback: string): string {
  const value = params[key];
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function readEnum<T extends string>(
  params: Readonly<EffectParams>,
  key: string,
  options: readonly T[],
  fallback: T,
): T {
  const value = params[key];
  return typeof value === "string" && options.includes(value as T) ? (value as T) : fallback;
}

export function EffectInstance({
  effectId,
  params,
  accentHex = null,
  className,
  style,
  preview = false,
}: EffectInstanceProps) {
  const merged = mergeEffectParams(effectId, params);
  const wrapperClass = cn("relative h-full w-full overflow-hidden", className);

  if (effectId === "studio-light-beam") {
    return (
      <div className={wrapperClass} style={style} data-effect-instance="studio-light-beam">
        <StudioLightBeam
          className="h-full w-full"
          intensity={readNumber(merged, "intensity", 1)}
          beamWidth={readNumber(merged, "beamWidth", 0.55)}
          dispersion={readNumber(merged, "dispersion", 0.45)}
          dustDensity={readNumber(merged, "dustDensity", 0.35)}
          beamAngle={readNumber(merged, "beamAngle", 12)}
          tint={readEnum(
            merged,
            "tint",
            ["alabaster", "tungsten", "daylight"] as const,
            "alabaster",
          )}
          scrollProgress={readNumber(merged, "scrollProgress", 0)}
          interactive={readBoolean(merged, "interactive", true)}
          paused={readBoolean(merged, "paused", false)}
          forceReducedMotion={readBoolean(merged, "forceReducedMotion", false)}
          accentHex={accentHex}
        />
      </div>
    );
  }

  if (effectId === "darkroom-compare-curtain") {
    return (
      <div
        className={cn("flex h-full w-full items-center justify-center", className)}
        style={style}
        data-effect-instance="darkroom-compare-curtain"
      >
        <DarkroomCompareCurtain
          className="w-full"
          scrollProgress={readNumber(merged, "scrollProgress", 0.5)}
          handleStyle={readEnum(merged, "handleStyle", ["minimal", "lens"] as const, "minimal")}
          magneticCenter={readBoolean(merged, "magneticCenter", true)}
          forceReducedMotion={readBoolean(merged, "forceReducedMotion", false)}
          accentHex={accentHex}
        />
      </div>
    );
  }

  if (effectId === "optical-prism-card") {
    return (
      <div
        className={cn(
          "flex h-full w-full items-center justify-center overflow-hidden bg-transparent p-5",
          className,
        )}
        style={style}
        data-effect-instance="optical-prism-card"
      >
        <OpticalPrismCard
          className={preview ? "w-[72%] max-w-[280px]" : "w-[min(420px,82%)]"}
          aiActive={readBoolean(merged, "aiActive", false)}
          prismSpeedSec={readNumber(merged, "prismSpeedSec", 7)}
          prismIntensity={readNumber(merged, "prismIntensity", 1)}
          prismArcDeg={readNumber(merged, "prismArcDeg", 105)}
          borderGlowEnabled={readBoolean(merged, "borderGlowEnabled", true)}
          borderIntensity={readNumber(merged, "borderIntensity", 1)}
          spotlightEnabled={readBoolean(merged, "spotlightEnabled", true)}
          spotlightOpacity={readNumber(merged, "spotlightOpacity", 0.06)}
          tiltEnabled={readBoolean(merged, "tiltEnabled", true)}
          maxTiltDeg={readNumber(merged, "maxTiltDeg", 5)}
          hoverScale={readNumber(merged, "hoverScale", 1.012)}
          surfaceGlareEnabled={readBoolean(merged, "surfaceGlareEnabled", true)}
          glareOpacity={readNumber(merged, "glareOpacity", 0.085)}
          grainOpacity={readNumber(merged, "grainOpacity", 0.035)}
          radius={readNumber(merged, "radius", 20)}
          accentHex={accentHex}
        >
          <div className={preview ? "px-4 py-4" : "px-7 py-6"}>
            <p
              className={cn(
                "m-0 font-mono uppercase tracking-[0.18em] text-[#9CD3FF]",
                preview ? "text-[9px]" : "text-[11px]",
              )}
            >
              Optical Prism
            </p>
            <h3
              className={cn(
                "m-0 mt-2 font-medium text-[#F4F9FF]",
                preview ? "text-[13px]" : "text-[19px]",
              )}
            >
              光学棱镜卡片
            </h3>
            <p
              className={cn(
                "m-0 mt-2 text-[#B8C2D2]",
                preview ? "text-[10px] leading-relaxed" : "text-[13px] leading-relaxed",
              )}
            >
              暗房黑曜石质感 · 跟随高光弧与棱镜焦散
            </p>
          </div>
        </OpticalPrismCard>
      </div>
    );
  }

  if (effectId === "magnetic-dock-pill") {
    return (
      <div
        className={cn(
          "flex h-full w-full items-center justify-center bg-transparent p-4",
          className,
        )}
        style={style}
        data-effect-instance="magnetic-dock-pill"
      >
        <MagneticDockPill
          variant={readEnum(merged, "variant", ["obsidian", "glass", "pearl"] as const, "obsidian")}
          size={preview ? "md" : readEnum(merged, "size", ["sm", "md", "lg"] as const, "md")}
          filamentMode={readEnum(
            merged,
            "filamentMode",
            ["always", "hover", "idle"] as const,
            "always",
          )}
          filamentSpeedSec={readNumber(merged, "filamentSpeedSec", 4.8)}
          magnetPadding={readNumber(merged, "magnetPadding", 36)}
          maxOffset={readNumber(merged, "maxOffset", 10)}
          parallaxRatio={readNumber(merged, "parallaxRatio", 1.32)}
          stiffness={readNumber(merged, "stiffness", 170)}
          damping={readNumber(merged, "damping", 18)}
          pressScale={readNumber(merged, "pressScale", 0.966)}
          loading={readBoolean(merged, "loading", false)}
          disabled={readBoolean(merged, "disabled", false)}
          accentHex={accentHex}
          ringGapColor="#14141B"
        >
          进入暗房
        </MagneticDockPill>
      </div>
    );
  }

  if (effectId === "chromatic-reveal-text") {
    const text = readString(merged, "text", "收集微光，雕琢直觉。");
    const replayKey = JSON.stringify(merged);
    if (preview) {
      return (
        <div
          className={cn(
            "flex h-full w-full items-center justify-center overflow-hidden bg-transparent p-3",
            className,
          )}
          style={style}
          data-effect-instance="chromatic-reveal-text"
        >
          <span
            className="font-semibold"
            style={{
              color: accentHex ?? "#F4F9FF",
              fontSize: "clamp(15px, 1.8vw, 22px)",
              lineHeight: 1.25,
              letterSpacing: "0.02em",
              textAlign: "center",
              maxWidth: "92%",
              textShadow: "none",
              filter: "none",
            }}
          >
            {text}
          </span>
        </div>
      );
    }
    return (
      <div
        className={cn(
          "flex h-full w-full items-center justify-center overflow-hidden bg-transparent p-8",
          className,
        )}
        style={style}
        data-effect-instance="chromatic-reveal-text"
      >
        <ChromaticRevealText
          text={text}
          as="div"
          locale="zh-CN"
          splitBy={readEnum(merged, "splitBy", ["chars", "words", "lines"] as const, "chars")}
          direction={readEnum(merged, "direction", ["up", "down"] as const, "up")}
          staggerFrom={readEnum(
            merged,
            "staggerFrom",
            ["start", "center", "end"] as const,
            "start",
          )}
          staggerMs={readNumber(merged, "staggerMs", 28)}
          dispersion={readNumber(merged, "dispersion", 0.6)}
          blur={readNumber(merged, "blur", 10)}
          tilt={readNumber(merged, "tilt", 16)}
          travel={readNumber(merged, "travel", 112)}
          stiffness={readNumber(merged, "stiffness", 140)}
          damping={readNumber(merged, "damping", 20)}
          sheen={readEnum(merged, "sheen", ["once", "hover", "loop", "none"] as const, "once")}
          sheenAngle={readNumber(merged, "sheenAngle", 45)}
          sheenIntensity={readNumber(merged, "sheenIntensity", 0.9)}
          opticalKerning={readBoolean(merged, "opticalKerning", true)}
          trigger="mount"
          replayKey={replayKey}
          accentHex={accentHex}
          style={{
            fontSize: "clamp(30px, 3.8vw, 58px)",
            lineHeight: 1.25,
            textAlign: "center",
            maxWidth: "92%",
          }}
        />
      </div>
    );
  }

  return (
    <div
      className={cn(
        "flex h-full w-full items-center justify-center bg-transparent text-[12px] text-[#A3A3A9]",
        className,
      )}
      style={style}
    >
      未知特效
    </div>
  );
}
