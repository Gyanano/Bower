// biome-ignore-all lint/a11y/useSemanticElements: explicit ARIA roles keep the animated switch and checkbox visuals intact
import { motion, useReducedMotion } from "motion/react";
import type * as React from "react";
import { cn } from "@/lib/utils";

export interface SmoothSwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
}

export interface SmoothCheckboxProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: React.ReactNode;
  description?: React.ReactNode;
  disabled?: boolean;
  className?: string;
}

const SWITCH_SPRING = {
  type: "spring",
  stiffness: 560,
  damping: 34,
} as const;

export function SmoothSwitch({
  checked,
  onCheckedChange,
  disabled = false,
  ariaLabel,
  className,
}: SmoothSwitchProps) {
  const prefersReducedMotion = useReducedMotion();

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => {
        if (!disabled) {
          onCheckedChange(!checked);
        }
      }}
      className={cn(
        "relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors duration-150 outline-none select-none",
        "shadow-[inset_0_1px_2px_rgba(0,0,0,0.18)] focus-visible:apple-ring disabled:pointer-events-none disabled:opacity-45",
        checked
          ? "justify-end bg-[#34C759] dark:bg-[#30D158]"
          : "justify-start bg-muted-foreground/28 dark:bg-white/16",
        className,
      )}
    >
      <motion.span
        layout
        transition={prefersReducedMotion ? { duration: 0.01 } : SWITCH_SPRING}
        className="block size-5 rounded-full bg-white shadow-sm ring-1 ring-black/6"
      />
    </button>
  );
}

export function SmoothCheckbox({
  checked,
  onCheckedChange,
  label,
  description,
  disabled = false,
  className,
}: SmoothCheckboxProps) {
  const prefersReducedMotion = useReducedMotion();

  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => {
        if (!disabled) {
          onCheckedChange(!checked);
        }
      }}
      className={cn(
        "flex w-full min-w-0 cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors duration-150 outline-none select-none",
        "focus-visible:apple-ring disabled:pointer-events-none disabled:opacity-50",
        checked
          ? "border-primary/35 bg-primary/6"
          : "border-border bg-surface/70 hover:border-border-strong hover:bg-accent/50",
        className,
      )}
    >
      <span
        className={cn(
          "mt-0.5 flex size-4.5 shrink-0 items-center justify-center rounded-md border transition-colors duration-150",
          checked
            ? "border-primary bg-primary text-primary-foreground shadow-xs"
            : "smooth-well border-input text-transparent",
        )}
      >
        <svg viewBox="0 0 14 14" fill="none" aria-hidden="true" className="size-3">
          <motion.path
            d="M3 7.4L5.7 10L11 4.2"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            initial={false}
            animate={{
              pathLength: checked ? 1 : 0,
              opacity: checked ? 1 : 0,
            }}
            transition={
              prefersReducedMotion
                ? { duration: 0.01 }
                : { duration: 0.16, ease: [0.22, 1, 0.36, 1] }
            }
          />
        </svg>
      </span>

      {(label || description) && (
        <span className="min-w-0 flex-1 space-y-0.5">
          {label && (
            <span className="block text-[13px] font-medium leading-snug text-foreground">
              {label}
            </span>
          )}
          {description && (
            <span className="block text-[11.5px] leading-snug text-muted-foreground">
              {description}
            </span>
          )}
        </span>
      )}
    </button>
  );
}
