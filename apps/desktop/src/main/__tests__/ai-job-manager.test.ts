import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  EncryptedFileSecretStore,
  type FetchLike,
  type SecretCipher,
  type SecretStoreTestHooks,
  VaultManager,
} from "@bower/core";
import {
  type AiJobRecord,
  BowerError,
  type ComponentDetail,
  type DesignTokensDtcgInput,
  GEMINI_API_ORIGIN,
  InspirationMetaSchema,
  IPC_CHANNELS,
  type IpcResult,
  TasteManifestSchema,
  type VaultEvent,
  type VaultSessionRef,
} from "@bower/shared";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AI_JOB_LIST_PLACEHOLDER_CODE,
  AiJobManager,
  type ComponentVideoKeyframeExtractor,
} from "../ai-job-manager.js";
import { DesktopStartupState } from "../bootstrap.js";
import { registerIpcHandlers } from "../ipc-handlers.js";
import type { PreviewCompiler } from "../preview-compiler.js";
import { resolveAllowedRendererEntry } from "../security.js";
import { AppSettingsStore } from "../settings-store.js";

const mockElectron = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
}));

vi.mock("electron", () => ({
  app: {
    getName: () => "Bower",
    getVersion: () => "3.0.0-test",
    isPackaged: true,
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
  },
  ipcMain: {
    handle: (
      channel: string,
      handler: (event: unknown, ...args: unknown[]) => Promise<unknown>,
    ) => {
      mockElectron.handlers.set(channel, handler);
    },
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`enc:${s}`, "utf8"),
    decryptString: (b: Buffer) => {
      const s = b.toString("utf8");
      return s.startsWith("enc:") ? s.slice(4) : s;
    },
  },
  shell: {
    openExternal: async () => undefined,
  },
}));

function createMockCipher(): SecretCipher {
  return {
    isAvailable: () => true,
    encrypt: (plaintext: string) => Buffer.from(`enc:${plaintext}`, "utf8").toString("base64"),
    decrypt: (ciphertext: string) => {
      const decoded = Buffer.from(ciphertext, "base64").toString("utf8");
      return decoded.startsWith("enc:") ? decoded.slice(4) : decoded;
    },
  };
}

async function createSamplePng(rgb: [number, number, number] = [30, 100, 210]): Promise<Buffer> {
  return sharp({
    create: {
      width: 160,
      height: 120,
      channels: 3,
      background: { r: rgb[0], g: rgb[1], b: rgb[2] },
    },
  })
    .png()
    .toBuffer();
}

