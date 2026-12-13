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
  return isAllowedNavigationUrl(event.senderFrame.url, allowedEntry);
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
