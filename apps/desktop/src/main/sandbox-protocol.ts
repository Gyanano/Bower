import fsp from "node:fs/promises";
import path from "node:path";
import {
  assertCanonicalPathInside,
  resolveCanonicalPath,
  verifyExistingFileInsideCanonicalRootAsync,
} from "@bower/core";
import {
  BOWER_SANDBOX_SCHEME,
  BowerError,
  isSandboxPreviewAsset,
  type SandboxPreviewAsset,
} from "@bower/shared";
import { protocol } from "electron";
import { toShortPreviewHash, verifyPreviewCacheKeyMarker } from "./preview-compiler.js";
import type { AllowedRendererEntry } from "./security.js";

const SHA256_KEY_PATTERN = /^[0-9a-f]{64}$/;
const TRAVERSAL_PATTERN = /(?:\.\.|%2e|%2f|%5c|\\|\0|%00)/i;
const MAX_PREVIEW_ASSET_BYTES = 4 * 1024 * 1024;

const ASSET_CONTENT_TYPES: Record<SandboxPreviewAsset, string> = {
  "index.html": "text/html; charset=utf-8",
  "bundle.js": "text/javascript; charset=utf-8",
  "tokens.css": "text/css; charset=utf-8",
  "preview-base.css": "text/css; charset=utf-8",
};

export interface SandboxProtocolOptions {
  resolvePreviewRoot: () => string | null | Promise<string | null>;
  allowedEntry?: AllowedRendererEntry;
  waitForBootstrap?: () => Promise<unknown>;
}

export interface SandboxNetworkRequestDetails {
  url?: string;
  frameUrl?: string;
  frame?: { url?: string } | null;
  initiator?: string;
  referrer?: string;
}

interface SandboxWebRequestSession {
  webRequest: {
    onBeforeRequest(
      filter: { urls: string[] },
      listener: (
        details: SandboxNetworkRequestDetails,
        callback: (response: { cancel?: boolean }) => void,
      ) => void,
    ): void;
  };
}

export function getSandboxSchemePrivilegeDescriptor(): Parameters<
  typeof protocol.registerSchemesAsPrivileged
>[0][number] {
  return {
    scheme: BOWER_SANDBOX_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  };
}

export function registerSandboxSchemePrivileges(): void {
  protocol.registerSchemesAsPrivileged([getSandboxSchemePrivilegeDescriptor()]);
}

export function resolveSandboxFrameAncestors(allowedEntry?: AllowedRendererEntry): string {
  if (!allowedEntry) {
    return "file:";
  }
  return allowedEntry.kind === "dev" ? allowedEntry.origin : "file:";
}

export function buildSandboxPreviewCsp(frameAncestors: string): string {
  return [
    "default-src 'none'",
    "script-src bower-sandbox:",
    "style-src bower-sandbox: 'unsafe-inline'",
    "img-src bower-sandbox: data:",
    "font-src bower-sandbox: data:",
    "connect-src 'none'",
    "media-src 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    `frame-ancestors ${frameAncestors}`,
  ].join("; ");
}

export function isExternalNetworkProtocol(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "ws:" ||
      parsed.protocol === "wss:"
    );
  } catch {
    return false;
  }
}

export function shouldCancelSandboxNetworkRequest(details: SandboxNetworkRequestDetails): boolean {
  if (!details.url || !isExternalNetworkProtocol(details.url)) {
    return false;
  }
  const frameUrl = details.frameUrl ?? details.frame?.url ?? "";
  if (frameUrl.startsWith(`${BOWER_SANDBOX_SCHEME}://`)) {
    return true;
  }
  if (details.referrer?.startsWith(`${BOWER_SANDBOX_SCHEME}://`)) {
    return true;
  }
  if (details.initiator === `${BOWER_SANDBOX_SCHEME}://`) {
    return true;
  }
  if (details.initiator === "null") {
    return true;
  }
  return false;
}

