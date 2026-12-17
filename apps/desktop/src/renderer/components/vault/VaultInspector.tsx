import type {
  BoardEntity,
  DesignTokensDtcg,
  TasteDetail,
  UpdateInspirationInput,
} from "@bower/shared";
import {
  ChevronRight,
  Copy,
  ExternalLink,
  Folder,
  FolderOpen,
  RotateCcw,
  Send,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import * as React from "react";
import { ConfirmDialog } from "@/components/ui";
import { TasteDnaPanel } from "@/components/vault/TasteDnaPanel";
import type { InspirationViewItem } from "@/lib/host-bridge-adapter";
import { cn, oklchToDisplayHex } from "@/lib/utils";
import {
  addVaultTag,
  removeVaultTag,
  toggleVaultFolderMembership,
  type VaultTastePatch,
} from "@/lib/vault-workspace";

export type VaultInspectorMode = "properties" | "taste";

export interface VaultInspectorProps {
  mode: VaultInspectorMode;
  onModeChange: (mode: VaultInspectorMode) => void;
  selectedItem: InspirationViewItem | null;
  selectedFolder: BoardEntity | null;
  folderItemCount: number;
  boards: readonly BoardEntity[];
  taste: TasteDetail | null;
  tokens: DesignTokensDtcg;
  palette: readonly string[];
  canPersistTaste: boolean;
  getThumbUrl: (sha256: string, size?: 240 | 480 | 960) => string;
  getBlobUrl: (sha256: string) => string;
  onUpdateItem: (input: UpdateInspirationInput) => unknown;
  onTrashItem: (id: string) => unknown;
  onRestoreItem: (id: string) => unknown;
  onSendToStudio: (item: InspirationViewItem) => void;
  onRenameFolder: (slug: string, name: string) => unknown;
  onDeleteFolder: (slug: string) => unknown;
  onSelectPrimary: (colorValue: string) => void;
  onQuickSetAccent?: (item: InspirationViewItem) => void;
  onPatchTaste: (patch: VaultTastePatch) => void;
  onAiTasteProposal: () => void;
  onSyncToLab: () => void;
  onToast: (tone: "success" | "error" | "info", title: string, subtitle?: string) => void;
  onOpenExternal?: (url: string) => unknown;
  onCollapse: () => void;
  writeText?: (text: string) => unknown;
}

function readSafeHttpUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

export function VaultInspector({
  mode,
  onModeChange,
  selectedItem,
  selectedFolder,
  folderItemCount,
  boards,
  taste,
  tokens,
  palette,
  canPersistTaste,
  getThumbUrl,
  getBlobUrl,
  onUpdateItem,
  onTrashItem,
  onRestoreItem,
  onSendToStudio,
  onRenameFolder,
  onDeleteFolder,
  onSelectPrimary,
  onQuickSetAccent,
  onPatchTaste,
  onAiTasteProposal,
  onSyncToLab,
  onToast,
  onOpenExternal,
  onCollapse,
  writeText,
}: VaultInspectorProps) {
  const itemId = selectedItem?.id ?? null;
  const [titleDraft, setTitleDraft] = React.useState("");
  const [notesDraft, setNotesDraft] = React.useState("");
  const [tagDraft, setTagDraft] = React.useState("");
  const [folderNameDraft, setFolderNameDraft] = React.useState("");
  const [confirmDeleteFolderOpen, setConfirmDeleteFolderOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset local drafts only when the selected record changes
  React.useEffect(() => {
    setTitleDraft(selectedItem?.title ?? "");
    setNotesDraft(selectedItem?.notes ?? "");
    setTagDraft("");
  }, [itemId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset folder draft only when selected folder changes
  React.useEffect(() => {
    setFolderNameDraft(selectedFolder?.name ?? "");
  }, [selectedFolder?.slug]);

  const handleCommitTitle = () => {
    if (!selectedItem) return;
    const nextTitle = titleDraft.trim();
    if (!nextTitle || nextTitle === selectedItem.title) {
      setTitleDraft(selectedItem.title);
      return;
    }
    void Promise.resolve(onUpdateItem({ id: selectedItem.id, title: nextTitle })).then(() =>
      onToast("success", "标题已更新", nextTitle),
    );
  };

  const handleCommitNotes = () => {
    if (!selectedItem) return;
    if (notesDraft === (selectedItem.notes ?? "")) return;
    void Promise.resolve(onUpdateItem({ id: selectedItem.id, notes: notesDraft })).then(() =>
      onToast("success", "备注已保存"),
    );
  };

  const handleAddTag = () => {
    if (!selectedItem) return;
    const raw = tagDraft.trim();
    if (!raw) return;
    const next = addVaultTag(selectedItem.tags ?? [], raw);
    if (next.length === (selectedItem.tags ?? []).length) {
      setTagDraft("");
      return;
    }
    setTagDraft("");
    void onUpdateItem({ id: selectedItem.id, tags: next });
  };

  const handleRemoveTag = (tag: string) => {
    if (!selectedItem) return;
    void onUpdateItem({
      id: selectedItem.id,
      tags: removeVaultTag(selectedItem.tags ?? [], tag),
    });
  };

  const handleToggleFolder = (slug: string) => {
    if (!selectedItem) return;
    const exists = (selectedItem.boardSlugs ?? []).includes(slug);
    void onUpdateItem({
      id: selectedItem.id,
      boardSlugs: toggleVaultFolderMembership(selectedItem.boardSlugs ?? [], slug, !exists),
    });
  };

  const handleCopySource = async () => {
    if (!selectedItem) return;
    const source = selectedItem.sourcePageUrl ?? selectedItem.sourceImageUrl ?? "";
    if (!source) return;
    try {
      if (writeText) {
        await writeText(source);
      } else if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(source);
      }
      onToast("success", "已复制来源链接", source);
    } catch (error) {
      onToast("error", "复制链接失败", error instanceof Error ? error.message : String(error));
    }
  };

  const handleOpenSource = async () => {
    if (!selectedItem) return;
    const safeUrl = readSafeHttpUrl(selectedItem.sourcePageUrl ?? selectedItem.sourceImageUrl);
    if (!safeUrl) {
      onToast("error", "来源链接不可用", "仅支持打开 http/https 链接");
      return;
    }
    try {
      await onOpenExternal?.(safeUrl);
    } catch (error) {
      onToast("error", "打开来源链接失败", error instanceof Error ? error.message : String(error));
    }
  };

  const handleRenameFolder = async () => {
    if (!selectedFolder || busy) return;
    const nextName = folderNameDraft.trim();
    if (!nextName || nextName === selectedFolder.name) {
      setFolderNameDraft(selectedFolder.name);
      return;
    }
    setBusy(true);
    try {
      await onRenameFolder(selectedFolder.slug, nextName);
      onToast("success", "文件夹已重命名", nextName);
    } finally {
      setBusy(false);
    }
  };

  const isTrashed = Boolean(selectedItem?.trashedAt);
  const mediaKind = selectedItem?.mediaKind;
  const isVideo =
    mediaKind === "video" ||
    selectedItem?.mimeType === "video/mp4" ||
    selectedItem?.mimeType === "video/webm" ||
    selectedItem?.ext === "mp4" ||
    selectedItem?.ext === "webm";
  const sourceUrl = selectedItem?.sourcePageUrl ?? selectedItem?.sourceImageUrl ?? null;
  const primaryDotHex =
    selectedItem?.paletteHex?.[0] ??
    (selectedItem?.paletteOklch?.[0] ? oklchToDisplayHex(selectedItem.paletteOklch[0]) : "#8E8E93");

  return (
    <aside
      data-vault-inspector=""
      aria-label="暗房属性栏"
      className="flex w-[260px] shrink-0 flex-col border-l border-[var(--bn-line)] bg-[var(--bn-bar)]"
    >
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-[var(--bn-line)] px-2">
        <div
          role="tablist"
          aria-label="右栏面板切换"
          className="flex min-w-0 flex-1 rounded-[8px] border border-[var(--bn-line)] bg-[var(--bn-bg)] p-[3px] shadow-[inset_0_1px_2px_rgba(0,0,0,0.28)]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "properties"}
            data-testid="vault-inspector-tab-properties"
            onClick={() => onModeChange("properties")}
            className={cn(
              "h-6 min-w-0 flex-1 cursor-pointer rounded-[6px] px-2 text-[11px] font-medium outline-none transition-[background-color,color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]",
              mode === "properties"
                ? "bg-[var(--bn-box)] text-[var(--bn-ink)] shadow-[var(--bn-segment-shadow)]"
                : "text-[var(--bn-dim)] hover:text-[var(--bn-ink)]",
            )}
          >
            素材属性
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "taste"}
            data-testid="vault-inspector-tab-taste"
            onClick={() => onModeChange("taste")}
            className={cn(
              "h-6 min-w-0 flex-1 cursor-pointer rounded-[6px] px-2 text-[11px] font-medium outline-none transition-[background-color,color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]",
              mode === "taste"
                ? "bg-[var(--bn-box)] text-[var(--bn-ink)] shadow-[var(--bn-segment-shadow)]"
                : "text-[var(--bn-dim)] hover:text-[var(--bn-ink)]",
            )}
          >
            Taste DNA
          </button>
        </div>
        <button
          type="button"
          onClick={onCollapse}
          aria-label="折叠右栏"
          title="折叠右栏"
          className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[6px] text-[var(--bn-dim)] outline-none transition-colors duration-150 hover:bg-[var(--bn-box)] hover:text-[var(--bn-ink)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
        >
          <ChevronRight className="size-3.5" aria-hidden="true" />
        </button>
      </div>

      {mode === "taste" ? (
        <div className="min-h-0 flex-1">
          <TasteDnaPanel
            taste={taste}
            tokens={tokens}
            palette={palette}
            canPersist={canPersistTaste}
            onSelectPrimary={onSelectPrimary}
            onPatchTaste={onPatchTaste}
            onAiTasteProposal={onAiTasteProposal}
            onSyncToLab={onSyncToLab}
            onToast={onToast}
            writeText={writeText}
          />
        </div>
      ) : (
        <div
          className="bn-scroll-stable min-h-0 flex-1 overflow-y-auto px-3 py-3"
          style={{ scrollbarGutter: "stable" }}
          data-testid="vault-properties-panel"
        >
          {selectedItem ? (
            <div className="space-y-3.5">
              <div className="overflow-hidden rounded-[10px] border border-[var(--bn-line)] bg-[var(--bn-box)]">
                {isVideo ? (
                  <video
                    key={selectedItem.id}
                    data-testid="vault-item-video-preview"
                    src={getBlobUrl(selectedItem.blobSha256) || undefined}
                    poster={getThumbUrl(selectedItem.blobSha256, 480) || undefined}
                    controls
                    muted
                    playsInline
                    preload="metadata"
                    className="max-h-[200px] w-full bg-black object-contain"
                  />
                ) : (
                  <img
                    src={getThumbUrl(selectedItem.blobSha256, 480) || undefined}
                    alt={selectedItem.title}
                    loading="lazy"
                    decoding="async"
                    className="max-h-[200px] w-full object-contain"
                  />
                )}
              </div>

              <div className="flex items-center justify-between gap-2 text-[10.5px] text-[var(--bn-dim)]">
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="size-2 rounded-full border border-[var(--bn-line)] ring-1 ring-black/15"
                    style={{ background: primaryDotHex }}
                    aria-hidden="true"
                  />
                  {selectedItem.mediaKind === "gif"
                    ? "GIF"
                    : isVideo
                      ? "MP4"
                      : (selectedItem.mimeType ?? "image").toUpperCase()}
                </span>
                <span className="font-mono tabular-nums">
                  {selectedItem.width ?? "—"} × {selectedItem.height ?? "—"} ·{" "}
                  {(selectedItem.ext ?? "").toUpperCase()}
                </span>
              </div>

              {onQuickSetAccent && selectedItem.paletteOklch[0] && (
                <button
                  type="button"
                  onClick={() => onQuickSetAccent(selectedItem)}
                  className="inline-flex h-7 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[7px] border border-[var(--bn-line)] bg-[var(--bn-box)] px-2 text-[11px] font-medium text-[var(--bn-ink)] outline-none transition-colors duration-150 hover:border-[var(--bn-accent)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
                >
                  <span
                    className="size-2 rounded-full border border-[var(--bn-line)] ring-1 ring-black/15"
                    style={{ background: primaryDotHex }}
                    aria-hidden="true"
                  />
                  设为暗房主色
                </button>
              )}

              <label className="block space-y-1">
                <span className="text-[10.5px] font-medium text-[var(--bn-dim)]">标题</span>
                <input
                  value={titleDraft}
                  onChange={(event) => setTitleDraft(event.target.value)}
                  onBlur={handleCommitTitle}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      event.currentTarget.blur();
                    }
                  }}
                  aria-label="素材标题"
                  className="h-8 w-full rounded-[7px] border border-[var(--bn-line)] bg-[var(--bn-bg)] px-2 text-[12px] text-[var(--bn-ink)] outline-none focus:border-[var(--bn-accent)]"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[10.5px] font-medium text-[var(--bn-dim)]">备注</span>
                <textarea
                  value={notesDraft}
                  onChange={(event) => setNotesDraft(event.target.value)}
                  onBlur={handleCommitNotes}
                  rows={3}
                  aria-label="素材备注"
                  placeholder="记录这页打动你的地方…"
                  className="w-full resize-y rounded-[7px] border border-[var(--bn-line)] bg-[var(--bn-bg)] px-2 py-1.5 text-[11.5px] leading-relaxed text-[var(--bn-ink)] outline-none focus:border-[var(--bn-accent)]"
                />
              </label>

              {sourceUrl && (
                <div className="space-y-1">
                  <span className="text-[10.5px] font-medium text-[var(--bn-dim)]">来源链接</span>
                  <p
                    className="truncate rounded-[7px] border border-[var(--bn-line)] bg-[var(--bn-box)] px-2 py-1.5 font-mono text-[10px] text-[var(--bn-dim)]"
                    title={sourceUrl}
                  >
                    {sourceUrl}
                  </p>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleOpenSource()}
                      className="inline-flex h-7 flex-1 cursor-pointer items-center justify-center gap-1 rounded-[7px] border border-[var(--bn-line)] bg-[var(--bn-box)] text-[11px] text-[var(--bn-ink)] outline-none transition-colors duration-150 hover:border-[var(--bn-accent)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
                    >
                      <ExternalLink className="size-3" aria-hidden="true" />
                      打开来源
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopySource()}
                      className="inline-flex h-7 flex-1 cursor-pointer items-center justify-center gap-1 rounded-[7px] border border-[var(--bn-line)] bg-[var(--bn-box)] text-[11px] text-[var(--bn-ink)] outline-none transition-colors duration-150 hover:border-[var(--bn-accent)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
                    >
                      <Copy className="size-3" aria-hidden="true" />
                      复制链接
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <span className="text-[10.5px] font-medium text-[var(--bn-dim)]">所属文件夹</span>
                <div className="flex flex-wrap gap-1.5">
                  {boards.length === 0 && (
                    <span className="text-[10.5px] text-[var(--bn-dim)]">还没有文件夹</span>
                  )}
                  {boards.map((board) => {
                    const active = (selectedItem.boardSlugs ?? []).includes(board.slug);
                    return (
                      <button
                        key={board.slug}
                        type="button"
                        aria-pressed={active}
                        onClick={() => handleToggleFolder(board.slug)}
                        className={cn(
                          "inline-flex h-6 max-w-full cursor-pointer items-center gap-1 rounded-[6px] border px-1.5 text-[10.5px] outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]",
                          active
                            ? "border-[var(--bn-accent)] bg-[var(--bn-box)] text-[var(--bn-ink)]"
                            : "border-[var(--bn-line)] bg-transparent text-[var(--bn-dim)] hover:text-[var(--bn-ink)]",
                        )}
                      >
                        {active ? (
                          <FolderOpen className="size-3 shrink-0" aria-hidden="true" />
                        ) : (
                          <Folder className="size-3 shrink-0" aria-hidden="true" />
                        )}
                        <span className="truncate">{board.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-[10.5px] font-medium text-[var(--bn-dim)]">标签</span>
                <div className="flex flex-wrap gap-1.5">
                  {(selectedItem.tags ?? []).map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex h-6 max-w-full items-center gap-1 rounded-[6px] border border-[var(--bn-line)] bg-[var(--bn-box)] px-1.5 text-[10.5px] text-[var(--bn-ink)]"
                    >
                      <Tag className="size-2.5 shrink-0" aria-hidden="true" />
                      <span className="max-w-[130px] truncate">{tag}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveTag(tag)}
                        aria-label={`移除标签 ${tag}`}
                        className="inline-flex size-4 cursor-pointer items-center justify-center rounded-[4px] text-[var(--bn-dim)] hover:text-[var(--bn-ink)]"
                      >
                        <X className="size-2.5" aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                  {(selectedItem.tags ?? []).length === 0 && (
                    <span className="text-[10.5px] text-[var(--bn-dim)]">暂无标签</span>
                  )}
                </div>
                <form
                  className="flex items-center gap-1"
                  onSubmit={(event) => {
                    event.preventDefault();
                    handleAddTag();
                  }}
                >
                  <input
                    value={tagDraft}
                    onChange={(event) => setTagDraft(event.target.value)}
                    placeholder="添加标签，如 分组/标签"
                    aria-label="添加标签"
                    className="h-7 min-w-0 flex-1 rounded-[6px] border border-[var(--bn-line)] bg-[var(--bn-bg)] px-2 text-[11px] text-[var(--bn-ink)] outline-none focus:border-[var(--bn-accent)]"
                  />
                  <button
                    type="submit"
                    disabled={!tagDraft.trim()}
                    className="h-7 shrink-0 cursor-pointer rounded-[6px] border border-[var(--bn-line)] bg-[var(--bn-box)] px-2 text-[10.5px] text-[var(--bn-ink)] disabled:opacity-45"
                  >
                    添加
                  </button>
                </form>
              </div>

              <button
                type="button"
                data-testid="vault-send-to-studio"
                onClick={() => onSendToStudio(selectedItem)}
                className="bn-cta inline-flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[9px] px-3 text-[12px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bn-bar)]"
              >
                <Send className="size-3.5" aria-hidden="true" />
                <span>送入组件工坊 50/50 复刻</span>
              </button>

              {isTrashed ? (
                <button
                  type="button"
                  onClick={() => void onRestoreItem(selectedItem.id)}
                  className="inline-flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[8px] border border-[var(--bn-line)] bg-[var(--bn-box)] px-2.5 text-[11.5px] font-medium text-[var(--bn-ink)] outline-none transition-colors duration-150 hover:border-[var(--bn-accent)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
                >
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  <span>还原素材</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void onTrashItem(selectedItem.id)}
                  className="inline-flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[8px] border border-[var(--bn-line)] bg-transparent px-2.5 text-[11.5px] font-medium text-[var(--bower-host-danger)] outline-none transition-colors duration-150 hover:bg-[var(--bower-host-danger-soft)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  <span>移入回收站</span>
                </button>
              )}
            </div>
          ) : selectedFolder ? (
            <div className="space-y-3.5" data-testid="vault-folder-properties">
              <div className="flex items-center gap-2">
                <span className="flex size-8 items-center justify-center rounded-[8px] bg-[var(--bn-box)] text-[var(--bn-accent)]">
                  <FolderOpen className="size-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="truncate text-[12.5px] font-semibold text-[var(--bn-ink)]">
                    {selectedFolder.name}
                  </p>
                  <p className="text-[10.5px] text-[var(--bn-dim)]">
                    {folderItemCount} 项素材
                    {selectedFolder.parentId ? ` · 上级 ${selectedFolder.parentId}` : " · 根文件夹"}
                  </p>
                </div>
              </div>

              <label className="block space-y-1">
                <span className="text-[10.5px] font-medium text-[var(--bn-dim)]">文件夹名称</span>
                <div className="flex items-center gap-1.5">
                  <input
                    value={folderNameDraft}
                    onChange={(event) => setFolderNameDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void handleRenameFolder();
                      }
                    }}
                    aria-label="文件夹名称"
                    className="h-8 min-w-0 flex-1 rounded-[7px] border border-[var(--bn-line)] bg-[var(--bn-bg)] px-2 text-[12px] text-[var(--bn-ink)] outline-none focus:border-[var(--bn-accent)]"
                  />
                  <button
                    type="button"
                    disabled={busy || !folderNameDraft.trim()}
                    onClick={() => void handleRenameFolder()}
                    className="h-8 shrink-0 cursor-pointer rounded-[7px] border border-[var(--bn-line)] bg-[var(--bn-box)] px-2.5 text-[11px] font-medium text-[var(--bn-ink)] disabled:opacity-45"
                  >
                    保存
                  </button>
                </div>
              </label>

              <p className="rounded-[8px] border border-[var(--bn-line)] bg-[var(--bn-box)] px-2.5 py-2 text-[10.5px] leading-relaxed text-[var(--bn-dim)]">
                删除文件夹时，其中的子文件夹会自动提升到上一级，素材本身保持安全不会被删除。
              </p>

              <button
                type="button"
                onClick={() => setConfirmDeleteFolderOpen(true)}
                className="inline-flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[8px] border border-[var(--bn-line)] bg-transparent px-2.5 text-[11.5px] font-medium text-[var(--bower-host-danger)] outline-none transition-colors duration-150 hover:bg-[var(--bower-host-danger-soft)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                <span>删除文件夹</span>
              </button>
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
              <p className="text-[12px] font-medium text-[var(--bn-ink)]">选中一张素材或文件夹</p>
              <p className="text-[11px] leading-relaxed text-[var(--bn-dim)]">
                在这里查看像素尺寸、标签、所属文件夹与来源；也可以随时切到 Taste DNA 复制 8
                维设计规范。
              </p>
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirmDeleteFolderOpen}
        onOpenChange={setConfirmDeleteFolderOpen}
        title={`确认删除文件夹「${selectedFolder?.name ?? ""}」？`}
        description="子文件夹会自动提升到上一级，素材不会被删除。"
        confirmLabel="确认删除"
        cancelLabel="取消"
        tone="danger"
        busy={busy}
        onConfirm={async () => {
          if (!selectedFolder) return;
          setBusy(true);
          try {
            await onDeleteFolder(selectedFolder.slug);
            setConfirmDeleteFolderOpen(false);
          } finally {
            setBusy(false);
          }
        }}
      />
    </aside>
  );
}
