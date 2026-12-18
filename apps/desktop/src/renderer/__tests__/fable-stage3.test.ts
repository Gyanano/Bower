import fs from "node:fs";
import path from "node:path";
import {
  type DesignTokensDtcg,
  deriveTasteTokens,
  type TasteDetail,
  type TasteManifest,
} from "@bower/shared";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { FableDnaPage } from "@/components/fable/FableDnaPage";
import { FableAccountPopover } from "@/components/fable/FableOverlays";
import { FableStudioPage } from "@/components/fable/FableStudioPage";
import type { InspirationViewItem } from "@/lib/host-bridge-adapter";
import { createInitialQuotaState, quotaStateFromProfile } from "@/lib/quota-state";
import { splitBounds } from "../components/fable/StudioSplitter";

const RENDERER_ROOT = path.resolve(import.meta.dirname, "..");
const SESSION = { vaultInstanceKey: "vault-stage3", vaultEpoch: 1 };

const TIMESTAMP = "2026-12-17T00:00:00.000Z";

function makeTaste(): TasteDetail {
  const manifest: TasteManifest = {
    slug: "bower-stage3-taste",
    instanceUid: "11111111-1111-4111-8111-111111111111",
    name: "Stage3 纸张调",
    summary: "从真实灵感素材提炼的个人设计规范",
    sourceInspirationIds: ["insp-01", "insp-02"],
    tags: ["stage3", "editorial"],
    version: 1,
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
  };
  const tokens: DesignTokensDtcg = deriveTasteTokens({
    paletteOklch: ["oklch(0.55 0.19 255)", "oklch(0.9 0.02 100)"],
    spacingScale: "balanced",
    radiusScale: "restrained",
    elevationScale: "glass",
    neutralWarmth: "neutral",
  }).tokens;
  return {
    manifest,
    tokens,
    designMd: "# Stage3 纸张调\n\n## Color\n\n- accent.primary: oklch(0.55 0.19 255)\n",
  };
}

function makeInspiration(id: string, title: string, sha: string): InspirationViewItem {
  return {
    id,
    instanceUid: `${id}-uid`,
    blobSha256: sha.repeat(64),
    mimeType: "image/png",
    ext: "png",
    sizeBytes: 2048,
    width: 960,
    height: 640,
    mediaKind: "image",
    title,
    notes: `${title} 的真实说明`,
    tags: ["editorial", "grid"],
    paletteOklch: ["oklch(0.96 0.01 90)", "oklch(0.55 0.19 255)"],
    paletteHex: ["#F3F2EE", "#2670DA"],
    dimensions: ["color", "layout"],
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
    status: "active",
    paletteHexValue: undefined,
  } as unknown as InspirationViewItem;
}

const DEMO_CODE = `export interface DemoMetricCardProps {
  label: string;
  value: string;
  delta: string;
}

export function DemoMetricCard({ label, value, delta }: DemoMetricCardProps) {
  return (
    <div className="rounded-xl border border-black/10 bg-white p-4">
      <div className="text-xs text-neutral-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold tracking-tight text-neutral-900">{value}</div>
      <div className="mt-2 text-xs font-medium text-emerald-700">{delta}</div>
    </div>
  );
}`;

