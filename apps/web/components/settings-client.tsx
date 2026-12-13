"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { motion, useReducedMotion } from "motion/react";
import {
  Bot,
  Check,
  Cpu,
  Flame,
  Languages,
  Laptop,
  Loader2,
  Moon,
  PlugZap,
  Puzzle,
  Save,
  Sparkles,
  Sun,
} from "lucide-react";
import { DiagnosticsSettingsCard } from "@/components/diagnostics/diagnostics-settings-card";
import { BrowserExtensionPanel } from "@/components/extension/browser-extension-dialog";
import {
  ModelPresetInput,
  SecretKeyInput,
  type ModelPresetOption,
} from "@/components/kokonutui/secret-key-input";
import { useBowerShell } from "@/components/layout/app-shell";
import { setBowerTheme } from "@/components/smoothui/command-palette";
import { MagneticButton } from "@/components/smoothui/magnetic-button";
import { SegmentedControl } from "@/components/smoothui/segmented-control";
import { SmoothCheckbox } from "@/components/smoothui/smooth-switch";
import { Button } from "@/components/ui/button";
import {
  getApiErrorMessage,
  seedDemoInspirations,
  testAiSettings,
  updateAiSettings,
  updateAppPreferences,
  type AIProvider,
  type AISettings,
  type AppPreferences,
  type DiagnosticsSettings,
  type UILanguage,
} from "@/lib/api";
import { formatUtcTimestamp } from "@/lib/format";
import type { CopyDictionary } from "@/lib/i18n";
import { cn } from "@/lib/utils";

interface ProviderMeta {
  id: AIProvider;
  label: string;
  modelPlaceholder: string;
  iconBgClass: string;
  presets: ReadonlyArray<ModelPresetOption>;
}

const PROVIDER_CARDS: ReadonlyArray<ProviderMeta> = [
  {
    id: "openai",
    label: "OpenAI",
    modelPlaceholder: "gpt-4.1-mini",
    iconBgClass: "bg-[#0071E3]/12 text-[#0071E3] dark:bg-[#2997FF]/18 dark:text-[#2997FF]",
    presets: [
      { id: "gpt-4.1-mini", label: "gpt-4.1-mini", tag: "Default" },
      { id: "gpt-4.1", label: "gpt-4.1" },
      { id: "gpt-4o", label: "gpt-4o" },
    ],
  },
  {
    id: "anthropic",
    label: "Anthropic",
    modelPlaceholder: "claude-3-5-haiku-latest",
    iconBgClass: "bg-[#FF9500]/12 text-[#B25E00] dark:bg-[#FF9F0A]/18 dark:text-[#FFD60A]",
    presets: [
      { id: "claude-3-5-haiku-latest", label: "claude-3-5-haiku-latest", tag: "Fast" },
      { id: "claude-3-5-sonnet-latest", label: "claude-3-5-sonnet-latest", tag: "Pro" },
    ],
  },
  {
    id: "google",
    label: "Google AI Studio",
    modelPlaceholder: "gemini-2.5-flash",
    iconBgClass: "bg-[#5856D6]/12 text-[#5856D6] dark:bg-[#5E5CE6]/20 dark:text-[#9F9DFF]",
    presets: [
      { id: "gemini-2.5-flash", label: "gemini-2.5-flash", tag: "Fast" },
      { id: "gemini-2.5-pro", label: "gemini-2.5-pro", tag: "Pro" },
    ],
  },
  {
    id: "volcengine",
    label: "Volcano / Ark",
    modelPlaceholder: "doubao-1-5-vision-pro-32k",
    iconBgClass: "bg-[#FF3B30]/12 text-[#D70015] dark:bg-[#FF453A]/18 dark:text-[#FF6961]",
    presets: [
      { id: "doubao-1-5-vision-pro-32k", label: "doubao-1-5-vision-pro-32k", tag: "Vision" },
      { id: "ep-custom-endpoint", label: "ep-custom-endpoint", tag: "Endpoint" },
    ],
  },
];

const providerMetaMap: Record<AIProvider, ProviderMeta> = {
  openai: PROVIDER_CARDS[0],
  anthropic: PROVIDER_CARDS[1],
  google: PROVIDER_CARDS[2],
  volcengine: PROVIDER_CARDS[3],
};

function renderProviderIcon(id: AIProvider) {
  switch (id) {
    case "openai":
      return <Sparkles className="size-4" strokeWidth={1.9} />;
    case "anthropic":
      return <Bot className="size-4" strokeWidth={1.9} />;
    case "google":
      return <Cpu className="size-4" strokeWidth={1.9} />;
    case "volcengine":
      return <Flame className="size-4" strokeWidth={1.9} />;
  }
}

