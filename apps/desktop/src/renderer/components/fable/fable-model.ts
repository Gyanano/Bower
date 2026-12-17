import { deriveTasteTokens } from "@bower/shared";
import type { InspirationViewItem } from "@/lib/host-bridge-adapter";
import {
  type ColorPick,
  type ColorSignature,
  clamp,
  colorMatch,
  cx,
  hexToOklch,
  type Oklch,
  oklchToHex,
  type PaletteEntry,
  signatureFromPalette,
} from "./fable-color";

export type FableKind = "web" | "photo" | "gif" | "mp4";
export type FableShape = "wide" | "tall" | "square" | "long";

export const KIND: Record<FableKind, string> = {
  web: "网页截图",
  photo: "图片",
  gif: "GIF",
  mp4: "视频",
};

export const SHAPE: Record<FableShape, string> = {
  wide: "横图",
  tall: "竖图",
  square: "方图",
  long: "长截图",
};

export const SHAPE_ORDER: FableShape[] = ["wide", "tall", "square", "long"];
export const KIND_ORDER: FableKind[] = ["web", "photo", "gif", "mp4"];

export interface FableAsset {
  readonly id: string;
  readonly item: InspirationViewItem;
  readonly name: string;
  readonly kind: FableKind;
  readonly mediaKind: "image" | "gif" | "video";
  readonly folders: readonly string[];
  readonly folder: string | null;
  readonly tags: readonly string[];
  readonly added: number;
  readonly bytes: number;
  readonly w: number;
  readonly h: number;
  readonly dur: number;
  readonly source: string | null;
  readonly sourceUrl: string | null;
  readonly palette: readonly PaletteEntry[];
  readonly signature: ColorSignature;
  readonly note: string;
  readonly deleted: boolean;
  readonly thumbUrl: string;
  readonly blobUrl: string;
}

export interface FableWallSource {
  getThumbUrl: (sha256: string, size?: 96 | 240 | 480 | 960) => string;
  getBlobUrl: (sha256: string) => string;
}

const SHARE_WEIGHTS = [1, 0.68, 0.46, 0.3, 0.2, 0.12];

