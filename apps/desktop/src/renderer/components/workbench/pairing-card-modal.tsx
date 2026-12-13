import type { ExtensionBridgePairingCode, ExtensionBridgeStatus } from "@bower/shared";
import { Check, Copy, Puzzle, ShieldCheck, X } from "lucide-react";
import * as React from "react";

export interface PairingCardModalProps {
  open: boolean;
  onClose: () => void;
  bridgeStatus: ExtensionBridgeStatus | null;
  onCopyPairingCode: () => Promise<
    { ok: true; pairing: ExtensionBridgePairingCode } | { ok: false; error: string }
  >;
}

export function PairingCardModal({
  open,
  onClose,
  bridgeStatus,
  onCopyPairingCode,
}: PairingCardModalProps) {
  const [busy, setBusy] = React.useState(false);
  const [copiedInfo, setCopiedInfo] = React.useState<ExtensionBridgePairingCode | null>(null);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) {
      setCopiedInfo(null);
      setErrorMsg(null);
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, open]);

  if (!open) {
    return null;
  }

  const handleCopy = async () => {
    if (busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const result = await onCopyPairingCode();
      if (result.ok) {
        setCopiedInfo(result.pairing);
      } else {
        setErrorMsg(result.error);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="关闭弹窗背景"
        tabIndex={-1}
        onClick={onClose}
        className="fixed inset-0 cursor-default bg-black/50 backdrop-blur-[2px]"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="配对浏览器扩展"
        className="smooth-card relative z-10 w-full max-w-md rounded-2xl p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="smooth-button-primary flex size-10 items-center justify-center rounded-xl">
              <Puzzle className="size-5" />
            </div>
            <div>
              <h2 className="text-[16px] font-semibold">配对 Bower 浏览器扩展</h2>
              <p className="mt-0.5 text-[12px] text-muted-foreground">
                通过本地加密通道（127.0.0.1:{bridgeStatus?.port ?? 39482}）一键剪藏网页设计
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭配对弹窗"
            className="flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="mt-5 rounded-xl border border-border bg-surface p-4 text-[12.5px] leading-relaxed text-muted-foreground">
          <div className="flex items-center gap-2 font-semibold text-foreground">
            <ShieldCheck className="size-4 text-success" />
            <span>按需生成加密配对凭证</span>
          </div>
          <p className="mt-1.5">
            点击下方按钮后将从桌面端安全获取当前配对码并写入剪贴板；随后请切回浏览器扩展弹窗粘贴即可完成配对。
          </p>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="mt-3 rounded-xl border border-destructive/35 bg-destructive/10 px-3.5 py-2.5 text-[12px] text-destructive"
          >
            {errorMsg}
          </div>
        )}

        {copiedInfo && (
          <div
            role="status"
            className="mt-3 rounded-xl border border-success/35 bg-success/10 px-3.5 py-2.5 text-[12px] text-foreground"
          >
            <div className="flex items-center gap-1.5 font-semibold text-success">
              <Check className="size-4" />
              <span>配对码已复制，请切回浏览器扩展粘贴完成配对</span>
            </div>
            <p className="mt-1 font-mono text-[11px] text-muted-foreground">
              端口 {copiedInfo.port} · Server {copiedInfo.serverId}
            </p>
          </div>
        )}

        <div className="mt-5 flex flex-col gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleCopy()}
            className="smooth-button-primary flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-4 text-[13.5px] font-semibold disabled:opacity-50"
          >
            {copiedInfo ? <Check className="size-4" /> : <Copy className="size-4" />}
            <span>{busy ? "正在获取配对码…" : "一键复制配对码"}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-9 w-full cursor-pointer rounded-xl border border-border bg-surface text-[12.5px] font-medium text-muted-foreground hover:text-foreground"
          >
            完成
          </button>
        </div>
      </div>
    </div>
  );
}
