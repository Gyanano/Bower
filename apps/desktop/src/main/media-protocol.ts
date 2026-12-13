import { pathToFileURL } from "node:url";
import type { VaultManager } from "@bower/core";
import { BOWER_MEDIA_SCHEME, BowerError, SHA256_HEX_REGEX } from "@bower/shared";
import { net, protocol } from "electron";

const MEDIA_PATH_REGEX = /^\/([0-9a-f]{64})$/;

/**
 * Registers privileged flags for `bower-media://` before `app.whenReady()`.
 */
export function registerMediaSchemePrivileges(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: BOWER_MEDIA_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        corsEnabled: true,
      },
    },
  ]);
}

function errorToHttpStatus(err: unknown): number {
  if (!BowerError.isBowerError(err)) {
    return 500;
  }
  switch (err.code) {
    case "INVALID_SHA256":
    case "VALIDATION_ERROR":
      return 400;
    case "BLOB_NOT_FOUND":
    case "NOT_FOUND":
      return 404;
    case "VAULT_NOT_OPEN":
      return 503;
    default:
      return 500;
  }
}

/**
 * Handles `bower-media://blob/<sha256>` and `bower-media://thumb/<sha256>` exclusively.
 */
export function registerMediaProtocolHandler(vaultManager: VaultManager): void {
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
    const match = MEDIA_PATH_REGEX.exec(url.pathname);
    const sha256 = match?.[1];
    if ((kind !== "blob" && kind !== "thumb") || !sha256 || !SHA256_HEX_REGEX.test(sha256)) {
      return new Response("Invalid media resource path", { status: 400 });
    }

    try {
      let absPath: string;
      let contentType: string;

      if (kind === "blob") {
        const resolved = vaultManager.resolveBlobFile(sha256);
        absPath = resolved.absPath;
        contentType = resolved.mimeType;
      } else {
        absPath = await vaultManager.resolveOrGenerateThumbFile(sha256);
        contentType = "image/webp";
      }

      const fileResponse = await net.fetch(pathToFileURL(absPath).href);
      const headers = new Headers(fileResponse.headers);
      headers.set("Content-Type", contentType);
      headers.set("Cache-Control", "public, max-age=31536000, immutable");
      return new Response(fileResponse.body, {
        status: fileResponse.status,
        headers,
      });
    } catch (err) {
      const status = errorToHttpStatus(err);
      const message = err instanceof Error ? err.message : "Media error";
      return new Response(message, { status });
    }
  });
}
