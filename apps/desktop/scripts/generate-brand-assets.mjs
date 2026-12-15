import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(desktopDir, "../..");

const OBSIDIAN = "#09090B";
const WARM_WHITE = "#F3F2ED";

const PATHS_64 = [
  "M32.5 17.5 L43.5 5.5 L54.5 9.8 L60.0 17.2 L46.8 23.2 Z",
  "M31.8 21.0 L35.6 22.3 L35.6 50.8 L4.0 60.5 Z",
  "M39.0 23.5 L50.6 27.4 L54.0 39.0 L39.0 60.0 Z",
];

const PATHS_16 = [
  "M8.1 4.4 L10.9 1.4 L13.6 2.5 L15.1 4.3 L11.7 5.8 Z",
  "M7.9 5.3 L8.9 5.6 L8.9 12.8 L1.0 15.2 Z",
  "M9.8 5.9 L12.7 6.9 L13.6 9.8 L9.8 15.1 Z",
];

function pathMarkup(paths) {
  return paths.map((d) => `<path d="${d}"/>`).join("");
}

function svgDocument({ size, pixel = false }) {
  if (pixel) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="${size}" height="${size}" shape-rendering="crispEdges"><rect width="16" height="16" rx="3" fill="${OBSIDIAN}"/><g fill="${WARM_WHITE}">${pathMarkup(PATHS_16)}</g></svg>`;
  }
  const scale = 6;
  const offset = 64;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="${size}" height="${size}"><rect x="28" y="28" width="456" height="456" rx="104" fill="${OBSIDIAN}"/><g transform="translate(${offset} ${offset}) scale(${scale})" fill="${WARM_WHITE}">${pathMarkup(PATHS_64)}</g></svg>`;
}

async function renderPngBuffer(size, { pixel = size === 16 } = {}) {
  const svg = svgDocument({ size, pixel });
  return sharp(Buffer.from(svg)).png({ compressionLevel: 9, effort: 10 }).toBuffer();
}

async function renderRgba(size) {
  const svg = svgDocument({ size, pixel: size === 16 });
  const { data, info } = await sharp(Buffer.from(svg))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.width !== size || info.height !== size || info.channels !== 4) {
    throw new Error(
      `Unexpected raster shape for ${size}px: ${info.width}x${info.height}x${info.channels}`,
    );
  }
  return data;
}

