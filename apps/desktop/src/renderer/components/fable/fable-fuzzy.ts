export interface FuzzyResult {
  score: number;
  /** Character indexes in the target string; useful for highlighting. */
  positions: readonly number[];
}

/**
 * Case-insensitive fuzzy subsequence matcher with a direct-substring fast path.
 * Lower score is better; null means the query did not match.
 */
export function fuzzyMatch(query: string, target: string): FuzzyResult | null {
  const q = query.trim().toLowerCase();
  const t = target.toLowerCase();
  if (!q) return { score: 0, positions: [] };
  const direct = t.indexOf(q);
  if (direct >= 0) {
    const positions = Array.from({ length: q.length }, (_, i) => direct + i);
    return { score: direct * 2 + (t.startsWith(q) ? -10 : 0), positions };
  }
  const positions: number[] = [];
  let cursor = 0;
  let score = 100;
  let previous = -2;
  for (const char of q) {
    const found = t.indexOf(char, cursor);
    if (found < 0) return null;
    positions.push(found);
    if (found === previous + 1) score -= 12;
    else if (found === 0 || /[\s\-_/·]/.test(t[found - 1] ?? "")) score -= 6;
    score += Math.min(found - cursor, 24) * 0.5;
    previous = found;
    cursor = found + 1;
  }
  return { score, positions };
}

export function fuzzyScore(query: string, target: string): number {
  return fuzzyMatch(query, target)?.score ?? Number.POSITIVE_INFINITY;
}

export function fuzzyMatchFields(query: string, fields: readonly string[]): number {
  const q = query.trim();
  if (!q) return 0;
  let best = Number.POSITIVE_INFINITY;
  for (const field of fields) {
    const result = fuzzyMatch(q, field);
    if (result) best = Math.min(best, result.score);
  }
  return best;
}
