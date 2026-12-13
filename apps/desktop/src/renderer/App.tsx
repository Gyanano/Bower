import type {
  AiKeyStatus,
  AiProviderId,
  AppInfo,
  BowerDeepLink,
  VaultStartupState,
  VaultStatus,
} from "@bower/shared";
import {
  AlertTriangle,
  Boxes,
  FolderOpen,
  Layers,
  Palette,
  RefreshCw,
  Settings as SettingsIcon,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AiStatusRing } from "@/components/kokonutui/ai-status-ring";
import { FileDropzone } from "@/components/kokonutui/file-dropzone";
import { SecretKeyInput } from "@/components/kokonutui/secret-key-input";
import { CommandPalette, type CommandPaletteNavItem } from "@/components/smoothui/command-palette";
import { CopyPromptButton, type CopyPromptVariant } from "@/components/smoothui/copy-prompt-button";
import { SegmentedControl } from "@/components/smoothui/segmented-control";
import { SmoothSelect } from "@/components/smoothui/smooth-select";
import { getHostBridge, hasHostBridge } from "@/lib/host-bridge";
import { cn } from "@/lib/utils";

type ViewId = "inspirations" | "taste" | "components" | "settings";
type Theme = "light" | "dark";

interface NavItem {
  id: ViewId;
  label: string;
  caption: string;
  icon: typeof Sparkles;
}

const NAV_ITEMS: NavItem[] = [
  {
    id: "inspirations",
    label: "Inspirations",
    caption: "灵感归档与现场捕获",
    icon: Sparkles,
  },
  {
    id: "taste",
    label: "Taste",
    caption: "审美偏好与设计令牌",
    icon: Palette,
  },
  {
    id: "components",
    label: "Components",
    caption: "固定化组件与复用模板",
    icon: Boxes,
  },
  {
    id: "settings",
    label: "Settings",
    caption: "本地密钥与运行时信息",
    icon: SettingsIcon,
  },
];

const NAV_COPY: Record<ViewId, { title: string; subtitle: string }> = {
  inspirations: {
    title: "Inspirations",
    subtitle: "本地优先的灵感工作台，免登录直达。",
  },
  taste: {
    title: "Taste",
    subtitle: "沉淀色彩、材质与动效偏好，形成可复用的审美基线。",
  },
  components: {
    title: "Components",
    subtitle: "把已验证的视觉方案固定为可复用的组件资产。",
  },
  settings: {
    title: "Settings",
    subtitle: "仅保留 OpenAI-Compatible 与 Gemini 两家本地密钥配置。",
  },
};

const AI_PROVIDERS: ReadonlyArray<{
  id: AiProviderId;
  label: string;
  description: string;
}> = [
  {
    id: "openai-compatible",
    label: "OpenAI-Compatible",
    description: "自建或代理的 OpenAI 兼容端点，密钥仅保存在系统安全存储中。",
  },
  {
    id: "gemini",
    label: "Gemini",
    description: "Google Gemini 视觉分析能力，密钥不会回传到渲染层。",
  },
];

const COPY_VARIANTS: ReadonlyArray<{ value: CopyPromptVariant; label: string }> = [
  { value: "prompt", label: "AI Agent" },
  { value: "claude", label: "Claude" },
  { value: "codex", label: "Codex" },
  { value: "compact", label: "Compact" },
];

const THEME_OPTIONS = [
  { value: "light" as const, label: "Light" },
  { value: "dark" as const, label: "Dark" },
];

