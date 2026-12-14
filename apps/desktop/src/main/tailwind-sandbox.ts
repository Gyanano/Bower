import fsp from "node:fs/promises";
import path from "node:path";
import { BowerError } from "@bower/shared";
import { compile } from "tailwindcss";

const DARK_VARIANT_DIRECTIVE =
  '@custom-variant dark (&:where(.dark, .dark *, [data-theme="dark"], [data-theme="dark"] *));';
const LAYER_HEADER = "@layer theme, base, components, utilities;";
const MAX_CANDIDATES = 4096;
const MAX_CANDIDATE_LENGTH = 200;
export const MAX_COMPILED_TAILWIND_CSS_BYTES = 2 * 1024 * 1024;
const APP_ASAR_SEGMENT_PATTERN = /(^|[\\/])app\.asar([\\/])/i;

const JS_NON_UTILITY_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "children",
  "class",
  "className",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "from",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "package",
  "private",
  "props",
  "protected",
  "public",
  "return",
  "static",
  "style",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "var",
  "void",
  "while",
  "with",
  "yield",
]);

async function isElectronPackagedRuntime(): Promise<boolean> {
  if (
    typeof process === "undefined" ||
    !process.versions?.electron ||
    (process as NodeJS.Process & { type?: string }).type !== "browser"
  ) {
    return false;
  }
  try {
    const electronMod = (await import("electron")) as {
      app?: { isPackaged?: boolean };
      default?: { app?: { isPackaged?: boolean } };
    };
    return Boolean(electronMod?.app?.isPackaged ?? electronMod?.default?.app?.isPackaged);
  } catch {
    return false;
  }
}

const preparedBaseCssCache = new Map<string, Promise<string>>();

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

interface ExtractedSourceSegments {
  literalSegments: string[];
  sanitizedSource: string;
}

/**
 * Strips JS/TS comments outside string/template literals while preserving URLs like `https://...`
 * and separating string literal contents so utility classes take priority over JS identifiers.
 */
function stripCommentsAndCollectLiterals(source: string): ExtractedSourceSegments {
  const literalSegments: string[] = [];
  let sanitized = "";
  let quote: '"' | "'" | "`" | null = null;
  let literalStart = -1;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i] ?? "";
    const next = source[i + 1] ?? "";

    if (quote !== null) {
      if (ch === "\\") {
        sanitized += ch;
        if (i + 1 < source.length) {
          i += 1;
          sanitized += source[i] ?? "";
        }
        continue;
      }
      if (ch === quote) {
        literalSegments.push(source.slice(literalStart, i));
        quote = null;
        literalStart = -1;
      }
      sanitized += ch;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      literalStart = i + 1;
      sanitized += ch;
      continue;
    }

    if (ch === "/" && next === "*") {
      const endIdx = source.indexOf("*/", i + 2);
      i = endIdx === -1 ? source.length - 1 : endIdx + 1;
      sanitized += " ";
      continue;
    }

    if (ch === "/" && next === "/" && source[i - 1] !== ":") {
      const newlineIdx = source.indexOf("\n", i + 2);
      if (newlineIdx === -1) {
        sanitized += " ";
        break;
      }
      i = newlineIdx - 1;
      sanitized += " ";
      continue;
    }

    sanitized += ch;
  }

  if (quote !== null && literalStart >= 0) {
    literalSegments.push(source.slice(literalStart));
  }

  return { literalSegments, sanitizedSource: sanitized };
}

