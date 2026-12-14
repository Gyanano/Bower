import { createReadStream, type ReadStream } from "node:fs";
import { Readable } from "node:stream";
import type { VaultManager } from "@bower/core";
import {
  BOWER_MEDIA_SCHEME,
  BowerError,
  DEFAULT_THUMB_SIZE,
  SHA256_HEX_REGEX,
  type ThumbSize,
} from "@bower/shared";
import { protocol } from "electron";
import type { MainPerfTracker } from "./perf-diagnostics.js";

const BLOB_PATH_REGEX = /^\/([0-9a-f]{64})$/;
const THUMB_PATH_REGEX = /^\/([0-9a-f]{64})(?:\/(96|240|480|960))?$/;
const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

export type ParsedRangeHeader =
  { kind: "none" } | { kind: "partial"; start: number; end: number } | { kind: "unsatisfiable" };

export function parseRangeHeader(
  rawHeader: string | null | undefined,
  sizeBytes: number,
): ParsedRangeHeader {
  if (!rawHeader) {
    return { kind: "none" };
  }
  const trimmed = rawHeader.trim();
  if (!/^bytes=/i.test(trimmed)) {
    return { kind: "none" };
  }
  const spec = trimmed.slice("bytes=".length).trim();
  if (!spec || spec.includes(",")) {
    return { kind: "none" };
  }
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) {
    return { kind: "none" };
  }
  const startRaw = match[1] ?? "";
  const endRaw = match[2] ?? "";
  if (!startRaw && !endRaw) {
    return { kind: "none" };
  }
  if (!startRaw) {
    if (!/^\d+$/.test(endRaw)) {
      return { kind: "none" };
    }
    const suffix = Number(endRaw);
    if (!Number.isFinite(suffix) || suffix === 0) {
      return { kind: "unsatisfiable" };
    }
    if (!Number.isSafeInteger(suffix) || suffix >= sizeBytes) {
      if (sizeBytes <= 0) {
        return { kind: "unsatisfiable" };
      }
      return { kind: "partial", start: 0, end: sizeBytes - 1 };
    }
    return { kind: "partial", start: sizeBytes - suffix, end: sizeBytes - 1 };
  }
  if (!/^\d+$/.test(startRaw) || (endRaw && !/^\d+$/.test(endRaw))) {
    return { kind: "none" };
  }
  const start = Number(startRaw);
  if (!Number.isSafeInteger(start) || start >= sizeBytes) {
    return { kind: "unsatisfiable" };
  }
  let end = sizeBytes - 1;
  if (endRaw) {
    const requestedEnd = Number(endRaw);
    if (!Number.isSafeInteger(requestedEnd)) {
      end = sizeBytes - 1;
    } else {
      if (start > requestedEnd) {
        return { kind: "unsatisfiable" };
      }
      end = Math.min(requestedEnd, sizeBytes - 1);
    }
  }
  return { kind: "partial", start, end };
}

function matchesIfRange(headerValue: string | null | undefined, etag: string): boolean {
  if (!headerValue) {
    return true;
  }
  return headerValue.trim() === etag;
}

export interface MediaProtocolOptions {
  perfTracker?: MainPerfTracker;
  waitForBootstrap?: () => Promise<unknown>;
}

export function getMediaSchemePrivilegeDescriptor(): Parameters<
  typeof protocol.registerSchemesAsPrivileged
>[0][number] {
  return {
    scheme: BOWER_MEDIA_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  };
}

/**
 * Registers privileged flags for `bower-media://` before `app.whenReady()`.
 */
export function registerMediaSchemePrivileges(): void {
  protocol.registerSchemesAsPrivileged([getMediaSchemePrivilegeDescriptor()]);
}

function errorToHttpStatus(err: unknown): number {
  if (!BowerError.isBowerError(err)) {
    return 500;
  }
  switch (err.code) {
    case "INVALID_SHA256":
    case "VALIDATION_ERROR":
      return 400;
    case "PATH_TRAVERSAL":
    case "CACHE_INSIDE_VAULT":
      return 403;
    case "BLOB_NOT_FOUND":
    case "NOT_FOUND":
    case "VAULT_TARGET_MISMATCH":
      return 404;
    case "VAULT_NOT_OPEN":
      return 503;
    default:
      return 500;
  }
}

function statusToSanitizedMessage(status: number): string {
  switch (status) {
    case 400:
      return "Bad Request";
    case 403:
      return "Forbidden";
    case 404:
      return "Not Found";
    case 503:
      return "Service Unavailable";
    default:
      return "Internal Server Error";
  }
}

