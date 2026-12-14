import type { BoardEntity } from "@bower/shared";
import { Check, ChevronDown, Pencil, Plus, Sparkles, Trash2, X } from "lucide-react";
import * as React from "react";
import { Button, ConfirmDialog, Input, Popover } from "@/components/ui";
import { type CaptureScope, isDemoBoard, STARTER_DEMO_BOARD_SLUG } from "@/lib/capture-routing";
import { cn } from "@/lib/utils";

export interface BoardPickerPopoverProps {
  scope: CaptureScope;
  boards: readonly BoardEntity[];
  allCount: number;
  inboxCount: number;
  boardCounts: ReadonlyMap<string, number>;
  onSelectScope: (scope: CaptureScope) => void;
  onCreateBoard: (name: string) => Promise<void>;
  onRenameBoard: (slug: string, name: string) => Promise<void>;
  onDeleteBoard: (slug: string) => Promise<void>;
}

export function BoardPickerPopover({
  scope,
  boards,
  allCount,
  inboxCount,
  boardCounts,
  onSelectScope,
  onCreateBoard,
  onRenameBoard,
  onDeleteBoard,
}: BoardPickerPopoverProps) {
  const [open, setOpen] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const [newName, setNewName] = React.useState("");
  const [editingSlug, setEditingSlug] = React.useState<string | null>(null);
  const [editingName, setEditingName] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [confirmDeleteTarget, setConfirmDeleteTarget] = React.useState<BoardEntity | null>(null);

  const customBoards = React.useMemo(() => boards.filter((b) => !isDemoBoard(b)), [boards]);
  const demoBoard = React.useMemo(() => boards.find((b) => isDemoBoard(b)) ?? null, [boards]);

  const activeBoard =
    scope.kind === "board" ? (boards.find((b) => b.slug === scope.slug) ?? null) : null;

  const triggerLabel =
    scope.kind === "all"
      ? "全部灵感"
      : scope.kind === "inbox"
        ? "收件箱"
        : activeBoard && isDemoBoard(activeBoard)
          ? "✦ 演练板"
          : (activeBoard?.name ?? scope.slug);

  const submitCreate = async () => {
    const trimmed = newName.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onCreateBoard(trimmed);
      setNewName("");
      setCreating(false);
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const submitRename = async () => {
    const trimmed = editingName.trim();
    if (!editingSlug || !trimmed || busy) return;
    setBusy(true);
    try {
      await onRenameBoard(editingSlug, trimmed);
      setEditingSlug(null);
      setEditingName("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setCreating(false);
            setEditingSlug(null);
          }
        }}
        ariaLabel="切换画板"
        menuClassName="min-w-[248px] p-1.5"
        trigger={
          <button
            type="button"
            aria-expanded={open}
            aria-haspopup="dialog"
            onClick={() => setOpen((prev) => !prev)}
            className={cn(
              "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[8px] border border-transparent px-2.5 text-[14px] font-semibold text-[var(--bower-host-ink)] outline-none",
              "transition-[background-color,border-color,transform] duration-150 active:scale-[0.985]",
              "hover:bg-[var(--bower-host-accent-soft)]/70 focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]",
              open && "bg-[var(--bower-host-accent-soft)]/70",
            )}
          >
            <span className="max-w-[180px] truncate">{triggerLabel}</span>
            <ChevronDown
              className={cn(
                "size-3.5 text-[var(--bower-host-ink-3)] transition-transform duration-150",
                open && "rotate-180",
              )}
            />
          </button>
        }
      >
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => {
              onSelectScope({ kind: "all" });
              setOpen(false);
            }}
            className={cn(
              "flex h-8 w-full cursor-pointer items-center justify-between rounded-[7px] px-2.5 text-left text-[13px] font-medium outline-none",
              "transition-[background-color,color] duration-120 focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]",
              scope.kind === "all"
                ? "bg-[var(--bower-host-selected-bg)] text-[var(--bower-host-selected-ink)]"
                : "text-[var(--bower-host-ink-2)] hover:bg-[var(--bower-host-well)] hover:text-[var(--bower-host-ink)]",
            )}
          >
            <span>全部灵感</span>
            <span className="font-mono text-[11.5px] tabular-nums opacity-70">{allCount}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onSelectScope({ kind: "inbox" });
              setOpen(false);
            }}
            className={cn(
              "flex h-8 w-full cursor-pointer items-center justify-between rounded-[7px] px-2.5 text-left text-[13px] font-medium outline-none",
              "transition-[background-color,color] duration-120 focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]",
              scope.kind === "inbox"
                ? "bg-[var(--bower-host-selected-bg)] text-[var(--bower-host-selected-ink)]"
                : "text-[var(--bower-host-ink-2)] hover:bg-[var(--bower-host-well)] hover:text-[var(--bower-host-ink)]",
            )}
          >
            <span>收件箱</span>
            <span className="font-mono text-[11.5px] tabular-nums opacity-70">{inboxCount}</span>
          </button>
        </div>

        <div className="my-1.5 h-px bg-[var(--bower-host-border)]" />

        <div className="flex items-center justify-between px-2.5 py-1">
          <span className="label-voice">画板</span>
          <button
            type="button"
            onClick={() => {
              setCreating(true);
              setNewName("");
            }}
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] px-1.5 text-[11.5px] font-medium text-[var(--bower-host-accent)] hover:bg-[var(--bower-host-accent-soft)] focus-visible:outline-none focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]"
          >
            <Plus className="size-3" />
            <span>新建画板</span>
          </button>
        </div>

        {creating && (
          <div className="mb-1.5 flex items-center gap-1 px-1">
            <Input
              autoFocus
              inputSize="sm"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void submitCreate();
                } else if (e.key === "Escape") {
                  setCreating(false);
                }
              }}
              placeholder="输入画板名称…"
              aria-label="新画板名称"
              className="flex-1"
            />
            <Button
              variant="primary"
              size="xs"
              disabled={busy || !newName.trim()}
              onClick={() => void submitCreate()}
              aria-label="确认新建画板"
            >
              <Check className="size-3.5" />
            </Button>
          </div>
        )}

        <div className="max-h-52 space-y-0.5 overflow-y-auto">
          {customBoards.length === 0 && !creating ? (
            <p className="px-2.5 py-1.5 text-[12px] text-[var(--bower-host-ink-3)]">
              暂无自定义画板
            </p>
          ) : (
            customBoards.map((board) => {
              const selected = scope.kind === "board" && scope.slug === board.slug;
              const isEditing = editingSlug === board.slug;
              const count = boardCounts.get(board.slug) ?? 0;

              if (isEditing) {
                return (
                  <div key={board.slug} className="flex items-center gap-1 px-1 py-0.5">
                    <Input
                      autoFocus
                      inputSize="sm"
                      value={editingName}
                      onChange={(e) => setEditingName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void submitRename();
                        } else if (e.key === "Escape") {
                          setEditingSlug(null);
                        }
                      }}
                      aria-label="重命名画板"
                      className="flex-1"
                    />
                    <Button
                      variant="primary"
                      size="xs"
                      disabled={busy || !editingName.trim()}
                      onClick={() => void submitRename()}
                      aria-label="保存画板名称"
                    >
                      <Check className="size-3" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => setEditingSlug(null)}
                      aria-label="取消重命名"
                    >
                      <X className="size-3" />
                    </Button>
                  </div>
                );
              }

              return (
                <div
                  key={board.slug}
                  className={cn(
                    "group flex h-8 items-center gap-1 rounded-[7px] pr-1",
                    selected
                      ? "bg-[var(--bower-host-selected-bg)] text-[var(--bower-host-selected-ink)]"
                      : "hover:bg-[var(--bower-host-well)]",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectScope({ kind: "board", slug: board.slug });
                      setOpen(false);
                    }}
                    className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 px-2.5 py-1 text-left text-[13px] font-medium outline-none"
                  >
                    <span className="truncate">{board.name}</span>
                    <span className="shrink-0 font-mono text-[11.5px] tabular-nums opacity-70">
                      {count}
                    </span>
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditingSlug(board.slug);
                        setEditingName(board.name);
                      }}
                      aria-label={`重命名 ${board.name}`}
                      className="flex size-6 cursor-pointer items-center justify-center rounded-[5px] text-[var(--bower-host-ink-3)] hover:bg-[var(--bower-host-surface)] hover:text-[var(--bower-host-ink)] focus-visible:outline-none focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]"
                    >
                      <Pencil className="size-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmDeleteTarget(board);
                        setOpen(false);
                      }}
                      aria-label={`删除 ${board.name}`}
                      className="flex size-6 cursor-pointer items-center justify-center rounded-[5px] text-[var(--bower-host-ink-3)] hover:bg-[var(--bower-host-danger-soft)] hover:text-[var(--bower-host-danger)] focus-visible:outline-none focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]"
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {demoBoard && (
          <>
            <div className="my-1.5 h-px bg-[var(--bower-host-border)]" />
            <button
              type="button"
              onClick={() => {
                onSelectScope({
                  kind: "board",
                  slug: demoBoard.slug || STARTER_DEMO_BOARD_SLUG,
                });
                setOpen(false);
              }}
              className={cn(
                "flex h-8 w-full cursor-pointer items-center justify-between rounded-[7px] px-2.5 text-left text-[13px] font-medium outline-none",
                "transition-[background-color,color] duration-120 focus-visible:ring-[2px] focus-visible:ring-[var(--bower-host-ring)]",
                scope.kind === "board" && scope.slug === demoBoard.slug
                  ? "bg-[var(--bower-host-selected-bg)] text-[var(--bower-host-selected-ink)]"
                  : "text-[var(--bower-host-ink-2)] hover:bg-[var(--bower-host-well)] hover:text-[var(--bower-host-ink)]",
              )}
            >
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <Sparkles className="size-3.5 shrink-0 text-[var(--bower-host-accent)]" />
                <span className="truncate">✦ 演练板（新手示范）</span>
              </span>
              <span className="font-mono text-[11.5px] tabular-nums opacity-70">
                {boardCounts.get(demoBoard.slug) ?? 0}
              </span>
            </button>
          </>
        )}
      </Popover>

      <ConfirmDialog
        open={confirmDeleteTarget !== null}
        onOpenChange={(next) => {
          if (!next) setConfirmDeleteTarget(null);
        }}
        title={`确认删除画板「${confirmDeleteTarget?.name ?? ""}」？`}
        description="画板删除后不可恢复，原归属此画板的灵感图片仍会保留在全部灵感中。"
        confirmLabel="确认删除"
        cancelLabel="取消"
        tone="danger"
        onConfirm={async () => {
          if (confirmDeleteTarget) {
            await onDeleteBoard(confirmDeleteTarget.slug);
          }
        }}
      />
    </>
  );
}
