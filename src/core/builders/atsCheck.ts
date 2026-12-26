// The ATS re-extraction check (P5.3, AGENTS §7.2): after a file is written,
// read its text back and fail the file unless every block came through, in
// order: contact details, headings, titles, employers, dates and bullets.
import type { Block, BlockStyle } from './layout';

export interface AtsCheck {
  ok: boolean;
  /** Plain-language problems, at most 10. */
  problems: string[];
}

/** Comparison form: Unicode-normalized, lower case, one kind of dash and quote, single spaces. */
export function normText(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‐-―−]/g, '-')
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[\s\u00a0]+/g, ' ')
    .trim();
}

const WHAT: Record<BlockStyle, string> = {
  name: 'Your name',
  contact: 'Your contact details',
  heading: 'A section heading',
  entry: 'A title, employer or school',
  meta: 'Dates or a location',
  bullet: 'A bullet',
  text: 'A line of text',
  gap: '',
};

const short = (s: string): string => (s.length > 60 ? `${s.slice(0, 57)}…` : s);

export function checkExtraction(extracted: string, blocks: readonly Block[]): AtsCheck {
  const problems: string[] = [];
  // eslint-disable-next-line no-control-regex -- a NUL means text came out as two-byte garbage
  if (/[\u0000\ufffd]/.test(extracted)) {
    problems.push("Some characters can't be shown in this format, so the text comes out garbled. Use the other format.");
  }
  const hay = normText(extracted);
  let cursor = 0;
  for (const b of blocks) {
    if (b.style === 'gap') continue;
    const needle = normText(b.text);
    if (!needle) continue;
    const at = hay.indexOf(needle, cursor);
    if (at !== -1) {
      cursor = at + needle.length;
      continue;
    }
    const anywhere = hay.indexOf(needle) !== -1;
    problems.push(`${WHAT[b.style]} ${anywhere ? 'comes out of order' : "doesn't come through"}: "${short(b.text)}"`);
  }
  return { ok: problems.length === 0, problems: problems.slice(0, 10) };
}
