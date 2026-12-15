import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const desktopDir = path.resolve(import.meta.dirname, "../../..");
const repoRoot = path.resolve(desktopDir, "../..");

function pngDimensions(buffer: Buffer): { width: number; height: number } {
  expect(buffer.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(buffer.subarray(12, 16).toString("ascii")).toBe("IHDR");
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function icoFrameSizes(filePath: string): number[] {
  const buffer = fs.readFileSync(filePath);
  expect(buffer.readUInt16LE(0)).toBe(0);
  expect(buffer.readUInt16LE(2)).toBe(1);
  const count = buffer.readUInt16LE(4);
  const sizes: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const entryOffset = 6 + i * 16;
    const rawWidth = buffer[entryOffset] ?? 0;
    const rawHeight = buffer[entryOffset + 1] ?? 0;
    const width = rawWidth === 0 ? 256 : rawWidth;
    const height = rawHeight === 0 ? 256 : rawHeight;
    expect(width).toBe(height);
    const bytes = buffer.readUInt32LE(entryOffset + 8);
    const offset = buffer.readUInt32LE(entryOffset + 12);
    expect(offset + bytes).toBeLessThanOrEqual(buffer.length);
    const data = buffer.subarray(offset, offset + bytes);
    if (data.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") {
      expect(pngDimensions(data).width).toBe(width);
    } else {
      expect(data.readUInt32LE(0)).toBe(40);
      expect(data.readInt32LE(4)).toBe(width);
      expect(Math.abs(data.readInt32LE(8))).toBe(height * 2);
    }
    sizes.push(width);
  }
  return sizes;
}

describe("official P2 brand assets", () => {
  it("ships desktop ICO with 16/32/48/64/128/256 frames, valid ICNS chunks, and exact PNG sizes", () => {
    const resources = path.join(desktopDir, "resources");
    expect(icoFrameSizes(path.join(resources, "icon.ico"))).toEqual([16, 32, 48, 64, 128, 256]);

    const icns = fs.readFileSync(path.join(resources, "icon.icns"));
    expect(icns.subarray(0, 4).toString("ascii")).toBe("icns");
    expect(icns.readUInt32BE(4)).toBe(icns.length);
    const chunks: string[] = [];
    let offset = 8;
    while (offset < icns.length) {
      const type = icns.subarray(offset, offset + 4).toString("ascii");
      const length = icns.readUInt32BE(offset + 4);
      expect(length).toBeGreaterThanOrEqual(8);
      expect(offset + length).toBeLessThanOrEqual(icns.length);
      expect(pngDimensions(icns.subarray(offset + 8, offset + length)).width).toBeGreaterThan(0);
      chunks.push(type);
      offset += length;
    }
    expect(chunks).toEqual([
      "icp4",
      "icp5",
      "icp6",
      "ic07",
      "ic08",
      "ic09",
      "ic10",
      "ic11",
      "ic12",
      "ic13",
      "ic14",
    ]);

    for (const size of [64, 128, 256, 512]) {
      const buffer = fs.readFileSync(path.join(resources, "icons", `icon-${size}.png`));
      expect(pngDimensions(buffer)).toEqual({ width: size, height: size });
    }
    expect(pngDimensions(fs.readFileSync(path.join(resources, "icon.png")))).toEqual({
      width: 512,
      height: 512,
    });

    const builderConfig = fs.readFileSync(path.join(desktopDir, "electron-builder.yml"), "utf8");
    expect(builderConfig).toContain("buildResources: resources");
    expect(builderConfig).toContain("icon: resources/icon.ico");
    expect(builderConfig).toContain("icon: resources/icon.icns");

    const mainSource = fs.readFileSync(path.join(desktopDir, "src", "main", "index.ts"), "utf8");
    expect(mainSource).toContain("icon: resolveWindowIconPath()");

    const rendererHtml = fs.readFileSync(
      path.join(desktopDir, "src", "renderer", "index.html"),
      "utf8",
    );
    expect(rendererHtml).toContain('rel="icon"');
    expect(rendererHtml).toContain("favicon.svg");
  });

  it("ships P2 browser extension icons with exact sizes, official SVG brand mark, and slim total size", () => {
    const extensionRoot = path.join(repoRoot, "browser-extension");
    const sizes = [16, 32, 48, 128];
    let iconBytes = 0;
    for (const size of sizes) {
      const buffer = fs.readFileSync(path.join(extensionRoot, "icons", `icon-${size}.png`));
      expect(pngDimensions(buffer)).toEqual({ width: size, height: size });
      iconBytes += buffer.length;
    }
    expect(iconBytes).toBeLessThan(30 * 1024);

    const manifest = JSON.parse(fs.readFileSync(path.join(extensionRoot, "manifest.json"), "utf8"));
    expect(manifest.icons).toEqual({
      16: "icons/icon-16.png",
      32: "icons/icon-32.png",
      48: "icons/icon-48.png",
      128: "icons/icon-128.png",
    });
    expect(manifest.action.default_icon).toEqual(manifest.icons);

    const popup = fs.readFileSync(path.join(extensionRoot, "popup.html"), "utf8");
    expect(popup).toContain('viewBox="0 0 64 64"');
    expect(popup).toContain("M32.5 17.5 L43.5 5.5 L54.5 9.8 L60.0 17.2 L46.8 23.2 Z");
    expect(popup).not.toContain("BowerLogo.png");
    expect(popup).toContain("icons/favicon.svg");

    const faviconSvg = fs.readFileSync(path.join(extensionRoot, "icons", "favicon.svg"), "utf8");
    expect(faviconSvg).toContain('viewBox="0 0 16 16"');
    expect(faviconSvg).toContain("M8.1 4.4 L10.9 1.4");
  });

  it("uses the official P2 mark (currentColor, zero curves) in desktop brand component", () => {
    const brandSource = fs.readFileSync(
      path.join(desktopDir, "src", "renderer", "components", "brand", "bower-mark.tsx"),
      "utf8",
    );
    expect(brandSource).toContain('fill="currentColor"');
    expect(brandSource).toContain("M32.5 17.5 L43.5 5.5 L54.5 9.8 L60.0 17.2 L46.8 23.2 Z");
    expect(brandSource).toContain("M31.8 21.0 L35.6 22.3 L35.6 50.8 L4.0 60.5 Z");
    expect(brandSource).toContain("M39.0 23.5 L50.6 27.4 L54.0 39.0 L39.0 60.0 Z");
    expect(brandSource).not.toMatch(/gradient|<filter/i);
  });
});
