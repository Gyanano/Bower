import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { BowerError, type ThumbSize } from "@bower/shared";

export interface ThumbTranscodeRequest {
  sourcePath: string;
  destPath: string;
  size: ThumbSize;
  quality: number;
  effort?: number;
}

export interface ThumbTranscodeResponse {
  sizeBytes: number;
  mtimeMs: number;
  workerThreadId: number;
}

export interface ThumbWorkerPoolStats {
  activeWorkers: number;
  maxWorkers: number;
  pendingJobs: number;
  completedJobs: number;
}

export interface ShutdownThumbWorkerPoolOptions {
  permanent?: boolean;
}

export interface ThumbWorkerPoolOptions {
  maxPendingJobs?: number;
  resolveSharpPath?: () => string;
}

interface WorkerOutboundSuccess {
  id: number;
  ok: true;
  sizeBytes: number;
  mtimeMs: number;
  threadId: number;
}

interface WorkerOutboundError {
  id: number;
  ok: false;
  code: string;
  message: string;
}

type WorkerOutboundMessage = WorkerOutboundSuccess | WorkerOutboundError;

interface PendingWorkerJob {
  resolve: (value: ThumbTranscodeResponse) => void;
  reject: (reason: Error) => void;
}

interface QueuedWorkerJob extends PendingWorkerJob {
  request: ThumbTranscodeRequest;
}

interface PoolWorkerSlot {
  worker: Worker;
  pending: Map<number, PendingWorkerJob>;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

const MAX_THUMB_WORKERS = 2;
const WORKER_IDLE_TTL_MS = 30_000;
export const MAX_THUMB_WORKER_PENDING_JOBS = 128;

// Executed inside node:worker_threads so sharp decode/resize/WebP encoding never blocks main.
const THUMB_WORKER_EVAL_SCRIPT = `
"use strict";
const crypto = require("node:crypto");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { parentPort, threadId, workerData } = require("node:worker_threads");

const loadedSharp = require(workerData.sharpModulePath);
const sharp = typeof loadedSharp === "function" ? loadedSharp : loadedSharp.default;
const SHARP_SAFE_OPTIONS = { limitInputPixels: 40_000_000, pages: 1 };
const RETRYABLE = new Set(["EPERM", "EBUSY", "EACCES"]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function renameWithWindowsRetry(tempPath, destPath) {
  let delayMs = 15;
  let lastError;
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    try {
      await fsp.rename(tempPath, destPath);
      return;
    } catch (err) {
      lastError = err;
      const code = err && typeof err === "object" ? err.code : undefined;
      if (attempt < 6 && typeof code === "string" && RETRYABLE.has(code)) {
        await sleep(delayMs);
        delayMs *= 2;
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

async function writeAtomicNoSync(destPath, buffer) {
  const dir = path.dirname(destPath);
  await fsp.mkdir(dir, { recursive: true });
  const tempPath = destPath + ".tmp." + process.pid + "." + crypto.randomBytes(6).toString("hex");
  try {
    await fsp.writeFile(tempPath, buffer);
    await renameWithWindowsRetry(tempPath, destPath);
  } catch (err) {
    await fsp.unlink(tempPath).catch(() => undefined);
    throw err;
  }
}

if (parentPort) {
  parentPort.on("message", async (msg) => {
    try {
      const sourceBytes = await fsp.readFile(msg.sourcePath);
      const webpBuffer = await sharp(sourceBytes, SHARP_SAFE_OPTIONS)
        .rotate()
        .resize({ width: msg.size, withoutEnlargement: true })
        .webp({ quality: msg.quality, effort: msg.effort ?? 2 })
        .toBuffer();
      await writeAtomicNoSync(msg.destPath, webpBuffer);
      const st = await fsp.stat(msg.destPath);
      parentPort.postMessage({
        id: msg.id,
        ok: true,
        sizeBytes: st.size,
        mtimeMs: st.mtimeMs,
        threadId,
      });
    } catch (err) {
      parentPort.postMessage({
        id: msg.id,
        ok: false,
        code: err && typeof err === "object" && typeof err.code === "string" ? err.code : "THUMB_WORKER_ERROR",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
`;

function preferAsarUnpackedPath(resolvedPath: string): string {
  const unpackedCandidate = resolvedPath.replace(
    /([\\/])app\.asar([\\/])/i,
    "$1app.asar.unpacked$2",
  );
  if (unpackedCandidate !== resolvedPath && fs.existsSync(unpackedCandidate)) {
    return unpackedCandidate;
  }
  return resolvedPath;
}

function resolveSharpModulePath(): string {
  if (typeof __filename === "string" && __filename.length > 0) {
    try {
      return preferAsarUnpackedPath(createRequire(__filename).resolve("sharp"));
    } catch {
      // Fallback to alternative resolution candidates below.
    }
  }
  if (typeof require === "function" && typeof require.resolve === "function") {
    try {
      return preferAsarUnpackedPath(require.resolve("sharp"));
    } catch {
      // Fallback to manifest candidates below.
    }
  }
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (typeof resourcesPath === "string" && resourcesPath.length > 0) {
    try {
      const unpackedManifest = path.join(resourcesPath, "app.asar.unpacked", "package.json");
      const resolvedUnpacked = preferAsarUnpackedPath(
        createRequire(unpackedManifest).resolve("sharp"),
      );
      if (fs.existsSync(resolvedUnpacked)) {
        return resolvedUnpacked;
      }
    } catch {
      // Fallback to workspace manifest candidates below.
    }
  }
  const candidates = [
    path.join(process.cwd(), "packages", "core", "package.json"),
    path.join(process.cwd(), "apps", "desktop", "package.json"),
    path.join(process.cwd(), "package.json"),
  ];
  for (const manifestPath of candidates) {
    try {
      return preferAsarUnpackedPath(createRequire(manifestPath).resolve("sharp"));
    } catch {
      // Try next workspace manifest candidate.
    }
  }
  throw new BowerError("INTERNAL_ERROR", "Unable to locate sharp module for thumbnail worker");
}

export class ThumbWorkerPool {
  private readonly slots: PoolWorkerSlot[] = [];
  private readonly waitQueue: QueuedWorkerJob[] = [];
  private readonly maxPendingJobs: number;
  private sharpModulePath: string | null = null;
  private readonly resolveSharpPath: () => string;
  private nextJobId = 1;
  private completedJobs = 0;
  private shuttingDown = false;
  private permanentlyClosed = false;

