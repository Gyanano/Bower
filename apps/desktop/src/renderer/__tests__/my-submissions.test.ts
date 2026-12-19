import type { SupabaseClient } from "@supabase/supabase-js";
import * as React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { FableEffectsPage } from "@/components/fable/FableEffectsPage";
import type { LoadMySubmissions } from "@/components/fable/MySubmissions";
import {
  listMyModerationNotices,
  type ModerationNotice,
  type MyCommunityEffectSummary,
} from "@/lib/community-moderation";
import { createInitialQuotaState } from "@/lib/quota-state";
import { createMiniDispatchEvent, findMiniElements, setupMiniDom } from "./mini-dom-harness";

function effect(id: string, status: string): MyCommunityEffectSummary {
  return {
    id,
    status,
    title: "同名作品",
    category: "button",
    slug: id,
    summary: "",
    updatedAt: "",
  };
}

function notice(
  effectId: string,
  kind: ModerationNotice["kind"],
  message: string,
  readAt: string | null = null,
): ModerationNotice {
  return { id: message, effectId, kind, message, readAt, caseId: null, createdAt: "" };
}

let dom: ReturnType<typeof setupMiniDom>;
afterEach(() => dom.restore());

async function openMine(load: LoadMySubmissions, initial: string | null = "author") {
  dom = setupMiniDom();
  const onOpenLogin = vi.fn();
  const render = async (userId: string | null) => {
    await React.act(async () => {
      dom.mount(
        React.createElement(FableEffectsPage, {
          quotaState: createInitialQuotaState({ userId, authenticated: Boolean(userId) }),
          openEffectId: null,
          onOpenEffectChange: vi.fn(),
          loadMySubmissions: load,
          onOpenLogin,
        }),
      );
    });
  };
  const button = (text: string) =>
    findMiniElements(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.startsWith(text),
    )[0];
  const press = async (text: string) => {
    const target = button(text);
    expect(target).toBeDefined();
    await React.act(async () => {
      target?.dispatchEvent(createMiniDispatchEvent("click"));
    });
  };
  await render(initial);
  await press("我发布的");
  return { render, press, onOpenLogin, entry: () => button("我发布的")?.textContent };
}

it("loads only on entering My submissions, and re-checks decisions when returning", async () => {
  const load = vi.fn<LoadMySubmissions>().mockResolvedValue({
    effects: [effect("one", "pending")],
    notices: [],
  });
  const { press } = await openMine(load);
  expect(load).toHaveBeenCalledTimes(1);
  await press("全部特效");
  expect(load).toHaveBeenCalledTimes(1);
  load.mockResolvedValue({
    effects: [effect("one", "published")],
    notices: [notice("one", "approved", "审核通过")],
  });
  await press("我发布的");
  expect(load).toHaveBeenCalledTimes(2);
  expect(dom.container.textContent).toContain("已公开");
  expect(dom.container.textContent).toContain("1 条未读审核通知");
});

it("shows each state, links decisions by ID, and excludes receipts and unrelated notifications", async () => {
  const { entry } = await openMine(async () => ({
    effects: [effect("one", "pending"), effect("two", "published"), effect("three", "rejected")],
    notices: [
      notice("one", "info", "已收件"),
      notice("other", "rejected", "另一人的原因"),
      notice("three", "rejected", "缺少说明"),
      notice("two", "approved", "审核通过"),
    ],
  }));
  expect(entry()).toContain("2 未读");
  expect(entry()).toMatch(/3$/);
  const rows = findMiniElements(dom.container, (el) => el.tagName === "LI").map(
    (el) => el.textContent,
  );
  expect(rows).toHaveLength(3);
  expect(rows[0]).toContain("待审");
  expect(rows[0]).not.toContain("未读");
  expect(rows[1]).toContain("已公开");
  expect(rows[1]).not.toContain("缺少说明");
  expect(rows[2]).toContain("已驳回");
  expect(rows[2]).toContain("驳回原因：缺少说明");
  expect(dom.container.textContent).not.toMatch(/另一人的原因|已收件/);
});

