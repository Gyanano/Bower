import {
  type AuthSessionRemovalMatch,
  type AuthStorageRemovalResult,
  type BowerHostBridge,
  createAuthSessionRemovalMatch,
  doesSessionMatchRemoval,
  evaluateAuthStorageRemoval,
  hasAuthSessionRemovalCriteria,
} from "@bower/shared";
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

export interface AtomicSessionRemovalStorage extends SupportedStorage {
  /**
   * Synchronous compare-and-remove primitive. In production this is an atomic main-process
   * IPC handler; the in-memory adapter implements the same fail-closed evaluation.
   */
  removeSessionIfMatches?: (
    key: string,
    match: AuthSessionRemovalMatch,
  ) => Promise<AuthStorageRemovalResult> | AuthStorageRemovalResult;
}

export function createMemoryStorageAdapter(): AtomicSessionRemovalStorage {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
    removeSessionIfMatches: (key, match) => {
      const outcome = evaluateAuthStorageRemoval(key, store.get(key) ?? null, match);
      if (outcome === "removed") {
        store.delete(key);
        return { removed: true, outcome };
      }
      return { removed: false, outcome };
    },
  };
}

export function createPreloadStorageAdapter(
  bridge?: Pick<BowerHostBridge, "auth"> | null,
): AtomicSessionRemovalStorage {
  const auth = bridge?.auth;
  if (!auth) {
    return createMemoryStorageAdapter();
  }
  const adapter: AtomicSessionRemovalStorage = {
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
  const removeIfMatches = (
    auth as {
      storageRemoveSessionIfMatches?: (
        key: string,
        match: AuthSessionRemovalMatch,
      ) => Promise<AuthStorageRemovalResult>;
    }
  ).storageRemoveSessionIfMatches;
  if (typeof removeIfMatches === "function") {
    adapter.removeSessionIfMatches = async (key, match) => {
      try {
        return await removeIfMatches.call(auth, key, match);
      } catch {
        // Fail closed on bridge/IPC errors: preserve the slot and report it as unverified.
        return { removed: false, outcome: "unparseable" };
      }
    };
  }
  return adapter;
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
  match: AuthSessionRemovalMatch | null;
  preservedDifferentSession: boolean;
  preservedUnparseableSession: boolean;
}

export interface PkceSafeStorage {
  storage: SupportedStorage;
  beginLocalSignOut: (match?: AuthSessionRemovalMatch | Iterable<string>) => LocalSignOutContext;
  endLocalSignOut: () => void;
  didPreserveDifferentSession: () => boolean;
  didPreserveUnparseableSession: () => boolean;
}

function sanitizeRemovalMatch(
  match: AuthSessionRemovalMatch | null | undefined,
): AuthSessionRemovalMatch | null {
  if (!match) {
    return null;
  }
  const accessTokens = (match.accessTokens ?? []).filter(
    (token): token is string => typeof token === "string" && token.trim().length > 0,
  );
  const refreshTokens = (match.refreshTokens ?? []).filter(
    (token): token is string => typeof token === "string" && token.trim().length > 0,
  );
  const userIds = (match.userIds ?? []).filter(
    (id): id is string => typeof id === "string" && id.trim().length > 0,
  );
  const sessionOwners = (match.sessionOwners ?? []).filter(
    (owner) =>
      owner &&
      typeof owner.userId === "string" &&
      owner.userId.trim().length > 0 &&
      typeof owner.sessionId === "string" &&
      owner.sessionId.trim().length > 0,
  );
  const out: AuthSessionRemovalMatch = {};
  if (accessTokens.length > 0) out.accessTokens = accessTokens;
  if (refreshTokens.length > 0) out.refreshTokens = refreshTokens;
  if (userIds.length > 0) out.userIds = userIds;
  if (sessionOwners.length > 0) out.sessionOwners = sessionOwners;
  return hasAuthSessionRemovalCriteria(out) ? out : null;
}

function normalizeLocalSignOutMatch(
  input?: AuthSessionRemovalMatch | Iterable<string>,
): AuthSessionRemovalMatch | null {
  if (!input) {
    return null;
  }
  const maybeIterable = input as { [Symbol.iterator]?: unknown };
  if (typeof maybeIterable[Symbol.iterator] === "function") {
    return sanitizeRemovalMatch(
      createAuthSessionRemovalMatch({ tokens: [...(input as Iterable<string>)] }),
    );
  }
  return sanitizeRemovalMatch(input as AuthSessionRemovalMatch);
}

/**
 * Local session teardown (stale/canceled login cleanup) must remove only the persisted
 * session, never the PKCE verifier slots of another in-flight OAuth attempt. supabase-js
 * `signOut({scope:"local"})` removes every PKCE verifier through the same storage
 * `removeItem` calls, so suppress those removals only for the duration of our wrapped
 * local signOut while still clearing the session key and in-memory auth state.
 *
 * Cleanup is also session-guarded: callers describe which exact session identity(ies)
 * they intend to discard (access/refresh tokens plus userId + JWT session_id lineage).
 * Deletion is delegated to the storage's atomic `removeSessionIfMatches` primitive when
 * available (production main-process IPC). A rotated token from the same login keeps the
 * same JWT `session_id` and is still removed; a different login (even the same userId)
 * has a new `session_id` and is preserved. Malformed/unknown storage formats fail closed
 * (preserved, never silently deleted).
 */
export function createPkceSafeStorage(storage: SupportedStorage): PkceSafeStorage {
  const contexts: LocalSignOutContext[] = [];
  const activeContext = (): LocalSignOutContext | null => contexts[contexts.length - 1] ?? null;

  const guardedRemove = async (context: LocalSignOutContext, key: string): Promise<void> => {
    if (context.preservedDifferentSession) {
      return;
    }
    const match = context.match;
    if (!match) {
      await storage.removeItem(key);
      return;
    }
    const atomic = (storage as AtomicSessionRemovalStorage).removeSessionIfMatches;
    if (typeof atomic === "function") {
      let result: AuthStorageRemovalResult;
      try {
        result = await atomic.call(storage, key, match);
      } catch {
        // Fail closed: an unverified removal must not fall back to a blind delete.
        context.preservedDifferentSession = true;
        return;
      }
      if (result.outcome === "preserved") {
        context.preservedDifferentSession = true;
        return;
      }
      if (result.outcome === "unparseable") {
        context.preservedUnparseableSession = true;
        context.preservedDifferentSession = true;
        return;
      }
      // "removed" (already deleted by the primitive) or "absent" (nothing stored).
      return;
    }
    // Fallback for plain SupportedStorage doubles without an atomic primitive: evaluate the
    // exact raw slot immediately before deletion with the same fail-closed matcher.
    let raw: string | null;
    try {
      raw = await storage.getItem(key);
    } catch {
      context.preservedDifferentSession = true;
      return;
    }
    const outcome = evaluateAuthStorageRemoval(key, raw, match);
    if (outcome === "preserved") {
      context.preservedDifferentSession = true;
      return;
    }
    if (outcome === "unparseable") {
      context.preservedUnparseableSession = true;
      context.preservedDifferentSession = true;
      return;
    }
    if (outcome === "removed") {
      await storage.removeItem(key);
    }
  };

  return {
    storage: {
      getItem: (key) => storage.getItem(key),
      setItem: (key, value) => storage.setItem(key, value),
      removeItem: async (key) => {
        const context = activeContext();
        if (context && isPkceStorageKey(key)) {
          return;
        }
        if (context?.match) {
          await guardedRemove(context, key);
          return;
        }
        await storage.removeItem(key);
      },
    },
    beginLocalSignOut: (input?: AuthSessionRemovalMatch | Iterable<string>) => {
      const context: LocalSignOutContext = {
        match: normalizeLocalSignOutMatch(input),
        preservedDifferentSession: false,
        preservedUnparseableSession: false,
      };
      contexts.push(context);
      return context;
    },
    endLocalSignOut: () => {
      contexts.pop();
    },
    didPreserveDifferentSession: () => activeContext()?.preservedDifferentSession ?? false,
    didPreserveUnparseableSession: () => activeContext()?.preservedUnparseableSession ?? false,
  };
}

export interface TokenGuardedLocalSignOutResult {
  attempted: boolean;
  preservedDifferentSession: boolean;
  preservedUnparseableSession?: boolean;
}

type GuardedAuthClient = {
  signOutLocalIfTokenMatches?: (
    expectedAccessTokens: ReadonlySet<string>,
  ) => Promise<TokenGuardedLocalSignOutResult>;
  signOutLocalIfSessionMatches?: (
    match: AuthSessionRemovalMatch,
  ) => Promise<TokenGuardedLocalSignOutResult>;
};

/**
 * Clears the locally persisted session only when its actual stored session still belongs
 * to the identity lineage the caller observed. Delegates to the client's session-guarded
 * helper (which routes production storage through the atomic main IPC primitive).
 */
export async function signOutLocalSessionIfSessionMatches(
  client: SupabaseClient | null,
  matchInput: AuthSessionRemovalMatch,
): Promise<TokenGuardedLocalSignOutResult> {
  const match = sanitizeRemovalMatch(matchInput);
  if (!client || !match) {
    return { attempted: false, preservedDifferentSession: false };
  }
  const auth = client.auth as unknown as GuardedAuthClient;
  if (typeof auth.signOutLocalIfSessionMatches === "function") {
    return auth.signOutLocalIfSessionMatches(match);
  }
  // Fallback for SDK doubles without the guarded helper: re-read immediately before
  // signOut so a mismatched session fails closed without deleting it.
  let currentSession: {
    access_token?: string | null;
    refresh_token?: string | null;
    user?: { id?: string | null } | null;
  } | null = null;
  try {
    const current = await client.auth.getSession();
    currentSession = current?.data?.session ?? null;
  } catch {
    return { attempted: false, preservedDifferentSession: false };
  }
  if (!currentSession?.access_token) {
    return { attempted: false, preservedDifferentSession: false };
  }
  if (!doesSessionMatchRemoval(currentSession, match)) {
    return { attempted: false, preservedDifferentSession: true };
  }
  await client.auth.signOut({ scope: "local" });
  return { attempted: true, preservedDifferentSession: false };
}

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
  if (typeof auth.signOutLocalIfSessionMatches === "function") {
    return signOutLocalSessionIfSessionMatches(
      client,
      createAuthSessionRemovalMatch({ tokens: [...expected] }),
    );
  }
  if (typeof auth.signOutLocalIfTokenMatches === "function") {
    return auth.signOutLocalIfTokenMatches(expected);
  }
  return signOutLocalSessionIfSessionMatches(
    client,
    createAuthSessionRemovalMatch({ tokens: [...expected] }),
  );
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
  // Local sign-outs share one storage adapter context; serializing them keeps each
  // call's expected-session guard bound to its own SDK removal sequence even if two
  // cleanup flows overlap (N1: no shared LIFO stack assumption).
  let localSignOutChain: Promise<void> = Promise.resolve();
  const serializeLocalSignOut = <T>(task: () => Promise<T>): Promise<T> => {
    const run = localSignOutChain.then(task, task);
    localSignOutChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const originalSignOut = client.auth.signOut.bind(client.auth);
  client.auth.signOut = async (
    signOutOptions?: Parameters<SupabaseClient["auth"]["signOut"]>[0],
  ) => {
    if (signOutOptions?.scope === "local") {
      return serializeLocalSignOut(async () => {
        pkceSafe.beginLocalSignOut();
        try {
          return await originalSignOut(signOutOptions);
        } finally {
          pkceSafe.endLocalSignOut();
        }
      });
    }
    return originalSignOut(signOutOptions);
  };
  const guardedAuth = client.auth as unknown as GuardedAuthClient;
  guardedAuth.signOutLocalIfSessionMatches = async (
    match: AuthSessionRemovalMatch,
  ): Promise<TokenGuardedLocalSignOutResult> => {
    const sanitized = sanitizeRemovalMatch(match);
    if (!sanitized) {
      return { attempted: false, preservedDifferentSession: false };
    }
    return serializeLocalSignOut(async () => {
      const context = pkceSafe.beginLocalSignOut(sanitized);
      try {
        const result = await originalSignOut({ scope: "local" });
        return {
          attempted: !result?.error,
          preservedDifferentSession: context.preservedDifferentSession,
          preservedUnparseableSession: context.preservedUnparseableSession,
        };
      } finally {
        pkceSafe.endLocalSignOut();
      }
    });
  };
  guardedAuth.signOutLocalIfTokenMatches = async (
    expectedAccessTokens: ReadonlySet<string>,
  ): Promise<TokenGuardedLocalSignOutResult> => {
    const sessionMatch = sanitizeRemovalMatch(
      createAuthSessionRemovalMatch({ tokens: [...expectedAccessTokens] }),
    );
    if (!sessionMatch) {
      return { attempted: false, preservedDifferentSession: false };
    }
    return (
      guardedAuth.signOutLocalIfSessionMatches?.(sessionMatch) ?? {
        attempted: false,
        preservedDifferentSession: false,
      }
    );
  };
  return client;
}
