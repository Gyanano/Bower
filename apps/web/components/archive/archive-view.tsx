"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Archive, Loader2, Sparkles } from "lucide-react";
import { FileDropzone } from "@/components/kokonutui/file-dropzone";
import { AppShell, useBowerShell } from "@/components/layout/app-shell";
import { Footer } from "@/components/layout/footer";
import { PageHero } from "@/components/layout/page-hero";
import type {
  CommandPaletteBoard,
  CommandPaletteInspiration,
} from "@/components/smoothui/command-palette";
import { MagneticButton } from "@/components/smoothui/magnetic-button";
import {
  QuickLookModal,
  type QuickLookItem,
} from "@/components/smoothui/quick-look-modal";
import {
  analyzeInspiration,
  archiveInspiration,
  deleteInspiration,
  getApiErrorMessage,
  getInspiration,
  resolveApiUrl,
  seedDemoInspirations,
  updateInspiration,
  type Board,
  type InspirationDetail,
  type InspirationListItem,
  type UILanguage,
} from "@/lib/api";
import { getAnalysisLanguage, type CopyDictionary } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  FilterBar,
  type GalleryLayoutMode,
} from "./filter-bar";
import { InspectorPanel } from "./inspector-panel";
import { InspirationCard } from "./inspiration-card";
import { UploadDialog } from "./upload-dialog";

const LAYOUT_STORAGE_KEY = "bower-gallery-layout";

function parseHexRgb(hex: string): [number, number, number] | null {
  const normalized = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) {
    return null;
  }
  return [
    Number.parseInt(normalized.slice(0, 2), 16),
    Number.parseInt(normalized.slice(2, 4), 16),
    Number.parseInt(normalized.slice(4, 6), 16),
  ];
}

function colorDistance(a: string, b: string): number {
  if (a.toLowerCase() === b.toLowerCase()) {
    return 0;
  }
  const rgbA = parseHexRgb(a);
  const rgbB = parseHexRgb(b);
  if (!rgbA || !rgbB) {
    return 999;
  }
  const dr = rgbA[0] - rgbB[0];
  const dg = rgbA[1] - rgbB[1];
  const db = rgbA[2] - rgbB[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function toDetailFallback(item: InspirationListItem): InspirationDetail {
  return {
    ...item,
    notes: null,
    source_url: null,
    analysis_summary: item.analysis_summary ?? null,
    analysis_tags: [],
    analysis_prompt_en: item.analysis_prompt_en ?? null,
    analysis_prompt_zh: item.analysis_prompt_zh ?? null,
    analysis_colors: item.analysis_colors ?? [],
    storage_key: "",
    archived_at: null,
  };
}

function toListItem(detail: InspirationDetail): InspirationListItem {
  return {
    id: detail.id,
    board_id: detail.board_id,
    board_name: detail.board_name,
    title: detail.title,
    status: detail.status,
    original_filename: detail.original_filename,
    mime_type: detail.mime_type,
    file_size_bytes: detail.file_size_bytes,
    created_at: detail.created_at,
    updated_at: detail.updated_at,
    analyzed_at: detail.analyzed_at,
    file_url: detail.file_url,
    analysis_status: detail.analysis_status,
    analysis_error: detail.analysis_error,
    analysis_tags_en: detail.analysis_tags_en,
    analysis_tags_zh: detail.analysis_tags_zh,
    analysis_colors: detail.analysis_colors,
    analysis_summary: detail.analysis_summary,
    analysis_prompt_en: detail.analysis_prompt_en,
    analysis_prompt_zh: detail.analysis_prompt_zh,
  };
}

function isInteractiveShortcutTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    tag === "BUTTON" ||
    tag === "A" ||
    target.isContentEditable
  ) {
    return true;
  }
  return Boolean(target.closest('[role="button"], [role="dialog"]'));
}

