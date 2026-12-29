import {
  type CatalogStatus,
  getOfficialCopy,
  type OfficialLocale,
  type OfficialViewState,
  resolveOfficialViewVisibility,
} from "@bower/shared";
import * as React from "react";
import { cx } from "@/components/fable/fable-color";
import {
  type LoadMySubmissions,
  MySubmissions,
  useMySubmissions,
} from "@/components/fable/MySubmissions";
import { OfflineEffectsGallery } from "@/components/fable/OfflineEffectsGallery";
import { cssRectToDipBounds, mergeCatalogStatus } from "@/lib/fable-effects-helpers";
import { getHostBridge, hasHostBridge } from "@/lib/host-bridge";
import { overlayStack, useOverlayCount, useOverlayLayer } from "@/lib/overlay-stack";
import type { QuotaState } from "@/lib/quota-state";

export type FableEffectsTone = "success" | "error" | "info";

export interface FableEffectsPageProps {
  quotaState: QuotaState;
  loadMySubmissions?: LoadMySubmissions;
  openEffectId: string | null;
  onOpenEffectChange: (id: string | null) => void;
  onRequestCopy?: (input: unknown) => void | Promise<void>;
  onToast?: (tone: FableEffectsTone, title: string, subtitle?: string) => void;
  onUpgradePro?: () => void;
  onOpenPublish?: () => void;
  onOpenLogin?: () => void;
  className?: string;
  catalogStatus?: CatalogStatus;
  online?: boolean;
  officialState?: OfficialViewState;
  locale?: OfficialLocale;
  onOpenPalette?: () => void;
  onOpenLocalVault?: () => void;
  onRefreshCatalog?: () => unknown;
}

const EMPTY_CATALOG_STATUS: CatalogStatus = {
  snapshot: null,
  lastCheckedAt: null,
  lastError: null,
  refreshing: false,
  revision: 0,
};

function useOnlineStatus(initial?: boolean): [boolean, () => boolean] {
  const [online, setOnline] = React.useState(() => {
    if (typeof initial === "boolean") return initial;
    return typeof navigator === "undefined" ? true : navigator.onLine !== false;
  });
  const onlineRef = React.useRef(online);
  onlineRef.current = online;
  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);
  React.useEffect(() => {
    if (typeof initial !== "boolean") return;
    onlineRef.current = initial;
    setOnline(initial);
  }, [initial]);
  const read = React.useCallback(() => onlineRef.current, []);
  return [online, read];
}

function SourceRow({
  label,
  count,
  unread,
  active,
  onClick,
}: {
  label: string;
  count?: number | string;
  unread?: number;
  active: boolean;
  onClick: () => void;
}): React.ReactElement {
  return (
    <button
      type="button"
      className={cx("row", active && "is-on")}
      aria-current={active || undefined}
      onClick={onClick}
    >
      <span className="row__name">{label}</span>
      {unread ? <span className="submission-unread">{unread} 未读</span> : null}
      {count !== undefined && <span className="row__count">{count}</span>}
    </button>
  );
}

