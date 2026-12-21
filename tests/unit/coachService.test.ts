import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { coachService, STALE_RUN_MS, type CoachAi } from '../../src/background/profile/coachService';
import type { ClaimData } from '../../src/core/profile/claims';
import { defaultPreferences, type Preferences } from '../../src/core/preferences/schema';
import { LlmError } from '../../src/core/llm/errors';
import type { InferSkillsReply } from '../../src/core/llm/prompts/inferSkills';
import { Database, openDatabase, promisify } from '../../src/storage/db';
import { CLAIMS_STORE, DATA_DB_SPEC, KV_STORE, QUESTIONS_STORE } from '../../src/storage/dataDb';
import { profileStore } from '../../src/storage/profileStore';
import { questionStore } from '../../src/storage/questionStore';

const DAY = 86_400_000;

function setup(opts: { onboarded?: boolean; ai?: Partial<CoachAi>; prefs?: Preferences } = {}) {
  let n = 0;
  let t = 1_000;
  const db = new Database(DATA_DB_SPEC, new IDBFactory());
  const profile = profileStore(db, () => `c${String(++n)}`);
  const questions = questionStore(db);
  const ai: CoachAi = {
    available: vi.fn(() => Promise.resolve(true)),
    inferSkills: vi.fn(() => Promise.resolve<InferSkillsReply>({ skills: [] })),
    deepen: vi.fn(() => Promise.resolve({ questions: [] })),
    ...opts.ai,
  };
  const clock = { set: (v: number) => { t = v; }, get: () => t };
  const log = { info: vi.fn(), warn: vi.fn() };
  const coach = coachService({
    db,
    profile,
    questions,
    preferences: () => Promise.resolve(opts.prefs ?? defaultPreferences()),
    onboarded: () => Promise.resolve(opts.onboarded ?? true),
    ai,
    now: () => t,
    newId: () => `q${String(++n)}`,
    log,
  });
  return { db, profile, questions, ai, coach, clock, log };
}

async function seed(profile: ReturnType<typeof profileStore>) {
  const add = (data: ClaimData) => profile.claims.addByUser(data, 1);
  const role = await add({ kind: 'role', company: 'Acme', title: 'Backend Engineer', dates: { raw: '2020 - present', start: '2020', end: 'present' }, location: '' });
  const django = await add({ kind: 'skill', name: 'Django' });
  const vague = await add({ kind: 'achievement', roleId: role.id, text: 'Led the search rewrite' });
  return { role, django, vague };
}

/** The ref the prompt gave a claim, read back from the prompt text. */
function refFor(prompt: string, text: string): string {
  const line = prompt.split('\n').find((l) => l.includes(text));
  return line?.split(' ')[0] ?? 'missing';
}

describe('data database v5', () => {
  it('upgrading from v4 adds the questions store and keeps claims', async () => {
    const idb = new IDBFactory();
    const v4 = await openDatabase(idb, { ...DATA_DB_SPEC, version: 4 });
    // A claim stored before P2.6 (no `inference` field) still reads.
    const old = { id: 'old', status: 'confirmed', source: 'resume_parse', sourceResumeIds: ['r'], data: { kind: 'skill', name: 'Go' }, createdAt: 1, updatedAt: 1 };
    await promisify(v4.transaction(CLAIMS_STORE, 'readwrite').objectStore(CLAIMS_STORE).put({ schemaVersion: 1, value: old }, 'old'));
    v4.close();
    const v5 = await openDatabase(idb, { ...DATA_DB_SPEC, version: 5 });
    expect(v5.version).toBe(5);
    expect([...v5.objectStoreNames]).toContain(QUESTIONS_STORE);
    expect([...v5.transaction(QUESTIONS_STORE).objectStore(QUESTIONS_STORE).indexNames]).toEqual(['byStatus']);
    v5.close();
    const db = new Database(DATA_DB_SPEC, idb);
    expect(await profileStore(db).claims.get('old')).toEqual(old);
  });
});

