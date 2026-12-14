import type {
  AiJobRecord,
  BoardEntity,
  DimensionTag,
  InspirationMeta,
  UpdateInspirationInput,
  VaultSessionRef,
} from "@bower/shared";
import { ExternalLink, Eye, Plus, Sparkles, Trash2, X } from "lucide-react";
import * as React from "react";
import { AiStatusRing } from "@/components/kokonutui/ai-status-ring";
import { openQuickLookExternalUrl } from "@/components/smoothui/quick-look-modal";
import { Button, ConfirmDialog, Drawer, Input, Pill, Switch, Textarea } from "@/components/ui";
import { DIMENSION_ITEMS, isDemoBoard } from "@/lib/capture-routing";
import { getHostBridge, hasHostBridge } from "@/lib/host-bridge";
import {
  getOrComputePaletteHex,
  getThumbUrl as resolveBridgeThumbUrl,
} from "@/lib/host-bridge-adapter";
import { formatFileSize, formatShortDate } from "@/lib/utils";

export function formatInspectorSessionKey(session: VaultSessionRef | null | undefined): string {
  if (!session?.vaultInstanceKey) {
    return "no-session";
  }
  return `${session.vaultInstanceKey}:${session.vaultEpoch}`;
}

export function buildDirtyTitlePatch(
  authoritativeItem: InspirationMeta | null,
  titleDraft: string,
  isDirty: boolean,
): UpdateInspirationInput | null {
  if (!authoritativeItem || !isDirty) {
    return null;
  }
  const cleanTitle = titleDraft.trim();
  if (!cleanTitle || cleanTitle === authoritativeItem.title) {
    return null;
  }
  return { id: authoritativeItem.id, title: cleanTitle };
}

export function buildDirtyNotesPatch(
  authoritativeItem: InspirationMeta | null,
  notesDraft: string,
  isDirty: boolean,
): UpdateInspirationInput | null {
  if (!authoritativeItem || !isDirty) {
    return null;
  }
  if (notesDraft === authoritativeItem.notes) {
    return null;
  }
  return { id: authoritativeItem.id, notes: notesDraft };
}

export interface CapturedFieldSaveToken {
  itemId: string;
  sessionKey: string;
  editVersion: number;
}

export function shouldClearDirtyFieldAfterSave(
  current: { itemId: string | null; sessionKey: string; editVersion: number },
  captured: CapturedFieldSaveToken,
): boolean {
  return (
    current.itemId === captured.itemId &&
    current.sessionKey === captured.sessionKey &&
    current.editVersion === captured.editVersion
  );
}

export async function runVersionedFieldCommit<
  TItem extends { id: string; updatedAt: string },
>(params: {
  captured: CapturedFieldSaveToken;
  patch: UpdateInspirationInput;
  fallbackItem: TItem;
  save: (patch: UpdateInspirationInput) => Promise<TItem | undefined>;
  getCurrentState: () => { itemId: string | null; sessionKey: string; editVersion: number };
  onCommittedForSameTarget: (nextItem: TItem) => void;
  onClearDirty: () => void;
}): Promise<{ clearedDirty: boolean; nextItem: TItem }> {
  const updated = await params.save(params.patch);
  const nextItem = updated && updated.id === params.captured.itemId ? updated : params.fallbackItem;
  const current = params.getCurrentState();
  if (
    current.itemId === params.captured.itemId &&
    current.sessionKey === params.captured.sessionKey
  ) {
    params.onCommittedForSameTarget(nextItem);
  }
  const clearedDirty = shouldClearDirtyFieldAfterSave(current, params.captured);
  if (clearedDirty) {
    params.onClearDirty();
  }
  return { clearedDirty, nextItem };
}

export interface InspectorDetailLoader {
  load: (options: {
    itemId: string;
    session: VaultSessionRef | null | undefined;
    fetcher: (id: string) => Promise<InspirationMeta | null>;
  }) => Promise<{ accepted: boolean; sessionKey: string; item: InspirationMeta | null }>;
  invalidate: (itemId?: string | null, session?: VaultSessionRef | null) => void;
}

