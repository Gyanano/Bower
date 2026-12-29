import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle } from "lucide-react";
import * as React from "react";
import { useOverlayLayer } from "@/lib/overlay-stack";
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
  errorMessage?: string | null;
  onError?: (error: unknown) => void;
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
  errorMessage = null,
  onError,
  onConfirm,
  children,
}: ConfirmDialogProps) {
  const [submitting, setSubmitting] = React.useState(false);
  const [localError, setLocalError] = React.useState<string | null>(null);
  const overlayId = React.useId();
  useOverlayLayer(open, `bower-confirm-dialog-${overlayId}`, () => onOpenChange(false));

  React.useEffect(() => {
    if (!open) {
      setLocalError(null);
      setSubmitting(false);
    }
  }, [open]);

  if (!open) {
    return null;
  }

  const isBusy = busy || submitting;
  const resolvedError = errorMessage ?? localError;

  const handleConfirm = async () => {
    if (isBusy) {
      return;
    }
    setSubmitting(true);
    setLocalError(null);
    try {
      await Promise.resolve(onConfirm());
      onOpenChange(false);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setLocalError(msg || "操作未能完成，请重试");
      onError?.(error);
    } finally {
      setSubmitting(false);
    }
  };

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

        {resolvedError && (
          <div
            role="alert"
            className="mt-3 rounded-[8px] border border-[var(--bower-host-danger)]/35 bg-[var(--bower-host-danger-soft)] px-3 py-2 text-[12px] text-[var(--bower-host-danger)]"
          >
            {resolvedError}
          </div>
        )}

        <div className="mt-5 flex items-center justify-end gap-2">
          <Button variant="soft" size="sm" disabled={isBusy} onClick={() => onOpenChange(false)}>
            {cancelLabel}
          </Button>
          <Button
            variant={tone === "danger" ? "dangerSoft" : "primary"}
            size="sm"
            loading={isBusy}
            className="min-w-[88px]"
            onClick={() => void handleConfirm()}
          >
            {confirmLabel}
          </Button>
        </div>
      </Dialog.Content>
    </>
  );

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !isBusy && onOpenChange(next)}>
      {typeof document !== "undefined" ? <Dialog.Portal>{content}</Dialog.Portal> : content}
    </Dialog.Root>
  );
}
