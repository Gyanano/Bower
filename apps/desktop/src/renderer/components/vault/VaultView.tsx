import type { BoardEntity, TasteDetail, UpdateInspirationInput } from "@bower/shared";
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  FolderPlus,
  Image as ImageIcon,
  PanelLeft,
  PanelRight,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import * as React from "react";
import { ConfirmDialog } from "@/components/ui";
import { VaultInspector, type VaultInspectorMode } from "@/components/vault/VaultInspector";
import { VaultSidebar } from "@/components/vault/VaultSidebar";
import type { InspirationViewItem } from "@/lib/host-bridge-adapter";
import { cn, oklchToDisplayHex } from "@/lib/utils";
import { prepareVaultImportFiles } from "@/lib/vault-drop";
import {
  buildVaultFolderTree,
  buildVaultTagTree,
  canGoBackVaultHistory,
  canGoForwardVaultHistory,
  cardWidthToVaultZoomSlider,
  computeVaultGridColumns,
  computeVaultSidebarCounts,
  createDefaultVaultSnapshot,
  createVaultHistory,
  deriveVaultPreviewTokens,
  filterVaultItems,
  goBackVaultHistory,
  goForwardVaultHistory,
  pushVaultHistory,
  replaceVaultPresent,
  resolveVaultTastePalette,
  type VaultHistoryState,
  type VaultSelection,
  type VaultSizeFilter,
  type VaultSnapshot,
  type VaultTastePatch,
  type VaultTimeFilter,
  type VaultTypeFilter,
  vaultMediaBadge,
  vaultZoomSliderToCardWidth,
} from "@/lib/vault-workspace";

export interface VaultViewProps {
  items: readonly InspirationViewItem[];
  trashedItems?: readonly InspirationViewItem[];
  boards: readonly BoardEntity[];
  taste?: TasteDetail | null;
  paletteOklch?: readonly string[];
  canPersistTaste?: boolean;
  loading?: boolean;
  loadingTrash?: boolean;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  onLoadTrash?: () => void;
  selectedItemId?: string | null;
  onSelectedItemIdChange?: (id: string | null) => void;
  getThumbUrl: (sha256: string, size?: 96 | 240 | 480 | 960) => string;
  getBlobUrl: (sha256: string) => string;
  onImportFiles?: (files: File[]) => unknown;
  onOpenQuickLook?: (item: InspirationViewItem) => void;
  onOpenExtensionGuide?: () => void;
  onTrashItem?: (id: string) => unknown;
  onRestoreItem?: (id: string) => unknown;
  onEmptyTrash?: () => unknown;
  onUpdateItem?: (input: UpdateInspirationInput) => unknown;
  onCreateFolder?: (name: string, parentId: string | null) => unknown;
  onRenameFolder?: (slug: string, name: string) => unknown;
  onDeleteFolder?: (slug: string) => unknown;
  onSendToStudio?: (item: InspirationViewItem) => void;
  onSelectPrimary?: (colorValue: string) => void;
  onQuickSetAccent?: (item: InspirationViewItem) => void;
  onPatchTaste?: (patch: VaultTastePatch) => void;
  onAiTasteProposal?: () => void;
  onSyncToLab?: () => void;
  onToast?: (tone: "success" | "error" | "info", title: string, subtitle?: string) => void;
  onOpenExternal?: (url: string) => unknown;
  writeText?: (text: string) => unknown;
  dragActive?: boolean;
  selectionRequest?: { selection: VaultSelection; nonce: number } | null;
  className?: string;
}

interface VaultColorSwatchOption {
  id: string;
  label: string;
  oklch: string | null;
  hex: string;
}

