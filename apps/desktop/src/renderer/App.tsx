import type { AppInfo, BowerDeepLink, VaultStatus } from "@bower/shared";
import { FolderOpen, Layers, Moon, RefreshCw, ShieldCheck, Sun } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { getHostBridge, hasHostBridge } from "@/lib/host-bridge";
import { cn } from "@/lib/utils";

export function App() {
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [vaultStatus, setVaultStatus] = useState<VaultStatus | null>(null);
  const [lastDeepLink, setLastDeepLink] = useState<BowerDeepLink | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [darkMode, setDarkMode] = useState(false);

  const loadSnapshot = useCallback(async () => {
    if (!hasHostBridge()) {
      setErrorMsg("Running without Electron preload bridge (window.bowerBridge missing).");
      return;
    }
    try {
      const bridge = getHostBridge();
      const [info, status] = await Promise.all([bridge.app.getInfo(), bridge.vault.getStatus()]);
      setAppInfo(info);
      setVaultStatus(status);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void loadSnapshot();
    if (!hasHostBridge()) {
      return;
    }
    const bridge = getHostBridge();
    return bridge.app.onDeepLink((link) => {
      setLastDeepLink(link);
    });
  }, [loadSnapshot]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
  }, [darkMode]);

  const handleSelectVault = async () => {
    if (!hasHostBridge()) return;
    setBusy(true);
    try {
      const bridge = getHostBridge();
      const picked = await bridge.vault.selectVaultDirectory();
      if (!picked.canceled && picked.vaultDir) {
        const next = await bridge.vault.openVault({
          vaultDir: picked.vaultDir,
          createIfMissing: true,
        });
        setVaultStatus(next);
      }
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRebuildIndex = async () => {
    if (!hasHostBridge()) return;
    setBusy(true);
    try {
      const bridge = getHostBridge();
      await bridge.vault.rebuildIndex();
      const next = await bridge.vault.getStatus();
      setVaultStatus(next);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="min-h-screen bg-background text-foreground px-6 py-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border bg-card px-6 py-5 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-primary-foreground">
              <Layers className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-semibold tracking-tight">Bower v3 Clean Slate</h1>
              <p className="text-xs text-muted-foreground">
                Three-layer Vault SSOT + OS-external SQLite FTS5 &amp; Thumbnails + Keychain/DPAPI
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setDarkMode((prev) => !prev)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium",
                "hover:bg-muted transition-colors cursor-pointer",
              )}
            >
              {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              {darkMode ? "Studio Light" : "Pro Dark"}
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSelectVault()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50 cursor-pointer"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              Open Vault
            </button>

            <button
              type="button"
              disabled={busy || !vaultStatus?.isOpen}
              onClick={() => void handleRebuildIndex()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Rebuild Index
            </button>
          </div>
        </header>

        {errorMsg ? (
          <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {errorMsg}
          </div>
        ) : null}

        <section className="grid gap-4 md:grid-cols-2">
          <div className="rounded-2xl border border-border bg-card p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-medium">
              <ShieldCheck className="h-4 w-4 text-primary" />
              <span>Desktop Runtime</span>
            </div>
            {appInfo ? (
              <dl className="grid grid-cols-2 gap-y-2 text-xs">
                <dt className="text-muted-foreground">App Version</dt>
                <dd className="font-mono text-right">{appInfo.version}</dd>
                <dt className="text-muted-foreground">Electron</dt>
                <dd className="font-mono text-right">{appInfo.electronVersion}</dd>
                <dt className="text-muted-foreground">Node.js</dt>
                <dd className="font-mono text-right">{appInfo.nodeVersion}</dd>
                <dt className="text-muted-foreground">Platform</dt>
                <dd className="font-mono text-right">
                  {appInfo.platform} ({appInfo.arch})
                </dd>
              </dl>
            ) : (
              <p className="text-xs text-muted-foreground">Loading runtime status…</p>
            )}
          </div>

          <div className="rounded-2xl border border-border bg-card p-5 space-y-3">
            <div className="text-sm font-medium">Vault &amp; External Index</div>
            {vaultStatus ? (
              <div className="space-y-2 text-xs">
                <div className="flex justify-between gap-4">
                  <span className="text-muted-foreground">Vault Name</span>
                  <span className="font-medium">{vaultStatus.manifest?.name ?? "—"}</span>
                </div>
                <div>
                  <div className="text-muted-foreground">SSOT Vault Dir</div>
                  <div className="mt-0.5 truncate font-mono text-[11px]">
                    {vaultStatus.vaultDir ?? "Not open"}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">OS Cache Dir</div>
                  <div className="mt-0.5 truncate font-mono text-[11px]">
                    {vaultStatus.cacheDir ?? "—"}
                  </div>
                </div>
                <div className="grid grid-cols-4 gap-2 pt-2 text-center">
                  <div className="rounded-lg bg-surface p-2">
                    <div className="font-mono text-sm font-semibold">
                      {vaultStatus.counts.inspirations}
                    </div>
                    <div className="text-[11px] text-muted-foreground">Inspirations</div>
                  </div>
                  <div className="rounded-lg bg-surface p-2">
                    <div className="font-mono text-sm font-semibold">
                      {vaultStatus.counts.boards}
                    </div>
                    <div className="text-[11px] text-muted-foreground">Boards</div>
                  </div>
                  <div className="rounded-lg bg-surface p-2">
                    <div className="font-mono text-sm font-semibold">
                      {vaultStatus.counts.tastes}
                    </div>
                    <div className="text-[11px] text-muted-foreground">Tastes</div>
                  </div>
                  <div className="rounded-lg bg-surface p-2">
                    <div className="font-mono text-sm font-semibold">
                      {vaultStatus.counts.components}
                    </div>
                    <div className="text-[11px] text-muted-foreground">Components</div>
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">Loading vault status…</p>
            )}
          </div>
        </section>

        {lastDeepLink ? (
          <section className="rounded-2xl border border-border bg-card p-4 text-xs space-y-1">
            <div className="font-medium">Last Deep Link</div>
            <pre className="overflow-auto font-mono text-[11px] text-muted-foreground">
              {JSON.stringify(lastDeepLink, null, 2)}
            </pre>
          </section>
        ) : null}
      </div>
    </main>
  );
}
