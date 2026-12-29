import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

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

function normalizeForSearch(text) {
  let value = text;
  if (value.includes("\\")) {
    value = value
      .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_match, hex) => {
        const codePoint = Number.parseInt(hex, 16);
        return Number.isFinite(codePoint) && codePoint <= 0x10ffff
          ? String.fromCodePoint(codePoint)
          : _match;
      })
      .replace(/\\u([0-9a-fA-F]{4})/g, (_match, hex) =>
        String.fromCharCode(Number.parseInt(hex, 16)),
      )
      .replace(/\\x([0-9a-fA-F]{2})/g, (_match, hex) =>
        String.fromCharCode(Number.parseInt(hex, 16)),
      )
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, "\r")
      .replace(/\\t/g, "\t")
      .replace(/\\"/g, '"')
      .replace(/\\'/g, "'")
      .replace(/\\\//g, "/")
      .replace(/\\\\/g, "\\");
  }
  if (/[\u2018\u2019\u201a\u201b\u2032\u201c\u201d\u201e\u201f\u2033]/.test(value)) {
    value = value
      .replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'")
      .replace(/[\u201c\u201d\u201e\u201f\u2033]/g, '"');
  }
  return value;
}

const PATTERNS = PATTERN_B64.map((value) =>
  normalizeForSearch(Buffer.from(value, "base64").toString("utf8")),
);
const STREAM_THRESHOLD_BYTES = 8 * 1024 * 1024;
const STREAM_CHUNK_BYTES = 4 * 1024 * 1024;
const STREAM_OVERLAP_BYTES = 4096;
const MAX_SCAN_FILE_BYTES = 512 * 1024 * 1024;
const MAX_DECOMPRESSED_BYTES = 256 * 1024 * 1024;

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

function pushPatternHits(filePath, text, hits) {
  for (let index = 0; index < PATTERNS.length; index += 1) {
    if (text.includes(PATTERNS[index])) {
      hits.push({ file: filePath, patternIndex: index });
    }
  }
}

function scanDecodedBuffer(filePath, buf, hits) {
  pushPatternHits(filePath, normalizeForSearch(buf.toString("utf8")), hits);
  if (buf.length >= 4 && buf.length % 2 === 0) {
    // Hidden/wide-character source files: decode UTF-16LE in addition to UTF-8.
    pushPatternHits(filePath, normalizeForSearch(buf.toString("utf16le")), hits);
  }
}

function scanBuffer(filePath, buf, hits) {
  scanDecodedBuffer(filePath, buf, hits);
}

function scanZipBuffer(filePath, buf, hits, stats) {
  if (buf.length < 22) return;
  let eocd = -1;
  const minOffset = Math.max(0, buf.length - 22 - 0xffff);
  for (let index = buf.length - 22; index >= minOffset; index -= 1) {
    if (buf.readUInt32LE(index) === 0x06054b50) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) return;
  const entryCount = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  for (let index = 0; index < entryCount; index += 1) {
    if (offset < 0 || offset + 46 > buf.length) break;
    if (buf.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const nameLength = buf.readUInt16LE(offset + 28);
    const extraLength = buf.readUInt16LE(offset + 30);
    const commentLength = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf
      .subarray(offset + 46, Math.min(buf.length, offset + 46 + nameLength))
      .toString("utf8");
    offset += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith("/")) continue;
    if (localOffset < 0 || localOffset + 30 > buf.length) continue;
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) continue;
    const localNameLength = buf.readUInt16LE(localOffset + 26);
    const localExtraLength = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataStart < 0 || dataEnd > buf.length) continue;
    const compressed = buf.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) {
      if (compressed.byteLength > MAX_DECOMPRESSED_BYTES) {
        stats.skippedLarge += 1;
        continue;
      }
      data = compressed;
    } else if (method === 8) {
      try {
        data = zlib.inflateRawSync(compressed, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
      } catch (err) {
        if (err && err.code === "ERR_BUFFER_TOO_LARGE") {
          stats.skippedLarge += 1;
        }
        continue;
      }
      if (data.byteLength > MAX_DECOMPRESSED_BYTES) {
        stats.skippedLarge += 1;
        continue;
      }
    } else {
      continue;
    }
    scanBuffer(`${filePath}#${name}`, data, hits);
  }
}

function scanArchiveBuffer(filePath, buf, hits, stats) {
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    let decompressed;
    try {
      decompressed = zlib.gunzipSync(buf, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
    } catch (err) {
      if (err && err.code === "ERR_BUFFER_TOO_LARGE") {
        stats.skippedLarge += 1;
        return;
      }
      throw err;
    }
    scanBuffer(filePath, decompressed, hits);
    return;
  }
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b) {
    scanBuffer(filePath, buf, hits);
    scanZipBuffer(filePath, buf, hits, stats);
    return;
  }
  scanBuffer(filePath, buf, hits);
}

async function detectArchiveKind(filePath) {
  const handle = await fsp.open(filePath, "r");
  try {
    const header = Buffer.alloc(4);
    const { bytesRead } = await handle.read(header, 0, 4, 0);
    if (bytesRead >= 2 && header[0] === 0x1f && header[1] === 0x8b) return "gzip";
    if (bytesRead >= 4 && header[0] === 0x50 && header[1] === 0x4b) return "zip";
    return "plain";
  } finally {
    await handle.close();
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
      scanBuffer(filePath, combined, hits);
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
    if (stat.size > MAX_SCAN_FILE_BYTES) {
      stats.skippedLarge += 1;
      return;
    }
    const archiveKind = await detectArchiveKind(filePath);
    if (archiveKind !== "plain") {
      const buf = await fsp.readFile(filePath);
      scanArchiveBuffer(filePath, buf, hits, stats);
    } else if (stat.size > STREAM_THRESHOLD_BYTES) {
      await scanFileStreamed(filePath, hits);
    } else {
      const buf = await fsp.readFile(filePath);
      scanBuffer(filePath, buf, hits);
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
