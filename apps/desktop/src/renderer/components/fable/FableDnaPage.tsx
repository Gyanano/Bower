import type {
  BoardEntity,
  DesignTokensDtcg,
  ElevationScale,
  NeutralWarmth,
  RadiusScale,
  SpacingScale,
  TasteDetail,
  TasteManifest,
  TasteSwatchOverrides,
  VaultSessionRef,
} from "@bower/shared";
import { RADIUS_TABLE } from "@bower/shared";
import * as React from "react";
import { cx } from "@/components/fable/fable-color";
import { Button, DimGlyph, Icon, IconButton, Segmented } from "@/components/fable/fable-ui";
import type { InspirationViewItem } from "@/lib/host-bridge-adapter";
import { getOrComputePaletteHex } from "@/lib/host-bridge-adapter";
import {
  aggregateCorpusPalette,
  buildTasteExportPayload,
  deriveTasteTokensCached,
  mergePreservedSourceInspirationIds,
  tokensToTasteSpecimenVars,
} from "@/lib/taste-helpers";

const RADIUS_OPTIONS: ReadonlyArray<{ value: RadiusScale; label: string }> = [
  { value: "sharp", label: `锐利 ${RADIUS_TABLE.sharp.md}` },
  { value: "restrained", label: `克制 ${RADIUS_TABLE.restrained.md}` },
  { value: "soft", label: `柔和 ${RADIUS_TABLE.soft.md}` },
  { value: "rounded", label: `圆润 ${RADIUS_TABLE.rounded.md}` },
];

export const DNA_DIMENSIONS = [
  { id: "color", zh: "色彩", en: "Color" },
  { id: "surface", zh: "表面", en: "Surface" },
  { id: "border", zh: "描边", en: "Border" },
  { id: "type", zh: "字体", en: "Typography" },
  { id: "radius", zh: "圆角", en: "Radius" },
  { id: "space", zh: "间距", en: "Spacing" },
  { id: "elev", zh: "层级", en: "Elevation" },
  { id: "motion", zh: "动效", en: "Motion" },
] as const;

type DnaDimId = (typeof DNA_DIMENSIONS)[number]["id"];
type DnaSample = "page" | "app" | "parts" | "doc";
type DnaTarget = "Cursor" | "Claude Code" | "Codex";

const DNA_CORPUS_TARGET: Record<DnaDimId, "color" | "layout" | "texture" | "component"> = {
  color: "color",
  surface: "layout",
  border: "component",
  type: "texture",
  radius: "component",
  space: "layout",
  elev: "layout",
  motion: "texture",
};

const WARMTH_OPTIONS: ReadonlyArray<readonly [NeutralWarmth, string]> = [
  ["cool", "冷灰"],
  ["neutral", "纯中"],
  ["warm", "暖纸"],
];

const SPACING_OPTIONS: ReadonlyArray<readonly [SpacingScale, string]> = [
  ["compact", "紧凑"],
  ["balanced", "均衡"],
  ["airy", "呼吸"],
];

const ELEVATION_OPTIONS: ReadonlyArray<readonly [ElevationScale, string]> = [
  ["flat", "平面"],
  ["glass", "轻玻璃"],
  ["elevated", "浮起"],
];

const SAMPLE_OPTIONS: ReadonlyArray<readonly [DnaSample, string]> = [
  ["page", "页面"],
  ["app", "应用"],
  ["parts", "组件"],
  ["doc", "DESIGN.md"],
];

const TARGET_OPTIONS: ReadonlyArray<readonly [DnaTarget, string]> = [
  ["Cursor", "Cursor"],
  ["Claude Code", "Claude Code"],
  ["Codex", "Codex"],
];

const TARGET_USAGE: Record<DnaTarget, string> = {
  Cursor: "放进项目根目录，对话里写 @DESIGN.md",
  "Claude Code": "放进项目根目录，CLAUDE.md 加一行 @DESIGN.md",
  Codex: "放进项目根目录，AGENTS.md 写明改界面先读它",
};

const SAVE_ERROR_FALLBACK = "保存审美规范失败，已恢复上一个已保存版本。";

function tokenValue(
  tokens: DesignTokensDtcg,
  group: keyof DesignTokensDtcg,
  key: string,
  fallback = "",
): string {
  const bucket = tokens[group] as Record<string, { $value?: unknown }> | undefined;
  const raw = bucket?.[key]?.$value;
  return raw === undefined || raw === null ? fallback : String(raw);
}

function parsePx(raw: unknown, fallback: number): number {
  const match = /(-?\d+(?:\.\d+)?)\s*px/i.exec(String(raw ?? ""));
  return match ? Number(match[1]) : fallback;
}

function parseMs(raw: unknown, fallback: number): number {
  const ms = /(\d+(?:\.\d+)?)\s*ms/i.exec(String(raw ?? ""));
  if (ms) return Number(ms[1]);
  const sec = /(\d+(?:\.\d+)?)\s*s/i.exec(String(raw ?? ""));
  return sec ? Number(sec[1]) * 1000 : fallback;
}

function parseEase(raw: unknown): [number, number, number, number] {
  const nums = String(raw ?? "")
    .match(/-?\d*\.?\d+/g)
    ?.map(Number);
  if (nums && nums.length >= 4) {
    return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 1, nums[3] ?? 1];
  }
  return [0.16, 1, 0.3, 1];
}

function parseTypography(raw: unknown): { size: number; leading: string; weight: number } {
  const text = String(raw ?? "");
  const sizeMatch = /(\d+(?:\.\d+)?)px/.exec(text);
  const leadingMatch = /\/(\d+(?:\.\d+)?)/.exec(text);
  const weightMatch = /^\s*(\d{3})/.exec(text);
  return {
    size: sizeMatch ? Number(sizeMatch[1]) : 14,
    leading: leadingMatch?.[1] ?? "1.55",
    weight: weightMatch ? Number(weightMatch[1]) : 500,
  };
}

function colorValueToHex(raw: unknown, fallback: string): string {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return fallback;
  const hex = getOrComputePaletteHex([text])[0];
  return hex ?? fallback;
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean.padEnd(6, "0").slice(0, 6);
  const channels = [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16) / 255);
  const linear = channels.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * (linear[0] ?? 0) + 0.7152 * (linear[1] ?? 0) + 0.0722 * (linear[2] ?? 0);
}

function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const light = Math.max(la, lb);
  const dark = Math.min(la, lb);
  return (light + 0.05) / (dark + 0.05);
}

