import {
  type BoardEntity,
  DESIGN_MD_DIMENSIONS,
  type DesignTokensDtcg,
  deriveTasteTokens,
  type ElevationScale,
  type InspirationMeta,
  type NeutralWarmth,
  oklabDistance,
  oklchToDisplayHex,
  oklchToOklab,
  type RadiusScale,
  renderTasteCssVariables,
  type SpacingScale,
  type TasteDetail,
  type TasteSwatchOverrides,
  tryParseColorToOklch,
} from "@bower/shared";
import { cleanDesignMdForExport } from "@/lib/taste-helpers";

export const VAULT_ZOOM_MIN_WIDTH = 140;
export const VAULT_ZOOM_MAX_WIDTH = 360;
export const VAULT_DEFAULT_ZOOM_WIDTH = 220;
export const VAULT_GRID_GAP = 12;
export const VAULT_COLOR_MATCH_MAX_DISTANCE = 0.16;
export const VAULT_RECENT_WINDOW_DAYS = 7;

export type VaultSystemBucket = "all" | "uncategorized" | "untagged" | "trash";
export type VaultSmartFolder = "recent-week" | "motion";
export type VaultTimeFilter = "all" | "today" | "7d" | "30d";
export type VaultTypeFilter = "all" | "image" | "gif" | "video" | "longpage";
export type VaultSizeFilter = "all" | "landscape" | "portrait" | "square" | "hd";
export type VaultColorTarget = { oklch: string; hex: string; label?: string } | null;

export type VaultSelection =
  | { kind: "system"; bucket: VaultSystemBucket }
  | { kind: "smart"; folder: VaultSmartFolder }
  | { kind: "folder"; slug: string }
  | { kind: "tag"; tag: string };

export interface VaultSnapshot {
  selection: VaultSelection;
  searchQuery: string;
  colorFilter: VaultColorTarget;
  timeFilter: VaultTimeFilter;
  typeFilter: VaultTypeFilter;
  sizeFilter: VaultSizeFilter;
  zoomWidth: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
}

export interface VaultHistoryState {
  past: VaultSnapshot[];
  present: VaultSnapshot;
  future: VaultSnapshot[];
}

export const VAULT_HISTORY_LIMIT = 60;

export const VAULT_COLOR_SWATCHES: ReadonlyArray<{ id: string; label: string; oklch: string }> = [
  { id: "crimson", label: "朱红", oklch: "oklch(0.62 0.2 25)" },
  { id: "amber", label: "琥珀", oklch: "oklch(0.76 0.16 65)" },
  { id: "lime", label: "青柠", oklch: "oklch(0.78 0.16 125)" },
  { id: "emerald", label: "翡翠", oklch: "oklch(0.68 0.15 160)" },
  { id: "teal", label: "青碧", oklch: "oklch(0.68 0.12 195)" },
  { id: "sky", label: "天青", oklch: "oklch(0.68 0.13 230)" },
  { id: "navy", label: "靛蓝", oklch: "oklch(0.45 0.16 260)" },
  { id: "violet", label: "紫罗兰", oklch: "oklch(0.58 0.18 295)" },
  { id: "magenta", label: "洋红", oklch: "oklch(0.62 0.2 335)" },
];

export function createDefaultVaultSnapshot(): VaultSnapshot {
  return {
    selection: { kind: "system", bucket: "all" },
    searchQuery: "",
    colorFilter: null,
    timeFilter: "all",
    typeFilter: "all",
    sizeFilter: "all",
    zoomWidth: VAULT_DEFAULT_ZOOM_WIDTH,
    leftCollapsed: false,
    rightCollapsed: false,
  };
}

export function selectionKey(selection: VaultSelection): string {
  switch (selection.kind) {
    case "system":
      return `system:${selection.bucket}`;
    case "smart":
      return `smart:${selection.folder}`;
    case "folder":
      return `folder:${selection.slug}`;
    case "tag":
      return `tag:${selection.tag}`;
  }
}

