import type {
  BowerHostBridge,
  CompileComponentPreviewResult,
  ComponentDetail,
  ComponentMeta,
  ComponentPreviewBackground,
  ComponentPreviewParams,
  ComponentPublication,
  TasteDetail,
  TasteManifest,
  UpsertComponentInput,
  VaultSessionRef,
} from "@bower/shared";
import { Download, RefreshCw, Save } from "lucide-react";
import * as React from "react";
import { ComponentCodePanel } from "@/components/studio/ComponentCodePanel";
import { PreviewControls } from "@/components/studio/PreviewControls";
import { normalizePublication, PublicationPanel } from "@/components/studio/PublicationPanel";
import { SandboxPreview, type SandboxPreviewStatus } from "@/components/studio/SandboxPreview";
import { StudioAiPanel, useStudioAi } from "@/components/studio/StudioAiPanel";
import {
  getStudioProposal,
  getStudioProposalPreview,
  type StudioAiBridgeLike,
} from "@/components/studio/studio-ai";

export const DEFAULT_PREVIEW_PARAMS: ComponentPreviewParams = {
  viewport: { width: 720, height: 480 },
  background: "taste",
  scale: 1,
  defaultProps: {},
  autoplay: true,
  respectReducedMotion: true,
};

const STAGE_BACKGROUND: Record<ComponentPreviewBackground, string> = {
  taste: "var(--bower-host-well)",
  host: "var(--bower-host-surface)",
  light: "#f8f5ef",
  dark: "#09090b",
};

export function parseComponentTags(raw: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of raw.split(/[,，\n]/)) {
    const trimmed = part.trim();
    if (!trimmed || trimmed.length > 64 || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    tags.push(trimmed);
    if (tags.length >= 24) {
      break;
    }
  }
  return tags;
}

export function buildComponentUpsertInput(params: {
  meta: ComponentMeta;
  code: string;
  name?: string;
  summary?: string;
  tagsText?: string;
  previewParams?: ComponentPreviewParams;
  publication?: ComponentPublication;
  tasteSlug?: string;
  session?: VaultSessionRef | null;
  expectedVersion?: number;
  expectedInstanceUid?: string;
  createOnly?: boolean;
  isNew?: boolean;
}): UpsertComponentInput {
  const { meta } = params;
  const trimmedName = params.name?.trim();
  const trimmedSummary = params.summary?.trim();
  const tags = params.tagsText !== undefined ? parseComponentTags(params.tagsText) : meta.tags;
  const createOnly = Boolean(params.createOnly ?? params.isNew);
  const expectedInstanceUid = params.expectedInstanceUid ?? meta.instanceUid;
  return {
    slug: meta.slug,
    ...(meta.instanceUid ? { instanceUid: meta.instanceUid } : {}),
    ...(params.session ? { session: params.session } : {}),
    createOnly,
    ...(!createOnly
      ? {
          ...(params.expectedVersion !== undefined
            ? { expectedVersion: params.expectedVersion }
            : { expectedVersion: meta.version }),
          ...(expectedInstanceUid ? { expectedInstanceUid } : {}),
        }
      : {}),
    name: trimmedName && trimmedName.length > 0 ? trimmedName.slice(0, 120) : meta.name,
    category: meta.category,
    ...((params.tasteSlug ?? meta.tasteSlug)
      ? { tasteSlug: params.tasteSlug ?? meta.tasteSlug }
      : {}),
    sourceInspirationIds: [...meta.sourceInspirationIds],
    ...(trimmedSummary ? { summary: trimmedSummary.slice(0, 1000) } : {}),
    ...(tags !== undefined ? { tags: [...tags] } : {}),
    ...(meta.origin ? { origin: meta.origin } : {}),
    ...(meta.runtimeDeps ? { runtimeDeps: [...meta.runtimeDeps] } : {}),
    ...((params.previewParams ?? meta.previewParams)
      ? { previewParams: params.previewParams ?? meta.previewParams }
      : {}),
    ...(meta.aiReplication ? { aiReplication: meta.aiReplication } : {}),
    ...((params.publication ?? meta.publication)
      ? { publication: params.publication ?? meta.publication }
      : {}),
    ...(meta.isStarterTemplate !== undefined ? { isStarterTemplate: meta.isStarterTemplate } : {}),
    ...(meta.isDemo !== undefined ? { isDemo: meta.isDemo } : {}),
    status: meta.status,
    code: params.code,
  };
}

function readErrorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : "";
  }
  return "";
}

export function formatStudioError(error: unknown): string {
  const code = readErrorCode(error);
  const fallbackMessage = error instanceof Error ? error.message : String(error ?? "");
  if (code === "VERSION_CONFLICT") {
    return "组件版本已更新，请重新载入后再保存";
  }
  if (code === "ENTITY_INSTANCE_MISMATCH") {
    return "组件实例已变化，请重新载入后再保存";
  }
  if (code === "COMPONENT_SOURCE_INVALID" || code === "COMPONENT_IMPORT_NOT_ALLOWED") {
    return fallbackMessage || "组件源码未通过本地安全校验";
  }
  if (code === "COMPONENT_COMPILE_FAILED") {
    const details =
      error && typeof error === "object" && "details" in error
        ? (error as { details?: unknown }).details
        : undefined;
    const errors =
      details && typeof details === "object" && "errors" in details
        ? (details as { errors?: unknown }).errors
        : undefined;
    if (Array.isArray(errors) && errors.length > 0) {
      const first = errors[0] as {
        text?: unknown;
        location?: { line?: unknown; column?: unknown } | null;
      };
      const text = typeof first?.text === "string" ? first.text : fallbackMessage;
      const line =
        first?.location && typeof first.location.line === "number" ? first.location.line : null;
      const column =
        first?.location && typeof first.location.column === "number" ? first.location.column : null;
      if (line !== null) {
        return `预览编译失败（第 ${line} 行${column !== null ? `，第 ${column} 列` : ""}）：${text}`;
      }
      return `预览编译失败：${text}`;
    }
    return fallbackMessage || "预览编译失败";
  }
  return fallbackMessage || "操作失败";
}

export function isComponentEditorOwner(
  currentSlug: string | null | undefined,
  targetSlug: string | null | undefined,
): boolean {
  return (currentSlug ?? "") === (targetSlug ?? "");
}

export interface ComponentStudioProps {
  component: ComponentDetail | null;
  bridge?: Partial<BowerHostBridge> | null;
  activeTaste: TasteDetail | null;
  tasteOptions: readonly TasteManifest[];
  activeTasteSlug: string;
  onSelectTasteSlug: (slug: string) => void;
  onShowStatusToast: (tone: "success" | "error" | "info", title: string, subtitle?: string) => void;
  onComponentUpdated?: (detail: ComponentDetail) => void;
  onSelectComponentSlug?: (slug: string) => void;
  onOpenAiKeyDrawer?: (reasonHint?: string) => void;
  hostTheme?: "light" | "dark";
  session?: VaultSessionRef | null;
  prefillSourceId?: string | null;
}

