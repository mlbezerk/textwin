import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { extractText } from '../src/extract';
import {
  commonHashes,
  fingerprintOf,
  comparePairs,
  overlapSegments,
  shingleHashes,
  tokenize,
} from '../src/fingerprint';
import { makeDocx, makePdf } from './documents';

const hash = (s: string) => createHmac('sha256', 'k').update(s).digest().readInt32BE(0);
const print = (text: string) => fingerprintOf(shingleHashes(tokenize(text), hash));

const ESSAY =
  'Photosynthesis is the process plants use to turn light energy into chemical energy. ' +
  'Inside the chloroplast, chlorophyll absorbs sunlight and splits water molecules, releasing oxygen. ' +
  'The Calvin cycle then fixes carbon dioxide into sugars that the plant stores as starch for later use.';
const OTHER =
  'The French Revolution began in 1789 when a financial crisis and widespread hunger pushed ordinary ' +
  'people to challenge the monarchy, ending with the rise of Napoleon a decade later in Paris.';

describe('similarity fingerprints', () => {
  it('ignores case, accents and punctuation', () => {
    expect(tokenize('Café, NAÏVE  résumé!').map((t) => t.word)).toEqual([
      'cafe',
      'naive',
      'resume',
    ]);
    expect(print(ESSAY)).toEqual(print(ESSAY.toUpperCase().replace(/,/g, ' ;')));
  });

  it('scores copied text high and unrelated text near zero', () => {
    const edited = ESSAY.replace('plants use', 'green plants use').replace(
      'later use',
      'the winter',
    );
    const pairs = comparePairs(
      [
        { userId: 'a', hashes: print(ESSAY) },
        { userId: 'b', hashes: print(edited) },
        { userId: 'c', hashes: print(OTHER) },
      ],
      new Set(),
    );
    const ab = pairs.find((p) => p.a === 'a' && p.b === 'b')!;
    expect(ab.aInB).toBeGreaterThan(0.5);
    expect(pairs.find((p) => p.b === 'c' || p.a === 'c')).toBeUndefined();
  });

  it('finds a short essay pasted inside a longer one', () => {
    const pairs = comparePairs(
      [
        { userId: 'a', hashes: print(ESSAY) },
        { userId: 'b', hashes: print(`${OTHER} ${ESSAY} ${OTHER.split(' ').reverse().join(' ')}`) },
      ],
      new Set(),
    );
    expect(pairs[0]!.aInB).toBe(1);
    expect(pairs[0]!.bInA).toBeLessThan(0.6);
  });

  it('treats text most of the class shares as a template', () => {
    const prints = ['a', 'b', 'c', 'd', 'e', 'f'].map((userId) => ({
      userId,
      hashes: print(ESSAY),
    }));
    const common = commonHashes(prints);
    expect(common.size).toBe(print(ESSAY).length);
    expect(comparePairs(prints, common)).toEqual([]);
    expect(commonHashes(prints.slice(0, 5)).size).toBe(0);
  });

  it('recognises a shared worksheet whatever the answers around it', () => {
    const questions = [
      'Question one asks what your hypothesis was before the experiment started today',
      'Question two asks you to describe what happened to the disks under the bright lamp',
      'Question three asks what this tells you about how the leaf makes its oxygen',
    ];
    const answers = [
      OTHER,
      ESSAY,
      'Bright light made every single disk rise within ten minutes flat',
    ];
    for (const key of ['k1', 'k2', 'k3', 'k4', 'k5']) {
      const h = (s: string) => createHmac('sha256', key).update(s).digest().readInt32BE(0);
      const prints = ['a', 'b', 'c', 'd', 'e', 'f'].map((userId, i) => {
        const words = answers.map((a) =>
          a
            .split(' ')
            .slice(i * 3, i * 3 + 9)
            .join(' '),
        );
        const doc = questions
          .map((q, j) => `${q}. Student ${userId}: ${words[j]} ${userId}${j}`)
          .join(' ');
        return { userId, hashes: fingerprintOf(shingleHashes(tokenize(doc), h)) };
      });
      expect(comparePairs(prints, commonHashes(prints)).filter((p) => p.aInB > 0.15)).toEqual([]);
    }
  });

  it('marks the shared passages for highlighting', () => {
    const mine = `My own opening line here. ${ESSAY}`;
    const { segments, matchedWords, words } = overlapSegments(mine, ESSAY, hash, new Set());
    expect(segments[0]).toEqual({ text: 'My own opening line here. ', match: false });
    expect(segments[1]!.match).toBe(true);
    expect(segments[1]!.text.startsWith('Photosynthesis')).toBe(true);
    expect(segments.map((s) => s.text).join('')).toBe(mine);
    expect(matchedWords).toBe(words - 5);
  });
});

describe('text extraction', () => {
  it('leaves RTF tables, pictures and {\\*} groups out, nested ones too', async () => {
    const rtf =
      '{\\rtf1\\ansi{\\fonttbl{\\f0 Times;}{\\f1 Arial;}}{\\colortbl;\\red0\\green0\\blue0;}' +
      '{\\*\\generator Word;}{\\info{\\title T}{\\author A}}\\pard Hello world.\\par ' +
      '{\\*\\shppict{\\pict{\\*\\picprop{\\sp{\\sn a}{\\sv b}}}\\pngblip 89504e47}}' +
      '{\\pict\\wmetafile8 0a0b0c}Second {\\b bold} line\\par}';
    expect(await extractText(Buffer.from(rtf, 'latin1'), 'a.rtf', '')).toEqual({
      text: 'Hello world.\nSecond bold line',
    });
  });

  it('reads crafted RTF files with unclosed groups quickly', async () => {
    for (const unit of ['{\\pict 0a0b} hello ', '{\\fonttbl ', '{\\*\\x ', '{{{']) {
      const started = Date.now();
      await extractText(Buffer.from(`{\\rtf1 ${unit.repeat(100_000)}`, 'latin1'), 'a.rtf', '');
      expect(Date.now() - started).toBeLessThan(2000);
    }
  });

  it('reads PDF, Word and plain text files', async () => {
    expect(
      await extractText(makePdf(['Hello from a PDF', 'second line']), 'a.pdf', 'application/pdf'),
    ).toEqual({
      text: 'Hello from a PDF\nsecond line',
    });
    const docx = await extractText(
      makeDocx(['First paragraph & more', 'Second <one>']),
      'essay.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    expect(docx).toEqual({ text: 'First paragraph & more\nSecond <one>' });
    expect(await extractText(Buffer.from('plain words'), 'notes.txt', 'text/plain')).toEqual({
      text: 'plain words',
    });
  });

  it('says when a file has no text it can read', async () => {
    expect(await extractText(Buffer.from([0x89, 0x50]), 'photo.png', 'image/png')).toEqual({
      text: null,
      reason: 'unsupported',
    });
    expect(await extractText(Buffer.from('%PDF-1.4 broken'), 'x.pdf', 'application/pdf')).toEqual({
      text: null,
      reason: 'unreadable',
    });
    expect(
      await extractText(Buffer.from('not a zip'), 'x.docx', 'application/octet-stream'),
    ).toEqual({
      text: null,
      reason: 'unreadable',
    });
  });
});
