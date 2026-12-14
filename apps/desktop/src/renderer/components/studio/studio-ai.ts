import {
  type AiComponentProposal,
  type AiJobRecord,
  type AiProviderId,
  type ApplyComponentAiProposalInput,
  ApplyComponentAiProposalInputSchema,
  BowerError,
  type BowerHostBridge,
  type CompileComponentPreviewResult,
  type ComponentDetail,
  type InspirationMeta,
  type StartComponentRefineInput,
  StartComponentRefineInputSchema,
  type StartComponentReplicationInput,
  StartComponentReplicationInputSchema,
  type VaultEvent,
  type VaultSessionRef,
} from "@bower/shared";
import {
  extractAiComponentProposal,
  hydrateAiJobRecord,
  isComponentAiJob,
  isTrimmedAiProposalCode,
} from "@/lib/host-bridge-adapter";

export type StudioAiBridge = Pick<
  BowerHostBridge,
  "ai" | "components" | "inspirations" | "vault" | "secrets" | "events"
> &
  Partial<Pick<BowerHostBridge, "media">>;

export type StudioAiBridgeLike = Partial<StudioAiBridge> | null | undefined;

export const STUDIO_AI_MAX_SOURCES = 4;
export const STUDIO_AI_TEXT_MAX_CHARS = 500;

export interface StudioAiDiffLine {
  kind: "same" | "add" | "remove";
  text: string;
}

export interface StudioAiState {
  provider: AiProviderId;
  keyConfigured: boolean;
  keyStatusLoaded: boolean;
  sources: InspirationMeta[];
  sourcesLoading: boolean;
  selectedSourceIds: string[];
  brief: string;
  instruction: string;
  activeJob: AiJobRecord | null;
  proposalJob: AiJobRecord | null;
  proposalPreview: CompileComponentPreviewResult | null;
  proposalCompileError: string | null;
  applyingProposal: boolean;
  startingJob: boolean;
  isAiRunning: boolean;
  error: string | null;
  lastAppliedDetail: ComponentDetail | null;
}

export interface StudioAiControllerOptions {
  bridge?: StudioAiBridgeLike;
  getSession?: () => Promise<VaultSessionRef | null>;
  getComponent?: () => ComponentDetail | null;
  getTasteSlug?: () => string;
  getEditGeneration?: () => number;
  onShowStatusToast?: (
    tone: "success" | "error" | "info",
    title: string,
    subtitle?: string,
  ) => void;
  onOpenAiKeyDrawer?: (reasonHint?: string) => void;
  onProposalAccepted?: (
    detail: ComponentDetail,
    context: {
      initiatingComponentSlug: string | null;
      initiatingInstanceUid?: string | null;
      originSession?: VaultSessionRef | null;
      initiatingEditGeneration?: number;
    },
  ) => void;
}

export function readErrorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : "";
  }
  return "";
}

function readErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") {
      return message;
    }
  }
  return typeof error === "string" ? error : "";
}

export function formatStudioAiError(error: unknown): string {
  const code = readErrorCode(error);
  const message = readErrorMessage(error).trim();
  switch (code) {
    case "AI_NOT_CONFIGURED":
      return "尚未配置 AI 密钥，请先完成配置。";
    case "AI_ENDPOINT_ORIGIN_CHANGED":
      return "AI 服务地址已变化，请重新保存密钥后再试。";
    case "AI_JOB_CANCELLED":
      return "AI 任务已取消。";
    case "DEMO_ASSET_READONLY_FOR_AI":
      return "示范内容不可用于 AI 生成或修改。";
    case "VERSION_CONFLICT":
      return "组件版本已更新，请重新载入后再采纳或保存。";
    case "ENTITY_INSTANCE_MISMATCH":
      return "组件实例已变化，请重新载入后再采纳或保存。";
    case "VAULT_TARGET_MISMATCH":
      return "本地库已切换，请重新发起任务。";
    case "COMPONENT_COMPILE_FAILED":
      return message || "提案预览编译未通过，请调整后再试。";
    case "COMPONENT_SOURCE_INVALID":
    case "COMPONENT_IMPORT_NOT_ALLOWED":
      return message || "提案源码未通过本地安全校验。";
    case "AI_RESPONSE_INVALID":
      return message || "AI 返回内容不完整，请重试。";
    case "AI_SCHEMA_VALIDATION_FAILED":
      return message || "AI 返回格式未通过校验，请重试。";
    case "TASTE_NOT_FOUND":
      return "所选风格不存在。";
    case "INSPIRATION_NOT_FOUND":
      return "所选素材不存在。";
    case "COMPONENT_NOT_FOUND":
      return "组件不存在或已删除。";
    case "VALIDATION_ERROR":
      return message || "输入内容不符合要求。";
    case "MEDIA_PROBE_FAILED":
      return "视频关键帧读取失败，请检查素材。";
    default:
      return message || "操作失败，请稍后重试。";
  }
}

