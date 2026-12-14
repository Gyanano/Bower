import { createHash, randomUUID } from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildComponentTasteSummary, VaultManager } from "@bower/core";
import {
  type AiComponentProposal,
  type AiJobRecord,
  type AiSettings,
  AiSettingsSchema,
  type ApplyComponentAiProposalInput,
  BowerError,
  buildSandboxPreviewUrl,
  type CompileComponentPreviewInput,
  type CompileComponentPreviewResult,
  type ComponentDetail,
  type ComponentMeta,
  deriveTasteTokens,
  type InspirationMeta,
  renderTasteCssVariables,
  type StartComponentRefineInput,
  type StartComponentReplicationInput,
  type VaultEvent,
  type VaultStatus,
} from "@bower/shared";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  ComponentStudio,
  DEFAULT_PREVIEW_PARAMS,
  isComponentEditorOwner,
} from "@/components/studio/ComponentStudio";
import { StudioAiPanel, StudioAiRunBadge } from "@/components/studio/StudioAiPanel";
import {
  buildApplyComponentProposalInput,
  buildComponentRefineInput,
  buildComponentReplicationInput,
  computeComponentCodeDiff,
  formatComponentCodeDiff,
  formatStudioAiError,
  getStudioProposalPreview,
  isStudioAiJobRunning,
  type StudioAiBridge,
  StudioAiController,
  studioAiRunClassName,
} from "@/components/studio/studio-ai";
import {
  extractAiComponentProposal,
  hydrateAiJobRecord,
  isTrimmedAiProposalCode,
  STUDIO_AI_TRIMMED_CODE_PLACEHOLDER,
} from "@/lib/host-bridge-adapter";
import {
  formatPreviewSessionPartition,
  PREVIEW_CACHE_DIR_NAME,
  PreviewCompiler,
} from "../../main/preview-compiler";

const SESSION_KEY = "a".repeat(64);
const SESSION = { vaultInstanceKey: SESSION_KEY, vaultEpoch: 1 };
const COMPONENT_UID = "0b9d5f1e-7a0a-4e2e-9e95-6a2f0f2a2c11";
const FIXED_TIME = "2026-01-01T00:00:00.000Z";

const V1_CODE = [
  'import { useState } from "react";',
  "",
  "export default function Component() {",
  "  const [active, setActive] = useState(false);",
  '  return <button type="button" onClick={() => setActive((v) => !v)}>{active ? "开" : "关"}</button>;',
  "}",
  "",
].join("\n");

const V2_CODE = V1_CODE.replace('className=""', "")
  .replace('data-variant="v1"', "")
  .replace('<button type="button"', '<button type="button" data-sized="compact"');

const V3_CODE = V2_CODE.replace(
  '<button type="button"',
  '<button type="button" data-rounded="small"',
);

function makeInspiration(overrides: Partial<InspirationMeta> = {}): InspirationMeta {
  return {
    id: "insp_img",
    instanceUid: "11111111-1111-4111-8111-111111111111",
    blobSha256: "a".repeat(64),
    mimeType: "image/png",
    ext: "png",
    sizeBytes: 2048,
    width: 800,
    height: 600,
    mediaKind: "image",
    title: "发光按钮参考",
    notes: "",
    captureSource: "manual",
    boardSlugs: [],
    tags: [],
    paletteOklch: ["oklch(0.55 0.19 255)"],
    status: "active",
    createdAt: FIXED_TIME,
    updatedAt: FIXED_TIME,
    ...overrides,
  };
}

function makeMeta(overrides: Partial<ComponentMeta> = {}): ComponentMeta {
  return {
    slug: "studio-card",
    instanceUid: COMPONENT_UID,
    name: "磁吸光标按钮",
    category: "micro-interaction",
    framework: "react-tailwind",
    tasteSlug: "my-taste",
    sourceInspirationIds: ["insp_img"],
    summary: "光环随光标吸附并带弹性回弹的按钮",
    tags: ["弹性"],
    origin: "manual",
    runtimeDeps: ["react"],
    previewParams: { ...DEFAULT_PREVIEW_PARAMS },
    status: "draft",
    version: 1,
    createdAt: FIXED_TIME,
    updatedAt: FIXED_TIME,
    ...overrides,
  };
}

function makeDetail(overrides: Partial<ComponentDetail> = {}): ComponentDetail {
  return {
    meta: makeMeta(),
    code: V1_CODE,
    ...overrides,
  };
}

interface FakeBridgeController {
  bridge: StudioAiBridge;
  components: Map<string, ComponentDetail>;
  jobs: Map<string, AiJobRecord>;
  events: VaultEvent[];
  startedReplicationInputs: StartComponentReplicationInput[];
  startedRefineInputs: StartComponentRefineInput[];
  compileInputs: CompileComponentPreviewInput[];
  applyInputs: ApplyComponentAiProposalInput[];
  emitVaultEvent(event: VaultEvent): void;
  completeJob(
    jobId: string,
    proposal: AiComponentProposal,
    options?: { status?: "succeeded" | "failed"; errorCode?: string; errorMessage?: string },
  ): AiJobRecord;
  setKeyConfigured(configured: boolean): void;
}

