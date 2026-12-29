import type {
  CatalogDetailRecord,
  CatalogItem,
  CatalogMediaResult,
  CatalogStatus,
} from "@bower/shared";
import { getOfficialCopy } from "@bower/shared";
import * as React from "react";
import { getHostBridge, hasHostBridge } from "@/lib/host-bridge";
import { BoundedLruCache } from "@/lib/lru-cache";

export type OfflineGalleryState = "offline" | "unavailable" | "first-run";

export interface OfflineEffectsGalleryProps {
  status: CatalogStatus;
  online: boolean;
  /** Explicit degraded state when not just offline; defaults from online/status. */
  forcedState?: OfflineGalleryState;
  locale?: "zh" | "en" | "ja";
  initialSlug?: string | null;
  showReconnectedBanner?: boolean;
  suppressStateBanner?: boolean;
  onRetry: () => void;
  onOpenLocalVault?: () => void;
  onBackOnline?: () => void;
  onBusyChange?: (busy: boolean) => void;
  mediaLoader?: (slug: string, kind: "cover" | "video") => Promise<CatalogMediaResult | null>;
  detailLoader?: (slug: string) => Promise<CatalogDetailRecord | null>;
}

export const OFFLINE_GALLERY_BATCH_SIZE = 12;
export const OFFLINE_MEDIA_URL_CACHE_LIMIT = 48;

export interface CatalogFilterState {
  category: string;
  style: string;
  query: string;
}

export function filterCatalogItems(
  items: readonly CatalogItem[],
  filter: CatalogFilterState,
  locale: "zh" | "en" | "ja" = "zh",
): CatalogItem[] {
  const query = filter.query.trim().toLowerCase();
  return items.filter((item) => {
    if (filter.category && filter.category !== "all") {
      if (filter.category === "pick") {
        if (!item.pick) return false;
      } else if (item.category !== filter.category) {
        return false;
      }
    }
    if (filter.style && item.style !== filter.style) return false;
    if (!query) return true;
    const haystack = [
      item.id,
      item.title.zh,
      item.title.en,
      item.title.ja,
      locale === "zh" ? item.title.zh : locale === "en" ? item.title.en : item.title.ja,
      item.category,
      item.style ?? "",
    ]
      .join("\n")
      .toLowerCase();
    return haystack.includes(query);
  });
}

export function resolveOfflineGalleryState(
  status: CatalogStatus,
  online: boolean,
  forcedState?: OfflineGalleryState,
): OfflineGalleryState {
  if (!status.snapshot) return "first-run";
  if (forcedState) return forcedState;
  if (!online) return "offline";
  return "unavailable";
}

export function nextOfflineBatchCount(current: number, total: number): number {
  return Math.min(total, current + OFFLINE_GALLERY_BATCH_SIZE);
}

export interface OfflineGalleryBusyInput {
  category: string;
  style: string;
  query: string;
  openSlug: string | null;
  searchFocused: boolean;
  searchComposing: boolean;
}

export function computeOfflineGalleryBusy(input: OfflineGalleryBusyInput): boolean {
  return (
    input.category !== "all" ||
    input.style !== "" ||
    input.query.trim() !== "" ||
    input.openSlug !== null ||
    input.searchFocused ||
    input.searchComposing
  );
}

function defaultMediaLoader(
  slug: string,
  kind: "cover" | "video",
): Promise<CatalogMediaResult | null> {
  if (!hasHostBridge()) return Promise.resolve(null);
  return getHostBridge()
    .catalog.getMedia({ slug, kind })
    .catch(() => null);
}

function defaultDetailLoader(slug: string): Promise<CatalogDetailRecord | null> {
  if (!hasHostBridge()) return Promise.resolve(null);
  return getHostBridge()
    .catalog.getDetail({ slug })
    .catch(() => null);
}

function bytesToBlobUrl(result: CatalogMediaResult): string | null {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return null;
  const bytes = result.bytes instanceof Uint8Array ? result.bytes : new Uint8Array(result.bytes);
  const blob = new Blob([bytes], { type: result.contentType });
  return URL.createObjectURL(blob);
}

function revokeObjectUrl(url: string): void {
  if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(url);
  }
}

interface CachedMediaEntry {
  key: string;
  url: string;
  refs: number;
  evicted: boolean;
}

export interface OfflineMediaUrlLease {
  url: string;
  release: () => void;
}

const mediaUrlCache = new BoundedLruCache<string, CachedMediaEntry>({
  maxEntries: OFFLINE_MEDIA_URL_CACHE_LIMIT,
  onEvict: (entry) => {
    entry.evicted = true;
    if (entry.refs <= 0) revokeObjectUrl(entry.url);
  },
});

