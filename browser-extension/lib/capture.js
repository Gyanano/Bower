import {
  BRIDGE_MAX_CLIP_BYTES,
  BridgeError,
  base64ToBytes,
  concatBytes,
  detectImageFormat,
  sanitizePublicHttpUrl,
  validateClipImageUrl,
} from "./protocol.js";

const DEFAULT_FETCH_TIMEOUT_MS = 12_000;
const MAIN_WORLD_CHUNK_BYTES = 2 * 1024 * 1024;
const CAPTURE_FAILURE_MESSAGE =
  "该网站限制直接提取原图，请右键复制图片后在 Bower 内 Ctrl+V 粘贴";

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function invokeExecuteScript(chromeApi, injection) {
  const fn = chromeApi?.scripting?.executeScript;
  if (typeof fn !== "function") {
    return Promise.reject(new BridgeError("CAPTURE_FAILED", CAPTURE_FAILURE_MESSAGE));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const cb = (results) => {
      if (settled) {
        return;
      }
      settled = true;
      if (chromeApi?.runtime?.lastError) {
        reject(new Error(chromeApi.runtime.lastError.message));
        return;
      }
      resolve(results);
    };
    try {
      const maybePromise = fn.call(chromeApi.scripting, injection, cb);
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(
          (val) => {
            if (!settled) {
              settled = true;
              resolve(val);
            }
          },
          (err) => {
            if (!settled) {
              settled = true;
              reject(err);
            }
          },
        );
      }
    } catch (err) {
      if (!settled) {
        settled = true;
        reject(err);
      }
    }
  });
}

function withTimeout(promise, timeoutMs, message) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = globalThis.setTimeout(() => {
      reject(new BridgeError("CAPTURE_FAILED", message));
    }, timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer !== null) {
      globalThis.clearTimeout(timer);
    }
  });
}

function estimateBase64DecodedBytes(base64) {
  const cleanLength = base64.replace(/\s+/g, "").length;
  return Math.ceil((cleanLength * 3) / 4);
}

function assertBase64BinaryWithinLimit(base64, maxBytes, message) {
  if (estimateBase64DecodedBytes(base64) > maxBytes + 4) {
    throw new BridgeError("FILE_TOO_LARGE", message);
  }
}

function invokeDnr(chromeApi, method, arg) {
  const dnr = chromeApi?.declarativeNetRequest;
  const fn = dnr?.[method];
  if (typeof fn !== "function") {
    return Promise.resolve(method === "getSessionRules" ? [] : undefined);
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const cb = (result) => {
      if (settled) {
        return;
      }
      settled = true;
      if (chromeApi?.runtime?.lastError) {
        reject(new Error(chromeApi.runtime.lastError.message));
        return;
      }
      resolve(result);
    };
    try {
      const maybePromise = arg === undefined ? fn.call(dnr, cb) : fn.call(dnr, arg, cb);
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(
          (val) => {
            if (!settled) {
              settled = true;
              resolve(val);
            }
          },
          (err) => {
            if (!settled) {
              settled = true;
              reject(err);
            }
          },
        );
      }
    } catch (err) {
      if (!settled) {
        settled = true;
        reject(err);
      }
    }
  });
}

