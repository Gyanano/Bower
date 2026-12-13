"use strict";

const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, session, shell } = require("electron");
const { spawn, spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const isWindows = process.platform === "win32";
const isMac = process.platform === "darwin";

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
  process.exit(0);
}

const MAX_LOG_SIZE_BYTES = 5 * 1024 * 1024;
const MAX_ROTATED_LOG_FILES = 3;
const CRASH_LOG_TAIL_LINES = 60;

let mainWindow = null;
let tray = null;
let isQuitting = false;
let activeDataDir = null;
let activeWebPort = 3000;
let activeApiPort = 8000;
const managedProcesses = [];

function parseLaunchFlags(argv) {
  const args = argv || [];
  return {
    preview: args.includes("--preview"),
    dev: args.includes("--dev"),
  };
}

function getRepoRoot() {
  return path.resolve(__dirname, "..", "..");
}

function resolveDataDir() {
  if (process.env.BOWER_DATA_DIR) {
    return path.resolve(process.env.BOWER_DATA_DIR);
  }
  if (app.isPackaged) {
    if (isWindows && process.env.LOCALAPPDATA) {
      return path.join(process.env.LOCALAPPDATA, "Bower", "data");
    }
    return path.join(app.getPath("userData"), "data");
  }
  return path.join(getRepoRoot(), "data");
}

function resolveExtensionSourceDir() {
  if (process.env.BOWER_EXTENSION_SOURCE_DIR) {
    return path.resolve(process.env.BOWER_EXTENSION_SOURCE_DIR);
  }
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "browser-extension");
  }
  return path.join(getRepoRoot(), "browser-extension");
}

function resolveIconPath() {
  const candidates = app.isPackaged
    ? [
        path.join(process.resourcesPath, "BowerLogo.ico"),
        path.join(process.resourcesPath, "BowerLogo.png"),
      ]
    : [
        path.join(getRepoRoot(), "packaging", "BowerLogo.ico"),
        path.join(getRepoRoot(), "BowerLogo.png"),
      ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function resolveStandaloneServerJs(webBaseDir) {
  const candidates = [
    path.join(webBaseDir, "standalone", "apps", "web", "server.js"),
    path.join(webBaseDir, "standalone", "server.js"),
    path.join(webBaseDir, "apps", "web", "server.js"),
    path.join(webBaseDir, "server.js"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function ensureLogsDir(dataDir) {
  const logsDir = path.join(dataDir, "logs");
  fs.mkdirSync(logsDir, { recursive: true });
  return logsDir;
}

function ensureCrashesDir(dataDir) {
  const crashesDir = path.join(dataDir, "crashes");
  fs.mkdirSync(crashesDir, { recursive: true });
  return crashesDir;
}

function rotateLogFileIfNeeded(logPath, maxBytes = MAX_LOG_SIZE_BYTES) {
  try {
    if (!fs.existsSync(logPath)) return;
    const stats = fs.statSync(logPath);
    if (!stats.isFile() || stats.size < maxBytes) return;

    for (let idx = MAX_ROTATED_LOG_FILES; idx >= 1; idx -= 1) {
      const target = `${logPath}.${idx}`;
      const source = idx === 1 ? logPath : `${logPath}.${idx - 1}`;
      if (!fs.existsSync(source)) continue;
      if (idx === MAX_ROTATED_LOG_FILES && fs.existsSync(target)) {
        fs.rmSync(target, { force: true });
      }
      fs.renameSync(source, target);
    }
  } catch {
    // Never let log rotation interrupt desktop runtime or crash capture.
  }
}

function redactSensitiveText(text) {
  if (typeof text !== "string" || !text) return "";
  return text
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, "$1[REDACTED]")
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{12,})\b/g, "[REDACTED]")
    .replace(/((?:api[_-]?key|jwt[_-]?secret|password)\s*[=:]\s*)([^\s,;]+)/gi, "$1[REDACTED]");
}

function appendDesktopLog(logsDir, level, message) {
  try {
    const logPath = path.join(logsDir, "desktop-main.log");
    rotateLogFileIfNeeded(logPath);
    const safeMessage = redactSensitiveText(String(message));
    const line = `[${new Date().toISOString()}] [${level}] ${safeMessage}\n`;
    fs.appendFileSync(logPath, line, "utf8");
  } catch {
    // Ignore log failures.
  }
}

function httpGetStatus(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        if (body.length < 4096) body += chunk;
      });
      res.on("end", () => {
        resolve({ ok: (res.statusCode ?? 500) < 500, statusCode: res.statusCode ?? 0, body });
      });
    });

    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, statusCode: 0, body: "" });
    });

    req.on("error", () => {
      resolve({ ok: false, statusCode: 0, body: "" });
    });
  });
}

