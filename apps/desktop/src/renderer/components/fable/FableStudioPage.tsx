import type {
  BowerHostBridge,
  CompileComponentPreviewResult,
  ComponentDetail,
  ComponentMeta,
  ComponentPreviewParams,
  ComponentPublication,
  InspirationMeta,
  TasteDetail,
  TasteManifest,
  VaultSessionRef,
} from "@bower/shared";
import * as React from "react";
import { cx } from "@/components/fable/fable-color";
import {
  Button,
  Dialog,
  Icon,
  IconButton,
  Menu,
  MenuItem,
  Segmented,
  useSize,
} from "@/components/fable/fable-ui";
import { type PublicationSourceRef, useWorkshopSource } from "@/components/lab/publication-source";
import {
  buildComponentUpsertInput,
  DEFAULT_PREVIEW_PARAMS,
  formatStudioError,
} from "@/components/studio/ComponentStudio";
import { buildManualComponentDraftInput } from "@/components/studio/manual-draft";
import { normalizePublication } from "@/components/studio/PublicationPanel";
import { SandboxPreview, type SandboxPreviewStatus } from "@/components/studio/SandboxPreview";
import { StudioAiPanel, useStudioAi } from "@/components/studio/StudioAiPanel";
import type { StudioAiBridgeLike } from "@/components/studio/studio-ai";
import type { InspirationViewItem } from "@/lib/host-bridge-adapter";
import { getOrComputePaletteHex } from "@/lib/host-bridge-adapter";
import { useStudioSplit } from "./StudioSplitter";
import { createSwitchCopy } from "./studio-selection";

export interface FableStudioPageProps {
  tastes: readonly TasteManifest[];
  activeTaste: TasteDetail | null;
  activeTasteSlug: string;
  onSelectTasteSlug: (slug: string) => void;
  components: readonly ComponentMeta[];
  selectedComponentSlug: string | null;
  selectedComponent: ComponentDetail | null;
  builtin?: boolean;
  onSelectComponentSlug: (slug: string) => void;
  onComponentCreated?: (detail: ComponentDetail, originSession?: VaultSessionRef | null) => void;
  onComponentUpdated?: (
    detail: ComponentDetail,
    originSession?: VaultSessionRef | null,
    options?: { listOnly?: boolean },
  ) => void;
  onCreateManualComponent?: (sourceIds?: readonly string[]) => Promise<void> | void;
  onShowStatusToast: (tone: "success" | "error" | "info", title: string, subtitle?: string) => void;
  onOpenAiKeyDrawer?: (reasonHint?: string) => void;
  inspirations: readonly InspirationViewItem[];
  hostTheme?: "light" | "dark";
  session?: VaultSessionRef | null;
  prefillSourceId?: string | null;
  initialReferenceInspiration?: InspirationMeta | null;
  publicationSourceRef?: PublicationSourceRef;
  onOpenPublishDrawer?: () => void;
  getThumbUrl: (sha256: string, size?: 96 | 240 | 480 | 960) => string;
  getBlobUrl: (sha256: string) => string;
  onOpenAsset?: (id: string) => void;
  onOpenVault?: () => void;
  className?: string;
}

const KEYWORDS =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|\b(import|from|export|default|const|let|function|return|interface|type|extends|new|true|false|null|undefined|async|await|useState|useEffect|useRef|React)\b|(\b\d+(?:\.\d+)?\b)/g;

function highlightLine(line: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let last = 0;
  let index = 0;
  for (const match of line.matchAll(KEYWORDS)) {
    const at = match.index ?? 0;
    if (at > last) out.push(line.slice(last, at));
    const cls = match[1] ? "k-note" : match[2] ? "k-str" : match[3] ? "k-key" : "k-num";
    out.push(
      <span key={`${index++}-${at}`} className={cls}>
        {match[0]}
      </span>,
    );
    last = at + match[0].length;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}

function componentSourceName(name: string): string {
  const clean = name
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim();
  if (!clean) return "Component";
  return clean
    .split(/\s+/)
    .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1))
    .join("");
}

function parseMotionDurations(code: string): number[] {
  const found: number[] = [];
  for (const match of code.matchAll(/(?:transition|animation)[^;\n]*?(\d+(?:\.\d+)?)\s*(ms|s)/gi)) {
    found.push((match[2]?.toLowerCase() === "s" ? Number(match[1]) * 1000 : Number(match[1])) ?? 0);
  }
  return found.filter((value) => value > 0).slice(0, 6);
}

function previewPropSample(key: string): string {
  const samples: Record<string, string> = {
    label: "标签",
    value: "99.4%",
    delta: "+4.2%",
    eyebrow: "EDITORIAL",
    headline: "安静留白与清晰主次",
    summary: "主色按钮保持提取原色不失真，正文与链接文字自动保障高可读对比度。",
    title: "Action Bar",
    actionLabel: "Apply",
  };
  return samples[key] ?? key;
}

function inferPreviewDefaultProps(code: string): Record<string, string> {
  const block = /export interface \w+Props\s*{([\s\S]*?)}/.exec(code)?.[1];
  if (!block) return {};
  const out: Record<string, string> = {};
  for (const match of block.matchAll(/^\s*(\w+)\s*\??:\s*([^;\n]+)/gm)) {
    const key = match[1];
    const type = match[2]?.trim() ?? "";
    if (!key || !type || !/string|ReactNode|React\.ReactNode/.test(type)) continue;
    if (type.includes("=>")) continue;
    out[key] = previewPropSample(key);
  }
  return out;
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "—";
  if (value < 1024) return `${value} B`;
  return `${Math.max(1, Math.round(value / 1024))} KiB`;
}