function createFakeStudioBridge(options?: {
  keyConfigured?: boolean;
  initialComponents?: ComponentDetail[];
  inspirations?: InspirationMeta[];
}): FakeBridgeController {
  const components = new Map<string, ComponentDetail>(
    (options?.initialComponents ?? [makeDetail()]).map((detail) => [detail.meta.slug, detail]),
  );
  const inspirations: InspirationMeta[] = options?.inspirations ?? [
    makeInspiration(),
    makeInspiration({
      id: "insp_vid",
      instanceUid: "22222222-2222-4222-8222-222222222222",
      blobSha256: "b".repeat(64),
      mimeType: "video/mp4",
      ext: "mp4",
      mediaKind: "video",
      durationMs: 4000,
      posterSha256: "c".repeat(64),
      title: "动态按钮视频",
    }),
  ];
  const jobs = new Map<string, AiJobRecord>();
  const listeners = new Set<(event: VaultEvent) => void>();
  const events: VaultEvent[] = [];
  const startedReplicationInputs: StartComponentReplicationInput[] = [];
  const startedRefineInputs: StartComponentRefineInput[] = [];
  const compileInputs: CompileComponentPreviewInput[] = [];
  const applyInputs: ApplyComponentAiProposalInput[] = [];
  let keyConfigured = options?.keyConfigured ?? true;
  let seq = 0;
  const nowIso = () => new Date().toISOString();
  const assertSession = (session: { vaultInstanceKey: string; vaultEpoch: number }) => {
    if (session.vaultInstanceKey !== SESSION_KEY || session.vaultEpoch !== SESSION.vaultEpoch) {
      throw new BowerError("VAULT_TARGET_MISMATCH", "Stale vault session target");
    }
  };
  const emitVaultEvent = (event: VaultEvent) => {
    events.push(event);
    for (const listener of listeners) {
      listener(event);
    }
  };
  const createJobRecord = (
    kind: AiJobRecord["kind"],
    input: {
      targetSlug: string;
      targetInstanceUid: string;
      targetBaseVersion?: number;
      sourceIds: string[];
    },
  ): AiJobRecord => {
    seq += 1;
    const now = nowIso();
    const job: AiJobRecord = {
      jobId: `job_mock_${seq}`,
      kind,
      status: "queued",
      provider: "gemini",
      model: "gemini-2.5-flash",
      vaultInstanceKey: SESSION.vaultInstanceKey,
      vaultEpoch: SESSION.vaultEpoch,
      targetIdOrSlug: input.targetSlug,
      targetInstanceUid: input.targetInstanceUid,
      ...(input.targetBaseVersion !== undefined
        ? { targetBaseVersion: input.targetBaseVersion }
        : {}),
      sourceInspirationIds: input.sourceIds,
      createdAt: now,
      updatedAt: now,
    };
    jobs.set(job.jobId, job);
    return job;
  };
  const bridge = {
    vault: {
      getStatus: async (): Promise<VaultStatus> => ({
        isOpen: true,
        vaultDir: "/mock/vault",
        cacheDir: "/mock/cache",
        indexDbPath: null,
        manifest: null,
        counts: {
          inspirations: inspirations.length,
          boards: 0,
          tastes: 1,
          components: components.size,
        },
        lastReconciledAt: null,
        vaultInstanceKey: SESSION.vaultInstanceKey,
        vaultEpoch: SESSION.vaultEpoch,
        demoClearGeneration: 0,
      }),
    },
    events: {
      onVaultEvent: (listener: (event: VaultEvent) => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    inspirations: {
      list: async (query?: { includeDemo?: boolean }) => {
        if (query?.includeDemo === false) {
          return inspirations.filter((item) => item.isDemo !== true);
        }
        return [...inspirations];
      },
    },
    secrets: {
      getAiKeyStatus: async (provider: AiSettings["activeProvider"]) => ({
        provider,
        configured: keyConfigured,
        updatedAt: keyConfigured ? FIXED_TIME : null,
        keyHint: keyConfigured ? "AIza••••test" : null,
      }),
    },
    ai: {
      getSettings: async (): Promise<AiSettings> =>
        AiSettingsSchema.parse({ activeProvider: "gemini" }),
      startComponentReplication: async (
        input: StartComponentReplicationInput,
      ): Promise<AiJobRecord> => {
        const parsed = input;
        assertSession(parsed.session);
        startedReplicationInputs.push(parsed);
        for (const sourceId of parsed.sourceInspirationIds) {
          const source = inspirations.find((item) => item.id === sourceId);
          if (!source) {
            throw new BowerError("INSPIRATION_NOT_FOUND", `Inspiration not found: ${sourceId}`);
          }
          if (source.isDemo) {
            throw new BowerError("DEMO_ASSET_READONLY_FOR_AI", "Demo inspiration rejected");
          }
        }
        const existing = parsed.targetSlug ? components.get(parsed.targetSlug) : undefined;
        if (parsed.targetSlug && !existing) {
          throw new BowerError("COMPONENT_NOT_FOUND", `Component not found: ${parsed.targetSlug}`);
        }
        if (existing?.meta.isDemo) {
          throw new BowerError("DEMO_ASSET_READONLY_FOR_AI", "Demo component rejected");
        }
        if (
          parsed.expectedInstanceUid &&
          existing?.meta.instanceUid !== parsed.expectedInstanceUid
        ) {
          throw new BowerError("ENTITY_INSTANCE_MISMATCH", "Component instanceUid mismatch");
        }
        if (parsed.expectedVersion && existing?.meta.version !== parsed.expectedVersion) {
          throw new BowerError("VERSION_CONFLICT", "Component version conflict");
        }
        const targetSlug = parsed.targetSlug ?? `ai-component-${seq + 1}`;
        return createJobRecord("component-replication", {
          targetSlug,
          targetInstanceUid: existing?.meta.instanceUid ?? randomUUID(),
          ...(existing ? { targetBaseVersion: existing.meta.version } : {}),
          sourceIds: [...parsed.sourceInspirationIds],
        });
      },
      startComponentRefine: async (input: StartComponentRefineInput): Promise<AiJobRecord> => {
        const parsed = input;
        assertSession(parsed.session);
        startedRefineInputs.push(parsed);
        const existing = components.get(parsed.componentSlug);
        if (!existing) {
          throw new BowerError(
            "COMPONENT_NOT_FOUND",
            `Component not found: ${parsed.componentSlug}`,
          );
        }
        if (existing.meta.isDemo) {
          throw new BowerError("DEMO_ASSET_READONLY_FOR_AI", "Demo component rejected");
        }
        if (
          parsed.expectedInstanceUid &&
          existing.meta.instanceUid !== parsed.expectedInstanceUid
        ) {
          throw new BowerError("ENTITY_INSTANCE_MISMATCH", "Component instanceUid mismatch");
        }
        if (parsed.expectedVersion && existing.meta.version !== parsed.expectedVersion) {
          throw new BowerError("VERSION_CONFLICT", "Component version conflict");
        }
        return createJobRecord("component-refine", {
          targetSlug: existing.meta.slug,
          targetInstanceUid: existing.meta.instanceUid ?? COMPONENT_UID,
          targetBaseVersion: existing.meta.version,
          sourceIds: [...existing.meta.sourceInspirationIds],
        });
      },
      cancelJob: async (jobId: string) => {
        const job = jobs.get(jobId);
        if (!job) {
          throw new BowerError("NOT_FOUND", `AI job not found: ${jobId}`);
        }
        const cancelled: AiJobRecord = {
          ...job,
          status: "cancelled",
          updatedAt: nowIso(),
          completedAt: nowIso(),
          errorCode: "AI_JOB_CANCELLED",
          errorMessage: "AI job cancelled",
        };
        jobs.set(jobId, cancelled);
        emitVaultEvent({
          type: "ai:job:updated",
          vaultInstanceKey: SESSION.vaultInstanceKey,
          vaultEpoch: SESSION.vaultEpoch,
          ts: nowIso(),
          job: cancelled,
        });
        return cancelled;
      },
      listJobs: async () => [...jobs.values()],
    },
    components: {
      list: async () => [...components.values()].map((detail) => detail.meta),
      get: async (slug: string) => components.get(slug) ?? null,
      upsert: async (input: {
        slug: string;
        name: string;
        category: string;
        runtimeDeps?: string[];
        code: string;
      }) => {
        const existing = components.get(input.slug);
        const detail: ComponentDetail = {
          meta: makeMeta({
            ...existing?.meta,
            slug: input.slug,
            name: input.name,
            category: input.category,
            version: existing ? existing.meta.version + 1 : 1,
          }),
          code: input.code,
        };
        components.set(input.slug, detail);
        return detail;
      },
      compilePreview: async (
        input: CompileComponentPreviewInput,
      ): Promise<CompileComponentPreviewResult> => {
        compileInputs.push(input);
        const cacheKey = createHash("sha256")
          .update(String(input.code ?? input.slug ?? ""))
          .digest("hex");
        return {
          cacheKey,
          previewUrl: buildSandboxPreviewUrl(cacheKey),
          compiledAt: nowIso(),
          durationMs: 2,
          bundleBytes: Math.max(1, (input.code ?? "").length),
          warnings: [],
        };
      },
      applyAiProposal: async (input: ApplyComponentAiProposalInput) => {
        const parsed = input;
        assertSession(parsed.session);
        applyInputs.push(parsed);
        const job = jobs.get(parsed.proposalId);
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
        const slug = parsed.slug ?? job.targetIdOrSlug;
        const existing = components.get(slug);
        if (existing?.meta.isDemo) {
          throw new BowerError("DEMO_ASSET_READONLY_FOR_AI", "Demo component rejected");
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
        const mergedTags = [
          ...new Set([...(existing?.meta.tags ?? []), ...proposal.aestheticTags]),
        ].slice(0, 24);
        const meta: ComponentMeta = makeMeta({
          ...existing?.meta,
          slug,
          instanceUid: existing?.meta.instanceUid ?? job.targetInstanceUid,
          name: existing?.meta.name ?? slug,
          category: existing?.meta.category ?? "micro-interaction",
          tags: mergedTags,
          origin: "ai-replicate",
          runtimeDeps: [...proposal.runtimeDeps],
          previewParams: proposal.previewParams ?? existing?.meta.previewParams,
          summary: proposal.summary,
          version: existing ? existing.meta.version + 1 : 1,
          createdAt: existing?.meta.createdAt ?? now,
          updatedAt: now,
          aiReplication: {
            sourceInspirationIds:
              job.sourceInspirationIds.length > 0 ? job.sourceInspirationIds : [job.jobId],
            provider: job.provider,
            model: job.model,
            promptHash: createHash("sha256").update(`${job.jobId}\0${proposal.code}`).digest("hex"),
            promptVersion: "component-v1",
            createdAt: now,
            ...(existing?.meta.slug ? { baseComponentSlug: existing.meta.slug } : {}),
            ...(existing ? { baseComponentVersion: existing.meta.version } : {}),
            jobId: job.jobId,
          },
        });
        const detail: ComponentDetail = { meta, code: proposal.code };
        components.set(slug, detail);
        if (existing) {
          const updated = { ...job, status: "succeeded" as const, updatedAt: now };
          jobs.set(job.jobId, updated);
        }
        emitVaultEvent({
          type: "component:upserted",
          vaultInstanceKey: SESSION.vaultInstanceKey,
          vaultEpoch: SESSION.vaultEpoch,
          ts: now,
          component: meta,
          entity: "component",
          action: existing ? "updated" : "created",
          slug,
          counts: {
            inspirations: inspirations.length,
            boards: 0,
            tastes: 1,
            components: components.size,
          },
          requiresFullRefresh: false,
        });
        return detail;
      },
    },
  } as unknown as StudioAiBridge;

  return {
    bridge,
    components,
    jobs,
    events,
    startedReplicationInputs,
    startedRefineInputs,
    compileInputs,
    applyInputs,
    emitVaultEvent,
    setKeyConfigured: (configured: boolean) => {
      keyConfigured = configured;
    },
    completeJob: (
      jobId: string,
      proposal: AiComponentProposal,
      completion?: { status?: "succeeded" | "failed"; errorCode?: string; errorMessage?: string },
    ) => {
      const job = jobs.get(jobId);
      if (!job) {
        throw new Error(`Unknown job: ${jobId}`);
      }
      const now = nowIso();
      const status = completion?.status ?? "succeeded";
      const next: AiJobRecord = {
        ...job,
        status,
        updatedAt: now,
        completedAt: now,
        ...(status === "succeeded"
          ? job.kind === "component-replication"
            ? { componentReplicationResult: proposal }
            : { componentRefineResult: proposal }
          : {}),
        ...(completion?.errorCode ? { errorCode: completion.errorCode } : {}),
        ...(completion?.errorMessage ? { errorMessage: completion.errorMessage } : {}),
      };
      jobs.set(jobId, next);
      emitVaultEvent({
        type: "ai:job:updated",
        vaultInstanceKey: SESSION.vaultInstanceKey,
        vaultEpoch: SESSION.vaultEpoch,
        ts: now,
        job: next,
      });
      return next;
    },
  };
}

async function waitForCondition(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for condition");
}

function createDeferredVoid(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function collectFilesRecursive(dir: string): Promise<string[]> {
  let entries: Array<{ name: string; isDirectory(): boolean }>;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: string }).code === "ENOENT"
    ) {
      return [];
    }
    throw error;
  }
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFilesRecursive(fullPath)));
    } else {
      files.push(fullPath);
    }
  }
  return files;
}

