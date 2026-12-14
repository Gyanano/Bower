import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle } from "lucide-react";
import type * as React from "react";
import { Button } from "./button";

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "danger" | "primary";
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
  children?: React.ReactNode;
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "确认",
  cancelLabel = "取消",
  tone = "danger",
  busy = false,
  onConfirm,
  children,
}: ConfirmDialogProps) {
  if (!open) {
    return null;
  }

  const content = (
    <>
      <Dialog.Overlay forceMount className="fixed inset-0 z-[70] bg-black/38 dark:bg-black/68" />
      <Dialog.Content
        forceMount
        aria-modal="true"
        className="fixed top-1/2 left-1/2 z-[71] w-[368px] max-w-[calc(100vw-24px)] -translate-x-1/2 -translate-y-1/2 rounded-[12px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] p-5 text-[var(--bower-host-ink)] shadow-[var(--bower-host-elevated-shadow)] outline-none"
      >
        <div className="flex items-start gap-3">
          <div
            className={
              tone === "danger"
                ? "flex size-9 shrink-0 items-center justify-center rounded-[9px] bg-[var(--bower-host-danger-soft)] text-[var(--bower-host-danger)]"
                : "flex size-9 shrink-0 items-center justify-center rounded-[9px] bg-[var(--bower-host-accent-soft)] text-[var(--bower-host-accent-soft-ink)]"
            }
          >
            <AlertTriangle className="size-4.5" />
          </div>
          <div className="min-w-0 flex-1">
            <Dialog.Title className="display-voice text-[16px] leading-snug text-[var(--bower-host-ink)]">
              {title}
            </Dialog.Title>
            <Dialog.Description className="mt-1.5 text-[12.5px] leading-relaxed text-[var(--bower-host-ink-2)]">
              {description}
            </Dialog.Description>
          </div>
        </div>

        {children && <div className="mt-3">{children}</div>}

        <div className="mt-5 flex items-center justify-end gap-2">
          <Button variant="soft" size="sm" disabled={busy} onClick={() => onOpenChange(false)}>
            {cancelLabel}
          </Button>
          <Button
            variant={tone === "danger" ? "dangerSoft" : "primary"}
            size="sm"
            loading={busy}
            className="min-w-[88px]"
            onClick={() => {
              void Promise.resolve(onConfirm()).then(() => {
                onOpenChange(false);
              });
            }}
          >
            {confirmLabel}
          </Button>
        </div>
      </Dialog.Content>
    </>
  );

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      {typeof document !== "undefined" ? <Dialog.Portal>{content}</Dialog.Portal> : content}
    </Dialog.Root>
  );
}
