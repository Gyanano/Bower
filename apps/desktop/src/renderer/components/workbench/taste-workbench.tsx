import {
  type BoardEntity,
  type ContrastAuditItem,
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
import { SmoothSelect } from "@/components/smoothui/smooth-select";
import { Button, Input, Popover, SegmentedControl, Switch } from "@/components/ui";
import { LiveSpecimenSuite } from "@/components/workbench/live-specimens";
import {
  DEFAULT_PERSONAL_TASTE_NAME,
  DEFAULT_PERSONAL_TASTE_SLUG,
  isDemoBoard,
} from "@/lib/capture-routing";
import {
  getOrComputePaletteHex,
  getThumbUrl as resolveBridgeThumbUrl,
} from "@/lib/host-bridge-adapter";
import {
  aggregateCorpusPalette,
  buildCustomNotesFromPersonalRules,
  type ContrastGuardSummary,
  cleanDesignMdForExport,
  commitTasteSaveWithRollback,
  deriveTasteTokensCached,
  extractPersonalRulesForEditor,
  isSameVaultSession,
  mergePreservedSourceInspirationIds,
  summarizeContrastAudit,
} from "@/lib/taste-helpers";
import { cn } from "@/lib/utils";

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
  hasMoreInspirations?: boolean;
  activeBoardSlug: string | null;
  corpusScope: TasteCorpusScope;
  onCorpusScopeChange: (scope: TasteCorpusScope) => void;
  onSelectCorpusBoardSlug: (slug: string) => void;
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
  onToggleInspirationNoise: (id: string, excluded: boolean) => Promise<void>;
  onTriggerDistillation: (taste: TasteDetail, inspirationIds: string[]) => Promise<void>;
  distillingBusy?: boolean;
  hasPendingProposal?: boolean;
  onOpenProposalDiff: () => void;
  onShowStatusToast: (tone: "success" | "error" | "info", title: string, subtitle?: string) => void;
  saveDebounceMs?: number;
  hostTheme?: "light" | "dark";
  layout?: "page" | "drawer";
}

const SPACING_OPTIONS: ReadonlyArray<{ value: SpacingScale; label: string }> = [
  { value: "compact", label: "紧凑 0.85x" },
  { value: "balanced", label: "均衡 1.0x" },
  { value: "airy", label: "呼吸 1.2x" },
];

export const RADIUS_OPTIONS: ReadonlyArray<{ value: RadiusScale; label: string }> = [
  { value: "sharp", label: `锐利 ${RADIUS_TABLE.sharp.md}` },
  { value: "restrained", label: `克制 ${RADIUS_TABLE.restrained.md}` },
  { value: "soft", label: `柔和 ${RADIUS_TABLE.soft.md}` },
  { value: "rounded", label: `圆润 ${RADIUS_TABLE.rounded.md}` },
];

const ELEVATION_OPTIONS: ReadonlyArray<{ value: ElevationScale; label: string }> = [
  { value: "flat", label: "描边" },
  { value: "glass", label: "轻玻璃" },
  { value: "elevated", label: "柔影" },
];

