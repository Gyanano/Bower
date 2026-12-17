import type { BoardEntity } from "@bower/shared";
import {
  Boxes,
  Check,
  Clapperboard,
  Dna,
  Folder,
  Inbox,
  LayoutGrid,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Settings,
  Sparkles,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import * as React from "react";
import { BowerMark } from "@/components/brand/bower-mark";
import { ConfirmDialog, Input } from "@/components/ui";
import { type CaptureScope, isDemoBoard } from "@/lib/capture-routing";
import { cn } from "@/lib/utils";

export type StudioView = "all" | "motion" | "components" | "taste";

export interface StudioSidebarProps {
  view: StudioView;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  scope: CaptureScope;
  boards: readonly BoardEntity[];
  allCount: number;
  inboxCount: number;
  boardCounts: ReadonlyMap<string, number>;
  motionCount: number;
  componentsCount: number;
  theme: "light" | "dark";
  onSelectView: (view: StudioView) => void;
  onSelectScope: (scope: CaptureScope) => void;
  onCollect: () => void;
  onCreateBoard: (name: string) => Promise<void>;
  onRenameBoard: (slug: string, name: string) => Promise<void>;
  onDeleteBoard: (slug: string) => Promise<void>;
  onOpenSettings: () => void;
  onToggleTheme: () => void;
}

const NAV_ITEM_CLASS =
  "group relative flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 text-left outline-none transition-[background-color,color] duration-150 focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]";

export function StudioSidebar({
  view,
  collapsed,
  onToggleCollapsed,
  scope,
  boards,
  allCount,
  inboxCount,
  boardCounts,
  motionCount,
  componentsCount,
  theme,
  onSelectView,
  onSelectScope,
  onCollect,
  onCreateBoard,
  onRenameBoard,
  onDeleteBoard,
  onOpenSettings,
  onToggleTheme,
}: StudioSidebarProps) {
  const [creatingBoard, setCreatingBoard] = React.useState(false);
  const [newBoardName, setNewBoardName] = React.useState("");
  const [editingSlug, setEditingSlug] = React.useState<string | null>(null);
  const [editingName, setEditingName] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [deleteTarget, setDeleteTarget] = React.useState<BoardEntity | null>(null);

  const customBoards = React.useMemo(() => boards.filter((b) => !isDemoBoard(b)), [boards]);
  const demoBoard = React.useMemo(() => boards.find((b) => isDemoBoard(b)) ?? null, [boards]);

  const submitCreate = async () => {
    const trimmed = newBoardName.trim();
    if (!trimmed || busy) {
      return;
    }
    setBusy(true);
    try {
      await onCreateBoard(trimmed);
      setNewBoardName("");
      setCreatingBoard(false);
    } finally {
      setBusy(false);
    }
  };

  const submitRename = async () => {
    const trimmed = editingName.trim();
    if (!editingSlug || !trimmed || busy) {
      return;
    }
    setBusy(true);
    try {
      await onRenameBoard(editingSlug, trimmed);
      setEditingSlug(null);
      setEditingName("");
    } finally {
      setBusy(false);
    }
  };

  const galleryViewActive = view === "all" || view === "motion";

  const renderNavItem = (params: {
    active: boolean;
    icon: React.ReactNode;
    label: string;
    count?: number;
    onClick: () => void;
    hint?: string;
  }) => (
    <button
      type="button"
      title={collapsed ? params.label : params.hint}
      aria-current={params.active ? "page" : undefined}
      onClick={params.onClick}
      className={cn(
        NAV_ITEM_CLASS,
        collapsed && "justify-center px-0",
        params.active
          ? "bg-[var(--bower-host-accent-soft)] text-[var(--bower-host-ink)]"
          : "text-[var(--bower-host-ink-2)] hover:bg-[var(--bower-host-surface-hover)] hover:text-[var(--bower-host-ink)]",
      )}
    >
      {params.active && !collapsed && (
        <span
          aria-hidden="true"
          className="absolute top-2.5 bottom-2.5 left-0 w-[2px] rounded-full bg-[var(--bower-host-accent)]"
        />
      )}
      <span
        className={cn(
          "shrink-0 opacity-70",
          params.active && "text-[var(--bower-host-accent)] opacity-100",
        )}
      >
        {params.icon}
      </span>
      {!collapsed && (
        <>
          <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">{params.label}</span>
          {params.count !== undefined && (
            <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--bower-host-ink-3)]">
              {params.count}
            </span>
          )}
        </>
      )}
    </button>
  );

  return (
    <aside
      aria-label="素材库导航"
      className={cn(
        "studio-sidebar-panel relative z-20 flex shrink-0 flex-col border-r border-[var(--bower-host-border)] transition-[width] duration-200",
        collapsed ? "w-[60px] px-2 py-3" : "w-[216px] px-3 pt-4 pb-3",
      )}
    >
      <div
        className={cn(
          "flex items-center gap-2.5 pb-4",
          collapsed ? "flex-col gap-2 px-0 pb-3" : "px-1.5",
        )}
      >
        <span
          aria-hidden="true"
          className="flex size-7 shrink-0 items-center justify-center rounded-[8px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-studio-surface)] text-[var(--bower-host-ink)] shadow-[var(--bower-host-inner-highlight)]"
        >
          <BowerMark title="" className="size-4" />
        </span>
        {!collapsed && (
          <span className="display-voice min-w-0 flex-1 truncate text-[20px] leading-none text-[var(--bower-host-ink)]">
            Bower
          </span>
        )}
      </div>

      <button
        type="button"
        onClick={onCollect}
        title={collapsed ? "收集素材" : undefined}
        className={cn(
          "studio-hairline flex h-9 w-full cursor-pointer items-center justify-center gap-2 rounded-[9px] border border-[var(--bower-host-border-strong)] bg-[var(--bower-host-accent)] text-[12px] font-semibold text-[var(--bower-host-accent-fg)] outline-none transition-[background-color,transform] duration-150 hover:bg-[var(--bower-host-accent-hover)] active:translate-y-[1px] focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]",
          collapsed ? "px-0" : "px-3",
        )}
      >
        <Plus className="size-3.5" strokeWidth={2.2} />
        {!collapsed && <span>收集素材</span>}
      </button>

      <nav aria-label="分类" className="mt-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
        <div className="flex flex-col gap-0.5">
          {!collapsed && (
            <div className="px-2.5 pb-1.5 text-[10px] tracking-[0.04em] text-[var(--bower-host-ink-3)]">
              素材库
            </div>
          )}
          {renderNavItem({
            active: galleryViewActive && scope.kind === "all",
            icon: <LayoutGrid className="size-3.5" />,
            label: "全部素材",
            count: allCount,
            onClick: () => {
              onSelectView("all");
              onSelectScope({ kind: "all" });
            },
          })}
          {renderNavItem({
            active: galleryViewActive && scope.kind === "inbox",
            icon: <Inbox className="size-3.5" />,
            label: "收件箱",
            count: inboxCount,
            onClick: () => {
              onSelectView("all");
              onSelectScope({ kind: "inbox" });
            },
          })}
          {renderNavItem({
            active: view === "motion",
            icon: <Clapperboard className="size-3.5" />,
            label: "微交互与动效",
            count: motionCount,
            onClick: () => {
              onSelectScope({ kind: "all" });
              onSelectView("motion");
            },
          })}
        </div>

        <div className="flex flex-col gap-0.5">
          {!collapsed && (
            <div className="px-2.5 pb-1.5 text-[10px] tracking-[0.04em] text-[var(--bower-host-ink-3)]">
              创作
            </div>
          )}
          {renderNavItem({
            active: view === "components",
            icon: <Boxes className="size-3.5" />,
            label: "我的组件库",
            count: componentsCount,
            onClick: () => onSelectView("components"),
          })}
          {renderNavItem({
            active: view === "taste",
            icon: <Dna className="size-3.5" />,
            label: "审美基因",
            onClick: () => onSelectView("taste"),
          })}
        </div>

        {!collapsed && (
          <div className="flex min-h-0 flex-col gap-0.5">
            <div className="flex items-center justify-between gap-1 px-2.5 pb-1">
              <span className="text-[10px] tracking-[0.04em] text-[var(--bower-host-ink-3)]">
                画板
              </span>
              <button
                type="button"
                aria-label="新建画板"
                title="新建画板"
                onClick={() => {
                  setCreatingBoard(true);
                  setNewBoardName("");
                }}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded-[5px] text-[var(--bower-host-ink-3)] outline-none transition-colors duration-150 hover:bg-[var(--bower-host-surface-hover)] hover:text-[var(--bower-host-ink)] focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]"
              >
                <Plus className="size-3" />
              </button>
            </div>

            {creatingBoard && (
              <div className="mb-1 flex items-center gap-1 px-1">
                <Input
                  autoFocus
                  inputSize="sm"
                  value={newBoardName}
                  onChange={(event) => setNewBoardName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void submitCreate();
                    } else if (event.key === "Escape") {
                      setCreatingBoard(false);
                    }
                  }}
                  placeholder="画板名称…"
                  aria-label="新画板名称"
                  className="min-w-0 flex-1"
                />
                <button
                  type="button"
                  disabled={busy || !newBoardName.trim()}
                  aria-label="确认新建画板"
                  onClick={() => void submitCreate()}
                  className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[6px] bg-[var(--bower-host-accent)] text-[var(--bower-host-accent-fg)] outline-none disabled:opacity-40 focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]"
                >
                  <Check className="size-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="取消新建画板"
                  onClick={() => setCreatingBoard(false)}
                  className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[6px] text-[var(--bower-host-ink-3)] outline-none hover:bg-[var(--bower-host-surface-hover)] focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            )}

            {customBoards.length === 0 && !creatingBoard ? (
              <p className="px-2.5 py-1.5 text-[11.5px] text-[var(--bower-host-ink-3)]">
                暂无自定义画板
              </p>
            ) : (
              customBoards.map((board) => {
                const selected =
                  galleryViewActive && scope.kind === "board" && scope.slug === board.slug;
                if (editingSlug === board.slug) {
                  return (
                    <div key={board.slug} className="flex items-center gap-1 px-1 py-0.5">
                      <Input
                        autoFocus
                        inputSize="sm"
                        value={editingName}
                        onChange={(event) => setEditingName(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            void submitRename();
                          } else if (event.key === "Escape") {
                            setEditingSlug(null);
                          }
                        }}
                        aria-label="重命名画板"
                        className="min-w-0 flex-1"
                      />
                      <button
                        type="button"
                        disabled={busy || !editingName.trim()}
                        aria-label="保存画板名称"
                        onClick={() => void submitRename()}
                        className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[6px] bg-[var(--bower-host-accent)] text-[var(--bower-host-accent-fg)] outline-none disabled:opacity-40 focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]"
                      >
                        <Check className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label="取消重命名"
                        onClick={() => setEditingSlug(null)}
                        className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[6px] text-[var(--bower-host-ink-3)] outline-none hover:bg-[var(--bower-host-surface-hover)] focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]"
                      >
                        <X className="size-3.5" />
                      </button>
                    </div>
                  );
                }
                return (
                  <div
                    key={board.slug}
                    className={cn(
                      "group flex h-9 items-center gap-1 rounded-[8px] pr-1",
                      selected
                        ? "bg-[var(--bower-host-accent-soft)] text-[var(--bower-host-ink)]"
                        : "text-[var(--bower-host-ink-2)] hover:bg-[var(--bower-host-surface-hover)]",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onSelectView("all");
                        onSelectScope({ kind: "board", slug: board.slug });
                      }}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 px-2.5 py-1 text-left outline-none focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]"
                    >
                      <Folder
                        className={cn(
                          "size-3.5 shrink-0 opacity-70",
                          selected && "text-[var(--bower-host-accent)] opacity-100",
                        )}
                      />
                      <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">
                        {board.name}
                      </span>
                      <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--bower-host-ink-3)]">
                        {boardCounts.get(board.slug) ?? 0}
                      </span>
                    </button>
                    <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100">
                      <button
                        type="button"
                        aria-label={`重命名 ${board.name}`}
                        onClick={() => {
                          setEditingSlug(board.slug);
                          setEditingName(board.name);
                        }}
                        className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[5px] text-[var(--bower-host-ink-3)] outline-none hover:bg-[var(--bower-host-surface)] hover:text-[var(--bower-host-ink)] focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]"
                      >
                        <Pencil className="size-3" />
                      </button>
                      <button
                        type="button"
                        aria-label={`删除 ${board.name}`}
                        onClick={() => setDeleteTarget(board)}
                        className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[5px] text-[var(--bower-host-ink-3)] outline-none hover:bg-[var(--bower-host-danger-soft)] hover:text-[var(--bower-host-danger)] focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]"
                      >
                        <Trash2 className="size-3" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}

            {demoBoard && (
              <button
                type="button"
                aria-current={
                  galleryViewActive && scope.kind === "board" && scope.slug === demoBoard.slug
                    ? "page"
                    : undefined
                }
                onClick={() => {
                  onSelectView("all");
                  onSelectScope({ kind: "board", slug: demoBoard.slug });
                }}
                className={cn(
                  NAV_ITEM_CLASS,
                  galleryViewActive && scope.kind === "board" && scope.slug === demoBoard.slug
                    ? "bg-[var(--bower-host-accent-soft)] text-[var(--bower-host-ink)]"
                    : "text-[var(--bower-host-ink-2)] hover:bg-[var(--bower-host-surface-hover)] hover:text-[var(--bower-host-ink)]",
                )}
              >
                <Sparkles className="size-3.5 shrink-0 text-[var(--bower-host-accent)]" />
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">演练板</span>
                <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--bower-host-ink-3)]">
                  {boardCounts.get(demoBoard.slug) ?? 0}
                </span>
              </button>
            )}
          </div>
        )}
      </nav>

      <div
        className={cn(
          "mt-3 flex shrink-0 flex-col gap-0.5 border-t border-[var(--bower-host-border)] pt-2",
        )}
      >
        <button
          type="button"
          title={collapsed ? "偏好与设置" : undefined}
          onClick={onOpenSettings}
          className={cn(
            NAV_ITEM_CLASS,
            "text-[var(--bower-host-ink-2)]",
            collapsed && "justify-center px-0",
          )}
        >
          <Settings className="size-3.5 shrink-0 opacity-70" />
          {!collapsed && <span className="text-[12.5px] font-medium">偏好与设置</span>}
        </button>
        <button
          type="button"
          title={collapsed ? (theme === "dark" ? "切换至浅色画廊" : "切换至暗色摄影棚") : undefined}
          aria-label={theme === "dark" ? "切换至浅色画廊" : "切换至暗色摄影棚"}
          onClick={onToggleTheme}
          className={cn(
            NAV_ITEM_CLASS,
            "text-[var(--bower-host-ink-2)]",
            collapsed && "justify-center px-0",
          )}
        >
          {theme === "dark" ? (
            <Sun className="size-3.5 shrink-0 opacity-70" />
          ) : (
            <Moon className="size-3.5 shrink-0 opacity-70" />
          )}
          {!collapsed && (
            <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">
              {theme === "dark" ? "浅色画廊" : "暗色摄影棚"}
            </span>
          )}
        </button>
        <button
          type="button"
          title={collapsed ? "展开侧栏" : "折叠侧栏"}
          aria-label={collapsed ? "展开侧栏" : "折叠侧栏"}
          onClick={onToggleCollapsed}
          className={cn(
            NAV_ITEM_CLASS,
            "text-[var(--bower-host-ink-3)]",
            collapsed && "justify-center px-0",
          )}
        >
          {collapsed ? (
            <PanelLeftOpen className="size-3.5 shrink-0" />
          ) : (
            <PanelLeftClose className="size-3.5 shrink-0" />
          )}
          {!collapsed && <span className="text-[12px] font-medium">收起侧栏</span>}
        </button>
      </div>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(next) => {
          if (!next) {
            setDeleteTarget(null);
          }
        }}
        title={`确认删除画板「${deleteTarget?.name ?? ""}」？`}
        description="画板删除后不可恢复，原归属此画板的灵感图片仍会保留在全部素材中。"
        confirmLabel="确认删除"
        cancelLabel="取消"
        tone="danger"
        onConfirm={async () => {
          if (deleteTarget) {
            await onDeleteBoard(deleteTarget.slug);
          }
        }}
      />
    </aside>
  );
}