function isTcpPortFree(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port, host);
  });
}

function allocateEphemeralPort(host = "127.0.0.1") {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.once("listening", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
    server.listen(0, host);
  });
}

async function selectPort(preferredPort) {
  if (await isTcpPortFree(preferredPort)) {
    return preferredPort;
  }
  return allocateEphemeralPort();
}

function readLogTail(logPath, lines = 25) {
  try {
    if (!fs.existsSync(logPath)) return "";
    const stats = fs.statSync(logPath);
    const maxReadBytes = 256 * 1024;
    let raw = "";
    if (stats.size > maxReadBytes) {
      const fd = fs.openSync(logPath, "r");
      try {
        const buffer = Buffer.allocUnsafe(maxReadBytes);
        fs.readSync(fd, buffer, 0, maxReadBytes, stats.size - maxReadBytes);
        raw = buffer.toString("utf8");
      } finally {
        fs.closeSync(fd);
      }
    } else {
      raw = fs.readFileSync(logPath, "utf8");
    }
    return redactSensitiveText(raw.split(/\r?\n/).slice(-lines).join("\n").trim());
  } catch {
    return "";
  }
}

function readNamedLogTail(logsDir, primaryName, fallbackName = null, lines = CRASH_LOG_TAIL_LINES) {
  const primaryPath = path.join(logsDir, primaryName);
  if (fs.existsSync(primaryPath)) {
    return readLogTail(primaryPath, lines);
  }
  if (fallbackName) {
    const fallbackPath = path.join(logsDir, fallbackName);
    if (fs.existsSync(fallbackPath)) {
      return readLogTail(fallbackPath, lines);
    }
  }
  return "";
}

function writeDesktopCrashSnapshot(dataDir, reason, details = {}) {
  try {
    const resolvedDataDir = dataDir || activeDataDir || resolveDataDir();
    const logsDir = ensureLogsDir(resolvedDataDir);
    const crashesDir = ensureCrashesDir(resolvedDataDir);
    const now = new Date();
    const stamp = now
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d+Z$/, "")
      .replace("T", "-");
    const shortId = crypto.randomBytes(3).toString("hex");
    const crashId = `crash-desktop-${stamp}-${shortId}`;
    const fileName = `${crashId}.json`;
    const filePath = path.join(crashesDir, fileName);

    const errObj = details.error instanceof Error ? details.error : null;
    const message = redactSensitiveText(
      String(details.message || errObj?.message || reason || "Unexpected desktop failure"),
    );
    const stackTrace = details.stack || errObj?.stack ? redactSensitiveText(String(details.stack || errObj.stack)) : null;

    const snapshot = {
      crash_id: crashId,
      file_name: fileName,
      source: "desktop",
      severity: details.severity || "fatal",
      reason,
      exception_type: String(details.exceptionType || errObj?.name || reason || "DesktopError"),
      message,
      stack_trace: stackTrace,
      exit_code: details.exitCode ?? null,
      signal: details.signal ?? null,
      created_at: now.toISOString(),
      app: {
        name: app.getName(),
        version: app.getVersion(),
        packaged: app.isPackaged,
        electron: process.versions.electron,
        node: process.versions.node,
        chrome: process.versions.chrome,
      },
      os: {
        platform: process.platform,
        release: os.release(),
        arch: process.arch,
        totalmem_mb: Math.round(os.totalmem() / (1024 * 1024)),
        freemem_mb: Math.round(os.freemem() / (1024 * 1024)),
      },
      ports: {
        api: activeApiPort,
        web: activeWebPort,
      },
      details: details.extra ?? null,
      log_tails: {
        "desktop-main.log": readNamedLogTail(logsDir, "desktop-main.log", null, CRASH_LOG_TAIL_LINES),
        "bower-server.log": readNamedLogTail(logsDir, "bower-server.log", "server.log", CRASH_LOG_TAIL_LINES),
        "nextjs-web.log": readNamedLogTail(logsDir, "nextjs-web.log", "web.log", CRASH_LOG_TAIL_LINES),
      },
    };

    fs.writeFileSync(filePath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
    appendDesktopLog(logsDir, "ERROR", `Crash snapshot saved (${reason}): ${fileName}`);
    return { crashId, fileName, filePath };
  } catch {
    return null;
  }
}

