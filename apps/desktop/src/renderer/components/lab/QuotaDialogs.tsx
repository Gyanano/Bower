import { Check, LoaderCircle, Mail, ShieldCheck, Sparkles, X } from "lucide-react";
import * as React from "react";
import { formatFableParamValue } from "@/components/effects/fable/fable-effect-copy";
import { BN_FONT, BN_TOKENS } from "@/components/effects/tokens";
import { getFableEffect } from "@/components/fable/fable-effects";
import { getEffectById, summarizeEffectParams } from "@/lib/effect-registry";
import {
  type AuthStorageMode,
  type PendingCopyAction,
  PRO_PRICING,
  PUBLISH_QUOTA_RULES,
  QUALIFIED_USE_RULES,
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

// Only fixed copy may cross the account-service boundary into this dialog.
// Never log user input, callback URLs, provider errors or credentials.
const AUTH_HINTS = new Set([
  "请输入有效的邮箱地址",
  "请输入 6 位数字验证码",
  "请输入密码",
  "密码至少需要 6 位",
  "邮箱或密码不正确",
  "请先完成邮箱验证，或使用 6 位邮箱验证码登录",
  "该邮箱已注册，请直接登录或使用验证码登录",
  "验证码不正确或已过期，请重新获取",
  "请求过于频繁，请稍后再试",
  "当前账号服务暂未开放注册，请稍后再试",
  "当前离线或无法连接账号服务，请联网后重试",
  "已取消 GitHub 登录",
]);
const RETRY_LOGIN = "暂时无法登录，请稍后重试";
export function authFeedback(result: AuthActionResultLike) {
  if (result.requiresEmailConfirmation) return "请查收验证邮件，完成验证后再登录";
  if (result.ok) return "操作成功";
  return AUTH_HINTS.has(result.message) ? result.message : RETRY_LOGIN;
}

export function AuthDialog({
  open,
  pending,
  configured,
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
  const actionAttemptRef = React.useRef(0);

  React.useEffect(() => {
    actionAttemptRef.current += 1;
    if (!open) {
      setBusyAction(null);
      setMessage(null);
      return;
    }
    setBusyAction(null);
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
  const disabled = busyAction !== null;
  const reported = React.useRef(new Set<string>());
  const report = React.useCallback(
    (reason: "configuration-missing" | "service-error" | "request-failed") => {
      if (reported.current.has(reason)) return;
      reported.current.add(reason);
      console.warn("[Bower] auth", reason);
    },
    [],
  );
  const unavailable = () => {
    if (configured && !offline) return false;
    if (!configured) report("configuration-missing");
    setMessage({ tone: "error", text: offline ? "请联网后重试" : RETRY_LOGIN });
    return true;
  };

  const applyResult = React.useCallback(
    (result: AuthActionResultLike) => {
      setMessage({
        tone: result.ok ? "success" : result.requiresEmailConfirmation ? "info" : "error",
        text: authFeedback(result),
      });
      if (authFeedback(result) === RETRY_LOGIN) report("service-error");
      if (result.ok) {
        onClose();
      }
    },
    [onClose, report],
  );

  const runAction = async (actionName: string, task: () => Promise<AuthActionResultLike>) => {
    if (busyAction !== null || unavailable()) return;
    const attempt = ++actionAttemptRef.current;
    setBusyAction(actionName);
    setMessage(null);
    try {
      const result = await task();
      if (attempt !== actionAttemptRef.current) return;
      if (actionName === "send-otp" && result.ok) {
        setOtpSent(true);
      }
      applyResult(result);
    } catch {
      if (attempt !== actionAttemptRef.current) return;
      report("request-failed");
      setMessage({ tone: "error", text: RETRY_LOGIN });
    } finally {
      if (attempt === actionAttemptRef.current) {
        setBusyAction(null);
      }
    }
  };

  const handleSendOtp = () => {
    void runAction("send-otp", () => onSendEmailOtp(email));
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
    if (busyAction !== null || unavailable()) return;
    const attempt = ++actionAttemptRef.current;
    setBusyAction("github");
    setMessage(null);
    void onSignInWithGitHub()
      .then((result) => {
        if (attempt !== actionAttemptRef.current) return;
        applyResult(result);
      })
      .catch(() => {
        if (attempt !== actionAttemptRef.current) return;
        report("request-failed");
        setMessage({ tone: "error", text: "GitHub 登录失败，请重试" });
      })
      .finally(() => {
        if (attempt === actionAttemptRef.current) {
          setBusyAction(null);
        }
      });
  };

  const handleCancelGitHub = () => {
    actionAttemptRef.current += 1;
    setBusyAction(null);
    setMessage({ tone: "info", text: "已取消 GitHub 登录" });
    void onCancelGitHub();
  };

  const handleClose = () => {
    if (busyAction === "github") {
      void onCancelGitHub();
    }
    actionAttemptRef.current += 1;
    setBusyAction(null);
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
          onClick={() => {
            setTab("otp");
            setMessage(null);
          }}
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
          onClick={() => {
            setTab("password");
            setMessage(null);
          }}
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
        使用 GitHub 登录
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
        次是一次性额度，用完后不再结转；可以继续调参，或选择一种方式补充次数。剩余次数以账号显示为准。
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
          有效使用条件 · {QUALIFIED_USE_RULES.length} 条规则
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
