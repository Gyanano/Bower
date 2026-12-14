import {
  type ComponentPreviewParams,
  type DesignTokensDtcg,
  parsePersonalRulesFromDesignMd,
  type TasteManifest,
} from "@bower/shared";

export const COMPONENT_PROMPT_VERSION = "component-v1";
export const COMPONENT_TASTE_SUMMARY_MAX_CHARS = 6000;
export const COMPONENT_RECENT_MEMORY_LIMIT = 6;
export const COMPONENT_MEMORY_SUMMARY_MAX_CHARS = 120;

export interface ComponentHistoryEntry {
  slug: string;
  name?: string;
  summary?: string;
  tags?: readonly string[];
  runtimeDeps?: readonly string[];
  updatedAt?: string;
}

export interface ComponentTasteSummaryInput {
  manifest?: Pick<TasteManifest, "name" | "summary" | "tags" | "slug"> | null;
  tokens?: DesignTokensDtcg | null;
  designMd?: string | null;
  recentComponents?: readonly ComponentHistoryEntry[];
}

export interface AestheticTagFrequency {
  tag: string;
  count: number;
}

export function aggregateAestheticTags(
  components: readonly ComponentHistoryEntry[],
): AestheticTagFrequency[] {
  const counts = new Map<string, number>();
  for (const component of components) {
    for (const rawTag of component.tags ?? []) {
      const tag = rawTag.trim();
      if (!tag) {
        continue;
      }
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

function truncateText(value: string, maxChars: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(0, maxChars - 1))}…`;
}

function summarizeTokenColors(tokens: DesignTokensDtcg): string {
  const entries = Object.entries(tokens.color ?? {});
  if (entries.length === 0) {
    return "";
  }
  const picked = entries.slice(0, 10).map(([key, leaf]) => `${key}=${String(leaf.$value)}`);
  return picked.join("；");
}

export function buildComponentTasteSummary(input: ComponentTasteSummaryInput): string {
  const lines: string[] = [];
  const manifest = input.manifest ?? null;
  if (manifest) {
    lines.push(`个人风格：${manifest.name}`);
    if (manifest.summary?.trim()) {
      lines.push(`风格摘要：${truncateText(manifest.summary, 400)}`);
    }
    const manifestTags = (manifest.tags ?? []).map((tag) => tag.trim()).filter(Boolean);
    if (manifestTags.length > 0) {
      lines.push(`风格标签：${manifestTags.slice(0, 24).join("、")}`);
    }
  }

  const recent = [...(input.recentComponents ?? [])]
    .sort((a, b) => {
      const aTime = a.updatedAt ?? "";
      const bTime = b.updatedAt ?? "";
      return bTime.localeCompare(aTime);
    })
    .slice(0, COMPONENT_RECENT_MEMORY_LIMIT);

  const tagFrequency = aggregateAestheticTags(recent);
  if (tagFrequency.length > 0) {
    lines.push(
      `已采纳组件审美标签频次：${tagFrequency
        .slice(0, 12)
        .map((entry) => `${entry.tag}(x${entry.count})`)
        .join("、")}`,
    );
  }
  if (recent.length > 0) {
    lines.push("最近已采纳组件：");
    for (const component of recent) {
      const title = component.name?.trim() || component.slug;
      const summaryPart = component.summary?.trim()
        ? truncateText(component.summary, COMPONENT_MEMORY_SUMMARY_MAX_CHARS)
        : "";
      const tagsPart = (component.tags ?? []).map((tag) => tag.trim()).filter(Boolean);
      const depsPart = (component.runtimeDeps ?? []).map((dep) => dep.trim()).filter(Boolean);
      const details = [
        summaryPart,
        tagsPart.length > 0 ? `标签：${tagsPart.join("、")}` : "",
        depsPart.length > 0 ? `依赖：${depsPart.join("、")}` : "",
      ].filter(Boolean);
      lines.push(`- ${title}（${component.slug}）：${details.join(" | ")}`);
    }
  }

  const tokens = input.tokens ?? null;
  if (tokens) {
    lines.push(
      `版式刻度：间距=${tokens.spacingScale}；圆角=${tokens.radiusScale}；阴影=${tokens.elevationScale}；中性色=${tokens.neutralWarmth}；最小对比度=${tokens.minContrastRatio}`,
    );
    const colorSummary = summarizeTokenColors(tokens);
    if (colorSummary) {
      lines.push(`关键颜色：${colorSummary}`);
    }
  }

  const designMd = input.designMd ?? "";
  if (designMd.trim()) {
    const rules = parsePersonalRulesFromDesignMd(designMd);
    if (rules.doRules.length > 0) {
      lines.push("个人 Do：");
      for (const rule of rules.doRules.slice(0, 8)) {
        lines.push(`- ${truncateText(rule, 160)}`);
      }
    }
    if (rules.dontRules.length > 0) {
      lines.push("个人 Don't：");
      for (const rule of rules.dontRules.slice(0, 8)) {
        lines.push(`- ${truncateText(rule, 160)}`);
      }
    }
  }

  if (lines.length === 0) {
    return "暂无个人风格记录，请使用中性克制的默认视觉语言。";
  }
  const joined = lines.join("\n");
  return joined.length > COMPONENT_TASTE_SUMMARY_MAX_CHARS
    ? joined.slice(0, COMPONENT_TASTE_SUMMARY_MAX_CHARS)
    : joined;
}

export interface ComponentSourceSummary {
  title?: string;
  mediaKind?: string;
  inspirationId?: string;
  frameCount?: number;
  keyframeTimesMs?: readonly number[];
}

export interface ComponentTargetContext {
  slug?: string;
  name?: string;
  version?: number;
}

export interface ComponentReplicationPromptParams {
  brief: string;
  tasteSummary: string;
  sourceSummaries?: readonly ComponentSourceSummary[];
  targetContext?: ComponentTargetContext;
}

export interface ComponentRefinePromptParams {
  instruction: string;
  currentCode: string;
  previewParams?: ComponentPreviewParams;
  componentMeta?: ComponentTargetContext & { summary?: string; tags?: readonly string[] };
  lastCompileErrors?: string | null;
  tasteSummary: string;
}

function sanitizePromptText(value: string): string {
  let result = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    const isControl =
      code <= 0x08 ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f;
    result += isControl ? " " : char;
  }
  return result.trim();
}

function buildComponentContractRules(): string {
  return [
    "你是资深 React 交互工程师与微交互设计师，请生成可直接放进本地封闭预览沙盒运行的单文件组件。",
    "只允许 import react、react-dom、react-dom/client、lucide-react、motion、" +
      "motion/react；禁止相对路径 import、node:*、electron 或任何白名单外包。",
    "禁止 fetch、XMLHttpRequest、WebSocket、EventSource、eval、new Function、动态 import()、" +
      "require、process、localStorage、sessionStorage、indexedDB、document.cookie、window.parent/top/opener、window.open。",
    "源码必须是单个 TSX 文件且不超过 64 KiB；必须默认导出或命名导出 Component，组件接收 props（需兼容 previewParams.defaultProps）。",
    "视觉优先使用 var(--bower-*) 风格变量与内嵌 <style>；动效只用 transform/opacity，尊重 prefers-reduced-motion；" +
      "禁止 backdrop-filter、禁止 setInterval、禁止外链图片或字体，图标只用 lucide-react。",
    "交互必须真实可操作并支持键盘访问；若 brief 与参考图冲突，以 brief 为功能主约束，参考图作为视觉风格参考。",
  ].join("\n");
}

export function buildComponentReplicationPrompt(params: ComponentReplicationPromptParams): string {
  const brief = sanitizePromptText(params.brief).slice(0, 500);
  const lines: string[] = [buildComponentContractRules(), ""];
  lines.push(`用户一句话要点（brief）：${brief}`);
  if (params.sourceSummaries && params.sourceSummaries.length > 0) {
    lines.push("参考素材：");
    for (const source of params.sourceSummaries) {
      const kind = source.mediaKind ?? "image";
      const parts = [
        source.title?.trim() ? truncateText(source.title, 80) : "未命名素材",
        kind === "video" ? "视频关键帧" : kind === "gif" ? "动态图首帧" : "图片",
      ];
      if (source.frameCount && source.frameCount > 1) {
        parts.push(`${source.frameCount} 帧`);
      }
      lines.push(`- ${parts.join(" · ")}`);
    }
  }
  if (params.targetContext?.slug || params.targetContext?.name) {
    const targetName = params.targetContext.name ?? params.targetContext.slug ?? "";
    const targetSlug =
      params.targetContext.slug && params.targetContext.name
        ? `（${params.targetContext.slug}）`
        : "";
    lines.push(
      `当前组件上下文：${targetName}${targetSlug}${
        params.targetContext.version ? ` v${params.targetContext.version}` : ""
      }`,
    );
  }
  lines.push("");
  lines.push("个人风格摘要：");
  lines.push(params.tasteSummary.trim() || "暂无个人风格记录，请使用中性克制的默认视觉语言。");
  lines.push("");
  lines.push(
    "输出要求：返回一个 JSON 对象，字段为 summary（≤80 字功能说明）、code（完整单文件 TSX 源码）、" +
      "runtimeDeps（源码实际使用的运行依赖数组）、previewParams（视口/背景/缩放/默认 props）、" +
      "aestheticTags（最多 12 个审美短标签，用于沉淀个人偏好）、designNotes（可选，≤200 字设计说明）。",
  );
  return lines.join("\n");
}

export function buildComponentRefinePrompt(params: ComponentRefinePromptParams): string {
  const instruction = sanitizePromptText(params.instruction).slice(0, 500);
  const sourceCode =
    params.currentCode.length > 64 * 1024
      ? params.currentCode.slice(0, 64 * 1024)
      : params.currentCode;
  const lines: string[] = [buildComponentContractRules(), ""];
  lines.push(`用户修改意见：${instruction}`);
  const meta = params.componentMeta;
  if (meta) {
    lines.push(
      `当前组件：${meta.name ?? meta.slug ?? "未命名"}${meta.slug ? `（${meta.slug}）` : ""}${
        meta.version ? ` v${meta.version}` : ""
      }`,
    );
    if (meta.summary?.trim()) {
      lines.push(`当前说明：${truncateText(meta.summary, 300)}`);
    }
    if (meta.tags && meta.tags.length > 0) {
      lines.push(`当前审美标签：${meta.tags.slice(0, 24).join("、")}`);
    }
  }
  if (params.previewParams) {
    lines.push(`当前预览参数：${JSON.stringify(params.previewParams)}`);
  }
  if (params.lastCompileErrors?.trim()) {
    lines.push(`上次编译或校验错误：${truncateText(params.lastCompileErrors, 1500)}`);
  }
  lines.push("");
  lines.push("个人风格摘要：");
  lines.push(params.tasteSummary.trim() || "暂无个人风格记录，请使用中性克制的默认视觉语言。");
  lines.push("");
  lines.push("当前组件源码：");
  lines.push("```tsx");
  lines.push(sourceCode);
  lines.push("```");
  lines.push("");
  lines.push(
    "输出要求：在保留现有组件有效行为的前提下按修改意见改进，返回 JSON 对象，字段为 summary、code（完整单文件 TSX 源码）、" +
      "runtimeDeps、previewParams、aestheticTags、changeSummary（必须填写本次改动摘要，≤200 字）、designNotes（可选）。",
  );
  return lines.join("\n");
}
