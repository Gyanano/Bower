import * as React from "react";

const axes = {
  horizontal: { min: 200, other: 180, ratio: 0.47, label: "预览高度" },
  vertical: { min: 260, other: 360, ratio: 0.5, label: "对照读数宽度" },
};
type Axis = keyof typeof axes;

export function splitBounds(axis: Axis, available: number, ratio: number | null) {
  const settings = axes[axis];
  const total = Math.max(0, available);
  const min = Math.min(settings.min, Math.max(0, total - settings.other));
  const max = Math.max(min, total - settings.other);
  const clamp = (px: number) => Math.round(Math.min(max, Math.max(min, px)));
  return { min, max, clamp, current: clamp(total * (ratio ?? settings.ratio)) };
}

export function useStudioSplit(axis: Axis, available: number) {
  const [ratio, setRatio] = React.useState<number | null>(null);
  const { min, max, clamp, current } = splitBounds(axis, available, ratio);
  const id = React.useId();
  const drag = React.useRef<{
    id: number;
    origin: number;
    initial: number;
    el: HTMLDivElement;
  } | null>(null);
  const [dragging, setDragging] = React.useState(false);
  const horizontal = axis === "horizontal";
  const disabled = max <= min;
  const move = (px: number) => {
    if (!disabled) setRatio(clamp(px) / available);
  };
  const stop = React.useCallback(() => {
    const current = drag.current;
    drag.current = null;
    if (current?.el.hasPointerCapture(current.id)) current.el.releasePointerCapture(current.id);
    setDragging(false);
  }, []);
  React.useEffect(() => {
    if (!dragging) return;
    window.addEventListener("blur", stop);
    return () => window.removeEventListener("blur", stop);
  }, [dragging, stop]);
  const splitter = (
    // biome-ignore lint/a11y/useSemanticElements: adjustable window splitter
    <div
      role="separator"
      className="studio-split"
      aria-disabled={disabled}
      aria-controls={id}
      aria-label={axes[axis].label}
      aria-orientation={axis}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={current}
      aria-valuetext={`${current} 像素`}
      tabIndex={disabled ? -1 : 0}
      title="拖动调整，双击或按 Enter 恢复默认"
      data-dragging={dragging}
      onPointerDown={(e) => {
        if (disabled || e.button !== 0 || !e.isPrimary || drag.current) return;
        e.preventDefault();
        e.currentTarget.focus();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = {
          id: e.pointerId,
          el: e.currentTarget,
          origin: horizontal ? e.clientY : e.clientX,
          initial: current,
        };
        setDragging(true);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d?.id === e.pointerId)
          move(d.initial + (horizontal ? e.clientY : e.clientX) - d.origin);
      }}
      onLostPointerCapture={(e) => {
        if (e.pointerId === drag.current?.id) stop();
      }}
      onPointerCancel={(e) => {
        if (e.pointerId === drag.current?.id) stop();
      }}
      onPointerUp={(e) => {
        if (e.pointerId === drag.current?.id) stop();
      }}
      onDoubleClick={() => setRatio(null)}
      onKeyDown={(e) => {
        if (disabled) return;
        const step = e.shiftKey ? 32 : 8;
        if (e.key === "Enter") setRatio(null);
        else if (e.key === "Home") move(min);
        else if (e.key === "End") move(max);
        else if (e.key === (horizontal ? "ArrowUp" : "ArrowLeft")) move(current - step);
        else if (e.key === (horizontal ? "ArrowDown" : "ArrowRight")) move(current + step);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    />
  );
  return { id, splitter, track: available > 0 ? `${current}px` : undefined };
}
