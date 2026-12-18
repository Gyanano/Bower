import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { VaultManager } from "@bower/core";
import type {
  BowerHostBridge,
  ComponentDetail,
  ComponentMeta,
  UpsertComponentInput,
  VaultSessionRef,
} from "@bower/shared";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  buildComponentMarkdownCopy,
  buildComponentMetaJsonCopy,
  buildComponentSourceCopy,
  ComponentCodePanel,
} from "@/components/studio/ComponentCodePanel";
import {
  buildComponentUpsertInput,
  ComponentStudio,
  DEFAULT_PREVIEW_PARAMS,
  formatStudioError,
  isComponentAsyncResultOwned,
  parseComponentTags,
} from "@/components/studio/ComponentStudio";
import { findViewportPresetId, PreviewControls } from "@/components/studio/PreviewControls";
import {
  normalizePublication,
  PublicationPanel,
  parseFreeCopyQuotaInput,
} from "@/components/studio/PublicationPanel";
import {
  getActiveSandboxPreviewOwner,
  getActiveSandboxPreviewOwnerCount,
  parseSandboxPreviewMessage,
  registerSandboxPreviewParticipant,
  resetSandboxPreviewRegistry,
  SandboxPreview,
} from "@/components/studio/SandboxPreview";
import {
  hydrateComponentDetail,
  hydrateComponentMeta,
  hydrateComponentsList,
} from "@/lib/host-bridge-adapter";
import {
  createMiniDispatchEvent,
  findMiniElements,
  MiniElement,
  MiniIFrameElement,
  setupMiniDom,
} from "./mini-dom-harness";

const RENDERER_ROOT = path.resolve(import.meta.dirname, "..");
const VALID_KEY = "9f2c4d1b7a5e8036c4b2a1908f7e6d5c4b3a291807f6e5d4c3b2a1908f7e6d5c";

function makeMeta(overrides: Partial<ComponentMeta> = {}): ComponentMeta {
  return {
    slug: "studio-card",
    instanceUid: "0b9d5f1e-7a0a-4e2e-9e95-6a2f0f2a2c11",
    name: "磁吸光标按钮",
    category: "micro-interaction",
    framework: "react-tailwind",
    tasteSlug: "my-taste",
    sourceInspirationIds: ["insp_01abcdef"],
    summary: "光环随光标吸附并带弹性回弹的按钮",
    tags: ["弹性", "微交互"],
    origin: "manual",
    runtimeDeps: ["react"],
    previewParams: {
      viewport: { width: 720, height: 420 },
      background: "taste",
      scale: 1,
      defaultProps: { label: "立即体验" },
      autoplay: true,
      respectReducedMotion: true,
    },
    publication: {
      visibility: "private",
      pricingTier: "free",
    },
    status: "draft",
    version: 2,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    ...overrides,
  };
}

function makeDetail(overrides: Partial<ComponentDetail> = {}): ComponentDetail {
  return {
    meta: makeMeta(),
    code: [
      'import { useState } from "react";',
      "",
      "export default function Component() {",
      "  const [active, setActive] = useState(false);",
      '  return <button type="button" onClick={() => setActive(true)}>{active ? "开" : "关"}</button>;',
      "}",
      "",
    ].join("\n"),
    ...overrides,
  };
}

function collectStudioFiles(): string[] {
  const studioDir = path.join(RENDERER_ROOT, "components/studio");
  const studioFiles = fs
    .readdirSync(studioDir)
    .filter((entry) => entry.endsWith(".tsx") || entry.endsWith(".ts"))
    .map((entry) => path.join(studioDir, entry));
  return [
    ...studioFiles,
    path.join(RENDERER_ROOT, "components/workbench/components-gallery.tsx"),
    path.join(RENDERER_ROOT, "lib/host-bridge-adapter.ts"),
  ];
}

