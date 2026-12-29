export const BOWER_OFFICIAL_ORIGIN = "https://bower.gyanano.com" as const;
export const BOWER_OFFICIAL_TOOLS_PATH = "/tools" as const;
export const BOWER_OFFICIAL_TOOLS_URL =
  `${BOWER_OFFICIAL_ORIGIN}${BOWER_OFFICIAL_TOOLS_PATH}` as const;
export const BOWER_SANDBOX_ORIGIN = "https://bower-sandbox.vercel.app" as const;
export const BOWER_WEB_PARTITION = "persist:bower-web" as const;
export const BOWER_OFFICIAL_VIEW_CRASH_SENTINEL = "official-view.crash-sentinel.json" as const;

export const OFFICIAL_LOCALES = ["zh", "en", "ja"] as const;
export type OfficialLocale = (typeof OFFICIAL_LOCALES)[number];

/** Main-frame auth routes that are explicitly separated from the fixed `/tools` route. */
export const OFFICIAL_AUTH_PATHS = [
  "/auth",
  "/auth/callback",
  "/login",
  "/signup",
  "/reset-password",
] as const;

export const OFFICIAL_TOOLS_QUERY_KEYS = [
  "embed",
  "lang",
  "category",
  "style",
  "slug",
  "params",
  "q",
] as const;

const OFFICIAL_AUTH_QUERY_KEYS = [
  "code",
  "state",
  "token_hash",
  "type",
  "next",
  "redirect_to",
  "error",
  "error_description",
  "embed",
  "lang",
] as const;

/** Fixed HTTPS destinations that may be opened externally after explicit user confirmation. */
export const OFFICIAL_EXTERNAL_URL_ALLOWLIST = [
  `${BOWER_OFFICIAL_ORIGIN}/pricing`,
  `${BOWER_OFFICIAL_ORIGIN}/terms`,
  `${BOWER_OFFICIAL_ORIGIN}/privacy`,
  `${BOWER_OFFICIAL_ORIGIN}/help`,
  `${BOWER_OFFICIAL_ORIGIN}/changelog`,
] as const;

export const KEBAB_CASE_SLUG_MAX_LENGTH = 64;
const KEBAB_CASE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const STYLE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CATEGORY_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isKebabCaseSlug(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= KEBAB_CASE_SLUG_MAX_LENGTH &&
    KEBAB_CASE_SLUG_PATTERN.test(value)
  );
}

export function isOfficialStyleSlug(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 40 &&
    STYLE_SLUG_PATTERN.test(value)
  );
}

export function isOfficialLocale(value: unknown): value is OfficialLocale {
  return value === "zh" || value === "en" || value === "ja";
}

export function normalizeOfficialLocale(value: unknown): OfficialLocale {
  return isOfficialLocale(value) ? value : "zh";
}

function parseHttpsUrl(rawUrl: string | undefined | null): URL | null {
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port !== "") return null;
  return parsed;
}

function parseQueryPairs(search: string): Array<[string, string]> | null {
  if (search === "" || search === "?") return [];
  const out: Array<[string, string]> = [];
  for (const part of search.slice(1).split("&")) {
    if (part === "") continue;
    const eq = part.indexOf("=");
    const rawKey = eq >= 0 ? part.slice(0, eq) : part;
    const rawValue = eq >= 0 ? part.slice(eq + 1) : "";
    try {
      out.push([
        decodeURIComponent(rawKey.replaceAll("+", " ")),
        decodeURIComponent(rawValue.replaceAll("+", " ")),
      ]);
    } catch {
      return null;
    }
  }
  return out;
}

