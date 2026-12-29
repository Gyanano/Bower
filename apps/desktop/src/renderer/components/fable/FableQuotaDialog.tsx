import type * as React from "react";
import { Button, Dialog, Icon, IconButton } from "@/components/fable/fable-ui";
import {
  FREE_INITIAL_QUOTA,
  PRO_PRICING,
  PUBLISH_QUOTA_RULES,
  QUOTA_ECONOMY_RULES,
  type QuotaState,
  quotaWallet,
} from "@/lib/quota-state";

export interface FableQuotaDialogProps {
  open: boolean;
  quotaState: QuotaState;
  onClose: () => void;
  onUpgradePro?: () => void;
  onOpenPublish?: () => void;
  onOpenLogin?: () => void;
}

export function FableQuotaDialog({
  open,
  quotaState,
  onClose,
  onUpgradePro,
  onOpenPublish,
  onOpenLogin,
}: FableQuotaDialogProps): React.ReactElement | null {
  if (!open) return null;
  const wallet = quotaWallet(quotaState);
  const exhausted = quotaState.authenticated && !wallet.proUnlimited && wallet.total === 0;
  const title = exhausted ? "免费次数用完了" : "拿到更多次数";
  const lead = exhausted
    ? "试玩和调参不受影响。想继续复制代码，选一条路；免费 2 次是一次性额度，不会结转。"
    : `试玩和调参一直免费。新账号有 ${FREE_INITIAL_QUOTA} 次一次性免费复制；订阅 Pro 后复制不再扣次。`;
  const walletParts: string[] = [];
  if (wallet.freeOneTime > 0) walletParts.push(`${wallet.freeOneTime} 次一次性免费`);
  if (wallet.creatorCredits > 0) walletParts.push(`${wallet.creatorCredits} 次创作者所得（永久）`);
  if (wallet.purchasedCredits > 0) walletParts.push(`${wallet.purchasedCredits} 次购买次数`);
  const walletSummary = !quotaState.authenticated
    ? `当前：未登录 · 登录后可用 ${FREE_INITIAL_QUOTA} 次一次性免费复制`
    : wallet.proUnlimited
      ? `当前：早鸟 Pro · 不扣次${wallet.creatorCredits + wallet.purchasedCredits > 0 ? ` · 另有 ${wallet.creatorCredits + wallet.purchasedCredits} 次永久次数保留` : ""}`
      : walletParts.length > 0
        ? `当前：${walletParts.join(" + ")}`
        : "当前：0 次 · 免费次数已用完";
  return (
    <Dialog title={title} className="fquota" onClose={onClose}>
      <header>
        <h2>{title}</h2>
        <p className="fquota__lead">{lead}</p>
      </header>
      <IconButton icon="close" label="关闭" className="dialog__close" onClick={onClose} />
      <div className="fquota__grid">
        <section className="fquota__card">
          <h3>
            <Icon name="dna" />
            早鸟 Pro
          </h3>
          <div className="fquota__price">
            ${PRO_PRICING.yearlyUsd}
            <small>/ 年 · ${PRO_PRICING.monthlyUsd} / 月</small>
          </div>
          <p>订阅后复制 React 源码与 AI Prompt 都不再扣次。</p>
          <ul>
            <li>
              <Icon name="check" size={12} />
              早鸟 Pro 订阅期内复制不扣任何次数
            </li>
            <li>
              <Icon name="check" size={12} />
              剩余免费次数在订阅 / 充值后直接清零，不结转
            </li>
            <li>
              <Icon name="check" size={12} />
              创作者组件所得次数永不清零，Pro 过期后仍可用
            </li>
          </ul>
          <Button
            kind="primary"
            size="l"
            icon="expand"
            onClick={() => {
              onClose();
              onUpgradePro?.();
            }}
          >
            了解早鸟 Pro
          </Button>
        </section>
        <section className="fquota__card">
          <h3>
            <Icon name="bench" />
            发布组件换次数
          </h3>
          <div className="fquota__price">
            {PUBLISH_QUOTA_RULES.firstOrder}
            <small>首单 → {PUBLISH_QUOTA_RULES.steady} 稳态</small>
          </div>
          <p>
            首单破冰 {PUBLISH_QUOTA_RULES.firstOrder} → 稳态 {PUBLISH_QUOTA_RULES.steady}，编辑精选
            +{PUBLISH_QUOTA_RULES.featuredBonus}，单件 {PUBLISH_QUOTA_RULES.perComponentDailyCap}{" "}
            次/天、每个账号每日最多获 {PUBLISH_QUOTA_RULES.dailySoftCap} 次（
            {PUBLISH_QUOTA_RULES.dailyReset}）。
          </p>
          <ul>
            <li>
              <Icon name="check" size={12} />
              {PUBLISH_QUOTA_RULES.summaryNote}
            </li>
            <li>
              <Icon name="check" size={12} />
              通过真实项目集成与官方复制链路计入有效使用
            </li>
            <li>
              <Icon name="check" size={12} />
              同一账号重复复制只计 1 次，拒绝脚本刷量
            </li>
          </ul>
          <Button
            size="l"
            icon="bench"
            onClick={() => {
              onClose();
              onOpenPublish?.();
            }}
          >
            去组件工坊
          </Button>
        </section>
      </div>
      <section className="fquota__rules">
        <h3>次数口径</h3>
        <ul>
          {QUOTA_ECONOMY_RULES.map((rule) => (
            <li key={rule.id}>
              <Icon name="check" size={12} />
              <span>
                <b>{rule.title}</b>：{rule.detail}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <footer className="fquota__foot">
        <span>{walletSummary}</span>
        {!quotaState.authenticated && onOpenLogin && (
          <Button
            size="s"
            onClick={() => {
              onClose();
              onOpenLogin();
            }}
          >
            登录 / 注册
          </Button>
        )}
      </footer>
    </Dialog>
  );
}
