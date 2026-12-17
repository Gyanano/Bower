import crypto from "node:crypto";
import http from "node:http";
import type { AuthOAuthCallbackResult, AuthStartOAuthResult } from "@bower/shared";

export const OAUTH_CALLBACK_HOST = "127.0.0.1";
export const OAUTH_CALLBACK_PATH = "/auth/callback";
export const OAUTH_NONCE_BYTES = 16;
export const DEFAULT_OAUTH_TIMEOUT_MS = 180_000;
const MAX_OAUTH_CODE_CHARS = 8192;
const MAX_OAUTH_ERROR_CHARS = 200;

export type OAuthFlowErrorCode =
  | "oauth_timeout"
  | "oauth_cancelled"
  | "oauth_provider_error"
  | "oauth_invalid_callback"
  | "oauth_no_active_flow"
  | "oauth_external_url_blocked";

export class OAuthFlowError extends Error {
  readonly code: OAuthFlowErrorCode;

  constructor(code: OAuthFlowErrorCode, message: string) {
    super(message);
    this.name = "OAuthFlowError";
    this.code = code;
  }
}

export function createOAuthNonce(): string {
  return crypto.randomBytes(OAUTH_NONCE_BYTES).toString("hex");
}

/**
 * Constant-time UTF-8 comparison used for OAuth nonces. `timingSafeEqual`
 * requires equal buffer lengths, so mismatched-length input is rejected first.
 */
export function constantTimeEqualText(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, "utf8");
  const rightBuffer = Buffer.from(right, "utf8");
  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }
  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

export function isLoopbackRemoteAddress(address: string | undefined | null): boolean {
  if (!address) {
    return false;
  }
  const normalized = address.trim().toLowerCase();
  return normalized === "127.0.0.1" || normalized === "::1" || normalized === "::ffff:127.0.0.1";
}

export interface ParsedProtocolCallback {
  hasNonce: boolean;
  nonce: string | null;
  code: string | null;
  error: string | null;
  errorDescription: string | null;
}

/**
 * Parses `bower://auth/callback?...` custom-protocol fallback URLs.
 * Any other scheme/host/path is rejected.
 */
export function parseProtocolCallbackUrl(rawUrl: string): ParsedProtocolCallback | null {
  if (typeof rawUrl !== "string") {
    return null;
  }
  let normalized = rawUrl.trim();
  if (normalized.length >= 2) {
    const quote = normalized[0];
    if ((quote === '"' || quote === "'") && normalized.endsWith(quote)) {
      normalized = normalized.slice(1, -1).trim();
    }
  }
  if (normalized.length === 0) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return null;
  }
  if (parsed.protocol !== "bower:") {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  if (parsed.port.length > 0) {
    return null;
  }
  if (parsed.hostname.toLowerCase() !== "auth" || parsed.pathname !== "/callback") {
    return null;
  }
  const readParam = (name: string): string | null => {
    const value = parsed.searchParams.get(name);
    return value !== null && value.trim().length > 0 ? value : null;
  };
  const nonce = parsed.searchParams.get("nonce");
  return {
    hasNonce: parsed.searchParams.has("nonce"),
    nonce,
    code: readParam("code"),
    error: readParam("error"),
    errorDescription: readParam("error_description"),
  };
}

export function extractAuthCallbackUrlsFromArgv(argv: readonly string[]): string[] {
  const urls: string[] = [];
  for (const arg of argv) {
    if (parseProtocolCallbackUrl(arg) !== null) {
      urls.push(arg);
    }
  }
  return urls;
}

export function resolveConfiguredSupabaseOrigin(rawUrl: string | null | undefined): string | null {
  const trimmed = rawUrl?.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function resolveAllowedAuthExternalUrl(
  rawUrl: string,
  configuredSupabaseOrigin: string,
): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new OAuthFlowError("oauth_external_url_blocked", "Invalid external auth URL");
  }
  let allowedOrigin: string;
  try {
    const allowed = new URL(configuredSupabaseOrigin);
    if (allowed.protocol !== "https:") {
      throw new Error("configured origin must use https");
    }
    allowedOrigin = allowed.origin;
  } catch {
    throw new OAuthFlowError(
      "oauth_external_url_blocked",
      "Supabase auth origin is not configured",
    );
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.origin !== allowedOrigin ||
    parsed.username.length > 0 ||
    parsed.password.length > 0
  ) {
    throw new OAuthFlowError(
      "oauth_external_url_blocked",
      "External auth URL is not an allowed HTTPS Supabase origin",
    );
  }
  return parsed.href;
}