function pageInitReadSource(mode, targetUrl, maxBytes, chunkBytes, timeoutMs) {
  const bytesToBase64 = (bytes) => {
    const step = 0x8000;
    const parts = [];
    for (let i = 0; i < bytes.byteLength; i += step) {
      const slice = bytes.subarray(i, i + step);
      let str = "";
      for (let j = 0; j < slice.byteLength; j += 1) {
        str += String.fromCharCode(slice[j]);
      }
      parts.push(str);
    }
    return btoa(parts.join(""));
  };

  const run = async () => {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      const init =
        mode === "blob"
          ? { method: "GET", signal: controller.signal }
          : {
              method: "GET",
              credentials: "include",
              redirect: "error",
              cache: "no-store",
              signal: controller.signal,
            };
      const resp = await fetch(targetUrl, init);

      if (resp.redirected || (resp.status >= 300 && resp.status < 400)) {
        return { ok: false, code: "REDIRECT_BLOCKED", error: `Redirect blocked (${resp.status})` };
      }
      if (!resp.ok) {
        return { ok: false, code: "HTTP_ERROR", error: `HTTP ${resp.status}` };
      }

      const contentLengthHeader = resp.headers?.get?.("content-length");
      if (contentLengthHeader) {
        const declared = Number.parseInt(contentLengthHeader, 10);
        if (Number.isFinite(declared) && declared > maxBytes) {
          return { ok: false, code: "FILE_TOO_LARGE", error: "Image exceeds 25 MiB limit" };
        }
      }

      let bytes;
      if (resp.body && typeof resp.body.getReader === "function") {
        const reader = resp.body.getReader();
        const chunks = [];
        let total = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) {
              break;
            }
            const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
            total += chunk.byteLength;
            if (total > maxBytes) {
              await reader.cancel().catch(() => undefined);
              return { ok: false, code: "FILE_TOO_LARGE", error: "Image exceeds 25 MiB limit" };
            }
            chunks.push(chunk);
          }
        } finally {
          reader.releaseLock?.();
        }
        bytes = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
      } else {
        const buf = await resp.arrayBuffer();
        bytes = new Uint8Array(buf);
      }

      if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
        return {
          ok: false,
          code: bytes.byteLength > maxBytes ? "FILE_TOO_LARGE" : "EMPTY_PAYLOAD",
          error: "Image size out of range",
        };
      }

      if (bytes.byteLength <= chunkBytes) {
        return {
          ok: true,
          chunkCount: 1,
          totalBytes: bytes.byteLength,
          base64: bytesToBase64(bytes),
        };
      }

      const xferMap = (globalThis.__bowerBlobXfer ||= new Map());
      const now = Date.now();
      for (const [id, entry] of xferMap.entries()) {
        if (entry.expiresAt <= now) {
          xferMap.delete(id);
        }
      }
      const transferId = `${now}_${Math.random().toString(16).slice(2)}`;
      xferMap.set(transferId, { bytes, expiresAt: now + 30_000 });
      const chunkCount = Math.ceil(bytes.byteLength / chunkBytes);
      const firstSlice = bytes.subarray(0, chunkBytes);
      return {
        ok: true,
        transferId,
        chunkCount,
        chunkBytes,
        totalBytes: bytes.byteLength,
        firstChunkBase64: bytesToBase64(firstSlice),
      };
    } catch (err) {
      if (timedOut) {
        return { ok: false, code: "TIMEOUT", error: "Image fetch timed out" };
      }
      const msg = err instanceof Error ? err.message : String(err);
      const causeMsg = err?.cause instanceof Error ? err.cause.message : String(err?.cause ?? "");
      const combinedMsg = `${msg} ${causeMsg}`.trim();
      return {
        ok: false,
        code: /redirect/i.test(combinedMsg) ? "REDIRECT_BLOCKED" : "FETCH_FAILED",
        error: msg,
      };
    } finally {
      clearTimeout(timer);
    }
  };

  return run();
}

function pageReadChunk(transferId, chunkIndex, chunkBytes) {
  const xferMap = globalThis.__bowerBlobXfer;
  const entry = xferMap?.get(transferId);
  if (!entry) {
    return { ok: false, error: "Transfer expired" };
  }
  const start = chunkIndex * chunkBytes;
  const end = Math.min(entry.bytes.byteLength, start + chunkBytes);
  const slice = entry.bytes.subarray(start, end);
  const step = 0x8000;
  const parts = [];
  for (let i = 0; i < slice.byteLength; i += step) {
    const sub = slice.subarray(i, i + step);
    let str = "";
    for (let j = 0; j < sub.byteLength; j += 1) {
      str += String.fromCharCode(sub[j]);
    }
    parts.push(str);
  }
  return { ok: true, base64: btoa(parts.join("")) };
}

function pageCleanupTransfer(transferId) {
  globalThis.__bowerBlobXfer?.delete(transferId);
  return true;
}

/**
 * Validates that an in-page clip request originated from a trusted extension content script
 * on an HTTP(S) page, bound to an explicit user click on a real `<img>` element.
 */
