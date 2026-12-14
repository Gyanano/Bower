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
  GEMINI_API_ORIGIN,
  type InspirationMeta,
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
import {
  AlertTriangle,
  Boxes,
  FolderOpen,
  Layers,
  Palette,
  RefreshCw,
  Settings as SettingsIcon,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CommandPalette, type CommandPaletteNavItem } from "@/components/smoothui/command-palette";
import { type QuickLookItem, QuickLookModal } from "@/components/smoothui/quick-look-modal";
import { SegmentedControl } from "@/components/smoothui/segmented-control";
import {
  AiDiffDrawer,
  type PendingDistillationProposal,
} from "@/components/workbench/ai-diff-drawer";
import { AiKeyDrawer } from "@/components/workbench/ai-key-drawer";
import { ComponentsGallery } from "@/components/workbench/components-gallery";
import { InspirationInspectorDrawer } from "@/components/workbench/inspiration-inspector-drawer";
import {
  type GalleryViewMode,
  InspirationWorkspace,
} from "@/components/workbench/inspiration-workspace";
import { PairingCardModal } from "@/components/workbench/pairing-card-modal";
import { SettingsView } from "@/components/workbench/settings-view";
import { type ActiveRoute, WorkbenchSidebar } from "@/components/workbench/sidebar";
import { type TasteCorpusScope, TasteWorkbench } from "@/components/workbench/taste-workbench";
import {
  type DemoUndoToastState,
  type DimensionCaptureToastState,
  type StatusToastItem,
  ToastCenter,
} from "@/components/workbench/toast-center";
import {
  type CaptureScope,
  DEFAULT_PERSONAL_TASTE_SLUG,
  extractClipboardImageFiles,
  extractDroppedImageFiles,
  isDemoBoard,
  resolveImportTarget,
  STARTER_DEMO_BOARD_SLUG,
  shouldIgnoreGlobalPasteEvent,
} from "@/lib/capture-routing";
import {
  attachDeepLinkLifecycle,
  requestAndCopyPairingCode,
  resolveDeepLinkNavigation,
} from "@/lib/deep-link-controller";
import { getHostBridge, hasHostBridge } from "@/lib/host-bridge";
import {
  type BoundAiKeyDraft,
  type BoundAiKeyDraftMap,
  type BoundTasteDetail,
  computeConfirmedEndpointOrigin,
  createWorkspaceRefreshTracker,
  isInboxInspiration,
  isSameVaultSession,
  resolveActiveTasteForSession,
  resolveBoundAiKeyDraft,
} from "@/lib/taste-helpers";
import { fileToBase64, oklchToDisplayHex, slugifyBoardName } from "@/lib/utils";
import { classifyVaultEvent } from "@/lib/vault-events";

type Theme = "light" | "dark";

const THEME_OPTIONS = [
  { value: "light" as const, label: "浅色" },
  { value: "dark" as const, label: "深色" },
];

const AI_PROVIDER_IDS_LIST: readonly AiProviderId[] = ["openai-compatible", "gemini"];

