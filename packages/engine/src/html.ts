/** Decodes the HTML character references that matter for reading text. */
export function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, d: string) => safeChar(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => safeChar(parseInt(h, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function safeChar(code: number): string {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
}

const OPENER = /<!--|<(script|style|head|template|noscript)\b/gi;

/**
 * Removes comments and script, style, head, template and noscript blocks. An
 * unclosed one runs to the end. Each opening is searched forward once, so the
 * time grows with the length of the text. (A lazy regex such as
 * `<!--[\s\S]*?-->` rescans to the end for every unclosed opening, which takes
 * hours on a crafted file.)
 */
function dropHidden(html: string): string {
  const out: string[] = [];
  let pos = 0;
  OPENER.lastIndex = 0;
  for (let m = OPENER.exec(html); m; m = OPENER.exec(html)) {
    out.push(html.slice(pos, m.index), ' ');
    let end: number;
    if (m[1]) {
      const close = new RegExp(`</${m[1]}\\s*>`, 'gi');
      close.lastIndex = m.index + m[0].length;
      const c = close.exec(html);
      end = c ? c.index + c[0].length : html.length;
    } else {
      const c = html.indexOf('-->', m.index + 4);
      end = c === -1 ? html.length : c + 3;
    }
    pos = end;
    OPENER.lastIndex = end;
  }
  out.push(html.slice(pos));
  return out.join('');
}

/**
 * The words of an HTML document, for comparing. Scripts, styles and comments
 * are dropped; block elements become line breaks. Nothing is ever rendered or
 * run: this only reads the text.
 */
export function htmlToText(html: string): string {
  return decodeEntities(
    dropHidden(html)
      // [^<>], not [^>]: with an unclosed "<", [^>]* would scan to the end
      // again from every later "<".
      .replace(/<\/?(p|div|br|li|h[1-6]|tr|section|article|blockquote|pre)\b[^<>]*>/gi, '\n')
      .replace(/<[^<>]*>/g, ' '),
  )
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}
