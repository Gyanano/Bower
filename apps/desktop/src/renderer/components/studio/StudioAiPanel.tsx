import type { ComponentDetail, InspirationMeta, MediaKind } from "@bower/shared";
import { AlertCircle, Check, Code2, FileDiff, RefreshCw, Sparkles, XCircle } from "lucide-react";
import * as React from "react";
import { CopyPromptButton } from "@/components/smoothui/copy-prompt-button";
import {
  computeComponentCodeDiff,
  formatComponentCodeDiff,
  formatStudioAiError,
  getStudioProposal,
  getStudioProposalPreview,
  readErrorCode,
  STUDIO_AI_MAX_SOURCES,
  STUDIO_AI_TEXT_MAX_CHARS,
  StudioAiController,
  type StudioAiControllerOptions,
  type StudioAiState,
  sanitizeStudioAiText,
  studioAiRunClassName,
} from "@/components/studio/studio-ai";
import {
  hydrateAiJobRecord,
  hydrateComponentAiProposal,
  inferInspirationMediaKind,
  isTrimmedAiProposalCode,
} from "@/lib/host-bridge-adapter";
import { cn } from "@/lib/utils";

export function useStudioAi(options: StudioAiControllerOptions): {
  controller: StudioAiController;
  state: StudioAiState;
} {
  const optionsRef = React.useRef(options);
  optionsRef.current = options;
  const [controller] = React.useState(
    () =>
      new StudioAiController({
        bridge: options.bridge,
        getSession: async () => (await optionsRef.current.getSession?.()) ?? null,
        getComponent: () => optionsRef.current.getComponent?.() ?? null,
        getTasteSlug: () => optionsRef.current.getTasteSlug?.() ?? "",
        getEditGeneration: optionsRef.current.getEditGeneration
          ? () => optionsRef.current.getEditGeneration?.() ?? 0
          : undefined,
        onShowStatusToast: (tone, title, subtitle) =>
          optionsRef.current.onShowStatusToast?.(tone, title, subtitle),
        onOpenAiKeyDrawer: (reasonHint) => optionsRef.current.onOpenAiKeyDrawer?.(reasonHint),
        onProposalAccepted: (detail, context) =>
          optionsRef.current.onProposalAccepted?.(detail, context),
      }),
  );
  const [state, setState] = React.useState<StudioAiState>(() => controller.getState());
  React.useEffect(() => {
    setState(controller.getState());
    const unsubscribe = controller.subscribe(setState);
    controller.attach();
    void controller.refreshKeyStatus();
    void controller.loadSources();
    return () => {
      unsubscribe();
      controller.dispose();
    };
  }, [controller]);
  return { controller, state };
}

function mediaKindLabel(kind: MediaKind): string {
  if (kind === "video") {
    return "视频";
  }
  if (kind === "gif") {
    return "动态图";
  }
  return "图片";
}

function titleForSource(source: InspirationMeta): string {
  const trimmed = source.title?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : source.id;
}

export function StudioAiRunBadge({ isAiRunning, label }: { isAiRunning: boolean; label?: string }) {
  return (
    <span
      data-ai-state={isAiRunning ? "running" : "idle"}
      className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--bower-host-ink-2)]"
    >
      <span
        className={studioAiRunClassName(
          "relative inline-grid size-4 shrink-0 place-items-center rounded-full",
          isAiRunning,
        )}
      >
        <Sparkles className="size-3" />
      </span>
      {label ?? (isAiRunning ? "AI 正在生成…" : "AI 空闲")}
    </span>
  );
}

export interface StudioAiPanelProps {
  controller: StudioAiController;
  state: StudioAiState;
  component: ComponentDetail | null;
  onShowStatusToast: (tone: "success" | "error" | "info", title: string, subtitle?: string) => void;
  seedSourceId?: string | null;
  onCreateManualFromSources?: (sourceIds: string[]) => void;
  creatingManualDraft?: boolean;
}

