#!/usr/bin/env node
/**
 * Bower 2.0 Windows/Cross-Platform Desktop Orchestrator
 *
 * Usage:
 *   node scripts/bower-desktop.mjs             # Launch Electron desktop app (falls back to Edge/Chrome --app if Electron is not installed)
 *   node scripts/bower-desktop.mjs --web       # Force browser --app window instead of Electron
 *   node scripts/bower-desktop.mjs --preview   # Launch directly into /preview showcase
 *   node scripts/bower-desktop.mjs --dev       # Use `next dev` instead of `next start`
 *   node scripts/bower-desktop.mjs --no-browser# Ensure servers are running without opening Electron/browser
 *   node scripts/bower-desktop.mjs --stop      # Stop background servers started in --web mode
 *   node scripts/bower-desktop.mjs --status    # Print server & runtime lockfile status
 */

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, "..");

const BACKEND_HOST = "127.0.0.1";
const BACKEND_PORT = 8000;
const FRONTEND_HOST = "127.0.0.1";
const FRONTEND_PORT = 3000;

const BACKEND_ORIGIN = `http://${BACKEND_HOST}:${BACKEND_PORT}`;
const FRONTEND_ORIGIN = `http://${FRONTEND_HOST}:${FRONTEND_PORT}`;
const BACKEND_HEALTH_URL = `${BACKEND_ORIGIN}/health`;

const dataDir = path.join(projectRoot, "data");
const logsDir = path.join(dataDir, "logs");
const runtimeFile = path.join(dataDir, "desktop-runtime.json");
const launcherLogFile = path.join(logsDir, "desktop-launcher.log");
const serverLogFile = path.join(logsDir, "server.log");
const webLogFile = path.join(logsDir, "web.log");
const webBuildLogFile = path.join(logsDir, "web-build.log");

const isWindows = process.platform === "win32";
const isMac = process.platform === "darwin";

function parseArgs(argv) {
  const flags = {
    stop: false,
    status: false,
    preview: false,
    dev: false,
    web: false,
    noBrowser: false,
    help: false,
    browser: null,
  };

  for (const arg of argv) {
    if (arg === "--stop") flags.stop = true;
    else if (arg === "--status") flags.status = true;
    else if (arg === "--preview") flags.preview = true;
    else if (arg === "--dev") flags.dev = true;
    else if (arg === "--web") flags.web = true;
    else if (arg === "--no-browser") flags.noBrowser = true;
    else if (arg === "--help" || arg === "-h") flags.help = true;
    else if (arg.startsWith("--browser=")) flags.browser = arg.slice("--browser=".length).toLowerCase();
  }

  return flags;
}

function ensureDirectories() {
  fs.mkdirSync(logsDir, { recursive: true });
}

function logMessage(level, message) {
  ensureDirectories();
  const timestamp = new Date().toISOString();
  const line = `[${timestamp}] [${level}] ${message}`;
  try {
    fs.appendFileSync(launcherLogFile, `${line}\n`, "utf8");
  } catch {
    // Ignore file write errors so stdout still works.
  }
  if (level === "ERROR") {
    process.stderr.write(`${line}\n`);
  } else {
    process.stdout.write(`${line}\n`);
  }
}

function buildAugmentedEnv() {
  const env = { ...process.env };
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const delimiter = isWindows ? ";" : ":";
  const existingEntries = (env[pathKey] ?? "").split(delimiter).filter(Boolean);
  const extraEntries = [path.dirname(process.execPath)];

  if (isWindows) {
    const userProfile = env.USERPROFILE ?? "";
    const localAppData = env.LOCALAPPDATA ?? "";
    if (userProfile) {
      extraEntries.push(
        path.join(userProfile, ".local", "bin"),
        path.join(userProfile, ".cargo", "bin"),
      );
    }
    if (localAppData) {
      extraEntries.push(
        path.join(localAppData, "uv", "bin"),
        path.join(localAppData, "Programs", "nodejs"),
      );
    }
  } else {
    const home = env.HOME ?? "";
    if (home) {
      extraEntries.push(path.join(home, ".local", "bin"), path.join(home, ".cargo", "bin"));
    }
  }

  const merged = [...new Set([...extraEntries, ...existingEntries])];
  env[pathKey] = merged.join(delimiter);

  if (!env.NEXT_PUBLIC_API_BASE_URL) {
    env.NEXT_PUBLIC_API_BASE_URL = `${BACKEND_ORIGIN}/api/v1`;
  }
  env.BOWER_DESKTOP_MODE = "1";
  return env;
}

