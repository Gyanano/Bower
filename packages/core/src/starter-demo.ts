import {
  type BoardEntity,
  type ComponentMeta,
  type ComponentPreviewParams,
  type ComponentRuntimeDep,
  type DimensionTag,
  deriveTasteTokens,
  type TasteDetail,
} from "@bower/shared";
import sharp from "sharp";
import { SHARP_SAFE_OPTIONS } from "./palette.js";

export const STARTER_DEMO_BOARD_SLUG = "starter-demo";
export const STARTER_DEMO_TASTE_SLUG = "starter-demo-taste";
export const STARTER_DEMO_INSPIRATION_IDS = [
  "demo-insp-01",
  "demo-insp-02",
  "demo-insp-03",
  "demo-insp-04",
  "demo-insp-05",
] as const;
export const STARTER_DEMO_COMPONENT_SLUGS = [
  "demo-action-bar",
  "demo-editorial-card",
  "demo-metric-card",
] as const;

export const STARTER_DEMO_COMPONENT_UIDS: Record<
  (typeof STARTER_DEMO_COMPONENT_SLUGS)[number],
  string
> = {
  "demo-action-bar": "33333333-3333-4333-8333-333333333301",
  "demo-editorial-card": "33333333-3333-4333-8333-333333333302",
  "demo-metric-card": "33333333-3333-4333-8333-333333333303",
};

export const DEFAULT_PERSONAL_TASTE_SLUG = "my-taste";
export const DEFAULT_PERSONAL_TASTE_NAME = "我的审美";

export type StarterDemoInspirationId = (typeof STARTER_DEMO_INSPIRATION_IDS)[number];
export type StarterDemoImagesMap = Partial<Record<StarterDemoInspirationId, Uint8Array>>;

export interface StarterDemoInspirationSpec {
  id: StarterDemoInspirationId;
  title: string;
  notes: string;
  tags: string[];
  dimensions: DimensionTag[];
  paletteSeedRgb: readonly [number, number, number][];
}

export const STARTER_DEMO_INSPIRATION_SPECS: readonly StarterDemoInspirationSpec[] = [
  {
    id: "demo-insp-01",
    title: "Alabaster Grid Editorial",
    notes: "Warm paper canvas with restrained hairline grid and cobalt focal CTA.",
    tags: ["editorial", "grid", "light"],
    dimensions: ["layout", "color"],
    paletteSeedRgb: [
      [246, 244, 239],
      [28, 34, 48],
      [15, 110, 230],
      [212, 185, 138],
    ],
  },
  {
    id: "demo-insp-02",
    title: "Pro Display Slate Toolbar",
    notes: "High-contrast dark surface with luminous cyan accent and subtle rim light.",
    tags: ["dark", "toolbar", "glass"],
    dimensions: ["texture", "component"],
    paletteSeedRgb: [
      [18, 22, 28],
      [34, 42, 54],
      [56, 189, 248],
      [232, 238, 245],
    ],
  },
  {
    id: "demo-insp-03",
    title: "Terracotta Studio Specimen",
    notes: "Soft cream neutral paired with warm terracotta highlight and generous whitespace.",
    tags: ["warm", "specimen", "typography"],
    dimensions: ["color", "layout"],
    paletteSeedRgb: [
      [250, 245, 238],
      [209, 96, 61],
      [48, 38, 34],
      [228, 198, 168],
    ],
  },
  {
    id: "demo-insp-04",
    title: "Botanical Metric Bento",
    notes: "Balanced card rhythm with sage surface tint and deep forest ink.",
    tags: ["bento", "metric", "card"],
    dimensions: ["component", "layout"],
    paletteSeedRgb: [
      [242, 246, 241],
      [24, 92, 66],
      [134, 184, 152],
      [30, 40, 35],
    ],
  },
  {
    id: "demo-insp-05",
    title: "Luminous Citrus Action Pill",
    notes: "Cream yellow pill accent over crisp charcoal surface with instant dark-ink contrast.",
    tags: ["accent", "pill", "contrast"],
    dimensions: ["color", "component"],
    paletteSeedRgb: [
      [24, 24, 28],
      [253, 230, 138],
      [245, 245, 247],
      [92, 96, 112],
    ],
  },
];

