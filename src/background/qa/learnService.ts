// QA_LEARN: answers the user typed into an application form become Q&A
// suggestions (src/core/qa/learn.ts). The message comes from a content
// script, so everything in it is untrusted page data: it's schema-checked on
// receipt, re-filtered by learnQa, and only ever stored as a suggestion the
// user must accept. The source shown to the user comes from the sender's URL,
// which Chrome fills in, not from the payload.
import { learnQa, type LearnInput, type QaEntry } from '../../core/qa/learn';

export const QA_LEARN_KEY = 'qaLearnEnabled';

export interface LearnDeps {
  /** False while the user has turned learning off on the Q&A page. */
  enabled: () => Promise<boolean>;
  /** Atomic read-modify-write of the stored Q&A list. */
  update: (fn: (list: QaEntry[]) => QaEntry[]) => Promise<unknown>;
  now: () => number;
}

export type LearnOutcome = { ok: true; updated: number; added: number } | { ok: false; reason: 'off' };

/** "your application on jobs.lever.co", from the sending tab's URL. */
export function sourceLabel(senderUrl: string | undefined): string {
  try {
    const host = new URL(senderUrl ?? '').hostname.replace(/^www\./, '');
    return host ? `your application on ${host}` : 'an application';
  } catch {
    return 'an application';
  }
}

export async function learnFromForm(deps: LearnDeps, fields: readonly LearnInput[], senderUrl: string | undefined): Promise<LearnOutcome> {
  if (!(await deps.enabled())) return { ok: false, reason: 'off' };
  const source = sourceLabel(senderUrl);
  let updated = 0;
  let added = 0;
  await deps.update((list) => {
    const r = learnQa(list, fields, source, deps.now());
    updated = r.updated;
    added = r.added;
    return r.list;
  });
  return { ok: true, updated, added };
}