function specimenVariables(tokens: DesignTokensDtcg, tone: "light" | "dark"): React.CSSProperties {
  const taste = tokensToTasteSpecimenVars(tokens, tone);
  const bodyType = parseTypography(
    tokenValue(tokens, "typography", "body", "400 14px/1.55 sans-serif"),
  );
  const displayType = parseTypography(
    tokenValue(tokens, "typography", "display", "600 28px/1.2 sans-serif"),
  );
  const ratio = 1.25;
  const base = bodyType.size;
  const radius = parsePx(tokenValue(tokens, "radius", "md", "10px"), 10);
  const inner = Math.max(0, parsePx(tokenValue(tokens, "radius", "sm", "6px"), 6));
  const unit = parsePx(tokenValue(tokens, "spacing", "xs", "4px"), 4);
  const lineWidth = Math.max(
    0,
    Math.round(parsePx(tokenValue(tokens, "border", "hairline", "1px"), 1)),
  );
  const duration = parseMs(tokenValue(tokens, "motion", "base", "160ms"), 160);
  const fast = parseMs(tokenValue(tokens, "motion", "fast", "120ms"), 120);
  const ease = parseEase(tokenValue(tokens, "motion", "ease", "cubic-bezier(0.16, 1, 0.3, 1)"));
  const inkLine = `color-mix(in srgb, ${taste["--taste-ink"] ?? "#18181b"} 16%, transparent)`;
  const bg = taste["--taste-bg"] ?? "#f7f7f8";
  const surface = taste["--taste-surface"] ?? "#ffffff";
  const raised = taste["--taste-card-bg"] ?? surface;
  const ink = taste["--taste-ink"] ?? "#18181b";
  const ink2 = taste["--taste-ink-2"] ?? "#52525b";
  const accent = taste["--taste-accent"] ?? "#111114";
  const onAccent = taste["--taste-accent-fg"] ?? "#ffffff";
  const accentText = taste["--taste-accent-text"] ?? accent;
  const shadow = taste["--taste-shadow"] ?? "none";
  const accentSoft = `color-mix(in srgb, ${accent} 16%, ${bg})`;
  const vars: Record<string, string | number> = {
    "--x-bg": bg,
    "--x-sunken": `color-mix(in srgb, ${bg} 86%, ${ink} 7%)`,
    "--x-surface": surface,
    "--x-raised": raised,
    "--x-ink": ink,
    "--x-ink2": ink2,
    "--x-accent": accent,
    "--x-onAccent": onAccent,
    "--x-soft": accentSoft,
    "--x-onSoft": accentText,
    "--x-line": inkLine,
    "--x-lw": `${Math.max(1, lineWidth)}px`,
    "--x-fsx": `${Math.round((base / ratio) * 10) / 10}px`,
    "--x-fs0": `${base}px`,
    "--x-fs1": `${Math.round(base * ratio * 10) / 10}px`,
    "--x-fs2": `${Math.round(base * ratio ** 2 * 10) / 10}px`,
    "--x-fs3": `${Math.round(base * ratio ** 3 * 10) / 10}px`,
    "--x-fs4": `${Math.round(base * ratio ** 4 * 10) / 10}px`,
    "--x-weight": displayType.weight,
    "--x-track": "-0.015em",
    "--x-r": `${radius}px`,
    "--x-ri": `${inner}px`,
    "--x-u": `${unit}px`,
    "--x-e1": shadow,
    "--x-e2": shadow,
    "--x-dur": `${duration}ms`,
    "--x-gap": `${Math.max(0, fast - 80)}ms`,
    "--x-ease": `cubic-bezier(${ease.join(", ")})`,
  };
  return vars as React.CSSProperties;
}

function readableDims(item: InspirationViewItem, dim: DnaDimId): string | null {
  const tag = DNA_CORPUS_TARGET[dim];
  if (item.dimensions?.includes(tag)) {
    if (dim === "color") return colorValueToHex(item.paletteOklch?.[0], "主色");
    if (dim === "space" || dim === "surface" || dim === "elev") {
      return `${item.width ?? "?"} × ${item.height ?? "?"}`;
    }
    return tag;
  }
  if (dim === "color" && item.paletteOklch?.length) {
    return colorValueToHex(item.paletteOklch[0], "主色");
  }
  if (dim === "surface" && item.width && item.height) {
    return `${item.width} × ${item.height}`;
  }
  return null;
}

function Wave({ seed, n = 40, done = 0 }: { seed: number; n?: number; done?: number }) {
  const bars: React.ReactElement[] = [];
  for (let i = 0; i < n; i += 1) {
    bars.push(
      <i
        key={`wave-${seed}-${i}`}
        className={cx(i / n < done && "is-done")}
        style={{
          height: `${18 + 82 * Math.abs(Math.sin(i * 0.43 + seed) * Math.sin(i * 0.17 + seed * 2))}%`,
        }}
      />,
    );
  }
  return (
    <span className="x-wave" aria-hidden="true">
      {bars}
    </span>
  );
}

function XSwitch({ label, initial }: { label: string; initial?: boolean }) {
  const [on, setOn] = React.useState(Boolean(initial));
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className="x-switch"
      onClick={() => setOn((v) => !v)}
    >
      <i />
    </button>
  );
}

function XPlay({ label = "播放" }: { label?: string }) {
  const [on, setOn] = React.useState(false);
  return (
    <button
      type="button"
      className="x-play"
      aria-pressed={on}
      aria-label={label}
      onClick={() => setOn((v) => !v)}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d={on ? "M4 3h3v10H4zM9 3h3v10H9z" : "M4.5 2.5v11L13.5 8z"} />
      </svg>
    </button>
  );
}

function SpecimenAsset({
  imageUrl,
  className,
  alt = "",
}: {
  imageUrl?: string | null;
  className?: string;
  alt?: string;
}) {
  if (imageUrl) return <img className={className} src={imageUrl} alt={alt} />;
  return <span className={cx("x-ph", className)} aria-hidden="true" />;
}

