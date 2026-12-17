import type { BoardEntity, UpdateInspirationInput } from "@bower/shared";
import * as React from "react";
import type { InspirationViewItem } from "@/lib/host-bridge-adapter";
import { FableViewer, type FableViewerState } from "./FableViewer";
import {
  type ColorPick,
  clamp,
  colorMatch,
  cuspAt,
  cx,
  DEFAULT_TOLERANCE,
  paintWheel,
  WHEEL,
  wheelColor,
  wheelRadius,
  wheelXY,
} from "./fable-color";
import {
  allTags,
  aspectOf,
  assetsInScope,
  type FableAsset,
  type FableFilters,
  type FableFolderNode,
  type FableScope,
  type FableSort,
  filterAssets,
  folderFamily,
  formatBytes,
  formatDate,
  formatDuration,
  hueRank,
  isFiltered,
  isLong,
  isMotion,
  KIND,
  KIND_ORDER,
  layoutColumns,
  layoutRows,
  mapFableAssets,
  NO_FILTERS,
  neighbour,
  readDims,
  SHAPE,
  SHAPE_ORDER,
  SMART,
  shapeOf,
  WALL_GAP,
  WALL_PAD,
  type WallBox,
} from "./fable-model";
import {
  readFablePicks,
  readFableVaultPrefs,
  writeFablePicks,
  writeFablePrefs,
} from "./fable-persistence";
import {
  Button,
  Dialog,
  DimGlyph,
  Icon,
  IconButton,
  Menu,
  MenuItem,
  ParamRow,
  Popover,
  Scale,
  Segmented,
  useInView,
  useSize,
} from "./fable-ui";

const DAY = 86_400_000;

export type FableVaultTone = "success" | "error" | "info";

export type FableVaultRequest =
  | { kind: "open-asset"; id: string; nonce: number }
  | { kind: "focus-asset"; id: string; nonce: number }
  | { kind: "scope"; scope: FableScope; nonce: number }
  | { kind: "tag"; tag: string; nonce: number }
  | { kind: "search"; text: string; nonce: number }
  | { kind: "pick"; id: string; nonce: number }
  | { kind: "new-folder"; nonce: number }
  | { kind: "keys"; nonce: number };

export interface FableVaultProps {
  items: readonly InspirationViewItem[];
  trashedItems: readonly InspirationViewItem[];
  boards: readonly BoardEntity[];
  loading?: boolean;
  loadingTrash?: boolean;
  hasMore?: boolean;
  loadingMore?: boolean;
  getThumbUrl: (sha256: string, size?: 96 | 240 | 480 | 960) => string;
  getBlobUrl: (sha256: string) => string;
  onLoadMore?: () => void;
  onLoadTrash?: () => void;
  onImportFiles?: (files: File[], folder: string | null) => unknown;
  onTrashItem?: (id: string) => unknown;
  onRestoreItem?: (id: string) => unknown;
  onEmptyTrash?: () => unknown;
  onDeletePermanently?: (ids: string[]) => unknown;
  onUpdateItem?: (input: UpdateInspirationInput) => unknown;
  onCreateFolder?: (name: string, parentId: string | null) => unknown;
  onRenameFolder?: (slug: string, name: string) => unknown;
  onDeleteFolder?: (slug: string) => unknown;
  onSendToStudio?: (item: InspirationViewItem) => void;
  onExtractTaste?: (ids: string[]) => void;
  onOpenExtensionGuide?: () => void;
  onOpenExternal?: (url: string) => unknown;
  onOpenVaultDirectory?: () => unknown;
  onToast?: (tone: FableVaultTone, title: string, subtitle?: string) => void;
  onImportTargetChange?: (folderId: string | null) => void;
  request?: FableVaultRequest | null;
  className?: string;
}

interface FableDialogState {
  type: "purge" | "emptyTrash" | "deleteFolder";
  ids?: string[];
  folder?: { slug: string; name: string };
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall back below
  }
  if (typeof document === "undefined") return false;
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.cssText = "position:fixed;opacity:0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function scopeName(scope: FableScope, boards: readonly BoardEntity[]): string {
  if (scope.type === "trash") return "回收站";
  if (scope.type === "smart") return SMART.find((item) => item.id === scope.id)?.name ?? "全部素材";
  if (scope.type === "folder") return boards.find((b) => b.slug === scope.id)?.name ?? "文件夹";
  return `#${scope.id}`;
}

const SORTS: ReadonlyArray<readonly [FableSort, string]> = [
  ["new", "收集时间"],
  ["hue", "色相"],
  ["size", "文件大小"],
  ["name", "名称"],
];

const SINCE: ReadonlyArray<readonly [number, string]> = [
  [0, "不限"],
  [1, "今天"],
  [7, "7 天内"],
  [30, "30 天内"],
];

const emptyAnchor = {
  getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }),
};

