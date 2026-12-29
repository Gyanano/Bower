import { describe, expect, it } from "vitest";
import {
  BOWER_OFFICIAL_TOOLS_URL,
  BOWER_SANDBOX_ORIGIN,
  BOWER_WEB_PARTITION,
  buildOfficialToolsUrl,
  classifyOfficialNavigation,
  getOfficialCopy,
  isAllowedOfficialClipboardWrite,
  isAllowedOfficialExternalUrl,
  isAllowedOfficialInPageUrl,
  isAllowedOfficialMainUrl,
  isAllowedOfficialSandboxUrl,
  isKebabCaseSlug,
  OFFICIAL_UPGRADE_NOTICE,
  resolveOfficialViewVisibility,
} from "../index.js";

describe("Scheme C official view URL whitelist", () => {
  it("pins the isolated partition name and upgrade notice", () => {
    expect(BOWER_WEB_PARTITION).toBe("persist:bower-web");
    expect(OFFICIAL_UPGRADE_NOTICE).toBe("升级后，特效调参与复制需联网，本地 Vault 仍可离线使用");
  });

  it("allows only the fixed production /tools route plus explicit auth routes on the main frame", () => {
    expect(isAllowedOfficialMainUrl(`${BOWER_OFFICIAL_TOOLS_URL}?embed=1&lang=zh`)).toBe(true);
    expect(
      isAllowedOfficialMainUrl(
        "https://bower.gyanano.com/tools?embed=1&lang=ja&category=card&style=soft-glass&slug=magnetic#magnetic",
      ),
    ).toBe(true);
    expect(
      isAllowedOfficialMainUrl("https://bower.gyanano.com/auth/callback?code=abc&state=xyz"),
    ).toBe(true);
    expect(isAllowedOfficialMainUrl("https://bower.gyanano.com/login?next=%2Ftools")).toBe(true);
    expect(
      isAllowedOfficialMainUrl(
        "https://bower.gyanano.com/auth/callback?redirect_to=%2Ftools%3Fembed%3D1",
      ),
    ).toBe(true);
    expect(
      isAllowedOfficialMainUrl(
        "https://bower.gyanano.com/auth/callback?redirect_to=javascript%3Aalert(1)",
      ),
    ).toBe(false);
    expect(
      isAllowedOfficialMainUrl(
        "https://bower.gyanano.com/auth/callback?next=https%3A%2F%2Fevil.example",
      ),
    ).toBe(false);
    expect(isAllowedOfficialMainUrl("https://bower.gyanano.com/auth/anything")).toBe(false);
    expect(isAllowedOfficialMainUrl("https://bower.gyanano.com/auth/callback/extra")).toBe(false);
    expect(isAllowedOfficialMainUrl("https://bower.gyanano.com/auth/../pricing")).toBe(false);

    // Scheme, host, path, port, credentials, unknown query keys and invalid slugs are rejected.
    for (const blocked of [
      "http://bower.gyanano.com/tools?embed=1",
      "https://evil.example.com/tools?embed=1",
      "https://bower.gyanano.com.evil.example/tools",
      "https://bower.gyanano.com/",
      "https://bower.gyanano.com/tools/extra",
      "https://bower.gyanano.com/tools?embed=1&utm_source=x",
      "https://bower.gyanano.com/tools?embed=2",
      "https://bower.gyanano.com/tools?embed=1&lang=fr",
      "https://bower.gyanano.com/tools?embed=1&style=Bad_Style",
      "https://bower.gyanano.com/tools?embed=1#BadHash",
      "https://user:pass@bower.gyanano.com/tools?embed=1",
      "https://bower.gyanano.com:8443/tools?embed=1",
      `https://bower.gyanano.com/tools?embed=1&params=${"x".repeat(5000)}`,
      "javascript:alert(1)",
      "",
    ]) {
      expect(isAllowedOfficialMainUrl(blocked), blocked).toBe(false);
    }
  });

  it("allows only exact sandbox /e/<kebab-slug> subframes (with optional nonce hash)", () => {
    expect(isAllowedOfficialSandboxUrl(`${BOWER_SANDBOX_ORIGIN}/e/magnetic`)).toBe(true);
    expect(isAllowedOfficialSandboxUrl(`${BOWER_SANDBOX_ORIGIN}/e/undo-seam`)).toBe(true);
    expect(
      isAllowedOfficialSandboxUrl(
        `${BOWER_SANDBOX_ORIGIN}/e/magnetic#n=ebbf259554beb27ed679161c31e5be8f`,
      ),
    ).toBe(true);
    for (const blocked of [
      "http://bower-sandbox.vercel.app/e/magnetic",
      "https://bower-sandbox.vercel.app/e/Magnetic",
      "https://bower-sandbox.vercel.app/e/",
      "https://bower-sandbox.vercel.app/e/../../etc/passwd",
      "https://bower-sandbox.vercel.app/e/magnetic/extra",
      "https://bower-sandbox.vercel.app/e/magnetic?x=1",
      "https://bower-sandbox.vercel.app/e/magnetic#n=not-hex",
      "https://bower-sandbox.vercel.app/e/magnetic#other",
      "https://bower-sandbox.vercel.app/other/magnetic",
      "https://bower-sandbox.vercel.app.evil.example/e/magnetic",
    ]) {
      expect(isAllowedOfficialSandboxUrl(blocked), blocked).toBe(false);
    }
  });

  it("limits same-document navigation to hash and controlled query changes", () => {
    const base = "https://bower.gyanano.com/tools?embed=1&lang=zh";
    expect(isAllowedOfficialInPageUrl(base, `${base}#magnetic`)).toBe(true);
    expect(isAllowedOfficialInPageUrl(base, `${base}&category=card`)).toBe(true);
    expect(isAllowedOfficialInPageUrl(`${base}#magnetic`, `${base}#loupe`)).toBe(true);
    expect(isAllowedOfficialInPageUrl(base, "https://bower.gyanano.com/other?embed=1")).toBe(false);
    expect(isAllowedOfficialInPageUrl(base, `${base}&unexpected=1`)).toBe(false);
    expect(isAllowedOfficialInPageUrl(base, `${base}#not_valid`)).toBe(false);
    expect(isAllowedOfficialInPageUrl(base, "https://evil.example.com/tools?embed=1")).toBe(false);
  });

  it("keeps a fixed HTTPS external allowlist", () => {
    expect(isAllowedOfficialExternalUrl("https://bower.gyanano.com/pricing")).toBe(true);
    expect(isAllowedOfficialExternalUrl("https://bower.gyanano.com/terms")).toBe(true);
    expect(isAllowedOfficialExternalUrl("https://bower.gyanano.com/privacy?x=1")).toBe(false);
    expect(isAllowedOfficialExternalUrl("https://bower.gyanano.com/pricing#top")).toBe(false);
    expect(isAllowedOfficialExternalUrl("https://evil.example.com/pricing")).toBe(false);
    expect(isAllowedOfficialExternalUrl("http://bower.gyanano.com/pricing")).toBe(false);
  });

  it("builds the embedded production URL with only kebab-case filters", () => {
    expect(buildOfficialToolsUrl("zh")).toBe("https://bower.gyanano.com/tools?embed=1&lang=zh");
    expect(
      buildOfficialToolsUrl("ja", { category: "card", style: "soft-glass", slug: "magnetic" }),
    ).toBe(
      "https://bower.gyanano.com/tools?embed=1&lang=ja&category=card&style=soft-glass#magnetic",
    );
    expect(buildOfficialToolsUrl("en", { style: "Not_Valid", slug: "Bad Slug" })).toBe(
      "https://bower.gyanano.com/tools?embed=1&lang=en",
    );
    expect(isKebabCaseSlug("undo-seam")).toBe(true);
    expect(isKebabCaseSlug("Undo-Seam")).toBe(false);
    expect(isKebabCaseSlug("-leading")).toBe(false);
  });

  it("classifies navigation events consistently", () => {
    expect(
      classifyOfficialNavigation({
        event: "will-frame-navigate",
        url: `${BOWER_SANDBOX_ORIGIN}/e/magnetic`,
        isMainFrame: false,
      }),
    ).toMatchObject({ allowed: true, kind: "subframe" });
    expect(
      classifyOfficialNavigation({
        event: "will-frame-navigate",
        url: "https://evil.example.com/frame",
        isMainFrame: false,
      }),
    ).toMatchObject({ allowed: false, kind: "blocked" });
    expect(
      classifyOfficialNavigation({
        event: "will-navigate",
        url: "https://bower.gyanano.com/pricing",
        isMainFrame: true,
      }),
    ).toMatchObject({ allowed: false, kind: "external" });
    expect(
      classifyOfficialNavigation({
        event: "did-navigate-in-page",
        previousUrl: "https://bower.gyanano.com/tools?embed=1&lang=zh",
        url: "https://bower.gyanano.com/tools?embed=1&lang=zh#loupe",
      }),
    ).toMatchObject({ allowed: true, kind: "in-page" });
  });
});

