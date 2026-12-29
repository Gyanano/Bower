import * as React from "react";
import { useOverlayLayer } from "@/lib/overlay-stack";
import { cn } from "@/lib/utils";

export interface PopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: React.ReactNode;
  align?: "left" | "right";
  className?: string;
  menuClassName?: string;
  ariaLabel?: string;
  children: React.ReactNode;
}

export function Popover({
  open,
  onOpenChange,
  trigger,
  align = "left",
  className,
  menuClassName,
  ariaLabel,
  children,
}: PopoverProps) {
  const wrapRef = React.useRef<HTMLDivElement | null>(null);
  const openRef = React.useRef(open);
  openRef.current = open;
  const overlayId = React.useId();
  useOverlayLayer(open, `bower-popover-${overlayId}`, () => onOpenChange(false));

  React.useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (wrapRef.current?.contains(target)) {
        return;
      }
      onOpenChange(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onOpenChange(false);
        const firstFocusable = wrapRef.current?.querySelector<HTMLElement>("button, [tabindex]");
        firstFocusable?.focus();
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [onOpenChange, open]);

  return (
    <div ref={wrapRef} className={cn("relative inline-block", className)}>
      {trigger}
      {open && (
        <div
          role="dialog"
          aria-modal="false"
          aria-label={ariaLabel}
          className={cn(
            "absolute top-[calc(100%+6px)] z-50 min-w-[216px] rounded-[10px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] p-1.5 text-[var(--bower-host-ink)] shadow-[var(--bower-host-elevated-shadow)]",
            align === "right" ? "right-0" : "left-0",
            menuClassName,
          )}
        >
          {children}
        </div>
      )}
    </div>
  );
}
