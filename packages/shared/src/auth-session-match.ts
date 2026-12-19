/**
 * Pure, fail-closed helpers for matching a persisted Supabase auth session against a
 * caller-owned identity before it is removed from storage.
 *
 * The renderer cannot perform a read-compare-delete atomically across IPC, so the main
 * process evaluates these helpers synchronously inside a single IPC handler. The same
 * helpers are reused by the in-memory adapter and by renderer readback verification.
 */

export interface AuthSessionRemovalOwner {
  userId: string;
  sessionId: string;
}

export interface AuthSessionRemovalMatch {
  /** Exact access tokens that belong to the stale session(s). */
  accessTokens?: string[];
  /** Exact refresh tokens that belong to the stale session(s). */
  refreshTokens?: string[];
  /** User ids for the legacy `*-user` record key (never sufficient for a session key). */
  userIds?: string[];
  /** `userId + session_id` pairs; a rotated token keeps the same session_id. */
  sessionOwners?: AuthSessionRemovalOwner[];
}

export interface AuthSessionIdentityInput {
  access_token?: string | null;
  refresh_token?: string | null;
  user?: { id?: string | null } | null;
}

export type AuthStorageRemovalOutcome = "removed" | "preserved" | "unparseable" | "absent";

export interface AuthStorageRemovalResult {
  removed: boolean;
  outcome: AuthStorageRemovalOutcome;
}

const MAX_MATCH_ENTRIES = 64;
const MAX_TOKEN_CHARS = 8192;
const MAX_USER_ID_CHARS = 200;

function pushUnique(list: string[], value: string | null | undefined, maxChars: number): void {
  if (typeof value !== "string") {
    return;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxChars || list.includes(value)) {
    return;
  }
  if (list.length < MAX_MATCH_ENTRIES) {
    list.push(value);
  }
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return null;
  }
  const encoded = parts[1] ?? "";
  if (!encoded) {
    return null;
  }
  try {
    const base64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    let json: string;
    if (typeof atob === "function") {
      json = atob(padded);
    } else {
      const maybeBuffer = (
        globalThis as unknown as {
          Buffer?: {
            from: (value: string, encoding: string) => { toString: (enc: string) => string };
          };
        }
      ).Buffer;
      if (!maybeBuffer) {
        return null;
      }
      json = maybeBuffer.from(padded, "base64").toString("utf8");
    }
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function readStringField(value: unknown, maxChars: number): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maxChars ? trimmed : null;
}

function parseJwtClaims(token: string): { sub: string | null; sessionId: string | null } {
  const payload = decodeJwtPayload(token);
  if (!payload) {
    return { sub: null, sessionId: null };
  }
  return {
    sub: readStringField(payload.sub, MAX_USER_ID_CHARS),
    sessionId: readStringField(payload.session_id, MAX_USER_ID_CHARS),
  };
}