function hasOnlyAllowedQueryParams(parsed: URL, allowedKeys: readonly string[]): boolean {
  const pairs = parseQueryPairs(parsed.search);
  if (!pairs) return false;
  const allowed = new Set(allowedKeys);
  for (const [key] of pairs) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

function isValidToolsQuery(parsed: URL): boolean {
  if (!hasOnlyAllowedQueryParams(parsed, OFFICIAL_TOOLS_QUERY_KEYS)) return false;
  const pairs = parseQueryPairs(parsed.search) ?? [];
  for (const [key, value] of pairs) {
    if (key === "embed" && value !== "0" && value !== "1") return false;
    if (key === "lang" && !isOfficialLocale(value)) return false;
    if (key === "category" && value !== "" && value.length > 40) return false;
    if (key === "category" && value !== "" && !CATEGORY_SLUG_PATTERN.test(value)) return false;
    if (key === "style" && value !== "" && !isOfficialStyleSlug(value)) return false;
    if (key === "slug" && value !== "" && !isKebabCaseSlug(value)) return false;
    if (key === "params" && value.length > 4096) return false;
    if (key === "q" && value.length > 200) return false;
  }
  return true;
}

function isValidToolsHash(parsed: URL): boolean {
  if (parsed.hash === "" || parsed.hash === "#") return true;
  return isKebabCaseSlug(parsed.hash.slice(1));
}

function isAuthPathname(pathname: string): boolean {
  return (OFFICIAL_AUTH_PATHS as readonly string[]).includes(pathname);
}

function isSafeOfficialRelativePath(value: string): boolean {
  if (!value?.startsWith("/") || value.startsWith("//")) return false;
  if (value.includes("\\")) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  try {
    const resolved = new URL(value, BOWER_OFFICIAL_ORIGIN);
    return resolved.origin === BOWER_OFFICIAL_ORIGIN;
  } catch {
    return false;
  }
}

/**
 * Main-frame navigation whitelist for the isolated official workshop view.
 * Only the fixed production `/tools` route and explicitly listed auth routes are accepted.
 */
export function isAllowedOfficialMainUrl(rawUrl: string | undefined | null): boolean {
  const parsed = parseHttpsUrl(rawUrl);
  if (!parsed) return false;
  if (parsed.origin !== BOWER_OFFICIAL_ORIGIN) return false;

  if (parsed.pathname === BOWER_OFFICIAL_TOOLS_PATH) {
    return isValidToolsQuery(parsed) && isValidToolsHash(parsed);
  }

  if (isAuthPathname(parsed.pathname)) {
    if (!hasOnlyAllowedQueryParams(parsed, OFFICIAL_AUTH_QUERY_KEYS)) return false;
    if (parsed.hash !== "" && parsed.hash !== "#") return false;
    const pairs = parseQueryPairs(parsed.search) ?? [];
    for (const [key, value] of pairs) {
      if (key === "lang" && !isOfficialLocale(value)) return false;
      if (key === "embed" && value !== "0" && value !== "1") return false;
      if ((key === "next" || key === "redirect_to") && !isSafeOfficialRelativePath(value)) {
        return false;
      }
      if (value.length > 2048) return false;
    }
    return true;
  }

  return false;
}

/**
 * Subframe whitelist for sandbox demos: only `https://bower-sandbox.vercel.app/e/<kebab-slug>`.
 */
export function isAllowedOfficialSandboxUrl(rawUrl: string | undefined | null): boolean {
  const parsed = parseHttpsUrl(rawUrl);
  if (!parsed) return false;
  if (parsed.origin !== BOWER_SANDBOX_ORIGIN) return false;
  if (parsed.search !== "") return false;
  // The Stage 1 sandbox handshake carries its nonce in the fragment (`#n=<nonce>`).
  if (parsed.hash !== "" && parsed.hash !== "#" && !/^#n=[0-9a-f]{16,64}$/.test(parsed.hash)) {
    return false;
  }
  const segments = parsed.pathname.split("/");
  // ["", "e", "<slug>"]
  if (segments.length !== 3 || segments[0] !== "" || segments[1] !== "e") return false;
  return isKebabCaseSlug(segments[2]);
}

/**
 * Same-document in-page navigation whitelist. Path/origin must stay identical; only the
 * controlled hash `#<slug>` and controlled query parameters may change.
 */
export function isAllowedOfficialInPageUrl(
  previousUrl: string | undefined | null,
  nextUrl: string | undefined | null,
): boolean {
  if (!isAllowedOfficialMainUrl(nextUrl)) return false;
  const previous = parseHttpsUrl(previousUrl);
  const next = parseHttpsUrl(nextUrl);
  if (!previous || !next) return false;
  if (previous.origin !== next.origin) return false;
  if (previous.pathname !== next.pathname) return false;
  // Auth routes must not mutate query/hash in place beyond allowed values.
  if (next.pathname !== BOWER_OFFICIAL_TOOLS_PATH) {
    return previous.search === next.search;
  }
  return true;
}

export function isAllowedOfficialExternalUrl(rawUrl: string | undefined | null): boolean {
  const parsed = parseHttpsUrl(rawUrl);
  if (!parsed) return false;
  if (parsed.search !== "" || parsed.hash !== "") return false;
  return (OFFICIAL_EXTERNAL_URL_ALLOWLIST as readonly string[]).includes(parsed.href);
}

export function buildOfficialToolsUrl(
  locale: OfficialLocale | string = "zh",
  options?: { category?: string; style?: string; slug?: string; query?: string },
): string {
  const params: Array<[string, string]> = [
    ["embed", "1"],
    ["lang", normalizeOfficialLocale(locale)],
  ];
  if (options?.category && CATEGORY_SLUG_PATTERN.test(options.category)) {
    params.push(["category", options.category]);
  }
  if (options?.style && isOfficialStyleSlug(options.style)) {
    params.push(["style", options.style]);
  }
  if (options?.query && options.query.trim().length > 0) {
    params.push(["q", options.query.trim().slice(0, 200)]);
  }
  const query = params
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
  const base = `${BOWER_OFFICIAL_TOOLS_URL}?${query}`;
  return options?.slug && isKebabCaseSlug(options.slug) ? `${base}#${options.slug}` : base;
}

export interface OfficialViewVisibilityInput {
  isOfficialEffectsRoute: boolean;
  openHostOverlayCount: number;
  currentNavReady: boolean;
  containerRect: { width: number; height: number } | null | undefined;
}

/**
 * Single source of truth for showing the isolated native WebContentsView.
 */
export function resolveOfficialViewVisibility(input: OfficialViewVisibilityInput): boolean {
  return (
    input.isOfficialEffectsRoute === true &&
    Number.isFinite(input.openHostOverlayCount) &&
    input.openHostOverlayCount === 0 &&
    input.currentNavReady === true &&
    Boolean(
      input.containerRect &&
        Number.isFinite(input.containerRect.width) &&
        Number.isFinite(input.containerRect.height) &&
        input.containerRect.width > 0 &&
        input.containerRect.height > 0,
    )
  );
}

export interface OfficialClipboardWriteGuardInput {
  isOfficialMainFrameOrigin: boolean;
  isTopFrame: boolean;
  isVisible: boolean;
  isFocused: boolean;
  hasActiveUserGesture: boolean;
  isPermissionAllowed: boolean;
}

/**
 * Clipboard writes are allowed only from the trusted official main frame while visible,
 * focused, and triggered by an active user gesture. Reads and subframe/background writes are
 * always denied. When false the workshop falls back to manual text selection.
 */
export function isAllowedOfficialClipboardWrite(input: OfficialClipboardWriteGuardInput): boolean {
  return (
    input.isOfficialMainFrameOrigin === true &&
    input.isTopFrame === true &&
    input.isVisible === true &&
    input.isFocused === true &&
    input.hasActiveUserGesture === true &&
    input.isPermissionAllowed === true
  );
}

export interface OfficialNavigationDecision {
  allowed: boolean;
  kind: "main" | "subframe" | "in-page" | "external" | "blocked";
  reason?: string;
}

export function classifyOfficialNavigation(input: {
  event:
    | "load"
    | "will-navigate"
    | "will-frame-navigate"
    | "will-redirect"
    | "did-navigate-in-page";
  url: string;
  previousUrl?: string | null;
  isMainFrame?: boolean;
}): OfficialNavigationDecision {
  const { url, event, previousUrl, isMainFrame } = input;
  if (event === "did-navigate-in-page") {
    return isAllowedOfficialInPageUrl(previousUrl, url)
      ? { allowed: true, kind: "in-page" }
      : { allowed: false, kind: "blocked", reason: "IN_PAGE_URL_BLOCKED" };
  }
  if (event === "will-frame-navigate" && isMainFrame === false) {
    return isAllowedOfficialSandboxUrl(url)
      ? { allowed: true, kind: "subframe" }
      : { allowed: false, kind: "blocked", reason: "SUBFRAME_URL_BLOCKED" };
  }
  if (isAllowedOfficialMainUrl(url)) {
    return { allowed: true, kind: "main" };
  }
  if (isAllowedOfficialExternalUrl(url)) {
    return { allowed: false, kind: "external", reason: "EXTERNAL_LINK_REQUIRES_CONFIRMATION" };
  }
  return { allowed: false, kind: "blocked", reason: "MAIN_URL_BLOCKED" };
}

export const OFFICIAL_EXTERNAL_CONFIRM_ALLOWLIST = OFFICIAL_EXTERNAL_URL_ALLOWLIST;
