import * as React from "react";
import { FableEffectInstance } from "@/components/effects/fable/FableEffectInstance";
import { clamp } from "@/components/fable/fable-color";
import { FABLE_EFFECTS } from "@/components/fable/fable-effects";
import { fuzzyMatchFields } from "@/components/fable/fable-fuzzy";
import { Dialog, Icon } from "@/components/fable/fable-ui";

export interface FablePaletteAsset {
  id: string;
  title: string;
  meta: string;
  tags: readonly string[];
  source?: string | null;
  thumbUrl: string;
  previewUrl?: string;
  aspect?: number;
}

export interface FablePaletteEffect {
  id: string;
  name: string;
  categoryLabel: string;
  description?: string;
}

export interface FablePaletteFolder {
  slug: string;
  name: string;
  parentId?: string | null;
}

export interface FablePaletteTag {
  name: string;
  count: number;
}

export interface FablePaletteTaste {
  slug: string;
  name: string;
  summary?: string;
}

export interface FablePaletteCommand {
  id: string;
  icon: string;
  name: string;
  hint?: string;
  keywords?: string;
  run: () => void;
}

export interface FableCommandPaletteProps {
  onClose: () => void;
  commands: readonly FablePaletteCommand[];
  recentAssets: readonly FablePaletteAsset[];
  assets: readonly FablePaletteAsset[];
  effects?: readonly FablePaletteEffect[];
  folders?: readonly FablePaletteFolder[];
  tags?: readonly FablePaletteTag[];
  tastes?: readonly FablePaletteTaste[];
  onOpenAsset: (id: string) => void;
  onTogglePick?: (id: string) => void;
  onSearchVault: (query: string) => void;
  onOpenEffect: (id: string) => void;
  onOpenFolder: (slug: string) => void;
  onFilterTag: (name: string) => void;
  onOpenTaste?: (slug: string) => void;
  /** Optional initial query, primarily for deterministic tests / deep links. */
  initialQuery?: string;
}

type PaletteItem =
  | {
      type: "command";
      id: string;
      icon: string;
      name: string;
      hint?: string;
      run: () => void;
    }
  | {
      type: "asset";
      id: string;
      name: string;
      meta: string;
      asset: FablePaletteAsset;
      run: () => void;
      togglePick?: () => void;
    }
  | {
      type: "effect";
      id: string;
      name: string;
      meta: string;
      effect: FablePaletteEffect;
      run: () => void;
    }
  | { type: "folder"; id: string; name: string; meta: string; run: () => void }
  | { type: "tag"; id: string; name: string; meta: string; run: () => void }
  | { type: "taste"; id: string; name: string; meta: string; run: () => void };

const DEFAULT_EFFECTS: readonly FablePaletteEffect[] = FABLE_EFFECTS.map((effect) => ({
  id: effect.id,
  name: effect.name,
  categoryLabel: effect.cat,
}));

