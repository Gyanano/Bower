const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const LOW_INTEGRITY_MARKER = "Low Mandatory Level";
const MEDIUM_INTEGRITY_TARGET = "(OI)(CI)M";

function runIcacls(args) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "bower-icacls-"));
  const outputPath = path.join(tempDir, "output.txt");
  const fd = fs.openSync(outputPath, "w");
  let result;
  try {
    result = spawnSync("icacls", args, { stdio: ["ignore", fd, fd], windowsHide: true });
  } finally {
    fs.closeSync(fd);
  }
  try {
    if (result.error) {
      throw result.error;
    }
    return { status: result.status, output: fs.readFileSync(outputPath, "utf8") };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function integrityLevelFromIcacls(output) {
  if (output.includes("Low Mandatory Level")) return "low";
  if (output.includes("Medium Mandatory Level")) return "medium";
  if (output.includes("High Mandatory Level")) return "high";
  if (output.includes("System Mandatory Level")) return "system";
  return "default";
}

function inspectWindowsIntegrity(targetPath) {
  if (process.platform !== "win32") {
    return { level: "not-applicable", output: "" };
  }
  const result = runIcacls(
    fs.statSync(targetPath).isDirectory() ? [targetPath, "/T"] : [targetPath],
  );
  if (result.status !== 0) {
    throw new Error(`icacls failed to inspect ${targetPath}: ${result.output.trim()}`);
  }
  return { level: integrityLevelFromIcacls(result.output), output: result.output };
}

function ensureWindowsTreeIntegrity(targetDir) {
  if (process.platform !== "win32" || !fs.existsSync(targetDir)) {
    return { changed: false, level: "not-applicable" };
  }
  const before = inspectWindowsIntegrity(targetDir);
  if (!before.output.includes(LOW_INTEGRITY_MARKER)) {
    return { changed: false, level: before.level };
  }
  const applied = runIcacls([
    targetDir,
    "/setintegritylevel",
    MEDIUM_INTEGRITY_TARGET,
    "/T",
    "/C",
    "/Q",
  ]);
  if (applied.status !== 0) {
    throw new Error(`Failed to raise integrity level for ${targetDir}: ${applied.output.trim()}`);
  }
  const after = inspectWindowsIntegrity(targetDir);
  if (after.output.includes(LOW_INTEGRITY_MARKER)) {
    throw new Error(`Packaged output still has low integrity after repair: ${targetDir}`);
  }
  return { changed: true, level: after.level };
}

function ensureWindowsPackagedIntegrity(appOutDir, executableName = "Bower.exe") {
  if (process.platform !== "win32") {
    return {
      changed: false,
      level: "not-applicable",
      exePath: path.join(appOutDir, executableName),
    };
  }
  const exePath = path.join(appOutDir, executableName);
  if (!fs.existsSync(exePath)) {
    throw new Error(`Packaged executable is missing: ${exePath}`);
  }
  const tree = ensureWindowsTreeIntegrity(appOutDir);
  const exe = inspectWindowsIntegrity(exePath);
  if (exe.level === "low" || exe.output.includes(LOW_INTEGRITY_MARKER)) {
    throw new Error(`Packaged executable has low integrity and cannot start: ${exePath}`);
  }
  return { changed: tree.changed, level: exe.level, exePath };
}

async function afterPack(context) {
  if (process.platform !== "win32" || context.electronPlatformName !== "win32") {
    return;
  }
  const productFilename = context.packager?.appInfo?.productFilename ?? "Bower";
  ensureWindowsPackagedIntegrity(context.appOutDir, `${productFilename}.exe`);
  if (context.outDir && path.resolve(context.outDir) !== path.resolve(context.appOutDir)) {
    ensureWindowsTreeIntegrity(context.outDir);
  }
}

module.exports = afterPack;
module.exports.afterPack = afterPack;
module.exports.default = afterPack;
module.exports.ensureWindowsPackagedIntegrity = ensureWindowsPackagedIntegrity;
module.exports.ensureWindowsTreeIntegrity = ensureWindowsTreeIntegrity;
module.exports.inspectWindowsIntegrity = inspectWindowsIntegrity;
module.exports.integrityLevelFromIcacls = integrityLevelFromIcacls;