const COLOR_SWATCH_BASE: ReadonlyArray<{ id: string; label: string; oklch: string | null }> = [
  { id: "clear", label: "清空颜色", oklch: null },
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

const COLOR_SWATCHES: ReadonlyArray<VaultColorSwatchOption> = COLOR_SWATCH_BASE.map((swatch) => ({
  ...swatch,
  hex: swatch.oklch ? oklchToDisplayHex(swatch.oklch) : "#8E8E93",
}));

const TIME_FILTERS: ReadonlyArray<{ value: VaultTimeFilter; label: string }> = [
  { value: "all", label: "全部" },
  { value: "today", label: "今天" },
  { value: "7d", label: "近 7 天" },
  { value: "30d", label: "近 30 天" },
];

const TYPE_FILTERS: ReadonlyArray<{ value: VaultTypeFilter; label: string }> = [
  { value: "all", label: "全部" },
  { value: "image", label: "Image" },
  { value: "gif", label: "GIF" },
  { value: "video", label: "MP4" },
  { value: "longpage", label: "长网页" },
];

const SIZE_FILTERS: ReadonlyArray<{ value: VaultSizeFilter; label: string }> = [
  { value: "all", label: "全部" },
  { value: "landscape", label: "横图" },
  { value: "portrait", label: "竖图" },
  { value: "square", label: "方图" },
  { value: "hd", label: "高清 ≥1080p" },
];

function FilterPill({
  active,
  emphasized = false,
  onClick,
  children,
  testId,
}: {
  active: boolean;
  emphasized?: boolean;
  onClick: () => void;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      data-lit={active && emphasized ? "true" : "false"}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "inline-flex h-[20px] shrink-0 cursor-pointer items-center rounded-[6px] border px-1 text-[9.5px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)] focus-visible:shadow-[0_0_0_4px_var(--bn-glow)]",
        active && emphasized
          ? "border-[var(--bn-filter-active-border)] bg-[var(--bn-filter-active-bg)] text-[var(--bn-filter-active-ink)] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
          : active
            ? "border-transparent bg-transparent text-[var(--bn-ink)]"
            : "border-transparent bg-transparent text-[var(--bn-dim)] hover:text-[var(--bn-ink)]",
      )}
    >
      {children}
    </button>
  );
}

