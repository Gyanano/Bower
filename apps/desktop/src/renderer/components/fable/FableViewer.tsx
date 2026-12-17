import * as React from "react";
import { clamp, cx } from "./fable-color";
import {
  DIMENSIONS,
  type FableAsset,
  formatBytes,
  isLong,
  isMotion,
  KIND,
  readDims,
} from "./fable-model";
import { Button, IconButton, Segmented, TimeRuler, useSize } from "./fable-ui";

export type FableViewerState =
  { id: string; compare: null } | { id: string; compare: readonly string[] };

export interface FableViewerProps {
  viewer: FableViewerState;
  assetsById: ReadonlyMap<string, FableAsset>;
  visible: readonly FableAsset[];
  picks: readonly string[];
  onClose: () => void;
  onNavigate: (id: string) => void;
  onTogglePick: (id: string) => void;
  onExtract: (ids: string[]) => void;
  onSendToStudio: (asset: FableAsset) => void;
  onCompareChange: (ids: string[]) => void;
  onOpenQuickLook?: never;
}

const PANE = { gap: 8, side: 20, cap: 44, reads: 128 };

function compareLayout(assets: readonly FableAsset[], W: number, H: number) {
  const n = assets.length;
  let best: {
    cols: number;
    rows: number;
    sizes: Array<{ w: number; h: number }>;
    area: number;
  } | null = null;
  const paneAspect = (asset: FableAsset) => (isLong(asset) ? 0.8 : asset.w / asset.h);
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const cw = (W - PANE.side * (cols - 1)) / cols;
    const ch = (H - PANE.gap * (rows - 1)) / rows - PANE.cap;
    const sizes = assets.map((asset) => {
      const ar = paneAspect(asset);
      const w = Math.min(cw, ch * ar);
      return { w: Math.max(40, Math.floor(w)), h: Math.max(40, Math.floor(w / ar)) };
    });
    const area = sizes.reduce((sum, size) => sum + size.w * size.h, 0);
    if (!best || area > best.area * 1.02) {
      best = { cols, rows, sizes, area };
    }
  }
  if (!best) return null;
  const rows = Array.from({ length: best.rows }, (_, r) =>
    best.sizes
      .map((size, i) => ({ asset: assets[i]!, size, i }))
      .slice(r * best.cols, (r + 1) * best.cols),
  );
  const tallest = Math.max(...best.sizes.map((b) => b.h));
  const widest = Math.max(...best.sizes.map((b) => b.w));
  const reads =
    best.cols * best.rows > n
      ? "cell"
      : best.rows === 1 && H - tallest - PANE.cap >= PANE.reads
        ? "below"
        : null;
  return { rows, widest, reads };
}

function lensStyle(lens: { x: number; y: number } | null): React.CSSProperties | undefined {
  return lens ? { transform: "scale(2.4)", transformOrigin: `${lens.x}% ${lens.y}%` } : undefined;
}

function useMagnify() {
  const [lens, setLens] = React.useState<{ x: number; y: number } | null>(null);
  const at = (event: React.MouseEvent<HTMLElement>) => {
    const b = event.currentTarget.getBoundingClientRect();
    return {
      x: clamp((event.clientX - b.left) / b.width) * 100,
      y: clamp((event.clientY - b.top) / b.height) * 100,
    };
  };
  return {
    lens,
    reset: () => setLens(null),
    bind: {
      onClick: (event: React.MouseEvent<HTMLElement>) => setLens(lens ? null : at(event)),
      onPointerMove: (event: React.MouseEvent<HTMLElement>) => lens && setLens(at(event)),
    },
  };
}

export function FableViewer({
  viewer,
  assetsById,
  visible,
  picks,
  onClose,
  onNavigate,
  onTogglePick,
  onExtract,
  onSendToStudio,
  onCompareChange,
}: FableViewerProps): React.ReactElement | null {
  if (viewer.compare) {
    const assets = viewer.compare
      .map((id) => assetsById.get(id))
      .filter((asset): asset is FableAsset => Boolean(asset));
    if (assets.length === 0) return null;
    return (
      <CompareView
        assets={assets}
        onClose={onClose}
        onExtract={onExtract}
        onDrop={(id) => {
          const rest = assets.map((asset) => asset.id).filter((x) => x !== id);
          if (rest.length > 1) onCompareChange(rest);
          else if (rest[0]) onNavigate(rest[0]);
          else onClose();
        }}
      />
    );
  }
  const asset = assetsById.get(viewer.id) ?? visible.find((item) => item.id === viewer.id);
  if (!asset) return null;
  return (
    <SingleView
      key={asset.id}
      asset={asset}
      visible={visible}
      picks={picks}
      onClose={onClose}
      onNavigate={onNavigate}
      onTogglePick={onTogglePick}
      onExtract={onExtract}
      onSendToStudio={onSendToStudio}
    />
  );
}