export function installSandboxNetworkGuard(targetSession: SandboxWebRequestSession): void {
  targetSession.webRequest.onBeforeRequest(
    { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
    (details, callback) => {
      if (shouldCancelSandboxNetworkRequest(details)) {
        callback({ cancel: true });
        return;
      }
      callback({});
    },
  );
}

type ParsedPreviewRequest =
  | { ok: true; cacheKey: string; asset: SandboxPreviewAsset }
  | { ok: false; status: 403 | 404; message: string };

export function parseSandboxPreviewRequest(rawUrl: string): ParsedPreviewRequest {
  if (!rawUrl || TRAVERSAL_PATTERN.test(rawUrl)) {
    return { ok: false, status: 403, message: "Forbidden" };
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, status: 404, message: "Not Found" };
  }
  if (url.protocol !== `${BOWER_SANDBOX_SCHEME}:`) {
    return { ok: false, status: 404, message: "Not Found" };
  }
  if (url.hostname.toLowerCase() !== "preview") {
    return { ok: false, status: 404, message: "Not Found" };
  }
  if (url.search.length > 0) {
    return { ok: false, status: 404, message: "Not Found" };
  }
  const segments = url.pathname.split("/");
  if (segments.length !== 3 || segments[0] !== "") {
    return { ok: false, status: 404, message: "Not Found" };
  }
  const cacheKey = segments[1] ?? "";
  const asset = segments[2] ?? "";
  if (!SHA256_KEY_PATTERN.test(cacheKey)) {
    return { ok: false, status: 403, message: "Forbidden" };
  }
  if (!isSandboxPreviewAsset(asset)) {
    return { ok: false, status: 404, message: "Not Found" };
  }
  return { ok: true, cacheKey, asset };
}

function buildResponseHeaders(csp: string, contentType?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Security-Policy": csp,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store",
  };
  if (contentType) {
    headers["Content-Type"] = contentType;
  }
  return headers;
}

function errorStatusToMessage(status: number): string {
  if (status === 403) {
    return "Forbidden";
  }
  if (status === 404) {
    return "Not Found";
  }
  return "Internal Server Error";
}

export function registerSandboxProtocolHandler(options: SandboxProtocolOptions): void {
  const csp = buildSandboxPreviewCsp(resolveSandboxFrameAncestors(options.allowedEntry));

  protocol.handle(BOWER_SANDBOX_SCHEME, async (request) => {
    const parsed = parseSandboxPreviewRequest(request.url);
    if (!parsed.ok) {
      return new Response(parsed.message, {
        status: parsed.status,
        headers: buildResponseHeaders(csp, "text/plain; charset=utf-8"),
      });
    }
    try {
      let root = await options.resolvePreviewRoot();
      if (!root && options.waitForBootstrap) {
        await options.waitForBootstrap();
        root = await options.resolvePreviewRoot();
      }
      if (!root) {
        return new Response(errorStatusToMessage(404), {
          status: 404,
          headers: buildResponseHeaders(csp, "text/plain; charset=utf-8"),
        });
      }
      const canonicalRoot = resolveCanonicalPath(root);
      let rootStat: Awaited<ReturnType<typeof fsp.stat>>;
      try {
        rootStat = await fsp.stat(canonicalRoot);
      } catch {
        return new Response(errorStatusToMessage(404), {
          status: 404,
          headers: buildResponseHeaders(csp, "text/plain; charset=utf-8"),
        });
      }
      if (!rootStat.isDirectory()) {
        return new Response(errorStatusToMessage(404), {
          status: 404,
          headers: buildResponseHeaders(csp, "text/plain; charset=utf-8"),
        });
      }
      const cacheDir = path.resolve(canonicalRoot, toShortPreviewHash(parsed.cacheKey));
      assertCanonicalPathInside(canonicalRoot, cacheDir);
      const markerMatches = await verifyPreviewCacheKeyMarker(
        canonicalRoot,
        cacheDir,
        parsed.cacheKey,
      );
      if (!markerMatches) {
        return new Response(errorStatusToMessage(404), {
          status: 404,
          headers: buildResponseHeaders(csp, "text/plain; charset=utf-8"),
        });
      }
      const target = path.resolve(cacheDir, parsed.asset);
      assertCanonicalPathInside(canonicalRoot, target);
      const verified = await verifyExistingFileInsideCanonicalRootAsync(canonicalRoot, target);
      if (!verified || verified.sizeBytes > MAX_PREVIEW_ASSET_BYTES) {
        return new Response(errorStatusToMessage(404), {
          status: 404,
          headers: buildResponseHeaders(csp, "text/plain; charset=utf-8"),
        });
      }
      const bytes = await fsp.readFile(verified.realPath);
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: buildResponseHeaders(csp, ASSET_CONTENT_TYPES[parsed.asset]),
      });
    } catch (error) {
      const isForbidden =
        BowerError.isBowerError(error) &&
        (error.code === "PATH_TRAVERSAL" || error.code === "CACHE_INSIDE_VAULT");
      const status = isForbidden ? 403 : 404;
      return new Response(errorStatusToMessage(status), {
        status,
        headers: buildResponseHeaders(csp, "text/plain; charset=utf-8"),
      });
    }
  });
}
