import { describe, expect, it } from "vitest";
import {
  AiComponentProposalSchema,
  AiJobKindSchema,
  AiJobRecordSchema,
  ApplyComponentAiProposalInputSchema,
  ApplyComponentAiProposalResultSchema,
  BOWER_SANDBOX_SCHEME,
  BowerError,
  buildSandboxPreviewUrl,
  CompileComponentPreviewInputSchema,
  CompileComponentPreviewResultSchema,
  ComponentMetaSchema,
  createMockBowerHostBridge,
  ExportComponentBundleInputSchema,
  ExportComponentBundleResultSchema,
  ImageExtSchema,
  ImageMimeTypeSchema,
  ImportMediaInputSchema,
  InspirationMetaSchema,
  IPC_CHANNELS,
  isSandboxPreviewAsset,
  MAX_COMPONENT_SOURCE_CHARS,
  MAX_GIF_BYTES,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  MAX_VIDEO_DURATION_MS,
  MAX_VIDEO_EDGE,
  MediaExtSchema,
  type MediaKind,
  MediaKindSchema,
  MediaMimeTypeSchema,
  PREVIEW_SCHEME,
  StartComponentRefineInputSchema,
  StartComponentReplicationInputSchema,
} from "../index.js";
import {
  FIXED_TIMESTAMP,
  makeComponentMeta,
  makeInspirationMeta,
  VALID_SHA256,
} from "./test-fixtures.js";

const VALID_SESSION = { vaultInstanceKey: VALID_SHA256, vaultEpoch: 1 };
const VALID_PROVENANCE = {
  sourceInspirationIds: ["insp_01abcdef"],
  provider: "gemini",
  model: "gemini-2.5-flash",
  promptHash: VALID_SHA256,
  promptVersion: "component-v1",
  brief: "做一个吸光且带弹性的暗色按钮",
  createdAt: FIXED_TIMESTAMP,
} as const;

function expectBowerError(fn: () => unknown, code: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(BowerError.isBowerError(caught)).toBe(true);
  if (!BowerError.isBowerError(caught)) {
    throw new Error(`Expected BowerError with code ${code}`);
  }
  expect(caught.code).toBe(code);
}

