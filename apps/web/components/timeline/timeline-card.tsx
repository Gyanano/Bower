"use client";

import Link from "next/link";
import { resolveApiUrl, type InspirationListItem, type UILanguage } from "@/lib/api";
import type { CopyDictionary } from "@/lib/i18n";

export function TimelineCard({
  item,
  language,
  copy,
}: {
  item: InspirationListItem;
  language: UILanguage;
  copy: CopyDictionary;
}) {
  const tags = language === "en" ? item.analysis_tags_en : item.analysis_tags_zh;
  const title = item.title || item.original_filename || copy.unknown;

  return (
    <Link href={`/inspirations?selected=${item.id}`} className="group block min-w-0 outline-none">
      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs transition-[border-color,box-shadow] duration-150 group-hover:border-border-strong group-hover:shadow-md group-focus-visible:apple-ring">
        <div className="relative aspect-[4/3] overflow-hidden bg-muted/60">
          <img
            alt={title}
            src={resolveApiUrl(item.file_url)}
            loading="lazy"
            className="h-full w-full object-cover"
          />

          {tags.length > 0 && (
            <div className="pointer-events-none absolute inset-x-2.5 bottom-2.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
              <div className="apple-glass-dark flex flex-wrap gap-1 rounded-xl p-2">
                {tags.slice(0, 4).map((tag) => (
                  <span
                    key={tag}
                    className="rounded-full bg-white/12 px-2 py-0.5 text-[10.5px] font-medium text-white/90"
                  >
                    #{tag}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="min-w-0 px-3.5 py-2.5">
          <h3 className="truncate font-headline text-[13.5px] font-semibold tracking-tight text-foreground">
            {title}
          </h3>
          <p className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
            {item.board_name
              ? item.board_name
              : tags.length > 0
                ? `#${tags[0]}`
                : copy.analyzeReady}
          </p>
        </div>
      </div>
    </Link>
  );
}
