"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Check, ChevronDown } from "lucide-react";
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

const POPOVER_SPRING = {
  type: "spring",
  stiffness: 520,
  damping: 34,
} as const;

interface MenuPosition {
  top: number;
  left: number;
  width: number;
  openUpward: boolean;
}

export function SmoothSelect<T extends string = string>({
  value,
  onValueChange,
  options,
  placeholder = "Select…",
  disabled = false,
  size = "md",
  className,
  ariaLabel = "Select option",
}: SmoothSelectProps<T>) {
  const prefersReducedMotion = useReducedMotion();
  const [open, setOpen] = React.useState(false);
  const [mounted, setMounted] = React.useState(false);
  const [highlightedIndex, setHighlightedIndex] = React.useState(0);
  const [menuPos, setMenuPos] = React.useState<MenuPosition | null>(null);

  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const menuRef = React.useRef<HTMLDivElement | null>(null);
  const listboxId = React.useId();

  const selectedIndex = React.useMemo(
    () => options.findIndex((option) => option.value === value),
    [options, value],
  );
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : null;

  React.useEffect(() => {
    setMounted(true);
  }, []);

  const updateMenuPosition = React.useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const estimatedHeight = Math.min(options.length * 44 + 12, 268);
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
  }, [options.length]);

  React.useEffect(() => {
    if (!open) return;

    setHighlightedIndex(selectedIndex >= 0 ? selectedIndex : 0);
    updateMenuPosition();

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        if (options.length > 0) {
          setHighlightedIndex((prev) => (prev + 1) % options.length);
        }
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        if (options.length > 0) {
          setHighlightedIndex((prev) => (prev - 1 + options.length) % options.length);
        }
      } else if (event.key === "Home") {
        event.preventDefault();
        setHighlightedIndex(0);
      } else if (event.key === "End") {
        event.preventDefault();
        if (options.length > 0) {
          setHighlightedIndex(options.length - 1);
        }
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        const option = options[highlightedIndex];
        if (option) {
          onValueChange(option.value);
          setOpen(false);
          triggerRef.current?.focus();
        }
      } else if (event.key === "Tab") {
        setOpen(false);
      }
    };

    const handleReposition = () => updateMenuPosition();

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", handleReposition);
    window.addEventListener("scroll", handleReposition, true);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", handleReposition);
      window.removeEventListener("scroll", handleReposition, true);
    };
  }, [highlightedIndex, onValueChange, open, options, selectedIndex, updateMenuPosition]);

  const handleTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setOpen(true);
    }
  };

  const menuContent = (
    <AnimatePresence>
      {open && menuPos && (
        <motion.div
          ref={menuRef}
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          initial={
            prefersReducedMotion
              ? { opacity: 0 }
              : {
                  opacity: 0,
                  y: menuPos.openUpward ? 4 : -4,
                  scale: 0.98,
                }
          }
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={
            prefersReducedMotion
              ? { opacity: 0 }
              : {
                  opacity: 0,
                  y: menuPos.openUpward ? 4 : -4,
                  scale: 0.98,
                }
          }
          transition={prefersReducedMotion ? { duration: 0.01 } : POPOVER_SPRING}
          style={{
            position: "fixed",
            top: menuPos.openUpward ? undefined : menuPos.top,
            bottom: menuPos.openUpward ? window.innerHeight - menuPos.top : undefined,
            left: menuPos.left,
            width: menuPos.width,
            transformOrigin: menuPos.openUpward ? "bottom center" : "top center",
          }}
          className="z-50 max-h-64 overflow-y-auto rounded-xl border border-border-strong bg-popover p-1 text-popover-foreground shadow-xl"
        >
          {options.map((option, index) => {
            const isSelected = option.value === value;
            const isHighlighted = index === highlightedIndex;
            return (
              <button
                key={`${option.value}-${index}`}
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
                  "flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors duration-100 outline-none",
                  isHighlighted ? "bg-accent text-accent-foreground" : "text-popover-foreground",
                )}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  {option.icon && (
                    <span className="flex shrink-0 items-center justify-center text-muted-foreground">
                      {option.icon}
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={cn(
                          "truncate text-[13px]",
                          isSelected ? "font-semibold text-foreground" : "font-medium",
                        )}
                      >
                        {option.label}
                      </span>
                      {option.badge && (
                        <span className="shrink-0 rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground">
                          {option.badge}
                        </span>
                      )}
                    </div>
                    {option.description && (
                      <p className="truncate text-[11px] text-muted-foreground">
                        {option.description}
                      </p>
                    )}
                  </div>
                </div>

                <Check
                  className={cn(
                    "size-4 shrink-0 text-primary transition-opacity duration-100",
                    isSelected ? "opacity-100" : "opacity-0",
                  )}
                  strokeWidth={2.3}
                />
              </button>
            );
          })}
        </motion.div>
      )}
    </AnimatePresence>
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
          "smooth-well flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-lg border border-input px-3 text-left transition-[border-color,box-shadow,background-color] duration-150 outline-none select-none",
          "hover:border-border-strong focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/45",
          "disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50",
          size === "sm" ? "h-8 text-[12.5px]" : "h-9 text-[13px]",
        )}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {selectedOption?.icon && (
            <span className="flex shrink-0 items-center justify-center text-muted-foreground">
              {selectedOption.icon}
            </span>
          )}
          <span
            className={cn(
              "truncate font-medium",
              selectedOption ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {selectedOption ? selectedOption.label : placeholder}
          </span>
          {selectedOption?.badge && (
            <span className="hidden shrink-0 rounded-md border border-border bg-card px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground sm:inline-flex">
              {selectedOption.badge}
            </span>
          )}
        </span>

        <ChevronDown
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform duration-150",
            open && "rotate-180 text-foreground",
          )}
        />
      </button>

      {mounted && createPortal(menuContent, document.body)}
    </div>
  );
}
