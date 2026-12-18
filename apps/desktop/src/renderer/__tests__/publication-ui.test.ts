import fs from "node:fs";
import path from "node:path";
import type { ComponentDetail, ComponentMeta, VaultSessionRef } from "@bower/shared";
import type { SupabaseClient } from "@supabase/supabase-js";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { FableStudioPage } from "@/components/fable/FableStudioPage";
import { createSwitchCopy } from "@/components/fable/studio-selection";
import { PublishComponentDrawer } from "@/components/lab/PublishComponentDrawer";
import {
  buildSubmission,
  categoryFor,
  changeKind,
  initialForm,
  safeFeedback,
} from "@/components/lab/publication-form";
import type {
  PublicationContext,
  PublicationSource,
  PublicationSourceRef,
} from "@/components/lab/publication-source";
import { ComponentStudio } from "@/components/studio/ComponentStudio";
import { PublicationPanel } from "@/components/studio/PublicationPanel";
import {
  listMyCommunityEffects,
  type MyCommunityEffectSummary,
  PUBLISH_CATEGORIES,
  PUBLISH_PENDING_NOTICE,
  PUBLISH_REJECT_MESSAGES,
  submitCommunityEffect,
  updateMyCommunityEffect,
} from "@/lib/community-publish";
import { SEED_EFFECTS } from "@/lib/effect-registry";
import {
  createMiniDispatchEvent,
  findMiniElements,
  MiniElement,
  setupMiniDom,
} from "./mini-dom-harness";

