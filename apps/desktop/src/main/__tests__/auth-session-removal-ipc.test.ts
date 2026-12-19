import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  type AuthSessionRemovalMatch,
  createAuthSessionRemovalMatch,
  IPC_CHANNELS,
  type IpcResult,
} from "@bower/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AuthStorage, createAuthStorage } from "../auth-storage.js";
import { DesktopStartupState } from "../bootstrap.js";
import { registerIpcHandlers } from "../ipc-handlers.js";
import { type AllowedRendererEntry, resolveAllowedRendererEntry } from "../security.js";

const mockState = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
}));

vi.mock("electron", () => ({
  app: {
    getName: () => "Bower",
    getVersion: () => "3.0.0-test",
    isPackaged: true,
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
  },
  ipcMain: {
    handle: (
      channel: string,
      handler: (event: unknown, ...args: unknown[]) => Promise<unknown>,
    ) => {
      mockState.handlers.set(channel, handler);
    },
  },
  nativeTheme: {
    shouldUseDarkColors: true,
    themeSource: "system",
  },
  shell: {
    openExternal: async () => undefined,
  },
}));

const tempRoots: string[] = [];

afterEach(async () => {
  mockState.handlers.clear();
  for (const root of tempRoots.splice(0)) {
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  }
});

function makeJwt(payload: Record<string, unknown>, suffix = "sig"): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}.${suffix}`;
}

function makeSession(userId: string, sessionId: string, label: string) {
  const now = Math.floor(Date.now() / 1000);
  return {
    access_token: makeJwt({ sub: userId, session_id: sessionId, exp: now + 3600 }, label),
    refresh_token: `${userId}-refresh-${label}`,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: now + 3600,
    user: {
      id: userId,
      email: `${userId}@example.com`,
      aud: "authenticated",
      role: "authenticated",
      app_metadata: {},
      user_metadata: {},
      created_at: "2026-12-19T00:00:00.000Z",
    },
  };
}

function matchFrom(...sessions: Array<ReturnType<typeof makeSession>>): AuthSessionRemovalMatch {
  return createAuthSessionRemovalMatch({ sessions });
}

async function createHarness() {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-auth-removal-ipc-"));
  tempRoots.push(root);
  const rendererIndexPath = path.join(root, "dist", "renderer", "index.html");
  await fsp.mkdir(path.dirname(rendererIndexPath), { recursive: true });
  await fsp.writeFile(rendererIndexPath, "<html><body></body></html>", "utf8");
  const allowedEntry: AllowedRendererEntry = resolveAllowedRendererEntry({
    isPackaged: true,
    rendererIndexPath,
  });
  const mainFrameUrl = allowedEntry.kind === "file" ? allowedEntry.fileUrl : allowedEntry.url;
  const mainFrame = { url: `${mainFrameUrl}#/` };
  const webContents = { mainFrame };
  const mainWindow = { isDestroyed: () => false, webContents };
  const authStorage: AuthStorage = createAuthStorage({
    userDataDir: path.join(root, "user-data"),
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: () => Buffer.alloc(0),
      decryptString: () => "",
    },
  });
  registerIpcHandlers({
    vaultManager: { getStatus: () => ({ isOpen: false }) } as never,
    secretStore: {
      credentialsDir: root,
      prepareVaultDirGuard: () => undefined,
    } as never,
    startupState: new DesktopStartupState(),
    getMainWindow: () => mainWindow as never,
    allowedEntry,
    authStorage,
  });

  async function invoke<T>(channel: string, ...args: unknown[]): Promise<IpcResult<T>> {
    const handler = mockState.handlers.get(channel);
    if (!handler) {
      throw new Error(`Missing IPC handler for ${channel}`);
    }
    return (await handler(
      { sender: webContents, senderFrame: mainFrame },
      ...args,
    )) as IpcResult<T>;
  }

  return { authStorage, invoke };
}

const SESSION_KEY = "sb-test-auth-token";
const USER_KEY = `${SESSION_KEY}-user`;

