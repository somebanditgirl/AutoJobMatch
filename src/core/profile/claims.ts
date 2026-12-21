// The Master Profile as claims (AGENTS §7.1, PROJECT_PLAN §3.3, P2.2).
//
// A claim is one fact about the user: a role, one achievement within a role,
// a degree, a credential, a skill or a project. Generated resume lines and
// answers must cite the confirmed claims they rest on, so a claim is the unit
// the user confirms, edits or rejects.
//
// Rules this module encodes:
// - Claims parsed from a resume start `proposed`. Only the user makes one
//   `confirmed` (Hard Rule 2).
// - A claim found in several resumes keeps every source in `sourceResumeIds`.
// - Achievements are separate claims tied to their role (`roleId`), so a new
//   resume can never slip unconfirmed text into a confirmed role.
import { z } from 'zod';

export const CLAIM_KINDS = ['role', 'achievement', 'education', 'credential', 'skill', 'project'] as const;
export type ClaimKind = (typeof CLAIM_KINDS)[number];

export const CLAIM_STATUSES = ['proposed', 'inferred', 'confirmed', 'rejected'] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export const CLAIM_SOURCES = ['resume_parse', 'user_entry', 'interview', 'inference', 'review_approval'] as const;
export type ClaimSource = (typeof CLAIM_SOURCES)[number];

const SHORT = 300;
const LONG = 4_000;
const id = z.string().min(1).max(100);
const short = z.string().max(SHORT);

/** A date range as written, plus its normalized form when it could be read (dates.ts). */
export const dateRangeSchema = z.object({
  raw: short,
  /** YYYY or YYYY-MM. */
  start: z.string().regex(/^\d{4}(-\d{2})?$/).nullable(),
  /** YYYY, YYYY-MM or 'present'. */
  end: z.union([z.string().regex(/^\d{4}(-\d{2})?$/), z.literal('present')]).nullable(),
});
export type DateRange = z.infer<typeof dateRangeSchema>;

export const claimDataSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('role'), company: short, title: short, dates: dateRangeSchema, location: short }),
  z.object({ kind: z.literal('achievement'), roleId: id, text: z.string().min(1).max(LONG) }),
  z.object({ kind: z.literal('education'), school: short, degree: short, dates: dateRangeSchema, details: z.string().max(LONG) }),
  z.object({ kind: z.literal('credential'), name: short.min(1) }),
  z.object({ kind: z.literal('skill'), name: short.min(1) }),
  z.object({
    kind: z.literal('project'),
    name: short.min(1),
    description: z.string().max(LONG),
    technologies: z.array(short).max(100),
  }),
]);
export type ClaimData = z.infer<typeof claimDataSchema>;

/** How far an inferred skill reaches beyond what the user listed (PROJECT_PLAN §4.1, P2.6). */
export const INFERENCE_TIERS = ['entailed', 'adjacent', 'role_typical'] as const;
export type InferenceTier = (typeof INFERENCE_TIERS)[number];

/** Why a skill was inferred. Present on claims made by the inference job (source `inference`). */
export const inferenceSchema = z.object({
  tier: z.enum(INFERENCE_TIERS),
  confidence: z.number().min(0).max(1),
  /** Confirmed claims the inference rests on. Never empty. */
  evidenceClaimIds: z.array(id).min(1).max(20),
  rationale: z.string().max(SHORT),
  promptVersion: z.number().int().min(1),
  inferredAt: z.number(),
});
export type Inference = z.infer<typeof inferenceSchema>;

export const claimSchema = z.object({
  id,
  status: z.enum(CLAIM_STATUSES),
  source: z.enum(CLAIM_SOURCES),
  sourceResumeIds: z.array(id).max(500),
  data: claimDataSchema,
  /**
   * Added in P2.6 as an optional field: claims stored before it read
   * unchanged, so the record stays at version 1.
   */
  inference: inferenceSchema.optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Claim = z.infer<typeof claimSchema>;

/** Two claims that should be the same fact but disagree on one field. */
export const conflictSchema = z.object({
  id,
  field: z.enum(['dates', 'title']),
  /** [the claim already in the profile, the claim from the newer resume]. */
  claimIds: z.tuple([id, id]),
  status: z.enum(['open', 'resolved']),
  createdAt: z.number(),
  resolvedAt: z.number().nullable(),
});
export type ClaimConflict = z.infer<typeof conflictSchema>;

/** Contact details from a resume. Identity fields are filled by rules, never sent to an LLM to decide (§5.4). */
export const contactSchema = z.object({
  name: short,
  email: short,
  phone: short,
  location: short,
  linkedin: z.string().max(2_000),
  website: z.string().max(2_000),
});
export type Contact = z.infer<typeof contactSchema>;

export const RESUME_FILE_TYPES = ['pdf', 'docx', 'txt', 'linkedin'] as const;

export const resumeSchema = z.object({
  id,
  label: z.string().min(1).max(200),
  /** Role tracks such as "Backend" or "Eng Manager"; tie the resume to target titles. */
  roleTracks: z.array(z.string().min(1).max(100)).max(20),
  fileName: z.string().max(500),
  fileType: z.enum(RESUME_FILE_TYPES),
  /** The original DOCX, base64, kept as the tailoring template. Null for other types. */
  docxBase64: z.string().max(20_000_000).nullable(),
  /** The text the parse ran on. */
  text: z.string().max(200_000),
  contact: contactSchema,
  summary: z.string().max(LONG),
  isDefault: z.boolean(),
  createdAt: z.number(),
  updatedAt: z.number(),
  parsedAt: z.number(),
});
export type Resume = z.infer<typeof resumeSchema>;

/** A one-line description of a claim, for lists and prompts. */
export function claimLabel(data: ClaimData): string {
  switch (data.kind) {
    case 'role':
      return [data.title, data.company].filter(Boolean).join(' at ') + (data.dates.raw ? ` (${data.dates.raw})` : '');
    case 'achievement':
      return data.text;
    case 'education':
      return [data.degree, data.school].filter(Boolean).join(', ') + (data.dates.raw ? ` (${data.dates.raw})` : '');
    case 'credential':
    case 'skill':
    case 'project':
      return data.name;
  }
}
