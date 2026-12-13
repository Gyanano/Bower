import type { DimensionTag } from "@bower/shared";
import { AlertCircle, ArrowRight, CheckCircle2, Info, RotateCcw, Sparkles, X } from "lucide-react";
import * as React from "react";
import { DIMENSION_ITEMS } from "@/lib/capture-routing";
import { cn } from "@/lib/utils";

export interface DimensionCaptureToastState {
  id: string;
  inspirationIds: string[];
  selectedDimensions: DimensionTag[];
  message: string;
  actionKind: "none" | "move-to-inbox" | "go-inbox-taste";
  resetNonce: number;
  busy?: boolean;
}

export interface DemoUndoToastState {
  id: string;
  message: string;
  vaultInstanceKey: string;
  vaultEpoch: number;
  clearGeneration: number;
  busy?: boolean;
}

export interface StatusToastItem {
  id: string;
  tone: "info" | "success" | "error";
  title: string;
  subtitle?: string;
  actionLabel?: string;
  onAction?: () => void;
}

export interface ToastCenterProps {
  dimensionToast: DimensionCaptureToastState | null;
  onToggleDimension: (dimension: DimensionTag) => void;
  onMoveToInbox?: (inspirationIds: string[]) => void;
  onGoToInboxTaste?: () => void;
  onDismissDimensionToast: () => void;
  undoDemoToast: DemoUndoToastState | null;
  onUndoClearDemo: () => void;
  onDismissUndoDemoToast: () => void;
  statusToasts: readonly StatusToastItem[];
  onDismissStatusToast: (id: string) => void;
}

const DIMENSION_TOAST_MS = 2500;
const UNDO_DEMO_TOAST_MS = 5000;
const STATUS_TOAST_MS = 5500;
const STATUS_ACTION_TOAST_MS = 9000;

