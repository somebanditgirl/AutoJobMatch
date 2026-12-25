// The ATS-safe layout shared by the resume and cover-letter files (P5.3,
// AGENTS §7.2): one column, standard headings, real text, no tables,
// columns, text boxes, icons, images or skill bars, and contact details in
// the body, never in a header or footer.
//
// A layout is a flat list of blocks. The DOCX and PDF writers render the same
// blocks, and the ATS check (atsCheck.ts) expects to read the same blocks
// back, in order, from each file.
import type { DateRange } from '../profile/claims';
import type { TailoredResume } from '../tailor/resume';

export type BlockStyle = 'name' | 'contact' | 'heading' | 'entry' | 'meta' | 'bullet' | 'text' | 'gap';

export interface Block {
  style: BlockStyle;
  text: string;
}

export const BULLET = '•';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

function formatPoint(p: string | null, withMonth: boolean): string | null {
  if (!p) return null;
  if (p === 'present') return 'Present';
  const m = /^(\d{4})(?:-(\d{2}))?$/.exec(p);
  if (!m) return null;
  const month = withMonth && m[2] ? MONTHS[Number(m[2]) - 1] : undefined;
  return month ? `${month} ${m[1] ?? ''}` : (m[1] ?? null);
}

const hasMonth = (p: string | null): boolean => p === null || p === 'present' || /^\d{4}-\d{2}$/.test(p);

/**
 * One date format across the whole resume ("Jan 2020 – Present", or
 * "2018 – 2021" when either end has no month), from the normalized dates;
 * the text as written when they couldn't be read.
 */
export function formatDates(d: DateRange): string {
  const withMonth = hasMonth(d.start) && hasMonth(d.end);
  const start = formatPoint(d.start, withMonth);
  const end = formatPoint(d.end, withMonth);
  if (start && end) return start === end ? start : `${start} – ${end}`;
  if (end) return end;
  if (start) return start;
  return d.raw.trim();
}

/** "a@b.com | (555) 010-2030 | Austin, TX | linkedin.com/in/x", without empty parts. */
export function contactLine(c: TailoredResume['contact']): string {
  return [c.email, c.phone, c.location, c.linkedin, c.website].map((s) => s.trim()).filter(Boolean).join(' | ');
}

const clean = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * The resume's blocks. Inferred skills appear only when the user ticked them
 * in Review (`approvedInferred`, Hard Rule 2); unticked ones are left out.
 */
export function resumeBlocks(r: TailoredResume, approvedInferred: ReadonlySet<string> = new Set()): Block[] {
  const out: Block[] = [];
  const push = (style: BlockStyle, text: string) => {
    const t = clean(text);
    if (t) out.push({ style, text: t });
  };
  const section = (title: string, body: () => void) => {
    const before = out.length;
    out.push({ style: 'heading', text: title });
    body();
    if (out.length === before + 1) out.pop(); // nothing under it
  };

  push('name', r.contact.name);
  push('contact', contactLine(r.contact));
  if (r.summary) section('Summary', () => { push('text', r.summary?.text ?? ''); });
  section('Experience', () => {
    for (const role of r.roles) {
      push('entry', [role.title, role.company].filter((s) => s.trim()).join(', '));
      push('meta', [role.location, role.dates].filter((s) => s.trim()).join(' | '));
      for (const b of role.bullets) push('bullet', b.text);
    }
  });
  section('Projects', () => {
    for (const p of r.projects) {
      push('entry', p.name);
      push('text', p.description);
      if (p.technologies.length > 0) push('meta', `Technologies: ${p.technologies.join(', ')}`);
    }
  });
  section('Education', () => {
    for (const e of r.education) {
      push('entry', [e.degree, e.school].filter((s) => s.trim()).join(', '));
      push('meta', e.dates);
    }
  });
  section('Certifications', () => {
    for (const c of r.credentials) push('bullet', c.name);
  });
  const skills = r.skills.filter((s) => s.status === 'confirmed' || approvedInferred.has(s.claimId)).map((s) => s.name);
  section('Skills', () => { push('text', skills.join(', ')); });
  return out;
}

export interface LetterParts {
  name: string;
  contact: string;
  date: string;
  recipient: string[];
  salutation: string;
  paragraphs: string[];
  signOff: string;
}

/** The cover letter's blocks, in the order the cover-letter libs lay them out. */
export function letterBlocks(l: LetterParts): Block[] {
  const out: Block[] = [];
  const push = (style: BlockStyle, text: string) => {
    const t = clean(text);
    if (t) out.push({ style, text: t });
  };
  push('name', l.name);
  push('contact', l.contact);
  push('text', l.date);
  for (const line of l.recipient) push('text', line);
  push('text', l.salutation);
  for (const p of l.paragraphs) push('text', p);
  push('text', l.signOff);
  push('text', l.name);
  return out;
}
