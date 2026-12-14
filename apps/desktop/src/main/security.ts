import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BowerError } from "@bower/shared";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";

export type AllowedRendererEntry =
  | {
      kind: "dev";
      origin: string;
      url: string;
    }
  | {
      kind: "file";
      filePath: string;
      fileUrl: string;
    };

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const MAX_CACHED_FRAME_URLS_PER_CONTENTS = 16;

let trustedFrameCache = new WeakMap<object, Map<string, boolean>>();
const observedWebContents = new WeakSet<object>();

function getAllowedEntryCacheKey(allowedEntry: AllowedRendererEntry): string {
  return allowedEntry.kind === "dev"
    ? `dev:${allowedEntry.origin}`
    : `file:${allowedEntry.filePath}`;
}

function attachWebContentsCacheInvalidation(sender: object): void {
  if (observedWebContents.has(sender)) {
    return;
  }
  const maybeEmitter = sender as {
    on?: (event: string, listener: () => void) => unknown;
  };
  if (typeof maybeEmitter.on !== "function") {
    return;
  }
  observedWebContents.add(sender);
  const clearSenderCache = () => {
    trustedFrameCache.delete(sender);
  };
  maybeEmitter.on("did-navigate", clearSenderCache);
  maybeEmitter.on("destroyed", clearSenderCache);
}

/**
 * Clears cached trusted-frame validation results for one `webContents` or all senders.
 */
export function clearTrustedIpcFrameCache(webContents?: object): void {
  if (webContents) {
    trustedFrameCache.delete(webContents);
    return;
  }
  trustedFrameCache = new WeakMap<object, Map<string, boolean>>();
}

function normalizeFilePath(filePath: string): string {
  const resolved = path.resolve(filePath);
  let canonical = resolved;
  try {
    if (fs.existsSync(resolved)) {
      canonical = fs.realpathSync.native(resolved);
    }
  } catch {
    canonical = resolved;
  }
  return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

/**
 * Resolves the single trusted renderer entry for navigation and IPC verification.
 * Packaged builds always ignore `devServerUrl` and pin to the bundled `index.html`.
 */
export function resolveAllowedRendererEntry(options: {
  isPackaged: boolean;
  devServerUrl?: string;
  rendererIndexPath: string;
}): AllowedRendererEntry {
  const canonicalIndexPath = normalizeFilePath(options.rendererIndexPath);
  const fileEntry: AllowedRendererEntry = {
    kind: "file",
    filePath: canonicalIndexPath,
    fileUrl: pathToFileURL(path.resolve(options.rendererIndexPath)).href,
  };

  if (options.isPackaged) {
    return fileEntry;
  }

  const candidate = options.devServerUrl?.trim();
  if (!candidate) {
    return fileEntry;
  }

  try {
    const parsed = new URL(candidate);
    const isHttp = parsed.protocol === "http:" || parsed.protocol === "https:";
    const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
    if (!isHttp || !isLoopback) {
      return fileEntry;
    }
    return {
      kind: "dev",
      origin: parsed.origin,
      url: parsed.href,
    };
  } catch {
    return fileEntry;
  }
}

/**
 * Checks whether a navigation or sender URL matches the single allowed renderer entry.
 */
export function isAllowedNavigationUrl(
  rawUrl: string | undefined,
  allowedEntry: AllowedRendererEntry,
): boolean {
  if (!rawUrl) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (allowedEntry.kind === "dev") {
    return parsed.origin === allowedEntry.origin;
  }

  if (parsed.protocol !== "file:") {
    return false;
  }

  try {
    const targetFilePath = normalizeFilePath(fileURLToPath(parsed));
    return targetFilePath === allowedEntry.filePath;
  } catch {
    return false;
  }
}

/**
 * Verifies an IPC invocation originates from the active main window's main frame at an allowed URL.
 */
export function isTrustedIpcEvent(
  event: Pick<IpcMainInvokeEvent, "sender" | "senderFrame">,
  getMainWindow: () => BrowserWindow | null,
  allowedEntry: AllowedRendererEntry,
): boolean {
  const mainWindow = getMainWindow();
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }
  if (event.sender !== mainWindow.webContents) {
    return false;
  }
  if (!event.senderFrame || event.senderFrame !== mainWindow.webContents.mainFrame) {
    return false;
  }
  attachWebContentsCacheInvalidation(event.sender as object);

  const senderUrl = event.senderFrame.url;
  const routingId =
    typeof (event.senderFrame as { routingId?: unknown }).routingId === "number"
      ? String((event.senderFrame as { routingId: number }).routingId)
      : "main";
  const cacheKey = `${routingId}\0${senderUrl}\0${getAllowedEntryCacheKey(allowedEntry)}`;
  let perSender = trustedFrameCache.get(event.sender as object);
  const cachedDecision = perSender?.get(cacheKey);
  if (cachedDecision !== undefined) {
    return cachedDecision;
  }

  const decision = isAllowedNavigationUrl(senderUrl, allowedEntry);
  if (!perSender) {
    perSender = new Map<string, boolean>();
    trustedFrameCache.set(event.sender as object, perSender);
  }
  if (perSender.size >= MAX_CACHED_FRAME_URLS_PER_CONTENTS) {
    const oldestKey = perSender.keys().next().value;
    if (oldestKey !== undefined) {
      perSender.delete(oldestKey);
    }
  }
  perSender.set(cacheKey, decision);
  return decision;
}

export function assertTrustedIpcEvent(
  event: Pick<IpcMainInvokeEvent, "sender" | "senderFrame">,
  getMainWindow: () => BrowserWindow | null,
  allowedEntry: AllowedRendererEntry,
): void {
  if (!isTrustedIpcEvent(event, getMainWindow, allowedEntry)) {
    throw new BowerError("IPC_ERROR", "Untrusted IPC sender window or frame");
  }
}
