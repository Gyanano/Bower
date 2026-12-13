"use client";

import * as React from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Check, Cpu, Eye, EyeOff, KeyRound, X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SecretKeyInputProps {
  value: string;
  onChange: (value: string) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  placeholder?: string;
  disabled?: boolean;
  hasStoredKey?: boolean;
  storedBadgeLabel?: string;
  showLabel?: string;
  hideLabel?: string;
  clearLabel?: string;
  onClear?: () => void;
  ariaLabel?: string;
  className?: string;
}

export interface ModelPresetOption {
  id: string;
  label: string;
  tag?: string;
}

export interface ModelPresetInputProps {
  value: string;
  onChange: (value: string) => void;
  presets?: ReadonlyArray<ModelPresetOption>;
  placeholder?: string;
  disabled?: boolean;
  layoutId?: string;
  ariaLabel?: string;
  className?: string;
}

const PRESET_SPRING = {
  type: "spring",
  stiffness: 520,
  damping: 36,
} as const;

export function SecretKeyInput({
  value,
  onChange,
  onFocus,
  onBlur,
  placeholder,
  disabled = false,
  hasStoredKey = false,
  storedBadgeLabel = "Stored",
  showLabel = "Show key",
  hideLabel = "Hide key",
  clearLabel = "Clear",
  onClear,
  ariaLabel,
  className,
}: SecretKeyInputProps) {
  const prefersReducedMotion = useReducedMotion();
  const [visible, setVisible] = React.useState(false);

  return (
    <div
      className={cn(
        "smooth-well flex h-9.5 w-full min-w-0 items-center gap-2 rounded-lg border border-input px-3 transition-[border-color,box-shadow] duration-150",
        "focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/45",
        disabled && "pointer-events-none opacity-50",
        className,
      )}
    >
      <KeyRound className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.8} />

      <input
        type={visible ? "text" : "password"}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onFocus={onFocus}
        onBlur={onBlur}
        placeholder={placeholder}
        disabled={disabled}
        aria-label={ariaLabel}
        autoComplete="off"
        spellCheck={false}
        className="min-w-0 flex-1 bg-transparent font-mono text-[13px] text-foreground outline-none placeholder:font-sans placeholder:text-muted-foreground"
      />

      <div className="flex shrink-0 items-center gap-1.5">
        {hasStoredKey && (
          <span className="inline-flex items-center gap-1 rounded-md border border-[#34C759]/30 bg-[#34C759]/12 px-1.5 py-0.5 text-[11px] font-medium text-[#1B8A3B] dark:border-[#30D158]/35 dark:bg-[#30D158]/16 dark:text-[#30D158]">
            <Check className="size-3" strokeWidth={2.4} />
            <span>{storedBadgeLabel}</span>
          </span>
        )}

        {value.length > 0 && onClear && (
          <button
            type="button"
            disabled={disabled}
            onClick={onClear}
            aria-label={clearLabel}
            title={clearLabel}
            className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        )}

        <button
          type="button"
          disabled={disabled}
          onClick={() => setVisible((prev) => !prev)}
          aria-label={visible ? hideLabel : showLabel}
          title={visible ? hideLabel : showLabel}
          className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
        >
          <AnimatePresence mode="popLayout" initial={false}>
            {visible ? (
              <motion.span
                key="hide"
                initial={{ opacity: 0, scale: 0.85 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.85 }}
                transition={prefersReducedMotion ? { duration: 0.01 } : { duration: 0.12 }}
                className="flex items-center justify-center"
              >
                <EyeOff className="size-3.5" />
              </motion.span>
            ) : (
              <motion.span
                key="show"
                initial={{ opacity: 0, scale: 0.85 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.85 }}
                transition={prefersReducedMotion ? { duration: 0.01 } : { duration: 0.12 }}
                className="flex items-center justify-center"
              >
                <Eye className="size-3.5" />
              </motion.span>
            )}
          </AnimatePresence>
        </button>
      </div>
    </div>
  );
}

export function ModelPresetInput({
  value,
  onChange,
  presets = [],
  placeholder,
  disabled = false,
  layoutId,
  ariaLabel,
  className,
}: ModelPresetInputProps) {
  const prefersReducedMotion = useReducedMotion();
  const autoId = React.useId();
  const activeLayoutId = layoutId ?? `model-preset-pill-${autoId}`;

  return (
    <div className={cn("min-w-0 space-y-2", className)}>
      <div
        className={cn(
          "smooth-well flex h-9.5 w-full min-w-0 items-center gap-2 rounded-lg border border-input px-3 transition-[border-color,box-shadow] duration-150",
          "focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/45",
          disabled && "pointer-events-none opacity-50",
        )}
      >
        <Cpu className="size-4 shrink-0 text-primary" strokeWidth={1.8} />
        <input
          type="text"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          disabled={disabled}
          aria-label={ariaLabel}
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent font-mono text-[13px] text-foreground outline-none placeholder:font-sans placeholder:text-muted-foreground"
        />
      </div>

      {presets.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {presets.map((preset) => {
            const isActive = value.trim() === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                onClick={() => onChange(preset.id)}
                className={cn(
                  "relative z-10 inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors duration-150 outline-none select-none",
                  "focus-visible:apple-ring disabled:pointer-events-none disabled:opacity-45",
                  isActive
                    ? "border-transparent text-foreground"
                    : "border-border/70 bg-surface/80 text-muted-foreground hover:border-border-strong hover:text-foreground",
                )}
              >
                {isActive && (
                  <motion.span
                    layoutId={activeLayoutId}
                    transition={prefersReducedMotion ? { duration: 0.01 } : PRESET_SPRING}
                    className="absolute inset-0 -z-10 rounded-lg border border-border bg-card shadow-xs"
                  />
                )}
                <span className="truncate font-mono">{preset.label}</span>
                {preset.tag && (
                  <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.2 text-[10px] font-medium text-muted-foreground">
                    {preset.tag}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
