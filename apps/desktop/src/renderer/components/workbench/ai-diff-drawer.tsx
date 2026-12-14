import {
  type AiTasteDistillationProposal,
  type ApplyTasteAiProposalInput,
  type DesignTokensDtcg,
  deriveTasteTokens,
  type TasteDetail,
  type VaultSessionRef,
} from "@bower/shared";
import { AlertTriangle, ArrowRight, Check, FileDiff, Sparkles, X } from "lucide-react";
import * as React from "react";
import { SmoothCheckbox } from "@/components/smoothui/smooth-switch";
import { LiveSpecimenSuite } from "@/components/workbench/live-specimens";
import { extractPersonalRulesForEditor, isSameVaultSession } from "@/lib/taste-helpers";
import { oklchToDisplayHex } from "@/lib/utils";

export interface PendingDistillationProposal {
  jobId?: string;
  targetSession: VaultSessionRef;
  targetSlug: string;
  targetInstanceUid: string;
  baseVersion: number;
  proposal: AiTasteDistillationProposal;
  sourceInspirationIds: string[];
}

export function evaluateProposalStaleness(
  pending: PendingDistillationProposal | null,
  liveSession: VaultSessionRef | null,
  liveTaste: TasteDetail | null,
): string | null {
  if (!pending) {
    return "当前没有待采纳的 AI 提案。";
  }
  if (!isSameVaultSession(liveSession, pending.targetSession)) {
    return "Vault 会话已切换或关闭，该历史提案已失效，请在新库中重新发起蒸馏。";
  }
  if (!liveTaste || liveTaste.manifest.slug !== pending.targetSlug) {
    return "目标 Taste 已被删除或未就绪，无法采纳该历史提案。";
  }
  if (liveTaste.manifest.instanceUid !== pending.targetInstanceUid) {
    return "目标 Taste 身份标识已变更（可能被删除后重建），该历史提案已过期。";
  }
  if (liveTaste.manifest.version !== pending.baseVersion) {
    return `目标 Taste 已从 v${pending.baseVersion} 更新至 v${liveTaste.manifest.version}，该历史提案已过期。`;
  }
  return null;
}

export function buildApplyProposalInput(params: {
  pending: PendingDistillationProposal;
  taste: TasteDetail | null;
  adoptNameSummary: boolean;
  adoptScales: boolean;
  adoptSwatches: boolean;
  selectedDoIndices: ReadonlySet<number>;
  selectedDontIndices: ReadonlySet<number>;
  tokens: DesignTokensDtcg;
  existingRules: { doRules: readonly string[]; dontRules: readonly string[] };
}): ApplyTasteAiProposalInput {
  const { pending, taste, existingRules } = params;
  const nextDo = [
    ...existingRules.doRules,
    ...pending.proposal.personalDo.filter(
      (item, idx) => params.selectedDoIndices.has(idx) && !existingRules.doRules.includes(item),
    ),
  ];
  const nextDont = [
    ...existingRules.dontRules,
    ...pending.proposal.personalDont.filter(
      (item, idx) => params.selectedDontIndices.has(idx) && !existingRules.dontRules.includes(item),
    ),
  ];
  const nextOverrides = params.adoptSwatches
    ? {
        primary:
          pending.proposal.primaryColorHexOrOklch ?? taste?.manifest.swatchOverrides?.primary,
        background:
          pending.proposal.backgroundColorHexOrOklch ?? taste?.manifest.swatchOverrides?.background,
      }
    : taste?.manifest.swatchOverrides;

  return {
    session: pending.targetSession,
    slug: pending.targetSlug,
    expectedInstanceUid: pending.targetInstanceUid,
    expectedVersion: pending.baseVersion,
    patch: {
      name: params.adoptNameSummary
        ? (pending.proposal.suggestedName ?? taste?.manifest.name)
        : undefined,
      summary: params.adoptNameSummary ? pending.proposal.summary : undefined,
      tags: params.adoptNameSummary ? pending.proposal.tags : undefined,
      sourceInspirationIds:
        pending.sourceInspirationIds.length > 0
          ? pending.sourceInspirationIds
          : (taste?.manifest.sourceInspirationIds ?? []),
      swatchOverrides: nextOverrides,
      tokens: params.tokens,
      personalDo: nextDo,
      personalDont: nextDont,
    },
  };
}

