import { AlertTriangle, RefreshCw, X } from "lucide-react";
import * as React from "react";
import { Button } from "./button";

export interface PanelErrorBoundaryProps {
  panelName?: string;
  variant?: "inline" | "overlay";
  onClose?: () => void;
  children?: React.ReactNode;
}

interface PanelErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  retryKey: number;
}

/**
 * Lightweight local boundary around lazy overlays/panels so chunk or render failures
 * offer retry/close without white-screening the main gallery workspace.
 */
export class PanelErrorBoundary extends React.Component<
  PanelErrorBoundaryProps,
  PanelErrorBoundaryState
> {
  override state: PanelErrorBoundaryState = {
    hasError: false,
    errorMessage: "",
    retryKey: 0,
  };

  static getDerivedStateFromError(error: unknown): Partial<PanelErrorBoundaryState> {
    return {
      hasError: true,
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }

  override componentDidCatch(error: unknown): void {
    console.error("[Bower] Panel render failure:", this.props.panelName ?? "panel", error);
  }

  private handleRetry = (): void => {
    this.setState((prev) => ({
      hasError: false,
      errorMessage: "",
      retryKey: prev.retryKey + 1,
    }));
  };

  override render(): React.ReactNode {
    if (!this.state.hasError) {
      return (
        <React.Fragment key={this.state.retryKey}>{this.props.children ?? null}</React.Fragment>
      );
    }

    const panelTitle = this.props.panelName
      ? `${this.props.panelName}暂时无法加载`
      : "面板暂时无法加载";
    const card = (
      <div
        role="alert"
        className="w-full max-w-md rounded-[12px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] p-5 text-[var(--bower-host-ink)] shadow-[var(--bower-host-elevated-shadow)]"
      >
        <div className="flex items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-[9px] bg-[var(--bower-host-danger-soft)] text-[var(--bower-host-danger)]">
            <AlertTriangle className="size-4" />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="display-voice text-[15px] text-[var(--bower-host-ink)]">{panelTitle}</h3>
            <p className="mt-1 text-[12px] leading-relaxed text-[var(--bower-host-ink-2)]">
              {this.state.errorMessage || "请尝试重新打开或关闭当前面板，主画廊数据未受影响。"}
            </p>
          </div>
        </div>
        <div className="mt-4 flex items-center justify-end gap-2">
          {this.props.onClose && (
            <Button variant="soft" size="sm" onClick={this.props.onClose}>
              <X className="size-3.5" />
              <span>关闭</span>
            </Button>
          )}
          <Button variant="primary" size="sm" onClick={this.handleRetry}>
            <RefreshCw className="size-3.5" />
            <span>重试</span>
          </Button>
        </div>
      </div>
    );

    if (this.props.variant === "overlay") {
      return (
        <div className="fixed inset-0 z-[75] flex items-center justify-center bg-black/32 p-4 dark:bg-black/62">
          {card}
        </div>
      );
    }

    return <div className="flex items-center justify-center p-4">{card}</div>;
  }
}
