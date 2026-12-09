/**
 * Text fingerprints for the similarity check.
 *
 * Text is split into words, and every run of SHINGLE consecutive words (a
 * "shingle") is hashed with a secret key. A fingerprint is the set of all of
 * those hashes. (Keeping only a sample, as winnowing does, would save some
 * space, but the sample depends on the surrounding words, so text every
 * student shares, like a worksheet, would not be recognised reliably.)
 *
 * The hashes are keyed (HMAC), so a stored fingerprint cannot be checked
 * against a guessed sentence without the server's key.
 */

/** Words per shingle. Five words in a row rarely match by chance. */
export const SHINGLE = 5;
/** Below this many words a text is too short to compare passage by passage. */
export const MIN_WORDS = 20;

export interface Token {
  /** Lower case, accents removed. */
  word: string;
  start: number;
  end: number;
}

const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu;

/** Lower case without accents, so "Café" and "cafe" match. */
export function normalizeWord(w: string): string {
  return w
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/’/g, "'")
    .toLowerCase();
}

export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(WORD)) {
    out.push({ word: normalizeWord(m[0]), start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** One keyed 32-bit hash per shingle, in text order. */
export function shingleHashes(tokens: Token[], hash: (s: string) => number): number[] {
  const out: number[] = [];
  for (let i = 0; i + SHINGLE <= tokens.length; i++) {
    let key = tokens[i]!.word;
    for (let j = 1; j < SHINGLE; j++) key += ' ' + tokens[i + j]!.word;
    out.push(hash(key));
  }
  return out;
}

/** A fingerprint: the distinct shingle hashes, sorted. */
export function fingerprintOf(hashes: number[]): number[] {
  return [...new Set(hashes)].sort((a, b) => a - b);
}

export interface Fingerprint {
  userId: string;
  hashes: number[];
}

export interface PairScore {
  a: string;
  b: string;
  /** Share of a's fingerprint found in b's, 0 to 1. */
  aInB: number;
  bInA: number;
}

/**
 * Compares every pair of fingerprints. Hashes in `ignore` (assignment
 * instructions, text most of the class shares) do not count on either side.
 * Uses an inverted index, so the work grows with the number of shared hashes
 * rather than with every pair.
 */
export function comparePairs(prints: Fingerprint[], ignore: Set<number>): PairScore[] {
  const sizes = new Map<string, number>();
  const owners = new Map<number, string[]>();
  for (const p of prints) {
    let n = 0;
    for (const h of p.hashes) {
      if (ignore.has(h)) continue;
      n++;
      const list = owners.get(h);
      if (list) list.push(p.userId);
      else owners.set(h, [p.userId]);
    }
    sizes.set(p.userId, n);
  }
  const shared = new Map<string, number>();
  for (const list of owners.values()) {
    if (list.length < 2) continue;
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const [x, y] = list[i]! < list[j]! ? [list[i]!, list[j]!] : [list[j]!, list[i]!];
        const k = `${x}|${y}`;
        shared.set(k, (shared.get(k) ?? 0) + 1);
      }
  }
  const out: PairScore[] = [];
  for (const [k, n] of shared) {
    const [a, b] = k.split('|') as [string, string];
    const sa = sizes.get(a) ?? 0;
    const sb = sizes.get(b) ?? 0;
    out.push({ a, b, aInB: sa ? n / sa : 0, bInA: sb ? n / sb : 0 });
  }
  return out;
}

/**
 * Hashes that appear in more than half of the fingerprints, once there are at
 * least six (in a smaller group, a few students sharing work would look like a
 * template). That is usually a worksheet template or the question copied
 * into every answer, not copying between students.
 */
export function commonHashes(prints: Fingerprint[]): Set<number> {
  const out = new Set<number>();
  if (prints.length < 6) return out;
  const counts = new Map<number, number>();
  for (const p of prints) for (const h of p.hashes) counts.set(h, (counts.get(h) ?? 0) + 1);
  for (const [h, n] of counts) if (n > prints.length / 2) out.add(h);
  return out;
}

export interface Segment {
  text: string;
  match: boolean;
}

/**
 * Splits `text` into passages that do and do not also appear in `other`, for
 * highlighting. Every shingle is compared, so the highlighted passages are exact.
 */
export function overlapSegments(
  text: string,
  other: string,
  hash: (s: string) => number,
  ignore: Set<number>,
): { segments: Segment[]; matchedWords: number; words: number } {
  const tokens = tokenize(text);
  const theirs = new Set(shingleHashes(tokenize(other), hash));
  const mine = shingleHashes(tokens, hash);
  const marked = new Uint8Array(tokens.length);
  mine.forEach((h, i) => {
    if (theirs.has(h) && !ignore.has(h)) marked.fill(1, i, i + SHINGLE);
  });
  const segments: Segment[] = [];
  let pos = 0;
  let i = 0;
  let matchedWords = 0;
  while (i < tokens.length) {
    if (!marked[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < tokens.length && marked[j + 1]) j++;
    matchedWords += j - i + 1;
    const start = tokens[i]!.start;
    const end = tokens[j]!.end;
    if (start > pos) segments.push({ text: text.slice(pos, start), match: false });
    segments.push({ text: text.slice(start, end), match: true });
    pos = end;
    i = j + 1;
  }
  if (pos < text.length) segments.push({ text: text.slice(pos), match: false });
  return { segments, matchedWords, words: tokens.length };
}
