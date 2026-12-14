import type { DimensionTag } from "@bower/shared";
import { AlertCircle, ArrowRight, CheckCircle2, Info, RotateCcw, Sparkles, X } from "lucide-react";
import * as React from "react";
import { Button, Pill } from "@/components/ui";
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
  category?: string;
  createdAt?: number;
  actionLabel?: string;
  onAction?: () => void;
}

export interface ImportProgressToastState {
  completed: number;
  total: number;
  currentName?: string;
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
  importProgress?: ImportProgressToastState | null;
}

export const DIMENSION_TOAST_MS = 2500;
export const UNDO_DEMO_TOAST_MS = 5000;
export const STATUS_TOAST_MS = 3500;
export const STATUS_ACTION_TOAST_MS = 5500;
export const MAX_VISIBLE_STATUS_TOASTS = 2;

export function inferToastCategory(
  toast: Pick<StatusToastItem, "category" | "title" | "subtitle">,
): string {
  if (toast.category?.trim()) {
    return toast.category.trim();
  }
  const text = `${toast.title} ${toast.subtitle ?? ""}`;
  if (/导入|收图|import/i.test(text)) return "import";
  if (
    /保存组件|组件已保存|组件保存|新建手工组件|参考素材|重新载入最新组件|创建组件|导出静态/i.test(
      text,
    )
  ) {
    return "component";
  }
  if (/风格|主色|蒸馏|taste/i.test(text)) return "taste";
  if (/复制|copy|简报|规范/i.test(text)) return "clipboard";
  if (/密钥|AI/i.test(text)) return "ai";
  return toast.title.trim();
}

/**
 * Deduplicates status toasts by logical category and caps visible queue at MAX_VISIBLE_STATUS_TOASTS.
 */
export function enqueueStatusToast(
  current: readonly StatusToastItem[],
  next: StatusToastItem,
  nowMs = Date.now(),
): StatusToastItem[] {
  const category = inferToastCategory(next);
  const stamped: StatusToastItem = {
    ...next,
    category,
    createdAt: next.createdAt ?? nowMs,
  };
  const filtered = current.filter((item) => inferToastCategory(item) !== category);
  const combined = [...filtered, stamped];
  return combined.length > MAX_VISIBLE_STATUS_TOASTS
    ? combined.slice(combined.length - MAX_VISIBLE_STATUS_TOASTS)
    : combined;
}

