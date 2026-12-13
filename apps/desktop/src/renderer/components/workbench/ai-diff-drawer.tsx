import {
  type AiTasteDistillationProposal,
  type ApplyTasteAiProposalInput,
  deriveTasteTokens,
  type TasteDetail,
  type VaultSessionRef,
} from "@bower/shared";
import { ArrowRight, Check, FileDiff, Sparkles, X } from "lucide-react";
import * as React from "react";
import { SmoothCheckbox } from "@/components/smoothui/smooth-switch";
import { LiveSpecimenSuite } from "@/components/workbench/live-specimens";
import { extractPersonalRulesForEditor } from "@/lib/taste-helpers";
import { oklchToDisplayHex } from "@/lib/utils";

export interface AiDiffDrawerProps {
  open: boolean;
  onClose: () => void;
  taste: TasteDetail | null;
  proposal: AiTasteDistillationProposal | null;
  sourceInspirationIds: string[];
  session: VaultSessionRef | null;
  onApplyProposal: (input: ApplyTasteAiProposalInput) => Promise<void>;
}

export function AiDiffDrawer({
  open,
  onClose,
  taste,
  proposal,
  sourceInspirationIds,
  session,
  onApplyProposal,
}: AiDiffDrawerProps) {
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
    if (!taste || !proposal) return null;
    const nextOverrides = adoptSwatches
      ? {
          primary: proposal.primaryColorHexOrOklch ?? taste.manifest.swatchOverrides?.primary,
          background:
            proposal.backgroundColorHexOrOklch ?? taste.manifest.swatchOverrides?.background,
        }
      : taste.manifest.swatchOverrides;

    const palette: string[] = [];
    if (nextOverrides?.primary) palette.push(nextOverrides.primary);
    if (nextOverrides?.background) palette.push(nextOverrides.background);

    return deriveTasteTokens({
      paletteOklch: palette,
      swatchOverrides: nextOverrides,
      spacingScale: adoptScales ? proposal.spacingScale : taste.tokens.spacingScale,
      radiusScale: adoptScales ? proposal.radiusScale : taste.tokens.radiusScale,
      elevationScale: adoptScales ? proposal.elevationScale : taste.tokens.elevationScale,
      neutralWarmth: adoptScales ? proposal.neutralWarmth : taste.tokens.neutralWarmth,
    });
  }, [adoptScales, adoptSwatches, proposal, taste]);

  if (!open || !taste || !proposal || !previewDerived) {
    return null;
  }

  const existingRules = extractPersonalRulesForEditor(taste.designMd);

  const toggleIndex = (set: Set<number>, setter: (next: Set<number>) => void, idx: number) => {
    const next = new Set(set);
    if (next.has(idx)) next.delete(idx);
    else next.add(idx);
    setter(next);
  };

  const handleApply = async () => {
    if (!session || !taste.manifest.instanceUid) return;
    setApplying(true);
    try {
      const nextDo = [
        ...existingRules.doRules,
        ...proposal.personalDo.filter(
          (item, idx) => selectedDoIndices.has(idx) && !existingRules.doRules.includes(item),
        ),
      ];
      const nextDont = [
        ...existingRules.dontRules,
        ...proposal.personalDont.filter(
          (item, idx) => selectedDontIndices.has(idx) && !existingRules.dontRules.includes(item),
        ),
      ];

      const nextOverrides = adoptSwatches
        ? {
            primary: proposal.primaryColorHexOrOklch ?? taste.manifest.swatchOverrides?.primary,
            background:
              proposal.backgroundColorHexOrOklch ?? taste.manifest.swatchOverrides?.background,
          }
        : taste.manifest.swatchOverrides;

      await onApplyProposal({
        session,
        slug: taste.manifest.slug,
        expectedInstanceUid: taste.manifest.instanceUid,
        expectedVersion: taste.manifest.version,
        patch: {
          name: adoptNameSummary ? (proposal.suggestedName ?? taste.manifest.name) : undefined,
          summary: adoptNameSummary ? proposal.summary : undefined,
          tags: adoptNameSummary ? proposal.tags : undefined,
          sourceInspirationIds:
            sourceInspirationIds.length > 0
              ? sourceInspirationIds
              : taste.manifest.sourceInspirationIds,
          swatchOverrides: nextOverrides,
          tokens: previewDerived.tokens,
          personalDo: nextDo,
          personalDont: nextDont,
        },
      });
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
                目标 Taste：{taste.manifest.name} (v{taste.manifest.version}) · 按需勾选采纳项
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
                  {taste.tokens.spacingScale}/{taste.tokens.radiusScale}/
                  {taste.tokens.elevationScale}/{taste.tokens.neutralWarmth}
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
            乐观锁版本校验：v{taste.manifest.version}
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
              disabled={applying || !session || !taste.manifest.instanceUid}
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