export function sanitizeStudioAiText(raw: string, maxChars = STUDIO_AI_TEXT_MAX_CHARS): string {
  let result = "";
  for (const char of raw) {
    const code = char.codePointAt(0) ?? 0;
    const isControl =
      code <= 0x08 ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f;
    result += isControl ? " " : char;
  }
  return result.slice(0, maxChars);
}

export function isStudioAiJobRunning(job: AiJobRecord | null | undefined): boolean {
  return Boolean(job && (job.status === "queued" || job.status === "running"));
}

export function studioAiRunClassName(base: string, isRunning: boolean): string {
  const normalizedBase = base.trim();
  if (!isRunning) {
    return normalizedBase;
  }
  return normalizedBase ? `${normalizedBase} ai-rainbow-active` : "ai-rainbow-active";
}

function parseStudioAiInput<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    throw new BowerError(
      "VALIDATION_ERROR",
      error instanceof Error ? error.message : "输入内容不符合要求",
    );
  }
}

export function buildComponentReplicationInput(params: {
  session: VaultSessionRef;
  sourceInspirationIds: readonly string[];
  brief: string;
  tasteSlug?: string;
  provider?: AiProviderId;
  keyframeTimes?: readonly number[];
  target?: { slug: string; expectedInstanceUid?: string; expectedVersion?: number };
}): StartComponentReplicationInput {
  return parseStudioAiInput(() =>
    StartComponentReplicationInputSchema.parse({
      session: params.session,
      sourceInspirationIds: [...params.sourceInspirationIds],
      brief: params.brief.trim(),
      ...(params.tasteSlug ? { tasteSlug: params.tasteSlug } : {}),
      ...(params.provider ? { provider: params.provider } : {}),
      ...(params.keyframeTimes && params.keyframeTimes.length > 0
        ? { keyframeTimes: [...params.keyframeTimes] }
        : {}),
      ...(params.target
        ? {
            targetSlug: params.target.slug,
            ...(params.target.expectedInstanceUid
              ? { expectedInstanceUid: params.target.expectedInstanceUid }
              : {}),
            ...(params.target.expectedVersion !== undefined
              ? { expectedVersion: params.target.expectedVersion }
              : {}),
          }
        : {}),
    }),
  );
}

export function buildComponentRefineInput(params: {
  session: VaultSessionRef;
  componentSlug: string;
  instruction: string;
  provider?: AiProviderId;
  expectedInstanceUid?: string;
  expectedVersion?: number;
}): StartComponentRefineInput {
  return parseStudioAiInput(() =>
    StartComponentRefineInputSchema.parse({
      session: params.session,
      componentSlug: params.componentSlug,
      instruction: params.instruction.trim(),
      ...(params.provider ? { provider: params.provider } : {}),
      ...(params.expectedInstanceUid ? { expectedInstanceUid: params.expectedInstanceUid } : {}),
      ...(params.expectedVersion !== undefined ? { expectedVersion: params.expectedVersion } : {}),
    }),
  );
}

export function buildApplyComponentProposalInput(params: {
  session: VaultSessionRef;
  proposalId: string;
  slug?: string;
  expectedInstanceUid?: string;
  expectedVersion?: number;
}): ApplyComponentAiProposalInput {
  return parseStudioAiInput(() =>
    ApplyComponentAiProposalInputSchema.parse({
      session: params.session,
      proposalId: params.proposalId,
      ...(params.slug ? { slug: params.slug } : {}),
      ...(params.expectedInstanceUid ? { expectedInstanceUid: params.expectedInstanceUid } : {}),
      ...(params.expectedVersion !== undefined ? { expectedVersion: params.expectedVersion } : {}),
    }),
  );
}

