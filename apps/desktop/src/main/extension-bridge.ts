import http from "node:http";
import type net from "node:net";
import path from "node:path";
import {
  AsyncMutex,
  BridgeSessionCrypto,
  computeBridgeClientProof,
  createBridgeChallenge,
  decodeBridgeClipFrame,
  deriveBridgeSessionKeys,
  type VaultManager,
  verifyBridgeProof,
} from "@bower/core";
import {
  BowerError,
  type BowerErrorCode,
  BRIDGE_DIRECTIONS,
  BRIDGE_MAX_FRAME_BYTES,
  BridgeAuthChallengeRequestSchema,
  BridgeAuthVerifyRequestSchema,
  type BridgeEncryptedEnvelope,
  BridgeEncryptedEnvelopeSchema,
  type BridgeSseEvent,
  BridgeSseEventSchema,
  type ExtensionBridgePairingCode,
  type ExtensionBridgeStatus,
  ExtensionBridgeStatusSchema,
  formatBridgePairingCode,
  SafeIdSchema,
  Sha256HexSchema,
  type VaultEvent,
} from "@bower/shared";
import type { BridgeCredentials, BridgeCredentialsStore } from "./bridge-credentials.js";
import type { AppSettingsStore } from "./settings-store.js";

const EXTENSION_ORIGIN_REGEX =
  /^(?:chrome-extension:\/\/[a-z0-9]{32}|moz-extension:\/\/[0-9a-fA-F-]{36}|safari-web-extension:\/\/[0-9a-fA-F-]{36})$/;

const MAX_JSON_CONTROL_BODY_BYTES = 64 * 1024;
const DEFAULT_SESSION_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_SESSIONS = 16;
const DEFAULT_MAX_SSE_CLIENTS = 8;
const DEFAULT_SSE_HEARTBEAT_MS = 15_000;
const DEFAULT_SSE_BACKPRESSURE_BYTES = 256 * 1024;
const DEFAULT_MAX_CONCURRENT_BODY_READS = 4;
const DEFAULT_MAX_IN_FLIGHT_BODY_BYTES = 64 * 1024 * 1024;
const DEFAULT_BODY_READ_TIMEOUT_MS = 15_000;
const LOOPBACK_REMOTE_ADDRESSES = new Set(["127.0.0.1", "::ffff:127.0.0.1"]);

interface BridgeSession {
  readonly sessionId: string;
  readonly origin: string;
  readonly clientNonceHex: string;
  readonly serverNonceHex: string;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly credentialsGeneration: number;
  readonly crypto: BridgeSessionCrypto;
  authenticated: boolean;
  revoked: boolean;
  lastSeenClientSeq: number;
}

interface SseClientRecord {
  readonly id: number;
  readonly session: BridgeSession;
  readonly req: http.IncomingMessage;
  readonly res: http.ServerResponse;
  readonly heartbeatTimer: ReturnType<typeof setInterval>;
}

export interface ExtensionBridgeServerOptions {
  vaultManager: VaultManager;
  settingsStore: AppSettingsStore;
  credentialsStore: BridgeCredentialsStore;
  appVersion?: string;
  onVaultEvent?: (event: VaultEvent) => void;
  portOverride?: number;
  sessionTtlMs?: number;
  maxSessions?: number;
  maxSseClients?: number;
  heartbeatIntervalMs?: number;
  sseBackpressureBytes?: number;
  maxConcurrentBodyReads?: number;
  maxInFlightBodyBytes?: number;
  bodyReadTimeoutMs?: number;
}

interface RequestCorsContext {
  origin: string | null;
  headers: Record<string, string>;
}

function getHeaderSingle(
  req: http.IncomingMessage,
  headerName: string,
): { present: boolean; value: string; invalidMulti: boolean } {
  const raw = req.headers[headerName.toLowerCase()];
  if (raw === undefined) {
    return { present: false, value: "", invalidMulti: false };
  }
  if (Array.isArray(raw)) {
    return { present: true, value: "", invalidMulti: true };
  }
  return { present: true, value: raw.trim(), invalidMulti: false };
}

function parseMediaType(contentTypeHeader: string): string {
  const semi = contentTypeHeader.indexOf(";");
  const base = semi === -1 ? contentTypeHeader : contentTypeHeader.slice(0, semi);
  return base.trim().toLowerCase();
}

function toEnvelope(blob: {
  seq: number;
  ivBase64: string;
  ciphertextBase64: string;
  tagBase64: string;
}): BridgeEncryptedEnvelope {
  return BridgeEncryptedEnvelopeSchema.parse({
    seq: blob.seq,
    ivBase64: blob.ivBase64,
    ciphertextBase64: blob.ciphertextBase64,
    tagBase64: blob.tagBase64,
  });
}

function buildVaultLabel(vaultDir: string | null, manifestName?: string | null): string | null {
  if (manifestName && manifestName.trim().length > 0) {
    return manifestName.trim();
  }
  if (!vaultDir) {
    return null;
  }
  return path.basename(vaultDir) || vaultDir;
}

/**
 * Authenticated, end-to-end encrypted loopback HTTP + SSE bridge for the Bower browser extension.
 * Enforces B1 mutual HMAC/HKDF/AES-256-GCM + replay protection, strict Origin/Host/IP checks,
 * pre-read admission quotas, and immediate socket teardown on rotation or quit.
 */
export class ExtensionBridgeServer {
  private readonly vaultManager: VaultManager;
  private readonly settingsStore: AppSettingsStore;
  private readonly credentialsStore: BridgeCredentialsStore;
  private readonly appVersion: string;
  private readonly onVaultEvent?: (event: VaultEvent) => void;
  private readonly portOverride?: number;
  private readonly sessionTtlMs: number;
  private readonly maxSessions: number;
  private readonly maxSseClients: number;
  private readonly heartbeatIntervalMs: number;
  private readonly sseBackpressureBytes: number;
  private readonly maxConcurrentBodyReads: number;
  private readonly maxInFlightBodyBytes: number;
  private readonly bodyReadTimeoutMs: number;

  private readonly controlMutex = new AsyncMutex();
  private readonly sessions = new Map<string, BridgeSession>();
  private readonly sseClients = new Set<SseClientRecord>();
  private readonly activeSockets = new Set<net.Socket>();

  private server: http.Server | null = null;
  private unsubscribeVaultEvents: (() => void) | null = null;
  private credentials: BridgeCredentials | null = null;
  private configuredPort = 19471;
  private boundPort = 0;
  private running = false;
  private lastClipAt: string | null = null;
  private lastError: string | null = null;
  private activeBodyReads = 0;
  private inFlightBodyBytes = 0;
  private sseClientSeq = 0;
  private credentialsGeneration = 0;

