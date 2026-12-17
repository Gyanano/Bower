import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  constantTimeEqualText,
  isLoopbackRemoteAddress,
  OAuthFlowError,
  OAuthLoopbackManager,
  openExternalAuthUrl,
  parseProtocolCallbackUrl,
  resolveAllowedAuthExternalUrl,
  resolveConfiguredSupabaseOrigin,
} from "../auth-oauth.js";

interface RawHttpResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function httpRequest(url: string, method = "GET"): Promise<RawHttpResponse> {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        body += chunk;
      });
      response.on("end", () => {
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body });
      });
    });
    request.on("error", reject);
    request.end();
  });
}

const managers: OAuthLoopbackManager[] = [];

function createManager(timeoutMs = 5000): OAuthLoopbackManager {
  const manager = new OAuthLoopbackManager({ timeoutMs });
  managers.push(manager);
  return manager;
}

afterEach(() => {
  for (const manager of managers.splice(0)) {
    manager.dispose();
  }
});

describe("Stage 5A OAuth loopback & protocol helpers", () => {
  it("binds only ephemeral 127.0.0.1, rejects CSRF nonce/path/method without killing the active flow, then resolves code and closes the port", async () => {
    const manager = createManager();
    const { redirectUrl } = await manager.startOAuthFlow();
    const parsed = new URL(redirectUrl);
    expect(parsed.protocol).toBe("http:");
    expect(parsed.hostname).toBe("127.0.0.1");
    expect(Number(parsed.port)).toBeGreaterThan(0);
    expect(parsed.pathname).toBe("/auth/callback");
    const nonce = parsed.searchParams.get("nonce");
    expect(nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(manager.activeFlowCount).toBe(1);

    const pending = manager.waitForCallback();

    const wrongNonce = await httpRequest(
      `http://127.0.0.1:${parsed.port}/auth/callback?nonce=${"0".repeat(32)}&code=evil`,
    );
    expect(wrongNonce.status).toBe(400);
    expect(manager.activeFlowCount).toBe(1);

    const favicon = await httpRequest(`http://127.0.0.1:${parsed.port}/favicon.ico`);
    expect(favicon.status).toBe(404);
    expect(manager.activeFlowCount).toBe(1);

    const wrongMethod = await httpRequest(redirectUrl, "POST");
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.allow).toBe("GET");
    expect(manager.activeFlowCount).toBe(1);

    const missingCode = await httpRequest(
      `http://127.0.0.1:${parsed.port}/auth/callback?nonce=${nonce}`,
    );
    expect(missingCode.status).toBe(400);
    expect(manager.activeFlowCount).toBe(1);

    const code = "pkce_code_secret_123";
    const ok = await httpRequest(`${redirectUrl}&code=${encodeURIComponent(code)}`);
    expect(ok.status).toBe(200);
    expect(ok.headers["content-security-policy"]).toBe(
      "default-src 'none'; style-src 'unsafe-inline'",
    );
    expect(ok.headers["cache-control"]).toBe("no-store");
    expect(ok.headers["referrer-policy"]).toBe("no-referrer");
    expect(ok.body).not.toContain(code);
    expect(ok.body).not.toContain(nonce ?? "");
    expect(await pending).toEqual({ code });
    expect(manager.activeFlowCount).toBe(0);

    await expect(httpRequest(`${redirectUrl}&code=another`)).rejects.toThrow();
  });

  it("handles OAuth provider error static HTML without leaking query params and rejects oauth_provider_error", async () => {
    const manager = createManager();
    const { redirectUrl } = await manager.startOAuthFlow();
    const parsed = new URL(redirectUrl);
    const nonce = parsed.searchParams.get("nonce") ?? "";
    const pending = manager.waitForCallback();
    const secretDescription = "user_denied_secret_detail";
    const response = await httpRequest(
      `${redirectUrl}&error=access_denied&error_description=${encodeURIComponent(secretDescription)}`,
    );
    expect(response.status).toBe(200);
    expect(response.body).not.toContain("access_denied");
    expect(response.body).not.toContain(secretDescription);
    expect(response.body).not.toContain(nonce);
    await expect(pending).rejects.toMatchObject({ code: "oauth_provider_error" });
    expect(manager.activeFlowCount).toBe(0);
  });

  it("auto-closes the loopback server and rejects oauth_timeout", async () => {
    const manager = createManager(80);
    const { redirectUrl } = await manager.startOAuthFlow();
    const pending = manager.waitForCallback();
    await expect(pending).rejects.toMatchObject({ code: "oauth_timeout" });
    expect(manager.activeFlowCount).toBe(0);
    await expect(httpRequest(`${redirectUrl}&code=late`)).rejects.toThrow();
  });

  it("cancels active flow and enforces single-active-flow when a new OAuth starts", async () => {
    const manager = createManager();
    const first = await manager.startOAuthFlow();
    const firstPending = manager.waitForCallback();
    manager.cancelOAuth();
    await expect(firstPending).rejects.toMatchObject({ code: "oauth_cancelled" });
    expect(manager.activeFlowCount).toBe(0);
    await expect(httpRequest(`${first.redirectUrl}&code=late`)).rejects.toThrow();

    const second = await manager.startOAuthFlow();
    const secondPending = manager.waitForCallback();
    const third = await manager.startOAuthFlow();
    await expect(secondPending).rejects.toMatchObject({ code: "oauth_cancelled" });
    const thirdPending = manager.waitForCallback();
    const ok = await httpRequest(`${third.redirectUrl}&code=third_code`);
    expect(ok.status).toBe(200);
    expect(await thirdPending).toEqual({ code: "third_code" });
    expect(second.redirectUrl).not.toBe(third.redirectUrl);
  });

  it("verifies bower://auth/callback URL parsing, nonce matching, missing-nonce active-flow fallback and rejects invalid hosts", async () => {
    const valid = parseProtocolCallbackUrl(
      "bower://auth/callback?nonce=abc&code=my_code&error_description=desc",
    );
    expect(valid).toEqual({
      hasNonce: true,
      nonce: "abc",
      code: "my_code",
      error: null,
      errorDescription: "desc",
    });
    expect(parseProtocolCallbackUrl("https://auth/callback?code=x")).toBeNull();
    expect(parseProtocolCallbackUrl("bower://evil/callback?code=x")).toBeNull();
    expect(parseProtocolCallbackUrl("bower://auth/other?code=x")).toBeNull();
    expect(parseProtocolCallbackUrl("bower://user@auth/callback?code=x")).toBeNull();
    expect(parseProtocolCallbackUrl("bower://auth:9999/callback?code=x")).toBeNull();
    expect(
      parseProtocolCallbackUrl('  "bower://auth/callback?nonce=n1&code=quoted_code"  '),
    ).toEqual({
      hasNonce: true,
      nonce: "n1",
      code: "quoted_code",
      error: null,
      errorDescription: null,
    });
    expect(
      parseProtocolCallbackUrl("  'bower://auth/callback?code=single_quoted'  "),
    ).toMatchObject({ code: "single_quoted" });

    const manager = createManager();
    expect(manager.handleProtocolCallbackUrl("bower://auth/callback?code=no_flow")).toBe(false);

    const { redirectUrl } = await manager.startOAuthFlow();
    const nonce = new URL(redirectUrl).searchParams.get("nonce") ?? "";
    const pending = manager.waitForCallback();
    expect(manager.handleProtocolCallbackUrl("bower://auth/callback?nonce=wrong&code=x")).toBe(
      false,
    );
    expect(manager.handleProtocolCallbackUrl("bower://evil/callback?nonce=x&code=x")).toBe(false);
    expect(manager.activeFlowCount).toBe(1);
    expect(
      manager.handleProtocolCallbackUrl(`bower://auth/callback?nonce=${nonce}&code=protocol_code`),
    ).toBe(true);
    expect(await pending).toEqual({ code: "protocol_code" });
    expect(manager.activeFlowCount).toBe(0);

    const fallback = await manager.startOAuthFlow();
    const fallbackPending = manager.waitForCallback();
    expect(new URL(fallback.redirectUrl).hostname).toBe("127.0.0.1");
    expect(manager.handleProtocolCallbackUrl("bower://auth/callback?code=fallback_code")).toBe(
      true,
    );
    expect(await fallbackPending).toEqual({ code: "fallback_code" });
  });

  it("consumes completed fallback callbacks once so authorization codes and rejections cannot replay", async () => {
    const manager = createManager();
    const { redirectUrl } = await manager.startOAuthFlow();
    const nonce = new URL(redirectUrl).searchParams.get("nonce") ?? "";
    expect(
      manager.handleProtocolCallbackUrl(`bower://auth/callback?nonce=${nonce}&code=one_shot_code`),
    ).toBe(true);
    await expect(manager.waitForCallback()).resolves.toEqual({ code: "one_shot_code" });
    await expect(manager.waitForCallback()).rejects.toMatchObject({
      code: "oauth_no_active_flow",
    });

    const cancelled = await manager.startOAuthFlow();
    const pending = manager.waitForCallback();
    manager.cancelOAuth();
    await expect(pending).rejects.toMatchObject({ code: "oauth_cancelled" });
    await expect(manager.waitForCallback()).rejects.toMatchObject({
      code: "oauth_no_active_flow",
    });
    expect(cancelled.redirectUrl).toContain("nonce=");
  });

  it("uses constant-time text equality and loopback address checks", () => {
    expect(constantTimeEqualText("abcd", "abcd")).toBe(true);
    expect(constantTimeEqualText("abcd", "abce")).toBe(false);
    expect(constantTimeEqualText("abcd", "abc")).toBe(false);
    expect(isLoopbackRemoteAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackRemoteAddress("::1")).toBe(true);
    expect(isLoopbackRemoteAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackRemoteAddress("192.168.1.5")).toBe(false);
    expect(isLoopbackRemoteAddress(undefined)).toBe(false);
  });

  it("allows external auth URLs only for HTTPS on the configured Supabase origin", async () => {
    const configuredOrigin = resolveConfiguredSupabaseOrigin(
      "https://bdadzkihfhhcbtfdibkw.supabase.co/rest/v1",
    );
    expect(configuredOrigin).toBe("https://bdadzkihfhhcbtfdibkw.supabase.co");
    expect(resolveConfiguredSupabaseOrigin("http://bdadzkihfhhcbtfdibkw.supabase.co")).toBeNull();
    expect(resolveConfiguredSupabaseOrigin("")).toBeNull();

    const openExternal = vi.fn(async () => undefined);
    const allowedUrl =
      "https://bdadzkihfhhcbtfdibkw.supabase.co/auth/v1/authorize?provider=github&redirect_to=http%3A%2F%2F127.0.0.1%3A1234%2Fauth%2Fcallback";
    await openExternalAuthUrl(allowedUrl, configuredOrigin ?? "", openExternal);
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(openExternal).toHaveBeenCalledWith(allowedUrl);

    const blockedUrls = [
      "http://bdadzkihfhhcbtfdibkw.supabase.co/auth/v1/authorize",
      "https://evil.example.com/auth/v1/authorize",
      "https://bdadzkihfhhcbtfdibkw.supabase.co.evil.example/auth",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "https://user:pass@bdadzkihfhhcbtfdibkw.supabase.co/auth",
    ];
    for (const url of blockedUrls) {
      expect(() => resolveAllowedAuthExternalUrl(url, configuredOrigin ?? "")).toThrow(
        OAuthFlowError,
      );
    }
    await expect(
      openExternalAuthUrl(blockedUrls[1] ?? "", configuredOrigin ?? "", openExternal),
    ).rejects.toMatchObject({ code: "oauth_external_url_blocked" });
    expect(openExternal).toHaveBeenCalledTimes(1);
  });
});
