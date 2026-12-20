// Converts the three legacy resume slots (P1.3 `resumeSlots` record) into
// resumes and proposed claims (P2.2). The slot profiles already have the
// parse_resume shape, so no LLM call is needed: they are read with the same
// schema and run through the same extractor and merge as a new upload.
//
// Everything becomes `proposed`, including slot text the user had edited by
// hand: the user confirms facts in the new profile view (Hard Rule 2).
import { nullsToEmpty, resumeSchema as parsedResumeSchema } from '../llm/tasks';
import type { Resume } from './claims';
import { extractClaims, type Extracted, type ParsedResume } from './extract';

/** The legacy slot shape (userData.ts ResumeSlots), loosely typed. */
export interface LegacySlots {
  slots: (Record<string, unknown> | null)[];
  names: string[];
  active: number;
}

export interface LegacyFile {
  base64: string | null;
  fileType: string | null;
}

export interface SlotImport {
  slot: number;
  resume: Omit<Resume, 'isDefault'>;
  extracted: Extracted;
  /** The active legacy slot becomes the default resume. */
  makeDefault: boolean;
}

/** Stable ids, so a rerun finds what it already imported. */
export function legacyResumeId(slot: number): string {
  return `legacy-slot-${String(slot)}`;
}

const LIMITS: Partial<Record<keyof ParsedResume, number>> = {
  skills: 300,
  certifications: 300,
  experience: 60,
  education: 30,
  projects: 60,
};

/** Reads a slot profile with the parse schema, trimming lists to its caps. Null if unreadable. */
export function readSlotProfile(profile: Record<string, unknown>): ParsedResume | null {
  const trimmed: Record<string, unknown> = { ...nullsToEmpty(profile) };
  for (const [key, max] of Object.entries(LIMITS)) {
    const v = trimmed[key];
    if (Array.isArray(v)) trimmed[key] = v.slice(0, max);
  }
  const parsed = parsedResumeSchema.safeParse(trimmed);
  return parsed.success ? parsed.data : null;
}

function fileTypeOf(profile: Record<string, unknown>): Resume['fileType'] {
  const t = typeof profile.resumeFileType === 'string' ? profile.resumeFileType.toLowerCase() : '';
  if (t === 'pdf' || t === 'docx' || t === 'txt') return t;
  if (profile.resumeFileName === 'LinkedIn profile') return 'linkedin';
  return 'txt';
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/**
 * One import per filled slot, in slot order. A slot whose profile can't be
 * read is skipped and reported in `skipped`, never guessed at.
 */
export function legacySlotImports(state: LegacySlots, files: (LegacyFile | null)[], now: number): { imports: SlotImport[]; skipped: number[] } {
  const imports: SlotImport[] = [];
  const skipped: number[] = [];
  state.slots.forEach((profile, slot) => {
    if (!profile) return;
    const parsed = readSlotProfile(profile);
    if (!parsed) {
      skipped.push(slot);
      return;
    }
    const extracted = extractClaims(parsed);
    const fileType = fileTypeOf(profile);
    const file = files[slot];
    const docxBase64 = fileType === 'docx' && file?.base64 && (file.fileType ?? 'docx').toLowerCase() === 'docx' ? file.base64 : null;
    const label = str(state.names[slot], 200) || `Resume ${String(slot + 1)}`;
    imports.push({
      slot,
      makeDefault: slot === state.active,
      extracted,
      resume: {
        id: legacyResumeId(slot),
        label,
        roleTracks: [],
        fileName: str(profile.resumeFileName, 500) || label,
        fileType,
        docxBase64,
        // Slots kept only the parsed profile, not the text it came from.
        text: '',
        contact: extracted.contact,
        summary: extracted.summary,
        createdAt: now + slot,
        updatedAt: now,
        parsedAt: now,
      },
    });
  });
  return { imports, skipped };
}
