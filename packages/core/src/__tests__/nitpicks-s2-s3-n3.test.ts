import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  BowerError,
  DESIGN_MD_DERIVED_END,
  DESIGN_MD_DERIVED_START,
  type DesignTokensDtcgInput,
} from "@bower/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  renderTasteDesignMd,
  SqliteIndexManager,
  type VaultManager,
  withWindowsFsRetry,
  writeFileAtomic,
} from "../index.js";
import {
  cleanupTestEnvironment,
  createSamplePng,
  createTempWorkspace,
  openTestVault,
} from "./test-fixtures.js";

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupTestEnvironment();
});

function makeBaseTokens(overrides: Partial<DesignTokensDtcgInput> = {}): DesignTokensDtcgInput {
  return {
    spacingScale: "balanced",
    radiusScale: "restrained",
    elevationScale: "glass",
    neutralWarmth: "neutral",
    ...overrides,
  };
}

describe("[N3] atomic-fs retry error preservation and failed temp cleanup", () => {
  it("withWindowsFsRetry preserves and rethrows the real final errno error", async () => {
    let attempts = 0;
    const realErr = Object.assign(new Error("EBUSY: real file lock error"), { code: "EBUSY" });

    await expect(
      withWindowsFsRetry(async () => {
        attempts += 1;
        throw realErr;
      }),
    ).rejects.toBe(realErr);

    expect(attempts).toBe(6);
  });

  it("writeFileAtomic retries temp unlink via removeFileIfExists and preserves primary rename error if cleanup fails", async () => {
    const workspace = await createTempWorkspace();
    await fsp.mkdir(workspace.root, { recursive: true });
    const target = path.join(workspace.root, "atomic-target.json");

    const renameErr = Object.assign(new Error("ENOSPC: primary rename failure"), {
      code: "ENOSPC",
    });
    const unlinkErr = Object.assign(new Error("EACCES: locked temp cleanup"), {
      code: "EACCES",
    });

    vi.spyOn(fsp, "rename").mockRejectedValue(renameErr);
    const unlinkSpy = vi.spyOn(fsp, "unlink").mockRejectedValue(unlinkErr);

    let caught: unknown;
    try {
      await writeFileAtomic(target, '{"ok":true}');
    } catch (err) {
      caught = err;
    }

    expect(caught).toMatchObject({
      code: "ATOMIC_WRITE_FAILED",
    });
    expect((caught as { details?: { cause?: string } }).details?.cause).toContain(
      "primary rename failure",
    );
    expect(unlinkSpy).toHaveBeenCalledTimes(6);
    expect(fs.existsSync(target)).toBe(false);
  });
});

