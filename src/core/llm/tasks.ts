// Every LLM call the extension makes, with its schema, tier and prompt
// version (AGENTS §5.4). The prompt builders live in aiService.js (and
// src/core/qa for Q&A); bump `promptVersion` whenever a builder or a schema
// changes, so artifacts can be traced to the prompt that made them.
import { COVER_LETTER_PROMPT_VERSION, coverLetterReplySchema } from '../tailor/coverLetter';
import { z } from 'zod';
import type { LlmTask } from './types';
import { deepenReplySchema, DEEPEN_PROMPT_VERSION } from '../interview/deepen';
import { inferSkillsReplySchema, INFER_SKILLS_PROMPT_VERSION } from './prompts/inferSkills';
import { jobExtractionSchema, EXTRACT_JOB_PROMPT_VERSION } from '../jobs/extraction';
import { tailorReplySchema, TAILOR_RESUME_PROMPT_VERSION } from '../tailor/resume';
import { screeningReplySchema, SCREENING_PROMPT_VERSION } from '../answers/screening';

const text = z.string().nullable().default('');
const list = z.array(z.string()).max(300).default([]);

export const resumeSchema = z.object({
  name: text,
  email: text,
  phone: text,
  location: text,
  linkedin: text,
  website: text,
  summary: text,
  skills: list,
  experience: z.array(z.object({ title: text, company: text, dates: text, description: text })).max(60).default([]),
  education: z.array(z.object({ degree: text, school: text, dates: text, details: text })).max(30).default([]),
  certifications: list,
  projects: z.array(z.object({ name: text, description: text, technologies: list })).max(60).default([]),
});

/**
 * The panel's Analyze (v2, P3.4): the model reads the posting (`job`) and
 * writes advice; the score and the matching and missing skills are computed
 * by the rubric (core/scoring/rubric.ts), not by the model.
 */
export const analysisSchema = z.object({
  job: jobExtractionSchema,
  recommendations: list,
  insights: z.object({ strengths: text, gaps: text, keywords: list }),
});

export const coverLetterSchema = z.object({ coverLetter: z.string().trim().min(1).max(6_000) });

export const bulletRewriteSchema = z.object({
  bullets: z.array(z.object({ job: text, original: z.string(), improved: z.string().trim().min(1) })).max(150),
});

export const bulletSchema = z.object({ bullet: z.string().trim().min(1).max(800) });

export const testSchema = z.object({ status: z.enum(['ok']) });

export const qaSuggestSchema = z.object({
  answers: z
    .array(
      z.object({
        index: z.number().int().min(0),
        answer: z.string().trim().min(1).max(1_000),
        source: z.string().max(80).optional(),
      }),
    )
    .max(200),
});

function task<S extends z.ZodType>(t: LlmTask<S>): LlmTask<S> {
  return t;
}

export const TASKS = {
  testConnection: task({ id: 'test_connection', promptVersion: 1, tier: 'fast', schema: testSchema, maxTokens: 100, temperature: 0 }),
  parseResume: task({ id: 'parse_resume', promptVersion: 2, tier: 'fast', schema: resumeSchema, maxTokens: 8_192, temperature: 0.1 }),
  analyzeJob: task({ id: 'analyze_job', promptVersion: 2, tier: 'fast', schema: analysisSchema, maxTokens: 4_096, temperature: 0 }),
  extractJob: task({ id: 'extract_job', promptVersion: EXTRACT_JOB_PROMPT_VERSION, tier: 'fast', schema: jobExtractionSchema, maxTokens: 2_048, temperature: 0 }),
  // AutoFill's open questions (P5.2): confirmed claims only, verified; replaces the v1 `autofill` task.
  screeningAnswers: task({ id: 'screening_answers', promptVersion: SCREENING_PROMPT_VERSION, tier: 'reasoning', schema: screeningReplySchema, maxTokens: 4_096, temperature: 0.2 }),
  tailorResume: task({ id: 'tailor_resume', promptVersion: TAILOR_RESUME_PROMPT_VERSION, tier: 'reasoning', schema: tailorReplySchema, maxTokens: 6_000, temperature: 0.2 }),
  tailorCoverLetter: task({ id: 'tailor_cover_letter', promptVersion: COVER_LETTER_PROMPT_VERSION, tier: 'reasoning', schema: coverLetterReplySchema, maxTokens: 2_500, temperature: 0.3 }),
  coverLetter: task({ id: 'cover_letter', promptVersion: 1, tier: 'reasoning', schema: coverLetterSchema, maxTokens: 1_500, temperature: 0.4 }),
  rewriteBullets: task({ id: 'rewrite_bullets', promptVersion: 1, tier: 'reasoning', schema: bulletRewriteSchema, maxTokens: 4_096, temperature: 0.2 }),
  rewriteBullet: task({ id: 'rewrite_bullet', promptVersion: 1, tier: 'reasoning', schema: bulletSchema, maxTokens: 512, temperature: 0.4 }),
  customBullet: task({ id: 'custom_bullet', promptVersion: 1, tier: 'reasoning', schema: bulletSchema, maxTokens: 512, temperature: 0.3 }),
  inferSkills: task({ id: 'infer_skills', promptVersion: INFER_SKILLS_PROMPT_VERSION, tier: 'reasoning', schema: inferSkillsReplySchema, maxTokens: 4_096, temperature: 0.2 }),
  deepenQuestions: task({ id: 'deepen_questions', promptVersion: DEEPEN_PROMPT_VERSION, tier: 'reasoning', schema: deepenReplySchema, maxTokens: 2_048, temperature: 0.3 }),
  qaSuggest: task({ id: 'qa_suggest', promptVersion: 1, tier: 'reasoning', schema: qaSuggestSchema, maxTokens: 4_096, temperature: 0 }),
} as const;

export const DROPDOWN_SKIP = 'SKIP';

/**
 * The dropdown pick is constrained to the page's options (plus SKIP), so a
 * schema-capable provider can't return anything else. Options come from the
 * page and are deduplicated; the handler still matches the choice back.
 */
export function dropdownTask(options: readonly string[]) {
  const unique = [...new Set(options.map((o) => o.trim()).filter((o) => o && o !== DROPDOWN_SKIP))].slice(0, 500);
  const schema = z.object({ choice: z.enum([DROPDOWN_SKIP, ...unique]) });
  return task({ id: 'match_dropdown', promptVersion: 1, tier: 'fast', schema, maxTokens: 200, temperature: 0 });
}

/** Deep copy with every null replaced by '' (legacy consumers expect strings). */
export function nullsToEmpty<T>(value: T): T {
  if (value === null) return '' as T;
  if (Array.isArray(value)) return value.map((v: unknown) => nullsToEmpty(v)) as T;
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, nullsToEmpty(v)])) as T;
  }
  return value;
}
