import { describe, expect, it } from "vitest";
import { CAPTURE_FAILURE_MESSAGE, CaptureEngine, validateContentSender } from "../lib/capture.js";
import { bytesToBase64, concatBytes } from "../lib/protocol.js";
import { createMockChrome } from "./helpers/mock-chrome.js";

const VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

describe("3-level safe image capture waterfall, DNR rule isolation, sender guard, and size/magic checks", () => {
  it("blocks L3b until startup cleanupStaleSessionRules completes", async () => {
    let releaseCleanup!: () => void;
    const cleanupGate = new Promise<void>((resolve) => {
      releaseCleanup = resolve;
    });
    const events: string[] = [];

    const { chromeApi, state } = createMockChrome({
      initialSessionRules: [{ id: 9001 }, { id: 9002 }],
      onUpdateSessionRules: async (change) => {
        if (change.removeRuleIds?.includes(9001)) {
          events.push("cleanup:start");
          await cleanupGate;
          events.push("cleanup:done");
        } else if (change.addRules) {
          events.push("l3b:addRule");
        }
      },
    });

    const engine = new CaptureEngine({
      chromeApi,
      fetchImpl: async () => {
        events.push("l3b:fetch");
        return new Response(VALID_PNG, { status: 200 });
      },
    });
    const initPromise = engine.init();

    const capturePromise = engine.captureImage({
      tabId: 1,
      frameId: 0,
      imageUrl: "https://cdn.example.com/photo.png",
      pageUrl: "https://example.com/gallery",
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(events).toEqual(["cleanup:start"]);

    releaseCleanup();
    await initPromise;
    const result = await capturePromise;

    expect(result.bytes).toEqual(VALID_PNG);
    expect(events).toEqual(["cleanup:start", "cleanup:done", "l3b:addRule", "l3b:fetch"]);
    expect(state.sessionRules).toEqual([]);
  });

  it("isolates concurrent different URLs and strictly serializes identical URL L3b rules across pages", async () => {
    const timeline: string[] = [];
    const { chromeApi, state } = createMockChrome({
      onUpdateSessionRules: async (change) => {
        if (change.addRules) {
          for (const rule of change.addRules) {
            const headers = (rule.action as { requestHeaders: Array<{ value: string }> }).requestHeaders;
            timeline.push(`add:${rule.id}:${headers[0]?.value}`);
          }
        }
        if (change.removeRuleIds) {
          for (const id of change.removeRuleIds) {
            timeline.push(`remove:${id}`);
          }
        }
      },
    });

    let activeSameUrlCount = 0;
    let maxSameUrlOverlap = 0;
    const sharedUrl = "https://cdn.example.com/shared.png";
    const otherUrl = "https://cdn.example.com/other.png";

    const engine = new CaptureEngine({
      chromeApi,
      executeScriptImpl: async () => [{ result: { ok: false, error: "CORS" } }],
      fetchImpl: async (url) => {
        const target = String(url);
        if (target === sharedUrl) {
          activeSameUrlCount += 1;
          maxSameUrlOverlap = Math.max(maxSameUrlOverlap, activeSameUrlCount);
          timeline.push("fetch:shared:start");
          await new Promise((r) => setTimeout(r, 25));
          timeline.push("fetch:shared:end");
          activeSameUrlCount -= 1;
        } else {
          timeline.push("fetch:other");
        }
        return new Response(VALID_PNG, { status: 200 });
      },
    });
    await engine.init();

    const [r1, r2, r3] = await Promise.all([
      engine.captureImage({
        tabId: 1,
        frameId: 0,
        imageUrl: sharedUrl,
        pageUrl: "https://site-a.example/item/1",
      }),
      engine.captureImage({
        tabId: 2,
        frameId: 0,
        imageUrl: sharedUrl,
        pageUrl: "https://site-b.example/item/2",
      }),
      engine.captureImage({
        tabId: 3,
        frameId: 0,
        imageUrl: otherUrl,
        pageUrl: "https://site-c.example/item/3",
      }),
    ]);

    expect(r1.sourceImageUrl).toBe(sharedUrl);
    expect(r2.sourceImageUrl).toBe(sharedUrl);
    expect(r3.sourceImageUrl).toBe(otherUrl);
    expect(maxSameUrlOverlap).toBe(1);
    expect(state.sessionRules).toEqual([]);

    // Verify exact regexFilter, case sensitivity, initiatorDomains, resourceTypes, and origin-only Referer
    const addedRules = state.ruleHistory.filter((h) => h.op === "add").flatMap((h) => h.rules ?? []);
    expect(addedRules.length).toBe(3);
    for (const rule of addedRules as Array<Record<string, unknown>>) {
      const cond = rule.condition as Record<string, unknown>;
      expect(cond.isUrlFilterCaseSensitive).toBe(true);
      expect(cond.initiatorDomains).toEqual(["test-ext-id-bower"]);
      expect(cond.resourceTypes).toEqual(["xmlhttprequest", "other"]);
      expect(String(cond.regexFilter)).toMatch(/^\^https:\/\/cdn\\\.example\\\.com\//);
      const reqHeaders = (rule.action as { requestHeaders: Array<{ header: string; value: string }> })
        .requestHeaders;
      expect(reqHeaders[0]?.header).toBe("referer");
      expect(reqHeaders[0]?.value).toMatch(/^https:\/\/site-[abc]\.example\/$/);
    }

    // Confirm first shared rule was removed before second shared rule was added
    const firstSharedRemove = timeline.indexOf("remove:10001");
    const secondSharedAdd = timeline.findIndex((e) => e.startsWith("add:10003"));
    expect(firstSharedRemove).toBeGreaterThan(-1);
    expect(secondSharedAdd).toBeGreaterThan(firstSharedRemove);
  });

  it("refuses 302 redirects in L3a and L3b and removes DNR rules cleanly", async () => {
    const { chromeApi, state } = createMockChrome({
      executeScriptImpl: async () => [{ result: { ok: false, code: "REDIRECT_BLOCKED", error: "302" } }],
    });
    const engine = new CaptureEngine({
      chromeApi,
      fetchImpl: async () => new Response(null, { status: 302, headers: { Location: "http://127.0.0.1/x" } }),
    });
    await engine.init();

    // L3a redirect must NOT fall through to L3b
    await expect(
      engine.captureImage({
        tabId: 1,
        frameId: 0,
        imageUrl: "https://example.com/redir.png",
        pageUrl: "https://example.com/",
      }),
    ).rejects.toMatchObject({ code: "CAPTURE_FAILED", message: CAPTURE_FAILURE_MESSAGE });

    // L3b direct 302 refusal without tabId still cleans up rule
    await expect(
      engine.captureImage({
        tabId: undefined,
        frameId: 0,
        imageUrl: "https://example.com/redir2.png",
        pageUrl: "https://example.com/",
      }),
    ).rejects.toMatchObject({ code: "CAPTURE_FAILED", message: CAPTURE_FAILURE_MESSAGE });
    expect(state.sessionRules).toEqual([]);
  });

  it("rejects forged MessageSender and private/loopback/file/chrome URLs", () => {
    const runtimeId = "test-ext-id-bower";
    const validSender = {
      id: runtimeId,
      tab: { id: 5 },
      frameId: 0,
      url: "https://example.com/gallery",
    };
    const validMsg = {
      type: "bower:clip-image",
      trigger: "overlay-button",
      userAction: true,
      imgBound: true,
      imageUrl: "https://cdn.example.com/pic.png",
    };

    expect(() => validateContentSender(validSender, validMsg, runtimeId)).not.toThrow();

    // Wrong extension id
    expect(() =>
      validateContentSender({ ...validSender, id: "evil-ext" }, validMsg, runtimeId),
    ).toThrow();
    // Missing tabId / frameId
    expect(() =>
      validateContentSender({ ...validSender, tab: undefined }, validMsg, runtimeId),
    ).toThrow();
    expect(() =>
      validateContentSender({ ...validSender, frameId: undefined }, validMsg, runtimeId),
    ).toThrow();
    // file: / chrome: sender.url
    expect(() =>
      validateContentSender({ ...validSender, url: "file:///C:/a.html" }, validMsg, runtimeId),
    ).toThrow();
    expect(() =>
      validateContentSender({ ...validSender, url: "chrome://extensions" }, validMsg, runtimeId),
    ).toThrow();
    // Missing explicit userAction binding
    expect(() =>
      validateContentSender(validSender, { ...validMsg, userAction: false }, runtimeId),
    ).toThrow();
    expect(() =>
      validateContentSender(validSender, { ...validMsg, imgBound: false }, runtimeId),
    ).toThrow();

    // Blocked image URLs
    const blockedUrls = [
      "http://127.0.0.1:39482/secret",
      "http://localhost:3000/a.png",
      "http://169.254.169.254/latest/meta-data",
      "http://10.0.0.5/intranet.png",
      "http://192.168.1.10/lan.png",
      "http://172.16.5.4/corp.png",
      "http://[::1]/loopback.png",
      "http://[::ffff:127.0.0.1]/mapped.png",
      "file:///etc/passwd",
      "chrome://settings/logo.png",
      "javascript:alert(1)",
      "blob:http://127.0.0.1:8000/secret",
    ];
    for (const badUrl of blockedUrls) {
      expect(() =>
        validateContentSender(validSender, { ...validMsg, imageUrl: badUrl }, runtimeId),
      ).toThrow();
    }
  });

  it("handles data:/blob: omitting sourceImageUrl, enforces chunked 25 MiB limit, and blocks bad magic bytes & double clicks", async () => {
    const bigChunk = new Uint8Array(64);
    bigChunk.set(VALID_PNG, 0);

    const { chromeApi } = createMockChrome({
      executeScriptImpl: async (injection) => {
        const fnName = (injection.func as { name?: string })?.name;
        if (fnName === "pageInitReadSource") {
          return [
            {
              result: {
                ok: true,
                transferId: "xfer_1",
                chunkCount: 2,
                chunkBytes: 32,
                totalBytes: 64,
                firstChunkBase64: bytesToBase64(bigChunk.subarray(0, 32)),
              },
            },
          ];
        }
        if (fnName === "pageReadChunk") {
          return [{ result: { ok: true, base64: bytesToBase64(bigChunk.subarray(32, 64)) } }];
        }
        return [{ result: true }];
      },
    });

    const engine = new CaptureEngine({ chromeApi });
    await engine.init();

    // L1 data: URL omits sourceImageUrl
    const dataUrl = `data:image/png;base64,${bytesToBase64(VALID_PNG)}`;
    const resData = await engine.captureImage({
      tabId: 1,
      frameId: 0,
      imageUrl: dataUrl,
      pageUrl: "https://example.com/a",
    });
    expect(resData.sourceImageUrl).toBeUndefined();
    expect(resData.sourcePageUrl).toBe("https://example.com/a");

    // L2 blob: chunked transfer reassembles and omits sourceImageUrl
    const resBlob = await engine.captureImage({
      tabId: 1,
      frameId: 0,
      imageUrl: "blob:https://example.com/1234-5678",
      pageUrl: "https://example.com/b",
    });
    expect(resBlob.sourceImageUrl).toBeUndefined();
    expect(resBlob.bytes).toEqual(bigChunk);

    // Exact 25 MiB boundary accepted, 25 MiB + 1 rejected
    const max25 = new Uint8Array(25 * 1024 * 1024);
    max25.set(VALID_PNG, 0);
    const engineHttp = new CaptureEngine({
      chromeApi: createMockChrome().chromeApi,
      fetchImpl: async (url) => {
        if (String(url).includes("over")) {
          return new Response(concatBytes(max25, new Uint8Array([1])), { status: 200 });
        }
        if (String(url).includes("html")) {
          return new Response(new TextEncoder().encode("<html>not image</html>"), { status: 200 });
        }
        return new Response(max25, { status: 200 });
      },
    });
    await engineHttp.init();

    const ok25 = await engineHttp.captureImage({
      tabId: 1,
      frameId: 0,
      imageUrl: "https://cdn.example.com/exact25.png",
      pageUrl: "https://example.com/",
    });
    expect(ok25.bytes.byteLength).toBe(25 * 1024 * 1024);

    await expect(
      engineHttp.captureImage({
        tabId: 1,
        frameId: 0,
        imageUrl: "https://cdn.example.com/over25.png",
        pageUrl: "https://example.com/",
      }),
    ).rejects.toMatchObject({ code: "CAPTURE_FAILED" });

    // Magic-byte rejection on HTML disguised as PNG
    await expect(
      engineHttp.captureImage({
        tabId: 1,
        frameId: 0,
        imageUrl: "https://cdn.example.com/html.png",
        pageUrl: "https://example.com/",
      }),
    ).rejects.toMatchObject({ code: "CAPTURE_FAILED", message: CAPTURE_FAILURE_MESSAGE });

    // In-flight deduplication prevents double-click concurrent downloads
    let releaseSlow!: () => void;
    const slowEngine = new CaptureEngine({
      chromeApi: createMockChrome().chromeApi,
      fetchImpl: () =>
        new Promise((resolve) => {
          releaseSlow = () => resolve(new Response(VALID_PNG, { status: 200 }));
        }),
    });
    await slowEngine.init();
    const firstClick = slowEngine.captureImage({
      tabId: 9,
      frameId: 0,
      imageUrl: "https://cdn.example.com/slow.png",
      pageUrl: "https://example.com/",
    });
    await new Promise((r) => setTimeout(r, 15));
    await expect(
      slowEngine.captureImage({
        tabId: 9,
        frameId: 0,
        imageUrl: "https://cdn.example.com/slow.png",
        pageUrl: "https://example.com/",
      }),
    ).rejects.toMatchObject({ code: "CAPTURE_IN_FLIGHT" });
    releaseSlow();
    await firstClick;
  });

  it("retries DNR cleanup after a transient startup failure", async () => {
    let failCleanup = true;
    const { chromeApi, state } = createMockChrome({
      initialSessionRules: [{ id: 9001 }],
      onUpdateSessionRules: (change) => {
        if (failCleanup && change.removeRuleIds?.includes(9001)) {
          failCleanup = false;
          throw new Error("DNR cleanup unavailable");
        }
      },
    });
    const engine = new CaptureEngine({ chromeApi });
    await expect(engine.init()).rejects.toThrow("DNR cleanup unavailable");
    await expect(engine.init()).resolves.toBe(1);
    expect(state.sessionRules).toEqual([]);
  });

  it("bounds MAIN-world script waits and rejects oversized transfers before decoding", async () => {
    const hangingEngine = new CaptureEngine({
      chromeApi: createMockChrome({
        executeScriptImpl: async (injection) => {
          const fnName = (injection.func as { name?: string })?.name;
          if (fnName === "pageInitReadSource") {
            return new Promise(() => undefined);
          }
          return [{ result: true }];
        },
      }).chromeApi,
      fetchTimeoutMs: 20,
    });
    await hangingEngine.init();
    await expect(
      hangingEngine.readViaMainWorld({
        tabId: 1,
        frameId: 0,
        mode: "http",
        imageUrl: "https://cdn.example.com/hang.png",
      }),
    ).rejects.toMatchObject({ code: "CAPTURE_FAILED" });

    const oversized = bytesToBase64(concatBytes(VALID_PNG, new Uint8Array(200)));
    const oversizedEngine = new CaptureEngine({
      chromeApi: createMockChrome({
        executeScriptImpl: async (injection) => {
          const fnName = (injection.func as { name?: string })?.name;
          if (fnName === "pageInitReadSource") {
            return [{ result: { ok: true, base64: oversized } }];
          }
          return [{ result: true }];
        },
      }).chromeApi,
      maxClipBytes: 64,
    });
    await oversizedEngine.init();
    await expect(
      oversizedEngine.readViaMainWorld({
        tabId: 1,
        frameId: 0,
        mode: "blob",
        imageUrl: "blob:https://example.com/oversized",
      }),
    ).rejects.toMatchObject({ code: "FILE_TOO_LARGE" });

    const originalFetch = globalThis.fetch;
    try {
      const executingChrome = createMockChrome({
        executeScriptImpl: async (injection) => {
          const fn = injection.func as (...args: unknown[]) => Promise<unknown>;
          const args = injection.args as unknown[];
          return [{ result: await fn(...args) }];
        },
      }).chromeApi;
      globalThis.fetch = (async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(80));
              controller.enqueue(new Uint8Array(80));
              controller.close();
            },
          }),
          { status: 200 },
        )) as typeof fetch;
      const boundedEngine = new CaptureEngine({
        chromeApi: executingChrome,
        maxClipBytes: 64,
        fetchTimeoutMs: 500,
      });
      await boundedEngine.init();
      await expect(
        boundedEngine.readViaMainWorld({
          tabId: 1,
          frameId: 0,
          mode: "http",
          imageUrl: "https://cdn.example.com/stream-over-limit.png",
        }),
      ).rejects.toMatchObject({ code: "FILE_TOO_LARGE" });

      globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
        const stream = new ReadableStream({
          start(controller) {
            const abort = () => controller.error(new DOMException("Aborted", "AbortError"));
            if (init?.signal?.aborted) {
              abort();
              return;
            }
            init?.signal?.addEventListener("abort", abort, { once: true });
          },
        });
        return new Response(stream, { status: 200 });
      }) as typeof fetch;
      const timeoutEngine = new CaptureEngine({
        chromeApi: executingChrome,
        fetchTimeoutMs: 30,
      });
      await timeoutEngine.init();
      await expect(
        timeoutEngine.readViaMainWorld({
          tabId: 1,
          frameId: 0,
          mode: "http",
          imageUrl: "https://cdn.example.com/stalled-body.png",
        }),
      ).rejects.toMatchObject({ code: "TIMEOUT" });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