const session = { vaultInstanceKey: "a".repeat(64), vaultEpoch: 3 };
const workshop = {
  kind: "workshop",
  slug: "manual",
  instanceUid: "abc",
  name: "手写组件",
  code: "  export default function Demo(){ return null }\n",
  version: 3,
  generation: 1,
  category: "navigation",
  summary: "",
  session,
} as const;
const context = (source: PublicationSource | null = workshop): PublicationContext => ({
  source,
  session,
  slug: "manual",
  instanceUid: "abc",
  version: 3,
  userId: "author",
});
const fields = {
  ...initialForm({ title: "  名称  ", category: "navigation", summary: "   " }),
  rightsDeclared: true,
};
const mine: MyCommunityEffectSummary = {
  id: "own",
  slug: "old",
  title: "旧稿",
  summary: "已有简介",
  category: "legacy",
  status: "draft",
  updatedAt: "2026-01-01",
};
function api() {
  const rpc = vi.fn(async (_name: string, _params: Record<string, unknown>) => ({
    data: { ok: true, id: "own", slug: "local", status: "pending" },
    error: null,
  }));
  const client = { rpc } as unknown as SupabaseClient;
  return {
    rpc,
    async confirm(
      opened: PublicationContext,
      current = opened,
      form = fields,
      id: string | null = null,
      records = [mine],
    ) {
      const payload = buildSubmission(opened, current, form, id, records);
      if (payload.kind === "error") return payload;
      if (payload.kind === "edit") return updateMyCommunityEffect(client, payload.input);
      return submitCommunityEffect(client, payload.input);
    },
  };
}
it("submits only explicitly selected code including a saved switch, preserving whitespace and keeping an omitted prompt empty", async () => {
  for (const code of [workshop.code, createSwitchCopy().code]) {
    for (const promptTemplate of ["", "   ", "  复现这一版\n"]) {
      const { confirm, rpc } = api();
      const opened = context({ ...workshop, code });
      await confirm(opened, opened, { ...fields, promptTemplate });
      expect(rpc).toHaveBeenCalledOnce();
      expect(rpc).toHaveBeenCalledWith(
        "submit_community_effect",
        expect.objectContaining({
          p_title: "名称",
          p_summary: "",
          p_category: "nav",
          p_code_tsx: code,
          p_prompt_template: promptTemplate.trim() ? promptTemplate : "",
          p_rights_declared: true,
          p_source_kind: "original",
          p_cover_sha256: null,
          p_cover_phash: null,
        }),
      );
    }
  }
});
it("prevents seed fallback, stale confirmation, undeclared use, and missing remix provenance before a single request", async () => {
  const { confirm, rpc } = api();
  for (const code of [undefined, "", "  \n "]) {
    for (const effectId of [undefined, SEED_EFFECTS[0]?.id]) {
      const invalid = context({ ...workshop, code, effectId } as unknown as PublicationSource);
      await confirm(invalid);
    }
  }
  const opened = context();
  for (const current of [
    context(null),
    context({ ...workshop, code: "later" }),
    context({ ...workshop, generation: 2 }),
    { ...opened, userId: null },
    { ...opened, userId: "another" },
    { ...opened, session: { ...session, vaultEpoch: 4 } },
    { ...opened, session: { ...session, vaultInstanceKey: "b".repeat(64) } },
    { ...opened, slug: "another" },
    { ...opened, instanceUid: "xyz" },
    { ...opened, version: 4 },
  ])
    await confirm(opened, current);
  await confirm(opened, opened, { ...fields, rightsDeclared: false });
  await confirm(opened, opened, { ...fields, sourceKind: "remix", sourceRef: " " });
  expect(rpc).not.toHaveBeenCalled();
});
it("keeps seven editable categories, clears unrelated values and checks Unicode limits without truncation", async () => {
  expect(PUBLISH_CATEGORIES).toEqual([
    "button",
    "text",
    "number",
    "card",
    "nav",
    "feedback",
    "surface",
  ]);
  expect(
    ["navigation", "surfaces", "data-display", "all", "pick", "mine", "unknown", ""].map(
      categoryFor,
    ),
  ).toEqual(["nav", "surface", "number", "", "", "", "", ""]);
  expect(
    changeKind(
      { ...fields, sourceRef: "link", sourceCredit: "licence", promptTemplate: "old" },
      "oss",
    ),
  ).toMatchObject({ rightsDeclared: false, sourceRef: "", sourceCredit: "", promptTemplate: "" });
  const { confirm, rpc } = api();
  const opened = context();
  for (const title of [" ", "🌿".repeat(121)]) await confirm(opened, opened, { ...fields, title });
  await confirm(opened, opened, { ...fields, summary: "🌿".repeat(2001) });
  expect(rpc).not.toHaveBeenCalled();
  const title = "🌿".repeat(120),
    summary = "🌻".repeat(2000);
  await confirm(opened, opened, {
    ...fields,
    title,
    summary,
    sourceKind: "remix",
    sourceRef: "example",
    sourceCredit: "by",
  });
  expect(rpc).toHaveBeenCalledWith(
    "submit_community_effect",
    expect.objectContaining({
      p_title: title,
      p_summary: summary,
      p_source_ref: "example",
      p_source_credit: "by",
    }),
  );
});
it("never resubmits a cloud draft, never sends the local source and allows clearing the summary", async () => {
  const { confirm, rpc } = api(),
    opened = context();
  for (const id of ["", "not-mine"]) await confirm(opened, opened, fields, id);
  for (const status of ["published", "rejected", "removed"])
    await confirm(opened, opened, fields, "own", [{ ...mine, status }]);
  expect(rpc).not.toHaveBeenCalled();
  for (const status of ["pending", "draft"]) {
    await confirm(
      opened,
      opened,
      { ...fields, rightsDeclared: false, promptTemplate: "old" },
      "own",
      [{ ...mine, status }],
    );
    expect(rpc).toHaveBeenLastCalledWith("update_my_community_effect", {
      p_effect_id: "own",
      p_title: "名称",
      p_category: "nav",
      p_summary: "",
    });
  }
  expect(rpc).toHaveBeenCalledTimes(2);
});
it("keeps the legacy effect input path independent", async () => {
  const effectId = SEED_EFFECTS[0]?.id ?? "";
  const opened = context({
    kind: "effect",
    effectId,
    params: { size: 16 },
    accentHex: null,
    name: "effect",
    category: "feedback",
    summary: "",
  });
  const payload = buildSubmission(
    opened,
    opened,
    { ...fields, promptTemplate: "wrong prompt" },
    null,
    [],
  );
  expect(payload).toMatchObject({ kind: "create", input: { effectId, params: { size: 16 } } });
  if (payload.kind === "create") {
    expect(payload.input).not.toHaveProperty("codeTsx");
    expect(payload.input).not.toHaveProperty("promptTemplate");
  }
  const { rpc, confirm } = api();
  await confirm(opened);
  const args = rpc.mock.calls[0]?.[1];
  expect(args?.p_code_tsx).toBeTruthy();
  expect(args?.p_prompt_template).toBeTruthy();
});
it("renders unselected fallback category, optional summary, and unchecked declaration with padded button labels", () => {
  const html = renderToStaticMarkup(
    React.createElement(PublishComponentDrawer, {
      open: true,
      request: context({ ...workshop, category: "old" }),
      onClose: () => undefined,
    }),
  );
  expect(html).toContain('<option value="" disabled="" selected="">请选择分类</option>');
  expect(html).not.toContain('value="feedback" selected=""');
  expect(html).toContain("简介（选填）");
  expect(html).toContain("提示词（选填");
  expect(html).toContain('data-testid="publish-rights"');
  expect(html).not.toMatch(/type="checkbox"[^>]*checked/);
  const nextButton = /<button[^>]*data-testid="publish-next-button"[^>]*>/.exec(html)?.[0] ?? "";
  expect(nextButton).toContain("px-5");
  expect(nextButton).toContain("text-center");
  const legacy = renderToStaticMarkup(
    React.createElement(PublicationPanel, {
      publication: undefined,
      componentSlug: "one",
      onChange: () => undefined,
      onOpenPublishDrawer: () => undefined,
    }),
  );
  expect(legacy).toContain("投稿或编辑已有稿件");
  for (const [code, message] of Object.entries(PUBLISH_REJECT_MESSAGES)) {
    if (!["UNKNOWN", "INVALID_RESPONSE"].includes(code)) expect(safeFeedback(code)).toBe(message);
  }
  for (const code of [
    "UNKNOWN",
    "raw issue",
    "SUPABASE_UNCONFIGURED",
    "NEW_ACCOUNT",
    "DISCLOSED_SOURCE",
    "KEYWORD_FLAG",
  ])
    expect(safeFeedback(code)).toBe("暂时无法完成操作，请稍后重试。");
  expect(safeFeedback("INVALID_RESPONSE")).toBe("请查看投稿记录，确认本次操作结果。");
});