const WARMTH_OPTIONS: ReadonlyArray<{ value: NeutralWarmth; label: string }> = [
  { value: "cool", label: "冷灰" },
  { value: "neutral", label: "纯中" },
  { value: "warm", label: "暖纸" },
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
  hasMoreInspirations = false,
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
  saveDebounceMs = 250,
  hostTheme = "light",
  layout = "page",
}: TasteWorkbenchProps) {
  const [selectedSwatchPopover, setSelectedSwatchPopover] = React.useState<{
    inspId: string;
    color: string;
  } | null>(null);
  const [exportFormat, setExportFormat] = React.useState<"agent" | "tokens-json">("agent");
  const [showContrastDetail, setShowContrastDetail] = React.useState(false);
  const [showSpecCode, setShowSpecCode] = React.useState(false);
  const [reviewBg, setReviewBg] = React.useState<"light" | "dark">(hostTheme);
  const [doDraft, setDoDraft] = React.useState("");
  const [dontDraft, setDontDraft] = React.useState("");
  const saveSeqRef = React.useRef(0);
  const debounceTimerRef = React.useRef<number | null>(null);
  const pendingDebounceRef = React.useRef<{
    patch: {
      spacingScale?: SpacingScale;
      radiusScale?: RadiusScale;
      elevationScale?: ElevationScale;
      neutralWarmth?: NeutralWarmth;
      swatchOverrides?: TasteSwatchOverrides;
      customNotes?: string;
    };
    saveSeq: number;
    resolve: (ok: boolean) => void;
  } | null>(null);
  const executePersistRef = React.useRef<
    (
      patch: {
        spacingScale?: SpacingScale;
        radiusScale?: RadiusScale;
        elevationScale?: ElevationScale;
        neutralWarmth?: NeutralWarmth;
        swatchOverrides?: TasteSwatchOverrides;
        customNotes?: string;
      },
      saveSeq: number,
    ) => Promise<boolean>
  >(async () => false);
  const flushPendingDebounceRef = React.useRef<() => void>(() => undefined);

  const [optimisticPatch, setOptimisticPatch] = React.useState<{
    sessionKey: string;
    slug: string;
    spacingScale?: SpacingScale;
    radiusScale?: RadiusScale;
    elevationScale?: ElevationScale;
    neutralWarmth?: NeutralWarmth;
    swatchOverrides?: TasteSwatchOverrides;
  } | null>(null);

  React.useEffect(() => {
    setReviewBg(hostTheme);
  }, [hostTheme]);

  React.useEffect(() => {
    return () => {
      flushPendingDebounceRef.current();
    };
  }, []);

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
  const activePaletteHex = React.useMemo(
    () => getOrComputePaletteHex(activePalette),
    [activePalette],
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
    scopedOptimisticPatch?.elevationScale ?? currentTokens?.elevationScale ?? "flat";
  const neutralWarmth: NeutralWarmth =
    scopedOptimisticPatch?.neutralWarmth ?? currentTokens?.neutralWarmth ?? "warm";
  const swatchOverrides =
    scopedOptimisticPatch?.swatchOverrides !== undefined
      ? scopedOptimisticPatch.swatchOverrides
      : activeTaste?.manifest.swatchOverrides;

  const derived = React.useMemo(
    () =>
      deriveTasteTokensCached({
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

  const executePersist = React.useCallback(
    async (
      patch: {
        spacingScale?: SpacingScale;
        radiusScale?: RadiusScale;
        elevationScale?: ElevationScale;
        neutralWarmth?: NeutralWarmth;
        swatchOverrides?: TasteSwatchOverrides;
        customNotes?: string;
      },
      saveSeq: number,
    ): Promise<boolean> => {
      if (!workspaceReady || !canPersistTaste || !resolvedSaveSession) {
        return false;
      }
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
      const nextDerived = deriveTasteTokensCached({
        paletteOklch: activePalette,
        swatchOverrides: nextOverrides,
        spacingScale: nextSpacing,
        radiusScale: nextRadius,
        elevationScale: nextElevation,
        neutralWarmth: nextWarmth,
      });

      return commitTasteSaveWithRollback({
        applyOptimistic: () => {
          // Optimistic patch already applied at input time for <16ms visual response.
        },
        save: () =>
          onSaveTaste({
            session: targetSession,
            slug: targetSlug,
            name: targetName,
            summary: activeTaste?.manifest.summary ?? "基于当前灵感自动提炼的个人设计规范。",
            sourceInspirationIds: mergePreservedSourceInspirationIds({
              existingIds: activeTaste?.manifest.sourceInspirationIds,
              loadedIds: corpusInspirations.map((i) => i.id),
              hasUnloadedPages: hasMoreInspirations,
            }),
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
    },
    [
      activePalette,
      activeSessionKey,
      activeTaste,
      canPersistTaste,
      corpusInspirations,
      currentTargetSlug,
      elevationScale,
      hasMoreInspirations,
      neutralWarmth,
      onSaveTaste,
      onShowStatusToast,
      radiusScale,
      resolvedSaveSession,
      spacingScale,
      swatchOverrides,
      workspaceReady,
    ],
  );
  executePersistRef.current = executePersist;
  flushPendingDebounceRef.current = () => {
    const pending = pendingDebounceRef.current;
    if (!pending) {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      return;
    }
    pendingDebounceRef.current = null;
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    void executePersistRef
      .current(pending.patch, pending.saveSeq)
      .then(pending.resolve, () => pending.resolve(false));
  };

  const persistUpdate = (
    patch: {
      spacingScale?: SpacingScale;
      radiusScale?: RadiusScale;
      elevationScale?: ElevationScale;
      neutralWarmth?: NeutralWarmth;
      swatchOverrides?: TasteSwatchOverrides;
      customNotes?: string;
    },
    immediate = false,
  ): Promise<boolean> => {
    if (!workspaceReady || !canPersistTaste || !resolvedSaveSession) {
      return Promise.resolve(false);
    }
    const saveSeq = ++saveSeqRef.current;
    const targetSessionKey = activeSessionKey;
    const targetSlug = currentTargetSlug;

    setOptimisticPatch((prev) => ({
      ...(prev?.sessionKey === targetSessionKey && prev?.slug === targetSlug
        ? prev
        : { sessionKey: targetSessionKey, slug: targetSlug }),
      ...(patch.spacingScale !== undefined ? { spacingScale: patch.spacingScale } : {}),
      ...(patch.radiusScale !== undefined ? { radiusScale: patch.radiusScale } : {}),
      ...(patch.elevationScale !== undefined ? { elevationScale: patch.elevationScale } : {}),
      ...(patch.neutralWarmth !== undefined ? { neutralWarmth: patch.neutralWarmth } : {}),
      ...(patch.swatchOverrides !== undefined ? { swatchOverrides: patch.swatchOverrides } : {}),
    }));

    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const superseded = pendingDebounceRef.current;
    if (superseded) {
      pendingDebounceRef.current = null;
      superseded.resolve(false);
    }

    // Immediate flush for first-time creation, personal rules, or when debounce disabled.
    if (immediate || activeTaste === null || saveDebounceMs <= 0 || typeof window === "undefined") {
      return executePersist(patch, saveSeq);
    }

    return new Promise((resolve) => {
      pendingDebounceRef.current = { patch, saveSeq, resolve };
      debounceTimerRef.current = window.setTimeout(() => {
        const pending = pendingDebounceRef.current;
        debounceTimerRef.current = null;
        pendingDebounceRef.current = null;
        if (!pending || pending.saveSeq !== saveSeq) {
          resolve(false);
          return;
        }
        void executePersist(patch, saveSeq).then(resolve);
      }, saveDebounceMs);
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
    const ok = await persistUpdate({ customNotes }, true);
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
    await persistUpdate({ customNotes }, true);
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
    customBoards.find((b) => b.slug === resolvedBoardSlug)?.name ?? "当前画板";
  const hasAnyOverride = Boolean(swatchOverrides?.primary || swatchOverrides?.background);

  if (!workspaceReady && !activeTaste && tastes.length === 0 && personalInspirations.length === 0) {
    return (
      <section className="rounded-[12px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] p-8 text-center">
        <div className="mx-auto flex size-11 items-center justify-center rounded-[10px] bg-[var(--bower-host-well)] text-[var(--bower-host-ink-3)]">
          <Sparkles className="size-5" />
        </div>
        <h2 className="display-voice mt-3 text-[16px] text-[var(--bower-host-ink)]">
          正在同步你的审美名片…
        </h2>
        <p className="mt-1 text-[12.5px] text-[var(--bower-host-ink-2)]">
          数据就绪后即可自由微调风格标尺。
        </p>
      </section>
    );
  }

  if (
    workspaceReady &&
    !activeTaste &&
    !isLoadingTaste &&
    tastes.length === 0 &&
    personalInspirations.length === 0
  ) {
    return (
      <section className="rounded-[12px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] p-8 text-center">
        <div className="mx-auto flex size-11 items-center justify-center rounded-[10px] bg-[var(--bower-host-accent-soft)] text-[var(--bower-host-accent)]">
          <Sparkles className="size-5" />
        </div>
        <h2 className="display-voice mt-3 text-[16px] text-[var(--bower-host-ink)]">
          收集 1 张灵感图即可点亮个人风格
        </h2>
        <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--bower-host-ink-2)]">
          拖入或粘贴图片后，系统会自动提炼色彩与结构特征，并生成可直接复制给 AI 的设计指南。
        </p>
      </section>
    );
  }

  const activeAccentDisplayHex = swatchOverrides?.primary
    ? getOrComputePaletteHex([swatchOverrides.primary])[0]
    : activePaletteHex[0];

  return (
    <div
      className={cn(
        layout === "page"
          ? "grid gap-5 lg:grid-cols-[400px_minmax(0,1fr)] lg:items-start"
          : "space-y-5",
      )}
    >
      <div className="min-w-0 space-y-4">
        {/* Top Scope & AI Action Bar */}
        <div className="space-y-2.5 border-b border-[var(--bower-host-border)] pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            {tastes.length > 1 && (
              <SmoothSelect
                value={activeTasteSlug}
                onValueChange={onSelectTasteSlug}
                options={tastes.map((t) => ({
                  value: t.slug,
                  label: t.name,
                  badge: t.isDemo ? "示范" : `v${t.version}`,
                }))}
                size="sm"
                ariaLabel="选择风格档"
                className="w-48"
              />
            )}

            {isDemoTaste ? (
              <span className="inline-flex h-7 items-center gap-1.5 rounded-[7px] bg-[var(--bower-host-accent-soft)] px-2.5 text-[12px] font-medium text-[var(--bower-host-accent-soft-ink)]">
                <Sparkles className="size-3.5" />
                <span className="tabular-nums">
                  语料：演练板示范 ({demoInspirations.length} 张 · 与个人隔离)
                </span>
              </span>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <SegmentedControl
                  options={[
                    { value: "all-personal" as const, label: "全部个人" },
                    {
                      value: "board" as const,
                      label: "当前画板",
                      disabled: customBoards.length === 0,
                    },
                  ]}
                  value={customBoards.length === 0 ? "all-personal" : corpusScope}
                  onValueChange={onCorpusScopeChange}
                  size="sm"
                  ariaLabel="灵感语料范围"
                  className="w-[184px]"
                />
                <span className="max-w-[200px] truncate text-[12px] tabular-nums text-[var(--bower-host-ink-2)]">
                  语料：
                  {corpusScope === "board" && customBoards.length > 0
                    ? `${activeCorpusBoardName} (${boardCorpusInspirations.length} 张)`
                    : `全部个人 (${personalInspirations.length} 张)`}
                </span>
                {corpusScope === "board" && customBoards.length > 1 && resolvedBoardSlug && (
                  <SmoothSelect
                    value={resolvedBoardSlug}
                    onValueChange={onSelectCorpusBoardSlug}
                    options={customBoards.map((b) => ({ value: b.slug, label: b.name }))}
                    size="sm"
                    ariaLabel="选择语料画板"
                    className="w-32"
                  />
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            {isDemoTaste ? (
              <span className="text-[12px] text-[var(--bower-host-ink-3)]">
                示范风格只读，收集 3 张个人灵感后可开启 AI 深度归纳
              </span>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant={activeEvidenceCount >= 3 ? "primary" : "soft"}
                  size="sm"
                  className="min-w-[132px]"
                  loading={distillingBusy}
                  disabled={activeEvidenceCount === 0 || !activeTaste || !canPersistTaste}
                  disabledReason={
                    activeEvidenceCount === 0
                      ? "请先收录至少 1 张灵感图"
                      : !canPersistTaste
                        ? "正在同步最新状态"
                        : undefined
                  }
                  onClick={() => {
                    if (workspaceReady && canPersistTaste && activeTaste) {
                      void onTriggerDistillation(
                        activeTaste,
                        corpusInspirations.filter((i) => !i.excludedFromTaste).map((i) => i.id),
                      );
                    }
                  }}
                >
                  <Sparkles className="size-3.5" />
                  <span>{distillingBusy ? "归纳中…" : "AI 深度蒸馏"}</span>
                </Button>

                {activeEvidenceCount < 3 && (
                  <span className="text-[11.5px] text-[var(--bower-host-ink-3)]">
                    满 3 张图可做多图规律归纳
                  </span>
                )}

                {hasPendingProposal && (
                  <Button variant="soft" size="sm" onClick={onOpenProposalDiff}>
                    <FileDiff className="size-3.5 text-[var(--bower-host-success)]" />
                    <span>查看建议变更</span>
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Primary Accent Swatch Bar */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[12.5px] font-medium text-[var(--bower-host-ink-2)]">
              主色锚点
            </span>
            {hasAnyOverride ? (
              <button
                type="button"
                disabled={!canPersistTaste}
                onClick={() => void persistUpdate({ swatchOverrides: {} }, true)}
                className="inline-flex cursor-pointer items-center gap-1 text-[11.5px] font-medium text-[var(--bower-host-accent)] hover:underline disabled:opacity-45"
              >
                <RotateCcw className="size-3" />
                <span>恢复自动提取</span>
              </button>
            ) : (
              <span className="text-[11.5px] text-[var(--bower-host-ink-3)]">点选原图色块锚定</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 rounded-[9px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-3 py-2">
            {activePalette.slice(0, 12).map((colorVal, idx) => {
              const hex = activePaletteHex[idx] ?? "#8E8E93";
              const active =
                activeAccentDisplayHex &&
                hex.toLowerCase() === activeAccentDisplayHex.toLowerCase();
              return (
                <button
                  key={`${colorVal}:${hex}`}
                  type="button"
                  disabled={!canPersistTaste}
                  aria-label={`选择色块 ${hex.toUpperCase()}`}
                  title={`设为主色 ${hex.toUpperCase()}`}
                  onClick={() =>
                    void persistUpdate(
                      { swatchOverrides: { ...swatchOverrides, primary: colorVal } },
                      true,
                    )
                  }
                  className={cn(
                    "size-5 cursor-pointer rounded-full border border-[var(--bower-host-anti-bleed)] transition-transform duration-150 hover:scale-110 disabled:cursor-not-allowed disabled:opacity-40",
                    active &&
                      "shadow-[0_0_0_2px_var(--bower-host-surface),0_0_0_3.5px_var(--bower-host-accent)]",
                  )}
                  style={{ backgroundColor: hex }}
                />
              );
            })}
            {activePalette.length === 0 && (
              <span className="text-[12px] text-[var(--bower-host-ink-3)]">暂无提取色块</span>
            )}
          </div>
        </div>

        {/* 4 Discrete Controls (Recessed equal-grid SegmentedControls) */}
        <div className="space-y-3.5">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-[var(--bower-host-ink-2)]">留白间距</span>
              <span className="font-mono text-[11.5px] tabular-nums text-[var(--bower-host-ink-3)]">
                {SPACING_OPTIONS.find((o) => o.value === spacingScale)?.label}
              </span>
            </div>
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
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-[var(--bower-host-ink-2)]">圆角气质</span>
              <span className="font-mono text-[11.5px] tabular-nums text-[var(--bower-host-ink-3)]">
                {RADIUS_OPTIONS.find((o) => o.value === radiusScale)?.label}
              </span>
            </div>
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
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-[var(--bower-host-ink-2)]">表面层级</span>
              <span className="font-mono text-[11.5px] text-[var(--bower-host-ink-3)]">
                {ELEVATION_OPTIONS.find((o) => o.value === elevationScale)?.label}
              </span>
            </div>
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
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-[var(--bower-host-ink-2)]">纸面色温</span>
              <span className="font-mono text-[11.5px] text-[var(--bower-host-ink-3)]">
                {WARMTH_OPTIONS.find((o) => o.value === neutralWarmth)?.label}
              </span>
            </div>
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

        {/* Contrast Guardrail */}
        <ContrastGuardBadge
          summary={contrastSummary}
          rows={derived.contrastAudit}
          showDetail={showContrastDetail}
          onToggleDetail={() => setShowContrastDetail((prev) => !prev)}
        />

        {/* Personal Principles (Do / Don't in plain Chinese) */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="label-voice">个人审美原则（自动附带给 AI）</span>
          </div>

          <div className="space-y-3 rounded-[10px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] p-3">
            {/* Do */}
            <div className="space-y-1.5">
              <div className="text-[12px] font-semibold text-[var(--bower-host-success)]">坚持</div>
              {personalRules.doRules.map((rule, idx) => (
                <div
                  key={rule}
                  className="flex items-center justify-between gap-2 rounded-[7px] bg-[var(--bower-host-well)] px-2.5 py-1.5 text-[12px]"
                >
                  <span className="min-w-0 flex-1 text-[var(--bower-host-ink)]">{rule}</span>
                  <button
                    type="button"
                    disabled={!canPersistTaste}
                    onClick={() => void handleRemoveRule("do", idx)}
                    aria-label="删除坚持原则"
                    className="cursor-pointer rounded-[4px] p-1 text-[var(--bower-host-ink-3)] hover:bg-[var(--bower-host-danger-soft)] hover:text-[var(--bower-host-danger)] disabled:opacity-40"
                  >
                    <Trash2 className="size-3" />
                  </button>
                </div>
              ))}
              <div className="flex items-center gap-1.5">
                <Input
                  inputSize="sm"
                  disabled={!canPersistTaste}
                  value={doDraft}
                  onChange={(e) => setDoDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleConfirmRule("do");
                    }
                  }}
                  placeholder="例如：保持单一清晰主色锚点…"
                  aria-label="新增坚持原则"
                  className="flex-1"
                />
                <Button
                  variant="soft"
                  size="sm"
                  disabled={!canPersistTaste || !doDraft.trim() || !activeTaste}
                  onClick={() => void handleConfirmRule("do")}
                  aria-label="添加坚持原则"
                >
                  <Plus className="size-3.5" />
                </Button>
              </div>
            </div>

            <div className="h-px bg-[var(--bower-host-border)]" />

            {/* Don't */}
            <div className="space-y-1.5">
              <div className="text-[12px] font-semibold text-[var(--bower-host-danger)]">避免</div>
              {personalRules.dontRules.map((rule, idx) => (
                <div
                  key={rule}
                  className="flex items-center justify-between gap-2 rounded-[7px] bg-[var(--bower-host-well)] px-2.5 py-1.5 text-[12px]"
                >
                  <span className="min-w-0 flex-1 text-[var(--bower-host-ink)]">{rule}</span>
                  <button
                    type="button"
                    disabled={!canPersistTaste}
                    onClick={() => void handleRemoveRule("dont", idx)}
                    aria-label="删除避免原则"
                    className="cursor-pointer rounded-[4px] p-1 text-[var(--bower-host-ink-3)] hover:bg-[var(--bower-host-danger-soft)] hover:text-[var(--bower-host-danger)] disabled:opacity-40"
                  >
                    <Trash2 className="size-3" />
                  </button>
                </div>
              ))}
              <div className="flex items-center gap-1.5">
                <Input
                  inputSize="sm"
                  disabled={!canPersistTaste}
                  value={dontDraft}
                  onChange={(e) => setDontDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleConfirmRule("dont");
                    }
                  }}
                  placeholder="例如：避免在卡片上堆叠多余边框…"
                  aria-label="新增避免原则"
                  className="flex-1"
                />
                <Button
                  variant="soft"
                  size="sm"
                  disabled={!canPersistTaste || !dontDraft.trim() || !activeTaste}
                  onClick={() => void handleConfirmRule("dont")}
                  aria-label="添加避免原则"
                >
                  <Plus className="size-3.5" />
                </Button>
              </div>
            </div>
          </div>
        </div>

        {/* Collapsible Export Preview & Format Picker */}
        <div className="rounded-[10px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowSpecCode((prev) => !prev)}
              className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] font-medium text-[var(--bower-host-ink-2)] hover:text-[var(--bower-host-ink)]"
            >
              <Lock className="size-3" />
              <span>{showSpecCode ? "收起导出规范原文" : "查看导出规范原文"}</span>
            </button>

            <div className="flex items-center gap-2">
              <SmoothSelect
                value={exportFormat}
                onValueChange={setExportFormat}
                options={[
                  { value: "agent", label: "设计规范 + 变量" },
                  { value: "tokens-json", label: "设计令牌 JSON" },
                ]}
                size="sm"
                ariaLabel="选择导出格式"
                className="w-36"
              />
              <CopyPromptButton
                variant={exportFormat === "tokens-json" ? "tokens-json" : "prompt"}
                label={exportFormat === "tokens-json" ? "复制 JSON" : "复制给 AI"}
                copiedLabel="已复制"
                tone="primary"
                size="sm"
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
                      ? "已复制设计令牌 JSON"
                      : "已复制个人设计规范与样式变量",
                  )
                }
                onCopyError={(message) => onShowStatusToast("error", "复制失败", message)}
              />
            </div>
          </div>

          {showSpecCode && (
            <pre className="mt-3 max-h-48 overflow-auto rounded-[8px] border border-[var(--bower-host-border)] bg-[var(--bower-host-well)] p-3 font-mono text-[11px] leading-relaxed text-[var(--bower-host-ink-2)]">
              {exportFormat === "tokens-json" ? exportTokensJson : autoSyncedSpec || exportCssVars}
            </pre>
          )}
        </div>
      </div>

      <div className={cn("min-w-0 space-y-5", layout === "page" && "lg:sticky lg:top-4")}>
        {/* Live Specimens + Independent Review Background Switcher */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="label-voice">实时风格标本</span>
            <SegmentedControl
              options={[
                { value: "light" as const, label: "浅底审片" },
                { value: "dark" as const, label: "暗底审片" },
              ]}
              value={reviewBg}
              onValueChange={setReviewBg}
              size="sm"
              ariaLabel="标本审片背景"
              className="w-[152px]"
            />
          </div>
          <LiveSpecimenSuite tokens={displayTokens} reviewBg={reviewBg} layout="compact" />
        </div>

        {/* Source Evidence Strip (noise toggle + per-image swatch override) */}
        {corpusInspirations.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="label-voice">参与提炼的灵感</span>
              <span className="text-[11.5px] tabular-nums text-[var(--bower-host-ink-3)]">
                有效 {activeEvidenceCount}/{corpusInspirations.length} 张
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {corpusInspirations.slice(0, 12).map((insp) => {
                const inspHexes = getOrComputePaletteHex(insp.paletteOklch);
                return (
                  <div
                    key={insp.id}
                    className={cn(
                      "flex flex-col gap-2 rounded-[9px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] p-2 transition-opacity duration-150",
                      insp.excludedFromTaste && "opacity-55",
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <img
                        src={resolveBridgeThumbUrl(
                          { media: { getThumbUrl, getBlobUrl: () => "" } },
                          insp.blobSha256,
                          96,
                        )}
                        alt={insp.title}
                        loading="lazy"
                        decoding="async"
                        className="size-10 shrink-0 rounded-[6px] border border-[var(--bower-host-anti-bleed)] object-contain bg-[var(--bower-host-well)]"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[12px] font-medium text-[var(--bower-host-ink)]">
                          {insp.title || "未命名灵感"}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5">
                          <Switch
                            size="sm"
                            checked={Boolean(insp.excludedFromTaste)}
                            disabled={!canPersistTaste}
                            onCheckedChange={(checked) => {
                              if (!workspaceReady || !canPersistTaste) {
                                return;
                              }
                              void onToggleInspirationNoise(insp.id, checked);
                            }}
                            ariaLabel={`降噪开关 ${insp.title}`}
                          />
                          <span className="inline-flex items-center gap-0.5 text-[11px] text-[var(--bower-host-ink-3)]">
                            <EyeOff className="size-3" />
                            <span>忽略</span>
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1">
                      {insp.paletteOklch.slice(0, 5).map((colorVal, cIdx) => {
                        const hex = inspHexes[cIdx] ?? "#8E8E93";
                        const isPopOpen =
                          selectedSwatchPopover?.inspId === insp.id &&
                          selectedSwatchPopover.color === colorVal;
                        return (
                          <Popover
                            key={colorVal}
                            open={isPopOpen}
                            onOpenChange={(next) =>
                              setSelectedSwatchPopover(
                                next ? { inspId: insp.id, color: colorVal } : null,
                              )
                            }
                            menuClassName="min-w-[144px] p-1"
                            ariaLabel="色块操作"
                            trigger={
                              <button
                                type="button"
                                disabled={!canPersistTaste}
                                onClick={() =>
                                  setSelectedSwatchPopover(
                                    isPopOpen ? null : { inspId: insp.id, color: colorVal },
                                  )
                                }
                                title={`选择 ${hex.toUpperCase()}`}
                                aria-label={`选择色块 ${hex.toUpperCase()}`}
                                className="size-4 cursor-pointer rounded-[4px] border border-[var(--bower-host-anti-bleed)] transition-transform duration-150 hover:scale-110 disabled:pointer-events-none disabled:opacity-45"
                                style={{ backgroundColor: hex }}
                              />
                            }
                          >
                            <div className="flex flex-col gap-0.5">
                              <button
                                type="button"
                                disabled={!canPersistTaste}
                                onClick={() => {
                                  setSelectedSwatchPopover(null);
                                  void persistUpdate(
                                    {
                                      swatchOverrides: {
                                        ...swatchOverrides,
                                        primary: colorVal,
                                      },
                                    },
                                    true,
                                  );
                                }}
                                className="h-7 cursor-pointer rounded-[6px] px-2 text-left text-[12px] font-medium text-[var(--bower-host-ink)] hover:bg-[var(--bower-host-well)]"
                              >
                                设为主色
                              </button>
                              <button
                                type="button"
                                disabled={!canPersistTaste}
                                onClick={() => {
                                  setSelectedSwatchPopover(null);
                                  void persistUpdate(
                                    {
                                      swatchOverrides: {
                                        ...swatchOverrides,
                                        background: colorVal,
                                      },
                                    },
                                    true,
                                  );
                                }}
                                className="h-7 cursor-pointer rounded-[6px] px-2 text-left text-[12px] font-medium text-[var(--bower-host-ink)] hover:bg-[var(--bower-host-well)]"
                              >
                                设为背景基准色
                              </button>
                            </div>
                          </Popover>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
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
        "rounded-[9px] border px-3 py-2.5",
        summary.allPassed
          ? "border-[var(--bower-host-success)]/30 bg-[var(--bower-host-success-soft)]"
          : "border-[var(--bower-host-border-strong)] bg-[var(--bower-host-warning-soft)]",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[12px] font-medium text-[var(--bower-host-ink)]">
          {summary.allPassed ? (
            <ShieldCheck className="size-4 shrink-0 text-[var(--bower-host-success)]" />
          ) : (
            <AlertTriangle className="size-4 shrink-0 text-[var(--bower-host-ink-2)]" />
          )}
          <span className="tabular-nums">{summary.headline}</span>
        </div>
        <button
          type="button"
          onClick={onToggleDetail}
          className="cursor-pointer text-[11.5px] font-medium text-[var(--bower-host-accent)] hover:underline"
        >
          {showDetail ? "收起明细" : "对比度明细"}
        </button>
      </div>

      {showDetail && (
        <div
          className={cn(
            "mt-2 space-y-1 border-t pt-2",
            summary.allPassed
              ? "border-[var(--bower-host-success)]/20"
              : "border-[var(--bower-host-border-strong)]",
          )}
        >
          {rows.map((row) => (
            <div
              key={row.pair}
              className="flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums"
            >
              <span className="truncate text-[var(--bower-host-ink-2)]">{row.pair}</span>
              <span className="inline-flex shrink-0 items-center gap-1 text-[var(--bower-host-ink)]">
                <span>{row.ratio.toFixed(2)}:1</span>
                {row.passed ? (
                  <CheckCircle2 className="size-3 text-[var(--bower-host-success)]" />
                ) : (
                  <>
                    <AlertTriangle className="size-3 text-[var(--bower-host-ink-2)]" />
                    <span className="text-[11px] text-[var(--bower-host-ink-2)]">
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