function ArchiveWorkspace({
  boards,
  language,
  status,
  copy,
  localItems,
  setLocalItems,
  detailsById,
  hydrateDetail,
  activeSelectedId,
  setActiveSelectedId,
  activeBoardId,
  setActiveBoardId,
  activeColor,
  setActiveColor,
  searchQuery,
  setSearchQuery,
  uploadOpen,
  setUploadOpen,
  buildHref,
}: {
  boards: Board[];
  language: UILanguage;
  status: "active" | "archived";
  copy: CopyDictionary;
  localItems: InspirationListItem[];
  setLocalItems: React.Dispatch<React.SetStateAction<InspirationListItem[]>>;
  detailsById: Record<string, InspirationDetail>;
  hydrateDetail: (id: string, force?: boolean) => Promise<InspirationDetail | null>;
  activeSelectedId: string | null;
  setActiveSelectedId: (id: string | null) => void;
  activeBoardId: string | null;
  setActiveBoardId: (boardId: string | null) => void;
  activeColor: string | null;
  setActiveColor: (hex: string | null) => void;
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  uploadOpen: boolean;
  setUploadOpen: (open: boolean) => void;
  buildHref: (overrides: Record<string, string | null | undefined>) => string;
}) {
  const router = useRouter();
  const prefersReducedMotion = useReducedMotion();
  const { flashCopied, setIslandState, triggerUploadFile } = useBowerShell();

  const [analysisLanguage, setAnalysisLanguage] = useState<"en" | "zh">(
    getAnalysisLanguage(language),
  );
  const [layoutMode, setLayoutMode] = useState<GalleryLayoutMode>("masonry");
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isUpdatingBoard, setIsUpdatingBoard] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isSeedingDemo, setIsSeedingDemo] = useState(false);
  const [quickLookOpen, setQuickLookOpen] = useState(false);
  const [quickLookIndex, setQuickLookIndex] = useState(0);
  const [dropzoneFile, setDropzoneFile] = useState<File | null>(null);

  useEffect(() => {
    setAnalysisLanguage(getAnalysisLanguage(language));
  }, [language]);

  useEffect(() => {
    const savedLayout = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (savedLayout === "masonry" || savedLayout === "grid") {
      setLayoutMode(savedLayout);
    }
  }, []);

  useEffect(() => {
    window.localStorage.setItem(LAYOUT_STORAGE_KEY, layoutMode);
  }, [layoutMode]);

  // Sync URL gently when selecting or filtering without resetting scroll position
  const syncUrlQuietly = useCallback(
    (overrides: Record<string, string | null | undefined>) => {
      if (typeof window === "undefined") {
        return;
      }
      const nextUrl = buildHref(overrides);
      window.history.replaceState(null, "", nextUrl);
    },
    [buildHref],
  );

  const handleSelectCard = useCallback(
    (item: InspirationListItem) => {
      setActiveSelectedId(item.id);
      syncUrlQuietly({ selected: item.id });
      void hydrateDetail(item.id);
    },
    [hydrateDetail, setActiveSelectedId, syncUrlQuietly],
  );

  const handleCloseInspector = useCallback(() => {
    setActiveSelectedId(null);
    syncUrlQuietly({ selected: null });
  }, [setActiveSelectedId, syncUrlQuietly]);

  const handleBoardSelect = useCallback(
    (boardId: string | null) => {
      setActiveBoardId(boardId);
      syncUrlQuietly({ board: boardId });
    },
    [setActiveBoardId, syncUrlQuietly],
  );

  const availableBoards = useMemo(() => {
    const boardCounts = new Map<string, number>();
    for (const item of localItems) {
      if (item.board_id) {
        boardCounts.set(item.board_id, (boardCounts.get(item.board_id) ?? 0) + 1);
      }
    }
    return boards
      .map((board) => ({
        id: board.id,
        name: board.name,
        count: boardCounts.get(board.id) ?? 0,
      }))
      .filter((board) => board.count > 0)
      .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name));
  }, [boards, localItems]);

  const availableColors = useMemo(() => {
    const collected: string[] = [];
    for (const item of localItems) {
      const detailColors = detailsById[item.id]?.analysis_colors ?? item.analysis_colors ?? [];
      for (const hex of detailColors) {
        if (!parseHexRgb(hex)) continue;
        const alreadyNear = collected.some((existing) => colorDistance(existing, hex) < 22);
        if (!alreadyNear) {
          collected.push(hex.toUpperCase());
        }
        if (collected.length >= 14) {
          return collected;
        }
      }
    }
    return collected;
  }, [detailsById, localItems]);

  useEffect(() => {
    if (activeColor && availableColors.length === 0) {
      setActiveColor(null);
    }
  }, [activeColor, availableColors.length, setActiveColor]);

  const filteredItems = useMemo(() => {
    const trimmedQuery = searchQuery.trim().toLowerCase();
    return localItems.filter((item) => {
      if (activeBoardId && item.board_id !== activeBoardId) {
        return false;
      }

      const detail = detailsById[item.id];
      const colors = detail?.analysis_colors ?? item.analysis_colors ?? [];
      if (activeColor) {
        const matchesColor = colors.some((hex) => colorDistance(hex, activeColor) <= 52);
        if (!matchesColor) {
          return false;
        }
      }

      if (trimmedQuery) {
        const haystack = [
          item.title ?? "",
          item.original_filename,
          item.board_name ?? "",
          ...item.analysis_tags_en,
          ...item.analysis_tags_zh,
          detail?.analysis_summary ?? "",
          detail?.analysis_prompt_en ?? "",
          detail?.analysis_prompt_zh ?? "",
          ...colors,
        ]
          .join(" ")
          .toLowerCase();

        if (!haystack.includes(trimmedQuery)) {
          return false;
        }
      }

      return true;
    });
  }, [activeBoardId, activeColor, detailsById, localItems, searchQuery]);

  const activeSelectedItem = useMemo<InspirationDetail | null>(() => {
    if (!activeSelectedId) {
      return null;
    }
    const cached = detailsById[activeSelectedId];
    if (cached) {
      return cached;
    }
    const listMatch = localItems.find((item) => item.id === activeSelectedId);
    return listMatch ? toDetailFallback(listMatch) : null;
  }, [activeSelectedId, detailsById, localItems]);

  const quickLookItems = useMemo<QuickLookItem[]>(() => {
    return filteredItems.map((item) => {
      const detail = detailsById[item.id];
      const tags = language === "en" ? item.analysis_tags_en : item.analysis_tags_zh;
      return {
        id: item.id,
        title: item.title,
        original_filename: item.original_filename,
        imageUrl: resolveApiUrl(item.file_url),
        boardName: item.board_name,
        summary: detail?.analysis_summary ?? item.analysis_summary ?? null,
        promptEn: detail?.analysis_prompt_en ?? item.analysis_prompt_en ?? null,
        promptZh: detail?.analysis_prompt_zh ?? item.analysis_prompt_zh ?? null,
        tags,
        colors: detail?.analysis_colors ?? item.analysis_colors ?? [],
        sourceUrl: detail?.source_url ?? null,
        analysisStatus: item.analysis_status,
      };
    });
  }, [detailsById, filteredItems, language]);

  const openQuickLookForItem = useCallback(
    (item: InspirationListItem) => {
      const idx = filteredItems.findIndex((entry) => entry.id === item.id);
      setQuickLookIndex(idx >= 0 ? idx : 0);
      setQuickLookOpen(true);
      void hydrateDetail(item.id);
    },
    [filteredItems, hydrateDetail],
  );

  // Space key Quick Look + Esc closes Inspector
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        return;
      }

      if (event.key === " " && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (quickLookOpen) {
          event.preventDefault();
          setQuickLookOpen(false);
          return;
        }
        if (uploadOpen || isInteractiveShortcutTarget(event.target)) {
          return;
        }
        if (filteredItems.length === 0) {
          return;
        }
        event.preventDefault();
        const selectedIdx = activeSelectedId
          ? filteredItems.findIndex((item) => item.id === activeSelectedId)
          : 0;
        const targetIdx = selectedIdx >= 0 ? selectedIdx : 0;
        const targetItem = filteredItems[targetIdx];
        if (targetItem) {
          setQuickLookIndex(targetIdx);
          setQuickLookOpen(true);
          void hydrateDetail(targetItem.id);
        }
        return;
      }

      if (event.key === "Escape" && !quickLookOpen && !uploadOpen && activeSelectedId) {
        handleCloseInspector();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    activeSelectedId,
    filteredItems,
    handleCloseInspector,
    hydrateDetail,
    quickLookOpen,
    uploadOpen,
  ]);

  const promptValue =
    analysisLanguage === "en"
      ? activeSelectedItem?.analysis_prompt_en ?? ""
      : activeSelectedItem?.analysis_prompt_zh ?? "";
  const tagsValue =
    analysisLanguage === "en"
      ? activeSelectedItem?.analysis_tags_en ?? []
      : activeSelectedItem?.analysis_tags_zh ?? [];
  const shareableTags = useMemo(() => tagsValue.join(", "), [tagsValue]);

  async function handleCopyText(value: string) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      flashCopied(value.length > 36 ? `${value.slice(0, 36)}…` : value, false);
    } catch {
      setIslandState({ status: "error", title: copy.clipboardUnavailable }, 2800);
    }
  }

  async function handleBoardChange(nextBoardId: string) {
    if (!activeSelectedItem) return;
    setIsUpdatingBoard(true);
    try {
      const updated = await updateInspiration(activeSelectedItem.id, {
        board_id: nextBoardId || null,
      });
      setLocalItems((prev) =>
        prev.map((item) => (item.id === updated.data.id ? toListItem(updated.data) : item)),
      );
      await hydrateDetail(updated.data.id, true);
      router.refresh();
      setIslandState({ status: "copied", title: copy.actionSaved }, 2000);
    } catch (error) {
      setIslandState(
        { status: "error", title: copy.islandError, subtitle: getApiErrorMessage(error) },
        3600,
      );
    } finally {
      setIsUpdatingBoard(false);
    }
  }

  async function handleAnalyze() {
    if (!activeSelectedItem) return;
    setIsAnalyzing(true);
    setIslandState({
      status: "analyzing",
      title: copy.islandAnalyzing,
      subtitle: activeSelectedItem.title || activeSelectedItem.original_filename,
      progress: 70,
    });
    try {
      const analyzed = await analyzeInspiration(activeSelectedItem.id);
      setLocalItems((prev) =>
        prev.map((item) => (item.id === analyzed.data.id ? toListItem(analyzed.data) : item)),
      );
      await hydrateDetail(analyzed.data.id, true);
      router.refresh();
      setIslandState(
        {
          status: "copied",
          title: copy.islandAnalysisDone,
          subtitle: analyzed.data.title || analyzed.data.original_filename,
          progress: 100,
        },
        3000,
      );
    } catch (error) {
      setIslandState(
        { status: "error", title: copy.analysisFailed, subtitle: getApiErrorMessage(error) },
        4200,
      );
    } finally {
      setIsAnalyzing(false);
    }
  }

  async function handleArchive() {
    if (!activeSelectedItem) return;
    setIsArchiving(true);
    try {
      await archiveInspiration(activeSelectedItem.id);
      setLocalItems((prev) => prev.filter((item) => item.id !== activeSelectedItem.id));
      handleCloseInspector();
      router.refresh();
      setIslandState({ status: "copied", title: copy.actionArchived }, 2200);
    } catch (error) {
      setIslandState(
        { status: "error", title: copy.islandError, subtitle: getApiErrorMessage(error) },
        3600,
      );
    } finally {
      setIsArchiving(false);
    }
  }

  async function handleDelete() {
    if (!activeSelectedItem) return;
    if (!window.confirm(copy.deleteArchivedConfirm)) return;
    setIsDeleting(true);
    try {
      await deleteInspiration(activeSelectedItem.id);
      setLocalItems((prev) => prev.filter((item) => item.id !== activeSelectedItem.id));
      handleCloseInspector();
      router.refresh();
    } catch (error) {
      setIslandState(
        { status: "error", title: copy.islandError, subtitle: getApiErrorMessage(error) },
        3600,
      );
    } finally {
      setIsDeleting(false);
    }
  }

  async function handleSeedDemo() {
    setIsSeedingDemo(true);
    setIslandState({
      status: "uploading",
      title: copy.loadingDemo,
      progress: 55,
    });
    try {
      const res = await seedDemoInspirations(false);
      router.refresh();
      setIslandState(
        {
          status: "copied",
          title: res.data.skipped ? copy.demoAlreadyExistsToast : copy.islandDemoSeeded,
          progress: 100,
        },
        3200,
      );
    } catch (error) {
      setIslandState(
        { status: "error", title: copy.islandError, subtitle: getApiErrorMessage(error) },
        4000,
      );
    } finally {
      setIsSeedingDemo(false);
    }
  }

  const hasActiveFilters = Boolean(
    activeBoardId || searchQuery.trim() || (activeColor && availableColors.length > 0),
  );

  const masonryColumnsClass = cn(
    "gap-4",
    activeSelectedItem
      ? "columns-1 sm:columns-2 xl:columns-2 2xl:columns-3"
      : "columns-1 sm:columns-2 lg:columns-3 xl:columns-4",
  );

  const gridColumnsClass = cn(
    "grid gap-4",
    activeSelectedItem
      ? "grid-cols-1 sm:grid-cols-2 xl:grid-cols-2 2xl:grid-cols-3"
      : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4",
  );

  return (
    <>
      <PageHero
        title={copy.heroArchiveTitle}
        subtitle={copy.heroArchiveSubtitle}
      />

      <FilterBar
        copy={copy}
        boards={availableBoards}
        activeBoardId={activeBoardId}
        onBoardSelect={handleBoardSelect}
        status={status}
        onStatusChange={(nextStatus) => {
          setActiveSelectedId(null);
          router.push(buildHref({ status: nextStatus, selected: null }));
        }}
        colors={availableColors}
        activeColor={activeColor}
        onColorSelect={setActiveColor}
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        layoutMode={layoutMode}
        onLayoutModeChange={setLayoutMode}
        totalCount={filteredItems.length}
        hasActiveFilters={hasActiveFilters}
        onResetFilters={() => {
          handleBoardSelect(null);
          setActiveColor(null);
          setSearchQuery("");
        }}
      />

      {/* Main Split-View Container: Gallery stays visible & keeps scroll position */}
      <div className="mx-auto flex w-full max-w-[1600px] min-w-0 items-start">
        <div className="min-w-0 flex-1 px-4 py-3 sm:px-6 lg:px-8">
          {localItems.length === 0 ? (
            <div className="w-full py-3 sm:py-5">
              {status === "active" ? (
                <FileDropzone
                  variant="stage"
                  file={dropzoneFile}
                  onFileSelect={(file) => {
                    if (file) {
                      setDropzoneFile(null);
                      void triggerUploadFile(file);
                    }
                  }}
                  enableGlobalPaste={false}
                  labels={{
                    title: copy.dropzoneTitle,
                    subtitle: copy.dropzoneSubtitle,
                    pasteHint: "Ctrl + V",
                    browseLabel: copy.chooseFile,
                  }}
                  stageFooter={
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/70 bg-card/55 px-6 py-3.5">
                      <p className="text-[12.5px] text-muted-foreground">
                        {copy.emptyState}
                      </p>
                      <MagneticButton
                        variant="glass"
                        size="sm"
                        disabled={isSeedingDemo}
                        onClick={() => void handleSeedDemo()}
                      >
                        {isSeedingDemo ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="size-3.5 text-primary" />
                        )}
                        <span>
                          {isSeedingDemo ? copy.loadingDemo : copy.loadDemoButton}
                        </span>
                      </MagneticButton>
                    </div>
                  }
                />
              ) : (
                <div className="flex min-h-[280px] flex-col items-center justify-center gap-3 rounded-[1.5rem] border border-border bg-surface/70 px-6 py-12 text-center">
                  <div className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
                    <Archive className="size-5" strokeWidth={1.8} />
                  </div>
                  <p className="text-[15px] font-semibold tracking-[-0.015em] text-foreground">
                    {language === "zh-CN" ? "已归档区域暂无灵感" : "No archived inspirations yet"}
                  </p>
                  <p className="max-w-md text-[13px] text-muted-foreground">
                    {language === "zh-CN"
                      ? "在灵感检查器中点击「归档」后，灵感会整理到这里。"
                      : "Items archived from the inspector will appear here."}
                  </p>
                  <MagneticButton
                    variant="glass"
                    size="sm"
                    className="mt-1"
                    onClick={() => {
                      setActiveSelectedId(null);
                      router.push(buildHref({ status: "active", selected: null }));
                    }}
                  >
                    {copy.backToWorkspace}
                  </MagneticButton>
                </div>
              )}
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="mx-auto my-10 max-w-md rounded-[1.5rem] border border-border bg-card p-8 text-center apple-shadow-card">
              <p className="text-[14px] font-medium text-foreground">
                {copy.commandPaletteEmpty}
              </p>
              <button
                type="button"
                onClick={() => {
                  handleBoardSelect(null);
                  setActiveColor(null);
                  setSearchQuery("");
                }}
                className="mt-4 inline-flex cursor-pointer items-center rounded-full bg-primary px-4 py-2 text-[12.5px] font-medium text-primary-foreground"
              >
                {copy.clearFilters}
              </button>
            </div>
          ) : (
            <div className={layoutMode === "masonry" ? masonryColumnsClass : gridColumnsClass}>
              {filteredItems.map((item) => (
                <InspirationCard
                  key={item.id}
                  item={item}
                  detail={detailsById[item.id]}
                  language={language}
                  copy={copy}
                  layoutMode={layoutMode}
                  isSelected={activeSelectedId === item.id}
                  onSelect={handleSelectCard}
                  onQuickLook={openQuickLookForItem}
                  onHoverPrefetch={(id) => {
                    void hydrateDetail(id);
                  }}
                  onCopied={(detailText, isAiStructured) => {
                    flashCopied(detailText, isAiStructured);
                  }}
                />
              ))}
            </div>
          )}
        </div>

        {/* Desktop Split-View Inspector Drawer */}
        <AnimatePresence initial={false}>
          {activeSelectedItem && (
            <motion.aside
              key="desktop-inspector"
              initial={prefersReducedMotion ? { opacity: 0 } : { width: 0, opacity: 0 }}
              animate={{ width: 396, opacity: 1 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { width: 0, opacity: 0 }}
              transition={
                prefersReducedMotion
                  ? { duration: 0.01 }
                  : { duration: 0.26, ease: [0.22, 1, 0.36, 1] }
              }
              className="hidden shrink-0 overflow-hidden lg:sticky lg:top-[4.25rem] lg:block lg:h-[calc(100vh-5.25rem)]"
            >
              <div className="h-full w-[396px] pr-4 pb-2">
                <div className="h-full overflow-hidden rounded-2xl border border-border bg-card shadow-lg">
                  <InspectorPanel
                    analysisLanguage={analysisLanguage}
                    boards={boards}
                    copy={copy}
                    isAnalyzing={isAnalyzing}
                    isArchiving={isArchiving}
                    isDeleting={isDeleting}
                    isUpdatingBoard={isUpdatingBoard}
                    language={language}
                    onAnalyze={handleAnalyze}
                    onArchive={handleArchive}
                    onBoardChange={handleBoardChange}
                    onClose={handleCloseInspector}
                    onCopy={handleCopyText}
                    onDelete={handleDelete}
                    onLanguageChange={setAnalysisLanguage}
                    onQuickLook={() => {
                      const idx = filteredItems.findIndex(
                        (entry) => entry.id === activeSelectedItem.id,
                      );
                      setQuickLookIndex(idx >= 0 ? idx : 0);
                      setQuickLookOpen(true);
                    }}
                    onPromptCopied={() => {
                      flashCopied(
                        activeSelectedItem.title || activeSelectedItem.original_filename,
                        false,
                      );
                    }}
                    promptValue={promptValue}
                    selectedBoardValue={activeSelectedItem.board_id ?? ""}
                    selectedItem={activeSelectedItem}
                    shareableTags={shareableTags}
                    tagsValue={tagsValue}
                  />
                </div>
              </div>
            </motion.aside>
          )}
        </AnimatePresence>
      </div>

      {/* Mobile Overlay Inspector Drawer */}
      <AnimatePresence>
        {activeSelectedItem && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: prefersReducedMotion ? 0.01 : 0.15 }}
            className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs lg:hidden"
            onClick={handleCloseInspector}
          >
            <motion.div
              initial={prefersReducedMotion ? false : { x: 24, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              exit={prefersReducedMotion ? undefined : { x: 24, opacity: 0 }}
              transition={{ duration: 0.16, ease: "easeOut" }}
              onClick={(event) => event.stopPropagation()}
              className="ml-auto h-full w-full max-w-md border-l border-border bg-card shadow-2xl"
            >
              <InspectorPanel
                analysisLanguage={analysisLanguage}
                boards={boards}
                copy={copy}
                isAnalyzing={isAnalyzing}
                isArchiving={isArchiving}
                isDeleting={isDeleting}
                isUpdatingBoard={isUpdatingBoard}
                language={language}
                onAnalyze={handleAnalyze}
                onArchive={handleArchive}
                onBoardChange={handleBoardChange}
                onClose={handleCloseInspector}
                onCopy={handleCopyText}
                onDelete={handleDelete}
                onLanguageChange={setAnalysisLanguage}
                onQuickLook={() => {
                  const idx = filteredItems.findIndex(
                    (entry) => entry.id === activeSelectedItem.id,
                  );
                  setQuickLookIndex(idx >= 0 ? idx : 0);
                  setQuickLookOpen(true);
                }}
                onPromptCopied={() => {
                  flashCopied(
                    activeSelectedItem.title || activeSelectedItem.original_filename,
                    false,
                  );
                }}
                promptValue={promptValue}
                selectedBoardValue={activeSelectedItem.board_id ?? ""}
                selectedItem={activeSelectedItem}
                shareableTags={shareableTags}
                tagsValue={tagsValue}
              />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {!activeSelectedItem && <Footer copy={copy} />}

      <UploadDialog
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        copy={copy}
        buildHref={buildHref}
      />

      <QuickLookModal
        open={quickLookOpen}
        items={quickLookItems}
        currentIndex={quickLookIndex}
        onClose={() => setQuickLookOpen(false)}
        onIndexChange={(nextIndex) => {
          setQuickLookIndex(nextIndex);
          const nextItem = filteredItems[nextIndex];
          if (nextItem) {
            void hydrateDetail(nextItem.id);
          }
        }}
        language={language}
        onOpenInspector={(qlItem) => {
          const match = filteredItems.find((entry) => entry.id === qlItem.id);
          if (match) {
            handleSelectCard(match);
          }
        }}
        onColorCopied={(hex) => flashCopied(hex, false)}
        onPromptCopied={() => flashCopied(undefined, false)}
        labels={{
          copyPrompt: copy.copyPrompt,
          openInspector: copy.viewDetails,
        }}
      />
    </>
  );
}

