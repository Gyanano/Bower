import {
  type AiProviderId,
  type AiSettings,
  adjustLightnessForContrast,
  contrastRatioOklch,
  type DerivedTasteResult,
  type DeriveTasteTokensInput,
  type DesignTokensDtcg,
  deriveTasteTokens,
  GEMINI_API_ORIGIN,
  type InspirationMeta,
  normalizeHttpOrigin,
  oklabDistance,
  oklchToHex,
  oklchToOklab,
  parsePersonalRulesFromDesignMd,
  renderTasteCssVariables,
  splitDesignMdSections,
  type TasteDetail,
  tryParseColorToOklch,
  updatePersonalRulesInDesignMd,
  type VaultSessionRef,
} from "@bower/shared";

export interface BoundTasteDetail {
  session: VaultSessionRef;
  slug: string;
  instanceUid: string | null;
  detail: TasteDetail;
}

export interface BoundAiKeyDraft {
  value: string;
  provider: AiProviderId;
  confirmedOrigin: string;
}

export type BoundAiKeyDraftMap = Partial<Record<AiProviderId, BoundAiKeyDraft | null>>;

export function computeConfirmedEndpointOrigin(
  provider: AiProviderId,
  aiSettings: Pick<AiSettings, "openaiCompatible">,
): string | null {
  if (provider === "gemini") {
    return GEMINI_API_ORIGIN;
  }
  try {
    return normalizeHttpOrigin(aiSettings.openaiCompatible.baseUrl);
  } catch {
    return null;
  }
}

export function resolveBoundAiKeyDraft(
  draft: BoundAiKeyDraft | null | undefined,
  provider: AiProviderId,
  confirmedOrigin: string | null | undefined,
): BoundAiKeyDraft | null {
  if (!draft || !confirmedOrigin) {
    return null;
  }
  if (draft.provider !== provider || draft.confirmedOrigin !== confirmedOrigin) {
    return null;
  }
  if (!draft.value) {
    return null;
  }
  return draft;
}

export function isSameVaultSession(
  left: VaultSessionRef | null | undefined,
  right: VaultSessionRef | null | undefined,
): boolean {
  return (
    left !== null &&
    left !== undefined &&
    right !== null &&
    right !== undefined &&
    left.vaultInstanceKey === right.vaultInstanceKey &&
    left.vaultEpoch === right.vaultEpoch
  );
}

export function resolveActiveTasteForSession(
  record: BoundTasteDetail | null,
  currentSession: VaultSessionRef | null,
  activeSlug: string,
  activeManifestInstanceUid: string | null,
): BoundTasteDetail | null {
  if (!record || !currentSession || !activeSlug) {
    return null;
  }
  if (!isSameVaultSession(record.session, currentSession)) {
    return null;
  }
  if (record.slug !== activeSlug || record.detail.manifest.slug !== activeSlug) {
    return null;
  }
  if (
    activeManifestInstanceUid !== null &&
    (record.instanceUid ?? null) !== activeManifestInstanceUid
  ) {
    return null;
  }
  return record;
}

export function createWorkspaceRefreshTracker() {
  let currentBatchId = 0;
  let committedSession: VaultSessionRef | null = null;
  let ready = false;

  return {
    beginTransition(): number {
      currentBatchId += 1;
      committedSession = null;
      ready = false;
      return currentBatchId;
    },
    beginBatch(): number {
      currentBatchId += 1;
      ready = false;
      return currentBatchId;
    },
    canCommit(
      batchId: number,
      fetchedSession: VaultSessionRef | null,
      liveSession: VaultSessionRef | null,
    ): boolean {
      if (batchId !== currentBatchId || !fetchedSession || !liveSession) {
        return false;
      }
      return isSameVaultSession(fetchedSession, liveSession);
    },
    commitBatch(
      batchId: number,
      fetchedSession: VaultSessionRef | null,
      liveSession: VaultSessionRef | null,
    ): boolean {
      if (!this.canCommit(batchId, fetchedSession, liveSession)) {
        return false;
      }
      committedSession = fetchedSession;
      ready = true;
      return true;
    },
    isReadyFor(session: VaultSessionRef | null): boolean {
      return ready && isSameVaultSession(committedSession, session);
    },
    getSnapshot() {
      return {
        batchId: currentBatchId,
        committedSession,
        ready,
      };
    },
  };
}