export async function openExternalAuthUrl(
  rawUrl: string,
  configuredSupabaseOrigin: string,
  openExternal: (url: string) => Promise<void> | void,
): Promise<string> {
  const safeUrl = resolveAllowedAuthExternalUrl(rawUrl, configuredSupabaseOrigin);
  await openExternal(safeUrl);
  return safeUrl;
}

const NO_STORE_RESPONSE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  Connection: "close",
} as const;

const STATIC_SUCCESS_HTML = [
  "<!doctype html>",
  '<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
  "<title>Bower 登录完成</title>",
  "<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#070709;color:#f4f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}main{max-width:420px;padding:32px;text-align:center}h1{font-size:18px;margin:0 0 10px}p{margin:0;font-size:13px;line-height:1.7;color:#9a9aa5}</style>",
  "</head><body><main><h1>登录完成</h1><p>可以关闭此页面并返回 Bower 桌面端。</p></main></body></html>",
].join("");

const STATIC_FAILURE_HTML = [
  "<!doctype html>",
  '<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
  "<title>Bower 登录未完成</title>",
  "<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#070709;color:#f4f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}main{max-width:420px;padding:32px;text-align:center}h1{font-size:18px;margin:0 0 10px}p{margin:0;font-size:13px;line-height:1.7;color:#9a9aa5}</style>",
  "</head><body><main><h1>登录未完成</h1><p>请返回 Bower 桌面端重新发起登录。</p></main></body></html>",
].join("");

const STATIC_VALIDATION_FAILURE_HTML = [
  "<!doctype html>",
  '<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
  "<title>Bower 登录校验失败</title>",
  "<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#070709;color:#f4f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}main{max-width:420px;padding:32px;text-align:center}h1{font-size:18px;margin:0 0 10px}p{margin:0;font-size:13px;line-height:1.7;color:#9a9aa5}</style>",
  "</head><body><main><h1>登录校验失败</h1><p>回调校验未通过，请返回 Bower 桌面端重试。</p></main></body></html>",
].join("");

function sanitizeProviderError(value: string | null): string {
  if (!value) {
    return "OAuth provider returned an error";
  }
  let cleaned = "";
  for (const character of value) {
    const codePoint = character.charCodeAt(0);
    if (codePoint >= 0x20 && codePoint !== 0x7f) {
      cleaned += character;
    }
  }
  cleaned = cleaned.trim();
  if (!cleaned) {
    return "OAuth provider returned an error";
  }
  return cleaned.slice(0, MAX_OAUTH_ERROR_CHARS);
}

function sendHtmlResponse(
  response: http.ServerResponse,
  statusCode: number,
  body: string,
  extraHeaders?: Record<string, string>,
): void {
  if (response.headersSent || response.writableEnded) {
    return;
  }
  response.writeHead(statusCode, {
    ...NO_STORE_RESPONSE_HEADERS,
    ...(extraHeaders ?? {}),
  });
  response.end(body);
}

interface ActiveFlow {
  nonce: string;
  port: number;
  server: http.Server;
  timeout: NodeJS.Timeout | null;
  settled: boolean;
  waiterAttached: boolean;
  resolve: (value: AuthOAuthCallbackResult) => void;
  reject: (reason: OAuthFlowError) => void;
  promise: Promise<AuthOAuthCallbackResult>;
}

export interface OAuthLoopbackManagerOptions {
  timeoutMs?: number;
  onFocusWindow?: () => void;
}

/**
 * Single-active-flow PKCE OAuth loopback manager. Pure Node (no Electron imports)
 * so the HTTP server and URL helpers can be exercised directly in unit tests.
 */
export class OAuthLoopbackManager {
  private readonly timeoutMs: number;
  private readonly onFocusWindow?: () => void;
  private activeFlow: ActiveFlow | null = null;
  private lastCompletedFlow: ActiveFlow | null = null;
  private flowSeq = 0;

  constructor(options: OAuthLoopbackManagerOptions = {}) {
    this.timeoutMs =
      typeof options.timeoutMs === "number" && options.timeoutMs > 0
        ? options.timeoutMs
        : DEFAULT_OAUTH_TIMEOUT_MS;
    this.onFocusWindow = options.onFocusWindow;
  }