function readInitialTheme(): Theme {
  if (typeof document === "undefined") {
    return "light";
  }
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function formatCount(value: number | null | undefined): string {
  return typeof value === "number" ? String(value) : "—";
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function viewForHref(href: string): ViewId {
  if (href.startsWith("/taste")) {
    return "taste";
  }
  if (href.startsWith("/components")) {
    return "components";
  }
  if (href.startsWith("/settings")) {
    return "settings";
  }
  return "inspirations";
}

export function App() {
  const bridgeAvailable = hasHostBridge();
  const [view, setView] = useState<ViewId>("inspirations");
  const [theme, setTheme] = useState<Theme>(readInitialTheme);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [startupState, setStartupState] = useState<VaultStartupState | null>(null);
  const [vaultStatus, setVaultStatus] = useState<VaultStatus | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [droppedFile, setDroppedFile] = useState<File | null>(null);
  const [copyVariant, setCopyVariant] = useState<CopyPromptVariant>("prompt");
  const [keyStatuses, setKeyStatuses] = useState<Partial<Record<AiProviderId, AiKeyStatus>>>({});
  const [keyBusyProviders, setKeyBusyProviders] = useState<Partial<Record<AiProviderId, boolean>>>(
    {},
  );
  const keyRequestSeqRef = useRef<Record<AiProviderId, number>>({
    "openai-compatible": 0,
    gemini: 0,
  });
  const nextKeySeq = useCallback((provider: AiProviderId): number => {
    const next = keyRequestSeqRef.current[provider] + 1;
    keyRequestSeqRef.current[provider] = next;
    return next;
  }, []);
  const [keyDrafts, setKeyDrafts] = useState<Record<AiProviderId, string>>({
    "openai-compatible": "",
    gemini: "",
  });

  const applyTheme = useCallback((nextTheme: Theme) => {
    document.documentElement.classList.toggle("dark", nextTheme === "dark");
    document.documentElement.dataset.theme = nextTheme;
    document.documentElement.style.colorScheme = nextTheme;
    try {
      window.localStorage.setItem("bower-theme", nextTheme);
    } catch {
      // Ignore storage quota or privacy-mode failures.
    }
  }, []);

  useEffect(() => {
    applyTheme(theme);
  }, [applyTheme, theme]);

  useEffect(() => {
    const handleThemeChange = (event: Event) => {
      const detail = (event as CustomEvent<Theme>).detail;
      if (detail === "light" || detail === "dark") {
        setTheme(detail);
      }
    };
    window.addEventListener("bower-theme-change", handleThemeChange);
    return () => window.removeEventListener("bower-theme-change", handleThemeChange);
  }, []);

  const loadVaultSnapshot = useCallback(async () => {
    if (!hasHostBridge()) {
      return;
    }
    try {
      const bridge = getHostBridge();
      const [info, startup] = await Promise.all([
        bridge.app.getInfo(),
        bridge.vault.getStartupState(),
      ]);
      setAppInfo(info);
      setStartupState(startup);
      setVaultStatus(startup.status === "ready" ? startup.vault : null);
      setErrorMsg(null);
    } catch (error) {
      setErrorMsg(describeError(error));
    }
  }, []);

  const loadKeyStatuses = useCallback(async () => {
    if (!hasHostBridge()) {
      return;
    }
    const bridge = getHostBridge();
    const requestSeqs: Record<AiProviderId, number> = {
      "openai-compatible": nextKeySeq("openai-compatible"),
      gemini: nextKeySeq("gemini"),
    };
    try {
      const statuses = await Promise.all(
        AI_PROVIDERS.map((provider) => bridge.secrets.getAiKeyStatus(provider.id)),
      );
      setKeyStatuses((previous) => {
        const next = { ...previous };
        for (const status of statuses) {
          if (keyRequestSeqRef.current[status.provider] === requestSeqs[status.provider]) {
            next[status.provider] = status;
          }
        }
        return next;
      });
      setErrorMsg(null);
    } catch (error) {
      setErrorMsg(describeError(error));
    }
  }, [nextKeySeq]);

  useEffect(() => {
    void loadVaultSnapshot();
  }, [loadVaultSnapshot]);

  useEffect(() => {
    if (vaultStatus?.isOpen) {
      void loadKeyStatuses();
    }
  }, [loadKeyStatuses, vaultStatus?.isOpen]);

  useEffect(() => {
    if (!hasHostBridge()) {
      return;
    }
    const bridge = getHostBridge();
    return bridge.app.onDeepLink((link: BowerDeepLink) => {
      if (link.action === "taste") {
        setView("taste");
      } else if (link.action === "component") {
        setView("components");
      } else if (link.action === "settings") {
        setView("settings");
      } else {
        setView("inspirations");
      }
    });
  }, []);

  const handleRetryStartupVault = async () => {
    if (!hasHostBridge() || startupState?.status !== "error" || !startupState.vaultDir) {
      return;
    }
    setBusyAction("vault");
    try {
      const bridge = getHostBridge();
      const next = await bridge.vault.openVault({
        vaultDir: startupState.vaultDir,
        createIfMissing: true,
      });
      setVaultStatus(next);
      setStartupState({ status: "ready", vault: next });
      setErrorMsg(null);
    } catch (error) {
      setErrorMsg(describeError(error));
      try {
        const latest = await getHostBridge().vault.getStartupState();
        setStartupState(latest);
        setVaultStatus(latest.status === "ready" ? latest.vault : null);
      } catch {
        // Preserve existing UI snapshot if state query also fails.
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenVault = async () => {
    if (!hasHostBridge()) {
      return;
    }
    setBusyAction("vault");
    try {
      const bridge = getHostBridge();
      const picked = await bridge.vault.selectVaultDirectory();
      if (!picked.canceled && picked.vaultDir) {
        const next = await bridge.vault.openVault({
          vaultDir: picked.vaultDir,
          createIfMissing: true,
        });
        setVaultStatus(next);
        setStartupState({ status: "ready", vault: next });
      }
      setErrorMsg(null);
    } catch (error) {
      setErrorMsg(describeError(error));
      try {
        const latest = await getHostBridge().vault.getStartupState();
        setStartupState(latest);
        setVaultStatus(latest.status === "ready" ? latest.vault : null);
      } catch {
        // Preserve existing UI snapshot if status query also fails.
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleRebuildIndex = useCallback(async () => {
    if (!hasHostBridge()) {
      return;
    }
    setBusyAction("rebuild");
    try {
      const bridge = getHostBridge();
      await bridge.vault.rebuildIndex();
      const nextStatus = await bridge.vault.getStatus();
      setVaultStatus(nextStatus);
      setStartupState({ status: "ready", vault: nextStatus });
      setErrorMsg(null);
    } catch (error) {
      setErrorMsg(describeError(error));
    } finally {
      setBusyAction(null);
    }
  }, []);

  const handleSaveKey = async (provider: AiProviderId) => {
    const apiKey = keyDrafts[provider].trim();
    if (!apiKey || !hasHostBridge()) {
      return;
    }
    const reqSeq = nextKeySeq(provider);
    setKeyBusyProviders((previous) => ({ ...previous, [provider]: true }));
    try {
      const bridge = getHostBridge();
      const status = await bridge.secrets.setAiApiKey(provider, apiKey);
      if (keyRequestSeqRef.current[provider] === reqSeq) {
        setKeyStatuses((previous) => ({ ...previous, [provider]: status }));
        setKeyDrafts((previous) => ({ ...previous, [provider]: "" }));
      }
      setErrorMsg(null);
    } catch (error) {
      setErrorMsg(describeError(error));
    } finally {
      setKeyBusyProviders((previous) => ({ ...previous, [provider]: false }));
    }
  };

  const handleClearKey = async (provider: AiProviderId) => {
    if (!hasHostBridge()) {
      return;
    }
    const reqSeq = nextKeySeq(provider);
    setKeyBusyProviders((previous) => ({ ...previous, [provider]: true }));
    try {
      const bridge = getHostBridge();
      const status = await bridge.secrets.deleteAiApiKey(provider);
      if (keyRequestSeqRef.current[provider] === reqSeq) {
        setKeyStatuses((previous) => ({ ...previous, [provider]: status }));
        setKeyDrafts((previous) => ({ ...previous, [provider]: "" }));
      }
      setErrorMsg(null);
    } catch (error) {
      setErrorMsg(describeError(error));
    } finally {
      setKeyBusyProviders((previous) => ({ ...previous, [provider]: false }));
    }
  };

  const copyDemoData = useMemo(
    () => ({
      title: "Apple Studio Phase 0 Shell",
      summary:
        "Restrained local-first workspace shell with Apple Studio Light and Pro Display Dark themes.",
      tags: ["apple-studio", "pro-display", "local-first"],
      colors: ["#F5F5F7", "#0A0A0C", "#0071E3", "#2997FF"],
      prompt:
        "Build a calm desktop workspace: hairline borders, soft cards, 150-180ms motion, zero login, vault-first navigation.",
    }),
    [],
  );

  const paletteNavItems = useMemo<CommandPaletteNavItem[]>(
    () =>
      NAV_ITEMS.map((item) => ({
        id: `nav-${item.id}`,
        title: item.label,
        href: `/${item.id === "inspirations" ? "inspirations" : item.id}`,
        keywords: `${item.label} ${item.caption}`,
        icon: <item.icon className="size-4 text-primary" />,
      })),
    [],
  );

  const counts = vaultStatus?.counts;

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      <aside className="hidden w-60 shrink-0 flex-col border-r border-border bg-surface/60 px-4 py-6 md:flex">
        <div className="flex items-center gap-3 px-2">
          <div className="smooth-button-primary flex size-9 items-center justify-center rounded-xl">
            <Layers className="size-4.5" />
          </div>
          <div>
            <div className="text-[15px] font-semibold tracking-tight">Bower</div>
            <div className="text-[11px] text-muted-foreground">v3 Phase 0</div>
          </div>
        </div>

        <nav className="mt-8 flex flex-col gap-1" aria-label="Primary">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors duration-150 outline-none focus-visible:apple-ring",
                  active
                    ? "bg-card text-foreground shadow-sm ring-1 ring-border"
                    : "text-muted-foreground hover:bg-card/70 hover:text-foreground",
                )}
              >
                <Icon className={cn("size-4", active ? "text-primary" : "text-muted-foreground")} />
                <span className="min-w-0">
                  <span className="block text-[13px] font-medium">{item.label}</span>
                  <span className="block truncate text-[11px] text-muted-foreground">
                    {item.caption}
                  </span>
                </span>
              </button>
            );
          })}
        </nav>

        <div className="mt-auto space-y-3 px-2 pt-6">
          <div className="rounded-xl border border-border bg-card px-3 py-2.5 text-[11px] text-muted-foreground">
            <div className="flex items-center gap-1.5 font-medium text-foreground">
              <ShieldCheck className="size-3.5 text-success" />
              Local-first
            </div>
            <p className="mt-1 leading-relaxed">无登录、无云端账号，Vault 即唯一真相源。</p>
          </div>
          <p className="px-1 font-mono text-[10.5px] text-muted-foreground">
            {appInfo
              ? `${appInfo.platform} · Electron ${appInfo.electronVersion}`
              : "Renderer shell"}
          </p>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center gap-3 border-b border-border bg-surface/70 px-5 py-4 backdrop-blur-md md:px-8">
          <div className="flex items-center gap-3 md:hidden">
            <div className="smooth-button-primary flex size-8 items-center justify-center rounded-lg">
              <Layers className="size-4" />
            </div>
            <span className="text-sm font-semibold">Bower</span>
          </div>

          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[17px] font-semibold tracking-[-0.01em]">
              {NAV_COPY[view].title}
            </h1>
            <p className="truncate text-[12px] text-muted-foreground">{NAV_COPY[view].subtitle}</p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="hidden cursor-pointer items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-[11.5px] text-muted-foreground transition-colors hover:text-foreground sm:inline-flex"
            >
              <span>Command</span>
              <kbd className="rounded border border-border bg-surface px-1 py-0.5 font-mono text-[10px]">
                Ctrl K
              </kbd>
            </button>
            <SegmentedControl
              options={THEME_OPTIONS}
              value={theme}
              onValueChange={(next) => setTheme(next)}
              size="sm"
              ariaLabel="Color theme"
            />
          </div>
        </header>

        {!bridgeAvailable ? (
          <div className="border-b border-warning/30 bg-warning/10 px-5 py-2.5 text-[12px] text-foreground md:px-8">
            Preview mode: Electron preload bridge is unavailable, so live Vault data is disabled.
          </div>
        ) : null}

        {errorMsg ? (
          <div className="border-b border-destructive/30 bg-destructive/10 px-5 py-2.5 text-[12px] text-destructive md:px-8">
            {errorMsg}
          </div>
        ) : null}

        <main className="flex-1 px-5 py-6 md:px-8 md:py-8">
          {bridgeAvailable && startupState?.status === "error" ? (
            <section
              aria-label="Vault recovery"
              className="smooth-card mx-auto max-w-2xl rounded-2xl p-6"
            >
              <div className="flex items-start gap-3">
                <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-destructive/30 bg-destructive/10 text-destructive">
                  <AlertTriangle className="size-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-[15px] font-semibold">需要恢复 Vault 连接</h2>
                    <span className="rounded-full border border-destructive/30 bg-destructive/10 px-2.5 py-0.5 font-mono text-[11px] font-medium text-destructive">
                      {startupState.code}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted-foreground">
                    {startupState.message}
                  </p>
                </div>
              </div>

              <div className="mt-4 rounded-xl border border-border bg-surface p-3.5 text-[12px]">
                <div className="text-muted-foreground">受影响的 Vault 目录</div>
                <div className="mt-1 break-all font-mono text-[11.5px] text-foreground">
                  {startupState.vaultDir || "—"}
                </div>
                <p className="mt-2.5 text-[11.5px] leading-relaxed text-muted-foreground">
                  {startupState.code === "VAULT_CONFLICT_DETECTED"
                    ? "系统已原样保留 Vault 中的所有文件未作修改。请在清理同步冲突副本（如 *-conflict.json）后点击重试，或先选择其他健康的 Vault 目录。"
                    : "在成功打开合法的 Vault 前，原目录文件保持只读未改动，且 AI 密钥写入处于锁定保护状态。"}
                </p>
              </div>

              <div className="mt-5 flex flex-wrap items-center gap-3">
                {startupState.vaultDir ? (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleRetryStartupVault()}
                    className="smooth-button-primary inline-flex cursor-pointer items-center gap-2 rounded-lg px-4 py-2 text-[12.5px] font-medium disabled:pointer-events-none disabled:opacity-50"
                  >
                    <RefreshCw className="size-3.5" />
                    重试打开当前库
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleOpenVault()}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-[12.5px] font-medium transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50"
                >
                  <FolderOpen className="size-3.5" />
                  选择其他安全库…
                </button>
              </div>
            </section>
          ) : null}

          {(!bridgeAvailable || startupState?.status !== "error") && view === "inspirations" ? (
            <div className="grid gap-5 lg:grid-cols-[1.15fr_0.85fr]">
              <section className="smooth-card rounded-2xl p-5">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h2 className="text-[14px] font-semibold">Capture Desk</h2>
                    <p className="mt-0.5 text-[12px] text-muted-foreground">
                      拖拽或粘贴一张截图，验证 Phase 0 捕获入口。
                    </p>
                  </div>
                  <span className="rounded-full border border-border bg-surface px-2.5 py-1 text-[11px] text-muted-foreground">
                    Preview only
                  </span>
                </div>
                <div className="mt-4">
                  <FileDropzone
                    file={droppedFile}
                    onFileSelect={setDroppedFile}
                    onError={(message) => setErrorMsg(message)}
                    enableGlobalPaste
                  />
                </div>
                <p className="mt-3 text-[11.5px] text-muted-foreground">
                  预览占位：Phase 1 将接入 importImage 与 AI 视觉分析队列。
                </p>
              </section>

              <div className="space-y-5">
                <section className="smooth-card rounded-2xl p-5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="size-4 text-primary" />
                      <h2 className="text-[14px] font-semibold">Vault Status</h2>
                    </div>
                    <button
                      type="button"
                      disabled={busyAction !== null || !vaultStatus?.isOpen}
                      onClick={() => void handleRebuildIndex()}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-[11.5px] font-medium transition-colors hover:bg-muted disabled:opacity-50"
                    >
                      <RefreshCw className="size-3.5" />
                      Rebuild Index
                    </button>
                  </div>

                  <dl className="mt-4 space-y-3 text-[12px]">
                    <div>
                      <dt className="text-muted-foreground">Vault Path</dt>
                      <dd className="mt-0.5 truncate font-mono text-[11px]">
                        {vaultStatus?.vaultDir ?? "Not open"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">OS Cache Isolation Path</dt>
                      <dd className="mt-0.5 truncate font-mono text-[11px]">
                        {vaultStatus?.cacheDir ?? "—"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">SQLite FTS5 Index</dt>
                      <dd className="mt-0.5 truncate font-mono text-[11px]">
                        {vaultStatus?.indexDbPath ?? "—"}
                      </dd>
                    </div>
                  </dl>

                  <div className="mt-4 grid grid-cols-4 gap-2 text-center">
                    {[
                      { label: "Inspirations", value: counts?.inspirations },
                      { label: "Boards", value: counts?.boards },
                      { label: "Tastes", value: counts?.tastes },
                      { label: "Components", value: counts?.components },
                    ].map((entry) => (
                      <div key={entry.label} className="smooth-well rounded-lg px-1 py-2">
                        <div className="font-mono text-[13px] font-semibold">
                          {formatCount(entry.value)}
                        </div>
                        <div className="text-[10.5px] text-muted-foreground">{entry.label}</div>
                      </div>
                    ))}
                  </div>

                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleOpenVault()}
                    className="mt-4 inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-2 text-[12px] font-medium transition-colors hover:bg-muted disabled:opacity-50"
                  >
                    <FolderOpen className="size-3.5" />
                    Open or Create Vault
                  </button>
                </section>

                <section className="smooth-card rounded-2xl p-5">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-[14px] font-semibold">Copy for AI Agent</h2>
                      <p className="mt-0.5 text-[12px] text-muted-foreground">
                        默认导出模式即面向 AI Agent 的结构化简报。
                      </p>
                    </div>
                    <SmoothSelect
                      value={copyVariant}
                      onValueChange={setCopyVariant}
                      options={COPY_VARIANTS.map((variant) => ({
                        value: variant.value,
                        label: variant.label,
                      }))}
                      size="sm"
                      ariaLabel="Prompt export format"
                      className="w-32 shrink-0"
                    />
                  </div>
                  <div className="mt-4 flex items-center gap-2">
                    <CopyPromptButton
                      variant={copyVariant}
                      data={copyDemoData}
                      size="md"
                      tone="default"
                      onCopied={() => setErrorMsg(null)}
                    />
                    <span className="text-[11.5px] text-muted-foreground">
                      claude / codex / compact variants stay switchable.
                    </span>
                  </div>
                  <pre className="mt-4 max-h-40 overflow-auto rounded-xl border border-border bg-surface p-3 font-mono text-[11px] leading-relaxed text-muted-foreground">
                    {copyDemoData.prompt}
                  </pre>
                </section>
              </div>
            </div>
          ) : null}

          {(!bridgeAvailable || startupState?.status !== "error") && view === "taste" ? (
            <div className="grid gap-5 md:grid-cols-2">
              <section className="smooth-card rounded-2xl p-5">
                <h2 className="text-[14px] font-semibold">Taste Baseline</h2>
                <p className="mt-1 text-[12px] text-muted-foreground">
                  Phase 0 仅验证组件与视觉基线，令牌编辑将在 Phase 2 接入。
                </p>
                <div className="mt-5">
                  <AiStatusRing
                    status="idle"
                    label="Ready for Taste Extraction"
                    sublabel={`${formatCount(counts?.tastes)} taste manifests in this vault`}
                    tags={["minimal", "warm-neutral", "restrained-motion"]}
                  />
                </div>
              </section>
              <section className="smooth-card flex flex-col justify-between rounded-2xl p-5">
                <div>
                  <h3 className="text-[13px] font-semibold">Design Tokens</h3>
                  <p className="mt-1 text-[12px] text-muted-foreground">
                    Apple Studio Light 与 Pro Display Dark 的语义令牌已经就位。
                  </p>
                </div>
                <div className="mt-5 grid grid-cols-4 gap-2">
                  {[
                    { name: "Background", value: "var(--background)" },
                    { name: "Card", value: "var(--card)" },
                    { name: "Primary", value: "var(--primary)" },
                    { name: "Border", value: "var(--border)" },
                  ].map((token) => (
                    <div key={token.name} className="min-w-0">
                      <div
                        className="h-10 rounded-lg border border-border"
                        style={{ backgroundColor: token.value }}
                      />
                      <div className="mt-1 truncate text-[10.5px] text-muted-foreground">
                        {token.name}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          ) : null}

          {(!bridgeAvailable || startupState?.status !== "error") && view === "components" ? (
            <section className="smooth-card rounded-2xl p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-[14px] font-semibold">Fixed Components</h2>
                  <p className="mt-0.5 text-[12px] text-muted-foreground">
                    当前 Vault 中已完成固定化的组件资产。
                  </p>
                </div>
                <span className="rounded-full border border-border bg-surface px-2.5 py-1 font-mono text-[11px]">
                  {formatCount(counts?.components)} stored
                </span>
              </div>
              <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {["Smooth Card", "Segmented Control", "Command Palette"].map((name, index) => (
                  <div key={name} className="smooth-well rounded-xl p-4">
                    <div className="flex items-center justify-between">
                      <span className="text-[12.5px] font-medium">{name}</span>
                      <span className="font-mono text-[10.5px] text-muted-foreground">
                        v0.{index + 1}
                      </span>
                    </div>
                    <div className="mt-3 h-16 rounded-lg border border-border bg-card" />
                    <p className="mt-2 text-[11px] text-muted-foreground">
                      Frozen Phase 0 baseline component.
                    </p>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {(!bridgeAvailable || startupState?.status !== "error") && view === "settings" ? (
            <div className="space-y-5">
              <section className="smooth-card rounded-2xl p-5">
                <h2 className="text-[14px] font-semibold">AI Provider Keys</h2>
                <p className="mt-1 text-[12px] text-muted-foreground">
                  密钥写入系统安全存储（Keychain / DPAPI），渲染层只读取状态与提示。
                </p>

                <div className="mt-5 space-y-4">
                  {AI_PROVIDERS.map((provider) => {
                    const status = keyStatuses[provider.id];
                    const busy = Boolean(keyBusyProviders[provider.id]);
                    return (
                      <div
                        key={provider.id}
                        className="rounded-xl border border-border bg-surface/70 p-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <h3 className="text-[13px] font-semibold">{provider.label}</h3>
                            <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                              {provider.description}
                            </p>
                          </div>
                          <span
                            className={cn(
                              "rounded-full border px-2 py-0.5 text-[10.5px] font-medium",
                              status?.configured
                                ? "border-success/35 bg-success/10 text-success"
                                : "border-border bg-card text-muted-foreground",
                            )}
                          >
                            {status?.configured
                              ? `Configured${status.keyHint ? ` · ${status.keyHint}` : ""}`
                              : "Not configured"}
                          </span>
                        </div>

                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          <SecretKeyInput
                            value={keyDrafts[provider.id]}
                            onChange={(value) =>
                              setKeyDrafts((previous) => ({
                                ...previous,
                                [provider.id]: value,
                              }))
                            }
                            placeholder={`Paste ${provider.label} API key`}
                            disabled={!bridgeAvailable || !vaultStatus?.isOpen || busy}
                            hasStoredKey={status?.configured ?? false}
                            onClear={() => void handleClearKey(provider.id)}
                            ariaLabel={`${provider.label} API key`}
                            className="min-w-[240px] flex-1"
                          />
                          <button
                            type="button"
                            disabled={
                              !bridgeAvailable ||
                              !vaultStatus?.isOpen ||
                              busy ||
                              keyDrafts[provider.id].trim().length === 0
                            }
                            onClick={() => void handleSaveKey(provider.id)}
                            className="smooth-button-primary inline-flex cursor-pointer items-center rounded-lg px-3 py-2 text-[12px] font-medium disabled:pointer-events-none disabled:opacity-45"
                          >
                            Save Key
                          </button>
                          <button
                            type="button"
                            disabled={
                              !bridgeAvailable ||
                              !vaultStatus?.isOpen ||
                              busy ||
                              !status?.configured
                            }
                            onClick={() => void handleClearKey(provider.id)}
                            className="inline-flex cursor-pointer items-center rounded-lg border border-border bg-card px-3 py-2 text-[12px] font-medium transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-45"
                          >
                            Clear
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className="smooth-card rounded-2xl p-5">
                <h2 className="text-[14px] font-semibold">Desktop Runtime</h2>
                <dl className="mt-3 grid gap-x-6 gap-y-2 text-[12px] sm:grid-cols-2">
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">App Version</dt>
                    <dd className="font-mono">{appInfo?.version ?? "—"}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">Electron</dt>
                    <dd className="font-mono">{appInfo?.electronVersion ?? "—"}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">Node.js</dt>
                    <dd className="font-mono">{appInfo?.nodeVersion ?? "—"}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">Platform</dt>
                    <dd className="font-mono">
                      {appInfo ? `${appInfo.platform} (${appInfo.arch})` : "—"}
                    </dd>
                  </div>
                </dl>
              </section>
            </div>
          ) : null}
        </main>
      </div>

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        navItems={paletteNavItems}
        theme={theme}
        language="en"
        onNavigate={(href) => setView(viewForHref(href))}
        onToggleTheme={() => setTheme((previous) => (previous === "dark" ? "light" : "dark"))}
        onRebuildIndex={() => void handleRebuildIndex()}
      />
    </div>
  );
}
