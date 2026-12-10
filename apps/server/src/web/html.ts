/** HTML that is already safe to send. Anything else put into `html` is escaped. */
export class Safe {
  constructor(readonly value: string) {}
  toString(): string {
    return this.value;
  }
}

export const escapeHtml = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

type Value = Safe | string | number | boolean | null | undefined | Value[];

const render = (v: Value): string =>
  v === null || v === undefined || v === false
    ? ''
    : v instanceof Safe
      ? v.value
      : Array.isArray(v)
        ? v.map(render).join('')
        : escapeHtml(String(v));

/** Tagged template that escapes every value unless it is `Safe`. */
export function html(strings: TemplateStringsArray, ...values: Value[]): Safe {
  let out = strings[0]!;
  values.forEach((v, i) => (out += render(v) + strings[i + 1]!));
  return new Safe(out);
}

export interface PageOptions {
  title: string;
  /** Pages shown inside the LMS are compact; admin pages have a header. */
  framed?: boolean;
  header?: Safe;
}

export function page(opts: PageOptions, body: Safe): string {
  return `<!doctype html>${
    html`<html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="referrer" content="no-referrer" />
        <title>${opts.title} · Textwin</title>
        <link rel="stylesheet" href="/static/app.css" />
      </head>
      <body class="${opts.framed ? 'framed' : 'full'}">
        ${opts.header ?? ''}
        <main>${body}</main>
      </body>
    </html>`.value
  }`;
}

export const percent = (n: number): string => `${Math.round(n * 100)}%`;

let timeZone = 'UTC';
/** Sets the time zone `when` uses (from the TIMEZONE setting). */
export function setTimeZone(z: string): void {
  timeZone = z;
}

export function when(d: Date): string {
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
    timeZoneName: 'short',
  });
}
