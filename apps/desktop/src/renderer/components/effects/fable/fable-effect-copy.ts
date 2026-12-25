import { FABLE_EFFECT_SOURCES } from "@/components/fable/fable-effect-sources";
import type {
  FableEffect,
  FableEffectParam,
  FableEffectParams,
} from "@/components/fable/fable-effects";

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function formatFableNumber(value: number): string {
  if (!Number.isFinite(value)) return "0";
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(3)));
}

export function formatFableSourceValue(value: number | boolean | string): string {
  if (typeof value === "number") return formatFableNumber(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
}

export function formatFableParamValue(
  param: Pick<FableEffectParam, "step">,
  value: number | boolean | string,
): string {
  if (typeof value === "boolean") return value ? "开" : "关";
  if (typeof value === "string") return value;
  const text = String(param.step);
  const decimals = text.includes(".") ? (text.split(".")[1]?.length ?? 0) : 0;
  return decimals > 0 ? value.toFixed(Math.min(4, decimals)) : String(Math.round(value));
}

interface ExportSignatureSpan {
  readonly start: number;
  readonly end: number;
}

function findExportSignatureSpan(source: string): ExportSignatureSpan | null {
  const exportAt = source.search(/^export default\s+/m);
  if (exportAt < 0) return null;
  const fnAt = source.indexOf("function", exportAt);
  if (fnAt < 0) return null;
  const openParen = source.indexOf("(", fnAt);
  if (openParen < 0) return null;
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;
  for (let i = openParen; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(") depth += 1;
    if (ch === ")") {
      depth -= 1;
      if (depth === 0) return { start: fnAt, end: i + 1 };
    }
  }
  return null;
}

export function applyFableParamsToSource(
  effectId: string,
  effect: FableEffect,
  params?: FableEffectParams | null,
): string {
  let source = FABLE_EFFECT_SOURCES[effectId] ?? "";
  for (const param of effect.params) {
    const value = params?.[param.key] ?? param.value;
    const pattern = new RegExp(
      `^([ \\t]*${escapeRegExp(param.key)}[ \\t]*=[ \\t]*)[^,\\r\\n]+(,?[ \\t]*)$`,
      "m",
    );
    const before = source;
    source = source.replace(pattern, (_line, prefix: string, suffix: string) => {
      return `${prefix}${formatFableSourceValue(value)}${suffix}`;
    });
    if (source !== before) continue;
    // Single-line destructured signatures keep all defaults on one line.
    const span = findExportSignatureSpan(source);
    if (!span) continue;
    const signature = source.slice(span.start, span.end);
    const inlinePattern = new RegExp(
      `(\\b${escapeRegExp(param.key)}\\s*=\\s*)[^,}\\r\\n]*?(\\s*)(?=[,}])`,
    );
    const nextSignature = signature.replace(
      inlinePattern,
      (_match, prefix: string, suffix: string) => {
        return `${prefix}${formatFableSourceValue(value)}${suffix}`;
      },
    );
    if (nextSignature !== signature) {
      source = `${source.slice(0, span.start)}${nextSignature}${source.slice(span.end)}`;
    }
  }
  return source;
}

/** Pull out the component signature (`function X({ ... })`) for the params inspector. */
export function extractFableSignature(source: string): string | null {
  const match = /^export default\s+(function[\s\S]*?^\})\)\s*\{/m.exec(source);
  if (match?.[1]) return match[1];
  const span = findExportSignatureSpan(source);
  return span ? source.slice(span.start, span.end) : null;
}

export function fableParamLinePattern(key: string): RegExp {
  return new RegExp(`^\\s*${escapeRegExp(key)}\\s*=`);
}

export function buildFableAiPrompt(
  effect: FableEffect,
  params: FableEffectParams,
  source: string,
): string {
  const parameterLines = effect.params
    .map((param) => {
      const value = params[param.key] ?? param.value;
      return `- ${param.label}（${param.key}）：${formatFableParamValue(param, value)}${param.unit}，可调范围 ${param.min} 到 ${param.max}${param.unit}`;
    })
    .join("\n");
  return `在当前项目里实现「${effect.name}」这个微交互组件。

技术栈：React 函数组件 + Tailwind CSS，不引入其他依赖。
参数（保持这些默认值）：
${parameterLines || "- 无"}

要求：
1. 行为、时长和缓动与下面的参考实现一致。
2. 用户开启「减少动态效果」时，去掉位移，只保留状态变化。
3. 按钮类元素可以用键盘触发，焦点样式沿用项目规范。
4. 保持纯中性冷灰界面，不使用渐变、发光和额外品牌色块；颜色只来自内容本身。

参考实现（当前参数已写进源码）：
\`\`\`jsx
${source.trim()}
\`\`\`
`;
}
