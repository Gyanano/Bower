"use client";

import { CalendarDays } from "lucide-react";
import type { InspirationListItem, UILanguage } from "@/lib/api";
import type { CopyDictionary } from "@/lib/i18n";
import { TimelineCard } from "./timeline-card";

export function TimelineSection({
  dateLabel,
  items,
  language,
  copy,
}: {
  dateLabel: string;
  items: InspirationListItem[];
  language: UILanguage;
  copy: CopyDictionary;
}) {
  return (
    <section className="relative mb-10 flex flex-col gap-4 md:flex-row md:gap-8">
      {/* Sticky Apple Chronological Date Rail */}
      <div className="shrink-0 md:w-44">
        <div className="sticky top-[78px] flex items-center justify-between gap-2 rounded-2xl border border-border bg-card/90 px-3.5 py-2.5 apple-shadow-card backdrop-blur-md md:flex-col md:items-start">
          <div className="flex items-center gap-2 text-foreground">
            <CalendarDays className="size-4 text-primary" />
            <span className="font-headline text-[14px] font-semibold tracking-tight">
              {dateLabel}
            </span>
          </div>
          <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
            {items.length} {copy.itemsCountLabel}
          </span>
        </div>
      </div>

      {/* Cards Grid */}
      <div className="min-w-0 flex-1">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {items.map((item) => (
            <TimelineCard
              key={item.id}
              item={item}
              language={language}
              copy={copy}
            />
          ))}
        </div>
      </div>
    </section>
  );
}
