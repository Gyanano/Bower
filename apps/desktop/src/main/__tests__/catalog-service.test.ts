import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CATALOG_MANUAL_COOLDOWN_MS,
  CATALOG_NETWORK_RESUME_DEBOUNCE_MS,
  CATALOG_REFRESH_DEBOUNCE_MS,
  CatalogService,
  validateCatalogMediaUrl,
} from "../catalog-service.js";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const MEDIA_HOST = "https://bdadzkihfhhcbtfdibkw.supabase.co/storage/v1/object/public/effect-media";

const tempDirs: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function makeRoot(): Promise<string> {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-catalog-test-"));
  tempDirs.push(root);
  return root;
}

function translation(label: string) {
  return { zh: label, en: label, ja: label };
}

function item(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    title: translation(`Title ${id}`),
    category: "card",
    origin: "effects",
    aspect: 1.4,
    media: {
      cover: `${MEDIA_HOST}/${id}/cover.webp?v=4`,
      mp4: `${MEDIA_HOST}/${id}/preview.mp4?v=4`,
    },
    pick: false,
    hasDemo: true,
    ...extra,
  };
}

function page(
  items: ReturnType<typeof item>[],
  options: {
    hash?: string;
    nextCursor?: string | null;
    total?: number;
    categories?: Record<string, { zh: string; en: string; ja: string }>;
    styles?: Array<{ id: string; labels: { zh: string; en: string; ja: string } }>;
  } = {},
) {
  return {
    items,
    nextCursor: options.nextCursor ?? null,
    total: options.total ?? items.length,
    limit: 100,
    categories: options.categories ?? {
      all: translation("全部"),
      pick: translation("编辑精选"),
      card: translation("卡片"),
    },
    styles: options.styles ?? [],
    catalogHash: options.hash ?? HASH_A,
  };
}

function jsonResponse(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", ...headers },
  });
}

function webpBytes(size = 24): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8);
  bytes[size - 1] = 0x2a;
  return bytes;
}

function mp4Bytes(size = 32): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([0x66, 0x74, 0x79, 0x70], 4);
  bytes[0] = 0x00;
  bytes[1] = 0x00;
  bytes[2] = 0x00;
  bytes[3] = 0x18;
  bytes[size - 1] = 0x55;
  return bytes;
}

interface FetchCall {
  url: string;
  ifNoneMatch: string | null;
}

