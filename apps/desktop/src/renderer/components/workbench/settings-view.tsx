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
import { AlertTriangle, Copy, FolderOpen, Puzzle, RotateCcw } from "lucide-react";
import * as React from "react";
import { BowerMark } from "@/components/brand/bower-mark";
import { ModelPresetInput, SecretKeyInput } from "@/components/kokonutui/secret-key-input";
import { Button, ConfirmDialog, SegmentedControl, Switch } from "@/components/ui";
import { AdvancedDiagnosticsSection } from "@/components/workbench/advanced-diagnostics-section";
import {
  type BoundAiKeyDraft,
  type BoundAiKeyDraftMap,
  evaluateOpenAiKeySaveGuard,
  resolveBoundAiKeyDraft,
} from "@/lib/taste-helpers";
import { cn } from "@/lib/utils";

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
  onOpenVaultDirectory?: () => Promise<void> | void;
  onCopyVaultPath?: (vaultDir: string) => Promise<void> | void;
  onRebuildIndex: () => Promise<void>;
  onRestoreDemoBoard: () => Promise<void>;
  onOpenAiKeyDrawer?: () => void;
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

const PRIMARY_KEY_SAVE_BTN_CLASS =
  "inline-flex h-9 shrink-0 cursor-pointer items-center justify-center rounded-[8px] border border-transparent bg-[var(--bower-host-accent)] px-3.5 text-[12.5px] font-medium text-[var(--bower-host-accent-fg)] shadow-[var(--bower-host-card-shadow)] whitespace-nowrap transition-[background-color,transform] duration-150 hover:bg-[var(--bower-host-accent-hover)] active:scale-[0.985] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)] disabled:pointer-events-none disabled:opacity-45";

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
  onOpenVaultDirectory,
  onCopyVaultPath,
  onRebuildIndex,
  onRestoreDemoBoard,
  onOpenAiKeyDrawer,
  busyAction,
}: SettingsViewProps) {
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
  const [confirmRotateOpen, setConfirmRotateOpen] = React.useState(false);
  const [rotatingToken, setRotatingToken] = React.useState(false);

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
    setBaseUrlDraft(aiSettings.openaiCompatible.baseUrl);
    setOpenaiModelDraft(aiSettings.openaiCompatible.model);
    setAllowLoopbackDraft(aiSettings.openaiCompatible.allowLocalLoopback);
    setGeminiModelDraft(aiSettings.gemini.model);
  }, [aiSettings]);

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
    <div className="space-y-6">
      {/* 1. Browser Extension Pairing (1-step pairing card + guarded token reset) */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 items-center justify-center rounded-[8px] bg-[var(--bower-host-accent-soft)] text-[var(--bower-host-accent)]">
              <Puzzle className="size-4" />
            </div>
            <div>
              <h3 className="text-[14px] font-semibold text-[var(--bower-host-ink)]">
                浏览器剪藏连接
              </h3>
              <p className="text-[12px] text-[var(--bower-host-ink-2)]">
                安装并配对浏览器扩展后，网页右键或一键即可收藏图片进来
              </p>
            </div>
          </div>

          <span
            className={cn(
              "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-[6px] px-2.5 text-[11.5px] font-medium whitespace-nowrap",
              extensionStatus?.running
                ? "bg-[var(--bower-host-success-soft)] text-[var(--bower-host-success)]"
                : "bg-[var(--bower-host-recess)] text-[var(--bower-host-ink-2)]",
            )}
          >
            <span
              className={cn(
                "size-1.5 rounded-full",
                extensionStatus?.running
                  ? "bg-[var(--bower-host-success)]"
                  : "bg-[var(--bower-host-ink-3)]",
              )}
            />
            <span>{extensionStatus?.running ? "连接已就绪" : "等待启动"}</span>
          </span>
        </div>

        {extensionStatus?.lastError && (
          <div
            role="alert"
            className="rounded-[8px] border border-[var(--bower-host-danger)]/35 bg-[var(--bower-host-danger-soft)] px-3 py-2 text-[12px] text-[var(--bower-host-danger)]"
          >
            连接异常：{extensionStatus.lastError}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            disabled={!bridgeAvailable || busyAction !== null}
            onClick={() => void onCopyPairingCode()}
          >
            <Copy className="size-3.5" />
            <span>一键复制配对码</span>
          </Button>
          <Button
            variant="soft"
            size="sm"
            disabled={!bridgeAvailable || busyAction !== null}
            onClick={onOpenPairingModal}
          >
            <Puzzle className="size-3.5" />
            <span>1 步配对引导</span>
          </Button>
          <Button
            variant="dangerSoft"
            size="sm"
            disabled={!bridgeAvailable || busyAction !== null}
            onClick={() => setConfirmRotateOpen(true)}
          >
            <RotateCcw className="size-3.5" />
            <span>重置配对密钥</span>
          </Button>
        </div>
      </section>

      <div className="h-px bg-[var(--bower-host-border)]" />

      {/* 2. AI Model & Keys */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-[14px] font-semibold text-[var(--bower-host-ink)]">
              AI 深度分析密钥
            </h3>
            <p className="text-[12px] text-[var(--bower-host-ink-2)]">
              密钥只存储在系统钥匙串中，仅在你点击视觉分析、风格归纳或 AI 复刻时按需使用
            </p>
          </div>

          <div className="flex items-center gap-2">
            {onOpenAiKeyDrawer && (
              <Button variant="ghost" size="xs" onClick={onOpenAiKeyDrawer}>
                快速配置弹窗
              </Button>
            )}
            <SegmentedControl
              options={[
                { value: "gemini" as const, label: "Gemini" },
                { value: "openai-compatible" as const, label: "OpenAI 兼容" },
              ]}
              value={aiSettings.activeProvider}
              onValueChange={(next) => void onUpdateAiSettings({ activeProvider: next })}
              size="sm"
              ariaLabel="默认 AI 服务商"
              className="w-[190px]"
            />
          </div>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          {/* OpenAI-Compatible */}
          <div className="space-y-3 rounded-[10px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] p-4">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-[13px] font-semibold text-[var(--bower-host-ink)]">
                OpenAI 兼容接口
              </h4>
              <span
                className={cn(
                  "max-w-[140px] truncate rounded-[5px] px-2 py-0.5 text-[11px] font-medium",
                  keyStatuses["openai-compatible"]?.configured
                    ? "bg-[var(--bower-host-success-soft)] text-[var(--bower-host-success)]"
                    : "bg-[var(--bower-host-recess)] text-[var(--bower-host-ink-3)]",
                )}
              >
                {keyStatuses["openai-compatible"]?.configured
                  ? `已配置 · ${keyStatuses["openai-compatible"]?.keyHint ?? ""}`
                  : "未配置"}
              </span>
            </div>

            <label className="block space-y-1 text-[12px] font-medium text-[var(--bower-host-ink-2)]">
              <span>服务地址</span>
              <input
                type="url"
                aria-invalid={endpointSaveStatus === "error" || undefined}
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
                className={cn(
                  "h-9 w-full rounded-[8px] border bg-[var(--bower-host-well)] px-3 font-mono text-[12px] text-[var(--bower-host-ink)] outline-none transition-[border-color,box-shadow] duration-150",
                  endpointSaveStatus === "error"
                    ? "border-[var(--bower-host-danger)] focus:ring-[3px] focus:ring-[var(--bower-host-danger)]/25"
                    : "border-[var(--bower-host-border-strong)] focus:border-[var(--bower-host-accent)] focus:ring-[3px] focus:ring-[var(--bower-host-ring)]",
                )}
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
                <Switch
                  size="sm"
                  checked={allowLoopbackDraft}
                  onCheckedChange={(checked) => {
                    clearOpenAiKeyDraft();
                    setAllowLoopbackDraft(checked);
                    void commitOpenAiEndpoint({ allowLocalLoopback: checked });
                  }}
                  ariaLabel="允许本机本地服务地址"
                />
                <span className="text-[12px] text-[var(--bower-host-ink-2)]">允许本机端口</span>
              </div>
              <Button
                variant="soft"
                size="xs"
                className="min-w-[96px]"
                loading={endpointSaveStatus === "saving"}
                onClick={() => void commitOpenAiEndpoint()}
              >
                {endpointSaveStatus === "saving" ? "保存中…" : "保存地址"}
              </Button>
            </div>

            {openaiKeyGuard.blockedReason && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-[8px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-warning-soft)] px-2.5 py-2 text-[11.5px] text-[var(--bower-host-ink)]"
              >
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-[var(--bower-host-ink-2)]" />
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
                    ? "粘贴 OpenAI 兼容密钥"
                    : "请先确认并保存服务地址后再录入密钥"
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
                className="min-w-[180px] flex-1"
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
                className={PRIMARY_KEY_SAVE_BTN_CLASS}
              >
                保存 Key
              </button>
            </div>
          </div>

          {/* Gemini */}
          <div className="space-y-3 rounded-[10px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] p-4">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-[13px] font-semibold text-[var(--bower-host-ink)]">Gemini</h4>
              <span
                className={cn(
                  "max-w-[140px] truncate rounded-[5px] px-2 py-0.5 text-[11px] font-medium",
                  keyStatuses.gemini?.configured
                    ? "bg-[var(--bower-host-success-soft)] text-[var(--bower-host-success)]"
                    : "bg-[var(--bower-host-recess)] text-[var(--bower-host-ink-3)]",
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
              <Button
                variant="soft"
                size="xs"
                onClick={() =>
                  void onUpdateAiSettings({
                    gemini: { model: geminiModelDraft.trim() || "gemini-2.5-flash" },
                  })
                }
              >
                保存模型选择
              </Button>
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
                placeholder="粘贴 Gemini 密钥"
                disabled={
                  !bridgeAvailable || !vaultStatus?.isOpen || Boolean(keyBusyProviders.gemini)
                }
                hasStoredKey={keyStatuses.gemini?.configured ?? false}
                onClear={() => void onClearKey("gemini")}
                ariaLabel="Gemini API key"
                className="min-w-[180px] flex-1"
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
                className={PRIMARY_KEY_SAVE_BTN_CLASS}
              >
                保存 Key
              </button>
            </div>
          </div>
        </div>
      </section>

      <div className="h-px bg-[var(--bower-host-border)]" />

      {/* 3. Workspace Folder & Starter Demo Reload */}
      <section className="space-y-3">
        <div>
          <h3 className="text-[14px] font-semibold text-[var(--bower-host-ink)]">
            本地灵感库与示范内容
          </h3>
          <p className="text-[12px] text-[var(--bower-host-ink-2)]">
            你的所有图片与风格文件均保存在本地文件夹中，可随时切换工作目录
          </p>
        </div>

        {vaultStatus?.vaultDir && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[9px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-3 py-2">
            <span
              className="min-w-0 flex-1 select-all break-all font-mono text-[11.5px] text-[var(--bower-host-ink-2)]"
              title={vaultStatus.vaultDir}
            >
              {vaultStatus.vaultDir}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              {onOpenVaultDirectory && (
                <Button
                  variant="soft"
                  size="xs"
                  disabled={!bridgeAvailable || busyAction !== null}
                  onClick={() => void onOpenVaultDirectory()}
                >
                  <FolderOpen className="size-3.5" />
                  <span>打开目录</span>
                </Button>
              )}
              <Button
                variant="soft"
                size="xs"
                onClick={() => {
                  const dir = vaultStatus.vaultDir;
                  if (!dir) return;
                  if (onCopyVaultPath) {
                    void onCopyVaultPath(dir);
                  } else if (typeof navigator !== "undefined" && navigator.clipboard) {
                    void navigator.clipboard.writeText(dir);
                  }
                }}
              >
                <Copy className="size-3.5" />
                <span>复制路径</span>
              </Button>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="soft"
            size="sm"
            disabled={!bridgeAvailable || busyAction !== null}
            onClick={() => void onOpenVault()}
          >
            <FolderOpen className="size-3.5" />
            <span>切换或新建本地库目录</span>
          </Button>
          {!hasDemoBoard && (
            <Button
              variant="ghost"
              size="sm"
              disabled={!bridgeAvailable || !vaultStatus?.isOpen || busyAction !== null}
              loading={busyAction === "restore-demo"}
              onClick={() => void onRestoreDemoBoard()}
            >
              <RotateCcw className="size-3.5" />
              <span>重新载入演练板</span>
            </Button>
          )}
        </div>
      </section>

      {/* 4. About Bower */}
      <section className="space-y-3 rounded-[10px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] p-3.5">
        <div className="flex items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-[10px] bg-[#09090B] text-[#F3F2ED]">
            <BowerMark className="size-6" />
          </span>
          <div className="min-w-0">
            <h3 className="text-[14px] font-semibold text-[var(--bower-host-ink)]">关于 Bower</h3>
            <p className="text-[12px] text-[var(--bower-host-ink-2)]">
              本地优先设计素材工作台 · v{appInfo?.version ?? "—"}
            </p>
          </div>
        </div>
        <p className="text-[11.5px] leading-relaxed text-[var(--bower-host-ink-3)]">
          P2 · 纯三片折纸 B 官方标识。所有素材与索引保留在你的本地 Vault 中，离线可用。
        </p>
      </section>

      {/* 5. Default-collapsed Advanced & Diagnostics */}
      <AdvancedDiagnosticsSection
        bridgeAvailable={bridgeAvailable}
        appInfo={appInfo}
        vaultStatus={vaultStatus}
        extensionStatus={extensionStatus}
        onSaveBridgePort={onSaveBridgePort}
        onRebuildIndex={onRebuildIndex}
        busyAction={busyAction}
      />

      {/* Guarded Reset Pairing Token Confirmation */}
      <ConfirmDialog
        open={confirmRotateOpen}
        onOpenChange={setConfirmRotateOpen}
        title="确认重置扩展配对密钥？"
        description="重置后，已连接的浏览器扩展会话会立即失效，需要在扩展弹窗中重新粘贴新配对码才能继续剪藏。"
        confirmLabel="确认重置"
        cancelLabel="取消"
        tone="danger"
        busy={rotatingToken}
        onConfirm={async () => {
          setRotatingToken(true);
          try {
            await onRotatePairingToken();
          } finally {
            setRotatingToken(false);
          }
        }}
      />
    </div>
  );
}