export function evaluateOpenAiKeySaveGuard(params: {
  persistedBaseUrl: string;
  baseUrlDraft: string;
  persistedAllowLoopback: boolean;
  allowLoopbackDraft: boolean;
  endpointSaveStatus: "idle" | "saving" | "error";
  endpointSaveError: string | null;
}): { blockedReason: string | null; confirmedOrigin: string | null } {
  if (params.endpointSaveStatus === "saving") {
    return {
      blockedReason: "正在保存端点配置，请等待端点确认后再保存 API Key。",
      confirmedOrigin: null,
    };
  }
  if (params.endpointSaveStatus === "error") {
    return {
      blockedReason: params.endpointSaveError
        ? `端点配置保存失败（${params.endpointSaveError}），已禁止保存 Key，请先修正并保存有效端点。`
        : "端点配置保存失败，已禁止保存 Key，请先修正并保存有效端点。",
      confirmedOrigin: null,
    };
  }
  const normalizedDraftUrl = params.baseUrlDraft.trim() || "https://api.openai.com/v1";
  if (
    normalizedDraftUrl !== params.persistedBaseUrl ||
    params.allowLoopbackDraft !== params.persistedAllowLoopback
  ) {
    return {
      blockedReason: "检测到端点修改尚未保存，请先点击「保存端点配置」确认生效站点后再保存 Key。",
      confirmedOrigin: null,
    };
  }
  try {
    return {
      blockedReason: null,
      confirmedOrigin: normalizeHttpOrigin(params.persistedBaseUrl),
    };
  } catch {
    return {
      blockedReason: "当前生效端点 URL 无效，请先保存合法的 HTTP(S) Base URL。",
      confirmedOrigin: null,
    };
  }
}

export interface PresetHueCapsule {
  id: string;
  label: string;
  targetOklch: string;
  swatchHex: string;
}

export const PRESET_HUE_CAPSULES: readonly PresetHueCapsule[] = [
  { id: "cobalt", label: "钴蓝", targetOklch: "oklch(0.55 0.19 255)", swatchHex: "#166CE3" },
  { id: "cyan", label: "晴青", targetOklch: "oklch(0.72 0.14 215)", swatchHex: "#30B4E6" },
  { id: "sage", label: "鼠尾草", targetOklch: "oklch(0.62 0.12 155)", swatchHex: "#3D9A6B" },
  { id: "citrus", label: "琥珀黄", targetOklch: "oklch(0.84 0.14 90)", swatchHex: "#ECC84A" },
  { id: "terracotta", label: "陶土红", targetOklch: "oklch(0.6 0.15 35)", swatchHex: "#D1603D" },
  { id: "violet", label: "靛紫", targetOklch: "oklch(0.58 0.16 290)", swatchHex: "#6F5CE0" },
  { id: "paper", label: "暖纸白", targetOklch: "oklch(0.95 0.01 80)", swatchHex: "#F4EFE6" },
  { id: "ink", label: "深炭黑", targetOklch: "oklch(0.22 0.015 250)", swatchHex: "#191E28" },
];

export function isInboxInspiration(item: Pick<InspirationMeta, "isDemo" | "boardSlugs">): boolean {
  return item.isDemo !== true && item.boardSlugs.length === 0;
}

export interface DeduplicateCorpusSwatchesOptions {
  maxSwatches?: number;
  maxNeutrals?: number;
  distanceThreshold?: number;
  accentChromaThreshold?: number;
}

/**
 * Clusters corpus swatches in perceptual OKLab space, prioritizing distinct chromatic accents.
 */