function SpecPage({
  assets,
  thumbs,
}: {
  assets: readonly InspirationViewItem[];
  thumbs: (item: InspirationViewItem) => string;
}) {
  const hero = assets[0];
  const cards = assets.slice(1, 4);
  return (
    <>
      <header className="x-nav">
        <b>{hero?.title?.slice(0, 8) || "Bower"}</b>
        <span>灵感</span>
        <span>素材</span>
        <span>风格</span>
        <i />
        <button type="button" className="x-btn x-btn--line">
          上传参考
        </button>
      </header>
      <section className="x-hero">
        <div>
          <h2 className="x-h1 x-rise" style={{ "--i": 0 } as React.CSSProperties}>
            把灵感的秩序
            <br />
            带进每一个界面
          </h2>
          <p className="x-rise" style={{ "--i": 1 } as React.CSSProperties}>
            从真实素材的配色、间距与字体里提炼出的风格语言，直接用在页面、应用和组件上。
          </p>
          <div className="x-row x-rise" style={{ "--i": 2 } as React.CSSProperties}>
            <button type="button" className="x-btn x-btn--fill">
              开始阅读
            </button>
            <button type="button" className="x-btn x-btn--soft">
              查看规范
            </button>
          </div>
        </div>
        <figure className="x-rise" style={{ "--i": 1 } as React.CSSProperties}>
          <SpecimenAsset imageUrl={hero ? thumbs(hero) : null} alt={hero?.title ?? ""} />
          <figcaption>
            <XPlay label="播放样式样本" />
            <span>
              <b>{hero?.title ?? "风格样本"}</b>
              {hero?.captureSource === "demo" ? "起始灵感" : (hero?.sourcePageUrl ?? "本地素材")}
            </span>
            <Wave seed={3} n={26} done={0.4} />
            <em>{hero?.width && hero?.height ? `${hero.width}×${hero.height}` : "—"}</em>
          </figcaption>
        </figure>
      </section>
      {cards.length > 0 && (
        <section className="x-cards">
          {cards.map((item, i) => (
            <article
              key={item.id}
              className="x-card x-rise"
              style={{ "--i": i + 3 } as React.CSSProperties}
            >
              <SpecimenAsset imageUrl={thumbs(item)} alt={item.title} />
              <div>
                <h3>{item.title}</h3>
                <p>
                  {item.notes?.trim() || (item.tags ?? []).slice(0, 3).join(" · ") || "灵感素材"}
                </p>
                <footer>
                  <Wave seed={item.title.length + i} n={22} />
                  <em>
                    {item.durationMs
                      ? `${(item.durationMs / 1000).toFixed(1)}s`
                      : `${item.width ?? "?"}×${item.height ?? "?"}`}
                  </em>
                </footer>
              </div>
            </article>
          ))}
        </section>
      )}
      <SpecimenTokens assets={assets} />
    </>
  );
}

function SpecimenTokens({ assets }: { assets: readonly InspirationViewItem[] }) {
  const sample = assets[0];
  return (
    <section className="x-tides">
      <h3>真实数据</h3>
      <ol>
        <li>
          <b>{assets.length} 张</b>
          <span>参与提炼</span>
          <em>{sample?.paletteOklch?.length ?? 0}</em>
          <span>色板采样</span>
        </li>
        <li>
          <b>{sample?.sourcePageUrl ? "来源" : "本地"}</b>
          <span>素材出处</span>
          <em>{sample?.dimensions?.length ?? 0}</em>
          <span>已标注维度</span>
        </li>
        <li>
          <b>{sample?.title ?? "—"}</b>
          <span>主参考</span>
          <em>{sample?.tags?.slice(0, 2).join(" · ") || "—"}</em>
          <span>标签</span>
        </li>
      </ol>
    </section>
  );
}

function SpecApp({
  assets,
  thumbs,
}: {
  assets: readonly InspirationViewItem[];
  thumbs: (item: InspirationViewItem) => string;
}) {
  const [selected, setSelected] = React.useState(0);
  const [tab, setTab] = React.useState(0);
  const list = assets.length > 0 ? assets.slice(0, 4) : [];
  const active = list[selected] ?? list[0];
  return (
    <div className="x-app">
      <nav className="x-side">
        <b>灵感</b>
        {["收集架", "已归档", "待关注", "地图"].map((name, i) => (
          <button
            type="button"
            key={name}
            className={cx(tab === i && "is-on")}
            onClick={() => setTab(i)}
          >
            {name}
            {i === 2 && <em>{list.length}</em>}
          </button>
        ))}
        <hr />
        <span className="x-side__row">
          自动标注色板
          <XSwitch label="自动标注色板" initial />
        </span>
        <span className="x-side__row">
          收集时提醒
          <XSwitch label="收集时提醒" />
        </span>
      </nav>
      <div className="x-list">
        {list.map((item, i) => (
          <button
            type="button"
            key={item.id}
            className={cx("x-item x-rise", selected === i && "is-on")}
            style={{ "--i": i } as React.CSSProperties}
            onClick={() => setSelected(i)}
          >
            <SpecimenAsset imageUrl={thumbs(item)} />
            <span>
              <b>{item.title}</b>
              {item.tags?.slice(0, 2).join(" · ") || item.mimeType}
            </span>
            <em>{item.width && item.height ? `${item.width}×${item.height}` : "—"}</em>
          </button>
        ))}
      </div>
      <section className="x-detail" key={active?.id ?? "empty"}>
        <SpecimenAsset
          className="x-rise"
          imageUrl={active ? thumbs(active) : null}
          alt={active?.title ?? ""}
        />
        <h2 className="x-h2 x-rise" style={{ "--i": 1 } as React.CSSProperties}>
          {active?.title ?? "还没有参考素材"}
        </h2>
        <p className="x-rise" style={{ "--i": 2 } as React.CSSProperties}>
          {active?.notes?.trim() || "从暗房收集灵感后，这里会自动显示真实素材。"}
        </p>
        <div className="x-deck x-rise" style={{ "--i": 3 } as React.CSSProperties}>
          <XPlay label="播放参考" />
          <Wave seed={(active?.title.length ?? 4) + 1} n={44} done={0.35} />
        </div>
        <div className="x-row x-rise" style={{ "--i": 4 } as React.CSSProperties}>
          <button type="button" className="x-btn x-btn--fill">
            归档
          </button>
          <button type="button" className="x-btn x-btn--line">
            加标注
          </button>
        </div>
      </section>
    </div>
  );
}

