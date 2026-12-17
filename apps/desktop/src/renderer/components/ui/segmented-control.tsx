// biome-ignore-all lint/a11y/useSemanticElements: explicit radiogroup/radio roles maintain accessible segmented choice semantics
import type * as React from "react";
import { cn } from "@/lib/utils";

export interface SegmentedControlOption<T extends string = string> {
  value: T;
  label: React.ReactNode;
  icon?: React.ReactNode;
  badge?: React.ReactNode;
  disabled?: boolean;
  disabledReason?: string;
}

export interface SegmentedControlProps<T extends string = string> {
  options: ReadonlyArray<SegmentedControlOption<T>>;
  value: T;
  onValueChange: (value: T) => void;
  size?: "xs" | "sm" | "md";
  fullWidth?: boolean;
  ariaLabel?: string;
  className?: string;
}

/**
 * Recessed equal-grid segmented control (Direction C tactile groove, zero layoutId, zero font-weight shift).
 */
export function SegmentedControl<T extends string = string>({
  options,
  value,
  onValueChange,
  size = "sm",
  fullWidth = false,
  ariaLabel = "Segmented control",
  className,
}: SegmentedControlProps<T>) {
  const cols = Math.max(options.length, 1);

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
      className={cn(
        "grid items-center gap-0.5 rounded-[var(--bower-host-track-radius)] border border-[var(--bower-host-border)] bg-[var(--bower-host-recess)] p-[3px] shadow-[inset_0_1px_2px_rgba(0,0,0,0.22)] select-none",
        size === "xs" ? "h-6" : size === "sm" ? "h-8" : "h-9",
        fullWidth ? "w-full" : "inline-grid",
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
            title={option.disabled ? option.disabledReason : undefined}
            onClick={() => {
              if (!option.disabled && option.value !== value) {
                onValueChange(option.value);
              }
            }}
            className={cn(
              "inline-flex min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-[calc(var(--bower-host-track-radius)-3px)] font-medium whitespace-nowrap outline-none",
              "px-1.5",
              "transition-[background-color,color,box-shadow,transform] duration-150",
              "active:scale-[0.97] focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]",
              "disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-40",
              size === "xs"
                ? "h-[18px] text-[11px]"
                : size === "sm"
                  ? "h-[26px] text-[11.5px]"
                  : "h-[30px] text-[12.5px]",
              isSelected
                ? "bg-[var(--bower-host-surface)] text-[var(--bower-host-selected-ink)] shadow-[var(--bower-host-pill-shadow)] dark:bg-[var(--bn-box)] dark:text-white dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1px_4px_rgba(0,0,0,0.45)]"
                : "bg-transparent text-[var(--bower-host-ink-2)] hover:text-[var(--bower-host-ink)]",
            )}
          >
            {option.icon && (
              <span className="flex shrink-0 items-center justify-center">{option.icon}</span>
            )}
            <span className="whitespace-nowrap">{option.label}</span>
            {option.badge !== undefined && (
              <span className="shrink-0 rounded-[5px] bg-[var(--bower-host-accent-soft)] px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[var(--bower-host-accent-soft-ink)]">
                {option.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