  constructor(options: ExtensionBridgeServerOptions) {
    this.vaultManager = options.vaultManager;
    this.settingsStore = options.settingsStore;
    this.credentialsStore = options.credentialsStore;
    this.appVersion = options.appVersion ?? "3.0.0";
    this.onVaultEvent = options.onVaultEvent;
    this.portOverride = options.portOverride;
    this.sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    this.maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
    this.maxSseClients = options.maxSseClients ?? DEFAULT_MAX_SSE_CLIENTS;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_SSE_HEARTBEAT_MS;
    this.sseBackpressureBytes = options.sseBackpressureBytes ?? DEFAULT_SSE_BACKPRESSURE_BYTES;
    this.maxConcurrentBodyReads =
      options.maxConcurrentBodyReads ?? DEFAULT_MAX_CONCURRENT_BODY_READS;
    this.maxInFlightBodyBytes = options.maxInFlightBodyBytes ?? DEFAULT_MAX_IN_FLIGHT_BODY_BYTES;
    this.bodyReadTimeoutMs = options.bodyReadTimeoutMs ?? DEFAULT_BODY_READ_TIMEOUT_MS;
  }

  async start(): Promise<ExtensionBridgeStatus> {
    return this.controlMutex.runExclusive(async () => {
      this.credentials = await this.credentialsStore.loadOrCreate();
      const targetPort =
        this.portOverride !== undefined
          ? this.portOverride
          : await this.settingsStore.getBridgePort();
      this.configuredPort = targetPort;

      if (!this.unsubscribeVaultEvents) {
        this.unsubscribeVaultEvents = this.vaultManager.onVaultEvent((event) => {
          if (event.type === "vault:switched") {
            this.notifyVaultAvailabilityChanged(true);
          } else if (event.type === "vault:closed") {
            this.notifyVaultAvailabilityChanged(false);
          }
        });
      }

      await this.bindServerUnlocked(targetPort);
      return this.getStatusSync();
    });
  }

  async stop(): Promise<void> {
    await this.controlMutex.runExclusive(async () => {
      await this.stopServerUnlocked();
    });
  }

  forceCloseSync(): void {
    this.destroyAllSessionsAndSse();
    if (this.unsubscribeVaultEvents) {
      this.unsubscribeVaultEvents();
      this.unsubscribeVaultEvents = null;
    }
    const server = this.server;
    this.server = null;
    this.running = false;
    this.boundPort = 0;
    for (const socket of this.activeSockets) {
      socket.destroy();
    }
    this.activeSockets.clear();
    if (server) {
      try {
        server.closeAllConnections?.();
      } catch {
        // Ignore close errors during shutdown.
      }
      try {
        server.close();
      } catch {
        // Ignore close errors during shutdown.
      }
    }
  }

  async getStatus(): Promise<ExtensionBridgeStatus> {
    if (!this.credentials) {
      this.credentials = await this.credentialsStore.loadOrCreate();
    }
    if (this.boundPort === 0 && this.portOverride === undefined) {
      this.configuredPort = await this.settingsStore.getBridgePort();
    }
    return this.getStatusSync();
  }

  private getStatusSync(): ExtensionBridgeStatus {
    const portForStatus =
      this.boundPort > 0 ? this.boundPort : this.configuredPort > 0 ? this.configuredPort : 19471;
    const serverId = this.credentials?.serverId ?? "00000000-0000-4000-8000-000000000000";
    return ExtensionBridgeStatusSchema.parse({
      running: this.running,
      host: "127.0.0.1",
      port: portForStatus,
      serverId,
      activeClientCount: this.sseClients.size,
      vaultOpen: this.vaultManager.getStatus().isOpen,
      lastClipAt: this.lastClipAt,
      lastError: this.lastError,
    });
  }

  private requireBoundPort(): number {
    if (!this.running || this.boundPort <= 0) {
      throw new BowerError(
        "INTERNAL_ERROR",
        `Extension bridge server is not listening${this.lastError ? `: ${this.lastError}` : ""}`,
      );
    }
    return this.boundPort;
  }

  async getPairingCode(): Promise<ExtensionBridgePairingCode> {
    const port = this.requireBoundPort();
    const creds = this.credentials ?? (await this.credentialsStore.loadOrCreate());
    this.credentials = creds;
    return {
      pairingCode: formatBridgePairingCode({
        port,
        serverId: creds.serverId,
        bridgeSecret: creds.bridgeSecret,
      }),
      port,
      serverId: creds.serverId,
      rotatedAt: creds.rotatedAt,
    };
  }

