import type { AppInfo, ExtensionBridgeStatus, PerfDiagnostics, VaultStatus } from "@bower/shared";
import { ChevronDown, RefreshCw, Save } from "lucide-react";
import * as React from "react";
import { Button, Input } from "@/components/ui";
import { getHostBridge, hasHostBridge } from "@/lib/host-bridge";
import { getPerfDiagnostics } from "@/lib/host-bridge-adapter";
import { cn, formatShortDate } from "@/lib/utils";

function formatPerfMs(val: number | null | undefined): string {
  return typeof val === "number" && Number.isFinite(val) ? `${val.toFixed(1)} ms` : "—";
}

function formatPerfBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export interface AdvancedDiagnosticsSectionProps {
  bridgeAvailable: boolean;
  appInfo: AppInfo | null;
  vaultStatus: VaultStatus | null;
  extensionStatus: ExtensionBridgeStatus | null;
  onSaveBridgePort: (port: number) => Promise<void>;
  onRebuildIndex: () => Promise<void>;
  busyAction: string | null;
}

/**
 * Collapsible engineering & diagnostics panel. Collapsed by default so technical details
 * (Vault paths, SQLite FTS5, Electron runtime, Server ID, perf telemetry) stay off the main UI.
 */
export function AdvancedDiagnosticsSection({
  bridgeAvailable,
  appInfo,
  vaultStatus,
  extensionStatus,
  onSaveBridgePort,
  onRebuildIndex,
  busyAction,
}: AdvancedDiagnosticsSectionProps) {
  const [expanded, setExpanded] = React.useState(false);
  const [portDraft, setPortDraft] = React.useState(String(extensionStatus?.port ?? 39482));
  const [perfData, setPerfData] = React.useState<PerfDiagnostics | null>(null);
  const [loadingPerf, setLoadingPerf] = React.useState(false);

  React.useEffect(() => {
    if (extensionStatus?.port) {
      setPortDraft(String(extensionStatus.port));
    }
  }, [extensionStatus?.port]);

  const loadPerf = React.useCallback(async () => {
    if (!hasHostBridge()) return;
    setLoadingPerf(true);
    try {
      const snap = await getPerfDiagnostics(getHostBridge());
      setPerfData(snap);
    } finally {
      setLoadingPerf(false);
    }
  }, []);

  React.useEffect(() => {
    if (expanded && bridgeAvailable) {
      void loadPerf();
    }
  }, [bridgeAvailable, expanded, loadPerf]);

  const parsedPort = Number.parseInt(portDraft.trim(), 10);
  const validPort = Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535;

  return (
    <section className="border-t border-[var(--bower-host-border)] pt-4">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[8px] px-2 py-2 text-left text-[13px] font-medium text-[var(--bower-host-ink-2)] hover:bg-[var(--bower-host-well)] hover:text-[var(--bower-host-ink)] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
      >
        <span>高级与诊断</span>
        <ChevronDown
          className={cn(
            "size-4 text-[var(--bower-host-ink-3)] transition-transform duration-150",
            expanded && "rotate-180",
          )}
        />
      </button>

      {expanded && (
        <div className="mt-3 space-y-4 rounded-[10px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] p-4">
          {/* Storage & FTS5 Index */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="label-voice">存储路径与全文索引</span>
              <Button
                variant="soft"
                size="xs"
                disabled={!bridgeAvailable || !vaultStatus?.isOpen || busyAction !== null}
                loading={busyAction === "rebuild"}
                onClick={() => void onRebuildIndex()}
              >
                <RefreshCw className="size-3.5" />
                <span>重建检索索引</span>
              </Button>
            </div>

            <dl className="grid gap-2 text-[11.5px]">
              <div className="rounded-[7px] bg-[var(--bower-host-well)] px-3 py-2">
                <dt className="text-[var(--bower-host-ink-3)]">Vault 目录 (SSOT)</dt>
                <dd className="mt-0.5 truncate font-mono text-[var(--bower-host-ink)]">
                  {vaultStatus?.vaultDir ?? "—"}
                </dd>
              </div>
              <div className="rounded-[7px] bg-[var(--bower-host-well)] px-3 py-2">
                <dt className="text-[var(--bower-host-ink-3)]">OS Cache 隔离目录</dt>
                <dd className="mt-0.5 truncate font-mono text-[var(--bower-host-ink)]">
                  {vaultStatus?.cacheDir ?? "—"}
                </dd>
              </div>
              <div className="rounded-[7px] bg-[var(--bower-host-well)] px-3 py-2">
                <dt className="text-[var(--bower-host-ink-3)]">SQLite FTS5 索引</dt>
                <dd className="mt-0.5 truncate font-mono text-[var(--bower-host-ink)]">
                  {vaultStatus?.indexDbPath ?? "—"}
                </dd>
              </div>
            </dl>
          </div>

          <div className="h-px bg-[var(--bower-host-border)]" />

          {/* Extension Localhost Encrypted Bridge Details */}
          <div className="space-y-2.5">
            <span className="label-voice block">Localhost Encrypted Bridge</span>
            <div className="grid grid-cols-2 gap-2 text-[11.5px]">
              <div className="rounded-[7px] bg-[var(--bower-host-well)] px-3 py-2">
                <div className="text-[var(--bower-host-ink-3)]">监听地址</div>
                <div className="mt-0.5 font-mono tabular-nums text-[var(--bower-host-ink)]">
                  {extensionStatus
                    ? `${extensionStatus.host}:${extensionStatus.port}`
                    : "127.0.0.1:39482"}
                </div>
              </div>
              <div className="rounded-[7px] bg-[var(--bower-host-well)] px-3 py-2">
                <div className="text-[var(--bower-host-ink-3)]">已连接客户端 / 最近剪藏</div>
                <div className="mt-0.5 truncate font-mono tabular-nums text-[var(--bower-host-ink)]">
                  {extensionStatus?.activeClientCount ?? 0} ·{" "}
                  {extensionStatus?.lastClipAt
                    ? formatShortDate(extensionStatus.lastClipAt)
                    : "尚无记录"}
                </div>
              </div>
              <div className="col-span-2 rounded-[7px] bg-[var(--bower-host-well)] px-3 py-2">
                <div className="text-[var(--bower-host-ink-3)]">Server ID</div>
                <div className="mt-0.5 truncate font-mono text-[var(--bower-host-ink)]">
                  {extensionStatus?.serverId ?? "—"}
                </div>
              </div>
            </div>

            <div className="flex items-end gap-2">
              <div className="w-36 space-y-1">
                <label
                  htmlFor="bridge-port-input"
                  className="text-[11.5px] font-medium text-[var(--bower-host-ink-2)]"
                >
                  桥接端口 (1024-65535)
                </label>
                <Input
                  id="bridge-port-input"
                  inputSize="sm"
                  type="number"
                  min={1024}
                  max={65535}
                  invalid={!validPort}
                  value={portDraft}
                  onChange={(e) => setPortDraft(e.target.value)}
                  disabled={!bridgeAvailable || busyAction !== null}
                  className="font-mono tabular-nums"
                />
              </div>
              <Button
                variant="soft"
                size="sm"
                disabled={!bridgeAvailable || !validPort || busyAction !== null}
                onClick={() => void onSaveBridgePort(parsedPort)}
              >
                <Save className="size-3.5" />
                <span>应用端口</span>
              </Button>
            </div>
          </div>

          <div className="h-px bg-[var(--bower-host-border)]" />

          {/* Performance Telemetry & Runtime Info */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="label-voice">运行版本与性能遥测</span>
              <Button
                variant="ghost"
                size="xs"
                disabled={!bridgeAvailable || loadingPerf}
                onClick={() => void loadPerf()}
              >
                <RefreshCw className="size-3" />
                <span>刷新遥测</span>
              </Button>
            </div>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11.5px]">
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--bower-host-ink-3)]">App Version</dt>
                <dd className="font-mono tabular-nums">{appInfo?.version ?? "—"}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--bower-host-ink-3)]">Electron</dt>
                <dd className="font-mono tabular-nums">{appInfo?.electronVersion ?? "—"}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--bower-host-ink-3)]">Node.js</dt>
                <dd className="font-mono tabular-nums">{appInfo?.nodeVersion ?? "—"}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--bower-host-ink-3)]">Platform</dt>
                <dd className="font-mono">
                  {appInfo ? `${appInfo.platform} (${appInfo.arch})` : "—"}
                </dd>
              </div>
            </dl>

            {perfData && (
              <div className="space-y-2 rounded-[7px] bg-[var(--bower-host-well)] p-2.5 text-[11px]">
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4">
                  <div>
                    <div className="text-[var(--bower-host-ink-3)]">whenReady</div>
                    <div className="font-mono tabular-nums text-[var(--bower-host-ink)]">
                      {formatPerfMs(perfData.coldStart.whenReadyMs)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--bower-host-ink-3)]">windowCreated</div>
                    <div className="font-mono tabular-nums text-[var(--bower-host-ink)]">
                      {formatPerfMs(perfData.coldStart.windowCreatedMs)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--bower-host-ink-3)]">readyToShow</div>
                    <div className="font-mono tabular-nums text-[var(--bower-host-ink)]">
                      {formatPerfMs(perfData.coldStart.readyToShowMs)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--bower-host-ink-3)]">didFinishLoad</div>
                    <div className="font-mono tabular-nums text-[var(--bower-host-ink)]">
                      {formatPerfMs(perfData.coldStart.didFinishLoadMs)}
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 border-t border-[var(--bower-host-border)] pt-2 sm:grid-cols-4">
                  <div>
                    <div className="text-[var(--bower-host-ink-3)]">媒体缓存命中率</div>
                    <div className="font-mono tabular-nums text-[var(--bower-host-ink)]">
                      {perfData.media.hits + perfData.media.misses > 0
                        ? `${Math.round((perfData.media.hits / (perfData.media.hits + perfData.media.misses)) * 100)}% (${perfData.media.hits}/${perfData.media.hits + perfData.media.misses})`
                        : "0% (0/0)"}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--bower-host-ink-3)]">热命中 p95</div>
                    <div className="font-mono tabular-nums text-[var(--bower-host-ink)]">
                      {formatPerfMs(perfData.media.hitP95Ms)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--bower-host-ink-3)]">缩略图 LRU</div>
                    <div className="font-mono tabular-nums text-[var(--bower-host-ink)]">
                      {perfData.media.lruSize} / {perfData.media.lruCapacity}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--bower-host-ink-3)]">IPC 调用 / 载荷</div>
                    <div className="font-mono tabular-nums text-[var(--bower-host-ink)]">
                      {perfData.ipc.totalCalls} 次 · {formatPerfBytes(perfData.ipc.totalBytes)}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