function spawnManagedProcess(name, command, args, options, logsDir, dataDir = null) {
  const logPath = path.join(logsDir, `${name}.log`);
  rotateLogFileIfNeeded(logPath);
  const outFd = fs.openSync(logPath, "a");
  const errFd = fs.openSync(logPath, "a");

  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    shell: options.shell ?? false,
    windowsHide: true,
    stdio: ["ignore", outFd, errFd],
  });

  fs.closeSync(outFd);
  fs.closeSync(errFd);

  let earlyFailure = null;
  child.once("error", (err) => {
    earlyFailure = err.message;
    if (!isQuitting) {
      writeDesktopCrashSnapshot(dataDir || activeDataDir || resolveDataDir(), "child-process-error", {
        exceptionType: err?.name || "ChildProcessError",
        message: `${name} failed to spawn: ${err.message}`,
        error: err,
        extra: { process_name: name, log_path: logPath },
      });
    }
  });
  child.once("exit", (code, signal) => {
    earlyFailure = `exited (${signal ? `signal ${signal}` : `code ${code ?? 1}`})`;
    if (!isQuitting && code !== 0) {
      writeDesktopCrashSnapshot(dataDir || activeDataDir || resolveDataDir(), "child-process-exit", {
        exceptionType: "UnexpectedChildProcessExit",
        message: `${name} exited unexpectedly (${signal ? `signal ${signal}` : `code ${code}`})`,
        exitCode: code,
        signal,
        extra: { process_name: name, log_path: logPath },
      });
    }
  });

  managedProcesses.push({ name, child });
  appendDesktopLog(logsDir, "INFO", `Started ${name} (pid=${child.pid ?? "unknown"})`);

  return {
    child,
    logPath,
    getEarlyFailure: () => earlyFailure,
  };
}