function resolveExecutable(names, candidatePaths = []) {
  for (const candidate of candidatePaths) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }

  const locator = isWindows ? "where.exe" : "which";
  for (const name of names) {
    const res = spawnSync(locator, [name], {
      env: buildAugmentedEnv(),
      encoding: "utf8",
      windowsHide: true,
    });
    if (res.status === 0 && res.stdout) {
      const firstMatch = res.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line && fs.existsSync(line));
      if (firstMatch) {
        return firstMatch;
      }
    }
  }

  return null;
}

function resolveUvExecutable() {
  const userProfile = process.env.USERPROFILE ?? process.env.HOME ?? "";
  const localAppData = process.env.LOCALAPPDATA ?? "";
  const candidates = isWindows
    ? [
        userProfile ? path.join(userProfile, ".local", "bin", "uv.exe") : "",
        userProfile ? path.join(userProfile, ".cargo", "bin", "uv.exe") : "",
        localAppData ? path.join(localAppData, "uv", "bin", "uv.exe") : "",
      ]
    : [
        userProfile ? path.join(userProfile, ".local", "bin", "uv") : "",
        userProfile ? path.join(userProfile, ".cargo", "bin", "uv") : "",
        "/opt/homebrew/bin/uv",
        "/usr/local/bin/uv",
      ];

  return resolveExecutable([isWindows ? "uv.exe" : "uv"], candidates);
}

function httpProbe(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      res.resume();
      resolve({ ok: (res.statusCode ?? 500) < 500, statusCode: res.statusCode ?? 0 });
    });

    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, statusCode: 0 });
    });

    req.on("error", () => {
      resolve({ ok: false, statusCode: 0 });
    });
  });
}

async function isBackendReady() {
  const res = await httpProbe(BACKEND_HEALTH_URL, 1500);
  return res.ok && res.statusCode === 200;
}

async function isFrontendReady() {
  const res = await httpProbe(`${FRONTEND_ORIGIN}/inspirations`, 1500);
  if (res.ok) return true;
  const fallback = await httpProbe(`${FRONTEND_ORIGIN}/`, 1500);
  return fallback.ok;
}

function runBlockingStep(description, command, args, options = {}) {
  logMessage("INFO", description);
  const env = options.env ?? buildAugmentedEnv();
  const res = spawnSync(command, args, {
    cwd: options.cwd ?? projectRoot,
    env,
    shell: options.shell ?? false,
    windowsHide: true,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });

  if (options.logFile) {
    try {
      const output = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim();
      if (output) {
        fs.writeFileSync(options.logFile, `${output}\n`, "utf8");
      }
    } catch {
      // Non-fatal log write failure.
    }
  }

  if (res.error) {
    throw new Error(`${description} failed: ${res.error.message}`);
  }
  if (res.status !== 0) {
    const tail = `${res.stderr ?? ""}\n${res.stdout ?? ""}`.trim().slice(-1000);
    throw new Error(`${description} exited with code ${res.status}${tail ? `: ${tail}` : ""}`);
  }
}

