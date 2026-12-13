"use client";

import * as React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  Activity,
  Check,
  ChevronDown,
  Copy,
  Download,
  FolderOpen,
  Info,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { useBowerShell } from "@/components/layout/app-shell";
import { SegmentedControl } from "@/components/smoothui/segmented-control";
import { SmoothSelect, type SmoothSelectOption } from "@/components/smoothui/smooth-select";
import { SmoothSwitch } from "@/components/smoothui/smooth-switch";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  clearDiagnosticLogs,
  getApiErrorMessage,
  getDiagnosticBundleDownloadUrl,
  getDiagnosticLogEntries,
  getDiagnosticsSettings,
  openDiagnosticsFolder,
  updateDiagnosticsSettings,
  type CrashSnapshotRecord,
  type DiagnosticBundleType,
  type DiagnosticLogEntry,
  type DiagnosticsClearTarget,
  type DiagnosticsFolderTarget,
  type DiagnosticsSettings,
  type LogLevel,
} from "@/lib/api";
import { formatUtcTimestamp } from "@/lib/format";
import { getDictionary, type CopyDictionary } from "@/lib/i18n";
import { trackEvent, updateTelemetryConfig } from "@/lib/telemetry";
import { cn } from "@/lib/utils";

export interface DiagnosticsSettingsCardProps {
  copy?: CopyDictionary;
  initialSettings?: DiagnosticsSettings | null;
  onStatusChange?: (status: {
    kind: "copied" | "extension" | "error";
    title: string;
    detail?: string;
  }) => void;
  className?: string;
  compact?: boolean;
}

type SourceFilter = "all" | "backend" | "frontend" | "extension" | "desktop";
type ConsoleTab = "logs" | "crashes";

const DEFAULT_SETTINGS: DiagnosticsSettings = {
  log_level: "info",
  max_size_mb: 1024,
  record_diagnostics: true,
  auto_save_crash_logs: true,
  updated_at: "",
  storage: {
    logs_dir: "data/logs",
    crashes_dir: "data/crashes",
    bundles_dir: "data/diagnostics-bundles",
    logs_size_bytes: 0,
    crashes_size_bytes: 0,
    bundles_size_bytes: 0,
    total_size_bytes: 0,
    total_size_mb: 0,
    log_file_count: 0,
    crash_count: 0,
    latest_crash_at: null,
  },
};

const SIZE_PRESETS_MB = [256, 512, 1024, 2048] as const;

function levelBadgeClasses(level: string): string {
  switch (level.toLowerCase()) {
    case "fatal":
    case "error":
      return "bg-[#FF3B30]/12 text-[#D70015] border-[#FF3B30]/25 dark:bg-[#FF453A]/18 dark:text-[#FF6961] dark:border-[#FF453A]/30";
    case "warn":
      return "bg-[#FF9500]/12 text-[#B25E00] border-[#FF9500]/25 dark:bg-[#FF9F0A]/18 dark:text-[#FFD60A] dark:border-[#FF9F0A]/30";
    case "info":
      return "bg-[#0071E3]/10 text-[#0071E3] border-[#0071E3]/25 dark:bg-[#2997FF]/18 dark:text-[#64B5FF] dark:border-[#2997FF]/30";
    default:
      return "bg-muted text-muted-foreground border-border";
  }
}

function parseDownloadFilename(headerValue: string | null, bundleType: DiagnosticBundleType): string {
  if (headerValue) {
    const match = /filename\*?=(?:UTF-8''|")?([^";\r\n]+)"?/i.exec(headerValue);
    if (match?.[1]) {
      return decodeURIComponent(match[1].trim());
    }
  }
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  return bundleType === "crash"
    ? `bower-crash-report-${stamp}.zip`
    : `bower-diagnostic-bundle-${stamp}.zip`;
}

