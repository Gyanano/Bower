import {
  Archive,
  Boxes,
  Compass,
  Moon,
  Search,
  Settings,
  Sparkles,
  Sun,
  Upload,
  User,
  WifiOff,
} from "lucide-react";
import * as React from "react";
import { BowerMark } from "@/components/brand/bower-mark";
import { cn } from "@/lib/utils";
import {
  BOWER_NEXT_VIEWS,
  BowerCommandPalette,
  type BowerCommandPaletteProps,
  type BowerNextView,
  type BowerPaletteBoard,
  type BowerPaletteCommand,
  type BowerPaletteComponent,
  type BowerPaletteEffect,
  type BowerPaletteInspiration,
  type BowerPaletteTag,
  type BowerPaletteTaste,
  isBowerShortcutEditableTarget,
  resolveBowerNextShortcut,
} from "./BowerCommandPalette";

export type {
  BowerCommandPaletteProps,
  BowerNextView,
  BowerPaletteBoard,
  BowerPaletteCommand,
  BowerPaletteComponent,
  BowerPaletteEffect,
  BowerPaletteInspiration,
  BowerPaletteTag,
  BowerPaletteTaste,
};
export { BOWER_NEXT_VIEWS, BowerCommandPalette };

export type BowerNextTheme = "light" | "dark";

export interface BowerNextAccountState {
  authenticated: boolean;
  offline?: boolean;
  plan?: string;
  planLabel?: string;
  name?: string;
  displayName?: string;
  email?: string;
  used?: number;
  limit?: number | null;
  quotaUsed?: number;
  quotaLimit?: number | null;
  quotaRemaining?: number;
}

export interface BowerNextShellProps {
  view?: BowerNextView;
  activeView?: BowerNextView;
  onViewChange?: (view: BowerNextView) => void;
  onNavigateView?: (view: BowerNextView) => void;
  theme?: BowerNextTheme;
  onToggleTheme?: () => void;
  onThemeChange?: (theme: BowerNextTheme) => void;
  account?: BowerNextAccountState;
  onPublishComponent?: () => void;
  onOpenVault?: () => void;
  onOpenSettings?: () => void;
  onAccountClick?: () => void;
  paletteOpen?: boolean;
  onPaletteOpenChange?: (open: boolean) => void;
  paletteItems?: readonly BowerPaletteCommand[];
  paletteInitialQuery?: string;
  effects?: readonly BowerPaletteEffect[];
  inspirations?: readonly BowerPaletteInspiration[];
  boards?: readonly BowerPaletteBoard[];
  tags?: readonly BowerPaletteTag[];
  components?: readonly BowerPaletteComponent[];
  tastes?: readonly BowerPaletteTaste[];
  children?: React.ReactNode;
  className?: string;
}

const VIEW_ICONS: Record<BowerNextView, React.ComponentType<{ className?: string }>> = {
  vault: Archive,
  explore: Compass,
  lab: Sparkles,
  studio: Boxes,
};

function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ??
    navigator.platform ??
    "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

function hasOpenModalDialog(): boolean {
  if (typeof document === "undefined") {
    return false;
  }
  return Boolean(
    document.querySelector('[role="dialog"][aria-modal="true"], dialog[open], [aria-modal="true"]'),
  );
}

