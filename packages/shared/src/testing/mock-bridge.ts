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
  type ApplyTasteAiProposalInput,
  type AppThemePreference,
  type BatchUpdateInspirationDimensionsInput,
  type ClearDemoBoardInput,
  ClearDemoBoardInputSchema,
  type ClearDemoBoardResult,
  type ColorFilteredInspirationItem,
  type ComponentDetail,
  type ComponentMeta,
  type ExtensionBridgePairingCode,
  type ExtensionBridgeStatus,
  type FilterInspirationsByColorInput,
  type ImportImageInput,
  ImportImageInputSchema,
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
  type StartImageAnalysisInput,
  type StartTasteDistillationInput,
  type TasteDetail,
  type TasteManifest,
  toInspirationListItem,
  type UpdateAiSettingsInput,
  type UpdateInspirationInput,
  type UpsertBoardInput,
  type UpsertComponentInput,
  type UpsertTasteInput,
  type VaultEvent,
  type VaultStatus,
} from "../ipc-schemas.js";
import type {
  AiProviderId,
  BoardEntity,
  BowerDeepLink,
  DesignTokensDtcg,
  VaultManifest,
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
      width: 1200,
      height: 800,
      title: "Alabaster Grid Editorial",
      notes: "Warm paper canvas with cobalt focal button",
      captureSource: "demo",
      boardSlugs: ["starter-demo"],
      tags: ["editorial", "grid"],
      dimensions: ["layout", "color"],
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
      width: 1200,
      height: 900,
      title: "Glassmorphic Control Strip",
      notes: "Crisp hairline border over translucent slate",
      captureSource: "demo",
      boardSlugs: ["starter-demo"],
      tags: ["glass", "toolbar"],
      dimensions: ["texture", "component"],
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
  const keyStatusMap = new Map<AiProviderId, AiKeyStatus>([
    ["gemini", { provider: "gemini", configured: false, updatedAt: null, keyHint: null }],
    [
      "openai-compatible",
      { provider: "openai-compatible", configured: false, updatedAt: null, keyHint: null },
    ],
  ]);

  let aiSettings: AiSettings = AiSettingsSchema.parse({});
  const aiJobs = new Map<string, AiJobRecord>();
  let themePreference: AppThemePreference = "light";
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
    for (const item of inspirations.values()) {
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
      all: inspirations.size,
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
      inspirations: inspirations.size,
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
    version: "3.0.0-alpha.0",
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
          return true;
        });
        return items.slice(query?.offset ?? 0, (query?.offset ?? 0) + (query?.limit ?? 200));
      },
      listPage: async (rawInput?: InspirationListPageInput) => {
        const query = InspirationListPageInputSchema.parse(rawInput ?? {});
        const filtered = [...inspirations.values()].filter((item) => {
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
      search: async (input: SearchInspirationsInput) => {
        const q = input.query.trim().toLowerCase();
        return [...inspirations.values()]
          .filter((item) => {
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
      list: async () => [...boards.values()],
      upsert: async (input: UpsertBoardInput) => {
        const existing = boards.get(input.slug);
        const now = nowIso();
        const next: BoardEntity = {
          slug: input.slug,
          name: input.name,
          description: input.description ?? existing?.description,
          isDemo: input.isDemo ?? existing?.isDemo,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };
        boards.set(next.slug, next);
        return next;
      },
      delete: async (slug) => {
        if (!boards.delete(slug)) {
          throw new BowerError("BOARD_NOT_FOUND", `Board not found: ${slug}`);
        }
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
        const existing = components.get(input.slug);
        const now = nowIso();
        const meta: ComponentMeta = {
          slug: input.slug,
          name: input.name,
          category: input.category,
          framework: "react-tailwind",
          tasteSlug: input.tasteSlug,
          sourceInspirationIds: [...(input.sourceInspirationIds ?? [])],
          isStarterTemplate: input.isStarterTemplate ?? existing?.meta.isStarterTemplate,
          isDemo: input.isDemo ?? existing?.meta.isDemo,
          status: input.status ?? "draft",
          version: existing ? existing.meta.version + 1 : 1,
          createdAt: existing?.meta.createdAt ?? now,
          updatedAt: now,
        };
        const detail: ComponentDetail = { meta, code: input.code };
        components.set(input.slug, detail);
        return detail;
      },
      delete: async (slug) => {
        if (!components.delete(slug)) {
          throw new BowerError("COMPONENT_NOT_FOUND", `Component not found: ${slug}`);
        }
        return { deletedSlug: slug };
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
    media: {
      getBlobUrl: (sha256, sessionKey) => buildBlobUrl(sha256, sessionKey),
      getThumbUrl: (sha256, size, sessionKey) => buildThumbUrl(sha256, size, sessionKey),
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
