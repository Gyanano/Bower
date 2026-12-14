import type { ComponentDetail, ComponentMeta, TasteDetail, TasteManifest } from "@bower/shared";
import { Boxes, Sparkles } from "lucide-react";
import * as React from "react";
import { CopyPromptButton } from "@/components/smoothui/copy-prompt-button";
import { SmoothSelect } from "@/components/smoothui/smooth-select";
import { ComponentStudio } from "@/components/studio/ComponentStudio";
import { SegmentedControl } from "@/components/ui";
import { LiveSpecimenSuite } from "@/components/workbench/live-specimens";
import { buildTasteExportPayload, deriveTasteTokensCached } from "@/lib/taste-helpers";
import { cn } from "@/lib/utils";

export interface ComponentsGalleryProps {
  tastes: readonly TasteManifest[];
  activeTaste: TasteDetail | null;
  activeTasteSlug: string;
  onSelectTasteSlug: (slug: string) => void;
  components: readonly ComponentMeta[];
  selectedComponent: ComponentDetail | null;
  onSelectComponentSlug: (slug: string) => void;
  onShowStatusToast: (tone: "success" | "error" | "info", title: string, subtitle?: string) => void;
  onOpenAiKeyDrawer?: (reasonHint?: string) => void;
  hostTheme?: "light" | "dark";
}

export const ComponentsGallery = React.memo(function ComponentsGallery({
  tastes,
  activeTaste,
  activeTasteSlug,
  onSelectTasteSlug,
  components,
  selectedComponent,
  onSelectComponentSlug,
  onShowStatusToast,
  onOpenAiKeyDrawer,
  hostTheme = "light",
}: ComponentsGalleryProps) {
  const [reviewBg, setReviewBg] = React.useState<"light" | "dark">(hostTheme);
  const hostBridge = React.useMemo(
    () => (typeof window !== "undefined" && window.bowerBridge ? window.bowerBridge : null),
    [],
  );

  React.useEffect(() => {
    setReviewBg(hostTheme);
  }, [hostTheme]);

  const fallbackTokens = React.useMemo(() => deriveTasteTokensCached({}).tokens, []);
  const activeTokens = activeTaste?.tokens ?? fallbackTokens;

  // P2-7: memoize export payload instead of rebuilding DESIGN.md + CSS vars on every render
  const memoizedExportPayload = React.useMemo(
    () => (activeTaste ? buildTasteExportPayload(activeTaste, "agent") : ""),
    [activeTaste],
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--bower-host-border)] pb-4">
        <div>
          <h3 className="display-voice text-[16px] text-[var(--bower-host-ink)]">
            组件风格示例与源码模板
          </h3>
          <p className="mt-0.5 text-[12px] text-[var(--bower-host-ink-2)]">
            随当前选中的个人风格实时变色与调整圆角间距
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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

          {tastes.length > 0 && (
            <SmoothSelect
              value={activeTasteSlug}
              onValueChange={onSelectTasteSlug}
              options={tastes.map((t) => ({
                value: t.slug,
                label: t.name,
                badge: t.isDemo ? "示范" : `v${t.version}`,
              }))}
              size="sm"
              ariaLabel="选择驱动示例组件的风格"
              className="w-44"
            />
          )}

          {activeTaste && (
            <CopyPromptButton
              variant="prompt"
              tone="primary"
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

      <LiveSpecimenSuite tokens={activeTokens} reviewBg={reviewBg} layout="showcase" />

      {/* Stored Component Templates */}
      <section className="space-y-3 rounded-[10px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Boxes className="size-4 text-[var(--bower-host-accent)]" />
            <h3 className="text-[14px] font-semibold text-[var(--bower-host-ink)]">
              已保存的组件模板
            </h3>
          </div>
          <span className="rounded-[5px] bg-[var(--bower-host-recess)] px-2 py-0.5 font-mono text-[11px] tabular-nums text-[var(--bower-host-ink-2)]">
            {components.length} 个模板
          </span>
        </div>

        {components.length === 0 ? (
          <div className="space-y-3">
            <div className="flex items-center gap-2 rounded-[8px] bg-[var(--bower-host-well)] p-4 text-[12px] text-[var(--bower-host-ink-2)]">
              <Sparkles className="size-4 shrink-0 text-[var(--bower-host-accent)]" />
              <span>
                当前暂无已保存组件模板；上方 3 个活体示例组件可随时结合你的风格预览与复制。
              </span>
            </div>
            <ComponentStudio
              component={null}
              bridge={hostBridge}
              activeTaste={activeTaste}
              tasteOptions={tastes}
              activeTasteSlug={activeTasteSlug}
              onSelectTasteSlug={onSelectTasteSlug}
              onShowStatusToast={onShowStatusToast}
              onSelectComponentSlug={onSelectComponentSlug}
              onOpenAiKeyDrawer={onOpenAiKeyDrawer}
              hostTheme={hostTheme}
            />
          </div>
        ) : (
          <div className="grid gap-4 lg:grid-cols-[0.7fr_1.3fr]">
            <div className="space-y-2">
              {components.map((comp) => {
                const selected = selectedComponent?.meta.slug === comp.slug;
                return (
                  <button
                    key={comp.slug}
                    type="button"
                    onClick={() => onSelectComponentSlug(comp.slug)}
                    className={cn(
                      "flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-[9px] border px-3 py-2.5 text-left transition-colors duration-150 outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]",
                      selected
                        ? "border-transparent bg-[var(--bower-host-selected-bg)] text-[var(--bower-host-selected-ink)] shadow-[var(--bower-host-selected-ring)]"
                        : "border-[var(--bower-host-border)] bg-[var(--bower-host-well)] hover:border-[var(--bower-host-border-strong)]",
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
                      <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--bower-host-ink-3)]">
                        {comp.category} · {comp.framework}
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--bower-host-ink-3)]">
                      v{comp.version}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="min-w-0 space-y-2 rounded-[9px] bg-[var(--bower-host-well)] p-3">
              <ComponentStudio
                component={selectedComponent}
                bridge={hostBridge}
                activeTaste={activeTaste}
                tasteOptions={tastes}
                activeTasteSlug={activeTasteSlug}
                onSelectTasteSlug={onSelectTasteSlug}
                onShowStatusToast={onShowStatusToast}
                onComponentUpdated={() => onSelectComponentSlug(selectedComponent?.meta.slug ?? "")}
                onSelectComponentSlug={onSelectComponentSlug}
                onOpenAiKeyDrawer={onOpenAiKeyDrawer}
                hostTheme={hostTheme}
              />
            </div>
          </div>
        )}
      </section>
    </div>
  );
});
