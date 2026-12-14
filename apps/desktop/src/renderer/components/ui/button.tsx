import * as React from "react";
import { cn } from "@/lib/utils";

export type ButtonVariant = "primary" | "soft" | "ghost" | "icon" | "dangerSoft";
export type ButtonSize = "xs" | "sm" | "md" | "lg";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  selected?: boolean;
  disabledReason?: string;
}

const HEIGHT_BY_SIZE: Record<ButtonSize, string> = {
  xs: "h-7 px-2.5 text-[12px] rounded-[7px]",
  sm: "h-8 px-3 text-[12.5px] rounded-[8px]",
  md: "h-9 px-3.5 text-[13px] rounded-[8px]",
  lg: "h-9 px-4 text-[13.5px] rounded-[9px]",
};

const ICON_SIZE_BY_SIZE: Record<ButtonSize, string> = {
  xs: "size-7 p-0 rounded-[7px]",
  sm: "size-8 p-0 rounded-[8px]",
  md: "size-9 p-0 rounded-[8px]",
  lg: "size-9 p-0 rounded-[9px]",
};

const VARIANT_STYLES: Record<ButtonVariant, string> = {
  primary:
    "bg-[var(--bower-host-accent)] text-[var(--bower-host-accent-fg)] border-transparent shadow-[var(--bower-host-card-shadow)] hover:bg-[var(--bower-host-accent-hover)] active:bg-[var(--bower-host-accent-active)]",
  soft: "bg-[var(--bower-host-surface)] text-[var(--bower-host-ink)] border-[var(--bower-host-border-strong)] shadow-[var(--bower-host-inner-highlight),0_1px_1px_rgba(26,28,27,0.03)] hover:bg-[var(--bower-host-surface-hover)] hover:border-[var(--bower-host-ink-3)] active:bg-[var(--bower-host-recess)]",
  ghost:
    "bg-transparent text-[var(--bower-host-ink-2)] border-transparent hover:bg-[var(--bower-host-accent-soft)]/70 hover:text-[var(--bower-host-ink)] active:bg-[var(--bower-host-recess)]",
  icon: "bg-transparent text-[var(--bower-host-ink-2)] border-transparent hover:bg-[var(--bower-host-accent-soft)]/70 hover:text-[var(--bower-host-ink)] active:bg-[var(--bower-host-recess)]",
  dangerSoft:
    "bg-[var(--bower-host-danger-soft)] text-[var(--bower-host-danger)] border-transparent hover:bg-[var(--bower-host-danger)] hover:text-[var(--bower-host-danger-fg)] active:bg-[var(--bower-host-danger-hover)] active:text-[var(--bower-host-danger-fg)]",
};

const SELECTED_STYLES: Record<ButtonVariant, string> = {
  primary:
    "ring-2 ring-[var(--bower-host-accent)] ring-offset-2 ring-offset-[var(--bower-host-canvas)]",
  soft: "bg-[var(--bower-host-selected-bg)] text-[var(--bower-host-selected-ink)] border-transparent shadow-[var(--bower-host-selected-ring)]",
  ghost:
    "bg-[var(--bower-host-selected-bg)] text-[var(--bower-host-selected-ink)] shadow-[var(--bower-host-selected-ring)]",
  icon: "bg-[var(--bower-host-selected-bg)] text-[var(--bower-host-selected-ink)] shadow-[var(--bower-host-selected-ring)]",
  dangerSoft: "bg-[var(--bower-host-danger)] text-[var(--bower-host-danger-fg)]",
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "soft",
    size = "sm",
    loading = false,
    selected = false,
    disabled = false,
    disabledReason,
    type = "button",
    title,
    className,
    children,
    ...rest
  },
  ref,
) {
  const isDisabled = disabled || loading;
  const resolvedTitle = isDisabled && disabledReason ? disabledReason : title;

  return (
    <button
      ref={ref}
      type={type}
      disabled={isDisabled}
      title={resolvedTitle}
      aria-busy={loading || undefined}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 border font-medium whitespace-nowrap select-none",
        "transition-[background-color,color,border-color,box-shadow,transform] duration-150",
        "active:translate-y-[0.5px] active:scale-[0.985]",
        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]",
        "disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-45",
        variant === "icon" ? ICON_SIZE_BY_SIZE[size] : HEIGHT_BY_SIZE[size],
        VARIANT_STYLES[variant],
        selected && SELECTED_STYLES[variant],
        className,
      )}
      {...rest}
    >
      {loading && (
        <span
          aria-hidden="true"
          className="inline-block size-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent"
        />
      )}
      {children}
    </button>
  );
});
