"use client";

import { useMemo } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { Footer } from "@/components/layout/footer";
import { PageHero } from "@/components/layout/page-hero";
import type { CommandPaletteInspiration } from "@/components/smoothui/command-palette";
import { resolveApiUrl, type InspirationListItem, type UILanguage } from "@/lib/api";
import { formatCalendarDate } from "@/lib/format";
import type { CopyDictionary } from "@/lib/i18n";
import { TimelineSection } from "./timeline-section";

function groupByDate(items: InspirationListItem[], language: UILanguage) {
  const groups = new Map<string, { label: string; items: InspirationListItem[] }>();

  const sorted = [...items].sort(
    (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at),
  );

  for (const item of sorted) {
    const date = new Date(item.created_at);
    const dateKey = date.toISOString().slice(0, 10);
    const existing = groups.get(dateKey);
    if (existing) {
      existing.items.push(item);
    } else {
      groups.set(dateKey, {
        label: formatCalendarDate(date, language),
        items: [item],
      });
    }
  }

  return [...groups.values()];
}

export function TimelineView({
  items,
  language,
  copy,
}: {
  items: InspirationListItem[];
  language: UILanguage;
  copy: CopyDictionary;
}) {
  const dateGroups = useMemo(() => groupByDate(items, language), [items, language]);

  const paletteInspirations = useMemo<CommandPaletteInspiration[]>(
    () =>
      items.map((item) => ({
        id: item.id,
        title: item.title || item.original_filename || copy.unknown,
        boardName: item.board_name,
        imageUrl: resolveApiUrl(item.file_url),
        tags: language === "en" ? item.analysis_tags_en : item.analysis_tags_zh,
      })),
    [copy.unknown, items, language],
  );

  return (
    <AppShell copy={copy} language={language} inspirations={paletteInspirations}>
      <PageHero
        title={copy.heroTimelineTitle}
        subtitle={copy.heroTimelineSubtitle}
        actions={
          <span className="inline-flex items-center rounded-full border border-border bg-card px-3 py-1 font-mono text-[11.5px] text-muted-foreground">
            {items.length} {copy.itemsCountLabel}
          </span>
        }
      />

      <div className="mx-auto w-full max-w-[1600px] min-w-0 px-4 py-4 sm:px-6 lg:px-8">
        {dateGroups.length === 0 ? (
          <div className="rounded-[1.5rem] border border-border bg-card p-12 text-center apple-shadow-card">
            <p className="text-[13.5px] text-muted-foreground">{copy.emptyState}</p>
          </div>
        ) : (
          dateGroups.map((group) => (
            <TimelineSection
              key={group.label}
              dateLabel={group.label}
              items={group.items}
              language={language}
              copy={copy}
            />
          ))
        )}
      </div>

      <Footer copy={copy} />
    </AppShell>
  );
}