it("keeps the newest read decision and never badges an older unread one", async () => {
  const { entry } = await openMine(async () => ({
    effects: [effect("one", "rejected")],
    notices: [
      notice("one", "info", "回执"),
      notice("one", "rejected", "最新说明", "2026-12-18"),
      notice("one", "rejected", "旧说明"),
    ],
  }));
  expect(dom.container.textContent).toContain("最新说明");
  expect(dom.container.textContent).not.toMatch(/旧说明|未读/);
  expect(entry()).toMatch(/1$/);
});

it("does not substitute a stale approval or invented reason for a missing rejection", async () => {
  await openMine(async () => ({
    effects: [effect("one", "rejected")],
    notices: [notice("one", "approved", "之前通过")],
  }));
  expect(dom.container.textContent).toContain("驳回原因：暂未获取");
  expect(dom.container.textContent).not.toMatch(/之前通过|未读/);
});

it("shows login, never queries as a guest and opens the login action", async () => {
  const load = vi.fn(async () => null);
  const { press, onOpenLogin } = await openMine(load, null);
  expect(dom.container.textContent).toContain("登录后查看");
  expect(load).not.toHaveBeenCalled();
  await press("登录账号");
  expect(onOpenLogin).toHaveBeenCalledOnce();
});

it("distinguishes a failed read from no submissions and retries", async () => {
  const load = vi.fn<LoadMySubmissions>().mockRejectedValue(new Error("private detail"));
  const { press } = await openMine(load);
  expect(dom.container.textContent).toContain("暂时无法读取投稿记录");
  expect(dom.container.textContent).not.toMatch(/还没有投稿|private detail/);
  load.mockResolvedValue({ effects: [], notices: [] });
  await press("重试");
  expect(dom.container.textContent).toContain("还没有投稿");
});

it("keeps statuses when notifications fail and obtains the reason on refresh", async () => {
  const effects = [effect("one", "rejected")];
  const load = vi.fn<LoadMySubmissions>().mockResolvedValue({ effects, notices: null });
  const { press, entry } = await openMine(load);
  expect(dom.container.textContent).toContain("审核通知读取失败");
  expect(dom.container.textContent).toContain("已驳回");
  expect(entry()).not.toContain("未读");
  load.mockResolvedValue({ effects, notices: [notice("one", "rejected", "请重新署名")] });
  await press("刷新");
  expect(dom.container.textContent).toContain("请重新署名");
  expect(entry()).toContain("1 未读");
});

it("discards stale reads on account changes and clears the badge on logout", async () => {
  let resolveOld!: (history: Awaited<ReturnType<LoadMySubmissions>>) => void;
  const old = new Promise<Awaited<ReturnType<LoadMySubmissions>>>((resolve) => {
    resolveOld = resolve;
  });
  const { render, entry } = await openMine(async (userId) =>
    userId === "author"
      ? old
      : {
          effects: [effect("fresh", "published")],
          notices: [notice("fresh", "approved", "新账号结果")],
        },
  );
  await render("other");
  await React.act(async () =>
    resolveOld({
      effects: [effect("stale", "rejected")],
      notices: [notice("stale", "rejected", "旧账号原因")],
    }),
  );
  expect(dom.container.textContent).toContain("新账号结果");
  expect(dom.container.textContent).not.toContain("旧账号原因");
  await render(null);
  expect(entry()).not.toContain("未读");
  expect(dom.container.textContent).not.toContain("新账号结果");
});

it("pins the verified token and uses a stable second page for older decisions", async () => {
  const query = {
    select: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    range: vi.fn().mockReturnThis(),
    setHeader: vi.fn().mockResolvedValue({ data: [], error: null }),
  };
  const client = { from: () => query } as unknown as SupabaseClient;
  expect(
    await listMyModerationNotices(client, 100, { accessToken: "test-session", offset: 100 }),
  ).toEqual({ ok: true, notices: [] });
  expect(query.order).toHaveBeenLastCalledWith("id", { ascending: false });
  expect(query.range).toHaveBeenCalledWith(100, 199);
  expect(query.setHeader).toHaveBeenCalledWith("Authorization", "Bearer test-session");
});
