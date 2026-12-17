import * as React from "react";
import {
  FableCommandPalette,
  type FableCommandPaletteProps,
} from "@/components/fable/FableCommandPalette";
import { cx } from "./fable-color";
import { Button, Icon, IconButton, Mark, Menu } from "./fable-ui";

export type FablePage = "vault" | "effects" | "dna" | "studio";

export const FABLE_WORKSPACES: ReadonlyArray<readonly [FablePage, string]> = [
  ["vault", "暗房"],
  ["effects", "特效库"],
  ["dna", "Taste DNA"],
  ["studio", "组件工坊"],
];

export interface FableAccountView {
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

export interface FableShellProps {
  page: FablePage;
  onNavigate: (page: FablePage) => void;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  account: FableAccountView;
  onAccountClick: () => void;
  onOpenSettings?: () => void;
  onOpenExtensionGuide?: () => void;
  onImportFiles: (files: File[]) => unknown;
  paletteOpen: boolean;
  onPaletteOpenChange: (open: boolean) => void;
  palette: Omit<FableCommandPaletteProps, "onClose">;
  dragActive?: boolean;
  dropLabel?: string;
  children?: React.ReactNode;
  className?: string;
}

function modKeyLabel(): string {
  if (typeof navigator === "undefined") return "⌘";
  return /Mac|iPhone|iPad/.test(navigator.platform || "") ? "⌘" : "Ctrl ";
}

function FableTitlebar({
  page,
  onNavigate,
  theme,
  onToggleTheme,
  account,
  onAccountClick,
  onOpenSettings,
  onOpenExtensionGuide,
  onPaletteOpenChange,
  onImportFiles,
  paletteOpen,
}: {
  page: FablePage;
  onNavigate: (page: FablePage) => void;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  account: FableAccountView;
  onAccountClick: () => void;
  onOpenSettings?: () => void;
  onOpenExtensionGuide?: () => void;
  onPaletteOpenChange: (open: boolean) => void;
  onImportFiles: (files: File[]) => unknown;
  paletteOpen: boolean;
}): React.ReactElement {
  const nav = React.useRef<HTMLElement>(null);
  const tick = React.useRef<HTMLElement>(null);
  const fileInput = React.useRef<HTMLInputElement>(null);
  const mod = modKeyLabel();
  const shift =
    typeof navigator !== "undefined" && /Mac/.test(navigator.platform || "") ? "⇧" : "Shift ";

  const placeTick = React.useCallback(() => {
    const el = nav.current?.querySelector<HTMLElement>("[aria-current]");
    if (el && tick.current) {
      tick.current.style.transform = `translateX(${el.offsetLeft + el.offsetWidth / 2 - 1}px)`;
    }
  }, []);

  React.useEffect(() => {
    if (!page) return;
    placeTick();
  }, [page, placeTick]);

  React.useEffect(() => {
    const onResize = () => placeTick();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [placeTick]);

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      const command = event.metaKey || event.ctrlKey;
      if (command && key === "k") {
        event.preventDefault();
        onPaletteOpenChange(!paletteOpen);
        return;
      }
      if (paletteOpen) return;
      const target = event.target as HTMLElement | null;
      const editable = Boolean(
        target?.matches?.("input,textarea,select,[contenteditable]") ||
          target?.getAttribute?.("role") === "textbox",
      );
      if (editable) return;
      if (command && event.shiftKey && key === "l") {
        event.preventDefault();
        onToggleTheme();
        return;
      }
      if (command && "1234".includes(key)) {
        const entry = FABLE_WORKSPACES[Number(key) - 1];
        if (entry) {
          event.preventDefault();
          onNavigate(entry[0]);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onNavigate, onPaletteOpenChange, onToggleTheme, paletteOpen]);

  const accountName = account.displayName ?? account.name ?? account.email ?? "账号";
  const initial = accountName.trim().slice(0, 1).toUpperCase() || "B";
  const remaining = account.quotaRemaining;
  const planLabel = account.planLabel ?? account.plan ?? "";
  const isPro = planLabel === "Pro" || account.plan === "Pro";

  return (
    <header className="titlebar">
      <div className="titlebar__start">
        <span className="brand">
          <Mark size={19} />
        </span>
        <nav className="nav" ref={nav} aria-label="工作区">
          {FABLE_WORKSPACES.map(([id, name], index) => (
            <React.Fragment key={id}>
              {index === 2 && <span className="nav__gap" aria-hidden="true" />}
              <button
                type="button"
                aria-current={page === id ? "page" : undefined}
                onClick={() => onNavigate(id)}
              >
                {name}
              </button>
            </React.Fragment>
          ))}
          <i className="nav__tick" ref={tick as React.RefObject<HTMLElement>} aria-hidden="true" />
        </nav>
      </div>
      <button type="button" className="seek" onClick={() => onPaletteOpenChange(true)}>
        <Icon name="search" />
        <span>搜素材、特效、命令</span>
        <kbd>{mod}K</kbd>
      </button>
      <div className="titlebar__end">
        <Menu
          label="收集素材"
          className="collect"
          align="end"
          trigger={(trigger) => (
            <button
              type="button"
              className="collectbtn"
              aria-expanded={trigger.open}
              onClick={trigger.onClick}
            >
              <Icon name="tray" />
              收集
            </button>
          )}
        >
          {(close) => (
            <>
              <section>
                <Icon name="tray" />
                <div>
                  <h3>浏览器扩展</h3>
                  <p>在网页上点一下，截图、图片、GIF 和 MP4 直接送进暗房。</p>
                  <Button
                    size="s"
                    onClick={() => {
                      close();
                      onOpenExtensionGuide?.();
                    }}
                  >
                    打开扩展配对
                  </Button>
                </div>
              </section>
              <section>
                <Icon name="upload" />
                <div>
                  <h3>拖进窗口任意位置</h3>
                  <p>一次可以拖多个，也可以按 {mod}V 粘贴图片。</p>
                  <Button
                    size="s"
                    onClick={() => {
                      close();
                      fileInput.current?.click();
                    }}
                  >
                    选择文件
                  </Button>
                </div>
              </section>
              <section>
                <Icon name="code" />
                <div>
                  <h3>收集与偏好</h3>
                  <p>浏览器扩展、AI 密钥、本地库和高级诊断都在偏好与连接里。</p>
                  <Button
                    size="s"
                    onClick={() => {
                      close();
                      onOpenSettings?.();
                    }}
                  >
                    偏好与连接
                  </Button>
                </div>
              </section>
            </>
          )}
        </Menu>
        <IconButton
          icon={theme === "dark" ? "sun" : "moon"}
          label={theme === "dark" ? "切到浅色" : "切到暗色"}
          hint={`${mod}${shift}L`}
          onClick={onToggleTheme}
        />
        {account.authenticated ? (
          <button
            type="button"
            className="account account--in"
            aria-label={`账号与配额：${accountName}`}
            data-tip={
              isPro
                ? `${accountName}，早鸟 Pro`
                : remaining !== undefined
                  ? `${accountName}，剩余 ${remaining} 次免费复制`
                  : accountName
            }
            onClick={onAccountClick}
          >
            <span>{initial}</span>
            {isPro ? "Pro" : remaining !== undefined ? `${remaining} 次` : "账号"}
          </button>
        ) : (
          <button type="button" className="account" onClick={onAccountClick}>
            登录
          </button>
        )}
        <input
          ref={fileInput}
          className="file-hidden"
          type="file"
          multiple
          accept="image/*,video/mp4,video/webm"
          aria-label="选择素材文件"
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = "";
            if (files.length > 0) onImportFiles(files);
          }}
        />
      </div>
    </header>
  );
}