function useVideoTransport(asset: FableAsset) {
  const videoRef = React.useRef<HTMLVideoElement>(null);
  const isVideo = asset.mediaKind === "video";
  const [playing, setPlaying] = React.useState(true);
  const [rate, setRate] = React.useState(1);
  const [currentTime, setCurrentTime] = React.useState(0);
  const [duration, setDuration] = React.useState(asset.dur || 0);

  React.useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let raf = 0;
    const tick = () => {
      setCurrentTime(video.currentTime || 0);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  React.useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.playbackRate = rate;
  }, [rate]);

  React.useEffect(() => {
    const video = videoRef.current;
    if (!video || !isVideo) return;
    if (playing) {
      video.play().catch(() => setPlaying(false));
    } else {
      video.pause();
    }
  }, [playing, isVideo]);

  const seek = (time: number) => {
    const video = videoRef.current;
    if (!video) return;
    const max = Number.isFinite(video.duration) ? video.duration : duration;
    const target = clamp(time, 0, Math.max(max, 0.001));
    video.currentTime = target;
    setCurrentTime(target);
  };

  return {
    videoRef,
    isVideo,
    playing,
    setPlaying,
    rate,
    setRate,
    currentTime,
    duration,
    seek,
    step: (delta: number) => {
      setPlaying(false);
      seek((videoRef.current?.currentTime ?? 0) + delta / 60);
    },
    onLoadedMetadata: (event: React.SyntheticEvent<HTMLVideoElement>) => {
      const d = event.currentTarget.duration;
      if (Number.isFinite(d) && d > 0) setDuration(d);
      event.currentTarget.playbackRate = rate;
    },
  };
}

