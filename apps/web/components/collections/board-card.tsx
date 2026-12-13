"use client";

import Link from "next/link";
import { FolderKanban } from "lucide-react";
import type { CopyDictionary } from "@/lib/i18n";

export function BoardCard({
  name,
  count,
  coverUrl,
  previewUrls,
  href,
  copy,
}: {
  name: string;
  count: number;
  coverUrl: string | null;
  previewUrls?: string[];
  href: string;
  copy: CopyDictionary;
}) {
  const thumbnails =
    previewUrls && previewUrls.length > 0
      ? previewUrls.slice(0, 3)
      : coverUrl
        ? [coverUrl]
        : [];

  return (
    <Link href={href} className="group flex h-full min-w-0 flex-col outline-none">
      <div className="flex h-full flex-col overflow-hidden rounded-[1.25rem] border border-border bg-card shadow-xs transition-[border-color,box-shadow] duration-150 group-hover:border-border-strong group-hover:shadow-md group-focus-visible:apple-ring">
        <div className="relative aspect-[4/3] w-full shrink-0 overflow-hidden bg-surface">
          {thumbnails.length >= 3 ? (
            <div className="grid h-full w-full grid-cols-3 gap-0.5">
              <div className="col-span-2 h-full overflow-hidden bg-muted">
                <img
                  alt={name}
                  src={thumbnails[0]}
                  className="h-full w-full object-cover"
                />
              </div>
              <div className="grid h-full grid-rows-2 gap-0.5">
                <div className="overflow-hidden bg-muted">
                  <img
                    alt=""
                    src={thumbnails[1]}
                    className="h-full w-full object-cover"
                  />
                </div>
                <div className="overflow-hidden bg-muted">
                  <img
                    alt=""
                    src={thumbnails[2]}
                    className="h-full w-full object-cover"
                  />
                </div>
              </div>
            </div>
          ) : thumbnails.length > 0 ? (
            <img
              alt={name}
              src={thumbnails[0]}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-surface text-muted-foreground/60">
              <FolderKanban className="size-7 stroke-[1.6]" />
              <span className="text-[12px] font-medium">
                {copy.emptyBoardLabel}
              </span>
            </div>
          )}

          <div className="apple-glass-dark absolute right-2.5 bottom-2.5 rounded-full px-2.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-white">
            {count}
          </div>
        </div>

        <div className="flex min-h-[46px] min-w-0 shrink-0 items-center justify-between gap-2 px-4 py-3">
          <h3 className="min-w-0 flex-1 truncate font-headline text-[14.5px] font-semibold tracking-tight text-foreground">
            {name}
          </h3>
          <span className="shrink-0 text-[11.5px] text-muted-foreground">
            {count} {copy.itemsCountLabel}
          </span>
        </div>
      </div>
    </Link>
  );
}