function spawnBackgroundProcess(name, command, args, logPath, options = {}) {
  ensureDirectories();
  const outFd = fs.openSync(logPath, "a");
  const errFd = fs.openSync(logPath, "a");

  const child = spawn(command, args, {
    cwd: options.cwd ?? projectRoot,
    env: options.env ?? buildAugmentedEnv(),
    detached: true,
    shell: options.shell ?? false,
    windowsHide: true,
    stdio: ["ignore", outFd, errFd],
  });

  fs.closeSync(outFd);
  fs.closeSync(errFd);

  let earlyExit = null;
  child.once("error", (error) => {
    earlyExit = error.message;
  });
  child.once("exit", (code, signal) => {
    earlyExit = `exited prematurely (${signal ? `signal ${signal}` : `code ${code ?? 1}`})`;
  });

  child.unref();
  logMessage("INFO", `Spawned ${name} (pid=${child.pid ?? "unknown"}) -> ${logPath}`);

  return {
    pid: child.pid ?? null,
    getEarlyError: () => earlyExit,
    detach: () => child.removeAllListeners(),
  };
}

function readLogTail(filePath, lines = 25) {
  try {
    if (!fs.existsSync(filePath)) return "";
    const content = fs.readFileSync(filePath, "utf8");
    return content.split(/\r?\n/).slice(-lines).join("\n").trim();
  } catch {
    return "";
  }
}

async function waitForReady(name, checkFn, tracker, logPath, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      if (tracker) {
        const err = tracker.getEarlyError();
        if (err) {
          const tail = readLogTail(logPath);
          throw new Error(`${name} ${err}${tail ? `\n${tail}` : ""}`);
        }
      }
      if (await checkFn()) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }

    const tail = readLogTail(logPath);
    throw new Error(`Timed out waiting for ${name} to become ready${tail ? `\n${tail}` : ""}`);
  } finally {
    tracker?.detach?.();
  }
}

function isPidAlive(pid) {
  if (!pid || typeof pid !== "number") return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function terminatePidTree(pid) {
  if (!pid || typeof pid !== "number") return false;
  if (isWindows) {
    const res = spawnSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
      windowsHide: true,
      encoding: "utf8",
    });
    return res.status === 0;
  }

  try {
    process.kill(-pid, "SIGTERM");
    return true;
  } catch {
    try {
      process.kill(pid, "SIGTERM");
      return true;
    } catch {
      return false;
    }
  }
}

function readRuntimeState() {
  try {
    if (!fs.existsSync(runtimeFile)) return null;
    return JSON.parse(fs.readFileSync(runtimeFile, "utf8"));
  } catch {
    return null;
  }
}

