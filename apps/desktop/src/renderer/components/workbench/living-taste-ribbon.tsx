import type {
  ElevationScale,
  NeutralWarmth,
  RadiusScale,
  SpacingScale,
  TasteDetail,
} from "@bower/shared";
import { RADIUS_TABLE, renderTasteCssVariables, tryParseColorToOklch } from "@bower/shared";
import { SlidersHorizontal } from "lucide-react";
import * as React from "react";
import { CopyPromptButton } from "@/components/smoothui/copy-prompt-button";
import { Button } from "@/components/ui";
import { DEFAULT_PERSONAL_TASTE_NAME } from "@/lib/capture-routing";
import { cleanDesignMdForExport } from "@/lib/taste-helpers";
import { cn } from "@/lib/utils";

export interface RibbonColorDot {
  colorValue: string;
  hex: string;
}

export interface LivingTasteRibbonProps {
  activeTaste: TasteDetail | null;
  paletteDots: readonly RibbonColorDot[];
  activeAccentHex: string | null;
  evidenceCount: number;
  isViewingDemo: boolean;
  hasPendingProposal?: boolean;
  pulsing?: boolean;
  onSelectAccentColor: (colorValue: string) => void;
  onOpenTuneDrawer: () => void;
  onGoToPersonal?: () => void;
  onCopiedAi: () => void;
  onCopyError: (message: string) => void;
}

const LIGHT_WARMTH_LABELS: Record<NeutralWarmth, string> = {
  cool: "冷灰底色",
  neutral: "纯白底色",
  warm: "暖纸底色",
};

const DARK_WARMTH_LABELS: Record<NeutralWarmth, string> = {
  cool: "冷深底色",
  neutral: "深灰底色",
  warm: "暖炭底色",
};

const RADIUS_LABELS: Record<RadiusScale, string> = {
  sharp: `锐利 ${RADIUS_TABLE.sharp.sm} 圆角`,
  restrained: `克制 ${RADIUS_TABLE.restrained.sm} 圆角`,
  soft: `柔和 ${RADIUS_TABLE.soft.sm} 圆角`,
  rounded: `圆润 ${RADIUS_TABLE.rounded.sm} 圆角`,
};

const ELEVATION_LABELS: Record<ElevationScale, string> = {
  flat: "描边层级",
  glass: "轻玻璃层级",
  elevated: "柔影层级",
};

const SPACING_LABELS: Record<SpacingScale, string> = {
  compact: "紧凑留白",
  balanced: "均衡留白",
  airy: "呼吸留白",
};