export function deduplicateCorpusSwatches(
  colors: readonly string[],
  options: DeduplicateCorpusSwatchesOptions = {},
): string[] {
  const maxSwatches = Math.max(1, options.maxSwatches ?? 12);
  const maxNeutrals = Math.max(1, options.maxNeutrals ?? 3);
  const baseThreshold = Math.max(0.03, options.distanceThreshold ?? 0.09);
  const relaxedThreshold = Math.max(0.04, baseThreshold * 0.58);
  const accentChromaThreshold = options.accentChromaThreshold ?? 0.04;

  interface ParsedSwatch {
    raw: string;
    chroma: number;
    lab: ReturnType<typeof oklchToOklab>;
    isAccent: boolean;
  }

  const parsedEntries: ParsedSwatch[] = [];
  const seenNormalized = new Set<string>();
  for (const rawColor of colors) {
    const normalized = rawColor.trim();
    if (!normalized || seenNormalized.has(normalized)) {
      continue;
    }
    seenNormalized.add(normalized);
    const parsed = tryParseColorToOklch(normalized);
    if (!parsed) {
      continue;
    }
    parsedEntries.push({
      raw: normalized,
      chroma: parsed.C,
      lab: oklchToOklab(parsed),
      isAccent: parsed.C > accentChromaThreshold,
    });
  }

  if (parsedEntries.length === 0) {
    return [];
  }

  const accents = parsedEntries
    .filter((entry) => entry.isAccent)
    .sort((left, right) => right.chroma - left.chroma);
  const neutrals = parsedEntries.filter((entry) => !entry.isAccent);

  const selected: ParsedSwatch[] = [];
  let selectedNeutrals = 0;

  const trySelect = (
    pool: readonly ParsedSwatch[],
    threshold: number,
    isNeutralPool: boolean,
  ): void => {
    for (const candidate of pool) {
      if (selected.length >= maxSwatches) {
        return;
      }
      if (isNeutralPool && selectedNeutrals >= maxNeutrals) {
        return;
      }
      const tooClose = selected.some(
        (existing) => oklabDistance(existing.lab, candidate.lab) < threshold,
      );
      if (tooClose) {
        continue;
      }
      selected.push(candidate);
      if (isNeutralPool) {
        selectedNeutrals += 1;
      }
    }
  };

  trySelect(accents, baseThreshold, false);
  trySelect(neutrals, Math.max(baseThreshold, 0.095), true);

  if (selected.length < Math.min(8, maxSwatches)) {
    trySelect(accents, relaxedThreshold, false);
    if (selected.length < Math.min(8, maxSwatches)) {
      trySelect(neutrals, Math.max(relaxedThreshold, 0.06), true);
    }
  }

  return selected.map((entry) => entry.raw);
}

export function aggregateCorpusPalette(
  inspirations: readonly InspirationMeta[],
  maxColors = 12,
): string[] {
  const candidates: string[] = [];
  for (const item of inspirations) {
    if (item.excludedFromTaste === true) {
      continue;
    }
    for (const raw of item.paletteOklch) {
      const normalized = raw.trim();
      if (normalized) {
        candidates.push(normalized);
      }
    }
  }
  return deduplicateCorpusSwatches(candidates, { maxSwatches: maxColors });
}

export interface ContrastGuardSummary {
  headline: string;
  linkRatio: number;
  allPassed: boolean;
  linkLightnessAdjusted: boolean;
  failedPairs: string[];
}

