import { Check, LoaderCircle, Mail, ShieldCheck, Sparkles, X } from "lucide-react";
import * as React from "react";
import { formatFableParamValue } from "@/components/effects/fable/fable-effect-copy";
import { BN_FONT, BN_TOKENS } from "@/components/effects/tokens";
import { getFableEffect } from "@/components/fable/fable-effects";
import { getEffectById, summarizeEffectParams } from "@/lib/effect-registry";
import {
  type AuthStorageMode,
  FREE_INITIAL_QUOTA,
  type PendingCopyAction,
  PRO_PRICING,
  PUBLISH_QUOTA_RULES,
  QUALIFIED_USE_RULES,
  SUPABASE_UNCONFIGURED_MESSAGE,
} from "@/lib/quota-state";

function ModalShell({
  open,
  title,
  onClose,
  width,
  testId,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  width: number | string;
  testId: string;
  children: React.ReactNode;
}) {
  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);
  if (!open) return null;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: backdrop click delegates to the close action
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "rgba(3,3,5,0.62)", backdropFilter: "blur(4px)" }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid={testId}
        className="max-h-[90vh] w-full overflow-auto rounded-[16px] p-6"
        style={{
          width,
          maxWidth: "calc(100vw - 32px)",
          background: "var(--surface-elevated)",
          color: BN_TOKENS.ink,
          border: `1px solid ${BN_TOKENS.line}`,
          boxShadow: "0 24px 80px rgba(0,0,0,0.75), inset 0 1px 0 rgba(255,255,255,0.06)",
          fontFamily: BN_FONT,
        }}
      >
        <div className="flex items-center gap-3">
          <h2 className="m-0 text-[19px] font-semibold">{title}</h2>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="ml-auto inline-flex size-8 cursor-pointer items-center justify-center rounded-[7px] border-0 bg-transparent"
            style={{ color: BN_TOKENS.dim }}
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
        <div className="mt-4 flex flex-col gap-4">{children}</div>
      </div>
    </div>
  );
}

export interface AuthActionResultLike {
  ok: boolean;
  message: string;
  requiresEmailConfirmation?: boolean;
}

export interface AuthDialogProps {
  open: boolean;
  pending?: PendingCopyAction | null;
  configured: boolean;
  storageMode?: AuthStorageMode;
  offline?: boolean;
  onClose: () => void;
  onSendEmailOtp: (email: string) => Promise<AuthActionResultLike>;
  onVerifyEmailOtp: (email: string, token: string) => Promise<AuthActionResultLike>;
  onSignInWithPassword: (email: string, password: string) => Promise<AuthActionResultLike>;
  onSignUpWithPassword: (email: string, password: string) => Promise<AuthActionResultLike>;
  onSignInWithGitHub: () => Promise<AuthActionResultLike>;
  onCancelGitHub: () => Promise<void>;
}

const inputClassName =
  "h-[38px] w-full rounded-[8px] px-3 text-[13px] outline-none placeholder:opacity-45";
const inputStyle: React.CSSProperties = {
  background: BN_TOKENS.box,
  color: BN_TOKENS.ink,
  border: `1px solid ${BN_TOKENS.line}`,
};
const primaryButtonClassName =
  "bn-cta flex h-[40px] w-full cursor-pointer items-center justify-center gap-2 rounded-[8px] border-0 text-[13px] font-semibold disabled:cursor-not-allowed disabled:opacity-45";
const secondaryButtonClassName =
  "flex h-[40px] w-full cursor-pointer items-center justify-center gap-2 rounded-[8px] text-[13px] font-medium disabled:cursor-not-allowed disabled:opacity-45";