const entrySession: VaultSessionRef = { vaultInstanceKey: "a".repeat(64), vaultEpoch: 3 };

function makeEntryDetail(
  metaOverrides: Partial<ComponentMeta> = {},
  code = "export default function EntryDemo() { return <div>entry demo</div>; }\n",
): ComponentDetail {
  return {
    meta: {
      slug: "entry-card",
      instanceUid: "11111111-1111-4111-8111-111111111111",
      name: "Entry Card",
      category: "navigation",
      framework: "react-tailwind",
      sourceInspirationIds: [],
      summary: "",
      tags: [],
      origin: "manual",
      runtimeDeps: ["react"],
      status: "draft",
      version: 3,
      createdAt: "2026-12-19T00:00:00.000Z",
      updatedAt: "2026-12-19T00:00:00.000Z",
      ...metaOverrides,
    },
    code,
  };
}

function byTestId(root: Parameters<typeof findMiniElements>[0], testId: string): MiniElement[] {
  return findMiniElements(root, (el) => el.getAttribute("data-testid") === testId);
}

const miniValueSetter = Object.getOwnPropertyDescriptor(MiniElement.prototype, "value")?.set;

function setFieldValue(element: MiniElement | undefined, value: string) {
  expect(element).toBeDefined();
  if (!element) return;
  React.act(() => {
    element.dispatchEvent(createMiniDispatchEvent("focusin", { bubbles: true }));
    miniValueSetter?.call(element, value);
    element.dispatchEvent(createMiniDispatchEvent("input", { bubbles: true }));
    element.dispatchEvent(createMiniDispatchEvent("keyup", { bubbles: true }));
    element.dispatchEvent(createMiniDispatchEvent("focusout", { bubbles: true }));
  });
}

