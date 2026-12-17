"use client";

import type * as React from "react";
import { ChromaticRevealText } from "@/components/effects/ChromaticRevealText";
import { DarkroomCompareCurtain } from "@/components/effects/DarkroomCompareCurtain";
import { resolveEffectMode } from "@/components/effects/effect-mode";
import { MagneticDockPill } from "@/components/effects/MagneticDockPill";
import { OpticalPrismCard } from "@/components/effects/OpticalPrismCard";
import { BeamPrint, StudioLightBeam } from "@/components/effects/StudioLightBeam";
import { type EffectParams, type EffectParamValue, mergeEffectParams } from "@/lib/effect-registry";
import { cn } from "@/lib/utils";

export interface EffectInstanceProps {
  effectId: string;
  params?: Readonly<EffectParams> | null;
  accentHex?: string | null;
  className?: string;
  style?: React.CSSProperties;
  /** Gallery auto-demos with zero listeners; interactive unlocks pointer/keyboard controls. */
  mode?: "gallery" | "interactive";
  /** Retained for backwards compatibility: gallery sizing is now container-driven. */
  preview?: boolean;
  /** Hero ambient usage renders the bare StudioLightBeam without the centered orb subject. */
  ambient?: boolean;
  /** Interactive parameter sync (for example curtain drag updates scrollProgress). */
  onParamChange?: (id: string, value: EffectParamValue) => void;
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
  mode: modeProp,
  ambient = false,
  onParamChange,
}: EffectInstanceProps) {
  const mode = resolveEffectMode(modeProp);
  const interactive = mode === "interactive";
  const merged = mergeEffectParams(effectId, params);
  const gallery = mode === "gallery";
  const wrapperClass = cn(
    "relative h-full w-full overflow-hidden",
    gallery && "pointer-events-none",
    className,
  );
  const wrapperStyle: React.CSSProperties = gallery
    ? { ...style, pointerEvents: "none" }
    : (style ?? {});

  if (effectId === "studio-light-beam") {
    const beamProps = {
      intensity: readNumber(merged, "intensity", 1),
      beamWidth: readNumber(merged, "beamWidth", 0.55),
      dispersion: readNumber(merged, "dispersion", 0.45),
      dustDensity: readNumber(merged, "dustDensity", 0.35),
      beamAngle: readNumber(merged, "beamAngle", 0),
      tint: readEnum(merged, "tint", ["alabaster", "tungsten", "daylight"] as const, "alabaster"),
      scrollProgress: readNumber(merged, "scrollProgress", 0),
      interactive: interactive && readBoolean(merged, "interactive", true),
      paused: readBoolean(merged, "paused", false),
      forceReducedMotion: readBoolean(merged, "forceReducedMotion", false),
      accentHex,
      mode,
    };
    return (
      <div
        className={wrapperClass}
        style={wrapperStyle}
        data-effect-instance="studio-light-beam"
        data-effect-mode={mode}
      >
        {ambient ? (
          <StudioLightBeam {...beamProps} className="h-full w-full" />
        ) : (
          <BeamPrint {...beamProps} />
        )}
      </div>
    );
  }

  if (effectId === "darkroom-compare-curtain") {
    return (
      <div
        className={wrapperClass}
        style={wrapperStyle}
        data-effect-instance="darkroom-compare-curtain"
        data-effect-mode={mode}
      >
        <DarkroomCompareCurtain
          className="h-full w-full"
          mode={mode}
          scrollProgress={readNumber(merged, "scrollProgress", 0.5)}
          handleStyle={readEnum(merged, "handleStyle", ["minimal", "lens"] as const, "minimal")}
          magneticCenter={readBoolean(merged, "magneticCenter", true)}
          forceReducedMotion={readBoolean(merged, "forceReducedMotion", false)}
          darkContent={readString(merged, "darkContent", "Landscape")}
          lightContent={readString(merged, "lightContent", "Landscape")}
          accentHex={accentHex}
          onProgress={
            interactive && onParamChange
              ? (value) => onParamChange("scrollProgress", Math.round(value * 100) / 100)
              : undefined
          }
        />
      </div>
    );
  }

  if (effectId === "optical-prism-card") {
    return (
      <div
        className={wrapperClass}
        style={wrapperStyle}
        data-effect-instance="optical-prism-card"
        data-effect-mode={mode}
      >
        <OpticalPrismCard
          className="h-full w-full"
          mode={mode}
          aiActive={readBoolean(merged, "aiActive", true)}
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
          radius={readNumber(merged, "radius", 15)}
          forceReducedMotion={readBoolean(merged, "forceReducedMotion", false)}
          accentHex={accentHex}
        />
      </div>
    );
  }

  if (effectId === "magnetic-dock-pill") {
    return (
      <div
        className={wrapperClass}
        style={wrapperStyle}
        data-effect-instance="magnetic-dock-pill"
        data-effect-mode={mode}
      >
        <MagneticDockPill
          className="h-full w-full"
          mode={mode}
          label="进入暗房"
          variant={readEnum(merged, "variant", ["obsidian", "glass", "pearl"] as const, "pearl")}
          size={readEnum(merged, "size", ["sm", "md", "lg"] as const, "md")}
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
        />
      </div>
    );
  }

  if (effectId === "chromatic-reveal-text") {
    const text = readString(merged, "text", "收集微光，雕琢直觉。");
    return (
      <div
        className={wrapperClass}
        style={wrapperStyle}
        data-effect-instance="chromatic-reveal-text"
        data-effect-mode={mode}
      >
        <ChromaticRevealText
          text={text}
          as="div"
          className="h-full w-full"
          mode={mode}
          splitBy={readEnum(merged, "splitBy", ["chars", "words", "lines"] as const, "chars")}
          direction={readEnum(merged, "direction", ["up", "down", "left", "right"] as const, "up")}
          staggerFrom={readEnum(
            merged,
            "staggerFrom",
            ["start", "center", "end", "edges", "random"] as const,
            "start",
          )}
          staggerMs={readNumber(merged, "staggerMs", 28)}
          dispersion={readNumber(merged, "dispersion", 0.75)}
          blur={readNumber(merged, "blur", 10)}
          tilt={readNumber(merged, "tilt", 16)}
          travel={readNumber(merged, "travel", 112)}
          stiffness={readNumber(merged, "stiffness", 140)}
          damping={readNumber(merged, "damping", 20)}
          sheen={readEnum(merged, "sheen", ["once", "hover", "loop", "none"] as const, "once")}
          sheenAngle={readNumber(merged, "sheenAngle", 45)}
          sheenIntensity={readNumber(merged, "sheenIntensity", 0.9)}
          opticalKerning={readBoolean(merged, "opticalKerning", true)}
          forceReducedMotion={readBoolean(merged, "forceReducedMotion", false)}
          replayKey={JSON.stringify(merged)}
          accentHex={accentHex}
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
      style={wrapperStyle}
    >
      未知特效
    </div>
  );
}

export default EffectInstance;
