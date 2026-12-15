import { ArrowLeft, Copy, Moon, Palette, RotateCcw, Sun } from "lucide-react";
import * as React from "react";
import { EffectInstance } from "@/components/effects/EffectInstance";
import { BN_FONT, BN_MONO, BN_TOKENS } from "@/components/effects/tokens";
import { PublishComponentDrawer } from "@/components/lab/PublishComponentDrawer";
import { LoginDialog, ZeroQuotaDialog } from "@/components/lab/QuotaDialogs";
import {
  buildAiPrompt,
  buildReactSnippet,
  type EffectControl,
  type EffectParams,
  type EffectParamValue,
  formatControlValue,
  getEffectById,
  mergeEffectParams,
  SEED_EFFECTS,
  summarizeEffectParams,
} from "@/lib/effect-registry";
import {
  type AccountMode,
  createQuotaMachine,
  getQuotaBalanceCopy,
  getQuotaCostCopy,
  type QuotaMachine,
  type QuotaState,
} from "@/lib/quota-state";
import { cn } from "@/lib/utils";

type CanvasRatio = "auto" | "16:9" | "4:3" | "1:1";
type StageSurface = "darkroom" | "paper";
type CopyKind = "react" | "prompt";

const RATIO_VALUES: Record<Exclude<CanvasRatio, "auto">, number> = {
  "16:9": 16 / 9,
  "4:3": 4 / 3,
  "1:1": 1,
};

export interface EffectLabViewProps {
  effectId: string;
  initialParams?: Readonly<EffectParams> | null;
  vaultAccentHex?: string | null;
  tasteSummary?: string | null;
  accountMode?: AccountMode;
  onAccountModeChange?: (mode: AccountMode) => void;
  /** Shared quota machine owned by App so the topbar capsule and lab dock stay in lockstep. */
  quotaMachine?: QuotaMachine;
  /** Controlled quota state snapshot paired with quotaMachine. */
  quotaState?: QuotaState;
  onBack: () => void;
  onOpenPublish?: (defaultName?: string) => void;
  onToast?: (tone: "success" | "error" | "info", title: string, subtitle?: string) => void;
  className?: string;
}