  constructor(options?: ThumbWorkerPoolOptions) {
    this.maxPendingJobs = Math.max(
      1,
      Math.floor(options?.maxPendingJobs ?? MAX_THUMB_WORKER_PENDING_JOBS),
    );
    this.resolveSharpPath = options?.resolveSharpPath ?? resolveSharpModulePath;
  }

  private getSharpModulePath(): string {
    if (this.sharpModulePath === null) {
      this.sharpModulePath = this.resolveSharpPath();
    }
    return this.sharpModulePath;
  }

  private getInFlightCount(): number {
    let count = 0;
    for (const slot of this.slots) {
      count += slot.pending.size;
    }
    return count;
  }

  private getTotalPendingCount(): number {
    return this.getInFlightCount() + this.waitQueue.length;
  }

  private clearIdleTimer(slot: PoolWorkerSlot): void {
    if (slot.idleTimer) {
      clearTimeout(slot.idleTimer);
      slot.idleTimer = null;
    }
  }

  private armIdleTimer(slot: PoolWorkerSlot): void {
    this.clearIdleTimer(slot);
    if (slot.pending.size > 0 || this.waitQueue.length > 0) {
      return;
    }
    slot.worker.unref();
    slot.idleTimer = setTimeout(() => {
      if (slot.pending.size === 0) {
        this.removeSlot(slot);
        void slot.worker.terminate().catch(() => undefined);
      }
    }, WORKER_IDLE_TTL_MS);
    slot.idleTimer.unref?.();
  }

  private dispatchJobToSlot(slot: PoolWorkerSlot, job: QueuedWorkerJob): void {
    this.clearIdleTimer(slot);
    slot.worker.ref();
    const id = this.nextJobId;
    this.nextJobId += 1;
    slot.pending.set(id, { resolve: job.resolve, reject: job.reject });
    try {
      slot.worker.postMessage({
        id,
        sourcePath: job.request.sourcePath,
        destPath: job.request.destPath,
        size: job.request.size,
        quality: job.request.quality,
        effort: job.request.effort ?? 2,
      });
    } catch (err) {
      slot.pending.delete(id);
      if (slot.pending.size === 0 && !this.shuttingDown) {
        this.armIdleTimer(slot);
      }
      job.reject(
        BowerError.isBowerError(err) ? err : BowerError.fromUnknown(err, "INTERNAL_ERROR"),
      );
    }
  }

  private findIdleSlot(): PoolWorkerSlot | null {
    for (const slot of this.slots) {
      if (slot.pending.size === 0) {
        return slot;
      }
    }
    return null;
  }

  private drainWaitQueue(): void {
    if (this.shuttingDown || this.permanentlyClosed) {
      return;
    }
    while (this.waitQueue.length > 0) {
      let slot = this.findIdleSlot();
      if (!slot && this.slots.length < MAX_THUMB_WORKERS) {
        try {
          slot = this.spawnSlot();
        } catch (err) {
          const failure = BowerError.isBowerError(err)
            ? err
            : BowerError.fromUnknown(err, "INTERNAL_ERROR");
          for (const queued of this.waitQueue.splice(0, this.waitQueue.length)) {
            queued.reject(failure);
          }
          return;
        }
      }
      if (!slot) {
        return;
      }
      const next = this.waitQueue.shift();
      if (!next) {
        return;
      }
      this.dispatchJobToSlot(slot, next);
    }
  }

  private removeSlot(slot: PoolWorkerSlot, error?: Error): void {
    this.clearIdleTimer(slot);
    const idx = this.slots.indexOf(slot);
    if (idx !== -1) {
      this.slots.splice(idx, 1);
    }
    if (slot.pending.size > 0) {
      const failure =
        error ?? new BowerError("INTERNAL_ERROR", "Thumbnail worker exited unexpectedly");
      for (const job of slot.pending.values()) {
        job.reject(failure);
      }
      slot.pending.clear();
    }
    this.drainWaitQueue();
  }

