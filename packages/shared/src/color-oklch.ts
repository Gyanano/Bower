import { BowerError } from "./errors.js";

export interface LinearRgbColor {
  r: number;
  g: number;
  b: number;
}

export interface SrgbColor {
  r: number;
  g: number;
  b: number;
}

export interface OklabColor {
  L: number;
  a: number;
  b: number;
}

export interface OklchColor {
  L: number;
  C: number;
  H: number;
}

const EPSILON = 1e-7;

function cleanZero(value: number): number {
  return Object.is(value, -0) || Math.abs(value) < 1e-12 ? 0 : value;
}

export function normalizeHue(hue: number): number {
  if (!Number.isFinite(hue)) {
    return 0;
  }
  const mod = ((hue % 360) + 360) % 360;
  return cleanZero(mod >= 359.9999 ? 0 : mod);
}

export function srgbChannelToLinear(channel01: number): number {
  if (channel01 <= 0.04045) {
    return channel01 / 12.92;
  }
  return ((channel01 + 0.055) / 1.055) ** 2.4;
}

export function linearChannelToSrgb(linear: number): number {
  if (linear <= 0.0031308) {
    return 12.92 * linear;
  }
  return 1.055 * linear ** (1 / 2.4) - 0.055;
}

export function srgbToLinearRgb(srgb: SrgbColor): LinearRgbColor {
  return {
    r: srgbChannelToLinear(srgb.r),
    g: srgbChannelToLinear(srgb.g),
    b: srgbChannelToLinear(srgb.b),
  };
}

export function linearRgbToSrgb(linear: LinearRgbColor): SrgbColor {
  return {
    r: Math.min(1, Math.max(0, linearChannelToSrgb(Math.min(1, Math.max(0, linear.r))))),
    g: Math.min(1, Math.max(0, linearChannelToSrgb(Math.min(1, Math.max(0, linear.g))))),
    b: Math.min(1, Math.max(0, linearChannelToSrgb(Math.min(1, Math.max(0, linear.b))))),
  };
}

export function isInSrgbGamut(linear: LinearRgbColor, tolerance = EPSILON): boolean {
  return (
    linear.r >= -tolerance &&
    linear.r <= 1 + tolerance &&
    linear.g >= -tolerance &&
    linear.g <= 1 + tolerance &&
    linear.b >= -tolerance &&
    linear.b <= 1 + tolerance
  );
}

export function linearRgbToOklab(linear: LinearRgbColor): OklabColor {
  const l = 0.4122214708 * linear.r + 0.5363325363 * linear.g + 0.0514459929 * linear.b;
  const m = 0.2119034982 * linear.r + 0.6806995451 * linear.g + 0.1073969566 * linear.b;
  const s = 0.0883024619 * linear.r + 0.2817188376 * linear.g + 0.6299787005 * linear.b;

  const lRoot = Math.cbrt(l);
  const mRoot = Math.cbrt(m);
  const sRoot = Math.cbrt(s);

  return {
    L: cleanZero(0.2104542553 * lRoot + 0.793617785 * mRoot - 0.0040720468 * sRoot),
    a: cleanZero(1.9779984951 * lRoot - 2.428592205 * mRoot + 0.4505937099 * sRoot),
    b: cleanZero(0.0259040371 * lRoot + 0.7827717662 * mRoot - 0.808675766 * sRoot),
  };
}

export function oklabToLinearRgb(oklab: OklabColor): LinearRgbColor {
  const lRoot = oklab.L + 0.3963377774 * oklab.a + 0.2158037573 * oklab.b;
  const mRoot = oklab.L - 0.1055613458 * oklab.a - 0.0638541728 * oklab.b;
  const sRoot = oklab.L - 0.0894841775 * oklab.a - 1.291485548 * oklab.b;

  const l = lRoot * lRoot * lRoot;
  const m = mRoot * mRoot * mRoot;
  const s = sRoot * sRoot * sRoot;

  return {
    r: 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  };
}

export function oklabToOklch(oklab: OklabColor): OklchColor {
  const chroma = Math.hypot(oklab.a, oklab.b);
  if (chroma < 1e-6) {
    return {
      L: cleanZero(Math.min(1, Math.max(0, oklab.L))),
      C: 0,
      H: 0,
    };
  }
  const hue = normalizeHue((Math.atan2(oklab.b, oklab.a) * 180) / Math.PI);
  return {
    L: cleanZero(Math.min(1, Math.max(0, oklab.L))),
    C: cleanZero(chroma),
    H: hue,
  };
}