const pendingMedia = new Map<string, Promise<string | null>>();

function makeMediaLease(entry: CachedMediaEntry): OfflineMediaUrlLease {
  let released = false;
  return {
    url: entry.url,
    release() {
      if (released) return;
      released = true;
      entry.refs = Math.max(0, entry.refs - 1);
      if (entry.refs > 0) return;
      if (entry.evicted) {
        revokeObjectUrl(entry.url);
        return;
      }
      // Drop the unreferenced entry and revoke immediately; a later mount re-resolves it.
      if (!mediaUrlCache.delete(entry.key)) revokeObjectUrl(entry.url);
    },
  };
}

/**
 * Resolve and retain a Blob URL for a cached media entry. The returned lease must be released
 * when the consuming component unmounts or switches media; mounted leases are never revoked by
 * LRU eviction (only unreferenced entries are revoked immediately, referenced ones on release).
 */
export async function acquireOfflineMediaUrl(
  loader: (slug: string, kind: "cover" | "video") => Promise<CatalogMediaResult | null>,
  slug: string,
  kind: "cover" | "video",
  bust = "0",
): Promise<OfflineMediaUrlLease | null> {
  const key = `${bust}:${slug}:${kind}`;
  const cached = mediaUrlCache.get(key);
  if (cached) {
    cached.refs += 1;
    return makeMediaLease(cached);
  }
  let pending = pendingMedia.get(key);
  if (!pending) {
    pending = (async () => {
      const result = await loader(slug, kind).catch(() => null);
      if (!result) return null;
      return bytesToBlobUrl(result);
    })().finally(() => {
      pendingMedia.delete(key);
    });
    pendingMedia.set(key, pending);
  }
  const url = await pending;
  if (!url) return null;
  let entry = mediaUrlCache.get(key);
  if (!entry) {
    entry = { key, url, refs: 0, evicted: false };
    mediaUrlCache.set(key, entry);
  } else if (entry.url !== url) {
    revokeObjectUrl(url);
  }
  entry.refs += 1;
  return makeMediaLease(entry);
}

export function resetOfflineMediaUrlCacheForTest(): void {
  mediaUrlCache.clear();
  pendingMedia.clear();
}

export function offlineMediaUrlCacheSizeForTest(): number {
  return mediaUrlCache.size;
}

function MediaView({
  slug,
  kind,
  loader,
  label,
  retryToken = 0,
  onFailed,
}: {
  slug: string;
  kind: "cover" | "video";
  loader: (slug: string, kind: "cover" | "video") => Promise<CatalogMediaResult | null>;
  label: string;
  retryToken?: number;
  onFailed?: () => void;
}): React.ReactElement | null {
  const [url, setUrl] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [bust, setBust] = React.useState(0);
  const onFailedRef = React.useRef(onFailed);
  onFailedRef.current = onFailed;
  React.useEffect(() => {
    let active = true;
    let lease: OfflineMediaUrlLease | null = null;
    setFailed(false);
    setUrl(null);
    void acquireOfflineMediaUrl(loader, slug, kind, `${retryToken}:${bust}`).then((resolved) => {
      if (!active) {
        resolved?.release();
        return;
      }
      if (resolved) {
        lease = resolved;
        setUrl(resolved.url);
      } else {
        setFailed(true);
        onFailedRef.current?.();
      }
    });
    return () => {
      active = false;
      lease?.release();
    };
  }, [bust, kind, loader, retryToken, slug]);
  const handleError = () => {
    if (onFailedRef.current) {
      onFailedRef.current();
    } else {
      setFailed(true);
    }
  };
  if (failed) {
    if (onFailed) return null;
    return (
      <button
        type="button"
        className="offline-card__retry"
        onClick={(event) => {
          event.stopPropagation();
          setBust((value) => value + 1);
        }}
      >
        {label}
      </button>
    );
  }
  if (!url) {
    return <span className="offline-card__placeholder" aria-hidden="true" />;
  }
  if (kind === "video") {
    return (
      // biome-ignore lint/a11y/useMediaCaption: cached official demo previews are silent visual-only clips without caption tracks
      <video
        className="offline-detail__video"
        src={url}
        poster={undefined}
        controls
        playsInline
        preload="metadata"
        onError={handleError}
      />
    );
  }
  return (
    <img className="offline-card__cover" src={url} alt="" draggable={false} onError={handleError} />
  );
}

