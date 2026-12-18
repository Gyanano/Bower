import {
  isPublishCategory,
  isPublishRejectCode,
  type MyCommunityEffectSummary,
  PUBLISH_REJECT_MESSAGES,
  type PublishCategory,
  type PublishCommunityEffectInput,
  type PublishSourceKind,
  type UpdateCommunityEffectInput,
  validatePublishFormContract,
} from "@/lib/community-publish";
import { getEffectById } from "@/lib/effect-registry";
import { isCurrentPublication, type PublicationContext } from "./publication-source";

export interface FormData {
  title: string;
  category: PublishCategory | "";
  summary: string;
  rightsDeclared: boolean;
  sourceKind: PublishSourceKind;
  sourceRef: string;
  sourceCredit: string;
  promptTemplate: string;
}

export function categoryFor(raw: string): PublishCategory | "" {
  const value = raw.trim();
  if (isPublishCategory(value)) return value;
  switch (value) {
    case "surfaces":
      return "surface";
    case "navigation":
      return "nav";
    case "data-display":
      return "number";
    default:
      return "";
  }
}

export const initialForm = (input: {
  title: string;
  category: string;
  summary: string;
}): FormData => ({
  title: input.title,
  category: categoryFor(input.category),
  summary: input.summary,
  rightsDeclared: false,
  sourceKind: "original",
  sourceRef: "",
  sourceCredit: "",
  promptTemplate: "",
});

export function changeKind(form: FormData, sourceKind: PublishSourceKind): FormData {
  return {
    ...form,
    sourceKind,
    rightsDeclared: false,
    sourceRef: "",
    sourceCredit: "",
    promptTemplate: "",
  };
}

export function safeFeedback(code: unknown) {
  if (code === "INVALID_RESPONSE" || code === "INVALID_RPC_RESPONSE")
    return "请查看投稿记录，确认本次操作结果。";
  if (isPublishRejectCode(code) && code !== "UNKNOWN") return PUBLISH_REJECT_MESSAGES[code];
  return "暂时无法完成操作，请稍后重试。";
}

export function editable(effect: MyCommunityEffectSummary) {
  return Boolean(effect.id.trim() && (effect.status === "draft" || effect.status === "pending"));
}

export type Submission =
  | { kind: "create"; input: PublishCommunityEffectInput }
  | { kind: "edit"; input: UpdateCommunityEffectInput }
  | { kind: "error"; message: string };
export function buildSubmission(
  opened: PublicationContext,
  current: PublicationContext,
  form: FormData,
  editingId: string | null,
  records: readonly MyCommunityEffectSummary[],
): Submission {
  const error = (message: string): Submission => ({ kind: "error", message });
  if (!current.userId) return error(safeFeedback("AUTH_REQUIRED"));
  if (!isCurrentPublication(opened, current))
    return error("账号、组件或素材库已变化，请重新打开投稿。");
  const title = form.title.trim(),
    summary = form.summary.trim(),
    category = form.category;
  if (!title || Array.from(title).length > 120) return error("标题需填写 1 到 120 个字符。");
  if (Array.from(summary).length > 2000) return error("简介最多填写 2000 个字符。");
  if (!isPublishCategory(category)) return error("请选择分类。");
  if (editingId !== null) {
    const selected = records.find((row) => row.id === editingId);
    if (!selected || !editable(selected)) return error("请选择本人的草稿或待审核作品。");
    return { kind: "edit", input: { effectId: selected.id, title, category, summary } };
  }
  const check = validatePublishFormContract({ ...form, title, summary });
  if (!check.ok) return error(safeFeedback(check.code));
  const common = {
    name: title,
    category,
    summary,
    tags: [],
    userId: current.userId,
    rightsDeclared: form.rightsDeclared,
    sourceKind: form.sourceKind,
    sourceRef: form.sourceRef.trim(),
    sourceCredit: form.sourceCredit.trim(),
  };
  const src = current.source;
  if (src?.kind === "effect" && getEffectById(src.effectId)) {
    return {
      kind: "create",
      input: { ...common, effectId: src.effectId, params: src.params, accentHex: src.accentHex },
    };
  }
  if (src?.kind !== "workshop" || typeof src.code !== "string" || !src.code.trim())
    return error("请先选择并填写当前组件的源码。");
  return {
    kind: "create",
    input: {
      ...common,
      codeTsx: src.code,
      ...(form.promptTemplate.trim() ? { promptTemplate: form.promptTemplate } : {}),
    },
  };
}
