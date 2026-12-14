import * as React from "react";
import { cn } from "@/lib/utils";

export interface PillProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  selected?: boolean;
  count?: number;
}

export const Pill = React.forwardRef<HTMLButtonElement, PillProps>(function Pill(
  { selected = false, count, type = "button", className, children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-pressed={selected}
      className={cn(
        "inline-flex h-6 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-[6px] border px-2 text-[11.5px] font-medium whitespace-nowrap select-none",
        "transition-[background-color,color,border-color,box-shadow,transform] duration-150",
        "active:translate-y-[0.5px] active:scale-[0.97]",
        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]",
        "disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-45",
        selected
          ? "border-transparent bg-[var(--bower-host-selected-bg)] text-[var(--bower-host-selected-ink)] shadow-[var(--bower-host-selected-ring)]"
          : "border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] text-[var(--bower-host-ink-2)] hover:border-[var(--bower-host-border-strong)] hover:bg-[var(--bower-host-surface-hover)] hover:text-[var(--bower-host-ink)]",
        className,
      )}
      {...rest}
    >
      {children}
      {count !== undefined && (
        <span className="font-mono text-[11px] tabular-nums opacity-75">{count}</span>
      )}
    </button>
  );
});
