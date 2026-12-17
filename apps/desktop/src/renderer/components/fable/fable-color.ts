/* Fable color engine: oklch wheel, signatures and palette matching (ported from the Fable 5.2 prototype). */

export interface Oklch {
  l: number;
  c: number;
  h: number;
}

export const clamp = (v: number, lo = 0, hi = 1): number => Math.min(hi, Math.max(lo, v));
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const cx = (...names: Array<string | false | null | undefined>): string =>
  names.filter(Boolean).join(" ");

export const toLinear = (c: number): number =>
  c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
export const toGamma = (c: number): number =>
  c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;

export const hexToRgb = (hex: string): [number, number, number] => {
  const clean = hex.replace("#", "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean.padEnd(6, "0").slice(0, 6);
  return [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16) / 255) as [
    number,
    number,
    number,
  ];
};

export const rgbToHex = (rgb: readonly number[]): string =>
  `#${rgb
    .map((v) =>
      Math.round(clamp(v) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")
    .toUpperCase()}`;

export function rgbToOklab([r, g, b]: readonly [number, number, number]): [number, number, number] {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function oklabToLinear([L, a, b]: readonly [number, number, number]): [
  number,
  number,
  number,
] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

export const hexToOklch = (hex: string): Oklch => {
  const [L, a, b] = rgbToOklab(hexToRgb(hex));
  return {
    l: L,
    c: Math.hypot(a, b),
    h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360,
  };
};

/** The most chromatic sRGB point for each hue: sampled around the RGB ring then interpolated. */
const CUSP: ReadonlyArray<readonly [number, number]> = (() => {
  const ring = Array.from({ length: 1440 }, (_, i) => {
    const x = i / 240;
    const f = (n: number) => clamp(Math.abs(((x + n) % 6) - 3) - 1);
    const [l, a, b] = rgbToOklab([f(0), f(4), f(2)]);
    return { l, c: Math.hypot(a, b), h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 };
  }).sort((p, q) => p.h - q.h);
  return Array.from({ length: 361 }, (_, h) => {
    const q = ring.find((s) => s.h >= h) ?? ring[0]!;
    const p = ring[(ring.indexOf(q) - 1 + ring.length) % ring.length]!;
    const t = q.h > p.h ? (h - p.h) / (q.h - p.h) : 0;
    return [lerp(p.l, q.l, t), lerp(p.c, q.c, t)] as const;
  });
})();

export const cuspAt = (h: number): { l: number; c: number } => {
  const wrapped = ((h % 360) + 360) % 360;
  const i = Math.floor(wrapped);
  const t = wrapped - i;
  const p = CUSP[i] ?? CUSP[0]!;
  const q = CUSP[i + 1] ?? p;
  return { l: lerp(p[0], q[0], t), c: lerp(p[1], q[1], t) };
};

/** Out-of-sRGB values only lower chroma, never alter lightness or hue. */
export function oklchToHex(l: number, c: number, h: number): string {
  const rad = (h * Math.PI) / 180;
  for (let k = c; k >= 0; k -= 0.004) {
    const lin = oklabToLinear([l, k * Math.cos(rad), k * Math.sin(rad)]);
    if (lin.every((v) => v >= -0.0005 && v <= 1.0005)) {
      return rgbToHex(lin.map((v) => toGamma(clamp(v))));
    }
  }
  return rgbToHex(oklabToLinear([l, 0, 0]).map((v) => toGamma(clamp(v))));
}

/** Wheel plane position: radius is chroma relative to that hue's cusp, centre is neutral. */
export const wheelPoint = (c: number, h: number): [number, number] => {
  const r = clamp(c / cuspAt(h).c);
  const a = (h * Math.PI) / 180;
  return [r * Math.cos(a), r * Math.sin(a)];
};

export const WHEEL = 216;
export const DEFAULT_TOLERANCE = 0.25;

export const wheelRadius = (c: number, h: number): number => clamp(c / cuspAt(h).c);
export const wheelXY = (c: number, h: number): [number, number] => {
  const [x, y] = wheelPoint(c, h);
  return [(WHEEL / 2) * (1 + x), (WHEEL / 2) * (1 - y)];
};
const wheelLight = (r: number, cusp: { l: number; c: number }): number => lerp(0.8, cusp.l, r);
export const wheelColor = ({ c, h }: { c: number; h: number }): string =>
  oklchToHex(wheelLight(wheelRadius(c, h), cuspAt(h)), c, h);

let wheelImage: ImageData | null = null;
export function paintWheel(cv: HTMLCanvasElement): void {
  const n = WHEEL * 2;
  cv.width = cv.height = n;
  if (!wheelImage || wheelImage.width !== n) {
    wheelImage = new ImageData(n, n);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const dx = (x - n / 2) / (n / 2);
        const dy = (n / 2 - y) / (n / 2);
        const r = Math.hypot(dx, dy);
        const i = (y * n + x) * 4;
        if (r > 1) continue;
        const h = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
        const cusp = cuspAt(h);
        const rgb = oklabToLinear([wheelLight(r, cusp), dx * cusp.c, dy * cusp.c]).map(
          (v) => toGamma(clamp(v)) * 255,
        );
        wheelImage.data.set([...rgb, 255 * clamp(((1 - r) * n) / 2)], i);
      }
    }
  }
  cv.getContext("2d")?.putImageData(wheelImage, 0, 0);
}

export interface PaletteEntry {
  hex: string;
  oklch: Oklch;
  share: number;
}

export interface ColorSignature extends Oklch {
  hex: string;
  neutral?: boolean;
}

/** Real palette signature: dominant weighted swatch, neutral fallback to the first swatch. */
export function signatureFromPalette(palette: readonly PaletteEntry[]): ColorSignature {
  let best: (Oklch & { hex: string; score: number }) | null = null;
  for (const entry of palette) {
    const oklch = entry.oklch;
    const score = oklch.c * Math.max(entry.share, 0.02) ** 0.42;
    if (!best || score > best.score) {
      best = { ...oklch, hex: entry.hex, score };
    }
  }
  if (!best) {
    return { l: 0.5, c: 0, h: 0, hex: "#8C929A", neutral: true };
  }
  if (best.c < 0.03) {
    const first = palette[0];
    return {
      ...(first?.oklch ?? best),
      hex: first?.hex ?? best.hex,
      neutral: true,
    };
  }
  return { l: best.l, c: best.c, h: best.h, hex: best.hex };
}

export interface ColorPick {
  h: number;
  c: number;
  tol: number;
}

/** Color wheel filter: a swatch is inside the circle when its wheel-plane distance <= tolerance. */
export function colorMatch(
  palette: readonly PaletteEntry[],
  pick: ColorPick,
  signature: ColorSignature,
): { hex: string; c: number; h: number; d: number; score: number } | null {
  const [px, py] = wheelPoint(pick.c, pick.h);
  const main = signature.hex;
  let hit: { hex: string; c: number; h: number; d: number; score: number } | null = null;
  for (const entry of palette) {
    const { c, h } = entry.oklch;
    if (entry.hex !== main && (c < 0.03 || entry.share < 0.06)) continue;
    const [x, y] = wheelPoint(c, h);
    const d = Math.hypot(x - px, y - py);
    if (d > pick.tol) continue;
    const score = Math.max(entry.share, entry.hex === main ? 0.1 : 0) * (1 - d / pick.tol / 2);
    if (!hit || d < hit.d) {
      hit = { hex: entry.hex, c, h, d, score };
    } else {
      hit.score += score;
    }
  }
  return hit;
}
