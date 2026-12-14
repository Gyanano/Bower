import {
  ClipboardPaste,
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
    document.documentElement.style.colorScheme = nextTheme;
    document.documentElement.style.backgroundColor = nextTheme === "dark" ? "#111112" : "#F8F5EF";
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem("bower:theme", nextTheme);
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

  // P1-5: compute rows strictly on demand when palette is open
  const rows = React.useMemo<PaletteRow[]>(() => {
    if (!open) {
      return [];
    }
    const list: PaletteRow[] = [];
    const actionsGroup = labels?.actionsGroup ?? (isZh ? "快捷操作" : "Quick Actions");
    const navGroup = labels?.navigationGroup ?? (isZh ? "功能直达" : "Navigation");
    const boardsGroup = labels?.boardsGroup ?? (isZh ? "切换画板" : "Boards");
    const colorsGroup = labels?.colorsGroup ?? (isZh ? "按颜色筛选" : "Filter by Color");
    const inspirationsGroup = labels?.inspirationsGroup ?? (isZh ? "灵感作品" : "Inspirations");

    if (onPasteUpload) {
      const pasteShortcut = isMac ? "⌘V" : "Ctrl+V";
      list.push({
        id: "action-paste-upload",
        group: actionsGroup,
        title: labels?.pasteUpload ?? (isZh ? "收集或粘贴截图" : "Paste or Upload Screenshot"),
        subtitle: isZh
          ? `支持 ${pasteShortcut} 或直接拖入图片`
          : `Supports ${pasteShortcut} clipboard image upload`,
        keywords: "paste upload import screenshot clipboard 粘贴 上传 截图 收图",
        shortcut: pasteShortcut,
        icon: <ClipboardPaste className="size-4 text-[var(--bower-host-accent)]" />,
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
            ? "切换至画廊白昼（浅色）"
            : "Switch to Gallery Light"
          : isZh
            ? "切换至光学暗房（深色）"
            : "Switch to Optical Darkroom"),
      subtitle: isZh ? "即时切换浅色 / 暗色外观" : "Instant light & dark appearance",
      keywords: "theme dark light appearance mode 主题 深色 浅色 外观",
      icon:
        resolvedTheme === "dark" ? (
          <Sun className="size-4 text-amber-400" />
        ) : (
          <Moon className="size-4 text-[var(--bower-host-accent)]" />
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
        title: labels?.rebuildIndex ?? (isZh ? "重新整理搜索内容" : "Refresh Search Content"),
        subtitle: isZh ? "刷新全部作品与画板检索记录" : "Refresh local search records",
        keywords: "rebuild index rescan 重建 索引",
        icon: <RefreshCw className="size-4 text-[var(--bower-host-ink-3)]" />,
        onSelect: () => closeAndRun(onRebuildIndex),
      });
    }

    if (onOpenExtensionInstaller) {
      list.push({
        id: "action-extension-installer",
        group: actionsGroup,
        title:
          labels?.openExtensions ?? (isZh ? "连接浏览器剪藏扩展" : "Connect Browser Extension"),
        subtitle: isZh ? "获取配对码以连接 Chrome / Edge 扩展" : "Pair Chrome / Edge extension",
        keywords: "extension chrome edge browser plugin 插件 扩展 配对",
        icon: <Puzzle className="size-4 text-[var(--bower-host-accent)]" />,
        onSelect: () => closeAndRun(onOpenExtensionInstaller),
      });
    }

    const defaultNavItems: CommandPaletteNavItem[] = [
      {
        id: "nav-archive",
        title: labels?.navArchive ?? (isZh ? "全部灵感" : "All Inspirations"),
        href: "/inspirations",
        keywords: "inspirations archive gallery home 归档 灵感 首页",
        icon: <Layers className="size-4 text-[var(--bower-host-accent)]" />,
      },
      {
        id: "nav-taste",
        title: isZh ? "微调我的风格" : "Tune My Taste",
        href: "/taste",
        keywords: "taste style design 风格 名片 微调",
        icon: <Palette className="size-4 text-[var(--bower-host-accent)]" />,
      },
      {
        id: "nav-components",
        title: isZh ? "组件风格示例库" : "Component Specimens",
        href: "/components",
        keywords: "components examples 组件 示例",
        icon: <Sparkles className="size-4 text-[var(--bower-host-accent)]" />,
      },
      {
        id: "nav-settings",
        title: labels?.navSettings ?? (isZh ? "偏好与连接设置" : "Preferences & Settings"),
        href: "/settings",
        keywords: "settings ai api key preferences 设置 偏好 密钥",
        icon: <Settings className="size-4 text-[var(--bower-host-ink-3)]" />,
      },
    ];

    const navItems = customNavItems ?? defaultNavItems;

    for (const nav of navItems) {
      list.push({
        id: nav.id,
        group: navGroup,
        title: nav.title,
        subtitle: isZh ? "打开视图" : "Open view",
        keywords: `${nav.title} ${nav.href} ${nav.keywords ?? ""}`,
        icon: nav.icon ?? <Layers className="size-4 text-[var(--bower-host-accent)]" />,
        onSelect: () => closeAndRun(() => onNavigate(nav.href)),
      });
    }

    for (const board of boards) {
      list.push({
        id: `board-${board.id}`,
        group: boardsGroup,
        title: board.name,
        subtitle: isZh ? "查看此画板" : "Open board",
        keywords: `board ${board.name} 画板`,
        icon: <FolderKanban className="size-4 text-[var(--bower-host-ink-3)]" />,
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
        subtitle: isZh ? "按相近色筛选" : "Filter by color",
        keywords: `color swatch hex ${hex} 颜色 色板`,
        swatchHex: hex,
        icon: <Palette className="size-4 text-[var(--bower-host-ink-3)]" />,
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
        title: item.title || (isZh ? "未命名灵感" : "Untitled"),
        subtitle:
          item.boardName ??
          (item.tags
            ?.slice(0, 3)
            .map((t) => `#${t}`)
            .join(" ") ||
            (isZh ? "点击查看详情" : "Open details")),
        keywords: `${item.title} ${item.boardName ?? ""} ${tagText} ${colorText}`,
        imageUrl: item.imageUrl,
        icon: <Sparkles className="size-4 text-[var(--bower-host-accent)]" />,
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
    open,
    resolvedTheme,
  ]);

  const filteredRows = React.useMemo(() => {
    if (!open) return [];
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
  }, [open, query, rows]);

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
    if (!open) return [];
    const map = new Map<string, Array<{ row: PaletteRow; index: number }>>();
    filteredRows.forEach((row, index) => {
      const existing = map.get(row.group) ?? [];
      existing.push({ row, index });
      map.set(row.group, existing);
    });
    return Array.from(map.entries());
  }, [filteredRows, open]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label={isZh ? "快捷命令面板" : "Command Palette"}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: prefersReducedMotion ? 0.01 : 0.14 }}
          onClick={() => onOpenChange(false)}
          className="fixed inset-0 z-[75] flex items-start justify-center bg-black/38 px-4 pt-[12vh] dark:bg-black/68"
        >
          <motion.div
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.99 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.99 }}
            transition={prefersReducedMotion ? { duration: 0.01 } : PALETTE_TRANSITION}
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-xl overflow-hidden rounded-[12px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-surface)] text-[var(--bower-host-ink)] shadow-[var(--bower-host-elevated-shadow)]"
          >
            {/* Search Input Header */}
            <div className="flex items-center gap-3 border-b border-[var(--bower-host-border)] px-4 py-3.5">
              <Search className="size-4 shrink-0 text-[var(--bower-host-ink-3)]" />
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
                    ? "搜索灵感、画板、色号，或切换功能…"
                    : "Search inspirations, boards, colors, or commands…")
                }
                className="w-full bg-transparent text-[14px] font-medium text-[var(--bower-host-ink)] outline-none placeholder:text-[var(--bower-host-ink-3)]"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    setActiveIndex(0);
                  }}
                  aria-label="清空搜索"
                  className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--bower-host-recess)] text-[var(--bower-host-ink-2)] hover:text-[var(--bower-host-ink)]"
                >
                  <X className="size-3.5" />
                </button>
              ) : (
                <kbd className="shrink-0 rounded-[5px] border border-[var(--bower-host-border)] bg-[var(--bower-host-well)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--bower-host-ink-3)]">
                  ESC
                </kbd>
              )}
            </div>

            {/* Results (Uniform size-8 thumbnails/icons & consistent two-line rows: A19) */}
            <div ref={listRef} className="max-h-[54vh] overflow-y-auto p-2">
              {groupedRows.length === 0 ? (
                <div className="py-12 text-center text-[13px] text-[var(--bower-host-ink-3)]">
                  {labels?.empty ??
                    (isZh ? "没有找到匹配的灵感或指令" : "No matching inspirations or commands")}
                </div>
              ) : (
                <div className="space-y-3">
                  {groupedRows.map(([groupName, entries]) => (
                    <div key={groupName}>
                      <div className="label-voice px-2.5 pb-1">{groupName}</div>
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
                                "flex h-[52px] w-full cursor-pointer items-center justify-between gap-3 rounded-[9px] px-2.5 text-left transition-colors duration-100 outline-none",
                                isActive
                                  ? "bg-[var(--bower-host-selected-bg)] text-[var(--bower-host-selected-ink)]"
                                  : "text-[var(--bower-host-ink)] hover:bg-[var(--bower-host-well)]",
                              )}
                            >
                              <div className="flex min-w-0 items-center gap-3">
                                {row.imageUrl ? (
                                  <img
                                    src={row.imageUrl}
                                    alt=""
                                    loading="lazy"
                                    decoding="async"
                                    className="size-8 shrink-0 rounded-[6px] border border-[var(--bower-host-anti-bleed)] bg-[var(--bower-host-well)] object-contain"
                                  />
                                ) : row.swatchHex ? (
                                  <span
                                    className="size-8 shrink-0 rounded-[6px] border border-[var(--bower-host-anti-bleed)]"
                                    style={{ backgroundColor: row.swatchHex }}
                                  />
                                ) : (
                                  <span className="flex size-8 shrink-0 items-center justify-center rounded-[6px] border border-[var(--bower-host-border)] bg-[var(--bower-host-well)]">
                                    {row.icon}
                                  </span>
                                )}

                                <div className="min-w-0">
                                  <div className="truncate text-[13px] font-medium leading-tight">
                                    {row.title}
                                  </div>
                                  <div className="mt-0.5 truncate text-[11.5px] leading-tight text-[var(--bower-host-ink-3)]">
                                    {row.subtitle ?? "\u00A0"}
                                  </div>
                                </div>
                              </div>

                              {row.shortcut && (
                                <kbd className="shrink-0 rounded-[5px] border border-[var(--bower-host-border)] bg-[var(--bower-host-well)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--bower-host-ink-2)]">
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
            <div className="flex items-center justify-between border-t border-[var(--bower-host-border)] bg-[var(--bower-host-well)] px-4 py-2 text-[11.5px] text-[var(--bower-host-ink-2)]">
              <div className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1">
                  <kbd className="rounded-[4px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-1 font-mono text-[11px]">
                    ↑↓
                  </kbd>
                  <span>{isZh ? "选择" : "Navigate"}</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <kbd className="rounded-[4px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-1 font-mono text-[11px]">
                    ↵
                  </kbd>
                  <span>{isZh ? "打开" : "Open"}</span>
                </span>
              </div>
              <span className="font-mono text-[11px]">{isMac ? "⌘K" : "Ctrl + K"}</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
