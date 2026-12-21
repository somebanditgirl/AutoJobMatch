// /coach (P2.5, P2.6): the profile coach. Interview questions whose answers
// become facts to review, and skills the AI thinks the user has, to confirm
// or reject. Answers become `proposed` claims; inferred skills stay
// `inferred` until the user says yes (Hard Rule 2). Everything is rendered
// through JSX text bindings only (AGENTS §8).
import { useEffect, useState } from 'preact/hooks';
import type { AnswerResult, CoachView as CoachData } from '../../../background/profile/coachService';
import type { Question } from '../../../core/interview/questions';
import { MAX_INTERVIEW_EVERY_DAYS, MIN_INTERVIEW_EVERY_DAYS } from '../../../core/interview/periodic';
import type { Claim, InferenceTier } from '../../../core/profile/claims';
import { AUTONOMOUS_MAX_PROMISCUITY, sliderPolicy } from '../../../core/profile/inference';
import { send } from '../api';
import { errorText } from '../profile/act';
import { hrefFor, legacyHref } from '../routes';

export const TIER_LABEL: Record<InferenceTier, string> = {
  entailed: 'Implied by your facts',
  adjacent: 'Often used with your stack',
  role_typical: 'Typical for your roles',
};

/** What the slider position means, in one sentence. */
export function sliderText(p: number): string {
  const policy = sliderPolicy(p);
  if (!policy.enabled) return 'Off: the AI never suggests skills you did not list.';
  const reach =
    policy.tiers.length === 1
      ? 'only skills your facts directly imply (Django → Python)'
      : policy.tiers.length === 2
        ? 'skills your facts imply, and tools commonly used with your stack'
        : 'skills your facts imply, tools used with your stack, and practices typical for your roles';
  return `Suggests ${reach}, when at least ${String(Math.round(policy.floor * 100))}% confident.`;
}

export function PromiscuitySlider({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <div class="slider-field">
      <label>
        Suggest skills I probably have: <strong>{value === 0 ? 'off' : `${String(value)}%`}</strong>
        <input
          type="range"
          min={0}
          max={100}
          step={1}
          value={value}
          onInput={(e) => { onChange(Number((e.target as HTMLInputElement).value)); }}
        />
      </label>
      <p class="muted">{sliderText(value)}</p>
      <p class="muted">
        Suggested skills are never used until you confirm them, except in the skills list of applications sent without your review, and only at {String(AUTONOMOUS_MAX_PROMISCUITY)}% or lower. They never go into achievements or screening answers.
      </p>
    </div>
  );
}

// ── Settings ──────────────────────────────────────────────────────────────

function SettingsCard({ data, onSaved }: { data: CoachData; onSaved: (d: CoachData) => void }) {
  const [promiscuity, setPromiscuity] = useState(data.settings.promiscuity);
  const [every, setEvery] = useState(data.settings.interviewEveryDays);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const dirty = promiscuity !== data.settings.promiscuity || every !== data.settings.interviewEveryDays;
  const save = async (e: Event) => {
    e.preventDefault();
    setStatus(null);
    try {
      onSaved(await send<CoachData>({ type: 'COACH_SAVE_SETTINGS', promiscuity, interviewEveryDays: every }));
      setStatus({ ok: true, text: 'Saved.' });
    } catch (err) {
      setStatus({ ok: false, text: errorText(err) });
    }
  };
  const days = [];
  for (let d = MIN_INTERVIEW_EVERY_DAYS; d <= MAX_INTERVIEW_EVERY_DAYS; d += 7) days.push(d);
  return (
    <form class="card form" aria-labelledby="coach-settings-heading" onSubmit={(e) => void save(e)}>
      <h3 id="coach-settings-heading">Settings</h3>
      <PromiscuitySlider value={promiscuity} onChange={setPromiscuity} />
      <label>
        Check in on my salary target, titles and new achievements every
        <select value={String(every)} onChange={(e) => { setEvery(Number((e.target as HTMLSelectElement).value)); }}>
          {days.map((d) => (
            <option key={d} value={String(d)}>{`${String(d / 7)} weeks`}</option>
          ))}
        </select>
      </label>
      {status && <p class={status.ok ? 'muted' : 'notice notice-error'} role={status.ok ? 'status' : 'alert'}>{status.text}</p>}
      <div>
        <button class="btn" type="submit" disabled={!dirty}>Save settings</button>
      </div>
    </form>
  );
}

// ── Questions ─────────────────────────────────────────────────────────────

