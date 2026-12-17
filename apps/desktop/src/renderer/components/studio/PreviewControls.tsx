import type {
  ComponentPreviewBackground,
  ComponentPreviewParams,
  ComponentPreviewViewport,
} from "@bower/shared";
import { ChevronDown } from "lucide-react";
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

const SELECT_CLASS =
  "h-6 min-w-0 cursor-pointer appearance-none bg-transparent pl-0 pr-2.5 text-[10px] font-medium text-[var(--bower-host-ink)] outline-none";

export function PreviewControls({ params, onChange, className }: PreviewControlsProps) {
  const viewportChoice = findViewportPresetId(params.viewport);
  const scaleChoice =
    SCALE_OPTIONS.find((option) => Math.abs(option.scale - params.scale) < 0.001)?.value ?? "";

  return (
    <div
      data-testid="preview-controls"
      className={cn(
        "flex h-9 min-w-0 flex-nowrap items-center gap-0.5 overflow-hidden rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-well)] px-1 shadow-[inset_0_1px_2px_rgba(0,0,0,0.18)]",
        className,
      )}
    >
      <label className="relative inline-flex h-7 shrink-0 items-center gap-0.5 rounded-[5px] px-0.5 text-[10px] text-[var(--bower-host-ink-3)] transition-colors duration-150 hover:bg-[var(--bower-host-surface)]">
        <span className="shrink-0">视口</span>
        <select
          aria-label="预览视口"
          value={viewportChoice}
          onChange={(event) => {
            const preset = PREVIEW_VIEWPORT_PRESETS.find((item) => item.id === event.target.value);
            if (preset) {
              onChange({ ...params, viewport: { ...preset.viewport } });
            }
          }}
          className={cn(SELECT_CLASS, "w-[40px]")}
        >
          {PREVIEW_VIEWPORT_PRESETS.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.label}
            </option>
          ))}
          <option value="custom">自定义</option>
        </select>
        <ChevronDown
          className="pointer-events-none absolute right-1 size-2.5 text-[var(--bower-host-ink-3)]"
          aria-hidden="true"
        />
      </label>

      <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-[var(--bower-host-border)]" />

      <label className="relative inline-flex h-7 shrink-0 items-center gap-0.5 rounded-[5px] px-0.5 text-[10px] text-[var(--bower-host-ink-3)] transition-colors duration-150 hover:bg-[var(--bower-host-surface)]">
        <span className="shrink-0">背景</span>
        <select
          aria-label="预览背景"
          value={params.background}
          onChange={(event) => {
            onChange({ ...params, background: event.target.value as ComponentPreviewBackground });
          }}
          className={cn(SELECT_CLASS, "w-[40px]")}
        >
          {BACKGROUND_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <ChevronDown
          className="pointer-events-none absolute right-1 size-2.5 text-[var(--bower-host-ink-3)]"
          aria-hidden="true"
        />
      </label>

      <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-[var(--bower-host-border)]" />

      <label className="relative inline-flex h-7 shrink-0 items-center gap-0.5 rounded-[5px] px-0.5 text-[10px] text-[var(--bower-host-ink-3)] transition-colors duration-150 hover:bg-[var(--bower-host-surface)]">
        <span className="shrink-0">缩放</span>
        <select
          aria-label="预览缩放"
          value={scaleChoice}
          onChange={(event) => {
            const option = SCALE_OPTIONS.find((item) => item.value === event.target.value);
            if (option) {
              onChange({ ...params, scale: option.scale });
            }
          }}
          className={cn(SELECT_CLASS, "w-[42px]")}
        >
          {scaleChoice === "" ? <option value="">自定义</option> : null}
          {SCALE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <ChevronDown
          className="pointer-events-none absolute right-1 size-2.5 text-[var(--bower-host-ink-3)]"
          aria-hidden="true"
        />
      </label>

      <span className="ml-auto shrink-0 whitespace-nowrap font-mono text-[9.5px] tabular-nums text-[var(--bower-host-ink-3)]">
        {params.viewport.width} × {params.viewport.height} · {Math.round(params.scale * 100)}%
      </span>
    </div>
  );
}
