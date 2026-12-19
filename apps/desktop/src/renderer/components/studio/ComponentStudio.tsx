import {
  type BowerHostBridge,
  type CompileComponentPreviewResult,
  type ComponentDetail,
  type ComponentMeta,
  type ComponentPreviewBackground,
  type ComponentPreviewParams,
  type ComponentPublication,
  formatMediaSessionKey,
  type InspirationMeta,
  type TasteDetail,
  type TasteManifest,
  tryParseColorToOklch,
  type UpsertComponentInput,
  type VaultSessionRef,
} from "@bower/shared";
import { Code2, Columns2, Download, Pause, Play, RefreshCw, Save, Upload } from "lucide-react";
import * as React from "react";
import { type PublicationSourceRef, useWorkshopSource } from "@/components/lab/publication-source";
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
import {
  hydrateInspiration,
  type InspirationViewItem,
  getBlobUrl as resolveBridgeBlobUrl,
  getThumbUrl as resolveBridgeThumbUrl,
  resolveMediaBadgeKind,
} from "@/lib/host-bridge-adapter";
import { cn } from "@/lib/utils";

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
  light: "#f7f7f8",
  dark: "#09090b",
  checker: "#16161a",
};

function getStageContainerStyle(
  background: ComponentPreviewBackground,
  hostTheme: "light" | "dark",
): React.CSSProperties {
  if (background === "checker") {
    return {
      backgroundColor: hostTheme === "dark" ? "#16161a" : "#f4f4f6",
      backgroundImage:
        "linear-gradient(45deg, rgba(128,128,128,0.14) 25%, transparent 25%), linear-gradient(-45deg, rgba(128,128,128,0.14) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(128,128,128,0.14) 75%), linear-gradient(-45deg, transparent 75%, rgba(128,128,128,0.14) 75%)",
      backgroundSize: "16px 16px",
      backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0",
    };
  }
  return { background: STAGE_BACKGROUND[background] };
}

function resolveCanvasColorScheme(
  background: ComponentPreviewBackground,
  hostTheme: "light" | "dark",
  activeTaste: TasteDetail | null,
): "light" | "dark" {
  if (background === "dark") {
    return "dark";
  }
  if (background === "light") {
    return "light";
  }
  if (background === "taste") {
    const rawBg = activeTaste?.tokens?.color?.["bg.canvas"]?.$value;
    const parsed = typeof rawBg === "string" ? tryParseColorToOklch(rawBg) : null;
    if (parsed) {
      return parsed.L < 0.52 ? "dark" : "light";
    }
  }
  return hostTheme;
}

export function isInteractiveKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  const tag = target.tagName.toLowerCase();
  if (
    tag === "input" ||
    tag === "textarea" ||
    tag === "select" ||
    tag === "button" ||
    tag === "a" ||
    tag === "summary"
  ) {
    return true;
  }
  if (target instanceof HTMLElement && target.isContentEditable) {
    return true;
  }
  if (typeof target.closest === "function") {
    return Boolean(
      target.closest(
        'button, a, summary, [role="button"], [contenteditable=""], [contenteditable="true"]',
      ),
    );
  }
  return false;
}

export function shouldIgnoreSpaceVideoShortcut(
  event: Pick<
    KeyboardEvent,
    "defaultPrevented" | "repeat" | "ctrlKey" | "metaKey" | "altKey" | "target"
  >,
  activeElement?: Element | null,
): boolean {
  if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey) {
    return true;
  }
  return (
    isInteractiveKeyboardTarget(event.target) || isInteractiveKeyboardTarget(activeElement ?? null)
  );
}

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

function isSameStudioSession(
  a: VaultSessionRef | null | undefined,
  b: VaultSessionRef | null | undefined,
): boolean {
  return Boolean(
    a && b && a.vaultInstanceKey === b.vaultInstanceKey && a.vaultEpoch === b.vaultEpoch,
  );
}

export function isComponentAsyncResultOwned(params: {
  currentSession?: VaultSessionRef | null;
  originSession?: VaultSessionRef | null;
  currentSlug: string | null | undefined;
  targetSlug: string | null | undefined;
  currentInstanceUid?: string | null;
  targetInstanceUid?: string | null;
  currentGeneration?: number;
  expectedGeneration?: number;
}): boolean {
  if (params.originSession && !isSameStudioSession(params.currentSession, params.originSession)) {
    return false;
  }
  if (!isComponentEditorOwner(params.currentSlug, params.targetSlug)) {
    return false;
  }
  if (params.targetInstanceUid && params.currentInstanceUid) {
    if (params.targetInstanceUid !== params.currentInstanceUid) {
      return false;
    }
  }
  if (
    params.expectedGeneration !== undefined &&
    params.currentGeneration !== undefined &&
    params.currentGeneration !== params.expectedGeneration
  ) {
    return false;
  }
  return true;
}

interface DraftBaseLock {
  slug: string;
  version: number;
  instanceUid: string | null;
}

function toDraftBaseLock(detail: ComponentDetail | null): DraftBaseLock | null {
  if (!detail) {
    return null;
  }
  return {
    slug: detail.meta.slug,
    version: detail.meta.version,
    instanceUid: detail.meta.instanceUid ?? null,
  };
}

export interface ComponentStudioProps {
  component: ComponentDetail | null;
  bridge?: Partial<BowerHostBridge> | null;
  activeTaste: TasteDetail | null;
  tasteOptions: readonly TasteManifest[];
  activeTasteSlug: string;
  onSelectTasteSlug: (slug: string) => void;
  onShowStatusToast: (tone: "success" | "error" | "info", title: string, subtitle?: string) => void;
  onComponentCreated?: (detail: ComponentDetail, originSession?: VaultSessionRef | null) => void;
  onComponentUpdated?: (
    detail: ComponentDetail,
    originSession?: VaultSessionRef | null,
    options?: { listOnly?: boolean },
  ) => void;
  onSelectComponentSlug?: (slug: string) => void;
  onOpenAiKeyDrawer?: (reasonHint?: string) => void;
  onCreateManualFromSources?: (sourceIds: string[]) => void;
  creatingManualDraft?: boolean;
  inspirations?: readonly InspirationViewItem[];
  hostTheme?: "light" | "dark";
  session?: VaultSessionRef | null;
  prefillSourceId?: string | null;
  /** Vault reference handed off from Explore/Vault: auto-loads and opens 50/50 compare mode. */
  initialReferenceInspiration?: InspirationMeta | null;
  /** Opens the 3-step community publish drawer with the current draft name. */
  publicationSourceRef?: PublicationSourceRef;
  onOpenPublishDrawer?: () => void;
}

const TSX_TOKEN_PATTERN =
  /(\/\/[^\n]*)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|\b(import|export|from|default|function|const|let|var|return|if|else|for|while|type|interface|extends|new|true|false|null|undefined|async|await|useState|useEffect)\b|\b(\d+(?:\.\d+)?)\b|(<\/?[A-Za-z][\w.-]*)/g;

