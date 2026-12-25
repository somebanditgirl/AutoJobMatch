import { describe, expect, it } from 'vitest';
import { checkExtraction, normText } from '../../src/core/builders/atsCheck';
import { docxParts, escapeXml } from '../../src/core/builders/docx';
import { docxText, pdfText } from '../../src/core/builders/extract';
import { contactLine, formatDates, letterBlocks, resumeBlocks } from '../../src/core/builders/layout';
import { populatePdf, type PdfDoc } from '../../src/core/builders/pdf';
import { RESUME } from '../fixtures/tailoredResume';

describe('layout', () => {
  it('formats dates one way, years only when either end lacks a month', () => {
    expect(formatDates({ raw: '01/2021 - now', start: '2021-01', end: 'present' })).toBe('Jan 2021 – Present');
    expect(formatDates({ raw: '', start: '2018', end: '2021-02' })).toBe('2018 – 2021');
    expect(formatDates({ raw: '', start: '2019-06', end: '2019-06' })).toBe('Jun 2019');
    expect(formatDates({ raw: 'Summer 2019', start: null, end: null })).toBe('Summer 2019');
  });

  it('puts contact details in the body, standard headings, and leaves out empty sections', () => {
    const blocks = resumeBlocks(RESUME);
    expect(blocks.slice(0, 2)).toEqual([
      { style: 'name', text: 'Sam Example' },
      { style: 'contact', text: 'sam@example.com | +1 555 010 0199 | Austin, TX | linkedin.com/in/sam-example' },
    ]);
    expect(blocks.filter((b) => b.style === 'heading').map((b) => b.text)).toEqual(['Summary', 'Experience', 'Education', 'Certifications', 'Skills']);
    expect(blocks).toContainEqual({ style: 'entry', text: 'Senior Python Engineer, Globex' });
    expect(blocks).toContainEqual({ style: 'meta', text: 'Remote | Jan 2021 – Present' });
  });

  it('includes inferred skills only when ticked (Hard Rule 2)', () => {
    const skills = (ticked: string[]) => resumeBlocks(RESUME, new Set(ticked)).at(-1)?.text;
    expect(skills([])).toBe('Kafka');
    expect(skills(['s2'])).toBe('Kafka, Rust');
  });

  it('lays out a letter in the cover-letter libs\' order', () => {
    const blocks = letterBlocks({ name: 'Sam Example', contact: 'sam@example.com', date: 'December 24, 2026', recipient: ['Hiring Manager', 'Initech'], salutation: 'Dear Hiring Manager,', paragraphs: ['One.', 'Two.'], signOff: 'Sincerely,' });
    expect(blocks.map((b) => b.text)).toEqual(['Sam Example', 'sam@example.com', 'December 24, 2026', 'Hiring Manager', 'Initech', 'Dear Hiring Manager,', 'One.', 'Two.', 'Sincerely,', 'Sam Example']);
    expect(contactLine({ ...RESUME.contact, phone: ' ', location: '' })).toBe('sam@example.com | linkedin.com/in/sam-example');
  });
});

describe('DOCX', () => {
  it('escapes text and drops control characters XML forbids', () => {
    expect(escapeXml('A&B <x> "q" \'s\u0001')).toBe('A&amp;B &lt;x&gt; &quot;q&quot; &apos;s');
  });

  it('has no header, footer, table, text box or image parts', () => {
    const parts = docxParts(resumeBlocks(RESUME));
    expect(Object.keys(parts).sort()).toEqual(['[Content_Types].xml', '_rels/.rels', 'word/_rels/document.xml.rels', 'word/document.xml']);
    const xml = parts['word/document.xml'] ?? '';
    for (const tag of ['<w:tbl', '<w:txbxContent', '<w:drawing', '<w:pict', '<w:headerReference', '<w:footerReference', '<w:cols ']) expect(xml).not.toContain(tag);
  });

  it('reads back every block, in order', () => {
    const blocks = resumeBlocks(RESUME, new Set(['s2']));
    const text = docxText(docxParts(blocks)['word/document.xml'] ?? '');
    expect(text).toContain('Cut API latency by 40% with Redis caching & connection pooling');
    expect(checkExtraction(text, blocks)).toEqual({ ok: true, problems: [] });
  });
});