export function FableVault({
  items,
  trashedItems,
  boards,
  loading,
  loadingTrash,
  hasMore,
  loadingMore,
  getThumbUrl,
  getBlobUrl,
  onLoadMore,
  onLoadTrash,
  onImportFiles,
  onTrashItem,
  onRestoreItem,
  onEmptyTrash,
  onDeletePermanently,
  onUpdateItem,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onSendToStudio,
  onExtractTaste,
  onOpenExternal,
  onOpenVaultDirectory,
  onToast,
  onImportTargetChange,
  request,
  className,
}: FableVaultProps): React.ReactElement {
  const initialPrefs = React.useMemo(() => readFableVaultPrefs(), []);
  const [scope, setScope] = React.useState<FableScope>({ type: "smart", id: "all" });
  const [filters, setFilters] = React.useState<FableFilters>(NO_FILTERS);
  const [tags, setTags] = React.useState<string[]>([]);
  const [sort, setSort] = React.useState<FableSort>(initialPrefs.sort ?? "new");
  const [layout, setLayout] = React.useState<"rows" | "columns">(initialPrefs.layout ?? "rows");
  const [zoom, setZoom] = React.useState(initialPrefs.zoom ?? 186);
  const [leftOpen, setLeftOpen] = React.useState(initialPrefs.leftOpen ?? true);
  const [rightOpen, setRightOpen] = React.useState(initialPrefs.rightOpen ?? true);
  const [leftW, setLeftW] = React.useState<number | null>(initialPrefs.leftW ?? null);
  const [rightW, setRightW] = React.useState<number | null>(initialPrefs.rightW ?? null);
  const [autoplay, setAutoplay] = React.useState(initialPrefs.autoplay ?? true);
  const [focusId, setFocusId] = React.useState<string | null>(null);
  const [picks, setPicks] = React.useState<string[]>(() => readFablePicks());
  const [hoverHue, setHoverHue] = React.useState<string | null>(null);
  const [viewer, setViewer] = React.useState<FableViewerState | null>(null);
  const [menu, setMenu] = React.useState<{
    type: "asset" | "folder";
    id: string;
    x: number;
    y: number;
  } | null>(null);
  const [dialog, setDialog] = React.useState<FableDialogState | null>(null);
  const [editingFolderId, setEditingFolderId] = React.useState<string | null>(null);
  const [newFolderParent, setNewFolderParent] = React.useState<string | null | undefined>(
    undefined,
  );
  const [keysOpen, setKeysOpen] = React.useState(false);
  const [tagInputOpen, setTagInputOpen] = React.useState(false);
  const [tagInput, setTagInput] = React.useState("");
  const [openIds, setOpenIds] = React.useState<Set<string>>(() => new Set());
  const autoOpenedRef = React.useRef(new Set<string>());
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const wallScrollerRef = React.useRef<HTMLDivElement>(null);
  const wallBoxesRef = React.useRef<WallBox[]>([]);
  const fileInputId = React.useId();

  const source = React.useMemo(() => ({ getThumbUrl, getBlobUrl }), [getThumbUrl, getBlobUrl]);
  const assetCacheRef = React.useRef<
    ReadonlyMap<string, { asset: FableAsset; updatedAt: string; sha: string }>
  >(new Map());

  const assets = React.useMemo(() => {
    const seen = new Set<string>();
    const combined: InspirationViewItem[] = [];
    for (const item of trashedItems) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        combined.push(item);
      }
    }
    for (const item of items) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        combined.push(item);
      }
    }
    const next = mapFableAssets(combined, source, assetCacheRef.current);
    const cache = new Map<string, { asset: FableAsset; updatedAt: string; sha: string }>();
    for (const asset of next) {
      cache.set(asset.id, {
        asset,
        updatedAt: asset.item.updatedAt,
        sha: asset.item.blobSha256,
      });
    }
    assetCacheRef.current = cache;
    return next;
  }, [items, trashedItems, source]);

  const assetsById = React.useMemo(
    () => new Map(assets.map((asset) => [asset.id, asset])),
    [assets],
  );
  const live = React.useMemo(() => assets.filter((asset) => !asset.deleted), [assets]);
  const trashedCount = assets.length - live.length;
  const usedTags = React.useMemo(() => new Set(live.flatMap((asset) => asset.tags)), [live]);
  const availableTags = React.useMemo(() => allTags(live), [live]);

  const inScope = React.useMemo(
    () => assetsInScope(assets, scope, boards),
    [assets, scope, boards],
  );
  const visible = React.useMemo(
    () => filterAssets(inScope, { filters, tags, sort }),
    [inScope, filters, tags, sort],
  );

  const title = scopeName(scope, boards);
  const dirty = isFiltered(filters, tags);
  const inTrash = scope.type === "trash";

  /* ---------- Arriving (develop) animation ---------- */
  const seenIdsRef = React.useRef<Set<string> | null>(null);
  const [arriving, setArriving] = React.useState<string[]>([]);
  React.useEffect(() => {
    const currentIds = new Set(assets.map((asset) => asset.id));
    if (seenIdsRef.current === null) {
      seenIdsRef.current = currentIds;
      return;
    }
    if (seenIdsRef.current.size === 0) {
      // First page after a vault/session load should not animate every tile.
      seenIdsRef.current = currentIds;
      return;
    }
    const fresh = [...currentIds].filter((id) => !seenIdsRef.current?.has(id));
    seenIdsRef.current = currentIds;
    if (fresh.length > 0) {
      setArriving(fresh);
      const timer = window.setTimeout(() => setArriving([]), 1600);
      return () => window.clearTimeout(timer);
    }
  }, [assets]);

  /* ---------- Persistence ---------- */
  React.useEffect(() => {
    writeFablePrefs({ layout, zoom, sort, leftOpen, rightOpen, leftW, rightW, autoplay });
  }, [layout, zoom, sort, leftOpen, rightOpen, leftW, rightW, autoplay]);

  React.useEffect(() => {
    writeFablePicks(picks);
  }, [picks]);

  /* ---------- Scope / folder state ---------- */
  React.useEffect(() => {
    if (inTrash) onLoadTrash?.();
  }, [inTrash, onLoadTrash]);

  React.useEffect(() => {
    onImportTargetChange?.(scope.type === "folder" ? scope.id : null);
  }, [scope, onImportTargetChange]);

  React.useEffect(() => {
    return () => {
      onImportTargetChange?.(null);
    };
  }, [onImportTargetChange]);

  React.useEffect(() => {
    setOpenIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const board of boards) {
        if (!board.parentId && !autoOpenedRef.current.has(board.slug)) {
          autoOpenedRef.current.add(board.slug);
          if (!next.has(board.slug)) {
            next.add(board.slug);
            changed = true;
          }
        }
      }
      return changed ? next : prev;
    });
  }, [boards]);

  /* ---------- Focus handling ---------- */
  const prevVisibleRef = React.useRef<FableAsset[]>([]);
  React.useEffect(() => {
    if (focusId && !visible.some((asset) => asset.id === focusId)) {
      const previous = prevVisibleRef.current;
      const at = previous.findIndex((asset) => asset.id === focusId);
      const next =
        at >= 0 && visible.length > 0
          ? (visible[Math.min(at, visible.length - 1)]?.id ?? null)
          : null;
      setFocusId(next);
    }
    prevVisibleRef.current = [...visible];
  }, [visible, focusId]);

  React.useEffect(() => {
    setPicks((prev) => {
      const next = prev.filter((id) => {
        const asset = assetsById.get(id);
        return Boolean(asset && !asset.deleted);
      });
      return next.length === prev.length ? prev : next;
    });
  }, [assetsById]);

  React.useEffect(() => {
    if (scope.type === "trash") return;
    if (focusId && assetsById.get(focusId)?.deleted) setFocusId(null);
  }, [scope.type, focusId, assetsById]);

  /* ---------- Actions ---------- */
  const toast = React.useCallback(
    (tone: FableVaultTone, titleText: string, subtitle?: string) => {
      onToast?.(tone, titleText, subtitle);
    },
    [onToast],
  );

  const copy = React.useCallback(
    async (text: string, message: string) => {
      const ok = await copyTextToClipboard(text);
      if (ok) toast("success", message);
      else toast("error", "复制失败", text);
    },
    [toast],
  );

  const changeScope = React.useCallback((next: FableScope) => {
    setScope(next);
    setFilters(NO_FILTERS);
    setTags([]);
    setMenu(null);
  }, []);

  const filter = React.useCallback((patch: Partial<FableFilters>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
  }, []);

  const clearFilters = React.useCallback(() => {
    setFilters(NO_FILTERS);
    setTags([]);
  }, []);

  const toggleTag = React.useCallback((tag: string) => {
    setTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  }, []);

  const togglePick = React.useCallback(
    (id: string) => {
      setPicks((prev) => {
        if (prev.includes(id)) return prev.filter((pick) => pick !== id);
        const asset = assetsById.get(id);
        if (!asset || asset.deleted) return prev;
        return [...prev, id];
      });
    },
    [assetsById],
  );

  const clearPicks = React.useCallback(() => setPicks([]), []);

  const patchAsset = React.useCallback(
    async (id: string, input: UpdateInspirationInput) => {
      try {
        await onUpdateItem?.(input);
      } catch (error) {
        toast("error", "更新素材失败", error instanceof Error ? error.message : String(error));
      }
    },
    [onUpdateItem, toast],
  );

  const trashAssets = React.useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      for (const id of ids) void onTrashItem?.(id);
      setPicks((prev) => prev.filter((id) => !ids.includes(id)));
      if (viewer && ids.includes(viewer.id)) setViewer(null);
    },
    [onTrashItem, viewer],
  );

  const restoreAssets = React.useCallback(
    (ids: string[]) => {
      for (const id of ids) void onRestoreItem?.(id);
      setPicks((prev) => prev.filter((id) => !ids.includes(id)));
    },
    [onRestoreItem],
  );

  const moveTo = React.useCallback(
    (ids: string[], folder: string | null) => {
      if (ids.length === 0) return;
      for (const id of ids) {
        void patchAsset(id, { id, boardSlugs: folder ? [folder] : [] });
      }
      const name = folder ? (boards.find((b) => b.slug === folder)?.name ?? "文件夹") : "未分类";
      toast("success", ids.length > 1 ? `${ids.length} 张已移到「${name}」` : `已移到「${name}」`);
    },
    [boards, patchAsset, toast],
  );

  const extract = React.useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      onExtractTaste?.(ids);
    },
    [onExtractTaste],
  );

  const openViewer = React.useCallback((id: string) => {
    setViewer({ id, compare: null });
    setFocusId(id);
    setMenu(null);
  }, []);

  const compare = React.useCallback((ids: string[]) => {
    const first = ids[0];
    if (ids.length < 2 || !first) return;
    setViewer({ id: first, compare: ids.slice(0, 4) });
    setMenu(null);
  }, []);

  const focusTile = React.useCallback((id: string | undefined) => {
    if (!id) return;
    const box = wallBoxesRef.current.find((item) => item.asset.id === id);
    const scroller = wallScrollerRef.current;
    if (box && scroller) {
      const viewTop = scroller.scrollTop;
      const viewBottom = viewTop + scroller.clientHeight;
      if (box.y < viewTop || box.y + box.h > viewBottom - 24) {
        scroller.scrollTop = Math.max(0, box.y - 80);
      }
    }
    setFocusId(id);
    window.requestAnimationFrame(() => {
      const el = document.querySelector(
        `[data-tile="${typeof CSS !== "undefined" ? CSS.escape(id) : id}"]`,
      );
      el?.querySelector<HTMLElement>(".tile__hit")?.focus({ preventScroll: true });
    });
  }, []);

  const pickFiles = React.useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const deleteFolderConfirmed = React.useCallback(
    (slug: string) => {
      void onDeleteFolder?.(slug);
      setScope((prev) =>
        prev.type === "folder" && prev.id === slug ? { type: "smart", id: "all" } : prev,
      );
    },
    [onDeleteFolder],
  );

  const addTagToFocus = React.useCallback(
    async (raw: string) => {
      const name = raw.trim();
      if (!name) return;
      const target = focusId ? assetsById.get(focusId) : undefined;
      if (!target) {
        toast("info", "先选一张素材再加标签");
        return;
      }
      if (target.tags.includes(name)) {
        setTagInput("");
        return;
      }
      await patchAsset(target.id, { id: target.id, tags: [...target.tags, name] });
      setTagInput("");
      setTagInputOpen(false);
    },
    [assetsById, focusId, patchAsset, toast],
  );

  /* ---------- Keyboard shortcuts ---------- */
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (viewer) return;
      const target = event.target as HTMLElement | null;
      if (
        target?.matches?.("input,textarea,select,[contenteditable]") ||
        (target as HTMLInputElement)?.type === "range"
      )
        return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (document.querySelector(".pop")) return;
      const onTile =
        !target ||
        target === document.body ||
        target === document.documentElement ||
        Boolean(target.closest?.(".tile"));
      const key = event.key.toLowerCase();
      const mod = event.metaKey || event.ctrlKey;
      if (mod && key === "\\") {
        event.preventDefault();
        setLeftOpen((value) => !value);
        return;
      }
      if (mod || event.altKey) return;
      if (key === "?") {
        event.preventDefault();
        setKeysOpen(true);
        return;
      }
      if (key.startsWith("arrow") && onTile && wallBoxesRef.current.length > 0) {
        event.preventDefault();
        focusTile(neighbour(wallBoxesRef.current, focusId, event.key));
        return;
      }
      if (key === "i") {
        setRightOpen((value) => !value);
        return;
      }
      if (key === "-" || key === "=") {
        setZoom((value) => clamp(value + (key === "-" ? -24 : 24), 96, 380));
        return;
      }
      if (key === "c" && picks.length > 1) {
        compare(picks);
        return;
      }
      if (key === "escape") {
        if (picks.length > 0) setPicks([]);
        else setFocusId(null);
        return;
      }
      const asset = focusId ? assetsById.get(focusId) : undefined;
      if (!asset) return;
      if (key === " " && onTile) {
        event.preventDefault();
        if (!asset.deleted) openViewer(asset.id);
        return;
      }
      if (asset.deleted) return;
      if (key === "p") {
        togglePick(asset.id);
      } else if (key === "d") {
        extract(picks.length > 0 ? picks : [asset.id]);
      } else if (key === "s") {
        onSendToStudio?.(asset.item);
      } else if ((key === "backspace" || key === "delete") && onTile && !event.repeat) {
        event.preventDefault();
        trashAssets(picks.includes(asset.id) ? picks : [asset.id]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    assetsById,
    compare,
    extract,
    focusId,
    focusTile,
    openViewer,
    onSendToStudio,
    picks,
    togglePick,
    trashAssets,
    viewer,
  ]);

  // External navigation requests from the command palette / shell keep the vault in sync.
  React.useEffect(() => {
    if (!request) return;
    switch (request.kind) {
      case "open-asset":
        setScope({ type: "smart", id: "all" });
        setFilters(NO_FILTERS);
        setTags([]);
        setFocusId(request.id);
        setViewer({ id: request.id, compare: null });
        setMenu(null);
        break;
      case "focus-asset":
        setScope({ type: "smart", id: "all" });
        setFilters(NO_FILTERS);
        setTags([]);
        setFocusId(request.id);
        window.requestAnimationFrame(() => {
          const el = document.querySelector(
            `[data-tile="${typeof CSS !== "undefined" ? CSS.escape(request.id) : request.id}"]`,
          );
          el?.scrollIntoView({ block: "nearest" });
          el?.querySelector<HTMLElement>(".tile__hit")?.focus({ preventScroll: true });
        });
        break;
      case "scope":
        setScope(request.scope);
        setFilters(NO_FILTERS);
        setTags([]);
        break;
      case "tag":
        setScope({ type: "smart", id: "all" });
        setFilters(NO_FILTERS);
        setTags([request.tag]);
        break;
      case "search":
        setScope({ type: "smart", id: "all" });
        setFilters({ ...NO_FILTERS, text: request.text });
        setTags([]);
        break;
      case "pick":
        togglePick(request.id);
        break;
      case "new-folder":
        setLeftOpen(true);
        setNewFolderParent(null);
        break;
      case "keys":
        setKeysOpen(true);
        break;
    }
  }, [request, togglePick]);

  /* ---------- Derived render data ---------- */
  const pickedAssets = React.useMemo(
    () =>
      picks.map((id) => assetsById.get(id)).filter((asset): asset is FableAsset => Boolean(asset)),
    [picks, assetsById],
  );

  const folderTree: FableFolderNode[] = React.useMemo(() => {
    const byParent = new Map<string | null, BoardEntity[]>();
    for (const board of boards) {
      const key = board.parentId ?? null;
      const list = byParent.get(key) ?? [];
      list.push(board);
      byParent.set(key, list);
    }
    const build = (parent: string | null): FableFolderNode[] =>
      (byParent.get(parent) ?? []).map((board) => ({
        board: { slug: board.slug, name: board.name, parentId: board.parentId ?? null },
        children: build(board.slug),
        family: folderFamily(boards, board.slug),
      }));
    return build(null);
  }, [boards]);

  const focusAsset = focusId ? assetsById.get(focusId) : undefined;
  const orderedPicks = pickedAssets;

  const menuAnchor = React.useMemo(
    () =>
      menu
        ? {
            getBoundingClientRect: () => ({
              left: menu.x,
              right: menu.x,
              width: 0,
              top: menu.y,
              bottom: menu.y - 4,
              height: 0,
            }),
            contains: () => false,
          }
        : emptyAnchor,
    [menu],
  );

  const folderFrameStyle = React.useMemo(() => {
    const style: Record<string, string> = {};
    if (leftW != null) style["--w-source"] = `${leftW}px`;
    if (rightW != null) style["--w-take"] = `${rightW}px`;
    return style as React.CSSProperties;
  }, [leftW, rightW]);

  const hiddenInput = (
    <input
      ref={fileInputRef}
      id={fileInputId}
      className="file-hidden"
      type="file"
      multiple
      accept="image/*,video/mp4,video/webm"
      aria-label="选择素材文件"
      onChange={(event) => {
        const files = [...(event.target.files ?? [])];
        event.target.value = "";
        if (files.length > 0) {
          onImportFiles?.(files, scope.type === "folder" ? scope.id : null);
        }
      }}
    />
  );

  return (
    <div
      className={cx("frame", className)}
      data-left={leftOpen}
      data-right={rightOpen}
      style={folderFrameStyle}
      data-testid="fable-vault"
    >
      <VaultSource
        scope={scope}
        live={live}
        trashedCount={trashedCount}
        boards={boards}
        folderTree={folderTree}
        usedTags={[...usedTags]}
        activeTags={tags}
        openIds={openIds}
        newFolderParent={newFolderParent}
        editingFolderId={editingFolderId}
        onScope={changeScope}
        onToggleTag={toggleTag}
        onClearTags={() => setTags([])}
        onToggleFolder={(id) =>
          setOpenIds((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
          })
        }
        onStartNewFolder={(parentId) => {
          if (parentId) {
            setOpenIds((prev) => new Set([...prev, parentId]));
          }
          setNewFolderParent(parentId);
        }}
        onCommitNewFolder={(name, parentId) => {
          setNewFolderParent(undefined);
          const trimmed = name.trim();
          if (trimmed) void onCreateFolder?.(trimmed, parentId);
        }}
        onCancelNewFolder={() => setNewFolderParent(undefined)}
        onStartRenameFolder={setEditingFolderId}
        onCommitRenameFolder={(slug, name) => {
          setEditingFolderId(null);
          const trimmed = name.trim();
          if (trimmed) void onRenameFolder?.(slug, trimmed);
        }}
        onCancelRenameFolder={() => setEditingFolderId(null)}
        onFolderMenu={(id, x, y) => setMenu({ type: "folder", id, x, y })}
        onMoveTo={(ids, folder) => moveTo(ids, folder)}
        onTrash={(ids) => trashAssets(ids)}
        onAddTagClick={() => {
          setTagInput((value) => (value ? "" : value));
          setTagInput("");
          setTagInputOpen((open) => !open);
        }}
        tagInputOpen={tagInputOpen}
        tagInput={tagInput}
        onTagInputChange={setTagInput}
        onTagInputCommit={() => void addTagToFocus(tagInput)}
        hasFocus={Boolean(focusId)}
      />

      <section className="well" aria-label="素材墙">
        <VaultBar
          title={title}
          count={visible.length}
          filters={filters}
          tags={tags}
          dirty={dirty}
          sort={sort}
          layout={layout}
          zoom={zoom}
          autoplay={autoplay}
          leftOpen={leftOpen}
          rightOpen={rightOpen}
          inTrash={inTrash}
          trashCount={trashedCount}
          inScope={inScope}
          onToggleLeft={() => setLeftOpen((value) => !value)}
          onToggleRight={() => setRightOpen((value) => !value)}
          onFilter={filter}
          onClearFilters={clearFilters}
          onSort={setSort}
          onLayout={setLayout}
          onZoom={setZoom}
          onAutoplay={() => setAutoplay((value) => !value)}
          onEmptyTrash={() => setDialog({ type: "emptyTrash" })}
        />
        <Spectrum assets={visible} hover={hoverHue} onHover={setHoverHue} onFilter={filter} />
        <Wall
          assets={visible}
          total={inScope.length}
          scope={scope}
          title={title}
          loading={Boolean(loading || (inTrash && loadingTrash))}
          layout={layout}
          zoom={zoom}
          focusId={focusId}
          picks={picks}
          hoverHue={hoverHue}
          arriving={arriving}
          autoplay={autoplay}
          hasMore={hasMore}
          loadingMore={loadingMore}
          scrollerRef={wallScrollerRef}
          boxesRef={wallBoxesRef}
          onFocus={focusTile}
          onOpen={openViewer}
          onTogglePick={togglePick}
          onContextMenu={(id, x, y) => {
            setFocusId(id);
            setMenu({ type: "asset", id, x, y });
          }}
          onClearFilters={clearFilters}
          onPickFiles={pickFiles}
          onLoadMore={onLoadMore}
          onZoom={setZoom}
          viewing={Boolean(viewer)}
          onClearFocus={() => setFocusId(null)}
        />
        <Tray
          assets={orderedPicks}
          inTrash={inTrash}
          onRemove={togglePick}
          onCompare={() => compare(picks)}
          onExtract={() => extract(picks)}
          onRestore={() => restoreAssets(picks)}
          onPurge={() => setDialog({ type: "purge", ids: [...picks] })}
          onClear={clearPicks}
        />
        {hiddenInput}
      </section>

      <Inspector
        assets={visible}
        scope={scope}
        scopeTitle={title}
        asset={focusAsset}
        allAssets={live}
        boards={boards}
        folderTree={folderTree}
        availableTags={availableTags}
        onUpdate={patchAsset}
        onExtract={extract}
        onSendToStudio={(asset) => onSendToStudio?.(asset.item)}
        onRestore={(id) => restoreAssets([id])}
        onPurge={(ids) => setDialog({ type: "purge", ids })}
        onCopy={copy}
        onOpenViewer={openViewer}
        onOpenExternal={onOpenExternal}
        onOpenVaultDirectory={onOpenVaultDirectory}
      />

      <Splitter side="left" width={leftW} open={leftOpen} onChange={setLeftW} />
      <Splitter side="right" width={rightW} open={rightOpen} onChange={setRightW} />

      {viewer && (
        <FableViewer
          viewer={viewer}
          assetsById={assetsById}
          visible={visible}
          picks={picks}
          onClose={() => setViewer(null)}
          onNavigate={(id) => {
            setViewer({ id, compare: null });
            setFocusId(id);
          }}
          onTogglePick={togglePick}
          onExtract={extract}
          onSendToStudio={(asset) => onSendToStudio?.(asset.item)}
          onCompareChange={(ids) => {
            const first = ids[0];
            if (!first) return;
            if (ids.length > 1) setViewer({ id: first, compare: ids });
            else setViewer({ id: first, compare: null });
          }}
        />
      )}

      {menu && (
        <Popover
          key={`${menu.type}-${menu.id}-${menu.x}-${menu.y}`}
          anchor={menuAnchor}
          label="右键菜单"
          className="menu menu--scroll"
          onClose={() => setMenu(null)}
        >
          <ContextMenuBody
            menu={menu}
            picks={picks}
            assetsById={assetsById}
            boards={boards}
            onClose={() => setMenu(null)}
            onOpenViewer={openViewer}
            onTogglePick={togglePick}
            onExtract={extract}
            onSendToStudio={(id) => {
              const asset = assetsById.get(id);
              if (asset) onSendToStudio?.(asset.item);
            }}
            onCopy={copy}
            onMoveTo={moveTo}
            onTrash={trashAssets}
            onRestore={restoreAssets}
            onPurge={(ids) => setDialog({ type: "purge", ids })}
            onStartNewFolder={(parentId) => {
              setNewFolderParent(parentId);
              setOpenIds((prev) => new Set([...prev, parentId]));
            }}
            onStartRenameFolder={setEditingFolderId}
            onDeleteFolder={(folder) => setDialog({ type: "deleteFolder", folder })}
          />
        </Popover>
      )}

      {dialog && (
        <FableDialogs
          dialog={dialog}
          assetsById={assetsById}
          onClose={() => setDialog(null)}
          onConfirm={(state) => {
            setDialog(null);
            if (state.type === "purge") {
              const ids = state.ids ?? [];
              if (ids.length > 0) void onDeletePermanently?.(ids);
              setPicks((prev) => prev.filter((id) => !ids.includes(id)));
              if (focusId && ids.includes(focusId)) setFocusId(null);
              if (viewer && ids.includes(viewer.id)) setViewer(null);
            } else if (state.type === "emptyTrash") {
              void onEmptyTrash?.();
              setPicks([]);
              setFocusId(null);
            } else if (state.type === "deleteFolder" && state.folder) {
              deleteFolderConfirmed(state.folder.slug);
            }
          }}
        />
      )}

      {keysOpen && <KeysDialog onClose={() => setKeysOpen(false)} />}
      <FableTooltip />
    </div>
  );
}

