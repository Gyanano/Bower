// biome-ignore-all lint/a11y/useSemanticElements: explicit ARIA switch/checkbox roles support custom CSS controls without native styling limits
import type * as React from "react";
import { cn } from "@/lib/utils";

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  disabledReason?: string;
  size?: "sm" | "md";
  ariaLabel?: string;
  className?: string;
}

/**
 * Pure CSS transform Switch (zero Framer Motion layout projection; proper track/thumb sizing).
 */
export function Switch({
  checked,
  onCheckedChange,
  disabled = false,
  disabledReason,
  size = "md",
  ariaLabel,
  className,
}: SwitchProps) {
  const isSm = size === "sm";

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      title={disabled ? disabledReason : undefined}
      onClick={() => {
        if (!disabled) {
          onCheckedChange(!checked);
        }
      }}
      className={cn(
        "relative inline-flex shrink-0 cursor-pointer items-center rounded-full p-0.5 select-none",
        "transition-[background-color,box-shadow] duration-150 outline-none",
        "shadow-[inset_0_1px_2px_rgba(0,0,0,0.2)]",
        "focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]",
        "disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-45",
        isSm ? "h-5 w-9" : "h-6 w-11",
        checked
          ? "bg-[var(--bower-host-success)]"
          : "bg-[var(--bower-host-recess)] ring-1 ring-[var(--bower-host-border-strong)]",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "block rounded-full bg-white shadow-sm ring-1 ring-black/10 transition-transform duration-150",
          isSm ? "size-4" : "size-5",
          checked ? (isSm ? "translate-x-4" : "translate-x-5") : "translate-x-0",
        )}
      />
    </button>
  );
}

export interface CheckboxProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: React.ReactNode;
  description?: React.ReactNode;
  disabled?: boolean;
  className?: string;
}

export function Checkbox({
  checked,
  onCheckedChange,
  label,
  description,
  disabled = false,
  className,
}: CheckboxProps) {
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
        "flex w-full min-w-0 cursor-pointer items-start gap-2.5 rounded-[var(--bower-host-control-radius)] border px-3 py-2 text-left select-none",
        "transition-[background-color,border-color] duration-150 outline-none",
        "focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]",
        "disabled:pointer-events-none disabled:opacity-50",
        checked
          ? "border-[var(--bower-host-accent)] bg-[var(--bower-host-selected-bg)]"
          : "border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] hover:border-[var(--bower-host-border-strong)] hover:bg-[var(--bower-host-surface-hover)]",
        className,
      )}
    >
      <span
        className={cn(
          "mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded-[5px] border transition-[background-color,border-color,color] duration-150",
          checked
            ? "border-[var(--bower-host-accent)] bg-[var(--bower-host-accent)] text-[var(--bower-host-accent-fg)]"
            : "border-[var(--bower-host-border-strong)] bg-[var(--bower-host-well)] text-transparent",
        )}
      >
        <svg viewBox="0 0 14 14" fill="none" aria-hidden="true" className="size-3">
          <path
            d="M3 7.4L5.7 10L11 4.2"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>

      {(label || description) && (
        <span className="min-w-0 flex-1 space-y-0.5">
          {label && (
            <span className="block text-[13px] font-medium leading-snug text-[var(--bower-host-ink)]">
              {label}
            </span>
          )}
          {description && (
            <span className="block text-[11.5px] leading-snug text-[var(--bower-host-ink-2)]">
              {description}
            </span>
          )}
        </span>
      )}
    </button>
  );
}
