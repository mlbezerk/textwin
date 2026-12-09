import {
  commonHashes,
  comparePairs,
  fingerprintOf,
  MIN_WORDS,
  shingleHashes,
  tokenize,
} from './fingerprint';

/** Bump when fingerprints are made differently; stored ones are then made again. */
export const FINGERPRINT_VERSION = 2;
/** Pairs below this share of matching text are not listed. */
export const REPORT_FROM = 0.15;
/** Whole texts this short are compared only for being identical. */
export const MIN_IDENTICAL_WORDS = 5;

export type Level = 'high' | 'medium' | 'low';
export const levelFor = (score: number): Level =>
  score >= 0.5 ? 'high' : score >= 0.25 ? 'medium' : 'low';

/** Keyed hashing, supplied by the server so that nothing here knows the secret key. */
export interface Hasher {
  /** Keyed 32-bit hash of one shingle. */
  shingle: (s: string) => number;
  /** Keyed tag of a whole value (a file, a text, a link). */
  tag: (value: string | Uint8Array) => string;
}

/** A link with the parts that don't change what it points to removed. */
export function normalizeUrl(url: string): string {
  try {
    const u = new URL(url.trim());
    return `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}${u.search}`.toLowerCase();
  } catch {
    return url.trim().toLowerCase();
  }
}

export interface TextPrint {
  wordCount: number;
  /** Sorted, distinct shingle hashes; empty when the text is too short to compare by passage. */
  hashes: number[];
  /** Tag of the whole text's words, for spotting identical short answers. */
  textHash: string | null;
}

/** Fingerprints one submission's text. */
export function fingerprintText(text: string, h: Hasher): TextPrint {
  const tokens = tokenize(text);
  return {
    wordCount: tokens.length,
    hashes: tokens.length >= MIN_WORDS ? fingerprintOf(shingleHashes(tokens, h.shingle)) : [],
    textHash:
      tokens.length >= MIN_IDENTICAL_WORDS ? h.tag(tokens.map((t) => t.word).join(' ')) : null,
  };
}

/** All shingle hashes of a text (for starter text the teacher wants ignored). */
export function textHashes(text: string, h: Hasher): number[] {
  return fingerprintOf(shingleHashes(tokenize(text), h.shingle));
}

export type FileStatus = 'read' | 'unsupported' | 'unreadable';

export interface ReportFile {
  /** Index of the file in the submission, so the caller can name it. */
  index: number;
  hash: string;
  status: FileStatus;
}

/** One student's latest submission, as the report sees it. */
export interface ReportEntry {
  id: string;
  hashes: number[];
  textHash: string | null;
  urlHash: string | null;
  files: ReportFile[];
}

export interface ReportPair {
  a: string;
  b: string;
  /** 0 to 1. Identical files, identical text or the same link count as 1. */
  score: number;
  level: Level;
  /** Share of a's text found in b's, and the other way round. */
  aInB: number;
  bInA: number;
  identicalFiles: { a: number; b: number }[];
  sameText: boolean;
  sameLink: boolean;
}

export interface ReportOptions {
  /** Shingle hashes never to count, such as the teacher's starter text. */
  ignore?: Iterable<number>;
  /** Tags of files the teacher handed out (a blank worksheet): copies of them don't count. */
  templateFiles?: Iterable<string>;
}

const round = (n: number) => Math.round(n * 100) / 100;

/** The shingle hashes that are left out of comparisons for this group of entries. */
export function ignoredHashes(entries: ReportEntry[], ignore?: Iterable<number>): Set<number> {
  const out = commonHashes(entries.map((e) => ({ userId: e.id, hashes: e.hashes })));
  for (const h of ignore ?? []) out.add(h);
  return out;
}

/**
 * Compares every entry with every other: shared passages, identical files,
 * identical text and the same link. Pairs below REPORT_FROM are left out,
 * except a shared link, which always counts.
 */
export function buildReport(entries: ReportEntry[], opts: ReportOptions = {}): ReportPair[] {
  const ignore = ignoredHashes(entries, opts.ignore);
  const templates = new Set(opts.templateFiles ?? []);

  type Acc = Omit<ReportPair, 'a' | 'b' | 'score' | 'level'>;
  const pairs = new Map<string, Acc>();
  const pairFor = (x: string, y: string) => {
    const [a, b] = x < y ? [x, y] : [y, x];
    const k = `${a}\u0000${b}`;
    let p = pairs.get(k);
    if (!p) {
      p = { aInB: 0, bInA: 0, identicalFiles: [], sameText: false, sameLink: false };
      pairs.set(k, p);
    }
    return { p, flipped: a !== x };
  };

  for (const s of comparePairs(
    entries.map((e) => ({ userId: e.id, hashes: e.hashes })),
    ignore,
  )) {
    const { p, flipped } = pairFor(s.a, s.b);
    p.aInB = flipped ? s.bInA : s.aInB;
    p.bInA = flipped ? s.aInB : s.bInA;
  }

  const byFile = new Map<string, { id: string; index: number }[]>();
  for (const e of entries)
    for (const f of e.files) {
      if (!f.hash || templates.has(f.hash)) continue;
      const list = byFile.get(f.hash) ?? [];
      list.push({ id: e.id, index: f.index });
      byFile.set(f.hash, list);
    }
  for (const list of byFile.values())
    eachPair(list, (x, y) => {
      if (x.id === y.id) return;
      const { p, flipped } = pairFor(x.id, y.id);
      p.identicalFiles.push(flipped ? { a: y.index, b: x.index } : { a: x.index, b: y.index });
    });

  const groups = (key: (e: ReportEntry) => string | null) => {
    const m = new Map<string, string[]>();
    for (const e of entries) {
      const k = key(e);
      if (k) m.set(k, [...(m.get(k) ?? []), e.id]);
    }
    return [...m.values()].filter((l) => l.length > 1);
  };
  for (const list of groups((e) => e.textHash))
    eachPair(list, (x, y) => (pairFor(x, y).p.sameText = true));
  for (const list of groups((e) => e.urlHash))
    eachPair(list, (x, y) => (pairFor(x, y).p.sameLink = true));

  return [...pairs]
    .map(([k, p]) => {
      const [a, b] = k.split('\u0000') as [string, string];
      const score =
        p.identicalFiles.length || p.sameText || p.sameLink ? 1 : Math.max(p.aInB, p.bInA);
      return {
        a,
        b,
        ...p,
        aInB: round(p.aInB),
        bInA: round(p.bInA),
        score: round(score),
        level: levelFor(score),
      };
    })
    .filter((x) => x.score >= REPORT_FROM || x.sameLink)
    .sort((x, y) => y.score - x.score);
}

/** Each entry's highest-scoring match. */
export function bestMatches(
  pairs: ReportPair[],
): Map<string, { score: number; level: Level; with: string }> {
  const best = new Map<string, { score: number; level: Level; with: string }>();
  for (const x of pairs)
    for (const [me, other] of [
      [x.a, x.b],
      [x.b, x.a],
    ] as const) {
      const cur = best.get(me);
      if (!cur || x.score > cur.score)
        best.set(me, { score: x.score, level: x.level, with: other });
    }
  return best;
}

function eachPair<T>(list: T[], fn: (x: T, y: T) => void): void {
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) fn(list[i]!, list[j]!);
}
