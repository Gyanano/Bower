import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  BowerError,
  ClipReceiptSchema,
  DESIGN_MD_DERIVED_END,
  type DesignTokensDtcgInput,
  deriveTasteTokens,
  ImportImageInputSchema,
  InspirationMetaSchema,
  TasteManifestSchema,
  type VaultEvent,
  type VaultManifest,
} from "@bower/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeSha256,
  DEFAULT_PERSONAL_TASTE_NAME,
  DEFAULT_PERSONAL_TASTE_SLUG,
  EncryptedFileSecretStore,
  resolveCanonicalPath,
  SqliteIndexManager,
  STARTER_DEMO_BOARD_SLUG,
  STARTER_DEMO_COMPONENT_SLUGS,
  STARTER_DEMO_INSPIRATION_IDS,
  STARTER_DEMO_TASTE_SLUG,
  VaultManager,
} from "../index.js";
import {
  cleanupTestEnvironment,
  createSamplePng,
  createTempWorkspace,
  createTestCipher,
  openTestVault,
  readJson,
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

describe("[B3] instanceUid, optimistic version locks, legacy backfill, and demo AI readonly", () => {
  it("blocks stale AI updates after same-slug delete+recreate via fresh instanceUid and enforces session/version/demo checks", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "B3 Vault" });

    const created = await vault.upsertTaste({
      slug: "editorial-taste",
      name: "Editorial Taste",
      tokens: makeBaseTokens(),
    });
    const firstUid = created.manifest.instanceUid;
    expect(firstUid).toBeTruthy();
    if (!firstUid) throw new Error("Expected instanceUid on created taste");

    const session = vault.getSessionRef();

    // Delete and recreate with the exact same slug -> fresh instanceUid
    await vault.deleteTaste("editorial-taste");
    const recreated = await vault.upsertTaste({
      slug: "editorial-taste",
      name: "Editorial Taste Recreated",
      tokens: makeBaseTokens(),
    });
    expect(recreated.manifest.instanceUid).toBeTruthy();
    expect(recreated.manifest.instanceUid).not.toBe(firstUid);
    expect(recreated.manifest.version).toBe(1);

    // Stale instanceUid from pre-delete entity must fail even with matching session & version=1
    await expect(
      vault.applyTasteAiProposal({
        session,
        slug: "editorial-taste",
        expectedInstanceUid: firstUid,
        expectedVersion: 1,
        patch: {
          summary: "Stale write",
          tokens: makeBaseTokens({ spacingScale: "airy" }),
        },
      }),
    ).rejects.toMatchObject({ code: "ENTITY_INSTANCE_MISMATCH" });

    // Valid apply bumps version to 2
    const currentUid = recreated.manifest.instanceUid;
    if (!currentUid) throw new Error("Expected current instanceUid");
    const applied = await vault.applyTasteAiProposal({
      session,
      slug: "editorial-taste",
      expectedInstanceUid: currentUid,
      expectedVersion: 1,
      patch: {
        summary: "Updated by AI",
        tokens: makeBaseTokens({ spacingScale: "airy" }),
        personalDo: ["Use airy card gaps"],
        personalDont: ["Avoid flat borders"],
      },
    });
    expect(applied.manifest.version).toBe(2);
    expect(applied.designMd).toContain("Use airy card gaps");

    // Version 1 replay fails with VERSION_CONFLICT
    await expect(
      vault.applyTasteAiProposal({
        session,
        slug: "editorial-taste",
        expectedInstanceUid: currentUid,
        expectedVersion: 1,
        patch: {
          summary: "Conflicting version",
          tokens: makeBaseTokens(),
        },
      }),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });

    // Stale vault session fails with VAULT_TARGET_MISMATCH
    await expect(
      vault.applyTasteAiProposal({
        session: { ...session, vaultEpoch: session.vaultEpoch + 1 },
        slug: "editorial-taste",
        expectedInstanceUid: currentUid,
        expectedVersion: 2,
        patch: {
          summary: "Wrong epoch",
          tokens: makeBaseTokens(),
        },
      }),
    ).rejects.toMatchObject({ code: "VAULT_TARGET_MISMATCH" });

    // Demo assets are readonly for AI
    const demoTaste = await vault.upsertTaste({
      slug: "demo-readonly-taste",
      name: "Demo Taste",
      isDemo: true,
      tokens: makeBaseTokens(),
    });
    await expect(
      vault.applyTasteAiProposal({
        session,
        slug: "demo-readonly-taste",
        expectedInstanceUid: demoTaste.manifest.instanceUid ?? crypto.randomUUID(),
        expectedVersion: 1,
        patch: { summary: "Should fail", tokens: makeBaseTokens() },
      }),
    ).rejects.toMatchObject({ code: "DEMO_ASSET_READONLY_FOR_AI" });
  });

  it("backfills Phase 0 legacy records missing instanceUid before AI snapshot and never matches undefined === undefined", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "Legacy Backfill Vault" });

    const taste = await vault.upsertTaste({
      slug: "legacy-taste",
      name: "Legacy Taste",
      tokens: makeBaseTokens(),
    });
    // Strip instanceUid on disk to simulate a Phase 0 vault record
    const manifestPath = path.join(workspace.vaultDir, "tastes", "legacy-taste", "manifest.json");
    const legacyManifest = { ...taste.manifest };
    delete legacyManifest.instanceUid;
    await fsp.writeFile(manifestPath, `${JSON.stringify(legacyManifest, null, 2)}\n`, "utf8");

    const session = vault.getSessionRef();
    await expect(
      vault.applyTasteAiProposal({
        session,
        slug: "legacy-taste",
        expectedInstanceUid: crypto.randomUUID(),
        expectedVersion: 1,
        patch: { summary: "Cannot match undefined", tokens: makeBaseTokens() },
      }),
    ).rejects.toMatchObject({ code: "ENTITY_INSTANCE_MISMATCH" });

    const backfilled = await vault.ensureEntityInstanceUid("taste", "legacy-taste", {
      rejectDemoForAi: true,
    });
    expect(backfilled.backfilled).toBe(true);
    expect(backfilled.entity.manifest.instanceUid).toBeTruthy();

    const diskManifest = TasteManifestSchema.parse(await readJson(manifestPath));
    expect(diskManifest.instanceUid).toBe(backfilled.entity.manifest.instanceUid);

    // Also test legacy inspiration backfill & demo readonly rejection
    const demoPng = await createSamplePng({ width: 120, height: 90, rgb: [120, 40, 200] });
    const legacyInsp = await vault.importImage({
      bytesBase64: demoPng.toString("base64"),
      title: "Legacy Insp",
    });
    const legacyInspPath = path.join(
      workspace.vaultDir,
      "inspirations",
      "meta",
      `${legacyInsp.inspiration.id}.json`,
    );
    const strippedInsp = { ...legacyInsp.inspiration };
    delete strippedInsp.instanceUid;
    await fsp.writeFile(legacyInspPath, `${JSON.stringify(strippedInsp, null, 2)}\n`, "utf8");

    const backfilledInsp = await vault.ensureEntityInstanceUid(
      "inspiration",
      legacyInsp.inspiration.id,
      { rejectDemoForAi: true },
    );
    expect(backfilledInsp.backfilled).toBe(true);
    expect(backfilledInsp.entity.instanceUid).toBeTruthy();

    const demoInsp = await vault.importImage({
      bytesBase64: demoPng.toString("base64"),
      title: "Demo Insp",
      isDemo: true,
      captureSource: "demo",
    });
    await expect(
      vault.ensureEntityInstanceUid("inspiration", demoInsp.inspiration.id, {
        rejectDemoForAi: true,
      }),
    ).rejects.toMatchObject({ code: "DEMO_ASSET_READONLY_FOR_AI" });
  });
});

