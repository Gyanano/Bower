import {
  type BoardEntity,
  type ComponentMeta,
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
      code: [
        "export interface DemoActionBarProps {",
        "  title: string;",
        "  actionLabel?: string;",
        "  onAction?: () => void;",
        "}",
        "",
        'export function DemoActionBar({ title, actionLabel = "Apply", onAction }: DemoActionBarProps) {',
        "  return (",
        '    <div className="flex items-center justify-between gap-4 rounded-xl border border-black/10 bg-white/80 px-4 py-3 backdrop-blur-md">',
        '      <span className="text-sm font-medium text-neutral-900">{title}</span>',
        "      <button",
        '        type="button"',
        "        onClick={onAction}",
        '        className="rounded-full bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white"',
        "      >",
        "        {actionLabel}",
        "      </button>",
        "    </div>",
        "  );",
        "}",
        "",
      ].join("\n"),
    },
    {
      slug: "demo-editorial-card",
      name: "Demo Editorial Card",
      category: "surfaces",
      tasteSlug: STARTER_DEMO_TASTE_SLUG,
      sourceInspirationIds: ["demo-insp-01", "demo-insp-03"],
      code: [
        "export interface DemoEditorialCardProps {",
        "  eyebrow: string;",
        "  headline: string;",
        "  summary: string;",
        "}",
        "",
        "export function DemoEditorialCard({ eyebrow, headline, summary }: DemoEditorialCardProps) {",
        "  return (",
        '    <article className="rounded-2xl border border-black/10 bg-stone-50 p-6">',
        '      <p className="text-[11px] font-medium uppercase tracking-wider text-neutral-500">{eyebrow}</p>',
        '      <h3 className="mt-2 text-lg font-semibold text-neutral-900">{headline}</h3>',
        '      <p className="mt-2 text-sm leading-relaxed text-neutral-600">{summary}</p>',
        "    </article>",
        "  );",
        "}",
        "",
      ].join("\n"),
    },
    {
      slug: "demo-metric-card",
      name: "Demo Metric Card",
      category: "data-display",
      tasteSlug: STARTER_DEMO_TASTE_SLUG,
      sourceInspirationIds: ["demo-insp-02", "demo-insp-04"],
      code: [
        "export interface DemoMetricCardProps {",
        "  label: string;",
        "  value: string;",
        "  delta: string;",
        "}",
        "",
        "export function DemoMetricCard({ label, value, delta }: DemoMetricCardProps) {",
        "  return (",
        '    <div className="rounded-xl border border-black/10 bg-white p-4">',
        '      <div className="text-xs text-neutral-500">{label}</div>',
        '      <div className="mt-1 text-2xl font-semibold tracking-tight text-neutral-900">{value}</div>',
        '      <div className="mt-2 text-xs font-medium text-emerald-700">{delta}</div>',
        "    </div>",
        "  );",
        "}",
        "",
      ].join("\n"),
    },
  ];
}

export function buildDemoComponentMeta(
  seed: StarterDemoComponentSeed,
  timestamp: string,
): ComponentMeta {
  return {
    slug: seed.slug,
    name: seed.name,
    category: seed.category,
    framework: "react-tailwind",
    tasteSlug: seed.tasteSlug,
    sourceInspirationIds: [...seed.sourceInspirationIds],
    isStarterTemplate: true,
    isDemo: true,
    status: "canonical",
    version: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}
