"use client";

import * as React from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { AlertCircle, Check, CircleDot, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";

export type AiAnalysisStatus = "idle" | "processing" | "completed" | "failed";

export interface AiStatusRingProps {
  status: AiAnalysisStatus;
  progress?: number;
  tags?: string[];
  size?: "sm" | "md" | "lg";
  label?: string;
  sublabel?: string;
  maxTags?: number;
  className?: string;
  onTagClick?: (tag: string) => void;
}

const SIZE_MAP: Record<NonNullable<AiStatusRingProps["size"]>, { box: number; stroke: number; icon: string }> = {
  sm: { box: 42, stroke: 4, icon: "size-3.5" },
  md: { box: 60, stroke: 5, icon: "size-4.5" },
  lg: { box: 84, stroke: 6, icon: "size-6" },
};

const RING_TRANSITION = {
  duration: 0.18,
  ease: [0.22, 1, 0.36, 1],
} as const;

function defaultStatusLabel(status: AiAnalysisStatus): string {
  switch (status) {
    case "idle":
      return "Ready for Vision Analysis";
    case "processing":
      return "Analyzing Visual DNA…";
    case "completed":
      return "Analysis Complete";
    case "failed":
      return "Analysis Needs Retry";
  }
}

export function AiStatusRing({
  status,
  progress,
  tags = [],
  size = "md",
  label,
  sublabel,
  maxTags = 6,
  className,
  onTagClick,
}: AiStatusRingProps) {
  const prefersReducedMotion = useReducedMotion();
  const gradientId = React.useId();
  const dimensions = SIZE_MAP[size];
  const radius = (dimensions.box - dimensions.stroke) / 2;
  const circumference = 2 * Math.PI * radius;

  const targetProgress = React.useMemo(() => {
    if (typeof progress === "number") {
      return Math.max(0, Math.min(100, progress));
    }
    switch (status) {
      case "idle":
        return 14;
      case "processing":
        return 72;
      case "completed":
        return 100;
      case "failed":
        return 35;
    }
  }, [progress, status]);

  const dashOffset = circumference * (1 - targetProgress / 100);
  const visibleTags = tags.slice(0, maxTags);

  const gradientStops = React.useMemo(() => {
    switch (status) {
      case "completed":
        return { start: "#34C759", end: "#30D158" };
      case "failed":
        return { start: "#FF3B30", end: "#FF6961" };
      case "processing":
        return { start: "#0071E3", end: "#64D2FF" };
      case "idle":
        return { start: "#8E8E93", end: "#AEAEB2" };
    }
  }, [status]);

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div className="flex items-center gap-3.5">
        <div
          className="relative flex shrink-0 items-center justify-center"
          style={{ width: dimensions.box, height: dimensions.box }}
          aria-label={label ?? defaultStatusLabel(status)}
        >
          <motion.svg
            width={dimensions.box}
            height={dimensions.box}
            viewBox={`0 0 ${dimensions.box} ${dimensions.box}`}
            className="-rotate-90"
            animate={
              status === "processing" && !prefersReducedMotion
                ? { rotate: [0, 360] }
                : { rotate: 0 }
            }
            transition={
              status === "processing" && !prefersReducedMotion
                ? { duration: 2.8, repeat: Infinity, ease: "linear" }
                : { duration: 0.3 }
            }
          >
            <defs>
              <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor={gradientStops.start} />
                <stop offset="100%" stopColor={gradientStops.end} />
              </linearGradient>
            </defs>

            {/* Activity Track */}
            <circle
              cx={dimensions.box / 2}
              cy={dimensions.box / 2}
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeWidth={dimensions.stroke}
              className="text-muted/80"
            />

            {/* Animated Activity Arc */}
            <motion.circle
              cx={dimensions.box / 2}
              cy={dimensions.box / 2}
              r={radius}
              fill="none"
              stroke={`url(#${gradientId})`}
              strokeWidth={dimensions.stroke}
              strokeLinecap="round"
              strokeDasharray={circumference}
              initial={{ strokeDashoffset: circumference }}
              animate={{ strokeDashoffset: dashOffset }}
              transition={prefersReducedMotion ? { duration: 0.01 } : RING_TRANSITION}
            />
          </motion.svg>

          {/* Center Glyph */}
          <div className="absolute inset-0 flex items-center justify-center">
            <AnimatePresence mode="popLayout" initial={false}>
              {status === "processing" && (
                <motion.span
                  key="processing"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={prefersReducedMotion ? { duration: 0.01 } : RING_TRANSITION}
                  className="text-primary"
                >
                  <Sparkles className={dimensions.icon} />
                </motion.span>
              )}
              {status === "completed" && (
                <motion.span
                  key="completed"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={prefersReducedMotion ? { duration: 0.01 } : RING_TRANSITION}
                  className="text-[#34C759] dark:text-[#30D158]"
                >
                  <Check className={dimensions.icon} strokeWidth={2.5} />
                </motion.span>
              )}
              {status === "failed" && (
                <motion.span
                  key="failed"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={prefersReducedMotion ? { duration: 0.01 } : RING_TRANSITION}
                  className="text-destructive"
                >
                  <AlertCircle className={dimensions.icon} />
                </motion.span>
              )}
              {status === "idle" && (
                <motion.span
                  key="idle"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={prefersReducedMotion ? { duration: 0.01 } : RING_TRANSITION}
                  className="text-muted-foreground"
                >
                  <CircleDot className={dimensions.icon} />
                </motion.span>
              )}
            </AnimatePresence>
          </div>
        </div>

        {(label || sublabel || typeof progress === "number") && (
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <p className="truncate text-[13.5px] font-semibold tracking-[-0.01em] text-foreground">
                {label ?? defaultStatusLabel(status)}
              </p>
              {typeof progress === "number" && (
                <span className="font-mono text-[11.5px] font-medium tabular-nums text-muted-foreground">
                  {Math.round(targetProgress)}%
                </span>
              )}
            </div>
            {sublabel && (
              <p className="mt-0.5 truncate text-[12px] text-muted-foreground">
                {sublabel}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Streaming Tag Pill Reveal */}
      {visibleTags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {visibleTags.map((tag) => {
            const TagElement = onTagClick ? "button" : "span";
            return (
              <TagElement
                key={tag}
                type={onTagClick ? "button" : undefined}
                onClick={onTagClick ? () => onTagClick(tag) : undefined}
                className={cn(
                  "inline-flex items-center rounded-lg border border-border bg-card px-2.5 py-0.5 text-[11.5px] font-medium text-foreground/85 transition-colors duration-150",
                  onTagClick && "cursor-pointer hover:border-primary/40 hover:text-primary",
                )}
              >
                #{tag}
              </TagElement>
            );
          })}
        </div>
      )}
    </div>
  );
}
