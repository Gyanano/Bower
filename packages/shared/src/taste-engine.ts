import {
  adjustLightnessForContrast,
  clampOklchToSrgbGamut,
  contrastRatioOklch,
  formatOklch,
  type OklchColor,
  parseColorToOklch,
  parseOklchString,
  tryParseColorToOklch,
} from "./color-oklch.js";
import type {
  DesignTokensDtcg,
  DtcgTokenLeaf,
  ElevationScale,
  NeutralWarmth,
  RadiusScale,
  SpacingScale,
  TasteSwatchOverrides,
} from "./schemas.js";
import { DesignTokensDtcgSchema } from "./schemas.js";

export type PolarityMode = "light" | "dark";

export interface DeriveTasteTokensInput {
  paletteOklch?: readonly string[];
  swatchOverrides?: TasteSwatchOverrides;
  spacingScale?: SpacingScale;
  radiusScale?: RadiusScale;
  elevationScale?: ElevationScale;
  neutralWarmth?: NeutralWarmth;
  minContrastRatio?: number;
}

export interface ContrastAuditItem {
  pair: string;
  foregroundToken: string;
  backgroundToken: string;
  foreground: string;
  background: string;
  ratio: number;
  requiredRatio: number;
  passed: boolean;
}

export interface DerivedTasteResult {
  polarity: PolarityMode;
  tokens: DesignTokensDtcg;
  contrastAudit: ContrastAuditItem[];
  cssVariables: string;
}

const DEFAULT_LIGHT_BG: OklchColor = { L: 0.97, C: 0.003, H: 250 };
const DEFAULT_PRIMARY: OklchColor = { L: 0.55, C: 0.19, H: 255 };
const DARK_POLARITY_THRESHOLD = 0.52;
const MAX_NEUTRAL_WARMTH_CHROMA = 0.014;

const WARMTH_PROFILES: Record<NeutralWarmth, { hue: number; chroma: number }> = {
  cool: { hue: 245, chroma: 0.011 },
  neutral: { hue: 250, chroma: 0.003 },
  warm: { hue: 70, chroma: 0.012 },
};

export const RADIUS_TABLE: Record<
  RadiusScale,
  { sm: string; md: string; lg: string; pill: string }
> = {
  sharp: { sm: "2px", md: "4px", lg: "6px", pill: "9999px" },
  restrained: { sm: "6px", md: "10px", lg: "14px", pill: "9999px" },
  soft: { sm: "10px", md: "16px", lg: "22px", pill: "9999px" },
  rounded: { sm: "12px", md: "20px", lg: "28px", pill: "9999px" },
};

const SPACING_MULTIPLIERS: Record<SpacingScale, number> = {
  compact: 0.85,
  balanced: 1.0,
  airy: 1.2,
};

const BASE_SPACING_PX = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
} as const;

function colorLeaf(value: string, description?: string): DtcgTokenLeaf {
  return description
    ? { $value: value, $type: "color", $description: description }
    : { $value: value, $type: "color" };
}

function parsePaletteColors(paletteOklch?: readonly string[]): OklchColor[] {
  if (!paletteOklch) {
    return [];
  }
  const parsed: OklchColor[] = [];
  for (const entry of paletteOklch) {
    const color = tryParseColorToOklch(entry);
    if (color) {
      parsed.push(clampOklchToSrgbGamut(color));
    }
  }
  return parsed;
}

function selectBackgroundSeed(palette: readonly OklchColor[], overrideBg?: string): OklchColor {
  if (overrideBg) {
    return clampOklchToSrgbGamut(parseColorToOklch(overrideBg));
  }
  if (palette.length === 0) {
    return DEFAULT_LIGHT_BG;
  }
  let leastChromatic = palette[0] ?? DEFAULT_LIGHT_BG;
  for (const swatch of palette) {
    if (swatch.C < leastChromatic.C - 0.004) {
      leastChromatic = swatch;
    } else if (Math.abs(swatch.C - leastChromatic.C) <= 0.004 && swatch.L > leastChromatic.L) {
      leastChromatic = swatch;
    }
  }
  return leastChromatic;
}

