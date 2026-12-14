import crypto from "node:crypto";
import fsp from "node:fs/promises";
import {
  analyzeImageWithGemini,
  analyzeImageWithOpenAiCompatible,
  assertSafeOpenAiCompatibleEndpoint,
  distillTasteWithGemini,
  distillTasteWithOpenAiCompatible,
  type EncryptedFileSecretStore,
  type FetchLike,
  GEMINI_ALLOWED_ORIGIN,
  GEMINI_DEFAULT_BASE_URL,
  type VaultManager,
} from "@bower/core";
import {
  type AiJobRecord,
  AiJobRecordSchema,
  type AiProviderId,
  BowerError,
  type ListAiJobsInput,
  ListAiJobsInputSchema,
  type StartImageAnalysisInput,
  StartImageAnalysisInputSchema,
  type StartTasteDistillationInput,
  StartTasteDistillationInputSchema,
  type VaultEvent,
  type VaultSessionRef,
} from "@bower/shared";
import type { AiKeyOriginBindingStore } from "./safe-storage.js";
import type { AppSettingsStore } from "./settings-store.js";

const DEFAULT_MAX_CONCURRENCY = 2;
const DEFAULT_PER_REQUEST_TIMEOUT_MS = 45_000;
const DEFAULT_MAX_JOB_DURATION_MS = 90_000;
const DEFAULT_MAX_TOTAL_ATTEMPTS = 4;
const DEFAULT_RETRY_BASE_DELAY_MS = 400;
const MAX_RETAINED_JOB_RECORDS = 200;

interface InternalJobState {
  record: AiJobRecord;
  blobSha256s: string[];
  abortController: AbortController;
}

export interface AiJobManagerOptions {
  vaultManager: VaultManager;
  settingsStore: AppSettingsStore;
  secretStore: EncryptedFileSecretStore;
  aiKeyOriginStore?: AiKeyOriginBindingStore;
  onVaultEvent?: (event: VaultEvent) => void;
  fetchImpl?: FetchLike;
  maxConcurrency?: number;
  perRequestTimeoutMs?: number;
  maxJobDurationMs?: number;
  maxTotalAttempts?: number;
  retryBaseDelayMs?: number;
}

function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