export function VaultView({
  items,
  trashedItems = [],
  boards,
  taste = null,
  paletteOklch = [],
  canPersistTaste = false,
  loading = false,
  loadingTrash = false,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  onLoadTrash,
  selectedItemId,
  onSelectedItemIdChange,
  getThumbUrl,
  getBlobUrl,
  onImportFiles,
  onOpenQuickLook,
  onOpenExtensionGuide,
  onTrashItem,
  onRestoreItem,
  onEmptyTrash,
  onUpdateItem,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onSendToStudio,
  onSelectPrimary,
  onQuickSetAccent,
  onPatchTaste,
  onAiTasteProposal,
  onSyncToLab,
  onToast,
  onOpenExternal,
  writeText,
  dragActive = false,
  selectionRequest = null,
  className,
}: VaultViewProps) {
  const [history, setHistory] = React.useState<VaultHistoryState>(() =>
    createVaultHistory(createDefaultVaultSnapshot()),
  );
  const snapshot = history.present;
  const [internalSelectedId, setInternalSelectedId] = React.useState<string | null>(null);
  const resolvedSelectedId = selectedItemId !== undefined ? selectedItemId : internalSelectedId;
  const setSelectedId = React.useCallback(
    (id: string | null) => {
      if (onSelectedItemIdChange) {
        onSelectedItemIdChange(id);
      } else {
        setInternalSelectedId(id);
      }
    },
    [onSelectedItemIdChange],
  );
  const [rightMode, setRightMode] = React.useState<VaultInspectorMode>("properties");
  const [collapsedFolderSlugs, setCollapsedFolderSlugs] = React.useState<Set<string>>(
    () => new Set(),
  );
  const [collapsedTagGroups, setCollapsedTagGroups] = React.useState<Set<string>>(() => new Set());
  const [collectMenuOpen, setCollectMenuOpen] = React.useState(false);
  const [emptyTrashConfirmOpen, setEmptyTrashConfirmOpen] = React.useState(false);
  const [emptyingTrash, setEmptyingTrash] = React.useState(false);
  const [gridWidth, setGridWidth] = React.useState(960);
  const gridHostRef = React.useRef<HTMLDivElement | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const collectMenuRef = React.useRef<HTMLDivElement | null>(null);

  const applySnapshot = React.useCallback(
    (updater: VaultSnapshot | ((prev: VaultSnapshot) => VaultSnapshot), record = true) => {
      setHistory((prev) => {
        const next = typeof updater === "function" ? updater(prev.present) : updater;
        return record ? pushVaultHistory(prev, next) : replaceVaultPresent(prev, next);
      });
    },
    [],
  );

  const goBack = () => setHistory((prev) => goBackVaultHistory(prev));
  const goForward = () => setHistory((prev) => goForwardVaultHistory(prev));
  const select = (selection: VaultSelection) => {
    applySnapshot((prev) => ({ ...prev, selection }));
  };

  const isTrashMode = snapshot.selection.kind === "system" && snapshot.selection.bucket === "trash";

  React.useEffect(() => {
    if (isTrashMode) {
      onLoadTrash?.();
    }
  }, [isTrashMode, onLoadTrash]);

  const selectionRequestNonce = selectionRequest?.nonce ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: nonce signals an external command-palette/deep-link navigation
  React.useEffect(() => {
    if (!selectionRequest) return;
    applySnapshot((prev) => ({ ...prev, selection: selectionRequest.selection }));
  }, [selectionRequestNonce]);

  const activeFolderSlug = snapshot.selection.kind === "folder" ? snapshot.selection.slug : null;

  // Reset selection when the active folder disappears (deleted or vault switched)
  React.useEffect(() => {
    if (activeFolderSlug && !boards.some((board) => board.slug === activeFolderSlug)) {
      applySnapshot((prev) => ({ ...prev, selection: { kind: "system", bucket: "all" } }), false);
    }
  }, [activeFolderSlug, applySnapshot, boards]);

  // Auto-show the properties tab whenever a folder or material is picked
  const selectedFolder = activeFolderSlug
    ? (boards.find((board) => board.slug === activeFolderSlug) ?? null)
    : null;
  const selectionIdentity = `${resolvedSelectedId ?? ""}:${selectedFolder?.slug ?? ""}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: selectionIdentity captures item/folder changes
  React.useEffect(() => {
    setRightMode("properties");
  }, [selectionIdentity]);

  // Close the collect dropdown on outside pointer down / Escape
  React.useEffect(() => {
    if (!collectMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (collectMenuRef.current && !collectMenuRef.current.contains(event.target as Node)) {
        setCollectMenuOpen(false);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setCollectMenuOpen(false);
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKey);
    };
  }, [collectMenuOpen]);

  // Measure the grid host width so column density mirrors the zoom slider smoothly
  React.useEffect(() => {
    const host = gridHostRef.current;
    if (!host) return;
    const measure = () => {
      const width = host.getBoundingClientRect().width;
      if (Number.isFinite(width) && width > 0) {
        setGridWidth(width);
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  const counts = React.useMemo(
    () => computeVaultSidebarCounts(items, trashedItems),
    [items, trashedItems],
  );
  const folderTree = React.useMemo(() => buildVaultFolderTree(boards), [boards]);
  const liveItems = React.useMemo(() => items.filter((item) => !item.trashedAt), [items]);
  const tagTree = React.useMemo(() => buildVaultTagTree(liveItems), [liveItems]);

  const filteredItems = React.useMemo(
    () =>
      filterVaultItems(items, trashedItems, {
        selection: snapshot.selection,
        searchQuery: snapshot.searchQuery,
        colorFilter: snapshot.colorFilter,
        timeFilter: snapshot.timeFilter,
        typeFilter: snapshot.typeFilter,
        sizeFilter: snapshot.sizeFilter,
      }),
    [
      items,
      snapshot.colorFilter,
      snapshot.searchQuery,
      snapshot.selection,
      snapshot.sizeFilter,
      snapshot.timeFilter,
      snapshot.typeFilter,
      trashedItems,
    ],
  );

  const selectedItem = React.useMemo(() => {
    if (!resolvedSelectedId) return null;
    return (
      items.find((item) => item.id === resolvedSelectedId) ??
      trashedItems.find((item) => item.id === resolvedSelectedId) ??
      null
    );
  }, [items, resolvedSelectedId, trashedItems]);

  const selectedTrashedItem =
    selectedItem && (isTrashMode || selectedItem.trashedAt) ? selectedItem : null;

  const tokens = React.useMemo(
    () => deriveVaultPreviewTokens(taste, paletteOklch),
    [paletteOklch, taste],
  );
  const palette = React.useMemo(
    () => resolveVaultTastePalette(taste, tokens, paletteOklch),
    [paletteOklch, taste, tokens],
  );

  const columns = computeVaultGridColumns(gridWidth, snapshot.zoomWidth);
  const zoomSlider = cardWidthToVaultZoomSlider(snapshot.zoomWidth);

  const handlePickedFiles = async (fileList: FileList | File[] | null) => {
    const raw = fileList ? Array.from(fileList) : [];
    if (raw.length === 0) return;
    const prepared = await prepareVaultImportFiles(raw);
    for (const error of prepared.errors) {
      onToast?.("error", "HTML 导入失败", error);
    }
    if (prepared.files.length > 0) {
      await Promise.resolve(onImportFiles?.(prepared.files));
    }
  };

  const selectedFolderCount = selectedFolder ? (counts.folders[selectedFolder.slug] ?? 0) : 0;
  const emptyTrashCopy = loadingTrash ? "正在读取回收站…" : "回收站是空的";

  return (
    <div
      data-testid="vault-view"
      data-vault-history-back={history.past.length}
      data-vault-history-forward={history.future.length}
      className={cn(
        "flex h-full min-h-0 min-w-0 overflow-hidden bg-[var(--bn-bg)] text-[var(--bn-ink)]",
        className,
      )}
    >
      {!snapshot.leftCollapsed && (
        <VaultSidebar
          selection={snapshot.selection}
          onSelect={select}
          counts={counts}
          folderTree={folderTree}
          collapsedFolderSlugs={collapsedFolderSlugs}
          onToggleFolderExpanded={(slug) =>
            setCollapsedFolderSlugs((prev) => {
              const next = new Set(prev);
              if (next.has(slug)) next.delete(slug);
              else next.add(slug);
              return next;
            })
          }
          tagTree={tagTree}
          collapsedTagGroups={collapsedTagGroups}
          onToggleTagGroup={(name) =>
            setCollapsedTagGroups((prev) => {
              const next = new Set(prev);
              if (next.has(name)) next.delete(name);
              else next.add(name);
              return next;
            })
          }
          onCreateFolder={(name, parentId) => onCreateFolder?.(name, parentId)}
          onRenameFolder={(slug, name) => onRenameFolder?.(slug, name)}
          onDeleteFolder={(slug) => onDeleteFolder?.(slug)}
          onCollapse={() => applySnapshot((prev) => ({ ...prev, leftCollapsed: true }), false)}
        />
      )}

      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          data-testid="vault-toolbar"
          className="flex h-10 shrink-0 items-center gap-1.5 overflow-hidden border-b border-[var(--bn-line)] bg-[var(--bn-bar)] px-3"
        >
          <button
            type="button"
            onClick={() =>
              applySnapshot((prev) => ({ ...prev, leftCollapsed: !prev.leftCollapsed }), false)
            }
            aria-label={snapshot.leftCollapsed ? "展开左栏" : "折叠左栏"}
            title={snapshot.leftCollapsed ? "展开左栏" : "折叠左栏"}
            className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[7px] border border-[var(--bn-line)] bg-[var(--bn-box)] text-[var(--bn-dim)] outline-none transition-colors duration-150 hover:text-[var(--bn-ink)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
          >
            <PanelLeft className="size-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={goBack}
            disabled={!canGoBackVaultHistory(history)}
            aria-label="后退"
            title="后退"
            className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[7px] border border-[var(--bn-line)] bg-[var(--bn-box)] text-[var(--bn-dim)] outline-none transition-colors duration-150 hover:text-[var(--bn-ink)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={goForward}
            disabled={!canGoForwardVaultHistory(history)}
            aria-label="前进"
            title="前进"
            className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[7px] border border-[var(--bn-line)] bg-[var(--bn-box)] text-[var(--bn-dim)] outline-none transition-colors duration-150 hover:text-[var(--bn-ink)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </button>

          <label className="relative flex h-7 min-w-[96px] flex-1 items-center gap-1.5 rounded-[8px] border border-[var(--bn-line)] bg-[var(--bn-bg)] px-2 focus-within:border-[var(--bn-accent)] focus-within:shadow-[0_0_0_3px_var(--bn-glow)]">
            <Search className="size-3.5 shrink-0 text-[var(--bn-dim)]" aria-hidden="true" />
            <input
              type="search"
              value={snapshot.searchQuery}
              onChange={(event) =>
                applySnapshot((prev) => ({ ...prev, searchQuery: event.target.value }))
              }
              placeholder="搜索标题、备注或标签…"
              aria-label="搜索暗房素材"
              className="h-full min-w-0 flex-1 bg-transparent text-[11.5px] text-[var(--bn-ink)] outline-none placeholder:text-[var(--bn-dim)]"
            />
            {snapshot.searchQuery && (
              <button
                type="button"
                onClick={() => applySnapshot((prev) => ({ ...prev, searchQuery: "" }))}
                aria-label="清空搜索"
                className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--bn-dim)] hover:text-[var(--bn-ink)]"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            )}
          </label>

          <div
            role="toolbar"
            className="flex shrink-0 items-center gap-0.5"
            aria-label="按颜色筛选"
            data-testid="vault-color-filter"
          >
            <span
              aria-hidden="true"
              className="mr-0.5 inline-block size-4 shrink-0 rounded-full border border-[var(--bn-line)]"
              style={{
                background:
                  "conic-gradient(from 0deg, #e5484d, #f5a524, #d4d44a, #46c46a, #38bdf8, #6366f1, #b45cf0, #e5484d)",
              }}
            />
            {COLOR_SWATCHES.map((swatch) =>
              swatch.oklch === null ? (
                <button
                  key={swatch.id}
                  type="button"
                  onClick={() => applySnapshot((prev) => ({ ...prev, colorFilter: null }))}
                  aria-label="清空颜色"
                  title="清空颜色"
                  className="inline-flex size-4 cursor-pointer items-center justify-center rounded-full border border-[var(--bn-line)] bg-[var(--bn-box)] text-[var(--bn-dim)] outline-none transition-colors duration-150 hover:text-[var(--bn-ink)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
                >
                  <X className="size-2.5" aria-hidden="true" />
                </button>
              ) : (
                <button
                  key={swatch.id}
                  type="button"
                  aria-label={`按颜色筛选：${swatch.label}`}
                  title={`按颜色筛选：${swatch.label}`}
                  aria-pressed={snapshot.colorFilter?.oklch === swatch.oklch}
                  onClick={() => {
                    const targetOklch = swatch.oklch;
                    if (!targetOklch) return;
                    applySnapshot((prev) => ({
                      ...prev,
                      colorFilter:
                        prev.colorFilter?.oklch === targetOklch
                          ? null
                          : { oklch: targetOklch, hex: swatch.hex, label: swatch.label },
                    }));
                  }}
                  className={cn(
                    "size-3.5 cursor-pointer rounded-full border border-black/20 outline-none transition-transform duration-150 hover:scale-110 focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]",
                    snapshot.colorFilter?.oklch === swatch.oklch &&
                      "ring-2 ring-[var(--bn-accent)] ring-offset-1 ring-offset-[var(--bn-bar)]",
                  )}
                  style={{ background: swatch.hex }}
                />
              ),
            )}
          </div>

          <div
            className="flex h-7 shrink-0 items-center gap-1.5 rounded-[8px] border border-[var(--bn-line)] bg-[var(--bn-bg)] px-2"
            title="缩略图大小"
          >
            <ImageIcon className="size-3 shrink-0 text-[var(--bn-dim)]" aria-hidden="true" />
            <input
              type="range"
              min={0}
              max={100}
              step={0.1}
              value={zoomSlider}
              onChange={(event) =>
                applySnapshot((prev) => ({
                  ...prev,
                  zoomWidth: vaultZoomSliderToCardWidth(Number(event.target.value)),
                }))
              }
              aria-label="缩略图大小"
              data-testid="vault-zoom-slider"
              className="bn-range w-[56px]"
              style={{ "--bn-range-percent": `${zoomSlider}%` } as React.CSSProperties}
            />
            <span className="w-[32px] shrink-0 text-right font-mono text-[10px] tabular-nums text-[var(--bn-dim)]">
              {snapshot.zoomWidth}px
            </span>
          </div>

          <div ref={collectMenuRef} className="relative shrink-0">
            <button
              type="button"
              data-testid="vault-collect-button"
              aria-label="+ 收集"
              title="+ 收集"
              aria-haspopup="menu"
              aria-expanded={collectMenuOpen}
              onClick={() => setCollectMenuOpen((open) => !open)}
              className="bn-cta inline-flex h-7 cursor-pointer items-center gap-1 rounded-[8px] px-2.5 text-[11.5px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bn-bar)]"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <span>收集</span>
              <ChevronDown className="size-3" aria-hidden="true" />
            </button>
            {collectMenuOpen && (
              <div
                role="menu"
                data-testid="vault-collect-menu"
                className="bn-elevated absolute right-0 top-8 z-40 w-[196px] rounded-[10px] border border-[var(--bn-line)] bg-[var(--surface-elevated)] p-1"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setCollectMenuOpen(false);
                    fileInputRef.current?.click();
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-[7px] px-2.5 py-2 text-left text-[11.5px] text-[var(--bn-ink)] outline-none transition-colors duration-150 hover:bg-[var(--bn-box)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
                >
                  <FolderPlus className="size-3.5 text-[var(--bn-dim)]" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">本地导入</span>
                    <span className="block text-[10px] text-[var(--bn-dim)]">
                      图片 / GIF / MP4 / HTML
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setCollectMenuOpen(false);
                    onOpenExtensionGuide?.();
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-[7px] px-2.5 py-2 text-left text-[11.5px] text-[var(--bn-ink)] outline-none transition-colors duration-150 hover:bg-[var(--bn-box)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
                >
                  <span className="flex size-4 items-center justify-center rounded-[4px] bg-[var(--bn-box)] font-mono text-[9px] text-[var(--bn-accent)]">
                    55
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">55KB 浏览器扩展</span>
                    <span className="block text-[10px] text-[var(--bn-dim)]">
                      一键配对，右键剪藏网页
                    </span>
                  </span>
                </button>
              </div>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,image/avif,video/mp4,video/webm,text/html,.html,.htm"
              multiple
              className="sr-only"
              data-testid="vault-local-import-input"
              onChange={(event) => {
                const picked = event.currentTarget.files;
                void handlePickedFiles(picked);
                event.currentTarget.value = "";
              }}
            />
          </div>

          <button
            type="button"
            onClick={() =>
              applySnapshot((prev) => ({ ...prev, rightCollapsed: !prev.rightCollapsed }), false)
            }
            aria-label={snapshot.rightCollapsed ? "展开右栏" : "折叠右栏"}
            title={snapshot.rightCollapsed ? "展开右栏" : "折叠右栏"}
            className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[7px] border border-[var(--bn-line)] bg-[var(--bn-box)] text-[var(--bn-dim)] outline-none transition-colors duration-150 hover:text-[var(--bn-ink)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
          >
            <PanelRight className="size-3.5" aria-hidden="true" />
          </button>
        </div>

        <div
          className="flex h-9 shrink-0 flex-nowrap items-center gap-1.5 overflow-hidden border-b border-[var(--bn-line)] bg-[var(--bn-bar)] px-2"
          data-testid="vault-filter-bar"
        >
          <div
            role="toolbar"
            className="flex shrink-0 items-center gap-0.5"
            aria-label="按时间筛选"
          >
            <span className="text-[9.5px] text-[var(--bn-dim)]">时间</span>
            {TIME_FILTERS.map((option) => (
              <FilterPill
                key={option.value}
                testId={`vault-time-${option.value}`}
                active={snapshot.timeFilter === option.value}
                emphasized={option.value !== "all"}
                onClick={() => applySnapshot((prev) => ({ ...prev, timeFilter: option.value }))}
              >
                {option.label}
              </FilterPill>
            ))}
          </div>

          <div
            role="toolbar"
            className="flex shrink-0 items-center gap-0.5"
            aria-label="按类型筛选"
          >
            <span className="text-[9.5px] text-[var(--bn-dim)]">类型</span>
            {TYPE_FILTERS.map((option) => (
              <FilterPill
                key={option.value}
                testId={`vault-type-${option.value}`}
                active={snapshot.typeFilter === option.value}
                emphasized={option.value !== "all"}
                onClick={() => applySnapshot((prev) => ({ ...prev, typeFilter: option.value }))}
              >
                {option.label}
              </FilterPill>
            ))}
          </div>

          <div
            role="toolbar"
            className="flex shrink-0 items-center gap-0.5"
            aria-label="按尺寸筛选"
          >
            <span className="text-[9.5px] text-[var(--bn-dim)]">尺寸</span>
            {SIZE_FILTERS.map((option) => (
              <FilterPill
                key={option.value}
                testId={`vault-size-${option.value}`}
                active={snapshot.sizeFilter === option.value}
                emphasized={option.value !== "all"}
                onClick={() => applySnapshot((prev) => ({ ...prev, sizeFilter: option.value }))}
              >
                {option.label}
              </FilterPill>
            ))}
          </div>

          <span className="ml-auto shrink-0 font-mono text-[9.5px] tabular-nums text-[var(--bn-dim)]">
            {filteredItems.length} 项 · {columns} 列
          </span>
        </div>

        {isTrashMode && (
          <div
            className="flex h-9 shrink-0 items-center gap-1.5 border-b border-[var(--bn-line)] bg-[var(--bn-bar)] px-3"
            data-testid="vault-trash-actions"
          >
            <button
              type="button"
              disabled={!selectedTrashedItem}
              onClick={() => {
                if (!selectedTrashedItem) return;
                void Promise.resolve(onRestoreItem?.(selectedTrashedItem.id));
              }}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[8px] border border-[var(--bn-line)] bg-[var(--bn-box)] px-2 text-[11px] font-medium text-[var(--bn-ink)] outline-none transition-colors duration-150 hover:border-[var(--bn-accent)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <RotateCcw className="size-3" aria-hidden="true" />
              还原选中
            </button>
            <button
              type="button"
              onClick={() => setEmptyTrashConfirmOpen(true)}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[8px] border border-[var(--bn-line)] bg-transparent px-2 text-[11px] font-medium text-[var(--bower-host-danger)] outline-none transition-colors duration-150 hover:bg-[var(--bower-host-danger-soft)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
            >
              <Trash2 className="size-3" aria-hidden="true" />
              清空回收站
            </button>
          </div>
        )}

        <div className="relative min-h-0 flex-1 overflow-y-auto px-3.5 py-3">
          <div ref={gridHostRef}>
            {filteredItems.length === 0 ? (
              <div className="flex min-h-[280px] flex-col items-center justify-center gap-2 rounded-[12px] border border-dashed border-[var(--bn-line)] bg-[var(--bn-bar)] px-6 py-10 text-center">
                <p className="text-[13px] font-medium text-[var(--bn-ink)]">
                  {isTrashMode ? emptyTrashCopy : loading ? "正在整理暗房…" : "这里还没有素材"}
                </p>
                <p className="max-w-[420px] text-[11.5px] leading-relaxed text-[var(--bn-dim)]">
                  {isTrashMode
                    ? "移入回收站的素材会暂存在这里，可随时还原或彻底清空。"
                    : "把图片、GIF、MP4 或 HTML 网页拖到窗口任意位置，或点上方「+ 收集」本地导入。"}
                </p>
              </div>
            ) : (
              <div
                data-testid="vault-grid"
                data-vault-columns={columns}
                className="grid items-start"
                style={{
                  gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${snapshot.zoomWidth}px), 1fr))`,
                  gap: "12px",
                }}
              >
                {filteredItems.map((item) => {
                  const badge = vaultMediaBadge(item);
                  const selected = resolvedSelectedId === item.id;
                  const dotColor =
                    item.paletteHex?.[0] ??
                    (item.paletteOklch?.[0] ? oklchToDisplayHex(item.paletteOklch[0]) : "#8E8E93");
                  const trashed = isTrashMode || Boolean(item.trashedAt);
                  return (
                    <article
                      key={item.id}
                      data-vault-card={item.id}
                      data-selected={selected ? "true" : undefined}
                      className={cn(
                        "group relative overflow-hidden rounded-[10px] border bg-[var(--bn-bar)] transition-[border-color,box-shadow,transform] duration-150",
                        selected
                          ? "border-transparent ring-1 ring-[rgba(17,17,20,0.45)] shadow-[0_0_0_3px_rgba(17,17,20,0.06)] dark:ring-white/45 dark:shadow-[0_0_0_3px_rgba(255,255,255,0.06)]"
                          : "border-[var(--bn-line)] shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] ring-1 ring-inset ring-white/[0.06] hover:border-[var(--bn-accent)]/35",
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedId(item.id)}
                        onDoubleClick={() => onOpenQuickLook?.(item)}
                        aria-label={`选中素材 ${item.title || "未命名素材"}`}
                        className="block w-full cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--bn-accent)]"
                      >
                        <div className="relative aspect-[4/3] overflow-hidden bg-[var(--bn-box)]">
                          <img
                            src={
                              getThumbUrl(item.blobSha256, snapshot.zoomWidth > 260 ? 480 : 240) ||
                              undefined
                            }
                            alt={item.title || "素材预览"}
                            loading="lazy"
                            decoding="async"
                            onError={(event) => {
                              const fallback = getThumbUrl(item.blobSha256, 960);
                              if (fallback && event.currentTarget.src !== fallback) {
                                event.currentTarget.src = fallback;
                              }
                            }}
                            className="h-full w-full object-cover"
                          />
                          <span
                            data-vault-badge={badge}
                            className="absolute right-1.5 top-1.5 rounded-[5px] border border-white/10 bg-black/55 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-white backdrop-blur-md"
                          >
                            {badge}
                          </span>
                        </div>
                        <div className="flex h-[30px] items-center gap-1.5 px-2">
                          <span
                            data-vault-primary-dot=""
                            aria-hidden="true"
                            className="size-[8px] shrink-0 rounded-full border border-[var(--bn-line)] ring-1 ring-black/15"
                            style={{ background: dotColor }}
                          />
                          <span className="min-w-0 flex-1 truncate text-[11.5px] text-[var(--bn-ink)]">
                            {item.title || "未命名素材"}
                          </span>
                        </div>
                      </button>

                      <div className="pointer-events-none absolute inset-x-1.5 top-1.5 z-10 flex items-center justify-between gap-1 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100">
                        <button
                          type="button"
                          data-testid={`vault-card-studio-${item.id}`}
                          aria-label={`送入组件工坊 50/50 ${item.title || "素材"}`}
                          title="送入组件工坊 50/50"
                          onClick={() => onSendToStudio?.(item)}
                          className="bn-cta inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[10px] font-semibold outline-none backdrop-blur-md focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
                        >
                          50/50
                        </button>
                        {trashed ? (
                          <button
                            type="button"
                            data-testid={`vault-card-restore-${item.id}`}
                            aria-label={`还原 ${item.title || "素材"}`}
                            title="还原"
                            onClick={() => void Promise.resolve(onRestoreItem?.(item.id))}
                            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] border border-white/10 bg-black/55 px-2 text-[10px] font-medium text-white outline-none backdrop-blur-md focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
                          >
                            <RotateCcw className="size-3" aria-hidden="true" />
                            还原
                          </button>
                        ) : (
                          <button
                            type="button"
                            data-testid={`vault-card-trash-${item.id}`}
                            aria-label={`移入回收站 ${item.title || "素材"}`}
                            title="移入回收站"
                            onClick={() => void Promise.resolve(onTrashItem?.(item.id))}
                            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] border border-white/10 bg-black/55 px-2 text-[10px] font-medium text-white outline-none backdrop-blur-md focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
                          >
                            <Trash2 className="size-3" aria-hidden="true" />
                            回收站
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>

          {hasMore && (
            <div className="mt-4 flex justify-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={onLoadMore}
                className="inline-flex h-8 cursor-pointer items-center rounded-[8px] border border-[var(--bn-line)] bg-[var(--bn-box)] px-3 text-[11.5px] text-[var(--bn-ink)] outline-none transition-colors duration-150 hover:border-[var(--bn-accent)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)] disabled:opacity-45"
              >
                {loadingMore ? "正在加载…" : "加载更多素材"}
              </button>
            </div>
          )}

          {dragActive && (
            <div
              data-testid="vault-drop-overlay"
              className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-[12px] border-2 border-dashed border-[var(--bn-accent)] bg-[var(--bn-bar)]/95 shadow-[0_0_0_4px_var(--bn-glow)]"
            >
              <div className="text-center">
                <p className="text-[14px] font-semibold text-[var(--bn-ink)]">松开以收集到本机</p>
                <p className="mt-1 text-[11px] text-[var(--bn-dim)]">
                  图片 / GIF / MP4 / HTML 长网页，直接入库到本地暗房
                </p>
              </div>
            </div>
          )}
        </div>
      </section>

      {!snapshot.rightCollapsed && (
        <VaultInspector
          mode={rightMode}
          onModeChange={setRightMode}
          selectedItem={selectedItem}
          selectedFolder={selectedFolder}
          folderItemCount={selectedFolderCount}
          boards={boards}
          taste={taste}
          tokens={tokens}
          palette={palette}
          canPersistTaste={canPersistTaste}
          getThumbUrl={getThumbUrl}
          getBlobUrl={getBlobUrl}
          onUpdateItem={(input) => onUpdateItem?.(input)}
          onTrashItem={(id) => onTrashItem?.(id)}
          onRestoreItem={(id) => onRestoreItem?.(id)}
          onSendToStudio={(item) => onSendToStudio?.(item)}
          onRenameFolder={(slug, name) => onRenameFolder?.(slug, name)}
          onDeleteFolder={(slug) => onDeleteFolder?.(slug)}
          onSelectPrimary={(color) => {
            if (onSelectPrimary) onSelectPrimary(color);
            else onPatchTaste?.({ swatchOverrides: { primary: color } });
          }}
          onQuickSetAccent={(item) => onQuickSetAccent?.(item)}
          onPatchTaste={(patch) => onPatchTaste?.(patch)}
          onAiTasteProposal={() => onAiTasteProposal?.()}
          onSyncToLab={() => onSyncToLab?.()}
          onToast={(tone, title, subtitle) =>
            onToast ? onToast(tone, title, subtitle) : undefined
          }
          onOpenExternal={onOpenExternal}
          onCollapse={() => applySnapshot((prev) => ({ ...prev, rightCollapsed: true }), false)}
          writeText={writeText}
        />
      )}

      <ConfirmDialog
        open={emptyTrashConfirmOpen}
        onOpenChange={setEmptyTrashConfirmOpen}
        title="确认清空回收站？"
        description="回收站内的素材会被彻底移除，且无法恢复；未被其他记录共用的本地文件会一并清理。"
        confirmLabel="确认清空"
        cancelLabel="取消"
        tone="danger"
        busy={emptyingTrash}
        onConfirm={async () => {
          setEmptyingTrash(true);
          try {
            await onEmptyTrash?.();
            setSelectedId(null);
            setEmptyTrashConfirmOpen(false);
          } finally {
            setEmptyingTrash(false);
          }
        }}
      />
    </div>
  );
}

export default VaultView;
