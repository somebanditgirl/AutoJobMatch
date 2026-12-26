// Writes resume blocks as the OOXML parts of a .docx (P5.3). Pure: returns
// { zipPath: xml } for the service worker to zip with JSZip. Single column,
// real text runs, standard heading text, no header or footer part, no
// tables, text boxes or images (AGENTS §7.2).
import { BULLET, type Block } from './layout';

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const FONT = '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>';

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** Escapes text for a <w:t> element. Control characters XML can't hold are dropped. */
export function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    // eslint-disable-next-line no-control-regex -- stripping the control characters XML 1.0 forbids
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

interface Look {
  /** Run properties. */
  r: string;
  /** Paragraph properties. */
  p: string;
}

// Sizes are half-points (22 = 11pt); spacing is twentieths of a point.
const LOOKS: Record<Exclude<Block['style'], 'gap'>, Look> = {
  name: { r: `${FONT}<w:b/><w:sz w:val="32"/>`, p: '<w:spacing w:after="40"/>' },
  contact: { r: `${FONT}<w:sz w:val="20"/>`, p: '<w:spacing w:after="160"/>' },
  heading: {
    r: `${FONT}<w:b/><w:caps/><w:sz w:val="24"/>`,
    p: '<w:keepNext/><w:spacing w:before="200" w:after="60"/><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="000000"/></w:pBdr>',
  },
  entry: { r: `${FONT}<w:b/><w:sz w:val="22"/>`, p: '<w:keepNext/><w:spacing w:before="100" w:after="0"/>' },
  meta: { r: `${FONT}<w:i/><w:sz w:val="20"/>`, p: '<w:keepNext/><w:spacing w:after="40"/>' },
  bullet: { r: `${FONT}<w:sz w:val="22"/>`, p: '<w:spacing w:after="20"/><w:ind w:left="360" w:hanging="216"/>' },
  text: { r: `${FONT}<w:sz w:val="22"/>`, p: '<w:spacing w:after="60"/>' },
};

function paragraph(b: Block): string {
  if (b.style === 'gap') return '<w:p/>';
  const look = LOOKS[b.style];
  // A typed bullet character rather than a Word list: every parser reads it, and it needs no numbering part.
  const text = b.style === 'bullet' ? `${BULLET}\t${b.text}` : b.text;
  const runs = text
    .split('\t')
    .map((seg, i) => `${i > 0 ? '<w:tab/>' : ''}<w:t xml:space="preserve">${escapeXml(seg)}</w:t>`)
    .join('');
  return `<w:p><w:pPr>${look.p}</w:pPr><w:r><w:rPr>${look.r}</w:rPr>${runs}</w:r></w:p>`;
}

/** The parts of a .docx holding `blocks`, US Letter with 0.75-inch margins. */
export function docxParts(blocks: readonly Block[]): Record<string, string> {
  const documentXml =
    `${XML_DECL}<w:document xmlns:w="${W_NS}"><w:body>` +
    blocks.map(paragraph).join('') +
    '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>' +
    '</w:body></w:document>';
  return {
    '[Content_Types].xml':
      `${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>',
    '_rels/.rels':
      `${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>',
    'word/_rels/document.xml.rels': `${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`,
    'word/document.xml': documentXml,
  };
}