export function validateContentSender(sender, message, runtimeId) {
  if (!sender || typeof sender !== "object") {
    throw new BridgeError("FORBIDDEN_SENDER", "Missing MessageSender");
  }
  if (runtimeId && sender.id !== runtimeId) {
    throw new BridgeError("FORBIDDEN_SENDER", "Sender extension ID mismatch");
  }
  const tabId = sender.tab?.id;
  const frameId = sender.frameId;
  if (!Number.isInteger(tabId) || tabId < 0 || !Number.isInteger(frameId) || frameId < 0) {
    throw new BridgeError("FORBIDDEN_SENDER", "Sender must originate from a valid tab and frame");
  }
  if (typeof sender.url !== "string") {
    throw new BridgeError("FORBIDDEN_SENDER", "Sender URL is required");
  }
  let parsedSender;
  try {
    parsedSender = new URL(sender.url);
  } catch {
    throw new BridgeError("FORBIDDEN_SENDER", "Malformed sender URL");
  }
  if (
    (parsedSender.protocol !== "http:" && parsedSender.protocol !== "https:") ||
    parsedSender.username ||
    parsedSender.password
  ) {
    throw new BridgeError("FORBIDDEN_SENDER", `Blocked sender protocol: ${parsedSender.protocol}`);
  }

  if (!message || typeof message !== "object") {
    throw new BridgeError("VALIDATION_ERROR", "Malformed clip message");
  }
  if (
    message.userAction !== true ||
    message.trigger !== "overlay-button" ||
    message.imgBound !== true
  ) {
    throw new BridgeError("FORBIDDEN_ACTION", "Clip must be bound to an explicit user image click");
  }

  const validatedUrl = validateClipImageUrl(message.imageUrl);
  return {
    tabId,
    frameId,
    senderUrl: parsedSender.toString(),
    validatedUrl,
  };
}

export function parseDataImageUrl(dataUrl, maxBytes = BRIDGE_MAX_CLIP_BYTES) {
  if (typeof dataUrl !== "string") {
    throw new BridgeError("UNSUPPORTED_IMAGE_FORMAT", "Data URL must be a string");
  }
  const trimmed = dataUrl.trim();
  if (!trimmed.toLowerCase().startsWith("data:")) {
    throw new BridgeError("UNSUPPORTED_IMAGE_FORMAT", "Malformed data URL");
  }
  const commaIdx = trimmed.indexOf(",");
  if (commaIdx === -1) {
    throw new BridgeError("UNSUPPORTED_IMAGE_FORMAT", "Malformed data URL");
  }
  const header = trimmed.slice(5, commaIdx);
  const payload = trimmed.slice(commaIdx + 1);
  const headerParts = header
    .split(";")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  const isBase64 = headerParts.length > 0 && headerParts[headerParts.length - 1] === "base64";

  if (isBase64) {
    const cleanPayload = payload.replace(/\s+/g, "");
    const estimatedBytes = Math.ceil((cleanPayload.length * 3) / 4);
    if (estimatedBytes > maxBytes + 4) {
      throw new BridgeError("FILE_TOO_LARGE", `Data URL exceeds ${maxBytes} bytes limit`);
    }
    const bytes = base64ToBytes(cleanPayload);
    if (bytes.byteLength > maxBytes) {
      throw new BridgeError("FILE_TOO_LARGE", `Data URL exceeds ${maxBytes} bytes limit`);
    }
    const format = detectImageFormat(bytes);
    return { bytes, mimeType: format.mimeType, ext: format.ext };
  }

  let decoded;
  try {
    decoded = decodeURIComponent(payload);
  } catch {
    throw new BridgeError("UNSUPPORTED_IMAGE_FORMAT", "Malformed encoded data URL");
  }
  if (decoded.length > maxBytes) {
    throw new BridgeError("FILE_TOO_LARGE", `Data URL exceeds ${maxBytes} bytes limit`);
  }
  const bytes = new Uint8Array(decoded.length);
  for (let i = 0; i < decoded.length; i += 1) {
    bytes[i] = decoded.charCodeAt(i) & 0xff;
  }
  const format = detectImageFormat(bytes);
  return { bytes, mimeType: format.mimeType, ext: format.ext };
}

async function readResponseBytesBounded(response, maxBytes) {
  const contentLengthHeader = response.headers?.get?.("content-length");
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new BridgeError("FILE_TOO_LARGE", `Image exceeds ${maxBytes} bytes limit`);
    }
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        total += chunk.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new BridgeError("FILE_TOO_LARGE", `Image exceeds ${maxBytes} bytes limit`);
        }
        chunks.push(chunk);
      }
    } finally {
      reader.releaseLock?.();
    }
    return concatBytes(...chunks);
  }

  const buf = await response.arrayBuffer();
  const bytes = new Uint8Array(buf);
  if (bytes.byteLength > maxBytes) {
    throw new BridgeError("FILE_TOO_LARGE", `Image exceeds ${maxBytes} bytes limit`);
  }
  return bytes;
}

