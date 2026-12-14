import type { PerfDiagnostics } from "@bower/shared";

const MAX_MEDIA_HIT_SAMPLES = 512;
const MAX_ESTIMATE_DEPTH = 2;
const MAX_ESTIMATE_ARRAY_SAMPLE = 8;
const MAX_ESTIMATE_OBJECT_KEYS = 16;

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function estimatePayloadBytes(value: unknown, depth = 0): number {
  if (value === null || value === undefined) {
    return 4;
  }
  if (typeof value === "string") {
    return value.length * 2 + 2;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return 8;
  }
  if (value instanceof Uint8Array) {
    return value.byteLength;
  }
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    return value.byteLength;
  }
  if (depth >= MAX_ESTIMATE_DEPTH) {
    return 64;
  }
  if (Array.isArray(value)) {
    const len = value.length;
    if (len === 0) {
      return 8;
    }
    const sampleCount = Math.min(len, MAX_ESTIMATE_ARRAY_SAMPLE);
    let sampleSum = 0;
    for (let i = 0; i < sampleCount; i += 1) {
      sampleSum += estimatePayloadBytes(value[i], depth + 1);
    }
    return Math.round(8 + (sampleSum / sampleCount) * len);
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    const totalKeys = entries.length;
    if (totalKeys === 0) {
      return 8;
    }
    const sampleLimit = Math.min(totalKeys, MAX_ESTIMATE_OBJECT_KEYS);
    let sampleSum = 0;
    for (let i = 0; i < sampleLimit; i += 1) {
      const entry = entries[i];
      if (!entry || entry[1] === undefined) {
        continue;
      }
      sampleSum += entry[0].length * 2 + 4 + estimatePayloadBytes(entry[1], depth + 1);
    }
    return Math.round(8 + (sampleSum / sampleLimit) * totalKeys);
  }
  return 16;
}

/**
 * Tracks main-process cold-start milestones, media protocol hot-path timings, and IPC traffic.
 */
export class MainPerfTracker {
  readonly processStartTimeMs: number;
  private readonly originMs: number;

  private whenReadyMs: number | null = null;
  private windowCreatedMs: number | null = null;
  private readyToShowMs: number | null = null;
  private didFinishLoadMs: number | null = null;
  private vaultReadyMs: number | null = null;

  private mediaHits = 0;
  private mediaMisses = 0;
  private mediaNotModifiedCount = 0;
  private readonly mediaHitSamples = new Float64Array(MAX_MEDIA_HIT_SAMPLES);
  private mediaHitSampleCount = 0;
  private mediaHitSampleCursor = 0;

  private ipcTotalCalls = 0;
  private ipcTotalBytes = 0;
  private readonly ipcByChannel = new Map<string, { calls: number; bytes: number }>();

  constructor() {
    this.processStartTimeMs = Date.now();
    this.originMs = performance.now();
  }

  private elapsedSinceStartMs(): number {
    return roundMs(Math.max(0, performance.now() - this.originMs));
  }

  markWhenReady(): number {
    if (this.whenReadyMs === null) {
      this.whenReadyMs = this.elapsedSinceStartMs();
    }
    return this.whenReadyMs;
  }

  markWindowCreated(): number {
    if (this.windowCreatedMs === null) {
      this.windowCreatedMs = this.elapsedSinceStartMs();
    }
    return this.windowCreatedMs;
  }

  markReadyToShow(): number {
    if (this.readyToShowMs === null) {
      this.readyToShowMs = this.elapsedSinceStartMs();
    }
    return this.readyToShowMs;
  }

  markDidFinishLoad(): number {
    if (this.didFinishLoadMs === null) {
      this.didFinishLoadMs = this.elapsedSinceStartMs();
    }
    return this.didFinishLoadMs;
  }

  markVaultReady(): number {
    if (this.vaultReadyMs === null) {
      this.vaultReadyMs = this.elapsedSinceStartMs();
    }
    return this.vaultReadyMs;
  }

  recordMediaHit(durationMs: number, notModified = false): void {
    this.mediaHits += 1;
    if (notModified) {
      this.mediaNotModifiedCount += 1;
    }
    this.mediaHitSamples[this.mediaHitSampleCursor] = Math.max(0, durationMs);
    this.mediaHitSampleCursor = (this.mediaHitSampleCursor + 1) % MAX_MEDIA_HIT_SAMPLES;
    if (this.mediaHitSampleCount < MAX_MEDIA_HIT_SAMPLES) {
      this.mediaHitSampleCount += 1;
    }
  }

  recordMediaMiss(): void {
    this.mediaMisses += 1;
  }

  recordIpcCall(channel: string, data: unknown): void {
    const estimatedBytes = estimatePayloadBytes(data);
    this.ipcTotalCalls += 1;
    this.ipcTotalBytes += estimatedBytes;
    const prev = this.ipcByChannel.get(channel);
    if (prev) {
      prev.calls += 1;
      prev.bytes += estimatedBytes;
    } else {
      this.ipcByChannel.set(channel, { calls: 1, bytes: estimatedBytes });
    }
  }

  getDiagnostics(
    lruStats: { lruSize: number; lruCapacity: number } = { lruSize: 0, lruCapacity: 4096 },
  ): PerfDiagnostics {
    const samples: number[] = [];
    for (let i = 0; i < this.mediaHitSampleCount; i += 1) {
      samples.push(this.mediaHitSamples[i] ?? 0);
    }
    const hitP95Ms = roundMs(percentile(samples, 95));
    const channels = [...this.ipcByChannel.entries()]
      .map(([channel, stats]) => ({
        channel,
        calls: stats.calls,
        bytes: stats.bytes,
      }))
      .sort((a, b) => b.bytes - a.bytes);

    return {
      whenReadyMs: this.whenReadyMs,
      windowCreatedMs: this.windowCreatedMs,
      readyToShowMs: this.readyToShowMs,
      didFinishLoadMs: this.didFinishLoadMs,
      hits: this.mediaHits,
      misses: this.mediaMisses,
      hitP95Ms,
      coldStart: {
        processStartTimeMs: this.processStartTimeMs,
        whenReadyMs: this.whenReadyMs,
        windowCreatedMs: this.windowCreatedMs,
        readyToShowMs: this.readyToShowMs,
        didFinishLoadMs: this.didFinishLoadMs,
        vaultReadyMs: this.vaultReadyMs,
      },
      media: {
        hits: this.mediaHits,
        misses: this.mediaMisses,
        notModifiedCount: this.mediaNotModifiedCount,
        hitP95Ms,
        lruSize: lruStats.lruSize,
        lruCapacity: lruStats.lruCapacity,
      },
      ipc: {
        totalCalls: this.ipcTotalCalls,
        totalBytes: this.ipcTotalBytes,
        channels,
      },
    };
  }
}
