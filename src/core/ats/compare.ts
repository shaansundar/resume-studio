/**
 * Token-level comparison of expected vs extracted text. Pure, so it is unit-testable.
 * It answers: did every word survive, nothing extra appear, and did the reading order hold?
 */

/** Standalone glyphs that designs add around real text (bullets, separators). Ignored on both sides. */
const NOISE = new Set(['|', '·', '•', '—', '–', '-', '▪', '›', '·', '‣', '◦']);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t && !NOISE.has(t));
}

/** Longest common subsequence length plus which expected tokens were matched. */
function lcs(a: string[], b: string[]): { length: number; matchedA: boolean[]; matchedB: boolean[] } {
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const matchedA = new Array<boolean>(n).fill(false);
  const matchedB = new Array<boolean>(m).fill(false);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      matchedA[i] = matchedB[j] = true;
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return { length: dp[0]![0]!, matchedA, matchedB };
}

export interface TokenDiff {
  /** Expected tokens that never appeared (or appeared out of order), with a little context. */
  missing: string[];
  /** Extracted tokens that were not expected (split words, doubled text, stray glyphs). */
  extra: string[];
  /** Fraction of expected tokens found in order (1 = perfect). */
  score: number;
  /** True when every expected token exists in the extraction but not all in order. */
  reordered: boolean;
}

export function compareTokens(expected: string[], actual: string[]): TokenDiff {
  if (expected.length === 0) return { missing: [], extra: actual, score: 1, reordered: false };
  const { length, matchedA, matchedB } = lcs(expected, actual);
  const missing = expected.filter((_, i) => !matchedA[i]);
  const extra = actual.filter((_, j) => !matchedB[j]);
  const bag = new Map<string, number>();
  for (const t of actual) bag.set(t, (bag.get(t) ?? 0) + 1);
  let presentUnordered = 0;
  for (const t of expected) {
    const c = bag.get(t) ?? 0;
    if (c > 0) {
      presentUnordered++;
      bag.set(t, c - 1);
    }
  }
  return {
    missing,
    extra,
    score: length / expected.length,
    reordered: missing.length > 0 && presentUnordered === expected.length,
  };
}
