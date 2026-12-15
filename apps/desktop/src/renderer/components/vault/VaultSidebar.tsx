import type { BoardEntity } from "@bower/shared";
import {
  ChevronDown,
  ChevronRight,
  Clock,
  Film,
  Folder,
  FolderOpen,
  FolderPlus,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import * as React from "react";
import { ConfirmDialog } from "@/components/ui";
import { cn } from "@/lib/utils";
import {
  type VaultFolderNode,
  type VaultSelection,
  type VaultSidebarCounts,
  type VaultTagGroup,
  visibleVaultFolderRows,
} from "@/lib/vault-workspace";

export interface VaultSidebarProps {
  selection: VaultSelection;
  onSelect: (selection: VaultSelection) => void;
  counts: VaultSidebarCounts;
  folderTree: readonly VaultFolderNode[];
  collapsedFolderSlugs: ReadonlySet<string>;
  onToggleFolderExpanded: (slug: string) => void;
  tagTree: readonly VaultTagGroup[];
  collapsedTagGroups: ReadonlySet<string>;
  onToggleTagGroup: (name: string) => void;
  onCreateFolder: (name: string, parentId: string | null) => unknown;
  onRenameFolder: (slug: string, name: string) => unknown;
  onDeleteFolder: (slug: string) => unknown;
  onCollapse: () => void;
}

function sameSelection(a: VaultSelection, b: VaultSelection): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "system" && b.kind === "system") return a.bucket === b.bucket;
  if (a.kind === "smart" && b.kind === "smart") return a.folder === b.folder;
  if (a.kind === "folder" && b.kind === "folder") return a.slug === b.slug;
  if (a.kind === "tag" && b.kind === "tag") return a.tag === b.tag;
  return false;
}

function RowButton({
  active,
  onClick,
  children,
  testId,
  title,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  testId?: string;
  title?: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      title={title}
      aria-current={active ? "true" : undefined}
      onClick={onClick}
      className={cn(
        "flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-[7px] px-2 text-left text-[11.5px] outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]",
        active
          ? "bg-[var(--bn-hi)] font-medium text-[var(--bn-ink)]"
          : "text-[var(--bn-dim)] hover:bg-[var(--bn-box)] hover:text-[var(--bn-ink)]",
      )}
    >
      {children}
    </button>
  );
}

