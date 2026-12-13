import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  type BoardEntity,
  type BowerDeepLink,
  createMockBowerHostBridge,
  deriveTasteTokens,
  RADIUS_TABLE,
  renderTasteCssVariables,
  type VaultEvent,
} from "@bower/shared";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  CopyPromptButton,
  copyPayloadToClipboard,
  formatPromptForVariant,
} from "@/components/smoothui/copy-prompt-button";
import { openQuickLookExternalUrl, QuickLookModal } from "@/components/smoothui/quick-look-modal";
import { PairingCardModal } from "@/components/workbench/pairing-card-modal";
import { ContrastGuardBadge, RADIUS_OPTIONS } from "@/components/workbench/taste-workbench";
import {
  resolveImportTarget,
  STARTER_DEMO_BOARD_SLUG,
  shouldIgnoreGlobalPasteEvent,
} from "@/lib/capture-routing";
import {
  attachDeepLinkLifecycle,
  requestAndCopyPairingCode,
  resolveDeepLinkNavigation,
} from "@/lib/deep-link-controller";
import {
  buildTasteExportPayload,
  cleanDesignMdForExport,
  commitTasteSaveWithRollback,
  formatTasteSaveError,
  summarizeContrastAudit,
} from "@/lib/taste-helpers";
import { classifyVaultEvent } from "@/lib/vault-events";

const RENDERER_ROOT = path.resolve(import.meta.dirname, "..");
const STARTER_DEMO_DIR = path.resolve(import.meta.dirname, "../../../resources/starter-demo");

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
      toastMessage: "已存入 Inbox（演练板为示范模板）",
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
    expect(badgeFailHtml).toContain("amber-500");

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
});