describe("[S3] DESIGN.md lower-section byte-exact preservation", () => {
  it("preserves CRLF, trailing line spaces, and trailing blank lines byte-for-byte after DESIGN_MD_DERIVED_END", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "S3 Taste Vault" });

    const rawUserNotes = [
      "## Personal Do",
      "",
      "- Keep card padding at 16px   ",
      "- Preserve hairline 1px contrast",
      "",
      "## Custom Notes",
      "",
      "Trailing spaces preserved on this line.    ",
      "",
      "",
    ].join("\r\n");

    const v1 = await vault.upsertTaste({
      slug: "s3-taste",
      name: "S3 Taste",
      tokens: makeBaseTokens({ spacingScale: "balanced", radiusScale: "restrained" }),
      customNotes: rawUserNotes,
    });

    const v1MarkerIdx = v1.designMd.indexOf(DESIGN_MD_DERIVED_END);
    expect(v1MarkerIdx).toBeGreaterThan(-1);
    const v1TailBytes = Buffer.from(
      v1.designMd.slice(v1MarkerIdx + DESIGN_MD_DERIVED_END.length),
      "utf8",
    );

    // Token-only update (no customNotes override): tail bytes after marker must be byte-for-byte equal.
    const v2 = await vault.upsertTaste({
      slug: "s3-taste",
      name: "S3 Taste Pro",
      tokens: makeBaseTokens({
        spacingScale: "airy",
        radiusScale: "rounded",
        elevationScale: "elevated",
        neutralWarmth: "warm",
        minContrastRatio: 7,
      }),
    });

    const v2MarkerIdx = v2.designMd.indexOf(DESIGN_MD_DERIVED_END);
    expect(v2MarkerIdx).toBeGreaterThan(-1);
    const v2TailBytes = Buffer.from(
      v2.designMd.slice(v2MarkerIdx + DESIGN_MD_DERIVED_END.length),
      "utf8",
    );

    expect(v2TailBytes.equals(v1TailBytes)).toBe(true);
    expect(v2.designMd.startsWith(DESIGN_MD_DERIVED_START)).toBe(true);
    expect(v2.designMd).toContain("- **Spacing Scale**: `airy`");

    // Verify pure helper preserves an arbitrary suffix directly too
    const arbitrarySuffix = `${DESIGN_MD_DERIVED_END}\r\nLine with trailing spaces   \r\n\r\n`;
    const rendered = renderTasteDesignMd(
      v2.manifest,
      v2.tokens,
      `${DESIGN_MD_DERIVED_START}\n# X\n${arbitrarySuffix}`,
    );
    const renderedIdx = rendered.indexOf(DESIGN_MD_DERIVED_END);
    expect(rendered.slice(renderedIdx)).toBe(arbitrarySuffix);

    // [B-N1] New personal Taste created without customNotes writes zero placeholder text
    const cleanNew = await vault.upsertTaste({
      slug: "clean-personal-taste",
      name: "Clean Personal Taste",
      tokens: makeBaseTokens(),
    });
    expect(cleanNew.designMd.endsWith(`${DESIGN_MD_DERIVED_END}\n`)).toBe(true);
    expect(cleanNew.designMd).not.toContain("Add manual usage rules and anti-patterns below.");
    expect(cleanNew.designMd).not.toContain("## Custom Design Notes");

    // [A-N3] Adversarial marker strings & newlines in name/summary are stripped so repeated upserts never bloat DESIGN.md
    const adversarialName = `Injected\r\n${DESIGN_MD_DERIVED_END}\n# Fake`;
    const adversarialSummary = `Summary\n${DESIGN_MD_DERIVED_START}\r\n<!-- bower:derived:end -->\nTail`;
    const inj1 = await vault.upsertTaste({
      slug: "injection-guard-taste",
      name: adversarialName,
      summary: adversarialSummary,
      tokens: makeBaseTokens(),
      customNotes: "## Personal Do\n\n- Keep one rule\n",
    });
    const inj2 = await vault.upsertTaste({
      slug: "injection-guard-taste",
      name: adversarialName,
      summary: adversarialSummary,
      tokens: makeBaseTokens({ spacingScale: "airy" }),
    });
    const inj3 = await vault.upsertTaste({
      slug: "injection-guard-taste",
      name: adversarialName,
      summary: adversarialSummary,
      tokens: makeBaseTokens({ spacingScale: "compact" }),
    });
    expect(inj3.designMd.split(DESIGN_MD_DERIVED_END)).toHaveLength(2);
    expect(inj3.designMd.split(DESIGN_MD_DERIVED_START)).toHaveLength(2);
    expect(inj3.designMd.slice(inj3.designMd.indexOf(DESIGN_MD_DERIVED_END))).toBe(
      inj1.designMd.slice(inj1.designMd.indexOf(DESIGN_MD_DERIVED_END)),
    );
    expect(inj2.designMd.length).toBeGreaterThan(0);
    expect(Math.abs(inj3.designMd.length - inj2.designMd.length)).toBeLessThan(20);
  });
});