function isAbortLikeError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "AbortError" || err.message.toLowerCase().includes("aborted"))
  );
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  if (signal.aborted) {
    return Promise.reject(new BowerError("AI_JOB_CANCELLED", "AI job was cancelled"));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new BowerError("AI_JOB_CANCELLED", "AI job was cancelled"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function combineSignals(
  parent: AbortSignal,
  child: AbortSignal,
): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const combined = new AbortController();
  const abortFromParent = () => combined.abort(parent.reason);
  const abortFromChild = () => combined.abort(child.reason);

  if (parent.aborted) {
    combined.abort(parent.reason);
    return { signal: combined.signal, cleanup: () => undefined };
  }
  if (child.aborted) {
    combined.abort(child.reason);
    return { signal: combined.signal, cleanup: () => undefined };
  }

  parent.addEventListener("abort", abortFromParent, { once: true });
  child.addEventListener("abort", abortFromChild, { once: true });

  return {
    signal: combined.signal,
    cleanup: () => {
      parent.removeEventListener("abort", abortFromParent);
      child.removeEventListener("abort", abortFromChild);
    },
  };
}

/**
 * Coordinates main-process asynchronous AI image analysis and taste distillation jobs
 * with concurrency caps, retry/timeout budgets, vault-switch cancellation, B3 instance/version
 * snapshot verification, and origin-bound OpenAI-compatible credentials.
 */
export class AiJobManager {
  private readonly vaultManager: VaultManager;
  private readonly settingsStore: AppSettingsStore;
  private readonly secretStore: EncryptedFileSecretStore;
  private readonly onVaultEvent?: (event: VaultEvent) => void;
  private readonly baseFetchImpl: FetchLike;
  private readonly maxConcurrency: number;
  private readonly perRequestTimeoutMs: number;
  private readonly maxJobDurationMs: number;
  private readonly maxTotalAttempts: number;
  private readonly retryBaseDelayMs: number;

  private readonly jobs = new Map<string, InternalJobState>();
  private readonly pendingQueue: string[] = [];
  private runningCount = 0;
  private unsubscribeVaultEvents: (() => void) | null = null;
  private disposed = false;

  constructor(options: AiJobManagerOptions) {
    this.vaultManager = options.vaultManager;
    this.settingsStore = options.settingsStore;
    this.secretStore = options.secretStore;
    this.onVaultEvent = options.onVaultEvent;
    this.baseFetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.maxConcurrency = options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY;
    this.perRequestTimeoutMs = options.perRequestTimeoutMs ?? DEFAULT_PER_REQUEST_TIMEOUT_MS;
    this.maxJobDurationMs = options.maxJobDurationMs ?? DEFAULT_MAX_JOB_DURATION_MS;
    this.maxTotalAttempts = options.maxTotalAttempts ?? DEFAULT_MAX_TOTAL_ATTEMPTS;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;

    this.unsubscribeVaultEvents = this.vaultManager.onVaultEvent((event) => {
      if (event.type === "vault:switched") {
        this.abortJobsNotMatchingSession({
          vaultInstanceKey: event.vaultInstanceKey,
          vaultEpoch: event.vaultEpoch,
        });
      } else if (event.type === "vault:closed") {
        this.abortAllJobs();
      }
    });
  }

  dispose(): void {
    this.disposed = true;
    if (this.unsubscribeVaultEvents) {
      this.unsubscribeVaultEvents();
      this.unsubscribeVaultEvents = null;
    }
    this.abortAllJobs();
  }

  abortAllJobs(): void {
    this.pendingQueue.length = 0;
    for (const state of this.jobs.values()) {
      if (state.record.status === "queued" || state.record.status === "running") {
        this.markCancelled(state, "AI job cancelled");
      }
    }
  }

  private abortJobsNotMatchingSession(session: VaultSessionRef): void {
    for (const state of this.jobs.values()) {
      if (state.record.status !== "queued" && state.record.status !== "running") {
        continue;
      }
      if (
        state.record.vaultInstanceKey !== session.vaultInstanceKey ||
        state.record.vaultEpoch !== session.vaultEpoch
      ) {
        this.markCancelled(state, "AI job cancelled because Vault switched or closed");
      }
    }
  }

  private markCancelled(state: InternalJobState, message: string): AiJobRecord {
    const queueIdx = this.pendingQueue.indexOf(state.record.jobId);
    if (queueIdx !== -1) {
      this.pendingQueue.splice(queueIdx, 1);
    }
    if (!state.abortController.signal.aborted) {
      state.abortController.abort(new BowerError("AI_JOB_CANCELLED", message));
    }
    if (state.record.status === "queued" || state.record.status === "running") {
      const now = new Date().toISOString();
      state.record = AiJobRecordSchema.parse({
        ...state.record,
        status: "cancelled",
        updatedAt: now,
        completedAt: now,
        errorCode: "AI_JOB_CANCELLED",
        errorMessage: message,
      });
      this.emitJobEvent(state.record);
    }
    return state.record;
  }

  private emitJobEvent(job: AiJobRecord): void {
    if (!this.onVaultEvent) {
      return;
    }
    this.onVaultEvent({
      type: "ai:job:updated",
      vaultInstanceKey: job.vaultInstanceKey,
      vaultEpoch: job.vaultEpoch,
      ts: new Date().toISOString(),
      job,
    });
  }

  private assertActiveSessionMatches(expected: VaultSessionRef): VaultSessionRef {
    const current = this.vaultManager.getSessionRef();
    if (
      current.vaultInstanceKey !== expected.vaultInstanceKey ||
      current.vaultEpoch !== expected.vaultEpoch
    ) {
      throw new BowerError(
        "VAULT_TARGET_MISMATCH",
        "Active Vault session changed before AI job execution",
        {
          expectedVaultInstanceKey: expected.vaultInstanceKey,
          expectedVaultEpoch: expected.vaultEpoch,
          actualVaultInstanceKey: current.vaultInstanceKey,
          actualVaultEpoch: current.vaultEpoch,
        },
      );
    }
    return current;
  }

  private async resolveProviderConfig(providerOverride?: AiProviderId): Promise<{
    provider: AiProviderId;
    model: string;
    apiKey: string;
    endpointUrl: string;
    boundOrigin: string;
    allowLocalLoopback: boolean;
  }> {
    const settings = await this.settingsStore.getAiSettings();
    const provider = providerOverride ?? settings.activeProvider;
    const credential = await this.secretStore.getAiCredentialForInternalUse(provider);
    if (!credential) {
      throw new BowerError(
        "AI_NOT_CONFIGURED",
        `API key for provider "${provider}" is not configured`,
        { provider },
      );
    }

    if (provider === "gemini") {
      if (credential.boundOrigin !== GEMINI_ALLOWED_ORIGIN) {
        throw new BowerError(
          "AI_ENDPOINT_ORIGIN_CHANGED",
          `Gemini API key origin (${credential.boundOrigin}) does not match ${GEMINI_ALLOWED_ORIGIN}`,
          { expectedOrigin: GEMINI_ALLOWED_ORIGIN, actualOrigin: credential.boundOrigin },
        );
      }
      return {
        provider,
        model: settings.gemini.model,
        apiKey: credential.apiKey,
        endpointUrl: GEMINI_DEFAULT_BASE_URL,
        boundOrigin: credential.boundOrigin,
        allowLocalLoopback: false,
      };
    }

    const validatedUrl = assertSafeOpenAiCompatibleEndpoint(settings.openaiCompatible.baseUrl, {
      allowLocalLoopback: settings.openaiCompatible.allowLocalLoopback,
      boundOrigin: credential.boundOrigin,
    });

    return {
      provider,
      model: settings.openaiCompatible.model,
      apiKey: credential.apiKey,
      endpointUrl: validatedUrl.toString(),
      boundOrigin: credential.boundOrigin,
      allowLocalLoopback: settings.openaiCompatible.allowLocalLoopback,
    };
  }

  private trimTerminalHistory(): void {
    if (this.jobs.size <= MAX_RETAINED_JOB_RECORDS) {
      return;
    }
    for (const [jobId, state] of this.jobs.entries()) {
      if (this.jobs.size <= MAX_RETAINED_JOB_RECORDS) {
        break;
      }
      if (
        state.record.status === "succeeded" ||
        state.record.status === "failed" ||
        state.record.status === "cancelled"
      ) {
        this.jobs.delete(jobId);
      }
    }
  }

  async startImageAnalysis(rawInput: StartImageAnalysisInput): Promise<AiJobRecord> {
    if (this.disposed) {
      throw new BowerError("AI_JOB_CANCELLED", "AI job manager is disposed");
    }
    const input = StartImageAnalysisInputSchema.parse(rawInput);
    this.assertActiveSessionMatches(input.session);
    const providerConfig = await this.resolveProviderConfig(input.provider);
    this.assertActiveSessionMatches(input.session);

    const { entity } = await this.vaultManager.ensureEntityInstanceUid(
      "inspiration",
      input.inspirationId,
      { rejectDemoForAi: true, session: input.session },
    );
    this.assertActiveSessionMatches(input.session);

    if (!entity.instanceUid) {
      throw new BowerError("INTERNAL_ERROR", "Expected persisted inspiration instanceUid");
    }

    const now = new Date().toISOString();
    const record = AiJobRecordSchema.parse({
      jobId: `job_${crypto.randomBytes(8).toString("hex")}`,
      kind: "image-analysis",
      status: "queued",
      provider: providerConfig.provider,
      model: providerConfig.model,
      vaultInstanceKey: input.session.vaultInstanceKey,
      vaultEpoch: input.session.vaultEpoch,
      targetIdOrSlug: entity.id,
      targetInstanceUid: entity.instanceUid,
      sourceInspirationIds: [entity.id],
      createdAt: now,
      updatedAt: now,
    });

    this.jobs.set(record.jobId, {
      record,
      blobSha256s: [entity.blobSha256],
      abortController: new AbortController(),
    });
    this.trimTerminalHistory();
    this.pendingQueue.push(record.jobId);
    this.emitJobEvent(record);
    this.pumpQueue();

    return record;
  }

  async startTasteDistillation(rawInput: StartTasteDistillationInput): Promise<AiJobRecord> {
    if (this.disposed) {
      throw new BowerError("AI_JOB_CANCELLED", "AI job manager is disposed");
    }
    const input = StartTasteDistillationInputSchema.parse(rawInput);
    this.assertActiveSessionMatches(input.session);
    const providerConfig = await this.resolveProviderConfig(input.provider);
    this.assertActiveSessionMatches(input.session);

    const { entity: taste } = await this.vaultManager.ensureEntityInstanceUid(
      "taste",
      input.tasteSlug,
      { rejectDemoForAi: true, session: input.session },
    );
    if (!taste.manifest.instanceUid) {
      throw new BowerError("INTERNAL_ERROR", "Expected persisted taste instanceUid");
    }

    const uniqueInspirationIds = [...new Set(input.inspirationIds)];
    const evidenceShas: string[] = [];
    for (const inspId of uniqueInspirationIds) {
      const { entity: insp } = await this.vaultManager.ensureEntityInstanceUid(
        "inspiration",
        inspId,
        { rejectDemoForAi: true, session: input.session },
      );
      evidenceShas.push(insp.blobSha256);
    }

    this.assertActiveSessionMatches(input.session);

    const now = new Date().toISOString();
    const record = AiJobRecordSchema.parse({
      jobId: `job_${crypto.randomBytes(8).toString("hex")}`,
      kind: "taste-distillation",
      status: "queued",
      provider: providerConfig.provider,
      model: providerConfig.model,
      vaultInstanceKey: input.session.vaultInstanceKey,
      vaultEpoch: input.session.vaultEpoch,
      targetIdOrSlug: taste.manifest.slug,
      targetInstanceUid: taste.manifest.instanceUid,
      targetBaseVersion: taste.manifest.version,
      sourceInspirationIds: uniqueInspirationIds,
      createdAt: now,
      updatedAt: now,
    });

    this.jobs.set(record.jobId, {
      record,
      blobSha256s: evidenceShas,
      abortController: new AbortController(),
    });
    this.trimTerminalHistory();
    this.pendingQueue.push(record.jobId);
    this.emitJobEvent(record);
    this.pumpQueue();

    return record;
  }

  cancelJob(jobId: string): AiJobRecord {
    const state = this.jobs.get(jobId);
    if (!state) {
      throw new BowerError("NOT_FOUND", `AI job not found: ${jobId}`, { jobId });
    }
    if (state.record.status === "queued" || state.record.status === "running") {
      return this.markCancelled(state, "AI job cancelled by user");
    }
    return state.record;
  }

  listJobs(rawInput?: ListAiJobsInput): AiJobRecord[] {
    const input = rawInput === undefined ? { limit: 50 } : ListAiJobsInputSchema.parse(rawInput);
    const matches: AiJobRecord[] = [];
    for (const state of this.jobs.values()) {
      const rec = state.record;
      if (
        input.session &&
        (rec.vaultInstanceKey !== input.session.vaultInstanceKey ||
          rec.vaultEpoch !== input.session.vaultEpoch)
      ) {
        continue;
      }
      if (input.kind && rec.kind !== input.kind) {
        continue;
      }
      matches.push(rec);
    }
    return matches.reverse().slice(0, input.limit);
  }

  private pumpQueue(): void {
    while (this.runningCount < this.maxConcurrency && this.pendingQueue.length > 0) {
      const nextId = this.pendingQueue.shift();
      if (!nextId) {
        break;
      }
      const state = this.jobs.get(nextId);
      if (state?.record.status !== "queued") {
        continue;
      }
      if (state.abortController.signal.aborted) {
        this.markCancelled(state, "AI job cancelled before start");
        continue;
      }

      this.runningCount += 1;
      void this.executeJob(state).finally(() => {
        this.runningCount = Math.max(0, this.runningCount - 1);
        this.pumpQueue();
      });
    }
  }

  private createBudgetedFetch(jobSignal: AbortSignal, expectedBoundOrigin: string): FetchLike {
    const jobDeadlineMs = Date.now() + this.maxJobDurationMs;
    let totalNetworkAttempts = 0;

    return async (input, init) => {
      const callerSignal = init?.signal ?? undefined;
      const attemptSignalCleanup = (
        merged: { signal: AbortSignal; cleanup: () => void } | null,
      ) => {
        merged?.cleanup();
      };

      while (true) {
        if (jobSignal.aborted || callerSignal?.aborted) {
          throw new BowerError("AI_JOB_CANCELLED", "AI request was cancelled");
        }

        const remainingJobMs = jobDeadlineMs - Date.now();
        if (remainingJobMs <= 0) {
          throw new BowerError(
            "AI_RESPONSE_INVALID",
            `AI job exceeded ${this.maxJobDurationMs}ms total budget`,
            { timedOut: true },
          );
        }

        if (totalNetworkAttempts >= this.maxTotalAttempts) {
          throw new BowerError(
            "AI_RESPONSE_INVALID",
            `AI job exceeded max ${this.maxTotalAttempts} attempt budget`,
          );
        }

        totalNetworkAttempts += 1;
        const perAttemptTimeoutMs = Math.min(this.perRequestTimeoutMs, remainingJobMs);
        const timeoutController = new AbortController();
        let attemptTimedOut = false;

        const timeoutTimer = setTimeout(() => {
          attemptTimedOut = true;
          timeoutController.abort(new Error("AI request timed out"));
        }, perAttemptTimeoutMs);

        const jobAndTimeout = combineSignals(jobSignal, timeoutController.signal);
        const finalMerged = callerSignal
          ? combineSignals(callerSignal, jobAndTimeout.signal)
          : null;
        const effectiveSignal = finalMerged ? finalMerged.signal : jobAndTimeout.signal;

        try {
          const rawTargetUrl =
            typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          let targetOrigin: string;
          try {
            targetOrigin = new URL(rawTargetUrl).origin;
          } catch {
            throw new BowerError(
              "EXTERNAL_URL_BLOCKED",
              `Invalid outbound AI URL: ${rawTargetUrl}`,
            );
          }
          if (targetOrigin !== expectedBoundOrigin) {
            throw new BowerError(
              "AI_ENDPOINT_ORIGIN_CHANGED",
              `Blocked cross-origin AI request: expected ${expectedBoundOrigin}, got ${targetOrigin}`,
              { expectedOrigin: expectedBoundOrigin, actualOrigin: targetOrigin },
            );
          }

          const response = await this.baseFetchImpl(input, {
            ...init,
            redirect: "error",
            signal: effectiveSignal,
          });
          clearTimeout(timeoutTimer);

          if (jobSignal.aborted || callerSignal?.aborted) {
            await response.body?.cancel?.().catch(() => undefined);
            throw new BowerError("AI_JOB_CANCELLED", "AI request was cancelled");
          }

          if (
            isRetryableHttpStatus(response.status) &&
            totalNetworkAttempts < this.maxTotalAttempts
          ) {
            const backoffMs = Math.min(
              this.retryBaseDelayMs * 2 ** (totalNetworkAttempts - 1),
              Math.max(0, jobDeadlineMs - Date.now()),
            );
            if (backoffMs > 0) {
              await response.body?.cancel?.().catch(() => undefined);
              await sleepWithAbort(backoffMs, jobSignal);
              continue;
            }
          }

          return response;
        } catch (err) {
          clearTimeout(timeoutTimer);
          if (jobSignal.aborted || callerSignal?.aborted) {
            throw new BowerError("AI_JOB_CANCELLED", "AI request was cancelled");
          }
          if (BowerError.isBowerError(err)) {
            throw err;
          }
          const isTimeout =
            attemptTimedOut || (timeoutController.signal.aborted && isAbortLikeError(err));
          if (isTimeout) {
            if (totalNetworkAttempts < this.maxTotalAttempts && Date.now() < jobDeadlineMs) {
              const backoffMs = Math.min(
                this.retryBaseDelayMs * 2 ** (totalNetworkAttempts - 1),
                Math.max(0, jobDeadlineMs - Date.now()),
              );
              await sleepWithAbort(backoffMs, jobSignal);
              continue;
            }
            throw new BowerError("AI_RESPONSE_INVALID", "AI request timed out", {
              timedOut: true,
              attempts: totalNetworkAttempts,
            });
          }
          throw err;
        } finally {
          clearTimeout(timeoutTimer);
          attemptSignalCleanup(finalMerged);
          jobAndTimeout.cleanup();
        }
      }
    };
  }

  private async readJobImageBytes(
    expectedSession: VaultSessionRef,
    blobSha256s: readonly string[],
  ): Promise<Uint8Array[]> {
    this.assertActiveSessionMatches(expectedSession);
    const buffers: Uint8Array[] = [];
    for (const sha of blobSha256s) {
      this.assertActiveSessionMatches(expectedSession);
      const { absPath } = this.vaultManager.resolveBlobFile(sha, expectedSession);
      const bytes = await fsp.readFile(absPath);
      buffers.push(new Uint8Array(bytes));
    }
    return buffers;
  }

  private async executeJob(state: InternalJobState): Promise<void> {
    const startIso = new Date().toISOString();
    state.record = AiJobRecordSchema.parse({
      ...state.record,
      status: "running",
      startedAt: startIso,
      updatedAt: startIso,
    });
    this.emitJobEvent(state.record);

    const sessionRef: VaultSessionRef = {
      vaultInstanceKey: state.record.vaultInstanceKey,
      vaultEpoch: state.record.vaultEpoch,
    };

    try {
      if (state.abortController.signal.aborted) {
        this.markCancelled(state, "AI job was cancelled");
        return;
      }

      this.assertActiveSessionMatches(sessionRef);
      const providerConfig = await this.resolveProviderConfig(state.record.provider);
      const imageBuffers = await this.readJobImageBytes(sessionRef, state.blobSha256s);
      const budgetedFetch = this.createBudgetedFetch(
        state.abortController.signal,
        providerConfig.boundOrigin,
      );

      if (state.record.kind === "image-analysis") {
        const firstImage = imageBuffers[0];
        if (!firstImage) {
          throw new BowerError("BLOB_NOT_FOUND", "Source image bytes missing for AI analysis");
        }
        const analysis =
          providerConfig.provider === "gemini"
            ? await analyzeImageWithGemini({
                apiKey: providerConfig.apiKey,
                imageBytes: firstImage,
                model: providerConfig.model,
                signal: state.abortController.signal,
                fetchImpl: budgetedFetch,
              })
            : await analyzeImageWithOpenAiCompatible({
                apiKey: providerConfig.apiKey,
                baseUrl: providerConfig.endpointUrl,
                imageBytes: firstImage,
                model: providerConfig.model,
                allowLocalLoopback: providerConfig.allowLocalLoopback,
                boundOrigin: providerConfig.boundOrigin,
                signal: state.abortController.signal,
                fetchImpl: budgetedFetch,
              });

        if (state.abortController.signal.aborted) {
          this.markCancelled(state, "AI job was cancelled");
          return;
        }

        await this.vaultManager.applyInspirationAiAnalysis({
          session: sessionRef,
          inspirationId: state.record.targetIdOrSlug,
          expectedInstanceUid: state.record.targetInstanceUid,
          aiAnalysis: analysis,
          mergeSuggestedTags: true,
          mergeSuggestedDimensions: true,
        });

        const doneIso = new Date().toISOString();
        state.record = AiJobRecordSchema.parse({
          ...state.record,
          status: "succeeded",
          updatedAt: doneIso,
          completedAt: doneIso,
          imageAnalysisResult: analysis,
        });
        this.emitJobEvent(state.record);
        return;
      }

      const proposal =
        providerConfig.provider === "gemini"
          ? await distillTasteWithGemini({
              apiKey: providerConfig.apiKey,
              images: imageBuffers,
              model: providerConfig.model,
              signal: state.abortController.signal,
              fetchImpl: budgetedFetch,
            })
          : await distillTasteWithOpenAiCompatible({
              apiKey: providerConfig.apiKey,
              baseUrl: providerConfig.endpointUrl,
              images: imageBuffers,
              model: providerConfig.model,
              allowLocalLoopback: providerConfig.allowLocalLoopback,
              boundOrigin: providerConfig.boundOrigin,
              signal: state.abortController.signal,
              fetchImpl: budgetedFetch,
            });

      if (state.abortController.signal.aborted) {
        this.markCancelled(state, "AI job was cancelled");
        return;
      }
      this.assertActiveSessionMatches(sessionRef);

      const doneIso = new Date().toISOString();
      state.record = AiJobRecordSchema.parse({
        ...state.record,
        status: "succeeded",
        updatedAt: doneIso,
        completedAt: doneIso,
        tasteDistillationResult: proposal,
      });
      this.emitJobEvent(state.record);
    } catch (err) {
      const bowerErr = BowerError.fromUnknown(err, "INTERNAL_ERROR");
      if (
        state.abortController.signal.aborted ||
        bowerErr.code === "AI_JOB_CANCELLED" ||
        bowerErr.code === "VAULT_NOT_OPEN" ||
        bowerErr.code === "VAULT_TARGET_MISMATCH"
      ) {
        this.markCancelled(
          state,
          bowerErr.code === "AI_JOB_CANCELLED"
            ? bowerErr.message
            : `AI job cancelled: ${bowerErr.message}`,
        );
        return;
      }

      const failIso = new Date().toISOString();
      state.record = AiJobRecordSchema.parse({
        ...state.record,
        status: "failed",
        updatedAt: failIso,
        completedAt: failIso,
        errorCode: bowerErr.code,
        errorMessage: bowerErr.message,
      });
      this.emitJobEvent(state.record);
    }
  }
}