export function FableCommandPalette({
  onClose,
  commands,
  recentAssets,
  assets,
  effects = DEFAULT_EFFECTS,
  folders = [],
  tags = [],
  tastes = [],
  onOpenAsset,
  onTogglePick,
  onSearchVault,
  onOpenEffect,
  onOpenFolder,
  onFilterTag,
  onOpenTaste,
  initialQuery = "",
}: FableCommandPaletteProps): React.ReactElement {
  const [query, setQuery] = React.useState(initialQuery);
  const [index, setIndex] = React.useState(0);
  const listRef = React.useRef<HTMLDivElement>(null);
  const trimmed = query.trim();
  const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform || "");
  const mod = isMac ? "⌘" : "Ctrl+";

  const groups = React.useMemo<Array<readonly [string, PaletteItem[]]>>(() => {
    const assetItem = (asset: FablePaletteAsset): PaletteItem => ({
      type: "asset",
      id: asset.id,
      name: asset.title,
      meta: asset.meta,
      asset,
      run: () => onOpenAsset(asset.id),
      togglePick: onTogglePick ? () => onTogglePick(asset.id) : undefined,
    });
    const commandItem = (command: FablePaletteCommand): PaletteItem => ({
      type: "command",
      id: command.id,
      icon: command.icon,
      name: command.name,
      hint: command.hint,
      run: command.run,
    });
    if (!trimmed) {
      const emptyGroups: Array<readonly [string, PaletteItem[]]> = [];
      const commandItems = commands.slice(0, 7).map(commandItem);
      if (commandItems.length > 0) emptyGroups.push(["操作", commandItems]);
      const recentItems = recentAssets.slice(0, 5).map(assetItem);
      if (recentItems.length > 0) emptyGroups.push(["最近收进来", recentItems]);
      return emptyGroups;
    }

    const rank = <T,>(list: readonly T[], fields: (item: T) => readonly string[]): T[] =>
      list
        .map((item) => ({ item, score: fuzzyMatchFields(trimmed, fields(item)) }))
        .filter((entry) => Number.isFinite(entry.score))
        .sort((a, b) => a.score - b.score)
        .map((entry) => entry.item);

    const foundAssets = rank(assets, (asset) => [
      asset.title,
      asset.meta,
      asset.tags.join(" "),
      asset.source ?? "",
    ]);
    const assetItems: PaletteItem[] = foundAssets.slice(0, 6).map(assetItem);
    if (foundAssets.length > 1) {
      assetItems.push({
        type: "command",
        id: "on-wall",
        icon: "all",
        name: `在素材墙里看这 ${foundAssets.length} 张`,
        run: () => onSearchVault(trimmed),
      });
    }
    const effectItems: PaletteItem[] = rank(effects, (effect) => [
      effect.name,
      effect.id,
      effect.categoryLabel,
      effect.description ?? "",
    ])
      .slice(0, 5)
      .map((effect) => ({
        type: "effect",
        id: effect.id,
        name: effect.name,
        meta: effect.categoryLabel,
        effect,
        run: () => onOpenEffect(effect.id),
      }));
    const folderItems: PaletteItem[] = rank(folders, (folder) => [folder.name, folder.slug])
      .slice(0, 3)
      .map((folder) => ({
        type: "folder",
        id: folder.slug,
        name: folder.name,
        meta: "文件夹",
        run: () => onOpenFolder(folder.slug),
      }));
    const tagItems: PaletteItem[] = rank(tags, (tag) => [tag.name])
      .slice(0, 3)
      .map((tag) => ({
        type: "tag",
        id: tag.name,
        name: tag.name,
        meta: `${tag.count} 张`,
        run: () => onFilterTag(tag.name),
      }));
    const tasteItems: PaletteItem[] = rank(tastes, (taste) => [taste.name, taste.summary ?? ""])
      .slice(0, 3)
      .map((taste) => ({
        type: "taste",
        id: taste.slug,
        name: taste.name,
        meta: "Taste DNA",
        run: () => onOpenTaste?.(taste.slug),
      }));
    const commandItems: PaletteItem[] = rank(commands, (command) => [
      command.name,
      command.keywords ?? "",
      command.hint ?? "",
    ])
      .slice(0, 6)
      .map(commandItem);
    const result: Array<readonly [string, PaletteItem[]]> = [
      ["素材", assetItems],
      ["特效", effectItems],
      ["文件夹", folderItems],
      ["标签", tagItems],
      ["Taste DNA", tasteItems],
      ["操作", commandItems],
    ];
    return result.filter(([, items]) => items.length > 0);
  }, [
    assets,
    commands,
    effects,
    folders,
    onFilterTag,
    onOpenAsset,
    onOpenEffect,
    onOpenFolder,
    onOpenTaste,
    onSearchVault,
    onTogglePick,
    recentAssets,
    tags,
    tastes,
    trimmed,
  ]);

  const flat = React.useMemo(() => groups.flatMap(([, items]) => items), [groups]);
  const safeIndex = flat.length > 0 ? Math.min(index, flat.length - 1) : 0;
  const current = flat[safeIndex];
  let counter = -1;

  React.useEffect(() => {
    if (safeIndex < 0) return;
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [safeIndex]);

  const run = (item: PaletteItem | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setIndex((value) => {
        if (flat.length === 0) return 0;
        return (value + (event.key === "ArrowDown" ? 1 : -1) + flat.length) % flat.length;
      });
      return;
    }
    if (event.key === "Enter" && !event.nativeEvent.isComposing && current) {
      event.preventDefault();
      if ((event.metaKey || event.ctrlKey) && current.type === "asset") {
        current.togglePick?.();
        return;
      }
      run(current);
    }
  };

  const renderItem = (item: PaletteItem, itemIndex: number) => (
    // biome-ignore lint/a11y/useFocusableInteractive: focus stays on the combobox input; options use aria-activedescendant
    // biome-ignore lint/a11y/noStaticElementInteractions: ARIA listbox option uses pointer hover to move the active option
    // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard navigation is handled by the combobox input
    <div
      key={`${item.type}-${item.id}`}
      id={`fable-cmdk-${itemIndex}`}
      role="option"
      aria-selected={itemIndex === safeIndex}
      className="cmdk__item"
      onPointerMove={() => itemIndex !== safeIndex && setIndex(itemIndex)}
      onClick={() => run(item)}
    >
      {item.type === "asset" ? (
        <span className="cmdk__thumb">
          <img src={item.asset.thumbUrl} alt="" draggable={false} loading="lazy" />
        </span>
      ) : (
        <Icon
          name={
            item.type === "command"
              ? item.icon
              : item.type === "folder"
                ? "folder"
                : item.type === "taste"
                  ? "dna"
                  : item.type === "tag"
                    ? "untagged"
                    : "motion"
          }
        />
      )}
      <span className="cmdk__name">{item.name}</span>
      {item.type !== "command" && item.meta && <span className="cmdk__meta">{item.meta}</span>}
      {item.type === "command" && item.hint && <kbd>{item.hint}</kbd>}
    </div>
  );

  return (
    <Dialog title="命令面板" className="cmdk" onClose={onClose}>
      <div className="cmdk__input">
        <Icon name="search" />
        <input
          data-autofocus
          role="combobox"
          aria-expanded="true"
          aria-controls="cmdk-list"
          aria-activedescendant={current ? `fable-cmdk-${safeIndex}` : undefined}
          aria-label="搜素材、特效、命令"
          placeholder="搜素材、特效、命令"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setIndex(0);
          }}
          onKeyDown={onInputKeyDown}
        />
      </div>
      <div className="cmdk__body">
        <div className="cmdk__list" id="cmdk-list" role="listbox" ref={listRef}>
          {groups.map(([title, items]) => (
            // biome-ignore lint/a11y/useSemanticElements: ARIA combobox listbox groups stay divs inside role=listbox
            <div key={title} role="group" aria-label={title}>
              <h3>{title}</h3>
              {items.map((item) => {
                counter += 1;
                return renderItem(item, counter);
              })}
            </div>
          ))}
          {flat.length === 0 && (
            <div className="cmdk__none">没有叫「{query}」的素材、特效或命令。</div>
          )}
        </div>
        {current && <PalettePreview item={current} />}
      </div>
      <footer className="cmdk__foot">
        <span>
          <kbd>↑↓</kbd>选择
        </span>
        <span>
          <kbd>↵</kbd>
          {current?.type === "command" ? "执行" : "打开"}
        </span>
        {current?.type === "asset" && (
          <span>
            <kbd>{mod}↵</kbd>选片
          </span>
        )}
        <span>
          <kbd>esc</kbd>关闭
        </span>
      </footer>
    </Dialog>
  );
}

function PalettePreview({ item }: { item: PaletteItem }): React.ReactElement | null {
  if (item.type === "asset") {
    const asset = item.asset;
    const aspect = clamp(asset.aspect ?? 1.5, 0.8, 1.7);
    return (
      <div className="cmdk__preview">
        <div className="cmdk__frame" style={{ aspectRatio: String(aspect) }}>
          <img src={asset.previewUrl ?? asset.thumbUrl} alt="" draggable={false} />
        </div>
        <p>{asset.tags.length > 0 ? asset.tags.join("，") : "无标签"}</p>
        <p>{asset.source || asset.meta}</p>
      </div>
    );
  }
  if (item.type === "effect") {
    const effect = FABLE_EFFECTS.find((entry) => entry.id === item.effect.id);
    return (
      <div className="cmdk__preview">
        <div className="cmdk__frame cmdk__frame--fx">
          <FableEffectInstance
            key={item.effect.id}
            effectId={item.effect.id}
            width={244}
            height={166}
            mode="gallery"
            demo
          />
        </div>
        <p>
          {item.effect.description ??
            effect?.params.map((param) => param.label).join("，") ??
            "无参数"}
        </p>
      </div>
    );
  }
  return null;
}