function QuestionCard({ q, onDone }: { q: Question; onDone: (note: string | null) => void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const answer = async (value: string) => {
    setError(null);
    try {
      const r = await send<AnswerResult>({ type: 'COACH_ANSWER', id: q.id, answer: value });
      if (r.claim) onDone('Saved as a new fact to review on Profile, where you can edit it before confirming.');
      else if (value === 'no' && (q.topic === 'salary' || q.topic === 'titles')) onDone('prefs');
      else onDone(null);
    } catch (err) {
      setError(errorText(err));
    }
  };
  const dismiss = async () => {
    setError(null);
    try {
      await send({ type: 'COACH_DISMISS', id: q.id });
      onDone(null);
    } catch (err) {
      setError(errorText(err));
    }
  };
  const fieldId = `answer-${q.id}`;
  return (
    <li class="question">
      {q.answerKind === 'text' ? (
        <form class="form" onSubmit={(e) => { e.preventDefault(); void answer(text); }}>
          <label for={fieldId}>{q.text}</label>
          <textarea id={fieldId} rows={2} maxLength={2000} value={text} onInput={(e) => { setText((e.target as HTMLTextAreaElement).value); }} />
          <div class="row">
            <button class="btn btn-sm" type="submit" disabled={!text.trim()}>Save answer</button>
            <button class="btn btn-secondary btn-sm" type="button" onClick={() => void dismiss()}>Skip this question</button>
          </div>
        </form>
      ) : (
        <div>
          <p>{q.text}</p>
          <div class="row">
            <button class="btn btn-sm" type="button" onClick={() => void answer('yes')}>Yes</button>
            <button class="btn btn-secondary btn-sm" type="button" onClick={() => void answer('no')}>No</button>
          </div>
        </div>
      )}
      {error && <p class="notice notice-error" role="alert">{error}</p>}
    </li>
  );
}

function QuestionsCard({ data, reload }: { data: CoachData; reload: () => void }) {
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const askMore = async () => {
    setBusy(true);
    setNote(null);
    try {
      const r = await send<{ added: number }>({ type: 'COACH_ASK_MORE' });
      setNote(r.added > 0 ? `${String(r.added)} new questions.` : 'Nothing to ask right now: every confirmed job has achievements, and every achievement states a result.');
      reload();
    } catch (err) {
      setNote(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const next = data.nextPeriodicAt;
  return (
    <section class="card" aria-labelledby="questions-heading">
      <h3 id="questions-heading">Questions for you</h3>
      <p class="muted">
        Answers become facts for you to review on <a href={hrefFor('profile')}>Profile</a>. Nothing you type here goes into an application until you confirm it there.
      </p>
      {note === 'prefs' ? (
        <p class="notice" role="status">
          Update them on <a href={hrefFor('preferences')}>Preferences</a>. Nothing changes until you save there.
        </p>
      ) : (
        note && <p class="muted" role="status">{note}</p>
      )}
      {data.questions.length === 0 ? (
        <p>No open questions.</p>
      ) : (
        <ul class="questions">
          {data.questions.map((q) => (
            <QuestionCard key={q.id} q={q} onDone={(n) => { setNote(n); reload(); }} />
          ))}
        </ul>
      )}
      <div class="row">
        <button class="btn btn-secondary" type="button" disabled={busy} onClick={() => void askMore()}>
          {busy ? 'Looking for gaps…' : 'Ask me about my facts'}
        </button>
        {next !== null && <span class="muted">Next check-in: {new Date(next).toLocaleDateString()}</span>}
      </div>
    </section>
  );
}

// ── Inferred skills ───────────────────────────────────────────────────────

function InferredCard({ claim, evidence, onDone }: { claim: Claim; evidence: Record<string, string>; onDone: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const name = claim.data.kind === 'skill' ? claim.data.name : '';
  const inf = claim.inference;
  const set = async (status: 'confirmed' | 'rejected') => {
    setError(null);
    try {
      await send({ type: 'PROFILE_SET_CLAIM_STATUS', id: claim.id, status });
      onDone();
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <li class="inferred-card">
      <div class="inferred-head">
        <strong>{name}</strong>
        {inf && <span class="muted">{TIER_LABEL[inf.tier]} · {String(Math.round(inf.confidence * 100))}% sure</span>}
      </div>
      {inf && (
        <>
          {inf.rationale && <p class="muted">{inf.rationale}</p>}
          <p class="muted">Based on: {inf.evidenceClaimIds.map((id) => evidence[id]).filter(Boolean).join('; ') || 'facts no longer in your profile'}</p>
        </>
      )}
      <div class="row">
        <button class="btn btn-sm" type="button" aria-label={`Yes, I have ${name}`} onClick={() => void set('confirmed')}>Yes, I have it</button>
        <button class="btn btn-secondary btn-sm" type="button" aria-label={`No, I don't have ${name}`} onClick={() => void set('rejected')}>No</button>
      </div>
      {error && <p class="notice notice-error" role="alert">{error}</p>}
    </li>
  );
}

const RUN_TEXT: Record<CoachData['inference']['status'], string> = {
  never: 'No suggestions yet.',
  running: 'Suggesting skills…',
  done: '',
  skipped_off: 'Skill suggestions are off. Move the slider above 0% to turn them on.',
  needs_key: 'Skill suggestions need an AI provider.',
  needs_facts: 'Confirm some facts on Profile first: suggestions are based only on confirmed facts.',
  error: 'The last attempt failed.',
};

function SkillsCard({ data, reload, setData }: { data: CoachData; reload: () => void; setData: (d: CoachData) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = data.inference;
  const off = !sliderPolicy(data.settings.promiscuity).enabled;
  const find = async () => {
    setBusy(true);
    setError(null);
    try {
      setData(await send<CoachData>({ type: 'COACH_FIND_SKILLS' }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  // What the user can do now matters more than how the last run ended.
  const shown: CoachData['inference']['status'] = off ? 'skipped_off' : !data.aiAvailable ? 'needs_key' : run.status;
  const status = shown === 'error' ? `${RUN_TEXT.error} ${run.message ?? ''}` : RUN_TEXT[shown];
  return (
    <section class="card" aria-labelledby="skills-heading">
      <h3 id="skills-heading">Skills you might have</h3>
      <p class="muted">
        Based on your confirmed facts. Say yes to add a skill to your profile; say no and it's never suggested again.
      </p>
      {(status || (run.dirty && shown === 'done')) && (
        <p class={shown === 'error' ? 'notice notice-error' : 'muted'} role="status">
          {status}
          {shown === 'needs_key' && (
            <>
              {' '}
              <a href={legacyHref('settings')}>Open AI settings</a>
            </>
          )}
          {run.dirty && shown === 'done' ? 'Your profile changed since these were suggested.' : ''}
        </p>
      )}
      {data.inferred.length > 0 && (
        <ul class="inferred-list">
          {data.inferred.map((c) => (
            <InferredCard key={c.id} claim={c} evidence={data.evidence} onDone={reload} />
          ))}
        </ul>
      )}
      {error && <p class="notice notice-error" role="alert">{error}</p>}
      <button class="btn btn-secondary" type="button" disabled={busy || off || !data.aiAvailable || run.status === 'running'} onClick={() => void find()}>
        {busy || run.status === 'running' ? 'Suggesting skills…' : 'Suggest skills now'}
      </button>
    </section>
  );
}

/** The slider on its own, for the onboarding wizard. */
export function SkillSuggestionsCard() {
  const [data, setData] = useState<CoachData | null>(null);
  const [value, setValue] = useState<number | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    send<CoachData>({ type: 'COACH_GET' })
      .then((d) => {
        setData(d);
        setValue(d.settings.promiscuity);
      })
      .catch((err: unknown) => {
        setStatus({ ok: false, text: errorText(err) });
      });
  }, []);
  const save = async (e: Event) => {
    e.preventDefault();
    if (!data || value === null) return;
    try {
      const d = await send<CoachData>({ type: 'COACH_SAVE_SETTINGS', promiscuity: value, interviewEveryDays: data.settings.interviewEveryDays });
      setData(d);
      setStatus({ ok: true, text: 'Saved.' });
    } catch (err) {
      setStatus({ ok: false, text: errorText(err) });
    }
  };
  return (
    <form class="card form" aria-labelledby="skill-suggestions-heading" onSubmit={(e) => void save(e)}>
      <h3 id="skill-suggestions-heading">Skill suggestions</h3>
      {value !== null && <PromiscuitySlider value={value} onChange={setValue} />}
      {status && <p class={status.ok ? 'muted' : 'notice notice-error'} role={status.ok ? 'status' : 'alert'}>{status.text}</p>}
      <div>
        <button class="btn btn-secondary" type="submit" disabled={!data || value === data.settings.promiscuity}>Save this setting</button>
      </div>
    </form>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────

const POLL_MS = 3_000;

export function CoachView() {
  const [data, setData] = useState<CoachData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => {
    send<CoachData>({ type: 'COACH_GET' })
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((err: unknown) => {
        setError(errorText(err));
      });
  };
  useEffect(load, []);
  // A run started elsewhere (slider, onboarding) finishes in the worker; check back until it does.
  const running = data?.inference.status === 'running';
  useEffect(() => {
    if (!running) return;
    const t = setTimeout(load, POLL_MS);
    return () => { clearTimeout(t); };
  }, [running, data]);

  if (error && !data) return <p class="notice notice-error" role="alert">{error}</p>;
  if (!data) return <p class="muted" role="status">Loading…</p>;
  return (
    <>
      <p class="lead">Questions that make your profile stronger, and skills you may have left off your resumes.</p>
      {error && <p class="notice notice-error" role="alert">{error}</p>}
      <QuestionsCard data={data} reload={load} />
      <SkillsCard data={data} reload={load} setData={setData} />
      <SettingsCard key={`${String(data.settings.promiscuity)}-${String(data.settings.interviewEveryDays)}`} data={data} onSaved={setData} />
    </>
  );
}