describe("SandboxPreview security contract", () => {
  it("renders exactly sandbox=allow-scripts with empty allow list and no same-origin or srcdoc", () => {
    resetSandboxPreviewRegistry();
    const html = renderToStaticMarkup(
      React.createElement(SandboxPreview, {
        previewUrl: `bower-sandbox://preview/${VALID_KEY}/index.html`,
        title: "组件预览",
        active: true,
      }),
    );
    expect(html).toContain("<iframe");
    const sandboxMatch = /sandbox="([^"]*)"/i.exec(html);
    expect(sandboxMatch?.[1]).toBe("allow-scripts");
    expect(html).toContain('allow=""');
    expect(html).toMatch(/referrerpolicy="no-referrer"/i);
    expect(html).toContain(`src="bower-sandbox://preview/${VALID_KEY}/index.html"`);
    expect(html.toLowerCase()).not.toContain("srcdoc");
    expect(html).not.toContain("allow-same-origin");
    expect(html).not.toContain("allow-top-navigation");
  });

  it("source scan keeps studio files free of unsafe sandbox attrs and performance regressions", () => {
    const forbiddenJargon =
      /FTS5|OKLCH|SSOT|AEAD|Scoped CSS Vars|Auto-Synced|Localhost Encrypted Bridge|乐观锁|Live Mini-Specimens|Server ID/;
    for (const file of collectStudioFiles()) {
      const content = fs.readFileSync(file, "utf8");
      const rel = path.relative(RENDERER_ROOT, file).replaceAll("\\", "/");
      expect(content, `${rel} same-origin`).not.toMatch(
        /allow-same-origin|allow-top-navigation|allow-popups|allow-forms|allow-modals|allow-downloads|allow-pointer-lock|allow-presentation/,
      );
      expect(content, `${rel} srcdoc`).not.toMatch(/\bsrcDoc\b/i);
      expect(content, `${rel} transition-all`).not.toMatch(/transition-all|transition:\s*all/);
      expect(content, `${rel} backdrop`).not.toMatch(/backdrop-blur|backdrop-filter/);
      expect(content, `${rel} setInterval`).not.toMatch(/\bsetInterval\b/);
      if (rel.startsWith("components/studio/")) {
        expect(content, `${rel} jargon`).not.toMatch(forbiddenJargon);
      }
    }
    const previewSource = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/studio/SandboxPreview.tsx"),
      "utf8",
    );
    expect(previewSource).toContain('sandbox="allow-scripts"');
    expect(previewSource).toContain('referrerPolicy="no-referrer"');
    expect(previewSource).toContain('allow=""');
    expect(previewSource).not.toContain("contentWindow?.postMessage");
  });

  it("accepts only controlled ready/error postMessage payloads", () => {
    expect(
      parseSandboxPreviewMessage(JSON.stringify({ source: "bower-preview", type: "ready" })),
    ).toEqual({
      type: "ready",
    });
    expect(
      parseSandboxPreviewMessage({
        source: "bower-preview",
        type: "error",
        message: "boom",
      }),
    ).toEqual({ type: "error", message: "boom" });
    expect(
      parseSandboxPreviewMessage(JSON.stringify({ source: "bower-preview", type: "error" })),
    ).toEqual({
      type: "error",
    });
    for (const rejected of [
      { source: "other", type: "ready" },
      { source: "bower-preview", type: "loaded" },
      { source: "bower-preview", type: "error", message: "x".repeat(501) },
      { source: "bower-preview", type: "ready", extra: true },
      "not-json",
      "x".repeat(2000),
      null,
      [],
      { source: "bower-preview", type: "error", message: 123 },
    ]) {
      expect(parseSandboxPreviewMessage(rejected)).toBeNull();
    }
  });

  it("allows only one active preview iframe owner globally and switches on claim/release", () => {
    resetSandboxPreviewRegistry();
    const ownerA = Symbol("preview-a");
    const ownerB = Symbol("preview-b");
    let notifications = 0;
    const releaseA = registerSandboxPreviewParticipant(ownerA, () => {
      notifications += 1;
    });
    expect(getActiveSandboxPreviewOwner()).toBe(ownerA);
    expect(getActiveSandboxPreviewOwnerCount()).toBe(1);

    const releaseB = registerSandboxPreviewParticipant(ownerB, () => {
      notifications += 1;
    });
    expect(getActiveSandboxPreviewOwner()).toBe(ownerB);
    expect(getActiveSandboxPreviewOwnerCount()).toBe(1);

    releaseB();
    expect(getActiveSandboxPreviewOwner()).toBe(ownerA);
    expect(getActiveSandboxPreviewOwnerCount()).toBe(1);
    releaseA();
    expect(getActiveSandboxPreviewOwner()).toBeNull();
    expect(getActiveSandboxPreviewOwnerCount()).toBe(0);
    expect(notifications).toBeGreaterThanOrEqual(4);
  });

  it("preserves resolvedUrl across live-recompile rerenders (StrictMode safe) and clears only on deactivation or unmount", () => {
    resetSandboxPreviewRegistry();
    const dom = setupMiniDom();
    const url1 = `bower-sandbox://preview/${VALID_KEY}/index.html`;
    const url2 = `bower-sandbox://preview/${"1".repeat(64)}/index.html`;
    try {
      dom.mount(
        React.createElement(
          React.StrictMode,
          null,
          React.createElement(SandboxPreview, {
            previewUrl: url1,
            title: "Live Preview",
            active: true,
          }),
        ),
      );
      const iframes = findMiniElements(dom.container, (el) => el instanceof MiniIFrameElement);
      expect(iframes).toHaveLength(1);
      const iframe = iframes[0] as MiniIFrameElement;
      expect(iframe.src).toBe(url1);

      const historyLenBeforeRerender = iframe.srcHistory.length;
      dom.mount(
        React.createElement(
          React.StrictMode,
          null,
          React.createElement(SandboxPreview, {
            previewUrl: url2,
            title: "Live Preview",
            active: true,
          }),
        ),
      );
      expect(iframe.src).toBe(url2);
      expect(iframe.srcHistory.slice(historyLenBeforeRerender)).not.toContain("about:blank");

      dom.mount(
        React.createElement(
          React.StrictMode,
          null,
          React.createElement(SandboxPreview, {
            previewUrl: url2,
            title: "Live Preview",
            active: false,
          }),
        ),
      );
      expect(iframe.src).toBe("about:blank");
      expect(dom.container.textContent).toContain("暂无预览");

      dom.mount(
        React.createElement(
          React.StrictMode,
          null,
          React.createElement(SandboxPreview, {
            previewUrl: url1,
            title: "Live Preview",
            active: true,
          }),
        ),
      );
      const remountedIframe = findMiniElements(
        dom.container,
        (el) => el instanceof MiniIFrameElement,
      )[0] as MiniIFrameElement;
      expect(remountedIframe.src).toBe(url1);

      dom.unmount();
      expect(remountedIframe.src).toBe("about:blank");
    } finally {
      dom.restore();
      resetSandboxPreviewRegistry();
    }
  });

  it("[Pre-Trial 1] ignores stale SandboxPreview postMessage payloads whose cacheKey mismatches the current preview URL", () => {
    resetSandboxPreviewRegistry();
    const dom = setupMiniDom();
    const key1 = "1".repeat(64);
    const key2 = "2".repeat(64);
    const url1 = `bower-sandbox://preview/${key1}/index.html`;
    const url2 = `bower-sandbox://preview/${key2}/index.html`;
    const statuses: Array<{ status: string; msg?: string }> = [];
    try {
      dom.mount(
        React.createElement(SandboxPreview, {
          previewUrl: url1,
          cacheKey: key1,
          active: true,
          onStatusChange: (status, msg) => statuses.push({ status, msg }),
        }),
      );
      dom.mount(
        React.createElement(SandboxPreview, {
          previewUrl: url2,
          cacheKey: key2,
          active: true,
          onStatusChange: (status, msg) => statuses.push({ status, msg }),
        }),
      );
      const iframe = findMiniElements(
        dom.container,
        (el) => el instanceof MiniIFrameElement,
      )[0] as MiniIFrameElement;
      expect(iframe).toBeDefined();

      // Stale ready/error from url1 must be ignored
      React.act(() => {
        dom.doc.dispatchEvent(
          createMiniDispatchEvent("message", {
            source: iframe.contentWindow,
            data: JSON.stringify({
              source: "bower-preview",
              type: "error",
              cacheKey: key1,
              message: "stale error",
            }),
          } as Record<string, unknown>),
        );
      });
      expect(statuses).toEqual([]);
      const wrapper = findMiniElements(dom.container, (el) =>
        el.hasAttribute("data-sandbox-preview-status"),
      )[0];
      expect(wrapper?.getAttribute("data-sandbox-preview-status")).toBe("loading");

      // Matching key2 ready transitions cleanly
      React.act(() => {
        dom.doc.dispatchEvent(
          createMiniDispatchEvent("message", {
            source: iframe.contentWindow,
            data: JSON.stringify({ source: "bower-preview", type: "ready", cacheKey: key2 }),
          } as Record<string, unknown>),
        );
      });
      expect(statuses).toEqual([{ status: "ready", msg: undefined }]);
      expect(wrapper?.getAttribute("data-sandbox-preview-status")).toBe("ready");
    } finally {
      dom.restore();
      resetSandboxPreviewRegistry();
    }
  });
});

