import type { DesignTokensDtcg } from "@bower/shared";
import { ArrowUpRight, Search, Sparkles, TrendingUp } from "lucide-react";
import * as React from "react";
import { tokensToScopedCssVars } from "@/lib/taste-helpers";
import { cn } from "@/lib/utils";

export interface LiveSpecimenSuiteProps {
  tokens: DesignTokensDtcg;
  layout?: "compact" | "showcase";
  className?: string;
}

function getSurfaceStyle(tokens: DesignTokensDtcg): React.CSSProperties {
  const isGlass = tokens.elevationScale === "glass";
  return {
    backgroundColor: "var(--bower-color-bg-surface)",
    color: "var(--bower-color-text-primary)",
    borderRadius: "var(--bower-radius-lg)",
    border: isGlass
      ? "var(--bower-elevation-surface, 1px solid var(--bower-color-border-subtle))"
      : "1px solid var(--bower-color-border-subtle)",
    boxShadow: tokens.elevationScale === "flat" ? "none" : "var(--bower-elevation-card)",
    backdropFilter: isGlass ? "var(--bower-elevation-backdrop)" : undefined,
    WebkitBackdropFilter: isGlass ? "var(--bower-elevation-backdrop)" : undefined,
    padding: "var(--bower-spacing-md)",
    transition: "all var(--bower-motion-base, 160ms) var(--bower-motion-ease, ease)",
  };
}

