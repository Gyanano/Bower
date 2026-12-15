import type { EffectParamValue } from "@/lib/effect-registry";

export type AccountMode = "Guest" | "Free" | "Pro" | "Offline";

export type QuotaActionKind = "react" | "prompt" | "publish";

export interface PendingEffectStash {
  effectId: string;
  params: Record<string, EffectParamValue>;
  vaultAccentHex: string | null;
  action: QuotaActionKind;
}

export interface EffectStashInput {
  effectId: string;
  params: Readonly<Record<string, EffectParamValue>>;
  vaultAccentHex?: string | null;
  action?: QuotaActionKind;
}

export interface QuotaState {
  mode: AccountMode;
  quota: number;
  /** Remaining Free allowance persisted across Guest/Pro/Offline mode switches. */
  freeQuota: number;
  pending: PendingEffectStash | null;
}

export type QuotaActionResult =
  | {
      kind: "blocked-offline";
      state: QuotaState;
      message: string;
    }
  | {
      kind: "login-required";
      state: QuotaState;
      stash: PendingEffectStash;
      message: string;
    }
  | {
      kind: "allowed";
      state: QuotaState;
      stash: PendingEffectStash;
      deducted: boolean;
      quotaAfter: number;
      message: string;
    }
  | {
      kind: "quota-exhausted";
      state: QuotaState;
      message: string;
    };

export interface LoginCompletionResult {
  state: QuotaState;
  restored: PendingEffectStash | null;
}

export interface QuotaStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface QuotaMachine {
  getState(): QuotaState;
  subscribe(listener: (state: QuotaState) => void): () => void;
  setAccountMode(mode: AccountMode): QuotaState;
  requestAction(input: EffectStashInput): QuotaActionResult;
  completeLogin(): LoginCompletionResult;
  reset(mode?: AccountMode): QuotaState;
}

export const QUOTA_STORAGE_KEY = "bower.effect-lab.quota.v1";
export const FREE_INITIAL_QUOTA = 2;
export const OFFLINE_BLOCKED_MESSAGE = "离线中 · 云端操作暂停，暗房仍可使用";

export const PRO_PRICING = {
  monthlyUsd: 5,
  yearlyUsd: 50,
  yearlyMonthsFree: 2,
  yearlyLabel: "$5 / 月 · $50 / 年",
} as const;

export const PUBLISH_QUOTA_RULES = {
  firstOrder: "5:1",
  steady: "10:1",
  featuredBonus: 2,
  perComponentMonthlyCap: 10,
  monthlySoftCap: 15,
  summary: "首单破冰 5:1 → 稳态 10:1 · 编辑精选 +2 · 单件 10 次/月 · 月 15 次软上限",
} as const;

export const QUALIFIED_USE_RULES = [
  {
    id: "real-integration",
    title: "真实项目集成",
    detail: "被复制的组件须进入已保存项目或页面并产生真实引用，才算一次有效使用。",
  },
  {
    id: "dedupe-window",
    title: "同源去重",
    detail: "同一账号 / 工作区 / 设备 24 小时内的重复使用只计 1 次，防止刷新刷量。",
  },
  {
    id: "official-copy",
    title: "官方复制链路",
    detail: "仅统计通过「复制带参 React / AI Prompt」成功写入系统剪贴板的使用。",
  },
  {
    id: "no-automation",
    title: "拒绝脚本与自动化",
    detail: "批量请求、无头浏览器与异常高频调用触发风控，不计入换次。",
  },
  {
    id: "healthy-original",
    title: "健康检查与原创",
    detail: "组件须通过代码可编译、依赖完整、预览可用、参数可复现检查，且无重复上架。",
  },
  {
    id: "delayed-review",
    title: "延迟结算可申诉",
    detail: "使用数据 T+1 对账，异常计数可申诉撤销，作弊记录永久清零。",
  },
] as const;

export const OAUTH_CONTRACT = {
  provider: "bower-web",
  authorizePath: "/auth/oauth/authorize",
  tokenPath: "/auth/session/exchange",
  scopes: ["account:read", "component:publish", "quota:read"],
} as const;