/* ========================================================================== */
/* Left: sources                                                              */
/* ========================================================================== */

function SourceRow({
  icon,
  label,
  count,
  active,
  drop,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: string;
  label: string;
  count?: number | string;
  active?: boolean;
  drop?: boolean;
}): React.ReactElement {
  return (
    <button
      type="button"
      className={cx("row", active && "is-on", drop && "is-drop")}
      aria-current={active || undefined}
      {...rest}
    >
      {icon && <Icon name={icon} />}
      <span className="row__name">{label}</span>
      <span className="row__count">{count}</span>
    </button>
  );
}

function useDropTarget(onDrop: (ids: string[]) => void): [
  boolean,
  {
    onDragEnter: React.DragEventHandler<HTMLElement>;
    onDragOver: React.DragEventHandler<HTMLElement>;
    onDragLeave: React.DragEventHandler<HTMLElement>;
    onDrop: React.DragEventHandler<HTMLElement>;
  },
] {
  const [over, setOver] = React.useState(false);
  const isAssetDrag = (event: React.DragEvent) =>
    Array.from(event.dataTransfer.types).includes("text/bower");
  const enter = (event: React.DragEvent<HTMLElement>) => {
    if (isAssetDrag(event)) {
      event.preventDefault();
      setOver(true);
    }
  };
  return [
    over,
    {
      onDragEnter: enter,
      onDragOver: enter,
      onDragLeave: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      },
      onDrop: (event) => {
        setOver(false);
        if (!isAssetDrag(event)) return;
        event.preventDefault();
        try {
          const raw = JSON.parse(event.dataTransfer.getData("text/bower") || "[]");
          if (Array.isArray(raw)) onDrop(raw.filter((id): id is string => typeof id === "string"));
        } catch {
          // ignore malformed drag payloads
        }
      },
    },
  ];
}

function FolderNode({
  node,
  depth,
  live,
  activeScope,
  openIds,
  editingFolderId,
  newFolderParent,
  onToggleFolder,
  onScope,
  onStartRenameFolder,
  onCommitRenameFolder,
  onCancelRenameFolder,
  onContextMenu,
  onMoveTo,
  onTrash,
  onCommitNewFolder,
  onCancelNewFolder,
  onStartNewFolder,
}: {
  node: FableFolderNode;
  depth: number;
  live: readonly FableAsset[];
  activeScope: FableScope;
  openIds: Set<string>;
  editingFolderId: string | null;
  newFolderParent: string | null | undefined;
  onToggleFolder: (id: string) => void;
  onScope: (scope: FableScope) => void;
  onStartRenameFolder: (id: string) => void;
  onCommitRenameFolder: (slug: string, name: string) => void;
  onCancelRenameFolder: () => void;
  onContextMenu: (id: string, x: number, y: number) => void;
  onMoveTo: (ids: string[], folder: string | null) => void;
  onTrash: (ids: string[]) => void;
  onCommitNewFolder: (name: string, parentId: string | null) => void;
  onCancelNewFolder: () => void;
  onStartNewFolder: (parentId: string) => void;
}): React.ReactElement {
  const { board, children, family } = node;
  const open = openIds.has(board.slug);
  const active = activeScope.type === "folder" && activeScope.id === board.slug;
  const [over, drop] = useDropTarget((ids) => onMoveTo(ids, board.slug));
  const editing = editingFolderId === board.slug;
  // Trash drop targets live on the footer row; folder rows only accept moves.
  void onTrash;
  void onStartNewFolder;
  const count = live.filter((asset) => asset.folders.some((folder) => family.has(folder))).length;
  const inputRef = React.useRef<HTMLInputElement>(null);
  const doneRef = React.useRef(false);
  React.useEffect(() => {
    if (editing) {
      doneRef.current = false;
      window.requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [editing]);
  if (editing) {
    return (
      <div className="row row--tree" style={{ "--depth": depth } as React.CSSProperties}>
        <input
          ref={inputRef}
          className="row__input"
          defaultValue={board.name}
          placeholder="文件夹名称"
          aria-label="文件夹名称"
          onBlur={(event) => {
            if (doneRef.current) return;
            doneRef.current = true;
            onCommitRenameFolder(board.slug, event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              doneRef.current = true;
              onCancelRenameFolder();
            }
          }}
        />
      </div>
    );
  }
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: nested folder buttons own keyboard focus inside this tree item
    <div
      role="treeitem"
      aria-expanded={children.length > 0 ? open : undefined}
      aria-selected={active}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer right-click opens the folder context menu */}
      <div
        className={cx("row", "row--tree", active && "is-on", over && "is-drop")}
        style={{ "--depth": depth } as React.CSSProperties}
        onContextMenu={(event) => {
          event.preventDefault();
          onContextMenu(board.slug, event.clientX, event.clientY);
        }}
        {...drop}
      >
        {children.length > 0 && (
          <button
            type="button"
            className={cx("row__twist", open && "is-open")}
            aria-label={open ? `收起 ${board.name}` : `展开 ${board.name}`}
            onClick={() => onToggleFolder(board.slug)}
          >
            <Icon name="right" size={12} />
          </button>
        )}
        <button
          type="button"
          className="row__hit"
          onClick={() => onScope({ type: "folder", id: board.slug })}
          onDoubleClick={() => onStartRenameFolder(board.slug)}
        >
          <span className="row__name">{board.name}</span>
          <span className="row__count">{count || ""}</span>
        </button>
      </div>
      {(open || newFolderParent === board.slug) && (
        // biome-ignore lint/a11y/useSemanticElements: ARIA tree groups are divs inside role=tree
        <div role="group">
          {open &&
            children.length > 0 &&
            children.map((child) => (
              <FolderNode
                key={child.board.slug}
                node={child}
                depth={depth + 1}
                live={live}
                activeScope={activeScope}
                openIds={openIds}
                editingFolderId={editingFolderId}
                newFolderParent={newFolderParent}
                onToggleFolder={onToggleFolder}
                onScope={onScope}
                onStartRenameFolder={onStartRenameFolder}
                onCommitRenameFolder={onCommitRenameFolder}
                onCancelRenameFolder={onCancelRenameFolder}
                onContextMenu={onContextMenu}
                onMoveTo={onMoveTo}
                onTrash={onTrash}
                onCommitNewFolder={onCommitNewFolder}
                onCancelNewFolder={onCancelNewFolder}
                onStartNewFolder={onStartNewFolder}
              />
            ))}
          {newFolderParent === board.slug && (
            <NewFolderRow
              depth={depth + 1}
              onCommit={(name) => onCommitNewFolder(name, board.slug)}
              onCancel={onCancelNewFolder}
            />
          )}
        </div>
      )}
    </div>
  );
}

function NewFolderRow({
  depth,
  onCommit,
  onCancel,
}: {
  depth: number;
  onCommit: (name: string) => void;
  onCancel: () => void;
}): React.ReactElement {
  const ref = React.useRef<HTMLInputElement>(null);
  const done = React.useRef(false);
  React.useEffect(() => {
    window.requestAnimationFrame(() => ref.current?.focus());
  }, []);
  const finish = (value: string) => {
    if (done.current) return;
    done.current = true;
    if (value.trim()) onCommit(value);
    else onCancel();
  };
  return (
    <div className="row row--tree" style={{ "--depth": depth } as React.CSSProperties}>
      <input
        ref={ref}
        className="row__input"
        placeholder="文件夹名称"
        aria-label="新文件夹名称"
        onBlur={(event) => finish(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          }
          if (event.key === "Escape") {
            done.current = true;
            onCancel();
          }
        }}
      />
    </div>
  );
}

