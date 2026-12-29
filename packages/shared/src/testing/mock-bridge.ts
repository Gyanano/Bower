import {
  evaluateAuthStorageRemovalWithParent,
  isAuthSessionUserStorageKey,
} from "../auth-session-match.js";
import type { BowerHostBridge } from "../bridge.js";
import { formatBridgePairingCode } from "../bridge-protocol.js";
import {
  oklabDistance,
  oklchToOklab,
  parseOklchString,
  tryParseColorToOklch,
} from "../color-oklch.js";
import {
  buildBlobUrl,
  buildSandboxPreviewUrl,
  buildThumbUrl,
  DESIGN_MD_DERIVED_END,
  DESIGN_MD_DERIVED_START,
  GEMINI_API_ORIGIN,
  normalizeHttpOrigin,
} from "../constants.js";
import { updatePersonalRulesInDesignMd } from "../design-md.js";
import { BowerError } from "../errors.js";
import {
  type AiJobRecord,
  type AiKeyStatus,
  type AiSettings,
  AiSettingsSchema,
  type AppInfo,
  type ApplyComponentAiProposalInput,
  ApplyComponentAiProposalInputSchema,
  type ApplyComponentAiProposalResult,
  type ApplyTasteAiProposalInput,
  type AppThemePreference,
  type AuthOAuthCallbackResult,
  type AuthStartOAuthResult,
  type AuthStorageStatus,
  type BatchUpdateInspirationDimensionsInput,
  type ClearDemoBoardInput,
  ClearDemoBoardInputSchema,
  type ClearDemoBoardResult,
  type ColorFilteredInspirationItem,
  type CompileComponentPreviewInput,
  CompileComponentPreviewInputSchema,
  type CompileComponentPreviewResult,
  type ComponentDetail,
  type ComponentMeta,
  type ExportComponentBundleInput,
  ExportComponentBundleInputSchema,
  type ExportComponentBundleResult,
  type ExtensionBridgePairingCode,
  type ExtensionBridgeStatus,
  type FilterInspirationsByColorInput,
  type ImportImageInput,
  ImportImageInputSchema,
  type ImportMediaInput,
  ImportMediaInputSchema,
  type ImportMediaResult,
  type InspirationListPageInput,
  InspirationListPageInputSchema,
  type InspirationMeta,
  type InspirationScopeCounts,
  type ListAiJobsInput,
  type ListInspirationsQuery,
  normalizeBowerPlatform,
  type PerfDiagnostics,
  type RestoreDemoBoardInput,
  RestoreDemoBoardInputSchema,
  type RestoreDemoBoardResult,
  resolveAppThemeState,
  type SearchInspirationsInput,
  SetAiApiKeyInputSchema,
  SetAppThemeInputSchema,
  type StartComponentRefineInput,
  StartComponentRefineInputSchema,
  type StartComponentReplicationInput,
  StartComponentReplicationInputSchema,
  type StartImageAnalysisInput,
  type StartTasteDistillationInput,
  type TasteDetail,
  type TasteManifest,
  toInspirationListItem,
  type UpdateAiSettingsInput,
  type UpdateInspirationInput,
  type UpsertBoardInput,
  type UpsertComponentInput,
  UpsertComponentInputSchema,
  type UpsertTasteInput,
  type VaultEvent,
  type VaultStatus,
} from "../ipc-schemas.js";
import {
  type AiProviderId,
  type BoardEntity,
  type BowerDeepLink,
  ComponentMetaSchema,
  type CreateBoardInput,
  type DesignTokensDtcg,
  SafeSlugSchema,
  type UpdateBoardInput,
  type VaultManifest,
} from "../schemas.js";
import { deriveTasteTokens } from "../taste-engine.js";

export interface StarterSeedFixtures {
  manifest: VaultManifest;
  boards: BoardEntity[];
  inspirations: InspirationMeta[];
  tastes: TasteDetail[];
  components: ComponentDetail[];
}

export interface MockBowerBridgeController {
  bridge: BowerHostBridge;
  emitDeepLink(link: BowerDeepLink): void;
  emitVaultEvent(event: VaultEvent): void;
  getSnapshot(): {
    vaultStatus: VaultStatus;
    boards: BoardEntity[];
    inspirations: InspirationMeta[];
    tastes: TasteDetail[];
    components: ComponentDetail[];
  };
}

const DEFAULT_INSTANCE_KEY = "a".repeat(64);
const FIXED_SEED_TIME = "2026-12-14T00:00:00.000Z";
const SEED_BRIDGE_SECRET = "MockBridgeSecret1234567890abcd";

