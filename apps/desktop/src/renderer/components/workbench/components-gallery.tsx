import {
  type ComponentDetail,
  type ComponentMeta,
  deriveTasteTokens,
  type TasteDetail,
  type TasteManifest,
} from "@bower/shared";
import { Boxes, Code2, Sparkles } from "lucide-react";
import * as React from "react";
import { CopyPromptButton } from "@/components/smoothui/copy-prompt-button";
import { SmoothSelect } from "@/components/smoothui/smooth-select";
import { LiveSpecimenSuite } from "@/components/workbench/live-specimens";
import { buildTasteExportPayload } from "@/lib/taste-helpers";

export interface ComponentsGalleryProps {
  tastes: readonly TasteManifest[];
  activeTaste: TasteDetail | null;
  activeTasteSlug: string;
  onSelectTasteSlug: (slug: string) => void;
  components: readonly ComponentMeta[];
  selectedComponent: ComponentDetail | null;
  onSelectComponentSlug: (slug: string) => void;
  onShowStatusToast: (tone: "success" | "error" | "info", title: string, subtitle?: string) => void;
}

export function ComponentsGallery({
  tastes,
  activeTaste,
  activeTasteSlug,
  onSelectTasteSlug,
  components,
  selectedComponent,
  onSelectComponentSlug,
  onShowStatusToast,
}: ComponentsGalleryProps) {
  const fallbackTokens = React.useMemo(() => deriveTasteTokens().tokens, []);
  const activeTokens = activeTaste?.tokens ?? fallbackTokens;

  return (
    <div className="space-y-5">
      <div className="smooth-card flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
        <div>
          <h2 className="text-[16px] font-semibold">活体示例组件（Live Specimens）</h2>
          <p className="mt-0.5 text-[12px] text-muted-foreground">
            由当前活跃 Taste 的 CSS Variables 实时驱动，零外部代码沙盒执行。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {tastes.length > 0 && (
            <SmoothSelect
              value={activeTasteSlug}
              onValueChange={onSelectTasteSlug}
              options={tastes.map((t) => ({
                value: t.slug,
                label: t.name,
                badge: t.isDemo ? "演练" : `v${t.version}`,
              }))}
              size="sm"
              ariaLabel="选择驱动示例组件的 Taste"
              className="w-48"
            />
          )}

          {activeTaste && (
            <CopyPromptButton
              variant="prompt"
              label="复制完整规范 + CSS Vars"
              copiedLabel="已复制"
              data={{
                title: activeTaste.manifest.name,
                designMd: buildTasteExportPayload(activeTaste, "agent"),
              }}
              onCopied={() => onShowStatusToast("success", "已复制组件级 Taste 规范")}
              onCopyError={(msg) => onShowStatusToast("error", "复制失败", msg)}
            />
          )}
        </div>
      </div>

      <LiveSpecimenSuite tokens={activeTokens} layout="showcase" />

      {/* Stored Vault Component Assets */}
      <section className="smooth-card space-y-3 rounded-2xl p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Boxes className="size-4 text-primary" />
            <h3 className="text-[14px] font-semibold">Vault 持久化组件模板</h3>
          </div>
          <span className="rounded-full border border-border bg-surface px-2.5 py-0.5 font-mono text-[11px] text-muted-foreground">
            {components.length} 个资产
          </span>
        </div>

        {components.length === 0 ? (
          <div className="smooth-well flex items-center gap-2 rounded-xl p-4 text-[12px] text-muted-foreground">
            <Sparkles className="size-4 text-primary" />
            <span>
              演练板已清空或暂无组件资产；上方 3 个活体示例组件仍可随时结合个人 Taste 预览与复制。
            </span>
          </div>
        ) : (
          <div className="grid gap-4 lg:grid-cols-[0.85fr_1.15fr]">
            <div className="space-y-2">
              {components.map((comp) => {
                const selected = selectedComponent?.meta.slug === comp.slug;
                return (
                  <button
                    key={comp.slug}
                    type="button"
                    onClick={() => onSelectComponentSlug(comp.slug)}
                    className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                      selected
                        ? "border-primary/45 bg-primary/8"
                        : "border-border bg-surface hover:border-border-strong"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[13px] font-semibold">{comp.name}</span>
                        {comp.isDemo && (
                          <span className="rounded-full bg-primary/10 px-1.5 py-0.2 text-[10px] font-medium text-primary">
                            示范
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                        {comp.category} · {comp.framework}
                      </div>
                    </div>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      v{comp.version}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="smooth-well space-y-2 rounded-xl p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-mono text-[11.5px] font-medium text-foreground">
                  <Code2 className="size-3.5 text-primary" />
                  <span>{selectedComponent?.meta.name ?? "选择组件查看源码"}</span>
                </span>
                {selectedComponent && (
                  <CopyPromptButton
                    variant="compact"
                    label="复制代码"
                    copiedLabel="已复制"
                    text={selectedComponent.code}
                    onCopied={() => onShowStatusToast("success", "已复制组件源码")}
                    onCopyError={(msg) => onShowStatusToast("error", "复制失败", msg)}
                  />
                )}
              </div>
              <pre className="max-h-60 overflow-auto rounded-lg border border-border bg-card p-3 font-mono text-[11px] leading-relaxed text-muted-foreground">
                {selectedComponent?.code ?? "// 请从左侧选择组件资产"}
              </pre>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
