import type { BowerHostBridge } from "@bower/shared";
import { createClient, type SupabaseClient, type SupportedStorage } from "@supabase/supabase-js";

export interface SupabaseEnvLike {
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_PUBLISHABLE_KEY?: string;
}

export interface SupabaseRuntimeConfig {
  url: string;
  origin: string;
  publishableKey: string;
}

function readDefaultEnv(): SupabaseEnvLike {
  try {
    const metaEnv = (import.meta as unknown as { env?: SupabaseEnvLike }).env;
    return {
      VITE_SUPABASE_URL: metaEnv?.VITE_SUPABASE_URL,
      VITE_SUPABASE_PUBLISHABLE_KEY: metaEnv?.VITE_SUPABASE_PUBLISHABLE_KEY,
    };
  } catch {
    return {};
  }
}

export function resolveSupabaseConfig(
  envOverride?: SupabaseEnvLike | Record<string, unknown> | null,
): SupabaseRuntimeConfig | null {
  const env = (envOverride ?? readDefaultEnv()) as Record<string, unknown>;
  const rawUrl = typeof env.VITE_SUPABASE_URL === "string" ? env.VITE_SUPABASE_URL.trim() : "";
  const rawKey =
    typeof env.VITE_SUPABASE_PUBLISHABLE_KEY === "string"
      ? env.VITE_SUPABASE_PUBLISHABLE_KEY.trim()
      : "";
  if (!rawUrl || !rawKey) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || !parsed.hostname) {
    return null;
  }
  return {
    url: parsed.origin,
    origin: parsed.origin,
    publishableKey: rawKey,
  };
}

export function createMemoryStorageAdapter(): SupportedStorage {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
}

export function createPreloadStorageAdapter(
  bridge?: Pick<BowerHostBridge, "auth"> | null,
): SupportedStorage {
  const auth = bridge?.auth;
  if (!auth) {
    return createMemoryStorageAdapter();
  }
  return {
    getItem: async (key) => {
      try {
        return await auth.storageGetItem(key);
      } catch {
        return null;
      }
    },
    setItem: async (key, value) => {
      try {
        await auth.storageSetItem(key, value);
      } catch {
        // Session persistence is best-effort; Supabase keeps the active session in memory.
      }
    },
    removeItem: async (key) => {
      try {
        await auth.storageRemoveItem(key);
      } catch {
        // Sign-out state is still cleared client-side.
      }
    },
  };
}

function resolveWindowBridge(): Pick<BowerHostBridge, "auth"> | null {
  if (typeof window === "undefined") {
    return null;
  }
  return window.bowerBridge ?? null;
}

function isPkceStorageKey(key: string): boolean {
  return key.includes("code-verifier");
}

export interface PkceSafeStorage {
  storage: SupportedStorage;
  beginLocalSignOut: () => void;
  endLocalSignOut: () => void;
}

/**
 * Local session teardown (stale/canceled login cleanup) must remove only the persisted
 * session, never the PKCE verifier slots of another in-flight OAuth attempt. supabase-js
 * `signOut({scope:"local"})` removes every PKCE verifier through the same storage
 * `removeItem` calls, so suppress those removals only for the duration of our wrapped
 * local signOut while still clearing the session key and in-memory auth state.
 */
export function createPkceSafeStorage(storage: SupportedStorage): PkceSafeStorage {
  let preservePkce = 0;
  return {
    storage: {
      getItem: (key) => storage.getItem(key),
      setItem: (key, value) => storage.setItem(key, value),
      removeItem: async (key) => {
        if (preservePkce > 0 && isPkceStorageKey(key)) {
          return;
        }
        await storage.removeItem(key);
      },
    },
    beginLocalSignOut: () => {
      preservePkce += 1;
    },
    endLocalSignOut: () => {
      preservePkce = Math.max(0, preservePkce - 1);
    },
  };
}

export function createRendererSupabaseClient(options?: {
  config?: SupabaseRuntimeConfig | null;
  storage?: SupportedStorage;
  bridge?: Pick<BowerHostBridge, "auth"> | null;
  fetch?: typeof fetch;
}): SupabaseClient | null {
  const config = options?.config === undefined ? resolveSupabaseConfig() : options.config;
  if (!config) {
    return null;
  }
  const baseStorage =
    options?.storage ??
    createPreloadStorageAdapter(
      options?.bridge === undefined ? resolveWindowBridge() : options.bridge,
    );
  const pkceSafe = createPkceSafeStorage(baseStorage);
  const client = createClient(config.url, config.publishableKey, {
    auth: {
      flowType: "pkce",
      detectSessionInUrl: false,
      persistSession: true,
      autoRefreshToken: true,
      storage: pkceSafe.storage,
    },
    ...(options?.fetch
      ? {
          global: {
            fetch: options.fetch,
          },
        }
      : {}),
  });
  const originalSignOut = client.auth.signOut.bind(client.auth);
  client.auth.signOut = async (
    signOutOptions?: Parameters<SupabaseClient["auth"]["signOut"]>[0],
  ) => {
    if (signOutOptions?.scope === "local") {
      pkceSafe.beginLocalSignOut();
      try {
        return await originalSignOut(signOutOptions);
      } finally {
        pkceSafe.endLocalSignOut();
      }
    }
    return originalSignOut(signOutOptions);
  };
  return client;
}
