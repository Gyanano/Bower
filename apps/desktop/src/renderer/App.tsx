import {
  type AiJobRecord,
  type AiKeyStatus,
  type AiProviderId,
  type AiSettings,
  AiSettingsSchema,
  type AppInfo,
  type ApplyTasteAiProposalInput,
  type BoardEntity,
  type BowerDeepLink,
  type ColorFilteredInspirationItem,
  type ComponentDetail,
  type ComponentMeta,
  type DimensionTag,
  type ExtensionBridgeStatus,
  formatMediaSessionKey,
  GEMINI_API_ORIGIN,
  normalizeHttpOrigin,
  type TasteDetail,
  type TasteManifest,
  type TasteSwatchOverrides,
  type UpdateAiSettingsInput,
  type UpdateInspirationInput,
  type VaultSessionRef,
  type VaultStartupState,
  type VaultStatus,
} from "@bower/shared";
import { AlertTriangle, FolderOpen, RefreshCw } from "lucide-react";
import * as React from "react";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BowerMark } from "@/components/brand/bower-mark";
import { AiStatusRing } from "@/components/kokonutui/ai-status-ring";
import type { CommandPaletteNavItem } from "@/components/smoothui/command-palette";
import type { QuickLookItem } from "@/components/smoothui/quick-look-modal";
import { buildManualComponentDraftInput } from "@/components/studio/manual-draft";
import { Button, Drawer, PanelErrorBoundary } from "@/components/ui";
import type { PendingDistillationProposal } from "@/components/workbench/ai-diff-drawer";
import { GallerySearchInput } from "@/components/workbench/gallery-search-input";
import { InspirationInspectorDrawer } from "@/components/workbench/inspiration-inspector-drawer";
import { InspirationWorkspace } from "@/components/workbench/inspiration-workspace";
import { LivingTasteRibbon, type RibbonColorDot } from "@/components/workbench/living-taste-ribbon";
import { StudioAmbientLayer } from "@/components/workbench/studio-ambient-layer";
import { StudioSidebar, type StudioView } from "@/components/workbench/studio-sidebar";
import { type TasteCorpusScope, TasteWorkbench } from "@/components/workbench/taste-workbench";
import {
  type DemoUndoToastState,
  type DimensionCaptureToastState,
  enqueueStatusToast,
  type ImportProgressToastState,
  type StatusToastItem,
  ToastCenter,
} from "@/components/workbench/toast-center";
import {
  type CaptureScope,
  DEFAULT_PERSONAL_TASTE_NAME,
  DEFAULT_PERSONAL_TASTE_SLUG,
  extractClipboardImageFiles,
  extractDroppedMediaFiles,
  isDemoBoard,
  resolveImportTarget,
  STARTER_DEMO_BOARD_SLUG,
  sanitizeScopeForBoards,
  shouldIgnoreGlobalPasteEvent,
  shouldResetScopeOnVaultTransition,
} from "@/lib/capture-routing";
import {
  attachDeepLinkLifecycle,
  requestAndCopyPairingCode,
  resolveDeepLinkNavigation,
} from "@/lib/deep-link-controller";
import { getHostBridge, hasHostBridge } from "@/lib/host-bridge";
import {
  advancePaginationOffset,
  applyIncrementalVaultEvent,
  createImportBatchTracker,
  getHostTheme,
  getOrComputePaletteHex,
  type HostTheme,
  hydrateCrossPageMatches,
  hydrateInspiration,
  type InspirationViewItem,
  inferInspirationMediaKind,
  listInspirationsPage,
  mergeInspirationsForDisplay,
  recalibrateLoadedInspirationsPage,
  removeLoadedInspiration,
  getBlobUrl as resolveBlobUrl,
  getThumbUrl as resolveThumbUrl,
  runSessionBoundImageImportBatch,
  syncHostTheme,
  type ThumbSize,
} from "@/lib/host-bridge-adapter";
import { resolveAnchoredQuickLookIndex } from "@/lib/media-layout";
import {
  aggregateCorpusPalette,
  type BoundAiKeyDraft,
  type BoundAiKeyDraftMap,
  type BoundTasteDetail,
  computeConfirmedEndpointOrigin,
  createWorkspaceRefreshTracker,
  deriveTasteTokensCached,
  isInboxInspiration,
  isSameVaultSession,
  mergePreservedSourceInspirationIds,
  resolveActiveTasteForSession,
  resolveBoundAiKeyDraft,
} from "@/lib/taste-helpers";
import { oklchToDisplayHex, slugifyBoardName } from "@/lib/utils";
import { classifyVaultEvent } from "@/lib/vault-events";

// P2-12: code-split secondary modals & drawers out of the initial critical path
const QuickLookModal = React.lazy(() =>
  import("@/components/smoothui/quick-look-modal").then((m) => ({ default: m.QuickLookModal })),
);
const CommandPalette = React.lazy(() =>
  import("@/components/smoothui/command-palette").then((m) => ({ default: m.CommandPalette })),
);
const ComponentsGallery = React.lazy(() =>
  import("@/components/workbench/components-gallery").then((m) => ({
    default: m.ComponentsGallery,
  })),
);
const SettingsView = React.lazy(() =>
  import("@/components/workbench/settings-view").then((m) => ({ default: m.SettingsView })),
);
const AiKeyDrawer = React.lazy(() =>
  import("@/components/workbench/ai-key-drawer").then((m) => ({ default: m.AiKeyDrawer })),
);
const AiDiffDrawer = React.lazy(() =>
  import("@/components/workbench/ai-diff-drawer").then((m) => ({ default: m.AiDiffDrawer })),
);
const PairingCardModal = React.lazy(() =>
  import("@/components/workbench/pairing-card-modal").then((m) => ({
    default: m.PairingCardModal,
  })),
);

const AI_PROVIDER_IDS_LIST: readonly AiProviderId[] = ["openai-compatible", "gemini"];
const INITIAL_PAGE_LIMIT = 60;