export function AuthDialog({
  open,
  pending,
  configured,
  storageMode = "encrypted",
  offline = false,
  onClose,
  onSendEmailOtp,
  onVerifyEmailOtp,
  onSignInWithPassword,
  onSignUpWithPassword,
  onSignInWithGitHub,
  onCancelGitHub,
}: AuthDialogProps) {
  const [tab, setTab] = React.useState<"otp" | "password">("otp");
  const [email, setEmail] = React.useState("");
  const [otpToken, setOtpToken] = React.useState("");
  const [otpSent, setOtpSent] = React.useState(false);
  const [password, setPassword] = React.useState("");
  const [passwordMode, setPasswordMode] = React.useState<"signin" | "signup">("signin");
  const [busyAction, setBusyAction] = React.useState<string | null>(null);
  const [message, setMessage] = React.useState<{
    tone: "info" | "error" | "success";
    text: string;
  } | null>(null);
  const oauthAttemptRef = React.useRef(0);

  React.useEffect(() => {
    if (!open) {
      oauthAttemptRef.current += 1;
      setBusyAction(null);
      setMessage(null);
      return;
    }
    setMessage(null);
  }, [open]);

  const actionText = pending?.copyKind === "prompt" ? "AI Prompt" : "React";
  const title = pending ? "登录后继续复制" : "登录 / 注册 Bower";
  const pendingFableEffect = pending ? getFableEffect(pending.effectSlug) : null;
  const pendingEffectTitle = pending
    ? (getEffectById(pending.effectSlug)?.title ?? pendingFableEffect?.name ?? pending.effectSlug)
    : null;
  const pendingFableParams = pendingFableEffect
    ? pendingFableEffect.params
        .map((param) => {
          const value = pending?.paramsSnapshot[param.key] ?? param.value;
          return `${param.label} ${formatFableParamValue(param, value)}${param.unit}`;
        })
        .join(" · ")
    : "";
  const pendingParamSummary = pending
    ? summarizeEffectParams(pending.effectSlug, pending.paramsSnapshot) ||
      pendingFableParams ||
      "已保留当前全部调参、画布比例与暗房主色。"
    : null;
  const disabled = !configured || offline || busyAction !== null;

  const applyResult = React.useCallback(
    (result: AuthActionResultLike) => {
      setMessage({
        tone: result.ok ? "success" : result.requiresEmailConfirmation ? "info" : "error",
        text: result.message,
      });
      if (result.ok) {
        onClose();
      }
    },
    [onClose],
  );

  const runAction = async (actionName: string, task: () => Promise<AuthActionResultLike>) => {
    if (busyAction !== null) return;
    setBusyAction(actionName);
    setMessage(null);
    try {
      const result = await task();
      applyResult(result);
    } catch {
      setMessage({ tone: "error", text: "账号服务暂不可用，请稍后重试" });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendOtp = () => {
    void runAction("send-otp", async () => {
      const result = await onSendEmailOtp(email);
      if (result.ok) {
        setOtpSent(true);
      }
      return result;
    });
  };

  const handleVerifyOtp = () => {
    void runAction("verify-otp", () => onVerifyEmailOtp(email, otpToken));
  };

  const handlePasswordSubmit = (event?: React.FormEvent) => {
    event?.preventDefault();
    void runAction("password", () =>
      passwordMode === "signin"
        ? onSignInWithPassword(email, password)
        : onSignUpWithPassword(email, password),
    );
  };

  const handleGitHub = () => {
    if (busyAction !== null) return;
    const attempt = ++oauthAttemptRef.current;
    setBusyAction("github");
    setMessage(null);
    void onSignInWithGitHub()
      .then((result) => {
        if (attempt !== oauthAttemptRef.current) return;
        applyResult(result);
      })
      .catch(() => {
        if (attempt !== oauthAttemptRef.current) return;
        setMessage({ tone: "error", text: "GitHub 登录失败，请重试" });
      })
      .finally(() => {
        if (attempt === oauthAttemptRef.current) {
          setBusyAction(null);
        }
      });
  };

  const handleCancelGitHub = () => {
    oauthAttemptRef.current += 1;
    setBusyAction(null);
    setMessage({ tone: "info", text: "已取消 GitHub 登录" });
    void onCancelGitHub();
  };

  const handleClose = () => {
    if (busyAction === "github") {
      oauthAttemptRef.current += 1;
      void onCancelGitHub();
    }
    onClose();
  };

  return (
    <ModalShell
      open={open}
      title={title}
      onClose={handleClose}
      width={480}
      testId="quota-login-dialog"
    >
      <p className="m-0 text-[13px] leading-relaxed" style={{ color: BN_TOKENS.dim }}>
        登录后自动恢复当前参数并继续刚才的复制。新账号有 {FREE_INITIAL_QUOTA} 次一次性免费复制；早鸟
        Pro 订阅后复制不再扣次，剩余免费次数不结转，创作者组件所得次数永久保留。
        浏览与调参始终无需登录。
      </p>

      {pending && (
        <div
          className="rounded-[10px] p-4"
          style={{ background: BN_TOKENS.box, border: `1px solid ${BN_TOKENS.line}` }}
        >
          <div
            className="flex items-center gap-2 text-[12px] font-medium"
            style={{ color: BN_TOKENS.ink }}
          >
            <Sparkles className="size-3.5" aria-hidden="true" style={{ color: BN_TOKENS.accent }} />
            已暂存 · {pendingEffectTitle} · 复制 {actionText}
          </div>
          <p
            className="m-0 mt-2 text-[12px] leading-relaxed"
            style={{ color: BN_TOKENS.dim }}
            data-testid="login-stashed-summary"
          >
            {pendingParamSummary}
          </p>
        </div>
      )}

      {!configured && (
        <div
          role="alert"
          data-testid="auth-unconfigured-warning"
          className="rounded-[8px] px-3 py-2 text-[12px] leading-relaxed"
          style={{ background: "rgba(255,120,120,0.12)", color: "#FFB4B4" }}
        >
          {SUPABASE_UNCONFIGURED_MESSAGE}
        </div>
      )}

      {configured && storageMode === "memory-only" && (
        <div
          role="status"
          data-testid="auth-memory-storage-warning"
          className="rounded-[8px] px-3 py-2 text-[11.5px] leading-relaxed"
          style={{
            background: "rgba(226,232,240,0.08)",
            color: BN_TOKENS.dim,
            border: `1px solid ${BN_TOKENS.line}`,
          }}
        >
          系统加密存储不可用：本次会话仅保存在内存中，退出应用后需要重新登录。
        </div>
      )}

      {offline && (
        <div
          role="alert"
          data-testid="auth-offline-warning"
          className="rounded-[8px] px-3 py-2 text-[12px] leading-relaxed"
          style={{ background: "rgba(255,120,120,0.12)", color: "#FFB4B4" }}
        >
          当前离线或无法连接账号服务，请联网后重试
        </div>
      )}

      <div
        className="flex gap-1 rounded-[9px] p-1"
        style={{ background: BN_TOKENS.box, border: `1px solid ${BN_TOKENS.line}` }}
        role="tablist"
        aria-label="登录方式"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === "otp"}
          data-testid="auth-tab-otp"
          onClick={() => setTab("otp")}
          className="inline-flex h-[32px] flex-1 cursor-pointer items-center justify-center rounded-[6px] border-0 text-[12px] font-medium"
          style={{
            background: tab === "otp" ? BN_TOKENS.hi : "transparent",
            color: tab === "otp" ? BN_TOKENS.ink : BN_TOKENS.dim,
          }}
        >
          邮箱验证码
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "password"}
          data-testid="auth-tab-password"
          onClick={() => setTab("password")}
          className="inline-flex h-[32px] flex-1 cursor-pointer items-center justify-center rounded-[6px] border-0 text-[12px] font-medium"
          style={{
            background: tab === "password" ? BN_TOKENS.hi : "transparent",
            color: tab === "password" ? BN_TOKENS.ink : BN_TOKENS.dim,
          }}
        >
          邮箱密码
        </button>
      </div>

      {tab === "otp" && (
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5 text-[12px]" style={{ color: BN_TOKENS.dim }}>
            邮箱地址
            <input
              type="email"
              autoComplete="email"
              data-testid="auth-email-input"
              value={email}
              disabled={busyAction !== null}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
              className={inputClassName}
              style={inputStyle}
            />
          </label>
          <button
            type="button"
            data-testid="auth-send-otp-button"
            disabled={disabled}
            onClick={handleSendOtp}
            className={secondaryButtonClassName}
            style={{
              background: BN_TOKENS.box,
              color: BN_TOKENS.ink,
              border: `1px solid ${BN_TOKENS.line}`,
            }}
          >
            {busyAction === "send-otp" ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <Mail className="size-3.5" aria-hidden="true" />
            )}
            {otpSent ? "重新发送 6 位验证码" : "发送 6 位邮箱验证码"}
          </button>
          {otpSent && (
            <>
              <label className="flex flex-col gap-1.5 text-[12px]" style={{ color: BN_TOKENS.dim }}>
                6 位验证码
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  data-testid="auth-otp-input"
                  value={otpToken}
                  disabled={busyAction !== null}
                  onChange={(event) =>
                    setOtpToken(event.target.value.replace(/\D/g, "").slice(0, 6))
                  }
                  placeholder="123456"
                  className={`${inputClassName} font-mono tracking-[0.24em]`}
                  style={inputStyle}
                />
              </label>
              <button
                type="button"
                data-testid="auth-verify-otp-button"
                disabled={disabled}
                onClick={handleVerifyOtp}
                className={primaryButtonClassName}
                style={{ background: BN_TOKENS.ctaBg, color: BN_TOKENS.ctaInk }}
              >
                {busyAction === "verify-otp" && (
                  <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                )}
                验证并登录
              </button>
            </>
          )}
        </div>
      )}

      {tab === "password" && (
        <form className="flex flex-col gap-3" onSubmit={handlePasswordSubmit}>
          <label className="flex flex-col gap-1.5 text-[12px]" style={{ color: BN_TOKENS.dim }}>
            邮箱地址
            <input
              type="email"
              autoComplete="email"
              data-testid="auth-password-email-input"
              value={email}
              disabled={busyAction !== null}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
              className={inputClassName}
              style={inputStyle}
            />
          </label>
          <label className="flex flex-col gap-1.5 text-[12px]" style={{ color: BN_TOKENS.dim }}>
            密码
            <input
              type="password"
              autoComplete={passwordMode === "signin" ? "current-password" : "new-password"}
              data-testid="auth-password-input"
              value={password}
              disabled={busyAction !== null}
              onChange={(event) => setPassword(event.target.value)}
              placeholder={passwordMode === "signin" ? "输入密码" : "至少 6 位"}
              className={inputClassName}
              style={inputStyle}
            />
          </label>
          <div className="flex items-center gap-2 text-[11.5px]" style={{ color: BN_TOKENS.dim }}>
            <button
              type="button"
              data-testid="auth-password-mode-signin"
              onClick={() => setPasswordMode("signin")}
              className="cursor-pointer border-0 bg-transparent p-0 text-[11.5px]"
              style={{
                color: passwordMode === "signin" ? BN_TOKENS.ink : BN_TOKENS.dim,
                fontWeight: passwordMode === "signin" ? 600 : 400,
              }}
            >
              登录
            </button>
            <span aria-hidden="true">/</span>
            <button
              type="button"
              data-testid="auth-password-mode-signup"
              onClick={() => setPasswordMode("signup")}
              className="cursor-pointer border-0 bg-transparent p-0 text-[11.5px]"
              style={{
                color: passwordMode === "signup" ? BN_TOKENS.ink : BN_TOKENS.dim,
                fontWeight: passwordMode === "signup" ? 600 : 400,
              }}
            >
              注册新账号
            </button>
          </div>
          <button
            type="submit"
            data-testid="auth-password-submit"
            disabled={disabled}
            className={primaryButtonClassName}
            style={{ background: BN_TOKENS.ctaBg, color: BN_TOKENS.ctaInk }}
          >
            {busyAction === "password" && (
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
            )}
            {passwordMode === "signin" ? "邮箱密码登录" : "注册账号"}
          </button>
        </form>
      )}

      <div className="flex items-center gap-2 text-[11px]" style={{ color: BN_TOKENS.dim }}>
        <span aria-hidden="true" className="h-px flex-1" style={{ background: BN_TOKENS.line }} />
        或
        <span aria-hidden="true" className="h-px flex-1" style={{ background: BN_TOKENS.line }} />
      </div>

      <button
        type="button"
        data-testid="auth-github-button"
        disabled={disabled}
        onClick={handleGitHub}
        className={secondaryButtonClassName}
        style={{
          background: "transparent",
          color: BN_TOKENS.ink,
          border: `1px solid ${BN_TOKENS.line}`,
        }}
      >
        {busyAction === "github" && (
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        )}
        使用 GitHub 登录（PKCE）
      </button>

      {busyAction === "github" && (
        <div
          className="flex items-center justify-between gap-2 rounded-[8px] px-3 py-2 text-[12px]"
          style={{
            background: BN_TOKENS.box,
            border: `1px solid ${BN_TOKENS.line}`,
            color: BN_TOKENS.dim,
          }}
        >
          <span data-testid="auth-oauth-waiting">等待浏览器完成 GitHub 授权…</span>
          <button
            type="button"
            data-testid="auth-cancel-oauth"
            onClick={handleCancelGitHub}
            className="cursor-pointer rounded-[6px] border-0 bg-transparent px-2 py-1 text-[11.5px] font-medium"
            style={{ color: BN_TOKENS.ink }}
          >
            取消登录
          </button>
        </div>
      )}

      {message && (
        <div
          role={message.tone === "error" ? "alert" : "status"}
          data-testid="auth-message"
          className="rounded-[8px] px-3 py-2 text-[12px] leading-relaxed"
          style={{
            background:
              message.tone === "error"
                ? "rgba(255,120,120,0.12)"
                : message.tone === "success"
                  ? "rgba(226,232,240,0.12)"
                  : "rgba(226,232,240,0.07)",
            color: message.tone === "error" ? "#FFB4B4" : BN_TOKENS.ink,
          }}
        >
          {message.text}
        </div>
      )}

      <p className="m-0 text-[11px] leading-relaxed" style={{ color: BN_TOKENS.dim }}>
        使用真实 Supabase Auth：支持邮箱 6 位验证码、邮箱密码与 GitHub PKCE。
        会话通过桌面端系统加密存储保存，不会写入 Vault。
      </p>
    </ModalShell>
  );
}

