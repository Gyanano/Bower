import type {
  ComponentDetail,
  ComponentMeta,
  InspirationMeta,
  TasteDetail,
  TasteManifest,
  VaultSessionRef,
} from "@bower/shared";
import { Boxes, Plus, Sparkles } from "lucide-react";
import * as React from "react";
import { CopyPromptButton } from "@/components/smoothui/copy-prompt-button";
import { ComponentStudio } from "@/components/studio/ComponentStudio";
import { buildManualComponentDraftInput } from "@/components/studio/manual-draft";
import { SegmentedControl } from "@/components/ui";
import { LiveSpecimenSuite } from "@/components/workbench/live-specimens";
import type { InspirationViewItem } from "@/lib/host-bridge-adapter";
import { buildTasteExportPayload, deriveTasteTokensCached } from "@/lib/taste-helpers";
import { cn } from "@/lib/utils";

export interface ComponentsGalleryProps {
  tastes: readonly TasteManifest[];
  activeTaste: TasteDetail | null;
  activeTasteSlug: string;
  onSelectTasteSlug: (slug: string) => void;
  components: readonly ComponentMeta[];
  selectedComponentSlug?: string;
  selectedComponent: ComponentDetail | null;
  onSelectComponentSlug: (slug: string) => void;
  onComponentCreated?: (detail: ComponentDetail, originSession?: VaultSessionRef | null) => void;
  onComponentUpdated?: (
    detail: ComponentDetail,
    originSession?: VaultSessionRef | null,
    options?: { listOnly?: boolean },
  ) => void;
  onCreateManualComponent?: (sourceIds?: readonly string[]) => Promise<void> | void;
  onShowStatusToast: (tone: "success" | "error" | "info", title: string, subtitle?: string) => void;
  onOpenAiKeyDrawer?: (reasonHint?: string) => void;
  inspirations?: readonly InspirationViewItem[];
  hostTheme?: "light" | "dark";
  session?: VaultSessionRef | null;
  prefillSourceId?: string | null;
  initialReferenceInspiration?: InspirationMeta | null;
  onOpenPublishDrawer?: (defaultName?: string) => void;
}