describe("[S2] unified SQLite upsertEntityRecord / deleteEntityRecord full-field parity", () => {
  it("produces identical index, FTS5, and color results across single-file sync, incremental reconcile, and full rebuild", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "S2 Parity Vault" });

    const png = await createSamplePng({ width: 300, height: 220, rgb: [24, 128, 232] });
    const imported = await vault.importImage({
      bytesBase64: png.toString("base64"),
      fileName: "parity.png",
      title: "Parity Sample",
      dimensions: ["color", "layout"],
      tags: ["grid"],
    });
    const uid = imported.inspiration.instanceUid;
    if (!uid) throw new Error("Expected instanceUid");

    const session = vault.getSessionRef();
    const updated = await vault.applyInspirationAiAnalysis({
      session,
      inspirationId: imported.inspiration.id,
      expectedInstanceUid: uid,
      aiAnalysis: {
        summary: "Cobalt focal canvas with structured editorial spacing",
        suggestedTags: ["cobalt-focal"],
        suggestedDimensions: ["component"],
        notes: "Strong visual hierarchy",
        provider: "gemini",
        model: "gemini-2.5-flash",
        analyzedAt: "2026-12-14T00:00:00.000Z",
      },
      mergeSuggestedTags: true,
      mergeSuggestedDimensions: true,
    });

    const checkQueries = (mgr: VaultManager | SqliteIndexManager) => {
      const byDim = mgr.listInspirations({ dimension: "component" });
      expect(byDim.map((i) => i.id)).toEqual([updated.id]);

      const byFtsSummary = mgr.searchInspirations({ query: "Cobalt" });
      expect(byFtsSummary.map((i) => i.id)).toEqual([updated.id]);

      const byFtsDim = mgr.searchInspirations({ query: "component" });
      expect(byFtsDim.map((i) => i.id)).toEqual([updated.id]);

      const byColor = mgr.filterInspirationsByColor({
        targetOklch: updated.paletteOklch[0] ?? "oklch(0.55 0.2 255)",
        maxDistance: 0.1,
      });
      expect(byColor.map((c) => c.inspiration.id)).toEqual([updated.id]);
    };

    // 1. Single-file sync state
    checkQueries(vault);

    // 2. Full rebuild state
    await vault.rebuildIndex();
    checkQueries(vault);

    // 3. Incremental reconcileFromVault after wiping index and reopening
    const cacheDir = vault.getStatus().cacheDir;
    if (!cacheDir) throw new Error("Expected cacheDir");
    vault.close();

    const index = new SqliteIndexManager(workspace.vaultDir, cacheDir);
    index.open();
    await index.reconcileFromVault();
    checkQueries(index);
    index.close();
  });

  it("[SPEC-R3-1] beforeRenameAttempt runs before every rename attempt, aborts without retrying on throw, and never runs after rename succeeds", async () => {
    const workspace = await createTempWorkspace();
    await fsp.mkdir(workspace.root, { recursive: true });
    const target = path.join(workspace.root, "retry-attempt.json");
    const realRename = fsp.rename.bind(fsp);

    // Case 1: EBUSY on 1st rename -> beforeRenameAttempt runs twice (initial + retry), zero calls post-rename
    let renameCalls = 0;
    let attemptHookCalls = 0;
    const renameSpy = vi.spyOn(fsp, "rename").mockImplementation(async (src, dest) => {
      if (String(dest) === path.resolve(target)) {
        renameCalls += 1;
        if (renameCalls === 1) {
          throw Object.assign(new Error("EBUSY: temp file busy"), { code: "EBUSY" });
        }
      }
      return realRename(src, dest);
    });

    await writeFileAtomic(target, '{"ok":1}', {
      beforeRenameAttempt: () => {
        attemptHookCalls += 1;
      },
    });
    renameSpy.mockRestore();
    expect(renameCalls).toBe(2);
    expect(attemptHookCalls).toBe(2);
    expect(await fsp.readFile(target, "utf8")).toBe('{"ok":1}');

    // Case 2: throw on 2nd attempt's beforeRenameAttempt -> aborts immediately without 2nd rename & cleans .tmp
    const abortTarget = path.join(workspace.root, "retry-abort.json");
    let abortRenameCalls = 0;
    let abortAttemptHookCalls = 0;
    const abortSpy = vi.spyOn(fsp, "rename").mockImplementation(async (src, dest) => {
      if (String(dest) === path.resolve(abortTarget)) {
        abortRenameCalls += 1;
        if (abortRenameCalls === 1) {
          throw Object.assign(new Error("EBUSY: transient lock"), { code: "EBUSY" });
        }
      }
      return realRename(src, dest);
    });

    await expect(
      writeFileAtomic(abortTarget, '{"should":"abort"}', {
        beforeRenameAttempt: () => {
          abortAttemptHookCalls += 1;
          if (abortAttemptHookCalls === 2) {
            throw new BowerError("BRIDGE_AUTH_FAILED", "Revoked during retry");
          }
        },
      }),
    ).rejects.toMatchObject({ code: "BRIDGE_AUTH_FAILED" });
    abortSpy.mockRestore();

    expect(abortRenameCalls).toBe(1);
    expect(abortAttemptHookCalls).toBe(2);
    expect(fs.existsSync(abortTarget)).toBe(false);
    expect(
      (await fsp.readdir(workspace.root)).filter((f) => f.includes("retry-abort.json.tmp.")),
    ).toEqual([]);
  });
});