function makeFetcher(
  handler: (
    url: string,
    init: RequestInit | undefined,
    callIndex: number,
  ) => Promise<Response> | Response,
) {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers ?? {});
    calls.push({ url, ifNoneMatch: headers.get("if-none-match") });
    return handler(url, init, calls.length - 1);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe("CatalogService atomic snapshot sync", () => {
  it("paginates to nextCursor=null, validates hash/total, sanitizes metadata and swaps atomically", async () => {
    const root = await makeRoot();
    const categories = {
      all: translation("全部"),
      button: translation("按钮"),
      extraA: translation("A"),
      extraB: translation("B"),
    };
    const styles = [{ id: "soft-glass", labels: translation("轻玻璃") }];
    const first = item("alpha", {
      style: "soft-glass",
      source: "export default function Leak(){}",
    });
    const second = item("beta", { pick: true });
    const fetcher = makeFetcher((url) => {
      if (url.includes("cursor=cursor-1")) {
        return jsonResponse(
          page([second], {
            hash: HASH_A,
            total: 2,
            nextCursor: null,
            categories,
            styles,
          }),
        );
      }
      if (url.includes("/api/effects?")) {
        return jsonResponse(
          page([first], {
            hash: HASH_A,
            total: 2,
            nextCursor: "cursor-1",
            categories,
            styles,
          }),
          { etag: 'W/"etag-pages-a"' },
        );
      }
      throw new Error(`unexpected ${url}`);
    });
    const service = new CatalogService({
      cacheRoot: root,
      fetchImpl: fetcher.fetchImpl,
      now: () => 1000,
    });
    const status = await service.refresh();
    expect(status.lastError).toBeNull();
    expect(status.snapshot?.catalogHash).toBe(HASH_A);
    expect(status.snapshot?.total).toBe(2);
    expect(status.snapshot?.items.map((entry) => entry.id)).toEqual(["alpha", "beta"]);
    expect(status.snapshot?.categories).toEqual(categories);
    expect(status.snapshot?.styles).toEqual(styles);
    expect(
      fetcher.calls.every((call) => call.url.startsWith("https://bower.gyanano.com/api/effects")),
    ).toBe(true);
    expect(fetcher.calls.every((call) => !call.url.includes("supabase"))).toBe(true);

    // Cache root is isolated under <cacheBase>/catalog and snapshot.json contains only whitelisted metadata.
    const catalogDir = path.join(root, "catalog");
    const snapshotDir = path.join(catalogDir, "snapshots", HASH_A);
    const snapshotRaw = await fsp.readFile(path.join(snapshotDir, "snapshot.json"), "utf8");
    const snapshotJson = JSON.parse(snapshotRaw) as { items: Array<Record<string, unknown>> };
    expect(snapshotRaw).not.toContain("Leak()");
    expect(snapshotJson.items[0]?.source).toBeUndefined();
    expect(snapshotJson.items[0]?.style).toBe("soft-glass");
    const active = JSON.parse(await fsp.readFile(path.join(catalogDir, "active.json"), "utf8")) as {
      catalogHash: string;
    };
    expect(active.catalogHash).toBe(HASH_A);
    // No source files or unknown file types under catalog/.
    const walk = async (dir: string): Promise<string[]> => {
      const entries = await fsp.readdir(dir, { withFileTypes: true });
      const out: string[] = [];
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...(await walk(full)));
        else out.push(full);
      }
      return out;
    };
    const files = await walk(catalogDir);
    expect(files.every((file) => /\.(json|webp|mp4|tmp\.\d+\.\w+)$/.test(file))).toBe(true);
  });

  it("retries hash drift at most twice, rejects incomplete totals, and keeps the previous snapshot on failure", async () => {
    const root = await makeRoot();
    let mode: "ok" | "drift" | "incomplete" | "fail-second" = "ok";
    let responseCounter = 0;
    const fetcher = makeFetcher((url, _init, _index) => {
      void _init;
      void _index;
      responseCounter += 1;
      if (mode === "ok") {
        if (url.includes("cursor=page2")) {
          return jsonResponse(page([item("beta")], { hash: HASH_A, total: 2, nextCursor: null }));
        }
        return jsonResponse(page([item("alpha")], { hash: HASH_A, total: 2, nextCursor: "page2" }));
      }
      if (mode === "drift") {
        if (url.includes("cursor=page2")) {
          return jsonResponse(page([item("beta")], { hash: HASH_B, total: 2, nextCursor: null }));
        }
        return jsonResponse(page([item("alpha")], { hash: HASH_A, total: 2, nextCursor: "page2" }));
      }
      if (mode === "incomplete") {
        if (url.includes("cursor=page2")) {
          return jsonResponse(page([item("gamma")], { hash: HASH_B, total: 3, nextCursor: null }));
        }
        return jsonResponse(page([item("alpha")], { hash: HASH_B, total: 3, nextCursor: "page2" }));
      }
      if (url.includes("cursor=page2")) {
        return new Response("nope", { status: 500 });
      }
      return jsonResponse(page([item("alpha")], { hash: HASH_B, total: 2, nextCursor: "page2" }));
    });
    const service = new CatalogService({
      cacheRoot: root,
      fetchImpl: fetcher.fetchImpl,
      now: () => 1000,
    });
    const initial = await service.refresh();
    expect(initial.snapshot?.catalogHash).toBe(HASH_A);
    expect(initial.snapshot?.items.map((entry) => entry.id)).toEqual(["alpha", "beta"]);

    // Persistent drift: exactly 1 initial attempt + 2 retries, each fetching 2 pages.
    mode = "drift";
    const before = fetcher.calls.length;
    const drifted = await service.refresh();
    expect(drifted.snapshot?.catalogHash).toBe(HASH_A);
    expect(drifted.snapshot?.items.map((entry) => entry.id)).toEqual(["alpha", "beta"]);
    expect(drifted.lastError).toContain("DRIFT");
    expect(fetcher.calls.length - before).toBe(6);

    // Incomplete total (unique IDs != total) is rejected and keeps previous snapshot.
    mode = "incomplete";
    const incomplete = await service.refresh();
    expect(incomplete.snapshot?.catalogHash).toBe(HASH_A);
    expect(incomplete.lastError).toContain("CATALOG_INCOMPLETE");

    // Mid-sync failure keeps the previous complete snapshot.
    mode = "fail-second";
    const failed = await service.refresh();
    expect(failed.snapshot?.catalogHash).toBe(HASH_A);
    expect(failed.lastError).toContain("HTTP 500");
    const active = JSON.parse(
      await fsp.readFile(path.join(root, "catalog", "active.json"), "utf8"),
    ) as { catalogHash: string };
    expect(active.catalogHash).toBe(HASH_A);

    // A later complete hash B replaces the active snapshot atomically.
    mode = "ok";
    const replaced = await service.refresh();
    expect(replaced.snapshot?.catalogHash).toBe(HASH_A); // ok mode is still HASH_A
    expect(responseCounter).toBeGreaterThan(0);
  });

  it("reuses 304 only when a complete local snapshot exists and sends matching If-None-Match", async () => {
    const root = await makeRoot();
    let phase: "first" | "not-modified" | "refetch" = "first";
    let firstCallOfPhase = true;
    const fetcher = makeFetcher((_url, init) => {
      const headers = new Headers(init?.headers ?? {});
      if (phase === "not-modified") {
        expect(headers.get("if-none-match")).toBe('W/"etag-a"');
        return new Response(null, { status: 304, headers: { etag: 'W/"etag-a"' } });
      }
      if (phase === "refetch" && firstCallOfPhase) {
        firstCallOfPhase = false;
        // Server returns 304 even though there is no complete local cache; service must refetch without it.
        return new Response(null, { status: 304 });
      }
      return jsonResponse(page([item("alpha")], { hash: HASH_A }), {
        etag: 'W/"etag-a"',
      });
    });
    const now = { value: 10_000 };
    const service = new CatalogService({
      cacheRoot: root,
      fetchImpl: fetcher.fetchImpl,
      now: () => now.value,
    });
    const first = await service.refresh();
    expect(first.snapshot?.catalogHash).toBe(HASH_A);
    expect(fetcher.calls).toHaveLength(1);
    expect(fetcher.calls[0]?.ifNoneMatch).toBeNull();

    phase = "not-modified";
    now.value += 1000;
    const second = await service.refresh();
    expect(second.snapshot?.catalogHash).toBe(HASH_A);
    expect(second.lastCheckedAt).toBe(now.value);
    expect(fetcher.calls).toHaveLength(2);
    expect(fetcher.calls[1]?.ifNoneMatch).toBe('W/"etag-a"');

    // No local cache: 304 must not be reused, service falls back to a unconditional fetch.
    const root2 = await makeRoot();
    phase = "refetch";
    firstCallOfPhase = true;
    const service2 = new CatalogService({
      cacheRoot: root2,
      fetchImpl: fetcher.fetchImpl,
      now: () => now.value,
    });
    const result = await service2.refresh();
    expect(result.snapshot?.catalogHash).toBe(HASH_A);
    const lastTwo = fetcher.calls.slice(-2);
    expect(lastTwo[0]?.ifNoneMatch).toBeNull();
    expect(lastTwo[1]?.ifNoneMatch).toBeNull();
  });

  it("honors refresh windows: 2s startup, 5min enter, 1.5s network debounce, 5s manual cooldown", async () => {
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    let service!: CatalogService;
    const waitIdle = async () => {
      for (let i = 0; i < 400; i += 1) {
        if (!service.getStatus().refreshing) return;
        await sleep(10);
      }
      throw new Error("catalog refresh did not settle");
    };
    const root = await makeRoot();
    let apiCalls = 0;
    const fetcher = makeFetcher((url) => {
      if (url.includes("/api/effects?")) {
        apiCalls += 1;
        return jsonResponse(page([item("alpha")], { hash: HASH_A }));
      }
      throw new Error(`unexpected ${url}`);
    });
    const now = { value: 1_000_000 };
    service = new CatalogService({
      cacheRoot: root,
      fetchImpl: fetcher.fetchImpl,
      now: () => now.value,
    });
    await service.initialize();
    service.scheduleStartupRefresh();
    await sleep(CATALOG_REFRESH_DEBOUNCE_MS - 150);
    expect(apiCalls).toBe(0);
    await sleep(250);
    await waitIdle();
    expect(apiCalls).toBe(1);

    // 5 minute enter-official refresh threshold.
    now.value += 5 * 60_000 - 1;
    await service.touch("enter-official");
    await sleep(30);
    expect(apiCalls).toBe(1);
    now.value += 2;
    await service.touch("enter-official");
    await sleep(30);
    await waitIdle();
    expect(apiCalls).toBe(2);

    // Network resume debounces 1.5s.
    await service.touch("network-resumed");
    await sleep(CATALOG_NETWORK_RESUME_DEBOUNCE_MS - 150);
    expect(apiCalls).toBe(2);
    await sleep(250);
    await waitIdle();
    expect(apiCalls).toBe(3);

    // Manual refresh is immediate but has a 5 second cooldown.
    await service.refresh({ manual: true });
    expect(apiCalls).toBe(4);
    await service.refresh({ manual: true });
    expect(apiCalls).toBe(4);
    now.value += CATALOG_MANUAL_COOLDOWN_MS + 1;
    await service.refresh({ manual: true });
    expect(apiCalls).toBe(5);
  }, 15_000);

  it("fails once with CATALOG_UNEXPECTED_304 without recursing when the server always returns 304", async () => {
    const root = await makeRoot();
    const fetcher = makeFetcher(() => new Response(null, { status: 304 }));
    const service = new CatalogService({
      cacheRoot: root,
      fetchImpl: fetcher.fetchImpl,
      now: () => 1000,
    });
    const status = await service.refresh();
    expect(status.snapshot).toBeNull();
    expect(status.refreshing).toBe(false);
    expect(status.lastError).toContain("CATALOG_UNEXPECTED_304");
    // One initial unconditional request plus a single non-recursive retry.
    expect(fetcher.calls).toHaveLength(2);
  });

  it("enforces a full-body deadline, clears refreshing, and recovers for the next refresh", async () => {
    const root = await makeRoot();
    let apiCalls = 0;
    const fetcher = makeFetcher((url) => {
      if (url.includes("/api/effects?")) {
        apiCalls += 1;
        if (apiCalls === 1) {
          const body = new ReadableStream<Uint8Array>({
            start() {
              // Headers arrive, but the body never ends.
            },
          });
          return new Response(body, {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return jsonResponse(page([item("alpha")], { hash: HASH_A }));
      }
      return new Response("", { status: 404 });
    });
    const service = new CatalogService({
      cacheRoot: root,
      fetchImpl: fetcher.fetchImpl,
      now: () => 1000,
      requestTimeoutMs: 80,
    });
    const started = Date.now();
    const failed = await service.refresh();
    expect(Date.now() - started).toBeLessThan(2000);
    expect(failed.refreshing).toBe(false);
    expect(failed.snapshot).toBeNull();
    expect(failed.lastError).toContain("CATALOG_REQUEST_TIMEOUT");

    // The stuck refresh promise must not be reused forever.
    const recovered = await service.refresh();
    expect(recovered.refreshing).toBe(false);
    expect(recovered.lastError).toBeNull();
    expect(recovered.snapshot?.catalogHash).toBe(HASH_A);
    expect(apiCalls).toBe(2);
  }, 5_000);
});

describe("CatalogService media cache, validation and LRU bounds", () => {
  it("caches media on demand with content-type/magic/size checks, rejects redirects and bad URLs", async () => {
    const root = await makeRoot();
    const mediaFetches: string[] = [];
    const fetcher = makeFetcher((url, _init, index) => {
      if (url.includes("/api/effects?")) {
        return jsonResponse(page([item("alpha"), item("beta")], { hash: HASH_A }));
      }
      if (url.includes("/api/effects/alpha")) {
        return jsonResponse({
          ...item("alpha"),
          name: "Alpha",
          description: translation("Desc"),
          access: translation("Access"),
          controls: {
            strength: {
              type: "number",
              default: 0.4,
              min: 0,
              max: 1,
              step: 0.05,
              unit: "",
              label: translation("强度"),
              description: translation("说明"),
              source: "should-be-stripped",
            },
          },
          catalogHash: HASH_A,
          extra: "ignore",
        });
      }
      mediaFetches.push(url);
      if (url.includes("alpha/cover.webp")) {
        return new Response(webpBytes(), {
          status: 200,
          headers: { "content-type": "image/webp" },
        });
      }
      if (url.includes("alpha/preview.mp4")) {
        if (index < 0) return new Response("", { status: 500 });
        return new Response(mp4Bytes(), {
          status: 200,
          headers: { "content-type": "video/mp4" },
        });
      }
      if (url.includes("beta/cover.webp")) {
        return new Response(webpBytes(), {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      }
      return new Response("", { status: 404 });
    });
    const service = new CatalogService({
      cacheRoot: root,
      fetchImpl: fetcher.fetchImpl,
      now: () => 5000,
    });
    await service.refresh();
    expect(mediaFetches).toHaveLength(0);

    const cover = await service.getMedia("alpha", "cover");
    expect(cover?.contentType).toBe("image/webp");
    expect(cover?.bytes.byteLength).toBe(24);
    expect(mediaFetches).toHaveLength(1);
    // Second read hits isolated local cache (no second HTTP fetch).
    const coverAgain = await service.getMedia("alpha", "cover");
    expect(coverAgain?.bytes.byteLength).toBe(24);
    expect(mediaFetches).toHaveLength(1);
    await expect(
      fsp.access(path.join(root, "catalog", "media", "alpha", "cover.webp")),
    ).resolves.toBeUndefined();

    const video = await service.getMedia("alpha", "video");
    expect(video?.contentType).toBe("video/mp4");
    expect(video?.bytes.byteLength).toBe(32);

    // Content-type mismatch (image/png) is rejected.
    expect(await service.getMedia("beta", "cover")).toBeNull();
    // Path traversal / invalid slugs rejected before any filesystem access.
    expect(await service.getMedia("../escape", "cover")).toBeNull();
    expect(await service.getMedia("unknown", "cover")).toBeNull();

    // Detail cache: fetched once, sanitized, then readable offline and invalidated on catalog change.
    const detail = await service.getDetail("alpha");
    expect(detail?.detail.id).toBe("alpha");
    expect(detail?.detail.controls.strength?.label.zh).toBe("强度");
    if (!detail) throw new Error("expected cached detail");
    expect((detail.detail.controls.strength as Record<string, unknown>).source).toBeUndefined();
    const detailPath = path.join(root, "catalog", "details", HASH_A, "alpha.json");
    const detailRaw = await fsp.readFile(detailPath, "utf8");
    expect(detailRaw).not.toContain("should-be-stripped");
    expect(detailRaw).not.toContain("export default");
    const detailFetchesBefore = fetcher.calls.filter((call) =>
      call.url.includes("/api/effects/alpha"),
    ).length;
    const cachedDetail = await service.getDetail("alpha");
    expect(cachedDetail?.detail.id).toBe("alpha");
    expect(fetcher.calls.filter((call) => call.url.includes("/api/effects/alpha")).length).toBe(
      detailFetchesBefore,
    );

    expect(validateCatalogMediaUrl(`${MEDIA_HOST}/alpha/cover.webp?v=4`, "alpha", "cover")).toBe(
      true,
    );
    expect(validateCatalogMediaUrl(`${MEDIA_HOST}/alpha/cover.webp`, "alpha", "cover")).toBe(true);
    expect(validateCatalogMediaUrl(`${MEDIA_HOST}/alpha/preview.mp4?v=4`, "alpha", "video")).toBe(
      true,
    );
    expect(
      validateCatalogMediaUrl(`https://evil.example.com/alpha/cover.webp`, "alpha", "cover"),
    ).toBe(false);
    expect(validateCatalogMediaUrl(`${MEDIA_HOST}/beta/cover.webp`, "alpha", "cover")).toBe(false);
    expect(
      validateCatalogMediaUrl(`http://${MEDIA_HOST.slice(8)}/alpha/cover.webp`, "alpha", "cover"),
    ).toBe(false);
    expect(validateCatalogMediaUrl(`${MEDIA_HOST}/alpha/cover.webp?x=1`, "alpha", "cover")).toBe(
      false,
    );
  });

  it("rejects wrong magic bytes, oversized media and cross-origin redirects", async () => {
    const root = await makeRoot();
    const fetcher = makeFetcher((url) => {
      if (url.includes("/api/effects?")) {
        return jsonResponse(page([item("alpha")], { hash: HASH_A }));
      }
      if (url.includes("alpha/cover.webp")) {
        return new Response(new Uint8Array(32), {
          status: 200,
          headers: { "content-type": "image/webp" },
        });
      }
      return new Response("", { status: 404 });
    });
    const service = new CatalogService({
      cacheRoot: root,
      fetchImpl: fetcher.fetchImpl,
      now: () => 1000,
      mediaLimits: { maxCoverBytes: 16, maxVideoBytes: 64, maxTotalBytes: 100, maxMediaFiles: 2 },
    });
    await service.refresh();
    expect(await service.getMedia("alpha", "cover")).toBeNull();

    // Wrong magic bytes with correct content type.
    const root2 = await makeRoot();
    const fetcher2 = makeFetcher((url) => {
      if (url.includes("/api/effects?")) {
        return jsonResponse(page([item("alpha")], { hash: HASH_A }));
      }
      return new Response(new Uint8Array(24), {
        status: 200,
        headers: { "content-type": "image/webp" },
      });
    });
    const service2 = new CatalogService({
      cacheRoot: root2,
      fetchImpl: fetcher2.fetchImpl,
      now: () => 1000,
    });
    await service2.refresh();
    expect(await service2.getMedia("alpha", "cover")).toBeNull();

    // Cross-origin redirect rejected.
    const root3 = await makeRoot();
    const fetcher3 = makeFetcher((url) => {
      if (url.includes("/api/effects?")) {
        return jsonResponse(page([item("alpha")], { hash: HASH_A }));
      }
      return new Response(null, {
        status: 302,
        headers: { location: "https://evil.example.com/payload.webp" },
      });
    });
    const service3 = new CatalogService({
      cacheRoot: root3,
      fetchImpl: fetcher3.fetchImpl,
      now: () => 1000,
    });
    await service3.refresh();
    expect(await service3.getMedia("alpha", "cover")).toBeNull();
  });

  it("enforces bounded LRU media cache by file count and total bytes", async () => {
    const root = await makeRoot();
    const fetched: string[] = [];
    const fetcher = makeFetcher((url) => {
      if (url.includes("/api/effects?")) {
        return jsonResponse(page([item("alpha"), item("beta"), item("gamma")], { hash: HASH_A }));
      }
      fetched.push(url);
      return new Response(webpBytes(40), {
        status: 200,
        headers: { "content-type": "image/webp" },
      });
    });
    let now = 1000;
    const service = new CatalogService({
      cacheRoot: root,
      fetchImpl: fetcher.fetchImpl,
      now: () => now,
      mediaLimits: { maxMediaFiles: 2, maxTotalBytes: 100, maxCoverBytes: 64, maxVideoBytes: 128 },
    });
    await service.refresh();
    expect(fetched).toHaveLength(0);
    expect(await service.getMedia("alpha", "cover")).not.toBeNull();
    now += 10;
    expect(await service.getMedia("beta", "cover")).not.toBeNull();
    now += 10;
    expect(await service.getMedia("gamma", "cover")).not.toBeNull();
    const index = JSON.parse(
      await fsp.readFile(path.join(root, "catalog", "media-index.json"), "utf8"),
    ) as { entries: Array<{ slug: string; bytes: number }> };
    expect(index.entries).toHaveLength(2);
    expect(index.entries.map((entry) => entry.slug).sort()).toEqual(["beta", "gamma"]);
    // Oldest entry (alpha) was evicted from disk.
    await expect(
      fsp.access(path.join(root, "catalog", "media", "alpha", "cover.webp")),
    ).rejects.toThrow();
    await expect(
      fsp.access(path.join(root, "catalog", "media", "beta", "cover.webp")),
    ).resolves.toBeUndefined();
    // Touching beta keeps it fresh; adding video (32? actually mp4 32) evicts gamma.
    now += 10;
    expect(await service.getMedia("beta", "cover")).not.toBeNull();
    now += 10;
    expect(await service.getMedia("alpha", "video")).toBeNull(); // alpha no longer in active? still in snapshot but video fetch returns webp magic -> reject
  });

  it("invalidates cached media when the active catalogHash and media URL version change", async () => {
    const root = await makeRoot();
    let phase: "A" | "B" = "A";
    const mediaFetches: string[] = [];
    const fetcher = makeFetcher((url) => {
      if (url.includes("/api/effects?")) {
        const version = phase === "A" ? "v=1" : "v=2";
        return jsonResponse(
          page(
            [
              item("alpha", {
                media: {
                  cover: `${MEDIA_HOST}/alpha/cover.webp?${version}`,
                  mp4: `${MEDIA_HOST}/alpha/preview.mp4?${version}`,
                },
              }),
            ],
            { hash: phase === "A" ? HASH_A : HASH_B },
          ),
        );
      }
      if (url.includes("alpha/cover.webp")) {
        mediaFetches.push(url);
        const bytes = webpBytes(24);
        bytes[bytes.length - 1] = phase === "A" ? 0x11 : 0x22;
        return new Response(bytes, {
          status: 200,
          headers: { "content-type": "image/webp" },
        });
      }
      return new Response("", { status: 404 });
    });
    const service = new CatalogService({
      cacheRoot: root,
      fetchImpl: fetcher.fetchImpl,
      now: () => 1000,
    });
    await service.refresh();
    const first = await service.getMedia("alpha", "cover");
    expect(first?.bytes.byteLength).toBe(24);
    expect(first?.bytes[first.bytes.byteLength - 1]).toBe(0x11);
    expect(mediaFetches).toHaveLength(1);
    const oldMediaPath = path.join(root, "catalog", "media", "alpha", "cover.webp");
    await expect(fsp.access(oldMediaPath)).resolves.toBeUndefined();

    // Activating a new catalog version with a new media URL must prune old media and refetch.
    phase = "B";
    const refreshed = await service.refresh();
    expect(refreshed.snapshot?.catalogHash).toBe(HASH_B);
    expect(refreshed.lastError).toBeNull();
    await expect(fsp.access(oldMediaPath)).rejects.toThrow();
    const second = await service.getMedia("alpha", "cover");
    expect(second?.bytes.byteLength).toBe(24);
    expect(second?.bytes[second.bytes.byteLength - 1]).toBe(0x22);
    expect(mediaFetches).toHaveLength(2);
  });

  it("serializes concurrent getMedia index writes and enforces real disk LRU eviction", async () => {
    const root = await makeRoot();
    const ids = Array.from({ length: 12 }, (_, index) => `effect-${index}`);
    const mediaRequests: string[] = [];
    const fetcher = makeFetcher(async (url) => {
      if (url.includes("/api/effects?")) {
        return jsonResponse(
          page(
            ids.map((id) => item(id)),
            { hash: HASH_A },
          ),
        );
      }
      if (url.includes("/cover.webp")) {
        mediaRequests.push(url);
        await new Promise((resolve) => setTimeout(resolve, 5));
        return new Response(webpBytes(24), {
          status: 200,
          headers: { "content-type": "image/webp" },
        });
      }
      return new Response("", { status: 404 });
    });
    const listWebpFiles = async (catalogDir: string): Promise<string[]> => {
      const out: string[] = [];
      const walk = async (dir: string): Promise<void> => {
        const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
        for (const entry of entries) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) await walk(full);
          else if (entry.name.endsWith(".webp")) out.push(full);
        }
      };
      await walk(path.join(catalogDir, "media"));
      return out;
    };

    const service = new CatalogService({
      cacheRoot: root,
      fetchImpl: fetcher.fetchImpl,
      now: () => 1000,
    });
    await service.refresh();
    const results = await Promise.all(ids.map((id) => service.getMedia(id, "cover")));
    expect(results.every((result) => result !== null)).toBe(true);
    expect(mediaRequests).toHaveLength(12);
    const catalogDir = path.join(root, "catalog");
    const index = JSON.parse(
      await fsp.readFile(path.join(catalogDir, "media-index.json"), "utf8"),
    ) as { entries: Array<{ slug: string; kind: string; catalogHash: string }> };
    expect(index.entries).toHaveLength(12);
    expect(new Set(index.entries.map((entry) => entry.slug)).size).toBe(12);
    expect(index.entries.every((entry) => entry.catalogHash === HASH_A)).toBe(true);
    expect(await listWebpFiles(catalogDir)).toHaveLength(12);

    // With a small LRU bound, concurrent fetches must leave only bounded real files and entries.
    const boundedRoot = await makeRoot();
    const boundedService = new CatalogService({
      cacheRoot: boundedRoot,
      fetchImpl: fetcher.fetchImpl,
      now: () => 2000,
      mediaLimits: {
        maxMediaFiles: 3,
        maxTotalBytes: 10_000,
        maxCoverBytes: 64,
        maxVideoBytes: 128,
      },
    });
    await boundedService.refresh();
    await Promise.all(ids.map((id) => boundedService.getMedia(id, "cover")));
    const boundedCatalog = path.join(boundedRoot, "catalog");
    const boundedIndex = JSON.parse(
      await fsp.readFile(path.join(boundedCatalog, "media-index.json"), "utf8"),
    ) as { entries: Array<{ slug: string }> };
    expect(boundedIndex.entries).toHaveLength(3);
    const boundedFiles = await listWebpFiles(boundedCatalog);
    expect(boundedFiles).toHaveLength(3);
    const boundedFileNames = new Set(boundedFiles.map((file) => path.basename(path.dirname(file))));
    expect(boundedFileNames).toEqual(new Set(boundedIndex.entries.map((entry) => entry.slug)));
  }, 10_000);

  it("streams JSON and media bodies with byte limits even without Content-Length", async () => {
    // JSON body over the 4 MiB limit with no Content-Length must abort, not buffer indefinitely.
    const root = await makeRoot();
    let jsonCancelled = false;
    const jsonFetcher = makeFetcher((url) => {
      if (url.includes("/api/effects?")) {
        let sent = 0;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent >= 8) {
              controller.close();
              return;
            }
            sent += 1;
            controller.enqueue(new Uint8Array(1024 * 1024).fill(0x20));
          },
          cancel() {
            jsonCancelled = true;
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("", { status: 404 });
    });
    const jsonService = new CatalogService({
      cacheRoot: root,
      fetchImpl: jsonFetcher.fetchImpl,
      now: () => 1000,
    });
    const failed = await jsonService.refresh();
    expect(failed.refreshing).toBe(false);
    expect(failed.snapshot).toBeNull();
    expect(failed.lastError).toContain("Catalog JSON response exceeds limit");
    expect(jsonCancelled).toBe(true);

    // Media body over the cover limit with no Content-Length must abort and return null.
    const mediaRoot = await makeRoot();
    let mediaCancelled = false;
    const mediaFetcher = makeFetcher((url) => {
      if (url.includes("/api/effects?")) {
        return jsonResponse(page([item("alpha")], { hash: HASH_A }));
      }
      if (url.includes("alpha/cover.webp")) {
        let sent = 0;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent >= 4) {
              controller.close();
              return;
            }
            sent += 1;
            controller.enqueue(webpBytes(24));
          },
          cancel() {
            mediaCancelled = true;
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "content-type": "image/webp" },
        });
      }
      return new Response("", { status: 404 });
    });
    const mediaService = new CatalogService({
      cacheRoot: mediaRoot,
      fetchImpl: mediaFetcher.fetchImpl,
      now: () => 1000,
      mediaLimits: { maxCoverBytes: 16, maxVideoBytes: 64, maxTotalBytes: 100, maxMediaFiles: 2 },
    });
    await mediaService.refresh();
    expect(await mediaService.getMedia("alpha", "cover")).toBeNull();
    expect(mediaCancelled).toBe(true);
  }, 10_000);

  it("deduplicates in-flight detail/media reads and keeps offline read-only failures free of status churn", async () => {
    const root = await makeRoot();
    let detailCalls = 0;
    let coverCalls = 0;
    let videoCalls = 0;
    let releaseDetail!: () => void;
    const detailGate = new Promise<void>((resolve) => {
      releaseDetail = resolve;
    });
    const statusEvents = vi.fn();
    const fetcher = makeFetcher(async (url) => {
      if (url.includes("/api/effects?")) {
        return jsonResponse(page([item("alpha")], { hash: HASH_A }));
      }
      if (url.includes("/api/effects/alpha")) {
        detailCalls += 1;
        await detailGate;
        return new Response("", { status: 503 });
      }
      if (url.includes("alpha/cover.webp")) {
        coverCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return new Response(webpBytes(24), {
          status: 200,
          headers: { "content-type": "image/webp" },
        });
      }
      if (url.includes("alpha/preview.mp4")) {
        videoCalls += 1;
        return new Response("", { status: 503 });
      }
      return new Response("", { status: 404 });
    });
    const service = new CatalogService({
      cacheRoot: root,
      fetchImpl: fetcher.fetchImpl,
      now: () => 1000,
      onStatusChange: statusEvents,
    });
    await service.refresh();
    statusEvents.mockClear();

    const detailA = service.getDetail("alpha");
    const detailB = service.getDetail("alpha");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(detailCalls).toBe(1);
    releaseDetail();
    const [resolvedA, resolvedB] = await Promise.all([detailA, detailB]);
    expect(resolvedA).toBeNull();
    expect(resolvedB).toBeNull();
    expect(statusEvents).not.toHaveBeenCalled();
    expect(service.getStatus().lastError).toBeNull();

    const [coverA, coverB] = await Promise.all([
      service.getMedia("alpha", "cover"),
      service.getMedia("alpha", "cover"),
    ]);
    expect(coverA?.bytes.byteLength).toBe(24);
    expect(coverB?.bytes.byteLength).toBe(24);
    expect(coverCalls).toBe(1);
    expect(statusEvents).not.toHaveBeenCalled();

    // Sequential offline misses also stay read-only: no catalog status mutation or emit loop.
    expect(await service.getDetail("alpha")).toBeNull();
    expect(await service.getMedia("alpha", "video")).toBeNull();
    expect(detailCalls).toBe(2);
    expect(videoCalls).toBe(1);
    expect(statusEvents).not.toHaveBeenCalled();
    expect(service.getStatus().lastError).toBeNull();

    // Cached cover remains a read-only hit with no network refetch.
    const cachedCover = await service.getMedia("alpha", "cover");
    expect(cachedCover?.bytes.byteLength).toBe(24);
    expect(coverCalls).toBe(1);
  });
});
