// Interview questions in IndexedDB (P2.5). Extension-origin only (AGENTS §5.3).
import { questionSchema, type Question } from '../core/interview/questions';
import type { Database } from './db';
import { BY_QUESTION_STATUS, QUESTIONS_STORE } from './dataDb';
import { defineRecord } from './record';
import { collection } from './repos/collection';

export const QUESTION_RECORD = defineRecord({ name: 'interviewQuestion', version: 1, schema: questionSchema });

/** Answered and dismissed questions kept for dedupe; the oldest beyond this are dropped. */
export const MAX_CLOSED_QUESTIONS = 1_000;

export function questionStore(db: Database) {
  const qs = collection<Question>(db, { store: QUESTIONS_STORE, record: QUESTION_RECORD, keyOf: (q) => q.id });
  return {
    all: () => qs.getAll(),
    get: (id: string) => qs.get(id),
    open: async (): Promise<Question[]> => (await qs.getAllByIndex(BY_QUESTION_STATUS, 'open')).sort((a, b) => a.createdAt - b.createdAt),
    put: (q: Question) => qs.put(q),
    putMany: (list: readonly Question[]) => qs.putMany(list),
    /** Drops the oldest closed questions past MAX_CLOSED_QUESTIONS. */
    trim: async (): Promise<number> => {
      const closed = (await qs.getAll()).filter((q) => q.status !== 'open').sort((a, b) => (b.answeredAt ?? b.createdAt) - (a.answeredAt ?? a.createdAt));
      const extra = closed.slice(MAX_CLOSED_QUESTIONS);
      for (const q of extra) await qs.delete(q.id);
      return extra.length;
    },
  };
}

export type QuestionStore = ReturnType<typeof questionStore>;
