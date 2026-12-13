"use client";

import * as React from "react";
import {
  Check,
  Copy,
  Download,
  FolderOpen,
  Globe,
  Loader2,
  Puzzle,
  Sparkles,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { MagneticButton } from "@/components/smoothui/magnetic-button";
import {
  getApiErrorMessage,
  getExtensionDownloadUrl,
  getExtensionInfo,
  openBrowserExtensions,
  resolveApiUrl,
  type ExtensionBrowser,
  type ExtensionInfo,
  type OpenBrowserExtensionsResult,
} from "@/lib/api";
import type { CopyDictionary } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export interface BrowserExtensionPanelProps {
  copy: CopyDictionary;
  onStatusChange?: (status: {
    kind: "extension" | "copied" | "error";
    title: string;
    detail?: string;
  }) => void;
  className?: string;
  compact?: boolean;
}

function ChromeMark() {
  return (
    <span
      aria-hidden="true"
      className="flex size-5 shrink-0 items-center justify-center rounded-full bg-white/95 shadow-xs"
    >
      <Globe className="size-3.5 text-[#0071E3]" strokeWidth={2.2} />
    </span>
  );
}

function EdgeMark() {
  return (
    <span
      aria-hidden="true"
      className="flex size-5 shrink-0 items-center justify-center rounded-full bg-white/95 shadow-xs"
    >
      <Sparkles className="size-3.5 text-[#0078D4]" strokeWidth={2.2} />
    </span>
  );
}

function triggerZipDownload(url: string, filename: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export function BrowserExtensionPanel({
  copy,
  onStatusChange,
  className,
  compact = false,
}: BrowserExtensionPanelProps) {
  const [info, setInfo] = React.useState<ExtensionInfo | null>(null);
  const [isLoadingInfo, setIsLoadingInfo] = React.useState(true);
  const [busyBrowser, setBusyBrowser] = React.useState<ExtensionBrowser | "folder" | null>(null);
  const [copiedTarget, setCopiedTarget] = React.useState<string | null>(null);
  const [lastResult, setLastResult] = React.useState<OpenBrowserExtensionsResult | null>(null);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    async function load() {
      setIsLoadingInfo(true);
      try {
        const res = await getExtensionInfo();
        if (!cancelled) {
          setInfo(res.data);
          setErrorMessage(null);
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMessage(getApiErrorMessage(err));
        }
      } finally {
        if (!cancelled) {
          setIsLoadingInfo(false);
        }
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleCopyText(value: string, key: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedTarget(key);
      onStatusChange?.({
        kind: "copied",
        title: copy.actionCopied,
        detail: value,
      });
      window.setTimeout(() => {
        setCopiedTarget((current) => (current === key ? null : current));
      }, 1600);
    } catch {
      onStatusChange?.({
        kind: "error",
        title: copy.clipboardUnavailable,
      });
    }
  }

  async function handleInstall(browser: ExtensionBrowser) {
    setBusyBrowser(browser);
    setErrorMessage(null);

    const downloadPath =
      browser === "chrome"
        ? info?.download_url_chrome
        : info?.download_url_edge;
    const downloadUrl = downloadPath
      ? resolveApiUrl(downloadPath)
      : getExtensionDownloadUrl(browser);
    const version = info?.version ?? "0.1.0";
    triggerZipDownload(downloadUrl, `bower-extension-${browser}-v${version}.zip`);

    try {
      const response = await openBrowserExtensions(browser, true);
      setLastResult(response.data);
      const successTitle =
        browser === "chrome"
          ? copy.extensionInstallSuccessChrome
          : copy.extensionInstallSuccessEdge;
      onStatusChange?.({
        kind: "extension",
        title: successTitle,
        detail: response.data.extension_dir,
      });
    } catch (err) {
      const message = getApiErrorMessage(err);
      setErrorMessage(message);
      onStatusChange?.({
        kind: "error",
        title: copy.islandError,
        detail: message,
      });
    } finally {
      setBusyBrowser(null);
    }
  }

  async function handleRevealFolder() {
    setBusyBrowser("folder");
    setErrorMessage(null);
    try {
      const response = await openBrowserExtensions("chrome", true);
      setLastResult(response.data);
      onStatusChange?.({
        kind: "extension",
        title: copy.revealExtensionFolder,
        detail: response.data.extension_dir,
      });
    } catch (err) {
      setErrorMessage(getApiErrorMessage(err));
    } finally {
      setBusyBrowser(null);
    }
  }

  const chromeUrl = info?.chrome_extensions_url ?? "chrome://extensions";
  const edgeUrl = info?.edge_extensions_url ?? "edge://extensions";
  const unpackedDir = lastResult?.extension_dir ?? info?.unpacked_dir ?? "data/browser-extension/bower-extension-unpacked";

  return (
    <div className={cn("min-w-0 w-full space-y-4 overflow-hidden", className)}>
      {/* Primary One-Click Browser Buttons */}
      <div className={cn("grid min-w-0 w-full grid-cols-1 gap-2.5 sm:grid-cols-2", compact && "sm:grid-cols-2")}>
        <MagneticButton
          variant="primary"
          size="lg"
          disabled={busyBrowser !== null}
          onClick={() => void handleInstall("chrome")}
          className="h-12 min-w-0 w-full justify-between rounded-xl bg-[#0071E3] px-4 text-left text-white shadow-sm hover:brightness-105"
        >
          <span className="flex min-w-0 items-center gap-2.5">
            {busyBrowser === "chrome" ? (
              <Loader2 className="size-4 shrink-0 animate-spin" />
            ) : (
              <ChromeMark />
            )}
            <span className="truncate text-[13.5px] font-semibold">
              {copy.installChromeButton}
            </span>
          </span>
          <Download className="size-4 shrink-0 opacity-85" />
        </MagneticButton>

        <MagneticButton
          variant="dark"
          size="lg"
          disabled={busyBrowser !== null}
          onClick={() => void handleInstall("edge")}
          className="h-12 min-w-0 w-full justify-between rounded-xl bg-[#0F6CBD] px-4 text-left text-white shadow-sm hover:brightness-110 dark:bg-[#1982DB] dark:text-white"
        >
          <span className="flex min-w-0 items-center gap-2.5">
            {busyBrowser === "edge" ? (
              <Loader2 className="size-4 shrink-0 animate-spin" />
            ) : (
              <EdgeMark />
            )}
            <span className="truncate text-[13.5px] font-semibold">
              {copy.installEdgeButton}
            </span>
          </span>
          <Download className="size-4 shrink-0 opacity-85" />
        </MagneticButton>
      </div>

      {/* Quick URL Copy Pills & Unpacked Folder Bar */}
      <div className="min-w-0 w-full space-y-3 overflow-hidden rounded-xl border border-border bg-surface p-3.5">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopyText(chromeUrl, "chrome-url")}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-card px-3 font-mono text-[11.5px] font-medium text-foreground transition-colors hover:border-primary/40 hover:text-primary"
            >
              {copiedTarget === "chrome-url" ? (
                <Check className="size-3.5 text-success" />
              ) : (
                <Copy className="size-3.5 text-muted-foreground" />
              )}
              <span>{copy.copyChromeUrl}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleCopyText(edgeUrl, "edge-url")}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-card px-3 font-mono text-[11.5px] font-medium text-foreground transition-colors hover:border-primary/40 hover:text-primary"
            >
              {copiedTarget === "edge-url" ? (
                <Check className="size-3.5 text-success" />
              ) : (
                <Copy className="size-3.5 text-muted-foreground" />
              )}
              <span>{copy.copyEdgeUrl}</span>
            </button>
          </div>

          <button
            type="button"
            disabled={busyBrowser !== null}
            onClick={() => void handleRevealFolder()}
            className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-primary/10 px-3 text-[12px] font-medium text-primary transition-colors hover:bg-primary/18 disabled:opacity-50"
          >
            <FolderOpen className="size-3.5" />
            <span>{copy.revealExtensionFolder}</span>
          </button>
        </div>

        {/* Unpacked Path + Metadata */}
        <div className="flex min-w-0 w-full flex-col gap-1.5 overflow-hidden rounded-xl border border-border bg-card px-3 py-2.5">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <span className="truncate text-[11px] font-medium text-muted-foreground">
              {copy.extensionFolderLabel}
            </span>
            {info && (
              <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 font-mono text-[10.5px] text-muted-foreground">
                v{info.version} · {info.files.length} files
              </span>
            )}
          </div>
          <div className="flex min-w-0 items-center justify-between gap-2">
            <code className="block min-w-0 flex-1 truncate font-mono text-[11.5px] text-foreground">
              {isLoadingInfo ? "…" : unpackedDir}
            </code>
            <button
              type="button"
              onClick={() => void handleCopyText(unpackedDir, "unpacked-dir")}
              aria-label={copy.copy}
              className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-border bg-surface text-muted-foreground transition-colors hover:text-foreground"
            >
              {copiedTarget === "unpacked-dir" ? (
                <Check className="size-3.5 text-success" />
              ) : (
                <Copy className="size-3.5" />
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Visual 2-Step Guide */}
      <div className="min-w-0 w-full space-y-2.5 overflow-hidden rounded-xl border border-border bg-card p-4">
        <div className="flex items-center gap-2 text-[12.5px] font-semibold text-foreground">
          <Puzzle className="size-4 text-primary" />
          <span>{copy.extensionStepsTitle}</span>
        </div>
        <ol className="space-y-2 text-[12.5px] leading-relaxed text-muted-foreground">
          <li className="flex items-start gap-2.5">
            <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/12 font-mono text-[11px] font-semibold text-primary">
              1
            </span>
            <span>{copy.extensionStep1}</span>
          </li>
          <li className="flex items-start gap-2.5">
            <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/12 font-mono text-[11px] font-semibold text-primary">
              2
            </span>
            <span>{copy.extensionStep2}</span>
          </li>
        </ol>
        <p className="pt-1 text-[11.5px] text-muted-foreground/85">
          {copy.extensionBrowserNotFoundHint}
        </p>
      </div>

      {/* Live Action Steps or Error */}
      {lastResult && (
        <div className="rounded-xl border border-success/25 bg-success/10 px-3.5 py-2.5 text-[12px] text-foreground">
          <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
            <span>
              {lastResult.browser === "chrome"
                ? copy.extensionInstallSuccessChrome
                : copy.extensionInstallSuccessEdge}
            </span>
            <a
              href={getExtensionDownloadUrl(lastResult.browser)}
              download={lastResult.zip_filename}
              className="inline-flex items-center gap-1 font-mono text-[11px] text-primary hover:underline"
            >
              <Download className="size-3" />
              <span>{copy.extensionDownloadFallback}</span>
            </a>
          </div>
        </div>
      )}

      {errorMessage && (
        <p role="alert" className="rounded-xl border border-destructive/25 bg-destructive/10 px-3.5 py-2 text-[12px] text-destructive">
          {errorMessage}
        </p>
      )}
    </div>
  );
}

export function BrowserExtensionDialog({
  open,
  onOpenChange,
  copy,
  onStatusChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  copy: CopyDictionary;
  onStatusChange?: BrowserExtensionPanelProps["onStatusChange"];
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-full overflow-hidden rounded-2xl border border-border-strong bg-card p-6 shadow-2xl sm:max-w-[540px]">
        <DialogHeader className="space-y-1.5 text-left">
          <div className="inline-flex w-fit items-center gap-1.5 rounded-full bg-primary/10 px-2.5 py-0.5 text-[11px] font-semibold text-primary">
            <Puzzle className="size-3" />
            <span>{copy.extensionCenterButton}</span>
          </div>
          <DialogTitle className="font-headline text-xl font-semibold tracking-tight text-foreground">
            {copy.extensionDialogTitle}
          </DialogTitle>
          <DialogDescription className="text-[13px] leading-relaxed text-muted-foreground">
            {copy.extensionDialogSubtitle}
          </DialogDescription>
        </DialogHeader>

        <BrowserExtensionPanel copy={copy} onStatusChange={onStatusChange} className="mt-1" />
      </DialogContent>
    </Dialog>
  );
}