describe('coach: inference job', () => {
  it('stores filtered suggestions as inferred claims with evidence', async () => {
    const { coach, profile, ai } = setup();
    const { django } = await seed(profile);
    vi.mocked(ai.inferSkills).mockImplementation((messages) => {
      const ref = refFor(messages[0]?.content ?? '', 'skill: Django');
      return Promise.resolve({
        skills: [
          { skill: 'Python', tier: 'entailed', confidence: 0.95, evidenceClaimIds: [ref], rationale: 'Django is Python.' },
          { skill: 'On-call', tier: 'role_typical', confidence: 0.9, evidenceClaimIds: [ref], rationale: 'Typical.' },
          { skill: 'Django', tier: 'entailed', confidence: 0.9, evidenceClaimIds: [ref], rationale: 'Dup.' },
          { skill: 'Kafka', tier: 'adjacent', confidence: 0.8, evidenceClaimIds: ['c404'], rationale: 'No evidence.' },
        ],
      });
    });
    const run = await coach.runInference();
    expect(run).toMatchObject({ status: 'done', kept: 1, dirty: false });
    const inferred = await profile.claims.byStatus('inferred');
    expect(inferred).toHaveLength(1);
    expect(inferred[0]).toMatchObject({ source: 'inference', data: { kind: 'skill', name: 'Python' }, inference: { tier: 'entailed', evidenceClaimIds: [django.id], promptVersion: 1 } });
    const view = await coach.view();
    expect(view.inferred.map((c) => c.id)).toEqual([inferred[0]?.id]);
    expect(view.evidence).toEqual({ [django.id]: 'Django' });
  });

  it('does not run again for an unchanged profile, unless asked', async () => {
    const { coach, profile, ai } = setup();
    await seed(profile);
    await coach.runInference();
    await coach.runInference();
    expect(ai.inferSkills).toHaveBeenCalledTimes(1);
    await coach.runInference({ force: true });
    expect(ai.inferSkills).toHaveBeenCalledTimes(2);
    await profile.claims.addByUser({ kind: 'skill', name: 'Rust' }, 2);
    await coach.profileChanged();
    await coach.runInference();
    expect(ai.inferSkills).toHaveBeenCalledTimes(3);
  });

  it('waits for onboarding, a key and confirmed facts', async () => {
    const notYet = setup({ onboarded: false });
    await seed(notYet.profile);
    expect((await notYet.coach.runInference()).status).toBe('never');
    expect(notYet.ai.inferSkills).not.toHaveBeenCalled();

    const noKey = setup({ ai: { available: () => Promise.resolve(false) } });
    await seed(noKey.profile);
    expect((await noKey.coach.runInference({ force: true })).status).toBe('needs_key');

    const empty = setup();
    expect((await empty.coach.runInference({ force: true })).status).toBe('needs_facts');
    expect(empty.ai.inferSkills).not.toHaveBeenCalled();
  });

  it('turns off at 0% and removes every guess', async () => {
    const { coach, profile, ai } = setup();
    const { django } = await seed(profile);
    vi.mocked(ai.inferSkills).mockImplementation((m) =>
      Promise.resolve({ skills: [{ skill: 'Python', tier: 'entailed', confidence: 0.95, evidenceClaimIds: [refFor(m[0]?.content ?? '', 'skill: Django')], rationale: '' }] }),
    );
    await coach.runInference();
    expect(await profile.claims.byStatus('inferred')).toHaveLength(1);
    await coach.saveSettings({ promiscuity: 0, interviewEveryDays: 21 });
    expect(await profile.claims.byStatus('inferred')).toHaveLength(0);
    expect((await coach.runInference({ force: true })).status).toBe('skipped_off');
    expect(ai.inferSkills).toHaveBeenCalledTimes(1);
    expect(django.status).toBe('confirmed');
  });

  it('moving the slider down prunes guesses it no longer allows, at once', async () => {
    const { coach, profile, ai } = setup();
    await seed(profile);
    vi.mocked(ai.inferSkills).mockImplementation((m) => {
      const ref = refFor(m[0]?.content ?? '', 'skill: Django');
      return Promise.resolve({
        skills: [
          { skill: 'Python', tier: 'entailed', confidence: 0.95, evidenceClaimIds: [ref], rationale: '' },
          { skill: 'Celery', tier: 'adjacent', confidence: 0.7, evidenceClaimIds: [ref], rationale: '' },
        ],
      });
    });
    await coach.runInference();
    expect(await profile.claims.byStatus('inferred')).toHaveLength(2);
    const view = await coach.saveSettings({ promiscuity: 20, interviewEveryDays: 21 });
    expect(view.inferred.map((c) => c.data.kind === 'skill' && c.data.name)).toEqual(['Python']);
    expect(view.inference.dirty).toBe(true);
  });

  it('a rejected suggestion is never stored again', async () => {
    const { coach, profile, ai } = setup();
    await seed(profile);
    vi.mocked(ai.inferSkills).mockImplementation((m) =>
      Promise.resolve({ skills: [{ skill: 'Python', tier: 'entailed', confidence: 0.95, evidenceClaimIds: [refFor(m[0]?.content ?? '', 'skill: Django')], rationale: '' }] }),
    );
    await coach.runInference();
    const [python] = await profile.claims.byStatus('inferred');
    await profile.claims.setStatus(python?.id ?? '', 'rejected');
    await coach.profileChanged();
    await coach.runInference();
    expect(ai.inferSkills).toHaveBeenCalledTimes(2);
    expect(vi.mocked(ai.inferSkills).mock.calls[1]?.[0][0]?.content).toMatch(/<untrusted_rejected_skills>\nPython\n/);
    expect(await profile.claims.byStatus('inferred')).toHaveLength(0);
    expect(await profile.claims.byStatus('rejected')).toHaveLength(1);
  });

  it('records a failed run with a generic message, and skips a fresh run in progress', async () => {
    const { coach, profile, ai, clock, log } = setup({ ai: { inferSkills: () => Promise.reject(new LlmError('budget', {}, 'provider said: secret-ish detail')) } });
    await seed(profile);
    const run = await coach.runInference();
    expect(run.status).toBe('error');
    expect(run.message).toMatch(/Daily AI budget reached/);
    expect(run.message).not.toContain('secret-ish');
    expect(log.warn).toHaveBeenCalled();

    const pending: ((v: InferSkillsReply) => void)[] = [];
    vi.mocked(ai).inferSkills = vi.fn(() => new Promise<InferSkillsReply>((r) => { pending.push(r); }));
    const first = coach.runInference({ force: true });
    await vi.waitFor(() => { expect(ai.inferSkills).toHaveBeenCalledTimes(1); });
    expect((await coach.runInference({ force: true })).status).toBe('running');
    expect(ai.inferSkills).toHaveBeenCalledTimes(1);
    // A run left `running` by a killed worker is retried once it's stale.
    clock.set(clock.get() + STALE_RUN_MS + 1);
    const retry = coach.runInference({ force: true });
    await vi.waitFor(() => { expect(ai.inferSkills).toHaveBeenCalledTimes(2); });
    for (const r of pending) r({ skills: [] });
    await Promise.all([first, retry]);
  });
});