function matchesIfNoneMatch(headerValue: string | null | undefined, etag: string): boolean {
  if (!headerValue) {
    return false;
  }
  const trimmed = headerValue.trim();
  if (trimmed === "*") {
    return true;
  }
  return trimmed
    .split(",")
    .map((part) => part.trim().replace(/^W\//, ""))
    .includes(etag);
}

function createSafeFileWebStream(
  absPath: string,
  signal?: AbortSignal,
  activeStreams?: Set<ReadStream>,
  range?: { start: number; end: number },
): ReadableStream<Uint8Array> {
  const nodeStream = createReadStream(absPath, range);
  if (signal?.aborted) {
    nodeStream.destroy();
    return Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>;
  }
  activeStreams?.add(nodeStream);
  const cleanupActive = () => {
    activeStreams?.delete(nodeStream);
  };
  nodeStream.once("close", cleanupActive);
  if (signal) {
    const onAbort = () => {
      nodeStream.destroy();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    nodeStream.once("close", () => {
      signal.removeEventListener("abort", onAbort);
    });
  }
  return Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>;
}

/**
 * Handles `bower-media://blob/<sha256>` and `bower-media://thumb/<sha256>[/<96|240|480|960>]`
 * exclusively with zero synchronous filesystem calls on the request path.
 */
export function registerMediaProtocolHandler(
  vaultManager: VaultManager,
  options?: MediaProtocolOptions,
): void {
  const activeStreams = new Set<ReadStream>();
  vaultManager.onVaultEvent((event) => {
    if (event.type === "vault:switched" || event.type === "vault:closed") {
      for (const stream of activeStreams) {
        stream.destroy();
      }
      activeStreams.clear();
    }
  });

  protocol.handle(BOWER_MEDIA_SCHEME, async (request) => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return new Response("Malformed media URL", { status: 400 });
    }

    if (url.protocol !== `${BOWER_MEDIA_SCHEME}:`) {
      return new Response("Unsupported scheme", { status: 400 });
    }

    const kind = url.hostname;
    if (kind !== "blob" && kind !== "thumb") {
      return new Response("Invalid media resource path", { status: 400 });
    }

    try {
      if (!vaultManager.getActiveMediaRoots() && options?.waitForBootstrap) {
        await options.waitForBootstrap();
      }

      const activeRoots = vaultManager.getActiveMediaRoots();
      if (!activeRoots) {
        return new Response(statusToSanitizedMessage(503), {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }

      const requestedVersion = url.searchParams.get("v");
      if (requestedVersion !== null && requestedVersion !== activeRoots.mediaSessionKey) {
        return new Response(statusToSanitizedMessage(404), {
          status: 404,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }

      const expectedSession = {
        vaultInstanceKey: activeRoots.vaultInstanceKey,
        vaultEpoch: activeRoots.vaultEpoch,
      };
      const isSessionStillValid = (): boolean => {
        const latest = vaultManager.getActiveMediaRoots();
        return (
          latest !== null &&
          latest.vaultInstanceKey === activeRoots.vaultInstanceKey &&
          latest.vaultEpoch === activeRoots.vaultEpoch &&
          (requestedVersion === null || requestedVersion === latest.mediaSessionKey)
        );
      };

      const ifNoneMatch = request.headers?.get?.("if-none-match");
      const method = request.method ?? "GET";

      if (kind === "blob") {
        const match = BLOB_PATH_REGEX.exec(url.pathname);
        const sha256 = match?.[1];
        if (!sha256 || !SHA256_HEX_REGEX.test(sha256)) {
          return new Response("Invalid media resource path", { status: 400 });
        }

        const rawProbeToken = url.searchParams.get("probeToken");
        const probeToken =
          rawProbeToken && /^[0-9a-f]{32,128}$/.test(rawProbeToken) ? rawProbeToken : undefined;
        const resolved = await vaultManager.resolveBlobFileAsync(
          sha256,
          expectedSession,
          probeToken ? { probeToken } : undefined,
        );
        if (!isSessionStillValid()) {
          return new Response(statusToSanitizedMessage(404), {
            status: 404,
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        }

        const isHead = method === "HEAD";
        const rangeHeader = request.headers?.get?.("range") ?? null;
        const ifRange = request.headers?.get?.("if-range") ?? null;
        const effectiveRangeHeader =
          rangeHeader && matchesIfRange(ifRange, resolved.etag) ? rangeHeader : null;
        const parsedRange = isHead
          ? ({ kind: "none" } as ParsedRangeHeader)
          : parseRangeHeader(effectiveRangeHeader, resolved.sizeBytes);

        if (parsedRange.kind === "unsatisfiable") {
          return new Response(null, {
            status: 416,
            headers: {
              "Content-Range": `bytes */${resolved.sizeBytes}`,
              "Content-Length": "0",
              "Accept-Ranges": "bytes",
              ETag: resolved.etag,
              "Cache-Control": IMMUTABLE_CACHE_CONTROL,
              "Access-Control-Allow-Origin": "*",
            },
          });
        }

        if (parsedRange.kind === "none" && matchesIfNoneMatch(ifNoneMatch, resolved.etag)) {
          return new Response(null, {
            status: 304,
            headers: {
              ETag: resolved.etag,
              "Cache-Control": IMMUTABLE_CACHE_CONTROL,
              "Accept-Ranges": "bytes",
            },
          });
        }

        if (parsedRange.kind === "partial") {
          const headers = new Headers({
            "Content-Type": resolved.mimeType,
            "Content-Length": String(parsedRange.end - parsedRange.start + 1),
            "Content-Range": `bytes ${parsedRange.start}-${parsedRange.end}/${resolved.sizeBytes}`,
            "Accept-Ranges": "bytes",
            ETag: resolved.etag,
            "Cache-Control": IMMUTABLE_CACHE_CONTROL,
            "Access-Control-Allow-Origin": "*",
          });
          if (isHead) {
            return new Response(null, { status: 206, headers });
          }
          return new Response(
            createSafeFileWebStream(resolved.absPath, request.signal, activeStreams, {
              start: parsedRange.start,
              end: parsedRange.end,
            }),
            {
              status: 206,
              headers,
            },
          );
        }

        const headers = new Headers({
          "Content-Type": resolved.mimeType,
          "Content-Length": String(resolved.sizeBytes),
          "Accept-Ranges": "bytes",
          ETag: resolved.etag,
          "Cache-Control": IMMUTABLE_CACHE_CONTROL,
          "Access-Control-Allow-Origin": "*",
        });

        if (isHead) {
          return new Response(null, { status: 200, headers });
        }
        return new Response(
          createSafeFileWebStream(resolved.absPath, request.signal, activeStreams),
          {
            status: 200,
            headers,
          },
        );
      }

      const match = THUMB_PATH_REGEX.exec(url.pathname);
      const sha256 = match?.[1];
      if (!sha256 || !SHA256_HEX_REGEX.test(sha256)) {
        return new Response("Invalid media resource path", { status: 400 });
      }
      const size = (match[2] ? Number(match[2]) : DEFAULT_THUMB_SIZE) as ThumbSize;

      const t0 = performance.now();
      const thumbEntry = await vaultManager.resolveOrGenerateThumbEntry(
        sha256,
        size,
        expectedSession,
      );
      if (!isSessionStillValid()) {
        return new Response(statusToSanitizedMessage(404), {
          status: 404,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }

      if (matchesIfNoneMatch(ifNoneMatch, thumbEntry.etag)) {
        const elapsedMs = performance.now() - t0;
        options?.perfTracker?.recordMediaHit(elapsedMs, true);
        return new Response(null, {
          status: 304,
          headers: {
            ETag: thumbEntry.etag,
            "Cache-Control": IMMUTABLE_CACHE_CONTROL,
          },
        });
      }

      const headers = new Headers({
        "Content-Type": "image/webp",
        "Content-Length": String(thumbEntry.sizeBytes),
        ETag: thumbEntry.etag,
        "Cache-Control": IMMUTABLE_CACHE_CONTROL,
      });

      const body =
        method === "HEAD"
          ? null
          : createSafeFileWebStream(thumbEntry.thumbAbsPath, request.signal, activeStreams);
      const response = new Response(body, { status: 200, headers });
      const elapsedMs = performance.now() - t0;
      if (thumbEntry.cacheHit) {
        options?.perfTracker?.recordMediaHit(elapsedMs, false);
      } else {
        options?.perfTracker?.recordMediaMiss();
      }
      return response;
    } catch (err) {
      const status = errorToHttpStatus(err);
      console.error("[Bower] Media protocol error:", {
        status,
        url: request.url,
        code: BowerError.isBowerError(err) ? err.code : "INTERNAL_ERROR",
        message: err instanceof Error ? err.message : String(err),
      });
      return new Response(statusToSanitizedMessage(status), {
        status,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
  });
}
