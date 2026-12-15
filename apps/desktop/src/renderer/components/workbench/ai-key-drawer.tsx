import {
  type AiKeyStatus,
  type AiProviderId,
  type AiSettings,
  GEMINI_API_ORIGIN,
  normalizeHttpOrigin,
  type UpdateAiSettingsInput,
} from "@bower/shared";
import { AlertTriangle, KeyRound, ShieldCheck, Sparkles } from "lucide-react";
import * as React from "react";
import { ModelPresetInput, SecretKeyInput } from "@/components/kokonutui/secret-key-input";
import { Button, Drawer, SegmentedControl, Switch } from "@/components/ui";
import { type BoundAiKeyDraft, resolveBoundAiKeyDraft } from "@/lib/taste-helpers";
import { cn } from "@/lib/utils";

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
      endpointValidationError = "服务地址格式无效，请输入合法的 HTTP(S) 网址。";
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
    <Drawer
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      title="按需配置 AI 密钥"
      description="仅在点击视觉分析、风格归纳或 AI 复刻时按需使用，不阻塞本地素材与手工组件创作"
      ariaLabel="按需配置 AI 服务密钥"
      side="right"
      size="sm"
      headerBadge={<KeyRound className="size-4 text-[var(--bower-host-accent)]" />}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="flex min-h-full flex-col justify-between gap-5"
      >
        <div className="space-y-4">
          {reasonHint && (
            <div className="rounded-[8px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-accent-soft)] px-3 py-2 text-[12px] text-[var(--bower-host-ink)]">
              {reasonHint}
            </div>
          )}

          <div className="flex items-center gap-2 rounded-[8px] bg-[var(--bower-host-success-soft)] px-3 py-2 text-[12px] font-medium text-[var(--bower-host-success)]">
            <ShieldCheck className="size-4 shrink-0" />
            <span>密钥仅存系统钥匙串，不写入文档、不上传第三方</span>
          </div>

          <div className="space-y-1.5">
            <span className="text-[12px] font-medium text-[var(--bower-host-ink-2)]">
              选择服务商
            </span>
            <SegmentedControl
              options={[
                { value: "gemini" as const, label: "Gemini" },
                { value: "openai-compatible" as const, label: "OpenAI 兼容" },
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
              <span className="text-[12px] font-medium text-[var(--bower-host-ink-2)]">
                Gemini 模型
              </span>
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
              <label className="block space-y-1 text-[12px] font-medium text-[var(--bower-host-ink-2)]">
                <span>接口地址</span>
                <input
                  type="url"
                  aria-invalid={endpointValidationError !== null || undefined}
                  value={baseUrl}
                  onChange={(e) => {
                    setBaseUrl(e.target.value);
                    updateKeyDraft(null);
                  }}
                  placeholder="https://api.openai.com/v1"
                  className={cn(
                    "h-9 w-full rounded-[8px] border bg-[var(--bower-host-surface)] px-3 font-mono text-[12.5px] text-[var(--bower-host-ink)] outline-none transition-[border-color,box-shadow] duration-150",
                    endpointValidationError
                      ? "border-[var(--bower-host-danger)] focus:ring-[3px] focus:ring-[var(--bower-host-danger)]/25"
                      : "border-[var(--bower-host-border-strong)] focus:border-[var(--bower-host-accent)] focus:ring-[3px] focus:ring-[var(--bower-host-ring)]",
                  )}
                />
              </label>

              <div className="space-y-1.5">
                <span className="text-[12px] font-medium text-[var(--bower-host-ink-2)]">
                  模型名称
                </span>
                <ModelPresetInput
                  value={openaiModel}
                  onChange={setOpenaiModel}
                  presets={OPENAI_PRESETS}
                  placeholder="gpt-4.1-mini"
                  ariaLabel="OpenAI-Compatible 模型 ID"
                />
              </div>

              <div className="flex items-center justify-between gap-3 rounded-[9px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-3 py-2.5">
                <div>
                  <div className="text-[12.5px] font-medium text-[var(--bower-host-ink)]">
                    允许本机本地服务地址
                  </div>
                  <div className="text-[11.5px] text-[var(--bower-host-ink-2)]">
                    用于连接本机运行的 Ollama 等本地模型
                  </div>
                </div>
                <Switch
                  size="sm"
                  checked={allowLoopback}
                  onCheckedChange={(checked) => {
                    setAllowLoopback(checked);
                    updateKeyDraft(null);
                  }}
                  ariaLabel="允许本机本地服务地址"
                />
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium text-[var(--bower-host-ink-2)]">
                API 密钥
              </span>
              {currentStatus?.configured && (
                <span className="font-mono text-[11px] text-[var(--bower-host-success)]">
                  已配置 · {currentStatus.keyHint ?? "已保存"}
                </span>
              )}
            </div>
            <SecretKeyInput
              value={activeKeyDraft?.value ?? ""}
              disabled={!vaultOpen || saving || currentConfirmedOrigin === null}
              invalid={Boolean(submitError)}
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
                  ? "已存入系统钥匙串；如需更换请粘贴新密钥"
                  : `输入 ${provider === "gemini" ? "Gemini" : "OpenAI 兼容"} API 密钥`
              }
              hasStoredKey={Boolean(currentStatus?.configured)}
              onClear={currentStatus?.configured ? () => void onDeleteKey(provider) : undefined}
              ariaLabel="AI API Key"
            />
          </div>

          {visibleError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-[8px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-warning-soft)] px-3 py-2 text-[12px] text-[var(--bower-host-ink)]"
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[var(--bower-host-ink-2)]" />
              <span>{visibleError}</span>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--bower-host-border)] pt-4">
          <Button variant="soft" size="sm" onClick={onClose}>
            取消
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            loading={saving}
            disabled={!canSubmit}
            className="min-w-[112px]"
          >
            <Sparkles className="size-3.5" />
            <span>{saving ? "保存中…" : "保存并继续"}</span>
          </Button>
        </div>
      </form>
    </Drawer>
  );
}