export function FableDesktopShell({
  page,
  onNavigate,
  theme,
  onToggleTheme,
  account,
  onAccountClick,
  onOpenSettings,
  onOpenExtensionGuide,
  onImportFiles,
  paletteOpen,
  onPaletteOpenChange,
  palette,
  dragActive,
  dropLabel,
  children,
  className,
}: FableShellProps): React.ReactElement {
  const platform =
    typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || "")
      ? "mac"
      : "win";
  return (
    <div
      className={cx("app", "fable", className)}
      data-page={page}
      data-theme={theme}
      data-platform={platform}
    >
      <FableTitlebar
        page={page}
        onNavigate={onNavigate}
        theme={theme}
        onToggleTheme={onToggleTheme}
        account={account}
        onAccountClick={onAccountClick}
        onOpenSettings={onOpenSettings}
        onOpenExtensionGuide={onOpenExtensionGuide}
        onPaletteOpenChange={onPaletteOpenChange}
        onImportFiles={onImportFiles}
        paletteOpen={paletteOpen}
      />
      <main className="stagearea">{children}</main>
      {dragActive && (
        <div className="veil" role="status">
          <p>松手收进「{dropLabel || "未分类"}」</p>
        </div>
      )}
      {paletteOpen && (
        <FableCommandPalette {...palette} onClose={() => onPaletteOpenChange(false)} />
      )}
    </div>
  );
}
