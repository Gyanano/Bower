import { Check, Cpu, Eye, EyeOff, KeyRound, X } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";

export interface SecretKeyInputProps {
  value: string;
  onChange: (value: string) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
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

export function SecretKeyInput({
  value,
  onChange,
  onFocus,
  onBlur,
  placeholder,
  disabled = false,
  invalid = false,
  hasStoredKey = false,
  storedBadgeLabel = "已保存",
  showLabel = "显示密钥",
  hideLabel = "隐藏密钥",
  clearLabel = "清除",
  onClear,
  ariaLabel,
  className,
}: SecretKeyInputProps) {
  const [visible, setVisible] = React.useState(false);

  return (
    <div
      className={cn(
        "flex h-9 w-full min-w-0 items-center gap-2 rounded-[var(--bower-host-control-radius)] border bg-[var(--bower-host-surface)] px-3 transition-[border-color,box-shadow] duration-150",
        invalid
          ? "border-[var(--bower-host-danger)] focus-within:ring-[3px] focus-within:ring-[var(--bower-host-danger)]/25"
          : "border-[var(--bower-host-border-strong)] focus-within:border-[var(--bower-host-accent)] focus-within:ring-[3px] focus-within:ring-[var(--bower-host-ring)]",
        disabled && "pointer-events-none opacity-50",
        className,
      )}
    >
      <KeyRound className="size-4 shrink-0 text-[var(--bower-host-ink-3)]" strokeWidth={1.8} />

      <input
        type={visible ? "text" : "password"}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onFocus={onFocus}
        onBlur={onBlur}
        placeholder={placeholder}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        autoComplete="off"
        spellCheck={false}
        className="min-w-0 flex-1 bg-transparent font-mono text-[12.5px] text-[var(--bower-host-ink)] outline-none placeholder:font-sans placeholder:text-[var(--bower-host-ink-3)]"
      />

      <div className="flex shrink-0 items-center gap-1.5">
        {hasStoredKey && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-[5px] bg-[var(--bower-host-success-soft)] px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap text-[var(--bower-host-success)]">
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
            className="flex size-6 cursor-pointer items-center justify-center rounded-[5px] text-[var(--bower-host-ink-3)] transition-colors duration-150 hover:bg-[var(--bower-host-well)] hover:text-[var(--bower-host-ink)] focus-visible:outline-none focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]"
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
          className="flex size-6 cursor-pointer items-center justify-center rounded-[5px] text-[var(--bower-host-ink-3)] transition-colors duration-150 hover:bg-[var(--bower-host-well)] hover:text-[var(--bower-host-ink)] focus-visible:outline-none focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]"
        >
          {visible ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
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
  ariaLabel,
  className,
}: ModelPresetInputProps) {
  return (
    <div className={cn("min-w-0 space-y-2", className)}>
      <div
        className={cn(
          "flex h-9 w-full min-w-0 items-center gap-2 rounded-[var(--bower-host-control-radius)] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-3 transition-[border-color,box-shadow] duration-150",
          "focus-within:border-[var(--bower-host-accent)] focus-within:ring-[3px] focus-within:ring-[var(--bower-host-ring)]",
          disabled && "pointer-events-none opacity-50",
        )}
      >
        <Cpu className="size-4 shrink-0 text-[var(--bower-host-accent)]" strokeWidth={1.8} />
        <input
          type="text"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          disabled={disabled}
          aria-label={ariaLabel}
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent font-mono text-[12.5px] text-[var(--bower-host-ink)] outline-none placeholder:font-sans placeholder:text-[var(--bower-host-ink-3)]"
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
                  "inline-flex h-7 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 rounded-[7px] border px-2.5 text-[11.5px] font-medium whitespace-nowrap select-none",
                  "transition-[background-color,color,border-color,box-shadow] duration-150 outline-none",
                  "focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)] disabled:pointer-events-none disabled:opacity-45",
                  isActive
                    ? "border-transparent bg-[var(--bower-host-selected-bg)] text-[var(--bower-host-selected-ink)] shadow-[var(--bower-host-selected-ring)]"
                    : "border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] text-[var(--bower-host-ink-2)] hover:border-[var(--bower-host-border-strong)] hover:text-[var(--bower-host-ink)]",
                )}
              >
                <span className="truncate font-mono">{preset.label}</span>
                {preset.tag && (
                  <span className="shrink-0 rounded-[4px] bg-[var(--bower-host-recess)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--bower-host-ink-3)]">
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
