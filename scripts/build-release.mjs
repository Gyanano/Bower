#!/usr/bin/env node
/**
 * Bower Standalone Windows Release Builder
 *
 * Orchestrates:
 *   1. Next.js standalone production build (`apps/web/.next/standalone` + static/public)
 *   2. Windows icon generation (`packaging/BowerLogo.ico`)
 *   3. PyInstaller frozen backend (`release/staging/server/bower-server.exe`)
 *   4. Standalone Chrome/Edge browser extension archive (`release/bower-extension-chrome-edge-v{version}.zip`)
 *   5. Electron NSIS setup installer & portable zip via `electron-builder`
 *
 * Usage:
 *   node scripts/build-release.mjs                     # Build web + stage + package (runs PyInstaller if --with-pyinstaller or CI=true)
 *   node scripts/build-release.mjs --with-pyinstaller  # Force building frozen bower-server.exe via PyInstaller
 *   node scripts/build-release.mjs --skip-pyinstaller  # Skip PyInstaller freeze step
 *   node scripts/build-release.mjs --web-only          # Build Next.js frontend only (used by root `npm run build`)
 *   node scripts/build-release.mjs --skip-web-build    # Skip `next build` (stage existing `.next/standalone` if present)
 *   node scripts/build-release.mjs --skip-electron     # Skip `electron-builder` packaging
 *   node scripts/build-release.mjs --dir               # Build unpacked Electron folder (`--dir`) for quick verification
 *   node scripts/build-release.mjs --version=0.2.0     # Override release version
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, "..");

const isWindows = process.platform === "win32";

function parseArgs(argv) {
  const opts = {
    webOnly: false,
    skipWebBuild: false,
    withPyInstaller: false,
    skipPyInstaller: false,
    skipElectron: false,
    dirOnly: false,
    version: null,
    help: false,
  };

  for (const arg of argv) {
    if (arg === "--web-only") opts.webOnly = true;
    else if (arg === "--skip-web-build") opts.skipWebBuild = true;
    else if (arg === "--with-pyinstaller") opts.withPyInstaller = true;
    else if (arg === "--skip-pyinstaller") opts.skipPyInstaller = true;
    else if (arg === "--skip-electron") opts.skipElectron = true;
    else if (arg === "--dir") opts.dirOnly = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg.startsWith("--version=")) opts.version = arg.slice("--version=".length).trim();
  }
  return opts;
}

function logInfo(msg) {
  process.stdout.write(`[build-release] ${msg}\n`);
}

function logWarn(msg) {
  process.stdout.write(`[build-release] [WARN] ${msg}\n`);
}

function resolveVersion(explicitVersion) {
  const candidates = [explicitVersion, process.env.BOWER_VERSION];

  const refName = process.env.GITHUB_REF_NAME;
  if (refName && /^v?\d+\.\d+\.\d+([-.+][0-9A-Za-z.-]+)?$/.test(refName)) {
    candidates.push(refName);
  }

  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, "package.json"), "utf8"));
    if (typeof pkg.version === "string") {
      candidates.push(pkg.version);
    }
  } catch {
    // Ignore read failure.
  }

  try {
    const pyproject = fs.readFileSync(path.join(projectRoot, "apps", "server", "pyproject.toml"), "utf8");
    const match = pyproject.match(/^version\s*=\s*"([^"]+)"/m);
    if (match?.[1]) {
      candidates.push(match[1]);
    }
  } catch {
    // Ignore read failure.
  }

  for (const raw of candidates) {
    if (!raw) continue;
    const clean = raw.replace(/^v/i, "").trim();
    if (/^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(clean)) {
      return clean;
    }
  }
  return "0.1.0";
}

function runChecked(label, command, args, options = {}) {
  logInfo(label);
  const res = spawnSync(command, args, {
    cwd: options.cwd ?? projectRoot,
    env: options.env ?? process.env,
    shell: options.shell ?? false,
    windowsHide: true,
    stdio: "inherit",
  });

  if (res.error) {
    throw new Error(`${label} failed: ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(`${label} exited with code ${res.status}`);
  }
}

function resolveExecutable(names, extraCandidates = []) {
  for (const candidate of extraCandidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }

  const locator = isWindows ? "where.exe" : "which";
  for (const name of names) {
    const res = spawnSync(locator, [name], {
      encoding: "utf8",
      windowsHide: true,
    });
    if (res.status === 0 && res.stdout) {
      const match = res.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line && fs.existsSync(line));
      if (match) {
        return match;
      }
    }
  }

  return null;
}

function resolveUvBinary() {
  const home = process.env.USERPROFILE ?? process.env.HOME ?? "";
  const localAppData = process.env.LOCALAPPDATA ?? "";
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

  return resolveExecutable([isWindows ? "uv.exe" : "uv"], candidates);
}

function ensureWebBuilt() {
  const webDir = path.join(projectRoot, "apps", "web");
  const webModules = path.join(webDir, "node_modules");
  const npmCmd = isWindows ? "npm.cmd" : "npm";

  if (!fs.existsSync(webModules)) {
    try {
      runChecked("Installing frontend dependencies (npm install --prefix apps/web)", npmCmd, ["install", "--prefix", "apps/web"], {
        shell: isWindows,
      });
    } catch {
      runChecked(
        "Retrying frontend dependencies with --legacy-peer-deps",
        npmCmd,
        ["install", "--prefix", "apps/web", "--legacy-peer-deps"],
        { shell: isWindows },
      );
    }
  }

  // Keep NEXT_PUBLIC_API_BASE_URL unset if already default so server components can
  // also honor dynamic runtime BOWER_PORT fallback inside Electron when port 8000 is busy.
  const buildEnv = { ...process.env };
  if (!buildEnv.NEXT_PUBLIC_API_BASE_URL) {
    delete buildEnv.NEXT_PUBLIC_API_BASE_URL;
  }

  runChecked("Building Next.js standalone frontend (npm --prefix apps/web run build)", npmCmd, ["--prefix", "apps/web", "run", "build"], {
    shell: isWindows,
    env: buildEnv,
  });
}

function generateWindowsIcon() {
  const iconScript = path.join(projectRoot, "packaging", "generate-icon.py");
  const venvPython = isWindows
    ? path.join(projectRoot, "apps", "server", ".venv", "Scripts", "python.exe")
    : path.join(projectRoot, "apps", "server", ".venv", "bin", "python");
  const pythonBin = resolveExecutable(isWindows ? ["python.exe", "python3.exe"] : ["python3", "python"], [venvPython]);

  if (pythonBin) {
    runChecked("Generating packaging/BowerLogo.ico", pythonBin, [iconScript]);
    return;
  }

  const uvBin = resolveUvBinary();
  if (uvBin) {
    runChecked("Generating packaging/BowerLogo.ico via uv", uvBin, ["run", "--directory", "apps/server", "python", iconScript]);
    return;
  }

  const icoPath = path.join(projectRoot, "packaging", "BowerLogo.ico");
  if (fs.existsSync(icoPath)) {
    logWarn("Python not found; reusing existing packaging/BowerLogo.ico");
    return;
  }

  throw new Error("Python is required to generate packaging/BowerLogo.ico.");
}

function buildBackendWithPyInstaller(stagingServerDir, releaseDir, opts) {
  fs.mkdirSync(stagingServerDir, { recursive: true });

  const shouldRunPyInstaller = !opts.skipPyInstaller && (opts.withPyInstaller || process.env.CI === "true");
  const uvBin = resolveUvBinary();

  if (!shouldRunPyInstaller) {
    logInfo("Skipping PyInstaller freeze (pass --with-pyinstaller to compile bower-server.exe locally)");
    fs.writeFileSync(
      path.join(stagingServerDir, "PYINSTALLER_SKIPPED.txt"),
      "bower-server.exe was not compiled in this run (pass --with-pyinstaller to freeze backend).\n",
      "utf8",
    );
    return false;
  }

  if (!uvBin) {
    throw new Error("`uv` is required to freeze apps/server with PyInstaller.");
  }

  const distDir = path.join(releaseDir, "pyinstaller-dist");
  const buildDir = path.join(releaseDir, "pyinstaller-build");
  const specDir = path.join(releaseDir, "pyinstaller-spec");
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.rmSync(buildDir, { recursive: true, force: true });
  fs.rmSync(specDir, { recursive: true, force: true });

  const icoPath = path.join(projectRoot, "packaging", "BowerLogo.ico");
  const pyInstallerArgs = [
    "run",
    "--directory",
    "apps/server",
    "--with",
    "pyinstaller",
    "pyinstaller",
    "--noconfirm",
    "--clean",
    "--onedir",
    "--noconsole",
    "--name",
    "bower-server",
    "--icon",
    icoPath,
    "--distpath",
    distDir,
    "--workpath",
    buildDir,
    "--specpath",
    specDir,
    "--hidden-import",
    "uvicorn.logging",
    "--hidden-import",
    "uvicorn.loops.auto",
    "--hidden-import",
    "uvicorn.protocols.http.auto",
    "--hidden-import",
    "uvicorn.protocols.websockets.auto",
    "--hidden-import",
    "uvicorn.lifespan.on",
    "--hidden-import",
    "app.main",
    "pyinstaller_entry.py",
  ];

  runChecked("Freezing FastAPI backend into bower-server.exe via PyInstaller", uvBin, pyInstallerArgs);

  const builtDir = path.join(distDir, "bower-server");
  const serverExe = path.join(builtDir, isWindows ? "bower-server.exe" : "bower-server");
  if (!fs.existsSync(serverExe)) {
    throw new Error(`PyInstaller did not produce expected executable: ${serverExe}`);
  }

  fs.cpSync(builtDir, stagingServerDir, { recursive: true, force: true, dereference: true });
  logInfo(`Staged frozen backend at ${path.relative(projectRoot, stagingServerDir)}`);
  return true;
}

function stageStandaloneWeb(stagingWebDir) {
  const webDir = path.join(projectRoot, "apps", "web");
  const nextDir = path.join(webDir, ".next");
  const standaloneSrc = path.join(nextDir, "standalone");

  // Nest under `standalone/` inside stagingWebDir so `electron-builder`'s filter
  // (which drops a root `node_modules` folder in extraResources) preserves `standalone/node_modules`.
  const standaloneDest = path.join(stagingWebDir, "standalone");
  fs.mkdirSync(standaloneDest, { recursive: true });

  if (!fs.existsSync(standaloneSrc)) {
    logWarn("apps/web/.next/standalone not found; staging empty web placeholder (--skip-web-build mode).");
    fs.writeFileSync(
      path.join(standaloneDest, "STANDALONE_MISSING.txt"),
      "Run `npm run build` without --skip-web-build to populate Next.js standalone output.\n",
      "utf8",
    );
    return false;
  }

  logInfo("Staging Next.js standalone bundle + static/public assets");
  fs.cpSync(standaloneSrc, standaloneDest, {
    recursive: true,
    force: true,
    dereference: true,
  });

  const serverSubDir = fs.existsSync(path.join(standaloneDest, "apps", "web", "server.js"))
    ? path.join(standaloneDest, "apps", "web")
    : standaloneDest;

  const staticSrc = path.join(nextDir, "static");
  if (fs.existsSync(staticSrc)) {
    fs.cpSync(staticSrc, path.join(serverSubDir, ".next", "static"), {
      recursive: true,
      force: true,
      dereference: true,
    });
  }

  const publicSrc = path.join(webDir, "public");
  if (fs.existsSync(publicSrc)) {
    fs.cpSync(publicSrc, path.join(serverSubDir, "public"), {
      recursive: true,
      force: true,
      dereference: true,
    });
  }

  return true;
}

function createExtensionZip(destZipPath) {
  const extDir = path.join(projectRoot, "browser-extension");
  if (!fs.existsSync(extDir)) {
    throw new Error("Missing browser-extension directory.");
  }

  if (fs.existsSync(destZipPath)) {
    fs.unlinkSync(destZipPath);
  }
  fs.mkdirSync(path.dirname(destZipPath), { recursive: true });

  if (isWindows) {
    const psScript = [
      "$ErrorActionPreference = 'Stop'",
      "$ProgressPreference = 'SilentlyContinue'",
      "Add-Type -AssemblyName System.IO.Compression",
      "Add-Type -AssemblyName System.IO.Compression.FileSystem",
      `$src = (Resolve-Path '${extDir.replace(/'/g, "''")}').Path.TrimEnd('\\')`,
      `$dst = '${destZipPath.replace(/'/g, "''")}'`,
      "$excluded = @('.DS_Store', 'Thumbs.db', 'desktop.ini')",
      "$archive = [System.IO.Compression.ZipFile]::Open($dst, [System.IO.Compression.ZipArchiveMode]::Create)",
      "try {",
      "  foreach ($f in (Get-ChildItem -Path $src -Recurse -File -Force)) {",
      "    if ($excluded -contains $f.Name) { continue }",
      "    $rel = $f.FullName.Substring($src.Length + 1).Replace('\\', '/')",
      "    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $f.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null",
      "  }",
      "} finally {",
      "  $archive.Dispose()",
      "}",
    ].join("\n");

    const encoded = Buffer.from(psScript, "utf16le").toString("base64");
    runChecked(`Packaging ${path.relative(projectRoot, destZipPath)}`, "powershell.exe", [
      "-NoLogo",
      "-NoProfile",
      "-OutputFormat",
      "Text",
      "-EncodedCommand",
      encoded,
    ]);
    return;
  }

  runChecked(`Packaging ${path.relative(projectRoot, destZipPath)}`, "zip", ["-rq", destZipPath, ".", "-x", ".DS_Store", "Thumbs.db"], {
    cwd: extDir,
  });
}

function buildElectronPackages(version, opts) {
  if (opts.skipElectron) {
    logInfo("Skipping electron-builder packaging (--skip-electron)");
    return;
  }

  const desktopDir = path.join(projectRoot, "apps", "desktop");
  const desktopModules = path.join(desktopDir, "node_modules");
  const npmCmd = isWindows ? "npm.cmd" : "npm";

  if (!fs.existsSync(desktopModules)) {
    runChecked("Installing Electron desktop dependencies (npm install --prefix apps/desktop)", npmCmd, ["install", "--prefix", "apps/desktop"], {
      shell: isWindows,
    });
  }

  const builderCli = path.join(desktopDir, "node_modules", "electron-builder", "cli.js");
  if (!fs.existsSync(builderCli)) {
    throw new Error(`electron-builder CLI not found at ${builderCli}`);
  }

  const builderArgs = [
    builderCli,
    "--win",
    "--x64",
    "--config",
    "electron-builder.yml",
    `-c.extraMetadata.version=${version}`,
  ];
  if (opts.dirOnly) {
    builderArgs.push("--dir");
  }

  runChecked(
    `Packaging Electron Windows release (v${version}${opts.dirOnly ? ", unpacked --dir" : ""})`,
    process.execPath,
    builderArgs,
    { cwd: desktopDir },
  );
}

function printHelp() {
  process.stdout.write(
    [
      "Bower Standalone Windows Release Builder",
      "",
      "Options:",
      "  --web-only          Run Next.js standalone build only and exit",
      "  --skip-web-build    Stage release files without rebuilding apps/web",
      "  --with-pyinstaller  Compile apps/server/pyinstaller_entry.py into bower-server.exe",
      "  --skip-pyinstaller  Skip PyInstaller compilation",
      "  --skip-electron     Skip electron-builder NSIS/zip packaging",
      "  --dir               Build unpacked Electron directory only (--dir)",
      "  --version=X.Y.Z     Override release version (default: tag/package.json/pyproject.toml)",
      "  --help, -h          Show this help message",
    ].join("\n") + "\n",
  );
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  if (opts.webOnly) {
    ensureWebBuilt();
    return;
  }

  const version = resolveVersion(opts.version);
  logInfo(`Building Bower standalone desktop release v${version}`);

  if (!opts.skipWebBuild) {
    ensureWebBuilt();
  } else {
    logInfo("Skipping Next.js frontend build (--skip-web-build)");
  }

  generateWindowsIcon();

  const releaseDir = path.join(projectRoot, "release");
  const stagingDir = path.join(releaseDir, "staging");
  fs.rmSync(stagingDir, { recursive: true, force: true });
  fs.mkdirSync(stagingDir, { recursive: true });

  const stagingServerDir = path.join(stagingDir, "server");
  const stagingWebDir = path.join(stagingDir, "web");

  const frozeBackend = buildBackendWithPyInstaller(stagingServerDir, releaseDir, opts);
  const stagedWeb = stageStandaloneWeb(stagingWebDir);

  const extZipPath = path.join(releaseDir, `bower-extension-chrome-edge-v${version}.zip`);
  createExtensionZip(extZipPath);

  buildElectronPackages(version, opts);

  logInfo("Release step complete:");
  logInfo(`  - Backend frozen: ${frozeBackend}`);
  logInfo(`  - Web standalone staged: ${stagedWeb}`);
  logInfo(`  - Extension zip: ${path.relative(projectRoot, extZipPath)}`);
  if (!opts.skipElectron && !opts.dirOnly) {
    logInfo(`  - NSIS installer: release/Bower-Setup-Windows-x64-v${version}.exe`);
    logInfo(`  - Portable zip:   release/Bower-Portable-Windows-x64-v${version}.zip`);
  }
}

main();