function categoryEntries(
  categories: Record<string, { zh: string; en: string; ja: string }>,
  locale: "zh" | "en" | "ja",
): Array<{ id: string; label: string }> {
  const order = Object.keys(categories);
  if (!order.includes("all")) order.unshift("all");
  return order.map((id) => {
    const labels = categories[id];
    const label = labels
      ? labels[locale] || labels.zh
      : id === "all"
        ? locale === "en"
          ? "All"
          : locale === "ja"
            ? "すべて"
            : "全部"
        : id;
    return { id, label };
  });
}

function styleEntries(
  styles: CatalogStatus["snapshot"] extends infer S
    ? S extends { styles: infer T }
      ? T
      : never
    : never,
  locale: "zh" | "en" | "ja",
): Array<{ id: string; label: string }> {
  if (!Array.isArray(styles)) return [];
  return styles.map((entry) => {
    const labels = entry.labels;
    return { id: entry.id, label: labels[locale] || labels.zh };
  });
}

export function OfflineEffectsGallery({
  status,
  online,
  forcedState,
  locale = "zh",
  initialSlug,
  showReconnectedBanner,
  suppressStateBanner,
  onRetry,
  onOpenLocalVault,
  onBackOnline,
  onBusyChange,
  mediaLoader = defaultMediaLoader,
  detailLoader = defaultDetailLoader,
}: OfflineEffectsGalleryProps): React.ReactElement {
  const copy = getOfficialCopy(locale);
  const snapshot = status.snapshot;
  const galleryState = resolveOfflineGalleryState(status, online, forcedState);
  const [category, setCategory] = React.useState("all");
  const [style, setStyle] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [visibleCount, setVisibleCount] = React.useState(OFFLINE_GALLERY_BATCH_SIZE);
  const [openSlug, setOpenSlug] = React.useState<string | null>(initialSlug ?? null);
  const [detailRecord, setDetailRecord] = React.useState<CatalogDetailRecord | null>(null);
  const [detailError, setDetailError] = React.useState(false);
  const [styleNotice, setStyleNotice] = React.useState(false);
  const [videoFailed, setVideoFailed] = React.useState(false);
  const [retryNonce, setRetryNonce] = React.useState(0);
  const [searchFocused, setSearchFocused] = React.useState(false);
  const [searchComposing, setSearchComposing] = React.useState(false);

  const detailLoaderRef = React.useRef(detailLoader);
  detailLoaderRef.current = detailLoader;
  const onBusyChangeRef = React.useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;

  const catalogHash = snapshot?.catalogHash ?? "";
  const selectedSlug = openSlug ?? "";
  const itemPresent = selectedSlug
    ? Boolean(snapshot?.items.some((item) => item.id === selectedSlug))
    : false;
  const initialSlugPresent = initialSlug
    ? Boolean(snapshot?.items.some((item) => item.id === initialSlug))
    : false;

  const styles = snapshot?.styles ?? [];
  const styleOptions = styleEntries(styles, locale);
  const categoryOptions = categoryEntries(snapshot?.categories ?? {}, locale);

  React.useEffect(() => {
    if (style && !styleOptions.some((entry) => entry.id === style)) {
      setStyle("");
      setStyleNotice(true);
    }
  }, [style, styleOptions]);

  React.useEffect(() => {
    if (!initialSlug || !initialSlugPresent) return;
    setOpenSlug(initialSlug);
  }, [initialSlug, initialSlugPresent]);

  const filtered = React.useMemo(
    () => filterCatalogItems(snapshot?.items ?? [], { category, style, query }, locale),
    [category, locale, query, snapshot, style],
  );
  const shown = filtered.slice(0, visibleCount);
  const remaining = Math.max(0, filtered.length - shown.length);
  const filterKey = `${category}\u0000${style}\u0000${query}`;
  const lastFilterRef = React.useRef(filterKey);
  if (lastFilterRef.current !== filterKey) {
    lastFilterRef.current = filterKey;
    setVisibleCount(OFFLINE_GALLERY_BATCH_SIZE);
  }

  const openItem = selectedSlug
    ? (snapshot?.items.find((item) => item.id === selectedSlug) ?? null)
    : null;

  React.useEffect(() => {
    const busy = computeOfflineGalleryBusy({
      category,
      style,
      query,
      openSlug,
      searchFocused,
      searchComposing,
    });
    onBusyChangeRef.current?.(busy);
  }, [category, openSlug, query, searchComposing, searchFocused, style]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only on catalog-version or selected-slug change, never on status snapshot object identity changes
  React.useEffect(() => {
    setDetailRecord(null);
    setDetailError(false);
    setVideoFailed(false);
  }, [catalogHash, selectedSlug]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload detail only on stable catalog-version/slug/presence or explicit retry nonce changes
  React.useEffect(() => {
    if (!selectedSlug || !catalogHash) return;
    if (!itemPresent) {
      setOpenSlug(null);
      return;
    }
    let active = true;
    setDetailError(false);
    void detailLoaderRef
      .current(selectedSlug)
      .then((record) => {
        if (!active) return;
        if (record) {
          setDetailRecord(record);
          setDetailError(false);
        } else {
          setDetailRecord(null);
          setDetailError(true);
        }
      })
      .catch(() => {
        if (!active) return;
        setDetailRecord(null);
        setDetailError(true);
      });
    return () => {
      active = false;
    };
  }, [catalogHash, itemPresent, retryNonce, selectedSlug]);

  const retryDetailAndMedia = () => {
    setDetailError(false);
    setVideoFailed(false);
    setRetryNonce((value) => value + 1);
  };

  if (galleryState === "first-run" || !snapshot) {
    return (
      <section
        className="official-offline official-offline--first-run"
        data-testid="official-offline-gallery"
        data-state="first-run"
        aria-label={copy.offlineGallery}
      >
        <div className="official-offline__empty">
          <h2>{copy.firstRunNoCache}</h2>
          <p>{copy.missingFirstRunDetail}</p>
          <div className="official-offline__actions">
            <button type="button" className="homechip" onClick={onRetry}>
              {copy.retry}
            </button>
            {onOpenLocalVault ? (
              <button type="button" className="homechip" onClick={onOpenLocalVault}>
                {copy.openLocalVault}
              </button>
            ) : null}
          </div>
        </div>
      </section>
    );
  }

  const bannerText = galleryState === "offline" ? copy.offlinePreview : copy.unavailableWithCache;
  const coverOnlyNote =
    openItem && !openItem.hasDemo ? copy.noVideoCoverOnly : copy.videoUnavailable;

  return (
    <section
      className="official-offline"
      data-testid="official-offline-gallery"
      data-state={galleryState}
      aria-label={copy.offlineGallery}
    >
      {suppressStateBanner ? null : (
        <div
          className="official-offline__banner"
          role="status"
          data-testid="official-offline-banner"
        >
          <span>{bannerText}</span>
          {galleryState === "unavailable" ? (
            <button type="button" className="homechip" onClick={onRetry}>
              {copy.retry}
            </button>
          ) : null}
        </div>
      )}
      {showReconnectedBanner ? (
        <div
          className="official-offline__reconnect"
          role="status"
          data-testid="official-reconnected-banner"
        >
          <span>{copy.reconnected}</span>
          <button type="button" className="homechip" onClick={onBackOnline}>
            {copy.backToOnlinePreview}
          </button>
        </div>
      ) : null}
      {styleNotice ? (
        <div className="official-offline__notice" role="status">
          <span>{copy.invalidStyleRemoved}</span>
          <button type="button" className="textbtn" onClick={() => setStyleNotice(false)}>
            ×
          </button>
        </div>
      ) : null}
      <header className="official-offline__toolbar">
        <span className="official-offline__badge">{copy.readOnlyBadge}</span>
        <label className="official-offline__select">
          <span>{copy.categoryLabel}</span>
          <select
            aria-label={copy.categoryLabel}
            value={category}
            onChange={(event) => {
              setCategory(event.target.value);
              if (event.target.value) setOpenSlug(null);
            }}
          >
            {categoryOptions.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.id === "all" ? copy.allCategories : entry.label}
              </option>
            ))}
          </select>
        </label>
        {styleOptions.length > 0 ? (
          <label className="official-offline__select">
            <span>{copy.styleLabel}</span>
            <select
              aria-label={copy.styleLabel}
              value={style}
              onChange={(event) => {
                setStyle(event.target.value);
                setOpenSlug(null);
              }}
            >
              <option value="">{copy.allStyles}</option>
              {styleOptions.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {style ? (
          <button type="button" className="textbtn" onClick={() => setStyle("")}>
            {copy.clearStyle}
          </button>
        ) : null}
        <input
          type="search"
          className="official-offline__search"
          aria-label="搜索离线特效"
          placeholder="搜索已缓存的特效"
          value={query}
          onFocus={() => setSearchFocused(true)}
          onBlur={() => {
            setSearchFocused(false);
          }}
          onCompositionStart={() => setSearchComposing(true)}
          onCompositionEnd={() => setSearchComposing(false)}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpenSlug(null);
          }}
        />
        <span className="official-offline__count">
          {filtered.length}/{snapshot.total}
        </span>
      </header>
      <p className="official-offline__hint">{copy.offlineDisabledHint}</p>
      {openItem ? (
        <div className="official-offline__detail" data-testid="official-offline-detail">
          <div className="official-offline__detailbar">
            <button
              type="button"
              className="homechip"
              onClick={() => setOpenSlug(null)}
              aria-label="返回离线画廊"
            >
              ← {copy.offlineGallery}
            </button>
            <h2>
              {openItem.title[locale] || openItem.title.zh}
              <span>{openItem.style ?? ""}</span>
            </h2>
          </div>
          <div className="official-offline__media">
            {openItem.hasDemo && !videoFailed ? (
              <MediaView
                key={`${openItem.id}:video:${retryNonce}`}
                slug={openItem.id}
                kind="video"
                loader={mediaLoader}
                label={coverOnlyNote}
                retryToken={retryNonce}
                onFailed={() => setVideoFailed(true)}
              />
            ) : null}
            {!openItem.hasDemo || videoFailed ? (
              <div className="official-offline__cover-only" data-testid="offline-cover-only">
                <MediaView
                  key={`${openItem.id}:cover:${retryNonce}`}
                  slug={openItem.id}
                  kind="cover"
                  loader={mediaLoader}
                  label={copy.cardLoadFailed}
                  retryToken={retryNonce}
                />
                <p>{coverOnlyNote}</p>
                {openItem.hasDemo && videoFailed ? (
                  <button
                    type="button"
                    className="homechip"
                    data-testid="offline-retry-video"
                    onClick={retryDetailAndMedia}
                  >
                    {copy.retry}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="official-offline__meta">
            <p>
              {detailRecord?.detail.description?.[locale] ??
                detailRecord?.detail.description?.zh ??
                openItem.title[locale] ??
                openItem.title.zh}
            </p>
            <p className="official-offline__access">
              {detailRecord?.detail.access?.[locale] ?? detailRecord?.detail.access?.zh ?? ""}
            </p>
            {detailError ? (
              <p className="official-offline__hint">
                {copy.offlineDisabledHint}{" "}
                <button
                  type="button"
                  className="homechip"
                  data-testid="offline-retry-detail"
                  onClick={retryDetailAndMedia}
                >
                  {copy.retry}
                </button>
              </p>
            ) : null}
            {detailRecord && Object.keys(detailRecord.detail.controls ?? {}).length > 0 ? (
              <ul className="official-offline__controls">
                {Object.entries(detailRecord.detail.controls).map(([key, control]) => (
                  <li key={key}>
                    <span>{control.label[locale] || control.label.zh}</span>
                    <code>
                      {String(control.default)}
                      {control.unit ?? ""}
                    </code>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      ) : shown.length > 0 ? (
        <div className="gallery official-offline__gallery">
          {/* biome-ignore lint/a11y/useSemanticElements: grid uses role=list so cards remain article semantics with role=listitem */}
          <div
            className="gallery__grid official-offline__grid"
            role="list"
            data-testid="official-offline-grid"
            data-total={filtered.length}
            data-loaded={shown.length}
          >
            {shown.map((item) => (
              // biome-ignore lint/a11y/useSemanticElements: article card remains an article with role=listitem inside the role=list grid
              <article
                key={item.id}
                className="fxcard offline-card"
                role="listitem"
                data-offline-slug={item.id}
              >
                <div className="fxcard__stage offline-card__stage">
                  <MediaView
                    slug={item.id}
                    kind="cover"
                    loader={mediaLoader}
                    label={copy.cardLoadFailed}
                  />
                </div>
                <button
                  type="button"
                  className="fxcard__hit"
                  aria-label={`打开 ${item.title[locale] || item.title.zh}`}
                  onClick={() => setOpenSlug(item.id)}
                />
                <div className="fxcard__cap">
                  <b>{item.title[locale] || item.title.zh}</b>
                  <span>{item.style ?? item.category}</span>
                  <em>{item.hasDemo ? "Video" : "Cover"}</em>
                </div>
              </article>
            ))}
          </div>
          {remaining > 0 ? (
            <div className="gallery__more">
              <button
                type="button"
                className="homechip"
                data-testid="offline-load-more"
                onClick={() =>
                  setVisibleCount((current) => nextOfflineBatchCount(current, filtered.length))
                }
              >
                {copy.loadMore(remaining)}
              </button>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="official-offline__empty">
          <h2>{copy.noResults}</h2>
          <div className="official-offline__actions">
            <button
              type="button"
              className="homechip"
              onClick={() => {
                setCategory("all");
                setStyle("");
                setQuery("");
              }}
            >
              {copy.retry}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
