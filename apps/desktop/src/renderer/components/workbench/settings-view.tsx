import {
  type AiKeyStatus,
  type AiProviderId,
  type AiSettings,
  type AppInfo,
  type ExtensionBridgeStatus,
  GEMINI_API_ORIGIN,
  type UpdateAiSettingsInput,
  type VaultStatus,
} from "@bower/shared";
import {
  AlertTriangle,
  Copy,
  FolderOpen,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
} from "lucide-react";
import * as React from "react";
import { ModelPresetInput, SecretKeyInput } from "@/components/kokonutui/secret-key-input";
import { SegmentedControl } from "@/components/smoothui/segmented-control";
import { SmoothSwitch } from "@/components/smoothui/smooth-switch";
import {
  type BoundAiKeyDraft,
  type BoundAiKeyDraftMap,
  evaluateOpenAiKeySaveGuard,
  resolveBoundAiKeyDraft,
} from "@/lib/taste-helpers";
import { cn, formatShortDate } from "@/lib/utils";

export interface SettingsViewProps {
  bridgeAvailable: boolean;
  appInfo: AppInfo | null;
  vaultStatus: VaultStatus | null;
  hasDemoBoard: boolean;
  aiSettings: AiSettings;
  keyStatuses: Partial<Record<AiProviderId, AiKeyStatus>>;
  keyDrafts: BoundAiKeyDraftMap;
  keyBusyProviders: Partial<Record<AiProviderId, boolean>>;
  onKeyDraftChange: (provider: AiProviderId, draft: BoundAiKeyDraft | null) => void;
  onSaveKey: (provider: AiProviderId, expectedOrigin: string) => Promise<void>;
  onClearKey: (provider: AiProviderId) => Promise<void>;
  onUpdateAiSettings: (input: UpdateAiSettingsInput) => Promise<void>;
  initialEndpointSaveStatus?: "idle" | "saving" | "error";
  initialEndpointSaveError?: string | null;
  extensionStatus: ExtensionBridgeStatus | null;
  onSaveBridgePort: (port: number) => Promise<void>;
  onCopyPairingCode: () => Promise<void>;
  onRotatePairingToken: () => Promise<void>;
  onOpenPairingModal: () => void;
  onOpenVault: () => Promise<void>;
  onRebuildIndex: () => Promise<void>;
  onRestoreDemoBoard: () => Promise<void>;
  busyAction: string | null;
}

const GEMINI_PRESETS = [
  { id: "gemini-2.5-flash", label: "gemini-2.5-flash", tag: "默认" },
  { id: "gemini-2.5-pro", label: "gemini-2.5-pro", tag: "精细" },
];

const OPENAI_PRESETS = [
  { id: "gpt-4.1-mini", label: "gpt-4.1-mini", tag: "快速" },
  { id: "gpt-4.1", label: "gpt-4.1", tag: "高精度" },
];