describe("auth.storageRemoveSessionIfMatches atomic IPC (B1/M1/M2)", () => {
  it("removes only a positively matched session and preserves a newer C already in the slot", async () => {
    const h = await createHarness();
    const sessionA = makeSession("user-a", "sess-a", "a");
    const sessionC = makeSession("user-c", "sess-c", "c");
    h.authStorage.setItem(SESSION_KEY, JSON.stringify(sessionC));
    const preserved = await h.invoke<{ removed: boolean; outcome: string }>(
      IPC_CHANNELS.auth.storageRemoveSessionIfMatches,
      { key: SESSION_KEY, match: matchFrom(sessionA) },
    );
    expect(preserved).toEqual({
      ok: true,
      data: { removed: false, outcome: "preserved" },
    });
    expect(h.authStorage.getItem(SESSION_KEY)).toBe(JSON.stringify(sessionC));

    h.authStorage.setItem(SESSION_KEY, JSON.stringify(sessionA));
    const removed = await h.invoke<{ removed: boolean; outcome: string }>(
      IPC_CHANNELS.auth.storageRemoveSessionIfMatches,
      { key: SESSION_KEY, match: matchFrom(sessionA) },
    );
    expect(removed).toEqual({
      ok: true,
      data: { removed: true, outcome: "removed" },
    });
    expect(h.authStorage.getItem(SESSION_KEY)).toBeNull();
  });

  it("fails closed on non-JSON and unknown stored formats instead of blind delete", async () => {
    const h = await createHarness();
    const sessionA = makeSession("user-a", "sess-a", "a");
    for (const raw of [
      "opaque-token-c",
      JSON.stringify({ foo: "bar" }),
      JSON.stringify(["access_token"]),
      JSON.stringify({ access_token: "" }),
      "{broken-json",
    ]) {
      h.authStorage.setItem(SESSION_KEY, raw);
      const result = await h.invoke<{ removed: boolean; outcome: string }>(
        IPC_CHANNELS.auth.storageRemoveSessionIfMatches,
        { key: SESSION_KEY, match: matchFrom(sessionA) },
      );
      expect(result).toEqual({
        ok: true,
        data: { removed: false, outcome: "unparseable" },
      });
      expect(h.authStorage.getItem(SESSION_KEY)).toBe(raw);
    }
  });

  it("removes a same-login rotated token A' by userId+session_id but preserves same-account new login C", async () => {
    const h = await createHarness();
    const sessionA = makeSession("user-a", "sess-a", "a");
    const rotatedA = makeSession("user-a", "sess-a", "a-rotated");
    const newLoginC = makeSession("user-a", "sess-c", "c-new-login");
    const staleMatch = matchFrom(sessionA);

    // Rotated tokens are not in the stale token set; only the session owner pair matches.
    expect(staleMatch.accessTokens).toEqual([sessionA.access_token]);
    expect(staleMatch.sessionOwners).toEqual([{ userId: "user-a", sessionId: "sess-a" }]);
    h.authStorage.setItem(SESSION_KEY, JSON.stringify(rotatedA));
    const rotatedResult = await h.invoke<{ removed: boolean; outcome: string }>(
      IPC_CHANNELS.auth.storageRemoveSessionIfMatches,
      { key: SESSION_KEY, match: staleMatch },
    );
    expect(rotatedResult).toEqual({
      ok: true,
      data: { removed: true, outcome: "removed" },
    });
    expect(h.authStorage.getItem(SESSION_KEY)).toBeNull();

    h.authStorage.setItem(SESSION_KEY, JSON.stringify(newLoginC));
    const newLoginResult = await h.invoke<{ removed: boolean; outcome: string }>(
      IPC_CHANNELS.auth.storageRemoveSessionIfMatches,
      { key: SESSION_KEY, match: staleMatch },
    );
    expect(newLoginResult).toEqual({
      ok: true,
      data: { removed: false, outcome: "preserved" },
    });
    expect(h.authStorage.getItem(SESSION_KEY)).toBe(JSON.stringify(newLoginC));
  });

  it("removes the legacy -user record only when its user id matches", async () => {
    const h = await createHarness();
    const sessionA = makeSession("user-a", "sess-a", "a");
    const sessionC = makeSession("user-c", "sess-c", "c");
    h.authStorage.setItem(USER_KEY, JSON.stringify({ user: sessionA.user }));
    const removed = await h.invoke<{ removed: boolean; outcome: string }>(
      IPC_CHANNELS.auth.storageRemoveSessionIfMatches,
      { key: USER_KEY, match: matchFrom(sessionA) },
    );
    expect(removed).toEqual({ ok: true, data: { removed: true, outcome: "removed" } });
    expect(h.authStorage.getItem(USER_KEY)).toBeNull();

    h.authStorage.setItem(USER_KEY, JSON.stringify({ user: sessionC.user }));
    const preserved = await h.invoke<{ removed: boolean; outcome: string }>(
      IPC_CHANNELS.auth.storageRemoveSessionIfMatches,
      { key: USER_KEY, match: matchFrom(sessionA) },
    );
    expect(preserved).toEqual({
      ok: true,
      data: { removed: false, outcome: "preserved" },
    });
    expect(h.authStorage.getItem(USER_KEY)).toBe(JSON.stringify({ user: sessionC.user }));
  });

  it("checks the parent session slot atomically before removing a -user companion (P2-1)", async () => {
    const h = await createHarness();
    const sessionA = makeSession("user-a", "sess-a", "a");
    const sessionA2 = makeSession("user-a", "sess-a2", "a-new-login");
    const matchA = matchFrom(sessionA);

    // Normal cleanup: parent session already removed/absent -> companion is removed.
    h.authStorage.setItem(USER_KEY, JSON.stringify({ user: sessionA.user }));
    const absentParent = await h.invoke<{ removed: boolean; outcome: string }>(
      IPC_CHANNELS.auth.storageRemoveSessionIfMatches,
      { key: USER_KEY, match: matchA },
    );
    expect(absentParent).toEqual({ ok: true, data: { removed: true, outcome: "removed" } });
    expect(h.authStorage.getItem(USER_KEY)).toBeNull();

    // Normal cleanup while the parent still holds the exact matched old session -> removed.
    h.authStorage.setItem(SESSION_KEY, JSON.stringify(sessionA));
    h.authStorage.setItem(USER_KEY, JSON.stringify({ user: sessionA.user }));
    const oldParent = await h.invoke<{ removed: boolean; outcome: string }>(
      IPC_CHANNELS.auth.storageRemoveSessionIfMatches,
      { key: USER_KEY, match: matchA },
    );
    expect(oldParent).toEqual({ ok: true, data: { removed: true, outcome: "removed" } });
    expect(h.authStorage.getItem(USER_KEY)).toBeNull();
    expect(h.authStorage.getItem(SESSION_KEY)).toBe(JSON.stringify(sessionA));

    // Concurrent new login for the same user changed the parent slot: preserve its companion.
    h.authStorage.setItem(SESSION_KEY, JSON.stringify(sessionA2));
    h.authStorage.setItem(USER_KEY, JSON.stringify({ user: sessionA.user }));
    const newerParent = await h.invoke<{ removed: boolean; outcome: string }>(
      IPC_CHANNELS.auth.storageRemoveSessionIfMatches,
      { key: USER_KEY, match: matchA },
    );
    expect(newerParent).toEqual({ ok: true, data: { removed: false, outcome: "preserved" } });
    expect(h.authStorage.getItem(SESSION_KEY)).toBe(JSON.stringify(sessionA2));
    expect(h.authStorage.getItem(USER_KEY)).toBe(JSON.stringify({ user: sessionA.user }));

    // Legacy split-user migration: parent is session JSON without `user` for the same user.
    const legacySession = { ...sessionA } as Record<string, unknown>;
    delete legacySession.user;
    h.authStorage.setItem(SESSION_KEY, JSON.stringify(legacySession));
    const legacyRemoved = await h.invoke<{ removed: boolean; outcome: string }>(
      IPC_CHANNELS.auth.storageRemoveSessionIfMatches,
      { key: USER_KEY, match: matchA },
    );
    expect(legacyRemoved).toEqual({ ok: true, data: { removed: true, outcome: "removed" } });
    expect(h.authStorage.getItem(USER_KEY)).toBeNull();
    expect(h.authStorage.getItem(SESSION_KEY)).toBe(JSON.stringify(legacySession));

    // Unreadable/malformed parent slot fails closed and preserves the companion.
    for (const malformed of ["{broken-json", JSON.stringify({ access_token: 42 })]) {
      h.authStorage.setItem(SESSION_KEY, malformed);
      h.authStorage.setItem(USER_KEY, JSON.stringify({ user: sessionA.user }));
      const preserved = await h.invoke<{ removed: boolean; outcome: string }>(
        IPC_CHANNELS.auth.storageRemoveSessionIfMatches,
        { key: USER_KEY, match: matchA },
      );
      expect(preserved).toEqual({ ok: true, data: { removed: false, outcome: "unparseable" } });
      expect(h.authStorage.getItem(SESSION_KEY)).toBe(malformed);
      expect(h.authStorage.getItem(USER_KEY)).toBe(JSON.stringify({ user: sessionA.user }));
    }
  });

  it("registers session revocations, rejects late canceled writes and preserves a different new C (P1)", async () => {
    const h = await createHarness();
    const sessionA = makeSession("user-a", "sess-a", "a");
    const sessionC = makeSession("user-a", "sess-c", "c");
    const matchA = matchFrom(sessionA);

    // Register both session and companion revocations before a late B write lands.
    const registeredSession = await h.invoke<{ removed: boolean; outcome: string }>(
      IPC_CHANNELS.auth.storageRegisterSessionRevocation,
      { key: SESSION_KEY, match: matchA },
    );
    expect(registeredSession).toEqual({
      ok: true,
      data: { removed: false, outcome: "absent" },
    });
    const registeredUser = await h.invoke<{ removed: boolean; outcome: string }>(
      IPC_CHANNELS.auth.storageRegisterSessionRevocation,
      { key: USER_KEY, match: matchA },
    );
    expect(registeredUser).toEqual({
      ok: true,
      data: { removed: false, outcome: "absent" },
    });

    // Late canceled A write is neither accepted nor returned.
    h.authStorage.setItem(SESSION_KEY, JSON.stringify(sessionA));
    h.authStorage.setItem(USER_KEY, JSON.stringify({ user: sessionA.user }));
    expect(h.authStorage.getItem(SESSION_KEY)).toBeNull();
    expect(h.authStorage.getItem(USER_KEY)).toBeNull();

    // A different new login C (same account, new sid/token) is preserved and readable.
    h.authStorage.setItem(SESSION_KEY, JSON.stringify(sessionC));
    expect(h.authStorage.getItem(SESSION_KEY)).toBe(JSON.stringify(sessionC));
    const setC = await h.invoke<{ removed: boolean; outcome: string }>(
      IPC_CHANNELS.auth.storageRemoveSessionIfMatches,
      { key: SESSION_KEY, match: matchA },
    );
    expect(setC).toEqual({ ok: true, data: { removed: false, outcome: "preserved" } });
    expect(h.authStorage.getItem(SESSION_KEY)).toBe(JSON.stringify(sessionC));

    // New channel only accepts auth session keys with non-empty match criteria.
    for (const badKey of ["bower:unrelated", "sb-test-auth-code-verifier", ""]) {
      const rejected = await h.invoke<unknown>(IPC_CHANNELS.auth.storageRegisterSessionRevocation, {
        key: badKey,
        match: matchA,
      });
      expect(rejected).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR" } });
    }
    const empty = await h.invoke<unknown>(IPC_CHANNELS.auth.storageRegisterSessionRevocation, {
      key: SESSION_KEY,
      match: {},
    });
    expect(empty).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR" } });
  });

  it("atomically removes an already-persisted session when its revocation is registered (P1)", async () => {
    const h = await createHarness();
    const sessionA = makeSession("user-a", "sess-a", "a");
    const matchA = matchFrom(sessionA);
    h.authStorage.setItem(SESSION_KEY, JSON.stringify(sessionA));
    h.authStorage.setItem(USER_KEY, JSON.stringify({ user: sessionA.user }));
    const removedSession = await h.invoke<{ removed: boolean; outcome: string }>(
      IPC_CHANNELS.auth.storageRegisterSessionRevocation,
      { key: SESSION_KEY, match: matchA },
    );
    expect(removedSession).toEqual({ ok: true, data: { removed: true, outcome: "removed" } });
    expect(h.authStorage.getItem(SESSION_KEY)).toBeNull();
    const removedUser = await h.invoke<{ removed: boolean; outcome: string }>(
      IPC_CHANNELS.auth.storageRegisterSessionRevocation,
      { key: USER_KEY, match: matchA },
    );
    expect(removedUser).toEqual({ ok: true, data: { removed: true, outcome: "removed" } });
    expect(h.authStorage.getItem(USER_KEY)).toBeNull();
  });

  it("preserves companion -user when parent is a same-user new-sid split session or opaque token-only (narrow)", async () => {
    const h = await createHarness();
    const oldA = makeSession("user-a", "sess-a", "a");
    const newSameUser = makeSession("user-a", "sess-new", "new-same-user");
    const matchOldA = matchFrom(oldA);
    const userRaw = JSON.stringify({ user: oldA.user });

    // Same-user new-sid legacy split session (no user field): new login owns its companion.
    const newSplit = { ...newSameUser } as Record<string, unknown>;
    delete newSplit.user;
    h.authStorage.setItem(SESSION_KEY, JSON.stringify(newSplit));
    h.authStorage.setItem(USER_KEY, userRaw);
    const preservedSplit = await h.invoke<{ removed: boolean; outcome: string }>(
      IPC_CHANNELS.auth.storageRemoveSessionIfMatches,
      { key: USER_KEY, match: matchOldA },
    );
    expect(preservedSplit).toEqual({
      ok: true,
      data: { removed: false, outcome: "preserved" },
    });
    expect(h.authStorage.getItem(USER_KEY)).toBe(userRaw);
    expect(h.authStorage.getItem(SESSION_KEY)).toBe(JSON.stringify(newSplit));

    // Opaque token-only parent cannot prove lineage: fail closed and preserve the companion.
    const tokenOnly = JSON.stringify({ access_token: "opaque-token-only" });
    h.authStorage.setItem(SESSION_KEY, tokenOnly);
    h.authStorage.setItem(USER_KEY, userRaw);
    const preservedOpaque = await h.invoke<{ removed: boolean; outcome: string }>(
      IPC_CHANNELS.auth.storageRemoveSessionIfMatches,
      { key: USER_KEY, match: matchOldA },
    );
    expect(preservedOpaque).toEqual({
      ok: true,
      data: { removed: false, outcome: "preserved" },
    });
    expect(h.authStorage.getItem(USER_KEY)).toBe(userRaw);
    expect(h.authStorage.getItem(SESSION_KEY)).toBe(tokenOnly);

    // Matching original legacy split session still removes its companion cleanly.
    const legacyOld = { ...oldA } as Record<string, unknown>;
    delete legacyOld.user;
    h.authStorage.setItem(SESSION_KEY, JSON.stringify(legacyOld));
    h.authStorage.setItem(USER_KEY, userRaw);
    const removedOld = await h.invoke<{ removed: boolean; outcome: string }>(
      IPC_CHANNELS.auth.storageRemoveSessionIfMatches,
      { key: USER_KEY, match: matchOldA },
    );
    expect(removedOld).toEqual({ ok: true, data: { removed: true, outcome: "removed" } });
    expect(h.authStorage.getItem(USER_KEY)).toBeNull();
    expect(h.authStorage.getItem(SESSION_KEY)).toBe(JSON.stringify(legacyOld));
  });

  it("whitelists only auth session keys and rejects empty match criteria", async () => {
    const h = await createHarness();
    const sessionA = makeSession("user-a", "sess-a", "a");
    for (const badKey of [
      "sb-test-auth-code-verifier",
      "sb-test-auth-token-code-verifier",
      "bower:unrelated",
      "sb-test-auth-token/sub",
      "",
    ]) {
      h.authStorage.setItem(badKey || "fallback-key", "keep-me");
      const result = await h.invoke<unknown>(IPC_CHANNELS.auth.storageRemoveSessionIfMatches, {
        key: badKey,
        match: matchFrom(sessionA),
      });
      expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR" } });
      expect(h.authStorage.getItem(badKey || "fallback-key")).toBe("keep-me");
    }
    h.authStorage.setItem(SESSION_KEY, JSON.stringify(sessionA));
    const emptyMatch = await h.invoke<unknown>(IPC_CHANNELS.auth.storageRemoveSessionIfMatches, {
      key: SESSION_KEY,
      match: {},
    });
    expect(emptyMatch).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR" } });
    expect(h.authStorage.getItem(SESSION_KEY)).toBe(JSON.stringify(sessionA));
  });
});
