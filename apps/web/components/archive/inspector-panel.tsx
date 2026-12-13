"use client";

import * as React from "react";
import Link from "next/link";
import {
  Archive as ArchiveIcon,
  Check,
  Clock,
  Copy,
  ExternalLink,
  Maximize2,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { AiStatusRing } from "@/components/kokonutui/ai-status-ring";
import { CopyPromptButton, type CopyPromptVariant } from "@/components/smoothui/copy-prompt-button";
import { SegmentedControl } from "@/components/smoothui/segmented-control";
import { SmoothSelect, type SmoothSelectOption } from "@/components/smoothui/smooth-select";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import {
  resolveApiUrl,
  type Board,
  type InspirationDetail,
  type UILanguage,
} from "@/lib/api";
import { formatUtcTimestamp, getSafeHttpUrl } from "@/lib/format";
import type { CopyDictionary } from "@/lib/i18n";

export function InspectorPanel({
  analysisLanguage,
  boards,
  copy,
  isAnalyzing,
  isArchiving,
  isDeleting,
  isUpdatingBoard,
  language,
  onAnalyze,
  onArchive,
  onBoardChange,
  onClose,
  onCloseHref,
  onCopy,
  onDelete,
  onLanguageChange,
  onQuickLook,
  onPromptCopied,
  promptValue,
  selectedBoardValue,
  selectedItem,
  shareableTags,
  tagsValue,
}: {
  analysisLanguage: "en" | "zh";
  boards: Board[];
  copy: CopyDictionary;
  isAnalyzing: boolean;
  isArchiving: boolean;
  isDeleting: boolean;
  isUpdatingBoard: boolean;
  language: UILanguage;
  onAnalyze: () => Promise<void>;
  onArchive: () => Promise<void>;
  onBoardChange: (boardId: string) => Promise<void>;
  onClose?: () => void;
  onCloseHref?: string;
  onCopy: (value: string) => Promise<void>;
  onDelete: () => Promise<void>;
  onLanguageChange: (language: "en" | "zh") => void;
  onQuickLook?: () => void;
  onPromptCopied?: (formatted: string, variant: CopyPromptVariant) => void;
  promptValue: string;
  selectedBoardValue: string;
  selectedItem: InspirationDetail | null;
  shareableTags: string;
  tagsValue: string[];
}) {
  const [copiedHex, setCopiedHex] = React.useState<string | null>(null);

  if (!selectedItem) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-center text-[13px] text-muted-foreground">
        {copy.noSelection}
      </div>
    );
  }

  const safeSourceUrl = getSafeHttpUrl(selectedItem.source_url);
  const title = selectedItem.title || selectedItem.original_filename || copy.unknown;
  const effectiveStatus = isAnalyzing ? "processing" : selectedItem.analysis_status;
  const promptZh = selectedItem.analysis_prompt_zh?.trim() ?? "";
  const promptEn = selectedItem.analysis_prompt_en?.trim() ?? "";
  const hasBilingualPrompts = Boolean(promptZh && promptEn && promptZh !== promptEn);
  const copiedLabelText = language === "en" ? "Copied" : "已复制";
  const boardOptions: SmoothSelectOption<string>[] = [
    { value: "", label: copy.noBoard },
    ...boards.map((board) => ({ value: board.id, label: board.name })),
  ];

  async function handleSwatchCopy(hex: string) {
    await onCopy(hex);
    setCopiedHex(hex);
    window.setTimeout(() => {
      setCopiedHex((current) => (current === hex ? null : current));
    }, 1400);
  }

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden rounded-2xl bg-card">
      {/* Header */}
      <div className="flex min-w-0 shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
            {copy.inspectorTitle}
          </p>
          <h3 className="truncate text-[14px] font-semibold tracking-tight text-foreground">
            {title}
          </h3>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <SegmentedControl<"zh" | "en">
            layoutId="inspector-lang-segment"
            size="sm"
            ariaLabel="Analysis language"
            value={analysisLanguage}
            onValueChange={onLanguageChange}
            options={[
              { value: "zh", label: "中" },
              { value: "en", label: "EN" },
            ]}
          />

          {onQuickLook && (
            <button
              type="button"
              onClick={onQuickLook}
              title={copy.quickLook}
              aria-label={copy.quickLook}
              className="flex size-8 cursor-pointer items-center justify-center rounded-full border border-border bg-surface text-muted-foreground transition-colors hover:text-foreground"
            >
              <Maximize2 size={13.5} />
            </button>
          )}

          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              aria-label={copy.close}
              className="flex size-8 cursor-pointer items-center justify-center rounded-full bg-muted text-muted-foreground transition-colors hover:text-foreground"
            >
              <X size={14} />
            </button>
          ) : onCloseHref ? (
            <Link
              href={onCloseHref}
              aria-label={copy.close}
              className="flex size-8 items-center justify-center rounded-full bg-muted text-muted-foreground transition-colors hover:text-foreground"
            >
              <X size={14} />
            </Link>
          ) : null}
        </div>
      </div>

      {/* Scrollable Inspector Body */}
      <ScrollArea className="min-h-0 min-w-0 flex-1">
        <div className="min-w-0 space-y-4 px-4 pt-4 pb-6">
          {/* Preview Stage (Click for Quick Look) */}
          <button
            type="button"
            onClick={onQuickLook}
            className="group relative block w-full cursor-zoom-in overflow-hidden rounded-xl border border-border bg-muted/60"
          >
            <img
              alt={title}
              src={resolveApiUrl(selectedItem.file_url)}
              className="max-h-56 w-full object-cover"
            />
            {onQuickLook && (
              <span className="apple-glass-dark absolute right-2.5 bottom-2.5 inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium text-white opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                <Maximize2 size={11} />
                <span>Space</span>
              </span>
            )}
          </button>

          {/* KokonutUI Activity Status Ring + Streaming Style Tags */}
          <div className="rounded-2xl border border-border bg-surface/85 p-3.5">
            <AiStatusRing
              status={effectiveStatus}
              size="sm"
              label={
                effectiveStatus === "processing"
                  ? copy.analyzing
                  : effectiveStatus === "completed"
                    ? copy.styleTags
                    : effectiveStatus === "failed"
                      ? copy.analysisFailed
                      : copy.analyzeReady
              }
              sublabel={
                selectedItem.analyzed_at
                  ? `${copy.parsedAt} ${formatUtcTimestamp(selectedItem.analyzed_at, language)}`
                  : copy.keyboardTip
              }
              tags={tagsValue}
              maxTags={10}
              onTagClick={(tag) => void onCopy(tag)}
            />
            {tagsValue.length > 0 && (
              <div className="mt-2.5 flex justify-end">
                <button
                  type="button"
                  onClick={() => void onCopy(shareableTags)}
                  className="inline-flex cursor-pointer items-center gap-1 text-[11.5px] font-medium text-primary hover:underline"
                >
                  <Copy size={11} />
                  <span>{copy.copyTags}</span>
                </button>
              </div>
            )}
          </div>

          {/* Visual Summary */}
          {selectedItem.analysis_summary && (
            <div className="space-y-1.5 rounded-2xl border border-border bg-surface/75 p-3.5">
              <p className="text-[11px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                {copy.summaryLabel}
              </p>
              <p className="text-[13px] leading-relaxed text-foreground/90">
                {selectedItem.analysis_summary}
              </p>
            </div>
          )}

          {/* Reverse Prompt & Copy */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                {copy.fullPrompt}
              </label>
              <button
                type="button"
                onClick={() => void onCopy(promptValue)}
                className="inline-flex cursor-pointer items-center gap-1 text-[11.5px] font-medium text-primary hover:underline"
              >
                <Copy size={11} />
                <span>{copy.copyAll}</span>
              </button>
            </div>

            <div className="min-h-[108px] whitespace-pre-wrap rounded-2xl border border-border bg-surface p-3.5 font-mono text-[12px] leading-relaxed text-foreground/85">
              {promptValue || selectedItem.analysis_error || copy.analyzeReady}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {hasBilingualPrompts ? (
                <>
                  <CopyPromptButton
                    variant="prompt"
                    tone="outline"
                    size="xs"
                    label={language === "en" ? "Copy ZH" : "复制中文"}
                    copiedLabel={copiedLabelText}
                    data={{
                      title,
                      summary: selectedItem.analysis_summary,
                      tags: tagsValue,
                      colors: selectedItem.analysis_colors,
                      prompt: promptZh,
                      sourceUrl: selectedItem.source_url,
                    }}
                    onCopied={onPromptCopied}
                  />
                  <CopyPromptButton
                    variant="prompt"
                    tone="outline"
                    size="xs"
                    label={language === "en" ? "Copy EN" : "复制英文"}
                    copiedLabel={copiedLabelText}
                    data={{
                      title,
                      summary: selectedItem.analysis_summary,
                      tags: tagsValue,
                      colors: selectedItem.analysis_colors,
                      prompt: promptEn,
                      sourceUrl: selectedItem.source_url,
                    }}
                    onCopied={onPromptCopied}
                  />
                </>
              ) : (
                <CopyPromptButton
                  variant="prompt"
                  tone="outline"
                  size="xs"
                  label={copy.copyPrompt}
                  copiedLabel={copiedLabelText}
                  data={{
                    title,
                    summary: selectedItem.analysis_summary,
                    tags: tagsValue,
                    colors: selectedItem.analysis_colors,
                    prompt: promptValue,
                    sourceUrl: selectedItem.source_url,
                  }}
                  onCopied={onPromptCopied}
                />
              )}
            </div>
          </div>

          {/* Color Palette Swatches */}
          {selectedItem.analysis_colors.length > 0 && (
            <div className="space-y-2">
              <label className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                {copy.colors}
              </label>
              <div className="flex flex-wrap gap-1.5">
                {selectedItem.analysis_colors.map((hex) => {
                  const isCopied = copiedHex === hex;
                  return (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => void handleSwatchCopy(hex)}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-1 font-mono text-[11px] font-medium text-foreground transition-colors hover:border-primary/40"
                    >
                      <span
                        className="size-3.5 rounded-full border border-black/15 dark:border-white/20"
                        style={{ backgroundColor: hex }}
                      />
                      <span>{hex.toUpperCase()}</span>
                      {isCopied && <Check className="size-3 text-success" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <Separator />

          {/* Board Assignment */}
          <div className="space-y-1.5">
            <label className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
              {copy.saveToBoard}
            </label>
            <SmoothSelect<string>
              value={selectedBoardValue}
              onValueChange={(nextBoardId) => void onBoardChange(nextBoardId)}
              disabled={isUpdatingBoard}
              ariaLabel={copy.saveToBoard}
              options={boardOptions}
            />
          </div>

          {/* Source URL */}
          {selectedItem.source_url && (
            <div className="space-y-1">
              <label className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                {copy.sourceUrl}
              </label>
              {safeSourceUrl ? (
                <a
                  href={safeSourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex max-w-full items-center gap-1.5 text-[12.5px] text-primary hover:underline break-all"
                >
                  <ExternalLink size={12} className="shrink-0" />
                  <span className="truncate">{selectedItem.source_url}</span>
                </a>
              ) : (
                <span className="block text-[12.5px] text-muted-foreground break-all">
                  {selectedItem.source_url}
                </span>
              )}
            </div>
          )}

          {/* Notes */}
          {selectedItem.notes && (
            <div className="space-y-1">
              <label className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                {copy.notes}
              </label>
              <p className="rounded-xl border border-border bg-surface/75 p-3 text-[12.5px] leading-relaxed text-muted-foreground">
                {selectedItem.notes}
              </p>
            </div>
          )}

          <Separator />

          {/* Footer Meta & Actions */}
          <div className="space-y-3">
            <p className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
              <Clock size={11} />
              {selectedItem.analyzed_at
                ? `${copy.parsedAt} ${formatUtcTimestamp(selectedItem.analyzed_at, language)}`
                : copy.analyzeReady}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={isAnalyzing}
                onClick={() => void onAnalyze()}
                className="rounded-full text-[12px]"
              >
                <RefreshCw size={12.5} className={isAnalyzing ? "animate-spin" : ""} />
                <span>{isAnalyzing ? copy.analyzing : copy.analyzeAgain}</span>
              </Button>
              {selectedItem.status === "active" ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isArchiving}
                  onClick={() => void onArchive()}
                  className="rounded-full text-[12px]"
                >
                  <ArchiveIcon size={12.5} />
                  <span>{copy.archive}</span>
                </Button>
              ) : (
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={isDeleting}
                  onClick={() => void onDelete()}
                  className="rounded-full text-[12px]"
                >
                  <Trash2 size={12.5} />
                  <span>{copy.delete}</span>
                </Button>
              )}
            </div>
          </div>
        </div>
      </ScrollArea>
    </div>
  );
}