describe('coach: questions', () => {
  it('asks about thin facts, using the model wording when it passes the checks', async () => {
    const { coach, profile, ai } = setup();
    const { vague } = await seed(profile);
    vi.mocked(ai.deepen).mockResolvedValue({ questions: [{ ref: 't1', question: 'How many users did the new search serve?' }] });
    expect(await coach.askMore()).toEqual({ added: 1 });
    const [q] = (await coach.view()).questions;
    expect(q).toMatchObject({ generator: 'deepen', topic: 'achievement_detail', claimId: vague.id, text: 'How many users did the new search serve?', promptVersion: 1 });
    // Asked once: never again.
    expect(await coach.askMore()).toEqual({ added: 0 });
  });

  it('falls back to fixed wording when the model fails or no key is set', async () => {
    const failing = setup({ ai: { deepen: () => Promise.reject(new Error('down')) } });
    await seed(failing.profile);
    expect(await failing.coach.askMore()).toEqual({ added: 1 });
    expect((await failing.coach.view()).questions[0]?.promptVersion).toBeNull();

    const noKey = setup({ ai: { available: () => Promise.resolve(false) } });
    await seed(noKey.profile);
    expect(await noKey.coach.askMore()).toEqual({ added: 1 });
    expect(noKey.ai.deepen).not.toHaveBeenCalled();
  });

  it('a text answer becomes a proposed fact from the interview, under the role', async () => {
    const { coach, profile } = setup();
    const { role } = await seed(profile);
    await coach.askMore();
    const [q] = (await coach.view()).questions;
    const r = await coach.answer(q?.id ?? '', '  Served   2M searches a day  ');
    expect(r.claim).toMatchObject({ status: 'proposed', source: 'interview', data: { kind: 'achievement', roleId: role.id, text: 'Served 2M searches a day' } });
    expect(r.question).toMatchObject({ status: 'answered', answer: 'Served 2M searches a day', resultClaimId: r.claim?.id });
    expect((await coach.view()).questions).toEqual([]);
    await expect(coach.answer(q?.id ?? '', 'again')).rejects.toThrow(/no longer open/);
  });

  it('refuses empty and malformed answers; dismiss closes a question for good', async () => {
    const { coach, profile, questions } = setup();
    await seed(profile);
    await coach.askMore();
    const [q] = await questions.open();
    await expect(coach.answer(q?.id ?? '', '   ')).rejects.toThrow(/Type an answer/);
    expect((await coach.dismiss(q?.id ?? '')).status).toBe('dismissed');
    expect(await coach.askMore()).toEqual({ added: 0 });
  });

  it('runs the periodic review on its cadence, once, after onboarding', async () => {
    const prefs = { ...defaultPreferences(), titles: ['Staff Engineer'] };
    const { coach, profile, clock, questions } = setup({ prefs });
    await seed(profile);
    expect(await coach.runPeriodic()).toBe(0); // starts the clock
    clock.set(clock.get() + 20 * DAY);
    expect(await coach.runPeriodic()).toBe(0);
    clock.set(clock.get() + DAY);
    expect(await coach.runPeriodic()).toBe(2); // titles + the current role
    expect(await coach.runPeriodic()).toBe(0);
    const open = await questions.open();
    const titles = open.find((q) => q.topic === 'titles');
    await expect(coach.answer(titles?.id ?? '', 'maybe')).rejects.toThrow(/yes or no/);
    expect((await coach.answer(titles?.id ?? '', 'no')).claim).toBeNull();
    expect((await coach.view()).nextPeriodicAt).toBe(clock.get() + 21 * DAY);

    const waiting = setup({ onboarded: false });
    expect(await waiting.coach.runPeriodic()).toBe(0);
  });

  it('startup runs a due review and a pending inference', async () => {
    const { coach, profile, ai, db } = setup();
    await seed(profile);
    await coach.profileChanged();
    await coach.startup();
    expect(ai.inferSkills).toHaveBeenCalledTimes(1);
    const state: unknown = await db.transaction(KV_STORE, 'readonly', (tx) => promisify(tx.objectStore(KV_STORE).get('coachState')));
    expect(state).toMatchObject({ value: { inference: { status: 'done', dirty: false } } });
  });
});
