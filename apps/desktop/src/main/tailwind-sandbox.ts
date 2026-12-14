import fsp from "node:fs/promises";
import path from "node:path";
import { BowerError } from "@bower/shared";
import { compile } from "tailwindcss";

const DARK_VARIANT_DIRECTIVE =
  '@custom-variant dark (&:where(.dark, .dark *, [data-theme="dark"], [data-theme="dark"] *));';
const LAYER_HEADER = "@layer theme, base, components, utilities;";
const MAX_CANDIDATES = 4096;
const MAX_CANDIDATE_LENGTH = 200;

type TailwindCompiler = Awaited<ReturnType<typeof compile>>;
const compilerCache = new Map<string, Promise<TailwindCompiler>>();

export function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function trimUnbalancedWrapperParens(token: string): string {
  let start = 0;
  let end = token.length;
  const hasBalancedParensInside = () => {
    let depth = 0;
    for (let i = start; i < end; i += 1) {
      if (token[i] === "(") depth += 1;
      else if (token[i] === ")") depth -= 1;
    }
    return depth === 0;
  };
  while (start < end && token[start] === "(" && !hasBalancedParensInside()) {
    start += 1;
  }
  while (end > start && token[end - 1] === ")" && !hasBalancedParensInside()) {
    end -= 1;
  }
  return token.slice(start, end);
}

function splitBalancedCandidates(chunk: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let bracketDepth = 0;

  const flush = () => {
    const trimmed = trimUnbalancedWrapperParens(current.trim());
    if (
      trimmed.length > 0 &&
      trimmed.length <= MAX_CANDIDATE_LENGTH &&
      !/^https?:\/\//i.test(trimmed)
    ) {
      tokens.push(trimmed);
    }
    current = "";
  };

  for (let i = 0; i < chunk.length; i += 1) {
    const ch = chunk[i] ?? "";
    if (
      ch === " " ||
      ch === "\t" ||
      ch === "\n" ||
      ch === "\r" ||
      ch === '"' ||
      ch === "'" ||
      ch === "`" ||
      ch === "{" ||
      ch === "}" ||
      ch === "<" ||
      ch === ">" ||
      ch === ";"
    ) {
      bracketDepth = 0;
      flush();
      continue;
    }
    if (bracketDepth === 0 && ch === ",") {
      flush();
      continue;
    }
    if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth -= 1;
    }
    current += ch;
  }
  flush();
  return tokens;
}

/**
 * Extracts potential Tailwind v4 utility class candidates from TSX/JSX source code,
 * keeping arbitrary values such as `text-[11px]` or `shadow-[0_8px_24px_rgba(0,0,0,0.35)]` intact.
 */
export function extractTailwindCandidates(source: string): string[] {
  const candidates = new Set<string>();
  const sanitized = source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
  for (const token of splitBalancedCandidates(sanitized)) {
    candidates.add(token);
    if (candidates.size >= MAX_CANDIDATES) {
      break;
    }
  }
  return [...candidates];
}

async function resolveTailwindBaseCss(assetsDir: string): Promise<{
  cacheKey: string;
  css: string;
}> {
  const candidatePaths = [
    path.join(assetsDir, "tailwind-index.css"),
    path.resolve(assetsDir, "..", "..", "..", "node_modules", "tailwindcss", "index.css"),
    path.resolve(process.cwd(), "apps", "desktop", "node_modules", "tailwindcss", "index.css"),
    path.resolve(process.cwd(), "node_modules", "tailwindcss", "index.css"),
  ];
  for (const candidate of candidatePaths) {
    try {
      const css = await fsp.readFile(candidate, "utf8");
      return { cacheKey: path.resolve(candidate), css };
    } catch {
      // Try next candidate.
    }
  }
  throw new BowerError("INTERNAL_ERROR", "Unable to locate bundled tailwindcss/index.css");
}

async function getTailwindCompiler(assetsDir: string): Promise<TailwindCompiler> {
  const { cacheKey, css } = await resolveTailwindBaseCss(assetsDir);
  let pending = compilerCache.get(cacheKey);
  if (!pending) {
    const cleanCss = stripCssComments(css);
    const baseCss = cleanCss.includes(LAYER_HEADER)
      ? cleanCss.replace(LAYER_HEADER, `${LAYER_HEADER}\n${DARK_VARIANT_DIRECTIVE}`)
      : `${DARK_VARIANT_DIRECTIVE}\n${cleanCss}`;
    pending = compile(baseCss).catch((error) => {
      compilerCache.delete(cacheKey);
      throw error;
    });
    compilerCache.set(cacheKey, pending);
  }
  return pending;
}

/**
 * Compiles Tailwind v4 utility CSS purely offline with zero CDN and zero native oxide bindings.
 */
export async function compileSandboxTailwindCss(params: {
  source: string;
  assetsDir: string;
}): Promise<string> {
  const compiler = await getTailwindCompiler(params.assetsDir);
  const candidates = extractTailwindCandidates(params.source);
  const rawCss = compiler.build(candidates);
  const cleanCss = stripCssComments(rawCss).trim();
  if (/\bhttps?:\/\//i.test(cleanCss)) {
    throw new BowerError(
      "COMPONENT_COMPILE_FAILED",
      "Generated preview CSS unexpectedly contained a remote URL",
    );
  }
  return cleanCss.length > 0 ? `${cleanCss}\n` : "";
}