describe("official view visibility invariant", () => {
  const base = {
    isOfficialEffectsRoute: true,
    openHostOverlayCount: 0,
    currentNavReady: true,
    containerRect: { width: 640, height: 480 },
  };
  it("is true only when route, overlay count, nav readiness and rect are all valid", () => {
    expect(resolveOfficialViewVisibility(base)).toBe(true);
    expect(resolveOfficialViewVisibility({ ...base, isOfficialEffectsRoute: false })).toBe(false);
    expect(resolveOfficialViewVisibility({ ...base, openHostOverlayCount: 1 })).toBe(false);
    expect(resolveOfficialViewVisibility({ ...base, currentNavReady: false })).toBe(false);
    expect(
      resolveOfficialViewVisibility({ ...base, containerRect: { width: 0, height: 480 } }),
    ).toBe(false);
    expect(
      resolveOfficialViewVisibility({ ...base, containerRect: { width: 640, height: 0 } }),
    ).toBe(false);
    expect(resolveOfficialViewVisibility({ ...base, containerRect: null })).toBe(false);
  });
});

describe("official clipboard write guard", () => {
  const allowed = {
    isOfficialMainFrameOrigin: true,
    isTopFrame: true,
    isVisible: true,
    isFocused: true,
    hasActiveUserGesture: true,
    isPermissionAllowed: true,
  };
  it("allows only trusted visible focused main-frame active-gesture writes", () => {
    expect(isAllowedOfficialClipboardWrite(allowed)).toBe(true);
    for (const key of Object.keys(allowed) as Array<keyof typeof allowed>) {
      expect(isAllowedOfficialClipboardWrite({ ...allowed, [key]: false }), key).toBe(false);
    }
  });
});