export function oklchToOklab(oklch: OklchColor): OklabColor {
  const rad = (normalizeHue(oklch.H) * Math.PI) / 180;
  const c = Math.max(0, oklch.C);
  return {
    L: cleanZero(oklch.L),
    a: cleanZero(c * Math.cos(rad)),
    b: cleanZero(c * Math.sin(rad)),
  };
}

export function srgbToOklab(srgb: SrgbColor): OklabColor {
  return linearRgbToOklab(srgbToLinearRgb(srgb));
}

export function srgb255ToOklab(r: number, g: number, b: number): OklabColor {
  return srgbToOklab({
    r: Math.min(255, Math.max(0, r)) / 255,
    g: Math.min(255, Math.max(0, g)) / 255,
    b: Math.min(255, Math.max(0, b)) / 255,
  });
}

export function srgbToOklch(srgb: SrgbColor): OklchColor {
  return oklabToOklch(srgbToOklab(srgb));
}

export function srgb255ToOklch(r: number, g: number, b: number): OklchColor {
  return oklabToOklch(srgb255ToOklab(r, g, b));
}

/**
 * Clips an OKLCH color into the sRGB gamut via binary search on Chroma while preserving L and H.
 */
export function clampOklchToSrgbGamut(oklch: OklchColor): OklchColor {
  const L = cleanZero(Math.min(1, Math.max(0, oklch.L)));
  const H = normalizeHue(oklch.H);
  const rawC = Math.max(0, oklch.C);

  if (L <= 0) {
    return { L: 0, C: 0, H };
  }
  if (L >= 1) {
    return { L: 1, C: 0, H };
  }
  if (isInSrgbGamut(oklabToLinearRgb(oklchToOklab({ L, C: rawC, H })))) {
    return { L, C: cleanZero(rawC), H };
  }

  let lo = 0;
  let hi = rawC;
  for (let i = 0; i < 32; i += 1) {
    const mid = (lo + hi) / 2;
    const linear = oklabToLinearRgb(oklchToOklab({ L, C: mid, H }));
    if (isInSrgbGamut(linear, 1e-8)) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  return { L, C: cleanZero(lo), H };
}

export function oklchToLinearRgb(oklch: OklchColor): LinearRgbColor {
  const clamped = clampOklchToSrgbGamut(oklch);
  const linear = oklabToLinearRgb(oklchToOklab(clamped));
  return {
    r: Math.min(1, Math.max(0, linear.r)),
    g: Math.min(1, Math.max(0, linear.g)),
    b: Math.min(1, Math.max(0, linear.b)),
  };
}

export function oklchToSrgb(oklch: OklchColor): SrgbColor {
  return linearRgbToSrgb(oklchToLinearRgb(oklch));
}

export function hexToSrgb(hex: string): SrgbColor {
  const trimmed = hex.trim();
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(trimmed);
  if (!match?.[1]) {
    throw new BowerError("VALIDATION_ERROR", `Invalid hex color: "${hex}"`, { color: hex });
  }
  const digits = match[1];
  const normalized =
    digits.length === 3
      ? `${digits[0]}${digits[0]}${digits[1]}${digits[1]}${digits[2]}${digits[2]}`
      : digits;
  const r = Number.parseInt(normalized.slice(0, 2), 16) / 255;
  const g = Number.parseInt(normalized.slice(2, 4), 16) / 255;
  const b = Number.parseInt(normalized.slice(4, 6), 16) / 255;
  return { r, g, b };
}

export function srgbToHex(srgb: SrgbColor): string {
  const toByteHex = (v: number) =>
    Math.min(255, Math.max(0, Math.round(v * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${toByteHex(srgb.r)}${toByteHex(srgb.g)}${toByteHex(srgb.b)}`;
}

export function oklchToHex(oklch: OklchColor): string {
  return srgbToHex(oklchToSrgb(oklch));
}

export function relativeLuminanceFromLinearRgb(linear: LinearRgbColor): number {
  const r = Math.min(1, Math.max(0, linear.r));
  const g = Math.min(1, Math.max(0, linear.g));
  const b = Math.min(1, Math.max(0, linear.b));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function relativeLuminanceFromOklch(oklch: OklchColor): number {
  return relativeLuminanceFromLinearRgb(oklchToLinearRgb(oklch));
}

export function contrastRatioFromLuminance(l1: number, l2: number): number {
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function contrastRatioOklch(a: OklchColor, b: OklchColor): number {
  return contrastRatioFromLuminance(relativeLuminanceFromOklch(a), relativeLuminanceFromOklch(b));
}

export function oklabDistanceSquared(a: OklabColor, b: OklabColor): number {
  const dL = a.L - b.L;
  const da = a.a - b.a;
  const db = a.b - b.b;
  return dL * dL + da * da + db * db;
}

export function oklabDistance(a: OklabColor, b: OklabColor): number {
  return Math.sqrt(oklabDistanceSquared(a, b));
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return cleanZero(rounded);
}

export function formatOklch(oklch: OklchColor): string {
  const L = roundTo(Math.min(1, Math.max(0, oklch.L)), 4);
  const C = roundTo(Math.max(0, oklch.C), 4);
  const H = roundTo(normalizeHue(oklch.H), 1);
  return `oklch(${L} ${C} ${H})`;
}

export function tryParseOklchString(raw: string): OklchColor | null {
  const trimmed = raw.trim();
  const match = /^oklch\(\s*([^\s/)]+)\s+([^\s/)]+)\s+([^\s/)]+)(?:\s*\/\s*([^\s)]+))?\s*\)$/i.exec(
    trimmed,
  );
  if (!match) {
    return null;
  }

  const [, rawL, rawC, rawH] = match;
  if (!rawL || !rawC || !rawH) {
    return null;
  }

  let L: number;
  if (rawL.endsWith("%")) {
    const pct = Number(rawL.slice(0, -1));
    if (!Number.isFinite(pct)) return null;
    L = pct / 100;
  } else {
    L = Number(rawL);
  }
  if (!Number.isFinite(L) || L < 0 || L > 1) {
    return null;
  }

  const C = rawC.toLowerCase() === "none" ? 0 : Number(rawC);
  if (!Number.isFinite(C) || C < 0) {
    return null;
  }

  let H: number;
  const lowerH = rawH.toLowerCase();
  if (lowerH === "none") {
    H = 0;
  } else if (lowerH.endsWith("deg")) {
    H = Number(lowerH.slice(0, -3));
  } else {
    H = Number(rawH);
  }
  if (!Number.isFinite(H)) {
    return null;
  }

  return {
    L: cleanZero(L),
    C: cleanZero(C),
    H: normalizeHue(H),
  };
}

export function parseOklchString(raw: string): OklchColor {
  const parsed = tryParseOklchString(raw);
  if (!parsed) {
    throw new BowerError("VALIDATION_ERROR", `Invalid OKLCH color: "${raw}"`, { color: raw });
  }
  return parsed;
}

export function tryParseColorToOklch(raw: string): OklchColor | null {
  const oklch = tryParseOklchString(raw);
  if (oklch) {
    return oklch;
  }
  const trimmed = raw.trim();
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(trimmed)) {
    return srgbToOklch(hexToSrgb(trimmed));
  }
  return null;
}

export function parseColorToOklch(raw: string): OklchColor {
  const parsed = tryParseColorToOklch(raw);
  if (!parsed) {
    throw new BowerError("VALIDATION_ERROR", `Unsupported color format: "${raw}"`, {
      color: raw,
    });
  }
  return parsed;
}

function meetsFormattedContrast(
  fg: OklchColor,
  bg: OklchColor,
  minRatio: number,
): { ok: boolean; clamped: OklchColor; ratio: number } {
  const clamped = clampOklchToSrgbGamut(fg);
  const parsedFormatted = parseOklchString(formatOklch(clamped));
  const ratio = contrastRatioOklch(parsedFormatted, bg);
  return {
    ok: ratio >= minRatio,
    clamped,
    ratio,
  };
}

/**
 * Adjusts foreground OKLCH Lightness while preserving Hue and clamping Chroma to the sRGB gamut
 * until the WCAG 2.1 contrast ratio against `bg` reaches at least `minRatio` (default 4.5).
 */
export function adjustLightnessForContrast(
  fg: OklchColor,
  bg: OklchColor,
  minRatio = 4.5,
): OklchColor {
  const initial = meetsFormattedContrast(fg, bg, minRatio);
  if (initial.ok) {
    return initial.clamped;
  }

  const darkerEdge = clampOklchToSrgbGamut({ L: 0, C: fg.C, H: fg.H });
  const lighterEdge = clampOklchToSrgbGamut({ L: 1, C: fg.C, H: fg.H });
  const darkerEdgeRatio = contrastRatioOklch(darkerEdge, bg);
  const lighterEdgeRatio = contrastRatioOklch(lighterEdge, bg);

  const canDark = darkerEdgeRatio >= minRatio;
  const canLight = lighterEdgeRatio >= minRatio;

  const solveDark = (): OklchColor => {
    let lo = 0;
    let hi = Math.min(1, Math.max(0, fg.L));
    for (let i = 0; i < 32; i += 1) {
      const mid = (lo + hi) / 2;
      const cand = clampOklchToSrgbGamut({ L: mid, C: fg.C, H: fg.H });
      if (contrastRatioOklch(cand, bg) >= minRatio) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    let candidate = clampOklchToSrgbGamut({ L: lo, C: fg.C, H: fg.H });
    for (let step = 0; step < 30; step += 1) {
      const check = meetsFormattedContrast(candidate, bg, minRatio);
      if (check.ok || candidate.L <= 0) {
        return check.clamped;
      }
      candidate = { L: Math.max(0, candidate.L - 0.0005), C: fg.C, H: fg.H };
    }
    return clampOklchToSrgbGamut(candidate);
  };

  const solveLight = (): OklchColor => {
    let lo = Math.min(1, Math.max(0, fg.L));
    let hi = 1;
    for (let i = 0; i < 32; i += 1) {
      const mid = (lo + hi) / 2;
      const cand = clampOklchToSrgbGamut({ L: mid, C: fg.C, H: fg.H });
      if (contrastRatioOklch(cand, bg) >= minRatio) {
        hi = mid;
      } else {
        lo = mid;
      }
    }
    let candidate = clampOklchToSrgbGamut({ L: hi, C: fg.C, H: fg.H });
    for (let step = 0; step < 30; step += 1) {
      const check = meetsFormattedContrast(candidate, bg, minRatio);
      if (check.ok || candidate.L >= 1) {
        return check.clamped;
      }
      candidate = { L: Math.min(1, candidate.L + 0.0005), C: fg.C, H: fg.H };
    }
    return clampOklchToSrgbGamut(candidate);
  };

  if (canDark && canLight) {
    const darkCandidate = solveDark();
    const lightCandidate = solveLight();
    return Math.abs(darkCandidate.L - fg.L) <= Math.abs(lightCandidate.L - fg.L)
      ? darkCandidate
      : lightCandidate;
  }
  if (canDark) {
    return solveDark();
  }
  if (canLight) {
    return solveLight();
  }
  return darkerEdgeRatio >= lighterEdgeRatio ? darkerEdge : lighterEdge;
}

const DISPLAY_HEX_CACHE_MAX = 2048;
const displayHexCache = new Map<string, string>();

/**
 * Converts an OKLCH or hex color string into a clamped sRGB `#rrggbb` string for display.
 */
export function oklchToDisplayHex(raw: string): string {
  const cached = displayHexCache.get(raw);
  if (cached !== undefined) {
    return cached;
  }

  const parsed = tryParseColorToOklch(raw);
  const resolved = parsed
    ? oklchToHex(parsed)
    : /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw.trim())
      ? raw.trim()
      : "#8E8E93";

  if (displayHexCache.size >= DISPLAY_HEX_CACHE_MAX) {
    const oldestKey = displayHexCache.keys().next().value;
    if (oldestKey !== undefined) {
      displayHexCache.delete(oldestKey);
    }
  }
  displayHexCache.set(raw, resolved);
  return resolved;
}

/**
 * Converts a palette of OKLCH color strings into display hex strings while preserving order.
 */
export function paletteOklchToDisplayHex(paletteOklch: readonly string[]): string[] {
  return paletteOklch.map((swatch) => oklchToDisplayHex(swatch));
}