function buildDib(rgba, size) {
  const header = Buffer.alloc(40);
  const rowStride = Math.ceil(size / 32) * 4;
  const xorSize = size * size * 4;
  const andSize = rowStride * size;
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(0, 16);
  header.writeUInt32LE(xorSize + andSize, 20);

  const xor = Buffer.alloc(xorSize);
  const and = Buffer.alloc(andSize);
  for (let y = 0; y < size; y += 1) {
    const srcY = size - 1 - y;
    const dstRow = y * size * 4;
    const andRow = y * rowStride;
    for (let x = 0; x < size; x += 1) {
      const src = (srcY * size + x) * 4;
      const r = rgba[src];
      const g = rgba[src + 1];
      const b = rgba[src + 2];
      const a = rgba[src + 3];
      const dst = dstRow + x * 4;
      xor[dst] = b;
      xor[dst + 1] = g;
      xor[dst + 2] = r;
      xor[dst + 3] = a;
      if (a < 128) {
        and[andRow + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  return Buffer.concat([header, xor, and]);
}

function buildIco(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  const entries = [];
  const payloads = [];
  let offset = 6 + frames.length * 16;
  for (const frame of frames) {
    const entry = Buffer.alloc(16);
    entry[0] = frame.size >= 256 ? 0 : frame.size;
    entry[1] = frame.size >= 256 ? 0 : frame.size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(frame.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    payloads.push(frame.data);
    offset += frame.data.length;
  }
  return Buffer.concat([header, ...entries, ...payloads]);
}

async function createIcoFrame(size) {
  if (size >= 256) {
    return { size, data: await renderPngBuffer(size, { pixel: false }) };
  }
  const rgba = await renderRgba(size);
  return { size, data: buildDib(rgba, size) };
}

async function createIco(sizes) {
  const frames = [];
  for (const size of sizes) {
    frames.push(await createIcoFrame(size));
  }
  return buildIco(frames);
}

function buildIcns(pngBySize) {
  const entries = [
    ["icp4", 16],
    ["icp5", 32],
    ["icp6", 64],
    ["ic07", 128],
    ["ic08", 256],
    ["ic09", 512],
    ["ic10", 1024],
    ["ic11", 32],
    ["ic12", 64],
    ["ic13", 256],
    ["ic14", 512],
  ];
  const chunks = [];
  let total = 8;
  for (const [type, size] of entries) {
    const data = pngBySize.get(size);
    if (!data) {
      throw new Error(`Missing PNG for ICNS chunk ${type} (${size}px)`);
    }
    const head = Buffer.alloc(8);
    head.write(type, 0, 4, "ascii");
    head.writeUInt32BE(8 + data.length, 4);
    chunks.push(head, data);
    total += 8 + data.length;
  }
  const header = Buffer.alloc(8);
  header.write("icns", 0, 4, "ascii");
  header.writeUInt32BE(total, 4);
  return Buffer.concat([header, ...chunks]);
}

const SVG_FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16" shape-rendering="crispEdges"><title>Bower</title><rect width="16" height="16" rx="3" fill="${OBSIDIAN}"/><g fill="${WARM_WHITE}">${pathMarkup(PATHS_16)}</g></svg>\n`;

function writeFile(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, data);
  const size = Buffer.isBuffer(data) ? data.length : Buffer.byteLength(data);
  console.log(`${path.relative(repoRoot, filePath)} (${size} B)`);
}

async function main() {
  const desktopResources = path.join(desktopDir, "resources");
  const desktopIconsDir = path.join(desktopResources, "icons");

  const pngCache = new Map();
  const pngFor = async (size) => {
    if (!pngCache.has(size)) {
      pngCache.set(size, await renderPngBuffer(size, { pixel: size === 16 }));
    }
    return pngCache.get(size);
  };

  for (const size of [16, 32, 48, 64, 128, 256, 512]) {
    writeFile(path.join(desktopIconsDir, `icon-${size}.png`), await pngFor(size));
  }
  writeFile(path.join(desktopResources, "icon.png"), await pngFor(512));

  const icoSizes = [16, 32, 48, 64, 128, 256];
  const icoFrames = [];
  for (const size of icoSizes) {
    icoFrames.push(await createIcoFrame(size));
  }
  writeFile(path.join(desktopResources, "icon.ico"), buildIco(icoFrames));

  const icnsPngs = new Map();
  for (const size of [16, 32, 64, 128, 256, 512, 1024]) {
    icnsPngs.set(size, await pngFor(size));
  }
  writeFile(path.join(desktopResources, "icon.icns"), buildIcns(icnsPngs));

  const rendererPublic = path.join(desktopDir, "src", "renderer", "public");
  writeFile(path.join(rendererPublic, "favicon.svg"), SVG_FAVICON);
  writeFile(path.join(rendererPublic, "favicon.ico"), await createIco([16, 32, 48]));

  const extensionIcons = path.join(repoRoot, "browser-extension", "icons");
  for (const size of [16, 32, 48, 128]) {
    writeFile(path.join(extensionIcons, `icon-${size}.png`), await pngFor(size));
  }
  writeFile(path.join(extensionIcons, "favicon.svg"), SVG_FAVICON);

  const docsPublic = path.join(repoRoot, "docs", "public");
  writeFile(path.join(docsPublic, "logo.png"), await pngFor(128));
  writeFile(path.join(docsPublic, "favicon.png"), await pngFor(32));
  writeFile(path.join(docsPublic, "favicon.ico"), await createIco([16, 32, 48]));
}

await main();