function setSelectValue(element: MiniElement | undefined, value: string) {
  expect(element).toBeDefined();
  if (!element) return;
  React.act(() => {
    miniValueSetter?.call(element, value);
    element.dispatchEvent(createMiniDispatchEvent("change", { bubbles: true }));
  });
}

function checkRights(element: MiniElement | undefined) {
  expect(element).toBeDefined();
  if (!element) return;
  React.act(() => {
    (element as unknown as { checked: boolean }).checked = true;
    element.dispatchEvent(createMiniDispatchEvent("click", { bubbles: true }));
  });
}

async function clickElement(element: MiniElement | undefined) {
  expect(element).toBeDefined();
  if (!element) return;
  await React.act(async () => {
    element.dispatchEvent(createMiniDispatchEvent("click", { bubbles: true }));
    await Promise.resolve();
  });
}

async function flushAct() {
  await React.act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function AppPublishHarness({
  entry,
  detail,
  session,
  client,
  userId,
}: {
  entry: "fable" | "studio";
  detail: ComponentDetail;
  session: VaultSessionRef;
  client: SupabaseClient | null;
  userId: string | null;
}) {
  const publicationSourceRef: PublicationSourceRef = React.useRef<PublicationSource | null>(null);
  const [publishRequest, setPublishRequest] = React.useState<PublicationContext | null>(null);
  const getPublicationContext = React.useCallback(
    (): PublicationContext => ({
      source: publicationSourceRef.current,
      userId,
      session,
      slug: detail.meta.slug,
      version: detail.meta.version,
      instanceUid: detail.meta.instanceUid,
    }),
    [detail, session, userId],
  );
  const openPublishDrawer = React.useCallback(() => {
    const current = getPublicationContext();
    if (!current.source) return;
    setPublishRequest(current);
  }, [getPublicationContext]);
  React.useEffect(() => {
    if (
      publishRequest &&
      (publishRequest.userId !== userId ||
        publishRequest.session?.vaultInstanceKey !== session.vaultInstanceKey ||
        publishRequest.session?.vaultEpoch !== session.vaultEpoch ||
        (publishRequest.source?.kind === "workshop" &&
          (publishRequest.slug !== detail.meta.slug ||
            publishRequest.version !== detail.meta.version ||
            publishRequest.instanceUid !== detail.meta.instanceUid)))
    ) {
      setPublishRequest(null);
    }
  }, [detail, publishRequest, session, userId]);
  const entryElement =
    entry === "fable"
      ? React.createElement(FableStudioPage, {
          tastes: [],
          activeTaste: null,
          activeTasteSlug: "",
          onSelectTasteSlug: () => undefined,
          components: [detail.meta],
          selectedComponentSlug: detail.meta.slug,
          selectedComponent: detail,
          onSelectComponentSlug: () => undefined,
          onShowStatusToast: () => undefined,
          inspirations: [],
          session,
          publicationSourceRef,
          onOpenPublishDrawer: openPublishDrawer,
          getThumbUrl: (sha: string) => `thumb:${sha}`,
          getBlobUrl: (sha: string) => `blob:${sha}`,
        })
      : React.createElement(ComponentStudio, {
          component: detail,
          bridge: null,
          activeTaste: null,
          tasteOptions: [],
          activeTasteSlug: "",
          onSelectTasteSlug: () => undefined,
          onShowStatusToast: () => undefined,
          inspirations: [],
          session,
          publicationSourceRef,
          onOpenPublishDrawer: openPublishDrawer,
        });
  return React.createElement(
    React.Fragment,
    null,
    entryElement,
    publishRequest
      ? React.createElement(PublishComponentDrawer, {
          open: true,
          request: publishRequest,
          current: getPublicationContext,
          onList: () => listMyCommunityEffects(client, publishRequest.userId ?? ""),
          onSubmit: (payload) =>
            payload.kind === "edit"
              ? updateMyCommunityEffect(client, payload.input)
              : submitCommunityEffect(client, payload.input),
          accountMode: "Free",
          offline: false,
          onClose: () => setPublishRequest(null),
        })
      : null,
  );
}

it("blocks missing snapshot, remix provenance, invalid category, and undeclared rights before RPC", async () => {
  const { confirm, rpc } = api();
  const opened = context();
  for (const code of [undefined, "", "  \n\t "]) {
    const blank = context({ ...workshop, code } as unknown as PublicationSource);
    const result = await confirm(blank, blank);
    expect(result).toMatchObject({ kind: "error", message: "请先选择并填写当前组件的源码。" });
  }
  const badCategory = await confirm(opened, opened, {
    ...fields,
    category: "legacy" as never,
  });
  expect(badCategory).toMatchObject({ kind: "error", message: "请选择分类。" });
  const unselectedCategory = await confirm(opened, opened, {
    ...fields,
    category: "" as never,
  });
  expect(unselectedCategory).toMatchObject({ kind: "error", message: "请选择分类。" });
  const remixBlank = await confirm(opened, opened, {
    ...fields,
    sourceKind: "remix",
    sourceRef: "   ",
  });
  expect(remixBlank).toMatchObject({
    kind: "error",
    message: PUBLISH_REJECT_MESSAGES.REMIX_SOURCE_REQUIRED,
  });
  const undeclared = await confirm(opened, opened, { ...fields, rightsDeclared: false });
  expect(undeclared).toMatchObject({
    kind: "error",
    message: PUBLISH_REJECT_MESSAGES.DECLARATION_REQUIRED,
  });
  expect(rpc).not.toHaveBeenCalled();
});

it("walks FableStudioPage publish entry through drawer, App handler, and RPC with published feedback", async () => {
  const dom = setupMiniDom();
  try {
    const originalCode = "export default function EntryV1() { return <div>v1</div>; }\n";
    const snapshot = "export default function EntryV2() { return <div>snapshot v2</div>; }\n";
    const detail = makeEntryDetail(
      {
        slug: "fable-entry",
        name: "Fable Draft",
        category: "navigation",
        summary: "   ",
      },
      originalCode,
    );
    const rpc = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({
      data: {
        ok: true,
        id: "effect-fable",
        slug: "fable-draft",
        status: "published",
        reviewFlags: [],
      },
      error: null,
    }));
    const client = { rpc } as unknown as SupabaseClient;
    dom.mount(
      React.createElement(AppPublishHarness, {
        entry: "fable",
        detail,
        session: entrySession,
        client,
        userId: "author",
      }),
    );
    await flushAct();
    const editor = byTestId(dom.container, "fstudio-code-editor")[0];
    setFieldValue(editor, snapshot);
    await flushAct();
    await clickElement(byTestId(dom.container, "fstudio-publish")[0]);
    await flushAct();
    expect(byTestId(dom.container, "publish-component-drawer")).toHaveLength(1);
    expect(byTestId(dom.container, "publish-rights")[0]).toBeDefined();
    expect(
      (byTestId(dom.container, "publish-rights")[0] as unknown as { checked: boolean }).checked,
    ).toBeFalsy();

    // First click without the actively checked declaration is blocked.
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushAct();
    expect(rpc).not.toHaveBeenCalled();
    expect(dom.container.textContent).toContain(PUBLISH_REJECT_MESSAGES.DECLARATION_REQUIRED);

    checkRights(byTestId(dom.container, "publish-rights")[0]);
    await flushAct();
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushAct();
    expect(dom.container.textContent).toContain("确认投稿");
    expect(dom.container.textContent).toContain("snapshot v2");
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushAct();
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0]?.[0]).toBe("submit_community_effect");
    const args = rpc.mock.calls[0]?.[1] ?? {};
    expect(Object.keys(args).sort()).toEqual(
      [
        "p_category",
        "p_code_tsx",
        "p_cover_phash",
        "p_cover_sha256",
        "p_prompt_template",
        "p_rights_declared",
        "p_slug",
        "p_source_credit",
        "p_source_kind",
        "p_source_ref",
        "p_summary",
        "p_title",
      ].sort(),
    );
    expect(args).toMatchObject({
      p_title: "Fable Draft",
      p_category: "nav",
      p_summary: "",
      p_code_tsx: snapshot,
      p_prompt_template: "",
      p_rights_declared: true,
      p_source_kind: "original",
      p_source_ref: "",
      p_source_credit: "",
      p_cover_sha256: null,
      p_cover_phash: null,
    });
    expect(typeof args.p_slug).toBe("string");
    expect((args.p_slug as string).length).toBeGreaterThan(0);
    expect(dom.container.textContent).toContain("组件已公开。");
  } finally {
    dom.restore();
  }
});

