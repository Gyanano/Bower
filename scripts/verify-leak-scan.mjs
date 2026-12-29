import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Base64-encoded fingerprints of the retired official plaintext sources so this scanner
// never contains the forbidden literals itself (and therefore can scan its own source tree).
const PATTERN_B64 = [
  "ZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gTWFnbmV0aWNCdXR0b24=",
  "Y29uc3QgW3B1bGwsIHNldFB1bGxdID0gdXNlU3RhdGUoWzAsIDBdKQ==",
  "ZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gTG91cGU=",
  "ZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gV2VpZ2h0V2F2ZQ==",
  "ZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gU2h1dHRlckZsaXA=",
  "ZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gU3RyZXRjaFRhYnM=",
  "ZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gVGlsdENhcmQ=",
  "ZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gT2RvbWV0ZXI=",
  "ZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gTWVudU1vcnBo",
  "ZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gSG9sZFRvQ29uZmlybQ==",
  "ZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gRG90UmlwcGxl",
  "ZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gTWFza2VkTGluZXM=",
  "ZnVuY3Rpb24gTWFnbmlmeURvY2s=",
  "ZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gVGlja1Jpbmc=",
  "ZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gRm9sZENhcmQ=",
  "ZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gTW9ycGhpbmdTdWJtaXQ=",
  "ZnVuY3Rpb24gVGlja1NsaWRlcg==",
  "ZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gRG90UGhhc2U=",
  "ZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gU3RhY2tlZFRvYXN0cw==",
  "ZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gRGVjb2RlVGV4dA==",
  "ZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gVW5kb1NlYW0=",
  "ZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gU3Bhbk1lYXN1cmU=",
  "5puy57q/55qE5omL5oSf",
  "5oyJ5L2P5Lul5Yig6Zmk",
  "5bey56e75Yiw5Zue5pS256uZ",
  "Y29uc3QgV0lEVEggPSAzMjA=",
  "Y29uc3QgV0lEVEggPSAzNDQ=",
  "RkFCTEVfRUZGRUNUX1NPVVJDRVM=",
  "RkFCTEVfRUZGRUNUX0NPTVBPTkVOVFM=",
  "RkFCTEVfRUZGRUNUX0RFTU9T",
];

const PATTERNS = PATTERN_B64.map((value) => Buffer.from(value, "base64").toString("utf8"));
const STREAM_THRESHOLD_BYTES = 8 * 1024 * 1024;
const STREAM_CHUNK_BYTES = 4 * 1024 * 1024;
const STREAM_OVERLAP_BYTES = 4096;

function parseArgs(argv) {
  const args = { paths: [], json: null, positiveControl: false };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === "--paths") {
      const value = argv[i + 1] ?? "";
      i += 1;
      args.paths.push(
        ...value
          .split(";")
          .map((entry) => entry.trim())
          .filter(Boolean),
      );
    } else if (item.startsWith("--path=")) {
      args.paths.push(item.slice("--path=".length));
    } else if (item === "--json") {
      args.json = argv[i + 1] ?? null;
      i += 1;
    } else if (item === "--positive-control") {
      args.positiveControl = true;
    } else if (!item.startsWith("--")) {
      args.paths.push(item);
    }
  }
  return args;
}

function toSearchable(buf) {
  return buf.toString("utf8");
}

async function scanBuffer(filePath, buf, hits) {
  const text = toSearchable(buf);
  for (let index = 0; index < PATTERNS.length; index += 1) {
    const pattern = PATTERNS[index];
    if (text.includes(pattern)) {
      hits.push({ file: filePath, patternIndex: index });
    }
  }
}