function makeBaseTokens(): DesignTokensDtcgInput {
  return {
    spacingScale: "balanced",
    radiusScale: "restrained",
    elevationScale: "glass",
    neutralWarmth: "neutral",
  };
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitForCondition(check: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("Timed out waiting for condition");
}

const cleanupFns: Array<() => Promise<void>> = [];

afterEach(async () => {
  mockElectron.handlers.clear();
  for (const fn of cleanupFns.splice(0).reverse()) {
    await fn();
  }
});

async function createAiHarness(options?: {
  fetchImpl?: FetchLike;
  maxConcurrency?: number;
  perRequestTimeoutMs?: number;
  maxJobDurationMs?: number;
  retryBaseDelayMs?: number;
  secretStoreTestHooks?: SecretStoreTestHooks;
  previewCompiler?: Pick<PreviewCompiler, "compileSmoke">;
  videoKeyframeExtractor?: ComponentVideoKeyframeExtractor;
}) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-ai-mgr-"));
  const cacheRoot = path.join(root, "cache");
  const vaultDir = path.join(root, "vault-a");
  const vaultBDir = path.join(root, "vault-b");
  const userDataDir = path.join(root, "user-data");
  const credentialsDir = path.join(userDataDir, "credentials");
  const rendererIndexPath = path.join(root, "dist", "renderer", "index.html");
  await fsp.mkdir(path.dirname(rendererIndexPath), { recursive: true });
  await fsp.writeFile(rendererIndexPath, "<html><body></body></html>", "utf8");

  const cipher = createMockCipher();
  const vaultManager = new VaultManager({ cacheRootOverride: cacheRoot, credentialsDir });
  await vaultManager.open(vaultDir, { name: "Vault A", createIfMissing: true });

  const settingsStore = new AppSettingsStore(userDataDir, vaultDir);
  const secretStore = new EncryptedFileSecretStore({
    credentialsDir,
    cipher,
    guardVaultDir: vaultDir,
    testHooks: options?.secretStoreTestHooks,
  });
  const startupState = new DesktopStartupState();
  const events: VaultEvent[] = [];

  const aiJobManager = new AiJobManager({
    vaultManager,
    settingsStore,
    secretStore,
    onVaultEvent: (ev) => events.push(ev),
    fetchImpl: options?.fetchImpl,
    maxConcurrency: options?.maxConcurrency ?? 2,
    perRequestTimeoutMs: options?.perRequestTimeoutMs ?? 45_000,
    maxJobDurationMs: options?.maxJobDurationMs ?? 90_000,
    retryBaseDelayMs: options?.retryBaseDelayMs ?? 10,
    ...(options?.previewCompiler ? { previewCompiler: options.previewCompiler } : {}),
    ...(options?.videoKeyframeExtractor
      ? { videoKeyframeExtractor: options.videoKeyframeExtractor }
      : {}),
  });

  const allowedEntry = resolveAllowedRendererEntry({ isPackaged: true, rendererIndexPath });
  const mainFrameUrl = allowedEntry.kind === "file" ? allowedEntry.fileUrl : allowedEntry.url;
  const mainFrame = { url: `${mainFrameUrl}#/` };
  const webContents = { mainFrame };
  const mainWindow = { isDestroyed: () => false, webContents };

  registerIpcHandlers({
    vaultManager,
    secretStore,
    startupState,
    getMainWindow: () => mainWindow as never,
    allowedEntry,
    settingsStore,
    aiJobManager,
  });

  async function invoke<T>(channel: string, ...args: unknown[]): Promise<IpcResult<T>> {
    const handler = mockElectron.handlers.get(channel);
    if (!handler) {
      throw new Error(`Missing IPC handler for ${channel}`);
    }
    return (await handler(
      { sender: webContents, senderFrame: mainFrame },
      ...args,
    )) as IpcResult<T>;
  }

  cleanupFns.push(async () => {
    aiJobManager.dispose();
    vaultManager.close();
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  return {
    root,
    cacheRoot,
    vaultDir,
    vaultBDir,
    credentialsDir,
    vaultManager,
    settingsStore,
    secretStore,
    aiJobManager,
    events,
    invoke,
  };
}

describe("[B2/B3] AiJobManager queue, origin-bound credentials, instanceUid/version locks, and abort on vault switch", () => {
  it("blocks openai-compatible AI calls with AI_ENDPOINT_ORIGIN_CHANGED when baseUrl origin changes until key is re-set", async () => {
    let fetchCalls = 0;
    const h = await createAiHarness({
      fetchImpl: async () => {
        fetchCalls += 1;
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: JSON.stringify({
                    summary: "Origin-verified visual analysis",
                    suggestedTags: ["verified"],
                    suggestedDimensions: ["color"],
                    notes: "OK",
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        );
      },
    });

    const png = await createSamplePng();
    const imported = await h.vaultManager.importImage({
      bytesBase64: png.toString("base64"),
      title: "Origin Test Inspiration",
    });

    await h.invoke(IPC_CHANNELS.ai.updateSettings, {
      activeProvider: "openai-compatible",
      openaiCompatible: {
        baseUrl: "https://origin-a.example.com/v1",
        model: "gpt-4.1-mini",
      },
    });
    await h.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "openai-compatible",
      apiKey: "sk-origin-a-secret",
      expectedOrigin: "https://origin-a.example.com",
    });

    // Single atomic encrypted credential record stores apiKey + boundOrigin together outside Vault
    expect(await h.secretStore.getAiCredentialForInternalUse("openai-compatible")).toMatchObject({
      apiKey: "sk-origin-a-secret",
      boundOrigin: "https://origin-a.example.com",
    });

    // Same-origin path change still works
    await h.invoke(IPC_CHANNELS.ai.updateSettings, {
      openaiCompatible: {
        baseUrl: "https://origin-a.example.com/v2",
      },
    });
    const session = h.vaultManager.getSessionRef();
    const job1Res = await h.invoke<AiJobRecord>(IPC_CHANNELS.ai.startImageAnalysis, {
      session,
      inspirationId: imported.inspiration.id,
    });
    expect(job1Res.ok).toBe(true);
    if (!job1Res.ok) throw new Error("Expected job1");
    await waitForCondition(
      () =>
        h.aiJobManager.listJobs().find((j) => j.jobId === job1Res.data.jobId)?.status ===
        "succeeded",
    );
    expect(fetchCalls).toBe(1);

    // Switching baseUrl to a different origin blocks AI with AI_ENDPOINT_ORIGIN_CHANGED & ZERO outbound calls
    await h.invoke(IPC_CHANNELS.ai.updateSettings, {
      openaiCompatible: {
        baseUrl: "https://origin-b.example.com/v1",
      },
    });
    const blockedRes = await h.invoke<AiJobRecord>(IPC_CHANNELS.ai.startImageAnalysis, {
      session,
      inspirationId: imported.inspiration.id,
    });
    expect(blockedRes.ok).toBe(false);
    if (!blockedRes.ok) {
      expect(blockedRes.error.code).toBe("AI_ENDPOINT_ORIGIN_CHANGED");
    }
    expect(fetchCalls).toBe(1);

    // Re-setting the key binds the new origin and restores AI execution
    await h.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "openai-compatible",
      apiKey: "sk-origin-b-secret",
      expectedOrigin: "https://origin-b.example.com",
    });
    const job2Res = await h.invoke<AiJobRecord>(IPC_CHANNELS.ai.startImageAnalysis, {
      session,
      inspirationId: imported.inspiration.id,
    });
    expect(job2Res.ok).toBe(true);
    if (!job2Res.ok) throw new Error("Expected job2");
    await waitForCondition(
      () =>
        h.aiJobManager.listJobs().find((j) => j.jobId === job2Res.data.jobId)?.status ===
        "succeeded",
    );
    expect(fetchCalls).toBe(2);
  });

  it("rejects isDemo assets for AI, backfills Phase 0 missing instanceUid, and rejects stale late results & stale taste diffs on same-session recreate", async () => {
    let nextResponseMode: "image" | "taste" = "image";
    const imagePause = createDeferred<void>();

    const h = await createAiHarness({
      fetchImpl: async () => {
        if (nextResponseMode === "image") {
          await imagePause.promise;
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  finishReason: "STOP",
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          summary: "Late stale AI analysis",
                          suggestedTags: ["stale-ai"],
                          suggestedDimensions: ["texture"],
                          notes: "Should never land on recreated entity",
                        }),
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            candidates: [
              {
                finishReason: "STOP",
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        suggestedName: "Distilled Studio",
                        summary: "Proposed studio taste tokens",
                        tags: ["distilled"],
                        spacingScale: "airy",
                        radiusScale: "soft",
                        elevationScale: "elevated",
                        neutralWarmth: "warm",
                        personalDo: ["Keep airy margins"],
                        personalDont: ["Avoid sharp edges"],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      },
    });

    await h.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "gemini",
      apiKey: "AIza-test-gemini",
      expectedOrigin: GEMINI_API_ORIGIN,
    });

    const png = await createSamplePng([80, 160, 200]);
    const demoInsp = await h.vaultManager.importImage({
      bytesBase64: png.toString("base64"),
      title: "Demo Inspiration",
      isDemo: true,
      captureSource: "demo",
    });
    const demoTaste = await h.vaultManager.upsertTaste({
      slug: "demo-taste",
      name: "Demo Taste",
      isDemo: true,
      tokens: makeBaseTokens(),
    });
    const personalTaste = await h.vaultManager.upsertTaste({
      slug: "legacy-personal-taste",
      name: "Legacy Personal Taste",
      tokens: makeBaseTokens(),
    });
    const personalInsp = await h.vaultManager.importImage({
      bytesBase64: png.toString("base64"),
      title: "Legacy Personal Inspiration",
    });

    const session = h.vaultManager.getSessionRef();

    // 1. Demo assets rejected with DEMO_ASSET_READONLY_FOR_AI (both target and evidence)
    await expect(
      h.aiJobManager.startImageAnalysis({ session, inspirationId: demoInsp.inspiration.id }),
    ).rejects.toMatchObject({ code: "DEMO_ASSET_READONLY_FOR_AI" });

    await expect(
      h.aiJobManager.startTasteDistillation({
        session,
        tasteSlug: demoTaste.manifest.slug,
        inspirationIds: [personalInsp.inspiration.id],
      }),
    ).rejects.toMatchObject({ code: "DEMO_ASSET_READONLY_FOR_AI" });

    await expect(
      h.aiJobManager.startTasteDistillation({
        session,
        tasteSlug: personalTaste.manifest.slug,
        inspirationIds: [demoInsp.inspiration.id],
      }),
    ).rejects.toMatchObject({ code: "DEMO_ASSET_READONLY_FOR_AI" });

    // 2. Strip instanceUid on disk (Phase 0 legacy records) -> backfill occurs before AI runs
    const inspMetaPath = path.join(
      h.vaultDir,
      "inspirations",
      "meta",
      `${personalInsp.inspiration.id}.json`,
    );
    const strippedInsp = { ...personalInsp.inspiration };
    delete strippedInsp.instanceUid;
    await fsp.writeFile(inspMetaPath, `${JSON.stringify(strippedInsp, null, 2)}\n`, "utf8");

    const tasteManifestPath = path.join(
      h.vaultDir,
      "tastes",
      personalTaste.manifest.slug,
      "manifest.json",
    );
    const strippedTaste = { ...personalTaste.manifest };
    delete strippedTaste.instanceUid;
    await fsp.writeFile(tasteManifestPath, `${JSON.stringify(strippedTaste, null, 2)}\n`, "utf8");

    // Start image analysis -> backfills instanceUid immediately on disk
    const imgJob = await h.aiJobManager.startImageAnalysis({
      session,
      inspirationId: personalInsp.inspiration.id,
    });
    const backfilledInspDisk = InspirationMetaSchema.parse(
      JSON.parse(await fsp.readFile(inspMetaPath, "utf8")),
    );
    expect(backfilledInspDisk.instanceUid).toBe(imgJob.targetInstanceUid);

    // Replace inspiration with same ID + fresh instanceUid while AI is in-flight
    const recreatedInspUid = crypto.randomUUID();
    await fsp.writeFile(
      inspMetaPath,
      `${JSON.stringify(
        {
          ...backfilledInspDisk,
          instanceUid: recreatedInspUid,
          title: "Recreated Same-ID Inspiration",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    imagePause.resolve();
    await waitForCondition(
      () => h.aiJobManager.listJobs().find((j) => j.jobId === imgJob.jobId)?.status === "failed",
    );
    const failedImgJob = h.aiJobManager.listJobs().find((j) => j.jobId === imgJob.jobId);
    expect(failedImgJob?.errorCode).toBe("ENTITY_INSTANCE_MISMATCH");

    // Recreated inspiration must remain untouched (no stale aiAnalysis)
    const afterInsp = await h.vaultManager.getInspiration(personalInsp.inspiration.id);
    expect(afterInsp?.aiAnalysis).toBeUndefined();
    expect(afterInsp?.instanceUid).toBe(recreatedInspUid);

    // 3. Taste distillation backfills instanceUid, holds proposal in memory without overwriting taste,
    // and rejects stale Diff on version conflict or same-slug delete+recreate.
    nextResponseMode = "taste";
    const tasteJob = await h.aiJobManager.startTasteDistillation({
      session,
      tasteSlug: personalTaste.manifest.slug,
      inspirationIds: [personalInsp.inspiration.id],
    });
    const backfilledTasteDisk = TasteManifestSchema.parse(
      JSON.parse(await fsp.readFile(tasteManifestPath, "utf8")),
    );
    expect(backfilledTasteDisk.instanceUid).toBe(tasteJob.targetInstanceUid);
    expect(tasteJob.targetBaseVersion).toBe(1);

    await waitForCondition(
      () =>
        h.aiJobManager.listJobs().find((j) => j.jobId === tasteJob.jobId)?.status === "succeeded",
    );
    const completedTasteJob = h.aiJobManager.listJobs().find((j) => j.jobId === tasteJob.jobId);
    if (!completedTasteJob?.tasteDistillationResult || !completedTasteJob.targetBaseVersion) {
      throw new Error("Expected completed taste distillation job");
    }
    expect(completedTasteJob.tasteDistillationResult.summary).toBe("Proposed studio taste tokens");

    // Manual edit bumps version to 2 without AI overwriting it
    await h.vaultManager.upsertTaste({
      slug: personalTaste.manifest.slug,
      name: "Manual Override Name",
      tokens: makeBaseTokens(),
    });

    // Applying staged Diff with stale targetBaseVersion=1 throws VERSION_CONFLICT
    await expect(
      h.vaultManager.applyTasteAiProposal({
        session,
        slug: completedTasteJob.targetIdOrSlug,
        expectedInstanceUid: completedTasteJob.targetInstanceUid,
        expectedVersion: completedTasteJob.targetBaseVersion,
        patch: {
          summary: completedTasteJob.tasteDistillationResult.summary,
          tokens: { ...makeBaseTokens(), spacingScale: "airy" },
        },
      }),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });

    // Delete + recreate with same slug -> fresh instanceUid -> stale Diff throws ENTITY_INSTANCE_MISMATCH
    await h.vaultManager.deleteTaste(personalTaste.manifest.slug);
    await h.vaultManager.upsertTaste({
      slug: personalTaste.manifest.slug,
      name: "Recreated Same Slug",
      tokens: makeBaseTokens(),
    });
    await expect(
      h.vaultManager.applyTasteAiProposal({
        session,
        slug: completedTasteJob.targetIdOrSlug,
        expectedInstanceUid: completedTasteJob.targetInstanceUid,
        expectedVersion: 1,
        patch: {
          summary: completedTasteJob.tasteDistillationResult.summary,
          tokens: { ...makeBaseTokens(), spacingScale: "airy" },
        },
      }),
    ).rejects.toMatchObject({ code: "ENTITY_INSTANCE_MISMATCH" });
  });

  it("caps concurrency at 2, aborts all active AbortControllers on Vault switch, and retries only 429/5xx/timeout up to 4 attempts", async () => {
    // Part A: concurrency cap + abort on Vault switch
    let activeFetches = 0;
    let maxObservedConcurrency = 0;
    const seenSignals: AbortSignal[] = [];
    const stallGate = createDeferred<void>();

    const hA = await createAiHarness({
      maxConcurrency: 2,
      fetchImpl: async (_url, init) => {
        activeFetches += 1;
        maxObservedConcurrency = Math.max(maxObservedConcurrency, activeFetches);
        if (init?.signal) {
          seenSignals.push(init.signal);
        }
        try {
          await new Promise<void>((resolve, reject) => {
            if (init?.signal?.aborted) {
              reject(new DOMException("Aborted", "AbortError"));
              return;
            }
            init?.signal?.addEventListener(
              "abort",
              () => reject(new DOMException("Aborted", "AbortError")),
              { once: true },
            );
            void stallGate.promise.then(resolve);
          });
          return new Response("{}", { status: 200 });
        } finally {
          activeFetches -= 1;
        }
      },
    });

    await hA.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "gemini",
      apiKey: "AIza-concurrency-key",
      expectedOrigin: GEMINI_API_ORIGIN,
    });

    const png = await createSamplePng();
    const i1 = await hA.vaultManager.importImage({
      bytesBase64: png.toString("base64"),
      title: "1",
    });
    const i2 = await hA.vaultManager.importImage({
      bytesBase64: png.toString("base64"),
      title: "2",
    });
    const i3 = await hA.vaultManager.importImage({
      bytesBase64: png.toString("base64"),
      title: "3",
    });
    const sessionA = hA.vaultManager.getSessionRef();

    const j1 = await hA.aiJobManager.startImageAnalysis({
      session: sessionA,
      inspirationId: i1.inspiration.id,
    });
    const j2 = await hA.aiJobManager.startImageAnalysis({
      session: sessionA,
      inspirationId: i2.inspiration.id,
    });
    const j3 = await hA.aiJobManager.startImageAnalysis({
      session: sessionA,
      inspirationId: i3.inspiration.id,
    });

    await waitForCondition(() => seenSignals.length === 2);
    expect(maxObservedConcurrency).toBe(2);
    expect(hA.aiJobManager.listJobs().find((j) => j.jobId === j3.jobId)?.status).toBe("queued");

    // Switch Vault -> active signals abort immediately and all 3 jobs become cancelled
    await hA.vaultManager.open(hA.vaultBDir, { name: "Vault B", createIfMissing: true });
    expect(seenSignals.every((sig) => sig.aborted)).toBe(true);
    const cancelledJobIds = () =>
      new Set(
        hA.events
          .filter((e) => e.type === "ai:job:updated" && e.job.status === "cancelled")
          .map((e) => (e.type === "ai:job:updated" ? e.job.jobId : "")),
      );
    await waitForCondition(() =>
      [j1.jobId, j2.jobId, j3.jobId].every((id) => cancelledJobIds().has(id)),
    );
    expect(cancelledJobIds().size).toBeGreaterThanOrEqual(3);
    expect(hA.aiJobManager.listJobs()).toEqual([]);
    stallGate.resolve();

    // Part B: Retry only on 429/5xx/timeout up to 4 attempts; never retry on 401
    let attemptCount = 0;
    const hB = await createAiHarness({
      perRequestTimeoutMs: 60,
      maxJobDurationMs: 5_000,
      retryBaseDelayMs: 5,
      fetchImpl: async (_url, init) => {
        attemptCount += 1;
        if (attemptCount === 1) {
          return new Response("rate limited", { status: 429 });
        }
        if (attemptCount === 2) {
          return new Response("upstream error", { status: 503 });
        }
        if (attemptCount === 3) {
          // Hang until per-request 60ms timeout aborts
          await new Promise<void>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => reject(new DOMException("Aborted", "AbortError")),
              { once: true },
            );
          });
        }
        return new Response(
          JSON.stringify({
            candidates: [
              {
                finishReason: "STOP",
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        summary: "Recovered after 429/503/timeout",
                        suggestedTags: ["resilient"],
                        suggestedDimensions: ["layout"],
                        notes: "Succeeded on attempt 4",
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      },
    });

    await hB.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "gemini",
      apiKey: "AIza-retry-key",
      expectedOrigin: GEMINI_API_ORIGIN,
    });
    const retryInsp = await hB.vaultManager.importImage({
      bytesBase64: png.toString("base64"),
      title: "Retry Test",
    });
    const retryJob = await hB.aiJobManager.startImageAnalysis({
      session: hB.vaultManager.getSessionRef(),
      inspirationId: retryInsp.inspiration.id,
    });
    await waitForCondition(
      () =>
        hB.aiJobManager.listJobs().find((j) => j.jobId === retryJob.jobId)?.status === "succeeded",
    );
    expect(attemptCount).toBe(4);

    // 401 must NOT retry
    let authFailCalls = 0;
    const hC = await createAiHarness({
      retryBaseDelayMs: 5,
      fetchImpl: async () => {
        authFailCalls += 1;
        return new Response(JSON.stringify({ error: { message: "Unauthorized" } }), {
          status: 401,
        });
      },
    });
    await hC.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "gemini",
      apiKey: "AIza-bad-key",
      expectedOrigin: GEMINI_API_ORIGIN,
    });
    const authInsp = await hC.vaultManager.importImage({
      bytesBase64: png.toString("base64"),
      title: "Auth Fail",
    });
    const authFailJob = await hC.aiJobManager.startImageAnalysis({
      session: hC.vaultManager.getSessionRef(),
      inspirationId: authInsp.inspiration.id,
    });
    await waitForCondition(
      () =>
        hC.aiJobManager.listJobs().find((j) => j.jobId === authFailJob.jobId)?.status === "failed",
    );
    expect(authFailCalls).toBe(1);
  });

  it("keeps the per-attempt timeout and cancellation active while consuming a stalled response body", async () => {
    const png = await createSamplePng();
    const stalledBodyResponse = (signal: AbortSignal | null | undefined): Response => {
      const stream = new ReadableStream({
        start(controller) {
          const abort = () => controller.error(new DOMException("Aborted", "AbortError"));
          if (signal?.aborted) {
            abort();
            return;
          }
          signal?.addEventListener("abort", abort, { once: true });
        },
      });
      return new Response(stream, { status: 200 });
    };

    let stalledAttempts = 0;
    const hTimeout = await createAiHarness({
      perRequestTimeoutMs: 50,
      maxJobDurationMs: 2_000,
      retryBaseDelayMs: 5,
      fetchImpl: async (_url, init) => {
        stalledAttempts += 1;
        return stalledBodyResponse(init?.signal);
      },
    });
    await hTimeout.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "gemini",
      apiKey: "AIza-stalled-body-key",
      expectedOrigin: GEMINI_API_ORIGIN,
    });
    const timeoutInsp = await hTimeout.vaultManager.importImage({
      bytesBase64: png.toString("base64"),
      title: "Stalled Body Timeout",
    });
    const timeoutJob = await hTimeout.aiJobManager.startImageAnalysis({
      session: hTimeout.vaultManager.getSessionRef(),
      inspirationId: timeoutInsp.inspiration.id,
    });
    await waitForCondition(
      () =>
        hTimeout.aiJobManager.listJobs().find((job) => job.jobId === timeoutJob.jobId)?.status ===
        "failed",
      5_000,
    );
    expect(stalledAttempts).toBe(4);

    const seenSignals: AbortSignal[] = [];
    const hCancel = await createAiHarness({
      perRequestTimeoutMs: 5_000,
      maxJobDurationMs: 10_000,
      fetchImpl: async (_url, init) => {
        if (init?.signal) {
          seenSignals.push(init.signal);
        }
        return stalledBodyResponse(init?.signal);
      },
    });
    await hCancel.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "gemini",
      apiKey: "AIza-stalled-body-cancel-key",
      expectedOrigin: GEMINI_API_ORIGIN,
    });
    const cancelInsp = await hCancel.vaultManager.importImage({
      bytesBase64: png.toString("base64"),
      title: "Stalled Body Cancel",
    });
    const cancelJob = await hCancel.aiJobManager.startImageAnalysis({
      session: hCancel.vaultManager.getSessionRef(),
      inspirationId: cancelInsp.inspiration.id,
    });
    await waitForCondition(() => seenSignals.length === 1, 4_000);
    const cancelled = hCancel.aiJobManager.cancelJob(cancelJob.jobId);
    expect(cancelled.status).toBe("cancelled");
    expect(seenSignals[0]?.aborted).toBe(true);
  });

  it("[A-N5][B-1] direct vaultManager.close() aborts in-flight AI jobs and clearDemoBoard IPC enforces session", async () => {
    const closeSignals: AbortSignal[] = [];
    const closeGate = createDeferred<Response>();
    const h = await createAiHarness({
      fetchImpl: async (_url, init) => {
        if (init?.signal) {
          closeSignals.push(init.signal);
        }
        await new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
          void closeGate.promise.then(resolve);
        });
        return new Response("{}", { status: 200 });
      },
    });

    await h.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "gemini",
      apiKey: "AIza-close-abort-key",
      expectedOrigin: GEMINI_API_ORIGIN,
    });
    const png = await createSamplePng();
    const imported = await h.vaultManager.importImage({
      bytesBase64: png.toString("base64"),
      title: "Close Abort Test",
    });
    const session = h.vaultManager.getSessionRef();
    const job = await h.aiJobManager.startImageAnalysis({
      session,
      inspirationId: imported.inspiration.id,
    });
    await waitForCondition(() => closeSignals.length === 1);

    // [B-1] IPC clearDemoBoard requires strict session and rejects stale epoch
    const missingSessionRes = await h.invoke(IPC_CHANNELS.vault.clearDemoBoard, {});
    expect(missingSessionRes.ok).toBe(false);
    if (!missingSessionRes.ok) {
      expect(missingSessionRes.error.code).toBe("VALIDATION_ERROR");
    }

    const staleSessionRes = await h.invoke(IPC_CHANNELS.vault.clearDemoBoard, {
      session: {
        vaultInstanceKey: session.vaultInstanceKey,
        vaultEpoch: session.vaultEpoch + 10,
      },
    });
    expect(staleSessionRes.ok).toBe(false);
    if (!staleSessionRes.ok) {
      expect(staleSessionRes.error.code).toBe("VAULT_TARGET_MISMATCH");
    }

    const validClearRes = await h.invoke(IPC_CHANNELS.vault.clearDemoBoard, { session });
    expect(validClearRes.ok).toBe(true);

    // [R2-N1] IPC restoreDemoBoard requires expectedSession and rejects missing/stale session
    const missingRestoreRes = await h.invoke(IPC_CHANNELS.vault.restoreDemoBoard);
    expect(missingRestoreRes.ok).toBe(false);
    if (!missingRestoreRes.ok) {
      expect(missingRestoreRes.error.code).toBe("VALIDATION_ERROR");
    }

    const emptyRestoreRes = await h.invoke(IPC_CHANNELS.vault.restoreDemoBoard, {});
    expect(emptyRestoreRes.ok).toBe(false);
    if (!emptyRestoreRes.ok) {
      expect(emptyRestoreRes.error.code).toBe("VALIDATION_ERROR");
    }

    const staleRestoreRes = await h.invoke(IPC_CHANNELS.vault.restoreDemoBoard, {
      expectedSession: {
        vaultInstanceKey: session.vaultInstanceKey,
        vaultEpoch: session.vaultEpoch + 10,
      },
    });
    expect(staleRestoreRes.ok).toBe(false);
    if (!staleRestoreRes.ok) {
      expect(staleRestoreRes.error.code).toBe("VAULT_TARGET_MISMATCH");
    }

    const validRestoreRes = await h.invoke(IPC_CHANNELS.vault.restoreDemoBoard, {
      expectedSession: session,
    });
    expect(validRestoreRes.ok).toBe(true);

    // [A-N5] Direct close() (without switching to another vault) emits vault:closed and aborts AI job
    await h.vaultManager.close();
    expect(closeSignals[0]?.aborted).toBe(true);
    await waitForCondition(() =>
      h.events.some(
        (event) =>
          event.type === "ai:job:updated" &&
          event.job.jobId === job.jobId &&
          event.job.status === "cancelled",
      ),
    );
    expect(h.aiJobManager.listJobs()).toEqual([]);
    closeGate.resolve(new Response("{}", { status: 200 }));
  });

  it("[SPEC-B2] guarantees zero torn secret/origin writes, snapshot fail-closed on concurrent baseUrl race, and refuses legacy unbound credentials", async () => {
    let failAtomicSecretWrite = false;
    const seenRequests: Array<{ url: string; auth: string | null }> = [];
    const job1Hold = createDeferred<void>();
    let callNum = 0;

    const h = await createAiHarness({
      maxConcurrency: 1,
      secretStoreTestHooks: {
        beforeWriteAtomic: () => {
          if (failAtomicSecretWrite) {
            throw new BowerError("ATOMIC_WRITE_FAILED", "Injected secret store fault");
          }
        },
      },
      fetchImpl: async (url, init) => {
        callNum += 1;
        const headers = new Headers(init?.headers ?? {});
        seenRequests.push({
          url: String(url),
          auth: headers.get("authorization"),
        });
        if (callNum === 1) {
          await job1Hold.promise;
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    summary: "Origin safe",
                    suggestedTags: ["safe"],
                    suggestedDimensions: ["color"],
                    notes: "ok",
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });

    const png = await createSamplePng([60, 120, 220]);
    const insp1 = await h.vaultManager.importImage({
      bytesBase64: png.toString("base64"),
      title: "B2 Test One",
    });
    const insp2 = await h.vaultManager.importImage({
      bytesBase64: (await createSamplePng([200, 90, 40])).toString("base64"),
      title: "B2 Test Two",
    });

    // 1. Save origin A + key A cleanly, then fail atomic write while changing to origin B + key B
    await h.invoke(IPC_CHANNELS.ai.updateSettings, {
      activeProvider: "openai-compatible",
      openaiCompatible: { baseUrl: "https://origin-a.example.com/v1", model: "gpt-4.1-mini" },
    });
    const saveA = await h.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "openai-compatible",
      apiKey: "sk-key-alpha-1111",
      expectedOrigin: "https://origin-a.example.com",
    });
    expect(saveA.ok).toBe(true);

    await h.invoke(IPC_CHANNELS.ai.updateSettings, {
      openaiCompatible: { baseUrl: "https://origin-b.example.com/v1" },
    });
    failAtomicSecretWrite = true;
    const failedSaveB = await h.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "openai-compatible",
      apiKey: "sk-key-beta-2222",
      expectedOrigin: "https://origin-b.example.com",
    });
    expect(failedSaveB.ok).toBe(false);
    failAtomicSecretWrite = false;

    // Key A + boundOrigin A MUST remain intact byte-for-byte with zero partial overwrite
    const preserved = await h.secretStore.getAiCredentialForInternalUse("openai-compatible");
    expect(preserved).toMatchObject({
      apiKey: "sk-key-alpha-1111",
      boundOrigin: "https://origin-a.example.com",
    });

    // 2. Concurrent baseUrl change after job2 is queued blocks job2 inside executeJob (zero outbound leaks)
    await h.invoke(IPC_CHANNELS.ai.updateSettings, {
      openaiCompatible: { baseUrl: "https://origin-a.example.com/v1" },
    });
    const session = h.vaultManager.getSessionRef();
    const job1 = await h.aiJobManager.startImageAnalysis({
      session,
      inspirationId: insp1.inspiration.id,
    });
    const job2 = await h.aiJobManager.startImageAnalysis({
      session,
      inspirationId: insp2.inspiration.id,
    });

    await h.invoke(IPC_CHANNELS.ai.updateSettings, {
      openaiCompatible: { baseUrl: "https://evil-b.example.com/v1" },
    });
    job1Hold.resolve();

    await waitForCondition(
      () => h.aiJobManager.listJobs().find((j) => j.jobId === job1.jobId)?.status === "succeeded",
    );
    await waitForCondition(
      () => h.aiJobManager.listJobs().find((j) => j.jobId === job2.jobId)?.status === "failed",
    );
    expect(h.aiJobManager.listJobs().find((j) => j.jobId === job2.jobId)?.errorCode).toBe(
      "AI_ENDPOINT_ORIGIN_CHANGED",
    );
    expect(seenRequests.every((r) => r.url.startsWith("https://origin-a.example.com"))).toBe(true);
    expect(seenRequests.some((r) => r.auth?.includes("beta"))).toBe(false);

    // 3. Legacy unbound secret pre-seeded on disk fails closed with zero auto-bind and zero requests
    const callsBeforeLegacy = seenRequests.length;
    await h.invoke(IPC_CHANNELS.ai.updateSettings, {
      openaiCompatible: { baseUrl: "https://origin-a.example.com/v1" },
    });
    await fsp.writeFile(
      h.secretStore.filePath,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          entries: {
            "openai-compatible": {
              encryptedBase64: Buffer.from("enc:sk-legacy-raw-secret", "utf8").toString("base64"),
              updatedAt: new Date().toISOString(),
              keyHint: "sk-••••cret",
            },
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    await expect(
      h.secretStore.getAiCredentialForInternalUse("openai-compatible"),
    ).rejects.toMatchObject({ code: "AI_ENDPOINT_ORIGIN_CHANGED" });
    const legacyBlocked = await h.invoke<AiJobRecord>(IPC_CHANNELS.ai.startImageAnalysis, {
      session,
      inspirationId: insp1.inspiration.id,
    });
    expect(legacyBlocked.ok).toBe(false);
    if (!legacyBlocked.ok) {
      expect(legacyBlocked.error.code).toBe("AI_ENDPOINT_ORIGIN_CHANGED");
    }
    expect(seenRequests.length).toBe(callsBeforeLegacy);
  });

  it("[SPEC-B3b] prevents cross-vault instanceUid backfill on same-vaultId Vault B when vault switches during config resolve or evidence loop", async () => {
    let fetchCalls = 0;
    const h = await createAiHarness({
      fetchImpl: async () => {
        fetchCalls += 1;
        return new Response("{}", { status: 200 });
      },
    });

    await h.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "gemini",
      apiKey: "AIza-b3b-cross-vault-key",
      expectedOrigin: GEMINI_API_ORIGIN,
    });

    const png1 = await createSamplePng([25, 95, 190]);
    const png2 = await createSamplePng([215, 75, 45]);
    const insp1 = await h.vaultManager.importImage({
      bytesBase64: png1.toString("base64"),
      title: "Legacy One",
    });
    const insp2 = await h.vaultManager.importImage({
      bytesBase64: png2.toString("base64"),
      title: "Legacy Two",
    });
    await h.vaultManager.upsertTaste({
      slug: "my-taste",
      name: "Shared Taste",
      tokens: makeBaseTokens(),
    });

    // Strip instanceUid on disk so both Vault A and same-vaultId Vault B start in legacy Phase 0 shape
    const stripInstanceUid = async (filePath: string) => {
      const parsed = JSON.parse(await fsp.readFile(filePath, "utf8")) as Record<string, unknown>;
      delete parsed.instanceUid;
      await fsp.writeFile(filePath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
    };
    const insp1Rel = path.join("inspirations", "meta", `${insp1.inspiration.id}.json`);
    const insp2Rel = path.join("inspirations", "meta", `${insp2.inspiration.id}.json`);
    const tasteRel = path.join("tastes", "my-taste", "manifest.json");
    await stripInstanceUid(path.join(h.vaultDir, insp1Rel));
    await stripInstanceUid(path.join(h.vaultDir, insp2Rel));
    await stripInstanceUid(path.join(h.vaultDir, tasteRel));

    await fsp.cp(h.vaultDir, h.vaultBDir, { recursive: true });
    const baselineBInsp1 = await fsp.readFile(path.join(h.vaultBDir, insp1Rel));
    const baselineBInsp2 = await fsp.readFile(path.join(h.vaultBDir, insp2Rel));
    const baselineBTaste = await fsp.readFile(path.join(h.vaultBDir, tasteRel));

    // Reopen Vault A with legacy un-UID'd files loaded
    await h.vaultManager.open(h.vaultDir, { createIfMissing: false });
    const sessionA1 = h.vaultManager.getSessionRef();

    // Case 1: switch to same-vaultId Vault B right while resolveProviderConfig reads AI settings
    const settingsSpy = vi.spyOn(h.settingsStore, "getAiSettings");
    settingsSpy.mockImplementationOnce(async () => {
      const res = await AppSettingsStore.prototype.getAiSettings.call(h.settingsStore);
      await h.vaultManager.open(h.vaultBDir, { createIfMissing: false });
      return res;
    });

    await expect(
      h.aiJobManager.startImageAnalysis({
        session: sessionA1,
        inspirationId: insp1.inspiration.id,
      }),
    ).rejects.toMatchObject({ code: "VAULT_TARGET_MISMATCH" });
    expect((await fsp.readFile(path.join(h.vaultBDir, insp1Rel))).equals(baselineBInsp1)).toBe(
      true,
    );
    expect(fetchCalls).toBe(0);

    // Case 2: reopen Vault A, then switch to same-vaultId Vault B mid-evidence loop during startTasteDistillation
    await h.vaultManager.open(h.vaultDir, { createIfMissing: false });
    const sessionA2 = h.vaultManager.getSessionRef();
    const origEnsure = h.vaultManager.ensureEntityInstanceUid.bind(h.vaultManager);
    let ensureCalls = 0;
    const ensureSpy = vi
      .spyOn(h.vaultManager, "ensureEntityInstanceUid")
      .mockImplementation((async (
        entityType: "inspiration" | "taste",
        idOrSlug: string,
        opts?: { rejectDemoForAi?: boolean; session?: VaultSessionRef },
      ) => {
        ensureCalls += 1;
        if (ensureCalls === 3) {
          await h.vaultManager.open(h.vaultBDir, { createIfMissing: false });
        }
        return origEnsure(entityType as never, idOrSlug, opts as never);
      }) as never);

    try {
      await expect(
        h.aiJobManager.startTasteDistillation({
          session: sessionA2,
          tasteSlug: "my-taste",
          inspirationIds: [insp1.inspiration.id, insp2.inspiration.id],
        }),
      ).rejects.toMatchObject({ code: "VAULT_TARGET_MISMATCH" });
    } finally {
      ensureSpy.mockRestore();
    }

    expect((await fsp.readFile(path.join(h.vaultBDir, insp1Rel))).equals(baselineBInsp1)).toBe(
      true,
    );
    expect((await fsp.readFile(path.join(h.vaultBDir, insp2Rel))).equals(baselineBInsp2)).toBe(
      true,
    );
    expect((await fsp.readFile(path.join(h.vaultBDir, tasteRel))).equals(baselineBTaste)).toBe(
      true,
    );
    expect(fetchCalls).toBe(0);
  });

  it("[SPEC-R2-2] blocks key save when expectedOrigin mismatches persisted config after failed endpoint switch and serializes concurrent settings/key mutations", async () => {
    const seenRequests: Array<{ url: string; auth: string | null }> = [];
    const h = await createAiHarness({
      fetchImpl: async (url, init) => {
        const headers = new Headers(init?.headers ?? {});
        seenRequests.push({
          url: String(url),
          auth: headers.get("authorization"),
        });
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    summary: "Origin A clean analysis",
                    suggestedTags: ["clean"],
                    suggestedDimensions: ["color"],
                    notes: "ok",
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        );
      },
    });

    await h.invoke(IPC_CHANNELS.ai.updateSettings, {
      activeProvider: "openai-compatible",
      openaiCompatible: {
        baseUrl: "https://origin-a.example.com/v1",
        model: "gpt-4.1-mini",
        allowLocalLoopback: false,
      },
    });
    const saveKeyA = await h.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "openai-compatible",
      apiKey: "sk-key-for-a-1111",
      expectedOrigin: "https://origin-a.example.com",
    });
    expect(saveKeyA.ok).toBe(true);

    // Attempt switch to loopback endpoint B without allowLocalLoopback -> MUST fail; config stays A
    const failedSwitchB = await h.invoke(IPC_CHANNELS.ai.updateSettings, {
      openaiCompatible: {
        baseUrl: "http://127.0.0.1:11434/v1",
      },
    });
    expect(failedSwitchB.ok).toBe(false);

    // Caller tries saving key for B against failed switch -> rejected with AI_ENDPOINT_ORIGIN_CHANGED, zero overwrite
    const rejectedKeyForB = await h.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "openai-compatible",
      apiKey: "sk-secret-for-b-9999",
      expectedOrigin: "http://127.0.0.1:11434",
    });
    expect(rejectedKeyForB.ok).toBe(false);
    if (!rejectedKeyForB.ok) {
      expect(rejectedKeyForB.error.code).toBe("AI_ENDPOINT_ORIGIN_CHANGED");
    }

    const storedAfterReject =
      await h.secretStore.getAiCredentialForInternalUse("openai-compatible");
    expect(storedAfterReject).toMatchObject({
      apiKey: "sk-key-for-a-1111",
      boundOrigin: "https://origin-a.example.com",
    });

    const png = await createSamplePng([60, 140, 220]);
    const insp = await h.vaultManager.importImage({
      bytesBase64: png.toString("base64"),
      title: "Origin Verify Image",
    });
    const jobRes = await h.invoke<AiJobRecord>(IPC_CHANNELS.ai.startImageAnalysis, {
      session: h.vaultManager.getSessionRef(),
      inspirationId: insp.inspiration.id,
    });
    expect(jobRes.ok).toBe(true);
    if (!jobRes.ok) throw new Error("Expected job");
    await waitForCondition(
      () =>
        h.aiJobManager.listJobs().find((j) => j.jobId === jobRes.data.jobId)?.status ===
        "succeeded",
    );
    expect(seenRequests).toHaveLength(1);
    expect(seenRequests[0]).toMatchObject({
      url: "https://origin-a.example.com/v1/chat/completions",
      auth: "Bearer sk-key-for-a-1111",
    });

    // Concurrent race between updateSettings(B) and setAiApiKey(expectedOrigin: A): serialized cleanly
    const [raceUpdateRes, raceKeyRes] = await Promise.all([
      h.invoke(IPC_CHANNELS.ai.updateSettings, {
        openaiCompatible: {
          baseUrl: "https://origin-b.example.com/v1",
        },
      }),
      h.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
        provider: "openai-compatible",
        apiKey: "sk-race-for-a-only",
        expectedOrigin: "https://origin-a.example.com",
      }),
    ]);
    expect(raceUpdateRes.ok).toBe(true);
    if (raceKeyRes.ok) {
      // Ran strictly BEFORE updateSettings(B), so stored credential MUST be bound to A and rejected for B
      await expect(
        h.secretStore.getAiCredentialForInternalUse("openai-compatible"),
      ).resolves.toMatchObject({
        apiKey: "sk-race-for-a-only",
        boundOrigin: "https://origin-a.example.com",
      });
    } else {
      // Ran strictly AFTER updateSettings(B), so rejected as origin mismatch
      expect(raceKeyRes.error.code).toBe("AI_ENDPOINT_ORIGIN_CHANGED");
    }
    const postRaceJob = await h.invoke<AiJobRecord>(IPC_CHANNELS.ai.startImageAnalysis, {
      session: h.vaultManager.getSessionRef(),
      inspirationId: insp.inspiration.id,
    });
    expect(postRaceJob.ok).toBe(false);
    if (!postRaceJob.ok) {
      expect(postRaceJob.error.code).toBe("AI_ENDPOINT_ORIGIN_CHANGED");
    }
    expect(seenRequests.every((r) => r.url.startsWith("https://origin-a.example.com"))).toBe(true);
  });

  it("[SPEC-R3-2] keeps Origin A credentials clean and never leaks B key to A after failed B switch and cross-page Settings reload", async () => {
    const sentRequests: Array<{ url: string; auth: string | null }> = [];
    const h = await createAiHarness({
      fetchImpl: async (url, init) => {
        const headers = new Headers(init?.headers ?? {});
        sentRequests.push({ url: String(url), auth: headers.get("authorization") });
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    summary: "Clean Origin A response",
                    suggestedTags: ["a"],
                    suggestedDimensions: ["color"],
                    notes: "ok",
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        );
      },
    });

    await h.invoke(IPC_CHANNELS.ai.updateSettings, {
      activeProvider: "openai-compatible",
      openaiCompatible: {
        baseUrl: "https://origin-a.example.com/v1",
        model: "gpt-4.1-mini",
        allowLocalLoopback: false,
      },
    });
    const saveCanonicalA = await h.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "openai-compatible",
      apiKey: "sk-canonical-origin-a-0001",
      expectedOrigin: "https://origin-a.example.com",
    });
    expect(saveCanonicalA.ok).toBe(true);

    // User blurs disallowed Origin B -> rejected; settings stay on Origin A
    const failedB = await h.invoke(IPC_CHANNELS.ai.updateSettings, {
      openaiCompatible: { baseUrl: "http://127.0.0.1:11434/v1" },
    });
    expect(failedB.ok).toBe(false);

    // Even if a stale B-bound draft attempted IPC save after returning to Settings (showing A), IPC rejects origin mismatch
    const staleBRes = await h.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "openai-compatible",
      apiKey: "sk-secret-for-b-leak-test",
      expectedOrigin: "http://127.0.0.1:11434",
    });
    expect(staleBRes.ok).toBe(false);
    if (!staleBRes.ok) {
      expect(staleBRes.error.code).toBe("AI_ENDPOINT_ORIGIN_CHANGED");
    }

    const png = await createSamplePng([85, 135, 225]);
    const insp = await h.vaultManager.importImage({
      bytesBase64: png.toString("base64"),
      title: "R3-2 Origin A Leak Guard",
    });
    const jobRes = await h.invoke<AiJobRecord>(IPC_CHANNELS.ai.startImageAnalysis, {
      session: h.vaultManager.getSessionRef(),
      inspirationId: insp.inspiration.id,
    });
    expect(jobRes.ok).toBe(true);
    if (!jobRes.ok) throw new Error("Expected AI job");
    await waitForCondition(
      () =>
        h.aiJobManager.listJobs().find((j) => j.jobId === jobRes.data.jobId)?.status ===
        "succeeded",
    );

    expect(sentRequests).toEqual([
      {
        url: "https://origin-a.example.com/v1/chat/completions",
        auth: "Bearer sk-canonical-origin-a-0001",
      },
    ]);
    expect(sentRequests.some((r) => r.auth?.includes("sk-secret-for-b-leak-test"))).toBe(false);
  });
});

const VALID_COMPONENT_CODE = [
  'import { useState } from "react";',
  "",
  "export default function Component() {",
  "  const [active, setActive] = useState(false);",
  '  const label = active ? "开" : "关";',
  "  return (",
  '    <button type="button" onClick={() => setActive((value) => !value)}>',
  "      {label}",
  "    </button>",
  "  );",
  "}",
  "",
].join("\n");

const REFINED_COMPONENT_CODE = [
  'import { useState } from "react";',
  "",
  "export default function Component() {",
  "  const [active, setActive] = useState(false);",
  '  const label = active ? "开" : "关";',
  "  return (",
  '    <button type="button" data-compact="true" onClick={() => setActive((value) => !value)}>',
  "      {label}",
  "    </button>",
  "  );",
  "}",
  "",
].join("\n");

function buildComponentJobPayload(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    summary: "AI 磁吸按钮",
    code: VALID_COMPONENT_CODE,
    runtimeDeps: ["react"],
    previewParams: {
      viewport: { width: 720, height: 420 },
      background: "taste",
      scale: 1,
      defaultProps: { label: "立即体验" },
      autoplay: true,
      respectReducedMotion: true,
    },
    aestheticTags: ["弹性", "暗色高光"],
    designNotes: "柔和回弹与分层高光",
    ...overrides,
  };
}

function buildRefineJobPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...buildComponentJobPayload({
      code: REFINED_COMPONENT_CODE,
      summary: "AI 磁吸按钮 · 紧凑版",
      aestheticTags: ["克制", "暗色高光"],
      designNotes: "保持弹性并收敛圆角",
    }),
    changeSummary: "缩小圆角并降低回弹幅度",
    ...overrides,
  };
}

function buildGeminiJobResponse(text: string, finishReason = "STOP"): Response {
  return new Response(
    JSON.stringify({
      candidates: [{ finishReason, content: { parts: [{ text }] } }],
    }),
    { status: 200 },
  );
}

function readGeminiRequestBody(init?: RequestInit): {
  prompt: string;
  inlineDataCount: number;
  generationConfig: Record<string, unknown>;
} {
  const body = JSON.parse(String(init?.body ?? "{}")) as {
    contents?: Array<{ parts?: Array<Record<string, unknown>> }>;
    generationConfig?: Record<string, unknown>;
  };
  const parts = body.contents?.[0]?.parts ?? [];
  let prompt = "";
  let inlineDataCount = 0;
  for (const part of parts) {
    if (typeof part.text === "string") {
      prompt += `${part.text}\n`;
    }
    if (part.inlineData) {
      inlineDataCount += 1;
    }
  }
  return {
    prompt,
    inlineDataCount,
    generationConfig: body.generationConfig ?? {},
  };
}

function asciiBytes(value: string): number[] {
  return Array.from(value, (char) => char.charCodeAt(0));
}

function makeMp4Fixture(majorBrand = "isom"): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0, 0, 0, 20], 0);
  bytes.set(asciiBytes("ftyp"), 4);
  bytes.set(asciiBytes(majorBrand), 8);
  bytes.set([0, 0, 0, 0], 12);
  bytes.set(asciiBytes(majorBrand), 16);
  return bytes;
}

async function createSampleJpeg(): Promise<Uint8Array> {
  const buffer = await sharp({
    create: {
      width: 64,
      height: 48,
      channels: 3,
      background: { r: 40, g: 80, b: 160 },
    },
  })
    .jpeg({ quality: 80 })
    .toBuffer();
  return new Uint8Array(buffer);
}

describe("Track C component AI jobs: replication, refine, apply and taste memory", () => {
  it("runs the full loop: replicate -> listJob trim -> apply version+1 -> refine -> tags enter next prompt", async () => {
    const prompts: string[] = [];
    let modelCall = 0;
    const h = await createAiHarness({
      fetchImpl: async (_input, init) => {
        prompts.push(readGeminiRequestBody(init).prompt);
        modelCall += 1;
        if (modelCall === 2) {
          return buildGeminiJobResponse(JSON.stringify(buildRefineJobPayload()));
        }
        return buildGeminiJobResponse(JSON.stringify(buildComponentJobPayload()));
      },
    });
    await h.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "gemini",
      apiKey: "AIza-component-loop",
      expectedOrigin: GEMINI_API_ORIGIN,
    });
    const png = await createSamplePng([20, 120, 230]);
    const imported = await h.vaultManager.importImage({
      bytesBase64: png.toString("base64"),
      title: "发光按钮参考",
    });
    await h.vaultManager.upsertTaste({
      slug: "my-taste",
      name: "个人风格",
      tokens: makeBaseTokens() as DesignTokensDtcgInput as never,
      summary: "克制高光",
      tags: ["暗色"],
    });
    const existing = await h.vaultManager.upsertComponent({
      slug: "studio-button",
      name: "磁吸按钮",
      category: "micro-interaction",
      runtimeDeps: ["react"],
      sourceInspirationIds: [imported.inspiration.id],
      code: VALID_COMPONENT_CODE,
    });
    const session = h.vaultManager.getSessionRef();
    const vaultEvents: VaultEvent[] = [];
    const unsubscribeVaultEvents = h.vaultManager.onVaultEvent((event) => {
      vaultEvents.push(event);
    });

    const startRes = await h.invoke<AiJobRecord>(IPC_CHANNELS.ai.startComponentReplication, {
      session,
      sourceInspirationIds: [imported.inspiration.id],
      brief: "做一个吸光且带弹性的暗色按钮",
      tasteSlug: "my-taste",
      targetSlug: "studio-button",
      expectedInstanceUid: existing.meta.instanceUid,
      expectedVersion: existing.meta.version,
    });
    expect(startRes.ok).toBe(true);
    if (!startRes.ok) throw new Error("Expected replication job");
    const replicationJob = startRes.data;
    await waitForCondition(
      () => h.aiJobManager.listJobs({ kind: "component-replication" })[0]?.status === "succeeded",
    );
    expect(prompts[0]).toContain("做一个吸光且带弹性的暗色按钮");
    expect(prompts[0]).toContain("发光按钮参考");
    expect(prompts[0]).toContain("个人风格");

    const listed = h.aiJobManager.listJobs({ kind: "component-replication" });
    expect(listed[0]?.componentReplicationResult?.summary).toBe("AI 磁吸按钮");
    expect(listed[0]?.componentReplicationResult?.code).toBe(AI_JOB_LIST_PLACEHOLDER_CODE);
    expect(JSON.stringify(listed)).not.toContain("useState(false)");
    expect(JSON.stringify(listed).length).toBeLessThan(4096);
    const resolved = h.aiJobManager.getComponentProposalForApply(replicationJob.jobId);
    expect(resolved.proposal.code).toBe(VALID_COMPONENT_CODE);

    const applyRes = await h.invoke<ComponentDetail>(IPC_CHANNELS.components.applyAiProposal, {
      session,
      proposalId: replicationJob.jobId,
    });
    expect(applyRes.ok).toBe(true);
    if (!applyRes.ok) throw new Error("Expected apply result");
    const applied = applyRes.data;
    expect(applied.meta.version).toBe(2);
    expect(applied.meta.instanceUid).toBe(existing.meta.instanceUid);
    expect(applied.meta.origin).toBe("ai-replicate");
    expect(applied.meta.tags).toEqual(["弹性", "暗色高光"]);
    expect(applied.meta.tasteSlug).toBe("my-taste");
    expect(applied.meta.aiReplication).toMatchObject({
      provider: "gemini",
      model: "gemini-2.5-flash",
      promptVersion: "component-v1",
      brief: "做一个吸光且带弹性的暗色按钮",
      baseComponentSlug: "studio-button",
      baseComponentVersion: 1,
      jobId: replicationJob.jobId,
      sourceInspirationIds: [imported.inspiration.id],
    });
    expect(applied.meta.aiReplication?.promptHash).toMatch(/^[0-9a-f]{64}$/);
    expect(applied.code).toBe(VALID_COMPONENT_CODE);
    expect(
      vaultEvents.some(
        (event) => event.type === "component:upserted" && event.component.slug === "studio-button",
      ),
    ).toBe(true);
    unsubscribeVaultEvents();

    const staleApply = await h.invoke<ComponentDetail>(IPC_CHANNELS.components.applyAiProposal, {
      session,
      proposalId: replicationJob.jobId,
      expectedVersion: 1,
    });
    expect(staleApply.ok).toBe(false);
    if (!staleApply.ok) {
      expect(staleApply.error.code).toBe("VERSION_CONFLICT");
    }
    const wrongInstanceApply = await h.invoke<ComponentDetail>(
      IPC_CHANNELS.components.applyAiProposal,
      {
        session,
        proposalId: replicationJob.jobId,
        expectedInstanceUid: "0b9d5f1e-7a0a-4e2e-9e95-6a2f0f2a2c11",
      },
    );
    expect(wrongInstanceApply.ok).toBe(false);
    if (!wrongInstanceApply.ok) {
      expect(wrongInstanceApply.error.code).toBe("ENTITY_INSTANCE_MISMATCH");
    }

    const refineStart = await h.invoke<AiJobRecord>(IPC_CHANNELS.ai.startComponentRefine, {
      session,
      componentSlug: "studio-button",
      instruction: "把按钮做得更克制，减小圆角",
      expectedInstanceUid: applied.meta.instanceUid,
      expectedVersion: 2,
    });
    expect(refineStart.ok).toBe(true);
    if (!refineStart.ok) throw new Error("Expected refine job");
    await waitForCondition(
      () => h.aiJobManager.listJobs({ kind: "component-refine" })[0]?.status === "succeeded",
    );
    expect(prompts[1]).toContain("把按钮做得更克制，减小圆角");
    expect(prompts[1]).toContain("useState(false)");
    expect(prompts[1]).toContain("previewParams");
    expect(prompts[1]).toContain("弹性");

    const refineApply = await h.invoke<ComponentDetail>(IPC_CHANNELS.components.applyAiProposal, {
      session,
      proposalId: refineStart.data.jobId,
    });
    expect(refineApply.ok).toBe(true);
    if (!refineApply.ok) throw new Error("Expected refine apply");
    expect(refineApply.data.meta.version).toBe(3);
    expect(refineApply.data.meta.tags).toEqual(["弹性", "暗色高光", "克制"]);
    expect(refineApply.data.meta.aiReplication?.baseComponentVersion).toBe(2);
    expect(refineApply.data.code).toBe(REFINED_COMPONENT_CODE);

    const nextStart = await h.invoke<AiJobRecord>(IPC_CHANNELS.ai.startComponentReplication, {
      session,
      sourceInspirationIds: [imported.inspiration.id],
      brief: "基于已沉淀的审美标签继续做一版按钮",
      tasteSlug: "my-taste",
      targetSlug: "studio-button",
      expectedVersion: 3,
    });
    expect(nextStart.ok).toBe(true);
    await waitForCondition(
      () =>
        h.aiJobManager.listJobs({ kind: "component-replication" })[0]?.jobId !==
          replicationJob.jobId &&
        h.aiJobManager.listJobs({ kind: "component-replication" })[0]?.status === "succeeded",
    );
    expect(prompts[2]).toContain("基于已沉淀的审美标签继续做一版按钮");
    expect(prompts[2]).toContain("已采纳组件审美标签频次");
    expect(prompts[2]).toContain("克制");
    expect(prompts[2]).toContain("暗色高光");
  });

  it("rejects demo assets, demo apply targets, stale locks and session mismatches", async () => {
    const h = await createAiHarness({
      fetchImpl: async () => buildGeminiJobResponse(JSON.stringify(buildComponentJobPayload())),
      previewCompiler: { compileSmoke: async () => ({ warnings: [] }) },
    });
    await h.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "gemini",
      apiKey: "AIza-component-guards",
      expectedOrigin: GEMINI_API_ORIGIN,
    });
    const png = await createSamplePng([60, 130, 210]);
    const demoInsp = await h.vaultManager.importImage({
      bytesBase64: png.toString("base64"),
      title: "Demo Inspiration",
      isDemo: true,
    });
    const personalInsp = await h.vaultManager.importImage({
      bytesBase64: png.toString("base64"),
      title: "Personal Inspiration",
    });
    const session = h.vaultManager.getSessionRef();

    await expect(
      h.aiJobManager.startComponentReplication({
        session,
        sourceInspirationIds: [demoInsp.inspiration.id],
        brief: "demo source",
      }),
    ).rejects.toMatchObject({ code: "DEMO_ASSET_READONLY_FOR_AI" });

    const demoComponent = await h.vaultManager.upsertComponent({
      slug: "demo-button",
      name: "Demo Button",
      category: "micro-interaction",
      isDemo: true,
      code: VALID_COMPONENT_CODE,
    });
    await expect(
      h.aiJobManager.startComponentRefine({
        session,
        componentSlug: demoComponent.meta.slug,
        instruction: "demo refine",
      }),
    ).rejects.toMatchObject({ code: "DEMO_ASSET_READONLY_FOR_AI" });
    await expect(
      h.aiJobManager.startComponentReplication({
        session,
        sourceInspirationIds: [personalInsp.inspiration.id],
        brief: "demo target",
        targetSlug: demoComponent.meta.slug,
      }),
    ).rejects.toMatchObject({ code: "DEMO_ASSET_READONLY_FOR_AI" });

    const startRes = await h.invoke<AiJobRecord>(IPC_CHANNELS.ai.startComponentReplication, {
      session,
      sourceInspirationIds: [personalInsp.inspiration.id],
      brief: "生成新组件",
    });
    expect(startRes.ok).toBe(true);
    if (!startRes.ok) throw new Error("Expected new component job");
    const job = startRes.data;
    await waitForCondition(
      () => h.aiJobManager.listJobs({ kind: "component-replication" })[0]?.status === "succeeded",
    );
    expect(job.targetIdOrSlug).toMatch(/^ai-component-/);
    await h.vaultManager.upsertComponent({
      slug: job.targetIdOrSlug,
      name: "Demo Override",
      category: "micro-interaction",
      isDemo: true,
      code: VALID_COMPONENT_CODE,
    });
    const demoApply = await h.invoke<ComponentDetail>(IPC_CHANNELS.components.applyAiProposal, {
      session,
      proposalId: job.jobId,
    });
    expect(demoApply.ok).toBe(false);
    if (!demoApply.ok) {
      expect(demoApply.error.code).toBe("DEMO_ASSET_READONLY_FOR_AI");
    }

    const otherSession = {
      vaultInstanceKey: "b".repeat(64),
      vaultEpoch: 9,
    };
    const sessionMismatch = await h.invoke<ComponentDetail>(
      IPC_CHANNELS.components.applyAiProposal,
      {
        session: otherSession,
        proposalId: job.jobId,
      },
    );
    expect(sessionMismatch.ok).toBe(false);
    if (!sessionMismatch.ok) {
      expect(sessionMismatch.error.code).toBe("VAULT_TARGET_MISMATCH");
    }

    const locked = await h.vaultManager.upsertComponent({
      slug: "locked-button",
      name: "Locked Button",
      category: "micro-interaction",
      runtimeDeps: ["react"],
      code: VALID_COMPONENT_CODE,
    });
    const staleStart = await h.invoke<AiJobRecord>(IPC_CHANNELS.ai.startComponentReplication, {
      session,
      sourceInspirationIds: [personalInsp.inspiration.id],
      brief: "锁定测试",
      targetSlug: locked.meta.slug,
      expectedVersion: 99,
    });
    expect(staleStart.ok).toBe(false);
    if (!staleStart.ok) {
      expect(staleStart.error.code).toBe("VERSION_CONFLICT");
    }
    const staleInstance = await h.invoke<AiJobRecord>(IPC_CHANNELS.ai.startComponentReplication, {
      session,
      sourceInspirationIds: [personalInsp.inspiration.id],
      brief: "锁定测试",
      targetSlug: locked.meta.slug,
      expectedInstanceUid: "0b9d5f1e-7a0a-4e2e-9e95-6a2f0f2a2c11",
    });
    expect(staleInstance.ok).toBe(false);
    if (!staleInstance.ok) {
      expect(staleInstance.error.code).toBe("ENTITY_INSTANCE_MISMATCH");
    }
  });

  it("blocks boundOrigin drift and redirects for component jobs, and cancels on Vault switch", async () => {
    let fetchCalls = 0;
    const h = await createAiHarness({
      fetchImpl: async () => {
        fetchCalls += 1;
        return buildGeminiJobResponse(JSON.stringify(buildComponentJobPayload()));
      },
      previewCompiler: { compileSmoke: async () => ({ warnings: [] }) },
    });
    await h.invoke(IPC_CHANNELS.ai.updateSettings, {
      activeProvider: "openai-compatible",
      openaiCompatible: { baseUrl: "https://origin-a.example.com/v1", model: "gpt-4.1-mini" },
    });
    await h.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "openai-compatible",
      apiKey: "sk-component-origin-a",
      expectedOrigin: "https://origin-a.example.com",
    });
    await h.vaultManager.importImage({
      bytesBase64: (await createSamplePng()).toString("base64"),
      title: "A",
    });
    const session = h.vaultManager.getSessionRef();
    const insp = h.vaultManager.listInspirations()[0];
    if (!insp) throw new Error("Expected inspiration");
    await h.invoke(IPC_CHANNELS.ai.updateSettings, {
      openaiCompatible: { baseUrl: "https://origin-b.example.com/v1" },
    });
    const blocked = await h.invoke<AiJobRecord>(IPC_CHANNELS.ai.startComponentReplication, {
      session,
      sourceInspirationIds: [insp.id],
      brief: "origin block",
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error.code).toBe("AI_ENDPOINT_ORIGIN_CHANGED");
    }
    expect(fetchCalls).toBe(0);

    const redirectHarness = await createAiHarness({
      fetchImpl: async () => new Response("", { status: 302 }),
      previewCompiler: { compileSmoke: async () => ({ warnings: [] }) },
    });
    await redirectHarness.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "gemini",
      apiKey: "AIza-redirect",
      expectedOrigin: GEMINI_API_ORIGIN,
    });
    const redirectInsp = await redirectHarness.vaultManager.importImage({
      bytesBase64: (await createSamplePng()).toString("base64"),
      title: "Redirect",
    });
    const redirectStart = await redirectHarness.invoke<AiJobRecord>(
      IPC_CHANNELS.ai.startComponentReplication,
      {
        session: redirectHarness.vaultManager.getSessionRef(),
        sourceInspirationIds: [redirectInsp.inspiration.id],
        brief: "redirect block",
      },
    );
    expect(redirectStart.ok).toBe(true);
    if (!redirectStart.ok) throw new Error("Expected redirect job");
    await waitForCondition(
      () =>
        redirectHarness.aiJobManager
          .listJobs()
          .find((job) => job.jobId === redirectStart.data.jobId)?.status === "failed",
    );
    const failedJob = redirectHarness.aiJobManager
      .listJobs()
      .find((job) => job.jobId === redirectStart.data.jobId);
    expect(failedJob?.errorCode).toBe("EXTERNAL_URL_BLOCKED");

    const started = createDeferred<void>();
    const release = createDeferred<void>();
    const seenSignals: AbortSignal[] = [];
    const cancelHarness = await createAiHarness({
      fetchImpl: async (_url, init) => {
        if (init?.signal) {
          seenSignals.push(init.signal);
        }
        started.resolve();
        await new Promise<void>((resolve, reject) => {
          if (init?.signal?.aborted) {
            reject(new DOMException("Aborted", "AbortError"));
            return;
          }
          init?.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
          void release.promise.then(resolve);
        });
        return buildGeminiJobResponse(JSON.stringify(buildComponentJobPayload()));
      },
      previewCompiler: { compileSmoke: async () => ({ warnings: [] }) },
    });
    await cancelHarness.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "gemini",
      apiKey: "AIza-cancel",
      expectedOrigin: GEMINI_API_ORIGIN,
    });
    const cancelInsp = await cancelHarness.vaultManager.importImage({
      bytesBase64: (await createSamplePng()).toString("base64"),
      title: "Cancel",
    });
    const cancelJob = await cancelHarness.aiJobManager.startComponentReplication({
      session: cancelHarness.vaultManager.getSessionRef(),
      sourceInspirationIds: [cancelInsp.inspiration.id],
      brief: "运行中切库",
    });
    await started.promise;
    await cancelHarness.vaultManager.open(cancelHarness.vaultBDir, {
      name: "Vault B",
      createIfMissing: true,
    });
    expect(seenSignals.every((signal) => signal.aborted)).toBe(true);
    await waitForCondition(() =>
      cancelHarness.events.some(
        (event) =>
          event.type === "ai:job:updated" &&
          event.job.jobId === cancelJob.jobId &&
          event.job.status === "cancelled",
      ),
    );
    expect(cancelHarness.aiJobManager.listJobs()).toEqual([]);
    release.resolve();
  });

  it("reuses Track A video keyframes and rejects source plans above the 8-image budget", async () => {
    const jpeg = await createSampleJpeg();
    const videoCalls: Array<{
      absPath: string;
      keyframeCount: number;
      sessionKey: string;
      mimeType: string;
    }> = [];
    let modelCalls = 0;
    let lastInlineData = 0;
    const h = await createAiHarness({
      fetchImpl: async (_input, init) => {
        modelCalls += 1;
        lastInlineData = readGeminiRequestBody(init).inlineDataCount;
        return buildGeminiJobResponse(JSON.stringify(buildComponentJobPayload()));
      },
      previewCompiler: { compileSmoke: async () => ({ warnings: [] }) },
      videoKeyframeExtractor: async (input) => {
        videoCalls.push({
          absPath: input.absPath,
          keyframeCount: input.keyframeCount,
          sessionKey: input.sessionKey,
          mimeType: input.mimeType,
        });
        const count = 1 + input.keyframeCount;
        return {
          frames: Array.from({ length: count }, (_value, index) => ({
            timeMs: index * 500,
            jpeg,
          })),
        };
      },
    });
    h.vaultManager.setVideoPosterExtractor(async () => ({
      width: 320,
      height: 180,
      durationMs: 4000,
      hasAudio: false,
      posterJpeg: jpeg,
    }));
    await h.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "gemini",
      apiKey: "AIza-video",
      expectedOrigin: GEMINI_API_ORIGIN,
    });
    const clipPath = path.join(h.root, "clip-a.mp4");
    await fsp.writeFile(clipPath, makeMp4Fixture("isom"));
    const importedVideo = await h.vaultManager.importMedia({
      filePath: clipPath,
      title: "视频灵感",
    });
    const session = h.vaultManager.getSessionRef();
    const startRes = await h.invoke<AiJobRecord>(IPC_CHANNELS.ai.startComponentReplication, {
      session,
      sourceInspirationIds: [importedVideo.inspiration.id],
      brief: "用视频关键帧复刻微交互",
    });
    expect(startRes.ok).toBe(true);
    if (!startRes.ok) throw new Error("Expected video replication job");
    await waitForCondition(
      () => h.aiJobManager.listJobs({ kind: "component-replication" })[0]?.status === "succeeded",
    );
    expect(videoCalls).toHaveLength(1);
    expect(videoCalls[0]?.keyframeCount).toBe(3);
    expect(videoCalls[0]?.mimeType).toBe("video/mp4");
    expect(videoCalls[0]?.absPath.endsWith(".mp4")).toBe(true);
    expect(videoCalls[0]?.sessionKey).toMatch(/^[1-9][0-9]*-[0-9a-f]{12}$/);
    expect(lastInlineData).toBe(4);
    expect(modelCalls).toBe(1);

    const applied = await h.invoke<ComponentDetail>(IPC_CHANNELS.components.applyAiProposal, {
      session,
      proposalId: startRes.data.jobId,
    });
    expect(applied.ok).toBe(true);
    if (!applied.ok) throw new Error("Expected video proposal apply");
    expect(applied.data.meta.aiReplication?.sourceFrames).toEqual([
      { inspirationId: importedVideo.inspiration.id, timeMs: 0 },
      { inspirationId: importedVideo.inspiration.id, timeMs: 500 },
      { inspirationId: importedVideo.inspiration.id, timeMs: 1000 },
      { inspirationId: importedVideo.inspiration.id, timeMs: 1500 },
    ]);

    const clipBPath = path.join(h.root, "clip-b.mp4");
    await fsp.writeFile(clipBPath, makeMp4Fixture("mp42"));
    const importedVideoB = await h.vaultManager.importMedia({
      filePath: clipBPath,
      title: "视频灵感 B",
    });
    const imageInsp = await h.vaultManager.importImage({
      bytesBase64: (await createSamplePng()).toString("base64"),
      title: "图片素材",
    });
    const callsBefore = modelCalls;
    await expect(
      h.aiJobManager.startComponentReplication({
        session,
        sourceInspirationIds: [
          importedVideo.inspiration.id,
          importedVideoB.inspiration.id,
          imageInsp.inspiration.id,
        ],
        brief: "超过八张图预算",
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(modelCalls).toBe(callsBefore);
  });

  it("runs real esbuild compile smoke validation, repairs invalid TSX once and rejects malicious code", async () => {
    const prompts: string[] = [];
    let calls = 0;
    const h = await createAiHarness({
      fetchImpl: async (_input, init) => {
        prompts.push(readGeminiRequestBody(init).prompt);
        calls += 1;
        const payload =
          calls === 1
            ? buildComponentJobPayload({
                code: "export default function Component() {\n  return <div>;\n}\n",
              })
            : buildComponentJobPayload();
        return buildGeminiJobResponse(JSON.stringify(payload));
      },
    });
    await h.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "gemini",
      apiKey: "AIza-compile-smoke",
      expectedOrigin: GEMINI_API_ORIGIN,
    });
    const png = await createSamplePng([90, 150, 220]);
    const imported = await h.vaultManager.importImage({
      bytesBase64: png.toString("base64"),
      title: "Compile Source",
    });
    const startRes = await h.invoke<AiJobRecord>(IPC_CHANNELS.ai.startComponentReplication, {
      session: h.vaultManager.getSessionRef(),
      sourceInspirationIds: [imported.inspiration.id],
      brief: "编译冒烟验证",
    });
    expect(startRes.ok).toBe(true);
    if (!startRes.ok) throw new Error("Expected compile smoke job");
    await waitForCondition(
      () => h.aiJobManager.listJobs({ kind: "component-replication" })[0]?.status === "succeeded",
    );
    expect(calls).toBe(2);
    expect(prompts[1]).toContain("COMPONENT_COMPILE_FAILED");
    const success = h.aiJobManager.listJobs({ kind: "component-replication" })[0];
    expect(success?.componentReplicationResult?.code).toBe(AI_JOB_LIST_PLACEHOLDER_CODE);
    expect(h.aiJobManager.getComponentProposalForApply(startRes.data.jobId).proposal.code).toBe(
      VALID_COMPONENT_CODE,
    );

    let maliciousCalls = 0;
    const maliciousHarness = await createAiHarness({
      fetchImpl: async () => {
        maliciousCalls += 1;
        return buildGeminiJobResponse(
          JSON.stringify(
            buildComponentJobPayload({
              code: 'import fs from "node:fs";\nexport default function Component(){ return null; }\n',
            }),
          ),
        );
      },
    });
    await maliciousHarness.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "gemini",
      apiKey: "AIza-malicious",
      expectedOrigin: GEMINI_API_ORIGIN,
    });
    const maliciousInsp = await maliciousHarness.vaultManager.importImage({
      bytesBase64: png.toString("base64"),
      title: "Malicious",
    });
    const maliciousStart = await maliciousHarness.invoke<AiJobRecord>(
      IPC_CHANNELS.ai.startComponentReplication,
      {
        session: maliciousHarness.vaultManager.getSessionRef(),
        sourceInspirationIds: [maliciousInsp.inspiration.id],
        brief: "恶意输出",
      },
    );
    expect(maliciousStart.ok).toBe(true);
    await waitForCondition(
      () =>
        maliciousHarness.aiJobManager.listJobs({ kind: "component-replication" })[0]?.status ===
        "failed",
    );
    expect(maliciousCalls).toBe(2);
    expect(
      maliciousHarness.aiJobManager.listJobs({ kind: "component-replication" })[0]?.errorCode,
    ).toBe("COMPONENT_IMPORT_NOT_ALLOWED");
    expect(maliciousHarness.vaultManager.listComponents()).toHaveLength(0);
  });

  it("trims large proposal source code from listJobs while retaining the full proposal internally", async () => {
    const largeLiteral = "A".repeat(40_000);
    const largeCode = [
      'import { useState } from "react";',
      "",
      "export default function Component() {",
      "  const [active, setActive] = useState(false);",
      `  const copy = "${largeLiteral}";`,
      '  return <button type="button" onClick={() => setActive((v) => !v)}>{active ? copy : "关"}</button>;',
      "}",
      "",
    ].join("\n");
    const h = await createAiHarness({
      fetchImpl: async () =>
        buildGeminiJobResponse(JSON.stringify(buildComponentJobPayload({ code: largeCode }))),
      previewCompiler: { compileSmoke: async () => ({ warnings: [] }) },
    });
    await h.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "gemini",
      apiKey: "AIza-large",
      expectedOrigin: GEMINI_API_ORIGIN,
    });
    const imported = await h.vaultManager.importImage({
      bytesBase64: (await createSamplePng()).toString("base64"),
      title: "Large",
    });
    const startRes = await h.invoke<AiJobRecord>(IPC_CHANNELS.ai.startComponentReplication, {
      session: h.vaultManager.getSessionRef(),
      sourceInspirationIds: [imported.inspiration.id],
      brief: "大源码裁剪",
    });
    expect(startRes.ok).toBe(true);
    if (!startRes.ok) throw new Error("Expected large code job");
    await waitForCondition(
      () => h.aiJobManager.listJobs({ kind: "component-replication" })[0]?.status === "succeeded",
    );
    const listedPayload = JSON.stringify(
      h.aiJobManager.listJobs({ kind: "component-replication" }),
    );
    expect(listedPayload).not.toContain(largeLiteral.slice(0, 100));
    expect(listedPayload.length).toBeLessThan(4096);
    expect(
      h.aiJobManager.listJobs({ kind: "component-replication" })[0]?.componentReplicationResult
        ?.code,
    ).toBe(AI_JOB_LIST_PLACEHOLDER_CODE);
    expect(h.aiJobManager.getComponentProposalForApply(startRes.data.jobId).proposal.code).toBe(
      largeCode,
    );
  });

  it("[R1-B3] scopes listJobs/cancelJob to active Vault session, trims terminal records, and rejects closed/cross-vault cancel", async () => {
    const h = await createAiHarness({
      fetchImpl: async () => buildGeminiJobResponse(JSON.stringify(buildComponentJobPayload())),
      previewCompiler: { compileSmoke: async () => ({ warnings: [] }) },
    });
    await h.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "gemini",
      apiKey: "AIza-b3-active-session",
      expectedOrigin: GEMINI_API_ORIGIN,
    });
    const imported = await h.vaultManager.importImage({
      bytesBase64: (await createSamplePng()).toString("base64"),
      title: "B3 Source",
    });
    const sessionA = h.vaultManager.getSessionRef();
    const job = await h.aiJobManager.startComponentReplication({
      session: sessionA,
      sourceInspirationIds: [imported.inspiration.id],
      brief: "B3 新建组件",
    });
    await waitForCondition(
      () => h.aiJobManager.listJobs().find((j) => j.jobId === job.jobId)?.status === "succeeded",
    );

    const terminal = h.aiJobManager.cancelJob(job.jobId);
    expect(terminal.status).toBe("succeeded");
    expect(terminal.componentReplicationResult?.code).toBe(AI_JOB_LIST_PLACEHOLDER_CODE);
    expect(JSON.stringify(terminal)).not.toContain("useState(false)");

    await h.vaultManager.open(h.vaultBDir, { name: "Vault B", createIfMissing: true });
    expect(h.aiJobManager.listJobs()).toEqual([]);
    expect(h.aiJobManager.listJobs({ session: sessionA })).toEqual([]);
    expect(() => h.aiJobManager.cancelJob(job.jobId)).toThrowError(
      expect.objectContaining({ code: "VAULT_TARGET_MISMATCH" }),
    );
    const crossVaultIpc = await h.invoke<AiJobRecord>(IPC_CHANNELS.ai.cancelJob, {
      jobId: job.jobId,
    });
    expect(crossVaultIpc.ok).toBe(false);
    if (!crossVaultIpc.ok) {
      expect(crossVaultIpc.error.code).toBe("VAULT_TARGET_MISMATCH");
    }
    const staleSessionCancel = await h.invoke<AiJobRecord>(IPC_CHANNELS.ai.cancelJob, {
      jobId: job.jobId,
      session: sessionA,
    });
    expect(staleSessionCancel.ok).toBe(false);
    if (!staleSessionCancel.ok) {
      expect(staleSessionCancel.error.code).toBe("VAULT_TARGET_MISMATCH");
    }

    await h.vaultManager.close();
    expect(h.aiJobManager.listJobs()).toEqual([]);
    expect(() => h.aiJobManager.cancelJob(job.jobId)).toThrowError(
      expect.objectContaining({ code: "VAULT_NOT_OPEN" }),
    );
  });

  it("[R1-B4] rejects replayed create proposals after manual edits and tampered target/lock apply inputs", async () => {
    const h = await createAiHarness({
      fetchImpl: async () => buildGeminiJobResponse(JSON.stringify(buildComponentJobPayload())),
      previewCompiler: { compileSmoke: async () => ({ warnings: [] }) },
    });
    await h.invoke(IPC_CHANNELS.secrets.setAiApiKey, {
      provider: "gemini",
      apiKey: "AIza-b4-apply-bind",
      expectedOrigin: GEMINI_API_ORIGIN,
    });
    const imported = await h.vaultManager.importImage({
      bytesBase64: (await createSamplePng()).toString("base64"),
      title: "B4 Source",
    });
    const session = h.vaultManager.getSessionRef();

    const createJob = await h.aiJobManager.startComponentReplication({
      session,
      sourceInspirationIds: [imported.inspiration.id],
      brief: "B4 新建组件",
    });
    await waitForCondition(
      () =>
        h.aiJobManager.listJobs().find((j) => j.jobId === createJob.jobId)?.status === "succeeded",
    );
    const firstApply = await h.invoke<ComponentDetail>(IPC_CHANNELS.components.applyAiProposal, {
      session,
      proposalId: createJob.jobId,
    });
    expect(firstApply.ok).toBe(true);
    if (!firstApply.ok) throw new Error("Expected first create apply");
    const created = firstApply.data;
    expect(created.meta.version).toBe(1);
    expect(created.meta.instanceUid).toBe(createJob.targetInstanceUid);
    expect(h.aiJobManager.isComponentProposalApplied(createJob.jobId)).toBe(true);

    const manualCode = VALID_COMPONENT_CODE.replace(
      '<button type="button"',
      '<button type="button" data-manual="true"',
    );
    const manual = await h.vaultManager.upsertComponent({
      slug: created.meta.slug,
      name: created.meta.name,
      category: created.meta.category,
      runtimeDeps: ["react"],
      code: manualCode,
      session,
      expectedVersion: 1,
      expectedInstanceUid: created.meta.instanceUid,
    });
    expect(manual.meta.version).toBe(2);

    const replayCreate = await h.invoke<ComponentDetail>(IPC_CHANNELS.components.applyAiProposal, {
      session,
      proposalId: createJob.jobId,
    });
    expect(replayCreate.ok).toBe(false);
    if (!replayCreate.ok) {
      expect(replayCreate.error.code).toBe("VERSION_CONFLICT");
    }
    const afterReplay = await h.vaultManager.getComponent(created.meta.slug);
    expect(afterReplay?.meta.version).toBe(2);
    expect(afterReplay?.code).toBe(manualCode);

    const target = await h.vaultManager.upsertComponent({
      slug: "tamper-target",
      name: "Tamper Target",
      category: "micro-interaction",
      runtimeDeps: ["react"],
      code: VALID_COMPONENT_CODE,
    });
    const updateJob = await h.aiJobManager.startComponentReplication({
      session,
      sourceInspirationIds: [imported.inspiration.id],
      brief: "B4 更新组件",
      targetSlug: target.meta.slug,
      expectedVersion: target.meta.version,
      expectedInstanceUid: target.meta.instanceUid,
    });
    await waitForCondition(
      () =>
        h.aiJobManager.listJobs().find((j) => j.jobId === updateJob.jobId)?.status === "succeeded",
    );

    const tamperSlug = await h.invoke<ComponentDetail>(IPC_CHANNELS.components.applyAiProposal, {
      session,
      proposalId: updateJob.jobId,
      slug: "hijacked-target",
    });
    expect(tamperSlug.ok).toBe(false);
    if (!tamperSlug.ok) {
      expect(tamperSlug.error.code).toBe("VALIDATION_ERROR");
    }
    expect(await h.vaultManager.getComponent("hijacked-target")).toBeNull();

    const tamperInstance = await h.invoke<ComponentDetail>(
      IPC_CHANNELS.components.applyAiProposal,
      {
        session,
        proposalId: updateJob.jobId,
        expectedInstanceUid: "0b9d5f1e-7a0a-4e2e-9e95-6a2f0f2a2c11",
      },
    );
    expect(tamperInstance.ok).toBe(false);
    if (!tamperInstance.ok) {
      expect(tamperInstance.error.code).toBe("ENTITY_INSTANCE_MISMATCH");
    }

    const tamperVersion = await h.invoke<ComponentDetail>(IPC_CHANNELS.components.applyAiProposal, {
      session,
      proposalId: updateJob.jobId,
      expectedVersion: 99,
    });
    expect(tamperVersion.ok).toBe(false);
    if (!tamperVersion.ok) {
      expect(tamperVersion.error.code).toBe("VERSION_CONFLICT");
    }

    const validApply = await h.invoke<ComponentDetail>(IPC_CHANNELS.components.applyAiProposal, {
      session,
      proposalId: updateJob.jobId,
    });
    expect(validApply.ok).toBe(true);
    if (!validApply.ok) throw new Error("Expected update apply");
    expect(validApply.data.meta.version).toBe(2);

    const duplicateApply = await h.invoke<ComponentDetail>(
      IPC_CHANNELS.components.applyAiProposal,
      {
        session,
        proposalId: updateJob.jobId,
      },
    );
    expect(duplicateApply.ok).toBe(false);
    if (!duplicateApply.ok) {
      expect(duplicateApply.error.code).toBe("VERSION_CONFLICT");
    }
    const afterDuplicate = await h.vaultManager.getComponent(target.meta.slug);
    expect(afterDuplicate?.meta.version).toBe(2);
  });

  it("[R1-B4] enforces session, expected locks and createOnly on components.upsert IPC so stale drafts cannot overwrite", async () => {
    const h = await createAiHarness({
      previewCompiler: { compileSmoke: async () => ({ warnings: [] }) },
    });
    const detail = await h.vaultManager.upsertComponent({
      slug: "studio-lock",
      name: "Studio Lock",
      category: "micro-interaction",
      runtimeDeps: ["react"],
      code: VALID_COMPONENT_CODE,
    });
    const session = h.vaultManager.getSessionRef();
    const updatedCode = VALID_COMPONENT_CODE.replace(
      '<button type="button"',
      '<button type="button" data-v2="true"',
    );
    const basePayload = {
      slug: detail.meta.slug,
      name: detail.meta.name,
      category: detail.meta.category,
      sourceInspirationIds: detail.meta.sourceInspirationIds,
      runtimeDeps: ["react"],
      status: detail.meta.status,
    };

    const missingSession = await h.invoke<ComponentDetail>(IPC_CHANNELS.components.upsert, {
      ...basePayload,
      code: updatedCode,
      expectedVersion: detail.meta.version,
      expectedInstanceUid: detail.meta.instanceUid,
    });
    expect(missingSession.ok).toBe(false);
    if (!missingSession.ok) {
      expect(missingSession.error.code).toBe("VALIDATION_ERROR");
    }

    const missingLocks = await h.invoke<ComponentDetail>(IPC_CHANNELS.components.upsert, {
      ...basePayload,
      session,
      code: updatedCode,
    });
    expect(missingLocks.ok).toBe(false);
    if (!missingLocks.ok) {
      expect(missingLocks.error.code).toBe("VALIDATION_ERROR");
    }

    const staleSession = await h.invoke<ComponentDetail>(IPC_CHANNELS.components.upsert, {
      ...basePayload,
      session: { vaultInstanceKey: "e".repeat(64), vaultEpoch: 99 },
      code: updatedCode,
      expectedVersion: detail.meta.version,
      expectedInstanceUid: detail.meta.instanceUid,
    });
    expect(staleSession.ok).toBe(false);
    if (!staleSession.ok) {
      expect(staleSession.error.code).toBe("VAULT_TARGET_MISMATCH");
    }

    const saved = await h.invoke<ComponentDetail>(IPC_CHANNELS.components.upsert, {
      ...basePayload,
      session,
      code: updatedCode,
      expectedVersion: detail.meta.version,
      expectedInstanceUid: detail.meta.instanceUid,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) throw new Error("Expected component save");
    expect(saved.data.meta.version).toBe(2);

    const staleDraft = await h.invoke<ComponentDetail>(IPC_CHANNELS.components.upsert, {
      ...basePayload,
      session,
      code: VALID_COMPONENT_CODE,
      expectedVersion: detail.meta.version,
      expectedInstanceUid: detail.meta.instanceUid,
    });
    expect(staleDraft.ok).toBe(false);
    if (!staleDraft.ok) {
      expect(staleDraft.error.code).toBe("VERSION_CONFLICT");
    }
    const persistedAfterStale = await h.vaultManager.getComponent(detail.meta.slug);
    expect(persistedAfterStale?.meta.version).toBe(2);
    expect(persistedAfterStale?.code).toBe(updatedCode);

    const createOnlyExisting = await h.invoke<ComponentDetail>(IPC_CHANNELS.components.upsert, {
      ...basePayload,
      session,
      code: VALID_COMPONENT_CODE,
      createOnly: true,
    });
    expect(createOnlyExisting.ok).toBe(false);
    if (!createOnlyExisting.ok) {
      expect(createOnlyExisting.error.code).toBe("VERSION_CONFLICT");
    }

    const createOnlyNew = await h.invoke<ComponentDetail>(IPC_CHANNELS.components.upsert, {
      slug: "studio-brand-new",
      name: "Brand New",
      category: "micro-interaction",
      sourceInspirationIds: [],
      runtimeDeps: ["react"],
      status: "draft",
      session,
      code: VALID_COMPONENT_CODE,
      createOnly: true,
    });
    expect(createOnlyNew.ok).toBe(true);
    if (createOnlyNew.ok) {
      expect(createOnlyNew.data.meta.version).toBe(1);
    }
  });
});
