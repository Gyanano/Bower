import { trackError, trackEvent } from "./telemetry";

export type AIProvider = "openai" | "anthropic" | "google" | "volcengine";
export type UILanguage = "zh-CN" | "en";

export interface Board {
  id: string;
  name: string;
  slug: string;
}

export interface BoardCreatePayload {
  name: string;
}

export interface InspirationListItem {
  id: string;
  board_id: string | null;
  board_name: string | null;
  title: string | null;
  status: "active" | "archived";
  original_filename: string;
  mime_type: string;
  file_size_bytes: number;
  created_at: string;
  updated_at: string;
  analyzed_at: string | null;
  file_url: string;
  analysis_status: "idle" | "processing" | "completed" | "failed";
  analysis_error: string | null;
  analysis_tags_en: string[];
  analysis_tags_zh: string[];
  analysis_colors?: string[];
  analysis_summary?: string | null;
  analysis_prompt_en?: string | null;
  analysis_prompt_zh?: string | null;
}

export interface InspirationDetail extends InspirationListItem {
  notes: string | null;
  source_url: string | null;
  analysis_summary: string | null;
  analysis_tags: string[];
  analysis_prompt_en: string | null;
  analysis_prompt_zh: string | null;
  analysis_colors: string[];
  storage_key: string;
  archived_at: string | null;
}

export interface InspirationMetadataPatch {
  title?: string | null;
  notes?: string | null;
  source_url?: string | null;
  board_id?: string | null;
}

export interface AISettings {
  provider: AIProvider | null;
  provider_source: "stored" | "legacy_env" | null;
  model_id: string | null;
  has_api_key: boolean;
  api_key_mask: string | null;
  api_key_source: "stored" | "legacy_env" | null;
  updated_at: string | null;
}

export interface AISettingsUpdate {
  provider: AIProvider;
  model_id?: string | null;
  api_key?: string;
  clear_api_key?: boolean;
}

export interface AISettingsTestRequest {
  provider: AIProvider;
  model_id?: string | null;
  api_key?: string | null;
}

export interface AISettingsTestResult {
  success: boolean;
  provider: AIProvider;
  model_id: string | null;
  message: string;
}

export interface AppPreferences {
  ui_language: UILanguage;
  updated_at: string | null;
}

export interface AccountProfile {
  display_name: string;
  email: string;
  created_at: string;
  updated_at: string;
}

export interface AccountStatus {
  logged_in: boolean;
  profile: AccountProfile | null;
}

export interface AccountRegisterPayload {
  display_name: string;
  email: string;
  password: string;
}

export interface AccountLoginPayload {
  email: string;
  password: string;
}

export interface AccountProfileUpdatePayload {
  display_name?: string;
  email?: string;
  current_password?: string;
  new_password?: string;
}

export interface AuthTokenResponse {
  token: string;
  profile: AccountProfile;
}

export type InsightsWarningReason = "request_failed" | "request_limit_reached";

export interface AllInspirationsResult {
  items: InspirationListItem[];
  incomplete: boolean;
  warningReasons: InsightsWarningReason[];
}

const ALL_INSPIRATIONS_MAX_PAGES = 10;
const ALL_INSPIRATIONS_MAX_CONCURRENCY = 4;

interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
  };
}