async function waitUntilHealthy(name, checkFn, tracker, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (tracker) {
      const failure = tracker.getEarlyFailure();
      if (failure) {
        const tail = readLogTail(tracker.logPath);
        throw new Error(`${name} ${failure}${tail ? `\n${tail}` : ""}`);
      }
    }
    if (await checkFn()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  const tail = tracker ? readLogTail(tracker.logPath) : "";
  throw new Error(`Timed out waiting for ${name} to start.${tail ? `\n${tail}` : ""}`);
}

function resolveUvBinary() {
  const home = process.env.USERPROFILE || process.env.HOME || "";
  const localAppData = process.env.LOCALAPPDATA || "";
  const candidates = isWindows
    ? [
        home ? path.join(home, ".local", "bin", "uv.exe") : "",
        home ? path.join(home, ".cargo", "bin", "uv.exe") : "",
        localAppData ? path.join(localAppData, "uv", "bin", "uv.exe") : "",
      ]
    : [
        home ? path.join(home, ".local", "bin", "uv") : "",
        home ? path.join(home, ".cargo", "bin", "uv") : "",
        "/opt/homebrew/bin/uv",
        "/usr/local/bin/uv",
      ];

  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return isWindows ? "uv.exe" : "uv";
}

async function startBackend(dataDir, extSourceDir, logsDir) {
  // Reuse healthy existing Bower backend on default port 8000 in dev mode.
  if (!app.isPackaged) {
    const existing = await httpGetStatus("http://127.0.0.1:8000/health", 1000);
    if (existing.ok && existing.statusCode === 200 && existing.body.includes('"ok"')) {
      activeApiPort = 8000;
      appendDesktopLog(logsDir, "INFO", "Reusing existing Bower backend at http://127.0.0.1:8000");
      return;
    }
  }

  activeApiPort = await selectPort(8000);
  const env = {
    ...process.env,
    BOWER_HOST: "127.0.0.1",
    BOWER_PORT: String(activeApiPort),
    BOWER_DATA_DIR: dataDir,
    BOWER_EXTENSION_SOURCE_DIR: extSourceDir,
  };

  let tracker;
  if (app.isPackaged) {
    const serverExeName = isWindows ? "bower-server.exe" : "bower-server";
    const serverExe = path.join(process.resourcesPath, "server", serverExeName);
    if (!fs.existsSync(serverExe)) {
      throw new Error(`Bundled backend executable missing: ${serverExe}`);
    }
    tracker = spawnManagedProcess(
      "bower-server",
      serverExe,
      ["--host", "127.0.0.1", "--port", String(activeApiPort)],
      { cwd: path.dirname(serverExe), env },
      logsDir,
      dataDir,
    );
  } else {
    const repoRoot = getRepoRoot();
    const serverDir = path.join(repoRoot, "apps", "server");
    const venvPython = isWindows
      ? path.join(serverDir, ".venv", "Scripts", "python.exe")
      : path.join(serverDir, ".venv", "bin", "python");

    if (fs.existsSync(venvPython)) {
      tracker = spawnManagedProcess(
        "bower-server",
        venvPython,
        ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(activeApiPort)],
        { cwd: serverDir, env },
        logsDir,
        dataDir,
      );
    } else {
      tracker = spawnManagedProcess(
        "bower-server",
        resolveUvBinary(),
        [
          "run",
          "--directory",
          "apps/server",
          "uvicorn",
          "app.main:app",
          "--host",
          "127.0.0.1",
          "--port",
          String(activeApiPort),
        ],
        { cwd: repoRoot, env },
        logsDir,
        dataDir,
      );
    }
  }

  await waitUntilHealthy(
    "Bower backend",
    async () => {
      const res = await httpGetStatus(`http://127.0.0.1:${activeApiPort}/health`, 1200);
      return res.ok && res.statusCode === 200;
    },
    tracker,
    45000,
  );
}