function mockHexDigest(seed: string): string {
  const parts: string[] = [];
  for (let round = 0; round < 8; round += 1) {
    let hash = 2166136261 ^ round;
    for (let index = 0; index < seed.length; index += 1) {
      hash ^= seed.charCodeAt(index) + round;
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    parts.push(hash.toString(16).padStart(8, "0"));
  }
  return parts.join("").slice(0, 64);
}

function inferMediaKind(item: InspirationMeta): "image" | "gif" | "video" {
  if (item.mediaKind) {
    return item.mediaKind;
  }
  if (item.ext === "gif") {
    return "gif";
  }
  if (item.ext === "mp4" || item.ext === "webm") {
    return "video";
  }
  return "image";
}

function makeMockDesignMd(manifest: TasteManifest, tokens: DesignTokensDtcg): string {
  return [
    DESIGN_MD_DERIVED_START,
    `# ${manifest.name}`,
    "",
    `- **Slug**: \`${manifest.slug}\``,
    `- **Version**: v${manifest.version}`,
    `- **Spacing Scale**: \`${tokens.spacingScale}\``,
    `- **Radius Scale**: \`${tokens.radiusScale}\``,
    `- **Elevation Scale**: \`${tokens.elevationScale}\``,
    `- **Neutral Warmth**: \`${tokens.neutralWarmth}\``,
    "- **Dimensions**: Color · Surface · Border · Typography · Radius · Spacing · Elevation · Motion",
    "",
    "### 1. Color Tokens",
    "### 2. Surface Tokens",
    "### 3. Border Tokens",
    "### 4. Typography Tokens",
    "### 5. Radius Tokens",
    "### 6. Spacing Tokens",
    "### 7. Elevation Tokens",
    "### 8. Motion Tokens",
    "",
    "### Reduced Motion Guidance",
    "",
    "- Respect `@media (prefers-reduced-motion: reduce)`: replace springs and transforms with instant state changes (<=1ms).",
    DESIGN_MD_DERIVED_END,
    "",
    "## Personal Do",
    "",
    "- Keep generous breathing room around focal cards",
    "",
    "## Personal Don't",
    "",
    "- Avoid competing saturated accents on neutral surfaces",
    "",
  ].join("\n");
}

export function createStarterSeedFixtures(): StarterSeedFixtures {
  const manifest: VaultManifest = {
    schemaVersion: 1,
    vaultId: "550e8400-e29b-41d4-a716-446655440000",
    name: "Starter Demo Vault",
    starterDemoSeeded: true,
    createdAt: FIXED_SEED_TIME,
    updatedAt: FIXED_SEED_TIME,
  };

  const boards: BoardEntity[] = [
    {
      slug: "starter-demo",
      name: "Starter Demo",
      description: "Curated starter board for exploring Bower v3",
      parentId: null,
      isDemo: true,
      createdAt: FIXED_SEED_TIME,
      updatedAt: FIXED_SEED_TIME,
    },
  ];

  const inspirations: InspirationMeta[] = [
    {
      id: "demo-insp-01",
      instanceUid: "11111111-1111-4111-8111-111111111101",
      blobSha256: "1".repeat(64),
      mimeType: "image/webp",
      ext: "webp",
      sizeBytes: 1024,
      width: 960,
      height: 640,
      title: "纸脊晨光",
      notes: "暖白手工纸单折，左侧晨光擦过纤维，留一条斜长阴影，大面积奶白留空。",
      captureSource: "demo",
      boardSlugs: ["starter-demo"],
      tags: ["纸张", "侧光", "留白"],
      dimensions: ["texture", "layout"],
      paletteOklch: ["oklch(0.96 0.01 80)", "oklch(0.55 0.2 255)", "oklch(0.24 0.02 250)"],
      isDemo: true,
      status: "active",
      createdAt: FIXED_SEED_TIME,
      updatedAt: FIXED_SEED_TIME,
    },
    {
      id: "demo-insp-02",
      instanceUid: "11111111-1111-4111-8111-111111111102",
      blobSha256: "2".repeat(64),
      mimeType: "image/webp",
      ext: "webp",
      sizeBytes: 1024,
      width: 960,
      height: 640,
      title: "深蓝折射",
      notes: "一块无刻字的厚棱玻璃立在深灰台面，逆光只在下缘折出一线钴蓝，低调暗场。",
      captureSource: "demo",
      boardSlugs: ["starter-demo"],
      tags: ["玻璃", "折射", "深蓝"],
      dimensions: ["color", "texture"],
      paletteOklch: ["oklch(0.22 0.015 245)", "oklch(0.72 0.16 220)"],
      isDemo: true,
      status: "active",
      createdAt: FIXED_SEED_TIME,
      updatedAt: FIXED_SEED_TIME,
    },
  ];

  const derived = deriveTasteTokens({
    paletteOklch: inspirations[0]?.paletteOklch,
    spacingScale: "balanced",
    radiusScale: "restrained",
    elevationScale: "glass",
    neutralWarmth: "neutral",
  });

  const tasteManifest: TasteManifest = {
    slug: "starter-demo-taste",
    instanceUid: "22222222-2222-4222-8222-222222222201",
    name: "Starter Demo Taste",
    summary: "Balanced light surface system with restrained radius and hairline borders.",
    sourceInspirationIds: inspirations.map((i) => i.id),
    tags: ["starter", "demo"],
    isDemo: true,
    version: 1,
    createdAt: FIXED_SEED_TIME,
    updatedAt: FIXED_SEED_TIME,
  };

  const tastes: TasteDetail[] = [
    {
      manifest: tasteManifest,
      tokens: derived.tokens,
      designMd: makeMockDesignMd(tasteManifest, derived.tokens),
    },
  ];

  const components: ComponentDetail[] = [
    {
      meta: {
        slug: "demo-action-bar",
        instanceUid: "33333333-3333-4333-8333-333333333301",
        name: "Demo Action Bar",
        category: "navigation",
        framework: "react-tailwind",
        tasteSlug: "starter-demo-taste",
        sourceInspirationIds: ["demo-insp-01"],
        isStarterTemplate: true,
        isDemo: true,
        status: "canonical",
        version: 1,
        createdAt: FIXED_SEED_TIME,
        updatedAt: FIXED_SEED_TIME,
      },
      code: 'export function DemoActionBar() { return <div className="rounded-xl border p-3" />; }\n',
    },
  ];

  return { manifest, boards, inspirations, tastes, components };
}

export function createMockBowerHostBridge(options?: {
  seedStarterDemo?: boolean;
  appInfo?: Partial<AppInfo>;
}): MockBowerBridgeController {
  const fixtures = createStarterSeedFixtures();
  let vaultOpen = true;
  let vaultEpoch = 1;
  let demoClearGeneration = 0;
  let manifest: VaultManifest = { ...fixtures.manifest };
  const boards = new Map<string, BoardEntity>(
    (options?.seedStarterDemo ? fixtures.boards : []).map((b) => [b.slug, b]),
  );
  const inspirations = new Map<string, InspirationMeta>(
    (options?.seedStarterDemo ? fixtures.inspirations : []).map((i) => [i.id, i]),
  );
  const tastes = new Map<string, TasteDetail>(
    (options?.seedStarterDemo ? fixtures.tastes : []).map((t) => [t.manifest.slug, t]),
  );
  const components = new Map<string, ComponentDetail>(
    (options?.seedStarterDemo ? fixtures.components : []).map((c) => [c.meta.slug, c]),
  );

  const deepLinkListeners = new Set<(link: BowerDeepLink) => void>();
  const vaultEventListeners = new Set<(event: VaultEvent) => void>();
  const mockAuthStorage = new Map<string, string>();
  const mockAuthRevocations: Array<{
    key: string;
    match: Parameters<typeof evaluateAuthStorageRemovalWithParent>[3];
  }> = [];
  const mockParentRaw = (key: string): string | null =>
    isAuthSessionUserStorageKey(key)
      ? (mockAuthStorage.get(key.slice(0, -"-user".length)) ?? null)
      : null;
  const mockRevocationOutcome = (key: string, raw: string | null) => {
    if (raw === null || raw === "") {
      return "absent" as const;
    }
    for (const record of mockAuthRevocations) {
      if (record.key !== key) continue;
      const outcome = evaluateAuthStorageRemovalWithParent(
        key,
        raw,
        mockParentRaw(key),
        record.match,
      );
      if (outcome === "removed") {
        return outcome;
      }
    }
    return "preserved" as const;
  };
  const keyStatusMap = new Map<AiProviderId, AiKeyStatus>([
    ["gemini", { provider: "gemini", configured: false, updatedAt: null, keyHint: null }],
    [
      "openai-compatible",
      { provider: "openai-compatible", configured: false, updatedAt: null, keyHint: null },
    ],
  ]);

  let aiSettings: AiSettings = AiSettingsSchema.parse({});
  const aiJobs = new Map<string, AiJobRecord>();
  let themePreference: AppThemePreference = "dark";
  let bridgePort = 39482;
  const serverId = "srv_mock_bridge";
  let bridgeSecret = SEED_BRIDGE_SECRET;
  let rotatedAt = FIXED_SEED_TIME;
  let seq = 0;

  const nowIso = () => new Date().toISOString();

  const emitVaultEvent = (event: VaultEvent) => {
    for (const listener of vaultEventListeners) {
      listener(event);
    }
  };

  const computeScopeCounts = (): InspirationScopeCounts => {
    let inbox = 0;
    let personalTotal = 0;
    let personalEvidence = 0;
    const byBoard: Record<string, number> = {};
    let activeTotal = 0;
    for (const item of inspirations.values()) {
      if (item.trashedAt) {
        continue;
      }
      activeTotal += 1;
      if (item.isDemo !== true) {
        personalTotal += 1;
        if (item.boardSlugs.length === 0) {
          inbox += 1;
        }
        if (item.excludedFromTaste !== true) {
          personalEvidence += 1;
        }
      }
      for (const slug of item.boardSlugs) {
        byBoard[slug] = (byBoard[slug] ?? 0) + 1;
      }
    }
    return {
      all: activeTotal,
      inbox,
      personalTotal,
      personalEvidence,
      byBoard,
    };
  };

  const buildStatus = (): VaultStatus => ({
    isOpen: vaultOpen,
    vaultDir: vaultOpen ? "/mock/bower-vault" : null,
    cacheDir: vaultOpen ? "/mock/bower-cache" : null,
    indexDbPath: vaultOpen ? "/mock/bower-cache/index.sqlite" : null,
    manifest: vaultOpen ? manifest : null,
    counts: {
      inspirations: [...inspirations.values()].filter((item) => !item.trashedAt).length,
      boards: boards.size,
      tastes: tastes.size,
      components: components.size,
    },
    scopeCounts: vaultOpen
      ? computeScopeCounts()
      : { all: 0, inbox: 0, personalTotal: 0, personalEvidence: 0, byBoard: {} },
    lastReconciledAt: vaultOpen ? nowIso() : null,
    vaultInstanceKey: vaultOpen ? DEFAULT_INSTANCE_KEY : "",
    vaultEpoch: vaultOpen ? vaultEpoch : 0,
    demoClearGeneration,
  });

  const assertSession = (session: { vaultInstanceKey: string; vaultEpoch: number }) => {
    if (session.vaultInstanceKey !== DEFAULT_INSTANCE_KEY || session.vaultEpoch !== vaultEpoch) {
      throw new BowerError("VAULT_TARGET_MISMATCH", "Stale vault session target");
    }
  };

  const appInfo: AppInfo = {
    name: "Bower",
    version: "3.0.0",
    platform: normalizeBowerPlatform("other"),
    arch: "x64",
    electronVersion: "45.7.0",
    nodeVersion: "24.0.0",
    isPackaged: false,
    ...options?.appInfo,
  };

  const bridge: BowerHostBridge = {
    app: {
      getInfo: async () => appInfo,
      openExternal: async () => undefined,
      onDeepLink: (listener) => {
        deepLinkListeners.add(listener);
        return () => deepLinkListeners.delete(listener);
      },
      signalDeepLinkReady: async () => undefined,
      getTheme: async () => resolveAppThemeState(themePreference, false),
      setTheme: async (theme) => {
        const parsed = SetAppThemeInputSchema.parse({ theme });
        themePreference = parsed.theme;
        return resolveAppThemeState(themePreference, false);
      },
      getZoomFactor: async () => 1,
      getPerfDiagnostics: async (): Promise<PerfDiagnostics> => ({
        whenReadyMs: 1,
        windowCreatedMs: 2,
        readyToShowMs: 5,
        didFinishLoadMs: 8,
        hits: 0,
        misses: 0,
        hitP95Ms: 0,
        coldStart: {
          processStartTimeMs: Date.now(),
          whenReadyMs: 1,
          windowCreatedMs: 2,
          readyToShowMs: 5,
          didFinishLoadMs: 8,
          vaultReadyMs: 10,
        },
        media: {
          hits: 0,
          misses: 0,
          notModifiedCount: 0,
          hitP95Ms: 0,
          lruSize: 0,
          lruCapacity: 4096,
        },
        ipc: {
          totalCalls: 0,
          totalBytes: 0,
          channels: [],
        },
      }),
    },
    events: {
      onVaultEvent: (listener) => {
        vaultEventListeners.add(listener);
        return () => vaultEventListeners.delete(listener);
      },
    },
    vault: {
      getStatus: async () => buildStatus(),
      getStartupState: async () => ({ status: "ready", vault: buildStatus() }),
      openVault: async (input) => {
        vaultOpen = true;
        vaultEpoch += 1;
        manifest = { ...manifest, name: input.name ?? manifest.name, updatedAt: nowIso() };
        const status = buildStatus();
        emitVaultEvent({
          type: "vault:switched",
          vaultInstanceKey: status.vaultInstanceKey,
          vaultEpoch: status.vaultEpoch,
          ts: nowIso(),
          vaultDir: status.vaultDir ?? "/mock/bower-vault",
          vaultId: manifest.vaultId,
          demoClearGeneration,
        });
        return status;
      },
      selectVaultDirectory: async () => ({ canceled: false, vaultDir: "/mock/bower-vault" }),
      openVaultDirectory: async () => undefined,
      rebuildIndex: async () => {
        const status = buildStatus();
        emitVaultEvent({
          type: "vault:reconciled",
          vaultInstanceKey: status.vaultInstanceKey,
          vaultEpoch: status.vaultEpoch,
          ts: nowIso(),
          backfilledReceipts: 0,
          counts: status.counts,
          scopeCounts: status.scopeCounts,
          entity: "vault",
          action: "reconciled",
          requiresFullRefresh: true,
        });
        return {
          rebuiltAt: nowIso(),
          durationMs: 1,
          counts: status.counts,
        };
      },
      clearDemoBoard: async (input: ClearDemoBoardInput): Promise<ClearDemoBoardResult> => {
        const parsed = ClearDemoBoardInputSchema.parse(input);
        assertSession(parsed.session);
        const removedBoardSlugs: string[] = [];
        const removedInspirationIds: string[] = [];
        const removedTasteSlugs: string[] = [];
        const removedComponentSlugs: string[] = [];

        for (const [slug, board] of boards.entries()) {
          if (board.isDemo) {
            boards.delete(slug);
            removedBoardSlugs.push(slug);
          }
        }
        const demoBoardSet = new Set(removedBoardSlugs);
        for (const [id, insp] of inspirations.entries()) {
          if (insp.isDemo) {
            inspirations.delete(id);
            removedInspirationIds.push(id);
          } else if (insp.boardSlugs.some((slug) => demoBoardSet.has(slug))) {
            inspirations.set(id, {
              ...insp,
              boardSlugs: insp.boardSlugs.filter((slug) => !demoBoardSet.has(slug)),
              updatedAt: nowIso(),
            });
          }
        }
        for (const [slug, taste] of tastes.entries()) {
          if (taste.manifest.isDemo) {
            tastes.delete(slug);
            removedTasteSlugs.push(slug);
          }
        }
        for (const [slug, comp] of components.entries()) {
          if (comp.meta.isDemo) {
            components.delete(slug);
            removedComponentSlugs.push(slug);
          }
        }

        manifest = { ...manifest, starterDemoSeeded: true, updatedAt: nowIso() };
        demoClearGeneration += 1;
        const clearedCount =
          removedBoardSlugs.length +
          removedInspirationIds.length +
          removedTasteSlugs.length +
          removedComponentSlugs.length;
        return {
          removedBoardSlugs,
          removedInspirationIds,
          removedTasteSlugs,
          removedComponentSlugs,
          removedBlobCount: removedInspirationIds.length,
          clearedCount,
          vaultInstanceKey: DEFAULT_INSTANCE_KEY,
          vaultEpoch,
          clearGeneration: demoClearGeneration,
        };
      },
      restoreDemoBoard: async (input: RestoreDemoBoardInput): Promise<RestoreDemoBoardResult> => {
        const parsed = RestoreDemoBoardInputSchema.parse(input);
        assertSession(parsed.expectedSession);
        if (
          parsed.expectedClearGeneration !== undefined &&
          parsed.expectedClearGeneration !== demoClearGeneration
        ) {
          throw new BowerError("VAULT_TARGET_MISMATCH", "Stale demo clear generation");
        }
        const occupiedTargets: string[] = [];
        for (const b of fixtures.boards) {
          const existing = boards.get(b.slug);
          if (existing && !existing.isDemo) occupiedTargets.push(`board:${b.slug}`);
        }
        for (const i of fixtures.inspirations) {
          const existing = inspirations.get(i.id);
          if (existing && !existing.isDemo) occupiedTargets.push(`inspiration:${i.id}`);
        }
        for (const t of fixtures.tastes) {
          const existing = tastes.get(t.manifest.slug);
          if (existing && !existing.manifest.isDemo) {
            occupiedTargets.push(`taste:${t.manifest.slug}`);
          }
        }
        for (const c of fixtures.components) {
          const existing = components.get(c.meta.slug);
          if (existing && !existing.meta.isDemo) occupiedTargets.push(`component:${c.meta.slug}`);
        }
        if (occupiedTargets.length > 0) {
          return {
            restored: false,
            skippedReason: "DEMO_SEED_OCCUPIED",
            occupiedTargets,
            vaultInstanceKey: DEFAULT_INSTANCE_KEY,
            vaultEpoch,
            clearGeneration: demoClearGeneration,
          };
        }
        for (const b of fixtures.boards) boards.set(b.slug, b);
        for (const i of fixtures.inspirations) inspirations.set(i.id, i);
        for (const t of fixtures.tastes) tastes.set(t.manifest.slug, t);
        for (const c of fixtures.components) components.set(c.meta.slug, c);
        demoClearGeneration += 1;
        const status = buildStatus();
        emitVaultEvent({
          type: "entity-mutation",
          vaultInstanceKey: status.vaultInstanceKey,
          vaultEpoch: status.vaultEpoch,
          ts: nowIso(),
          entity: "vault",
          action: "demo-restored",
          counts: status.counts,
          scopeCounts: status.scopeCounts,
          requiresFullRefresh: true,
        });
        return {
          restored: true,
          restoredBoardSlugs: fixtures.boards.map((b) => b.slug),
          restoredInspirationIds: fixtures.inspirations.map((i) => i.id),
          restoredTasteSlugs: fixtures.tastes.map((t) => t.manifest.slug),
          restoredComponentSlugs: fixtures.components.map((c) => c.meta.slug),
          vaultInstanceKey: DEFAULT_INSTANCE_KEY,
          vaultEpoch,
          clearGeneration: demoClearGeneration,
        };
      },
    },
    inspirations: {
      list: async (query?: ListInspirationsQuery) => {
        const items = [...inspirations.values()].filter((item) => {
          if (query?.onlyTrashed) {
            if (!item.trashedAt) return false;
          } else if (!query?.includeTrashed && item.trashedAt) {
            return false;
          }
          if (query?.includeDemo === false && item.isDemo) return false;
          if (query?.boardSlug && !item.boardSlugs.includes(query.boardSlug)) return false;
          if (query?.unassignedOnly && item.boardSlugs.length > 0) return false;
          if (query?.status && item.status !== query.status) return false;
          if (query?.tag && !item.tags.includes(query.tag)) return false;
          if (query?.dimension && !(item.dimensions ?? []).includes(query.dimension)) return false;
          if (
            query?.excludedFromTaste !== undefined &&
            Boolean(item.excludedFromTaste) !== query.excludedFromTaste
          ) {
            return false;
          }
          if (query?.mediaKind && inferMediaKind(item) !== query.mediaKind) {
            return false;
          }
          return true;
        });
        return items.slice(query?.offset ?? 0, (query?.offset ?? 0) + (query?.limit ?? 200));
      },
      listPage: async (rawInput?: InspirationListPageInput) => {
        const query = InspirationListPageInputSchema.parse(rawInput ?? {});
        const filtered = [...inspirations.values()].filter((item) => {
          if (query.onlyTrashed) {
            if (!item.trashedAt) return false;
          } else if (!query.includeTrashed && item.trashedAt) {
            return false;
          }
          if (!query.includeDemo && item.isDemo) return false;
          if (query.boardSlug && !item.boardSlugs.includes(query.boardSlug)) return false;
          if (query.unassignedOnly && item.boardSlugs.length > 0) return false;
          if (query.status && item.status !== query.status) return false;
          if (query.tag && !item.tags.includes(query.tag)) return false;
          if (query.dimension && !(item.dimensions ?? []).includes(query.dimension)) return false;
          if (
            query.excludedFromTaste !== undefined &&
            Boolean(item.excludedFromTaste) !== query.excludedFromTaste
          ) {
            return false;
          }
          if (query.mediaKind && inferMediaKind(item) !== query.mediaKind) {
            return false;
          }
          return true;
        });
        const slice = filtered.slice(query.offset, query.offset + query.limit);
        const items = slice.map((item) => toInspirationListItem(item, query.compact));
        const hasMore = query.offset + items.length < filtered.length;
        return {
          items,
          total: filtered.length,
          hasMore,
          nextOffset: hasMore ? query.offset + items.length : null,
        };
      },
      get: async (id) => inspirations.get(id) ?? null,
      importImage: async (rawInput: ImportImageInput) => {
        const input = ImportImageInputSchema.parse(rawInput);
        if (input.expectedSession) {
          assertSession(input.expectedSession);
        }
        seq += 1;
        const id = `insp_mock_${seq}`;
        const sha = `${String(seq).padStart(8, "0")}${"a".repeat(56)}`;
        const now = nowIso();
        const item: InspirationMeta = {
          id,
          instanceUid: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
          blobSha256: sha,
          mimeType: "image/png",
          ext: "png",
          sizeBytes: input.bytes?.byteLength ?? 1024,
          width: 800,
          height: 600,
          title: input.title ?? input.fileName ?? id,
          notes: input.notes ?? "",
          sourcePageUrl: input.sourcePageUrl,
          sourceImageUrl: input.sourceImageUrl,
          captureSource: input.captureSource ?? "manual",
          boardSlugs: [...(input.boardSlugs ?? [])],
          tags: [...(input.tags ?? [])],
          dimensions: input.dimensions?.length ? [...input.dimensions] : undefined,
          excludedFromTaste: input.excludedFromTaste,
          paletteOklch: input.paletteOklch?.length
            ? [...input.paletteOklch]
            : ["oklch(0.55 0.2 255)"],
          isDemo: input.isDemo,
          status: "active",
          trashedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        inspirations.set(id, item);
        return { inspiration: item, deduplicated: false, thumbGenerated: true };
      },
      importMedia: async (rawInput: ImportMediaInput): Promise<ImportMediaResult> => {
        const input = ImportMediaInputSchema.parse(rawInput);
        if (input.expectedSession) {
          assertSession(input.expectedSession);
        }
        seq += 1;
        const id = `insp_mock_${seq}`;
        const sha = `${String(seq).padStart(8, "0")}${"a".repeat(56)}`;
        const now = nowIso();
        const sourceName = (input.fileName ?? input.filePath).toLowerCase();
        const ext: InspirationMeta["ext"] = sourceName.endsWith(".mp4")
          ? "mp4"
          : sourceName.endsWith(".webm")
            ? "webm"
            : sourceName.endsWith(".gif")
              ? "gif"
              : sourceName.endsWith(".webp")
                ? "webp"
                : sourceName.endsWith(".avif")
                  ? "avif"
                  : sourceName.endsWith(".jpg") || sourceName.endsWith(".jpeg")
                    ? "jpg"
                    : "png";
        const mimeType: InspirationMeta["mimeType"] =
          ext === "mp4"
            ? "video/mp4"
            : ext === "webm"
              ? "video/webm"
              : ext === "gif"
                ? "image/gif"
                : ext === "webp"
                  ? "image/webp"
                  : ext === "avif"
                    ? "image/avif"
                    : ext === "jpg"
                      ? "image/jpeg"
                      : "image/png";
        const mediaKind: InspirationMeta["mediaKind"] =
          ext === "mp4" || ext === "webm" ? "video" : ext === "gif" ? "gif" : "image";
        const item: InspirationMeta = {
          id,
          instanceUid: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
          blobSha256: sha,
          mimeType,
          ext,
          mediaKind,
          sizeBytes: 1024,
          width: mediaKind === "video" ? 1920 : 800,
          height: mediaKind === "video" ? 1080 : 600,
          durationMs: mediaKind === "video" ? 5000 : mediaKind === "gif" ? 1200 : undefined,
          frameCount: mediaKind === "gif" ? 24 : undefined,
          posterSha256: mediaKind === "video" ? sha : undefined,
          hasAudio: mediaKind === "video" ? false : undefined,
          title: input.title ?? input.fileName ?? id,
          notes: input.notes ?? "",
          sourcePageUrl: input.sourcePageUrl,
          sourceImageUrl: input.sourceImageUrl,
          captureSource: input.captureSource ?? "manual",
          boardSlugs: [...(input.boardSlugs ?? [])],
          tags: [...(input.tags ?? [])],
          dimensions: input.dimensions?.length ? [...input.dimensions] : undefined,
          excludedFromTaste: input.excludedFromTaste,
          paletteOklch: ["oklch(0.55 0.2 255)"],
          isDemo: input.isDemo,
          status: "active",
          trashedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        inspirations.set(id, item);
        return { inspiration: item, deduplicated: false, thumbGenerated: true };
      },
      update: async (input: UpdateInspirationInput) => {
        const existing = inspirations.get(input.id);
        if (!existing) {
          throw new BowerError("INSPIRATION_NOT_FOUND", `Inspiration not found: ${input.id}`);
        }
        const next: InspirationMeta = {
          ...existing,
          title: input.title ?? existing.title,
          notes: input.notes ?? existing.notes,
          boardSlugs: input.boardSlugs ?? existing.boardSlugs,
          tags: input.tags ?? existing.tags,
          dimensions: input.dimensions ?? existing.dimensions,
          excludedFromTaste: input.excludedFromTaste ?? existing.excludedFromTaste,
          paletteOklch: input.paletteOklch ?? existing.paletteOklch,
          status: input.status ?? existing.status,
          updatedAt: nowIso(),
        };
        inspirations.set(next.id, next);
        return next;
      },
      delete: async ({ id }) => {
        if (!inspirations.delete(id)) {
          throw new BowerError("INSPIRATION_NOT_FOUND", `Inspiration not found: ${id}`);
        }
        return { deletedId: id, removedBlobCount: 1 };
      },
      trash: async (id: string) => {
        const existing = inspirations.get(id);
        if (!existing) {
          throw new BowerError("INSPIRATION_NOT_FOUND", `Inspiration not found: ${id}`);
        }
        const now = nowIso();
        const next: InspirationMeta = { ...existing, trashedAt: now, updatedAt: now };
        inspirations.set(id, next);
        const status = buildStatus();
        emitVaultEvent({
          type: "inspiration:updated",
          vaultInstanceKey: status.vaultInstanceKey,
          vaultEpoch: status.vaultEpoch,
          ts: now,
          entity: "inspiration",
          action: "updated",
          id: next.id,
          inspiration: toInspirationListItem(next, false),
          counts: status.counts,
          scopeCounts: status.scopeCounts,
          requiresFullRefresh: false,
        });
        return next;
      },
      restore: async (id: string) => {
        const existing = inspirations.get(id);
        if (!existing) {
          throw new BowerError("INSPIRATION_NOT_FOUND", `Inspiration not found: ${id}`);
        }
        const now = nowIso();
        const next: InspirationMeta = { ...existing, trashedAt: null, updatedAt: now };
        inspirations.set(id, next);
        const status = buildStatus();
        emitVaultEvent({
          type: "inspiration:updated",
          vaultInstanceKey: status.vaultInstanceKey,
          vaultEpoch: status.vaultEpoch,
          ts: now,
          entity: "inspiration",
          action: "updated",
          id: next.id,
          inspiration: toInspirationListItem(next, false),
          counts: status.counts,
          scopeCounts: status.scopeCounts,
          requiresFullRefresh: false,
        });
        return next;
      },
      emptyTrash: async () => {
        const removedIds: string[] = [];
        for (const [id, item] of inspirations.entries()) {
          if (item.trashedAt) {
            inspirations.delete(id);
            removedIds.push(id);
          }
        }
        const status = buildStatus();
        for (const id of removedIds) {
          emitVaultEvent({
            type: "inspiration:deleted",
            vaultInstanceKey: status.vaultInstanceKey,
            vaultEpoch: status.vaultEpoch,
            ts: nowIso(),
            entity: "inspiration",
            action: "deleted",
            id,
            counts: status.counts,
            scopeCounts: status.scopeCounts,
            requiresFullRefresh: false,
          });
        }
        return { removedIds, clearedCount: removedIds.length, removedBlobCount: removedIds.length };
      },
      search: async (input: SearchInspirationsInput) => {
        const q = input.query.trim().toLowerCase();
        return [...inspirations.values()]
          .filter((item) => {
            if (input.onlyTrashed) {
              if (!item.trashedAt) return false;
            } else if (!input.includeTrashed && item.trashedAt) {
              return false;
            }
            if (!q) return true;
            return (
              item.title.toLowerCase().includes(q) ||
              item.notes.toLowerCase().includes(q) ||
              item.tags.some((t) => t.toLowerCase().includes(q))
            );
          })
          .slice(0, input.limit ?? 100);
      },
      filterByColor: async (
        input: FilterInspirationsByColorInput,
      ): Promise<ColorFilteredInspirationItem[]> => {
        const target = oklchToOklab(parseOklchString(input.targetOklch));
        const maxDistance = input.maxDistance ?? 0.16;
        const results: ColorFilteredInspirationItem[] = [];
        for (const item of inspirations.values()) {
          if (input.onlyTrashed) {
            if (!item.trashedAt) continue;
          } else if (!input.includeTrashed && item.trashedAt) {
            continue;
          }
          if (input.includeDemo === false && item.isDemo) continue;
          if (input.boardSlug && !item.boardSlugs.includes(input.boardSlug)) continue;
          if (input.status && item.status !== input.status) continue;
          if (input.dimension && !(item.dimensions ?? []).includes(input.dimension)) continue;
          let bestDist = Number.POSITIVE_INFINITY;
          let bestSwatch = "";
          for (const rawColor of item.paletteOklch) {
            const parsed = tryParseColorToOklch(rawColor);
            if (!parsed) continue;
            const d = oklabDistance(target, oklchToOklab(parsed));
            if (d < bestDist) {
              bestDist = d;
              bestSwatch = rawColor;
            }
          }
          if (bestDist <= maxDistance) {
            results.push({
              inspiration: item,
              minDistance: bestDist,
              matchedColorOklch: bestSwatch,
            });
          }
        }
        return results.sort((a, b) => a.minDistance - b.minDistance).slice(0, input.limit ?? 200);
      },
      batchUpdateDimensions: async (input: BatchUpdateInspirationDimensionsInput) => {
        assertSession(input.session);
        const updatedIds: string[] = [];
        const updatedItems: InspirationMeta[] = [];
        const targetSet = new Set(input.dimensions);
        for (const id of input.inspirationIds) {
          const existing = inspirations.get(id);
          if (!existing) {
            throw new BowerError("INSPIRATION_NOT_FOUND", `Inspiration not found: ${id}`);
          }
          const curr = new Set(existing.dimensions ?? []);
          const mode = input.mode ?? "set";
          const nextDims =
            mode === "set"
              ? [...targetSet]
              : mode === "add"
                ? [...new Set([...curr, ...targetSet])]
                : [...curr].filter((d) => !targetSet.has(d));
          const next: InspirationMeta = {
            ...existing,
            dimensions: nextDims,
            updatedAt: nowIso(),
          };
          inspirations.set(id, next);
          updatedIds.push(id);
          updatedItems.push(next);
        }
        return { updatedIds, inspirations: updatedItems };
      },
    },
    boards: {
      list: async () =>
        [...boards.values()].map((board) => ({ ...board, parentId: board.parentId ?? null })),
      create: async (input: CreateBoardInput) => {
        if (boards.has(input.slug)) {
          throw new BowerError("VERSION_CONFLICT", `Board already exists: ${input.slug}`);
        }
        return await bridge.boards.upsert({
          slug: input.slug,
          name: input.name,
          description: input.description,
          parentId: input.parentId ?? null,
          isDemo: input.isDemo,
        });
      },
      update: async (input: UpdateBoardInput) => {
        const existing = boards.get(input.slug);
        if (!existing) {
          throw new BowerError("BOARD_NOT_FOUND", `Board not found: ${input.slug}`);
        }
        return await bridge.boards.upsert({
          slug: input.slug,
          name: input.name ?? existing.name,
          description: input.description ?? existing.description,
          parentId: input.parentId !== undefined ? input.parentId : (existing.parentId ?? null),
          isDemo: input.isDemo ?? existing.isDemo,
        });
      },
      upsert: async (input: UpsertBoardInput) => {
        const existing = boards.get(input.slug);
        const parentId =
          input.parentId !== undefined ? input.parentId : (existing?.parentId ?? null);
        if (parentId === input.slug) {
          throw new BowerError("VALIDATION_ERROR", "Board cannot be its own parent");
        }
        if (parentId !== null) {
          const visited = new Set<string>();
          let cursor: string | null | undefined = parentId;
          while (cursor) {
            if (cursor === input.slug || visited.has(cursor)) {
              throw new BowerError("VALIDATION_ERROR", "Board parent cycle detected");
            }
            visited.add(cursor);
            const parent = boards.get(cursor);
            if (!parent) {
              throw new BowerError("BOARD_NOT_FOUND", `Parent board not found: ${cursor}`);
            }
            cursor = parent.parentId ?? null;
          }
        }
        const now = nowIso();
        const next: BoardEntity = {
          slug: input.slug,
          name: input.name,
          description: input.description ?? existing?.description,
          parentId,
          isDemo: input.isDemo ?? existing?.isDemo,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };
        boards.set(next.slug, next);
        return next;
      },
      delete: async (slug) => {
        const existing = boards.get(slug);
        if (!existing) {
          throw new BowerError("BOARD_NOT_FOUND", `Board not found: ${slug}`);
        }
        for (const child of boards.values()) {
          if (child.parentId === slug) {
            boards.set(child.slug, {
              ...child,
              parentId: existing.parentId ?? null,
              updatedAt: nowIso(),
            });
          }
        }
        boards.delete(slug);
        return { deletedSlug: slug };
      },
    },
    tastes: {
      list: async () => [...tastes.values()].map((t) => t.manifest),
      get: async (slug) => tastes.get(slug) ?? null,
      upsert: async (input: UpsertTasteInput) => {
        if (input.session) assertSession(input.session);
        const existing = tastes.get(input.slug);
        if (input.createOnly && existing) {
          throw new BowerError(
            "VERSION_CONFLICT",
            `Taste "${input.slug}" already exists; createOnly refused overwrite`,
          );
        }
        if (
          existing &&
          input.expectedInstanceUid &&
          existing.manifest.instanceUid !== input.expectedInstanceUid
        ) {
          throw new BowerError("ENTITY_INSTANCE_MISMATCH", "Taste instanceUid mismatch");
        }
        if (
          existing &&
          input.expectedVersion !== undefined &&
          existing.manifest.version !== input.expectedVersion
        ) {
          throw new BowerError("VERSION_CONFLICT", "Taste version conflict");
        }
        const now = nowIso();
        const derived = deriveTasteTokens({
          spacingScale: input.tokens.spacingScale,
          radiusScale: input.tokens.radiusScale,
          elevationScale: input.tokens.elevationScale,
          neutralWarmth: input.tokens.neutralWarmth,
          minContrastRatio: input.tokens.minContrastRatio,
          swatchOverrides: input.swatchOverrides,
        });
        const nextManifest: TasteManifest = {
          slug: input.slug,
          instanceUid:
            existing?.manifest.instanceUid ??
            `33333333-3333-4333-8333-${String(++seq).padStart(12, "0")}`,
          name: input.name,
          summary: input.summary ?? "",
          sourceInspirationIds: [...(input.sourceInspirationIds ?? [])],
          tags: [...(input.tags ?? [])],
          isDemo: input.isDemo ?? existing?.manifest.isDemo,
          swatchOverrides: input.swatchOverrides ?? existing?.manifest.swatchOverrides,
          version: existing ? existing.manifest.version + 1 : 1,
          createdAt: existing?.manifest.createdAt ?? now,
          updatedAt: now,
        };
        const detail: TasteDetail = {
          manifest: nextManifest,
          tokens: { ...derived.tokens, ...input.tokens },
          designMd: existing?.designMd ?? makeMockDesignMd(nextManifest, derived.tokens),
        };
        tastes.set(input.slug, detail);
        return detail;
      },
      delete: async (slug) => {
        if (!tastes.delete(slug)) {
          throw new BowerError("TASTE_NOT_FOUND", `Taste not found: ${slug}`);
        }
        return { deletedSlug: slug };
      },
      applyAiProposal: async (input: ApplyTasteAiProposalInput) => {
        assertSession(input.session);
        const existing = tastes.get(input.slug);
        if (!existing) {
          throw new BowerError("TASTE_NOT_FOUND", `Taste not found: ${input.slug}`);
        }
        if (existing.manifest.isDemo) {
          throw new BowerError("DEMO_ASSET_READONLY_FOR_AI", "Demo taste cannot be edited by AI");
        }
        if (existing.manifest.instanceUid !== input.expectedInstanceUid) {
          throw new BowerError("ENTITY_INSTANCE_MISMATCH", "Taste instanceUid mismatch");
        }
        if (existing.manifest.version !== input.expectedVersion) {
          throw new BowerError("VERSION_CONFLICT", "Taste version conflict");
        }
        const now = nowIso();
        const nextManifest: TasteManifest = {
          ...existing.manifest,
          name: input.patch.name ?? existing.manifest.name,
          summary: input.patch.summary ?? existing.manifest.summary,
          sourceInspirationIds:
            input.patch.sourceInspirationIds ?? existing.manifest.sourceInspirationIds,
          tags: input.patch.tags ?? existing.manifest.tags,
          swatchOverrides:
            input.patch.swatchOverrides === null
              ? undefined
              : (input.patch.swatchOverrides ?? existing.manifest.swatchOverrides),
          version: existing.manifest.version + 1,
          updatedAt: now,
        };
        const nextTokens: DesignTokensDtcg = {
          minContrastRatio: input.patch.tokens.minContrastRatio ?? 4.5,
          color: input.patch.tokens.color ?? {},
          surface: input.patch.tokens.surface ?? {},
          border: input.patch.tokens.border ?? {},
          typography: input.patch.tokens.typography ?? {},
          spacing: input.patch.tokens.spacing ?? {},
          radius: input.patch.tokens.radius ?? {},
          elevation: input.patch.tokens.elevation ?? {},
          motion: input.patch.tokens.motion ?? {},
          ...input.patch.tokens,
        };
        let nextDesignMd = existing.designMd;
        if (input.patch.personalDo !== undefined || input.patch.personalDont !== undefined) {
          nextDesignMd = updatePersonalRulesInDesignMd(nextDesignMd, {
            doRules: input.patch.personalDo ?? [],
            dontRules: input.patch.personalDont ?? [],
          });
        }
        const detail: TasteDetail = {
          manifest: nextManifest,
          tokens: nextTokens,
          designMd: nextDesignMd,
        };
        tastes.set(input.slug, detail);
        return detail;
      },
    },
    components: {
      list: async (): Promise<ComponentMeta[]> => [...components.values()].map((c) => c.meta),
      get: async (slug) => components.get(slug) ?? null,
      upsert: async (input: UpsertComponentInput) => {
        const parsed = UpsertComponentInputSchema.parse(input);
        const existing = components.get(parsed.slug);
        const now = nowIso();
        const meta: ComponentMeta = {
          slug: parsed.slug,
          instanceUid:
            existing?.meta.instanceUid ??
            parsed.instanceUid ??
            `44444444-4444-4444-8444-${String(components.size + 1).padStart(12, "0")}`,
          name: parsed.name,
          category: parsed.category,
          framework: "react-tailwind",
          tasteSlug: parsed.tasteSlug ?? existing?.meta.tasteSlug,
          sourceInspirationIds: [...(parsed.sourceInspirationIds ?? [])],
          summary: parsed.summary ?? existing?.meta.summary,
          tags: parsed.tags ? [...parsed.tags] : existing?.meta.tags,
          origin: parsed.origin ?? existing?.meta.origin,
          runtimeDeps: parsed.runtimeDeps ? [...parsed.runtimeDeps] : existing?.meta.runtimeDeps,
          previewParams: parsed.previewParams ?? existing?.meta.previewParams,
          aiReplication: parsed.aiReplication ?? existing?.meta.aiReplication,
          publication: parsed.publication ?? existing?.meta.publication,
          isStarterTemplate: parsed.isStarterTemplate ?? existing?.meta.isStarterTemplate,
          isDemo: parsed.isDemo ?? existing?.meta.isDemo,
          status: parsed.status ?? "draft",
          version: existing ? existing.meta.version + 1 : 1,
          createdAt: existing?.meta.createdAt ?? now,
          updatedAt: now,
        };
        const detail: ComponentDetail = { meta, code: parsed.code };
        components.set(parsed.slug, detail);
        return detail;
      },
      delete: async (slug) => {
        if (!components.delete(slug)) {
          throw new BowerError("COMPONENT_NOT_FOUND", `Component not found: ${slug}`);
        }
        return { deletedSlug: slug };
      },
      compilePreview: async (
        input: CompileComponentPreviewInput,
      ): Promise<CompileComponentPreviewResult> => {
        const parsed = CompileComponentPreviewInputSchema.parse(input);
        const existing = parsed.slug ? components.get(parsed.slug) : undefined;
        if (parsed.slug && !existing) {
          throw new BowerError("COMPONENT_NOT_FOUND", `Component not found: ${parsed.slug}`);
        }
        const code = parsed.code ?? existing?.code;
        if (!code) {
          throw new BowerError("VALIDATION_ERROR", "Either slug or code must be provided");
        }
        const seed = [
          code,
          (parsed.runtimeDeps ?? existing?.meta.runtimeDeps ?? []).join(","),
          JSON.stringify(parsed.previewParams ?? existing?.meta.previewParams ?? {}),
          parsed.tasteSlug ?? existing?.meta.tasteSlug ?? "",
        ].join("\0");
        const cacheKey = mockHexDigest(seed);
        return {
          cacheKey,
          previewUrl: buildSandboxPreviewUrl(cacheKey),
          compiledAt: nowIso(),
          durationMs: 1,
          bundleBytes: Math.max(1, code.length),
          warnings: [],
        };
      },
      applyAiProposal: async (
        input: ApplyComponentAiProposalInput,
      ): Promise<ApplyComponentAiProposalResult> => {
        const parsed = ApplyComponentAiProposalInputSchema.parse(input);
        assertSession(parsed.session);
        const job = aiJobs.get(parsed.proposalId);
        if (!job) {
          throw new BowerError("NOT_FOUND", `AI proposal not found: ${parsed.proposalId}`);
        }
        const proposal = job.componentReplicationResult ?? job.componentRefineResult;
        if (!proposal) {
          throw new BowerError(
            "NOT_FOUND",
            `AI job has no component proposal: ${parsed.proposalId}`,
          );
        }
        const slug = SafeSlugSchema.parse(parsed.slug ?? job.targetIdOrSlug);
        const existing = components.get(slug);
        if (existing?.meta.isDemo) {
          throw new BowerError(
            "DEMO_ASSET_READONLY_FOR_AI",
            "Demo components cannot be edited by AI",
          );
        }
        if (
          parsed.expectedInstanceUid !== undefined &&
          existing?.meta.instanceUid !== parsed.expectedInstanceUid
        ) {
          throw new BowerError("ENTITY_INSTANCE_MISMATCH", "Component instanceUid mismatch");
        }
        if (
          parsed.expectedVersion !== undefined &&
          existing?.meta.version !== parsed.expectedVersion
        ) {
          throw new BowerError("VERSION_CONFLICT", "Component version conflict");
        }
        const now = nowIso();
        const existingSourceIds = existing?.meta.sourceInspirationIds ?? [];
        const jobSourceIds = job.sourceInspirationIds;
        const sourceIds =
          jobSourceIds.length > 0
            ? jobSourceIds
            : existingSourceIds.length > 0
              ? existingSourceIds
              : [job.jobId];
        const mergedTags = [
          ...new Set([...(existing?.meta.tags ?? []), ...proposal.aestheticTags]),
        ].slice(0, 24);
        const meta = ComponentMetaSchema.parse({
          slug,
          instanceUid:
            existing?.meta.instanceUid ??
            `55555555-5555-4555-8555-${String(components.size + 1).padStart(12, "0")}`,
          name: existing?.meta.name ?? slug,
          category: existing?.meta.category ?? "micro-interaction",
          framework: "react-tailwind",
          tasteSlug: existing?.meta.tasteSlug,
          sourceInspirationIds: [...sourceIds],
          summary: proposal.summary,
          tags: mergedTags,
          origin: "ai-replicate",
          runtimeDeps: [...proposal.runtimeDeps],
          previewParams: proposal.previewParams ?? existing?.meta.previewParams,
          aiReplication: {
            sourceInspirationIds: [...sourceIds],
            provider: job.provider,
            model: job.model,
            promptHash: mockHexDigest(`${job.jobId}\0${proposal.code}`),
            promptVersion: "component-v1",
            createdAt: now,
            baseComponentSlug: existing?.meta.slug,
            baseComponentVersion: existing?.meta.version,
            jobId: job.jobId,
          },
          publication: existing?.meta.publication,
          isStarterTemplate: existing?.meta.isStarterTemplate,
          isDemo: existing?.meta.isDemo,
          status: existing?.meta.status ?? "draft",
          version: existing ? existing.meta.version + 1 : 1,
          createdAt: existing?.meta.createdAt ?? now,
          updatedAt: now,
        });
        const detail: ComponentDetail = { meta, code: proposal.code };
        components.set(slug, detail);
        return detail;
      },
      exportBundle: async (
        input: ExportComponentBundleInput,
      ): Promise<ExportComponentBundleResult> => {
        const parsed = ExportComponentBundleInputSchema.parse(input);
        assertSession(parsed.session);
        const existing = components.get(parsed.slug);
        if (!existing) {
          throw new BowerError("COMPONENT_NOT_FOUND", `Component not found: ${parsed.slug}`);
        }
        const baseDir = (parsed.targetDir ?? "C:\\exports").replace(/[\\/]+$/u, "");
        return {
          slug: parsed.slug,
          exportDir: `${baseDir}/${parsed.slug}`,
          files: ["index.html", "bundle.js", "tokens.css", "preview-base.css", "meta.json"],
          exportedAt: nowIso(),
        };
      },
    },
    secrets: {
      getAiKeyStatus: async (provider) =>
        keyStatusMap.get(provider) ?? {
          provider,
          configured: false,
          updatedAt: null,
          keyHint: null,
        },
      setAiApiKey: async (provider, apiKey, expectedOrigin) => {
        const parsed = SetAiApiKeyInputSchema.parse({ provider, apiKey, expectedOrigin });
        const normalizedExpected = normalizeHttpOrigin(parsed.expectedOrigin);
        const effectiveOrigin =
          parsed.provider === "gemini"
            ? GEMINI_API_ORIGIN
            : normalizeHttpOrigin(aiSettings.openaiCompatible.baseUrl);
        if (normalizedExpected !== effectiveOrigin) {
          throw new BowerError(
            "AI_ENDPOINT_ORIGIN_CHANGED",
            `Expected origin ${normalizedExpected} does not match persisted endpoint origin ${effectiveOrigin}`,
          );
        }
        const next: AiKeyStatus = {
          provider: parsed.provider,
          configured: true,
          updatedAt: nowIso(),
          keyHint: `${parsed.apiKey.slice(0, 3)}••••${parsed.apiKey.slice(-4)}`,
        };
        keyStatusMap.set(parsed.provider, next);
        return next;
      },
      deleteAiApiKey: async (provider) => {
        const next: AiKeyStatus = {
          provider,
          configured: false,
          updatedAt: null,
          keyHint: null,
        };
        keyStatusMap.set(provider, next);
        return next;
      },
    },
    ai: {
      getSettings: async () => aiSettings,
      updateSettings: async (input: UpdateAiSettingsInput) => {
        aiSettings = AiSettingsSchema.parse({
          activeProvider: input.activeProvider ?? aiSettings.activeProvider,
          openaiCompatible: {
            ...aiSettings.openaiCompatible,
            ...input.openaiCompatible,
          },
          gemini: {
            ...aiSettings.gemini,
            ...input.gemini,
          },
        });
        return aiSettings;
      },
      startImageAnalysis: async (input: StartImageAnalysisInput) => {
        assertSession(input.session);
        const insp = inspirations.get(input.inspirationId);
        if (!insp) {
          throw new BowerError(
            "INSPIRATION_NOT_FOUND",
            `Inspiration not found: ${input.inspirationId}`,
          );
        }
        if (insp.isDemo) {
          throw new BowerError(
            "DEMO_ASSET_READONLY_FOR_AI",
            "Demo assets cannot trigger AI analysis",
          );
        }
        const provider = input.provider ?? aiSettings.activeProvider;
        const jobId = `job_mock_${++seq}`;
        const now = nowIso();
        const job: AiJobRecord = {
          jobId,
          kind: "image-analysis",
          status: "queued",
          provider,
          model:
            provider === "gemini" ? aiSettings.gemini.model : aiSettings.openaiCompatible.model,
          vaultInstanceKey: input.session.vaultInstanceKey,
          vaultEpoch: input.session.vaultEpoch,
          targetIdOrSlug: insp.id,
          targetInstanceUid: insp.instanceUid ?? "00000000-0000-4000-8000-000000000000",
          sourceInspirationIds: [insp.id],
          createdAt: now,
          updatedAt: now,
        };
        aiJobs.set(jobId, job);
        return job;
      },
      startTasteDistillation: async (input: StartTasteDistillationInput) => {
        assertSession(input.session);
        const taste = tastes.get(input.tasteSlug);
        if (!taste) {
          throw new BowerError("TASTE_NOT_FOUND", `Taste not found: ${input.tasteSlug}`);
        }
        if (taste.manifest.isDemo) {
          throw new BowerError(
            "DEMO_ASSET_READONLY_FOR_AI",
            "Demo taste cannot trigger AI distillation",
          );
        }
        const provider = input.provider ?? aiSettings.activeProvider;
        const jobId = `job_mock_${++seq}`;
        const now = nowIso();
        const job: AiJobRecord = {
          jobId,
          kind: "taste-distillation",
          status: "queued",
          provider,
          model:
            provider === "gemini" ? aiSettings.gemini.model : aiSettings.openaiCompatible.model,
          vaultInstanceKey: input.session.vaultInstanceKey,
          vaultEpoch: input.session.vaultEpoch,
          targetIdOrSlug: taste.manifest.slug,
          targetInstanceUid: taste.manifest.instanceUid ?? "00000000-0000-4000-8000-000000000000",
          targetBaseVersion: taste.manifest.version,
          sourceInspirationIds: [...input.inspirationIds],
          createdAt: now,
          updatedAt: now,
        };
        aiJobs.set(jobId, job);
        return job;
      },
      startComponentReplication: async (
        input: StartComponentReplicationInput,
      ): Promise<AiJobRecord> => {
        const parsed = StartComponentReplicationInputSchema.parse(input);
        assertSession(parsed.session);
        for (const inspirationId of parsed.sourceInspirationIds) {
          const inspiration = inspirations.get(inspirationId);
          if (!inspiration) {
            throw new BowerError(
              "INSPIRATION_NOT_FOUND",
              `Inspiration not found: ${inspirationId}`,
            );
          }
          if (inspiration.isDemo) {
            throw new BowerError(
              "DEMO_ASSET_READONLY_FOR_AI",
              "Demo assets cannot trigger AI replication",
            );
          }
        }
        if (parsed.tasteSlug && !tastes.has(parsed.tasteSlug)) {
          throw new BowerError("TASTE_NOT_FOUND", `Taste not found: ${parsed.tasteSlug}`);
        }
        const targetExisting = parsed.targetSlug ? components.get(parsed.targetSlug) : undefined;
        if (parsed.targetSlug) {
          if (parsed.targetSlug && !targetExisting) {
            throw new BowerError(
              "COMPONENT_NOT_FOUND",
              `Component not found: ${parsed.targetSlug}`,
            );
          }
          if (targetExisting?.meta.isDemo) {
            throw new BowerError(
              "DEMO_ASSET_READONLY_FOR_AI",
              "Demo components cannot be edited by AI",
            );
          }
          if (
            parsed.expectedInstanceUid !== undefined &&
            targetExisting?.meta.instanceUid !== parsed.expectedInstanceUid
          ) {
            throw new BowerError("ENTITY_INSTANCE_MISMATCH", "Component instanceUid mismatch");
          }
          if (
            parsed.expectedVersion !== undefined &&
            targetExisting?.meta.version !== parsed.expectedVersion
          ) {
            throw new BowerError("VERSION_CONFLICT", "Component version conflict");
          }
        }
        const provider = parsed.provider ?? aiSettings.activeProvider;
        const jobId = `job_mock_${++seq}`;
        const now = nowIso();
        const job: AiJobRecord = {
          jobId,
          kind: "component-replication",
          status: "queued",
          provider,
          model:
            provider === "gemini" ? aiSettings.gemini.model : aiSettings.openaiCompatible.model,
          vaultInstanceKey: parsed.session.vaultInstanceKey,
          vaultEpoch: parsed.session.vaultEpoch,
          targetIdOrSlug: parsed.targetSlug ?? `ai-component-${seq}`,
          targetInstanceUid:
            targetExisting?.meta.instanceUid ?? "00000000-0000-4000-8000-000000000000",
          targetBaseVersion: targetExisting?.meta.version,
          sourceInspirationIds: [...parsed.sourceInspirationIds],
          createdAt: now,
          updatedAt: now,
        };
        aiJobs.set(jobId, job);
        return job;
      },
      startComponentRefine: async (input: StartComponentRefineInput): Promise<AiJobRecord> => {
        const parsed = StartComponentRefineInputSchema.parse(input);
        assertSession(parsed.session);
        const existing = components.get(parsed.componentSlug);
        if (!existing) {
          throw new BowerError(
            "COMPONENT_NOT_FOUND",
            `Component not found: ${parsed.componentSlug}`,
          );
        }
        if (existing.meta.isDemo) {
          throw new BowerError(
            "DEMO_ASSET_READONLY_FOR_AI",
            "Demo components cannot be edited by AI",
          );
        }
        if (
          parsed.expectedInstanceUid !== undefined &&
          existing.meta.instanceUid !== parsed.expectedInstanceUid
        ) {
          throw new BowerError("ENTITY_INSTANCE_MISMATCH", "Component instanceUid mismatch");
        }
        if (
          parsed.expectedVersion !== undefined &&
          existing.meta.version !== parsed.expectedVersion
        ) {
          throw new BowerError("VERSION_CONFLICT", "Component version conflict");
        }
        const provider = parsed.provider ?? aiSettings.activeProvider;
        const jobId = `job_mock_${++seq}`;
        const now = nowIso();
        const job: AiJobRecord = {
          jobId,
          kind: "component-refine",
          status: "queued",
          provider,
          model:
            provider === "gemini" ? aiSettings.gemini.model : aiSettings.openaiCompatible.model,
          vaultInstanceKey: parsed.session.vaultInstanceKey,
          vaultEpoch: parsed.session.vaultEpoch,
          targetIdOrSlug: existing.meta.slug,
          targetInstanceUid: existing.meta.instanceUid ?? "00000000-0000-4000-8000-000000000000",
          targetBaseVersion: existing.meta.version,
          sourceInspirationIds: [...existing.meta.sourceInspirationIds],
          createdAt: now,
          updatedAt: now,
        };
        aiJobs.set(jobId, job);
        return job;
      },
      cancelJob: async (jobId) => {
        const job = aiJobs.get(jobId);
        if (!job) {
          throw new BowerError("NOT_FOUND", `AI job not found: ${jobId}`);
        }
        const cancelled: AiJobRecord = {
          ...job,
          status: "cancelled",
          completedAt: nowIso(),
          updatedAt: nowIso(),
        };
        aiJobs.set(jobId, cancelled);
        return cancelled;
      },
      listJobs: async (input?: ListAiJobsInput) =>
        [...aiJobs.values()]
          .filter((j) => (!input?.kind ? true : j.kind === input.kind))
          .slice(0, input?.limit ?? 50),
    },
    extensionBridge: {
      getStatus: async (): Promise<ExtensionBridgeStatus> => ({
        running: true,
        host: "127.0.0.1",
        port: bridgePort,
        serverId,
        activeClientCount: 0,
        vaultOpen,
        lastClipAt: null,
        lastError: null,
      }),
      getPairingCode: async (): Promise<ExtensionBridgePairingCode> => ({
        pairingCode: formatBridgePairingCode({ port: bridgePort, serverId, bridgeSecret }),
        port: bridgePort,
        serverId,
        rotatedAt,
      }),
      setPort: async (port) => {
        if (!Number.isInteger(port) || port < 1024 || port > 65535) {
          throw new BowerError("VALIDATION_ERROR", `Invalid bridge port: ${port}`);
        }
        bridgePort = port;
        return {
          running: true,
          host: "127.0.0.1",
          port: bridgePort,
          serverId,
          activeClientCount: 0,
          vaultOpen,
          lastClipAt: null,
          lastError: null,
        };
      },
      rotatePairingToken: async () => {
        seq += 1;
        bridgeSecret = `RotatedBridgeSecret_${String(seq).padStart(10, "0")}`;
        rotatedAt = nowIso();
        return {
          pairingCode: formatBridgePairingCode({ port: bridgePort, serverId, bridgeSecret }),
          port: bridgePort,
          serverId,
          rotatedAt,
        };
      },
    },
    auth: {
      storageGetItem: async (key: string) => {
        const raw = mockAuthStorage.get(key) ?? null;
        if (raw !== null && mockRevocationOutcome(key, raw) === "removed") {
          mockAuthStorage.delete(key);
          return null;
        }
        return raw;
      },
      storageSetItem: async (key: string, value: string) => {
        if (mockRevocationOutcome(key, value) === "removed") {
          return;
        }
        mockAuthStorage.set(key, value);
      },
      storageRemoveItem: async (key: string) => {
        mockAuthStorage.delete(key);
      },
      storageRemoveSessionIfMatches: async (key, match) => {
        const raw = mockAuthStorage.get(key) ?? null;
        const parentRaw = isAuthSessionUserStorageKey(key)
          ? (mockAuthStorage.get(key.slice(0, -"-user".length)) ?? null)
          : null;
        const outcome = evaluateAuthStorageRemovalWithParent(key, raw, parentRaw, match);
        if (outcome === "removed") {
          mockAuthStorage.delete(key);
          return { removed: true, outcome };
        }
        return { removed: false, outcome };
      },
      storageRegisterSessionRevocation: async (key, match) => {
        const already = mockAuthRevocations.some(
          (record) => record.key === key && JSON.stringify(record.match) === JSON.stringify(match),
        );
        if (!already) {
          if (mockAuthRevocations.length >= 64) {
            mockAuthRevocations.shift();
          }
          mockAuthRevocations.push({ key, match });
        }
        const raw = mockAuthStorage.get(key) ?? null;
        const outcome = evaluateAuthStorageRemovalWithParent(key, raw, mockParentRaw(key), match);
        if (outcome === "removed") {
          mockAuthStorage.delete(key);
          return { removed: true, outcome };
        }
        return { removed: false, outcome };
      },
      storageClear: async () => {
        mockAuthStorage.clear();
        mockAuthRevocations.length = 0;
      },
      storageStatus: async (): Promise<AuthStorageStatus> => ({
        available: true,
        mode: "encrypted",
      }),
      startOAuth: async (): Promise<AuthStartOAuthResult> => ({
        redirectUrl: "http://127.0.0.1:0/auth/callback?nonce=mock-bridge-nonce",
      }),
      waitOAuthCallback: async (): Promise<AuthOAuthCallbackResult> => {
        throw new BowerError("NOT_IMPLEMENTED", "Mock bridge does not implement OAuth callbacks");
      },
      cancelOAuth: async () => undefined,
      openExternalUrl: async () => undefined,
    },
    media: {
      getBlobUrl: (sha256, sessionKey) => buildBlobUrl(sha256, sessionKey),
      getThumbUrl: (sha256, size, sessionKey) => buildThumbUrl(sha256, size, sessionKey),
    },
    officialView: {
      getStatus: async () => ({ phase: "idle" }),
      load: async () => ({ phase: "ready" }),
      setBounds: async () => undefined,
      setHostState: async () => undefined,
      navigateHash: async () => undefined,
      retry: async () => ({ phase: "ready" }),
      focus: async () => undefined,
      openExternal: async () => undefined,
      clearSession: async () => ({ phase: "idle" }),
      onStateChange: () => () => undefined,
      onPaletteRequested: () => () => undefined,
      onExternalLink: () => () => undefined,
    },
    catalog: {
      getStatus: async () => ({
        snapshot: null,
        lastCheckedAt: null,
        lastError: null,
        refreshing: false,
        revision: 0,
      }),
      refresh: async () => ({
        snapshot: null,
        lastCheckedAt: null,
        lastError: null,
        refreshing: false,
        revision: 0,
      }),
      touch: async () => ({
        snapshot: null,
        lastCheckedAt: null,
        lastError: null,
        refreshing: false,
        revision: 0,
      }),
      getDetail: async () => null,
      getMedia: async () => null,
      onStatusChange: () => () => undefined,
    },
  };

  return {
    bridge,
    emitDeepLink: (link) => {
      for (const listener of deepLinkListeners) {
        listener(link);
      }
    },
    emitVaultEvent,
    getSnapshot: () => ({
      vaultStatus: buildStatus(),
      boards: [...boards.values()],
      inspirations: [...inspirations.values()],
      tastes: [...tastes.values()],
      components: [...components.values()],
    }),
  };
}