async function scanFileStreamed(filePath, hits) {
  const handle = await fsp.open(filePath, "r");
  try {
    let position = 0;
    let carry = Buffer.alloc(0);
    while (true) {
      const chunk = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
      const { bytesRead } = await handle.read(chunk, 0, STREAM_CHUNK_BYTES, position);
      if (bytesRead <= 0) break;
      const combined =
        carry.length > 0
          ? Buffer.concat([carry, chunk.subarray(0, bytesRead)])
          : chunk.subarray(0, bytesRead);
      const text = toSearchable(combined);
      for (let index = 0; index < PATTERNS.length; index += 1) {
        if (text.includes(PATTERNS[index])) {
          hits.push({ file: filePath, patternIndex: index });
        }
      }
      carry = combined.subarray(Math.max(0, combined.length - STREAM_OVERLAP_BYTES));
      position += bytesRead;
    }
  } finally {
    await handle.close();
  }
}

async function scanFile(filePath, hits, stats) {
  let stat;
  try {
    stat = await fsp.lstat(filePath);
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) return;
  if (!stat.isFile()) return;
  try {
    if (stat.size > STREAM_THRESHOLD_BYTES) {
      await scanFileStreamed(filePath, hits);
    } else {
      const buf = await fsp.readFile(filePath);
      await scanBuffer(filePath, buf, hits);
    }
    stats.scannedFiles += 1;
  } catch (err) {
    stats.errors.push({ file: filePath, error: String(err) });
  }
}

async function scanPath(targetPath, hits, stats) {
  let stat;
  try {
    stat = await fsp.lstat(targetPath);
  } catch {
    stats.missing.push(targetPath);
    return;
  }
  if (stat.isSymbolicLink()) return;
  if (stat.isFile()) {
    await scanFile(targetPath, hits, stats);
    return;
  }
  if (!stat.isDirectory()) return;
  let entries;
  try {
    entries = await fsp.readdir(targetPath, { withFileTypes: true });
  } catch (err) {
    stats.errors.push({ file: targetPath, error: String(err) });
    return;
  }
  for (const entry of entries) {
    const full = path.join(targetPath, entry.name);
    if (entry.isDirectory()) {
      await scanPath(full, hits, stats);
    } else if (entry.isFile()) {
      await scanFile(full, hits, stats);
    }
  }
}

async function runPositiveControl() {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-leak-positive-"));
  try {
    const sample = `${PATTERNS[0]}({\n  // injected positive control for scanner validation\n})\n`;
    const controlPath = path.join(dir, "injected-official-source.txt");
    await fsp.writeFile(controlPath, sample, "utf8");
    const hits = [];
    const stats = { scannedFiles: 0, skippedLarge: 0, missing: [], errors: [] };
    await scanPath(dir, hits, stats);
    const payload = {
      positiveControl: true,
      scannedFiles: stats.scannedFiles,
      hitCount: hits.length,
      hits,
    };
    console.log(JSON.stringify(payload));
    console.log(`LEAK_HITS=${hits.length}`);
    return hits.length > 0 ? 0 : 1;
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.positiveControl) {
    process.exitCode = await runPositiveControl();
    return;
  }
  if (args.paths.length === 0) {
    console.error("Usage: node scripts/verify-leak-scan.mjs --paths <path1;path2> [--json file]");
    process.exitCode = 2;
    return;
  }
  const hits = [];
  const stats = { scannedFiles: 0, skippedLarge: 0, missing: [], errors: [] };
  for (const target of args.paths) {
    await scanPath(path.resolve(target), hits, stats);
  }
  const payload = {
    positiveControl: false,
    scannedFiles: stats.scannedFiles,
    skippedLarge: stats.skippedLarge,
    missing: stats.missing,
    errors: stats.errors,
    hitCount: hits.length,
    hits: hits.slice(0, 100),
  };
  if (args.json) {
    await fsp.mkdir(path.dirname(path.resolve(args.json)), { recursive: true });
    await fsp.writeFile(args.json, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  }
  console.log(JSON.stringify(payload));
  console.log(`LEAK_HITS=${hits.length}`);
  process.exitCode = hits.length === 0 && stats.errors.length === 0 ? 0 : 1;
}

await main();
