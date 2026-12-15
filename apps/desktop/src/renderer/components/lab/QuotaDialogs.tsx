import { Check, ShieldCheck, Sparkles, X } from "lucide-react";
import type * as React from "react";
import { BN_FONT, BN_MONO, BN_TOKENS } from "@/components/effects/tokens";
import type { PendingEffectStash } from "@/lib/quota-state";
import {
  FREE_INITIAL_QUOTA,
  OAUTH_CONTRACT,
  PRO_PRICING,
  PUBLISH_QUOTA_RULES,
  QUALIFIED_USE_RULES,
} from "@/lib/quota-state";

function actionCopy(action: PendingEffectStash["action"] | undefined): string {
  if (action === "prompt") return "AI Prompt";
  if (action === "publish") return "发布组件";
  return "React";
}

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

export interface LoginDialogProps {
  open: boolean;
  effectTitle?: string;
  paramSummary?: string;
  pending?: PendingEffectStash | null;
  onClose: () => void;
  onLocalSignIn: () => void;
  onOAuthSignIn?: () => void;
}

export function LoginDialog({
  open,
  effectTitle,
  paramSummary,
  pending,
  onClose,
  onLocalSignIn,
  onOAuthSignIn,
}: LoginDialogProps) {
  const action = pending?.action;
  const actionText = actionCopy(action);
  const isCopy = action === "react" || action === "prompt";
  const title = isCopy ? "登录后继续复制" : action === "publish" ? "登录后继续发布" : "登录 Bower";

  return (
    <ModalShell open={open} title={title} onClose={onClose} width={460} testId="quota-login-dialog">
      <p className="m-0 text-[13px] leading-relaxed" style={{ color: BN_TOKENS.dim }}>
        Free 赠送 {FREE_INITIAL_QUOTA} 次，每次复制扣 1
        次。调参无需登录，登录后会自动恢复当前参数并继续刚才的操作。
      </p>

      <div
        className="rounded-[10px] p-4"
        style={{ background: BN_TOKENS.box, border: `1px solid ${BN_TOKENS.line}` }}
      >
        <div
          className="flex items-center gap-2 text-[12px] font-medium"
          style={{ color: BN_TOKENS.ink }}
        >
          <Sparkles className="size-3.5" aria-hidden="true" style={{ color: BN_TOKENS.accent }} />
          已暂存 · {effectTitle || "当前特效"}
        </div>
        <p
          className="m-0 mt-2 text-[12px] leading-relaxed"
          style={{ color: BN_TOKENS.dim }}
          data-testid="login-stashed-summary"
        >
          {paramSummary || "已保留当前全部调参、画布比例与暗房主色。"}
        </p>
      </div>

      <button
        type="button"
        onClick={onLocalSignIn}
        data-testid="login-local-signin"
        className="bn-cta flex h-[42px] w-full cursor-pointer items-center justify-center gap-2 rounded-[8px] border-0 text-[13px] font-semibold"
        style={{ background: BN_TOKENS.ctaBg, color: BN_TOKENS.ctaInk }}
      >
        本地开发体验登录{isCopy ? `并复制 ${actionText}` : ""}
      </button>

      <button
        type="button"
        onClick={onOAuthSignIn}
        data-testid="login-oauth-entry"
        className="flex h-[42px] w-full cursor-pointer items-center justify-center gap-2 rounded-[8px] text-[13px] font-medium"
        style={{
          background: "transparent",
          color: BN_TOKENS.ink,
          border: `1px solid ${BN_TOKENS.line}`,
        }}
      >
        联网 OAuth 登录
      </button>

      <p className="m-0 text-[11px] leading-relaxed" style={{ color: BN_TOKENS.dim }}>
        正式版接入 bower-web OAuth 契约{" "}
        <span style={{ fontFamily: BN_MONO }}>
          {OAUTH_CONTRACT.provider}
          {OAUTH_CONTRACT.authorizePath}
        </span>
        ，开发与离线体验可使用上方本地登录。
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
        当前参数已保留。可以继续调参，或选择一种方式补充次数。
      </p>

      <div className="grid gap-4 md:grid-cols-2">
        <div
          className="flex flex-col gap-3 rounded-[10px] p-4"
          style={{ background: BN_TOKENS.box, border: `1px solid ${BN_TOKENS.line}` }}
        >
          <div className="flex items-center gap-2">
            <Sparkles className="size-4" aria-hidden="true" style={{ color: BN_TOKENS.accent }} />
            <h3 className="m-0 text-[15px] font-semibold" style={{ color: BN_TOKENS.ink }}>
              Pro 早鸟
            </h3>
          </div>
          <b className="text-[19px] tracking-[-0.01em]" style={{ color: BN_TOKENS.ink }}>
            {PRO_PRICING.yearlyLabel}
          </b>
          <p className="m-0 flex-1 text-[12px] leading-relaxed" style={{ color: BN_TOKENS.dim }}>
            年付买 10 送 2，相当于赠 {PRO_PRICING.yearlyMonthsFree}{" "}
            个月；开通后复制不限次数，并保留暗房全部能力。
          </p>
          <button
            type="button"
            onClick={onUpgradePro}
            data-testid="zero-upgrade-pro"
            className="bn-cta flex h-[42px] w-full cursor-pointer items-center justify-center rounded-[8px] border-0 text-[13px] font-semibold"
            style={{ background: BN_TOKENS.ctaBg, color: BN_TOKENS.ctaInk }}
          >
            模拟开通 Pro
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
            +{PUBLISH_QUOTA_RULES.featuredBonus}，单件 {PUBLISH_QUOTA_RULES.perComponentMonthlyCap}{" "}
            次 / 月、月 {PUBLISH_QUOTA_RULES.monthlySoftCap} 次软上限。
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