describe("[B4] pre-write dirty state stop-write, in-process self-healing, and concurrent extension clip replay", () => {
  it("blocks writes with VAULT_RECOVERY_REQUIRED while receipt write fault persists, then heals and deduplicates concurrent replays without restarting", async () => {
    const workspace = await createTempWorkspace();
    let failReceiptWrite = false;
    const events: VaultEvent[] = [];

    const vault = new VaultManager({
      cacheRootOverride: workspace.cacheRoot,
      testHooks: {
        beforeClipReceiptWrite: () => {
          if (failReceiptWrite) {
            throw new BowerError("ATOMIC_WRITE_FAILED", "Injected clip receipt disk fault");
          }
        },
      },
    });
    vault.onVaultEvent((ev) => events.push(ev));

    await vault.open(workspace.vaultDir, { name: "B4 Recovery Vault", createIfMissing: true });
    const png1 = new Uint8Array(
      await createSamplePng({ width: 240, height: 180, rgb: [30, 120, 220] }),
    );
    const sha1 = computeSha256(png1);

    // 1. Fail receipt write mid-operation (meta written, receipt missing -> ctx.needsReconcile = true)
    failReceiptWrite = true;
    events.length = 0;
    await expect(
      vault.importExtensionClip({
        clientClipId: "clip_b4_01",
        bytes: png1,
        expectedSha256: sha1,
        title: "Clip B4 One",
      }),
    ).rejects.toMatchObject({ code: "ATOMIC_WRITE_FAILED" });
    expect(events).toEqual([]);

    // 2. Subsequent write while fault persists is rejected with VAULT_RECOVERY_REQUIRED (stop-write)
    await expect(
      vault.upsertBoard({ slug: "blocked-board", name: "Blocked Board" }),
    ).rejects.toMatchObject({ code: "VAULT_RECOVERY_REQUIRED" });
    expect(fs.existsSync(path.join(workspace.vaultDir, "boards", "blocked-board.json"))).toBe(
      false,
    );
    expect(events).toEqual([]);

    // 3. Clear fault in-process (NO restart!) and launch concurrent replay + board write
    failReceiptWrite = false;
    const [replayA, replayB, boardRes] = await Promise.all([
      vault.importExtensionClip({
        clientClipId: "clip_b4_01",
        bytes: png1,
        expectedSha256: sha1,
        title: "Clip B4 One",
      }),
      vault.importExtensionClip({
        clientClipId: "clip_b4_01",
        bytes: png1,
        expectedSha256: sha1,
        title: "Clip B4 One",
      }),
      vault.upsertBoard({ slug: "recovered-board", name: "Recovered Board" }),
    ]);

    expect(boardRes.slug).toBe("recovered-board");
    expect(replayA.idempotentHit).toBe(true);
    expect(replayB.idempotentHit).toBe(true);
    expect(replayA.inspirationId).toBe(replayB.inspirationId);
    expect(vault.listInspirations({ includeDemo: true })).toHaveLength(1);

    // Backfilled receipt exists on disk and reconciler emitted vault:reconciled exactly once
    const receiptPath = path.join(
      workspace.vaultDir,
      "inspirations",
      "clip-receipts",
      "clip_b4_01.json",
    );
    expect(fs.existsSync(receiptPath)).toBe(true);
    const receipt = ClipReceiptSchema.parse(await readJson(receiptPath));
    expect(receipt.inspirationId).toBe(replayA.inspirationId);
    expect(events.filter((e) => e.type === "vault:reconciled")).toHaveLength(1);

    // 4. Reusing same clientClipId with different image bytes throws IDEMPOTENCY_KEY_CONFLICT
    const png2 = new Uint8Array(
      await createSamplePng({ width: 200, height: 140, rgb: [220, 60, 40] }),
    );
    await expect(
      vault.importExtensionClip({
        clientClipId: "clip_b4_01",
        bytes: png2,
        title: "Conflicting Payload",
      }),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_CONFLICT" });

    // 5. Demo & archived inspirations are NOT treated as live personal dedup matches
    const demoPng = new Uint8Array(
      await createSamplePng({ width: 200, height: 150, rgb: [80, 190, 90] }),
    );
    await vault.importImage({
      bytesBase64: Buffer.from(demoPng).toString("base64"),
      title: "Demo Matching Hash",
      isDemo: true,
      captureSource: "demo",
    });
    const personalFromDemoBytes = await vault.importExtensionClip({
      clientClipId: "clip_against_demo",
      bytes: demoPng,
      title: "Personal Copy",
    });
    expect(personalFromDemoBytes.receipt.outcome).toBe("created");
    expect(personalFromDemoBytes.inspiration?.isDemo).toBe(false);

    // Archive it, then clip with a new clientClipId -> must NOT dedup against archived item
    await vault.updateInspiration({
      id: personalFromDemoBytes.inspirationId,
      status: "archived",
    });
    const afterArchived = await vault.importExtensionClip({
      clientClipId: "clip_against_archived",
      bytes: demoPng,
      title: "Live Again",
    });
    expect(afterArchived.receipt.outcome).toBe("created");
    expect(afterArchived.inspirationId).not.toBe(personalFromDemoBytes.inspirationId);

    // While live, a third new clientClipId with same bytes hits deduped_existing
    const dedupedLive = await vault.importExtensionClip({
      clientClipId: "clip_live_dedup",
      bytes: demoPng,
      title: "Should Dedup",
    });
    expect(dedupedLive.receipt.outcome).toBe("deduped_existing");
    expect(dedupedLive.inspirationId).toBe(afterArchived.inspirationId);

    // [A-N2] Delete the clipped inspiration, then replay same clientClipId -> returns idempotentHit
    // with inspiration: null without throwing INSPIRATION_NOT_FOUND or resurrecting the deleted item.
    await vault.deleteInspiration({ id: afterArchived.inspirationId });
    expect(await vault.getInspiration(afterArchived.inspirationId)).toBeNull();
    const replayedAfterDelete = await vault.importExtensionClip({
      clientClipId: "clip_against_archived",
      bytes: demoPng,
      title: "Live Again",
    });
    expect(replayedAfterDelete.idempotentHit).toBe(true);
    expect(replayedAfterDelete.alreadyExists).toBe(false);
    expect(replayedAfterDelete.outcome).toBe("created");
    expect(replayedAfterDelete.inspirationId).toBe(afterArchived.inspirationId);
    expect(replayedAfterDelete.inspiration).toBeNull();
    expect(replayedAfterDelete.contentSha256).toBe(computeSha256(demoPng));
    expect(replayedAfterDelete.targetVaultInstanceKey).toBe(vault.getSessionRef().vaultInstanceKey);
    expect(await vault.getInspiration(afterArchived.inspirationId)).toBeNull();

    // [A-N1] importImage rejects clientClipId injection
    expect(
      ImportImageInputSchema.safeParse({
        bytesBase64: Buffer.from(demoPng).toString("base64"),
        clientClipId: "clip_bypass_import",
      }).success,
    ).toBe(false);
    await expect(
      vault.importImage({
        bytesBase64: Buffer.from(demoPng).toString("base64"),
        clientClipId: "clip_bypass_import",
      } as never),
    ).rejects.toThrow();

    vault.close();
  });

  it("throws VAULT_CONFLICT_DETECTED and preserves originals when two meta files claim the same clientClipId", async () => {
    const workspace = await createTempWorkspace();
    let failReceipt = true;
    const vault = new VaultManager({
      cacheRootOverride: workspace.cacheRoot,
      testHooks: {
        beforeClipReceiptWrite: () => {
          if (failReceipt) {
            throw new BowerError("ATOMIC_WRITE_FAILED", "Injected receipt fault");
          }
        },
      },
    });
    await vault.open(workspace.vaultDir, { name: "Clip Conflict Vault", createIfMissing: true });

    const png = new Uint8Array(
      await createSamplePng({ width: 180, height: 140, rgb: [14, 98, 212] }),
    );
    await expect(
      vault.importExtensionClip({
        clientClipId: "clip_shared_conflict",
        bytes: png,
        title: "Original Clip",
      }),
    ).rejects.toMatchObject({ code: "ATOMIC_WRITE_FAILED" });

    // Simulate a second meta file synced from another device claiming the exact same clientClipId
    const metaDir = path.join(workspace.vaultDir, "inspirations", "meta");
    const files = await fsp.readdir(metaDir);
    const firstFile = files[0];
    if (!firstFile) throw new Error("Expected first meta file");
    const firstPath = path.join(metaDir, firstFile);
    const firstMeta = InspirationMetaSchema.parse(await readJson(firstPath));
    const conflictPath = path.join(metaDir, "insp_conflict_copy.json");
    await fsp.writeFile(
      conflictPath,
      `${JSON.stringify({ ...firstMeta, id: "insp_conflict_copy", title: "Conflict Copy" }, null, 2)}\n`,
      "utf8",
    );

    const firstBytes = await fsp.readFile(firstPath);
    const conflictBytes = await fsp.readFile(conflictPath);

    failReceipt = false;
    await expect(
      vault.upsertBoard({ slug: "conflict-blocked", name: "Blocked" }),
    ).rejects.toMatchObject({ code: "VAULT_CONFLICT_DETECTED" });

    expect((await fsp.readFile(firstPath)).equals(firstBytes)).toBe(true);
    expect((await fsp.readFile(conflictPath)).equals(conflictBytes)).toBe(true);
    vault.close();
  });

  it("[SPEC-B4a] keeps needsReconcile stop-write across direct reopen and vault A->B->A switches while fault persists, blocking delete and GC until healed", async () => {
    const workspaceA = await createTempWorkspace();
    const workspaceB = await createTempWorkspace();
    let failReceipt = true;
    const events: VaultEvent[] = [];

    const vault = new VaultManager({
      cacheRootOverride: workspaceA.cacheRoot,
      testHooks: {
        beforeClipReceiptWrite: () => {
          if (failReceipt) {
            throw new BowerError("ATOMIC_WRITE_FAILED", "Persistent disk fault on receipt write");
          }
        },
      },
    });
    vault.onVaultEvent((ev) => events.push(ev));

    try {
      await vault.open(workspaceA.vaultDir, { name: "Vault A Dirty", createIfMissing: true });
      const png = new Uint8Array(
        await createSamplePng({ width: 160, height: 120, rgb: [45, 130, 210] }),
      );
      const sha = computeSha256(png);

      await expect(
        vault.importExtensionClip({
          clientClipId: "clip_b4a_persist",
          bytes: png,
          expectedSha256: sha,
          title: "Dirty Before Reopen",
        }),
      ).rejects.toMatchObject({ code: "ATOMIC_WRITE_FAILED" });

      const metaDir = path.join(workspaceA.vaultDir, "inspirations", "meta");
      const metaFilesOnDisk = (await fsp.readdir(metaDir)).filter((f) => f.endsWith(".json"));
      expect(metaFilesOnDisk).toHaveLength(1);
      const firstMetaFile = metaFilesOnDisk[0];
      if (!firstMetaFile) throw new Error("Expected meta written before receipt failure");
      const orphanedInspId = firstMetaFile.replace(/\.json$/, "");
      const blobPath = vault.resolveBlobFile(sha).absPath;
      expect(fs.existsSync(blobPath)).toBe(true);

      // 1. Direct same-process reopen of Vault A while receipt fault persists MUST stay dirty
      await vault.open(workspaceA.vaultDir, { createIfMissing: false });
      await expect(vault.deleteInspiration({ id: orphanedInspId })).rejects.toMatchObject({
        code: "VAULT_RECOVERY_REQUIRED",
      });
      await expect(vault.collectGarbage()).rejects.toMatchObject({
        code: "VAULT_RECOVERY_REQUIRED",
      });
      expect(fs.existsSync(blobPath)).toBe(true);

      // 2. Switch Vault A -> Vault B -> Vault A while receipt fault still persists
      await vault.open(workspaceB.vaultDir, { name: "Vault B Healthy", createIfMissing: true });
      await vault.open(workspaceA.vaultDir, { createIfMissing: false });
      await expect(vault.deleteInspiration({ id: orphanedInspId })).rejects.toMatchObject({
        code: "VAULT_RECOVERY_REQUIRED",
      });
      await expect(vault.collectGarbage()).rejects.toMatchObject({
        code: "VAULT_RECOVERY_REQUIRED",
      });
      expect(fs.existsSync(blobPath)).toBe(true);
      expect((await fsp.readdir(metaDir)).filter((f) => f.endsWith(".json"))).toHaveLength(1);

      // 3. Clear fault -> replay same clientClipId heals receipt and matches the original record
      failReceipt = false;
      events.length = 0;
      const healed = await vault.importExtensionClip({
        clientClipId: "clip_b4a_persist",
        bytes: png,
        expectedSha256: sha,
        title: "Dirty Before Reopen",
      });
      expect(healed.idempotentHit).toBe(true);
      expect(healed.inspirationId).toBe(orphanedInspId);
      expect(vault.listInspirations({ includeDemo: true })).toHaveLength(1);
      expect(events.filter((ev) => ev.type === "vault:reconciled")).toHaveLength(1);
      expect(
        fs.existsSync(
          path.join(workspaceA.vaultDir, "inspirations", "clip-receipts", "clip_b4a_persist.json"),
        ),
      ).toBe(true);
    } finally {
      vault.close();
    }
  });
});

describe("[STD-B2] Cross-vault upsertTaste session boundary when Phase 0 taste lacks instanceUid", () => {
  it("rejects upsertTaste carrying Vault A session against Vault B sharing identical slug and version", async () => {
    const workspaceA = await createTempWorkspace();
    const workspaceB = await createTempWorkspace();
    const vault = new VaultManager({ cacheRootOverride: workspaceA.cacheRoot });

    try {
      await vault.open(workspaceA.vaultDir, { name: "Vault A", createIfMissing: true });
      const tasteA = await vault.upsertTaste({
        slug: "my-taste",
        name: "Vault A Legacy Taste",
        tokens: makeBaseTokens(),
      });
      // Strip instanceUid on disk to emulate legacy Phase 0 Vault A taste
      const manifestAPath = path.join(workspaceA.vaultDir, "tastes", "my-taste", "manifest.json");
      const rawA = { ...tasteA.manifest };
      delete rawA.instanceUid;
      await fsp.writeFile(manifestAPath, `${JSON.stringify(rawA, null, 2)}\n`, "utf8");
      await vault.open(workspaceA.vaultDir, { createIfMissing: false });
      const sessionA = vault.getSessionRef();

      await vault.open(workspaceB.vaultDir, { name: "Vault B", createIfMissing: true });
      await vault.upsertTaste({
        slug: "my-taste",
        name: "Vault B Taste",
        tokens: makeBaseTokens({ spacingScale: "compact" }),
      });
      const manifestBPath = path.join(workspaceB.vaultDir, "tastes", "my-taste", "manifest.json");
      const designBPath = path.join(workspaceB.vaultDir, "tastes", "my-taste", "DESIGN.md");
      const baselineManifestB = await fsp.readFile(manifestBPath);
      const baselineDesignB = await fsp.readFile(designBPath);

      await expect(
        vault.upsertTaste({
          session: sessionA,
          slug: "my-taste",
          name: "Leaked From Vault A",
          summary: "Should never overwrite B",
          tokens: makeBaseTokens({ spacingScale: "airy" }),
          expectedVersion: 1,
        }),
      ).rejects.toMatchObject({ code: "VAULT_TARGET_MISMATCH" });

      expect((await fsp.readFile(manifestBPath)).equals(baselineManifestB)).toBe(true);
      expect((await fsp.readFile(designBPath)).equals(baselineDesignB)).toBe(true);
    } finally {
      vault.close();
    }
  });
});

describe("[B5] starter demo seed occupancy guard, idempotent double-clear, interrupted retry, and shared CAS retention", () => {
  it("skips whole restoreDemoBoard when user occupies starter-demo, preserves shared CAS blobs on clear, and enforces Undo triplet", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "B5 Vault" });

    // User creates their own board occupying "starter-demo"
    await vault.upsertBoard({ slug: STARTER_DEMO_BOARD_SLUG, name: "My Own Starter Board" });
    const userBoardBytesBefore = await fsp.readFile(
      path.join(workspace.vaultDir, "boards", `${STARTER_DEMO_BOARD_SLUG}.json`),
    );

    const session = vault.getSessionRef();
    await expect(vault.clearDemoBoard(undefined as never)).rejects.toThrow();
    await expect(vault.clearDemoBoard({} as never)).rejects.toThrow();
    await expect(vault.restoreDemoBoard(undefined as never)).rejects.toThrow();
    await expect(vault.restoreDemoBoard({} as never)).rejects.toThrow();
    await expect(
      vault.restoreDemoBoard({
        expectedSession: {
          vaultInstanceKey: session.vaultInstanceKey,
          vaultEpoch: session.vaultEpoch + 99,
        },
      }),
    ).rejects.toMatchObject({ code: "VAULT_TARGET_MISMATCH" });

    const skipped = await vault.restoreDemoBoard({ expectedSession: session });
    expect(skipped.restored).toBe(false);
    if (!skipped.restored) {
      expect(skipped.skippedReason).toBe("DEMO_SEED_OCCUPIED");
      expect(skipped.occupiedTargets).toEqual([`board:${STARTER_DEMO_BOARD_SLUG}`]);
    }
    // Zero writes occurred: user board untouched and zero demo inspirations/tastes/components created
    expect(
      (
        await fsp.readFile(
          path.join(workspace.vaultDir, "boards", `${STARTER_DEMO_BOARD_SLUG}.json`),
        )
      ).equals(userBoardBytesBefore),
    ).toBe(true);
    expect(vault.getStatus().counts).toEqual({
      inspirations: 0,
      boards: 1,
      tastes: 0,
      components: 0,
    });

    // Remove user's board so demo can restore cleanly
    await vault.deleteBoard(STARTER_DEMO_BOARD_SLUG);
    const restored = await vault.restoreDemoBoard({ expectedSession: vault.getSessionRef() });
    expect(restored.restored).toBe(true);
    if (restored.restored) {
      expect(restored.restoredBoardSlugs).toEqual([STARTER_DEMO_BOARD_SLUG]);
      expect(restored.restoredInspirationIds).toEqual([...STARTER_DEMO_INSPIRATION_IDS]);
      expect(restored.restoredTasteSlugs).toEqual([STARTER_DEMO_TASTE_SLUG]);
      expect(restored.restoredComponentSlugs).toEqual([...STARTER_DEMO_COMPONENT_SLUGS]);
    }

    // Import a personal inspiration that shares the EXACT blob of demo-insp-01 AND references starter-demo
    const demoInsp01 = await vault.getInspiration("demo-insp-01");
    if (!demoInsp01) throw new Error("Expected demo-insp-01");
    const sharedBlobFile = vault.resolveBlobFile(demoInsp01.blobSha256);
    const sharedBytes = await fsp.readFile(sharedBlobFile.absPath);
    const personal = await vault.importImage({
      bytesBase64: sharedBytes.toString("base64"),
      fileName: "personal-shared.webp",
      title: "Personal Shared Blob",
      boardSlugs: [STARTER_DEMO_BOARD_SLUG],
    });
    expect(personal.deduplicated).toBe(true);

    // [B-1] clearDemoBoard rejects stale/wrong session before clearing demo entities
    await expect(
      vault.clearDemoBoard({
        session: {
          vaultInstanceKey: session.vaultInstanceKey,
          vaultEpoch: session.vaultEpoch + 99,
        },
      }),
    ).rejects.toMatchObject({ code: "VAULT_TARGET_MISMATCH" });
    expect(vault.listBoards().map((b) => b.slug)).toContain(STARTER_DEMO_BOARD_SLUG);

    // Clear demo twice -> first clears all demo entities while keeping shared blob & scrubbing demo slug
    const clear1 = await vault.clearDemoBoard({ session });
    expect(clear1.removedBoardSlugs).toEqual([STARTER_DEMO_BOARD_SLUG]);
    expect(clear1.removedInspirationIds.sort()).toEqual([...STARTER_DEMO_INSPIRATION_IDS].sort());
    expect(clear1.removedTasteSlugs).toEqual([STARTER_DEMO_TASTE_SLUG]);
    expect(clear1.removedComponentSlugs.sort()).toEqual([...STARTER_DEMO_COMPONENT_SLUGS].sort());
    expect(clear1.clearedCount).toBe(1 + 5 + 1 + 3);
    expect(fs.existsSync(sharedBlobFile.absPath)).toBe(true);

    const personalAfterClear = await vault.getInspiration(personal.inspiration.id);
    expect(personalAfterClear?.boardSlugs).toEqual([]);

    const vaultManifest = await readJson<VaultManifest>(
      path.join(workspace.vaultDir, "vault.json"),
    );
    expect(vaultManifest.starterDemoSeeded).toBe(true);

    // Double clear is an idempotent no-op
    const clear2 = await vault.clearDemoBoard({ session });
    expect(clear2.clearedCount).toBe(0);
    expect(clear2.removedBlobCount).toBe(0);

    // Undo with wrong clearGeneration fails with VAULT_TARGET_MISMATCH
    await expect(
      vault.restoreDemoBoard({
        expectedSession: session,
        expectedClearGeneration: clear1.clearGeneration, // stale (now clear2 bumped demoOpGen)
      }),
    ).rejects.toMatchObject({ code: "VAULT_TARGET_MISMATCH" });

    // Undo with current generation succeeds
    const undoOk = await vault.restoreDemoBoard({
      expectedSession: session,
      expectedClearGeneration: clear2.clearGeneration,
    });
    expect(undoOk.restored).toBe(true);

    // Reopen with seedStarterDemo: true after clearing -> never re-seeds when starterDemoSeeded === true
    await vault.clearDemoBoard({ session });
    vault.close();
    const reopened = new VaultManager({ cacheRootOverride: workspace.cacheRoot });
    await reopened.open(workspace.vaultDir, { createIfMissing: false, seedStarterDemo: true });
    expect(reopened.listBoards()).toEqual([]);
    expect(reopened.listInspirations({ includeDemo: true }).map((i) => i.id)).toEqual([
      personal.inspiration.id,
    ]);
    reopened.close();
  });

  it("recovers starter-demo clear cleanly after interruption + restart", async () => {
    const workspace = await createTempWorkspace();
    let failOnDeleteIndex: number | null = 2;

    const firstMgr = new VaultManager({
      cacheRootOverride: workspace.cacheRoot,
      testHooks: {
        beforeDemoInspirationDelete: ({ index }) => {
          if (failOnDeleteIndex !== null && index === failOnDeleteIndex) {
            throw new BowerError("INTERNAL_ERROR", "Simulated crash mid clearDemoBoard");
          }
        },
      },
    });
    await firstMgr.open(workspace.vaultDir, { createIfMissing: true, seedStarterDemo: true });
    await expect(
      firstMgr.clearDemoBoard({ session: firstMgr.getSessionRef() }),
    ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
    expect(fs.existsSync(path.join(workspace.vaultDir, "boards", "starter-demo.json"))).toBe(true);
    firstMgr.close();

    failOnDeleteIndex = null;
    const secondMgr = new VaultManager({ cacheRootOverride: workspace.cacheRoot });
    await secondMgr.open(workspace.vaultDir, { createIfMissing: false, seedStarterDemo: true });
    const cleared = await secondMgr.clearDemoBoard({ session: secondMgr.getSessionRef() });
    expect(cleared.removedBoardSlugs).toEqual([STARTER_DEMO_BOARD_SLUG]);
    expect(secondMgr.getStatus().counts).toEqual({
      inspirations: 0,
      boards: 0,
      tastes: 0,
      components: 0,
    });
    secondMgr.close();
  });
});

