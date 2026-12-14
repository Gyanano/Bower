import type { ExtensionBridgePairingCode, ExtensionBridgeStatus } from "@bower/shared";
import { Check, Copy, Puzzle, ShieldCheck } from "lucide-react";
import * as React from "react";
import { Button, Drawer } from "@/components/ui";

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
    }
  }, [open]);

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
    <Drawer
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      title="配对浏览器扩展"
      description={`1 步配对 · 浏览器扩展连接端口 ${bridgeStatus?.port ?? 39482}`}
      ariaLabel="配对浏览器扩展"
      side="center"
      size="sm"
      headerBadge={<Puzzle className="size-4 text-[var(--bower-host-accent)]" />}
    >
      <div className="space-y-4">
        <div className="rounded-[10px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] p-4 text-[12.5px] leading-relaxed text-[var(--bower-host-ink-2)]">
          <div className="flex items-center gap-2 font-semibold text-[var(--bower-host-ink)]">
            <ShieldCheck className="size-4 text-[var(--bower-host-success)]" />
            <span>1 步完成浏览器剪藏配对</span>
          </div>
          <p className="mt-1.5">
            点击下方按钮获取本次配对码并自动写入剪贴板，然后切回 Chrome / Edge
            扩展弹窗粘贴即可开始收集网页设计图。
          </p>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-[9px] border border-[var(--bower-host-danger)]/35 bg-[var(--bower-host-danger-soft)] px-3.5 py-2.5 text-[12px] text-[var(--bower-host-danger)]"
          >
            {errorMsg}
          </div>
        )}

        {copiedInfo && (
          <div
            role="status"
            className="rounded-[9px] border border-[var(--bower-host-success)]/35 bg-[var(--bower-host-success-soft)] px-3.5 py-2.5 text-[12px] text-[var(--bower-host-ink)]"
          >
            <div className="flex items-center gap-1.5 font-semibold text-[var(--bower-host-success)]">
              <Check className="size-4" />
              <span>配对码已复制，请切回浏览器扩展粘贴完成配对</span>
            </div>
            <p className="mt-1 font-mono text-[11px] tabular-nums text-[var(--bower-host-ink-2)]">
              端口 {copiedInfo.port}
            </p>
          </div>
        )}

        <div className="flex flex-col gap-2 pt-1">
          <Button
            variant="primary"
            size="lg"
            loading={busy}
            className="w-full"
            onClick={() => void handleCopy()}
          >
            {copiedInfo ? <Check className="size-4" /> : <Copy className="size-4" />}
            <span>{busy ? "正在获取配对码…" : "一键复制配对码"}</span>
          </Button>
          <Button variant="soft" size="md" className="w-full" onClick={onClose}>
            完成
          </Button>
        </div>
      </div>
    </Drawer>
  );
}
