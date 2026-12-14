import type { ComponentDetail } from "@bower/shared";
import { Code2 } from "lucide-react";
import * as React from "react";
import { CopyPromptButton } from "@/components/smoothui/copy-prompt-button";

export function buildComponentSourceCopy(detail: Pick<ComponentDetail, "code">): string {
  return detail.code;
}

export function buildComponentMarkdownCopy(detail: ComponentDetail): string {
  const { meta, code } = detail;
  const lines: string[] = [];
  lines.push(`# ${meta.name}`);
  lines.push("");
  lines.push(`- 标识：${meta.slug}`);
  lines.push(`- 分类：${meta.category}`);
  if (meta.summary) {
    lines.push(`- 说明：${meta.summary}`);
  }
  if (meta.tags && meta.tags.length > 0) {
    lines.push(`- 标签：${meta.tags.join("、")}`);
  }
  const deps = meta.runtimeDeps && meta.runtimeDeps.length > 0 ? meta.runtimeDeps : ["react"];
  lines.push(`- 运行依赖：${deps.join("、")}`);
  if (meta.previewParams) {
    lines.push("");
    lines.push("## 预览参数");
    lines.push("");
    lines.push("```json");
    lines.push(JSON.stringify(meta.previewParams, null, 2));
    lines.push("```");
  }
  lines.push("");
  lines.push("## Component.tsx");
  lines.push("");
  lines.push("```tsx");
  lines.push(code.endsWith("\n") ? code.slice(0, -1) : code);
  lines.push("```");
  lines.push("");
  return lines.join("\n");
}

export function buildComponentMetaJsonCopy(meta: ComponentDetail["meta"]): string {
  return `${JSON.stringify(meta, null, 2)}\n`;
}

export interface ComponentCodePanelProps {
  detail: ComponentDetail;
  onShowStatusToast?: (
    tone: "success" | "error" | "info",
    title: string,
    subtitle?: string,
  ) => void;
}

export function ComponentCodePanel({ detail, onShowStatusToast }: ComponentCodePanelProps) {
  const sourceCopy = React.useMemo(() => buildComponentSourceCopy(detail), [detail]);
  const markdownCopy = React.useMemo(() => buildComponentMarkdownCopy(detail), [detail]);
  const metaJsonCopy = React.useMemo(() => buildComponentMetaJsonCopy(detail.meta), [detail.meta]);

  return (
    <section className="space-y-3 rounded-[9px] border border-[var(--bower-host-border)] bg-[var(--bower-host-well)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-[12px] font-medium text-[var(--bower-host-ink)]">
          <Code2 className="size-3.5 shrink-0 text-[var(--bower-host-accent)]" />
          <span className="truncate">Component.tsx</span>
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <CopyPromptButton
            variant="compact"
            tone="primary"
            label="复制源码"
            copiedLabel="已复制"
            size="xs"
            text={sourceCopy}
            onCopied={() => onShowStatusToast?.("success", "已复制组件源码")}
            onCopyError={(msg) => onShowStatusToast?.("error", "复制失败", msg)}
          />
          <CopyPromptButton
            variant="compact"
            label="复制源码与依赖说明"
            copiedLabel="已复制"
            size="xs"
            text={markdownCopy}
            onCopied={() => onShowStatusToast?.("success", "已复制源码与依赖说明")}
            onCopyError={(msg) => onShowStatusToast?.("error", "复制失败", msg)}
          />
          <CopyPromptButton
            variant="compact"
            label="复制 meta.json"
            copiedLabel="已复制"
            size="xs"
            text={metaJsonCopy}
            onCopied={() => onShowStatusToast?.("success", "已复制组件元数据")}
            onCopyError={(msg) => onShowStatusToast?.("error", "复制失败", msg)}
          />
        </div>
      </div>
      <pre className="max-h-72 overflow-auto rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] p-3 font-mono text-[11px] leading-relaxed text-[var(--bower-host-ink-2)]">
        {detail.code}
      </pre>
    </section>
  );
}
