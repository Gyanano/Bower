import fs from "node:fs";
import path from "node:path";
import type { ComponentDetail, ComponentMeta, InspirationMeta } from "@bower/shared";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ComponentStudio } from "@/components/studio/ComponentStudio";

const RENDERER_ROOT = path.resolve(import.meta.dirname, "..");
const VALID_SHA = "a".repeat(64);

function makeMeta(overrides: Partial<ComponentMeta> = {}): ComponentMeta {
  return {
    slug: "studio-card",
    instanceUid: "0b9d5f1e-7a0a-4e2e-9e95-6a2f0f2a2c11",
    name: "磁吸光标按钮",
    category: "micro-interaction",
    framework: "react-tailwind",
    tasteSlug: "my-taste",
    sourceInspirationIds: [],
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

function makeDetail(): ComponentDetail {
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
  };
}

function makeInspiration(overrides: Partial<InspirationMeta> = {}): InspirationMeta {
  return {
    id: "insp_ref_01",
    blobSha256: VALID_SHA,
    mimeType: "image/png",
    ext: "png",
    sizeBytes: 204_800,
    width: 1200,
    height: 800,
    title: "Minimal Grid Card",
    notes: "hairline border with soft shadow",
    captureSource: "manual",
    boardSlugs: [],
    tags: ["minimal"],
    paletteOklch: ["oklch(0.55 0.2 255)"],
    status: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function renderStudio(props: Partial<React.ComponentProps<typeof ComponentStudio>> = {}) {
  return renderToStaticMarkup(
    React.createElement(ComponentStudio, {
      component: makeDetail(),
      bridge: null,
      activeTaste: null,
      tasteOptions: [],
      activeTasteSlug: "",
      onSelectTasteSlug: () => undefined,
      onShowStatusToast: () => undefined,
      ...props,
    }),
  );
}

describe("GYA-3 duplicate plus guard", () => {
  it("removes literal + prefixes from gallery and studio new-component controls", () => {
    const galleryPath = path.join(RENDERER_ROOT, "components/workbench/components-gallery.tsx");
    const studioPath = path.join(RENDERER_ROOT, "components/studio/ComponentStudio.tsx");
    const gallerySrc = fs.readFileSync(galleryPath, "utf8");
    const studioSrc = fs.readFileSync(studioPath, "utf8");

    expect(gallerySrc).toContain("<Plus");
    expect(gallerySrc).toContain("新建组件");
    expect(gallerySrc).not.toContain("+ 新建组件");
    expect(gallerySrc).not.toContain("+ + 新建组件");
    expect(studioSrc).not.toContain("+ 新建组件");
    expect(studioSrc).not.toContain("+ + 新建组件");

    const studioDir = path.join(RENDERER_ROOT, "components/studio");
    for (const entry of fs.readdirSync(studioDir)) {
      if (!/\.(ts|tsx)$/.test(entry)) continue;
      const content = fs.readFileSync(path.join(studioDir, entry), "utf8");
      expect(content, entry).not.toMatch(/\+ \+ 新建组件/);
    }
  });
});

describe("Studio 50/50 reference workspace", () => {
  it("auto-loads an incoming reference and opens the 50/50 layout with reference left and editor/preview stacked right", () => {
    const reference = makeInspiration({
      id: "insp_video_ref",
      mediaKind: "video",
      mimeType: "video/mp4",
      ext: "mp4",
      title: "Motion reference MP4",
    });
    const html = renderStudio({
      initialReferenceInspiration: reference,
      onOpenPublishDrawer: vi.fn(),
    });

    expect(html).toContain('data-testid="studio-workspace"');
    expect(html).toContain('data-compare="fifty-fifty"');
    expect(html).toContain('data-testid="studio-reference-pane"');
    expect(html).toContain("参考素材 · Motion reference MP4");
    expect(html).toContain("MP4 动态对照");
    expect(html).toContain("<video");
    expect(html).toContain("0.5×");
    expect(html).toContain("1×");
    expect(html).toContain("2×");
    expect(html).toContain("上一帧");
    expect(html).toContain("下一帧");
    expect(html).toContain("50/50 对照参考");
    expect(html).toContain('data-testid="studio-editor-pane"');
    expect(html).toContain('data-testid="studio-preview-pane"');
    expect(html).toContain("代码编辑器");
    expect(html).toContain("实时预览");
    expect(html).toContain('data-testid="component-code-editor"');
    expect(html).toContain("发布到社区");
    expect(html).toContain('data-testid="studio-open-publish"');

    const referenceIndex = html.indexOf('data-testid="studio-reference-pane"');
    const editorIndex = html.indexOf('data-testid="studio-editor-pane"');
    const previewIndex = html.indexOf('data-testid="studio-preview-pane"');
    expect(referenceIndex).toBeGreaterThanOrEqual(0);
    expect(editorIndex).toBeGreaterThan(referenceIndex);
    expect(previewIndex).toBeGreaterThan(editorIndex);

    const toggleMatch = /<button[^>]*data-testid="studio-compare-toggle"[^>]*>/.exec(html);
    expect(toggleMatch?.[0]).toContain('aria-pressed="true"');
    expect(toggleMatch?.[0]).not.toMatch(/\sdisabled=""/);
  });

  it("supports image high-definition comparison and keeps full workspace when compare is collapsed", () => {
    const imageHtml = renderStudio({
      initialReferenceInspiration: makeInspiration({ title: "Static reference image" }),
    });
    expect(imageHtml).toContain("图片高清对照");
    expect(imageHtml).toContain("1200 × 800");
    expect(imageHtml).toContain("<img");
    expect(imageHtml).toContain("参考素材 · Static reference image");

    const collapsedHtml = renderStudio();
    expect(collapsedHtml).toContain('data-testid="studio-workspace"');
    expect(collapsedHtml).toContain('data-compare="full"');
    expect(collapsedHtml).not.toContain('data-testid="studio-reference-pane"');
    expect(collapsedHtml).toContain('data-testid="studio-editor-pane"');
    expect(collapsedHtml).toContain('data-testid="studio-preview-pane"');
    const editorIndex = collapsedHtml.indexOf('data-testid="studio-editor-pane"');
    const previewIndex = collapsedHtml.indexOf('data-testid="studio-preview-pane"');
    expect(editorIndex).toBeGreaterThanOrEqual(0);
    expect(previewIndex).toBeGreaterThan(editorIndex);

    const collapsedToggle = /<button[^>]*data-testid="studio-compare-toggle"[^>]*>/.exec(
      collapsedHtml,
    );
    expect(collapsedToggle?.[0]).toContain('aria-pressed="false"');
    expect(collapsedToggle?.[0]).toMatch(/\sdisabled=""/);
  });

  it("renders the publish trigger only enabled when onOpenPublishDrawer is wired", () => {
    const wiredHtml = renderStudio({ onOpenPublishDrawer: vi.fn() });
    const wiredButton = /<button[^>]*data-testid="studio-open-publish"[^>]*>/.exec(wiredHtml);
    expect(wiredButton?.[0]).not.toMatch(/\sdisabled=""/);

    const unwiredHtml = renderStudio();
    const unwiredButton = /<button[^>]*data-testid="studio-open-publish"[^>]*>/.exec(unwiredHtml);
    expect(unwiredButton?.[0]).toMatch(/\sdisabled=""/);
  });

  it("still renders the empty-state reference comparison when no component is selected yet", () => {
    const html = renderToStaticMarkup(
      React.createElement(ComponentStudio, {
        component: null,
        bridge: null,
        activeTaste: null,
        tasteOptions: [],
        activeTasteSlug: "",
        onSelectTasteSlug: () => undefined,
        onShowStatusToast: () => undefined,
        initialReferenceInspiration: makeInspiration({ title: "Vault handoff reference" }),
      }),
    );
    expect(html).toContain('data-compare="fifty-fifty"');
    expect(html).toContain('data-testid="studio-reference-pane"');
    expect(html).toContain("Vault handoff reference");
    expect(html).toContain("50/50 对照参考");
  });
});
