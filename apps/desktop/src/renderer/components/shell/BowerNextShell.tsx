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
  onOpenVault,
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
  const displayName = account?.displayName ?? account?.name ?? null;
  const planLabel = account?.planLabel ?? account?.plan ?? "账号";
  const used = account?.quotaUsed ?? account?.used ?? 0;
  const limit = account?.quotaLimit !== undefined ? account.quotaLimit : account?.limit;
  const remaining = account?.quotaRemaining;
  const onlineAccount = account?.authenticated === true && account?.offline !== true;
  const accountLabel = onlineAccount
    ? remaining !== undefined
      ? `${planLabel} · ${remaining} 次`
      : limit !== null && limit !== undefined
        ? `${planLabel} · ${used}/${limit}`
        : `${planLabel}${displayName ? ` · ${displayName}` : ""}`
    : "离线免登录";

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
        "flex h-screen w-screen flex-col overflow-hidden bg-[var(--bn-bar)] text-[var(--bn-ink)]",
        className,
      )}
      data-bower-next-shell=""
      data-theme={currentTheme}
      data-active-view={currentView}
    >
      <header className="flex h-11 shrink-0 items-center gap-3 border-b border-[var(--bn-line)] bg-[var(--bn-bar)] px-3">
        <div className="flex shrink-0 items-center gap-2">
          <span className="flex size-6 items-center justify-center rounded-[7px] bg-[var(--bn-bg)] text-[var(--bn-ink)]">
            <BowerMark title="" className="size-4" />
          </span>
          <span className="text-[14px] font-semibold tracking-[-0.015em] text-[var(--bn-ink)]">
            Bower
          </span>
          <span className="rounded-[5px] border border-[var(--bn-line)] bg-[var(--bn-box)] px-1.5 py-0.5 font-mono text-[9px] font-semibold tracking-[0.08em] text-[var(--bn-gold)]">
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
            className="flex h-7 w-full max-w-[360px] cursor-pointer items-center justify-between gap-2 rounded-full border border-[var(--bn-line)] bg-[var(--bn-bg)] px-3 text-[11.5px] text-[var(--bn-dim)] outline-none transition-colors duration-150 hover:border-[var(--bn-gold)] hover:text-[var(--bn-ink)] focus-visible:ring-2 focus-visible:ring-[var(--bn-gold)]"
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
            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--bn-cta-bg)] px-3 text-[11.5px] font-semibold text-[var(--bn-cta-ink)] outline-none transition-opacity duration-150 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-[var(--bn-gold)]"
          >
            <Upload className="size-3.5" aria-hidden="true" />
            <span>发布组件</span>
          </button>

          {onAccountClick ? (
            <button
              type="button"
              data-bn-account-state={onlineAccount ? "authenticated" : "offline"}
              onClick={() => onAccountClick()}
              className="inline-flex h-7 max-w-[170px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--bn-line)] bg-[var(--bn-box)] px-2.5 text-[11px] text-[var(--bn-dim)] outline-none transition-colors duration-150 hover:border-[var(--bn-gold)] hover:text-[var(--bn-ink)] focus-visible:ring-2 focus-visible:ring-[var(--bn-gold)]"
              title={
                onlineAccount
                  ? `${planLabel}${displayName ? ` · ${displayName}` : ""} · 点击查看剩余次数或切换账号`
                  : "离线免登录，本地功能完整可用 · 点击登录或切换"
              }
            >
              {onlineAccount ? (
                <User className="size-3.5 shrink-0 text-[var(--bn-gold)]" aria-hidden="true" />
              ) : (
                <WifiOff className="size-3.5 shrink-0" aria-hidden="true" />
              )}
              <span className="truncate">{accountLabel}</span>
            </button>
          ) : (
            <span
              data-bn-account-state={onlineAccount ? "authenticated" : "offline"}
              className="inline-flex h-7 max-w-[170px] shrink-0 items-center gap-1.5 rounded-full border border-[var(--bn-line)] bg-[var(--bn-box)] px-2.5 text-[11px] text-[var(--bn-dim)]"
              title={
                onlineAccount
                  ? `${planLabel}${displayName ? ` · ${displayName}` : ""}`
                  : "离线免登录，本地功能完整可用"
              }
            >
              {onlineAccount ? (
                <User className="size-3.5 shrink-0 text-[var(--bn-gold)]" aria-hidden="true" />
              ) : (
                <WifiOff className="size-3.5 shrink-0" aria-hidden="true" />
              )}
              <span className="truncate">{accountLabel}</span>
            </span>
          )}

          <button
            type="button"
            onClick={() => onOpenVault?.()}
            aria-label="打开 Vault"
            title="打开 Vault"
            className="inline-flex h-7 cursor-pointer items-center justify-center rounded-[8px] border border-[var(--bn-line)] bg-[var(--bn-bg)] px-2 text-[11px] font-medium text-[var(--bn-dim)] outline-none transition-colors duration-150 hover:text-[var(--bn-ink)] focus-visible:ring-2 focus-visible:ring-[var(--bn-gold)]"
          >
            Vault
          </button>

          <button
            type="button"
            onClick={() => onOpenSettings?.()}
            aria-label="设置"
            title="设置"
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-[8px] border border-[var(--bn-line)] bg-[var(--bn-bg)] text-[var(--bn-dim)] outline-none transition-colors duration-150 hover:text-[var(--bn-ink)] focus-visible:ring-2 focus-visible:ring-[var(--bn-gold)]"
          >
            <Settings className="size-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            data-bower-theme-toggle=""
            onClick={toggleTheme}
            aria-label={currentTheme === "dark" ? "切换到浅色主题" : "切换到深色主题"}
            title={currentTheme === "dark" ? "切换到浅色主题" : "切换到深色主题"}
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-[8px] border border-[var(--bn-line)] bg-[var(--bn-bg)] text-[var(--bn-dim)] outline-none transition-colors duration-150 hover:text-[var(--bn-ink)] focus-visible:ring-2 focus-visible:ring-[var(--bn-gold)]"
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
          className="flex w-16 shrink-0 flex-col items-center gap-1.5 bg-[var(--bn-bar)] px-1.5 py-2"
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
                  "relative flex size-[52px] cursor-pointer flex-col items-center justify-center gap-1 rounded-[11px] outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--bn-gold)]",
                  active
                    ? "bg-[var(--bn-box)] text-[var(--bn-ink)]"
                    : "text-[var(--bn-dim)] hover:bg-[var(--bn-hi)] hover:text-[var(--bn-ink)]",
                )}
              >
                {active ? (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-1/2 h-5 w-[2px] -translate-y-1/2 rounded-r-full bg-[var(--bn-gold)]"
                  />
                ) : null}
                <ViewIcon className={cn("size-4", active && "text-[var(--bn-gold)]")} />
                <span className="text-[9.5px] font-medium leading-none">{meta.label}</span>
              </button>
            );
          })}
        </nav>

        <main
          id="bower-next-stage"
          aria-label="Bower Next 工作舞台"
          className="relative m-3.5 ml-0 min-h-0 min-w-0 flex-1 overflow-hidden rounded-[14px] border border-[var(--bn-line)] bg-[var(--bn-bg)] text-[var(--bn-ink)]"
        >
          {children}
        </main>
      </div>

      <BowerCommandPalette {...paletteProps} />
    </div>
  );
}

export default BowerNextShell;
