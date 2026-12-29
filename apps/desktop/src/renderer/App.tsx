import {
  type AiJobRecord,
  type AiKeyStatus,
  type AiProviderId,
  type AiSettings,
  AiSettingsSchema,
  type AppInfo,
  type ApplyTasteAiProposalInput,
  type AuthSessionRemovalMatch,
  type BoardEntity,
  type BowerDeepLink,
  type CatalogStatus,
  type ColorFilteredInspirationItem,
  type ComponentDetail,
  type ComponentMeta,
  createAuthSessionRemovalMatch,
  type DimensionTag,
  doesSessionMatchRemoval,
  type ExtensionBridgeStatus,
  evaluateAuthStorageRemoval,
  formatMediaSessionKey,
  GEMINI_API_ORIGIN,
  getOfficialCopy,
  hasAuthSessionRemovalCriteria,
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
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { AlertTriangle, FolderOpen, RefreshCw } from "lucide-react";
import * as React from "react";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ExploreView } from "@/components/explore/ExploreView";
import type {
  FablePaletteAsset,
  FablePaletteCommand,
  FablePaletteEffect,
} from "@/components/fable/FableCommandPalette";
import { FableDnaPage } from "@/components/fable/FableDnaPage";
import { FableEffectsPage } from "@/components/fable/FableEffectsPage";
import { FableAccountPopover } from "@/components/fable/FableOverlays";
import { FableQuotaDialog } from "@/components/fable/FableQuotaDialog";
import { FableDesktopShell, type FablePage } from "@/components/fable/FableShell";
import { FableStudioPage } from "@/components/fable/FableStudioPage";
import { FableVault, type FableVaultRequest } from "@/components/fable/FableVault";
import { KIND, resolveFableKind } from "@/components/fable/fable-model";
import { readFableView, writeFableView } from "@/components/fable/fable-persistence";
import {
  rememberStudioSelection,
  restoreStudioSelection,
} from "@/components/fable/studio-selection";
import { EffectLabView } from "@/components/lab/EffectLabView";
import type { Submission } from "@/components/lab/publication-form";
import {
  isCurrentPublication,
  type PublicationContext,
  type PublicationSource,
} from "@/components/lab/publication-source";
import { AuthDialog, ZeroQuotaDialog } from "@/components/lab/QuotaDialogs";
import { BowerNextShell, type BowerNextView } from "@/components/shell";
import type { QuickLookItem } from "@/components/smoothui/quick-look-modal";
import { buildManualComponentDraftInput } from "@/components/studio/manual-draft";
import { Button, Drawer, PanelErrorBoundary } from "@/components/ui";
import { VaultView } from "@/components/vault/VaultView";
import type { PendingDistillationProposal } from "@/components/workbench/ai-diff-drawer";
import type { RibbonColorDot } from "@/components/workbench/living-taste-ribbon";
import { StudioAmbientLayer } from "@/components/workbench/studio-ambient-layer";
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
  type AuthActionResult,
  cancelGitHubSignIn,
  fetchAccountProfile,
  sendEmailOtp,
  signInWithGitHub,
  signInWithPassword,
  signOutAccount,
  signUpWithPassword,
  verifyEmailOtp,
} from "@/lib/auth-service";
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
  decisionStatus,
  listMyCommunityEffects,
  listMyModerationNotices,
  type ModerationNotice,
  PUBLISH_REJECT_MESSAGES,
  type PublishCommunityEffectResult,
  PublishRejectCode,
  submitCommunityEffect,
  type UpdateCommunityEffectResult,
  updateMyCommunityEffect,
} from "@/lib/community-publish";
import {
  attachDeepLinkLifecycle,
  requestAndCopyPairingCode,
  resolveDeepLinkNavigation,
} from "@/lib/deep-link-controller";
import { SEED_EFFECTS } from "@/lib/effect-registry";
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
  getBlobUrl as resolveBlobUrl,
  getThumbUrl as resolveThumbUrl,
  runSessionBoundImageImportBatch,
  syncHostTheme,
  type ThumbSize,
} from "@/lib/host-bridge-adapter";
import { resolveAnchoredQuickLookIndex } from "@/lib/media-layout";
import { useOverlayLayer } from "@/lib/overlay-stack";
import {
  type CopyRequestInput,
  createInitialQuotaState,
  createSingleFlightRunner,
  executeQuotaCopy,
  gateCopyRequest,
  getQuotaBalanceCopy,
  getQuotaCostCopy,
  normalizeSupabaseError,
  type PendingCopyAction,
  type QuotaCopyExecutionResult,
  type QuotaState,
  quotaStateFromProfile,
  SUPABASE_UNCONFIGURED_MESSAGE,
  type SupabaseRpcLike,
} from "@/lib/quota-state";
import {
  createRendererSupabaseClient,
  isSessionExpired,
  isSessionRevokedForClient,
  readStoredAuthSession,
  readUnmanagedClientSessionWithStatus,
  revokeStoredAuthSession,
  signOutLocalSessionIfSessionMatches,
} from "@/lib/supabase-client";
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
import { slugifyBoardName } from "@/lib/utils";
import { prepareVaultImportFiles } from "@/lib/vault-drop";
import { classifyVaultEvent } from "@/lib/vault-events";
import {
  buildVaultAccentSyncPayload,
  buildVaultStudioHandoff,
  computeVaultSidebarCounts,
  deriveVaultPreviewTokens,
  promoteChildrenAfterFolderDelete,
  resolveVaultTasteAccentHex,
  resolveVaultTasteSummary,
  type VaultSelection,
  type VaultTastePatch,
} from "@/lib/vault-workspace";