function readableToken(tokens: TasteDetail["tokens"], colorKey: string, fallback: string): string {
  const raw = tokens.color[colorKey]?.$value;
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  return getOrComputePaletteHex([raw])[0] ?? fallback;
}

function initialDetail(component: ComponentDetail | null): ComponentDetail | null {
  return component ? { meta: { ...component.meta }, code: component.code } : null;
}

function mediaUrlFor(
  item: InspirationViewItem | null,
  getBlobUrl: (sha256: string) => string,
  getThumbUrl: (sha256: string, size?: 96 | 240 | 480 | 960) => string,
): string {
  if (!item) return "";
  const blob = getBlobUrl(item.blobSha256);
  if (blob) return blob;
  return getThumbUrl(item.blobSha256, 960);
}

export function previewReadingText(
  error: string | null,
  compiling: boolean,
  status: SandboxPreviewStatus,
  hasPreview: boolean,
) {
  if (error) return "预览失败";
  if (compiling) return "编译中";
  if (status === "ready") return "就绪";
  return hasPreview ? "已生成" : "等待";
}

export function FableStudioPage({
  tastes,
  activeTaste,
  activeTasteSlug,
  onSelectTasteSlug,
  components,
  selectedComponentSlug,
  selectedComponent: vaultComponent,
  builtin = false,
  onComponentCreated,
  onSelectComponentSlug,
  onComponentUpdated,
  onCreateManualComponent,
  onShowStatusToast,
  onOpenAiKeyDrawer,
  inspirations,
  hostTheme = "dark",
  session = null,
  prefillSourceId = null,
  initialReferenceInspiration = null,
  publicationSourceRef,
  onOpenPublishDrawer,
  getThumbUrl,
  getBlobUrl,
  onOpenAsset,
  onOpenVault,
  className,
}: FableStudioPageProps): React.ReactElement {
  const selectedComponent = React.useMemo(
    () => (builtin ? createSwitchCopy() : vaultComponent),
    [builtin, vaultComponent],
  );
  const mounted = React.useRef(false);
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const lastGood = React.useRef<CompileComponentPreviewResult | null>(null);
  // React can fail asynchronously after the sandbox has announced readiness.
  const previousGood = React.useRef<CompileComponentPreviewResult | null>(null);
  const bridge = React.useMemo<Partial<BowerHostBridge> | null>(
    () => (typeof window !== "undefined" && window.bowerBridge ? window.bowerBridge : null),
    [],
  );
  const [savedDetail, setSavedDetail] = React.useState<ComponentDetail | null>(() =>
    initialDetail(selectedComponent),
  );
  const [draftCode, setDraftCode] = React.useState(selectedComponent?.code ?? "");
  const [draftName, setDraftName] = React.useState(selectedComponent?.meta.name ?? "");
  const [draftSummary, setDraftSummary] = React.useState(selectedComponent?.meta.summary ?? "");
  const [draftTagsText, setDraftTagsText] = React.useState(
    (selectedComponent?.meta.tags ?? []).join("，"),
  );
  const [previewParams, setPreviewParams] = React.useState<ComponentPreviewParams>(
    selectedComponent?.meta.previewParams ?? DEFAULT_PREVIEW_PARAMS,
  );
  const [publication, setPublication] = React.useState<ComponentPublication>(
    normalizePublication(selectedComponent?.meta.publication),
  );
  const [previewResult, setPreviewResult] = React.useState<CompileComponentPreviewResult | null>(
    null,
  );
  const [compileError, setCompileError] = React.useState<string | null>(null);
  const [compiling, setCompiling] = React.useState(false);
  const [previewStatus, setPreviewStatus] = React.useState<SandboxPreviewStatus>("loading");
  const [previewActive, setPreviewActive] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const [exporting, setExporting] = React.useState(false);
  const [creatingDraft, setCreatingDraft] = React.useState(false);
  const [refreshNonce, setRefreshNonce] = React.useState(0);
  const [referenceId, setReferenceId] = React.useState<string | null>(
    initialReferenceInspiration?.id ?? selectedComponent?.meta.sourceInspirationIds?.[0] ?? null,
  );
  const [mode, setMode] = React.useState<"side" | "overlay">("side");
  const [rate, setRate] = React.useState<number>(1);
  const [timelineTime, setTimelineTime] = React.useState(0);
  const [infoOpen, setInfoOpen] = React.useState(false);
  const [aiOpen, setAiOpen] = React.useState(false);

  const draftCodeRef = React.useRef(draftCode);
  draftCodeRef.current = draftCode;
  const savedDetailRef = React.useRef(savedDetail);
  savedDetailRef.current = savedDetail;
  const draftDirtyRef = React.useRef(false);
  const editGenerationRef = React.useRef(0);
  const sessionRef = React.useRef<VaultSessionRef | null>(session);
  sessionRef.current = session;
  const activeTasteSlugRef = React.useRef(activeTasteSlug);
  activeTasteSlugRef.current = activeTasteSlug;
  const layoutRef = React.useRef<HTMLDivElement>(null);
  const lowerRef = React.useRef<HTMLDivElement>(null);
  // Subtract the toolbar (60), the two gutters (8 each) and bottom padding (8).
  const upper = useStudioSplit("horizontal", useSize(layoutRef).h - 84);
  const lower = useStudioSplit("vertical", useSize(lowerRef).w - 8);
  const stageRef = React.useRef<HTMLDivElement>(null);
  const { w: stageW, h: stageH } = useSize(stageRef);
  const editorRef = React.useRef<HTMLTextAreaElement>(null);
  const highlightRef = React.useRef<HTMLPreElement>(null);
  const gutterRef = React.useRef<HTMLDivElement>(null);
  const saveInFlightRef = React.useRef(false);

  const resolveSession = React.useCallback(async (): Promise<VaultSessionRef | null> => {
    if (sessionRef.current) return sessionRef.current;
    if (typeof bridge?.vault?.getStatus === "function") {
      const status = await bridge.vault.getStatus();
      if (status.isOpen && status.vaultInstanceKey) {
        return {
          vaultInstanceKey: status.vaultInstanceKey,
          vaultEpoch: status.vaultEpoch,
        };
      }
    }
    return null;
  }, [bridge]);

  const applyDetail = React.useCallback((detail: ComponentDetail | null) => {
    draftDirtyRef.current = false;
    setSavedDetail(initialDetail(detail));
    setDraftCode(detail?.code ?? "");
    setDraftName(detail?.meta.name ?? "");
    setDraftSummary(detail?.meta.summary ?? "");
    setDraftTagsText((detail?.meta.tags ?? []).join("，"));
    setPreviewParams(detail?.meta.previewParams ?? DEFAULT_PREVIEW_PARAMS);
    setPublication(normalizePublication(detail?.meta.publication));
    setSaveError(null);
  }, []);

  // Keep local draft in sync with the selected component unless the user is mid-edit.
  React.useEffect(() => {
    if (!selectedComponent) {
      if (!savedDetailRef.current) applyDetail(null);
      return;
    }
    if (
      draftDirtyRef.current &&
      savedDetailRef.current?.meta.slug === selectedComponent.meta.slug
    ) {
      return;
    }
    applyDetail(selectedComponent);
  }, [applyDetail, selectedComponent]);

  React.useEffect(() => {
    if (referenceId) return;
    const fallback = savedDetail?.meta.sourceInspirationIds?.[0] ?? inspirations[0]?.id ?? null;
    if (fallback) setReferenceId(fallback);
  }, [inspirations, referenceId, savedDetail]);

  const markDirty = React.useCallback(() => {
    draftDirtyRef.current = true;
    editGenerationRef.current += 1;
  }, []);

  const updateCode = React.useCallback(
    (value: string) => {
      markDirty();
      setDraftCode(value);
      draftCodeRef.current = value;
    },
    [markDirty],
  );

  const { controller: aiController, state: aiState } = useStudioAi({
    bridge: bridge as StudioAiBridgeLike,
    getSession: resolveSession,
    getComponent: () => (builtin ? null : savedDetailRef.current),
    getTasteSlug: () => activeTasteSlugRef.current || savedDetailRef.current?.meta.tasteSlug || "",
    getEditGeneration: () => editGenerationRef.current,
    onShowStatusToast,
    onOpenAiKeyDrawer,
    onProposalAccepted: (detail, context) => {
      draftDirtyRef.current = false;
      applyDetail(detail);
      onComponentUpdated?.(detail, context.originSession);
    },
  });

  const compilePreview = bridge?.components?.compilePreview;
  const previewStageParams = React.useMemo<ComponentPreviewParams>(
    () => ({
      ...previewParams,
      background: "dark",
      defaultProps: {
        ...inferPreviewDefaultProps(draftCode),
        ...previewParams.defaultProps,
      },
    }),
    [draftCode, previewParams],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshNonce intentionally recompiles the preview
  React.useEffect(() => {
    if (!savedDetail || typeof compilePreview !== "function") {
      setPreviewResult(null);
      setCompileError(null);
      setCompiling(false);
      return;
    }

    let cancelled = false;
    setCompiling(true);
    const timer = setTimeout(() => {
      void resolveSession()
        .then((resolved) => {
          if (cancelled) return null;
          if (!draftCode.trim()) throw new Error("请填写组件代码");
          return compilePreview({
            ...(resolved ? { session: resolved } : {}),
            code: draftCode,
            runtimeDeps: savedDetail.meta.runtimeDeps,
            previewParams: previewStageParams,
            tasteSlug: activeTasteSlug || savedDetail.meta.tasteSlug,
            hostTheme,
            forceRecompile: false,
          });
        })
        .then((result) => {
          if (cancelled || !result) return;
          setPreviewResult(result);
          setCompileError(null);
          setPreviewStatus(lastGood.current?.cacheKey === result.cacheKey ? "ready" : "loading");
          setPreviewActive(true);
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          setPreviewResult(lastGood.current);
          setCompileError(formatStudioError(error));
        })
        .finally(() => {
          if (!cancelled) setCompiling(false);
        });
    }, 240);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    activeTasteSlug,
    compilePreview,
    draftCode,
    hostTheme,
    previewStageParams,
    refreshNonce,
    resolveSession,
    savedDetail,
  ]);

  const handleSave = async () => {
    const detail = savedDetailRef.current;
    if (!detail || !bridge?.components?.upsert || saving || saveInFlightRef.current) return;
    saveInFlightRef.current = true;
    const generation = editGenerationRef.current;
    setSaving(true);
    setSaveError(null);
    try {
      const resolved = await resolveSession();
      if (!resolved) throw new Error("本地库尚未就绪，请稍后再试");
      if (!mounted.current) return;
      const identity = builtin
        ? buildManualComponentDraftInput({ existingSlugs: components.map((item) => item.slug) })
        : null;
      const input = buildComponentUpsertInput({
        meta: identity
          ? { ...detail.meta, slug: identity.slug, instanceUid: identity.instanceUid }
          : detail.meta,
        code: draftCode,
        name: draftName,
        summary: draftSummary,
        tagsText: draftTagsText,
        previewParams,
        publication,
        tasteSlug: activeTasteSlug || detail.meta.tasteSlug,
        session: resolved,
        expectedVersion: detail.meta.version,
        expectedInstanceUid: detail.meta.instanceUid,
        createOnly: builtin,
      });
      const updated = await bridge.components.upsert(input);
      if (!mounted.current) return;
      if (generation !== editGenerationRef.current) {
        onComponentUpdated?.(updated, resolved, { listOnly: true });
        if (!builtin) setSavedDetail(updated);
        onShowStatusToast("info", "已保存，仍有新的修改");
        return;
      }
      draftDirtyRef.current = false;
      editGenerationRef.current += 1;
      if (builtin) {
        onComponentCreated?.(updated, resolved);
      } else {
        applyDetail(updated);
        onComponentUpdated?.(updated, resolved);
      }
      onShowStatusToast("success", "组件已保存", `${updated.meta.name} · v${updated.meta.version}`);
    } catch (error) {
      if (!mounted.current) return;
      const message = formatStudioError(error);
      setSaveError(message);
      onShowStatusToast("error", "保存组件失败", message);
    } finally {
      saveInFlightRef.current = false;
      setSaving(false);
    }
  };

  const handleExport = async () => {
    const detail = savedDetailRef.current;
    if (builtin || !detail || typeof bridge?.components?.exportBundle !== "function" || exporting)
      return;
    setExporting(true);
    try {
      const resolved = await resolveSession();
      if (!resolved) throw new Error("本地库尚未就绪，请稍后再试");
      const result = await bridge.components.exportBundle({
        session: resolved,
        slug: detail.meta.slug,
      });
      onShowStatusToast("success", "静态预览包已导出", result.exportDir);
    } catch (error) {
      onShowStatusToast("error", "导出静态预览包失败", formatStudioError(error));
    } finally {
      setExporting(false);
    }
  };

  const handleCreateDraft = async () => {
    if (!onCreateManualComponent || creatingDraft) return;
    setCreatingDraft(true);
    try {
      await onCreateManualComponent(prefillSourceId ? [prefillSourceId] : undefined);
    } catch (error) {
      onShowStatusToast(
        "error",
        "新建组件失败",
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setCreatingDraft(false);
    }
  };

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(draftCode);
      onShowStatusToast("success", "代码已复制", `${componentSourceName(draftName)}.jsx`);
    } catch (error) {
      onShowStatusToast(
        "error",
        "复制代码失败",
        error instanceof Error ? error.message : String(error),
      );
    }
  };

  const detail = savedDetail;
  useWorkshopSource(
    publicationSourceRef,
    session,
    builtin ? null : vaultComponent,
    detail,
    editGenerationRef.current,
    draftCode,
    draftName,
    draftSummary,
  );
  const referenceItem = React.useMemo<InspirationViewItem | null>(() => {
    const direct = referenceId ? inspirations.find((item) => item.id === referenceId) : null;
    if (direct) return direct;
    if (initialReferenceInspiration && "paletteHex" in initialReferenceInspiration) {
      return initialReferenceInspiration as InspirationViewItem;
    }
    return null;
  }, [initialReferenceInspiration, inspirations, referenceId]);

  const referenceUrl = mediaUrlFor(referenceItem, getBlobUrl, getThumbUrl);
  const sourceName = componentSourceName(draftName || detail?.meta.name || "Component");
  const codeLines = draftCode.split("\n");
  const gutterLines = codeLines.map((_, index) => ({ index, id: `gutter-${index}` }));
  const highlightedLines = codeLines.map((line, index) => ({
    index,
    line,
    id: `code-${index}-${line.slice(0, 12)}`,
  }));
  const viewport = previewParams.viewport;
  const scale =
    stageW > 0 && stageH > 0
      ? Math.min(
          1.15,
          Math.max(0.2, Math.min(stageW / viewport.width, stageH / viewport.height) * 0.92),
        )
      : 0.75;
  const accentHex = activeTaste
    ? readableToken(activeTaste.tokens, "accent.primary", "#8C929A")
    : "#8C929A";
  const tasteDuration =
    activeTaste?.tokens.motion.base?.$value !== undefined
      ? String(activeTaste.tokens.motion.base.$value)
      : "160ms";
  const codeDurations = React.useMemo(() => parseMotionDurations(draftCode), [draftCode]);
  const timelineBars = codeDurations.map((duration, index) => ({
    id: `motion-${index}-${duration}`,
    duration,
    index,
  }));
  const timelineDuration = Math.max(0.8, Math.max(...codeDurations, 600) / 1000 + 0.3);
  const codeWindow = Math.max(
    0.15,
    Math.min(0.65, Math.max(1, codeDurations[0] ?? 240) / 1000 / timelineDuration),
  );
  const referenceDuration = referenceItem?.durationMs ? referenceItem.durationMs / 1000 : 0;

  const readings = React.useMemo(() => {
    if (!detail) return [];
    const refDims =
      referenceItem?.width && referenceItem?.height
        ? `${referenceItem.width} × ${referenceItem.height}`
        : "—";
    const refColor =
      referenceItem?.paletteHex?.[0] ??
      (referenceItem?.paletteOklch?.[0]
        ? (getOrComputePaletteHex([referenceItem.paletteOklch[0]])[0] ?? "—")
        : "—");
    const statusText = previewReadingText(
      compileError,
      compiling,
      previewStatus,
      Boolean(previewResult),
    );
    return [
      {
        id: "framework",
        label: "框架",
        ref: referenceItem ? "素材参考" : "—",
        mine: "React + Tailwind",
        ok: null as boolean | null,
      },
      {
        id: "size",
        label: "尺寸",
        ref: refDims,
        mine: `${viewport.width} × ${viewport.height}`,
        ok: refDims !== "—" && refDims === `${viewport.width} × ${viewport.height}`,
      },
      {
        id: "color",
        label: "主色",
        ref: refColor,
        mine: accentHex,
        color: true,
        ok: refColor.toLowerCase() === accentHex.toLowerCase(),
      },
      {
        id: "radius",
        label: "圆角",
        ref: "—",
        mine: String(activeTaste?.tokens.radius.md?.$value ?? "—"),
        ok: null as boolean | null,
      },
      {
        id: "space",
        label: "间距",
        ref: "—",
        mine: String(activeTaste?.tokens.spacing.md?.$value ?? "—"),
        ok: null as boolean | null,
      },
      {
        id: "motion",
        label: "基础动效",
        ref: referenceItem?.durationMs ? `${(referenceItem.durationMs / 1000).toFixed(1)}s` : "—",
        mine: tasteDuration,
        ok: null as boolean | null,
      },
      {
        id: "preview",
        label: "实时预览",
        ref: "—",
        mine: statusText,
        ok: statusText === "就绪" ? true : compileError ? false : null,
      },
      {
        id: "bundle",
        label: "预览缓存",
        ref: "—",
        mine: previewResult
          ? `${formatBytes(previewResult.bundleBytes)} · ${Math.round(previewResult.durationMs)}ms`
          : "—",
        ok: previewResult ? true : null,
      },
    ];
  }, [
    accentHex,
    activeTaste,
    compileError,
    compiling,
    detail,
    previewResult,
    previewStatus,
    referenceItem,
    tasteDuration,
    viewport.height,
    viewport.width,
  ]);
  const judged = readings.filter((row) => row.ok !== null);
  const okCount = judged.filter((row) => row.ok === true).length;

  React.useEffect(() => {
    if (previewActive) return;
    setTimelineTime(0);
  }, [previewActive]);

  React.useEffect(() => {
    if (!aiOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setAiOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [aiOpen]);

  const saveRef = React.useRef(handleSave);
  saveRef.current = handleSave;
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      if (mod && event.key.toLowerCase() === "s") {
        if (aiOpen || infoOpen) return;
        event.preventDefault();
        void saveRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [aiOpen, infoOpen]);

  const syncEditorScroll = () => {
    const area = editorRef.current;
    if (!area) return;
    if (highlightRef.current) {
      highlightRef.current.scrollTop = area.scrollTop;
      highlightRef.current.scrollLeft = area.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = area.scrollTop;
    }
  };

  const onEditorKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") {
      event.currentTarget.blur();
      return;
    }
    if (event.key !== "Tab" || event.shiftKey) return;
    event.preventDefault();
    const target = event.currentTarget;
    const start = target.selectionStart;
    const end = target.selectionEnd;
    const next = `${draftCode.slice(0, start)}  ${draftCode.slice(end)}`;
    updateCode(next);
    requestAnimationFrame(() => {
      const area = editorRef.current;
      if (!area) return;
      area.selectionStart = area.selectionEnd = start + 2;
    });
  };

  const selectComponent = (slug: string) => {
    if (slug === selectedComponentSlug || saving) return;
    if (!draftDirtyRef.current || window.confirm("切换后将丢弃未保存的修改，继续吗？"))
      onSelectComponentSlug(slug);
  };
  const referencePicker = (
    <Menu
      label="切换参考素材"
      className="refpick"
      align="start"
      trigger={(trigger) => (
        <button
          type="button"
          className="linkbtn"
          aria-expanded={trigger.open}
          onClick={trigger.onClick}
        >
          {referenceItem ? referenceItem.title : "未选择参考"}
          <Icon name="down" size={10} />
        </button>
      )}
    >
      {(close) => (
        <>
          <div className="refpick__grid">
            {inspirations.slice(0, 12).map((item) => (
              <button
                type="button"
                key={item.id}
                className={cx(item.id === referenceId && "is-on")}
                aria-label={`选择参考 ${item.title}`}
                onClick={() => {
                  setReferenceId(item.id);
                  close();
                }}
              >
                <img className="thumb" src={getThumbUrl(item.blobSha256, 240)} alt={item.title} />
                <span>{item.title}</span>
              </button>
            ))}
          </div>
          {onOpenVault && (
            <button
              type="button"
              className="textbtn"
              onClick={() => {
                close();
                onOpenVault();
              }}
            >
              去暗房挑一张截图或照片
            </button>
          )}
        </>
      )}
    </Menu>
  );

  const componentSwitcher = (
    <Menu
      label="切换组件"
      className="fstudio__component-menu"
      align="start"
      trigger={(trigger) => (
        <button
          type="button"
          className="linkbtn"
          aria-expanded={trigger.open}
          onClick={trigger.onClick}
          data-testid="studio-component-switcher"
        >
          {builtin
            ? "开关 · 内置"
            : components.length > 0
              ? `${components.length} 个组件`
              : "新建组件"}
          <Icon name="down" size={10} />
        </button>
      )}
    >
      {(close) => (
        <>
          <MenuItem
            icon="bench"
            checked={builtin}
            onClick={() => {
              close();
              selectComponent("");
            }}
          >
            开关 · 内置
          </MenuItem>
          {components.map((meta) => (
            <MenuItem
              key={meta.slug}
              icon="bench"
              checked={meta.slug === selectedComponentSlug}
              onClick={() => {
                close();
                selectComponent(meta.slug);
              }}
            >
              {meta.name}
            </MenuItem>
          ))}
          {onCreateManualComponent && (
            <MenuItem
              icon="plus"
              disabled={creatingDraft}
              onClick={() => {
                close();
                void handleCreateDraft();
              }}
            >
              {creatingDraft ? "新建中…" : "新建组件"}
            </MenuItem>
          )}
        </>
      )}
    </Menu>
  );

  return (
    <div
      ref={layoutRef}
      style={{ "--preview-height": upper.track } as React.CSSProperties}
      className={cx("studio", className)}
      data-mode={mode}
      data-testid="fable-studio-page"
    >
      <section id={upper.id} className="well bench" aria-label="参考">
        <div className="bar">
          <h1 className="bar__title">参考</h1>
          {referencePicker}
          <span className="bar__space" />
          {referenceItem && onOpenAsset && (
            <IconButton
              icon="eye"
              label="在暗房里查看"
              onClick={() => onOpenAsset(referenceItem.id)}
            />
          )}
        </div>
        <div className="bench__stage" style={{ background: "var(--stage)" }}>
          {referenceItem ? (
            <div className="fstudio__ref">
              <img
                key={referenceItem.id}
                src={referenceUrl}
                alt={referenceItem.title}
                draggable={false}
              />
              <footer>
                <span>
                  <b>{referenceItem.title}</b>
                  {referenceItem.notes?.trim() ||
                    (referenceItem.tags ?? []).slice(0, 3).join(" · ") ||
                    "本地参考素材"}
                </span>
                <em>
                  {referenceItem.width && referenceItem.height
                    ? `${referenceItem.width} × ${referenceItem.height}`
                    : (referenceItem.mimeType ?? "素材")}
                </em>
              </footer>
            </div>
          ) : (
            <div className="fstudio__empty-stage">
              <Icon name="kind" />
              <span>去暗房选一张参考素材</span>
            </div>
          )}
        </div>
      </section>

      <section className="well bench" aria-label="你的组件">
        <div className="bar">
          <h1 className="bar__title">你的组件</h1>
          {componentSwitcher}
          <span className={cx("status", (compileError || saveError) && "is-bad")} role="status">
            {compileError
              ? previewResult
                ? "预览失败，保留上次成功画面"
                : "预览失败"
              : saving
                ? "保存中…"
                : "实时预览"}
          </span>
          <span className="bar__space" />
          {detail && (
            <Button
              icon="check"
              size="s"
              disabled={saving}
              onClick={() => void handleSave()}
              data-testid="fstudio-save"
            >
              {saving ? "保存中…" : builtin ? "另存为新组件" : "保存组件"}
            </Button>
          )}
          {!builtin && onOpenPublishDrawer && detail && (
            <Button
              icon="upload"
              size="s"
              disabled={Boolean(compileError) || saving}
              onClick={onOpenPublishDrawer}
              data-testid="fstudio-publish"
            >
              发布换次数
            </Button>
          )}
        </div>
        <div
          className="bench__stage"
          ref={stageRef}
          style={{ background: mode === "overlay" ? "var(--stage)" : "var(--stage)" }}
        >
          {!detail ? (
            <div className="fstudio__empty-stage">
              <Icon name="bench" />
              <span>
                {components.length === 0
                  ? "还没有已保存的组件，先新建一个手工组件开始复刻。"
                  : "正在读取组件…"}
              </span>
              {components.length === 0 && onCreateManualComponent && (
                <Button
                  kind="primary"
                  size="s"
                  icon="plus"
                  disabled={creatingDraft}
                  onClick={() => void handleCreateDraft()}
                >
                  {creatingDraft ? "新建中…" : "新建组件"}
                </Button>
              )}
            </div>
          ) : (
            <>
              {mode === "overlay" && referenceItem && (
                <img
                  className="fstudio__ghost"
                  src={referenceUrl}
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                />
              )}
              <div
                className="fstudio__stage-inner"
                style={{
                  width: viewport.width * scale,
                  height: viewport.height * scale,
                }}
              >
                <div
                  style={{
                    width: viewport.width,
                    height: viewport.height,
                    transform: `scale(${scale})`,
                    transformOrigin: "top left",
                  }}
                >
                  {previewResult ? (
                    <SandboxPreview
                      key={previewResult.cacheKey}
                      cacheKey={previewResult.cacheKey}
                      previewUrl={previewResult.previewUrl}
                      title={`${draftName || detail.meta.name} 预览`}
                      active={previewActive}
                      canvasColorScheme={hostTheme}
                      onStatusChange={(status) => {
                        if (!mounted.current) return;
                        setPreviewStatus(status);
                        if (status === "ready") {
                          if (lastGood.current?.cacheKey !== previewResult.cacheKey) {
                            previousGood.current = lastGood.current;
                            lastGood.current = previewResult;
                          }
                        } else if (status === "error") {
                          if (lastGood.current?.cacheKey === previewResult.cacheKey) {
                            lastGood.current = previousGood.current;
                            previousGood.current = null;
                          }
                          setPreviewResult(lastGood.current);
                          setCompileError("组件运行失败，请检查代码后重试");
                        }
                      }}
                    />
                  ) : (
                    <div className="fstudio__preview-wait" role="status">
                      {compileError
                        ? compileError
                        : compiling || typeof compilePreview === "function"
                          ? "正在准备预览…"
                          : "当前数据不能预览源码"}
                    </div>
                  )}
                </div>
              </div>
              {!previewActive && previewResult && (
                <div className="fstudio__paused">
                  <Icon name="pause" />
                  预览已暂停
                </div>
              )}
            </>
          )}
        </div>
      </section>

      {upper.splitter}
      <div className="studio__time">
        <div className="transport__keys">
          <IconButton
            icon="stepBack"
            label="上一帧"
            onClick={() => setTimelineTime((t) => Math.max(0, t - 0.05 * rate))}
          />
          <IconButton
            icon={previewActive ? "pause" : "play"}
            label={previewActive ? "暂停预览" : "播放预览"}
            onClick={() => setPreviewActive((v) => !v)}
          />
          <IconButton
            icon="stepFwd"
            label="下一帧"
            onClick={() => setTimelineTime((t) => Math.min(timelineDuration, t + 0.05 * rate))}
          />
        </div>
        <div
          className="ruler fstudio__ruler"
          role="slider"
          tabIndex={0}
          aria-label="预览时间轴"
          aria-valuemin={0}
          aria-valuemax={timelineDuration}
          aria-valuenow={Number(timelineTime.toFixed(2))}
          style={
            {
              "--minor": `${10 / timelineDuration}%`,
              "--major": `${100 / timelineDuration}%`,
            } as React.CSSProperties
          }
          onPointerDown={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setTimelineTime(
              Math.max(
                0,
                Math.min(
                  timelineDuration,
                  ((event.clientX - rect.left) / rect.width) * timelineDuration,
                ),
              ),
            );
          }}
        >
          <span className="lane">
            <b>参考</b>
            {referenceDuration > 0 && (
              <i
                className="lane__bar"
                style={{
                  left: "0%",
                  width: `${Math.min(100, (referenceDuration / timelineDuration) * 100)}%`,
                }}
              />
            )}
          </span>
          <span className="lane">
            <b>你的</b>
            {timelineBars.map((bar) => (
              <i
                key={bar.id}
                className={cx("lane__bar", bar.index % 2 === 1 && "lane__bar--lead")}
                style={{
                  left: `${Math.min(90, bar.index * 14)}%`,
                  width: `${Math.min(100, (bar.duration / 1000 / timelineDuration) * 100)}%`,
                }}
              />
            ))}
            {codeDurations.length === 0 && (
              <i
                className="lane__bar"
                style={{ left: "0%", width: `${Math.min(100, codeWindow * 100)}%` }}
              />
            )}
          </span>
          <span className="ruler__ticks" />
          {Array.from(
            { length: Math.floor(timelineDuration / 0.5 + 1e-6) + 1 },
            (_, index) => index * 0.5,
          ).map((mark) => (
            <span
              key={mark}
              className="ruler__mark"
              style={{ left: `${(mark / timelineDuration) * 100}%` }}
            >
              {mark.toFixed(1)}s
            </span>
          ))}
          <i
            className="ruler__needle"
            style={{ left: `${(timelineTime / timelineDuration) * 100}%` }}
          />
        </div>
        <Segmented
          label="播放速度"
          value={rate}
          options={[
            [0.5, "½×"],
            [1, "1×"],
            [2, "2×"],
          ]}
          onChange={setRate}
        />
        <IconButton
          icon="expand"
          label="重新编译预览"
          onClick={() => {
            setPreviewActive(true);
            setRefreshNonce((value) => value + 1);
          }}
        />
        <Segmented
          label="对照方式"
          value={mode}
          options={[
            ["side", "并排", "compare"],
            ["overlay", "叠影", "overlay"],
          ]}
          onChange={setMode}
        />
      </div>

      <div
        className="studio-lower"
        ref={lowerRef}
        style={{ "--readings-width": lower.track } as React.CSSProperties}
      >
        <section id={lower.id} className="well readings" aria-label="对照读数">
          <div className="bar">
            <h2 className="bar__title">对照读数</h2>
            <span className="bar__count">
              {judged.length > 0
                ? `${okCount} / ${judged.length} 项一致`
                : `${readings.length} 项实时读数`}
            </span>
            <span className="bar__space" />
            {onOpenAiKeyDrawer && (
              <IconButton
                icon="dna"
                label="AI 复刻与微调"
                onClick={() =>
                  builtin ? onShowStatusToast("info", "请先另存为新组件") : setAiOpen(true)
                }
                data-testid="fstudio-ai-open"
              />
            )}
          </div>
          <div className="readings__scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">项目</th>
                  <th scope="col">参考</th>
                  <th scope="col">你的</th>
                  <th scope="col">
                    <span className="sr">操作</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {readings.map((row) => (
                  <tr key={row.id} className={cx(row.ok === false && "is-off")}>
                    <th scope="row">{row.label}</th>
                    <td>
                      {"color" in row && row.color ? (
                        <>
                          <i
                            className="dot"
                            style={{
                              background: row.ref && row.ref !== "—" ? row.ref : "transparent",
                            }}
                          />
                          {row.ref}
                        </>
                      ) : (
                        (row.ref ?? "—")
                      )}
                    </td>
                    <td>
                      {"color" in row && row.color ? (
                        <>
                          <i className="dot" style={{ background: row.mine }} />
                          {row.mine}
                        </>
                      ) : (
                        row.mine
                      )}
                    </td>
                    <td>
                      {row.ok === true ? (
                        <Icon name="check" size={14} />
                      ) : row.ok === false ? (
                        <span className="fstudio__dot-bad" aria-hidden="true" />
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {lower.splitter}
        <section className="well editor" aria-label="代码">
          <div className="bar">
            <h2 className="bar__title">{sourceName}.jsx</h2>
            <span className="bar__count editor__note">
              <span>React 和 Tailwind</span>
              <span>Tab 缩进，按 Esc 离开编辑区</span>
            </span>
            <span className="bar__space" />
            {detail && (
              <button
                type="button"
                className="textbtn"
                onClick={() => {
                  draftDirtyRef.current = false;
                  setDraftCode(detail.code);
                  setSaveError(null);
                }}
              >
                还原
              </button>
            )}
            <IconButton icon="code" label="组件资料" onClick={() => setInfoOpen(true)} />
            <IconButton icon="copy" label="复制代码" onClick={() => void handleCopyCode()} />
          </div>
          <div className="editor__body">
            <div className="editor__gutter" ref={gutterRef} aria-hidden="true">
              {gutterLines.map((line) => (
                <span key={line.id}>{line.index + 1}</span>
              ))}
            </div>
            <div className="editor__text">
              <pre ref={highlightRef} aria-hidden="true">
                {highlightedLines.map((line) => (
                  <React.Fragment key={line.id}>
                    {highlightLine(line.line)}
                    {line.index < codeLines.length - 1 ? "\n" : ""}
                  </React.Fragment>
                ))}
              </pre>
              <textarea
                ref={editorRef}
                aria-label="组件代码"
                data-testid="fstudio-code-editor"
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                wrap="off"
                value={draftCode}
                onChange={(event) => updateCode(event.target.value)}
                onScroll={syncEditorScroll}
                onKeyDown={onEditorKeyDown}
              />
            </div>
          </div>
          {compileError && (
            <p className="editor__error" role="alert">
              {compileError}
            </p>
          )}
        </section>
      </div>
      {infoOpen && detail && (
        <Dialog title="组件资料" className="fstudio-meta" onClose={() => setInfoOpen(false)}>
          <h2>组件资料</h2>
          <p className="fstudio-meta__lead">
            {builtin
              ? "正在编辑内置开关的副本，另存后可继续使用。"
              : `${detail.meta.slug} · v${detail.meta.version} · 保存前可先调整名称、分类与说明。`}
          </p>
          <label className="label" htmlFor="fstudio-name">
            组件名称
          </label>
          <div className="field">
            <input
              id="fstudio-name"
              value={draftName}
              maxLength={120}
              onChange={(event) => {
                markDirty();
                setDraftName(event.target.value);
              }}
            />
          </div>
          <label className="label" htmlFor="fstudio-tags">
            审美标签（逗号分隔）
          </label>
          <div className="field">
            <input
              id="fstudio-tags"
              value={draftTagsText}
              onChange={(event) => {
                markDirty();
                setDraftTagsText(event.target.value);
              }}
            />
          </div>
          <label className="label" htmlFor="fstudio-summary">
            一句话说明
          </label>
          <div className="field">
            <input
              id="fstudio-summary"
              value={draftSummary}
              maxLength={1000}
              onChange={(event) => {
                markDirty();
                setDraftSummary(event.target.value);
              }}
            />
          </div>
          {tastes.length > 0 && (
            <>
              <label className="label" htmlFor="fstudio-taste">
                使用的 Taste DNA
              </label>
              <div className="field">
                <select
                  id="fstudio-taste"
                  value={activeTasteSlug}
                  onChange={(event) => onSelectTasteSlug(event.target.value)}
                >
                  {tastes.map((taste) => (
                    <option key={taste.slug} value={taste.slug}>
                      {taste.name}
                      {taste.isDemo ? " · 示范" : ""}
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}
          <div className="fstudio-meta__foot">
            <Button
              size="s"
              icon="upload"
              disabled={
                builtin || exporting || typeof bridge?.components?.exportBundle !== "function"
              }
              onClick={() => void handleExport()}
            >
              {exporting ? "导出中…" : "导出静态预览包"}
            </Button>
            <Button
              kind="primary"
              size="l"
              icon="check"
              disabled={saving}
              onClick={() => void handleSave()}
            >
              {saving ? "保存中…" : builtin ? "另存为新组件" : "保存组件"}
            </Button>
          </div>
          <p className="fstudio-meta__note">
            保存会写入本地库的组件源码与 meta.json；静态预览包包含可直接打开的 HTML 预览。
          </p>
        </Dialog>
      )}

      {aiOpen && detail && (
        // biome-ignore lint/a11y/noStaticElementInteractions: backdrop click delegates to close action
        <div
          className="fstudio__sheet-scrim"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setAiOpen(false);
          }}
        >
          <aside
            className="fstudio__sheet"
            role="dialog"
            aria-modal="true"
            aria-label="AI 复刻与微调"
          >
            <header>
              <h2>AI 复刻与微调</h2>
              <IconButton icon="close" label="关闭 AI 面板" onClick={() => setAiOpen(false)} />
            </header>
            <div className="fstudio__sheet-body">
              <StudioAiPanel
                controller={aiController}
                state={aiState}
                component={detail}
                onShowStatusToast={onShowStatusToast}
                seedSourceId={prefillSourceId}
                onCreateManualFromSources={(ids) => {
                  if (onCreateManualComponent) {
                    void onCreateManualComponent(ids);
                    setAiOpen(false);
                  }
                }}
                creatingManualDraft={creatingDraft}
              />
            </div>
          </aside>
        </div>
      )}

      {(saveError || (compileError && !detail)) && (
        <div className="fstudio__alert" role="alert">
          {saveError ?? compileError}
        </div>
      )}
    </div>
  );
}
