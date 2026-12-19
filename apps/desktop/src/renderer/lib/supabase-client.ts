import {
  type AuthSessionRemovalMatch,
  type AuthStorageRemovalOutcome,
  type AuthStorageRemovalResult,
  type BowerHostBridge,
  createAuthSessionRemovalMatch,
  doesSessionMatchRemoval,
  evaluateAuthStorageRemovalWithParent,
  hasAuthSessionRemovalCriteria,
} from "@bower/shared";
import {
  createClient,
  type Session,
  type SupabaseClient,
  type SupportedStorage,
} from "@supabase/supabase-js";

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
  /**
   * Registers a revoked/canceled session identity with the storage owner and immediately
   * attempts cleanup atomically. The owner must not return or accept that identity until it
   * has been confirmed absent, even across renderer remounts/new SDK clients.
   */
  registerSessionRevocation?: (
    key: string,
    match: AuthSessionRemovalMatch,
  ) => Promise<AuthStorageRemovalResult> | AuthStorageRemovalResult;
}

export function createMemoryStorageAdapter(): AtomicSessionRemovalStorage {
  const store = new Map<string, string>();
  const revocations: Array<{ key: string; match: AuthSessionRemovalMatch }> = [];
  const parentRaw = (key: string): string | null =>
    isAuthSessionUserStorageKey(key) ? (store.get(key.slice(0, -"-user".length)) ?? null) : null;
  const revokedOutcome = (key: string, raw: string | null): AuthStorageRemovalOutcome => {
    if (raw === null || raw === "") {
      return "absent";
    }
    let matched = false;
    for (const record of revocations) {
      if (record.key !== key) {
        continue;
      }
      matched = true;
      const outcome = evaluateAuthStorageRemovalWithParent(key, raw, parentRaw(key), record.match);
      if (outcome === "removed") {
        return "removed";
      }
    }
    return matched ? "preserved" : "absent";
  };
  return {
    getItem: (key) => {
      const raw = store.get(key) ?? null;
      if (raw !== null && revokedOutcome(key, raw) === "removed") {
        store.delete(key);
        return null;
      }
      return raw;
    },
    setItem: (key, value) => {
      if (revokedOutcome(key, value) === "removed") {
        return;
      }
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
    removeSessionIfMatches: (key, match) => {
      const raw = store.get(key) ?? null;
      const outcome = evaluateAuthStorageRemovalWithParent(key, raw, parentRaw(key), match);
      if (outcome === "removed") {
        store.delete(key);
        return { removed: true, outcome };
      }
      return { removed: false, outcome };
    },
    registerSessionRevocation: (key, match) => {
      if (!hasAuthSessionRemovalCriteria(match)) {
        return { removed: false, outcome: "unparseable" } as const;
      }
      if (!revocations.some((record) => record.key === key && record.match === match)) {
        if (revocations.length >= 64) {
          revocations.shift();
        }
        revocations.push({ key, match });
      }
      const raw = store.get(key) ?? null;
      const outcome = evaluateAuthStorageRemovalWithParent(key, raw, parentRaw(key), match);
      if (outcome === "removed") {
        store.delete(key);
        return { removed: true, outcome } as const;
      }
      return { removed: false, outcome } as const;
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
    // Distinguish read failure from an absent slot: bridge/IPC errors propagate so callers
    // (SDK/auth readback/cleanup) fail closed instead of mistaking an error for an empty store.
    getItem: async (key) => auth.storageGetItem(key),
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
  } else {
    // Older preload/bridge versions do not expose the atomic compare-and-remove primitive.
    // Never fall back to a non-atomic renderer read-then-remove: report the slot as
    // unverified so every guarded cleanup path preserves it fail-closed. Compatibility
    // impact (N2): under an old preload, guarded cleanup keeps the persisted session/`-user`
    // slot instead of risk deleting a newer concurrent login; the desktop renderer and
    // preload must ship together, and affected users can recover by upgrading or explicitly
    // signing out (global sign-out / storageClear) and signing in again.
    adapter.removeSessionIfMatches = async () => ({
      removed: false,
      outcome: "unparseable",
    });
  }
  const registerRevocation = (
    auth as {
      storageRegisterSessionRevocation?: (
        key: string,
        match: AuthSessionRemovalMatch,
      ) => Promise<AuthStorageRemovalResult>;
    }
  ).storageRegisterSessionRevocation;
  adapter.registerSessionRevocation =
    typeof registerRevocation === "function"
      ? async (key, match) => {
          try {
            return await registerRevocation.call(auth, key, match);
          } catch {
            // The renderer-side revocation registry still rejects the identity while the
            // main-process registration is retried on later storage operations.
            return { removed: false, outcome: "unparseable" };
          }
        }
      : async () => ({ removed: false, outcome: "unparseable" });
  return adapter;
}

const AUTH_SESSION_STORAGE_KEY_PATTERN = /^sb-[A-Za-z0-9._-]+-auth-token$/;
const AUTH_SESSION_USER_STORAGE_KEY_PATTERN = /^sb-[A-Za-z0-9._-]+-auth-token-user$/;

function isAuthSessionStorageKey(key: string): boolean {
  return AUTH_SESSION_STORAGE_KEY_PATTERN.test(key);
}

function isAuthSessionUserStorageKey(key: string): boolean {
  return AUTH_SESSION_USER_STORAGE_KEY_PATTERN.test(key);
}

/** Mirrors the SDK's `_isValidSession` shape check so invalid records never reach it. */
function isSdkReadableSessionRaw(raw: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return false;
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record.access_token !== "string" || record.access_token.trim().length === 0) {
    return false;
  }
  if (!("refresh_token" in record) || !("expires_at" in record)) {
    return false;
  }
  if (typeof record.expires_at !== "number" || !Number.isFinite(record.expires_at)) {
    return false;
  }
  return record.refresh_token === null || typeof record.refresh_token === "string";
}

/** Shared expiry check: `expires_at` first, then JWT `exp` for opaque/legacy records. */
export function isSessionExpired(
  session: Pick<Session, "access_token" | "expires_at"> | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!session?.access_token) {
    return true;
  }
  if (typeof session.expires_at === "number" && Number.isFinite(session.expires_at)) {
    return session.expires_at <= Math.floor(nowMs / 1000);
  }
  const parts = session.access_token.split(".");
  if (parts.length === 3) {
    try {
      const encoded = parts[1] ?? "";
      const payload = encoded.replace(/-/g, "+").replace(/_/g, "/");
      const padded = payload + "=".repeat((4 - (payload.length % 4)) % 4);
      const decoded = JSON.parse(atob(padded)) as { exp?: unknown };
      if (typeof decoded.exp === "number" && Number.isFinite(decoded.exp)) {
        return decoded.exp <= Math.floor(nowMs / 1000);
      }
    } catch {
      // Opaque tokens without a JSON payload rely on Supabase's expires_at above.
    }
  }
  return false;
}