async function startFrontend(flags, logsDir) {
  if (!app.isPackaged) {
    const existing = await httpGetStatus("http://127.0.0.1:3000/inspirations", 1000);
    if (existing.ok) {
      activeWebPort = 3000;
      appendDesktopLog(logsDir, "INFO", "Reusing existing frontend at http://127.0.0.1:3000");
      return;
    }
  }

  activeWebPort = await selectPort(3000);
  const apiBaseUrl = `http://127.0.0.1:${activeApiPort}/api/v1`;
  const baseEnv = {
    ...process.env,
    PORT: String(activeWebPort),
    HOSTNAME: "127.0.0.1",
    NEXT_PUBLIC_API_BASE_URL: apiBaseUrl,
  };

  let tracker;
  if (app.isPackaged) {
    const webBaseDir = path.join(process.resourcesPath, "web");
    const serverJs = resolveStandaloneServerJs(webBaseDir);
    if (!serverJs) {
      throw new Error(`Bundled Next.js standalone server.js missing under ${webBaseDir}`);
    }
    tracker = spawnManagedProcess(
      "nextjs-web",
      process.execPath,
      [serverJs],
      {
        cwd: path.dirname(serverJs),
        env: { ...baseEnv, ELECTRON_RUN_AS_NODE: "1", NODE_ENV: "production" },
      },
      logsDir,
    );
  } else {
    const repoRoot = getRepoRoot();
    const webDir = path.join(repoRoot, "apps", "web");
    const standaloneJs = resolveStandaloneServerJs(path.join(webDir, ".next", "standalone"));
    const nextBin = path.join(webDir, "node_modules", "next", "dist", "bin", "next");

    if (!flags.dev && standaloneJs) {
      tracker = spawnManagedProcess(
        "nextjs-web",
        process.execPath,
        [standaloneJs],
        {
          cwd: path.dirname(standaloneJs),
          env: { ...baseEnv, ELECTRON_RUN_AS_NODE: "1", NODE_ENV: "production" },
        },
        logsDir,
      );
    } else if (!flags.dev && fs.existsSync(path.join(webDir, ".next", "BUILD_ID")) && fs.existsSync(nextBin)) {
      tracker = spawnManagedProcess(
        "nextjs-web",
        process.execPath,
        [nextBin, "start", "-H", "127.0.0.1", "-p", String(activeWebPort)],
        {
          cwd: webDir,
          env: { ...baseEnv, ELECTRON_RUN_AS_NODE: "1", NODE_ENV: "production" },
        },
        logsDir,
      );
    } else if (fs.existsSync(nextBin)) {
      tracker = spawnManagedProcess(
        "nextjs-web",
        process.execPath,
        [nextBin, "dev", "-H", "127.0.0.1", "-p", String(activeWebPort)],
        {
          cwd: webDir,
          env: { ...baseEnv, ELECTRON_RUN_AS_NODE: "1" },
        },
        logsDir,
      );
    } else {
      const npmCmd = isWindows ? "npm.cmd" : "npm";
      tracker = spawnManagedProcess(
        "nextjs-web",
        npmCmd,
        ["--prefix", "apps/web", "run", "dev", "--", "-H", "127.0.0.1", "-p", String(activeWebPort)],
        { cwd: repoRoot, env: baseEnv, shell: isWindows },
        logsDir,
      );
    }
  }

  await waitUntilHealthy(
    "Bower frontend",
    async () => {
      const res = await httpGetStatus(`http://127.0.0.1:${activeWebPort}/inspirations`, 1200);
      if (res.ok) return true;
      const rootRes = await httpGetStatus(`http://127.0.0.1:${activeWebPort}/`, 1200);
      return rootRes.ok;
    },
    tracker,
    45000,
  );
}