export function ToastCenter({
  dimensionToast,
  onToggleDimension,
  onMoveToInbox,
  onGoToInboxTaste,
  onDismissDimensionToast,
  undoDemoToast,
  onUndoClearDemo,
  onDismissUndoDemoToast,
  statusToasts,
  onDismissStatusToast,
}: ToastCenterProps) {
  const [dimHovered, setDimHovered] = React.useState(false);
  const [dimRemainingMs, setDimRemainingMs] = React.useState(DIMENSION_TOAST_MS);

  const [undoHovered, setUndoHovered] = React.useState(false);
  const [undoRemainingMs, setUndoRemainingMs] = React.useState(UNDO_DEMO_TOAST_MS);

  // Reset countdown whenever a new capture toast arrives or any dimension pill is clicked.
  const dimId = dimensionToast?.id ?? "";
  const dimNonce = dimensionToast?.resetNonce ?? 0;
  React.useEffect(() => {
    if (!dimId || dimNonce < 0) {
      return;
    }
    setDimRemainingMs(DIMENSION_TOAST_MS);
  }, [dimId, dimNonce]);

  React.useEffect(() => {
    if (!dimensionToast || dimHovered) {
      return;
    }
    const tickMs = 50;
    const timer = window.setInterval(() => {
      setDimRemainingMs((prev) => {
        if (prev <= tickMs) {
          window.clearInterval(timer);
          onDismissDimensionToast();
          return 0;
        }
        return prev - tickMs;
      });
    }, tickMs);
    return () => window.clearInterval(timer);
  }, [dimensionToast, dimHovered, onDismissDimensionToast]);

  const undoId = undoDemoToast?.id ?? "";
  React.useEffect(() => {
    if (!undoId) {
      return;
    }
    setUndoRemainingMs(UNDO_DEMO_TOAST_MS);
  }, [undoId]);

  React.useEffect(() => {
    if (!undoDemoToast || undoHovered) {
      return;
    }
    const tickMs = 100;
    const timer = window.setInterval(() => {
      setUndoRemainingMs((prev) => {
        if (prev <= tickMs) {
          window.clearInterval(timer);
          onDismissUndoDemoToast();
          return 0;
        }
        return prev - tickMs;
      });
    }, tickMs);
    return () => window.clearInterval(timer);
  }, [undoDemoToast, undoHovered, onDismissUndoDemoToast]);

  React.useEffect(() => {
    if (statusToasts.length === 0) {
      return;
    }
    const timers = statusToasts.map((item) =>
      window.setTimeout(
        () => onDismissStatusToast(item.id),
        item.actionLabel ? STATUS_ACTION_TOAST_MS : STATUS_TOAST_MS,
      ),
    );
    return () => {
      for (const t of timers) {
        window.clearTimeout(t);
      }
    };
  }, [statusToasts, onDismissStatusToast]);

  return (
    <>
      {/* Top-Right Status / AI Completion / Error Toasts */}
      {statusToasts.length > 0 && (
        <div
          aria-live="polite"
          className="pointer-events-none fixed top-18 right-5 z-50 flex w-full max-w-sm flex-col gap-2"
        >
          {statusToasts.map((toast) => {
            const Icon =
              toast.tone === "error" ? AlertCircle : toast.tone === "success" ? CheckCircle2 : Info;
            return (
              <div
                key={toast.id}
                role={toast.tone === "error" ? "alert" : "status"}
                className={cn(
                  "pointer-events-auto flex items-start gap-2.5 rounded-2xl border px-3.5 py-3 shadow-xl backdrop-blur-md",
                  toast.tone === "error"
                    ? "border-destructive/35 bg-card/95 text-foreground"
                    : "border-border-strong bg-card/95 text-foreground",
                )}
              >
                <Icon
                  className={cn(
                    "mt-0.5 size-4 shrink-0",
                    toast.tone === "error"
                      ? "text-destructive"
                      : toast.tone === "success"
                        ? "text-success"
                        : "text-primary",
                  )}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] font-medium leading-snug">{toast.title}</div>
                  {toast.subtitle && (
                    <p className="mt-0.5 text-[11.5px] leading-snug text-muted-foreground">
                      {toast.subtitle}
                    </p>
                  )}
                  {toast.actionLabel && toast.onAction && (
                    <button
                      type="button"
                      onClick={() => {
                        toast.onAction?.();
                        onDismissStatusToast(toast.id);
                      }}
                      className="mt-2 inline-flex cursor-pointer items-center gap-1 rounded-lg bg-primary/12 px-2.5 py-1 text-[11.5px] font-medium text-primary transition-colors hover:bg-primary/20"
                    >
                      <span>{toast.actionLabel}</span>
                      <ArrowRight className="size-3" />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onDismissStatusToast(toast.id)}
                  aria-label="关闭通知"
                  className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Bottom Floating Center Dock: Undo Demo Clear Toast & 2.5s Dimension Pill Toast */}
      {(undoDemoToast || dimensionToast) && (
        <div className="pointer-events-none fixed inset-x-0 bottom-5 z-40 flex flex-col items-center gap-2.5 px-4">
          {undoDemoToast && (
            <div
              role="status"
              onMouseEnter={() => setUndoHovered(true)}
              onMouseLeave={() => setUndoHovered(false)}
              className="apple-glass-dark pointer-events-auto flex items-center gap-3 rounded-2xl px-4 py-2.5"
            >
              <span className="text-[12.5px] font-medium text-[#F5F5F7]">
                {undoDemoToast.message}
              </span>
              <span className="font-mono text-[11px] tabular-nums text-white/55">
                {Math.ceil(undoRemainingMs / 1000)}s
              </span>
              <button
                type="button"
                disabled={undoDemoToast.busy}
                onClick={onUndoClearDemo}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-white/14 px-3 py-1 text-[11.5px] font-medium text-white transition-colors hover:bg-white/24 disabled:opacity-50"
              >
                <RotateCcw className="size-3" />
                <span>撤销</span>
              </button>
              <button
                type="button"
                onClick={onDismissUndoDemoToast}
                aria-label="关闭撤销提示"
                className="flex size-6 cursor-pointer items-center justify-center rounded-full text-white/60 hover:bg-white/10 hover:text-white"
              >
                <X className="size-3.5" />
              </button>
            </div>
          )}

          {dimensionToast && (
            <div
              role="status"
              onMouseEnter={() => setDimHovered(true)}
              onMouseLeave={() => setDimHovered(false)}
              className="apple-glass-dark pointer-events-auto relative w-full max-w-xl overflow-hidden rounded-2xl px-4 py-3"
            >
              {/* Subtle countdown progress hairline */}
              <div
                className="absolute inset-x-0 bottom-0 h-0.5 bg-[#2997FF]/80 transition-[width] duration-75"
                style={{
                  width: `${Math.max(0, Math.min(100, (dimRemainingMs / DIMENSION_TOAST_MS) * 100))}%`,
                }}
              />

              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <Sparkles className="size-4 shrink-0 text-[#64D2FF]" />
                  <span className="truncate text-[12.5px] font-medium text-[#F5F5F7]">
                    {dimensionToast.message}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  {dimensionToast.actionKind === "move-to-inbox" && onMoveToInbox && (
                    <button
                      type="button"
                      disabled={dimensionToast.busy}
                      onClick={() => onMoveToInbox(dimensionToast.inspirationIds)}
                      className="cursor-pointer rounded-full border border-white/18 bg-white/10 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-white/20 disabled:opacity-50"
                    >
                      移至 Inbox
                    </button>
                  )}
                  {dimensionToast.actionKind === "go-inbox-taste" && onGoToInboxTaste && (
                    <button
                      type="button"
                      onClick={onGoToInboxTaste}
                      className="cursor-pointer rounded-full bg-[#2997FF] px-2.5 py-1 text-[11px] font-medium text-white transition-all hover:brightness-110"
                    >
                      去 Inbox 点亮我的 Taste
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onDismissDimensionToast}
                    aria-label="关闭捕获提示"
                    className="flex size-6 cursor-pointer items-center justify-center rounded-full text-white/60 hover:bg-white/10 hover:text-white"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              </div>

              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 text-[11px] text-white/55">关注维度:</span>
                  {DIMENSION_ITEMS.map((item) => {
                    const selected = dimensionToast.selectedDimensions.includes(item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={selected}
                        disabled={dimensionToast.busy}
                        onClick={() => {
                          setDimRemainingMs(DIMENSION_TOAST_MS);
                          onToggleDimension(item.id);
                        }}
                        className={cn(
                          "cursor-pointer rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                          selected
                            ? "border-[#2997FF] bg-[#2997FF] text-white"
                            : "border-white/15 bg-white/8 text-white/80 hover:bg-white/16",
                        )}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>

                <span className="font-mono text-[10.5px] tabular-nums text-white/50">
                  {dimHovered ? "已暂停" : `${(dimRemainingMs / 1000).toFixed(1)}s`}
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