function VaultSource({
  scope,
  live,
  trashedCount,
  boards,
  folderTree,
  usedTags,
  activeTags,
  openIds,
  editingFolderId,
  newFolderParent,
  onScope,
  onToggleTag,
  onClearTags,
  onToggleFolder,
  onStartNewFolder,
  onCommitNewFolder,
  onCancelNewFolder,
  onStartRenameFolder,
  onCommitRenameFolder,
  onCancelRenameFolder,
  onFolderMenu,
  onMoveTo,
  onTrash,
  onAddTagClick,
  tagInputOpen,
  tagInput,
  onTagInputChange,
  onTagInputCommit,
  hasFocus,
}: {
  scope: FableScope;
  live: readonly FableAsset[];
  trashedCount: number;
  boards: readonly BoardEntity[];
  folderTree: readonly FableFolderNode[];
  usedTags: string[];
  activeTags: readonly string[];
  openIds: Set<string>;
  editingFolderId: string | null;
  newFolderParent: string | null | undefined;
  onScope: (scope: FableScope) => void;
  onToggleTag: (tag: string) => void;
  onClearTags: () => void;
  onToggleFolder: (id: string) => void;
  onStartNewFolder: (parentId: string | null) => void;
  onCommitNewFolder: (name: string, parentId: string | null) => void;
  onCancelNewFolder: () => void;
  onStartRenameFolder: (id: string) => void;
  onCommitRenameFolder: (slug: string, name: string) => void;
  onCancelRenameFolder: () => void;
  onFolderMenu: (id: string, x: number, y: number) => void;
  onMoveTo: (ids: string[], folder: string | null) => void;
  onTrash: (ids: string[]) => void;
  onAddTagClick: () => void;
  tagInputOpen: boolean;
  tagInput: string;
  onTagInputChange: (value: string) => void;
  onTagInputCommit: () => void;
  hasFocus: boolean;
}): React.ReactElement {
  const [over, drop] = useDropTarget(onTrash);
  const hasDemo = live.some((asset) => asset.item.isDemo === true);
  const totalBytes = live.reduce((sum, asset) => sum + asset.bytes, 0);
  return (
    <aside className="source" aria-label="来源">
      <div className="source__scroll">
        <nav aria-label="智能文件夹">
          {SMART.map((smart) => {
            const count = live.filter((asset) => {
              if (smart.id === "recent") return Date.now() - asset.added < 7 * DAY;
              if (smart.id === "motion") return isMotion(asset);
              if (smart.id === "unfiled") return !asset.folder;
              if (smart.id === "untagged") return asset.tags.length === 0;
              return true;
            }).length;
            return (
              <SourceRow
                key={smart.id}
                icon={smart.icon}
                label={smart.name}
                count={count}
                active={scope.type === "smart" && scope.id === smart.id}
                onClick={() => onScope({ type: "smart", id: smart.id })}
              />
            );
          })}
        </nav>
        <section>
          <header className="source__head">
            <h2>文件夹</h2>
            <IconButton icon="plus" label="新建文件夹" onClick={() => onStartNewFolder(null)} />
          </header>
          <div role="tree" aria-label="文件夹">
            {folderTree.map((node) => (
              <FolderNode
                key={node.board.slug}
                node={node}
                depth={0}
                live={live}
                activeScope={scope}
                openIds={openIds}
                editingFolderId={editingFolderId}
                newFolderParent={newFolderParent}
                onToggleFolder={onToggleFolder}
                onScope={onScope}
                onStartRenameFolder={onStartRenameFolder}
                onCommitRenameFolder={onCommitRenameFolder}
                onCancelRenameFolder={onCancelRenameFolder}
                onContextMenu={onFolderMenu}
                onMoveTo={onMoveTo}
                onTrash={onTrash}
                onCommitNewFolder={onCommitNewFolder}
                onCancelNewFolder={onCancelNewFolder}
                onStartNewFolder={onStartNewFolder}
              />
            ))}
            {newFolderParent === null && (
              <NewFolderRow
                depth={0}
                onCommit={(name) => onCommitNewFolder(name, null)}
                onCancel={onCancelNewFolder}
              />
            )}
          </div>
        </section>
        <section>
          <header className="source__head">
            <h2>标签</h2>
            <span className="source__head-actions">
              {activeTags.length > 0 && (
                <button type="button" className="textbtn" onClick={onClearTags}>
                  清除
                </button>
              )}
              <IconButton
                icon="plus"
                label={hasFocus ? "给当前素材加标签" : "添加标签"}
                onClick={onAddTagClick}
              />
            </span>
          </header>
          {tagInputOpen && (
            <div className="source__taginput">
              <input
                value={tagInput}
                aria-label="输入标签名"
                placeholder="输入标签后回车"
                onChange={(event) => onTagInputChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") onTagInputCommit();
                  if (event.key === "Escape") onTagInputChange("");
                }}
              />
            </div>
          )}
          {usedTags.length > 0 ? (
            <div className="taggroup">
              <h3>全部</h3>
              <div className="chips">
                {usedTags.map((tag) => (
                  <button
                    type="button"
                    key={tag}
                    className={cx("chip", activeTags.includes(tag) && "is-on")}
                    aria-pressed={activeTags.includes(tag)}
                    onClick={() => onToggleTag(tag)}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <p className="source__empty">还没有标签。选一张素材，在右栏添加。</p>
          )}
        </section>
      </div>
      <footer className="source__foot">
        <SourceRow
          icon="trash"
          label="回收站"
          count={trashedCount || ""}
          active={scope.type === "trash"}
          drop={over}
          onClick={() => onScope({ type: "trash", id: "trash" })}
          {...drop}
        />
        <p className="source__vault">
          <b>{hasDemo ? "示例库" : "素材库"}</b>
          <span>
            {live.length} 项，{formatBytes(totalBytes)}，存在本机
          </span>
        </p>
      </footer>
    </aside>
  );
}

/* ========================================================================== */
/* Toolbar                                                                    */
/* ========================================================================== */

const FilterButton = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & {
    icon: string;
    label: string;
    value?: string;
    swatch?: string | null;
  }
>(function FilterButton({ icon, label, value, swatch, ...rest }, ref) {
  return (
    <button
      type="button"
      ref={ref}
      className={cx("filter", (value || swatch) && "is-on")}
      aria-label={value ? `${label}：${value}` : label}
      {...rest}
    >
      {swatch ? (
        <i className="filter__swatch" style={{ background: swatch }} />
      ) : (
        <Icon name={icon} />
      )}
      <span>{value || label}</span>
    </button>
  );
});

function ColorWheel({
  value,
  pool,
  onChange,
}: {
  value: ColorPick | null;
  pool: readonly FableAsset[];
  onChange: (patch: Partial<FableFilters>) => void;
}): React.ReactElement {
  const canvas = React.useRef<HTMLCanvasElement>(null);
  React.useEffect(() => {
    if (canvas.current) paintWheel(canvas.current);
  }, []);
  const pick: ColorPick = value ?? { h: 250, c: 0.12, tol: DEFAULT_TOLERANCE };
  const setPick = (next: ColorPick) => onChange({ color: next });
  const place = (h: number, r: number) => setPick({ ...pick, h, c: r * cuspAt(h).c });
  const drag = (event: React.PointerEvent<HTMLDivElement>) => {
    const el = canvas.current;
    if (!el) return;
    const b = el.getBoundingClientRect();
    const dx = event.clientX - b.left - WHEEL / 2;
    const dy = WHEEL / 2 - (event.clientY - b.top);
    const h = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
    const r = Math.min(1, Math.hypot(dx, dy) / (WHEEL / 2));
    place(h, r);
  };
  const [x, y] = wheelXY(pick.c, pick.h);
  const r = wheelRadius(pick.c, pick.h);
  const hits = value
    ? new Map(
        pool
          .map((asset) => [asset.id, colorMatch(asset.palette, pick, asset.signature)] as const)
          .filter(([, hit]) => Boolean(hit)),
      )
    : null;
  return (
    <>
      <div
        className="wheel"
        style={{ width: WHEEL, height: WHEEL }}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          drag(event);
        }}
        onPointerMove={(event) => {
          if (event.buttons) drag(event);
        }}
      >
        <canvas ref={canvas} />
        {pool.map((asset) => {
          const at = (hits?.get(asset.id) ?? asset.signature) as {
            c: number;
            h: number;
          };
          const [px, py] = wheelXY(at.c, at.h);
          return (
            <i
              key={asset.id}
              className={cx("wheel__dot", hits && !hits.has(asset.id) && "is-out")}
              style={{ transform: `translate(${px}px, ${py}px)` }}
            />
          );
        })}
        {value && (
          <span className="wheel__disc">
            <i
              className="wheel__ring"
              style={{ left: x, top: y, width: pick.tol * WHEEL, height: pick.tol * WHEEL }}
            />
          </span>
        )}
        {value && (
          <i className="wheel__pick" style={{ left: x, top: y, background: wheelColor(pick) }} />
        )}
      </div>
      <ParamRow
        label="色相"
        unit="°"
        min={0}
        max={359}
        value={Math.round(pick.h)}
        onChange={(h) => place(h, r)}
      />
      <ParamRow
        label="彩度"
        unit="%"
        min={0}
        max={100}
        value={Math.round(r * 100)}
        onChange={(v) => place(pick.h, v / 100)}
      />
      <ParamRow
        label="容差"
        unit="%"
        min={10}
        max={60}
        origin={DEFAULT_TOLERANCE * 100}
        value={Math.round(pick.tol * 100)}
        onChange={(v) => setPick({ ...pick, tol: v / 100 })}
      />
      <footer className="wheelpop__foot">
        <span>{value ? `${hits?.size ?? 0} 张命中` : "点色轮取色，每个点是一张素材"}</span>
        {value && (
          <button type="button" className="textbtn" onClick={() => onChange({ color: null })}>
            清除颜色
          </button>
        )}
      </footer>
    </>
  );
}

function ColorFilter({
  value,
  inScope,
  filters,
  tags,
  onFilter,
}: {
  value: ColorPick | null;
  inScope: readonly FableAsset[];
  filters: FableFilters;
  tags: readonly string[];
  onFilter: (patch: Partial<FableFilters>) => void;
}): React.ReactElement {
  const pool = React.useMemo(
    () => filterAssets(inScope, { filters: { ...filters, color: null }, tags, sort: "new" }),
    [inScope, filters, tags],
  );
  return (
    <Menu
      label="按主色筛选"
      className="wheelpop"
      trigger={(trigger) => (
        <FilterButton
          icon="color"
          label="颜色"
          swatch={value ? wheelColor(value) : null}
          value={value ? "主色" : ""}
          {...trigger}
        />
      )}
    >
      {() => <ColorWheel value={value} pool={pool} onChange={onFilter} />}
    </Menu>
  );
}

function SetFilter({
  icon,
  label,
  options,
  order,
  value,
  onChange,
  of,
  assets,
}: {
  icon: string;
  label: string;
  options: Record<string, string>;
  order: readonly string[];
  value: readonly string[];
  onChange: (next: string[]) => void;
  of: (asset: FableAsset) => string;
  assets: readonly FableAsset[];
}): React.ReactElement {
  const only = value.length === 1 ? value[0] : undefined;
  const text = only ? (options[only] ?? "") : value.length ? `${label} ${value.length}` : "";
  return (
    <Menu
      label={`按${label}筛选`}
      className="menu"
      trigger={(trigger) => <FilterButton icon={icon} label={label} value={text} {...trigger} />}
    >
      {() =>
        order.map((id) => (
          <MenuItem
            key={id}
            checked={value.includes(id)}
            hint={String(assets.filter((asset) => of(asset) === id).length)}
            onClick={() =>
              onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id])
            }
          >
            {options[id]}
          </MenuItem>
        ))
      }
    </Menu>
  );
}