  private spawnSlot(): PoolWorkerSlot {
    const sharpModulePath = this.getSharpModulePath();
    const worker = new Worker(THUMB_WORKER_EVAL_SCRIPT, {
      eval: true,
      workerData: { sharpModulePath },
    });
    const slot: PoolWorkerSlot = {
      worker,
      pending: new Map(),
      idleTimer: null,
    };

    worker.on("message", (msg: WorkerOutboundMessage) => {
      const job = slot.pending.get(msg.id);
      if (!job) {
        return;
      }
      slot.pending.delete(msg.id);
      if (msg.ok) {
        this.completedJobs += 1;
        job.resolve({
          sizeBytes: msg.sizeBytes,
          mtimeMs: msg.mtimeMs,
          workerThreadId: msg.threadId,
        });
      } else {
        job.reject(new BowerError("INTERNAL_ERROR", msg.message, { workerCode: msg.code }));
      }
      if (!this.shuttingDown && !this.permanentlyClosed && this.slots.includes(slot)) {
        const queued = this.waitQueue.shift();
        if (queued) {
          this.dispatchJobToSlot(slot, queued);
        } else if (slot.pending.size === 0) {
          this.armIdleTimer(slot);
        }
      }
    });

    worker.on("error", (err) => {
      this.removeSlot(
        slot,
        BowerError.isBowerError(err) ? err : BowerError.fromUnknown(err, "INTERNAL_ERROR"),
      );
    });

    worker.on("exit", (code) => {
      if (slot.pending.size > 0 || this.slots.includes(slot)) {
        this.removeSlot(
          slot,
          new BowerError("INTERNAL_ERROR", `Thumbnail worker exited with code ${code}`),
        );
      }
    });

    this.slots.push(slot);
    return slot;
  }

  async transcode(request: ThumbTranscodeRequest): Promise<ThumbTranscodeResponse> {
    if (this.permanentlyClosed) {
      throw new BowerError("INTERNAL_ERROR", "Thumbnail worker pool is permanently shut down");
    }
    if (this.shuttingDown) {
      this.shuttingDown = false;
    }
    const totalPending = this.getTotalPendingCount();
    if (totalPending >= this.maxPendingJobs) {
      throw new BowerError(
        "INTERNAL_ERROR",
        `Thumbnail worker queue capacity exceeded (${this.maxPendingJobs})`,
        {
          pendingJobs: totalPending,
          maxPendingJobs: this.maxPendingJobs,
        },
      );
    }

    return new Promise<ThumbTranscodeResponse>((resolve, reject) => {
      const job: QueuedWorkerJob = { request, resolve, reject };
      let slot = this.findIdleSlot();
      if (!slot && this.slots.length < MAX_THUMB_WORKERS) {
        slot = this.spawnSlot();
      }
      if (slot) {
        this.dispatchJobToSlot(slot, job);
      } else {
        this.waitQueue.push(job);
      }
    });
  }

  getStats(): ThumbWorkerPoolStats {
    return {
      activeWorkers: this.slots.length,
      maxWorkers: MAX_THUMB_WORKERS,
      pendingJobs: this.getTotalPendingCount(),
      completedJobs: this.completedJobs,
    };
  }

  async shutdown(options?: ShutdownThumbWorkerPoolOptions): Promise<void> {
    this.shuttingDown = true;
    if (options?.permanent) {
      this.permanentlyClosed = true;
    }
    if (this.waitQueue.length > 0) {
      const abortErr = new BowerError("INTERNAL_ERROR", "Thumbnail worker pool shut down");
      for (const queued of this.waitQueue.splice(0, this.waitQueue.length)) {
        queued.reject(abortErr);
      }
    }
    const current = this.slots.splice(0, this.slots.length);
    await Promise.all(
      current.map(async (slot) => {
        this.clearIdleTimer(slot);
        if (slot.pending.size > 0) {
          const abortErr = new BowerError("INTERNAL_ERROR", "Thumbnail worker pool shut down");
          for (const job of slot.pending.values()) {
            job.reject(abortErr);
          }
          slot.pending.clear();
        }
        await slot.worker.terminate().catch(() => undefined);
      }),
    );
  }
}

const sharedThumbWorkerPool = new ThumbWorkerPool();

/**
 * Transcodes a thumbnail in a dedicated worker thread without blocking the main event loop.
 */
export async function transcodeThumbInWorker(
  request: ThumbTranscodeRequest,
): Promise<ThumbTranscodeResponse> {
  return sharedThumbWorkerPool.transcode(request);
}

export function getThumbWorkerPoolStats(): ThumbWorkerPoolStats {
  return sharedThumbWorkerPool.getStats();
}

export async function shutdownThumbWorkerPool(
  options?: ShutdownThumbWorkerPoolOptions,
): Promise<void> {
  await sharedThumbWorkerPool.shutdown(options);
}
