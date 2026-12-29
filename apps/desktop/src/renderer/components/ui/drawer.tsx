import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import * as React from "react";
import { useOverlayLayer } from "@/lib/overlay-stack";
import { cn } from "@/lib/utils";
import { Button } from "./button";

export interface DrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  headerBadge?: React.ReactNode;
  headerActions?: React.ReactNode;
  footer?: React.ReactNode;
  side?: "right" | "center";
  size?: "sm" | "md" | "lg";
  ariaLabel?: string;
  closeLabel?: string;
  className?: string;
  bodyClassName?: string;
  descriptionClassName?: string;
  modal?: boolean;
  children: React.ReactNode;
}

const WIDTH_BY_SIZE: Record<NonNullable<DrawerProps["size"]>, string> = {
  sm: "w-[400px] max-w-[calc(100vw-20px)]",
  md: "w-[500px] max-w-[calc(100vw-20px)]",
  lg: "w-[740px] max-w-[calc(100vw-24px)]",
};

const CENTER_WIDTH_BY_SIZE: Record<NonNullable<DrawerProps["size"]>, string> = {
  sm: "w-[400px] max-w-[calc(100vw-24px)]",
  md: "w-[460px] max-w-[calc(100vw-24px)]",
  lg: "w-[680px] max-w-[calc(100vw-24px)]",
};

export function Drawer({
  open,
  onOpenChange,
  title,
  description,
  headerBadge,
  headerActions,
  footer,
  side = "right",
  size = "md",
  ariaLabel,
  closeLabel = "关闭",
  className,
  bodyClassName,
  descriptionClassName,
  modal = true,
  children,
}: DrawerProps) {
  const overlayId = React.useId();
  useOverlayLayer(open, `bower-drawer-${overlayId}`, () => onOpenChange(false));
  if (!open) {
    return null;
  }

  const content = (
    <>
      {modal && (
        <Dialog.Overlay
          forceMount
          data-bower-drawer="overlay"
          className="fixed inset-0 z-50 bg-black/32 dark:bg-black/62"
        />
      )}
      <Dialog.Content
        forceMount
        data-bower-drawer="content"
        aria-modal={modal ? "true" : undefined}
        aria-label={ariaLabel}
        onInteractOutside={(event) => {
          if (!modal) {
            event.preventDefault();
          }
        }}
        className={cn(
          "fixed z-50 flex flex-col overflow-hidden border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-canvas)] text-[var(--bower-host-ink)] shadow-[var(--bower-host-elevated-shadow)] outline-none",
          side === "right"
            ? cn("top-2.5 right-2.5 bottom-2.5 rounded-[12px]", WIDTH_BY_SIZE[size])
            : cn(
                "top-1/2 left-1/2 max-h-[88vh] -translate-x-1/2 -translate-y-1/2 rounded-[14px]",
                CENTER_WIDTH_BY_SIZE[size],
              ),
          className,
        )}
      >
        <div
          data-bower-drawer="header"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--bower-host-border)] bg-[var(--bower-host-topbar)] px-5 py-3.5"
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <Dialog.Title className="display-voice truncate text-[16px] text-[var(--bower-host-ink)]">
                {title}
              </Dialog.Title>
              {headerBadge}
            </div>
            {description ? (
              <Dialog.Description
                className={cn(
                  "mt-0.5 text-[12px] text-[var(--bower-host-ink-2)]",
                  descriptionClassName ?? "truncate",
                )}
              >
                {description}
              </Dialog.Description>
            ) : (
              <Dialog.Description className="sr-only">
                {ariaLabel ?? (typeof title === "string" ? title : "面板")}
              </Dialog.Description>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {headerActions}
            <Dialog.Close asChild>
              <Button variant="icon" size="sm" aria-label={closeLabel} title={closeLabel}>
                <X className="size-4" />
              </Button>
            </Dialog.Close>
          </div>
        </div>

        <div
          data-bower-drawer="body"
          className={cn("min-h-0 flex-1 overflow-y-auto px-5 py-4", bodyClassName)}
        >
          {children}
        </div>

        {footer && (
          <div
            data-bower-drawer="footer"
            className="flex shrink-0 items-center justify-between gap-2.5 border-t border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-5 py-3"
          >
            {footer}
          </div>
        )}
      </Dialog.Content>
    </>
  );

  return (
    <Dialog.Root open={open} modal={modal} onOpenChange={onOpenChange}>
      {typeof document !== "undefined" ? <Dialog.Portal>{content}</Dialog.Portal> : content}
    </Dialog.Root>
  );
}