// P2-12: code-split secondary modals & drawers out of the initial critical path
const QuickLookModal = React.lazy(() =>
  import("@/components/smoothui/quick-look-modal").then((m) => ({ default: m.QuickLookModal })),
);
const PublishComponentDrawer = React.lazy(() =>
  import("@/components/lab/PublishComponentDrawer").then((m) => ({
    default: m.PublishComponentDrawer,
  })),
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

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

type TimeoutOutcome<T> =
  { status: "timeout" } | { status: "ok"; value: T } | { status: "error"; error: unknown };

async function withTimeoutOutcome<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<TimeoutOutcome<T>> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise.then(
        (value): TimeoutOutcome<T> => ({ status: "ok", value }),
        (error): TimeoutOutcome<T> => ({ status: "error", error }),
      ),
      new Promise<TimeoutOutcome<T>>((resolve) => {
        timer = setTimeout(() => resolve({ status: "timeout" }), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

interface ClientSessionReadback {
  session: Session | null;
  /** False when the persisted slot could not be read/parsed authoritatively (transient IPC error). */
  authoritative: boolean;
  /** True when reading the storage slot itself threw/failed (distinct from an absent slot). */
  readFailed: boolean;
}

async function readClientSessionDetails(
  client: SupabaseClient | null,
): Promise<ClientSessionReadback> {
  if (!client) {
    return { session: null, authoritative: true, readFailed: false };
  }
  const stored = await readStoredAuthSession(client);
  if (stored.managed) {
    if (stored.readFailed || stored.unparseable) {
      // Fail-closed readback: the raw slot was preserved untouched; it is simply not a
      // usable session for App identity/UI purposes, and also not an authoritative absence.
      console.warn("[auth] preserved unreadable stored session during readback");
      return {
        session: null,
        authoritative: false,
        readFailed: stored.readFailed,
      };
    }
    return { session: stored.session, authoritative: true, readFailed: false };
  }
  const unmanaged = await readUnmanagedClientSessionWithStatus(client);
  return {
    session: unmanaged.session,
    authoritative: !unmanaged.readFailed,
    readFailed: unmanaged.readFailed,
  };
}

async function readClientSession(client: SupabaseClient | null): Promise<Session | null> {
  return (await readClientSessionDetails(client)).session;
}

function buildSessionRemovalMatch(
  sessions: Array<Session | null | undefined>,
  tokens: Array<string | null | undefined> = [],
): AuthSessionRemovalMatch {
  return createAuthSessionRemovalMatch({ sessions, tokens });
}

function readAuthSessionLineageId(session: Session | null | undefined): string | null {
  if (!session?.user?.id) {
    return null;
  }
  const match = buildSessionRemovalMatch([session]);
  const owner = match.sessionOwners?.find((entry) => entry.userId === session.user.id);
  return owner?.sessionId ?? null;
}

/**
 * True only when both same-user sessions carry a distinct JWT `session_id` lineage.
 * Same-sid token rotation (normal refresh) and opaque token doubles without sid claims
 * are not treated as conflicts so existing refresh behavior is preserved.
 */
function isDifferentAuthSessionLineage(
  current: Session | null | undefined,
  candidate: Session | null | undefined,
): boolean {
  if (!current?.user?.id || !candidate?.user?.id || current.user.id !== candidate.user.id) {
    return false;
  }
  if (
    current.access_token &&
    candidate.access_token &&
    current.access_token === candidate.access_token
  ) {
    return false;
  }
  const currentSid = readAuthSessionLineageId(current);
  const candidateSid = readAuthSessionLineageId(candidate);
  return Boolean(currentSid && candidateSid && currentSid !== candidateSid);
}

function readPendingActionOrder(pending: PendingCopyAction | undefined): number | null {
  const match = /^copy-(\d+)-/.exec(pending?.actionId ?? "");
  const order = match ? Number(match[1]) : null;
  return order !== null && Number.isFinite(order) ? order : null;
}

async function writeClipboardText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy DOM copy path.
  }
  try {
    if (typeof document === "undefined" || typeof document.execCommand !== "function") {
      return false;
    }
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.left = "-9999px";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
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
  const [activeView, setActiveView] = useState<BowerNextView>("vault");
  const [fableView, setFableView] = useState<FablePage>(() => readFableView() ?? "vault");
  const [legacyShell] = useState(
    () =>
      typeof window !== "undefined" && new URLSearchParams(window.location.search).has("legacy"),
  );
  const [fableDropLabel, setFableDropLabel] = useState("未分类");
  const prevActiveViewRef = useRef<BowerNextView>("vault");
  const [activeEffectId, setActiveEffectId] = useState<string>(
    () => SEED_EFFECTS[0]?.id ?? "studio-light-beam",
  );
  const [fableEffectId, setFableEffectId] = useState<string | null>(null);
  const [fableVaultRequest, setFableVaultRequest] = useState<FableVaultRequest | null>(null);
  const [labAccentOverride, setLabAccentOverride] = useState<string | null>(null);
  const [labTasteSummaryOverride, setLabTasteSummaryOverride] = useState<string | null>(null);
  const [studioReference, setStudioReference] = useState<InspirationMeta | null>(null);
  const [trashedItems, setTrashedItems] = useState<InspirationViewItem[]>([]);
  const [loadingTrash, setLoadingTrash] = useState(false);
  const [vaultSelectionRequest, setVaultSelectionRequest] = useState<{
    selection: VaultSelection;
    nonce: number;
  } | null>(null);
  const publicationSourceRef = useRef<PublicationSource | null>(null);
  const [publishRequest, setPublishRequest] = useState<PublicationContext | null>(null);
  const [accountPopoverOpen, setAccountPopoverOpen] = useState(false);
  const [supabase] = useState<SupabaseClient | null>(() => {
    try {
      return createRendererSupabaseClient({
        bridge: typeof window !== "undefined" && hasHostBridge() ? getHostBridge() : null,
      });
    } catch {
      return null;
    }
  });
  const supabaseRef = useRef<SupabaseClient | null>(supabase);
  supabaseRef.current = supabase;
  const initialOffline = typeof navigator !== "undefined" && navigator.onLine === false;
  const [quotaState, setQuotaState] = useState<QuotaState>(() =>
    createInitialQuotaState({ offline: initialOffline }),
  );
  const quotaStateRef = useRef(quotaState);
  quotaStateRef.current = quotaState;
  const [authStatus, setAuthStatus] = useState<"loading" | "unauthenticated" | "authenticated">(
    supabase ? "loading" : "unauthenticated",
  );
  const [authDialogOpen, setAuthDialogOpen] = useState(false);
  const [zeroQuotaOpen, setZeroQuotaOpen] = useState(false);
  const copyGuardRef = useRef(createSingleFlightRunner());
  // Set when a resume/manual copy dispatch arrives while the single-flight guard is busy.
  // The guard's current owner retries the current pending action after releasing it.
  const copyResumeQueuedRef = useRef(false);
  const resumePendingCopyRef = useRef<() => Promise<void>>(async () => undefined);
  // Per-copy-action dispatch ledger. Together with state.pending this is mount-local memory
  // only (never persisted); remounting/refreshing cannot auto-replay a copy because the
  // pending action itself is not restored from storage. Once a user copy action has sent
  // consume_copy_quota it can never be auto-sent again by any later login/recovery within
  // this mount. Settled entries are pruned past a small bound (N2) so the map cannot grow
  // without limit; dispatched/in-flight and current-pending entries are always kept.
  const copyActionLedgerRef = useRef<Map<string, "dispatched" | "settled">>(new Map());
  // Newest manual copy actionId ever created. Older verification failures may only apply their
  // pending/UI writeback when they still own this latest action.
  const latestCopyActionIdRef = useRef<string | null>(null);
  const quotaVersionRef = useRef(0);
  const syncRequestSeqRef = useRef(0);
  const authEpochRef = useRef(0);
  // Startup/bootstrap generation: any interactive login attempt, cancellation/dialog close or
  // sign-out invalidates the original bootstrap trust so a late canceled login SIGNED_IN or a
  // late startup readback can never be accepted as the trusted startup session.
  const bootstrapEpochRef = useRef(0);
  const authAttemptSeqRef = useRef(0);
  const authAttemptRef = useRef<{
    id: number;
    email: string | null;
    kind: string;
    syncStarted?: boolean;
  } | null>(null);
  const authAttemptsInFlightRef = useRef<Set<number>>(new Set());
  const activeSessionRef = useRef<Session | null>(null);
  const activeSessionTokenRef = useRef("");
  const profileReadyRef = useRef(false);
  const syncInFlightRef = useRef<{ key: string; promise: Promise<boolean> } | null>(null);
  const authRecoveryRef = useRef<{ promise: Promise<void> } | null>(null);
  const authRecoverySigningOutRef = useRef(false);
  const lateRestoreEntriesRef = useRef<Map<number, string>>(new Map());
  const lateRestoreSeqRef = useRef(0);
  const handleAuthDialogCloseRef = useRef<() => void>(() => undefined);
  const [replicateSeedSourceId, setReplicateSeedSourceId] = useState<string | null>(null);

  // Drawers & Modals
  const [tuneDrawerOpen, setTuneDrawerOpen] = useState(false);
  const [settingsDrawerOpen, setSettingsDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [signOutConfirmOpen, setSignOutConfirmOpen] = useState(false);
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus>({
    snapshot: null,
    lastCheckedAt: null,
    lastError: null,
    refreshing: false,
    revision: 0,
  });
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
  const [, setMotionTotal] = useState(0);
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
  const [, setRibbonPulsing] = useState(false);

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
  const fableImportFolderRef = useRef<string | null | undefined>(undefined);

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

  // Keep the Fable workspace in step when legacy flows move activeView.
  useEffect(() => {
    if (prevActiveViewRef.current === activeView) return;
    prevActiveViewRef.current = activeView;
    if (activeView === "vault") {
      setFableView("vault");
      writeFableView("vault");
    } else if (activeView === "studio") {
      setFableView("studio");
      writeFableView("studio");
    } else if (activeView === "explore" || activeView === "lab") {
      setFableView("effects");
      writeFableView("effects");
    }
  }, [activeView]);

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

  // ---------------------------------------------------------------------------
  // Real Supabase Auth + atomic consume_copy_quota orchestration
  // ---------------------------------------------------------------------------
  const commitQuotaState = useCallback(
    (updater: (prev: QuotaState) => QuotaState, options?: { bumpVersion?: boolean }) => {
      if (options?.bumpVersion !== false) {
        quotaVersionRef.current += 1;
      }
      const next = updater(quotaStateRef.current);
      quotaStateRef.current = next;
      setQuotaState(next);
    },
    [],
  );

  const clearPendingCopyForAction = useCallback(
    (actionId: string) => {
      if (quotaStateRef.current.pending?.actionId !== actionId) {
        return;
      }
      commitQuotaState(
        (prev) => (prev.pending?.actionId === actionId ? { ...prev, pending: null } : prev),
        { bumpVersion: false },
      );
    },
    [commitQuotaState],
  );

  const markCopyActionDispatched = useCallback((actionId: string) => {
    if (!copyActionLedgerRef.current.has(actionId)) {
      copyActionLedgerRef.current.set(actionId, "dispatched");
    }
  }, []);

  const markCopyActionSettled = useCallback((actionId: string) => {
    const ledger = copyActionLedgerRef.current;
    ledger.set(actionId, "settled");
    const settledLimit = 32;
    if (ledger.size <= settledLimit * 2) {
      return;
    }
    const protectedPendingId = quotaStateRef.current.pending?.actionId;
    for (const [entryId, status] of ledger) {
      if (ledger.size <= settledLimit) {
        break;
      }
      if (status === "settled" && entryId !== actionId && entryId !== protectedPendingId) {
        ledger.delete(entryId);
      }
    }
  }, []);

  const mergeCopyResultState = useCallback(
    (prev: QuotaState, resultState: QuotaState, requestPending?: PendingCopyAction): QuotaState => {
      const actionId = requestPending?.actionId ?? "";
      if (!prev.pending || !actionId || prev.pending.actionId === actionId) {
        return resultState;
      }
      const prevOrder = readPendingActionOrder(prev.pending);
      const currentOrder = readPendingActionOrder(requestPending);
      const prevPendingIsNewer =
        prevOrder !== null && currentOrder !== null ? prevOrder > currentOrder : false;
      // Only a genuinely newer un-dispatched pending action survives an older response.
      // A valid terminal result for a newer action never resurrects (or retains) an older
      // un-dispatched pending action: it is cleared/invalidated instead.
      if (resultState.pending === null) {
        return prevPendingIsNewer ? { ...resultState, pending: prev.pending } : resultState;
      }
      if (prevPendingIsNewer) {
        const resultOrder = readPendingActionOrder(resultState.pending);
        if (
          resultState.pending.actionId === actionId ||
          resultOrder === null ||
          (prevOrder !== null && resultOrder < prevOrder)
        ) {
          return { ...resultState, pending: prev.pending };
        }
      }
      return resultState;
    },
    [],
  );

  const applyCopyResult = useCallback(
    (result: QuotaCopyExecutionResult, requestPending?: PendingCopyAction) => {
      const applyState = () => {
        commitQuotaState((prev) => mergeCopyResultState(prev, result.state, requestPending));
      };
      if (result.outcome === "allowed") {
        applyState();
        pushStatusToast(
          result.wroteClipboard ? "success" : "error",
          result.wroteClipboard ? "已写入剪贴板" : "剪贴板写入失败",
          result.message,
        );
        handleAuthDialogCloseRef.current();
        return;
      }
      if (result.outcome === "quota-exhausted") {
        applyState();
        handleAuthDialogCloseRef.current();
        setZeroQuotaOpen(true);
        pushStatusToast("info", "剩余 0 次", result.message);
        return;
      }
      if (result.outcome === "auth-required") {
        commitQuotaState((prev) => {
          const merged = mergeCopyResultState(prev, result.state, requestPending);
          // Keep only the newest un-settled pending action. An older request (P1) that
          // returns auth-required after it was already dispatched must not overwrite a
          // newer manual pending action (P2) or resurrect a settled action.
          const candidates = new Map<string, PendingCopyAction>();
          for (const candidate of [prev.pending, requestPending, merged.pending]) {
            if (candidate && !candidates.has(candidate.actionId)) {
              candidates.set(candidate.actionId, candidate);
            }
          }
          let pending: PendingCopyAction | null = null;
          let pendingOrder: number | null = null;
          for (const candidate of candidates.values()) {
            if (copyActionLedgerRef.current.get(candidate.actionId) === "settled") {
              continue;
            }
            const order = readPendingActionOrder(candidate);
            if (
              pending === null ||
              (order !== null && (pendingOrder === null || order > pendingOrder))
            ) {
              pending = candidate;
              pendingOrder = order;
            }
          }
          return {
            ...merged,
            authenticated: false,
            mode: "Guest",
            pending,
          };
        });
        setAuthDialogOpen(true);
        pushStatusToast("info", "请重新登录", result.message);
        return;
      }
      if (result.outcome === "identity-changed") {
        applyState();
        pushStatusToast("info", "登录状态已变化", result.message);
        return;
      }
      applyState();
      const title =
        result.error?.kind === "migration-missing"
          ? "账号服务暂不可用"
          : result.error?.kind === "offline"
            ? "当前离线"
            : result.outcome === "error"
              ? "无法完成复制"
              : "无法复制";
      pushStatusToast(result.outcome === "error" ? "error" : "info", title, result.message);
    },
    [commitQuotaState, mergeCopyResultState, pushStatusToast],
  );

  const isCopyIdentityCurrent = useCallback(
    (identity: { userId: string; accessToken: string; epoch: number }): boolean => {
      const state = quotaStateRef.current;
      const active = activeSessionRef.current;
      return (
        authEpochRef.current === identity.epoch &&
        !authRecoveryRef.current &&
        authAttemptsInFlightRef.current.size === 0 &&
        profileReadyRef.current &&
        state.authenticated &&
        state.userId === identity.userId &&
        active?.user.id === identity.userId &&
        activeSessionTokenRef.current === identity.accessToken &&
        active?.access_token === identity.accessToken &&
        !isSessionExpired(active)
      );
    },
    [],
  );

  const resolveCopyIdentity = useCallback(
    async (expected?: {
      userId: string;
      accessToken: string;
      epoch: number;
    }): Promise<
      { ok: true; identity: { userId: string; accessToken: string; epoch: number } } | { ok: false }
    > => {
      const client = supabaseRef.current;
      if (!client) {
        return { ok: false };
      }
      const state = quotaStateRef.current;
      const active = activeSessionRef.current;
      const token = activeSessionTokenRef.current;
      if (
        !state.authenticated ||
        !state.userId ||
        !profileReadyRef.current ||
        authRecoveryRef.current ||
        authAttemptsInFlightRef.current.size > 0 ||
        !active ||
        active.user.id !== state.userId ||
        !token ||
        active.access_token !== token ||
        isSessionExpired(active)
      ) {
        return { ok: false };
      }
      const epoch = authEpochRef.current;
      const userId = state.userId;
      if (
        expected &&
        (expected.userId !== userId || expected.epoch !== epoch || expected.accessToken !== token)
      ) {
        return { ok: false };
      }
      const stored = await readClientSession(client);
      const after = quotaStateRef.current;
      if (
        !stored ||
        stored.user?.id !== userId ||
        stored.access_token !== token ||
        isSessionExpired(stored) ||
        authEpochRef.current !== epoch ||
        authRecoveryRef.current ||
        authAttemptsInFlightRef.current.size > 0 ||
        !profileReadyRef.current ||
        !after.authenticated ||
        after.userId !== userId ||
        activeSessionRef.current !== active ||
        activeSessionTokenRef.current !== token
      ) {
        return { ok: false };
      }
      return { ok: true, identity: { userId, accessToken: token, epoch } };
    },
    [],
  );

  const verifyCopyIdentityCurrent = useCallback(
    async (identity: { userId: string; accessToken: string; epoch: number }): Promise<boolean> => {
      if (!isCopyIdentityCurrent(identity)) {
        return false;
      }
      const stored = await readClientSession(supabaseRef.current);
      return Boolean(
        stored &&
          stored.user?.id === identity.userId &&
          stored.access_token === identity.accessToken &&
          !isSessionExpired(stored) &&
          isCopyIdentityCurrent(identity),
      );
    },
    [isCopyIdentityCurrent],
  );

  const finalizeCopyResult = useCallback(
    (
      pending: PendingCopyAction,
      identity: { userId: string; accessToken: string; epoch: number },
      result: QuotaCopyExecutionResult,
    ) => {
      const wasDispatched = copyActionLedgerRef.current.has(pending.actionId);
      if (wasDispatched) {
        markCopyActionSettled(pending.actionId);
      }
      if (!isCopyIdentityCurrent(identity)) {
        // Identity changed while the response was in flight (or recovery failed): discard
        // stale UI feedback/quota state, but key any pending cleanup to this exact action.
        // The action stays recorded as dispatched/settled so no later login can resend it.
        if (wasDispatched) {
          clearPendingCopyForAction(pending.actionId);
        }
        return;
      }
      applyCopyResult(result, pending);
      if (result.outcome === "allowed" || result.outcome === "quota-exhausted") {
        handleAuthDialogCloseRef.current();
      }
    },
    [applyCopyResult, clearPendingCopyForAction, isCopyIdentityCurrent, markCopyActionSettled],
  );

  const runCopyGuarded = useCallback(
    async (key: string, task: () => Promise<void>): Promise<boolean> => {
      const drainQueuedCopy = () => {
        if (copyResumeQueuedRef.current) {
          copyResumeQueuedRef.current = false;
          void resumePendingCopyRef.current();
        }
      };
      let outcome: { ran: boolean };
      try {
        outcome = await copyGuardRef.current.run(key, task);
      } catch (error) {
        // The guard is released in its finally; never lose a queued continuation.
        drainQueuedCopy();
        throw error;
      }
      if (!outcome.ran) {
        // Single-flight busy must never silently drop an auto-resume or manual copy
        // request. The guard's current owner drains this flag after releasing the guard;
        // the action ledger still prevents re-sending any already-dispatched actionId.
        copyResumeQueuedRef.current = true;
        return false;
      }
      drainQueuedCopy();
      return true;
    },
    [],
  );

  const resumePendingCopy = useCallback(async () => {
    const current = quotaStateRef.current;
    const pending = current.pending;
    if (!pending || !current.authenticated) {
      return;
    }
    const ledgerStatus = copyActionLedgerRef.current.get(pending.actionId);
    if (ledgerStatus === "dispatched") {
      // The original request is still in flight; it alone owns this action's response.
      return;
    }
    if (ledgerStatus === "settled") {
      clearPendingCopyForAction(pending.actionId);
      return;
    }
    if (authRecoveryRef.current || authAttemptsInFlightRef.current.size > 0) {
      return;
    }
    await runCopyGuarded(`resume:${pending.actionId}`, async () => {
      const live = quotaStateRef.current;
      const activePending = live.pending;
      if (!activePending || activePending.actionId !== pending.actionId || !live.authenticated) {
        return;
      }
      const liveLedger = copyActionLedgerRef.current.get(pending.actionId);
      if (liveLedger === "dispatched") {
        return;
      }
      if (liveLedger === "settled") {
        clearPendingCopyForAction(pending.actionId);
        return;
      }
      // Auto-copy is strictly bound to a verified userId + authEpoch + profileReady + live
      // active/stored token. Recovery/switch/not-ready states simply leave pending armed.
      const verified = await resolveCopyIdentity();
      if (!verified.ok) {
        return;
      }
      if (quotaStateRef.current.pending?.actionId !== pending.actionId) {
        return;
      }
      const { identity } = verified;
      const result = await executeQuotaCopy(quotaStateRef.current, pending, {
        client: supabaseRef.current as unknown as SupabaseRpcLike | null,
        writeClipboard: writeClipboardText,
        isOnline: () => typeof navigator === "undefined" || navigator.onLine !== false,
        accessToken: identity.accessToken,
        verifyIdentity: () => verifyCopyIdentityCurrent(identity),
        beforeConsume: () => {
          markCopyActionDispatched(pending.actionId);
        },
      });
      finalizeCopyResult(pending, identity, result);
    });
  }, [
    clearPendingCopyForAction,
    finalizeCopyResult,
    markCopyActionDispatched,
    resolveCopyIdentity,
    runCopyGuarded,
    verifyCopyIdentityCurrent,
  ]);
  resumePendingCopyRef.current = resumePendingCopy;

  const refreshActiveProfile = useCallback(
    async (client: SupabaseClient | null, session: Session | null): Promise<boolean> => {
      if (!client || !session?.user) return false;
      if (!profileReadyRef.current || activeSessionRef.current?.user.id !== session.user.id) {
        return false;
      }
      const epoch = authEpochRef.current;
      const result = await fetchAccountProfile(client, session.user.id);
      if (
        authEpochRef.current !== epoch ||
        activeSessionRef.current?.user.id !== session.user.id ||
        !profileReadyRef.current
      ) {
        return false;
      }
      if (!result.ok || result.profile.id !== session.user.id) return false;
      commitQuotaState((prev) =>
        quotaStateFromProfile(result.profile, {
          pending: prev.pending,
          offline: prev.offline,
          storageMode: prev.storageMode,
        }),
      );
      return true;
    },
    [commitQuotaState],
  );

  const syncAuthSession = useCallback(
    async (
      session: Session | null,
      options?: { attemptId?: number; forceProfileRefresh?: boolean },
    ): Promise<boolean> => {
      const attemptId = options?.attemptId;
      const isAttemptStillActive = () =>
        attemptId === undefined ||
        (attemptId === authAttemptSeqRef.current && authAttemptRef.current?.id === attemptId);
      const user = session?.user ?? null;
      if (!user) {
        authEpochRef.current += 1;
        syncRequestSeqRef.current += 1;
        profileReadyRef.current = false;
        activeSessionRef.current = null;
        activeSessionTokenRef.current = "";
        setPublishRequest(null);
        setAuthStatus("unauthenticated");
        commitQuotaState((prev) =>
          createInitialQuotaState({
            offline: prev.offline,
            storageMode: prev.storageMode,
            pending: prev.pending,
          }),
        );
        return true;
      }
      if (isSessionExpired(session)) {
        // Never promote an expired/revoked persisted session to an authenticated identity
        // (it would otherwise fall into the profile-error branch as authenticated Free 0).
        // Keep the raw slot untouched: the SDK owns refresh/cleanup and emits SIGNED_OUT or
        // TOKEN_REFRESHED, which the auth listener above reconciles.
        authEpochRef.current += 1;
        syncRequestSeqRef.current += 1;
        profileReadyRef.current = false;
        activeSessionRef.current = null;
        activeSessionTokenRef.current = "";
        setPublishRequest(null);
        setAuthStatus("unauthenticated");
        commitQuotaState((prev) =>
          createInitialQuotaState({
            offline: prev.offline,
            storageMode: prev.storageMode,
            pending: prev.pending,
          }),
        );
        return false;
      }
      const client = supabaseRef.current;
      if (client && isSessionRevokedForClient(client, session)) {
        // Canceled/stale login identity pending cleanup: never accept it or fetch its profile
        // even if a transient read error delayed physical removal. Reject to Guest and keep
        // retrying the storage-side revocation cleanup.
        authEpochRef.current += 1;
        syncRequestSeqRef.current += 1;
        profileReadyRef.current = false;
        activeSessionRef.current = null;
        activeSessionTokenRef.current = "";
        setPublishRequest(null);
        setAuthStatus("unauthenticated");
        commitQuotaState((prev) =>
          createInitialQuotaState({
            offline: prev.offline,
            storageMode: prev.storageMode,
            pending: prev.pending,
          }),
        );
        void revokeStoredAuthSession(client, buildSessionRemovalMatch([session]));
        return false;
      }
      if (!isAttemptStillActive()) {
        return false;
      }
      const previousActive = activeSessionRef.current;
      if (
        attemptId !== undefined &&
        client &&
        previousActive &&
        previousActive.user.id === user.id &&
        isDifferentAuthSessionLineage(previousActive, session)
      ) {
        // Accepting a fresh interactive login C for the same account replaces the previous
        // session B: register B's revocation (tokens + sid lineage) before promoting C so a
        // late canceled/older B can never overwrite the released C UI/storage/SDK again.
        await revokeStoredAuthSession(
          client,
          buildSessionRemovalMatch([previousActive], [previousActive.access_token ?? ""]),
        );
        if (!isAttemptStillActive()) {
          return false;
        }
      }
      const token = session?.access_token ?? "";
      const syncKey = `${user.id}:${token}`;
      if (
        syncInFlightRef.current?.key === syncKey &&
        activeSessionRef.current?.user.id === user.id &&
        activeSessionTokenRef.current === token
      ) {
        return syncInFlightRef.current.promise;
      }
      if (
        activeSessionRef.current?.user.id === user.id &&
        activeSessionTokenRef.current === token &&
        profileReadyRef.current &&
        attemptId === undefined &&
        !options?.forceProfileRefresh
      ) {
        activeSessionRef.current = session;
        return true;
      }
      const requestSeq = ++syncRequestSeqRef.current;
      const epoch = ++authEpochRef.current;
      if (attemptId !== undefined && authAttemptRef.current?.id === attemptId) {
        authAttemptRef.current = { ...authAttemptRef.current, syncStarted: true };
      }
      activeSessionRef.current = session;
      activeSessionTokenRef.current = token;
      profileReadyRef.current = false;
      setPublishRequest(null);
      setAuthStatus("loading");
      // Immediately drop the previous identity's quota/UI state while the new profile loads.
      commitQuotaState((prev) =>
        createInitialQuotaState({
          offline: prev.offline,
          storageMode: prev.storageMode,
          pending: prev.pending,
        }),
      );
      const metadata = user.user_metadata as Record<string, unknown> | undefined;
      const metaName =
        (typeof metadata?.full_name === "string" && metadata.full_name.trim()) ||
        (typeof metadata?.name === "string" && metadata.name.trim()) ||
        (typeof metadata?.user_name === "string" && metadata.user_name.trim()) ||
        null;
      if (!client) {
        pushStatusToast("error", "无法连接账号服务", SUPABASE_UNCONFIGURED_MESSAGE);
        profileReadyRef.current = false;
        setAuthStatus("unauthenticated");
        return false;
      }
      const promise = (async (): Promise<boolean> => {
        const versionAtStart = quotaVersionRef.current;
        const profileResult = await fetchAccountProfile(client, user.id);
        if (
          syncRequestSeqRef.current !== requestSeq ||
          authEpochRef.current !== epoch ||
          quotaVersionRef.current !== versionAtStart ||
          !isAttemptStillActive()
        ) {
          // A newer sync/identity change, attempt cancellation or local mutation superseded
          // this profile fetch.
          return false;
        }
        if (!profileResult.ok) {
          pushStatusToast("error", "读取账号资料失败", profileResult.error.message);
          profileReadyRef.current = false;
          commitQuotaState((prev) => ({
            ...prev,
            authenticated: true,
            userId: user.id,
            email: user.email ?? prev.email,
            displayName: prev.displayName ?? metaName,
            tier: "free",
            mode: "Free",
            freeQuota: 0,
            bonusQuota: 0,
            quota: 0,
          }));
          setAuthStatus("authenticated");
          return authEpochRef.current === epoch && isAttemptStillActive();
        }
        if (profileResult.profile.id !== user.id) {
          profileReadyRef.current = false;
          setAuthStatus("unauthenticated");
          return false;
        }
        profileReadyRef.current = true;
        commitQuotaState((prev) =>
          quotaStateFromProfile(profileResult.profile, {
            pending: prev.pending,
            offline: prev.offline,
            storageMode: prev.storageMode,
          }),
        );
        setAuthStatus("authenticated");
        if (authEpochRef.current === epoch && isAttemptStillActive()) {
          await resumePendingCopy();
        }
        return authEpochRef.current === epoch && isAttemptStillActive();
      })();
      syncInFlightRef.current = { key: syncKey, promise };
      try {
        return await promise;
      } finally {
        if (syncInFlightRef.current?.promise === promise) {
          syncInFlightRef.current = null;
        }
      }
    },
    [commitQuotaState, pushStatusToast, resumePendingCopy],
  );

  const clearAuthIdentityState = useCallback(
    (options?: { clearPending?: boolean }) => {
      authEpochRef.current += 1;
      syncRequestSeqRef.current += 1;
      profileReadyRef.current = false;
      activeSessionRef.current = null;
      activeSessionTokenRef.current = "";
      setPublishRequest(null);
      setAuthStatus("unauthenticated");
      commitQuotaState((prev) =>
        createInitialQuotaState({
          offline: prev.offline,
          storageMode: prev.storageMode,
          pending: options?.clearPending ? null : prev.pending,
        }),
      );
    },
    [commitQuotaState],
  );

  const discardStoredSessionIfMatches = useCallback(
    async (
      client: SupabaseClient | null,
      match: AuthSessionRemovalMatch | null,
      canClear: () => boolean,
    ): Promise<boolean> => {
      if (!client || !canClear()) {
        return false;
      }
      const warnUnparseable = () => {
        console.warn("[auth] preserved unreadable stored session during cleanup");
      };
      const isStaleSession = (stored: Session): boolean => {
        if (match === null) {
          return true;
        }
        return doesSessionMatchRemoval(stored, match);
      };
      const initial = await readStoredAuthSession(client);
      if (!initial.managed) {
        // Legacy SDK doubles (tests): the production raw-read path below is not available.
        for (let attempt = 0; attempt < 2; attempt += 1) {
          if (!canClear()) {
            return false;
          }
          const read = await readClientSessionDetails(client);
          if (!read.authoritative) {
            // Read failure is NOT an absent slot: fail closed and never sign out/clean up.
            warnUnparseable();
            return false;
          }
          const stored = read.session;
          if (!stored || !isStaleSession(stored)) {
            return attempt > 0;
          }
          if (!canClear()) {
            return false;
          }
          // Session-lineage guarded atomic removal: production storage routes the session
          // key through main's compare-and-remove IPC, matching userId + JWT session_id
          // (rotated tokens stay in the same lineage) and exact tokens. A newer login
          // (including the same account with a new session_id) is preserved. `null` means
          // "any observed session" (abandoned recovery), so derive the match from this read.
          const removalMatch = match ?? buildSessionRemovalMatch([stored]);
          if (!hasAuthSessionRemovalCriteria(removalMatch)) {
            return false;
          }
          authRecoverySigningOutRef.current = true;
          try {
            // This must work even while a recovery lock is held.
            const signOutResult = await withTimeout(
              signOutLocalSessionIfSessionMatches(client, removalMatch),
              1500,
            );
            if (signOutResult?.preservedUnparseableSession) {
              // Fail-closed: malformed/unknown storage was preserved for inspection, never
              // silently deleted. Readback below decides whether a usable stale session remains.
              console.warn("[auth] preserved unreadable stored session during cleanup");
            }
          } catch {
            // Verify storage below even if the SDK signOut wrapper timed out.
          } finally {
            authRecoverySigningOutRef.current = false;
          }
          const afterRead = await readClientSessionDetails(client);
          if (!afterRead.authoritative) {
            warnUnparseable();
            return false;
          }
          const after = afterRead.session;
          if (!after || !isStaleSession(after)) {
            // Confirm cleanup by re-reading: null or a legitimately newer session is fine;
            // a persisted session matching the stale lineage is not.
            return true;
          }
        }
        const residualRead = await readClientSessionDetails(client);
        if (!residualRead.authoritative) {
          warnUnparseable();
          return false;
        }
        const residual = residualRead.session;
        return !residual || !isStaleSession(residual);
      }

      // Production path: read the raw slot directly and evaluate with the shared matcher
      // before ever involving the SDK. Malformed/unknown JSON never reaches SDK
      // `getSession()`/`__loadSession`, so it cannot self-clean via `_removeSession`.
      const isStaleRead = (read: Awaited<ReturnType<typeof readStoredAuthSession>>): boolean => {
        if (read.readFailed || read.unparseable || !read.session) {
          return false;
        }
        if (match === null) {
          return true;
        }
        return doesSessionMatchRemoval(read.session, match);
      };
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (!canClear()) {
          return false;
        }
        const read = await readStoredAuthSession(client);
        if (!read.managed) {
          return false;
        }
        if (read.readFailed || read.unparseable) {
          warnUnparseable();
          return false;
        }
        if (!read.raw || !read.session) {
          return attempt > 0;
        }
        if (!isStaleRead(read)) {
          return attempt > 0;
        }
        const removalMatch = match ?? buildSessionRemovalMatch([read.session]);
        if (!hasAuthSessionRemovalCriteria(removalMatch)) {
          return false;
        }
        const outcome = evaluateAuthStorageRemoval(read.storageKey, read.raw, removalMatch);
        if (outcome === "unparseable") {
          warnUnparseable();
          return false;
        }
        if (outcome === "preserved") {
          return false;
        }
        if (outcome === "absent") {
          return attempt > 0;
        }
        if (!canClear()) {
          return false;
        }
        authRecoverySigningOutRef.current = true;
        try {
          // This must work even while a recovery lock is held.
          const signOutResult = await withTimeout(
            signOutLocalSessionIfSessionMatches(client, removalMatch),
            1500,
          );
          if (signOutResult?.preservedUnparseableSession) {
            warnUnparseable();
          }
        } catch {
          // Verify storage below even if the SDK signOut wrapper timed out.
        } finally {
          authRecoverySigningOutRef.current = false;
        }
        const after = await readStoredAuthSession(client);
        if (!after.managed) {
          return false;
        }
        if (after.readFailed || after.unparseable) {
          warnUnparseable();
          return false;
        }
        if (!after.raw || !after.session || !isStaleRead(after)) {
          // Confirm cleanup by re-reading: absent or a legitimately newer session is fine;
          // a persisted session matching the stale lineage is not.
          return true;
        }
      }
      const residual = await readStoredAuthSession(client);
      if (!residual.managed) {
        return false;
      }
      if (residual.readFailed || residual.unparseable) {
        warnUnparseable();
        return false;
      }
      return !residual.raw || !residual.session || !isStaleRead(residual);
    },
    [],
  );

  const failClosedActiveIdentity = useCallback(
    async (
      client: SupabaseClient | null,
      expectedActive: Session | null,
      expectedEpoch: number | null,
      extraTokens: Iterable<string> = [],
    ): Promise<void> => {
      if (expectedActive) {
        if (
          activeSessionRef.current !== expectedActive ||
          (expectedEpoch !== null && authEpochRef.current !== expectedEpoch)
        ) {
          return;
        }
      }
      const ownedMatch = buildSessionRemovalMatch(expectedActive ? [expectedActive] : [], [
        ...extraTokens,
      ]);
      const removalTarget = hasAuthSessionRemovalCriteria(ownedMatch) ? ownedMatch : null;
      clearAuthIdentityState();
      const clearedEpoch = authEpochRef.current;
      await discardStoredSessionIfMatches(
        client,
        removalTarget,
        // Cleanup must not be blocked by authRecoveryRef: a recovery continuation that
        // settles late can call failClosed while still inside the recovery lock. Generation
        // + session-lineage/token guards keep a newer login/session from being deleted.
        () => activeSessionRef.current === null && authEpochRef.current === clearedEpoch,
      );
      pushStatusToast("info", "登录状态已失效", "请重新登录后再继续");
    },
    [clearAuthIdentityState, discardStoredSessionIfMatches, pushStatusToast],
  );

  const reassertActiveSessionStrict = useCallback(
    async (
      client: SupabaseClient,
      active: Session,
      expectedEpoch: number,
    ): Promise<"restored" | "failed" | "unverified"> => {
      if (
        !active.access_token ||
        !active.refresh_token ||
        typeof client.auth.setSession !== "function"
      ) {
        return "failed";
      }
      let raw: Promise<{
        data?: { session?: Session | null };
        error?: unknown;
      }> | null = null;
      try {
        raw = Promise.resolve(
          client.auth.setSession({
            access_token: active.access_token,
            refresh_token: active.refresh_token,
          }),
        ) as Promise<{ data?: { session?: Session | null }; error?: unknown }>;
      } catch {
        return "failed";
      }
      if (!raw) {
        return "failed";
      }
      const outcome = await withTimeoutOutcome(raw, 1500);
      if (outcome.status === "ok") {
        const result = outcome.value;
        if (result?.error) {
          return "failed";
        }
        const returned = result?.data?.session ?? null;
        if (
          !returned ||
          returned.user?.id !== active.user.id ||
          returned.access_token !== active.access_token ||
          isSessionExpired(returned)
        ) {
          return "failed";
        }
        const storedRead = await readClientSessionDetails(client);
        if (!storedRead.authoritative) {
          // Storage read failure after a successful setSession is an uncertain storage
          // view, not proof that the still-active identity is invalid: fail closed by
          // preserving the active session instead of signing it out.
          return "unverified";
        }
        const stored = storedRead.session;
        if (
          authEpochRef.current !== expectedEpoch ||
          activeSessionRef.current !== active ||
          activeSessionTokenRef.current !== active.access_token
        ) {
          return "failed";
        }
        return stored?.user?.id === active.user.id &&
          stored.access_token === active.access_token &&
          !isSessionExpired(stored)
          ? "restored"
          : "failed";
      }
      if (outcome.status === "timeout") {
        const activeToken = active.access_token ?? "";
        void raw.then(
          (value) => {
            const returned = value?.data?.session ?? null;
            const timeoutMatch = buildSessionRemovalMatch(
              [active, returned],
              [activeToken, returned?.access_token],
            );
            void discardStoredSessionIfMatches(
              client,
              timeoutMatch,
              () => authEpochRef.current !== expectedEpoch || activeSessionRef.current !== active,
            ).catch(() => undefined);
          },
          () => undefined,
        );
      }
      return "failed";
    },
    [discardStoredSessionIfMatches],
  );

  const cleanupFailedLoginAttempt = useCallback(
    async (
      attemptId: number,
      client: SupabaseClient | null,
      failedSession: Session | null,
    ): Promise<void> => {
      if (!client) {
        if (
          !activeSessionRef.current &&
          (!authAttemptRef.current || authAttemptRef.current.id === attemptId)
        ) {
          clearAuthIdentityState();
        }
        return;
      }
      const failedToken = failedSession?.access_token ?? "";
      const failedRemovalMatch = buildSessionRemovalMatch(
        failedSession ? [failedSession] : [],
        failedToken ? [failedToken] : [],
      );
      if (failedSession && hasAuthSessionRemovalCriteria(failedRemovalMatch)) {
        // A failed/canceled login session must be revoked by identity too, not only by
        // fragile reads, so a transient read error cannot leave it for a later remount.
        await revokeStoredAuthSession(client, failedRemovalMatch);
      }
      const active = activeSessionRef.current;
      if (active && !(failedToken !== "" && activeSessionTokenRef.current === failedToken)) {
        // A legitimate active identity (for example the previous account) wins: never sign it
        // out when the failed attempt re-assertion fails, just make storage match it again.
        const activeEpoch = authEpochRef.current;
        const storedRead = await readClientSessionDetails(client);
        if (!storedRead.authoritative) {
          // Fail closed: an IPC read error is not evidence the active session vanished. Keep
          // the verified active identity/UI and its stored session untouched.
          return;
        }
        const stored = storedRead.session;
        const stillActive = activeSessionRef.current;
        if (
          stillActive?.access_token &&
          stillActive.refresh_token &&
          stored?.access_token !== stillActive.access_token
        ) {
          const restored = await reassertActiveSessionStrict(client, stillActive, activeEpoch);
          if (restored === "failed") {
            await failClosedActiveIdentity(client, stillActive, activeEpoch, [failedToken]);
          }
        }
        return;
      }
      if (active && failedToken !== "" && activeSessionTokenRef.current === failedToken) {
        clearAuthIdentityState();
      }
      const storedRead = await readClientSessionDetails(client);
      if (!storedRead.authoritative) {
        // Unknown storage view: preserve the slot/companion records and skip destructive
        // cleanup rather than treating a read failure as an absent session.
        return;
      }
      const stored = storedRead.session;
      const pendingNow = authAttemptRef.current;
      if (pendingNow && pendingNow.id !== attemptId) {
        if (
          stored &&
          hasAuthSessionRemovalCriteria(failedRemovalMatch) &&
          doesSessionMatchRemoval(stored, failedRemovalMatch)
        ) {
          await discardStoredSessionIfMatches(
            client,
            failedRemovalMatch,
            () => authAttemptRef.current?.id === pendingNow.id,
          );
        }
        return;
      }
      if (stored && !activeSessionRef.current) {
        await discardStoredSessionIfMatches(
          client,
          failedToken !== "" ? failedRemovalMatch : null,
          () =>
            activeSessionRef.current === null &&
            (!authAttemptRef.current || authAttemptRef.current.id === attemptId),
        );
      }
      if (
        !activeSessionRef.current &&
        (!authAttemptRef.current || authAttemptRef.current.id === attemptId)
      ) {
        clearAuthIdentityState();
      }
    },
    [
      clearAuthIdentityState,
      discardStoredSessionIfMatches,
      failClosedActiveIdentity,
      reassertActiveSessionStrict,
    ],
  );

  const handleUnexpectedSession = useCallback(
    (
      client: SupabaseClient | null,
      staleUserId: string | null,
      options?: { silent?: boolean },
    ): Promise<void> => {
      if (authRecoveryRef.current) {
        return authRecoveryRef.current.promise;
      }
      const previousActive = activeSessionRef.current;
      const previousToken = activeSessionTokenRef.current;
      const previousProfileReady = profileReadyRef.current;
      const previousQuotaState = quotaStateRef.current;
      const target =
        staleUserId !== null && previousActive && previousActive.user.id !== staleUserId
          ? previousActive
          : null;
      // Synchronously invalidate all identity-bound state before any async recovery.
      const recoveryEpoch = ++authEpochRef.current;
      syncRequestSeqRef.current += 1;
      profileReadyRef.current = false;
      activeSessionRef.current = null;
      activeSessionTokenRef.current = "";
      setPublishRequest(null);
      setAuthStatus("loading");
      commitQuotaState((prev) =>
        createInitialQuotaState({
          offline: prev.offline,
          storageMode: prev.storageMode,
          pending: prev.pending,
        }),
      );
      if (!options?.silent) {
        pushStatusToast("info", "登录状态已变化", "请重新确认登录状态后再提交发布");
      }
      const recoveryStillCurrent = () =>
        authEpochRef.current === recoveryEpoch &&
        activeSessionRef.current === null &&
        authAttemptRef.current === null;
      const restorePreviousIdentityOnReadFailure = (): void => {
        // A storage read failure is not an authoritative session change. Fail closed by
        // preserving the previously verified active identity/UI instead of signing A out.
        if (
          previousActive &&
          previousProfileReady &&
          recoveryStillCurrent() &&
          authEpochRef.current === recoveryEpoch
        ) {
          activeSessionRef.current = previousActive;
          activeSessionTokenRef.current = previousToken;
          profileReadyRef.current = true;
          setAuthStatus("authenticated");
          commitQuotaState(() => previousQuotaState, { bumpVersion: false });
        }
      };
      const promise = (async () => {
        try {
          if (!client) {
            if (recoveryStillCurrent()) {
              clearAuthIdentityState();
            }
            return;
          }
          const authClient = client;
          const readStoredSessionStatus = () => readClientSessionDetails(authClient);
          const discardMatchingStoredSession = async (
            match: AuthSessionRemovalMatch | null,
            canClear: () => boolean,
          ): Promise<boolean> => discardStoredSessionIfMatches(authClient, match, canClear);
          const reconcileSettledRestore = async (
            restored: Session | null,
            staleActualToken: string | null,
          ): Promise<void> => {
            const activeNow = activeSessionRef.current;
            if (activeNow) {
              const activeEpoch = authEpochRef.current;
              const storedRead = await readStoredSessionStatus();
              if (!storedRead.authoritative) {
                return;
              }
              const stored = storedRead.session;
              if (activeSessionRef.current !== activeNow) {
                return;
              }
              if (
                stored?.access_token === activeNow.access_token &&
                stored.user?.id === activeNow.user.id &&
                !isSessionExpired(stored)
              ) {
                void refreshActiveProfile(authClient, activeNow);
                void resumePendingCopy();
                return;
              }
              const restoredActive = await reassertActiveSessionStrict(
                authClient,
                activeNow,
                activeEpoch,
              );
              if (restoredActive === "restored") {
                void refreshActiveProfile(authClient, activeNow);
                void resumePendingCopy();
                return;
              }
              if (restoredActive === "failed") {
                const extraTokens: string[] = [];
                if (restored?.access_token) extraTokens.push(restored.access_token);
                if (target?.access_token) extraTokens.push(target.access_token);
                if (staleActualToken) extraTokens.push(staleActualToken);
                if (stored?.access_token && stored.access_token !== activeNow.access_token) {
                  extraTokens.push(stored.access_token);
                }
                await failClosedActiveIdentity(authClient, activeNow, activeEpoch, extraTokens);
              }
              return;
            }
            const ownedMatch = buildSessionRemovalMatch([restored, target], [staleActualToken]);
            if (authAttemptRef.current) {
              if (hasAuthSessionRemovalCriteria(ownedMatch)) {
                await discardMatchingStoredSession(
                  ownedMatch,
                  () => activeSessionRef.current === null,
                );
              }
              return;
            }
            // Recovery was interrupted or abandoned with no active identity and no pending
            // login: no stored session from this restore may survive to auto-login later.
            await discardMatchingStoredSession(
              null,
              () => activeSessionRef.current === null && authAttemptRef.current === null,
            );
          };

          const actualRead = await readStoredSessionStatus();
          if (!recoveryStillCurrent()) {
            return;
          }
          if (!actualRead.authoritative) {
            restorePreviousIdentityOnReadFailure();
            return;
          }
          let actual = actualRead.session;
          if (
            target &&
            actual?.user?.id &&
            actual.user.id !== target.user.id &&
            target.access_token &&
            target.refresh_token &&
            typeof authClient.auth.setSession === "function"
          ) {
            const staleActualToken = actual.access_token ?? null;
            let rawRestore: Promise<{
              data?: { session?: Session | null };
              error?: unknown;
            }> | null = null;
            try {
              rawRestore = Promise.resolve(
                authClient.auth.setSession({
                  access_token: target.access_token,
                  refresh_token: target.refresh_token,
                }),
              ) as Promise<{ data?: { session?: Session | null }; error?: unknown }>;
            } catch {
              rawRestore = null;
            }
            if (rawRestore) {
              const outcome = await withTimeoutOutcome(rawRestore, 1500);
              if (outcome.status === "timeout") {
                const entryId = ++lateRestoreSeqRef.current;
                lateRestoreEntriesRef.current.set(entryId, target.user.id);
                const reconcileLate = (restored: Session | null): void => {
                  lateRestoreEntriesRef.current.delete(entryId);
                  void reconcileSettledRestore(restored, staleActualToken).catch(() => undefined);
                };
                void rawRestore.then(
                  (value) => reconcileLate(value?.data?.session ?? null),
                  () => reconcileLate(null),
                );
                if (recoveryStillCurrent()) {
                  // Stop the loading state after the timeout; the continuation above still
                  // clears the late restored target or re-asserts a newer active login.
                  clearAuthIdentityState();
                }
                const staleMatch = buildSessionRemovalMatch(
                  [target],
                  [staleActualToken, target.access_token],
                );
                void discardMatchingStoredSession(
                  staleMatch,
                  () => activeSessionRef.current === null,
                ).catch(() => undefined);
                return;
              }
              const restoreError = outcome.status === "error" || Boolean(outcome.value?.error);
              const restoredSession =
                outcome.status === "ok" ? (outcome.value?.data?.session ?? null) : null;
              if (!recoveryStillCurrent()) {
                await reconcileSettledRestore(
                  restoreError ? null : restoredSession,
                  staleActualToken,
                );
                return;
              }
              if (
                !restoreError &&
                restoredSession?.user?.id === target.user.id &&
                restoredSession.access_token
              ) {
                const storedRead = await readStoredSessionStatus();
                if (!recoveryStillCurrent()) {
                  await reconcileSettledRestore(restoredSession, staleActualToken);
                  return;
                }
                if (!storedRead.authoritative) {
                  restorePreviousIdentityOnReadFailure();
                  return;
                }
                const stored = storedRead.session;
                const storedMatchesRestore =
                  stored?.user?.id === target.user.id &&
                  stored.access_token === restoredSession.access_token &&
                  !isSessionExpired(stored) &&
                  !isSessionExpired(restoredSession);
                if (storedMatchesRestore) {
                  actual = stored;
                } else {
                  const ownedMatch = buildSessionRemovalMatch(
                    [target, restoredSession],
                    [staleActualToken],
                  );
                  await discardMatchingStoredSession(ownedMatch, () => recoveryStillCurrent());
                  if (recoveryStillCurrent()) {
                    clearAuthIdentityState();
                    pushStatusToast("info", "请重新登录", "登录会话恢复失败，请重新认证后继续");
                  }
                  return;
                }
              } else {
                // The restore failed (error/timeout/mismatch): never trust any leftover stored
                // session from this attempt; clear it and require fresh authentication.
                const ownedMatch = buildSessionRemovalMatch(
                  [target, restoredSession],
                  [staleActualToken],
                );
                await discardMatchingStoredSession(ownedMatch, () => recoveryStillCurrent());
                if (recoveryStillCurrent()) {
                  clearAuthIdentityState();
                  pushStatusToast("info", "请重新登录", "登录会话恢复失败，请重新认证后继续");
                }
                return;
              }
            }
          }
          if (!recoveryStillCurrent()) {
            return;
          }
          if (target && actual?.user?.id === target.user.id) {
            await syncAuthSession(actual);
            return;
          }
          if (!recoveryStillCurrent()) {
            return;
          }
          if (actual?.user?.id) {
            await revokeStoredAuthSession(
              authClient,
              buildSessionRemovalMatch([actual], [actual.access_token]),
            );
            await discardMatchingStoredSession(buildSessionRemovalMatch([actual]), () =>
              recoveryStillCurrent(),
            );
          }
          if (recoveryStillCurrent()) {
            clearAuthIdentityState();
          }
        } finally {
          authRecoveryRef.current = null;
          // The recovery lock deliberately pauses pending copies while identity/storage
          // settle. Once unlocked, schedule any not-yet-dispatched pending action once for
          // the now-verified identity; the action ledger guarantees at-most-once dispatch.
          void resumePendingCopy();
        }
      })();
      authRecoveryRef.current = { promise };
      return promise;
    },
    [
      clearAuthIdentityState,
      commitQuotaState,
      discardStoredSessionIfMatches,
      failClosedActiveIdentity,
      pushStatusToast,
      reassertActiveSessionStrict,
      refreshActiveProfile,
      resumePendingCopy,
      syncAuthSession,
    ],
  );

  const handleStaleAuthResult = useCallback(
    async (client: SupabaseClient | null, result: AuthActionResult): Promise<void> => {
      if (!client || !result.ok || !result.session?.user) {
        return;
      }
      const staleSession = result.session;
      const staleToken = staleSession.access_token ?? "";
      const staleUserId = staleSession.user.id;
      const activeNow = activeSessionRef.current;
      if (activeNow && activeSessionTokenRef.current === staleToken) {
        return;
      }
      // Register the canceled/stale login identity immediately and retry its cleanup through
      // the storage-layer atomic primitive/tombstone, independently of fragile renderer
      // reads. Even a transient read error cannot let this session survive a remount/new SDK.
      await revokeStoredAuthSession(
        client,
        buildSessionRemovalMatch([staleSession], staleToken ? [staleToken] : []),
      );
      if (activeNow) {
        const activeEpoch = authEpochRef.current;
        const storedRead = await readClientSessionDetails(client);
        if (!storedRead.authoritative) {
          // Fail closed: never treat a read failure as the active session vanishing.
          return;
        }
        const stored = storedRead.session;
        const stillActive = activeSessionRef.current;
        if (stillActive) {
          if (
            stored?.access_token === stillActive.access_token &&
            stored.user?.id === stillActive.user.id &&
            !isSessionExpired(stored)
          ) {
            void refreshActiveProfile(client, stillActive);
            void resumePendingCopy();
            return;
          }
          const restored = await reassertActiveSessionStrict(client, stillActive, activeEpoch);
          if (restored === "failed") {
            await failClosedActiveIdentity(client, stillActive, activeEpoch, [staleToken]);
          } else if (restored === "restored") {
            void refreshActiveProfile(client, stillActive);
            void resumePendingCopy();
          }
        }
        return;
      }
      if (authRecoveryRef.current) {
        // An in-flight recovery owns storage reconciliation for the active target.
        return;
      }
      const actualRead = await readClientSessionDetails(client);
      if (!actualRead.authoritative) {
        return;
      }
      const actual = actualRead.session;
      const activeAfterRead = activeSessionRef.current;
      if (activeAfterRead || authRecoveryRef.current) {
        if (activeAfterRead && !authRecoveryRef.current && actual?.access_token === staleToken) {
          const activeEpoch = authEpochRef.current;
          const restored = await reassertActiveSessionStrict(client, activeAfterRead, activeEpoch);
          if (restored === "failed") {
            await failClosedActiveIdentity(client, activeAfterRead, activeEpoch, [staleToken]);
          } else if (restored === "restored") {
            void refreshActiveProfile(client, activeAfterRead);
            void resumePendingCopy();
          }
        }
        return;
      }
      if (!actual?.user?.id) {
        return;
      }
      const actualToken = actual.access_token ?? "";
      const staleRemovalMatch = buildSessionRemovalMatch([staleSession], [staleToken]);
      const matchesStaleLineage =
        hasAuthSessionRemovalCriteria(staleRemovalMatch) &&
        doesSessionMatchRemoval(actual, staleRemovalMatch);
      const pendingNow = authAttemptRef.current;
      if (!matchesStaleLineage && !(!pendingNow && actual.user.id === staleUserId)) {
        return;
      }
      const cleanupEpoch = authEpochRef.current;
      // Re-read storage immediately before local cleanup and match the stale session
      // lineage (userId + JWT session_id / tokens) so a rotated stale session A' is still
      // cleared while a narrower race cannot delete a freshly written C login.
      const cleanupMatch = matchesStaleLineage
        ? staleRemovalMatch
        : buildSessionRemovalMatch([actual], [actualToken]);
      await discardStoredSessionIfMatches(
        client,
        cleanupMatch,
        () =>
          activeSessionRef.current === null &&
          authEpochRef.current === cleanupEpoch &&
          (matchesStaleLineage || !authAttemptRef.current),
      );
      if (
        !activeSessionRef.current &&
        !authAttemptRef.current &&
        !authRecoveryRef.current &&
        authEpochRef.current === cleanupEpoch
      ) {
        clearAuthIdentityState();
      }
    },
    [
      clearAuthIdentityState,
      discardStoredSessionIfMatches,
      failClosedActiveIdentity,
      reassertActiveSessionStrict,
      refreshActiveProfile,
      resumePendingCopy,
    ],
  );

  const beginAuthAttempt = useCallback(
    (email: string | null, kind: string) => {
      // Any interactive login attempt supersedes startup bootstrap trust: a late SDK
      // SIGNED_IN or delayed startup readback must no longer be accepted as a trusted
      // bootstrap session.
      bootstrapEpochRef.current += 1;
      const previous = authAttemptRef.current;
      const mustResetUnsettledSync =
        previous?.syncStarted === true || syncInFlightRef.current !== null;
      const id = ++authAttemptSeqRef.current;
      authAttemptRef.current = {
        id,
        email: email ? email.trim().toLowerCase() : null,
        kind,
        syncStarted: false,
      };
      authAttemptsInFlightRef.current.add(id);
      if (mustResetUnsettledSync) {
        clearAuthIdentityState();
      } else {
        authEpochRef.current += 1;
        syncRequestSeqRef.current += 1;
        setPublishRequest(null);
      }
      return id;
    },
    [clearAuthIdentityState],
  );

  const completeAuthAttempt = useCallback(
    async (
      attemptId: number,
      client: SupabaseClient | null,
      result: AuthActionResult,
    ): Promise<AuthActionResult> => {
      if (attemptId !== authAttemptSeqRef.current || authAttemptRef.current?.id !== attemptId) {
        if (result.ok) {
          await handleStaleAuthResult(client, result);
          return { ok: false, message: "登录状态已变化，请重新登录" };
        }
        if (!activeSessionRef.current && !authAttemptRef.current && !authRecoveryRef.current) {
          await cleanupFailedLoginAttempt(attemptId, client, null);
        }
        return result;
      }
      if (result.ok && result.session) {
        const synced = await syncAuthSession(result.session, { attemptId });
        if (!synced) {
          await cleanupFailedLoginAttempt(attemptId, client, result.session);
          return { ok: false, message: "登录状态已变化，请重新登录" };
        }
        return result;
      }
      if (!result.ok) {
        await cleanupFailedLoginAttempt(attemptId, client, result.session ?? null);
      }
      return result;
    },
    [cleanupFailedLoginAttempt, handleStaleAuthResult, syncAuthSession],
  );

  const handleAuthDialogClose = useCallback(() => {
    const pending = authAttemptRef.current;
    if (!pending) {
      // Merely opening/closing the auth dialog (e.g. the login-required prompt opened by a
      // pending copy or the account button) is not a login attempt cancellation: preserve
      // both the startup trust generation (so a valid delayed persisted session can still
      // sync) and any pending copy action (closing the prompt is not revoking a login).
      setAuthDialogOpen(false);
      return;
    }
    bootstrapEpochRef.current += 1;
    if (pending.syncStarted && profileReadyRef.current) {
      // The login already reached a verified profile; a forced close from resume/copy
      // must not roll back the completed session.
      setAuthDialogOpen(false);
      return;
    }
    authAttemptSeqRef.current += 1;
    authAttemptRef.current = null;
    if (pending.syncStarted) {
      clearAuthIdentityState();
      const canceledEpoch = authEpochRef.current;
      const client = supabaseRef.current;
      if (client) {
        void (async () => {
          try {
            if (authEpochRef.current !== canceledEpoch) {
              return;
            }
            if (profileReadyRef.current || activeSessionRef.current || authAttemptRef.current) {
              return;
            }
            const stored = await readClientSession(client);
            if (!stored?.user?.id) {
              return;
            }
            await revokeStoredAuthSession(
              client,
              buildSessionRemovalMatch([stored], [stored.access_token ?? ""]),
            );
            await discardStoredSessionIfMatches(
              client,
              buildSessionRemovalMatch([stored]),
              () =>
                authEpochRef.current === canceledEpoch &&
                !profileReadyRef.current &&
                !activeSessionRef.current &&
                !authAttemptRef.current,
            );
          } catch {
            // Best-effort cleanup of a canceled login session.
          }
        })();
      }
    } else {
      authEpochRef.current += 1;
      syncRequestSeqRef.current += 1;
      setPublishRequest(null);
    }
    setAuthDialogOpen(false);
  }, [clearAuthIdentityState, discardStoredSessionIfMatches]);
  handleAuthDialogCloseRef.current = handleAuthDialogClose;

  const handleCopyRequest = useCallback(
    async (input: CopyRequestInput) => {
      const gate = gateCopyRequest(quotaStateRef.current, input);
      latestCopyActionIdRef.current = gate.pending.actionId;
      if (gate.kind === "login-required") {
        commitQuotaState(() => gate.state);
        setAuthDialogOpen(true);
        pushStatusToast("info", "登录后自动继续复制", gate.message);
        return;
      }
      const pending = gate.pending;
      // A manual authenticated copy becomes the current pending action immediately: it
      // supersedes any older un-dispatched pending action (so a later resume cannot replay
      // the old one) and lets a single-flight-busy request drain after the current owner.
      commitQuotaState(
        (prev) => (prev.pending?.actionId === pending.actionId ? prev : { ...prev, pending }),
        { bumpVersion: false },
      );
      await runCopyGuarded(`copy:${pending.actionId}`, async () => {
        if (copyActionLedgerRef.current.has(pending.actionId)) {
          return;
        }
        const verified = await resolveCopyIdentity();
        if (!verified.ok) {
          // Only the still-current, latest un-settled copy action may apply a verification
          // failure writeback. A superseded older click must never overwrite a newer pending
          // action (or resurrect itself after the newer action settled).
          if (latestCopyActionIdRef.current !== pending.actionId) {
            return;
          }
          if (copyActionLedgerRef.current.has(pending.actionId)) {
            return;
          }
          commitQuotaState((prev) => {
            if (prev.pending?.actionId !== pending.actionId) {
              return prev;
            }
            return prev.authenticated && prev.userId ? { ...prev, pending } : prev;
          });
          if (quotaStateRef.current.pending?.actionId !== pending.actionId) {
            return;
          }
          pushStatusToast("info", "登录状态正在确认", "请稍候后再复制，当前参数已暂存");
          return;
        }
        const { identity } = verified;
        const result = await executeQuotaCopy(quotaStateRef.current, pending, {
          client: supabaseRef.current as unknown as SupabaseRpcLike | null,
          writeClipboard: writeClipboardText,
          isOnline: () => typeof navigator === "undefined" || navigator.onLine !== false,
          accessToken: identity.accessToken,
          verifyIdentity: () => verifyCopyIdentityCurrent(identity),
          beforeConsume: () => {
            markCopyActionDispatched(pending.actionId);
          },
        });
        finalizeCopyResult(pending, identity, result);
      });
    },
    [
      commitQuotaState,
      finalizeCopyResult,
      markCopyActionDispatched,
      pushStatusToast,
      resolveCopyIdentity,
      runCopyGuarded,
      verifyCopyIdentityCurrent,
    ],
  );

  const handleSendEmailOtp = useCallback(async (email: string): Promise<AuthActionResult> => {
    const client = supabaseRef.current;
    if (!client) {
      return { ok: false, message: SUPABASE_UNCONFIGURED_MESSAGE };
    }
    // Requesting an email OTP supersedes startup bootstrap trust only after local validation
    // passes and an actual OTP request is about to be sent: invalid email input (zero requests)
    // must not invalidate a delayed valid persisted session A.
    return sendEmailOtp(client, email, () => {
      bootstrapEpochRef.current += 1;
    });
  }, []);

  const handleVerifyEmailOtp = useCallback(
    async (email: string, token: string): Promise<AuthActionResult> => {
      const client = supabaseRef.current;
      if (!client) {
        return { ok: false, message: SUPABASE_UNCONFIGURED_MESSAGE };
      }
      const attemptId = beginAuthAttempt(email, "otp");
      try {
        const result = await verifyEmailOtp(client, email, token);
        return await completeAuthAttempt(attemptId, client, result);
      } finally {
        authAttemptsInFlightRef.current.delete(attemptId);
        if (authAttemptRef.current?.id === attemptId) {
          authAttemptRef.current = null;
        }
        if (
          authAttemptsInFlightRef.current.size === 0 &&
          !authAttemptRef.current &&
          !authRecoveryRef.current
        ) {
          void resumePendingCopy();
        }
      }
    },
    [beginAuthAttempt, completeAuthAttempt, resumePendingCopy],
  );

  const handlePasswordSignIn = useCallback(
    async (email: string, password: string): Promise<AuthActionResult> => {
      const client = supabaseRef.current;
      if (!client) {
        return { ok: false, message: SUPABASE_UNCONFIGURED_MESSAGE };
      }
      const attemptId = beginAuthAttempt(email, "password");
      try {
        const result = await signInWithPassword(client, email, password);
        return await completeAuthAttempt(attemptId, client, result);
      } finally {
        authAttemptsInFlightRef.current.delete(attemptId);
        if (authAttemptRef.current?.id === attemptId) {
          authAttemptRef.current = null;
        }
        if (
          authAttemptsInFlightRef.current.size === 0 &&
          !authAttemptRef.current &&
          !authRecoveryRef.current
        ) {
          void resumePendingCopy();
        }
      }
    },
    [beginAuthAttempt, completeAuthAttempt, resumePendingCopy],
  );

  const handlePasswordSignUp = useCallback(
    async (email: string, password: string): Promise<AuthActionResult> => {
      const client = supabaseRef.current;
      if (!client) {
        return { ok: false, message: SUPABASE_UNCONFIGURED_MESSAGE };
      }
      const attemptId = beginAuthAttempt(email, "signup");
      try {
        const result = await signUpWithPassword(client, email, password);
        return await completeAuthAttempt(attemptId, client, result);
      } finally {
        authAttemptsInFlightRef.current.delete(attemptId);
        if (authAttemptRef.current?.id === attemptId) {
          authAttemptRef.current = null;
        }
        if (
          authAttemptsInFlightRef.current.size === 0 &&
          !authAttemptRef.current &&
          !authRecoveryRef.current
        ) {
          void resumePendingCopy();
        }
      }
    },
    [beginAuthAttempt, completeAuthAttempt, resumePendingCopy],
  );

  const handleGitHubSignIn = useCallback(async (): Promise<AuthActionResult> => {
    const client = supabaseRef.current;
    if (!client) {
      return { ok: false, message: SUPABASE_UNCONFIGURED_MESSAGE };
    }
    if (!hasHostBridge()) {
      return { ok: false, message: "桌面端桥接不可用，无法发起 GitHub 登录" };
    }
    const attemptId = beginAuthAttempt(null, "github");
    try {
      const result = await signInWithGitHub(client, getHostBridge().auth);
      return await completeAuthAttempt(attemptId, client, result);
    } finally {
      authAttemptsInFlightRef.current.delete(attemptId);
      if (authAttemptRef.current?.id === attemptId) {
        authAttemptRef.current = null;
      }
      if (
        authAttemptsInFlightRef.current.size === 0 &&
        !authAttemptRef.current &&
        !authRecoveryRef.current
      ) {
        void resumePendingCopy();
      }
    }
  }, [beginAuthAttempt, completeAuthAttempt, resumePendingCopy]);

  const handleCancelGitHub = useCallback(async () => {
    bootstrapEpochRef.current += 1;
    const pending = authAttemptRef.current;
    let canceledEpoch = authEpochRef.current;
    if (pending) {
      authAttemptSeqRef.current += 1;
      authAttemptRef.current = null;
      if (pending.syncStarted) {
        clearAuthIdentityState();
      } else {
        authEpochRef.current += 1;
        syncRequestSeqRef.current += 1;
        setPublishRequest(null);
      }
      canceledEpoch = authEpochRef.current;
    }
    if (hasHostBridge()) {
      await cancelGitHubSignIn(getHostBridge().auth);
    }
    const client = supabaseRef.current;
    if (!client || authEpochRef.current !== canceledEpoch) {
      return;
    }
    try {
      const actualSession = await readClientSession(client);
      if (authEpochRef.current !== canceledEpoch) {
        return;
      }
      const actualId = actualSession?.user?.id ?? null;
      if (actualId && activeSessionRef.current?.user.id !== actualId) {
        void handleUnexpectedSession(client, actualId, { silent: true });
      }
    } catch {
      // A late exchange result or auth event will reconcile the same session.
    }
  }, [clearAuthIdentityState, handleUnexpectedSession]);

  const performSignOut = useCallback(
    async (logoutEmbedded: boolean) => {
      bootstrapEpochRef.current += 1;
      authAttemptSeqRef.current += 1;
      authAttemptRef.current = null;
      authEpochRef.current += 1;
      syncRequestSeqRef.current += 1;
      profileReadyRef.current = false;
      activeSessionRef.current = null;
      activeSessionTokenRef.current = "";
      setPublishRequest(null);
      const client = supabaseRef.current;
      const bridge = hasHostBridge() ? getHostBridge() : null;
      if (logoutEmbedded && bridge?.officialView) {
        try {
          await bridge.officialView.clearSession();
        } catch {
          // Embedded session cleanup is best-effort; desktop sign-out must still complete.
        }
      }
      await signOutAccount(client, bridge ? () => bridge.auth.storageClear() : null);
      setAuthStatus("unauthenticated");
      setAccountPopoverOpen(false);
      setAuthDialogOpen(false);
      setZeroQuotaOpen(false);
      setSignOutConfirmOpen(false);
      setPublishRequest(null);
      commitQuotaState((prev) =>
        createInitialQuotaState({
          offline: prev.offline,
          storageMode: prev.storageMode,
          pending: null,
        }),
      );
      pushStatusToast(
        "info",
        "已退出登录",
        logoutEmbedded
          ? "已同时退出内嵌工坊；本地暗房与已有素材不受影响"
          : "本地暗房与已有素材不受影响",
      );
    },
    [commitQuotaState, pushStatusToast],
  );

  const handleSignOut = useCallback(() => {
    setAccountPopoverOpen(false);
    setSignOutConfirmOpen(true);
  }, []);

  useEffect(() => {
    if (!hasHostBridge()) return;
    const bridge = getHostBridge();
    if (!bridge.catalog) return;
    let active = true;
    void bridge.catalog
      .getStatus()
      .then((next) => {
        if (active) setCatalogStatus(next);
      })
      .catch(() => undefined);
    const unsubscribe = bridge.catalog.onStatusChange((next) => {
      if (active) setCatalogStatus(next);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useOverlayLayer(accountPopoverOpen, "host-account-popover", () => setAccountPopoverOpen(false));
  useOverlayLayer(signOutConfirmOpen, "host-signout-confirm", () => setSignOutConfirmOpen(false));

  useEffect(() => {
    const client = supabaseRef.current;
    let disposed = false;
    let unsubscribe: (() => void) | null = null;
    const updateOnlineState = () => {
      if (typeof navigator === "undefined") {
        return;
      }
      const offline = navigator.onLine === false;
      commitQuotaState((prev) => (prev.offline === offline ? prev : { ...prev, offline }), {
        bumpVersion: false,
      });
    };
    window.addEventListener("online", updateOnlineState);
    window.addEventListener("offline", updateOnlineState);

    if (!client) {
      setAuthStatus("unauthenticated");
      return () => {
        disposed = true;
        window.removeEventListener("online", updateOnlineState);
        window.removeEventListener("offline", updateOnlineState);
      };
    }

    // Register the auth listener before any storage readback/initial sync so SDK
    // initialization refresh/cleanup events (SIGNED_OUT, TOKEN_REFRESHED, INITIAL_SESSION)
    // are never missed while the initial read or profile sync is in flight.
    // `bootstrapComplete` marks the end of the initial persisted-session readback. Before
    // that boundary the real SDK's initialize() may deliver a SIGNED_IN for a valid
    // persisted session before our readback establishes the active identity; such a
    // bootstrap SIGNED_IN is a trusted session event (coordinated through syncAuthSession),
    // not an unexpected late/external session that may delete the stored session.
    let bootstrapComplete = false;
    const bootstrapEpoch = bootstrapEpochRef.current;
    const isBootstrapEpochCurrent = () => bootstrapEpochRef.current === bootstrapEpoch;
    const { data: subscription } = client.auth.onAuthStateChange((event, session) => {
      if (disposed) {
        return;
      }
      if (event === "SIGNED_OUT") {
        if (authRecoverySigningOutRef.current) {
          return;
        }
        authEpochRef.current += 1;
        syncRequestSeqRef.current += 1;
        profileReadyRef.current = false;
        activeSessionRef.current = null;
        activeSessionTokenRef.current = "";
        setPublishRequest(null);
        setAuthStatus("unauthenticated");
        commitQuotaState((prev) =>
          createInitialQuotaState({
            offline: prev.offline,
            storageMode: prev.storageMode,
            pending: null,
          }),
        );
        return;
      }
      const user = session?.user;
      if (!user) {
        return;
      }
      if (event === "SIGNED_IN") {
        for (const targetUserId of lateRestoreEntriesRef.current.values()) {
          if (targetUserId === user.id) {
            // A timed-out recovery setSession is still settling; its continuation will
            // clear this stale target session or re-assert the newer active session.
            return;
          }
        }
      }
      const active = activeSessionRef.current;
      if (active && active.user.id === user.id) {
        const token = session.access_token ?? "";
        const tokenChanged = activeSessionTokenRef.current !== token;
        if (
          tokenChanged &&
          (event === "SIGNED_IN" || event === "TOKEN_REFRESHED") &&
          isDifferentAuthSessionLineage(active, session)
        ) {
          if (authAttemptRef.current) {
            // Only completeAuthAttempt for the current login attempt may claim a new-session
            // result; an SDK event from a superseded/canceled attempt must not overwrite the
            // active identity while the current attempt is still settling.
            return;
          }
          // A late/canceled same-account login carries a different access token/session_id
          // lineage: register its revocation and restore the released active session C
          // instead of swapping the UI/storage/SDK to the stale session.
          void handleStaleAuthResult(client, {
            ok: true,
            message: "登录状态已变化，请重新登录",
            session,
          });
          return;
        }
        if (
          event === "TOKEN_REFRESHED" ||
          event === "USER_UPDATED" ||
          (event === "SIGNED_IN" && tokenChanged)
        ) {
          if (profileReadyRef.current) {
            authEpochRef.current += 1;
            setPublishRequest(null);
          }
          activeSessionRef.current = session;
          activeSessionTokenRef.current = token;
          if (event === "SIGNED_IN" && profileReadyRef.current) {
            void refreshActiveProfile(client, session);
          }
        }
        return;
      }
      if (authAttemptRef.current) {
        // Login attempts are completed only by their own result (completeAuthAttempt),
        // never by wildcard-matching a SIGNED_IN event to a pending GitHub/password attempt.
        return;
      }
      if (authRecoveryRef.current) {
        return;
      }
      const bootstrapTrusted = isBootstrapEpochCurrent() && !bootstrapComplete;
      const bootstrapSignedIn = event === "SIGNED_IN" && bootstrapTrusted;
      if (event === "INITIAL_SESSION" || event === "TOKEN_REFRESHED" || bootstrapSignedIn) {
        if (!isBootstrapEpochCurrent()) {
          // Interactive login/cancel/sign-out superseded the original startup generation:
          // an INITIAL_SESSION/TOKEN_REFRESHED/SIGNED_IN event from a canceled/stale attempt
          // is never trusted as a bootstrap session.
          void handleUnexpectedSession(client, user.id);
          return;
        }
        if (activeSessionRef.current || quotaStateRef.current.authenticated) {
          void handleUnexpectedSession(client, user.id);
          return;
        }
        // A successful SDK refresh (including one started from an expired persisted
        // session at startup) or the SDK's initialize() recovery of a valid persisted
        // session establishes the session normally. Expired sessions are still rejected
        // synchronously at the syncAuthSession entry.
        void syncAuthSession(session);
        return;
      }
      // A late/canceled login or external session event not initiated by the active attempt.
      void handleUnexpectedSession(client, user.id);
    });
    unsubscribe = () => {
      subscription.subscription.unsubscribe();
    };

    void (async () => {
      if (hasHostBridge()) {
        try {
          const status = await getHostBridge().auth.storageStatus();
          if (!disposed) {
            commitQuotaState((prev) => ({ ...prev, storageMode: status.mode }), {
              bumpVersion: false,
            });
          }
        } catch {
          // Keep default status; storage adapter degrades gracefully.
        }
      }
      try {
        const initialRead = await readClientSessionDetails(client);
        if (disposed) {
          return;
        }
        if (!isBootstrapEpochCurrent() || authAttemptRef.current) {
          // An interactive login attempt/cancel superseded this startup generation: a late
          // initial readback must never be treated as a trusted startup session or clobber
          // the interactive flow's identity/storage state.
          return;
        }
        if (!initialRead.authoritative) {
          // Transient readback failure (IPC error/unparseable slot): keep bootstrap trust
          // open rather than marking initialization complete. A later SDK initialize()
          // event carrying a valid persisted session is then reconciled normally instead
          // of being treated as an unexpected late session and cleaned up.
          if (
            !activeSessionRef.current &&
            !quotaStateRef.current.authenticated &&
            !authAttemptRef.current
          ) {
            setAuthStatus("unauthenticated");
          }
          return;
        }
        // Authoritative initial readback is now complete: subsequent SIGNED_IN events (late
        // logins, external session switches) are reconciled through unexpected-session
        // recovery again instead of being trusted as bootstrap events.
        bootstrapComplete = true;
        const initialSession = initialRead.session;
        if (initialSession?.user) {
          if (isSessionExpired(initialSession)) {
            // Do not sync an expired persisted session as authenticated (it must never
            // surface as authenticated Free 0). Keep the raw slot untouched for the SDK to
            // refresh/clean up and reconcile through the auth listener; do not clobber a
            // valid session that an auth event already established.
            if (
              !activeSessionRef.current &&
              !quotaStateRef.current.authenticated &&
              !authAttemptRef.current
            ) {
              clearAuthIdentityState();
            }
          } else {
            const active = activeSessionRef.current;
            const initialToken = initialSession.access_token ?? "";
            if (
              active &&
              (active.user.id !== initialSession.user.id ||
                activeSessionTokenRef.current !== initialToken)
            ) {
              // An early bootstrap auth event established a newer/different active session
              // while this readback was in flight: never overwrite it with a stale readback.
              return;
            }
            if (
              active &&
              active.user.id === initialSession.user.id &&
              activeSessionTokenRef.current === initialToken
            ) {
              // Already synced from the same bootstrap session event; nothing to redo.
              return;
            }
            await syncAuthSession(initialSession);
          }
        } else if (
          !activeSessionRef.current &&
          !quotaStateRef.current.authenticated &&
          !authAttemptRef.current
        ) {
          // A bootstrap SIGNED_IN event may already have established the validated
          // session while this read returned nothing/stale; never clobber it.
          setAuthStatus("unauthenticated");
        }
      } catch (error) {
        if (!disposed && isBootstrapEpochCurrent() && !authAttemptRef.current) {
          // Keep bootstrap trust open on failure so delayed SDK initialization events can
          // still establish the valid persisted session.
          bootstrapComplete = false;
          if (
            !activeSessionRef.current &&
            !quotaStateRef.current.authenticated &&
            !authAttemptRef.current
          ) {
            setAuthStatus("unauthenticated");
          }
          pushStatusToast("error", "读取账号会话失败", normalizeSupabaseError(error).message);
        }
      }
    })();

    return () => {
      disposed = true;
      unsubscribe?.();
      window.removeEventListener("online", updateOnlineState);
      window.removeEventListener("offline", updateOnlineState);
    };
  }, [
    clearAuthIdentityState,
    commitQuotaState,
    handleStaleAuthResult,
    handleUnexpectedSession,
    pushStatusToast,
    refreshActiveProfile,
    syncAuthSession,
  ]);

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
    setTrashedItems([]);
    setStudioReference(null);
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

        if (legacyShell) {
          setSelectedComponentSlug((prev) =>
            prev && compList.some((c) => c.slug === prev) ? prev : (compList[0]?.slug ?? ""),
          );
        } else {
          const restored = restoreStudioSelection(
            batchSession?.vaultInstanceKey ?? "",
            Boolean(status.createdThisSession),
            compList,
          );
          selectedComponentSlugRef.current = restored;
          setSelectedComponentSlug(restored);
        }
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
    [legacyShell, pushStatusToast, refreshKeyStatuses],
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
  const selectedMeta = components.find((c) => c.slug === selectedComponentSlug);
  const selectedComponentVersion = selectedMeta?.version ?? 0;
  const selectedInstance = selectedMeta?.instanceUid;
  useEffect(() => {
    if (
      activeView !== "studio" ||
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
      existingDetail.meta.instanceUid === selectedInstance &&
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
  }, [
    activeView,
    selectedComponentSlug,
    selectedComponentVersion,
    selectedInstance,
    currentSession,
  ]);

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
          setActiveView("vault");
          if (action.slug) {
            setActiveTasteSlug(action.slug);
          }
          setTuneDrawerOpen(true);
          break;
        case "view-components":
          setActiveView("studio");
          if (action.slug) {
            if (!legacyShell) {
              const target = componentsRef.current.find((item) => item.slug === action.slug);
              if (target)
                rememberStudioSelection(sessionRef.current?.vaultInstanceKey ?? "", target);
            }
            setSelectedComponentSlug(action.slug);
          }
          break;
        case "view-settings":
          setSettingsDrawerOpen(true);
          break;
        case "view-board":
          setActiveView("vault");
          setVaultSelectionRequest({
            selection: { kind: "folder", slug: action.slug },
            nonce: Date.now(),
          });
          break;
        case "view-inspiration":
          setActiveView("vault");
          if (action.id) {
            setInspectorId(action.id);
          }
          break;
        case "view-inbox-or-all":
          setActiveView("vault");
          setScope(action.boardSlug ? { kind: "board", slug: action.boardSlug } : { kind: "all" });
          if (action.boardSlug) {
            setVaultSelectionRequest({
              selection: { kind: "folder", slug: action.boardSlug },
              nonce: Date.now(),
            });
          }
          break;
      }
    });
  }, [legacyShell]);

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

  // Derived filtered items (never truncated by 60-item page size)
  const hasDemoBoard = useMemo(() => boards.some((b) => isDemoBoard(b)), [boards]);

  const useSupplementalForDisplay = Boolean(
    searchQuery.trim() || activeColorFilter || dimensionFilter || scope.kind !== "all",
  );

  const gallerySourceInspirations = useMemo(() => {
    if (motionItems.length === 0) {
      return allInspirations;
    }
    const loadedIds = new Set(allInspirations.map((item) => item.id));
    const extra = motionItems.filter((item) => !loadedIds.has(item.id) && !item.trashedAt);
    return extra.length === 0 ? allInspirations : [...allInspirations, ...extra];
  }, [allInspirations, motionItems]);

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
  const visibleInspirations = displayedInspirations;
  displayedInspirationsRef.current = visibleInspirations;

  // Living Ribbon palette dots (aggregated from personal corpus, precomputed HEX)
  const personalCorpus = useMemo(
    () => allInspirations.filter((item) => item.isDemo !== true),
    [allInspirations],
  );
  personalCorpusRef.current = personalCorpus;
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
      const fableTarget = fableImportFolderRef.current;
      const target =
        fableTarget !== undefined
          ? resolveImportTarget(
              fableTarget ? { kind: "board", slug: fableTarget } : { kind: "all" },
              activeBoards,
            )
          : resolveImportTarget(sanitizeScopeForBoards(scope, activeBoards), activeBoards);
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
          void prepareVaultImportFiles(dropped).then((prepared) => {
            for (const error of prepared.errors) {
              pushStatusToast("error", "HTML 导入失败", error);
            }
            if (prepared.files.length > 0) {
              void importFiles(prepared.files, "drop");
            }
          });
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
  }, [importFiles, pushStatusToast]);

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
  const getBlobUrl = useCallback(
    (sha256: string) =>
      hasHostBridge() ? resolveBlobUrl(getHostBridge(), sha256, mediaSessionKey) : "",
    [mediaSessionKey],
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

  const handleOpenQuickLookByItem = useCallback((item: InspirationViewItem | { id: string }) => {
    const idx = displayedInspirationsRef.current.findIndex((x) => x.id === item.id);
    setQuickLookItemId(item.id);
    setQuickLookFallbackIndex(Math.max(idx, 0));
    setQuickLookOpen(true);
  }, []);

  const handleVaultLoadMore = useCallback(() => {
    if (loadingMoreInspirations || loadingMoreMotion) return;
    if (motionHasMore && !hasMoreInspirations) {
      void loadMoreMotionInspirations();
      return;
    }
    void loadMoreInspirations();
  }, [
    hasMoreInspirations,
    loadMoreInspirations,
    loadMoreMotionInspirations,
    loadingMoreInspirations,
    loadingMoreMotion,
    motionHasMore,
  ]);

  const handleSelectComponentSlug = useCallback(
    (slug: string) => {
      const meta = componentsRef.current.find((item) => item.slug === slug);
      if (slug && !meta) return;
      if (!legacyShell)
        rememberStudioSelection(sessionRef.current?.vaultInstanceKey ?? "", meta ?? null);
      selectedComponentSlugRef.current = slug;
      setSelectedComponentSlug(slug);
    },
    [legacyShell],
  );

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
      if (!legacyShell)
        rememberStudioSelection(sessionRef.current?.vaultInstanceKey ?? "", detail.meta);
      selectedComponentSlugRef.current = detail.meta.slug;
      selectedComponentDetailRef.current = detail;
      setSelectedComponentSlug(detail.meta.slug);
      setSelectedComponentDetail(detail);
    },
    [legacyShell],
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

  // ---------------------------------------------------------------------------
  // Bower Next 4-view orchestration: Vault three-column, Explore -> Lab, Studio 50/50
  // ---------------------------------------------------------------------------
  const handleViewChange = useCallback((nextView: BowerNextView) => {
    setActiveView(nextView);
    if (nextView === "vault") {
      setFableView("vault");
      writeFableView("vault");
    } else if (nextView === "studio") {
      setFableView("studio");
      writeFableView("studio");
    } else {
      setFableView("effects");
      writeFableView("effects");
    }
  }, []);

  const handleFableNavigate = useCallback((next: FablePage) => {
    setFableView(next);
    writeFableView(next);
    if (next === "vault") {
      setActiveView("vault");
    } else if (next === "effects") {
      setActiveView("explore");
    } else if (next === "studio") {
      setActiveView("studio");
    }
  }, []);

  const handleOpenEffect = useCallback((effectId: string) => {
    setActiveEffectId(effectId);
    setFableView("effects");
    writeFableView("effects");
    setActiveView("lab");
  }, []);

  const getPublicationContext = useCallback((): PublicationContext => {
    const slug = selectedComponentSlugRef.current;
    const meta = componentsRef.current.find((entry) => entry.slug === slug);
    const quota = quotaStateRef.current;
    const publishIdentityReady = quota.authenticated && profileReadyRef.current;
    return {
      source: publicationSourceRef.current,
      userId: publishIdentityReady ? quota.userId : null,
      authEpoch: authEpochRef.current,
      session: sessionRef.current,
      slug,
      version: meta?.version ?? 0,
      instanceUid: meta?.instanceUid,
    };
  }, []);
  const openPublishDrawer = useCallback(() => {
    const current = getPublicationContext();
    if (!current.source) {
      pushStatusToast("info", "请先打开本地组件或特效", "内置开关请先另存为新组件");
      return;
    }
    setPublishRequest(current);
  }, [getPublicationContext, pushStatusToast]);
  useEffect(() => {
    if (
      publishRequest &&
      (publishRequest.userId !==
        (quotaState.authenticated && profileReadyRef.current ? quotaState.userId : null) ||
        publishRequest.session?.vaultInstanceKey !== currentSession?.vaultInstanceKey ||
        publishRequest.session?.vaultEpoch !== currentSession?.vaultEpoch ||
        (publishRequest.source?.kind === "workshop" &&
          (publishRequest.slug !== selectedComponentSlug ||
            publishRequest.version !== selectedComponentVersion ||
            publishRequest.instanceUid !== selectedInstance)))
    )
      setPublishRequest(null);
  }, [
    publishRequest,
    quotaState.authenticated,
    quotaState.userId,
    currentSession,
    selectedComponentSlug,
    selectedComponentVersion,
    selectedInstance,
  ]);

  const isPublishIdentityCurrent = useCallback(
    (identity: { userId: string; accessToken: string; epoch: number }): boolean =>
      authEpochRef.current === identity.epoch &&
      authAttemptsInFlightRef.current.size === 0 &&
      profileReadyRef.current &&
      quotaStateRef.current.authenticated &&
      quotaStateRef.current.userId === identity.userId &&
      activeSessionRef.current?.user.id === identity.userId &&
      activeSessionTokenRef.current === identity.accessToken,
    [],
  );

  const verifyPublishIdentity = useCallback(
    async (
      expectedUserId: string,
      expectedEpoch: number | undefined,
      client: SupabaseClient,
    ): Promise<
      | { ok: true; identity: { userId: string; accessToken: string; epoch: number } }
      | { ok: false; actualUserId: string | null; readFailed?: boolean }
    > => {
      const state = quotaStateRef.current;
      if (
        !state.authenticated ||
        state.userId !== expectedUserId ||
        expectedEpoch !== authEpochRef.current ||
        !profileReadyRef.current ||
        authAttemptsInFlightRef.current.size > 0
      ) {
        return { ok: false, actualUserId: state.userId };
      }
      let actualSession: Session | null = null;
      let readFailed = false;
      try {
        const read = await readClientSessionDetails(client);
        actualSession = read.session;
        readFailed = read.readFailed;
      } catch {
        actualSession = null;
        readFailed = true;
      }
      if (readFailed) {
        // A storage read failure is an uncertain verification result, not a different
        // account/session: fail closed without triggering unexpected-session cleanup of A.
        return { ok: false, actualUserId: state.userId, readFailed: true };
      }
      const actualUserId = actualSession?.user?.id ?? null;
      const after = quotaStateRef.current;
      if (
        actualUserId !== expectedUserId ||
        expectedEpoch !== authEpochRef.current ||
        !profileReadyRef.current ||
        !after.authenticated ||
        after.userId !== expectedUserId ||
        authAttemptsInFlightRef.current.size > 0 ||
        activeSessionRef.current?.user.id !== expectedUserId ||
        !actualSession?.access_token ||
        isSessionExpired(actualSession)
      ) {
        return { ok: false, actualUserId };
      }
      return {
        ok: true,
        identity: {
          userId: expectedUserId,
          accessToken: actualSession.access_token,
          epoch: authEpochRef.current,
        },
      };
    },
    [],
  );

  const loadMySubmissions = useCallback(
    async (userId: string) => {
      const client = supabaseRef.current;
      if (!client) return null;
      const check = await verifyPublishIdentity(userId, authEpochRef.current, client);
      if (!check.ok || !isPublishIdentityCurrent(check.identity)) return null;
      const { accessToken } = check.identity;
      const list = await listMyCommunityEffects(client, userId, { accessToken });
      if (!list.ok || !isPublishIdentityCurrent(check.identity)) return null;

      // An older rejection can fall outside the latest page of notifications.
      const notices: ModerationNotice[] = [];
      const pageSize = 100;
      const remaining = new Set(
        list.effects
          .filter(({ status }) => ["published", "rejected", "hidden"].includes(status))
          .map(({ id }) => id),
      );
      for (let offset = 0; remaining.size; offset += pageSize) {
        const page = await listMyModerationNotices(client, pageSize, { accessToken, offset });
        if (!isPublishIdentityCurrent(check.identity)) return null;
        if (!page.ok) return { effects: list.effects, notices: null };
        for (const notice of page.notices) {
          if (notice.effectId && decisionStatus(notice.kind) && remaining.delete(notice.effectId)) {
            notices.push(notice);
          }
        }
        if (page.notices.length < pageSize) break;
      }
      return { effects: list.effects, notices };
    },
    [isPublishIdentityCurrent, verifyPublishIdentity],
  );

  const handlePublishList = useCallback(async () => {
    const request = publishRequest;
    const client = supabaseRef.current;
    if (!request?.userId || !client) {
      return {
        ok: false as const,
        error: {
          kind: "unknown" as const,
          code: "SUPABASE_UNCONFIGURED",
          message: "账号服务暂不可用，无法读取我的社区作品",
        },
      };
    }
    if (!isCurrentPublication(request, getPublicationContext())) {
      setPublishRequest(null);
      pushStatusToast("info", "登录状态已变化", "请重新确认登录状态后再读取稿件");
      return {
        ok: false as const,
        error: {
          kind: "unknown" as const,
          code: PublishRejectCode.STATE_CHANGED,
          message: PUBLISH_REJECT_MESSAGES[PublishRejectCode.STATE_CHANGED],
        },
      };
    }
    const check = await verifyPublishIdentity(request.userId, request.authEpoch, client);
    if (!check.ok) {
      setPublishRequest(null);
      if (check.readFailed) {
        pushStatusToast("info", "登录状态正在确认", "暂时无法读取账号存储，请稍候后再读取稿件");
      } else if (check.actualUserId !== request.userId) {
        void handleUnexpectedSession(client, check.actualUserId);
      } else {
        pushStatusToast(
          "info",
          "登录状态已变化",
          authAttemptsInFlightRef.current.size > 0
            ? "正在取消旧登录，请稍候后再读取稿件"
            : "请重新确认登录状态后再读取稿件",
        );
      }
      return {
        ok: false as const,
        error: {
          kind: "unknown" as const,
          code: PublishRejectCode.STATE_CHANGED,
          message: PUBLISH_REJECT_MESSAGES[PublishRejectCode.STATE_CHANGED],
        },
      };
    }
    if (
      !isPublishIdentityCurrent(check.identity) ||
      !isCurrentPublication(request, getPublicationContext())
    ) {
      setPublishRequest(null);
      pushStatusToast("info", "登录状态已变化", "请重新确认登录状态后再读取稿件");
      return {
        ok: false as const,
        error: {
          kind: "unknown" as const,
          code: PublishRejectCode.STATE_CHANGED,
          message: PUBLISH_REJECT_MESSAGES[PublishRejectCode.STATE_CHANGED],
        },
      };
    }
    const result = await listMyCommunityEffects(client, request.userId, {
      accessToken: check.identity.accessToken,
    });
    if (!isPublishIdentityCurrent(check.identity)) {
      setPublishRequest(null);
      pushStatusToast("info", "登录状态已变化", "请重新确认登录状态后再读取稿件");
      return {
        ok: false as const,
        error: {
          kind: "unknown" as const,
          code: PublishRejectCode.STATE_CHANGED,
          message: PUBLISH_REJECT_MESSAGES[PublishRejectCode.STATE_CHANGED],
        },
      };
    }
    return result;
  }, [
    getPublicationContext,
    handleUnexpectedSession,
    isPublishIdentityCurrent,
    publishRequest,
    pushStatusToast,
    verifyPublishIdentity,
  ]);

  const handlePublishSubmit = useCallback(
    async (
      payload: Exclude<Submission, { kind: "error" }>,
    ): Promise<PublishCommunityEffectResult | UpdateCommunityEffectResult> => {
      const rejected = (code: PublishRejectCode) => {
        const message = PUBLISH_REJECT_MESSAGES[code];
        return {
          ok: false as const,
          code,
          message,
          error: { kind: "rejected" as const, code, message },
        };
      };
      const request = publishRequest;
      const client = supabaseRef.current;
      if (!request?.userId) {
        return rejected(PublishRejectCode.AUTH_REQUIRED);
      }
      if (!client) {
        setPublishRequest(null);
        return {
          ok: false as const,
          code: "SUPABASE_UNCONFIGURED",
          message: "账号服务暂不可用，无法发布",
          error: {
            kind: "unconfigured" as const,
            code: "SUPABASE_UNCONFIGURED",
            message: "账号服务暂不可用，无法发布",
          },
        };
      }
      if (!isCurrentPublication(request, getPublicationContext())) {
        setPublishRequest(null);
        pushStatusToast("info", "登录状态已变化", "请重新确认登录状态后再提交发布");
        return rejected(PublishRejectCode.STATE_CHANGED);
      }
      const check = await verifyPublishIdentity(request.userId, request.authEpoch, client);
      if (!check.ok) {
        setPublishRequest(null);
        if (check.readFailed) {
          pushStatusToast("info", "登录状态正在确认", "暂时无法读取账号存储，请稍候后再提交发布");
        } else if (check.actualUserId !== request.userId) {
          void handleUnexpectedSession(client, check.actualUserId);
        } else {
          pushStatusToast(
            "info",
            "登录状态已变化",
            authAttemptsInFlightRef.current.size > 0
              ? "正在取消旧登录，请稍候后再提交发布"
              : "请重新确认登录状态后再提交发布",
          );
        }
        return rejected(PublishRejectCode.STATE_CHANGED);
      }
      // Re-check the full publication snapshot and pinned identity after async verification.
      if (
        !isPublishIdentityCurrent(check.identity) ||
        !isCurrentPublication(request, getPublicationContext())
      ) {
        setPublishRequest(null);
        pushStatusToast("info", "登录状态已变化", "请重新确认登录状态后再提交发布");
        return rejected(PublishRejectCode.STATE_CHANGED);
      }
      const identity = check.identity;
      const expectedUserId = identity.userId;
      const expectedEpoch = identity.epoch;
      let result: PublishCommunityEffectResult | UpdateCommunityEffectResult;
      try {
        result =
          payload.kind === "edit"
            ? await updateMyCommunityEffect(client, payload.input, {
                accessToken: identity.accessToken,
              })
            : await submitCommunityEffect(client, payload.input, {
                accessToken: identity.accessToken,
              });
      } catch {
        if (
          !isPublishIdentityCurrent(identity) ||
          !isCurrentPublication(request, getPublicationContext())
        ) {
          setPublishRequest(null);
          return rejected(PublishRejectCode.STATE_CHANGED);
        }
        return rejected(PublishRejectCode.UNKNOWN);
      }
      if (
        authEpochRef.current !== expectedEpoch ||
        quotaStateRef.current.userId !== expectedUserId ||
        !profileReadyRef.current ||
        !isPublishIdentityCurrent(identity)
      ) {
        // Never apply an old identity's in-flight submit response to a new session.
        setPublishRequest(null);
        pushStatusToast("info", "登录状态已变化", "请重新确认登录状态后查看投稿结果");
        return rejected(PublishRejectCode.INVALID_RESPONSE);
      }
      return result;
    },
    [
      getPublicationContext,
      handleUnexpectedSession,
      isPublishIdentityCurrent,
      publishRequest,
      pushStatusToast,
      verifyPublishIdentity,
    ],
  );

  const shellAccount = useMemo(() => {
    const identity = quotaState.displayName ?? quotaState.email ?? undefined;
    if (!quotaState.authenticated) {
      return {
        authenticated: false,
        offline: quotaState.offline,
        plan: "Guest",
        planLabel: "登录 / 注册",
      };
    }
    if (quotaState.tier === "pro") {
      return {
        authenticated: true,
        offline: quotaState.offline,
        plan: "Pro",
        planLabel: "Pro",
        displayName: identity,
        email: quotaState.email ?? undefined,
        quotaUsed: 0,
        quotaLimit: null,
      };
    }
    return {
      authenticated: true,
      offline: quotaState.offline,
      plan: "Free",
      planLabel: "Free",
      displayName: identity,
      email: quotaState.email ?? undefined,
      quotaUsed: 0,
      quotaLimit: null,
      quotaRemaining: quotaState.quota,
    };
  }, [quotaState]);

  const handleOpenProSubscription = useCallback(async () => {
    setZeroQuotaOpen(false);
    if (!hasHostBridge()) {
      pushStatusToast("info", "请前往 Bower 官方订阅页开通 Pro", "桌面端桥接不可用");
      return;
    }
    try {
      await getHostBridge().app.openExternal("https://bower.gyanano.com/pricing");
      pushStatusToast("info", "已打开 Pro 订阅页面", "完成订阅后请退出并重新登录刷新账号权益");
    } catch (error) {
      pushStatusToast("error", "打开订阅页面失败", describeError(error));
    }
  }, [pushStatusToast]);

  const vaultPaletteOklch = useMemo(
    () => ribbonPaletteDots.map((dot) => dot.colorValue),
    [ribbonPaletteDots],
  );
  const vaultPreviewTokens = useMemo(
    () => deriveVaultPreviewTokens(activeTasteDetail, vaultPaletteOklch),
    [activeTasteDetail, vaultPaletteOklch],
  );
  const vaultAccentHex = useMemo(
    () => activeAccentHex ?? resolveVaultTasteAccentHex(vaultPreviewTokens),
    [activeAccentHex, vaultPreviewTokens],
  );
  const vaultTasteSummary = useMemo(
    () => resolveVaultTasteSummary(activeTasteDetail, vaultPreviewTokens),
    [activeTasteDetail, vaultPreviewTokens],
  );

  const handleZeroOpenPublish = useCallback(() => {
    setZeroQuotaOpen(false);
    if (!quotaStateRef.current.authenticated) {
      setAuthDialogOpen(true);
      return;
    }
    openPublishDrawer();
  }, [openPublishDrawer]);

  const vaultItems = useMemo(() => {
    if (supplementalItemsById.size === 0) return allInspirations;
    const existingIds = new Set(allInspirations.map((item) => item.id));
    const extras = [...supplementalItemsById.values()].filter(
      (item) => !item.trashedAt && !existingIds.has(item.id),
    );
    return extras.length === 0 ? allInspirations : [...extras, ...allInspirations];
  }, [allInspirations, supplementalItemsById]);

  const handleVaultLoadTrash = useCallback(async () => {
    if (!hasHostBridge() || !sessionRef.current) return;
    const requestSession = sessionRef.current;
    setLoadingTrash(true);
    try {
      const page = await listInspirationsPage(
        getHostBridge(),
        { onlyTrashed: true, includeDemo: true, limit: 200, offset: 0, compact: true },
        new Map(inspirationsRef.current.map((item) => [item.id, item])),
      );
      if (!isSameVaultSession(sessionRef.current, requestSession)) return;
      setTrashedItems(page.items);
    } catch (error) {
      pushStatusToast("error", "读取回收站失败", describeError(error));
    } finally {
      setLoadingTrash(false);
    }
  }, [pushStatusToast]);

  const handleVaultLoadTrashRequest = useCallback(() => {
    void handleVaultLoadTrash();
  }, [handleVaultLoadTrash]);

  const handleVaultTrashItem = useCallback(
    async (id: string) => {
      if (!hasHostBridge()) return;
      try {
        const trashed = await getHostBridge().inspirations.trash(id);
        galleryRevisionRef.current += 1;
        const hydrated = hydrateInspiration(trashed);
        setTrashedItems((prev) => [hydrated, ...prev.filter((item) => item.id !== id)]);
        setAllInspirations((prev) => {
          const next = prev.filter((item) => item.id !== id);
          inspirationsRef.current = next;
          return next;
        });
        setMotionItems((prev) => {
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
        pushStatusToast("info", "已移入回收站", "可在回收站随时还原");
      } catch (error) {
        pushStatusToast("error", "移入回收站失败", describeError(error));
      }
    },
    [pushStatusToast],
  );

  const handleVaultRestoreItem = useCallback(
    async (id: string) => {
      if (!hasHostBridge()) return;
      try {
        const restored = await getHostBridge().inspirations.restore(id);
        galleryRevisionRef.current += 1;
        const hydrated = hydrateInspiration(restored);
        setTrashedItems((prev) => prev.filter((item) => item.id !== id));
        setAllInspirations((prev) => {
          const existingIdx = prev.findIndex((item) => item.id === id);
          if (existingIdx >= 0) {
            const copy = prev.slice();
            copy[existingIdx] = hydrateInspiration(restored, prev[existingIdx]);
            inspirationsRef.current = copy;
            return copy;
          }
          const next = [hydrated, ...prev];
          inspirationsRef.current = next;
          return next;
        });
        pushStatusToast("success", "已还原素材", hydrated.title);
      } catch (error) {
        pushStatusToast("error", "还原素材失败", describeError(error));
      }
    },
    [pushStatusToast],
  );

  const handleVaultEmptyTrash = useCallback(async () => {
    if (!hasHostBridge()) return;
    try {
      const result = await getHostBridge().inspirations.emptyTrash();
      galleryRevisionRef.current += 1;
      setTrashedItems([]);
      pushStatusToast("success", "回收站已清空", `已彻底移除 ${result.clearedCount} 项素材`);
    } catch (error) {
      pushStatusToast("error", "清空回收站失败", describeError(error));
    }
  }, [pushStatusToast]);

  const handleVaultCreateFolder = useCallback(
    async (name: string, parentId: string | null) => {
      if (!hasHostBridge()) return;
      const trimmed = name.trim();
      if (!trimmed) return;
      const existing = new Set(boardsRef.current.map((board) => board.slug));
      const slug = slugifyBoardName(trimmed, existing);
      try {
        const created = await getHostBridge().boards.upsert({
          slug,
          name: trimmed,
          parentId,
        });
        boardsRef.current = [...boardsRef.current.filter((b) => b.slug !== created.slug), created];
        setBoards((prev) => [...prev.filter((board) => board.slug !== created.slug), created]);
        pushStatusToast("success", "已新建文件夹", created.name);
      } catch (error) {
        pushStatusToast("error", "新建文件夹失败", describeError(error));
      }
    },
    [pushStatusToast],
  );

  const handleVaultRenameFolder = useCallback(
    async (slug: string, name: string) => {
      if (!hasHostBridge()) return;
      const trimmed = name.trim();
      if (!trimmed) return;
      const existing = boardsRef.current.find((board) => board.slug === slug);
      try {
        const updated = await getHostBridge().boards.upsert({
          slug,
          name: trimmed,
          parentId: existing?.parentId ?? null,
        });
        boardsRef.current = boardsRef.current.map((board) =>
          board.slug === slug ? updated : board,
        );
        setBoards((prev) => prev.map((board) => (board.slug === slug ? updated : board)));
        pushStatusToast("success", "已重命名文件夹", updated.name);
      } catch (error) {
        pushStatusToast("error", "重命名文件夹失败", describeError(error));
      }
    },
    [pushStatusToast],
  );

  const handleVaultDeleteFolder = useCallback(
    async (slug: string) => {
      if (!hasHostBridge()) return;
      try {
        await getHostBridge().boards.delete(slug);
        galleryRevisionRef.current += 1;
        const nextBoards = promoteChildrenAfterFolderDelete(boardsRef.current, slug);
        boardsRef.current = nextBoards;
        setBoards(nextBoards);
        const stripSlug = <T extends { boardSlugs: readonly string[] }>(item: T): T =>
          item.boardSlugs.includes(slug)
            ? { ...item, boardSlugs: item.boardSlugs.filter((s) => s !== slug) }
            : item;
        setAllInspirations((prev) => {
          const next = prev.map((item) => stripSlug(item));
          inspirationsRef.current = next;
          return next;
        });
        setTrashedItems((prev) => prev.map((item) => stripSlug(item)));
        setSupplementalItemsById((prev) => {
          if (prev.size === 0) return prev;
          const next = new Map<string, InspirationViewItem>();
          for (const [id, item] of prev.entries()) {
            next.set(id, stripSlug(item));
          }
          return next;
        });
        setScope((prev) => (prev.kind === "board" && prev.slug === slug ? { kind: "all" } : prev));
        pushStatusToast("success", "已删除文件夹", "子文件夹已自动提升到上一级");
      } catch (error) {
        pushStatusToast("error", "删除文件夹失败", describeError(error));
      }
    },
    [pushStatusToast],
  );

  const handleVaultTastePatch = useCallback(
    async (patch: VaultTastePatch) => {
      const activeSession = sessionRef.current;
      if (!hasHostBridge() || !activeSession) return;
      const targetTaste = activeTasteRecordRef.current?.detail ?? activeTasteDetail;
      if (!targetTaste) {
        pushStatusToast("info", "还没有可编辑的 Taste DNA", "先收录素材并等待风格提炼");
        return;
      }
      const corpus = personalCorpusRef.current;
      const palette = aggregateCorpusPalette(corpus);
      const overrides: TasteSwatchOverrides = {
        ...(targetTaste.manifest.swatchOverrides ?? {}),
        ...(patch.swatchOverrides ?? {}),
      };
      const derived = deriveTasteTokensCached({
        paletteOklch: palette,
        swatchOverrides: overrides,
        spacingScale: patch.spacingScale ?? targetTaste.tokens.spacingScale ?? "balanced",
        radiusScale: patch.radiusScale ?? targetTaste.tokens.radiusScale ?? "restrained",
        elevationScale: patch.elevationScale ?? targetTaste.tokens.elevationScale ?? "glass",
        neutralWarmth: patch.neutralWarmth ?? targetTaste.tokens.neutralWarmth ?? "neutral",
      });
      try {
        await handleSaveTaste({
          session: activeSession,
          slug: targetTaste.manifest.slug,
          name: targetTaste.manifest.name,
          summary: targetTaste.manifest.summary ?? "基于当前灵感实时提炼的个人风格。",
          sourceInspirationIds: mergePreservedSourceInspirationIds({
            existingIds: targetTaste.manifest.sourceInspirationIds,
            loadedIds: corpus.map((item) => item.id),
            hasUnloadedPages: hasMoreInspirationsRef.current,
          }),
          tags: targetTaste.manifest.tags ?? [],
          isDemo: targetTaste.manifest.isDemo,
          swatchOverrides: overrides,
          tokens: derived.tokens,
          expectedInstanceUid: targetTaste.manifest.instanceUid,
          expectedVersion: targetTaste.manifest.version,
        });
        triggerRibbonPulse();
        pushStatusToast("success", "Taste DNA 已更新", "已同步至暗房与 Effect Lab");
      } catch (error) {
        pushStatusToast("error", "更新 Taste DNA 失败", describeError(error));
      }
    },
    [activeTasteDetail, handleSaveTaste, pushStatusToast, triggerRibbonPulse],
  );

  const handleVaultAiTasteProposal = useCallback(() => {
    if (!activeTasteDetail) {
      pushStatusToast("info", "还没有可用的 Taste DNA", "先收录几张灵感图");
      return;
    }
    const ids = personalCorpusRef.current
      .filter((item) => item.excludedFromTaste !== true)
      .map((item) => item.id)
      .slice(0, 8);
    if (ids.length === 0) {
      pushStatusToast("info", "至少需要 1 张灵感图", "收集素材后再生成 AI Taste 提议");
      return;
    }
    void handleTriggerTasteDistillation(activeTasteDetail, ids);
  }, [activeTasteDetail, handleTriggerTasteDistillation, pushStatusToast]);

  const handleVaultSyncToLab = useCallback(() => {
    const payload = buildVaultAccentSyncPayload(activeTasteDetail, vaultPreviewTokens);
    setLabAccentOverride(payload.accentHex);
    setLabTasteSummaryOverride(payload.tasteSummary);
    setActiveView("lab");
    pushStatusToast("info", "已同步暗房主色至 Effect Lab", payload.accentHex ?? undefined);
  }, [activeTasteDetail, pushStatusToast, vaultPreviewTokens]);

  const handleVaultSendToStudio = useCallback(
    (item: InspirationViewItem) => {
      const handoff = buildVaultStudioHandoff(item);
      setStudioReference(handoff.initialReferenceInspiration);
      setInspectorId(item.id);
      setActiveView("studio");
      pushStatusToast("info", "已送入组件工坊 50/50 复刻", item.title);
    },
    [pushStatusToast],
  );

  const handleVaultImportFiles = useCallback(
    (files: File[]) => importFiles(files, "manual"),
    [importFiles],
  );

  const handleFableImportFiles = useCallback(
    (files: File[], folder?: string | null) => {
      if (folder !== undefined) {
        fableImportFolderRef.current = folder;
      } else if (fableImportFolderRef.current === undefined) {
        fableImportFolderRef.current = null;
      }
      return importFiles(files, "manual");
    },
    [importFiles],
  );

  const handleFableImportTargetChange = useCallback((folderId: string | null) => {
    fableImportFolderRef.current = folderId;
    setFableDropLabel(
      folderId
        ? (boardsRef.current.find((board) => board.slug === folderId)?.name ?? "未分类")
        : "未分类",
    );
  }, []);

  const handleFableDeletePermanently = useCallback(
    async (ids: string[]) => {
      if (!hasHostBridge() || ids.length === 0) return;
      const removed = new Set<string>();
      for (const id of ids) {
        try {
          await getHostBridge().inspirations.delete({ id, collectGarbage: true });
          removed.add(id);
        } catch (error) {
          pushStatusToast("error", "彻底删除失败", describeError(error));
        }
      }
      if (removed.size === 0) return;
      galleryRevisionRef.current += 1;
      setTrashedItems((prev) => prev.filter((item) => !removed.has(item.id)));
      setAllInspirations((prev) => {
        const next = prev.filter((item) => !removed.has(item.id));
        inspirationsRef.current = next;
        return next;
      });
      setMotionItems((prev) => {
        const next = prev.filter((item) => !removed.has(item.id));
        motionItemsRef.current = next;
        return next;
      });
      setSupplementalItemsById((prev) => {
        if (prev.size === 0) return prev;
        let changed = false;
        const next = new Map(prev);
        for (const id of removed) {
          if (next.delete(id)) changed = true;
        }
        return changed ? next : prev;
      });
      pushStatusToast(
        "success",
        removed.size > 1 ? `已彻底删除 ${removed.size} 张素材` : "已彻底删除素材",
      );
    },
    [pushStatusToast],
  );

  const handleFableExtractTaste = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      handleFableNavigate("dna");
      if (activeTasteDetail && !activeTasteDetail.manifest.isDemo) {
        void handleTriggerTasteDistillation(activeTasteDetail, ids);
        return;
      }
      const selected = allInspirations.filter((item) => ids.includes(item.id));
      const paletteOklch = selected.flatMap((item) => item.paletteOklch ?? []);
      if (!hasHostBridge() || !currentSession || !workspaceReady || paletteOklch.length === 0) {
        pushStatusToast(
          "info",
          `已带 ${ids.length} 张素材到 Taste DNA`,
          "连接本地库后可保存提炼结果",
        );
        return;
      }
      const existingPersonal = tastes.find((taste) => taste.slug === DEFAULT_PERSONAL_TASTE_SLUG);
      let derived: ReturnType<typeof deriveTasteTokensCached>;
      try {
        derived = deriveTasteTokensCached({ paletteOklch });
      } catch (error) {
        pushStatusToast("error", "提炼 Taste DNA 失败", describeError(error));
        return;
      }
      void handleSaveTaste({
        session: currentSession,
        slug: DEFAULT_PERSONAL_TASTE_SLUG,
        name: existingPersonal?.name ?? DEFAULT_PERSONAL_TASTE_NAME,
        summary: "从选中的素材提炼的个人风格。",
        sourceInspirationIds: ids,
        tags: [],
        isDemo: false,
        swatchOverrides: existingPersonal?.swatchOverrides,
        tokens: derived.tokens,
        expectedInstanceUid: existingPersonal?.instanceUid,
        expectedVersion: existingPersonal?.version,
      })
        .then(() => {
          setActiveTasteSlug(DEFAULT_PERSONAL_TASTE_SLUG);
          pushStatusToast("success", `已从 ${ids.length} 张素材提炼 Taste DNA`);
        })
        .catch((error) => {
          pushStatusToast("error", "提炼 Taste DNA 失败", describeError(error));
        });
    },
    [
      activeTasteDetail,
      allInspirations,
      currentSession,
      handleFableNavigate,
      handleSaveTaste,
      handleTriggerTasteDistillation,
      pushStatusToast,
      tastes,
      workspaceReady,
    ],
  );

  // Palette data: computed only while open, with view/folder/tag jumps wired to Vault
  const shellPaletteEffects = useMemo(
    () =>
      SEED_EFFECTS.map((effect) => ({
        id: effect.id,
        name: effect.title,
        description: effect.description,
        onSelect: () => handleOpenEffect(effect.id),
      })),
    [handleOpenEffect],
  );

  const shellPaletteInspirations = useMemo(
    () =>
      paletteOpen
        ? allInspirations.slice(0, 60).map((item) => ({
            id: item.id,
            title: item.title,
            tags: item.tags,
            boardSlugs: item.boardSlugs,
            onSelect: () => {
              setInspectorId(item.id);
              setFableView("vault");
              setActiveView("vault");
            },
          }))
        : [],
    [allInspirations, paletteOpen],
  );

  const shellPaletteBoards = useMemo(
    () =>
      paletteOpen
        ? boards.map((board) => ({
            slug: board.slug,
            name: board.name,
            parentId: board.parentId ?? null,
            onSelect: () => {
              setVaultSelectionRequest({
                selection: { kind: "folder", slug: board.slug },
                nonce: Date.now(),
              });
              setFableView("vault");
              setActiveView("vault");
            },
          }))
        : [],
    [boards, paletteOpen],
  );

  const shellPaletteTags = useMemo(() => {
    if (!paletteOpen) return [];
    const tagCounts = computeVaultSidebarCounts(allInspirations, trashedItems).tags;
    return Object.entries(tagCounts).map(([name, count]) => ({
      name,
      count,
      onSelect: () => {
        setVaultSelectionRequest({
          selection: { kind: "tag", tag: name },
          nonce: Date.now(),
        });
        setFableView("vault");
        setActiveView("vault");
      },
    }));
  }, [allInspirations, paletteOpen, trashedItems]);

  const shellPaletteComponents = useMemo(
    () =>
      paletteOpen
        ? components.map((component) => ({
            slug: component.slug,
            name: component.name,
            category: component.category,
            onSelect: () => {
              handleSelectComponentSlug(component.slug);
              setFableView("studio");
              setActiveView("studio");
            },
          }))
        : [],
    [components, handleSelectComponentSlug, paletteOpen],
  );

  const shellPaletteTastes = useMemo(
    () =>
      paletteOpen
        ? tastes.map((taste) => ({
            slug: taste.slug,
            name: taste.name,
            summary: taste.summary,
            onSelect: () => {
              setActiveTasteSlug(taste.slug);
              setTuneDrawerOpen(true);
            },
          }))
        : [],
    [paletteOpen, tastes],
  );

  const mapFablePaletteAsset = useCallback(
    (item: InspirationViewItem): FablePaletteAsset => {
      const kind = resolveFableKind(item).kind;
      let source: string | null = null;
      const rawSource = item.sourcePageUrl ?? item.sourceImageUrl ?? null;
      if (rawSource) {
        try {
          source = new URL(rawSource).hostname.replace(/^www\./, "");
        } catch {
          source = null;
        }
      }
      const thumb = getThumbForSize(item.blobSha256, 240);
      const preview = getThumbForSize(item.blobSha256, 480);
      return {
        id: item.id,
        title: item.title,
        meta: KIND[kind] ?? "图片",
        tags: item.tags ?? [],
        source,
        thumbUrl: thumb || preview,
        previewUrl: preview || thumb,
        aspect: item.width && item.height ? item.width / item.height : 1.5,
      };
    },
    [getThumbForSize],
  );

  const fablePaletteAssets = useMemo(
    () => (paletteOpen ? vaultItems.map(mapFablePaletteAsset) : []),
    [mapFablePaletteAsset, paletteOpen, vaultItems],
  );

  const fablePaletteRecentAssets = useMemo(() => {
    if (!paletteOpen) return [];
    return [...vaultItems]
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, 5)
      .map(mapFablePaletteAsset);
  }, [mapFablePaletteAsset, paletteOpen, vaultItems]);

  const fablePaletteEffects = useMemo<FablePaletteEffect[]>(() => {
    const snapshot = catalogStatus.snapshot;
    if (!snapshot) return [];
    return snapshot.items.map((item) => ({
      id: item.id,
      name: item.title.zh || item.title.en,
      categoryLabel: snapshot.categories[item.category]?.zh ?? item.category,
      description: [item.style ? `风格：${item.style}` : item.pick ? "编辑精选" : "", item.title.en]
        .filter(Boolean)
        .join(" · "),
    }));
  }, [catalogStatus]);

  const fablePaletteFolders = useMemo(
    () =>
      paletteOpen
        ? boards.map((board) => ({
            slug: board.slug,
            name: board.name,
            parentId: board.parentId ?? null,
          }))
        : [],
    [boards, paletteOpen],
  );

  const fablePaletteTags = useMemo(() => {
    if (!paletteOpen) return [];
    const counts = new Map<string, number>();
    for (const item of vaultItems) {
      for (const tag of item.tags ?? []) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-Hans-CN"));
  }, [paletteOpen, vaultItems]);

  const fablePaletteTastes = useMemo(
    () =>
      paletteOpen
        ? tastes.map((taste) => ({
            slug: taste.slug,
            name: taste.name,
            summary: taste.summary,
          }))
        : [],
    [paletteOpen, tastes],
  );

  const fablePaletteCommands = useMemo<FablePaletteCommand[]>(() => {
    const mac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform || "");
    const mod = mac ? "⌘" : "Ctrl+";
    const shift = mac ? "⇧" : "Shift+";
    return [
      {
        id: "nav-vault",
        icon: "all",
        name: "前往暗房",
        hint: `${mod}1`,
        keywords: "vault 暗房 素材",
        run: () => handleFableNavigate("vault"),
      },
      {
        id: "nav-effects",
        icon: "motion",
        name: "前往特效库",
        hint: `${mod}2`,
        keywords: "effects 特效",
        run: () => handleFableNavigate("effects"),
      },
      {
        id: "nav-dna",
        icon: "dna",
        name: "前往 Taste DNA",
        hint: `${mod}3`,
        keywords: "taste dna 风格",
        run: () => handleFableNavigate("dna"),
      },
      {
        id: "nav-studio",
        icon: "bench",
        name: "前往组件工坊",
        hint: `${mod}4`,
        keywords: "studio 工坊 组件",
        run: () => handleFableNavigate("studio"),
      },
      {
        id: "import-files",
        icon: "upload",
        name: "选择文件收进暗房",
        keywords: "import 导入 上传 收集",
        run: () => {
          if (typeof document !== "undefined") {
            document.querySelector<HTMLInputElement>(".fable .titlebar input.file-hidden")?.click();
          }
        },
      },
      {
        id: "new-folder",
        icon: "plus",
        name: "新建文件夹",
        keywords: "folder 文件夹 收纳",
        run: () => {
          setFableVaultRequest({ kind: "new-folder", nonce: Date.now() });
          handleFableNavigate("vault");
        },
      },
      {
        id: "toggle-theme",
        icon: theme === "dark" ? "sun" : "moon",
        name: theme === "dark" ? "切到浅色" : "切到暗色",
        hint: `${mod}${shift}L`,
        keywords: "theme 明暗 主题 深浅",
        run: handleToggleTheme,
      },
      {
        id: "shortcuts",
        icon: "code",
        name: "查看快捷键",
        hint: "?",
        keywords: "keys 快捷键 帮助",
        run: () => {
          setFableVaultRequest({ kind: "keys", nonce: Date.now() });
          handleFableNavigate("vault");
        },
      },
      {
        id: "settings",
        icon: "code",
        name: "偏好与连接",
        keywords: "settings 设置 偏好 扩展",
        run: () => setSettingsDrawerOpen(true),
      },
    ];
  }, [handleFableNavigate, handleToggleTheme, theme]);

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
    <div className="studio-shell relative h-screen overflow-hidden text-[var(--bower-host-ink)]">
      {legacyShell && <StudioAmbientLayer />}

      {legacyShell ? (
        <BowerNextShell
          view={activeView}
          onViewChange={handleViewChange}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          account={shellAccount}
          onAccountClick={() => {
            if (quotaStateRef.current.authenticated) {
              setAccountPopoverOpen((open) => !open);
            } else {
              setAccountPopoverOpen(false);
              setAuthDialogOpen(true);
            }
          }}
          onPublishComponent={openPublishDrawer}
          onOpenVault={() => setSettingsDrawerOpen(true)}
          onOpenSettings={() => setSettingsDrawerOpen(true)}
          paletteOpen={paletteOpen}
          onPaletteOpenChange={setPaletteOpen}
          effects={shellPaletteEffects}
          inspirations={shellPaletteInspirations}
          boards={shellPaletteBoards}
          tags={shellPaletteTags}
          components={shellPaletteComponents}
          tastes={shellPaletteTastes}
          className="relative z-10"
        >
          {!bridgeAvailable ? (
            <div className="shrink-0 border-b border-[var(--bn-line)] bg-[var(--bower-host-warning-soft)] px-4 py-1.5 text-[11.5px] text-[var(--bower-host-ink)]">
              预览模式：当前以界面预览状态展示，连接桌面端后即可保存本地图片与风格规范。
            </div>
          ) : null}

          <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
            {!bridgeAvailable ? null : startupState?.status === "error" ? (
              <div className="h-full overflow-y-auto p-6">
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
              </div>
            ) : activeView === "vault" ? (
              <VaultView
                items={vaultItems}
                trashedItems={trashedItems}
                boards={boards}
                taste={activeTasteDetail}
                paletteOklch={vaultPaletteOklch}
                canPersistTaste={
                  workspaceReady &&
                  refreshTrackerRef.current.isReadyFor(currentSession) &&
                  Boolean(activeTasteDetail)
                }
                loading={loadingGallery || loadingFilterResults}
                loadingTrash={loadingTrash}
                hasMore={hasMoreInspirations}
                loadingMore={loadingMoreInspirations}
                onLoadMore={handleVaultLoadMore}
                onLoadTrash={handleVaultLoadTrashRequest}
                selectedItemId={inspectorId}
                onSelectedItemIdChange={setInspectorId}
                getThumbUrl={getThumbForSize}
                getBlobUrl={getBlobUrl}
                onImportFiles={handleVaultImportFiles}
                onOpenQuickLook={handleOpenQuickLookByItem}
                onOpenExtensionGuide={() => setPairingModalOpen(true)}
                onTrashItem={handleVaultTrashItem}
                onRestoreItem={handleVaultRestoreItem}
                onEmptyTrash={handleVaultEmptyTrash}
                onUpdateItem={handleUpdateInspiration}
                onCreateFolder={handleVaultCreateFolder}
                onRenameFolder={handleVaultRenameFolder}
                onDeleteFolder={handleVaultDeleteFolder}
                onSendToStudio={handleVaultSendToStudio}
                onSelectPrimary={(colorValue) => void handleQuickSetAccentColor(colorValue)}
                onQuickSetAccent={handleQuickSetCardAccent}
                onPatchTaste={(patch) => void handleVaultTastePatch(patch)}
                onAiTasteProposal={handleVaultAiTasteProposal}
                onSyncToLab={handleVaultSyncToLab}
                onToast={pushStatusToast}
                onOpenExternal={
                  hasHostBridge() ? (url) => getHostBridge().app.openExternal(url) : undefined
                }
                dragActive={globalDragOver}
                selectionRequest={vaultSelectionRequest}
                className="h-full"
              />
            ) : activeView === "explore" ? (
              <ExploreView onOpenEffect={handleOpenEffect} className="h-full" />
            ) : activeView === "lab" ? (
              <EffectLabView
                publicationSourceRef={publicationSourceRef}
                effectId={activeEffectId}
                vaultAccentHex={labAccentOverride ?? vaultAccentHex}
                tasteSummary={labTasteSummaryOverride ?? vaultTasteSummary}
                quotaState={quotaState}
                onRequestCopy={handleCopyRequest}
                onBack={() => setActiveView("explore")}
                onToast={pushStatusToast}
                className="h-full"
              />
            ) : (
              <div className="h-full min-h-0 overflow-y-auto px-5 py-4 md:px-6">
                <div className="mx-auto flex max-w-[1160px] flex-col gap-4">
                  <PanelErrorBoundary
                    panelName="我的组件库"
                    variant="inline"
                    onClose={() => setActiveView("vault")}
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
                        initialReferenceInspiration={studioReference}
                        publicationSourceRef={publicationSourceRef}
                        onOpenPublishDrawer={openPublishDrawer}
                      />
                    </Suspense>
                  </PanelErrorBoundary>
                </div>
              </div>
            )}
          </div>
        </BowerNextShell>
      ) : (
        <FableDesktopShell
          page={fableView}
          onNavigate={handleFableNavigate}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          account={shellAccount}
          onAccountClick={() => {
            if (quotaStateRef.current.authenticated) {
              setAccountPopoverOpen((open) => !open);
            } else {
              setAccountPopoverOpen(false);
              setAuthDialogOpen(true);
            }
          }}
          onOpenSettings={() => setSettingsDrawerOpen(true)}
          onOpenExtensionGuide={() => setPairingModalOpen(true)}
          onImportFiles={(files) => handleFableImportFiles(files)}
          paletteOpen={paletteOpen}
          onPaletteOpenChange={setPaletteOpen}
          palette={{
            commands: fablePaletteCommands,
            recentAssets: fablePaletteRecentAssets,
            assets: fablePaletteAssets,
            effects: fablePaletteEffects,
            folders: fablePaletteFolders,
            tags: fablePaletteTags,
            tastes: fablePaletteTastes,
            onOpenAsset: (id) => {
              setFableVaultRequest({ kind: "open-asset", id, nonce: Date.now() });
              handleFableNavigate("vault");
            },
            onTogglePick: (id) => {
              setFableVaultRequest({ kind: "pick", id, nonce: Date.now() });
            },
            onSearchVault: (text) => {
              setFableVaultRequest({ kind: "search", text, nonce: Date.now() });
              handleFableNavigate("vault");
            },
            onOpenEffect: (id) => {
              setFableEffectId(id);
              handleFableNavigate("effects");
              if (hasHostBridge()) {
                const bridge = getHostBridge();
                void bridge.catalog.touch({ source: "enter-official" }).catch(() => undefined);
                void bridge.officialView.navigateHash({ slug: id }).catch(() => undefined);
              }
            },
            onOpenFolder: (slug) => {
              setFableVaultRequest({
                kind: "scope",
                scope: { type: "folder", id: slug },
                nonce: Date.now(),
              });
              handleFableNavigate("vault");
            },
            onFilterTag: (name) => {
              setFableVaultRequest({ kind: "tag", tag: name, nonce: Date.now() });
              handleFableNavigate("vault");
            },
            onOpenTaste: (slug) => {
              setActiveTasteSlug(slug);
              setTuneDrawerOpen(true);
            },
          }}
          dragActive={globalDragOver}
          dropLabel={fableDropLabel}
          className="relative z-10"
        >
          {!bridgeAvailable ? (
            <div className="shrink-0 border-b border-[var(--bn-line)] bg-[var(--bower-host-warning-soft)] px-4 py-1.5 text-[11.5px] text-[var(--bower-host-ink)]">
              预览模式：当前以界面预览状态展示，连接桌面端后即可保存本地图片与风格规范。
            </div>
          ) : null}
          <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
            {!bridgeAvailable ? null : startupState?.status === "error" ? (
              <div className="h-full overflow-y-auto p-6">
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
              </div>
            ) : fableView === "vault" ? (
              <FableVault
                items={vaultItems}
                trashedItems={trashedItems}
                boards={boards}
                loading={loadingGallery || loadingFilterResults}
                loadingTrash={loadingTrash}
                hasMore={hasMoreInspirations}
                loadingMore={loadingMoreInspirations}
                getThumbUrl={getThumbForSize}
                getBlobUrl={getBlobUrl}
                onLoadMore={handleVaultLoadMore}
                onLoadTrash={handleVaultLoadTrashRequest}
                onImportFiles={handleFableImportFiles}
                onTrashItem={handleVaultTrashItem}
                onRestoreItem={handleVaultRestoreItem}
                onEmptyTrash={handleVaultEmptyTrash}
                onDeletePermanently={handleFableDeletePermanently}
                onUpdateItem={handleUpdateInspiration}
                onCreateFolder={handleVaultCreateFolder}
                onRenameFolder={handleVaultRenameFolder}
                onDeleteFolder={handleVaultDeleteFolder}
                onSendToStudio={handleVaultSendToStudio}
                onExtractTaste={handleFableExtractTaste}
                onOpenExtensionGuide={() => setPairingModalOpen(true)}
                onToast={pushStatusToast}
                onImportTargetChange={handleFableImportTargetChange}
                request={fableVaultRequest}
                onOpenExternal={
                  hasHostBridge() ? (url) => getHostBridge().app.openExternal(url) : undefined
                }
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
                className="h-full"
              />
            ) : fableView === "effects" ? (
              <FableEffectsPage
                quotaState={quotaState}
                loadMySubmissions={loadMySubmissions}
                openEffectId={fableEffectId}
                onOpenEffectChange={setFableEffectId}
                onToast={pushStatusToast}
                onOpenPublish={() => handleFableNavigate("studio")}
                onOpenLogin={() => setAuthDialogOpen(true)}
                catalogStatus={catalogStatus}
                onOpenPalette={() => setPaletteOpen(true)}
                onOpenLocalVault={() => handleFableNavigate("vault")}
                onRefreshCatalog={async () => {
                  if (!hasHostBridge()) return;
                  try {
                    const next = await getHostBridge().catalog.refresh({ manual: true });
                    setCatalogStatus(next);
                  } catch {
                    // Manual refresh errors surface through the catalog status banner.
                  }
                }}
                className="h-full"
              />
            ) : fableView === "dna" ? (
              <FableDnaPage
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
                hasMoreInspirations={hasMoreInspirations}
                session={currentSession}
                getThumbUrl={getThumbForSize}
                onSaveTaste={handleSaveTaste}
                onOpenAsset={(id) => {
                  setFableVaultRequest({ kind: "open-asset", id, nonce: Date.now() });
                  handleFableNavigate("vault");
                }}
                onOpenVault={() => handleFableNavigate("vault")}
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
                onShowStatusToast={(tone, title, subtitle) =>
                  pushStatusToast(tone, title, subtitle)
                }
                hostTheme={theme}
                className="h-full"
              />
            ) : (
              <FableStudioPage
                key={JSON.stringify([
                  currentSession?.vaultInstanceKey,
                  currentSession?.vaultEpoch,
                  selectedComponentSlug,
                  selectedInstance,
                ])}
                builtin={selectedComponentSlug === ""}
                tastes={tastes}
                activeTaste={activeTasteDetail}
                activeTasteSlug={activeTasteSlug}
                onSelectTasteSlug={setActiveTasteSlug}
                components={components}
                selectedComponentSlug={selectedComponentSlug}
                selectedComponent={
                  selectedComponentDetail?.meta.slug === selectedComponentSlug &&
                  selectedComponentDetail?.meta.instanceUid === selectedInstance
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
                initialReferenceInspiration={studioReference}
                publicationSourceRef={publicationSourceRef}
                onOpenPublishDrawer={openPublishDrawer}
                getThumbUrl={getThumbForSize}
                getBlobUrl={getBlobUrl}
                onOpenAsset={(id) => {
                  setFableVaultRequest({ kind: "open-asset", id, nonce: Date.now() });
                  handleFableNavigate("vault");
                }}
                onOpenVault={() => handleFableNavigate("vault")}
                className="h-full"
              />
            )}
          </div>
        </FableDesktopShell>
      )}

      {/* Global Drag & Drop Halo (P1-3: opaque soft wash without background blur) */}
      {legacyShell && globalDragOver && (
        <div className="pointer-events-none fixed inset-3 z-50 flex items-center justify-center rounded-[18px] border-2 border-dashed border-[var(--bn-accent)] bg-[var(--bn-bar)]/90 shadow-[0_0_0_4px_var(--bn-glow)]">
          <div className="bn-elevated rounded-[14px] border border-[var(--bn-line)] bg-[var(--surface-elevated)] px-6 py-4 text-center">
            <div className="text-[16px] font-semibold tracking-[-0.015em] text-[var(--bn-ink)]">
              松开以收集到本机
            </div>
            <p className="mt-1 text-[12px] text-[var(--bn-dim)]">
              支持图片、GIF、MP4/WebM 与 HTML 长网页，直接收集入库到本地暗房
            </p>
          </div>
        </div>
      )}

      {signOutConfirmOpen ? (
        <div
          className="bare-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={getOfficialCopy("zh").logoutConfirmTitle}
          data-testid="signout-confirm-dialog"
        >
          <div className="bare-modal">
            <h2>{getOfficialCopy("zh").logoutConfirmTitle}</h2>
            <p>{getOfficialCopy("zh").logoutConfirmMessage}</p>
            <div className="bare-modal__actions">
              <button
                type="button"
                className="homechip"
                data-testid="signout-confirm-cancel"
                onClick={() => setSignOutConfirmOpen(false)}
              >
                {getOfficialCopy("zh").logoutCancel}
              </button>
              <button
                type="button"
                className="homechip"
                data-testid="signout-confirm-desktop-only"
                onClick={() => void performSignOut(false)}
              >
                {getOfficialCopy("zh").logoutDesktopOnly}
              </button>
              <button
                type="button"
                className="homechip homechip--primary"
                data-testid="signout-confirm-both"
                onClick={() => void performSignOut(true)}
              >
                {getOfficialCopy("zh").logoutBoth}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Account & Quota Popover */}
      {accountPopoverOpen && !legacyShell && (
        <FableAccountPopover
          quotaState={quotaState}
          authStatus={authStatus}
          onClose={() => setAccountPopoverOpen(false)}
          onLogout={handleSignOut}
          onLogin={() => {
            setAccountPopoverOpen(false);
            setAuthDialogOpen(true);
          }}
          onOpenQuota={() => {
            setAccountPopoverOpen(false);
            setZeroQuotaOpen(true);
          }}
        />
      )}
      {accountPopoverOpen && legacyShell && (
        // biome-ignore lint/a11y/noStaticElementInteractions: backdrop pointer dismissal closes the popover
        <div
          className="fixed inset-0 z-50 flex items-start justify-end bg-black/30 p-3 pt-12"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setAccountPopoverOpen(false);
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="账号与配额"
            data-testid="account-quota-popover"
            className="w-[300px] rounded-[12px] border border-[var(--bn-line)] bg-[var(--surface-elevated)] p-3.5 text-[var(--bn-ink)] shadow-[0_24px_80px_rgba(0,0,0,0.75),inset_0_1px_0_rgba(255,255,255,0.06)]"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[13px] font-semibold">账号与配额</h3>
              <button
                type="button"
                onClick={() => setAccountPopoverOpen(false)}
                aria-label="关闭账号面板"
                className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-[var(--bn-dim)] hover:bg-[var(--bn-box)] hover:text-[var(--bn-ink)]"
              >
                <span aria-hidden="true">×</span>
              </button>
            </div>
            {authStatus === "loading" && (
              <p className="mt-2 text-[12px] text-[var(--bn-dim)]">正在读取账号状态…</p>
            )}
            {quotaState.authenticated ? (
              <>
                <p className="mt-2 truncate text-[12px] font-medium text-[var(--bn-ink)]">
                  {quotaState.displayName ?? quotaState.email ?? "已登录账号"}
                </p>
                {quotaState.email && quotaState.displayName && (
                  <p className="mt-0.5 truncate text-[11px] text-[var(--bn-dim)]">
                    {quotaState.email}
                  </p>
                )}
                <p className="mt-2 text-[12px] font-medium text-[var(--bn-ink)]">
                  {getQuotaBalanceCopy(quotaState.mode, quotaState.quota)}
                </p>
                <p className="mt-1 text-[11px] leading-relaxed text-[var(--bn-dim)]">
                  {getQuotaCostCopy(quotaState.mode)}
                </p>
                {quotaState.storageMode === "memory-only" && (
                  <p
                    data-testid="account-memory-storage-warning"
                    className="mt-2 text-[10.5px] leading-relaxed text-[var(--bn-dim)]"
                  >
                    系统加密存储不可用，会话仅保存在内存中。
                  </p>
                )}
                <div className="mt-3 flex flex-col gap-1.5">
                  <button
                    type="button"
                    data-testid="account-signout-button"
                    onClick={() => handleSignOut()}
                    className="h-8 cursor-pointer rounded-[7px] border border-[var(--bn-line)] bg-[var(--bn-box)] px-2 text-[11.5px] font-medium text-[var(--bn-ink)]"
                  >
                    退出登录
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="mt-2 text-[12px] font-medium text-[var(--bn-ink)]">登录 / 注册</p>
                <p className="mt-1 text-[11px] leading-relaxed text-[var(--bn-dim)]">
                  {quotaState.offline
                    ? "当前离线或无法连接账号服务，请联网后重试"
                    : "用邮箱验证码、密码或 GitHub 登录，复制次数会自动同步。"}
                </p>
                <button
                  type="button"
                  data-testid="account-login-button"
                  onClick={() => {
                    setAccountPopoverOpen(false);
                    setAuthDialogOpen(true);
                  }}
                  className="bn-cta mt-3 h-8 w-full cursor-pointer rounded-[7px] px-2 text-[11.5px] font-semibold"
                >
                  登录 / 注册
                </button>
              </>
            )}
            <p className="mt-2.5 text-[10.5px] leading-relaxed text-[var(--bn-dim)]">
              DESIGN.md 复制始终免登录、零扣次；离线无网时本地暗房、Taste DNA 与 50/50
              复刻照常可用。
            </p>
          </div>
        </div>
      )}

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
                onRestoreDemoBoard={async () => {
                  await handleRestoreDemoBoard();
                }}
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
              onOpenInspector={(item) => {
                setInspectorId(item.id);
                setFableView("vault");
                setActiveView("vault");
              }}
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

      {/* Community Publish Drawer */}
      {publishRequest && (
        <PanelErrorBoundary
          panelName="发布组件"
          variant="overlay"
          onClose={() => setPublishRequest(null)}
        >
          <Suspense fallback={null}>
            <PublishComponentDrawer
              open
              request={publishRequest}
              current={getPublicationContext}
              onList={handlePublishList}
              onSubmit={handlePublishSubmit}
              accountMode={quotaState.mode}
              offline={quotaState.offline}
              onClose={() => setPublishRequest(null)}
            />
          </Suspense>
        </PanelErrorBoundary>
      )}

      <AuthDialog
        open={authDialogOpen}
        pending={quotaState.pending}
        configured={supabase !== null}
        storageMode={quotaState.storageMode}
        offline={quotaState.offline}
        onClose={handleAuthDialogClose}
        onSendEmailOtp={handleSendEmailOtp}
        onVerifyEmailOtp={handleVerifyEmailOtp}
        onSignInWithPassword={handlePasswordSignIn}
        onSignUpWithPassword={handlePasswordSignUp}
        onSignInWithGitHub={handleGitHubSignIn}
        onCancelGitHub={handleCancelGitHub}
      />

      {legacyShell ? (
        <ZeroQuotaDialog
          open={zeroQuotaOpen}
          onClose={() => setZeroQuotaOpen(false)}
          onUpgradePro={() => void handleOpenProSubscription()}
          onOpenPublish={handleZeroOpenPublish}
        />
      ) : (
        <FableQuotaDialog
          open={zeroQuotaOpen}
          quotaState={quotaState}
          onClose={() => setZeroQuotaOpen(false)}
          onUpgradePro={() => void handleOpenProSubscription()}
          onOpenPublish={() => {
            setZeroQuotaOpen(false);
            handleFableNavigate("studio");
          }}
          onOpenLogin={() => {
            setZeroQuotaOpen(false);
            setAuthDialogOpen(true);
          }}
        />
      )}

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