function makeProposal(overrides: Partial<AiComponentProposal> = {}): AiComponentProposal {
  return {
    summary: "AI 磁吸按钮",
    code: V2_CODE,
    runtimeDeps: ["react"],
    previewParams: { ...DEFAULT_PREVIEW_PARAMS, viewport: { width: 720, height: 420 } },
    aestheticTags: ["弹性", "高光"],
    designNotes: "柔和回弹",
    warnings: [],
    ...overrides,
  };
}

describe("Studio AI pure helpers", () => {
  it("builds validated replication, refine and apply inputs", () => {
    const replication = buildComponentReplicationInput({
      session: SESSION,
      sourceInspirationIds: ["insp_img", "insp_vid"],
      brief: "  做一个磁吸按钮  ",
      tasteSlug: "my-taste",
      target: {
        slug: "studio-card",
        expectedInstanceUid: COMPONENT_UID,
        expectedVersion: 2,
      },
    });
    expect(replication).toMatchObject({
      session: SESSION,
      sourceInspirationIds: ["insp_img", "insp_vid"],
      brief: "做一个磁吸按钮",
      tasteSlug: "my-taste",
      targetSlug: "studio-card",
      expectedInstanceUid: COMPONENT_UID,
      expectedVersion: 2,
    });
    expect(() =>
      buildComponentReplicationInput({
        session: SESSION,
        sourceInspirationIds: [],
        brief: "x",
      }),
    ).toThrowError(expect.objectContaining({ code: "VALIDATION_ERROR" }));
    expect(() =>
      buildComponentReplicationInput({
        session: SESSION,
        sourceInspirationIds: ["insp_img"],
        brief: "x".repeat(501),
      }),
    ).toThrowError(expect.objectContaining({ code: "VALIDATION_ERROR" }));

    const refine = buildComponentRefineInput({
      session: SESSION,
      componentSlug: "studio-card",
      instruction: "  收敛圆角  ",
      expectedInstanceUid: COMPONENT_UID,
      expectedVersion: 3,
    });
    expect(refine).toMatchObject({
      componentSlug: "studio-card",
      instruction: "收敛圆角",
      expectedInstanceUid: COMPONENT_UID,
      expectedVersion: 3,
    });
    const applyInput = buildApplyComponentProposalInput({
      session: SESSION,
      proposalId: "job_mock_1",
      slug: "studio-card",
      expectedInstanceUid: COMPONENT_UID,
      expectedVersion: 1,
    });
    expect(applyInput).toMatchObject({
      proposalId: "job_mock_1",
      slug: "studio-card",
      expectedInstanceUid: COMPONENT_UID,
      expectedVersion: 1,
    });
  });

  it("computes line diff, running class hooks and friendly errors", () => {
    const diff = computeComponentCodeDiff(V1_CODE, V3_CODE);
    expect(diff.additions).toBeGreaterThan(0);
    expect(diff.removals).toBeGreaterThan(0);
    expect(diff.lines.some((line) => line.kind === "add")).toBe(true);
    expect(diff.lines.some((line) => line.kind === "remove")).toBe(true);
    const diffText = formatComponentCodeDiff(diff.lines);
    expect(diffText).toContain("+ ");
    expect(diffText).toContain("- ");

    expect(isStudioAiJobRunning({ ...makeJob("queued") })).toBe(true);
    expect(isStudioAiJobRunning({ ...makeJob("running") })).toBe(true);
    expect(isStudioAiJobRunning({ ...makeJob("succeeded") })).toBe(false);
    expect(isStudioAiJobRunning(null)).toBe(false);

    expect(studioAiRunClassName("ai-button", false)).toBe("ai-button");
    expect(studioAiRunClassName("ai-button", false)).not.toContain("ai-rainbow-active");
    expect(studioAiRunClassName("ai-button", true)).toBe("ai-button ai-rainbow-active");
    expect(studioAiRunClassName("", true)).toBe("ai-rainbow-active");

    expect(formatStudioAiError({ code: "AI_NOT_CONFIGURED", message: "missing" })).toContain(
      "密钥",
    );
    expect(formatStudioAiError({ code: "VERSION_CONFLICT", message: "conflict" })).toContain(
      "版本",
    );
    expect(
      formatStudioAiError({ code: "AI_ENDPOINT_ORIGIN_CHANGED", message: "origin" }),
    ).toContain("地址");
    expect(formatStudioAiError({ code: "COMPONENT_COMPILE_FAILED", message: "编译失败" })).toBe(
      "编译失败",
    );
    expect(formatStudioAiError(new Error("plain"))).toBe("plain");
  });

  it("hydrates AI job proposals and detects trimmed placeholder code", () => {
    const proposal = makeProposal();
    const job: AiJobRecord = {
      ...makeJob("succeeded"),
      componentReplicationResult: proposal,
    };
    const hydrated = hydrateAiJobRecord(job);
    expect(hydrated).not.toBe(job);
    expect(hydrated.componentReplicationResult).not.toBe(proposal);
    expect(hydrated.componentReplicationResult?.aestheticTags).toEqual(["弹性", "高光"]);
    expect(extractAiComponentProposal(hydrated)?.summary).toBe("AI 磁吸按钮");
    expect(isTrimmedAiProposalCode(STUDIO_AI_TRIMMED_CODE_PLACEHOLDER)).toBe(true);
    expect(isTrimmedAiProposalCode(V1_CODE)).toBe(false);
  });

  it("renders idle AI badge with zero running animation hook and running badge with conditional class", () => {
    const idleHtml = renderToStaticMarkup(
      React.createElement(StudioAiRunBadge, { isAiRunning: false }),
    );
    expect(idleHtml).toContain('data-ai-state="idle"');
    expect(idleHtml).not.toContain("ai-rainbow-active");

    const runningHtml = renderToStaticMarkup(
      React.createElement(StudioAiRunBadge, { isAiRunning: true }),
    );
    expect(runningHtml).toContain('data-ai-state="running"');
    expect(runningHtml).toContain("ai-rainbow-active");
  });
});

