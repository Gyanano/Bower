import {
  type BoardEntity,
  type ContrastAuditItem,
  deriveTasteTokens,
  type ElevationScale,
  type InspirationMeta,
  type NeutralWarmth,
  RADIUS_TABLE,
  type RadiusScale,
  renderTasteCssVariables,
  type SpacingScale,
  splitDesignMdSections,
  type TasteDetail,
  type TasteManifest,
  type TasteSwatchOverrides,
  type VaultSessionRef,
} from "@bower/shared";
import {
  AlertTriangle,
  CheckCircle2,
  EyeOff,
  FileDiff,
  Lock,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import * as React from "react";
import { CopyPromptButton } from "@/components/smoothui/copy-prompt-button";
import { SegmentedControl } from "@/components/smoothui/segmented-control";
import { SmoothSelect } from "@/components/smoothui/smooth-select";
import { SmoothSwitch } from "@/components/smoothui/smooth-switch";
import { LiveSpecimenSuite } from "@/components/workbench/live-specimens";
import {
  DEFAULT_PERSONAL_TASTE_NAME,
  DEFAULT_PERSONAL_TASTE_SLUG,
  isDemoBoard,
} from "@/lib/capture-routing";
import {
  aggregateCorpusPalette,
  buildCustomNotesFromPersonalRules,
  type ContrastGuardSummary,
  cleanDesignMdForExport,
  commitTasteSaveWithRollback,
  extractPersonalRulesForEditor,
  isSameVaultSession,
  summarizeContrastAudit,
} from "@/lib/taste-helpers";
import { cn, oklchToDisplayHex } from "@/lib/utils";

export type TasteCorpusScope = "board" | "all-personal";

export interface TasteWorkbenchProps {
  tastes: readonly TasteManifest[];
  activeTaste: TasteDetail | null;
  activeTasteSession?: VaultSessionRef | null;
  isLoadingTaste?: boolean;
  workspaceReady?: boolean;
  activeTasteSlug: string;
  onSelectTasteSlug: (slug: string) => void;
  boards: readonly BoardEntity[];
  allInspirations: readonly InspirationMeta[];
  activeBoardSlug: string | null;
  corpusScope: TasteCorpusScope;
  onCorpusScopeChange: (scope: TasteCorpusScope) => void;
  onSelectCorpusBoardSlug: (slug: string) => void;
  session: VaultSessionRef | null;
  getThumbUrl: (sha256: string) => string;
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
  onToggleInspirationNoise: (id: string, excluded: boolean) => Promise<void>;
  onTriggerDistillation: (taste: TasteDetail, inspirationIds: string[]) => Promise<void>;
  distillingBusy?: boolean;
  hasPendingProposal?: boolean;
  onOpenProposalDiff: () => void;
  onShowStatusToast: (tone: "success" | "error" | "info", title: string, subtitle?: string) => void;
}

const SPACING_OPTIONS: ReadonlyArray<{ value: SpacingScale; label: string }> = [
  { value: "compact", label: "紧凑 0.85x" },
  { value: "balanced", label: "均衡 1.0x" },
  { value: "airy", label: "呼吸 1.2x" },
];

export const RADIUS_OPTIONS: ReadonlyArray<{ value: RadiusScale; label: string }> = [
  { value: "sharp", label: `尖锐 ${RADIUS_TABLE.sharp.md}` },
  { value: "restrained", label: `克制 ${RADIUS_TABLE.restrained.md}` },
  { value: "soft", label: `柔和 ${RADIUS_TABLE.soft.md}` },
  { value: "rounded", label: `圆润 ${RADIUS_TABLE.rounded.md}` },
];

const ELEVATION_OPTIONS: ReadonlyArray<{ value: ElevationScale; label: string }> = [
  { value: "flat", label: "描边 Flat" },
  { value: "glass", label: "轻玻璃 Glass" },
  { value: "elevated", label: "柔影 Elevated" },
];

const WARMTH_OPTIONS: ReadonlyArray<{ value: NeutralWarmth; label: string }> = [
  { value: "cool", label: "冷灰 Cool" },
  { value: "neutral", label: "纯中 Neutral" },
  { value: "warm", label: "暖纸 Warm" },
];

export function TasteWorkbench({
  tastes,
  activeTaste,
  activeTasteSession,
  isLoadingTaste = false,
  workspaceReady = true,
  activeTasteSlug,
  onSelectTasteSlug,
  boards,
  allInspirations,
  activeBoardSlug,
  corpusScope,
  onCorpusScopeChange,
  onSelectCorpusBoardSlug,
  session,
  getThumbUrl,
  onSaveTaste,
  onToggleInspirationNoise,
  onTriggerDistillation,
  distillingBusy = false,
  hasPendingProposal = false,
  onOpenProposalDiff,
  onShowStatusToast,
}: TasteWorkbenchProps) {
  const [selectedSwatchPopover, setSelectedSwatchPopover] = React.useState<{
    inspId: string;
    oklch: string;
  } | null>(null);
  const [exportFormat, setExportFormat] = React.useState<"agent" | "tokens-json">("agent");
  const [showContrastDetail, setShowContrastDetail] = React.useState(false);
  const [doDraft, setDoDraft] = React.useState("");
  const [dontDraft, setDontDraft] = React.useState("");
  const saveSeqRef = React.useRef(0);
  const [optimisticPatch, setOptimisticPatch] = React.useState<{
    sessionKey: string;
    slug: string;
    spacingScale?: SpacingScale;
    radiusScale?: RadiusScale;
    elevationScale?: ElevationScale;
    neutralWarmth?: NeutralWarmth;
    swatchOverrides?: TasteSwatchOverrides;
  } | null>(null);

  const customBoards = React.useMemo(() => boards.filter((b) => !isDemoBoard(b)), [boards]);
  const personalInspirations = React.useMemo(
    () => allInspirations.filter((item) => item.isDemo !== true),
    [allInspirations],
  );
  const demoInspirations = React.useMemo(
    () => allInspirations.filter((item) => item.isDemo === true),
    [allInspirations],
  );

  const selectedTasteManifest = tastes.find((t) => t.slug === activeTasteSlug);
  const isDemoTaste = activeTaste
    ? activeTaste.manifest.isDemo === true
    : selectedTasteManifest?.isDemo === true;

  const activeSessionKey = session ? `${session.vaultInstanceKey}:${session.vaultEpoch}` : "";
  const resolvedSaveSession =
    !activeTasteSlug && tastes.length === 0
      ? session
      : activeTasteSession !== undefined
        ? activeTasteSession
        : session;
  const canPersistTaste = React.useMemo(() => {
    if (!workspaceReady || !session || isLoadingTaste) {
      return false;
    }
    if (!activeTasteSlug) {
      return tastes.length === 0 && !activeTaste;
    }
    if (!activeTaste || !resolvedSaveSession) {
      return false;
    }
    return (
      isSameVaultSession(resolvedSaveSession, session) &&
      activeTaste.manifest.slug === activeTasteSlug
    );
  }, [
    activeTaste,
    activeTasteSlug,
    isLoadingTaste,
    resolvedSaveSession,
    session,
    tastes.length,
    workspaceReady,
  ]);

  React.useEffect(() => {
    setOptimisticPatch((prev) =>
      prev && (prev.sessionKey !== activeSessionKey || prev.slug !== activeTasteSlug) ? null : prev,
    );
    setSelectedSwatchPopover(null);
  }, [activeSessionKey, activeTasteSlug]);

  // Strict corpus isolation: Demo Taste ONLY reads demo inspirations; Personal Taste ONLY reads isDemo !== true.
  const resolvedBoardSlug =
    activeBoardSlug && customBoards.some((b) => b.slug === activeBoardSlug)
      ? activeBoardSlug
      : (customBoards[0]?.slug ?? null);

  const boardCorpusInspirations = React.useMemo(() => {
    if (!resolvedBoardSlug) return personalInspirations;
    return personalInspirations.filter((item) => item.boardSlugs.includes(resolvedBoardSlug));
  }, [personalInspirations, resolvedBoardSlug]);

  const corpusInspirations = React.useMemo(() => {
    if (isDemoTaste) {
      return demoInspirations;
    }
    if (corpusScope === "board" && resolvedBoardSlug) {
      return boardCorpusInspirations;
    }
    return personalInspirations;
  }, [
    boardCorpusInspirations,
    corpusScope,
    demoInspirations,
    isDemoTaste,
    personalInspirations,
    resolvedBoardSlug,
  ]);

  const activeEvidenceCount = corpusInspirations.filter((i) => !i.excludedFromTaste).length;
  const activePalette = React.useMemo(
    () => aggregateCorpusPalette(corpusInspirations),
    [corpusInspirations],
  );

  const currentTargetSlug = activeTaste?.manifest.slug ?? DEFAULT_PERSONAL_TASTE_SLUG;
  const scopedOptimisticPatch =
    optimisticPatch?.sessionKey === activeSessionKey && optimisticPatch?.slug === currentTargetSlug
      ? optimisticPatch
      : null;
  const currentTokens = activeTaste?.tokens;
  const spacingScale: SpacingScale =
    scopedOptimisticPatch?.spacingScale ?? currentTokens?.spacingScale ?? "balanced";
  const radiusScale: RadiusScale =
    scopedOptimisticPatch?.radiusScale ?? currentTokens?.radiusScale ?? "restrained";
  const elevationScale: ElevationScale =
    scopedOptimisticPatch?.elevationScale ?? currentTokens?.elevationScale ?? "glass";
  const neutralWarmth: NeutralWarmth =
    scopedOptimisticPatch?.neutralWarmth ?? currentTokens?.neutralWarmth ?? "neutral";
  const swatchOverrides =
    scopedOptimisticPatch?.swatchOverrides !== undefined
      ? scopedOptimisticPatch.swatchOverrides
      : activeTaste?.manifest.swatchOverrides;

  const derived = React.useMemo(
    () =>
      deriveTasteTokens({
        paletteOklch: activePalette,
        swatchOverrides,
        spacingScale,
        radiusScale,
        elevationScale,
        neutralWarmth,
      }),
    [activePalette, elevationScale, neutralWarmth, radiusScale, spacingScale, swatchOverrides],
  );

  const displayTokens = derived.tokens;
  const contrastSummary = React.useMemo(() => summarizeContrastAudit(derived), [derived]);

  const designMdText = activeTaste?.designMd ?? "";
  const { upper: autoSyncedSpec } = React.useMemo(
    () => splitDesignMdSections(designMdText),
    [designMdText],
  );
  const personalRules = React.useMemo(
    () => extractPersonalRulesForEditor(designMdText),
    [designMdText],
  );

  const persistUpdate = async (patch: {
    spacingScale?: SpacingScale;
    radiusScale?: RadiusScale;
    elevationScale?: ElevationScale;
    neutralWarmth?: NeutralWarmth;
    swatchOverrides?: TasteSwatchOverrides;
    customNotes?: string;
  }): Promise<boolean> => {
    if (!workspaceReady || !canPersistTaste || !resolvedSaveSession) {
      return false;
    }
    const saveSeq = ++saveSeqRef.current;
    const targetSessionKey = activeSessionKey;
    const targetSession = resolvedSaveSession;
    const targetSlug = currentTargetSlug;
    const targetName = activeTaste?.manifest.name ?? DEFAULT_PERSONAL_TASTE_NAME;
    const nextSpacing = patch.spacingScale ?? spacingScale;
    const nextRadius = patch.radiusScale ?? radiusScale;
    const nextElevation = patch.elevationScale ?? elevationScale;
    const nextWarmth = patch.neutralWarmth ?? neutralWarmth;
    const nextOverrides =
      patch.swatchOverrides !== undefined ? patch.swatchOverrides : swatchOverrides;
    const nextDerived = deriveTasteTokens({
      paletteOklch: activePalette,
      swatchOverrides: nextOverrides,
      spacingScale: nextSpacing,
      radiusScale: nextRadius,
      elevationScale: nextElevation,
      neutralWarmth: nextWarmth,
    });

    return commitTasteSaveWithRollback({
      applyOptimistic: () => {
        setOptimisticPatch((prev) => ({
          ...(prev?.sessionKey === targetSessionKey && prev?.slug === targetSlug
            ? prev
            : { sessionKey: targetSessionKey, slug: targetSlug }),
          ...(patch.spacingScale !== undefined ? { spacingScale: patch.spacingScale } : {}),
          ...(patch.radiusScale !== undefined ? { radiusScale: patch.radiusScale } : {}),
          ...(patch.elevationScale !== undefined ? { elevationScale: patch.elevationScale } : {}),
          ...(patch.neutralWarmth !== undefined ? { neutralWarmth: patch.neutralWarmth } : {}),
          ...(patch.swatchOverrides !== undefined
            ? { swatchOverrides: patch.swatchOverrides }
            : {}),
        }));
      },
      save: () =>
        onSaveTaste({
          session: targetSession,
          slug: targetSlug,
          name: targetName,
          summary: activeTaste?.manifest.summary ?? "基于当前灵感语料实时推演的设计基线。",
          sourceInspirationIds: corpusInspirations.map((i) => i.id),
          tags: activeTaste?.manifest.tags ?? [],
          isDemo: activeTaste?.manifest.isDemo,
          swatchOverrides: nextOverrides,
          tokens: nextDerived.tokens,
          customNotes: patch.customNotes,
          expectedInstanceUid: activeTaste?.manifest.instanceUid,
          expectedVersion: activeTaste?.manifest.version,
          ...(activeTaste === null ? { createOnly: true } : {}),
        }),
      rollback: () => {
        if (saveSeq !== saveSeqRef.current) {
          return;
        }
        setOptimisticPatch((prev) =>
          prev?.sessionKey === targetSessionKey && prev?.slug === targetSlug ? null : prev,
        );
      },
      onErrorToast: (title, subtitle) => onShowStatusToast("error", title, subtitle),
    });
  };

  const handleConfirmRule = async (kind: "do" | "dont") => {
    const raw = (kind === "do" ? doDraft : dontDraft).trim();
    if (!workspaceReady || !canPersistTaste || !raw || !activeTaste) return;
    const nextDo =
      kind === "do" && !personalRules.doRules.includes(raw)
        ? [...personalRules.doRules, raw]
        : personalRules.doRules;
    const nextDont =
      kind === "dont" && !personalRules.dontRules.includes(raw)
        ? [...personalRules.dontRules, raw]
        : personalRules.dontRules;
    const customNotes = buildCustomNotesFromPersonalRules(activeTaste.designMd, {
      doRules: nextDo,
      dontRules: nextDont,
    });
    const ok = await persistUpdate({ customNotes });
    if (ok) {
      if (kind === "do") setDoDraft("");
      else setDontDraft("");
    }
  };

  const handleRemoveRule = async (kind: "do" | "dont", index: number) => {
    if (!workspaceReady || !canPersistTaste || !activeTaste) return;
    const nextDo =
      kind === "do"
        ? personalRules.doRules.filter((_, idx) => idx !== index)
        : personalRules.doRules;
    const nextDont =
      kind === "dont"
        ? personalRules.dontRules.filter((_, idx) => idx !== index)
        : personalRules.dontRules;
    const customNotes = buildCustomNotesFromPersonalRules(activeTaste.designMd, {
      doRules: nextDo,
      dontRules: nextDont,
    });
    await persistUpdate({ customNotes });
  };

  const exportCssVars = React.useMemo(
    () => renderTasteCssVariables(displayTokens),
    [displayTokens],
  );
  const exportDesignMd = React.useMemo(() => {
    if (!activeTaste) {
      return `# ${DEFAULT_PERSONAL_TASTE_NAME}`;
    }
    return cleanDesignMdForExport(activeTaste.designMd);
  }, [activeTaste]);
  const exportTokensJson = React.useMemo(
    () => `${JSON.stringify(displayTokens, null, 2)}\n`,
    [displayTokens],
  );

  const activeCorpusBoardName =
    customBoards.find((b) => b.slug === resolvedBoardSlug)?.name ?? "当前 Board";
  const hasAnyOverride = Boolean(swatchOverrides?.primary || swatchOverrides?.background);

  if (!workspaceReady && !activeTaste && tastes.length === 0 && personalInspirations.length === 0) {
    return (
      <section className="smooth-card mx-auto max-w-2xl rounded-2xl p-8 text-center">
        <div className="mx-auto flex size-12 items-center justify-center rounded-2xl border border-border bg-surface text-muted-foreground">
          <Sparkles className="size-5" />
        </div>
        <h2 className="mt-4 text-[16px] font-semibold">正在同步当前 Vault 的 Taste 工作台…</h2>
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted-foreground">
          待当前会话数据对齐完成后将启用创建与编辑控件。
        </p>
      </section>
    );
  }

  // Clean empty state when neither tastes nor personal inspirations exist (never flash during load)
  if (
    workspaceReady &&
    !activeTaste &&
    !isLoadingTaste &&
    tastes.length === 0 &&
    personalInspirations.length === 0
  ) {
    return (
      <section className="smooth-card mx-auto max-w-2xl rounded-2xl p-8 text-center">
        <div className="mx-auto flex size-12 items-center justify-center rounded-2xl border border-border bg-surface text-primary">
          <Sparkles className="size-5" />
        </div>
        <h2 className="mt-4 text-[16px] font-semibold">拖入或粘贴 1 张灵感图即可点亮 Taste</h2>
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted-foreground">
          Bower 会在首张个人灵感入库时立即提取 OKLCH 主色与底色，并生成可粘贴给 AI Agent 的{" "}
          <code>DESIGN.md</code> 与 <code>:root</code> CSS Variables。
        </p>
      </section>
    );
  }

  return (
    <div className="space-y-5">
      {/* Top Taste Header + Corpus Isolation Toggle + AI Distillation Trigger */}
      <div className="smooth-card flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
        <div className="flex flex-wrap items-center gap-3">
          {tastes.length > 0 && (
            <SmoothSelect
              value={activeTasteSlug}
              onValueChange={onSelectTasteSlug}
              options={tastes.map((t) => ({
                value: t.slug,
                label: t.name,
                badge: t.isDemo ? "演练示范" : `v${t.version}`,
              }))}
              size="sm"
              ariaLabel="选择 Taste"
              className="w-52"
            />
          )}

          {isDemoTaste ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-3 py-1 text-[11.5px] font-medium text-primary">
              <Sparkles className="size-3.5" />
              <span>语料：演练板示范 ({demoInspirations.length} 张 · 与个人隔离)</span>
            </span>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <fieldset
                aria-label="Taste 语料范围"
                className="m-0 inline-flex items-center rounded-xl border border-border bg-surface p-0.5"
              >
                <button
                  type="button"
                  disabled={customBoards.length === 0}
                  onClick={() => onCorpusScopeChange("board")}
                  className={cn(
                    "cursor-pointer rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors disabled:opacity-45",
                    corpusScope === "board" && customBoards.length > 0
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  语料：{activeCorpusBoardName} ({boardCorpusInspirations.length} 张)
                </button>
                <button
                  type="button"
                  onClick={() => onCorpusScopeChange("all-personal")}
                  className={cn(
                    "cursor-pointer rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                    corpusScope === "all-personal" || customBoards.length === 0
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  全部个人素材 ({personalInspirations.length} 张)
                </button>
              </fieldset>

              {corpusScope === "board" && customBoards.length > 1 && resolvedBoardSlug && (
                <SmoothSelect
                  value={resolvedBoardSlug}
                  onValueChange={onSelectCorpusBoardSlug}
                  options={customBoards.map((b) => ({ value: b.slug, label: b.name }))}
                  size="sm"
                  ariaLabel="选择语料 Board"
                  className="w-36"
                />
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {hasPendingProposal && (
            <button
              type="button"
              onClick={onOpenProposalDiff}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-success/40 bg-success/10 px-3 py-1.5 text-[12px] font-medium text-success transition-colors hover:bg-success/15"
            >
              <FileDiff className="size-3.5" />
              <span>查看 Diff 提案</span>
            </button>
          )}

          {isDemoTaste ? (
            <div className="inline-flex items-center gap-2 rounded-xl border border-border bg-surface px-3 py-1.5 text-[11.5px] text-muted-foreground">
              <Sparkles className="size-3.5 text-muted-foreground" />
              <span>演练板为离线示例，拖入 3 张个人灵感后可体验 AI 蒸馏</span>
            </div>
          ) : (
            <button
              type="button"
              disabled={
                distillingBusy || activeEvidenceCount === 0 || !activeTaste || !canPersistTaste
              }
              onClick={() => {
                if (workspaceReady && canPersistTaste && activeTaste) {
                  void onTriggerDistillation(
                    activeTaste,
                    corpusInspirations.filter((i) => !i.excludedFromTaste).map((i) => i.id),
                  );
                }
              }}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-[12px] font-medium transition-all disabled:pointer-events-none disabled:opacity-45",
                activeEvidenceCount >= 3
                  ? "smooth-button-primary"
                  : "border border-border bg-surface text-foreground hover:bg-muted",
              )}
            >
              <Sparkles className="size-3.5" />
              <span>
                {distillingBusy
                  ? "AI 蒸馏运行中…"
                  : activeEvidenceCount >= 3
                    ? "AI 深度蒸馏"
                    : "AI 深度蒸馏 · 满 3 张图开启多图风格归纳"}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Main 2-Column Split: Left Controls & Evidence, Right Live Specimens & DESIGN.md */}
      <div className="grid gap-5 lg:grid-cols-[0.95fr_1.05fr]">
        {/* Left Column */}
        <div className="space-y-5">
          {/* Evidence Strip + Swatch Overrides */}
          <section className="smooth-card space-y-3 rounded-2xl p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[13.5px] font-semibold">证据图条与主色钦定</h3>
                <p className="text-[11.5px] text-muted-foreground">
                  点击任意提取色块可设为主色或背景基准色；可对干扰图开启降噪。
                </p>
              </div>
              {hasAnyOverride && (
                <button
                  type="button"
                  disabled={!canPersistTaste}
                  onClick={() => void persistUpdate({ swatchOverrides: {} })}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1 text-[11.5px] font-medium hover:bg-muted disabled:pointer-events-none disabled:opacity-45"
                >
                  <RotateCcw className="size-3" />
                  <span>恢复自动聚合</span>
                </button>
              )}
            </div>

            {hasAnyOverride && (
              <div className="flex flex-wrap gap-2 rounded-xl border border-primary/25 bg-primary/6 px-3 py-2 text-[11.5px]">
                {swatchOverrides?.primary && (
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <span
                      className="size-3 rounded-full border border-black/15"
                      style={{ backgroundColor: oklchToDisplayHex(swatchOverrides.primary) }}
                    />
                    已钦定主色
                  </span>
                )}
                {swatchOverrides?.background && (
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <span
                      className="size-3 rounded-full border border-black/15"
                      style={{ backgroundColor: oklchToDisplayHex(swatchOverrides.background) }}
                    />
                    已钦定背景基准色
                  </span>
                )}
              </div>
            )}

            {corpusInspirations.length === 0 ? (
              <div className="smooth-well rounded-xl p-4 text-center text-[12px] text-muted-foreground">
                当前语料范围暂无灵感图。
              </div>
            ) : (
              <div className="grid gap-2.5 sm:grid-cols-2">
                {corpusInspirations.map((insp) => (
                  <div
                    key={insp.id}
                    className={cn(
                      "smooth-well relative flex flex-col gap-2 rounded-xl p-2.5 transition-opacity",
                      insp.excludedFromTaste && "opacity-60",
                    )}
                  >
                    <div className="flex items-center gap-2.5">
                      <img
                        src={getThumbUrl(insp.blobSha256)}
                        alt={insp.title}
                        loading="lazy"
                        className="size-11 shrink-0 rounded-lg border border-border object-cover"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[12px] font-medium">{insp.title}</div>
                        <div className="mt-1 flex items-center gap-1.5">
                          <SmoothSwitch
                            checked={Boolean(insp.excludedFromTaste)}
                            disabled={!canPersistTaste}
                            onCheckedChange={(checked) => {
                              if (!workspaceReady || !canPersistTaste) {
                                return;
                              }
                              void onToggleInspirationNoise(insp.id, checked);
                            }}
                            ariaLabel={`降噪开关 ${insp.title}`}
                            className="h-5 w-9"
                          />
                          <span className="inline-flex items-center gap-1 text-[10.5px] text-muted-foreground">
                            <EyeOff className="size-3" />
                            <span>降噪</span>
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Swatches */}
                    <div className="flex flex-wrap gap-1">
                      {insp.paletteOklch.slice(0, 5).map((oklch) => {
                        const hex = oklchToDisplayHex(oklch);
                        const isPopoverOpen =
                          selectedSwatchPopover?.inspId === insp.id &&
                          selectedSwatchPopover.oklch === oklch;
                        return (
                          <div key={oklch} className="relative">
                            <button
                              type="button"
                              disabled={!canPersistTaste}
                              onClick={() =>
                                setSelectedSwatchPopover(
                                  isPopoverOpen ? null : { inspId: insp.id, oklch },
                                )
                              }
                              title={`选择 ${hex.toUpperCase()}`}
                              aria-label={`选择色块 ${hex.toUpperCase()}`}
                              className="size-5 cursor-pointer rounded-md border border-black/15 transition-transform hover:scale-110 disabled:pointer-events-none disabled:opacity-50 dark:border-white/20"
                              style={{ backgroundColor: hex }}
                            />
                            {isPopoverOpen && (
                              <div className="absolute bottom-7 left-0 z-30 flex w-36 flex-col gap-1 rounded-xl border border-border-strong bg-popover p-1.5 text-[11.5px] shadow-xl">
                                <button
                                  type="button"
                                  disabled={!canPersistTaste}
                                  onClick={() => {
                                    setSelectedSwatchPopover(null);
                                    void persistUpdate({
                                      swatchOverrides: {
                                        ...swatchOverrides,
                                        primary: oklch,
                                      },
                                    });
                                  }}
                                  className="cursor-pointer rounded-lg px-2 py-1 text-left font-medium hover:bg-accent disabled:opacity-45"
                                >
                                  设为主色
                                </button>
                                <button
                                  type="button"
                                  disabled={!canPersistTaste}
                                  onClick={() => {
                                    setSelectedSwatchPopover(null);
                                    void persistUpdate({
                                      swatchOverrides: {
                                        ...swatchOverrides,
                                        background: oklch,
                                      },
                                    });
                                  }}
                                  className="cursor-pointer rounded-lg px-2 py-1 text-left font-medium hover:bg-accent disabled:opacity-45"
                                >
                                  设为背景基准色
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 4 Discrete Controls (Zero continuous hue sliders) */}
          <section className="smooth-card space-y-4 rounded-2xl p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[13.5px] font-semibold">离散审美标尺</h3>
              <span className="font-mono text-[11px] text-muted-foreground">
                极性自动检测：{derived.polarity === "dark" ? "Pro Dark" : "Studio Light"}
              </span>
            </div>

            <div className="space-y-3">
              <div className="space-y-1.5">
                <span className="text-[11.5px] font-medium text-muted-foreground">间距倍率</span>
                <SegmentedControl
                  options={SPACING_OPTIONS.map((opt) => ({ ...opt, disabled: !canPersistTaste }))}
                  value={spacingScale}
                  onValueChange={(next) => void persistUpdate({ spacingScale: next })}
                  size="sm"
                  fullWidth
                  ariaLabel="间距倍率"
                />
              </div>

              <div className="space-y-1.5">
                <span className="text-[11.5px] font-medium text-muted-foreground">圆角阶梯</span>
                <SegmentedControl
                  options={RADIUS_OPTIONS.map((opt) => ({ ...opt, disabled: !canPersistTaste }))}
                  value={radiusScale}
                  onValueChange={(next) => void persistUpdate({ radiusScale: next })}
                  size="sm"
                  fullWidth
                  ariaLabel="圆角阶梯"
                />
              </div>

              <div className="space-y-1.5">
                <span className="text-[11.5px] font-medium text-muted-foreground">层级样式</span>
                <SegmentedControl
                  options={ELEVATION_OPTIONS.map((opt) => ({ ...opt, disabled: !canPersistTaste }))}
                  value={elevationScale}
                  onValueChange={(next) => void persistUpdate({ elevationScale: next })}
                  size="sm"
                  fullWidth
                  ariaLabel="层级样式"
                />
              </div>

              <div className="space-y-1.5">
                <span className="text-[11.5px] font-medium text-muted-foreground">中性底色温</span>
                <SegmentedControl
                  options={WARMTH_OPTIONS.map((opt) => ({ ...opt, disabled: !canPersistTaste }))}
                  value={neutralWarmth}
                  onValueChange={(next) => void persistUpdate({ neutralWarmth: next })}
                  size="sm"
                  fullWidth
                  ariaLabel="中性底色温"
                />
              </div>
            </div>

            {/* Real-time OKLCH >= 4.5:1 Contrast Guardrail Badge */}
            <ContrastGuardBadge
              summary={contrastSummary}
              rows={derived.contrastAudit}
              showDetail={showContrastDetail}
              onToggleDetail={() => setShowContrastDetail((prev) => !prev)}
            />
          </section>
        </div>

        {/* Right Column: Live Mini-Specimens + DESIGN.md Segmented Panel */}
        <div className="space-y-5">
          <section className="smooth-card space-y-3 rounded-2xl p-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-[13.5px] font-semibold">Live Mini-Specimens</h3>
                <p className="text-[11.5px] text-muted-foreground">
                  局部 CSS Variables 实时驱动 3 个内置活体组件
                </p>
              </div>
              <span className="rounded-full border border-border bg-surface px-2.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">
                Scoped CSS Vars
              </span>
            </div>

            <LiveSpecimenSuite tokens={displayTokens} layout="compact" />
          </section>

          {/* DESIGN.md Split Spec + Copy for AI Agent */}
          <section className="smooth-card space-y-4 rounded-2xl p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[13.5px] font-semibold">DESIGN.md &amp; 规范导出</h3>
                <p className="text-[11.5px] text-muted-foreground">
                  上半段自动派生只读；下半段个人规则可内联增删
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <SmoothSelect
                  value={exportFormat}
                  onValueChange={setExportFormat}
                  options={[
                    { value: "agent", label: "DESIGN.md + CSS Vars" },
                    { value: "tokens-json", label: "tokens.json" },
                  ]}
                  size="sm"
                  ariaLabel="选择导出格式"
                  className="w-44"
                />
                <CopyPromptButton
                  variant={exportFormat === "tokens-json" ? "tokens-json" : "prompt"}
                  label={exportFormat === "tokens-json" ? "Copy tokens.json" : "Copy for AI Agent"}
                  copiedLabel="已复制"
                  tone="default"
                  data={{
                    title: activeTaste?.manifest.name ?? DEFAULT_PERSONAL_TASTE_NAME,
                    designMd: exportFormat === "agent" ? exportDesignMd : undefined,
                    cssVariables: exportFormat === "agent" ? exportCssVars : undefined,
                    tokensJson: exportFormat === "tokens-json" ? exportTokensJson : undefined,
                  }}
                  onCopied={() =>
                    onShowStatusToast(
                      "success",
                      exportFormat === "tokens-json"
                        ? "已复制 tokens.json 到剪贴板"
                        : "已复制 DESIGN.md + :root CSS Variables",
                    )
                  }
                  onCopyError={(message) => onShowStatusToast("error", "复制到剪贴板失败", message)}
                />
              </div>
            </div>

            {/* Upper: Read-only Auto-Synced Spec */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-muted-foreground">
                  <Lock className="size-3" />
                  <span>Auto-Synced Spec（只读实时派生）</span>
                </span>
                <span className="font-mono text-[10.5px] text-muted-foreground">
                  {activeTaste?.manifest.slug ?? DEFAULT_PERSONAL_TASTE_SLUG} · v
                  {activeTaste?.manifest.version ?? 1}
                </span>
              </div>
              <pre className="smooth-well max-h-44 overflow-auto rounded-xl p-3 font-mono text-[11px] leading-relaxed text-muted-foreground">
                {autoSyncedSpec || exportCssVars}
              </pre>
            </div>

            {/* Lower: Editable Personal Do / Don't */}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-2 rounded-xl border border-border bg-surface p-3">
                <div className="text-[12px] font-semibold text-success">Personal Do</div>
                <ul className="space-y-1.5">
                  {personalRules.doRules.map((rule, idx) => (
                    <li
                      key={rule}
                      className="flex items-start justify-between gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-[11.5px]"
                    >
                      <span className="leading-snug">{rule}</span>
                      <button
                        type="button"
                        disabled={!canPersistTaste}
                        onClick={() => void handleRemoveRule("do", idx)}
                        aria-label="删除 Do 规则"
                        className="mt-0.5 cursor-pointer text-muted-foreground hover:text-destructive disabled:opacity-40"
                      >
                        <Trash2 className="size-3" />
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    disabled={!canPersistTaste}
                    value={doDraft}
                    onChange={(e) => setDoDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleConfirmRule("do");
                      }
                    }}
                    placeholder="例如：保持焦点卡片充足留白"
                    aria-label="新增 Personal Do 规则"
                    className="smooth-well h-7.5 min-w-0 flex-1 rounded-lg px-2 text-[11.5px] outline-none placeholder:text-muted-foreground/70 disabled:opacity-50"
                  />
                  <button
                    type="button"
                    disabled={!canPersistTaste || !doDraft.trim() || !activeTaste}
                    onClick={() => void handleConfirmRule("do")}
                    aria-label="添加 Do 规则"
                    className="flex size-7.5 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-primary text-primary-foreground disabled:opacity-40"
                  >
                    <Plus className="size-3.5" />
                  </button>
                </div>
              </div>

              <div className="space-y-2 rounded-xl border border-border bg-surface p-3">
                <div className="text-[12px] font-semibold text-destructive">
                  Personal Don&apos;t
                </div>
                <ul className="space-y-1.5">
                  {personalRules.dontRules.map((rule, idx) => (
                    <li
                      key={rule}
                      className="flex items-start justify-between gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-[11.5px]"
                    >
                      <span className="leading-snug">{rule}</span>
                      <button
                        type="button"
                        disabled={!canPersistTaste}
                        onClick={() => void handleRemoveRule("dont", idx)}
                        aria-label="删除 Don't 规则"
                        className="mt-0.5 cursor-pointer text-muted-foreground hover:text-destructive disabled:opacity-40"
                      >
                        <Trash2 className="size-3" />
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    disabled={!canPersistTaste}
                    value={dontDraft}
                    onChange={(e) => setDontDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleConfirmRule("dont");
                      }
                    }}
                    placeholder="例如：避免同屏堆叠高饱和强对比色"
                    aria-label="新增 Personal Don't 规则"
                    className="smooth-well h-7.5 min-w-0 flex-1 rounded-lg px-2 text-[11.5px] outline-none placeholder:text-muted-foreground/70 disabled:opacity-50"
                  />
                  <button
                    type="button"
                    disabled={!canPersistTaste || !dontDraft.trim() || !activeTaste}
                    onClick={() => void handleConfirmRule("dont")}
                    aria-label="添加 Don't 规则"
                    className="flex size-7.5 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-primary text-primary-foreground disabled:opacity-40"
                  >
                    <Plus className="size-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

export function ContrastGuardBadge({
  summary,
  rows,
  showDetail,
  onToggleDetail,
}: {
  summary: ContrastGuardSummary;
  rows: readonly ContrastAuditItem[];
  showDetail: boolean;
  onToggleDetail: () => void;
}) {
  return (
    <div
      className={cn(
        "rounded-xl border p-3",
        summary.allPassed
          ? "border-success/35 bg-success/8"
          : "border-amber-500/45 bg-amber-500/10",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[12px] font-medium text-foreground">
          {summary.allPassed ? (
            <ShieldCheck className="size-4 shrink-0 text-success" />
          ) : (
            <AlertTriangle className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          )}
          <span>{summary.headline}</span>
        </div>
        <button
          type="button"
          onClick={onToggleDetail}
          className="cursor-pointer font-mono text-[11px] text-primary hover:underline"
        >
          {showDetail ? "收起明细" : "审计明细"}
        </button>
      </div>

      {showDetail && (
        <div
          className={cn(
            "mt-2.5 space-y-1 border-t pt-2",
            summary.allPassed ? "border-success/20" : "border-amber-500/25",
          )}
        >
          {rows.map((row) => (
            <div
              key={row.pair}
              className="flex items-center justify-between gap-2 font-mono text-[11px]"
            >
              <span className="truncate text-muted-foreground">{row.pair}</span>
              <span className="inline-flex shrink-0 items-center gap-1 text-foreground">
                <span>{row.ratio.toFixed(2)}:1</span>
                {row.passed ? (
                  <CheckCircle2 className="size-3 text-success" />
                ) : (
                  <>
                    <AlertTriangle className="size-3 text-amber-600 dark:text-amber-400" />
                    <span className="text-[10px] text-amber-700 dark:text-amber-300">
                      未达 {row.requiredRatio}:1
                    </span>
                  </>
                )}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