export function selectionLabel(selection: VaultSelection): string {
  switch (selection.kind) {
    case "system":
      return selection.bucket === "all"
        ? "全部"
        : selection.bucket === "uncategorized"
          ? "未分类"
          : selection.bucket === "untagged"
            ? "无标签"
            : "回收站";
    case "smart":
      return selection.folder === "recent-week" ? "本周新增" : "微交互动态";
    case "folder":
      return selection.slug;
    case "tag":
      return selection.tag;
  }
}

export function snapshotFingerprint(snapshot: VaultSnapshot): string {
  return JSON.stringify([
    selectionKey(snapshot.selection),
    snapshot.searchQuery.trim(),
    snapshot.colorFilter?.oklch ?? "",
    snapshot.timeFilter,
    snapshot.typeFilter,
    snapshot.sizeFilter,
    snapshot.zoomWidth,
    snapshot.leftCollapsed,
    snapshot.rightCollapsed,
  ]);
}

export function createVaultHistory(initial: VaultSnapshot): VaultHistoryState {
  return { past: [], present: initial, future: [] };
}

export function replaceVaultPresent(
  state: VaultHistoryState,
  next: VaultSnapshot,
): VaultHistoryState {
  if (snapshotFingerprint(state.present) === snapshotFingerprint(next)) {
    return state;
  }
  return { ...state, present: next };
}

export function pushVaultHistory(state: VaultHistoryState, next: VaultSnapshot): VaultHistoryState {
  if (snapshotFingerprint(state.present) === snapshotFingerprint(next)) {
    return state;
  }
  const past = [...state.past, state.present].slice(-VAULT_HISTORY_LIMIT);
  return { past, present: next, future: [] };
}

export function canGoBackVaultHistory(state: VaultHistoryState): boolean {
  return state.past.length > 0;
}

export function canGoForwardVaultHistory(state: VaultHistoryState): boolean {
  return state.future.length > 0;
}

export function goBackVaultHistory(state: VaultHistoryState): VaultHistoryState {
  const previous = state.past[state.past.length - 1];
  if (!previous) {
    return state;
  }
  return {
    past: state.past.slice(0, -1),
    present: previous,
    future: [state.present, ...state.future],
  };
}

export function goForwardVaultHistory(state: VaultHistoryState): VaultHistoryState {
  const next = state.future[0];
  if (!next) {
    return state;
  }
  return {
    past: [...state.past, state.present],
    present: next,
    future: state.future.slice(1),
  };
}

export function clampVaultCardWidth(value: number): number {
  if (!Number.isFinite(value)) {
    return VAULT_DEFAULT_ZOOM_WIDTH;
  }
  return Math.min(VAULT_ZOOM_MAX_WIDTH, Math.max(VAULT_ZOOM_MIN_WIDTH, Math.round(value)));
}

export function vaultZoomSliderToCardWidth(sliderValue: number): number {
  const clamped = Number.isFinite(sliderValue) ? Math.min(100, Math.max(0, sliderValue)) : 0;
  const ratio = clamped / 100;
  return Math.round(VAULT_ZOOM_MIN_WIDTH + (VAULT_ZOOM_MAX_WIDTH - VAULT_ZOOM_MIN_WIDTH) * ratio);
}

export function cardWidthToVaultZoomSlider(cardWidth: number): number {
  const clamped = clampVaultCardWidth(cardWidth);
  return (
    Math.round(
      ((clamped - VAULT_ZOOM_MIN_WIDTH) / (VAULT_ZOOM_MAX_WIDTH - VAULT_ZOOM_MIN_WIDTH)) * 1000,
    ) / 10
  );
}

export function computeVaultGridColumns(
  containerWidth: number,
  cardWidth: number,
  gap = VAULT_GRID_GAP,
): number {
  const safeContainer = Number.isFinite(containerWidth) ? Math.max(0, containerWidth) : 0;
  const safeCard = clampVaultCardWidth(cardWidth);
  if (safeContainer <= 0) {
    return 1;
  }
  return Math.max(1, Math.floor((safeContainer + gap) / (safeCard + gap)));
}