export interface AiDiffDrawerProps {
  open: boolean;
  onClose: () => void;
  taste: TasteDetail | null;
  pendingProposal: PendingDistillationProposal | null;
  session: VaultSessionRef | null;
  onApplyProposal: (input: ApplyTasteAiProposalInput) => Promise<void>;
}

export function AiDiffDrawer({
  open,
  onClose,
  taste,
  pendingProposal,
  session,
  onApplyProposal,
}: AiDiffDrawerProps) {
  const proposal = pendingProposal?.proposal ?? null;
  const [adoptNameSummary, setAdoptNameSummary] = React.useState(true);
  const [adoptScales, setAdoptScales] = React.useState(true);
  const [adoptSwatches, setAdoptSwatches] = React.useState(true);
  const [selectedDoIndices, setSelectedDoIndices] = React.useState<Set<number>>(new Set());
  const [selectedDontIndices, setSelectedDontIndices] = React.useState<Set<number>>(new Set());
  const [applying, setApplying] = React.useState(false);

  React.useEffect(() => {
    if (!open || !proposal) return;
    setAdoptNameSummary(true);
    setAdoptScales(true);
    setAdoptSwatches(
      Boolean(proposal.primaryColorHexOrOklch || proposal.backgroundColorHexOrOklch),
    );
    setSelectedDoIndices(new Set(proposal.personalDo.map((_, idx) => idx)));
    setSelectedDontIndices(new Set(proposal.personalDont.map((_, idx) => idx)));
  }, [open, proposal]);

  const previewDerived = React.useMemo(() => {
    if (!proposal) return null;
    const nextOverrides = adoptSwatches
      ? {
          primary: proposal.primaryColorHexOrOklch ?? taste?.manifest.swatchOverrides?.primary,
          background:
            proposal.backgroundColorHexOrOklch ?? taste?.manifest.swatchOverrides?.background,
        }
      : taste?.manifest.swatchOverrides;

    const palette: string[] = [];
    if (nextOverrides?.primary) palette.push(nextOverrides.primary);
    if (nextOverrides?.background) palette.push(nextOverrides.background);

    return deriveTasteTokens({
      paletteOklch: palette,
      swatchOverrides: nextOverrides,
      spacingScale: adoptScales
        ? proposal.spacingScale
        : (taste?.tokens.spacingScale ?? "balanced"),
      radiusScale: adoptScales ? proposal.radiusScale : (taste?.tokens.radiusScale ?? "restrained"),
      elevationScale: adoptScales
        ? proposal.elevationScale
        : (taste?.tokens.elevationScale ?? "glass"),
      neutralWarmth: adoptScales
        ? proposal.neutralWarmth
        : (taste?.tokens.neutralWarmth ?? "neutral"),
    });
  }, [adoptScales, adoptSwatches, proposal, taste]);

  if (!open || !pendingProposal || !proposal || !previewDerived) {
    return null;
  }

  const staleReason = evaluateProposalStaleness(pendingProposal, session, taste);
  const existingRules = taste
    ? extractPersonalRulesForEditor(taste.designMd)
    : { doRules: [], dontRules: [] };

  const toggleIndex = (set: Set<number>, setter: (next: Set<number>) => void, idx: number) => {
    const next = new Set(set);
    if (next.has(idx)) next.delete(idx);
    else next.add(idx);
    setter(next);
  };

  const handleApply = async () => {
    if (staleReason !== null) return;
    setApplying(true);
    try {
      await onApplyProposal(
        buildApplyProposalInput({
          pending: pendingProposal,
          taste,
          adoptNameSummary,
          adoptScales,
          adoptSwatches,
          selectedDoIndices,
          selectedDontIndices,
          tokens: previewDerived.tokens,
          existingRules,
        }),
      );
      onClose();
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[2px]">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="AI 审美蒸馏 Diff 提案"
        className="flex h-full w-full max-w-2xl flex-col border-l border-border bg-card shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 items-center justify-center rounded-xl bg-primary/12 text-primary">
              <FileDiff className="size-4" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold">AI 审美蒸馏 Diff 提案</h2>
              <p className="text-[11.5px] text-muted-foreground">
                目标 Taste：{taste?.manifest.name ?? pendingProposal.targetSlug} (提案基线 v
                {pendingProposal.baseVersion}) · 按需勾选采纳项
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭 Diff 提案抽屉"
            className="flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {staleReason && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-[12px] text-amber-800 dark:text-amber-300"
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="space-y-0.5">
                <div className="font-semibold">提案已过期，禁止采纳</div>
                <div>{staleReason}</div>
              </div>
            </div>
          )}

          <SmoothCheckbox
            checked={adoptNameSummary}
            onCheckedChange={setAdoptNameSummary}
            label={`采纳风格摘要与标签${proposal.suggestedName ? `（${proposal.suggestedName}）` : ""}`}
            description={proposal.summary}
          />

          <SmoothCheckbox
            checked={adoptScales}
            onCheckedChange={setAdoptScales}
            label="采纳离散标尺建议"
            description={
              <span className="inline-flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                <span>
                  {taste
                    ? `${taste.tokens.spacingScale}/${taste.tokens.radiusScale}/${taste.tokens.elevationScale}/${taste.tokens.neutralWarmth}`
                    : `base v${pendingProposal.baseVersion}`}
                </span>
                <ArrowRight className="size-3" />
                <span className="font-semibold text-primary">
                  {proposal.spacingScale}/{proposal.radiusScale}/{proposal.elevationScale}/
                  {proposal.neutralWarmth}
                </span>
              </span>
            }
          />

          {(proposal.primaryColorHexOrOklch || proposal.backgroundColorHexOrOklch) && (
            <SmoothCheckbox
              checked={adoptSwatches}
              onCheckedChange={setAdoptSwatches}
              label="采纳主色与背景基准色提案"
              description={
                <span className="mt-1 flex flex-wrap items-center gap-3">
                  {proposal.primaryColorHexOrOklch && (
                    <span className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                      <span
                        className="size-3.5 rounded-full border border-black/15"
                        style={{
                          backgroundColor: oklchToDisplayHex(proposal.primaryColorHexOrOklch),
                        }}
                      />
                      主色 {proposal.primaryColorHexOrOklch}
                    </span>
                  )}
                  {proposal.backgroundColorHexOrOklch && (
                    <span className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                      <span
                        className="size-3.5 rounded-full border border-black/15"
                        style={{
                          backgroundColor: oklchToDisplayHex(proposal.backgroundColorHexOrOklch),
                        }}
                      />
                      底色 {proposal.backgroundColorHexOrOklch}
                    </span>
                  )}
                </span>
              }
            />
          )}

          {proposal.personalDo.length > 0 && (
            <div className="space-y-2">
              <div className="text-[12px] font-semibold text-success">
                新增 Personal Do 规则 ({selectedDoIndices.size}/{proposal.personalDo.length})
              </div>
              {proposal.personalDo.map((rule, idx) => (
                <SmoothCheckbox
                  key={rule}
                  checked={selectedDoIndices.has(idx)}
                  onCheckedChange={() => toggleIndex(selectedDoIndices, setSelectedDoIndices, idx)}
                  label={rule}
                />
              ))}
            </div>
          )}

          {proposal.personalDont.length > 0 && (
            <div className="space-y-2">
              <div className="text-[12px] font-semibold text-destructive">
                新增 Personal Don&apos;t 规则 ({selectedDontIndices.size}/
                {proposal.personalDont.length})
              </div>
              {proposal.personalDont.map((rule, idx) => (
                <SmoothCheckbox
                  key={rule}
                  checked={selectedDontIndices.has(idx)}
                  onCheckedChange={() =>
                    toggleIndex(selectedDontIndices, setSelectedDontIndices, idx)
                  }
                  label={rule}
                />
              ))}
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-muted-foreground">
              <Sparkles className="size-3.5 text-primary" />
              <span>采纳后活体组件预览</span>
            </div>
            <LiveSpecimenSuite tokens={previewDerived.tokens} layout="compact" />
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-border px-5 py-4">
          <span className="font-mono text-[11px] text-muted-foreground">
            乐观锁版本校验：基线 v{pendingProposal.baseVersion}
            {taste ? ` / 当前 v${taste.manifest.version}` : ""}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-xl border border-border bg-surface px-3.5 py-2 text-[12.5px] font-medium hover:bg-muted"
            >
              暂不采纳
            </button>
            <button
              type="button"
              disabled={applying || staleReason !== null}
              onClick={() => void handleApply()}
              className="smooth-button-primary inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-4 py-2 text-[12.5px] font-medium disabled:opacity-45"
            >
              <Check className="size-3.5" />
              <span>{applying ? "正在写入…" : "采纳已选提案"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
