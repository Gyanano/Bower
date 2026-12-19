import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createAuthSessionRemovalMatch } from "@bower/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  AUTH_STORAGE_FILENAME,
  type AuthStorage,
  createAuthStorage,
  type SafeStorageLike,
} from "../auth-storage.js";

const tempDirs: string[] = [];
const storages: AuthStorage[] = [];

afterEach(async () => {
  for (const root of tempDirs.splice(0)) {
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  }
  storages.length = 0;
});

async function createTempDir(): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-auth-storage-"));
  tempDirs.push(dir);
  return dir;
}

function createMockSafeStorage(options?: { available?: boolean }): SafeStorageLike & {
  encryptCalls: string[];
  decryptCalls: number;
} {
  const encryptCalls: string[] = [];
  let decryptCalls = 0;
  const available = options?.available ?? true;
  return {
    encryptCalls,
    get decryptCalls() {
      return decryptCalls;
    },
    isEncryptionAvailable: () => available,
    encryptString: (plainText: string) => {
      encryptCalls.push(plainText);
      return Buffer.from(`enc:${plainText}`, "utf8");
    },
    decryptString: (encrypted: Buffer) => {
      decryptCalls += 1;
      const raw = encrypted.toString("utf8");
      if (!raw.startsWith("enc:")) {
        throw new Error("corrupt encrypted payload");
      }
      return raw.slice(4);
    },
  };
}

function createStorage(userDataDir: string, safeStorage: SafeStorageLike): AuthStorage {
  const storage = createAuthStorage({ userDataDir, safeStorage });
  storages.push(storage);
  return storage;
}

