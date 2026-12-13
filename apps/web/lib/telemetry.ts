import type {
  ClientLogEventInput,
  DiagnosticEventLevel,
  LogLevel,
} from "@/lib/api";

const MAX_QUEUE_SIZE = 120;
const FLUSH_INTERVAL_MS = 4500;
const MAX_BREADCRUMBS = 30;
const LONG_TASK_WARN_MS = 250;
const LONG_TASK_CRASH_MS = 2500;

const LOG_LEVEL_WEIGHT: Record<LogLevel, number> = {
  off: 0,
  error: 1,
  warn: 2,
  info: 3,
  debug: 4,
  trace: 5,
};

const EVENT_LEVEL_WEIGHT: Record<DiagnosticEventLevel, number> = {
  fatal: 1,
  error: 1,
  warn: 2,
  info: 3,
  debug: 4,
  trace: 5,
};

interface TelemetryRuntimeState {
  logLevel: LogLevel;
  recordDiagnostics: boolean;
  autoSaveCrashLogs: boolean;
  queue: ClientLogEventInput[];
  breadcrumbs: string[];
  mountCount: number;
  flushTimerId: number | null;
  isFlushing: boolean;
  longTaskObserver: PerformanceObserver | null;
  detachListeners: (() => void) | null;
  hasSyncedSettings: boolean;
}

const runtime: TelemetryRuntimeState = {
  logLevel: "info",
  recordDiagnostics: true,
  autoSaveCrashLogs: true,
  queue: [],
  breadcrumbs: [],
  mountCount: 0,
  flushTimerId: null,
  isFlushing: false,
  longTaskObserver: null,
  detachListeners: null,
  hasSyncedSettings: false,
};

function getIngestUrl(): string {
  const base =
    (typeof process !== "undefined" ? process.env.NEXT_PUBLIC_API_BASE_URL : undefined) ??
    "http://127.0.0.1:8000/api/v1";
  return `${base.replace(/\/+$/, "")}/system/logs/ingest`;
}

function getSettingsUrl(): string {
  const base =
    (typeof process !== "undefined" ? process.env.NEXT_PUBLIC_API_BASE_URL : undefined) ??
    "http://127.0.0.1:8000/api/v1";
  return `${base.replace(/\/+$/, "")}/system/logs/settings`;
}