export function createInspectorDetailLoader(): InspectorDetailLoader {
  let seq = 0;
  let activeItemId: string | null = null;
  let activeSessionKey = formatInspectorSessionKey(null);

  return {
    invalidate(itemId = null, session = null) {
      seq += 1;
      activeItemId = itemId;
      activeSessionKey = formatInspectorSessionKey(session);
    },
    async load({ itemId, session, fetcher }) {
      const requestSeq = ++seq;
      const sessionKey = formatInspectorSessionKey(session);
      activeItemId = itemId;
      activeSessionKey = sessionKey;
      const fetched = await fetcher(itemId);
      const accepted =
        requestSeq === seq && activeItemId === itemId && activeSessionKey === sessionKey;
      return {
        accepted,
        sessionKey,
        item: accepted ? fetched : null,
      };
    },
  };
}

export interface InspirationInspectorDrawerProps {
  item: InspirationMeta | null;
  session?: VaultSessionRef | null;
  boards: readonly BoardEntity[];
  activeJob: AiJobRecord | null;
  getThumbUrl: (sha256: string, size?: 96 | 240 | 480 | 960) => string;
  loadDetail?: (id: string) => Promise<InspirationMeta | null>;
  onClose: () => void;
  onOpenQuickLook: (item: InspirationMeta) => void;
  onUpdate: (input: UpdateInspirationInput) => Promise<InspirationMeta | undefined>;
  onDelete: (id: string) => Promise<void>;
  onPickAccentColor?: (colorValue: string) => void;
  onSelectColorFilter: (targetOklch: string, label: string) => void;
  onTriggerImageAnalysis: (item: InspirationMeta) => Promise<void>;
  onExternalError: (message: string) => void;
  onAiReplicate?: (item: InspirationMeta) => void;
}