async function createSolidTilePng(
  width: number,
  height: number,
  rgb: readonly [number, number, number],
): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: rgb[0], g: rgb[1], b: rgb[2] },
    },
    ...SHARP_SAFE_OPTIONS,
  })
    .png()
    .toBuffer();
}

async function renderSyntheticMultiBlockWebp(
  paletteSeedRgb: readonly [number, number, number][],
): Promise<Uint8Array> {
  const [bg, c1, c2, c3] = paletteSeedRgb;
  const base = bg ?? [245, 245, 247];
  const block1 = c1 ?? [20, 110, 230];
  const block2 = c2 ?? [210, 180, 130];
  const block3 = c3 ?? [40, 42, 48];

  const [tile1, tile2, tile3] = await Promise.all([
    createSolidTilePng(180, 180, block1),
    createSolidTilePng(140, 120, block2),
    createSolidTilePng(240, 60, block3),
  ]);

  const webp = await sharp({
    create: {
      width: 480,
      height: 360,
      channels: 3,
      background: { r: base[0], g: base[1], b: base[2] },
    },
    ...SHARP_SAFE_OPTIONS,
  })
    .composite([
      { input: tile1, left: 32, top: 36 },
      { input: tile2, left: 256, top: 48 },
      { input: tile3, left: 120, top: 256 },
    ])
    .webp({ quality: 84 })
    .toBuffer();

  return new Uint8Array(webp);
}

/**
 * Generates deterministic multi-color WebP fixtures for unit tests or fallback demo seeding.
 */
export async function generateDefaultStarterDemoImages(
  overrides?: StarterDemoImagesMap,
): Promise<Record<StarterDemoInspirationId, Uint8Array>> {
  const entries = await Promise.all(
    STARTER_DEMO_INSPIRATION_SPECS.map(async (spec) => {
      const provided = overrides?.[spec.id];
      const bytes = provided
        ? new Uint8Array(provided)
        : await renderSyntheticMultiBlockWebp(spec.paletteSeedRgb);
      return [spec.id, bytes] as const;
    }),
  );
  return Object.fromEntries(entries) as Record<StarterDemoInspirationId, Uint8Array>;
}

export interface StarterDemoComponentSeed {
  slug: (typeof STARTER_DEMO_COMPONENT_SLUGS)[number];
  name: string;
  category: string;
  tasteSlug: string;
  sourceInspirationIds: string[];
  summary: string;
  tags: string[];
  runtimeDeps: ComponentRuntimeDep[];
  previewParams: ComponentPreviewParams;
  code: string;
}

