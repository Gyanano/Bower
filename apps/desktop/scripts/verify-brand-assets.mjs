import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(desktopDir, "../..");

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Brand asset verification failed: ${message}`);
  }
}

function pngSize(buffer, label) {
  assert(
    buffer.length >= 24 &&
      buffer.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" &&
      buffer.subarray(12, 16).toString("ascii") === "IHDR",
    `${label} is not a valid PNG`,
  );
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function verifyPng(filePath, expectedSize) {
  const buffer = fs.readFileSync(filePath);
  const { width, height } = pngSize(buffer, filePath);
  assert(
    width === expectedSize && height === expectedSize,
    `${filePath} is ${width}x${height}, expected ${expectedSize}x${expectedSize}`,
  );
  console.log(`PNG ${path.relative(repoRoot, filePath)}: ${width}x${height} (${buffer.length} B)`);
}

function parseIco(filePath) {
  const buffer = fs.readFileSync(filePath);
  assert(buffer.length >= 6, `${filePath} is too small for ICO header`);
  assert(
    buffer.readUInt16LE(0) === 0 && buffer.readUInt16LE(2) === 1,
    `${filePath} bad ICO header`,
  );
  const count = buffer.readUInt16LE(4);
  const frames = [];
  for (let i = 0; i < count; i += 1) {
    const entryOffset = 6 + i * 16;
    const width = buffer[entryOffset] === 0 ? 256 : buffer[entryOffset];
    const height = buffer[entryOffset + 1] === 0 ? 256 : buffer[entryOffset + 1];
    const bytes = buffer.readUInt32LE(entryOffset + 8);
    const offset = buffer.readUInt32LE(entryOffset + 12);
    assert(offset + bytes <= buffer.length, `${filePath} frame ${width} exceeds file bounds`);
    const data = buffer.subarray(offset, offset + bytes);
    if (data.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") {
      const parsed = pngSize(data, `${filePath} frame ${width}`);
      assert(parsed.width === width && parsed.height === height, `${filePath} PNG frame mismatch`);
      frames.push({ width, height, format: "PNG", bytes });
    } else {
      assert(data.readUInt32LE(0) === 40, `${filePath} frame ${width} bad DIB header`);
      const dibWidth = data.readInt32LE(4);
      const dibHeight = Math.abs(data.readInt32LE(8)) / 2;
      assert(dibWidth === width && dibHeight === height, `${filePath} DIB frame mismatch`);
      assert(data.readUInt16LE(14) === 32, `${filePath} frame ${width} is not 32bpp`);
      frames.push({ width, height, format: "DIB", bytes });
    }
  }
  return frames;
}

function verifyIco(filePath, expectedSizes) {
  const frames = parseIco(filePath);
  const sizes = frames.map((frame) => frame.width);
  assert(
    JSON.stringify(sizes) === JSON.stringify(expectedSizes),
    `${filePath} frames ${sizes.join(",")} != ${expectedSizes.join(",")}`,
  );
  console.log(
    `ICO ${path.relative(repoRoot, filePath)}: ${frames
      .map((frame) => `${frame.width}x${frame.height}/${frame.format}`)
      .join(", ")} (${fs.statSync(filePath).size} B)`,
  );
}

function verifyIcns(filePath, expectedSizes) {
  const buffer = fs.readFileSync(filePath);
  assert(buffer.length >= 8, `${filePath} too small for ICNS`);
  assert(buffer.subarray(0, 4).toString("ascii") === "icns", `${filePath} missing icns magic`);
  assert(buffer.readUInt32BE(4) === buffer.length, `${filePath} ICNS length field mismatch`);
  const chunks = [];
  let offset = 8;
  while (offset < buffer.length) {
    assert(offset + 8 <= buffer.length, `${filePath} truncated chunk header at ${offset}`);
    const type = buffer.subarray(offset, offset + 4).toString("ascii");
    const length = buffer.readUInt32BE(offset + 4);
    assert(length >= 8 && offset + length <= buffer.length, `${filePath} invalid chunk ${type}`);
    const data = buffer.subarray(offset + 8, offset + length);
    const { width, height } = pngSize(data, `${filePath} chunk ${type}`);
    assert(width === height, `${filePath} chunk ${type} is not square`);
    chunks.push({ type, size: width });
    offset += length;
  }
  const sizes = new Set(chunks.map((chunk) => chunk.size));
  for (const size of expectedSizes) {
    assert(sizes.has(size), `${filePath} missing ${size}px icon chunk`);
  }
  console.log(
    `ICNS ${path.relative(repoRoot, filePath)}: ${chunks
      .map((chunk) => `${chunk.type}=${chunk.size}`)
      .join(", ")} (${buffer.length} B)`,
  );
}

function verifySvg(filePath) {
  const source = fs.readFileSync(filePath, "utf8");
  assert(
    source.includes('viewBox="0 0 16 16"'),
    `${filePath} must use the 16x16 pixel-optimized viewBox`,
  );
  assert(source.includes("M8.1 4.4 L10.9 1.4"), `${filePath} missing official P2 pixel path`);
  assert(!/<(?:path|rect)[^>]*(?:C|c)[0-9 .-]+/u.test(source), `${filePath} must have 0 curves`);
  console.log(
    `SVG ${path.relative(repoRoot, filePath)}: 16x16 pixel-optimized P2 (${source.length} B)`,
  );
}

const desktopResources = path.join(desktopDir, "resources");
verifyIco(path.join(desktopResources, "icon.ico"), [16, 32, 48, 64, 128, 256]);
verifyIcns(path.join(desktopResources, "icon.icns"), [16, 32, 64, 128, 256, 512, 1024]);
for (const size of [64, 128, 256, 512]) {
  verifyPng(path.join(desktopResources, "icons", `icon-${size}.png`), size);
}
verifyPng(path.join(desktopResources, "icon.png"), 512);

for (const size of [16, 32, 48, 128]) {
  verifyPng(path.join(repoRoot, "browser-extension", "icons", `icon-${size}.png`), size);
}
verifySvg(path.join(repoRoot, "browser-extension", "icons", "favicon.svg"));
verifySvg(path.join(desktopDir, "src", "renderer", "public", "favicon.svg"));
verifyIco(path.join(desktopDir, "src", "renderer", "public", "favicon.ico"), [16, 32, 48]);

verifyPng(path.join(repoRoot, "docs", "public", "logo.png"), 128);
verifyPng(path.join(repoRoot, "docs", "public", "favicon.png"), 32);
verifyIco(path.join(repoRoot, "docs", "public", "favicon.ico"), [16, 32, 48]);

console.log("Brand assets verified successfully.");
