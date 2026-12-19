import * as React from "react";
import { Button, IconButton } from "@/components/fable/fable-ui";
import {
  decisionStatus,
  isPublishCategory,
  type ModerationNotice,
  type MyCommunityEffectSummary,
  PUBLISH_CATEGORY_LABELS,
} from "@/lib/community-moderation";

interface SubmissionHistory {
  effects: MyCommunityEffectSummary[];
  notices: ModerationNotice[] | null;
}

export type LoadMySubmissions = (userId: string) => Promise<SubmissionHistory | null>;

const labels = new Map([
  ["draft", "草稿"],
  ["pending", "待审"],
  ["published", "已公开"],
  ["rejected", "已驳回"],
  ["hidden", "已隐藏"],
  ["appealed", "申诉中"],
]);

// Notices are newest first. Ignore receipt, report and account messages, even if unread.
function submissionRows(history: SubmissionHistory) {
  const decisions = new Map<string, ModerationNotice>();
  for (const notice of history.notices ?? []) {
    if (!notice.effectId || decisions.has(notice.effectId)) continue;
    if (decisionStatus(notice.kind)) {
      decisions.set(notice.effectId, notice);
    }
  }
  return history.effects.map((effect) => {
    const decision = decisions.get(effect.id);
    const matches = decision && decisionStatus(decision.kind) === effect.status;
    return {
      effect,
      label: labels.get(effect.status) ?? "状态待确认",
      message: matches ? decision.message.trim() : "",
      unread: matches && decision.readAt === null,
    };
  });
}

export function useMySubmissions(
  userId: string | null,
  activeTab: boolean,
  load?: LoadMySubmissions,
) {
  const [request, refresh] = React.useReducer((n: number) => n + 1, 0);
  const [snapshot, setSnapshot] = React.useState<{
    userId: string;
    request: number;
    history: SubmissionHistory | null;
  } | null>(null);

  React.useEffect(() => {
    if (!userId || !load) {
      setSnapshot(null);
      return;
    }
    if (!activeTab) return;
    let active = true;
    const receive = (history: SubmissionHistory | null) => {
      if (active) setSnapshot({ userId, request, history });
    };
    load(userId).then(receive, () => receive(null));
    return () => {
      active = false;
    };
  }, [activeTab, userId, load, request]);

  // Scope the render too: effects run after a new account's first paint.
  const current = snapshot?.userId === userId ? snapshot : null;
  const history = current?.history;
  const rows = React.useMemo(() => (history ? submissionRows(history) : undefined), [history]);
  return {
    signedIn: Boolean(userId),
    loading: Boolean(activeTab && userId && load && current?.request !== request),
    rows,
    noticesFailed: history?.notices === null,
    unread: rows?.filter((row) => row.unread).length ?? 0,
    refresh,
  };
}

export function MySubmissions({
  data,
  query,
  onClear,
  onToggleLeft,
  leftOpen,
  onLogin,
  onGoStudio,
}: {
  data: ReturnType<typeof useMySubmissions>;
  query: string;
  onClear: () => void;
  onToggleLeft: () => void;
  leftOpen: boolean;
  onLogin?: () => void;
  onGoStudio?: () => void;
}) {
  const term = query.trim().toLowerCase();
  const visible = data.rows?.filter(({ effect }) => effect.title.toLowerCase().includes(term));
  return (
    <>
      <div className="bar">
        <IconButton
          icon="paneLeft"
          label={leftOpen ? "收起来源栏" : "展开来源栏"}
          onClick={onToggleLeft}
        />
        <h1 className="bar__title">我发布的</h1>
        <span className="bar__count">{visible?.length}</span>
        {data.unread > 0 && (
          <span className="bar__count" role="status">
            · {data.unread} 条未读审核通知
          </span>
        )}
        <span className="bar__space" />
        {data.signedIn && (
          <Button size="s" onClick={data.refresh} disabled={data.loading}>
            {data.loading ? "正在读取…" : "刷新"}
          </Button>
        )}
      </div>
      <div className="gallery" aria-busy={data.loading}>
        {!data.signedIn ? (
          <div className="empty">
            <h2>登录后查看投稿记录和审核通知</h2>
            <Button onClick={onLogin}>登录账号</Button>
          </div>
        ) : !visible ? (
          <div className="empty">
            {data.loading ? (
              <p role="status">正在读取投稿记录…</p>
            ) : (
              <>
                <h2 role="alert">暂时无法读取投稿记录</h2>
                <p>请检查网络和登录状态后重试。</p>
                <Button onClick={data.refresh}>重试</Button>
              </>
            )}
          </div>
        ) : !data.rows?.length ? (
          <div className="empty">
            <h2>还没有投稿</h2>
            <Button icon="bench" onClick={onGoStudio}>
              去组件工坊
            </Button>
          </div>
        ) : !visible.length ? (
          <div className="empty">
            <h2>没有找到匹配的投稿</h2>
            <Button onClick={onClear}>清除搜索</Button>
          </div>
        ) : (
          <>
            {data.noticesFailed && (
              <p className="submissions__warning" role="alert">
                审核通知读取失败，请刷新重试。
              </p>
            )}
            <ul className="submissions" aria-label="投稿记录和审核通知">
              {visible.map(({ effect, label, message, unread }) => (
                <li key={effect.id}>
                  <div className="submissions__heading">
                    <h2>{effect.title}</h2>
                    {unread && <span className="submission-unread">未读</span>}
                    <strong>{label}</strong>
                  </div>
                  <p className="submissions__meta">
                    {isPublishCategory(effect.category) && PUBLISH_CATEGORY_LABELS[effect.category]}
                    {Number.isFinite(Date.parse(effect.updatedAt)) && (
                      <time dateTime={effect.updatedAt} title={effect.slug}>
                        {new Date(effect.updatedAt).toLocaleString("zh-CN")} 更新
                      </time>
                    )}
                  </p>
                  {effect.status === "rejected" ? (
                    <p>驳回原因：{message || "暂未获取，请刷新重试。"}</p>
                  ) : message ? (
                    <p>{message}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </>
  );
}
