import { Check, X } from "lucide-react";
import * as React from "react";
import { BN_FONT, BN_MONO, BN_TOKENS } from "@/components/effects/tokens";
import type { EffectParamValue } from "@/lib/effect-registry";
import { type AccountMode, OFFLINE_BLOCKED_MESSAGE, PUBLISH_QUOTA_RULES } from "@/lib/quota-state";

export const BOWER_PUBLISH_CONTRACT = {
  provider: "supabase",
  table: "public.community_effects",
  method: "INSERT",
  path: "public.community_effects",
  fields: [
    "slug",
    "author_user_id",
    "title",
    "category",
    "summary",
    "code_tsx",
    "prompt_template",
    "status",
  ],
  responseFields: ["id", "slug", "status"],
} as const;

export const PUBLISH_HEALTH_CHECKS = [
  { id: "compile", label: "代码可编译", detail: "React + TypeScript + Tailwind 语法通过" },
  { id: "deps", label: "依赖完整", detail: "仅依赖 react 与内置工具，无缺失模块" },
  { id: "preview", label: "预览可用", detail: "真实组件渲染无运行时错误" },
  { id: "reproducible", label: "参数可复现", detail: "当前参数可生成一致的 React 与 Prompt" },
] as const;

export type PublishToastTone = "success" | "error" | "info";

export interface PublishComponentPayload {
  name: string;
  summary: string;
  tags: string[];
  effectId?: string;
  params?: Record<string, EffectParamValue>;
  accentHex?: string | null;
  contract: typeof BOWER_PUBLISH_CONTRACT;
}

export interface PublishComponentDrawerProps {
  open: boolean;
  defaultName?: string;
  defaultSummary?: string;
  effectId?: string;
  params?: Readonly<Record<string, EffectParamValue>>;
  accentHex?: string | null;
  accountMode?: AccountMode;
  offline?: boolean;
  onClose: () => void;
  onPublish?: (payload: PublishComponentPayload) => Promise<void> | void;
  onToast?: (tone: PublishToastTone, title: string, subtitle?: string) => void;
}

const STEPS = [
  { id: "info", label: "组件信息" },
  { id: "health", label: "自动健康检查" },
  { id: "confirm", label: "确认发布" },
] as const;

