import crypto from "node:crypto";
import fsp from "node:fs/promises";
import {
  analyzeImageWithGemini,
  analyzeImageWithOpenAiCompatible,
  assertSafeOpenAiCompatibleEndpoint,
  COMPONENT_PROMPT_VERSION,
  type ComponentHistoryEntry,
  type ComponentSourceSummary,
  type ComponentTasteSummaryInput,
  describeComponentValidationError,
  distillTasteWithGemini,
  distillTasteWithOpenAiCompatible,
  type EncryptedFileSecretStore,
  type FetchLike,
  GEMINI_ALLOWED_ORIGIN,
  GEMINI_DEFAULT_BASE_URL,
  refineComponentWithGemini,
  refineComponentWithOpenAiCompatible,
  replicateComponentWithGemini,
  replicateComponentWithOpenAiCompatible,
  type VaultManager,
} from "@bower/core";
import {
  type AiComponentProposal,
  type AiJobRecord,
  AiJobRecordSchema,
  type AiProviderId,
  BowerError,
  type ComponentAiReplication,
  ComponentAiReplicationSchema,
  type ComponentAiSourceFrame,
  type ComponentRuntimeDep,
  formatMediaSessionKey,
  type ImageMimeType,
  type InspirationMeta,
  type ListAiJobsInput,
  ListAiJobsInputSchema,
  type MediaKind,
  type StartComponentRefineInput,
  StartComponentRefineInputSchema,
  type StartComponentReplicationInput,
  StartComponentReplicationInputSchema,
  type StartImageAnalysisInput,
  StartImageAnalysisInputSchema,
  type StartTasteDistillationInput,
  StartTasteDistillationInputSchema,
  type VaultEvent,
  type VaultSessionRef,
} from "@bower/shared";
import { extractVideoKeyframes } from "./media-probe.js";
import { PreviewCompiler, resolveSandboxAssetsDir } from "./preview-compiler.js";
import type { AiKeyOriginBindingStore } from "./safe-storage.js";
import type { AppSettingsStore } from "./settings-store.js";

const DEFAULT_MAX_CONCURRENCY = 2;
const DEFAULT_PER_REQUEST_TIMEOUT_MS = 45_000;
const DEFAULT_MAX_JOB_DURATION_MS = 90_000;
const DEFAULT_MAX_TOTAL_ATTEMPTS = 4;
const DEFAULT_RETRY_BASE_DELAY_MS = 400;
const MAX_RETAINED_JOB_RECORDS = 200;
const COMPONENT_AI_MAX_IMAGES = 8;
const COMPONENT_AI_MAX_KEYFRAMES_PER_VIDEO = 3;
const COMPONENT_RECENT_MEMORY_LIMIT = 8;

export const AI_JOB_LIST_PLACEHOLDER_CODE = "/* 源码已省略 */";

export interface ComponentVideoKeyframeExtractorInput {
  absPath: string;
  sha256: string;
  mimeType: "video/mp4" | "video/webm";
  sessionKey: string;
  keyframeCount: number;
}

export interface ComponentVideoKeyframeExtractorResult {
  frames: Array<{ timeMs: number; jpeg: Uint8Array }>;
}

export type ComponentVideoKeyframeExtractor = (
  input: ComponentVideoKeyframeExtractorInput,
) => Promise<ComponentVideoKeyframeExtractorResult>;

interface ComponentSourceSpec {
  inspirationId: string;
  title: string;
  blobSha256: string;
  mediaKind: MediaKind;
  mimeType: ImageMimeType;
  keyframeCount: number;
}

export interface ComponentJobContext {
  mode: "replication" | "refine";
  tasteSlug?: string;
  brief?: string;
  instruction?: string;
  sourceFrames: ComponentAiSourceFrame[];
  sources: ComponentSourceSpec[];
  targetExisted: boolean;
  promptHash?: string;
  generatedAt?: string;
}

interface InternalJobState {
  record: AiJobRecord;
  blobSha256s: string[];
  abortController: AbortController;
  componentContext?: ComponentJobContext;
  proposalApplied?: boolean;
}

interface ResolvedProviderConfig {
  provider: AiProviderId;
  model: string;
  apiKey: string;
  endpointUrl: string;
  boundOrigin: string;
  allowLocalLoopback: boolean;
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
  previewCompiler?: Pick<PreviewCompiler, "compileSmoke">;
  videoKeyframeExtractor?: ComponentVideoKeyframeExtractor;
}

