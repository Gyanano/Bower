import type {
  AiJobRecord,
  BoardEntity,
  DimensionTag,
  InspirationMeta,
  UpdateInspirationInput,
} from "@bower/shared";
import { ExternalLink, Eye, Plus, Sparkles, Trash2, X } from "lucide-react";
import * as React from "react";
import { AiStatusRing } from "@/components/kokonutui/ai-status-ring";
import { openQuickLookExternalUrl } from "@/components/smoothui/quick-look-modal";
import { SmoothSwitch } from "@/components/smoothui/smooth-switch";
import { DIMENSION_ITEMS, isDemoBoard } from "@/lib/capture-routing";
import { cn, formatFileSize, formatShortDate, oklchToDisplayHex } from "@/lib/utils";

export interface InspirationInspectorDrawerProps {
  item: InspirationMeta | null;
  boards: readonly BoardEntity[];
  activeJob: AiJobRecord | null;
  getThumbUrl: (sha256: string) => string;
  onClose: () => void;
  onOpenQuickLook: (item: InspirationMeta) => void;
  onUpdate: (input: UpdateInspirationInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onSelectColorFilter: (targetOklch: string, label: string) => void;
  onTriggerImageAnalysis: (item: InspirationMeta) => Promise<void>;
  onExternalError: (message: string) => void;
}

export function InspirationInspectorDrawer({
  item,
  boards,
  activeJob,
  getThumbUrl,
  onClose,
  onOpenQuickLook,
  onUpdate,
  onDelete,
  onSelectColorFilter,
  onTriggerImageAnalysis,
  onExternalError,
}: InspirationInspectorDrawerProps) {
  const [titleDraft, setTitleDraft] = React.useState("");
  const [notesDraft, setNotesDraft] = React.useState("");
  const [tagDraft, setTagDraft] = React.useState("");
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (!item) return;
    setTitleDraft(item.title);
    setNotesDraft(item.notes);
    setTagDraft("");
  }, [item]);

  if (!item) {
    return null;
  }

  const customBoards = boards.filter((b) => !isDemoBoard(b));
  const currentDimensions = item.dimensions ?? [];

  const commitMetaFields = async () => {
    const cleanTitle = titleDraft.trim();
    if (!cleanTitle) {
      setTitleDraft(item.title);
      return;
    }
    if (cleanTitle === item.title && notesDraft === item.notes) {
      return;
    }
    setSaving(true);
    try {
      await onUpdate({
        id: item.id,
        title: cleanTitle,
        notes: notesDraft,
      });
    } finally {
      setSaving(false);
    }
  };

  const toggleDimension = async (dim: DimensionTag) => {
    const exists = currentDimensions.includes(dim);
    const next = exists ? currentDimensions.filter((d) => d !== dim) : [...currentDimensions, dim];
    await onUpdate({ id: item.id, dimensions: next });
  };

  const toggleBoard = async (slug: string) => {
    if (item.isDemo) return;
    const exists = item.boardSlugs.includes(slug);
    const next = exists ? item.boardSlugs.filter((s) => s !== slug) : [...item.boardSlugs, slug];
    await onUpdate({ id: item.id, boardSlugs: next });
  };

  const handleAddTag = async () => {
    const clean = tagDraft.trim().replace(/^#+/, "");
    if (!clean) return;
    if (!item.tags.includes(clean)) {
      await onUpdate({ id: item.id, tags: [...item.tags, clean] });
    }
    setTagDraft("");
  };

  const handleRemoveTag = async (tag: string) => {
    await onUpdate({
      id: item.id,
      tags: item.tags.filter((t) => t !== tag),
    });
  };

  const aiRingStatus =
    activeJob?.status === "queued" || activeJob?.status === "running"
      ? "processing"
      : activeJob?.status === "failed"
        ? "failed"
        : item.aiAnalysis
          ? "completed"
          : "idle";

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-label="灵感详情抽屉"
      className="fixed inset-y-0 right-0 z-40 flex w-full max-w-md flex-col border-l border-border bg-card shadow-2xl"
    >
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-[14px] font-semibold">灵感详情</h2>
            {item.isDemo && (
              <span className="rounded-full border border-primary/25 bg-primary/10 px-2 py-0.2 text-[10px] font-medium text-primary">
                示范资产
              </span>
            )}
          </div>
          <p className="font-mono text-[11px] text-muted-foreground">
            {item.width && item.height ? `${item.width}×${item.height} · ` : ""}
            {formatFileSize(item.sizeBytes)} · {formatShortDate(item.createdAt)}
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onOpenQuickLook(item)}
            aria-label="打开全屏预览"
            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1 text-[11.5px] font-medium hover:bg-muted"
          >
            <Eye className="size-3.5" />
            <span>大图</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭详情抽屉"
            className="flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto p-4">
        {/* Thumbnail Preview */}
        <button
          type="button"
          onClick={() => onOpenQuickLook(item)}
          className="group relative block aspect-[3/2] w-full cursor-pointer overflow-hidden rounded-xl border border-border bg-muted/60"
        >
          <img
            src={getThumbUrl(item.blobSha256)}
            alt={item.title}
            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
          />
        </button>

        {/* Inline Title & Notes */}
        <div className="space-y-2.5">
          <div>
            <label className="text-[11px] font-semibold text-muted-foreground">
              标题
              <input
                type="text"
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => void commitMetaFields()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void commitMetaFields();
                  }
                }}
                className="smooth-well mt-1 w-full rounded-lg px-2.5 py-1.5 text-[13px] font-medium text-foreground outline-none focus:border-ring"
              />
            </label>
          </div>

          <div>
            <label className="text-[11px] font-semibold text-muted-foreground">
              设计笔记（纳入 FTS5 检索）
              <textarea
                rows={3}
                value={notesDraft}
                onChange={(e) => setNotesDraft(e.target.value)}
                onBlur={() => void commitMetaFields()}
                placeholder="记录这张参考图的构图、材质、交互亮点…"
                className="smooth-well mt-1 w-full resize-none rounded-lg px-2.5 py-1.5 text-[12.5px] leading-relaxed text-foreground outline-none focus:border-ring"
              />
            </label>
          </div>
          {saving && <p className="text-[11px] text-muted-foreground">正在保存…</p>}
        </div>

        {/* Source URL (Controlled button, zero target="_blank") */}
        {item.sourcePageUrl && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface px-3 py-2">
            <span className="truncate font-mono text-[11px] text-muted-foreground">
              {item.sourcePageUrl}
            </span>
            <button
              type="button"
              onClick={() => {
                if (item.sourcePageUrl) {
                  void openQuickLookExternalUrl(item.sourcePageUrl, {
                    onError: onExternalError,
                  });
                }
              }}
              aria-label="在浏览器打开来源网址"
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-border bg-card px-2 py-1 text-[11px] font-medium hover:bg-muted"
            >
              <ExternalLink className="size-3" />
              <span>打开来源</span>
            </button>
          </div>
        )}

        {/* OKLCH Swatches */}
        {item.paletteOklch.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold text-muted-foreground">
              提取色板（点击按相似色筛选）
            </div>
            <div className="flex flex-wrap gap-1.5">
              {item.paletteOklch.map((oklch) => {
                const hex = oklchToDisplayHex(oklch);
                return (
                  <button
                    key={oklch}
                    type="button"
                    onClick={() => onSelectColorFilter(oklch, hex.toUpperCase())}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-1 font-mono text-[11px] hover:border-primary/45"
                  >
                    <span
                      className="size-3 rounded-full border border-black/15"
                      style={{ backgroundColor: hex }}
                    />
                    <span>{hex.toUpperCase()}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Dimensions */}
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold text-muted-foreground">关注维度</div>
          <div className="flex flex-wrap gap-1.5">
            {DIMENSION_ITEMS.map((dim) => {
              const selected = currentDimensions.includes(dim.id);
              return (
                <button
                  key={dim.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => void toggleDimension(dim.id)}
                  className={cn(
                    "cursor-pointer rounded-full border px-3 py-1 text-[11.5px] font-medium transition-colors",
                    selected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-surface text-muted-foreground hover:text-foreground",
                  )}
                >
                  {dim.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Boards membership */}
        {!item.isDemo && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold text-muted-foreground">所属 Board</div>
            {customBoards.length === 0 ? (
              <p className="text-[11.5px] text-muted-foreground">
                暂无自定义 Board，当前位于 Inbox。
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {customBoards.map((board) => {
                  const selected = item.boardSlugs.includes(board.slug);
                  return (
                    <button
                      key={board.slug}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => void toggleBoard(board.slug)}
                      className={cn(
                        "cursor-pointer rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                        selected
                          ? "border-primary/45 bg-primary/12 text-primary"
                          : "border-border bg-surface text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {board.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Tags */}
        <div className="space-y-2">
          <div className="text-[11px] font-semibold text-muted-foreground">标签</div>
          <div className="flex flex-wrap gap-1.5">
            {item.tags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2.5 py-0.5 text-[11.5px]"
              >
                <span>#{tag}</span>
                <button
                  type="button"
                  onClick={() => void handleRemoveTag(tag)}
                  aria-label={`移除标签 ${tag}`}
                  className="cursor-pointer text-muted-foreground hover:text-destructive"
                >
                  <X className="size-3" />
                </button>
              </span>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={tagDraft}
              onChange={(e) => setTagDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleAddTag();
                }
              }}
              placeholder="新增标签后按回车…"
              aria-label="新增标签"
              className="smooth-well h-8 min-w-0 flex-1 rounded-lg px-2.5 text-[12px] outline-none"
            />
            <button
              type="button"
              onClick={() => void handleAddTag()}
              className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-border bg-surface px-2.5 text-[11.5px] font-medium hover:bg-muted"
            >
              <Plus className="size-3.5" />
              <span>添加</span>
            </button>
          </div>
        </div>

        {/* Taste Exclusion Switch */}
        <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-surface p-3">
          <div className="min-w-0">
            <div className="text-[12.5px] font-semibold">Taste 降噪开关（忽略此图色彩）</div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              开启后，此图仍保留在灵感库，但不再参与 Taste 主色与背景推演。
            </p>
          </div>
          <SmoothSwitch
            checked={Boolean(item.excludedFromTaste)}
            onCheckedChange={(checked) =>
              void onUpdate({ id: item.id, excludedFromTaste: checked })
            }
            ariaLabel="Taste 降噪开关"
          />
        </div>

        {/* On-Demand Single Image AI Analysis */}
        <div className="space-y-3 rounded-xl border border-border bg-surface p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-[12.5px] font-semibold">单图视觉解析</div>
              <p className="text-[11px] text-muted-foreground">
                按需提取构图摘要、推荐标签与关注维度
              </p>
            </div>
            <button
              type="button"
              disabled={Boolean(item.isDemo) || aiRingStatus === "processing"}
              onClick={() => void onTriggerImageAnalysis(item)}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11.5px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-45",
                item.isDemo
                  ? "border border-border bg-card text-muted-foreground"
                  : "smooth-button-primary",
              )}
            >
              <Sparkles className="size-3.5" />
              <span>{item.aiAnalysis ? "重新解析" : "单图视觉解析"}</span>
            </button>
          </div>

          {item.isDemo ? (
            <p className="rounded-lg border border-border bg-card px-2.5 py-2 text-[11.5px] text-muted-foreground">
              演练板示范资产为离线只读示例，请导入个人截图后体验 AI 视觉解析。
            </p>
          ) : (
            <AiStatusRing
              status={aiRingStatus}
              size="sm"
              label={
                aiRingStatus === "processing"
                  ? "正在进行视觉解析…"
                  : item.aiAnalysis
                    ? `${item.aiAnalysis.provider} · ${item.aiAnalysis.model}`
                    : activeJob?.errorMessage
                      ? activeJob.errorMessage
                      : "等待按需触发"
              }
              sublabel={item.aiAnalysis?.summary}
              tags={item.aiAnalysis?.suggestedTags ?? []}
            />
          )}
        </div>
      </div>

      {/* Footer Delete */}
      <div className="flex items-center justify-between border-t border-border px-4 py-3">
        <span className="font-mono text-[10.5px] text-muted-foreground">ID: {item.id}</span>
        <button
          type="button"
          onClick={() => void onDelete(item.id)}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-1.5 text-[12px] font-medium text-destructive transition-colors hover:bg-destructive/15"
        >
          <Trash2 className="size-3.5" />
          <span>删除灵感</span>
        </button>
      </div>
    </div>
  );
}