export function SettingsClient({
  copy,
  preferences,
  settings,
  diagnosticsSettings,
}: {
  copy: CopyDictionary;
  preferences: AppPreferences;
  settings: AISettings;
  diagnosticsSettings?: DiagnosticsSettings | null;
}) {
  const router = useRouter();
  const prefersReducedMotion = useReducedMotion();
  const { setIslandState, theme } = useBowerShell();
  const initialProvider = settings.provider ?? "openai";
  const [provider, setProvider] = useState<AIProvider>(initialProvider);
  const [modelId, setModelId] = useState(
    settings.model_id ?? providerMetaMap[initialProvider].modelPlaceholder,
  );
  const [apiKey, setApiKey] = useState("");
  const [isApiKeyDirty, setIsApiKeyDirty] = useState(false);
  const [clearApiKey, setClearApiKey] = useState(false);
  const [uiLanguage, setUiLanguage] = useState<UILanguage>(preferences.ui_language);
  const [storedProvider, setStoredProvider] = useState<AIProvider | null>(settings.provider);
  const [hasStoredKey, setHasStoredKey] = useState(settings.has_api_key);
  const [storedKeyMask, setStoredKeyMask] = useState(settings.api_key_mask ?? "");
  const [keyUpdatedAt, setKeyUpdatedAt] = useState(settings.updated_at);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [isUpdatingLanguage, setIsUpdatingLanguage] = useState(false);
  const [isSeedingDemo, setIsSeedingDemo] = useState(false);

  function handleProviderChange(nextProvider: AIProvider) {
    setProvider(nextProvider);
    setModelId(providerMetaMap[nextProvider].modelPlaceholder);
  }

  async function persistSettings() {
    const aiSettingsResult = await updateAiSettings({
      provider,
      model_id: modelId.trim() || null,
      ...(clearApiKey ? { clear_api_key: true as const } : {}),
      ...(!clearApiKey && isApiKeyDirty && apiKey.trim() ? { api_key: apiKey.trim() } : {}),
    });
    setApiKey("");
    setIsApiKeyDirty(false);
    setClearApiKey(false);
    setStoredProvider(aiSettingsResult.data.provider);
    setHasStoredKey(aiSettingsResult.data.has_api_key);
    setStoredKeyMask(aiSettingsResult.data.api_key_mask ?? "");
    setKeyUpdatedAt(aiSettingsResult.data.updated_at);
    setFeedback(copy.actionSaved);
    setIslandState({ status: "copied", title: copy.actionSaved }, 2400);
    router.refresh();
  }

  async function handleTest() {
    setError(null);
    setFeedback(null);
    setIsTesting(true);
    try {
      const result = await testAiSettings({
        provider,
        model_id: modelId.trim() || null,
        api_key: apiKey.trim() || null,
      });
      setFeedback(result.data.message);
      setIslandState(
        { status: "copied", title: result.data.message },
        2800,
      );
    } catch (submissionError) {
      const message = getApiErrorMessage(submissionError);
      setError(message);
      setIslandState({ status: "error", title: copy.islandError, subtitle: message }, 3600);
    } finally {
      setIsTesting(false);
    }
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setFeedback(null);
    setIsSaving(true);
    try {
      await persistSettings();
    } catch (submissionError) {
      const message = getApiErrorMessage(submissionError);
      setError(message);
      setIslandState({ status: "error", title: copy.islandError, subtitle: message }, 3600);
    } finally {
      setIsSaving(false);
    }
  }

  async function handleTestAndSave() {
    setError(null);
    setFeedback(null);
    setIsTesting(true);
    try {
      const result = await testAiSettings({
        provider,
        model_id: modelId.trim() || null,
        api_key: apiKey.trim() || null,
      });
      setFeedback(result.data.message);
      setIsTesting(false);
      setIsSaving(true);
      await persistSettings();
    } catch (submissionError) {
      const message = getApiErrorMessage(submissionError);
      setError(message);
      setIslandState({ status: "error", title: copy.islandError, subtitle: message }, 3600);
    } finally {
      setIsTesting(false);
      setIsSaving(false);
    }
  }

  async function handleLanguageSwitch(nextLanguage: UILanguage) {
    if (nextLanguage === uiLanguage || isUpdatingLanguage) {
      return;
    }
    setError(null);
    setFeedback(null);
    setIsUpdatingLanguage(true);
    const previous = uiLanguage;
    setUiLanguage(nextLanguage);
    try {
      await updateAppPreferences({ ui_language: nextLanguage });
      setFeedback(copy.languageSwitchSaved);
      setIslandState({ status: "copied", title: copy.languageSwitchSaved }, 2400);
      router.refresh();
    } catch (submissionError) {
      setUiLanguage(previous);
      setError(getApiErrorMessage(submissionError));
    } finally {
      setIsUpdatingLanguage(false);
    }
  }

  async function handleForceSeedDemo() {
    setError(null);
    setFeedback(null);
    setIsSeedingDemo(true);
    setIslandState({ status: "uploading", title: copy.loadingDemo, progress: 55 });
    try {
      await seedDemoInspirations(true);
      setFeedback(copy.demoLoadedToast);
      setIslandState(
        { status: "copied", title: copy.islandDemoSeeded, progress: 100 },
        3200,
      );
      router.refresh();
    } catch (submissionError) {
      const message = getApiErrorMessage(submissionError);
      setError(message);
      setIslandState({ status: "error", title: copy.islandError, subtitle: message }, 3600);
    } finally {
      setIsSeedingDemo(false);
    }
  }

  const hasVisibleStoredKey = hasStoredKey && storedProvider === provider;

  function handleApiKeyFocus() {
    if (!clearApiKey && hasVisibleStoredKey && !isApiKeyDirty) {
      setApiKey("");
      setIsApiKeyDirty(true);
    }
  }

  function handleApiKeyBlur() {
    if (!clearApiKey && hasVisibleStoredKey && isApiKeyDirty && !apiKey.trim()) {
      setApiKey("");
      setIsApiKeyDirty(false);
    }
  }

  const displayedApiKeyValue =
    clearApiKey
      ? ""
      : isApiKeyDirty
        ? apiKey
        : hasVisibleStoredKey
          ? storedKeyMask
          : "";

  const activeProviderMeta = providerMetaMap[provider];

  return (
    <div className="mx-auto w-full max-w-4xl px-4 pb-12 sm:px-6 lg:px-8">
      <div className="space-y-5">
        {/* 1. Appearance & Language (Grouped Settings Card) */}
        <section className="smooth-card rounded-2xl border border-border bg-card p-5 sm:p-6">
          <div className="mb-4 flex items-start gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#5856D6]/12 text-[#5856D6] dark:bg-[#5E5CE6]/20 dark:text-[#9F9DFF]">
              <Languages size={18} strokeWidth={1.8} />
            </div>
            <div className="min-w-0 space-y-0.5">
              <h2 className="font-headline text-[17px] font-semibold tracking-tight text-foreground">
                {copy.settingsSystemTitle}
              </h2>
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                {copy.languageDescription}
              </p>
            </div>
          </div>

          <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface/75">
            {/* Language Row */}
            <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="text-[13.5px] font-medium text-foreground">
                  {copy.uiLanguage}
                </p>
                <p className="text-[12px] text-muted-foreground">
                  {copy.languageDescription}
                </p>
              </div>
              <SegmentedControl<UILanguage>
                layoutId="settings-language-segment"
                size="sm"
                ariaLabel={copy.uiLanguage}
                value={uiLanguage}
                onValueChange={(nextLang) => void handleLanguageSwitch(nextLang)}
                options={[
                  { value: "zh-CN", label: copy.languageZhLabel, disabled: isUpdatingLanguage },
                  { value: "en", label: copy.languageEnLabel, disabled: isUpdatingLanguage },
                ]}
              />
            </div>

            {/* Appearance Row */}
            <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="text-[13.5px] font-medium text-foreground">
                  {copy.appearanceLabel}
                </p>
                <p className="text-[12px] text-muted-foreground">
                  {copy.appearanceDescription}
                </p>
              </div>
              <SegmentedControl<"light" | "dark">
                layoutId="settings-theme-segment"
                size="sm"
                ariaLabel={copy.appearanceLabel}
                value={theme}
                onValueChange={(nextTheme) => setBowerTheme(nextTheme)}
                options={[
                  {
                    value: "light",
                    label: copy.themeLight,
                    icon: <Sun className="size-3.5 text-[#FF9F0A]" />,
                  },
                  {
                    value: "dark",
                    label: copy.themeDark,
                    icon: <Moon className="size-3.5 text-[#5E5CE6]" />,
                  },
                ]}
              />
            </div>
          </div>
        </section>

        {/* 2. LLM Vision Analysis Engine (KokonutUI Provider Grid + Presets + SecretKeyInput + SmoothCheckbox) */}
        <section className="smooth-card rounded-2xl border border-border bg-card p-5 sm:p-6">
          <div className="mb-5 flex items-start gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/12 text-primary">
              <Cpu size={18} strokeWidth={1.8} />
            </div>
            <div className="min-w-0 space-y-0.5">
              <h2 className="font-headline text-[17px] font-semibold tracking-tight text-foreground">
                {copy.providerSectionTitle}
              </h2>
              <p className="max-w-2xl text-[13px] leading-relaxed text-muted-foreground">
                {copy.providerSectionDescription}
              </p>
            </div>
          </div>

          <form className="space-y-5" onSubmit={handleSave}>
            {/* Provider 4-Card Selector Grid */}
            <div className="space-y-2">
              <span className="block text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                {copy.aiProvider}
              </span>
              <div className="relative isolate grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {PROVIDER_CARDS.map((card) => {
                  const isActive = provider === card.id;
                  return (
                    <button
                      key={card.id}
                      type="button"
                      onClick={() => handleProviderChange(card.id)}
                      aria-pressed={isActive}
                      className={cn(
                        "relative z-10 flex min-w-0 cursor-pointer flex-col items-start gap-2 rounded-xl border p-3 text-left transition-colors duration-150 outline-none select-none",
                        "focus-visible:apple-ring active:scale-[0.985]",
                        isActive
                          ? "border-primary/45 text-foreground"
                          : "border-border bg-surface/75 text-muted-foreground hover:border-border-strong hover:text-foreground",
                      )}
                    >
                      {isActive && (
                        <motion.div
                          layoutId="settings-ai-provider-card"
                          transition={
                            prefersReducedMotion
                              ? { duration: 0.01 }
                              : { type: "spring", stiffness: 520, damping: 36 }
                          }
                          className="absolute inset-0 -z-10 rounded-xl border border-primary/40 bg-card shadow-xs ring-1 ring-primary/15"
                        />
                      )}

                      <div className="flex w-full items-center justify-between gap-2">
                        <span
                          className={cn(
                            "flex size-7 shrink-0 items-center justify-center rounded-lg",
                            card.iconBgClass,
                          )}
                        >
                          {renderProviderIcon(card.id)}
                        </span>
                        {isActive && (
                          <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                            <Check className="size-3" strokeWidth={2.5} />
                          </span>
                        )}
                      </div>

                      <div className="min-w-0 w-full">
                        <p className="truncate text-[13px] font-semibold tracking-tight text-foreground">
                          {card.label}
                        </p>
                        <p className="mt-0.5 truncate font-mono text-[10.5px] text-muted-foreground">
                          {card.modelPlaceholder}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Model ID & Provider Preset Chips */}
            <div className="space-y-1.5">
              <span className="block text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                {copy.aiModel}
              </span>
              <ModelPresetInput
                value={modelId}
                onChange={setModelId}
                presets={activeProviderMeta.presets}
                placeholder={activeProviderMeta.modelPlaceholder}
                layoutId="settings-model-preset"
                ariaLabel={copy.aiModel}
              />
            </div>

            {/* Masked Secret Key Well + SmoothCheckbox Clear */}
            <div className="space-y-3 rounded-xl border border-border bg-surface/75 p-4">
              <div className="space-y-1.5">
                <span className="block text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                  {copy.apiKey}
                </span>
                <SecretKeyInput
                  value={displayedApiKeyValue}
                  onChange={(nextValue) => {
                    setClearApiKey(false);
                    setApiKey(nextValue);
                    setIsApiKeyDirty(true);
                  }}
                  onFocus={handleApiKeyFocus}
                  onBlur={handleApiKeyBlur}
                  placeholder={hasVisibleStoredKey && !clearApiKey ? undefined : "sk-..."}
                  hasStoredKey={hasVisibleStoredKey && !clearApiKey}
                  storedBadgeLabel={uiLanguage === "en" ? "Stored" : "已保存"}
                  showLabel={uiLanguage === "en" ? "Show key" : "显示密钥"}
                  hideLabel={uiLanguage === "en" ? "Hide key" : "隐藏密钥"}
                  clearLabel={copy.clearApiKey}
                  onClear={() => {
                    setApiKey("");
                    setIsApiKeyDirty(true);
                    setClearApiKey(true);
                  }}
                  ariaLabel={copy.apiKey}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted-foreground">
                <span>{copy.storedLocally}</span>
                {hasVisibleStoredKey && keyUpdatedAt ? (
                  <span className="font-mono text-[11px]">
                    {copy.updatedAtLabel} {formatUtcTimestamp(keyUpdatedAt, uiLanguage)}
                  </span>
                ) : null}
              </div>

              <SmoothCheckbox
                checked={clearApiKey}
                onCheckedChange={(checked) => {
                  setClearApiKey(checked);
                  if (checked) {
                    setApiKey("");
                    setIsApiKeyDirty(true);
                  }
                }}
                label={copy.clearApiKey}
              />
            </div>

            {/* Tactile Action Buttons */}
            <div className="flex flex-wrap items-center gap-2.5">
              <Button
                type="button"
                variant="outline"
                disabled={isTesting || isSaving}
                onClick={() => void handleTest()}
                className="rounded-lg"
              >
                <PlugZap className="size-3.5" />
                <span>{isTesting ? copy.testing : copy.testConnection}</span>
              </Button>
              <MagneticButton
                type="submit"
                variant="primary"
                size="md"
                disabled={isSaving || isTesting}
                className="rounded-lg"
              >
                <Save className="size-3.5" />
                <span>{isSaving ? copy.saving : copy.saveSettings}</span>
              </MagneticButton>
              <Button
                type="button"
                variant="outline"
                disabled={isSaving || isTesting}
                onClick={() => void handleTestAndSave()}
                className="rounded-lg"
              >
                <Sparkles className="size-3.5 text-primary" />
                <span>{isSaving || isTesting ? copy.testing : copy.saveAndTest}</span>
              </Button>
            </div>
          </form>
        </section>

        {/* 3. Chrome & Edge Browser Extension Quick Install Center */}
        <section className="smooth-card rounded-2xl border border-border bg-card p-5 sm:p-6">
          <div className="mb-5 flex items-start gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#0071E3]/12 text-[#0071E3] dark:bg-[#2997FF]/20 dark:text-[#2997FF]">
              <Puzzle size={18} strokeWidth={1.8} />
            </div>
            <div className="min-w-0 space-y-0.5">
              <h2 className="font-headline text-[17px] font-semibold tracking-tight text-foreground">
                {copy.settingsExtensionSectionTitle}
              </h2>
              <p className="max-w-2xl text-[13px] leading-relaxed text-muted-foreground">
                {copy.settingsExtensionSectionDesc}
              </p>
            </div>
          </div>

          <BrowserExtensionPanel
            copy={copy}
            compact
            onStatusChange={(status) => {
              setIslandState(
                {
                  status: status.kind,
                  title: status.title,
                  detail: status.detail,
                },
                3400,
              );
            }}
          />
        </section>

        {/* 4. Logs, Diagnostics & Crash Vault */}
        <DiagnosticsSettingsCard
          copy={copy}
          initialSettings={diagnosticsSettings}
          onStatusChange={(status) => {
            setIslandState(
              {
                status: status.kind,
                title: status.title,
                detail: status.detail,
              },
              3400,
            );
          }}
        />

        {/* 5. Windows Desktop App & Curated Demo Seed */}
        <section className="smooth-card rounded-2xl border border-border bg-card p-5 sm:p-6">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="flex items-start gap-3 rounded-xl border border-border bg-surface/75 p-4">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
                <Laptop size={17} strokeWidth={1.8} />
              </div>
              <div className="min-w-0 space-y-1">
                <h3 className="font-headline text-[14.5px] font-semibold tracking-tight text-foreground">
                  {copy.settingsDesktopSectionTitle}
                </h3>
                <p className="text-[12.5px] leading-relaxed text-muted-foreground">
                  {copy.settingsDesktopSectionDesc}
                </p>
              </div>
            </div>

            <div className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-surface/75 p-4">
              <div className="flex items-start gap-3">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/12 text-primary">
                  <Sparkles size={17} strokeWidth={1.8} />
                </div>
                <div className="min-w-0 space-y-1">
                  <h3 className="font-headline text-[14.5px] font-semibold tracking-tight text-foreground">
                    {copy.settingsDemoSectionTitle}
                  </h3>
                  <p className="text-[12.5px] leading-relaxed text-muted-foreground">
                    {copy.settingsDemoSectionDesc}
                  </p>
                </div>
              </div>

              <div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isSeedingDemo}
                  onClick={() => void handleForceSeedDemo()}
                  className="rounded-lg"
                >
                  {isSeedingDemo ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="size-3.5 text-primary" />
                  )}
                  <span>{isSeedingDemo ? copy.loadingDemo : copy.forceReloadDemo}</span>
                </Button>
              </div>
            </div>
          </div>
        </section>

        {feedback ? (
          <p className="rounded-xl border border-success/25 bg-success/10 px-4 py-2.5 text-[13px] font-medium text-success">
            {feedback}
          </p>
        ) : null}
        {error ? (
          <p className="rounded-xl border border-destructive/25 bg-destructive/10 px-4 py-2.5 text-[13px] font-medium text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
