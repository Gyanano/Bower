import { DESIGN_MD_DERIVED_END } from "./constants.js";

export const DESIGN_MD_DIMENSIONS = [
  "Color",
  "Surface",
  "Border",
  "Typography",
  "Radius",
  "Spacing",
  "Elevation",
  "Motion",
] as const;
export type DesignMdDimension = (typeof DESIGN_MD_DIMENSIONS)[number];

export const DESIGN_MD = {
  dimensions: DESIGN_MD_DIMENSIONS,
  reducedMotion:
    "respect prefers-reduced-motion: reduce — replace springs/transforms with <=1ms instant opacity/state changes",
} as const;

export interface PersonalDesignRules {
  doRules: string[];
  dontRules: string[];
}

export interface SplitDesignMdResult {
  upper: string;
  lower: string;
  hasDerivedEnd: boolean;
  newline: "\r\n" | "\n";
}

export function splitDesignMdSections(designMd: string): SplitDesignMdResult {
  const newline: "\r\n" | "\n" = designMd.includes("\r\n") ? "\r\n" : "\n";
  const endIdx = designMd.indexOf(DESIGN_MD_DERIVED_END);
  if (endIdx === -1) {
    return {
      upper: "",
      lower: designMd,
      hasDerivedEnd: false,
      newline,
    };
  }
  const splitAt = endIdx + DESIGN_MD_DERIVED_END.length;
  return {
    upper: designMd.slice(0, splitAt),
    lower: designMd.slice(splitAt),
    hasDerivedEnd: true,
    newline,
  };
}

function parseBulletSection(lines: readonly string[]): string[] {
  const items: string[] = [];
  for (const line of lines) {
    const match = /^\s*[-*]\s+(.+?)\s*$/.exec(line);
    if (match?.[1]) {
      items.push(match[1]);
    }
  }
  return items;
}

function findHeadingRanges(lines: readonly string[]): {
  doRange: [number, number] | null;
  dontRange: [number, number] | null;
} {
  let doStart: number | null = null;
  let dontStart: number | null = null;
  const headings: Array<{ index: number; kind: "do" | "dont" | "other" }> = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (/^##\s+/.test(trimmed)) {
      if (/^##\s+personal\s+do$/i.test(trimmed)) {
        headings.push({ index: i, kind: "do" });
      } else if (/^##\s+personal\s+don'?t$/i.test(trimmed)) {
        headings.push({ index: i, kind: "dont" });
      } else {
        headings.push({ index: i, kind: "other" });
      }
    }
  }

  let doRange: [number, number] | null = null;
  let dontRange: [number, number] | null = null;

  for (let h = 0; h < headings.length; h += 1) {
    const curr = headings[h];
    if (!curr) continue;
    const nextIdx = headings[h + 1]?.index ?? lines.length;
    if (curr.kind === "do" && doStart === null) {
      doStart = curr.index;
      doRange = [doStart, nextIdx];
    } else if (curr.kind === "dont" && dontStart === null) {
      dontStart = curr.index;
      dontRange = [dontStart, nextIdx];
    }
  }

  return { doRange, dontRange };
}

/**
 * Extracts `## Personal Do` and `## Personal Don't` rules from the user-editable lower section of `DESIGN.md`.
 */
export function parsePersonalRulesFromDesignMd(designMd: string): PersonalDesignRules {
  const { lower } = splitDesignMdSections(designMd);
  const lines = lower.split(/\r?\n/);
  const { doRange, dontRange } = findHeadingRanges(lines);

  const doRules = doRange ? parseBulletSection(lines.slice(doRange[0] + 1, doRange[1])) : [];
  const dontRules = dontRange
    ? parseBulletSection(lines.slice(dontRange[0] + 1, dontRange[1]))
    : [];

  return { doRules, dontRules };
}

function buildRuleBlockLines(heading: string, rules: readonly string[]): string[] {
  const cleaned = rules.map((item) => item.trim()).filter((item) => item.length > 0);
  if (cleaned.length === 0) {
    return [heading, ""];
  }
  return [heading, "", ...cleaned.map((item) => `- ${item}`), ""];
}

/**
 * Updates ONLY `## Personal Do` and `## Personal Don't` in the lower section of `DESIGN.md`,
 * leaving the derived upper block and all other user notes/headings intact.
 */
export function updatePersonalRulesInDesignMd(
  designMd: string,
  rules: { doRules: readonly string[]; dontRules: readonly string[] },
): string {
  const { upper, lower, hasDerivedEnd, newline } = splitDesignMdSections(designMd);
  const hadLeadingBlank = /^(?:\r?\n){2}/.test(lower);
  const hadSingleLeadingNewline = /^\r?\n/.test(lower);
  const rawLines = lower.split(/\r?\n/);

  const { doRange, dontRange } = findHeadingRanges(rawLines);
  const doLines = buildRuleBlockLines("## Personal Do", rules.doRules);
  const dontLines = buildRuleBlockLines("## Personal Don't", rules.dontRules);

  const nextLines: string[] = [];
  let insertedDo = false;
  let insertedDont = false;

  for (let i = 0; i < rawLines.length; i += 1) {
    if (doRange && i >= doRange[0] && i < doRange[1]) {
      if (i === doRange[0]) {
        nextLines.push(...doLines);
        insertedDo = true;
      }
      continue;
    }
    if (dontRange && i >= dontRange[0] && i < dontRange[1]) {
      if (i === dontRange[0]) {
        nextLines.push(...dontLines);
        insertedDont = true;
      }
      continue;
    }
    nextLines.push(rawLines[i] ?? "");
  }

  if (!insertedDo) {
    if (nextLines.length > 0 && nextLines[nextLines.length - 1] !== "") {
      nextLines.push("");
    }
    nextLines.push(...doLines);
  }
  if (!insertedDont) {
    if (nextLines.length > 0 && nextLines[nextLines.length - 1] !== "") {
      nextLines.push("");
    }
    nextLines.push(...dontLines);
  }

  let updatedLower = nextLines.join(newline);
  if (hasDerivedEnd && !hadSingleLeadingNewline) {
    updatedLower = `${newline}${newline}${updatedLower}`;
  } else if (hasDerivedEnd && !hadLeadingBlank && !updatedLower.startsWith(newline)) {
    updatedLower = `${newline}${updatedLower}`;
  }
  if (!updatedLower.endsWith(newline)) {
    updatedLower = `${updatedLower}${newline}`;
  }

  return hasDerivedEnd ? `${upper}${updatedLower}` : updatedLower;
}