/**
 * Zero-polling ToastCenter (P1-2): uses CSS @keyframes scaleX() + animation-play-state: paused
 * on hover, backed by single pause/resume setTimeout timers.
 */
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
  importProgress = null,
}: ToastCenterProps) {
  const [dimHovered, setDimHovered] = React.useState(false);
  const [undoHovered, setUndoHovered] = React.useState(false);
  const [undoSecondsLeft, setUndoSecondsLeft] = React.useState(5);

  const dimTimerRef = React.useRef<number | null>(null);
  const dimRemainingRef = React.useRef(DIMENSION_TOAST_MS);
  const dimStartedAtRef = React.useRef(0);
  const lastDimKeyRef = React.useRef("");

  const undoTimerRef = React.useRef<number | null>(null);
  const undoSecondTickRef = React.useRef<number | null>(null);
  const undoRemainingRef = React.useRef(UNDO_DEMO_TOAST_MS);
  const undoStartedAtRef = React.useRef(0);
  const lastUndoIdRef = React.useRef("");

  const onDismissDimRef = React.useRef(onDismissDimensionToast);
  onDismissDimRef.current = onDismissDimensionToast;
  const onDismissUndoRef = React.useRef(onDismissUndoDemoToast);
  onDismissUndoRef.current = onDismissUndoDemoToast;
  const onDismissStatusRef = React.useRef(onDismissStatusToast);
  onDismissStatusRef.current = onDismissStatusToast;

  const dimId = dimensionToast?.id ?? "";
  const dimNonce = dimensionToast?.resetNonce ?? 0;
  const dimKey = dimId && dimNonce >= 0 ? `${dimId}:${dimNonce}` : "";

  React.useEffect(() => {
    if (dimTimerRef.current !== null) {
      window.clearTimeout(dimTimerRef.current);
      dimTimerRef.current = null;
    }
    if (!dimKey) {
      lastDimKeyRef.current = "";
      dimRemainingRef.current = DIMENSION_TOAST_MS;
      dimStartedAtRef.current = 0;
      setDimHovered((prev) => (prev ? false : prev));
      return;
    }
    if (lastDimKeyRef.current !== dimKey) {
      lastDimKeyRef.current = dimKey;
      dimRemainingRef.current = DIMENSION_TOAST_MS;
      dimStartedAtRef.current = 0;
    }
    if (dimHovered) {
      return;
    }
    const remaining = Math.max(300, dimRemainingRef.current);
    dimRemainingRef.current = remaining;
    dimStartedAtRef.current = Date.now();
    dimTimerRef.current = window.setTimeout(() => {
      dimTimerRef.current = null;
      dimStartedAtRef.current = 0;
      onDismissDimRef.current();
    }, remaining);

    return () => {
      if (dimTimerRef.current !== null) {
        window.clearTimeout(dimTimerRef.current);
        dimTimerRef.current = null;
      }
    };
  }, [dimHovered, dimKey]);

  const handleDimMouseEnter = () => {
    if (!dimensionToast || dimHovered) return;
    if (dimTimerRef.current !== null) {
      window.clearTimeout(dimTimerRef.current);
      dimTimerRef.current = null;
    }
    const elapsed =
      dimStartedAtRef.current > 0 ? Math.max(0, Date.now() - dimStartedAtRef.current) : 0;
    dimStartedAtRef.current = 0;
    dimRemainingRef.current = Math.max(300, dimRemainingRef.current - elapsed);
    setDimHovered(true);
  };

  const handleDimMouseLeave = () => {
    if (!dimensionToast || !dimHovered) return;
    setDimHovered(false);
  };

  const undoId = undoDemoToast?.id ?? "";
  React.useEffect(() => {
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    if (undoSecondTickRef.current !== null) {
      window.clearTimeout(undoSecondTickRef.current);
      undoSecondTickRef.current = null;
    }
    if (!undoId) {
      lastUndoIdRef.current = "";
      undoRemainingRef.current = UNDO_DEMO_TOAST_MS;
      undoStartedAtRef.current = 0;
      setUndoHovered((prev) => (prev ? false : prev));
      return;
    }
    if (lastUndoIdRef.current !== undoId) {
      lastUndoIdRef.current = undoId;
      undoRemainingRef.current = UNDO_DEMO_TOAST_MS;
      undoStartedAtRef.current = 0;
      setUndoSecondsLeft(Math.ceil(UNDO_DEMO_TOAST_MS / 1000));
    }
    if (undoHovered) {
      return;
    }
    const remaining = Math.max(400, undoRemainingRef.current);
    undoRemainingRef.current = remaining;
    undoStartedAtRef.current = Date.now();
    setUndoSecondsLeft(Math.max(1, Math.ceil(remaining / 1000)));
    undoTimerRef.current = window.setTimeout(() => {
      undoTimerRef.current = null;
      undoStartedAtRef.current = 0;
      onDismissUndoRef.current();
    }, remaining);

    const scheduleSecondTick = () => {
      const rem = Math.max(0, undoRemainingRef.current - (Date.now() - undoStartedAtRef.current));
      setUndoSecondsLeft(Math.max(1, Math.ceil(rem / 1000)));
      if (rem > 1000) {
        undoSecondTickRef.current = window.setTimeout(scheduleSecondTick, 1000);
      }
    };
    if (remaining > 1000) {
      undoSecondTickRef.current = window.setTimeout(scheduleSecondTick, 1000);
    }

    return () => {
      if (undoTimerRef.current !== null) {
        window.clearTimeout(undoTimerRef.current);
        undoTimerRef.current = null;
      }
      if (undoSecondTickRef.current !== null) {
        window.clearTimeout(undoSecondTickRef.current);
        undoSecondTickRef.current = null;
      }
    };
  }, [undoHovered, undoId]);

  const handleUndoMouseEnter = () => {
    if (!undoDemoToast || undoHovered) return;
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    if (undoSecondTickRef.current !== null) {
      window.clearTimeout(undoSecondTickRef.current);
      undoSecondTickRef.current = null;
    }
    const elapsed =
      undoStartedAtRef.current > 0 ? Math.max(0, Date.now() - undoStartedAtRef.current) : 0;
    undoStartedAtRef.current = 0;
    undoRemainingRef.current = Math.max(400, undoRemainingRef.current - elapsed);
    setUndoSecondsLeft(Math.max(1, Math.ceil(undoRemainingRef.current / 1000)));
    setUndoHovered(true);
  };

  const handleUndoMouseLeave = () => {
    if (!undoDemoToast || !undoHovered) return;
    setUndoHovered(false);
  };

  React.useEffect(() => {
    if (statusToasts.length === 0) {
      return;
    }
    const timers = statusToasts.map((item) => {
      const durationMs = item.actionLabel ? STATUS_ACTION_TOAST_MS : STATUS_TOAST_MS;
      const elapsedMs =
        typeof item.createdAt === "number" ? Math.max(0, Date.now() - item.createdAt) : 0;
      const remainingMs = Math.max(200, durationMs - elapsedMs);
      return window.setTimeout(() => onDismissStatusRef.current(item.id), remainingMs);
    });
    return () => {
      for (const t of timers) {
        window.clearTimeout(t);
      }
    };
  }, [statusToasts]);

  const visibleStatusToasts = statusToasts.slice(-MAX_VISIBLE_STATUS_TOASTS);
  const progressPercent =
    importProgress && importProgress.total > 0
      ? Math.max(
          0,
          Math.min(100, Math.round((importProgress.completed / importProgress.total) * 100)),
        )
      : 0;

  return (
    <>
      {/* Top-Right Status / Feedback Toasts (opaque solid surface) */}
      {visibleStatusToasts.length > 0 && (
        <div
          aria-live="polite"
          className="pointer-events-none fixed top-16 right-5 z-[65] flex w-full max-w-sm flex-col gap-2"
        >
          {visibleStatusToasts.map((toast) => {
            const Icon =
              toast.tone === "error" ? AlertCircle : toast.tone === "success" ? CheckCircle2 : Info;
            return (
              <div
                key={toast.id}
                role={toast.tone === "error" ? "alert" : "status"}
                className={cn(
                  "pointer-events-auto flex items-start gap-2.5 rounded-[11px] border bg-[var(--bower-host-surface)] px-3.5 py-3 text-[var(--bower-host-ink)] shadow-[var(--bower-host-elevated-shadow)]",
                  toast.tone === "error"
                    ? "border-[var(--bower-host-danger)]/45"
                    : "border-[var(--bower-host-border-strong)]",
                )}
              >
                <Icon
                  className={cn(
                    "mt-0.5 size-4 shrink-0",
                    toast.tone === "error"
                      ? "text-[var(--bower-host-danger)]"
                      : toast.tone === "success"
                        ? "text-[var(--bower-host-success)]"
                        : "text-[var(--bower-host-accent)]",
                  )}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] font-medium leading-snug">{toast.title}</div>
                  {toast.subtitle && (
                    <p className="mt-0.5 text-[11.5px] leading-snug text-[var(--bower-host-ink-2)]">
                      {toast.subtitle}
                    </p>
                  )}
                  {toast.actionLabel && toast.onAction && (
                    <Button
                      variant="soft"
                      size="xs"
                      className="mt-2"
                      onClick={() => {
                        toast.onAction?.();
                        onDismissStatusToast(toast.id);
                      }}
                    >
                      <span>{toast.actionLabel}</span>
                      <ArrowRight className="size-3" />
                    </Button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onDismissStatusToast(toast.id)}
                  aria-label="关闭通知"
                  className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-[var(--bower-host-ink-3)] hover:bg-[var(--bower-host-well)] hover:text-[var(--bower-host-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--bower-host-ring)]"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Bottom Floating Center Dock: Import Progress Pill, Undo Demo Toast & Dimension Capture Toast */}
      {(importProgress || undoDemoToast || dimensionToast) && (
        <div className="pointer-events-none fixed inset-x-0 bottom-5 z-[60] flex flex-col items-center gap-2.5 px-4">
          {importProgress && importProgress.total > 0 && (
            <div
              role="status"
              aria-live="polite"
              className="pointer-events-auto w-full max-w-sm rounded-[11px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-4 py-2.5 text-[var(--bower-host-ink)] shadow-[var(--bower-host-elevated-shadow)]"
            >
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="font-medium tabular-nums">
                  正在导入素材 {importProgress.completed} / {importProgress.total}
                </span>
                {importProgress.currentName && (
                  <span className="max-w-[160px] truncate font-mono text-[11px] text-[var(--bower-host-ink-3)]">
                    {importProgress.currentName}
                  </span>
                )}
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bower-host-recess)]">
                <div
                  className="h-full rounded-full bg-[var(--bower-host-accent)] transition-[width] duration-150"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>
          )}

          {undoDemoToast && (
            <div
              role="status"
              onMouseEnter={handleUndoMouseEnter}
              onMouseLeave={handleUndoMouseLeave}
              className="pointer-events-auto flex items-center gap-3 rounded-[11px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-4 py-2.5 text-[var(--bower-host-ink)] shadow-[var(--bower-host-elevated-shadow)]"
            >
              <span className="text-[12.5px] font-medium">{undoDemoToast.message}</span>
              <span className="font-mono text-[11.5px] tabular-nums text-[var(--bower-host-ink-3)]">
                {undoSecondsLeft}s
              </span>
              <Button
                variant="primary"
                size="xs"
                loading={undoDemoToast.busy}
                onClick={onUndoClearDemo}
              >
                <RotateCcw className="size-3" />
                <span>撤销</span>
              </Button>
              <button
                type="button"
                onClick={onDismissUndoDemoToast}
                aria-label="关闭撤销提示"
                className="flex size-6 cursor-pointer items-center justify-center rounded-[5px] text-[var(--bower-host-ink-3)] hover:bg-[var(--bower-host-well)] hover:text-[var(--bower-host-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--bower-host-ring)]"
              >
                <X className="size-3.5" />
              </button>
            </div>
          )}

          {dimensionToast && (
            <div
              role="status"
              onMouseEnter={handleDimMouseEnter}
              onMouseLeave={handleDimMouseLeave}
              className="pointer-events-auto relative w-full max-w-xl overflow-hidden rounded-[11px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-4 pt-3 pb-3.5 text-[var(--bower-host-ink)] shadow-[var(--bower-host-elevated-shadow)]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <Sparkles className="size-4 shrink-0 text-[var(--bower-host-accent)]" />
                  <span className="truncate text-[12.5px] font-medium">
                    {dimensionToast.message}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  {dimensionToast.actionKind === "move-to-inbox" && onMoveToInbox && (
                    <Button
                      variant="soft"
                      size="xs"
                      disabled={dimensionToast.busy}
                      onClick={() => onMoveToInbox(dimensionToast.inspirationIds)}
                    >
                      移至收件箱
                    </Button>
                  )}
                  {dimensionToast.actionKind === "go-inbox-taste" && onGoToInboxTaste && (
                    <Button variant="primary" size="xs" onClick={onGoToInboxTaste}>
                      去收件箱看看风格
                    </Button>
                  )}
                  <button
                    type="button"
                    onClick={onDismissDimensionToast}
                    aria-label="关闭捕获提示"
                    className="flex size-6 cursor-pointer items-center justify-center rounded-[5px] text-[var(--bower-host-ink-3)] hover:bg-[var(--bower-host-well)] hover:text-[var(--bower-host-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--bower-host-ring)]"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              </div>

              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 text-[11.5px] text-[var(--bower-host-ink-3)]">
                    顺手标个重点（可忽略）:
                  </span>
                  {DIMENSION_ITEMS.map((item) => {
                    const selected = dimensionToast.selectedDimensions.includes(item.id);
                    return (
                      <Pill
                        key={item.id}
                        selected={selected}
                        disabled={dimensionToast.busy}
                        onClick={() => onToggleDimension(item.id)}
                      >
                        {item.label}
                      </Pill>
                    );
                  })}
                </div>

                <span className="text-[11px] tabular-nums text-[var(--bower-host-ink-3)]">
                  {dimHovered ? "已暂停" : "悬停暂停"}
                </span>
              </div>

              {/* Pure CSS scaleX countdown track (0 polling timers, 0 width layout animation) */}
              <div className="absolute inset-x-0 bottom-0 h-[3px] bg-[var(--bower-host-recess)]">
                <div
                  key={`${dimId}:${dimNonce}`}
                  className={cn(
                    "bower-toast-bar h-full w-full bg-[var(--bower-host-accent)]",
                    dimHovered && "is-paused",
                  )}
                />
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