describe("official offline and recovery copy", () => {
  it("ships the frozen Chinese strings and complete en/ja variants", () => {
    const zh = getOfficialCopy("zh");
    expect(zh.offlinePreview).toBe("离线预览 · 仅可查看已缓存的封面和视频");
    expect(zh.unavailableWithCache).toBe("特效库暂时无法连接，正在显示上次缓存");
    expect(zh.firstRunNoCache).toBe("首次浏览需要联网");
    expect(zh.retry).toBe("重试");
    expect(zh.openLocalVault).toBe("打开本地 Vault");
    expect(zh.reconnected).toBe("已联网");
    expect(zh.backToOnlinePreview).toBe("回到在线预览");
    expect(zh.logoutBoth).toBe("同时退出内嵌工坊");
    expect(zh.logoutDesktopOnly).toBe("仅退出桌面账号");
    expect(zh.upgradeNotice).toBe("升级后，特效调参与复制需联网，本地 Vault 仍可离线使用");

    for (const locale of ["en", "ja"] as const) {
      const copy = getOfficialCopy(locale);
      for (const value of [
        copy.upgradeNotice,
        copy.offlinePreview,
        copy.unavailableWithCache,
        copy.firstRunNoCache,
        copy.retry,
        copy.openLocalVault,
        copy.reconnected,
        copy.backToOnlinePreview,
        copy.logoutConfirmTitle,
        copy.logoutBoth,
        copy.logoutDesktopOnly,
      ]) {
        expect(value.length).toBeGreaterThan(0);
      }
    }
  });
});