type MediaLike = Pick<InspirationMeta, "mediaKind" | "mimeType" | "ext"> &
  Partial<Pick<InspirationMeta, "tags" | "width" | "height">>;

export function resolveVaultMediaKind(item: MediaLike): "image" | "gif" | "video" {
  if (item.mediaKind) {
    return item.mediaKind;
  }
  const mime = (item.mimeType ?? "").toLowerCase();
  const ext = (item.ext ?? "").toLowerCase();
  if (mime === "video/mp4" || mime === "video/webm" || ext === "mp4" || ext === "webm") {
    return "video";
  }
  if (mime === "image/gif" || ext === "gif") {
    return "gif";
  }
  return "image";
}

export function isMotionVaultItem(item: MediaLike): boolean {
  const kind = resolveVaultMediaKind(item);
  return kind === "gif" || kind === "video";
}

export function isLongPageVaultItem(item: MediaLike): boolean {
  if (resolveVaultMediaKind(item) !== "image") {
    return false;
  }
  const tags = (item.tags ?? []).map((tag) => tag.toLowerCase());
  if (tags.some((tag) => tag === "长网页" || tag === "longpage" || tag === "long-page")) {
    return true;
  }
  const width = item.width ?? 0;
  const height = item.height ?? 0;
  return width > 0 && height > 0 && height >= width * 1.8;
}

export function vaultMediaBadge(item: MediaLike): "Image" | "GIF" | "MP4" | "长网页" {
  if (isLongPageVaultItem(item)) {
    return "长网页";
  }
  const kind = resolveVaultMediaKind(item);
  if (kind === "gif") return "GIF";
  if (kind === "video") return "MP4";
  return "Image";
}

function parseTimestamp(iso: string | undefined): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

export function isRecentVaultItem(
  item: Pick<InspirationMeta, "createdAt">,
  now: Date | number = new Date(),
): boolean {
  const created = parseTimestamp(item.createdAt);
  if (created === null) return false;
  const nowMs = now instanceof Date ? now.getTime() : now;
  const windowMs = VAULT_RECENT_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  return created >= nowMs - windowMs && created <= nowMs;
}

export function itemMatchesVaultTime(
  item: Pick<InspirationMeta, "createdAt">,
  filter: VaultTimeFilter,
  now: Date | number = new Date(),
): boolean {
  if (filter === "all") return true;
  const created = parseTimestamp(item.createdAt);
  if (created === null) return false;
  const nowMs = now instanceof Date ? now.getTime() : now;
  if (filter === "today") {
    const nowDate = new Date(nowMs);
    const createdDate = new Date(created);
    return (
      nowDate.getFullYear() === createdDate.getFullYear() &&
      nowDate.getMonth() === createdDate.getMonth() &&
      nowDate.getDate() === createdDate.getDate()
    );
  }
  const days = filter === "7d" ? 7 : 30;
  return created >= nowMs - days * 24 * 60 * 60 * 1000 && created <= nowMs;
}

export function itemMatchesVaultType(item: MediaLike, filter: VaultTypeFilter): boolean {
  if (filter === "all") return true;
  if (filter === "longpage") return isLongPageVaultItem(item);
  if (filter === "gif") return resolveVaultMediaKind(item) === "gif";
  if (filter === "video") return resolveVaultMediaKind(item) === "video";
  return resolveVaultMediaKind(item) === "image" && !isLongPageVaultItem(item);
}

export function itemMatchesVaultSize(
  item: Pick<InspirationMeta, "width" | "height">,
  filter: VaultSizeFilter,
): boolean {
  if (filter === "all") return true;
  const width = item.width ?? 0;
  const height = item.height ?? 0;
  if (width <= 0 || height <= 0) return false;
  if (filter === "landscape") return width > height;
  if (filter === "portrait") return height > width;
  if (filter === "square") return Math.abs(width - height) / Math.max(width, height) <= 0.05;
  return Math.max(width, height) >= 1920 || Math.min(width, height) >= 1080;
}