it("walks ComponentStudio publish entry through drawer, App handler, and RPC with pending feedback after explicit category selection", async () => {
  const dom = setupMiniDom();
  try {
    const code = "export default function StudioEntry() { return <div>studio snapshot</div>; }\n";
    const detail = makeEntryDetail(
      {
        slug: "studio-entry",
        name: "Studio Draft",
        category: "micro-interaction",
        summary: "  Studio summary  ",
      },
      code,
    );
    const rpc = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({
      data: JSON.stringify({
        ok: true,
        id: "effect-studio",
        slug: "studio-draft",
        status: "pending",
        reviewFlags: ["NEW_ACCOUNT", "UNKNOWN_FLAG"],
      }),
      error: null,
    }));
    const client = { rpc } as unknown as SupabaseClient;
    dom.mount(
      React.createElement(AppPublishHarness, {
        entry: "studio",
        detail,
        session: entrySession,
        client,
        userId: "author",
      }),
    );
    await flushAct();
    await clickElement(byTestId(dom.container, "studio-open-publish")[0]);
    await flushAct();
    expect(byTestId(dom.container, "publish-component-drawer")).toHaveLength(1);
    const categorySelect = byTestId(dom.container, "publish-category")[0];
    expect(categorySelect?.value).toBe("");
    checkRights(byTestId(dom.container, "publish-rights")[0]);
    await flushAct();
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushAct();
    expect(rpc).not.toHaveBeenCalled();
    expect(dom.container.textContent).toContain("请选择分类。");

    setSelectValue(categorySelect, "card");
    await flushAct();
    setFieldValue(byTestId(dom.container, "publish-prompt-input")[0], "   ");
    await flushAct();
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushAct();
    expect(dom.container.textContent).toContain("确认投稿");
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushAct();
    expect(rpc).toHaveBeenCalledTimes(1);
    const args = rpc.mock.calls[0]?.[1] ?? {};
    expect(args).toMatchObject({
      p_title: "Studio Draft",
      p_category: "card",
      p_summary: "Studio summary",
      p_code_tsx: code,
      p_prompt_template: "",
      p_rights_declared: true,
      p_source_kind: "original",
      p_source_ref: "",
      p_source_credit: "",
    });
    expect(dom.container.textContent).toContain(`${PUBLISH_PENDING_NOTICE}。`);
  } finally {
    dom.restore();
  }
});

