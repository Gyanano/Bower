import {
  type AiKeyStatus,
  type AiProviderId,
  type AiSettings,
  GEMINI_API_ORIGIN,
  normalizeHttpOrigin,
  type UpdateAiSettingsInput,
} from "@bower/shared";
import { AlertTriangle, KeyRound, ShieldCheck, Sparkles, X } from "lucide-react";
import * as React from "react";
import { ModelPresetInput, SecretKeyInput } from "@/components/kokonutui/secret-key-input";
import { SegmentedControl } from "@/components/smoothui/segmented-control";
import { SmoothSwitch } from "@/components/smoothui/smooth-switch";
import { type BoundAiKeyDraft, resolveBoundAiKeyDraft } from "@/lib/taste-helpers";

export interface AiKeyDrawerProps {
  open: boolean;
  onClose: () => void;
  aiSettings: AiSettings;
  keyStatuses: Partial<Record<AiProviderId, AiKeyStatus>>;
  vaultOpen: boolean;
  reasonHint?: string | null;
  initialKeyDraft?: BoundAiKeyDraft | null;
  onKeyDraftChange?: (draft: BoundAiKeyDraft | null) => void;
  onSaveConfig: (input: {
    settings: UpdateAiSettingsInput;
    provider: AiProviderId;
    apiKeyDraft?: string;
  }) => Promise<void>;
  onDeleteKey: (provider: AiProviderId) => Promise<void>;
}

const GEMINI_PRESETS = [
  { id: "gemini-2.5-flash", label: "gemini-2.5-flash", tag: "推荐" },
  { id: "gemini-2.5-pro", label: "gemini-2.5-pro", tag: "高质量" },
];

const OPENAI_PRESETS = [
  { id: "gpt-4.1-mini", label: "gpt-4.1-mini", tag: "快速" },
  { id: "gpt-4.1", label: "gpt-4.1", tag: "精确" },
];