export function ActionBarSpecimen({ tokens }: { tokens: DesignTokensDtcg }) {
  const [query, setQuery] = React.useState("");
  const surfaceStyle = getSurfaceStyle(tokens);

  return (
    <div style={surfaceStyle} className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span
          className="text-[11px] font-semibold uppercase tracking-wider"
          style={{ color: "var(--bower-color-text-secondary)" }}
        >
          01 · Action Bar
        </span>
        <div className="flex items-center gap-1.5">
          {["OKLCH", "AA Guard"].map((badge) => (
            <span
              key={badge}
              style={{
                borderRadius: "var(--bower-radius-pill)",
                border: "1px solid var(--bower-color-border-subtle)",
                backgroundColor: "var(--bower-color-bg-elevated)",
                color: "var(--bower-color-text-secondary)",
                padding: "2px 8px",
              }}
              className="font-mono text-[10.5px] font-medium"
            >
              {badge}
            </span>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div
          style={{
            borderRadius: "var(--bower-radius-md)",
            border: "1px solid var(--bower-color-border-strong)",
            backgroundColor: "var(--bower-color-bg-canvas)",
            padding: "0 var(--bower-spacing-sm)",
          }}
          className="flex h-9 min-w-[160px] flex-1 items-center gap-2"
        >
          <Search
            className="size-3.5 shrink-0"
            style={{ color: "var(--bower-color-text-secondary)" }}
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="过滤令牌或灵感…"
            aria-label="Specimen filter input"
            style={{ color: "var(--bower-color-text-primary)" }}
            className="w-full bg-transparent text-[12.5px] outline-none placeholder:opacity-60"
          />
        </div>

        <button
          type="button"
          style={{
            borderRadius: "var(--bower-radius-md)",
            backgroundColor: "var(--bower-color-accent-primary)",
            color: "var(--bower-color-accent-fg)",
            padding: "0 var(--bower-spacing-md)",
          }}
          className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 text-[12.5px] font-semibold transition-opacity hover:opacity-90"
        >
          <Sparkles className="size-3.5" />
          <span>Primary CTA</span>
        </button>
      </div>
    </div>
  );
}

export function EditorialFeatureCardSpecimen({ tokens }: { tokens: DesignTokensDtcg }) {
  const surfaceStyle = getSurfaceStyle(tokens);

  return (
    <article style={surfaceStyle} className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span
          className="font-mono text-[10.5px] font-semibold uppercase tracking-wider"
          style={{ color: "var(--bower-color-accent-text)" }}
        >
          02 · Editorial Feature Card
        </span>
        <span
          style={{
            borderRadius: "var(--bower-radius-pill)",
            backgroundColor: "var(--bower-color-bg-canvas)",
            border: "1px solid var(--bower-color-border-subtle)",
            color: "var(--bower-color-text-secondary)",
          }}
          className="px-2 py-0.5 font-mono text-[10px]"
        >
          {tokens.radiusScale} · {tokens.spacingScale}
        </span>
      </div>

      <div>
        <h4
          style={{ color: "var(--bower-color-text-primary)" }}
          className="text-[16px] font-semibold tracking-tight"
        >
          克制秩序与可验证的对比度护栏
        </h4>
        <p
          style={{ color: "var(--bower-color-text-secondary)" }}
          className="mt-1.5 text-[12.5px] leading-relaxed"
        >
          主色按钮保持提取或钦定色值不失真，正文与链接色自动对齐 WCAG AA 4.5:1 可读性基线。
        </p>
      </div>

      <div
        className="flex items-center justify-between border-t pt-2.5"
        style={{ borderColor: "var(--bower-color-border-subtle)" }}
      >
        <span
          style={{ color: "var(--bower-color-accent-text)" }}
          className="inline-flex items-center gap-1 text-[12px] font-medium"
        >
          <span>阅读 DESIGN.md 规范</span>
          <ArrowUpRight className="size-3.5" />
        </span>
        <span
          style={{
            borderRadius: "var(--bower-radius-sm)",
            backgroundColor: "var(--bower-color-bg-canvas)",
            color: "var(--bower-color-text-secondary)",
          }}
          className="px-2 py-0.5 font-mono text-[10.5px]"
        >
          {tokens.neutralWarmth}
        </span>
      </div>
    </article>
  );
}

export function MetricSurfaceCardSpecimen({ tokens }: { tokens: DesignTokensDtcg }) {
  const surfaceStyle = getSurfaceStyle(tokens);

  return (
    <div style={surfaceStyle} className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span
          className="text-[11px] font-semibold uppercase tracking-wider"
          style={{ color: "var(--bower-color-text-secondary)" }}
        >
          03 · Stat / Metric Surface Card
        </span>
        <span
          style={{
            borderRadius: "var(--bower-radius-pill)",
            backgroundColor: "var(--bower-color-bg-canvas)",
            border: "1px solid var(--bower-color-border-subtle)",
            color: "var(--bower-color-accent-text)",
          }}
          className="inline-flex items-center gap-1 px-2 py-0.5 font-mono text-[10.5px] font-semibold"
        >
          <TrendingUp className="size-3" />
          +18.4%
        </span>
      </div>

      <div className="flex items-end justify-between gap-4">
        <div>
          <div
            style={{ color: "var(--bower-color-text-primary)" }}
            className="text-[26px] font-semibold leading-none tracking-tight tabular-nums"
          >
            99.4%
          </div>
          <div
            style={{ color: "var(--bower-color-text-secondary)" }}
            className="mt-1.5 text-[11.5px]"
          >
            OKLCH Token Contrast Pass Rate
          </div>
        </div>

        <svg viewBox="0 0 112 36" className="h-9 w-28 shrink-0 overflow-visible" aria-hidden="true">
          <path
            d="M 2 28 L 22 22 L 42 25 L 62 14 L 82 16 L 108 5"
            fill="none"
            stroke="var(--bower-color-accent-primary)"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="108" cy="5" r="3.5" fill="var(--bower-color-accent-primary)" />
        </svg>
      </div>
    </div>
  );
}

export function LiveSpecimenSuite({
  tokens,
  layout = "compact",
  className,
}: LiveSpecimenSuiteProps) {
  const scopedVars = React.useMemo(
    () => tokensToScopedCssVars(tokens) as React.CSSProperties,
    [tokens],
  );

  return (
    <div
      style={{
        ...scopedVars,
        backgroundColor: "var(--bower-color-bg-canvas)",
        borderRadius: "var(--bower-radius-lg)",
        border: "1px solid var(--bower-color-border-subtle)",
        padding: "var(--bower-spacing-md)",
      }}
      className={cn("transition-colors duration-200", className)}
    >
      <div className={cn("grid gap-3", layout === "showcase" ? "lg:grid-cols-2" : "grid-cols-1")}>
        <div className={layout === "showcase" ? "lg:col-span-2" : undefined}>
          <ActionBarSpecimen tokens={tokens} />
        </div>
        <EditorialFeatureCardSpecimen tokens={tokens} />
        <MetricSurfaceCardSpecimen tokens={tokens} />
      </div>
    </div>
  );
}