it("shows localized rejection guidance from the submit RPC without request fallback", async () => {
  const dom = setupMiniDom();
  try {
    const rpc = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({
      data: { ok: false, code: "G0_OFFICIAL_SOURCE", message: "raw-source-message" },
      error: null,
    }));
    const client = { rpc } as unknown as SupabaseClient;
    const opened = context({ ...workshop, category: "navigation" });
    dom.mount(
      React.createElement(PublishComponentDrawer, {
        open: true,
        request: opened,
        current: () => opened,
        onList: async () => ({ ok: true as const, effects: [] }),
        onSubmit: (payload) =>
          payload.kind === "edit"
            ? updateMyCommunityEffect(client, payload.input)
            : submitCommunityEffect(client, payload.input),
        onClose: () => undefined,
      }),
    );
    await flushAct();
    checkRights(byTestId(dom.container, "publish-rights")[0]);
    await flushAct();
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushAct();
    await clickElement(byTestId(dom.container, "publish-next-button")[0]);
    await flushAct();
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(dom.container.textContent).toContain(PUBLISH_REJECT_MESSAGES.G0_OFFICIAL_SOURCE);
    expect(dom.container.textContent).not.toContain("raw-source-message");
  } finally {
    dom.restore();
  }
});

it("wires App, both studio entries, and the drawer through the same publication source and submit handler", () => {
  const rendererRoot = path.resolve(import.meta.dirname, "..");
  const appSrc = fs.readFileSync(path.join(rendererRoot, "App.tsx"), "utf8");
  const fableSrc = fs.readFileSync(
    path.join(rendererRoot, "components/fable/FableStudioPage.tsx"),
    "utf8",
  );
  const studioSrc = fs.readFileSync(
    path.join(rendererRoot, "components/studio/ComponentStudio.tsx"),
    "utf8",
  );
  const gallerySrc = fs.readFileSync(
    path.join(rendererRoot, "components/workbench/components-gallery.tsx"),
    "utf8",
  );
  const fableElement = /<FableStudioPage[\s\S]*?\/>/.exec(appSrc)?.[0] ?? "";
  expect(fableElement).toContain("publicationSourceRef={publicationSourceRef}");
  expect(fableElement).toContain("onOpenPublishDrawer={openPublishDrawer}");
  const galleryElement = /<ComponentsGallery[\s\S]*?\/>/.exec(appSrc)?.[0] ?? "";
  expect(galleryElement).toContain("publicationSourceRef={publicationSourceRef}");
  expect(galleryElement).toContain("onOpenPublishDrawer={openPublishDrawer}");
  const studioElements = gallerySrc.match(/<ComponentStudio[\s\S]*?\/>/g) ?? [];
  expect(studioElements).toHaveLength(2);
  for (const element of studioElements) {
    expect(element).toContain("publicationSourceRef={publicationSourceRef}");
    expect(element).toContain("onOpenPublishDrawer={onOpenPublishDrawer}");
  }
  const drawerElement = /<PublishComponentDrawer[\s\S]*?\/>/.exec(appSrc)?.[0] ?? "";
  expect(drawerElement).toContain("request={publishRequest}");
  expect(drawerElement).toContain("current={getPublicationContext}");
  expect(drawerElement).toContain(
    'listMyCommunityEffects(supabaseRef.current, publishRequest.userId ?? "")',
  );
  expect(drawerElement).toContain("updateMyCommunityEffect(supabaseRef.current, payload.input)");
  expect(drawerElement).toContain("submitCommunityEffect(supabaseRef.current, payload.input)");
  expect(fableSrc).toMatch(/useWorkshopSource\(\s*publicationSourceRef/);
  expect(fableSrc).toContain('data-testid="fstudio-publish"');
  expect(studioSrc).toMatch(/useWorkshopSource\(\s*publicationSourceRef/);
  expect(studioSrc).toContain('data-testid="studio-open-publish"');
});