function selectPrimarySeed(palette: readonly OklchColor[], overridePrimary?: string): OklchColor {
  if (overridePrimary) {
    return clampOklchToSrgbGamut(parseColorToOklch(overridePrimary));
  }
  if (palette.length === 0) {
    return DEFAULT_PRIMARY;
  }
  let mostChromatic = palette[0] ?? DEFAULT_PRIMARY;
  for (const swatch of palette) {
    if (swatch.C > mostChromatic.C) {
      mostChromatic = swatch;
    }
  }
  return mostChromatic.C >= 0.015 ? mostChromatic : DEFAULT_PRIMARY;
}

function pickHighContrastFgForAccent(primary: OklchColor, minRatio: number): OklchColor {
  const darkInk = clampOklchToSrgbGamut({ L: 0.16, C: 0.01, H: primary.H });
  const lightInk = clampOklchToSrgbGamut({ L: 0.985, C: 0.005, H: primary.H });
  const darkRatio = contrastRatioOklch(darkInk, primary);
  const lightRatio = contrastRatioOklch(lightInk, primary);

  const chosen = darkRatio >= lightRatio ? darkInk : lightInk;
  const chosenRatio = Math.max(darkRatio, lightRatio);
  if (chosenRatio >= minRatio) {
    return chosen;
  }
  return adjustLightnessForContrast(chosen, primary, minRatio);
}

function ensureContrastAgainstBothBackgrounds(
  fgSeed: OklchColor,
  polarity: PolarityMode,
  bgCanvas: OklchColor,
  bgSurface: OklchColor,
  minRatio: number,
): OklchColor {
  const constrainingBg =
    polarity === "light"
      ? bgCanvas.L <= bgSurface.L
        ? bgCanvas
        : bgSurface
      : bgCanvas.L >= bgSurface.L
        ? bgCanvas
        : bgSurface;
  const adjusted = adjustLightnessForContrast(fgSeed, constrainingBg, minRatio);
  const formatted = parseOklchString(formatOklch(adjusted));
  if (
    contrastRatioOklch(formatted, bgCanvas) >= minRatio &&
    contrastRatioOklch(formatted, bgSurface) >= minRatio
  ) {
    return adjusted;
  }
  const secondaryBg = constrainingBg === bgCanvas ? bgSurface : bgCanvas;
  return adjustLightnessForContrast(adjusted, secondaryBg, minRatio);
}

function buildElevationTokens(
  scale: ElevationScale,
  polarity: PolarityMode,
  warmthHue: number,
): Record<string, DtcgTokenLeaf> {
  if (scale === "flat") {
    return {
      surface: { $value: "none", $type: "shadow" },
      card: { $value: "none", $type: "shadow" },
      modal: { $value: "none", $type: "shadow" },
      backdrop: { $value: "none", $type: "other" },
    };
  }

  if (scale === "glass") {
    const rimBorder =
      polarity === "light"
        ? formatOklch({ L: 0.72, C: 0.01, H: warmthHue })
        : formatOklch({ L: 0.44, C: 0.01, H: warmthHue });
    const shadow =
      polarity === "light"
        ? `0 1px 0 0 ${rimBorder}, 0 8px 24px -6px oklch(0.2 0.01 ${warmthHue} / 0.1)`
        : `0 1px 0 0 ${rimBorder}, 0 12px 28px -8px oklch(0.05 0.005 ${warmthHue} / 0.45)`;
    return {
      surface: {
        $value: `1px solid ${rimBorder}`,
        $type: "border",
        $description: "1px hairline border preserving glass legibility",
      },
      card: { $value: shadow, $type: "shadow" },
      modal: { $value: shadow, $type: "shadow" },
      backdrop: { $value: "blur(16px) saturate(150%)", $type: "other" },
    };
  }

  // elevated
  const cardShadow =
    polarity === "light"
      ? `0 1px 2px oklch(0.18 0.01 ${warmthHue} / 0.06), 0 8px 24px oklch(0.18 0.01 ${warmthHue} / 0.08)`
      : `0 1px 2px oklch(0.04 0.005 ${warmthHue} / 0.35), 0 12px 30px oklch(0.04 0.005 ${warmthHue} / 0.45)`;
  const modalShadow =
    polarity === "light"
      ? `0 16px 40px oklch(0.16 0.01 ${warmthHue} / 0.14)`
      : `0 18px 44px oklch(0.03 0.005 ${warmthHue} / 0.62)`;
  return {
    surface: { $value: "none", $type: "shadow" },
    card: { $value: cardShadow, $type: "shadow" },
    modal: { $value: modalShadow, $type: "shadow" },
    backdrop: { $value: "none", $type: "other" },
  };
}

