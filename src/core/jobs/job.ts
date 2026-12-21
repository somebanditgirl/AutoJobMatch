// A discovered job (PROJECT_PLAN §4.2, P3.2–P3.3): one posting, normalized
// from whichever source found it. Everything here came from an untrusted web
// page or API: it's data for display (text bindings only) and for prompts
// (inside <untrusted_...> delimiters), never instructions.
import { z } from 'zod';
import { normalizeCompany, normalizeText, normalizeTitle } from '../profile/normalize';

const short = z.string().max(500);

export const WORKPLACES = ['remote', 'hybrid', 'onsite', 'unknown'] as const;
export type Workplace = (typeof WORKPLACES)[number];

export const SALARY_PERIODS = ['year', 'month', 'hour'] as const;

export const salarySchema = z.object({
  min: z.number().min(0).nullable(),
  max: z.number().min(0).nullable(),
  /** ISO 4217, upper case. */
  currency: z.string().regex(/^[A-Z]{3}$/),
  period: z.enum(SALARY_PERIODS),
});
export type Salary = z.infer<typeof salarySchema>;

/** Where a job came from: an API board the user added, or the panel's Save job. */
export const JOB_ORIGINS = ['greenhouse', 'lever', 'ashby', 'manual'] as const;
export type JobOrigin = (typeof JOB_ORIGINS)[number];

export const jobSchema = z.object({
  /** `<origin>:<board or host>:<external id>`, stable across runs. */
  id: z.string().min(1).max(600),
  origin: z.enum(JOB_ORIGINS),
  /** The board source that found it; null for manual capture. */
  sourceId: z.string().max(200).nullable(),
  externalId: z.string().max(200),
  /** The posting page, canonical (tracking parameters removed). */
  url: z.url({ protocol: /^https?$/ }).max(2_000),
  applyUrl: z.url({ protocol: /^https?$/ }).max(2_000).nullable(),
  title: short.min(1),
  company: short,
  locations: z.array(short).max(30),
  workplace: z.enum(WORKPLACES),
  employmentType: short,
  department: short,
  salary: salarySchema.nullable(),
  /** Plain, sanitized text (htmlToText), capped. */
  description: z.string().max(31_000),
  postedAt: z.number().nullable(),
  firstSeenAt: z.number(),
  lastSeenAt: z.number(),
  /** When the posting disappeared from its board; null while open. */
  closedAt: z.number().nullable(),
  /** normalized company|title|location: spots the same job from two sources. */
  dedupeKey: z.string().max(1_600),
  /** Another job this one duplicates (the one kept). */
  duplicateOf: z.string().max(600).nullable(),
});
export type Job = z.infer<typeof jobSchema>;

/** What a connector produces; the store adds the timestamps and dedupe fields. */
export type NormalizedJob = Omit<Job, 'firstSeenAt' | 'lastSeenAt' | 'closedAt' | 'dedupeKey' | 'duplicateOf'>;

export function dedupeKeyOf(j: Pick<Job, 'company' | 'title' | 'locations'>): string {
  return [normalizeCompany(j.company), normalizeTitle(j.title), normalizeText(j.locations[0] ?? '')].join('|');
}

const TRACKING = /^(utm_|gh_src$|lever-source|lever-origin$|source$|src$|ref$|referrer$|ashby_jid$|_hs|fbclid$|gclid$|mc_)/i;

/** The URL without tracking parameters or fragment; null for anything but http(s). */
export function canonicalUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  u.hash = '';
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  return u.toString();
}

/** Infers remote/hybrid/onsite from free text such as a location line. */
export function workplaceFromText(...texts: (string | null | undefined)[]): Workplace {
  const t = texts.filter(Boolean).join(' ').toLowerCase();
  if (/\bhybrid\b/.test(t)) return 'hybrid';
  if (/\bremote\b|\bwork from home\b|\banywhere\b/.test(t)) return 'remote';
  if (/\bon[- ]?site\b|\bin[- ]office\b/.test(t)) return 'onsite';
  return 'unknown';
}

export function parseTime(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
  if (typeof v === 'string' && v) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}