function VaultBar({
  title,
  count,
  filters,
  tags,
  dirty,
  sort,
  layout,
  zoom,
  autoplay,
  leftOpen,
  rightOpen,
  inTrash,
  trashCount,
  inScope,
  onToggleLeft,
  onToggleRight,
  onFilter,
  onClearFilters,
  onSort,
  onLayout,
  onZoom,
  onAutoplay,
  onEmptyTrash,
}: {
  title: string;
  count: number;
  filters: FableFilters;
  tags: readonly string[];
  dirty: boolean;
  sort: FableSort;
  layout: "rows" | "columns";
  zoom: number;
  autoplay: boolean;
  leftOpen: boolean;
  rightOpen: boolean;
  inTrash: boolean;
  trashCount: number;
  inScope: readonly FableAsset[];
  onToggleLeft: () => void;
  onToggleRight: () => void;
  onFilter: (patch: Partial<FableFilters>) => void;
  onClearFilters: () => void;
  onSort: (sort: FableSort) => void;
  onLayout: (layout: "rows" | "columns") => void;
  onZoom: (zoom: number) => void;
  onAutoplay: () => void;
  onEmptyTrash: () => void;
}): React.ReactElement {
  const modKey = typeof navigator !== "undefined" && /Mac/.test(navigator.platform) ? "⌘" : "Ctrl ";
  return (
    <div className="bar">
      <IconButton
        icon="paneLeft"
        label={leftOpen ? "收起来源栏" : "展开来源栏"}
        hint={`${modKey}\\`}
        onClick={onToggleLeft}
      />
      <h1 className="bar__title">{title}</h1>
      <span className="bar__count">{count}</span>
      <div className="bar__filters">
        {filters.text && (
          <button
            type="button"
            className="filter is-on filter--text"
            aria-label={`清除关键词 ${filters.text}`}
            data-tip="清除关键词"
            onClick={() => onFilter({ text: "" })}
          >
            <Icon name="search" />
            <b>{filters.text}</b>
            <Icon name="close" size={10} />
          </button>
        )}
        <ColorFilter
          value={filters.color}
          inScope={inScope}
          filters={filters}
          tags={tags}
          onFilter={onFilter}
        />
        <SetFilter
          icon="kind"
          label="类型"
          options={KIND}
          order={KIND_ORDER}
          value={filters.kind}
          onChange={(kind) => onFilter({ kind: kind as FableFilters["kind"] })}
          of={(asset) => asset.kind}
          assets={inScope}
        />
        <SetFilter
          icon="shape"
          label="尺寸"
          options={SHAPE}
          order={SHAPE_ORDER}
          value={filters.shape}
          onChange={(shape) => onFilter({ shape: shape as FableFilters["shape"] })}
          of={shapeOf}
          assets={inScope}
        />
        <Menu
          label="按时间筛选"
          className="menu"
          trigger={(trigger) => (
            <FilterButton
              icon="calendar"
              label="时间"
              value={
                filters.since ? (SINCE.find(([days]) => days === filters.since)?.[1] ?? "") : ""
              }
              {...trigger}
            />
          )}
        >
          {(close) =>
            SINCE.map(([days, text]) => (
              <MenuItem
                key={days}
                checked={filters.since === days}
                onClick={() => {
                  onFilter({ since: days });
                  close();
                }}
              >
                {text}
              </MenuItem>
            ))
          }
        </Menu>
        {dirty && (
          <button type="button" className="textbtn" onClick={onClearFilters}>
            清除
          </button>
        )}
      </div>
      <span className="bar__space" />
      {inTrash && trashCount > 0 && (
        <Button size="s" onClick={onEmptyTrash}>
          清空回收站
        </Button>
      )}
      <Menu
        label="排序"
        className="menu"
        align="end"
        trigger={(trigger) => (
          <IconButton
            icon="sort"
            label={`排序：${SORTS.find(([id]) => id === sort)?.[1] ?? "收集时间"}`}
            active={trigger.open}
            onClick={trigger.onClick}
          />
        )}
      >
        {(close) =>
          SORTS.map(([id, text]) => (
            <MenuItem
              key={id}
              checked={sort === id}
              onClick={() => {
                onSort(id);
                close();
              }}
            >
              {text}
            </MenuItem>
          ))
        }
      </Menu>
      <Segmented
        label="排列方式"
        value={layout}
        onChange={onLayout}
        options={[
          ["rows", "等高行", "rows"],
          ["columns", "瀑布流", "columns"],
        ]}
      />
      <IconButton
        icon={autoplay ? "motion" : "pause"}
        label={autoplay ? "动效在视口内自动播放" : "动效已停，悬停时播放"}
        active={autoplay}
        onClick={onAutoplay}
      />
      <div className="bar__zoom" data-tip={`缩略图大小  ${modKey.trim()} 滚轮`}>
        <Scale
          label="缩略图大小"
          min={96}
          max={380}
          step={2}
          origin={186}
          value={zoom}
          onChange={onZoom}
        />
      </div>
      <IconButton
        icon="paneRight"
        label={rightOpen ? "收起检查器" : "展开检查器"}
        hint="I"
        onClick={onToggleRight}
      />
    </div>
  );
}

/* ========================================================================== */
/* Spectrum                                                                   */
/* ========================================================================== */

function Spectrum({
  assets,
  hover,
  onHover,
  onFilter,
}: {
  assets: readonly FableAsset[];
  hover: string | null;
  onHover: (id: string | null) => void;
  onFilter: (patch: Partial<FableFilters>) => void;
}): React.ReactElement {
  const sorted = React.useMemo(() => [...assets].sort((a, b) => hueRank(a) - hueRank(b)), [assets]);
  return (
    <div className="spectrum" aria-hidden="true" onPointerLeave={() => onHover(null)}>
      {sorted.map((asset) => (
        // biome-ignore lint/a11y/noStaticElementInteractions: decorative aria-hidden spectrum pointer shortcut
        // biome-ignore lint/a11y/useKeyWithClickEvents: decorative aria-hidden spectrum pointer shortcut
        <i
          key={asset.id}
          className={cx(hover === asset.id && "is-on")}
          style={{ background: asset.signature.hex }}
          onPointerEnter={() => onHover(asset.id)}
          onClick={() => {
            const sig = asset.signature;
            onFilter({
              color: {
                h: sig.h,
                c: sig.c,
                tol: sig.neutral ? 0.12 : DEFAULT_TOLERANCE,
              },
            });
            onHover(null);
          }}
        />
      ))}
    </div>
  );
}

/* ========================================================================== */
/* Wall                                                                       */
/* ========================================================================== */

function TileMotion({
  asset,
  autoplay,
  reduced,
}: {
  asset: FableAsset;
  autoplay: boolean;
  reduced: boolean;
}): React.ReactElement {
  const host = React.useRef<HTMLDivElement>(null);
  const video = React.useRef<HTMLVideoElement>(null);
  const hair = React.useRef<HTMLElement>(null);
  const inView = useInView(host);
  const [hand, setHand] = React.useState<"away" | "skim" | "rest">("away");
  const [hovered, setHovered] = React.useState(false);
  const rest = React.useRef<number | undefined>(undefined);
  const dur = asset.dur;
  const isVideo = asset.mediaKind === "video";

  React.useEffect(() => {
    const tile = host.current?.closest(".tile");
    if (!tile) return;
    const move = (event: Event) => {
      const pointer = event as PointerEvent;
      const b = tile.getBoundingClientRect();
      setHand("skim");
      setHovered(true);
      if (isVideo && video.current && dur > 0) {
        video.current.currentTime = clamp((pointer.clientX - b.left) / b.width, 0, 0.999) * dur;
      }
      window.clearTimeout(rest.current);
      rest.current = window.setTimeout(() => setHand("rest"), 500);
    };
    const leave = () => {
      window.clearTimeout(rest.current);
      setHand("away");
      setHovered(false);
    };
    tile.addEventListener("pointermove", move);
    tile.addEventListener("pointerleave", leave);
    return () => {
      tile.removeEventListener("pointermove", move);
      tile.removeEventListener("pointerleave", leave);
      window.clearTimeout(rest.current);
    };
  }, [dur, isVideo]);

  const shouldPlay =
    !reduced && inView && isVideo && (hand === "rest" || (hand === "away" && autoplay));

  React.useEffect(() => {
    const el = video.current;
    if (!el) return;
    if (shouldPlay) el.play().catch(() => undefined);
    else el.pause();
  }, [shouldPlay]);

  React.useEffect(() => {
    if (asset.kind !== "mp4" || !autoplay) return;
    const el = video.current;
    if (el && inView) el.play().catch(() => undefined);
  }, [asset.kind, autoplay, inView]);

  const gifActive = autoplay || hovered;
  if (!isVideo) {
    return (
      <div className="tile__motion" data-hand={hand}>
        <img
          src={gifActive ? asset.blobUrl || asset.thumbUrl : asset.thumbUrl}
          alt=""
          draggable={false}
          style={{ width: "100%", height: "100%", objectFit: "cover" }}
        />
        <span className="tile__time">
          {KIND[asset.kind]}
          {dur > 0 ? ` ${formatDuration(dur)}s` : ""}
        </span>
      </div>
    );
  }
  return (
    <div ref={host} className="tile__motion" data-hand={hand}>
      <video
        ref={video}
        src={asset.blobUrl || asset.thumbUrl}
        poster={asset.thumbUrl}
        muted
        loop
        playsInline
        preload="metadata"
        style={{ width: "100%", height: "100%", objectFit: "cover" }}
        onTimeUpdate={(event) => {
          if (hair.current && dur > 0) {
            hair.current.style.transform = `scaleX(${clamp((event.currentTarget.currentTime || 0) / dur)})`;
          }
        }}
      />
      <i className="tile__hair" ref={hair as React.RefObject<HTMLElement>} />
      <span className="tile__time">
        {KIND[asset.kind]}
        {dur > 0 ? ` ${formatDuration(dur)}s` : ""}
      </span>
    </div>
  );
}

const Tile = React.memo(function Tile({
  asset,
  x,
  y,
  w,
  h,
  tab,
  focused,
  order,
  lit,
  arriving,
  autoplay,
  reduced,
  dragIds,
  onFocus,
  onOpen,
  onTogglePick,
  onContextMenu,
}: {
  asset: FableAsset;
  x: number;
  y: number;
  w: number;
  h: number;
  tab: boolean;
  focused: boolean;
  order: number;
  lit: boolean;
  arriving: boolean;
  autoplay: boolean;
  reduced: boolean;
  dragIds: readonly string[];
  onFocus: (id: string) => void;
  onOpen: (id: string) => void;
  onTogglePick: (id: string) => void;
  onContextMenu: (id: string, x: number, y: number) => void;
}): React.ReactElement {
  const motion = isMotion(asset);
  const label = `${asset.name}，${KIND[asset.kind]}`;
  return (
    // biome-ignore lint/a11y/useSemanticElements: virtualized wall uses role=listitem inside a role=list sheet
    <div
      role="listitem"
      data-tile={asset.id}
      className={cx(
        "tile",
        focused && "is-focus",
        order > 0 && "is-picked",
        lit && "is-lit",
        arriving && "is-arriving",
      )}
      style={{ transform: `translate(${x}px, ${y}px)`, width: w, height: h }}
      draggable
      data-drag-ids={JSON.stringify(order > 0 ? [] : [asset.id])}
      onDragStart={(event) => {
        const ids = dragIds.length > 0 ? dragIds : [asset.id];
        event.dataTransfer.setData("text/bower", JSON.stringify(ids));
        event.dataTransfer.effectAllowed = "move";
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        onContextMenu(asset.id, event.clientX, event.clientY);
      }}
    >
      <div className="tile__image">
        {motion ? (
          <TileMotion asset={asset} autoplay={autoplay} reduced={reduced} />
        ) : (
          <img
            src={asset.thumbUrl || asset.blobUrl}
            alt=""
            draggable={false}
            loading="lazy"
            decoding="async"
            className={cx(isLong(asset) && "is-long")}
          />
        )}
      </div>
      <button
        type="button"
        className="tile__hit"
        tabIndex={tab ? 0 : -1}
        aria-label={label}
        aria-current={focused || undefined}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) onTogglePick(asset.id);
          else onFocus(asset.id);
        }}
        onFocus={() => onFocus(asset.id)}
        onDoubleClick={() => onOpen(asset.id)}
      />
      <button
        type="button"
        className="tile__pick"
        tabIndex={-1}
        aria-label={order > 0 ? `移出选片：${asset.name}` : `选片：${asset.name}`}
        aria-pressed={order > 0}
        onClick={(event) => {
          event.stopPropagation();
          onTogglePick(asset.id);
        }}
      >
        {order || ""}
      </button>
      <span className="tile__label">
        <b>{asset.name}</b>
        <span>
          {asset.w} × {asset.h}
        </span>
      </span>
    </div>
  );
});

