// @vitest-environment node
// The resume and cover-letter files built with the real jsPDF and JSZip the
// service worker uses, read back and put through the ATS check (P5.3).
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { buildCoverLetterDocxParts } from '../../lib/coverLetterDocx.mjs';
import { populateCoverLetterPdf } from '../../lib/coverLetterPdf.mjs';
import { fileService } from '../../src/background/tailor/fileService';
import { RESUME } from '../fixtures/tailoredResume';

// Loaded as CommonJS: libs/jspdf.es.min.js is a UMD bundle the extension
// build handles but Vitest can't import as a module, and JSZip's ESM wrapper
// doesn't load under Vitest either.
const require = createRequire(import.meta.url);
const { jsPDF } = require('../../libs/jspdf.es.min.js');
const JSZip = require('../../libs/jszip.min.js');

const deps = {
  zip: async (parts) => {
    const zip = new JSZip();
    for (const [path, xml] of Object.entries(parts)) zip.file(path, xml);
    return zip.generateAsync({ type: 'uint8array' });
  },
  readDocx: async (bytes) => {
    const file = (await JSZip.loadAsync(bytes)).file('word/document.xml');
    return file ? file.async('string') : null;
  },
  newPdf: () => new jsPDF({ unit: 'pt', format: 'letter', compress: false }),
  letterDocxParts: (input) => buildCoverLetterDocxParts(input),
  populateLetterPdf: (doc, input) => populateCoverLetterPdf(doc, input),
};

const artifact = (resume) => ({ id: 'j#resume#1', jobId: 'j', kind: 'resume', version: 1, createdAt: 0, origin: { promptVersion: 1, provider: null, model: null, usd: null }, report: { dropped: [], regenerated: false }, resume });
const LETTER = {
  id: 'j#cover_letter#1',
  jobId: 'j',
  kind: 'cover_letter',
  version: 1,
  createdAt: 0,
  origin: { promptVersion: 2, provider: null, model: null, usd: null },
  report: { dropped: [], regenerated: false },
  letter: {
    salutation: 'Dear Hiring Manager,',
    paragraphs: [
      { text: 'I am applying for the Backend Engineer role at Initech. At Globex I cut API latency by 40% with Redis caching, and I have built Python services for nine years across two companies, most recently leading a team of four engineers through a payments rewrite.', sourceClaimIds: ['a1'] },
      { text: 'Before that, at Acme, I built Python dashboards used by 1,200 support agents every day.', sourceClaimIds: ['a2'] },
    ],
    signOff: 'Sincerely,',
  },
};

describe('files built with the real libraries', () => {
  const files = fileService(deps);

  it('a resume DOCX and PDF both pass the ATS check', async () => {
    for (const format of ['docx', 'pdf']) {
      const f = await files.resume(artifact(RESUME), format, new Set(['s2']), 'Initech');
      expect(f.check, format).toEqual({ ok: true, problems: [] });
      expect(f.filename).toBe(`Sam_Example_Resume_Initech.${format}`);
      expect(f.bytes.length).toBeGreaterThan(500);
    }
  });

  it('a cover letter DOCX and PDF from the cover-letter libs both pass', async () => {
    for (const format of ['docx', 'pdf']) {
      const f = await files.letter(LETTER, RESUME.contact, 'Initech', 'December 24, 2026', format);
      expect(f.check, format).toEqual({ ok: true, problems: [] });
      expect(f.filename).toBe(`Sam_Example_Cover_Letter_Initech.${format}`);
    }
  });

  it("fails a PDF whose text the built-in font can't encode, while the DOCX passes", async () => {
    const r = { ...RESUME, contact: { ...RESUME.contact, name: 'Łukasz Przykład' } };
    const pdf = await files.resume(artifact(r), 'pdf', new Set(), 'Initech');
    expect(pdf.check.ok).toBe(false);
    expect(pdf.check.problems.join(' ')).toMatch(/Your name|can't be shown/);
    const docx = await files.resume(artifact(r), 'docx', new Set(), 'Initech');
    expect(docx.check.ok).toBe(true);
    expect(docx.filename).toBe('Lukasz_Przyklad_Resume_Initech.docx');
  });
});