describe("Stage 0 media contracts", () => {
  it("keeps legacy image meta valid and accepts gif and video optional fields", () => {
    const legacy = makeInspirationMeta();
    expect(InspirationMetaSchema.parse(legacy)).toEqual(legacy);
    expect(InspirationMetaSchema.parse(JSON.parse(JSON.stringify(legacy)))).toEqual(legacy);

    const gif = InspirationMetaSchema.parse({
      ...makeInspirationMeta(),
      mimeType: "image/gif",
      ext: "gif",
      mediaKind: "gif",
      durationMs: 1200,
      frameCount: 24,
    });
    expect(gif.mediaKind).toBe("gif");
    expect(gif.durationMs).toBe(1200);
    expect(gif.frameCount).toBe(24);

    const mp4 = InspirationMetaSchema.parse({
      ...makeInspirationMeta(),
      mimeType: "video/mp4",
      ext: "mp4",
      mediaKind: "video",
      sizeBytes: 10 * 1024 * 1024,
      width: 3840,
      height: 2160,
      durationMs: 60_000,
      posterSha256: VALID_SHA256,
      hasAudio: true,
    });
    expect(mp4.mimeType).toBe("video/mp4");
    expect(mp4.ext).toBe("mp4");
    expect(mp4.posterSha256).toBe(VALID_SHA256);
    expect(mp4.hasAudio).toBe(true);

    const webm = InspirationMetaSchema.parse({
      ...makeInspirationMeta(),
      mimeType: "video/webm",
      ext: "webm",
      mediaKind: "video",
      durationMs: 0,
      posterSha256: VALID_SHA256,
      hasAudio: false,
    });
    expect(webm.ext).toBe("webm");
    expect(webm.hasAudio).toBe(false);
  });

  it("rejects invalid media fields, mismatched enums and unknown keys", () => {
    const patches: Array<Record<string, unknown>> = [
      { mediaKind: "animated-gif" },
      { mediaKind: "audio" },
      { durationMs: -1 },
      { durationMs: 1.5 },
      { frameCount: 0 },
      { frameCount: -2 },
      { posterSha256: "A".repeat(64) },
      { posterSha256: "short" },
      { hasAudio: "yes" },
      { mimeType: "video/quicktime" },
      { ext: "mov" },
      { mimeType: "image/svg+xml" },
      { ext: "svg" },
      { unexpectedField: true },
    ];
    for (const patch of patches) {
      expect(InspirationMetaSchema.safeParse({ ...makeInspirationMeta(), ...patch }).success).toBe(
        false,
      );
    }
  });

  it("keeps ImageMimeTypeSchema and ImageExtSchema as aliases of media schemas", () => {
    expect(ImageMimeTypeSchema).toBe(MediaMimeTypeSchema);
    expect(ImageExtSchema).toBe(MediaExtSchema);
    for (const kind of ["image", "gif", "video"]) {
      expect(MediaKindSchema.safeParse(kind).success).toBe(true);
    }
    expect(MediaKindSchema.safeParse("animated-gif").success).toBe(false);
    for (const mimeType of ["video/mp4", "video/webm", "image/gif"]) {
      expect(MediaMimeTypeSchema.safeParse(mimeType).success).toBe(true);
    }
    expect(MediaMimeTypeSchema.safeParse("video/quicktime").success).toBe(false);
    for (const ext of ["mp4", "webm", "gif"]) {
      expect(MediaExtSchema.safeParse(ext).success).toBe(true);
    }
    expect(MediaExtSchema.safeParse("mov").success).toBe(false);
  });

  it("freezes media limits and new IPC channel names", () => {
    expect(MAX_VIDEO_BYTES).toBe(200 * 1024 * 1024);
    expect(MAX_VIDEO_DURATION_MS).toBe(60_000);
    expect(MAX_VIDEO_EDGE).toBe(3840);
    expect(MAX_GIF_BYTES).toBe(MAX_IMAGE_BYTES);
    expect(IPC_CHANNELS.inspirations.importMedia).toBe("bower:inspirations:importMedia");
    expect(IPC_CHANNELS.components.compilePreview).toBe("bower:components:compilePreview");
    expect(IPC_CHANNELS.components.applyAiProposal).toBe("bower:components:applyAiProposal");
    expect(IPC_CHANNELS.components.exportBundle).toBe("bower:components:exportBundle");
    expect(IPC_CHANNELS.ai.startComponentReplication).toBe("bower:ai:startComponentReplication");
    expect(IPC_CHANNELS.ai.startComponentRefine).toBe("bower:ai:startComponentRefine");
    for (const code of [
      "MEDIA_PROBE_FAILED",
      "MEDIA_TOO_LONG",
      "MEDIA_TOO_LARGE",
      "MEDIA_DIMENSIONS_UNSUPPORTED",
      "UNSUPPORTED_MEDIA_FORMAT",
      "COMPONENT_IMPORT_NOT_ALLOWED",
      "COMPONENT_SOURCE_INVALID",
      "COMPONENT_COMPILE_FAILED",
      "NOT_IMPLEMENTED",
    ] as const) {
      expect(new BowerError(code, "contract test").code).toBe(code);
    }
  });
});