export function createInitialQuotaState(mode: AccountMode = "Guest"): QuotaState {
  return {
    mode,
    quota: mode === "Free" ? FREE_INITIAL_QUOTA : 0,
    freeQuota: FREE_INITIAL_QUOTA,
    pending: null,
  };
}

function cloneStash(input: EffectStashInput): PendingEffectStash {
  const params: Record<string, EffectParamValue> = {};
  for (const [key, value] of Object.entries(input.params ?? {})) {
    params[key] = value;
  }
  return {
    effectId: input.effectId,
    params,
    vaultAccentHex: input.vaultAccentHex ?? null,
    action: input.action ?? "react",
  };
}

function actionLabel(action: QuotaActionKind): string {
  if (action === "prompt") return "AI Prompt";
  if (action === "publish") return "发布";
  return "React";
}

export function setAccountMode(state: QuotaState, mode: AccountMode): QuotaState {
  if (state.mode === mode) return state;
  const freeQuota = state.freeQuota;
  if (mode === "Free") {
    return { mode: "Free", quota: freeQuota, freeQuota, pending: null };
  }
  if (mode === "Guest") {
    return { mode: "Guest", quota: 0, freeQuota, pending: null };
  }
  if (mode === "Offline") {
    return { mode: "Offline", quota: state.quota, freeQuota, pending: null };
  }
  return { mode: "Pro", quota: state.quota, freeQuota, pending: null };
}

export function requestAction(state: QuotaState, input: EffectStashInput): QuotaActionResult {
  if (state.mode === "Offline") {
    return {
      kind: "blocked-offline",
      state,
      message: OFFLINE_BLOCKED_MESSAGE,
    };
  }

  const stash = cloneStash(input);

  if (state.mode === "Guest") {
    const nextState: QuotaState = { ...state, pending: stash };
    return {
      kind: "login-required",
      state: nextState,
      stash,
      message: "登录后自动继续并获赠 2 次",
    };
  }

  if (state.mode === "Pro") {
    return {
      kind: "allowed",
      state,
      stash,
      deducted: false,
      quotaAfter: state.quota,
      message:
        stash.action === "publish"
          ? "可以发布组件 · Pro 不扣复制次数"
          : `已复制带参 ${actionLabel(stash.action)} · Pro 不扣次`,
    };
  }

  if (stash.action === "publish") {
    return {
      kind: "allowed",
      state,
      stash,
      deducted: false,
      quotaAfter: state.quota,
      message: "可以发布组件 · 发布不扣复制次数",
    };
  }

  if (state.quota <= 0) {
    return {
      kind: "quota-exhausted",
      state,
      message: "剩余 0 次 · 当前参数已保留，可继续调参或补充次数",
    };
  }

  const quotaAfter = state.quota - 1;
  const nextState: QuotaState = {
    ...state,
    quota: quotaAfter,
    freeQuota: state.mode === "Free" ? quotaAfter : state.freeQuota,
    pending: null,
  };
  const label = actionLabel(stash.action);
  return {
    kind: "allowed",
    state: nextState,
    stash,
    deducted: true,
    quotaAfter,
    message: `已复制带参 ${label} · 扣 1 次，剩余 ${quotaAfter} 次`,
  };
}

export function completeLogin(state: QuotaState): LoginCompletionResult {
  const restored = state.pending;
  if (state.mode === "Guest") {
    return {
      state: {
        mode: "Free",
        quota: state.freeQuota,
        freeQuota: state.freeQuota,
        pending: null,
      },
      restored,
    };
  }
  if (restored) {
    return { state: { ...state, pending: null }, restored };
  }
  return { state, restored: null };
}

export function getQuotaBalanceCopy(mode: AccountMode, quota: number): string {
  if (mode === "Guest") return `登录后可用 ${FREE_INITIAL_QUOTA} 次`;
  if (mode === "Pro") return "Pro · 不限次数";
  if (mode === "Offline") return "离线 · 仅本地可用";
  return `Free · ${quota} 次`;
}