function writeRuntimeState(state) {
  ensureDirectories();
  fs.writeFileSync(runtimeFile, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

function handleStop() {
  const state = readRuntimeState();
  if (!state) {
    logMessage("INFO", "No active desktop-runtime.json found; nothing to stop.");
    return;
  }

  const stopped = [];
  for (const serviceName of ["frontend", "backend"]) {
    const entry = state[serviceName];
    if (entry?.owned && entry.pid) {
      const killed = terminatePidTree(entry.pid);
      stopped.push(`${serviceName}(pid=${entry.pid}:${killed ? "stopped" : "not-running"})`);
    }
  }

  try {
    fs.unlinkSync(runtimeFile);
  } catch {
    // Ignore if already removed.
  }

  logMessage("INFO", stopped.length ? `Stopped services: ${stopped.join(", ")}` : "No owned background PIDs to stop.");
}

async function handleStatus() {
  const state = readRuntimeState();
  const [backendUp, frontendUp] = await Promise.all([isBackendReady(), isFrontendReady()]);
  const payload = {
    backend: {
      url: BACKEND_ORIGIN,
      ready: backendUp,
      pid: state?.backend?.pid ?? null,
      alive: isPidAlive(state?.backend?.pid),
      owned: Boolean(state?.backend?.owned),
    },
    frontend: {
      url: FRONTEND_ORIGIN,
      ready: frontendUp,
      pid: state?.frontend?.pid ?? null,
      alive: isPidAlive(state?.frontend?.pid),
      owned: Boolean(state?.frontend?.owned),
      mode: state?.frontend?.mode ?? null,
    },
    startedAt: state?.startedAt ?? null,
    targetUrl: state?.targetUrl ?? null,
  };
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

async function ensureBackendRunning(env, runtimeState) {
  if (await isBackendReady()) {
    logMessage("INFO", `Backend already healthy at ${BACKEND_ORIGIN}`);
    return;
  }

  const serverDir = path.join(projectRoot, "apps", "server");
  const venvPython = isWindows
    ? path.join(serverDir, ".venv", "Scripts", "python.exe")
    : path.join(serverDir, ".venv", "bin", "python");

  const uvBin = resolveUvExecutable();
  if (uvBin && !fs.existsSync(venvPython)) {
    runBlockingStep("Syncing FastAPI backend dependencies (uv sync)", uvBin, ["sync", "--directory", "apps/server"], {
      env,
    });
  }

  let command;
  let args;
  if (uvBin) {
    command = uvBin;
    args = ["run", "--directory", "apps/server", "uvicorn", "app.main:app", "--host", BACKEND_HOST, "--port", String(BACKEND_PORT)];
  } else if (fs.existsSync(venvPython)) {
    command = venvPython;
    args = ["-m", "uvicorn", "app.main:app", "--host", BACKEND_HOST, "--port", String(BACKEND_PORT)];
  } else {
    throw new Error("Neither `uv` nor `apps/server/.venv` was found. Install uv (winget install astral-sh.uv) or run `npm run sync:server`.");
  }

  const tracker = spawnBackgroundProcess("backend", command, args, serverLogFile, {
    cwd: uvBin ? projectRoot : serverDir,
    env,
  });
  runtimeState.backend = {
    url: BACKEND_ORIGIN,
    pid: tracker.pid,
    owned: true,
  };
  writeRuntimeState(runtimeState);

  await waitForReady("backend", isBackendReady, tracker, serverLogFile, 60000);
  logMessage("INFO", `Backend ready at ${BACKEND_ORIGIN}`);
}

async function ensureFrontendRunning(env, flags, runtimeState) {
  if (await isFrontendReady()) {
    logMessage("INFO", `Frontend already healthy at ${FRONTEND_ORIGIN}`);
    return;
  }

  const webDir = path.join(projectRoot, "apps", "web");
  const webModulesDir = path.join(webDir, "node_modules");
  const nextBuildId = path.join(webDir, ".next", "BUILD_ID");
  const nextBin = path.join(webDir, "node_modules", "next", "dist", "bin", "next");
  const npmCmd = isWindows ? "npm.cmd" : "npm";

  if (!fs.existsSync(webModulesDir)) {
    try {
      runBlockingStep("Installing Next.js frontend dependencies (npm install)", npmCmd, ["install", "--prefix", "apps/web"], {
        env,
        shell: isWindows,
      });
    } catch {
      runBlockingStep(
        "Retrying Next.js frontend dependencies with --legacy-peer-deps",
        npmCmd,
        ["install", "--prefix", "apps/web", "--legacy-peer-deps"],
        { env, shell: isWindows },
      );
    }
  }

  const mode = flags.dev ? "dev" : "start";
  if (!flags.dev && !fs.existsSync(nextBuildId)) {
    runBlockingStep("Building Next.js frontend for first-run desktop launch", npmCmd, ["--prefix", "apps/web", "run", "build"], {
      env,
      shell: isWindows,
      logFile: webBuildLogFile,
    });
  }

  let command;
  let args;
  let cwd;
  let useShell = false;

  if (fs.existsSync(nextBin)) {
    command = process.execPath;
    args = [nextBin, mode, "-H", FRONTEND_HOST, "-p", String(FRONTEND_PORT)];
    cwd = webDir;
  } else {
    command = npmCmd;
    args = ["--prefix", "apps/web", "run", mode, "--", "-H", FRONTEND_HOST, "-p", String(FRONTEND_PORT)];
    cwd = projectRoot;
    useShell = isWindows;
  }

  const tracker = spawnBackgroundProcess("frontend", command, args, webLogFile, {
    cwd,
    env,
    shell: useShell,
  });
  runtimeState.frontend = {
    url: FRONTEND_ORIGIN,
    pid: tracker.pid,
    owned: true,
    mode,
  };
  writeRuntimeState(runtimeState);

  await waitForReady("frontend", isFrontendReady, tracker, webLogFile, 60000);
  logMessage("INFO", `Frontend ready at ${FRONTEND_ORIGIN} (mode=${mode})`);
}

async function seedDemoIfEmpty() {
  try {
    const listRes = await fetch(`${BACKEND_ORIGIN}/api/v1/inspirations?status=active&limit=1`, {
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

    const seedRes = await fetch(`${BACKEND_ORIGIN}/api/v1/system/seed-demo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force: false }),
      signal: AbortSignal.timeout(10000),
    });
    if (seedRes.ok) {
      const result = await seedRes.json();
      logMessage("INFO", `Demo seed check completed: ${JSON.stringify(result?.data ?? result)}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logMessage("WARN", `Skipped demo auto-seed: ${message}`);
  }
}

function detectDesktopBrowser(preferred) {
  const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
  const programFilesX86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
  const localAppData = process.env.LOCALAPPDATA ?? "";

  if (isWindows) {
    const edgeCandidates = [
      path.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
      localAppData ? path.join(localAppData, "Microsoft", "Edge", "Application", "msedge.exe") : "",
    ];
    const chromeCandidates = [
      path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
      localAppData ? path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe") : "",
    ];

    const findEdge = () => resolveExecutable(["msedge.exe"], edgeCandidates);
    const findChrome = () => resolveExecutable(["chrome.exe"], chromeCandidates);

    if (preferred === "chrome") {
      const chrome = findChrome();
      if (chrome) return { kind: "chrome", bin: chrome };
    }
    if (preferred === "edge") {
      const edge = findEdge();
      if (edge) return { kind: "edge", bin: edge };
    }
    if (preferred !== "default") {
      const edge = findEdge();
      if (edge) return { kind: "edge", bin: edge };
      const chrome = findChrome();
      if (chrome) return { kind: "chrome", bin: chrome };
    }
    return { kind: "default", bin: null };
  }

  if (isMac) {
    const macApps = [
      { kind: "edge", bin: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" },
      { kind: "chrome", bin: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" },
    ];
    for (const candidate of macApps) {
      if ((!preferred || preferred === candidate.kind) && fs.existsSync(candidate.bin)) {
        return candidate;
      }
    }
    return { kind: "default", bin: null };
  }

  const linuxBins = [
    { kind: "edge", names: ["microsoft-edge", "microsoft-edge-stable"] },
    { kind: "chrome", names: ["google-chrome", "chromium", "chromium-browser"] },
  ];
  for (const entry of linuxBins) {
    if (preferred && preferred !== entry.kind) continue;
    const found = resolveExecutable(entry.names);
    if (found) return { kind: entry.kind, bin: found };
  }
  return { kind: "default", bin: null };
}

function launchAppWindow(targetUrl, preferredBrowser) {
  const detected = detectDesktopBrowser(preferredBrowser);

  if (detected.bin) {
    const appArgs = [`--app=${targetUrl}`, "--new-window", "--window-size=1440,920"];
    const browserChild = spawn(detected.bin, appArgs, {
      detached: true,
      stdio: "ignore",
      windowsHide: false,
    });
    browserChild.unref();
    logMessage("INFO", `Launched ${detected.kind} app window -> ${targetUrl}`);
    return detected.kind;
  }

  if (isWindows) {
    const fallbackChild = spawn("cmd.exe", ["/d", "/s", "/c", "start", "", targetUrl], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    fallbackChild.unref();
  } else if (isMac) {
    const fallbackChild = spawn("open", [targetUrl], { detached: true, stdio: "ignore" });
    fallbackChild.unref();
  } else {
    const fallbackChild = spawn("xdg-open", [targetUrl], { detached: true, stdio: "ignore" });
    fallbackChild.unref();
  }

  logMessage("INFO", `Opened default browser -> ${targetUrl}`);
  return "default";
}

function resolveElectronBinary() {
  const distDir = path.join(projectRoot, "apps", "desktop", "node_modules", "electron", "dist");
  const candidate = isWindows
    ? path.join(distDir, "electron.exe")
    : isMac
      ? path.join(distDir, "Electron.app", "Contents", "MacOS", "Electron")
      : path.join(distDir, "electron");

  return fs.existsSync(candidate) ? candidate : null;
}

function launchElectronApp(electronBin, flags, env) {
  const desktopAppDir = path.join(projectRoot, "apps", "desktop");
  const electronArgs = [desktopAppDir];
  if (flags.preview) electronArgs.push("--preview");
  if (flags.dev) electronArgs.push("--dev");

  const electronChild = spawn(electronBin, electronArgs, {
    cwd: projectRoot,
    env,
    detached: true,
    stdio: "ignore",
    windowsHide: false,
  });
  electronChild.unref();
  logMessage("INFO", `Launched Electron desktop window (pid=${electronChild.pid ?? "unknown"})`);
}

function printHelp() {
  process.stdout.write(
    [
      "Bower Desktop Orchestrator",
      "",
      "Options:",
      "  --web          Force Edge/Chrome --app window instead of Electron",
      "  --preview      Open /preview showcase route instead of /inspirations",
      "  --dev          Run Next.js in dev mode instead of production build/start",
      "  --no-browser   Ensure servers are running without opening Electron or browser",
      "  --browser=NAME Prefer edge, chrome, or default browser (with --web)",
      "  --stop         Stop background servers recorded in data/desktop-runtime.json",
      "  --status       Print JSON health and PID status",
      "  --help, -h     Show this help message",
    ].join("\n") + "\n",
  );
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    printHelp();
    return;
  }

  if (flags.stop) {
    handleStop();
    return;
  }

  if (flags.status) {
    await handleStatus();
    return;
  }

  const env = buildAugmentedEnv();
  if (!flags.web && !flags.noBrowser) {
    const electronBin = resolveElectronBinary();
    if (electronBin) {
      launchElectronApp(electronBin, flags, env);
      return;
    }
  }
  const targetRoute = flags.preview ? "/preview" : "/inspirations";
  const targetUrl = `${FRONTEND_ORIGIN}${targetRoute}`;
  const existingState = readRuntimeState();
  const prevBackend = existingState?.backend;
  const prevFrontend = existingState?.frontend;

  const runtimeState = {
    launcherPid: process.pid,
    startedAt: new Date().toISOString(),
    targetUrl,
    backend:
      prevBackend?.pid && isPidAlive(prevBackend.pid)
        ? prevBackend
        : { url: BACKEND_ORIGIN, pid: null, owned: false },
    frontend:
      prevFrontend?.pid && isPidAlive(prevFrontend.pid)
        ? prevFrontend
        : { url: FRONTEND_ORIGIN, pid: null, owned: false, mode: flags.dev ? "dev" : "start" },
  };

  await ensureBackendRunning(env, runtimeState);
  await ensureFrontendRunning(env, flags, runtimeState);
  await seedDemoIfEmpty();

  runtimeState.targetUrl = targetUrl;
  runtimeState.readyAt = new Date().toISOString();
  writeRuntimeState(runtimeState);

  if (!flags.noBrowser) {
    launchAppWindow(targetUrl, flags.browser);
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.stack || error.message : String(error);
  logMessage("ERROR", message);
  process.exitCode = 1;
});
