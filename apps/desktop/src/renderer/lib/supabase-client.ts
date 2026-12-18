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

export interface LocalSignOutContext {
  expectedAccessTokens: ReadonlySet<string> | null;
  preservedDifferentSession: boolean;
}

export interface PkceSafeStorage {
  storage: SupportedStorage;
  beginLocalSignOut: (expectedAccessTokens?: Iterable<string>) => LocalSignOutContext;
  endLocalSignOut: () => void;
  didPreserveDifferentSession: () => boolean;
}

function extractStoredAccessToken(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      typeof (parsed as { access_token?: unknown }).access_token === "string"
    ) {
      const token = (parsed as { access_token: string }).access_token;
      return token.trim().length > 0 ? token : null;
    }
  } catch {
    // Non-JSON storage values are handled by the normal remove path.
  }
  return null;
}

/**
 * Local session teardown (stale/canceled login cleanup) must remove only the persisted
 * session, never the PKCE verifier slots of another in-flight OAuth attempt. supabase-js
 * `signOut({scope:"local"})` removes every PKCE verifier through the same storage
 * `removeItem` calls, so suppress those removals only for the duration of our wrapped
 * local signOut while still clearing the session key and in-memory auth state.
 *
 * Cleanup is also token-guarded: when callers know which actual session token(s) they
 * intend to discard, a newer session write that lands after the last read must survive.
 * The storage adapter re-reads the raw slot at removal time and skips deletion when a
 * different access token is present.
 */
export function createPkceSafeStorage(storage: SupportedStorage): PkceSafeStorage {
  const contexts: LocalSignOutContext[] = [];
  return {
    storage: {
      getItem: (key) => storage.getItem(key),
      setItem: (key, value) => storage.setItem(key, value),
      removeItem: async (key) => {
        const context = contexts[contexts.length - 1] ?? null;
        if (context && isPkceStorageKey(key)) {
          return;
        }
        if (context?.expectedAccessTokens && context.expectedAccessTokens.size > 0) {
          if (context.preservedDifferentSession) {
            return;
          }
          if (!isPkceStorageKey(key)) {
            const raw = await storage.getItem(key);
            const token = extractStoredAccessToken(raw);
            if (token && !context.expectedAccessTokens.has(token)) {
              context.preservedDifferentSession = true;
              return;
            }
          }
        }
        await storage.removeItem(key);
      },
    },
    beginLocalSignOut: (expectedAccessTokens?: Iterable<string>) => {
      const tokens = expectedAccessTokens ? new Set(expectedAccessTokens) : null;
      const context: LocalSignOutContext = {
        expectedAccessTokens: tokens,
        preservedDifferentSession: false,
      };
      contexts.push(context);
      return context;
    },
    endLocalSignOut: () => {
      contexts.pop();
    },
    didPreserveDifferentSession: () =>
      contexts[contexts.length - 1]?.preservedDifferentSession ?? false,
  };
}

export interface TokenGuardedLocalSignOutResult {
  attempted: boolean;
  preservedDifferentSession: boolean;
}

type GuardedAuthClient = {
  signOutLocalIfTokenMatches?: (
    expectedAccessTokens: ReadonlySet<string>,
  ) => Promise<TokenGuardedLocalSignOutResult>;
};

/**
 * Clears the locally persisted session only when its actual stored access token still
 * matches one of the tokens the caller observed. A newer session that lands in storage
 * after the last read is preserved rather than deleted by a blind local signOut.
 */
export async function signOutLocalSessionIfTokenMatches(
  client: SupabaseClient | null,
  expectedAccessTokens: Iterable<string>,
): Promise<TokenGuardedLocalSignOutResult> {
  const expected = new Set<string>();
  for (const token of expectedAccessTokens) {
    if (typeof token === "string" && token.trim().length > 0) {
      expected.add(token);
    }
  }
  if (!client || expected.size === 0) {
    return { attempted: false, preservedDifferentSession: false };
  }
  const auth = client.auth as unknown as GuardedAuthClient;
  if (typeof auth.signOutLocalIfTokenMatches === "function") {
    return auth.signOutLocalIfTokenMatches(expected);
  }
  // Fallback for SDK doubles without the guarded helper: re-read immediately before
  // signOut so a mismatched token fails closed without deleting it.
  let currentToken: string | null = null;
  try {
    const current = await client.auth.getSession();
    currentToken = current?.data?.session?.access_token ?? null;
  } catch {
    return { attempted: false, preservedDifferentSession: false };
  }
  if (!currentToken) {
    return { attempted: false, preservedDifferentSession: false };
  }
  if (!expected.has(currentToken)) {
    return { attempted: false, preservedDifferentSession: true };
  }
  await client.auth.signOut({ scope: "local" });
  return { attempted: true, preservedDifferentSession: false };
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
  (client.auth as unknown as GuardedAuthClient).signOutLocalIfTokenMatches = async (
    expectedAccessTokens: ReadonlySet<string>,
  ): Promise<TokenGuardedLocalSignOutResult> => {
    const context = pkceSafe.beginLocalSignOut(expectedAccessTokens);
    try {
      const result = await originalSignOut({ scope: "local" });
      return {
        attempted: !result?.error,
        preservedDifferentSession: context.preservedDifferentSession,
      };
    } finally {
      pkceSafe.endLocalSignOut();
    }
  };
  return client;
}
