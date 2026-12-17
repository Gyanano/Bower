import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { VaultManager } from "@bower/core";
import {
  type AiKeyStatus,
  type AiSettings,
  AiSettingsSchema,
  type AiTasteDistillationProposal,
  type BoardEntity,
  type BowerDeepLink,
  type BowerHostBridge,
  createMockBowerHostBridge,
  deriveTasteTokens,
  formatMediaSessionKey,
  GEMINI_API_ORIGIN,
  type InspirationMeta,
  InspirationMetaSchema,
  RADIUS_TABLE,
  renderTasteCssVariables,
  type TasteDetail,
  type UpdateInspirationInput,
  type VaultEvent,
  type VaultSessionRef,
  type VaultStatus,
} from "@bower/shared";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { AiStatusRing } from "@/components/kokonutui/ai-status-ring";
import {
  CopyPromptButton,
  copyPayloadToClipboard,
  formatPromptForVariant,
} from "@/components/smoothui/copy-prompt-button";
import { openQuickLookExternalUrl, QuickLookModal } from "@/components/smoothui/quick-look-modal";
import {
  Button,
  ConfirmDialog,
  PanelErrorBoundary,
  SegmentedControl,
  Switch,
} from "@/components/ui";
import {
  AiDiffDrawer,
  buildApplyProposalInput,
  evaluateProposalStaleness,
  type PendingDistillationProposal,
} from "@/components/workbench/ai-diff-drawer";
import { AiKeyDrawer } from "@/components/workbench/ai-key-drawer";
import { GallerySearchInput } from "@/components/workbench/gallery-search-input";
import { InspirationCard } from "@/components/workbench/inspiration-card";
import {
  buildAcknowledgedFieldPatch,
  buildDirtyNotesPatch,
  buildDirtyTitlePatch,
  createInspectorDetailLoader,
  InspirationInspectorDrawer,
  runVersionedFieldCommit,
  shouldClearDirtyFieldAfterSave,
} from "@/components/workbench/inspiration-inspector-drawer";
import {
  computeColumnCount,
  estimateGalleryRowHeight,
  InspirationWorkspace,
} from "@/components/workbench/inspiration-workspace";
import { LiveSpecimenSuite } from "@/components/workbench/live-specimens";
import { LivingTasteRibbon } from "@/components/workbench/living-taste-ribbon";
import { PairingCardModal } from "@/components/workbench/pairing-card-modal";
import { SettingsView } from "@/components/workbench/settings-view";
import {
  ContrastGuardBadge,
  RADIUS_OPTIONS,
  TasteWorkbench,
  type TasteWorkbenchProps,
} from "@/components/workbench/taste-workbench";
import { ToastCenter } from "@/components/workbench/toast-center";
import {
  type CaptureScope,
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
import {
  advancePaginationOffset,
  applyIncrementalVaultEvent,
  getHostTheme,
  getPerfDiagnostics,
  hydrateCrossPageMatches,
  hydrateInspiration,
  type InspirationViewItem,
  importImageBinary,
  listInspirationsPage,
  mergeInspirationsForDisplay,
  recalibrateLoadedInspirationsPage,
  removeLoadedInspiration,
  getBlobUrl as resolveAdapterBlobUrl,
  getThumbUrl as resolveAdapterThumbUrl,
  runSessionBoundImageImportBatch,
  syncHostTheme,
} from "@/lib/host-bridge-adapter";
import {
  type BoundTasteDetail,
  buildTasteExportPayload,
  cleanDesignMdForExport,
  commitTasteSaveWithRollback,
  computeConfirmedEndpointOrigin,
  createWorkspaceRefreshTracker,
  deriveTasteTokensCached,
  evaluateOpenAiKeySaveGuard,
  extractPersonalRulesForEditor,
  formatTasteSaveError,
  mergePreservedSourceInspirationIds,
  resolveActiveTasteForSession,
  resolveBoundAiKeyDraft,
  summarizeContrastAudit,
  tokensToTasteSpecimenVars,
} from "@/lib/taste-helpers";
import * as rendererUtils from "@/lib/utils";
import { classifyVaultEvent } from "@/lib/vault-events";

const RENDERER_ROOT = path.resolve(import.meta.dirname, "..");
const STARTER_DEMO_DIR = path.resolve(import.meta.dirname, "../../../resources/starter-demo");

function RenderTreeCapture({
  render,
  onTree,
}: {
  render: () => React.ReactElement;
  onTree: (tree: React.ReactElement) => void;
}) {
  const tree = render();
  onTree(tree);
  return tree;
}

function renderWithElementTree(render: () => React.ReactElement): {
  html: string;
  tree: React.ReactElement;
} {
  let tree: React.ReactElement | null = null;
  const html = renderToStaticMarkup(
    React.createElement(RenderTreeCapture, {
      render,
      onTree: (captured) => {
        tree = captured;
      },
    }),
  );
  if (!tree) {
    throw new Error("Expected rendered element tree");
  }
  return { html, tree };
}

const EXPECTED_DEMO_FILES = [
  "demo-01-color-material.webp",
  "demo-02-editorial-type.webp",
  "demo-03-metric-dashboard.webp",
  "demo-04-tactile-controls.webp",
  "demo-05-bento-grid.webp",
] as const;

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__") continue;
      results.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe("Stage 2c Renderer Acceptance", () => {
  it("1. [N4] QuickLookModal uses controlled button + bridge.app.openExternal with zero target=_blank", async () => {
    const html = renderToStaticMarkup(
      React.createElement(QuickLookModal, {
        open: true,
        currentIndex: 0,
        onClose: () => undefined,
        onIndexChange: () => undefined,
        items: [
          {
            id: "insp-n4-1",
            title: "N4 Controlled External Link",
            imageUrl:
              "bower-media://blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            sourceUrl: "https://example.com/reference-ui",
          },
        ],
      }),
    );

    expect(html).not.toContain('target="_blank"');
    expect(html).not.toContain("<a ");
    expect(html).toContain('aria-label="Open source URL"');
    expect(html).toContain("<button");

    const modalSource = await fsp.readFile(
      path.join(RENDERER_ROOT, "components/smoothui/quick-look-modal.tsx"),
      "utf8",
    );
    expect(modalSource).not.toContain('target="_blank"');

    const { bridge } = createMockBowerHostBridge({ seedStarterDemo: true });
    const openSpy = vi.spyOn(bridge.app, "openExternal");
    const errors: string[] = [];

    const validOk = await openQuickLookExternalUrl("https://example.com/design", {
      openExternal: bridge.app.openExternal,
      onError: (msg) => errors.push(msg),
    });
    expect(validOk).toBe(true);
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith("https://example.com/design");
    expect(errors).toEqual([]);

    const blockedOk = await openQuickLookExternalUrl("javascript:alert(1)", {
      openExternal: bridge.app.openExternal,
      onError: (msg) => errors.push(msg),
    });
    expect(blockedOk).toBe(false);
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(errors.length).toBe(1);

    openSpy.mockRejectedValueOnce(new Error("OS shell refused URL"));
    const failedOk = await openQuickLookExternalUrl("https://example.com/fail", {
      openExternal: bridge.app.openExternal,
      onError: (msg) => errors.push(msg),
    });
    expect(failedOk).toBe(false);
    expect(errors[1]).toContain("OS shell refused URL");
  });

  it("2. Context-aware capture routing, Ctrl+V input guard, and VaultEvent epoch filtering", () => {
    const boards: BoardEntity[] = [
      {
        slug: STARTER_DEMO_BOARD_SLUG,
        name: "Starter Demo",
        isDemo: true,
        createdAt: "2026-12-14T00:00:00.000Z",
        updatedAt: "2026-12-14T00:00:00.000Z",
      },
      {
        slug: "editorial-saas",
        name: "Editorial SaaS",
        createdAt: "2026-12-14T00:00:00.000Z",
        updatedAt: "2026-12-14T00:00:00.000Z",
      },
    ];

    expect(resolveImportTarget({ kind: "all" }, boards)).toMatchObject({
      boardSlugs: [],
      redirectedFromDemo: false,
      landedIn: "inbox",
      actionKind: "none",
    });

    expect(resolveImportTarget({ kind: "inbox" }, boards)).toMatchObject({
      boardSlugs: [],
      redirectedFromDemo: false,
      landedIn: "inbox",
      actionKind: "none",
    });

    expect(resolveImportTarget({ kind: "board", slug: "editorial-saas" }, boards)).toMatchObject({
      boardSlugs: ["editorial-saas"],
      redirectedFromDemo: false,
      landedIn: "board",
      toastMessage: "已存入「Editorial SaaS」",
      actionKind: "move-to-inbox",
    });

    expect(
      resolveImportTarget({ kind: "board", slug: STARTER_DEMO_BOARD_SLUG }, boards),
    ).toMatchObject({
      boardSlugs: [],
      redirectedFromDemo: true,
      landedIn: "inbox",
      toastMessage: "已存入收件箱（演练板为示范模板）",
      actionKind: "go-inbox-taste",
    });

    // Global paste guard skips editable inputs when clipboard contains text (including mixed text+image)
    expect(
      shouldIgnoreGlobalPasteEvent({
        target: { tagName: "INPUT" },
        clipboardData: { types: ["text/plain", "Files"] },
      }),
    ).toBe(true);
    expect(
      shouldIgnoreGlobalPasteEvent({
        target: { tagName: "TEXTAREA" },
        clipboardData: { getData: () => "hello" },
      }),
    ).toBe(true);
    expect(
      shouldIgnoreGlobalPasteEvent({
        target: { tagName: "DIV", isContentEditable: true },
        clipboardData: { items: [{ kind: "string", type: "text/plain" }] },
      }),
    ).toBe(true);
    // Pure image paste even when focus is inside an input should NOT be ignored as text
    expect(
      shouldIgnoreGlobalPasteEvent({
        target: { tagName: "INPUT" },
        clipboardData: { types: ["Files"], items: [{ kind: "file", type: "image/png" }] },
      }),
    ).toBe(false);
    // Non-editable target paste always proceeds
    expect(
      shouldIgnoreGlobalPasteEvent({
        target: { tagName: "DIV", isContentEditable: false },
        clipboardData: { types: ["text/plain", "Files"] },
      }),
    ).toBe(false);

    // Epoch guard drops stale events and accepts active reconciled/extension events
    const session = { vaultInstanceKey: "a".repeat(64), vaultEpoch: 2 };
    const staleEvent: VaultEvent = {
      type: "vault:reconciled",
      vaultInstanceKey: "a".repeat(64),
      vaultEpoch: 1,
      ts: "2026-12-14T00:00:00.000Z",
      backfilledReceipts: 0,
      counts: { inspirations: 0, boards: 0, tastes: 0, components: 0 },
    };
    expect(classifyVaultEvent(staleEvent, session)).toEqual({
      accept: false,
      reason: "stale-epoch",
    });

    const freshClipEvent: VaultEvent = {
      type: "extension:activity",
      vaultInstanceKey: "a".repeat(64),
      vaultEpoch: 2,
      ts: "2026-12-14T00:00:00.000Z",
      kind: "clip:created",
      inspirationId: "insp_clip_1",
    };
    expect(classifyVaultEvent(freshClipEvent, session)).toMatchObject({
      accept: true,
      category: "extension-clip",
    });

    // [B-N5] Stale cross-vault switched event with lower/equal vaultEpoch MUST be dropped
    const staleCrossVaultSwitch: VaultEvent = {
      type: "vault:switched",
      vaultInstanceKey: "b".repeat(64),
      vaultEpoch: 1,
      ts: "2026-12-14T00:00:00.000Z",
      vaultDir: "/old/vault",
      vaultId: "550e8400-e29b-41d4-a716-446655440000",
      demoClearGeneration: 0,
    };
    expect(classifyVaultEvent(staleCrossVaultSwitch, session)).toEqual({
      accept: false,
      reason: "stale-epoch",
    });
    expect(classifyVaultEvent({ ...staleCrossVaultSwitch, vaultEpoch: 2 }, session)).toEqual({
      accept: false,
      reason: "stale-epoch",
    });
    expect(classifyVaultEvent({ ...staleCrossVaultSwitch, vaultEpoch: 3 }, session)).toMatchObject({
      accept: true,
      category: "vault-switched",
    });
    expect(classifyVaultEvent(staleCrossVaultSwitch, null)).toMatchObject({
      accept: true,
      category: "vault-switched",
    });
  });

  it("3. [N1] Mount subscribes onDeepLink before signalDeepLinkReady, opens pairing card on bower://pair, and fetches pairing code strictly on demand", async () => {
    const controller = createMockBowerHostBridge({ seedStarterDemo: true });
    const callOrder: string[] = [];

    const origOnDeepLink = controller.bridge.app.onDeepLink;
    const origSignalReady = controller.bridge.app.signalDeepLinkReady;
    const onDeepLinkSpy = vi.spyOn(controller.bridge.app, "onDeepLink").mockImplementation((cb) => {
      callOrder.push("onDeepLink");
      return origOnDeepLink(cb);
    });
    const signalReadySpy = vi
      .spyOn(controller.bridge.app, "signalDeepLinkReady")
      .mockImplementation(() => {
        callOrder.push("signalDeepLinkReady");
        return origSignalReady();
      });
    const getPairingSpy = vi.spyOn(controller.bridge.extensionBridge, "getPairingCode");

    let pairingModalOpened = false;
    const receivedLinks: BowerDeepLink[] = [];

    const unsubscribe = attachDeepLinkLifecycle(controller.bridge, (link) => {
      receivedLinks.push(link);
      if (resolveDeepLinkNavigation(link).kind === "open-pairing") {
        pairingModalOpened = true;
      }
    });

    expect(onDeepLinkSpy).toHaveBeenCalledTimes(1);
    expect(signalReadySpy).toHaveBeenCalledTimes(1);
    expect(callOrder).toEqual(["onDeepLink", "signalDeepLinkReady"]);

    controller.emitDeepLink({
      rawUrl: "bower://pair",
      action: "pair",
      params: {},
    });

    expect(receivedLinks).toHaveLength(1);
    expect(pairingModalOpened).toBe(true);
    // Pairing code must NOT be fetched automatically when modal opens
    expect(getPairingSpy).not.toHaveBeenCalled();

    const modalHtml = renderToStaticMarkup(
      React.createElement(PairingCardModal, {
        open: true,
        onClose: () => undefined,
        bridgeStatus: null,
        onCopyPairingCode: () =>
          requestAndCopyPairingCode(controller.bridge, async () => undefined),
      }),
    );
    expect(modalHtml).toContain("一键复制配对码");
    expect(getPairingSpy).not.toHaveBeenCalled();

    let copiedValue = "";
    const copyResult = await requestAndCopyPairingCode(controller.bridge, async (val) => {
      copiedValue = val;
    });
    expect(getPairingSpy).toHaveBeenCalledTimes(1);
    expect(copyResult.ok).toBe(true);
    expect(copiedValue).toMatch(/^bower-pair:v1:39482:srv_mock_bridge:/);

    unsubscribe();
  });

  it("4. CopyPromptButton outputs DESIGN.md + :root CSS Variables and surfaces clipboard failures", async () => {
    const { bridge } = createMockBowerHostBridge({ seedStarterDemo: true });
    const taste = await bridge.tastes.get("starter-demo-taste");
    if (!taste) {
      throw new Error("Expected starter-demo-taste fixture");
    }

    const agentExport = buildTasteExportPayload(taste, "agent");
    expect(agentExport).toContain("# Starter Demo Taste");
    expect(agentExport).toContain(":root {");
    expect(agentExport).toContain("--bower-color-accent-primary:");

    const formatted = formatPromptForVariant("prompt", {
      title: taste.manifest.name,
      designMd: taste.designMd,
      cssVariables: ":root {\n  --bower-color-accent-primary: oklch(0.55 0.2 255);\n}",
    });
    expect(formatted).toContain("Starter Demo Taste");
    expect(formatted).toContain(":root {");
    expect(formatted).toContain("--bower-color-accent-primary:");

    const tokensJsonExport = buildTasteExportPayload(taste, "tokens-json");
    expect(() => JSON.parse(tokensJsonExport)).not.toThrow();

    // Clean empty vault must never leak placeholder instructions into export
    const derived = deriveTasteTokens({ paletteOklch: ["oklch(0.55 0.2 255)"] });
    const cleanExport = buildTasteExportPayload(
      {
        manifest: { ...taste.manifest, name: "我的审美" },
        tokens: derived.tokens,
        designMd: [
          "<!-- bower:derived:start -->",
          "# 我的审美",
          "<!-- bower:derived:end -->",
          "",
          "## Custom Design Notes",
          "",
          "Add manual usage rules and anti-patterns below.",
          "",
        ].join("\n"),
      },
      "agent",
    );
    expect(cleanExport).not.toContain("Add manual usage rules and anti-patterns below.");
    expect(summarizeContrastAudit(derived).allPassed).toBe(true);

    // [B-N2] Copy for AI Agent flow passes cleanDesignMdForExport + cssVariables -> single ## CSS Variables header
    const cleanMdOnly = cleanDesignMdForExport(taste.designMd);
    const workbenchPrompt = formatPromptForVariant("prompt", {
      title: taste.manifest.name,
      designMd: cleanMdOnly,
      cssVariables: renderTasteCssVariables(taste.tokens),
    });
    expect(workbenchPrompt.match(/## CSS Variables/g)).toHaveLength(1);
    expect(derived.tokens.radius).toBeDefined();

    // [B-N3] Taste writeback conflict formatting + optimistic rollback helper handles rejection cleanly
    const conflictErr = formatTasteSaveError({
      code: "VERSION_CONFLICT",
      message: "Expected v2, got v3",
    });
    expect(conflictErr.isConflict).toBe(true);
    expect(conflictErr.title).toContain("版本冲突");

    let currentPreview = "compact";
    const toasts: Array<{ title: string; subtitle: string }> = [];
    const savedOk = await commitTasteSaveWithRollback({
      applyOptimistic: () => {
        currentPreview = "airy";
      },
      save: async () => {
        throw Object.assign(new Error("Stale Taste version"), { code: "VERSION_CONFLICT" });
      },
      rollback: () => {
        currentPreview = "compact";
      },
      onErrorToast: (title, subtitle) => toasts.push({ title, subtitle }),
    });
    expect(savedOk).toBe(false);
    expect(currentPreview).toBe("compact");
    expect(toasts).toHaveLength(1);
    expect(toasts[0]?.title).toContain("版本冲突");

    // [B-N4] ContrastGuardBadge and summarizeContrastAudit surface warning UI when any row has passed: false
    const failingDerived = {
      ...derived,
      contrastAudit: [
        {
          pair: "accent.fg on accent.primary",
          foregroundToken: "accent.fg",
          backgroundToken: "accent.primary",
          foreground: "oklch(0.7 0.05 90)",
          background: "oklch(0.84 0.14 90)",
          ratio: 2.1,
          requiredRatio: 4.5,
          passed: false,
        },
        ...derived.contrastAudit.slice(1),
      ],
    };
    const failSummary = summarizeContrastAudit(failingDerived);
    expect(failSummary.allPassed).toBe(false);
    expect(failSummary.failedPairs).toEqual(["accent.fg on accent.primary"]);
    expect(failSummary.headline).not.toContain("AA ✓");
    const badgeFailHtml = renderToStaticMarkup(
      React.createElement(ContrastGuardBadge, {
        summary: failSummary,
        rows: failingDerived.contrastAudit,
        showDetail: true,
        onToggleDetail: () => undefined,
      }),
    );
    expect(badgeFailHtml).not.toContain("AA ✓");
    expect(badgeFailHtml).toContain("未达 4.5:1");
    expect(badgeFailHtml).toContain("--bower-host-warning-soft");

    // Clipboard failure must be reported rather than silently swallowed
    const failure = await copyPayloadToClipboard(agentExport, async () => {
      throw new Error("Clipboard permission denied");
    });
    expect(failure).toEqual({ ok: false, error: "Clipboard permission denied" });

    const btnHtml = renderToStaticMarkup(
      React.createElement(CopyPromptButton, {
        variant: "prompt",
        data: {
          title: taste.manifest.name,
          designMd: agentExport,
        },
      }),
    );
    expect(btnHtml).toContain("Copy for AI Agent");

    // [R2-N2] RADIUS_OPTIONS labels stay strictly aligned with RADIUS_TABLE[tier].md
    for (const option of RADIUS_OPTIONS) {
      expect(option.label).toContain(RADIUS_TABLE[option.value].md);
    }

    // [R2-N6] Monotonic saveSeq guard prevents an older slower save from clearing a newer optimistic patch
    let saveSeq = 0;
    let optimisticPreview: string | null = "balanced";
    let releaseFirstSave!: () => void;
    let releaseSecondSave!: () => void;
    const seq1 = ++saveSeq;
    const firstSave = commitTasteSaveWithRollback({
      applyOptimistic: () => {
        optimisticPreview = "airy";
      },
      save: () =>
        new Promise<void>((resolve) => {
          releaseFirstSave = resolve;
        }),
      rollback: () => {
        if (seq1 !== saveSeq) return;
        optimisticPreview = null;
      },
      onErrorToast: () => undefined,
    });
    const seq2 = ++saveSeq;
    const secondSave = commitTasteSaveWithRollback({
      applyOptimistic: () => {
        optimisticPreview = "compact";
      },
      save: () =>
        new Promise<void>((resolve) => {
          releaseSecondSave = resolve;
        }),
      rollback: () => {
        if (seq2 !== saveSeq) return;
        optimisticPreview = null;
      },
      onErrorToast: () => undefined,
    });
    releaseFirstSave();
    await firstSave;
    expect(optimisticPreview).toBe("compact");
    releaseSecondSave();
    await secondSave;
    expect(optimisticPreview).toBeNull();
  });

  it("5. Starter demo WebP assets exist, have valid RIFF+WEBP headers, total < 400 KB, and renderer stays isolated", async () => {
    let totalBytes = 0;

    for (const fileName of EXPECTED_DEMO_FILES) {
      const filePath = path.join(STARTER_DEMO_DIR, fileName);
      expect(fs.existsSync(filePath)).toBe(true);
      const buf = await fsp.readFile(filePath);
      expect(buf.byteLength).toBeGreaterThan(1024);
      expect(buf.subarray(0, 4).toString("ascii")).toBe("RIFF");
      expect(buf.subarray(8, 12).toString("ascii")).toBe("WEBP");
      totalBytes += buf.byteLength;
    }

    expect(totalBytes).toBeLessThan(400 * 1024);

    // Renderer production files must have zero direct electron, node:*, or @bower/core imports
    const rendererFiles = collectSourceFiles(RENDERER_ROOT);
    expect(rendererFiles.length).toBeGreaterThan(5);
    for (const filePath of rendererFiles) {
      const content = await fsp.readFile(filePath, "utf8");
      expect(content).not.toMatch(/from\s+["']electron["']/);
      expect(content).not.toMatch(/from\s+["']node:/);
      expect(content).not.toMatch(/from\s+["']@bower\/core["']/);
    }
  });

  it("6. [STD-B2] clears activeTasteDetail on cross-vault switch even with matching slug/version and disables TasteWorkbench writes across mismatched/loading sessions", () => {
    const sessionA: VaultSessionRef = { vaultInstanceKey: "a".repeat(64), vaultEpoch: 1 };
    const sessionB: VaultSessionRef = { vaultInstanceKey: "b".repeat(64), vaultEpoch: 2 };
    const derivedA = deriveTasteTokens({ paletteOklch: ["oklch(0.55 0.19 255)"] });
    const now = "2026-12-14T00:00:00.000Z";
    const legacyTasteA: TasteDetail = {
      manifest: {
        slug: "my-taste",
        name: "Vault A Legacy Taste",
        summary: "From Vault A",
        sourceInspirationIds: [],
        tags: [],
        version: 1,
        isDemo: false,
        createdAt: now,
        updatedAt: now,
      },
      tokens: derivedA.tokens,
      designMd: "# Vault A Legacy Taste\n",
    };

    const boundA: BoundTasteDetail = {
      session: sessionA,
      slug: "my-taste",
      instanceUid: null,
      detail: legacyTasteA,
    };

    // Identical slug="my-taste", version=1, and missing instanceUid -> switching sessionA -> sessionB drops Vault A detail immediately
    expect(resolveActiveTasteForSession(boundA, sessionA, "my-taste", null)).toBe(boundA);
    expect(resolveActiveTasteForSession(boundA, sessionB, "my-taste", null)).toBeNull();

    // Render TasteWorkbench during mismatched session (stale activeTasteSession=A vs active session=B) or loading state:
    // persistence controls & AI distillation MUST be disabled.
    const mismatchedHtml = renderToStaticMarkup(
      React.createElement(TasteWorkbench, {
        tastes: [
          {
            ...legacyTasteA.manifest,
            name: "Vault B Taste",
            instanceUid: "11111111-1111-4111-8111-111111111111",
          },
        ],
        activeTaste: legacyTasteA,
        activeTasteSession: sessionA,
        isLoadingTaste: false,
        activeTasteSlug: "my-taste",
        onSelectTasteSlug: () => undefined,
        boards: [],
        allInspirations: [],
        activeBoardSlug: null,
        corpusScope: "all-personal",
        onCorpusScopeChange: () => undefined,
        onSelectCorpusBoardSlug: () => undefined,
        session: sessionB,
        getThumbUrl: (sha) => `bower-media://thumb/${sha}`,
        onSaveTaste: async () => undefined,
        onToggleInspirationNoise: async () => undefined,
        onTriggerDistillation: async () => undefined,
        onOpenProposalDiff: () => undefined,
        onShowStatusToast: () => undefined,
      }),
    );
    expect(mismatchedHtml).toContain("AI 深度蒸馏");
    expect(mismatchedHtml).toMatch(
      /<button\b[^>]*\bdisabled=""[^>]*>(?:(?!<\/button>).)*AI 深度蒸馏/s,
    );
    expect(mismatchedHtml).toMatch(
      /<button\b[^>]*\bdisabled=""[^>]*>(?:(?!<\/button>).)*紧凑 0\.85x/s,
    );

    const loadingHtml = renderToStaticMarkup(
      React.createElement(TasteWorkbench, {
        tastes: [legacyTasteA.manifest],
        activeTaste: null,
        activeTasteSession: null,
        isLoadingTaste: true,
        activeTasteSlug: "my-taste",
        onSelectTasteSlug: () => undefined,
        boards: [],
        allInspirations: [],
        activeBoardSlug: null,
        corpusScope: "all-personal",
        onCorpusScopeChange: () => undefined,
        onSelectCorpusBoardSlug: () => undefined,
        session: sessionB,
        getThumbUrl: (sha) => `bower-media://thumb/${sha}`,
        onSaveTaste: async () => undefined,
        onToggleInspirationNoise: async () => undefined,
        onTriggerDistillation: async () => undefined,
        onOpenProposalDiff: () => undefined,
        onShowStatusToast: () => undefined,
      }),
    );
    expect(loadingHtml).toMatch(
      /<button\b[^>]*\bdisabled=""[^>]*>(?:(?!<\/button>).)*紧凑 0\.85x/s,
    );
  });

  it("7. [STD-NB4] treats board isDemo flag (not slug literal 'starter-demo') as the sole demo identity in capture routing and TasteWorkbench corpus selection", () => {
    const now = "2026-12-14T00:00:00.000Z";
    const personalSameSlugBoard: BoardEntity = {
      slug: STARTER_DEMO_BOARD_SLUG,
      name: "My Personal Starter Board",
      description: "Personal board sharing slug",
      isDemo: false,
      createdAt: now,
      updatedAt: now,
    };
    const actualDemoBoard: BoardEntity = {
      ...personalSameSlugBoard,
      name: "Official Starter Demo",
      isDemo: true,
    };

    expect(isDemoBoard(personalSameSlugBoard)).toBe(false);
    expect(isDemoBoard(actualDemoBoard)).toBe(true);

    const personalRoute = resolveImportTarget({ kind: "board", slug: STARTER_DEMO_BOARD_SLUG }, [
      personalSameSlugBoard,
    ]);
    expect(personalRoute).toMatchObject({
      boardSlugs: [STARTER_DEMO_BOARD_SLUG],
      redirectedFromDemo: false,
      landedIn: "board",
      boardName: "My Personal Starter Board",
    });

    const demoRedirectRoute = resolveImportTarget(
      { kind: "board", slug: STARTER_DEMO_BOARD_SLUG },
      [actualDemoBoard],
    );
    expect(demoRedirectRoute.redirectedFromDemo).toBe(true);
    expect(demoRedirectRoute.landedIn).toBe("inbox");

    const personalInsp: InspirationMeta = {
      id: "insp_personal_sd",
      blobSha256: "b".repeat(64),
      mimeType: "image/png",
      ext: "png",
      sizeBytes: 2048,
      width: 120,
      height: 120,
      title: "Personal On Same-Slug Board",
      notes: "",
      tags: [],
      boardSlugs: [STARTER_DEMO_BOARD_SLUG],
      paletteOklch: ["oklch(0.55 0.19 255)"],
      captureSource: "paste",
      status: "active",
      isDemo: false,
      dimensions: ["color"],
      excludedFromTaste: false,
      createdAt: now,
      updatedAt: now,
    };
    const derived = deriveTasteTokens({ paletteOklch: personalInsp.paletteOklch });
    const session: VaultSessionRef = { vaultInstanceKey: "c".repeat(64), vaultEpoch: 1 };
    const tasteDetail: TasteDetail = {
      manifest: {
        slug: "my-taste",
        name: "我的审美",
        summary: "",
        sourceInspirationIds: [personalInsp.id],
        tags: [],
        version: 1,
        instanceUid: "22222222-2222-4222-8222-222222222222",
        isDemo: false,
        createdAt: now,
        updatedAt: now,
      },
      tokens: derived.tokens,
      designMd: "# 我的审美\n",
    };

    const workbenchHtml = renderToStaticMarkup(
      React.createElement(TasteWorkbench, {
        tastes: [tasteDetail.manifest],
        activeTaste: tasteDetail,
        activeTasteSession: session,
        isLoadingTaste: false,
        activeTasteSlug: "my-taste",
        onSelectTasteSlug: () => undefined,
        boards: [personalSameSlugBoard],
        allInspirations: [personalInsp],
        activeBoardSlug: STARTER_DEMO_BOARD_SLUG,
        corpusScope: "board",
        onCorpusScopeChange: () => undefined,
        onSelectCorpusBoardSlug: () => undefined,
        session,
        getThumbUrl: (sha) => `bower-media://thumb/${sha}`,
        onSaveTaste: async () => undefined,
        onToggleInspirationNoise: async () => undefined,
        onTriggerDistillation: async () => undefined,
        onOpenProposalDiff: () => undefined,
        onShowStatusToast: () => undefined,
      }),
    );
    expect(workbenchHtml).toContain("语料：My Personal Starter Board (1 张)");
    expect(workbenchHtml).not.toContain("演练板为离线示例");
  });

  it("8. [SPEC-B3a] disables AiDiffDrawer apply on version bump or same-slug delete+recreate, and commits legacy backfill once UID refreshes", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-spec-b3a-"));
    const vaultDir = path.join(root, "vault");
    const cacheRoot = path.join(root, "cache");
    const vault = new VaultManager({ cacheRootOverride: cacheRoot });
    const vaultEvents: VaultEvent[] = [];
    vault.onVaultEvent((ev) => vaultEvents.push(ev));

    const sampleProposal: AiTasteDistillationProposal = {
      suggestedName: "AI Refined Studio",
      summary: "Refined editorial baseline",
      tags: ["editorial"],
      spacingScale: "airy",
      radiusScale: "soft",
      elevationScale: "elevated",
      neutralWarmth: "warm",
      primaryColorHexOrOklch: "oklch(0.55 0.19 255)",
      backgroundColorHexOrOklch: "oklch(0.96 0.01 80)",
      personalDo: ["Keep strong button contrast"],
      personalDont: ["Never gray out primary accent"],
    };

    try {
      await vault.open(vaultDir, { name: "B3a Drawer Vault", createIfMissing: true });
      const baseTokens = deriveTasteTokens({ paletteOklch: ["oklch(0.55 0.19 255)"] }).tokens;
      const tasteV1 = await vault.upsertTaste({
        slug: "studio-taste",
        name: "Studio Taste v1",
        tokens: baseTokens,
      });
      const session = vault.getSessionRef();
      const firstUid = tasteV1.manifest.instanceUid;
      if (!firstUid) throw new Error("Expected v1 instanceUid");

      const frozenProposalV1: PendingDistillationProposal = {
        jobId: "job_b3a_v1",
        targetSession: session,
        targetSlug: "studio-taste",
        targetInstanceUid: firstUid,
        baseVersion: 1,
        proposal: sampleProposal,
        sourceInspirationIds: [],
      };

      // 1. Defer v1 proposal -> manual edit bumps taste to v2 -> AiDiffDrawer disables apply & alerts
      const tasteV2 = await vault.upsertTaste({
        slug: "studio-taste",
        name: "Studio Taste v2 Manual",
        tokens: baseTokens,
      });
      expect(tasteV2.manifest.version).toBe(2);
      expect(evaluateProposalStaleness(frozenProposalV1, session, tasteV2)).toContain("v1");

      const staleVersionHtml = renderToStaticMarkup(
        React.createElement(AiDiffDrawer, {
          open: true,
          onClose: () => undefined,
          taste: tasteV2,
          pendingProposal: frozenProposalV1,
          session,
          onApplyProposal: async () => undefined,
        }),
      );
      expect(staleVersionHtml).toContain("提案已过期，禁止采纳");
      expect(staleVersionHtml).toMatch(
        /<button\b[^>]*\bdisabled=""[^>]*>(?:(?!<\/button>).)*采纳已选提案/s,
      );

      // Even a forced apply using frozen proposal identity rejects VERSION_CONFLICT and never touches v2
      const forcedV1Input = buildApplyProposalInput({
        pending: frozenProposalV1,
        taste: tasteV2,
        adoptNameSummary: true,
        adoptScales: true,
        adoptSwatches: true,
        selectedDoIndices: new Set([0]),
        selectedDontIndices: new Set([0]),
        tokens: baseTokens,
        existingRules: extractPersonalRulesForEditor(tasteV2.designMd),
      });
      await expect(vault.applyTasteAiProposal(forcedV1Input)).rejects.toMatchObject({
        code: "VERSION_CONFLICT",
      });
      expect((await vault.getTaste("studio-taste"))?.manifest.version).toBe(2);

      // 2. Delete + recreate same slug -> fresh instanceUid -> drawer stays disabled & forced commit fails ENTITY_INSTANCE_MISMATCH
      await vault.deleteTaste("studio-taste");
      const recreated = await vault.upsertTaste({
        slug: "studio-taste",
        name: "Studio Taste Recreated",
        tokens: baseTokens,
      });
      const staleUidHtml = renderToStaticMarkup(
        React.createElement(AiDiffDrawer, {
          open: true,
          onClose: () => undefined,
          taste: recreated,
          pendingProposal: frozenProposalV1,
          session,
          onApplyProposal: async () => undefined,
        }),
      );
      expect(staleUidHtml).toContain("提案已过期，禁止采纳");
      expect(staleUidHtml).toMatch(
        /<button\b[^>]*\bdisabled=""[^>]*>(?:(?!<\/button>).)*采纳已选提案/s,
      );
      await expect(vault.applyTasteAiProposal(forcedV1Input)).rejects.toMatchObject({
        code: "ENTITY_INSTANCE_MISMATCH",
      });
      expect((await vault.getTaste("studio-taste"))?.manifest.name).toBe("Studio Taste Recreated");

      // 3. Phase 0 legacy taste missing instanceUid -> ensureEntityInstanceUid backfills & emits taste:upserted -> drawer enables and commits cleanly
      const legacyBase = await vault.upsertTaste({
        slug: "legacy-phase0-taste",
        name: "Legacy Phase 0 Taste",
        tokens: baseTokens,
      });
      const legacyManifestPath = path.join(
        vaultDir,
        "tastes",
        "legacy-phase0-taste",
        "manifest.json",
      );
      const strippedManifest = { ...legacyBase.manifest };
      delete strippedManifest.instanceUid;
      await fsp.writeFile(
        legacyManifestPath,
        `${JSON.stringify(strippedManifest, null, 2)}\n`,
        "utf8",
      );
      await vault.open(vaultDir, { createIfMissing: false });
      const freshSession = vault.getSessionRef();
      vaultEvents.length = 0;

      const { entity: backfilledTaste, backfilled } = await vault.ensureEntityInstanceUid(
        "taste",
        "legacy-phase0-taste",
        { rejectDemoForAi: true, session: freshSession },
      );
      expect(backfilled).toBe(true);
      expect(backfilledTaste.manifest.instanceUid).toBeTruthy();
      expect(
        vaultEvents.some(
          (ev) => ev.type === "taste:upserted" && ev.taste.slug === "legacy-phase0-taste",
        ),
      ).toBe(true);

      const validLegacyProposal: PendingDistillationProposal = {
        jobId: "job_b3a_legacy",
        targetSession: freshSession,
        targetSlug: "legacy-phase0-taste",
        targetInstanceUid: backfilledTaste.manifest.instanceUid ?? "",
        baseVersion: backfilledTaste.manifest.version,
        proposal: sampleProposal,
        sourceInspirationIds: [],
      };
      expect(
        evaluateProposalStaleness(validLegacyProposal, freshSession, backfilledTaste),
      ).toBeNull();
      const validHtml = renderToStaticMarkup(
        React.createElement(AiDiffDrawer, {
          open: true,
          onClose: () => undefined,
          taste: backfilledTaste,
          pendingProposal: validLegacyProposal,
          session: freshSession,
          onApplyProposal: async () => undefined,
        }),
      );
      expect(validHtml).not.toContain("提案已过期，禁止采纳");
      expect(validHtml).not.toMatch(
        /<button\b[^>]*\bdisabled=""[^>]*>(?:(?!<\/button>).)*采纳已选提案/s,
      );

      const committed = await vault.applyTasteAiProposal(
        buildApplyProposalInput({
          pending: validLegacyProposal,
          taste: backfilledTaste,
          adoptNameSummary: true,
          adoptScales: true,
          adoptSwatches: true,
          selectedDoIndices: new Set([0]),
          selectedDontIndices: new Set([0]),
          tokens: deriveTasteTokens({
            paletteOklch: ["oklch(0.55 0.19 255)"],
            spacingScale: "airy",
            radiusScale: "soft",
          }).tokens,
          existingRules: extractPersonalRulesForEditor(backfilledTaste.designMd),
        }),
      );
      expect(committed.manifest.version).toBe(2);
      expect(committed.manifest.instanceUid).toBe(backfilledTaste.manifest.instanceUid);
    } finally {
      vault.close();
      await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("8. [STD-R2-2] blocks stale Vault A TasteWorkbench creation/saves while Vault B refresh is pending and sends createOnly: true when creating", async () => {
    const collectReactElements = (node: React.ReactNode): React.ReactElement[] => {
      const out: React.ReactElement[] = [];
      const walk = (item: React.ReactNode) => {
        if (Array.isArray(item)) {
          for (const child of item) walk(child);
          return;
        }
        if (React.isValidElement(item)) {
          out.push(item);
          const children = (item.props as { children?: React.ReactNode }).children;
          if (children !== undefined) walk(children);
        }
      };
      walk(node);
      return out;
    };

    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-std-r2-2-wb-"));
    const cacheRoot = path.join(root, "cache");
    const vaultADir = path.join(root, "vault-a");
    const vaultBDir = path.join(root, "vault-b");
    const vault = new VaultManager({ cacheRootOverride: cacheRoot });

    const png1x1 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    try {
      // Vault A: 1 personal inspiration, 0 Tastes
      await vault.open(vaultADir, { name: "Vault A Empty Taste", createIfMissing: true });
      const impA = await vault.importImage({ bytesBase64: png1x1, title: "Vault A Style Image" });
      await vault.deleteTaste("my-taste");
      const sessionA = vault.getSessionRef();
      const inspsA = vault.listInspirations({ includeDemo: true });
      expect(vault.listTastes()).toHaveLength(0);

      // Vault B: existing my-taste v1
      await vault.open(vaultBDir, { name: "Vault B Canonical", createIfMissing: true });
      const impB = await vault.importImage({ bytesBase64: png1x1, title: "Vault B Source" });
      const tasteB = await vault.getTaste("my-taste");
      expect(tasteB?.manifest.version).toBe(1);
      const sessionB = vault.getSessionRef();
      const bManifestPath = path.join(vaultBDir, "tastes", "my-taste", "manifest.json");
      const bManifestBefore = await fsp.readFile(bManifestPath);

      // Tracker discards late Vault A batch after transitioning to Vault B
      const tracker = createWorkspaceRefreshTracker();
      const batchA = tracker.beginBatch();
      tracker.beginTransition();
      const batchB = tracker.beginBatch();
      expect(tracker.isReadyFor(sessionB)).toBe(false);
      expect(tracker.commitBatch(batchA, sessionA, sessionB)).toBe(false);
      expect(tracker.isReadyFor(sessionB)).toBe(false);

      // Render TasteWorkbench with workspaceReady=false and directly invoke callbacks
      const saveSpy = vi.fn<TasteWorkbenchProps["onSaveTaste"]>(async () => undefined);
      const noiseSpy = vi.fn(async () => undefined);
      const distillSpy = vi.fn(async () => undefined);
      const { html: unreadyHtml, tree: unreadyTree } = renderWithElementTree(
        () =>
          TasteWorkbench({
            tastes: [],
            activeTaste: null,
            activeTasteSession: null,
            isLoadingTaste: false,
            workspaceReady: tracker.isReadyFor(sessionB),
            activeTasteSlug: "",
            onSelectTasteSlug: () => undefined,
            boards: [],
            allInspirations: inspsA,
            activeBoardSlug: null,
            corpusScope: "all-personal",
            onCorpusScopeChange: () => undefined,
            onSelectCorpusBoardSlug: () => undefined,
            session: sessionB,
            getThumbUrl: (sha) => `bower-media://thumb/${sha}`,
            onSaveTaste: saveSpy,
            onToggleInspirationNoise: noiseSpy,
            onTriggerDistillation: distillSpy,
            onOpenProposalDiff: () => undefined,
            onShowStatusToast: () => undefined,
          }) as React.ReactElement,
      );
      expect(unreadyHtml).toMatch(
        /<button\b[^>]*\bdisabled=""[^>]*>(?:(?!<\/button>).)*紧凑 0\.85x/s,
      );
      expect(unreadyHtml).toMatch(/<button\b[^>]*\bdisabled=""[^>]*aria-label="选择色块 [^"]+"/s);

      let invokedCount = 0;
      for (const el of collectReactElements(unreadyTree)) {
        const props = el.props as {
          onValueChange?: (v: string) => void;
          onCheckedChange?: (c: boolean) => void;
          onClick?: () => void;
          ariaLabel?: string;
          "aria-label"?: string;
        };
        const label = props.ariaLabel ?? props["aria-label"] ?? "";
        if (label === "间距倍率" && props.onValueChange) {
          props.onValueChange("compact");
          invokedCount += 1;
        }
        if (label.startsWith("降噪开关") && props.onCheckedChange) {
          props.onCheckedChange(true);
          invokedCount += 1;
        }
        if (props.onClick && !label.includes("导出")) {
          props.onClick();
        }
      }
      expect(invokedCount).toBeGreaterThanOrEqual(2);
      expect(saveSpy).not.toHaveBeenCalled();
      expect(noiseSpy).not.toHaveBeenCalled();
      expect(distillSpy).not.toHaveBeenCalled();

      // When workspaceReady=true and activeTaste=null (create mode in Vault A), createOnly: true is required
      const { tree: createTree } = renderWithElementTree(
        () =>
          TasteWorkbench({
            tastes: [],
            activeTaste: null,
            activeTasteSession: null,
            isLoadingTaste: false,
            workspaceReady: true,
            activeTasteSlug: "",
            onSelectTasteSlug: () => undefined,
            boards: [],
            allInspirations: inspsA,
            activeBoardSlug: null,
            corpusScope: "all-personal",
            onCorpusScopeChange: () => undefined,
            onSelectCorpusBoardSlug: () => undefined,
            session: sessionA,
            getThumbUrl: (sha) => `bower-media://thumb/${sha}`,
            onSaveTaste: saveSpy,
            onToggleInspirationNoise: async () => undefined,
            onTriggerDistillation: async () => undefined,
            onOpenProposalDiff: () => undefined,
            onShowStatusToast: () => undefined,
          }) as React.ReactElement,
      );
      const spacingEl = collectReactElements(createTree).find(
        (el) => (el.props as { ariaLabel?: string }).ariaLabel === "间距倍率",
      );
      (spacingEl?.props as { onValueChange?: (v: string) => void } | undefined)?.onValueChange?.(
        "compact",
      );
      expect(saveSpy).toHaveBeenCalledTimes(1);
      const createPayload = saveSpy.mock.calls[0]?.[0];
      if (!createPayload) {
        throw new Error("Expected createPayload from TasteWorkbench create action");
      }
      expect(createPayload.createOnly).toBe(true);
      await expect(
        vault.upsertTaste({
          ...createPayload,
          session: sessionB,
        }),
      ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });

      // Vault B stays at v1 with zero Vault A IDs
      const reloadedB = await vault.getTaste("my-taste");
      expect(reloadedB?.manifest.version).toBe(1);
      expect(reloadedB?.manifest.sourceInspirationIds).toEqual([impB.inspiration.id]);
      expect(reloadedB?.manifest.sourceInspirationIds).not.toContain(impA.inspiration.id);
      expect((await fsp.readFile(bManifestPath)).equals(bManifestBefore)).toBe(true);
      expect(tracker.commitBatch(batchB, sessionB, sessionB)).toBe(true);
    } finally {
      await vault.close();
      await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("9. [SPEC-R2-2] blocks OpenAI key save in SettingsView/AiKeyDrawer on dirty, saving, error, or malformed endpoint states", () => {
    expect(
      evaluateOpenAiKeySaveGuard({
        persistedBaseUrl: "https://origin-a.example.com/v1",
        baseUrlDraft: "https://origin-b.example.com/v1",
        persistedAllowLoopback: false,
        allowLoopbackDraft: false,
        endpointSaveStatus: "idle",
        endpointSaveError: null,
      }).blockedReason,
    ).toContain("尚未保存");

    expect(
      evaluateOpenAiKeySaveGuard({
        persistedBaseUrl: "https://origin-a.example.com/v1",
        baseUrlDraft: "https://origin-a.example.com/v1",
        persistedAllowLoopback: false,
        allowLoopbackDraft: false,
        endpointSaveStatus: "idle",
        endpointSaveError: null,
      }),
    ).toEqual({ blockedReason: null, confirmedOrigin: "https://origin-a.example.com" });

    const baseAiSettings = AiSettingsSchema.parse({
      activeProvider: "openai-compatible",
      openaiCompatible: { baseUrl: "https://origin-a.example.com/v1", model: "gpt-4.1-mini" },
    });
    const keyStatuses: Record<"openai-compatible" | "gemini", AiKeyStatus> = {
      "openai-compatible": {
        provider: "openai-compatible",
        configured: false,
        updatedAt: null,
        keyHint: null,
      },
      gemini: {
        provider: "gemini",
        configured: false,
        updatedAt: null,
        keyHint: null,
      },
    };
    const openStatus: VaultStatus = {
      isOpen: true,
      vaultDir: "C:/vault",
      cacheDir: "C:/cache",
      indexDbPath: "C:/cache/index.sqlite",
      lastReconciledAt: null,
      vaultInstanceKey: "a".repeat(64),
      vaultEpoch: 1,
      demoClearGeneration: 0,
      manifest: {
        schemaVersion: 1,
        vaultId: "11111111-1111-4111-8111-111111111111",
        name: "V",
        createdAt: "2026-12-14T00:00:00.000Z",
        updatedAt: "2026-12-14T00:00:00.000Z",
      },
      counts: { inspirations: 0, boards: 0, tastes: 0, components: 0 },
    };

    const collectEls = (node: React.ReactNode): React.ReactElement[] => {
      const out: React.ReactElement[] = [];
      const walk = (n: React.ReactNode) => {
        if (Array.isArray(n)) {
          for (const c of n) walk(c);
        } else if (React.isValidElement(n)) {
          out.push(n);
          const ch = (n.props as { children?: React.ReactNode }).children;
          if (ch !== undefined) walk(ch);
        }
      };
      walk(node);
      return out;
    };

    for (const statusMode of ["error", "saving"] as const) {
      const saveKeySpy = vi.fn(async () => undefined);
      const { html, tree: settingsTree } = renderWithElementTree(
        () =>
          SettingsView({
            bridgeAvailable: true,
            appInfo: null,
            vaultStatus: openStatus,
            hasDemoBoard: false,
            aiSettings: baseAiSettings,
            keyStatuses,
            keyDrafts: {
              "openai-compatible": {
                value: "sk-test-secret",
                provider: "openai-compatible",
                confirmedOrigin: "https://origin-a.example.com",
              },
              gemini: {
                value: "AIza-gemini",
                provider: "gemini",
                confirmedOrigin: GEMINI_API_ORIGIN,
              },
            },
            keyBusyProviders: {},
            onKeyDraftChange: () => undefined,
            onSaveKey: saveKeySpy,
            onClearKey: async () => undefined,
            onUpdateAiSettings: async () => undefined,
            initialEndpointSaveStatus: statusMode,
            initialEndpointSaveError:
              statusMode === "error" ? "Disallowed loopback endpoint" : null,
            extensionStatus: null,
            onSaveBridgePort: async () => undefined,
            onCopyPairingCode: async () => undefined,
            onRotatePairingToken: async () => undefined,
            onOpenPairingModal: () => undefined,
            onOpenVault: async () => undefined,
            onRebuildIndex: async () => undefined,
            onRestoreDemoBoard: async () => undefined,
            busyAction: null,
          }) as React.ReactElement,
      );
      expect(html).toContain('role="alert"');
      const saveButtons = collectEls(settingsTree).filter(
        (el) =>
          el.type === "button" &&
          String((el.props as { children?: unknown }).children).includes("保存 Key"),
      );
      expect(saveButtons).toHaveLength(2);
      const [openaiSaveBtn, geminiSaveBtn] = saveButtons;
      if (!openaiSaveBtn || !geminiSaveBtn) {
        throw new Error("Expected both save buttons");
      }
      expect((openaiSaveBtn.props as { disabled?: boolean }).disabled).toBe(true);
      (openaiSaveBtn.props as { onClick?: () => void }).onClick?.();
      expect(saveKeySpy).not.toHaveBeenCalled();

      // Gemini key save still passes fixed GEMINI_API_ORIGIN
      (geminiSaveBtn.props as { onClick?: () => void }).onClick?.();
      expect(saveKeySpy).toHaveBeenCalledWith("gemini", GEMINI_API_ORIGIN);
    }

    // AiKeyDrawer blocks submit & shows role="alert" on invalid URL
    const drawerSaveSpy = vi.fn(async () => undefined);
    const badSettings: AiSettings = {
      ...baseAiSettings,
      openaiCompatible: {
        ...baseAiSettings.openaiCompatible,
        baseUrl: "ftp://invalid-scheme.example.com/v1",
      },
    };
    const { html: drawerHtml, tree: drawerTree } = renderWithElementTree(
      () =>
        AiKeyDrawer({
          open: true,
          onClose: () => undefined,
          aiSettings: badSettings,
          keyStatuses,
          vaultOpen: true,
          onSaveConfig: drawerSaveSpy,
          onDeleteKey: async () => undefined,
        }) as React.ReactElement,
    );
    expect(drawerHtml).toContain('role="alert"');
    expect(drawerHtml).toContain("HTTP(S)");
    const formEl = collectEls(drawerTree).find((el) => el.type === "form");
    (formEl?.props as { onSubmit?: (e: { preventDefault: () => void }) => void })?.onSubmit?.({
      preventDefault: () => undefined,
    });
    expect(drawerSaveSpy).not.toHaveBeenCalled();
  });

  it("10. [SPEC-R3-2] disables key input on failed endpoint, purges mismatched cross-page BoundAiKeyDraft on remount back to A, and clears AiKeyDrawer draft on provider/URL switch", () => {
    const baseAiSettings = AiSettingsSchema.parse({
      activeProvider: "openai-compatible",
      openaiCompatible: { baseUrl: "https://origin-a.example.com/v1", model: "gpt-4.1-mini" },
    });
    expect(computeConfirmedEndpointOrigin("openai-compatible", baseAiSettings)).toBe(
      "https://origin-a.example.com",
    );
    expect(computeConfirmedEndpointOrigin("gemini", baseAiSettings)).toBe(GEMINI_API_ORIGIN);
    expect(
      resolveBoundAiKeyDraft(
        {
          value: "sk-for-b-secret",
          provider: "openai-compatible",
          confirmedOrigin: "https://origin-b.example.com",
        },
        "openai-compatible",
        "https://origin-a.example.com",
      ),
    ).toBeNull();
    expect(
      resolveBoundAiKeyDraft(
        {
          value: "sk-for-a-secret",
          provider: "openai-compatible",
          confirmedOrigin: "https://origin-a.example.com",
        },
        "gemini",
        GEMINI_API_ORIGIN,
      ),
    ).toBeNull();

    const keyStatuses: Record<"openai-compatible" | "gemini", AiKeyStatus> = {
      "openai-compatible": {
        provider: "openai-compatible",
        configured: true,
        updatedAt: "2026-12-14T00:00:00.000Z",
        keyHint: "sk-••••a111",
      },
      gemini: { provider: "gemini", configured: false, updatedAt: null, keyHint: null },
    };
    const openStatus: VaultStatus = {
      isOpen: true,
      vaultDir: "C:/vault",
      cacheDir: "C:/cache",
      indexDbPath: "C:/cache/index.sqlite",
      lastReconciledAt: null,
      vaultInstanceKey: "a".repeat(64),
      vaultEpoch: 1,
      demoClearGeneration: 0,
      manifest: {
        schemaVersion: 1,
        vaultId: "11111111-1111-4111-8111-111111111111",
        name: "V",
        createdAt: "2026-12-14T00:00:00.000Z",
        updatedAt: "2026-12-14T00:00:00.000Z",
      },
      counts: { inspirations: 0, boards: 0, tastes: 0, components: 0 },
    };

    const collectEls = (node: React.ReactNode): React.ReactElement[] => {
      const out: React.ReactElement[] = [];
      const walk = (n: React.ReactNode) => {
        if (Array.isArray(n)) {
          for (const c of n) walk(c);
        } else if (React.isValidElement(n)) {
          out.push(n);
          const ch = (n.props as { children?: React.ReactNode }).children;
          if (ch !== undefined) walk(ch);
        }
      };
      walk(node);
      return out;
    };

    // 1. Endpoint B save failure disables OpenAI key input and rejects onChange("sk-key-for-b")
    const failedDraftSpy = vi.fn();
    const { html: failedHtml, tree: failedTree } = renderWithElementTree(
      () =>
        SettingsView({
          bridgeAvailable: true,
          appInfo: null,
          vaultStatus: openStatus,
          hasDemoBoard: false,
          aiSettings: baseAiSettings,
          keyStatuses,
          keyDrafts: { "openai-compatible": null, gemini: null },
          keyBusyProviders: {},
          onKeyDraftChange: failedDraftSpy,
          onSaveKey: async () => undefined,
          onClearKey: async () => undefined,
          onUpdateAiSettings: async () => undefined,
          initialEndpointSaveStatus: "error",
          initialEndpointSaveError: "Disallowed B endpoint",
          extensionStatus: null,
          onSaveBridgePort: async () => undefined,
          onCopyPairingCode: async () => undefined,
          onRotatePairingToken: async () => undefined,
          onOpenPairingModal: () => undefined,
          onOpenVault: async () => undefined,
          onRebuildIndex: async () => undefined,
          onRestoreDemoBoard: async () => undefined,
          busyAction: null,
        }) as React.ReactElement,
    );
    expect(failedHtml).toMatch(
      /<input\b[^>]*disabled=""[^>]*aria-label="OpenAI-Compatible API key"/s,
    );
    const openaiInputEl = collectEls(failedTree).find(
      (el) => (el.props as { ariaLabel?: string }).ariaLabel === "OpenAI-Compatible API key",
    );
    if (!openaiInputEl) {
      throw new Error("Expected OpenAI-Compatible API key input");
    }
    expect((openaiInputEl.props as { disabled?: boolean }).disabled).toBe(true);
    (openaiInputEl.props as { onChange?: (v: string) => void }).onChange?.("sk-key-for-b");
    expect(failedDraftSpy).toHaveBeenCalledWith("openai-compatible", null);
    expect(failedDraftSpy).not.toHaveBeenCalledWith(
      "openai-compatible",
      expect.objectContaining({ value: "sk-key-for-b" }),
    );

    // 2. Cross-page remount returning to A with stale B-bound parent draft hides draft, disables save, and clears it on click
    const staleClearSpy = vi.fn();
    const remountSaveSpy = vi.fn(async () => undefined);
    const { html: remountHtml, tree: remountTree } = renderWithElementTree(
      () =>
        SettingsView({
          bridgeAvailable: true,
          appInfo: null,
          vaultStatus: openStatus,
          hasDemoBoard: false,
          aiSettings: baseAiSettings,
          keyStatuses,
          keyDrafts: {
            "openai-compatible": {
              value: "sk-key-for-b",
              provider: "openai-compatible",
              confirmedOrigin: "https://origin-b.example.com",
            },
            gemini: null,
          },
          keyBusyProviders: {},
          onKeyDraftChange: staleClearSpy,
          onSaveKey: remountSaveSpy,
          onClearKey: async () => undefined,
          onUpdateAiSettings: async () => undefined,
          initialEndpointSaveStatus: "idle",
          extensionStatus: null,
          onSaveBridgePort: async () => undefined,
          onCopyPairingCode: async () => undefined,
          onRotatePairingToken: async () => undefined,
          onOpenPairingModal: () => undefined,
          onOpenVault: async () => undefined,
          onRebuildIndex: async () => undefined,
          onRestoreDemoBoard: async () => undefined,
          busyAction: null,
        }) as React.ReactElement,
    );
    expect(remountHtml).not.toContain("sk-key-for-b");
    const remountOpenAiSaveBtn = collectEls(remountTree).find(
      (el) =>
        el.type === "button" &&
        String((el.props as { children?: unknown }).children).includes("保存 Key"),
    );
    if (!remountOpenAiSaveBtn) throw new Error("Expected OpenAI save button");
    expect((remountOpenAiSaveBtn.props as { disabled?: boolean }).disabled).toBe(true);
    (remountOpenAiSaveBtn.props as { onClick?: () => void }).onClick?.();
    expect(staleClearSpy).toHaveBeenCalledWith("openai-compatible", null);
    expect(remountSaveSpy).not.toHaveBeenCalled();

    // 3. [Non-Blocker] AiKeyDrawer immediately clears key draft on provider switch and baseUrl edit
    const drawerDraftSpy = vi.fn();
    const { html: drawerInitHtml, tree: drawerInitTree } = renderWithElementTree(
      () =>
        AiKeyDrawer({
          open: true,
          onClose: () => undefined,
          aiSettings: baseAiSettings,
          keyStatuses,
          vaultOpen: true,
          initialKeyDraft: {
            value: "sk-drawer-temp-openai",
            provider: "openai-compatible",
            confirmedOrigin: "https://origin-a.example.com",
          },
          onKeyDraftChange: drawerDraftSpy,
          onSaveConfig: async () => undefined,
          onDeleteKey: async () => undefined,
        }) as React.ReactElement,
    );
    expect(drawerInitHtml).toContain("sk-drawer-temp-openai");

    const providerSwitch = collectEls(drawerInitTree).find(
      (el) => (el.props as { ariaLabel?: string }).ariaLabel === "AI Provider",
    );
    (providerSwitch?.props as { onValueChange?: (v: string) => void } | undefined)?.onValueChange?.(
      "gemini",
    );
    expect(drawerDraftSpy).toHaveBeenLastCalledWith(null);

    drawerDraftSpy.mockClear();
    const urlInput = collectEls(drawerInitTree).find(
      (el) => el.type === "input" && (el.props as { type?: string }).type === "url",
    );
    (
      urlInput?.props as { onChange?: (e: { target: { value: string } }) => void } | undefined
    )?.onChange?.({ target: { value: "https://origin-c.example.com/v1" } });
    expect(drawerDraftSpy).toHaveBeenLastCalledWith(null);
  });

  it("11. Layout 2 primitives: LivingTasteRibbon, GallerySearchInput, InspirationCard, InspirationWorkspace & CSS ToastCenter", () => {
    const derivedTaste = deriveTasteTokensCached({
      paletteOklch: ["oklch(0.32 0.14 258)", "oklch(0.62 0.12 35)"],
      spacingScale: "balanced",
      radiusScale: "restrained",
      elevationScale: "flat",
      neutralWarmth: "warm",
    });
    const sampleTaste: TasteDetail = {
      manifest: {
        slug: "personal-default",
        name: "我的审美名片",
        summary: "",
        sourceInspirationIds: ["insp_1", "insp_2"],
        tags: [],
        version: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      tokens: derivedTaste.tokens,
      designMd: "# 设计基线\n\n- Accent: `#002B6B`",
    };

    const ribbonHtml = renderToStaticMarkup(
      React.createElement(LivingTasteRibbon, {
        activeTaste: sampleTaste,
        paletteDots: [
          { colorValue: "oklch(0.32 0.14 258)", hex: "#002B6B" },
          { colorValue: "oklch(0.62 0.12 35)", hex: "#A85D3B" },
        ],
        activeAccentHex: "#002B6B",
        evidenceCount: 12,
        isViewingDemo: false,
        onSelectAccentColor: () => undefined,
        onOpenTuneDrawer: () => undefined,
        onCopiedAi: () => undefined,
        onCopyError: () => undefined,
      }),
    );
    expect(ribbonHtml).toContain("我的审美名片");
    expect(ribbonHtml).toContain("12 张灵感自动提炼");
    expect(ribbonHtml).toContain("微调风格");
    expect(ribbonHtml).toContain("复制给 AI");

    const demoRibbonHtml = renderToStaticMarkup(
      React.createElement(LivingTasteRibbon, {
        activeTaste: sampleTaste,
        paletteDots: [],
        activeAccentHex: "#002B6B",
        evidenceCount: 5,
        isViewingDemo: true,
        onSelectAccentColor: () => undefined,
        onOpenTuneDrawer: () => undefined,
        onGoToPersonal: () => undefined,
        onCopiedAi: () => undefined,
        onCopyError: () => undefined,
      }),
    );
    expect(demoRibbonHtml).toContain("当前为新手示范画板");
    expect(demoRibbonHtml).toContain("去我的灵感");

    const rawItem: InspirationMeta = {
      id: "insp_layout2_1",
      blobSha256: "a".repeat(64),
      mimeType: "image/webp",
      ext: "webp",
      sizeBytes: 4200,
      width: 960,
      height: 720,
      title: "  ",
      notes: "Should not appear in card footer",
      boardSlugs: [],
      tags: ["hidden-tag-on-grid"],
      dimensions: ["color", "layout"],
      captureSource: "manual",
      paletteOklch: ["oklch(0.32 0.14 258)"],
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const viewItem = hydrateInspiration(rawItem);
    const cardHtml = renderToStaticMarkup(
      React.createElement(InspirationCard, {
        item: viewItem,
        thumbUrl: `bower-media://thumb/${rawItem.blobSha256}/240`,
        fallbackThumbUrl: `bower-media://thumb/${rawItem.blobSha256}`,
        isSelected: false,
        onOpenInspector: () => undefined,
        onOpenQuickLook: () => undefined,
        onQuickSetAccent: () => undefined,
      }),
    );
    expect(cardHtml).toContain("aspect-[4/3]");
    expect(cardHtml).toContain("object-contain");
    expect(cardHtml).toContain('loading="lazy"');
    expect(cardHtml).toContain('decoding="async"');
    expect(cardHtml).toContain("h-[34px]");
    expect(cardHtml).toContain("size-[9px]");
    expect(cardHtml).toContain("未命名灵感");
    expect(cardHtml).not.toContain("Should not appear in card footer");
    expect(cardHtml).not.toContain("hidden-tag-on-grid");

    const emptyWorkspaceHtml = renderToStaticMarkup(
      React.createElement(InspirationWorkspace, {
        scope: { kind: "all" },
        boards: [],
        items: [],
        loading: false,
        searchQuery: "",
        dimensionFilter: null,
        activeColorFilter: null,
        onClearAllFilters: () => undefined,
        getThumb240Url: (sha) => `bower-media://thumb/${sha}/240`,
        getThumb480Url: (sha) => `bower-media://thumb/${sha}`,
        onOpenQuickLook: () => undefined,
        onOpenInspector: () => undefined,
        onQuickSetAccent: () => undefined,
        onImportFiles: () => undefined,
        onClearDemoBoard: () => undefined,
        onRestoreDemoBoard: () => undefined,
        hasDemoBoard: false,
        hasAnyPersonalItems: false,
      }),
    );
    expect(emptyWorkspaceHtml).toContain("暂无灵感作品");
    expect(emptyWorkspaceHtml).toContain("载入新手演练板");

    const searchClosedHtml = renderToStaticMarkup(
      React.createElement(GallerySearchInput, {
        committedQuery: "",
        onCommitQuery: () => undefined,
        dimensionFilter: null,
        onDimensionFilterChange: () => undefined,
        activeColorFilter: null,
        onSelectColorFilter: () => undefined,
        onClearAllFilters: () => undefined,
      }),
    );
    expect(searchClosedHtml).toContain('aria-label="搜索灵感"');
    expect(searchClosedHtml).toContain('aria-label="按颜色与维度筛选"');

    const toastHtml = renderToStaticMarkup(
      React.createElement(ToastCenter, {
        dimensionToast: {
          id: "toast_1",
          inspirationIds: ["insp_1"],
          selectedDimensions: ["color"],
          message: "已收录 1 张灵感",
          actionKind: "none",
          resetNonce: 1,
        },
        onToggleDimension: () => undefined,
        onDismissDimensionToast: () => undefined,
        undoDemoToast: null,
        onUndoClearDemo: () => undefined,
        onDismissUndoDemoToast: () => undefined,
        statusToasts: [],
        onDismissStatusToast: () => undefined,
      }),
    );
    expect(toastHtml).toContain("bower-toast-bar");
    expect(toastHtml).toContain("已收录 1 张灵感");
  });

  it("12. Stage 4 tokens (Neutral Daylight #F7F7F8 & 4-level Darkroom ladder), dark default bootstrap, and --taste-* namespace isolation", () => {
    const globalsCss = fs.readFileSync(path.join(RENDERER_ROOT, "styles/globals.css"), "utf8");
    const bootstrapJs = fs.readFileSync(
      path.join(RENDERER_ROOT, "public/theme-bootstrap.js"),
      "utf8",
    );

    expect(globalsCss).toContain("#F7F7F8");
    expect(globalsCss).toContain("#111114");
    expect(globalsCss).toContain("#09090b");
    expect(globalsCss).toContain("#070709");
    expect(globalsCss).toContain("#0b0b0e");
    expect(globalsCss).toContain("#101014");
    expect(globalsCss).toContain("#17171d");
    expect(globalsCss).toContain("@keyframes bower-toast-shrink");
    expect(globalsCss).toContain("prefers-reduced-motion");
    expect(globalsCss).toContain("text-rendering: auto");
    expect(bootstrapJs).toContain('"dark"');
    expect(bootstrapJs).toContain('"light"');
    expect(bootstrapJs).toContain("bower:theme");
    expect(bootstrapJs).not.toContain("prefers-color-scheme");

    const derived = deriveTasteTokensCached({
      paletteOklch: ["#002B6B"],
      radiusScale: "restrained",
      elevationScale: "flat",
      spacingScale: "balanced",
      neutralWarmth: "warm",
    });

    const lightVars = tokensToTasteSpecimenVars(derived.tokens, "light");
    const darkVars = tokensToTasteSpecimenVars(derived.tokens, "dark");

    expect(Object.keys(lightVars).every((k) => k.startsWith("--taste-"))).toBe(true);
    expect(Object.keys(darkVars).every((k) => k.startsWith("--taste-"))).toBe(true);
    expect(lightVars["--taste-bg"]).toBe("#F6F4F1");
    expect(lightVars["--taste-surface"]).toBe("#FDFCFB");
    expect(darkVars["--taste-bg"]).toBe("#191714");
    expect(darkVars["--taste-surface"]).toBe("#23201C");

    const lightSpecimenHtml = renderToStaticMarkup(
      React.createElement(LiveSpecimenSuite, { tokens: derived.tokens, reviewBg: "light" }),
    );
    const darkSpecimenHtml = renderToStaticMarkup(
      React.createElement(LiveSpecimenSuite, { tokens: derived.tokens, reviewBg: "dark" }),
    );
    expect(lightSpecimenHtml).toContain("--taste-bg:#F6F4F1");
    expect(darkSpecimenHtml).toContain("--taste-bg:#191714");
    expect(darkSpecimenHtml).not.toContain("backdrop-blur");
  });

  it("13. Destructive actions require ConfirmDialog and AdvancedDiagnosticsSection defaults to collapsed", () => {
    const emptyKeyStatus: Record<"openai-compatible" | "gemini", AiKeyStatus> = {
      "openai-compatible": {
        configured: false,
        provider: "openai-compatible",
        keyHint: null,
        updatedAt: null,
      },
      gemini: { configured: false, provider: "gemini", keyHint: null, updatedAt: null },
    };
    const settingsHtml = renderToStaticMarkup(
      React.createElement(SettingsView, {
        bridgeAvailable: true,
        appInfo: {
          name: "Bower",
          version: "3.0.0",
          electronVersion: "35.0.0",
          nodeVersion: "22.0.0",
          platform: "win32",
          arch: "x64",
          isPackaged: false,
        },
        vaultStatus: {
          isOpen: true,
          vaultDir: "C:\\Vault\\Test",
          cacheDir: "C:\\Vault\\Test\\.cache",
          indexDbPath: "C:\\Vault\\Test\\.cache\\index.sqlite",
          manifest: null,
          counts: { inspirations: 0, boards: 0, tastes: 0, components: 0 },
          lastReconciledAt: null,
          vaultInstanceKey: "a".repeat(64),
          vaultEpoch: 1,
          demoClearGeneration: 0,
        },
        hasDemoBoard: true,
        aiSettings: AiSettingsSchema.parse({}),
        keyStatuses: emptyKeyStatus,
        keyDrafts: { "openai-compatible": null, gemini: null },
        keyBusyProviders: {},
        onKeyDraftChange: () => undefined,
        onSaveKey: async () => undefined,
        onClearKey: async () => undefined,
        onUpdateAiSettings: async () => undefined,
        initialEndpointSaveStatus: "idle",
        extensionStatus: null,
        onSaveBridgePort: async () => undefined,
        onCopyPairingCode: async () => undefined,
        onRotatePairingToken: async () => undefined,
        onOpenPairingModal: () => undefined,
        onOpenVault: async () => undefined,
        onRebuildIndex: async () => undefined,
        onRestoreDemoBoard: async () => undefined,
        busyAction: null,
      }),
    );

    expect(settingsHtml).toContain('aria-expanded="false"');
    expect(settingsHtml).toContain("高级与诊断");
    expect(settingsHtml).not.toContain("FTS5");
    expect(settingsHtml).not.toContain("Localhost Encrypted Bridge");
    expect(settingsHtml).not.toContain("Server ID");
    expect(settingsHtml).toContain("C:\\Vault\\Test");
    expect(settingsHtml).not.toContain("C:\\Vault\\Test\\.cache");
    expect(settingsHtml).not.toContain("index.sqlite");

    const inspectorSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/workbench/inspiration-inspector-drawer.tsx"),
      "utf8",
    );
    const boardPickerSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/workbench/board-picker-popover.tsx"),
      "utf8",
    );
    const settingsSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/workbench/settings-view.tsx"),
      "utf8",
    );
    expect(inspectorSrc).toContain("<ConfirmDialog");
    expect(inspectorSrc).toContain("确认移除这条灵感？");
    expect(boardPickerSrc).toContain("<ConfirmDialog");
    expect(boardPickerSrc).toContain("确认删除画板");
    expect(settingsSrc).toContain("<ConfirmDialog");
    expect(settingsSrc).toContain("确认重置扩展配对密钥？");
  });

  it("14. AiStatusRing idle renders static 0% and pure CSS Switch renders compact & md sizes", () => {
    const ringSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/kokonutui/ai-status-ring.tsx"),
      "utf8",
    );
    expect(ringSrc).not.toContain("return 72");
    expect(ringSrc).toContain('case "idle":\n        return 0;');

    const idleHtml = renderToStaticMarkup(
      React.createElement(AiStatusRing, { status: "idle", size: "sm" }),
    );
    expect(idleHtml).toContain("等待按需分析");
    expect(idleHtml).not.toContain("animate-spin");
    expect(idleHtml).not.toContain("stroke-dasharray");

    const processingHtml = renderToStaticMarkup(
      React.createElement(AiStatusRing, { status: "processing", size: "md" }),
    );
    expect(processingHtml).toContain("正在解析视觉特征…");
    expect(processingHtml).toContain("stroke-dasharray");

    const smSwitchHtml = renderToStaticMarkup(
      React.createElement(Switch, {
        checked: true,
        size: "sm",
        ariaLabel: "降噪测试开关",
        onCheckedChange: () => undefined,
      }),
    );
    expect(smSwitchHtml).toContain('role="switch"');
    expect(smSwitchHtml).toContain('aria-checked="true"');
  });

  it("15. Card render runs 0 oklchToDisplayHex calls and applyIncrementalVaultEvent preserves object refs", () => {
    const rawItem: InspirationMeta = {
      id: "insp_perf_1",
      blobSha256: "b".repeat(64),
      mimeType: "image/webp",
      ext: "webp",
      sizeBytes: 1024,
      title: "Zero Math Card",
      notes: "",
      boardSlugs: [],
      tags: [],
      dimensions: ["color"],
      captureSource: "manual",
      paletteOklch: ["oklch(0.55 0.16 250)", "oklch(0.75 0.11 45)"],
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    // Pre-hydrate once in data layer before render
    const preHydrated = hydrateInspiration(rawItem);
    const hexSpy = vi.spyOn(rendererUtils, "oklchToDisplayHex");
    try {
      const html = renderToStaticMarkup(
        React.createElement(InspirationCard, {
          item: preHydrated,
          thumbUrl: `bower-media://thumb/${rawItem.blobSha256}/240`,
          fallbackThumbUrl: `bower-media://thumb/${rawItem.blobSha256}`,
          isSelected: false,
          onOpenInspector: () => undefined,
          onOpenQuickLook: () => undefined,
          onQuickSetAccent: () => undefined,
        }),
      );
      expect(html).toContain("Zero Math Card");
      expect(hexSpy).toHaveBeenCalledTimes(0);
    } finally {
      hexSpy.mockRestore();
    }

    const items500: InspirationViewItem[] = Array.from({ length: 500 }, (_, i) =>
      hydrateInspiration({
        ...rawItem,
        id: `insp_${i}`,
        title: `Card ${i}`,
      }),
    );

    const updateEvent = {
      type: "inspiration:updated",
      inspiration: { ...rawItem, id: "insp_42", title: "Card 42 Updated" },
    } as unknown as VaultEvent;

    const patch = applyIncrementalVaultEvent(
      { inspirations: items500, boards: [], tastes: [], components: [] },
      updateEvent,
    );
    expect(patch.handled).toBe(true);
    expect(patch.needsFullRefresh).toBe(false);
    expect(patch.nextInspirations).toHaveLength(500);
    let preserved = 0;
    for (let i = 0; i < items500.length; i++) {
      if (patch.nextInspirations?.[i] === items500[i]) {
        preserved += 1;
      }
    }
    expect(preserved).toBe(499);
    expect(patch.nextInspirations?.[42]?.title).toBe("Card 42 Updated");

    const reconcilePatch = applyIncrementalVaultEvent(
      { inspirations: items500, boards: [], tastes: [], components: [] },
      {
        type: "vault:reconciled",
        vaultInstanceKey: "b".repeat(64),
        vaultEpoch: 1,
        ts: "2026-01-01T00:00:00.000Z",
        backfilledReceipts: 0,
        counts: { inspirations: 500, boards: 0, tastes: 1, components: 0 },
      },
    );
    expect(reconcilePatch.handled).toBe(false);
    expect(reconcilePatch.needsFullRefresh).toBe(true);
  });

  it("16. Cross-track host-bridge-adapter probes Track 1 capabilities and falls back cleanly", async () => {
    const sha = "c".repeat(64);
    const oneArgBridge = {
      media: {
        getBlobUrl: (hash: string) => `bower-media://blob/${hash}`,
        getThumbUrl: (hash: string) => `bower-media://thumb/${hash}`,
      },
    };
    expect(resolveAdapterThumbUrl(oneArgBridge, sha, 96)).toBe(`bower-media://thumb/${sha}/96`);
    expect(resolveAdapterThumbUrl(oneArgBridge, sha, 240)).toBe(`bower-media://thumb/${sha}/240`);
    expect(resolveAdapterThumbUrl(oneArgBridge, sha, 480)).toBe(`bower-media://thumb/${sha}`);
    expect(resolveAdapterThumbUrl(oneArgBridge, sha, 960)).toBe(`bower-media://thumb/${sha}/960`);

    const twoArgSpy = vi.fn((hash: string, size?: number) => `bower-media://thumb/${hash}/${size}`);
    expect(
      resolveAdapterThumbUrl(
        {
          media: {
            getBlobUrl: (hash: string) => `bower-media://blob/${hash}`,
            getThumbUrl: twoArgSpy,
          },
        },
        sha,
        240,
      ),
    ).toBe(`bower-media://thumb/${sha}/240`);
    expect(twoArgSpy).toHaveBeenCalledWith(sha, 240);

    const mockItem: InspirationMeta = {
      id: "insp_page_1",
      blobSha256: sha,
      mimeType: "image/png",
      ext: "png",
      sizeBytes: 100,
      title: "Paged",
      notes: "",
      boardSlugs: [],
      tags: [],
      dimensions: ["layout"],
      captureSource: "manual",
      paletteOklch: ["oklch(0.4 0.1 240)"],
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    const listPageSpy = vi.fn(async () => ({ items: [mockItem], total: 120, hasMore: true }));
    const pagedRes = await listInspirationsPage(
      {
        inspirations: {
          list: vi.fn(async () => []),
          listPage: listPageSpy,
        } as unknown as BowerHostBridge["inspirations"],
      },
      { limit: 60, offset: 0 },
    );
    expect(listPageSpy).toHaveBeenCalledWith(expect.objectContaining({ limit: 60, compact: true }));
    expect(pagedRes.hasMore).toBe(true);
    expect(pagedRes.items[0]?.paletteHex).toHaveLength(1);

    const legacyListSpy = vi.fn(async () => [mockItem]);
    const legacyRes = await listInspirationsPage(
      {
        inspirations: {
          list: legacyListSpy,
        } as unknown as BowerHostBridge["inspirations"],
      },
      { limit: 60, offset: 0 },
    );
    expect(legacyListSpy).toHaveBeenCalledTimes(1);
    expect(legacyRes.items[0]?.id).toBe("insp_page_1");

    // importImageBinary: sends Uint8Array first, falls back on validation error
    const file = new File([new Uint8Array([137, 80, 78, 71])], "clip.png", { type: "image/png" });
    const importSpy = vi
      .fn()
      .mockRejectedValueOnce(new Error("VALIDATION_ERROR: Unrecognized key bytes"))
      .mockResolvedValueOnce({ inspiration: mockItem, deduplicated: false });
    const imported = await importImageBinary(
      {
        inspirations: {
          importImage: importSpy,
        } as unknown as BowerHostBridge["inspirations"],
      },
      file,
      { fileName: "clip.png" },
    );
    expect(imported.inspiration.id).toBe("insp_page_1");
    expect(importSpy).toHaveBeenCalledTimes(2);
    expect((importSpy.mock.calls[0]?.[0] as { bytes?: unknown } | undefined)?.bytes).toBeInstanceOf(
      Uint8Array,
    );
    expect(
      typeof (importSpy.mock.calls[1]?.[0] as { bytesBase64?: unknown } | undefined)?.bytesBase64,
    ).toBe("string");

    const setThemeSpy = vi.fn(async () => undefined);
    await syncHostTheme(
      {
        app: {
          getInfo: vi.fn(),
          openExternal: vi.fn(),
          setTheme: setThemeSpy,
        } as unknown as BowerHostBridge["app"],
      },
      "dark",
    );
    expect(setThemeSpy).toHaveBeenCalledWith("dark");

    // Strongly-typed Track 1 C1-C5 end-to-end against createMockBowerHostBridge
    const { bridge: fullMockBridge } = createMockBowerHostBridge({ seedStarterDemo: true });
    expect(resolveAdapterThumbUrl(fullMockBridge, sha, 96)).toBe(`bower-media://thumb/${sha}/96`);
    expect(resolveAdapterThumbUrl(fullMockBridge, sha, 480)).toBe(`bower-media://thumb/${sha}`);
    const fullPaged = await listInspirationsPage(fullMockBridge, { limit: 60, offset: 0 });
    expect(fullPaged.items.length).toBeGreaterThan(0);
    expect(fullPaged.items[0]?.paletteHex.length).toBeGreaterThan(0);
    const themeState = await getHostTheme(fullMockBridge);
    expect(themeState?.resolvedTheme).toBe("dark");
    await syncHostTheme(fullMockBridge, "light");
    expect((await getHostTheme(fullMockBridge))?.resolvedTheme).toBe("light");
    const perfSnap = await getPerfDiagnostics(fullMockBridge);
    expect(perfSnap).not.toBeNull();
    expect(typeof perfSnap?.media.hitP95Ms).toBe("number");
  });

  it("17. Static guards: 0 transition-all, allowlisted Stage 4 frosted glass, 0 <100ms setInterval timers, memo card, sourcemap off & clean main copy", () => {
    const files = collectSourceFiles(RENDERER_ROOT);
    const cssFiles = [path.join(RENDERER_ROOT, "styles/globals.css")];
    const stage4FrostedAllowlist = new Set([
      "components/vault/VaultView.tsx",
      "components/shell/BowerCommandPalette.tsx",
    ]);

    for (const file of [...files, ...cssFiles]) {
      const content = fs.readFileSync(file, "utf8");
      const rel = path.relative(RENDERER_ROOT, file).replaceAll("\\", "/");
      expect(content, `${rel} transition-all`).not.toMatch(/transition-all|transition:\s*all/);
      if (!stage4FrostedAllowlist.has(rel)) {
        expect(content, `${rel} backdrop-blur`).not.toMatch(/backdrop-blur|backdrop-filter/);
      }
      // [R1-UI-NB3] Ensure 0 <100ms setInterval timers (search debounce uses one-shot 90ms setTimeout)
      expect(content, `${rel} <100ms setInterval`).not.toMatch(/\bsetInterval\b/);
      if (
        rel.startsWith("components/") &&
        rel !== "components/workbench/advanced-diagnostics-section.tsx"
      ) {
        expect(content, `${rel} jargon check`).not.toMatch(
          /FTS5|OKLCH|SSOT|AEAD|Scoped CSS Vars|Auto-Synced|Localhost Encrypted Bridge|乐观锁|Live Mini-Specimens|Server ID/,
        );
      }
    }

    const cardSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/workbench/inspiration-card.tsx"),
      "utf8",
    );
    expect(cardSrc).toMatch(/React\.memo|memo\(/);

    const viteCfg = fs.readFileSync(path.resolve(RENDERER_ROOT, "../../vite.config.ts"), "utf8");
    expect(viteCfg).toContain("sourcemap: false");
  });

  it("18. [P-012 / UI-B1] Light (Dir A) & Dark (Dir B) semantic fg/bg pairs all meet WCAG AA >= 4.5:1", () => {
    const globalsCss = fs.readFileSync(path.join(RENDERER_ROOT, "styles/globals.css"), "utf8");

    const parseCssBlockVars = (blockPattern: RegExp): Record<string, string> => {
      const match = blockPattern.exec(globalsCss);
      if (!match?.[1]) {
        throw new Error(`Missing CSS theme block for ${blockPattern}`);
      }
      const vars: Record<string, string> = {};
      for (const lineMatch of match[1].matchAll(/(--bower-host-[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
        const key = lineMatch[1];
        const value = lineMatch[2];
        if (key && value) {
          vars[key] = value.trim();
        }
      }
      return vars;
    };

    const parseColor = (raw: string): { r: number; g: number; b: number; a: number } => {
      const hexMatch = /^#([0-9a-f]{6})$/i.exec(raw.trim());
      if (hexMatch?.[1]) {
        const h = hexMatch[1];
        return {
          r: Number.parseInt(h.slice(0, 2), 16),
          g: Number.parseInt(h.slice(2, 4), 16),
          b: Number.parseInt(h.slice(4, 6), 16),
          a: 1,
        };
      }
      const rgbaMatch =
        /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(
          raw.trim(),
        );
      if (rgbaMatch) {
        return {
          r: Number(rgbaMatch[1]),
          g: Number(rgbaMatch[2]),
          b: Number(rgbaMatch[3]),
          a: rgbaMatch[4] !== undefined ? Number(rgbaMatch[4]) : 1,
        };
      }
      throw new Error(`Unsupported CSS color format in contrast test: ${raw}`);
    };

    const compositeOver = (
      fg: { r: number; g: number; b: number; a: number },
      bg: { r: number; g: number; b: number; a: number },
    ) => ({
      r: fg.r * fg.a + bg.r * (1 - fg.a),
      g: fg.g * fg.a + bg.g * (1 - fg.a),
      b: fg.b * fg.a + bg.b * (1 - fg.a),
      a: 1,
    });

    const relativeLuminance = (c: { r: number; g: number; b: number }) => {
      const toLinear = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * toLinear(c.r) + 0.7152 * toLinear(c.g) + 0.0722 * toLinear(c.b);
    };

    const contrastRatio = (
      fg: { r: number; g: number; b: number },
      bg: { r: number; g: number; b: number },
    ) => {
      const la = relativeLuminance(fg);
      const lb = relativeLuminance(bg);
      return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    };

    const lightVars = parseCssBlockVars(/:root,\s*\[data-theme="light"\]\s*\{([\s\S]*?)\}/);
    const darkVars = parseCssBlockVars(/\.dark,\s*\[data-theme="dark"\]\s*\{([\s\S]*?)\}/);

    expect(darkVars["--bower-host-ink-3"]?.toLowerCase()).toBe("#8a8a94");
    expect(parseColor(darkVars["--bower-host-danger-soft"] ?? "").a).toBeCloseTo(0.1, 4);

    const assertThemeContrast = (themeName: string, vars: Record<string, string>) => {
      const canvas = parseColor(vars["--bower-host-canvas"] ?? "");
      const surface = parseColor(vars["--bower-host-surface"] ?? "");
      const hover = parseColor(vars["--bower-host-surface-hover"] ?? "");
      const well = parseColor(vars["--bower-host-well"] ?? "");

      const ink = parseColor(vars["--bower-host-ink"] ?? "");
      const ink2 = parseColor(vars["--bower-host-ink-2"] ?? "");
      const ink3 = parseColor(vars["--bower-host-ink-3"] ?? "");
      const accent = parseColor(vars["--bower-host-accent"] ?? "");
      const accentFg = parseColor(vars["--bower-host-accent-fg"] ?? "");
      const accentSoft = compositeOver(parseColor(vars["--bower-host-accent-soft"] ?? ""), surface);
      const accentSoftInk = parseColor(vars["--bower-host-accent-soft-ink"] ?? "");
      const danger = parseColor(vars["--bower-host-danger"] ?? "");
      const dangerFg = parseColor(vars["--bower-host-danger-fg"] ?? "");
      const dangerSoftRaw = parseColor(vars["--bower-host-danger-soft"] ?? "");
      const success = parseColor(vars["--bower-host-success"] ?? "");
      const successSoft = compositeOver(
        parseColor(vars["--bower-host-success-soft"] ?? ""),
        surface,
      );
      const warning = parseColor(vars["--bower-host-warning"] ?? "");
      const warningSoft = compositeOver(
        parseColor(vars["--bower-host-warning-soft"] ?? ""),
        surface,
      );

      const checks: Array<
        [string, { r: number; g: number; b: number }, { r: number; g: number; b: number }]
      > = [
        ["ink / canvas", ink, canvas],
        ["ink / surface", ink, surface],
        ["ink-2 / canvas", ink2, canvas],
        ["ink-2 / surface", ink2, surface],
        ["ink-3 / canvas", ink3, canvas],
        ["ink-3 / surface", ink3, surface],
        ["ink-3 / surface-hover", ink3, hover],
        ["ink-3 / well", ink3, well],
        ["accent-fg / accent", accentFg, accent],
        ["accent-soft-ink / accent-soft", accentSoftInk, accentSoft],
        ["danger / canvas", danger, canvas],
        ["danger / surface", danger, surface],
        ["danger / danger-soft(canvas)", danger, compositeOver(dangerSoftRaw, canvas)],
        ["danger / danger-soft(surface)", danger, compositeOver(dangerSoftRaw, surface)],
        ["danger / danger-soft(hover)", danger, compositeOver(dangerSoftRaw, hover)],
        ["danger / danger-soft(well)", danger, compositeOver(dangerSoftRaw, well)],
        ["danger-fg / danger", dangerFg, danger],
        ["success / canvas", success, canvas],
        ["success / success-soft", success, successSoft],
        ["warning / warning-soft", warning, warningSoft],
      ];

      for (const [label, fg, bg] of checks) {
        expect(contrastRatio(fg, bg), `${themeName}: ${label}`).toBeGreaterThanOrEqual(4.5);
      }
    };

    assertThemeContrast("Direction A Light", lightVars);
    assertThemeContrast("Direction B Dark", darkVars);
  });

  it("19. [P-012 / UI-NB1..NB4] Pagination cursor stability, full scopeCounts, cross-page search hydration, and stable memo card callbacks", async () => {
    // [UI-NB1] Unknown updated item never prepends; created tracks offsetDelta=1; deleted tracks -1/0
    const baseItem = (id: string, boardSlugs: string[] = []): InspirationMeta => ({
      id,
      blobSha256: "d".repeat(64),
      mimeType: "image/webp",
      ext: "webp",
      sizeBytes: 1024,
      title: `Item ${id}`,
      notes: "",
      boardSlugs,
      tags: [],
      dimensions: ["color"],
      captureSource: "manual",
      paletteOklch: ["oklch(0.55 0.2 255)"],
      status: "active",
      createdAt: "2026-12-14T00:00:00.000Z",
      updatedAt: "2026-12-14T00:00:00.000Z",
    });

    const page1Loaded = Array.from({ length: 60 }, (_, idx) =>
      hydrateInspiration(baseItem(`insp_${idx}`)),
    );
    let nextOffset: number | null = 60;

    // 1. `updated` for unloaded insp_120 must NOT prepend or alter offset
    const unknownUpdatePatch = applyIncrementalVaultEvent(
      { inspirations: page1Loaded, boards: [], tastes: [], components: [] },
      {
        type: "inspiration:updated",
        vaultInstanceKey: "a".repeat(64),
        vaultEpoch: 1,
        ts: "2026-12-14T00:00:00.000Z",
        entity: "inspiration",
        action: "updated",
        id: "insp_120",
        inspiration: baseItem("insp_120"),
        counts: { inspirations: 150, boards: 0, tastes: 1, components: 0 },
        requiresFullRefresh: false,
      },
    );
    expect(unknownUpdatePatch.handled).toBe(false);
    expect(unknownUpdatePatch.needsFullRefresh).toBe(false);
    expect(unknownUpdatePatch.nextInspirations).toBeUndefined();
    expect(unknownUpdatePatch.offsetDelta).toBeUndefined();

    // 2. 3 created events shift nextOffset from 60 -> 63 so page 2 starts at 63 without skipping items 60..62
    let currentList = page1Loaded;
    for (let c = 0; c < 3; c += 1) {
      const created = applyIncrementalVaultEvent(
        { inspirations: currentList, boards: [], tastes: [], components: [] },
        {
          type: "inspiration:created",
          vaultInstanceKey: "a".repeat(64),
          vaultEpoch: 1,
          ts: "2026-12-14T00:00:00.000Z",
          entity: "inspiration",
          action: "created",
          id: `insp_new_${c}`,
          inspiration: baseItem(`insp_new_${c}`),
          counts: { inspirations: 151 + c, boards: 0, tastes: 1, components: 0 },
          requiresFullRefresh: false,
        },
      );
      expect(created.handled).toBe(true);
      expect(created.offsetDelta).toBe(1);
      if (created.nextInspirations) {
        currentList = created.nextInspirations;
      }
      nextOffset = advancePaginationOffset(nextOffset, created.offsetDelta ?? 0);
    }
    expect(nextOffset).toBe(63);
    expect(currentList).toHaveLength(63);

    // Deleting an unloaded item leaves loaded page offset unchanged; deleting a loaded item decrements by 1
    const unloadedDelete = applyIncrementalVaultEvent(
      { inspirations: currentList, boards: [], tastes: [], components: [] },
      {
        type: "inspiration:deleted",
        vaultInstanceKey: "a".repeat(64),
        vaultEpoch: 1,
        ts: "2026-12-14T00:00:00.000Z",
        entity: "inspiration",
        action: "deleted",
        id: "insp_unloaded_99",
        counts: { inspirations: 152, boards: 0, tastes: 1, components: 0 },
        requiresFullRefresh: false,
      },
    );
    expect(unloadedDelete.offsetDelta).toBe(0);
    expect(unloadedDelete.nextInspirations).toBeUndefined();

    const loadedDelete = applyIncrementalVaultEvent(
      { inspirations: currentList, boards: [], tastes: [], components: [] },
      {
        type: "inspiration:deleted",
        vaultInstanceKey: "a".repeat(64),
        vaultEpoch: 1,
        ts: "2026-12-14T00:00:00.000Z",
        entity: "inspiration",
        action: "deleted",
        id: "insp_0",
        counts: { inspirations: 151, boards: 0, tastes: 1, components: 0 },
        requiresFullRefresh: false,
      },
    );
    expect(loadedDelete.offsetDelta).toBe(-1);
    nextOffset = advancePaginationOffset(nextOffset, loadedDelete.offsetDelta ?? 0);
    expect(nextOffset).toBe(62);

    // [UI-NB2] Authoritative counts beyond page 1 + non-truncating sourceInspirationIds
    const { bridge } = createMockBowerHostBridge({ seedStarterDemo: false });
    await bridge.boards.upsert({ slug: "editorial", name: "Editorial" });
    for (let i = 0; i < 75; i += 1) {
      await bridge.inspirations.importImage({
        bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, i]),
        title: i === 70 ? "Rare Obsidian Lighthouse Match" : `Gallery Shot ${i}`,
        boardSlugs: i % 3 === 0 ? ["editorial"] : [],
      });
    }
    const status75 = await bridge.vault.getStatus();
    expect(status75.scopeCounts).toEqual({
      all: 75,
      inbox: 50,
      personalTotal: 75,
      personalEvidence: 75,
      byBoard: { editorial: 25 },
    });

    const firstPage60 = await listInspirationsPage(bridge, { limit: 60, offset: 0 });
    expect(firstPage60.items).toHaveLength(60);
    expect(firstPage60.hasMore).toBe(true);
    expect(firstPage60.nextOffset).toBe(60);

    const existing300Ids = Array.from({ length: 300 }, (_, i) => `insp_full_${i}`);
    const preservedIds = mergePreservedSourceInspirationIds({
      existingIds: existing300Ids,
      loadedIds: firstPage60.items.map((item) => item.id),
      hasUnloadedPages: firstPage60.hasMore,
    });
    expect(preservedIds.length).toBe(360);
    for (const id of existing300Ids) {
      expect(preservedIds).toContain(id);
    }

    // [UI-NB3] Cross-page search hit on item #70 (beyond first 60 loaded) is hydrated & rendered, never false empty state
    const loadedMap = new Map(firstPage60.items.map((item) => [item.id, item]));
    const searchHits = await bridge.inspirations.search({
      query: "Obsidian Lighthouse",
      limit: 200,
    });
    expect(searchHits).toHaveLength(1);
    expect(loadedMap.has(searchHits[0]?.id ?? "")).toBe(false);

    const hydratedCrossPage = await hydrateCrossPageMatches(bridge, loadedMap, searchHits);
    expect(hydratedCrossPage).toHaveLength(1);
    const supplementalMap = new Map(hydratedCrossPage.map((item) => [item.id, item]));
    const displaySource = mergeInspirationsForDisplay(firstPage60.items, supplementalMap, true);
    const matchedDisplay = displaySource.filter((item) =>
      searchHits.some((hit) => hit.id === item.id),
    );
    expect(matchedDisplay).toHaveLength(1);
    expect(matchedDisplay[0]?.title).toBe("Rare Obsidian Lighthouse Match");

    // [UI-NB4] App.tsx card callbacks read latest state via refs so InspirationCard memo stays intact
    const appSrc = fs.readFileSync(path.join(RENDERER_ROOT, "App.tsx"), "utf8");
    expect(appSrc).toContain("displayedInspirationsRef.current");
    expect(appSrc).toContain("activeTasteRecordRef.current");
    expect(appSrc).toContain("personalCorpusRef.current");
    expect(appSrc).toContain("const handleOpenQuickLookByItem = useCallback(");
    expect(appSrc).toContain("const handleQuickSetCardAccent = useCallback(");
  });

  it("20. [P-012 / UI-NB5..NB15 / CORE-NB10] 3-col gallery geometry, calm-card shadow, ErrorBoundary, ConfirmDialog catch, clean copy & meta CSP", async () => {
    // [UI-NB5 & NB6] 3-column layout and exact inner-well row height estimate
    expect(computeColumnCount(1060)).toBe(3);
    expect(computeColumnCount(960)).toBe(3);
    expect(computeColumnCount(720)).toBe(2);
    expect(computeColumnCount(480)).toBe(1);
    expect(estimateGalleryRowHeight(338)).toBe(Math.round((338 - 18) * 0.75 + 52 + 22));

    const globalsCss = fs.readFileSync(path.join(RENDERER_ROOT, "styles/globals.css"), "utf8");
    expect(globalsCss).toContain("--bower-host-card-shadow-hover");
    expect(globalsCss).toContain(".calm-card:hover");
    expect(globalsCss).not.toContain("transition-shadow");

    // [UI-NB7] PanelErrorBoundary fallback renders cleanly & App wraps all 7 lazy overlays
    const derivedErrorState = PanelErrorBoundary.getDerivedStateFromError(
      new Error("Chunk load failed"),
    );
    expect(derivedErrorState).toEqual({
      hasError: true,
      errorMessage: "Chunk load failed",
    });
    const boundary = new PanelErrorBoundary({
      panelName: "偏好与设置",
      variant: "inline",
      onClose: () => undefined,
    });
    boundary.state = {
      hasError: true,
      errorMessage: derivedErrorState.errorMessage ?? "Chunk load failed",
      retryKey: 0,
    };
    const fallbackHtml = renderToStaticMarkup(boundary.render() as React.ReactElement);
    expect(fallbackHtml).toContain("偏好与设置暂时无法加载");
    expect(fallbackHtml).toContain("Chunk load failed");
    expect(fallbackHtml).toContain("重试");
    expect(fallbackHtml).toContain("关闭");

    const appSrc = fs.readFileSync(path.join(RENDERER_ROOT, "App.tsx"), "utf8");
    const boundaryCount = (appSrc.match(/<PanelErrorBoundary\b/g) ?? []).length;
    expect(boundaryCount).toBe(7);

    // [UI-NB9] ConfirmDialog source catches rejected onConfirm & renders inline error alert
    const confirmSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/ui/confirm-dialog.tsx"),
      "utf8",
    );
    expect(confirmSrc).toContain("await Promise.resolve(onConfirm())");
    expect(confirmSrc).toContain("catch (error)");
    expect(confirmSrc).toContain('role="alert"');
    const confirmWithErrorHtml = renderToStaticMarkup(
      React.createElement(ConfirmDialog, {
        open: true,
        onOpenChange: () => undefined,
        title: "确认移除",
        description: "移除后不可恢复",
        errorMessage: "主进程拒绝删除",
        onConfirm: () => undefined,
      }),
    );
    expect(confirmWithErrorHtml).toContain("主进程拒绝删除");

    // [UI-NB11 / NB13 / NB14] Dead export removed, engineering jargon cleaned, lg button converged to 36px (h-9)
    const tasteHelpersSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "lib/taste-helpers.ts"),
      "utf8",
    );
    expect(tasteHelpersSrc).not.toContain("tokensToScopedCssVars");
    expect(appSrc).toContain("已重新整理本地搜索");
    expect(appSrc).toContain("桌面服务暂未就绪");
    expect(appSrc).not.toContain("检索索引重建完成");
    expect(appSrc).not.toContain("初始化桌面连接失败");

    const hostBridgeSrc = fs.readFileSync(path.join(RENDERER_ROOT, "lib/host-bridge.ts"), "utf8");
    expect(hostBridgeSrc).not.toContain("Electron desktop host");
    expect(hostBridgeSrc).toContain("桌面服务暂未就绪");

    const buttonLgHtml = renderToStaticMarkup(
      React.createElement(Button, { size: "lg" }, "Primary CTA"),
    );
    expect(buttonLgHtml).toContain("h-9");
    expect(buttonLgHtml).not.toContain("h-10");

    const segSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/ui/segmented-control.tsx"),
      "utf8",
    );
    expect(segSrc).not.toContain("layoutId?: string");
    const segHtml = renderToStaticMarkup(
      React.createElement(SegmentedControl, {
        options: [
          { value: "a", label: "A" },
          { value: "b", label: "B" },
        ],
        value: "a",
        onValueChange: () => undefined,
      }),
    );
    expect(segHtml).toContain('role="radiogroup"');

    // [CORE-NB10] index.html defines meta CSP without frame-ancestors
    const indexHtml = fs.readFileSync(path.join(RENDERER_ROOT, "index.html"), "utf8");
    expect(indexHtml).toContain('http-equiv="Content-Security-Policy"');
    expect(indexHtml).toContain("default-src 'self'");
    expect(indexHtml).toContain("script-src 'self'");
    expect(indexHtml).toContain("img-src 'self' bower-media: data: blob:");
    expect(indexHtml).not.toContain("frame-ancestors");
  });

  it("21. [R1-B3] InspirationInspectorDrawer loads full authoritative record via inspirations.get and sends dirty-field-only title updates without truncating long notes or AI details", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-r1-b3-drawer-"));
    const vault = new VaultManager({ cacheRootOverride: path.join(root, "cache") });

    try {
      const status = await vault.open(path.join(root, "vault"), {
        name: "R1-B3 Vault",
        createIfMissing: true,
      });
      const png = await sharp({
        create: { width: 120, height: 90, channels: 3, background: { r: 30, g: 110, b: 190 } },
      })
        .png()
        .toBuffer();

      const longNotes = `${"A".repeat(220)}--TAIL-243-CHARS-PRESERVED-EXACTLY`;
      expect(longNotes.length).toBeGreaterThanOrEqual(243);

      const imported = await vault.importImage({
        bytes: new Uint8Array(png),
        fileName: "long-notes.png",
        title: "Original Long Notes Title",
        notes: longNotes,
      });
      const withAi = await vault.applyInspirationAiAnalysis({
        session: { vaultInstanceKey: status.vaultInstanceKey, vaultEpoch: status.vaultEpoch },
        inspirationId: imported.inspiration.id,
        expectedInstanceUid: imported.inspiration.instanceUid ?? "",
        aiAnalysis: {
          summary: "Crisp Swiss grid hierarchy with warm neutral grounding",
          suggestedTags: ["swiss-grid", "editorial"],
          suggestedDimensions: ["layout", "color"],
          notes: "Full AI visual analysis detail",
          provider: "gemini",
          model: "gemini-2.5-flash",
          analyzedAt: "2026-12-14T12:00:00.000Z",
        },
        mergeSuggestedTags: false,
        mergeSuggestedDimensions: false,
      });

      const page = vault.listInspirationsPage({ limit: 60, offset: 0, compact: true });
      const compactItem = page.items[0];
      if (!compactItem) throw new Error("Expected compact item");
      expect(compactItem.notes).toHaveLength(200);
      expect(compactItem.aiAnalysis).toBeUndefined();

      // Pre-load drawer render locks edit inputs and never seeds 200-char truncated notes into textarea
      const preLoadHtml = renderToStaticMarkup(
        React.createElement(InspirationInspectorDrawer, {
          item: compactItem,
          session: { vaultInstanceKey: status.vaultInstanceKey, vaultEpoch: status.vaultEpoch },
          boards: [],
          activeJob: null,
          getThumbUrl: (sha, size) =>
            `bower-media://thumb/${sha}${size && size !== 480 ? `/${size}` : ""}`,
          loadDetail: () => new Promise<InspirationMeta | null>(() => undefined),
          onClose: () => undefined,
          onOpenQuickLook: () => undefined,
          onUpdate: async () => undefined,
          onDelete: async () => undefined,
          onSelectColorFilter: () => undefined,
          onTriggerImageAnalysis: async () => undefined,
          onExternalError: () => undefined,
        }),
      );
      expect(preLoadHtml).not.toContain(compactItem.notes);
      expect(preLoadHtml).toContain("readOnly");

      // Loader discards stale response when item/session switches mid-flight, then loads full 243+ char record
      const loader = createInspectorDetailLoader();
      let resolveStale!: (value: InspirationMeta | null) => void;
      const stalePromise = loader.load({
        itemId: compactItem.id,
        session: { vaultInstanceKey: status.vaultInstanceKey, vaultEpoch: status.vaultEpoch },
        fetcher: () =>
          new Promise<InspirationMeta | null>((res) => {
            resolveStale = res;
          }),
      });
      const freshPromise = loader.load({
        itemId: compactItem.id,
        session: { vaultInstanceKey: status.vaultInstanceKey, vaultEpoch: status.vaultEpoch + 1 },
        fetcher: (id) => vault.getInspiration(id),
      });
      resolveStale({ ...withAi, title: "Stale Should Drop" });
      expect((await stalePromise).accepted).toBe(false);
      const freshLoaded = await freshPromise;
      expect(freshLoaded.accepted).toBe(true);
      expect(freshLoaded.item?.notes).toBe(longNotes);
      expect(freshLoaded.item?.aiAnalysis?.summary).toBe(
        "Crisp Swiss grid hierarchy with warm neutral grounding",
      );

      // Title-only edit sends ONLY { id, title } (zero notes payload)
      const authoritative = freshLoaded.item;
      if (!authoritative) throw new Error("Expected authoritative item");
      const titleOnlyPatch = buildDirtyTitlePatch(
        authoritative,
        "Renamed Without Truncation",
        true,
      );
      expect(titleOnlyPatch).toEqual({
        id: authoritative.id,
        title: "Renamed Without Truncation",
      });
      expect("notes" in (titleOnlyPatch ?? {})).toBe(false);
      expect(buildDirtyNotesPatch(authoritative, authoritative.notes, false)).toBeNull();

      const updatePayloads: UpdateInspirationInput[] = [];
      if (titleOnlyPatch) {
        updatePayloads.push(titleOnlyPatch);
        await vault.updateInspiration(titleOnlyPatch);
      }
      expect(updatePayloads).toEqual([
        { id: authoritative.id, title: "Renamed Without Truncation" },
      ]);

      const reloaded = await vault.getInspiration(authoritative.id);
      expect(reloaded?.title).toBe("Renamed Without Truncation");
      expect(reloaded?.notes).toBe(longNotes);
      expect(reloaded?.notes.length).toBeGreaterThanOrEqual(243);
      expect(reloaded?.aiAnalysis).toEqual(withAi.aiAnalysis);

      const diskMeta = InspirationMetaSchema.parse(
        JSON.parse(
          await fsp.readFile(
            path.join(root, "vault", "inspirations", "meta", `${authoritative.id}.json`),
            "utf8",
          ),
        ),
      );
      expect(diskMeta.notes).toBe(longNotes);
      expect(diskMeta.aiAnalysis).toEqual(withAi.aiAnalysis);
    } finally {
      await vault.close();
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it("22. [R1-B4] runSessionBoundImageImportBatch aborts on mid-read switch A->B, multi-file switch, and same-path epoch bump with 0 writes", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-r1-b4-renderer-"));
    const vaultADir = path.join(root, "vault-a");
    const vaultBDir = path.join(root, "vault-b");
    const vault = new VaultManager({ cacheRootOverride: path.join(root, "cache") });

    try {
      const statusA = await vault.open(vaultADir, { name: "Vault A", createIfMissing: true });
      await vault.upsertBoard({ slug: "a-board", name: "A Board" });
      await vault.open(vaultBDir, { name: "Vault B", createIfMissing: true });
      await vault.open(vaultADir, { createIfMissing: false });

      const statusA1 = vault.getStatus();
      let liveSession: VaultSessionRef | null = {
        vaultInstanceKey: statusA1.vaultInstanceKey,
        vaultEpoch: statusA1.vaultEpoch,
      };
      const syncLiveSession = () => {
        const s = vault.getStatus();
        liveSession = s.isOpen
          ? { vaultInstanceKey: s.vaultInstanceKey, vaultEpoch: s.vaultEpoch }
          : null;
      };

      const png = await sharp({
        create: { width: 96, height: 72, channels: 3, background: { r: 220, g: 130, b: 40 } },
      })
        .png()
        .toBuffer();

      const importSpy = vi.fn((input: Parameters<VaultManager["importImage"]>[0]) =>
        vault.importImage(input),
      );
      const bridgeShim = {
        inspirations: {
          importImage: importSpy,
        } as unknown as BowerHostBridge["inspirations"],
      };

      // Case 1: Single file pauses inside file.arrayBuffer() while Vault switches A -> B
      let releaseRead1!: () => void;
      let markRead1Entered!: () => void;
      const read1Entered = new Promise<void>((res) => {
        markRead1Entered = res;
      });
      const pausedFile = {
        name: "paused-a.png",
        arrayBuffer: async () => {
          markRead1Entered();
          await new Promise<void>((gateRes) => {
            releaseRead1 = gateRes;
          });
          return png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength);
        },
      } as unknown as File;

      const batch1Promise = runSessionBoundImageImportBatch({
        bridge: bridgeShim,
        files: [pausedFile],
        captureSource: "drop",
        boardSlugs: ["a-board"],
        getCurrentSession: () => liveSession,
      });

      await read1Entered;
      await vault.open(vaultBDir, { createIfMissing: false });
      syncLiveSession();
      releaseRead1();

      const batch1Res = await batch1Promise;
      expect(batch1Res.abortedBySessionChange).toBe(true);
      expect(batch1Res.importedItems).toHaveLength(0);
      expect(batch1Res.failedFiles).toHaveLength(0);
      expect(importSpy).not.toHaveBeenCalled();
      expect(vault.listInspirations()).toHaveLength(0);
      expect(vault.listBoards()).toHaveLength(0);

      // Also verify direct importImageBinary enforces expectedSession against real VaultManager
      await expect(
        importImageBinary(
          bridgeShim,
          {
            name: "direct.png",
            arrayBuffer: async () =>
              png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength),
          } as unknown as File,
          {
            fileName: "direct.png",
            boardSlugs: ["a-board"],
            expectedSession: {
              vaultInstanceKey: statusA.vaultInstanceKey,
              vaultEpoch: statusA.vaultEpoch,
            },
          },
        ),
      ).rejects.toMatchObject({ code: "VAULT_TARGET_MISMATCH" });
      expect(vault.listInspirations()).toHaveLength(0);
      expect(vault.listBoards()).toHaveLength(0);

      // Case 2: Multi-file batch switches A -> B after file 1 completes -> file 2 aborted before read/send
      await vault.open(vaultADir, { createIfMissing: false });
      syncLiveSession();
      importSpy.mockClear();

      const file2ArrayBufferSpy = vi.fn(async () =>
        png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength),
      );
      const file1 = {
        name: "batch-1.png",
        arrayBuffer: async () => {
          const buf = png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength);
          return buf;
        },
      } as unknown as File;
      const file2 = {
        name: "batch-2.png",
        arrayBuffer: file2ArrayBufferSpy,
      } as unknown as File;

      importSpy.mockImplementationOnce(async (input) => {
        const res = await vault.importImage(input);
        await vault.open(vaultBDir, { createIfMissing: false });
        syncLiveSession();
        return res;
      });

      const batch2 = await runSessionBoundImageImportBatch({
        bridge: bridgeShim,
        files: [file1, file2],
        captureSource: "manual",
        boardSlugs: ["a-board"],
        getCurrentSession: () => liveSession,
      });
      expect(batch2.abortedBySessionChange).toBe(true);
      expect(batch2.importedItems).toHaveLength(0);
      expect(batch2.failedFiles).toHaveLength(0);
      expect(file2ArrayBufferSpy).not.toHaveBeenCalled();
      expect(importSpy).toHaveBeenCalledTimes(1);
      expect(vault.listInspirations()).toHaveLength(0);
      expect(vault.listBoards()).toHaveLength(0);

      // Case 3: Mid-arrayBuffer close + same-path reopen of Vault A (epoch increment) rejects stale epoch
      await vault.open(vaultADir, { createIfMissing: false });
      syncLiveSession();
      const countBeforeCase3 = vault.listInspirations().length;
      importSpy.mockClear();

      let releaseRead3!: () => void;
      let read3Started!: () => void;
      const read3Entered = new Promise<void>((res) => {
        read3Started = res;
      });
      const pausedEpochFile = {
        name: "reopen-same-path.png",
        arrayBuffer: async () => {
          read3Started();
          await new Promise<void>((gateRes) => {
            releaseRead3 = gateRes;
          });
          return png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength);
        },
      } as unknown as File;

      const batch3Promise = runSessionBoundImageImportBatch({
        bridge: bridgeShim,
        files: [pausedEpochFile],
        captureSource: "paste",
        boardSlugs: ["a-board"],
        getCurrentSession: () => liveSession,
      });
      await read3Entered;
      await vault.close();
      await vault.open(vaultADir, { createIfMissing: false });
      syncLiveSession();
      releaseRead3();

      const batch3 = await batch3Promise;
      expect(batch3.abortedBySessionChange).toBe(true);
      expect(batch3.importedItems).toHaveLength(0);
      expect(vault.listInspirations()).toHaveLength(countBeforeCase3);
    } finally {
      await vault.close();
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it("23. [R1-UI-NB1, NB2 & XiaoTa-NB1/NB2] unifies delete offset decrement, recalibrates cleared search, builds ?v= URLs, and wires theme/destructive tokens", async () => {
    const sha = "e".repeat(64);
    const sessionKey = formatMediaSessionKey({ vaultEpoch: 2, vaultInstanceKey: sha });
    const { bridge } = createMockBowerHostBridge({ seedStarterDemo: false });

    expect(resolveAdapterThumbUrl(bridge, sha, 240, sessionKey)).toBe(
      `bower-media://thumb/${sha}/240?v=${sessionKey}`,
    );
    expect(resolveAdapterBlobUrl(bridge, sha, sessionKey)).toBe(
      `bower-media://blob/${sha}?v=${sessionKey}`,
    );

    // [R1-UI-NB1] Idempotent delete offset in both orderings (IPC-first and event-first) -> -1 once, never -2
    const makeItem = (id: string): InspirationViewItem => ({
      id,
      blobSha256: sha,
      mimeType: "image/png",
      ext: "png",
      sizeBytes: 512,
      title: `Item ${id}`,
      notes: "",
      boardSlugs: [],
      tags: [],
      captureSource: "manual",
      paletteOklch: ["oklch(0.55 0.2 255)"],
      paletteHex: ["#3366cc"],
      status: "active",
      createdAt: "2026-12-14T00:00:00.000Z",
      updatedAt: "2026-12-14T00:00:00.000Z",
    });

    const initial60 = Array.from({ length: 60 }, (_, idx) => makeItem(`insp_${idx}`));
    // Order A: IPC removeLoadedInspiration first -> offset 60 -> 59; then event sees item already absent -> delta 0
    const afterIpcDelete = removeLoadedInspiration(initial60, 60, "insp_10");
    expect(afterIpcDelete.removed).toBe(true);
    expect(afterIpcDelete.nextOffset).toBe(59);
    const lateEventPatch = applyIncrementalVaultEvent(
      { inspirations: afterIpcDelete.nextInspirations, boards: [], tastes: [], components: [] },
      {
        type: "inspiration:deleted",
        vaultInstanceKey: sha,
        vaultEpoch: 1,
        ts: "2026-12-14T00:00:00.000Z",
        entity: "inspiration",
        action: "deleted",
        id: "insp_10",
        counts: { inspirations: 59, boards: 0, tastes: 0, components: 0 },
        requiresFullRefresh: false,
      },
    );
    expect(lateEventPatch.offsetDelta).toBe(0);

    // Order B: Event first -> 60 -> 59; then IPC removeLoadedInspiration sees item already absent -> removed: false
    const eventFirstPatch = applyIncrementalVaultEvent(
      { inspirations: initial60, boards: [], tastes: [], components: [] },
      {
        type: "inspiration:deleted",
        vaultInstanceKey: sha,
        vaultEpoch: 1,
        ts: "2026-12-14T00:00:00.000Z",
        entity: "inspiration",
        action: "deleted",
        id: "insp_10",
        counts: { inspirations: 59, boards: 0, tastes: 0, components: 0 },
        requiresFullRefresh: false,
      },
    );
    expect(eventFirstPatch.offsetDelta).toBe(-1);
    const offsetAfterEvent = advancePaginationOffset(60, eventFirstPatch.offsetDelta ?? 0);
    const afterLateIpc = removeLoadedInspiration(
      eventFirstPatch.nextInspirations ?? initial60,
      offsetAfterEvent,
      "insp_10",
    );
    expect(afterLateIpc.removed).toBe(false);
    expect(afterLateIpc.nextOffset).toBe(59);

    // [R1-UI-NB1] Search-clear recalibration refreshes page 1 so newly promoted item is included without skipping boundary items
    await bridge.boards.upsert({ slug: "work", name: "Work" });
    for (let i = 0; i < 80; i += 1) {
      await bridge.inspirations.importImage({
        bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, i]),
        title: `Entry ${i}`,
        boardSlugs: i < 79 ? ["work"] : [],
      });
    }
    const page1 = await listInspirationsPage(bridge, { limit: 60, offset: 0 });
    const targetToEdit = (await bridge.inspirations.search({ query: "Entry 75", limit: 10 }))[0];
    if (!targetToEdit) throw new Error("Expected Entry 75");
    await bridge.inspirations.update({ id: targetToEdit.id, title: "Entry 75 Promoted" });

    const recalibrated = await recalibrateLoadedInspirationsPage(bridge, page1.items, 60);
    expect(recalibrated.items).toHaveLength(60);
    const page2 = await listInspirationsPage(bridge, {
      limit: 60,
      offset: recalibrated.nextOffset ?? 60,
    });
    const combinedIds = new Set([...recalibrated.items, ...page2.items].map((i) => i.id));
    expect(combinedIds.size).toBe(80);

    // [R1-UI-NB2] Mock bridge unassignedOnly filters inbox before paging
    const inboxOnly = await listInspirationsPage(bridge, {
      unassignedOnly: true,
      includeDemo: false,
      limit: 60,
      offset: 0,
    });
    expect(inboxOnly.total).toBe(1);
    expect(inboxOnly.items[0]?.title).toBe("Entry 79");

    // [XiaoTa-NB1 & NB2] CommandPalette wires handleToggleTheme and globals.css binds --bower-host-danger-fg
    const appSrc = fs.readFileSync(path.join(RENDERER_ROOT, "App.tsx"), "utf8");
    expect(appSrc).toContain("onToggleTheme={handleToggleTheme}");
    const globalsCss = fs.readFileSync(path.join(RENDERER_ROOT, "styles/globals.css"), "utf8");
    expect(globalsCss).toContain("--color-destructive-foreground: var(--bower-host-danger-fg);");
  });

  it("24. [R2-NB1] resets gallery scope on cross-vault switch A->B and falls back invalid boardSlug to inbox (inboxCount = 1)", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-r2-nb1-scope-"));
    const vaultADir = path.join(root, "vault-a");
    const vaultBDir = path.join(root, "vault-b");
    const vault = new VaultManager({ cacheRootOverride: path.join(root, "cache") });
    const vaultEvents: VaultEvent[] = [];
    vault.onVaultEvent((ev) => vaultEvents.push(ev));

    try {
      await vault.open(vaultADir, { name: "Vault A", createIfMissing: true });
      await vault.upsertBoard({ slug: "a-board", name: "A Board" });
      const statusA = vault.getStatus();
      const sessionA: VaultSessionRef = {
        vaultInstanceKey: statusA.vaultInstanceKey,
        vaultEpoch: statusA.vaultEpoch,
      };

      let activeScope: CaptureScope = { kind: "board", slug: "a-board" };
      expect(resolveImportTarget(activeScope, vault.listBoards())).toMatchObject({
        boardSlugs: ["a-board"],
        landedIn: "board",
      });

      // Switch Vault A -> empty Vault B
      vaultEvents.length = 0;
      const statusB = await vault.open(vaultBDir, { name: "Vault B", createIfMissing: true });
      const switchEvent = vaultEvents.find((ev) => ev.type === "vault:switched");
      expect(switchEvent).toBeDefined();
      if (switchEvent?.type !== "vault:switched") {
        throw new Error("Expected vault:switched event");
      }
      const classified = classifyVaultEvent(switchEvent, sessionA);
      expect(classified).toMatchObject({ accept: true, category: "vault-switched" });
      expect(
        shouldResetScopeOnVaultTransition(sessionA.vaultInstanceKey, statusB.vaultInstanceKey),
      ).toBe(true);
      activeScope = { kind: "all" };

      // Defensive guard: even if a stale board scope is passed for Vault B, resolveImportTarget & sanitizeScopeForBoards fall back to inbox / all
      expect(
        sanitizeScopeForBoards({ kind: "board", slug: "a-board" }, vault.listBoards()),
      ).toEqual({
        kind: "all",
      });
      const fallbackTarget = resolveImportTarget(
        { kind: "board", slug: "a-board" },
        vault.listBoards(),
      );
      expect(fallbackTarget).toEqual({
        boardSlugs: [],
        redirectedFromDemo: false,
        landedIn: "inbox",
        toastMessage: "已存入收件箱",
        actionKind: "none",
      });

      const targetB = resolveImportTarget(activeScope, vault.listBoards());
      expect(targetB.boardSlugs).toEqual([]);

      const png = await sharp({
        create: { width: 80, height: 60, channels: 3, background: { r: 70, g: 130, b: 190 } },
      })
        .png()
        .toBuffer();
      const bridgeShim = {
        inspirations: {
          importImage: (input: Parameters<VaultManager["importImage"]>[0]) =>
            vault.importImage(input),
        } as unknown as BowerHostBridge["inspirations"],
      };
      const sessionB: VaultSessionRef = {
        vaultInstanceKey: statusB.vaultInstanceKey,
        vaultEpoch: statusB.vaultEpoch,
      };
      const imported = await runSessionBoundImageImportBatch({
        bridge: bridgeShim,
        files: [
          {
            name: "b-inbox.png",
            arrayBuffer: async () =>
              png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength),
          } as unknown as File,
        ],
        captureSource: "paste",
        boardSlugs: targetB.boardSlugs,
        getCurrentSession: () => sessionB,
      });

      expect(imported.abortedBySessionChange).toBe(false);
      expect(imported.importedItems).toHaveLength(1);
      expect(imported.importedItems[0]?.boardSlugs).toEqual([]);
      expect(vault.listBoards()).toEqual([]);
      expect(vault.getStatus().scopeCounts?.inbox).toBe(1);
      expect(vault.listInspirationsPage({ unassignedOnly: true, includeDemo: false }).total).toBe(
        1,
      );

      const appSrc = fs.readFileSync(path.join(RENDERER_ROOT, "App.tsx"), "utf8");
      expect(appSrc).toContain("shouldResetScopeOnVaultTransition");
      expect(appSrc).toContain("sanitizeScopeForBoards");
      expect(appSrc).toContain('setScope({ kind: "all" })');
      expect(appSrc).toContain("setDimensionToast(null)");
      expect(appSrc).toContain("setStatusToasts([])");
    } finally {
      await vault.close();
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it("25. [R2-NB2] gates inspector title/notes dirty-flag clearing with monotonic editVersion across slow overlapping saves and item switches", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-r2-nb2-inspector-"));
    const vault = new VaultManager({ cacheRootOverride: path.join(root, "cache") });

    try {
      const status = await vault.open(path.join(root, "vault"), {
        name: "Inspector Version Vault",
        createIfMissing: true,
      });
      const sessionKey = formatMediaSessionKey({
        vaultInstanceKey: status.vaultInstanceKey,
        vaultEpoch: status.vaultEpoch,
      });
      const png = await sharp({
        create: { width: 80, height: 60, channels: 3, background: { r: 40, g: 120, b: 200 } },
      })
        .png()
        .toBuffer();

      const itemA = (
        await vault.importImage({
          bytes: new Uint8Array(png),
          fileName: "a.png",
          title: "Initial Title A",
          notes: "Initial Notes A",
        })
      ).inspiration;
      const itemB = (
        await vault.importImage({
          bytes: new Uint8Array(png),
          fileName: "b.png",
          title: "Initial Title B",
          notes: "Initial Notes B",
        })
      ).inspiration;

      let activeItemId: string | null = itemA.id;
      let authoritativeA = itemA;
      let titleDraft = itemA.title;
      let titleDirty = false;
      let titleEditVersion = 0;

      // 1. Slow title save v1 overlaps with user typing v2 before resolve -> dirty MUST stay true and draft MUST stay "Title v2"
      titleEditVersion += 1;
      titleDirty = true;
      titleDraft = "Title v1";
      const patchTitle1 = buildDirtyTitlePatch(authoritativeA, titleDraft, titleDirty);
      if (!patchTitle1) throw new Error("Expected patchTitle1");

      let releaseSlowTitle!: () => void;
      let markTitleSaveEntered!: () => void;
      const titleSaveEntered = new Promise<void>((resolve) => {
        markTitleSaveEntered = resolve;
      });
      const capturedTitle1 = {
        itemId: itemA.id,
        sessionKey,
        editVersion: titleEditVersion,
      };
      const slowTitlePromise = runVersionedFieldCommit({
        captured: capturedTitle1,
        patch: patchTitle1,
        fallbackItem: { ...authoritativeA, title: "Title v1" },
        save: async (patch) => {
          const updated = await vault.updateInspiration(patch);
          await new Promise<void>((resolve) => {
            releaseSlowTitle = resolve;
            markTitleSaveEntered();
          });
          return updated;
        },
        getCurrentState: () => ({
          itemId: activeItemId,
          sessionKey,
          editVersion: titleEditVersion,
        }),
        onCommittedForSameTarget: (nextItem) => {
          authoritativeA = nextItem;
        },
        onClearDirty: () => {
          titleDirty = false;
        },
      });

      // Wait until save reached slow await, then user types "Title v2"
      await titleSaveEntered;
      titleEditVersion += 1;
      titleDirty = true;
      titleDraft = "Title v2";
      releaseSlowTitle();

      const titleResult1 = await slowTitlePromise;
      expect(titleResult1.clearedDirty).toBe(false);
      expect(titleDirty).toBe(true);
      expect(titleDraft).toBe("Title v2");

      // Second blur/save commits "Title v2" cleanly and clears dirty flag
      const patchTitle2 = buildDirtyTitlePatch(authoritativeA, titleDraft, titleDirty);
      expect(patchTitle2).toEqual({ id: itemA.id, title: "Title v2" });
      if (!patchTitle2) throw new Error("Expected patchTitle2");
      const titleResult2 = await runVersionedFieldCommit({
        captured: { itemId: itemA.id, sessionKey, editVersion: titleEditVersion },
        patch: patchTitle2,
        fallbackItem: { ...authoritativeA, title: "Title v2" },
        save: (patch) => vault.updateInspiration(patch),
        getCurrentState: () => ({
          itemId: activeItemId,
          sessionKey,
          editVersion: titleEditVersion,
        }),
        onCommittedForSameTarget: (nextItem) => {
          authoritativeA = nextItem;
        },
        onClearDirty: () => {
          titleDirty = false;
        },
      });
      expect(titleResult2.clearedDirty).toBe(true);
      expect(titleDirty).toBe(false);
      expect((await vault.getInspiration(itemA.id))?.title).toBe("Title v2");

      // 2. Slow notes save v1 overlaps with typing v2 -> dirty stays true and second commit writes "Notes v2"
      let notesDraft = authoritativeA.notes;
      let notesDirty = false;
      let notesEditVersion = 0;

      notesEditVersion += 1;
      notesDirty = true;
      notesDraft = "Notes v1";
      const patchNotes1 = buildDirtyNotesPatch(authoritativeA, notesDraft, notesDirty);
      if (!patchNotes1) throw new Error("Expected patchNotes1");

      let releaseSlowNotes!: () => void;
      let markNotesSaveEntered!: () => void;
      const notesSaveEntered = new Promise<void>((resolve) => {
        markNotesSaveEntered = resolve;
      });
      const slowNotesPromise = runVersionedFieldCommit({
        captured: { itemId: itemA.id, sessionKey, editVersion: notesEditVersion },
        patch: patchNotes1,
        fallbackItem: { ...authoritativeA, notes: "Notes v1" },
        save: async (patch) => {
          const updated = await vault.updateInspiration(patch);
          await new Promise<void>((resolve) => {
            releaseSlowNotes = resolve;
            markNotesSaveEntered();
          });
          return updated;
        },
        getCurrentState: () => ({
          itemId: activeItemId,
          sessionKey,
          editVersion: notesEditVersion,
        }),
        onCommittedForSameTarget: (nextItem) => {
          authoritativeA = nextItem;
        },
        onClearDirty: () => {
          notesDirty = false;
        },
      });

      await notesSaveEntered;
      notesEditVersion += 1;
      notesDirty = true;
      notesDraft = "Notes v2";
      releaseSlowNotes();

      const notesResult1 = await slowNotesPromise;
      expect(notesResult1.clearedDirty).toBe(false);
      expect(notesDirty).toBe(true);
      expect(notesDraft).toBe("Notes v2");

      const patchNotes2 = buildDirtyNotesPatch(authoritativeA, notesDraft, notesDirty);
      expect(patchNotes2).toEqual({ id: itemA.id, notes: "Notes v2" });
      if (!patchNotes2) throw new Error("Expected patchNotes2");
      const notesResult2 = await runVersionedFieldCommit({
        captured: { itemId: itemA.id, sessionKey, editVersion: notesEditVersion },
        patch: patchNotes2,
        fallbackItem: { ...authoritativeA, notes: "Notes v2" },
        save: (patch) => vault.updateInspiration(patch),
        getCurrentState: () => ({
          itemId: activeItemId,
          sessionKey,
          editVersion: notesEditVersion,
        }),
        onCommittedForSameTarget: (nextItem) => {
          authoritativeA = nextItem;
        },
        onClearDirty: () => {
          notesDirty = false;
        },
      });
      expect(notesResult2.clearedDirty).toBe(true);
      expect(notesDirty).toBe(false);
      expect((await vault.getInspiration(itemA.id))?.notes).toBe("Notes v2");
      expect((await vault.getInspiration(itemA.id))?.title).toBe("Title v2");

      // 3. Item switch mid-save: late resolution for itemA never updates itemB detail or clears itemB dirty state
      let authoritativeB = itemB;
      let itemBDirty = true;
      const itemBVersion = 1;
      let releaseSwitchSave!: () => void;
      let markSwitchSaveEntered!: () => void;
      const switchSaveEntered = new Promise<void>((resolve) => {
        markSwitchSaveEntered = resolve;
      });
      const switchSavePromise = runVersionedFieldCommit({
        captured: { itemId: itemA.id, sessionKey, editVersion: titleEditVersion },
        patch: { id: itemA.id, title: "Title v3" },
        fallbackItem: { ...authoritativeA, title: "Title v3" },
        save: async (patch) => {
          const updated = await vault.updateInspiration(patch);
          await new Promise<void>((resolve) => {
            releaseSwitchSave = resolve;
            markSwitchSaveEntered();
          });
          return updated;
        },
        getCurrentState: () => ({ itemId: activeItemId, sessionKey, editVersion: itemBVersion }),
        onCommittedForSameTarget: (nextItem) => {
          authoritativeB = nextItem;
        },
        onClearDirty: () => {
          itemBDirty = false;
        },
      });
      await switchSaveEntered;
      activeItemId = itemB.id;
      releaseSwitchSave();

      const switchRes = await switchSavePromise;
      expect(switchRes.clearedDirty).toBe(false);
      expect(itemBDirty).toBe(true);
      expect(authoritativeB.id).toBe(itemB.id);
      expect(authoritativeB.title).toBe("Initial Title B");
      expect(
        shouldClearDirtyFieldAfterSave(
          { itemId: itemB.id, sessionKey, editVersion: 1 },
          { itemId: itemA.id, sessionKey, editVersion: 1 },
        ),
      ).toBe(false);

      const drawerSrc = fs.readFileSync(
        path.join(RENDERER_ROOT, "components/workbench/inspiration-inspector-drawer.tsx"),
        "utf8",
      );
      expect(drawerSrc).toContain("titleEditVersionRef");
      expect(drawerSrc).toContain("notesEditVersionRef");
      expect(drawerSrc).toContain("runVersionedFieldCommit");
    } finally {
      await vault.close();
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it("24. [PR18-CR] preserves reverting field edits, serializes metadata toggles, flushes pending Taste edits, and guards pagination/refresh/motion races", () => {
    const baseMeta = InspirationMetaSchema.parse({
      id: "insp_revert_1",
      blobSha256: "a".repeat(64),
      mimeType: "image/png",
      ext: "png",
      sizeBytes: 128,
      title: "A",
      notes: "Initial Notes",
      captureSource: "manual",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const acknowledgedAfterPendingSave: InspirationMeta = {
      ...baseMeta,
      title: "B",
      notes: "Notes B",
    };
    expect(buildAcknowledgedFieldPatch("title", acknowledgedAfterPendingSave, "A")).toEqual({
      id: baseMeta.id,
      title: "A",
    });
    expect(buildAcknowledgedFieldPatch("title", acknowledgedAfterPendingSave, "B")).toBeNull();
    expect(
      buildAcknowledgedFieldPatch("notes", acknowledgedAfterPendingSave, "Initial Notes"),
    ).toEqual({ id: baseMeta.id, notes: "Initial Notes" });
    expect(
      buildAcknowledgedFieldPatch("notes", acknowledgedAfterPendingSave, "Notes B"),
    ).toBeNull();

    const drawerSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/workbench/inspiration-inspector-drawer.tsx"),
      "utf8",
    );
    expect(drawerSrc).toContain("metadataQueuesRef");
    expect(drawerSrc).toContain("enqueueMetadataMutation");
    expect(drawerSrc).toContain("titleCommitQueueRef");
    expect(drawerSrc).toContain("notesCommitQueueRef");
    expect(drawerSrc).toContain('enqueueMetadataMutation("dimensions"');
    expect(drawerSrc).toContain('enqueueMetadataMutation("boardSlugs"');
    expect(drawerSrc).toContain('enqueueMetadataMutation("tags"');

    const tasteWorkbenchSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/workbench/taste-workbench.tsx"),
      "utf8",
    );
    expect(tasteWorkbenchSrc).toContain("pendingDebounceRef");
    expect(tasteWorkbenchSrc).toContain("flushPendingDebounceRef.current();");
    expect(tasteWorkbenchSrc).toContain("superseded.resolve(false)");

    const appSrc = fs.readFileSync(path.join(RENDERER_ROOT, "App.tsx"), "utf8");
    expect(appSrc).toContain("galleryRevisionRef");
    expect(appSrc).toContain("staleRetryCount");
    expect(appSrc).toContain("recalibrateLoadedPrefixRef.current()");
    expect(appSrc).toContain("galleryRevisionRef.current !== requestRevision");
    expect(appSrc).toContain("loadMoreMotionInspirations");
    expect(appSrc).toContain("mediaKind: kind");
    expect(appSrc).toContain("motionCursorRef");
    expect(appSrc).toContain("inspirations.get(inspectorId)");
    expect(appSrc).toContain('classified.event.kind === "clip:deduped"');
    const extensionClipBlock = appSrc.slice(
      appSrc.indexOf('classified.category === "extension-clip"'),
      appSrc.indexOf('classified.category === "extension-status"'),
    );
    expect(extensionClipBlock).toContain('classified.event.kind === "clip:deduped"');
    expect(extensionClipBlock.indexOf('classified.event.kind === "clip:deduped"')).toBeLessThan(
      extensionClipBlock.indexOf("advancePaginationOffset"),
    );
  });

  it("26. [Stage 2C] App.tsx assembles Bower Next 4-view shell (vault default) with Explore/Lab, Studio 50/50, 3-column Vault and quota-state account pill", () => {
    const appSrc = fs.readFileSync(path.join(RENDERER_ROOT, "App.tsx"), "utf8");

    // 4-view shell replaces legacy single-column sidebar while keeping 7 guarded overlays
    expect(appSrc).toContain(
      'import { BowerNextShell, type BowerNextView } from "@/components/shell";',
    );
    expect(appSrc).toContain("<BowerNextShell");
    expect(appSrc).toContain('useState<BowerNextView>("vault")');
    expect(appSrc).toContain("<VaultView");
    expect(appSrc).toContain("<ExploreView onOpenEffect={handleOpenEffect}");
    expect(appSrc).toContain("<EffectLabView");
    expect(appSrc).toContain("<ComponentsGallery");
    expect(appSrc).toContain("<PublishComponentDrawer");
    expect(appSrc).not.toContain("<StudioSidebar");
    expect(appSrc).not.toContain("#sim");

    // Navigation closed loops: explore -> lab, vault -> studio 50/50, vault -> lab accent sync
    expect(appSrc).toContain("handleOpenEffect");
    expect(appSrc).toContain("initialReferenceInspiration={studioReference}");
    expect(appSrc).toContain("onQuickSetAccent={handleQuickSetCardAccent}");
    expect(appSrc).toContain("onSyncToLab={handleVaultSyncToLab}");
    expect(appSrc).toContain("buildVaultStudioHandoff");
    expect(appSrc).toContain("buildVaultAccentSyncPayload");
    expect(appSrc).toContain("onAccountClick={() => {");
    expect(appSrc).toContain("createRendererSupabaseClient");
    expect(appSrc).toContain("onOpenExtensionGuide={() => setPairingModalOpen(true)}");
    expect(appSrc).toContain("松开以收集到本机");

    // Real Supabase auth/quota replaces mock localStorage quota counters
    expect(appSrc).toContain("getQuotaBalanceCopy(quotaState.mode, quotaState.quota)");
    expect(appSrc).toContain("createRendererSupabaseClient");
    expect(appSrc).toContain("handleCopyRequest");
    expect(appSrc).toContain("submitCommunityEffect");
    expect(appSrc).toContain("AuthDialog");
    expect(appSrc).not.toContain("createQuotaMachine");
    expect(appSrc).not.toContain("window.localStorage");

    // 1280x800 full-stage composition: all 4 views rendered inside h-full stage with sticky lab dock
    expect(appSrc).toContain('className="h-full"');
    const effectLabSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/lab/EffectLabView.tsx"),
      "utf8",
    );
    expect(effectLabSrc).toContain('data-testid="effect-lab-dock"');
    expect(effectLabSrc).toContain("sticky bottom-0");
    expect(effectLabSrc).toContain("复制带参 AI Prompt");
    expect(effectLabSrc).toContain("复制带参 React");

    // Vault three-column & 8-dim Taste DNA live under components/vault
    const vaultFiles = fs.readdirSync(path.join(RENDERER_ROOT, "components/vault"));
    expect(vaultFiles).toEqual(
      expect.arrayContaining([
        "VaultView.tsx",
        "VaultSidebar.tsx",
        "VaultInspector.tsx",
        "TasteDnaPanel.tsx",
      ]),
    );
    const vaultSidebarSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/vault/VaultSidebar.tsx"),
      "utf8",
    );
    expect(vaultSidebarSrc).toContain("data-vault-sidebar");
    const vaultViewSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/vault/VaultView.tsx"),
      "utf8",
    );
    expect(vaultViewSrc).toContain("vault-drop-overlay");
    expect((appSrc.match(/<PanelErrorBoundary\b/g) ?? []).length).toBe(7);
  });
});
