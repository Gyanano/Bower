import * as React from "react";
import { IconButton } from "./fable-ui";

interface TransportProps {
  video: React.RefObject<HTMLVideoElement | null>;
  overlay: React.RefObject<HTMLCanvasElement | null>;
  showOverlay: boolean;
  videoReference: boolean;
  animatedReference: boolean;
  code: string;
}

// Never infer a clock or a duration from component source. Only describe the preview.
export function hasPreviewMotion(code: string) {
  return /animation|transition|@keyframes|use(?:Layout)?Effect|requestAnimationFrame|set(?:Interval|Timeout)|\b(?:motion|animate|spring|gsap|performance|Date|WebGL)\b|<(?:video|canvas|animate\w*)\b|\.gif\b|\.play\s*\(/i.test(
    code,
  );
}

export function seekWindow(video: Pick<HTMLVideoElement, "duration" | "seekable" | "error">) {
  if (
    video.error ||
    !(video.duration > 0) ||
    !Number.isFinite(video.duration) ||
    video.seekable.length !== 1
  )
    return null;
  const min = video.seekable.start(0);
  const max = Math.min(video.duration, video.seekable.end(0));
  return Number.isFinite(min) && min >= 0 && Number.isFinite(max) && max > min
    ? { min, max }
    : null;
}

export const clampTime = (t: number, range: { min: number; max: number }) =>
  Math.min(range.max, Math.max(range.min, t));

export function StudioTransport({
  video,
  overlay,
  showOverlay,
  videoReference,
  animatedReference,
  code,
}: TransportProps) {
  const [range, setRange] = React.useState<ReturnType<typeof seekWindow>>(null);
  const [playing, setPlaying] = React.useState(false);
  const [time, setTime] = React.useState(0);
  const [rate, setRate] = React.useState(1);
  const [failed, setFailed] = React.useState(false);
  const [step, setStep] = React.useState<number | null>(null);

  const drag = React.useRef<{ id: number; resume: boolean } | null>(null);
  const rightPreview = React.useMemo(() => hasPreviewMotion(code), [code]);
  const play = React.useCallback(
    (el: HTMLVideoElement) => {
      void el.play().catch((error: unknown) => {
        if (video.current === el && !(error instanceof DOMException && error.name === "AbortError"))
          setFailed(true);
      });
    },
    [video],
  );

  React.useEffect(() => {
    const el = video.current;
    if (!el || !videoReference) return;
    let lastFrame: VideoFrameCallbackMetadata | null = null;
    let handle = 0;
    const intervals: number[] = [];
    const sync = () => {
      setPlaying(!el.paused && !el.ended);
      setTime(el.currentTime);
      setRate(el.playbackRate);
      const next = seekWindow(el);
      setRange((old) => (old?.min === next?.min && old?.max === next?.max ? old : next));
      if (el.seeking || el.paused) lastFrame = null;
      if (el.error) setFailed(true);
    };
    const draw = () => {
      const canvas = overlay.current;
      if (!canvas || !showOverlay || !el.videoWidth || el.readyState < 2) return;
      if (canvas.width !== el.videoWidth) canvas.width = el.videoWidth;
      if (canvas.height !== el.videoHeight) canvas.height = el.videoHeight;
      canvas.getContext("2d")?.drawImage(el, 0, 0);
    };
    // Use the observed spacing of consecutive frames, never a nominal FPS.
    const presented: VideoFrameRequestCallback = (_, meta) => {
      if (
        lastFrame &&
        !el.seeking &&
        !el.paused &&
        lastFrame.presentedFrames + 1 === meta.presentedFrames
      ) {
        const delta = meta.mediaTime - lastFrame.mediaTime;
        if (delta > 0 && delta <= 1) {
          intervals.push(delta);
          if (intervals.length > 7) intervals.shift();
          if (intervals.length >= 3) {
            const sorted = [...intervals].sort((a, b) => a - b);
            const median = sorted[Math.floor(sorted.length / 2)];
            // Only expose step controls with a repeatable cadence.
            setStep(
              median &&
                intervals.filter((value) => Math.abs(value - median) < 0.001).length >=
                  Math.ceil(intervals.length * 0.75)
                ? median
                : null,
            );
          }
        }
      }
      lastFrame = el.seeking || el.paused ? null : meta;
      setTime(el.currentTime);
      draw();
      handle = el.requestVideoFrameCallback(presented);
    };
    const events = [
      "loadedmetadata",
      "loadeddata",
      "durationchange",
      "progress",
      "canplay",
      "play",
      "pause",
      "playing",
      "ratechange",
      "timeupdate",
      "seeking",
      "seeked",
      "ended",
      "emptied",
      "error",
    ];
    for (const event of events) el.addEventListener(event, sync);
    sync();
    draw();
    if (typeof el.requestVideoFrameCallback === "function")
      handle = el.requestVideoFrameCallback(presented);
    return () => {
      for (const event of events) el.removeEventListener(event, sync);
      if (handle) el.cancelVideoFrameCallback(handle);
    };
  }, [video, overlay, showOverlay, videoReference]);

  const toggle = () => {
    const el = video.current;
    if (!el || !seekWindow(el)) return;
    if (el.paused) {
      setFailed(false);
      play(el);
    } else el.pause();
  };
  const seek = (value: number) => {
    const el = video.current;
    if (!el || !Number.isFinite(value)) return;
    const bounds = seekWindow(el);
    if (!bounds) return;
    el.currentTime = clampTime(value, bounds);
    setTime(el.currentTime);
  };
  const advance = (direction: number) => {
    const el = video.current;
    if (!el || !step || !seekWindow(el)) return;
    el.pause();
    // A paused frame callback can be older than the last completed seek.
    seek(el.currentTime + direction * step);
  };
  const endDrag = (event: React.PointerEvent<HTMLInputElement>) => {
    const pending = drag.current;
    if (!pending || pending.id !== event.pointerId) return;
    drag.current = null;
    const el = video.current;
    if (pending.resume && el && seekWindow(el)) play(el);
  };
  const referenceLabel = videoReference
    ? range
      ? "参考视频"
      : "参考视频 · 仅预览"
    : animatedReference
      ? "参考动图 · 仅预览"
      : "静态参考";
  return (
    <>
      <div className="transport__keys">
        <IconButton
          icon="stepBack"
          label="上一帧"
          disabled={!range || !step || time <= range.min}
          onClick={() => advance(-1)}
        />
        <IconButton
          icon={playing ? "pause" : "play"}
          label={playing ? "暂停参考视频" : "播放参考视频"}
          disabled={!range}
          onClick={toggle}
        />
        <IconButton
          icon="stepFwd"
          label="下一帧"
          disabled={!range || !step || time >= range.max}
          onClick={() => advance(1)}
        />
      </div>
      <div className="fstudio__ruler studio-video-track" aria-disabled={!range}>
        <div>
          <span>
            {referenceLabel} · {rightPreview ? "组件仅预览" : "静态组件"}
          </span>
          {range && (
            <span>
              {failed ? "播放失败，请重试" : `${time.toFixed(2)} / ${range.max.toFixed(2)} s`}
            </span>
          )}
        </div>
        <input
          type="range"
          aria-label="参考视频进度"
          min={range?.min ?? 0}
          max={range?.max ?? 0}
          step="any"
          disabled={!range}
          value={range ? clampTime(time, range) : 0}
          aria-valuetext={range ? `${time.toFixed(2)} 秒` : "不可定位"}
          onChange={(e) => seek(e.currentTarget.valueAsNumber)}
          onPointerDown={(e) => {
            const el = video.current;
            if (!e.isPrimary || e.button !== 0 || !el || !range) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { id: e.pointerId, resume: !el.paused };
            el.pause();
          }}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
          onKeyDown={(e) => {
            if (!range) return;
            if (e.key === " ") {
              e.preventDefault();
              toggle();
              return;
            }
            const direction =
              e.key === "ArrowLeft" || e.key === "ArrowDown"
                ? -1
                : e.key === "ArrowUp" || e.key === "ArrowRight"
                  ? 1
                  : 0;
            if (!direction) return;
            e.preventDefault();
            if (step && !e.shiftKey) advance(direction);
            else seek((video.current?.currentTime ?? time) + direction * (e.shiftKey ? 1 : 0.1));
          }}
        />
      </div>
      <fieldset className="seg" aria-label="参考视频播放速度">
        {[0.5, 1, 2].map((value) => (
          <button
            key={value}
            type="button"
            className="seg__item"
            aria-pressed={rate === value}
            disabled={!range}
            onClick={() => {
              const el = video.current;
              if (el && seekWindow(el)) el.playbackRate = value;
            }}
          >
            {value}×
          </button>
        ))}
      </fieldset>
    </>
  );
}