function isLikelyUtilityCandidate(token: string, fromLiteral: boolean): boolean {
  if (JS_NON_UTILITY_KEYWORDS.has(token) || /^\d+(?:\.\d+)?$/.test(token)) {
    return false;
  }
  if (token.includes("=") || token.includes("&&") || token.includes("||") || token.includes("=>")) {
    return false;
  }
  if (fromLiteral) {
    return /^(?:!|@|\[|-?[a-z])[a-zA-Z0-9_.:/[\]()%#,-]*$/.test(token);
  }
  return /^(?:!|@|\[|-?[a-z])[a-zA-Z0-9_.:/[\]()%#,-]*[-:/[][a-zA-Z0-9_.:/[\]()%#,-]*$/.test(token);
}

/**
 * Extracts potential Tailwind v4 utility class candidates from TSX/JSX source code,
 * keeping arbitrary values such as `text-[11px]` or `shadow-[0_8px_24px_rgba(0,0,0,0.35)]` intact.
 */
export function extractTailwindCandidates(source: string): string[] {
  const { literalSegments, sanitizedSource } = stripCommentsAndCollectLiterals(source);
  const priority = new Set<string>();
  const fallback = new Set<string>();

  for (const segment of literalSegments) {
    for (const token of splitBalancedCandidates(segment)) {
      if (isLikelyUtilityCandidate(token, true)) {
        priority.add(token);
      }
    }
  }

  for (const token of splitBalancedCandidates(sanitizedSource)) {
    if (priority.has(token)) {
      continue;
    }
    if (isLikelyUtilityCandidate(token, false)) {
      priority.add(token);
    } else if (!JS_NON_UTILITY_KEYWORDS.has(token) && /^[a-z][a-z0-9]*$/.test(token)) {
      fallback.add(token);
    }
  }

  const ordered = [...priority];
  for (const token of fallback) {
    if (ordered.length >= MAX_CANDIDATES) {
      break;
    }
    ordered.push(token);
  }
  return ordered.slice(0, MAX_CANDIDATES);
}

async function resolveTailwindBaseCss(
  assetsDir: string,
  isPackaged?: boolean,
): Promise<{
  cacheKey: string;
  css: string;
}> {
  const packaged =
    isPackaged ?? (APP_ASAR_SEGMENT_PATTERN.test(assetsDir) || (await isElectronPackagedRuntime()));
  const bundledPath = path.join(assetsDir, "tailwind-index.css");
  const candidatePaths = packaged
    ? [bundledPath]
    : [
        bundledPath,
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

async function getPreparedTailwindBaseCss(
  assetsDir: string,
  isPackaged?: boolean,
): Promise<string> {
  const packaged =
    isPackaged ?? (APP_ASAR_SEGMENT_PATTERN.test(assetsDir) || (await isElectronPackagedRuntime()));
  const cacheKey = `${packaged ? "pkg" : "dev"}:${path.resolve(assetsDir)}`;
  let pending = preparedBaseCssCache.get(cacheKey);
  if (!pending) {
    pending = resolveTailwindBaseCss(assetsDir, packaged)
      .then(({ css }) => {
        const cleanCss = stripCssComments(css);
        return cleanCss.includes(LAYER_HEADER)
          ? cleanCss.replace(LAYER_HEADER, `${LAYER_HEADER}\n${DARK_VARIANT_DIRECTIVE}`)
          : `${DARK_VARIANT_DIRECTIVE}\n${cleanCss}`;
      })
      .catch((error) => {
        preparedBaseCssCache.delete(cacheKey);
        throw error;
      });
    preparedBaseCssCache.set(cacheKey, pending);
  }
  return pending;
}

/**
 * Compiles Tailwind v4 utility CSS purely offline with zero CDN and zero native oxide bindings.
 * Creates a fresh stateless compiler instance per build so utility CSS never leaks across components or vaults.
 */
export async function compileSandboxTailwindCss(params: {
  source: string;
  assetsDir: string;
  isPackaged?: boolean;
  maxCssBytes?: number;
}): Promise<string> {
  const baseCss = await getPreparedTailwindBaseCss(params.assetsDir, params.isPackaged);
  const compiler = await compile(baseCss);
  const candidates = extractTailwindCandidates(params.source);
  const rawCss = compiler.build(candidates);
  const cleanCss = stripCssComments(rawCss).trim();
  const maxBytes = params.maxCssBytes ?? MAX_COMPILED_TAILWIND_CSS_BYTES;
  const cssBytes = Buffer.byteLength(cleanCss, "utf8");
  if (cssBytes > maxBytes) {
    throw new BowerError(
      "COMPONENT_COMPILE_FAILED",
      `Generated preview CSS exceeds ${maxBytes} byte cap (${cssBytes} bytes)`,
      { bytes: cssBytes, maxBytes },
    );
  }
  if (/\bhttps?:\/\//i.test(cleanCss)) {
    throw new BowerError(
      "COMPONENT_COMPILE_FAILED",
      "Generated preview CSS unexpectedly contained a remote URL",
    );
  }
  return cleanCss.length > 0 ? `${cleanCss}\n` : "";
}
