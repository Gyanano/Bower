export interface MockChromeState {
  runtimeId: string;
  localStore: Map<string, unknown>;
  syncStore: Map<string, unknown>;
  accessLevels: string[];
  sessionRules: Array<Record<string, unknown>>;
  ruleHistory: Array<{ op: "add" | "remove" | "cleanup"; ruleIds: number[]; rules?: unknown[] }>;
  alarms: Map<string, { name: string; periodInMinutes?: number }>;
  badgeText: string;
  badgeColor: string;
  sentTabMessages: Array<{ tabId: number; message: unknown; options?: unknown }>;
  contextMenus: Array<Record<string, unknown>>;
}

export function createMockChrome(options: {
  runtimeId?: string;
  initialLocal?: Record<string, unknown>;
  initialSessionRules?: Array<Record<string, unknown>>;
  executeScriptImpl?: (injection: Record<string, unknown>) => Promise<Array<{ result: unknown }>>;
  onUpdateSessionRules?: (change: {
    addRules?: Array<Record<string, unknown>>;
    removeRuleIds?: number[];
  }) => Promise<void> | void;
} = {}) {
  const state: MockChromeState = {
    runtimeId: options.runtimeId ?? "test-ext-id-bower",
    localStore: new Map(Object.entries(options.initialLocal ?? {})),
    syncStore: new Map(),
    accessLevels: [],
    sessionRules: [...(options.initialSessionRules ?? [])],
    ruleHistory: [],
    alarms: new Map(),
    badgeText: "",
    badgeColor: "",
    sentTabMessages: [],
    contextMenus: [],
  };

  const listeners = {
    onInstalled: [] as Array<() => void>,
    onStartup: [] as Array<() => void>,
    onAlarm: [] as Array<(alarm: { name: string }) => void>,
    onClicked: [] as Array<(info: unknown, tab: unknown) => Promise<void> | void>,
    onMessage: [] as Array<(msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => boolean | void>,
  };

  const chromeApi = {
    runtime: {
      id: state.runtimeId,
      lastError: null as { message: string } | null,
      onInstalled: { addListener: (fn: () => void) => listeners.onInstalled.push(fn) },
      onStartup: { addListener: (fn: () => void) => listeners.onStartup.push(fn) },
      onMessage: {
        addListener: (
          fn: (msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => boolean | void,
        ) => listeners.onMessage.push(fn),
      },
      sendMessage: async (msg: unknown, cb?: (res: unknown) => void) => {
        const sender = {
          id: state.runtimeId,
          url: `chrome-extension://${state.runtimeId}/popup.html`,
        };
        const response = await new Promise<unknown>((resolve) => {
          for (const handler of listeners.onMessage) {
            handler(msg, sender, resolve);
          }
        });
        cb?.(response);
        return response;
      },
    },
    storage: {
      local: {
        setAccessLevel: async (opts: { accessLevel: string }) => {
          state.accessLevels.push(opts.accessLevel);
        },
        get: (keys: string | string[] | null, cb?: (res: Record<string, unknown>) => void) => {
          const out: Record<string, unknown> = {};
          const keyList =
            keys === null
              ? Array.from(state.localStore.keys())
              : Array.isArray(keys)
                ? keys
                : [keys];
          for (const k of keyList) {
            if (state.localStore.has(k)) {
              out[k] = state.localStore.get(k);
            }
          }
          cb?.(out);
          return Promise.resolve(out);
        },
        set: (values: Record<string, unknown>, cb?: () => void) => {
          for (const [k, v] of Object.entries(values)) {
            state.localStore.set(k, v);
          }
          cb?.();
          return Promise.resolve();
        },
        remove: (keys: string | string[], cb?: () => void) => {
          for (const k of Array.isArray(keys) ? keys : [keys]) {
            state.localStore.delete(k);
          }
          cb?.();
          return Promise.resolve();
        },
      },
      sync: {
        get: () => {
          throw new Error("chrome.storage.sync MUST NOT be accessed");
        },
        set: () => {
          throw new Error("chrome.storage.sync MUST NOT be accessed");
        },
      },
    },
    alarms: {
      get: (name: string, cb?: (alarm: unknown) => void) => {
        const alarm = state.alarms.get(name) ?? null;
        cb?.(alarm);
        return Promise.resolve(alarm);
      },
      create: async (name: string, info: { periodInMinutes?: number }) => {
        state.alarms.set(name, { name, ...info });
      },
      onAlarm: {
        addListener: (fn: (alarm: { name: string }) => void) => listeners.onAlarm.push(fn),
      },
    },
    action: {
      setBadgeText: async ({ text }: { text: string }) => {
        state.badgeText = text;
      },
      setBadgeBackgroundColor: async ({ color }: { color: string }) => {
        state.badgeColor = color;
      },
    },
    contextMenus: {
      removeAll: (cb?: () => void) => {
        state.contextMenus.length = 0;
        cb?.();
        return Promise.resolve();
      },
      create: (item: Record<string, unknown>) => {
        state.contextMenus.push(item);
      },
      onClicked: {
        addListener: (fn: (info: unknown, tab: unknown) => Promise<void> | void) =>
          listeners.onClicked.push(fn),
      },
    },
    tabs: {
      sendMessage: async (tabId: number, message: unknown, opts?: unknown, cb?: (res: unknown) => void) => {
        state.sentTabMessages.push({ tabId, message, options: opts });
        cb?.(null);
        return null;
      },
    },
    declarativeNetRequest: {
      getSessionRules: async () => [...state.sessionRules],
      updateSessionRules: async (change: {
        addRules?: Array<Record<string, unknown>>;
        removeRuleIds?: number[];
      }) => {
        await options.onUpdateSessionRules?.(change);
        if (Array.isArray(change.removeRuleIds) && change.removeRuleIds.length > 0) {
          const removeSet = new Set(change.removeRuleIds);
          state.sessionRules = state.sessionRules.filter((r) => !removeSet.has(Number(r.id)));
          state.ruleHistory.push({ op: "remove", ruleIds: [...change.removeRuleIds] });
        }
        if (Array.isArray(change.addRules) && change.addRules.length > 0) {
          for (const rule of change.addRules) {
            state.sessionRules.push(rule);
          }
          state.ruleHistory.push({
            op: "add",
            ruleIds: change.addRules.map((r) => Number(r.id)),
            rules: change.addRules,
          });
        }
      },
    },
    scripting: {
      executeScript: async (injection: Record<string, unknown>) => {
        if (options.executeScriptImpl) {
          return options.executeScriptImpl(injection);
        }
        return [{ result: { ok: false, error: "No executeScript mock" } }];
      },
    },
  };

  return { chromeApi, state, listeners };
}