export function normalizeHex(color: string): string {
  const raw = color.trim();
  if (/^#[0-9a-f]{6}$/i.test(raw)) return raw.toUpperCase();
  if (/^#[0-9a-f]{3}$/i.test(raw)) {
    return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`.toUpperCase();
  }
  if (/^oklch\(/i.test(raw)) {
    const parsed = parseOklch(raw);
    if (parsed) return oklchToHex(parsed.L, parsed.C, parsed.H);
  }
  return "#8C929A";
}

function parseOklch(raw: string): { L: number; C: number; H: number } | null {
  const m = /oklch\(\s*([\d.]+%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?(?:\s*\/\s*[\d.]+%?)?\s*\)/i.exec(
    raw.trim(),
  );
  if (!m) return null;
  const lToken = m[1] ?? "0";
  const cToken = m[2] ?? "0";
  const hToken = m[3] ?? "0";
  const lRaw = lToken.endsWith("%") ? Number.parseFloat(lToken) / 100 : Number.parseFloat(lToken);
  const c = Number.parseFloat(cToken);
  const h = Number.parseFloat(hToken);
  if (![lRaw, c, h].every(Number.isFinite)) return null;
  return { L: lRaw, C: c, H: h };
}

function buildPalette(item: InspirationViewItem): PaletteEntry[] {
  const rawColors =
    item.paletteHex && item.paletteHex.length > 0
      ? item.paletteHex
      : (item.paletteOklch ?? []).map((entry) => {
          const parsed = parseOklch(entry);
          return parsed ? oklchToHex(parsed.L, parsed.C, parsed.H) : "#8C929A";
        });
  const unique: string[] = [];
  for (const color of rawColors) {
    const hex = normalizeHex(color);
    if (!unique.includes(hex)) unique.push(hex);
    if (unique.length >= 6) break;
  }
  const weights = unique.map((_, i) => SHARE_WEIGHTS[i] ?? 0.1);
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  return unique.map((hex, i) => ({
    hex,
    oklch: hexToOklch(hex),
    share: (weights[i] ?? 0.1) / total,
  }));
}

export function resolveFableKind(item: InspirationViewItem): {
  kind: FableKind;
  mediaKind: "image" | "gif" | "video";
} {
  const mk =
    item.mediaKind ??
    (item.mimeType === "video/mp4" ||
    item.mimeType === "video/webm" ||
    item.ext === "mp4" ||
    item.ext === "webm"
      ? "video"
      : item.mimeType === "image/gif" || item.ext === "gif"
        ? "gif"
        : "image");
  if (mk === "video") return { kind: "mp4", mediaKind: "video" };
  if (mk === "gif") return { kind: "gif", mediaKind: "gif" };
  // Items clipped from a web page are real web screenshots; plain images stay images.
  if (item.sourcePageUrl) return { kind: "web", mediaKind: "image" };
  return { kind: "photo", mediaKind: "image" };
}

export function toFableAsset(item: InspirationViewItem, source: FableWallSource): FableAsset {
  const { kind, mediaKind } = resolveFableKind(item);
  const w = item.width && item.width > 0 ? item.width : 1600;
  const h = item.height && item.height > 0 ? item.height : 1200;
  const palette = buildPalette(item);
  let sourceUrl: string | null = null;
  try {
    if (item.sourcePageUrl) sourceUrl = new URL(item.sourcePageUrl).hostname.replace(/^www\./, "");
  } catch {
    sourceUrl = null;
  }
  if (!sourceUrl && item.sourceImageUrl) {
    try {
      sourceUrl = new URL(item.sourceImageUrl).hostname.replace(/^www\./, "");
    } catch {
      sourceUrl = null;
    }
  }
  return {
    id: item.id,
    item,
    name: item.title || "未命名素材",
    kind,
    mediaKind,
    folders: item.boardSlugs ?? [],
    folder: item.boardSlugs?.[0] ?? null,
    tags: item.tags ?? [],
    added: Number.isFinite(Date.parse(item.createdAt)) ? Date.parse(item.createdAt) : Date.now(),
    bytes: item.sizeBytes,
    w,
    h,
    dur: item.durationMs ? item.durationMs / 1000 : 0,
    source: sourceUrl,
    sourceUrl: item.sourcePageUrl ?? item.sourceImageUrl ?? null,
    palette,
    signature: signatureFromPalette(palette),
    note: item.notes ?? "",
    deleted: Boolean(item.trashedAt),
    thumbUrl: source.getThumbUrl(item.blobSha256, 480),
    blobUrl: source.getBlobUrl(item.blobSha256),
  };
}

/** Keep object identity stable per id + updatedAt so memoized tiles stay calm. */
export function mapFableAssets(
  items: readonly InspirationViewItem[],
  source: FableWallSource,
  prev?: ReadonlyMap<string, { asset: FableAsset; updatedAt: string; sha: string }>,
): FableAsset[] {
  return items.map((item) => {
    const cached = prev?.get(item.id);
    if (cached && cached.updatedAt === item.updatedAt && cached.sha === item.blobSha256) {
      return cached.asset;
    }
    return toFableAsset(item, source);
  });
}

export const isMotion = (asset: Pick<FableAsset, "mediaKind">): boolean =>
  asset.mediaKind === "gif" || asset.mediaKind === "video";

export const isLong = (asset: Pick<FableAsset, "w" | "h" | "mediaKind">): boolean =>
  asset.mediaKind === "image" && asset.w / asset.h < 0.7;

export function shapeOf(asset: Pick<FableAsset, "w" | "h">): FableShape {
  const ratio = asset.w / asset.h;
  if (ratio < 0.6) return "long";
  if (ratio < 0.92) return "tall";
  if (ratio > 1.1) return "wide";
  return "square";
}

export const aspectOf = (asset: Pick<FableAsset, "w" | "h">): number =>
  clamp(asset.w / asset.h, 0.74, 1.9);

export function durationOf(asset: Pick<FableAsset, "dur">): number {
  return asset.dur > 0 ? asset.dur : 0;
}

/** Spectrum order: neutrals dark to light first, then hues. */
export function hueRank(asset: FableAsset): number {
  const s = asset.signature;
  return s.neutral ? s.l : 2 + ((s.h + 335) % 360) / 360 + s.l * 0.02;
}

export const DAY = 86_400_000;

export interface FableFilters {
  text: string;
  color: ColorPick | null;
  kind: FableKind[];
  shape: FableShape[];
  since: number;
}

export const NO_FILTERS: FableFilters = {
  text: "",
  color: null,
  kind: [],
  shape: [],
  since: 0,
};

export function isFiltered(filters: FableFilters, tags: readonly string[]): boolean {
  return Boolean(
    filters.text ||
      filters.color ||
      filters.kind.length ||
      filters.shape.length ||
      filters.since ||
      tags.length,
  );
}

export const matchText = (asset: FableAsset, text: string): boolean => {
  const hay = [asset.name, ...asset.tags, KIND[asset.kind], asset.source ?? "", asset.note]
    .join(" ")
    .toLowerCase();
  return text
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => hay.includes(word));
};

export type FableSort = "new" | "hue" | "size" | "name";

export function filterAssets(
  list: readonly FableAsset[],
  options: {
    filters: FableFilters;
    tags: readonly string[];
    sort: FableSort;
    now?: number;
  },
): FableAsset[] {
  const { filters, tags, sort } = options;
  const now = options.now ?? Date.now();
  const out = list.filter(
    (asset) =>
      (!filters.text || matchText(asset, filters.text)) &&
      (!filters.kind.length || filters.kind.includes(asset.kind)) &&
      (!filters.shape.length || filters.shape.includes(shapeOf(asset))) &&
      (!filters.since || now - asset.added < filters.since * DAY) &&
      tags.every((tag) => asset.tags.includes(tag)),
  );
  const sorters: Record<FableSort, (a: FableAsset, b: FableAsset) => number> = {
    new: (a, b) => b.added - a.added,
    name: (a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"),
    hue: (a, b) => hueRank(a) - hueRank(b),
    size: (a, b) => b.bytes - a.bytes,
  };
  out.sort(sorters[sort]);
  if (filters.color) {
    const pick = filters.color;
    return out
      .map((asset) => [asset, colorMatch(asset.palette, pick, asset.signature)] as const)
      .filter(([, hit]) => Boolean(hit))
      .sort((a, b) => (b[1]?.score ?? 0) - (a[1]?.score ?? 0))
      .map(([asset]) => asset);
  }
  return out;
}

export interface FableFolderNode {
  board: { slug: string; name: string; parentId: string | null | undefined };
  children: FableFolderNode[];
  family: Set<string>;
}

export function folderFamily(
  boards: ReadonlyArray<{ slug: string; parentId?: string | null }>,
  id: string,
): Set<string> {
  const ids = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const board of boards) {
      if (board.parentId && ids.has(board.parentId) && !ids.has(board.slug)) {
        ids.add(board.slug);
        grew = true;
      }
    }
  }
  return ids;
}

export function assetsInScope(
  assets: readonly FableAsset[],
  scope: FableScope,
  boards: ReadonlyArray<{ slug: string; parentId?: string | null }>,
): FableAsset[] {
  if (scope.type === "trash") return assets.filter((a) => a.deleted);
  const live = assets.filter((a) => !a.deleted);
  if (scope.type === "smart") {
    switch (scope.id) {
      case "recent":
        return live.filter((a) => Date.now() - a.added < 7 * DAY);
      case "motion":
        return live.filter((a) => isMotion(a));
      case "unfiled":
        return live.filter((a) => !a.folder);
      case "untagged":
        return live.filter((a) => a.tags.length === 0);
      default:
        return live;
    }
  }
  if (scope.type === "folder") {
    const family = folderFamily(boards, scope.id);
    return live.filter((a) => a.folders.some((f) => family.has(f)));
  }
  if (scope.type === "tag") {
    return live.filter((a) => a.tags.includes(scope.id));
  }
  return live;
}

export type FableScope =
  | { type: "smart"; id: "all" | "recent" | "motion" | "unfiled" | "untagged" }
  | { type: "folder"; id: string }
  | { type: "tag"; id: string }
  | { type: "trash"; id: "trash" };

export const SMART: ReadonlyArray<{
  id: "all" | "recent" | "motion" | "unfiled" | "untagged";
  name: string;
  icon: string;
}> = [
  { id: "all", name: "全部素材", icon: "all" },
  { id: "recent", name: "本周新增", icon: "recent" },
  { id: "motion", name: "微交互动效", icon: "motion" },
  { id: "unfiled", name: "未分类", icon: "tray" },
  { id: "untagged", name: "无标签", icon: "untagged" },
];

/* ---------- Wall layout (deterministic, pure, testable) ---------- */

export const WALL_GAP = 8;
export const WALL_PAD = 12;

export interface WallBox {
  asset: FableAsset;
  x: number;
  y: number;
  w: number;
  h: number;
}

export function layoutRows(
  assets: readonly FableAsset[],
  width: number,
  target: number,
): { boxes: WallBox[]; height: number } {
  const boxes: WallBox[] = [];
  let row: FableAsset[] = [];
  let sum = 0;
  let y = 0;
  const usable = Math.max(width, 1);
  const heightOf = (n: number, s: number) => (usable - WALL_GAP * (n - 1)) / Math.max(s, 0.001);
  const flush = (height: number, full: boolean) => {
    let x = 0;
    row.forEach((asset, i) => {
      const w = full && i === row.length - 1 ? usable - x : Math.round(aspectOf(asset) * height);
      boxes.push({
        asset,
        x,
        y,
        w,
        h: Math.round(height),
      });
      x += w + WALL_GAP;
    });
    y += Math.round(height) + WALL_GAP;
    row = [];
    sum = 0;
  };
  for (const asset of assets) {
    const ar = aspectOf(asset);
    const next = heightOf(row.length + 1, sum + ar);
    if (row.length && next < target && heightOf(row.length, sum) - target < target - next) {
      flush(heightOf(row.length, sum), true);
    }
    row.push(asset);
    sum += ar;
    const h = heightOf(row.length, sum);
    if (h <= target) flush(h, true);
  }
  if (row.length) flush(Math.min(target, heightOf(row.length, sum)), false);
  return { boxes, height: Math.max(0, y - WALL_GAP) };
}

export function layoutColumns(
  assets: readonly FableAsset[],
  width: number,
  target: number,
): { boxes: WallBox[]; height: number } {
  const usable = Math.max(width, 1);
  const n = Math.max(1, Math.round((usable + WALL_GAP) / (target * 1.15 + WALL_GAP)));
  const colW = (usable - WALL_GAP * (n - 1)) / n;
  const tops = Array(n).fill(0) as number[];
  const boxes = assets.map((asset) => {
    const c = tops.indexOf(Math.min(...tops));
    const h = Math.round(colW / clamp(asset.w / asset.h, 0.5, 2.2));
    const top = tops[c] ?? 0;
    const box: WallBox = {
      asset,
      x: Math.round(c * (colW + WALL_GAP)),
      y: top,
      w: Math.round(colW),
      h,
    };
    tops[c] = top + h + WALL_GAP;
    return box;
  });
  return { boxes, height: Math.max(0, Math.max(0, ...tops) - WALL_GAP) };
}

export function neighbour(
  boxes: readonly WallBox[],
  id: string | null,
  key: string,
): string | undefined {
  if (boxes.length === 0) return undefined;
  const i = boxes.findIndex((b) => b.asset.id === id);
  if (i < 0) return boxes[0]?.asset.id;
  if (key === "ArrowLeft") return boxes[Math.max(0, i - 1)]?.asset.id;
  if (key === "ArrowRight") return boxes[Math.min(boxes.length - 1, i + 1)]?.asset.id;
  const from = boxes[i];
  if (!from) return boxes[0]?.asset.id;
  const cx0 = from.x + from.w / 2;
  const down = key === "ArrowDown";
  let best: WallBox | null = null;
  let score = Number.POSITIVE_INFINITY;
  for (const b of boxes) {
    const dy = down ? b.y - (from.y + from.h) : from.y - (b.y + b.h);
    if (dy < -1) continue;
    const s = dy * 3 + Math.abs(b.x + b.w / 2 - cx0);
    if (s < score) {
      score = s;
      best = b;
    }
  }
  return (best ?? from).asset.id;
}

/* ---------- Formatting ---------- */

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 KB";
  if (n > 1_048_576) return `${(n / 1_048_576).toFixed(1)} MB`;
  return `${Math.round(n / 1024)} KB`;
}

export function formatDate(ts: number): string {
  const days = Math.floor(
    (new Date().setHours(0, 0, 0, 0) - new Date(ts).setHours(0, 0, 0, 0)) / DAY,
  );
  if (days <= 0) return "今天";
  if (days === 1) return "昨天";
  if (days < 7) return `${days} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0.0";
  return seconds >= 10 ? seconds.toFixed(0) : seconds.toFixed(1);
}

/* ---------- Aesthetic readout (real palette + core DNA engine) ---------- */

export const DIMENSIONS = [
  { id: "color", zh: "色彩", en: "Color" },
  { id: "surface", zh: "表面", en: "Surface" },
  { id: "border", zh: "描边", en: "Border" },
  { id: "type", zh: "字体", en: "Typography" },
  { id: "radius", zh: "圆角", en: "Radius" },
  { id: "space", zh: "间距", en: "Spacing" },
  { id: "elev", zh: "层级", en: "Elevation" },
  { id: "motion", zh: "动效", en: "Motion" },
] as const;

export type FableDimensionId = (typeof DIMENSIONS)[number]["id"];

export interface DimRead {
  text: string;
  p: Record<string, number | readonly number[]>;
  colors?: string[];
}

export function readDims(asset: FableAsset): Partial<Record<FableDimensionId, DimRead>> {
  const out: Partial<Record<FableDimensionId, DimRead>> = {};
  if (asset.palette.length === 0) {
    if (isMotion(asset) && asset.dur > 0) {
      out.motion = {
        text: `${Math.round(asset.dur * 1000)} ms`,
        p: { duration: Math.round(asset.dur * 1000), ease: [0.16, 1, 0.3, 1] },
      };
    }
    return out;
  }
  const sig = asset.signature;
  const byLight = [...asset.palette].sort((a, b) => a.oklch.l - b.oklch.l).map((p) => p.hex);
  const tones = asset.palette.map((p) => p.oklch.l).sort((a, b) => a - b);
  const darkest = tones[0] ?? 0;
  const lightest = tones[tones.length - 1] ?? 0;
  const step = tones.length > 1 ? (lightest - darkest) / (tones.length - 1) : 0;

  out.color = {
    text: sig.hex,
    p: { hue: sig.h, chroma: sig.c, light: sig.l },
    colors: [byLight[0] ?? sig.hex, sig.hex, byLight[byLight.length - 1] ?? sig.hex],
  };
  out.surface = {
    text: `${tones.length} 阶，差 ${Math.round((lightest - darkest) * 100)}%`,
    p: { step: clamp(step * 20, 1, 6) },
  };

  // Everything else is calculated by the real core DNA token engine from the same palette.
  const dna = deriveTasteTokens({ paletteOklch: asset.item.paletteOklch ?? [] }).tokens;
  const border = dna.border["hairline"]?.$value;
  if (typeof border === "string") {
    out.border = { text: border, p: { line: 1 } };
  }
  const bodyType = dna.typography["body"]?.$value;
  const weight =
    dna.typography["weight.medium"]?.$value ?? dna.typography["weight.regular"]?.$value;
  if (typeof bodyType === "string") {
    const sizeMatch = /(\d+(?:\.\d+)?)px(?:\s*\/\s*(\d+(?:\.\d+)?))?/.exec(bodyType);
    const size = sizeMatch ? Number(sizeMatch[1]) : 14;
    const explicitLine = sizeMatch?.[2] ? Number(sizeMatch[2]) : 0;
    const lineRatio = explicitLine > 0 ? explicitLine : 1.55;
    const w =
      typeof weight === "number" || typeof weight === "string" ? Number(weight) || 400 : 400;
    out.type = {
      text: `${w} ${Math.round(size)} px，${lineRatio.toFixed(2)} 倍`,
      p: { weight: w, size },
    };
  }
  const radius = dna.radius["base"]?.$value;
  if (typeof radius === "string") {
    out.radius = { text: radius, p: { radius: Number.parseFloat(radius) || 6 } };
  }
  const grid = dna.spacing["grid"]?.$value;
  if (typeof grid === "string") {
    out.space = { text: `${grid} 网格`, p: { unit: Number.parseFloat(grid) || 4 } };
  }
  const depth = dna.elevation["depth"]?.$value;
  const card = dna.elevation["card"]?.$value;
  if (depth !== undefined || typeof card === "string") {
    const layers = typeof depth === "number" ? depth : card ? 1 : 0;
    out.elev = {
      text: layers > 0 ? `${layers} 层` : "平面",
      p: { elev: layers },
    };
  }
  if (isMotion(asset) && asset.dur > 0) {
    out.motion = {
      text: `${Math.round(asset.dur * 1000)} ms`,
      p: { duration: Math.round(asset.dur * 1000), ease: [0.16, 1, 0.3, 1] },
    };
  }
  return out;
}

export function allTags(assets: readonly FableAsset[]): string[] {
  const set = new Set<string>();
  for (const asset of assets) for (const tag of asset.tags) set.add(tag);
  return [...set].sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
}

export type { ColorPick, ColorSignature, Oklch, PaletteEntry };
export { colorMatch, cx };
