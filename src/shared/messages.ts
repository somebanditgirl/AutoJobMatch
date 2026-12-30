// Every message the service worker accepts, as one Zod discriminated union
// (AGENTS §5.1). Messages are validated on receipt; unknown types and
// malformed payloads are rejected before any handler runs.
//
// Shapes mirror what the legacy callers (content.js, profile.js) send today.
// Large legacy blobs (profile, settings, job records, form fields) are
// `looseObject`s: their top level must be an object, and unknown keys pass
// through unchanged, because the legacy handlers store them as-is. Tighten
// these as the data moves into typed stores (P1).
import { z } from 'zod';
import { ONBOARDING_STEPS, preferencesSchema } from '../core/preferences/schema';
import { fieldDescriptorSchema, MAX_FIELDS } from '../core/fill/field';
import { claimAddSchema, claimEditSchema } from '../core/profile/edits';
import { MAX_INTERVIEW_EVERY_DAYS, MIN_INTERVIEW_EVERY_DAYS } from '../core/interview/periodic';

// Caps for text that can originate in a web page. Generous enough for real
// job descriptions and forms; small enough to stop a page from pushing
// megabytes into prompts or storage.
const JD_MAX = 200_000;
const TEXT_MAX = 20_000;
const SHORT_MAX = 1_000;
const LIST_MAX = 500;

const jd = z.string().max(JD_MAX);
const text = z.string().max(TEXT_MAX);
const short = z.string().max(SHORT_MAX);
const skillList = z.array(short).max(LIST_MAX);
const blob = z.looseObject({});
const optionalShort = short.nullish();
const recordId = z.string().min(1).max(100);
const roleTracks = z.array(z.string().trim().min(1).max(100)).max(20);

const jobRecord = z.looseObject({
  title: optionalShort,
  company: optionalShort,
  url: z.string().max(4_000).nullish(),
  // The posting's text, for manual capture into Jobs (P3.2). Sanitized in the worker.
  description: jd.nullish(),
});

