import type {
  DesignTokensDtcg,
  ElevationScale,
  NeutralWarmth,
  RadiusScale,
  SpacingScale,
  TasteDetail,
} from "@bower/shared";
import { Check, Copy, Palette, Sparkles } from "lucide-react";
import * as React from "react";
import { SegmentedControl } from "@/components/ui";
import { cn, oklchToDisplayHex } from "@/lib/utils";
import {
  buildVaultDesignMd,
  copyVaultDesignMd,
  resolveVaultTasteAccentHex,
  summarizeTasteDimensionTokens,
  TASTE_DNA_DIMENSIONS,
  type VaultTastePatch,
} from "@/lib/vault-workspace";

const SPACING_OPTIONS: ReadonlyArray<{ value: SpacingScale; label: string }> = [
  { value: "compact", label: "紧凑" },
  { value: "balanced", label: "均衡" },
  { value: "airy", label: "呼吸" },
];

const RADIUS_OPTIONS: ReadonlyArray<{ value: RadiusScale; label: string }> = [
  { value: "sharp", label: "锐利" },
  { value: "restrained", label: "克制" },
  { value: "soft", label: "柔和" },
  { value: "rounded", label: "圆润" },
];

const ELEVATION_OPTIONS: ReadonlyArray<{ value: ElevationScale; label: string }> = [
  { value: "flat", label: "描边" },
  { value: "glass", label: "轻玻璃" },
  { value: "elevated", label: "柔影" },
];

const WARMTH_OPTIONS: ReadonlyArray<{ value: NeutralWarmth; label: string }> = [
  { value: "cool", label: "冷灰" },
  { value: "neutral", label: "纯中" },
  { value: "warm", label: "暖纸" },
];

export interface TasteDnaPanelProps {
  taste: TasteDetail | null;
  tokens: DesignTokensDtcg;
  palette: readonly string[];
  canPersist: boolean;
  onSelectPrimary: (colorValue: string) => void;
  onPatchTaste: (patch: VaultTastePatch) => void;
  onAiTasteProposal: () => void;
  onSyncToLab: () => void;
  onToast: (tone: "success" | "error" | "info", title: string, subtitle?: string) => void;
  writeText?: (text: string) => unknown;
}

