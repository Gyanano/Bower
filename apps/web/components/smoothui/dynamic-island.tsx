"use client";

import * as React from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  Loader2,
  Puzzle,
  Sparkles,
  UploadCloud,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";

export type DynamicIslandStatus =
  | "idle"
  | "uploading"
  | "analyzing"
  | "copied"
  | "extension"
  | "error";

export interface DynamicIslandState {
  status: DynamicIslandStatus;
  title?: string;
  subtitle?: string;
  progress?: number;
  detail?: string;
  actionLabel?: string;
  onAction?: () => void;
}

export interface DynamicIslandProps {
  state: DynamicIslandState;
  className?: string;
  defaultExpanded?: boolean;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  onDismiss?: () => void;
  idleLabel?: string;
  shortcutHint?: string;
  onIdleClick?: () => void;
}

const POPOVER_TRANSITION = {
  duration: 0.15,
  ease: [0.22, 1, 0.36, 1],
} as const;

function getDefaultTitle(status: DynamicIslandStatus, idleLabel: string): string {
  switch (status) {
    case "idle":
      return idleLabel;
    case "uploading":
      return "Uploading asset…";
    case "analyzing":
      return "Extracting visual DNA…";
    case "copied":
      return "Copied to clipboard";
    case "extension":
      return "Browser extension ready";
    case "error":
      return "Action needs attention";
  }
}

function clampProgress(progress?: number): number | undefined {
  return typeof progress === "number"
    ? Math.max(0, Math.min(100, Math.round(progress)))
    : undefined;
}

function StatusIcon({
  status,
  prefersReducedMotion,
  sizeClass = "size-3.5",
}: {
  status: DynamicIslandStatus;
  prefersReducedMotion: boolean | null;
  sizeClass?: string;
}) {
  switch (status) {
    case "idle":
      return <span className="size-2 rounded-full bg-[#34C759] dark:bg-[#30D158]" />;
    case "uploading":
      return <UploadCloud className={cn(sizeClass, "text-primary")} strokeWidth={2} />;
    case "analyzing":
      return (
        <Loader2
          className={cn(sizeClass, "text-primary", !prefersReducedMotion && "animate-spin")}
          strokeWidth={2.2}
        />
      );
    case "copied":
      return (
        <Check
          className={cn(sizeClass, "text-[#34C759] dark:text-[#30D158]")}
          strokeWidth={2.4}
        />
      );
    case "extension":
      return (
        <Puzzle
          className={cn(sizeClass, "text-[#5856D6] dark:text-[#9F9DFF]")}
          strokeWidth={2}
        />
      );
    case "error":
      return <AlertCircle className={cn(sizeClass, "text-destructive")} strokeWidth={2.2} />;
  }
}

function StatusProgressBar({
  status,
  progress,
}: {
  status: DynamicIslandStatus;
  progress?: number;
}) {
  if (progress === undefined) {
    return null;
  }
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <div
        className={cn(
          "h-full rounded-full transition-[width] duration-150 ease-out",
          status === "error"
            ? "bg-destructive"
            : status === "copied"
              ? "bg-success"
              : "bg-primary",
        )}
        style={{ width: `${progress}%` }}
      />
    </div>
  );
}

const TOAST_ICON_TONE: Record<DynamicIslandStatus, string> = {
  idle: "bg-muted",
  uploading: "bg-primary/12",
  analyzing: "bg-primary/12",
  copied: "bg-[#34C759]/12 dark:bg-[#30D158]/15",
  extension: "bg-[#5856D6]/12 dark:bg-[#9F9DFF]/15",
  error: "bg-destructive/12",
};

export interface FloatingStatusToastProps {
  state: DynamicIslandState;
  onDismiss?: () => void;
  className?: string;
}

export function FloatingStatusToast({
  state,
  onDismiss,
  className,
}: FloatingStatusToastProps) {
  const prefersReducedMotion = useReducedMotion();
  const resolvedTitle = state.title || getDefaultTitle(state.status, "Bower Studio");
  const clampedProgress = clampProgress(state.progress);

  return (
    <div
      role={state.status === "error" ? "alert" : "status"}
      aria-live="polite"
      className={cn(
        "space-y-2.5 rounded-2xl border border-border-strong bg-popover/95 p-3.5 text-popover-foreground shadow-lg backdrop-blur-xl",
        className,
      )}
    >
      <div className="flex items-start gap-2.5">
        <span
          className={cn(
            "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full",
            TOAST_ICON_TONE[state.status],
          )}
        >
          <StatusIcon
            status={state.status}
            prefersReducedMotion={prefersReducedMotion}
            sizeClass="size-4"
          />
        </span>

        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center justify-between gap-2">
            <p className="truncate text-[13px] font-medium tracking-[-0.01em] text-foreground">
              {resolvedTitle}
            </p>
            {clampedProgress !== undefined && (
              <span className="shrink-0 font-mono text-[11px] font-medium tabular-nums text-primary">
                {clampedProgress}%
              </span>
            )}
          </div>

          {state.subtitle && (
            <p className="text-[12px] leading-snug text-muted-foreground">
              {state.subtitle}
            </p>
          )}

          {state.detail && (
            <p className="truncate font-mono text-[11px] leading-snug text-muted-foreground">
              {state.detail}
            </p>
          )}
        </div>

        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss notification"
            className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>

      <StatusProgressBar status={state.status} progress={clampedProgress} />

      {state.actionLabel && state.onAction && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={state.onAction}
            className="smooth-button-primary cursor-pointer rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-all duration-150 active:scale-[0.985]"
          >
            {state.actionLabel}
          </button>
        </div>
      )}
    </div>
  );
}