function readInitialTheme(): Theme {
  if (typeof document === "undefined") {
    return "light";
  }
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function App() {
  const bridgeAvailable = hasHostBridge();
  const [route, setRoute] = useState<ActiveRoute>({
    view: "inspirations",
    scope: { kind: "all" },
  });
  const [theme, setTheme] = useState<Theme>(readInitialTheme);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [startupState, setStartupState] = useState<VaultStartupState | null>(null);
  const [vaultStatus, setVaultStatus] = useState<VaultStatus | null>(null);

  const [boards, setBoards] = useState<BoardEntity[]>([]);
  const [allInspirations, setAllInspirations] = useState<InspirationMeta[]>([]);
  const [tastes, setTastes] = useState<TasteManifest[]>([]);
  const [activeTasteSlug, setActiveTasteSlug] = useState<string>("");
  const [activeTasteRecord, setActiveTasteRecord] = useState<BoundTasteDetail | null>(null);
  const [loadingActiveTaste, setLoadingActiveTaste] = useState(false);
  const [components, setComponents] = useState<ComponentMeta[]>([]);
  const [selectedComponentSlug, setSelectedComponentSlug] = useState<string>("");
  const [selectedComponentDetail, setSelectedComponentDetail] = useState<ComponentDetail | null>(
    null,
  );

  // Inspiration workspace filters & view mode
  const [galleryViewMode, setGalleryViewMode] = useState<GalleryViewMode>("grid");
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
  const [loadingGallery, setLoadingGallery] = useState(false);

  // Taste corpus scope
  const [tasteCorpusScope, setTasteCorpusScope] = useState<TasteCorpusScope>("all-personal");
  const [tasteCorpusBoardSlug, setTasteCorpusBoardSlug] = useState<string | null>(null);

  // Modals & Drawers
  const [quickLookOpen, setQuickLookOpen] = useState(false);
  const [quickLookIndex, setQuickLookIndex] = useState(0);
  const [inspectorId, setInspectorId] = useState<string | null>(null);
  const [pairingModalOpen, setPairingModalOpen] = useState(false);
  const [keyDrawerOpen, setKeyDrawerOpen] = useState(false);
  const [keyDrawerReason, setKeyDrawerReason] = useState<string | null>(null);
  const [diffDrawerOpen, setDiffDrawerOpen] = useState(false);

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

  // Toasts & drag overlay
  const [dimensionToast, setDimensionToast] = useState<DimensionCaptureToastState | null>(null);
  const [undoDemoToast, setUndoDemoToast] = useState<DemoUndoToastState | null>(null);
  const [statusToasts, setStatusToasts] = useState<StatusToastItem[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [globalDragOver, setGlobalDragOver] = useState(false);
  const [workspaceReady, setWorkspaceReady] = useState(false);

  const pendingAiRetryRef = useRef<(() => Promise<void>) | null>(null);
  const sessionRef = useRef<VaultSessionRef | null>(null);
  const activeTasteSlugRef = useRef<string>("");
  const refreshTrackerRef = useRef(createWorkspaceRefreshTracker());
  const toastSeqRef = useRef(0);

  const currentSession: VaultSessionRef | null = useMemo(() => {
    if (!vaultStatus?.isOpen || !vaultStatus.vaultInstanceKey) {
      return null;
    }
    return {
      vaultInstanceKey: vaultStatus.vaultInstanceKey,
      vaultEpoch: vaultStatus.vaultEpoch,
    };
  }, [vaultStatus]);

  useEffect(() => {
    sessionRef.current = currentSession;
  }, [currentSession]);

  useEffect(() => {
    activeTasteSlugRef.current = activeTasteSlug;
  }, [activeTasteSlug]);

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
    ) => {
      const id = `toast-${++toastSeqRef.current}`;
      setStatusToasts((prev) => [
        ...prev.slice(-3),
        {
          id,
          tone,
          title,
          subtitle,
          actionLabel: action?.label,
          onAction: action?.onAction,
        },
      ]);
    },
    [],
  );

  const dismissStatusToast = useCallback((id: string) => {
    setStatusToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Theme sync
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    try {
      window.localStorage.setItem("bower-theme", theme);
    } catch {
      // Ignore storage failures.
    }
  }, [theme]);

  useEffect(() => {
    if (route.view !== "settings") {
      setKeyDrafts({ "openai-compatible": null, gemini: null });
    }
  }, [route.view]);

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

  useEffect(() => {
    const handleThemeChange = (event: Event) => {
      const detail = (event as CustomEvent<Theme>).detail;
      if (detail === "light" || detail === "dark") {
        setTheme(detail);
      }
    };
    window.addEventListener("bower-theme-change", handleThemeChange);
    return () => window.removeEventListener("bower-theme-change", handleThemeChange);
  }, []);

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

  const resetWorkspaceForTransition = useCallback(() => {
    refreshTrackerRef.current.beginTransition();
    activeTasteSlugRef.current = "";
    setWorkspaceReady(false);
    setBoards([]);
    setAllInspirations([]);
    setTastes([]);
    setComponents([]);
    setActiveTasteSlug("");
    setActiveTasteRecord(null);
    setLoadingActiveTaste(false);
    setSelectedComponentSlug("");
    setSelectedComponentDetail(null);
    setPendingDistillation(null);
    setDiffDrawerOpen(false);
    setInspectorId(null);
    setFilteredIdsBySearch(null);
    setColorMatches(new Map());
    setKeyDrafts({ "openai-compatible": null, gemini: null });
  }, []);

  const refreshWorkspaceData = useCallback(async () => {
    if (!hasHostBridge()) return;
    const bridge = getHostBridge();
    const batchId = refreshTrackerRef.current.beginBatch();
    setWorkspaceReady(false);
    setLoadingGallery(true);
    try {
      const [status, boardList, inspList, tasteList, compList, settings, extStatus, jobs] =
        await Promise.all([
          bridge.vault.getStatus(),
          bridge.boards.list(),
          bridge.inspirations.list({ includeDemo: true, limit: 500 }),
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

      sessionRef.current = batchSession;
      activeTasteSlugRef.current = nextTasteSlug;
      setVaultStatus(status);
      setStartupState((prev) => (status.isOpen ? { status: "ready", vault: status } : prev));
      setBoards(boardList);
      setAllInspirations(inspList);
      setTastes(tasteList);
      setComponents(compList);
      setAiSettings(settings);
      setExtensionStatus(extStatus);

      const jobMap: Record<string, AiJobRecord> = {};
      for (const job of jobs) {
        jobMap[job.jobId] = job;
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
    } catch (error) {
      if (refreshTrackerRef.current.getSnapshot().batchId === batchId) {
        setWorkspaceReady(false);
      }
      pushStatusToast("error", "同步 Vault 数据失败", describeError(error));
    } finally {
      if (refreshTrackerRef.current.getSnapshot().batchId === batchId) {
        setLoadingGallery(false);
      }
    }
  }, [pushStatusToast, refreshKeyStatuses]);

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
        await refreshWorkspaceData();
      } else {
        resetWorkspaceForTransition();
        sessionRef.current = null;
        setVaultStatus(null);
      }
    } catch (error) {
      pushStatusToast("error", "初始化桌面桥接失败", describeError(error));
    }
  }, [pushStatusToast, refreshWorkspaceData, resetWorkspaceForTransition]);

  useEffect(() => {
    void loadVaultSnapshot();
  }, [loadVaultSnapshot]);

  // Keep activeTasteDetail loaded with strict (session, slug, instanceUid) provenance
  const activeTasteVersion = activeTasteManifest?.version ?? 0;
  const activeTasteInstanceUid = activeTasteManifest?.instanceUid ?? null;
  useEffect(() => {
    if (!hasHostBridge() || !currentSession || !activeTasteSlug || activeTasteVersion < 0) {
      setActiveTasteRecord(null);
      setLoadingActiveTaste(false);
      return;
    }
    const requestSession = currentSession;
    let cancelled = false;
    setActiveTasteRecord(null);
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

  // Keep selectedComponentDetail loaded whenever selectedComponentSlug or its version updates
  const selectedComponentVersion =
    components.find((c) => c.slug === selectedComponentSlug)?.version ?? 0;
  useEffect(() => {
    if (!hasHostBridge() || !selectedComponentSlug || selectedComponentVersion < 0) {
      setSelectedComponentDetail(null);
      return;
    }
    let cancelled = false;
    void getHostBridge()
      .components.get(selectedComponentSlug)
      .then((detail) => {
        if (!cancelled) {
          setSelectedComponentDetail(detail);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSelectedComponentDetail(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedComponentSlug, selectedComponentVersion]);

  // FTS5 search + OKLCH color similarity query sync
  useEffect(() => {
    if (!hasHostBridge() || !vaultStatus?.isOpen) {
      return;
    }
    const bridge = getHostBridge();
    const trimmedQuery = searchQuery.trim();
    const boardSlug =
      route.view === "inspirations" && route.scope.kind === "board" ? route.scope.slug : undefined;

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        if (trimmedQuery) {
          const matched = await bridge.inspirations.search({
            query: trimmedQuery,
            boardSlug,
            limit: 200,
          });
          if (!cancelled) {
            setFilteredIdsBySearch(new Set(matched.map((item) => item.id)));
          }
        } else if (!cancelled) {
          setFilteredIdsBySearch(null);
        }

        if (activeColorFilter) {
          const matches = await bridge.inspirations.filterByColor({
            targetOklch: activeColorFilter.targetOklch,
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
          }
        } else if (!cancelled) {
          setColorMatches(new Map());
        }
      } catch (error) {
        if (!cancelled) {
          pushStatusToast("error", "筛选查询失败", describeError(error));
        }
      }
    }, 90);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    activeColorFilter,
    dimensionFilter,
    pushStatusToast,
    route,
    searchQuery,
    vaultStatus?.isOpen,
  ]);

  // Deep Link N1 Lifecycle: subscribe onDeepLink BEFORE calling signalDeepLinkReady()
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
          setRoute({ view: "taste" });
          if (action.slug) {
            setActiveTasteSlug(action.slug);
          }
          break;
        case "view-components":
          setRoute({ view: "components" });
          if (action.slug) {
            setSelectedComponentSlug(action.slug);
          }
          break;
        case "view-settings":
          setRoute({ view: "settings" });
          break;
        case "view-board":
          setRoute({ view: "inspirations", scope: { kind: "board", slug: action.slug } });
          break;
        case "view-inspiration":
          setRoute({ view: "inspirations", scope: { kind: "all" } });
          if (action.id) {
            setInspectorId(action.id);
          }
          break;
        case "view-inbox-or-all":
          setRoute({
            view: "inspirations",
            scope: action.boardSlug ? { kind: "board", slug: action.boardSlug } : { kind: "all" },
          });
          if (action.query !== undefined) {
            setSearchQuery(action.query);
          }
          break;
      }
    });
  }, []);

  // Vault Event Subscription (Epoch-guarded)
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
        resetWorkspaceForTransition();
        sessionRef.current = {
          vaultInstanceKey: classified.event.vaultInstanceKey,
          vaultEpoch: classified.event.vaultEpoch,
        };
        void refreshWorkspaceData();
        return;
      }

      if (classified.category === "vault-closed") {
        resetWorkspaceForTransition();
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
        void refreshWorkspaceData();
        if (classified.event.kind === "clip:deduped") {
          pushStatusToast("info", "剪藏内容已存在，已自动去重", "保留现有灵感记录，未重复入库");
        } else {
          pushStatusToast("success", "已通过浏览器扩展同步新剪藏", "已即时加入 Inbox");
        }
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
            void refreshWorkspaceData();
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
            pushStatusToast("success", "✓ AI 审美蒸馏已完成", "点击查看变更提案并勾选采纳", {
              label: "查看 Diff 提案",
              onAction: () => {
                setRoute({ view: "taste" });
                setActiveTasteSlug(job.targetIdOrSlug);
                setDiffDrawerOpen(true);
              },
            });
          } else if (job.status === "failed") {
            pushStatusToast("error", "AI 审美蒸馏失败", job.errorMessage);
          }
        }
        return;
      }

      // Generic entity mutation events -> silent refresh
      void refreshWorkspaceData();
    });
  }, [loadVaultSnapshot, pushStatusToast, refreshWorkspaceData, resetWorkspaceForTransition]);

  // Derived scope items & counts
  const activeCaptureScope: CaptureScope = useMemo(() => {
    if (route.view === "inspirations") {
      return route.scope;
    }
    return { kind: "inbox" };
  }, [route]);

  const inboxCount = useMemo(
    () => allInspirations.filter((item) => isInboxInspiration(item)).length,
    [allInspirations],
  );

  const boardCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of allInspirations) {
      for (const slug of item.boardSlugs) {
        map.set(slug, (map.get(slug) ?? 0) + 1);
      }
    }
    return map;
  }, [allInspirations]);

  const hasDemoBoard = useMemo(() => boards.some((b) => isDemoBoard(b)), [boards]);
  const hasAnyPersonalItems = useMemo(
    () => allInspirations.some((item) => item.isDemo !== true),
    [allInspirations],
  );

  const displayedInspirations = useMemo(() => {
    const scope = route.view === "inspirations" ? route.scope : { kind: "all" as const };
    let list = allInspirations.filter((item) => {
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
    allInspirations,
    colorMatches,
    dimensionFilter,
    filteredIdsBySearch,
    route,
  ]);

  // Context-Aware Import Pipeline (Single & Batch)
  const importFiles = useCallback(
    async (files: File[], captureSource: "manual" | "paste" | "drop") => {
      if (!hasHostBridge() || !vaultStatus?.isOpen || files.length === 0) {
        return;
      }
      const bridge = getHostBridge();
      const target = resolveImportTarget(activeCaptureScope, boards);

      const importedIds: string[] = [];
      for (const file of files) {
        try {
          const bytesBase64 = await fileToBase64(file);
          const cleanName = file.name?.trim() || `clipboard-${Date.now()}.png`;
          const baseTitle = cleanName.replace(/\.[^.]+$/, "").trim() || "灵感截图";
          const res = await bridge.inspirations.importImage({
            bytesBase64,
            fileName: cleanName,
            title: baseTitle,
            captureSource,
            boardSlugs: target.boardSlugs,
          });
          importedIds.push(res.inspiration.id);
        } catch (error) {
          pushStatusToast("error", `导入失败: ${file.name || "截图"}`, describeError(error));
        }
      }

      if (importedIds.length === 0) {
        return;
      }

      await refreshWorkspaceData();

      const message =
        importedIds.length === 1
          ? target.toastMessage
          : `已导入 ${importedIds.length} 张素材 · ${target.toastMessage}`;

      setDimensionToast({
        id: `dim-toast-${++toastSeqRef.current}`,
        inspirationIds: importedIds,
        selectedDimensions: [],
        message,
        actionKind: target.actionKind,
        resetNonce: 0,
      });
    },
    [activeCaptureScope, boards, pushStatusToast, refreshWorkspaceData, vaultStatus?.isOpen],
  );

  // Global Paste Handler (with input/textarea/contenteditable + text clipboard guard)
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
        const dropped = extractDroppedImageFiles(event.dataTransfer.files);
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
        await getHostBridge().inspirations.batchUpdateDimensions({
          session: currentSession,
          inspirationIds: dimensionToast.inspirationIds,
          dimensions: nextDims,
          mode: "set",
        });
        await refreshWorkspaceData();
      } catch (error) {
        pushStatusToast("error", "批量标记维度失败", describeError(error));
      } finally {
        setDimensionToast((prev) => (prev ? { ...prev, busy: false } : null));
      }
    },
    [currentSession, dimensionToast, pushStatusToast, refreshWorkspaceData],
  );

  const handleMoveToastItemsToInbox = useCallback(
    async (inspirationIds: string[]) => {
      if (!hasHostBridge() || inspirationIds.length === 0) return;
      const bridge = getHostBridge();
      setDimensionToast((prev) => (prev ? { ...prev, busy: true } : null));
      try {
        await Promise.all(
          inspirationIds.map((id) => bridge.inspirations.update({ id, boardSlugs: [] })),
        );
        setDimensionToast(null);
        await refreshWorkspaceData();
        pushStatusToast("success", "已移至 Inbox");
      } catch (error) {
        pushStatusToast("error", "移至 Inbox 失败", describeError(error));
        setDimensionToast((prev) => (prev ? { ...prev, busy: false } : null));
      }
    },
    [pushStatusToast, refreshWorkspaceData],
  );

  const handleGoToInboxTaste = useCallback(() => {
    setDimensionToast(null);
    const personal =
      tastes.find((t) => t.slug === DEFAULT_PERSONAL_TASTE_SLUG) ?? tastes.find((t) => !t.isDemo);
    if (personal) {
      setActiveTasteSlug(personal.slug);
    }
    setRoute({ view: "inspirations", scope: { kind: "inbox" } });
  }, [tastes]);

  // Clear / Restore Demo Board
  const handleClearDemoBoard = useCallback(async () => {
    if (!hasHostBridge() || !currentSession) return;
    setBusyAction("clear-demo");
    try {
      const result = await getHostBridge().vault.clearDemoBoard({ session: currentSession });
      setRoute({ view: "inspirations", scope: { kind: "inbox" } });
      await refreshWorkspaceData();
      setUndoDemoToast({
        id: `undo-demo-${++toastSeqRef.current}`,
        message: `已清除《演练板》（${result.removedInspirationIds.length} 张示范灵感）`,
        vaultInstanceKey: result.vaultInstanceKey,
        vaultEpoch: result.vaultEpoch,
        clearGeneration: result.clearGeneration,
      });
    } catch (error) {
      pushStatusToast("error", "清除演练板失败", describeError(error));
    } finally {
      setBusyAction(null);
    }
  }, [currentSession, pushStatusToast, refreshWorkspaceData]);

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
        await refreshWorkspaceData();
        if (res.restored) {
          setRoute({
            view: "inspirations",
            scope: { kind: "board", slug: STARTER_DEMO_BOARD_SLUG },
          });
          pushStatusToast("success", "已重新载入《演练板》");
        } else {
          pushStatusToast("info", "目标示范位已被个人数据占用，跳过恢复");
        }
      } catch (error) {
        pushStatusToast("error", "恢复演练板失败", describeError(error));
        setUndoDemoToast(null);
      } finally {
        setBusyAction(null);
      }
    },
    [currentSession, pushStatusToast, refreshWorkspaceData],
  );

  // Boards CRUD
  const handleCreateBoard = useCallback(
    async (name: string) => {
      if (!hasHostBridge()) return;
      const existing = new Set(boards.map((b) => b.slug));
      const slug = slugifyBoardName(name, existing);
      const created = await getHostBridge().boards.upsert({ slug, name });
      await refreshWorkspaceData();
      setRoute({ view: "inspirations", scope: { kind: "board", slug: created.slug } });
    },
    [boards, refreshWorkspaceData],
  );

  const handleRenameBoard = useCallback(
    async (slug: string, name: string) => {
      if (!hasHostBridge()) return;
      await getHostBridge().boards.upsert({ slug, name });
      await refreshWorkspaceData();
    },
    [refreshWorkspaceData],
  );

  const handleDeleteBoard = useCallback(
    async (slug: string) => {
      if (!hasHostBridge()) return;
      await getHostBridge().boards.delete(slug);
      if (
        route.view === "inspirations" &&
        route.scope.kind === "board" &&
        route.scope.slug === slug
      ) {
        setRoute({ view: "inspirations", scope: { kind: "all" } });
      }
      await refreshWorkspaceData();
    },
    [refreshWorkspaceData, route],
  );

  // Inspiration mutations
  const handleUpdateInspiration = useCallback(
    async (input: UpdateInspirationInput) => {
      if (!hasHostBridge()) return;
      await getHostBridge().inspirations.update(input);
      await refreshWorkspaceData();
    },
    [refreshWorkspaceData],
  );

  const handleDeleteInspiration = useCallback(
    async (id: string) => {
      if (!hasHostBridge()) return;
      await getHostBridge().inspirations.delete({ id });
      if (inspectorId === id) {
        setInspectorId(null);
      }
      await refreshWorkspaceData();
      pushStatusToast("info", "已删除灵感");
    },
    [inspectorId, pushStatusToast, refreshWorkspaceData],
  );

  // Taste mutations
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
      try {
        const saved = await getHostBridge().tastes.upsert(input);
        if (isSameVaultSession(sessionRef.current, input.session)) {
          setActiveTasteRecord({
            session: input.session,
            slug: saved.manifest.slug,
            instanceUid: saved.manifest.instanceUid ?? null,
            detail: saved,
          });
        }
        await refreshWorkspaceData();
      } catch (error) {
        await refreshWorkspaceData().catch(() => undefined);
        throw error;
      }
    },
    [refreshWorkspaceData],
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
      }
      setPendingDistillation(null);
      await refreshWorkspaceData();
      pushStatusToast("success", "已采纳 AI 审美提案并写入 DESIGN.md");
    },
    [pushStatusToast, refreshWorkspaceData],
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
    async (item: InspirationMeta) => {
      if (!hasHostBridge() || !currentSession || item.isDemo) return;
      await runWithKeyCheck("执行单图视觉解析需要先配置本地 AI Provider 密钥。", async () => {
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

      await runWithKeyCheck("开启 AI 深度蒸馏需要先配置本地 AI Provider 密钥。", async () => {
        const job = await getHostBridge().ai.startTasteDistillation({
          session: currentSession,
          tasteSlug: taste.manifest.slug,
          inspirationIds: ids,
        });
        setAiJobsById((prev) => ({ ...prev, [job.jobId]: job }));
        void refreshWorkspaceData();
        pushStatusToast("info", "AI 审美蒸馏已在后台运行", "可继续切换浏览，完成后顶部会通知");
      });
    },
    [currentSession, pushStatusToast, refreshWorkspaceData, runWithKeyCheck],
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
      pushStatusToast("success", "AI 配置已保存至系统钥匙串");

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

  // Settings Key & Bridge handlers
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
      pushStatusToast("success", `${provider} API Key 已写入系统钥匙串`);
    } catch (error) {
      pushStatusToast("error", "保存 API Key 失败", describeError(error));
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
      pushStatusToast("info", `已清除 ${provider} API Key`);
    } catch (error) {
      pushStatusToast("error", "清除 API Key 失败", describeError(error));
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
      resetWorkspaceForTransition();
      sessionRef.current = {
        vaultInstanceKey: next.vaultInstanceKey,
        vaultEpoch: next.vaultEpoch,
      };
      setVaultStatus(next);
      setStartupState({ status: "ready", vault: next });
      await refreshWorkspaceData();
    } catch (error) {
      pushStatusToast("error", "重连 Vault 失败", describeError(error));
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
        resetWorkspaceForTransition();
        sessionRef.current = {
          vaultInstanceKey: next.vaultInstanceKey,
          vaultEpoch: next.vaultEpoch,
        };
        setVaultStatus(next);
        setStartupState({ status: "ready", vault: next });
        await refreshWorkspaceData();
      }
    } catch (error) {
      pushStatusToast("error", "打开 Vault 失败", describeError(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRebuildIndex = useCallback(async () => {
    if (!hasHostBridge()) return;
    setBusyAction("rebuild");
    try {
      await getHostBridge().vault.rebuildIndex();
      await refreshWorkspaceData();
      pushStatusToast("success", "FTS5 索引重建完成");
    } catch (error) {
      pushStatusToast("error", "重建索引失败", describeError(error));
    } finally {
      setBusyAction(null);
    }
  }, [pushStatusToast, refreshWorkspaceData]);

  // QuickLook & Inspector bindings
  const getThumbUrl = useCallback(
    (sha256: string) => (hasHostBridge() ? getHostBridge().media.getThumbUrl(sha256) : ""),
    [],
  );
  const getBlobUrl = useCallback(
    (sha256: string) => (hasHostBridge() ? getHostBridge().media.getBlobUrl(sha256) : ""),
    [],
  );

  const quickLookItems: QuickLookItem[] = useMemo(
    () =>
      displayedInspirations.map((item) => ({
        id: item.id,
        title: item.title,
        imageUrl: getBlobUrl(item.blobSha256),
        boardName:
          item.boardSlugs.length > 0
            ? (boards.find((b) => b.slug === item.boardSlugs[0])?.name ?? item.boardSlugs[0])
            : "Inbox",
        summary: item.aiAnalysis?.summary ?? item.notes,
        tags: item.tags,
        colors: item.paletteOklch.map((o) => oklchToDisplayHex(o)),
        sourceUrl: item.sourcePageUrl ?? item.sourceImageUrl ?? null,
      })),
    [boards, displayedInspirations, getBlobUrl],
  );

  const inspectorItem = useMemo(
    () => (inspectorId ? (allInspirations.find((item) => item.id === inspectorId) ?? null) : null),
    [allInspirations, inspectorId],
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

  const paletteNavItems = useMemo<CommandPaletteNavItem[]>(
    () => [
      {
        id: "nav-all",
        title: "全部灵感",
        href: "/inspirations",
        keywords: "all inspirations gallery",
        icon: <Sparkles className="size-4 text-primary" />,
      },
      {
        id: "nav-taste",
        title: "Taste 工作台",
        href: "/taste",
        keywords: "taste design.md oklch tokens",
        icon: <Palette className="size-4 text-primary" />,
      },
      {
        id: "nav-components",
        title: "示例组件",
        href: "/components",
        keywords: "components live specimens",
        icon: <Boxes className="size-4 text-primary" />,
      },
      {
        id: "nav-settings",
        title: "设置",
        href: "/settings",
        keywords: "settings extension bridge api key",
        icon: <SettingsIcon className="size-4 text-primary" />,
      },
    ],
    [],
  );

  const headerTitle =
    route.view === "taste"
      ? "Taste 工作台"
      : route.view === "components"
        ? "示例组件"
        : route.view === "settings"
          ? "设置"
          : "灵感主工作台";

  return (
    <div className="relative flex min-h-screen bg-background text-foreground">
      {/* Global Drag & Drop Halo */}
      {globalDragOver && (
        <div className="pointer-events-none fixed inset-3 z-50 flex items-center justify-center rounded-3xl border-2 border-dashed border-primary bg-primary/8 backdrop-blur-[2px]">
          <div className="rounded-2xl border border-primary/30 bg-card px-6 py-4 text-center shadow-2xl">
            <div className="text-[15px] font-semibold">松开即刻收集至当前视图</div>
            <p className="mt-1 text-[12px] text-muted-foreground">
              {route.view === "inspirations" &&
              route.scope.kind === "board" &&
              !isDemoBoard(
                boards.find(
                  (b) => b.slug === (route.scope.kind === "board" ? route.scope.slug : ""),
                ),
              )
                ? "将直接存入当前 Board"
                : "将自动存入 Inbox（演练板内粘贴/拖入自动转落 Inbox）"}
            </p>
          </div>
        </div>
      )}

      <WorkbenchSidebar
        route={route}
        onSelectRoute={setRoute}
        boards={boards}
        allCount={allInspirations.length}
        inboxCount={inboxCount}
        boardCounts={boardCounts}
        counts={vaultStatus?.counts}
        onCreateBoard={handleCreateBoard}
        onRenameBoard={handleRenameBoard}
        onDeleteBoard={handleDeleteBoard}
        onClearDemoBoard={handleClearDemoBoard}
        clearingDemo={busyAction === "clear-demo"}
        platformCaption={
          appInfo ? `${appInfo.platform} · Electron ${appInfo.electronVersion}` : undefined
        }
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center gap-3 border-b border-border bg-surface/75 px-5 py-3.5 backdrop-blur-md md:px-7">
          <div className="flex items-center gap-2.5 md:hidden">
            <div className="smooth-button-primary flex size-8 items-center justify-center rounded-lg">
              <Layers className="size-4" />
            </div>
            <span className="text-sm font-semibold">Bower</span>
          </div>

          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[16px] font-semibold tracking-tight">{headerTitle}</h1>
            <p className="truncate text-[11.5px] text-muted-foreground">
              Ctrl+V / 拖拽零阻断入库 · 1 图即亮 OKLCH Taste · DESIGN.md 单向派生
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="hidden cursor-pointer items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-[11.5px] text-muted-foreground transition-colors hover:text-foreground sm:inline-flex"
            >
              <span>命令面板</span>
              <kbd className="rounded border border-border bg-surface px-1 py-0.5 font-mono text-[10px]">
                Ctrl K
              </kbd>
            </button>
            <SegmentedControl
              options={THEME_OPTIONS}
              value={theme}
              onValueChange={setTheme}
              size="sm"
              ariaLabel="颜色外观"
            />
          </div>
        </header>

        {/* Compact responsive navigation bar for narrow viewports */}
        <nav
          aria-label="移动端快捷导航"
          className="flex items-center gap-1.5 overflow-x-auto border-b border-border bg-surface/60 px-4 py-2 md:hidden"
        >
          {[
            {
              key: "all",
              label: "全部灵感",
              active: route.view === "inspirations" && route.scope.kind === "all",
              onClick: () => setRoute({ view: "inspirations", scope: { kind: "all" } }),
            },
            {
              key: "inbox",
              label: "Inbox",
              active: route.view === "inspirations" && route.scope.kind === "inbox",
              onClick: () => setRoute({ view: "inspirations", scope: { kind: "inbox" } }),
            },
            {
              key: "taste",
              label: "Taste",
              active: route.view === "taste",
              onClick: () => setRoute({ view: "taste" }),
            },
            {
              key: "components",
              label: "示例组件",
              active: route.view === "components",
              onClick: () => setRoute({ view: "components" }),
            },
            {
              key: "settings",
              label: "设置",
              active: route.view === "settings",
              onClick: () => setRoute({ view: "settings" }),
            },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={tab.onClick}
              className={`shrink-0 cursor-pointer rounded-lg px-2.5 py-1 text-[12px] font-medium transition-colors ${
                tab.active
                  ? "bg-card text-foreground shadow-xs ring-1 ring-border"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </nav>

        {!bridgeAvailable && (
          <div className="border-b border-warning/30 bg-warning/10 px-5 py-2 text-[12px] text-foreground md:px-7">
            预览模式：未检测到 Electron Preload 桥接，当前以静态壳展示。
          </div>
        )}

        <main className="flex-1 px-5 py-5 pb-24 md:px-7 md:py-6 md:pb-24">
          {bridgeAvailable && startupState?.status === "error" ? (
            <section
              aria-label="Vault recovery"
              className="smooth-card mx-auto max-w-2xl rounded-2xl p-6"
            >
              <div className="flex items-start gap-3">
                <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-destructive/30 bg-destructive/10 text-destructive">
                  <AlertTriangle className="size-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-[15px] font-semibold">需要恢复 Vault 连接</h2>
                    <span className="rounded-full border border-destructive/30 bg-destructive/10 px-2.5 py-0.5 font-mono text-[11px] font-medium text-destructive">
                      {startupState.code}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted-foreground">
                    {startupState.message}
                  </p>
                </div>
              </div>

              <div className="mt-4 rounded-xl border border-border bg-surface p-3.5 text-[12px]">
                <div className="text-muted-foreground">受影响的 Vault 目录</div>
                <div className="mt-1 break-all font-mono text-[11.5px] text-foreground">
                  {startupState.vaultDir || "—"}
                </div>
              </div>

              <div className="mt-5 flex flex-wrap items-center gap-3">
                {startupState.vaultDir && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleRetryStartupVault()}
                    className="smooth-button-primary inline-flex cursor-pointer items-center gap-2 rounded-lg px-4 py-2 text-[12.5px] font-medium disabled:opacity-50"
                  >
                    <RefreshCw className="size-3.5" />
                    重试打开当前库
                  </button>
                )}
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleOpenVault()}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-[12.5px] font-medium hover:bg-muted disabled:opacity-50"
                >
                  <FolderOpen className="size-3.5" />
                  选择其他安全库…
                </button>
              </div>
            </section>
          ) : null}

          {(!bridgeAvailable || startupState?.status !== "error") &&
            route.view === "inspirations" && (
              <InspirationWorkspace
                scope={route.scope}
                boards={boards}
                items={displayedInspirations}
                colorMatches={colorMatches}
                loading={loadingGallery}
                viewMode={galleryViewMode}
                onViewModeChange={setGalleryViewMode}
                searchQuery={searchQuery}
                onSearchQueryChange={setSearchQuery}
                dimensionFilter={dimensionFilter}
                onDimensionFilterChange={setDimensionFilter}
                activeColorFilter={activeColorFilter}
                onSelectColorFilter={(targetOklch, label) =>
                  setActiveColorFilter({
                    targetOklch,
                    label,
                    swatchHex: oklchToDisplayHex(targetOklch),
                  })
                }
                onClearAllFilters={() => {
                  setSearchQuery("");
                  setDimensionFilter(null);
                  setActiveColorFilter(null);
                }}
                getThumbUrl={getThumbUrl}
                onOpenQuickLook={(item) => {
                  const idx = displayedInspirations.findIndex((x) => x.id === item.id);
                  setQuickLookIndex(Math.max(idx, 0));
                  setQuickLookOpen(true);
                }}
                onOpenInspector={(item) => setInspectorId(item.id)}
                onImportFiles={(files) => void importFiles(files, "manual")}
                onClearDemoBoard={() => void handleClearDemoBoard()}
                onRestoreDemoBoard={() => void handleRestoreDemoBoard()}
                hasDemoBoard={hasDemoBoard}
                hasAnyPersonalItems={hasAnyPersonalItems}
                busyAction={busyAction}
              />
            )}

          {(!bridgeAvailable || startupState?.status !== "error") && route.view === "taste" && (
            <TasteWorkbench
              tastes={tastes}
              activeTaste={activeTasteDetail}
              activeTasteSession={resolvedTasteRecord?.session ?? null}
              isLoadingTaste={loadingActiveTaste}
              workspaceReady={
                workspaceReady && refreshTrackerRef.current.isReadyFor(currentSession)
              }
              activeTasteSlug={activeTasteSlug}
              onSelectTasteSlug={setActiveTasteSlug}
              boards={boards}
              allInspirations={allInspirations}
              activeBoardSlug={tasteCorpusBoardSlug}
              corpusScope={tasteCorpusScope}
              onCorpusScopeChange={setTasteCorpusScope}
              onSelectCorpusBoardSlug={setTasteCorpusBoardSlug}
              session={currentSession}
              getThumbUrl={getThumbUrl}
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
            />
          )}

          {(!bridgeAvailable || startupState?.status !== "error") &&
            route.view === "components" && (
              <ComponentsGallery
                tastes={tastes}
                activeTaste={activeTasteDetail}
                activeTasteSlug={activeTasteSlug}
                onSelectTasteSlug={setActiveTasteSlug}
                components={components}
                selectedComponent={selectedComponentDetail}
                onSelectComponentSlug={setSelectedComponentSlug}
                onShowStatusToast={(tone, title, subtitle) =>
                  pushStatusToast(tone, title, subtitle)
                }
              />
            )}

          {(!bridgeAvailable || startupState?.status !== "error") && route.view === "settings" && (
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
                  pushStatusToast("success", `扩展桥接端口已更新为 ${port}`);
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
                }
              }}
              onOpenPairingModal={() => setPairingModalOpen(true)}
              onOpenVault={handleOpenVault}
              onRebuildIndex={handleRebuildIndex}
              onRestoreDemoBoard={() => handleRestoreDemoBoard()}
              busyAction={busyAction}
            />
          )}
        </main>
      </div>

      {/* QuickLookModal with N4 controlled openExternal */}
      <QuickLookModal
        open={quickLookOpen}
        items={quickLookItems}
        currentIndex={quickLookIndex}
        onClose={() => setQuickLookOpen(false)}
        onIndexChange={setQuickLookIndex}
        language="zh-CN"
        onOpenInspector={(item) => setInspectorId(item.id)}
        onColorCopied={(hex) => pushStatusToast("success", `已复制色值 ${hex.toUpperCase()}`)}
        onPromptCopied={() => pushStatusToast("success", "已复制 AI 参考简报")}
        onOpenExternal={
          hasHostBridge() ? (url) => getHostBridge().app.openExternal(url) : undefined
        }
        onExternalError={(msg) => pushStatusToast("error", "打开来源链接失败", msg)}
      />

      {/* Inspiration Inspector Drawer */}
      <InspirationInspectorDrawer
        item={inspectorItem}
        boards={boards}
        activeJob={activeImageAnalysisJob}
        getThumbUrl={getThumbUrl}
        onClose={() => setInspectorId(null)}
        onOpenQuickLook={(item) => {
          const idx = displayedInspirations.findIndex((x) => x.id === item.id);
          setQuickLookIndex(Math.max(idx, 0));
          setQuickLookOpen(true);
        }}
        onUpdate={handleUpdateInspiration}
        onDelete={handleDeleteInspiration}
        onSelectColorFilter={(targetOklch, label) => {
          setInspectorId(null);
          setRoute({ view: "inspirations", scope: { kind: "all" } });
          setActiveColorFilter({
            targetOklch,
            label,
            swatchHex: oklchToDisplayHex(targetOklch),
          });
        }}
        onTriggerImageAnalysis={handleTriggerImageAnalysis}
        onExternalError={(msg) => pushStatusToast("error", "打开来源链接失败", msg)}
      />

      {/* On-Demand AI Key Configuration Drawer */}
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

      {/* Session-Cached AI Distillation Diff Proposal Drawer */}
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

      {/* Lightweight Extension Pairing Card (bower://pair) */}
      <PairingCardModal
        open={pairingModalOpen}
        onClose={() => setPairingModalOpen(false)}
        bridgeStatus={extensionStatus}
        onCopyPairingCode={async () => {
          if (!hasHostBridge()) {
            return { ok: false, error: "桌面宿主桥接不可用" };
          }
          return requestAndCopyPairingCode(getHostBridge());
        }}
      />

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        navItems={paletteNavItems}
        boards={boards.map((b) => ({ id: b.slug, name: b.name }))}
        inspirations={allInspirations.slice(0, 60).map((item) => ({
          id: item.id,
          title: item.title,
          imageUrl: getThumbUrl(item.blobSha256),
          tags: item.tags,
          colors: item.paletteOklch.slice(0, 4).map((o) => oklchToDisplayHex(o)),
        }))}
        theme={theme}
        language="zh-CN"
        onNavigate={(href) => {
          if (href.startsWith("/taste")) setRoute({ view: "taste" });
          else if (href.startsWith("/components")) setRoute({ view: "components" });
          else if (href.startsWith("/settings")) setRoute({ view: "settings" });
          else setRoute({ view: "inspirations", scope: { kind: "all" } });
        }}
        onFilterBoard={(slug) => setRoute({ view: "inspirations", scope: { kind: "board", slug } })}
        onSelectInspiration={(item) => setInspectorId(item.id)}
        onToggleTheme={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
        onRebuildIndex={() => void handleRebuildIndex()}
        onOpenExtensionInstaller={() => setPairingModalOpen(true)}
      />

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
      />
    </div>
  );
}
