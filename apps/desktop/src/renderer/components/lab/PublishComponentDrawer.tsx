import { X } from "lucide-react";
import * as React from "react";
import { BN_FONT, BN_TOKENS } from "@/components/effects/tokens";
import {
  isPublishCategory,
  type ListMyCommunityEffectsResult,
  type MyCommunityEffectSummary,
  PUBLISH_CATEGORIES,
  PUBLISH_CATEGORY_LABELS,
  PUBLISH_PENDING_NOTICE,
  type PublishCommunityEffectResult,
  type UpdateCommunityEffectResult,
} from "@/lib/community-publish";
import { type AccountMode, OFFLINE_BLOCKED_MESSAGE } from "@/lib/quota-state";
import {
  buildSubmission,
  changeKind,
  editable,
  type FormData,
  initialForm,
  type Submission,
  safeFeedback,
} from "./publication-form";
import { isCurrentPublication, type PublicationContext } from "./publication-source";

export interface PublishComponentDrawerProps {
  open: boolean;
  defaultName?: string;
  accountMode?: AccountMode;
  offline?: boolean;
  request?: PublicationContext;
  current?: () => PublicationContext;
  onSubmit?: (
    payload: Exclude<Submission, { kind: "error" }>,
  ) => Promise<PublishCommunityEffectResult | UpdateCommunityEffectResult>;
  onList?: () => Promise<ListMyCommunityEffectsResult>;
  onClose: () => void;
}

const fieldClass =
  "mt-1 w-full rounded-lg border px-3 py-2 text-[13px] leading-5 focus-visible:outline-2 focus-visible:outline-offset-2";
const fieldStyle = { background: BN_TOKENS.box, borderColor: BN_TOKENS.line, color: BN_TOKENS.ink };
const sourceLabels = { original: "原创", remix: "站内改编", oss: "基于开源" };
const unavailable = "当前内容已变化，请重新打开投稿。";
const generic = "暂时无法完成操作，请稍后重试。";

export function PublishComponentDrawer({
  open,
  request,
  current,
  onSubmit,
  onList,
  defaultName = "",
  accountMode = "Free",
  offline = false,
  onClose,
}: PublishComponentDrawerProps) {
  if (!open) return null;
  return (
    <PublicationDialog
      request={request}
      current={current}
      onSubmit={onSubmit}
      onList={onList}
      defaultName={defaultName}
      blocked={offline || accountMode === "Offline"}
      onClose={onClose}
    />
  );
}