describe("Stage 0 component SSOT contracts", () => {
  it("keeps legacy component meta valid with zero migration", () => {
    const legacy = makeComponentMeta();
    expect(ComponentMetaSchema.parse(legacy)).toEqual(legacy);
    expect(ComponentMetaSchema.parse(JSON.parse(JSON.stringify(legacy)))).toEqual(legacy);
  });

  it("accepts all new optional component fields and applies preview/publication defaults", () => {
    const parsed = ComponentMetaSchema.parse({
      ...makeComponentMeta(),
      instanceUid: "0b9d5f1e-7a0a-4e2e-9e95-6a2f0f2a2c11",
      summary: "光环随光标吸附并带弹性回弹的 CTA 按钮",
      tags: ["弹性", "微交互", "暗色高光"],
      origin: "ai-replicate",
      runtimeDeps: ["react", "lucide-react", "motion"],
      previewParams: {
        viewport: { width: 720, height: 420 },
        background: "taste",
        scale: 1,
        defaultProps: { label: "立即体验", delayMs: 120, active: true, optional: null },
        autoplay: true,
        respectReducedMotion: true,
      },
      aiReplication: VALID_PROVENANCE,
      publication: {
        visibility: "public",
        slug: "magnetic-cursor-button",
        freeCopyQuota: 2,
        pricingTier: "pro",
      },
    });
    expect(parsed.instanceUid).toBe("0b9d5f1e-7a0a-4e2e-9e95-6a2f0f2a2c11");
    expect(parsed.summary).toContain("按钮");
    expect(parsed.tags).toEqual(["弹性", "微交互", "暗色高光"]);
    expect(parsed.origin).toBe("ai-replicate");
    expect(parsed.runtimeDeps).toEqual(["react", "lucide-react", "motion"]);
    expect(parsed.previewParams?.viewport).toEqual({ width: 720, height: 420 });
    expect(parsed.previewParams?.defaultProps).toEqual({
      label: "立即体验",
      delayMs: 120,
      active: true,
      optional: null,
    });
    expect(parsed.aiReplication).toEqual(VALID_PROVENANCE);
    expect(parsed.publication).toEqual({
      visibility: "public",
      slug: "magnetic-cursor-button",
      freeCopyQuota: 2,
      pricingTier: "pro",
    });

    const withDefaults = ComponentMetaSchema.parse({
      ...makeComponentMeta(),
      previewParams: {},
      publication: {},
    });
    expect(withDefaults.previewParams).toEqual({
      viewport: { width: 720, height: 480 },
      background: "taste",
      scale: 1,
      defaultProps: {},
      autoplay: true,
      respectReducedMotion: true,
    });
    expect(withDefaults.publication).toEqual({ visibility: "private", pricingTier: "free" });
  });

  it("rejects non-whitelisted runtimeDeps, invalid provenance, publication tiers and unknown keys", () => {
    const badProvenanceCases: Array<Record<string, unknown>> = [
      { ...VALID_PROVENANCE, provider: "anthropic" },
      { ...VALID_PROVENANCE, model: "" },
      { ...VALID_PROVENANCE, promptHash: "A".repeat(64) },
      { ...VALID_PROVENANCE, promptHash: "short" },
      { ...VALID_PROVENANCE, sourceInspirationIds: [] },
      { ...VALID_PROVENANCE, sourceInspirationIds: ["../escape"] },
      { ...VALID_PROVENANCE, createdAt: "not-a-timestamp" },
      { ...VALID_PROVENANCE, unexpectedProvenance: true },
    ];
    const patches: Array<Record<string, unknown>> = [
      ...badProvenanceCases.map((aiReplication) => ({ aiReplication })),
      { runtimeDeps: ["lodash"] },
      { runtimeDeps: ["react", "fs"] },
      { runtimeDeps: ["node:fs"] },
      { runtimeDeps: Array.from({ length: 9 }, () => "react") },
      { tags: [""] },
      { tags: Array.from({ length: 25 }, () => "tag") },
      { summary: "x".repeat(1001) },
      { origin: "web" },
      { instanceUid: "not-a-uuid" },
      { previewParams: { scale: 3 } },
      { previewParams: { scale: 0.1 } },
      { previewParams: { background: "neon" } },
      { previewParams: { viewport: { width: 100, height: 200 } } },
      { previewParams: { viewport: { width: 720, height: 100 } } },
      { previewParams: { defaultProps: { nested: { value: 1 } } } },
      { previewParams: { unexpectedPreviewField: true } },
      { publication: { visibility: "unlisted" } },
      { publication: { visibility: "friends" } },
      { publication: { pricingTier: "team" } },
      { publication: { freeCopyQuota: -1 } },
      { publication: { freeCopyQuota: 101 } },
      { publication: { freeCopyQuota: 1.5 } },
      { publication: { slug: "../escape" } },
      { publication: { unexpectedPublicationField: true } },
      { apiKey: "sk-secret" },
    ];
    for (const patch of patches) {
      expect(ComponentMetaSchema.safeParse({ ...makeComponentMeta(), ...patch }).success).toBe(
        false,
      );
    }
  });
});