async function writeClipboardText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy DOM copy path.
  }
  try {
    if (typeof document === "undefined" || typeof document.execCommand !== "function") {
      return false;
    }
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.left = "-9999px";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function resolveEffect(effectId: string) {
  return getEffectById(effectId) ?? SEED_EFFECTS[0];
}

export function EffectLabView({
  effectId,
  initialParams,
  vaultAccentHex,
  tasteSummary,
  accountMode,
  onAccountModeChange,
  quotaMachine: sharedQuotaMachine,
  quotaState: sharedQuotaState,
  onBack,
  onOpenPublish,
  onToast,
  className,
}: EffectLabViewProps) {
  const effect = resolveEffect(effectId);
  const initialKey = JSON.stringify(initialParams ?? null);

  const [params, setParams] = React.useState<EffectParams>(() =>
    mergeEffectParams(effect.id, initialParams),
  );
  const [ratio, setRatio] = React.useState<CanvasRatio>("auto");
  const [surface, setSurface] = React.useState<StageSurface>("darkroom");
  const [synced, setSynced] = React.useState(false);
  const [accent, setAccent] = React.useState<string | null>(null);
  const [loginOpen, setLoginOpen] = React.useState(false);
  const [zeroOpen, setZeroOpen] = React.useState(false);
  const [selfPublishOpen, setSelfPublishOpen] = React.useState(false);
  const [toast, setToast] = React.useState<{
    message: string;
    tone: "success" | "error" | "info";
  } | null>(null);
  const toastTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const [fallbackMachine] = React.useState(() =>
    createQuotaMachine({
      storage: typeof window !== "undefined" ? window.localStorage : null,
      initialMode: accountMode ?? "Guest",
    }),
  );
  const machine = sharedQuotaMachine ?? fallbackMachine;
  const [localQuotaState, setLocalQuotaState] = React.useState(() => machine.getState());
  const quotaState = sharedQuotaState ?? localQuotaState;

  React.useEffect(() => {
    if (sharedQuotaState) {
      return;
    }
    setLocalQuotaState(machine.getState());
    return machine.subscribe(setLocalQuotaState);
  }, [machine, sharedQuotaState]);

  React.useEffect(() => {
    if (accountMode && machine.getState().mode !== accountMode) {
      machine.setAccountMode(accountMode);
    }
  }, [accountMode, machine]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: initialKey intentionally resets params when the incoming preset changes
  React.useEffect(() => {
    setParams(mergeEffectParams(effect.id, initialParams));
    setSynced(false);
    setAccent(null);
    setLoginOpen(false);
    setZeroOpen(false);
  }, [effect.id, initialKey]);

  React.useEffect(
    () => () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    },
    [],
  );

  const showToast = React.useCallback(
    (message: string, tone: "success" | "error" | "info" = "info") => {
      if (onToast) {
        onToast(tone, message);
        return;
      }
      setToast({ message, tone });
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      toastTimerRef.current = setTimeout(() => setToast(null), 2600);
    },
    [onToast],
  );

  const activeAccent = synced ? accent : null;
  const pending = quotaState.pending;

  const changeAccountMode = React.useCallback(
    (mode: AccountMode) => {
      machine.setAccountMode(mode);
      onAccountModeChange?.(mode);
    },
    [machine, onAccountModeChange],
  );

  const openPublishFlow = React.useCallback(
    (accentSnapshot: string | null) => {
      if (onOpenPublish) {
        onOpenPublish(effect.title);
        return;
      }
      setSelfPublishOpen(true);
      void accentSnapshot;
    },
    [effect.title, onOpenPublish],
  );

  const requestPublish = React.useCallback(() => {
    const result = machine.requestAction({
      effectId: effect.id,
      params,
      vaultAccentHex: activeAccent,
      action: "publish",
    });
    if (result.kind === "blocked-offline" || result.kind === "quota-exhausted") {
      if (onToast) {
        onToast("info", "发布暂不可用", result.message);
      } else {
        showToast(result.message, "info");
      }
      return;
    }
    if (result.kind === "login-required") {
      setLoginOpen(true);
      return;
    }
    openPublishFlow(activeAccent);
  }, [activeAccent, effect.id, machine, onToast, openPublishFlow, params, showToast]);

  const performCopy = React.useCallback(
    (kind: CopyKind, paramSnapshot: EffectParams, accentSnapshot: string | null) => {
      const result = machine.requestAction({
        effectId: effect.id,
        params: paramSnapshot,
        vaultAccentHex: accentSnapshot,
        action: kind,
      });
      if (result.kind === "blocked-offline") {
        if (onToast) {
          onToast("info", "离线模式", result.message);
        } else {
          showToast(result.message, "info");
        }
        return;
      }
      if (result.kind === "login-required") {
        setLoginOpen(true);
        return;
      }
      if (result.kind === "quota-exhausted") {
        setZeroOpen(true);
        return;
      }
      if (result.kind === "allowed") {
        const text =
          kind === "react"
            ? buildReactSnippet(effect.id, paramSnapshot, { vaultAccentHex: accentSnapshot })
            : buildAiPrompt(effect.id, paramSnapshot, {
                vaultAccentHex: accentSnapshot,
                tasteSummary,
              });
        void writeClipboardText(text).then((ok) => {
          if (ok) {
            if (onToast) {
              onToast("success", "已写入剪贴板", result.message);
            } else {
              showToast(result.message, "success");
            }
          } else if (onToast) {
            onToast("info", "已生成参数片段", result.message);
          } else {
            showToast(result.message, "success");
          }
        });
      }
    },
    [effect.id, machine, onToast, showToast, tasteSummary],
  );

  const handleCopy = (kind: CopyKind) => {
    performCopy(kind, params, activeAccent);
  };

  const handleApplyAccent = () => {
    const nextAccent = vaultAccentHex?.trim() || accent || "#71cfb7";
    setAccent(nextAccent);
    setSynced(true);
    showToast(`已同步暗房主色 · ${nextAccent.toUpperCase()}`, "success");
  };

  const handleReset = () => {
    setParams(mergeEffectParams(effect.id, initialParams));
    showToast("已重置为默认参数", "info");
  };

  const handleLocalSignIn = () => {
    setLoginOpen(false);
    const completion = machine.completeLogin();
    if (quotaState.mode === "Guest") {
      onAccountModeChange?.("Free");
    }
    const restored = completion.restored;
    if (!restored) {
      showToast(`Free · 剩余 ${completion.state.quota} 次`, "success");
      return;
    }
    const restoredParams = mergeEffectParams(effect.id, restored.params);
    setParams(restoredParams);
    if (restored.vaultAccentHex) {
      setAccent(restored.vaultAccentHex);
      setSynced(true);
    }
    if (restored.action === "publish") {
      showToast("已恢复参数 · 继续发布组件", "success");
      openPublishFlow(restored.vaultAccentHex);
      return;
    }
    performCopy(
      restored.action === "prompt" ? "prompt" : "react",
      restoredParams,
      restored.vaultAccentHex,
    );
  };

  const handleOAuthEntry = () => {
    showToast("联网 OAuth 契约入口 · 开发环境请使用本地体验登录", "info");
  };

  const updateParam = (control: EffectControl, value: EffectParamValue) => {
    setParams((current) => ({ ...current, [control.id]: value }));
  };

  const renderControl = (control: EffectControl) => {
    const currentValue = params[control.id] ?? control.default;

    if (control.type === "range") {
      const numeric = typeof currentValue === "number" ? currentValue : control.default;
      const percent = Math.max(
        0,
        Math.min(100, ((numeric - control.min) / (control.max - control.min)) * 100),
      );
      const thumbColor = synced && accent ? accent : BN_TOKENS.gold;
      return (
        <div
          key={control.id}
          className="my-[22px]"
          data-control-id={control.id}
          data-control-type="range"
        >
          <div className="flex items-center justify-between gap-2 text-[13px]">
            <label htmlFor={`lab-control-${control.id}`} style={{ color: BN_TOKENS.ink }}>
              {control.label}
            </label>
            <output
              htmlFor={`lab-control-${control.id}`}
              className="inline-flex h-[26px] min-w-[65px] items-center justify-center rounded-[6px] px-2 font-mono text-[12px] tabular-nums"
              style={{
                background: BN_TOKENS.box,
                border: `1px solid ${BN_TOKENS.line}`,
                color: BN_TOKENS.ink,
              }}
            >
              {formatControlValue(control, numeric)}
            </output>
          </div>
          <input
            id={`lab-control-${control.id}`}
            type="range"
            aria-label={control.label}
            data-testid={`lab-control-${control.id}`}
            min={control.min}
            max={control.max}
            step={control.step}
            value={numeric}
            onChange={(event) => updateParam(control, Number.parseFloat(event.target.value))}
            className="mt-3 block w-full cursor-pointer"
            style={{
              appearance: "none",
              WebkitAppearance: "none",
              height: 4,
              borderRadius: 5,
              background: `linear-gradient(to right, ${thumbColor} ${percent}%, ${BN_TOKENS.hi} ${percent}%)`,
              accentColor: thumbColor,
            }}
          />
        </div>
      );
    }

    if (control.type === "boolean") {
      const checked = Boolean(currentValue);
      return (
        <div
          key={control.id}
          className="my-[18px] flex items-center justify-between gap-2 text-[13px]"
          data-control-id={control.id}
          data-control-type="boolean"
        >
          <span style={{ color: BN_TOKENS.ink }}>{control.label}</span>
          <button
            type="button"
            role="switch"
            aria-checked={checked}
            aria-label={control.label}
            data-testid={`lab-control-${control.id}`}
            onClick={() => updateParam(control, !checked)}
            className="inline-flex h-5 w-[34px] shrink-0 cursor-pointer items-center rounded-full border-0 p-[3px]"
            style={{
              background: checked ? (synced && accent ? accent : BN_TOKENS.gold) : BN_TOKENS.hi,
              justifyContent: checked ? "flex-end" : "flex-start",
              transition: "background-color 140ms ease",
            }}
          >
            <span
              className="block size-3.5 rounded-full"
              style={{ background: checked ? BN_TOKENS.bg : BN_TOKENS.ink }}
            />
          </button>
        </div>
      );
    }

    if (control.id === "handleStyle") {
      const rawValue = typeof currentValue === "string" ? currentValue : control.default;
      return (
        <div
          key={control.id}
          className="my-[22px]"
          data-control-id={control.id}
          data-control-type="select"
        >
          <div className="mb-2 text-[12px]" style={{ color: BN_TOKENS.dim }}>
            {control.label}
          </div>
          {/* biome-ignore lint/a11y/useSemanticElements: explicit segmented radio group supports custom dual-option styling */}
          <div
            role="group"
            aria-label={control.label}
            className="flex gap-1 rounded-[9px] p-1"
            style={{ background: BN_TOKENS.box, border: `1px solid ${BN_TOKENS.line}` }}
          >
            {control.options.map((option) => {
              const active = rawValue === option;
              const label = control.optionLabels?.[option] ?? option;
              return (
                <button
                  key={option}
                  type="button"
                  aria-pressed={active}
                  data-handle-style-option={option}
                  onClick={() => updateParam(control, option)}
                  className="inline-flex h-[30px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[6px] border-0 text-[12px] font-medium"
                  style={{
                    background: active ? BN_TOKENS.hi : "transparent",
                    color: active ? BN_TOKENS.ink : BN_TOKENS.dim,
                  }}
                >
                  <span>{label}</span>
                  <span style={{ fontFamily: BN_MONO }}>{option}</span>
                </button>
              );
            })}
          </div>
        </div>
      );
    }

    const selectValue = String(currentValue);
    return (
      <label
        key={control.id}
        className="my-[18px] flex flex-col gap-2 text-[13px]"
        data-control-id={control.id}
        data-control-type="select"
        style={{ color: BN_TOKENS.ink }}
      >
        <span>{control.label}</span>
        <select
          aria-label={control.label}
          data-testid={`lab-control-${control.id}`}
          value={selectValue}
          onChange={(event) => updateParam(control, event.target.value)}
          className="h-[34px] w-full cursor-pointer rounded-[8px] px-2.5 text-[12px] outline-none"
          style={{
            background: BN_TOKENS.box,
            color: BN_TOKENS.ink,
            border: `1px solid ${BN_TOKENS.line}`,
          }}
        >
          {control.options.map((option) => {
            const label = control.optionLabels?.[option];
            return (
              <option key={option} value={option}>
                {label ? `${label} (${option})` : option}
              </option>
            );
          })}
        </select>
      </label>
    );
  };

  const ratioNumber = ratio === "auto" ? null : RATIO_VALUES[ratio];
  const paper = surface === "paper";
  const balanceCopy = getQuotaBalanceCopy(quotaState.mode, quotaState.quota);
  const costCopy = getQuotaCostCopy(quotaState.mode);
  const pendingSummary = summarizeEffectParams(
    pending?.effectId ?? effect.id,
    pending?.params ?? params,
  );

  return (
    <div
      className={cn("flex h-full min-h-0 flex-1 flex-col overflow-hidden", className)}
      style={{
        background: BN_TOKENS.bar,
        color: BN_TOKENS.ink,
        fontFamily: BN_FONT,
      }}
      data-testid="effect-lab-view"
    >
      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col" style={{ flex: "3 1 0%" }}>
          <div
            className="flex h-[62px] flex-none flex-wrap items-center gap-2.5 px-5"
            style={{ borderBottom: `1px solid ${BN_TOKENS.line}` }}
          >
            <button
              type="button"
              aria-label="返回探索"
              title="返回探索"
              onClick={onBack}
              className="inline-flex size-8 cursor-pointer items-center justify-center rounded-[8px] border-0 bg-transparent"
              style={{ color: BN_TOKENS.dim }}
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
            </button>
            <h3 className="m-0 truncate text-[15px] font-semibold">{effect.title}</h3>

            <button
              type="button"
              onClick={handleApplyAccent}
              data-testid="apply-vault-accent"
              className="ml-auto inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[8px] px-3 text-[12.5px] font-medium"
              style={{
                background: BN_TOKENS.bar,
                color: BN_TOKENS.ink,
                border: `1px solid ${BN_TOKENS.line}`,
              }}
            >
              <Palette className="size-3.5" aria-hidden="true" />
              {synced ? "已套用暗房主色" : "套用暗房主色"}
            </button>

            <span
              aria-hidden="true"
              className="hidden h-3.5 md:inline-block"
              style={{ borderLeft: `1px solid ${BN_TOKENS.line}` }}
            />

            <select
              aria-label="画布比例"
              data-testid="canvas-ratio-select"
              value={ratio}
              onChange={(event) => setRatio(event.target.value as CanvasRatio)}
              className="h-8 cursor-pointer rounded-[8px] px-2.5 text-[12.5px] outline-none"
              style={{
                background: BN_TOKENS.bar,
                color: BN_TOKENS.ink,
                border: `1px solid ${BN_TOKENS.line}`,
              }}
            >
              <option value="auto">自适应</option>
              <option value="16:9">16:9</option>
              <option value="4:3">4:3</option>
              <option value="1:1">1:1</option>
            </select>

            <button
              type="button"
              aria-label={paper ? "切换到暗房舞台" : "切换到白昼纸面舞台"}
              title={paper ? "切换到暗房舞台" : "切换到白昼纸面舞台"}
              data-testid="stage-surface-toggle"
              onClick={() => setSurface((current) => (current === "paper" ? "darkroom" : "paper"))}
              className="inline-flex size-8 cursor-pointer items-center justify-center rounded-[8px] border-0"
              style={{ background: BN_TOKENS.hi, color: BN_TOKENS.ink }}
            >
              {paper ? (
                <Moon className="size-4" aria-hidden="true" />
              ) : (
                <Sun className="size-4" aria-hidden="true" />
              )}
            </button>
          </div>

          <div
            className="flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden p-6"
            style={{
              background: paper ? "#E9E4DB" : BN_TOKENS.bg,
              containerType: "size",
            }}
          >
            <div
              className="relative isolate grid place-items-center overflow-hidden"
              data-testid="effect-lab-monitor"
              style={{
                width: ratioNumber ? `min(100%, calc((100cqh - 48px) * ${ratioNumber}))` : "100%",
                height: ratioNumber ? "auto" : "100%",
                aspectRatio: ratioNumber ?? undefined,
                borderRadius: 10,
                border: `1px solid ${BN_TOKENS.line}`,
                background: paper ? "#EDE9E2" : "#151517",
                color: paper ? "#242320" : "#E8E6E2",
                boxShadow: "inset 0 0 0 1px rgba(0,0,0,0.06)",
              }}
            >
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 -z-10"
                style={{
                  background: `radial-gradient(ellipse at 53% 50%, ${activeAccent ?? effect.accentHex}, transparent 78%)`,
                  opacity: 0.12,
                }}
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 -z-10"
                style={{
                  backgroundImage:
                    "radial-gradient(rgba(238,238,255,0.22) 0.7px, transparent 0.9px)",
                  backgroundSize: "17px 17px",
                  opacity: paper ? 0.2 : 0.55,
                }}
              />
              <div className="absolute inset-0">
                <EffectInstance effectId={effect.id} params={params} accentHex={activeAccent} />
              </div>

              <span
                className="pointer-events-none absolute left-5 top-4 z-10 text-[10px] uppercase tracking-[0.12em]"
                style={{
                  fontFamily: BN_MONO,
                  color: paper ? "#676561" : BN_TOKENS.dim,
                  opacity: 0.9,
                }}
              >
                实时预览 · {ratio === "auto" ? "自适应" : ratio}
              </span>
              {synced && accent && (
                <span
                  className="pointer-events-none absolute right-5 top-4 z-10 inline-flex items-center gap-1.5 text-[10px] uppercase tracking-[0.08em]"
                  style={{ fontFamily: BN_MONO, color: accent }}
                >
                  <span
                    className="inline-block size-1.5 rounded-full"
                    style={{ background: accent, boxShadow: `0 0 8px ${accent}` }}
                  />
                  暗房主色 {accent.toUpperCase()}
                </span>
              )}
            </div>
          </div>
        </div>

        <aside
          className="flex min-h-0 min-w-0 flex-col"
          aria-label="参数调节"
          style={{
            flex: "0 0 clamp(304px, 25%, 400px)",
            borderLeft: `1px solid ${BN_TOKENS.line}`,
            background: BN_TOKENS.bar,
          }}
        >
          <div
            className="flex h-[62px] flex-none items-center gap-2 px-5"
            style={{ borderBottom: `1px solid ${BN_TOKENS.line}` }}
          >
            <h3 className="m-0 text-[15px] font-semibold">参数调节</h3>
            <button
              type="button"
              onClick={handleReset}
              data-testid="lab-reset-button"
              className="ml-auto inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[8px] border-0 bg-transparent px-2 text-[12.5px] font-medium"
              style={{ color: BN_TOKENS.dim }}
            >
              <RotateCcw className="size-3.5" aria-hidden="true" />
              重置
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
            {effect.controls.map(renderControl)}
          </div>
        </aside>
      </div>

      <footer
        className="sticky bottom-0 z-10 flex h-[78px] flex-none items-center gap-3 px-6"
        style={{
          background: BN_TOKENS.bar,
          borderTop: `1px solid ${BN_TOKENS.line}`,
        }}
        data-testid="effect-lab-dock"
      >
        <div className="min-w-0">
          <h3 className="m-0 truncate text-[15px] font-semibold">{balanceCopy}</h3>
          <small className="mt-1 block truncate text-[12px]" style={{ color: BN_TOKENS.dim }}>
            {costCopy}
          </small>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2.5">
          <button
            type="button"
            data-copy="AI Prompt"
            data-testid="copy-prompt-button"
            onClick={() => handleCopy("prompt")}
            className="inline-flex h-[42px] cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-[8px] px-4 text-[13px] font-medium"
            style={{
              background: BN_TOKENS.bar,
              color: BN_TOKENS.ink,
              border: `1px solid ${BN_TOKENS.line}`,
            }}
          >
            <Copy className="size-3.5" aria-hidden="true" />
            复制带参 AI Prompt
          </button>
          <button
            type="button"
            data-copy="React"
            data-testid="copy-react-button"
            onClick={() => handleCopy("react")}
            className="inline-flex h-[42px] cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-[8px] border-0 px-5 text-[13px] font-semibold"
            style={{ background: BN_TOKENS.ctaBg, color: BN_TOKENS.ctaInk }}
          >
            <Copy className="size-3.5" aria-hidden="true" />
            复制带参 React
          </button>
        </div>
      </footer>

      <LoginDialog
        open={loginOpen}
        effectTitle={pending ? resolveEffect(pending.effectId).title : effect.title}
        paramSummary={pendingSummary}
        pending={pending}
        onClose={() => setLoginOpen(false)}
        onLocalSignIn={handleLocalSignIn}
        onOAuthSignIn={handleOAuthEntry}
      />

      <ZeroQuotaDialog
        open={zeroOpen}
        onClose={() => setZeroOpen(false)}
        onUpgradePro={() => {
          setZeroOpen(false);
          changeAccountMode("Pro");
          showToast("Pro · 复制不限次数", "success");
        }}
        onOpenPublish={() => {
          setZeroOpen(false);
          requestPublish();
        }}
      />

      {selfPublishOpen && (
        <PublishComponentDrawer
          open={selfPublishOpen}
          defaultName={effect.title}
          defaultSummary={effect.description}
          effectId={effect.id}
          params={params}
          accentHex={activeAccent}
          accountMode={quotaState.mode}
          onClose={() => setSelfPublishOpen(false)}
          onToast={(tone, title, subtitle) => {
            if (onToast) {
              onToast(tone, title, subtitle);
            } else {
              showToast(subtitle ? `${title} · ${subtitle}` : title, tone);
            }
          }}
        />
      )}

      {!onToast && toast && (
        <div
          role="status"
          className="pointer-events-none fixed bottom-[88px] left-1/2 z-[60] -translate-x-1/2 rounded-[10px] px-5 py-3 text-[13px]"
          style={{
            background: BN_TOKENS.ink,
            color: BN_TOKENS.bg,
            boxShadow: "0 6px 20px rgba(0,0,0,0.24)",
          }}
          data-testid="effect-lab-toast"
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}

export default EffectLabView;
