// AutoFill's open questions (P5.2), worker side: the fields the fill plan
// couldn't answer from the user's own data. Factual questions are computed
// from confirmed claims; the rest go to the reasoning-tier model with
// confirmed claims only (no contact details, no Q&A bank, no sensitive
// answers), and every answer is verified. Anything unsupported is left for
// the user.
import { isSensitiveField } from '../../core/fill/dictionary';
import {
  buildScreeningPrompt,
  checkGenerated,
  factualAnswer,
  type Question,
  type ScreeningAnswer,
  type ScreeningJob,
  type ScreeningReply,
} from '../../core/answers/screening';
import type { ChatMessage } from '../../core/llm/types';
import type { Claim, Contact } from '../../core/profile/claims';
import { buildVerifyContext, reasonText } from '../../core/tailor/verify';

export interface AnswerAi {
  available: () => Promise<boolean>;
  /** One screening_answers call; `job` attributes its cost (the page key). */
  answer: (messages: readonly ChatMessage[], job: string | undefined) => Promise<ScreeningReply>;
}

export interface AnswerDeps {
  claims: () => Promise<Claim[]>;
  contact: () => Promise<Contact>;
  ai: AnswerAi;
  now: () => number;
}

export interface AnswerResult {
  answers: ScreeningAnswer[];
  /** Questions left for the user, with why when an answer was refused. */
  unanswered: { id: string; reasons: string[] }[];
}

/** Most questions sent in one call. */
export const MAX_QUESTIONS = 40;

export function answerService(deps: AnswerDeps) {
  return {
    answer: async (questions: readonly Question[], job: ScreeningJob | null, jobKey?: string): Promise<AnswerResult> => {
      // Hard Rule 3, checked again here: sensitive questions never reach a model.
      const asked = questions.filter((q) => !isSensitiveField({ label: q.text, hints: { name: q.id, id: '', autocomplete: '', automationId: '', placeholder: '', accept: '' } })).slice(0, MAX_QUESTIONS);
      const claims = await deps.claims();
      const answers: ScreeningAnswer[] = [];
      const open: Question[] = [];
      for (const q of asked) {
        const a = factualAnswer(q, claims, deps.now());
        if (a) answers.push(a);
        else open.push(q);
      }
      const unanswered: AnswerResult['unanswered'] = [];
      const hasFacts = claims.some((c) => c.status === 'confirmed');
      if (open.length === 0) return { answers, unanswered };
      if (!hasFacts || !(await deps.ai.available())) return { answers, unanswered: open.map((q) => ({ id: q.id, reasons: [] })) };

      const reply = await deps.ai.answer(buildScreeningPrompt(open, claims, job), jobKey);
      const ctx = buildVerifyContext({ claims, jobTerms: job?.requirements ?? [], targetCompany: job?.company ?? '', contact: await deps.contact() });
      const byId = new Map(reply.answers.map((a) => [a.id, a]));
      for (const q of open) {
        const checked = checkGenerated(q, byId.get(q.id), ctx);
        if (checked.answer) answers.push(checked.answer);
        else unanswered.push({ id: q.id, reasons: checked.reasons.map(reasonText) });
      }
      return { answers, unanswered };
    },
  };
}

export type AnswerService = ReturnType<typeof answerService>;