describe("Stage 0 IPC, AI proposal and sandbox preview contracts", () => {
  it("validates ImportMediaInputSchema path-only imports", () => {
    const parsed = ImportMediaInputSchema.parse({
      filePath: "C:\\clips\\demo.mp4",
      title: "Demo Clip",
      tags: ["motion"],
      expectedSession: VALID_SESSION,
    });
    expect(parsed.filePath).toBe("C:\\clips\\demo.mp4");
    expect(parsed.captureSource).toBe("manual");
    expect(parsed.boardSlugs).toEqual([]);
    expect(parsed.tags).toEqual(["motion"]);

    expect(ImportMediaInputSchema.safeParse({}).success).toBe(false);
    expect(ImportMediaInputSchema.safeParse({ filePath: "" }).success).toBe(false);
    expect(
      ImportMediaInputSchema.safeParse({ filePath: "/clips/demo.mp4", bytesBase64: "AAAA" })
        .success,
    ).toBe(false);
    expect(
      ImportMediaInputSchema.safeParse({
        filePath: "/clips/demo.mp4",
        bytes: new Uint8Array([1, 2, 3]),
      }).success,
    ).toBe(false);
    expect(
      ImportMediaInputSchema.safeParse({ filePath: "/clips/demo.mp4", clientClipId: "clip_1" })
        .success,
    ).toBe(false);
    expect(ImportMediaInputSchema.safeParse({ filePath: "x".repeat(4097) }).success).toBe(false);
    expect(ImportMediaInputSchema.safeParse({ filePath: "/images/shot.png" }).success).toBe(true);
  });

  it("validates new AiJobKinds, component proposal and start/apply schemas", () => {
    for (const kind of [
      "image-analysis",
      "taste-distillation",
      "component-replication",
      "component-refine",
    ]) {
      expect(AiJobKindSchema.safeParse(kind).success).toBe(true);
    }
    expect(AiJobKindSchema.safeParse("component-other").success).toBe(false);

    const proposal = AiComponentProposalSchema.parse({
      summary: "磁吸光标按钮",
      code: "export default function Component() { return <button />; }",
      runtimeDeps: ["react"],
      previewParams: { viewport: { width: 720, height: 420 } },
    });
    expect(proposal.aestheticTags).toEqual([]);
    expect(proposal.warnings).toEqual([]);
    expect(proposal.previewParams?.background).toBe("taste");

    expect(
      AiComponentProposalSchema.safeParse({
        summary: "too big",
        code: "x".repeat(MAX_COMPONENT_SOURCE_CHARS + 1),
        runtimeDeps: ["react"],
      }).success,
    ).toBe(false);
    expect(
      AiComponentProposalSchema.safeParse({
        summary: "bad dep",
        code: "x",
        runtimeDeps: ["lodash"],
      }).success,
    ).toBe(false);
    expect(
      AiComponentProposalSchema.safeParse({
        summary: "empty deps",
        code: "x",
        runtimeDeps: [],
      }).success,
    ).toBe(false);
    expect(
      AiComponentProposalSchema.safeParse({
        summary: "extra",
        code: "x",
        runtimeDeps: ["react"],
        unexpectedField: true,
      }).success,
    ).toBe(false);

    const job = AiJobRecordSchema.parse({
      jobId: "job_mock_1",
      kind: "component-replication",
      status: "queued",
      provider: "gemini",
      model: "gemini-2.5-flash",
      vaultInstanceKey: VALID_SHA256,
      vaultEpoch: 1,
      targetIdOrSlug: "studio-card",
      targetInstanceUid: "0b9d5f1e-7a0a-4e2e-9e95-6a2f0f2a2c11",
      sourceInspirationIds: ["insp_01abcdef"],
      createdAt: FIXED_TIMESTAMP,
      updatedAt: FIXED_TIMESTAMP,
      componentReplicationResult: proposal,
    });
    expect(job.componentReplicationResult?.summary).toBe("磁吸光标按钮");

    const replicationInput = StartComponentReplicationInputSchema.parse({
      session: VALID_SESSION,
      sourceInspirationIds: ["insp_01abcdef"],
      brief: "做一个磁吸按钮",
      keyframeTimes: [0, 2500],
    });
    expect(replicationInput.brief).toBe("做一个磁吸按钮");
    expect(
      StartComponentReplicationInputSchema.safeParse({
        session: VALID_SESSION,
        sourceInspirationIds: [],
        brief: "empty sources",
      }).success,
    ).toBe(false);
    expect(
      StartComponentReplicationInputSchema.safeParse({
        session: VALID_SESSION,
        sourceInspirationIds: ["a", "b", "c", "d", "e"],
        brief: "too many sources",
      }).success,
    ).toBe(false);
    expect(
      StartComponentReplicationInputSchema.safeParse({
        session: VALID_SESSION,
        sourceInspirationIds: ["insp_01abcdef"],
        brief: "   ",
      }).success,
    ).toBe(false);
    expect(
      StartComponentReplicationInputSchema.safeParse({
        session: VALID_SESSION,
        sourceInspirationIds: ["insp_01abcdef"],
        brief: "x".repeat(501),
      }).success,
    ).toBe(false);

    const refineInput = StartComponentRefineInputSchema.parse({
      session: VALID_SESSION,
      componentSlug: "studio-card",
      instruction: "让回弹更柔和",
      expectedVersion: 1,
    });
    expect(refineInput.instruction).toBe("让回弹更柔和");
    expect(
      StartComponentRefineInputSchema.safeParse({
        session: VALID_SESSION,
        componentSlug: "../escape",
        instruction: "bad slug",
      }).success,
    ).toBe(false);
    expect(
      StartComponentRefineInputSchema.safeParse({
        session: VALID_SESSION,
        componentSlug: "studio-card",
        instruction: "",
      }).success,
    ).toBe(false);

    const applyInput = ApplyComponentAiProposalInputSchema.parse({
      session: VALID_SESSION,
      proposalId: "job_mock_1",
      slug: "studio-card",
      expectedInstanceUid: "0b9d5f1e-7a0a-4e2e-9e95-6a2f0f2a2c11",
      expectedVersion: 1,
    });
    expect(applyInput.proposalId).toBe("job_mock_1");
    expect(
      ApplyComponentAiProposalInputSchema.safeParse({
        session: VALID_SESSION,
        slug: "studio-card",
      }).success,
    ).toBe(false);
    expect(
      ApplyComponentAiProposalInputSchema.safeParse({
        session: VALID_SESSION,
        proposalId: "job_mock_1",
        unexpectedField: true,
      }).success,
    ).toBe(false);
    expect(
      ApplyComponentAiProposalResultSchema.parse({
        meta: makeComponentMeta(),
        code: "export default function Component() { return null; }",
      }).meta.slug,
    ).toBe("studio-card");
  });

  it("validates compile preview and export bundle input/result contracts", () => {
    expect(CompileComponentPreviewInputSchema.parse({ slug: "studio-card" })).toMatchObject({
      slug: "studio-card",
      forceRecompile: false,
    });
    const inlineInput = CompileComponentPreviewInputSchema.parse({
      code: "export default function Component() { return null; }",
    });
    expect(inlineInput.forceRecompile).toBe(false);
    expect(CompileComponentPreviewInputSchema.safeParse({}).success).toBe(false);
    expect(
      CompileComponentPreviewInputSchema.safeParse({
        code: "x".repeat(MAX_COMPONENT_SOURCE_CHARS + 1),
      }).success,
    ).toBe(false);
    expect(
      CompileComponentPreviewInputSchema.safeParse({ slug: "studio-card", unexpected: true })
        .success,
    ).toBe(false);

    const compiled = CompileComponentPreviewResultSchema.parse({
      cacheKey: VALID_SHA256,
      previewUrl: buildSandboxPreviewUrl(VALID_SHA256),
      compiledAt: FIXED_TIMESTAMP,
      durationMs: 12,
      bundleBytes: 1024,
    });
    expect(compiled.warnings).toEqual([]);
    expect(
      CompileComponentPreviewResultSchema.safeParse({
        ...compiled,
        previewUrl: `bower-sandbox://preview/${VALID_SHA256}/../index.html`,
      }).success,
    ).toBe(false);
    expect(
      CompileComponentPreviewResultSchema.safeParse({
        ...compiled,
        cacheKey: VALID_SHA256.toUpperCase(),
      }).success,
    ).toBe(false);
    expect(
      CompileComponentPreviewResultSchema.safeParse({ ...compiled, bundleBytes: 0 }).success,
    ).toBe(false);

    const exportInput = ExportComponentBundleInputSchema.parse({
      session: VALID_SESSION,
      slug: "studio-card",
      targetDir: "C:\\exports",
    });
    expect(exportInput.targetDir).toBe("C:\\exports");
    expect(ExportComponentBundleInputSchema.safeParse({ slug: "studio-card" }).success).toBe(false);
    expect(
      ExportComponentBundleInputSchema.safeParse({
        session: VALID_SESSION,
        slug: "studio-card",
        targetDir: "",
      }).success,
    ).toBe(false);
    expect(
      ExportComponentBundleInputSchema.safeParse({
        session: VALID_SESSION,
        slug: "studio-card",
        targetDir: "C:\\exports",
        unexpected: true,
      }).success,
    ).toBe(false);

    const exported = ExportComponentBundleResultSchema.parse({
      slug: "studio-card",
      exportDir: "C:\\exports\\studio-card",
      files: ["index.html", "bundle.js", "tokens.css", "preview-base.css", "meta.json"],
      exportedAt: FIXED_TIMESTAMP,
    });
    expect(exported.files).toHaveLength(5);
    expect(
      ExportComponentBundleResultSchema.safeParse({
        ...exported,
        files: ["index.html", "evil.sh"],
      }).success,
    ).toBe(false);
    expect(ExportComponentBundleResultSchema.safeParse({ ...exported, files: [] }).success).toBe(
      false,
    );
  });

  it("builds safe bower-sandbox preview URLs and rejects traversal boundaries", () => {
    expect(BOWER_SANDBOX_SCHEME).toBe("bower-sandbox");
    expect(PREVIEW_SCHEME).toBe(BOWER_SANDBOX_SCHEME);
    expect(buildSandboxPreviewUrl(VALID_SHA256)).toBe(
      `bower-sandbox://preview/${VALID_SHA256}/index.html`,
    );
    expect(buildSandboxPreviewUrl(VALID_SHA256, "bundle.js")).toBe(
      `bower-sandbox://preview/${VALID_SHA256}/bundle.js`,
    );
    expect(buildSandboxPreviewUrl(VALID_SHA256, "tokens.css")).toBe(
      `bower-sandbox://preview/${VALID_SHA256}/tokens.css`,
    );
    expect(buildSandboxPreviewUrl(VALID_SHA256, "preview-base.css")).toBe(
      `bower-sandbox://preview/${VALID_SHA256}/preview-base.css`,
    );
    expect(isSandboxPreviewAsset("index.html")).toBe(true);
    expect(isSandboxPreviewAsset("meta.json")).toBe(false);

    for (const cacheKey of [
      VALID_SHA256.toUpperCase(),
      VALID_SHA256.slice(0, 63),
      `${VALID_SHA256}/../x`,
      "../".repeat(10),
      "",
    ]) {
      expectBowerError(() => buildSandboxPreviewUrl(cacheKey), "INVALID_SHA256");
    }
    for (const asset of [
      "meta.json",
      "../index.html",
      "photo.png",
      "",
      "index.html?x=1",
      "bundle.js/",
    ]) {
      expectBowerError(
        () => buildSandboxPreviewUrl(VALID_SHA256, asset as never),
        "VALIDATION_ERROR",
      );
    }
  });

  it("implements default mock bridge methods for new contracts", async () => {
    const { bridge } = createMockBowerHostBridge({ seedStarterDemo: true });
    const status = await bridge.vault.getStatus();
    const session = {
      vaultInstanceKey: status.vaultInstanceKey,
      vaultEpoch: status.vaultEpoch,
    };

    const imported = await bridge.inspirations.importMedia({
      filePath: "C:\\clips\\demo.mp4",
      title: "Demo Clip",
    });
    expect(imported.inspiration.mediaKind).toBe("video");
    expect(imported.inspiration.mimeType).toBe("video/mp4");
    expect(imported.inspiration.ext).toBe("mp4");
    expect(imported.inspiration.durationMs).toBeGreaterThan(0);
    expect(imported.inspiration.posterSha256).toBe(imported.inspiration.blobSha256);

    const videoOnly = await bridge.inspirations.list({ mediaKind: "video" });
    expect(videoOnly.map((item) => item.id)).toEqual([imported.inspiration.id]);
    const page = await bridge.inspirations.listPage({ mediaKind: "video", limit: 10 });
    expect(page.total).toBe(1);

    const compiled = await bridge.components.compilePreview({
      code: "export default function Component() { return null; }",
      runtimeDeps: ["react"],
      previewParams: { viewport: { width: 640, height: 360 } },
    });
    expect(CompileComponentPreviewResultSchema.parse(compiled).previewUrl).toBe(
      buildSandboxPreviewUrl(compiled.cacheKey),
    );
    const compiledBySlug = await bridge.components.compilePreview({ slug: "demo-action-bar" });
    expect(compiledBySlug.cacheKey).toMatch(/^[0-9a-f]{64}$/);

    const exported = await bridge.components.exportBundle({
      session,
      slug: "demo-action-bar",
      targetDir: "C:\\exports\\",
    });
    expect(ExportComponentBundleResultSchema.parse(exported).exportDir).toBe(
      "C:\\exports/demo-action-bar",
    );
    expect(exported.files).toEqual([
      "index.html",
      "bundle.js",
      "tokens.css",
      "preview-base.css",
      "meta.json",
    ]);

    const upserted = await bridge.components.upsert({
      slug: "studio-card",
      name: "Studio Card",
      category: "surfaces",
      tags: ["弹性"],
      runtimeDeps: ["react"],
      previewParams: { viewport: { width: 640, height: 360 } },
      publication: { visibility: "public", pricingTier: "pro", freeCopyQuota: 2 },
      code: "export default function Component() { return null; }",
    });
    expect(upserted.meta.tags).toEqual(["弹性"]);
    expect(upserted.meta.previewParams?.viewport).toEqual({ width: 640, height: 360 });
    expect(upserted.meta.publication).toMatchObject({
      visibility: "public",
      pricingTier: "pro",
      freeCopyQuota: 2,
    });
    expect(upserted.meta.instanceUid).toBeDefined();

    const replicationJob = await bridge.ai.startComponentReplication({
      session,
      sourceInspirationIds: [imported.inspiration.id],
      brief: "复刻磁吸按钮",
      targetSlug: "studio-card",
      expectedVersion: 1,
    });
    expect(replicationJob.kind).toBe("component-replication");
    expect(replicationJob.status).toBe("queued");
    expect(replicationJob.sourceInspirationIds).toEqual([imported.inspiration.id]);

    const refineJob = await bridge.ai.startComponentRefine({
      session,
      componentSlug: "studio-card",
      instruction: "让回弹更柔和",
      expectedVersion: 1,
    });
    expect(refineJob.kind).toBe("component-refine");
    expect(refineJob.targetBaseVersion).toBe(1);

    await expect(
      bridge.components.applyAiProposal({ session, proposalId: refineJob.jobId }),
    ).rejects.toThrow("AI job has no component proposal");
  });
});

describe("Stage 0 media kind type contract", () => {
  it("exposes the literal union expected by parallel tracks", () => {
    const kinds: readonly MediaKind[] = ["image", "gif", "video"];
    expect(kinds).toEqual(["image", "gif", "video"]);
  });
});