function formatBytesToLabel(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function DiagnosticsSettingsCard({
  copy: providedCopy,
  initialSettings,
  onStatusChange,
  className,
  compact = false,
}: DiagnosticsSettingsCardProps) {
  const copy = useMemo(() => providedCopy ?? getDictionary("zh-CN"), [providedCopy]);
  const prefersReducedMotion = useReducedMotion();
  const { setIslandState } = useBowerShell();

  const [settings, setSettings] = useState<DiagnosticsSettings>(initialSettings ?? DEFAULT_SETTINGS);
  const [sizeInput, setSizeInput] = useState<string>(
    String(initialSettings?.max_size_mb ?? DEFAULT_SETTINGS.max_size_mb),
  );
  const [isLoadingSettings, setIsLoadingSettings] = useState<boolean>(!initialSettings);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [isBusyAction, setIsBusyAction] = useState<boolean>(false);
  const [showPrivacyPopover, setShowPrivacyPopover] = useState<boolean>(false);
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const [isConsoleOpen, setIsConsoleOpen] = useState<boolean>(false);
  const [consoleTab, setConsoleTab] = useState<ConsoleTab>("logs");
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [entries, setEntries] = useState<DiagnosticLogEntry[]>([]);
  const [crashes, setCrashes] = useState<CrashSnapshotRecord[]>([]);
  const [isLoadingConsole, setIsLoadingConsole] = useState<boolean>(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const privacyPopoverRef = useRef<HTMLDivElement | null>(null);

  const logLevelOptions = useMemo<SmoothSelectOption<LogLevel>[]>(
    () => [
      { value: "off", label: copy.diagnosticsLevelOff },
      { value: "error", label: copy.diagnosticsLevelError },
      { value: "warn", label: copy.diagnosticsLevelWarn },
      { value: "info", label: copy.diagnosticsLevelInfo },
      { value: "debug", label: copy.diagnosticsLevelDebug },
      { value: "trace", label: copy.diagnosticsLevelTrace },
    ],
    [
      copy.diagnosticsLevelDebug,
      copy.diagnosticsLevelError,
      copy.diagnosticsLevelInfo,
      copy.diagnosticsLevelOff,
      copy.diagnosticsLevelTrace,
      copy.diagnosticsLevelWarn,
    ],
  );

  const notify = useCallback(
    (kind: "copied" | "extension" | "error", title: string, detail?: string) => {
      if (onStatusChange) {
        onStatusChange({ kind, title, detail });
        return;
      }
      setIslandState(
        {
          status: kind === "error" ? "error" : kind,
          title,
          detail,
        },
        3200,
      );
    },
    [onStatusChange, setIslandState],
  );

  const applySettingsState = useCallback((next: DiagnosticsSettings) => {
    setSettings(next);
    setSizeInput(String(next.max_size_mb));
    updateTelemetryConfig({
      logLevel: next.log_level,
      recordDiagnostics: next.record_diagnostics,
      autoSaveCrashLogs: next.auto_save_crash_logs,
    });
  }, []);

  const refreshSettings = useCallback(async () => {
    try {
      const response = await getDiagnosticsSettings();
      applySettingsState(response.data);
      setInlineError(null);
    } catch {
      // Allow graceful offline / preview fallback without noisy error banners on initial mount
    } finally {
      setIsLoadingSettings(false);
    }
  }, [applySettingsState]);

  const refreshConsoleData = useCallback(async (sourceOverride?: SourceFilter) => {
    const activeSource = sourceOverride ?? sourceFilter;
    setIsLoadingConsole(true);
    try {
      const response = await getDiagnosticLogEntries({
        source: activeSource === "all" ? undefined : activeSource,
        limit: 80,
      });
      setEntries(response.data.entries);
      setCrashes(response.data.crashes);
      setInlineError(null);
    } catch (fetchError) {
      setInlineError(getApiErrorMessage(fetchError));
    } finally {
      setIsLoadingConsole(false);
    }
  }, [sourceFilter]);

  useEffect(() => {
    if (initialSettings) {
      applySettingsState(initialSettings);
    } else {
      void refreshSettings();
    }
  }, [applySettingsState, initialSettings, refreshSettings]);

  useEffect(() => {
    if (!isConsoleOpen) {
      return;
    }
    void refreshConsoleData(sourceFilter);
  }, [isConsoleOpen, refreshConsoleData, sourceFilter]);

  useEffect(() => {
    if (!showPrivacyPopover) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (privacyPopoverRef.current && event.target instanceof Node && !privacyPopoverRef.current.contains(event.target)) {
        setShowPrivacyPopover(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setShowPrivacyPopover(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [showPrivacyPopover]);

  async function commitSettingsPatch(patch: Partial<Pick<DiagnosticsSettings, "log_level" | "max_size_mb" | "record_diagnostics" | "auto_save_crash_logs">>) {
    setIsSaving(true);
    setInlineError(null);
    setInlineNotice(null);
    const previous = settings;
    const optimistic = { ...settings, ...patch };
    applySettingsState(optimistic);

    try {
      const result = await updateDiagnosticsSettings(patch);
      applySettingsState(result.data);
      setInlineNotice(copy.diagnosticsStatusSaved);
      notify("copied", copy.diagnosticsStatusSaved);
      trackEvent("diagnostics.settings", "Updated diagnostics settings", {
        level: "info",
        context: patch,
      });
    } catch (updateError) {
      applySettingsState(previous);
      const message = getApiErrorMessage(updateError);
      setInlineError(message);
      notify("error", copy.islandError, message);
    } finally {
      setIsSaving(false);
    }
  }

  function handleCommitSizeCap() {
    const parsed = Number.parseInt(sizeInput.trim(), 10);
    if (Number.isNaN(parsed) || parsed < 10 || parsed > 20480) {
      setInlineError(copy.diagnosticsSizeInvalidHint);
      setSizeInput(String(settings.max_size_mb));
      return;
    }
    if (parsed === settings.max_size_mb) {
      return;
    }
    void commitSettingsPatch({ max_size_mb: parsed });
  }

  async function handleOpenFolder(target: DiagnosticsFolderTarget) {
    setIsBusyAction(true);
    setInlineError(null);
    try {
      const res = await openDiagnosticsFolder(target);
      setInlineNotice(`${copy.diagnosticsStatusFolderOpened}: ${res.data.path}`);
      notify("extension", copy.diagnosticsStatusFolderOpened, res.data.path);
    } catch (openError) {
      const message = getApiErrorMessage(openError);
      setInlineError(message);
      notify("error", copy.islandError, message);
    } finally {
      setIsBusyAction(false);
    }
  }

  async function handleDownloadBundle(bundleType: DiagnosticBundleType) {
    setIsBusyAction(true);
    setInlineError(null);
    setInlineNotice(null);
    try {
      const url = getDiagnosticBundleDownloadUrl(bundleType);
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const blob = await response.blob();
      const filename = parseDownloadFilename(response.headers.get("content-disposition"), bundleType);
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = filename;
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);

      setInlineNotice(`${copy.diagnosticsStatusBundleReady}: ${filename}`);
      notify("copied", copy.diagnosticsStatusBundleReady, filename);
      trackEvent("diagnostics.export", `Downloaded ${bundleType} diagnostic bundle`, {
        level: "info",
        context: { bundleType, filename },
      });
    } catch (downloadError) {
      const message = downloadError instanceof Error ? downloadError.message : copy.islandError;
      setInlineError(message);
      notify("error", copy.islandError, message);
    } finally {
      setIsBusyAction(false);
    }
  }

  async function handleClear(target: DiagnosticsClearTarget) {
    setIsBusyAction(true);
    setInlineError(null);
    try {
      const result = await clearDiagnosticLogs(target);
      applySettingsState(result.data);
      setInlineNotice(copy.diagnosticsStatusCleared);
      notify("copied", copy.diagnosticsStatusCleared);
      if (isConsoleOpen) {
        await refreshConsoleData();
      }
    } catch (clearError) {
      const message = getApiErrorMessage(clearError);
      setInlineError(message);
      notify("error", copy.islandError, message);
    } finally {
      setIsBusyAction(false);
    }
  }

  async function handleCopyJson(payload: unknown, markerId: string) {
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      setCopiedId(markerId);
      notify("copied", copy.diagnosticsStatusJsonCopied);
      window.setTimeout(() => setCopiedId((prev) => (prev === markerId ? null : prev)), 1500);
    } catch {
      notify("error", copy.islandError);
    }
  }

  return (
    <section
      className={cn(
        "smooth-card min-w-0 rounded-2xl border border-border bg-card",
        compact ? "p-4 sm:p-5" : "p-5 sm:p-6",
        className,
      )}
    >
      {/* Card Header */}
      <div className="mb-4 flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#0071E3]/12 text-[#0071E3] dark:bg-[#2997FF]/20 dark:text-[#2997FF]">
            <Activity size={18} strokeWidth={1.85} />
          </div>
          <div className="min-w-0 space-y-0.5">
            <h2 className="font-headline text-[17px] font-semibold tracking-tight text-foreground">
              {copy.diagnosticsSectionTitle}
            </h2>
            <p className="max-w-2xl text-[13px] leading-relaxed text-muted-foreground">
              {copy.diagnosticsSectionDesc}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-1 font-mono text-[11px] text-muted-foreground">
            {isLoadingSettings ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <ShieldCheck className="size-3 text-[#34C759]" />
            )}
            <span>
              {copy.diagnosticsStorageUsedPrefix} {settings.storage.total_size_mb.toFixed(2)} MB
            </span>
          </span>
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-mono text-[11px] font-medium",
              settings.storage.crash_count > 0
                ? "border-[#FF9500]/30 bg-[#FF9500]/10 text-[#B25E00] dark:border-[#FF9F0A]/35 dark:bg-[#FF9F0A]/15 dark:text-[#FFD60A]"
                : "border-border bg-surface text-muted-foreground",
            )}
          >
            {settings.storage.crash_count} {copy.diagnosticsCrashCountSuffix}
          </span>
        </div>
      </div>

      {/* 5-Row SmoothUI Grouped Settings Card */}
      <div className="divide-y divide-border overflow-visible rounded-xl border border-border bg-surface/75">
        {/* Row 1: Log Level */}
        <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-[13.5px] font-medium text-foreground">{copy.diagnosticsLogLevelTitle}</p>
            <p className="text-[12px] text-muted-foreground">{copy.diagnosticsLogLevelDesc}</p>
          </div>

          <SmoothSelect<LogLevel>
            size="sm"
            value={settings.log_level}
            disabled={isSaving}
            ariaLabel={copy.diagnosticsLogLevelTitle}
            onValueChange={(nextLevel) => void commitSettingsPatch({ log_level: nextLevel })}
            options={logLevelOptions}
            className="w-full sm:w-44"
          />
        </div>

        {/* Row 2: Total Log Size Cap + Preset Pills */}
        <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 space-y-1">
            <p className="text-[13.5px] font-medium text-foreground">{copy.diagnosticsMaxSizeTitle}</p>
            <p className="text-[12px] text-muted-foreground">{copy.diagnosticsMaxSizeDesc}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {SIZE_PRESETS_MB.map((presetMb) => {
                const isPresetActive = settings.max_size_mb === presetMb;
                return (
                  <button
                    key={presetMb}
                    type="button"
                    disabled={isSaving}
                    onClick={() => void commitSettingsPatch({ max_size_mb: presetMb })}
                    className={cn(
                      "cursor-pointer rounded-md border px-2 py-1 font-mono text-[11px] font-medium transition-colors duration-150 disabled:pointer-events-none disabled:opacity-50",
                      isPresetActive
                        ? "border-primary/45 bg-primary/10 text-primary"
                        : "border-border bg-card text-muted-foreground hover:border-border-strong hover:text-foreground",
                    )}
                  >
                    {presetMb} MB
                  </button>
                );
              })}
            </div>

            <div className="smooth-well flex items-center overflow-hidden rounded-lg border border-input focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/45">
              <input
                type="number"
                min={10}
                max={20480}
                step={16}
                disabled={isSaving}
                aria-label={copy.diagnosticsMaxSizeTitle}
                value={sizeInput}
                onChange={(event) => setSizeInput(event.target.value)}
                onBlur={handleCommitSizeCap}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.currentTarget.blur();
                  }
                }}
                className="h-8.5 w-20 bg-transparent px-2.5 text-right font-mono text-[13px] font-medium text-foreground outline-none disabled:opacity-50"
              />
              <span className="border-l border-border bg-muted/60 px-2.5 py-2 font-mono text-[11px] font-semibold text-muted-foreground">
                MB
              </span>
            </div>
          </div>
        </div>

        {/* Row 3: Record Diagnostics */}
        <div className="flex items-center justify-between gap-4 px-4 py-3.5">
          <div className="min-w-0">
            <p className="text-[13.5px] font-medium text-foreground">{copy.diagnosticsRecordTitle}</p>
            <p className="text-[12px] text-muted-foreground">{copy.diagnosticsRecordDesc}</p>
          </div>

          <SmoothSwitch
            checked={settings.record_diagnostics}
            disabled={isSaving}
            ariaLabel={copy.diagnosticsRecordTitle}
            onCheckedChange={(next) => void commitSettingsPatch({ record_diagnostics: next })}
          />
        </div>

        {/* Row 4: Save Diagnostic Bundle ([ Open ▾ ] + [ Clear ▾ ] + [ Save ]) */}
        <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-[13.5px] font-medium text-foreground">{copy.diagnosticsBundleTitle}</p>
            <p className="text-[12px] text-muted-foreground">{copy.diagnosticsBundleDesc}</p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {/* Split Outline Button: [ 📁 打开 ▾ ] */}
            <div className="inline-flex h-8 items-center overflow-hidden rounded-lg border border-border bg-card text-foreground shadow-xs">
              <button
                type="button"
                disabled={isBusyAction}
                onClick={() => void handleOpenFolder("logs")}
                className="inline-flex h-full cursor-pointer items-center gap-1.5 px-2.5 text-[12.5px] font-medium transition-colors duration-150 hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
              >
                <FolderOpen className="size-3.5 text-muted-foreground" />
                <span>{copy.diagnosticsOpenButton}</span>
              </button>

              <span className="h-4 w-px bg-border" aria-hidden="true" />

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    disabled={isBusyAction}
                    aria-label={copy.diagnosticsOpenButton}
                    className="inline-flex h-full cursor-pointer items-center justify-center px-1.5 text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <ChevronDown className="size-3.5" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56 rounded-xl p-1.5">
                  <DropdownMenuItem onSelect={() => void handleOpenFolder("logs")} className="rounded-lg">
                    <FolderOpen className="size-3.5" />
                    <span>
                      {copy.diagnosticsOpenButton === "Open"
                        ? "Open Regular Logs (logs/)"
                        : "打开常规日志目录 (logs/)"}
                    </span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void handleOpenFolder("crashes")} className="rounded-lg">
                    <FolderOpen className="size-3.5" />
                    <span>
                      {copy.diagnosticsOpenButton === "Open"
                        ? "Open Crash Vault (crashes/)"
                        : "打开崩溃快照目录 (crashes/)"}
                    </span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            {/* Standalone Outline Clear Menu: [ 🗑 清空 ▾ ] */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isBusyAction}
                  className="h-8 gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium"
                >
                  <Trash2 className="size-3.5 text-muted-foreground" />
                  <span>{copy.diagnosticsOpenButton === "Open" ? "Clear" : "清空"}</span>
                  <ChevronDown className="size-3.5 text-muted-foreground" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52 rounded-xl p-1.5">
                <DropdownMenuItem onSelect={() => void handleClear("logs")} className="rounded-lg">
                  <Trash2 className="size-3.5" />
                  <span>{copy.diagnosticsMenuClearLogs}</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => void handleClear("crashes")}
                  className="rounded-lg"
                >
                  <Trash2 className="size-3.5" />
                  <span>{copy.diagnosticsMenuClearCrashes}</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => void handleClear("all")}
                  className="rounded-lg"
                >
                  <Trash2 className="size-3.5" />
                  <span>{copy.diagnosticsOpenButton === "Open" ? "Clear All" : "清空全部"}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Direct 1-Click Primary Button: [ ⬇ 保存 ] */}
            <button
              type="button"
              disabled={isBusyAction}
              onClick={() => void handleDownloadBundle("full")}
              className="smooth-button-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-[12.5px] font-medium text-primary-foreground transition-colors duration-150 active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isBusyAction ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Download className="size-3.5" />
              )}
              <span>{copy.diagnosticsSaveButton}</span>
            </button>
          </div>
        </div>

        {/* Row 5: Auto-save Crash Reports & Performance Data + Privacy Popover */}
        <div className="relative px-4 py-3.5" ref={privacyPopoverRef}>
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-[13.5px] font-medium text-foreground">{copy.diagnosticsAutoCrashTitle}</p>
              <p className="text-[12px] text-muted-foreground">
                {copy.diagnosticsAutoCrashDesc}{" "}
                <button
                  type="button"
                  aria-expanded={showPrivacyPopover}
                  onClick={() => setShowPrivacyPopover((prev) => !prev)}
                  className="inline-flex cursor-pointer items-center gap-0.5 font-medium text-primary underline-offset-2 hover:underline"
                >
                  <Info className="size-3" />
                  <span>{copy.diagnosticsPrivacyButton}</span>
                </button>
              </p>
            </div>

            <SmoothSwitch
              checked={settings.auto_save_crash_logs}
              disabled={isSaving}
              ariaLabel={copy.diagnosticsAutoCrashTitle}
              onCheckedChange={(next) => void commitSettingsPatch({ auto_save_crash_logs: next })}
            />
          </div>

          <AnimatePresence>
            {showPrivacyPopover && (
              <motion.div
                role="dialog"
                aria-label={copy.diagnosticsPrivacyTitle}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: prefersReducedMotion ? 0.01 : 0.15 }}
                className="mt-3 rounded-xl border border-border-strong bg-card p-3.5 shadow-lg"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="size-4 text-[#34C759]" />
                    <p className="text-[13px] font-semibold text-foreground">{copy.diagnosticsPrivacyTitle}</p>
                  </div>
                  <button
                    type="button"
                    aria-label={copy.close}
                    onClick={() => setShowPrivacyPopover(false)}
                    className="rounded-full p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
                <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
                  {copy.diagnosticsPrivacyBody1}
                </p>
                <p className="mt-1.5 text-[12px] leading-relaxed text-muted-foreground">
                  {copy.diagnosticsPrivacyBody2}
                </p>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* Inline Feedback / Error */}
      {(inlineNotice || inlineError) && (
        <div className="mt-3 space-y-2">
          {inlineNotice ? (
            <p className="rounded-xl border border-success/25 bg-success/10 px-3.5 py-2 text-[12px] font-medium text-success">
              {inlineNotice}
            </p>
          ) : null}
          {inlineError ? (
            <p className="rounded-xl border border-destructive/25 bg-destructive/10 px-3.5 py-2 text-[12px] font-medium text-destructive">
              {inlineError}
            </p>
          ) : null}
        </div>
      )}

      {/* Collapsible Live Logs & Crash Inspector Console */}
      <div className="smooth-well mt-4 overflow-hidden rounded-xl border border-border">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <button
            type="button"
            aria-expanded={isConsoleOpen}
            onClick={() => setIsConsoleOpen((prev) => !prev)}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
          >
            <ChevronDown
              className={cn(
                "size-4 shrink-0 text-muted-foreground transition-transform duration-200",
                isConsoleOpen ? "rotate-180 text-foreground" : "",
              )}
            />
            <Terminal className="size-4 shrink-0 text-primary" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-semibold text-foreground">
                  {copy.diagnosticsConsoleToggle}
                </span>
                <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[10.5px] text-muted-foreground">
                  {entries.length}
                </span>
                {crashes.length > 0 && (
                  <span className="rounded-full bg-[#FF3B30]/12 px-2 py-0.5 font-mono text-[10.5px] font-medium text-[#D70015] dark:bg-[#FF453A]/18 dark:text-[#FF6961]">
                    {crashes.length}
                  </span>
                )}
              </div>
              <p className="truncate text-[11.5px] text-muted-foreground">
                {copy.diagnosticsConsoleSubtitle}
              </p>
            </div>
          </button>

          {isConsoleOpen && (
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isLoadingConsole}
                onClick={() => void refreshConsoleData()}
                className="h-7 rounded-lg px-2.5 text-[11.5px]"
              >
                <RefreshCw className={cn("size-3", isLoadingConsole && "animate-spin")} />
                <span>{copy.diagnosticsRefreshButton}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  void handleCopyJson(consoleTab === "logs" ? entries : crashes, "console-all")
                }
                className="h-7 rounded-lg px-2.5 text-[11.5px]"
              >
                {copiedId === "console-all" ? (
                  <Check className="size-3 text-success" />
                ) : (
                  <Copy className="size-3" />
                )}
                <span>{copy.diagnosticsCopyJsonButton}</span>
              </Button>
            </div>
          )}
        </div>

        <AnimatePresence initial={false}>
          {isConsoleOpen && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: prefersReducedMotion ? 0.01 : 0.15 }}
              className="overflow-hidden border-t border-border"
            >
              <div className="space-y-3 p-3.5 sm:p-4">
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                  <SegmentedControl<SourceFilter>
                    layoutId="diagnostics-source-filter"
                    size="sm"
                    ariaLabel={copy.diagnosticsConsoleToggle}
                    value={sourceFilter}
                    onValueChange={setSourceFilter}
                    options={[
                      { value: "all", label: copy.diagnosticsFilterAll },
                      { value: "backend", label: copy.diagnosticsFilterBackend },
                      { value: "frontend", label: copy.diagnosticsFilterFrontend },
                      { value: "extension", label: copy.diagnosticsFilterExtension },
                      { value: "desktop", label: copy.diagnosticsFilterDesktop },
                    ]}
                  />

                  <SegmentedControl<ConsoleTab>
                    layoutId="diagnostics-console-tab"
                    size="sm"
                    ariaLabel={copy.diagnosticsTabLogs}
                    value={consoleTab}
                    onValueChange={setConsoleTab}
                    options={[
                      { value: "logs", label: `${copy.diagnosticsTabLogs} (${entries.length})` },
                      { value: "crashes", label: `${copy.diagnosticsTabCrashes} (${crashes.length})` },
                    ]}
                  />
                </div>

                {consoleTab === "logs" ? (
                  entries.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-border bg-card/60 px-4 py-6 text-center text-[12px] text-muted-foreground">
                      {copy.diagnosticsEmptyLogs}
                    </div>
                  ) : (
                    <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                      {entries.map((entry) => (
                        <div
                          key={entry.id}
                          className="rounded-xl border border-border bg-card/85 px-3 py-2 text-[12px]"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={cn(
                                  "rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase",
                                  levelBadgeClasses(entry.level),
                                )}
                              >
                                {entry.level}
                              </span>
                              <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10.5px] text-foreground">
                                {entry.source}
                              </span>
                              {entry.category ? (
                                <span className="font-mono text-[11px] text-muted-foreground">
                                  {entry.category}
                                </span>
                              ) : null}
                              {typeof entry.duration_ms === "number" ? (
                                <span className="rounded-md bg-primary/10 px-1.5 py-0.5 font-mono text-[10.5px] text-primary">
                                  {entry.duration_ms}ms
                                </span>
                              ) : null}
                            </div>

                            <div className="flex items-center gap-2 font-mono text-[10.5px] text-muted-foreground">
                              <span>{formatUtcTimestamp(entry.timestamp)}</span>
                              <button
                                type="button"
                                aria-label={copy.diagnosticsCopyJsonButton}
                                onClick={() => void handleCopyJson(entry, entry.id)}
                                className="rounded p-1 hover:bg-muted hover:text-foreground"
                              >
                                {copiedId === entry.id ? (
                                  <Check className="size-3 text-success" />
                                ) : (
                                  <Copy className="size-3" />
                                )}
                              </button>
                            </div>
                          </div>

                          <p className="mt-1 break-words text-[12.5px] text-foreground">{entry.message}</p>

                          {entry.stack_trace ? (
                            <pre className="mt-1.5 max-h-28 overflow-auto rounded-lg bg-muted/70 p-2 font-mono text-[10.5px] leading-relaxed text-muted-foreground">
                              {entry.stack_trace}
                            </pre>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )
                ) : crashes.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border bg-card/60 px-4 py-6 text-center text-[12px] text-muted-foreground">
                    {copy.diagnosticsEmptyCrashes}
                  </div>
                ) : (
                  <div className="max-h-72 space-y-2.5 overflow-y-auto pr-1">
                    {crashes.map((crash) => (
                      <div
                        key={crash.crash_id}
                        className="rounded-xl border border-[#FF3B30]/25 bg-card/90 p-3 text-[12px]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded-md bg-[#FF3B30]/12 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold uppercase text-[#D70015] dark:bg-[#FF453A]/18 dark:text-[#FF6961]">
                              {crash.severity}
                            </span>
                            <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10.5px] text-foreground">
                              {crash.source}
                            </span>
                            {crash.exception_type ? (
                              <span className="font-mono text-[11px] font-semibold text-foreground">
                                {crash.exception_type}
                              </span>
                            ) : null}
                            <span className="font-mono text-[10.5px] text-muted-foreground">
                              {formatBytesToLabel(crash.size_bytes)}
                            </span>
                          </div>

                          <div className="flex items-center gap-2 font-mono text-[10.5px] text-muted-foreground">
                            <span>{formatUtcTimestamp(crash.created_at)}</span>
                            <button
                              type="button"
                              aria-label={copy.diagnosticsCopyJsonButton}
                              onClick={() => void handleCopyJson(crash, crash.crash_id)}
                              className="rounded p-1 hover:bg-muted hover:text-foreground"
                            >
                              {copiedId === crash.crash_id ? (
                                <Check className="size-3 text-success" />
                              ) : (
                                <Copy className="size-3" />
                              )}
                            </button>
                          </div>
                        </div>

                        <p className="mt-1.5 break-words font-medium text-foreground">{crash.message}</p>
                        <p className="mt-1 font-mono text-[10.5px] text-muted-foreground">
                          {crash.file_name}
                          {crash.zip_file_name ? ` · ${crash.zip_file_name}` : ""}
                        </p>

                        {crash.stack_trace ? (
                          <pre className="mt-2 max-h-28 overflow-auto rounded-lg bg-muted/70 p-2 font-mono text-[10.5px] leading-relaxed text-muted-foreground">
                            {crash.stack_trace}
                          </pre>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </section>
  );
}
