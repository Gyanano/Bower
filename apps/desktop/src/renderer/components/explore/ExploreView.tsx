import { ArrowLeft, ArrowRight, ArrowUpRight, Layers, Sparkles } from "lucide-react";
import * as React from "react";
import { EffectInstance } from "@/components/effects/EffectInstance";
import { BN_FONT, BN_MONO, BN_TOKENS } from "@/components/effects/tokens";
import {
  EFFECT_CATEGORIES,
  type EffectCategory,
  type EffectRegistryEntry,
  fetchCommunityEffects,
  SEED_EFFECTS,
} from "@/lib/effect-registry";
import { cn } from "@/lib/utils";

type CategoryFilter = "全部" | EffectCategory;
type SortMode = "popular" | "latest";

export interface ExploreViewProps {
  onOpenEffect: (effectId: string) => void;
  /** Optional host-provided effect collection (for example a cloud-synced pack). */
  effects?: readonly EffectRegistryEntry[] | null;
  className?: string;
}

const FILTERS: readonly CategoryFilter[] = ["全部", ...EFFECT_CATEGORIES];

function sortEffects(effects: readonly EffectRegistryEntry[], sort: SortMode) {
  return [...effects].sort((a, b) => {
    if (sort === "popular") return b.usageCount - a.usageCount || a.featuredOrder - b.featuredOrder;
    return b.featuredOrder - a.featuredOrder || b.usageCount - a.usageCount;
  });
}

