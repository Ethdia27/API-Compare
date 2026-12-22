import { compareStrings } from '../util.js';

/** Splits identifiers and paths into comparable lower-case words: `/v1/userProfiles/{}` -> v1, user, profile. */
export function nameTokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((token) => singular(token.toLowerCase()));
}

function singular(token: string): string {
  if (token.length <= 3 || /(ss|us|is)$/.test(token)) return token;
  if (token.endsWith('ies')) return `${token.slice(0, -3)}y`;
  return token.endsWith('s') ? token.slice(0, -1) : token;
}

/** Sørensen–Dice coefficient over multisets of words. */
export function dice(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  const counts = new Map<string, number>();
  for (const token of a) counts.set(token, (counts.get(token) ?? 0) + 1);
  let shared = 0;
  for (const token of b) {
    const left = counts.get(token) ?? 0;
    if (left > 0) {
      shared++;
      counts.set(token, left - 1);
    }
  }
  return (2 * shared) / (a.length + b.length);
}

export function nameSimilarity(a: string, b: string): number {
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  // `user_id` and `userId` differ only in convention.
  if (ta.join('') === tb.join('')) return 1;
  return dice(ta, tb);
}

export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let shared = 0;
  for (const item of a) if (b.has(item)) shared++;
  return shared / (a.size + b.size - shared);
}

export interface Candidate {
  old: string;
  new: string;
  score: number;
}

/**
 * Greedy one-to-one assignment by descending score. A pair is rejected when a competitor for either side scores
 * within `margin` of it: an ambiguous rename is worse than none. Ties are broken by name, never by input order.
 */
export function assign(candidates: Candidate[], threshold: number, margin = 0.05): Candidate[] {
  const viable = candidates
    .filter((c) => c.score >= threshold)
    .sort((x, y) => y.score - x.score || compareStrings(x.old, y.old) || compareStrings(x.new, y.new));
  const usedOld = new Set<string>();
  const usedNew = new Set<string>();
  const result: Candidate[] = [];
  for (const candidate of viable) {
    if (usedOld.has(candidate.old) || usedNew.has(candidate.new)) continue;
    const contested = viable.some(
      (other) =>
        other !== candidate &&
        (other.old === candidate.old || other.new === candidate.new) &&
        !usedOld.has(other.old) &&
        !usedNew.has(other.new) &&
        candidate.score - other.score < margin,
    );
    usedOld.add(candidate.old);
    if (contested) continue;
    usedNew.add(candidate.new);
    result.push(candidate);
  }
  return result;
}

/** How little has to be typed differently to get from one text to the other, from 0 to 1. For spelling hints. */
export function spellingSimilarity(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row.push(
        Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)),
      );
    }
    previous = row;
  }
  return 1 - previous[b.length]! / Math.max(a.length, b.length, 1);
}