function SpecParts() {
  const [seg, setSeg] = React.useState(0);
  const [note, setNote] = React.useState(true);
  const ramp = [0.97, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2];
  const steps: Array<[number, string]> = [
    [4, "把秩序带进界面"],
    [3, "标题层级"],
    [2, "界面容器与留白"],
    [1, "首屏与行动按钮"],
    [0, "正文与注释"],
    [-1, "辅助说明文字"],
  ];
  return (
    <div className="x-parts">
      <section className="x-types">
        {steps.map(([n, text]) => (
          <p
            key={n}
            style={{ fontSize: `var(--x-fs${n < 0 ? "x" : n})` }}
            className={cx(n > 1 && "is-head")}
          >
            <span>{text}</span>
            <em>fs{n}</em>
          </p>
        ))}
      </section>
      <section className="x-ramps">
        <div>
          {ramp.map((l) => (
            <i key={l} style={{ background: `oklch(${l} 0.02 var(--x-hue, 250))` }} />
          ))}
        </div>
        <div>
          {ramp.map((l) => (
            <i
              key={l}
              style={{
                background: `color-mix(in srgb, var(--x-accent) ${Math.round(18 + l * 70)}%, white)`,
              }}
            />
          ))}
        </div>
      </section>
      <section className="x-kit">
        <div className="x-row">
          <button type="button" className="x-btn x-btn--fill">
            归档
          </button>
          <button type="button" className="x-btn x-btn--soft">
            加标注
          </button>
          <button type="button" className="x-btn x-btn--line">
            取消
          </button>
          <button type="button" className="x-btn x-btn--fill" disabled>
            处理中
          </button>
        </div>
        <div className="x-row">
          <input className="x-input" aria-label="搜索项目" placeholder="搜索地点、位置、记录师" />
          <XSwitch label="自动归档" initial />
          <XSwitch label="显示元数据" />
        </div>
        <div
          className="x-seg"
          role="radiogroup"
          aria-label="视图切换"
          style={{ "--at": seg } as React.CSSProperties}
        >
          <i />
          {["全部", "图", "视频", "声音"].map((name, i) => (
            // biome-ignore lint/a11y/useSemanticElements: chip buttons form a compact segmented radiogroup
            <button
              type="button"
              role="radio"
              aria-checked={seg === i}
              key={name}
              onClick={() => setSeg(i)}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="x-row">
          <span className="x-tag">灵感</span>
          <span className="x-tag x-tag--line">双列</span>
          <span className="x-tag x-tag--line">本地库</span>
        </div>
      </section>
      <section className="x-elev">
        {["sunken", "surface", "raised"].map((name, i) => (
          <div
            key={name}
            className="x-rise"
            style={
              {
                "--i": i,
                background: `var(--x-${name})`,
                boxShadow: ["none", "var(--x-e1)", "var(--x-e2)"][i],
              } as React.CSSProperties
            }
          >
            <b>{["下沉", "表面", "抬升"][i]}</b>
            <em>{name}</em>
          </div>
        ))}
      </section>
      <section className="x-note">
        <button type="button" className="x-btn x-btn--line" onClick={() => setNote((v) => !v)}>
          {note ? "隐藏通知" : "显示通知"}
        </button>
        <div className={cx("x-toast", note && "is-on")}>
          <XPlay label="播放通知" />
          <span>
            <b>风格规范已生成</b>
            复制 DESIGN.md 给 AI，让界面延续同一套气质
          </span>
        </div>
      </section>
    </div>
  );
}

function Specimen({
  tokens,
  tone,
  kind,
  beat,
  assets,
  thumbs,
}: {
  tokens: DesignTokensDtcg;
  tone: "light" | "dark";
  kind: Exclude<DnaSample, "doc">;
  beat: number;
  assets: readonly InspirationViewItem[];
  thumbs: (item: InspirationViewItem) => string;
}) {
  const style = specimenVariables(tokens, tone);
  return (
    <div className={cx("x", `x--${kind}`)} style={style} data-tone={tone}>
      <React.Fragment key={`${kind}${beat}`}>
        {kind === "page" ? (
          <SpecPage assets={assets} thumbs={thumbs} />
        ) : kind === "app" ? (
          <SpecApp assets={assets} thumbs={thumbs} />
        ) : (
          <SpecParts />
        )}
      </React.Fragment>
    </div>
  );
}

function Ratio({ label, a, b }: { label: string; a: string; b: string }) {
  const ratio = contrastRatio(a, b);
  return (
    <p className={cx("ratio", ratio < 4.5 && "is-low")}>
      <i style={{ background: b, color: a }}>字</i>
      <span>{label}</span>
      <b>{ratio.toFixed(1)} : 1</b>
      <em>{ratio >= 7 ? "AAA" : ratio >= 4.5 ? "AA" : ratio >= 3 ? "仅大字" : "不合格"}</em>
    </p>
  );
}

function EasePreview({
  ease,
  duration,
}: {
  ease: [number, number, number, number];
  duration: number;
}) {
  const [x1, y1, x2, y2] = ease;
  const W = 272;
  const H = 132;
  const P = 14;
  const xAt = (v: number) => P + v * (W - P * 2);
  const yAt = (v: number) => H - 26 - v * (H - 52);
  return (
    <div className="ease">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="当前缓动曲线">
        <path
          className="ease__grid"
          d={`M${xAt(0)} ${yAt(0)}H${xAt(1)}M${xAt(0)} ${yAt(1)}H${xAt(1)}`}
        />
        <path
          className="ease__arm"
          d={`M${xAt(0)} ${yAt(0)}L${xAt(x1)} ${yAt(y1)}M${xAt(1)} ${yAt(1)}L${xAt(x2)} ${yAt(y2)}`}
        />
        <path
          className="ease__line"
          d={`M${xAt(0)} ${yAt(0)}C${xAt(x1)} ${yAt(y1)} ${xAt(x2)} ${yAt(y2)} ${xAt(1)} ${yAt(1)}`}
        />
      </svg>
      <div
        className="ease__run"
        key={`${ease.join()}-${duration}`}
        style={
          {
            "--dur": `${duration}ms`,
            "--ease": `cubic-bezier(${ease.join(", ")})`,
          } as React.CSSProperties
        }
      >
        <i />
      </div>
    </div>
  );
}

export interface FableDnaPageProps {
  tastes: readonly TasteManifest[];
  activeTaste: TasteDetail | null;
  activeTasteSession?: VaultSessionRef | null;
  isLoadingTaste?: boolean;
  workspaceReady?: boolean;
  activeTasteSlug: string;
  onSelectTasteSlug: (slug: string) => void;
  boards?: readonly BoardEntity[];
  allInspirations: readonly InspirationViewItem[];
  hasMoreInspirations?: boolean;
  session: VaultSessionRef | null;
  getThumbUrl: (sha256: string, size?: 96 | 240 | 480 | 960) => string;
  onSaveTaste: (input: {
    session: VaultSessionRef;
    slug: string;
    name: string;
    summary: string;
    sourceInspirationIds: string[];
    tags: string[];
    isDemo?: boolean;
    swatchOverrides?: TasteSwatchOverrides;
    tokens: TasteDetail["tokens"];
    customNotes?: string;
    expectedInstanceUid?: string;
    expectedVersion?: number;
    createOnly?: boolean;
  }) => Promise<void>;
  onOpenAsset?: (id: string) => void;
  onOpenVault?: () => void;
  onToggleInspirationNoise?: (id: string, excluded: boolean) => Promise<void>;
  onTriggerDistillation?: (taste: TasteDetail, inspirationIds: string[]) => Promise<void>;
  distillingBusy?: boolean;
  hasPendingProposal?: boolean;
  onOpenProposalDiff?: () => void;
  onShowStatusToast: (tone: "success" | "error" | "info", title: string, subtitle?: string) => void;
  hostTheme?: "light" | "dark";
  className?: string;
}

export function FableDnaPage({
  tastes,
  activeTaste,
  activeTasteSession,
  isLoadingTaste = false,
  workspaceReady = true,
  activeTasteSlug,
  onSelectTasteSlug,
  allInspirations,
  hasMoreInspirations = false,
  session,
  getThumbUrl,
  onSaveTaste,
  onOpenAsset,
  onOpenVault,
  onToggleInspirationNoise,
  onTriggerDistillation,
  distillingBusy = false,
  hasPendingProposal = false,
  onOpenProposalDiff,
  onShowStatusToast,
  className,
}: FableDnaPageProps): React.ReactElement {
  const [sample, setSample] = React.useState<DnaSample>("page");
  const [tone, setTone] = React.useState<"light" | "dark">("light");
  const [openDim, setOpenDim] = React.useState<DnaDimId | null>(null);
  const [trace, setTrace] = React.useState<DnaDimId | null>(null);
  const [target, setTarget] = React.useState<DnaTarget>("Cursor");
  const [leftOpen, setLeftOpen] = React.useState(true);
  const [beat, setBeat] = React.useState(0);
  const [saving, setSaving] = React.useState(false);
  const [optimistic, setOptimistic] = React.useState<{
    sessionKey: string;
    slug: string;
    spacingScale: SpacingScale;
    radiusScale: RadiusScale;
    elevationScale: ElevationScale;
    neutralWarmth: NeutralWarmth;
    swatchOverrides: TasteSwatchOverrides | undefined;
  } | null>(null);
  const saveSeqRef = React.useRef(0);

  const sessionKey = session ? `${session.vaultInstanceKey}:${session.vaultEpoch}` : "";
  const resolvedSaveSession = activeTasteSession !== undefined ? activeTasteSession : session;

  const canPersistTaste = React.useMemo(() => {
    if (!workspaceReady || !session || !resolvedSaveSession || !activeTaste || isLoadingTaste) {
      return false;
    }
    return (
      activeTaste.manifest.slug === activeTasteSlug &&
      resolvedSaveSession.vaultInstanceKey === session.vaultInstanceKey &&
      resolvedSaveSession.vaultEpoch === session.vaultEpoch
    );
  }, [activeTaste, activeTasteSlug, isLoadingTaste, resolvedSaveSession, session, workspaceReady]);

  const origin = React.useMemo(() => {
    const tokens = activeTaste?.tokens;
    return {
      spacingScale: tokens?.spacingScale ?? "balanced",
      radiusScale: tokens?.radiusScale ?? "restrained",
      elevationScale: tokens?.elevationScale ?? "glass",
      neutralWarmth: tokens?.neutralWarmth ?? "neutral",
      swatchOverrides: activeTaste?.manifest.swatchOverrides,
    };
  }, [activeTaste]);

  const scopedOptimistic =
    optimistic && optimistic.sessionKey === sessionKey && optimistic.slug === activeTasteSlug
      ? optimistic
      : null;
  const spacingScale = canPersistTaste
    ? (scopedOptimistic?.spacingScale ?? origin.spacingScale)
    : origin.spacingScale;
  const radiusScale = canPersistTaste
    ? (scopedOptimistic?.radiusScale ?? origin.radiusScale)
    : origin.radiusScale;
  const elevationScale = canPersistTaste
    ? (scopedOptimistic?.elevationScale ?? origin.elevationScale)
    : origin.elevationScale;
  const neutralWarmth = canPersistTaste
    ? (scopedOptimistic?.neutralWarmth ?? origin.neutralWarmth)
    : origin.neutralWarmth;
  const swatchOverrides =
    scopedOptimistic?.swatchOverrides !== undefined
      ? scopedOptimistic.swatchOverrides
      : origin.swatchOverrides;

  const refItems = React.useMemo(() => {
    const byId = new Map(allInspirations.map((item) => [item.id, item]));
    const fromManifest = (activeTaste?.manifest.sourceInspirationIds ?? [])
      .map((id) => byId.get(id))
      .filter((item): item is InspirationViewItem => Boolean(item));
    if (fromManifest.length > 0) return fromManifest;
    const demos = allInspirations.filter((item) => item.isDemo);
    const pool = activeTaste?.manifest.isDemo && demos.length > 0 ? demos : allInspirations;
    return pool.filter((item) => !item.excludedFromTaste).slice(0, 5);
  }, [activeTaste, allInspirations]);

  const paletteOklch = React.useMemo(() => {
    const sources = refItems.filter((item) => !item.excludedFromTaste);
    const derived = aggregateCorpusPalette(sources.length > 0 ? sources : allInspirations, 12);
    if (derived.length > 0) return derived;
    return Object.values(activeTaste?.tokens.color ?? {})
      .slice(0, 8)
      .map((leaf) => String(leaf?.$value ?? ""))
      .filter(Boolean);
  }, [activeTaste, allInspirations, refItems]);

  const paletteHex = React.useMemo(() => getOrComputePaletteHex(paletteOklch), [paletteOklch]);

  const derived = React.useMemo(
    () =>
      deriveTasteTokensCached({
        paletteOklch,
        swatchOverrides,
        spacingScale,
        radiusScale,
        elevationScale,
        neutralWarmth,
        minContrastRatio: activeTaste?.tokens.minContrastRatio ?? 4.5,
      }),
    [
      activeTaste,
      elevationScale,
      neutralWarmth,
      paletteOklch,
      radiusScale,
      spacingScale,
      swatchOverrides,
    ],
  );
  const tokens = activeTaste ? derived.tokens : deriveTasteTokensCached({}).tokens;

  const currentSelection = React.useMemo(
    () => ({
      spacingScale,
      radiusScale,
      elevationScale,
      neutralWarmth,
      swatchOverrides,
    }),
    [spacingScale, radiusScale, elevationScale, neutralWarmth, swatchOverrides],
  );
  const dirty =
    spacingScale !== origin.spacingScale ||
    radiusScale !== origin.radiusScale ||
    elevationScale !== origin.elevationScale ||
    neutralWarmth !== origin.neutralWarmth ||
    (swatchOverrides?.primary ?? "") !== (origin.swatchOverrides?.primary ?? "") ||
    (swatchOverrides?.background ?? "") !== (origin.swatchOverrides?.background ?? "");

  const applyPatch = React.useCallback(
    async (patch: Partial<typeof currentSelection>) => {
      if (!activeTaste || !resolvedSaveSession || !canPersistTaste) {
        onShowStatusToast("info", "当前风格暂不可保存", "请先连接到本地库并等待当前风格载入完成。");
        return;
      }
      const next = { ...currentSelection, ...patch };
      const nextOverrides =
        patch.swatchOverrides !== undefined ? patch.swatchOverrides : swatchOverrides;
      const seq = ++saveSeqRef.current;
      setOptimistic({
        sessionKey,
        slug: activeTaste.manifest.slug,
        ...next,
        swatchOverrides: nextOverrides,
      });
      setSaving(true);
      try {
        const nextDerived = deriveTasteTokensCached({
          paletteOklch,
          swatchOverrides: nextOverrides,
          spacingScale: next.spacingScale,
          radiusScale: next.radiusScale,
          elevationScale: next.elevationScale,
          neutralWarmth: next.neutralWarmth,
          minContrastRatio: activeTaste.tokens.minContrastRatio ?? 4.5,
        });
        await onSaveTaste({
          session: resolvedSaveSession,
          slug: activeTaste.manifest.slug,
          name: activeTaste.manifest.name,
          summary: activeTaste.manifest.summary,
          sourceInspirationIds: mergePreservedSourceInspirationIds({
            existingIds: activeTaste.manifest.sourceInspirationIds,
            loadedIds: refItems.map((item) => item.id),
            hasUnloadedPages: hasMoreInspirations,
          }),
          tags: activeTaste.manifest.tags,
          isDemo: activeTaste.manifest.isDemo,
          swatchOverrides: nextOverrides,
          tokens: nextDerived.tokens,
          expectedInstanceUid: activeTaste.manifest.instanceUid,
          expectedVersion: activeTaste.manifest.version,
        });
        if (seq === saveSeqRef.current) {
          setOptimistic(null);
          setSaving(false);
        }
      } catch (error) {
        if (seq === saveSeqRef.current) {
          setOptimistic(null);
          setSaving(false);
        }
        onShowStatusToast(
          "error",
          "保存审美规范失败",
          error instanceof Error ? error.message || SAVE_ERROR_FALLBACK : SAVE_ERROR_FALLBACK,
        );
      }
    },
    [
      activeTaste,
      canPersistTaste,
      currentSelection,
      hasMoreInspirations,
      onSaveTaste,
      onShowStatusToast,
      paletteOklch,
      refItems,
      resolvedSaveSession,
      sessionKey,
      swatchOverrides,
    ],
  );

  const resetToOrigin = React.useCallback(() => {
    void applyPatch({
      spacingScale: origin.spacingScale,
      radiusScale: origin.radiusScale,
      elevationScale: origin.elevationScale,
      neutralWarmth: origin.neutralWarmth,
      swatchOverrides: origin.swatchOverrides,
    });
  }, [applyPatch, origin]);

  const activePrimaryHex = colorValueToHex(
    swatchOverrides?.primary ?? tokenValue(tokens, "color", "accent.primary", "#8c929a"),
    "#8C929A",
  );
  const activeAccentFgHex = colorValueToHex(
    tokenValue(tokens, "color", "accent.fg", "#ffffff"),
    "#FFFFFF",
  );
  const bodyInkHex = colorValueToHex(
    tokenValue(tokens, "color", "text.primary", "#18181b"),
    "#18181B",
  );
  const canvasHex = colorValueToHex(
    swatchOverrides?.background ?? tokenValue(tokens, "color", "bg.canvas", "#f7f7f8"),
    "#F7F7F8",
  );

  const summaryFor = (id: DnaDimId): string => {
    switch (id) {
      case "color":
        return activePrimaryHex;
      case "surface":
        return WARMTH_OPTIONS.find(([v]) => v === neutralWarmth)?.[1] ?? "纯中";
      case "border":
        return tokenValue(tokens, "border", "hairline", "1px").replace(" solid", "") || "1px";
      case "type": {
        const t = parseTypography(tokenValue(tokens, "typography", "body", "400 14px/1.55"));
        return `${t.size}px，${t.leading} 倍`;
      }
      case "radius":
        return tokenValue(tokens, "radius", "md", "10px");
      case "space":
        return tokenValue(tokens, "spacing", "md", "16px");
      case "elev":
        return ELEVATION_OPTIONS.find(([v]) => v === elevationScale)?.[1] ?? "轻玻璃";
      case "motion":
        return tokenValue(tokens, "motion", "base", "160ms");
      default:
        return "";
    }
  };

  const densityForDim = {
    color: 0.3,
    surface: 0.2,
    border: parsePx(tokenValue(tokens, "border", "hairline", "1px"), 1),
    type: 0.5,
    radius: parsePx(tokenValue(tokens, "radius", "md", "10px"), 10) / 8,
    space: parsePx(tokenValue(tokens, "spacing", "xs", "4px"), 4),
    elev: elevationScale === "elevated" ? 3 : elevationScale === "glass" ? 1.5 : 0,
    motion: parseEase(tokenValue(tokens, "motion", "ease", "cubic-bezier(0.16, 1, 0.3, 1)")),
  } as const;

  const dimGlyphProps = {
    color: {
      light: 0.56,
      chroma: 0.12,
      hue: 250,
    },
    surface: { step: 3 },
    border: { line: densityForDim.border },
    type: {
      weight: parseTypography(tokenValue(tokens, "typography", "display", "600 28px")).weight,
    },
    radius: { radius: densityForDim.radius },
    space: { unit: densityForDim.space },
    elev: { elev: densityForDim.elev },
    motion: { ease: densityForDim.motion as readonly number[] },
  };

  const exportText = React.useMemo(() => {
    if (!activeTaste) return "";
    return buildTasteExportPayload(
      { manifest: activeTaste.manifest, tokens, designMd: activeTaste.designMd },
      "agent",
    );
  }, [activeTaste, tokens]);

  const designMdDisplay = React.useMemo(() => {
    const text = activeTaste?.designMd ?? "# Taste DNA\n";
    return text.replace(/\n$/, "");
  }, [activeTaste]);

  const copyDesignMd = async () => {
    if (!exportText) {
      onShowStatusToast("info", "暂无可复制的 DESIGN.md", "请先选择或提炼一个风格。");
      return;
    }
    try {
      await navigator.clipboard.writeText(exportText);
      onShowStatusToast("success", "已复制 DESIGN.md", "可直接交给 Cursor / Claude Code / Codex");
    } catch (error) {
      onShowStatusToast(
        "error",
        "复制 DESIGN.md 失败",
        error instanceof Error ? error.message : String(error),
      );
    }
  };

  const thumbFor = React.useCallback(
    (item: InspirationViewItem) => getThumbUrl(item.blobSha256, 480),
    [getThumbUrl],
  );

  const evidenceIds = React.useMemo(
    () => refItems.filter((item) => !item.excludedFromTaste).map((item) => item.id),
    [refItems],
  );
  const canDistill = Boolean(activeTaste && !activeTaste.manifest.isDemo && evidenceIds.length > 0);
  const isDemoTaste = Boolean(activeTaste?.manifest.isDemo);

  if (!activeTaste && !isLoadingTaste) {
    return (
      <div className={cx("frame frame--dna", className)} data-left="false" data-right="false">
        <section className="well" aria-label="Taste DNA">
          <div className="fable-effects-empty">
            <div className="empty">
              <h2>还没有可用的 Taste DNA</h2>
              <p>从暗房选择几张灵感素材，提炼出属于你的配色、圆角与排版风格。</p>
              {onOpenVault && (
                <Button kind="primary" icon="all" onClick={onOpenVault}>
                  去暗房挑素材
                </Button>
              )}
            </div>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div
      className={cx("frame", "frame--dna", className)}
      data-left={leftOpen}
      data-right="true"
      data-token={activeTasteSlug}
    >
      <aside className="source" aria-label="来源素材">
        <div className="source__scroll">
          <header className="source__head source__head--top">
            <h2>来源素材</h2>
            <span>{refItems.length} 张</span>
          </header>
          {tastes.length > 1 && (
            <div className="dna__taste-switch">
              <select
                aria-label="选择 Taste DNA"
                value={activeTasteSlug}
                onChange={(event) => onSelectTasteSlug(event.target.value)}
              >
                {tastes.map((taste) => (
                  <option key={taste.slug} value={taste.slug}>
                    {taste.name}
                    {taste.isDemo ? " · 示范" : ""}
                  </option>
                ))}
              </select>
            </div>
          )}
          <ul className="refs">
            {refItems.map((item) => {
              const readValue = trace ? readableDims(item, trace) : null;
              const className = cx(
                "ref",
                trace && (readValue ? "is-lit" : "is-out"),
                item.excludedFromTaste && "is-out",
              );
              return (
                <li key={item.id} className={className}>
                  <button
                    type="button"
                    className="ref__hit"
                    aria-label={`查看 ${item.title}`}
                    onClick={() => onOpenAsset?.(item.id)}
                  >
                    <img
                      className="thumb"
                      src={getThumbUrl(item.blobSha256, 240)}
                      alt={item.title}
                      draggable={false}
                    />
                  </button>
                  <p>
                    <b>{item.title}</b>
                    <span>
                      {item.excludedFromTaste
                        ? "已忽略，不参与提炼"
                        : trace
                          ? (readValue ?? "读不出这一维")
                          : `${item.dimensions?.length ?? 0} 维标注`}
                    </span>
                  </p>
                  {onToggleInspirationNoise && refItems.length > 1 && (
                    <IconButton
                      icon="close"
                      label={
                        item.excludedFromTaste
                          ? `恢复 ${item.title} 的提炼证据`
                          : `忽略 ${item.title} 的提炼证据`
                      }
                      onClick={() =>
                        void onToggleInspirationNoise(item.id, !item.excludedFromTaste)
                      }
                    />
                  )}
                </li>
              );
            })}
          </ul>
          {onOpenVault && (
            <button type="button" className="refs__add" onClick={onOpenVault}>
              <Icon name="plus" />
              回暗房换一组
            </button>
          )}
          {isDemoTaste && (
            <p className="dims__note">
              示范风格只读提示：这是起始灵感语料，收集个人灵感后可开启 AI 深度归纳。
            </p>
          )}
        </div>
        <footer className="source__foot">
          <p className="source__vault">
            <b>提炼、微调、复制都免费</b>
            <span>不用登录，也不扣次数</span>
          </p>
        </footer>
      </aside>

      <section className="well" aria-label="活体样本">
        <div className="bar">
          <IconButton
            icon="paneLeft"
            label={leftOpen ? "收起来源栏" : "展开来源栏"}
            onClick={() => setLeftOpen((v) => !v)}
          />
          <h1 className="bar__title">活体样本</h1>
          <Segmented label="样本" value={sample} options={SAMPLE_OPTIONS} onChange={setSample} />
          <span className="bar__space" />
          {sample !== "doc" && (
            <>
              <Button icon="reset" size="s" onClick={() => setBeat((v) => v + 1)}>
                重播动效
              </Button>
              <Segmented
                label="样本明暗"
                value={tone}
                options={[
                  ["light", "浅色", "sun"],
                  ["dark", "暗色", "moon"],
                ]}
                onChange={setTone}
              />
            </>
          )}
        </div>
        <div className="sample" data-kind={sample}>
          {sample === "doc" ? (
            // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable read-only design doc stays keyboard focusable
            <pre className="code" tabIndex={0}>
              {designMdDisplay.split("\n").map((line, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: rendered design doc lines keep their fixed order
                <span key={`md-${index}-${line.slice(0, 12)}`} className="code__line">
                  {line}
                  {"\n"}
                </span>
              ))}
            </pre>
          ) : (
            <Specimen
              tokens={tokens}
              tone={tone}
              kind={sample}
              beat={beat}
              assets={refItems}
              thumbs={thumbFor}
            />
          )}
        </div>
      </section>

      <aside className="take" aria-label="8 维参数">
        <header className="take__tabs">
          <h2>8 维</h2>
          <span className="bar__space" />
          {saving && <span className="bar__count">保存中…</span>}
          {dirty && (
            <button type="button" className="textbtn" onClick={resetToOrigin}>
              还原到提炼结果
            </button>
          )}
        </header>
        <div className="take__scroll dimlist">
          {DNA_DIMENSIONS.map((dim) => {
            const on = openDim === dim.id;
            const glyph = dimGlyphProps[dim.id];
            return (
              // biome-ignore lint/a11y/noStaticElementInteractions: hover/focus only traces matching source refs, not an activation target
              <section
                key={dim.id}
                className={cx("dim", on && "is-open")}
                onPointerEnter={() => setTrace(dim.id)}
                onPointerLeave={(event) => {
                  if (!event.currentTarget.querySelector(":focus-visible")) setTrace(null);
                }}
                onFocus={() => setTrace(dim.id)}
                onBlur={(event) => {
                  if (
                    !event.currentTarget.contains(event.relatedTarget) &&
                    !event.currentTarget.matches(":hover")
                  ) {
                    setTrace(null);
                  }
                }}
              >
                <h3>
                  <button
                    type="button"
                    aria-expanded={on}
                    aria-controls={`dna-dim-${dim.id}`}
                    onClick={() => setOpenDim(on ? null : dim.id)}
                  >
                    <DimGlyph id={dim.id} p={glyph} />
                    <span>
                      {dim.zh}
                      <small>{dim.en}</small>
                    </span>
                    <b>{summaryFor(dim.id)}</b>
                  </button>
                </h3>
                {on && (
                  <div className="dim__body" id={`dna-dim-${dim.id}`}>
                    {dim.id === "color" && (
                      <>
                        <fieldset className="chips dna__swatches" aria-label="主色锚点">
                          {paletteHex.slice(0, 12).map((hex, index) => {
                            const raw = paletteOklch[index] ?? hex;
                            const active =
                              (swatchOverrides?.primary ?? paletteOklch[0] ?? "").toLowerCase() ===
                              raw.toLowerCase();
                            return (
                              <button
                                key={`${raw}:${hex}`}
                                type="button"
                                aria-label={`使用主色 ${hex}`}
                                aria-pressed={active}
                                disabled={!canPersistTaste}
                                className={cx("chip", active && "is-on")}
                                onClick={() =>
                                  void applyPatch({
                                    swatchOverrides: { ...swatchOverrides, primary: raw },
                                  })
                                }
                              >
                                {index === 0 ? "主色" : hex.replace("#", "")}
                              </button>
                            );
                          })}
                        </fieldset>
                        <div className="ratios">
                          <Ratio label="正文对底色" a={bodyInkHex} b={canvasHex} />
                          <Ratio label="强调按钮文字" a={activeAccentFgHex} b={activePrimaryHex} />
                        </div>
                      </>
                    )}
                    {dim.id === "surface" && (
                      <>
                        <fieldset className="chips" aria-label="纸面色温">
                          {WARMTH_OPTIONS.map(([value, label]) => (
                            <button
                              key={value}
                              type="button"
                              aria-pressed={neutralWarmth === value}
                              className={cx("chip", neutralWarmth === value && "is-on")}
                              disabled={!canPersistTaste}
                              onClick={() => void applyPatch({ neutralWarmth: value })}
                            >
                              {label}
                            </button>
                          ))}
                        </fieldset>
                        <p className="dims__note">
                          色温只改中性色，不改变主色；当前底色明度{" "}
                          {tokenValue(tokens, "color", "bg.canvas", "—")}
                        </p>
                      </>
                    )}
                    {dim.id === "radius" && (
                      <>
                        <fieldset className="chips" aria-label="圆角气质">
                          {RADIUS_OPTIONS.map((option) => (
                            <button
                              key={option.value}
                              type="button"
                              aria-pressed={radiusScale === option.value}
                              className={cx("chip", radiusScale === option.value && "is-on")}
                              disabled={!canPersistTaste}
                              onClick={() => void applyPatch({ radiusScale: option.value })}
                            >
                              {option.label}
                            </button>
                          ))}
                        </fieldset>
                        <p className="dims__note">
                          圆角 {tokenValue(tokens, "radius", "sm", "—")} /{" "}
                          {tokenValue(tokens, "radius", "md", "—")} /{" "}
                          {tokenValue(tokens, "radius", "lg", "—")}
                        </p>
                      </>
                    )}
                    {dim.id === "space" && (
                      <>
                        <fieldset className="chips" aria-label="留白间距">
                          {SPACING_OPTIONS.map(([value, label]) => (
                            <button
                              key={value}
                              type="button"
                              aria-pressed={spacingScale === value}
                              className={cx("chip", spacingScale === value && "is-on")}
                              disabled={!canPersistTaste}
                              onClick={() => void applyPatch({ spacingScale: value })}
                            >
                              {label}
                            </button>
                          ))}
                        </fieldset>
                        <p className="dims__note">
                          间距 {tokenValue(tokens, "spacing", "xs", "—")} /{" "}
                          {tokenValue(tokens, "spacing", "sm", "—")} /{" "}
                          {tokenValue(tokens, "spacing", "md", "—")}
                        </p>
                      </>
                    )}
                    {dim.id === "elev" && (
                      <>
                        <fieldset className="chips" aria-label="表面层级">
                          {ELEVATION_OPTIONS.map(([value, label]) => (
                            <button
                              key={value}
                              type="button"
                              aria-pressed={elevationScale === value}
                              className={cx("chip", elevationScale === value && "is-on")}
                              disabled={!canPersistTaste}
                              onClick={() => void applyPatch({ elevationScale: value })}
                            >
                              {label}
                            </button>
                          ))}
                        </fieldset>
                        <p className="dims__note">
                          卡片阴影：{tokenValue(tokens, "elevation", "card", "none")}
                        </p>
                      </>
                    )}
                    {dim.id === "border" && (
                      <div className="dim__rows">
                        <p>
                          <span>线宽</span>
                          <b>{tokenValue(tokens, "border", "hairline", "—")}</b>
                        </p>
                        <p>
                          <span>分割线</span>
                          <b>{tokenValue(tokens, "border", "divider", "—")}</b>
                        </p>
                        <p>
                          <span>强调边框</span>
                          <b>{tokenValue(tokens, "border", "strong", "—")}</b>
                        </p>
                      </div>
                    )}
                    {dim.id === "type" && (
                      <div className="dim__rows">
                        <p>
                          <span>标题</span>
                          <b>{tokenValue(tokens, "typography", "display", "—")}</b>
                        </p>
                        <p>
                          <span>正文</span>
                          <b>{tokenValue(tokens, "typography", "body", "—")}</b>
                        </p>
                        <p>
                          <span>等宽</span>
                          <b>{tokenValue(tokens, "typography", "mono", "—")}</b>
                        </p>
                      </div>
                    )}
                    {dim.id === "motion" && (
                      <>
                        <EasePreview
                          ease={parseEase(
                            tokenValue(tokens, "motion", "ease", "cubic-bezier(0.16, 1, 0.3, 1)"),
                          )}
                          duration={parseMs(tokenValue(tokens, "motion", "base", "160ms"), 160)}
                        />
                        <div className="dim__rows">
                          <p>
                            <span>快</span>
                            <b>{tokenValue(tokens, "motion", "fast", "—")}</b>
                          </p>
                          <p>
                            <span>基础</span>
                            <b>{tokenValue(tokens, "motion", "base", "—")}</b>
                          </p>
                          <p>
                            <span>缓动</span>
                            <b>{tokenValue(tokens, "motion", "ease", "—")}</b>
                          </p>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </div>
        <footer className="take__foot">
          <Button kind="primary" size="l" icon="copy" onClick={() => void copyDesignMd()}>
            复制 DESIGN.md
          </Button>
          <Segmented
            label="交给谁用"
            value={target}
            options={TARGET_OPTIONS}
            onChange={setTarget}
          />
          <p>{TARGET_USAGE[target]}</p>
          {hasPendingProposal && onOpenProposalDiff && (
            <Button size="s" icon="reset" onClick={onOpenProposalDiff}>
              查看 AI 建议
            </Button>
          )}
          {!hasPendingProposal && !isDemoTaste && activeTaste && onTriggerDistillation && (
            <Button
              size="s"
              icon="dna"
              disabled={distillingBusy || !canDistill || !canPersistTaste}
              onClick={() => void onTriggerDistillation(activeTaste, evidenceIds)}
            >
              {distillingBusy ? "AI 归纳中…" : "AI 深度归纳"}
            </Button>
          )}
        </footer>
      </aside>
    </div>
  );
}