function Wall({
  assets,
  total,
  scope,
  title,
  loading,
  layout,
  zoom,
  focusId,
  picks,
  hoverHue,
  arriving,
  autoplay,
  hasMore,
  loadingMore,
  scrollerRef,
  boxesRef,
  onFocus,
  onOpen,
  onTogglePick,
  onContextMenu,
  onClearFilters,
  onPickFiles,
  onLoadMore,
  onZoom,
  viewing,
  onClearFocus,
}: {
  assets: readonly FableAsset[];
  total: number;
  scope: FableScope;
  title: string;
  loading: boolean;
  layout: "rows" | "columns";
  zoom: number;
  focusId: string | null;
  picks: readonly string[];
  hoverHue: string | null;
  arriving: readonly string[];
  autoplay: boolean;
  hasMore?: boolean;
  loadingMore?: boolean;
  scrollerRef: React.RefObject<HTMLDivElement | null>;
  boxesRef: React.MutableRefObject<WallBox[]>;
  onFocus: (id: string) => void;
  onOpen: (id: string) => void;
  onTogglePick: (id: string) => void;
  onContextMenu: (id: string, x: number, y: number) => void;
  onClearFilters: () => void;
  onPickFiles: () => void;
  onLoadMore?: () => void;
  onZoom: React.Dispatch<React.SetStateAction<number>>;
  viewing: boolean;
  onClearFocus: () => void;
}): React.ReactElement {
  const size = useSize(scrollerRef as React.RefObject<HTMLElement | null>);
  const width = size.w > 0 ? size.w - WALL_PAD * 2 : 880;
  const viewH = size.h > 0 ? size.h : 720;
  const { boxes, height } = React.useMemo(
    () => (layout === "rows" ? layoutRows : layoutColumns)(assets, Math.max(width, 10), zoom),
    [assets, width, zoom, layout],
  );
  boxesRef.current = boxes;
  const [scrollTop, setScrollTop] = React.useState(0);
  const rafRef = React.useRef(0);
  const reduced = React.useMemo(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    [],
  );

  const scopeKey = `${scope.type}:${scope.id}`;
  React.useEffect(() => {
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
    setScrollTop(0);
    void scopeKey;
  }, [scopeKey, scrollerRef]);

  React.useEffect(() => {
    if (arriving.length > 0 && scrollerRef.current) {
      scrollerRef.current.scrollTop = 0;
    }
  }, [arriving.length, scrollerRef]);

  React.useEffect(() => {
    if (!hoverHue) return;
    const box = boxes.find((item) => item.asset.id === hoverHue);
    const scroller = scrollerRef.current;
    if (!box || !scroller) return;
    const top = box.y;
    const viewBottom = scroller.scrollTop + scroller.clientHeight;
    if (top < scroller.scrollTop || top + box.h > viewBottom) {
      scroller.scrollTo({
        top: Math.max(0, top - scroller.clientHeight / 3),
        behavior: reduced ? "auto" : "smooth",
      });
    }
  }, [hoverHue, boxes, scrollerRef, reduced]);

  React.useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      onZoom((value) => Math.round(clamp(value * Math.exp(-event.deltaY * 0.004), 96, 380)));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [onZoom, scrollerRef]);

  React.useEffect(() => {
    if (!hasMore || loadingMore || assets.length === 0 || assets.length >= 120) return;
    onLoadMore?.();
  }, [hasMore, loadingMore, assets.length, onLoadMore]);

  const handleScroll = React.useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = 0;
      const el = scrollerRef.current;
      if (!el) return;
      setScrollTop(el.scrollTop);
      if (hasMore && !loadingMore && el.scrollTop + el.clientHeight > el.scrollHeight - 640) {
        onLoadMore?.();
      }
    });
  }, [hasMore, loadingMore, onLoadMore, scrollerRef]);

  React.useEffect(
    () => () => {
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
    },
    [],
  );

  const overscan = 600;
  const windows = new Set<number>();
  const rendered = boxes.filter((box, index) => {
    const inViewport =
      box.y + box.h >= scrollTop - overscan && box.y <= scrollTop + viewH + overscan;
    if (inViewport) windows.add(index);
    return inViewport;
  });
  // Always keep focused and hovered tiles mounted so keyboard and spectrum navigation resolve.
  for (const specialId of [focusId, hoverHue]) {
    if (!specialId) continue;
    const index = boxes.findIndex((box) => box.asset.id === specialId);
    const special = index >= 0 ? boxes[index] : undefined;
    if (special && !windows.has(index)) {
      windows.add(index);
      rendered.push(special);
    }
  }
  rendered.sort((a, b) => boxes.indexOf(a) - boxes.indexOf(b));
  const tabId = focusId ?? boxes[0]?.asset.id ?? null;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: blank wall click clears focus like the prototype
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape and arrow keys cover keyboard clearing/navigation
    <div
      className="wall"
      ref={scrollerRef}
      onScroll={handleScroll}
      onClick={(event) => {
        const target = event.target as HTMLElement;
        if (target === event.currentTarget || target.classList.contains("wall__sheet")) {
          onClearFocus();
        }
      }}
    >
      {assets.length > 0 ? (
        // biome-ignore lint/a11y/useSemanticElements: virtualized absolutely-positioned sheet cannot be a plain ul
        <div
          className={cx("wall__sheet", hoverHue && "is-scanning")}
          role="list"
          style={{ height }}
        >
          {rendered.map((box) => {
            const order = picks.indexOf(box.asset.id) + 1;
            const dragIds = picks.includes(box.asset.id) ? [...picks] : [box.asset.id];
            return (
              <Tile
                key={box.asset.id}
                asset={box.asset}
                x={box.x}
                y={box.y}
                w={box.w}
                h={box.h}
                tab={box.asset.id === tabId}
                focused={focusId === box.asset.id}
                order={order}
                lit={hoverHue === box.asset.id}
                arriving={arriving.includes(box.asset.id)}
                autoplay={autoplay && !viewing}
                reduced={reduced}
                dragIds={dragIds}
                onFocus={(id) => onFocus(id)}
                onOpen={onOpen}
                onTogglePick={onTogglePick}
                onContextMenu={onContextMenu}
              />
            );
          })}
        </div>
      ) : loading ? (
        <div className="empty">
          <h2>正在读取素材…</h2>
          <p>本地库正在整理缩略图和主色。</p>
        </div>
      ) : (
        <EmptyWall
          total={total}
          scope={scope}
          title={title}
          onClearFilters={onClearFilters}
          onPickFiles={onPickFiles}
        />
      )}
      {hasMore && assets.length > 0 && (
        <div className="wall__more">
          <Button size="s" disabled={loadingMore} onClick={() => onLoadMore?.()}>
            {loadingMore ? "加载中…" : "加载更多"}
          </Button>
        </div>
      )}
    </div>
  );
}

function EmptyWall({
  total,
  scope,
  title,
  onClearFilters,
  onPickFiles,
}: {
  total: number;
  scope: FableScope;
  title: string;
  onClearFilters: () => void;
  onPickFiles: () => void;
}): React.ReactElement {
  if (total > 0) {
    return (
      <div className="empty">
        <h2>没有素材同时满足这些条件</h2>
        <p>
          「{title}」里有 {total} 张，放宽条件或者清掉筛选就能看到。
        </p>
        <Button onClick={onClearFilters}>清除筛选</Button>
      </div>
    );
  }
  if (scope.type === "trash") {
    return (
      <div className="empty">
        <h2>回收站是空的</h2>
        <p>删除的素材先到这里，清空之前都能恢复。</p>
      </div>
    );
  }
  return (
    <div className="empty">
      <h2>「{title}」还没有素材</h2>
      <p>把图片、GIF 或 MP4 拖进窗口任意位置，或者在浏览器里用扩展一键收集。</p>
      <Button icon="upload" onClick={onPickFiles}>
        选择文件
      </Button>
    </div>
  );
}

/* ========================================================================== */
/* Tray                                                                       */
/* ========================================================================== */

function Tray({
  assets,
  inTrash,
  onRemove,
  onCompare,
  onExtract,
  onRestore,
  onPurge,
  onClear,
}: {
  assets: readonly FableAsset[];
  inTrash: boolean;
  onRemove: (id: string) => void;
  onCompare: () => void;
  onExtract: () => void;
  onRestore: () => void;
  onPurge: () => void;
  onClear: () => void;
}): React.ReactElement | null {
  if (assets.length === 0) return null;
  return (
    <section className="tray" aria-label="选片台">
      <ol className="tray__strip">
        {assets.slice(0, 8).map((asset, index) => (
          <li key={asset.id}>
            <button
              type="button"
              aria-label={`移出选片：${asset.name}`}
              data-tip={`移出「${asset.name}」`}
              onClick={() => onRemove(asset.id)}
            >
              <img className="thumb" src={asset.thumbUrl} alt="" draggable={false} />
              <b>{index + 1}</b>
            </button>
          </li>
        ))}
      </ol>
      {assets.length > 8 && <span className="tray__more">等 {assets.length} 张</span>}
      {inTrash ? (
        <>
          <Button icon="restore" onClick={onRestore}>
            恢复
          </Button>
          <Button onClick={onPurge}>彻底删除</Button>
        </>
      ) : (
        <>
          <Button icon="compare" disabled={assets.length < 2} onClick={onCompare}>
            对比
          </Button>
          <Button kind="primary" icon="dna" onClick={onExtract}>
            提炼 Taste DNA
          </Button>
        </>
      )}
      <IconButton icon="close" label="清空选片" onClick={onClear} />
    </section>
  );
}

/* ========================================================================== */
/* Inspector                                                                  */
/* ========================================================================== */

function PaletteBar({
  palette,
  onCopy,
}: {
  palette: ReadonlyArray<{ hex: string; share: number }>;
  onCopy: (text: string, message: string) => void;
}): React.ReactElement | null {
  const [hover, setHover] = React.useState<string | null>(null);
  if (palette.length === 0) return null;
  return (
    <section className="sect">
      <h2>
        主色<span>{hover || "点击复制"}</span>
      </h2>
      <div className="palette" onPointerLeave={() => setHover(null)}>
        {palette.slice(0, 6).map((color) => (
          <button
            type="button"
            key={color.hex}
            aria-label={`复制 ${color.hex}`}
            style={{ flexGrow: Math.sqrt(color.share || 1), background: color.hex }}
            onPointerEnter={() =>
              setHover(color.share ? `${color.hex}  ${Math.round(color.share * 100)}%` : color.hex)
            }
            onFocus={() => setHover(color.hex)}
            onBlur={() => setHover(null)}
            onClick={() => onCopy(color.hex, `${color.hex} 已复制`)}
          />
        ))}
      </div>
    </section>
  );
}

function DimReadout({ asset }: { asset: FableAsset }): React.ReactElement {
  const dims = React.useMemo(() => readDims(asset), [asset]);
  const readable = [...DIM_META].filter((dim) => dims[dim.id]);
  const rest = [...DIM_META].filter((dim) => !dims[dim.id]);
  return (
    <section className="sect">
      <h2>
        审美读数
        {readable.length > 0 && (
          <span>
            {readable.length} / {DIM_META.length} 维
          </span>
        )}
      </h2>
      {readable.length > 0 ? (
        <>
          <ul className="dims is-fresh">
            {readable.map((dim, index) => {
              const read = dims[dim.id];
              if (!read) return null;
              return (
                <li key={dim.id} style={{ "--i": index } as React.CSSProperties}>
                  <DimGlyph id={dim.id} p={read.p} colors={read.colors} />
                  <span>{dim.zh}</span>
                  <b>{read.text}</b>
                </li>
              );
            })}
          </ul>
          {rest.length > 0 && (
            <p className="dims__rest">
              {KIND[asset.kind]}读不出{rest.map((dim) => dim.zh).join("、")}
            </p>
          )}
          <p className="dims__note">
            由真实主色与现有 DNA 引擎推算，无原始版式数据时只列可计算项。
          </p>
        </>
      ) : (
        <div className="extract">
          <span>还没读出主色</span>
          <b>重新导入后可读取</b>
        </div>
      )}
    </section>
  );
}

const DIM_META = [
  { id: "color", zh: "色彩" },
  { id: "surface", zh: "表面" },
  { id: "border", zh: "描边" },
  { id: "type", zh: "字体" },
  { id: "radius", zh: "圆角" },
  { id: "space", zh: "间距" },
  { id: "elev", zh: "层级" },
  { id: "motion", zh: "动效" },
] as const;

function TagEditor({
  asset,
  availableTags,
  onUpdate,
}: {
  asset: FableAsset;
  availableTags: readonly string[];
  onUpdate: (id: string, input: UpdateInspirationInput) => unknown;
}): React.ReactElement {
  const setTags = (tags: string[]) => void onUpdate(asset.id, { id: asset.id, tags });
  return (
    <section className="sect">
      <h2>标签</h2>
      <div className="chips">
        {asset.tags.map((tag) => (
          <button
            type="button"
            key={tag}
            className="chip chip--held"
            aria-label={`移除标签 ${tag}`}
            onClick={() => setTags(asset.tags.filter((value) => value !== tag))}
          >
            {tag}
            <Icon name="close" size={10} />
          </button>
        ))}
        <Menu
          label="加标签"
          className="tagpick"
          align="end"
          trigger={(trigger) => (
            <button
              type="button"
              className="chip chip--add"
              aria-label="加标签"
              aria-expanded={trigger.open}
              onClick={trigger.onClick}
            >
              <Icon name="plus" size={10} />
              {asset.tags.length === 0 ? "加标签" : ""}
            </button>
          )}
        >
          {() => <TagPicker tags={asset.tags} available={availableTags} onChange={setTags} />}
        </Menu>
      </div>
    </section>
  );
}

