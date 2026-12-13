import {
  ClipboardPaste,
  Clock,
  FolderKanban,
  Layers,
  Moon,
  Palette,
  Puzzle,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Sun,
  X,
} from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import * as React from "react";
import { cn } from "@/lib/utils";

export interface CommandPaletteInspiration {
  id: string;
  title: string;
  boardName?: string | null;
  imageUrl?: string;
  tags?: string[];
  colors?: string[];
}

export interface CommandPaletteBoard {
  id: string;
  name: string;
}

export interface CommandPaletteNavItem {
  id: string;
  title: string;
  href: string;
  keywords?: string;
  icon?: React.ReactNode;
}

export interface CommandPaletteLabels {
  placeholder?: string;
  empty?: string;
  actionsGroup?: string;
  navigationGroup?: string;
  boardsGroup?: string;
  colorsGroup?: string;
  inspirationsGroup?: string;
  pasteUpload?: string;
  toggleTheme?: string;
  rebuildIndex?: string;
  openExtensions?: string;
  navArchive?: string;
  navCollections?: string;
  navTimeline?: string;
  navPreview?: string;
  navSettings?: string;
}

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  inspirations?: CommandPaletteInspiration[];
  boards?: CommandPaletteBoard[];
  colors?: string[];
  navItems?: CommandPaletteNavItem[];
  theme?: "light" | "dark";
  language?: "zh-CN" | "en";
  onNavigate: (href: string) => void;
  onSelectInspiration?: (item: CommandPaletteInspiration) => void;
  onFilterBoard?: (boardId: string) => void;
  onFilterColor?: (hex: string) => void;
  onPasteUpload?: () => void;
  onToggleTheme?: () => void;
  onRebuildIndex?: () => void;
  onOpenExtensionInstaller?: () => void;
  enableGlobalShortcut?: boolean;
  labels?: CommandPaletteLabels;
}

interface PaletteRow {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  keywords: string;
  shortcut?: string;
  swatchHex?: string;
  imageUrl?: string;
  icon: React.ReactNode;
  onSelect: () => void;
}

const PALETTE_TRANSITION = {
  duration: 0.14,
  ease: [0.22, 1, 0.36, 1],
} as const;

export function getBowerTheme(): "light" | "dark" {
  if (typeof document === "undefined") {
    return "light";
  }
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

export function setBowerTheme(nextTheme: "light" | "dark"): "light" | "dark" {
  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("dark", nextTheme === "dark");
    document.documentElement.dataset.theme = nextTheme;
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem("bower-theme", nextTheme);
      window.dispatchEvent(new CustomEvent("bower-theme-change", { detail: nextTheme }));
    } catch {
      // Ignore storage quota / privacy mode failures.
    }
  }
  return nextTheme;
}

export function toggleBowerTheme(): "light" | "dark" {
  const nextTheme: "light" | "dark" = getBowerTheme() === "dark" ? "light" : "dark";
  return setBowerTheme(nextTheme);
}