describe("Component Studio copy engine and panels", () => {
  it("builds source, markdown and meta.json copy payloads", () => {
    const detail = makeDetail();
    expect(buildComponentSourceCopy(detail)).toBe(detail.code);
    const markdown = buildComponentMarkdownCopy(detail);
    expect(markdown).toContain("# 磁吸光标按钮");
    expect(markdown).toContain("标识：studio-card");
    expect(markdown).toContain("运行依赖：react");
    expect(markdown).toContain("## 预览参数");
    expect(markdown).toContain("```tsx");
    expect(markdown).toContain("export default function Component()");
    const metaJson = buildComponentMetaJsonCopy(detail.meta);
    expect(JSON.parse(metaJson)).toEqual(detail.meta);

    const html = renderToStaticMarkup(
      React.createElement(ComponentCodePanel, { detail, onShowStatusToast: () => undefined }),
    );
    expect(html).toContain("复制源码");
    expect(html).toContain("复制源码与依赖说明");
    expect(html).toContain("复制 meta.json");
  });

  it("renders preview controls for viewport, background and scale", () => {
    expect(findViewportPresetId({ width: 720, height: 480 })).toBe("standard");
    expect(findViewportPresetId({ width: 600, height: 400 })).toBe("custom");
    const html = renderToStaticMarkup(
      React.createElement(PreviewControls, {
        params: { ...DEFAULT_PREVIEW_PARAMS, viewport: { width: 720, height: 480 } },
        onChange: () => undefined,
      }),
    );
    expect(html).toContain("720 × 480 · 100%");
    expect(html).toContain("标准");
    expect(html).toContain("宽屏");
    expect(html).toContain("竖屏");
    expect(html).toContain("风格");
    expect(html).toContain("浅色");
    expect(html).toContain("深色");
    expect(html).toContain("150%");
  });

  it("renders local publication editing controls and validates fields", () => {
    expect(normalizePublication(undefined)).toEqual({
      visibility: "private",
      pricingTier: "free",
    });
    expect(parseFreeCopyQuotaInput("12")).toBe(12);
    expect(parseFreeCopyQuotaInput("0")).toBe(0);
    expect(parseFreeCopyQuotaInput("100")).toBe(100);
    expect(parseFreeCopyQuotaInput("")).toBeUndefined();
    expect(parseFreeCopyQuotaInput("101")).toBeNull();
    expect(parseFreeCopyQuotaInput("-1")).toBeNull();
    expect(parseFreeCopyQuotaInput("1.5")).toBeNull();

    const html = renderToStaticMarkup(
      React.createElement(PublicationPanel, {
        publication: { visibility: "public", pricingTier: "pro", freeCopyQuota: 2 },
        componentSlug: "studio-card",
        onChange: () => undefined,
      }),
    );
    expect(html).toContain("公开准备（仅保存到本地）");
    expect(html).toContain("仅本地");
    expect(html).toContain("公开");
    expect(html).toContain("免费");
    expect(html).toContain("进阶");
    expect(html).toContain("免费复制次数");
    expect(html).toContain("公开标识");
  });

  it("builds upsert input with deduped tags, preview params and publication", () => {
    expect(parseComponentTags("弹性，微交互, 弹性\n 暗色 ")).toEqual(["弹性", "微交互", "暗色"]);
    const detail = makeDetail();
    const input = buildComponentUpsertInput({
      meta: detail.meta,
      code: detail.code,
      name: " 新名称 ",
      summary: " 新说明 ",
      tagsText: "弹性，微交互, 弹性",
      previewParams: {
        ...(detail.meta.previewParams ?? DEFAULT_PREVIEW_PARAMS),
        viewport: { width: 960, height: 540 },
      },
      publication: {
        visibility: "public",
        pricingTier: "pro",
        freeCopyQuota: 3,
        slug: "studio-card-public",
      },
      tasteSlug: "my-taste",
    });
    expect(input.slug).toBe("studio-card");
    expect(input.instanceUid).toBe(detail.meta.instanceUid);
    expect(input.name).toBe("新名称");
    expect(input.summary).toBe("新说明");
    expect(input.tags).toEqual(["弹性", "微交互"]);
    expect(input.previewParams?.viewport).toEqual({ width: 960, height: 540 });
    expect(input.publication).toEqual({
      visibility: "public",
      pricingTier: "pro",
      freeCopyQuota: 3,
      slug: "studio-card-public",
    });
    expect(input.code).toBe(detail.code);
  });

  it("[R1-B4] carries Vault session, expected locks and explicit createOnly semantics on every ComponentStudio save", () => {
    const detail = makeDetail();
    const session = { vaultInstanceKey: "a".repeat(64), vaultEpoch: 3 };
    const updateInput = buildComponentUpsertInput({
      meta: detail.meta,
      code: detail.code,
      session,
      expectedVersion: detail.meta.version,
      expectedInstanceUid: detail.meta.instanceUid,
      createOnly: false,
    });
    expect(updateInput).toMatchObject({
      slug: "studio-card",
      session,
      createOnly: false,
      expectedVersion: 2,
      expectedInstanceUid: detail.meta.instanceUid,
    });
    const staleDraft = buildComponentUpsertInput({
      meta: { ...detail.meta, version: 1 },
      code: "export default function Component() { return <div>旧草稿</div>; }\n",
      session,
      expectedVersion: 1,
      expectedInstanceUid: detail.meta.instanceUid,
    });
    expect(staleDraft.expectedVersion).toBe(1);
    expect(staleDraft.expectedInstanceUid).toBe(detail.meta.instanceUid);

    const createInput = buildComponentUpsertInput({
      meta: { ...detail.meta, version: 1, instanceUid: undefined },
      code: detail.code,
      session,
      isNew: true,
    });
    expect(createInput).toMatchObject({ session, createOnly: true });
    expect(createInput).not.toHaveProperty("expectedVersion");
    expect(createInput).not.toHaveProperty("expectedInstanceUid");
    const studioSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/studio/ComponentStudio.tsx"),
      "utf8",
    );
    expect(studioSrc).toContain("aiState.applyingProposal");
    expect(studioSrc).toContain("saveInFlightRef");
  });

  it("formats structured studio errors without leaking cryptic codes", () => {
    expect(formatStudioError({ code: "VERSION_CONFLICT", message: "conflict" })).toContain("版本");
    expect(
      formatStudioError({
        code: "COMPONENT_COMPILE_FAILED",
        message: "compile failed",
        details: {
          errors: [
            {
              text: "Unexpected token",
              location: { line: 3, column: 7, file: "Component.tsx", lineText: "return <div>;" },
            },
          ],
        },
      }),
    ).toContain("第 3 行");
    expect(formatStudioError(new Error("plain failure"))).toBe("plain failure");
  });

  it("renders ComponentStudio markup with preview stage, code copy and publication panels", () => {
    resetSandboxPreviewRegistry();
    const detail = makeDetail();
    const html = renderToStaticMarkup(
      React.createElement(ComponentStudio, {
        component: detail,
        bridge: null,
        activeTaste: null,
        tasteOptions: [],
        activeTasteSlug: "",
        onSelectTasteSlug: () => undefined,
        onShowStatusToast: () => undefined,
      }),
    );
    expect(html).toContain("保存组件");
    expect(html).toContain("重新预览");
    expect(html).toContain("Component.tsx");
    expect(html).toContain("复制源码");
    expect(html).toContain("公开准备（仅保存到本地）");
    expect(html).not.toContain("allow-same-origin");
  });
});