export function TasteDnaPanel({
  taste,
  tokens,
  palette,
  canPersist,
  onSelectPrimary,
  onPatchTaste,
  onAiTasteProposal,
  onSyncToLab,
  onToast,
  writeText,
}: TasteDnaPanelProps) {
  const [copied, setCopied] = React.useState(false);
  const [copying, setCopying] = React.useState(false);
  const copiedTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(
    () => () => {
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
      }
    },
    [],
  );

  const accentHex = resolveVaultTasteAccentHex(tokens);
  const designMd = React.useMemo(() => buildVaultDesignMd(taste, tokens), [taste, tokens]);
  const spacingScale = taste?.tokens.spacingScale ?? tokens.spacingScale ?? "balanced";
  const radiusScale = taste?.tokens.radiusScale ?? tokens.radiusScale ?? "restrained";
  const elevationScale = taste?.tokens.elevationScale ?? tokens.elevationScale ?? "glass";
  const neutralWarmth = taste?.tokens.neutralWarmth ?? tokens.neutralWarmth ?? "neutral";
  const selectedPrimary = taste?.manifest.swatchOverrides?.primary ?? "";

  const handleCopyDesignMd = async () => {
    if (copying) return;
    setCopying(true);
    try {
      const result = await copyVaultDesignMd({ taste, tokens, writeText });
      if (result.ok) {
        setCopied(true);
        if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = setTimeout(() => setCopied(false), 1800);
        onToast("success", "已复制 DESIGN.md", "免登录 · 零扣次，已写入剪贴板");
      } else {
        onToast("error", "复制 DESIGN.md 失败", result.error);
      }
    } finally {
      setCopying(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="vault-taste-dna-panel">
      <div
        className="bn-scroll-stable min-h-0 flex-1 space-y-4 overflow-y-auto px-3.5 py-3"
        style={{ scrollbarGutter: "stable" }}
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-[12px] font-semibold text-[var(--bn-ink)]">
              {taste?.manifest.name ?? "Taste DNA"}
            </p>
            <p className="mt-0.5 text-[10.5px] text-[var(--bn-dim)]">
              8 维设计系统 · 主色 {accentHex}
            </p>
          </div>
          <span
            className="size-4 shrink-0 rounded-full border border-[var(--bn-line)] ring-1 ring-black/15"
            style={{ background: accentHex }}
            aria-hidden="true"
          />
        </div>

        <div className="space-y-2" data-testid="taste-dna-dimensions">
          {TASTE_DNA_DIMENSIONS.map((dim) => {
            const entries = summarizeTasteDimensionTokens(tokens, dim.key, 3);
            return (
              <section
                key={dim.key}
                data-taste-dimension={dim.key}
                className="rounded-[9px] border border-[var(--bn-line)] bg-[var(--bn-box)] px-2.5 py-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-semibold text-[var(--bn-ink)]">
                    {dim.label}
                  </span>
                  <span className="text-[10px] text-[var(--bn-dim)]">{dim.title}</span>
                </div>
                <ul className="mt-1.5 space-y-1">
                  {entries.length > 0 ? (
                    entries.map((entry) => (
                      <li
                        key={entry.name}
                        className="flex items-start justify-between gap-2 text-[10px] leading-4 text-[var(--bn-dim)]"
                      >
                        <span className="shrink-0 font-mono">{entry.name}</span>
                        <span
                          className={cn(
                            "font-mono text-[var(--bn-ink)]",
                            dim.key === "motion"
                              ? "min-w-0 flex-1 break-all text-right"
                              : "max-w-[110px] truncate",
                          )}
                          title={entry.value}
                        >
                          {entry.value}
                        </span>
                      </li>
                    ))
                  ) : (
                    <li className="text-[10px] text-[var(--bn-dim)]">自动跟随风格生成</li>
                  )}
                </ul>
              </section>
            );
          })}
        </div>

        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11.5px] font-medium text-[var(--bn-ink)]">主色色卡</span>
            <span className="text-[10px] text-[var(--bn-dim)]">点选即设为暗房锚点</span>
          </div>
          <div
            className="grid grid-cols-6 justify-items-center gap-2"
            data-testid="taste-palette-grid"
          >
            {palette.slice(0, 12).map((colorValue, index) => {
              const hex = oklchToDisplayHex(colorValue);
              const active =
                (selectedPrimary && selectedPrimary === colorValue) ||
                (!selectedPrimary && index === 0);
              return (
                <button
                  key={colorValue}
                  type="button"
                  disabled={!canPersist}
                  aria-label={`选择暗房主色 ${hex.toUpperCase()}`}
                  title={`设为主色 ${hex.toUpperCase()}`}
                  aria-pressed={active}
                  onClick={() => onSelectPrimary(colorValue)}
                  className={cn(
                    "size-5 cursor-pointer rounded-full border border-[var(--bn-swatch-border)] outline-none transition-transform duration-150 hover:scale-110 focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)] disabled:cursor-not-allowed disabled:opacity-40",
                    active &&
                      "ring-2 ring-[var(--bn-swatch-ring)] ring-offset-2 ring-offset-[var(--bn-bar)] shadow-[0_0_0_4px_var(--bn-swatch-ring-soft)]",
                  )}
                  style={{ background: hex }}
                />
              );
            })}
            {palette.length === 0 && (
              <span className="text-[11px] text-[var(--bn-dim)]">收录素材后自动提炼色卡</span>
            )}
          </div>
        </section>

        <section className="space-y-3">
          <div className="space-y-1.5">
            <span className="block text-[11px] font-medium text-[var(--bn-ink)]">Spacing 间距</span>
            <SegmentedControl
              options={SPACING_OPTIONS.map((option) => ({
                ...option,
                disabled: !canPersist,
              }))}
              value={spacingScale}
              onValueChange={(next) => onPatchTaste({ spacingScale: next as SpacingScale })}
              size="sm"
              fullWidth
              ariaLabel="Taste DNA Spacing 间距"
            />
          </div>
          <div className="space-y-1.5">
            <span className="block text-[11px] font-medium text-[var(--bn-ink)]">Radius 圆角</span>
            <SegmentedControl
              options={RADIUS_OPTIONS.map((option) => ({
                ...option,
                disabled: !canPersist,
              }))}
              value={radiusScale}
              onValueChange={(next) => onPatchTaste({ radiusScale: next as RadiusScale })}
              size="sm"
              fullWidth
              ariaLabel="Taste DNA Radius 圆角"
            />
          </div>
          <div className="space-y-1.5">
            <span className="block text-[11px] font-medium text-[var(--bn-ink)]">
              Elevation 层级
            </span>
            <SegmentedControl
              options={ELEVATION_OPTIONS.map((option) => ({
                ...option,
                disabled: !canPersist,
              }))}
              value={elevationScale}
              onValueChange={(next) => onPatchTaste({ elevationScale: next as ElevationScale })}
              size="sm"
              fullWidth
              ariaLabel="Taste DNA Elevation 层级"
            />
          </div>
          <div className="space-y-1.5">
            <span className="block text-[11px] font-medium text-[var(--bn-ink)]">
              Surface Warmth 表面色温
            </span>
            <SegmentedControl
              options={WARMTH_OPTIONS.map((option) => ({
                ...option,
                disabled: !canPersist,
              }))}
              value={neutralWarmth}
              onValueChange={(next) => onPatchTaste({ neutralWarmth: next as NeutralWarmth })}
              size="sm"
              fullWidth
              ariaLabel="Taste DNA Surface Warmth 表面色温"
            />
          </div>
        </section>

        <button
          type="button"
          disabled={!taste || !canPersist}
          onClick={onAiTasteProposal}
          data-testid="taste-dna-ai-proposal"
          className="inline-flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[8px] border border-[var(--bn-line)] bg-[var(--bn-box)] px-2.5 text-[11.5px] font-medium text-[var(--bn-ink)] outline-none transition-colors duration-150 hover:border-[var(--bn-accent)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)] disabled:cursor-not-allowed disabled:opacity-45"
        >
          <Sparkles className="size-3.5" aria-hidden="true" />
          <span>AI Taste 提议</span>
        </button>

        <button
          type="button"
          onClick={onSyncToLab}
          data-testid="taste-dna-sync-lab"
          className="inline-flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[8px] border border-[var(--bn-line)] bg-[var(--bn-box)] px-2.5 text-[11.5px] font-medium text-[var(--bn-ink)] outline-none transition-colors duration-150 hover:border-[var(--bn-accent)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
        >
          <Palette className="size-3.5" aria-hidden="true" />
          <span>同步暗房主色至 Effect Lab</span>
        </button>

        <details className="rounded-[9px] border border-[var(--bn-line)] bg-[var(--bn-box)] px-2.5 py-2">
          <summary className="cursor-pointer text-[10.5px] font-medium text-[var(--bn-dim)]">
            DESIGN.md 预览 · {designMd.length} 字符
          </summary>
          <pre className="mt-1.5 max-h-36 overflow-auto whitespace-pre-wrap break-words font-mono text-[9.5px] leading-4 text-[var(--bn-dim)]">
            {designMd}
          </pre>
        </details>
      </div>

      <div className="shrink-0 border-t border-[var(--bn-line)] bg-[var(--bn-bar)] p-3">
        <button
          type="button"
          onClick={() => void handleCopyDesignMd()}
          data-testid="taste-dna-copy-design-md"
          className="bn-cta inline-flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[9px] px-3 text-[12px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bn-bar)]"
        >
          {copied ? (
            <Check className="size-3.5" aria-hidden="true" />
          ) : (
            <Copy className="size-3.5" aria-hidden="true" />
          )}
          <span>免费复制 DESIGN.md</span>
        </button>
        <p className="mt-1.5 text-center text-[10px] text-[var(--bn-dim)]">
          免登录 · 零扣次 · 8 维设计规范一次带走
        </p>
      </div>
    </div>
  );
}