  get activeFlowCount(): number {
    return this.activeFlow ? 1 : 0;
  }

  async startOAuthFlow(): Promise<AuthStartOAuthResult> {
    const seq = ++this.flowSeq;
    this.cancelActiveFlow();
    this.lastCompletedFlow = null;

    const nonce = createOAuthNonce();
    let resolveFlow!: (value: AuthOAuthCallbackResult) => void;
    let rejectFlow!: (reason: OAuthFlowError) => void;
    const promise = new Promise<AuthOAuthCallbackResult>((resolve, reject) => {
      resolveFlow = resolve;
      rejectFlow = reject;
    });
    // Avoid unhandled rejections when a flow times out/cancels before waitForCallback attaches.
    promise.catch(() => undefined);

    const server = http.createServer((request, response) => {
      this.handleHttpRequest(flow, request, response);
    });
    const flow: ActiveFlow = {
      nonce,
      port: 0,
      server,
      timeout: null,
      settled: false,
      waiterAttached: false,
      resolve: resolveFlow,
      reject: rejectFlow,
      promise,
    };

    await new Promise<void>((resolveListen, rejectListen) => {
      const handleError = (error: Error) => {
        rejectListen(error);
      };
      server.once("error", handleError);
      server.listen(0, OAUTH_CALLBACK_HOST, () => {
        server.off("error", handleError);
        resolveListen();
      });
    }).catch(() => {
      if (seq === this.flowSeq) {
        try {
          server.close();
        } catch {
          // Ignore close failures after listen failure.
        }
      }
      throw new OAuthFlowError("oauth_invalid_callback", "Failed to start OAuth loopback server");
    });

    if (seq !== this.flowSeq) {
      try {
        server.close();
      } catch {
        // Ignore close failures for superseded flows.
      }
      throw new OAuthFlowError("oauth_cancelled", "OAuth flow was superseded");
    }

    const address = server.address();
    if (!address || typeof address === "string") {
      try {
        server.close();
      } catch {
        // Ignore close failures.
      }
      throw new OAuthFlowError("oauth_invalid_callback", "OAuth loopback server has no port");
    }
    flow.port = address.port;

    this.activeFlow = flow;
    flow.timeout = setTimeout(() => {
      if (flow.settled) {
        return;
      }
      this.finishFlow(flow, {
        ok: false,
        error: new OAuthFlowError("oauth_timeout", "OAuth login timed out"),
      });
    }, this.timeoutMs);
    flow.timeout.unref?.();

    return {
      redirectUrl: `http://${OAUTH_CALLBACK_HOST}:${flow.port}${OAUTH_CALLBACK_PATH}?nonce=${nonce}`,
    };
  }

  waitForCallback(): Promise<AuthOAuthCallbackResult> {
    const active = this.activeFlow;
    if (active) {
      active.waiterAttached = true;
      return active.promise;
    }
    const completed = this.lastCompletedFlow;
    if (!completed) {
      return Promise.reject(
        new OAuthFlowError("oauth_no_active_flow", "No active OAuth flow is in progress"),
      );
    }
    // Consume the settled fallback exactly once so a completed code/rejection
    // cannot be replayed through repeated IPC calls.
    this.lastCompletedFlow = null;
    return completed.promise;
  }

  cancelOAuth(): void {
    this.cancelActiveFlow();
  }

  dispose(): void {
    this.cancelActiveFlow();
    this.lastCompletedFlow = null;
  }

  /**
   * Handles the custom `bower://auth/callback` fallback. Requires an in-flight
   * flow; if a nonce is present it must match via constant-time comparison. If
   * the provider stripped query params on the custom-scheme fallback, the
   * active-flow gate plus PKCE `code_verifier` verification during
   * `exchangeCodeForSession` still protects the exchange. Never toggles the
   * active flow on malformed or mismatched callbacks.
   */
  handleProtocolCallbackUrl(rawUrl: string): boolean {
    const flow = this.activeFlow;
    if (!flow || flow.settled) {
      return false;
    }
    const parsed = parseProtocolCallbackUrl(rawUrl);
    if (!parsed) {
      return false;
    }
    if (parsed.hasNonce) {
      if (!parsed.nonce || !constantTimeEqualText(parsed.nonce, flow.nonce)) {
        return false;
      }
    }
    if (parsed.code && parsed.code.length > MAX_OAUTH_CODE_CHARS) {
      return false;
    }
    if (!parsed.code && !parsed.error) {
      return false;
    }
    if (parsed.code) {
      this.finishFlow(flow, { ok: true, value: { code: parsed.code } });
    } else {
      this.finishFlow(flow, {
        ok: false,
        error: new OAuthFlowError(
          "oauth_provider_error",
          sanitizeProviderError(parsed.errorDescription ?? parsed.error),
        ),
      });
    }
    return true;
  }