describe("[T-B1] first personal image auto-creates personal Taste and batchUpdateInspirationDimensions", () => {
  it("auto-creates my-taste silently on first personal image even alongside starter demo, and ignores second personal import", async () => {
    const workspace = await createTempWorkspace();
    const vault = new VaultManager({ cacheRootOverride: workspace.cacheRoot });
    await vault.open(workspace.vaultDir, {
      name: "T-B1 Vault",
      createIfMissing: true,
      seedStarterDemo: true,
    });

    // Only starter-demo-taste (isDemo: true) exists before first personal import
    expect(vault.listTastes().map((t) => t.slug)).toEqual([STARTER_DEMO_TASTE_SLUG]);

    const personalPng = await createSamplePng({ width: 320, height: 240, rgb: [28, 92, 224] });
    const firstPersonal = await vault.importImage({
      bytesBase64: personalPng.toString("base64"),
      fileName: "first-personal.png",
      title: "First Personal",
      tags: ["cobalt", "clean"],
    });

    const myTaste = await vault.getTaste(DEFAULT_PERSONAL_TASTE_SLUG);
    expect(myTaste).not.toBeNull();
    expect(myTaste?.manifest.name).toBe(DEFAULT_PERSONAL_TASTE_NAME);
    expect(myTaste?.manifest.isDemo).toBe(false);
    expect(myTaste?.manifest.version).toBe(1);
    expect(myTaste?.manifest.instanceUid).toBeTruthy();
    // [B-N1] New auto-created my-taste DESIGN.md must never write boilerplate placeholder notes
    expect(myTaste?.designMd.endsWith(`${DESIGN_MD_DERIVED_END}\n`)).toBe(true);
    expect(myTaste?.designMd).not.toContain("Add manual usage rules and anti-patterns below.");
    expect(myTaste?.designMd).not.toContain("## Custom Design Notes");
    expect(myTaste?.manifest.sourceInspirationIds).toEqual([firstPersonal.inspiration.id]);
    expect(myTaste?.tokens.color["accent.primary"]?.$value).toBe(
      deriveTasteTokens({ paletteOklch: firstPersonal.inspiration.paletteOklch }).tokens.color[
        "accent.primary"
      ]?.$value,
    );

    // Second personal image must NOT recreate or overwrite my-taste
    const secondPng = await createSamplePng({ width: 200, height: 160, rgb: [215, 70, 50] });
    const secondPersonal = await vault.importImage({
      bytesBase64: secondPng.toString("base64"),
      fileName: "second-personal.png",
      title: "Second Personal",
    });

    const myTasteAfterSecond = await vault.getTaste(DEFAULT_PERSONAL_TASTE_SLUG);
    expect(myTasteAfterSecond?.manifest.version).toBe(1);
    expect(myTasteAfterSecond?.manifest.sourceInspirationIds).toEqual([
      firstPersonal.inspiration.id,
    ]);

    // Batch update dimensions with strict session check
    const session = vault.getSessionRef();
    const batchResult = await vault.batchUpdateInspirationDimensions({
      session,
      inspirationIds: [firstPersonal.inspiration.id, secondPersonal.inspiration.id],
      dimensions: ["color", "layout"],
      mode: "set",
    });
    expect(batchResult.updatedIds).toEqual([
      firstPersonal.inspiration.id,
      secondPersonal.inspiration.id,
    ]);
    const reloadedSecond = InspirationMetaSchema.parse(
      await readJson(
        path.join(
          workspace.vaultDir,
          "inspirations",
          "meta",
          `${secondPersonal.inspiration.id}.json`,
        ),
      ),
    );
    expect(reloadedSecond.dimensions).toEqual(["color", "layout"]);

    vault.close();
  });
});

