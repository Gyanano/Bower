"use client";

import { usePathname, useRouter } from "next/navigation";
import {
  Suspense,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { UploadCloud } from "lucide-react";
import { BrowserExtensionDialog } from "@/components/extension/browser-extension-dialog";
import {
  CommandPalette,
  getBowerTheme,
  toggleBowerTheme,
  type CommandPaletteBoard,
  type CommandPaletteInspiration,
} from "@/components/smoothui/command-palette";
import {
  FloatingStatusToast,
  type DynamicIslandState,
} from "@/components/smoothui/dynamic-island";
import {
  analyzeInspiration,
  createInspiration,
  getApiErrorMessage,
  type InspirationDetail,
  type UILanguage,
} from "@/lib/api";
import type { CopyDictionary } from "@/lib/i18n";
import { initTelemetry, trackError, trackEvent } from "@/lib/telemetry";
import { MobileTabBar } from "./mobile-tab-bar";
import { SideNav } from "./side-nav";
import { TopNav } from "./top-nav";

const SIDEBAR_STORAGE_KEY = "bower-sidebar-open";
const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

interface BowerShellContextValue {
  theme: "light" | "dark";
  toggleTheme: () => void;
  setIslandState: (state: DynamicIslandState, autoResetMs?: number) => void;
  flashCopied: (detail?: string, isAiStructured?: boolean) => void;
  openCommandPalette: () => void;
  openExtensionDialog: () => void;
  triggerUploadFile: (file: File) => Promise<void>;
}

const BowerShellContext = createContext<BowerShellContextValue | null>(null);

export function useBowerShell(): BowerShellContextValue {
  const ctx = useContext(BowerShellContext);
  if (ctx) {
    return ctx;
  }
  return {
    theme: "light",
    toggleTheme: () => {
      toggleBowerTheme();
    },
    setIslandState: () => {},
    flashCopied: () => {},
    openCommandPalette: () => {},
    openExtensionDialog: () => {},
    triggerUploadFile: async () => {},
  };
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tagName = target.tagName;
  return (
    tagName === "INPUT" ||
    tagName === "TEXTAREA" ||
    tagName === "SELECT" ||
    target.isContentEditable
  );
}

function hasOpenModalDialog(): boolean {
  if (typeof document === "undefined") {
    return false;
  }
  return Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'));
}

export function AppShell({
  children,
  copy,
  language = "zh-CN",
  onSearchClick,
  onUploadClick,
  inspirations = [],
  boards = [],
  colors = [],
  onSelectInspiration,
  onFilterBoard,
  onFilterColor,
  onInspirationCreated,
  onInspirationAnalyzed,
}: {
  children: React.ReactNode;
  copy: CopyDictionary;
  language?: UILanguage;
  onSearchClick?: () => void;
  onUploadClick?: () => void;
  inspirations?: CommandPaletteInspiration[];
  boards?: CommandPaletteBoard[];
  colors?: string[];
  onSelectInspiration?: (item: CommandPaletteInspiration) => void;
  onFilterBoard?: (boardId: string) => void;
  onFilterColor?: (hex: string) => void;
  onInspirationCreated?: (item: InspirationDetail) => void;
  onInspirationAnalyzed?: (item: InspirationDetail) => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const prefersReducedMotion = useReducedMotion();
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [extensionDialogOpen, setExtensionDialogOpen] = useState(false);
  const [isDragOverlayActive, setIsDragOverlayActive] = useState(false);
  const [islandState, setRawIslandState] = useState<DynamicIslandState>({ status: "idle" });

  const islandTimerRef = useRef<number | null>(null);
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const desktopContentStyle = {
    "--sidebar-offset": isSidebarOpen ? "220px" : "0px",
  } as CSSProperties;

  useEffect(() => {
    const storedValue = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (storedValue === "false") {
      setIsSidebarOpen(false);
    }
    setTheme(getBowerTheme());

    const handleThemeEvent = (event: Event) => {
      const custom = event as CustomEvent<"light" | "dark">;
      if (custom.detail === "light" || custom.detail === "dark") {
        setTheme(custom.detail);
      } else {
        setTheme(getBowerTheme());
      }
    };

    window.addEventListener("bower-theme-change", handleThemeEvent);
    return () => {
      window.removeEventListener("bower-theme-change", handleThemeEvent);
    };
  }, []);

  useEffect(() => {
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(isSidebarOpen));
  }, [isSidebarOpen]);

  useEffect(() => {
    return initTelemetry();
  }, []);

  useEffect(() => {
    if (pathname) {
      trackEvent("navigation", `Navigated to ${pathname}`, {
        level: "debug",
        context: { pathname },
      });
    }
  }, [pathname]);

  useEffect(() => {
    return () => {
      if (islandTimerRef.current !== null) {
        window.clearTimeout(islandTimerRef.current);
      }
    };
  }, []);

  const setIslandState = useCallback(
    (nextState: DynamicIslandState, autoResetMs?: number) => {
      if (islandTimerRef.current !== null) {
        window.clearTimeout(islandTimerRef.current);
        islandTimerRef.current = null;
      }
      setRawIslandState(nextState);
      if (autoResetMs && autoResetMs > 0) {
        islandTimerRef.current = window.setTimeout(() => {
          setRawIslandState({ status: "idle" });
          islandTimerRef.current = null;
        }, autoResetMs);
      }
    },
    [],
  );

  const flashCopied = useCallback(
    (detail?: string, _isAiStructured = false) => {
      setIslandState(
        {
          status: "copied",
          title: copy.islandCopied,
          detail,
        },
        2400,
      );
    },
    [copy.islandCopied, setIslandState],
  );

  const handleToggleTheme = useCallback(() => {
    const nextTheme = toggleBowerTheme();
    setTheme(nextTheme);
  }, []);

  const triggerUploadFile = useCallback(
    async (file: File) => {
      if (!ALLOWED_IMAGE_TYPES.has(file.type.toLowerCase())) {
        setIslandState(
          {
            status: "error",
            title: copy.unsupportedFileType,
            detail: file.name,
          },
          3600,
        );
        return;
      }

      if (file.size > MAX_UPLOAD_BYTES) {
        setIslandState(
          {
            status: "error",
            title: copy.islandError,
            subtitle: `${file.name} (> 10 MB)`,
          },
          4000,
        );
        return;
      }

      const fileName = file.name || `paste-${Date.now()}.png`;
      setIslandState({
        status: "uploading",
        title: copy.islandUploading,
        subtitle: fileName,
        progress: 35,
      });

      try {
        const uploadStart = performance.now();
        const formData = new FormData();
        formData.append("file", file, fileName);
        const created = await createInspiration(formData);
        trackEvent("capture.upload", "Uploaded inspiration asset", {
          level: "info",
          durationMs: Math.round(performance.now() - uploadStart),
          context: {
            inspirationId: created.data.id,
            mimeType: file.type,
            sizeBytes: file.size,
          },
        });
        onInspirationCreated?.(created.data);
        router.refresh();

        setIslandState({
          status: "analyzing",
          title: copy.islandAnalyzing,
          subtitle: created.data.title || created.data.original_filename,
          progress: 72,
        });

        try {
          const analyzeStart = performance.now();
          const analyzed = await analyzeInspiration(created.data.id);
          trackEvent("ai.analyze", "Completed AI inspiration analysis", {
            level: "info",
            durationMs: Math.round(performance.now() - analyzeStart),
            context: { inspirationId: analyzed.data.id },
          });
          onInspirationAnalyzed?.(analyzed.data);
          router.refresh();
          setIslandState(
            {
              status: "copied",
              title: copy.islandAnalysisDone,
              subtitle: analyzed.data.title || analyzed.data.original_filename,
              progress: 100,
              actionLabel: copy.viewDetails,
              onAction: () => {
                if (onSelectInspiration) {
                  onSelectInspiration({
                    id: analyzed.data.id,
                    title: analyzed.data.title || analyzed.data.original_filename,
                    boardName: analyzed.data.board_name,
                  });
                } else {
                  router.push(`/inspirations?selected=${analyzed.data.id}`);
                }
              },
            },
            4400,
          );
        } catch (analyzeError) {
          trackError("ai.analyze", analyzeError, {
            context: { inspirationId: created.data.id },
          });
          router.refresh();
          setIslandState(
            {
              status: "error",
              title: copy.analysisFailed,
              subtitle: getApiErrorMessage(analyzeError),
              actionLabel: copy.openSettings,
              onAction: () => router.push("/settings"),
            },
            5000,
          );
        }
      } catch (uploadError) {
        trackError("capture.upload", uploadError, {
          context: { mimeType: file.type, sizeBytes: file.size },
        });
        setIslandState(
          {
            status: "error",
            title: copy.islandError,
            subtitle: getApiErrorMessage(uploadError),
          },
          4200,
        );
      }
    },
    [
      copy.analysisFailed,
      copy.islandAnalysisDone,
      copy.islandAnalyzing,
      copy.islandError,
      copy.islandUploading,
      copy.openSettings,
      copy.unsupportedFileType,
      copy.viewDetails,
      onInspirationAnalyzed,
      onInspirationCreated,
      onSelectInspiration,
      router,
      setIslandState,
    ],
  );

  // Global Ctrl+V / Cmd+V instant clipboard image paste upload
  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || isEditableTarget(event.target) || hasOpenModalDialog()) {
        return;
      }

      const items = event.clipboardData?.items;
      if (!items) {
        return;
      }

      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            event.preventDefault();
            trackEvent("capture.paste", "Triggered global Ctrl+V clipboard image capture", {
              level: "info",
              context: { mimeType: file.type, sizeBytes: file.size },
            });
            void triggerUploadFile(file);
            return;
          }
        }
      }
    };

    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [triggerUploadFile]);

  // Global full-window drag-and-drop instant upload
  useEffect(() => {
    const hasFilePayload = (event: DragEvent): boolean => {
      const types = event.dataTransfer?.types;
      return Boolean(types && Array.from(types).includes("Files"));
    };

    const handleDragEnter = (event: DragEvent) => {
      if (hasOpenModalDialog() || !hasFilePayload(event)) {
        return;
      }
      event.preventDefault();
      dragDepthRef.current += 1;
      setIsDragOverlayActive(true);
    };

    const handleDragOver = (event: DragEvent) => {
      if (hasOpenModalDialog() || !hasFilePayload(event)) {
        return;
      }
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "copy";
      }
    };

    const handleDragLeave = (event: DragEvent) => {
      if (!hasFilePayload(event)) {
        return;
      }
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setIsDragOverlayActive(false);
      }
    };

    const handleDrop = (event: DragEvent) => {
      dragDepthRef.current = 0;
      setIsDragOverlayActive(false);
      if (event.defaultPrevented || hasOpenModalDialog()) {
        return;
      }
      const droppedFile = event.dataTransfer?.files?.[0];
      if (!droppedFile) {
        return;
      }
      event.preventDefault();
      trackEvent("capture.drop", "Triggered global drag-and-drop image capture", {
        level: "info",
        context: { mimeType: droppedFile.type, sizeBytes: droppedFile.size },
      });
      void triggerUploadFile(droppedFile);
    };

    window.addEventListener("dragenter", handleDragEnter);
    window.addEventListener("dragover", handleDragOver);
    window.addEventListener("dragleave", handleDragLeave);
    window.addEventListener("drop", handleDrop);

    return () => {
      window.removeEventListener("dragenter", handleDragEnter);
      window.removeEventListener("dragover", handleDragOver);
      window.removeEventListener("dragleave", handleDragLeave);
      window.removeEventListener("drop", handleDrop);
    };
  }, [triggerUploadFile]);

  const contextValue = useMemo<BowerShellContextValue>(
    () => ({
      theme,
      toggleTheme: handleToggleTheme,
      setIslandState,
      flashCopied,
      openCommandPalette: () => setCommandPaletteOpen(true),
      openExtensionDialog: () => setExtensionDialogOpen(true),
      triggerUploadFile,
    }),
    [flashCopied, handleToggleTheme, setIslandState, theme, triggerUploadFile],
  );

  return (
    <BowerShellContext.Provider value={contextValue}>
      <div className="min-h-screen overflow-x-hidden bg-background text-foreground">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="sr-only"
          onChange={(event) => {
            const chosen = event.target.files?.[0];
            if (chosen) {
              void triggerUploadFile(chosen);
            }
            event.target.value = "";
          }}
        />

        <Suspense>
          <SideNav
            copy={copy}
            isOpen={isSidebarOpen}
            onOpenExtensionCenter={() => setExtensionDialogOpen(true)}
          />
        </Suspense>

        <div
          className="min-w-0 transition-[padding-left] duration-200 ease-out lg:pl-[var(--sidebar-offset)]"
          style={desktopContentStyle}
        >
          <Suspense>
            <TopNav
              copy={copy}
              theme={theme}
              onToggleTheme={handleToggleTheme}
              onOpenCommandPalette={() => setCommandPaletteOpen(true)}
              onSearchClick={onSearchClick}
              onUploadClick={onUploadClick}
              isSidebarOpen={isSidebarOpen}
              onSidebarToggle={() => setIsSidebarOpen((current) => !current)}
            />
          </Suspense>

          <main className="pb-24 lg:pb-8">{children}</main>
        </div>

        <Suspense>
          <MobileTabBar copy={copy} />
        </Suspense>

        {/* Bottom-Right Transient Status Toast (nothing renders at rest when idle) */}
        <AnimatePresence>
          {islandState.status !== "idle" && (
            <motion.div
              key="floating-status-toast"
              initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.98 }}
              transition={{ duration: prefersReducedMotion ? 0.01 : 0.16, ease: [0.22, 1, 0.36, 1] }}
              className="fixed right-4 bottom-20 z-50 w-[min(22rem,calc(100vw-2rem))] lg:right-5 lg:bottom-5"
            >
              <FloatingStatusToast
                state={islandState}
                onDismiss={() => setIslandState({ status: "idle" })}
              />
            </motion.div>
          )}
        </AnimatePresence>

        {/* Global Full-Window Drag-and-Drop Overlay */}
        <AnimatePresence>
          {isDragOverlayActive && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: prefersReducedMotion ? 0.01 : 0.15 }}
              className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-6 backdrop-blur-md"
            >
              <div className="flex max-w-md flex-col items-center rounded-2xl border-2 border-dashed border-primary bg-card px-8 py-10 text-center shadow-2xl">
                <div className="mb-4 flex size-14 items-center justify-center rounded-2xl bg-primary/12 text-primary">
                  <UploadCloud className="size-7" strokeWidth={1.8} />
                </div>
                <h2 className="font-headline text-xl font-semibold tracking-tight text-foreground">
                  {copy.dropOverlayTitle}
                </h2>
                <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
                  {copy.dropOverlaySubtitle}
                </p>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Ctrl+K Spotlight Command Palette */}
        <CommandPalette
          open={commandPaletteOpen}
          onOpenChange={setCommandPaletteOpen}
          inspirations={inspirations}
          boards={boards}
          colors={colors}
          theme={theme}
          language={language}
          onNavigate={(href) => router.push(href)}
          onSelectInspiration={onSelectInspiration}
          onFilterBoard={onFilterBoard}
          onFilterColor={onFilterColor}
          onPasteUpload={() => {
            if (onUploadClick) {
              onUploadClick();
            } else {
              fileInputRef.current?.click();
            }
          }}
          onToggleTheme={handleToggleTheme}
          onOpenExtensionInstaller={() => setExtensionDialogOpen(true)}
          labels={{
            placeholder: copy.commandPalettePlaceholder,
            empty: copy.commandPaletteEmpty,
            actionsGroup: copy.commandPaletteGroupActions,
            navigationGroup: copy.commandPaletteGroupNavigation,
            boardsGroup: copy.commandPaletteGroupBoards,
            inspirationsGroup: copy.commandPaletteGroupInspirations,
            navArchive: copy.navArchive,
            navCollections: copy.navCollections,
            navTimeline: copy.navTimeline,
            navSettings: copy.settings,
            openExtensions: copy.extensionDialogTitle,
          }}
        />

        {/* Chrome & Edge Extension Quick Install Center */}
        <BrowserExtensionDialog
          open={extensionDialogOpen}
          onOpenChange={setExtensionDialogOpen}
          copy={copy}
          onStatusChange={(status) => {
            setIslandState(
              {
                status: status.kind,
                title: status.title,
                detail: status.detail,
              },
              3600,
            );
          }}
        />
      </div>
    </BowerShellContext.Provider>
  );
}
