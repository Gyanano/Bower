// biome-ignore-all lint/a11y/useSemanticElements: explicit ARIA roles keep the migrated control visuals and keyboard semantics intact
import { motion, useReducedMotion } from "motion/react";
import * as React from "react";
import { cn } from "@/lib/utils";

export interface SegmentedControlOption<T extends string = string> {
  value: T;
  label: React.ReactNode;
  icon?: React.ReactNode;
  badge?: React.ReactNode;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string = string> {
  options: ReadonlyArray<SegmentedControlOption<T>>;
  value: T;
  onValueChange: (value: T) => void;
  layoutId?: string;
  size?: "sm" | "md";
  fullWidth?: boolean;
  ariaLabel?: string;
  className?: string;
}

const PILL_SPRING = {
  type: "spring",
  stiffness: 520,
  damping: 36,
} as const;

export function SegmentedControl<T extends string = string>({
  options,
  value,
  onValueChange,
  layoutId,
  size = "md",
  fullWidth = false,
  ariaLabel = "Segmented control",
  className,
}: SegmentedControlProps<T>) {
  const prefersReducedMotion = useReducedMotion();
  const autoId = React.useId();
  const pillLayoutId = layoutId ?? `segmented-pill-${autoId}`;

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn(
        "relative inline-flex items-center rounded-lg border border-black/10 bg-[#E5E5EA]/90 p-1 shadow-[inset_0_1px_2px_rgba(0,0,0,0.06)] select-none dark:border-white/10 dark:bg-[#111114] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.45)]",
        fullWidth && "w-full",
        className,
      )}
    >
      {options.map((option) => {
        const isSelected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={isSelected}
            disabled={option.disabled}
            onClick={() => {
              if (!option.disabled && option.value !== value) {
                onValueChange(option.value);
              }
            }}
            className={cn(
              "relative z-10 inline-flex min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-md tracking-[-0.01em] whitespace-nowrap transition-colors duration-150 outline-none",
              "focus-visible:apple-ring disabled:pointer-events-none disabled:opacity-45",
              fullWidth && "flex-1",
              size === "sm" ? "h-7 px-3 text-[12px]" : "h-8 px-3.5 text-[13px]",
              isSelected
                ? "font-semibold text-foreground"
                : "font-medium text-muted-foreground hover:text-foreground",
            )}
          >
            {isSelected && (
              <motion.span
                layoutId={pillLayoutId}
                transition={prefersReducedMotion ? { duration: 0.01 } : PILL_SPRING}
                className="absolute inset-0 -z-10 rounded-md border border-black/10 bg-white shadow-[0_1px_3px_rgba(0,0,0,0.14),0_1px_1px_rgba(0,0,0,0.06)] dark:border-white/15 dark:bg-[#2C2C32] dark:shadow-[0_1px_4px_rgba(0,0,0,0.5)]"
              />
            )}
            {option.icon && (
              <span className="flex shrink-0 items-center justify-center">{option.icon}</span>
            )}
            <span>{option.label}</span>
            {option.badge !== undefined && (
              <span className="rounded-full bg-primary/10 px-1.5 py-0.2 font-mono text-[10.5px] font-medium tabular-nums text-primary">
                {option.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