export function getQuotaCostCopy(mode: AccountMode): string {
  if (mode === "Guest") return "每次复制扣 1 次，保留当前参数";
  if (mode === "Pro") return "复制不扣次数";
  if (mode === "Offline") return "复制与云端同步已暂停，重新联网后可用";
  return "每次复制扣 1 次，同一组件重复复制也计次";
}

function isAccountMode(value: unknown): value is AccountMode {
  return value === "Guest" || value === "Free" || value === "Pro" || value === "Offline";
}

function isParamValue(value: unknown): value is EffectParamValue {
  return typeof value === "string" || typeof value === "boolean" || typeof value === "number";
}

function parsePendingStash(value: unknown): PendingEffectStash | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.effectId !== "string" || !record.effectId) return null;
  const action =
    record.action === "react" || record.action === "prompt" || record.action === "publish"
      ? record.action
      : "react";
  const params: Record<string, EffectParamValue> = {};
  if (record.params && typeof record.params === "object" && !Array.isArray(record.params)) {
    for (const [key, param] of Object.entries(record.params as Record<string, unknown>)) {
      if (isParamValue(param)) params[key] = param;
    }
  }
  return {
    effectId: record.effectId,
    params,
    vaultAccentHex: typeof record.vaultAccentHex === "string" ? record.vaultAccentHex : null,
    action,
  };
}

export function parseQuotaSnapshot(raw: string | null | undefined): QuotaState | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    if (!isAccountMode(record.mode)) return null;
    const quota =
      typeof record.quota === "number" && Number.isFinite(record.quota)
        ? Math.max(0, Math.floor(record.quota))
        : record.mode === "Free"
          ? FREE_INITIAL_QUOTA
          : 0;
    const freeQuota =
      typeof record.freeQuota === "number" && Number.isFinite(record.freeQuota)
        ? Math.max(0, Math.floor(record.freeQuota))
        : record.mode === "Free"
          ? quota
          : FREE_INITIAL_QUOTA;
    return {
      mode: record.mode,
      quota,
      freeQuota,
      pending: parsePendingStash(record.pending),
    };
  } catch {
    return null;
  }
}

function resolveStorage(storage?: QuotaStorageLike | null): QuotaStorageLike | null {
  if (storage === null) return null;
  if (storage) return storage;
  try {
    const candidate = (globalThis as { localStorage?: QuotaStorageLike }).localStorage;
    return candidate ?? null;
  } catch {
    return null;
  }
}

export function loadQuotaState(
  storage?: QuotaStorageLike | null,
  fallbackMode: AccountMode = "Guest",
): QuotaState {
  const target = resolveStorage(storage);
  if (!target) return createInitialQuotaState(fallbackMode);
  try {
    return (
      parseQuotaSnapshot(target.getItem(QUOTA_STORAGE_KEY)) ?? createInitialQuotaState(fallbackMode)
    );
  } catch {
    return createInitialQuotaState(fallbackMode);
  }
}

export function saveQuotaState(state: QuotaState, storage?: QuotaStorageLike | null): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(QUOTA_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Persistence is best effort; the in-memory state machine stays authoritative.
  }
}

export function createQuotaMachine(options?: {
  storage?: QuotaStorageLike | null;
  initialMode?: AccountMode;
}): QuotaMachine {
  const storage = resolveStorage(options?.storage);
  let state = loadQuotaState(storage, options?.initialMode ?? "Guest");
  const listeners = new Set<(next: QuotaState) => void>();

  const commit = (next: QuotaState) => {
    if (next === state) return;
    state = next;
    saveQuotaState(state, storage);
    for (const listener of listeners) {
      listener(state);
    }
  };

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setAccountMode(mode) {
      const next = setAccountMode(state, mode);
      commit(next);
      return state;
    },
    requestAction(input) {
      const result = requestAction(state, input);
      commit(result.state);
      return result;
    },
    completeLogin() {
      const result = completeLogin(state);
      commit(result.state);
      return result;
    },
    reset(mode = "Guest") {
      commit(createInitialQuotaState(mode));
      return state;
    },
  };
}
