interface StoreSchema {
  keyPath: string;
  indexes: Map<string, { keyPath: string; unique: boolean }>;
  records: Map<string, Record<string, unknown>>;
}

interface DatabaseState {
  version: number;
  stores: Map<string, StoreSchema>;
  writeTail: Promise<void>;
}

function cloneRecord(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (value instanceof Blob) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneRecord(item));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = cloneRecord(v);
  }
  return out;
}

class MockStringList {
  constructor(private readonly listFn: () => string[]) {}
  contains(name: string): boolean {
    return this.listFn().includes(name);
  }
  get length(): number {
    return this.listFn().length;
  }
}

function createRequest<T = unknown>() {
  const req = {
    result: undefined as T,
    error: null as Error | null,
    onsuccess: null as ((ev: unknown) => void) | null,
    onerror: null as ((ev: unknown) => void) | null,
    onupgradeneeded: null as ((ev: unknown) => void) | null,
    transaction: null as unknown,
  };
  return req;
}

/**
 * Spec-faithful in-memory IndexedDB mock enforcing serialized `readwrite` transactions
 * and throwing `TransactionInactiveError` if async non-IDB awaits happen mid-transaction.
 */
export class MockIndexedDBFactory {
  private readonly databases = new Map<string, DatabaseState>();

  open(name: string, version = 1) {
    const req = createRequest<unknown>();
    queueMicrotask(() => {
      let dbState = this.databases.get(name);
      const isNew = !dbState;
      const oldVersion = dbState?.version ?? 0;
      if (!dbState) {
        dbState = {
          version,
          stores: new Map(),
          writeTail: Promise.resolve(),
        };
        this.databases.set(name, dbState);
      }

      const upgradeStores = new Map<string, unknown>();
      const dbHandle = {
        name,
        version,
        onversionchange: null as (() => void) | null,
        objectStoreNames: new MockStringList(() => Array.from(dbState!.stores.keys())),
        createObjectStore: (storeName: string, opts: { keyPath: string }) => {
          const schema: StoreSchema = {
            keyPath: opts.keyPath,
            indexes: new Map(),
            records: new Map(),
          };
          dbState!.stores.set(storeName, schema);
          const objStore = {
            indexNames: new MockStringList(() => Array.from(schema.indexes.keys())),
            createIndex: (idxName: string, keyPath: string, idxOpts?: { unique?: boolean }) => {
              schema.indexes.set(idxName, {
                keyPath,
                unique: Boolean(idxOpts?.unique),
              });
            },
          };
          upgradeStores.set(storeName, objStore);
          return objStore;
        },
        transaction: (storeNames: string[], mode: "readonly" | "readwrite" = "readonly") => {
          return this.createTransaction(dbState!, storeNames, mode);
        },
        close: () => undefined,
      };

      if (isNew || oldVersion < version) {
        dbState.version = version;
        req.result = dbHandle;
        req.transaction = {
          objectStore: (storeName: string) => upgradeStores.get(storeName),
        };
        req.onupgradeneeded?.({ target: req });
      } else {
        req.result = dbHandle;
      }

      req.onsuccess?.({ target: req });
    });

    return req;
  }

  private createTransaction(
    dbState: DatabaseState,
    _storeNames: string[],
    mode: "readonly" | "readwrite",
  ) {
    let active = true;
    let aborted = false;
    let completed = false;
    let pendingOps = 0;
    let releaseLock: (() => void) | null = null;
    const queuedOps: Array<() => void> = [];

    queueMicrotask(() => {
      active = false;
    });

    const tx = {
      mode,
      error: null as Error | null,
      oncomplete: null as (() => void) | null,
      onerror: null as ((ev: unknown) => void) | null,
      onabort: null as ((ev: unknown) => void) | null,
      abort: () => {
        if (completed || aborted) {
          return;
        }
        aborted = true;
        active = false;
        tx.error = tx.error || new Error("AbortError");
        releaseLock?.();
        releaseLock = null;
        queueMicrotask(() => tx.onabort?.({ target: tx }));
      },
      objectStore: (storeName: string) => {
        const schema = dbState.stores.get(storeName);
        if (!schema) {
          throw new Error(`NotFoundError: Object store "${storeName}" not found`);
        }

        const scheduleOp = <T>(work: () => T) => {
          if (!active || aborted || completed) {
            throw new Error("TransactionInactiveError: transaction is not active");
          }
          const opReq = createRequest<T>();
          pendingOps += 1;
          queuedOps.push(() => {
            if (aborted) {
              pendingOps -= 1;
              return;
            }
            try {
              opReq.result = work();
              active = true;
              opReq.onsuccess?.({ target: opReq });
            } catch (err) {
              const error = err instanceof Error ? err : new Error(String(err));
              opReq.error = error;
              tx.error = error;
              active = true;
              opReq.onerror?.({ target: opReq });
            } finally {
              active = false;
              pendingOps -= 1;
              maybeFinish();
            }
          });
          return opReq;
        };

        return {
          get: (key: string) =>
            scheduleOp(() => {
              const rec = schema.records.get(key);
              return rec === undefined ? undefined : cloneRecord(rec);
            }),
          getAll: () =>
            scheduleOp(() => Array.from(schema.records.values(), (rec) => cloneRecord(rec))),
          put: (value: Record<string, unknown>) => {
            if (mode !== "readwrite") {
              throw new Error("ReadOnlyError: Cannot mutate in readonly transaction");
            }
            return scheduleOp(() => {
              const key = String(value[schema.keyPath]);
              schema.records.set(key, cloneRecord(value) as Record<string, unknown>);
              return key;
            });
          },
          delete: (key: string) => {
            if (mode !== "readwrite") {
              throw new Error("ReadOnlyError: Cannot delete in readonly transaction");
            }
            return scheduleOp(() => {
              schema.records.delete(key);
              return undefined;
            });
          },
        };
      },
    };

    const drainQueue = () => {
      while (queuedOps.length > 0 && !aborted) {
        const next = queuedOps.shift()!;
        next();
      }
      if (!aborted && pendingOps === 0 && !completed) {
        completed = true;
        active = false;
        releaseLock?.();
        releaseLock = null;
        tx.oncomplete?.();
      }
    };

    const maybeFinish = () => {
      if (aborted || completed) {
        return;
      }
      if (queuedOps.length > 0) {
        queueMicrotask(drainQueue);
      } else if (pendingOps === 0) {
        completed = true;
        active = false;
        releaseLock?.();
        releaseLock = null;
        tx.oncomplete?.();
      }
    };

    const startTx = () => {
      queueMicrotask(() => {
        active = false;
        drainQueue();
      });
    };

    if (mode === "readwrite") {
      const prev = dbState.writeTail;
      let unlock!: () => void;
      dbState.writeTail = new Promise<void>((res) => {
        unlock = res;
      });
      releaseLock = unlock;
      void prev.then(() => {
        startTx();
      });
    } else {
      startTx();
    }

    return tx;
  }
}