function splitDiffLines(text: string): string[] {
  if (!text) {
    return [];
  }
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

export function computeComponentCodeDiff(
  before: string,
  after: string,
): { lines: StudioAiDiffLine[]; additions: number; removals: number } {
  const left = splitDiffLines(before);
  const right = splitDiffLines(after);
  const additionsFallback = right.filter((line) => !left.includes(line)).length;
  const removalsFallback = left.filter((line) => !right.includes(line)).length;
  if (left.length > 800 || right.length > 800) {
    const lines: StudioAiDiffLine[] = [
      ...left.map((text) => ({ kind: "remove" as const, text })),
      ...right.map((text) => ({ kind: "add" as const, text })),
    ];
    return {
      lines,
      additions: additionsFallback,
      removals: removalsFallback,
    };
  }
  const rows = left.length;
  const cols = right.length;
  const dp: Uint16Array[] = Array.from({ length: rows + 1 }, () => new Uint16Array(cols + 1));
  for (let i = rows - 1; i >= 0; i -= 1) {
    const row = dp[i];
    const nextRow = dp[i + 1];
    if (!row || !nextRow) {
      continue;
    }
    for (let j = cols - 1; j >= 0; j -= 1) {
      if (left[i] === right[j]) {
        row[j] = (nextRow[j + 1] ?? 0) + 1;
      } else {
        const down = nextRow[j] ?? 0;
        const rightStep = row[j + 1] ?? 0;
        row[j] = Math.max(down, rightStep);
      }
    }
  }
  const lines: StudioAiDiffLine[] = [];
  let additions = 0;
  let removals = 0;
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (left[i] === right[j]) {
      lines.push({ kind: "same", text: left[i] ?? "" });
      i += 1;
      j += 1;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      lines.push({ kind: "remove", text: left[i] ?? "" });
      removals += 1;
      i += 1;
    } else {
      lines.push({ kind: "add", text: right[j] ?? "" });
      additions += 1;
      j += 1;
    }
  }
  while (i < rows) {
    lines.push({ kind: "remove", text: left[i] ?? "" });
    removals += 1;
    i += 1;
  }
  while (j < cols) {
    lines.push({ kind: "add", text: right[j] ?? "" });
    additions += 1;
    j += 1;
  }
  return { lines, additions, removals };
}

export function formatComponentCodeDiff(lines: readonly StudioAiDiffLine[]): string {
  return lines
    .map((line) => {
      if (line.kind === "add") {
        return `+ ${line.text}`;
      }
      if (line.kind === "remove") {
        return `- ${line.text}`;
      }
      return `  ${line.text}`;
    })
    .join("\n");
}

function sessionMatches(a: VaultSessionRef | null, b: VaultSessionRef): boolean {
  return Boolean(a && a.vaultInstanceKey === b.vaultInstanceKey && a.vaultEpoch === b.vaultEpoch);
}

export class StudioAiController {
  private readonly options: StudioAiControllerOptions;
  private state: StudioAiState = {
    provider: "gemini",
    keyConfigured: false,
    keyStatusLoaded: false,
    sources: [],
    sourcesLoading: false,
    selectedSourceIds: [],
    brief: "",
    instruction: "",
    activeJob: null,
    proposalJob: null,
    proposalPreview: null,
    proposalCompileError: null,
    applyingProposal: false,
    startingJob: false,
    isAiRunning: false,
    error: null,
    lastAppliedDetail: null,
  };
  private readonly listeners = new Set<(state: StudioAiState) => void>();
  private readonly watchedJobIds = new Set<string>();
  private unsubscribeEvents: (() => void) | null = null;
  private session: VaultSessionRef | null = null;
  private keySeq = 0;
  private compileSeq = 0;
  private disposed = false;

  constructor(options: StudioAiControllerOptions = {}) {
    this.options = options;
  }

  getState(): StudioAiState {
    return this.state;
  }