function PublicationDialog({
  request,
  current,
  onSubmit,
  onList,
  defaultName,
  blocked,
  onClose,
}: Omit<PublishComponentDrawerProps, "open" | "accountMode" | "offline"> & { blocked: boolean }) {
  const dialog = React.useRef<HTMLDialogElement>(null);
  const source = request?.source;
  const blank = () =>
    initialForm({
      title: source?.name ?? defaultName ?? "",
      summary: source?.summary ?? "",
      category: source?.category ?? "",
    });
  const [form, setForm] = React.useState(blank);
  const [confirming, setConfirming] = React.useState(false);
  const [editing, setEditing] = React.useState<string | null>(null);
  const [records, setRecords] = React.useState<MyCommunityEffectSummary[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [result, setResult] = React.useState("");
  const serial = React.useRef(0);
  const pending = React.useRef(false);
  const logged = React.useRef(false);
  const confirmedIdentity = React.useRef<{
    request: PublicationContext;
    userId: string;
    authEpoch?: number;
  } | null>(null);
  React.useLayoutEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => {
      serial.current++;
      el?.close();
    };
  }, []);
  const valid = () => Boolean(request && current && isCurrentPublication(request, current()));
  const stale = (id: number) => id !== serial.current || !valid();
  const warn = () => {
    if (!logged.current) {
      console.warn("[Bower] publication unavailable");
      logged.current = true;
    }
  };
  const patch = (part: Partial<FormData>) => {
    setForm((old) => ({ ...old, ...part }));
    setError("");
  };
  const run = async (task: (id: number) => Promise<void>) => {
    if (blocked || pending.current || result) return;
    if (!request?.userId) {
      setError(safeFeedback("AUTH_REQUIRED"));
      return;
    }
    if (!valid()) {
      setError(unavailable);
      return;
    }
    if (!onSubmit || !onList) {
      warn();
      setError(generic);
      return;
    }
    const id = ++serial.current;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await task(id);
    } catch {
      if (!stale(id)) {
        warn();
        setError(generic);
      }
    } finally {
      if (serial.current === id) {
        if (!valid()) setError(unavailable);
        pending.current = false;
        setBusy(false);
      }
    }
  };
  const loadMine = () =>
    run(async (id) => {
      if (!request?.userId) return;
      if (!onList) return;
      const response = await onList();
      if (stale(id)) return;
      if (!response.ok) {
        warn();
        setError("暂时无法读取稿件，请稍后重试。");
        return;
      }
      setRecords(response.effects.filter(editable));
      setEditing("");
      setConfirming(false);
      confirmedIdentity.current = null;
      setForm(blank());
    });
  const next = () => {
    if (result) {
      onClose();
      return;
    }
    if (!request || !current || !request.userId) {
      setError(safeFeedback("AUTH_REQUIRED"));
      return;
    }
    const currentNow = current();
    const submission = buildSubmission(request, currentNow, form, editing, records);
    if (submission.kind === "error") {
      setError(submission.message);
      return;
    }
    if (!confirming) {
      confirmedIdentity.current = {
        request,
        userId: request.userId,
        authEpoch: request.authEpoch,
      };
      setError("");
      setConfirming(true);
      return;
    }
    const confirmed = confirmedIdentity.current;
    if (
      !confirmed ||
      confirmed.request !== request ||
      confirmed.userId !== request.userId ||
      confirmed.authEpoch !== request.authEpoch ||
      request.userId !== currentNow.userId ||
      request.authEpoch !== currentNow.authEpoch ||
      !isCurrentPublication(request, currentNow)
    ) {
      confirmedIdentity.current = null;
      setConfirming(false);
      setError(unavailable);
      return;
    }
    void run(async (id) => {
      if (!onSubmit) return;
      const response = await onSubmit(submission);
      if (stale(id)) return;
      if (!response.ok) {
        if (response.code === "INVALID_RESPONSE" || response.code === "INVALID_RPC_RESPONSE") {
          warn();
          setResult(safeFeedback("INVALID_RESPONSE"));
          return;
        }
        const message = safeFeedback(response.code);
        if (message === generic) warn();
        setError(message);
        return;
      }
      if (submission.kind === "edit" && response.id === submission.input.effectId) {
        setResult("稿件信息已保存。");
      } else if (submission.kind === "create" && response.status === "published") {
        setResult("组件已公开。");
      } else if (submission.kind === "create" && response.status === "pending") {
        setResult(`${PUBLISH_PENDING_NOTICE}。`);
      } else {
        warn();
        setResult(safeFeedback("INVALID_RESPONSE"));
      }
    });
  };
  const edit = editing !== null;
  return (
    <dialog
      ref={dialog}
      aria-labelledby="publication-heading"
      data-testid="publish-component-drawer"
      className="fixed inset-y-0 right-0 left-auto m-0 h-full max-h-full w-[480px] max-w-full border-0 p-0 backdrop:bg-black/50"
      style={{ background: BN_TOKENS.bar, color: BN_TOKENS.ink, fontFamily: BN_FONT }}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div className="flex h-full flex-col">
        <header
          className="flex items-center justify-between border-b px-6 py-5"
          style={{ borderColor: BN_TOKENS.line }}
        >
          <h2 id="publication-heading" className="m-0 text-[19px] font-semibold">
            {edit ? "编辑已有稿件" : confirming ? "确认投稿" : "发布组件"}
          </h2>
          <button
            type="button"
            aria-label="关闭"
            className="rounded-lg p-2"
            onClick={onClose}
            disabled={busy}
          >
            <X size={17} />
          </button>
        </header>
        <section className="flex-1 space-y-4 overflow-auto px-6 py-5 text-[13px] leading-5">
          {blocked && <p role="alert">{OFFLINE_BLOCKED_MESSAGE}</p>}
          {result ? (
            <p role="status">{result}</p>
          ) : confirming ? (
            <>
              <h3 className="break-words text-base font-semibold">{form.title.trim()}</h3>
              <p>
                {form.category ? PUBLISH_CATEGORY_LABELS[form.category] : "未选择分类"}
                {!edit && ` · ${sourceLabels[form.sourceKind]}`}
              </p>
              {form.summary.trim() && (
                <p className="whitespace-pre-wrap break-words">{form.summary.trim()}</p>
              )}
              {edit ? (
                <p>只保存标题、分类和简介。源码和审核状态保持不变。</p>
              ) : (
                <>
                  <p>
                    将提交当前{source?.kind === "workshop" ? "组件源码" : "特效与参数"}
                    {form.promptTemplate.trim() ? "和提示词" : ""}。每日最多投稿 5
                    次，北京时间零点重置。
                  </p>
                  {form.sourceRef && <p className="break-words">来源　{form.sourceRef}</p>}
                  {form.sourceCredit && <p className="break-words">署名　{form.sourceCredit}</p>}
                  {source?.kind === "workshop" && (
                    <details>
                      <summary>查看提交的源码</summary>
                      <pre className="max-h-52 overflow-auto p-2 text-xs" style={fieldStyle}>
                        {source.code}
                      </pre>
                    </details>
                  )}
                  {form.promptTemplate.trim() && (
                    <details>
                      <summary>查看提示词</summary>
                      <p className="whitespace-pre-wrap break-words">{form.promptTemplate}</p>
                    </details>
                  )}
                </>
              )}
            </>
          ) : (
            <>
              <div className="flex justify-between gap-3">
                <span className="truncate">
                  {edit ? "只列出本人的草稿和待审核作品" : source?.name}
                </span>
                <button
                  type="button"
                  className="shrink-0 underline"
                  disabled={busy || blocked}
                  onClick={() => {
                    if (edit) {
                      setEditing(null);
                      setForm(blank());
                      setConfirming(false);
                      confirmedIdentity.current = null;
                      setError("");
                    } else void loadMine();
                  }}
                >
                  {edit ? "返回新投稿" : "编辑已有稿件"}
                </button>
              </div>
              {edit && (
                <label className="block">
                  选择稿件
                  <select
                    className={fieldClass}
                    style={fieldStyle}
                    value={editing ?? ""}
                    onChange={(event) => {
                      const row = records.find((item) => item.id === event.currentTarget.value);
                      setEditing(row?.id ?? "");
                      setForm(row ? initialForm(row) : blank());
                      setError("");
                    }}
                  >
                    <option value="">{records.length ? "请先选择稿件" : "没有可编辑的稿件"}</option>
                    {records.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.title} · {row.status === "draft" ? "草稿" : "待审核"} · {row.slug}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {editing !== "" && (
                <>
                  <label className="block">
                    标题{" "}
                    <span className="float-right">
                      {Array.from(form.title.trim()).length} / 120
                    </span>
                    <input
                      className={fieldClass}
                      style={fieldStyle}
                      data-testid="publish-name-input"
                      value={form.title}
                      onChange={(event) => patch({ title: event.target.value })}
                    />
                  </label>
                  <label className="block">
                    分类
                    <select
                      className={fieldClass}
                      style={fieldStyle}
                      data-testid="publish-category"
                      value={form.category}
                      onChange={(event) => {
                        const value = event.target.value;
                        if (isPublishCategory(value)) patch({ category: value });
                        else patch({ category: "" });
                      }}
                    >
                      <option value="" disabled>
                        请选择分类
                      </option>
                      {PUBLISH_CATEGORIES.map((key) => (
                        <option value={key} key={key}>
                          {PUBLISH_CATEGORY_LABELS[key]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    简介（选填）{" "}
                    <span className="float-right">
                      {Array.from(form.summary.trim()).length} / 2000
                    </span>
                    <textarea
                      className={fieldClass}
                      style={fieldStyle}
                      data-testid="publish-summary-input"
                      rows={3}
                      value={form.summary}
                      onChange={(event) => patch({ summary: event.target.value })}
                    />
                  </label>
                  {!edit && (
                    <>
                      <fieldset className="flex justify-between gap-2">
                        <legend className="mb-2">作品来源</legend>
                        {(["original", "remix", "oss"] as const).map((kind) => (
                          <label key={kind}>
                            <input
                              type="radio"
                              name="source"
                              checked={form.sourceKind === kind}
                              onChange={() => {
                                setForm(changeKind(form, kind));
                                setError("");
                              }}
                            />{" "}
                            {sourceLabels[kind]}
                          </label>
                        ))}
                      </fieldset>
                      {form.sourceKind !== "original" && (
                        <label className="block">
                          {form.sourceKind === "remix"
                            ? "改编来源（必填）"
                            : "开源出处（建议填写）"}
                          <input
                            className={fieldClass}
                            style={fieldStyle}
                            value={form.sourceRef}
                            placeholder="来源组件、链接或出处"
                            onChange={(event) => patch({ sourceRef: event.target.value })}
                          />
                        </label>
                      )}
                      <label className="block">
                        鸣谢、原作者或许可证（选填）
                        <input
                          className={fieldClass}
                          style={fieldStyle}
                          value={form.sourceCredit}
                          onChange={(event) => patch({ sourceCredit: event.target.value })}
                        />
                      </label>
                      {source?.kind === "workshop" && (
                        <label className="block">
                          提示词（选填，随源码提交）
                          <textarea
                            className={fieldClass}
                            style={fieldStyle}
                            data-testid="publish-prompt-input"
                            rows={2}
                            value={form.promptTemplate}
                            onChange={(event) => patch({ promptTemplate: event.target.value })}
                          />
                        </label>
                      )}
                      <label className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          data-testid="publish-rights"
                          className="mt-1"
                          checked={form.rightsDeclared}
                          onChange={(event) => patch({ rightsDeclared: event.target.checked })}
                        />
                        我确认作品为本人原创或已获授权，不含付费库源码，并已保留第三方开源署名。
                      </label>
                    </>
                  )}
                </>
              )}
            </>
          )}
          {error && (
            <p
              role="alert"
              className="rounded-lg border p-3"
              style={{ borderColor: BN_TOKENS.line }}
            >
              {error}
            </p>
          )}
          {(result || (confirming && error)) && (
            <p style={{ color: BN_TOKENS.ink }}>
              投稿记录和审核通知请到「特效库 → 我发布的」查看。
            </p>
          )}
        </section>
        <footer className="flex gap-3 border-t px-6 py-4" style={{ borderColor: BN_TOKENS.line }}>
          {confirming && !result && (
            <button
              type="button"
              className="shrink-0 rounded-lg border px-5 text-center"
              disabled={busy}
              onClick={() => {
                confirmedIdentity.current = null;
                setConfirming(false);
                setError("");
              }}
            >
              返回修改
            </button>
          )}
          <button
            type="button"
            className="h-11 flex-1 rounded-lg px-5 text-center font-semibold disabled:opacity-45"
            style={{ background: BN_TOKENS.ink, color: BN_TOKENS.bg }}
            data-testid="publish-next-button"
            disabled={busy || blocked || editing === ""}
            onClick={next}
          >
            {result
              ? "完成"
              : busy
                ? "处理中…"
                : !confirming
                  ? "下一步"
                  : edit
                    ? "保存修改"
                    : "确认投稿"}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