export function DynamicIsland({
  state,
  className,
  defaultExpanded = false,
  expanded: controlledExpanded,
  onExpandedChange,
  onDismiss,
  idleLabel = "Bower Studio",
  shortcutHint,
  onIdleClick,
}: DynamicIslandProps) {
  const prefersReducedMotion = useReducedMotion();
  const [isMac, setIsMac] = React.useState(false);
  const [uncontrolledExpanded, setUncontrolledExpanded] = React.useState(defaultExpanded);
  const [pinnedExpanded, setPinnedExpanded] = React.useState(defaultExpanded);
  const isControlled = controlledExpanded !== undefined;
  const isExpanded = isControlled ? controlledExpanded : uncontrolledExpanded;

  React.useEffect(() => {
    if (typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform)) {
      setIsMac(true);
    }
  }, []);

  const resolvedShortcutHint = shortcutHint !== undefined ? shortcutHint : isMac ? "⌘K" : "Ctrl+K";

  const hasDetails = Boolean(
    state.subtitle ||
      state.detail ||
      typeof state.progress === "number" ||
      state.actionLabel,
  );

  const setExpanded = React.useCallback(
    (next: boolean, pin = false) => {
      if (!isControlled) {
        setUncontrolledExpanded(next);
        if (pin) {
          setPinnedExpanded(next);
        } else if (!next) {
          setPinnedExpanded(false);
        }
      }
      onExpandedChange?.(next);
    },
    [isControlled, onExpandedChange],
  );

  const resolvedTitle = state.title || getDefaultTitle(state.status, idleLabel);
  const clampedProgress = clampProgress(state.progress);

  const handleCapsuleClick = () => {
    if (state.status === "idle" && onIdleClick && !hasDetails) {
      onIdleClick();
      return;
    }
    if (hasDetails) {
      setExpanded(!isExpanded, true);
    } else if (state.onAction) {
      state.onAction();
    } else if (state.status === "idle" && onIdleClick) {
      onIdleClick();
    }
  };

  return (
    <div
      className={cn("relative z-40 inline-flex items-center justify-center", className)}
      onMouseEnter={() => {
        if (hasDetails && state.status !== "idle" && !isExpanded) {
          setExpanded(true, false);
        }
      }}
      onMouseLeave={() => {
        if (!isControlled && isExpanded && !pinnedExpanded) {
          setExpanded(false, false);
        }
      }}
    >
      {/* Compact fixed-height header pill — never expands inline inside the navbar */}
      <div className="smooth-card inline-flex h-8 max-w-[320px] items-center justify-between gap-2 rounded-full px-3 text-[12.5px] font-medium text-foreground select-none">
        <button
          type="button"
          onClick={handleCapsuleClick}
          aria-expanded={hasDetails ? isExpanded : undefined}
          aria-label={resolvedTitle}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-full text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="flex size-4 shrink-0 items-center justify-center">
            <StatusIcon status={state.status} prefersReducedMotion={prefersReducedMotion} />
          </span>

          <span className="truncate text-[12.5px] font-medium tracking-[-0.01em] text-foreground">
            {resolvedTitle}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-1">
          {clampedProgress !== undefined && (
            <span className="font-mono text-[11px] font-medium tabular-nums text-primary">
              {clampedProgress}%
            </span>
          )}

          {state.status === "idle" && resolvedShortcutHint && (
            <kbd className="smooth-well rounded-md px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground">
              {resolvedShortcutHint}
            </kbd>
          )}

          {state.status === "analyzing" && (
            <Sparkles className="size-3.5 text-primary" aria-hidden="true" />
          )}

          {hasDetails && (
            <button
              type="button"
              onClick={() => setExpanded(!isExpanded, true)}
              aria-label={isExpanded ? "Collapse status details" : "Expand status details"}
              className="flex size-5 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
            >
              <ChevronDown
                className={cn(
                  "size-3.5 transition-transform duration-150",
                  isExpanded && "rotate-180",
                )}
              />
            </button>
          )}

          {onDismiss && state.status !== "idle" && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss notification"
              className="flex size-5 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
            >
              <X className="size-3" />
            </button>
          )}
        </div>
      </div>

      {/* Floating Popover Drawer */}
      <AnimatePresence initial={false}>
        {isExpanded && hasDetails && (
          <motion.div
            key="details-popover"
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
            transition={prefersReducedMotion ? { duration: 0.01 } : POPOVER_TRANSITION}
            className="absolute top-full left-1/2 z-50 mt-1.5 w-[min(22rem,calc(100vw-2rem))] -translate-x-1/2 space-y-2 rounded-xl border border-border-strong bg-popover p-3 text-popover-foreground shadow-lg"
          >
            {state.subtitle && (
              <p className="text-[12px] leading-snug text-popover-foreground/90">
                {state.subtitle}
              </p>
            )}

            {state.detail && (
              <p className="truncate font-mono text-[11px] leading-snug text-muted-foreground">
                {state.detail}
              </p>
            )}

            <StatusProgressBar status={state.status} progress={clampedProgress} />

            {state.actionLabel && state.onAction && (
              <div className="flex justify-end pt-0.5">
                <button
                  type="button"
                  onClick={state.onAction}
                  className="smooth-button-primary cursor-pointer rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-all duration-150 active:scale-[0.985]"
                >
                  {state.actionLabel}
                </button>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