class ApiError extends Error {
  code: string;
  status: number;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const AUTH_TOKEN_KEY = "bower_auth_token";
export const AUTH_STATE_EVENT = "bower-auth-state-change";

function getApiBaseUrl() {
  return process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://127.0.0.1:8000/api/v1";
}

export function getApiOrigin() {
  return new URL(getApiBaseUrl()).origin;
}

export function resolveApiUrl(path: string | null | undefined): string {
  if (!path) {
    return "";
  }
  return path.startsWith("http://") || path.startsWith("https://")
    ? path
    : `${getApiOrigin()}${path.startsWith("/") ? path : `/${path}`}`;
}

function dispatchAuthStateEvent() {
  if (typeof window === "undefined") {
    return;
  }

  window.dispatchEvent(new Event(AUTH_STATE_EVENT));
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const isClient = typeof window !== "undefined";
  const shouldTrack = isClient && !path.startsWith("/system/logs/ingest");
  const startedAt = shouldTrack && typeof performance !== "undefined" ? performance.now() : 0;
  const method = (init?.method ?? "GET").toUpperCase();

  let response: Response;
  try {
    response = await fetch(`${getApiBaseUrl()}${path}`, {
      ...init,
      cache: "no-store",
    });
  } catch (networkError) {
    if (shouldTrack) {
      const durationMs = typeof performance !== "undefined" ? Math.round(performance.now() - startedAt) : undefined;
      trackError("api.network", networkError, {
        durationMs,
        context: { method, path },
      });
    }
    throw networkError;
  }

  const durationMs = shouldTrack && typeof performance !== "undefined"
    ? Math.round(performance.now() - startedAt)
    : undefined;

  if (!response.ok) {
    let payload: ApiErrorEnvelope | null = null;

    try {
      payload = (await response.json()) as ApiErrorEnvelope;
    } catch {
      payload = null;
    }

    const apiError = new ApiError(
      response.status,
      payload?.error.code ?? "REQUEST_FAILED",
      payload?.error.message ?? `Request failed with status ${response.status}`,
    );

    if (shouldTrack) {
      trackError("api.response", apiError, {
        durationMs,
        context: {
          method,
          path,
          status: response.status,
          code: apiError.code,
        },
      });
    }

    throw apiError;
  }

  if (shouldTrack && !path.startsWith("/system/logs/entries")) {
    trackEvent("api.request", `${method} ${path} -> ${response.status}`, {
      level: "debug",
      durationMs,
      context: { method, path, status: response.status },
    });
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

export async function getInspirations(params?: {
  status?: "active" | "archived";
  q?: string;
  board_id?: string;
  limit?: number;
  offset?: number;
}) {
  const searchParams = new URLSearchParams();
  searchParams.set("status", params?.status ?? "active");
  searchParams.set("limit", String(params?.limit ?? 40));
  searchParams.set("offset", String(params?.offset ?? 0));
  if (params?.q) {
    searchParams.set("q", params.q);
  }
  if (params?.board_id) {
    searchParams.set("board_id", params.board_id);
  }

  return apiFetch<{ data: InspirationListItem[]; meta: { limit: number; offset: number; total: number } }>(
    `/inspirations?${searchParams.toString()}`,
  );
}

export async function createBoard(payload: BoardCreatePayload) {
  return apiFetch<{ data: Board }>("/boards", {
    body: JSON.stringify(payload),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

export async function getAllInspirations(status: "active" | "archived", pageSize = 100): Promise<AllInspirationsResult> {
  try {
    const firstPage = await getInspirations({ limit: pageSize, offset: 0, status });
    const items = [...firstPage.data];
    const seenIds = new Set(items.map((item) => item.id));
    const total = firstPage.meta.total;
    const warningReasons = new Set<InsightsWarningReason>();

    if (total <= items.length) {
      return {
        items,
        incomplete: false,
        warningReasons: [],
      };
    }

    const remainingPageBudget = Math.max(ALL_INSPIRATIONS_MAX_PAGES - 1, 0);
    const offsets: number[] = [];
    for (let offset = pageSize; offset < total && offsets.length < remainingPageBudget; offset += pageSize) {
      offsets.push(offset);
    }

    const hitRequestLimit = pageSize * ALL_INSPIRATIONS_MAX_PAGES < total;

    if (hitRequestLimit) {
      warningReasons.add("request_limit_reached");
    }

    let incomplete = hitRequestLimit;

    for (let index = 0; index < offsets.length; index += ALL_INSPIRATIONS_MAX_CONCURRENCY) {
      const offsetBatch = offsets.slice(index, index + ALL_INSPIRATIONS_MAX_CONCURRENCY);
      const remainingPages = await Promise.allSettled(
        offsetBatch.map((offset) => getInspirations({ limit: pageSize, offset, status })),
      );

      for (const page of remainingPages) {
        if (page.status === "rejected") {
          incomplete = true;
          warningReasons.add("request_failed");
          continue;
        }

        if (page.value.data.length === 0) {
          incomplete = true;
          warningReasons.add("request_failed");
          continue;
        }

        for (const item of page.value.data) {
          if (seenIds.has(item.id)) {
            continue;
          }

          seenIds.add(item.id);
          items.push(item);
        }
      }
    }

    return {
      items,
      incomplete: incomplete || items.length < total,
      warningReasons: [...warningReasons],
    };
  } catch {
    return {
      items: [],
      incomplete: true,
      warningReasons: ["request_failed"],
    };
  }
}

export async function getInspiration(id: string) {
  return apiFetch<{ data: InspirationDetail }>(`/inspirations/${id}`);
}

export async function getBoards() {
  return apiFetch<{ data: Board[] }>("/boards");
}

export async function getAiSettings() {
  return apiFetch<{ data: AISettings }>("/settings/ai");
}

export async function testAiSettings(payload: AISettingsTestRequest) {
  return apiFetch<{ data: AISettingsTestResult }>("/settings/ai/test", {
    body: JSON.stringify(payload),
    headers: {
      "content-type": "application/json",
    },
    method: "POST",
  });
}

export async function getAppPreferences() {
  return apiFetch<{ data: AppPreferences }>("/settings/preferences");
}

export async function updateAppPreferences(payload: { ui_language: UILanguage }) {
  return apiFetch<{ data: AppPreferences }>("/settings/preferences", {
    body: JSON.stringify(payload),
    headers: {
      "content-type": "application/json",
    },
    method: "PUT",
  });
}

export async function createInspiration(formData: FormData) {
  return apiFetch<{ data: InspirationDetail }>("/inspirations", {
    body: formData,
    method: "POST",
  });
}

export async function updateInspiration(id: string, payload: InspirationMetadataPatch) {
  return apiFetch<{ data: InspirationDetail }>(`/inspirations/${id}`, {
    body: JSON.stringify(payload),
    headers: {
      "content-type": "application/json",
    },
    method: "PATCH",
  });
}

export async function archiveInspiration(id: string) {
  return apiFetch<{ data: InspirationDetail }>(`/inspirations/${id}/archive`, {
    method: "POST",
  });
}

export async function analyzeInspiration(id: string) {
  return apiFetch<{ data: InspirationDetail }>(`/inspirations/${id}/analyze`, {
    method: "POST",
  });
}

export async function updateAiSettings(payload: AISettingsUpdate) {
  return apiFetch<{ data: AISettings }>("/settings/ai", {
    body: JSON.stringify(payload),
    headers: {
      "content-type": "application/json",
    },
    method: "PUT",
  });
}

export async function deleteInspiration(id: string) {
  await apiFetch<void>(`/inspirations/${id}`, {
    method: "DELETE",
  });
}

export function isNotFoundError(error: unknown) {
  return error instanceof ApiError && error.code === "INSPIRATION_NOT_FOUND";
}

export function getApiErrorMessage(error: unknown) {
  if (error instanceof ApiError) {
    return `${error.code}: ${error.message}`;
  }

  return "Request failed";
}

export function getAuthToken(): string | null {
  if (typeof window === "undefined") {
    return null;
  }

  return window.localStorage.getItem(AUTH_TOKEN_KEY);
}

export function setAuthToken(token: string) {
  if (typeof window === "undefined") {
    return;
  }

  window.localStorage.setItem(AUTH_TOKEN_KEY, token);
  dispatchAuthStateEvent();
}

export function clearAuthToken() {
  if (typeof window === "undefined") {
    return;
  }

  window.localStorage.removeItem(AUTH_TOKEN_KEY);
  dispatchAuthStateEvent();
}

function authHeaders(): Record<string, string> {
  const token = getAuthToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function getAccountStatus() {
  return apiFetch<{ data: AccountStatus }>("/settings/account", {
    headers: { ...authHeaders() },
  });
}

export async function registerAccount(payload: AccountRegisterPayload) {
  const result = await apiFetch<{ data: AuthTokenResponse }>("/settings/account/register", {
    body: JSON.stringify(payload),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  setAuthToken(result.data.token);
  return result;
}

export async function loginAccount(payload: AccountLoginPayload) {
  const result = await apiFetch<{ data: AuthTokenResponse }>("/settings/account/login", {
    body: JSON.stringify(payload),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  setAuthToken(result.data.token);
  return result;
}

export async function updateAccountProfile(payload: AccountProfileUpdatePayload) {
  const result = await apiFetch<{ data: AccountProfile }>("/settings/account/profile", {
    body: JSON.stringify(payload),
    headers: { "content-type": "application/json", ...authHeaders() },
    method: "PUT",
  });
  dispatchAuthStateEvent();
  return result;
}

export async function deleteAccount() {
  await apiFetch<void>("/settings/account", {
    headers: { ...authHeaders() },
    method: "DELETE",
  });
  clearAuthToken();
}

export function logoutAccount() {
  clearAuthToken();
}

export type ExtensionBrowser = "chrome" | "edge";

export interface ExtensionInfo {
  name: string;
  version: string;
  description?: string;
  unpacked_dir: string;
  zip_filename?: string;
  zip_path?: string;
  download_url_chrome: string;
  download_url_edge: string;
  chrome_extensions_url: string;
  edge_extensions_url: string;
  files: string[];
}

export interface OpenBrowserExtensionsResult {
  browser: ExtensionBrowser;
  launched_browser: boolean;
  opened_folder: boolean;
  extension_dir: string;
  zip_filename: string;
  extensions_url: string;
  steps: string[];
}

export interface SeededBoardInfo {
  id: string;
  name: string;
  slug: string;
}

export interface SeedDemoResult {
  seeded: number;
  skipped: boolean;
  total_active: number;
  boards?: SeededBoardInfo[] | null;
  inspiration_ids?: string[] | null;
}

export async function getExtensionInfo() {
  return apiFetch<{ data: ExtensionInfo }>("/system/extension-info");
}

export function getExtensionDownloadUrl(browser: ExtensionBrowser): string {
  return `${getApiBaseUrl()}/system/extension-download?browser=${encodeURIComponent(browser)}`;
}

export async function openBrowserExtensions(browser: ExtensionBrowser, revealFolder = true) {
  return apiFetch<{ data: OpenBrowserExtensionsResult }>("/system/open-browser-extensions", {
    body: JSON.stringify({ browser, reveal_folder: revealFolder }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

export async function seedDemoInspirations(force = false) {
  return apiFetch<{ data: SeedDemoResult }>("/system/seed-demo", {
    body: JSON.stringify({ force }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

export type LogLevel = "off" | "error" | "warn" | "info" | "debug" | "trace";
export type LogSource = "frontend" | "extension" | "desktop" | "backend";
export type DiagnosticEventLevel = "trace" | "debug" | "info" | "warn" | "error" | "fatal";
export type DiagnosticBundleType = "full" | "normal" | "crash";
export type DiagnosticsFolderTarget = "logs" | "crashes" | "bundles";
export type DiagnosticsClearTarget = "logs" | "crashes" | "all";

export interface DiagnosticsStorage {
  logs_dir: string;
  crashes_dir: string;
  bundles_dir: string;
  logs_size_bytes: number;
  crashes_size_bytes: number;
  bundles_size_bytes: number;
  total_size_bytes: number;
  total_size_mb: number;
  log_file_count: number;
  crash_count: number;
  latest_crash_at: string | null;
}

export interface DiagnosticsSettings {
  log_level: LogLevel;
  max_size_mb: number;
  record_diagnostics: boolean;
  auto_save_crash_logs: boolean;
  updated_at: string;
  storage: DiagnosticsStorage;
}

export interface UpdateDiagnosticsSettingsPayload {
  log_level?: LogLevel;
  max_size_mb?: number;
  record_diagnostics?: boolean;
  auto_save_crash_logs?: boolean;
}

export interface ClientLogEventInput {
  timestamp?: string;
  source: LogSource;
  level: DiagnosticEventLevel;
  category?: string;
  message: string;
  context?: Record<string, unknown>;
  stack_trace?: string | null;
  duration_ms?: number | null;
  is_crash?: boolean;
}

export interface IngestClientLogsResult {
  accepted: number;
  dropped_by_level: number;
  crash_snapshots_created: number;
}

export interface DiagnosticLogEntry {
  id: string;
  timestamp: string;
  source: LogSource | string;
  level: DiagnosticEventLevel | string;
  category: string | null;
  message: string;
  context: Record<string, unknown> | null;
  duration_ms: number | null;
  stack_trace: string | null;
  request_id: string | null;
}

export interface CrashSnapshotRecord {
  crash_id: string;
  file_name: string;
  zip_file_name: string | null;
  source: string;
  severity: string;
  exception_type: string | null;
  message: string;
  created_at: string;
  size_bytes: number;
  stack_trace: string | null;
}

export interface DiagnosticLogEntriesResponse {
  entries: DiagnosticLogEntry[];
  crashes: CrashSnapshotRecord[];
}

export interface TestCrashSnapshotResult {
  crash_id: string;
  file_name: string;
  zip_file_name: string | null;
  crashes_dir: string;
}

export interface OpenDiagnosticsFolderResult {
  target: DiagnosticsFolderTarget;
  path: string;
  opened: boolean;
}

export async function getDiagnosticsSettings() {
  return apiFetch<{ data: DiagnosticsSettings }>("/system/logs/settings");
}

export async function updateDiagnosticsSettings(payload: UpdateDiagnosticsSettingsPayload) {
  return apiFetch<{ data: DiagnosticsSettings }>("/system/logs/settings", {
    body: JSON.stringify(payload),
    headers: { "content-type": "application/json" },
    method: "PUT",
  });
}

export async function ingestClientLogs(events: ClientLogEventInput[]) {
  return apiFetch<{ data: IngestClientLogsResult }>("/system/logs/ingest", {
    body: JSON.stringify({ events }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

export async function getDiagnosticLogEntries(params?: {
  source?: string;
  level?: string;
  limit?: number;
}) {
  const search = new URLSearchParams();
  if (params?.source) {
    search.set("source", params.source);
  }
  if (params?.level) {
    search.set("level", params.level);
  }
  if (typeof params?.limit === "number") {
    search.set("limit", String(params.limit));
  }
  const suffix = search.toString();
  return apiFetch<{ data: DiagnosticLogEntriesResponse }>(
    suffix ? `/system/logs/entries?${suffix}` : "/system/logs/entries",
  );
}

export async function triggerTestCrashSnapshot(payload?: {
  source?: LogSource;
  message?: string;
}) {
  return apiFetch<{ data: TestCrashSnapshotResult }>("/system/logs/crash-test", {
    body: JSON.stringify(payload ?? {}),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

export async function openDiagnosticsFolder(target: DiagnosticsFolderTarget) {
  return apiFetch<{ data: OpenDiagnosticsFolderResult }>("/system/logs/open-folder", {
    body: JSON.stringify({ target }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

export async function clearDiagnosticLogs(target: DiagnosticsClearTarget) {
  const search = new URLSearchParams({ target });
  return apiFetch<{ data: DiagnosticsSettings }>(`/system/logs/clear?${search.toString()}`, {
    method: "DELETE",
  });
}

export function getDiagnosticBundleDownloadUrl(bundleType: DiagnosticBundleType = "full"): string {
  return `${getApiBaseUrl()}/system/logs/export?bundle_type=${encodeURIComponent(bundleType)}`;
}