describe("component hydration helpers", () => {
  it("hydrates component meta and detail copies and preserves unchanged component references", () => {
    const meta = makeMeta();
    const hydrated = hydrateComponentMeta(meta);
    expect(hydrated).toEqual(meta);
    expect(hydrated).not.toBe(meta);
    expect(hydrated.sourceInspirationIds).not.toBe(meta.sourceInspirationIds);
    expect(hydrated.tags).not.toBe(meta.tags);

    const detail = hydrateComponentDetail(makeDetail());
    expect(detail?.meta.slug).toBe("studio-card");
    expect(hydrateComponentDetail(null)).toBeNull();

    const prevMeta = makeMeta();
    const prevMap = new Map([[prevMeta.slug, prevMeta]]);
    const unchanged = hydrateComponentsList([{ ...prevMeta }], prevMap);
    expect(unchanged[0]).toBe(prevMeta);
    const changed = hydrateComponentsList([{ ...prevMeta, version: 3 }], prevMap);
    expect(changed[0]).not.toBe(prevMeta);
    expect(changed[0]?.version).toBe(3);
  });
});

describe("Step 4C Codex R1 B6 component list decoupling & async draft protection", () => {
  it("[B6] preserves active component selection and unsaved draft when delayed save, reload, or AI adopt resolves for A, and discards callbacks on vault switch", async () => {
    resetSandboxPreviewRegistry();
    const dom = setupMiniDom();
    try {
      const sessionA: VaultSessionRef = { vaultInstanceKey: "a".repeat(64), vaultEpoch: 1 };
      const sessionB: VaultSessionRef = { vaultInstanceKey: "b".repeat(64), vaultEpoch: 2 };
      const detailA1 = makeDetail({
        meta: makeMeta({
          slug: "comp-a",
          instanceUid: "11111111-1111-4111-8111-111111111111",
          name: "Component A",
          version: 1,
        }),
        code: "export default function A() { return <div>A v1</div>; }\n",
      });
      const detailB1 = makeDetail({
        meta: makeMeta({
          slug: "comp-b",
          instanceUid: "22222222-2222-4222-8222-222222222222",
          name: "Component B",
          version: 1,
        }),
        code: "export default function B() { return <div>B v1</div>; }\n",
      });

      const createDeferredDetail = () => {
        let resolve!: (value: ComponentDetail | null) => void;
        const promise = new Promise<ComponentDetail | null>((res) => {
          resolve = res;
        });
        return { promise, resolve };
      };

      let upsertGate = createDeferredDetail();
      let getGate = createDeferredDetail();
      let applyProposalGate = createDeferredDetail();

      const componentsMap = new Map<string, ComponentDetail>([
        ["comp-a", detailA1],
        ["comp-b", detailB1],
      ]);
      const vaultBListUpdates: string[] = [];

      let currentSession: VaultSessionRef = sessionA;
      let selectedSlug = "comp-a";
      let selectedComponentDetail: ComponentDetail | null = detailA1;
      let listState: ComponentMeta[] = [detailA1.meta, detailB1.meta];
      const aiEvents = new Set<(event: unknown) => void>();

      const upsertMock = vi.fn(async (_input: UpsertComponentInput) => {
        const res = await upsertGate.promise;
        if (!res) throw new Error("Cancelled");
        return res;
      });
      const bridge = {
        vault: {
          getStatus: async () => ({ isOpen: true, ...currentSession }),
        },
        secrets: {
          getAiKeyStatus: async () => ({ provider: "gemini", configured: true }),
        },
        inspirations: {
          list: async () => [],
        },
        ai: {
          getSettings: async () => ({ activeProvider: "gemini" }),
          updateSettings: async () => ({ activeProvider: "gemini" }),
        },
        events: {
          onVaultEvent: (listener: (event: unknown) => void) => {
            aiEvents.add(listener);
            return () => aiEvents.delete(listener);
          },
        },
        components: {
          compilePreview: vi.fn(async () => ({
            cacheKey: "3".repeat(64),
            previewUrl: `bower-sandbox://preview/${"3".repeat(64)}/index.html`,
            compiledAt: "2026-01-01T00:00:00.000Z",
            durationMs: 1,
            bundleBytes: 512,
            warnings: [],
          })),
          upsert: upsertMock,
          get: vi.fn(async () => getGate.promise),
          applyAiProposal: vi.fn(async () => {
            const res = await applyProposalGate.promise;
            if (!res) throw new Error("Cancelled");
            return res;
          }),
        },
      } as unknown as Partial<BowerHostBridge>;

      const selectSlug = (slug: string) => {
        selectedSlug = slug;
        selectedComponentDetail = componentsMap.get(slug) ?? null;
      };

      const renderHarness = () => {
        dom.mount(
          React.createElement(ComponentStudio, {
            component:
              selectedComponentDetail?.meta.slug === selectedSlug
                ? selectedComponentDetail
                : (componentsMap.get(selectedSlug) ?? null),
            bridge,
            activeTaste: null,
            tasteOptions: [],
            activeTasteSlug: "",
            onSelectTasteSlug: () => undefined,
            onShowStatusToast: () => undefined,
            onSelectComponentSlug: (slug) => {
              selectSlug(slug);
              renderHarness();
            },
            onComponentUpdated: (detail, originSession, options) => {
              if (
                originSession &&
                (originSession.vaultInstanceKey !== currentSession.vaultInstanceKey ||
                  originSession.vaultEpoch !== currentSession.vaultEpoch)
              ) {
                vaultBListUpdates.push(detail.meta.slug);
                return;
              }
              componentsMap.set(detail.meta.slug, detail);
              listState = listState.map((item) =>
                item.slug === detail.meta.slug ? detail.meta : item,
              );
              if (!options?.listOnly && selectedSlug === detail.meta.slug) {
                selectedComponentDetail = detail;
              }
              // Decoupled list update: NEVER overwrite selectedSlug!
              renderHarness();
            },
            session: currentSession,
          }),
        );
      };

      const findCodeEditor = () => {
        const editor = findMiniElements(
          dom.container,
          (el) =>
            el.tagName === "TEXTAREA" &&
            el.getAttribute("data-testid") === "component-code-editor" &&
            el.getAttribute("aria-label") === "组件 TSX 源码编辑器",
        )[0];
        expect(editor).toBeDefined();
        return editor;
      };

      const setTextareaValue = (text: string) => {
        const textarea = findCodeEditor();
        if (!textarea) return;
        const valueSetter = Object.getOwnPropertyDescriptor(MiniElement.prototype, "value")?.set;
        React.act(() => {
          textarea.dispatchEvent(createMiniDispatchEvent("focusin", { bubbles: true }));
          valueSetter?.call(textarea, text);
          textarea.dispatchEvent(createMiniDispatchEvent("input", { bubbles: true }));
          textarea.dispatchEvent(createMiniDispatchEvent("keyup", { bubbles: true }));
          textarea.dispatchEvent(createMiniDispatchEvent("focusout", { bubbles: true }));
        });
      };

      const flushAct = async () => {
        await React.act(async () => {
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
        });
      };

      const clickButtonByText = (label: string) => {
        const btn = findMiniElements(
          dom.container,
          (el) => el.tagName === "BUTTON" && el.textContent.includes(label),
        )[0];
        expect(btn).toBeDefined();
        React.act(() => {
          btn?.dispatchEvent(createMiniDispatchEvent("click", { bubbles: true }));
        });
      };

      // Case 1: Delayed save of A while user switches to B and types an unsaved draft
      renderHarness();
      await flushAct();
      setTextareaValue("// edited A before save");
      clickButtonByText("保存组件");
      await flushAct();
      expect(upsertMock.mock.calls[0]?.[0]).toMatchObject({
        slug: "comp-a",
        expectedInstanceUid: detailA1.meta.instanceUid,
        expectedVersion: 1,
        code: "// edited A before save",
      });

      selectSlug("comp-b");
      renderHarness();
      await flushAct();
      setTextareaValue("// unsaved draft on B during save A");
      expect(findCodeEditor()?.value).toBe("// unsaved draft on B during save A");

      const detailA2: ComponentDetail = {
        ...detailA1,
        meta: { ...detailA1.meta, version: 2 },
      };
      await React.act(async () => {
        upsertGate.resolve(detailA2);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(selectedSlug).toBe("comp-b");
      expect(listState.find((c) => c.slug === "comp-a")?.version).toBe(2);
      expect(findCodeEditor()?.value).toBe("// unsaved draft on B during save A");

      // Case 2: Delayed reload of A while user switches to B and keeps unsaved draft
      upsertGate = createDeferredDetail();
      getGate = createDeferredDetail();
      // Trigger a conflict error on A so "重新载入最新" button renders, then switch to B mid-reload
      selectSlug("comp-a");
      renderHarness();
      await flushAct();
      upsertMock.mockRejectedValueOnce({
        code: "VERSION_CONFLICT",
        message: "conflict",
      });
      clickButtonByText("保存组件");
      await flushAct();
      clickButtonByText("重新载入最新");
      await flushAct();

      selectSlug("comp-b");
      renderHarness();
      await flushAct();
      setTextareaValue("// unsaved draft on B during reload A");

      const detailA3: ComponentDetail = {
        meta: { ...detailA1.meta, version: 3, name: "Component A Reloaded" },
        code: "export default function A3() { return <div>A v3</div>; }\n",
      };
      await React.act(async () => {
        getGate.resolve(detailA3);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(selectedSlug).toBe("comp-b");
      expect(listState.find((c) => c.slug === "comp-a")?.version).toBe(3);
      expect(findCodeEditor()?.value).toBe("// unsaved draft on B during reload A");

      // Case 3: Mounted delayed AI adopt of A while user switches to B and edits unsaved draft
      applyProposalGate = createDeferredDetail();
      selectSlug("comp-a");
      renderHarness();
      await flushAct();
      await React.act(async () => {
        for (const listener of aiEvents) {
          listener({
            type: "ai:job:updated",
            vaultInstanceKey: sessionA.vaultInstanceKey,
            vaultEpoch: sessionA.vaultEpoch,
            ts: "2026-01-01T00:00:00.000Z",
            job: {
              jobId: "job_ui_b6",
              kind: "component-replication",
              status: "succeeded",
              provider: "gemini",
              model: "gemini-2.5-flash",
              vaultInstanceKey: sessionA.vaultInstanceKey,
              vaultEpoch: sessionA.vaultEpoch,
              targetIdOrSlug: "comp-a",
              targetInstanceUid: detailA1.meta.instanceUid,
              targetBaseVersion: 3,
              sourceInspirationIds: ["insp_01abcdef"],
              componentReplicationResult: {
                summary: "AI 复刻组件 A",
                code: "export default function A4() { return <div>A v4</div>; }\n",
                runtimeDeps: ["react"],
                aestheticTags: ["弹性"],
                warnings: [],
              },
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          });
        }
        await Promise.resolve();
        await Promise.resolve();
      });
      clickButtonByText("采纳存入我的组件库");
      await flushAct();

      selectSlug("comp-b");
      renderHarness();
      await flushAct();
      setTextareaValue("// unsaved draft on B during AI adopt A");

      const detailA4: ComponentDetail = {
        meta: { ...detailA1.meta, version: 4, name: "Component A AI Adopted" },
        code: "export default function A4() { return <div>A v4</div>; }\n",
      };
      await React.act(async () => {
        applyProposalGate.resolve(detailA4);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(selectedSlug).toBe("comp-b");
      expect(listState.find((c) => c.slug === "comp-a")?.version).toBe(4);
      expect(findCodeEditor()?.value).toBe("// unsaved draft on B during AI adopt A");

      expect(
        isComponentAsyncResultOwned({
          currentSession: sessionA,
          originSession: sessionA,
          currentSlug: "comp-b",
          targetSlug: "comp-a",
          currentInstanceUid: detailB1.meta.instanceUid,
          targetInstanceUid: detailA1.meta.instanceUid,
          currentGeneration: 5,
          expectedGeneration: 5,
        }),
      ).toBe(false);
      expect(
        isComponentAsyncResultOwned({
          currentSession: sessionB,
          originSession: sessionA,
          currentSlug: "comp-a",
          targetSlug: "comp-a",
          currentInstanceUid: detailA1.meta.instanceUid,
          targetInstanceUid: detailA1.meta.instanceUid,
          currentGeneration: 5,
          expectedGeneration: 5,
        }),
      ).toBe(false);

      // Case 4: Delayed save of A while switching Vault A -> Vault B discards completely
      upsertGate = createDeferredDetail();
      upsertMock.mockImplementationOnce(async (_input: UpsertComponentInput) => {
        const res = await upsertGate.promise;
        if (!res) throw new Error("Cancelled");
        return res;
      });
      selectSlug("comp-a");
      renderHarness();
      await flushAct();
      setTextareaValue("// edited A before vault switch");
      clickButtonByText("保存组件");
      await flushAct();
      expect(upsertMock.mock.calls[upsertMock.mock.calls.length - 1]?.[0]).toMatchObject({
        slug: "comp-a",
        expectedInstanceUid: detailA1.meta.instanceUid,
        expectedVersion: 4,
        code: "// edited A before vault switch",
      });

      currentSession = sessionB;
      selectSlug("comp-b");
      listState = [detailB1.meta];
      renderHarness();
      await flushAct();
      setTextareaValue("// vault B protected draft");

      await React.act(async () => {
        upsertGate.resolve({
          ...detailA1,
          meta: { ...detailA1.meta, version: 99, name: "Stale Vault A Save" },
        });
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(vaultBListUpdates).toEqual([]);
      expect(listState.map((c) => c.slug)).toEqual(["comp-b"]);
      expect(selectedSlug).toBe("comp-b");
      expect(findCodeEditor()?.value).toBe("// vault B protected draft");
    } finally {
      dom.restore();
      resetSandboxPreviewRegistry();
    }
  });

  it("[R2-B6] same-component delayed reload keeps draft-base lock pinned at v1 so editing mid-reload cannot overwrite unseen v2 on disk", async () => {
    resetSandboxPreviewRegistry();
    const dom = setupMiniDom();
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-r2-b6-reload-"));
    const vault = new VaultManager({ cacheRootOverride: path.join(root, "cache") });
    try {
      await vault.open(path.join(root, "vault"), {
        name: "R2-B6 Reload Vault",
        createIfMissing: true,
      });
      const session = vault.getSessionRef();
      const v1 = await vault.upsertComponent({
        slug: "comp-same-reload",
        name: "Same Reload",
        category: "surfaces",
        code: "export default function CompV1() { return <div>v1</div>; }\n",
        createOnly: true,
        session,
      });
      const v2Code = "export default function CompV2() { return <div>unseen server v2</div>; }\n";
      await vault.upsertComponent({
        slug: "comp-same-reload",
        name: "Same Reload v2",
        category: "surfaces",
        code: v2Code,
        expectedVersion: 1,
        expectedInstanceUid: v1.meta.instanceUid,
        session,
      });

      let resolveDelayedGet!: (detail: ComponentDetail | null) => void;
      let useDelayedGet = false;
      const upsertPayloads: UpsertComponentInput[] = [];
      const pendingUpserts: Promise<unknown>[] = [];
      let selectedDetailProp: ComponentDetail | null = v1;
      let listMeta: ComponentMeta = v1.meta;

      const bridge = {
        vault: {
          getStatus: async () => vault.getStatus(),
        },
        secrets: {
          getAiKeyStatus: async () => ({ provider: "gemini", configured: false }),
        },
        inspirations: {
          list: async () => [],
        },
        ai: {
          getSettings: async () => ({ activeProvider: "gemini" }),
          updateSettings: async () => ({ activeProvider: "gemini" }),
        },
        events: {
          onVaultEvent: () => () => undefined,
        },
        components: {
          compilePreview: vi.fn(async () => ({
            cacheKey: "4".repeat(64),
            previewUrl: `bower-sandbox://preview/${"4".repeat(64)}/index.html`,
            compiledAt: "2026-01-01T00:00:00.000Z",
            durationMs: 1,
            bundleBytes: 512,
            warnings: [],
          })),
          get: vi.fn(async (slug: string) => {
            if (useDelayedGet) {
              useDelayedGet = false;
              return new Promise<ComponentDetail | null>((resolve) => {
                resolveDelayedGet = resolve;
              });
            }
            return vault.getComponent(slug, { session });
          }),
          upsert: vi.fn((input: UpsertComponentInput) => {
            upsertPayloads.push(input);
            const p = vault.upsertComponent(input);
            pendingUpserts.push(p.catch(() => undefined));
            return p;
          }),
        },
      } as unknown as Partial<BowerHostBridge>;

      const renderHarness = () => {
        dom.mount(
          React.createElement(ComponentStudio, {
            component: selectedDetailProp,
            bridge,
            activeTaste: null,
            tasteOptions: [],
            activeTasteSlug: "",
            onSelectTasteSlug: () => undefined,
            onShowStatusToast: () => undefined,
            onComponentUpdated: (detail, _origin, options) => {
              listMeta = detail.meta;
              if (!options?.listOnly) {
                selectedDetailProp = detail;
              }
              renderHarness();
            },
            session,
          }),
        );
      };

      const findCodeEditor = () =>
        findMiniElements(
          dom.container,
          (el) =>
            el.tagName === "TEXTAREA" &&
            el.getAttribute("data-testid") === "component-code-editor" &&
            el.getAttribute("aria-label") === "组件 TSX 源码编辑器",
        )[0];

      const setCodeEditorValue = (text: string) => {
        const editor = findCodeEditor();
        expect(editor).toBeDefined();
        if (!editor) return;
        const valueSetter = Object.getOwnPropertyDescriptor(MiniElement.prototype, "value")?.set;
        React.act(() => {
          editor.dispatchEvent(createMiniDispatchEvent("focusin", { bubbles: true }));
          valueSetter?.call(editor, text);
          editor.dispatchEvent(createMiniDispatchEvent("input", { bubbles: true }));
          editor.dispatchEvent(createMiniDispatchEvent("keyup", { bubbles: true }));
          editor.dispatchEvent(createMiniDispatchEvent("focusout", { bubbles: true }));
        });
      };

      const clickButtonByText = (label: string) => {
        const btn = findMiniElements(
          dom.container,
          (el) => el.tagName === "BUTTON" && el.textContent.includes(label),
        )[0];
        expect(btn).toBeDefined();
        React.act(() => {
          btn?.dispatchEvent(createMiniDispatchEvent("click", { bubbles: true }));
        });
      };

      const flushAct = async () => {
        await React.act(async () => {
          await Promise.all(pendingUpserts.splice(0, pendingUpserts.length));
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
        });
      };

      renderHarness();
      await flushAct();

      // 1. Trigger version conflict at v1 so "重新载入最新" appears
      clickButtonByText("保存组件");
      await flushAct();
      expect(dom.container.textContent).toContain("重新载入最新");

      // 2. Click reload with delayed get, and continue editing the v1 code draft before v2 resolves
      useDelayedGet = true;
      clickButtonByText("重新载入最新");
      await flushAct();

      const v1Draft = "export default function UserV1Draft() { return <div>v1 draft</div>; }\n";
      setCodeEditorValue(v1Draft);

      const latestV2 = await vault.getComponent("comp-same-reload", { session });
      expect(latestV2?.meta.version).toBe(2);
      await React.act(async () => {
        resolveDelayedGet(latestV2);
        await Promise.resolve();
        await Promise.resolve();
      });

      // Simulate App.tsx passing v2 down from list refresh while draft is still dirty
      selectedDetailProp = latestV2;
      renderHarness();
      await flushAct();

      expect(listMeta.version).toBe(2);
      expect(findCodeEditor()?.value).toBe(v1Draft);
      expect(dom.container.textContent).toContain("v1");
      expect(dom.container.textContent).toContain("重新载入后再保存");

      // 3. Clicking Save without confirming reload MUST send expectedVersion === 1 (NOT 2!) and preserve unseen v2 on disk
      clickButtonByText("保存组件");
      await flushAct();

      const lastSavePayload = upsertPayloads[upsertPayloads.length - 1];
      expect(lastSavePayload).toMatchObject({
        slug: "comp-same-reload",
        expectedVersion: 1,
        expectedInstanceUid: v1.meta.instanceUid,
        code: v1Draft,
      });
      const onDisk = await vault.getComponent("comp-same-reload", { session });
      expect(onDisk?.meta.version).toBe(2);
      expect(onDisk?.code).toBe(v2Code);

      // 4. Explicit reload without concurrent edits replaces draft cleanly with v2
      clickButtonByText("重新载入最新");
      await flushAct();
      await React.act(async () => {
        const deadline = Date.now() + 1000;
        while (findCodeEditor()?.value !== v2Code && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 10));
          await Promise.resolve();
        }
      });
      expect(findCodeEditor()?.value).toBe(v2Code);
      expect(dom.container.textContent).toContain("v2");
    } finally {
      vault.close();
      await fsp.rm(root, { recursive: true, force: true }).catch(() => undefined);
      dom.restore();
      resetSandboxPreviewRegistry();
    }
  });

  it("[R2-B6] same-component delayed AI adopt keeps draft-base lock pinned at v1 so editing mid-adopt cannot overwrite unseen AI v2 on disk", async () => {
    resetSandboxPreviewRegistry();
    const dom = setupMiniDom();
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-r2-b6-adopt-"));
    const vault = new VaultManager({ cacheRootOverride: path.join(root, "cache") });
    try {
      await vault.open(path.join(root, "vault"), {
        name: "R2-B6 Adopt Vault",
        createIfMissing: true,
      });
      const session = vault.getSessionRef();
      const v1 = await vault.upsertComponent({
        slug: "comp-same-adopt",
        name: "Same Adopt",
        category: "surfaces",
        code: "export default function AdoptV1() { return <div>v1</div>; }\n",
        createOnly: true,
        session,
      });

      const aiV2Code = "export default function AdoptAiV2() { return <div>unseen AI v2</div>; }\n";
      const aiEvents = new Set<(event: unknown) => void>();
      const upsertPayloads: UpsertComponentInput[] = [];
      const pendingOps: Promise<unknown>[] = [];
      let resolveAdopt!: () => Promise<ComponentDetail>;
      let selectedDetailProp: ComponentDetail | null = v1;
      let listMeta: ComponentMeta = v1.meta;

      const bridge = {
        vault: {
          getStatus: async () => vault.getStatus(),
        },
        secrets: {
          getAiKeyStatus: async () => ({ provider: "gemini", configured: true }),
        },
        inspirations: {
          list: async () => [],
        },
        ai: {
          getSettings: async () => ({ activeProvider: "gemini" }),
          updateSettings: async () => ({ activeProvider: "gemini" }),
        },
        events: {
          onVaultEvent: (listener: (event: unknown) => void) => {
            aiEvents.add(listener);
            return () => aiEvents.delete(listener);
          },
        },
        components: {
          compilePreview: vi.fn(async () => ({
            cacheKey: "5".repeat(64),
            previewUrl: `bower-sandbox://preview/${"5".repeat(64)}/index.html`,
            compiledAt: "2026-01-01T00:00:00.000Z",
            durationMs: 1,
            bundleBytes: 512,
            warnings: [],
          })),
          get: vi.fn(async (slug: string) => vault.getComponent(slug, { session })),
          upsert: vi.fn((input: UpsertComponentInput) => {
            upsertPayloads.push(input);
            const p = vault.upsertComponent(input);
            pendingOps.push(p.catch(() => undefined));
            return p;
          }),
          applyAiProposal: vi.fn(
            () =>
              new Promise<ComponentDetail>((resolve, reject) => {
                resolveAdopt = async () => {
                  try {
                    const saved = await vault.applyComponentAiProposal({
                      session,
                      slug: "comp-same-adopt",
                      mode: "update",
                      expectedVersion: 1,
                      expectedInstanceUid: v1.meta.instanceUid,
                      jobId: "job_same_adopt",
                      provider: "gemini",
                      model: "gemini-2.5-flash",
                      promptHash: "a".repeat(64),
                      promptVersion: "v1",
                      brief: "AI update",
                      proposal: {
                        summary: "AI v2",
                        code: aiV2Code,
                        runtimeDeps: ["react"],
                        aestheticTags: ["流畅"],
                        warnings: [],
                      },
                    });
                    resolve(saved);
                    return saved;
                  } catch (err) {
                    reject(err);
                    throw err;
                  }
                };
              }),
          ),
        },
      } as unknown as Partial<BowerHostBridge>;

      const renderHarness = () => {
        dom.mount(
          React.createElement(ComponentStudio, {
            component: selectedDetailProp,
            bridge,
            activeTaste: null,
            tasteOptions: [],
            activeTasteSlug: "",
            onSelectTasteSlug: () => undefined,
            onShowStatusToast: () => undefined,
            onComponentUpdated: (detail, _origin, options) => {
              listMeta = detail.meta;
              if (!options?.listOnly) {
                selectedDetailProp = detail;
              }
              renderHarness();
            },
            session,
          }),
        );
      };

      const findCodeEditor = () =>
        findMiniElements(
          dom.container,
          (el) =>
            el.tagName === "TEXTAREA" &&
            el.getAttribute("data-testid") === "component-code-editor" &&
            el.getAttribute("aria-label") === "组件 TSX 源码编辑器",
        )[0];

      const setCodeEditorValue = (text: string) => {
        const editor = findCodeEditor();
        expect(editor).toBeDefined();
        if (!editor) return;
        const valueSetter = Object.getOwnPropertyDescriptor(MiniElement.prototype, "value")?.set;
        React.act(() => {
          editor.dispatchEvent(createMiniDispatchEvent("focusin", { bubbles: true }));
          valueSetter?.call(editor, text);
          editor.dispatchEvent(createMiniDispatchEvent("input", { bubbles: true }));
          editor.dispatchEvent(createMiniDispatchEvent("keyup", { bubbles: true }));
          editor.dispatchEvent(createMiniDispatchEvent("focusout", { bubbles: true }));
        });
      };

      const clickButtonByText = (label: string) => {
        const btn = findMiniElements(
          dom.container,
          (el) => el.tagName === "BUTTON" && el.textContent.includes(label),
        )[0];
        expect(btn).toBeDefined();
        React.act(() => {
          btn?.dispatchEvent(createMiniDispatchEvent("click", { bubbles: true }));
        });
      };

      const flushAct = async () => {
        await React.act(async () => {
          await Promise.all(pendingOps.splice(0, pendingOps.length));
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
        });
      };

      renderHarness();
      await flushAct();

      await React.act(async () => {
        for (const listener of aiEvents) {
          listener({
            type: "ai:job:updated",
            vaultInstanceKey: session.vaultInstanceKey,
            vaultEpoch: session.vaultEpoch,
            ts: "2026-01-01T00:00:00.000Z",
            job: {
              jobId: "job_same_adopt",
              kind: "component-replication",
              status: "succeeded",
              provider: "gemini",
              model: "gemini-2.5-flash",
              vaultInstanceKey: session.vaultInstanceKey,
              vaultEpoch: session.vaultEpoch,
              targetIdOrSlug: "comp-same-adopt",
              targetInstanceUid: v1.meta.instanceUid,
              targetBaseVersion: 1,
              sourceInspirationIds: ["insp_01abcdef"],
              componentReplicationResult: {
                summary: "AI v2",
                code: aiV2Code,
                runtimeDeps: ["react"],
                aestheticTags: ["流畅"],
                warnings: [],
              },
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          });
        }
        await Promise.resolve();
        await Promise.resolve();
      });

      clickButtonByText("采纳存入我的组件库");
      await flushAct();

      const localDraft =
        "export default function UserLocalDraftDuringAdopt() { return <div>local draft</div>; }\n";
      setCodeEditorValue(localDraft);

      await React.act(async () => {
        await resolveAdopt();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(listMeta.version).toBe(2);
      expect(findCodeEditor()?.value).toBe(localDraft);
      expect(dom.container.textContent).toContain("重新载入后再保存");

      clickButtonByText("保存组件");
      await flushAct();

      const lastSavePayload = upsertPayloads[upsertPayloads.length - 1];
      expect(lastSavePayload).toMatchObject({
        slug: "comp-same-adopt",
        expectedVersion: 1,
        expectedInstanceUid: v1.meta.instanceUid,
        code: localDraft,
      });
      const onDisk = await vault.getComponent("comp-same-adopt", { session });
      expect(onDisk?.meta.version).toBe(2);
      expect(onDisk?.code).toBe(aiV2Code);
    } finally {
      vault.close();
      await fsp.rm(root, { recursive: true, force: true }).catch(() => undefined);
      dom.restore();
      resetSandboxPreviewRegistry();
    }
  });
});
