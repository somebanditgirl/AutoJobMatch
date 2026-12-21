// HTML job descriptions to plain text, in the service worker (no DOM there).
// Part of sanitizing untrusted job text (AGENTS §5.4, layer 2):
// - script, style, template, noscript and similar contents are dropped;
// - elements marked hidden (the `hidden` attribute, aria-hidden="true", or an
//   inline style with display:none, visibility:hidden, font-size:0, opacity:0
//   or zero width/height) are dropped with everything inside them;
// - block elements become line breaks, list items get a bullet;
// - entities are decoded, zero-width and control characters removed,
//   whitespace collapsed, and the result capped.
// The output is only ever data: shown with text bindings, and sent to an LLM
// inside <untrusted_...> delimiters.

export const JOB_TEXT_MAX = 30_000;

const DROP_CONTENT = new Set(['script', 'style', 'template', 'noscript', 'iframe', 'object', 'svg', 'head', 'title', 'textarea', 'select']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const BLOCK = new Set([
  'p', 'div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'ul', 'ol', 'table', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'blockquote', 'pre', 'dl', 'dt', 'dd', 'figure', 'figcaption', 'hr', 'br',
]);

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00A0', ndash: '–', mdash: '—', hellip: '…', bull: '•',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', middot: '·', copy: '©', reg: '®', trade: '™', euro: '€', pound: '£',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return NAMED[body.toLowerCase()] ?? m;
  });
}

const HIDDEN_STYLE = /(display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?![.\d])|opacity\s*:\s*0(?![.\d])|(?:^|;)\s*(?:width|height)\s*:\s*0(?:px)?\s*(?:;|$))/i;

function isHidden(attrs: string): boolean {
  if (/(^|\s)hidden(\s|=|$)/i.test(attrs)) return true;
  if (/aria-hidden\s*=\s*["']?true/i.test(attrs)) return true;
  const style = /style\s*=\s*("([^"]*)"|'([^']*)')/i.exec(attrs);
  const css = style ? (style[2] ?? style[3] ?? '') : '';
  return HIDDEN_STYLE.test(css);
}

/** Removes zero-width, bidi-control and other control characters (keeps \n and \t). */
export function stripInvisible(s: string): string {
  // eslint-disable-next-line no-control-regex -- removing control characters is the point
  return s.replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, '');
}

/** Collapses spaces within lines and blank-line runs; trims; caps the length. */
export function tidyText(s: string, max = JOB_TEXT_MAX): string {
  const lines = stripInvisible(s)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t\u00A0]+/g, ' ').trim());
  const out: string[] = [];
  for (const l of lines) {
    if (l === '' && (out.length === 0 || out[out.length - 1] === '')) continue;
    out.push(l);
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  const text = out.join('\n');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function htmlToText(html: string, max = JOB_TEXT_MAX): string {
  // Some APIs (Greenhouse) send HTML entity-encoded once more.
  const source = /&lt;\/?[a-z]/i.test(html) && !/<\/?[a-z]/i.test(html) ? decodeEntities(html) : html;
  const out: string[] = [];
  // Stack of open elements; `skip` counts how many of them drop their content.
  const stack: { name: string; skip: boolean }[] = [];
  let skipping = 0;
  const re = /<!--[\s\S]*?-->|<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|[^<]+|</g;
  for (const m of source.matchAll(re)) {
    const token = m[0];
    const name = m[1]?.toLowerCase();
    if (token.startsWith('<!--')) continue;
    if (!name) {
      if (skipping === 0) out.push(decodeEntities(token === '<' ? '<' : token));
      continue;
    }
    const closing = token.startsWith('</');
    const attrs = m[2] ?? '';
    if (closing) {
      // Pop to the matching element, tolerating unclosed children.
      const i = stack.map((e) => e.name).lastIndexOf(name);
      if (i === -1) continue;
      for (const e of stack.splice(i)) if (e.skip) skipping--;
      if (skipping === 0 && BLOCK.has(name)) out.push('\n');
      continue;
    }
    const selfClosing = VOID.has(name) || /\/\s*$/.test(attrs);
    const skip = DROP_CONTENT.has(name) || isHidden(attrs);
    if (skipping === 0) {
      if (name === 'li') out.push('\n• ');
      else if (name === 'td' || name === 'th') out.push(' ');
      else if (BLOCK.has(name)) out.push('\n');
    }
    if (!selfClosing) {
      stack.push({ name, skip });
      if (skip) skipping++;
    }
  }
  return tidyText(out.join(''), max);
}
