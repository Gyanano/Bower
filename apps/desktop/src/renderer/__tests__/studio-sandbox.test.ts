import fs from "node:fs";
import path from "node:path";
import type { ComponentDetail, ComponentMeta } from "@bower/shared";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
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
import { findMiniElements, MiniIFrameElement, setupMiniDom } from "./mini-dom-harness";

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