describe("Fable 5.2 Stage 3 Taste DNA", () => {
  it("renders the Fable DNA layout backed by real taste tokens, references and DESIGN.md", () => {
    const taste = makeTaste();
    const inspirations = [
      makeInspiration("insp-01", "Alabaster Grid Editorial", "a"),
      makeInspiration("insp-02", "Terracotta Studio Specimen", "b"),
    ];
    const html = renderToStaticMarkup(
      React.createElement(FableDnaPage, {
        tastes: [taste.manifest],
        activeTaste: taste,
        activeTasteSession: SESSION,
        workspaceReady: true,
        activeTasteSlug: taste.manifest.slug,
        onSelectTasteSlug: () => undefined,
        allInspirations: inspirations,
        session: SESSION,
        getThumbUrl: (sha) => `bower-media://thumb/${sha}/240`,
        onSaveTaste: vi.fn(async () => undefined),
        onShowStatusToast: () => undefined,
        hostTheme: "dark",
      }),
    );
    expect(html).toContain('class="frame frame--dna');
    expect(html).toContain('data-token="bower-stage3-taste"');
    expect(html).toContain("来源素材");
    expect(html).toContain("2 张");
    expect(html).toContain("Alabaster Grid Editorial");
    expect(html).toContain("Terracotta Studio Specimen");
    expect(html).toContain("bower-media://thumb/");
    expect(html).toContain("活体样本");
    expect(html).toContain("页面");
    expect(html).toContain("应用");
    expect(html).toContain("组件");
    expect(html).toContain("DESIGN.md");
    expect(html).toContain("8 维");
    for (const label of ["色彩", "表面", "描边", "字体", "圆角", "间距", "层级", "动效"]) {
      expect(html, label).toContain(label);
    }
    expect(html).toContain("复制 DESIGN.md");
    expect(html).toContain("Cursor");
    expect(html).toContain("Claude Code");
    expect(html).toContain("Codex");
    expect(html).toContain("把灵感的秩序");
    expect(html).toContain("真实数据");
    expect(html).toContain("--x-accent:");
    expect(html).toContain('data-tone="light"');
    // Real tokens are reflected in the inspector summaries.
    const tasteVars = deriveTasteTokens({
      paletteOklch: ["oklch(0.55 0.19 255)", "oklch(0.9 0.02 100)"],
      spacingScale: "balanced",
      radiusScale: "restrained",
      elevationScale: "glass",
      neutralWarmth: "neutral",
    }).tokens;
    expect(html).toContain(String(tasteVars.radius.md?.$value));
    expect(html).toContain(String(tasteVars.spacing.md?.$value));
    expect(html).toContain(String(tasteVars.motion.base?.$value));
    // No prototype mock sample copy or fake author data leaked into the real page.
    for (const fake of ["岸声", "把一座海岸", "halfpixel", ["模", "拟", "登", "录"].join("")]) {
      expect(html).not.toContain(fake);
    }
  });

  it("shows a real empty state when there is no active Taste DNA yet", () => {
    const html = renderToStaticMarkup(
      React.createElement(FableDnaPage, {
        tastes: [],
        activeTaste: null,
        activeTasteSlug: "",
        onSelectTasteSlug: () => undefined,
        allInspirations: [],
        session: null,
        getThumbUrl: () => "",
        onSaveTaste: vi.fn(async () => undefined),
        onOpenVault: () => undefined,
        onShowStatusToast: () => undefined,
      }),
    );
    expect(html).toContain("还没有可用的 Taste DNA");
    expect(html).toContain("去暗房挑素材");
  });
});

describe("Fable 5.2 Stage 3 Component Studio 50/50", () => {
  it("renders the 50/50 Fable studio with real component, reference asset, readings and code editor", () => {
    const taste = makeTaste();
    const inspiration = makeInspiration("insp-01", "Alabaster Grid Editorial", "a");
    const detail = {
      meta: {
        slug: "demo-metric-card",
        instanceUid: "22222222-2222-4222-8222-222222222222",
        name: "Demo Metric Card",
        category: "data-display",
        framework: "react-tailwind" as const,
        tasteSlug: taste.manifest.slug,
        sourceInspirationIds: ["insp-01"],
        tags: ["metric"],
        status: "canonical" as const,
        version: 1,
        createdAt: TIMESTAMP,
        updatedAt: TIMESTAMP,
      },
      code: DEMO_CODE,
    };
    const html = renderToStaticMarkup(
      React.createElement(FableStudioPage, {
        tastes: [taste.manifest],
        activeTaste: taste,
        activeTasteSlug: taste.manifest.slug,
        onSelectTasteSlug: () => undefined,
        components: [detail.meta],
        selectedComponentSlug: detail.meta.slug,
        selectedComponent: detail,
        onSelectComponentSlug: () => undefined,
        onShowStatusToast: () => undefined,
        inspirations: [inspiration],
        session: SESSION,
        getThumbUrl: (sha) => `bower-media://thumb/${sha}/240`,
        getBlobUrl: (sha) => `bower-media://blob/${sha}`,
        onOpenPublishDrawer: () => undefined,
      }),
    );
    expect(html).toContain('data-testid="fable-studio-page"');
    expect(html).toContain('class="studio"');
    expect(html).toContain("参考");
    expect(html).toContain("Alabaster Grid Editorial");
    expect(html).toContain("bower-media://blob/");
    expect(html).toContain("你的组件");
    expect(html).toContain("1 个组件");
    expect(html).toContain("实时预览");
    expect(html).toContain("保存组件");
    expect(html).toContain("发布换次数");
    expect(html).toContain("fstudio__ruler");
    expect(html).toContain("对照读数");
    expect(html).toContain('aria-label="预览高度"');
    expect(html).toContain('aria-label="对照读数宽度"');
    expect(html).toContain("React + Tailwind");
    expect(html).toContain("DemoMetricCard.jsx");
    expect(html).toContain("React 和 Tailwind");
    expect(html).toContain("export function DemoMetricCard");
    expect(html).toContain('data-testid="fstudio-code-editor"');
    expect(html).toContain("实时预览");
    expect(html).not.toContain("液态开关");
  });

  it("ships the Fable DNA/Studio CSS and unified overlay theme in the Fable stylesheet index", () => {
    const index = fs.readFileSync(path.join(RENDERER_ROOT, "styles/fable/index.css"), "utf8");
    expect(index).toContain('@import "./dna.css";');
    expect(index).toContain('@import "./studio.css";');
    expect(index).toContain('@import "./overlays.css";');
    const studioCss = fs.readFileSync(path.join(RENDERER_ROOT, "styles/fable/studio.css"), "utf8");
    expect(studioCss).toContain("grid-template-columns: minmax(0, 1fr) minmax(0, 1fr)");
    expect(studioCss).toContain(
      "grid-template-rows: var(--preview-height, minmax(0, 47fr)) 8px 60px",
    );
    expect(studioCss).toContain(".fstudio__ruler");
    const dnaCss = fs.readFileSync(path.join(RENDERER_ROOT, "styles/fable/dna.css"), "utf8");
    expect(dnaCss).toContain(".frame--dna");
    expect(dnaCss).toContain(".refs__add");
    expect(dnaCss).toContain(".x-hero");
    const overlaysCss = fs.readFileSync(
      path.join(RENDERER_ROOT, "styles/fable/overlays.css"),
      "utf8",
    );
    expect(overlaysCss).toContain("body:has(.fable)");
    expect(overlaysCss).toContain("--bower-host-surface: var(--pop)");
    expect(overlaysCss).toContain('[data-bower-drawer="content"]');
    expect(overlaysCss).toContain('[data-testid="publish-component-drawer"]');
    expect(overlaysCss).toContain('[data-testid="quota-login-dialog"]');
    expect(overlaysCss).toContain(".fable-account-pop");
    const drawerSource = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/ui/drawer.tsx"),
      "utf8",
    );
    expect(drawerSource).toContain('data-bower-drawer="overlay"');
    expect(drawerSource).toContain('data-bower-drawer="content"');
    expect(drawerSource).toContain('data-bower-drawer="header"');
    expect(drawerSource).toContain('data-bower-drawer="body"');
    expect(drawerSource).toContain('data-bower-drawer="footer"');
  });
});