export const ComponentsGallery = React.memo(function ComponentsGallery({
  tastes,
  activeTaste,
  activeTasteSlug,
  onSelectTasteSlug,
  components,
  selectedComponentSlug,
  selectedComponent,
  onSelectComponentSlug,
  onComponentCreated,
  onComponentUpdated,
  onCreateManualComponent,
  onShowStatusToast,
  onOpenAiKeyDrawer,
  inspirations = [],
  hostTheme = "dark",
  session = null,
  prefillSourceId = null,
  initialReferenceInspiration = null,
  onOpenPublishDrawer,
}: ComponentsGalleryProps) {
  const [reviewBg, setReviewBg] = React.useState<"light" | "dark">(hostTheme);
  const [creatingDraft, setCreatingDraft] = React.useState(false);
  const sessionRef = React.useRef<VaultSessionRef | null>(session);
  sessionRef.current = session;
  const hostBridge = React.useMemo(
    () => (typeof window !== "undefined" && window.bowerBridge ? window.bowerBridge : null),
    [],
  );

  React.useEffect(() => {
    setReviewBg(hostTheme);
  }, [hostTheme]);

  const fallbackTokens = React.useMemo(() => deriveTasteTokensCached({}).tokens, []);
  const activeTokens = activeTaste?.tokens ?? fallbackTokens;

  const memoizedExportPayload = React.useMemo(
    () => (activeTaste ? buildTasteExportPayload(activeTaste, "agent") : ""),
    [activeTaste],
  );

  const handleCreateManualDraft = React.useCallback(
    async (sourceIds?: readonly string[]) => {
      if (creatingDraft) {
        return;
      }
      setCreatingDraft(true);
      try {
        if (onCreateManualComponent) {
          await onCreateManualComponent(sourceIds);
          return;
        }
        if (typeof hostBridge?.components?.upsert !== "function") {
          onShowStatusToast("error", "创建组件失败", "当前环境暂不可写入组件");
          return;
        }
        let resolvedSession = session;
        if (!resolvedSession && typeof hostBridge.vault?.getStatus === "function") {
          const status = await hostBridge.vault.getStatus();
          if (status.isOpen && status.vaultInstanceKey) {
            resolvedSession = {
              vaultInstanceKey: status.vaultInstanceKey,
              vaultEpoch: status.vaultEpoch,
            };
          }
        }
        if (!resolvedSession) {
          onShowStatusToast("error", "创建组件失败", "本地库尚未就绪");
          return;
        }
        const draftInput = buildManualComponentDraftInput({
          tasteSlug: activeTasteSlug,
          sourceInspirationIds: sourceIds,
          existingSlugs: components.map((comp) => comp.slug),
          session: resolvedSession,
        });
        const detail = await hostBridge.components.upsert(draftInput);
        if (
          sessionRef.current &&
          (sessionRef.current.vaultInstanceKey !== resolvedSession.vaultInstanceKey ||
            sessionRef.current.vaultEpoch !== resolvedSession.vaultEpoch)
        ) {
          return;
        }
        if (onComponentCreated) {
          onComponentCreated(detail, resolvedSession);
        } else {
          onComponentUpdated?.(detail, resolvedSession);
          onSelectComponentSlug(detail.meta.slug);
        }
        onShowStatusToast("success", "已新建手工组件", detail.meta.name);
      } catch (error) {
        onShowStatusToast(
          "error",
          "创建组件失败",
          error instanceof Error ? error.message : String(error),
        );
      } finally {
        setCreatingDraft(false);
      }
    },
    [
      activeTasteSlug,
      components,
      creatingDraft,
      hostBridge,
      onComponentCreated,
      onComponentUpdated,
      onCreateManualComponent,
      onSelectComponentSlug,
      onShowStatusToast,
      session,
    ],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--bower-host-border)] pb-3">
        <div className="flex min-w-0 items-center gap-2">
          <Boxes className="size-4 shrink-0 text-[var(--bower-host-accent)]" />
          <h2 className="text-[14px] font-semibold text-[var(--bower-host-ink)]">已保存的组件</h2>
          <span className="rounded-[5px] bg-[var(--bower-host-recess)] px-2 py-0.5 font-mono text-[11px] tabular-nums text-[var(--bower-host-ink-2)]">
            {components.length} 个组件
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {components.length > 0 && (
            <button
              type="button"
              disabled={creatingDraft}
              onClick={() =>
                void handleCreateManualDraft(prefillSourceId ? [prefillSourceId] : undefined)
              }
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] border border-transparent bg-[var(--bower-host-accent)] px-3 text-[12px] font-medium text-[var(--bower-host-accent-fg)] outline-none transition-colors duration-150 hover:bg-[var(--bower-host-accent-hover)] disabled:pointer-events-none disabled:opacity-45 focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
            >
              <Plus className="size-3.5" />
              <span>{creatingDraft ? "创建中…" : "新建组件"}</span>
            </button>
          )}

          {activeTaste && (
            <CopyPromptButton
              variant="prompt"
              tone="outline"
              label="复制完整规范"
              copiedLabel="已复制"
              data={{
                title: activeTaste.manifest.name,
                designMd: memoizedExportPayload,
              }}
              onCopied={() => onShowStatusToast("success", "已复制组件级设计规范")}
              onCopyError={(msg) => onShowStatusToast("error", "复制失败", msg)}
            />
          )}
        </div>
      </div>

      <section className="space-y-3">
        {components.length === 0 ? (
          <div className="space-y-4 rounded-[14px] border border-[var(--bower-host-border)] bg-[var(--bower-host-studio-surface)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[9px] bg-[var(--bower-host-well)] px-4 py-3 text-[12px] text-[var(--bower-host-ink-2)]">
              <div className="flex min-w-0 items-center gap-2">
                <Sparkles className="size-4 shrink-0 text-[var(--bower-host-accent)]" />
                <span>
                  当前还没有已保存的组件；可直接点「新建组件」开始手工编码，或选参考素材用 AI 复刻。
                </span>
              </div>
              <button
                type="button"
                disabled={creatingDraft}
                onClick={() =>
                  void handleCreateManualDraft(prefillSourceId ? [prefillSourceId] : undefined)
                }
                className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[7px] border border-transparent bg-[var(--bower-host-accent)] px-3 text-[12px] font-medium text-[var(--bower-host-accent-fg)] outline-none transition-colors duration-150 hover:bg-[var(--bower-host-accent-hover)] disabled:pointer-events-none disabled:opacity-45 focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
              >
                <Plus className="size-3.5" />
                <span>新建组件</span>
              </button>
            </div>
            <ComponentStudio
              component={null}
              bridge={hostBridge}
              activeTaste={activeTaste}
              tasteOptions={tastes}
              activeTasteSlug={activeTasteSlug}
              onSelectTasteSlug={onSelectTasteSlug}
              onShowStatusToast={onShowStatusToast}
              onComponentCreated={onComponentCreated}
              onComponentUpdated={onComponentUpdated}
              onSelectComponentSlug={onSelectComponentSlug}
              onOpenAiKeyDrawer={onOpenAiKeyDrawer}
              onCreateManualFromSources={(sourceIds) => void handleCreateManualDraft(sourceIds)}
              creatingManualDraft={creatingDraft}
              inspirations={inspirations}
              hostTheme={hostTheme}
              session={session}
              prefillSourceId={prefillSourceId}
              initialReferenceInspiration={initialReferenceInspiration}
              onOpenPublishDrawer={onOpenPublishDrawer}
            />
          </div>
        ) : (
          <div className="grid gap-4 lg:grid-cols-[248px_minmax(0,1fr)]">
            <div className="flex flex-col gap-2">
              {components.map((comp) => {
                const selected =
                  (selectedComponentSlug ?? selectedComponent?.meta.slug) === comp.slug;
                return (
                  <button
                    key={comp.slug}
                    type="button"
                    data-selected={selected ? "true" : undefined}
                    onClick={() => onSelectComponentSlug(comp.slug)}
                    className={cn(
                      "studio-hairline studio-spotlight flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-[12px] border px-3.5 py-3 text-left outline-none transition-[border-color,background-color,transform] duration-150 focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]",
                      selected
                        ? "border-transparent bg-[var(--bower-host-selected-bg)] text-[var(--bower-host-selected-ink)]"
                        : "border-[var(--bower-host-border)] bg-[var(--bower-host-studio-surface)] hover:border-[var(--bower-host-border-strong)]",
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[13px] font-medium">{comp.name}</span>
                        {comp.isDemo && (
                          <span className="shrink-0 rounded-[4px] bg-[var(--bower-host-accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--bower-host-accent-soft-ink)]">
                            示范
                          </span>
                        )}
                      </div>
                      <div className="mt-1 truncate font-mono text-[11px] text-[var(--bower-host-ink-3)]">
                        {comp.slug}
                      </div>
                      {comp.summary && (
                        <p className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-[var(--bower-host-ink-2)]">
                          {comp.summary}
                        </p>
                      )}
                    </div>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--bower-host-ink-3)]">
                      v{comp.version}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="studio-hairline min-w-0 space-y-2 rounded-[14px] border border-[var(--bower-host-border)] bg-[var(--bower-host-studio-surface)] p-4">
              <ComponentStudio
                component={selectedComponent}
                bridge={hostBridge}
                activeTaste={activeTaste}
                tasteOptions={tastes}
                activeTasteSlug={activeTasteSlug}
                onSelectTasteSlug={onSelectTasteSlug}
                onShowStatusToast={onShowStatusToast}
                onComponentCreated={onComponentCreated}
                onComponentUpdated={onComponentUpdated}
                onSelectComponentSlug={onSelectComponentSlug}
                onOpenAiKeyDrawer={onOpenAiKeyDrawer}
                onCreateManualFromSources={(sourceIds) => void handleCreateManualDraft(sourceIds)}
                creatingManualDraft={creatingDraft}
                inspirations={inspirations}
                hostTheme={hostTheme}
                session={session}
                prefillSourceId={prefillSourceId}
                initialReferenceInspiration={initialReferenceInspiration}
                onOpenPublishDrawer={onOpenPublishDrawer}
              />
            </div>
          </div>
        )}
      </section>

      <section className="space-y-3 border-t border-[var(--bower-host-border)] pt-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[14px] font-semibold text-[var(--bower-host-ink)]">风格活体示例</h3>
            <p className="mt-0.5 text-[12px] text-[var(--bower-host-ink-2)]">
              随当前选中的个人风格实时变色与调整圆角间距
            </p>
          </div>
          <SegmentedControl
            options={[
              { value: "light" as const, label: "浅底审片" },
              { value: "dark" as const, label: "暗底审片" },
            ]}
            value={reviewBg}
            onValueChange={setReviewBg}
            size="sm"
            ariaLabel="组件审片背景"
            className="w-[152px]"
          />
        </div>
        <LiveSpecimenSuite tokens={activeTokens} reviewBg={reviewBg} layout="showcase" />
      </section>
    </div>
  );
});
