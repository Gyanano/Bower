import * as React from "react";
import { FableEffectInstance } from "@/components/effects/fable/FableEffectInstance";
import {
  applyFableParamsToSource,
  buildFableAiPrompt,
  extractFableSignature,
  fableParamLinePattern,
} from "@/components/effects/fable/fable-effect-copy";
import { FableQuotaDialog } from "@/components/fable/FableQuotaDialog";
import { cx } from "@/components/fable/fable-color";
import {
  FABLE_EFFECT_CATEGORIES,
  FABLE_EFFECTS,
  type FableEffect,
  type FableEffectCategory,
  type FableEffectParams,
  mergeFableParams,
  resolveFableEffectHint,
} from "@/components/fable/fable-effects";
import { fuzzyMatchFields } from "@/components/fable/fable-fuzzy";
import {
  Button,
  Icon,
  IconButton,
  ParamRow,
  Scale,
  Segmented,
  useSize,
} from "@/components/fable/fable-ui";
import {
  type LoadMySubmissions,
  MySubmissions,
  useMySubmissions,
} from "@/components/fable/MySubmissions";
import type { CopyRequestInput, QuotaState } from "@/lib/quota-state";
import { describeQuotaWallet } from "@/lib/quota-state";

export type FableEffectsTone = "success" | "error" | "info";

export interface FableEffectsPageProps {
  quotaState: QuotaState;
  loadMySubmissions?: LoadMySubmissions;
  openEffectId: string | null;
  onOpenEffectChange: (id: string | null) => void;
  onRequestCopy?: (input: CopyRequestInput) => void | Promise<void>;
  onToast?: (tone: FableEffectsTone, title: string, subtitle?: string) => void;
  onUpgradePro?: () => void;
  onOpenPublish?: () => void;
  onOpenLogin?: () => void;
  className?: string;
}

const CATEGORY_LABEL = new Map(FABLE_EFFECT_CATEGORIES);
export const GALLERY_BATCH_SIZE = 12;

export function nextGalleryBatchCount(current: number, total: number): number {
  return Math.min(total, current + GALLERY_BATCH_SIZE);
}

function SourceRow({
  label,
  count,
  unread,
  active,
  onClick,
}: {
  label: string;
  count?: number;
  unread?: number;
  active: boolean;
  onClick: () => void;
}): React.ReactElement {
  return (
    <button
      type="button"
      className={cx("row", active && "is-on")}
      aria-current={active || undefined}
      onClick={onClick}
    >
      <span className="row__name">{label}</span>
      {unread ? <span className="submission-unread">{unread} 未读</span> : null}
      {count !== undefined && <span className="row__count">{count}</span>}
    </button>
  );
}

function QuotaNote({
  quotaState,
  onOpenQuota,
}: {
  quotaState: QuotaState;
  onOpenQuota: () => void;
}): React.ReactElement {
  const copy = describeQuotaWallet(quotaState);
  if (quotaState.tier === "pro") {
    const creator = quotaState.bonusQuota;
    return (
      <footer className="source__foot">
        <p className="source__vault">
          <b>早鸟 Pro</b>
          <span>
            {quotaState.mode === "Pro" ? "订阅期内复制不扣次" : ""}
            {creator > 0 ? ` · 另有 ${creator} 次创作所得永久保留` : ""}
          </span>
        </p>
      </footer>
    );
  }
  return (
    <footer className="source__foot">
      <div className="quotanote">
        <p>
          <b>{copy.balance}</b>
          <span>{copy.detail}</span>
        </p>
        <button type="button" className="textbtn" onClick={onOpenQuota}>
          {copy.actionLabel ?? "怎么拿到更多次数"}
        </button>
      </div>
    </footer>
  );
}

function FableCode({
  source,
  mark,
}: {
  source: string;
  mark?: (line: string) => boolean;
}): React.ReactElement {
  let offset = 0;
  const lines = source.replace(/\n$/, "").split("\n");
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable code block is keyboard focusable for arrow scrolling
    <pre className="code" tabIndex={0}>
      {lines.map((line) => {
        const key = `line-${offset}`;
        offset += line.length + 1;
        return (
          <span key={key} className={cx("code__line", mark?.(line) && "is-marked")}>
            {highlightLine(line)}
            {"\n"}
          </span>
        );
      })}
    </pre>
  );
}