describe("[STD-R2-2] & [SPEC-R2-3] Core createOnly taste guard and paused receipt-repair isolation", () => {
  it("[STD-R2-2] refuses upsertTaste with createOnly: true when taste already exists (VERSION_CONFLICT, zero writes)", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "CreateOnly Vault" });
    const events: VaultEvent[] = [];
    vault.onVaultEvent((ev) => events.push(ev));

    await vault.upsertTaste({
      slug: DEFAULT_PERSONAL_TASTE_SLUG,
      name: DEFAULT_PERSONAL_TASTE_NAME,
      summary: "Existing v1 baseline",
      tokens: makeBaseTokens(),
    });
    const manifestPath = path.join(
      workspace.vaultDir,
      "tastes",
      DEFAULT_PERSONAL_TASTE_SLUG,
      "manifest.json",
    );
    const designPath = path.join(
      workspace.vaultDir,
      "tastes",
      DEFAULT_PERSONAL_TASTE_SLUG,
      "DESIGN.md",
    );
    const baselineManifest = await fsp.readFile(manifestPath);
    const baselineDesign = await fsp.readFile(designPath);
    events.length = 0;

    await expect(
      vault.upsertTaste({
        session: vault.getSessionRef(),
        slug: DEFAULT_PERSONAL_TASTE_SLUG,
        name: "Should Never Overwrite",
        summary: "Leaked createOnly write",
        tokens: makeBaseTokens({ spacingScale: "airy" }),
        createOnly: true,
      }),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });

    expect((await fsp.readFile(manifestPath)).equals(baselineManifest)).toBe(true);
    expect((await fsp.readFile(designPath)).equals(baselineDesign)).toBe(true);
    expect(events.some((ev) => ev.type === "taste:upserted")).toBe(false);
    expect((await vault.getTaste(DEFAULT_PERSONAL_TASTE_SLUG))?.manifest.version).toBe(1);
    await vault.close();
  });

  it("[SPEC-R2-3] keeps SQLite reads isolated to Vault A while same-vaultId Vault B repairs missing clip-receipt on open()", async () => {
    const workspaceA = await createTempWorkspace();
    const workspaceB = await createTempWorkspace();

    let repairEntered!: () => void;
    const repairEnteredPromise = new Promise<void>((resolve) => {
      repairEntered = resolve;
    });
    let releaseRepair!: () => void;
    const releaseRepairPromise = new Promise<void>((resolve) => {
      releaseRepair = resolve;
    });
    let blockNextRepair = false;

    const vault = new VaultManager({
      cacheRootOverride: workspaceA.cacheRoot,
      testHooks: {
        beforeClipReceiptWrite: async ({ vaultDir }) => {
          if (blockNextRepair && path.resolve(vaultDir) === path.resolve(workspaceB.vaultDir)) {
            repairEntered();
            await releaseRepairPromise;
          }
        },
      },
    });

    try {
      await vault.open(workspaceA.vaultDir, { name: "Vault A", createIfMissing: true });
      const pngA = await createSamplePng({ width: 120, height: 90, rgb: [30, 90, 210] });
      const inspA = await vault.importImage({
        bytesBase64: pngA.toString("base64"),
        title: "Vault A Sentinel Alpha",
      });

      // Prepare same-vaultId Vault B on disk with an orphaned extension meta (missing clip-receipt)
      const helperB = new VaultManager({ cacheRootOverride: workspaceB.cacheRoot });
      await helperB.open(workspaceB.vaultDir, { name: "Vault B", createIfMissing: true });
      const pngB = new Uint8Array(
        await createSamplePng({ width: 120, height: 90, rgb: [210, 70, 50] }),
      );
      const resB = await helperB.importExtensionClip({
        clientClipId: "clip_spec_r2_3_b",
        bytes: pngB,
        expectedSha256: computeSha256(pngB),
        title: "Vault B Secret Leak Check",
      });
      await helperB.close();
      await fsp.unlink(
        path.join(workspaceB.vaultDir, "inspirations", "clip-receipts", "clip_spec_r2_3_b.json"),
      );
      await fsp.copyFile(
        path.join(workspaceA.vaultDir, "vault.json"),
        path.join(workspaceB.vaultDir, "vault.json"),
      );

      blockNextRepair = true;
      const openBPromise = vault.open(workspaceB.vaultDir, { createIfMissing: false });
      await repairEnteredPromise;

      // While open(B) is paused repairing receipts, Vault A SQLite reads MUST see ONLY Vault A
      expect(vault.listInspirations({ includeDemo: true }).map((i) => i.id)).toEqual([
        inspA.inspiration.id,
      ]);
      expect(vault.searchInspirations({ query: "Alpha" }).map((i) => i.id)).toEqual([
        inspA.inspiration.id,
      ]);
      expect(vault.searchInspirations({ query: "Secret" })).toEqual([]);

      releaseRepair();
      await openBPromise;
      expect(vault.listInspirations({ includeDemo: true }).map((i) => i.id)).toEqual([
        resB.inspirationId,
      ]);
      expect(
        fs.existsSync(
          path.join(workspaceB.vaultDir, "inspirations", "clip-receipts", "clip_spec_r2_3_b.json"),
        ),
      ).toBe(true);
    } finally {
      releaseRepair?.();
      await vault.close();
    }
  });
});