describe("Fable 5.2 Stage 3 Fable account overlay", () => {
  it("shows real quota/auth state with Fable buttons and no fake auth", () => {
    const pro = quotaStateFromProfile({
      id: "user-1",
      email: "maker@example.com",
      displayName: "Maker",
      tier: "pro",
      freeCopyQuota: 0,
      bonusQuota: 3,
    });
    const authedHtml = renderToStaticMarkup(
      React.createElement(FableAccountPopover, {
        quotaState: pro,
        authStatus: "authenticated",
        onClose: () => undefined,
        onLogout: () => undefined,
        onLogin: () => undefined,
        onOpenQuota: () => undefined,
      }),
    );
    expect(authedHtml).toContain("账号与配额");
    expect(authedHtml).toContain("Maker");
    expect(authedHtml).toContain("maker@example.com");
    expect(authedHtml).toContain("退出登录");
    expect(authedHtml).toContain("拿到更多次数");
    expect(authedHtml).toContain("早鸟 Pro");
    expect(authedHtml).toContain("保留");
    expect(authedHtml).not.toContain(["模", "拟", "登", "录"].join(""));

    const guest = createInitialQuotaState();
    const guestHtml = renderToStaticMarkup(
      React.createElement(FableAccountPopover, {
        quotaState: guest,
        authStatus: "unauthenticated",
        onClose: () => undefined,
        onLogout: () => undefined,
        onLogin: () => undefined,
        onOpenQuota: () => undefined,
      }),
    );
    expect(guestHtml).toContain("登录 / 注册 Bower");
    expect(guestHtml).toContain("用邮箱验证码、密码或 GitHub 登录");
    expect(guestHtml).not.toMatch(/Supabase|PKCE/i);
    expect(guestHtml).not.toContain(["模", "拟", "登", "录"].join(""));
  });
});

it("clamps each studio pane independently and restores default proportions", () => {
  expect(splitBounds("horizontal", 800, null)).toMatchObject({ min: 200, max: 620, current: 376 });
  expect(splitBounds("vertical", 960, null)).toMatchObject({ min: 260, max: 600, current: 480 });
  expect(splitBounds("vertical", 950, 1).current).toBe(590);
  expect(splitBounds("horizontal", 490, 0).current).toBe(200);
  expect(splitBounds("vertical", 600, 1)).toMatchObject({ min: 240, max: 240, current: 240 });
});