export function summarizeContrastAudit(derived: DerivedTasteResult): ContrastGuardSummary {
  const linkAudit =
    derived.contrastAudit.find((entry) => entry.pair === "accent.text on bg.surface") ??
    derived.contrastAudit[0];
  const linkRatio = linkAudit?.ratio ?? 4.5;
  const failedPairs = derived.contrastAudit
    .filter((entry) => !entry.passed)
    .map((entry) => entry.pair);
  const allPassed = failedPairs.length === 0;

  const primaryRaw = derived.tokens.color["accent.primary"]?.$value;
  const textRaw = derived.tokens.color["accent.text"]?.$value;
  const primaryOklch = typeof primaryRaw === "string" ? tryParseColorToOklch(primaryRaw) : null;
  const textOklch = typeof textRaw === "string" ? tryParseColorToOklch(textRaw) : null;

  const linkLightnessAdjusted =
    primaryOklch !== null && textOklch !== null && Math.abs(primaryOklch.L - textOklch.L) > 0.002;

  const ratioLabel = linkRatio.toFixed(1);
  const headline = !allPassed
    ? `对比度护栏告警：${failedPairs.length} 项未达标（${failedPairs.join(" / ")}）`
    : linkLightnessAdjusted
      ? `主色保持原样 · 文字对比度已自动对齐 ${ratioLabel}:1 AA ✓`
      : `主色保持原样 · 文字对比度 ${ratioLabel}:1 AA ✓`;

  return {
    headline,
    linkRatio,
    allPassed,
    linkLightnessAdjusted,
    failedPairs,
  };
}

/**
 * Preserves existing `sourceInspirationIds` when paginated pages remain unloaded so saving
 * a style never truncates a 300-item taste manifest to the first 60 loaded items.
 */
export function mergePreservedSourceInspirationIds(params: {
  existingIds: readonly string[] | undefined;
  loadedIds: readonly string[];
  hasUnloadedPages: boolean;
}): string[] {
  if (!params.hasUnloadedPages) {
    return [...new Set(params.loadedIds)];
  }
  return [...new Set([...(params.existingIds ?? []), ...params.loadedIds])];
}

const DERIVED_TASTE_CACHE_MAX = 128;
const derivedTasteCache = new Map<string, DerivedTasteResult>();

/**
 * Memoized wrapper around `deriveTasteTokens` keyed by input signature (palette + 4 discrete scales).
 */
export function deriveTasteTokensCached(input: DeriveTasteTokensInput): DerivedTasteResult {
  const cacheKey = JSON.stringify([
    input.paletteOklch ?? [],
    input.swatchOverrides?.primary ?? "",
    input.swatchOverrides?.background ?? "",
    input.spacingScale ?? "balanced",
    input.radiusScale ?? "restrained",
    input.elevationScale ?? "glass",
    input.neutralWarmth ?? "neutral",
    input.minContrastRatio ?? 4.5,
  ]);
  const cached = derivedTasteCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  const computed = deriveTasteTokens(input);
  if (derivedTasteCache.size >= DERIVED_TASTE_CACHE_MAX) {
    const oldest = derivedTasteCache.keys().next().value;
    if (oldest !== undefined) {
      derivedTasteCache.delete(oldest);
    }
  }
  derivedTasteCache.set(cacheKey, computed);
  return computed;
}

function toDisplayHex(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  const parsed = tryParseColorToOklch(raw);
  if (!parsed) {
    return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw.trim()) ? raw.trim() : fallback;
  }
  return oklchToHex(parsed);
}

/**
 * Maps DTCG tokens into the isolated `--taste-*` CSS custom property namespace for the
 * live specimen stage, supporting independent light/dark review surfaces with WCAG contrast guardrails.
 */