export function SettingsView({
  bridgeAvailable,
  appInfo,
  vaultStatus,
  hasDemoBoard,
  aiSettings,
  keyStatuses,
  keyDrafts,
  keyBusyProviders,
  onKeyDraftChange,
  onSaveKey,
  onClearKey,
  onUpdateAiSettings,
  initialEndpointSaveStatus = "idle",
  initialEndpointSaveError = null,
  extensionStatus,
  onSaveBridgePort,
  onCopyPairingCode,
  onRotatePairingToken,
  onOpenPairingModal,
  onOpenVault,
  onRebuildIndex,
  onRestoreDemoBoard,
  busyAction,
}: SettingsViewProps) {
  const [portDraft, setPortDraft] = React.useState(String(extensionStatus?.port ?? 39482));
  const [baseUrlDraft, setBaseUrlDraft] = React.useState(aiSettings.openaiCompatible.baseUrl);
  const [openaiModelDraft, setOpenaiModelDraft] = React.useState(aiSettings.openaiCompatible.model);
  const [allowLoopbackDraft, setAllowLoopbackDraft] = React.useState(
    aiSettings.openaiCompatible.allowLocalLoopback,
  );
  const [geminiModelDraft, setGeminiModelDraft] = React.useState(aiSettings.gemini.model);
  const [endpointSaveStatus, setEndpointSaveStatus] = React.useState<"idle" | "saving" | "error">(
    initialEndpointSaveStatus,
  );
  const [endpointSaveError, setEndpointSaveError] = React.useState<string | null>(
    initialEndpointSaveError,
  );
  const onKeyDraftChangeRef = React.useRef(onKeyDraftChange);
  onKeyDraftChangeRef.current = onKeyDraftChange;

  const clearOpenAiKeyDraft = React.useCallback(() => {
    onKeyDraftChangeRef.current("openai-compatible", null);
  }, []);

  React.useEffect(() => {
    return () => {
      onKeyDraftChangeRef.current("openai-compatible", null);
      onKeyDraftChangeRef.current("gemini", null);
    };
  }, []);

  React.useEffect(() => {
    if (extensionStatus?.port) {
      setPortDraft(String(extensionStatus.port));
    }
  }, [extensionStatus?.port]);

  React.useEffect(() => {
    setBaseUrlDraft(aiSettings.openaiCompatible.baseUrl);
    setOpenaiModelDraft(aiSettings.openaiCompatible.model);
    setAllowLoopbackDraft(aiSettings.openaiCompatible.allowLocalLoopback);
    setGeminiModelDraft(aiSettings.gemini.model);
  }, [aiSettings]);

  const parsedPort = Number.parseInt(portDraft.trim(), 10);
  const validPort = Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535;
  const openaiKeyGuard = evaluateOpenAiKeySaveGuard({
    persistedBaseUrl: aiSettings.openaiCompatible.baseUrl,
    baseUrlDraft,
    persistedAllowLoopback: aiSettings.openaiCompatible.allowLocalLoopback,
    allowLoopbackDraft,
    endpointSaveStatus,
    endpointSaveError,
  });
  const isOpenAiEndpointConfirmed =
    openaiKeyGuard.blockedReason === null && openaiKeyGuard.confirmedOrigin !== null;
  const openAiConfirmedOrigin = isOpenAiEndpointConfirmed ? openaiKeyGuard.confirmedOrigin : null;
  const rawOpenAiDraft = keyDrafts["openai-compatible"];
  const validOpenAiDraft = resolveBoundAiKeyDraft(
    rawOpenAiDraft,
    "openai-compatible",
    openAiConfirmedOrigin,
  );
  const rawGeminiDraft = keyDrafts.gemini;
  const validGeminiDraft = resolveBoundAiKeyDraft(rawGeminiDraft, "gemini", GEMINI_API_ORIGIN);

  React.useEffect(() => {
    if (rawOpenAiDraft && !validOpenAiDraft) {
      onKeyDraftChangeRef.current("openai-compatible", null);
    }
  }, [rawOpenAiDraft, validOpenAiDraft]);

  React.useEffect(() => {
    if (rawGeminiDraft && !validGeminiDraft) {
      onKeyDraftChangeRef.current("gemini", null);
    }
  }, [rawGeminiDraft, validGeminiDraft]);

  const commitOpenAiEndpoint = async (overrides?: {
    baseUrl?: string;
    model?: string;
    allowLocalLoopback?: boolean;
  }) => {
    const nextBaseUrl = (overrides?.baseUrl ?? baseUrlDraft).trim() || "https://api.openai.com/v1";
    const nextModel = (overrides?.model ?? openaiModelDraft).trim() || "gpt-4.1-mini";
    const nextLoopback = overrides?.allowLocalLoopback ?? allowLoopbackDraft;
    clearOpenAiKeyDraft();
    setEndpointSaveStatus("saving");
    setEndpointSaveError(null);
    try {
      await onUpdateAiSettings({
        openaiCompatible: {
          baseUrl: nextBaseUrl,
          model: nextModel,
          allowLocalLoopback: nextLoopback,
        },
      });
      setEndpointSaveStatus("idle");
      setEndpointSaveError(null);
    } catch (error) {
      clearOpenAiKeyDraft();
      setEndpointSaveStatus("error");
      setEndpointSaveError(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div className="space-y-5">
      {/* Browser Extension Bridge */}
      <section className="smooth-card rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Puzzle className="size-4.5 text-primary" />
            <div>
              <h2 className="text-[14.5px] font-semibold">
                浏览器扩展桥接（Localhost Encrypted Bridge）
              </h2>
              <p className="text-[12px] text-muted-foreground">
                本地回环 AEAD 加密通道，Chrome / Edge 扩展配对后可直接剪藏至 Inbox。
              </p>
            </div>
          </div>

          <span
            className={cn(
              "rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
              extensionStatus?.running
                ? "border-success/35 bg-success/10 text-success"
                : "border-border bg-surface text-muted-foreground",
            )}
          >
            {extensionStatus?.running
              ? `运行中 · ${extensionStatus.host}:${extensionStatus.port}`
              : "未运行"}
          </span>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-4">
          <div className="smooth-well rounded-xl p-3">
            <div className="text-[11px] text-muted-foreground">监听地址</div>
            <div className="mt-1 font-mono text-[12px] font-semibold">
              {extensionStatus
                ? `${extensionStatus.host}:${extensionStatus.port}`
                : "127.0.0.1:39482"}
            </div>
          </div>
          <div className="smooth-well rounded-xl p-3">
            <div className="text-[11px] text-muted-foreground">已连接客户端</div>
            <div className="mt-1 font-mono text-[12px] font-semibold">
              {extensionStatus?.activeClientCount ?? 0}
            </div>
          </div>
          <div className="smooth-well rounded-xl p-3">
            <div className="text-[11px] text-muted-foreground">最近剪藏时间</div>
            <div className="mt-1 font-mono text-[12px] font-semibold">
              {extensionStatus?.lastClipAt
                ? formatShortDate(extensionStatus.lastClipAt)
                : "尚无记录"}
            </div>
          </div>
          <div className="smooth-well rounded-xl p-3">
            <div className="text-[11px] text-muted-foreground">Server ID</div>
            <div className="mt-1 truncate font-mono text-[11.5px]">
              {extensionStatus?.serverId ?? "—"}
            </div>
          </div>
        </div>

        {extensionStatus?.lastError && (
          <div className="mt-3 rounded-xl border border-destructive/35 bg-destructive/10 px-3 py-2 text-[12px] text-destructive">
            桥接错误：{extensionStatus.lastError}
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-2">
            <label className="block text-[11.5px] font-medium text-muted-foreground">
              桥接端口 (1024-65535)
              <input
                type="number"
                min={1024}
                max={65535}
                value={portDraft}
                onChange={(e) => setPortDraft(e.target.value)}
                disabled={!bridgeAvailable || busyAction !== null}
                className="smooth-well mt-1 block h-9 w-36 rounded-lg px-3 font-mono text-[12.5px] text-foreground outline-none"
              />
            </label>
            <button
              type="button"
              disabled={!bridgeAvailable || !validPort || busyAction !== null}
              onClick={() => void onSaveBridgePort(parsedPort)}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-[12px] font-medium hover:bg-muted disabled:opacity-45"
            >
              <Save className="size-3.5" />
              <span>应用端口</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!bridgeAvailable || busyAction !== null}
              onClick={() => void onCopyPairingCode()}
              className="smooth-button-primary inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-[12px] font-medium disabled:opacity-45"
            >
              <Copy className="size-3.5" />
              <span>一键复制配对码</span>
            </button>
            <button
              type="button"
              disabled={!bridgeAvailable || busyAction !== null}
              onClick={onOpenPairingModal}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-[12px] font-medium hover:bg-muted disabled:opacity-45"
            >
              <Puzzle className="size-3.5" />
              <span>打开配对卡片</span>
            </button>
            <button
              type="button"
              disabled={!bridgeAvailable || busyAction !== null}
              onClick={() => void onRotatePairingToken()}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-[12px] font-medium hover:bg-muted disabled:opacity-45"
            >
              <RotateCcw className="size-3.5" />
              <span>重置配对密钥</span>
            </button>
          </div>
        </div>
      </section>

      {/* AI Provider Keys & Models */}
      <section className="smooth-card space-y-4 rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[14.5px] font-semibold">AI Provider 与系统钥匙串</h2>
            <p className="mt-0.5 text-[12px] text-muted-foreground">
              仅支持 Gemini 与 OpenAI-Compatible；API Key 仅存本机系统钥匙串，不写入
              Vault、不上传第三方。
            </p>
          </div>

          <SegmentedControl
            options={[
              { value: "gemini" as const, label: "Gemini" },
              { value: "openai-compatible" as const, label: "OpenAI-Compatible" },
            ]}
            value={aiSettings.activeProvider}
            onValueChange={(next) => void onUpdateAiSettings({ activeProvider: next })}
            size="sm"
            ariaLabel="默认 AI Provider"
          />
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          {/* OpenAI-Compatible */}
          <div className="space-y-3 rounded-xl border border-border bg-surface/70 p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[13px] font-semibold">OpenAI-Compatible</h3>
              <span
                className={cn(
                  "rounded-full border px-2 py-0.5 text-[10.5px] font-medium",
                  keyStatuses["openai-compatible"]?.configured
                    ? "border-success/35 bg-success/10 text-success"
                    : "border-border bg-card text-muted-foreground",
                )}
              >
                {keyStatuses["openai-compatible"]?.configured
                  ? `已配置 · ${keyStatuses["openai-compatible"]?.keyHint ?? ""}`
                  : "未配置"}
              </span>
            </div>

            <label className="block space-y-1 text-[11.5px] font-medium text-muted-foreground">
              <span>Base URL</span>
              <input
                type="url"
                value={baseUrlDraft}
                onChange={(e) => {
                  clearOpenAiKeyDraft();
                  setBaseUrlDraft(e.target.value);
                  if (endpointSaveStatus === "error") {
                    setEndpointSaveStatus("idle");
                    setEndpointSaveError(null);
                  }
                }}
                onBlur={() => {
                  const normalizedDraftUrl = baseUrlDraft.trim() || "https://api.openai.com/v1";
                  const normalizedDraftModel = openaiModelDraft.trim() || "gpt-4.1-mini";
                  if (
                    normalizedDraftUrl === aiSettings.openaiCompatible.baseUrl &&
                    allowLoopbackDraft === aiSettings.openaiCompatible.allowLocalLoopback &&
                    normalizedDraftModel === aiSettings.openaiCompatible.model &&
                    endpointSaveStatus === "idle"
                  ) {
                    return;
                  }
                  void commitOpenAiEndpoint();
                }}
                className="smooth-well h-9 w-full rounded-lg px-3 font-mono text-[12px] text-foreground outline-none"
              />
            </label>

            <ModelPresetInput
              value={openaiModelDraft}
              onChange={setOpenaiModelDraft}
              presets={OPENAI_PRESETS}
              placeholder="gpt-4.1-mini"
              ariaLabel="OpenAI 模型"
            />
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <SmoothSwitch
                  checked={allowLoopbackDraft}
                  onCheckedChange={(checked) => {
                    clearOpenAiKeyDraft();
                    setAllowLoopbackDraft(checked);
                    void commitOpenAiEndpoint({ allowLocalLoopback: checked });
                  }}
                  ariaLabel="允许本地回环地址"
                />
                <span className="text-[11.5px] text-muted-foreground">允许本地回环端点</span>
              </div>
              <button
                type="button"
                disabled={endpointSaveStatus === "saving"}
                onClick={() => void commitOpenAiEndpoint()}
                className="cursor-pointer rounded-lg border border-border bg-card px-2.5 py-1 text-[11.5px] font-medium hover:bg-muted disabled:opacity-45"
              >
                {endpointSaveStatus === "saving" ? "保存中…" : "保存端点配置"}
              </button>
            </div>

            {openaiKeyGuard.blockedReason && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-amber-500/45 bg-amber-500/10 px-2.5 py-2 text-[11.5px] text-amber-800 dark:text-amber-300"
              >
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                <span>{openaiKeyGuard.blockedReason}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <SecretKeyInput
                value={validOpenAiDraft?.value ?? ""}
                onChange={(v) => {
                  if (!isOpenAiEndpointConfirmed || !openAiConfirmedOrigin) {
                    clearOpenAiKeyDraft();
                    return;
                  }
                  onKeyDraftChange(
                    "openai-compatible",
                    v
                      ? {
                          value: v,
                          provider: "openai-compatible",
                          confirmedOrigin: openAiConfirmedOrigin,
                        }
                      : null,
                  );
                }}
                placeholder={
                  isOpenAiEndpointConfirmed
                    ? "粘贴 OpenAI-Compatible API Key"
                    : "请先确认并保存有效端点后再录入 Key"
                }
                disabled={
                  !bridgeAvailable ||
                  !vaultStatus?.isOpen ||
                  Boolean(keyBusyProviders["openai-compatible"]) ||
                  !isOpenAiEndpointConfirmed
                }
                hasStoredKey={keyStatuses["openai-compatible"]?.configured ?? false}
                onClear={() => void onClearKey("openai-compatible")}
                ariaLabel="OpenAI-Compatible API key"
                className="min-w-[200px] flex-1"
              />
              <button
                type="button"
                disabled={
                  !bridgeAvailable ||
                  !vaultStatus?.isOpen ||
                  Boolean(keyBusyProviders["openai-compatible"]) ||
                  !isOpenAiEndpointConfirmed ||
                  !validOpenAiDraft?.value.trim()
                }
                onClick={() => {
                  const matched = resolveBoundAiKeyDraft(
                    keyDrafts["openai-compatible"],
                    "openai-compatible",
                    openAiConfirmedOrigin,
                  );
                  if (!isOpenAiEndpointConfirmed || !matched?.value.trim()) {
                    clearOpenAiKeyDraft();
                    return;
                  }
                  void onSaveKey("openai-compatible", matched.confirmedOrigin);
                }}
                className="smooth-button-primary cursor-pointer rounded-lg px-3 py-2 text-[12px] font-medium disabled:opacity-45"
              >
                保存 Key
              </button>
            </div>
          </div>

          {/* Gemini */}
          <div className="space-y-3 rounded-xl border border-border bg-surface/70 p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[13px] font-semibold">Gemini</h3>
              <span
                className={cn(
                  "rounded-full border px-2 py-0.5 text-[10.5px] font-medium",
                  keyStatuses.gemini?.configured
                    ? "border-success/35 bg-success/10 text-success"
                    : "border-border bg-card text-muted-foreground",
                )}
              >
                {keyStatuses.gemini?.configured
                  ? `已配置 · ${keyStatuses.gemini?.keyHint ?? ""}`
                  : "未配置"}
              </span>
            </div>

            <ModelPresetInput
              value={geminiModelDraft}
              onChange={setGeminiModelDraft}
              presets={GEMINI_PRESETS}
              placeholder="gemini-2.5-flash"
              ariaLabel="Gemini 模型"
            />

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() =>
                  void onUpdateAiSettings({
                    gemini: { model: geminiModelDraft.trim() || "gemini-2.5-flash" },
                  })
                }
                className="cursor-pointer rounded-lg border border-border bg-card px-2.5 py-1 text-[11.5px] font-medium hover:bg-muted"
              >
                保存 Gemini 模型
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <SecretKeyInput
                value={validGeminiDraft?.value ?? ""}
                onChange={(v) =>
                  onKeyDraftChange(
                    "gemini",
                    v ? { value: v, provider: "gemini", confirmedOrigin: GEMINI_API_ORIGIN } : null,
                  )
                }
                placeholder="粘贴 Gemini API Key"
                disabled={
                  !bridgeAvailable || !vaultStatus?.isOpen || Boolean(keyBusyProviders.gemini)
                }
                hasStoredKey={keyStatuses.gemini?.configured ?? false}
                onClear={() => void onClearKey("gemini")}
                ariaLabel="Gemini API key"
                className="min-w-[200px] flex-1"
              />
              <button
                type="button"
                disabled={
                  !bridgeAvailable ||
                  !vaultStatus?.isOpen ||
                  Boolean(keyBusyProviders.gemini) ||
                  !validGeminiDraft?.value.trim()
                }
                onClick={() => {
                  const matched = resolveBoundAiKeyDraft(
                    keyDrafts.gemini,
                    "gemini",
                    GEMINI_API_ORIGIN,
                  );
                  if (!matched?.value.trim()) {
                    onKeyDraftChangeRef.current("gemini", null);
                    return;
                  }
                  void onSaveKey("gemini", GEMINI_API_ORIGIN);
                }}
                className="smooth-button-primary cursor-pointer rounded-lg px-3 py-2 text-[12px] font-medium disabled:opacity-45"
              >
                保存 Key
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Vault & Demo Management */}
      <section className="smooth-card space-y-4 rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-4 text-primary" />
            <h2 className="text-[14.5px] font-semibold">Vault 存储与索引</h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!bridgeAvailable || busyAction !== null}
              onClick={() => void onOpenVault()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-[12px] font-medium hover:bg-muted disabled:opacity-45"
            >
              <FolderOpen className="size-3.5" />
              <span>切换或新建 Vault</span>
            </button>
            <button
              type="button"
              disabled={!bridgeAvailable || !vaultStatus?.isOpen || busyAction !== null}
              onClick={() => void onRebuildIndex()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-[12px] font-medium hover:bg-muted disabled:opacity-45"
            >
              <RefreshCw className="size-3.5" />
              <span>重建 FTS5 索引</span>
            </button>
            {!hasDemoBoard && (
              <button
                type="button"
                disabled={!bridgeAvailable || !vaultStatus?.isOpen || busyAction !== null}
                onClick={() => void onRestoreDemoBoard()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-[12px] text-muted-foreground hover:text-foreground disabled:opacity-45"
              >
                <RotateCcw className="size-3.5" />
                <span>重新载入演练板</span>
              </button>
            )}
          </div>
        </div>

        <dl className="grid gap-3 text-[12px] sm:grid-cols-3">
          <div className="smooth-well rounded-xl p-3">
            <dt className="text-muted-foreground">Vault 目录 (SSOT)</dt>
            <dd className="mt-1 truncate font-mono text-[11px]">{vaultStatus?.vaultDir ?? "—"}</dd>
          </div>
          <div className="smooth-well rounded-xl p-3">
            <dt className="text-muted-foreground">OS Cache 隔离目录</dt>
            <dd className="mt-1 truncate font-mono text-[11px]">{vaultStatus?.cacheDir ?? "—"}</dd>
          </div>
          <div className="smooth-well rounded-xl p-3">
            <dt className="text-muted-foreground">SQLite FTS5 索引</dt>
            <dd className="mt-1 truncate font-mono text-[11px]">
              {vaultStatus?.indexDbPath ?? "—"}
            </dd>
          </div>
        </dl>
      </section>

      {/* Desktop Runtime */}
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
            <dd className="font-mono">{appInfo ? `${appInfo.platform} (${appInfo.arch})` : "—"}</dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
