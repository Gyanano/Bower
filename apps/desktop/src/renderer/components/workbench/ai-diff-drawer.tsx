import type {
  AiTasteDistillationProposal,
  ApplyTasteAiProposalInput,
  DesignTokensDtcg,
  TasteDetail,
  VaultSessionRef,
} from "@bower/shared";
import { AlertTriangle, ArrowRight, Check, FileDiff, Sparkles } from "lucide-react";
import * as React from "react";
import { Button, Checkbox, Drawer } from "@/components/ui";
import { LiveSpecimenSuite } from "@/components/workbench/live-specimens";
import { getOrComputePaletteHex } from "@/lib/host-bridge-adapter";
import {
  deriveTasteTokensCached,
  extractPersonalRulesForEditor,
  isSameVaultSession,
} from "@/lib/taste-helpers";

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
    return "当前没有待采纳的风格建议。";
  }
  if (!isSameVaultSession(liveSession, pending.targetSession)) {
    return "本地库已切换或关闭，该历史建议已失效，请重新归纳。";
  }
  if (!liveTaste || liveTaste.manifest.slug !== pending.targetSlug) {
    return "目标风格已不存在或未就绪，无法采纳此建议。";
  }
  if (liveTaste.manifest.instanceUid !== pending.targetInstanceUid) {
    return "目标风格已重新创建，该历史建议已过期。";
  }
  if (liveTaste.manifest.version !== pending.baseVersion) {
    return `目标风格已从 v${pending.baseVersion} 更新至 v${liveTaste.manifest.version}，该历史建议已过期。`;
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

  // P2-15: memoize candidate token derivation with cached helper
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

    return deriveTasteTokensCached({
      paletteOklch: palette,
      swatchOverrides: nextOverrides,
      spacingScale: adoptScales
        ? proposal.spacingScale
        : (taste?.tokens.spacingScale ?? "balanced"),
      radiusScale: adoptScales ? proposal.radiusScale : (taste?.tokens.radiusScale ?? "restrained"),
      elevationScale: adoptScales
        ? proposal.elevationScale
        : (taste?.tokens.elevationScale ?? "flat"),
      neutralWarmth: adoptScales ? proposal.neutralWarmth : (taste?.tokens.neutralWarmth ?? "warm"),
    });
  }, [adoptScales, adoptSwatches, proposal, taste]);

  if (!open || !pendingProposal || !proposal || !previewDerived) {
    return null;
  }

  const staleReason = evaluateProposalStaleness(pendingProposal, session, taste);
  const existingRules = taste
    ? extractPersonalRulesForEditor(taste.designMd)
    : { doRules: [], dontRules: [] };

  const primarySwatchHex = proposal.primaryColorHexOrOklch
    ? (getOrComputePaletteHex([proposal.primaryColorHexOrOklch])[0] ?? "#8E8E93")
    : null;
  const bgSwatchHex = proposal.backgroundColorHexOrOklch
    ? (getOrComputePaletteHex([proposal.backgroundColorHexOrOklch])[0] ?? "#F7F7F8")
    : null;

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
    <Drawer
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      title="AI 风格归纳建议"
      description={`目标：${taste?.manifest.name ?? pendingProposal.targetSlug} (基线 v${pendingProposal.baseVersion}) · 按需勾选采纳项`}
      ariaLabel="AI 风格建议审阅抽屉"
      headerBadge={<FileDiff className="size-4 text-[var(--bower-host-accent)]" />}
      side="right"
      size="lg"
      footer={
        <>
          <span className="font-mono text-[11.5px] tabular-nums text-[var(--bower-host-ink-3)]">
            基线 v{pendingProposal.baseVersion}
            {taste ? ` / 当前 v${taste.manifest.version}` : ""}
          </span>
          <div className="flex items-center gap-2">
            <Button variant="soft" size="sm" onClick={onClose}>
              暂不采纳
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={applying}
              disabled={staleReason !== null}
              className="min-w-[120px]"
              onClick={() => void handleApply()}
            >
              <Check className="size-3.5" />
              <span>{applying ? "写入中…" : "采纳已选提案"}</span>
            </Button>
          </div>
        </>
      }
    >
      <div className="space-y-4">
        {staleReason && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-[10px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-warning-soft)] px-3.5 py-2.5 text-[12px] text-[var(--bower-host-ink)]"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[var(--bower-host-ink-2)]" />
            <div className="space-y-0.5">
              <div className="font-semibold">提案已过期，禁止采纳</div>
              <div>{staleReason}</div>
            </div>
          </div>
        )}

        <Checkbox
          checked={adoptNameSummary}
          onCheckedChange={setAdoptNameSummary}
          label={`采纳风格摘要与标签${proposal.suggestedName ? `（${proposal.suggestedName}）` : ""}`}
          description={proposal.summary}
        />

        <Checkbox
          checked={adoptScales}
          onCheckedChange={setAdoptScales}
          label="采纳风格标尺建议"
          description={
            <span className="inline-flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
              <span>
                {taste
                  ? `${taste.tokens.spacingScale} / ${taste.tokens.radiusScale} / ${taste.tokens.elevationScale} / ${taste.tokens.neutralWarmth}`
                  : `基线 v${pendingProposal.baseVersion}`}
              </span>
              <ArrowRight className="size-3" />
              <span className="font-semibold text-[var(--bower-host-accent)]">
                {proposal.spacingScale} / {proposal.radiusScale} / {proposal.elevationScale} /{" "}
                {proposal.neutralWarmth}
              </span>
            </span>
          }
        />

        {(primarySwatchHex || bgSwatchHex) && (
          <Checkbox
            checked={adoptSwatches}
            onCheckedChange={setAdoptSwatches}
            label="采纳主色与背景基准色建议"
            description={
              <span className="mt-1 flex flex-wrap items-center gap-3">
                {primarySwatchHex && (
                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                    <span
                      className="size-3.5 rounded-full border border-[var(--bower-host-anti-bleed)]"
                      style={{ backgroundColor: primarySwatchHex }}
                    />
                    主色 {primarySwatchHex.toUpperCase()}
                  </span>
                )}
                {bgSwatchHex && (
                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                    <span
                      className="size-3.5 rounded-full border border-[var(--bower-host-anti-bleed)]"
                      style={{ backgroundColor: bgSwatchHex }}
                    />
                    底色 {bgSwatchHex.toUpperCase()}
                  </span>
                )}
              </span>
            }
          />
        )}

        {proposal.personalDo.length > 0 && (
          <div className="space-y-2">
            <div className="text-[12px] font-semibold text-[var(--bower-host-success)]">
              新增坚持原则 ({selectedDoIndices.size}/{proposal.personalDo.length})
            </div>
            {proposal.personalDo.map((rule, idx) => (
              <Checkbox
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
            <div className="text-[12px] font-semibold text-[var(--bower-host-danger)]">
              新增避免原则 ({selectedDontIndices.size}/{proposal.personalDont.length})
            </div>
            {proposal.personalDont.map((rule, idx) => (
              <Checkbox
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
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--bower-host-ink-2)]">
            <Sparkles className="size-3.5 text-[var(--bower-host-accent)]" />
            <span>采纳后效果预览</span>
          </div>
          <LiveSpecimenSuite tokens={previewDerived.tokens} layout="compact" />
        </div>
      </div>
    </Drawer>
  );
}