export function FableEffectsPage({
  quotaState,
  loadMySubmissions,
  openEffectId,
  onOpenEffectChange,
  onToast,
  onOpenPublish,
  onOpenLogin,
  className,
  catalogStatus = EMPTY_CATALOG_STATUS,
  online: onlineProp,
  officialState: officialStateProp,
  locale = "zh",
  onOpenPalette,
  onOpenLocalVault,
  onRefreshCatalog,
}: FableEffectsPageProps): React.ReactElement {
  const copy = getOfficialCopy(locale);
  const [source, setSource] = React.useState<"all" | "mine">("all");
  const [mineMounted, setMineMounted] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [leftOpen, setLeftOpen] = React.useState(true);
  const [online, readOnline] = useOnlineStatus(onlineProp);
  const [offlineMode, setOfflineMode] = React.useState(() => {
    if (typeof onlineProp === "boolean") return !onlineProp;
    return typeof navigator === "undefined" ? false : navigator.onLine === false;
  });
  const [reconnectBanner, setReconnectBanner] = React.useState(false);
  const [status, setStatus] = React.useState<CatalogStatus>(catalogStatus);
  const [officialState, setOfficialState] = React.useState<OfficialViewState>(
    officialStateProp ?? { phase: "idle" },
  );
  const [externalLink, setExternalLink] = React.useState<string | null>(null);
  const [containerRectValid, setContainerRectValid] = React.useState(false);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const busyRef = React.useRef(false);
  const overlayCount = useOverlayCount();
  const bridge = hasHostBridge() ? getHostBridge() : null;
  const loadStartedRef = React.useRef(false);
  const lastReportedBoundsRef = React.useRef("");
  const lastReportedHostRef = React.useRef("");

  const submissions = useMySubmissions(
    quotaState.authenticated ? quotaState.userId : null,
    source === "mine",
    loadMySubmissions,
  );

  React.useEffect(() => {
    if (catalogStatus) setStatus((prev) => mergeCatalogStatus(prev, catalogStatus));
  }, [catalogStatus]);

  React.useEffect(() => {
    if (officialStateProp) setOfficialState(officialStateProp);
  }, [officialStateProp]);

  React.useEffect(() => {
    if (!bridge?.catalog || !bridge?.officialView) return;
    let active = true;
    void bridge.catalog
      .getStatus()
      .then((next) => {
        if (active) setStatus((prev) => mergeCatalogStatus(prev, next));
      })
      .catch(() => undefined);
    const unsubscribeCatalog = bridge.catalog.onStatusChange((next) => {
      if (active) setStatus((prev) => mergeCatalogStatus(prev, next));
    });
    void bridge.officialView
      .getStatus()
      .then((next) => {
        if (active) setOfficialState(next);
      })
      .catch(() => undefined);
    const unsubscribeState = bridge.officialView.onStateChange((next) => {
      if (active) setOfficialState(next);
    });
    const unsubscribePalette = bridge.officialView.onPaletteRequested(() => {
      if (active) onOpenPalette?.();
    });
    const unsubscribeExternal = bridge.officialView.onExternalLink((link) => {
      if (active) setExternalLink(link.url);
    });
    void bridge.catalog.touch({ source: "enter-official" }).catch(() => undefined);
    return () => {
      active = false;
      unsubscribeCatalog();
      unsubscribeState();
      unsubscribePalette();
      unsubscribeExternal();
    };
  }, [bridge, onOpenPalette]);

  React.useEffect(() => {
    if (typeof onlineProp !== "boolean") return;
    if (onlineProp) {
      if (!busyRef.current) {
        setOfflineMode(false);
        setReconnectBanner(false);
      } else {
        setReconnectBanner(true);
      }
    } else {
      setOfflineMode(true);
      setReconnectBanner(false);
    }
  }, [onlineProp]);

  React.useEffect(() => {
    if (!bridge?.catalog) return;
    const onOnline = () => {
      if (!busyRef.current) {
        setOfflineMode(false);
        setReconnectBanner(false);
      } else {
        setReconnectBanner(true);
      }
      void bridge.catalog.touch({ source: "network-resumed" }).catch(() => undefined);
    };
    const onOffline = () => {
      setOfflineMode(true);
      setReconnectBanner(false);
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [bridge]);

  const ensureOfficialLoaded = React.useCallback(() => {
    if (!bridge?.officialView) return;
    if (source !== "all") return;
    if (!online || !readOnline() || offlineMode) return;
    if (loadStartedRef.current) return;
    if (officialState.phase === "unavailable" || officialState.phase === "crashed") return;
    loadStartedRef.current = true;
    void bridge.officialView
      .getStatus()
      .then((current) => {
        if (current.phase === "idle") {
          return bridge.officialView.load({ locale, slug: openEffectId ?? "" });
        }
        setOfficialState(current);
        return current;
      })
      .then((next) => {
        if (next) setOfficialState(next);
      })
      .catch(() => {
        loadStartedRef.current = false;
      });
  }, [bridge, locale, offlineMode, online, officialState.phase, openEffectId, readOnline, source]);

  React.useEffect(() => {
    ensureOfficialLoaded();
  }, [ensureOfficialLoaded]);

  React.useEffect(() => {
    if (!bridge?.officialView) return;
    if (!openEffectId || source !== "all") return;
    if (!readOnline() || offlineMode) return;
    if (officialState.phase !== "ready" && officialState.phase !== "loading") return;
    void bridge.officialView.navigateHash({ slug: openEffectId }).catch(() => undefined);
  }, [bridge, offlineMode, officialState.phase, openEffectId, readOnline, source]);

  const degraded = officialState.phase === "unavailable" || officialState.phase === "crashed";
  const showOfficial = source === "all" && readOnline() && !offlineMode && !degraded;
  const isOfficialEffectsRoute = showOfficial;

  React.useEffect(() => {
    if (!isOfficialEffectsRoute) {
      overlayStack.setOfficialFocusContextProvider(null);
      return;
    }
    const routeKey = officialState.url ?? officialState.phase;
    const navSeq = officialState.navSeq ?? 0;
    overlayStack.setOfficialFocusContextProvider(() => ({
      routeKey,
      navSeq,
      focusOfficialView: () => {
        if (bridge?.officialView) {
          void bridge.officialView.focus().catch(() => undefined);
        }
      },
    }));
    return () => {
      overlayStack.setOfficialFocusContextProvider(null);
    };
  }, [
    bridge,
    isOfficialEffectsRoute,
    officialState.navSeq,
    officialState.phase,
    officialState.url,
  ]);

  React.useEffect(() => {
    if (!bridge?.officialView) return;
    const hostKey = `${isOfficialEffectsRoute ? "1" : "0"}:${overlayCount}`;
    if (lastReportedHostRef.current === hostKey) return;
    lastReportedHostRef.current = hostKey;
    void bridge.officialView
      .setHostState({
        isOfficialEffectsRoute,
        openHostOverlayCount: overlayCount,
      })
      .catch(() => undefined);
  }, [bridge, isOfficialEffectsRoute, overlayCount]);

  React.useEffect(() => {
    if (!bridge?.officialView) return;
    if (!showOfficial) {
      if (lastReportedBoundsRef.current !== "0") {
        lastReportedBoundsRef.current = "0";
        setContainerRectValid(false);
        void bridge.officialView
          .setBounds({ x: 0, y: 0, width: 0, height: 0 })
          .catch(() => undefined);
      }
      return;
    }
    const el = containerRef.current;
    if (!el) return;
    let active = true;
    let raf = 0;
    let zoomRequest = 0;
    let zoomFactor = 1;
    let mediaQuery: MediaQueryList | null = null;
    const report = () => {
      raf = 0;
      if (!active) return;
      const rect = el.getBoundingClientRect();
      const bounds = cssRectToDipBounds(rect, zoomFactor);
      const key = `${bounds.x}:${bounds.y}:${bounds.width}:${bounds.height}`;
      const valid = bounds.width > 0 && bounds.height > 0;
      setContainerRectValid((prev) => (prev === valid ? prev : valid));
      if (lastReportedBoundsRef.current === key) return;
      lastReportedBoundsRef.current = key;
      void bridge.officialView.setBounds(bounds).catch(() => undefined);
    };
    const schedule = () => {
      if (!active || raf) return;
      if (typeof requestAnimationFrame === "function") {
        raf = requestAnimationFrame(report);
      } else {
        report();
      }
    };
    const refreshZoom = () => {
      if (typeof bridge.app?.getZoomFactor !== "function") {
        schedule();
        return;
      }
      const token = ++zoomRequest;
      void bridge.app
        .getZoomFactor()
        .then((factor) => {
          if (!active || token !== zoomRequest) return;
          const next = Number.isFinite(factor) && factor > 0 ? factor : 1;
          if (next !== zoomFactor) {
            zoomFactor = next;
            lastReportedBoundsRef.current = "";
          }
          schedule();
        })
        .catch(() => {
          if (active) schedule();
        });
    };
    const armZoomWatch = () => {
      if (!active || typeof window === "undefined" || typeof window.matchMedia !== "function") {
        return;
      }
      try {
        mediaQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
        mediaQuery.addEventListener?.("change", onZoomChange, { once: true });
      } catch {
        mediaQuery = null;
      }
    };
    const onZoomChange = () => {
      refreshZoom();
      schedule();
      armZoomWatch();
    };
    const onResize = () => {
      refreshZoom();
      schedule();
    };
    refreshZoom();
    schedule();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(schedule);
      observer.observe(el);
    }
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", schedule, true);
    window.visualViewport?.addEventListener("resize", onResize);
    armZoomWatch();
    return () => {
      active = false;
      if (raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
      observer?.disconnect();
      mediaQuery?.removeEventListener?.("change", onZoomChange);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", schedule, true);
      window.visualViewport?.removeEventListener("resize", onResize);
    };
  }, [bridge, showOfficial]);

  React.useEffect(() => {
    if (!bridge?.officialView) return;
    return () => {
      void bridge.officialView
        .setHostState({ isOfficialEffectsRoute: false, openHostOverlayCount: 0 })
        .catch(() => undefined);
      void bridge.officialView
        .setBounds({ x: 0, y: 0, width: 0, height: 0 })
        .catch(() => undefined);
    };
  }, [bridge]);

  useOverlayLayer(Boolean(externalLink), "official-external-confirm", () => setExternalLink(null));

  const goSource = (next: "all" | "mine") => {
    if (next === "mine") {
      setMineMounted(true);
      if (!submissions.loading) submissions.refresh();
    }
    if (next !== source) setQuery("");
    if (next === "all") {
      void bridge?.catalog.touch({ source: "enter-official" }).catch(() => undefined);
    }
    setSource(next);
    onOpenEffectChange(null);
  };

  const currentOfficialSlug = React.useMemo(() => {
    const url = officialState.url;
    if (!url) return null;
    const hash = url.includes("#") ? url.slice(url.indexOf("#") + 1) : "";
    return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(hash) ? hash : null;
  }, [officialState.url]);

  const retryOfficial = () => {
    if (bridge) {
      void bridge.officialView.retry().catch(() => undefined);
      void bridge.catalog.refresh({ manual: true }).catch(() => undefined);
    }
    void onRefreshCatalog?.();
  };

  const handleBackOnline = () => {
    setOfflineMode(false);
    setReconnectBanner(false);
  };

  const visible = resolveOfficialViewVisibility({
    isOfficialEffectsRoute,
    openHostOverlayCount: overlayCount,
    currentNavReady: officialState.phase === "ready",
    containerRect: containerRectValid ? { width: 1, height: 1 } : null,
  });

  const forcedGalleryState: "offline" | "unavailable" | "first-run" =
    status.snapshot === null
      ? "first-run"
      : online && degraded
        ? "unavailable"
        : online && reconnectBanner
          ? "unavailable"
          : "offline";

  return (
    <div
      className={cx("frame", "frame--fx", className)}
      data-left={leftOpen}
      data-right="false"
      data-testid="fable-effects-page"
      data-official-visible={visible ? "true" : "false"}
    >
      <aside className="source" aria-label="来源">
        {source === "mine" ? (
          <div className="source__search">
            <input
              type="search"
              aria-label="搜索投稿"
              placeholder="搜投稿标题"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
            />
          </div>
        ) : null}
        <div className="source__scroll">
          <nav aria-label="特效筛选">
            <SourceRow
              label="全部特效"
              count={status.snapshot ? status.snapshot.total : "—"}
              active={source === "all"}
              onClick={() => goSource("all")}
            />
            <SourceRow
              label="我发布的"
              count={submissions.rows?.length}
              unread={submissions.unread}
              active={source === "mine"}
              onClick={() => goSource("mine")}
            />
          </nav>
        </div>
      </aside>

      <section
        className="well"
        aria-label={source === "mine" ? "我发布的" : copy.officialLibrary}
        style={{ background: source === "mine" ? undefined : "#121315" }}
      >
        {mineMounted ? (
          <div
            style={{
              display: source === "mine" ? "flex" : "none",
              flexDirection: "column",
              height: "100%",
            }}
            aria-hidden={source !== "mine" ? true : undefined}
          >
            <MySubmissions
              data={submissions}
              query={query}
              onClear={() => setQuery("")}
              leftOpen={leftOpen}
              onToggleLeft={() => setLeftOpen((open) => !open)}
              onLogin={onOpenLogin}
              onGoStudio={onOpenPublish}
            />
          </div>
        ) : null}
        {source !== "mine" ? (
          showOfficial ? (
            <div
              className="official-effects-host"
              data-testid="official-effects-host"
              ref={containerRef}
              style={{ background: "#121315" }}
            >
              {officialState.phase !== "ready" ? (
                <div className="official-effects-host__loading" role="status">
                  <span>{copy.loading}</span>
                </div>
              ) : null}
            </div>
          ) : (
            <OfflineEffectsGallery
              status={status}
              online={readOnline()}
              forcedState={forcedGalleryState}
              locale={locale}
              initialSlug={openEffectId ?? currentOfficialSlug}
              showReconnectedBanner={reconnectBanner && online}
              suppressStateBanner={reconnectBanner && online}
              onRetry={retryOfficial}
              onOpenLocalVault={onOpenLocalVault}
              onBackOnline={handleBackOnline}
              onBusyChange={(busy) => {
                busyRef.current = busy;
              }}
            />
          )
        ) : null}
      </section>

      {externalLink ? (
        <div
          className="bare-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={copy.openExternalTitle}
          data-testid="official-external-confirm"
        >
          <div className="bare-modal">
            <h2>{copy.openExternalTitle}</h2>
            <p>{copy.openExternalMessage}</p>
            <code>{externalLink}</code>
            <div className="bare-modal__actions">
              <button type="button" className="homechip" onClick={() => setExternalLink(null)}>
                {copy.openExternalCancel}
              </button>
              <button
                type="button"
                className="homechip homechip--primary"
                onClick={() => {
                  const target = externalLink;
                  setExternalLink(null);
                  if (!target || !bridge) return;
                  void bridge.officialView.openExternal({ url: target }).catch(() => {
                    onToast?.("error", "无法打开外部链接", target);
                  });
                }}
              >
                {copy.openExternalConfirm}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