function resolveClientStorageKey(configUrl: string): string {
  try {
    const ref = new URL(configUrl).hostname.split(".")[0] ?? "";
    if (ref) {
      return `sb-${ref}-auth-token`;
    }
  } catch {
    // Fall through to the Supabase default storage key.
  }
  return "supabase.auth.token";
}

function parseDerivedRemovalMatch(key: string, raw: string): AuthSessionRemovalMatch | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  if (isAuthSessionUserStorageKey(key)) {
    const user = record.user;
    if (!user || typeof user !== "object" || Array.isArray(user)) {
      return null;
    }
    const userId = (user as Record<string, unknown>).id;
    if (typeof userId !== "string") {
      return null;
    }
    const trimmed = userId.trim();
    if (trimmed.length === 0 || trimmed.length > 200) {
      return null;
    }
    return { userIds: [trimmed] };
  }
  if (!isAuthSessionStorageKey(key)) {
    return null;
  }
  const accessToken = record.access_token;
  if (typeof accessToken !== "string") {
    return null;
  }
  const trimmed = accessToken.trim();
  if (trimmed.length === 0 || trimmed.length > 8192) {
    return null;
  }
  const match = createAuthSessionRemovalMatch({
    sessions: [record as { access_token?: string; refresh_token?: string }],
  });
  return hasAuthSessionRemovalCriteria(match) ? match : null;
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

function isPkceFlowIndexKey(key: string): boolean {
  return key.endsWith("-flows-code-verifier");
}

function isPkceFlowSlotKey(key: string): boolean {
  return key.endsWith("-code-verifier") && key.includes("-flow-");
}

function sessionRawLacksUserField(raw: string): boolean {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return false;
    }
    return !Object.hasOwn(parsed, "user");
  } catch {
    return false;
  }
}

export interface LocalSignOutContext {
  match: AuthSessionRemovalMatch | null;
  preservedDifferentSession: boolean;
  preservedUnparseableSession: boolean;
  scope: "local" | "global";
}

export interface PkceSafeStorage {
  storage: SupportedStorage;
  beginLocalSignOut: (match?: AuthSessionRemovalMatch | Iterable<string>) => LocalSignOutContext;
  beginGlobalSignOut: () => LocalSignOutContext;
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

interface SessionRevocationRule {
  key: string;
  match: AuthSessionRemovalMatch;
}

interface SessionRevocationRegistry {
  rules: SessionRevocationRule[];
}

const sessionRevocationRegistries = new WeakMap<object, SessionRevocationRegistry>();

function getSessionRevocationRegistry(scope: object): SessionRevocationRegistry {
  let registry = sessionRevocationRegistries.get(scope);
  if (!registry) {
    registry = { rules: [] };
    sessionRevocationRegistries.set(scope, registry);
  }
  return registry;
}

function addSessionRevocationRule(
  registry: SessionRevocationRegistry,
  key: string,
  match: AuthSessionRemovalMatch,
): void {
  if (!hasAuthSessionRemovalCriteria(match)) {
    return;
  }
  const serialized = JSON.stringify(match);
  const existing = registry.rules.findIndex(
    (rule) => rule.key === key && JSON.stringify(rule.match) === serialized,
  );
  if (existing >= 0) {
    return;
  }
  if (registry.rules.length >= 64) {
    registry.rules.shift();
  }
  registry.rules.push({ key, match });
}

function findMatchingSessionRevocation(
  registry: SessionRevocationRegistry,
  key: string,
  raw: string | null,
  parentRaw: string | null,
): AuthSessionRemovalMatch | null {
  if (raw === null || raw === "") {
    return null;
  }
  for (const rule of registry.rules) {
    if (rule.key !== key) {
      continue;
    }
    if (evaluateAuthStorageRemovalWithParent(key, raw, parentRaw, rule.match) === "removed") {
      return rule.match;
    }
  }
  return null;
}

async function removeStorageKeyIfMatches(
  storage: SupportedStorage,
  key: string,
  match: AuthSessionRemovalMatch,
): Promise<AuthStorageRemovalOutcome | "error"> {
  const atomic = (storage as AtomicSessionRemovalStorage).removeSessionIfMatches;
  if (typeof atomic === "function") {
    try {
      const result = await atomic.call(storage, key, match);
      if (
        result?.outcome === "removed" ||
        result?.outcome === "preserved" ||
        result?.outcome === "unparseable" ||
        result?.outcome === "absent"
      ) {
        return result.outcome;
      }
      return "unparseable";
    } catch {
      return "error";
    }
  }
  let raw: string | null;
  let parentRaw: string | null = null;
  try {
    raw = await storage.getItem(key);
    if (isAuthSessionUserStorageKey(key)) {
      parentRaw = await storage.getItem(key.slice(0, -"-user".length));
    }
  } catch {
    return "error";
  }
  const outcome = evaluateAuthStorageRemovalWithParent(key, raw, parentRaw, match);
  if (outcome === "removed") {
    try {
      await storage.removeItem(key);
    } catch {
      return "error";
    }
  }
  return outcome;
}

async function cleanupStorageKeyWithRetries(
  storage: SupportedStorage,
  key: string,
  match: AuthSessionRemovalMatch,
): Promise<AuthStorageRemovalResult> {
  let outcome: AuthStorageRemovalOutcome | "error" = "absent";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    outcome = await removeStorageKeyIfMatches(storage, key, match);
    if (outcome === "removed" || outcome === "absent" || outcome === "preserved") {
      break;
    }
    // One-shot transient IPC read errors are retried immediately; an unparseable slot
    // remains fail-closed after the bounded retries.
    await Promise.resolve();
  }
  return {
    removed: outcome === "removed",
    outcome: outcome === "error" ? "unparseable" : outcome,
  };
}