export function tokensToTasteSpecimenVars(
  tokens: DesignTokensDtcg,
  reviewBg: "light" | "dark" = "light",
): Record<string, string> {
  const isDark = reviewBg === "dark";
  const warmth = tokens.neutralWarmth;

  const bgByWarmth = isDark
    ? { cool: "#13151A", neutral: "#151517", warm: "#191714" }
    : { cool: "#F3F5F8", neutral: "#F7F7F8", warm: "#F6F4F1" };
  const surfaceByWarmth = isDark
    ? { cool: "#1B1E25", neutral: "#1E1E21", warm: "#23201C" }
    : { cool: "#FFFFFF", neutral: "#FFFFFF", warm: "#FDFCFB" };

  const bg = bgByWarmth[warmth];
  const surface = surfaceByWarmth[warmth];
  const ink = isDark ? "#F4F4F5" : "#18181B";
  const ink2 = isDark ? "#A1A1AA" : "#52525B";
  const border = isDark ? "rgba(255, 255, 255, 0.12)" : "rgba(24, 24, 27, 0.12)";
  const borderStrong = isDark ? "rgba(255, 255, 255, 0.22)" : "rgba(24, 24, 27, 0.22)";

  const rawPrimary = String(tokens.color["accent.primary"]?.$value ?? "#111114");
  const primaryHex = toDisplayHex(rawPrimary, "#111114");
  const primaryOklch = tryParseColorToOklch(rawPrimary) ?? tryParseColorToOklch(primaryHex);
  const darkInkOklch = { L: 0.14, C: 0.005, H: 250 };
  const lightInkOklch = { L: 0.99, C: 0.002, H: 250 };
  const surfaceOklch = tryParseColorToOklch(surface) ?? {
    L: isDark ? 0.22 : 0.99,
    C: 0.004,
    H: 80,
  };

  let accentFg = "#FFFFFF";
  let accentText = primaryHex;
  if (primaryOklch) {
    const darkRatio = contrastRatioOklch(darkInkOklch, primaryOklch);
    const lightRatio = contrastRatioOklch(lightInkOklch, primaryOklch);
    accentFg = darkRatio >= lightRatio ? "#141416" : "#FFFFFF";

    const textRatio = contrastRatioOklch(primaryOklch, surfaceOklch);
    if (textRatio >= 4.5) {
      accentText = primaryHex;
    } else {
      const adjusted = adjustLightnessForContrast(primaryOklch, surfaceOklch, 4.5);
      accentText = oklchToHex(adjusted);
    }
  }

  const cardBg =
    tokens.elevationScale === "glass"
      ? isDark
        ? "rgba(30, 30, 36, 0.86)"
        : "rgba(255, 255, 255, 0.90)"
      : surface;

  const shadow =
    tokens.elevationScale === "flat"
      ? "none"
      : tokens.elevationScale === "glass"
        ? isDark
          ? "inset 0 1px 0 rgba(255, 255, 255, 0.12)"
          : "inset 0 1px 0 rgba(255, 255, 255, 0.88)"
        : isDark
          ? "0 8px 20px rgba(0, 0, 0, 0.45)"
          : "0 6px 18px rgba(24, 24, 27, 0.08)";

  const spacingGap = String(tokens.spacing.sm?.$value ?? "10px");
  const spacingPad = String(tokens.spacing.md?.$value ?? "14px");

  return {
    "--taste-bg": bg,
    "--taste-surface": surface,
    "--taste-card-bg": cardBg,
    "--taste-border": border,
    "--taste-border-strong": borderStrong,
    "--taste-ink": ink,
    "--taste-ink-2": ink2,
    "--taste-accent": primaryHex,
    "--taste-accent-fg": accentFg,
    "--taste-accent-text": accentText,
    "--taste-pad": spacingPad,
    "--taste-gap": spacingGap,
    "--taste-r-sm": String(tokens.radius.sm?.$value ?? "4px"),
    "--taste-r-md": String(tokens.radius.md?.$value ?? "8px"),
    "--taste-r-lg": String(tokens.radius.lg?.$value ?? "12px"),
    "--taste-r-pill": String(tokens.radius.pill?.$value ?? "9999px"),
    "--taste-shadow": shadow,
  };
}

export function extractPersonalRulesForEditor(designMd: string): {
  doRules: string[];
  dontRules: string[];
} {
  return parsePersonalRulesFromDesignMd(designMd);
}

/**
 * Rebuilds the lower custom-notes block while omitting empty boilerplate when no rules exist.
 */