function TagPicker({
  tags,
  available,
  onChange,
}: {
  tags: readonly string[];
  available: readonly string[];
  onChange: (tags: string[]) => void;
}): React.ReactElement {
  const [text, setText] = React.useState("");
  const name = text.trim();
  const q = name.toLowerCase();
  const matches = available.filter((tag) => tag.toLowerCase().includes(q));
  const exact = matches.find((tag) => tag.toLowerCase() === q);
  const next = q ? (exact ?? matches[0] ?? null) : null;
  const toggle = (tag: string) =>
    onChange(tags.includes(tag) ? tags.filter((value) => value !== tag) : [...tags, tag]);
  const add = (tag: string) => {
    if (!tags.includes(tag)) onChange([...tags, tag]);
    setText("");
  };
  return (
    <>
      <input
        className="tagpick__input"
        aria-label="搜标签，或者输入新标签"
        placeholder="搜标签，或者输入新标签"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && name && !event.nativeEvent.isComposing) {
            add(next ?? name);
          }
        }}
      />
      {matches.length > 0 && (
        <div className="taggroup">
          <h3>全部</h3>
          <div className="chips">
            {matches.map((tag) => (
              <button
                type="button"
                key={tag}
                className={cx("chip", tags.includes(tag) && "is-on", tag === next && "is-next")}
                aria-pressed={tags.includes(tag)}
                onClick={() => toggle(tag)}
              >
                {tag}
              </button>
            ))}
          </div>
        </div>
      )}
      {name && !exact && (
        <MenuItem icon="plus" hint={next ? undefined : "↵"} onClick={() => add(name)}>
          新建「{name}」
        </MenuItem>
      )}
    </>
  );
}

function folderOptions(
  nodes: readonly FableFolderNode[],
  value: string | null,
  onPick: (folder: string | null) => void,
  depth = 0,
): React.ReactNode[] {
  return nodes.flatMap((node) => [
    <button
      type="button"
      key={node.board.slug}
      className={cx("menuitem", value === node.board.slug && "is-on")}
      style={{ paddingLeft: 10 + depth * 14 }}
      onClick={() => onPick(node.board.slug)}
    >
      <span>{node.board.name}</span>
      {value === node.board.slug && <Icon name="check" />}
    </button>,
    ...folderOptions(node.children, value, onPick, depth + 1),
  ]);
}

function FolderPicker({
  asset,
  boards,
  folderTree,
  onUpdate,
}: {
  asset: FableAsset;
  boards: readonly BoardEntity[];
  folderTree: readonly FableFolderNode[];
  onUpdate: (id: string, input: UpdateInspirationInput) => unknown;
}): React.ReactElement {
  const name = asset.folder
    ? (boards.find((board) => board.slug === asset.folder)?.name ?? "文件夹")
    : "未分类";
  return (
    <Menu
      label="移动到文件夹"
      className="menu menu--scroll"
      align="end"
      trigger={(trigger) => (
        <button
          type="button"
          className="linkbtn"
          aria-expanded={trigger.open}
          onClick={trigger.onClick}
        >
          {name}
          <Icon name="down" size={10} />
        </button>
      )}
    >
      {(close) => (
        <>
          <MenuItem
            checked={!asset.folder}
            onClick={() => {
              close();
              if (asset.folder) {
                void onUpdate(asset.id, { id: asset.id, boardSlugs: [] });
              }
            }}
          >
            未分类
          </MenuItem>
          {folderOptions(folderTree, asset.folder, (folder) => {
            close();
            if (folder && folder !== asset.folder) {
              void onUpdate(asset.id, { id: asset.id, boardSlugs: [folder] });
            }
          })}
        </>
      )}
    </Menu>
  );
}

function AssetInspector({
  asset,
  allAssets,
  availableTags,
  boards,
  folderTree,
  onUpdate,
  onExtract,
  onSendToStudio,
  onCopy,
  onOpenViewer,
  onOpenExternal,
  onOpenVaultDirectory,
}: {
  asset: FableAsset;
  allAssets: readonly FableAsset[];
  availableTags: readonly string[];
  boards: readonly BoardEntity[];
  folderTree: readonly FableFolderNode[];
  onUpdate: (id: string, input: UpdateInspirationInput) => unknown;
  onExtract: (ids: string[]) => void;
  onSendToStudio: (asset: FableAsset) => void;
  onCopy: (text: string, message: string) => void;
  onOpenViewer: (id: string) => void;
  onOpenExternal?: (url: string) => unknown;
  onOpenVaultDirectory?: () => unknown;
}): React.ReactElement {
  void allAssets;
  const motion = isMotion(asset);
  const duration = asset.dur > 0 ? `，${asset.dur.toFixed(1)} 秒` : "";
  return (
    <aside className="take" aria-label="检查器">
      <div className="take__scroll">
        <header className="take__head">
          <input
            className="take__name"
            aria-label="素材名称"
            defaultValue={asset.name}
            key={`${asset.id}-name`}
            onBlur={(event) => {
              const name = event.target.value.trim() || asset.name;
              if (name !== asset.name) void onUpdate(asset.id, { id: asset.id, title: name });
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
          />
          <p>
            {KIND[asset.kind]}，{asset.w} × {asset.h}
            {motion ? duration : ""}
          </p>
        </header>
        <div className="take__actions">
          {motion ? (
            <>
              <Button kind="primary" icon="bench" onClick={() => onSendToStudio(asset)}>
                送入组件工坊
              </Button>
              <Button
                icon="dna"
                aria-label="提炼 Taste DNA"
                data-tip="提炼 Taste DNA"
                onClick={() => onExtract([asset.id])}
              />
            </>
          ) : (
            <>
              <Button kind="primary" icon="dna" onClick={() => onExtract([asset.id])}>
                提炼 Taste DNA
              </Button>
              <Button
                icon="bench"
                aria-label="送入组件工坊"
                data-tip="送入组件工坊"
                onClick={() => onSendToStudio(asset)}
              />
            </>
          )}
          <Button
            icon="expand"
            aria-label="沉浸查看"
            data-tip="沉浸查看  空格"
            onClick={() => onOpenViewer(asset.id)}
          />
        </div>
        <PaletteBar palette={asset.palette} onCopy={onCopy} />
        <DimReadout asset={asset} />
        <TagEditor asset={asset} availableTags={availableTags} onUpdate={onUpdate} />
        <section className="sect">
          <h2>备注</h2>
          <textarea
            className="note"
            aria-label="备注"
            rows={2}
            placeholder="为什么收它"
            key={`${asset.id}-note`}
            defaultValue={asset.note}
            onBlur={(event) => {
              if (event.target.value !== asset.note) {
                void onUpdate(asset.id, { id: asset.id, notes: event.target.value });
              }
            }}
          />
        </section>
        <dl className="facts">
          <dt>文件夹</dt>
          <dd>
            <FolderPicker
              asset={asset}
              boards={boards}
              folderTree={folderTree}
              onUpdate={onUpdate}
            />
          </dd>
          {asset.sourceUrl && asset.source && (
            <>
              <dt>来源</dt>
              <dd>
                <button
                  type="button"
                  className="linkbtn"
                  onClick={() => onCopy(asset.sourceUrl ?? "", "来源地址已复制")}
                >
                  {asset.source}
                </button>
              </dd>
            </>
          )}
          <dt>大小</dt>
          <dd>{formatBytes(asset.bytes)}</dd>
          <dt>收集</dt>
          <dd>{formatDate(asset.added)}</dd>
        </dl>
        <section className="sect">
          <h2>操作</h2>
          <div className="chips">
            <button
              type="button"
              className="chip"
              onClick={() => onCopy(asset.id, "素材 ID 已复制")}
            >
              复制素材 ID
            </button>
            {asset.sourceUrl && onOpenExternal && (
              <button
                type="button"
                className="chip"
                onClick={() => void onOpenExternal(asset.sourceUrl ?? "")}
              >
                打开来源链接
              </button>
            )}
            {onOpenVaultDirectory && (
              <button type="button" className="chip" onClick={() => void onOpenVaultDirectory()}>
                打开本地库目录
              </button>
            )}
          </div>
        </section>
      </div>
    </aside>
  );
}

function TrashInspector({
  asset,
  onRestore,
  onPurge,
  onCopy,
}: {
  asset: FableAsset;
  onRestore: (id: string) => void;
  onPurge: (ids: string[]) => void;
  onCopy: (text: string, message: string) => void;
}): React.ReactElement {
  return (
    <aside className="take" aria-label="检查器">
      <div className="take__scroll">
        <header className="take__head">
          <h2 className="take__name">{asset.name}</h2>
          <p>在回收站里，恢复后回到原来的文件夹。</p>
        </header>
        <div className="take__actions">
          <Button kind="primary" icon="restore" onClick={() => onRestore(asset.id)}>
            恢复
          </Button>
          <Button onClick={() => onPurge([asset.id])}>彻底删除</Button>
        </div>
        <PaletteBar palette={asset.palette} onCopy={onCopy} />
      </div>
    </aside>
  );
}

function ScopeSummary({
  assets,
  scope,
  title,
  onExtract,
  onCopy,
}: {
  assets: readonly FableAsset[];
  scope: FableScope;
  title: string;
  onExtract: (ids: string[]) => void;
  onCopy: (text: string, message: string) => void;
}): React.ReactElement {
  const colors = React.useMemo(() => {
    const list = assets
      .map((asset) => ({ hex: asset.signature.hex, l: asset.signature.l, h: asset.signature.h }))
      .filter((color) => color.l >= 0.03);
    list.sort((a, b) => ((a.h + 335) % 360) - ((b.h + 335) % 360));
    const step = Math.max(1, Math.ceil(list.length / 6));
    return list
      .filter((_, index) => index % step === 0)
      .slice(0, 6)
      .map(({ hex }) => ({ hex, share: 1 }));
  }, [assets]);
  const kinds = KIND_ORDER.map((kind) => ({
    kind,
    label: KIND[kind],
    count: assets.filter((asset) => asset.kind === kind).length,
  })).filter((item) => item.count > 0);
  const inTrash = scope.type === "trash";
  return (
    <aside className="take" aria-label="检查器">
      <div className="take__scroll">
        <header className="take__head">
          <h2 className="take__name">{title}</h2>
          <p>
            {assets.length} 张素材
            {assets.length > 0 && `，${formatBytes(assets.reduce((n, a) => n + a.bytes, 0))}`}
          </p>
        </header>
        {!inTrash && assets.length > 1 && assets.length <= 8 && (
          <div className="take__actions">
            <Button
              kind="primary"
              icon="dna"
              onClick={() => onExtract(assets.map((asset) => asset.id))}
            >
              提炼这 {assets.length} 张
            </Button>
          </div>
        )}
        {colors.length > 1 && <PaletteBar palette={colors} onCopy={onCopy} />}
        <dl className="facts">
          {kinds.map((item) => (
            <React.Fragment key={item.kind}>
              <dt>{item.label}</dt>
              <dd>{item.count}</dd>
            </React.Fragment>
          ))}
        </dl>
        {assets.length > 0 && (
          <p className="take__hint">
            {inTrash
              ? "点一张可以恢复，或者彻底删除。"
              : "点一张看它的主色、读数和来源。按 P 选片，挑好一组再一起提炼。"}
          </p>
        )}
      </div>
    </aside>
  );
}

function Inspector({
  assets,
  scope,
  scopeTitle,
  asset,
  allAssets,
  boards,
  folderTree,
  availableTags,
  onUpdate,
  onExtract,
  onSendToStudio,
  onRestore,
  onPurge,
  onCopy,
  onOpenViewer,
  onOpenExternal,
  onOpenVaultDirectory,
}: {
  assets: readonly FableAsset[];
  scope: FableScope;
  scopeTitle: string;
  asset?: FableAsset;
  allAssets: readonly FableAsset[];
  boards: readonly BoardEntity[];
  folderTree: readonly FableFolderNode[];
  availableTags: readonly string[];
  onUpdate: (id: string, input: UpdateInspirationInput) => unknown;
  onExtract: (ids: string[]) => void;
  onSendToStudio: (asset: FableAsset) => void;
  onRestore: (id: string) => void;
  onPurge: (ids: string[]) => void;
  onCopy: (text: string, message: string) => void;
  onOpenViewer: (id: string) => void;
  onOpenExternal?: (url: string) => unknown;
  onOpenVaultDirectory?: () => unknown;
}): React.ReactElement {
  if (!asset) {
    return (
      <ScopeSummary
        assets={assets}
        scope={scope}
        title={scopeTitle}
        onExtract={onExtract}
        onCopy={onCopy}
      />
    );
  }
  if (asset.deleted) {
    return <TrashInspector asset={asset} onRestore={onRestore} onPurge={onPurge} onCopy={onCopy} />;
  }
  return (
    <AssetInspector
      key={asset.id}
      asset={asset}
      allAssets={allAssets}
      availableTags={availableTags}
      boards={boards}
      folderTree={folderTree}
      onUpdate={onUpdate}
      onExtract={onExtract}
      onSendToStudio={onSendToStudio}
      onCopy={onCopy}
      onOpenViewer={onOpenViewer}
      onOpenExternal={onOpenExternal}
      onOpenVaultDirectory={onOpenVaultDirectory}
    />
  );
}

/* ========================================================================== */
/* Splitters                                                                  */
/* ========================================================================== */

const PANES = {
  left: { min: 168, max: 320, rest: 212, sign: 1, label: "来源栏宽度" },
  right: { min: 248, max: 420, rest: 296, sign: -1, label: "右栏宽度" },
} as const;

function Splitter({
  side,
  width,
  open,
  onChange,
}: {
  side: "left" | "right";
  width: number | null;
  open: boolean;
  onChange: (width: number | null) => void;
}): React.ReactElement | null {
  const pane = PANES[side];
  const from = React.useRef<{ x: number; w: number } | null>(null);
  const [resizing, setResizing] = React.useState(false);
  if (!open) return null;
  const currentWidth = width ?? pane.rest;
  const clampWidth = (value: number) => Math.round(clamp(value, pane.min, pane.max));
  return (
    // biome-ignore lint/a11y/useSemanticElements: focusable splitter implements the ARIA separator pattern
    <div
      className={cx("split", `split--${side}`)}
      role="separator"
      aria-orientation="vertical"
      aria-label={pane.label}
      aria-valuemin={pane.min}
      aria-valuemax={pane.max}
      aria-valuenow={currentWidth}
      tabIndex={0}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        const parent = event.currentTarget.parentElement;
        const selector = side === "left" ? ".source" : ".take";
        const el = parent?.querySelector<HTMLElement>(selector);
        from.current = { x: event.clientX, w: el?.getBoundingClientRect().width ?? currentWidth };
        setResizing(true);
      }}
      onPointerMove={(event) => {
        if (!from.current) return;
        onChange(clampWidth(from.current.w + (event.clientX - from.current.x) * pane.sign));
      }}
      onPointerUp={(event) => {
        from.current = null;
        setResizing(false);
        try {
          event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
          // ignore
        }
      }}
      onPointerCancel={() => {
        from.current = null;
        setResizing(false);
      }}
      onDoubleClick={() => onChange(null)}
      onKeyDown={(event) => {
        const delta = event.key === "ArrowLeft" ? -8 : event.key === "ArrowRight" ? 8 : 0;
        if (!delta) return;
        event.preventDefault();
        onChange(clampWidth(currentWidth + delta * pane.sign));
      }}
      data-resizing={resizing || undefined}
    />
  );
}