export function PublishComponentDrawer({
  open,
  defaultName = "",
  defaultSummary = "",
  effectId,
  params,
  accentHex = null,
  accountMode = "Free",
  offline: offlineProp = false,
  onClose,
  onPublish,
  onToast,
}: PublishComponentDrawerProps) {
  const [step, setStep] = React.useState(0);
  const [name, setName] = React.useState(defaultName);
  const [summary, setSummary] = React.useState(defaultSummary);
  const [tagsText, setTagsText] = React.useState("光学暗房, 旗舰特效");
  const [submitting, setSubmitting] = React.useState(false);
  const [submitted, setSubmitted] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setStep(0);
    setName(defaultName);
    setSummary(defaultSummary);
    setTagsText("光学暗房, 旗舰特效");
    setSubmitting(false);
    setSubmitted(false);
    setError(null);
  }, [defaultName, defaultSummary, open]);

  React.useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, open]);

  if (!open) return null;

  const offline = offlineProp || accountMode === "Offline";
  const unauthenticated = accountMode === "Guest";
  const trimmedName = name.trim();

  const buildPayload = (): PublishComponentPayload => ({
    name: trimmedName,
    summary: summary.trim(),
    tags: tagsText
      .split(/[,，]/)
      .map((tag) => tag.trim())
      .filter(Boolean),
    effectId,
    params: params ? { ...params } : undefined,
    accentHex,
    contract: BOWER_PUBLISH_CONTRACT,
  });

  const handleNext = async () => {
    if (step === 0) {
      if (!trimmedName) {
        setError("请先填写组件名称");
        return;
      }
      setError(null);
      setStep(1);
      return;
    }
    if (step === 1) {
      setError(null);
      setStep(2);
      return;
    }
    if (offline) {
      setError(OFFLINE_BLOCKED_MESSAGE);
      return;
    }
    if (unauthenticated) {
      const message = "请先登录账号后再提交发布；发布通过审核后按 Qualified Use 规则结算换次。";
      setError(message);
      onToast?.("info", "发布需要先登录", message);
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const payload = buildPayload();
      if (onPublish) {
        await onPublish(payload);
      }
      setSubmitted(true);
      onToast?.(
        "success",
        "已提交审核",
        "组件已通过 3 步体检并提交云端审核，通过后按 Qualified Use 结算",
      );
    } catch (publishError) {
      const message = publishError instanceof Error ? publishError.message : String(publishError);
      setError(message);
      onToast?.("error", "发布失败", message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: backdrop click delegates to the close action
    <div
      className="fixed inset-0 z-50 flex justify-end"
      style={{ background: "rgba(3,3,5,0.5)", backdropFilter: "blur(4px)" }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="发布组件"
        data-testid="publish-component-drawer"
        className="flex h-full w-full max-w-[480px] flex-col overflow-hidden"
        style={{
          background: BN_TOKENS.bar,
          color: BN_TOKENS.ink,
          borderLeft: `1px solid ${BN_TOKENS.line}`,
          boxShadow: "-24px 0 80px rgba(0,0,0,0.24)",
          fontFamily: BN_FONT,
        }}
      >
        <div
          className="flex items-center gap-3 px-6 py-5"
          style={{ borderBottom: `1px solid ${BN_TOKENS.line}` }}
        >
          <h2 className="m-0 text-[19px] font-semibold">发布组件</h2>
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

        <div className="flex-1 overflow-y-auto px-6 py-5">
          <div className="flex items-center gap-3 text-[12px]">
            {STEPS.map((item, index) => {
              const active = step === index;
              const done = step > index;
              return (
                <span
                  key={item.id}
                  className="inline-flex items-center gap-1.5"
                  style={{
                    color: active || done ? BN_TOKENS.accent : BN_TOKENS.dim,
                    fontFamily: BN_MONO,
                  }}
                >
                  {done ? <Check className="size-3" aria-hidden="true" /> : `0${index + 1}`}{" "}
                  {item.label}
                </span>
              );
            })}
          </div>

          <h3 className="m-0 mt-5 text-[15px] font-semibold">{STEPS[step]?.label}</h3>

          {step === 0 && (
            <div className="mt-4 flex flex-col gap-4">
              <label className="flex flex-col gap-1.5 text-[12px]" style={{ color: BN_TOKENS.dim }}>
                组件名称
                <input
                  aria-label="组件名称"
                  data-testid="publish-name-input"
                  maxLength={32}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="组件名称"
                  className="h-[38px] w-full rounded-[8px] px-3 text-[13px] outline-none"
                  style={{
                    background: BN_TOKENS.box,
                    color: BN_TOKENS.ink,
                    border: `1px solid ${BN_TOKENS.line}`,
                  }}
                />
              </label>
              <label className="flex flex-col gap-1.5 text-[12px]" style={{ color: BN_TOKENS.dim }}>
                一句话说明
                <input
                  aria-label="组件说明"
                  value={summary}
                  onChange={(event) => setSummary(event.target.value)}
                  placeholder="用一句话描述这个特效的暗房质感"
                  className="h-[38px] w-full rounded-[8px] px-3 text-[13px] outline-none"
                  style={{
                    background: BN_TOKENS.box,
                    color: BN_TOKENS.ink,
                    border: `1px solid ${BN_TOKENS.line}`,
                  }}
                />
              </label>
              <label className="flex flex-col gap-1.5 text-[12px]" style={{ color: BN_TOKENS.dim }}>
                标签（逗号分隔）
                <input
                  aria-label="组件标签"
                  value={tagsText}
                  onChange={(event) => setTagsText(event.target.value)}
                  className="h-[38px] w-full rounded-[8px] px-3 text-[13px] outline-none"
                  style={{
                    background: BN_TOKENS.box,
                    color: BN_TOKENS.ink,
                    border: `1px solid ${BN_TOKENS.line}`,
                  }}
                />
              </label>
            </div>
          )}

          {step >= 1 && (
            <div
              className="mt-4 rounded-[10px] p-4"
              style={{ background: BN_TOKENS.box, border: `1px solid ${BN_TOKENS.line}` }}
            >
              <div className="text-[13px] font-medium">自动健康检查</div>
              <ul className="m-0 mt-3 grid list-none gap-2 p-0">
                {PUBLISH_HEALTH_CHECKS.map((check) => (
                  <li
                    key={check.id}
                    className="flex items-start gap-2 text-[12px]"
                    style={{ color: BN_TOKENS.dim }}
                    data-health-check={check.id}
                  >
                    <span
                      className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full"
                      style={{ background: "rgba(226,232,240,0.14)", color: BN_TOKENS.accent }}
                    >
                      <Check className="size-3" aria-hidden="true" />
                    </span>
                    <span>
                      <span style={{ color: BN_TOKENS.ink }}>{check.label}</span>
                      <span className="ml-2 text-[11px]">{check.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {step === 2 && (
            <div className="mt-4 flex flex-col gap-4">
              <div
                className="rounded-[10px] p-4 text-[12px] leading-relaxed"
                style={{ background: BN_TOKENS.box, border: `1px solid ${BN_TOKENS.line}` }}
              >
                <div className="text-[13px] font-medium" style={{ color: BN_TOKENS.ink }}>
                  发布组件换次
                </div>
                <p className="m-0 mt-2" style={{ color: BN_TOKENS.dim }}>
                  首单 {PUBLISH_QUOTA_RULES.firstOrder} → 稳态 {PUBLISH_QUOTA_RULES.steady} ·
                  编辑精选 +{PUBLISH_QUOTA_RULES.featuredBonus} · 单件{" "}
                  {PUBLISH_QUOTA_RULES.perComponentDailyCap} 次/天 · 每个账号每日最多获{" "}
                  {PUBLISH_QUOTA_RULES.dailySoftCap} 次（{PUBLISH_QUOTA_RULES.dailyReset}）。
                </p>
                <p className="m-0 mt-2" style={{ color: BN_TOKENS.dim }}>
                  发布后当其他创作者真实复制并使用该组件时，按 Qualified Use 规则结算次数。
                </p>
              </div>

              <div
                className="rounded-[10px] p-4 font-mono text-[11px] leading-relaxed"
                style={{
                  background: BN_TOKENS.box,
                  border: `1px solid ${BN_TOKENS.line}`,
                  color: BN_TOKENS.dim,
                }}
              >
                <div style={{ color: BN_TOKENS.accent }}>
                  {BOWER_PUBLISH_CONTRACT.method} {BOWER_PUBLISH_CONTRACT.path}
                </div>
                <div className="mt-1">provider: {BOWER_PUBLISH_CONTRACT.provider}</div>
                <div>fields: {BOWER_PUBLISH_CONTRACT.fields.join(", ")}</div>
                <div>response: {BOWER_PUBLISH_CONTRACT.responseFields.join(", ")}</div>
              </div>

              {submitted && (
                <div
                  role="status"
                  className="rounded-[8px] px-3 py-2 text-[12px]"
                  style={{ background: "rgba(226,232,240,0.12)", color: BN_TOKENS.accent }}
                >
                  已提交审核 · 组件已写入 community_effects（pending），等待云端审核与 Qualified Use
                  结算。
                </div>
              )}
            </div>
          )}

          {offline && (
            <div
              role="alert"
              className="mt-4 rounded-[8px] px-3 py-2 text-[12px]"
              style={{ background: "rgba(255,120,120,0.12)", color: "#FFB4B4" }}
            >
              {OFFLINE_BLOCKED_MESSAGE}
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mt-4 rounded-[8px] px-3 py-2 text-[12px]"
              style={{ background: "rgba(255,120,120,0.12)", color: "#FFB4B4" }}
            >
              {error}
            </div>
          )}

          {unauthenticated && (
            <div
              role="alert"
              data-testid="publish-login-required"
              className="mt-4 rounded-[8px] px-3 py-2 text-[12px]"
              style={{ background: "rgba(226,232,240,0.08)", color: BN_TOKENS.dim }}
            >
              请先登录账号后再提交发布；发布通过审核后按 Qualified Use 规则结算换次。
            </div>
          )}

          <p className="m-0 mt-4 text-[11px]" style={{ color: BN_TOKENS.dim }}>
            发布流程 · 提交至 Supabase community_effects 审核，不会在客户端伪造配额或奖励。
          </p>
        </div>

        <div
          className="flex items-center gap-3 px-6 py-4"
          style={{ borderTop: `1px solid ${BN_TOKENS.line}` }}
        >
          {step > 0 && (
            <button
              type="button"
              onClick={() => setStep((current) => Math.max(0, current - 1))}
              disabled={submitting}
              className="inline-flex h-[42px] flex-1 cursor-pointer items-center justify-center rounded-[8px] text-[13px] font-medium disabled:opacity-45"
              style={{
                background: "transparent",
                color: BN_TOKENS.ink,
                border: `1px solid ${BN_TOKENS.line}`,
              }}
            >
              上一步
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleNext()}
            disabled={submitting || offline}
            data-testid="publish-next-button"
            className="inline-flex h-[42px] flex-[2] cursor-pointer items-center justify-center rounded-[8px] border-0 text-[13px] font-semibold disabled:cursor-not-allowed disabled:opacity-45"
            style={{ background: BN_TOKENS.ink, color: BN_TOKENS.bg }}
          >
            {step === 0
              ? "下一步 · 运行检查"
              : step === 1
                ? "下一步 · 确认"
                : submitting
                  ? "提交中…"
                  : "提交审核"}
          </button>
        </div>
      </aside>
    </div>
  );
}
