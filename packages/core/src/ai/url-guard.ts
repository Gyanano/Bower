import { BowerError } from "@bower/shared";

export const GEMINI_ALLOWED_ORIGIN = "https://generativelanguage.googleapis.com";
export const GEMINI_DEFAULT_BASE_URL = `${GEMINI_ALLOWED_ORIGIN}/v1beta`;

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const BLOCKED_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata",
  "fd00:ec2::254",
  "[fd00:ec2::254]",
]);

function isBlockedMetadataHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (BLOCKED_METADATA_HOSTS.has(lower)) {
    return true;
  }
  // Link-local IPv4 range 169.254.0.0/16
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(lower)) {
    return true;
  }
  return false;
}

function parseUrlStrict(rawUrl: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new BowerError("VALIDATION_ERROR", `Malformed ${label}: "${rawUrl}"`, { url: rawUrl });
  }
  if (parsed.username || parsed.password) {
    throw new BowerError("EXTERNAL_URL_BLOCKED", `Embedded credentials are forbidden in ${label}`, {
      origin: parsed.origin,
    });
  }
  return parsed;
}

/**
 * Locks Gemini requests strictly to `https://generativelanguage.googleapis.com`.
 */
export function assertSafeGeminiEndpoint(rawUrl: string = GEMINI_DEFAULT_BASE_URL): URL {
  const parsed = parseUrlStrict(rawUrl, "Gemini endpoint");
  if (parsed.origin !== GEMINI_ALLOWED_ORIGIN) {
    throw new BowerError(
      "EXTERNAL_URL_BLOCKED",
      `Gemini endpoint origin must be ${GEMINI_ALLOWED_ORIGIN}, got ${parsed.origin}`,
      { origin: parsed.origin, expectedOrigin: GEMINI_ALLOWED_ORIGIN },
    );
  }
  return parsed;
}

/**
 * Validates OpenAI-Compatible endpoints:
 * - Forbids embedded credentials and cloud metadata / link-local addresses (`169.254.169.254`, `fd00:ec2::254`)
 * - Requires `https://` unless `allowLocalLoopback: true` with an explicit loopback hostname
 * - If `boundOrigin` is given, rejects any origin drift with `AI_ENDPOINT_ORIGIN_CHANGED`
 */
export function assertSafeOpenAiCompatibleEndpoint(
  rawUrl: string,
  options?: { allowLocalLoopback?: boolean; boundOrigin?: string },
): URL {
  const parsed = parseUrlStrict(rawUrl, "OpenAI-compatible endpoint");

  if (isBlockedMetadataHost(parsed.hostname)) {
    throw new BowerError(
      "EXTERNAL_URL_BLOCKED",
      `Cloud metadata or link-local endpoint is blocked: ${parsed.hostname}`,
      { hostname: parsed.hostname },
    );
  }

  const isHttps = parsed.protocol === "https:";
  const isHttpLoopback =
    parsed.protocol === "http:" &&
    options?.allowLocalLoopback === true &&
    LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());

  if (!isHttps && !isHttpLoopback) {
    throw new BowerError(
      "EXTERNAL_URL_BLOCKED",
      `Blocked OpenAI-compatible endpoint protocol/host: ${parsed.origin}`,
      { origin: parsed.origin, allowLocalLoopback: options?.allowLocalLoopback ?? false },
    );
  }

  if (options?.boundOrigin !== undefined && parsed.origin !== options.boundOrigin) {
    throw new BowerError(
      "AI_ENDPOINT_ORIGIN_CHANGED",
      `Endpoint origin changed mid-job from ${options.boundOrigin} to ${parsed.origin}`,
      { expectedOrigin: options.boundOrigin, actualOrigin: parsed.origin },
    );
  }

  return parsed;
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "AbortError" || err.message.toLowerCase().includes("aborted"))
  );
}

/**
 * Executes `fetch` with `redirect: "error"`, rejecting any 3xx redirect response and
 * translating AbortSignal cancellation into `AI_JOB_CANCELLED`.
 */
export async function fetchWithNoRedirect(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
): Promise<Response> {
  if (init.signal?.aborted) {
    throw new BowerError("AI_JOB_CANCELLED", "AI request cancelled before dispatch");
  }

  let response: Response;
  try {
    response = await fetchImpl(url, {
      ...init,
      redirect: "error",
    });
  } catch (err) {
    if (BowerError.isBowerError(err)) {
      throw err;
    }
    if (init.signal?.aborted || isAbortError(err)) {
      throw new BowerError("AI_JOB_CANCELLED", "AI request was cancelled");
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes("redirect")) {
      throw new BowerError("EXTERNAL_URL_BLOCKED", `HTTP redirect blocked for AI request: ${msg}`);
    }
    throw new BowerError("AI_RESPONSE_INVALID", `AI transport failed: ${msg}`);
  }

  if (init.signal?.aborted) {
    throw new BowerError("AI_JOB_CANCELLED", "AI request was cancelled");
  }

  if (response.redirected || (response.status >= 300 && response.status < 400)) {
    throw new BowerError(
      "EXTERNAL_URL_BLOCKED",
      `HTTP redirects are forbidden for AI endpoints (status ${response.status})`,
      { status: response.status },
    );
  }

  return response;
}
