// Turns a parsed resume (the parse_resume task's output, src/core/llm/tasks.ts)
// into claim data. Deterministic: it only splits and copies what the parse
// returned; it adds nothing. Every claim it yields is `proposed` until the
// user confirms it.
import { z } from 'zod';
import type { resumeSchema as parsedResumeSchema } from '../llm/tasks';
import { claimDataSchema, contactSchema, type ClaimData, type Contact } from './claims';
import { parseDateRange } from './dates';

export type ParsedResume = z.infer<typeof parsedResumeSchema>;

type RoleData = Extract<ClaimData, { kind: 'role' }>;
type OtherData = Exclude<ClaimData, { kind: 'role' | 'achievement' }>;

export interface ExtractedRole {
  role: RoleData;
  /** Achievement texts, in resume order. */
  achievements: string[];
}

export interface Extracted {
  contact: Contact;
  summary: string;
  roles: ExtractedRole[];
  /** Education, credentials, skills and projects, in resume order. */
  others: OtherData[];
}

const MAX_FIELD = 300;
const MAX_TEXT = 4_000;

const str = (v: string | null | undefined, max = MAX_FIELD) => (v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

const BULLET = /^\s*(?:[-*•●▪◦·‣–—]|\d{1,2}[.)])\s+/;

/**
 * Splits a role description into achievement lines: one per line or bullet.
 * A paragraph without line breaks stays one achievement, since splitting
 * sentences would break "e.g." and "U.S." and could cut a fact in two.
 */
export function splitAchievements(description: string | null | undefined): string[] {
  const text = (description ?? '').replace(/\r\n?/g, '\n');
  // Inline bullets ("• one • two") become lines too.
  const lines = text.replace(/\s+[•●▪◦‣]\s+/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    const clean = str(line.replace(BULLET, ''), MAX_TEXT);
    if (clean.length >= 3) out.push(clean);
  }
  return out;
}

/**
 * Splits skill entries that bundle several skills ("Languages: Python, Go")
 * into one per skill. Entries too long to be a skill name are dropped.
 */
export function splitSkills(skills: readonly (string | null)[]): string[] {
  const out: string[] = [];
  for (const entry of skills) {
    const withoutLabel = (entry ?? '').replace(/^[^:,;|]{1,40}:\s*/, '');
    for (const part of withoutLabel.split(/[,;|•\n]/)) {
      const name = str(part);
      if (name && name.length <= 80) out.push(name);
    }
  }
  return out;
}

const roleDataSchema = claimDataSchema.options[0];
const otherDataSchema = z.discriminatedUnion('kind', [claimDataSchema.options[2], claimDataSchema.options[3], claimDataSchema.options[4], claimDataSchema.options[5]]);

/** Validates an Extracted value read back from storage (a pending re-upload). */
export const extractedSchema = z.object({
  contact: contactSchema,
  summary: z.string().max(MAX_TEXT),
  roles: z.array(z.object({ role: roleDataSchema, achievements: z.array(z.string().min(1).max(MAX_TEXT)).max(200) })).max(60),
  others: z.array(otherDataSchema).max(1_000),
});

export function extractClaims(parsed: ParsedResume): Extracted {
  const roles: ExtractedRole[] = [];
  for (const e of parsed.experience) {
    const company = str(e.company);
    const title = str(e.title);
    if (!company && !title) continue;
    roles.push({
      role: { kind: 'role', company, title, dates: parseDateRange(e.dates), location: '' },
      achievements: splitAchievements(e.description),
    });
  }

  const others: OtherData[] = [];
  for (const ed of parsed.education) {
    const school = str(ed.school);
    const degree = str(ed.degree);
    if (!school && !degree) continue;
    others.push({ kind: 'education', school, degree, dates: parseDateRange(ed.dates), details: str(ed.details, MAX_TEXT) });
  }
  for (const c of parsed.certifications) {
    const name = str(c);
    if (name) others.push({ kind: 'credential', name });
  }
  for (const name of splitSkills(parsed.skills)) others.push({ kind: 'skill', name });
  for (const p of parsed.projects) {
    const name = str(p.name);
    if (!name) continue;
    const technologies = p.technologies.map((t) => str(t)).filter(Boolean).slice(0, 100);
    others.push({ kind: 'project', name, description: str(p.description, MAX_TEXT), technologies });
  }

  return {
    contact: {
      name: str(parsed.name),
      email: str(parsed.email),
      phone: str(parsed.phone),
      location: str(parsed.location),
      linkedin: str(parsed.linkedin, 2_000),
      website: str(parsed.website, 2_000),
    },
    summary: str(parsed.summary, MAX_TEXT),
    roles,
    others,
  };
}