async function seedDemoIfEmpty(logsDir) {
  try {
    const apiOrigin = `http://127.0.0.1:${activeApiPort}`;
    const listRes = await fetch(`${apiOrigin}/api/v1/inspirations?status=active&limit=1`, {
      signal: AbortSignal.timeout(3000),
    });
    if (listRes.ok) {
      const payload = await listRes.json();
      const total = payload?.meta?.total;
      const items = payload?.data;
      if ((typeof total === "number" && total > 0) || (Array.isArray(items) && items.length > 0)) {
        return;
      }
    }

    const seedRes = await fetch(`${apiOrigin}/api/v1/system/seed-demo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force: false }),
      signal: AbortSignal.timeout(10000),
    });
    if (seedRes.ok) {
      appendDesktopLog(logsDir, "INFO", "Seeded curated demo inspirations");
    }
  } catch (err) {
    appendDesktopLog(logsDir, "WARN", `Skipped demo seed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function buildLoadingHtml() {
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  :root { color-scheme: light dark; }
  body {
    margin: 0;
    height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei UI", sans-serif;
    background: #F5F5F7;
    color: #1D1D1F;
    user-select: none;
  }
  @media (prefers-color-scheme: dark) {
    body { background: #0A0A0C; color: #F5F5F7; }
    .card { background: rgba(28, 28, 32, 0.85) !important; border-color: rgba(255,255,255,0.12) !important; }
    .sub { color: #98989D !important; }
  }
  .card {
    padding: 36px 44px;
    border-radius: 24px;
    background: rgba(255,255,255,0.9);
    border: 1px solid rgba(0,0,0,0.08);
    box-shadow: 0 24px 60px rgba(0,0,0,0.12);
    text-align: center;
    min-width: 280px;
  }
  .spinner {
    width: 34px;
    height: 34px;
    margin: 0 auto 18px;
    border-radius: 999px;
    border: 3px solid rgba(0, 113, 227, 0.18);
    border-top-color: #0071E3;
    animation: spin 0.8s linear infinite;
  }
  h1 { margin: 0 0 6px; font-size: 18px; font-weight: 600; letter-spacing: -0.01em; }
  .sub { margin: 0; font-size: 13px; color: #6E6E73; }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
</head>
<body>
  <div class="card">
    <div class="spinner"></div>
    <h1>Bower 灵感档案库</h1>
    <p class="sub">正在启动本地 AI 服务与设计工作台...</p>
  </div>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function buildErrorHtml(message, logsDir) {
  const safeMsg = message.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const safeLogs = logsDir.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  body {
    margin: 0;
    height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei UI", sans-serif;
    background: #F5F5F7;
    color: #1D1D1F;
    padding: 24px;
    box-sizing: border-box;
  }
  .card {
    max-width: 640px;
    width: 100%;
    padding: 28px 32px;
    border-radius: 20px;
    background: #FFFFFF;
    border: 1px solid rgba(0,0,0,0.08);
    box-shadow: 0 20px 48px rgba(0,0,0,0.1);
  }
  h1 { margin: 0 0 10px; font-size: 18px; color: #D70015; }
  pre {
    background: #F5F5F7;
    padding: 12px 14px;
    border-radius: 12px;
    font-size: 12px;
    white-space: pre-wrap;
    word-break: break-word;
    max-height: 220px;
    overflow: auto;
  }
  p { font-size: 13px; color: #6E6E73; margin-bottom: 0; }
</style>
</head>
<body>
  <div class="card">
    <h1>Bower 启动失败</h1>
    <pre>${safeMsg}</pre>
    <p>日志目录: ${safeLogs}</p>
  </div>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function installFallbackPortRedirectIfNeeded() {
  if (activeApiPort === 8000) return;

  session.defaultSession.webRequest.onBeforeRequest(
    {
      urls: [
        "http://127.0.0.1:8000/*",
        "http://localhost:8000/*",
        "ws://127.0.0.1:8000/*",
        "ws://localhost:8000/*",
      ],
    },
    (details, callback) => {
      const redirected = details.url
        .replace("http://127.0.0.1:8000", `http://127.0.0.1:${activeApiPort}`)
        .replace("http://localhost:8000", `http://127.0.0.1:${activeApiPort}`)
        .replace("ws://127.0.0.1:8000", `ws://127.0.0.1:${activeApiPort}`)
        .replace("ws://localhost:8000", `ws://127.0.0.1:${activeApiPort}`);
      callback({ redirectURL: redirected });
    },
  );
}

function stopManagedProcesses() {
  while (managedProcesses.length > 0) {
    const entry = managedProcesses.pop();
    const child = entry?.child;
    if (!child || !child.pid || child.killed) continue;

    try {
      if (isWindows) {
        spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
          windowsHide: true,
        });
      } else {
        child.kill("SIGTERM");
      }
    } catch {
      // Ignore already exited processes.
    }
  }
}

function navigateWindow(routePath) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  mainWindow.loadURL(`http://127.0.0.1:${activeWebPort}${routePath}`);
}

function createTray(iconPath, dataDir) {
  if (!iconPath) return;
  const img = nativeImage.createFromPath(iconPath);
  if (img.isEmpty()) return;

  tray = new Tray(img);
  tray.setToolTip("Bower — 本地设计灵感档案库");

  const contextMenu = Menu.buildFromTemplate([
    {
      label: "Open Bower",
      click: () => navigateWindow("/inspirations"),
    },
    { type: "separator" },
    {
      label: "Open Data Folder",
      click: () => {
        fs.mkdirSync(dataDir, { recursive: true });
        void shell.openPath(dataDir);
      },
    },
    {
      label: "Open Logs & Diagnostics Folder",
      click: () => {
        const logsDir = ensureLogsDir(dataDir);
        void shell.openPath(logsDir);
      },
    },
    {
      label: "Open Crash Reports Folder",
      click: () => {
        const crashesDir = ensureCrashesDir(dataDir);
        void shell.openPath(crashesDir);
      },
    },
    { type: "separator" },
    {
      label: "Quit Bower",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on("click", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
}

function createMainWindow(iconPath) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: "Bower",
    icon: iconPath,
    backgroundColor: "#F5F5F7",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.setMenuBarVisibility(false);

  mainWindow.once("ready-to-show", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(`http://127.0.0.1:${activeWebPort}`) || url.startsWith(`http://localhost:${activeWebPort}`)) {
      return { action: "allow" };
    }
    if (url.startsWith("http://") || url.startsWith("https://")) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  void mainWindow.loadURL(buildLoadingHtml());
}

ipcMain.handle("bower:open-external", async (_event, url) => {
  if (typeof url === "string" && (url.startsWith("https://") || url.startsWith("http://"))) {
    await shell.openExternal(url);
    return true;
  }
  return false;
});

app.on("second-instance", (_event, argv) => {
  const flags = parseLaunchFlags(argv);
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    if (flags.preview) {
      void mainWindow.loadURL(`http://127.0.0.1:${activeWebPort}/preview`);
    }
  }
});

process.on("uncaughtException", (err) => {
  writeDesktopCrashSnapshot(activeDataDir || resolveDataDir(), "uncaughtException", {
    exceptionType: err?.name || "UncaughtException",
    message: err?.message || String(err),
    error: err,
  });
});

process.on("unhandledRejection", (reason) => {
  const err = reason instanceof Error ? reason : null;
  writeDesktopCrashSnapshot(activeDataDir || resolveDataDir(), "unhandledRejection", {
    severity: "error",
    exceptionType: err?.name || "UnhandledRejection",
    message: err?.message || String(reason),
    error: err,
  });
});

app.on("render-process-gone", (_event, webContents, details) => {
  writeDesktopCrashSnapshot(activeDataDir || resolveDataDir(), "render-process-gone", {
    exceptionType: "RenderProcessGone",
    message: `Renderer process gone (reason=${details?.reason || "unknown"}, exitCode=${details?.exitCode ?? "unknown"})`,
    exitCode: details?.exitCode ?? null,
    extra: {
      reason: details?.reason ?? null,
      url: webContents && !webContents.isDestroyed() ? webContents.getURL() : "",
    },
  });
});

app.on("child-process-gone", (_event, details) => {
  if (isQuitting) return;
  writeDesktopCrashSnapshot(activeDataDir || resolveDataDir(), "child-process-gone", {
    exceptionType: "ChildProcessGone",
    message: `Child process gone (type=${details?.type || "unknown"}, reason=${details?.reason || "unknown"}, exitCode=${details?.exitCode ?? "unknown"})`,
    exitCode: details?.exitCode ?? null,
    extra: details ?? null,
  });
});

app.on("before-quit", () => {
  isQuitting = true;
  stopManagedProcesses();
});

app.on("window-all-closed", () => {
  const shouldQuit = !isMac || isQuitting;
  if (shouldQuit) {
    isQuitting = true;
    stopManagedProcesses();
    app.quit();
  }
});

app.whenReady().then(async () => {
  const flags = parseLaunchFlags(process.argv.slice(1));
  const dataDir = resolveDataDir();
  activeDataDir = dataDir;
  const extSourceDir = resolveExtensionSourceDir();
  const logsDir = ensureLogsDir(dataDir);
  ensureCrashesDir(dataDir);
  const iconPath = resolveIconPath();

  if (isWindows) {
    app.setAppUserModelId("app.bower.desktop");
  }

  createMainWindow(iconPath);
  createTray(iconPath, dataDir);

  try {
    await startBackend(dataDir, extSourceDir, logsDir);
    installFallbackPortRedirectIfNeeded();
    await startFrontend(flags, logsDir);
    await seedDemoIfEmpty(logsDir);

    const route = flags.preview ? "/preview" : "/inspirations";
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(`http://127.0.0.1:${activeWebPort}${route}`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.stack || err.message : String(err);
    appendDesktopLog(logsDir, "ERROR", message);
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(buildErrorHtml(message, logsDir));
      mainWindow.show();
    }
  }
});