export interface ZeroQuotaDialogProps {
  open: boolean;
  onClose: () => void;
  onUpgradePro: () => void;
  onOpenPublish: () => void;
}

export function ZeroQuotaDialog({
  open,
  onClose,
  onUpgradePro,
  onOpenPublish,
}: ZeroQuotaDialogProps) {
  return (
    <ModalShell
      open={open}
      title="剩余 0 次"
      onClose={onClose}
      width={680}
      testId="zero-quota-dialog"
    >
      <p className="m-0 text-[13px] leading-relaxed" style={{ color: BN_TOKENS.dim }}>
        当前参数已保留。免费 2
        次是一次性额度，用完后不再结转；可以继续调参，或选择一种方式补充次数。客户端不会伪造或直接修改配额。
      </p>

      <div className="grid gap-4 md:grid-cols-2">
        <div
          className="flex flex-col gap-3 rounded-[10px] p-4"
          style={{ background: BN_TOKENS.box, border: `1px solid ${BN_TOKENS.line}` }}
        >
          <div className="flex items-center gap-2">
            <Sparkles className="size-4" aria-hidden="true" style={{ color: BN_TOKENS.accent }} />
            <h3 className="m-0 text-[15px] font-semibold" style={{ color: BN_TOKENS.ink }}>
              Pro 订阅
            </h3>
          </div>
          <b className="text-[19px] tracking-[-0.01em]" style={{ color: BN_TOKENS.ink }}>
            {PRO_PRICING.yearlyLabel}
          </b>
          <p className="m-0 flex-1 text-[12px] leading-relaxed" style={{ color: BN_TOKENS.dim }}>
            年付买 10 送 2，相当于赠 {PRO_PRICING.yearlyMonthsFree}{" "}
            个月；开通后复制不限次数，不扣任何次数，并保留暗房全部能力。订阅后剩余免费次数直接清零、不结转；创作者组件所得次数永久保留，Pro
            过期后仍可用。请在官方订阅页完成开通，之后重新登录刷新账号权益。
          </p>
          <button
            type="button"
            onClick={onUpgradePro}
            data-testid="zero-upgrade-pro"
            className="bn-cta flex h-[42px] w-full cursor-pointer items-center justify-center rounded-[8px] border-0 text-[13px] font-semibold"
            style={{ background: BN_TOKENS.ctaBg, color: BN_TOKENS.ctaInk }}
          >
            查看 Pro 订阅
          </button>
        </div>

        <div
          className="flex flex-col gap-3 rounded-[10px] p-4"
          style={{ background: BN_TOKENS.box, border: `1px solid ${BN_TOKENS.line}` }}
        >
          <div className="flex items-center gap-2">
            <ShieldCheck
              className="size-4"
              aria-hidden="true"
              style={{ color: BN_TOKENS.accent }}
            />
            <h3 className="m-0 text-[15px] font-semibold" style={{ color: BN_TOKENS.ink }}>
              发布组件换次
            </h3>
          </div>
          <b className="text-[19px] tracking-[-0.01em]" style={{ color: BN_TOKENS.ink }}>
            {PUBLISH_QUOTA_RULES.firstOrder} → {PUBLISH_QUOTA_RULES.steady}
          </b>
          <p className="m-0 text-[12px] leading-relaxed" style={{ color: BN_TOKENS.dim }}>
            首单破冰 {PUBLISH_QUOTA_RULES.firstOrder} → 稳态 {PUBLISH_QUOTA_RULES.steady}，编辑精选
            +{PUBLISH_QUOTA_RULES.featuredBonus}，单件 {PUBLISH_QUOTA_RULES.perComponentDailyCap}{" "}
            次/天、每个账号每日最多获 {PUBLISH_QUOTA_RULES.dailySoftCap} 次（
            {PUBLISH_QUOTA_RULES.dailyReset}）。
            {PUBLISH_QUOTA_RULES.summaryNote}。
          </p>
          <button
            type="button"
            onClick={onOpenPublish}
            data-testid="zero-open-publish"
            className="flex h-[42px] w-full cursor-pointer items-center justify-center gap-2 rounded-[8px] text-[13px] font-medium"
            style={{
              background: "transparent",
              color: BN_TOKENS.ink,
              border: `1px solid ${BN_TOKENS.line}`,
            }}
          >
            发布组件 · 3 步体检
          </button>
        </div>
      </div>

      <details
        data-testid="qualified-use-rules"
        className="rounded-[10px] p-4"
        style={{ background: BN_TOKENS.box, border: `1px solid ${BN_TOKENS.line}` }}
      >
        <summary
          className="cursor-pointer select-none text-[12px] font-medium"
          style={{ color: BN_TOKENS.dim }}
        >
          Qualified Use 防刷铁律 · {QUALIFIED_USE_RULES.length} 条规则
        </summary>
        <ul className="m-0 mt-3 grid list-none gap-1.5 p-0 md:grid-cols-2">
          {QUALIFIED_USE_RULES.map((rule) => (
            <li
              key={rule.id}
              className="flex items-start gap-2 text-[11.5px] leading-relaxed"
              style={{ color: BN_TOKENS.dim }}
            >
              <Check
                className="mt-0.5 size-3 shrink-0"
                aria-hidden="true"
                style={{ color: BN_TOKENS.accent }}
              />
              <span>
                <span style={{ color: BN_TOKENS.ink }}>{rule.title}</span>：{rule.detail}
              </span>
            </li>
          ))}
        </ul>
      </details>
    </ModalShell>
  );
}