/**
 * Derives DTCG design tokens from palette swatches and discrete taste controls
 * with automatic background polarity detection and strict OKLCH WCAG 2.1 contrast guardrails.
 */
export function deriveTasteTokens(input: DeriveTasteTokensInput = {}): DerivedTasteResult {
  const spacingScale = input.spacingScale ?? "balanced";
  const radiusScale = input.radiusScale ?? "restrained";
  const elevationScale = input.elevationScale ?? "glass";
  const neutralWarmth = input.neutralWarmth ?? "neutral";
  const minContrastRatio = Math.max(4.5, input.minContrastRatio ?? 4.5);

  const palette = parsePaletteColors(input.paletteOklch);
  const bgSeed = selectBackgroundSeed(palette, input.swatchOverrides?.background);
  const primaryColor = selectPrimarySeed(palette, input.swatchOverrides?.primary);

  const polarity: PolarityMode = bgSeed.L < DARK_POLARITY_THRESHOLD ? "dark" : "light";
  const warmth = WARMTH_PROFILES[neutralWarmth];
  const neutralC = Math.min(warmth.chroma, MAX_NEUTRAL_WARMTH_CHROMA);

  let bgCanvas: OklchColor;
  let bgSurface: OklchColor;
  let bgElevated: OklchColor;

  if (polarity === "dark") {
    const canvasL = Math.min(0.28, Math.max(0.1, bgSeed.L));
    const surfaceL = Math.min(0.42, Math.max(canvasL + 0.045, 0.17));
    const elevatedL = Math.min(0.49, surfaceL + 0.045);
    bgCanvas = clampOklchToSrgbGamut({ L: canvasL, C: neutralC, H: warmth.hue });
    bgSurface = clampOklchToSrgbGamut({ L: surfaceL, C: neutralC, H: warmth.hue });
    bgElevated = clampOklchToSrgbGamut({ L: elevatedL, C: neutralC, H: warmth.hue });
  } else {
    const canvasL = input.swatchOverrides?.background
      ? Math.max(DARK_POLARITY_THRESHOLD + 0.02, Math.min(0.985, bgSeed.L))
      : Math.max(0.92, Math.min(0.98, bgSeed.L));
    const surfaceL = canvasL >= 0.96 ? 0.992 : Math.min(0.992, canvasL + 0.028);
    const elevatedL = Math.min(0.996, surfaceL + 0.004);
    bgCanvas = clampOklchToSrgbGamut({ L: canvasL, C: neutralC, H: warmth.hue });
    bgSurface = clampOklchToSrgbGamut({ L: surfaceL, C: neutralC, H: warmth.hue });
    bgElevated = clampOklchToSrgbGamut({ L: elevatedL, C: neutralC, H: warmth.hue });
  }

  const parsedCanvas = parseOklchString(formatOklch(bgCanvas));
  const parsedSurface = parseOklchString(formatOklch(bgSurface));

  const accentFg = pickHighContrastFgForAccent(primaryColor, minContrastRatio);
  const accentText = ensureContrastAgainstBothBackgrounds(
    primaryColor,
    polarity,
    parsedCanvas,
    parsedSurface,
    minContrastRatio,
  );

  const textPrimarySeed: OklchColor =
    polarity === "light"
      ? { L: 0.18, C: Math.min(0.008, neutralC), H: warmth.hue }
      : { L: 0.95, C: Math.min(0.006, neutralC), H: warmth.hue };
  const textSecondarySeed: OklchColor =
    polarity === "light"
      ? { L: 0.44, C: Math.min(0.01, neutralC), H: warmth.hue }
      : { L: 0.72, C: Math.min(0.008, neutralC), H: warmth.hue };

  const textPrimary = ensureContrastAgainstBothBackgrounds(
    textPrimarySeed,
    polarity,
    parsedCanvas,
    parsedSurface,
    minContrastRatio,
  );
  const textSecondary = ensureContrastAgainstBothBackgrounds(
    textSecondarySeed,
    polarity,
    parsedCanvas,
    parsedSurface,
    minContrastRatio,
  );

  const borderSubtle = clampOklchToSrgbGamut({
    L: polarity === "light" ? 0.88 : 0.29,
    C: neutralC,
    H: warmth.hue,
  });
  const borderStrong = clampOklchToSrgbGamut({
    L: polarity === "light" ? 0.76 : 0.39,
    C: neutralC,
    H: warmth.hue,
  });

  const multiplier = SPACING_MULTIPLIERS[spacingScale];
  const radiusSet = RADIUS_TABLE[radiusScale];

  const colorTokens: Record<string, DtcgTokenLeaf> = {
    "bg.canvas": colorLeaf(formatOklch(bgCanvas), "App canvas background"),
    "bg.surface": colorLeaf(formatOklch(bgSurface), "Primary card / surface background"),
    "bg.elevated": colorLeaf(formatOklch(bgElevated), "Elevated popover / modal background"),
    "text.primary": colorLeaf(formatOklch(textPrimary), "Primary body & heading foreground"),
    "text.secondary": colorLeaf(formatOklch(textSecondary), "Muted secondary foreground"),
    "accent.primary": colorLeaf(formatOklch(primaryColor), "Faithful brand/button primary accent"),
    "accent.fg": colorLeaf(formatOklch(accentFg), "Foreground on accent.primary"),
    "accent.text": colorLeaf(
      formatOklch(accentText),
      "Contrast-safe accent hue for text on surfaces",
    ),
    "border.subtle": colorLeaf(formatOklch(borderSubtle), "Hairline divider & card border"),
    "border.strong": colorLeaf(formatOklch(borderStrong), "Focused or emphasized border"),
    "semantic.success": colorLeaf("oklch(0.62 0.15 150)", "Success feedback color"),
    "semantic.warning": colorLeaf("oklch(0.74 0.14 75)", "Warning feedback color"),
    "semantic.danger": colorLeaf("oklch(0.58 0.19 25)", "Danger / destructive feedback color"),
    "semantic.info": colorLeaf("oklch(0.62 0.13 250)", "Informational feedback color"),
  };

  const surfaceTokens: Record<string, DtcgTokenLeaf> = {
    canvas: colorLeaf(formatOklch(bgCanvas), "Base canvas surface"),
    card: colorLeaf(formatOklch(bgSurface), "Raised card surface"),
    elevated: colorLeaf(formatOklch(bgElevated), "Popover / modal elevated layer"),
    overlay: colorLeaf(
      formatOklch(bgElevated),
      polarity === "light"
        ? "rgba(26, 28, 27, 0.12) overlay scrim"
        : "rgba(0, 0, 0, 0.55) overlay scrim",
    ),
  };

  const borderTokens: Record<string, DtcgTokenLeaf> = {
    hairline: {
      $value: "1px solid",
      $type: "border",
      $description: "Subtle card & divider hairline",
    },
    divider: colorLeaf(formatOklch(borderSubtle), "Section divider border"),
    strong: colorLeaf(formatOklch(borderStrong), "Emphasized boundary border"),
    focus: {
      $value: `0 0 0 3px ${formatOklch(primaryColor)}`,
      $type: "shadow",
      $description: "Keyboard focus ring",
    },
  };

  const spacingTokens: Record<string, DtcgTokenLeaf> = {
    xs: { $value: `${Math.round(BASE_SPACING_PX.xs * multiplier)}px`, $type: "dimension" },
    sm: { $value: `${Math.round(BASE_SPACING_PX.sm * multiplier)}px`, $type: "dimension" },
    md: { $value: `${Math.round(BASE_SPACING_PX.md * multiplier)}px`, $type: "dimension" },
    lg: { $value: `${Math.round(BASE_SPACING_PX.lg * multiplier)}px`, $type: "dimension" },
    xl: { $value: `${Math.round(BASE_SPACING_PX.xl * multiplier)}px`, $type: "dimension" },
    grid: { $value: "4px", $type: "dimension", $description: "Base 4px spacing grid" },
    density: { $value: spacingScale, $type: "other", $description: "Density rhythm profile" },
    gutter: {
      $value: `${Math.round(BASE_SPACING_PX.md * multiplier)}px`,
      $type: "dimension",
      $description: "Default grid gutter",
    },
    section: {
      $value: `${Math.round(BASE_SPACING_PX.xl * multiplier)}px`,
      $type: "dimension",
      $description: "Safe section breathing room",
    },
  };

  const radiusTokens: Record<string, DtcgTokenLeaf> = {
    sm: { $value: radiusSet.sm, $type: "dimension" },
    md: { $value: radiusSet.md, $type: "dimension" },
    lg: { $value: radiusSet.lg, $type: "dimension" },
    pill: { $value: radiusSet.pill, $type: "dimension" },
    base: { $value: radiusSet.sm, $type: "dimension", $description: "Base control radius" },
    card: { $value: radiusSet.lg, $type: "dimension", $description: "Card container radius" },
    input: { $value: radiusSet.sm, $type: "dimension", $description: "Input field radius" },
  };

  const elevationBase = buildElevationTokens(elevationScale, polarity, warmth.hue);

  const tokens = DesignTokensDtcgSchema.parse({
    spacingScale,
    radiusScale,
    elevationScale,
    neutralWarmth,
    minContrastRatio,
    color: colorTokens,
    surface: surfaceTokens,
    border: borderTokens,
    typography: {
      display: {
        $value: '600 28px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        $type: "typography",
      },
      body: {
        $value: '400 14px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        $type: "typography",
      },
      mono: {
        $value: '500 12px/1.45 "JetBrains Mono", ui-monospace, monospace',
        $type: "typography",
      },
      "family.sans": {
        $value: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif',
        $type: "fontFamily",
      },
      "family.display": {
        $value: '"Newsreader", "Iowan Old Style", Georgia, serif',
        $type: "fontFamily",
      },
      "family.mono": {
        $value: '"JetBrains Mono", "Cascadia Mono", ui-monospace, monospace',
        $type: "fontFamily",
      },
      "weight.regular": { $value: "400", $type: "fontWeight" },
      "weight.medium": { $value: "500", $type: "fontWeight" },
      "weight.semibold": { $value: "600", $type: "fontWeight" },
      "weight.bold": { $value: "700", $type: "fontWeight" },
      "leading.tight": { $value: "1.2", $type: "number" },
      "leading.normal": { $value: "1.55", $type: "number" },
      "leading.relaxed": { $value: "1.7", $type: "number" },
      "mono.ratio": { $value: "0.86", $type: "number", $description: "Monospace scale ratio" },
    },
    spacing: spacingTokens,
    radius: radiusTokens,
    elevation: {
      ...elevationBase,
      ring: {
        $value: `0 0 0 1px ${formatOklch(borderSubtle)}`,
        $type: "shadow",
        $description: "Micro light rim",
      },
      depth: {
        $value: polarity === "light" ? 1 : 2,
        $type: "number",
        $description: "Perceptual depth layer count",
      },
    },
    motion: {
      fast: { $value: "120ms", $type: "duration" },
      base: { $value: "160ms", $type: "duration" },
      ease: { $value: "cubic-bezier(0.16, 1, 0.3, 1)", $type: "cubicBezier" },
      "spring.stiffness": { $value: 320, $type: "number" },
      "spring.damping": { $value: 28, $type: "number" },
      "spring.mass": { $value: 1, $type: "number" },
      "duration.micro": { $value: "120ms", $type: "duration" },
      "duration.base": { $value: "180ms", $type: "duration" },
      reducedMotion: {
        $value:
          "@media (prefers-reduced-motion: reduce): replace springs/transforms with <=1ms instant opacity/state changes",
        $type: "other",
      },
      "reduced-motion": {
        $value:
          "@media (prefers-reduced-motion: reduce): replace springs/transforms with <=1ms instant opacity/state changes",
        $type: "other",
      },
    },
  });

  const auditPairs: Array<[string, string, string, OklchColor, OklchColor]> = [
    ["text.primary on bg.surface", "text.primary", "bg.surface", textPrimary, parsedSurface],
    ["text.primary on bg.canvas", "text.primary", "bg.canvas", textPrimary, parsedCanvas],
    ["text.secondary on bg.surface", "text.secondary", "bg.surface", textSecondary, parsedSurface],
    ["text.secondary on bg.canvas", "text.secondary", "bg.canvas", textSecondary, parsedCanvas],
    [
      "accent.fg on accent.primary",
      "accent.fg",
      "accent.primary",
      accentFg,
      parseOklchString(formatOklch(primaryColor)),
    ],
    ["accent.text on bg.surface", "accent.text", "bg.surface", accentText, parsedSurface],
    ["accent.text on bg.canvas", "accent.text", "bg.canvas", accentText, parsedCanvas],
  ];

  const contrastAudit: ContrastAuditItem[] = auditPairs.map(
    ([pair, foregroundToken, backgroundToken, fg, bg]) => {
      const fgStr = formatOklch(fg);
      const bgStr = formatOklch(bg);
      const ratio =
        Math.round(contrastRatioOklch(parseOklchString(fgStr), parseOklchString(bgStr)) * 100) /
        100;
      return {
        pair,
        foregroundToken,
        backgroundToken,
        foreground: fgStr,
        background: bgStr,
        ratio,
        requiredRatio: minContrastRatio,
        passed: ratio >= minContrastRatio,
      };
    },
  );

  return {
    polarity,
    tokens,
    contrastAudit,
    cssVariables: renderTasteCssVariables(tokens),
  };
}

function toCssVarSegment(key: string): string {
  return key
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Renders paste-ready `:root` CSS Custom Properties from a DTCG Taste token object.
 */
export function renderTasteCssVariables(tokens: DesignTokensDtcg): string {
  const lines: string[] = [":root {"];
  const groups: ReadonlyArray<[string, Record<string, DtcgTokenLeaf>]> = [
    ["color", tokens.color],
    ["surface", tokens.surface],
    ["border", tokens.border],
    ["spacing", tokens.spacing],
    ["radius", tokens.radius],
    ["elevation", tokens.elevation],
    ["typography", tokens.typography],
    ["motion", tokens.motion],
  ];

  for (const [groupName, group] of groups) {
    const entries = Object.entries(group).sort(([a], [b]) => a.localeCompare(b));
    for (const [key, leaf] of entries) {
      lines.push(`  --bower-${groupName}-${toCssVarSegment(key)}: ${String(leaf.$value)};`);
    }
  }
  lines.push("}");
  return `${lines.join("\n")}\n`;
}