function filenameFromImageUrl(urlString, ext) {
  try {
    const url = new URL(urlString);
    const last = url.pathname.split("/").filter(Boolean).pop();
    if (last && /^[a-zA-Z0-9._-]{1,180}$/.test(last)) {
      return last;
    }
  } catch {
    // ignore URL parse errors
  }
  return `clip.${ext}`;
}

/**
 * 3-level safe image capture waterfall:
 * L1 (`data:`) -> L2 (`blob:` MAIN world chunked) -> L3a (page credentialed fetch) -> L3b (per-URL serialized DNR Referer).
 */
export class CaptureEngine {
  constructor(options = {}) {
    this.chromeApi = options.chromeApi ?? globalThis.chrome;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.maxClipBytes = options.maxClipBytes ?? BRIDGE_MAX_CLIP_BYTES;
    this.chunkBytes = options.chunkBytes ?? MAIN_WORLD_CHUNK_BYTES;
    this.fetchTimeoutMs = options.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
    this.inFlightClips = new Set();
    this.urlQueues = new Map();
    this.nextRuleId = options.initialRuleId ?? 10_001;
    this.dnrReadyPromise = null;
  }

  init() {
    if (!this.dnrReadyPromise) {
      const promise = this.cleanupStaleSessionRules();
      this.dnrReadyPromise = promise;
      promise.catch(() => {
        if (this.dnrReadyPromise === promise) {
          this.dnrReadyPromise = null;
        }
      });
    }
    return this.dnrReadyPromise;
  }

  async ensureDnrReady() {
    await this.init();
  }

  async cleanupStaleSessionRules() {
    const existing = await invokeDnr(this.chromeApi, "getSessionRules");
    const ids = Array.isArray(existing)
      ? existing.map((rule) => rule?.id).filter((id) => Number.isInteger(id))
      : [];
    if (ids.length > 0) {
      await invokeDnr(this.chromeApi, "updateSessionRules", { removeRuleIds: ids });
    }
    return ids.length;
  }

  enqueueUrlSerial(targetUrl, fn) {
    const prev = this.urlQueues.get(targetUrl) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    const cleanupTail = tail.finally(() => {
      if (this.urlQueues.get(targetUrl) === cleanupTail) {
        this.urlQueues.delete(targetUrl);
      }
    });
    this.urlQueues.set(targetUrl, cleanupTail);
    return run;
  }