export function AiKeyDrawer({
  open,
  onClose,
  aiSettings,
  keyStatuses,
  vaultOpen,
  reasonHint,
  initialKeyDraft = null,
  onKeyDraftChange,
  onSaveConfig,
  onDeleteKey,
}: AiKeyDrawerProps) {
  const [provider, setProvider] = React.useState<AiProviderId>(aiSettings.activeProvider);
  const [geminiModel, setGeminiModel] = React.useState(aiSettings.gemini.model);
  const [baseUrl, setBaseUrl] = React.useState(aiSettings.openaiCompatible.baseUrl);
  const [openaiModel, setOpenaiModel] = React.useState(aiSettings.openaiCompatible.model);
  const [allowLoopback, setAllowLoopback] = React.useState(
    aiSettings.openaiCompatible.allowLocalLoopback,
  );
  const [apiKeyDraft, setApiKeyDraft] = React.useState<BoundAiKeyDraft | null>(initialKeyDraft);
  const [saving, setSaving] = React.useState(false);
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  const onKeyDraftChangeRef = React.useRef(onKeyDraftChange);
  onKeyDraftChangeRef.current = onKeyDraftChange;

  const updateKeyDraft = React.useCallback((next: BoundAiKeyDraft | null) => {
    setApiKeyDraft(next);
    onKeyDraftChangeRef.current?.(next);
  }, []);

  React.useEffect(() => {
    return () => {
      onKeyDraftChangeRef.current?.(null);
    };
  }, []);

  React.useEffect(() => {
    if (!open) {
      setApiKeyDraft(null);
      onKeyDraftChangeRef.current?.(null);
      return;
    }
    setProvider(aiSettings.activeProvider);
    setGeminiModel(aiSettings.gemini.model);
    setBaseUrl(aiSettings.openaiCompatible.baseUrl);
    setOpenaiModel(aiSettings.openaiCompatible.model);
    setAllowLoopback(aiSettings.openaiCompatible.allowLocalLoopback);
    setApiKeyDraft(null);
    onKeyDraftChangeRef.current?.(null);
    setSubmitError(null);
  }, [aiSettings, open]);

  if (!open) {
    return null;
  }

  let endpointValidationError: string | null = null;
  let currentConfirmedOrigin: string | null = GEMINI_API_ORIGIN;
  if (provider === "openai-compatible") {
    try {
      currentConfirmedOrigin = normalizeHttpOrigin(baseUrl.trim() || "https://api.openai.com/v1");
    } catch {
      currentConfirmedOrigin = null;
      endpointValidationError = "Endpoint Base URL 格式无效，请输入合法的 HTTP(S) URL。";
    }
  }

  const activeKeyDraft = resolveBoundAiKeyDraft(apiKeyDraft, provider, currentConfirmedOrigin);
  const currentStatus = keyStatuses[provider];
  const visibleError = submitError ?? endpointValidationError;
  const canSubmit =
    vaultOpen &&
    !saving &&
    endpointValidationError === null &&
    currentConfirmedOrigin !== null &&
    ((activeKeyDraft?.value.trim().length ?? 0) > 0 || Boolean(currentStatus?.configured));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSaving(true);
    setSubmitError(null);
    try {
      await onSaveConfig({
        provider,
        apiKeyDraft: activeKeyDraft?.value.trim() || undefined,
        settings: {
          activeProvider: provider,
          gemini: { model: geminiModel.trim() || "gemini-2.5-flash" },
          openaiCompatible: {
            baseUrl: baseUrl.trim() || "https://api.openai.com/v1",
            model: openaiModel.trim() || "gpt-4.1-mini",
            allowLocalLoopback: allowLoopback,
          },
        },
      });
      updateKeyDraft(null);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[2px]">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="按需配置 AI Provider Key"
        className="flex h-full w-full max-w-md flex-col border-l border-border bg-card shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 items-center justify-center rounded-xl bg-primary/12 text-primary">
              <KeyRound className="size-4" />
            </div>
            <div>
              <h2 className="text-[14.5px] font-semibold">配置 AI 能力密钥</h2>
              <p className="text-[11.5px] text-muted-foreground">
                按需启用，仅用于单图视觉解析与多图风格蒸馏
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭 Key 配置抽屉"
            className="flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="flex flex-1 flex-col justify-between overflow-y-auto p-5"
        >
          <div className="space-y-4">
            {reasonHint && (
              <div className="rounded-xl border border-primary/25 bg-primary/8 px-3.5 py-2.5 text-[12px] text-foreground">
                {reasonHint}
              </div>
            )}

            <div className="rounded-xl border border-success/35 bg-success/8 px-3.5 py-2.5 text-[12px] text-foreground">
              <div className="flex items-center gap-2 font-semibold">
                <ShieldCheck className="size-4 shrink-0 text-success" />
                <span>API Key 仅存本机系统钥匙串，不写入 Vault、不上传第三方</span>
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="text-[12px] font-medium text-muted-foreground">
                选择活跃 Provider
              </span>
              <SegmentedControl
                options={[
                  { value: "gemini" as const, label: "Gemini" },
                  { value: "openai-compatible" as const, label: "OpenAI-Compatible" },
                ]}
                value={provider}
                onValueChange={(nextProvider) => {
                  setProvider(nextProvider);
                  setSubmitError(null);
                  updateKeyDraft(null);
                }}
                fullWidth
                size="sm"
                ariaLabel="AI Provider"
              />
            </div>

            {provider === "gemini" ? (
              <div className="space-y-2">
                <span className="text-[12px] font-medium text-muted-foreground">Gemini 模型</span>
                <ModelPresetInput
                  value={geminiModel}
                  onChange={setGeminiModel}
                  presets={GEMINI_PRESETS}
                  placeholder="gemini-2.5-flash"
                  ariaLabel="Gemini 模型名称"
                />
              </div>
            ) : (
              <div className="space-y-3">
                <label className="block space-y-1 text-[12px] font-medium text-muted-foreground">
                  <span>Endpoint Base URL</span>
                  <input
                    type="url"
                    value={baseUrl}
                    onChange={(e) => {
                      setBaseUrl(e.target.value);
                      updateKeyDraft(null);
                    }}
                    placeholder="https://api.openai.com/v1"
                    className="smooth-well h-9 w-full rounded-lg px-3 font-mono text-[12.5px] text-foreground outline-none"
                  />
                </label>

                <div className="space-y-1.5">
                  <span className="text-[12px] font-medium text-muted-foreground">模型 ID</span>
                  <ModelPresetInput
                    value={openaiModel}
                    onChange={setOpenaiModel}
                    presets={OPENAI_PRESETS}
                    placeholder="gpt-4.1-mini"
                    ariaLabel="OpenAI-Compatible 模型 ID"
                  />
                </div>

                <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-surface px-3 py-2.5">
                  <div>
                    <div className="text-[12px] font-medium">允许本地回环端点</div>
                    <div className="text-[11px] text-muted-foreground">
                      例如 Ollama / LM Studio（127.0.0.1 / localhost）
                    </div>
                  </div>
                  <SmoothSwitch
                    checked={allowLoopback}
                    onCheckedChange={(checked) => {
                      setAllowLoopback(checked);
                      updateKeyDraft(null);
                    }}
                    ariaLabel="允许本地回环端点"
                  />
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-medium text-muted-foreground">API Key</span>
                {currentStatus?.configured && (
                  <span className="font-mono text-[11px] text-success">
                    已配置 · {currentStatus.keyHint ?? "Stored"}
                  </span>
                )}
              </div>
              <SecretKeyInput
                value={activeKeyDraft?.value ?? ""}
                disabled={!vaultOpen || saving || currentConfirmedOrigin === null}
                onChange={(nextVal) => {
                  if (!currentConfirmedOrigin) {
                    updateKeyDraft(null);
                    return;
                  }
                  updateKeyDraft(
                    nextVal
                      ? {
                          value: nextVal,
                          provider,
                          confirmedOrigin: currentConfirmedOrigin,
                        }
                      : null,
                  );
                }}
                placeholder={
                  currentStatus?.configured
                    ? "已存储系统钥匙串；如需更换请粘贴新 Key"
                    : `输入 ${provider === "gemini" ? "Gemini" : "OpenAI-Compatible"} API Key`
                }
                hasStoredKey={Boolean(currentStatus?.configured)}
                onClear={currentStatus?.configured ? () => void onDeleteKey(provider) : undefined}
                ariaLabel="AI API Key"
              />
            </div>

            {visibleError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-amber-500/45 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-800 dark:text-amber-300"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <span>{visibleError}</span>
              </div>
            )}
          </div>

          <div className="mt-6 flex items-center justify-end gap-2 border-t border-border pt-4">
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-xl border border-border bg-surface px-3.5 py-2 text-[12.5px] font-medium hover:bg-muted"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="smooth-button-primary inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-4 py-2 text-[12.5px] font-medium disabled:pointer-events-none disabled:opacity-45"
            >
              <Sparkles className="size-3.5" />
              <span>{saving ? "正在保存…" : "保存并继续"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
