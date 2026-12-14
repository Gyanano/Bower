import { AlertCircle, Check, CircleDot, Sparkles } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import * as React from "react";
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
  rainbowActive?: boolean;
}

const SIZE_MAP: Record<
  NonNullable<AiStatusRingProps["size"]>,
  { box: number; stroke: number; icon: string }
> = {
  sm: { box: 42, stroke: 4, icon: "size-3.5" },
  md: { box: 60, stroke: 5, icon: "size-4.5" },
  lg: { box: 84, stroke: 6, icon: "size-6" },
};

function defaultStatusLabel(status: AiAnalysisStatus): string {
  switch (status) {
    case "idle":
      return "等待按需分析";
    case "processing":
      return "正在解析视觉特征…";
    case "completed":
      return "分析已完成";
    case "failed":
      return "分析需要重试";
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
  rainbowActive = false,
}: AiStatusRingProps) {
  const prefersReducedMotion = useReducedMotion();
  const dimensions = SIZE_MAP[size];
  const radius = (dimensions.box - dimensions.stroke) / 2;
  const circumference = 2 * Math.PI * radius;

  // Idle MUST show 0% static (never fake 72% completion).
  const targetProgress = React.useMemo(() => {
    if (typeof progress === "number") {
      return Math.max(0, Math.min(100, progress));
    }
    switch (status) {
      case "idle":
        return 0;
      case "processing":
        return 32;
      case "completed":
        return 100;
      case "failed":
        return 100;
    }
  }, [progress, status]);

  const dashOffset = circumference * (1 - targetProgress / 100);
  const visibleTags = tags.slice(0, maxTags);

  const ringStrokeColor =
    status === "completed"
      ? "var(--bower-host-success)"
      : status === "failed"
        ? "var(--bower-host-danger)"
        : status === "processing"
          ? "var(--bower-host-accent)"
          : "transparent";

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div className="flex items-center gap-3.5">
        <div
          role="img"
          className={cn(
            "relative flex shrink-0 items-center justify-center rounded-full",
            rainbowActive && status === "processing" && "ai-rainbow-active",
          )}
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
                ? { duration: 2.2, repeat: Infinity, ease: "linear" }
                : { duration: 0.2 }
            }
          >
            <circle
              cx={dimensions.box / 2}
              cy={dimensions.box / 2}
              r={radius}
              fill="none"
              stroke="var(--bower-host-recess)"
              strokeWidth={dimensions.stroke}
            />

            {targetProgress > 0 && (
              <circle
                cx={dimensions.box / 2}
                cy={dimensions.box / 2}
                r={radius}
                fill="none"
                stroke={ringStrokeColor}
                strokeWidth={dimensions.stroke}
                strokeLinecap="round"
                strokeDasharray={circumference}
                strokeDashoffset={dashOffset}
              />
            )}
          </motion.svg>

          <div className="absolute inset-0 flex items-center justify-center">
            {status === "processing" && (
              <Sparkles className={cn(dimensions.icon, "text-[var(--bower-host-accent)]")} />
            )}
            {status === "completed" && (
              <Check
                className={cn(dimensions.icon, "text-[var(--bower-host-success)]")}
                strokeWidth={2.5}
              />
            )}
            {status === "failed" && (
              <AlertCircle className={cn(dimensions.icon, "text-[var(--bower-host-danger)]")} />
            )}
            {status === "idle" && (
              <CircleDot className={cn(dimensions.icon, "text-[var(--bower-host-ink-3)]")} />
            )}
          </div>
        </div>

        {(label || sublabel || typeof progress === "number") && (
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <p className="truncate text-[13px] font-semibold text-[var(--bower-host-ink)]">
                {label ?? defaultStatusLabel(status)}
              </p>
              {typeof progress === "number" && (
                <span className="font-mono text-[11.5px] font-medium tabular-nums text-[var(--bower-host-ink-3)]">
                  {Math.round(targetProgress)}%
                </span>
              )}
            </div>
            {sublabel && (
              <p className="mt-0.5 truncate text-[12px] text-[var(--bower-host-ink-2)]">
                {sublabel}
              </p>
            )}
          </div>
        )}
      </div>

      {visibleTags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {visibleTags.map((tag) =>
            onTagClick ? (
              <button
                key={tag}
                type="button"
                onClick={() => onTagClick(tag)}
                className="inline-flex h-6 cursor-pointer items-center rounded-[6px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-2 text-[11.5px] font-medium text-[var(--bower-host-ink-2)] transition-colors duration-150 hover:border-[var(--bower-host-accent)] hover:text-[var(--bower-host-accent)]"
              >
                #{tag}
              </button>
            ) : (
              <span
                key={tag}
                className="inline-flex h-6 items-center rounded-[6px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-2 text-[11.5px] font-medium text-[var(--bower-host-ink-2)]"
              >
                #{tag}
              </span>
            ),
          )}
        </div>
      )}
    </div>
  );
}