  private cancelActiveFlow(): void {
    const flow = this.activeFlow;
    if (!flow || flow.settled) {
      this.activeFlow = null;
      return;
    }
    this.finishFlow(flow, {
      ok: false,
      error: new OAuthFlowError("oauth_cancelled", "OAuth flow was cancelled"),
    });
  }

  private handleHttpRequest(
    flow: ActiveFlow,
    request: http.IncomingMessage,
    response: http.ServerResponse,
  ): void {
    if (flow.settled) {
      sendHtmlResponse(response, 410, STATIC_VALIDATION_FAILURE_HTML);
      return;
    }
    if (!isLoopbackRemoteAddress(request.socket.remoteAddress)) {
      sendHtmlResponse(response, 403, STATIC_VALIDATION_FAILURE_HTML);
      return;
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(
        request.url ?? "/",
        `http://${OAUTH_CALLBACK_HOST}:${flow.port > 0 ? flow.port : 80}`,
      );
    } catch {
      sendHtmlResponse(response, 400, STATIC_VALIDATION_FAILURE_HTML);
      return;
    }
    if (request.method !== "GET") {
      sendHtmlResponse(response, 405, STATIC_VALIDATION_FAILURE_HTML, { Allow: "GET" });
      return;
    }
    if (parsedUrl.pathname !== OAUTH_CALLBACK_PATH) {
      sendHtmlResponse(response, 404, STATIC_VALIDATION_FAILURE_HTML);
      return;
    }
    const nonce = parsedUrl.searchParams.get("nonce");
    if (!nonce || !constantTimeEqualText(nonce, flow.nonce)) {
      sendHtmlResponse(response, 400, STATIC_VALIDATION_FAILURE_HTML);
      return;
    }
    const code = parsedUrl.searchParams.get("code");
    const error = parsedUrl.searchParams.get("error");
    const errorDescription = parsedUrl.searchParams.get("error_description");
    if ((!code || code.length === 0) && (!error || error.length === 0)) {
      sendHtmlResponse(response, 400, STATIC_VALIDATION_FAILURE_HTML);
      return;
    }
    if (code && code.length > MAX_OAUTH_CODE_CHARS) {
      sendHtmlResponse(response, 400, STATIC_VALIDATION_FAILURE_HTML);
      return;
    }

    const outcome =
      code && code.length > 0
        ? ({ ok: true, value: { code } } as const)
        : ({
            ok: false,
            error: new OAuthFlowError(
              "oauth_provider_error",
              sanitizeProviderError(errorDescription ?? error),
            ),
          } as const);

    const body = outcome.ok ? STATIC_SUCCESS_HTML : STATIC_FAILURE_HTML;
    if (response.headersSent || response.writableEnded) {
      this.finishFlow(flow, outcome);
      return;
    }
    response.writeHead(200, NO_STORE_RESPONSE_HEADERS);
    response.end(body, () => {
      this.finishFlow(flow, outcome);
    });
  }

  private finishFlow(
    flow: ActiveFlow,
    outcome: { ok: true; value: AuthOAuthCallbackResult } | { ok: false; error: OAuthFlowError },
  ): void {
    if (flow.settled) {
      return;
    }
    flow.settled = true;
    if (flow.timeout) {
      clearTimeout(flow.timeout);
      flow.timeout = null;
    }
    if (this.activeFlow === flow) {
      this.activeFlow = null;
    }
    this.lastCompletedFlow = flow.waiterAttached ? null : flow;
    try {
      flow.server.closeAllConnections?.();
    } catch {
      // Ignore connection teardown failures.
    }
    try {
      flow.server.close();
    } catch {
      // Ignore server close failures.
    }
    try {
      this.onFocusWindow?.();
    } catch {
      // Window focus is best-effort.
    }
    if (outcome.ok) {
      flow.resolve(outcome.value);
    } else {
      flow.reject(outcome.error);
    }
  }
}
