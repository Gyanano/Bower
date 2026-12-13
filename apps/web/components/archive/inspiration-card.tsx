"use client";

import * as React from "react";
import { Check, Maximize2 } from "lucide-react";
import { AiStatusRing } from "@/components/kokonutui/ai-status-ring";
import {
  CopyPromptButton,
} from "@/components/smoothui/copy-prompt-button";
import {
  resolveApiUrl,
  type InspirationDetail,
  type InspirationListItem,
  type UILanguage,
} from "@/lib/api";
import type { CopyDictionary } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { GalleryLayoutMode } from "./filter-bar";

export function InspirationCard({
  item,
  detail,
  language,
  copy,
  layoutMode,
  isSelected,
  onSelect,
  onQuickLook,
  onHoverPrefetch,
  onCopied,
}: {
  item: InspirationListItem;
  detail?: InspirationDetail | null;
  language: UILanguage;
  copy: CopyDictionary;
  layoutMode: GalleryLayoutMode;
  isSelected: boolean;
  onSelect: (item: InspirationListItem) => void;
  onQuickLook: (item: InspirationListItem) => void;
  onHoverPrefetch?: (id: string) => void;
  onCopied?: (detail: string, isAiStructured?: boolean) => void;
}) {
  const [copiedHex, setCopiedHex] = React.useState<string | null>(null);
  const hexTimerRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    return () => {
      if (hexTimerRef.current !== null) {
        window.clearTimeout(hexTimerRef.current);
      }
    };
  }, []);

  const tags = language === "en" ? item.analysis_tags_en : item.analysis_tags_zh;
  const title = item.title || item.original_filename || copy.unknown;
  const imageUrl = resolveApiUrl(item.file_url);
  const colors = (detail?.analysis_colors ?? item.analysis_colors ?? []).slice(0, 5);
  const summary = detail?.analysis_summary ?? item.analysis_summary ?? null;
  const promptZh = (detail?.analysis_prompt_zh ?? item.analysis_prompt_zh ?? "").trim();
  const promptEn = (detail?.analysis_prompt_en ?? item.analysis_prompt_en ?? "").trim();
  const hasBilingualPrompts = Boolean(promptZh && promptEn && promptZh !== promptEn);
  const prompt =
    language === "en"
      ? promptEn || promptZh || null
      : promptZh || promptEn || null;
  const copiedText = copy.actionSaved === "已保存" ? "已复制" : "Copied";

  async function handleCopyHex(event: React.MouseEvent<HTMLButtonElement>, hex: string) {
    event.stopPropagation();
    try {
      await navigator.clipboard.writeText(hex);
      setCopiedHex(hex);
      onCopied?.(hex, false);
      if (hexTimerRef.current !== null) {
        window.clearTimeout(hexTimerRef.current);
      }
      hexTimerRef.current = window.setTimeout(() => setCopiedHex(null), 1400);
    } catch {
      // Clipboard may be unavailable.
    }
  }

  function handlePromptCopied() {
    onCopied?.(title, false);
  }

  return (
    <article
      onMouseEnter={() => onHoverPrefetch?.(item.id)}
      className={cn(
        "group relative min-w-0",
        layoutMode === "masonry" && "mb-4 break-inside-avoid",
      )}
    >
      <div
        role="button"
        tabIndex={0}
        onClick={() => onSelect(item)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            onSelect(item);
          } else if (event.key === " ") {
            event.preventDefault();
            onQuickLook(item);
          }
        }}
        aria-pressed={isSelected}
        aria-label={title}
        className={cn(
          "relative cursor-pointer overflow-hidden rounded-xl border bg-card shadow-xs transition-[border-color,box-shadow] duration-150 outline-none",
          "hover:shadow-md focus-visible:apple-ring",
          isSelected
            ? "border-primary ring-2 ring-primary ring-offset-2 ring-offset-background"
            : "border-border hover:border-border-strong",
        )}
      >
        {/* Edge-to-Edge Image Stage */}
        <div
          className={cn(
            "relative w-full overflow-hidden bg-muted/60",
            layoutMode === "grid" && "aspect-[4/3]",
          )}
        >
          <img
            src={imageUrl}
            alt={title}
            loading="lazy"
            className={cn(
              "w-full object-cover",
              layoutMode === "grid" ? "h-full" : "h-auto",
            )}
          />

          {/* Top-Left Processing Indicator */}
          {item.analysis_status === "processing" && (
            <div className="apple-glass-dark absolute top-2.5 left-2.5 flex items-center gap-2 rounded-full px-2.5 py-1">
              <AiStatusRing status="processing" size="sm" className="[&_svg]:size-5" />
              <span className="text-[11px] font-medium text-white">
                {copy.analyzing}
              </span>
            </div>
          )}

          {/* Top-Right Quick Look Expand Button */}
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onQuickLook(item);
            }}
            title={copy.quickLook}
            aria-label={copy.quickLook}
            className="apple-glass-dark absolute top-2.5 right-2.5 flex size-8 cursor-pointer items-center justify-center rounded-full text-white/90 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 hover:text-white"
          >
            <Maximize2 className="size-3.5" />
          </button>

          {/* Bottom Hover Capsule: Swatches + Copy Prompt / Claude / Codex */}
          <div
            onClick={(event) => event.stopPropagation()}
            className="pointer-events-none absolute inset-x-2.5 bottom-2.5 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
          >
            <div className="apple-glass-dark flex flex-col gap-2 rounded-xl p-2.5">
              {colors.length > 0 && (
                <div className="flex min-w-0 items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    {colors.map((hex) => {
                      const isCopied = copiedHex === hex;
                      return (
                        <button
                          key={hex}
                          type="button"
                          onClick={(event) => void handleCopyHex(event, hex)}
                          title={`${copy.copyHex}: ${hex.toUpperCase()}`}
                          aria-label={`${copy.copyHex} ${hex}`}
                          className="relative flex size-4.5 cursor-pointer items-center justify-center rounded-full border border-white/30 shadow-xs transition-opacity duration-150 hover:opacity-90"
                          style={{ backgroundColor: hex }}
                        >
                          {isCopied && (
                            <Check className="size-2.5 text-white drop-shadow" strokeWidth={3} />
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {item.board_name && (
                    <span className="truncate rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium text-white/80">
                      {item.board_name}
                    </span>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1.5">
                {hasBilingualPrompts ? (
                  <>
                    <CopyPromptButton
                      variant="prompt"
                      tone="dark"
                      size="xs"
                      stopPropagation
                      label={language === "en" ? "Copy ZH" : "复制中文"}
                      copiedLabel={copiedText}
                      data={{
                        title,
                        summary,
                        tags,
                        colors,
                        prompt: promptZh,
                        sourceUrl: detail?.source_url,
                      }}
                      onCopied={handlePromptCopied}
                    />
                    <CopyPromptButton
                      variant="prompt"
                      tone="dark"
                      size="xs"
                      stopPropagation
                      label={language === "en" ? "Copy EN" : "复制英文"}
                      copiedLabel={copiedText}
                      data={{
                        title,
                        summary,
                        tags,
                        colors,
                        prompt: promptEn,
                        sourceUrl: detail?.source_url,
                      }}
                      onCopied={handlePromptCopied}
                    />
                  </>
                ) : (
                  <CopyPromptButton
                    variant="prompt"
                    tone="dark"
                    size="xs"
                    stopPropagation
                    label={copy.copyPrompt}
                    copiedLabel={copiedText}
                    data={{
                      title,
                      summary,
                      tags,
                      colors,
                      prompt: prompt ?? summary ?? title,
                      sourceUrl: detail?.source_url,
                    }}
                    onCopied={handlePromptCopied}
                  />
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Minimal Clean Caption */}
      <div className="mt-2 min-w-0 px-1">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <h3 className="min-w-0 flex-1 truncate text-[13px] font-medium tracking-[-0.01em] text-foreground">
            {title}
          </h3>
          {colors.length > 0 && (
            <div className="hidden shrink-0 items-center -space-x-1 sm:flex">
              {colors.slice(0, 3).map((hex) => (
                <span
                  key={hex}
                  className="size-2.5 rounded-full border border-background shadow-xs"
                  style={{ backgroundColor: hex }}
                />
              ))}
            </div>
          )}
        </div>
        <p className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
          {item.board_name
            ? item.board_name
            : tags.length > 0
              ? tags.slice(0, 2).map((t) => `#${t}`).join(" · ")
              : item.analysis_status === "processing"
                ? copy.analyzing
                : item.analysis_status === "failed"
                  ? copy.analysisFailed
                  : copy.analyzeReady}
        </p>
      </div>
    </article>
  );
}