async function registerStorageKeyRevocation(
  storage: SupportedStorage,
  registry: SessionRevocationRegistry,
  key: string,
  match: AuthSessionRemovalMatch,
): Promise<AuthStorageRemovalResult> {
  addSessionRevocationRule(registry, key, match);
  const adapter = storage as AtomicSessionRemovalStorage;
  if (typeof adapter.registerSessionRevocation === "function") {
    try {
      await adapter.registerSessionRevocation(key, match);
    } catch {
      // Keep the renderer rule; the atomic cleanup/retry below and future reads retry it.
    }
  }
  return cleanupStorageKeyWithRetries(storage, key, match);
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
export function createPkceSafeStorage(storage: SupportedStorage, scope?: object): PkceSafeStorage {
  const revocationRegistry = getSessionRevocationRegistry(scope ?? storage);
  const contexts: LocalSignOutContext[] = [];
  const activeContext = (): LocalSignOutContext | null => contexts[contexts.length - 1] ?? null;
  // Set when an SDK-internal (no explicit sign-out context) session removal was blocked
  // because the stored slot was unreadable or had changed to an unverified session. The
  // remainder of that SDK `_removeSession()` sequence (PKCE verifiers and the `-user`
  // record) must not be blindly deleted either.
  let noContextPreservedSession = false;
  // Last session raw that the SDK itself read or wrote through this adapter. A no-context
  // SDK-internal teardown (`_removeSession` after failed refresh, invalid data, etc.) may
  // only delete a fully readable session that still matches this snapshot. Anything else
  // (malformed token-bearing records, a newer concurrent login written outside the SDK, or
  // an unknown snapshot) fails closed and is preserved for App guarded cleanup/sign-out.
  const sdkLoadedSessionRaw = new Map<string, string>();
  // User id of the exact session removed by the current no-context teardown sequence, so the
  // trailing `-user` removal only deletes a companion that belongs to that removed session.
  let lastNoContextRemovedUserId: string | null = null;
  // True during a no-context SDK `_removeSession()` sequence. The wrapper identifies the
  // sequence from storage calls rather than a timer fallback:
  // - `pending`: the session key was just removed; the trailing `removeAllPKCEVerifiers`
  //   step starts by reading the flow index, which arms `sweep`.
  // - `sweep`: `removeAllPKCEVerifiers` is in progress. Its PKCE deletions must not wipe
  //   verifiers that may belong to another in-flight OAuth flow; only the trailing `-user`
  //   removal ends this phase. Concurrent slot/legacy `getItem` reads (retrieve/remove of
  //   another flow) never close or advance it.
  // Normal single-flow PKCE cleanup/start (`removePKCEVerifier`/`storePKCEVerifier`) outside
  // this window deletes/updates its own slot/index/legacy entries as usual.
  let noContextTeardownPhase: "idle" | "pending" | "sweep" = "idle";
  let noContextPendingSettleSeq = 0;
  // Set when a normal single-flow PKCE slot cleanup/write is observed during `pending`, so
  // that cleanup's own flow-index read is not mistaken for the `removeAll` sweep index read.
  let noContextPendingPkceActivity = false;
  // Operation-bound cleanup permissions for concurrent single-flow PKCE cleanup observed
  // during a no-context teardown. Permissions are not timed with microtasks: they are tied
  // to the explicit call sequence. The teardown's own removeAll sweep follows the known
  // plan derived from its index read (slot keys, index key, legacy key); those planned
  // blind removals are always skipped and never consume a flow permission. Only a removal
  // outside that plan (the flow cleanup's own slot/index/legacy removal after its read)
  // may consume the permission and delete. A plain read of the first slot can therefore
  // never authorize the sweep to delete a verifier while leaving its index entry behind.
  const flowPkceCleanupPermissions = new Set<string>();
  let noContextSweepPlan: string[] = [];
  let noContextSweepPlanIndex = 0;
  const grantFlowPkceCleanupPermission = (key: string): void => {
    flowPkceCleanupPermissions.add(key);
  };
  const consumeFlowPkceCleanupPermission = (key: string): boolean => {
    if (!flowPkceCleanupPermissions.has(key)) {
      return false;
    }
    flowPkceCleanupPermissions.delete(key);
    return true;
  };
  const buildNoContextSweepPlan = (indexKey: string, raw: string | null): string[] => {
    const sessionKey = indexKey.slice(0, -"-flows-code-verifier".length);
    const plan: string[] = [];
    let parsed: unknown = null;
    try {
      parsed = raw === null || raw === "" ? null : JSON.parse(raw);
    } catch {
      parsed = null;
    }
    if (Array.isArray(parsed)) {
      for (const flowId of parsed) {
        if (typeof flowId === "string" && flowId.length > 0) {
          plan.push(`${sessionKey}-flow-${flowId}-code-verifier`);
        }
      }
    }
    plan.push(indexKey, `${sessionKey}-code-verifier`);
    return plan;
  };
  const resetNoContextTeardown = (): void => {
    noContextPendingSettleSeq += 1;
    noContextTeardownPhase = "idle";
    noContextPendingPkceActivity = false;
    flowPkceCleanupPermissions.clear();
    noContextSweepPlan = [];
    noContextSweepPlanIndex = 0;
  };
  const schedulePendingTeardownSettle = (): void => {
    // After an authoritative `_removeSession()` session-key removal, the SDK's
    // `removeItemAsync` → `_removeSession` continuations call `removeAllPKCEVerifiers` and
    // issue the index `getItem` within a few microtasks (same task, no macrotask timer).
    // If no index read follows (e.g. the SDK commit-guard undo or a bare empty-slot delete),
    // leave `pending` shortly after so same-task single-flow cleanup is never suppressed.
    const seq = ++noContextPendingSettleSeq;
    let hops = 0;
    const step = (): void => {
      if (seq !== noContextPendingSettleSeq) {
        return;
      }
      if (noContextTeardownPhase !== "pending") {
        return;
      }
      hops += 1;
      if (hops < 3) {
        queueMicrotask(step);
        return;
      }
      noContextTeardownPhase = "idle";
      noContextPendingPkceActivity = false;
    };
    queueMicrotask(step);
  };

  const readStorageRaw = async (
    key: string,
  ): Promise<{ ok: true; raw: string | null } | { ok: false }> => {
    try {
      return { ok: true, raw: await storage.getItem(key) };
    } catch {
      return { ok: false };
    }
  };

  const evaluateRemoval = async (
    key: string,
    match: AuthSessionRemovalMatch,
  ): Promise<AuthStorageRemovalOutcome | "error"> => {
    const atomic = (storage as AtomicSessionRemovalStorage).removeSessionIfMatches;
    if (typeof atomic === "function") {
      let result: AuthStorageRemovalResult;
      try {
        result = await atomic.call(storage, key, match);
      } catch {
        // Fail closed: an unverified removal must not fall back to a blind delete.
        return "error";
      }
      if (
        result?.outcome === "removed" ||
        result?.outcome === "preserved" ||
        result?.outcome === "unparseable" ||
        result?.outcome === "absent"
      ) {
        return result.outcome;
      }
      return "unparseable";
    }
    // Fallback for plain SupportedStorage doubles without an atomic primitive: evaluate the
    // exact raw slot immediately before deletion with the same fail-closed matcher.
    let raw: string | null;
    let parentRaw: string | null = null;
    try {
      raw = await storage.getItem(key);
      if (isAuthSessionUserStorageKey(key)) {
        parentRaw = await storage.getItem(key.slice(0, -"-user".length));
      }
    } catch {
      return "error";
    }
    const outcome = evaluateAuthStorageRemovalWithParent(key, raw, parentRaw, match);
    if (outcome === "removed") {
      try {
        await storage.removeItem(key);
      } catch {
        return "error";
      }
    }
    return outcome;
  };

  const guardedRemove = async (
    context: LocalSignOutContext,
    key: string,
    match: AuthSessionRemovalMatch,
  ): Promise<void> => {
    if (context.preservedDifferentSession) {
      return;
    }
    const outcome = await evaluateRemoval(key, match);
    if (outcome === "preserved") {
      context.preservedDifferentSession = true;
      return;
    }
    if (outcome === "unparseable") {
      context.preservedUnparseableSession = true;
      context.preservedDifferentSession = true;
      return;
    }
    if (outcome === "error") {
      context.preservedDifferentSession = true;
      return;
    }
    // "removed" (already deleted by the primitive) or "absent" (nothing stored).
  };

  const guardedRemoveDerived = async (context: LocalSignOutContext, key: string): Promise<void> => {
    if (context.preservedDifferentSession) {
      return;
    }
    const read = await readStorageRaw(key);
    if (!read.ok) {
      context.preservedDifferentSession = true;
      return;
    }
    if (read.raw === null || read.raw === "") {
      return;
    }
    const match = parseDerivedRemovalMatch(key, read.raw);
    if (!match) {
      context.preservedUnparseableSession = true;
      context.preservedDifferentSession = true;
      return;
    }
    await guardedRemove(context, key, match);
  };

  return {
    storage: {
      getItem: async (key) => {
        let isTeardownIndexRead = false;
        if (isPkceStorageKey(key)) {
          if (isPkceFlowIndexKey(key) && noContextTeardownPhase === "pending") {
            if (noContextPendingPkceActivity) {
              // This index read belongs to a normal single-flow cleanup/start observed in
              // the pending window, not to the trailing `removeAllPKCEVerifiers` sweep.
              noContextPendingPkceActivity = false;
            } else {
              // `removeAllPKCEVerifiers` reads the flow index before deleting slots/index/
              // legacy. Keep the pending window open while the index read is in flight so a
              // parallel exchange cleanup during a delayed index read is not suppressed, and
              // arm the sweep right before returning to the teardown continuation.
              isTeardownIndexRead = true;
              noContextPendingSettleSeq += 1;
            }
          }
          // Flow slot/legacy reads never close or advance the teardown window: concurrent
          // retrievePKCEVerifier/removePKCEVerifier reads may run while removeAll awaits
          // async storage IPC, and must not disable suppression for other pending flows.
        }
        let raw: string | null;
        try {
          raw = await storage.getItem(key);
        } catch (error) {
          if (isTeardownIndexRead && noContextTeardownPhase === "pending") {
            resetNoContextTeardown();
          }
          throw error;
        }
        if (isPkceStorageKey(key)) {
          if (isTeardownIndexRead) {
            if (noContextTeardownPhase === "pending") {
              noContextTeardownPhase = "sweep";
              noContextPendingPkceActivity = false;
              noContextSweepPlan = buildNoContextSweepPlan(key, raw);
              noContextSweepPlanIndex = 0;
            }
          } else if (noContextTeardownPhase !== "idle" || noContextPreservedSession) {
            // A flow-originated PKCE read (slot/index/legacy) completed while teardown is
            // active (or preserved fail-closed): bind a cleanup permission to this explicit
            // read/cleanup call sequence. It is consumed only by a removal outside the
            // teardown's planned sweep sequence (see removeItem below).
            grantFlowPkceCleanupPermission(key);
          }
        }
        if (raw !== null && raw !== "") {
          if (isAuthSessionStorageKey(key)) {
            const matchedRevocation = findMatchingSessionRevocation(
              revocationRegistry,
              key,
              raw,
              null,
            );
            if (matchedRevocation) {
              await cleanupStorageKeyWithRetries(storage, key, matchedRevocation);
              sdkLoadedSessionRaw.delete(key);
              return null;
            }
          } else if (isAuthSessionUserStorageKey(key)) {
            const parentRead = await readStorageRaw(key.slice(0, -"-user".length));
            if (parentRead.ok) {
              const matchedRevocation = findMatchingSessionRevocation(
                revocationRegistry,
                key,
                raw,
                parentRead.raw,
              );
              if (matchedRevocation) {
                await cleanupStorageKeyWithRetries(storage, key, matchedRevocation);
                return null;
              }
            }
          }
        }
        if (raw === null || raw === "") {
          if (isAuthSessionStorageKey(key)) {
            sdkLoadedSessionRaw.delete(key);
          }
          return raw;
        }
        // Fail-closed SDK read view: hide malformed/unknown session records from the SDK
        // itself so `__loadSession` treats the slot as absent instead of calling
        // `_removeSession` (which would emit SIGNED_OUT, retrigger Realtime auth reads and
        // wipe PKCE verifiers/`-user`). The raw bytes stay untouched in the backing store
        // for App readback/inspection and explicit guarded cleanup.
        if (isAuthSessionStorageKey(key)) {
          if (isSdkReadableSessionRaw(raw)) {
            sdkLoadedSessionRaw.set(key, raw);
            return raw;
          }
          sdkLoadedSessionRaw.delete(key);
          return null;
        }
        if (isAuthSessionUserStorageKey(key)) {
          return parseDerivedRemovalMatch(key, raw) ? raw : null;
        }
        return raw;
      },
      setItem: (key, value) => {
        if (isAuthSessionStorageKey(key)) {
          const matchedRevocation = findMatchingSessionRevocation(
            revocationRegistry,
            key,
            value,
            null,
          );
          if (matchedRevocation) {
            // Never accept a late write of a revoked canceled session; keep the tombstone
            // until a different new login (different sid/token) persists cleanly.
            void cleanupStorageKeyWithRetries(storage, key, matchedRevocation);
            return;
          }
        }
        if (isPkceStorageKey(key)) {
          // A flow-owned index/verifier write completes that operation's cleanup window.
          flowPkceCleanupPermissions.delete(key);
        }
        if (isAuthSessionStorageKey(key)) {
          noContextPreservedSession = false;
          lastNoContextRemovedUserId = null;
          if (isSdkReadableSessionRaw(value)) {
            sdkLoadedSessionRaw.set(key, value);
          } else {
            sdkLoadedSessionRaw.delete(key);
          }
        } else if (isPkceStorageKey(key)) {
          noContextPreservedSession = false;
          if (noContextTeardownPhase === "pending" && isPkceFlowSlotKey(key)) {
            // `storePKCEVerifier` (new/rotated flow) writes its slot before reading the
            // flow index; its following index read/write is normal flow metadata.
            noContextPendingPkceActivity = true;
          }
        }
        return storage.setItem(key, value);
      },
      removeItem: async (key) => {
        const context = activeContext();
        if (context) {
          if (context.scope === "global") {
            // Explicit user-initiated global sign-out is serialized with local guarded
            // cleanup and intentionally owns all local auth slots: malformed session raw,
            // pending PKCE verifier slots and the companion `-user` record are all cleared
            // (App `handleSignOut`/`signOutAccount` follows with `storageClear`). A
            // concurrent new login during an explicit global sign-out is therefore cleared
            // by design. `scope:"others"` is not wrapped in this context: it only revokes
            // other server sessions and never removes the local session in the SDK.
            noContextPreservedSession = false;
            lastNoContextRemovedUserId = null;
            await storage.removeItem(key);
            return;
          }
          if (isPkceStorageKey(key)) {
            // Local session teardown never touches another in-flight OAuth attempt's verifier.
            return;
          }
          if (context.match) {
            await guardedRemove(context, key, context.match);
            return;
          }
          await guardedRemoveDerived(context, key);
          return;
        }

        // No explicit sign-out context: these removals originate from SDK internals such as
        // `__loadSession`/`_removeSession` after invalid data or a dead refresh token, or from
        // normal single-flow PKCE cleanup (`removePKCEVerifier`) after a code exchange.
        if (isPkceStorageKey(key)) {
          if (noContextPreservedSession) {
            // A fail-closed preserved teardown must not continue wiping PKCE verifiers as
            // part of the same sequence; only a fresh flow-owned cleanup read (e.g. exchange
            // completion) may remove its own key, and never through a planned sweep step.
            if (noContextSweepPlan[noContextSweepPlanIndex] === key) {
              noContextSweepPlanIndex += 1;
              return;
            }
            if (!consumeFlowPkceCleanupPermission(key)) {
              return;
            }
            await storage.removeItem(key);
            return;
          }
          if (noContextTeardownPhase === "sweep") {
            // Session teardown (`_removeSession` -> `removeAllPKCEVerifiers`) must not wipe
            // PKCE verifiers that may belong to another in-flight OAuth flow (including a
            // login started concurrently while an old session refreshes). Its own planned
            // sweep removals (exact ordered slot/index/legacy sequence from the index read)
            // are always skipped and never consume a flow cleanup permission. Only a removal
            // outside that plan that consumes an operation permission proceeds.
            if (noContextSweepPlan[noContextSweepPlanIndex] === key) {
              noContextSweepPlanIndex += 1;
              return;
            }
            if (!consumeFlowPkceCleanupPermission(key)) {
              return;
            }
            await storage.removeItem(key);
            return;
          }
          if (noContextTeardownPhase === "pending" && isPkceFlowSlotKey(key)) {
            // A single-flow slot deletion in the pending window is normal single-flow
            // cleanup/eviction (`removePKCEVerifier`/`storePKCEVerifier`): allow it and
            // mark its upcoming flow-index read as normal flow metadata.
            noContextPendingPkceActivity = true;
          }
          // Normal single-flow cleanup/eviction (successful or failed code exchange) only
          // targets the exchanged/evicted flow's slot, index entry and legacy key; apply it
          // and finish any pending flow cleanup permission for this key.
          flowPkceCleanupPermissions.delete(key);
          await storage.removeItem(key);
          return;
        }
        if (isAuthSessionStorageKey(key)) {
          noContextPreservedSession = false;
          lastNoContextRemovedUserId = null;
          resetNoContextTeardown();
          try {
            const read = await readStorageRaw(key);
            if (!read.ok) {
              noContextPreservedSession = true;
              console.warn("[auth] preserved unreadable stored session during cleanup");
              return;
            }
            if (read.raw === null || read.raw === "") {
              return;
            }
            // Never derive a self-match from a malformed/token-bearing record: only a fully
            // SDK-readable session that still equals the snapshot the SDK loaded may be torn
            // down by an internal no-context `_removeSession`.
            if (!isSdkReadableSessionRaw(read.raw)) {
              noContextPreservedSession = true;
              console.warn("[auth] preserved unreadable stored session during cleanup");
              return;
            }
            if (sdkLoadedSessionRaw.get(key) !== read.raw) {
              noContextPreservedSession = true;
              console.warn(
                "[auth] preserved stored session changed outside the SDK during cleanup",
              );
              return;
            }
            const match = parseDerivedRemovalMatch(key, read.raw);
            if (!match) {
              noContextPreservedSession = true;
              console.warn("[auth] preserved unreadable stored session during cleanup");
              return;
            }
            const removedUserId = match.userIds?.[0] ?? match.sessionOwners?.[0]?.userId ?? null;
            const outcome = await evaluateRemoval(key, match);
            if (outcome === "removed") {
              lastNoContextRemovedUserId = removedUserId;
            } else if (outcome === "unparseable" || outcome === "error") {
              noContextPreservedSession = true;
              console.warn("[auth] preserved unreadable stored session during cleanup");
            } else if (outcome === "preserved") {
              // A newer/different session appeared after the read; preserve it and the rest
              // of this teardown sequence (verifiers and `-user`).
              noContextPreservedSession = true;
            }
            return;
          } finally {
            // The SDK's trailing `_removeSession` steps either read the flow index next
            // (arming `sweep`) or this was a bare undo/empty-slot deletion with no trailing
            // cleanup, in which case the pending window settles within the same task.
            noContextTeardownPhase = "pending";
            noContextPendingPkceActivity = false;
            schedulePendingTeardownSettle();
          }
        }
        if (isAuthSessionUserStorageKey(key)) {
          // The SDK `_removeSession()` sequence ends with the `-user` removal: close the
          // teardown suppression window here regardless of whether the record is deleted.
          resetNoContextTeardown();
          const removedUserId = lastNoContextRemovedUserId;
          lastNoContextRemovedUserId = null;
          if (noContextPreservedSession) {
            return;
          }
          const read = await readStorageRaw(key);
          if (!read.ok) {
            return;
          }
          if (read.raw === null || read.raw === "") {
            return;
          }
          const match = parseDerivedRemovalMatch(key, read.raw);
          if (!match) {
            console.warn("[auth] preserved unreadable stored account record during cleanup");
            return;
          }
          const recordUserId = match.userIds?.[0] ?? null;
          let owned = Boolean(removedUserId && recordUserId && recordUserId === removedUserId);
          let removalMatch: AuthSessionRemovalMatch = match;
          if (owned) {
            // The companion belongs to the session this teardown just removed only while no
            // new session was persisted in the meantime. If a concurrent login has already
            // written a session record again (or the slot is unreadable), fail closed so the
            // old teardown cannot delete the new login's `-user` companion.
            const sessionKey = key.slice(0, -"-user".length);
            if (isAuthSessionStorageKey(sessionKey)) {
              const sessionRead = await readStorageRaw(sessionKey);
              if (!sessionRead.ok || (sessionRead.raw !== null && sessionRead.raw !== "")) {
                owned = false;
              }
            }
          }
          if (!owned && recordUserId) {
            // Legacy split-user migration: the SDK merges a companion `-user` record into a
            // session JSON that lacks `user` (`removeItem("-user")` precedes the session
            // rewrite). Allow atomic removal only when the session raw is that legacy
            // split-user shape (no `user` field), still equals the exact SDK snapshot, and
            // its userId matches. A normal full session containing `user` never takes this
            // exemption, so a newer/different login's `-user` record is preserved.
            const sessionKey = key.slice(0, -"-user".length);
            if (isAuthSessionStorageKey(sessionKey)) {
              const sessionRead = await readStorageRaw(sessionKey);
              if (
                sessionRead.ok &&
                sessionRead.raw !== null &&
                sessionRead.raw !== "" &&
                isSdkReadableSessionRaw(sessionRead.raw) &&
                sessionRawLacksUserField(sessionRead.raw) &&
                sdkLoadedSessionRaw.get(sessionKey) === sessionRead.raw
              ) {
                const sessionMatch = parseDerivedRemovalMatch(sessionKey, sessionRead.raw);
                const sessionUserId =
                  sessionMatch?.userIds?.[0] ?? sessionMatch?.sessionOwners?.[0]?.userId ?? null;
                owned = sessionUserId === recordUserId;
                if (owned && sessionMatch) {
                  // Carry the owning legacy session's exact identity (tokens/sid) into the
                  // atomic companion check so the main process verifies the parent slot still
                  // matches the original session (or is absent) before deleting `-user`; a
                  // same-user new-sid split session or opaque token-only parent fails closed.
                  removalMatch = {
                    ...sessionMatch,
                    ...match,
                    userIds: match.userIds ?? sessionMatch.userIds,
                  };
                }
              }
            }
          }
          if (!owned) {
            // The `-user` companion does not belong to the exact session just removed (or no
            // readable session was removed in this sequence and it cannot be attributed to
            // the currently loaded session): fail closed and keep it.
            console.warn("[auth] preserved stored account record during cleanup");
            return;
          }
          const outcome = await evaluateRemoval(key, removalMatch);
          if (outcome === "unparseable" || outcome === "error") {
            console.warn("[auth] preserved unreadable stored account record during cleanup");
          }
          return;
        }
        await storage.removeItem(key);
      },
    },
    beginLocalSignOut: (input?: AuthSessionRemovalMatch | Iterable<string>) => {
      noContextPreservedSession = false;
      lastNoContextRemovedUserId = null;
      resetNoContextTeardown();
      const context: LocalSignOutContext = {
        match: normalizeLocalSignOutMatch(input),
        preservedDifferentSession: false,
        preservedUnparseableSession: false,
        scope: "local",
      };
      contexts.push(context);
      return context;
    },
    beginGlobalSignOut: () => {
      noContextPreservedSession = false;
      lastNoContextRemovedUserId = null;
      resetNoContextTeardown();
      const context: LocalSignOutContext = {
        match: null,
        preservedDifferentSession: false,
        preservedUnparseableSession: false,
        scope: "global",
      };
      contexts.push(context);
      return context;
    },
    endLocalSignOut: () => {
      contexts.pop();
      if (contexts.length === 0) {
        resetNoContextTeardown();
        noContextPreservedSession = false;
        lastNoContextRemovedUserId = null;
      }
    },
    didPreserveDifferentSession: () => activeContext()?.preservedDifferentSession ?? false,
    didPreserveUnparseableSession: () => activeContext()?.preservedUnparseableSession ?? false,
  };
}

export interface StoredAuthSessionRead {
  /** True when the client was created by `createRendererSupabaseClient`. */
  managed: boolean;
  storageKey: string;
  raw: string | null;
  /** Parsed usable session, or null when absent/unreadable. Never triggers SDK cleanup. */
  session: Session | null;
  /** True when a readable persisted session is expired (`expires_at`/JWT `exp`) at read time. */
  expired: boolean;
  unparseable: boolean;
  readFailed: boolean;
}

interface RendererClientInternals {
  storage: SupportedStorage;
  storageKey: string;
  revocationRegistry: SessionRevocationRegistry;
}

const rendererClientInternals = new WeakMap<SupabaseClient, RendererClientInternals>();

/** Read-only `getSession()` fallback for SDK test doubles not created by this module. */
export async function readUnmanagedClientSessionWithStatus(client: SupabaseClient | null): Promise<{
  session: Session | null;
  readFailed: boolean;
}> {
  if (!client) {
    return { session: null, readFailed: false };
  }
  try {
    const result = await client.auth.getSession();
    return { session: result?.data?.session ?? null, readFailed: false };
  } catch {
    return { session: null, readFailed: true };
  }
}

export async function readUnmanagedClientSession(
  client: SupabaseClient | null,
): Promise<Session | null> {
  return (await readUnmanagedClientSessionWithStatus(client)).session;
}

/**
 * Read-only view of the persisted session slot for App readback/cleanup. Production clients
 * are read straight from the storage adapter, so malformed/unknown JSON is never passed to
 * the SDK's self-cleaning `getSession()` (`__loadSession` would call `_removeSession`).
 * Non-renderer clients (test doubles) fall back to `auth.getSession()`.
 */
export async function readStoredAuthSession(
  client: SupabaseClient | null,
): Promise<StoredAuthSessionRead> {
  const internals = client ? rendererClientInternals.get(client) : undefined;
  if (!internals) {
    return {
      managed: false,
      storageKey: "",
      raw: null,
      session: null,
      expired: false,
      unparseable: false,
      readFailed: false,
    };
  }
  const base = {
    managed: true,
    storageKey: internals.storageKey,
  };
  let raw: string | null;
  try {
    raw = await internals.storage.getItem(internals.storageKey);
  } catch {
    return {
      ...base,
      raw: null,
      session: null,
      expired: false,
      unparseable: true,
      readFailed: true,
    };
  }
  if (raw !== null && raw !== "") {
    const matchedRevocation = findMatchingSessionRevocation(
      internals.revocationRegistry,
      internals.storageKey,
      raw,
      null,
    );
    if (matchedRevocation) {
      await cleanupStorageKeyWithRetries(
        internals.storage,
        internals.storageKey,
        matchedRevocation,
      );
      return {
        ...base,
        raw: null,
        session: null,
        expired: false,
        unparseable: false,
        readFailed: false,
      };
    }
  }
  if (raw === null || raw === "") {
    return {
      ...base,
      raw,
      session: null,
      expired: false,
      unparseable: false,
      readFailed: false,
    };
  }
  if (!isSdkReadableSessionRaw(raw)) {
    // Malformed/unknown JSON, wrong field types or missing session fields: fail closed.
    // The raw slot is preserved untouched and treated as unreadable, never a usable session.
    return {
      ...base,
      raw,
      session: null,
      expired: false,
      unparseable: true,
      readFailed: false,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      ...base,
      raw,
      session: null,
      expired: false,
      unparseable: true,
      readFailed: false,
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ...base,
      raw,
      session: null,
      expired: false,
      unparseable: true,
      readFailed: false,
    };
  }
  const session = parsed as Session;
  return {
    ...base,
    raw,
    session,
    expired: isSessionExpired(session),
    unparseable: false,
    readFailed: false,
  };
}

/**
 * True when this managed client's revocation registry already records the exact session
 * lineage/tokens as canceled/pending-cleanup. Startup/sync must reject such a session to
 * Guest without fetching its profile, even if a read failure delayed physical cleanup.
 */
export function isSessionRevokedForClient(
  client: SupabaseClient | null,
  session: Pick<Session, "access_token" | "refresh_token" | "user"> | null | undefined,
): boolean {
  if (!client || !session?.access_token) {
    return false;
  }
  const internals = rendererClientInternals.get(client);
  if (!internals) {
    return false;
  }
  return internals.revocationRegistry.rules.some(
    (rule) => rule.key === internals.storageKey && doesSessionMatchRemoval(session, rule.match),
  );
}

/**
 * Registers a canceled/stale session identity as revoked in both the renderer registry and
 * the main-process storage tombstone, then retries atomic cleanup independently of renderer
 * reads. A transient read error can no longer leave the canceled session acceptable to a
 * remounted app or fresh SDK client; a different new login C keeps a different sid/token and
 * is preserved.
 */
export async function revokeStoredAuthSession(
  client: SupabaseClient | null,
  matchInput: AuthSessionRemovalMatch,
): Promise<AuthStorageRemovalResult> {
  const match = sanitizeRemovalMatch(matchInput);
  if (!client || !match) {
    return { removed: false, outcome: "absent" };
  }
  const internals = rendererClientInternals.get(client);
  if (!internals) {
    return { removed: false, outcome: "absent" };
  }
  const sessionKey = internals.storageKey;
  const userKey = `${sessionKey}-user`;
  const sessionResult = await registerStorageKeyRevocation(
    internals.storage,
    internals.revocationRegistry,
    sessionKey,
    match,
  );
  const userResult = await registerStorageKeyRevocation(
    internals.storage,
    internals.revocationRegistry,
    userKey,
    match,
  );
  return {
    removed: sessionResult.removed || userResult.removed,
    outcome: sessionResult.outcome,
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
  const internals = rendererClientInternals.get(client);
  let currentSession: Session | null = null;
  if (internals) {
    const stored = await readStoredAuthSession(client);
    if (stored.readFailed || stored.unparseable) {
      return {
        attempted: false,
        preservedDifferentSession: true,
        preservedUnparseableSession: true,
      };
    }
    currentSession = stored.session;
  } else {
    try {
      currentSession = await readUnmanagedClientSession(client);
    } catch {
      return { attempted: false, preservedDifferentSession: false };
    }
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
  const resolvedBridge = options?.bridge === undefined ? resolveWindowBridge() : options.bridge;
  const baseStorage = options?.storage ?? createPreloadStorageAdapter(resolvedBridge);
  const revocationScope = options?.storage ?? resolvedBridge?.auth ?? baseStorage;
  const revocationRegistry = getSessionRevocationRegistry(revocationScope);
  const pkceSafe = createPkceSafeStorage(baseStorage, revocationScope);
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
  const clientStorageKey = (client as unknown as { storageKey?: unknown }).storageKey;
  const storageKey =
    typeof clientStorageKey === "string" && clientStorageKey.length > 0
      ? clientStorageKey
      : resolveClientStorageKey(config.url);
  rendererClientInternals.set(client, {
    storage: baseStorage,
    storageKey,
    revocationRegistry,
  });
  // All sign-outs (local guarded cleanup and explicit global user sign-out) share one
  // storage adapter context chain; serializing them keeps each call's guard bound to its
  // own SDK removal sequence even when flows overlap (N1/N2: no shared LIFO stack).
  let signOutChain: Promise<void> = Promise.resolve();
  const serializeSignOut = <T>(task: () => Promise<T>): Promise<T> => {
    const run = signOutChain.then(task, task);
    signOutChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const originalSignOut = client.auth.signOut.bind(client.auth);
  client.auth.signOut = async (
    signOutOptions?: Parameters<SupabaseClient["auth"]["signOut"]>[0],
  ) => {
    const scope = signOutOptions?.scope ?? "global";
    if (scope === "local") {
      return serializeSignOut(async () => {
        pkceSafe.beginLocalSignOut();
        try {
          return await originalSignOut(signOutOptions);
        } finally {
          pkceSafe.endLocalSignOut();
        }
      });
    }
    if (scope === "global") {
      return serializeSignOut(async () => {
        pkceSafe.beginGlobalSignOut();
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
    return serializeSignOut(async () => {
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