  async readViaMainWorld({ tabId, frameId, mode, imageUrl }) {
    const scriptTimeoutMs = this.fetchTimeoutMs + 500;
    const initResults = await withTimeout(
      invokeExecuteScript(this.chromeApi, {
        target: { tabId, frameIds: [frameId] },
        world: "MAIN",
        func: pageInitReadSource,
        args: [mode, imageUrl, this.maxClipBytes, this.chunkBytes, this.fetchTimeoutMs],
      }),
      scriptTimeoutMs,
      "Main-world image read timed out",
    );
    const first = Array.isArray(initResults) ? initResults[0]?.result : null;
    if (!first || typeof first !== "object") {
      throw new BridgeError("CAPTURE_FAILED", "No result from main world image reader");
    }
    if (!first.ok) {
      throw new BridgeError(
        first.code || "CAPTURE_FAILED",
        first.error || "Page image fetch failed",
      );
    }

    if (typeof first.base64 === "string") {
      assertBase64BinaryWithinLimit(
        first.base64,
        this.maxClipBytes,
        "Image exceeds 25 MiB limit",
      );
      const bytes = base64ToBytes(first.base64);
      if (bytes.byteLength > this.maxClipBytes) {
        throw new BridgeError("FILE_TOO_LARGE", "Image exceeds 25 MiB limit");
      }
      return bytes;
    }

    const transferId = first.transferId;
    const chunkCount = first.chunkCount;
    const chunkBytes = first.chunkBytes ?? this.chunkBytes;
    if (!transferId || !Number.isInteger(chunkCount) || chunkCount < 1) {
      throw new BridgeError("CAPTURE_FAILED", "Malformed chunked image transfer metadata");
    }

    try {
      if (typeof first.firstChunkBase64 !== "string") {
        throw new BridgeError("CAPTURE_FAILED", "Malformed chunked image transfer metadata");
      }
      assertBase64BinaryWithinLimit(
        first.firstChunkBase64,
        this.maxClipBytes,
        "Image exceeds 25 MiB limit",
      );
      const chunks = [base64ToBytes(first.firstChunkBase64)];
      let total = chunks[0].byteLength;
      if (total > this.maxClipBytes) {
        throw new BridgeError("FILE_TOO_LARGE", "Image exceeds 25 MiB limit");
      }
      for (let idx = 1; idx < chunkCount; idx += 1) {
        const res = await withTimeout(
          invokeExecuteScript(this.chromeApi, {
            target: { tabId, frameIds: [frameId] },
            world: "MAIN",
            func: pageReadChunk,
            args: [transferId, idx, chunkBytes],
          }),
          scriptTimeoutMs,
          "Main-world chunk read timed out",
        );
        const chunkPayload = Array.isArray(res) ? res[0]?.result : null;
        if (!chunkPayload?.ok || typeof chunkPayload.base64 !== "string") {
          throw new BridgeError("CAPTURE_FAILED", chunkPayload?.error || "Chunk read failed");
        }
        assertBase64BinaryWithinLimit(
          chunkPayload.base64,
          Math.max(0, this.maxClipBytes - total),
          "Reassembled image exceeds 25 MiB limit",
        );
        const slice = base64ToBytes(chunkPayload.base64);
        total += slice.byteLength;
        if (total > this.maxClipBytes) {
          throw new BridgeError("FILE_TOO_LARGE", "Reassembled image exceeds 25 MiB limit");
        }
        chunks.push(slice);
      }
      return concatBytes(...chunks);
    } finally {
      await withTimeout(
        invokeExecuteScript(this.chromeApi, {
          target: { tabId, frameIds: [frameId] },
          world: "MAIN",
          func: pageCleanupTransfer,
          args: [transferId],
        }),
        Math.min(2000, scriptTimeoutMs),
        "Main-world transfer cleanup timed out",
      ).catch(() => undefined);
    }
  }