export const messageSchema = z.discriminatedUnion('type', [
  // ── Settings and connection (extension pages only) ─────────────────────
  z.object({ type: z.literal('TEST_CONNECTION') }),
  // apiKey is a key typed into the form but not saved yet; omitted → the saved key.
  z.object({ type: z.literal('LIST_MODELS'), provider: short, apiKey: short.optional() }),
  // Returns settings with key hints only; keys never leave the worker (P1.2).
  z.object({ type: z.literal('GET_SETTINGS') }),
  z.object({
    type: z.literal('SAVE_SETTINGS'),
    settings: z.object({
      provider: z.string().min(1).max(100),
      model: z.string().max(300),
      temperature: z.number().min(0).max(2),
      // A newly typed key for `provider`; omitted or empty keeps the saved one.
      apiKey: z.string().max(10_000).optional(),
    }),
  }),
  z.object({ type: z.literal('CLEAR_API_KEYS') }),
  z.object({ type: z.literal('GET_PROVIDERS') }),

  // ── Profile, resume and Q&A ────────────────────────────────────────────
  z.object({ type: z.literal('PARSE_RESUME'), rawText: z.string().max(JD_MAX) }),
  z.object({ type: z.literal('GET_PROFILE') }),
  z.object({ type: z.literal('SAVE_PROFILE'), profile: blob.nullable() }),
  // Resume slots (P1.3). Full state is for extension pages; content scripts
  // get only names and which slots have data, and can switch the active slot.
  z.object({ type: z.literal('GET_RESUME_SLOTS') }),
  z.object({
    type: z.literal('SAVE_RESUME_SLOTS'),
    state: z.object({
      slots: z.array(blob.nullable()).length(3),
      names: z.array(short).length(3),
      active: z.number().int().min(0).max(2),
    }),
  }),
  z.object({ type: z.literal('GET_SLOT_SUMMARY') }),
  z.object({ type: z.literal('SWITCH_SLOT'), slot: z.number().int().min(0).max(2) }),
  z.object({ type: z.literal('DELETE_RESUME_SLOT'), slot: z.number().int().min(0).max(2) }),
  z.object({
    type: z.literal('SAVE_RAW_RESUME'),
    // ~15 MB of base64; chrome.storage.local holds 10 MB in total anyway.
    rawResumeBase64: z.string().max(20_000_000).nullable(),
    fileType: short.nullish(),
    /** The slot the file belongs to; defaults to the active slot. */
    slot: z.number().int().min(0).max(2).optional(),
  }),
  z.object({ type: z.literal('GET_RAW_RESUME') }),
  z.object({ type: z.literal('GET_QA_LIST') }),
  z.object({ type: z.literal('SAVE_QA_LIST'), qaList: z.array(blob).max(200) }),
  // Content scripts: answers the user typed into an application form, to
  // become Q&A suggestions (src/background/qa/learnService.ts).
  z.object({
    type: z.literal('QA_LEARN'),
    fields: z.array(z.object({ field: fieldDescriptorSchema, value: z.string().max(4_000) })).min(1).max(100),
  }),
  z.object({ type: z.literal('IMPORT_LINKEDIN_PROFILE') }),
  z.object({ type: z.literal('GET_LINKEDIN_PROFILE') }),
  z.object({ type: z.literal('DELETE_LINKEDIN_PROFILE') }),
  z.object({ type: z.literal('SET_LINKEDIN_SOURCE'), enabled: z.boolean() }),
  z.object({
    type: z.literal('SUGGEST_QA_ANSWERS'),
    questions: z
      .array(
        z.object({
          index: z.number().int().min(0).max(199),
          question: short,
          category: short.nullish(),
          type: short.nullish(),
          options: z.array(short).max(LIST_MAX).nullish(),
        }),
      )
      .max(200),
  }),

  // ── Master Profile (P2.2): extension pages only ────────────────────────
  // The whole profile: resumes (without file bytes), claims, open conflicts.
  z.object({ type: z.literal('PROFILE_GET') }),
  // Parses the resume text and merges its facts as proposed claims.
  z.object({
    type: z.literal('PROFILE_ADD_RESUME'),
    label: z.string().trim().min(1).max(200),
    roleTracks: roleTracks.default([]),
    fileName: z.string().max(500),
    fileType: z.enum(['pdf', 'docx', 'txt']),
    text: z.string().trim().min(20).max(JD_MAX),
    docxBase64: z.string().max(20_000_000).nullish(),
    makeDefault: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('PROFILE_UPDATE_RESUME'),
    id: recordId,
    label: z.string().trim().min(1).max(200).optional(),
    roleTracks: roleTracks.optional(),
    isDefault: z.literal(true).optional(),
  }),
  z.object({ type: z.literal('PROFILE_REMOVE_RESUME'), id: recordId }),
  z.object({ type: z.literal('PROFILE_SET_CLAIM_STATUS'), id: recordId, status: z.enum(['proposed', 'confirmed', 'rejected']) }),
  z.object({ type: z.literal('PROFILE_SETTLE_CONFLICT'), id: recordId, keep: z.enum(['first', 'second', 'both']) }),
  // Re-upload: parse a new version and return the diff, then apply or cancel by token.
  z.object({
    type: z.literal('PROFILE_PREVIEW_REPLACE'),
    id: recordId,
    fileName: z.string().max(500),
    fileType: z.enum(['pdf', 'docx', 'txt']),
    text: z.string().trim().min(20).max(JD_MAX),
    docxBase64: z.string().max(20_000_000).nullish(),
  }),
  z.object({ type: z.literal('PROFILE_APPLY_REPLACE'), token: recordId }),
  z.object({ type: z.literal('PROFILE_CANCEL_REPLACE'), token: recordId }),
  // The user's own wording: the fact becomes confirmed (user_entry).
  z.object({ type: z.literal('PROFILE_EDIT_CLAIM'), id: recordId, edit: claimEditSchema }),
  z.object({ type: z.literal('PROFILE_ADD_CLAIM'), add: claimAddSchema }),

  // ── Preferences, sensitive answers, onboarding (P2.3, P2.4): pages only ─
  z.object({ type: z.literal('PREFERENCES_GET') }),
  z.object({ type: z.literal('PREFERENCES_SAVE'), preferences: preferencesSchema }),
  z.object({ type: z.literal('ONBOARDING_GET') }),
  z.object({ type: z.literal('ONBOARDING_COMPLETE_STEP'), step: z.enum(ONBOARDING_STEPS) }),
  z.object({ type: z.literal('ONBOARDING_GO_TO'), step: z.enum(ONBOARDING_STEPS) }),

  // ── Profile coach: interview questions, inferred skills (P2.5, P2.6) ───
  // Pages only. Inferred skills are confirmed or rejected with
  // PROFILE_SET_CLAIM_STATUS, like any other fact.
  z.object({ type: z.literal('COACH_GET') }),
  z.object({
    type: z.literal('COACH_SAVE_SETTINGS'),
    promiscuity: z.number().int().min(0).max(100),
    interviewEveryDays: z.number().int().min(MIN_INTERVIEW_EVERY_DAYS).max(MAX_INTERVIEW_EVERY_DAYS),
  }),
  z.object({ type: z.literal('COACH_ASK_MORE') }),
  z.object({ type: z.literal('COACH_ANSWER'), id: recordId, answer: z.string().max(2_000) }),
  z.object({ type: z.literal('COACH_DISMISS'), id: recordId }),
  z.object({ type: z.literal('COACH_FIND_SKILLS') }),

  // ── Discovery: job boards and found jobs (P3.1–P3.3): pages only ──────
  z.object({ type: z.literal('JOBS_GET') }),
  z.object({ type: z.literal('JOBS_RUN_NOW') }),
  z.object({ type: z.literal('JOB_SOURCE_ADD'), url: z.string().trim().min(1).max(2_000), label: z.string().max(200).default('') }),
  z.object({ type: z.literal('JOB_SOURCE_SET_ENABLED'), id: z.string().min(1).max(200), enabled: z.boolean() }),
  z.object({ type: z.literal('JOB_SOURCE_REMOVE'), id: z.string().min(1).max(200) }),

  // ── Tailoring (P5.1): pages only ───────────────────────────────────────
  z.object({ type: z.literal('TAILOR_RESUME'), jobId: z.string().min(1).max(600) }),
  // Review (P5.3, P5.5): pages only.
  z.object({ type: z.literal('TAILOR_COVER_LETTER'), jobId: z.string().min(1).max(600) }),
  z.object({ type: z.literal('REVIEW_LIST') }),
  z.object({ type: z.literal('REVIEW_GET'), jobId: z.string().min(1).max(600) }),
  z.object({ type: z.literal('REVIEW_SET_SKILLS'), jobId: z.string().min(1).max(600), approvedSkillIds: z.array(recordId).max(60) }),
  z.object({ type: z.literal('REVIEW_MARK_APPLIED'), jobId: z.string().min(1).max(600) }),
  z.object({ type: z.literal('REVIEW_OPEN_AND_FILL'), jobId: z.string().min(1).max(600) }),
  z.object({
    type: z.literal('TAILOR_BUILD_FILE'),
    jobId: z.string().min(1).max(600),
    kind: z.enum(['resume', 'cover_letter']),
    format: z.enum(['docx', 'pdf']),
    /** The date line for a cover letter, as the page formats it. */
    today: z.string().max(100).default(''),
  }),

  // ── Job analysis and tracking ──────────────────────────────────────────
  z.object({ type: z.literal('ANALYZE_JOB'), jobDescription: jd, jobTitle: optionalShort, company: optionalShort }),
  z.object({ type: z.literal('H1B_LOOKUP'), company: short }),
  z.object({ type: z.literal('SAVE_JOB'), jobData: jobRecord }),
  z.object({ type: z.literal('DELETE_JOB'), jobId: short }),
  z.object({ type: z.literal('GET_SAVED_JOBS') }),
  z.object({
    type: z.literal('MARK_APPLIED'),
    jobData: jobRecord,
    // The application form's values as the user submitted them (P5.5), from the panel.
    submitted: z.array(z.object({ label: short, value: z.string().max(4_000) })).max(300).optional(),
  }),
  z.object({ type: z.literal('GET_APPLIED_JOBS') }),
  z.object({ type: z.literal('DELETE_APPLIED_JOB'), jobId: short }),

  // ── Autofill ───────────────────────────────────────────────────────────
  // Open questions the fill plan couldn't answer (P5.2). Page text: capped, and the worker drops sensitive ones.
  z.object({
    type: z.literal('GENERATE_AUTOFILL'),
    formFields: z
      .array(
        z.object({
          question_id: z.string().min(1).max(200),
          question_text: z.string().max(1_000).default(''),
          field_type: z.enum(['text', 'textarea', 'dropdown', 'radio', 'checkbox']).default('text'),
          required: z.boolean().default(false),
          available_options: z.array(z.string().max(300)).max(300).default([]),
          max_length: z.number().int().min(1).max(100_000).nullable().default(null),
        }),
      )
      .max(MAX_FIELDS),
    /** The job the panel analyzed on this tab, if any: page data, used as untrusted context. */
    job: z
      .object({ title: z.string().max(300).default(''), company: z.string().max(300).default(''), requirements: z.array(z.string().max(200)).max(60).default([]) })
      .nullable()
      .default(null),
  }),
  // The fill plan (P4.2): the fields a content script found; values come back for those only.
  z.object({ type: z.literal('FILL_PLAN'), fields: z.array(fieldDescriptorSchema).max(MAX_FIELDS) }),
  z.object({ type: z.literal('AUTOFILL_IN_FRAMES') }),

  // ── Documents ──────────────────────────────────────────────────────────
  z.object({
    type: z.literal('GENERATE_COVER_LETTER'),
    jobDescription: jd,
    analysis: blob.nullish(),
    jobMeta: blob.nullish(),
  }),
  z.object({
    type: z.literal('BUILD_COVER_LETTER_FILE'),
    format: z.enum(['docx', 'pdf']),
    text,
    header: z.looseObject({ name: optionalShort, contactLine: optionalShort }).nullish(),
    today: optionalShort,
    jobMeta: z.looseObject({ company: optionalShort, title: optionalShort }).nullish(),
  }),
  z.object({ type: z.literal('REWRITE_BULLETS'), jobDescription: jd, missingSkills: skillList.nullish() }),
  z.object({
    type: z.literal('REWRITE_SINGLE_BULLET'),
    originalBullet: text,
    currentEdit: text.nullish(),
    jobDescription: jd,
    missingSkills: skillList.nullish(),
    excludedSkills: skillList.nullish(),
  }),
  z.object({
    type: z.literal('GENERATE_TAILORED_RESUME'),
    rewrittenBullets: z.array(blob).max(LIST_MAX),
    missingSkills: skillList.nullish(),
    customBullets: z.array(blob).max(LIST_MAX).nullish(),
  }),
  z.object({
    type: z.literal('GENERATE_CUSTOM_BULLET'),
    description: text,
    targetRole: optionalShort,
    jobDescription: jd.nullish(),
    missingSkills: skillList.nullish(),
    excludedSkills: skillList.nullish(),
  }),
  z.object({ type: z.literal('INCREMENT_RESUME_COUNTER') }),

  // ── Per-page data (P1.3): the worker keys these by the sender's URL ─────
  z.object({ type: z.literal('GET_CACHED_ANALYSIS') }),
  // url: the page the analysis was made for. The worker drops the write if
  // the sender has navigated elsewhere since (SPA job boards).
  z.object({ type: z.literal('SET_CACHED_ANALYSIS'), url: z.string().max(4_000), data: blob }),
  z.object({ type: z.literal('GET_JOB_NOTES') }),
  z.object({ type: z.literal('SAVE_JOB_NOTES'), text: z.string().max(100_000) }),

  // ── Extension-page reads (P1.3) ─────────────────────────────────────────
  z.object({ type: z.literal('GET_MODEL_CACHE') }),
  z.object({ type: z.literal('EXPORT_DEBUG_LOG') }),
  z.object({ type: z.literal('CLEAR_DEBUG_LOG') }),
  z.object({ type: z.literal('GET_STATS_DATA') }),
  // AI usage and the daily budget (P1.4).
  z.object({ type: z.literal('GET_LLM_USAGE') }),
  z.object({ type: z.literal('SAVE_LLM_BUDGET'), dailyUsd: z.number().min(0.1).max(1_000) }),

  // ── Navigation and tab relays ──────────────────────────────────────────
  z.object({ type: z.literal('OPEN_PROFILE_TAB'), hash: z.string().regex(/^[a-z0-9-]{0,40}$/i).nullish() }),
  z.object({ type: z.literal('TOGGLE_PANEL') }),
  z.object({ type: z.literal('TRIGGER_ANALYZE') }),
  z.object({ type: z.literal('TRIGGER_AUTOFILL') }),
]);

