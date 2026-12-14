import type { DesignTokensDtcg } from "@bower/shared";
import { ArrowUpRight, Search, Sparkles, TrendingUp } from "lucide-react";
import * as React from "react";
import { tokensToTasteSpecimenVars } from "@/lib/taste-helpers";
import { cn } from "@/lib/utils";

export interface LiveSpecimenSuiteProps {
  tokens: DesignTokensDtcg;
  reviewBg?: "light" | "dark";
  layout?: "compact" | "showcase";
  className?: string;
}

const SPECIMEN_CARD_STYLE: React.CSSProperties = {
  backgroundColor: "var(--taste-card-bg)",
  color: "var(--taste-ink)",
  border: "1px solid var(--taste-border)",
  borderRadius: "var(--taste-r-lg)",
  padding: "var(--taste-pad)",
  boxShadow: "var(--taste-shadow)",
  transition:
    "background-color 160ms ease, color 160ms ease, border-color 160ms ease, border-radius 160ms ease",
};

const ActionBarSpecimen = React.memo(function ActionBarSpecimen() {
  const [query, setQuery] = React.useState("");

  return (
    <div style={SPECIMEN_CARD_STYLE} className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span
          className="text-[11px] font-semibold tracking-wider uppercase"
          style={{ color: "var(--taste-ink-2)" }}
        >
          01 · 操作栏
        </span>
        <div className="flex items-center gap-1.5">
          {["克制层级", "高可读"].map((badge) => (
            <span
              key={badge}
              style={{
                borderRadius: "var(--taste-r-sm)",
                border: "1px solid var(--taste-border)",
                color: "var(--taste-accent-text)",
                padding: "2px 8px",
              }}
              className="text-[11px] font-semibold whitespace-nowrap"
            >
              {badge}
            </span>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div
          style={{
            borderRadius: "var(--taste-r-md)",
            border: "1px solid var(--taste-border-strong)",
            backgroundColor: "var(--taste-bg)",
            padding: "0 10px",
          }}
          className="flex h-8 min-w-[150px] flex-1 items-center gap-2"
        >
          <Search className="size-3.5 shrink-0" style={{ color: "var(--taste-ink-2)" }} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索组件或样式…"
            aria-label="示例输入过滤"
            style={{ color: "var(--taste-ink)" }}
            className="w-full bg-transparent text-[12.5px] outline-none placeholder:opacity-60"
          />
        </div>

        <button
          type="button"
          style={{
            borderRadius: "var(--taste-r-md)",
            backgroundColor: "var(--taste-accent)",
            color: "var(--taste-accent-fg)",
            padding: "0 14px",
          }}
          className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 text-[12.5px] font-semibold whitespace-nowrap transition-opacity duration-150 hover:opacity-90"
        >
          <Sparkles className="size-3.5" />
          <span>立即采用</span>
        </button>
      </div>
    </div>
  );
});

const EditorialFeatureCardSpecimen = React.memo(function EditorialFeatureCardSpecimen({
  tokens,
}: {
  tokens: DesignTokensDtcg;
}) {
  const radiusLabel =
    tokens.radiusScale === "sharp"
      ? "锐利"
      : tokens.radiusScale === "restrained"
        ? "克制"
        : tokens.radiusScale === "soft"
          ? "柔和"
          : "圆润";
  const spacingLabel =
    tokens.spacingScale === "compact" ? "紧凑" : tokens.spacingScale === "airy" ? "呼吸" : "均衡";

  return (
    <article style={SPECIMEN_CARD_STYLE} className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span
          className="text-[11px] font-semibold tracking-wider uppercase"
          style={{ color: "var(--taste-accent-text)" }}
        >
          02 · 编辑特性卡
        </span>
        <span
          style={{
            borderRadius: "var(--taste-r-sm)",
            backgroundColor: "var(--taste-bg)",
            border: "1px solid var(--taste-border)",
            color: "var(--taste-ink-2)",
          }}
          className="px-2 py-0.5 text-[11px] font-medium"
        >
          {radiusLabel} · {spacingLabel}
        </span>
      </div>

      <div>
        <h4
          style={{ color: "var(--taste-ink)" }}
          className="text-[16px] font-semibold leading-snug"
        >
          安静留白与清晰主次节奏
        </h4>
        <p style={{ color: "var(--taste-ink-2)" }} className="mt-1.5 text-[12.5px] leading-relaxed">
          主色按钮保持提取原色不失真，正文与链接文字自动保障高可读对比度。
        </p>
      </div>

      <div
        className="flex items-center justify-between border-t pt-2.5"
        style={{ borderColor: "var(--taste-border)" }}
      >
        <span
          style={{ color: "var(--taste-accent-text)" }}
          className="inline-flex items-center gap-1 text-[12px] font-medium"
        >
          <span>阅读设计规范</span>
          <ArrowUpRight className="size-3.5" />
        </span>
        <span
          style={{
            borderRadius: "var(--taste-r-sm)",
            backgroundColor: "var(--taste-bg)",
            color: "var(--taste-ink-2)",
          }}
          className="px-2 py-0.5 text-[11px]"
        >
          {tokens.neutralWarmth === "warm"
            ? "暖纸底"
            : tokens.neutralWarmth === "cool"
              ? "冷灰底"
              : "纯白底"}
        </span>
      </div>
    </article>
  );
});

const MetricSurfaceCardSpecimen = React.memo(function MetricSurfaceCardSpecimen() {
  return (
    <div style={SPECIMEN_CARD_STYLE} className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span
          className="text-[11px] font-semibold tracking-wider uppercase"
          style={{ color: "var(--taste-ink-2)" }}
        >
          03 · 指标概览卡
        </span>
        <span
          style={{
            borderRadius: "var(--taste-r-pill)",
            backgroundColor: "var(--taste-bg)",
            border: "1px solid var(--taste-border)",
            color: "var(--taste-accent-text)",
          }}
          className="inline-flex items-center gap-1 px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums"
        >
          <TrendingUp className="size-3" />
          +4 本周
        </span>
      </div>

      <div className="flex items-end justify-between gap-4">
        <div>
          <div
            style={{ color: "var(--taste-ink)" }}
            className="text-[24px] font-semibold leading-none tracking-tight tabular-nums"
          >
            99.4%
          </div>
          <div style={{ color: "var(--taste-ink-2)" }} className="mt-1.5 text-[12px]">
            界面元素对比度达标率
          </div>
        </div>

        <svg viewBox="0 0 112 36" className="h-9 w-28 shrink-0 overflow-visible" aria-hidden="true">
          <path
            d="M 2 28 L 22 22 L 42 25 L 62 14 L 82 16 L 108 5"
            fill="none"
            stroke="var(--taste-accent)"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="108" cy="5" r="3.5" fill="var(--taste-accent)" />
        </svg>
      </div>
    </div>
  );
});

export const LiveSpecimenSuite = React.memo(function LiveSpecimenSuite({
  tokens,
  reviewBg = "light",
  layout = "compact",
  className,
}: LiveSpecimenSuiteProps) {
  const tasteVars = React.useMemo(
    () => tokensToTasteSpecimenVars(tokens, reviewBg) as React.CSSProperties,
    [reviewBg, tokens],
  );

  return (
    <div
      style={{
        ...tasteVars,
        backgroundColor: "var(--taste-bg)",
        backgroundImage: "var(--bower-host-specimen-dots)",
        backgroundSize: "14px 14px",
        borderRadius: "var(--bower-host-card-radius)",
        border: "1px solid var(--bower-host-border-strong)",
        padding: "var(--taste-pad)",
      }}
      className={cn("transition-[background-color] duration-150", className)}
    >
      <div
        className={cn("grid", layout === "showcase" ? "lg:grid-cols-2" : "grid-cols-1")}
        style={{ gap: "var(--taste-gap)" }}
      >
        <div className={layout === "showcase" ? "lg:col-span-2" : undefined}>
          <ActionBarSpecimen />
        </div>
        <EditorialFeatureCardSpecimen tokens={tokens} />
        <MetricSurfaceCardSpecimen />
      </div>
    </div>
  );
});