describe("Stage 5A Electron safeStorage auth session store", () => {
  it("round-trips encrypted values atomically without plaintext on disk and reloads on restart", async () => {
    const dir = await createTempDir();
    const safeStorage = createMockSafeStorage();
    const storage = createStorage(dir, safeStorage);
    expect(storage.status()).toEqual({ available: true, mode: "encrypted" });

    const token = "sb-session-secret-access-token";
    storage.setItem("sb-project-auth-token", token);
    expect(storage.getItem("sb-project-auth-token")).toBe(token);

    const filePath = path.join(dir, AUTH_STORAGE_FILENAME);
    expect(fs.existsSync(filePath)).toBe(true);
    expect(fs.existsSync(`${filePath}.tmp`)).toBe(false);
    const fileContents = fs.readFileSync(filePath, "utf8");
    expect(fileContents).not.toContain(token);
    expect(safeStorage.encryptCalls).toContain(token);

    const reloaded = createStorage(dir, createMockSafeStorage());
    expect(reloaded.getItem("sb-project-auth-token")).toBe(token);
    expect(reloaded.getItem("missing")).toBeNull();
  });

  it("recovers gracefully from corrupt files and drops undecryptable entries instead of crashing", async () => {
    const dir = await createTempDir();
    const filePath = path.join(dir, AUTH_STORAGE_FILENAME);
    await fsp.writeFile(filePath, "{not valid json", "utf8");
    const recovered = createStorage(dir, createMockSafeStorage());
    expect(recovered.getItem("anything")).toBeNull();
    recovered.setItem("fresh", "value");
    expect(recovered.getItem("fresh")).toBe("value");

    const dir2 = await createTempDir();
    const filePath2 = path.join(dir2, AUTH_STORAGE_FILENAME);
    const safe = createMockSafeStorage();
    const storage = createStorage(dir2, safe);
    storage.setItem("good-key", "good-value");
    const parsed = JSON.parse(fs.readFileSync(filePath2, "utf8")) as {
      version: number;
      entries: Record<string, string>;
    };
    parsed.entries["corrupt-key"] = Buffer.from("bad-payload", "utf8").toString("base64");
    await fsp.writeFile(filePath2, JSON.stringify(parsed), "utf8");

    const reloaded = createStorage(dir2, createMockSafeStorage());
    expect(reloaded.getItem("good-key")).toBe("good-value");
    expect(reloaded.getItem("corrupt-key")).toBeNull();
    const rewritten = JSON.parse(fs.readFileSync(filePath2, "utf8")) as {
      entries: Record<string, string>;
    };
    expect(rewritten.entries["corrupt-key"]).toBeUndefined();
    expect(rewritten.entries["good-key"]).toBeDefined();
  });

  it("rejects unsupported storage schema versions and recovers with a clean store", async () => {
    const dir = await createTempDir();
    const filePath = path.join(dir, AUTH_STORAGE_FILENAME);
    const safe = createMockSafeStorage();
    await fsp.writeFile(
      filePath,
      JSON.stringify({
        version: 2,
        entries: {
          "old-key": safe.encryptString("old-secret").toString("base64"),
        },
      }),
      "utf8",
    );
    const recovered = createStorage(dir, createMockSafeStorage());
    expect(recovered.getItem("old-key")).toBeNull();
    expect(fs.existsSync(filePath)).toBe(false);
    recovered.setItem("fresh-key", "fresh-value");
    expect(recovered.getItem("fresh-key")).toBe("fresh-value");
    const rewritten = JSON.parse(fs.readFileSync(filePath, "utf8")) as { version: number };
    expect(rewritten.version).toBe(1);
  });

  it("keeps keys strictly in memory when safeStorage encryption is unavailable and never writes plaintext", async () => {
    const dir = await createTempDir();
    const storage = createStorage(dir, createMockSafeStorage({ available: false }));
    expect(storage.status()).toEqual({ available: false, mode: "memory-only" });
    storage.setItem("sb-project-auth-token", "memory-only-secret");
    expect(storage.getItem("sb-project-auth-token")).toBe("memory-only-secret");
    expect(fs.existsSync(path.join(dir, AUTH_STORAGE_FILENAME))).toBe(false);
    expect(fs.existsSync(`${path.join(dir, AUTH_STORAGE_FILENAME)}.tmp`)).toBe(false);
    const entries = fs.readdirSync(dir);
    expect(entries).toEqual([]);
  });

  it("clear() removes both memory cache and the encrypted session file", async () => {
    const dir = await createTempDir();
    const storage = createStorage(dir, createMockSafeStorage());
    storage.setItem("key", "value");
    const filePath = path.join(dir, AUTH_STORAGE_FILENAME);
    expect(fs.existsSync(filePath)).toBe(true);
    storage.clear();
    expect(storage.getItem("key")).toBeNull();
    expect(fs.existsSync(filePath)).toBe(false);

    const memoryOnly = createStorage(
      await createTempDir(),
      createMockSafeStorage({ available: false }),
    );
    memoryOnly.setItem("key", "value");
    memoryOnly.clear();
    expect(memoryOnly.getItem("key")).toBeNull();
  });

  it("persists encrypted session revocation tombstones across restarts and filters revoked sessions", async () => {
    const dir = await createTempDir();
    const safeStorage = createMockSafeStorage();
    const sessionB = {
      access_token: "b-access-token",
      refresh_token: "b-refresh-token",
      expires_at: 9_999_999_999,
      user: { id: "user-b" },
    };
    const sessionC = {
      access_token: "c-access-token",
      refresh_token: "c-refresh-token",
      expires_at: 9_999_999_999,
      user: { id: "user-c" },
    };
    const matchB = createAuthSessionRemovalMatch({ sessions: [sessionB] });
    const storage = createStorage(dir, safeStorage);
    expect(storage.registerSessionRevocation("sb-test-auth-token", matchB)).toEqual({
      removed: false,
      outcome: "absent",
    });
    // Late canceled B write is rejected even while the slot was absent at registration.
    storage.setItem("sb-test-auth-token", JSON.stringify(sessionB));
    expect(storage.getItem("sb-test-auth-token")).toBeNull();
    storage.setItem("sb-test-auth-token", JSON.stringify(sessionC));
    expect(storage.getItem("sb-test-auth-token")).toBe(JSON.stringify(sessionC));

    // Simulate an existing persisted B record on disk (e.g. crash before cleanup) plus the
    // persisted revocation tombstone; a fresh process must drop B on load and reject rewrites.
    const filePath = path.join(dir, AUTH_STORAGE_FILENAME);
    const rawFile = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
      version: number;
      entries: Record<string, string>;
      revocations?: string[];
    };
    rawFile.entries["sb-test-auth-token"] = safeStorage
      .encryptString(JSON.stringify(sessionB))
      .toString("base64");
    fs.writeFileSync(filePath, JSON.stringify(rawFile), "utf8");
    expect(fs.readFileSync(filePath, "utf8")).not.toContain("b-access-token");

    const reloaded = createStorage(dir, createMockSafeStorage());
    expect(reloaded.getItem("sb-test-auth-token")).toBeNull();
    reloaded.setItem("sb-test-auth-token", JSON.stringify(sessionB));
    expect(reloaded.getItem("sb-test-auth-token")).toBeNull();
    reloaded.setItem("sb-test-auth-token", JSON.stringify(sessionC));
    expect(reloaded.getItem("sb-test-auth-token")).toBe(JSON.stringify(sessionC));
    expect(fs.readFileSync(filePath, "utf8")).not.toContain("b-access-token");

    // clear() drops both sessions and revocations.
    reloaded.clear();
    expect(reloaded.getItem("sb-test-auth-token")).toBeNull();
    reloaded.setItem("sb-test-auth-token", JSON.stringify(sessionB));
    expect(reloaded.getItem("sb-test-auth-token")).toBe(JSON.stringify(sessionB));
  });

  it("keeps revocation tombstones in memory-only mode without writing plaintext files", async () => {
    const dir = await createTempDir();
    const storage = createStorage(dir, createMockSafeStorage({ available: false }));
    const sessionB = {
      access_token: "b-access-token",
      refresh_token: "b-refresh-token",
      expires_at: 9_999_999_999,
      user: { id: "user-b" },
    };
    const matchB = createAuthSessionRemovalMatch({ sessions: [sessionB] });
    storage.registerSessionRevocation("sb-test-auth-token", matchB);
    storage.setItem("sb-test-auth-token", JSON.stringify(sessionB));
    expect(storage.getItem("sb-test-auth-token")).toBeNull();
    expect(fs.existsSync(path.join(dir, AUTH_STORAGE_FILENAME))).toBe(false);
  });

  it("validates keys and 64 KB values before touching storage", async () => {
    const dir = await createTempDir();
    const storage = createStorage(dir, createMockSafeStorage());
    expect(() => storage.setItem("", "value")).toThrow(RangeError);
    expect(() => storage.setItem("k".repeat(201), "value")).toThrow(RangeError);
    expect(() => storage.setItem("valid-key", "v".repeat(64 * 1024 + 1))).toThrow(RangeError);
    expect(() => storage.getItem("")).toThrow(RangeError);
    expect(fs.existsSync(path.join(dir, AUTH_STORAGE_FILENAME))).toBe(false);
    storage.setItem("valid-key", "v".repeat(64 * 1024));
    expect(storage.getItem("valid-key")?.length).toBe(64 * 1024);
  });
});