export type Message = z.infer<typeof messageSchema>;
export type MessageType = Message['type'];

/**
 * Message types a content script may send. Content scripts run inside hostile
 * pages (AGENTS §5.1), so everything else (settings, keys, the full profile,
 * raw resume, saving profile/Q&A) is extension-page-only.
 *
 * GET_PROFILE is allowed but answered with a reduced projection
 * (see contentProfile in src/background/messaging/router.ts).
 */
export const CONTENT_SCRIPT_ALLOWED: ReadonlySet<MessageType> = new Set<MessageType>([
  'ANALYZE_JOB',
  'AUTOFILL_IN_FRAMES',
  'BUILD_COVER_LETTER_FILE',
  'DELETE_JOB',
  'FILL_PLAN',
  'GENERATE_AUTOFILL',
  'GENERATE_COVER_LETTER',
  'GENERATE_CUSTOM_BULLET',
  'GENERATE_TAILORED_RESUME',
  'GET_APPLIED_JOBS',
  'GET_CACHED_ANALYSIS',
  'GET_JOB_NOTES',
  'GET_PROFILE',
  'GET_SAVED_JOBS',
  'GET_SLOT_SUMMARY',
  'H1B_LOOKUP',
  'INCREMENT_RESUME_COUNTER',
  'MARK_APPLIED',
  'OPEN_PROFILE_TAB',
  'QA_LEARN',
  'REWRITE_BULLETS',
  'REWRITE_SINGLE_BULLET',
  'SAVE_JOB',
  'SAVE_JOB_NOTES',
  'SET_CACHED_ANALYSIS',
  'SWITCH_SLOT',
]);