function highlightTsxLine(line: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;
  TSX_TOKEN_PATTERN.lastIndex = 0;
  let match = TSX_TOKEN_PATTERN.exec(line);
  while (match !== null) {
    if (match.index > lastIndex) {
      nodes.push(line.slice(lastIndex, match.index));
    }
    const text = match[0];
    const color = match[1]
      ? "#6b7280"
      : match[2]
        ? "#93c5fd"
        : match[3]
          ? "#c4b5fd"
          : match[4]
            ? "#7dd3fc"
            : "#e2e8f0";
    nodes.push(
      <span key={key++} style={{ color }}>
        {text}
      </span>,
    );
    lastIndex = match.index + text.length;
    match = TSX_TOKEN_PATTERN.exec(line);
  }
  if (lastIndex < line.length) {
    nodes.push(line.slice(lastIndex));
  }
  return nodes;
}

function highlightTsx(code: string): React.ReactNode {
  const lines = code.split("\n");
  return lines.map((line, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: syntax-highlighted code lines are rendered in fixed order
    <React.Fragment key={index}>
      {highlightTsxLine(line)}
      {index < lines.length - 1 ? "\n" : ""}
    </React.Fragment>
  ));
}

export function ComponentStudio({
  component,
  bridge,
  activeTaste,
  tasteOptions,
  activeTasteSlug,
  onSelectTasteSlug,
  onShowStatusToast,
  onComponentCreated,
  onComponentUpdated,
  onSelectComponentSlug,
  onOpenAiKeyDrawer,
  onCreateManualFromSources,
  creatingManualDraft = false,
  inspirations = [],
  hostTheme = "dark",
  session = null,
  prefillSourceId = null,
  initialReferenceInspiration = null,
  publicationSourceRef,
  onOpenPublishDrawer,
}: ComponentStudioProps) {
  const [savedDetail, setSavedDetail] = React.useState<ComponentDetail | null>(component);
  const [draftBase, setDraftBase] = React.useState<DraftBaseLock | null>(() =>
    toDraftBaseLock(component),
  );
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
  const [reloadingLatest, setReloadingLatest] = React.useState(false);
  const [compareReferenceOpen, setCompareReferenceOpen] = React.useState(
    Boolean(initialReferenceInspiration),
  );
  const [compareSplit, setCompareSplit] = React.useState(50);
  const workspaceGridRef = React.useRef<HTMLDivElement | null>(null);
  const codeGutterRef = React.useRef<HTMLDivElement | null>(null);
  const codeHighlightRef = React.useRef<HTMLPreElement | null>(null);
  const [refVideoPlaying, setRefVideoPlaying] = React.useState(true);
  const [refVideoSpeed, setRefVideoSpeed] = React.useState<0.5 | 1 | 2>(1);
  const [refVideoTime, setRefVideoTime] = React.useState(0);
  const [refVideoDuration, setRefVideoDuration] = React.useState(0);
  const refVideoRef = React.useRef<HTMLVideoElement | null>(null);
  const [refreshNonce, setRefreshNonce] = React.useState(0);
  const saveInFlightRef = React.useRef(false);
  const saveTokenRef = React.useRef(0);
  const reloadTokenRef = React.useRef(0);
  const editGenerationRef = React.useRef(0);
  const draftDirtyRef = React.useRef(false);
  const draftBaseRef = React.useRef<DraftBaseLock | null>(toDraftBaseLock(component));

  const applyDraftBase = React.useCallback((detail: ComponentDetail | null) => {
    const next = toDraftBaseLock(detail);
    draftBaseRef.current = next;
    setDraftBase(next);
  }, []);

  const componentSessionKey = session ? `${session.vaultInstanceKey}:${session.vaultEpoch}` : "";
  const componentIdentityKey = `${componentSessionKey}:${component?.meta.slug ?? ""}`;
  const prevIdentityKeyRef = React.useRef(componentIdentityKey);
  const isSameIdentityRender = prevIdentityKeyRef.current === componentIdentityKey;
  const sessionRef = React.useRef<VaultSessionRef | null>(session);
  sessionRef.current = session;
  const hasExplicitSessionRef = React.useRef(Boolean(session));
  if (session) {
    hasExplicitSessionRef.current = true;
  }

  const effectiveSavedDetail =
    savedDetail && isSameIdentityRender && component
      ? savedDetail.meta.slug === component.meta.slug
        ? savedDetail
        : null
      : savedDetail && !component && isSameIdentityRender
        ? savedDetail
        : null;
  const effectiveDraftBase: DraftBaseLock | null =
    isSameIdentityRender && draftBase && component && draftBase.slug === component.meta.slug
      ? draftBase
      : component
        ? toDraftBaseLock(component)
        : isSameIdentityRender
          ? draftBase
          : null;
  const latestDetail = effectiveSavedDetail ?? component;
  const latestDetailRef = React.useRef<ComponentDetail | null>(latestDetail);
  latestDetailRef.current = latestDetail;
  const activeTasteSlugRef = React.useRef(activeTasteSlug);
  activeTasteSlugRef.current = activeTasteSlug;
  const componentSlug = component?.meta.slug ?? "";
  const componentSlugRef = React.useRef(componentSlug);
  componentSlugRef.current = componentSlug;
  const componentInstanceUid =
    effectiveDraftBase?.instanceUid ?? component?.meta.instanceUid ?? null;
  const componentInstanceUidRef = React.useRef<string | null>(componentInstanceUid);
  componentInstanceUidRef.current = componentInstanceUid;

  const markDraftEdited = React.useCallback(() => {
    draftDirtyRef.current = true;
    editGenerationRef.current += 1;
  }, []);

  const updateDraftName = React.useCallback(
    (value: string) => {
      markDraftEdited();
      setDraftName(value);
    },
    [markDraftEdited],
  );
  const updateDraftTagsText = React.useCallback(
    (value: string) => {
      markDraftEdited();
      setDraftTagsText(value);
    },
    [markDraftEdited],
  );
  const updateDraftSummary = React.useCallback(
    (value: string) => {
      markDraftEdited();
      setDraftSummary(value);
    },
    [markDraftEdited],
  );
  const updateDraftCode = React.useCallback(
    (value: string) => {
      markDraftEdited();
      setDraftCode(value);
    },
    [markDraftEdited],
  );
  const updateDraftPreviewParams = React.useCallback(
    (next: ComponentPreviewParams) => {
      markDraftEdited();
      setPreviewParams(next);
    },
    [markDraftEdited],
  );
  const updateDraftPublication = React.useCallback(
    (next: ComponentPublication) => {
      markDraftEdited();
      setPublication(next);
    },
    [markDraftEdited],
  );

  const { controller: aiController, state: aiState } = useStudioAi({
    bridge: bridge as StudioAiBridgeLike,
    getSession: async () => sessionRef.current,
    getComponent: () => latestDetailRef.current,
    getTasteSlug: () => activeTasteSlugRef.current || latestDetailRef.current?.meta.tasteSlug || "",
    getEditGeneration: () => editGenerationRef.current,
    onShowStatusToast,
    onOpenAiKeyDrawer,
    onProposalAccepted: (detail, context) => {
      const sessionMismatch =
        Boolean(context.originSession) &&
        ((Boolean(sessionRef.current) &&
          !isSameStudioSession(sessionRef.current, context.originSession)) ||
          (hasExplicitSessionRef.current && !sessionRef.current));
      if (sessionMismatch) {
        return;
      }
      const stillOwned = isComponentAsyncResultOwned({
        currentSession: sessionRef.current,
        originSession: hasExplicitSessionRef.current ? context.originSession : null,
        currentSlug: componentSlugRef.current,
        targetSlug: context.initiatingComponentSlug,
        currentInstanceUid: draftBaseRef.current?.instanceUid ?? componentInstanceUidRef.current,
        targetInstanceUid: context.initiatingInstanceUid,
        currentGeneration: editGenerationRef.current,
        expectedGeneration: context.initiatingEditGeneration,
      });
      if (!stillOwned) {
        onComponentUpdated?.(detail, context.originSession, { listOnly: true });
        const stillSameComponent = isComponentAsyncResultOwned({
          currentSession: sessionRef.current,
          originSession: hasExplicitSessionRef.current ? context.originSession : null,
          currentSlug: componentSlugRef.current,
          targetSlug: detail.meta.slug,
          currentInstanceUid: draftBaseRef.current?.instanceUid ?? componentInstanceUidRef.current,
          targetInstanceUid: context.initiatingInstanceUid,
        });
        if (stillSameComponent) {
          const currentBase = draftBaseRef.current;
          if (
            detail.meta.instanceUid &&
            currentBase?.instanceUid &&
            detail.meta.instanceUid !== currentBase.instanceUid
          ) {
            setSaveError("组件实例已变化，请重新载入后再保存");
          } else if (!currentBase || detail.meta.version > currentBase.version) {
            setSaveError(`组件版本已更新（最新 v${detail.meta.version}），请重新载入后再保存`);
          }
        }
        return;
      }
      editGenerationRef.current += 1;
      draftDirtyRef.current = false;
      setSavedDetail(detail);
      applyDraftBase(detail);
      setDraftCode(detail.code);
      setDraftName(detail.meta.name);
      setDraftSummary(detail.meta.summary ?? "");
      setDraftTagsText((detail.meta.tags ?? []).join("，"));
      setPreviewParams(detail.meta.previewParams ?? DEFAULT_PREVIEW_PARAMS);
      setPublication(normalizePublication(detail.meta.publication));
      setCompileError(null);
      setSaveError(null);
      setRefreshNonce((value) => value + 1);
      if (detail.meta.slug !== componentSlugRef.current) {
        if (onComponentCreated) {
          onComponentCreated(detail, context.originSession);
        } else {
          onComponentUpdated?.(detail, context.originSession);
          onSelectComponentSlug?.(detail.meta.slug);
        }
      } else {
        onComponentUpdated?.(detail, context.originSession);
      }
    },
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: componentSessionKey resets AI proposal & sources on vault session switch
  React.useEffect(() => {
    aiController.dismissProposal();
    if (componentSlug) {
      aiController.setSelectedSourceIds(latestDetailRef.current?.meta.sourceInspirationIds ?? []);
    }
  }, [aiController, componentSlug, componentSessionKey]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: identity resets compare mode using the current handed-off reference without resetting on reference object identity
  React.useEffect(() => {
    const identityChanged = prevIdentityKeyRef.current !== componentIdentityKey;
    prevIdentityKeyRef.current = componentIdentityKey;
    if (identityChanged) {
      editGenerationRef.current += 1;
      draftDirtyRef.current = false;
      saveInFlightRef.current = false;
      setSaving(false);
      setReloadingLatest(false);
      setSavedDetail(component);
      applyDraftBase(component);
      setDraftCode(component?.code ?? "");
      setDraftName(component?.meta.name ?? "");
      setDraftSummary(component?.meta.summary ?? "");
      setDraftTagsText((component?.meta.tags ?? []).join("，"));
      setPreviewParams(component?.meta.previewParams ?? DEFAULT_PREVIEW_PARAMS);
      setPublication(normalizePublication(component?.meta.publication));
      setPreviewResult(null);
      setCompileError(null);
      setSaveError(null);
      setExportError(null);
      setPreviewStatus("loading");
      setCompareReferenceOpen(Boolean(initialReferenceInspiration));
      setRefVideoPlaying(true);
      setRefVideoSpeed(1);
      setRefVideoTime(0);
      setRefVideoDuration(0);
      return;
    }
    if (!component) {
      return;
    }
    const currentBase = draftBaseRef.current;
    const incomingVersionChanged = Boolean(
      currentBase && component.meta.version > currentBase.version,
    );
    const incomingInstanceChanged = Boolean(
      currentBase?.instanceUid &&
        component.meta.instanceUid &&
        component.meta.instanceUid !== currentBase.instanceUid,
    );
    if (draftDirtyRef.current) {
      if (incomingInstanceChanged) {
        setSaveError("组件实例已变化，请重新载入后再保存");
      } else if (incomingVersionChanged) {
        setSaveError(`组件版本已更新（最新 v${component.meta.version}），请重新载入后再保存`);
      }
      return;
    }
    setSavedDetail((prev) => {
      if (!prev || prev.meta.slug !== component.meta.slug) {
        return component;
      }
      return component.meta.version >= prev.meta.version ? component : prev;
    });
    if (
      !currentBase ||
      currentBase.slug !== component.meta.slug ||
      incomingVersionChanged ||
      incomingInstanceChanged ||
      (!currentBase.instanceUid && Boolean(component.meta.instanceUid))
    ) {
      applyDraftBase(component);
    }
    setDraftCode(component.code);
    setDraftName(component.meta.name);
    setDraftSummary(component.meta.summary ?? "");
    setDraftTagsText((component.meta.tags ?? []).join("，"));
    setPreviewParams(component.meta.previewParams ?? DEFAULT_PREVIEW_PARAMS);
    setPublication(normalizePublication(component.meta.publication));
  }, [applyDraftBase, component, componentIdentityKey]);

  const compilePreview = bridge?.components?.compilePreview;

  React.useEffect(() => {
    if (!component || typeof compilePreview !== "function") {
      setPreviewResult(null);
      setCompileError(null);
      setCompiling(false);
      return;
    }
    const useCurrentDraft =
      prevIdentityKeyRef.current === componentIdentityKey && draftCode.trim().length > 0;
    const code = useCurrentDraft ? draftCode : component.code;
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
        hostTheme,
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
  }, [
    component,
    compilePreview,
    draftCode,
    previewParams,
    activeTasteSlug,
    hostTheme,
    refreshNonce,
    session,
    componentIdentityKey,
  ]);

  const displayedDetail = latestDetail;
  useWorkshopSource(
    publicationSourceRef,
    session,
    component,
    displayedDetail,
    editGenerationRef.current,
    draftCode,
    draftName,
    draftSummary,
  );

  const initialReferenceItem = React.useMemo<InspirationViewItem | null>(
    () => (initialReferenceInspiration ? hydrateInspiration(initialReferenceInspiration) : null),
    [initialReferenceInspiration],
  );

  const linkedReferenceItem = React.useMemo<InspirationViewItem | null>(() => {
    if (initialReferenceItem) {
      return initialReferenceItem;
    }
    const candidateIds = [
      ...(displayedDetail?.meta.sourceInspirationIds ?? []),
      ...(prefillSourceId ? [prefillSourceId] : []),
    ];
    for (const id of candidateIds) {
      const existing = inspirations.find((item) => item.id === id);
      if (existing) {
        return existing;
      }
      const sourceMeta = aiState.sources.find((item) => item.id === id);
      if (sourceMeta) {
        return hydrateInspiration(sourceMeta);
      }
    }
    return null;
  }, [
    aiState.sources,
    displayedDetail?.meta.sourceInspirationIds,
    initialReferenceItem,
    inspirations,
    prefillSourceId,
  ]);

  React.useEffect(() => {
    if (initialReferenceInspiration) {
      setCompareReferenceOpen(true);
    }
  }, [initialReferenceInspiration]);

  const linkedReferenceKind = linkedReferenceItem
    ? resolveMediaBadgeKind(linkedReferenceItem)
    : "image";
  const isLinkedReferenceVideo = Boolean(linkedReferenceItem) && linkedReferenceKind === "video";
  const mediaBridge = bridge?.media ? (bridge as Pick<BowerHostBridge, "media">) : null;
  const sessionKey = session ? formatMediaSessionKey(session) : undefined;
  const linkedRefBlobUrl = linkedReferenceItem
    ? resolveBridgeBlobUrl(mediaBridge, linkedReferenceItem.blobSha256, sessionKey) ||
      `bower-media://blob/${linkedReferenceItem.blobSha256}${
        sessionKey ? `?v=${encodeURIComponent(sessionKey)}` : ""
      }`
    : "";
  const linkedRefThumbUrl = linkedReferenceItem
    ? resolveBridgeThumbUrl(mediaBridge, linkedReferenceItem.blobSha256, 480, sessionKey) ||
      `bower-media://thumb/${linkedReferenceItem.blobSha256}/480${
        sessionKey ? `?v=${encodeURIComponent(sessionKey)}` : ""
      }`
    : "";

  const [previewStageWidth, setPreviewStageWidth] = React.useState<number | null>(null);
  const [compareFitEnabled, setCompareFitEnabled] = React.useState(true);
  const previewStageCleanupRef = React.useRef<(() => void) | null>(null);
  const attachPreviewStage = React.useCallback((node: HTMLDivElement | null) => {
    previewStageCleanupRef.current?.();
    previewStageCleanupRef.current = null;
    if (!node) {
      return;
    }
    const measure = () => setPreviewStageWidth(node.clientWidth);
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(measure);
      observer.observe(node);
      previewStageCleanupRef.current = () => observer.disconnect();
    }
  }, []);

  React.useEffect(() => {
    if (compareReferenceOpen && linkedReferenceItem) {
      setCompareFitEnabled(true);
    }
  }, [compareReferenceOpen, linkedReferenceItem]);

  React.useEffect(() => {
    if (!compareReferenceOpen || !linkedReferenceItem) {
      return;
    }
    const video = refVideoRef.current;
    if (!video) {
      return;
    }
    video.playbackRate = refVideoSpeed;
  }, [refVideoSpeed, compareReferenceOpen, linkedReferenceItem]);

  React.useEffect(() => {
    if (!compareReferenceOpen || !isLinkedReferenceVideo) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code !== "Space" && event.key !== " ") {
        return;
      }
      if (shouldIgnoreSpaceVideoShortcut(event, document.activeElement)) {
        return;
      }
      const video = refVideoRef.current;
      if (!video) {
        return;
      }
      event.preventDefault();
      if (video.paused) {
        void video.play();
        setRefVideoPlaying(true);
      } else {
        video.pause();
        setRefVideoPlaying(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [compareReferenceOpen, isLinkedReferenceVideo]);

  const stepRefVideoFrame = (direction: -1 | 1) => {
    const video = refVideoRef.current;
    if (!video) return;
    video.pause();
    setRefVideoPlaying(false);
    const upperBound = Number.isFinite(video.duration) ? video.duration : refVideoDuration;
    const nextTime = Math.max(0, Math.min(upperBound || 0, video.currentTime + direction / 30));
    video.currentTime = nextTime;
    setRefVideoTime(nextTime);
  };

  const renderReferencePanel = () => {
    if (!linkedReferenceItem) return null;
    return (
      <div
        data-testid="studio-reference-pane"
        className="flex min-h-[260px] min-w-0 flex-col justify-between gap-2 bg-[var(--bower-host-well)] p-3"
      >
        <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--bower-host-ink-2)]">
          <span className="truncate font-medium">
            参考素材 · {linkedReferenceItem.title || "未命名灵感"}
          </span>
          <span className="shrink-0 font-mono text-[10px] text-[var(--bower-host-ink-3)]">
            {isLinkedReferenceVideo ? "MP4 动态对照" : "图片高清对照"}
          </span>
        </div>

        <div className="relative flex min-h-[200px] flex-1 items-center justify-center overflow-auto rounded-[7px] border border-[var(--bower-host-anti-bleed)] bg-[var(--bower-host-well)] p-2">
          {isLinkedReferenceVideo ? (
            <video
              ref={refVideoRef}
              key={linkedReferenceItem.id}
              src={linkedRefBlobUrl}
              poster={linkedRefThumbUrl}
              autoPlay
              muted
              loop
              playsInline
              onLoadedMetadata={(event) => {
                const duration = event.currentTarget.duration;
                setRefVideoDuration(Number.isFinite(duration) ? duration : 0);
                event.currentTarget.playbackRate = refVideoSpeed;
              }}
              onTimeUpdate={(event) => {
                setRefVideoTime(event.currentTarget.currentTime);
              }}
              onPlay={() => setRefVideoPlaying(true)}
              onPause={() => setRefVideoPlaying(false)}
              className="max-h-[420px] max-w-full rounded-[6px] object-contain"
            />
          ) : (
            <img
              src={linkedRefBlobUrl || linkedRefThumbUrl}
              alt={linkedReferenceItem.title || "参考素材"}
              className="max-h-[420px] max-w-full rounded-[6px] object-contain"
            />
          )}
        </div>

        {isLinkedReferenceVideo ? (
          <div className="flex flex-wrap items-center gap-2 rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-well)] px-2.5 py-1.5 text-[11px]">
            <button
              type="button"
              onClick={() => {
                const video = refVideoRef.current;
                if (!video) return;
                if (video.paused) {
                  void video.play();
                  setRefVideoPlaying(true);
                } else {
                  video.pause();
                  setRefVideoPlaying(false);
                }
              }}
              aria-label={refVideoPlaying ? "暂停参考视频" : "播放参考视频"}
              title="播放 / 暂停 (Space)"
              className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[5px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-2 font-medium text-[var(--bower-host-ink)]"
            >
              {refVideoPlaying ? <Pause className="size-3" /> : <Play className="size-3" />}
              <span>{refVideoPlaying ? "暂停" : "播放"}</span>
            </button>

            <div className="inline-flex shrink-0 items-center gap-1">
              <button
                type="button"
                aria-label="上一帧"
                title="上一帧"
                onClick={() => stepRefVideoFrame(-1)}
                className="inline-flex h-6 cursor-pointer items-center rounded-[5px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-1.5 font-mono text-[10px] text-[var(--bower-host-ink)]"
              >
                -1f
              </button>
              <button
                type="button"
                aria-label="下一帧"
                title="下一帧"
                onClick={() => stepRefVideoFrame(1)}
                className="inline-flex h-6 cursor-pointer items-center rounded-[5px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-1.5 font-mono text-[10px] text-[var(--bower-host-ink)]"
              >
                +1f
              </button>
            </div>

            <select
              aria-label="参考视频倍速"
              value={refVideoSpeed}
              onChange={(event) => {
                const nextSpeed = Number.parseFloat(event.target.value) as 0.5 | 1 | 2;
                setRefVideoSpeed(nextSpeed);
                const video = refVideoRef.current;
                if (video) video.playbackRate = nextSpeed;
              }}
              className="h-6 shrink-0 cursor-pointer rounded-[5px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-1.5 font-mono text-[11px] tabular-nums text-[var(--bower-host-ink)]"
            >
              <option value={0.5}>0.5×</option>
              <option value={1}>1×</option>
              <option value={2}>2×</option>
            </select>

            <input
              type="range"
              aria-label="参考视频逐帧进度"
              min={0}
              max={refVideoDuration > 0 ? refVideoDuration : 1}
              step={0.02}
              value={Math.min(refVideoTime, refVideoDuration > 0 ? refVideoDuration : 1)}
              onChange={(event) => {
                const nextTime = Number.parseFloat(event.target.value);
                setRefVideoTime(nextTime);
                const video = refVideoRef.current;
                if (video && Number.isFinite(nextTime)) {
                  video.pause();
                  video.currentTime = nextTime;
                  setRefVideoPlaying(false);
                }
              }}
              className="min-w-0 flex-1 accent-[var(--bower-host-accent)]"
            />
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-well)] px-2.5 py-1.5 text-[11px] text-[var(--bower-host-ink-2)]">
            <span>图片高清对照 · 按原图比例等比预览</span>
            <span className="font-mono text-[10px] text-[var(--bower-host-ink-3)]">
              {linkedReferenceItem.width && linkedReferenceItem.height
                ? `${linkedReferenceItem.width} × ${linkedReferenceItem.height}`
                : "原图"}
            </span>
          </div>
        )}
      </div>
    );
  };

  if (!displayedDetail) {
    return (
      <div className="space-y-3">
        <section className="flex h-20 items-center justify-center rounded-[9px] bg-[var(--bower-host-well)] p-4 text-center text-[12px] text-[var(--bower-host-ink-3)]">
          请从左侧选择组件，或直接点击「新建组件」与下方的参考草稿入口开始创作
        </section>
        {linkedReferenceItem && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12px] text-[var(--bower-host-ink-2)]">
              参考素材已就绪 · 可开启 50/50 对照参考
            </span>
            <button
              type="button"
              aria-pressed={compareReferenceOpen}
              data-testid="studio-compare-toggle"
              onClick={() => setCompareReferenceOpen((prev) => !prev)}
              className={cn(
                "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[7px] border px-2.5 text-[11.5px] font-medium outline-none transition-colors duration-150 focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]",
                compareReferenceOpen
                  ? "border-transparent bg-[var(--bower-host-selected-bg)] text-[var(--bower-host-selected-ink)]"
                  : "border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] text-[var(--bower-host-ink)] hover:border-[var(--bower-host-accent)]",
              )}
            >
              <Columns2 className="size-3.5" />
              <span>50/50 对照参考</span>
            </button>
          </div>
        )}
        <div
          data-testid="studio-workspace"
          data-compare={compareReferenceOpen && linkedReferenceItem ? "fifty-fifty" : "full"}
          className={cn(
            compareReferenceOpen && linkedReferenceItem ? "grid gap-3 lg:grid-cols-2" : undefined,
          )}
        >
          {compareReferenceOpen && linkedReferenceItem && renderReferencePanel()}
          <StudioAiPanel
            controller={aiController}
            state={aiState}
            component={null}
            onShowStatusToast={onShowStatusToast}
            seedSourceId={prefillSourceId}
            onCreateManualFromSources={onCreateManualFromSources}
            creatingManualDraft={creatingManualDraft}
          />
        </div>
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
    const baseLock = draftBaseRef.current ?? effectiveDraftBase;
    const targetSlug = baseLock?.slug ?? displayedDetail.meta.slug;
    const expectedVersion = baseLock?.version ?? displayedDetail.meta.version;
    const targetInstanceUid = baseLock?.instanceUid ?? displayedDetail.meta.instanceUid ?? null;
    const originSessionSnapshot = sessionRef.current;
    const startGeneration = editGenerationRef.current;
    const saveToken = ++saveTokenRef.current;
    saveInFlightRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      let resolvedSession = originSessionSnapshot;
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
      if (
        originSessionSnapshot &&
        !isSameStudioSession(sessionRef.current, originSessionSnapshot)
      ) {
        return;
      }
      let effectiveMeta = displayedDetail.meta;
      let expectedInstanceUid = targetInstanceUid;
      if (!expectedInstanceUid && typeof bridge.components?.get === "function") {
        const refreshed = await bridge.components.get(targetSlug);
        if (
          originSessionSnapshot &&
          !isSameStudioSession(sessionRef.current, originSessionSnapshot)
        ) {
          return;
        }
        if (refreshed) {
          if (refreshed.meta.version !== expectedVersion) {
            throw new Error("组件版本已更新，请重新载入后再保存");
          }
          if (refreshed.meta.instanceUid) {
            expectedInstanceUid = refreshed.meta.instanceUid;
            effectiveMeta = refreshed.meta;
          }
        }
      }
      if (!expectedInstanceUid) {
        throw new Error("组件实例信息已变化，请重新载入后再保存");
      }
      const input = buildComponentUpsertInput({
        meta: effectiveMeta,
        code: draftCode,
        name: draftName,
        summary: draftSummary,
        tagsText: draftTagsText,
        previewParams,
        publication,
        tasteSlug: activeTasteSlug || effectiveMeta.tasteSlug,
        session: resolvedSession,
        expectedVersion,
        expectedInstanceUid,
        createOnly: false,
      });
      const detail = await bridge.components.upsert(input);
      const effectiveOriginSession = originSessionSnapshot ?? resolvedSession;
      if (sessionRef.current && !isSameStudioSession(sessionRef.current, effectiveOriginSession)) {
        return;
      }
      if (originSessionSnapshot && !sessionRef.current) {
        return;
      }
      const stillSameComponent = isComponentAsyncResultOwned({
        currentSession: sessionRef.current,
        originSession: originSessionSnapshot,
        currentSlug: componentSlugRef.current,
        targetSlug,
        currentInstanceUid: draftBaseRef.current?.instanceUid ?? componentInstanceUidRef.current,
        targetInstanceUid: expectedInstanceUid,
      });
      if (stillSameComponent) {
        setSavedDetail(detail);
        applyDraftBase(detail);
        if (editGenerationRef.current === startGeneration) {
          draftDirtyRef.current = false;
        }
        onComponentUpdated?.(detail, effectiveOriginSession);
      } else {
        onComponentUpdated?.(detail, effectiveOriginSession, { listOnly: true });
      }
      onShowStatusToast("success", "组件已保存", `${detail.meta.name} · v${detail.meta.version}`);
    } catch (error) {
      const stillSession =
        !originSessionSnapshot || isSameStudioSession(sessionRef.current, originSessionSnapshot);
      if (stillSession) {
        const message = formatStudioError(error);
        if (
          isComponentAsyncResultOwned({
            currentSession: sessionRef.current,
            originSession: originSessionSnapshot,
            currentSlug: componentSlugRef.current,
            targetSlug,
            currentInstanceUid:
              draftBaseRef.current?.instanceUid ?? componentInstanceUidRef.current,
            targetInstanceUid,
          })
        ) {
          setSaveError(message);
        }
        onShowStatusToast("error", "保存组件失败", message);
      }
    } finally {
      if (saveTokenRef.current === saveToken) {
        saveInFlightRef.current = false;
        setSaving(false);
      }
    }
  };

  const handleExport = async () => {
    if (!displayedDetail || typeof bridge?.components?.exportBundle !== "function" || exporting) {
      return;
    }
    const originSessionSnapshot = sessionRef.current;
    const targetSlug = displayedDetail.meta.slug;
    const targetInstanceUid = displayedDetail.meta.instanceUid ?? null;
    setExporting(true);
    setExportError(null);
    try {
      let resolvedSession = originSessionSnapshot;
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
        slug: targetSlug,
      });
      if (
        originSessionSnapshot &&
        !isSameStudioSession(sessionRef.current, originSessionSnapshot)
      ) {
        return;
      }
      onShowStatusToast("success", "静态预览包已导出", result.exportDir);
    } catch (error) {
      const stillSession =
        !originSessionSnapshot || isSameStudioSession(sessionRef.current, originSessionSnapshot);
      if (stillSession) {
        const message = formatStudioError(error);
        if (
          isComponentAsyncResultOwned({
            currentSession: sessionRef.current,
            originSession: originSessionSnapshot,
            currentSlug: componentSlugRef.current,
            targetSlug,
            currentInstanceUid: componentInstanceUidRef.current,
            targetInstanceUid,
          })
        ) {
          setExportError(message);
        }
        onShowStatusToast("error", "导出静态预览包失败", message);
      }
    } finally {
      setExporting(false);
    }
  };

  const compareActive = compareReferenceOpen && Boolean(linkedReferenceItem);
  const stageInnerWidth = previewStageWidth !== null ? Math.max(120, previewStageWidth - 24) : null;
  const autoFitScale =
    stageInnerWidth !== null ? Math.min(1, stageInnerWidth / previewParams.viewport.width) : 0.75;
  const effectiveScale = Math.max(
    0.25,
    compareActive && compareFitEnabled ? Math.floor(autoFitScale * 100) / 100 : previewParams.scale,
  );
  const effectivePreviewParams: ComponentPreviewParams = {
    ...previewParams,
    scale: effectiveScale,
  };
  const scaledWidth = Math.max(160, Math.round(previewParams.viewport.width * effectiveScale));
  const scaledHeight = Math.max(120, Math.round(previewParams.viewport.height * effectiveScale));
  const aiProposal = getStudioProposal(aiState);
  const aiProposalPreview = getStudioProposalPreview(aiState);
  const proposalVisible = Boolean(aiProposal && aiState.proposalJob);

  const canReloadLatest =
    Boolean(displayedDetail) && typeof bridge?.components?.get === "function" && !reloadingLatest;
  const isConflictError =
    Boolean(
      saveError &&
        /实例信息已变化|实例已变化|重新载入|version conflict|instanceuid|VERSION_CONFLICT|ENTITY_INSTANCE_MISMATCH/i.test(
          saveError,
        ),
    ) || !(effectiveDraftBase?.instanceUid ?? displayedDetail.meta.instanceUid);

  const handleReloadLatest = async () => {
    if (!displayedDetail || typeof bridge?.components?.get !== "function" || reloadingLatest) {
      return;
    }
    const baseLock = draftBaseRef.current ?? effectiveDraftBase;
    const targetSlug = baseLock?.slug ?? displayedDetail.meta.slug;
    const targetInstanceUid = baseLock?.instanceUid ?? displayedDetail.meta.instanceUid ?? null;
    const originSessionSnapshot = sessionRef.current;
    const startGeneration = editGenerationRef.current;
    const reloadToken = ++reloadTokenRef.current;
    setReloadingLatest(true);
    try {
      const latest = await bridge.components.get(targetSlug);
      if (
        originSessionSnapshot &&
        !isSameStudioSession(sessionRef.current, originSessionSnapshot)
      ) {
        return;
      }
      if (!latest) {
        if (
          isComponentAsyncResultOwned({
            currentSession: sessionRef.current,
            originSession: originSessionSnapshot,
            currentSlug: componentSlugRef.current,
            targetSlug,
            currentInstanceUid:
              draftBaseRef.current?.instanceUid ?? componentInstanceUidRef.current,
            targetInstanceUid,
          })
        ) {
          onShowStatusToast("error", "重新载入失败", "未在本地库中找到该组件");
        }
        return;
      }
      const stillOwned = isComponentAsyncResultOwned({
        currentSession: sessionRef.current,
        originSession: originSessionSnapshot,
        currentSlug: componentSlugRef.current,
        targetSlug,
        currentInstanceUid: draftBaseRef.current?.instanceUid ?? componentInstanceUidRef.current,
        targetInstanceUid,
        currentGeneration: editGenerationRef.current,
        expectedGeneration: startGeneration,
      });
      if (!stillOwned) {
        onComponentUpdated?.(latest, originSessionSnapshot, { listOnly: true });
        const stillSameComponent = isComponentAsyncResultOwned({
          currentSession: sessionRef.current,
          originSession: originSessionSnapshot,
          currentSlug: componentSlugRef.current,
          targetSlug,
          currentInstanceUid: draftBaseRef.current?.instanceUid ?? componentInstanceUidRef.current,
          targetInstanceUid,
        });
        if (stillSameComponent) {
          const currentBase = draftBaseRef.current;
          if (
            latest.meta.instanceUid &&
            currentBase?.instanceUid &&
            latest.meta.instanceUid !== currentBase.instanceUid
          ) {
            setSaveError("组件实例已变化，请重新载入后再保存");
          } else if (!currentBase || latest.meta.version > currentBase.version) {
            setSaveError(`组件版本已更新（最新 v${latest.meta.version}），请重新载入后再保存`);
          }
        }
        return;
      }
      editGenerationRef.current += 1;
      draftDirtyRef.current = false;
      setSavedDetail(latest);
      applyDraftBase(latest);
      setDraftCode(latest.code);
      setDraftName(latest.meta.name);
      setDraftSummary(latest.meta.summary ?? "");
      setDraftTagsText((latest.meta.tags ?? []).join("，"));
      setPreviewParams(latest.meta.previewParams ?? DEFAULT_PREVIEW_PARAMS);
      setPublication(normalizePublication(latest.meta.publication));
      setSaveError(null);
      setCompileError(null);
      setRefreshNonce((value) => value + 1);
      onComponentUpdated?.(latest, originSessionSnapshot);
      onShowStatusToast(
        "info",
        "已重新载入最新组件",
        `${latest.meta.name} · v${latest.meta.version}`,
      );
    } catch (error) {
      const stillSession =
        !originSessionSnapshot || isSameStudioSession(sessionRef.current, originSessionSnapshot);
      if (stillSession) {
        const message = formatStudioError(error);
        if (
          isComponentAsyncResultOwned({
            currentSession: sessionRef.current,
            originSession: originSessionSnapshot,
            currentSlug: componentSlugRef.current,
            targetSlug,
            currentInstanceUid:
              draftBaseRef.current?.instanceUid ?? componentInstanceUidRef.current,
            targetInstanceUid,
          })
        ) {
          setSaveError(message);
        }
        onShowStatusToast("error", "重新载入失败", message);
      }
    } finally {
      if (reloadTokenRef.current === reloadToken) {
        setReloadingLatest(false);
      }
    }
  };

  const canvasColorScheme = resolveCanvasColorScheme(
    previewParams.background,
    hostTheme,
    activeTaste,
  );
  const stageContainerStyle = getStageContainerStyle(previewParams.background, hostTheme);

  const codeLineCount = Math.max(draftCode.split("\n").length, 1);
  const syncCodeScroll = (event: React.UIEvent<HTMLTextAreaElement>) => {
    const nextScrollTop = event.currentTarget.scrollTop;
    const nextScrollLeft = event.currentTarget.scrollLeft;
    if (codeGutterRef.current) {
      codeGutterRef.current.scrollTop = nextScrollTop;
    }
    if (codeHighlightRef.current) {
      codeHighlightRef.current.scrollTop = nextScrollTop;
      codeHighlightRef.current.scrollLeft = nextScrollLeft;
    }
  };

  const editorPane = (
    <div
      data-testid="studio-editor-pane"
      className={cn(
        "flex min-w-0 flex-col bg-[var(--bower-host-surface)] text-[11px] text-[var(--bower-host-ink-2)]",
        compareActive ? "h-[176px] shrink-0" : "min-h-[280px]",
      )}
    >
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-3 font-medium">
        <Code2 className="size-3.5" aria-hidden="true" />
        代码编辑器
        <span className="ml-auto font-mono text-[10px] text-[var(--bower-host-ink-3)]">
          Component.tsx
        </span>
      </div>
      <div className="relative flex min-h-0 flex-1 bg-[var(--bower-host-well)]">
        <div
          ref={codeGutterRef}
          data-testid="studio-code-gutter"
          aria-hidden="true"
          className="w-8 shrink-0 overflow-hidden border-r border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] py-2.5 pr-1.5 text-right font-mono text-[10px] leading-[18px] tabular-nums text-[var(--bower-host-ink-3)] select-none"
        >
          {Array.from({ length: codeLineCount }, (_, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: line numbers follow the code line order
            <div key={index} className="h-[18px] leading-[18px]">
              {index + 1}
            </div>
          ))}
        </div>
        <div className="relative min-w-0 flex-1">
          <pre
            ref={codeHighlightRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 m-0 overflow-hidden whitespace-pre px-3 py-2.5 font-mono text-[11px] leading-[18px] text-[var(--bower-host-ink-2)]"
          >
            {highlightTsx(draftCode)}
          </pre>
          <textarea
            aria-label="组件 TSX 源码编辑器"
            data-testid="component-code-editor"
            value={draftCode}
            spellCheck={false}
            wrap="off"
            onChange={(event) => updateDraftCode(event.target.value)}
            onScroll={syncCodeScroll}
            className="relative block h-full min-h-0 w-full resize-none overflow-auto whitespace-pre bg-transparent px-3 py-2.5 font-mono text-[11px] leading-[18px] text-transparent caret-[var(--bower-host-accent)] outline-none selection:bg-[var(--bower-host-accent-soft)] selection:text-transparent focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-[var(--bower-host-ring)]"
          />
        </div>
      </div>
    </div>
  );

  const previewPane = (
    <div
      data-testid="studio-preview-pane"
      className={cn(
        "flex min-w-0 flex-col bg-[var(--bower-host-well)]",
        compareActive ? "min-h-[300px] flex-1" : "min-h-[280px]",
      )}
    >
      <div
        data-testid="studio-preview-toolbar"
        className="flex h-9 shrink-0 items-center gap-2 border-b border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-3"
      >
        <span className="shrink-0 text-[11px] font-medium text-[var(--bower-host-ink-2)]">
          实时预览
        </span>
        <PreviewControls
          params={effectivePreviewParams}
          onChange={(next) => {
            if (compareActive && next.scale !== effectiveScale) {
              setCompareFitEnabled(false);
            }
            updateDraftPreviewParams(next);
          }}
          className="min-w-0 flex-1"
        />
      </div>
      <div
        ref={attachPreviewStage}
        data-preview-scale={effectiveScale}
        data-preview-fit={compareActive && compareFitEnabled ? "true" : "false"}
        className="min-h-0 flex-1 overflow-auto p-3"
        style={stageContainerStyle}
      >
        <div className="mx-auto" style={{ width: scaledWidth, height: scaledHeight }}>
          <div
            style={{
              width: previewParams.viewport.width,
              height: previewParams.viewport.height,
              transform: `scale(${effectiveScale})`,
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
                  canvasColorScheme={canvasColorScheme}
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
                canvasColorScheme={canvasColorScheme}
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
      <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-t border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-3 text-[11px] text-[var(--bower-host-ink-3)]">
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
  );

  const handleCompareDividerPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!compareActive) return;
    const host = workspaceGridRef.current;
    if (!host) return;
    event.preventDefault();
    const rect = host.getBoundingClientRect();
    const handleMove = (moveEvent: PointerEvent) => {
      const percent = ((moveEvent.clientX - rect.left) / rect.width) * 100;
      setCompareSplit(Math.min(68, Math.max(32, Number(percent.toFixed(1)))));
    };
    const handleUp = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
  };

  const workspaceDivider = (
    // biome-ignore lint/a11y/useSemanticElements: custom draggable split divider carries a visual grip inside
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="拖拽调整分栏"
      data-testid="studio-divider"
      onPointerDown={handleCompareDividerPointerDown}
      className={cn(
        "group relative flex min-h-0 select-none items-center justify-center bg-[var(--bower-host-bg)]",
        compareActive ? "cursor-col-resize" : "cursor-default",
      )}
    >
      <span className="h-full w-px bg-[var(--bower-host-border)] transition-colors duration-150 group-hover:bg-[var(--bower-host-ink-3)]" />
      {compareActive ? (
        <span className="pointer-events-none absolute left-1/2 top-1/2 h-9 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--bower-host-border-strong)] opacity-70 transition-[opacity,background-color] duration-150 group-hover:bg-[var(--bower-host-ink-3)] group-hover:opacity-100" />
      ) : null}
    </div>
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-[13px] font-semibold text-[var(--bower-host-ink)]">
              {draftName.trim() || displayedDetail.meta.name}
            </h3>
            <span className="rounded-[5px] bg-[var(--bower-host-recess)] px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-[var(--bower-host-ink-2)]">
              v{effectiveDraftBase?.version ?? displayedDetail.meta.version}
            </span>
          </div>
          <p className="mt-0.5 font-mono text-[11px] text-[var(--bower-host-ink-3)]">
            {displayedDetail.meta.slug}
            {activeTaste ? ` · ${activeTaste.manifest.name}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-pressed={compareActive}
            data-testid="studio-compare-toggle"
            disabled={!linkedReferenceItem}
            title={linkedReferenceItem ? "切换 50/50 对照参考布局" : "当前组件尚未关联参考素材"}
            onClick={() => setCompareReferenceOpen((prev) => !prev)}
            className={cn(
              "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] border px-2.5 text-[12px] font-medium outline-none transition-colors duration-150 disabled:pointer-events-none disabled:opacity-45 focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]",
              compareActive
                ? "border-transparent bg-[var(--bower-host-selected-bg)] text-[var(--bower-host-selected-ink)]"
                : "border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] text-[var(--bower-host-ink)] hover:border-[var(--bower-host-accent)]",
            )}
          >
            <Columns2 className="size-3.5" />
            <span>50/50 对照参考</span>
          </button>
          <button
            type="button"
            disabled={!onOpenPublishDrawer}
            data-testid="studio-open-publish"
            onClick={onOpenPublishDrawer}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-2.5 text-[12px] font-medium text-[var(--bower-host-ink)] outline-none transition-colors duration-150 hover:bg-[var(--bower-host-surface-hover)] disabled:pointer-events-none disabled:opacity-45 focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
          >
            <Upload className="size-3.5" />
            发布到社区
          </button>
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
            className="bn-cta inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] border border-transparent px-2.5 text-[12px] font-medium outline-none disabled:pointer-events-none disabled:opacity-45 focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
          >
            <Save className="size-3.5" />
            {saving ? "保存中…" : "保存组件"}
          </button>
        </div>
      </div>

      {(saveError || exportError) && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[7px] bg-[var(--bower-host-danger-soft)] px-3 py-2 text-[12px] text-[var(--bower-host-danger)]"
        >
          <span>{saveError ?? exportError}</span>
          {saveError && isConflictError && canReloadLatest && (
            <button
              type="button"
              onClick={() => void handleReloadLatest()}
              disabled={reloadingLatest}
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-[6px] border border-[var(--bower-host-danger)]/35 bg-[var(--bower-host-surface)] px-2.5 text-[11.5px] font-medium text-[var(--bower-host-ink)] transition-colors duration-150 hover:bg-[var(--bower-host-surface-hover)] disabled:opacity-50"
            >
              <RefreshCw className="size-3" />
              <span>{reloadingLatest ? "载入中…" : "重新载入最新"}</span>
            </button>
          )}
        </div>
      )}

      <div
        ref={workspaceGridRef}
        data-testid="studio-workspace"
        data-compare={compareActive ? "fifty-fifty" : "full"}
        className="grid min-w-0 overflow-hidden rounded-[10px] border border-[var(--bower-host-border)] bg-[var(--bower-host-well)] shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]"
        style={{
          gridTemplateColumns: compareActive
            ? `${compareSplit}% 9px minmax(0, 1fr)`
            : "minmax(0, 1fr) 9px minmax(0, 1fr)",
        }}
      >
        {compareActive ? (
          <>
            {renderReferencePanel()}
            {workspaceDivider}
            <div className="flex min-w-0 flex-col divide-y divide-[var(--bower-host-border)]">
              {editorPane}
              {previewPane}
            </div>
          </>
        ) : (
          <>
            {editorPane}
            {workspaceDivider}
            {previewPane}
          </>
        )}
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-[11px] text-[var(--bower-host-ink-2)]">
          组件名称
          <input
            type="text"
            value={draftName}
            maxLength={120}
            onChange={(event) => updateDraftName(event.target.value)}
            className="h-8 rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-2.5 text-[12px] text-[var(--bower-host-ink)] outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-[var(--bower-host-ink-2)]">
          审美标签（逗号分隔）
          <input
            type="text"
            value={draftTagsText}
            onChange={(event) => updateDraftTagsText(event.target.value)}
            className="h-8 rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-2.5 text-[12px] text-[var(--bower-host-ink)] outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-[var(--bower-host-ink-2)] sm:col-span-2">
          一句话说明
          <input
            type="text"
            value={draftSummary}
            maxLength={1000}
            onChange={(event) => updateDraftSummary(event.target.value)}
            className="h-8 rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-2.5 text-[12px] text-[var(--bower-host-ink)] outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
          />
        </label>
      </div>

      <StudioAiPanel
        controller={aiController}
        state={aiState}
        component={displayedDetail}
        onShowStatusToast={onShowStatusToast}
        seedSourceId={prefillSourceId}
        onCreateManualFromSources={onCreateManualFromSources}
        creatingManualDraft={creatingManualDraft}
      />

      <ComponentCodePanel detail={copyDetail} onShowStatusToast={onShowStatusToast} />

      <PublicationPanel
        onOpenPublishDrawer={onOpenPublishDrawer}
        publication={publication}
        componentSlug={displayedDetail.meta.slug}
        onChange={updateDraftPublication}
      />
    </div>
  );
}
