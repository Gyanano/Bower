import * as React from "react";
import { Button, Icon, IconButton } from "@/components/fable/fable-ui";
import {
  describeQuotaWallet,
  getQuotaBalanceCopy,
  getQuotaCostCopy,
  type QuotaState,
} from "@/lib/quota-state";

export interface FableAccountPopoverProps {
  quotaState: QuotaState;
  authStatus: "loading" | "unauthenticated" | "authenticated";
  onClose: () => void;
  onLogout: () => void | Promise<void>;
  onLogin: () => void;
  onOpenQuota?: () => void;
}

export function FableAccountPopover({
  quotaState,
  authStatus,
  onClose,
  onLogout,
  onLogin,
  onOpenQuota,
}: FableAccountPopoverProps): React.ReactElement {
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const wallet = describeQuotaWallet(quotaState);
  const name = quotaState.displayName ?? quotaState.email ?? "已登录账号";

  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: backdrop click delegates to close action */}
      <div
        className="fable-account-pop__scrim"
        role="presentation"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="账号与配额"
        data-testid="account-quota-popover"
        className="fable-account-pop"
      >
        <div className="fable-account-pop__head">
          <h3>账号与配额</h3>
          <IconButton icon="close" label="关闭账号面板" onClick={onClose} />
        </div>
        {authStatus === "loading" && <p className="fable-account-pop__detail">正在读取账号状态…</p>}
        {quotaState.authenticated ? (
          <>
            <p className="fable-account-pop__name">{name}</p>
            {quotaState.email && quotaState.displayName && (
              <p className="fable-account-pop__email">{quotaState.email}</p>
            )}
            <p className="fable-account-pop__balance">
              {getQuotaBalanceCopy(quotaState.mode, quotaState.quota)}
              <span>
                {quotaState.mode === "Pro"
                  ? "早鸟 Pro"
                  : quotaState.mode === "Offline"
                    ? "离线"
                    : "当前次数"}
              </span>
            </p>
            <p className="fable-account-pop__detail">
              {wallet.detail || getQuotaCostCopy(quotaState.mode)}
            </p>
            {quotaState.storageMode === "memory-only" && (
              <p className="fable-account-pop__warn" data-testid="account-memory-storage-warning">
                系统加密存储不可用，会话仅保存在内存中。
              </p>
            )}
            <div className="fable-account-pop__actions">
              {onOpenQuota && (
                <Button size="s" icon="dna" onClick={onOpenQuota}>
                  拿到更多次数
                </Button>
              )}
              <Button
                size="s"
                icon="user"
                data-testid="account-signout-button"
                onClick={() => void onLogout()}
              >
                退出登录
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="fable-account-pop__name">登录 / 注册 Bower</p>
            <div className="fable-account-pop__login">
              <p>
                {quotaState.offline
                  ? "当前离线或无法连接账号服务，请联网后重试。"
                  : "使用真实 Supabase 邮箱验证码、邮箱密码或 GitHub PKCE 登录，云端配额自动同步。"}
              </p>
              {onOpenQuota && (
                <p>
                  {wallet.balance} · {wallet.detail}
                </p>
              )}
              <Button
                kind="primary"
                size="l"
                icon="user"
                data-testid="account-login-button"
                onClick={onLogin}
              >
                登录 / 注册
              </Button>
            </div>
          </>
        )}
        <p className="fable-account-pop__note">
          <Icon name="check" size={11} /> DESIGN.md
          复制始终免登录、零扣次；离线无网时本地暗房、Taste DNA 与 50/50 复刻照常可用。
        </p>
      </div>
    </>
  );
}