function resolveInspirationMediaKind(insp: InspirationMeta): MediaKind {
  if (insp.mediaKind) {
    return insp.mediaKind;
  }
  if (
    insp.mimeType === "video/mp4" ||
    insp.mimeType === "video/webm" ||
    insp.ext === "mp4" ||
    insp.ext === "webm"
  ) {
    return "video";
  }
  if (insp.mimeType === "image/gif" || insp.ext === "gif") {
    return "gif";
  }
  return "image";
}

const defaultComponentVideoKeyframeExtractor: ComponentVideoKeyframeExtractor = async (input) => {
  const result = await extractVideoKeyframes(input.absPath, 1 + input.keyframeCount, {
    sessionKey: input.sessionKey,
  });
  return {
    frames: result.frames.map((frame) => ({ timeMs: frame.timeMs, jpeg: frame.jpeg })),
  };
};

function trimListProposal(proposal: AiComponentProposal): AiComponentProposal {
  return { ...proposal, code: AI_JOB_LIST_PLACEHOLDER_CODE };
}

function sanitizeJobForList(record: AiJobRecord): AiJobRecord {
  if (!record.componentReplicationResult && !record.componentRefineResult) {
    return record;
  }
  return {
    ...record,
    ...(record.componentReplicationResult
      ? { componentReplicationResult: trimListProposal(record.componentReplicationResult) }
      : {}),
    ...(record.componentRefineResult
      ? { componentRefineResult: trimListProposal(record.componentRefineResult) }
      : {}),
  };
}

