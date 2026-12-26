// Writes resume blocks into a jsPDF document (P5.3). Pure apart from the
// document it's given, so tests can pass a recording fake. Built-in
// Helvetica, real text, one column, left-aligned (justified text is written
// word by word, which some parsers read back without spaces).
import { BULLET, type Block } from './layout';

/** The slice of jsPDF this module uses. */
export interface PdfDoc {
  internal: { pageSize: { getWidth: () => number; getHeight: () => number } };
  setFont: (family: string, style: string) => unknown;
  setFontSize: (size: number) => unknown;
  setTextColor: (r: number, g: number, b: number) => unknown;
  text: (text: string, x: number, y: number) => unknown;
  splitTextToSize: (text: string, maxWidth: number) => string[];
  addPage: () => unknown;
  line: (x1: number, y1: number, x2: number, y2: number) => unknown;
}

const MARGIN = 54; // 0.75 inch

interface Look {
  size: number;
  style: 'normal' | 'bold' | 'italic';
  lineHeight: number;
  before: number;
  indent: number;
}

const LOOKS: Record<Exclude<Block['style'], 'gap'>, Look> = {
  name: { size: 16, style: 'bold', lineHeight: 20, before: 0, indent: 0 },
  contact: { size: 10, style: 'normal', lineHeight: 13, before: 0, indent: 0 },
  heading: { size: 12, style: 'bold', lineHeight: 16, before: 12, indent: 0 },
  entry: { size: 11, style: 'bold', lineHeight: 14, before: 6, indent: 0 },
  meta: { size: 10, style: 'italic', lineHeight: 13, before: 0, indent: 0 },
  bullet: { size: 11, style: 'normal', lineHeight: 14, before: 1, indent: 12 },
  text: { size: 11, style: 'normal', lineHeight: 14, before: 2, indent: 0 },
};

/** Lays `blocks` out top to bottom, adding pages as needed. Returns the page count. */
export function populatePdf(doc: PdfDoc, blocks: readonly Block[]): number {
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const width = pageW - MARGIN * 2;
  let y = MARGIN;
  let pages = 1;
  doc.setTextColor(0, 0, 0);

  for (const b of blocks) {
    if (b.style === 'gap') {
      y += 10;
      continue;
    }
    const look = LOOKS[b.style];
    doc.setFont('helvetica', look.style);
    doc.setFontSize(look.size);
    const bulletW = b.style === 'bullet' ? look.indent : 0;
    const lines = doc.splitTextToSize(b.text, width - bulletW);
    y += look.before;
    // Keep a heading or entry with at least one line of what follows it.
    const needed = lines.length * look.lineHeight + (b.style === 'heading' || b.style === 'entry' ? 28 : 0);
    if (y + needed > pageH - MARGIN && y > MARGIN) {
      doc.addPage();
      pages++;
      y = MARGIN;
    }
    // Text is drawn from its baseline; move down by roughly the cap height first.
    // One call per line, so the spacing is ours rather than jsPDF's line-height factor.
    y += look.size * 0.8;
    if (b.style === 'bullet') doc.text(BULLET, MARGIN, y);
    lines.forEach((line, i) => {
      if (i > 0) y += look.lineHeight;
      doc.text(line, MARGIN + bulletW, y);
    });
    y += look.lineHeight - look.size * 0.8;
    if (b.style === 'heading') {
      doc.line(MARGIN, y, pageW - MARGIN, y);
      y += 3;
    }
  }
  return pages;
}
