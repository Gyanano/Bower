import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  EncryptedFileSecretStore,
  type FetchLike,
  type SecretCipher,
  VaultManager,
} from "@bower/core";
import {
  type AiJobRecord,
  type DesignTokensDtcgInput,
  InspirationMetaSchema,
  IPC_CHANNELS,
  type IpcResult,
  TasteManifestSchema,
  type VaultEvent,
} from "@bower/shared";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AiJobManager } from "../ai-job-manager.js";
import { DesktopStartupState } from "../bootstrap.js";
import { registerIpcHandlers } from "../ipc-handlers.js";
import { AiKeyOriginBindingStore } from "../safe-storage.js";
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
  });
  const aiKeyOriginStore = new AiKeyOriginBindingStore({
    credentialsDir,
    cipher,
    guardVaultDir: vaultDir,
  });
  const startupState = new DesktopStartupState();
  const events: VaultEvent[] = [];

  const aiJobManager = new AiJobManager({
    vaultManager,
    settingsStore,
    secretStore,
    aiKeyOriginStore,
    onVaultEvent: (ev) => events.push(ev),
    fetchImpl: options?.fetchImpl,
    maxConcurrency: options?.maxConcurrency ?? 2,
    perRequestTimeoutMs: options?.perRequestTimeoutMs ?? 45_000,
    maxJobDurationMs: options?.maxJobDurationMs ?? 90_000,
    retryBaseDelayMs: options?.retryBaseDelayMs ?? 10,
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
    aiKeyOriginStore,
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
    vaultDir,
    vaultBDir,
    credentialsDir,
    vaultManager,
    settingsStore,
    secretStore,
    aiKeyOriginStore,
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
    });

    // Origin-binding file never resides in Vault
    expect(await h.aiKeyOriginStore.getBoundOrigin("openai-compatible")).toBe(
      "https://origin-a.example.com",
    );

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
    await waitForCondition(() =>
      [j1.jobId, j2.jobId, j3.jobId].every(
        (id) => hA.aiJobManager.listJobs().find((j) => j.jobId === id)?.status === "cancelled",
      ),
    );
    expect(
      hA.events.filter((e) => e.type === "ai:job:updated" && e.job.status === "cancelled").length,
    ).toBeGreaterThanOrEqual(3);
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
    await waitForCondition(
      () => h.aiJobManager.listJobs().find((j) => j.jobId === job.jobId)?.status === "cancelled",
    );
    closeGate.resolve(new Response("{}", { status: 200 }));
  });
});
