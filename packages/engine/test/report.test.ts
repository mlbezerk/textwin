import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { htmlToText } from '../src/html';
import {
  bestMatches,
  buildReport,
  fingerprintText,
  normalizeUrl,
  textHashes,
  type Hasher,
  type ReportEntry,
} from '../src/report';

const h: Hasher = {
  shingle: (s) => createHmac('sha256', 'k').update(s).digest().readInt32BE(0),
  tag: (v) => createHmac('sha256', 'k').update(v).digest('base64url'),
};

const ESSAY =
  'Photosynthesis is the process plants use to turn light energy into chemical energy. ' +
  'Inside the chloroplast, chlorophyll absorbs sunlight and splits water molecules, releasing oxygen. ' +
  'The Calvin cycle then fixes carbon dioxide into sugars that the plant stores as starch for later use.';
const OTHER =
  'The French Revolution began in 1789 when a financial crisis and widespread hunger pushed ordinary ' +
  'people to challenge the monarchy, ending with the rise of Napoleon a decade later in Paris.';
const THIRD =
  'Volcanoes form where tectonic plates pull apart or dive under one another, letting molten rock ' +
  'rise through cracks in the crust until it erupts as lava, ash and clouds of hot gas.';

const entry = (id: string, text: string, extra: Partial<ReportEntry> = {}): ReportEntry => {
  const p = fingerprintText(text, h);
  return { id, hashes: p.hashes, textHash: p.textHash, urlHash: null, files: [], ...extra };
};

describe('report', () => {
  it('lists copied work and leaves unrelated work out', () => {
    const pairs = buildReport([entry('ann', ESSAY), entry('ben', ESSAY), entry('cal', OTHER)]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({ a: 'ann', b: 'ben', score: 1, level: 'high', sameText: true });
  });

  it('keeps aInB and bInA the right way round', () => {
    const pairs = buildReport([entry('zed', `${OTHER} ${ESSAY}`), entry('amy', ESSAY)]);
    expect(pairs[0]).toMatchObject({ a: 'amy', b: 'zed', aInB: 1 });
    expect(pairs[0]!.bInA).toBeLessThan(0.7);
  });

  it('counts identical files and shared links as full matches, but not the handout', () => {
    const file = (hash: string) => ({ index: 0, hash, status: 'unsupported' as const });
    const pairs = buildReport(
      [
        entry('a', OTHER, { files: [file('photo')] }),
        entry('b', THIRD, { files: [file('photo')] }),
        entry('c', 'short', { urlHash: h.tag(normalizeUrl('https://docs.example.com/d/1/')) }),
        entry('d', 'other short', {
          urlHash: h.tag(normalizeUrl('https://www.docs.example.com/d/1')),
        }),
        entry('e', ESSAY, { files: [file('worksheet')] }),
        entry('f', 'Something else entirely', { files: [file('worksheet')] }),
      ],
      { templateFiles: ['worksheet'] },
    );
    expect(pairs.map((p) => [p.a, p.b, p.score])).toEqual([
      ['a', 'b', 1],
      ['c', 'd', 1],
    ]);
    expect(pairs[0]!.identicalFiles).toEqual([{ a: 0, b: 0 }]);
    expect(pairs[1]!.sameLink).toBe(true);
  });

  it("ignores the teacher's starter text", () => {
    const starter = textHashes(ESSAY, h);
    const a = entry('a', `${ESSAY} ${OTHER}`);
    const b = entry('b', `${ESSAY} ${THIRD}`);
    expect(buildReport([a, b])[0]!.score).toBeGreaterThan(0.4);
    expect(buildReport([a, b], { ignore: starter })).toEqual([]);
  });

  it("finds each student's best match", () => {
    const pairs = buildReport([entry('a', ESSAY), entry('b', ESSAY), entry('c', OTHER)]);
    const best = bestMatches(pairs);
    expect(best.get('a')).toEqual({ score: 1, level: 'high', with: 'b' });
    expect(best.has('c')).toBe(false);
  });
});

describe('html to text', () => {
  it('keeps words, drops scripts and styles', () => {
    expect(
      htmlToText('<style>p{}</style><p>One &amp; two</p><script>alert(1)</script><div>three</div>'),
    ).toBe('One & two\nthree');
  });

  it('drops comments and unclosed blocks to the end', () => {
    expect(htmlToText('a<!-- x - y -->b<SCRIPT>if (a<b) c()</script >c')).toBe('a b c');
    expect(htmlToText('<p>kept</p><script>never closed <p>gone')).toBe('kept');
    expect(htmlToText('<p>kept</p><!-- never closed <p>gone')).toBe('kept');
  });

  it('reads crafted files with unclosed tags quickly', () => {
    // Each of these took minutes or hours at upload size with lazy regexes.
    for (const unit of ['<script ', '<!--', '<style>a ', '<', '<p ']) {
      const started = Date.now();
      htmlToText(unit.repeat(200_000));
      expect(Date.now() - started).toBeLessThan(2000);
    }
  });
});