function redactSensitiveText(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, "Bearer [REDACTED]")
    .replace(/sk-[A-Za-z0-9_\-]{10,}/g, "sk-[REDACTED]")
    .replace(/(api[_-]?key|password|jwt[_-]?secret|token)\s*[:=]\s*["']?[^\s,"'}]+/gi, "$1=[REDACTED]");
}

function sanitizeContextValue(value: unknown, depth = 0): unknown {
  if (depth > 3) {
    return "[Truncated]";
  }
  if (value === null || value === undefined || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    const cleaned = redactSensitiveText(value);
    return cleaned.length > 500 ? `${cleaned.slice(0, 500)}…` : cleaned;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeContextValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (/(api_?key|password|secret|authorization|token|cookie|image_?data|base64)/i.test(key)) {
        out[key] = "[REDACTED]";
      } else {
        out[key] = sanitizeContextValue(entry, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

function pushBreadcrumb(entry: string) {
  const timestamp = new Date().toISOString();
  runtime.breadcrumbs.push(`[${timestamp}] ${redactSensitiveText(entry).slice(0, 240)}`);
  if (runtime.breadcrumbs.length > MAX_BREADCRUMBS) {
    runtime.breadcrumbs.splice(0, runtime.breadcrumbs.length - MAX_BREADCRUMBS);
  }
}

function shouldAcceptEvent(level: DiagnosticEventLevel, isCrash: boolean): boolean {
  if (isCrash) {
    return runtime.autoSaveCrashLogs;
  }
  const threshold = LOG_LEVEL_WEIGHT[runtime.logLevel] ?? 3;
  if (threshold === 0) {
    return false;
  }
  return (EVENT_LEVEL_WEIGHT[level] ?? 3) <= threshold;
}

function enqueueEvent(event: ClientLogEventInput) {
  if (typeof window === "undefined") {
    return;
  }

  const isCrash = Boolean(event.is_crash);
  if (!shouldAcceptEvent(event.level, isCrash)) {
    return;
  }

  const baseContext = event.context
    ? (sanitizeContextValue(event.context) as Record<string, unknown>)
    : {};

  if (isCrash) {
    baseContext.breadcrumbs = [...runtime.breadcrumbs];
    baseContext.route = `${window.location.pathname}${window.location.search}`;
  }

  const sanitizedEvent: ClientLogEventInput = {
    timestamp: event.timestamp ?? new Date().toISOString(),
    source: event.source,
    level: event.level,
    category: event.category,
    message: redactSensitiveText(event.message).slice(0, 1000),
    context: Object.keys(baseContext).length > 0 ? baseContext : undefined,
    stack_trace: event.stack_trace ? redactSensitiveText(event.stack_trace).slice(0, 8000) : undefined,
    duration_ms: typeof event.duration_ms === "number" ? Math.round(event.duration_ms) : undefined,
    is_crash: isCrash,
  };

  runtime.queue.push(sanitizedEvent);
  if (runtime.queue.length > MAX_QUEUE_SIZE) {
    runtime.queue.splice(0, runtime.queue.length - MAX_QUEUE_SIZE);
  }
}

function extractErrorDetails(error: unknown): { message: string; stack?: string } {
  if (error instanceof Error) {
    return {
      message: error.message || error.name || "Unknown Error",
      stack: error.stack,
    };
  }
  if (typeof error === "string") {
    return { message: error };
  }
  try {
    return { message: JSON.stringify(error) };
  } catch {
    return { message: String(error) };
  }
}

export function updateTelemetryConfig(config: {
  logLevel?: LogLevel;
  recordDiagnostics?: boolean;
  autoSaveCrashLogs?: boolean;
}) {
  if (config.logLevel) {
    runtime.logLevel = config.logLevel;
  }
  if (typeof config.recordDiagnostics === "boolean") {
    runtime.recordDiagnostics = config.recordDiagnostics;
  }
  if (typeof config.autoSaveCrashLogs === "boolean") {
    runtime.autoSaveCrashLogs = config.autoSaveCrashLogs;
  }
}

export function trackEvent(
  category: string,
  message: string,
  options?: {
    level?: DiagnosticEventLevel;
    context?: Record<string, unknown>;
    durationMs?: number;
  },
) {
  if (typeof window === "undefined") {
    return;
  }

  const level = options?.level ?? "info";
  pushBreadcrumb(`${category}: ${message}`);
  enqueueEvent({
    source: "frontend",
    level,
    category,
    message,
    context: options?.context,
    duration_ms: options?.durationMs,
    is_crash: false,
  });
}

export function trackError(
  category: string,
  error: unknown,
  options?: {
    context?: Record<string, unknown>;
    stackTrace?: string;
    isCrash?: boolean;
    durationMs?: number;
  },
) {
  if (typeof window === "undefined") {
    return;
  }

  const details = extractErrorDetails(error);
  const isCrash = Boolean(options?.isCrash);
  pushBreadcrumb(`ERROR [${category}] ${details.message}`);

  enqueueEvent({
    source: "frontend",
    level: isCrash ? "fatal" : "error",
    category,
    message: details.message,
    context: options?.context,
    stack_trace: options?.stackTrace ?? details.stack,
    duration_ms: options?.durationMs,
    is_crash: isCrash,
  });

  if (isCrash) {
    void flushTelemetry();
  }
}

export function trackCrash(
  category: string,
  error: unknown,
  options?: {
    context?: Record<string, unknown>;
    stackTrace?: string;
  },
) {
  trackError(category, error, {
    ...options,
    isCrash: true,
  });
}

export async function flushTelemetry(options?: { useBeacon?: boolean }): Promise<void> {
  if (typeof window === "undefined" || runtime.queue.length === 0) {
    return;
  }
  if (runtime.isFlushing && !options?.useBeacon) {
    return;
  }

  const batch = runtime.queue.splice(0, runtime.queue.length);
  const payload = JSON.stringify({ events: batch });
  const url = getIngestUrl();

  if (options?.useBeacon && typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
    try {
      const blob = new Blob([payload], { type: "application/json" });
      const sent = navigator.sendBeacon(url, blob);
      if (sent) {
        return;
      }
    } catch {
      // Fall through to keepalive fetch
    }
  }

  runtime.isFlushing = true;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: payload,
      keepalive: true,
      cache: "no-store",
    });
  } catch {
    // Keep app responsive when backend is offline; do not re-queue indefinitely.
  } finally {
    runtime.isFlushing = false;
  }
}

async function syncSettingsOnce() {
  if (typeof window === "undefined" || runtime.hasSyncedSettings) {
    return;
  }
  runtime.hasSyncedSettings = true;
  try {
    const response = await fetch(getSettingsUrl(), { cache: "no-store" });
    if (!response.ok) {
      return;
    }
    const json = (await response.json()) as {
      data?: {
        log_level?: LogLevel;
        record_diagnostics?: boolean;
        auto_save_crash_logs?: boolean;
      };
    };
    if (json?.data) {
      updateTelemetryConfig({
        logLevel: json.data.log_level,
        recordDiagnostics: json.data.record_diagnostics,
        autoSaveCrashLogs: json.data.auto_save_crash_logs,
      });
    }
  } catch {
    // Ignore when server is starting up
  }
}

export function initTelemetry(options?: {
  logLevel?: LogLevel;
  recordDiagnostics?: boolean;
  autoSaveCrashLogs?: boolean;
}): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  if (options) {
    updateTelemetryConfig(options);
  }

  runtime.mountCount += 1;

  if (runtime.mountCount === 1) {
    void syncSettingsOnce();

    const handleWindowError = (event: ErrorEvent) => {
      const errorObj = event.error ?? event.message ?? "Uncaught window error";
      trackCrash("window.error", errorObj, {
        context: {
          filename: event.filename || undefined,
          lineno: event.lineno || undefined,
          colno: event.colno || undefined,
        },
      });
    };

    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      trackCrash("window.unhandledrejection", event.reason ?? "Unhandled promise rejection");
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        void flushTelemetry({ useBeacon: true });
      }
    };

    const handlePageHide = () => {
      void flushTelemetry({ useBeacon: true });
    };

    const handlePopState = () => {
      trackEvent("navigation", `Navigated to ${window.location.pathname}${window.location.search}`, {
        level: "debug",
        context: { pathname: window.location.pathname },
      });
    };

    window.addEventListener("error", handleWindowError);
    window.addEventListener("unhandledrejection", handleUnhandledRejection);
    window.addEventListener("popstate", handlePopState);
    window.addEventListener("pagehide", handlePageHide);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    if (
      typeof PerformanceObserver !== "undefined" &&
      Array.isArray(PerformanceObserver.supportedEntryTypes) &&
      PerformanceObserver.supportedEntryTypes.includes("longtask")
    ) {
      try {
        const observer = new PerformanceObserver((list) => {
          if (!runtime.recordDiagnostics && !runtime.autoSaveCrashLogs) {
            return;
          }
          for (const entry of list.getEntries()) {
            if (entry.duration >= LONG_TASK_CRASH_MS && runtime.autoSaveCrashLogs) {
              enqueueEvent({
                source: "frontend",
                level: "fatal",
                category: "perf.freeze",
                message: `Main thread UI stall detected (${Math.round(entry.duration)} ms)`,
                duration_ms: Math.round(entry.duration),
                context: { name: entry.name, startTime: Math.round(entry.startTime) },
                is_crash: true,
              });
              void flushTelemetry();
            } else if (entry.duration >= LONG_TASK_WARN_MS && runtime.recordDiagnostics) {
              enqueueEvent({
                source: "frontend",
                level: "warn",
                category: "perf.longtask",
                message: `Long UI task (${Math.round(entry.duration)} ms)`,
                duration_ms: Math.round(entry.duration),
                context: { name: entry.name },
                is_crash: false,
              });
            }
          }
        });
        observer.observe({ entryTypes: ["longtask"] });
        runtime.longTaskObserver = observer;
      } catch {
        runtime.longTaskObserver = null;
      }
    }

    runtime.flushTimerId = window.setInterval(() => {
      void flushTelemetry();
    }, FLUSH_INTERVAL_MS);

    runtime.detachListeners = () => {
      window.removeEventListener("error", handleWindowError);
      window.removeEventListener("unhandledrejection", handleUnhandledRejection);
      window.removeEventListener("popstate", handlePopState);
      window.removeEventListener("pagehide", handlePageHide);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      if (runtime.longTaskObserver) {
        runtime.longTaskObserver.disconnect();
        runtime.longTaskObserver = null;
      }
      if (runtime.flushTimerId !== null) {
        window.clearInterval(runtime.flushTimerId);
        runtime.flushTimerId = null;
      }
    };
  }

  return () => {
    runtime.mountCount = Math.max(0, runtime.mountCount - 1);
    if (runtime.mountCount === 0 && runtime.detachListeners) {
      void flushTelemetry({ useBeacon: true });
      runtime.detachListeners();
      runtime.detachListeners = null;
    }
  };
}

export function getTelemetrySnapshot(): {
  queuedCount: number;
  recentBreadcrumbs: string[];
} {
  return {
    queuedCount: runtime.queue.length,
    recentBreadcrumbs: [...runtime.breadcrumbs],
  };
}
