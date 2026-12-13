import path from "node:path";
import { pathToFileURL } from "node:url";
import { BowerError } from "@bower/shared";
import type { BrowserWindow } from "electron";
import { describe, expect, it } from "vitest";
import {
  assertTrustedIpcEvent,
  isAllowedNavigationUrl,
  isTrustedIpcEvent,
  resolveAllowedRendererEntry,
} from "../security.js";

describe("[B5] Electron navigation & IPC sender security", () => {
  const rendererIndexPath = path.resolve("/app/dist/renderer/index.html");
  const indexUrl = pathToFileURL(rendererIndexPath).href;

  it("pins packaged builds strictly to bundled index.html and ignores VITE_DEV_SERVER_URL", () => {
    const entry = resolveAllowedRendererEntry({
      isPackaged: true,
      devServerUrl: "http://127.0.0.1:5173",
      rendererIndexPath,
    });
    expect(entry.kind).toBe("file");

    expect(isAllowedNavigationUrl(indexUrl, entry)).toBe(true);
    expect(isAllowedNavigationUrl(`${indexUrl}#view=taste`, entry)).toBe(true);
    expect(isAllowedNavigationUrl(`${indexUrl}?from=deeplink`, entry)).toBe(true);

    expect(isAllowedNavigationUrl("http://127.0.0.1:5173", entry)).toBe(false);
    expect(
      isAllowedNavigationUrl(
        pathToFileURL(path.resolve("/app/dist/renderer/other.html")).href,
        entry,
      ),
    ).toBe(false);
    expect(isAllowedNavigationUrl(pathToFileURL(path.resolve("/etc/passwd")).href, entry)).toBe(
      false,
    );
    expect(isAllowedNavigationUrl("https://evil.example.com", entry)).toBe(false);
  });

  it("allows only exact loopback origin in dev mode and rejects wrong host/port", () => {
    const devEntry = resolveAllowedRendererEntry({
      isPackaged: false,
      devServerUrl: "http://127.0.0.1:5173",
      rendererIndexPath,
    });
    expect(devEntry.kind).toBe("dev");

    expect(isAllowedNavigationUrl("http://127.0.0.1:5173/", devEntry)).toBe(true);
    expect(isAllowedNavigationUrl("http://127.0.0.1:5173/index.html?x=1", devEntry)).toBe(true);
    expect(isAllowedNavigationUrl("http://127.0.0.1:5174/", devEntry)).toBe(false);
    expect(isAllowedNavigationUrl("http://localhost:5173/", devEntry)).toBe(false);
    expect(isAllowedNavigationUrl("https://127.0.0.1:5173/", devEntry)).toBe(false);
    expect(isAllowedNavigationUrl(indexUrl, devEntry)).toBe(false);

    // Non-loopback dev URLs must be rejected and never trusted.
    const unsafeDevEntry = resolveAllowedRendererEntry({
      isPackaged: false,
      devServerUrl: "https://evil.example.com",
      rendererIndexPath,
    });
    expect(unsafeDevEntry.kind).toBe("file");
    expect(isAllowedNavigationUrl("https://evil.example.com", unsafeDevEntry)).toBe(false);
  });

  it("enforces main window webContents + mainFrame + allowed URL on IPC invocations", () => {
    const entry = resolveAllowedRendererEntry({
      isPackaged: true,
      rendererIndexPath,
    });

    const mainFrame = { url: `${indexUrl}#/settings` };
    const childIframe = { url: `${indexUrl}#/iframe` };
    const mainWebContents = { mainFrame };
    const otherWebContents = { mainFrame: { url: indexUrl } };

    let destroyed = false;
    const mockMainWindow = {
      webContents: mainWebContents,
      isDestroyed: () => destroyed,
    } as unknown as BrowserWindow;

    expect(
      isTrustedIpcEvent(
        { sender: mainWebContents, senderFrame: mainFrame } as never,
        () => mockMainWindow,
        entry,
      ),
    ).toBe(true);

    // Child iframe on the same origin must be rejected.
    expect(
      isTrustedIpcEvent(
        { sender: mainWebContents, senderFrame: childIframe } as never,
        () => mockMainWindow,
        entry,
      ),
    ).toBe(false);

    // Secondary window webContents must be rejected.
    expect(
      isTrustedIpcEvent(
        { sender: otherWebContents, senderFrame: otherWebContents.mainFrame } as never,
        () => mockMainWindow,
        entry,
      ),
    ).toBe(false);

    // Disallowed senderFrame URL on the real mainFrame must be rejected.
    mainFrame.url = "file:///other.html";
    expect(() =>
      assertTrustedIpcEvent(
        { sender: mainWebContents, senderFrame: mainFrame } as never,
        () => mockMainWindow,
        entry,
      ),
    ).toThrow(BowerError);
    mainFrame.url = `${indexUrl}#/settings`;

    // Destroyed window must be rejected.
    destroyed = true;
    expect(
      isTrustedIpcEvent(
        { sender: mainWebContents, senderFrame: mainFrame } as never,
        () => mockMainWindow,
        entry,
      ),
    ).toBe(false);
  });
});