function SingleView({
  asset,
  visible,
  picks,
  onClose,
  onNavigate,
  onTogglePick,
  onExtract,
  onSendToStudio,
}: {
  asset: FableAsset;
  visible: readonly FableAsset[];
  picks: readonly string[];
  onClose: () => void;
  onNavigate: (id: string) => void;
  onTogglePick: (id: string) => void;
  onExtract: (ids: string[]) => void;
  onSendToStudio: (asset: FableAsset) => void;
}): React.ReactElement {
  const root = React.useRef<HTMLDivElement>(null);
  const stage = React.useRef<HTMLDivElement>(null);
  const { w, h } = useSize(stage);
  const motion = isMotion(asset);
  const long = isLong(asset);
  const picked = picks.includes(asset.id);
  const index = visible.findIndex((item) => item.id === asset.id);
  const magnify = useMagnify();
  const transport = useVideoTransport(asset);
  const ar = asset.w / asset.h;
  const width = w || 1100;
  const height = h || 720;
  const fit = Math.max(
    120,
    long ? Math.min(width - 64, 900) : Math.min(width - 64, (height - 32) * ar),
  );
  const transportRef = React.useRef(transport);
  transportRef.current = transport;
  const visibleRef = React.useRef(visible);
  visibleRef.current = visible;
  const assetRef = React.useRef(asset);
  assetRef.current = asset;

  React.useEffect(() => {
    root.current?.focus({ preventScroll: true });
    const list = document.querySelector<HTMLElement>(".viewer .strip__item.is-on");
    list?.scrollIntoView({ block: "nearest", inline: "center" });
  }, []);

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      const target = event.target as HTMLElement | null;
      const isButton = target?.tagName === "BUTTON";
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (key === "escape" || (key === " " && !isButton)) {
        event.preventDefault();
        onClose();
        return;
      }
      if (!event.repeat && key === "p") {
        onTogglePick(assetRef.current.id);
        return;
      }
      if (!event.repeat && key === "d") {
        onExtract([assetRef.current.id]);
        return;
      }
      if (!event.repeat && key === "s") {
        onSendToStudio(assetRef.current);
        return;
      }
      if (key === "arrowleft" || key === "arrowright") {
        const list = visibleRef.current;
        const i = list.findIndex((item) => item.id === assetRef.current.id);
        if (i < 0) return;
        const next = list[(i + (key === "arrowleft" ? -1 : 1) + list.length) % list.length];
        if (next) {
          event.preventDefault();
          onNavigate(next.id);
        }
        return;
      }
      if (transportRef.current.isVideo) {
        if (key === "k") {
          event.preventDefault();
          transportRef.current.setPlaying((p) => !p);
        } else if (key === "," || key === ".") {
          event.preventDefault();
          transportRef.current.step(key === "," ? -1 : 1);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onExtract, onNavigate, onSendToStudio, onTogglePick]);

  return (
    <div
      className="viewer"
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-label={`查看 ${asset.name}`}
      tabIndex={-1}
    >
      <header className="viewer__bar">
        <IconButton icon="close" label="回到素材墙" hint="Esc" onClick={onClose} />
        <h2>{asset.name}</h2>
        <span className="viewer__meta">
          {KIND[asset.kind]}，{asset.w} × {asset.h}
        </span>
        <span className="bar__space" />
        <span className="viewer__meta">
          {index + 1} / {visible.length}
        </span>
        <Button icon={picked ? "check" : "plus"} onClick={() => onTogglePick(asset.id)}>
          {picked ? "已选片" : "选片"}
        </Button>
        <Button icon="dna" onClick={() => onExtract([asset.id])}>
          提炼 Taste DNA
        </Button>
        <Button icon="bench" onClick={() => onSendToStudio(asset)}>
          送入组件工坊
        </Button>
      </header>
      <div className={cx("viewer__stage", long && "is-long")} ref={stage}>
        {width > 0 && (
          <div
            className={cx("viewer__media", !motion && "is-still", magnify.lens && "is-zoomed")}
            style={{
              width: fit,
              height: long ? undefined : fit / ar,
              aspectRatio: long ? `${asset.w} / ${asset.h}` : undefined,
            }}
            {...(motion || long ? {} : magnify.bind)}
          >
            {asset.mediaKind === "video" ? (
              <video
                key={asset.id}
                ref={transport.videoRef}
                src={asset.blobUrl || asset.thumbUrl}
                poster={asset.thumbUrl}
                muted
                loop
                playsInline
                preload="metadata"
                style={{ width: "100%", height: "100%", objectFit: "contain", background: "#000" }}
                onLoadedMetadata={transport.onLoadedMetadata}
              />
            ) : asset.mediaKind === "gif" ? (
              <img
                key={asset.id}
                src={asset.blobUrl || asset.thumbUrl}
                alt={asset.name}
                draggable={false}
                style={{ width: "100%", height: "100%", objectFit: "contain" }}
              />
            ) : (
              <img
                key={asset.id}
                src={asset.blobUrl || asset.thumbUrl}
                alt={asset.name}
                draggable={false}
                style={{
                  width: "100%",
                  height: long ? "auto" : "100%",
                  objectFit: long ? "initial" : "contain",
                  ...lensStyle(magnify.lens),
                }}
              />
            )}
          </div>
        )}
      </div>
      {transport.isVideo && (
        <div className="transport">
          <div className="transport__keys">
            <IconButton
              icon="stepBack"
              label="上一帧"
              hint=","
              onClick={() => transport.step(-1)}
            />
            <IconButton
              icon={transport.playing ? "pause" : "play"}
              label={transport.playing ? "暂停" : "播放"}
              hint="K"
              onClick={() => transport.setPlaying((p) => !p)}
            />
            <IconButton icon="stepFwd" label="下一帧" hint="." onClick={() => transport.step(1)} />
          </div>
          <TimeRuler
            duration={transport.duration || 0.001}
            currentTime={transport.currentTime}
            onSeek={(time) => {
              transport.setPlaying(false);
              transport.seek(time);
            }}
          />
          <Segmented
            label="播放速度"
            value={transport.rate}
            onChange={transport.setRate}
            options={[
              [0.25, "¼×"],
              [0.5, "½×"],
              [1, "1×"],
            ]}
          />
        </div>
      )}
      <nav className="strip" aria-label="同一范围的素材">
        {visible.map((item) => (
          <button
            type="button"
            key={item.id}
            className={cx("strip__item", item.id === asset.id && "is-on")}
            aria-label={item.name}
            aria-current={item.id === asset.id || undefined}
            onClick={() => onNavigate(item.id)}
          >
            <img className="thumb" src={item.thumbUrl} alt="" loading="lazy" draggable={false} />
          </button>
        ))}
      </nav>
    </div>
  );
}