export function getStarterDemoBoardSeed(timestamp: string): BoardEntity {
  return {
    slug: STARTER_DEMO_BOARD_SLUG,
    name: "Starter Demo",
    description:
      "Curated visual starter collection — clear anytime without touching your personal inspirations.",
    isDemo: true,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export function getStarterDemoTasteSeed(
  timestamp: string,
  paletteOklch: readonly string[],
  renderDesignMd: (
    manifest: TasteDetail["manifest"],
    tokens: TasteDetail["tokens"],
    existingDesignMd?: string,
    customNotesOverride?: string,
  ) => string,
  instanceUid: string,
): TasteDetail {
  const derived = deriveTasteTokens({
    paletteOklch,
    spacingScale: "balanced",
    radiusScale: "restrained",
    elevationScale: "glass",
    neutralWarmth: "neutral",
  });

  const manifest: TasteDetail["manifest"] = {
    slug: STARTER_DEMO_TASTE_SLUG,
    instanceUid,
    name: "Starter Studio Taste",
    summary: "Balanced daylight surface grammar derived from the curated starter collection.",
    sourceInspirationIds: [...STARTER_DEMO_INSPIRATION_IDS],
    tags: ["starter", "balanced", "glass"],
    isDemo: true,
    version: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  const designMd = renderDesignMd(
    manifest,
    derived.tokens,
    undefined,
    [
      "## Personal Do",
      "",
      "- Keep focal action contrast >= 4.5:1 across light and dark surfaces",
      "- Preserve 1px hairline borders on glass containers",
      "",
      "## Personal Don't",
      "",
      "- Avoid stacking multiple competing accent hues in a single card",
      "",
    ].join("\n"),
  );

  return {
    manifest,
    tokens: derived.tokens,
    designMd,
  };
}

export function getStarterDemoComponentSeeds(): StarterDemoComponentSeed[] {
  return [
    {
      slug: "demo-action-bar",
      name: "Demo Action Bar",
      category: "navigation",
      tasteSlug: STARTER_DEMO_TASTE_SLUG,
      sourceInspirationIds: ["demo-insp-01", "demo-insp-05"],
      summary: "带发布确认态与草稿切换的高对比度悬浮指令栏",
      tags: ["toolbar", "action", "dark"],
      runtimeDeps: ["react"],
      previewParams: {
        viewport: { width: 720, height: 320 },
        background: "dark",
        scale: 1,
        defaultProps: {
          title: "Design System v3.2",
          subtitle: "4 tokens synced",
          actionLabel: "Publish",
          secondaryLabel: "Stage",
        },
        autoplay: true,
        respectReducedMotion: true,
      },
      code: [
        'import { useState } from "react";',
        "",
        "export interface DemoActionBarProps {",
        "  title?: string;",
        "  subtitle?: string;",
        "  actionLabel?: string;",
        "  secondaryLabel?: string;",
        "  onAction?: () => void;",
        "}",
        "",
        "export function DemoActionBar({",
        '  title = "Design System v3.2",',
        '  subtitle = "4 tokens synced",',
        '  actionLabel = "Publish",',
        '  secondaryLabel = "Stage",',
        "  onAction,",
        "}: DemoActionBarProps) {",
        "  const [published, setPublished] = useState(false);",
        "  const [revisions, setRevisions] = useState(4);",
        "",
        "  const handlePrimary = () => {",
        "    setPublished((prev) => !prev);",
        "    setRevisions((count) => count + 1);",
        "    onAction?.();",
        "  };",
        "",
        "  return (",
        '    <div className="w-full max-w-lg rounded-2xl border border-white/12 bg-zinc-900 px-4 py-3 text-zinc-100 shadow-2xl">',
        '      <div className="flex items-center justify-between gap-4">',
        '        <div className="flex min-w-0 items-center gap-3">',
        "          <span",
        "            className={`inline-flex h-2.5 w-2.5 shrink-0 rounded-full ${",
        '              published ? "bg-emerald-400" : "bg-amber-300"',
        "            }`}",
        "          />",
        '          <div className="min-w-0">',
        '            <div className="truncate text-sm font-semibold tracking-tight text-white">',
        "              {title}",
        "            </div>",
        '            <div className="truncate text-xs text-zinc-400">',
        '              {published ? "Live in production" : subtitle} · r{revisions}',
        "            </div>",
        "          </div>",
        "        </div>",
        '        <div className="flex shrink-0 items-center gap-2">',
        "          <button",
        '            type="button"',
        "            onClick={() => setPublished(false)}",
        '            className="cursor-pointer rounded-lg border border-white/12 bg-white/5 px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"',
        "          >",
        "            {secondaryLabel}",
        "          </button>",
        "          <button",
        '            type="button"',
        "            onClick={handlePrimary}",
        "            className={`cursor-pointer rounded-full px-4 py-1.5 text-xs font-semibold transition-colors ${",
        "              published",
        '                ? "bg-emerald-400 text-zinc-950 hover:bg-emerald-300"',
        '                : "bg-amber-200 text-zinc-950 hover:bg-amber-100"',
        "            }`}",
        "          >",
        '            {published ? "Published ✓" : actionLabel}',
        "          </button>",
        "        </div>",
        "      </div>",
        "    </div>",
        "  );",
        "}",
        "",
        "export default DemoActionBar;",
        "",
      ].join("\n"),
    },
    {
      slug: "demo-editorial-card",
      name: "Demo Editorial Card",
      category: "surfaces",
      tasteSlug: STARTER_DEMO_TASTE_SLUG,
      sourceInspirationIds: ["demo-insp-01", "demo-insp-03"],
      summary: "带收藏状态切换与版式密度预览的暖纸编辑感标本卡",
      tags: ["editorial", "surface", "light"],
      runtimeDeps: ["react"],
      previewParams: {
        viewport: { width: 720, height: 420 },
        background: "light",
        scale: 1,
        defaultProps: {
          eyebrow: "SPECIMEN 04 · TYPOGRAPHY",
          headline: "Quiet precision in spatial rhythm",
          summary:
            "Generous margins, restrained 8px corners, and calibrated hairline borders keep focus on the artwork.",
          tag: "Editorial",
        },
        autoplay: true,
        respectReducedMotion: true,
      },
      code: [
        'import { useState } from "react";',
        "",
        "export interface DemoEditorialCardProps {",
        "  eyebrow?: string;",
        "  headline?: string;",
        "  summary?: string;",
        "  tag?: string;",
        "}",
        "",
        "export function DemoEditorialCard({",
        '  eyebrow = "SPECIMEN 04 · TYPOGRAPHY",',
        '  headline = "Quiet precision in spatial rhythm",',
        '  summary = "Generous margins, restrained 8px corners, and calibrated hairline borders keep focus on the artwork.",',
        '  tag = "Editorial",',
        "}: DemoEditorialCardProps) {",
        "  const [saved, setSaved] = useState(false);",
        '  const [density, setDensity] = useState<"airy" | "compact">("airy");',
        "",
        "  return (",
        "    <article",
        "      className={`w-full max-w-md rounded-2xl border border-stone-900/12 bg-stone-50 text-stone-900 shadow-sm transition-colors ${",
        '        density === "airy" ? "p-6" : "p-4"',
        "      }`}",
        "    >",
        '      <div className="flex items-center justify-between gap-3">',
        '        <p className="font-mono text-[11px] font-medium uppercase tracking-widest text-stone-500">',
        "          {eyebrow}",
        "        </p>",
        '        <span className="rounded-full border border-stone-900/10 bg-white px-2.5 py-0.5 text-[11px] font-medium text-stone-700">',
        "          {tag}",
        "        </span>",
        "      </div>",
        '      <h3 className="mt-3 text-xl font-semibold leading-snug tracking-tight text-stone-950">',
        "        {headline}",
        "      </h3>",
        '      <p className="mt-2.5 text-sm leading-relaxed text-stone-600">{summary}</p>',
        '      <div className="mt-5 flex items-center justify-between border-t border-stone-900/10 pt-3.5">',
        "        <button",
        '          type="button"',
        '          onClick={() => setDensity((prev) => (prev === "airy" ? "compact" : "airy"))}',
        '          className="cursor-pointer rounded-md border border-stone-900/12 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 transition-colors hover:bg-stone-100"',
        "        >",
        '          {density === "airy" ? "呼吸间距" : "紧凑间距"}',
        "        </button>",
        "        <button",
        '          type="button"',
        "          onClick={() => setSaved((prev) => !prev)}",
        "          className={`cursor-pointer rounded-lg px-3 py-1 text-xs font-semibold transition-colors ${",
        "            saved",
        '              ? "bg-blue-950 text-white"',
        '              : "bg-blue-700 text-white hover:bg-blue-800"',
        "          }`}",
        "        >",
        '          {saved ? "已收藏标本 ✓" : "收藏此标本"}',
        "        </button>",
        "      </div>",
        "    </article>",
        "  );",
        "}",
        "",
        "export default DemoEditorialCard;",
        "",
      ].join("\n"),
    },
    {
      slug: "demo-metric-card",
      name: "Demo Metric Card",
      category: "data-display",
      tasteSlug: STARTER_DEMO_TASTE_SLUG,
      sourceInspirationIds: ["demo-insp-02", "demo-insp-04"],
      summary: "支持时间窗切换与动态迷你柱状图的暗色摄影棚指标卡",
      tags: ["metric", "telemetry", "dark"],
      runtimeDeps: ["react"],
      previewParams: {
        viewport: { width: 720, height: 380 },
        background: "dark",
        scale: 1,
        defaultProps: {
          label: "Frame Stability",
          value: "141.2",
          unit: "FPS",
          delta: "+18.4%",
        },
        autoplay: true,
        respectReducedMotion: true,
      },
      code: [
        'import { useState } from "react";',
        "",
        "export interface DemoMetricCardProps {",
        "  label?: string;",
        "  value?: string;",
        "  unit?: string;",
        "  delta?: string;",
        "}",
        "",
        "const SERIES = {",
        '  "24H": { value: "141.2", delta: "+18.4%", bars: [42, 64, 58, 78, 72, 92, 86, 100] },',
        '  "7D": { value: "136.8", delta: "+12.1%", bars: [55, 48, 70, 66, 82, 74, 88, 94] },',
        '  "30D": { value: "129.4", delta: "+9.6%", bars: [36, 44, 52, 60, 68, 75, 81, 86] },',
        "} as const;",
        "",
        "export function DemoMetricCard({",
        '  label = "Frame Stability",',
        "  value,",
        '  unit = "FPS",',
        "  delta,",
        "}: DemoMetricCardProps) {",
        '  const [windowKey, setWindowKey] = useState<"24H" | "7D" | "30D">("24H");',
        "  const active = SERIES[windowKey];",
        '  const shownValue = windowKey === "24H" && value ? value : active.value;',
        '  const shownDelta = windowKey === "24H" && delta ? delta : active.delta;',
        "",
        "  return (",
        '    <div className="w-full max-w-sm rounded-2xl border border-white/12 bg-zinc-950 p-5 text-zinc-100 shadow-2xl">',
        '      <div className="flex items-center justify-between gap-2">',
        '        <span className="text-xs font-medium tracking-wide text-zinc-400">{label}</span>',
        '        <div className="inline-flex rounded-lg border border-white/10 bg-zinc-900 p-0.5">',
        '          {(["24H", "7D", "30D"] as const).map((key) => (',
        "            <button",
        "              key={key}",
        '              type="button"',
        "              onClick={() => setWindowKey(key)}",
        "              className={`cursor-pointer rounded-md px-2 py-0.5 font-mono text-[11px] font-medium transition-colors ${",
        "                windowKey === key",
        '                  ? "bg-sky-400/20 text-sky-300"',
        '                  : "text-zinc-400 hover:text-zinc-200"',
        "              }`}",
        "            >",
        "              {key}",
        "            </button>",
        "          ))}",
        "        </div>",
        "      </div>",
        '      <div className="mt-4 flex items-baseline gap-2">',
        '        <span className="font-mono text-3xl font-semibold tracking-tight text-white">',
        "          {shownValue}",
        "        </span>",
        '        <span className="font-mono text-xs font-medium text-zinc-400">{unit}</span>',
        '        <span className="ml-auto rounded-md bg-emerald-400/15 px-2 py-0.5 font-mono text-xs font-medium text-emerald-300">',
        "          {shownDelta}",
        "        </span>",
        "      </div>",
        '      <div className="mt-5 flex h-12 items-end gap-1.5">',
        "        {active.bars.map((height, idx) => (",
        "          <div",
        "            key={idx}",
        "            className={`flex-1 rounded-sm transition-colors ${",
        '              idx === active.bars.length - 1 ? "bg-sky-400" : "bg-sky-400/30"',
        "            }`}",
        '            style={{ height: String(height) + "%" }}',
        "          />",
        "        ))}",
        "      </div>",
        "    </div>",
        "  );",
        "}",
        "",
        "export default DemoMetricCard;",
        "",
      ].join("\n"),
    },
  ];
}

export function resolveStarterDemoComponentInstanceUid(
  meta: Pick<ComponentMeta, "slug" | "isDemo">,
): string | undefined {
  if (meta.isDemo !== true) {
    return undefined;
  }
  return (STARTER_DEMO_COMPONENT_UIDS as Record<string, string | undefined>)[meta.slug];
}

export function buildDemoComponentMeta(
  seed: StarterDemoComponentSeed,
  timestamp: string,
): ComponentMeta {
  return {
    slug: seed.slug,
    instanceUid: STARTER_DEMO_COMPONENT_UIDS[seed.slug],
    name: seed.name,
    category: seed.category,
    framework: "react-tailwind",
    tasteSlug: seed.tasteSlug,
    sourceInspirationIds: [...seed.sourceInspirationIds],
    summary: seed.summary,
    tags: [...seed.tags],
    origin: "starter",
    runtimeDeps: [...seed.runtimeDeps],
    previewParams: seed.previewParams,
    isStarterTemplate: true,
    isDemo: true,
    status: "canonical",
    version: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}
