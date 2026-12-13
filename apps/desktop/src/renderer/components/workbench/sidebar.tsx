import type { BoardEntity, VaultCounts } from "@bower/shared";
import {
  Boxes,
  Check,
  Eraser,
  FolderKanban,
  Inbox,
  Layers,
  Palette,
  Pencil,
  Plus,
  Settings,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import * as React from "react";
import { isDemoBoard, STARTER_DEMO_BOARD_SLUG } from "@/lib/capture-routing";
import { cn } from "@/lib/utils";

export type ActiveRoute =
  | {
      view: "inspirations";
      scope: { kind: "all" } | { kind: "inbox" } | { kind: "board"; slug: string };
    }
  | { view: "taste" }
  | { view: "components" }
  | { view: "settings" };

export interface SidebarProps {
  route: ActiveRoute;
  onSelectRoute: (route: ActiveRoute) => void;
  boards: readonly BoardEntity[];
  allCount: number;
  inboxCount: number;
  boardCounts: ReadonlyMap<string, number>;
  counts?: VaultCounts;
  onCreateBoard: (name: string) => Promise<void>;
  onRenameBoard: (slug: string, name: string) => Promise<void>;
  onDeleteBoard: (slug: string) => Promise<void>;
  onClearDemoBoard: () => Promise<void>;
  clearingDemo?: boolean;
  platformCaption?: string;
}

export function WorkbenchSidebar({
  route,
  onSelectRoute,
  boards,
  allCount,
  inboxCount,
  boardCounts,
  counts,
  onCreateBoard,
  onRenameBoard,
  onDeleteBoard,
  onClearDemoBoard,
  clearingDemo = false,
  platformCaption,
}: SidebarProps) {
  const [creatingBoard, setCreatingBoard] = React.useState(false);
  const [newBoardName, setNewBoardName] = React.useState("");
  const [editingSlug, setEditingSlug] = React.useState<string | null>(null);
  const [editingName, setEditingName] = React.useState("");
  const [boardBusy, setBoardBusy] = React.useState(false);
  const newBoardInputRef = React.useRef<HTMLInputElement | null>(null);
  const renameBoardInputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    if (creatingBoard) {
      newBoardInputRef.current?.focus();
    }
  }, [creatingBoard]);

  React.useEffect(() => {
    if (editingSlug) {
      renameBoardInputRef.current?.focus();
    }
  }, [editingSlug]);

  const customBoards = React.useMemo(() => boards.filter((board) => !isDemoBoard(board)), [boards]);
  const demoBoard = React.useMemo(
    () => boards.find((board) => isDemoBoard(board)) ?? null,
    [boards],
  );

  const submitNewBoard = async () => {
    const trimmed = newBoardName.trim();
    if (!trimmed || boardBusy) return;
    setBoardBusy(true);
    try {
      await onCreateBoard(trimmed);
      setNewBoardName("");
      setCreatingBoard(false);
    } finally {
      setBoardBusy(false);
    }
  };

  const submitRenameBoard = async () => {
    const trimmed = editingName.trim();
    if (!editingSlug || !trimmed || boardBusy) return;
    setBoardBusy(true);
    try {
      await onRenameBoard(editingSlug, trimmed);
      setEditingSlug(null);
      setEditingName("");
    } finally {
      setBoardBusy(false);
    }
  };

  const isAllActive = route.view === "inspirations" && route.scope.kind === "all";
  const isInboxActive = route.view === "inspirations" && route.scope.kind === "inbox";
  const activeBoardSlug =
    route.view === "inspirations" && route.scope.kind === "board" ? route.scope.slug : null;

  return (
    <aside className="hidden w-64 shrink-0 flex-col border-r border-border bg-surface/70 px-3.5 py-5 md:flex">
      <div className="flex items-center gap-3 px-2">
        <div className="smooth-button-primary flex size-9 items-center justify-center rounded-xl">
          <Layers className="size-4.5" />
        </div>
        <div className="min-w-0">
          <div className="text-[15px] font-semibold tracking-tight">Bower</div>
          <div className="text-[11px] text-muted-foreground">v3 Local Design Vault</div>
        </div>
      </div>

      {/* Primary Collection Tree */}
      <div className="mt-6 flex-1 space-y-5 overflow-y-auto pr-0.5">
        <div className="space-y-1">
          <div className="px-2 text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">
            灵感库
          </div>

          <button
            type="button"
            onClick={() => onSelectRoute({ view: "inspirations", scope: { kind: "all" } })}
            aria-current={isAllActive ? "page" : undefined}
            className={cn(
              "flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[13px] transition-colors outline-none focus-visible:apple-ring",
              isAllActive
                ? "bg-card font-semibold text-foreground shadow-xs ring-1 ring-border"
                : "text-muted-foreground hover:bg-card/70 hover:text-foreground",
            )}
          >
            <span className="flex items-center gap-2.5">
              <Sparkles
                className={cn("size-4", isAllActive ? "text-primary" : "text-muted-foreground")}
              />
              <span>全部灵感</span>
            </span>
            <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-muted-foreground">
              {allCount}
            </span>
          </button>

          {/* Pinned non-deletable Inbox */}
          <button
            type="button"
            onClick={() => onSelectRoute({ view: "inspirations", scope: { kind: "inbox" } })}
            aria-current={isInboxActive ? "page" : undefined}
            className={cn(
              "flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[13px] transition-colors outline-none focus-visible:apple-ring",
              isInboxActive
                ? "bg-card font-semibold text-foreground shadow-xs ring-1 ring-border"
                : "text-muted-foreground hover:bg-card/70 hover:text-foreground",
            )}
          >
            <span className="flex items-center gap-2.5">
              <Inbox
                className={cn("size-4", isInboxActive ? "text-primary" : "text-muted-foreground")}
              />
              <span>Inbox</span>
              <span className="rounded-full border border-border bg-surface px-1.5 py-0.2 text-[9.5px] font-medium text-muted-foreground">
                置顶
              </span>
            </span>
            <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-muted-foreground">
              {inboxCount}
            </span>
          </button>
        </div>

        {/* Custom Boards */}
        <div className="space-y-1">
          <div className="flex items-center justify-between px-2">
            <span className="text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">
              Boards
            </span>
            <button
              type="button"
              onClick={() => {
                setCreatingBoard(true);
                setNewBoardName("");
              }}
              aria-label="新建 Board"
              className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/10"
            >
              <Plus className="size-3" />
              <span>新建</span>
            </button>
          </div>

          {creatingBoard && (
            <div className="flex items-center gap-1 rounded-xl border border-primary/40 bg-card px-2 py-1.5">
              <input
                ref={newBoardInputRef}
                type="text"
                value={newBoardName}
                onChange={(e) => setNewBoardName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void submitNewBoard();
                  } else if (e.key === "Escape") {
                    setCreatingBoard(false);
                  }
                }}
                placeholder="输入 Board 名称…"
                className="min-w-0 flex-1 bg-transparent text-[12px] outline-none"
              />
              <button
                type="button"
                disabled={boardBusy || !newBoardName.trim()}
                onClick={() => void submitNewBoard()}
                aria-label="确认新建 Board"
                className="flex size-5 cursor-pointer items-center justify-center rounded bg-primary text-primary-foreground disabled:opacity-40"
              >
                <Check className="size-3" />
              </button>
              <button
                type="button"
                onClick={() => setCreatingBoard(false)}
                aria-label="取消新建 Board"
                className="flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted"
              >
                <X className="size-3" />
              </button>
            </div>
          )}

          {customBoards.length === 0 && !creatingBoard ? (
            <p className="px-2.5 py-1.5 text-[11.5px] text-muted-foreground">
              暂无自定义 Board，可随时新建分类。
            </p>
          ) : (
            customBoards.map((board) => {
              const active = activeBoardSlug === board.slug;
              const isEditing = editingSlug === board.slug;
              const count = boardCounts.get(board.slug) ?? 0;

              if (isEditing) {
                return (
                  <div
                    key={board.slug}
                    className="flex items-center gap-1 rounded-xl border border-primary/40 bg-card px-2 py-1.5"
                  >
                    <input
                      ref={renameBoardInputRef}
                      type="text"
                      value={editingName}
                      onChange={(e) => setEditingName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void submitRenameBoard();
                        } else if (e.key === "Escape") {
                          setEditingSlug(null);
                        }
                      }}
                      className="min-w-0 flex-1 bg-transparent text-[12px] outline-none"
                    />
                    <button
                      type="button"
                      disabled={boardBusy || !editingName.trim()}
                      onClick={() => void submitRenameBoard()}
                      aria-label="保存重命名"
                      className="flex size-5 cursor-pointer items-center justify-center rounded bg-primary text-primary-foreground"
                    >
                      <Check className="size-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingSlug(null)}
                      aria-label="取消重命名"
                      className="flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted"
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                );
              }

              return (
                <div
                  key={board.slug}
                  className={cn(
                    "group flex items-center gap-1 rounded-xl pr-1 transition-colors",
                    active ? "bg-card shadow-xs ring-1 ring-border" : "hover:bg-card/70",
                  )}
                >
                  <button
                    type="button"
                    onClick={() =>
                      onSelectRoute({
                        view: "inspirations",
                        scope: { kind: "board", slug: board.slug },
                      })
                    }
                    className={cn(
                      "flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 px-2.5 py-2 text-left text-[13px] outline-none",
                      active
                        ? "font-semibold text-foreground"
                        : "text-muted-foreground group-hover:text-foreground",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <FolderKanban
                        className={cn(
                          "size-3.5 shrink-0",
                          active ? "text-primary" : "text-muted-foreground",
                        )}
                      />
                      <span className="truncate">{board.name}</span>
                    </span>
                    <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-muted-foreground">
                      {count}
                    </span>
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingSlug(board.slug);
                        setEditingName(board.name);
                      }}
                      aria-label={`重命名 ${board.name}`}
                      className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <Pencil className="size-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void onDeleteBoard(board.slug)}
                      aria-label={`删除 ${board.name}`}
                      className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Starter Demo Board Entry */}
        {demoBoard && (
          <div className="space-y-1.5 rounded-2xl border border-border bg-card/65 p-2">
            <button
              type="button"
              onClick={() =>
                onSelectRoute({
                  view: "inspirations",
                  scope: { kind: "board", slug: demoBoard.slug || STARTER_DEMO_BOARD_SLUG },
                })
              }
              className={cn(
                "flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-2 py-1.5 text-left text-[12.5px] transition-colors",
                activeBoardSlug === demoBoard.slug
                  ? "bg-primary/10 font-semibold text-foreground"
                  : "text-foreground/85 hover:bg-muted/70",
              )}
            >
              <span className="flex min-w-0 items-center gap-2">
                <Sparkles className="size-3.5 shrink-0 text-primary" />
                <span className="truncate">《演练板》</span>
                <span className="rounded-full border border-primary/25 bg-primary/10 px-1.5 py-0.2 text-[9.5px] font-medium text-primary">
                  示范
                </span>
              </span>
              <span className="font-mono text-[10.5px] text-muted-foreground">
                {boardCounts.get(demoBoard.slug) ?? 0}
              </span>
            </button>

            <button
              type="button"
              disabled={clearingDemo}
              onClick={() => void onClearDemoBoard()}
              className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-[11.5px] font-medium text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground disabled:opacity-50"
            >
              <Eraser className="size-3.5" />
              <span>一键清除演练板</span>
            </button>
          </div>
        )}

        {/* Studio / Components / Settings */}
        <div className="space-y-1">
          <div className="px-2 text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">
            工作台
          </div>
          {[
            { id: "taste" as const, label: "Taste 工作台", icon: Palette, badge: counts?.tastes },
            {
              id: "components" as const,
              label: "示例组件",
              icon: Boxes,
              badge: counts?.components,
            },
            { id: "settings" as const, label: "设置", icon: Settings },
          ].map((item) => {
            const Icon = item.icon;
            const active = route.view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectRoute({ view: item.id })}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[13px] transition-colors outline-none focus-visible:apple-ring",
                  active
                    ? "bg-card font-semibold text-foreground shadow-xs ring-1 ring-border"
                    : "text-muted-foreground hover:bg-card/70 hover:text-foreground",
                )}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    className={cn("size-4", active ? "text-primary" : "text-muted-foreground")}
                  />
                  <span>{item.label}</span>
                </span>
                {typeof item.badge === "number" && (
                  <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-muted-foreground">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-4 space-y-2 border-t border-border pt-3 px-1">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-foreground">
          <ShieldCheck className="size-3.5 text-success" />
          <span>Local-first · Vault SSOT</span>
        </div>
        {platformCaption && (
          <p className="truncate font-mono text-[10.5px] text-muted-foreground">
            {platformCaption}
          </p>
        )}
      </div>
    </aside>
  );
}
