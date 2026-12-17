import {
  Archive,
  Boxes,
  Command,
  Compass,
  Folder,
  Image as ImageIcon,
  Layers,
  Moon,
  Palette,
  Search,
  Sparkles,
  Sun,
  Tag,
  Upload,
} from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";

export type BowerNextView = "vault" | "explore" | "lab" | "studio";

export interface BowerNextViewMeta {
  id: BowerNextView;
  label: string;
  title: string;
  shortcut: string;
}

export const BOWER_NEXT_VIEWS: readonly BowerNextViewMeta[] = [
  { id: "vault", label: "暗房", title: "我的暗房 Vault", shortcut: "1" },
  { id: "explore", label: "探索", title: "探索发现 Explore", shortcut: "2" },
  { id: "lab", label: "特效", title: "特效工具 Effect Lab", shortcut: "3" },
  { id: "studio", label: "工坊", title: "组件工坊 Studio", shortcut: "4" },
];

export interface BowerPaletteCommand {
  id: string;
  group?: string;
  groupLabel?: string;
  title: string;
  subtitle?: string;
  keywords?: readonly string[];
  shortcut?: string;
  icon?: React.ReactNode;
  onSelect: () => void;
}

export interface BowerPaletteEffect {
  id: string;
  name: string;
  description?: string;
  keywords?: readonly string[];
  onSelect?: () => void;
}

export interface BowerPaletteInspiration {
  id: string;
  title: string;
  subtitle?: string;
  tags?: readonly string[];
  boardSlugs?: readonly string[];
  onSelect?: () => void;
}

export interface BowerPaletteBoard {
  slug: string;
  name: string;
  parentId?: string | null;
  onSelect?: () => void;
}

export interface BowerPaletteTag {
  name: string;
  count?: number;
  onSelect?: () => void;
}

export interface BowerPaletteComponent {
  slug: string;
  name: string;
  category?: string;
  onSelect?: () => void;
}

export interface BowerPaletteTaste {
  slug: string;
  name: string;
  summary?: string;
  onSelect?: () => void;
}

export interface BowerCommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items?: readonly BowerPaletteCommand[];
  activeView?: BowerNextView;
  onNavigateView?: (view: BowerNextView) => void;
  effects?: readonly BowerPaletteEffect[];
  inspirations?: readonly BowerPaletteInspiration[];
  boards?: readonly BowerPaletteBoard[];
  tags?: readonly BowerPaletteTag[];
  components?: readonly BowerPaletteComponent[];
  tastes?: readonly BowerPaletteTaste[];
  onPublishComponent?: () => void;
  onToggleTheme?: () => void;
  theme?: "light" | "dark";
  query?: string;
  onQueryChange?: (query: string) => void;
  initialQuery?: string;
  emptyLabel?: string;
}

export type BowerNextShortcutAction =
  { type: "view"; view: BowerNextView } | { type: "palette-toggle" };

export interface BowerShortcutEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  isComposing?: boolean;
  repeat?: boolean;
  target?: unknown;
}

export interface BowerShortcutContext {
  target?: unknown;
  hasOpenModal?: boolean;
}

export function isBowerShortcutEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") {
    return false;
  }
  const candidate = target as {
    tagName?: unknown;
    isContentEditable?: unknown;
    getAttribute?: (name: string) => string | null;
  };
  const tagName = typeof candidate.tagName === "string" ? candidate.tagName.toLowerCase() : "";
  if (tagName === "input" || tagName === "textarea" || tagName === "select") {
    return true;
  }
  if (candidate.isContentEditable === true) {
    return true;
  }
  if (typeof candidate.getAttribute === "function") {
    const role = candidate.getAttribute("role");
    if (role === "textbox" || role === "combobox") {
      return true;
    }
    const editable = candidate.getAttribute("contenteditable");
    if (editable === "" || editable === "true" || editable === "plaintext-only") {
      return true;
    }
  }
  return false;
}

export function resolveBowerNextShortcut(
  event: BowerShortcutEventLike,
  context: BowerShortcutContext = {},
): BowerNextShortcutAction | null {
  if (event.isComposing || event.repeat) {
    return null;
  }
  const primary = event.ctrlKey === true || event.metaKey === true;
  if (!primary || event.altKey === true) {
    return null;
  }
  const key = typeof event.key === "string" ? event.key.toLowerCase() : "";
  if (key === "k") {
    return { type: "palette-toggle" };
  }
  if (key === "1" || key === "2" || key === "3" || key === "4") {
    const target = context.target ?? event.target;
    if (isBowerShortcutEditableTarget(target) || context.hasOpenModal === true) {
      return null;
    }
    const view = BOWER_NEXT_VIEWS[Number.parseInt(key, 10) - 1];
    return view ? { type: "view", view: view.id } : null;
  }
  return null;
}

