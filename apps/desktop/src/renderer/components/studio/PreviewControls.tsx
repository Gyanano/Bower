import type {
  ComponentPreviewBackground,
  ComponentPreviewParams,
  ComponentPreviewViewport,
} from "@bower/shared";
import { SegmentedControl } from "@/components/ui";
import { cn } from "@/lib/utils";

export const PREVIEW_VIEWPORT_PRESETS: ReadonlyArray<{
  id: string;
  label: string;
  viewport: ComponentPreviewViewport;
}> = [
  { id: "standard", label: "标准", viewport: { width: 720, height: 480 } },
  { id: "wide", label: "宽屏", viewport: { width: 960, height: 540 } },
  { id: "compact", label: "紧凑", viewport: { width: 480, height: 360 } },
  { id: "portrait", label: "竖屏", viewport: { width: 390, height: 720 } },
];

const BACKGROUND_OPTIONS: ReadonlyArray<{ value: ComponentPreviewBackground; label: string }> = [
  { value: "taste", label: "风格" },
  { value: "host", label: "宿主" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
  { value: "checker", label: "棋盘格" },
];

const SCALE_OPTIONS: ReadonlyArray<{ value: string; label: string; scale: number }> = [
  { value: "0.75", label: "75%", scale: 0.75 },
  { value: "1", label: "100%", scale: 1 },
  { value: "1.25", label: "125%", scale: 1.25 },
  { value: "1.5", label: "150%", scale: 1.5 },
];

export function findViewportPresetId(viewport: ComponentPreviewViewport): string {
  const matched = PREVIEW_VIEWPORT_PRESETS.find(
    (preset) =>
      preset.viewport.width === viewport.width && preset.viewport.height === viewport.height,
  );
  return matched?.id ?? "custom";
}

export interface PreviewControlsProps {
  params: ComponentPreviewParams;
  onChange: (next: ComponentPreviewParams) => void;
  className?: string;
}

export function PreviewControls({ params, onChange, className }: PreviewControlsProps) {
  const viewportChoice = findViewportPresetId(params.viewport);
  const scaleChoice =
    SCALE_OPTIONS.find((option) => Math.abs(option.scale - params.scale) < 0.001)?.value ?? "";

  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <div className="flex flex-wrap items-center gap-1">
        <SegmentedControl
          size="xs"
          ariaLabel="预览视口"
          options={PREVIEW_VIEWPORT_PRESETS.map((preset) => ({
            value: preset.id,
            label: preset.label,
          }))}
          value={viewportChoice}
          onValueChange={(value) => {
            const preset = PREVIEW_VIEWPORT_PRESETS.find((item) => item.id === value);
            if (preset) {
              onChange({ ...params, viewport: { ...preset.viewport } });
            }
          }}
        />
        <SegmentedControl
          size="xs"
          ariaLabel="预览缩放"
          options={SCALE_OPTIONS.map((option) => ({
            value: option.value,
            label: option.label,
          }))}
          value={scaleChoice}
          onValueChange={(value) => {
            const option = SCALE_OPTIONS.find((item) => item.value === value);
            if (option) {
              onChange({ ...params, scale: option.scale });
            }
          }}
        />
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <SegmentedControl
          size="xs"
          ariaLabel="预览背景"
          options={BACKGROUND_OPTIONS.map((option) => ({
            value: option.value,
            label: option.label,
          }))}
          value={params.background}
          onValueChange={(value) => {
            onChange({ ...params, background: value });
          }}
        />
        <div className="ml-auto shrink-0 font-mono text-[10px] tabular-nums text-[var(--bower-host-ink-3)]">
          {params.viewport.width} × {params.viewport.height} · {Math.round(params.scale * 100)}%
        </div>
      </div>
    </div>
  );
}