export function ArchiveView({
  boards,
  language,
  query,
  selectedItem,
  status,
  items,
  copy,
}: {
  boards: Board[];
  language: UILanguage;
  query: string;
  selectedItem: InspirationDetail | null;
  status: "active" | "archived";
  items: InspirationListItem[];
  copy: CopyDictionary;
}) {
  const searchParams = useSearchParams();
  const [localItems, setLocalItems] = useState<InspirationListItem[]>(items);
  const [detailsById, setDetailsById] = useState<Record<string, InspirationDetail>>(() =>
    selectedItem ? { [selectedItem.id]: selectedItem } : {},
  );
  const [activeSelectedId, setActiveSelectedId] = useState<string | null>(
    selectedItem?.id ?? null,
  );
  const [activeBoardId, setActiveBoardId] = useState<string | null>(
    searchParams.get("board") || null,
  );
  const [activeColor, setActiveColor] = useState<string | null>(
    searchParams.get("color") || null,
  );
  const [searchQuery, setSearchQuery] = useState(query);
  const [uploadOpen, setUploadOpen] = useState(false);

  const inFlightRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setLocalItems(items);
  }, [items]);

  useEffect(() => {
    if (selectedItem) {
      setDetailsById((prev) => ({ ...prev, [selectedItem.id]: selectedItem }));
      setActiveSelectedId(selectedItem.id);
    }
  }, [selectedItem]);

  useEffect(() => {
    const paramBoard = searchParams.get("board") || null;
    const paramColor = searchParams.get("color") || null;
    setActiveBoardId(paramBoard);
    if (paramColor) {
      setActiveColor(paramColor);
    }
  }, [searchParams]);

  const hydrateDetail = useCallback(
    async (id: string, force = false): Promise<InspirationDetail | null> => {
      if (!force && detailsById[id]) {
        return detailsById[id];
      }
      if (inFlightRef.current.has(id)) {
        return detailsById[id] ?? null;
      }
      inFlightRef.current.add(id);
      try {
        const res = await getInspiration(id);
        setDetailsById((prev) => ({ ...prev, [id]: res.data }));
        return res.data;
      } catch {
        return null;
      } finally {
        inFlightRef.current.delete(id);
      }
    },
    [detailsById],
  );

  // Background batch hydration for completed items so Color Filter & Hover Copy work smoothly
  useEffect(() => {
    let cancelled = false;
    const missingIds = localItems
      .filter((item) => !detailsById[item.id] && !inFlightRef.current.has(item.id))
      .map((item) => item.id);

    if (missingIds.length === 0) {
      return;
    }

    async function runBatches() {
      const BATCH_SIZE = 4;
      for (let i = 0; i < missingIds.length; i += BATCH_SIZE) {
        if (cancelled) return;
        const chunk = missingIds.slice(i, i + BATCH_SIZE);
        await Promise.allSettled(chunk.map((id) => hydrateDetail(id)));
      }
    }

    void runBatches();
    return () => {
      cancelled = true;
    };
  }, [detailsById, hydrateDetail, localItems]);

  const buildHref = useCallback(
    (overrides: Record<string, string | null | undefined>) => {
      const params = new URLSearchParams(searchParams.toString());
      for (const [key, value] of Object.entries(overrides)) {
        if (value === null || value === undefined || value === "") {
          params.delete(key);
        } else {
          params.set(key, value);
        }
      }
      const nextQuery = params.toString();
      return nextQuery ? `/inspirations?${nextQuery}` : "/inspirations";
    },
    [searchParams],
  );

  const commandPaletteInspirations = useMemo<CommandPaletteInspiration[]>(() => {
    return localItems.map((item) => {
      const detail = detailsById[item.id];
      return {
        id: item.id,
        title: item.title || item.original_filename || copy.unknown,
        boardName: item.board_name,
        imageUrl: resolveApiUrl(item.file_url),
        tags: language === "en" ? item.analysis_tags_en : item.analysis_tags_zh,
        colors: detail?.analysis_colors ?? item.analysis_colors ?? [],
      };
    });
  }, [copy.unknown, detailsById, language, localItems]);

  const commandPaletteBoards = useMemo<CommandPaletteBoard[]>(
    () => boards.map((board) => ({ id: board.id, name: board.name })),
    [boards],
  );

  const commandPaletteColors = useMemo<string[]>(() => {
    const set = new Set<string>();
    for (const item of localItems) {
      const cols = detailsById[item.id]?.analysis_colors ?? item.analysis_colors ?? [];
      for (const hex of cols) {
        set.add(hex.toUpperCase());
        if (set.size >= 12) {
          return Array.from(set);
        }
      }
    }
    return Array.from(set);
  }, [detailsById, localItems]);

  return (
    <AppShell
      copy={copy}
      language={language}
      onUploadClick={() => setUploadOpen(true)}
      inspirations={commandPaletteInspirations}
      boards={commandPaletteBoards}
      colors={commandPaletteColors}
      onSelectInspiration={(paletteItem) => {
        setActiveSelectedId(paletteItem.id);
        void hydrateDetail(paletteItem.id);
      }}
      onFilterBoard={(boardId) => {
        setActiveBoardId(boardId || null);
      }}
      onFilterColor={(hex) => {
        setActiveColor(hex || null);
      }}
      onInspirationCreated={(created) => {
        setDetailsById((prev) => ({ ...prev, [created.id]: created }));
        setLocalItems((prev) => {
          const filtered = prev.filter((entry) => entry.id !== created.id);
          return [toListItem(created), ...filtered];
        });
        setActiveSelectedId(created.id);
      }}
      onInspirationAnalyzed={(analyzed) => {
        setDetailsById((prev) => ({ ...prev, [analyzed.id]: analyzed }));
        setLocalItems((prev) =>
          prev.map((entry) => (entry.id === analyzed.id ? toListItem(analyzed) : entry)),
        );
      }}
    >
      <ArchiveWorkspace
        boards={boards}
        language={language}
        status={status}
        copy={copy}
        localItems={localItems}
        setLocalItems={setLocalItems}
        detailsById={detailsById}
        hydrateDetail={hydrateDetail}
        activeSelectedId={activeSelectedId}
        setActiveSelectedId={setActiveSelectedId}
        activeBoardId={activeBoardId}
        setActiveBoardId={setActiveBoardId}
        activeColor={activeColor}
        setActiveColor={setActiveColor}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        uploadOpen={uploadOpen}
        setUploadOpen={setUploadOpen}
        buildHref={buildHref}
      />
    </AppShell>
  );
}
