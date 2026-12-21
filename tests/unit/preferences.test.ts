import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { preferencesService } from '../../src/background/preferences/preferencesService';
import { admitMessage } from '../../src/background/messaging/router';
import { completeStep, defaultPreferences, goToStep, newOnboarding, preferencesSchema, unansweredSensitive } from '../../src/core/preferences/schema';
import { suggestTitles } from '../../src/core/preferences/suggest';
import type { Claim } from '../../src/core/profile/claims';
import { parseDateRange } from '../../src/core/profile/dates';
import { CONTENT_SCRIPT_ALLOWED } from '../../src/shared/messages';
import { Database } from '../../src/storage/db';
import { DATA_DB_SPEC } from '../../src/storage/dataDb';
import { profileStore } from '../../src/storage/profileStore';

describe('preferences schema', () => {
  it('defaults: EEO declines, other sensitive answers unanswered, all work arrangements', () => {
    const p = defaultPreferences();
    expect(p.sensitive.eeo).toEqual({ gender: 'decline', hispanicLatino: 'decline', race: 'decline', veteran: 'decline', disability: 'decline' });
    expect(p.sensitive).toMatchObject({ sponsorship: null, relocation: null, criminalHistory: null, workAuthorization: [] });
    expect(unansweredSensitive(p.sensitive)).toEqual(['workAuthorization', 'sponsorship', 'relocation', 'criminalHistory']);
    expect(p.remote).toEqual({ remote: true, hybrid: true, onsite: true });
    expect(p.salary).toEqual({ currency: 'USD', period: 'year', floor: null, target: null });
  });

  it('answered questions are no longer unanswered', () => {
    const p = preferencesSchema.parse({ sensitive: { workAuthorization: [{ country: 'United States', authorized: 'yes' }], sponsorship: 'no', relocation: 'depends', criminalHistory: 'no' } });
    expect(unansweredSensitive(p.sensitive)).toEqual([]);
  });

  it('refuses a target below the floor, unknown values and bad currencies', () => {
    expect(preferencesSchema.safeParse({ salary: { floor: 150_000, target: 120_000 } }).success).toBe(false);
    expect(preferencesSchema.safeParse({ sensitive: { eeo: { gender: 'guess' } } }).success).toBe(false);
    expect(preferencesSchema.safeParse({ sensitive: { sponsorship: 'maybe' } }).success).toBe(false);
    expect(preferencesSchema.safeParse({ salary: { currency: 'dollars' } }).success).toBe(false);
    expect(preferencesSchema.safeParse({ benefits: { equity: 'must', yacht: 'nice' } }).success).toBe(false);
    expect(preferencesSchema.safeParse({ titles: ['  '] }).success).toBe(false);
  });
});

describe('onboarding progress', () => {
  it('completing a step moves to the next; completing all finishes once', () => {
    let o = newOnboarding(1);
    o = completeStep(o, 'resumes', 2);
    expect(o).toMatchObject({ current: 'facts', completed: ['resumes'], finishedAt: null });
    for (const s of ['facts', 'preferences', 'sensitive'] as const) o = completeStep(o, s, 3);
    o = completeStep(o, 'budget', 4);
    expect(o).toMatchObject({ current: 'budget', finishedAt: 4 });
    expect(completeStep(o, 'budget', 9).finishedAt).toBe(4);
  });

  it('going back keeps what was completed', () => {
    const o = goToStep(completeStep(newOnboarding(1), 'resumes', 2), 'resumes');
    expect(o).toMatchObject({ current: 'resumes', completed: ['resumes'] });
  });
});

const role = (id: string, title: string, dates: string, status: Claim['status'] = 'confirmed'): Claim => ({
  id,
  status,
  source: 'resume_parse',
  sourceResumeIds: ['A'],
  data: { kind: 'role', company: 'Acme', title, dates: parseDateRange(dates), location: '' },
  createdAt: 1,
  updatedAt: 1,
});

describe('suggestTitles', () => {
  it('confirmed role titles, most recent first, deduped, minus ones already chosen', () => {
    const claims = [role('a', 'Engineer', '2015 - 2018'), role('b', 'Senior Engineer', '2018 - Present'), role('c', 'Sr. Engineer', '2018 - 2019'), role('d', 'CTO', '2020 - Present', 'proposed')];
    expect(suggestTitles(claims)).toEqual(['Senior Engineer', 'Engineer']);
    expect(suggestTitles(claims, ['engineer'])).toEqual(['Senior Engineer']);
  });
});

describe('preferencesService', () => {
  function setup() {
    const db = new Database(DATA_DB_SPEC, new IDBFactory());
    let t = 100;
    return { svc: preferencesService({ db, profile: profileStore(db), now: () => ++t }), db };
  }

  it('returns defaults, then what was saved, with a timestamp', async () => {
    const { svc } = setup();
    expect((await svc.get()).preferences).toEqual(defaultPreferences());
    const saved = await svc.save(preferencesSchema.parse({ titles: ['Backend Engineer'], sensitive: { sponsorship: 'no' } }));
    expect(saved.updatedAt).toBeGreaterThan(0);
    const { preferences } = await svc.get();
    expect(preferences.titles).toEqual(['Backend Engineer']);
    expect(preferences.sensitive.sponsorship).toBe('no');
  });

  it('persists onboarding progress', async () => {
    const { svc } = setup();
    expect((await svc.onboarding.get()).current).toBe('resumes');
    await svc.onboarding.complete('resumes');
    await svc.onboarding.goTo('resumes');
    expect(await svc.onboarding.get()).toMatchObject({ current: 'resumes', completed: ['resumes'] });
  });
});

describe('messages', () => {
  const RUNTIME_ID = 'abcdefghijklmnopabcdefghijklmnop';
  const ORIGIN = `chrome-extension://${RUNTIME_ID}`;
  const page = { id: RUNTIME_ID, origin: ORIGIN, url: `${ORIGIN}/app.html` };
  const content = { id: RUNTIME_ID, origin: 'https://jobs.example.com', url: 'https://jobs.example.com/1', tab: { id: 1 } };
  const admit = (m: unknown, s: Parameters<typeof admitMessage>[1]) => admitMessage(m, s, RUNTIME_ID, ORIGIN);

  it('preferences and onboarding are page-only: sensitive answers never reach a content script', () => {
    for (const t of ['PREFERENCES_GET', 'PREFERENCES_SAVE', 'ONBOARDING_GET', 'ONBOARDING_COMPLETE_STEP', 'ONBOARDING_GO_TO'] as const) {
      expect(CONTENT_SCRIPT_ALLOWED.has(t)).toBe(false);
    }
    expect(admit({ type: 'PREFERENCES_GET' }, content)).toMatchObject({ ok: false, reason: 'forbidden' });
    expect(admit({ type: 'PREFERENCES_GET' }, page).ok).toBe(true);
  });

  it('validates the payloads', () => {
    expect(admit({ type: 'PREFERENCES_SAVE', preferences: defaultPreferences() }, page).ok).toBe(true);
    expect(admit({ type: 'PREFERENCES_SAVE', preferences: { salary: { floor: 2, target: 1 } } }, page).ok).toBe(false);
    expect(admit({ type: 'ONBOARDING_COMPLETE_STEP', step: 'sources' }, page).ok).toBe(false);
  });
});