const TOKEN =
  /(\/\*[\s\S]*?\*\/|\/\/[^\n]*)|(`(?:\\.|[^`\\])*`|'(?:\\.|[^'\\\n])*'|(?<==)"[^"]*"|"(?:\\.|[^"\\\n])*")|\b(import|from|export|default|function|const|let|return|if|else|for|of|in|new|null|true|false|async|await|typeof)\b|(\b\d+(?:\.\d+)?\b)/g;

function highlightLine(line: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const match of line.matchAll(TOKEN)) {
    const at = match.index ?? 0;
    if (at > last) out.push(line.slice(last, at));
    const className = match[1] ? "k-note" : match[2] ? "k-str" : match[3] ? "k-key" : "k-num";
    out.push(
      <span key={`tok-${at}`} className={className}>
        {match[0]}
      </span>,
    );
    last = at + match[0].length;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}

const EffectCard = React.memo(function EffectCard({
  effect,
  params,
  onOpen,
}: {
  effect: FableEffect;
  params: FableEffectParams | undefined;
  onOpen: (id: string) => void;
}): React.ReactElement {
  const stage = React.useRef<HTMLDivElement>(null);
  const { w, h } = useSize(stage);
  const [visible, setVisible] = React.useState(() => typeof IntersectionObserver === "undefined");

  React.useEffect(() => {
    const el = stage.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) setVisible(entry.isIntersecting);
      },
      { threshold: 0.01 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    // biome-ignore lint/a11y/useSemanticElements: grid uses role=list and cards keep article semantics with role=listitem
    <article className="fxcard" role="listitem" data-visible={visible ? "true" : "false"}>
      <div className="fxcard__stage" ref={stage}>
        {visible && w > 0 && h > 0 && (
          <FableEffectInstance
            effectId={effect.id}
            params={params}
            width={w}
            height={h}
            mode="gallery"
            demo
          />
        )}
      </div>
      <button
        type="button"
        className="fxcard__hit"
        aria-label={`打开 ${effect.name}`}
        onClick={() => onOpen(effect.id)}
      />
      <div className="fxcard__cap">
        <b>{effect.name}</b>
        <span>{effect.by}</span>
        <em>{effect.params.length > 0 ? `${effect.params.length} 个参数` : "无参数"}</em>
      </div>
    </article>
  );
});

function Gallery({
  list,
  category,
  query,
  cardWidth,
  leftOpen,
  paramsByEffect,
  onCategory,
  onQuery,
  onZoom,
  onToggleLeft,
  onOpen,
}: {
  list: readonly FableEffect[];
  category: FableEffectCategory;
  query: string;
  cardWidth: number;
  leftOpen: boolean;
  paramsByEffect: Readonly<Record<string, FableEffectParams>>;
  onCategory: (category: FableEffectCategory) => void;
  onQuery: (query: string) => void;
  onZoom: (value: number) => void;
  onToggleLeft: () => void;
  onOpen: (id: string) => void;
}): React.ReactElement {
  const mod =
    typeof navigator !== "undefined" && /Mac/.test(navigator.platform || "") ? "⌘" : "Ctrl ";
  const title =
    category === "pick"
      ? "编辑精选"
      : category === "all"
        ? "全部特效"
        : (CATEGORY_LABEL.get(category) ?? "全部特效");
  const galleryRef = React.useRef<HTMLDivElement>(null);
  const filterKey = `${category}\u0000${query}`;
  const [lastFilterKey, setLastFilterKey] = React.useState(filterKey);
  const [visibleCount, setVisibleCount] = React.useState(GALLERY_BATCH_SIZE);
  if (lastFilterKey !== filterKey) {
    setLastFilterKey(filterKey);
    setVisibleCount(GALLERY_BATCH_SIZE);
  }
  const shown = list.slice(0, visibleCount);
  const remaining = Math.max(0, list.length - shown.length);

  const loadMore = React.useCallback(() => {
    setVisibleCount((current) =>
      nextGalleryBatchCount(Math.min(current, list.length), list.length),
    );
  }, [list.length]);

  React.useEffect(() => {
    const el = galleryRef.current;
    if (!el) return;
    el.scrollTop = 0;
    el.dataset.filterKey = filterKey;
  }, [filterKey]);

  const handleGalleryScroll = (event: React.UIEvent<HTMLDivElement>) => {
    if (remaining <= 0) return;
    const el = event.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight <= 64) loadMore();
  };

  return (
    <>
      <div className="bar">
        <IconButton
          icon="paneLeft"
          label={leftOpen ? "收起来源栏" : "展开来源栏"}
          hint={`${mod}\\`}
          onClick={onToggleLeft}
        />
        <h1 className="bar__title">{title}</h1>
        <span className="bar__count">{list.length}</span>
        <span className="bar__space" />
        <div className="bar__zoom" data-tip="卡片大小">
          <Scale
            label="卡片大小"
            min={220}
            max={440}
            step={4}
            origin={268}
            value={cardWidth}
            onChange={onZoom}
          />
        </div>
      </div>
      <div
        className="gallery"
        ref={galleryRef}
        onScroll={handleGalleryScroll}
        data-testid="fable-gallery"
      >
        {list.length > 0 ? (
          <>
            {/* biome-ignore lint/a11y/useSemanticElements: grid uses role=list so cards remain role=listitem */}
            <div
              className="gallery__grid"
              role="list"
              data-testid="fable-gallery-grid"
              data-total={list.length}
              data-loaded={shown.length}
              style={{ "--card": `${cardWidth}px` } as React.CSSProperties}
            >
              {shown.map((effect) => (
                <EffectCard
                  key={effect.id}
                  effect={effect}
                  params={paramsByEffect[effect.id]}
                  onOpen={onOpen}
                />
              ))}
            </div>
            {remaining > 0 && (
              <div className="gallery__more">
                <Button size="s" data-testid="gallery-load-more" onClick={loadMore}>
                  加载更多特效（还有 {remaining} 个）
                </Button>
              </div>
            )}
          </>
        ) : (
          <div className="empty">
            <h2>没有找到「{query}」</h2>
            <p>搜索名称、编号或分类；换个说法，或者回到全部特效。</p>
            <Button
              onClick={() => {
                onQuery("");
                onCategory("all");
              }}
            >
              看全部特效
            </Button>
          </div>
        )}
      </div>
    </>
  );
}

function EffectStage({
  effect,
  list,
  params,
  onOpen,
  onBack,
}: {
  effect: FableEffect;
  list: readonly FableEffect[];
  params: FableEffectParams | undefined;
  onOpen: (id: string) => void;
  onBack: () => void;
}): React.ReactElement {
  const stage = React.useRef<HTMLDivElement>(null);
  const { w, h } = useSize(stage);
  const index = list.findIndex((entry) => entry.id === effect.id);
  const step = (delta: number) => {
    if (list.length === 0) return;
    const nextIndex = (index + delta + list.length) % list.length;
    const next = list[nextIndex];
    if (next) onOpen(next.id);
  };
  const scale = Math.max(1, Math.min(1.8, Math.min(w / 460, h / 320)));
  return (
    <>
      <div className="bar bar--stage">
        <Button icon="left" size="s" onClick={onBack}>
          画廊
        </Button>
        <h1 className="bar__title">{effect.name}</h1>
        <span className="bar__count">{effect.by}</span>
        <span className="bar__space" />
        {index >= 0 && list.length > 1 && (
          <>
            <span className="bar__count">
              {index + 1} / {list.length}
            </span>
            <IconButton icon="left" label="上一个" onClick={() => step(-1)} />
            <IconButton icon="right" label="下一个" onClick={() => step(1)} />
          </>
        )}
      </div>
      <div className="fxstage" ref={stage}>
        {w > 0 && h > 0 && (
          <FableEffectInstance
            effectId={effect.id}
            params={params}
            width={w}
            height={h}
            scale={scale}
            mode="interactive"
            demo={false}
          />
        )}
      </div>
      <p className="fxstage__hint">{resolveFableEffectHint(effect) || "直接操作这个组件"}</p>
    </>
  );
}

function EffectTake({
  effect,
  params,
  quotaState,
  onChange,
  onReset,
  onRequestCopy,
  onToast,
}: {
  effect: FableEffect;
  params: FableEffectParams;
  quotaState: QuotaState;
  onChange: (key: string, value: number | boolean | string) => void;
  onReset: () => void;
  onRequestCopy?: (input: CopyRequestInput) => void | Promise<void>;
  onToast?: (tone: FableEffectsTone, title: string, subtitle?: string) => void;
}): React.ReactElement {
  const [tab, setTab] = React.useState<"params" | "code">("params");
  const [hot, setHot] = React.useState<string | null>(null);
  const merged = React.useMemo(() => mergeFableParams(effect, params), [effect, params]);
  const changed = effect.params.filter((param) => merged[param.key] !== param.value);
  const code = React.useMemo(
    () => applyFableParamsToSource(effect.id, effect, merged),
    [effect, merged],
  );
  const signature = React.useMemo(() => extractFableSignature(code), [code]);
  const touched = (line: string) =>
    (hot ? [hot] : changed.map((param) => param.key)).some((key) =>
      fableParamLinePattern(key).test(line),
    );
  const cost = describeQuotaWallet(quotaState).cost;

  const handleCopy = (kind: "react" | "prompt") => {
    const content = kind === "react" ? code : buildFableAiPrompt(effect, merged, code);
    if (!onRequestCopy) {
      onToast?.("error", "暂时无法复制", "请稍后重试");
      return;
    }
    void Promise.resolve(
      onRequestCopy({
        effectSlug: effect.id,
        copyKind: kind,
        content,
        paramsSnapshot: { ...merged },
      }),
    ).catch(() => {
      onToast?.("error", "复制请求失败", "当前无法连接账号服务，请稍后重试");
    });
  };

  return (
    <aside className="take" aria-label="特效参数">
      <header className="take__tabs">
        <Segmented<"params" | "code">
          label="查看"
          value={tab}
          onChange={setTab}
          options={[
            ["params", "参数"],
            ["code", "代码"],
          ]}
        />
        <span className="bar__space" />
        {changed.length > 0 && (
          <button type="button" className="textbtn" onClick={onReset}>
            还原 {changed.length} 项
          </button>
        )}
      </header>
      <div className="take__scroll">
        {tab === "params" ? (
          effect.params.length > 0 ? (
            <>
              {effect.params.map((param) => (
                <ParamRow
                  key={param.key}
                  label={param.label}
                  unit={param.unit}
                  min={param.min}
                  max={param.max}
                  step={param.step}
                  origin={param.value}
                  value={Number(merged[param.key] ?? param.value)}
                  onHover={(on) => setHot(on ? param.key : null)}
                  onChange={(value) => onChange(param.key, Math.round(value * 1000) / 1000)}
                />
              ))}
              {signature && (
                <section className="sect">
                  <h2>写进代码的值</h2>
                  <FableCode source={signature} mark={touched} />
                </section>
              )}
            </>
          ) : (
            <p className="take__hint">这个组件没有暴露参数，直接改源码或引用也行。</p>
          )
        ) : (
          <FableCode source={code} mark={touched} />
        )}
      </div>
      <footer className="take__foot">
        <Button kind="primary" size="l" icon="copy" onClick={() => handleCopy("react")}>
          复制带参 React 代码
        </Button>
        <Button size="l" onClick={() => handleCopy("prompt")}>
          复制 AI Prompt
        </Button>
        <p>{cost}</p>
      </footer>
    </aside>
  );
}

export function FableEffectsPage({
  quotaState,
  loadMySubmissions,
  openEffectId,
  onOpenEffectChange,
  onRequestCopy,
  onToast,
  onUpgradePro,
  onOpenPublish,
  onOpenLogin,
  className,
}: FableEffectsPageProps): React.ReactElement {
  const [category, setCategory] = React.useState<FableEffectCategory>("all");
  const [query, setQuery] = React.useState("");
  const [cardWidth, setCardWidth] = React.useState(268);
  const [leftOpen, setLeftOpen] = React.useState(true);
  const [quotaOpen, setQuotaOpen] = React.useState(false);
  const [paramsByEffect, setParamsByEffect] = React.useState<Record<string, FableEffectParams>>({});
  const openEffect = FABLE_EFFECTS.find((effect) => effect.id === openEffectId) ?? null;
  const submissions = useMySubmissions(
    quotaState.authenticated ? quotaState.userId : null,
    category === "mine",
    loadMySubmissions,
  );

  const list = React.useMemo(() => {
    const base = FABLE_EFFECTS.filter((effect) => {
      if (category === "all") return true;
      if (category === "pick") return effect.pick;
      return effect.cat === category;
    });
    if (!query.trim()) return base;
    return base
      .map((effect) => ({
        effect,
        score: fuzzyMatchFields(query, [effect.name, effect.id, effect.by, effect.cat]),
      }))
      .filter((entry) => Number.isFinite(entry.score))
      .sort((a, b) => a.score - b.score)
      .map((entry) => entry.effect);
  }, [category, query]);

  const goCategory = (next: FableEffectCategory) => {
    if (next === "mine" && !submissions.loading) submissions.refresh();
    if (next !== category && (category === "mine" || next === "mine")) setQuery("");
    setCategory(next);
    onOpenEffectChange(null);
  };

  const updateParam = (effectId: string, key: string, value: number | boolean | string) => {
    setParamsByEffect((prev) => ({
      ...prev,
      [effectId]: { ...(prev[effectId] ?? {}), [key]: value },
    }));
  };

  const resetEffect = (effectId: string) => {
    setParamsByEffect((prev) => {
      const next = { ...prev };
      delete next[effectId];
      return next;
    });
  };

  return (
    <div
      className={cx("frame", "frame--fx", className)}
      data-left={leftOpen}
      data-right={Boolean(openEffect)}
      data-testid="fable-effects-page"
    >
      <aside className="source" aria-label="来源">
        <div className="source__search">
          <Icon name="search" />
          <input
            type="search"
            aria-label={category === "mine" ? "搜索投稿" : "搜索特效"}
            placeholder={category === "mine" ? "搜投稿标题" : "搜名称或作者"}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              if (event.target.value) onOpenEffectChange(null);
            }}
          />
        </div>
        <div className="source__scroll">
          <nav aria-label="特效筛选">
            <SourceRow
              label="全部特效"
              count={FABLE_EFFECTS.length}
              active={category === "all"}
              onClick={() => goCategory("all")}
            />
            <SourceRow
              label="编辑精选"
              count={FABLE_EFFECTS.filter((effect) => effect.pick).length}
              active={category === "pick"}
              onClick={() => goCategory("pick")}
            />
            <SourceRow
              label="我发布的"
              count={submissions.rows?.length}
              unread={submissions.unread}
              active={category === "mine"}
              onClick={() => goCategory("mine")}
            />
          </nav>
          <section>
            <header className="source__head">
              <h2>分类</h2>
            </header>
            {FABLE_EFFECT_CATEGORIES.slice(1).map(([id, name]) => (
              <SourceRow
                key={id}
                label={name}
                count={FABLE_EFFECTS.filter((effect) => effect.cat === id).length}
                active={category === id}
                onClick={() => goCategory(id)}
              />
            ))}
          </section>
          {openEffect && (
            <section>
              <header className="source__head">
                <h2>当前列表</h2>
              </header>
              {list.map((effect) => (
                <SourceRow
                  key={effect.id}
                  label={effect.name}
                  active={effect.id === openEffect.id}
                  onClick={() => onOpenEffectChange(effect.id)}
                />
              ))}
            </section>
          )}
        </div>
        <QuotaNote quotaState={quotaState} onOpenQuota={() => setQuotaOpen(true)} />
      </aside>

      <section className="well" aria-label={openEffect ? openEffect.name : "特效库"}>
        {openEffect ? (
          <EffectStage
            effect={openEffect}
            list={list}
            params={paramsByEffect[openEffect.id]}
            onOpen={onOpenEffectChange}
            onBack={() => onOpenEffectChange(null)}
          />
        ) : category === "mine" ? (
          <MySubmissions
            data={submissions}
            query={query}
            onClear={() => setQuery("")}
            leftOpen={leftOpen}
            onToggleLeft={() => setLeftOpen((open) => !open)}
            onLogin={onOpenLogin}
            onGoStudio={onOpenPublish}
          />
        ) : (
          <Gallery
            list={list}
            category={category}
            query={query}
            cardWidth={cardWidth}
            leftOpen={leftOpen}
            paramsByEffect={paramsByEffect}
            onCategory={setCategory}
            onQuery={setQuery}
            onZoom={setCardWidth}
            onToggleLeft={() => setLeftOpen((value) => !value)}
            onOpen={onOpenEffectChange}
          />
        )}
      </section>

      {openEffect && (
        <EffectTake
          key={openEffect.id}
          effect={openEffect}
          params={paramsByEffect[openEffect.id] ?? {}}
          quotaState={quotaState}
          onChange={(key, value) => updateParam(openEffect.id, key, value)}
          onReset={() => resetEffect(openEffect.id)}
          onRequestCopy={onRequestCopy}
          onToast={onToast}
        />
      )}

      <FableQuotaDialog
        open={quotaOpen}
        quotaState={quotaState}
        onClose={() => setQuotaOpen(false)}
        onUpgradePro={onUpgradePro}
        onOpenPublish={onOpenPublish}
        onOpenLogin={onOpenLogin}
      />
    </div>
  );
}

export type { FableEffectCategory };
