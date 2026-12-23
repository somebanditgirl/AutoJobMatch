// Turns what the user typed into an application form into Q&A suggestions.
//
// A learned value never becomes an answer by itself: it goes into the entry's
// `suggestion`, which AutoFill never reads, until the user clicks Accept on
// the Q&A page (Hard Rule 2). Skipped entirely:
// - sensitive questions (Hard Rule 3): only Preferences → Sensitive answers
//   fill those;
// - fields the fill dictionary knows (name, email, phone, links, …): those
//   come from the Profile, so a Q&A copy would only go stale;
// - uploads and checkboxes, values the entry already holds, and options an
//   entry's dropdown can't take.
import { isSensitiveField, matchKey, normalizeLabel } from '../fill/dictionary';
import type { FieldDescriptor } from '../fill/kinds';
import { isSensitiveQuestion } from './suggest';

export const QA_MAX = 200;
const QUESTION_MAX = 1_000;
const ANSWER_MAX = 4_000;

/** A Q&A entry in the legacy shape the Q&A page edits. Unknown keys are kept. */
export interface QaEntry {
  question?: unknown;
  answer?: unknown;
  type?: unknown;
  options?: unknown;
  category?: unknown;
  suggestion?: unknown;
  [key: string]: unknown;
}

export interface LearnedSuggestion {
  value: string;
  /** Where it came from, e.g. "your application on jobs.lever.co". */
  source: string;
  method: 'learned';
  learnedAt: number;
}

export interface LearnInput {
  field: FieldDescriptor;
  value: string;
}

export interface LearnResult {
  list: QaEntry[];
  /** Suggestions added to existing entries. */
  updated: number;
  /** New entries created. */
  added: number;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
/** Comparison form: case, punctuation and required markers don't matter. */
export const questionKey = (s: string): string => normalizeLabel(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The question as it should read on the Q&A page. */
function displayQuestion(label: string): string {
  return label
    .replace(/[*✱]+/g, ' ')
    .replace(/\(required\)|\(optional\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, QUESTION_MAX);
}

/** Why a learned field is skipped, or null when it can be learned. */
export function skipReason(input: LearnInput): 'empty' | 'kind' | 'sensitive' | 'profile' | null {
  const { field, value } = input;
  const question = displayQuestion(field.label);
  if (!question || !value.trim() || value.length > ANSWER_MAX) return 'empty';
  if (field.kind === 'file' || field.kind === 'checkbox') return 'kind';
  if (isSensitiveField(field) || isSensitiveQuestion({ question })) return 'sensitive';
  if (matchKey(field)) return 'profile';
  return null;
}

/** The Q&A page's entry type for a form field. */
function entryType(field: FieldDescriptor): 'dropdown' | 'short' | 'text' {
  if (field.options.length > 0 && field.kind !== 'combobox') return 'dropdown';
  return field.kind === 'textarea' ? 'text' : 'short';
}

/**
 * Merges learned values into `list` (not mutated) as suggestions. Later
 * inputs win over earlier ones for the same question.
 */
export function learnQa(list: readonly QaEntry[], inputs: readonly LearnInput[], source: string, now: number): LearnResult {
  const out = list.map((e) => ({ ...e }));
  const index = new Map<string, number>();
  out.forEach((e, i) => {
    const k = questionKey(str(e.question));
    if (k && !index.has(k)) index.set(k, i);
  });
  let updated = 0;
  let added = 0;

  for (const input of inputs) {
    if (skipReason(input)) continue;
    const value = input.value.trim();
    const question = displayQuestion(input.field.label);
    const key = questionKey(question);
    if (!key) continue;
    const suggestion: LearnedSuggestion = { value, source, method: 'learned', learnedAt: now };

    const at = index.get(key);
    const entry = at === undefined ? undefined : out[at];
    if (entry) {
      if (same(str(entry.answer), value)) continue;
      const pending = entry.suggestion as { value?: unknown } | undefined;
      if (pending && same(str(pending.value), value)) continue;
      // A dropdown entry can only take one of its options.
      if (entry.type === 'dropdown' && Array.isArray(entry.options)) {
        const opt = (entry.options as unknown[]).map(str).find((o) => o && same(o, value));
        if (!opt) continue;
        suggestion.value = opt;
      }
      entry.suggestion = suggestion;
      updated++;
      continue;
    }

    if (out.length >= QA_MAX) continue;
    const type = entryType(input.field);
    const fresh: QaEntry = {
      question,
      answer: '',
      type,
      category: 'learned',
      suggestion,
      ...(type === 'dropdown' ? { options: ['', ...input.field.options.slice(0, 300)] } : {}),
    };
    index.set(key, out.length);
    out.push(fresh);
    added++;
  }
  return { list: out, updated, added };
}
