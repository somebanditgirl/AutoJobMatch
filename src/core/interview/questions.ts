// Interview questions (PROJECT_PLAN §4.1 "Iterative refinement", P2.5). The
// tool asks; the user answers. A text answer becomes a `proposed` claim from
// `interview`, for the user to confirm on Profile (Hard Rule 2): nothing an
// interview produces reaches an employer unseen. A yes/no answer about
// preferences never changes them silently; a "no" links to Preferences.
import { z } from 'zod';

const id = z.string().min(1).max(100);

export const QUESTION_GENERATORS = ['deepen', 'periodic'] as const;
export type QuestionGenerator = (typeof QUESTION_GENERATORS)[number];

export const QUESTION_TOPICS = [
  /** An achievement with no result or scope: ask what changed. */
  'achievement_detail',
  /** A role with no achievements: ask what the user did there. */
  'role_achievements',
  /** Periodic: is the salary target still right? */
  'salary',
  /** Periodic: are these still the target titles? */
  'titles',
  /** Periodic: anything new from the current role? */
  'new_achievements',
] as const;
export type QuestionTopic = (typeof QUESTION_TOPICS)[number];

/** Topics answered with text that becomes a proposed achievement under `roleId`. */
export const TEXT_TOPICS: ReadonlySet<QuestionTopic> = new Set(['achievement_detail', 'role_achievements', 'new_achievements']);

export const QUESTION_STATUSES = ['open', 'answered', 'dismissed'] as const;

export const questionSchema = z.object({
  id,
  generator: z.enum(QUESTION_GENERATORS),
  topic: z.enum(QUESTION_TOPICS),
  text: z.string().min(1).max(500),
  answerKind: z.enum(['text', 'yes_no']),
  /** The claim the question is about, if any. */
  claimId: id.nullable(),
  /** The role a text answer is filed under. */
  roleId: id.nullable(),
  /** One question per key, ever: an answered or dismissed question is not asked again. */
  dedupeKey: z.string().min(1).max(200),
  status: z.enum(QUESTION_STATUSES),
  answer: z.string().max(2_000).nullable(),
  /** The proposed claim a text answer created. */
  resultClaimId: id.nullable(),
  /** Set when an LLM wrote the question text. */
  promptVersion: z.number().int().min(1).nullable(),
  createdAt: z.number(),
  answeredAt: z.number().nullable(),
});
export type Question = z.infer<typeof questionSchema>;

/** Most open questions at once, so the coach stays a short list. */
export const MAX_OPEN_QUESTIONS = 12;

export type NewQuestion = Pick<Question, 'generator' | 'topic' | 'text' | 'answerKind' | 'claimId' | 'roleId' | 'dedupeKey' | 'promptVersion'>;

export function toQuestion(q: NewQuestion, opts: { id: string; now: number }): Question {
  return { ...q, id: opts.id, status: 'open', answer: null, resultClaimId: null, createdAt: opts.now, answeredAt: null };
}

/** Drops questions whose key was ever asked, and caps the open list. */
export function admitQuestions(candidates: readonly NewQuestion[], existing: readonly Question[]): NewQuestion[] {
  const seen = new Set(existing.map((q) => q.dedupeKey));
  const room = Math.max(0, MAX_OPEN_QUESTIONS - existing.filter((q) => q.status === 'open').length);
  const out: NewQuestion[] = [];
  for (const c of candidates) {
    if (out.length >= room) break;
    if (seen.has(c.dedupeKey)) continue;
    seen.add(c.dedupeKey);
    out.push(c);
  }
  return out;
}
