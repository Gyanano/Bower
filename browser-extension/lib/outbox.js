import {
  BridgeError,
  generateSafeId,
  SAFE_ID_REGEX,
  sanitizePublicHttpUrl,
  SHA256_HEX_REGEX,
} from "./protocol.js";

export const OUTBOX_DB_NAME = "bower_outbox_v1";
export const OUTBOX_DB_VERSION = 1;
export const OUTBOX_STORE_NAME = "clips";
export const OUTBOX_MAX_ITEMS = 100;
export const OUTBOX_MAX_BYTES = 250 * 1024 * 1024;
export const OUTBOX_LEASE_MS = 30_000;
export const OUTBOX_MAX_BACKOFF_MS = 300_000;

export const OUTBOX_STATUS = Object.freeze({
  PENDING: "pending",
  SYNCING: "syncing",
  PAUSED_VAULT_MISMATCH: "paused_vault_mismatch",
  FAILED_PERMANENT: "failed_permanent",
});

function computeBackoffMs(retryCount) {
  const exp = Math.min(Math.max(0, retryCount - 1), 6);
  return Math.min(OUTBOX_MAX_BACKOFF_MS, 2000 * 2 ** exp);
}

function makeBlobFromBytes(bytes, mimeType) {
  if (bytes instanceof Blob) {
    return bytes;
  }
  return new Blob([bytes], { type: mimeType || "application/octet-stream" });
}

function getRecordSizeBytes(record) {
  if (typeof record?.sizeBytes === "number" && Number.isFinite(record.sizeBytes)) {
    return record.sizeBytes;
  }
  if (typeof record?.bytes?.size === "number") {
    return record.bytes.size;
  }
  return 0;
}

function compareOutboxOrder(a, b) {
  const cmpTime = String(a.capturedAt || "").localeCompare(String(b.capturedAt || ""));
  if (cmpTime !== 0) {
    return cmpTime;
  }
  return String(a.clientClipId || "").localeCompare(String(b.clientClipId || ""));
}

/**
 * IndexedDB atomic-lease outbox store (`bower_outbox_v1`).
 * Every claim, state transition, and deletion runs in a single `readwrite` transaction with zero `await` gaps.
 */
export class OutboxStore {
  constructor(options = {}) {
    this.indexedDBImpl = options.indexedDB ?? globalThis.indexedDB;
    this.dbName = options.dbName ?? OUTBOX_DB_NAME;
    this.dbPromise = null;
  }