function CompareView({
  assets,
  onClose,
  onExtract,
  onDrop,
}: {
  assets: readonly FableAsset[];
  onClose: () => void;
  onExtract: (ids: string[]) => void;
  onDrop: (id: string) => void;
}): React.ReactElement {
  const root = React.useRef<HTMLDivElement>(null);
  const table = React.useRef<HTMLDivElement>(null);
  const { w, h } = useSize(table);
  const width = w || 1200;
  const height = h || 600;
  const layout = compareLayout(assets, width, height);
  const dims = React.useMemo(() => assets.map((asset) => readDims(asset)), [assets]);
  const same = (dim: string) =>
    dims.every(
      (entry) =>
        entry[dim as keyof typeof entry]?.text === dims[0]?.[dim as keyof typeof entry]?.text,
    );

  React.useEffect(() => {
    root.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!event.repeat && event.key.toLowerCase() === "d") {
        onExtract(assets.map((asset) => asset.id));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [assets, onClose, onExtract]);

  return (
    <div
      className="viewer"
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-label="对比"
      tabIndex={-1}
    >
      <header className="viewer__bar">
        <IconButton icon="close" label="回到素材墙" hint="Esc" onClick={onClose} />
        <h2>对比 {assets.length} 张</h2>
        <span className="viewer__meta">同一组选片，并排看主色和读数</span>
        <span className="bar__space" />
        <Button
          kind="primary"
          icon="dna"
          onClick={() => onExtract(assets.map((asset) => asset.id))}
        >
          提炼这一组
        </Button>
      </header>
      <div className="compare" ref={table} style={{ overflow: "auto" }}>
        {layout?.rows.map((row) => (
          <div className="compare__row" key={row.map((entry) => entry.asset.id).join("|")}>
            {row.map(({ asset, size }) => {
              const read = readDims(asset);
              const facts = ["type", "radius", "space", "motion"].filter(
                (id) => read[id as keyof typeof read],
              ) as Array<keyof typeof read>;
              return (
                <figure
                  className="pane"
                  key={asset.id}
                  style={{ "--pane": `${Math.max(size.w, 232)}px` } as React.CSSProperties}
                >
                  <div
                    className="pane__box"
                    style={{ height: Math.max(...row.map((item) => item.size.h)) }}
                  >
                    <div className="viewer__media" style={{ width: size.w, height: size.h }}>
                      {asset.mediaKind === "video" ? (
                        <video
                          src={asset.blobUrl || asset.thumbUrl}
                          poster={asset.thumbUrl}
                          muted
                          loop
                          playsInline
                          autoPlay={false}
                          style={{ width: "100%", height: "100%", objectFit: "cover" }}
                        />
                      ) : (
                        <img
                          src={
                            asset.mediaKind === "gif"
                              ? asset.blobUrl
                              : asset.thumbUrl || asset.blobUrl
                          }
                          alt={asset.name}
                          draggable={false}
                        />
                      )}
                    </div>
                  </div>
                  <figcaption>
                    <span className="pane__palette" aria-hidden="true">
                      {asset.palette.slice(0, 5).map((color) => (
                        <i
                          key={color.hex}
                          style={{ background: color.hex, flexGrow: Math.sqrt(color.share) }}
                        />
                      ))}
                    </span>
                    <b>{asset.name}</b>
                    {facts.slice(0, 3).map((dim) => (
                      <span key={dim}>
                        {DIMENSIONS.find((entry) => entry.id === dim)?.zh} {read[dim]?.text}
                      </span>
                    ))}
                    <IconButton
                      icon="close"
                      label={`移出对比：${asset.name}`}
                      onClick={() => onDrop(asset.id)}
                    />
                  </figcaption>
                  {layout.reads === "below" && (
                    <dl className="pane__reads">
                      {DIMENSIONS.map((dim) => (
                        <div
                          key={dim.id}
                          className={cx((!read[dim.id] || same(dim.id)) && "is-same")}
                        >
                          <dt>{dim.zh}</dt>
                          <dd>{read[dim.id]?.text || "读不出"}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </figure>
              );
            })}
          </div>
        ))}
        <p className="take__hint" style={{ textAlign: "center", fontSize: 12 }}>
          {assets.map((asset) => `${asset.name} · ${formatBytes(asset.bytes)}`).join("   |   ")}
        </p>
      </div>
    </div>
  );
}