describe("[SPEC-R3-3] Same-vaultId switch transactional rollback and pre-commit guard isolation", () => {
  it("preserves Vault A session, guard, SQLite rows, and zero vault:switched when SQL write, transactional COUNT(*), or pre-commit guard fails during A->B switch", async () => {
    const workspaceA = await createTempWorkspace();
    const workspaceB = await createTempWorkspace();

    const secretStore = new EncryptedFileSecretStore({
      credentialsDir: workspaceA.credentialsDir,
      cipher: createTestCipher(),
    });
    const vault = new VaultManager({
      cacheRootOverride: workspaceA.cacheRoot,
      credentialsDir: workspaceA.credentialsDir,
    });
    const events: VaultEvent[] = [];
    vault.onVaultEvent((ev) => events.push(ev));

    try {
      await vault.open(workspaceA.vaultDir, {
        name: "Vault A Primary",
        createIfMissing: true,
        credentialsDir: workspaceA.credentialsDir,
        onBeforeCommit: (dir) => secretStore.prepareVaultDirGuard(dir),
      });
      const pngA = await createSamplePng({ width: 120, height: 90, rgb: [20, 95, 220] });
      await vault.importImage({
        bytesBase64: pngA.toString("base64"),
        fileName: "a-only.png",
        title: "A only",
      });

      // Seed separate Vault B with "B private", then give it Vault A's vaultId so they share cacheDir
      const seedB = new VaultManager({ cacheRootOverride: workspaceB.cacheRoot });
      await seedB.open(workspaceB.vaultDir, { name: "Vault B Private", createIfMissing: true });
      const pngB = await createSamplePng({ width: 120, height: 90, rgb: [220, 50, 60] });
      await seedB.importImage({
        bytesBase64: pngB.toString("base64"),
        fileName: "b-private.png",
        title: "B private",
      });
      await seedB.close();
      await fsp.copyFile(
        path.join(workspaceA.vaultDir, "vault.json"),
        path.join(workspaceB.vaultDir, "vault.json"),
      );

      const sessionA = vault.getSessionRef();
      const canonicalVaultA = resolveCanonicalPath(workspaceA.vaultDir);
      const canonicalVaultB = resolveCanonicalPath(workspaceB.vaultDir);

      const assertVaultAIntact = () => {
        expect(vault.getSessionRef()).toEqual(sessionA);
        expect(secretStore.getVaultDirGuard()).toBe(canonicalVaultA);
        expect(vault.listInspirations({ includeDemo: true }).map((i) => i.title)).toEqual([
          "A only",
        ]);
        expect(vault.searchInspirations({ query: "only" }).map((i) => i.title)).toEqual(["A only"]);
        expect(vault.searchInspirations({ query: "private" })).toEqual([]);
        expect(events.some((ev) => ev.type === "vault:switched")).toBe(false);
      };

      // 1. Fail SQL write inside replaceAllFromSnapshot transaction
      events.length = 0;
      const indexProto = SqliteIndexManager.prototype as unknown as {
        upsertEntityRecord: (...args: unknown[]) => void;
      };
      const origUpsert = indexProto.upsertEntityRecord;
      const writeSpy = vi.spyOn(indexProto, "upsertEntityRecord").mockImplementation(function (
        this: { vaultDir: string },
        ...args: unknown[]
      ) {
        if (resolveCanonicalPath(this.vaultDir) === canonicalVaultB) {
          throw new BowerError("INDEX_ERROR", "Injected SQL write failure in snapshot");
        }
        return origUpsert.apply(this, args);
      });
      await expect(
        vault.open(workspaceB.vaultDir, {
          createIfMissing: false,
          credentialsDir: workspaceA.credentialsDir,
          onBeforeCommit: (dir) => secretStore.prepareVaultDirGuard(dir),
        }),
      ).rejects.toMatchObject({ code: "INDEX_ERROR" });
      writeSpy.mockRestore();
      assertVaultAIntact();

      // 2. Fail transactional getCounts() inside replaceAllFromSnapshot (MUST rollback B writes cleanly)
      events.length = 0;
      const origGetCounts = SqliteIndexManager.prototype.getCounts;
      const countsSpy = vi
        .spyOn(SqliteIndexManager.prototype, "getCounts")
        .mockImplementation(function (this: SqliteIndexManager) {
          if (resolveCanonicalPath(this.vaultDir) === canonicalVaultB) {
            throw new BowerError("INDEX_ERROR", "Injected COUNT(*) failure inside tx");
          }
          return origGetCounts.call(this);
        });
      await expect(
        vault.open(workspaceB.vaultDir, {
          createIfMissing: false,
          credentialsDir: workspaceA.credentialsDir,
          onBeforeCommit: (dir) => secretStore.prepareVaultDirGuard(dir),
        }),
      ).rejects.toMatchObject({ code: "INDEX_ERROR" });
      countsSpy.mockRestore();
      assertVaultAIntact();

      // 3. Fail guard validation (both onBeforeCommit and legacy onCommit) -> rejected before touching shared SQLite
      events.length = 0;
      await expect(
        vault.open(workspaceB.vaultDir, {
          createIfMissing: false,
          credentialsDir: workspaceA.credentialsDir,
          onBeforeCommit: () => {
            throw new BowerError("CACHE_INSIDE_VAULT", "Injected pre-commit guard failure");
          },
        }),
      ).rejects.toMatchObject({ code: "CACHE_INSIDE_VAULT" });
      assertVaultAIntact();

      await expect(
        vault.open(workspaceB.vaultDir, {
          createIfMissing: false,
          credentialsDir: workspaceA.credentialsDir,
          onCommit: () => {
            throw new BowerError("CACHE_INSIDE_VAULT", "Injected legacy onCommit guard failure");
          },
        }),
      ).rejects.toMatchObject({ code: "CACHE_INSIDE_VAULT" });
      assertVaultAIntact();
    } finally {
      await vault.close();
    }
  });
});