export function buildCustomNotesFromPersonalRules(
  designMd: string,
  rules: { doRules: readonly string[]; dontRules: readonly string[] },
): string {
  const cleanDo = rules.doRules.map((item) => item.trim()).filter(Boolean);
  const cleanDont = rules.dontRules.map((item) => item.trim()).filter(Boolean);

  const updatedFull = updatePersonalRulesInDesignMd(designMd, {
    doRules: cleanDo,
    dontRules: cleanDont,
  });
  const { lower } = splitDesignMdSections(updatedFull);

  if (cleanDo.length === 0 && cleanDont.length === 0) {
    // Strip empty "## Personal Do" / "## Personal Don't" / default boilerplate headings so
    // clean empty vaults do not persist or export placeholder prose.
    const stripped = lower
      .replace(/^##\s+Personal\s+Do\s*$/gim, "")
      .replace(/^##\s+Personal\s+Don'?t\s*$/gim, "")
      .replace(/^##\s+Custom\s+Design\s+Notes\s*$/gim, "")
      .replace(/^Add manual usage rules and anti-patterns below\.\s*$/gim, "")
      .trim();
    return stripped;
  }

  return lower.replace(/^(?:\r?\n)+/, "");
}

export function cleanDesignMdForExport(designMd: string): string {
  const { upper, lower, hasDerivedEnd } = splitDesignMdSections(designMd);
  const rules = parsePersonalRulesFromDesignMd(designMd);

  let cleanDesignMd = designMd.trim();
  if (hasDerivedEnd && rules.doRules.length === 0 && rules.dontRules.length === 0) {
    const cleanedLower = lower
      .replace(/^##\s+Personal\s+Do\s*$/gim, "")
      .replace(/^##\s+Personal\s+Don'?t\s*$/gim, "")
      .replace(/^##\s+Custom\s+Design\s+Notes\s*$/gim, "")
      .replace(/^Add manual usage rules and anti-patterns below\.\s*$/gim, "")
      .trim();
    cleanDesignMd = cleanedLower ? `${upper.trim()}\n\n${cleanedLower}` : upper.trim();
  }
  return cleanDesignMd;
}

export function buildTasteExportPayload(
  taste: Pick<TasteDetail, "manifest" | "tokens" | "designMd">,
  format: "agent" | "tokens-json",
): string {
  if (format === "tokens-json") {
    return `${JSON.stringify(taste.tokens, null, 2)}\n`;
  }

  const cssVars = renderTasteCssVariables(taste.tokens).trim();
  const cleanDesignMd = cleanDesignMdForExport(taste.designMd);

  return `${cleanDesignMd}\n\n## CSS Variables (:root)\n\n\`\`\`css\n${cssVars}\n\`\`\`\n`;
}

export function formatTasteSaveError(error: unknown): {
  title: string;
  subtitle: string;
  isConflict: boolean;
} {
  const code =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
      ? (error as { code: string }).code
      : "";
  const message = error instanceof Error ? error.message : String(error);

  if (
    code === "VERSION_CONFLICT" ||
    code === "ENTITY_INSTANCE_MISMATCH" ||
    code === "VAULT_TARGET_MISMATCH" ||
    message.includes("VERSION_CONFLICT") ||
    message.includes("ENTITY_INSTANCE_MISMATCH")
  ) {
    return {
      title: "保存失败：规范版本冲突，已恢复最新状态",
      subtitle: message,
      isConflict: true,
    };
  }
  return {
    title: "保存审美规范失败，已回滚修改",
    subtitle: message,
    isConflict: false,
  };
}

export async function commitTasteSaveWithRollback(params: {
  applyOptimistic: () => void;
  save: () => Promise<void>;
  rollback: () => void;
  onErrorToast: (title: string, subtitle: string) => void;
}): Promise<boolean> {
  params.applyOptimistic();
  try {
    await params.save();
    params.rollback();
    return true;
  } catch (error) {
    params.rollback();
    const formatted = formatTasteSaveError(error);
    params.onErrorToast(formatted.title, formatted.subtitle);
    return false;
  }
}
