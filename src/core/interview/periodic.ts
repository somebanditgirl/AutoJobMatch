// The periodic review (P2.5): every few weeks (user-set, 14–28 days), check
// the salary target and titles still hold, and ask for new achievements in
// the current role. Pure and deterministic; no LLM. Questions only: answers
// never change preferences on their own.
import type { Claim } from '../profile/claims';
import type { Preferences } from '../preferences/schema';
import type { NewQuestion } from './questions';

export const DEFAULT_INTERVIEW_EVERY_DAYS = 21;
export const MIN_INTERVIEW_EVERY_DAYS = 14;
export const MAX_INTERVIEW_EVERY_DAYS = 28;
const DAY_MS = 24 * 60 * 60 * 1000;

/** True when a review is due. The first check only starts the clock. */
export function periodicDue(lastAt: number | null, everyDays: number, now: number): boolean {
  return lastAt !== null && now - lastAt >= everyDays * DAY_MS;
}

export function nextPeriodicAt(lastAt: number | null, everyDays: number): number | null {
  return lastAt === null ? null : lastAt + everyDays * DAY_MS;
}

const money = (n: number, currency: string) => `${currency} ${n.toLocaleString('en-US')}`;

export function periodicQuestions(prefs: Preferences, claims: readonly Claim[], now: number): NewQuestion[] {
  const cycle = String(Math.floor(now / DAY_MS));
  const out: NewQuestion[] = [];
  const base = { generator: 'periodic', claimId: null, promptVersion: null } as const;

  const target = prefs.salary.target ?? prefs.salary.floor;
  if (target !== null) {
    out.push({
      ...base,
      topic: 'salary',
      text: `Is ${money(target, prefs.salary.currency)} per ${prefs.salary.period} still the pay you're aiming for?`,
      answerKind: 'yes_no',
      roleId: null,
      dedupeKey: `periodic:salary:${cycle}`,
    });
  }
  if (prefs.titles.length > 0) {
    const list = prefs.titles.slice(0, 5).join(', ') + (prefs.titles.length > 5 ? '…' : '');
    out.push({
      ...base,
      topic: 'titles',
      text: `Are you still looking for these roles: ${list}?`,
      answerKind: 'yes_no',
      roleId: null,
      dedupeKey: `periodic:titles:${cycle}`,
    });
  }
  for (const c of claims) {
    if (c.status !== 'confirmed' || c.data.kind !== 'role' || c.data.dates.end !== 'present') continue;
    const name = [c.data.title, c.data.company].filter(Boolean).join(' at ');
    out.push({
      ...base,
      topic: 'new_achievements',
      text: `Anything new to add from your work as ${name}? Describe one result in a sentence you'd put on your resume.`,
      answerKind: 'text',
      claimId: c.id,
      roleId: c.id,
      dedupeKey: `periodic:new:${c.id}:${cycle}`,
    });
  }
  return out;
}