export function CommandPalette({
  open,
  onOpenChange,
  inspirations = [],
  boards = [],
  colors = [],
  theme,
  language = "zh-CN",
  onNavigate,
  onSelectInspiration,
  onFilterBoard,
  onFilterColor,
  onPasteUpload,
  onToggleTheme,
  onRebuildIndex,
  onOpenExtensionInstaller,
  navItems: customNavItems,
  enableGlobalShortcut = true,
  labels,
}: CommandPaletteProps) {
  const prefersReducedMotion = useReducedMotion();
  const [isMac, setIsMac] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [activeIndex, setActiveIndex] = React.useState(0);
  const [resolvedTheme, setResolvedTheme] = React.useState<"light" | "dark">(theme ?? "light");
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const listRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    if (typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform)) {
      setIsMac(true);
    }
  }, []);

  React.useEffect(() => {
    if (!open) {
      return;
    }
    if (theme) {
      setResolvedTheme(theme);
      return;
    }
    if (typeof document !== "undefined") {
      setResolvedTheme(document.documentElement.classList.contains("dark") ? "dark" : "light");
    }
  }, [theme, open]);

  React.useEffect(() => {
    if (!enableGlobalShortcut) return;

    const handleGlobalKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        onOpenChange(!open);
      }
    };

    window.addEventListener("keydown", handleGlobalKey);
    return () => window.removeEventListener("keydown", handleGlobalKey);
  }, [enableGlobalShortcut, open, onOpenChange]);

  React.useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      const timer = window.setTimeout(() => {
        inputRef.current?.focus();
      }, 20);
      return () => window.clearTimeout(timer);
    }
  }, [open]);

  const closeAndRun = React.useCallback(
    (action: () => void) => {
      onOpenChange(false);
      action();
    },
    [onOpenChange],
  );

  const isZh = language === "zh-CN";

  const rows = React.useMemo<PaletteRow[]>(() => {
    const list: PaletteRow[] = [];
    const actionsGroup = labels?.actionsGroup ?? (isZh ? "快捷操作" : "Quick Actions");
    const navGroup = labels?.navigationGroup ?? (isZh ? "页面导航" : "Navigation");
    const boardsGroup = labels?.boardsGroup ?? (isZh ? "按画板筛选" : "Filter by Board");
    const colorsGroup = labels?.colorsGroup ?? (isZh ? "按主色筛选" : "Filter by Color");
    const inspirationsGroup = labels?.inspirationsGroup ?? (isZh ? "灵感条目" : "Inspirations");

    if (onPasteUpload) {
      const pasteShortcut = isMac ? "⌘V" : "Ctrl+V";
      list.push({
        id: "action-paste-upload",
        group: actionsGroup,
        title: labels?.pasteUpload ?? (isZh ? "粘贴或上传灵感截图" : "Paste or Upload Screenshot"),
        subtitle: isZh
          ? `支持 ${pasteShortcut} 剪贴板图片直传`
          : `Supports ${pasteShortcut} clipboard image upload`,
        keywords: "paste upload import screenshot clipboard 粘贴 上传 截图",
        shortcut: pasteShortcut,
        icon: <ClipboardPaste className="size-4 text-primary" />,
        onSelect: () => closeAndRun(onPasteUpload),
      });
    }

    list.push({
      id: "action-toggle-theme",
      group: actionsGroup,
      title:
        labels?.toggleTheme ??
        (resolvedTheme === "dark"
          ? isZh
            ? "切换至 Apple Studio 浅色外观"
            : "Switch to Apple Studio Light"
          : isZh
            ? "切换至 Pro Display 深色外观"
            : "Switch to Pro Display Dark"),
      subtitle: isZh ? "即时切换明暗工作区" : "Instant light & dark studio appearance",
      keywords: "theme dark light appearance mode 主题 深色 浅色 外观",
      icon:
        resolvedTheme === "dark" ? (
          <Sun className="size-4 text-[#FF9F0A]" />
        ) : (
          <Moon className="size-4 text-[#5856D6]" />
        ),
      onSelect: () =>
        closeAndRun(() => {
          if (onToggleTheme) {
            onToggleTheme();
          } else {
            const next = toggleBowerTheme();
            setResolvedTheme(next);
          }
        }),
    });

    if (onRebuildIndex) {
      list.push({
        id: "action-rebuild-index",
        group: actionsGroup,
        title: labels?.rebuildIndex ?? (isZh ? "重建 Vault 索引" : "Rebuild Vault Index"),
        subtitle: isZh
          ? "重新扫描 SSOT 并刷新本地 FTS5 索引"
          : "Rescan the SSOT vault and refresh the local FTS5 index",
        keywords: "rebuild index sqlite fts5 rescan 重建 索引",
        icon: <RefreshCw className="size-4 text-muted-foreground" />,
        onSelect: () => closeAndRun(onRebuildIndex),
      });
    }

    if (onOpenExtensionInstaller) {
      list.push({
        id: "action-extension-installer",
        group: actionsGroup,
        title:
          labels?.openExtensions ??
          (isZh ? "安装 Chrome / Edge 浏览器插件" : "Install Chrome / Edge Extension"),
        subtitle: isZh
          ? "一键下载与开启开发者模式加载"
          : "One-click download & unpacked extension setup",
        keywords: "extension chrome edge browser plugin 插件 扩展",
        icon: <Puzzle className="size-4 text-[#5856D6] dark:text-[#9F9DFF]" />,
        onSelect: () => closeAndRun(onOpenExtensionInstaller),
      });
    }

    const defaultNavItems: Array<{
      id: string;
      title: string;
      href: string;
      keywords: string;
      icon: React.ReactNode;
    }> = [
      {
        id: "nav-archive",
        title: labels?.navArchive ?? (isZh ? "全部灵感归档" : "Inspirations Archive"),
        href: "/inspirations",
        keywords: "inspirations archive gallery home 归档 灵感 首页",
        icon: <Layers className="size-4 text-primary" />,
      },
      {
        id: "nav-collections",
        title: labels?.navCollections ?? (isZh ? "画板合集" : "Collections"),
        href: "/inspirations?view=collections",
        keywords: "collections boards folders 合集 画板",
        icon: <FolderKanban className="size-4 text-primary" />,
      },
      {
        id: "nav-timeline",
        title: labels?.navTimeline ?? (isZh ? "时间线编年" : "Timeline"),
        href: "/inspirations?view=timeline",
        keywords: "timeline history dates 时间线 历史",
        icon: <Clock className="size-4 text-primary" />,
      },
      {
        id: "nav-settings",
        title: labels?.navSettings ?? (isZh ? "系统与模型设置" : "Settings & AI Providers"),
        href: "/settings",
        keywords: "settings ai api key language preferences 设置 模型 语言",
        icon: <Settings className="size-4 text-muted-foreground" />,
      },
    ];

    const navItems = customNavItems ?? defaultNavItems;

    for (const nav of navItems) {
      list.push({
        id: nav.id,
        group: navGroup,
        title: nav.title,
        subtitle: nav.href,
        keywords: `${nav.title} ${nav.href} ${nav.keywords ?? ""}`,
        icon: nav.icon ?? <Layers className="size-4 text-primary" />,
        onSelect: () => closeAndRun(() => onNavigate(nav.href)),
      });
    }

    for (const board of boards) {
      list.push({
        id: `board-${board.id}`,
        group: boardsGroup,
        title: board.name,
        subtitle: isZh ? "筛选此画板灵感" : "Filter inspirations in board",
        keywords: `board ${board.name} 画板`,
        icon: <FolderKanban className="size-4 text-muted-foreground" />,
        onSelect: () =>
          closeAndRun(() => {
            if (onFilterBoard) {
              onFilterBoard(board.id);
            } else {
              onNavigate(`/inspirations?board=${encodeURIComponent(board.id)}`);
            }
          }),
      });
    }

    for (const hex of colors.slice(0, 12)) {
      list.push({
        id: `color-${hex}`,
        group: colorsGroup,
        title: hex.toUpperCase(),
        subtitle: isZh ? "按近似色筛选灵感" : "Filter inspirations by swatch",
        keywords: `color swatch hex ${hex} 颜色 色板`,
        swatchHex: hex,
        icon: <Palette className="size-4 text-muted-foreground" />,
        onSelect: () =>
          closeAndRun(() => {
            if (onFilterColor) {
              onFilterColor(hex);
            } else {
              onNavigate(`/inspirations?color=${encodeURIComponent(hex)}`);
            }
          }),
      });
    }

    for (const item of inspirations) {
      const tagText = (item.tags ?? []).join(" ");
      const colorText = (item.colors ?? []).join(" ");
      list.push({
        id: `insp-${item.id}`,
        group: inspirationsGroup,
        title: item.title,
        subtitle:
          item.boardName ??
          (item.tags
            ?.slice(0, 3)
            .map((t) => `#${t}`)
            .join(" ") ||
            undefined),
        keywords: `${item.title} ${item.boardName ?? ""} ${tagText} ${colorText}`,
        imageUrl: item.imageUrl,
        icon: <Sparkles className="size-4 text-primary" />,
        onSelect: () =>
          closeAndRun(() => {
            if (onSelectInspiration) {
              onSelectInspiration(item);
            } else {
              onNavigate(`/inspirations?selected=${encodeURIComponent(item.id)}`);
            }
          }),
      });
    }

    return list;
  }, [
    boards,
    closeAndRun,
    colors,
    customNavItems,
    inspirations,
    isMac,
    isZh,
    labels,
    onFilterBoard,
    onFilterColor,
    onNavigate,
    onOpenExtensionInstaller,
    onPasteUpload,
    onRebuildIndex,
    onSelectInspiration,
    onToggleTheme,
    resolvedTheme,
  ]);

  const filteredRows = React.useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) {
      return rows.slice(0, 24);
    }
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    return rows
      .filter((row) => {
        const haystack = `${row.title} ${row.subtitle ?? ""} ${row.keywords}`.toLowerCase();
        return tokens.every((token) => haystack.includes(token));
      })
      .slice(0, 30);
  }, [query, rows]);

  React.useEffect(() => {
    if (!open) return;
    const activeNode = listRef.current?.querySelector<HTMLElement>(
      `[data-palette-index="${activeIndex}"]`,
    );
    activeNode?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onOpenChange(false);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      if (filteredRows.length > 0) {
        setActiveIndex((prev) => (prev + 1) % filteredRows.length);
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (filteredRows.length > 0) {
        setActiveIndex((prev) => (prev - 1 + filteredRows.length) % filteredRows.length);
      }
    } else if (event.key === "Enter") {
      event.preventDefault();
      const target = filteredRows[activeIndex];
      target?.onSelect();
    }
  };

  const groupedRows = React.useMemo(() => {
    const map = new Map<string, Array<{ row: PaletteRow; index: number }>>();
    filteredRows.forEach((row, index) => {
      const existing = map.get(row.group) ?? [];
      existing.push({ row, index });
      map.set(row.group, existing);
    });
    return Array.from(map.entries());
  }, [filteredRows]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label={isZh ? "聚光灯命令面板" : "Spotlight Command Palette"}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: prefersReducedMotion ? 0.01 : 0.14 }}
          onClick={() => onOpenChange(false)}
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-4 pt-[12vh] backdrop-blur-[2px] dark:bg-black/65"
        >
          <motion.div
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.99 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.99 }}
            transition={prefersReducedMotion ? { duration: 0.01 } : PALETTE_TRANSITION}
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-xl overflow-hidden rounded-2xl border border-border-strong bg-card text-card-foreground shadow-2xl"
          >
            {/* Search Input Header */}
            <div className="flex items-center gap-3 border-b border-border px-4 py-3.5">
              <Search className="size-4.5 shrink-0 text-muted-foreground" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveIndex(0);
                }}
                onKeyDown={handleInputKeyDown}
                placeholder={
                  labels?.placeholder ??
                  (isZh
                    ? "搜索灵感、画板、色号，或输入操作指令…"
                    : "Search inspirations, boards, colors, or commands…")
                }
                className="w-full bg-transparent text-[14.5px] font-medium text-foreground outline-none placeholder:text-muted-foreground"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    setActiveIndex(0);
                  }}
                  aria-label="Clear search"
                  className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-muted text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              ) : (
                <kbd className="shrink-0 rounded-md border border-border bg-muted/80 px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">
                  ESC
                </kbd>
              )}
            </div>

            {/* Results */}
            <div ref={listRef} className="max-h-[54vh] overflow-y-auto p-2">
              {groupedRows.length === 0 ? (
                <div className="py-12 text-center text-[13.5px] text-muted-foreground">
                  {labels?.empty ??
                    (isZh ? "没有找到匹配的灵感或指令" : "No matching inspirations or commands")}
                </div>
              ) : (
                <div className="space-y-3">
                  {groupedRows.map(([groupName, entries]) => (
                    <div key={groupName}>
                      <div className="px-2.5 pb-1 text-[11px] font-semibold tracking-[0.02em] text-muted-foreground">
                        {groupName}
                      </div>
                      <div className="space-y-0.5">
                        {entries.map(({ row, index }) => {
                          const isActive = index === activeIndex;
                          return (
                            <button
                              key={row.id}
                              type="button"
                              data-palette-index={index}
                              onMouseEnter={() => setActiveIndex(index)}
                              onClick={row.onSelect}
                              className={cn(
                                "flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-left transition-colors",
                                isActive
                                  ? "bg-primary/12 text-foreground"
                                  : "text-foreground/90 hover:bg-accent/70",
                              )}
                            >
                              <div className="flex min-w-0 items-center gap-3">
                                {row.imageUrl ? (
                                  <img
                                    src={row.imageUrl}
                                    alt=""
                                    className="size-8 shrink-0 rounded-lg border border-border object-cover"
                                  />
                                ) : row.swatchHex ? (
                                  <span
                                    className="size-7 shrink-0 rounded-lg border border-border shadow-xs"
                                    style={{ backgroundColor: row.swatchHex }}
                                  />
                                ) : (
                                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-card">
                                    {row.icon}
                                  </span>
                                )}

                                <div className="min-w-0">
                                  <div className="truncate text-[13.5px] font-medium">
                                    {row.title}
                                  </div>
                                  {row.subtitle && (
                                    <div className="truncate text-[11.5px] text-muted-foreground">
                                      {row.subtitle}
                                    </div>
                                  )}
                                </div>
                              </div>

                              {row.shortcut && (
                                <kbd className="shrink-0 rounded-md border border-border bg-card px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">
                                  {row.shortcut}
                                </kbd>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Footer Hints */}
            <div className="flex items-center justify-between border-t border-border bg-surface/70 px-4 py-2 text-[11px] text-muted-foreground">
              <div className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1">
                  <kbd className="rounded border border-border bg-card px-1 font-mono text-[10px]">
                    ↑↓
                  </kbd>
                  <span>{isZh ? "选择" : "Navigate"}</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <kbd className="rounded border border-border bg-card px-1 font-mono text-[10px]">
                    ↵
                  </kbd>
                  <span>{isZh ? "执行" : "Open"}</span>
                </span>
              </div>
              <span className="font-mono text-[10.5px]">
                {isMac ? "⌘K" : "Ctrl + K"} · Space Quick Look
              </span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