export function VaultSidebar({
  selection,
  onSelect,
  counts,
  folderTree,
  collapsedFolderSlugs,
  onToggleFolderExpanded,
  tagTree,
  collapsedTagGroups,
  onToggleTagGroup,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onCollapse,
}: VaultSidebarProps) {
  const [creatingParentId, setCreatingParentId] = React.useState<string | null | undefined>(
    undefined,
  );
  const [newFolderName, setNewFolderName] = React.useState("");
  const [renamingSlug, setRenamingSlug] = React.useState<string | null>(null);
  const [renameDraft, setRenameDraft] = React.useState("");
  const [deletingFolder, setDeletingFolder] = React.useState<BoardEntity | null>(null);
  const [busy, setBusy] = React.useState(false);

  const folderRows = React.useMemo(
    () => visibleVaultFolderRows(folderTree, collapsedFolderSlugs),
    [collapsedFolderSlugs, folderTree],
  );

  const beginCreateFolder = (parentId: string | null) => {
    setCreatingParentId(parentId);
    setNewFolderName("");
  };

  const submitCreateFolder = async () => {
    const name = newFolderName.trim();
    if (!name || creatingParentId === undefined || busy) return;
    setBusy(true);
    try {
      await onCreateFolder(name, creatingParentId);
      setCreatingParentId(undefined);
      setNewFolderName("");
    } finally {
      setBusy(false);
    }
  };

  const submitRenameFolder = async () => {
    const name = renameDraft.trim();
    if (!renamingSlug || !name || busy) return;
    setBusy(true);
    try {
      await onRenameFolder(renamingSlug, name);
      setRenamingSlug(null);
      setRenameDraft("");
    } finally {
      setBusy(false);
    }
  };

  const systemBuckets: Array<{
    key: VaultSelection & { kind: "system" };
    label: string;
    count: number;
  }> = [
    {
      key: { kind: "system", bucket: "all" },
      label: "全部",
      count: counts.system.all,
    },
    {
      key: { kind: "system", bucket: "uncategorized" },
      label: "未分类",
      count: counts.system.uncategorized,
    },
    {
      key: { kind: "system", bucket: "untagged" },
      label: "无标签",
      count: counts.system.untagged,
    },
    {
      key: { kind: "system", bucket: "trash" },
      label: "回收站",
      count: counts.system.trash,
    },
  ];

  return (
    <aside
      data-vault-sidebar=""
      aria-label="暗房侧栏"
      className="flex w-[228px] shrink-0 flex-col border-r border-[var(--bn-line)] bg-[var(--bn-bar)]"
    >
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--bn-line)] px-3">
        <span className="text-[10.5px] font-semibold tracking-[0.08em] text-[var(--bn-dim)]">
          我的暗房
        </span>
        <button
          type="button"
          onClick={onCollapse}
          aria-label="折叠左栏"
          title="折叠左栏"
          className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-[var(--bn-dim)] outline-none transition-colors duration-150 hover:bg-[var(--bn-box)] hover:text-[var(--bn-ink)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
        >
          <ChevronRight className="size-3.5 rotate-180" aria-hidden="true" />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-2 py-2.5">
        <nav aria-label="系统视图" className="space-y-0.5">
          {systemBuckets.map((bucket) => {
            const active = sameSelection(selection, bucket.key);
            return (
              <div key={bucket.label} className="flex items-center">
                <RowButton
                  active={active}
                  testId={`vault-bucket-${bucket.key.bucket}`}
                  onClick={() => onSelect(bucket.key)}
                >
                  <span className="min-w-0 flex-1 truncate">{bucket.label}</span>
                  <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--bn-dim)]">
                    {bucket.count}
                  </span>
                </RowButton>
              </div>
            );
          })}
        </nav>

        <section aria-label="智能文件夹" className="space-y-0.5">
          <h3 className="px-2 pb-1 text-[10px] font-semibold tracking-[0.08em] text-[var(--bn-dim)]">
            智能文件夹
          </h3>
          {(
            [
              {
                folder: "recent-week" as const,
                label: "本周新增",
                icon: Clock,
                count: counts.smart["recent-week"],
              },
              {
                folder: "motion" as const,
                label: "微交互动态",
                icon: Film,
                count: counts.smart.motion,
              },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = sameSelection(selection, { kind: "smart", folder: item.folder });
            return (
              <div key={item.folder} className="flex items-center">
                <RowButton
                  active={active}
                  testId={`vault-smart-${item.folder}`}
                  onClick={() => onSelect({ kind: "smart", folder: item.folder })}
                >
                  <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--bn-dim)]">
                    {item.count}
                  </span>
                </RowButton>
              </div>
            );
          })}
        </section>

        <section aria-label="文件夹" className="space-y-0.5">
          <div className="flex items-center justify-between px-2 pb-1">
            <h3 className="text-[10px] font-semibold tracking-[0.08em] text-[var(--bn-dim)]">
              文件夹
            </h3>
            <button
              type="button"
              onClick={() => beginCreateFolder(null)}
              aria-label="新建根文件夹"
              title="新建文件夹"
              className="inline-flex size-5 cursor-pointer items-center justify-center rounded-[5px] text-[var(--bn-dim)] outline-none transition-colors duration-150 hover:bg-[var(--bn-box)] hover:text-[var(--bn-ink)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
            >
              <FolderPlus className="size-3.5" aria-hidden="true" />
            </button>
          </div>

          {creatingParentId !== undefined && (
            <form
              className="mb-1 flex items-center gap-1 px-1"
              onSubmit={(event) => {
                event.preventDefault();
                void submitCreateFolder();
              }}
            >
              <input
                value={newFolderName}
                onChange={(event) => setNewFolderName(event.target.value)}
                placeholder={creatingParentId ? "子文件夹名称" : "文件夹名称"}
                aria-label="新文件夹名称"
                className="h-6 min-w-0 flex-1 rounded-[5px] border border-[var(--bn-line)] bg-[var(--bn-bg)] px-1.5 text-[11px] text-[var(--bn-ink)] outline-none focus:border-[var(--bn-accent)]"
              />
              <button
                type="submit"
                disabled={!newFolderName.trim() || busy}
                className="h-6 shrink-0 cursor-pointer rounded-[5px] bg-[var(--bn-cta-bg)] px-1.5 text-[10px] font-semibold text-[var(--bn-cta-ink)] disabled:opacity-45"
              >
                创建
              </button>
              <button
                type="button"
                onClick={() => setCreatingParentId(undefined)}
                aria-label="取消新建文件夹"
                className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-[var(--bn-dim)] hover:text-[var(--bn-ink)]"
              >
                <span aria-hidden="true">×</span>
              </button>
            </form>
          )}

          {folderRows.length === 0 ? (
            <p className="px-2 py-1 text-[10.5px] text-[var(--bn-dim)]">
              点 + 新建第一个文件夹，可嵌套子文件夹
            </p>
          ) : (
            folderRows.map(({ board, depth, hasChildren, expanded }) => {
              const active = sameSelection(selection, { kind: "folder", slug: board.slug });
              const renaming = renamingSlug === board.slug;
              return (
                <div key={board.slug}>
                  <div
                    className="group relative flex items-center gap-0.5"
                    style={{ paddingLeft: depth * 12 }}
                  >
                    {hasChildren ? (
                      <button
                        type="button"
                        onClick={() => onToggleFolderExpanded(board.slug)}
                        aria-label={`${expanded ? "收起" : "展开"}子文件夹 ${board.name}`}
                        aria-expanded={expanded}
                        className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-[var(--bn-dim)] outline-none hover:bg-[var(--bn-box)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
                      >
                        {expanded ? (
                          <ChevronDown className="size-3" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="size-3" aria-hidden="true" />
                        )}
                      </button>
                    ) : (
                      <span className="size-5 shrink-0" aria-hidden="true" />
                    )}

                    {renaming ? (
                      <form
                        className="flex min-w-0 flex-1 items-center gap-1"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void submitRenameFolder();
                        }}
                      >
                        <input
                          value={renameDraft}
                          onChange={(event) => setRenameDraft(event.target.value)}
                          aria-label="重命名文件夹"
                          className="h-6 min-w-0 flex-1 rounded-[5px] border border-[var(--bn-line)] bg-[var(--bn-bg)] px-1.5 text-[11px] text-[var(--bn-ink)] outline-none focus:border-[var(--bn-accent)]"
                        />
                        <button
                          type="submit"
                          disabled={!renameDraft.trim() || busy}
                          className="h-6 shrink-0 cursor-pointer rounded-[5px] bg-[var(--bn-cta-bg)] px-1.5 text-[10px] font-semibold text-[var(--bn-cta-ink)] disabled:opacity-45"
                        >
                          保存
                        </button>
                        <button
                          type="button"
                          onClick={() => setRenamingSlug(null)}
                          aria-label="取消重命名"
                          className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-[var(--bn-dim)]"
                        >
                          <span aria-hidden="true">×</span>
                        </button>
                      </form>
                    ) : (
                      <>
                        <RowButton
                          active={active}
                          testId={`vault-folder-${board.slug}`}
                          title={board.isDemo ? `${board.name} · 示范` : board.name}
                          onClick={() => onSelect({ kind: "folder", slug: board.slug })}
                        >
                          {active ? (
                            <FolderOpen className="size-3.5 shrink-0" aria-hidden="true" />
                          ) : (
                            <Folder className="size-3.5 shrink-0" aria-hidden="true" />
                          )}
                          <span className="min-w-0 flex-1 truncate">
                            {board.isDemo ? `${board.name} · 示范` : board.name}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--bn-dim)]">
                            {counts.folders[board.slug] ?? 0}
                          </span>
                        </RowButton>
                        <div className="pointer-events-none absolute right-1 top-1/2 z-10 flex -translate-y-1/2 items-center gap-0.5 rounded-[6px] bg-[var(--bn-bar)] pl-1 opacity-0 shadow-[-8px_0_8px_var(--bn-bar)] transition-opacity duration-150 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
                          <button
                            type="button"
                            onClick={() => beginCreateFolder(board.slug)}
                            aria-label={`新建子文件夹 ${board.name}`}
                            title="新建子文件夹"
                            className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-[var(--bn-dim)] outline-none transition-colors duration-150 hover:bg-[var(--bn-box)] hover:text-[var(--bn-ink)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
                          >
                            <Plus className="size-3" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRenamingSlug(board.slug);
                              setRenameDraft(board.name);
                            }}
                            aria-label={`重命名文件夹 ${board.name}`}
                            title="重命名"
                            className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-[var(--bn-dim)] outline-none transition-colors duration-150 hover:bg-[var(--bn-box)] hover:text-[var(--bn-ink)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
                          >
                            <Pencil className="size-3" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeletingFolder(board)}
                            aria-label={`删除文件夹 ${board.name}`}
                            title="删除文件夹"
                            className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-[var(--bn-dim)] outline-none transition-colors duration-150 hover:text-[var(--bower-host-danger)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
                          >
                            <Trash2 className="size-3" aria-hidden="true" />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </section>

        <section aria-label="标签" className="space-y-1">
          <h3 className="px-2 pb-1 text-[10px] font-semibold tracking-[0.08em] text-[var(--bn-dim)]">
            标签
          </h3>
          {tagTree.length === 0 ? (
            <p className="px-2 py-1 text-[10.5px] text-[var(--bn-dim)]">
              在右侧素材属性里为素材添加标签
            </p>
          ) : (
            tagTree.map((group) => {
              const showTags = !collapsedTagGroups.has(group.name);
              return (
                <div key={group.name} data-vault-tag-group={group.name}>
                  {group.name !== "标签" && (
                    <button
                      type="button"
                      onClick={() => onToggleTagGroup(group.name)}
                      aria-expanded={showTags}
                      className="flex w-full cursor-pointer items-center gap-1 rounded-[6px] px-2 py-1 text-left text-[11px] font-medium text-[var(--bn-dim)] outline-none hover:text-[var(--bn-ink)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
                    >
                      {showTags ? (
                        <ChevronDown className="size-3" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="size-3" aria-hidden="true" />
                      )}
                      <span className="min-w-0 flex-1 truncate">{group.name}</span>
                      <span className="font-mono text-[10px] tabular-nums">{group.count}</span>
                    </button>
                  )}
                  {showTags && (
                    <div className="space-y-0.5">
                      {group.tags.map((tag) => {
                        const active = sameSelection(selection, { kind: "tag", tag: tag.path });
                        return (
                          <div key={tag.path} className="flex items-center">
                            <RowButton
                              active={active}
                              testId={`vault-tag-${tag.path}`}
                              onClick={() => onSelect({ kind: "tag", tag: tag.path })}
                            >
                              <span
                                className="size-1.5 shrink-0 rounded-full bg-current opacity-35"
                                aria-hidden="true"
                              />
                              <span className="min-w-0 flex-1 truncate">
                                {group.name === "标签" ? tag.label : `${group.name}/${tag.label}`}
                              </span>
                              <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--bn-dim)]">
                                {tag.count}
                              </span>
                            </RowButton>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </section>
      </div>

      <ConfirmDialog
        open={deletingFolder !== null}
        onOpenChange={(open) => {
          if (!open) setDeletingFolder(null);
        }}
        title={`确认删除文件夹「${deletingFolder?.name ?? ""}」？`}
        description="文件夹删除后，其中的子文件夹会自动提升到上一级，素材不会被删除。"
        confirmLabel="确认删除"
        cancelLabel="取消"
        tone="danger"
        busy={busy}
        onConfirm={async () => {
          if (!deletingFolder) return;
          setBusy(true);
          try {
            await onDeleteFolder(deletingFolder.slug);
            setDeletingFolder(null);
          } finally {
            setBusy(false);
          }
        }}
      />
    </aside>
  );
}
