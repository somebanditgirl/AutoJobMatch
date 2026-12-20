// Reads the text of an uploaded resume in the web app: PDF through pdf.js,
// DOCX through mammoth, plain text as is. The libraries are the same bundled
// copies the classic profile page uses (libs/), loaded on first use so pages
// that never upload don't pay for them. Extension-page CSP allows them
// ('self'); nothing is fetched from the network.

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MIN_TEXT_CHARS = 20;

export type ResumeFileType = 'pdf' | 'docx' | 'txt';

export interface FileText {
  fileType: ResumeFileType;
  text: string;
  /** The DOCX itself, base64, kept as the tailoring template. Null for other types. */
  docxBase64: string | null;
}

interface PdfJs {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument(src: { data: ArrayBuffer }): {
    promise: Promise<{ numPages: number; getPage(n: number): Promise<{ getTextContent(): Promise<{ items: { str?: string }[] }> }> }>;
  };
}
interface Mammoth {
  extractRawText(input: { arrayBuffer: ArrayBuffer }): Promise<{ value: string }>;
}
type LibWindow = Window & { pdfjsLib?: PdfJs; mammoth?: Mammoth };

const loading = new Map<string, Promise<void>>();

function loadScript(path: string): Promise<void> {
  let p = loading.get(path);
  if (!p) {
    p = new Promise<void>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = chrome.runtime.getURL(path);
      s.onload = () => {
        resolve();
      };
      s.onerror = () => {
        loading.delete(path);
        reject(new Error(`Could not load ${path}`));
      };
      document.head.append(s);
    });
    loading.set(path, p);
  }
  return p;
}

export function fileTypeOf(name: string): ResumeFileType | null {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'pdf' || ext === 'docx' || ext === 'txt') return ext;
  return null;
}

async function pdfText(buf: ArrayBuffer): Promise<string> {
  await loadScript('libs/pdf.min.js');
  const lib = (window as LibWindow).pdfjsLib;
  if (!lib) throw new Error('PDF reader failed to start');
  lib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('libs/pdf.worker.min.js');
  const pdf = await lib.getDocument({ data: buf }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const content = await (await pdf.getPage(i)).getTextContent();
    pages.push(content.items.map((it) => it.str ?? '').join(' '));
  }
  return pages.join('\n');
}

async function docxText(buf: ArrayBuffer): Promise<string> {
  await loadScript('libs/mammoth.browser.min.js');
  const lib = (window as LibWindow).mammoth;
  if (!lib) throw new Error('DOCX reader failed to start');
  return (await lib.extractRawText({ arrayBuffer: buf })).value;
}

export function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** User-facing message for a file that couldn't be read. */
export function readError(type: ResumeFileType, err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (type === 'pdf') {
    if (/password|encrypted/i.test(raw)) return 'This PDF is password-protected. Remove the password and upload it again.';
    if (/invalid ?pdf|missing.*pdf/i.test(raw)) return 'This file is not a valid PDF. Re-save it as PDF or upload a DOCX.';
    return 'Could not read this PDF. Try re-saving it, or upload it as DOCX.';
  }
  if (type === 'docx') return 'Could not read this DOCX. Re-save it from Word or Google Docs and upload it again.';
  return 'Could not read this file.';
}

/** Reads a resume file. Throws an Error with a user-facing message. */
export async function readResumeFile(file: File): Promise<FileText> {
  const fileType = fileTypeOf(file.name);
  if (!fileType) throw new Error('Upload a PDF, DOCX or TXT file.');
  if (file.size > MAX_FILE_BYTES) throw new Error('This file is over 10 MB. Upload a smaller copy.');
  let text: string;
  let docxBase64: string | null = null;
  try {
    if (fileType === 'txt') {
      text = await file.text();
    } else {
      const buf = await file.arrayBuffer();
      if (fileType === 'pdf') {
        text = await pdfText(buf);
      } else {
        text = await docxText(buf);
        docxBase64 = toBase64(buf);
      }
    }
  } catch (err) {
    throw new Error(readError(fileType, err), { cause: err });
  }
  text = text.trim();
  if (text.length < MIN_TEXT_CHARS) {
    throw new Error(fileType === 'pdf' ? 'No text found in this PDF. If it is a scan, upload a DOCX or a text-based PDF.' : 'This file has almost no text.');
  }
  return { fileType, text, docxBase64 };
}
