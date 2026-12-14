import * as React from "react";
import { cn } from "@/lib/utils";

export interface InputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "size"> {
  inputSize?: "sm" | "md";
  invalid?: boolean;
  errorMessage?: string | null;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(function Input(
  { inputSize = "md", invalid = false, errorMessage, className, ...rest },
  ref,
) {
  const hasError = invalid || Boolean(errorMessage);
  return (
    <div className="min-w-0 space-y-1">
      <input
        ref={ref}
        aria-invalid={hasError || undefined}
        className={cn(
          "w-full min-w-0 rounded-[var(--bower-host-control-radius)] border bg-[var(--bower-host-surface)] px-3 text-[var(--bower-host-ink)] outline-none",
          "placeholder:text-[var(--bower-host-ink-3)]",
          "transition-[border-color,box-shadow,background-color] duration-150",
          "disabled:cursor-not-allowed disabled:opacity-50",
          inputSize === "sm" ? "h-8 text-[12.5px]" : "h-9 text-[13px]",
          hasError
            ? "border-[var(--bower-host-danger)] focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-danger)]/25"
            : "border-[var(--bower-host-border-strong)] focus-visible:border-[var(--bower-host-accent)] focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]",
          className,
        )}
        {...rest}
      />
      {errorMessage && (
        <p role="alert" className="text-[11.5px] font-medium text-[var(--bower-host-danger)]">
          {errorMessage}
        </p>
      )}
    </div>
  );
});

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
  errorMessage?: string | null;
}

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { invalid = false, errorMessage, className, ...rest },
  ref,
) {
  const hasError = invalid || Boolean(errorMessage);
  return (
    <div className="min-w-0 space-y-1">
      <textarea
        ref={ref}
        aria-invalid={hasError || undefined}
        className={cn(
          "w-full min-w-0 rounded-[var(--bower-host-control-radius)] border bg-[var(--bower-host-surface)] px-3 py-2 text-[13px] leading-relaxed text-[var(--bower-host-ink)] outline-none",
          "placeholder:text-[var(--bower-host-ink-3)]",
          "transition-[border-color,box-shadow,background-color] duration-150",
          "disabled:cursor-not-allowed disabled:opacity-50",
          hasError
            ? "border-[var(--bower-host-danger)] focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-danger)]/25"
            : "border-[var(--bower-host-border-strong)] focus-visible:border-[var(--bower-host-accent)] focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]",
          className,
        )}
        {...rest}
      />
      {errorMessage && (
        <p role="alert" className="text-[11.5px] font-medium text-[var(--bower-host-danger)]">
          {errorMessage}
        </p>
      )}
    </div>
  );
});