function readInitialTheme(): HostTheme {
  if (typeof document === "undefined") {
    return "dark";
  }
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type MotionMediaKind = "video" | "gif";

interface MotionCursorState {
  sessionKey: string;
  initialized: boolean;
  video: { offset: number; hasMore: boolean };
  gif: { offset: number; hasMore: boolean };
}

const MOTION_MEDIA_KINDS: readonly MotionMediaKind[] = ["video", "gif"];

function createEmptyMotionCursor(): MotionCursorState {
  return {
    sessionKey: "",
    initialized: false,
    video: { offset: 0, hasMore: false },
    gif: { offset: 0, hasMore: false },
  };
}

function motionSessionKey(session: VaultSessionRef | null): string {
  return session ? `${session.vaultInstanceKey}:${session.vaultEpoch}` : "";
}

function isMotionInspiration(
  item: Pick<InspirationViewItem, "mediaKind" | "mimeType" | "ext">,
): boolean {
  const kind = inferInspirationMediaKind(item);
  return kind === "gif" || kind === "video";
}

function mergeMotionInspirations(
  existing: readonly InspirationViewItem[],
  incoming: readonly InspirationViewItem[],
): InspirationViewItem[] {
  const byId = new Map<string, InspirationViewItem>();
  for (const item of existing) {
    byId.set(item.id, item);
  }
  for (const item of incoming) {
    if (!byId.has(item.id)) {
      byId.set(item.id, item);
    }
  }
  return [...byId.values()].sort(
    (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id),
  );
}

export function App() {
  const bridgeAvailable = hasHostBridge();
  const [scope, setScope] = useState<CaptureScope>({ kind: "all" });
  const [theme, setTheme] = useState<HostTheme>(readInitialTheme);
  const [studioView, setStudioView] = useState<StudioView>("all");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [replicateSeedSourceId, setReplicateSeedSourceId] = useState<string | null>(null);

  // Drawers & Modals
  const [tuneDrawerOpen, setTuneDrawerOpen] = useState(false);
  const [settingsDrawerOpen, setSettingsDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [quickLookOpen, setQuickLookOpen] = useState(false);
  const [quickLookItemId, setQuickLookItemId] = useState<string | null>(null);
  const [quickLookFallbackIndex, setQuickLookFallbackIndex] = useState(0);
  const [inspectorId, setInspectorId] = useState<string | null>(null);
  const [pairingModalOpen, setPairingModalOpen] = useState(false);
  const [keyDrawerOpen, setKeyDrawerOpen] = useState(false);
  const [keyDrawerReason, setKeyDrawerReason] = useState<string | null>(null);
  const [diffDrawerOpen, setDiffDrawerOpen] = useState(false);

  // Core host state
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [startupState, setStartupState] = useState<VaultStartupState | null>(null);
  const [vaultStatus, setVaultStatus] = useState<VaultStatus | null>(null);

  const [boards, setBoards] = useState<BoardEntity[]>([]);
  const [allInspirations, setAllInspirations] = useState<InspirationViewItem[]>([]);
  const [hasMoreInspirations, setHasMoreInspirations] = useState(false);
  const [loadingMoreInspirations, setLoadingMoreInspirations] = useState(false);
  const [motionItems, setMotionItems] = useState<InspirationViewItem[]>([]);
  const [motionHasMore, setMotionHasMore] = useState(false);
  const [loadingMoreMotion, setLoadingMoreMotion] = useState(false);
  const [motionTotal, setMotionTotal] = useState(0);
  const [tastes, setTastes] = useState<TasteManifest[]>([]);
  const [activeTasteSlug, setActiveTasteSlug] = useState<string>("");
  const [activeTasteRecord, setActiveTasteRecord] = useState<BoundTasteDetail | null>(null);
  const [loadingActiveTaste, setLoadingActiveTaste] = useState(false);
  const [components, setComponents] = useState<ComponentMeta[]>([]);
  const [selectedComponentSlug, setSelectedComponentSlug] = useState<string>("");
  const [selectedComponentDetail, setSelectedComponentDetail] = useState<ComponentDetail | null>(
    null,
  );

  // Gallery filters
  const [searchQuery, setSearchQuery] = useState("");
  const [dimensionFilter, setDimensionFilter] = useState<DimensionTag | null>(null);
  const [activeColorFilter, setActiveColorFilter] = useState<{
    targetOklch: string;
    label: string;
    swatchHex: string;
  } | null>(null);
  const [filteredIdsBySearch, setFilteredIdsBySearch] = useState<Set<string> | null>(null);
  const [colorMatches, setColorMatches] = useState<Map<string, ColorFilteredInspirationItem>>(
    new Map(),
  );
  const [supplementalItemsById, setSupplementalItemsById] = useState<
    Map<string, InspirationViewItem>
  >(() => new Map());
  const [loadingFilterResults, setLoadingFilterResults] = useState(false);
  const [loadingGallery, setLoadingGallery] = useState(false);

  // Taste corpus scope
  const [tasteCorpusScope, setTasteCorpusScope] = useState<TasteCorpusScope>("all-personal");
  const [tasteCorpusBoardSlug, setTasteCorpusBoardSlug] = useState<string | null>(null);

  // AI & Extension settings
  const [aiSettings, setAiSettings] = useState<AiSettings>(() => AiSettingsSchema.parse({}));
  const [keyStatuses, setKeyStatuses] = useState<Partial<Record<AiProviderId, AiKeyStatus>>>({});
  const [keyDrafts, setKeyDrafts] = useState<BoundAiKeyDraftMap>({
    "openai-compatible": null,
    gemini: null,
  });
  const [keyBusyProviders, setKeyBusyProviders] = useState<Partial<Record<AiProviderId, boolean>>>(
    {},
  );
  const [aiJobsById, setAiJobsById] = useState<Record<string, AiJobRecord>>({});
  const [pendingDistillation, setPendingDistillation] =
    useState<PendingDistillationProposal | null>(null);
  const [extensionStatus, setExtensionStatus] = useState<ExtensionBridgeStatus | null>(null);

  // Toasts & transient feedback
  const [dimensionToast, setDimensionToast] = useState<DimensionCaptureToastState | null>(null);
  const [undoDemoToast, setUndoDemoToast] = useState<DemoUndoToastState | null>(null);
  const [statusToasts, setStatusToasts] = useState<StatusToastItem[]>([]);
  const [importProgress, setImportProgress] = useState<ImportProgressToastState | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [globalDragOver, setGlobalDragOver] = useState(false);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [ribbonPulsing, setRibbonPulsing] = useState(false);

  const mainScrollRef = useRef<HTMLElement | null>(null);
  const collectInputRef = useRef<HTMLInputElement | null>(null);
  const pendingAiRetryRef = useRef<(() => Promise<void>) | null>(null);
  const sessionRef = useRef<VaultSessionRef | null>(null);
  const activeTasteSlugRef = useRef<string>("");
  const activeTasteRecordRef = useRef<BoundTasteDetail | null>(null);
  const inspirationsRef = useRef<readonly InspirationViewItem[]>([]);
  const boardsRef = useRef<readonly BoardEntity[]>([]);
  const tastesRef = useRef<readonly TasteManifest[]>([]);
  const componentsRef = useRef<readonly ComponentMeta[]>([]);
  const refreshTrackerRef = useRef(createWorkspaceRefreshTracker());
  const toastSeqRef = useRef(0);
  const pulseTimerRef = useRef<number | null>(null);
  const importBatchTrackerRef = useRef(createImportBatchTracker());
  const selectedComponentSlugRef = useRef<string>("");
  const selectedComponentDetailRef = useRef<ComponentDetail | null>(null);
  const themeHydratedRef = useRef(!hasHostBridge());
  const userToggledThemeRef = useRef(false);
  const vaultCountsRef = useRef<VaultStatus["counts"] | undefined>(undefined);
  const scopeCountsRef = useRef<VaultStatus["scopeCounts"] | undefined>(undefined);
  const nextPageOffsetRef = useRef<number | null>(null);
  const needsLoadedPageRecalibrationRef = useRef(false);
  const displayedInspirationsRef = useRef<readonly InspirationViewItem[]>([]);
  const personalCorpusRef = useRef<readonly InspirationViewItem[]>([]);
  const hasMoreInspirationsRef = useRef(false);
  const galleryRevisionRef = useRef(0);
  const recalibrationPromiseRef = useRef<Promise<void> | null>(null);
  const recalibrateLoadedPrefixRef = useRef<() => Promise<void>>(async () => undefined);
  const refreshWorkspaceDataRef = useRef<
    (options?: {
      initialColdLoad?: boolean;
      retriedAfterDeferredSeed?: boolean;
      staleRetryCount?: number;
    }) => Promise<void>
  >(async () => undefined);
  const motionItemsRef = useRef<readonly InspirationViewItem[]>([]);
  const motionHasMoreRef = useRef(false);
  const motionCursorRef = useRef<MotionCursorState>(createEmptyMotionCursor());
  const motionLoadPromiseRef = useRef<Promise<void> | null>(null);
  const inspectorIdRef = useRef<string | null>(null);
  const inspectorRequestKeyRef = useRef<string | null>(null);
  const supplementalItemsByIdRef = useRef<ReadonlyMap<string, InspirationViewItem>>(new Map());

  inspirationsRef.current = allInspirations;
  boardsRef.current = boards;
  tastesRef.current = tastes;
  componentsRef.current = components;
  selectedComponentSlugRef.current = selectedComponentSlug;
  selectedComponentDetailRef.current = selectedComponentDetail;
  activeTasteRecordRef.current = activeTasteRecord;
  vaultCountsRef.current = vaultStatus?.counts;
  scopeCountsRef.current = vaultStatus?.scopeCounts;
  hasMoreInspirationsRef.current = hasMoreInspirations;
  motionItemsRef.current = motionItems;
  motionHasMoreRef.current = motionHasMore;
  inspectorIdRef.current = inspectorId;
  supplementalItemsByIdRef.current = supplementalItemsById;

  const currentSession: VaultSessionRef | null = useMemo(() => {
    if (!vaultStatus?.isOpen || !vaultStatus.vaultInstanceKey) {
      return null;
    }
    return {
      vaultInstanceKey: vaultStatus.vaultInstanceKey,
      vaultEpoch: vaultStatus.vaultEpoch,
    };
  }, [vaultStatus?.isOpen, vaultStatus?.vaultInstanceKey, vaultStatus?.vaultEpoch]);

  useEffect(() => {
    sessionRef.current = currentSession;
  }, [currentSession]);

  useEffect(() => {
    activeTasteSlugRef.current = activeTasteSlug;
  }, [activeTasteSlug]);

  useEffect(() => {
    return () => {
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
      }
    };
  }, []);

  const triggerRibbonPulse = useCallback(() => {
    setRibbonPulsing(true);
    if (pulseTimerRef.current !== null) {
      window.clearTimeout(pulseTimerRef.current);
    }
    pulseTimerRef.current = window.setTimeout(() => {
      pulseTimerRef.current = null;
      setRibbonPulsing(false);
    }, 700);
  }, []);

  const activeTasteManifest = useMemo(
    () => tastes.find((t) => t.slug === activeTasteSlug) ?? null,
    [activeTasteSlug, tastes],
  );
  const resolvedTasteRecord = useMemo(
    () =>
      resolveActiveTasteForSession(
        activeTasteRecord,
        currentSession,
        activeTasteSlug,
        activeTasteManifest?.instanceUid ?? null,
      ),
    [activeTasteManifest?.instanceUid, activeTasteRecord, activeTasteSlug, currentSession],
  );
  const activeTasteDetail = resolvedTasteRecord?.detail ?? null;

  const pushStatusToast = useCallback(
    (
      tone: StatusToastItem["tone"],
      title: string,
      subtitle?: string,
      action?: { label: string; onAction: () => void },
      category?: string,
    ) => {
      const id = `toast-${++toastSeqRef.current}`;
      setStatusToasts((prev) =>
        enqueueStatusToast(prev, {
          id,
          tone,
          title,
          subtitle,
          category,
          actionLabel: action?.label,
          onAction: action?.onAction,
        }),
      );
    },
    [],
  );

  const dismissStatusToast = useCallback((id: string) => {
    setStatusToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Hydrate authoritative host theme (Electron main settings.json) on mount before writing back
  useEffect(() => {
    if (!hasHostBridge()) {
      return;
    }
    let cancelled = false;
    void getHostTheme(getHostBridge()).then((hostState) => {
      if (cancelled) {
        return;
      }
      themeHydratedRef.current = true;
      if (hostState && !userToggledThemeRef.current) {
        const resolved: HostTheme = hostState.resolvedTheme === "dark" ? "dark" : "light";
        void syncHostTheme(null, resolved, { persistToHost: false });
        setTheme((prev) => (prev === resolved ? prev : resolved));
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Theme sync (Direction A default light <-> Direction B dark)
  useEffect(() => {
    const persistToHost = themeHydratedRef.current;
    void syncHostTheme(hasHostBridge() && persistToHost ? getHostBridge() : null, theme, {
      persistToHost,
    });
  }, [theme]);

  useEffect(() => {
    const handleThemeChange = (event: Event) => {
      const detail = (event as CustomEvent<HostTheme>).detail;
      if (detail === "light" || detail === "dark") {
        userToggledThemeRef.current = true;
        themeHydratedRef.current = true;
        setTheme(detail);
      }
    };
    window.addEventListener("bower-theme-change", handleThemeChange);
    return () => window.removeEventListener("bower-theme-change", handleThemeChange);
  }, []);

  const handleToggleTheme = useCallback(() => {
    userToggledThemeRef.current = true;
    themeHydratedRef.current = true;
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  }, []);

  // Clear secret drafts whenever Settings Drawer closes (SPEC-R3-2)
  useEffect(() => {
    if (!settingsDrawerOpen) {
      setKeyDrafts({ "openai-compatible": null, gemini: null });
    }
  }, [settingsDrawerOpen]);

  const handleKeyDraftChange = useCallback(
    (provider: AiProviderId, draft: BoundAiKeyDraft | null) => {
      if (!draft?.value) {
        setKeyDrafts((prev) => (prev[provider] === null ? prev : { ...prev, [provider]: null }));
        return;
      }
      const expectedOrigin = computeConfirmedEndpointOrigin(provider, aiSettings);
      if (
        !expectedOrigin ||
        draft.provider !== provider ||
        draft.confirmedOrigin !== expectedOrigin
      ) {
        setKeyDrafts((prev) => (prev[provider] === null ? prev : { ...prev, [provider]: null }));
        return;
      }
      setKeyDrafts((prev) => ({ ...prev, [provider]: draft }));
    },
    [aiSettings],
  );

  const refreshKeyStatuses = useCallback(async () => {
    if (!hasHostBridge()) return;
    const bridge = getHostBridge();
    const statuses = await Promise.all(
      AI_PROVIDER_IDS_LIST.map((provider) => bridge.secrets.getAiKeyStatus(provider)),
    );
    const next: Partial<Record<AiProviderId, AiKeyStatus>> = {};
    for (const s of statuses) {
      next[s.provider] = s;
    }
    setKeyStatuses(next);
  }, []);

  const resetWorkspaceForTransition = useCallback((options?: { resetScopeAndToasts?: boolean }) => {
    refreshTrackerRef.current.beginTransition();
    importBatchTrackerRef.current.resetForVaultTransition();
    setImportProgress(null);
    galleryRevisionRef.current += 1;
    activeTasteSlugRef.current = "";
    nextPageOffsetRef.current = null;
    hasMoreInspirationsRef.current = false;
    needsLoadedPageRecalibrationRef.current = false;
    motionCursorRef.current = createEmptyMotionCursor();
    motionItemsRef.current = [];
    motionHasMoreRef.current = false;
    motionLoadPromiseRef.current = null;
    inspectorRequestKeyRef.current = null;
    boardsRef.current = [];
    inspirationsRef.current = [];
    selectedComponentSlugRef.current = "";
    selectedComponentDetailRef.current = null;
    setQuickLookOpen(false);
    setQuickLookItemId(null);
    setQuickLookFallbackIndex(0);
    setWorkspaceReady(false);
    setBoards([]);
    setAllInspirations([]);
    setHasMoreInspirations(false);
    setMotionItems([]);
    setMotionHasMore(false);
    setMotionTotal(0);
    setLoadingMoreMotion(false);
    setTastes([]);
    setComponents([]);
    setActiveTasteSlug("");
    setActiveTasteRecord(null);
    setLoadingActiveTaste(false);
    setSelectedComponentSlug("");
    setSelectedComponentDetail(null);
    setReplicateSeedSourceId(null);
    setPendingDistillation(null);
    setDiffDrawerOpen(false);
    setInspectorId(null);
    setFilteredIdsBySearch(null);
    setColorMatches(new Map());
    setSupplementalItemsById(new Map());
    setLoadingFilterResults(false);
    setKeyDrafts({ "openai-compatible": null, gemini: null });
    if (options?.resetScopeAndToasts) {
      setScope({ kind: "all" });
      setStudioView("all");
      setSearchQuery("");
      setDimensionFilter(null);
      setActiveColorFilter(null);
      setDimensionToast(null);
      setUndoDemoToast(null);
      setStatusToasts([]);
      setTasteCorpusScope("all-personal");
      setTasteCorpusBoardSlug(null);
    }
  }, []);

  // Full workspace bootstrap / vault switch / manual reconcile ONLY (never called on routine single edits)
  const refreshWorkspaceData = useCallback(
    async (options?: {
      initialColdLoad?: boolean;
      retriedAfterDeferredSeed?: boolean;
      staleRetryCount?: number;
    }) => {
      if (!hasHostBridge()) return;
      const bridge = getHostBridge();
      const batchId = refreshTrackerRef.current.beginBatch();
      const snapshotRevision = galleryRevisionRef.current;
      if (options?.initialColdLoad || inspirationsRef.current.length === 0) {
        setLoadingGallery(true);
      }
      try {
        const prevById = new Map(inspirationsRef.current.map((item) => [item.id, item]));
        const [status, boardList, inspPage, tasteList, compList, settings, extStatus, jobs] =
          await Promise.all([
            bridge.vault.getStatus(),
            bridge.boards.list(),
            listInspirationsPage(
              bridge,
              { includeDemo: true, limit: INITIAL_PAGE_LIMIT, offset: 0, compact: true },
              prevById,
            ),
            bridge.tastes.list(),
            bridge.components.list(),
            bridge.ai.getSettings(),
            bridge.extensionBridge.getStatus(),
            bridge.ai.listJobs({ limit: 50 }),
          ]);

        const batchSession: VaultSessionRef | null =
          status.isOpen && status.vaultInstanceKey
            ? { vaultInstanceKey: status.vaultInstanceKey, vaultEpoch: status.vaultEpoch }
            : null;

        let nextTasteSlug = activeTasteSlugRef.current;
        if (!nextTasteSlug || !tasteList.some((t) => t.slug === nextTasteSlug)) {
          const personal =
            tasteList.find((t) => t.slug === DEFAULT_PERSONAL_TASTE_SLUG) ??
            tasteList.find((t) => !t.isDemo);
          nextTasteSlug = personal?.slug ?? tasteList[0]?.slug ?? "";
        }

        let nextTasteRecord: BoundTasteDetail | null = null;
        if (batchSession && nextTasteSlug) {
          try {
            const detail = await bridge.tastes.get(nextTasteSlug);
            const manifestMatch = tasteList.find((t) => t.slug === nextTasteSlug);
            if (
              detail &&
              detail.manifest.slug === nextTasteSlug &&
              (!manifestMatch?.instanceUid ||
                !detail.manifest.instanceUid ||
                detail.manifest.instanceUid === manifestMatch.instanceUid)
            ) {
              nextTasteRecord = {
                session: batchSession,
                slug: detail.manifest.slug,
                instanceUid: detail.manifest.instanceUid ?? null,
                detail,
              };
            }
          } catch {
            nextTasteRecord = null;
          }
        }

        if (status.isOpen) {
          await refreshKeyStatuses();
        }

        const latestStatus = await bridge.vault.getStatus();
        const liveSession: VaultSessionRef | null =
          latestStatus.isOpen && latestStatus.vaultInstanceKey
            ? {
                vaultInstanceKey: latestStatus.vaultInstanceKey,
                vaultEpoch: latestStatus.vaultEpoch,
              }
            : null;

        if (!refreshTrackerRef.current.commitBatch(batchId, batchSession, liveSession)) {
          return;
        }

        if (
          galleryRevisionRef.current !== snapshotRevision &&
          (options?.staleRetryCount ?? 0) < 5
        ) {
          queueMicrotask(() => {
            void refreshWorkspaceDataRef.current({
              ...(options?.initialColdLoad ? { initialColdLoad: true } : {}),
              ...(options?.retriedAfterDeferredSeed ? { retriedAfterDeferredSeed: true } : {}),
              staleRetryCount: (options?.staleRetryCount ?? 0) + 1,
            });
          });
          return;
        }

        const prevVaultInstanceKey = sessionRef.current?.vaultInstanceKey ?? null;
        sessionRef.current = batchSession;
        activeTasteSlugRef.current = nextTasteSlug;
        setVaultStatus(status);
        setStartupState((prev) => (status.isOpen ? { status: "ready", vault: status } : prev));
        boardsRef.current = boardList;
        setBoards(boardList);
        if (
          shouldResetScopeOnVaultTransition(prevVaultInstanceKey, batchSession?.vaultInstanceKey)
        ) {
          setScope({ kind: "all" });
          setSearchQuery("");
          setDimensionFilter(null);
          setActiveColorFilter(null);
          setDimensionToast(null);
          setUndoDemoToast(null);
          setStatusToasts([]);
          setTasteCorpusScope("all-personal");
          setTasteCorpusBoardSlug(null);
        } else {
          setScope((prev) => sanitizeScopeForBoards(prev, boardList));
        }
        galleryRevisionRef.current += 1;
        inspirationsRef.current = inspPage.items;
        nextPageOffsetRef.current = inspPage.nextOffset ?? inspPage.items.length;
        hasMoreInspirationsRef.current = inspPage.hasMore;
        needsLoadedPageRecalibrationRef.current = false;
        setAllInspirations(inspPage.items);
        setHasMoreInspirations(inspPage.hasMore);
        setSupplementalItemsById(new Map());
        setTastes(tasteList);
        setComponents(compList);
        setAiSettings(settings);
        setExtensionStatus(extStatus);

        const jobMap: Record<string, AiJobRecord> = {};
        if (batchSession) {
          for (const job of jobs) {
            if (
              job.vaultInstanceKey === batchSession.vaultInstanceKey &&
              job.vaultEpoch === batchSession.vaultEpoch
            ) {
              jobMap[job.jobId] = job;
            }
          }
        }
        setAiJobsById(jobMap);

        setActiveTasteSlug(nextTasteSlug);
        setActiveTasteRecord(nextTasteRecord);

        setSelectedComponentSlug((prev) => {
          if (prev && compList.some((c) => c.slug === prev)) {
            return prev;
          }
          return compList[0]?.slug ?? "";
        });
        setWorkspaceReady(true);

        if (
          inspPage.items.length === 0 &&
          latestStatus.counts.inspirations > 0 &&
          !options?.retriedAfterDeferredSeed
        ) {
          void refreshWorkspaceData({ retriedAfterDeferredSeed: true });
        }
      } catch (error) {
        if (refreshTrackerRef.current.getSnapshot().batchId === batchId) {
          setWorkspaceReady(false);
        }
        pushStatusToast("error", "加载本地灵感库失败", describeError(error));
      } finally {
        if (refreshTrackerRef.current.getSnapshot().batchId === batchId) {
          setLoadingGallery(false);
        }
      }
    },
    [pushStatusToast, refreshKeyStatuses],
  );
  refreshWorkspaceDataRef.current = refreshWorkspaceData;

  const recalibrateLoadedPrefix = useCallback(async () => {
    if (!hasHostBridge() || !sessionRef.current || !needsLoadedPageRecalibrationRef.current) {
      return;
    }
    if (recalibrationPromiseRef.current) {
      await recalibrationPromiseRef.current.catch(() => undefined);
      if (!needsLoadedPageRecalibrationRef.current) {
        return;
      }
    }
    const bridge = getHostBridge();
    const requestSession = sessionRef.current;
    const run = (async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (!isSameVaultSession(sessionRef.current, requestSession)) {
          return;
        }
        const limit = Math.min(500, Math.max(INITIAL_PAGE_LIMIT, inspirationsRef.current.length));
        const attemptRevision = galleryRevisionRef.current;
        const page = await recalibrateLoadedInspirationsPage(
          bridge,
          inspirationsRef.current,
          limit,
        );
        if (!isSameVaultSession(sessionRef.current, requestSession)) {
          return;
        }
        if (galleryRevisionRef.current !== attemptRevision) {
          continue;
        }
        needsLoadedPageRecalibrationRef.current = false;
        galleryRevisionRef.current += 1;
        inspirationsRef.current = page.items;
        nextPageOffsetRef.current = page.nextOffset ?? (page.hasMore ? page.items.length : null);
        hasMoreInspirationsRef.current = page.hasMore;
        setAllInspirations(page.items);
        setHasMoreInspirations(page.hasMore);
        return;
      }
      needsLoadedPageRecalibrationRef.current = true;
    })();
    const tracked = run.finally(() => undefined);
    recalibrationPromiseRef.current = tracked;
    const clearTracked = () => {
      if (recalibrationPromiseRef.current === tracked) {
        recalibrationPromiseRef.current = null;
      }
    };
    void tracked.then(clearTracked, clearTracked);
    await tracked;
  }, []);
  recalibrateLoadedPrefixRef.current = recalibrateLoadedPrefix;

  const loadMoreInspirations = useCallback(async () => {
    if (!hasHostBridge() || !hasMoreInspirationsRef.current || loadingMoreInspirations) {
      return;
    }
    const bridge = getHostBridge();
    const requestSession = sessionRef.current;
    setLoadingMoreInspirations(true);
    try {
      await recalibrateLoadedPrefixRef.current();
      if (
        !isSameVaultSession(sessionRef.current, requestSession) ||
        !hasMoreInspirationsRef.current
      ) {
        return;
      }
      const requestOffset = nextPageOffsetRef.current ?? inspirationsRef.current.length;
      const requestRevision = galleryRevisionRef.current;
      const prevById = new Map(inspirationsRef.current.map((item) => [item.id, item]));
      const page = await listInspirationsPage(
        bridge,
        {
          includeDemo: true,
          limit: INITIAL_PAGE_LIMIT,
          offset: requestOffset,
          compact: true,
        },
        prevById,
      );
      if (
        !isSameVaultSession(sessionRef.current, requestSession) ||
        galleryRevisionRef.current !== requestRevision
      ) {
        return;
      }
      galleryRevisionRef.current += 1;
      nextPageOffsetRef.current =
        page.nextOffset ?? (page.hasMore ? requestOffset + page.items.length : null);
      hasMoreInspirationsRef.current = page.hasMore;
      const seen = new Set(inspirationsRef.current.map((item) => item.id));
      const appended = page.items.filter((item) => !seen.has(item.id));
      const next: InspirationViewItem[] =
        appended.length > 0
          ? [...inspirationsRef.current, ...appended]
          : [...inspirationsRef.current];
      inspirationsRef.current = next;
      setAllInspirations(next);
      setHasMoreInspirations(page.hasMore);
    } catch {
      // Ignore transient pagination error.
    } finally {
      setLoadingMoreInspirations(false);
    }
  }, [loadingMoreInspirations]);

  const ensureMotionFirstPage = useCallback(async () => {
    if (!hasHostBridge() || !sessionRef.current) {
      return;
    }
    const requestSession = sessionRef.current;
    const requestSessionKey = motionSessionKey(requestSession);
    if (
      motionCursorRef.current.initialized &&
      motionCursorRef.current.sessionKey === requestSessionKey
    ) {
      return;
    }
    if (motionLoadPromiseRef.current) {
      await motionLoadPromiseRef.current.catch(() => undefined);
      if (
        motionCursorRef.current.initialized &&
        motionCursorRef.current.sessionKey === requestSessionKey
      ) {
        return;
      }
    }
    const run = (async () => {
      try {
        const bridge = getHostBridge();
        const prevById = new Map(inspirationsRef.current.map((item) => [item.id, item]));
        const pages = await Promise.all(
          MOTION_MEDIA_KINDS.map((kind) =>
            listInspirationsPage(
              bridge,
              {
                includeDemo: true,
                limit: INITIAL_PAGE_LIMIT,
                offset: 0,
                compact: true,
                mediaKind: kind,
              },
              prevById,
            ),
          ),
        );
        if (!isSameVaultSession(sessionRef.current, requestSession)) {
          return;
        }
        const merged = mergeMotionInspirations(
          [],
          pages.flatMap((page) => page.items),
        );
        motionItemsRef.current = merged;
        setMotionItems(merged);
        const hasMore = pages.some((page) => page.hasMore);
        motionHasMoreRef.current = hasMore;
        setMotionHasMore(hasMore);
        setMotionTotal(pages.reduce((total, page) => total + (page.total ?? page.items.length), 0));
        motionCursorRef.current = {
          sessionKey: requestSessionKey,
          initialized: true,
          video: {
            offset: pages[0]?.nextOffset ?? pages[0]?.items.length ?? 0,
            hasMore: pages[0]?.hasMore ?? false,
          },
          gif: {
            offset: pages[1]?.nextOffset ?? pages[1]?.items.length ?? 0,
            hasMore: pages[1]?.hasMore ?? false,
          },
        };
      } catch {
        // Ignore transient motion pagination error.
      }
    })();
    const tracked = run.finally(() => undefined);
    motionLoadPromiseRef.current = tracked;
    const clearTracked = () => {
      if (motionLoadPromiseRef.current === tracked) {
        motionLoadPromiseRef.current = null;
      }
    };
    void tracked.then(clearTracked, clearTracked);
    await tracked;
  }, []);

  const loadMoreMotionInspirations = useCallback(async () => {
    if (!hasHostBridge() || !sessionRef.current || loadingMoreMotion) {
      return;
    }
    const requestSession = sessionRef.current;
    setLoadingMoreMotion(true);
    try {
      await ensureMotionFirstPage();
      if (!isSameVaultSession(sessionRef.current, requestSession)) {
        return;
      }
      const cursor = motionCursorRef.current;
      if (!cursor.initialized || cursor.sessionKey !== motionSessionKey(requestSession)) {
        return;
      }
      const activeKinds = MOTION_MEDIA_KINDS.filter((kind) => cursor[kind].hasMore);
      if (activeKinds.length === 0) {
        motionHasMoreRef.current = false;
        setMotionHasMore(false);
        return;
      }
      const bridge = getHostBridge();
      const prevById = new Map(
        [...inspirationsRef.current, ...motionItemsRef.current].map((item) => [item.id, item]),
      );
      const results = await Promise.all(
        activeKinds.map(async (kind) => ({
          kind,
          page: await listInspirationsPage(
            bridge,
            {
              includeDemo: true,
              limit: INITIAL_PAGE_LIMIT,
              offset: cursor[kind].offset,
              compact: true,
              mediaKind: kind,
            },
            prevById,
          ),
        })),
      );
      if (!isSameVaultSession(sessionRef.current, requestSession)) {
        return;
      }
      const merged = mergeMotionInspirations(
        motionItemsRef.current,
        results.flatMap((result) => result.page.items),
      );
      motionItemsRef.current = merged;
      setMotionItems(merged);
      for (const result of results) {
        cursor[result.kind] = {
          offset: result.page.nextOffset ?? cursor[result.kind].offset + result.page.items.length,
          hasMore: result.page.hasMore,
        };
      }
      const hasMore = cursor.video.hasMore || cursor.gif.hasMore;
      motionCursorRef.current = { ...cursor };
      motionHasMoreRef.current = hasMore;
      setMotionHasMore(hasMore);
    } catch {
      // Ignore transient motion pagination error.
    } finally {
      setLoadingMoreMotion(false);
    }
  }, [ensureMotionFirstPage, loadingMoreMotion]);

  const loadVaultSnapshot = useCallback(async () => {
    if (!hasHostBridge()) return;
    try {
      const bridge = getHostBridge();
      const [info, startup] = await Promise.all([
        bridge.app.getInfo(),
        bridge.vault.getStartupState(),
      ]);
      setAppInfo(info);
      setStartupState(startup);
      if (startup.status === "ready") {
        setVaultStatus(startup.vault);
        sessionRef.current = startup.vault.vaultInstanceKey
          ? {
              vaultInstanceKey: startup.vault.vaultInstanceKey,
              vaultEpoch: startup.vault.vaultEpoch,
            }
          : null;
        await refreshWorkspaceData({ initialColdLoad: true });
      } else {
        resetWorkspaceForTransition({ resetScopeAndToasts: true });
        sessionRef.current = null;
        setVaultStatus(null);
      }
    } catch (error) {
      pushStatusToast("error", "桌面服务暂未就绪", describeError(error));
    }
  }, [pushStatusToast, refreshWorkspaceData, resetWorkspaceForTransition]);

  useEffect(() => {
    void loadVaultSnapshot();
  }, [loadVaultSnapshot]);

  useEffect(() => {
    if (studioView !== "motion" || !hasHostBridge() || !currentSession) {
      return;
    }
    void ensureMotionFirstPage();
  }, [currentSession, ensureMotionFirstPage, studioView]);

  useEffect(() => {
    if (!inspectorId || !hasHostBridge() || !vaultStatus?.isOpen || !currentSession) {
      return;
    }
    if (
      inspirationsRef.current.some((item) => item.id === inspectorId) ||
      supplementalItemsByIdRef.current.has(inspectorId)
    ) {
      return;
    }
    const requestKey = `${motionSessionKey(currentSession)}:${inspectorId}`;
    if (inspectorRequestKeyRef.current === requestKey) {
      return;
    }
    inspectorRequestKeyRef.current = requestKey;
    const requestSession = currentSession;
    let cancelled = false;
    void getHostBridge()
      .inspirations.get(inspectorId)
      .then((item) => {
        if (
          cancelled ||
          inspectorIdRef.current !== inspectorId ||
          !isSameVaultSession(sessionRef.current, requestSession) ||
          !item
        ) {
          return;
        }
        setSupplementalItemsById((prev) => {
          const existing = prev.get(item.id);
          const hydrated = hydrateInspiration(item, existing);
          if (existing && hydrated === existing) {
            return prev;
          }
          const next = new Map(prev);
          next.set(item.id, hydrated);
          return next;
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      if (inspectorRequestKeyRef.current === requestKey) {
        inspectorRequestKeyRef.current = null;
      }
    };
  }, [currentSession, inspectorId, vaultStatus?.isOpen]);

  // Keep activeTasteDetail loaded when slug / version / instanceUid changes (skip duplicate fetches)
  const activeTasteVersion = activeTasteManifest?.version ?? 0;
  const activeTasteInstanceUid = activeTasteManifest?.instanceUid ?? null;
  useEffect(() => {
    if (!hasHostBridge() || !currentSession || !activeTasteSlug || activeTasteVersion < 0) {
      setActiveTasteRecord(null);
      setLoadingActiveTaste(false);
      return;
    }

    const cached = activeTasteRecordRef.current;
    if (
      cached &&
      isSameVaultSession(cached.session, currentSession) &&
      cached.slug === activeTasteSlug &&
      cached.detail.manifest.version === activeTasteVersion &&
      (!activeTasteInstanceUid ||
        !cached.instanceUid ||
        cached.instanceUid === activeTasteInstanceUid)
    ) {
      setLoadingActiveTaste(false);
      return;
    }

    const requestSession = currentSession;
    let cancelled = false;
    setLoadingActiveTaste(true);
    void getHostBridge()
      .tastes.get(activeTasteSlug)
      .then((detail) => {
        if (cancelled || !isSameVaultSession(sessionRef.current, requestSession)) {
          return;
        }
        if (!detail || detail.manifest.slug !== activeTasteSlug) {
          setActiveTasteRecord(null);
          return;
        }
        if (
          activeTasteInstanceUid &&
          detail.manifest.instanceUid &&
          detail.manifest.instanceUid !== activeTasteInstanceUid
        ) {
          setActiveTasteRecord(null);
          return;
        }
        setActiveTasteRecord({
          session: requestSession,
          slug: detail.manifest.slug,
          instanceUid: detail.manifest.instanceUid ?? null,
          detail,
        });
      })
      .catch(() => {
        if (!cancelled && isSameVaultSession(sessionRef.current, requestSession)) {
          setActiveTasteRecord(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingActiveTaste(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeTasteInstanceUid, activeTasteSlug, activeTasteVersion, currentSession]);

  // Keep selectedComponentDetail loaded only while the component workspace is on stage
  const selectedComponentVersion =
    components.find((c) => c.slug === selectedComponentSlug)?.version ?? 0;
  useEffect(() => {
    if (
      studioView !== "components" ||
      !hasHostBridge() ||
      !selectedComponentSlug ||
      selectedComponentVersion < 0 ||
      !currentSession
    ) {
      return;
    }
    const existingDetail = selectedComponentDetailRef.current;
    if (
      existingDetail &&
      existingDetail.meta.slug === selectedComponentSlug &&
      existingDetail.meta.version === selectedComponentVersion
    ) {
      return;
    }
    let cancelled = false;
    const requestSlug = selectedComponentSlug;
    const requestSession = currentSession;
    void getHostBridge()
      .components.get(requestSlug)
      .then((detail) => {
        if (
          cancelled ||
          !isSameVaultSession(sessionRef.current, requestSession) ||
          selectedComponentSlugRef.current !== requestSlug
        ) {
          return;
        }
        selectedComponentDetailRef.current = detail;
        setSelectedComponentDetail(detail);
      })
      .catch(() => {
        if (
          !cancelled &&
          isSameVaultSession(sessionRef.current, requestSession) &&
          selectedComponentSlugRef.current === requestSlug
        ) {
          selectedComponentDetailRef.current = null;
          setSelectedComponentDetail(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [studioView, selectedComponentSlug, selectedComponentVersion, currentSession]);

  // Search + color filter sync (depends ONLY on primitive scope values, not object ref)
  const scopeKind = scope.kind;
  const scopeBoardSlug = scope.kind === "board" ? scope.slug : undefined;
  const activeColorOklch = activeColorFilter?.targetOklch ?? null;

  useEffect(() => {
    if (!hasHostBridge() || !vaultStatus?.isOpen) {
      return;
    }
    const bridge = getHostBridge();
    const trimmedQuery = searchQuery.trim();
    const boardSlug = scopeKind === "board" ? scopeBoardSlug : undefined;
    const needsCrossPageScope =
      !trimmedQuery &&
      !activeColorOklch &&
      hasMoreInspirations &&
      (dimensionFilter !== null || scopeKind === "board" || scopeKind === "inbox");

    if (!trimmedQuery && !activeColorOklch) {
      setFilteredIdsBySearch(null);
      setColorMatches(new Map());
      let cancelled = false;
      const shouldRecalibrateLoadedPage = needsLoadedPageRecalibrationRef.current;

      if (shouldRecalibrateLoadedPage) {
        void recalibrateLoadedPrefixRef.current().catch(() => undefined);
      }

      if (!needsCrossPageScope) {
        setSupplementalItemsById(new Map());
        setLoadingFilterResults(false);
        return () => {
          cancelled = true;
        };
      }
      setLoadingFilterResults(true);
      void listInspirationsPage(bridge, {
        ...(boardSlug ? { boardSlug } : {}),
        ...(scopeKind === "inbox" ? { unassignedOnly: true } : {}),
        ...(dimensionFilter ? { dimension: dimensionFilter } : {}),
        includeDemo: scopeKind !== "inbox",
        limit: 200,
        offset: 0,
        compact: true,
      })
        .then((page) => {
          if (cancelled) return;
          const loadedById = new Map(inspirationsRef.current.map((item) => [item.id, item]));
          const nextMap = new Map<string, InspirationViewItem>();
          for (const item of page.items) {
            if (scopeKind === "inbox" && !isInboxInspiration(item)) {
              continue;
            }
            if (!loadedById.has(item.id)) {
              nextMap.set(item.id, item);
            }
          }
          setSupplementalItemsById(nextMap);
        })
        .catch((error) => {
          if (!cancelled) {
            pushStatusToast("error", "筛选查询失败", describeError(error));
          }
        })
        .finally(() => {
          if (!cancelled) {
            setLoadingFilterResults(false);
          }
        });
      return () => {
        cancelled = true;
      };
    }

    let cancelled = false;
    setLoadingFilterResults(true);
    const timer = window.setTimeout(async () => {
      try {
        const supplementalCandidates: InspirationViewItem[] = [];
        const loadedById = new Map(inspirationsRef.current.map((item) => [item.id, item]));

        if (trimmedQuery) {
          const matched = await bridge.inspirations.search({
            query: trimmedQuery,
            boardSlug,
            limit: 200,
          });
          if (!cancelled) {
            setFilteredIdsBySearch(new Set(matched.map((item) => item.id)));
            if (matched.length > 0) {
              const hydrated = await hydrateCrossPageMatches(bridge, loadedById, matched);
              supplementalCandidates.push(...hydrated);
            }
          }
        } else if (!cancelled) {
          setFilteredIdsBySearch(null);
        }

        if (activeColorOklch) {
          const matches = await bridge.inspirations.filterByColor({
            targetOklch: activeColorOklch,
            boardSlug,
            dimension: dimensionFilter ?? undefined,
            includeDemo: true,
            limit: 500,
          });
          if (!cancelled) {
            const nextMap = new Map<string, ColorFilteredInspirationItem>();
            for (const entry of matches) {
              nextMap.set(entry.inspiration.id, entry);
            }
            setColorMatches(nextMap);
            if (matches.length > 0) {
              const hydrated = await hydrateCrossPageMatches(
                bridge,
                loadedById,
                matches.map((entry) => entry.inspiration),
              );
              supplementalCandidates.push(...hydrated);
            }
          }
        } else if (!cancelled) {
          setColorMatches(new Map());
        }

        if (!cancelled) {
          const nextSupplemental = new Map<string, InspirationViewItem>();
          for (const item of supplementalCandidates) {
            nextSupplemental.set(item.id, item);
          }
          setSupplementalItemsById(nextSupplemental);
        }
      } catch (error) {
        if (!cancelled) {
          pushStatusToast("error", "筛选查询失败", describeError(error));
        }
      } finally {
        if (!cancelled) {
          setLoadingFilterResults(false);
        }
      }
    }, 90);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    activeColorOklch,
    dimensionFilter,
    hasMoreInspirations,
    pushStatusToast,
    scopeBoardSlug,
    scopeKind,
    searchQuery,
    vaultStatus?.isOpen,
  ]);

  // Deep Link N1 Lifecycle: subscribe onDeepLink BEFORE signaling signalDeepLinkReady()
  useEffect(() => {
    if (!hasHostBridge()) {
      return;
    }
    const bridge = getHostBridge();
    return attachDeepLinkLifecycle(bridge, (link: BowerDeepLink) => {
      const action = resolveDeepLinkNavigation(link);
      switch (action.kind) {
        case "open-pairing":
          setPairingModalOpen(true);
          break;
        case "view-taste":
          setStudioView("taste");
          if (action.slug) {
            setActiveTasteSlug(action.slug);
          }
          break;
        case "view-components":
          setStudioView("components");
          if (action.slug) {
            setSelectedComponentSlug(action.slug);
          }
          break;
        case "view-settings":
          setSettingsDrawerOpen(true);
          break;
        case "view-board":
          setStudioView("all");
          setScope({ kind: "board", slug: action.slug });
          break;
        case "view-inspiration":
          setStudioView("all");
          setScope({ kind: "all" });
          if (action.id) {
            setInspectorId(action.id);
          }
          break;
        case "view-inbox-or-all":
          setStudioView("all");
          setScope(action.boardSlug ? { kind: "board", slug: action.boardSlug } : { kind: "all" });
          if (action.query !== undefined) {
            setSearchQuery(action.query);
          }
          break;
      }
    });
  }, []);

  // Epoch-guarded incremental VaultEvent subscription (0 double full-refreshes)
  useEffect(() => {
    if (!hasHostBridge()) {
      return;
    }
    const bridge = getHostBridge();
    return bridge.events.onVaultEvent((event) => {
      const classified = classifyVaultEvent(event, sessionRef.current);
      if (!classified.accept) {
        return;
      }

      if (classified.category === "vault-switched") {
        const shouldResetScope = shouldResetScopeOnVaultTransition(
          sessionRef.current?.vaultInstanceKey,
          classified.event.vaultInstanceKey,
        );
        resetWorkspaceForTransition({ resetScopeAndToasts: shouldResetScope });
        sessionRef.current = {
          vaultInstanceKey: classified.event.vaultInstanceKey,
          vaultEpoch: classified.event.vaultEpoch,
        };
        void refreshWorkspaceData({ initialColdLoad: true });
        return;
      }

      if (classified.category === "vault-closed") {
        resetWorkspaceForTransition({ resetScopeAndToasts: true });
        sessionRef.current = null;
        setVaultStatus(null);
        void loadVaultSnapshot();
        return;
      }

      if (classified.category === "reconciled") {
        void refreshWorkspaceData();
        return;
      }

      if (classified.category === "extension-clip") {
        if (classified.event.kind === "clip:deduped") {
          pushStatusToast("info", "剪藏内容已存在，已自动去重", "保留现有灵感记录");
          return;
        }
        // Fetch just the newly clipped inspiration if not yet in list, without reloading 500 items
        const clipId = classified.event.inspirationId;
        const clipSession = sessionRef.current;
        if (clipId) {
          void bridge.inspirations
            .get(clipId)
            .then((item) => {
              if (!item || !isSameVaultSession(sessionRef.current, clipSession)) return;
              const wasLoaded = inspirationsRef.current.some((p) => p.id === item.id);
              galleryRevisionRef.current += 1;
              setAllInspirations((prev) => {
                const existingIdx = prev.findIndex((p) => p.id === item.id);
                const hydrated = hydrateInspiration(
                  item,
                  existingIdx >= 0 ? prev[existingIdx] : undefined,
                );
                if (existingIdx >= 0) {
                  if (hydrated === prev[existingIdx]) return prev;
                  const copy = prev.slice();
                  copy[existingIdx] = hydrated;
                  inspirationsRef.current = copy;
                  return copy;
                }
                const next = [hydrated, ...prev];
                inspirationsRef.current = next;
                return next;
              });
              if (!wasLoaded) {
                nextPageOffsetRef.current = advancePaginationOffset(nextPageOffsetRef.current, 1);
                const motionCursor = motionCursorRef.current;
                if (
                  motionCursor.initialized &&
                  motionCursor.sessionKey === motionSessionKey(sessionRef.current)
                ) {
                  const kind = inferInspirationMediaKind(item);
                  if (kind === "video" || kind === "gif") {
                    motionCursor[kind] = {
                      ...motionCursor[kind],
                      offset: motionCursor[kind].offset + 1,
                    };
                    motionCursorRef.current = { ...motionCursor };
                  }
                }
              }
              triggerRibbonPulse();
            })
            .catch(() => undefined);
        }
        pushStatusToast("success", "已通过浏览器扩展同步新剪藏", "已存入收件箱");
        return;
      }

      if (classified.category === "extension-status") {
        void bridge.extensionBridge
          .getStatus()
          .then(setExtensionStatus)
          .catch(() => undefined);
        return;
      }

      if (classified.category === "ai-job") {
        const job = classified.event.job;
        setAiJobsById((prev) => ({ ...prev, [job.jobId]: job }));

        if (job.kind === "image-analysis") {
          if (job.status === "succeeded") {
            if (!inspirationsRef.current.some((p) => p.id === job.targetIdOrSlug)) {
              needsLoadedPageRecalibrationRef.current = true;
              void recalibrateLoadedPrefixRef.current().catch(() => undefined);
            }
            void bridge.inspirations
              .get(job.targetIdOrSlug)
              .then((updated) => {
                if (!updated) return;
                setAllInspirations((prev) => {
                  const idx = prev.findIndex((p) => p.id === updated.id);
                  if (idx < 0) return prev;
                  const hydrated = hydrateInspiration(updated, prev[idx]);
                  if (hydrated === prev[idx]) return prev;
                  const copy = prev.slice();
                  copy[idx] = hydrated;
                  return copy;
                });
                setSupplementalItemsById((prev) => {
                  const existing = prev.get(updated.id);
                  if (!existing) return prev;
                  const hydrated = hydrateInspiration(updated, existing);
                  if (hydrated === existing) return prev;
                  const next = new Map(prev);
                  next.set(updated.id, hydrated);
                  return next;
                });
              })
              .catch(() => undefined);
            pushStatusToast("success", "单图视觉解析已完成");
          } else if (job.status === "failed") {
            pushStatusToast("error", "单图视觉解析失败", job.errorMessage);
          }
        } else if (job.kind === "taste-distillation") {
          if (job.status === "succeeded" && job.tasteDistillationResult) {
            const result = job.tasteDistillationResult;
            setPendingDistillation({
              jobId: job.jobId,
              targetSession: {
                vaultInstanceKey: job.vaultInstanceKey,
                vaultEpoch: job.vaultEpoch,
              },
              targetSlug: job.targetIdOrSlug,
              targetInstanceUid: job.targetInstanceUid,
              baseVersion: job.targetBaseVersion ?? 1,
              proposal: result,
              sourceInspirationIds: job.sourceInspirationIds,
            });
            pushStatusToast("success", "AI 风格归纳已完成", "点击查看建议变更并勾选采纳", {
              label: "查看建议",
              onAction: () => {
                setActiveTasteSlug(job.targetIdOrSlug);
                setTuneDrawerOpen(true);
                setDiffDrawerOpen(true);
              },
            });
          } else if (job.status === "failed") {
            pushStatusToast("error", "AI 风格归纳失败", job.errorMessage);
          }
        }
        return;
      }

      // Incremental entity-mutation patch preserving untouched item references (>=95% memo hit rate)
      const patch = applyIncrementalVaultEvent(
        {
          inspirations: inspirationsRef.current,
          boards: boardsRef.current,
          tastes: tastesRef.current,
          components: componentsRef.current,
          counts: vaultCountsRef.current,
          scopeCounts: scopeCountsRef.current,
        },
        classified.event,
      );

      if (patch.needsFullRefresh) {
        void refreshWorkspaceData();
        return;
      }

      if (
        patch.nextInspirations ||
        patch.offsetDelta ||
        patch.updatedInspiration ||
        patch.deletedInspirationId ||
        patch.nextBoards ||
        patch.nextTastes ||
        patch.nextComponents
      ) {
        galleryRevisionRef.current += 1;
      }
      if (patch.nextInspirations) {
        inspirationsRef.current = patch.nextInspirations;
        setAllInspirations(patch.nextInspirations);
      }
      if (patch.offsetDelta) {
        nextPageOffsetRef.current = advancePaginationOffset(
          nextPageOffsetRef.current,
          patch.offsetDelta,
        );
      }
      if (patch.updatedInspiration) {
        const updatedItem = patch.updatedInspiration;
        if (!patch.nextInspirations) {
          needsLoadedPageRecalibrationRef.current = true;
          void recalibrateLoadedPrefixRef.current().catch(() => undefined);
        }
        setMotionItems((prev) => {
          if (!prev.some((item) => item.id === updatedItem.id)) {
            return prev;
          }
          const next = prev.map((item) =>
            item.id === updatedItem.id ? hydrateInspiration(updatedItem, item) : item,
          );
          motionItemsRef.current = next;
          return next;
        });
        setSupplementalItemsById((prev) => {
          if (!prev.has(updatedItem.id)) return prev;
          const next = new Map(prev);
          next.set(updatedItem.id, hydrateInspiration(updatedItem, prev.get(updatedItem.id)));
          return next;
        });
      }
      if (patch.deletedInspirationId) {
        const deletedId = patch.deletedInspirationId;
        setMotionItems((prev) => {
          if (!prev.some((item) => item.id === deletedId)) {
            return prev;
          }
          const next = prev.filter((item) => item.id !== deletedId);
          motionItemsRef.current = next;
          return next;
        });
        setSupplementalItemsById((prev) => {
          if (!prev.has(deletedId)) return prev;
          const next = new Map(prev);
          next.delete(deletedId);
          return next;
        });
      }
      if (patch.nextBoards) {
        const nextBoards = patch.nextBoards;
        boardsRef.current = nextBoards;
        setBoards(nextBoards);
        setScope((prev) => sanitizeScopeForBoards(prev, nextBoards));
      }
      if (patch.nextTastes) setTastes(patch.nextTastes);
      if (patch.nextComponents) {
        componentsRef.current = patch.nextComponents;
        setComponents(patch.nextComponents);
      }
      if (patch.nextCounts || patch.nextScopeCounts) {
        const nextCounts = patch.nextCounts;
        const nextScopeCounts = patch.nextScopeCounts;
        setVaultStatus((prev) =>
          prev
            ? {
                ...prev,
                ...(nextCounts ? { counts: nextCounts } : {}),
                ...(nextScopeCounts ? { scopeCounts: nextScopeCounts } : {}),
              }
            : prev,
        );
      }
      if (patch.shouldPulseRibbon) {
        triggerRibbonPulse();
      }
    });
  }, [
    loadVaultSnapshot,
    pushStatusToast,
    refreshWorkspaceData,
    resetWorkspaceForTransition,
    triggerRibbonPulse,
  ]);

  // Derived authoritative scope counts & filtered items (never truncated by 60-item page size)
  const authoritativeScopeCounts = vaultStatus?.scopeCounts;
  const allCount =
    authoritativeScopeCounts?.all ?? vaultStatus?.counts.inspirations ?? allInspirations.length;

  const inboxCount = useMemo(
    () =>
      authoritativeScopeCounts?.inbox ??
      allInspirations.filter((item) => isInboxInspiration(item)).length,
    [allInspirations, authoritativeScopeCounts],
  );

  const boardCounts = useMemo(() => {
    if (authoritativeScopeCounts) {
      return new Map<string, number>(Object.entries(authoritativeScopeCounts.byBoard));
    }
    const map = new Map<string, number>();
    for (const item of allInspirations) {
      for (const slug of item.boardSlugs) {
        map.set(slug, (map.get(slug) ?? 0) + 1);
      }
    }
    return map;
  }, [allInspirations, authoritativeScopeCounts]);

  const hasDemoBoard = useMemo(() => boards.some((b) => isDemoBoard(b)), [boards]);
  const hasAnyPersonalItems = useMemo(
    () =>
      authoritativeScopeCounts
        ? authoritativeScopeCounts.personalTotal > 0
        : allInspirations.some((item) => item.isDemo !== true),
    [allInspirations, authoritativeScopeCounts],
  );

  const isViewingDemo = useMemo(() => {
    if (scope.kind !== "board") return false;
    const b = boards.find((board) => board.slug === scope.slug);
    return isDemoBoard(b);
  }, [boards, scope]);

  const useSupplementalForDisplay = Boolean(
    searchQuery.trim() || activeColorFilter || dimensionFilter || scope.kind !== "all",
  );

  const gallerySourceInspirations = useMemo(() => {
    if (studioView !== "motion" || motionItems.length === 0) {
      return allInspirations;
    }
    const loadedIds = new Set(allInspirations.map((item) => item.id));
    const extra = motionItems.filter((item) => !loadedIds.has(item.id));
    return extra.length === 0 ? allInspirations : [...allInspirations, ...extra];
  }, [allInspirations, motionItems, studioView]);

  const displayedInspirations = useMemo(() => {
    const mergedSource = mergeInspirationsForDisplay(
      gallerySourceInspirations,
      supplementalItemsById,
      useSupplementalForDisplay,
    );
    let list = mergedSource.filter((item) => {
      if (scope.kind === "inbox") {
        if (!isInboxInspiration(item)) return false;
      } else if (scope.kind === "board") {
        if (!item.boardSlugs.includes(scope.slug)) return false;
      }
      if (dimensionFilter && !(item.dimensions ?? []).includes(dimensionFilter)) {
        return false;
      }
      if (filteredIdsBySearch && !filteredIdsBySearch.has(item.id)) {
        return false;
      }
      if (activeColorFilter && !colorMatches.has(item.id)) {
        return false;
      }
      return true;
    });

    if (activeColorFilter) {
      list = [...list].sort((a, b) => {
        const da = colorMatches.get(a.id)?.minDistance ?? 99;
        const db = colorMatches.get(b.id)?.minDistance ?? 99;
        return da - db;
      });
    }
    return list;
  }, [
    activeColorFilter,
    colorMatches,
    dimensionFilter,
    filteredIdsBySearch,
    gallerySourceInspirations,
    scope,
    supplementalItemsById,
    useSupplementalForDisplay,
  ]);
  const loadedMotionCount = useMemo(
    () => gallerySourceInspirations.filter((item) => isMotionInspiration(item)).length,
    [gallerySourceInspirations],
  );
  const motionCount = Math.max(motionTotal, loadedMotionCount);

  const visibleInspirations = useMemo(() => {
    if (studioView !== "motion") {
      return displayedInspirations;
    }
    return displayedInspirations.filter((item) => isMotionInspiration(item));
  }, [displayedInspirations, studioView]);
  displayedInspirationsRef.current = visibleInspirations;

  const activeScopeTotalCount =
    scope.kind === "all"
      ? allCount
      : scope.kind === "inbox"
        ? inboxCount
        : (boardCounts.get(scope.slug) ?? displayedInspirations.length);

  const motionFiltersActive = Boolean(
    searchQuery.trim() || activeColorFilter || dimensionFilter || scope.kind !== "all",
  );
  const galleryTotalCount =
    studioView === "motion"
      ? motionFiltersActive
        ? visibleInspirations.length
        : motionTotal > 0
          ? motionTotal
          : visibleInspirations.length
      : activeScopeTotalCount;

  const activeAiJob = useMemo(() => {
    const running = Object.values(aiJobsById)
      .filter((job) => job.status === "queued" || job.status === "running")
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return running[0] ?? null;
  }, [aiJobsById]);

  const activeBoardForTitle =
    scope.kind === "board" ? (boards.find((board) => board.slug === scope.slug) ?? null) : null;
  const studioViewTitle =
    studioView === "components"
      ? "我的组件库"
      : studioView === "taste"
        ? "审美基因"
        : studioView === "motion"
          ? "微交互与动效"
          : scope.kind === "inbox"
            ? "收件箱"
            : scope.kind === "board"
              ? activeBoardForTitle
                ? isDemoBoard(activeBoardForTitle)
                  ? "演练板"
                  : activeBoardForTitle.name
                : "画板"
              : "全部素材";
  const studioViewCount =
    studioView === "components"
      ? components.length
      : studioView === "taste"
        ? tastes.length
        : visibleInspirations.length;

  // Living Ribbon palette dots (aggregated from personal corpus, precomputed HEX)
  const personalCorpus = useMemo(
    () => allInspirations.filter((item) => item.isDemo !== true),
    [allInspirations],
  );
  personalCorpusRef.current = personalCorpus;
  const ribbonEvidenceCount = useMemo(
    () =>
      authoritativeScopeCounts?.personalEvidence ??
      personalCorpus.filter((item) => item.excludedFromTaste !== true).length,
    [authoritativeScopeCounts, personalCorpus],
  );
  const ribbonPaletteDots = useMemo<RibbonColorDot[]>(() => {
    const rawColors = aggregateCorpusPalette(personalCorpus, 5);
    const hexes = getOrComputePaletteHex(rawColors);
    return rawColors.map((colorValue, i) => ({
      colorValue,
      hex: hexes[i] ?? "#8E8E93",
    }));
  }, [personalCorpus]);

  const activeAccentHex = useMemo(() => {
    const primary = activeTasteDetail?.tokens.color["accent.primary"]?.$value;
    if (typeof primary === "string" && primary) {
      return getOrComputePaletteHex([primary])[0] ?? null;
    }
    return ribbonPaletteDots[0]?.hex ?? null;
  }, [activeTasteDetail, ribbonPaletteDots]);

  // Context-Aware Binary Import Pipeline (session-locked across async reads and multi-file batches)
  const importFiles = useCallback(
    async (files: File[], captureSource: "manual" | "paste" | "drop") => {
      const originSession = sessionRef.current;
      if (!hasHostBridge() || !vaultStatus?.isOpen || !originSession || files.length === 0) {
        return;
      }
      const bridge = getHostBridge();
      const activeBoards = boardsRef.current;
      const target = resolveImportTarget(sanitizeScopeForBoards(scope, activeBoards), activeBoards);
      const isBulkBatch = files.length > 1;
      const trackedBatch = isBulkBatch
        ? importBatchTrackerRef.current.beginBatch(originSession, files.length, files[0]?.name)
        : null;
      if (trackedBatch) {
        setImportProgress(trackedBatch.displayProgress);
      }
      const pendingFlush: InspirationViewItem[] = [];
      const flushedIds = new Set<string>();
      let lastFlushAt = Date.now();

      const flushImportedItems = (itemsToFlush: readonly InspirationViewItem[]) => {
        if (!isSameVaultSession(sessionRef.current, originSession) || itemsToFlush.length === 0) {
          return;
        }
        const uniqueIncoming = itemsToFlush.filter((item) => !flushedIds.has(item.id));
        if (uniqueIncoming.length === 0) {
          return;
        }
        for (const item of uniqueIncoming) {
          flushedIds.add(item.id);
        }
        const currentLoaded = inspirationsRef.current;
        const existingIds = new Set(currentLoaded.map((item) => item.id));
        const newlyAddedItems = uniqueIncoming.filter((item) => !existingIds.has(item.id));
        const newlyAddedCount = newlyAddedItems.length;
        if (newlyAddedCount > 0) {
          galleryRevisionRef.current += 1;
          nextPageOffsetRef.current = advancePaginationOffset(
            nextPageOffsetRef.current,
            newlyAddedCount,
          );
          const motionCursor = motionCursorRef.current;
          if (
            motionCursor.initialized &&
            motionCursor.sessionKey === motionSessionKey(sessionRef.current)
          ) {
            for (const item of newlyAddedItems) {
              const kind = inferInspirationMediaKind(item);
              if (kind === "video" || kind === "gif") {
                motionCursor[kind] = {
                  ...motionCursor[kind],
                  offset: motionCursor[kind].offset + 1,
                };
              }
            }
            motionCursorRef.current = { ...motionCursor };
          }
        }
        const incomingIds = new Set(uniqueIncoming.map((item) => item.id));
        setAllInspirations((prev) => {
          const nextLoaded = [
            ...uniqueIncoming,
            ...prev.filter((item) => !incomingIds.has(item.id)),
          ];
          inspirationsRef.current = nextLoaded;
          return nextLoaded;
        });
      };

      try {
        const batch = await runSessionBoundImageImportBatch({
          bridge,
          files,
          captureSource,
          boardSlugs: target.boardSlugs,
          getCurrentSession: () => sessionRef.current,
          onProgress: (progress) => {
            if (!trackedBatch) {
              return;
            }
            const update = importBatchTrackerRef.current.updateProgress(
              trackedBatch.batchId,
              trackedBatch.generation,
              sessionRef.current,
              progress,
            );
            if (update.accepted) {
              setImportProgress(update.displayProgress);
            }
          },
          onItemImported: (item, progress) => {
            if (!isSameVaultSession(sessionRef.current, originSession)) {
              return;
            }
            pendingFlush.push(item);
            const now = Date.now();
            if (
              pendingFlush.length >= 6 ||
              now - lastFlushAt >= 300 ||
              progress.completed >= progress.total
            ) {
              const chunk = pendingFlush.splice(0, pendingFlush.length);
              flushImportedItems(chunk);
              lastFlushAt = now;
            }
          },
        });

        if (
          batch.abortedBySessionChange ||
          !isSameVaultSession(sessionRef.current, batch.captureSession)
        ) {
          return;
        }

        if (pendingFlush.length > 0) {
          flushImportedItems(pendingFlush.splice(0, pendingFlush.length));
        }

        for (const failure of batch.failedFiles) {
          pushStatusToast(
            "error",
            `导入失败: ${failure.fileName}`,
            describeError(failure.error),
            undefined,
            "import-error",
          );
        }

        const importedItems = batch.importedItems;
        if (importedItems.length === 0) {
          return;
        }

        flushImportedItems(importedItems);
        triggerRibbonPulse();

        if (importedItems.length === 1) {
          setDimensionToast({
            id: `dim-toast-${++toastSeqRef.current}`,
            inspirationIds: importedItems.map((item) => item.id),
            selectedDimensions: [],
            message: target.toastMessage,
            actionKind: target.actionKind,
            resetNonce: 0,
          });
        } else {
          pushStatusToast(
            "success",
            `已导入 ${importedItems.length} 个素材`,
            target.toastMessage,
            undefined,
            "import",
          );
        }
      } finally {
        if (trackedBatch) {
          const finish = importBatchTrackerRef.current.finishBatch(
            trackedBatch.batchId,
            trackedBatch.generation,
          );
          if (finish.accepted) {
            setImportProgress(finish.displayProgress);
          }
        }
      }
    },
    [pushStatusToast, scope, triggerRibbonPulse, vaultStatus?.isOpen],
  );

  // Global Paste Handler (with editable + text guard)
  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      if (
        shouldIgnoreGlobalPasteEvent({
          target: event.target,
          activeElement: typeof document !== "undefined" ? document.activeElement : null,
          clipboardData: event.clipboardData,
        })
      ) {
        return;
      }
      const images = extractClipboardImageFiles(event.clipboardData);
      if (images.length === 0) {
        return;
      }
      event.preventDefault();
      void importFiles(images, "paste");
    };

    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [importFiles]);

  // Global drag-and-drop image capture
  useEffect(() => {
    const handleDragOver = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes("Files")) {
        event.preventDefault();
        setGlobalDragOver(true);
      }
    };
    const handleDragLeave = (event: DragEvent) => {
      if (event.relatedTarget === null) {
        setGlobalDragOver(false);
      }
    };
    const handleDrop = (event: DragEvent) => {
      if (event.dataTransfer?.files?.length) {
        event.preventDefault();
        setGlobalDragOver(false);
        const dropped = extractDroppedMediaFiles(event.dataTransfer.files);
        if (dropped.length > 0) {
          void importFiles(dropped, "drop");
        }
      } else {
        setGlobalDragOver(false);
      }
    };

    window.addEventListener("dragover", handleDragOver);
    window.addEventListener("dragleave", handleDragLeave);
    window.addEventListener("drop", handleDrop);
    return () => {
      window.removeEventListener("dragover", handleDragOver);
      window.removeEventListener("dragleave", handleDragLeave);
      window.removeEventListener("drop", handleDrop);
    };
  }, [importFiles]);

  const handleToggleToastDimension = useCallback(
    async (dim: DimensionTag) => {
      if (!dimensionToast || !currentSession || !hasHostBridge()) {
        return;
      }
      const exists = dimensionToast.selectedDimensions.includes(dim);
      const nextDims = exists
        ? dimensionToast.selectedDimensions.filter((d) => d !== dim)
        : [...dimensionToast.selectedDimensions, dim];

      setDimensionToast((prev) =>
        prev
          ? {
              ...prev,
              selectedDimensions: nextDims,
              resetNonce: prev.resetNonce + 1,
              busy: true,
            }
          : null,
      );

      try {
        const res = await getHostBridge().inspirations.batchUpdateDimensions({
          session: currentSession,
          inspirationIds: dimensionToast.inspirationIds,
          dimensions: nextDims,
          mode: "set",
        });
        setAllInspirations((prev) => {
          const updatedById = new Map(res.inspirations.map((item) => [item.id, item]));
          return prev.map((existing) => {
            const next = updatedById.get(existing.id);
            return next ? hydrateInspiration(next, existing) : existing;
          });
        });
      } catch (error) {
        pushStatusToast("error", "标记维度失败", describeError(error));
      } finally {
        setDimensionToast((prev) => (prev ? { ...prev, busy: false } : null));
      }
    },
    [currentSession, dimensionToast, pushStatusToast],
  );

  const handleMoveToastItemsToInbox = useCallback(
    async (inspirationIds: string[]) => {
      if (!hasHostBridge() || inspirationIds.length === 0) return;
      const bridge = getHostBridge();
      setDimensionToast((prev) => (prev ? { ...prev, busy: true } : null));
      try {
        const updatedList = await Promise.all(
          inspirationIds.map((id) => bridge.inspirations.update({ id, boardSlugs: [] })),
        );
        const byId = new Map(updatedList.map((u) => [u.id, u]));
        setAllInspirations((prev) =>
          prev.map((item) => {
            const updated = byId.get(item.id);
            return updated ? hydrateInspiration(updated, item) : item;
          }),
        );
        setDimensionToast(null);
        pushStatusToast("success", "已移至收件箱");
      } catch (error) {
        pushStatusToast("error", "移至收件箱失败", describeError(error));
        setDimensionToast((prev) => (prev ? { ...prev, busy: false } : null));
      }
    },
    [pushStatusToast],
  );

  const handleGoToInboxTaste = useCallback(() => {
    setDimensionToast(null);
    const personal =
      tastes.find((t) => t.slug === DEFAULT_PERSONAL_TASTE_SLUG) ?? tastes.find((t) => !t.isDemo);
    if (personal) {
      setActiveTasteSlug(personal.slug);
    }
    setScope({ kind: "inbox" });
  }, [tastes]);

  // Clear / Restore Demo Board (click-to-clear isDemo only + 5s Undo)
  const handleClearDemoBoard = useCallback(async () => {
    if (!hasHostBridge() || !currentSession) return;
    setBusyAction("clear-demo");
    try {
      const result = await getHostBridge().vault.clearDemoBoard({ session: currentSession });
      setScope({ kind: "all" });
      const removedInspIds = new Set(result.removedInspirationIds);
      const removedBoardSlugs = new Set(result.removedBoardSlugs);
      const removedTasteSlugs = new Set(result.removedTasteSlugs);
      const removedCompSlugs = new Set(result.removedComponentSlugs);

      setAllInspirations((prev) =>
        prev.filter((item) => item.isDemo !== true && !removedInspIds.has(item.id)),
      );
      setBoards((prev) => prev.filter((b) => !isDemoBoard(b) && !removedBoardSlugs.has(b.slug)));
      setTastes((prev) => prev.filter((t) => !t.isDemo && !removedTasteSlugs.has(t.slug)));
      setComponents((prev) => prev.filter((c) => !c.isDemo && !removedCompSlugs.has(c.slug)));

      setUndoDemoToast({
        id: `undo-demo-${++toastSeqRef.current}`,
        message: `已清除演练板（${result.removedInspirationIds.length} 张示范灵感）`,
        vaultInstanceKey: result.vaultInstanceKey,
        vaultEpoch: result.vaultEpoch,
        clearGeneration: result.clearGeneration,
      });
    } catch (error) {
      pushStatusToast("error", "清除演练板失败", describeError(error));
    } finally {
      setBusyAction(null);
    }
  }, [currentSession, pushStatusToast]);

  const handleRestoreDemoBoard = useCallback(
    async (undoContext?: DemoUndoToastState) => {
      const restoreInput = undoContext
        ? {
            expectedSession: {
              vaultInstanceKey: undoContext.vaultInstanceKey,
              vaultEpoch: undoContext.vaultEpoch,
            },
            expectedClearGeneration: undoContext.clearGeneration,
          }
        : currentSession
          ? { expectedSession: currentSession }
          : null;
      if (!hasHostBridge() || !restoreInput) return;
      setBusyAction("restore-demo");
      if (undoContext) {
        setUndoDemoToast((prev) => (prev ? { ...prev, busy: true } : null));
      }
      try {
        const res = await getHostBridge().vault.restoreDemoBoard(restoreInput);
        setUndoDemoToast(null);
        if (res.restored) {
          setScope({ kind: "board", slug: STARTER_DEMO_BOARD_SLUG });
          pushStatusToast("success", "已重新载入演练板");
        } else {
          pushStatusToast("info", "示范位已被个人数据占用，跳过恢复");
        }
      } catch (error) {
        pushStatusToast("error", "恢复演练板失败", describeError(error));
        setUndoDemoToast(null);
      } finally {
        setBusyAction(null);
      }
    },
    [currentSession, pushStatusToast],
  );

  // Boards CRUD (incremental local patch)
  const handleCreateBoard = useCallback(
    async (name: string) => {
      if (!hasHostBridge()) return;
      const existing = new Set(boards.map((b) => b.slug));
      const slug = slugifyBoardName(name, existing);
      const created = await getHostBridge().boards.upsert({ slug, name });
      setBoards((prev) => [...prev.filter((b) => b.slug !== created.slug), created]);
      setScope({ kind: "board", slug: created.slug });
    },
    [boards],
  );

  const handleRenameBoard = useCallback(async (slug: string, name: string) => {
    if (!hasHostBridge()) return;
    const updated = await getHostBridge().boards.upsert({ slug, name });
    setBoards((prev) => prev.map((b) => (b.slug === slug ? updated : b)));
  }, []);

  const handleDeleteBoard = useCallback(
    async (slug: string) => {
      if (!hasHostBridge()) return;
      try {
        await getHostBridge().boards.delete(slug);
        setBoards((prev) => prev.filter((b) => b.slug !== slug));
        setAllInspirations((prev) =>
          prev.map((item) =>
            item.boardSlugs.includes(slug)
              ? { ...item, boardSlugs: item.boardSlugs.filter((s) => s !== slug) }
              : item,
          ),
        );
        setSupplementalItemsById((prev) => {
          if (prev.size === 0) return prev;
          const next = new Map(prev);
          for (const [id, item] of prev.entries()) {
            if (item.boardSlugs.includes(slug)) {
              next.set(id, { ...item, boardSlugs: item.boardSlugs.filter((s) => s !== slug) });
            }
          }
          return next;
        });
        if (scope.kind === "board" && scope.slug === slug) {
          setScope({ kind: "all" });
        }
      } catch (error) {
        pushStatusToast("error", "删除画板失败", describeError(error));
        throw error;
      }
    },
    [pushStatusToast, scope],
  );

  // Inspiration mutations (incremental local patch, zero full refresh)
  const handleUpdateInspiration = useCallback(async (input: UpdateInspirationInput) => {
    if (!hasHostBridge()) return undefined;
    const updated = await getHostBridge().inspirations.update(input);
    galleryRevisionRef.current += 1;
    if (!inspirationsRef.current.some((item) => item.id === updated.id)) {
      needsLoadedPageRecalibrationRef.current = true;
      void recalibrateLoadedPrefixRef.current().catch(() => undefined);
    }
    setAllInspirations((prev) =>
      prev.map((item) => (item.id === updated.id ? hydrateInspiration(updated, item) : item)),
    );
    setMotionItems((prev) => {
      if (!prev.some((item) => item.id === updated.id)) {
        return prev;
      }
      const next = prev.map((item) =>
        item.id === updated.id ? hydrateInspiration(updated, item) : item,
      );
      motionItemsRef.current = next;
      return next;
    });
    setSupplementalItemsById((prev) => {
      const existing = prev.get(updated.id);
      if (!existing) return prev;
      const next = new Map(prev);
      next.set(updated.id, hydrateInspiration(updated, existing));
      return next;
    });
    return updated;
  }, []);

  const handleDeleteInspiration = useCallback(
    async (id: string) => {
      if (!hasHostBridge()) return;
      try {
        await getHostBridge().inspirations.delete({ id });
        galleryRevisionRef.current += 1;
        const deletedMotionItem =
          inspirationsRef.current.find((item) => item.id === id) ??
          motionItemsRef.current.find((item) => item.id === id);
        if (deletedMotionItem) {
          const motionCursor = motionCursorRef.current;
          if (
            motionCursor.initialized &&
            motionCursor.sessionKey === motionSessionKey(sessionRef.current)
          ) {
            const kind = inferInspirationMediaKind(deletedMotionItem);
            if (kind === "video" || kind === "gif") {
              motionCursor[kind] = {
                ...motionCursor[kind],
                offset: Math.max(0, motionCursor[kind].offset - 1),
              };
              motionCursorRef.current = { ...motionCursor };
            }
          }
        }
        const removedState = removeLoadedInspiration(
          inspirationsRef.current,
          nextPageOffsetRef.current,
          id,
        );
        if (removedState.removed) {
          inspirationsRef.current = removedState.nextInspirations;
          nextPageOffsetRef.current = removedState.nextOffset;
          setAllInspirations(removedState.nextInspirations);
        }
        setMotionItems((prev) => {
          if (!prev.some((item) => item.id === id)) {
            return prev;
          }
          const next = prev.filter((item) => item.id !== id);
          motionItemsRef.current = next;
          return next;
        });
        setSupplementalItemsById((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Map(prev);
          next.delete(id);
          return next;
        });
        if (inspectorId === id) {
          setInspectorId(null);
        }
        pushStatusToast("info", "已移除灵感");
      } catch (error) {
        pushStatusToast("error", "移除灵感失败", describeError(error));
        throw error;
      }
    },
    [inspectorId, pushStatusToast],
  );

  // Taste mutations (incremental local patch)
  const handleSaveTaste = useCallback(
    async (input: {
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
    }) => {
      if (
        !hasHostBridge() ||
        !isSameVaultSession(input.session, sessionRef.current) ||
        !refreshTrackerRef.current.isReadyFor(input.session)
      ) {
        return;
      }
      const saved = await getHostBridge().tastes.upsert(input);
      if (isSameVaultSession(sessionRef.current, input.session)) {
        setActiveTasteRecord({
          session: input.session,
          slug: saved.manifest.slug,
          instanceUid: saved.manifest.instanceUid ?? null,
          detail: saved,
        });
        setTastes((prev) => {
          const idx = prev.findIndex((t) => t.slug === saved.manifest.slug);
          if (idx >= 0) {
            const copy = prev.slice();
            copy[idx] = saved.manifest;
            return copy;
          }
          return [...prev, saved.manifest];
        });
      }
    },
    [],
  );

  const handleApplyAiProposal = useCallback(
    async (input: ApplyTasteAiProposalInput) => {
      if (!hasHostBridge()) return;
      const updated = await getHostBridge().tastes.applyAiProposal(input);
      if (isSameVaultSession(sessionRef.current, input.session)) {
        setActiveTasteRecord({
          session: input.session,
          slug: updated.manifest.slug,
          instanceUid: updated.manifest.instanceUid ?? null,
          detail: updated,
        });
        setTastes((prev) =>
          prev.map((t) => (t.slug === updated.manifest.slug ? updated.manifest : t)),
        );
      }
      setPendingDistillation(null);
      pushStatusToast("success", "已采纳 AI 风格建议");
    },
    [pushStatusToast],
  );

  // Quick accent injection directly from Ribbon or Card hover button (stable refs preserve InspirationCard memo)
  const handleQuickSetAccentColor = useCallback(
    async (colorValue: string) => {
      const activeSession = sessionRef.current;
      if (!hasHostBridge() || !activeSession) return;
      const targetTaste = activeTasteRecordRef.current?.detail ?? null;
      const corpus = personalCorpusRef.current;
      const palette = aggregateCorpusPalette(corpus);
      const overrides: TasteSwatchOverrides = {
        ...targetTaste?.manifest.swatchOverrides,
        primary: colorValue,
      };
      const derived = deriveTasteTokensCached({
        paletteOklch: palette,
        swatchOverrides: overrides,
        spacingScale: targetTaste?.tokens.spacingScale ?? "balanced",
        radiusScale: targetTaste?.tokens.radiusScale ?? "restrained",
        elevationScale: targetTaste?.tokens.elevationScale ?? "flat",
        neutralWarmth: targetTaste?.tokens.neutralWarmth ?? "warm",
      });

      try {
        await handleSaveTaste({
          session: activeSession,
          slug: targetTaste?.manifest.slug ?? DEFAULT_PERSONAL_TASTE_SLUG,
          name: targetTaste?.manifest.name ?? DEFAULT_PERSONAL_TASTE_NAME,
          summary: targetTaste?.manifest.summary ?? "基于当前灵感实时提炼的个人风格。",
          sourceInspirationIds: mergePreservedSourceInspirationIds({
            existingIds: targetTaste?.manifest.sourceInspirationIds,
            loadedIds: corpus.map((i) => i.id),
            hasUnloadedPages: hasMoreInspirationsRef.current,
          }),
          tags: targetTaste?.manifest.tags ?? [],
          isDemo: targetTaste?.manifest.isDemo,
          swatchOverrides: overrides,
          tokens: derived.tokens,
          expectedInstanceUid: targetTaste?.manifest.instanceUid,
          expectedVersion: targetTaste?.manifest.version,
          ...(targetTaste === null ? { createOnly: true } : {}),
        });
        triggerRibbonPulse();
        const hex = getOrComputePaletteHex([colorValue])[0] ?? colorValue;
        pushStatusToast("success", `已将 ${hex.toUpperCase()} 设为个人风格主色`);
      } catch (error) {
        pushStatusToast("error", "更新主色失败", describeError(error));
      }
    },
    [handleSaveTaste, pushStatusToast, triggerRibbonPulse],
  );

  const handleQuickSetCardAccent = useCallback(
    (item: InspirationViewItem) => {
      const primary = item.paletteOklch[0];
      if (!primary) return;
      void handleQuickSetAccentColor(primary);
    },
    [handleQuickSetAccentColor],
  );

  // AI Triggers with On-Demand Key Drawer
  const isProviderConfigured = Boolean(keyStatuses[aiSettings.activeProvider]?.configured);

  const runWithKeyCheck = useCallback(
    async (reasonHint: string, task: () => Promise<void>) => {
      if (!isProviderConfigured) {
        pendingAiRetryRef.current = task;
        setKeyDrawerReason(reasonHint);
        setKeyDrawerOpen(true);
        return;
      }
      try {
        await task();
      } catch (error) {
        const msg = describeError(error);
        if (msg.includes("AI_NOT_CONFIGURED") || msg.toLowerCase().includes("key")) {
          pendingAiRetryRef.current = task;
          setKeyDrawerReason(reasonHint);
          setKeyDrawerOpen(true);
        } else {
          pushStatusToast("error", "AI 任务启动失败", msg);
        }
      }
    },
    [isProviderConfigured, pushStatusToast],
  );

  const handleTriggerImageAnalysis = useCallback(
    async (item: InspirationViewItem | { id: string; isDemo?: boolean }) => {
      if (!hasHostBridge() || !currentSession || item.isDemo) return;
      await runWithKeyCheck("执行单图视觉解析需要先配置 AI 密钥。", async () => {
        const job = await getHostBridge().ai.startImageAnalysis({
          session: currentSession,
          inspirationId: item.id,
        });
        setAiJobsById((prev) => ({ ...prev, [job.jobId]: job }));
        pushStatusToast("info", "单图视觉解析已在后台启动");
      });
    },
    [currentSession, pushStatusToast, runWithKeyCheck],
  );

  const handleTriggerTasteDistillation = useCallback(
    async (taste: TasteDetail, inspirationIds: string[]) => {
      if (!hasHostBridge() || !currentSession || taste.manifest.isDemo) return;
      const ids = inspirationIds.slice(0, 8);
      if (ids.length === 0) return;

      await runWithKeyCheck("开启 AI 风格归纳需要先配置 AI 密钥。", async () => {
        const job = await getHostBridge().ai.startTasteDistillation({
          session: currentSession,
          tasteSlug: taste.manifest.slug,
          inspirationIds: ids,
        });
        setAiJobsById((prev) => ({ ...prev, [job.jobId]: job }));
        pushStatusToast("info", "AI 风格归纳已在后台运行", "完成后会提示查看建议");
      });
    },
    [currentSession, pushStatusToast, runWithKeyCheck],
  );

  const handleSaveKeyDrawerConfig = useCallback(
    async (input: {
      settings: UpdateAiSettingsInput;
      provider: AiProviderId;
      apiKeyDraft?: string;
    }) => {
      if (!hasHostBridge()) return;
      const bridge = getHostBridge();
      const updatedSettings = await bridge.ai.updateSettings(input.settings);
      setAiSettings(updatedSettings);
      if (input.apiKeyDraft) {
        const expectedOrigin =
          input.provider === "gemini"
            ? GEMINI_API_ORIGIN
            : normalizeHttpOrigin(
                input.settings.openaiCompatible?.baseUrl ??
                  updatedSettings.openaiCompatible.baseUrl,
              );
        const status = await bridge.secrets.setAiApiKey(
          input.provider,
          input.apiKeyDraft,
          expectedOrigin,
        );
        setKeyStatuses((prev) => ({ ...prev, [input.provider]: status }));
      }
      setKeyDrawerOpen(false);
      setKeyDrawerReason(null);
      pushStatusToast("success", "AI 密钥已保存至系统钥匙串");

      const retry = pendingAiRetryRef.current;
      pendingAiRetryRef.current = null;
      if (retry) {
        try {
          await retry();
        } catch (error) {
          pushStatusToast("error", "AI 任务启动失败", describeError(error));
        }
      }
    },
    [pushStatusToast],
  );

  // Settings Key & Vault handlers
  const handleSaveKey = async (provider: AiProviderId, expectedOrigin: string) => {
    const currentConfirmedOrigin = computeConfirmedEndpointOrigin(provider, aiSettings);
    const boundDraft =
      currentConfirmedOrigin && currentConfirmedOrigin === expectedOrigin
        ? resolveBoundAiKeyDraft(keyDrafts[provider], provider, expectedOrigin)
        : null;
    if (!boundDraft?.value.trim() || !hasHostBridge()) {
      setKeyDrafts((prev) => ({ ...prev, [provider]: null }));
      return;
    }
    setKeyBusyProviders((prev) => ({ ...prev, [provider]: true }));
    try {
      const status = await getHostBridge().secrets.setAiApiKey(
        provider,
        boundDraft.value.trim(),
        boundDraft.confirmedOrigin,
      );
      setKeyStatuses((prev) => ({ ...prev, [provider]: status }));
      setKeyDrafts((prev) => ({ ...prev, [provider]: null }));
      pushStatusToast("success", "API 密钥已保存至系统钥匙串");
    } catch (error) {
      pushStatusToast("error", "保存密钥失败", describeError(error));
    } finally {
      setKeyBusyProviders((prev) => ({ ...prev, [provider]: false }));
    }
  };

  const handleClearKey = async (provider: AiProviderId) => {
    if (!hasHostBridge()) return;
    setKeyBusyProviders((prev) => ({ ...prev, [provider]: true }));
    try {
      const status = await getHostBridge().secrets.deleteAiApiKey(provider);
      setKeyStatuses((prev) => ({ ...prev, [provider]: status }));
      setKeyDrafts((prev) => ({ ...prev, [provider]: null }));
      pushStatusToast("info", "已清除已保存密钥");
    } catch (error) {
      pushStatusToast("error", "清除密钥失败", describeError(error));
    } finally {
      setKeyBusyProviders((prev) => ({ ...prev, [provider]: false }));
    }
  };

  const handleRetryStartupVault = async () => {
    if (!hasHostBridge() || startupState?.status !== "error" || !startupState.vaultDir) return;
    setBusyAction("vault");
    try {
      const next = await getHostBridge().vault.openVault({
        vaultDir: startupState.vaultDir,
        createIfMissing: true,
      });
      const shouldResetScope = shouldResetScopeOnVaultTransition(
        sessionRef.current?.vaultInstanceKey,
        next.vaultInstanceKey,
      );
      resetWorkspaceForTransition({ resetScopeAndToasts: shouldResetScope });
      sessionRef.current = {
        vaultInstanceKey: next.vaultInstanceKey,
        vaultEpoch: next.vaultEpoch,
      };
      setVaultStatus(next);
      setStartupState({ status: "ready", vault: next });
      await refreshWorkspaceData({ initialColdLoad: true });
    } catch (error) {
      pushStatusToast("error", "重新打开灵感库失败", describeError(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenVault = async () => {
    if (!hasHostBridge()) return;
    setBusyAction("vault");
    try {
      const bridge = getHostBridge();
      const picked = await bridge.vault.selectVaultDirectory();
      if (!picked.canceled && picked.vaultDir) {
        const next = await bridge.vault.openVault({
          vaultDir: picked.vaultDir,
          createIfMissing: true,
        });
        const shouldResetScope = shouldResetScopeOnVaultTransition(
          sessionRef.current?.vaultInstanceKey,
          next.vaultInstanceKey,
        );
        resetWorkspaceForTransition({ resetScopeAndToasts: shouldResetScope });
        sessionRef.current = {
          vaultInstanceKey: next.vaultInstanceKey,
          vaultEpoch: next.vaultEpoch,
        };
        setVaultStatus(next);
        setStartupState({ status: "ready", vault: next });
        await refreshWorkspaceData({ initialColdLoad: true });
      }
    } catch (error) {
      pushStatusToast("error", "切换本地库失败", describeError(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRebuildIndex = useCallback(async () => {
    if (!hasHostBridge()) return;
    setBusyAction("rebuild");
    try {
      await getHostBridge().vault.rebuildIndex();
      pushStatusToast("success", "已重新整理本地搜索");
    } catch (error) {
      pushStatusToast("error", "整理搜索内容失败", describeError(error));
    } finally {
      setBusyAction(null);
    }
  }, [pushStatusToast]);

  const mediaSessionKey = useMemo(
    () => (currentSession ? formatMediaSessionKey(currentSession) : undefined),
    [currentSession],
  );

  // Multi-size thumb URL helpers (session-scoped to prevent cross-vault cache leakage)
  const getThumbForSize = useCallback(
    (sha256: string, size?: ThumbSize) =>
      hasHostBridge() ? resolveThumbUrl(getHostBridge(), sha256, size, mediaSessionKey) : "",
    [mediaSessionKey],
  );
  const getThumb240Url = useCallback(
    (sha256: string) => getThumbForSize(sha256, 240),
    [getThumbForSize],
  );
  const getThumb480Url = useCallback(
    (sha256: string) => getThumbForSize(sha256, 480),
    [getThumbForSize],
  );
  const getBlobUrl = useCallback(
    (sha256: string) =>
      hasHostBridge() ? resolveBlobUrl(getHostBridge(), sha256, mediaSessionKey) : "",
    [mediaSessionKey],
  );
  const loadInspirationDetail = useCallback(
    async (id: string) => (hasHostBridge() ? getHostBridge().inspirations.get(id) : null),
    [],
  );

  // P2-8: prebuild Map<slug, name> for QuickLook; compute QuickLook items ONLY when modal is open
  const boardNameBySlug = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of boards) {
      map.set(b.slug, b.name);
    }
    return map;
  }, [boards]);

  const quickLookItems = useMemo<QuickLookItem[]>(() => {
    if (!quickLookOpen) {
      return [];
    }
    return visibleInspirations.map((item) => ({
      id: item.id,
      title: item.title,
      previewUrl: getThumbForSize(item.blobSha256, 960),
      imageUrl: getBlobUrl(item.blobSha256),
      mediaKind: item.mediaKind,
      durationMs: item.durationMs,
      width: item.width,
      height: item.height,
      boardName:
        item.boardSlugs.length > 0
          ? (boardNameBySlug.get(item.boardSlugs[0] ?? "") ?? item.boardSlugs[0])
          : "收件箱",
      summary: item.aiAnalysis?.summary ?? item.notes,
      tags: item.tags,
      colors: [...item.paletteHex],
      sourceUrl: item.sourcePageUrl ?? item.sourceImageUrl ?? null,
    }));
  }, [boardNameBySlug, getBlobUrl, getThumbForSize, quickLookOpen, visibleInspirations]);

  const inspectorItem = useMemo(
    () =>
      inspectorId
        ? (allInspirations.find((item) => item.id === inspectorId) ??
          supplementalItemsById.get(inspectorId) ??
          null)
        : null,
    [allInspirations, inspectorId, supplementalItemsById],
  );

  const activeImageAnalysisJob = useMemo(() => {
    if (!inspectorItem) return null;
    const jobs = Object.values(aiJobsById)
      .filter((j) => j.kind === "image-analysis" && j.targetIdOrSlug === inspectorItem.id)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return jobs[0] ?? null;
  }, [aiJobsById, inspectorItem]);

  const distillingBusy = useMemo(
    () =>
      Object.values(aiJobsById).some(
        (j) =>
          j.kind === "taste-distillation" &&
          j.targetIdOrSlug === activeTasteSlug &&
          (j.status === "queued" || j.status === "running"),
      ),
    [activeTasteSlug, aiJobsById],
  );

  // P1-5: compute CommandPalette lists ONLY when paletteOpen === true
  const paletteNavItems = useMemo<CommandPaletteNavItem[]>(
    () => [
      {
        id: "nav-all",
        title: "全部灵感",
        href: "/inspirations",
        keywords: "all inspirations gallery 全部 灵感",
      },
      {
        id: "nav-taste",
        title: "微调我的风格",
        href: "/taste",
        keywords: "taste style design 风格 名片",
      },
      {
        id: "nav-components",
        title: "组件风格示例库",
        href: "/components",
        keywords: "components examples 组件 示例",
      },
      {
        id: "nav-settings",
        title: "偏好与连接设置",
        href: "/settings",
        keywords: "settings extension bridge api key 设置 偏好",
      },
    ],
    [],
  );

  const paletteBoards = useMemo(
    () => (paletteOpen ? boards.map((b) => ({ id: b.slug, name: b.name })) : []),
    [boards, paletteOpen],
  );

  const paletteInspirations = useMemo(
    () =>
      paletteOpen
        ? allInspirations.slice(0, 60).map((item) => ({
            id: item.id,
            title: item.title,
            imageUrl: getThumbForSize(item.blobSha256, 96),
            tags: item.tags,
            colors: item.paletteHex.slice(0, 4),
          }))
        : [],
    [allInspirations, getThumbForSize, paletteOpen],
  );

  const handleOpenInspector = useCallback((item: InspirationViewItem) => {
    setInspectorId(item.id);
  }, []);

  const handleOpenQuickLookByItem = useCallback((item: InspirationViewItem | { id: string }) => {
    const idx = displayedInspirationsRef.current.findIndex((x) => x.id === item.id);
    setQuickLookItemId(item.id);
    setQuickLookFallbackIndex(Math.max(idx, 0));
    setQuickLookOpen(true);
  }, []);

  const handleClearAllFilters = useCallback(() => {
    setSearchQuery("");
    setDimensionFilter(null);
    setActiveColorFilter(null);
  }, []);

  const handleSelectColorFilter = useCallback((targetOklch: string, label: string) => {
    setActiveColorFilter({
      targetOklch,
      label,
      swatchHex: oklchToDisplayHex(targetOklch),
    });
  }, []);

  const handleImportManualFiles = useCallback(
    (files: File[]) => {
      void importFiles(files, "manual");
    },
    [importFiles],
  );

  const handleGoToPersonal = useCallback(() => {
    setScope({ kind: "all" });
  }, []);

  const handleSelectStudioView = useCallback((nextView: StudioView) => {
    setStudioView(nextView);
    if (nextView !== "components") {
      setReplicateSeedSourceId(null);
    }
    if (nextView === "components" || nextView === "taste") {
      setInspectorId(null);
    }
  }, []);

  const handleSelectScopeFromSidebar = useCallback((nextScope: CaptureScope) => {
    setScope(nextScope);
    setStudioView((prev) => (prev === "components" || prev === "taste" ? "all" : prev));
  }, []);

  const handleAiReplicateFromInspiration = useCallback(
    (item: { id: string; isDemo?: boolean }) => {
      if (item.isDemo) {
        pushStatusToast("info", "示范素材不参与 AI 复刻", "先收集一张个人灵感再试");
        return;
      }
      setReplicateSeedSourceId(item.id);
      selectedComponentSlugRef.current = "";
      selectedComponentDetailRef.current = null;
      setSelectedComponentSlug("");
      setSelectedComponentDetail(null);
      setInspectorId(null);
      setStudioView("components");
      pushStatusToast(
        "info",
        "已带入参考素材",
        "在「我的组件库」可直接点「基于此参考新建组件」或输入说明用 AI 复刻",
        undefined,
        "component",
      );
    },
    [pushStatusToast],
  );

  const handleSelectComponentSlug = useCallback((slug: string) => {
    selectedComponentSlugRef.current = slug;
    setSelectedComponentSlug(slug);
  }, []);

  const handleComponentListUpdated = useCallback(
    (
      detail: ComponentDetail,
      originSession?: VaultSessionRef | null,
      options?: { listOnly?: boolean },
    ) => {
      if (originSession && !isSameVaultSession(sessionRef.current, originSession)) {
        return;
      }
      setComponents((prev) => {
        const exists = prev.some((comp) => comp.slug === detail.meta.slug);
        const next = exists
          ? prev.map((comp) => (comp.slug === detail.meta.slug ? detail.meta : comp))
          : [detail.meta, ...prev];
        componentsRef.current = next;
        return next;
      });
      if (!options?.listOnly && selectedComponentSlugRef.current === detail.meta.slug) {
        selectedComponentDetailRef.current = detail;
        setSelectedComponentDetail(detail);
      }
    },
    [],
  );

  const handleComponentCreated = useCallback(
    (detail: ComponentDetail, originSession?: VaultSessionRef | null) => {
      if (originSession && !isSameVaultSession(sessionRef.current, originSession)) {
        return;
      }
      setComponents((prev) => {
        const exists = prev.some((comp) => comp.slug === detail.meta.slug);
        const next = exists
          ? prev.map((comp) => (comp.slug === detail.meta.slug ? detail.meta : comp))
          : [detail.meta, ...prev];
        componentsRef.current = next;
        return next;
      });
      selectedComponentSlugRef.current = detail.meta.slug;
      selectedComponentDetailRef.current = detail;
      setSelectedComponentSlug(detail.meta.slug);
      setSelectedComponentDetail(detail);
    },
    [],
  );

  const handleCreateManualComponent = useCallback(
    async (sourceIds?: readonly string[]) => {
      if (!hasHostBridge() || !vaultStatus?.isOpen || !sessionRef.current) {
        pushStatusToast("error", "创建组件失败", "本地库尚未就绪", undefined, "component");
        return;
      }
      const bridge = getHostBridge();
      const originSession = sessionRef.current;
      const draftInput = buildManualComponentDraftInput({
        tasteSlug: activeTasteSlugRef.current || undefined,
        sourceInspirationIds: sourceIds,
        existingSlugs: componentsRef.current.map((comp) => comp.slug),
        session: originSession,
      });
      const detail = await bridge.components.upsert(draftInput);
      if (!isSameVaultSession(sessionRef.current, originSession)) {
        return;
      }
      handleComponentCreated(detail, originSession);
      setReplicateSeedSourceId(null);
      pushStatusToast("success", "已新建手工组件", detail.meta.name, undefined, "component");
    },
    [handleComponentCreated, pushStatusToast, vaultStatus?.isOpen],
  );

  const renderTasteWorkbench = (layout: "page" | "drawer") => (
    <TasteWorkbench
      tastes={tastes}
      activeTaste={activeTasteDetail}
      activeTasteSession={resolvedTasteRecord?.session ?? null}
      isLoadingTaste={loadingActiveTaste}
      workspaceReady={workspaceReady && refreshTrackerRef.current.isReadyFor(currentSession)}
      activeTasteSlug={activeTasteSlug}
      onSelectTasteSlug={setActiveTasteSlug}
      boards={boards}
      allInspirations={allInspirations}
      hasMoreInspirations={hasMoreInspirations}
      activeBoardSlug={tasteCorpusBoardSlug}
      corpusScope={tasteCorpusScope}
      onCorpusScopeChange={setTasteCorpusScope}
      onSelectCorpusBoardSlug={setTasteCorpusBoardSlug}
      session={currentSession}
      getThumbUrl={getThumbForSize}
      onSaveTaste={handleSaveTaste}
      onToggleInspirationNoise={async (id, excluded) => {
        await handleUpdateInspiration({ id, excludedFromTaste: excluded });
      }}
      onTriggerDistillation={handleTriggerTasteDistillation}
      distillingBusy={distillingBusy}
      hasPendingProposal={
        Boolean(pendingDistillation) &&
        pendingDistillation?.targetSlug === activeTasteSlug &&
        isSameVaultSession(pendingDistillation?.targetSession, currentSession)
      }
      onOpenProposalDiff={() => setDiffDrawerOpen(true)}
      onShowStatusToast={(tone, title, subtitle) => pushStatusToast(tone, title, subtitle)}
      hostTheme={theme}
      layout={layout}
    />
  );

  return (
    <div className="studio-shell relative flex h-screen overflow-hidden text-[var(--bower-host-ink)]">
      <StudioAmbientLayer />

      {/* Global Drag & Drop Halo (P1-3: opaque soft wash without background blur) */}
      {globalDragOver && (
        <div className="pointer-events-none fixed inset-3 z-50 flex items-center justify-center rounded-[18px] border-2 border-dashed border-[var(--bower-host-accent)] bg-[var(--bower-host-accent-soft)]/85">
          <div className="rounded-[14px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] px-6 py-4 text-center shadow-[var(--bower-host-elevated-shadow)]">
            <div className="display-voice text-[16px] text-[var(--bower-host-ink)]">
              松开即刻导入素材
            </div>
            <p className="mt-1 text-[12.5px] text-[var(--bower-host-ink-2)]">
              {scope.kind === "board" &&
              !isViewingDemo &&
              boards.some((board) => board.slug === scope.slug)
                ? "支持图片、GIF 与 MP4/WebM，将直接存入当前画板"
                : "支持图片、GIF 与 MP4/WebM，将存入收件箱并参与风格提炼"}
            </p>
          </div>
        </div>
      )}

      {/* Hidden file picker for 收集素材 */}
      <input
        ref={collectInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif,video/mp4,video/webm"
        multiple
        className="sr-only"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          if (files.length > 0) {
            void importFiles(files, "manual");
          }
          e.target.value = "";
        }}
      />

      <StudioSidebar
        view={studioView}
        collapsed={sidebarCollapsed}
        onToggleCollapsed={() => setSidebarCollapsed((value) => !value)}
        scope={scope}
        boards={boards}
        allCount={allCount}
        inboxCount={inboxCount}
        boardCounts={boardCounts}
        motionCount={motionCount}
        componentsCount={components.length}
        theme={theme}
        onSelectView={handleSelectStudioView}
        onSelectScope={handleSelectScopeFromSidebar}
        onCollect={() => collectInputRef.current?.click()}
        onCreateBoard={handleCreateBoard}
        onRenameBoard={handleRenameBoard}
        onDeleteBoard={handleDeleteBoard}
        onOpenSettings={() => setSettingsDrawerOpen(true)}
        onToggleTheme={handleToggleTheme}
      />

      <div className="relative z-10 flex min-w-0 flex-1 flex-col">
        <header className="studio-topbar-panel studio-hairline relative z-10 flex min-h-[68px] shrink-0 flex-wrap items-center gap-3 border-b border-[var(--bower-host-border)] px-5 py-3 md:px-7">
          <div className="flex min-w-0 items-center gap-2.5">
            <BowerMark className="size-5 shrink-0 text-[var(--bower-host-ink)]" />
            <h1 className="truncate text-[18px] font-semibold tracking-[-0.015em] text-[var(--bower-host-ink)]">
              {studioViewTitle}
            </h1>
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--bower-host-ink-3)]">
              {studioViewCount} 项
            </span>
          </div>

          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="hidden h-8 cursor-pointer items-center gap-2 rounded-[8px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-2.5 text-[12px] text-[var(--bower-host-ink-3)] transition-colors duration-150 hover:border-[var(--bower-host-border-strong)] hover:text-[var(--bower-host-ink)] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)] md:inline-flex"
            >
              <span>快速跳转与查找</span>
              <kbd className="rounded-[4px] bg-[var(--bower-host-recess)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--bower-host-ink-2)]">
                Ctrl K
              </kbd>
            </button>

            {(studioView === "all" || studioView === "motion") && (
              <GallerySearchInput
                committedQuery={searchQuery}
                onCommitQuery={setSearchQuery}
                dimensionFilter={dimensionFilter}
                onDimensionFilterChange={setDimensionFilter}
                activeColorFilter={activeColorFilter}
                onSelectColorFilter={handleSelectColorFilter}
                onClearAllFilters={handleClearAllFilters}
              />
            )}

            <button
              type="button"
              onClick={() => setKeyDrawerOpen(true)}
              aria-label={activeAiJob ? "AI 正在处理任务，点击配置密钥" : "AI 状态与按需密钥配置"}
              title={activeAiJob ? "AI 正在工作" : "AI 按需空闲（点击配置或查看密钥）"}
              className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[8px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-2 text-[11.5px] text-[var(--bower-host-ink-2)] transition-colors duration-150 hover:border-[var(--bower-host-border-strong)] hover:text-[var(--bower-host-ink)] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
            >
              <AiStatusRing
                status={activeAiJob ? "processing" : "idle"}
                size="sm"
                rainbowActive={Boolean(activeAiJob) && studioView !== "components"}
              />
              <span className="hidden lg:inline">{activeAiJob ? "AI 工作中" : "AI"}</span>
            </button>
          </div>
        </header>

        {!bridgeAvailable && (
          <div className="shrink-0 border-b border-[var(--bower-host-border)] bg-[var(--bower-host-warning-soft)] px-6 py-1.5 text-[12px] text-[var(--bower-host-ink)]">
            预览模式：当前以界面预览状态展示，连接桌面端后即可保存本地图片与风格规范。
          </div>
        )}

        {/* Independent Scroll Main Stage */}
        <main
          ref={mainScrollRef}
          className="relative min-h-0 flex-1 overflow-y-auto px-5 py-4 md:px-6"
        >
          <div className="mx-auto flex max-w-[1160px] flex-col gap-4">
            {bridgeAvailable && startupState?.status === "error" ? (
              <section
                aria-label="本地库恢复"
                className="mx-auto max-w-xl rounded-[12px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] p-6 shadow-[var(--bower-host-card-shadow)]"
              >
                <div className="flex items-start gap-3">
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-[10px] bg-[var(--bower-host-danger-soft)] text-[var(--bower-host-danger)]">
                    <AlertTriangle className="size-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h2 className="display-voice text-[16px] text-[var(--bower-host-ink)]">
                      需要重新连接本地灵感库
                    </h2>
                    <p className="mt-1.5 text-[12.5px] leading-relaxed text-[var(--bower-host-ink-2)]">
                      {startupState.message}
                    </p>
                  </div>
                </div>

                <div className="mt-5 flex flex-wrap items-center gap-2.5">
                  {startupState.vaultDir && (
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={busyAction !== null}
                      onClick={() => void handleRetryStartupVault()}
                    >
                      <RefreshCw className="size-3.5" />
                      <span>重试打开当前库</span>
                    </Button>
                  )}
                  <Button
                    variant="soft"
                    size="sm"
                    disabled={busyAction !== null}
                    onClick={() => void handleOpenVault()}
                  >
                    <FolderOpen className="size-3.5" />
                    <span>选择其他本地目录…</span>
                  </Button>
                </div>
              </section>
            ) : studioView === "components" ? (
              <PanelErrorBoundary
                panelName="我的组件库"
                variant="inline"
                onClose={() => setStudioView("all")}
              >
                <Suspense fallback={null}>
                  <ComponentsGallery
                    tastes={tastes}
                    activeTaste={activeTasteDetail}
                    activeTasteSlug={activeTasteSlug}
                    onSelectTasteSlug={setActiveTasteSlug}
                    components={components}
                    selectedComponentSlug={selectedComponentSlug}
                    selectedComponent={
                      selectedComponentDetail?.meta.slug === selectedComponentSlug
                        ? selectedComponentDetail
                        : null
                    }
                    onSelectComponentSlug={handleSelectComponentSlug}
                    onComponentCreated={handleComponentCreated}
                    onComponentUpdated={handleComponentListUpdated}
                    onCreateManualComponent={handleCreateManualComponent}
                    onShowStatusToast={(tone, title, subtitle) =>
                      pushStatusToast(tone, title, subtitle)
                    }
                    onOpenAiKeyDrawer={(reasonHint) => {
                      if (reasonHint) {
                        setKeyDrawerReason(reasonHint);
                      }
                      setKeyDrawerOpen(true);
                    }}
                    inspirations={allInspirations}
                    hostTheme={theme}
                    session={currentSession}
                    prefillSourceId={replicateSeedSourceId}
                  />
                </Suspense>
              </PanelErrorBoundary>
            ) : studioView === "taste" ? (
              renderTasteWorkbench("page")
            ) : (
              <>
                <LivingTasteRibbon
                  activeTaste={activeTasteDetail}
                  paletteDots={ribbonPaletteDots}
                  activeAccentHex={activeAccentHex}
                  evidenceCount={ribbonEvidenceCount}
                  isViewingDemo={isViewingDemo}
                  hasPendingProposal={
                    Boolean(pendingDistillation) &&
                    pendingDistillation?.targetSlug === activeTasteSlug &&
                    isSameVaultSession(pendingDistillation?.targetSession, currentSession)
                  }
                  pulsing={ribbonPulsing}
                  onSelectAccentColor={(colorVal) => void handleQuickSetAccentColor(colorVal)}
                  onOpenTuneDrawer={() => setTuneDrawerOpen(true)}
                  onGoToPersonal={handleGoToPersonal}
                  onCopiedAi={() => pushStatusToast("success", "已复制个人设计规范与样式变量给 AI")}
                  onCopyError={(msg) => pushStatusToast("error", "复制失败", msg)}
                />

                <InspirationWorkspace
                  scope={scope}
                  boards={boards}
                  items={visibleInspirations}
                  totalCount={galleryTotalCount}
                  loading={loadingGallery || loadingFilterResults}
                  hasMore={
                    !(searchQuery.trim() || activeColorFilter) &&
                    (studioView === "motion" ? motionHasMore : hasMoreInspirations)
                  }
                  loadingMore={
                    studioView === "motion" ? loadingMoreMotion : loadingMoreInspirations
                  }
                  onLoadMore={() =>
                    void (studioView === "motion"
                      ? loadMoreMotionInspirations()
                      : loadMoreInspirations())
                  }
                  searchQuery={searchQuery}
                  dimensionFilter={dimensionFilter}
                  activeColorFilter={activeColorFilter}
                  onClearAllFilters={handleClearAllFilters}
                  selectedItemId={inspectorId}
                  getThumb240Url={getThumb240Url}
                  getThumb480Url={getThumb480Url}
                  getAnimatedGifUrl={getBlobUrl}
                  onOpenQuickLook={handleOpenQuickLookByItem}
                  onOpenInspector={handleOpenInspector}
                  onQuickSetAccent={handleQuickSetCardAccent}
                  onImportFiles={handleImportManualFiles}
                  onClearDemoBoard={() => void handleClearDemoBoard()}
                  onRestoreDemoBoard={() => void handleRestoreDemoBoard()}
                  hasDemoBoard={hasDemoBoard}
                  hasAnyPersonalItems={hasAnyPersonalItems}
                  busyAction={busyAction}
                  scrollElementRef={mainScrollRef}
                  headingOverride={studioView === "motion" ? "微交互与动效" : undefined}
                  onAiReplicate={handleAiReplicateFromInspiration}
                />
              </>
            )}
          </div>
        </main>
      </div>

      {/* Slide-out Drawer: 微调我的风格 */}
      <Drawer
        open={tuneDrawerOpen}
        onOpenChange={setTuneDrawerOpen}
        title="微调我的风格"
        description="即时调整间距、圆角与层级，改动自动静默保存"
        ariaLabel="微调个人风格抽屉"
        side="right"
        size="md"
        footer={
          <div className="flex w-full items-center justify-end gap-2">
            <Button variant="primary" size="sm" onClick={() => setTuneDrawerOpen(false)}>
              完成
            </Button>
          </div>
        }
      >
        {renderTasteWorkbench("drawer")}
      </Drawer>
      {/* Slide-out Drawer: 灵感详情 */}
      <InspirationInspectorDrawer
        item={inspectorItem}
        session={currentSession}
        boards={boards}
        activeJob={activeImageAnalysisJob}
        getThumbUrl={getThumbForSize}
        loadDetail={loadInspirationDetail}
        onClose={() => setInspectorId(null)}
        onOpenQuickLook={handleOpenQuickLookByItem}
        onUpdate={handleUpdateInspiration}
        onDelete={handleDeleteInspiration}
        onPickAccentColor={(colorVal) => void handleQuickSetAccentColor(colorVal)}
        onSelectColorFilter={(targetOklch, label) => {
          setInspectorId(null);
          setScope({ kind: "all" });
          handleSelectColorFilter(targetOklch, label);
        }}
        onTriggerImageAnalysis={handleTriggerImageAnalysis}
        onExternalError={(msg) => pushStatusToast("error", "打开来源链接失败", msg)}
        onAiReplicate={handleAiReplicateFromInspiration}
      />

      {/* Slide-out Drawer: 偏好与设置 */}
      <Drawer
        open={settingsDrawerOpen}
        onOpenChange={setSettingsDrawerOpen}
        title="偏好与连接设置"
        description="浏览器剪藏连接、AI 密钥配置与高级诊断"
        ariaLabel="偏好与连接设置抽屉"
        side="right"
        size="lg"
      >
        <PanelErrorBoundary
          panelName="偏好与设置"
          variant="inline"
          onClose={() => setSettingsDrawerOpen(false)}
        >
          <Suspense fallback={null}>
            {settingsDrawerOpen && (
              <SettingsView
                bridgeAvailable={bridgeAvailable}
                appInfo={appInfo}
                vaultStatus={vaultStatus}
                hasDemoBoard={hasDemoBoard}
                aiSettings={aiSettings}
                keyStatuses={keyStatuses}
                keyDrafts={keyDrafts}
                keyBusyProviders={keyBusyProviders}
                onKeyDraftChange={handleKeyDraftChange}
                onSaveKey={handleSaveKey}
                onClearKey={handleClearKey}
                onUpdateAiSettings={async (input) => {
                  if (!hasHostBridge()) return;
                  if (input.openaiCompatible !== undefined) {
                    setKeyDrafts((prev) => ({ ...prev, "openai-compatible": null }));
                  }
                  try {
                    const updated = await getHostBridge().ai.updateSettings(input);
                    setAiSettings(updated);
                    pushStatusToast("success", "已更新 AI 模型设置");
                  } catch (error) {
                    if (input.openaiCompatible !== undefined) {
                      setKeyDrafts((prev) => ({ ...prev, "openai-compatible": null }));
                    }
                    pushStatusToast("error", "更新 AI 模型设置失败", describeError(error));
                    throw error;
                  }
                }}
                extensionStatus={extensionStatus}
                onSaveBridgePort={async (port) => {
                  if (!hasHostBridge()) return;
                  try {
                    const next = await getHostBridge().extensionBridge.setPort(port);
                    setExtensionStatus(next);
                    pushStatusToast("success", `扩展端口已更新为 ${port}`);
                  } catch (error) {
                    pushStatusToast("error", "更新端口失败", describeError(error));
                  }
                }}
                onCopyPairingCode={async () => {
                  if (!hasHostBridge()) return;
                  const res = await requestAndCopyPairingCode(getHostBridge());
                  if (res.ok) {
                    pushStatusToast("success", "配对码已复制", "请切回浏览器扩展粘贴完成配对");
                  } else {
                    pushStatusToast("error", "复制配对码失败", res.error);
                  }
                }}
                onRotatePairingToken={async () => {
                  if (!hasHostBridge()) return;
                  try {
                    await getHostBridge().extensionBridge.rotatePairingToken();
                    pushStatusToast("success", "配对密钥已重置", "旧扩展会话已失效，请重新配对");
                  } catch (error) {
                    pushStatusToast("error", "重置配对密钥失败", describeError(error));
                    throw error;
                  }
                }}
                onOpenPairingModal={() => setPairingModalOpen(true)}
                onOpenVault={handleOpenVault}
                onOpenVaultDirectory={
                  hasHostBridge()
                    ? async () => {
                        try {
                          await getHostBridge().vault.openVaultDirectory();
                        } catch (error) {
                          pushStatusToast("error", "打开目录失败", describeError(error));
                        }
                      }
                    : undefined
                }
                onCopyVaultPath={async (vaultDir) => {
                  try {
                    await navigator.clipboard.writeText(vaultDir);
                    pushStatusToast(
                      "success",
                      "已复制本地库路径",
                      vaultDir,
                      undefined,
                      "clipboard",
                    );
                  } catch (error) {
                    pushStatusToast("error", "复制路径失败", describeError(error));
                  }
                }}
                onRebuildIndex={handleRebuildIndex}
                onRestoreDemoBoard={() => handleRestoreDemoBoard()}
                onOpenAiKeyDrawer={() => setKeyDrawerOpen(true)}
                busyAction={busyAction}
              />
            )}
          </Suspense>
        </PanelErrorBoundary>
      </Drawer>

      {/* QuickLook Fullscreen Preview */}
      {quickLookOpen && (
        <PanelErrorBoundary
          panelName="大图预览"
          variant="overlay"
          onClose={() => setQuickLookOpen(false)}
        >
          <Suspense fallback={null}>
            <QuickLookModal
              open={quickLookOpen}
              items={quickLookItems}
              activeItemId={quickLookItemId}
              currentIndex={resolveAnchoredQuickLookIndex(
                quickLookItems,
                quickLookItemId,
                quickLookFallbackIndex,
              )}
              onClose={() => setQuickLookOpen(false)}
              onActiveItemIdChange={setQuickLookItemId}
              onIndexChange={(nextIndex) => {
                setQuickLookFallbackIndex(nextIndex);
                const nextItem = quickLookItems[nextIndex];
                if (nextItem) {
                  setQuickLookItemId(nextItem.id);
                }
              }}
              language="zh-CN"
              onOpenInspector={(item) => setInspectorId(item.id)}
              onColorCopied={(hex) => pushStatusToast("success", `已复制色值 ${hex.toUpperCase()}`)}
              onPromptCopied={() => pushStatusToast("success", "已复制 AI 参考简报")}
              onOpenExternal={
                hasHostBridge() ? (url) => getHostBridge().app.openExternal(url) : undefined
              }
              onExternalError={(msg) => pushStatusToast("error", "打开来源链接失败", msg)}
            />
          </Suspense>
        </PanelErrorBoundary>
      )}

      {/* On-Demand AI Key Configuration Drawer */}
      {keyDrawerOpen && (
        <PanelErrorBoundary
          panelName="AI 密钥设置"
          variant="overlay"
          onClose={() => {
            pendingAiRetryRef.current = null;
            setKeyDrawerOpen(false);
            setKeyDrawerReason(null);
          }}
        >
          <Suspense fallback={null}>
            <AiKeyDrawer
              open={keyDrawerOpen}
              onClose={() => {
                pendingAiRetryRef.current = null;
                setKeyDrawerOpen(false);
                setKeyDrawerReason(null);
              }}
              aiSettings={aiSettings}
              keyStatuses={keyStatuses}
              vaultOpen={Boolean(vaultStatus?.isOpen)}
              reasonHint={keyDrawerReason}
              onSaveConfig={handleSaveKeyDrawerConfig}
              onDeleteKey={handleClearKey}
            />
          </Suspense>
        </PanelErrorBoundary>
      )}

      {/* AI Distillation Diff Proposal Drawer */}
      {diffDrawerOpen && (
        <PanelErrorBoundary
          panelName="AI 风格建议"
          variant="overlay"
          onClose={() => setDiffDrawerOpen(false)}
        >
          <Suspense fallback={null}>
            <AiDiffDrawer
              open={diffDrawerOpen}
              onClose={() => setDiffDrawerOpen(false)}
              taste={activeTasteDetail}
              pendingProposal={
                pendingDistillation &&
                pendingDistillation.targetSlug === activeTasteSlug &&
                isSameVaultSession(pendingDistillation.targetSession, currentSession)
                  ? pendingDistillation
                  : null
              }
              session={currentSession}
              onApplyProposal={handleApplyAiProposal}
            />
          </Suspense>
        </PanelErrorBoundary>
      )}

      {/* Extension Pairing Card (bower://pair) */}
      {pairingModalOpen && (
        <PanelErrorBoundary
          panelName="浏览器扩展配对"
          variant="overlay"
          onClose={() => setPairingModalOpen(false)}
        >
          <Suspense fallback={null}>
            <PairingCardModal
              open={pairingModalOpen}
              onClose={() => setPairingModalOpen(false)}
              bridgeStatus={extensionStatus}
              onCopyPairingCode={async () => {
                if (!hasHostBridge()) {
                  return { ok: false, error: "桌面端未就绪" };
                }
                return requestAndCopyPairingCode(getHostBridge());
              }}
            />
          </Suspense>
        </PanelErrorBoundary>
      )}

      {/* Ctrl+K Command Palette */}
      <PanelErrorBoundary
        panelName="快速命令面板"
        variant={paletteOpen ? "overlay" : "inline"}
        onClose={() => setPaletteOpen(false)}
      >
        <Suspense fallback={null}>
          <CommandPalette
            open={paletteOpen}
            onOpenChange={setPaletteOpen}
            navItems={paletteNavItems}
            boards={paletteBoards}
            inspirations={paletteInspirations}
            theme={theme}
            language="zh-CN"
            onPasteUpload={() => collectInputRef.current?.click()}
            onNavigate={(href) => {
              if (href.startsWith("/taste")) setStudioView("taste");
              else if (href.startsWith("/components")) setStudioView("components");
              else if (href.startsWith("/settings")) setSettingsDrawerOpen(true);
              else {
                setStudioView("all");
                setScope({ kind: "all" });
              }
            }}
            onFilterBoard={(slug) => {
              setStudioView("all");
              setScope({ kind: "board", slug });
            }}
            onSelectInspiration={(item) => setInspectorId(item.id)}
            onToggleTheme={handleToggleTheme}
            onRebuildIndex={() => void handleRebuildIndex()}
            onOpenExtensionInstaller={() => setPairingModalOpen(true)}
          />
        </Suspense>
      </PanelErrorBoundary>

      <ToastCenter
        dimensionToast={dimensionToast}
        onToggleDimension={(dim) => void handleToggleToastDimension(dim)}
        onMoveToInbox={(ids) => void handleMoveToastItemsToInbox(ids)}
        onGoToInboxTaste={handleGoToInboxTaste}
        onDismissDimensionToast={() => setDimensionToast(null)}
        undoDemoToast={undoDemoToast}
        onUndoClearDemo={() => {
          if (undoDemoToast) {
            void handleRestoreDemoBoard(undoDemoToast);
          }
        }}
        onDismissUndoDemoToast={() => setUndoDemoToast(null)}
        statusToasts={statusToasts}
        onDismissStatusToast={dismissStatusToast}
        importProgress={importProgress}
      />
    </div>
  );
}