export function vaultColorDistance(
  item: Pick<InspirationMeta, "paletteOklch">,
  targetOklch: string,
): number | null {
  const target = tryParseColorToOklch(targetOklch);
  if (!target) return null;
  const targetLab = oklchToOklab(target);
  let best: number | null = null;
  for (const raw of item.paletteOklch ?? []) {
    const parsed = tryParseColorToOklch(raw);
    if (!parsed) continue;
    const distance = oklabDistance(targetLab, oklchToOklab(parsed));
    if (best === null || distance < best) {
      best = distance;
    }
  }
  return best;
}

export function itemMatchesVaultColor(
  item: Pick<InspirationMeta, "paletteOklch">,
  target: VaultColorTarget,
): boolean {
  if (!target) return true;
  const distance = vaultColorDistance(item, target.oklch);
  if (distance === null) return false;
  return distance <= VAULT_COLOR_MATCH_MAX_DISTANCE;
}

export function matchesVaultSelection(
  item: Pick<InspirationMeta, "boardSlugs" | "tags" | "createdAt"> & MediaLike,
  selection: VaultSelection,
  now: Date | number = new Date(),
): boolean {
  switch (selection.kind) {
    case "system":
      if (selection.bucket === "all") return true;
      if (selection.bucket === "uncategorized") return (item.boardSlugs ?? []).length === 0;
      if (selection.bucket === "untagged") return (item.tags ?? []).length === 0;
      return false;
    case "smart":
      return selection.folder === "recent-week"
        ? isRecentVaultItem(item, now)
        : isMotionVaultItem(item);
    case "folder":
      return (item.boardSlugs ?? []).includes(selection.slug);
    case "tag":
      return (item.tags ?? []).includes(selection.tag);
  }
}

export interface VaultFilterState {
  selection: VaultSelection;
  searchQuery: string;
  colorFilter: VaultColorTarget;
  timeFilter: VaultTimeFilter;
  typeFilter: VaultTypeFilter;
  sizeFilter: VaultSizeFilter;
  now?: Date | number;
}

