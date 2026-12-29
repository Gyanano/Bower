import { spawnSync } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
const SCANNER_PATH = path.join(REPO_ROOT, "scripts", "verify-leak-scan.mjs");

const RETIRED_OFFICIAL_COMPONENTS = [
  "MagneticButton",
  "Loupe",
  "WeightWave",
  "ShutterFlip",
  "StretchTabs",
  "TiltCard",
  "Odometer",
  "MenuMorph",
  "HoldToConfirm",
  "DotRipple",
  "MaskedLines",
  "MagnifyDock",
  "TickRing",
  "FoldCard",
  "MorphingSubmit",
  "TickSlider",
  "DotPhase",
  "StackedToasts",
  "DecodeText",
  "UndoSeam",
  "SpanMeasure",
];

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function makeTempDir(): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-leak-scan-test-"));
  tempDirs.push(dir);
  return dir;
}

function runScanner(paths: string, jsonPath: string) {
  return spawnSync(process.execPath, [SCANNER_PATH, "--paths", paths, "--json", jsonPath], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 60_000,
  });
}

interface ScanPayload {
  positiveControl: boolean;
  scannedFiles: number;
  skippedLarge: number;
  missing: string[];
  errors: unknown[];
  hitCount: number;
  hits: Array<{ file: string; patternIndex: number }>;
}

function buildZipWithDeflatedFile(
  fileName: string,
  compressed: Buffer,
  uncompressedSize: number,
): Buffer {
  const name = Buffer.from(fileName, "utf8");
  const local = Buffer.alloc(30 + name.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 6);
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(0, 10);
  local.writeUInt16LE(0, 12);
  local.writeUInt32LE(0, 14);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(uncompressedSize, 22);
  local.writeUInt16LE(name.length, 26);
  local.writeUInt16LE(0, 28);
  name.copy(local, 30);

  const central = Buffer.alloc(46 + name.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0, 8);
  central.writeUInt16LE(8, 10);
  central.writeUInt16LE(0, 12);
  central.writeUInt16LE(0, 14);
  central.writeUInt32LE(0, 16);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(uncompressedSize, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt16LE(0, 30);
  central.writeUInt16LE(0, 32);
  central.writeUInt16LE(0, 34);
  central.writeUInt16LE(0, 36);
  central.writeUInt32LE(0, 38);
  central.writeUInt32LE(0, 42);
  name.copy(central, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(local.length + compressed.length, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([local, compressed, central, eocd]);
}

describe("verify-leak-scan retired-component coverage and archive limits", () => {
  it("detects all 21 retired official component signatures including UndoSeam", async () => {
    const dir = await makeTempDir();
    for (const name of RETIRED_OFFICIAL_COMPONENTS) {
      await fsp.writeFile(
        path.join(dir, `${name}.jsx`),
        `export default function ${name}() {\n  return null;\n}\n`,
        "utf8",
      );
    }
    const jsonPath = path.join(dir, "scan-result.json");
    const result = runScanner(dir, jsonPath);
    expect(result.status).toBe(1);
    const payload = JSON.parse(await fsp.readFile(jsonPath, "utf8")) as ScanPayload;
    expect(payload.scannedFiles).toBe(21);
    expect(payload.errors).toEqual([]);
    expect(payload.hitCount).toBe(21);
    const hitFiles = new Set(payload.hits.map((hit) => path.basename(hit.file)));
    for (const name of RETIRED_OFFICIAL_COMPONENTS) {
      expect(hitFiles.has(`${name}.jsx`)).toBe(true);
    }
  });

  it("counts over-limit deflated ZIP members in skippedLarge", async () => {
    const dir = await makeTempDir();
    const maxDecompressed = 256 * 1024 * 1024;
    const uncompressedSize = maxDecompressed + 1024;
    const raw = Buffer.alloc(uncompressedSize, 0);
    const compressed = zlib.deflateRawSync(raw, { level: 6 });
    const zip = buildZipWithDeflatedFile("oversized.bin", compressed, uncompressedSize);
    await fsp.writeFile(path.join(dir, "oversized.zip"), zip);
    const jsonPath = path.join(dir, "scan-result.json");
    const result = runScanner(dir, jsonPath);
    expect(result.status).toBe(0);
    const payload = JSON.parse(await fsp.readFile(jsonPath, "utf8")) as ScanPayload;
    expect(payload.scannedFiles).toBe(1);
    expect(payload.errors).toEqual([]);
    expect(payload.hitCount).toBe(0);
    expect(payload.skippedLarge).toBe(1);
  }, 60_000);
});