function makeJob(status: AiJobRecord["status"]): AiJobRecord {
  return {
    jobId: "job_mock_1",
    kind: "component-replication",
    status,
    provider: "gemini",
    model: "gemini-2.5-flash",
    vaultInstanceKey: SESSION.vaultInstanceKey,
    vaultEpoch: SESSION.vaultEpoch,
    targetIdOrSlug: "studio-card",
    targetInstanceUid: COMPONENT_UID,
    targetBaseVersion: 1,
    sourceInspirationIds: ["insp_img"],
    createdAt: FIXED_TIME,
    updatedAt: FIXED_TIME,
  };
}

describe("Studio AI renderer integration", () => {
  it("renders Studio AI creation controls inside ComponentStudio with idle zero animation", () => {
    const detail = makeDetail();
    const html = renderToStaticMarkup(
      React.createElement(ComponentStudio, {
        component: detail,
        bridge: null,
        activeTaste: null,
        tasteOptions: [],
        activeTasteSlug: "",
        onSelectTasteSlug: () => undefined,
        onShowStatusToast: () => undefined,
      }),
    );
    expect(html).toContain("AI 复刻与微调");
    expect(html).toContain("AI 复刻此组件");
    expect(html).toContain("一句话复刻说明");
    expect(html).toContain("继续 AI 二次微调");
    expect(html).not.toContain("ai-rainbow-active");
    expect(html).toContain('data-ai-state="idle"');

    const emptyHtml = renderToStaticMarkup(
      React.createElement(ComponentStudio, {
        component: null,
        bridge: null,
        activeTaste: null,
        tasteOptions: [],
        activeTasteSlug: "",
        onSelectTasteSlug: () => undefined,
        onShowStatusToast: () => undefined,
      }),
    );
    expect(emptyHtml).toContain("AI 复刻为新组件");
    expect(emptyHtml).not.toContain("ai-rainbow-active");
  });

  it("walks the full loop: select media -> brief -> proposal sandbox preview -> accept v+1 -> refine -> tags enter next summary", async () => {
    const fake = createFakeStudioBridge();
    let currentComponent: ComponentDetail | null = fake.components.get("studio-card") ?? null;
    const toasts: Array<{ tone: string; title: string }> = [];
    const acceptedContexts: Array<{ initiatingComponentSlug: string | null }> = [];
    const controller = new StudioAiController({
      bridge: fake.bridge,
      getComponent: () => currentComponent,
      getTasteSlug: () => "my-taste",
      onShowStatusToast: (tone, title) => {
        toasts.push({ tone, title });
      },
      onProposalAccepted: (detail, context) => {
        acceptedContexts.push(context);
        currentComponent = detail;
      },
    });
    controller.attach();
    await controller.refreshKeyStatus();
    const sources = await controller.loadSources();
    expect(sources.map((source) => source.id)).toEqual(["insp_img", "insp_vid"]);
    expect(controller.getState().selectedSourceIds).toEqual(["insp_img"]);

    controller.setSelectedSourceIds(["insp_img", "insp_vid"]);
    controller.setBrief("  做一个吸光且带弹性的暗色按钮  ");
    const startedJob = await controller.startReplication({ target: currentComponent });
    expect(startedJob?.kind).toBe("component-replication");
    expect(fake.startedReplicationInputs[0]).toMatchObject({
      sourceInspirationIds: ["insp_img", "insp_vid"],
      brief: "做一个吸光且带弹性的暗色按钮",
      targetSlug: "studio-card",
      expectedInstanceUid: COMPONENT_UID,
      expectedVersion: 1,
      tasteSlug: "my-taste",
    });
    expect(controller.getState().isAiRunning).toBe(true);
    const runningProposalState = controller.getState();
    const runningHtml = renderToStaticMarkup(
      React.createElement(StudioAiPanel, {
        controller,
        state: runningProposalState,
        component: currentComponent,
        onShowStatusToast: () => undefined,
      }),
    );
    expect(runningHtml).toContain("ai-rainbow-active");
    expect(runningHtml).toContain("取消任务");

    fake.completeJob(startedJob?.jobId ?? "", makeProposal());
    await waitForCondition(
      () => controller.getState().proposalPreview !== null && !controller.getState().isAiRunning,
    );
    expect(controller.getState().isAiRunning).toBe(false);
    expect(controller.getState().proposalJob?.jobId).toBe(startedJob?.jobId);
    const proposalPreview = getStudioProposalPreview(controller.getState());
    expect(proposalPreview?.previewUrl).toMatch(
      /^bower-sandbox:\/\/preview\/[0-9a-f]{64}\/index\.html$/,
    );
    expect(fake.compileInputs.at(-1)?.code).toBe(V2_CODE);
    expect(fake.compileInputs.at(-1)?.tasteSlug).toBe("my-taste");

    const proposalHtml = renderToStaticMarkup(
      React.createElement(StudioAiPanel, {
        controller,
        state: controller.getState(),
        component: currentComponent,
        onShowStatusToast: () => undefined,
      }),
    );
    expect(proposalHtml).toContain("AI 提案 v2");
    expect(proposalHtml).toContain("采纳存入我的组件库");
    expect(proposalHtml).toContain("继续 AI 二次微调");
    expect(proposalHtml).toContain("复制代码");
    expect(proposalHtml).toContain("变更对比");
    expect(proposalHtml).toContain("完整源码");
    expect(proposalHtml).toContain("提案已在封闭预览区加载");
    expect(proposalHtml).not.toContain("ai-rainbow-active");

    const accepted = await controller.acceptProposal();
    expect(accepted?.meta.version).toBe(2);
    expect(acceptedContexts.at(-1)).toMatchObject({
      initiatingComponentSlug: "studio-card",
      initiatingInstanceUid: COMPONENT_UID,
    });
    expect(
      isComponentEditorOwner("studio-card", acceptedContexts.at(-1)?.initiatingComponentSlug),
    ).toBe(true);
    expect(
      isComponentEditorOwner("other-card", acceptedContexts.at(-1)?.initiatingComponentSlug),
    ).toBe(false);
    expect(isComponentEditorOwner("", null)).toBe(true);
    expect(accepted?.meta.instanceUid).toBe(COMPONENT_UID);
    expect(accepted?.meta.tags).toEqual(["弹性", "高光"]);
    expect(accepted?.meta.aiReplication?.jobId).toBe(startedJob?.jobId);
    expect(accepted?.code).toBe(V2_CODE);
    expect(fake.applyInputs[0]).toMatchObject({
      proposalId: startedJob?.jobId,
      slug: "studio-card",
      expectedInstanceUid: COMPONENT_UID,
      expectedVersion: 1,
    });
    expect(controller.getState().proposalJob).toBeNull();
    expect(controller.getState().lastAppliedDetail?.meta.version).toBe(2);

    controller.setInstruction("把按钮圆角再收敛一点");
    const refineJob = await controller.startRefine({ component: currentComponent });
    expect(refineJob?.kind).toBe("component-refine");
    expect(fake.startedRefineInputs[0]).toMatchObject({
      componentSlug: "studio-card",
      instruction: "把按钮圆角再收敛一点",
      expectedInstanceUid: COMPONENT_UID,
      expectedVersion: 2,
    });
    fake.completeJob(
      refineJob?.jobId ?? "",
      makeProposal({
        summary: "AI 磁吸按钮 · 克制版",
        code: V3_CODE,
        aestheticTags: ["克制", "高光"],
        designNotes: "缩小圆角并降低回弹幅度",
      }),
    );
    await waitForCondition(() => controller.getState().proposalPreview !== null);
    const refined = await controller.acceptProposal();
    expect(refined?.meta.version).toBe(3);
    expect(refined?.meta.tags).toEqual(["弹性", "高光", "克制"]);
    expect(refined?.meta.aiReplication?.baseComponentVersion).toBe(2);

    const currentComponents = [...fake.components.values()].map((detail) => detail.meta);
    const summaryForNextPrompt = buildComponentTasteSummary({
      manifest: { slug: "my-taste", name: "个人风格", summary: "克制高光", tags: ["暗色"] },
      recentComponents: currentComponents.map((meta) => ({
        slug: meta.slug,
        name: meta.name,
        summary: meta.summary,
        tags: meta.tags,
        runtimeDeps: meta.runtimeDeps,
        updatedAt: meta.updatedAt,
      })),
    });
    expect(summaryForNextPrompt).toContain("已采纳组件审美标签频次");
    expect(summaryForNextPrompt).toContain("弹性");
    expect(summaryForNextPrompt).toContain("高光");
    expect(summaryForNextPrompt).toContain("克制");
    expect(toasts.some((toast) => toast.title === "已存入我的组件库")).toBe(true);
  });

  it("requires AI key configuration and triggers the existing key drawer hint without blocking preview", async () => {
    const fake = createFakeStudioBridge({ keyConfigured: false });
    let drawerReason: string | undefined;
    const openDrawer = vi.fn((reason?: string) => {
      drawerReason = reason;
    });
    const toasts: Array<{ tone: string; title: string }> = [];
    const controller = new StudioAiController({
      bridge: fake.bridge,
      getComponent: () => fake.components.get("studio-card") ?? null,
      onOpenAiKeyDrawer: openDrawer,
      onShowStatusToast: (tone, title) => {
        toasts.push({ tone, title });
      },
    });
    controller.attach();
    await controller.loadSources();
    controller.setSelectedSourceIds(["insp_img"]);
    controller.setBrief("没有密钥也要优雅提示");
    const job = await controller.startReplication();
    expect(job).toBeNull();
    expect(openDrawer).toHaveBeenCalledTimes(1);
    expect(drawerReason).toContain("AI 密钥");
    expect(fake.startedReplicationInputs).toHaveLength(0);
    expect(controller.getState().error).toContain("密钥");
    expect(controller.getState().isAiRunning).toBe(false);
    expect(toasts.some((toast) => toast.title === "请先配置 AI 密钥")).toBe(true);

    const offlineDetail = makeDetail();
    const offlineHtml = renderToStaticMarkup(
      React.createElement(ComponentStudio, {
        component: offlineDetail,
        bridge: null,
        activeTaste: null,
        tasteOptions: [],
        activeTasteSlug: "",
        onSelectTasteSlug: () => undefined,
        onShowStatusToast: () => undefined,
      }),
    );
    expect(offlineHtml).toContain("复制源码");
    expect(offlineHtml).toContain("保存组件");
    expect(offlineHtml).not.toContain("ai-rainbow-active");
  });

  it("removes running state and animation hooks on cancellation and Vault switch", async () => {
    const fake = createFakeStudioBridge();
    const controller = new StudioAiController({
      bridge: fake.bridge,
      getComponent: () => fake.components.get("studio-card") ?? null,
    });
    controller.attach();
    await controller.loadSources();
    controller.setSelectedSourceIds(["insp_img"]);
    controller.setBrief("取消测试");
    await controller.startReplication();
    expect(controller.getState().isAiRunning).toBe(true);
    expect(studioAiRunClassName("ai-button", controller.getState().isAiRunning)).toContain(
      "ai-rainbow-active",
    );
    const cancelled = await controller.cancelActiveJob();
    expect(cancelled?.status).toBe("cancelled");
    expect(controller.getState().activeJob).toBeNull();
    expect(controller.getState().isAiRunning).toBe(false);
    expect(studioAiRunClassName("ai-button", controller.getState().isAiRunning)).not.toContain(
      "ai-rainbow-active",
    );

    const secondJob = await controller.startReplication();
    expect(secondJob?.status).toBe("queued");
    expect(controller.getState().isAiRunning).toBe(true);
    fake.emitVaultEvent({
      type: "vault:switched",
      vaultInstanceKey: "d".repeat(64),
      vaultEpoch: 2,
      ts: FIXED_TIME,
      vaultDir: "/mock/vault-b",
      vaultId: "550e8400-e29b-41d4-a716-446655440000",
      demoClearGeneration: 0,
    });
    expect(controller.getState().activeJob).toBeNull();
    expect(controller.getState().isAiRunning).toBe(false);
    expect(controller.getState().proposalJob).toBeNull();
    expect(studioAiRunClassName("ai-button", controller.getState().isAiRunning)).not.toContain(
      "ai-rainbow-active",
    );
  });

  it("[R2-B5] aborts proposal preview with zero compilePreview IPC and zero Vault B cache writes when Vault switches during getStatus", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-studio-ai-b5-"));
    const vaultB = new VaultManager({ cacheRootOverride: path.join(root, "cache") });
    try {
      await vaultB.open(path.join(root, "vault-b"), { name: "Vault B", createIfMissing: true });
      const statusB = vaultB.getStatus();
      const statusBKey = statusB.vaultInstanceKey;
      const statusBCacheDir = statusB.cacheDir;
      if (!statusBKey || !statusBCacheDir) {
        throw new Error("Expected open Vault B status");
      }
      const previewCompiler = new PreviewCompiler({
        vaultManager: vaultB,
        assetsDir: path.resolve(import.meta.dirname, "../../main/sandbox-assets"),
      });
      const fake = createFakeStudioBridge();
      const controller = new StudioAiController({
        bridge: fake.bridge,
        getComponent: () => fake.components.get("studio-card") ?? null,
      });
      controller.attach();

      const getStatusGate = createDeferredVoid();
      let getStatusStarted = false;
      fake.bridge.vault.getStatus = async () => {
        getStatusStarted = true;
        await getStatusGate.promise;
        return statusB;
      };
      const compilePreviewSpy = vi.fn(
        async (input: CompileComponentPreviewInput): Promise<CompileComponentPreviewResult> => {
          return previewCompiler.compile({
            session: input.session,
            source: input.code ?? V1_CODE,
            runtimeDeps: input.runtimeDeps,
            forceRecompile: Boolean(input.forceRecompile),
            tasteTokensCss: renderTasteCssVariables(deriveTasteTokens({}).tokens),
          });
        },
      );
      fake.bridge.components.compilePreview = compilePreviewSpy;

      const job: AiJobRecord = {
        ...makeJob("succeeded"),
        jobId: "job_mock_b5_switch",
        targetIdOrSlug: "studio-card",
        componentReplicationResult: makeProposal(),
      };
      const originalCompileProposal = controller.compileProposal.bind(controller);
      let compilePromise: Promise<CompileComponentPreviewResult | null> | null = null;
      vi.spyOn(controller, "compileProposal").mockImplementation((targetJob) => {
        compilePromise = originalCompileProposal(targetJob);
        return compilePromise;
      });

      controller.handleJobEvent(job);
      await waitForCondition(() => getStatusStarted);
      fake.emitVaultEvent({
        type: "vault:switched",
        vaultInstanceKey: statusBKey,
        vaultEpoch: statusB.vaultEpoch,
        ts: FIXED_TIME,
        vaultDir: "/mock/vault-b",
        vaultId: "550e8400-e29b-41d4-a716-446655440000",
        demoClearGeneration: 0,
      });
      getStatusGate.resolve();
      await waitForCondition(() => compilePromise !== null);
      const result = await compilePromise;

      expect(result).toBeNull();
      expect(compilePreviewSpy).not.toHaveBeenCalled();
      expect(fake.compileInputs).toHaveLength(0);
      expect(compilePromise).not.toBeNull();
      const partitionDir = path.join(
        statusBCacheDir,
        PREVIEW_CACHE_DIR_NAME,
        formatPreviewSessionPartition(statusBKey, statusB.vaultEpoch),
      );
      expect(await collectFilesRecursive(partitionDir)).toEqual([]);
      expect(
        await collectFilesRecursive(path.join(statusBCacheDir, PREVIEW_CACHE_DIR_NAME)),
      ).toEqual([]);
    } finally {
      await vaultB.close().catch(() => undefined);
      await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("[B6] preserves B's unsaved draft when delayed AI adopt of A finishes, and discards adopt result on Vault A->B switch", async () => {
    const fake = createFakeStudioBridge();
    const acceptedEvents: Array<{
      detail: ComponentDetail;
      initiatingComponentSlug: string | null;
      initiatingEditGeneration?: number;
    }> = [];
    let activeSlug = "studio-card";
    let activeEditGen = 1;
    const liveSession: { vaultInstanceKey: string; vaultEpoch: number } | null = {
      vaultInstanceKey: SESSION_KEY,
      vaultEpoch: 1,
    };

    const controller = new StudioAiController({
      bridge: fake.bridge,
      getSession: async () => liveSession,
      getComponent: () =>
        activeSlug === "studio-card"
          ? (fake.components.get("studio-card") ?? null)
          : makeDetail({
              meta: makeMeta({
                slug: "comp-b",
                instanceUid: "22222222-2222-4222-8222-222222222222",
                name: "Component B",
              }),
              code: "// unsaved B",
            }),
      getEditGeneration: () => activeEditGen,
      onProposalAccepted: (detail, context) => {
        acceptedEvents.push({
          detail,
          initiatingComponentSlug: context.initiatingComponentSlug,
          initiatingEditGeneration: context.initiatingEditGeneration,
        });
      },
    });
    controller.attach();
    await controller.loadSources();
    controller.setSelectedSourceIds(["insp_img"]);
    controller.setBrief("Delayed AI adopt test");
    const job = await controller.startReplication();
    fake.completeJob(job?.jobId ?? "", makeProposal());
    await waitForCondition(() => controller.getState().proposalJob !== null);

    // 1. Delayed applyAiProposal for studio-card (A), switch to comp-b (B) mid-flight
    let releaseApply!: (detail: ComponentDetail) => void;
    vi.spyOn(fake.bridge.components, "applyAiProposal").mockImplementationOnce(
      async () =>
        await new Promise<ComponentDetail>((resolve) => {
          releaseApply = resolve;
        }),
    );
    const adoptPromise = controller.acceptProposal();
    await waitForCondition(() => typeof releaseApply === "function");

    activeSlug = "comp-b";
    activeEditGen = 2;
    const adoptedA = makeDetail({
      meta: makeMeta({ slug: "studio-card", version: 2 }),
      code: V2_CODE,
    });
    releaseApply(adoptedA);
    const result1 = await adoptPromise;
    expect(result1?.meta.slug).toBe("studio-card");
    expect(acceptedEvents.at(-1)?.initiatingComponentSlug).toBe("studio-card");
    expect(acceptedEvents.at(-1)?.initiatingEditGeneration).toBe(1);
    expect(activeSlug).toBe("comp-b");
    expect(activeEditGen).toBe(2);

    // 2. Vault switch A->B while applyAiProposal is in flight -> discards completely
    const fake2 = createFakeStudioBridge();
    const accepted2: ComponentDetail[] = [];
    const toasts2: string[] = [];
    let session2: { vaultInstanceKey: string; vaultEpoch: number } | null = {
      vaultInstanceKey: SESSION_KEY,
      vaultEpoch: 1,
    };
    const controller2 = new StudioAiController({
      bridge: fake2.bridge,
      getSession: async () => session2,
      getComponent: () => fake2.components.get("studio-card") ?? null,
      onShowStatusToast: (_tone, title) => toasts2.push(title),
      onProposalAccepted: (detail) => accepted2.push(detail),
    });
    controller2.attach();
    await controller2.loadSources();
    controller2.setSelectedSourceIds(["insp_img"]);
    controller2.setBrief("Vault switch adopt test");
    const job2 = await controller2.startReplication();
    fake2.completeJob(job2?.jobId ?? "", makeProposal());
    await waitForCondition(() => controller2.getState().proposalJob !== null);

    let releaseApply2!: (detail: ComponentDetail) => void;
    vi.spyOn(fake2.bridge.components, "applyAiProposal").mockImplementationOnce(
      async () =>
        await new Promise<ComponentDetail>((resolve) => {
          releaseApply2 = resolve;
        }),
    );
    const adoptPromise2 = controller2.acceptProposal();
    await waitForCondition(() => typeof releaseApply2 === "function");

    session2 = { vaultInstanceKey: "b".repeat(64), vaultEpoch: 2 };
    fake2.emitVaultEvent({
      type: "vault:switched",
      vaultInstanceKey: "b".repeat(64),
      vaultEpoch: 2,
      ts: FIXED_TIME,
      vaultDir: "/mock/vault-b",
      vaultId: "550e8400-e29b-41d4-a716-446655440000",
      demoClearGeneration: 0,
    });
    releaseApply2(
      makeDetail({ meta: makeMeta({ slug: "studio-card", version: 2 }), code: V2_CODE }),
    );
    const result2 = await adoptPromise2;
    expect(result2).toBeNull();
    expect(accepted2).toEqual([]);
    expect(toasts2).not.toContain("已存入我的组件库");
    expect(controller2.getState().lastAppliedDetail).toBeNull();
  });
});
