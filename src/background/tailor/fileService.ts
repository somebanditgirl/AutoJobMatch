// Resume and cover-letter files (P5.3), worker side. Builds a DOCX or PDF
// from a saved artifact, reads its text back and runs the ATS check
// (core/builders/atsCheck.ts). A file that fails the check is not handed
// out: the caller gets the problems instead (AGENTS §7.2).
//
// The zip and PDF libraries are injected (background.js passes JSZip and
// jsPDF, and the cover-letter libs in lib/), so this module stays testable.
import { checkExtraction, type AtsCheck } from '../../core/builders/atsCheck';
import { DOCX_MIME, docxParts } from '../../core/builders/docx';
import { bytesToLatin1, docxText, pdfText } from '../../core/builders/extract';
import { contactLine, letterBlocks, resumeBlocks, type Block, type LetterParts } from '../../core/builders/layout';
import { populatePdf, type PdfDoc } from '../../core/builders/pdf';
import type { LetterArtifact, ResumeArtifact } from '../../storage/artifactStore';

export type FileFormat = 'docx' | 'pdf';

/** What the cover-letter libs take (lib/coverLetterDocx.mjs, lib/coverLetterPdf.mjs). */
export interface LetterLibInput {
  name: string;
  contactLine: string;
  today: string;
  recipient: string[];
  salutation: string;
  paragraphs: string[];
  signOff: string;
  signature: string;
}

export interface FileDeps {
  /** Zips OOXML parts into .docx bytes. */
  zip: (parts: Record<string, string>) => Promise<Uint8Array>;
  /** word/document.xml of .docx bytes, or null when it isn't there. */
  readDocx: (bytes: Uint8Array) => Promise<string | null>;
  /** A new US Letter jsPDF document in points, uncompressed. */
  newPdf: () => PdfDoc & { output: (type: 'arraybuffer') => ArrayBuffer };
  letterDocxParts: (input: LetterLibInput) => Record<string, string>;
  populateLetterPdf: (doc: PdfDoc, input: LetterLibInput) => void;
}

export interface BuiltFile {
  format: FileFormat;
  mime: string;
  filename: string;
  bytes: Uint8Array;
  check: AtsCheck;
}

const PDF_MIME = 'application/pdf';

// Letters NFKD doesn't split into a base letter and an accent.
const FOLD: Record<string, string> = { Ł: 'L', ł: 'l', Ø: 'O', ø: 'o', Đ: 'D', đ: 'd', ß: 'ss', Æ: 'AE', æ: 'ae', Œ: 'OE', œ: 'oe', Þ: 'Th', þ: 'th' };

/** "Ada_Lovelace_Resume_Acme.pdf": ASCII letters, digits and underscores only. */
export function fileName(parts: readonly string[], format: FileFormat): string {
  const stem = parts
    .map((p) =>
      p
        .replace(/[ŁłØøĐđßÆæŒœÞþ]/g, (c) => FOLD[c] ?? '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^A-Za-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, ''),
    )
    .filter(Boolean)
    .join('_')
    .slice(0, 120);
  return `${stem || 'document'}.${format}`;
}

function letterInput(a: LetterArtifact, r: ResumeArtifact['resume']['contact'], company: string, today: string): { lib: LetterLibInput; parts: LetterParts } {
  const recipient = ['Hiring Manager', company].filter((s) => s.trim());
  const paragraphs = a.letter.paragraphs.map((p) => p.text);
  const parts: LetterParts = { name: r.name, contact: contactLine(r), date: today, recipient, salutation: a.letter.salutation, paragraphs, signOff: a.letter.signOff };
  const lib: LetterLibInput = { name: r.name, contactLine: parts.contact, today, recipient, salutation: parts.salutation, paragraphs, signOff: parts.signOff, signature: r.name };
  return { lib, parts };
}

export function fileService(deps: FileDeps) {
  async function check(format: FileFormat, bytes: Uint8Array, blocks: readonly Block[]): Promise<AtsCheck> {
    if (format === 'pdf') return checkExtraction(pdfText(bytesToLatin1(bytes)), blocks);
    const xml = await deps.readDocx(bytes);
    return xml === null ? { ok: false, problems: ["The file couldn't be read back."] } : checkExtraction(docxText(xml), blocks);
  }

  async function render(format: FileFormat, blocks: readonly Block[], docx: () => Record<string, string>, pdf: (doc: PdfDoc) => void): Promise<{ bytes: Uint8Array; check: AtsCheck }> {
    let bytes: Uint8Array;
    if (format === 'docx') {
      bytes = await deps.zip(docx());
    } else {
      const doc = deps.newPdf();
      pdf(doc);
      bytes = new Uint8Array(doc.output('arraybuffer'));
    }
    return { bytes, check: await check(format, bytes, blocks) };
  }

  return {
    /** The resume as a file, with inferred skills only where the user ticked them. */
    resume: async (a: ResumeArtifact, format: FileFormat, approvedInferred: ReadonlySet<string>, company: string): Promise<BuiltFile> => {
      const blocks = resumeBlocks(a.resume, approvedInferred);
      const { bytes, check: result } = await render(
        format,
        blocks,
        () => docxParts(blocks),
        (doc) => populatePdf(doc, blocks),
      );
      return { format, mime: format === 'pdf' ? PDF_MIME : DOCX_MIME, filename: fileName([a.resume.contact.name, 'Resume', company], format), bytes, check: result };
    },
    /** The cover letter as a file; the header uses the resume's contact details. */
    letter: async (a: LetterArtifact, contact: ResumeArtifact['resume']['contact'], company: string, today: string, format: FileFormat): Promise<BuiltFile> => {
      const { lib, parts } = letterInput(a, contact, company, today);
      const blocks = letterBlocks(parts);
      const { bytes, check: result } = await render(
        format,
        blocks,
        () => deps.letterDocxParts(lib),
        (doc) => {
          deps.populateLetterPdf(doc, lib);
        },
      );
      return { format, mime: format === 'pdf' ? PDF_MIME : DOCX_MIME, filename: fileName([contact.name, 'Cover_Letter', company], format), bytes, check: result };
    },
  };
}

export type FileService = ReturnType<typeof fileService>;