function dedupeOwners(owners: AuthSessionRemovalOwner[]): AuthSessionRemovalOwner[] {
  const seen = new Set<string>();
  const out: AuthSessionRemovalOwner[] = [];
  for (const owner of owners) {
    const key = `${owner.userId}\u0000${owner.sessionId}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(owner);
    if (out.length >= MAX_MATCH_ENTRIES) {
      break;
    }
  }
  return out;
}

export function createAuthSessionRemovalMatch(input: {
  sessions?: Array<AuthSessionIdentityInput | null | undefined>;
  tokens?: Array<string | null | undefined>;
}): AuthSessionRemovalMatch {
  const accessTokens: string[] = [];
  const refreshTokens: string[] = [];
  const userIds: string[] = [];
  const sessionOwners: AuthSessionRemovalOwner[] = [];

  for (const session of input.sessions ?? []) {
    if (!session) {
      continue;
    }
    const accessToken = readStringField(session.access_token, MAX_TOKEN_CHARS);
    pushUnique(accessTokens, accessToken, MAX_TOKEN_CHARS);
    const refreshToken = readStringField(session.refresh_token, MAX_TOKEN_CHARS);
    pushUnique(refreshTokens, refreshToken, MAX_TOKEN_CHARS);
    const userId = readStringField(session.user?.id, MAX_USER_ID_CHARS);
    pushUnique(userIds, userId, MAX_USER_ID_CHARS);
    const claims = accessToken ? parseJwtClaims(accessToken) : { sub: null, sessionId: null };
    const ownerUserId = userId ?? claims.sub;
    if (ownerUserId && claims.sessionId) {
      sessionOwners.push({ userId: ownerUserId, sessionId: claims.sessionId });
    }
  }

  for (const token of input.tokens ?? []) {
    const accessToken = readStringField(token, MAX_TOKEN_CHARS);
    if (!accessToken) {
      continue;
    }
    pushUnique(accessTokens, accessToken, MAX_TOKEN_CHARS);
    const claims = parseJwtClaims(accessToken);
    if (claims.sub && claims.sessionId) {
      sessionOwners.push({ userId: claims.sub, sessionId: claims.sessionId });
      pushUnique(userIds, claims.sub, MAX_USER_ID_CHARS);
    }
  }

  const match: AuthSessionRemovalMatch = {};
  if (accessTokens.length > 0) match.accessTokens = accessTokens;
  if (refreshTokens.length > 0) match.refreshTokens = refreshTokens;
  if (userIds.length > 0) match.userIds = userIds;
  const owners = dedupeOwners(sessionOwners);
  if (owners.length > 0) match.sessionOwners = owners;
  return match;
}

export function hasAuthSessionRemovalCriteria(
  match: AuthSessionRemovalMatch | null | undefined,
): boolean {
  if (!match) {
    return false;
  }
  return Boolean(
    (match.accessTokens && match.accessTokens.length > 0) ||
      (match.refreshTokens && match.refreshTokens.length > 0) ||
      (match.userIds && match.userIds.length > 0) ||
      (match.sessionOwners && match.sessionOwners.length > 0),
  );
}

export function isAuthSessionUserStorageKey(key: string): boolean {
  return key.endsWith("-user");
}

interface ParsedStoredSession {
  accessToken: string;
  refreshToken: string | null;
  userId: string | null;
  sessionId: string | null;
}

function parseStoredSessionRecord(record: Record<string, unknown>): ParsedStoredSession | null {
  const accessToken = readStringField(record.access_token, MAX_TOKEN_CHARS);
  if (!accessToken) {
    return null;
  }
  const refreshToken = readStringField(record.refresh_token, MAX_TOKEN_CHARS);
  const user = record.user;
  const explicitUserId =
    user && typeof user === "object" && !Array.isArray(user)
      ? readStringField((user as Record<string, unknown>).id, MAX_USER_ID_CHARS)
      : null;
  const claims = parseJwtClaims(accessToken);
  return {
    accessToken,
    refreshToken,
    userId: explicitUserId ?? claims.sub,
    sessionId: claims.sessionId,
  };
}

function sessionRecordMatches(
  session: ParsedStoredSession,
  match: AuthSessionRemovalMatch,
): boolean {
  if (match.accessTokens?.includes(session.accessToken)) {
    return true;
  }
  if (session.refreshToken && match.refreshTokens?.includes(session.refreshToken)) {
    return true;
  }
  if (session.userId && session.sessionId) {
    const owners = match.sessionOwners ?? [];
    for (const owner of owners) {
      if (owner.userId === session.userId && owner.sessionId === session.sessionId) {
        return true;
      }
    }
  }
  return false;
}

export function doesSessionMatchRemoval(
  session: AuthSessionIdentityInput | null | undefined,
  match: AuthSessionRemovalMatch,
): boolean {
  if (!session) {
    return false;
  }
  const accessToken = readStringField(session.access_token, MAX_TOKEN_CHARS);
  if (!accessToken) {
    return false;
  }
  const parsed: ParsedStoredSession = {
    accessToken,
    refreshToken: readStringField(session.refresh_token, MAX_TOKEN_CHARS),
    userId: readStringField(session.user?.id, MAX_USER_ID_CHARS),
    sessionId: parseJwtClaims(accessToken).sessionId,
  };
  if (!parsed.userId) {
    parsed.userId = parseJwtClaims(accessToken).sub;
  }
  return sessionRecordMatches(parsed, match);
}

/**
 * Evaluates one storage slot synchronously. Returns `removed` only when the current raw
 * value can be positively attributed to the expected session(s); malformed or unknown
 * formats are `unparseable` (caller must preserve) and mismatches are `preserved`.
 */
export function evaluateAuthStorageRemoval(
  key: string,
  raw: string | null,
  match: AuthSessionRemovalMatch,
): AuthStorageRemovalOutcome {
  if (raw === null || raw === "") {
    return "absent";
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "unparseable";
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return "unparseable";
  }
  const record = parsed as Record<string, unknown>;
  if (isAuthSessionUserStorageKey(key)) {
    const user = record.user;
    if (!user || typeof user !== "object" || Array.isArray(user)) {
      return "unparseable";
    }
    const userId = readStringField((user as Record<string, unknown>).id, MAX_USER_ID_CHARS);
    if (!userId) {
      return "unparseable";
    }
    return match.userIds?.includes(userId) ? "removed" : "preserved";
  }
  const session = parseStoredSessionRecord(record);
  if (!session) {
    return "unparseable";
  }
  return sessionRecordMatches(session, match) ? "removed" : "preserved";
}

function readUserCompanionId(raw: string): string | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const user = (parsed as Record<string, unknown>).user;
    if (!user || typeof user !== "object" || Array.isArray(user)) {
      return null;
    }
    return readStringField((user as Record<string, unknown>).id, MAX_USER_ID_CHARS);
  } catch {
    return null;
  }
}

/**
 * Evaluates a `*-user` companion removal together with the current parent session slot in
 * the same synchronous critical section. The companion may only be removed when:
 * - the parent session slot is absent (the owning session was already removed), or
 * - the parent session still positively matches the same removal criteria, or
 * - the parent is the legacy split-user session shape (SDK-readable session JSON without a
 *   `user` field) belonging to the same user during migration cleanup.
 *
 * A newer login that persisted a full session (including a same-user new login) or an
 * unreadable/malformed parent slot makes the companion fail closed (`preserved`/`unparseable`).
 */
export function evaluateAuthStorageRemovalWithParent(
  key: string,
  raw: string | null,
  parentRaw: string | null,
  match: AuthSessionRemovalMatch,
): AuthStorageRemovalOutcome {
  const outcome = evaluateAuthStorageRemoval(key, raw, match);
  if (outcome !== "removed" || !isAuthSessionUserStorageKey(key)) {
    return outcome;
  }
  if (parentRaw === null || parentRaw === "") {
    return outcome;
  }
  const sessionKey = key.slice(0, -"-user".length);
  const parentOutcome = evaluateAuthStorageRemoval(sessionKey, parentRaw, match);
  if (parentOutcome === "removed") {
    return "removed";
  }
  if (parentOutcome === "unparseable") {
    return "unparseable";
  }
  let parentRecord: unknown;
  try {
    parentRecord = JSON.parse(parentRaw);
  } catch {
    return "unparseable";
  }
  if (!parentRecord || typeof parentRecord !== "object" || Array.isArray(parentRecord)) {
    return "unparseable";
  }
  if (Object.hasOwn(parentRecord, "user")) {
    // A full session record exists in the parent slot and does not match the old session:
    // a newer/concurrent login owns the companion; preserve it.
    return "preserved";
  }
  const parentSession = parseStoredSessionRecord(parentRecord as Record<string, unknown>);
  if (!parentSession) {
    return "unparseable";
  }
  const companionUserId = raw === null ? null : readUserCompanionId(raw);
  if (companionUserId && parentSession.userId && parentSession.userId !== companionUserId) {
    return "preserved";
  }
  return "removed";
}