export function BowerNextShell({
  view,
  activeView,
  onViewChange,
  onNavigateView,
  theme,
  onToggleTheme,
  onThemeChange,
  account,
  onPublishComponent,
  onOpenSettings,
  onAccountClick,
  paletteOpen,
  onPaletteOpenChange,
  paletteItems,
  paletteInitialQuery,
  effects,
  inspirations,
  boards,
  tags,
  components,
  tastes,
  children,
  className,
}: BowerNextShellProps): React.ReactElement {
  const [internalView, setInternalView] = React.useState<BowerNextView>(
    view ?? activeView ?? "vault",
  );
  const [internalTheme, setInternalTheme] = React.useState<BowerNextTheme>(theme ?? "dark");
  const [internalPaletteOpen, setInternalPaletteOpen] = React.useState(false);

  const currentView = view ?? activeView ?? internalView;
  const currentTheme = theme ?? internalTheme;
  const paletteVisible = paletteOpen ?? internalPaletteOpen;

  const changeView = React.useCallback(
    (nextView: BowerNextView) => {
      if (view === undefined && activeView === undefined) {
        setInternalView(nextView);
      }
      (onViewChange ?? onNavigateView)?.(nextView);
    },
    [activeView, onNavigateView, onViewChange, view],
  );

  const changePaletteOpen = React.useCallback(
    (nextOpen: boolean) => {
      if (paletteOpen === undefined) {
        setInternalPaletteOpen(nextOpen);
      }
      onPaletteOpenChange?.(nextOpen);
    },
    [onPaletteOpenChange, paletteOpen],
  );

  const toggleTheme = React.useCallback(() => {
    const nextTheme: BowerNextTheme = currentTheme === "dark" ? "light" : "dark";
    if (theme === undefined) {
      setInternalTheme(nextTheme);
    }
    if (onToggleTheme) {
      onToggleTheme();
    } else {
      onThemeChange?.(nextTheme);
    }
  }, [currentTheme, onThemeChange, onToggleTheme, theme]);

  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const activeElement = typeof document !== "undefined" ? document.activeElement : null;
      const effectiveTarget = isBowerShortcutEditableTarget(event.target)
        ? event.target
        : (activeElement ?? event.target);
      const action = resolveBowerNextShortcut(event, {
        target: effectiveTarget,
        hasOpenModal: hasOpenModalDialog(),
      });
      if (!action) {
        return;
      }
      if (action.type === "view") {
        event.preventDefault();
        changeView(action.view);
        return;
      }
      event.preventDefault();
      changePaletteOpen(!paletteVisible);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [changePaletteOpen, changeView, paletteVisible]);

  const isMac = isMacPlatform();
  const shortcutLabel = isMac ? "⌘K" : "Ctrl+K";
  const identity = account?.displayName ?? account?.name ?? account?.email ?? null;
  const planLabel = account?.planLabel ?? account?.plan ?? "账号";
  const used = account?.quotaUsed ?? account?.used ?? 0;
  const limit = account?.quotaLimit !== undefined ? account.quotaLimit : account?.limit;
  const remaining = account?.quotaRemaining;
  const onlineAccount = account?.authenticated === true;
  const offline = account?.offline === true;
  const accountLabel = onlineAccount
    ? planLabel === "Pro"
      ? identity
        ? `${planLabel} · ${identity}`
        : remaining !== undefined
          ? `${planLabel} · 不限次数`
          : limit !== null && limit !== undefined
            ? `${planLabel} · ${used}/${limit}`
            : planLabel
      : remaining !== undefined
        ? identity
          ? `${identity} · 剩余 ${remaining} 次`
          : `${planLabel} · ${remaining} 次`
        : limit !== null && limit !== undefined
          ? `${planLabel} · ${used}/${limit}`
          : `${identity ?? planLabel}`
    : offline
      ? "离线 · 登录 / 注册"
      : "登录 / 注册";

  const paletteProps: BowerCommandPaletteProps = {
    open: paletteVisible,
    onOpenChange: changePaletteOpen,
    items: paletteItems,
    activeView: currentView,
    onNavigateView: changeView,
    effects,
    inspirations,
    boards,
    tags,
    components,
    tastes,
    onPublishComponent,
    onToggleTheme: toggleTheme,
    theme: currentTheme,
    initialQuery: paletteInitialQuery,
  };

  return (
    <div
      className={cn(
        "flex h-screen w-screen flex-col overflow-hidden bg-[var(--bn-shell)] text-[var(--bn-ink)]",
        className,
      )}
      data-bower-next-shell=""
      data-theme={currentTheme}
      data-active-view={currentView}
    >
      <header className="flex h-11 shrink-0 items-center gap-3 border-b border-[var(--bn-line)] bg-[var(--bn-shell)] px-3">
        <div className="flex shrink-0 items-center gap-2">
          <span className="flex size-6 items-center justify-center rounded-[7px] border border-white/[0.06] bg-white/[0.04] text-[var(--bn-ink)]">
            <BowerMark title="" className="size-4" />
          </span>
          <span className="text-[14px] font-semibold tracking-[-0.015em] text-[var(--bn-ink)]">
            Bower
          </span>
          <span className="rounded-[5px] text-zinc-400 bg-white/[0.05] border border-white/[0.08] px-1.5 py-0.5 font-mono text-[9px] font-semibold tracking-[0.08em]">
            NEXT
          </span>
        </div>

        <div className="flex min-w-0 flex-1 items-center justify-center px-2">
          <button
            type="button"
            data-bower-palette-trigger=""
            aria-label="快速查找"
            aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"}
            onClick={() => changePaletteOpen(true)}
            className="flex h-7 w-full max-w-[360px] cursor-pointer items-center justify-between gap-2 rounded-full border border-[var(--bn-line)] bg-[var(--bn-bg)] px-3 text-[11.5px] text-[var(--bn-dim)] outline-none transition-colors duration-150 hover:border-[var(--bn-accent)] hover:text-[var(--bn-ink)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)] focus-visible:shadow-[0_0_0_4px_var(--bn-glow)]"
          >
            <span className="flex min-w-0 items-center gap-2">
              <Search className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">快速查找</span>
            </span>
            <kbd className="shrink-0 rounded-[4px] border border-[var(--bn-line)] bg-[var(--bn-box)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--bn-dim)]">
              {shortcutLabel}
            </kbd>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => onPublishComponent?.()}
            className="bn-cta inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[11.5px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bn-shell)]"
          >
            <Upload className="size-3.5" aria-hidden="true" />
            <span>发布组件</span>
          </button>

          {onAccountClick ? (
            <button
              type="button"
              data-bn-account-state={
                onlineAccount ? "authenticated" : offline ? "offline" : "guest"
              }
              onClick={() => onAccountClick()}
              className="inline-flex h-7 max-w-[170px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--bn-line)] bg-[var(--bn-box)] px-2.5 text-[11px] text-[var(--bn-dim)] shadow-[var(--bn-highlight)] outline-none transition-colors duration-150 hover:border-[var(--bn-accent)] hover:text-[var(--bn-ink)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
              title={
                onlineAccount
                  ? `${planLabel}${identity ? ` · ${identity}` : ""} · 点击查看剩余次数或退出登录`
                  : offline
                    ? "当前离线，联网后可登录使用云端配额"
                    : "登录 / 注册 Supabase 账号，云端复制配额与发布"
              }
            >
              {onlineAccount || !offline ? (
                <User
                  className={
                    onlineAccount
                      ? "size-3.5 shrink-0 text-[var(--bn-accent)]"
                      : "size-3.5 shrink-0"
                  }
                  aria-hidden="true"
                />
              ) : (
                <WifiOff className="size-3.5 shrink-0" aria-hidden="true" />
              )}
              <span className="truncate">{accountLabel}</span>
            </button>
          ) : (
            <span
              data-bn-account-state={
                onlineAccount ? "authenticated" : offline ? "offline" : "guest"
              }
              className="inline-flex h-7 max-w-[170px] shrink-0 items-center gap-1.5 rounded-full border border-[var(--bn-line)] bg-[var(--bn-box)] px-2.5 text-[11px] text-[var(--bn-dim)]"
              title={
                onlineAccount
                  ? `${planLabel}${identity ? ` · ${identity}` : ""}`
                  : offline
                    ? "当前离线，联网后可登录使用云端配额"
                    : "登录 / 注册 Supabase 账号"
              }
            >
              {onlineAccount || !offline ? (
                <User
                  className={
                    onlineAccount
                      ? "size-3.5 shrink-0 text-[var(--bn-accent)]"
                      : "size-3.5 shrink-0"
                  }
                  aria-hidden="true"
                />
              ) : (
                <WifiOff className="size-3.5 shrink-0" aria-hidden="true" />
              )}
              <span className="truncate">{accountLabel}</span>
            </span>
          )}

          <button
            type="button"
            onClick={() => onOpenSettings?.()}
            aria-label="设置"
            title="设置"
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-[8px] border border-[var(--bn-line)] bg-[var(--bn-box)] text-[var(--bn-dim)] outline-none transition-colors duration-150 hover:border-[var(--bn-accent)]/40 hover:text-[var(--bn-ink)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
          >
            <Settings className="size-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            data-bower-theme-toggle=""
            onClick={toggleTheme}
            aria-label={currentTheme === "dark" ? "切换到浅色主题" : "切换到深色主题"}
            title={currentTheme === "dark" ? "切换到浅色主题" : "切换到深色主题"}
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-[8px] border border-[var(--bn-line)] bg-[var(--bn-box)] text-[var(--bn-dim)] outline-none transition-colors duration-150 hover:border-[var(--bn-accent)]/40 hover:text-[var(--bn-ink)] focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]"
          >
            {currentTheme === "dark" ? (
              <Sun className="size-3.5" aria-hidden="true" />
            ) : (
              <Moon className="size-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="主导航"
          className="flex w-16 shrink-0 flex-col items-center gap-1.5 border-r border-[var(--bn-line)] bg-[var(--bn-shell)] px-1.5 py-2"
        >
          {BOWER_NEXT_VIEWS.map((meta) => {
            const active = currentView === meta.id;
            const ViewIcon = VIEW_ICONS[meta.id];
            return (
              <button
                key={meta.id}
                type="button"
                data-bower-view={meta.id}
                aria-label={meta.title}
                aria-current={active ? "page" : undefined}
                aria-keyshortcuts={`${isMac ? "Meta" : "Control"}+${meta.shortcut}`}
                title={`${meta.title} (${isMac ? "⌘" : "Ctrl"}+${meta.shortcut})`}
                onClick={() => changeView(meta.id)}
                className={cn(
                  "relative flex size-[52px] cursor-pointer flex-col items-center justify-center gap-1 rounded-[11px] outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--bn-accent)]",
                  active
                    ? "bg-[var(--bn-rail-active-bg)] text-[var(--bn-rail-active-ink)] shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]"
                    : "text-[var(--bn-dim)] hover:bg-[var(--bn-hi)] hover:text-[var(--bn-ink)]",
                )}
              >
                {active ? (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-1/2 h-5 w-[2px] -translate-y-1/2 rounded-r-full bg-[var(--bn-rail-active-bar)]"
                  />
                ) : null}
                <ViewIcon className={cn("size-4", active && "text-[var(--bn-rail-active-ink)]")} />
                <span className="text-[9.5px] font-medium leading-none">{meta.label}</span>
              </button>
            );
          })}
        </nav>

        <main
          id="bower-next-stage"
          aria-label="Bower Next 工作舞台"
          className="relative m-3.5 ml-0 min-h-0 min-w-0 flex-1 overflow-hidden rounded-[14px] border border-[var(--bn-line)] bg-[var(--bn-bg)] text-[var(--bn-ink)] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
        >
          {children}
        </main>
      </div>

      <BowerCommandPalette {...paletteProps} />
    </div>
  );
}

export default BowerNextShell;