export function buildComponentAiReplication(params: {
  record: AiJobRecord;
  context: ComponentJobContext;
}): ComponentAiReplication {
  const { record, context } = params;
  const sourceInspirationIds =
    record.sourceInspirationIds.length > 0 ? record.sourceInspirationIds : [record.jobId];
  const briefText = (context.brief ?? context.instruction)?.trim();
  const promptHash =
    context.promptHash ??
    crypto
      .createHash("sha256")
      .update(`${COMPONENT_PROMPT_VERSION}\0${record.jobId}\0${record.updatedAt}`)
      .digest("hex");
  return ComponentAiReplicationSchema.parse({
    sourceInspirationIds,
    ...(context.sourceFrames.length > 0 ? { sourceFrames: context.sourceFrames } : {}),
    provider: record.provider,
    model: record.model,
    promptHash,
    promptVersion: COMPONENT_PROMPT_VERSION,
    ...(briefText ? { brief: briefText.slice(0, 500) } : {}),
    createdAt: context.generatedAt ?? record.completedAt ?? new Date().toISOString(),
    ...(context.targetExisted ? { baseComponentSlug: record.targetIdOrSlug } : {}),
    ...(record.targetBaseVersion !== undefined
      ? { baseComponentVersion: record.targetBaseVersion }
      : {}),
    jobId: record.jobId,
  });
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
  private readonly previewCompiler?: Pick<PreviewCompiler, "compileSmoke">;
  private readonly videoKeyframeExtractor: ComponentVideoKeyframeExtractor;
  private defaultPreviewCompiler: PreviewCompiler | null = null;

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
    this.previewCompiler = options.previewCompiler;
    this.videoKeyframeExtractor =
      options.videoKeyframeExtractor ?? defaultComponentVideoKeyframeExtractor;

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

  private async resolveProviderConfig(
    providerOverride?: AiProviderId,
  ): Promise<ResolvedProviderConfig> {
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

  private getCompileCheck(): (input: {
    source: string;
    runtimeDeps: readonly ComponentRuntimeDep[];
  }) => Promise<{ warnings?: readonly string[] } | undefined> {
    let compiler = this.previewCompiler ?? this.defaultPreviewCompiler;
    if (!compiler) {
      const created = new PreviewCompiler({
        vaultManager: this.vaultManager,
        assetsDir: resolveSandboxAssetsDir(),
      });
      this.defaultPreviewCompiler = created;
      compiler = created;
    }
    const resolvedCompiler = compiler;
    return (input) => resolvedCompiler.compileSmoke(input);
  }

  private async allocateNewComponentSlug(): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = `ai-component-${crypto.randomBytes(4).toString("hex")}`;
      const existing = await this.vaultManager.getComponent(candidate);
      if (!existing) {
        return candidate;
      }
    }
    return `ai-component-${crypto.randomBytes(8).toString("hex")}`;
  }

  async startComponentReplication(rawInput: StartComponentReplicationInput): Promise<AiJobRecord> {
    if (this.disposed) {
      throw new BowerError("AI_JOB_CANCELLED", "AI job manager is disposed");
    }
    const input = StartComponentReplicationInputSchema.parse(rawInput);
    this.assertActiveSessionMatches(input.session);
    const providerConfig = await this.resolveProviderConfig(input.provider);
    this.assertActiveSessionMatches(input.session);

    const uniqueSourceIds = [...new Set(input.sourceInspirationIds)];
    const keyframeCount = input.keyframeTimes
      ? Math.min(COMPONENT_AI_MAX_KEYFRAMES_PER_VIDEO, Math.max(1, input.keyframeTimes.length))
      : COMPONENT_AI_MAX_KEYFRAMES_PER_VIDEO;
    const sources: ComponentSourceSpec[] = [];
    let plannedImageCount = 0;
    for (const inspirationId of uniqueSourceIds) {
      const { entity: inspiration } = await this.vaultManager.ensureEntityInstanceUid(
        "inspiration",
        inspirationId,
        { rejectDemoForAi: true, session: input.session },
      );
      this.assertActiveSessionMatches(input.session);
      const mediaKind = resolveInspirationMediaKind(inspiration);
      const sourceKeyframeCount = mediaKind === "video" ? keyframeCount : 0;
      plannedImageCount += mediaKind === "video" ? 1 + sourceKeyframeCount : 1;
      sources.push({
        inspirationId: inspiration.id,
        title: inspiration.title,
        blobSha256: inspiration.blobSha256,
        mediaKind,
        mimeType: inspiration.mimeType as ImageMimeType,
        keyframeCount: sourceKeyframeCount,
      });
    }
    if (plannedImageCount > COMPONENT_AI_MAX_IMAGES) {
      throw new BowerError(
        "VALIDATION_ERROR",
        `AI component replication supports at most ${COMPONENT_AI_MAX_IMAGES} images (requested ${plannedImageCount})`,
        { imageCount: plannedImageCount, maxImages: COMPONENT_AI_MAX_IMAGES },
      );
    }

    let targetSlug: string;
    let targetInstanceUid: string;
    let targetBaseVersion: number | undefined;
    let targetExisted = false;
    if (input.targetSlug) {
      const { entity: existingComponent } = await this.vaultManager.ensureEntityInstanceUid(
        "component",
        input.targetSlug,
        { rejectDemoForAi: true, session: input.session },
      );
      this.assertActiveSessionMatches(input.session);
      const actualInstanceUid = existingComponent.meta.instanceUid;
      if (!actualInstanceUid) {
        throw new BowerError("INTERNAL_ERROR", "Expected persisted component instanceUid");
      }
      if (
        input.expectedInstanceUid !== undefined &&
        actualInstanceUid !== input.expectedInstanceUid
      ) {
        throw new BowerError(
          "ENTITY_INSTANCE_MISMATCH",
          `Component "${existingComponent.meta.slug}" instanceUid mismatch`,
          {
            slug: existingComponent.meta.slug,
            expectedInstanceUid: input.expectedInstanceUid,
            actualInstanceUid,
          },
        );
      }
      if (
        input.expectedVersion !== undefined &&
        existingComponent.meta.version !== input.expectedVersion
      ) {
        throw new BowerError(
          "VERSION_CONFLICT",
          `Component "${existingComponent.meta.slug}" version conflict`,
          {
            slug: existingComponent.meta.slug,
            expectedVersion: input.expectedVersion,
            actualVersion: existingComponent.meta.version,
          },
        );
      }
      targetSlug = existingComponent.meta.slug;
      targetInstanceUid = actualInstanceUid;
      targetBaseVersion = existingComponent.meta.version;
      targetExisted = true;
    } else {
      targetSlug = await this.allocateNewComponentSlug();
      targetInstanceUid = crypto.randomUUID();
      targetBaseVersion = undefined;
    }
    if (input.tasteSlug) {
      const taste = await this.vaultManager.getTaste(input.tasteSlug);
      if (!taste) {
        throw new BowerError("TASTE_NOT_FOUND", `Taste not found: ${input.tasteSlug}`, {
          slug: input.tasteSlug,
        });
      }
    }
    this.assertActiveSessionMatches(input.session);

    const now = new Date().toISOString();
    const record = AiJobRecordSchema.parse({
      jobId: `job_${crypto.randomBytes(8).toString("hex")}`,
      kind: "component-replication",
      status: "queued",
      provider: providerConfig.provider,
      model: providerConfig.model,
      vaultInstanceKey: input.session.vaultInstanceKey,
      vaultEpoch: input.session.vaultEpoch,
      targetIdOrSlug: targetSlug,
      targetInstanceUid,
      ...(targetBaseVersion !== undefined ? { targetBaseVersion } : {}),
      sourceInspirationIds: uniqueSourceIds,
      createdAt: now,
      updatedAt: now,
    });

    this.jobs.set(record.jobId, {
      record,
      blobSha256s: sources.map((source) => source.blobSha256),
      abortController: new AbortController(),
      componentContext: {
        mode: "replication",
        ...(input.tasteSlug ? { tasteSlug: input.tasteSlug } : {}),
        brief: input.brief,
        sourceFrames: [],
        sources,
        targetExisted,
      },
    });
    this.trimTerminalHistory();
    this.pendingQueue.push(record.jobId);
    this.emitJobEvent(record);
    this.pumpQueue();
    return record;
  }

  async startComponentRefine(rawInput: StartComponentRefineInput): Promise<AiJobRecord> {
    if (this.disposed) {
      throw new BowerError("AI_JOB_CANCELLED", "AI job manager is disposed");
    }
    const input = StartComponentRefineInputSchema.parse(rawInput);
    this.assertActiveSessionMatches(input.session);
    const providerConfig = await this.resolveProviderConfig(input.provider);
    this.assertActiveSessionMatches(input.session);

    const { entity: existingComponent } = await this.vaultManager.ensureEntityInstanceUid(
      "component",
      input.componentSlug,
      { rejectDemoForAi: true, session: input.session },
    );
    this.assertActiveSessionMatches(input.session);
    const actualInstanceUid = existingComponent.meta.instanceUid;
    if (!actualInstanceUid) {
      throw new BowerError("INTERNAL_ERROR", "Expected persisted component instanceUid");
    }
    if (
      input.expectedInstanceUid !== undefined &&
      actualInstanceUid !== input.expectedInstanceUid
    ) {
      throw new BowerError(
        "ENTITY_INSTANCE_MISMATCH",
        `Component "${existingComponent.meta.slug}" instanceUid mismatch`,
        {
          slug: existingComponent.meta.slug,
          expectedInstanceUid: input.expectedInstanceUid,
          actualInstanceUid,
        },
      );
    }
    if (
      input.expectedVersion !== undefined &&
      existingComponent.meta.version !== input.expectedVersion
    ) {
      throw new BowerError(
        "VERSION_CONFLICT",
        `Component "${existingComponent.meta.slug}" version conflict`,
        {
          slug: existingComponent.meta.slug,
          expectedVersion: input.expectedVersion,
          actualVersion: existingComponent.meta.version,
        },
      );
    }

    const now = new Date().toISOString();
    const record = AiJobRecordSchema.parse({
      jobId: `job_${crypto.randomBytes(8).toString("hex")}`,
      kind: "component-refine",
      status: "queued",
      provider: providerConfig.provider,
      model: providerConfig.model,
      vaultInstanceKey: input.session.vaultInstanceKey,
      vaultEpoch: input.session.vaultEpoch,
      targetIdOrSlug: existingComponent.meta.slug,
      targetInstanceUid: actualInstanceUid,
      targetBaseVersion: existingComponent.meta.version,
      sourceInspirationIds: existingComponent.meta.sourceInspirationIds.slice(0, 8),
      createdAt: now,
      updatedAt: now,
    });

    this.jobs.set(record.jobId, {
      record,
      blobSha256s: [],
      abortController: new AbortController(),
      componentContext: {
        mode: "refine",
        ...(existingComponent.meta.tasteSlug
          ? { tasteSlug: existingComponent.meta.tasteSlug }
          : {}),
        instruction: input.instruction,
        sourceFrames: [],
        sources: [],
        targetExisted: true,
      },
    });
    this.trimTerminalHistory();
    this.pendingQueue.push(record.jobId);
    this.emitJobEvent(record);
    this.pumpQueue();
    return record;
  }

  getComponentProposalForApply(jobId: string): {
    record: AiJobRecord;
    proposal: AiComponentProposal;
    context: ComponentJobContext;
  } {
    const state = this.jobs.get(jobId);
    if (!state) {
      throw new BowerError("NOT_FOUND", `AI proposal not found: ${jobId}`, { jobId });
    }
    const proposal = state.record.componentReplicationResult ?? state.record.componentRefineResult;
    if (!proposal || !state.componentContext) {
      throw new BowerError("NOT_FOUND", `AI job has no component proposal: ${jobId}`, { jobId });
    }
    return { record: state.record, proposal, context: state.componentContext };
  }

  isComponentProposalApplied(jobId: string): boolean {
    return this.jobs.get(jobId)?.proposalApplied === true;
  }

  markComponentProposalApplied(jobId: string): void {
    const state = this.jobs.get(jobId);
    if (!state) {
      throw new BowerError("NOT_FOUND", `AI proposal not found: ${jobId}`, { jobId });
    }
    state.proposalApplied = true;
  }

  private getActiveSessionOrNull(): VaultSessionRef | null {
    try {
      const status = this.vaultManager.getStatus();
      if (!status.isOpen || !status.vaultInstanceKey || typeof status.vaultEpoch !== "number") {
        return null;
      }
      return {
        vaultInstanceKey: status.vaultInstanceKey,
        vaultEpoch: status.vaultEpoch,
      };
    } catch {
      return null;
    }
  }

  cancelJob(jobId: string, expectedSession?: VaultSessionRef): AiJobRecord {
    const activeSession = this.getActiveSessionOrNull();
    if (!activeSession) {
      throw new BowerError("VAULT_NOT_OPEN", "A Vault must be open to cancel AI jobs");
    }
    if (
      expectedSession &&
      (expectedSession.vaultInstanceKey !== activeSession.vaultInstanceKey ||
        expectedSession.vaultEpoch !== activeSession.vaultEpoch)
    ) {
      throw new BowerError(
        "VAULT_TARGET_MISMATCH",
        "Cancel request session does not match the active Vault",
        {
          expectedVaultInstanceKey: expectedSession.vaultInstanceKey,
          expectedVaultEpoch: expectedSession.vaultEpoch,
          actualVaultInstanceKey: activeSession.vaultInstanceKey,
          actualVaultEpoch: activeSession.vaultEpoch,
        },
      );
    }
    const state = this.jobs.get(jobId);
    if (!state) {
      throw new BowerError("NOT_FOUND", `AI job not found: ${jobId}`, { jobId });
    }
    if (
      state.record.vaultInstanceKey !== activeSession.vaultInstanceKey ||
      state.record.vaultEpoch !== activeSession.vaultEpoch
    ) {
      throw new BowerError(
        "VAULT_TARGET_MISMATCH",
        "AI job does not belong to the active Vault session",
        {
          jobId,
          expectedVaultInstanceKey: activeSession.vaultInstanceKey,
          expectedVaultEpoch: activeSession.vaultEpoch,
          actualVaultInstanceKey: state.record.vaultInstanceKey,
          actualVaultEpoch: state.record.vaultEpoch,
        },
      );
    }
    if (state.record.status === "queued" || state.record.status === "running") {
      return sanitizeJobForList(this.markCancelled(state, "AI job cancelled by user"));
    }
    return sanitizeJobForList(state.record);
  }

  listJobs(rawInput?: ListAiJobsInput): AiJobRecord[] {
    const activeSession = this.getActiveSessionOrNull();
    if (!activeSession) {
      return [];
    }
    const input = rawInput === undefined ? { limit: 50 } : ListAiJobsInputSchema.parse(rawInput);
    const matches: AiJobRecord[] = [];
    for (const state of this.jobs.values()) {
      const rec = state.record;
      if (
        rec.vaultInstanceKey !== activeSession.vaultInstanceKey ||
        rec.vaultEpoch !== activeSession.vaultEpoch
      ) {
        continue;
      }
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
    return matches
      .reverse()
      .slice(0, input.limit)
      .map((rec) => sanitizeJobForList(rec));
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

          const bodyBuffer = response.body ? await response.arrayBuffer() : null;
          if (jobSignal.aborted || callerSignal?.aborted) {
            throw new BowerError("AI_JOB_CANCELLED", "AI request was cancelled");
          }
          return new Response(bodyBuffer, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          });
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

  private assertNotAborted(signal: AbortSignal): void {
    if (signal.aborted) {
      throw new BowerError("AI_JOB_CANCELLED", "AI job was cancelled");
    }
  }

  private async executeComponentJob(
    state: InternalJobState,
    sessionRef: VaultSessionRef,
    providerConfig: ResolvedProviderConfig,
    budgetedFetch: FetchLike,
  ): Promise<void> {
    const context = state.componentContext;
    if (!context) {
      throw new BowerError("INTERNAL_ERROR", "Missing component AI job context");
    }
    const signal = state.abortController.signal;
    this.assertNotAborted(signal);
    this.assertActiveSessionMatches(sessionRef);

    const images: Uint8Array[] = [];
    const sourceFrames: ComponentAiSourceFrame[] = [];
    const sourceSummaries: ComponentSourceSummary[] = [];

    if (context.mode === "replication") {
      const sessionKey = formatMediaSessionKey(sessionRef);
      for (const source of context.sources) {
        this.assertNotAborted(signal);
        this.assertActiveSessionMatches(sessionRef);
        const { absPath } = this.vaultManager.resolveBlobFile(source.blobSha256, sessionRef);
        if (source.mediaKind === "video") {
          const extracted = await this.videoKeyframeExtractor({
            absPath,
            sha256: source.blobSha256,
            mimeType: source.mimeType as "video/mp4" | "video/webm",
            sessionKey,
            keyframeCount: source.keyframeCount,
          });
          this.assertNotAborted(signal);
          this.assertActiveSessionMatches(sessionRef);
          const frames = extracted.frames.slice(0, 1 + source.keyframeCount);
          if (frames.length === 0) {
            throw new BowerError(
              "MEDIA_PROBE_FAILED",
              "Video keyframe extraction returned no frames",
            );
          }
          const times: number[] = [];
          for (const frame of frames) {
            images.push(frame.jpeg);
            const timeMs = Math.max(0, Math.round(frame.timeMs));
            sourceFrames.push({ inspirationId: source.inspirationId, timeMs });
            times.push(timeMs);
          }
          sourceSummaries.push({
            inspirationId: source.inspirationId,
            title: source.title,
            mediaKind: "video",
            frameCount: frames.length,
            keyframeTimesMs: times,
          });
        } else {
          const bytes = await fsp.readFile(absPath);
          this.assertNotAborted(signal);
          this.assertActiveSessionMatches(sessionRef);
          images.push(new Uint8Array(bytes));
          sourceFrames.push({ inspirationId: source.inspirationId });
          sourceSummaries.push({
            inspirationId: source.inspirationId,
            title: source.title,
            mediaKind: source.mediaKind,
          });
        }
      }
      if (images.length > COMPONENT_AI_MAX_IMAGES) {
        throw new BowerError(
          "VALIDATION_ERROR",
          `Too many source images for component generation (${images.length} > ${COMPONENT_AI_MAX_IMAGES})`,
          { count: images.length, maxImages: COMPONENT_AI_MAX_IMAGES },
        );
      }
    }

    const taste = context.tasteSlug ? await this.vaultManager.getTaste(context.tasteSlug) : null;
    this.assertActiveSessionMatches(sessionRef);
    const recentComponents: ComponentHistoryEntry[] = this.vaultManager
      .listComponents()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, COMPONENT_RECENT_MEMORY_LIMIT)
      .map((meta) => ({
        slug: meta.slug,
        name: meta.name,
        updatedAt: meta.updatedAt,
        ...(meta.summary ? { summary: meta.summary } : {}),
        ...(meta.tags ? { tags: meta.tags } : {}),
        ...(meta.runtimeDeps ? { runtimeDeps: meta.runtimeDeps } : {}),
      }));
    const tasteContext: ComponentTasteSummaryInput = {
      ...(taste
        ? { manifest: taste.manifest, tokens: taste.tokens, designMd: taste.designMd }
        : {}),
      recentComponents,
    };
    const compileCheck = this.getCompileCheck();
    const common = {
      apiKey: providerConfig.apiKey,
      model: providerConfig.model,
      baseUrl: providerConfig.endpointUrl,
      signal,
      fetchImpl: budgetedFetch,
      tasteContext,
      compileCheck,
    };

    let proposal: AiComponentProposal;
    if (context.mode === "replication") {
      const brief = context.brief ?? "";
      const targetContext = {
        slug: state.record.targetIdOrSlug,
        ...(context.targetExisted && state.record.targetBaseVersion !== undefined
          ? { version: state.record.targetBaseVersion }
          : {}),
      };
      proposal =
        providerConfig.provider === "gemini"
          ? await replicateComponentWithGemini({
              ...common,
              images,
              brief,
              sourceSummaries,
              targetContext,
            })
          : await replicateComponentWithOpenAiCompatible({
              ...common,
              images,
              brief,
              sourceSummaries,
              targetContext,
              allowLocalLoopback: providerConfig.allowLocalLoopback,
              boundOrigin: providerConfig.boundOrigin,
            });
    } else {
      const current = await this.vaultManager.getComponent(state.record.targetIdOrSlug);
      if (!current) {
        throw new BowerError(
          "COMPONENT_NOT_FOUND",
          `Component not found: ${state.record.targetIdOrSlug}`,
          { slug: state.record.targetIdOrSlug },
        );
      }
      if (current.meta.isDemo === true) {
        throw new BowerError(
          "DEMO_ASSET_READONLY_FOR_AI",
          `Demo component "${current.meta.slug}" cannot accept AI proposals`,
          { slug: current.meta.slug },
        );
      }
      if (current.meta.instanceUid !== state.record.targetInstanceUid) {
        throw new BowerError(
          "ENTITY_INSTANCE_MISMATCH",
          `Component "${current.meta.slug}" instanceUid mismatch`,
          {
            slug: current.meta.slug,
            expectedInstanceUid: state.record.targetInstanceUid,
            actualInstanceUid: current.meta.instanceUid ?? null,
          },
        );
      }
      if (
        state.record.targetBaseVersion !== undefined &&
        current.meta.version !== state.record.targetBaseVersion
      ) {
        throw new BowerError(
          "VERSION_CONFLICT",
          `Component "${current.meta.slug}" version conflict`,
          {
            slug: current.meta.slug,
            expectedVersion: state.record.targetBaseVersion,
            actualVersion: current.meta.version,
          },
        );
      }
      let lastCompileErrors: string | null = null;
      try {
        await compileCheck({
          source: current.code,
          runtimeDeps: current.meta.runtimeDeps ?? ["react"],
        });
      } catch (error) {
        lastCompileErrors = describeComponentValidationError(error);
      }
      const instruction = context.instruction ?? "";
      const componentMeta = {
        slug: current.meta.slug,
        name: current.meta.name,
        version: current.meta.version,
        ...(current.meta.summary ? { summary: current.meta.summary } : {}),
        ...(current.meta.tags ? { tags: current.meta.tags } : {}),
      };
      proposal =
        providerConfig.provider === "gemini"
          ? await refineComponentWithGemini({
              ...common,
              instruction,
              currentCode: current.code,
              ...(current.meta.previewParams ? { previewParams: current.meta.previewParams } : {}),
              componentMeta,
              lastCompileErrors,
            })
          : await refineComponentWithOpenAiCompatible({
              ...common,
              instruction,
              currentCode: current.code,
              ...(current.meta.previewParams ? { previewParams: current.meta.previewParams } : {}),
              componentMeta,
              lastCompileErrors,
              allowLocalLoopback: providerConfig.allowLocalLoopback,
              boundOrigin: providerConfig.boundOrigin,
            });
    }

    this.assertNotAborted(signal);
    this.assertActiveSessionMatches(sessionRef);
    const promptHash = crypto
      .createHash("sha256")
      .update(
        `${COMPONENT_PROMPT_VERSION}\0${state.record.jobId}\0${
          context.brief ?? context.instruction ?? ""
        }\0${proposal.code}`,
      )
      .digest("hex");
    context.sourceFrames = [...sourceFrames];
    context.promptHash = promptHash;
    context.generatedAt = new Date().toISOString();
    const doneIso = new Date().toISOString();
    state.record = AiJobRecordSchema.parse({
      ...state.record,
      status: "succeeded",
      updatedAt: doneIso,
      completedAt: doneIso,
      ...(state.record.kind === "component-replication"
        ? { componentReplicationResult: proposal }
        : { componentRefineResult: proposal }),
    });
    this.emitJobEvent(state.record);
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
      const budgetedFetch = this.createBudgetedFetch(
        state.abortController.signal,
        providerConfig.boundOrigin,
      );
      if (
        state.record.kind === "component-replication" ||
        state.record.kind === "component-refine"
      ) {
        await this.executeComponentJob(state, sessionRef, providerConfig, budgetedFetch);
        return;
      }
      const imageBuffers = await this.readJobImageBytes(sessionRef, state.blobSha256s);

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