  async openDb() {
    if (this.dbPromise) {
      return this.dbPromise;
    }
    if (!this.indexedDBImpl || typeof this.indexedDBImpl.open !== "function") {
      throw new BridgeError("OUTBOX_UNAVAILABLE", "IndexedDB is unavailable");
    }

    this.dbPromise = new Promise((resolve, reject) => {
      const request = this.indexedDBImpl.open(this.dbName, OUTBOX_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        let store;
        if (!db.objectStoreNames.contains(OUTBOX_STORE_NAME)) {
          store = db.createObjectStore(OUTBOX_STORE_NAME, { keyPath: "clientClipId" });
        } else {
          store = request.transaction.objectStore(OUTBOX_STORE_NAME);
        }
        if (!store.indexNames.contains("by_contentSha256")) {
          store.createIndex("by_contentSha256", "contentSha256", { unique: false });
        }
        if (!store.indexNames.contains("by_status")) {
          store.createIndex("by_status", "status", { unique: false });
        }
        if (!store.indexNames.contains("by_capturedAt")) {
          store.createIndex("by_capturedAt", "capturedAt", { unique: false });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        this.dbPromise = null;
        reject(request.error || new Error("Failed to open Outbox IndexedDB"));
      };
    });

    return this.dbPromise;
  }

  async close() {
    if (!this.dbPromise) {
      return;
    }
    const db = await this.dbPromise.catch(() => null);
    db?.close?.();
    this.dbPromise = null;
  }

  async runTransaction(mode, executor) {
    const db = await this.openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([OUTBOX_STORE_NAME], mode);
      const store = tx.objectStore(OUTBOX_STORE_NAME);
      let resultValue;
      let hasResult = false;
      let settled = false;

      const fail = (err) => {
        if (settled) {
          return;
        }
        settled = true;
        try {
          tx.abort();
        } catch {
          // transaction may already be inactive or aborted
        }
        reject(err);
      };

      tx.oncomplete = () => {
        if (settled) {
          return;
        }
        settled = true;
        resolve(hasResult ? resultValue : undefined);
      };
      tx.onerror = () => {
        if (!settled) {
          settled = true;
          reject(tx.error || new Error("Outbox IndexedDB transaction failed"));
        }
      };
      tx.onabort = () => {
        if (!settled) {
          settled = true;
          reject(tx.error || new Error("Outbox IndexedDB transaction aborted"));
        }
      };

      try {
        executor(
          store,
          (value) => {
            resultValue = value;
            hasResult = true;
          },
          fail,
        );
      } catch (err) {
        fail(err);
      }
    });
  }

  async enqueueClip(input) {
    if (!input || !SHA256_HEX_REGEX.test(input.contentSha256)) {
      throw new BridgeError("VALIDATION_ERROR", "Outbox clip requires valid contentSha256");
    }
    const targetVaultInstanceKey =
      input.targetVaultInstanceKey === undefined || input.targetVaultInstanceKey === null
        ? null
        : input.targetVaultInstanceKey;
    if (targetVaultInstanceKey !== null && !SHA256_HEX_REGEX.test(targetVaultInstanceKey)) {
      throw new BridgeError("VALIDATION_ERROR", "Invalid targetVaultInstanceKey");
    }

    const clientClipId =
      typeof input.clientClipId === "string" && SAFE_ID_REGEX.test(input.clientClipId)
        ? input.clientClipId
        : generateSafeId("clip");
    const blob = makeBlobFromBytes(input.bytes, input.mimeType);
    const sizeBytes = blob.size;
    const now = typeof input.now === "number" ? input.now : Date.now();
    const capturedAt =
      typeof input.capturedAt === "string" && input.capturedAt
        ? input.capturedAt
        : new Date(now).toISOString();

    const record = {
      clientClipId,
      targetVaultInstanceKey,
      contentSha256: input.contentSha256,
      bytes: blob,
      sizeBytes,
      mimeType: input.mimeType || "image/png",
      ext: input.ext || "png",
      fileName: typeof input.fileName === "string" && input.fileName ? input.fileName : undefined,
      title:
        typeof input.title === "string" && input.title.trim()
          ? input.title.trim().slice(0, 200)
          : undefined,
      sourcePageUrl: sanitizePublicHttpUrl(input.sourcePageUrl, { rejectPrivate: false }),
      sourceImageUrl: sanitizePublicHttpUrl(input.sourceImageUrl, { rejectPrivate: true }),
      capturedAt,
      status: OUTBOX_STATUS.PENDING,
      leaseId: null,
      leaseExpiresAt: null,
      retryCount: 0,
      nextRetryAt: now,
      lastError: undefined,
    };

    return this.runTransaction("readwrite", (store, setResult, fail) => {
      const getAllReq = store.getAll();
      getAllReq.onerror = () => fail(getAllReq.error);
      getAllReq.onsuccess = () => {
        const items = Array.isArray(getAllReq.result) ? getAllReq.result : [];
        const existingSameHash = items.find(
          (item) =>
            item.contentSha256 === record.contentSha256 &&
            item.targetVaultInstanceKey === record.targetVaultInstanceKey &&
            item.status !== OUTBOX_STATUS.FAILED_PERMANENT,
        );
        if (existingSameHash) {
          setResult({
            entry: existingSameHash,
            deduplicated: true,
            totalCount: items.length,
          });
          return;
        }

        if (items.length >= OUTBOX_MAX_ITEMS) {
          fail(
            new BridgeError(
              "OUTBOX_QUOTA_EXCEEDED",
              `Outbox item limit reached (${OUTBOX_MAX_ITEMS})`,
            ),
          );
          return;
        }

        const usedBytes = items.reduce((acc, item) => acc + getRecordSizeBytes(item), 0);
        if (usedBytes + sizeBytes > OUTBOX_MAX_BYTES) {
          fail(
            new BridgeError(
              "OUTBOX_QUOTA_EXCEEDED",
              "Outbox 250 MiB storage limit reached",
            ),
          );
          return;
        }

        const putReq = store.put(record);
        putReq.onerror = () => fail(putReq.error);
        putReq.onsuccess = () => {
          setResult({
            entry: record,
            deduplicated: false,
            totalCount: items.length + 1,
          });
        };
      };
    });
  }

  /**
   * Atomically claims the next due item inside a single IDB `readwrite` transaction (zero `await` inside).
   */
  async claimNextDue({ now = Date.now(), leaseMs = OUTBOX_LEASE_MS } = {}) {
    const newLeaseId = generateSafeId("lease");
    return this.runTransaction("readwrite", (store, setResult, fail) => {
      const getAllReq = store.getAll();
      getAllReq.onerror = () => fail(getAllReq.error);
      getAllReq.onsuccess = () => {
        const items = Array.isArray(getAllReq.result) ? getAllReq.result : [];
        const eligible = items
          .filter((item) => {
            if (
              typeof item.targetVaultInstanceKey !== "string" ||
              !SHA256_HEX_REGEX.test(item.targetVaultInstanceKey)
            ) {
              return false;
            }
            if (item.status === OUTBOX_STATUS.PENDING) {
              return (item.nextRetryAt ?? 0) <= now;
            }
            if (item.status === OUTBOX_STATUS.SYNCING) {
              return item.leaseExpiresAt === null || item.leaseExpiresAt <= now;
            }
            return false;
          })
          .sort(compareOutboxOrder);

        const target = eligible[0];
        if (!target) {
          setResult(null);
          return;
        }

        const claimed = {
          ...target,
          status: OUTBOX_STATUS.SYNCING,
          leaseId: newLeaseId,
          leaseExpiresAt: now + leaseMs,
        };
        const putReq = store.put(claimed);
        putReq.onerror = () => fail(putReq.error);
        putReq.onsuccess = () => setResult(claimed);
      };
    });
  }

  /**
   * Deletes an outbox entry ONLY if `(targetVaultInstanceKey, clientClipId, contentSha256, leaseId)` all match.
   */
  async completeClaimed({ clientClipId, leaseId, targetVaultInstanceKey, contentSha256 }) {
    return this.runTransaction("readwrite", (store, setResult, fail) => {
      const getReq = store.get(clientClipId);
      getReq.onerror = () => fail(getReq.error);
      getReq.onsuccess = () => {
        const existing = getReq.result;
        if (!existing) {
          setResult({ deleted: false, reason: "NOT_FOUND" });
          return;
        }
        if (
          existing.status !== OUTBOX_STATUS.SYNCING ||
          existing.leaseId !== leaseId ||
          existing.targetVaultInstanceKey !== targetVaultInstanceKey ||
          existing.contentSha256 !== contentSha256
        ) {
          setResult({ deleted: false, reason: "LEASE_OR_MATCH_MISMATCH" });
          return;
        }
        const delReq = store.delete(clientClipId);
        delReq.onerror = () => fail(delReq.error);
        delReq.onsuccess = () => setResult({ deleted: true });
      };
    });
  }

  async releaseForRetry({ clientClipId, leaseId, errorMessage, now = Date.now(), immediate = false }) {
    return this.runTransaction("readwrite", (store, setResult, fail) => {
      const getReq = store.get(clientClipId);
      getReq.onerror = () => fail(getReq.error);
      getReq.onsuccess = () => {
        const existing = getReq.result;
        if (!existing || existing.leaseId !== leaseId) {
          setResult(null);
          return;
        }
        const retryCount = immediate ? existing.retryCount ?? 0 : (existing.retryCount ?? 0) + 1;
        const delay = immediate ? 0 : computeBackoffMs(retryCount);
        const updated = {
          ...existing,
          status: OUTBOX_STATUS.PENDING,
          leaseId: null,
          leaseExpiresAt: null,
          retryCount,
          nextRetryAt: now + delay,
          lastError: errorMessage ? String(errorMessage) : existing.lastError,
        };
        const putReq = store.put(updated);
        putReq.onerror = () => fail(putReq.error);
        putReq.onsuccess = () => setResult(updated);
      };
    });
  }

  async pauseForVaultMismatch({ clientClipId, leaseId, errorMessage }) {
    return this.runTransaction("readwrite", (store, setResult, fail) => {
      const getAllReq = store.getAll();
      getAllReq.onerror = () => fail(getAllReq.error);
      getAllReq.onsuccess = () => {
        const items = Array.isArray(getAllReq.result) ? getAllReq.result : [];
        const claimed = items.find((item) => item.clientClipId === clientClipId);
        if (!claimed || claimed.leaseId !== leaseId) {
          setResult({ pausedCount: 0 });
          return;
        }
        const targetVaultKey = claimed.targetVaultInstanceKey;
        const toUpdate = items.filter(
          (item) =>
            item.clientClipId === clientClipId ||
            (item.targetVaultInstanceKey === targetVaultKey &&
              item.status === OUTBOX_STATUS.PENDING),
        );

        let remaining = toUpdate.length;
        for (const item of toUpdate) {
          const updated = {
            ...item,
            status: OUTBOX_STATUS.PAUSED_VAULT_MISMATCH,
            leaseId: null,
            leaseExpiresAt: null,
            lastError: errorMessage ? String(errorMessage) : "Desktop vault switched",
          };
          const putReq = store.put(updated);
          putReq.onerror = () => fail(putReq.error);
          putReq.onsuccess = () => {
            remaining -= 1;
            if (remaining === 0) {
              setResult({ pausedCount: toUpdate.length, pausedTargetVault: targetVaultKey });
            }
          };
        }
      };
    });
  }

  async markPermanentFailure({ clientClipId, leaseId, errorMessage }) {
    return this.runTransaction("readwrite", (store, setResult, fail) => {
      const getReq = store.get(clientClipId);
      getReq.onerror = () => fail(getReq.error);
      getReq.onsuccess = () => {
        const existing = getReq.result;
        if (!existing || existing.leaseId !== leaseId) {
          setResult(null);
          return;
        }
        const updated = {
          ...existing,
          status: OUTBOX_STATUS.FAILED_PERMANENT,
          leaseId: null,
          leaseExpiresAt: null,
          lastError: errorMessage ? String(errorMessage) : "Permanent failure",
        };
        const putReq = store.put(updated);
        putReq.onerror = () => fail(putReq.error);
        putReq.onsuccess = () => setResult(updated);
      };
    });
  }

  async bindUnpairedItemsToVault(vaultInstanceKey) {
    if (!SHA256_HEX_REGEX.test(vaultInstanceKey)) {
      throw new BridgeError("VALIDATION_ERROR", "Invalid vaultInstanceKey");
    }
    return this.runTransaction("readwrite", (store, setResult, fail) => {
      const getAllReq = store.getAll();
      getAllReq.onerror = () => fail(getAllReq.error);
      getAllReq.onsuccess = () => {
        const items = Array.isArray(getAllReq.result) ? getAllReq.result : [];
        const targets = items.filter((item) => !item.targetVaultInstanceKey);
        if (targets.length === 0) {
          setResult(0);
          return;
        }
        let remaining = targets.length;
        for (const item of targets) {
          const putReq = store.put({
            ...item,
            targetVaultInstanceKey: vaultInstanceKey,
            status: OUTBOX_STATUS.PENDING,
            nextRetryAt: 0,
            leaseId: null,
            leaseExpiresAt: null,
          });
          putReq.onerror = () => fail(putReq.error);
          putReq.onsuccess = () => {
            remaining -= 1;
            if (remaining === 0) {
              setResult(targets.length);
            }
          };
        }
      };
    });
  }

  async retargetPausedItems(newVaultInstanceKey, options = {}) {
    if (!SHA256_HEX_REGEX.test(newVaultInstanceKey)) {
      throw new BridgeError("VALIDATION_ERROR", "Invalid newVaultInstanceKey");
    }
    const sourceVaultInstanceKey = options.sourceVaultInstanceKey;
    if (
      sourceVaultInstanceKey !== undefined &&
      (typeof sourceVaultInstanceKey !== "string" ||
        !SHA256_HEX_REGEX.test(sourceVaultInstanceKey))
    ) {
      throw new BridgeError("VALIDATION_ERROR", "Invalid sourceVaultInstanceKey");
    }
    return this.runTransaction("readwrite", (store, setResult, fail) => {
      const getAllReq = store.getAll();
      getAllReq.onerror = () => fail(getAllReq.error);
      getAllReq.onsuccess = () => {
        const items = Array.isArray(getAllReq.result) ? getAllReq.result : [];
        const targets = items.filter(
          (item) =>
            item.status === OUTBOX_STATUS.PAUSED_VAULT_MISMATCH &&
            (sourceVaultInstanceKey === undefined ||
              item.targetVaultInstanceKey === sourceVaultInstanceKey),
        );
        if (targets.length === 0) {
          setResult(0);
          return;
        }
        let remaining = targets.length;
        for (const item of targets) {
          const putReq = store.put({
            ...item,
            targetVaultInstanceKey: newVaultInstanceKey,
            status: OUTBOX_STATUS.PENDING,
            nextRetryAt: 0,
            leaseId: null,
            leaseExpiresAt: null,
            lastError: undefined,
          });
          putReq.onerror = () => fail(putReq.error);
          putReq.onsuccess = () => {
            remaining -= 1;
            if (remaining === 0) {
              setResult(targets.length);
            }
          };
        }
      };
    });
  }

  async resumePausedItems() {
    return this.runTransaction("readwrite", (store, setResult, fail) => {
      const getAllReq = store.getAll();
      getAllReq.onerror = () => fail(getAllReq.error);
      getAllReq.onsuccess = () => {
        const items = Array.isArray(getAllReq.result) ? getAllReq.result : [];
        const targets = items.filter(
          (item) => item.status === OUTBOX_STATUS.PAUSED_VAULT_MISMATCH,
        );
        if (targets.length === 0) {
          setResult(0);
          return;
        }
        let remaining = targets.length;
        for (const item of targets) {
          const putReq = store.put({
            ...item,
            status: OUTBOX_STATUS.PENDING,
            nextRetryAt: 0,
            leaseId: null,
            leaseExpiresAt: null,
            lastError: undefined,
          });
          putReq.onerror = () => fail(putReq.error);
          putReq.onsuccess = () => {
            remaining -= 1;
            if (remaining === 0) {
              setResult(targets.length);
            }
          };
        }
      };
    });
  }

  async retryItemNow(clientClipId) {
    return this.runTransaction("readwrite", (store, setResult, fail) => {
      const getReq = store.get(clientClipId);
      getReq.onerror = () => fail(getReq.error);
      getReq.onsuccess = () => {
        const existing = getReq.result;
        if (!existing) {
          setResult(false);
          return;
        }
        const putReq = store.put({
          ...existing,
          status: OUTBOX_STATUS.PENDING,
          leaseId: null,
          leaseExpiresAt: null,
          nextRetryAt: 0,
        });
        putReq.onerror = () => fail(putReq.error);
        putReq.onsuccess = () => setResult(true);
      };
    });
  }

  async retryAllPending() {
    return this.runTransaction("readwrite", (store, setResult, fail) => {
      const getAllReq = store.getAll();
      getAllReq.onerror = () => fail(getAllReq.error);
      getAllReq.onsuccess = () => {
        const items = Array.isArray(getAllReq.result) ? getAllReq.result : [];
        const targets = items.filter(
          (item) =>
            item.status === OUTBOX_STATUS.PENDING ||
            item.status === OUTBOX_STATUS.FAILED_PERMANENT,
        );
        if (targets.length === 0) {
          setResult(0);
          return;
        }
        let remaining = targets.length;
        for (const item of targets) {
          const putReq = store.put({
            ...item,
            status: OUTBOX_STATUS.PENDING,
            leaseId: null,
            leaseExpiresAt: null,
            nextRetryAt: 0,
          });
          putReq.onerror = () => fail(putReq.error);
          putReq.onsuccess = () => {
            remaining -= 1;
            if (remaining === 0) {
              setResult(targets.length);
            }
          };
        }
      };
    });
  }

  async deleteItem(clientClipId) {
    return this.runTransaction("readwrite", (store, setResult, fail) => {
      const delReq = store.delete(clientClipId);
      delReq.onerror = () => fail(delReq.error);
      delReq.onsuccess = () => setResult(true);
    });
  }

  async listItems() {
    return this.runTransaction("readonly", (store, setResult, fail) => {
      const getAllReq = store.getAll();
      getAllReq.onerror = () => fail(getAllReq.error);
      getAllReq.onsuccess = () => {
        const items = Array.isArray(getAllReq.result) ? getAllReq.result : [];
        setResult([...items].sort(compareOutboxOrder));
      };
    });
  }

  async getSummary() {
    const items = await this.listItems();
    let pendingCount = 0;
    let syncingCount = 0;
    let pausedCount = 0;
    let failedCount = 0;
    let unpairedCount = 0;
    let totalBytes = 0;

    for (const item of items) {
      totalBytes += getRecordSizeBytes(item);
      if (!item.targetVaultInstanceKey) {
        unpairedCount += 1;
      }
      if (item.status === OUTBOX_STATUS.PENDING) {
        pendingCount += 1;
      } else if (item.status === OUTBOX_STATUS.SYNCING) {
        syncingCount += 1;
      } else if (item.status === OUTBOX_STATUS.PAUSED_VAULT_MISMATCH) {
        pausedCount += 1;
      } else if (item.status === OUTBOX_STATUS.FAILED_PERMANENT) {
        failedCount += 1;
      }
    }

    return {
      totalCount: items.length,
      pendingCount,
      syncingCount,
      pausedCount,
      failedCount,
      unpairedCount,
      totalBytes,
    };
  }
}