export function InspirationInspectorDrawer({
  item,
  session = null,
  boards,
  activeJob,
  getThumbUrl,
  loadDetail,
  onClose,
  onOpenQuickLook,
  onUpdate,
  onDelete,
  onPickAccentColor,
  onSelectColorFilter,
  onTriggerImageAnalysis,
  onExternalError,
  onAiReplicate,
}: InspirationInspectorDrawerProps) {
  const [titleDraft, setTitleDraft] = React.useState("");
  const [notesDraft, setNotesDraft] = React.useState("");
  const [tagDraft, setTagDraft] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const [fallback480, setFallback480] = React.useState(false);
  const [loadedDetail, setLoadedDetail] = React.useState<{
    itemId: string;
    sessionKey: string;
    data: InspirationMeta;
  } | null>(null);
  const [loadingDetail, setLoadingDetail] = React.useState(false);
  const [detailLoadError, setDetailLoadError] = React.useState<string | null>(null);
  const lastTargetKeyRef = React.useRef<string | null>(null);
  const lastLoadedUpdatedAtRef = React.useRef<string | null>(null);
  const detailLoaderRef = React.useRef<InspectorDetailLoader | null>(null);
  if (!detailLoaderRef.current) {
    detailLoaderRef.current = createInspectorDetailLoader();
  }
  const titleDirtyRef = React.useRef(false);
  const notesDirtyRef = React.useRef(false);
  const titleEditVersionRef = React.useRef(0);
  const notesEditVersionRef = React.useRef(0);
  const inFlightSavesRef = React.useRef(0);

  const sessionRef = React.useRef(session);
  sessionRef.current = session;
  const sessionKey = formatInspectorSessionKey(session);
  const itemId = item?.id ?? null;
  const itemUpdatedAt = item?.updatedAt ?? null;
  const activeItemIdRef = React.useRef<string | null>(itemId);
  activeItemIdRef.current = itemId;
  const activeSessionKeyRef = React.useRef<string>(sessionKey);
  activeSessionKeyRef.current = sessionKey;
  const isDetailReady = Boolean(
    item &&
      loadedDetail &&
      loadedDetail.itemId === item.id &&
      loadedDetail.sessionKey === sessionKey,
  );
  const authoritativeItem = isDetailReady && loadedDetail ? loadedDetail.data : null;

  React.useEffect(() => {
    const loader = detailLoaderRef.current;
    if (!itemId) {
      lastTargetKeyRef.current = null;
      lastLoadedUpdatedAtRef.current = null;
      titleDirtyRef.current = false;
      notesDirtyRef.current = false;
      titleEditVersionRef.current = 0;
      notesEditVersionRef.current = 0;
      loader?.invalidate(null, sessionRef.current);
      setLoadedDetail(null);
      setLoadingDetail(false);
      setDetailLoadError(null);
      setTitleDraft("");
      setNotesDraft("");
      return;
    }

    const targetKey = `${sessionKey}:${itemId}`;
    const isTargetSwitch = lastTargetKeyRef.current !== targetKey;
    if (isTargetSwitch) {
      lastTargetKeyRef.current = targetKey;
      lastLoadedUpdatedAtRef.current = null;
      titleDirtyRef.current = false;
      notesDirtyRef.current = false;
      titleEditVersionRef.current = 0;
      notesEditVersionRef.current = 0;
      setTitleDraft("");
      setNotesDraft("");
      setTagDraft("");
      setFallback480(false);
      setConfirmDeleteOpen(false);
      setLoadedDetail(null);
      setDetailLoadError(null);
    } else if (lastLoadedUpdatedAtRef.current === itemUpdatedAt) {
      return;
    }

    const fetcher =
      loadDetail ?? (hasHostBridge() ? (id: string) => getHostBridge().inspirations.get(id) : null);
    if (!fetcher || !loader) {
      setLoadingDetail(false);
      return;
    }

    let cancelled = false;
    if (isTargetSwitch) {
      setLoadingDetail(true);
    }

    void loader
      .load({ itemId, session: sessionRef.current, fetcher })
      .then((res) => {
        if (cancelled || !res.accepted) {
          return;
        }
        if (!res.item) {
          setLoadedDetail(null);
          setDetailLoadError("未能读取完整灵感详情");
          return;
        }
        lastLoadedUpdatedAtRef.current = res.item.updatedAt;
        setDetailLoadError(null);
        setLoadedDetail({ itemId: res.item.id, sessionKey: res.sessionKey, data: res.item });
        if (!titleDirtyRef.current) {
          setTitleDraft(res.item.title);
        }
        if (!notesDirtyRef.current) {
          setNotesDraft(res.item.notes);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDetailLoadError("详情加载失败，请关闭后重试");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingDetail(false);
        }
      });

    return () => {
      cancelled = true;
      loader.invalidate(null, sessionRef.current);
    };
  }, [itemId, itemUpdatedAt, loadDetail, sessionKey]);

  const customBoards = React.useMemo(() => boards.filter((b) => !isDemoBoard(b)), [boards]);
  const displayMeta = authoritativeItem ?? item;
  const paletteHexes = React.useMemo(
    () => (displayMeta ? getOrComputePaletteHex(displayMeta.paletteOklch) : []),
    [displayMeta],
  );

  if (!item || !displayMeta) {
    return null;
  }

  const currentDimensions = displayMeta.dimensions ?? [];
  const bridgeMediaShim = { media: { getThumbUrl, getBlobUrl: () => "" } };
  const preview960 = resolveBridgeThumbUrl(bridgeMediaShim, displayMeta.blobSha256, 960);
  const preview480 = resolveBridgeThumbUrl(bridgeMediaShim, displayMeta.blobSha256, 480);

  const commitTitleField = async () => {
    if (!authoritativeItem || !isDetailReady) {
      return;
    }
    const cleanTitle = titleDraft.trim();
    if (!cleanTitle) {
      titleDirtyRef.current = false;
      setTitleDraft(authoritativeItem.title);
      return;
    }
    const patch = buildDirtyTitlePatch(authoritativeItem, titleDraft, titleDirtyRef.current);
    if (!patch) {
      titleDirtyRef.current = false;
      return;
    }
    const captured: CapturedFieldSaveToken = {
      itemId: authoritativeItem.id,
      sessionKey,
      editVersion: titleEditVersionRef.current,
    };
    inFlightSavesRef.current += 1;
    setSaving(true);
    try {
      await runVersionedFieldCommit({
        captured,
        patch,
        fallbackItem: { ...authoritativeItem, title: cleanTitle },
        save: onUpdate,
        getCurrentState: () => ({
          itemId: activeItemIdRef.current,
          sessionKey: activeSessionKeyRef.current,
          editVersion: titleEditVersionRef.current,
        }),
        onCommittedForSameTarget: (nextItem) => {
          lastLoadedUpdatedAtRef.current = nextItem.updatedAt;
          setLoadedDetail((prev) =>
            prev && prev.itemId === nextItem.id && prev.sessionKey === captured.sessionKey
              ? { ...prev, data: nextItem }
              : prev,
          );
        },
        onClearDirty: () => {
          titleDirtyRef.current = false;
        },
      });
    } finally {
      inFlightSavesRef.current = Math.max(0, inFlightSavesRef.current - 1);
      setSaving(inFlightSavesRef.current > 0);
    }
  };

  const commitNotesField = async () => {
    if (!authoritativeItem || !isDetailReady) {
      return;
    }
    const patch = buildDirtyNotesPatch(authoritativeItem, notesDraft, notesDirtyRef.current);
    if (!patch) {
      notesDirtyRef.current = false;
      return;
    }
    const captured: CapturedFieldSaveToken = {
      itemId: authoritativeItem.id,
      sessionKey,
      editVersion: notesEditVersionRef.current,
    };
    inFlightSavesRef.current += 1;
    setSaving(true);
    try {
      await runVersionedFieldCommit({
        captured,
        patch,
        fallbackItem: { ...authoritativeItem, notes: notesDraft },
        save: onUpdate,
        getCurrentState: () => ({
          itemId: activeItemIdRef.current,
          sessionKey: activeSessionKeyRef.current,
          editVersion: notesEditVersionRef.current,
        }),
        onCommittedForSameTarget: (nextItem) => {
          lastLoadedUpdatedAtRef.current = nextItem.updatedAt;
          setLoadedDetail((prev) =>
            prev && prev.itemId === nextItem.id && prev.sessionKey === captured.sessionKey
              ? { ...prev, data: nextItem }
              : prev,
          );
        },
        onClearDirty: () => {
          notesDirtyRef.current = false;
        },
      });
    } finally {
      inFlightSavesRef.current = Math.max(0, inFlightSavesRef.current - 1);
      setSaving(inFlightSavesRef.current > 0);
    }
  };

  const toggleDimension = async (dim: DimensionTag) => {
    if (!authoritativeItem || !isDetailReady) return;
    const baseDims = authoritativeItem.dimensions ?? [];
    const exists = baseDims.includes(dim);
    const next = exists ? baseDims.filter((d) => d !== dim) : [...baseDims, dim];
    const updated = await onUpdate({ id: authoritativeItem.id, dimensions: next });
    const nextItem =
      updated && updated.id === authoritativeItem.id
        ? updated
        : { ...authoritativeItem, dimensions: next };
    lastLoadedUpdatedAtRef.current = nextItem.updatedAt;
    setLoadedDetail((prev) =>
      prev && prev.itemId === nextItem.id && prev.sessionKey === sessionKey
        ? { ...prev, data: nextItem }
        : prev,
    );
  };

  const toggleBoard = async (slug: string) => {
    if (!authoritativeItem || !isDetailReady || authoritativeItem.isDemo) return;
    const exists = authoritativeItem.boardSlugs.includes(slug);
    const next = exists
      ? authoritativeItem.boardSlugs.filter((s) => s !== slug)
      : [...authoritativeItem.boardSlugs, slug];
    const updated = await onUpdate({ id: authoritativeItem.id, boardSlugs: next });
    const nextItem =
      updated && updated.id === authoritativeItem.id
        ? updated
        : { ...authoritativeItem, boardSlugs: next };
    lastLoadedUpdatedAtRef.current = nextItem.updatedAt;
    setLoadedDetail((prev) =>
      prev && prev.itemId === nextItem.id && prev.sessionKey === sessionKey
        ? { ...prev, data: nextItem }
        : prev,
    );
  };

  const handleAddTag = async () => {
    if (!authoritativeItem || !isDetailReady) return;
    const clean = tagDraft.trim().replace(/^#+/, "");
    if (!clean) return;
    if (!authoritativeItem.tags.includes(clean)) {
      const nextTags = [...authoritativeItem.tags, clean];
      const updated = await onUpdate({ id: authoritativeItem.id, tags: nextTags });
      const nextItem =
        updated && updated.id === authoritativeItem.id
          ? updated
          : { ...authoritativeItem, tags: nextTags };
      lastLoadedUpdatedAtRef.current = nextItem.updatedAt;
      setLoadedDetail((prev) =>
        prev && prev.itemId === nextItem.id && prev.sessionKey === sessionKey
          ? { ...prev, data: nextItem }
          : prev,
      );
    }
    setTagDraft("");
  };

  const handleRemoveTag = async (tag: string) => {
    if (!authoritativeItem || !isDetailReady) return;
    const nextTags = authoritativeItem.tags.filter((t) => t !== tag);
    const updated = await onUpdate({
      id: authoritativeItem.id,
      tags: nextTags,
    });
    const nextItem =
      updated && updated.id === authoritativeItem.id
        ? updated
        : { ...authoritativeItem, tags: nextTags };
    lastLoadedUpdatedAtRef.current = nextItem.updatedAt;
    setLoadedDetail((prev) =>
      prev && prev.itemId === nextItem.id && prev.sessionKey === sessionKey
        ? { ...prev, data: nextItem }
        : prev,
    );
  };

  const handleToggleExcluded = async (checked: boolean) => {
    if (!authoritativeItem || !isDetailReady) return;
    const updated = await onUpdate({ id: authoritativeItem.id, excludedFromTaste: checked });
    const nextItem =
      updated && updated.id === authoritativeItem.id
        ? updated
        : { ...authoritativeItem, excludedFromTaste: checked };
    lastLoadedUpdatedAtRef.current = nextItem.updatedAt;
    setLoadedDetail((prev) =>
      prev && prev.itemId === nextItem.id && prev.sessionKey === sessionKey
        ? { ...prev, data: nextItem }
        : prev,
    );
  };

  const aiRingStatus =
    activeJob?.status === "queued" || activeJob?.status === "running"
      ? "processing"
      : activeJob?.status === "failed"
        ? "failed"
        : authoritativeItem?.aiAnalysis
          ? "completed"
          : "idle";

  const primaryColor = displayMeta.paletteOklch[0];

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
            onClick={() => onOpenQuickLook(displayMeta)}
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
              onClick={() => onOpenQuickLook(displayMeta)}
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
                  {loadingDetail
                    ? "正在读取完整详情…"
                    : detailLoadError
                      ? detailLoadError
                      : saving
                        ? "正在保存…"
                        : ""}
                </span>
              </div>
              <Input
                id="inspector-title"
                inputSize="sm"
                value={isDetailReady ? titleDraft : ""}
                readOnly={!isDetailReady}
                disabled={!isDetailReady}
                placeholder={loadingDetail ? "正在加载完整标题…" : undefined}
                onChange={(e) => {
                  if (!isDetailReady) return;
                  titleEditVersionRef.current += 1;
                  titleDirtyRef.current = true;
                  setTitleDraft(e.target.value);
                }}
                onBlur={() => void commitTitleField()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void commitTitleField();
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
                value={isDetailReady ? notesDraft : ""}
                readOnly={!isDetailReady}
                disabled={!isDetailReady}
                onChange={(e) => {
                  if (!isDetailReady) return;
                  notesEditVersionRef.current += 1;
                  notesDirtyRef.current = true;
                  setNotesDraft(e.target.value);
                }}
                onBlur={() => void commitNotesField()}
                placeholder={
                  loadingDetail ? "正在加载完整设计笔记…" : "记录这张参考图的配色、排版或交互亮点…"
                }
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
                  disabled={!isDetailReady}
                  onClick={() => void toggleDimension(dim.id)}
                >
                  {dim.label}
                </Pill>
              ))}
            </div>
          </div>

          {/* Boards membership */}
          {!displayMeta.isDemo && (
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
                      selected={displayMeta.boardSlugs.includes(board.slug)}
                      disabled={!isDetailReady}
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
            {displayMeta.tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {displayMeta.tags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[6px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-2 text-[11.5px] whitespace-nowrap"
                  >
                    <span>#{tag}</span>
                    <button
                      type="button"
                      disabled={!isDetailReady}
                      onClick={() => void handleRemoveTag(tag)}
                      aria-label={`移除标签 ${tag}`}
                      className="cursor-pointer text-[var(--bower-host-ink-3)] hover:text-[var(--bower-host-danger)] disabled:cursor-not-allowed disabled:opacity-45"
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
                disabled={!isDetailReady}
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
              <Button
                variant="soft"
                size="sm"
                disabled={!isDetailReady}
                onClick={() => void handleAddTag()}
              >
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
              disabled={!isDetailReady}
              checked={Boolean(displayMeta.excludedFromTaste)}
              onCheckedChange={(checked) => void handleToggleExcluded(checked)}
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
                variant={displayMeta.isDemo ? "soft" : "primary"}
                size="xs"
                disabled={
                  !isDetailReady || Boolean(displayMeta.isDemo) || aiRingStatus === "processing"
                }
                disabledReason={displayMeta.isDemo ? "演练板为离线示例" : undefined}
                onClick={() => {
                  if (authoritativeItem) {
                    void onTriggerImageAnalysis(authoritativeItem);
                  }
                }}
              >
                <Sparkles className="size-3.5" />
                <span>{authoritativeItem?.aiAnalysis ? "重新解析" : "开始解析"}</span>
              </Button>
            </div>

            {displayMeta.isDemo ? (
              <p className="rounded-[7px] bg-[var(--bower-host-well)] px-2.5 py-2 text-[12px] text-[var(--bower-host-ink-2)]">
                演练板为离线示例，收集个人截图后可体验单图视觉解析。
              </p>
            ) : (
              <AiStatusRing
                status={aiRingStatus}
                size="sm"
                rainbowActive={
                  aiRingStatus === "processing" &&
                  Boolean(
                    activeJob && (activeJob.status === "queued" || activeJob.status === "running"),
                  )
                }
                label={
                  loadingDetail && !authoritativeItem
                    ? "正在读取完整详情…"
                    : aiRingStatus === "processing"
                      ? "正在进行视觉解析…"
                      : authoritativeItem?.aiAnalysis
                        ? `${authoritativeItem.aiAnalysis.provider} · ${authoritativeItem.aiAnalysis.model}`
                        : activeJob?.errorMessage
                          ? activeJob.errorMessage
                          : "等待按需触发"
                }
                sublabel={authoritativeItem?.aiAnalysis?.summary}
                tags={authoritativeItem?.aiAnalysis?.suggestedTags ?? []}
              />
            )}
          </div>

          {onAiReplicate && (
            <section className="rounded-[10px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] p-3.5">
              <div className="flex items-start gap-2.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-[8px] bg-[var(--bower-host-accent-soft)] text-[var(--bower-host-accent-soft-ink)]">
                  <Sparkles className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <h4 className="text-[13px] font-medium text-[var(--bower-host-ink)]">
                    用这张灵感复刻微交互组件
                  </h4>
                  <p className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--bower-host-ink-2)]">
                    在「我的组件库」中填写一句话说明，生成可预览、可复制、可继续微调的组件。
                  </p>
                </div>
              </div>
              <Button
                variant="primary"
                size="sm"
                className="mt-2.5 w-full"
                disabled={authoritativeItem?.isDemo === true}
                disabledReason={authoritativeItem?.isDemo ? "演练板为离线示例" : undefined}
                onClick={() => {
                  if (authoritativeItem) {
                    onAiReplicate(authoritativeItem);
                  }
                }}
              >
                <Sparkles className="size-3.5" />
                <span>AI 复刻此组件</span>
              </Button>
            </section>
          )}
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
