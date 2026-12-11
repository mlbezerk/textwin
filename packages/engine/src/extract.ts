import { decodeEntities, htmlToText } from './html';
import { readZip } from './zip';

/** Text past this length is left out of the check (about 50,000 words). */
export const MAX_TEXT_CHARS = 300_000;
const MAX_PDF_PAGES = 300;
/** Office files are ZIP archives; these limits stop a "zip bomb" from using up memory. */
const ZIP_LIMITS = { maxEntries: 5_000, maxTotalBytes: 100 * 1024 * 1024 };

export type Extracted = { text: string } | { text: null; reason: 'unsupported' | 'unreadable' };

const ext = (name: string) => /\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toLowerCase() ?? '';

/**
 * Reads the text out of a submitted file, on this server. Handles PDF, Word
 * (.docx), PowerPoint (.pptx), OpenDocument, RTF, HTML and plain text.
 * Pictures, spreadsheets, old binary .doc files and scanned PDFs have no text
 * to compare and come back as `unsupported` or empty; identical copies of
 * those are still caught by the file match.
 */
export async function extractText(data: Buffer, name: string, mime: string): Promise<Extracted> {
  const e = ext(name);
  try {
    let text: string;
    if (mime === 'application/pdf' || e === 'pdf') text = await pdfText(data);
    else if (e === 'docx' || e === 'docm') text = officeText(data, /^word\/document\.xml$/, 'w');
    else if (e === 'pptx') text = officeText(data, /^ppt\/slides\/slide\d+\.xml$/, 'a');
    else if (e === 'odt' || e === 'odp') text = officeText(data, /^content\.xml$/, 'text');
    else if (e === 'rtf' || mime === 'application/rtf') text = rtfText(data.toString('latin1'));
    else if (e === 'html' || e === 'htm' || mime === 'text/html')
      text = htmlToText(data.toString('utf8'));
    else if (mime.startsWith('text/') || ['txt', 'md', 'markdown', 'csv', 'tex'].includes(e))
      text = data.toString('utf8');
    else return { text: null, reason: 'unsupported' };
    return { text: tidy(text).slice(0, MAX_TEXT_CHARS) };
  } catch {
    return { text: null, reason: 'unreadable' };
  }
}

/** Collapses runs of spaces, keeps paragraph breaks. */
export function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

interface PdfTextItem {
  str?: string;
  hasEOL?: boolean;
}
interface PdfJs {
  getDocument(src: object): {
    promise: Promise<{
      numPages: number;
      getPage(n: number): Promise<{
        getTextContent(): Promise<{ items: PdfTextItem[] }>;
        cleanup(): void;
      }>;
    }>;
    destroy(): Promise<void>;
  };
}

let pdfjs: Promise<PdfJs> | undefined;
function loadPdfJs(): Promise<PdfJs> {
  // PDF.js is an ES module; Node loads it from CommonJS on demand.
  pdfjs ??= import('pdfjs-dist/legacy/build/pdf.mjs' as string) as Promise<PdfJs>;
  return pdfjs;
}

async function pdfText(data: Buffer): Promise<string> {
  const lib = await loadPdfJs();
  const task = lib.getDocument({
    data: new Uint8Array(data),
    // Never run code from the file, never fetch anything.
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false,
    verbosity: 0,
  });
  try {
    const doc = await task.promise;
    const pages: string[] = [];
    let length = 0;
    for (let n = 1; n <= Math.min(doc.numPages, MAX_PDF_PAGES); n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const text = content.items.map((i) => (i.str ?? '') + (i.hasEOL ? '\n' : ' ')).join('');
      page.cleanup();
      pages.push(text);
      length += text.length;
      if (length > MAX_TEXT_CHARS) break;
    }
    return pages.join('\n\n');
  } finally {
    await task.destroy();
  }
}

/** Text from the XML parts of a Word, PowerPoint or OpenDocument file. */
function officeText(data: Buffer, part: RegExp, ns: 'w' | 'a' | 'text'): string {
  const files = readZip(data, ZIP_LIMITS);
  const names = [...files.keys()]
    .filter((n) => part.test(n))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  if (!names.length) throw new Error('Not an office document');
  return names
    .map((n) => {
      const xml = Buffer.from(files.get(n)!).toString('utf8');
      return decodeEntities(
        xml
          .replace(new RegExp(`</${ns}:p>`, 'g'), '\n')
          .replace(/<(?:w:tab|w:br|text:tab|text:line-break|a:br)\b[^<>]*>/g, ' ')
          .replace(/<text:s\b[^<>]*>/g, ' ')
          .replace(/<[^<>]+>/g, ''),
      );
    })
    .join('\n\n');
}

const RTF_HIDDEN = /^\{\\(?:\*|(?:fonttbl|colortbl|stylesheet|info|pict)\b)/;

/**
 * Removes RTF groups that hold no text: `{\*…}` and font, colour, style, info
 * and picture tables, nested groups included. One pass with a brace count, so
 * a damaged or crafted file can't make it slow.
 */
function dropRtfGroups(rtf: string): string {
  const out: string[] = [];
  let pos = 0;
  for (let i = 0; i < rtf.length; i++) {
    const ch = rtf[i];
    if (ch === '\\') {
      i++; // skip the escaped character, such as \{ or \}
      continue;
    }
    if (ch !== '{' || !RTF_HIDDEN.test(rtf.slice(i, i + 12))) continue;
    out.push(rtf.slice(pos, i));
    let depth = 0;
    for (; i < rtf.length; i++) {
      const c = rtf[i];
      if (c === '\\') i++;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) break;
    }
    pos = i + 1;
  }
  if (pos < rtf.length) out.push(rtf.slice(pos));
  return out.join('');
}

/** A rough RTF reader: drops control words and groups such as fonts and pictures. */
function rtfText(rtf: string): string {
  return dropRtfGroups(rtf)
    .replace(/\\par[d]?\b ?/g, '\n')
    .replace(/\\'([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\u(-?\d+)\??/g, (_, d: string) => String.fromCharCode((Number(d) + 65536) % 65536))
    .replace(/\\[a-z]+-?\d* ?/gi, '')
    .replace(/[{}\\]/g, '');
}