export function ComponentStudio({
  component,
  bridge,
  activeTaste,
  tasteOptions,
  activeTasteSlug,
  onSelectTasteSlug,
  onShowStatusToast,
  onComponentUpdated,
  onSelectComponentSlug,
  onOpenAiKeyDrawer,
  session = null,
  prefillSourceId = null,
}: ComponentStudioProps) {
  const [savedDetail, setSavedDetail] = React.useState<ComponentDetail | null>(component);
  const [draftCode, setDraftCode] = React.useState(component?.code ?? "");
  const [draftName, setDraftName] = React.useState(component?.meta.name ?? "");
  const [draftSummary, setDraftSummary] = React.useState(component?.meta.summary ?? "");
  const [draftTagsText, setDraftTagsText] = React.useState((component?.meta.tags ?? []).join("，"));
  const [previewParams, setPreviewParams] = React.useState<ComponentPreviewParams>(
    component?.meta.previewParams ?? DEFAULT_PREVIEW_PARAMS,
  );
  const [publication, setPublication] = React.useState<ComponentPublication>(
    normalizePublication(component?.meta.publication),
  );
  const [previewResult, setPreviewResult] = React.useState<CompileComponentPreviewResult | null>(
    null,
  );
  const [compileError, setCompileError] = React.useState<string | null>(null);
  const [compiling, setCompiling] = React.useState(false);
  const [previewStatus, setPreviewStatus] = React.useState<SandboxPreviewStatus>("loading");
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const [exporting, setExporting] = React.useState(false);
  const [exportError, setExportError] = React.useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = React.useState(0);
  const saveInFlightRef = React.useRef(false);

  const latestDetail = savedDetail ?? component;
  const latestDetailRef = React.useRef<ComponentDetail | null>(latestDetail);
  latestDetailRef.current = latestDetail;
  const activeTasteSlugRef = React.useRef(activeTasteSlug);
  activeTasteSlugRef.current = activeTasteSlug;
  const componentSlug = component?.meta.slug ?? "";
  const componentSlugRef = React.useRef(componentSlug);
  componentSlugRef.current = componentSlug;

  const { controller: aiController, state: aiState } = useStudioAi({
    bridge: bridge as StudioAiBridgeLike,
    getComponent: () => latestDetailRef.current,
    getTasteSlug: () => activeTasteSlugRef.current || latestDetailRef.current?.meta.tasteSlug || "",
    onShowStatusToast,
    onOpenAiKeyDrawer,
    onProposalAccepted: (detail, context) => {
      if (!isComponentEditorOwner(componentSlugRef.current, context.initiatingComponentSlug)) {
        onComponentUpdated?.(detail);
        return;
      }
      setSavedDetail(detail);
      setDraftCode(detail.code);
      setDraftName(detail.meta.name);
      setDraftSummary(detail.meta.summary ?? "");
      setDraftTagsText((detail.meta.tags ?? []).join("，"));
      setPreviewParams(detail.meta.previewParams ?? DEFAULT_PREVIEW_PARAMS);
      setPublication(normalizePublication(detail.meta.publication));
      setCompileError(null);
      setSaveError(null);
      setRefreshNonce((value) => value + 1);
      onComponentUpdated?.(detail);
      if (detail.meta.slug !== component?.meta.slug) {
        onSelectComponentSlug?.(detail.meta.slug);
      }
    },
  });
  React.useEffect(() => {
    aiController.dismissProposal();
    if (componentSlug) {
      aiController.setSelectedSourceIds(latestDetailRef.current?.meta.sourceInspirationIds ?? []);
    }
  }, [aiController, componentSlug]);

  React.useEffect(() => {
    setSavedDetail(component);
    setDraftCode(component?.code ?? "");
    setDraftName(component?.meta.name ?? "");
    setDraftSummary(component?.meta.summary ?? "");
    setDraftTagsText((component?.meta.tags ?? []).join("，"));
    setPreviewParams(component?.meta.previewParams ?? DEFAULT_PREVIEW_PARAMS);
    setPublication(normalizePublication(component?.meta.publication));
    setPreviewResult(null);
    setCompileError(null);
    setSaveError(null);
    setPreviewStatus("loading");
  }, [component]);

  const compilePreview = bridge?.components?.compilePreview;

  React.useEffect(() => {
    if (!component || typeof compilePreview !== "function") {
      setPreviewResult(null);
      setCompileError(null);
      setCompiling(false);
      return;
    }
    const code = draftCode.trim().length > 0 ? draftCode : component.code;
    const delayMs = refreshNonce > 0 ? 30 : 180;
    let cancelled = false;
    const timer = setTimeout(() => {
      setCompiling(true);
      compilePreview({
        ...(session ? { session } : {}),
        slug: component.meta.slug,
        code,
        runtimeDeps: component.meta.runtimeDeps,
        previewParams,
        tasteSlug: activeTasteSlug || component.meta.tasteSlug,
        forceRecompile: false,
      })
        .then((result) => {
          if (cancelled) {
            return;
          }
          setPreviewResult(result);
          setCompileError(null);
          setPreviewStatus("loading");
        })
        .catch((error: unknown) => {
          if (cancelled) {
            return;
          }
          setPreviewResult(null);
          setCompileError(formatStudioError(error));
        })
        .finally(() => {
          if (!cancelled) {
            setCompiling(false);
          }
        });
    }, delayMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [component, compilePreview, draftCode, previewParams, activeTasteSlug, refreshNonce, session]);

  const displayedDetail = savedDetail ?? component;

  if (!displayedDetail) {
    return (
      <div className="space-y-3">
        <section className="flex h-24 items-center justify-center rounded-[9px] bg-[var(--bower-host-well)] p-4 text-center text-[12px] text-[var(--bower-host-ink-3)]">
          请从左侧选择组件以打开预览与复制面板，或直接使用 AI 复刻生成新组件
        </section>
        <StudioAiPanel
          controller={aiController}
          state={aiState}
          component={null}
          onShowStatusToast={onShowStatusToast}
          seedSourceId={prefillSourceId}
        />
      </div>
    );
  }

  const parsedTags = parseComponentTags(draftTagsText);
  const copyMeta: ComponentMeta = {
    ...displayedDetail.meta,
    name: draftName.trim() || displayedDetail.meta.name,
    summary: draftSummary.trim() || undefined,
    tags: parsedTags,
    previewParams,
    publication,
  };
  const copyDetail: ComponentDetail = { meta: copyMeta, code: draftCode };
  const canSave =
    Boolean(bridge) &&
    typeof bridge?.components?.upsert === "function" &&
    !saving &&
    !aiState.applyingProposal &&
    draftCode.trim().length > 0;

  const handleSave = async () => {
    if (!displayedDetail || !bridge || typeof bridge.components?.upsert !== "function") {
      return;
    }
    if (saving || saveInFlightRef.current || aiState.applyingProposal) {
      return;
    }
    saveInFlightRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      let resolvedSession = session;
      if (!resolvedSession && bridge.vault && typeof bridge.vault.getStatus === "function") {
        const status = await bridge.vault.getStatus();
        if (status.isOpen && status.vaultInstanceKey) {
          resolvedSession = {
            vaultInstanceKey: status.vaultInstanceKey,
            vaultEpoch: status.vaultEpoch,
          };
        }
      }
      if (!resolvedSession) {
        throw new Error("本地库尚未就绪，请稍后再试");
      }
      if (!displayedDetail.meta.instanceUid) {
        throw new Error("组件实例信息已变化，请重新载入后再保存");
      }
      const input = buildComponentUpsertInput({
        meta: displayedDetail.meta,
        code: draftCode,
        name: draftName,
        summary: draftSummary,
        tagsText: draftTagsText,
        previewParams,
        publication,
        tasteSlug: activeTasteSlug || displayedDetail.meta.tasteSlug,
        session: resolvedSession,
        expectedVersion: displayedDetail.meta.version,
        expectedInstanceUid: displayedDetail.meta.instanceUid,
        createOnly: false,
      });
      const detail = await bridge.components.upsert(input);
      if (isComponentEditorOwner(componentSlugRef.current, displayedDetail.meta.slug)) {
        setSavedDetail(detail);
      }
      onComponentUpdated?.(detail);
      onShowStatusToast("success", "组件已保存", `${detail.meta.name} · v${detail.meta.version}`);
    } catch (error) {
      const message = formatStudioError(error);
      setSaveError(message);
      onShowStatusToast("error", "保存组件失败", message);
    } finally {
      saveInFlightRef.current = false;
      setSaving(false);
    }
  };

  const handleExport = async () => {
    if (!displayedDetail || typeof bridge?.components?.exportBundle !== "function" || exporting) {
      return;
    }
    setExporting(true);
    setExportError(null);
    try {
      let resolvedSession = session;
      if (!resolvedSession && bridge.vault && typeof bridge.vault.getStatus === "function") {
        const status = await bridge.vault.getStatus();
        if (status.isOpen && status.vaultInstanceKey) {
          resolvedSession = {
            vaultInstanceKey: status.vaultInstanceKey,
            vaultEpoch: status.vaultEpoch,
          };
        }
      }
      if (!resolvedSession) {
        throw new Error("本地库尚未就绪，请稍后再试");
      }
      const result = await bridge.components.exportBundle({
        session: resolvedSession,
        slug: displayedDetail.meta.slug,
      });
      onShowStatusToast("success", "静态预览包已导出", result.exportDir);
    } catch (error) {
      const message = formatStudioError(error);
      setExportError(message);
      onShowStatusToast("error", "导出静态预览包失败", message);
    } finally {
      setExporting(false);
    }
  };

  const scaledWidth = Math.max(160, Math.round(previewParams.viewport.width * previewParams.scale));
  const scaledHeight = Math.max(
    120,
    Math.round(previewParams.viewport.height * previewParams.scale),
  );
  const aiProposal = getStudioProposal(aiState);
  const aiProposalPreview = getStudioProposalPreview(aiState);
  const proposalVisible = Boolean(aiProposal && aiState.proposalJob);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-[13px] font-semibold text-[var(--bower-host-ink)]">
              {draftName.trim() || displayedDetail.meta.name}
            </h3>
            <span className="rounded-[5px] bg-[var(--bower-host-recess)] px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-[var(--bower-host-ink-2)]">
              v{displayedDetail.meta.version}
            </span>
          </div>
          <p className="mt-0.5 font-mono text-[11px] text-[var(--bower-host-ink-3)]">
            {displayedDetail.meta.slug}
            {activeTaste ? ` · ${activeTaste.manifest.name}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {tasteOptions.length > 0 && (
            <select
              aria-label="预览使用的风格"
              value={activeTasteSlug}
              onChange={(event) => onSelectTasteSlug(event.target.value)}
              className="h-8 rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-2 text-[12px] text-[var(--bower-host-ink)] outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
            >
              {tasteOptions.map((taste) => (
                <option key={taste.slug} value={taste.slug}>
                  {taste.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => setRefreshNonce((value) => value + 1)}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-2.5 text-[12px] font-medium text-[var(--bower-host-ink)] outline-none transition-colors duration-150 hover:bg-[var(--bower-host-surface-hover)] focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
          >
            <RefreshCw className="size-3.5" />
            重新预览
          </button>
          <button
            type="button"
            disabled={typeof bridge?.components?.exportBundle !== "function" || exporting}
            title={
              typeof bridge?.components?.exportBundle !== "function"
                ? "当前环境暂不支持静态导出"
                : "选择目录导出离线可打开的静态预览包"
            }
            onClick={() => {
              void handleExport();
            }}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-2.5 text-[12px] font-medium text-[var(--bower-host-ink)] outline-none transition-colors duration-150 hover:bg-[var(--bower-host-surface-hover)] disabled:pointer-events-none disabled:opacity-45 focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
          >
            <Download className="size-3.5" />
            {exporting ? "导出中…" : "导出静态预览包"}
          </button>
          <button
            type="button"
            disabled={!canSave}
            onClick={() => {
              void handleSave();
            }}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] border border-transparent bg-[var(--bower-host-accent)] px-2.5 text-[12px] font-medium text-[var(--bower-host-accent-fg)] outline-none transition-colors duration-150 hover:bg-[var(--bower-host-accent-hover)] disabled:pointer-events-none disabled:opacity-45 focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
          >
            <Save className="size-3.5" />
            {saving ? "保存中…" : "保存组件"}
          </button>
        </div>
      </div>

      {(saveError || exportError) && (
        <div
          role="alert"
          className="rounded-[7px] bg-[var(--bower-host-danger-soft)] px-3 py-2 text-[12px] text-[var(--bower-host-danger)]"
        >
          {saveError ?? exportError}
        </div>
      )}

      <div className="grid gap-2 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-[11px] text-[var(--bower-host-ink-2)]">
          组件名称
          <input
            type="text"
            value={draftName}
            maxLength={120}
            onChange={(event) => setDraftName(event.target.value)}
            className="h-8 rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-2.5 text-[12px] text-[var(--bower-host-ink)] outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-[var(--bower-host-ink-2)]">
          审美标签（逗号分隔）
          <input
            type="text"
            value={draftTagsText}
            onChange={(event) => setDraftTagsText(event.target.value)}
            className="h-8 rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-2.5 text-[12px] text-[var(--bower-host-ink)] outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-[var(--bower-host-ink-2)] sm:col-span-2">
          一句话说明
          <input
            type="text"
            value={draftSummary}
            maxLength={1000}
            onChange={(event) => setDraftSummary(event.target.value)}
            className="h-8 rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-2.5 text-[12px] text-[var(--bower-host-ink)] outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
          />
        </label>
      </div>

      <div className="space-y-2 rounded-[9px] border border-[var(--bower-host-border)] bg-[var(--bower-host-well)] p-3">
        <PreviewControls params={previewParams} onChange={setPreviewParams} />
        <div
          className="overflow-auto rounded-[9px] border border-[var(--bower-host-border)] p-3"
          style={{ background: STAGE_BACKGROUND[previewParams.background] }}
        >
          <div className="mx-auto" style={{ width: scaledWidth, height: scaledHeight }}>
            <div
              style={{
                width: previewParams.viewport.width,
                height: previewParams.viewport.height,
                transform: `scale(${previewParams.scale})`,
                transformOrigin: "top left",
              }}
            >
              {proposalVisible ? (
                aiProposalPreview ? (
                  <SandboxPreview
                    cacheKey={aiProposalPreview.cacheKey}
                    previewUrl={aiProposalPreview.previewUrl}
                    title={`${aiProposalPreview.summary} 预览`}
                    active
                    onStatusChange={(status) => {
                      setPreviewStatus(status);
                    }}
                  />
                ) : aiState.proposalCompileError ? (
                  <div
                    role="alert"
                    className="flex h-full w-full items-center justify-center rounded-[7px] bg-[var(--bower-host-danger-soft)] p-4 text-center text-[12px] text-[var(--bower-host-danger)]"
                  >
                    {aiState.proposalCompileError}
                  </div>
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-[12px] text-[var(--bower-host-ink-3)]">
                    正在准备 AI 提案预览…
                  </div>
                )
              ) : compileError ? (
                <div
                  role="alert"
                  className="flex h-full w-full items-center justify-center rounded-[7px] bg-[var(--bower-host-danger-soft)] p-4 text-center text-[12px] text-[var(--bower-host-danger)]"
                >
                  {compileError}
                </div>
              ) : previewResult ? (
                <SandboxPreview
                  cacheKey={previewResult.cacheKey}
                  previewUrl={previewResult.previewUrl}
                  title={`${displayedDetail.meta.name} 预览`}
                  active
                  onStatusChange={(status, message) => {
                    setPreviewStatus(status);
                    if (status === "error" && message) {
                      setCompileError(null);
                    }
                  }}
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-[12px] text-[var(--bower-host-ink-3)]">
                  {compiling || typeof compilePreview === "function"
                    ? "正在准备预览…"
                    : "当前环境暂不可预览"}
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--bower-host-ink-3)]">
          <span>
            {proposalVisible
              ? aiProposalPreview
                ? "AI 提案预览已就绪"
                : aiState.proposalCompileError
                  ? "AI 提案预览失败"
                  : "正在编译 AI 提案预览…"
              : compiling
                ? "正在编译预览…"
                : previewStatus === "ready"
                  ? "预览已就绪"
                  : previewStatus === "error"
                    ? "预览运行出错"
                    : previewResult
                      ? `缓存 ${previewResult.cacheKey.slice(0, 12)} · ${Math.round(previewResult.durationMs)} ms`
                      : "尚无预览"}
          </span>
          {proposalVisible && aiProposalPreview ? (
            <span className="font-mono tabular-nums">AI 提案预览</span>
          ) : previewResult && !proposalVisible ? (
            <span className="font-mono tabular-nums">
              {Math.max(1, Math.round(previewResult.bundleBytes / 1024))} KiB
            </span>
          ) : null}
        </div>
      </div>

      <StudioAiPanel
        controller={aiController}
        state={aiState}
        component={displayedDetail}
        onShowStatusToast={onShowStatusToast}
        seedSourceId={prefillSourceId}
      />

      <label className="flex flex-col gap-1 text-[11px] text-[var(--bower-host-ink-2)]">
        组件源码
        <textarea
          value={draftCode}
          spellCheck={false}
          onChange={(event) => setDraftCode(event.target.value)}
          className="min-h-44 w-full resize-y rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] p-3 font-mono text-[11px] leading-relaxed text-[var(--bower-host-ink-2)] outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
        />
      </label>

      <ComponentCodePanel detail={copyDetail} onShowStatusToast={onShowStatusToast} />

      <PublicationPanel
        publication={publication}
        componentSlug={displayedDetail.meta.slug}
        onChange={setPublication}
      />
    </div>
  );
}