export function filterBowerCommandItems(
  items: readonly BowerPaletteCommand[],
  query: string,
): BowerPaletteCommand[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  if (tokens.length === 0) {
    return [...items];
  }
  return items.filter((item) => {
    const haystack = [
      item.title,
      item.subtitle ?? "",
      item.groupLabel ?? "",
      item.group ?? "",
      ...(item.keywords ?? []),
    ]
      .join(" ")
      .toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

function buildPaletteItems(props: BowerCommandPaletteProps): BowerPaletteCommand[] {
  const built: BowerPaletteCommand[] = [];
  const activeView = props.activeView;

  for (const view of BOWER_NEXT_VIEWS) {
    built.push({
      id: `view:${view.id}`,
      group: "views",
      groupLabel: "视图跳转",
      title: view.title,
      subtitle: view.id === activeView ? `当前视图 · ${view.label}` : `切换到${view.label}`,
      keywords: [view.id, view.label, "视图", "跳转", "navigate"],
      shortcut: `⌘/${navigatorPlatformLabel()}+${view.shortcut}`,
      onSelect: () => props.onNavigateView?.(view.id),
    });
  }

  for (const effect of props.effects ?? []) {
    built.push({
      id: `effect:${effect.id}`,
      group: "effects",
      groupLabel: "已注册特效",
      title: effect.name,
      subtitle: effect.description,
      keywords: ["特效", "effect", effect.id, ...(effect.keywords ?? [])],
      onSelect: () => effect.onSelect?.(),
    });
  }

  for (const item of props.inspirations ?? []) {
    built.push({
      id: `inspiration:${item.id}`,
      group: "vault",
      groupLabel: "Vault 灵感",
      title: item.title,
      subtitle: item.subtitle,
      keywords: [
        "灵感",
        "素材",
        "inspiration",
        item.id,
        ...(item.tags ?? []),
        ...(item.boardSlugs ?? []),
      ],
      onSelect: () => item.onSelect?.(),
    });
  }

  for (const board of props.boards ?? []) {
    built.push({
      id: `board:${board.slug}`,
      group: "vault-folders",
      groupLabel: "Vault 文件夹",
      title: board.name,
      subtitle: board.parentId
        ? `文件夹 · ${board.slug} · 上级 ${board.parentId}`
        : `文件夹 · ${board.slug}`,
      keywords: ["文件夹", "folder", "board", board.slug, board.parentId ?? ""],
      onSelect: () => board.onSelect?.(),
    });
  }

  for (const tag of props.tags ?? []) {
    built.push({
      id: `tag:${tag.name}`,
      group: "vault-tags",
      groupLabel: "Vault 标签",
      title: tag.name,
      subtitle: tag.count !== undefined ? `标签 · ${tag.count} 项` : "标签",
      keywords: ["标签", "tag", tag.name],
      onSelect: () => tag.onSelect?.(),
    });
  }

  for (const component of props.components ?? []) {
    built.push({
      id: `component:${component.slug}`,
      group: "studio",
      groupLabel: "Studio 组件",
      title: component.name,
      subtitle: component.category ? `组件 · ${component.category}` : `组件 · ${component.slug}`,
      keywords: ["组件", "component", "studio", component.slug, component.category ?? ""],
      onSelect: () => component.onSelect?.(),
    });
  }

  for (const taste of props.tastes ?? []) {
    built.push({
      id: `taste:${taste.slug}`,
      group: "taste",
      groupLabel: "Taste DNA",
      title: taste.name,
      subtitle: taste.summary ?? `Taste DNA · ${taste.slug}`,
      keywords: ["taste", "dna", "审美", taste.slug],
      onSelect: () => taste.onSelect?.(),
    });
  }

  built.push(
    {
      id: "action:publish-component",
      group: "actions",
      groupLabel: "快捷操作",
      title: "发布组件",
      subtitle: "将当前组件发布到工坊",
      keywords: ["发布", "publish", "组件", "component"],
      onSelect: () => props.onPublishComponent?.(),
    },
    {
      id: "action:toggle-theme",
      group: "actions",
      groupLabel: "快捷操作",
      title: "切换明暗主题",
      subtitle: props.theme === "light" ? "当前：画廊白昼 → 光学暗房" : "当前：光学暗房 → 画廊白昼",
      keywords: ["主题", "theme", "暗色", "浅色", "明暗"],
      onSelect: () => props.onToggleTheme?.(),
    },
  );

  if (props.items && props.items.length > 0) {
    built.push(...props.items);
  }
  return built;
}

const VIEW_PALETTE_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  vault: Archive,
  explore: Compass,
  lab: Sparkles,
  studio: Boxes,
};

function resolvePaletteIcon(
  item: BowerPaletteCommand,
  theme: "light" | "dark" | undefined,
): React.ReactNode {
  if (item.icon) {
    return item.icon;
  }
  const iconClass = "size-3.5";
  if (item.group === "views") {
    const viewId = item.id.replace(/^view:/, "");
    const Icon = VIEW_PALETTE_ICONS[viewId] ?? Compass;
    return <Icon className={iconClass} aria-hidden="true" />;
  }
  switch (item.group) {
    case "effects":
      return <Sparkles className={iconClass} aria-hidden="true" />;
    case "vault":
      return <ImageIcon className={iconClass} aria-hidden="true" />;
    case "vault-folders":
      return <Folder className={iconClass} aria-hidden="true" />;
    case "vault-tags":
      return <Tag className={iconClass} aria-hidden="true" />;
    case "studio":
      return <Boxes className={iconClass} aria-hidden="true" />;
    case "taste":
      return <Palette className={iconClass} aria-hidden="true" />;
    case "actions":
      if (item.id.includes("theme")) {
        return theme === "light" ? (
          <Moon className={iconClass} aria-hidden="true" />
        ) : (
          <Sun className={iconClass} aria-hidden="true" />
        );
      }
      if (item.id.includes("publish")) {
        return <Upload className={iconClass} aria-hidden="true" />;
      }
      return <Command className={iconClass} aria-hidden="true" />;
    default:
      return <Layers className={iconClass} aria-hidden="true" />;
  }
}

function navigatorPlatformLabel(): string {
  if (typeof navigator === "undefined") {
    return "Ctrl";
  }
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ??
    navigator.platform ??
    "";
  return /mac|iphone|ipad|ipod/i.test(platform) ? "⌘" : "Ctrl";
}

export function BowerCommandPalette(props: BowerCommandPaletteProps): React.ReactElement | null {
  const { open, onOpenChange, initialQuery = "", emptyLabel = "没有匹配结果" } = props;
  const [uncontrolledQuery, setUncontrolledQuery] = React.useState(initialQuery);
  const query = props.query ?? uncontrolledQuery;
  const [activeIndex, setActiveIndex] = React.useState(0);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const listboxId = React.useId();
  const optionIdPrefix = React.useId();

  const allItems = buildPaletteItems(props);
  const filteredItems = filterBowerCommandItems(allItems, query);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset active option when query or visibility changes
  React.useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  // Reset the internal query whenever the palette opens or closes so a previous
  // empty-result search never lingers behind the next Ctrl+K.
  // biome-ignore lint/correctness/useExhaustiveDependencies: initialQuery is only re-applied on visibility toggles
  React.useEffect(() => {
    if (props.query === undefined) {
      setUncontrolledQuery(initialQuery);
    }
  }, [open, initialQuery]);

  React.useEffect(() => {
    if (filteredItems.length > 0 && activeIndex >= filteredItems.length) {
      setActiveIndex(filteredItems.length - 1);
    }
  }, [activeIndex, filteredItems.length]);

  React.useEffect(() => {
    if (!open) {
      return;
    }
    const previousActive =
      typeof document !== "undefined" && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    inputRef.current?.focus();
    return () => {
      previousActive?.focus?.();
    };
  }, [open]);

  const setQuery = React.useCallback(
    (nextQuery: string) => {
      if (props.query === undefined) {
        setUncontrolledQuery(nextQuery);
      }
      props.onQueryChange?.(nextQuery);
    },
    [props.onQueryChange, props.query],
  );

  const selectItem = React.useCallback(
    (item: BowerPaletteCommand | undefined) => {
      if (!item) {
        return;
      }
      item.onSelect();
      onOpenChange(false);
    },
    [onOpenChange],
  );

  if (!open) {
    return null;
  }

  const activeItem = filteredItems[activeIndex];
  const activeOptionId = activeItem ? `${optionIdPrefix}-option-${activeIndex}` : undefined;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: backdrop pointer dismissal closes the palette dialog
    <div
      role="presentation"
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 backdrop-blur-md px-4 pt-[12vh]"
      data-bower-command-palette=""
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onOpenChange(false);
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="快速查找"
        className="w-full max-w-[640px] overflow-hidden rounded-[16px] border border-[var(--bn-line)] bg-[var(--surface-elevated)] text-[var(--bn-ink)] shadow-[0_24px_80px_rgba(0,0,0,0.75),inset_0_1px_0_rgba(255,255,255,0.06)]"
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--bn-line)] px-4 py-3">
          <Search className="size-4 shrink-0 text-[var(--bn-dim)]" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label="快速查找"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            value={query}
            placeholder="搜索视图、特效、灵感、文件夹、标签、组件或 Taste DNA..."
            spellCheck={false}
            autoComplete="off"
            className="min-w-0 flex-1 bg-transparent text-[14px] text-[var(--bn-ink)] outline-none placeholder:text-[var(--bn-dim)]"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActiveIndex((prev) =>
                  filteredItems.length > 0 ? (prev + 1) % filteredItems.length : 0,
                );
                return;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setActiveIndex((prev) =>
                  filteredItems.length > 0
                    ? (prev - 1 + filteredItems.length) % filteredItems.length
                    : 0,
                );
                return;
              }
              if (event.key === "Enter") {
                event.preventDefault();
                selectItem(filteredItems[activeIndex]);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                onOpenChange(false);
              }
            }}
          />
          <kbd className="rounded-[5px] border border-[var(--bn-line)] bg-[var(--bn-box)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--bn-dim)]">
            Esc
          </kbd>
        </div>

        <div
          id={listboxId}
          role="listbox"
          aria-label="快速查找结果"
          className="max-h-[360px] overflow-y-auto p-2"
        >
          {filteredItems.length === 0 ? (
            <div className="px-3 py-8 text-center text-[12.5px] text-[var(--bn-dim)]">
              {emptyLabel}
            </div>
          ) : (
            filteredItems.map((item, index) => {
              const active = index === activeIndex;
              const optionId = `${optionIdPrefix}-option-${index}`;
              return (
                <button
                  key={item.id}
                  id={optionId}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-bower-palette-item={item.id}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-3 rounded-[10px] px-3 py-2.5 text-left outline-none transition-colors duration-120",
                    active
                      ? "bg-[var(--bn-hi)] text-[var(--bn-ink)] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                      : "text-[var(--bn-ink)] hover:bg-[var(--bn-bg)]",
                  )}
                  onMouseEnter={() => setActiveIndex(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => selectItem(item)}
                >
                  <span
                    data-palette-icon={item.group ?? "general"}
                    className={cn(
                      "flex size-7 shrink-0 items-center justify-center rounded-[7px] border border-[var(--bn-line)]",
                      active
                        ? "bg-[var(--bn-box)] text-[var(--bn-ink)]"
                        : "bg-[var(--bn-bg)] text-[var(--bn-dim)]",
                    )}
                  >
                    {resolvePaletteIcon(item, props.theme)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">{item.title}</span>
                    {item.subtitle ? (
                      <span className="mt-0.5 block truncate text-[11.5px] text-[var(--bn-dim)]">
                        {item.subtitle}
                      </span>
                    ) : null}
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    {item.groupLabel ? (
                      <span className="rounded-[5px] bg-[var(--bn-box)] px-1.5 py-0.5 text-[10px] text-[var(--bn-dim)]">
                        {item.groupLabel}
                      </span>
                    ) : null}
                    {item.shortcut ? (
                      <kbd className="font-mono text-[10px] text-[var(--bn-dim)]">
                        {item.shortcut}
                      </kbd>
                    ) : null}
                  </span>
                </button>
              );
            })
          )}
        </div>

        <div
          data-testid="palette-footer"
          className="flex h-8 shrink-0 items-center justify-between border-t border-[var(--bn-line)] bg-[var(--bn-bg)]/60 px-4 font-mono text-[10.5px] text-[var(--bn-dim)]"
        >
          <span>↑↓ 导航 · ↵ 打开 · Esc 关闭</span>
          <span className="hidden sm:inline">Bower Command</span>
        </div>
      </div>
    </div>
  );
}

export default BowerCommandPalette;