/* ========================================================================== */
/* Context menu                                                               */
/* ========================================================================== */

function ContextMenuBody({
  menu,
  picks,
  assetsById,
  boards,
  onClose,
  onOpenViewer,
  onTogglePick,
  onExtract,
  onSendToStudio,
  onCopy,
  onMoveTo,
  onTrash,
  onRestore,
  onPurge,
  onStartNewFolder,
  onStartRenameFolder,
  onDeleteFolder,
}: {
  menu: { type: "asset" | "folder"; id: string; x: number; y: number };
  picks: readonly string[];
  assetsById: ReadonlyMap<string, FableAsset>;
  boards: readonly BoardEntity[];
  onClose: () => void;
  onOpenViewer: (id: string) => void;
  onTogglePick: (id: string) => void;
  onExtract: (ids: string[]) => void;
  onSendToStudio: (id: string) => void;
  onCopy: (text: string, message: string) => void;
  onMoveTo: (ids: string[], folder: string | null) => void;
  onTrash: (ids: string[]) => void;
  onRestore: (ids: string[]) => void;
  onPurge: (ids: string[]) => void;
  onStartNewFolder: (parentId: string) => void;
  onStartRenameFolder: (id: string) => void;
  onDeleteFolder: (folder: { slug: string; name: string }) => void;
}): React.ReactElement | null {
  const [moving, setMoving] = React.useState(false);
  const asset = menu.type === "asset" ? assetsById.get(menu.id) : undefined;
  if (menu.type === "folder") {
    const board = boards.find((b) => b.slug === menu.id);
    if (!board) return null;
    const then = (fn: () => void) => () => {
      onClose();
      fn();
    };
    return (
      <>
        <MenuItem icon="plus" onClick={then(() => onStartNewFolder(menu.id))}>
          新建子文件夹
        </MenuItem>
        <MenuItem icon="folder" onClick={then(() => onStartRenameFolder(menu.id))}>
          重命名
        </MenuItem>
        <hr />
        <MenuItem
          icon="trash"
          danger
          onClick={then(() => onDeleteFolder({ slug: board.slug, name: board.name }))}
        >
          删除文件夹
        </MenuItem>
      </>
    );
  }
  if (!asset) return null;
  const ids = picks.includes(asset.id) ? [...picks] : [asset.id];
  const many = ids.length > 1 ? `这 ${ids.length} 张` : "";
  const closeThen = (fn: () => void) => () => {
    onClose();
    fn();
  };
  if (asset.deleted) {
    return (
      <>
        <MenuItem icon="restore" onClick={closeThen(() => onRestore(ids))}>
          恢复
        </MenuItem>
        <MenuItem icon="trash" onClick={closeThen(() => onPurge(ids))}>
          彻底删除
        </MenuItem>
      </>
    );
  }
  if (moving) {
    const tree: FableFolderNode[] = [];
    const byParent = new Map<string | null, BoardEntity[]>();
    for (const board of boards) {
      const key = board.parentId ?? null;
      byParent.set(key, [...(byParent.get(key) ?? []), board]);
    }
    const build = (parent: string | null): FableFolderNode[] =>
      (byParent.get(parent) ?? []).map((board) => ({
        board: { slug: board.slug, name: board.name, parentId: board.parentId ?? null },
        children: build(board.slug),
        family: folderFamily(boards, board.slug),
      }));
    tree.push(...build(null));
    return (
      <>
        <MenuItem
          checked={!asset.folder && ids.length === 1}
          onClick={closeThen(() => onMoveTo(ids, null))}
        >
          未分类
        </MenuItem>
        {folderOptions(tree, ids.length === 1 ? asset.folder : "__multi__", (folder) =>
          closeThen(() => onMoveTo(ids, folder))(),
        )}
      </>
    );
  }
  return (
    <>
      <MenuItem icon="expand" hint="空格" onClick={closeThen(() => onOpenViewer(asset.id))}>
        沉浸查看
      </MenuItem>
      <MenuItem
        icon={picks.includes(asset.id) ? "minus" : "plus"}
        hint="P"
        onClick={closeThen(() => {
          onTogglePick(asset.id);
        })}
      >
        {picks.includes(asset.id) ? "移出选片" : "选片"}
      </MenuItem>
      <hr />
      <MenuItem icon="dna" hint="D" onClick={closeThen(() => onExtract(ids))}>
        提炼{many} Taste DNA
      </MenuItem>
      <MenuItem icon="bench" hint="S" onClick={closeThen(() => onSendToStudio(asset.id))}>
        送入组件工坊
      </MenuItem>
      <hr />
      <MenuItem
        icon="copy"
        onClick={closeThen(() => onCopy(asset.signature.hex, `${asset.signature.hex} 已复制`))}
      >
        复制代表色
      </MenuItem>
      <MenuItem icon="folder" onClick={() => setMoving(true)}>
        移动{many}到文件夹
      </MenuItem>
      <MenuItem icon="trash" hint="Del" onClick={closeThen(() => onTrash(ids))}>
        移到回收站
      </MenuItem>
    </>
  );
}

/* ========================================================================== */
/* Dialogs                                                                    */
/* ========================================================================== */

function FableDialogs({
  dialog,
  assetsById,
  onClose,
  onConfirm,
}: {
  dialog: FableDialogState;
  assetsById: ReadonlyMap<string, FableAsset>;
  onClose: () => void;
  onConfirm: (state: FableDialogState) => void;
}): React.ReactElement {
  if (dialog.type === "deleteFolder") {
    const folder = dialog.folder;
    return (
      <Dialog title="删除文件夹" className="confirm" onClose={onClose}>
        <h2>删除「{folder?.name ?? "文件夹"}」？</h2>
        <p>文件夹里的素材不会被删除，会回到未分类；子文件夹上移一级。</p>
        <div className="confirm__foot">
          <Button data-autofocus onClick={onClose}>
            取消
          </Button>
          <Button kind="danger" onClick={() => onConfirm(dialog)}>
            删除文件夹
          </Button>
        </div>
      </Dialog>
    );
  }
  if (dialog.type === "emptyTrash") {
    return (
      <Dialog title="清空回收站" className="confirm" onClose={onClose}>
        <h2>清空回收站？</h2>
        <p>回收站里的素材会从本机彻底移除，之后无法恢复。</p>
        <div className="confirm__foot">
          <Button data-autofocus onClick={onClose}>
            取消
          </Button>
          <Button kind="danger" onClick={() => onConfirm(dialog)}>
            清空回收站
          </Button>
        </div>
      </Dialog>
    );
  }
  const ids = dialog.ids ?? [];
  const names = ids
    .map((id) => assetsById.get(id)?.name)
    .filter((name): name is string => Boolean(name));
  return (
    <Dialog title="彻底删除" className="confirm" onClose={onClose}>
      <h2>彻底删除 {ids.length} 张素材？</h2>
      <p>
        文件会从本机移除，之后无法恢复。
        {names.length > 0 && names.length <= 2 ? `（${names.join("、")}）` : ""}
      </p>
      <div className="confirm__foot">
        <Button data-autofocus onClick={onClose}>
          取消
        </Button>
        <Button kind="danger" onClick={() => onConfirm(dialog)}>
          彻底删除
        </Button>
      </div>
    </Dialog>
  );
}

function KeysDialog({ onClose }: { onClose: () => void }): React.ReactElement {
  const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
  const mod = isMac ? "⌘" : "Ctrl ";
  const erase = isMac ? "⌫" : "Delete";
  const groups: Array<[string, Array<[string, string]>]> = [
    [
      "全局",
      [
        [`${mod}K`, "命令面板"],
        [`${mod}1 到 ${mod}4`, "切换四个工作区"],
        [`${mod}${isMac ? "⇧" : "Shift "}L`, "暗色和浅色"],
        [`${mod}\\`, "收起来源栏"],
        ["I", "收起检查器"],
        [`${mod}V`, "粘贴图片收进暗房"],
      ],
    ],
    [
      "暗房",
      [
        ["方向键", "移动焦点"],
        ["空格", "沉浸查看"],
        ["P", "选片"],
        ["C", "对比选片"],
        ["D", "提炼 Taste DNA"],
        ["S", "送入组件工坊"],
        ["− 和 =", "缩略图大小"],
        [erase, "移到回收站"],
      ],
    ],
    [
      "播放",
      [
        ["K", "播放和暂停"],
        [", 和 .", "前后一帧"],
        ["← 和 →", "上一张，下一张"],
        ["Esc", "回到素材墙"],
      ],
    ],
  ];
  return (
    <Dialog title="快捷键" className="keys" onClose={onClose}>
      <h2>快捷键</h2>
      <div className="keys__grid">
        {groups.map(([title, rows]) => (
          <section key={title}>
            <h3>{title}</h3>
            <dl>
              {rows.map(([key, text]) => (
                <React.Fragment key={key}>
                  <dt>{text}</dt>
                  <dd>
                    <kbd>{key}</kbd>
                  </dd>
                </React.Fragment>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <IconButton icon="close" label="关闭" className="dialog__close" onClick={onClose} />
    </Dialog>
  );
}

/* ========================================================================== */
/* Tooltip (one element serves all [data-tip])                                */
/* ========================================================================== */

function FableTooltip(): React.ReactElement | null {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let timer = 0;
    let target: HTMLElement | null = null;
    const hide = () => {
      window.clearTimeout(timer);
      target = null;
      el.classList.remove("is-on");
    };
    const show = () => {
      if (!target?.isConnected) return;
      el.textContent = target.dataset.tip ?? "";
      const box = target.getBoundingClientRect();
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const below = box.bottom + 8 + h < window.innerHeight;
      el.style.transform = `translate(${Math.round(
        clamp(box.left + box.width / 2 - w / 2, 8, window.innerWidth - w - 8),
      )}px, ${Math.round(below ? box.bottom + 8 : box.top - h - 8)}px)`;
      el.classList.add("is-on");
    };
    const over = (event: Event) => {
      const next = (event.target as HTMLElement | null)?.closest?.(
        "[data-tip]",
      ) as HTMLElement | null;
      if (next === target) return;
      const warm = el.classList.contains("is-on");
      hide();
      if (next) {
        target = next;
        timer = window.setTimeout(show, warm ? 0 : 450);
      }
    };
    document.addEventListener("pointerover", over);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("keydown", hide, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("keydown", hide, true);
    };
  }, []);
  if (typeof document === "undefined") return null;
  return <div ref={ref} className="tip" role="tooltip" />;
}

// Expose metadata for tests and future Stage 2 integration.
export const FABLE_VAULT_SORTS = SORTS;
export const FABLE_WALL_GAP = WALL_GAP;
export const FABLE_ASPECT_RATIO = aspectOf;