export function ExploreView({ onOpenEffect, effects, className }: ExploreViewProps) {
  const [community, setCommunity] = React.useState<readonly EffectRegistryEntry[] | null>(null);
  const [syncSource, setSyncSource] = React.useState<"seed" | "cloud">("seed");
  const [heroIndex, setHeroIndex] = React.useState(0);
  const [category, setCategory] = React.useState<CategoryFilter>("全部");
  const [sortMode, setSortMode] = React.useState<SortMode>("popular");

  React.useEffect(() => {
    if (effects && effects.length > 0) {
      setSyncSource(effects.some((item) => item.source === "cloud") ? "cloud" : "seed");
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    void fetchCommunityEffects({ signal: controller.signal }).then((result) => {
      if (cancelled) return;
      setSyncSource(result.source);
      if (result.source === "cloud") {
        setCommunity(result.effects);
      }
    });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [effects]);

  const catalog = React.useMemo<readonly EffectRegistryEntry[]>(() => {
    if (effects && effects.length > 0) return effects;
    return community && community.length > 0 ? community : SEED_EFFECTS;
  }, [community, effects]);

  const featured = React.useMemo(
    () => [...catalog].sort((a, b) => a.featuredOrder - b.featuredOrder),
    [catalog],
  );

  React.useEffect(() => {
    if (featured.length > 0 && heroIndex >= featured.length) {
      setHeroIndex(0);
    }
  }, [featured.length, heroIndex]);

  const activeHero = featured.length > 0 ? featured[heroIndex % featured.length] : null;

  const visibleEffects = React.useMemo(() => {
    const filtered =
      category === "全部" ? catalog : catalog.filter((effect) => effect.category === category);
    return sortEffects(filtered, sortMode);
  }, [catalog, category, sortMode]);

  const stepHero = (delta: number) => {
    if (featured.length === 0) return;
    setHeroIndex((current) => (current + delta + featured.length) % featured.length);
  };

  return (
    <div
      className={cn("flex min-h-0 flex-col", className)}
      style={{
        background: BN_TOKENS.bg,
        color: BN_TOKENS.ink,
        fontFamily: BN_FONT,
        padding: "26px 4.5vw 40px",
        overflowY: "auto",
      }}
      data-testid="explore-view"
    >
      {activeHero && (
        // biome-ignore lint/a11y/useSemanticElements: hero contains nested carousel buttons, so a clickable region keeps valid markup
        <div
          role="button"
          tabIndex={0}
          aria-label={`进入调参：${activeHero.title}`}
          onClick={() => onOpenEffect(activeHero.id)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onOpenEffect(activeHero.id);
            }
          }}
          className="relative isolate grid min-h-[clamp(236px,30vh,320px)] cursor-pointer items-center overflow-hidden rounded-[16px]"
          style={{
            boxShadow: `inset 0 0 0 1px ${BN_TOKENS.line}`,
            background: "#0D0D11",
            color: "#ECECEF",
            paddingLeft: "3.4vw",
          }}
        >
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0">
            <EffectInstance
              effectId={activeHero.id}
              mode="gallery"
              ambient
              className="h-full w-full"
            />
          </div>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-[1]"
            style={{
              background:
                "linear-gradient(90deg, #0D0D11 0%, #0D0D11 28%, rgba(13,13,17,0.72) 48%, rgba(13,13,17,0.14) 72%, transparent 100%)",
            }}
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-[2]"
            style={{
              background:
                "radial-gradient(ellipse 52% 115% at 24% 12%, rgba(226,232,240,0.07), transparent 68%)",
            }}
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-[2]"
            style={{
              backgroundImage: "radial-gradient(rgba(226,232,240,0.13) 0.7px, transparent 0.9px)",
              backgroundSize: "17px 17px",
              opacity: 0.3,
              maskImage: "linear-gradient(90deg, black 0%, transparent 62%)",
              WebkitMaskImage: "linear-gradient(90deg, black 0%, transparent 62%)",
            }}
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-[2]"
            style={{
              background:
                "radial-gradient(ellipse 52% 145% at 78% 50%, rgba(148,185,255,0.10), transparent 72%)",
            }}
          />

          <div className="relative z-10 max-w-[56%] pb-8 pt-7">
            <div
              className="inline-flex items-center gap-2 rounded-full border border-white/[0.08] bg-white/[0.04] px-2.5 py-1 text-[11px] tracking-[0.08em]"
              style={{ color: BN_TOKENS.accent }}
            >
              <Sparkles className="size-3.5" aria-hidden="true" />
              <span>编辑精选</span>
              <span style={{ color: BN_TOKENS.dim, fontFamily: "ui-monospace, Menlo, monospace" }}>
                {String(heroIndex + 1).padStart(2, "0")} /{" "}
                {String(featured.length).padStart(2, "0")}
              </span>
            </div>
            <h1
              className="m-0 my-3.5 font-semibold"
              style={{
                fontSize: "clamp(30px, 3vw, 51px)",
                letterSpacing: "0.02em",
                lineHeight: 1.25,
              }}
            >
              {activeHero.title}
            </h1>
            <p
              className="m-0 mb-5 max-w-[420px] text-[13px]"
              style={{ color: BN_TOKENS.dim, lineHeight: 1.7 }}
            >
              {activeHero.description}
            </p>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onOpenEffect(activeHero.id);
              }}
              className="inline-flex h-[38px] cursor-pointer items-center gap-2 rounded-[8px] px-4 text-[13px] font-semibold transition-[filter,transform] duration-150 hover:brightness-[1.04] active:translate-y-[0.5px]"
              style={{
                background: BN_TOKENS.ctaBg,
                color: BN_TOKENS.ctaInk,
                border: 0,
                boxShadow: "inset 0 1px 0 rgba(255,255,255,0.9)",
              }}
            >
              进入调参
              <ArrowUpRight className="size-4" aria-hidden="true" />
            </button>
          </div>

          <div className="absolute bottom-5 right-6 z-10 flex items-center gap-2">
            <button
              type="button"
              aria-label="上一个精选"
              onClick={(event) => {
                event.stopPropagation();
                stepHero(-1);
              }}
              className="inline-flex size-[30px] cursor-pointer items-center justify-center rounded-full border-0"
              style={{
                background: BN_TOKENS.bar,
                color: BN_TOKENS.ink,
                boxShadow: `inset 0 0 0 1px ${BN_TOKENS.line}`,
              }}
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="下一个精选"
              onClick={(event) => {
                event.stopPropagation();
                stepHero(1);
              }}
              className="inline-flex size-[30px] cursor-pointer items-center justify-center rounded-full border-0"
              style={{
                background: BN_TOKENS.bar,
                color: BN_TOKENS.ink,
                boxShadow: `inset 0 0 0 1px ${BN_TOKENS.line}`,
              }}
            >
              <ArrowRight className="size-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      <div
        className="flex min-h-[72px] flex-wrap items-center gap-1.5"
        style={{ color: BN_TOKENS.dim }}
        role="toolbar"
        aria-label="特效筛选与排序"
      >
        {FILTERS.map((filter) => {
          const active = category === filter;
          return (
            <button
              key={filter}
              type="button"
              aria-pressed={active}
              onClick={() => setCategory(filter)}
              className="inline-flex h-8 cursor-pointer items-center rounded-full border-0 px-4 text-[13px] font-medium"
              style={{
                background: active ? BN_TOKENS.hi : "transparent",
                color: active ? BN_TOKENS.ink : BN_TOKENS.dim,
              }}
            >
              {filter}
            </button>
          );
        })}

        <div className="ml-auto flex items-center gap-3">
          <span className="text-[12px]" style={{ color: BN_TOKENS.dim }}>
            {syncSource === "cloud"
              ? `云端社区 · 已同步 ${catalog.length} 枚`
              : `本地精选 · ${catalog.length} 枚旗舰特效`}
          </span>
          <button
            type="button"
            onClick={() => setSortMode((current) => (current === "popular" ? "latest" : "popular"))}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[8px] border-0 px-3 text-[13px] font-medium"
            style={{ color: BN_TOKENS.ink }}
            aria-label="切换排序方式"
          >
            <Layers className="size-4" aria-hidden="true" />
            {sortMode === "popular" ? "热门优先" : "最新发布"}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-x-5 gap-y-7 lg:grid-cols-3 xl:grid-cols-4">
        {visibleEffects.map((effect) => {
          const stageKind = effect.id === "studio-light-beam" ? "ambient" : "component";
          const stageBackground = stageKind === "ambient" ? "#09090b" : "#0e0e11";
          return (
            <button
              key={effect.id}
              type="button"
              onClick={() => onOpenEffect(effect.id)}
              className="group block cursor-pointer border-0 bg-transparent p-0 text-left"
              style={{ color: BN_TOKENS.ink }}
              aria-label={`进入调参：${effect.title}`}
              data-effect-card={effect.id}
              data-stage-kind={stageKind}
            >
              <div
                className="relative isolate aspect-[1.82] overflow-hidden rounded-[11px]"
                data-stage-kind={stageKind}
                data-testid={`explore-card-stage-${effect.id}`}
                data-full-bleed={stageKind === "ambient" ? "true" : undefined}
                style={{
                  background: stageBackground,
                  border: "1px solid rgba(255,255,255,0.09)",
                  boxShadow: "inset 0 1px 0 rgba(255,255,255,0.06)",
                }}
              >
                <EffectInstance effectId={effect.id} mode="gallery" className="absolute inset-0" />
                <span
                  className="pointer-events-none absolute bottom-2.5 right-2.5 inline-flex translate-y-1 items-center gap-1 rounded-[7px] px-3 py-1.5 text-[12px] font-semibold opacity-0 transition-[opacity,transform] duration-150 group-hover:translate-y-0 group-hover:opacity-100 group-focus-visible:translate-y-0 group-focus-visible:opacity-100"
                  style={{
                    background: BN_TOKENS.ctaBg,
                    color: BN_TOKENS.ctaInk,
                    boxShadow: "inset 0 1px 0 rgba(255,255,255,0.9)",
                  }}
                >
                  进入调参
                  <ArrowUpRight className="size-3.5" aria-hidden="true" />
                </span>
              </div>

              <h3 className="m-0 mt-3 flex items-center gap-2 text-[15px] font-semibold">
                <span className="truncate">{effect.title}</span>
                <small
                  className="ml-auto shrink-0 text-[12px] font-normal"
                  style={{ color: BN_TOKENS.dim, fontFamily: BN_MONO }}
                >
                  {effect.category} · {effect.controls.length} 参数
                </small>
              </h3>

              <div
                className="mt-2 flex items-center gap-2 text-[12px]"
                style={{ color: BN_TOKENS.dim }}
              >
                <span
                  className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-full text-[10px] font-semibold"
                  style={{ background: effect.accentHex, color: "#101010" }}
                  aria-hidden="true"
                >
                  {effect.author.slice(0, 1)}
                </span>
                <span className="truncate">{effect.author}</span>
                <span className="ml-auto inline-flex shrink-0 items-center gap-1">
                  <Layers className="size-3.5" aria-hidden="true" />
                  {effect.usageCount.toLocaleString("en-US")} 次使用
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {visibleEffects.length === 0 && (
        <div
          className="mt-6 rounded-[12px] p-6 text-center text-[13px]"
          style={{ color: BN_TOKENS.dim, boxShadow: `inset 0 0 0 1px ${BN_TOKENS.line}` }}
        >
          这个分类暂时没有可调节的特效，换一个分类看看。
        </div>
      )}
    </div>
  );
}

export default ExploreView;