  subscribe(listener: (state: StudioAiState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private patch(patch: Partial<StudioAiState>): void {
    const next = { ...this.state, ...patch };
    next.isAiRunning = isStudioAiJobRunning(next.activeJob);
    this.state = next;
    for (const listener of this.listeners) {
      listener(next);
    }
  }

  attach(): void {
    this.disposed = false;
    if (this.unsubscribeEvents) {
      return;
    }
    const bridge = this.options.bridge;
    if (bridge?.events && typeof bridge.events.onVaultEvent === "function") {
      this.unsubscribeEvents = bridge.events.onVaultEvent((event) => {
        this.handleVaultEvent(event);
      });
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.unsubscribeEvents) {
      this.unsubscribeEvents();
      this.unsubscribeEvents = null;
    }
  }

  handleVaultEvent(event: VaultEvent): void {
    if (this.disposed) {
      return;
    }
    if (event.type === "vault:switched" || event.type === "vault:closed") {
      this.session = null;
      this.watchedJobIds.clear();
      this.compileSeq += 1;
      this.patch({
        activeJob: null,
        proposalJob: null,
        proposalPreview: null,
        proposalCompileError: null,
        applyingProposal: false,
        startingJob: false,
        error: null,
      });
      return;
    }
    if (event.type === "ai:job:updated") {
      this.handleJobEvent(event.job);
    }
  }

  async refreshKeyStatus(): Promise<boolean> {
    const seq = ++this.keySeq;
    const bridge = this.options.bridge;
    if (
      !bridge?.ai ||
      typeof bridge.ai.getSettings !== "function" ||
      !bridge.secrets ||
      typeof bridge.secrets.getAiKeyStatus !== "function"
    ) {
      return this.state.keyConfigured;
    }
    try {
      const settings = await bridge.ai.getSettings();
      const status = await bridge.secrets.getAiKeyStatus(settings.activeProvider);
      if (seq !== this.keySeq) {
        return this.state.keyConfigured;
      }
      const configured = Boolean(status?.configured);
      this.patch({
        provider: settings.activeProvider,
        keyConfigured: configured,
        keyStatusLoaded: true,
      });
      return configured;
    } catch {
      if (seq === this.keySeq) {
        this.patch({ keyStatusLoaded: false });
      }
      return false;
    }
  }

  async loadSources(): Promise<InspirationMeta[]> {
    const bridge = this.options.bridge;
    if (!bridge?.inspirations || typeof bridge.inspirations.list !== "function") {
      this.patch({ sources: [], sourcesLoading: false });
      return [];
    }
    this.patch({ sourcesLoading: true });
    try {
      const list = await bridge.inspirations.list({ includeDemo: false, limit: 100 });
      const sources = Array.isArray(list)
        ? list.filter((item) => Boolean(item && typeof item.id === "string"))
        : [];
      let selected = this.state.selectedSourceIds.filter((id) =>
        sources.some((item) => item.id === id),
      );
      if (selected.length === 0) {
        const component = this.options.getComponent?.() ?? null;
        selected = (component?.meta.sourceInspirationIds ?? [])
          .filter((id) => sources.some((item) => item.id === id))
          .slice(0, STUDIO_AI_MAX_SOURCES);
      }
      this.patch({ sources, sourcesLoading: false, selectedSourceIds: selected });
      return sources;
    } catch (error) {
      this.patch({ sourcesLoading: false, error: formatStudioAiError(error) });
      return [];
    }
  }

  toggleSource(inspirationId: string): void {
    const source = this.state.sources.find((item) => item.id === inspirationId);
    if (!source || source.isDemo) {
      return;
    }
    if (this.state.selectedSourceIds.includes(inspirationId)) {
      this.patch({
        selectedSourceIds: this.state.selectedSourceIds.filter((id) => id !== inspirationId),
        error: null,
      });
      return;
    }
    if (this.state.selectedSourceIds.length >= STUDIO_AI_MAX_SOURCES) {
      return;
    }
    this.patch({
      selectedSourceIds: [...this.state.selectedSourceIds, inspirationId],
      error: null,
    });
  }

  setSelectedSourceIds(sourceIds: readonly string[]): void {
    const valid = new Set(this.state.sources.map((item) => item.id));
    const next = [...new Set(sourceIds)]
      .filter((id) => valid.has(id))
      .slice(0, STUDIO_AI_MAX_SOURCES);
    this.patch({ selectedSourceIds: next, error: null });
  }

  setBrief(raw: string): void {
    this.patch({ brief: sanitizeStudioAiText(raw), error: null });
  }

  setInstruction(raw: string): void {
    this.patch({ instruction: sanitizeStudioAiText(raw), error: null });
  }

  dismissProposal(): void {
    this.compileSeq += 1;
    this.patch({
      proposalJob: null,
      proposalPreview: null,
      proposalCompileError: null,
    });
  }

  private async ensureSession(): Promise<VaultSessionRef | null> {
    if (this.options.getSession) {
      const provided = await this.options.getSession();
      if (provided) {
        this.session = provided;
        return provided;
      }
    }
    const bridge = this.options.bridge;
    if (bridge?.vault && typeof bridge.vault.getStatus === "function") {
      const status = await bridge.vault.getStatus();
      if (status?.isOpen && status.vaultInstanceKey) {
        const session = {
          vaultInstanceKey: status.vaultInstanceKey,
          vaultEpoch: status.vaultEpoch,
        };
        this.session = session;
        return session;
      }
    }
    return null;
  }

  private notifyNotConfigured(reasonHint: string): void {
    this.patch({
      startingJob: false,
      keyConfigured: false,
      keyStatusLoaded: true,
      error: "尚未配置 AI 密钥，请先完成配置。",
    });
    this.options.onOpenAiKeyDrawer?.(reasonHint);
    this.options.onShowStatusToast?.("info", "请先配置 AI 密钥", reasonHint);
  }

  private notifyError(title: string, error: unknown): void {
    const message = formatStudioAiError(error);
    this.patch({ startingJob: false, error: message });
    this.options.onShowStatusToast?.("error", title, message);
  }

  async startReplication(options?: {
    target?: ComponentDetail | null;
  }): Promise<AiJobRecord | null> {
    if (this.disposed) {
      return null;
    }
    const bridge = this.options.bridge;
    if (!bridge?.ai || typeof bridge.ai.startComponentReplication !== "function") {
      this.notifyError("AI 复刻不可用", new Error("当前环境暂不支持 AI 复刻"));
      return null;
    }
    if (isStudioAiJobRunning(this.state.activeJob) || this.state.startingJob) {
      return null;
    }
    const brief = this.state.brief.trim();
    const sourceIds = this.state.selectedSourceIds.slice(0, STUDIO_AI_MAX_SOURCES);
    if (sourceIds.length === 0) {
      this.notifyError("无法开始复刻", new Error("请至少选择一个灵感素材"));
      return null;
    }
    if (!brief) {
      this.notifyError("无法开始复刻", new Error("请填写一句话复刻说明"));
      return null;
    }
    if (brief.length > STUDIO_AI_TEXT_MAX_CHARS) {
      this.notifyError("无法开始复刻", new Error("复刻说明不能超过 500 字"));
      return null;
    }
    const session = await this.ensureSession();
    if (!session) {
      this.notifyError("本地库尚未就绪", new Error("请先打开本地库"));
      return null;
    }
    this.patch({ startingJob: true, error: null });
    await this.refreshKeyStatus();
    if (this.state.keyStatusLoaded && !this.state.keyConfigured) {
      this.notifyNotConfigured("开启组件 AI 复刻需要先配置 AI 密钥。");
      return null;
    }
    const target = options?.target ?? this.options.getComponent?.() ?? null;
    const tasteSlug = this.options.getTasteSlug?.().trim() || target?.meta.tasteSlug || undefined;
    let input: StartComponentReplicationInput;
    try {
      input = buildComponentReplicationInput({
        session,
        sourceInspirationIds: sourceIds,
        brief,
        ...(tasteSlug ? { tasteSlug } : {}),
        ...(target?.meta.slug
          ? {
              target: {
                slug: target.meta.slug,
                ...(target.meta.instanceUid
                  ? { expectedInstanceUid: target.meta.instanceUid }
                  : {}),
                expectedVersion: target.meta.version,
              },
            }
          : {}),
      });
    } catch (error) {
      this.notifyError("AI 复刻参数无效", error);
      return null;
    }
    try {
      const job = await bridge.ai.startComponentReplication(input);
      this.session = session;
      this.watchedJobIds.add(job.jobId);
      this.handleJobEvent(job);
      this.options.onShowStatusToast?.("info", "AI 复刻已启动", "完成后会在预览区展示提案");
      return job;
    } catch (error) {
      if (readErrorCode(error) === "AI_NOT_CONFIGURED") {
        this.notifyNotConfigured("开启组件 AI 复刻需要先配置 AI 密钥。");
        return null;
      }
      this.notifyError("AI 复刻启动失败", error);
      return null;
    }
  }

  async startRefine(options?: { component?: ComponentDetail | null }): Promise<AiJobRecord | null> {
    if (this.disposed) {
      return null;
    }
    const bridge = this.options.bridge;
    if (!bridge?.ai || typeof bridge.ai.startComponentRefine !== "function") {
      this.notifyError("AI 微调不可用", new Error("当前环境暂不支持 AI 微调"));
      return null;
    }
    if (isStudioAiJobRunning(this.state.activeJob) || this.state.startingJob) {
      return null;
    }
    const component = options?.component ?? this.options.getComponent?.() ?? null;
    if (!component) {
      this.notifyError("无法开始微调", new Error("请先选择要微调的组件"));
      return null;
    }
    const instruction = this.state.instruction.trim();
    if (!instruction) {
      this.notifyError("无法开始微调", new Error("请填写微调意见"));
      return null;
    }
    if (instruction.length > STUDIO_AI_TEXT_MAX_CHARS) {
      this.notifyError("无法开始微调", new Error("微调意见不能超过 500 字"));
      return null;
    }
    const session = await this.ensureSession();
    if (!session) {
      this.notifyError("本地库尚未就绪", new Error("请先打开本地库"));
      return null;
    }
    this.patch({ startingJob: true, error: null });
    await this.refreshKeyStatus();
    if (this.state.keyStatusLoaded && !this.state.keyConfigured) {
      this.notifyNotConfigured("继续 AI 微调需要先配置 AI 密钥。");
      return null;
    }
    let input: StartComponentRefineInput;
    try {
      input = buildComponentRefineInput({
        session,
        componentSlug: component.meta.slug,
        instruction,
        ...(component.meta.instanceUid ? { expectedInstanceUid: component.meta.instanceUid } : {}),
        expectedVersion: component.meta.version,
      });
    } catch (error) {
      this.notifyError("AI 微调参数无效", error);
      return null;
    }
    try {
      const job = await bridge.ai.startComponentRefine(input);
      this.session = session;
      this.watchedJobIds.add(job.jobId);
      this.handleJobEvent(job);
      this.options.onShowStatusToast?.("info", "AI 二次微调已启动", "完成后会生成新版本提案");
      return job;
    } catch (error) {
      if (readErrorCode(error) === "AI_NOT_CONFIGURED") {
        this.notifyNotConfigured("继续 AI 微调需要先配置 AI 密钥。");
        return null;
      }
      this.notifyError("AI 微调启动失败", error);
      return null;
    }
  }

  handleJobEvent(rawJob: AiJobRecord): void {
    if (this.disposed || !isComponentAiJob(rawJob)) {
      return;
    }
    const job = hydrateAiJobRecord(rawJob);
    if (this.session && !sessionMatches(this.session, job)) {
      return;
    }
    const component = this.options.getComponent?.() ?? null;
    const relevant =
      this.watchedJobIds.has(job.jobId) ||
      this.state.activeJob?.jobId === job.jobId ||
      this.state.proposalJob?.jobId === job.jobId ||
      Boolean(component?.meta.slug && job.targetIdOrSlug === component.meta.slug);
    if (!relevant) {
      return;
    }
    if (isStudioAiJobRunning(job)) {
      this.patch({ activeJob: job, startingJob: false, error: null });
      return;
    }
    if (job.status === "succeeded") {
      const proposal = extractAiComponentProposal(job);
      if (!proposal || isTrimmedAiProposalCode(proposal.code)) {
        this.patch({ activeJob: null, startingJob: false });
        return;
      }
      this.patch({
        activeJob: null,
        startingJob: false,
        proposalJob: job,
        proposalPreview: null,
        proposalCompileError: null,
        error: null,
      });
      this.options.onShowStatusToast?.("success", "AI 组件提案已生成", "可在预览区查看并采纳");
      void this.compileProposal(job);
      return;
    }
    if (job.status === "failed") {
      const message = formatStudioAiError({
        code: job.errorCode ?? "",
        message: job.errorMessage ?? "",
      });
      this.patch({ activeJob: null, startingJob: false, error: message });
      this.options.onShowStatusToast?.("error", "AI 组件生成失败", message);
      return;
    }
    if (job.status === "cancelled") {
      this.patch({ activeJob: null, startingJob: false });
      this.options.onShowStatusToast?.("info", "AI 任务已取消", job.errorMessage);
    }
  }

  async compileProposal(job?: AiJobRecord | null): Promise<CompileComponentPreviewResult | null> {
    const targetJob = job ?? this.state.proposalJob;
    if (!targetJob) {
      return null;
    }
    const proposal = extractAiComponentProposal(targetJob);
    if (!proposal || isTrimmedAiProposalCode(proposal.code)) {
      this.patch({
        proposalPreview: null,
        proposalCompileError: "该提案源码未完整保留，请重新生成",
      });
      return null;
    }
    const bridge = this.options.bridge;
    if (!bridge?.components || typeof bridge.components.compilePreview !== "function") {
      return null;
    }
    const seq = ++this.compileSeq;
    const tasteSlug = this.options.getTasteSlug?.().trim();
    const proposalSession: VaultSessionRef = {
      vaultInstanceKey: targetJob.vaultInstanceKey,
      vaultEpoch: targetJob.vaultEpoch,
    };
    const session = await this.ensureSession();
    if (seq !== this.compileSeq || this.state.proposalJob?.jobId !== targetJob.jobId) {
      return null;
    }
    if (!session) {
      this.patch({
        proposalPreview: null,
        proposalCompileError: "本地库尚未就绪，请稍后再试",
      });
      return null;
    }
    if (!sessionMatches(session, proposalSession)) {
      return null;
    }
    try {
      const result = await bridge.components.compilePreview({
        session: proposalSession,
        code: proposal.code,
        runtimeDeps: proposal.runtimeDeps,
        ...(proposal.previewParams ? { previewParams: proposal.previewParams } : {}),
        ...(tasteSlug ? { tasteSlug } : {}),
        forceRecompile: false,
      });
      if (seq !== this.compileSeq || this.state.proposalJob?.jobId !== targetJob.jobId) {
        return null;
      }
      this.patch({ proposalPreview: result, proposalCompileError: null });
      return result;
    } catch (error) {
      if (seq !== this.compileSeq || this.state.proposalJob?.jobId !== targetJob.jobId) {
        return null;
      }
      this.patch({
        proposalPreview: null,
        proposalCompileError: formatStudioAiError(error),
      });
      return null;
    }
  }

  async acceptProposal(
    job?: AiJobRecord | null,
    overrides?: { slug?: string; expectedInstanceUid?: string; expectedVersion?: number },
  ): Promise<ComponentDetail | null> {
    if (this.disposed) {
      return null;
    }
    const initiatingComponent = this.options.getComponent?.() ?? null;
    const initiatingComponentSlug = initiatingComponent?.meta.slug ?? null;
    const initiatingInstanceUid = initiatingComponent?.meta.instanceUid ?? null;
    const initiatingEditGeneration = this.options.getEditGeneration?.();
    const bridge = this.options.bridge;
    if (!bridge?.components || typeof bridge.components.applyAiProposal !== "function") {
      this.notifyError("当前环境无法采纳提案", new Error("组件服务暂不可用"));
      return null;
    }
    const targetJob = job ?? this.state.proposalJob;
    if (!targetJob) {
      this.notifyError("无法采纳提案", new Error("当前没有可采纳的 AI 提案"));
      return null;
    }
    const proposal = extractAiComponentProposal(targetJob);
    if (!proposal || isTrimmedAiProposalCode(proposal.code)) {
      this.notifyError("无法采纳提案", new Error("该提案源码未完整保留，请重新生成"));
      return null;
    }
    const session = await this.ensureSession();
    if (!session) {
      this.notifyError("本地库尚未就绪", new Error("请先打开本地库"));
      return null;
    }
    const targetExisted = targetJob.targetBaseVersion !== undefined;
    const slug = overrides?.slug ?? targetJob.targetIdOrSlug;
    const expectedInstanceUid =
      overrides?.expectedInstanceUid ?? (targetExisted ? targetJob.targetInstanceUid : undefined);
    const expectedVersion = overrides?.expectedVersion ?? targetJob.targetBaseVersion;
    let input: ApplyComponentAiProposalInput;
    try {
      input = buildApplyComponentProposalInput({
        session,
        proposalId: targetJob.jobId,
        slug,
        ...(expectedInstanceUid !== undefined ? { expectedInstanceUid } : {}),
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      });
    } catch (error) {
      this.notifyError("提案参数无效", error);
      return null;
    }
    this.patch({ applyingProposal: true, error: null });
    const hasSessionStillMatching = async (): Promise<boolean> => {
      if (this.disposed) {
        return false;
      }
      if (
        !this.session ||
        this.session.vaultInstanceKey !== session.vaultInstanceKey ||
        this.session.vaultEpoch !== session.vaultEpoch
      ) {
        return false;
      }
      if (this.options.getSession) {
        const liveSession = await this.options.getSession();
        if (
          !liveSession ||
          liveSession.vaultInstanceKey !== session.vaultInstanceKey ||
          liveSession.vaultEpoch !== session.vaultEpoch
        ) {
          return false;
        }
      }
      return true;
    };
    try {
      const detail = await bridge.components.applyAiProposal(input);
      if (!(await hasSessionStillMatching())) {
        if (!this.disposed) {
          this.patch({ applyingProposal: false });
        }
        return null;
      }
      this.compileSeq += 1;
      this.patch({
        applyingProposal: false,
        activeJob: null,
        proposalJob: null,
        proposalPreview: null,
        proposalCompileError: null,
        lastAppliedDetail: detail,
        error: null,
      });
      this.options.onShowStatusToast?.(
        "success",
        "已存入我的组件库",
        `${detail.meta.name} · v${detail.meta.version}`,
      );
      this.options.onProposalAccepted?.(detail, {
        initiatingComponentSlug,
        initiatingInstanceUid,
        originSession: session,
        ...(initiatingEditGeneration !== undefined ? { initiatingEditGeneration } : {}),
      });
      return detail;
    } catch (error) {
      const stillActive = await hasSessionStillMatching();
      if (!this.disposed) {
        this.patch({ applyingProposal: false });
      }
      if (stillActive) {
        this.notifyError("采纳提案失败", error);
      }
      return null;
    }
  }

  async cancelActiveJob(): Promise<AiJobRecord | null> {
    const bridge = this.options.bridge;
    const job = this.state.activeJob;
    if (!job || !bridge?.ai || typeof bridge.ai.cancelJob !== "function") {
      return null;
    }
    try {
      const cancelled = await bridge.ai.cancelJob(job.jobId);
      this.handleJobEvent(cancelled);
      return cancelled;
    } catch (error) {
      this.notifyError("取消任务失败", error);
      return null;
    }
  }
}

export function getStudioProposalPreview(
  state: StudioAiState,
): { cacheKey: string; previewUrl: string; summary: string } | null {
  if (!state.proposalJob || !state.proposalPreview) {
    return null;
  }
  const proposal = extractAiComponentProposal(state.proposalJob);
  if (!proposal || isTrimmedAiProposalCode(proposal.code)) {
    return null;
  }
  return {
    cacheKey: state.proposalPreview.cacheKey,
    previewUrl: state.proposalPreview.previewUrl,
    summary: proposal.summary,
  };
}

export function getStudioProposal(state: StudioAiState): AiComponentProposal | null {
  if (!state.proposalJob) {
    return null;
  }
  const proposal = extractAiComponentProposal(state.proposalJob);
  if (!proposal || isTrimmedAiProposalCode(proposal.code)) {
    return null;
  }
  return proposal;
}