describe('PDF text extraction', () => {
  const stream = (body: string) => `%PDF-1.3\n1 0 obj\n<< /Length 9 >>\nstream\n${body}\nendstream\nendobj\n`;

  it('reads literal strings with escapes, WinAnsi bytes and hex strings', () => {
    const body = 'BT /F1 11 Tf 72 720 Td (Caf\\351 \\(x\\) \\\\ 50%) Tj ET\nBT 72 700 Td <48692E> Tj T* (\\225 next \\227 line) Tj ET';
    expect(pdfText(stream(body))).toBe('Café (x) \\ 50%\nHi.\n• next — line');
  });

  it('reads TJ arrays as one line', () => {
    expect(pdfText(stream('BT 72 720 Td [(Sen) -20 (ior)] TJ ET'))).toBe('Senior');
  });

  it('ignores streams without text', () => {
    expect(pdfText(stream('0 0 m 100 100 l S'))).toBe('');
  });
});

describe('ATS check', () => {
  const blocks = resumeBlocks(RESUME);

  it('normalizes case, dashes, quotes and spacing', () => {
    expect(normText('  Jan 2021 —  “Present”\u00a0')).toBe('jan 2021 - "present"');
  });

  it('fails when a block is missing or out of order, naming what', () => {
    const lines = blocks.map((b) => b.text);
    const missing = checkExtraction(lines.filter((t) => t !== 'sam@example.com | +1 555 010 0199 | Austin, TX | linkedin.com/in/sam-example').join('\n'), blocks);
    expect(missing.ok).toBe(false);
    expect(missing.problems[0]).toMatch(/^Your contact details doesn't come through/);
    const swapped = [...lines];
    const i = swapped.indexOf('Engineer, Acme');
    const j = swapped.indexOf('Senior Python Engineer, Globex');
    [swapped[i], swapped[j]] = [swapped[j] ?? '', swapped[i] ?? ''];
    expect(checkExtraction(swapped.join('\n'), blocks).problems.some((p) => p.includes('comes out of order'))).toBe(true);
  });

  it('fails garbled two-byte text', () => {
    const r = checkExtraction(`S\u0000a\u0000m ${blocks.map((b) => b.text).join(' ')}`, blocks);
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toMatch(/can't be shown in this format/);
  });
});

describe('populatePdf', () => {
  function fakeDoc(height = 792) {
    const calls: { text: string; y: number; page: number }[] = [];
    let page = 1;
    const doc: PdfDoc = {
      internal: { pageSize: { getWidth: () => 612, getHeight: () => height } },
      setFont: () => undefined,
      setFontSize: () => undefined,
      setTextColor: () => undefined,
      text: (text, _x, y) => {
        calls.push({ text, y, page });
      },
      splitTextToSize: (text) => [text],
      addPage: () => {
        page++;
      },
      line: () => undefined,
    };
    return { doc, calls };
  }

  it('draws every block once, top to bottom, with a bullet mark before bullets', () => {
    const { doc, calls } = fakeDoc();
    expect(populatePdf(doc, resumeBlocks(RESUME))).toBe(1);
    const texts = calls.map((c) => c.text);
    expect(texts.slice(0, 2)).toEqual(['Sam Example', 'sam@example.com | +1 555 010 0199 | Austin, TX | linkedin.com/in/sam-example']);
    expect(texts[texts.indexOf('Cut API latency by 40% with Redis caching & connection pooling') - 1]).toBe('•');
    const ys = calls.filter((c) => c.text !== '•').map((c) => c.y);
    expect([...ys].sort((a, b) => a - b)).toEqual(ys);
  });

  it('adds pages when the content runs past the bottom margin', () => {
    const { doc, calls } = fakeDoc(300);
    const pages = populatePdf(doc, resumeBlocks(RESUME));
    expect(pages).toBeGreaterThan(1);
    expect(calls.every((c) => c.y <= 300 - 54 + 14)).toBe(true);
  });
});