export function StudioAiPanel({
  controller,
  state,
  component,
  onShowStatusToast,
  seedSourceId = null,
  onCreateManualFromSources,
  creatingManualDraft = false,
}: StudioAiPanelProps) {
  const [viewMode, setViewMode] = React.useState<"diff" | "code">("diff");
  const proposal = getStudioProposal(state);
  const proposalPreview = getStudioProposalPreview(state);
  const beforeCode = component?.code ?? "";
  const diff = React.useMemo(
    () => computeComponentCodeDiff(beforeCode, proposal?.code ?? ""),
    [beforeCode, proposal?.code],
  );
  const diffText = React.useMemo(() => formatComponentCodeDiff(diff.lines), [diff.lines]);
  const reconcileNotice = React.useMemo(() => {
    if (!state.keyStatusLoaded || state.keyConfigured) {
      return null;
    }
    return "尚未配置 AI 密钥；手工新建、预览、编辑与导出不受影响，点击 AI 按钮时按需配置。";
  }, [state.keyConfigured, state.keyStatusLoaded]);
  const showAiError =
    Boolean(state.error) && !(reconcileNotice && /未配置.*密钥|API\s*Key/i.test(state.error ?? ""));

  React.useEffect(() => {
    if (!proposal) {
      setViewMode("diff");
    }
  }, [proposal]);

  React.useEffect(() => {
    if (!seedSourceId || state.sources.length === 0) {
      return;
    }
    if (!state.sources.some((source) => source.id === seedSourceId)) {
      return;
    }
    if (state.selectedSourceIds.includes(seedSourceId)) {
      return;
    }
    controller.setSelectedSourceIds([seedSourceId]);
  }, [controller, seedSourceId, state.selectedSourceIds, state.sources]);

  const isRunning = state.isAiRunning;
  const selectionFull = state.selectedSourceIds.length >= STUDIO_AI_MAX_SOURCES;
  const canReplicate =
    !isRunning &&
    !state.startingJob &&
    state.selectedSourceIds.length > 0 &&
    state.brief.trim().length > 0;
  const canRefine =
    !isRunning && !state.startingJob && Boolean(component) && state.instruction.trim().length > 0;
  const replicateLabel = component ? "AI 复刻此组件" : "AI 复刻为新组件";

  return (
    <section className="space-y-3 rounded-[9px] border border-[var(--bower-host-border)] bg-[var(--bower-host-well)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Sparkles className="size-3.5 shrink-0 text-[var(--bower-host-accent)]" />
          <h4 className="truncate text-[12px] font-semibold text-[var(--bower-host-ink)]">
            AI 复刻与微调
          </h4>
        </div>
        <StudioAiRunBadge
          isAiRunning={isRunning}
          label={isRunning ? "AI 正在生成…" : proposal ? "提案已就绪" : "AI 空闲"}
        />
      </div>

      {reconcileNotice && (
        <div className="rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-3 py-2 text-[11px] text-[var(--bower-host-ink-2)]">
          {reconcileNotice}
        </div>
      )}

      {showAiError && (
        <div
          role="alert"
          className="rounded-[7px] bg-[var(--bower-host-danger-soft)] px-3 py-2 text-[12px] text-[var(--bower-host-danger)]"
        >
          {state.error}
        </div>
      )}

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-[var(--bower-host-ink-2)]">
            参考素材（图片 / 动态图 / 视频，最多 {STUDIO_AI_MAX_SOURCES} 个）
          </span>
          <button
            type="button"
            onClick={() => {
              void controller.loadSources();
            }}
            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[6px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-2 text-[11px] text-[var(--bower-host-ink-2)] outline-none transition-colors duration-150 hover:border-[var(--bower-host-border-strong)] focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
          >
            <RefreshCw className="size-3" />
            刷新素材
          </button>
        </div>
        {state.sourcesLoading ? (
          <div className="rounded-[7px] bg-[var(--bower-host-surface)] px-3 py-2 text-[11px] text-[var(--bower-host-ink-3)]">
            正在载入素材…
          </div>
        ) : state.sources.length === 0 ? (
          <div className="rounded-[7px] bg-[var(--bower-host-surface)] px-3 py-2 text-[11px] text-[var(--bower-host-ink-3)]">
            暂无可选素材，请先收集灵感图片或视频。
          </div>
        ) : (
          <fieldset
            className="m-0 flex max-h-40 min-w-0 flex-wrap gap-1.5 overflow-auto border-0 p-0"
            aria-label="选择参考素材"
          >
            {state.sources.map((source) => {
              const kind = inferInspirationMediaKind(source);
              const selected = state.selectedSourceIds.includes(source.id);
              const disabled = Boolean(source.isDemo) || (!selected && selectionFull);
              return (
                <button
                  key={source.id}
                  type="button"
                  aria-pressed={selected}
                  disabled={disabled}
                  onClick={() => controller.toggleSource(source.id)}
                  className={cn(
                    "inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-[6px] border px-2 py-1 text-left text-[11px] outline-none transition-colors duration-150 focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)] disabled:pointer-events-none disabled:opacity-45",
                    selected
                      ? "border-transparent bg-[var(--bower-host-selected-bg)] text-[var(--bower-host-selected-ink)]"
                      : "border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] text-[var(--bower-host-ink-2)] hover:border-[var(--bower-host-border-strong)]",
                  )}
                  title={titleForSource(source)}
                >
                  {selected && <Check className="size-3 shrink-0" />}
                  <span className="truncate">{titleForSource(source)}</span>
                  <span className="shrink-0 rounded-[4px] bg-[var(--bower-host-recess)] px-1 text-[10px] text-[var(--bower-host-ink-3)]">
                    {mediaKindLabel(kind)}
                  </span>
                  {source.isDemo && (
                    <span className="shrink-0 text-[10px] text-[var(--bower-host-ink-3)]">
                      示范
                    </span>
                  )}
                </button>
              );
            })}
          </fieldset>
        )}
      </div>

      <label className="flex flex-col gap-1 text-[11px] text-[var(--bower-host-ink-2)]">
        一句话复刻说明
        <textarea
          value={state.brief}
          maxLength={STUDIO_AI_TEXT_MAX_CHARS}
          rows={2}
          placeholder="例如：做一个磁吸光标的暗色按钮，带弹性回弹"
          onChange={(event) => controller.setBrief(event.target.value)}
          className="w-full resize-y rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] p-2.5 text-[12px] leading-relaxed text-[var(--bower-host-ink)] outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
        />
        <span className="self-end font-mono text-[10px] tabular-nums text-[var(--bower-host-ink-3)]">
          {state.brief.length} / {STUDIO_AI_TEXT_MAX_CHARS}
        </span>
      </label>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!canReplicate}
          onClick={() => {
            void controller.startReplication({ target: component });
          }}
          className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] border border-transparent bg-[var(--bower-host-accent)] px-2.5 text-[12px] font-medium text-[var(--bower-host-accent-fg)] outline-none transition-colors duration-150 hover:bg-[var(--bower-host-accent-hover)] disabled:pointer-events-none disabled:opacity-45 focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
        >
          <span
            className={studioAiRunClassName(
              "relative inline-grid size-4 shrink-0 place-items-center rounded-full",
              isRunning,
            )}
          >
            <Sparkles className="size-3.5" />
          </span>
          {component ? replicateLabel : "AI 复刻为新组件"}
        </button>
        {onCreateManualFromSources && state.selectedSourceIds.length > 0 && (
          <button
            type="button"
            disabled={creatingManualDraft}
            onClick={() => onCreateManualFromSources(state.selectedSourceIds)}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-2.5 text-[12px] font-medium text-[var(--bower-host-ink)] outline-none transition-colors duration-150 hover:border-[var(--bower-host-accent)] hover:bg-[var(--bower-host-surface-hover)] disabled:pointer-events-none disabled:opacity-45 focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
          >
            {creatingManualDraft ? "创建中…" : "基于此参考新建组件"}
          </button>
        )}
        {isRunning && state.activeJob && (
          <button
            type="button"
            onClick={() => {
              void controller.cancelActiveJob();
            }}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-2.5 text-[12px] text-[var(--bower-host-ink-2)] outline-none transition-colors duration-150 hover:border-[var(--bower-host-danger)] focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
          >
            <XCircle className="size-3.5" />
            取消任务
          </button>
        )}
      </div>

      {proposal && state.proposalJob && (
        <div className="space-y-3 rounded-[8px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <FileDiff className="size-3.5 shrink-0 text-[var(--bower-host-accent)]" />
                <span className="truncate text-[12px] font-semibold text-[var(--bower-host-ink)]">
                  AI 提案 v
                  {state.proposalJob.targetBaseVersion
                    ? state.proposalJob.targetBaseVersion + 1
                    : 1}
                </span>
              </div>
              <p className="mt-1 text-[12px] leading-relaxed text-[var(--bower-host-ink-2)]">
                {proposal.summary}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {proposal.aestheticTags.slice(0, 12).map((tag) => (
                <span
                  key={tag}
                  className="inline-flex h-6 items-center rounded-[6px] border border-[var(--bower-host-border)] bg-[var(--bower-host-well)] px-2 text-[11px] text-[var(--bower-host-ink-2)]"
                >
                  #{tag}
                </span>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--bower-host-ink-3)]">
            <span>运行依赖：{proposal.runtimeDeps.join("、")}</span>
            {proposal.designNotes && <span>· {proposal.designNotes}</span>}
          </div>

          {proposal.warnings.length > 0 && (
            <ul className="space-y-1 rounded-[7px] bg-[var(--bower-host-well)] px-3 py-2 text-[11px] text-[var(--bower-host-ink-2)]">
              {proposal.warnings.map((warning) => (
                <li key={warning}>提示：{warning}</li>
              ))}
            </ul>
          )}

          <div className="rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-well)] px-3 py-2 text-[11px] text-[var(--bower-host-ink-2)]">
            {state.proposalCompileError ? (
              <span role="alert" className="text-[var(--bower-host-danger)]">
                {state.proposalCompileError}
              </span>
            ) : proposalPreview ? (
              <span>提案已在封闭预览区加载（缓存 {proposalPreview.cacheKey.slice(0, 10)}）</span>
            ) : (
              <span>正在准备提案预览…</span>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1 rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-well)] p-0.5">
              <button
                type="button"
                aria-pressed={viewMode === "diff"}
                onClick={() => setViewMode("diff")}
                className={cn(
                  "inline-flex h-7 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11px] outline-none focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]",
                  viewMode === "diff"
                    ? "bg-[var(--bower-host-selected-bg)] text-[var(--bower-host-selected-ink)]"
                    : "text-[var(--bower-host-ink-2)]",
                )}
              >
                <FileDiff className="size-3" />
                变更对比
              </button>
              <button
                type="button"
                aria-pressed={viewMode === "code"}
                onClick={() => setViewMode("code")}
                className={cn(
                  "inline-flex h-7 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11px] outline-none focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]",
                  viewMode === "code"
                    ? "bg-[var(--bower-host-selected-bg)] text-[var(--bower-host-selected-ink)]"
                    : "text-[var(--bower-host-ink-2)]",
                )}
              >
                <Code2 className="size-3" />
                完整源码
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[10px] tabular-nums text-[var(--bower-host-ink-3)]">
                +{diff.additions} / -{diff.removals}
              </span>
              <CopyPromptButton
                variant="compact"
                tone="primary"
                label="复制代码"
                copiedLabel="已复制"
                size="xs"
                text={proposal.code}
                onCopied={() => onShowStatusToast("success", "已复制提案源码")}
                onCopyError={(message) => onShowStatusToast("error", "复制失败", message)}
              />
            </div>
          </div>

          {viewMode === "diff" ? (
            <pre className="max-h-64 overflow-auto rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-well)] p-3 font-mono text-[11px] leading-relaxed text-[var(--bower-host-ink-2)]">
              {diffText}
            </pre>
          ) : (
            <pre className="max-h-64 overflow-auto rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-well)] p-3 font-mono text-[11px] leading-relaxed text-[var(--bower-host-ink-2)]">
              {proposal.code}
            </pre>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={state.applyingProposal || isRunning}
              onClick={() => {
                void controller.acceptProposal(state.proposalJob);
              }}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] border border-transparent bg-[var(--bower-host-accent)] px-2.5 text-[12px] font-medium text-[var(--bower-host-accent-fg)] outline-none transition-colors duration-150 hover:bg-[var(--bower-host-accent-hover)] disabled:pointer-events-none disabled:opacity-45 focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
            >
              <Check className="size-3.5" />
              {state.applyingProposal ? "正在存入…" : "采纳存入我的组件库"}
            </button>
            <button
              type="button"
              disabled={!component || isRunning || state.startingJob}
              onClick={() => {
                void controller.startRefine({ component });
              }}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-well)] px-2.5 text-[12px] text-[var(--bower-host-ink)] outline-none transition-colors duration-150 hover:border-[var(--bower-host-accent)] disabled:pointer-events-none disabled:opacity-45 focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
            >
              <Sparkles className="size-3.5" />
              继续 AI 二次微调
            </button>
            <button
              type="button"
              disabled={isRunning}
              onClick={() => controller.dismissProposal()}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-2.5 text-[12px] text-[var(--bower-host-ink-2)] outline-none transition-colors duration-150 hover:border-[var(--bower-host-border-strong)] disabled:pointer-events-none disabled:opacity-45 focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
            >
              <XCircle className="size-3.5" />
              暂不采纳
            </button>
          </div>
        </div>
      )}

      <div className="space-y-2 rounded-[8px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] p-3">
        <label className="flex flex-col gap-1 text-[11px] text-[var(--bower-host-ink-2)]">
          继续 AI 二次微调意见
          <textarea
            value={state.instruction}
            maxLength={STUDIO_AI_TEXT_MAX_CHARS}
            rows={2}
            placeholder="例如：把按钮圆角改小，并让回弹更克制"
            onChange={(event) => controller.setInstruction(event.target.value)}
            className="w-full resize-y rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-well)] p-2.5 text-[12px] leading-relaxed text-[var(--bower-host-ink)] outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
          />
          <span className="self-end font-mono text-[10px] tabular-nums text-[var(--bower-host-ink-3)]">
            {state.instruction.length} / {STUDIO_AI_TEXT_MAX_CHARS}
          </span>
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!canRefine}
            onClick={() => {
              void controller.startRefine({ component });
            }}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-2.5 text-[12px] font-medium text-[var(--bower-host-ink)] outline-none transition-colors duration-150 hover:border-[var(--bower-host-accent)] disabled:pointer-events-none disabled:opacity-45 focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
          >
            <Sparkles className="size-3.5" />
            继续 AI 二次微调
          </button>
          {!component && (
            <span className="text-[11px] text-[var(--bower-host-ink-3)]">
              请先选择一个已保存组件后再继续微调。
            </span>
          )}
        </div>
      </div>

      {state.activeJob && (
        <div className="flex items-center gap-2 text-[11px] text-[var(--bower-host-ink-3)]">
          <AlertCircle className="size-3 shrink-0" />
          <span className="truncate">
            当前任务：{state.activeJob.kind === "component-replication" ? "复刻" : "微调"} ·{" "}
            {state.activeJob.status === "queued" ? "排队中" : "生成中"}
          </span>
        </div>
      )}
    </section>
  );
}

export function normalizeStudioAiError(error: unknown): string {
  return formatStudioAiError(error);
}

export function normalizeStudioAiInput(raw: string): string {
  return sanitizeStudioAiText(raw);
}

export function readStudioAiErrorCode(error: unknown): string {
  return readErrorCode(error);
}

export function hydrateStudioAiJob(rawJob: Parameters<typeof hydrateAiJobRecord>[0]) {
  return hydrateAiJobRecord(rawJob);
}

export function hydrateStudioAiProposal(
  rawProposal: Parameters<typeof hydrateComponentAiProposal>[0],
) {
  return hydrateComponentAiProposal(rawProposal);
}

export function isStudioAiTrimmedCode(code: string): boolean {
  return isTrimmedAiProposalCode(code);
}