describe("[R2-PreTrial & Spotcheck-NB5] Zero post-COMMIT SQL window on switch & rebuild ownedShas sync", () => {
  it("keeps Vault A intact across list, search, getStatus, and media protocol when shared-cache full or incremental switch fails before publish", async () => {
    const workspaceA = await createTempWorkspace();
    const workspaceB = await createTempWorkspace();

    const vault = new VaultManager({ cacheRootOverride: workspaceA.cacheRoot });
    const events: VaultEvent[] = [];
    vault.onVaultEvent((ev) => events.push(ev));

    try {
      await vault.open(workspaceA.vaultDir, {
        name: "Vault A Primary",
        createIfMissing: true,
      });
      const pngA = await createSamplePng({ width: 120, height: 90, rgb: [25, 115, 225] });
      const impA = await vault.importImage({
        bytesBase64: pngA.toString("base64"),
        fileName: "a-only.png",
        title: "A only",
      });
      // Reopen once so schemaMatchedOnOpen is true for incremental switch coverage in step 3
      await vault.open(workspaceA.vaultDir, { createIfMissing: false });
      const shaA = impA.inspiration.blobSha256;
      const thumbA = await vault.resolveOrGenerateThumbEntry(shaA, 240);
      expect(fs.existsSync(thumbA.thumbAbsPath)).toBe(true);

      // Seed separate Vault B with "B private" (distinct blob shaB), then copy vault.json so A & B share vaultId/cacheDir.
      const seedB = new VaultManager({ cacheRootOverride: workspaceB.cacheRoot });
      await seedB.open(workspaceB.vaultDir, { name: "Vault B Private", createIfMissing: true });
      const pngB = await createSamplePng({ width: 140, height: 100, rgb: [220, 45, 75] });
      const impB = await seedB.importImage({
        bytesBase64: pngB.toString("base64"),
        fileName: "b-private.png",
        title: "B private",
      });
      const shaB = impB.inspiration.blobSha256;
      expect(shaB).not.toBe(shaA);
      await seedB.close();
      await fsp.copyFile(
        path.join(workspaceA.vaultDir, "vault.json"),
        path.join(workspaceB.vaultDir, "vault.json"),
      );

      const sessionA = vault.getSessionRef();
      const canonicalVaultA = resolveCanonicalPath(workspaceA.vaultDir);
      const canonicalVaultB = resolveCanonicalPath(workspaceB.vaultDir);

      const assertVaultAOnlyIncludingMedia = async (unexpectedQuery: string) => {
        const status = vault.getStatus();
        expect(status.vaultDir).toBe(canonicalVaultA);
        expect(status.vaultInstanceKey).toBe(sessionA.vaultInstanceKey);
        expect(status.vaultEpoch).toBe(sessionA.vaultEpoch);
        expect(status.counts.inspirations).toBe(1);
        expect(status.scopeCounts?.all).toBe(1);

        expect(vault.listInspirations({ includeDemo: true }).map((i) => i.title)).toEqual([
          "A only",
        ]);
        expect(
          vault
            .listInspirationsPage({ includeDemo: true, compact: true })
            .items.map((i) => i.title),
        ).toEqual(["A only"]);
        expect(vault.searchInspirations({ query: "only" }).map((i) => i.title)).toEqual(["A only"]);
        expect(vault.searchInspirations({ query: unexpectedQuery })).toEqual([]);

        const resolvedBlobA = await vault.resolveBlobFileAsync(shaA);
        expect(fs.existsSync(resolvedBlobA.absPath)).toBe(true);
        const resolvedThumbA = await vault.resolveOrGenerateThumbEntry(shaA, 240);
        expect(fs.existsSync(resolvedThumbA.thumbAbsPath)).toBe(true);

        await expect(vault.resolveBlobFileAsync(shaB)).rejects.toMatchObject({
          code: "BLOB_NOT_FOUND",
        });
        await expect(vault.resolveOrGenerateThumbEntry(shaB, 240)).rejects.toMatchObject({
          code: "BLOB_NOT_FOUND",
        });
        expect(events.some((ev) => ev.type === "vault:switched")).toBe(false);
      };

      // 1. Full switch path (replaceAllFromSnapshot): fault inside collectOwnedBlobShasFromSnapshot
      events.length = 0;
      const origCollect = SqliteIndexManager.prototype.collectOwnedBlobShasFromSnapshot;
      const collectSpy = vi
        .spyOn(SqliteIndexManager.prototype, "collectOwnedBlobShasFromSnapshot")
        .mockImplementation(function (this: SqliteIndexManager, snapshot) {
          if (resolveCanonicalPath(this.vaultDir) === canonicalVaultB) {
            throw new BowerError("INDEX_ERROR", "Injected ownedBlobShas snapshot fault");
          }
          return origCollect.call(this, snapshot);
        });
      await expect(
        vault.open(workspaceB.vaultDir, { createIfMissing: false }),
      ).rejects.toMatchObject({
        code: "INDEX_ERROR",
      });
      collectSpy.mockRestore();
      await assertVaultAOnlyIncludingMedia("private");

      // 2. Full switch path: fault inside transactional getScopeCounts() rolls back B writes cleanly
      events.length = 0;
      const origGetScopeCounts = SqliteIndexManager.prototype.getScopeCounts;
      const scopeCountsSpy = vi
        .spyOn(SqliteIndexManager.prototype, "getScopeCounts")
        .mockImplementation(function (this: SqliteIndexManager) {
          if (resolveCanonicalPath(this.vaultDir) === canonicalVaultB) {
            throw new BowerError("INDEX_ERROR", "Injected transactional scopeCounts fault");
          }
          return origGetScopeCounts.call(this);
        });
      await expect(
        vault.open(workspaceB.vaultDir, { createIfMissing: false }),
      ).rejects.toMatchObject({
        code: "INDEX_ERROR",
      });
      scopeCountsSpy.mockRestore();
      await assertVaultAOnlyIncludingMedia("private");

      // 3. Incremental switch path (same-path reopen -> applyIncrementalReconcile):
      // Seed an external B inspiration file in Vault A dir, then fault inside tx listOwnedBlobShas()
      const extInspId = "insp_ext_incremental_fail";
      const extMetaPath = path.join(
        workspaceA.vaultDir,
        "inspirations",
        "meta",
        `${extInspId}.json`,
      );
      const extMeta = InspirationMetaSchema.parse({
        id: extInspId,
        instanceUid: crypto.randomUUID(),
        blobSha256: shaB,
        mimeType: "image/png",
        ext: "png",
        sizeBytes: pngB.byteLength,
        width: 140,
        height: 100,
        title: "B incremental",
        notes: "",
        captureSource: "manual",
        boardSlugs: [],
        tags: [],
        paletteOklch: ["oklch(0.6 0.15 20)"],
        status: "active",
        createdAt: "2026-12-14T00:00:00.000Z",
        updatedAt: "2026-12-14T00:00:00.000Z",
      });
      await fsp.mkdir(path.join(workspaceA.vaultDir, "inspirations", "blobs", shaB.slice(0, 2)), {
        recursive: true,
      });
      await fsp.copyFile(
        path.join(workspaceB.vaultDir, "inspirations", "blobs", shaB.slice(0, 2), `${shaB}.png`),
        path.join(workspaceA.vaultDir, "inspirations", "blobs", shaB.slice(0, 2), `${shaB}.png`),
      );
      await fsp.writeFile(extMetaPath, JSON.stringify(extMeta), "utf8");

      events.length = 0;
      const incSpy = vi.spyOn(SqliteIndexManager.prototype, "applyIncrementalReconcile");
      const origListOwned = SqliteIndexManager.prototype.listOwnedBlobShas;
      const listOwnedTxSpy = vi
        .spyOn(SqliteIndexManager.prototype, "listOwnedBlobShas")
        .mockImplementationOnce(function (this: SqliteIndexManager) {
          throw new BowerError("INDEX_ERROR", "Injected tx listOwnedBlobShas fault");
        });
      await expect(
        vault.open(workspaceA.vaultDir, { createIfMissing: false }),
      ).rejects.toMatchObject({
        code: "INDEX_ERROR",
      });
      expect(incSpy).toHaveBeenCalledTimes(1);
      expect(listOwnedTxSpy).toHaveBeenCalledTimes(1);
      incSpy.mockRestore();
      listOwnedTxSpy.mockRestore();
      await assertVaultAOnlyIncludingMedia("incremental");

      // Active Vault A remains writable (candidate index handle was closed cleanly)
      await fsp.rm(extMetaPath, { force: true });
      const postFailureBoard = await vault.upsertBoard({
        slug: "after-rollback-ok",
        name: "After Rollback OK",
      });
      expect(postFailureBoard.slug).toBe("after-rollback-ok");

      // 4. Full switch A -> B succeeds with ZERO listOwnedBlobShas() SQL queries after COMMIT
      events.length = 0;
      const forbiddenListOwnedSpy = vi
        .spyOn(SqliteIndexManager.prototype, "listOwnedBlobShas")
        .mockImplementation(function (this: SqliteIndexManager) {
          if (resolveCanonicalPath(this.vaultDir) === canonicalVaultB) {
            throw new Error(
              "listOwnedBlobShas SQL must never run on replaceAllFromSnapshot switch",
            );
          }
          return origListOwned.call(this);
        });
      const switchedStatusB = await vault.open(workspaceB.vaultDir, { createIfMissing: false });
      expect(forbiddenListOwnedSpy).not.toHaveBeenCalled();
      forbiddenListOwnedSpy.mockRestore();

      expect(switchedStatusB.vaultDir).toBe(canonicalVaultB);
      expect(vault.listInspirations({ includeDemo: true }).map((i) => i.title)).toEqual([
        "B private",
      ]);
      const resolvedBlobB = await vault.resolveBlobFileAsync(shaB);
      expect(fs.existsSync(resolvedBlobB.absPath)).toBe(true);
      await expect(vault.resolveBlobFileAsync(shaA)).rejects.toMatchObject({
        code: "BLOB_NOT_FOUND",
      });
    } finally {
      await vault.close();
    }
  });

  it("[Spotcheck-NB5] deleteBoard rebuildFromVault path refreshes ownedBlobShas", async () => {
    const workspace = await createTempWorkspace();
    const vault = await openTestVault(workspace, { name: "DeleteBoard Rebuild Vault" });

    try {
      await vault.upsertBoard({ slug: "ephemeral-board", name: "Ephemeral Board" });
      const png = await createSamplePng({ width: 100, height: 80, rgb: [80, 140, 220] });
      const imported = await vault.importImage({
        bytesBase64: png.toString("base64"),
        fileName: "board-shot.png",
        title: "Board Shot",
        boardSlugs: ["ephemeral-board"],
      });

      const callOrder: string[] = [];
      const origRebuild = SqliteIndexManager.prototype.rebuildFromVault;
      const rebuildSpy = vi
        .spyOn(SqliteIndexManager.prototype, "rebuildFromVault")
        .mockImplementation(function (this: SqliteIndexManager) {
          callOrder.push("rebuildFromVault");
          return origRebuild.call(this);
        });
      const origListOwned = SqliteIndexManager.prototype.listOwnedBlobShas;
      const listOwnedSpy = vi
        .spyOn(SqliteIndexManager.prototype, "listOwnedBlobShas")
        .mockImplementation(function (this: SqliteIndexManager) {
          callOrder.push("listOwnedBlobShas");
          return origListOwned.call(this);
        });
      vi.spyOn(SqliteIndexManager.prototype, "listInspirations").mockReturnValueOnce([
        imported.inspiration,
      ]);

      await vault.deleteBoard("ephemeral-board");
      expect(rebuildSpy).toHaveBeenCalledTimes(1);
      expect(listOwnedSpy).toHaveBeenCalledTimes(1);
      expect(callOrder).toEqual(["rebuildFromVault", "listOwnedBlobShas"]);
    } finally {
      await vault.close();
    }
  });
});
