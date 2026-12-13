"use client";

import { useMemo } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { Footer } from "@/components/layout/footer";
import { PageHero } from "@/components/layout/page-hero";
import type {
  CommandPaletteBoard,
  CommandPaletteInspiration,
} from "@/components/smoothui/command-palette";
import {
  resolveApiUrl,
  type Board,
  type InspirationListItem,
  type UILanguage,
} from "@/lib/api";
import type { CopyDictionary } from "@/lib/i18n";
import { AddBoardCard } from "./add-board-card";
import { BoardCard } from "./board-card";

export function CollectionsView({
  boards,
  items,
  language,
  copy,
}: {
  boards: Board[];
  items: InspirationListItem[];
  language: UILanguage;
  copy: CopyDictionary;
}) {
  const boardStats = useMemo(() => {
    return boards.map((board) => {
      const boardItems = items.filter((item) => item.board_id === board.id);
      const previewUrls = boardItems
        .slice(0, 3)
        .map((item) => resolveApiUrl(item.file_url))
        .filter(Boolean);

      return {
        board,
        count: boardItems.length,
        coverUrl: previewUrls[0] ?? null,
        previewUrls,
      };
    });
  }, [boards, items]);

  const unassigned = useMemo(
    () => items.filter((item) => !item.board_id),
    [items],
  );

  const unassignedPreviews = useMemo(
    () =>
      unassigned
        .slice(0, 3)
        .map((item) => resolveApiUrl(item.file_url))
        .filter(Boolean),
    [unassigned],
  );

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

  const paletteBoards = useMemo<CommandPaletteBoard[]>(
    () => boards.map((b) => ({ id: b.id, name: b.name })),
    [boards],
  );

  return (
    <AppShell
      copy={copy}
      language={language}
      inspirations={paletteInspirations}
      boards={paletteBoards}
    >
      <PageHero
        title={copy.heroCollectionsTitle}
        subtitle={copy.heroCollectionsSubtitle}
        actions={
          <span className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1 font-mono text-[11.5px] text-muted-foreground">
            <span>
              {boards.length} {copy.allBoardsCountLabel}
            </span>
            <span>·</span>
            <span>
              {items.length} {copy.itemsCountLabel}
            </span>
          </span>
        }
      />

      <div className="mx-auto w-full max-w-[1600px] min-w-0 px-4 py-4 sm:px-6 lg:px-8">
        {boardStats.length === 0 && unassigned.length === 0 ? (
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            <AddBoardCard copy={copy} />
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {boardStats.map(({ board, count, coverUrl, previewUrls }) => (
              <BoardCard
                key={board.id}
                name={board.name}
                count={count}
                coverUrl={coverUrl}
                previewUrls={previewUrls}
                href={`/inspirations?board=${board.id}`}
                copy={copy}
              />
            ))}

            {unassigned.length > 0 && (
              <BoardCard
                name={copy.noBoard}
                count={unassigned.length}
                coverUrl={unassignedPreviews[0] ?? null}
                previewUrls={unassignedPreviews}
                href="/inspirations"
                copy={copy}
              />
            )}

            <AddBoardCard copy={copy} />
          </div>
        )}
      </div>

      <Footer copy={copy} />
    </AppShell>
  );
}