  async setPort(port: number): Promise<ExtensionBridgeStatus> {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new BowerError("VALIDATION_ERROR", `Invalid bridge port: ${port}`, { port });
    }
    return this.controlMutex.runExclusive(async () => {
      if (!this.credentials) {
        this.credentials = await this.credentialsStore.loadOrCreate();
      }
      await this.settingsStore.setBridgePort(port);
      this.configuredPort = port;
      await this.stopServerUnlocked();
      await this.bindServerUnlocked(port);
      return this.getStatusSync();
    });
  }

  async rotatePairingToken(): Promise<ExtensionBridgePairingCode> {
    return this.controlMutex.runExclusive(async () => {
      const port = this.requireBoundPort();
      const previousCreds = this.credentials ?? (await this.credentialsStore.loadOrCreate());
      this.destroyAllSessionsAndSse();
      const nextCreds = await this.credentialsStore.rotate();
      this.credentials = nextCreds;
      try {
        await this.settingsStore.setPairedExtensionOrigin(null);
      } catch (err) {
        try {
          const restored = await this.credentialsStore.restore(previousCreds);
          this.credentials = restored;
        } catch {
          // Keep the renewed credentials in memory if rollback persistence fails.
        }
        this.destroyAllSessionsAndSse();
        throw err;
      }
      this.destroyAllSessionsAndSse();

      const status = this.vaultManager.getStatus();
      if (status.isOpen && this.onVaultEvent) {
        this.onVaultEvent({
          type: "extension:activity",
          vaultInstanceKey: status.vaultInstanceKey,
          vaultEpoch: status.vaultEpoch,
          ts: new Date().toISOString(),
          kind: "status_changed",
          message: "Extension pairing token rotated",
        });
      }

      return {
        pairingCode: formatBridgePairingCode({
          port,
          serverId: nextCreds.serverId,
          bridgeSecret: nextCreds.bridgeSecret,
        }),
        port,
        serverId: nextCreds.serverId,
        rotatedAt: nextCreds.rotatedAt,
      };
    });
  }

  notifyVaultAvailabilityChanged(vaultOpen?: boolean): void {
    const isOpen = vaultOpen ?? this.vaultManager.getStatus().isOpen;
    this.broadcastSseEvent({
      type: "vault:availability",
      vaultOpen: isOpen,
      ts: new Date().toISOString(),
    });
  }

  private destroyAllSessionsAndSse(): void {
    this.credentialsGeneration += 1;
    for (const sess of this.sessions.values()) {
      sess.revoked = true;
    }
    for (const client of [...this.sseClients]) {
      this.disconnectSseClient(client);
    }
    this.sessions.clear();
  }

  private disconnectSseClient(client: SseClientRecord): void {
    if (!this.sseClients.has(client)) {
      return;
    }
    this.sseClients.delete(client);
    clearInterval(client.heartbeatTimer);
    try {
      client.res.end();
    } catch {
      // Ignore errors while tearing down SSE response.
    }
    try {
      client.req.socket?.destroy();
    } catch {
      // Ignore socket errors while tearing down SSE connection.
    }
  }

  private releaseSseOnlySession(session: BridgeSession): void {
    if (session.lastSeenClientSeq !== 0) {
      return;
    }
    for (const client of this.sseClients) {
      if (client.session === session) {
        return;
      }
    }
    if (this.sessions.get(session.sessionId) === session) {
      session.revoked = true;
      this.sessions.delete(session.sessionId);
    }
  }

  private async stopServerUnlocked(): Promise<void> {
    this.destroyAllSessionsAndSse();
    const server = this.server;
    this.server = null;
    this.running = false;
    this.boundPort = 0;

    for (const socket of this.activeSockets) {
      socket.destroy();
    }
    this.activeSockets.clear();

    if (!server) {
      return;
    }

    await new Promise<void>((resolve) => {
      try {
        server.closeAllConnections?.();
        server.close(() => resolve());
      } catch {
        resolve();
      }
    });
  }

  private async bindServerUnlocked(port: number): Promise<void> {
    const server = http.createServer((req, res) => {
      void this.handleRequest(req, res).catch((err) => {
        if (!res.headersSent) {
          this.sendPlainJson(res, 500, {
            ok: false,
            error: {
              code: "INTERNAL_ERROR",
              message: err instanceof Error ? err.message : "Internal bridge error",
            },
          });
        } else {
          try {
            res.end();
          } catch {
            // Ignore write errors after headers sent.
          }
        }
      });
    });

    server.on("connection", (socket) => {
      this.activeSockets.add(socket);
      socket.on("close", () => {
        this.activeSockets.delete(socket);
      });
    });

    await new Promise<void>((resolve) => {
      const onError = (err: Error) => {
        server.removeListener("listening", onListening);
        this.server = null;
        this.running = false;
        this.boundPort = 0;
        this.lastError = err.message;
        try {
          server.close();
        } catch {
          // Ignore close error after failed bind.
        }
        resolve();
      };

      const onListening = () => {
        server.removeListener("error", onError);
        const addr = server.address();
        const actualPort = typeof addr === "object" && addr !== null ? addr.port : port;
        this.server = server;
        this.running = true;
        this.boundPort = actualPort;
        if (this.portOverride === undefined || this.portOverride > 0) {
          this.configuredPort = actualPort;
        }
        this.lastError = null;
        resolve();
      };

      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, "127.0.0.1");
    });
  }

  private sendPlainJson(
    res: http.ServerResponse,
    statusCode: number,
    payload: unknown,
    extraHeaders?: Record<string, string>,
    onAfterEnd?: () => void,
  ): void {
    if (res.headersSent || res.writableEnded || res.destroyed) {
      return;
    }
    const body = JSON.stringify(payload);
    const headers: Record<string, string> = {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(Buffer.byteLength(body, "utf8")),
      "Cache-Control": "no-store",
      ...extraHeaders,
    };
    res.writeHead(statusCode, headers);
    res.end(body, onAfterEnd);
  }

  private buildCorsHeaders(origin: string | null): Record<string, string> {
    const headers: Record<string, string> = {
      Vary: "Origin",
      "Access-Control-Allow-Private-Network": "true",
    };
    if (origin) {
      headers["Access-Control-Allow-Origin"] = origin;
    }
    return headers;
  }

  private async validateCorsAndClient(
    req: http.IncomingMessage,
    pathname: string,
  ): Promise<
    | { ok: true; cors: RequestCorsContext }
    | { ok: false; statusCode: number; code: BowerErrorCode; message: string }
  > {
    const remoteAddress = req.socket.remoteAddress ?? "";
    if (!LOOPBACK_REMOTE_ADDRESSES.has(remoteAddress)) {
      return {
        ok: false,
        statusCode: 403,
        code: "BRIDGE_AUTH_FAILED",
        message: "Loopback remote address required",
      };
    }

    const hostHeader = getHeaderSingle(req, "host");
    const actualPort = this.boundPort;
    const normalizedHost = hostHeader.value.toLowerCase();
    if (
      !hostHeader.present ||
      hostHeader.invalidMulti ||
      actualPort <= 0 ||
      (normalizedHost !== `127.0.0.1:${actualPort}` && normalizedHost !== `localhost:${actualPort}`)
    ) {
      return {
        ok: false,
        statusCode: 403,
        code: "BRIDGE_AUTH_FAILED",
        message: "Invalid Host header",
      };
    }

    const originHeader = getHeaderSingle(req, "origin");
    if (originHeader.invalidMulti) {
      return {
        ok: false,
        statusCode: 403,
        code: "BRIDGE_AUTH_FAILED",
        message: "Duplicate Origin header",
      };
    }

    if (req.method === "GET" && pathname === "/v1/health") {
      if (originHeader.present) {
        if (!EXTENSION_ORIGIN_REGEX.test(originHeader.value)) {
          return {
            ok: false,
            statusCode: 403,
            code: "BRIDGE_AUTH_FAILED",
            message: "Origin is not an allowed browser extension",
          };
        }
        return {
          ok: true,
          cors: {
            origin: originHeader.value,
            headers: this.buildCorsHeaders(originHeader.value),
          },
        };
      }
      return {
        ok: true,
        cors: {
          origin: null,
          headers: this.buildCorsHeaders(null),
        },
      };
    }

    if (!originHeader.present || !EXTENSION_ORIGIN_REGEX.test(originHeader.value)) {
      return {
        ok: false,
        statusCode: 403,
        code: "BRIDGE_AUTH_FAILED",
        message: "Valid extension Origin header required",
      };
    }

    const pairingInfo = await this.settingsStore.getPairingInfo();
    if (
      pairingInfo.pairedExtensionOrigin &&
      originHeader.value !== pairingInfo.pairedExtensionOrigin
    ) {
      return {
        ok: false,
        statusCode: 403,
        code: "BRIDGE_AUTH_FAILED",
        message: "Extension Origin does not match paired extension",
      };
    }

    const clientHeader = getHeaderSingle(req, "x-bower-client");
    if (req.method === "OPTIONS") {
      const reqHeaders = getHeaderSingle(req, "access-control-request-headers");
      const requestedList = reqHeaders.value
        .split(",")
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean);
      const clientAllowedByHeader =
        clientHeader.present &&
        !clientHeader.invalidMulti &&
        clientHeader.value === "bower-extension";
      const clientAllowedByPreflight =
        !clientHeader.present && requestedList.includes("x-bower-client");
      if (!clientAllowedByHeader && !clientAllowedByPreflight) {
        return {
          ok: false,
          statusCode: 403,
          code: "BRIDGE_AUTH_FAILED",
          message: "X-Bower-Client preflight check failed",
        };
      }
    } else if (
      !clientHeader.present ||
      clientHeader.invalidMulti ||
      clientHeader.value !== "bower-extension"
    ) {
      return {
        ok: false,
        statusCode: 403,
        code: "BRIDGE_AUTH_FAILED",
        message: "Missing or invalid X-Bower-Client header",
      };
    }

    return {
      ok: true,
      cors: {
        origin: originHeader.value,
        headers: this.buildCorsHeaders(originHeader.value),
      },
    };
  }

  private isUrlFallbackRequest(req: http.IncomingMessage, url: URL): boolean {
    const lowerPath = url.pathname.toLowerCase();
    if (lowerPath.includes("url_fallback") || lowerPath.includes("url-fallback")) {
      return true;
    }
    const modeParam = url.searchParams.get("mode")?.toLowerCase();
    if (modeParam === "url_fallback" || url.searchParams.has("url_fallback")) {
      return true;
    }
    const modeHeader = getHeaderSingle(req, "x-bower-mode");
    return modeHeader.present && modeHeader.value.toLowerCase() === "url_fallback";
  }

  private async readBodyWithAdmission(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    maxBytes: number,
    corsHeaders: Record<string, string>,
  ): Promise<Buffer | null> {
    const contentLengthHeader = getHeaderSingle(req, "content-length");
    let declaredLength: number | null = null;
    if (contentLengthHeader.present) {
      if (contentLengthHeader.invalidMulti || !/^\d+$/.test(contentLengthHeader.value)) {
        this.sendPlainJson(
          res,
          400,
          { ok: false, error: { code: "VALIDATION_ERROR", message: "Invalid Content-Length" } },
          corsHeaders,
        );
        return null;
      }
      declaredLength = Number.parseInt(contentLengthHeader.value, 10);
      if (!Number.isSafeInteger(declaredLength) || declaredLength < 0) {
        this.sendPlainJson(
          res,
          400,
          { ok: false, error: { code: "VALIDATION_ERROR", message: "Invalid Content-Length" } },
          corsHeaders,
        );
        return null;
      }
      if (declaredLength > maxBytes) {
        this.rejectOversizedRequest(req, res, maxBytes, corsHeaders);
        return null;
      }
    }

    if (
      this.activeBodyReads >= this.maxConcurrentBodyReads ||
      this.inFlightBodyBytes + (declaredLength ?? 0) > this.maxInFlightBodyBytes
    ) {
      this.sendPlainJson(
        res,
        429,
        { ok: false, error: { code: "INTERNAL_ERROR", message: "Bridge admission limit reached" } },
        { ...corsHeaders, "Retry-After": "2" },
      );
      return null;
    }

    this.activeBodyReads += 1;
    let reservedBytes = 0;

    try {
      return await new Promise<Buffer | null>((resolve) => {
        const chunks: Buffer[] = [];
        let receivedBytes = 0;
        let settled = false;

        const finish = (result: Buffer | null) => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timeoutId);
          req.removeListener("data", onData);
          req.removeListener("end", onEnd);
          req.removeListener("error", onError);
          req.removeListener("aborted", onAborted);
          resolve(result);
        };

        const timeoutId = setTimeout(() => {
          finish(null);
          req.resume();
          this.sendPlainJson(
            res,
            408,
            {
              ok: false,
              error: { code: "INTERNAL_ERROR", message: "Request body read timed out" },
            },
            corsHeaders,
            () => {
              const socket = req.socket;
              if (socket && !socket.destroyed) {
                const timer = setTimeout(() => {
                  if (!socket.destroyed) {
                    socket.destroy();
                  }
                }, 100);
                timer.unref?.();
              }
            },
          );
        }, this.bodyReadTimeoutMs);

        const onData = (chunk: Buffer) => {
          if (settled) {
            return;
          }
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          if (receivedBytes + buf.byteLength > maxBytes) {
            finish(null);
            this.rejectOversizedRequest(req, res, maxBytes, corsHeaders);
            return;
          }
          if (this.inFlightBodyBytes + buf.byteLength > this.maxInFlightBodyBytes) {
            finish(null);
            req.resume();
            this.sendPlainJson(
              res,
              429,
              {
                ok: false,
                error: { code: "INTERNAL_ERROR", message: "Global bridge body budget exceeded" },
              },
              { ...corsHeaders, "Retry-After": "2" },
              () => {
                const socket = req.socket;
                if (socket && !socket.destroyed) {
                  const timer = setTimeout(() => {
                    if (!socket.destroyed) {
                      socket.destroy();
                    }
                  }, 100);
                  timer.unref?.();
                }
              },
            );
            return;
          }
          receivedBytes += buf.byteLength;
          reservedBytes += buf.byteLength;
          this.inFlightBodyBytes += buf.byteLength;
          chunks.push(buf);
        };

        const onEnd = () => {
          finish(Buffer.concat(chunks, receivedBytes));
        };

        const onError = () => {
          finish(null);
        };

        const onAborted = () => {
          finish(null);
        };

        req.on("data", onData);
        req.on("end", onEnd);
        req.on("error", onError);
        req.on("aborted", onAborted);
      });
    } finally {
      this.activeBodyReads = Math.max(0, this.activeBodyReads - 1);
      this.inFlightBodyBytes = Math.max(0, this.inFlightBodyBytes - reservedBytes);
    }
  }

  private rejectOversizedRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    maxBytes: number,
    corsHeaders: Record<string, string>,
  ): void {
    // Drain without buffering (O(1) memory) so the client reads the complete 413 response
    // before the socket is closed rather than hitting a Windows TCP RST (ECONNRESET).
    req.resume();
    this.sendPlainJson(
      res,
      413,
      {
        ok: false,
        error: {
          code: "FILE_TOO_LARGE",
          message: `Request body exceeds ${maxBytes} bytes limit`,
        },
      },
      corsHeaders,
      () => {
        const socket = req.socket;
        if (socket && !socket.destroyed) {
          const timer = setTimeout(() => {
            if (!socket.destroyed) {
              socket.destroy();
            }
          }, 100);
          timer.unref?.();
        }
      },
    );
  }

  private pruneAndCheckSessionCapacity(): boolean {
    const now = Date.now();
    for (const [id, sess] of this.sessions.entries()) {
      if (sess.expiresAtMs <= now) {
        this.sessions.delete(id);
      }
    }
    if (this.sessions.size < this.maxSessions) {
      return true;
    }

    let oldestUnauthenticated: BridgeSession | null = null;
    for (const sess of this.sessions.values()) {
      if (!sess.authenticated) {
        if (!oldestUnauthenticated || sess.createdAtMs < oldestUnauthenticated.createdAtMs) {
          oldestUnauthenticated = sess;
        }
      }
    }
    if (oldestUnauthenticated) {
      this.sessions.delete(oldestUnauthenticated.sessionId);
      return true;
    }

    return false;
  }

  private isSessionActive(session: BridgeSession, origin?: string): boolean {
    if (session.revoked || session.credentialsGeneration !== this.credentialsGeneration) {
      return false;
    }
    if (session.expiresAtMs <= Date.now()) {
      return false;
    }
    if (this.sessions.get(session.sessionId) !== session) {
      return false;
    }
    if (origin !== undefined && session.origin !== origin) {
      return false;
    }
    return true;
  }

  private getAuthenticatedSession(sessionId: string, origin: string): BridgeSession | null {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return null;
    }
    if (session.expiresAtMs <= Date.now()) {
      this.sessions.delete(sessionId);
      return null;
    }
    if (!this.isSessionActive(session, origin) || !session.authenticated) {
      return null;
    }
    return session;
  }

  private broadcastSseEvent(event: BridgeSseEvent): void {
    if (this.sseClients.size === 0) {
      return;
    }
    const validated = BridgeSseEventSchema.parse(event);
    const plaintext = JSON.stringify(validated);
    for (const client of [...this.sseClients]) {
      this.sendSseEventToClient(client, plaintext);
    }
  }

  private sendSseEventToClient(client: SseClientRecord, validatedJson: string): void {
    const { res } = client;
    if (
      !this.isSessionActive(client.session) ||
      res.destroyed ||
      res.writableEnded ||
      res.writableLength > this.sseBackpressureBytes
    ) {
      this.disconnectSseClient(client);
      return;
    }

    const encrypted = client.session.crypto.encrypt({
      direction: BRIDGE_DIRECTIONS.SSE,
      method: "GET",
      path: "/v1/events",
      plaintext: validatedJson,
    });
    const envelope = toEnvelope(encrypted);
    try {
      client.res.write(`data: ${JSON.stringify(envelope)}\n\n`);
    } catch {
      this.disconnectSseClient(client);
    }
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      this.sendPlainJson(res, 400, {
        ok: false,
        error: { code: "VALIDATION_ERROR", message: "Malformed request URL" },
      });
      return;
    }

    const pathname = url.pathname;
    const guard = await this.validateCorsAndClient(req, pathname);
    if (!guard.ok) {
      this.sendPlainJson(res, guard.statusCode, {
        ok: false,
        error: { code: guard.code, message: guard.message },
      });
      return;
    }
    const corsHeaders = guard.cors.headers;
    const origin = guard.cors.origin;

    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        ...corsHeaders,
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers":
          "Content-Type, Accept, X-Bower-Client, X-Bower-Session-Id, X-Bower-Seq, X-Idempotency-Key, X-Bower-Target-Vault",
        "Access-Control-Max-Age": "600",
      });
      res.end();
      return;
    }

    if (this.isUrlFallbackRequest(req, url)) {
      this.sendPlainJson(
        res,
        400,
        {
          ok: false,
          error: { code: "VALIDATION_ERROR", message: "url_fallback mode is unsupported" },
        },
        corsHeaders,
      );
      return;
    }

    if (req.method === "GET" && pathname === "/v1/health") {
      this.sendPlainJson(
        res,
        200,
        {
          ok: true,
          app: "bower",
          version: this.appVersion,
          protocolVersion: 1,
        },
        corsHeaders,
      );
      return;
    }

    if (!origin) {
      this.sendPlainJson(
        res,
        403,
        { ok: false, error: { code: "BRIDGE_AUTH_FAILED", message: "Origin header required" } },
        corsHeaders,
      );
      return;
    }

    if (req.method === "POST" && pathname === "/v1/auth/challenge") {
      await this.handleAuthChallenge(req, res, origin, corsHeaders);
      return;
    }

    if (
      req.method === "POST" &&
      (pathname === "/v1/pair/verify" || pathname === "/v1/session/open")
    ) {
      await this.handleAuthVerify(req, res, pathname, origin, corsHeaders);
      return;
    }

    if (req.method === "POST" && pathname === "/v1/clips") {
      await this.handlePostClip(req, res, origin, corsHeaders);
      return;
    }

    if (req.method === "GET" && pathname === "/v1/events") {
      this.handleSseEvents(req, res, url, origin, corsHeaders);
      return;
    }

    this.sendPlainJson(
      res,
      404,
      { ok: false, error: { code: "NOT_FOUND", message: `Unknown route: ${pathname}` } },
      corsHeaders,
    );
  }

  private async readJsonControlBody(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    corsHeaders: Record<string, string>,
  ): Promise<unknown | null> {
    const contentType = getHeaderSingle(req, "content-type");
    if (
      !contentType.present ||
      contentType.invalidMulti ||
      parseMediaType(contentType.value) !== "application/json"
    ) {
      this.sendPlainJson(
        res,
        400,
        {
          ok: false,
          error: { code: "VALIDATION_ERROR", message: "Content-Type: application/json required" },
        },
        corsHeaders,
      );
      return null;
    }

    const body = await this.readBodyWithAdmission(
      req,
      res,
      MAX_JSON_CONTROL_BODY_BYTES,
      corsHeaders,
    );
    if (!body) {
      return null;
    }
    try {
      return JSON.parse(body.toString("utf8")) as unknown;
    } catch {
      this.sendPlainJson(
        res,
        400,
        { ok: false, error: { code: "VALIDATION_ERROR", message: "Malformed JSON body" } },
        corsHeaders,
      );
      return null;
    }
  }

  private async handleAuthChallenge(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    origin: string,
    corsHeaders: Record<string, string>,
  ): Promise<void> {
    const challengeGeneration = this.credentialsGeneration;
    const creds = this.credentials ?? (await this.credentialsStore.loadOrCreate());
    this.credentials = creds;

    const rawBody = await this.readJsonControlBody(req, res, corsHeaders);
    if (rawBody === null) {
      return;
    }
    if (challengeGeneration !== this.credentialsGeneration) {
      this.sendPlainJson(
        res,
        401,
        { ok: false, error: { code: "BRIDGE_AUTH_FAILED", message: "Bridge credentials rotated" } },
        corsHeaders,
      );
      return;
    }

    const parsed = BridgeAuthChallengeRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      this.sendPlainJson(
        res,
        400,
        {
          ok: false,
          error: { code: "VALIDATION_ERROR", message: "Invalid auth challenge request" },
        },
        corsHeaders,
      );
      return;
    }

    if (parsed.data.serverId !== creds.serverId) {
      this.sendPlainJson(
        res,
        401,
        {
          ok: false,
          error: { code: "BRIDGE_AUTH_FAILED", message: "Bridge authentication failed" },
        },
        corsHeaders,
      );
      return;
    }

    if (!this.pruneAndCheckSessionCapacity()) {
      this.sendPlainJson(
        res,
        429,
        {
          ok: false,
          error: { code: "INTERNAL_ERROR", message: "Active bridge session limit reached" },
        },
        { ...corsHeaders, "Retry-After": "2" },
      );
      return;
    }

    const challenge = createBridgeChallenge({
      serverId: creds.serverId,
      bridgeSecret: creds.bridgeSecret,
      clientNonceHex: parsed.data.clientNonceHex,
    });
    const keys = deriveBridgeSessionKeys({
      bridgeSecret: creds.bridgeSecret,
      sessionId: challenge.sessionId,
      clientNonceHex: challenge.clientNonceHex,
      serverNonceHex: challenge.serverNonceHex,
    });

    const now = Date.now();
    this.sessions.set(challenge.sessionId, {
      sessionId: challenge.sessionId,
      origin,
      clientNonceHex: challenge.clientNonceHex,
      serverNonceHex: challenge.serverNonceHex,
      createdAtMs: now,
      expiresAtMs: now + this.sessionTtlMs,
      credentialsGeneration: challengeGeneration,
      crypto: new BridgeSessionCrypto(challenge.sessionId, keys),
      authenticated: false,
      revoked: false,
      lastSeenClientSeq: 0,
    });

    this.sendPlainJson(
      res,
      200,
      {
        serverId: challenge.serverId,
        sessionId: challenge.sessionId,
        serverNonceHex: challenge.serverNonceHex,
        serverProofHex: challenge.serverProofHex,
      },
      corsHeaders,
    );
  }

  private async handleAuthVerify(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    pathname: "/v1/pair/verify" | "/v1/session/open",
    origin: string,
    corsHeaders: Record<string, string>,
  ): Promise<void> {
    const creds = this.credentials ?? (await this.credentialsStore.loadOrCreate());
    this.credentials = creds;

    const rawBody = await this.readJsonControlBody(req, res, corsHeaders);
    if (rawBody === null) {
      return;
    }

    const parsed = BridgeAuthVerifyRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      this.sendPlainJson(
        res,
        400,
        {
          ok: false,
          error: { code: "VALIDATION_ERROR", message: "Invalid bridge auth verification payload" },
        },
        corsHeaders,
      );
      return;
    }

    const session = this.sessions.get(parsed.data.sessionId);
    if (!session || !this.isSessionActive(session, origin) || session.authenticated) {
      if (session && session.expiresAtMs <= Date.now()) {
        this.sessions.delete(session.sessionId);
      }
      this.sendPlainJson(
        res,
        401,
        {
          ok: false,
          error: { code: "BRIDGE_AUTH_FAILED", message: "Bridge session invalid or expired" },
        },
        corsHeaders,
      );
      return;
    }

    const expectedClientProof = computeBridgeClientProof({
      bridgeSecret: creds.bridgeSecret,
      sessionId: session.sessionId,
      serverId: creds.serverId,
      clientNonceHex: session.clientNonceHex,
      serverNonceHex: session.serverNonceHex,
    });

    try {
      verifyBridgeProof(expectedClientProof, parsed.data.clientProofHex, "client proof");
    } catch {
      this.sessions.delete(session.sessionId);
      this.sendPlainJson(
        res,
        401,
        {
          ok: false,
          error: { code: "BRIDGE_AUTH_FAILED", message: "Bridge client authentication failed" },
        },
        corsHeaders,
      );
      return;
    }

    if (!this.isSessionActive(session, origin)) {
      this.sendPlainJson(
        res,
        401,
        {
          ok: false,
          error: {
            code: "BRIDGE_AUTH_FAILED",
            message: "Bridge session revoked before verification commit",
          },
        },
        corsHeaders,
      );
      return;
    }

    session.authenticated = true;
    const nowIso = new Date().toISOString();

    let pairedAt = nowIso;
    if (pathname === "/v1/pair/verify") {
      await this.settingsStore.setPairedExtensionOrigin(origin, nowIso);
      if (!this.isSessionActive(session, origin)) {
        await this.settingsStore.setPairedExtensionOrigin(null).catch(() => undefined);
        this.sendPlainJson(
          res,
          401,
          {
            ok: false,
            error: {
              code: "BRIDGE_AUTH_FAILED",
              message: "Bridge session revoked during verification",
            },
          },
          corsHeaders,
        );
        return;
      }
      const vaultStatus = this.vaultManager.getStatus();
      if (vaultStatus.isOpen && this.onVaultEvent) {
        this.onVaultEvent({
          type: "extension:activity",
          vaultInstanceKey: vaultStatus.vaultInstanceKey,
          vaultEpoch: vaultStatus.vaultEpoch,
          ts: nowIso,
          kind: "paired",
        });
      }
    } else {
      const pairingInfo = await this.settingsStore.getPairingInfo();
      if (!this.isSessionActive(session, origin)) {
        this.sendPlainJson(
          res,
          401,
          {
            ok: false,
            error: {
              code: "BRIDGE_AUTH_FAILED",
              message: "Bridge session revoked during session open",
            },
          },
          corsHeaders,
        );
        return;
      }
      pairedAt = pairingInfo.pairedAt ?? nowIso;
    }

    const vaultStatus = this.vaultManager.getStatus();
    const vaultOpen = vaultStatus.isOpen;
    const responsePlaintext = {
      ok: true,
      vaultOpen,
      vaultInstanceKey: vaultOpen ? vaultStatus.vaultInstanceKey : null,
      vaultLabel: vaultOpen
        ? buildVaultLabel(vaultStatus.vaultDir, vaultStatus.manifest?.name)
        : null,
      pairedAt,
    };

    const encrypted = session.crypto.encrypt({
      direction: BRIDGE_DIRECTIONS.SERVER_TO_CLIENT,
      method: "POST",
      path: pathname,
      plaintext: JSON.stringify(responsePlaintext),
    });

    this.sendPlainJson(res, 200, toEnvelope(encrypted), corsHeaders);
  }

  private async handlePostClip(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    origin: string,
    corsHeaders: Record<string, string>,
  ): Promise<void> {
    const contentType = getHeaderSingle(req, "content-type");
    if (
      !contentType.present ||
      contentType.invalidMulti ||
      parseMediaType(contentType.value) !== "application/octet-stream"
    ) {
      this.sendPlainJson(
        res,
        400,
        {
          ok: false,
          error: {
            code: "VALIDATION_ERROR",
            message: "Content-Type: application/octet-stream required",
          },
        },
        corsHeaders,
      );
      return;
    }

    const sessionIdHeader = getHeaderSingle(req, "x-bower-session-id");
    const seqHeader = getHeaderSingle(req, "x-bower-seq");
    const idempotencyKeyHeader = getHeaderSingle(req, "x-idempotency-key");
    const targetVaultHeader = getHeaderSingle(req, "x-bower-target-vault");

    if (!sessionIdHeader.present || sessionIdHeader.invalidMulti) {
      this.sendPlainJson(
        res,
        401,
        {
          ok: false,
          error: { code: "BRIDGE_AUTH_FAILED", message: "Missing X-Bower-Session-Id" },
        },
        corsHeaders,
      );
      return;
    }

    const session = this.getAuthenticatedSession(sessionIdHeader.value, origin);
    if (!session) {
      this.sendPlainJson(
        res,
        401,
        {
          ok: false,
          error: { code: "BRIDGE_AUTH_FAILED", message: "Bridge session invalid or expired" },
        },
        corsHeaders,
      );
      return;
    }

    if (!seqHeader.present || seqHeader.invalidMulti || !/^[1-9]\d*$/.test(seqHeader.value)) {
      this.sendPlainJson(
        res,
        401,
        {
          ok: false,
          error: { code: "BRIDGE_AUTH_FAILED", message: "Invalid X-Bower-Seq header" },
        },
        corsHeaders,
      );
      return;
    }
    const seq = Number.parseInt(seqHeader.value, 10);
    if (!Number.isSafeInteger(seq) || seq <= session.lastSeenClientSeq) {
      this.sendPlainJson(
        res,
        401,
        {
          ok: false,
          error: { code: "BRIDGE_AUTH_FAILED", message: "Replayed or out-of-order X-Bower-Seq" },
        },
        corsHeaders,
      );
      return;
    }

    if (
      !idempotencyKeyHeader.present ||
      idempotencyKeyHeader.invalidMulti ||
      !SafeIdSchema.safeParse(idempotencyKeyHeader.value).success
    ) {
      this.sendPlainJson(
        res,
        400,
        {
          ok: false,
          error: { code: "VALIDATION_ERROR", message: "Invalid X-Idempotency-Key header" },
        },
        corsHeaders,
      );
      return;
    }

    if (
      !targetVaultHeader.present ||
      targetVaultHeader.invalidMulti ||
      !Sha256HexSchema.safeParse(targetVaultHeader.value).success
    ) {
      this.sendPlainJson(
        res,
        400,
        {
          ok: false,
          error: { code: "VALIDATION_ERROR", message: "Invalid X-Bower-Target-Vault header" },
        },
        corsHeaders,
      );
      return;
    }

    // Capture active Vault state before reading potentially large request bodies.
    const capturedStatus = this.vaultManager.getStatus();

    const body = await this.readBodyWithAdmission(req, res, BRIDGE_MAX_FRAME_BYTES, corsHeaders);
    if (!body) {
      return;
    }

    if (
      !this.isSessionActive(session, origin) ||
      !session.authenticated ||
      !Number.isSafeInteger(seq) ||
      seq <= session.lastSeenClientSeq
    ) {
      this.sendPlainJson(
        res,
        401,
        {
          ok: false,
          error: { code: "BRIDGE_AUTH_FAILED", message: "Bridge session revoked or expired" },
        },
        corsHeaders,
      );
      return;
    }

    if (body.byteLength < 12 + 16) {
      this.sendPlainJson(
        res,
        400,
        {
          ok: false,
          error: { code: "VALIDATION_ERROR", message: "Encrypted clip frame too short" },
        },
        corsHeaders,
      );
      return;
    }

    const iv = body.subarray(0, 12);
    const tag = body.subarray(body.byteLength - 16);
    const ciphertext = body.subarray(12, body.byteLength - 16);

    let decryptedFrame: Uint8Array;
    try {
      decryptedFrame = session.crypto.decrypt({
        direction: BRIDGE_DIRECTIONS.CLIENT_TO_SERVER,
        seq,
        iv: new Uint8Array(iv),
        ciphertext: new Uint8Array(ciphertext),
        tag: new Uint8Array(tag),
        method: "POST",
        path: "/v1/clips",
      });
    } catch {
      this.sendPlainJson(
        res,
        401,
        {
          ok: false,
          error: { code: "BRIDGE_AUTH_FAILED", message: "Clip frame authentication failed" },
        },
        corsHeaders,
      );
      return;
    }

    session.lastSeenClientSeq = seq;

    const sendEncryptedClipJson = (statusCode: number, payload: unknown): void => {
      const encrypted = session.crypto.encrypt({
        direction: BRIDGE_DIRECTIONS.SERVER_TO_CLIENT,
        method: "POST",
        path: "/v1/clips",
        plaintext: JSON.stringify(payload),
      });
      this.sendPlainJson(res, statusCode, toEnvelope(encrypted), corsHeaders);
    };

    let decodedClip: ReturnType<typeof decodeBridgeClipFrame>;
    try {
      decodedClip = decodeBridgeClipFrame(decryptedFrame);
    } catch (err) {
      const bowerErr = BowerError.fromUnknown(err, "VALIDATION_ERROR");
      sendEncryptedClipJson(bowerErr.code === "FILE_TOO_LARGE" ? 413 : 400, {
        ok: false,
        error: { code: bowerErr.code, message: bowerErr.message },
      });
      return;
    }

    if (decodedClip.meta.clientClipId !== idempotencyKeyHeader.value) {
      sendEncryptedClipJson(400, {
        ok: false,
        error: {
          code: "VALIDATION_ERROR",
          message: "X-Idempotency-Key does not match binary frame clientClipId",
        },
      });
      return;
    }

    if (decodedClip.meta.targetVaultInstanceKey !== targetVaultHeader.value) {
      this.sendPlainJson(
        res,
        403,
        {
          ok: false,
          error: {
            code: "BRIDGE_AUTH_FAILED",
            message:
              "Authenticated clip frame targetVaultInstanceKey does not match X-Bower-Target-Vault",
          },
        },
        corsHeaders,
      );
      return;
    }

    if (!this.isSessionActive(session, origin) || !session.authenticated) {
      this.sendPlainJson(
        res,
        401,
        {
          ok: false,
          error: { code: "BRIDGE_AUTH_FAILED", message: "Bridge session revoked before commit" },
        },
        corsHeaders,
      );
      return;
    }

    const currentStatus = this.vaultManager.getStatus();
    if (!capturedStatus.isOpen || !currentStatus.isOpen) {
      sendEncryptedClipJson(503, {
        ok: false,
        error: { code: "VAULT_NOT_OPEN", message: "No Vault is currently open" },
      });
      return;
    }

    if (
      capturedStatus.vaultInstanceKey !== decodedClip.meta.targetVaultInstanceKey ||
      currentStatus.vaultInstanceKey !== decodedClip.meta.targetVaultInstanceKey ||
      capturedStatus.vaultEpoch !== currentStatus.vaultEpoch
    ) {
      sendEncryptedClipJson(409, {
        ok: false,
        error: {
          code: "VAULT_TARGET_MISMATCH",
          message: "Target vault does not match active Vault",
          activeVaultInstanceKey: currentStatus.vaultInstanceKey,
          activeVaultLabel: buildVaultLabel(currentStatus.vaultDir, currentStatus.manifest?.name),
        },
      });
      return;
    }

    try {
      const result = await this.vaultManager.importExtensionClip({
        expectedSession: {
          vaultInstanceKey: currentStatus.vaultInstanceKey,
          vaultEpoch: currentStatus.vaultEpoch,
        },
        clientClipId: decodedClip.meta.clientClipId,
        bytes: decodedClip.rawBytes,
        expectedSha256: decodedClip.meta.contentSha256,
        fileName: decodedClip.meta.fileName,
        title: decodedClip.meta.title,
        notes: decodedClip.meta.notes,
        sourcePageUrl: decodedClip.meta.sourcePageUrl,
        sourceImageUrl: decodedClip.meta.sourceImageUrl,
        boardSlugs: decodedClip.meta.boardSlugs,
        tags: decodedClip.meta.tags,
        dimensions: decodedClip.meta.dimensions,
        assertBeforeCommit: () => {
          if (!this.isSessionActive(session, origin) || !session.authenticated) {
            throw new BowerError(
              "BRIDGE_AUTH_FAILED",
              "Bridge session revoked before Vault commit",
            );
          }
        },
      });

      const syncedAt = new Date().toISOString();
      this.lastClipAt = syncedAt;
      const isCreated = !result.idempotentHit && result.outcome === "created";
      this.broadcastSseEvent({
        type: "clip:synced",
        vaultOpen: true,
        syncedCountDelta: isCreated ? 1 : 0,
        ts: syncedAt,
      });
      if (this.onVaultEvent && !result.idempotentHit) {
        this.onVaultEvent({
          type: "extension:activity",
          vaultInstanceKey: currentStatus.vaultInstanceKey,
          vaultEpoch: currentStatus.vaultEpoch,
          ts: syncedAt,
          kind: isCreated ? "clip:created" : "clip:deduped",
          inspirationId: result.inspirationId,
          clientClipId: result.receipt.clientClipId,
        });
      }

      sendEncryptedClipJson(isCreated ? 201 : 200, {
        ok: true,
        targetVaultInstanceKey: result.targetVaultInstanceKey,
        clientClipId: result.receipt.clientClipId,
        contentSha256: result.contentSha256,
        outcome: result.outcome,
        idempotentHit: result.idempotentHit,
        alreadyExists: result.idempotentHit || result.alreadyExists,
        inspirationId: result.inspirationId,
      });
    } catch (err) {
      const bowerErr = BowerError.fromUnknown(err, "INTERNAL_ERROR");
      if (bowerErr.code === "BRIDGE_AUTH_FAILED") {
        this.sendPlainJson(
          res,
          401,
          {
            ok: false,
            error: { code: "BRIDGE_AUTH_FAILED", message: bowerErr.message },
          },
          corsHeaders,
        );
        return;
      }
      const statusAfterErr = this.vaultManager.getStatus();
      if (bowerErr.code === "VAULT_TARGET_MISMATCH") {
        sendEncryptedClipJson(409, {
          ok: false,
          error: {
            code: "VAULT_TARGET_MISMATCH",
            message: bowerErr.message,
            activeVaultInstanceKey: statusAfterErr.isOpen ? statusAfterErr.vaultInstanceKey : null,
            activeVaultLabel: statusAfterErr.isOpen
              ? buildVaultLabel(statusAfterErr.vaultDir, statusAfterErr.manifest?.name)
              : null,
          },
        });
        return;
      }

      let httpStatus = 500;
      switch (bowerErr.code) {
        case "VAULT_NOT_OPEN":
        case "VAULT_RECOVERY_REQUIRED":
          httpStatus = 503;
          break;
        case "IDEMPOTENCY_KEY_CONFLICT":
        case "VAULT_CONFLICT_DETECTED":
          httpStatus = 409;
          break;
        case "FILE_TOO_LARGE":
          httpStatus = 413;
          break;
        case "VALIDATION_ERROR":
        case "UNSUPPORTED_IMAGE_FORMAT":
        case "INVALID_ID":
        case "INVALID_SHA256":
          httpStatus = 400;
          break;
      }

      sendEncryptedClipJson(httpStatus, {
        ok: false,
        error: { code: bowerErr.code, message: bowerErr.message },
      });
    }
  }

  private handleSseEvents(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    origin: string,
    corsHeaders: Record<string, string>,
  ): void {
    if (url.search !== "") {
      this.sendPlainJson(
        res,
        400,
        {
          ok: false,
          error: { code: "VALIDATION_ERROR", message: "Query parameters are forbidden on SSE" },
        },
        corsHeaders,
      );
      return;
    }

    const sessionIdHeader = getHeaderSingle(req, "x-bower-session-id");
    if (!sessionIdHeader.present || sessionIdHeader.invalidMulti) {
      this.sendPlainJson(
        res,
        401,
        {
          ok: false,
          error: { code: "BRIDGE_AUTH_FAILED", message: "Missing X-Bower-Session-Id" },
        },
        corsHeaders,
      );
      return;
    }

    const session = this.getAuthenticatedSession(sessionIdHeader.value, origin);
    if (!session) {
      this.sendPlainJson(
        res,
        401,
        {
          ok: false,
          error: { code: "BRIDGE_AUTH_FAILED", message: "Bridge session invalid or expired" },
        },
        corsHeaders,
      );
      return;
    }

    if (this.sseClients.size >= this.maxSseClients) {
      this.sendPlainJson(
        res,
        429,
        { ok: false, error: { code: "INTERNAL_ERROR", message: "SSE connection cap reached" } },
        { ...corsHeaders, "Retry-After": "2" },
      );
      return;
    }

    res.writeHead(200, {
      ...corsHeaders,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders?.();

    const clientId = ++this.sseClientSeq;
    let clientRecord!: SseClientRecord;

    const heartbeatTimer = setInterval(() => {
      if (
        !this.isSessionActive(clientRecord.session) ||
        res.destroyed ||
        res.writableEnded ||
        res.writableLength > this.sseBackpressureBytes
      ) {
        this.disconnectSseClient(clientRecord);
        return;
      }
      try {
        res.write(": keepalive\n\n");
      } catch {
        this.disconnectSseClient(clientRecord);
      }
    }, this.heartbeatIntervalMs);
    heartbeatTimer.unref?.();

    clientRecord = {
      id: clientId,
      session,
      req,
      res,
      heartbeatTimer,
    };
    this.sseClients.add(clientRecord);

    const cleanup = () => {
      this.disconnectSseClient(clientRecord);
      this.releaseSseOnlySession(session);
    };
    req.on("close", cleanup);
    req.on("error", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);

    const initialEvent = BridgeSseEventSchema.parse({
      type: "bridge:status",
      vaultOpen: this.vaultManager.getStatus().isOpen,
      ts: new Date().toISOString(),
    });
    this.sendSseEventToClient(clientRecord, JSON.stringify(initialEvent));
  }
}
