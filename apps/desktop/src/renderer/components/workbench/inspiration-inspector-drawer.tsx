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
import { Button, ConfirmDialog, Drawer, Input, Pill, Switch, Textarea } from "@/components/ui";
import { DIMENSION_ITEMS, isDemoBoard } from "@/lib/capture-routing";
import {
  getOrComputePaletteHex,
  getThumbUrl as resolveBridgeThumbUrl,
} from "@/lib/host-bridge-adapter";
import { formatFileSize, formatShortDate } from "@/lib/utils";

export interface InspirationInspectorDrawerProps {
  item: InspirationMeta | null;
  boards: readonly BoardEntity[];
  activeJob: AiJobRecord | null;
  getThumbUrl: (sha256: string, size?: 96 | 240 | 480 | 960) => string;
  onClose: () => void;
  onOpenQuickLook: (item: InspirationMeta) => void;
  onUpdate: (input: UpdateInspirationInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onPickAccentColor?: (colorValue: string) => void;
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
  onPickAccentColor,
  onSelectColorFilter,
  onTriggerImageAnalysis,
  onExternalError,
}: InspirationInspectorDrawerProps) {
  const [titleDraft, setTitleDraft] = React.useState("");
  const [notesDraft, setNotesDraft] = React.useState("");
  const [tagDraft, setTagDraft] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const [fallback480, setFallback480] = React.useState(false);
  const lastItemIdRef = React.useRef<string | null>(null);
  const titleDirtyRef = React.useRef(false);
  const notesDirtyRef = React.useRef(false);

  React.useEffect(() => {
    if (!item) {
      lastItemIdRef.current = null;
      titleDirtyRef.current = false;
      notesDirtyRef.current = false;
      return;
    }
    if (lastItemIdRef.current !== item.id) {
      lastItemIdRef.current = item.id;
      titleDirtyRef.current = false;
      notesDirtyRef.current = false;
      setTitleDraft(item.title);
      setNotesDraft(item.notes);
      setTagDraft("");
      setFallback480(false);
      setConfirmDeleteOpen(false);
      return;
    }
    if (!titleDirtyRef.current) {
      setTitleDraft(item.title);
    }
    if (!notesDirtyRef.current) {
      setNotesDraft(item.notes);
    }
  }, [item]);

  const customBoards = React.useMemo(() => boards.filter((b) => !isDemoBoard(b)), [boards]);
  const paletteHexes = React.useMemo(
    () => (item ? getOrComputePaletteHex(item.paletteOklch) : []),
    [item],
  );

  if (!item) {
    return null;
  }

  const currentDimensions = item.dimensions ?? [];
  const bridgeMediaShim = { media: { getThumbUrl, getBlobUrl: () => "" } };
  const preview960 = resolveBridgeThumbUrl(bridgeMediaShim, item.blobSha256, 960);
  const preview480 = resolveBridgeThumbUrl(bridgeMediaShim, item.blobSha256, 480);

  const commitMetaFields = async () => {
    const cleanTitle = titleDraft.trim();
    if (!cleanTitle) {
      titleDirtyRef.current = false;
      setTitleDraft(item.title);
      return;
    }
    if (cleanTitle === item.title && notesDraft === item.notes) {
      titleDirtyRef.current = false;
      notesDirtyRef.current = false;
      return;
    }
    setSaving(true);
    try {
      await onUpdate({
        id: item.id,
        title: cleanTitle,
        notes: notesDraft,
      });
      titleDirtyRef.current = false;
      notesDirtyRef.current = false;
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

  const primaryColor = item.paletteOklch[0];

  return (
    <>
      <Drawer
        open={Boolean(item)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) onClose();
        }}
        title="灵感详情"
        ariaLabel="灵感详情抽屉"
        size="sm"
        headerBadge={
          item.isDemo ? (
            <span className="shrink-0 rounded-[5px] bg-[var(--bower-host-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--bower-host-accent-soft-ink)]">
              新手示范
            </span>
          ) : undefined
        }
        description={
          <span className="font-mono tabular-nums">
            {item.width && item.height ? `${item.width}×${item.height} · ` : ""}
            {formatFileSize(item.sizeBytes)} · {formatShortDate(item.createdAt)}
          </span>
        }
        headerActions={
          <Button
            variant="soft"
            size="xs"
            onClick={() => onOpenQuickLook(item)}
            aria-label="查看大图"
          >
            <Eye className="size-3.5" />
            <span>查看大图</span>
          </Button>
        }
        footer={
          <>
            <Button
              variant="primary"
              size="sm"
              className="flex-1"
              disabled={!primaryColor}
              disabledReason={!primaryColor ? "此图片未提取到主色" : undefined}
              onClick={() => {
                if (primaryColor && onPickAccentColor) {
                  onPickAccentColor(primaryColor);
                  onClose();
                } else if (primaryColor) {
                  onSelectColorFilter(primaryColor, paletteHexes[0] ?? primaryColor);
                }
              }}
            >
              取主色到我的风格
            </Button>
            <Button variant="dangerSoft" size="sm" onClick={() => setConfirmDeleteOpen(true)}>
              <Trash2 className="size-3.5" />
              <span>移除</span>
            </Button>
          </>
        }
      >
        <div className="space-y-5">
          {/* 4:3 object-contain Preview Well */}
          <div className="relative flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded-[9px] border border-[var(--bower-host-anti-bleed)] bg-[var(--bower-host-well)] p-3">
            <button
              type="button"
              onClick={() => onOpenQuickLook(item)}
              aria-label={`预览 ${item.title || "未命名灵感"}`}
              className="flex h-full w-full cursor-pointer items-center justify-center outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
            >
              <img
                src={fallback480 ? preview480 : preview960 || preview480}
                alt={item.title || "未命名灵感"}
                loading="lazy"
                decoding="async"
                onError={() => {
                  if (!fallback480 && preview480 && preview480 !== preview960) {
                    setFallback480(true);
                  }
                }}
                className="max-h-full max-w-full w-auto h-auto rounded-[5px] border border-[var(--bower-host-anti-bleed)] object-contain"
              />
            </button>
          </div>

          {/* Title & Notes with reserved fixed-height save status slot (0px jump) */}
          <div className="space-y-2.5">
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="inspector-title"
                  className="text-[12px] font-medium text-[var(--bower-host-ink-2)]"
                >
                  标题
                </label>
                <span className="h-4 text-[11px] text-[var(--bower-host-ink-3)]">
                  {saving ? "正在保存…" : ""}
                </span>
              </div>
              <Input
                id="inspector-title"
                inputSize="sm"
                value={titleDraft}
                onChange={(e) => {
                  titleDirtyRef.current = true;
                  setTitleDraft(e.target.value);
                }}
                onBlur={() => void commitMetaFields()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void commitMetaFields();
                  }
                }}
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="inspector-notes"
                className="text-[12px] font-medium text-[var(--bower-host-ink-2)]"
              >
                设计笔记
              </label>
              <Textarea
                id="inspector-notes"
                rows={3}
                value={notesDraft}
                onChange={(e) => {
                  notesDirtyRef.current = true;
                  setNotesDraft(e.target.value);
                }}
                onBlur={() => void commitMetaFields()}
                placeholder="记录这张参考图的配色、排版或交互亮点…"
                className="resize-none"
              />
            </div>
          </div>

          {/* Controlled Source URL (N4) */}
          {item.sourcePageUrl && (
            <div className="flex items-center justify-between gap-2 rounded-[9px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-3 py-2">
              <span className="truncate font-mono text-[11.5px] text-[var(--bower-host-ink-2)]">
                {item.sourcePageUrl}
              </span>
              <Button
                variant="soft"
                size="xs"
                aria-label="在浏览器打开来源网址"
                onClick={() => {
                  if (item.sourcePageUrl) {
                    void openQuickLookExternalUrl(item.sourcePageUrl, {
                      onError: onExternalError,
                    });
                  }
                }}
              >
                <ExternalLink className="size-3" />
                <span>打开来源</span>
              </Button>
            </div>
          )}

          {/* Extracted Swatches */}
          {item.paletteOklch.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="label-voice">提取色板</span>
                <span className="text-[11.5px] text-[var(--bower-host-ink-3)]">
                  点击色块设为风格主色
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 rounded-[9px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-3 py-2">
                {item.paletteOklch.map((colorVal, idx) => {
                  const hex = paletteHexes[idx] ?? "#8E8E93";
                  return (
                    <button
                      key={colorVal}
                      type="button"
                      onClick={() => {
                        if (onPickAccentColor) {
                          onPickAccentColor(colorVal);
                        } else {
                          onSelectColorFilter(colorVal, hex.toUpperCase());
                        }
                      }}
                      title={`点击将 ${hex.toUpperCase()} 设为风格主色`}
                      className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[6px] border border-[var(--bower-host-border)] bg-[var(--bower-host-well)] px-2 font-mono text-[11px] text-[var(--bower-host-ink)] transition-colors duration-150 hover:border-[var(--bower-host-accent)]"
                    >
                      <span
                        className="size-3 rounded-full border border-[var(--bower-host-anti-bleed)]"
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
          <div className="space-y-2">
            <span className="label-voice block">关注维度</span>
            <div className="flex flex-wrap gap-1.5">
              {DIMENSION_ITEMS.map((dim) => (
                <Pill
                  key={dim.id}
                  selected={currentDimensions.includes(dim.id)}
                  onClick={() => void toggleDimension(dim.id)}
                >
                  {dim.label}
                </Pill>
              ))}
            </div>
          </div>

          {/* Boards membership */}
          {!item.isDemo && (
            <div className="space-y-2">
              <span className="label-voice block">所属画板</span>
              {customBoards.length === 0 ? (
                <p className="text-[12px] text-[var(--bower-host-ink-3)]">
                  暂无自定义画板，当前位于收件箱。
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {customBoards.map((board) => (
                    <Pill
                      key={board.slug}
                      selected={item.boardSlugs.includes(board.slug)}
                      onClick={() => void toggleBoard(board.slug)}
                    >
                      {board.name}
                    </Pill>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Tags */}
          <div className="space-y-2">
            <span className="label-voice block">标签</span>
            {item.tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {item.tags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[6px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-2 text-[11.5px] whitespace-nowrap"
                  >
                    <span>#{tag}</span>
                    <button
                      type="button"
                      onClick={() => void handleRemoveTag(tag)}
                      aria-label={`移除标签 ${tag}`}
                      className="cursor-pointer text-[var(--bower-host-ink-3)] hover:text-[var(--bower-host-danger)]"
                    >
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="flex items-center gap-1.5">
              <Input
                inputSize="sm"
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
                className="flex-1"
              />
              <Button variant="soft" size="sm" onClick={() => void handleAddTag()}>
                <Plus className="size-3.5" />
                <span>添加</span>
              </Button>
            </div>
          </div>

          {/* Exclude from Taste */}
          <div className="flex items-center justify-between gap-3 rounded-[10px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] p-3">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-[var(--bower-host-ink)]">
                不参与个人风格提炼
              </div>
              <p className="mt-0.5 text-[11.5px] text-[var(--bower-host-ink-2)]">
                开启后，此图仍保留在灵感库中，但不再影响你的风格配色与基线。
              </p>
            </div>
            <Switch
              size="sm"
              checked={Boolean(item.excludedFromTaste)}
              onCheckedChange={(checked) =>
                void onUpdate({ id: item.id, excludedFromTaste: checked })
              }
              ariaLabel="不参与个人风格提炼"
            />
          </div>

          {/* Single Image AI Analysis */}
          <div className="space-y-3 rounded-[10px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-[13px] font-medium text-[var(--bower-host-ink)]">
                  单图视觉解析
                </div>
                <p className="text-[11.5px] text-[var(--bower-host-ink-2)]">
                  按需提取设计摘要与推荐维度标签
                </p>
              </div>
              <Button
                variant={item.isDemo ? "soft" : "primary"}
                size="xs"
                disabled={Boolean(item.isDemo) || aiRingStatus === "processing"}
                disabledReason={item.isDemo ? "演练板为离线示例" : undefined}
                onClick={() => void onTriggerImageAnalysis(item)}
              >
                <Sparkles className="size-3.5" />
                <span>{item.aiAnalysis ? "重新解析" : "开始解析"}</span>
              </Button>
            </div>

            {item.isDemo ? (
              <p className="rounded-[7px] bg-[var(--bower-host-well)] px-2.5 py-2 text-[12px] text-[var(--bower-host-ink-2)]">
                演练板为离线示例，收集个人截图后可体验单图视觉解析。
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
      </Drawer>

      <ConfirmDialog
        open={confirmDeleteOpen}
        onOpenChange={setConfirmDeleteOpen}
        title="确认移除这条灵感？"
        description="移除后不可恢复，该作品将从灵感库及关联画板中移除，不再参与风格提炼。"
        confirmLabel="确认移除"
        cancelLabel="取消"
        tone="danger"
        busy={deleting}
        onConfirm={async () => {
          setDeleting(true);
          try {
            await onDelete(item.id);
          } finally {
            setDeleting(false);
          }
        }}
      />
    </>
  );
}
