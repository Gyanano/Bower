import { Check, ChevronDown } from "lucide-react";
import * as React from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

export interface SmoothSelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  badge?: string;
  icon?: React.ReactNode;
}

export interface SmoothSelectProps<T extends string = string> {
  value: T;
  onValueChange: (value: T) => void;
  options: ReadonlyArray<SmoothSelectOption<T>>;
  placeholder?: string;
  disabled?: boolean;
  size?: "sm" | "md";
  className?: string;
  ariaLabel?: string;
}

interface MenuPosition {
  top: number;
  left: number;
  width: number;
  openUpward: boolean;
}

/**
 * Accessible portal select without listener churn on hover (P1-8): global listeners
 * mount once when `open` transitions to true and read latest options/highlight from refs.
 */
export function SmoothSelect<T extends string = string>({
  value,
  onValueChange,
  options,
  placeholder = "选择…",
  disabled = false,
  size = "sm",
  className,
  ariaLabel = "Select option",
}: SmoothSelectProps<T>) {
  const [open, setOpen] = React.useState(false);
  const [mounted, setMounted] = React.useState(false);
  const [highlightedIndex, setHighlightedIndex] = React.useState(0);
  const [menuPos, setMenuPos] = React.useState<MenuPosition | null>(null);

  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const menuRef = React.useRef<HTMLDivElement | null>(null);
  const highlightedIndexRef = React.useRef(highlightedIndex);
  const optionsRef = React.useRef(options);
  const onValueChangeRef = React.useRef(onValueChange);
  const rafRef = React.useRef<number | null>(null);
  const listboxId = React.useId();

  highlightedIndexRef.current = highlightedIndex;
  optionsRef.current = options;
  onValueChangeRef.current = onValueChange;

  const selectedIndex = React.useMemo(
    () => options.findIndex((option) => option.value === value),
    [options, value],
  );
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : null;
  const selectedIndexRef = React.useRef(selectedIndex);
  selectedIndexRef.current = selectedIndex;

  React.useEffect(() => {
    setMounted(true);
  }, []);

  const updateMenuPosition = React.useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const estimatedHeight = Math.min(optionsRef.current.length * 40 + 12, 260);
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUpward = spaceBelow < estimatedHeight && rect.top > spaceBelow;
    const maxWidth = window.innerWidth - 16;
    const width = Math.min(Math.max(rect.width, 160), maxWidth);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));

    setMenuPos({
      top: openUpward ? rect.top - 6 : rect.bottom + 6,
      left,
      width,
      openUpward,
    });
  }, []);

  React.useEffect(() => {
    if (!open) return;

    setHighlightedIndex(Math.max(selectedIndexRef.current, 0));
    updateMenuPosition();

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      const opts = optionsRef.current;
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        if (opts.length > 0) {
          setHighlightedIndex((prev) => (prev + 1) % opts.length);
        }
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        if (opts.length > 0) {
          setHighlightedIndex((prev) => (prev - 1 + opts.length) % opts.length);
        }
      } else if (event.key === "Home") {
        event.preventDefault();
        setHighlightedIndex(0);
      } else if (event.key === "End") {
        event.preventDefault();
        if (opts.length > 0) {
          setHighlightedIndex(opts.length - 1);
        }
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        const option = opts[highlightedIndexRef.current];
        if (option) {
          onValueChangeRef.current(option.value);
          setOpen(false);
          triggerRef.current?.focus();
        }
      } else if (event.key === "Tab") {
        setOpen(false);
      }
    };

    const handleReposition = () => {
      if (rafRef.current !== null) return;
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        updateMenuPosition();
      });
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", handleReposition);
    window.addEventListener("scroll", handleReposition, true);

    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", handleReposition);
      window.removeEventListener("scroll", handleReposition, true);
    };
  }, [open, updateMenuPosition]);

  const handleTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setOpen(true);
    }
  };

  const menuContent = open && menuPos && (
    <div
      ref={menuRef}
      id={listboxId}
      role="listbox"
      aria-label={ariaLabel}
      style={{
        position: "fixed",
        top: menuPos.openUpward ? undefined : menuPos.top,
        bottom: menuPos.openUpward ? window.innerHeight - menuPos.top : undefined,
        left: menuPos.left,
        width: menuPos.width,
      }}
      className="z-[80] max-h-64 overflow-y-auto rounded-[10px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] p-1 text-[var(--bower-host-ink)] shadow-[var(--bower-host-elevated-shadow)]"
    >
      {options.map((option, index) => {
        const isSelected = option.value === value;
        const isHighlighted = index === highlightedIndex;
        return (
          <button
            key={option.value}
            type="button"
            role="option"
            aria-selected={isSelected}
            onMouseEnter={() => setHighlightedIndex(index)}
            onClick={() => {
              onValueChange(option.value);
              setOpen(false);
              triggerRef.current?.focus();
            }}
            className={cn(
              "flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-[7px] px-2.5 py-2 text-left transition-colors duration-100 outline-none",
              isSelected
                ? "bg-[var(--bower-host-selected-bg)] text-[var(--bower-host-selected-ink)]"
                : isHighlighted
                  ? "bg-[var(--bower-host-well)] text-[var(--bower-host-ink)]"
                  : "text-[var(--bower-host-ink-2)]",
            )}
          >
            <div className="flex min-w-0 flex-1 items-center gap-2">
              {option.icon && (
                <span className="flex shrink-0 items-center justify-center text-[var(--bower-host-ink-3)]">
                  {option.icon}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-[13px] font-medium">{option.label}</span>
                  {option.badge && (
                    <span className="shrink-0 rounded-[4px] bg-[var(--bower-host-recess)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--bower-host-ink-3)]">
                      {option.badge}
                    </span>
                  )}
                </div>
                {option.description && (
                  <p className="truncate text-[11.5px] text-[var(--bower-host-ink-3)]">
                    {option.description}
                  </p>
                )}
              </div>
            </div>

            <Check
              className={cn(
                "size-4 shrink-0 text-[var(--bower-host-accent)] transition-opacity duration-100",
                isSelected ? "opacity-100" : "opacity-0",
              )}
              strokeWidth={2.3}
            />
          </button>
        );
      })}
    </div>
  );

  return (
    <div className={cn("relative min-w-0", className)}>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={listboxId}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => {
          if (!disabled) {
            setOpen((prev) => !prev);
          }
        }}
        onKeyDown={handleTriggerKeyDown}
        className={cn(
          "flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-[var(--bower-host-control-radius)] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-3 text-left transition-[border-color,box-shadow,background-color] duration-150 outline-none select-none",
          "hover:bg-[var(--bower-host-surface-hover)] focus-visible:border-[var(--bower-host-accent)] focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]",
          "disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50",
          size === "sm" ? "h-8 text-[12.5px]" : "h-9 text-[13px]",
        )}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {selectedOption?.icon && (
            <span className="flex shrink-0 items-center justify-center text-[var(--bower-host-ink-3)]">
              {selectedOption.icon}
            </span>
          )}
          <span
            className={cn(
              "truncate font-medium",
              selectedOption ? "text-[var(--bower-host-ink)]" : "text-[var(--bower-host-ink-3)]",
            )}
          >
            {selectedOption ? selectedOption.label : placeholder}
          </span>
          {selectedOption?.badge && (
            <span className="hidden shrink-0 rounded-[4px] bg-[var(--bower-host-recess)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--bower-host-ink-2)] sm:inline-flex">
              {selectedOption.badge}
            </span>
          )}
        </span>

        <ChevronDown
          className={cn(
            "size-4 shrink-0 text-[var(--bower-host-ink-3)] transition-transform duration-150",
            open && "rotate-180 text-[var(--bower-host-ink)]",
          )}
        />
      </button>

      {mounted && createPortal(menuContent, document.body)}
    </div>
  );
}