export const LivingTasteRibbon = React.memo(function LivingTasteRibbon({
  activeTaste,
  paletteDots,
  activeAccentHex,
  evidenceCount,
  isViewingDemo,
  hasPendingProposal = false,
  pulsing = false,
  onSelectAccentColor,
  onOpenTuneDrawer,
  onGoToPersonal,
  onCopiedAi,
  onCopyError,
}: LivingTasteRibbonProps) {
  const tokens = activeTaste?.tokens;
  const warmth = tokens?.neutralWarmth ?? "warm";
  const radius = tokens?.radiusScale ?? "restrained";
  const elevation = tokens?.elevationScale ?? "flat";
  const spacing = tokens?.spacingScale ?? "balanced";

  const canvasColorRaw = tokens?.color?.["bg.canvas"]?.$value;
  const parsedCanvas =
    typeof canvasColorRaw === "string" ? tryParseColorToOklch(canvasColorRaw) : null;
  const isDarkGround = parsedCanvas !== null && parsedCanvas.L < 0.48;
  const warmthLabels = isDarkGround ? DARK_WARMTH_LABELS : LIGHT_WARMTH_LABELS;

  const summaryText = `${warmthLabels[warmth]} · ${RADIUS_LABELS[radius]} · ${ELEVATION_LABELS[elevation]} · ${SPACING_LABELS[spacing]}`;

  const exportData = React.useMemo(() => {
    if (!activeTaste) return undefined;
    return {
      title: activeTaste.manifest.name || DEFAULT_PERSONAL_TASTE_NAME,
      designMd: cleanDesignMdForExport(activeTaste.designMd),
      cssVariables: renderTasteCssVariables(activeTaste.tokens),
    };
  }, [activeTaste]);

  const countLabel = isViewingDemo
    ? "当前为新手示范画板"
    : evidenceCount > 0
      ? `已从 ${evidenceCount} 张灵感自动提炼（不含演练板）`
      : "收集 1 张图即可自动提炼";

  return (
    <section
      aria-label="我的审美名片"
      className={cn(
        "flex min-h-[56px] max-h-[62px] items-center justify-between gap-4 rounded-[12px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-4 py-2 shadow-[var(--bower-host-card-shadow)] transition-[border-color,box-shadow] duration-200",
        pulsing && "taste-ribbon-pulse",
      )}
    >
      <div className="flex min-w-0 items-center gap-4">
        <div
          className="flex shrink-0 items-center gap-1.5 rounded-[9px] border border-[var(--bower-host-border)] bg-[var(--bower-host-well)] px-2 py-1.5"
          title="点选任意色块设为当前风格主色"
        >
          {paletteDots.length > 0 ? (
            paletteDots.slice(0, 5).map((dot) => {
              const selected =
                activeAccentHex !== null && dot.hex.toLowerCase() === activeAccentHex.toLowerCase();
              return (
                <button
                  key={`${dot.colorValue}:${dot.hex}`}
                  type="button"
                  aria-label={`将 ${dot.hex.toUpperCase()} 设为主色`}
                  aria-pressed={selected}
                  onClick={() => onSelectAccentColor(dot.colorValue)}
                  className={cn(
                    "size-[18px] cursor-pointer rounded-full border border-[var(--bower-host-anti-bleed)] p-0 transition-transform duration-150 hover:scale-110 focus-visible:outline-none focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]",
                    selected &&
                      "shadow-[0_0_0_2px_var(--bower-host-well),0_0_0_3.5px_var(--bower-host-accent)]",
                  )}
                  style={{ backgroundColor: dot.hex }}
                />
              );
            })
          ) : (
            <span
              className="size-[18px] rounded-full border border-[var(--bower-host-anti-bleed)] bg-[var(--bower-host-accent)]"
              aria-hidden="true"
            />
          )}
        </div>

        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-2">
            <h2 className="display-voice text-[16px] text-[var(--bower-host-ink)]">我的审美名片</h2>
            <span className="label-voice tabular-nums">{countLabel}</span>
            {isViewingDemo && onGoToPersonal && (
              <button
                type="button"
                onClick={onGoToPersonal}
                className="cursor-pointer text-[12px] font-medium text-[var(--bower-host-accent)] hover:underline focus-visible:outline-none focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]"
              >
                去我的灵感 →
              </button>
            )}
          </div>
          <p className="mt-0.5 truncate text-[12.5px] text-[var(--bower-host-ink-2)]">
            {summaryText}
          </p>
        </div>
      </div>

      {/* Strictly 2 primary actions on the right per Layout 2 */}
      <div className="flex shrink-0 items-center gap-2">
        <Button variant="soft" size="sm" onClick={onOpenTuneDrawer}>
          <SlidersHorizontal className="size-3.5" />
          <span>微调风格</span>
          {hasPendingProposal && (
            <span
              title="有新的风格建议"
              aria-hidden="true"
              className="size-2 rounded-full bg-[var(--bower-host-success)]"
            />
          )}
        </Button>

        <CopyPromptButton
          variant="prompt"
          tone="primary"
          size="sm"
          label="复制给 AI"
          copiedLabel="已复制"
          data={exportData}
          disabled={!activeTaste}
          onCopied={onCopiedAi}
          onCopyError={onCopyError}
        />
      </div>
    </section>
  );
});
