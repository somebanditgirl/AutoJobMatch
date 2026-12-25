// Reads the text back out of the files the builders write, the way an
// applicant-tracking system's parser would (P5.3, AGENTS §7.2). These are
// deliberately simple readers for our own output, not general parsers: if
// they can't read a file back, an ATS likely can't either.

const decodeEntities = (s: string): string =>
  s
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** The text of word/document.xml, one line per paragraph. */
export function docxText(documentXml: string): string {
  // An empty <w:p/>, or <w:p …>…</w:p> (not <w:pPr>, which also starts with "<w:p").
  const paragraphs = documentXml.match(/<w:p(?:\s[^>]*)?\/>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g) ?? [];
  return paragraphs
    .map((p) => {
      let line = '';
      for (const m of p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>/g)) {
        if (m[0] === '<w:tab/>') line += '\t';
        else if (m[0] === '<w:br/>') line += '\n';
        else line += decodeEntities(m[1] ?? '');
      }
      return line;
    })
    .join('\n');
}

// WinAnsiEncoding (the built-in fonts' encoding) differs from Latin-1 only in 0x80–0x9F.
const WIN_ANSI: Record<number, string> = {
  0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž',
  0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ',
};
const winAnsi = (bytes: readonly number[]): string => bytes.map((b) => WIN_ANSI[b] ?? String.fromCharCode(b)).join('');

const ESCAPES: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, '(': 40, ')': 41, '\\': 92 };

/** Reads a PDF literal string starting after its "(" at `i`. Returns its bytes and the index after ")". */
function literal(s: string, start: number): { bytes: number[]; end: number } {
  const bytes: number[] = [];
  let depth = 1;
  let i = start;
  while (i < s.length) {
    const c = s[i] ?? '';
    if (c === '\\') {
      const n = s[i + 1] ?? '';
      const oct = /^[0-7]{1,3}/.exec(s.slice(i + 1, i + 4));
      if (oct) {
        bytes.push(parseInt(oct[0], 8) & 0xff);
        i += 1 + oct[0].length;
      } else if (n === '\r' || n === '\n') {
        i += n === '\r' && s[i + 2] === '\n' ? 3 : 2; // line continuation
      } else {
        bytes.push(ESCAPES[n] ?? n.charCodeAt(0));
        i += 2;
      }
      continue;
    }
    if (c === '(') depth++;
    if (c === ')' && --depth === 0) return { bytes, end: i + 1 };
    bytes.push(c.charCodeAt(0) & 0xff);
    i++;
  }
  return { bytes, end: i };
}

/**
 * The text drawn by an uncompressed PDF's content streams, one line per
 * text-positioning step. `pdf` is the file's bytes as a Latin-1 string (one
 * character per byte). Strings are read as WinAnsi, as the built-in fonts
 * define them, so text a font can't encode comes back garbled.
 */
export function pdfText(pdf: string): string {
  const lines: string[] = [];
  for (const m of pdf.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    const body = m[1] ?? '';
    if (!body.includes('BT')) continue;
    let line = '';
    let i = 0;
    const flush = () => {
      if (line.trim()) lines.push(line);
      line = '';
    };
    while (i < body.length) {
      const c = body[i] ?? '';
      if (c === '(') {
        const r = literal(body, i + 1);
        line += winAnsi(r.bytes);
        i = r.end;
      } else if (c === '<' && body[i + 1] !== '<') {
        const close = body.indexOf('>', i);
        const hex = body.slice(i + 1, close === -1 ? body.length : close).replace(/\s+/g, '');
        const bytes = (hex.match(/.{1,2}/g) ?? []).map((h) => parseInt(h.padEnd(2, '0'), 16));
        line += winAnsi(bytes);
        i = close === -1 ? body.length : close + 1;
      } else if (/[A-Za-z'"*]/.test(c)) {
        const op = /^[A-Za-z'"*]+/.exec(body.slice(i))?.[0] ?? c;
        // New line on: end of a text object, explicit next-line and positioning operators.
        if (op === 'ET' || op === 'T*' || op === 'Td' || op === 'TD' || op === 'Tm' || op === "'" || op === '"') flush();
        i += op.length;
      } else {
        i++;
      }
    }
    flush();
  }
  return lines.join('\n');
}

/** A Uint8Array as a Latin-1 string, one character per byte, for pdfText. */
export function bytesToLatin1(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return out;
}