  async fetchViaDnrReferer({ imageUrl, pageUrl }) {
    await this.ensureDnrReady();
    return this.enqueueUrlSerial(imageUrl, async () => {
      const ruleId = this.nextRuleId++;
      let originReferer;
      const safePageUrl = sanitizePublicHttpUrl(pageUrl, { rejectPrivate: false });
      if (safePageUrl) {
        originReferer = `${new URL(safePageUrl).origin}/`;
      } else {
        originReferer = `${new URL(imageUrl).origin}/`;
      }

      const condition = {
        regexFilter: `^${escapeRegExp(imageUrl)}$`,
        isUrlFilterCaseSensitive: true,
        resourceTypes: ["xmlhttprequest", "other"],
      };
      const runtimeId = this.chromeApi?.runtime?.id;
      if (typeof runtimeId === "string" && runtimeId.length > 0) {
        condition.initiatorDomains = [runtimeId];
      }

      await invokeDnr(this.chromeApi, "updateSessionRules", {
        addRules: [
          {
            id: ruleId,
            priority: 1,
            action: {
              type: "modifyHeaders",
              requestHeaders: [
                {
                  header: "referer",
                  operation: "set",
                  value: originReferer,
                },
              ],
            },
            condition,
          },
        ],
      });

      const controller = new AbortController();
      const timeoutId = globalThis.setTimeout(() => controller.abort(), this.fetchTimeoutMs);
      try {
        let response;
        try {
          response = await this.fetchImpl(imageUrl, {
            method: "GET",
            credentials: "omit",
            redirect: "error",
            cache: "no-store",
            signal: controller.signal,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const causeMsg = err?.cause instanceof Error ? err.cause.message : String(err?.cause ?? "");
          const combinedMsg = `${msg} ${causeMsg}`.trim();
          if (/redirect/i.test(combinedMsg) || err?.cause?.code === "UND_ERR_REDIRECT") {
            throw new BridgeError("REDIRECT_BLOCKED", `Image redirect blocked: ${combinedMsg}`);
          }
          throw new BridgeError("CAPTURE_FAILED", msg);
        }

        if (response.redirected || (response.status >= 300 && response.status < 400)) {
          throw new BridgeError(
            "REDIRECT_BLOCKED",
            `Image redirect refused (${response.status})`,
          );
        }
        if (!response.ok) {
          throw new BridgeError("CAPTURE_FAILED", `Image download failed (${response.status})`);
        }

        return await readResponseBytesBounded(response, this.maxClipBytes);
      } finally {
        globalThis.clearTimeout(timeoutId);
        await invokeDnr(this.chromeApi, "updateSessionRules", {
          removeRuleIds: [ruleId],
        }).catch(() => undefined);
      }
    });
  }

  async captureImage({ tabId, frameId = 0, imageUrl, pageUrl }) {
    const validated = validateClipImageUrl(imageUrl);
    const cleanPageUrl = sanitizePublicHttpUrl(pageUrl, { rejectPrivate: false });
    const inFlightKey = `${tabId ?? "none"}:${frameId}:${validated.url}`;
    if (this.inFlightClips.has(inFlightKey)) {
      throw new BridgeError("CAPTURE_IN_FLIGHT", "该图片正在采集，请勿重复点击");
    }

    this.inFlightClips.add(inFlightKey);
    try {
      // L1: data: URL parsed and verified directly inside SW
      if (validated.protocol === "data:") {
        const parsed = parseDataImageUrl(validated.url, this.maxClipBytes);
        return {
          bytes: parsed.bytes,
          mimeType: parsed.mimeType,
          ext: parsed.ext,
          fileName: `clip.${parsed.ext}`,
          sourceImageUrl: undefined,
          sourcePageUrl: cleanPageUrl,
        };
      }

      // L2: blob: URL extracted via MAIN world chunked transfer, re-verified in SW
      if (validated.protocol === "blob:") {
        if (!Number.isInteger(tabId) || tabId < 0) {
          throw new BridgeError("FORBIDDEN_SENDER", "Valid tabId is required for blob capture");
        }
        const bytes = await this.readViaMainWorld({
          tabId,
          frameId,
          mode: "blob",
          imageUrl: validated.url,
        });
        const format = detectImageFormat(bytes);
        return {
          bytes,
          mimeType: format.mimeType,
          ext: format.ext,
          fileName: `clip.${format.ext}`,
          sourceImageUrl: undefined,
          sourcePageUrl: cleanPageUrl,
        };
      }

      // L3a: page same-origin / credentialed fallback inside target frame
      let bytes = null;
      let l3aRedirectBlocked = false;
      if (Number.isInteger(tabId) && tabId >= 0) {
        try {
          bytes = await this.readViaMainWorld({
            tabId,
            frameId,
            mode: "http",
            imageUrl: validated.url,
          });
          detectImageFormat(bytes);
        } catch (err) {
          if (err instanceof BridgeError && err.code === "REDIRECT_BLOCKED") {
            l3aRedirectBlocked = true;
          } else {
            bytes = null;
          }
        }
      }

      if (l3aRedirectBlocked) {
        throw new BridgeError("CAPTURE_FAILED", CAPTURE_FAILURE_MESSAGE);
      }

      // L3b: per-URL serialized exact DNR Referer fallback in SW
      if (!bytes) {
        bytes = await this.fetchViaDnrReferer({
          imageUrl: validated.url,
          pageUrl: cleanPageUrl,
        });
      }

      if (bytes.byteLength > this.maxClipBytes) {
        throw new BridgeError("FILE_TOO_LARGE", `Image exceeds ${this.maxClipBytes} bytes limit`);
      }
      const format = detectImageFormat(bytes);
      return {
        bytes,
        mimeType: format.mimeType,
        ext: format.ext,
        fileName: filenameFromImageUrl(validated.url, format.ext),
        sourceImageUrl: validated.url,
        sourcePageUrl: cleanPageUrl,
      };
    } catch (err) {
      if (err instanceof BridgeError && err.code === "CAPTURE_IN_FLIGHT") {
        throw err;
      }
      if (err instanceof BridgeError && err.code === "EXTERNAL_URL_BLOCKED") {
        throw err;
      }
      throw new BridgeError("CAPTURE_FAILED", CAPTURE_FAILURE_MESSAGE, {
        details: { cause: err instanceof Error ? err.message : String(err) },
      });
    } finally {
      this.inFlightClips.delete(inFlightKey);
    }
  }
}

export { CAPTURE_FAILURE_MESSAGE };