export function filterVaultItems<T extends InspirationMeta>(
  activeItems: readonly T[],
  trashedItems: readonly T[],
  filters: VaultFilterState,
): T[] {
  const now = filters.now ?? new Date();
  const trashMode = filters.selection.kind === "system" && filters.selection.bucket === "trash";
  const source = trashMode ? trashedItems : activeItems.filter((item) => !item.trashedAt);
  const query = filters.searchQuery.trim().toLowerCase();
  const filtered = source.filter((item) => {
    if (trashMode) {
      if (!item.trashedAt) return false;
    } else if (!matchesVaultSelection(item, filters.selection, now)) {
      return false;
    }
    if (query) {
      const haystack = [item.title, item.notes ?? "", ...(item.tags ?? [])].join(" ").toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    if (!itemMatchesVaultColor(item, filters.colorFilter)) return false;
    if (!itemMatchesVaultTime(item, filters.timeFilter, now)) return false;
    if (!itemMatchesVaultType(item, filters.typeFilter)) return false;
    if (!itemMatchesVaultSize(item, filters.sizeFilter)) return false;
    return true;
  });

  return [...filtered].sort((a, b) => {
    if (filters.colorFilter) {
      const da = vaultColorDistance(a, filters.colorFilter.oklch) ?? 99;
      const db = vaultColorDistance(b, filters.colorFilter.oklch) ?? 99;
      if (da !== db) return da - db;
    }
    return (
      (parseTimestamp(b.createdAt) ?? 0) - (parseTimestamp(a.createdAt) ?? 0) ||
      a.id.localeCompare(b.id)
    );
  });
}

export interface VaultFolderNode {
  board: BoardEntity;
  depth: number;
  children: VaultFolderNode[];
}

function effectiveParentId(
  board: BoardEntity,
  bySlug: ReadonlyMap<string, BoardEntity>,
): string | null {
  const direct = board.parentId ?? null;
  if (!direct || direct === board.slug || !bySlug.has(direct)) {
    return null;
  }
  const visited = new Set<string>([board.slug]);
  let cursor: string | null = direct;
  while (cursor) {
    if (visited.has(cursor)) {
      return null;
    }
    visited.add(cursor);
    const parent = bySlug.get(cursor);
    if (!parent) return direct;
    const next = parent.parentId ?? null;
    if (next && next === board.slug) {
      return null;
    }
    cursor = next;
  }
  return direct;
}

export function buildVaultFolderTree(boards: readonly BoardEntity[]): VaultFolderNode[] {
  const bySlug = new Map(boards.map((board) => [board.slug, board]));
  const childrenByParent = new Map<string | null, BoardEntity[]>();
  for (const board of boards) {
    const parentKey = effectiveParentId(board, bySlug);
    const list = childrenByParent.get(parentKey) ?? [];
    list.push(board);
    childrenByParent.set(parentKey, list);
  }
  for (const list of childrenByParent.values()) {
    list.sort(
      (a, b) =>
        Number(Boolean(a.isDemo)) - Number(Boolean(b.isDemo)) ||
        a.name.localeCompare(b.name, "zh-Hans-CN"),
    );
  }
  const visited = new Set<string>();
  const build = (parentKey: string | null, depth: number): VaultFolderNode[] => {
    const children = childrenByParent.get(parentKey) ?? [];
    const nodes: VaultFolderNode[] = [];
    for (const board of children) {
      if (visited.has(board.slug)) continue;
      visited.add(board.slug);
      nodes.push({
        board,
        depth,
        children: build(board.slug, depth + 1),
      });
    }
    return nodes;
  };
  return build(null, 0);
}

export function flattenVaultFolderTree(
  nodes: readonly VaultFolderNode[],
): Array<{ board: BoardEntity; depth: number }> {
  const out: Array<{ board: BoardEntity; depth: number }> = [];
  const walk = (list: readonly VaultFolderNode[]) => {
    for (const node of list) {
      out.push({ board: node.board, depth: node.depth });
      walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

export function visibleVaultFolderRows(
  nodes: readonly VaultFolderNode[],
  collapsedSlugs: ReadonlySet<string>,
): Array<{ board: BoardEntity; depth: number; hasChildren: boolean; expanded: boolean }> {
  const rows: Array<{
    board: BoardEntity;
    depth: number;
    hasChildren: boolean;
    expanded: boolean;
  }> = [];
  const walk = (list: readonly VaultFolderNode[]) => {
    for (const node of list) {
      const hasChildren = node.children.length > 0;
      const expanded = hasChildren && !collapsedSlugs.has(node.board.slug);
      rows.push({ board: node.board, depth: node.depth, hasChildren, expanded });
      if (expanded) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return rows;
}

export function promoteChildrenAfterFolderDelete(
  boards: readonly BoardEntity[],
  deletedSlug: string,
): BoardEntity[] {
  const removed = boards.find((board) => board.slug === deletedSlug);
  const promotedParentId = removed?.parentId ?? null;
  return boards
    .filter((board) => board.slug !== deletedSlug)
    .map((board) =>
      (board.parentId ?? null) === deletedSlug
        ? { ...board, parentId: promotedParentId, updatedAt: new Date().toISOString() }
        : board,
    );
}

export interface VaultTagNode {
  name: string;
  label: string;
  path: string;
  count: number;
}

export interface VaultTagGroup {
  name: string;
  count: number;
  tags: VaultTagNode[];
}

export const VAULT_FLAT_TAG_GROUP = "标签";

export function buildVaultTagTree(
  items: readonly Pick<InspirationMeta, "tags">[],
): VaultTagGroup[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const uniqueTags = new Set(item.tags ?? []);
    for (const tag of uniqueTags) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  const groups = new Map<string, VaultTagNode[]>();
  for (const [tag, count] of counts.entries()) {
    const segments = tag.split("/");
    const groupName =
      segments.length > 1 && segments[0]?.trim() ? segments[0].trim() : VAULT_FLAT_TAG_GROUP;
    const label = segments.length > 1 ? segments.slice(1).join("/").trim() || tag : tag;
    const list = groups.get(groupName) ?? [];
    list.push({ name: tag, label, path: tag, count });
    groups.set(groupName, list);
  }
  return [...groups.entries()]
    .map(([name, tags]) => ({
      name,
      count: tags.reduce((sum, tag) => sum + tag.count, 0),
      tags: tags.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "zh-Hans-CN")),
    }))
    .sort((a, b) => {
      if (a.name === VAULT_FLAT_TAG_GROUP) return 1;
      if (b.name === VAULT_FLAT_TAG_GROUP) return -1;
      return a.name.localeCompare(b.name, "zh-Hans-CN");
    });
}

export interface VaultSidebarCounts {
  system: Record<VaultSystemBucket, number>;
  smart: Record<VaultSmartFolder, number>;
  folders: Record<string, number>;
  tags: Record<string, number>;
}

export function computeVaultSidebarCounts(
  activeItems: readonly InspirationMeta[],
  trashedItems: readonly InspirationMeta[],
  now: Date | number = new Date(),
): VaultSidebarCounts {
  const live = activeItems.filter((item) => !item.trashedAt);
  const folders: Record<string, number> = {};
  const tags: Record<string, number> = {};
  let uncategorized = 0;
  let untagged = 0;
  let recent = 0;
  let motion = 0;
  for (const item of live) {
    if ((item.boardSlugs ?? []).length === 0) uncategorized += 1;
    if ((item.tags ?? []).length === 0) untagged += 1;
    if (isRecentVaultItem(item, now)) recent += 1;
    if (isMotionVaultItem(item)) motion += 1;
    for (const slug of new Set(item.boardSlugs ?? [])) {
      folders[slug] = (folders[slug] ?? 0) + 1;
    }
    for (const tag of new Set(item.tags ?? [])) {
      tags[tag] = (tags[tag] ?? 0) + 1;
    }
  }
  return {
    system: {
      all: live.length,
      uncategorized,
      untagged,
      trash: trashedItems.filter((item) => item.trashedAt).length || trashedItems.length,
    },
    smart: {
      "recent-week": recent,
      motion,
    },
    folders,
    tags,
  };
}

export interface VaultTastePatch {
  spacingScale?: SpacingScale;
  radiusScale?: RadiusScale;
  elevationScale?: ElevationScale;
  neutralWarmth?: NeutralWarmth;
  swatchOverrides?: TasteSwatchOverrides;
}

export const TASTE_DNA_DIMENSIONS: ReadonlyArray<{
  key: keyof DesignTokensDtcg;
  label:
    | "Color"
    | "Surface"
    | "Border"
    | "Typography"
    | "Radius"
    | "Spacing"
    | "Elevation"
    | "Motion";
  title: string;
}> = [
  { key: "color", label: "Color", title: "色彩" },
  { key: "surface", label: "Surface", title: "表面" },
  { key: "border", label: "Border", title: "边框" },
  { key: "typography", label: "Typography", title: "字体" },
  { key: "radius", label: "Radius", title: "圆角" },
  { key: "spacing", label: "Spacing", title: "间距" },
  { key: "elevation", label: "Elevation", title: "层级" },
  { key: "motion", label: "Motion", title: "动效" },
] as const;

export const TASTE_DNA_DIMENSION_LABELS = DESIGN_MD_DIMENSIONS;

function readTokenValue(leaf: unknown): string | null {
  if (!leaf || typeof leaf !== "object") return null;
  const value = (leaf as { $value?: unknown }).$value;
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (value !== null && value !== undefined) {
    try {
      return JSON.stringify(value);
    } catch {
      return null;
    }
  }
  return null;
}

export function summarizeTasteDimensionTokens(
  tokens: DesignTokensDtcg,
  key: keyof DesignTokensDtcg,
  maxEntries = 4,
): Array<{ name: string; value: string }> {
  const group = tokens[key] as Record<string, unknown> | undefined;
  if (!group) return [];
  const out: Array<{ name: string; value: string }> = [];
  for (const [name, leaf] of Object.entries(group)) {
    if (
      name in { spacingScale: 1, radiusScale: 1, elevationScale: 1, neutralWarmth: 1, palette: 1 }
    ) {
      continue;
    }
    const value = readTokenValue(leaf);
    if (value === null) continue;
    out.push({ name, value });
    if (out.length >= maxEntries) break;
  }
  return out;
}

export function deriveVaultPreviewTokens(
  taste: TasteDetail | null,
  paletteOklch?: readonly string[],
): DesignTokensDtcg {
  if (taste) {
    return taste.tokens;
  }
  return deriveTasteTokens({
    paletteOklch: paletteOklch && paletteOklch.length > 0 ? paletteOklch : undefined,
  }).tokens;
}

export function resolveVaultTastePalette(
  _taste: TasteDetail | null,
  tokens: DesignTokensDtcg,
  fallbackPaletteOklch: readonly string[] = [],
): string[] {
  const swatches = new Set<string>();
  for (const raw of fallbackPaletteOklch) {
    const trimmed = raw.trim();
    if (trimmed) swatches.add(trimmed);
  }
  const tokenColor = tokens.color as Record<string, unknown>;
  for (const leaf of Object.values(tokenColor)) {
    const value = readTokenValue(leaf);
    if (value && tryParseColorToOklch(value)) {
      swatches.add(value);
    }
  }
  return [...swatches].slice(0, 12);
}

export function resolveVaultTasteAccentHex(tokens: DesignTokensDtcg): string {
  const primary = readTokenValue(tokens.color?.["accent.primary"]);
  if (primary) {
    return oklchToDisplayHex(primary).toUpperCase();
  }
  return "#8E8E93";
}

export function resolveVaultTasteSummary(
  taste: TasteDetail | null,
  tokens: DesignTokensDtcg,
): string {
  const customSummary = taste?.manifest.summary?.trim();
  if (customSummary) {
    return customSummary;
  }
  const accent = resolveVaultTasteAccentHex(tokens);
  const spacing = tokens.spacingScale ?? "balanced";
  const radius = tokens.radiusScale ?? "restrained";
  const elevation = tokens.elevationScale ?? "glass";
  return `暗房主色 ${accent} · 间距 ${spacing} · 圆角 ${radius} · 层级 ${elevation}`;
}

export function buildVaultDesignMd(taste: TasteDetail | null, tokens: DesignTokensDtcg): string {
  const designMd = taste?.designMd?.trim();
  if (designMd) {
    const cleaned = cleanDesignMdForExport(designMd);
    const lower = cleaned.toLowerCase();
    const missing = TASTE_DNA_DIMENSIONS.filter((dim) => !lower.includes(dim.label.toLowerCase()));
    if (missing.length === 0) {
      return cleaned;
    }
    const sections = missing.map((dim) => {
      const lines = summarizeTasteDimensionTokens(tokens, dim.key, 6).map(
        (entry) => `- \`${dim.key}.${entry.name}\`: \`${entry.value}\``,
      );
      return `## ${dim.label} Tokens\n\n${lines.join("\n")}`;
    });
    return `${cleaned}\n\n${sections.join("\n\n")}\n`;
  }
  const heading = taste?.manifest.name?.trim() || "Bower Taste DNA";
  const sections = TASTE_DNA_DIMENSIONS.map((dim, index) => {
    const lines = summarizeTasteDimensionTokens(tokens, dim.key, 8).map(
      (entry) => `- \`${dim.key}.${entry.name}\`: \`${entry.value}\``,
    );
    return `## ${index + 1}. ${dim.label} Tokens\n\n${lines.join("\n")}`;
  });
  const cssVars = renderTasteCssVariables(tokens).trim();
  return `# ${heading}\n\n${sections.join("\n\n")}\n\n## CSS Variables (:root)\n\n\`\`\`css\n${cssVars}\n\`\`\`\n`;
}

export interface VaultCopyResult {
  ok: boolean;
  content: string;
  error?: string;
}

async function defaultWriteClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy DOM copy path
  }
  try {
    if (typeof document === "undefined" || typeof document.execCommand !== "function") {
      return false;
    }
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.left = "-9999px";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

export async function copyVaultDesignMd(params: {
  taste: TasteDetail | null;
  tokens: DesignTokensDtcg;
  writeText?: (text: string) => unknown;
}): Promise<VaultCopyResult> {
  const content = buildVaultDesignMd(params.taste, params.tokens);
  try {
    if (params.writeText) {
      await params.writeText(content);
      return { ok: true, content };
    }
    const ok = await defaultWriteClipboard(content);
    return ok ? { ok: true, content } : { ok: false, content, error: "当前环境无法访问剪贴板" };
  } catch (error) {
    return {
      ok: false,
      content,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export interface VaultStudioHandoff {
  initialReferenceInspiration: InspirationMeta;
  compareMode: "fifty-fifty";
}

export function buildVaultStudioHandoff(item: InspirationMeta): VaultStudioHandoff {
  return {
    initialReferenceInspiration: item,
    compareMode: "fifty-fifty",
  };
}

export interface VaultAccentSyncPayload {
  accentHex: string | null;
  tasteSummary: string | null;
}

export function buildVaultAccentSyncPayload(
  taste: TasteDetail | null,
  tokens: DesignTokensDtcg,
): VaultAccentSyncPayload {
  return {
    accentHex: resolveVaultTasteAccentHex(tokens),
    tasteSummary: resolveVaultTasteSummary(taste, tokens),
  };
}

export function toggleVaultFolderMembership(
  currentSlugs: readonly string[],
  slug: string,
  add: boolean,
): string[] {
  const next = new Set(currentSlugs);
  if (add) {
    next.add(slug);
  } else {
    next.delete(slug);
  }
  return [...next];
}

export function addVaultTag(currentTags: readonly string[], rawTag: string): string[] {
  const tag = rawTag.trim().slice(0, 64);
  if (!tag) return [...currentTags];
  const next = new Set(currentTags);
  next.add(tag);
  return [...next];
}

export function removeVaultTag(currentTags: readonly string[], tag: string): string[] {
  return currentTags.filter((item) => item !== tag);
}

export const ACCEPTED_HTML_DROP_EXT_PATTERN = /\.(html?|xhtml|mhtml)$/i;

export function isHtmlDropFile(file: Pick<File, "type" | "name">): boolean {
  const mime = (file.type ?? "").toLowerCase();
  if (mime === "text/html" || mime === "application/xhtml+xml" || mime === "multipart/related") {
    return true;
  }
  return ACCEPTED_HTML_DROP_EXT_PATTERN.test(file.name ?? "");
}

export function extractHtmlPageMeta(html: string): {
  title: string;
  excerpt: string;
  heightHint: number;
} {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const h1Match = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  const strip = (value: string) =>
    value
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const title = strip(titleMatch?.[1] ?? h1Match?.[1] ?? "") || "长网页收藏";
  const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  const bodyText = strip((bodyMatch?.[1] ?? html).replace(/<script[\s\S]*?<\/script>/gi, " "));
  const excerpt = bodyText.slice(0, 180);
  const heightHint = Math.min(2400, Math.max(720, Math.round(720 + bodyText.length * 0.9)));
  return { title: title.slice(0, 120), excerpt, heightHint };
}
