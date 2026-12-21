// /onboarding (P2.4): the setup wizard (PROJECT_PLAN §4.1). Progress is
// stored by the worker, so the user can stop at any step and resume later,
// in any tab. Steps reuse the Profile and Preferences views.
import { useEffect, useState } from 'preact/hooks';
import type { ProfileView as ProfileData } from '../../../background/profile/profileService';
import { ONBOARDING_STEPS, type Onboarding, type OnboardingStep } from '../../../core/preferences/schema';
import { send } from '../api';
import { SkillSuggestionsCard } from '../coach/CoachView';
import { PreferencesEditor } from '../preferences/PreferencesView';
import { errorText } from '../profile/act';
import { ProfileView } from '../profile/ProfileView';
import { hrefFor, legacyHref } from '../routes';

const STEP_LABEL: Record<OnboardingStep, string> = {
  resumes: 'Resumes',
  facts: 'Confirm facts',
  preferences: 'Preferences',
  sensitive: 'Sensitive answers',
  budget: 'AI budget',
};

interface UsageReport {
  today: { usd: number };
  budget: { dailyUsd: number };
}

function BudgetStep({ onDone }: { onDone: () => void }) {
  const [report, setReport] = useState<UsageReport | null>(null);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    send<UsageReport>({ type: 'GET_LLM_USAGE' })
      .then((r) => {
        setReport(r);
        setValue(String(r.budget.dailyUsd));
      })
      .catch((err: unknown) => {
        setError(errorText(err));
      });
  }, []);
  const save = async (e: Event) => {
    e.preventDefault();
    const dailyUsd = Number(value);
    if (!Number.isFinite(dailyUsd) || dailyUsd < 0.1 || dailyUsd > 1000) {
      setError('Enter an amount from $0.10 to $1,000.');
      return;
    }
    try {
      await send({ type: 'SAVE_LLM_BUDGET', dailyUsd });
      onDone();
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <form class="form card" onSubmit={(e) => void save(e)}>
      <p>
        AI calls stop for the day once their estimated cost reaches this limit, and start again at midnight. You can change it any time in <a href={legacyHref('settings')}>AI settings</a>, where you also pick the AI provider and add its key.
      </p>
      <label>
        Daily AI budget (USD)
        <input type="number" min={0.1} max={1000} step={0.1} value={value} onInput={(e) => { setValue((e.target as HTMLInputElement).value); }} />
      </label>
      {report && <p class="muted">Spent today: ${report.today.usd.toFixed(2)}</p>}
      {error && <p class="notice notice-error" role="alert">{error}</p>}
      <div>
        <button class="btn" type="submit">Save and finish</button>
      </div>
    </form>
  );
}

function Finished() {
  return (
    <section class="card">
      <h3>You're set up</h3>
      <p>Your profile and preferences are saved. You can change any of it from Profile and Preferences.</p>
      <p>
        The <a href={hrefFor('coach')}>Profile coach</a> will ask follow-up questions over time, and suggest skills you may have left off your resumes for you to confirm.
      </p>
      <p class="muted">
        Next in AutoJobMatch's roadmap: choosing job boards and companies to watch, and finding and scoring jobs for you in the background. Until then, open a job posting and click the toolbar icon to analyze it and fill the application.
      </p>
      <div class="row">
        <a class="btn" href={hrefFor('profile')}>Go to Profile</a>
        <a class="btn btn-secondary" href={hrefFor('preferences')}>Go to Preferences</a>
      </div>
    </section>
  );
}

export function OnboardingView() {
  const [state, setState] = useState<Onboarding | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [profile, setProfile] = useState<ProfileData | null>(null);

  useEffect(() => {
    send<Onboarding>({ type: 'ONBOARDING_GET' })
      .then(setState)
      .catch((err: unknown) => {
        setError(errorText(err));
      });
  }, []);

  const run = (p: Promise<Onboarding>) => {
    setError(null);
    p.then(setState).catch((err: unknown) => {
      setError(errorText(err));
    });
  };
  const complete = (step: OnboardingStep) => {
    run(send<Onboarding>({ type: 'ONBOARDING_COMPLETE_STEP', step }));
  };
  const goTo = (step: OnboardingStep) => {
    run(send<Onboarding>({ type: 'ONBOARDING_GO_TO', step }));
  };

  if (error && !state) return <p class="notice notice-error" role="alert">{error}</p>;
  if (!state) return <p class="muted" role="status">Loading…</p>;

  const step = state.current;
  const index = ONBOARDING_STEPS.indexOf(step);
  const prev = ONBOARDING_STEPS[index - 1];
  const finished = state.finishedAt !== null && state.completed.length === ONBOARDING_STEPS.length;
  const resumes = profile?.resumes.length ?? 0;
  const proposed = profile?.claims.filter((c) => c.status === 'proposed').length ?? 0;
  const confirmed = profile?.claims.filter((c) => c.status === 'confirmed').length ?? 0;

  return (
    <>
      <p class="lead">A few steps to set up AutoJobMatch. Stop whenever you like: it picks up where you left off.</p>
      <ol class="stepper" aria-label="Setup steps">
        {ONBOARDING_STEPS.map((s, i) => (
          <li key={s}>
            <button type="button" class="step" aria-current={s === step && !finished ? 'step' : undefined} onClick={() => { goTo(s); }}>
              <span class="step-n">{state.completed.includes(s) ? '✓' : String(i + 1)}</span> {STEP_LABEL[s]}
            </button>
          </li>
        ))}
      </ol>
      {error && <p class="notice notice-error" role="alert">{error}</p>}

      {finished && step === 'budget' ? (
        <Finished />
      ) : (
        <>
          <h3 class="step-title">
            Step {String(index + 1)} of {String(ONBOARDING_STEPS.length)}: {STEP_LABEL[step]}
          </h3>

          {step === 'resumes' && (
            <>
              <p>Add your resumes. Add several if you use different versions; each can have a label and role tracks. Resumes you had in the classic profile page are already here.</p>
              <ProfileView only="resumes" onChange={setProfile} />
              <div class="row step-nav">
                <button class="btn" type="button" disabled={resumes === 0} onClick={() => { complete('resumes'); }}>
                  Continue
                </button>
                {resumes === 0 && <span class="muted">Add at least one resume to continue.</span>}
              </div>
            </>
          )}

          {step === 'facts' && (
            <>
              <p>These facts were read from your resumes. Confirm what's true and reject what isn't: only confirmed facts ever reach an employer without you seeing them first.</p>
              <ProfileView only="facts" onChange={setProfile} />
              <div class="row step-nav">
                {prev && <button class="btn btn-secondary" type="button" onClick={() => { goTo(prev); }}>Back</button>}
                <button class="btn" type="button" disabled={confirmed === 0} onClick={() => { complete('facts'); }}>
                  Continue
                </button>
                {confirmed === 0 && <span class="muted">Confirm at least one fact to continue.</span>}
                {confirmed > 0 && proposed > 0 && <span class="muted">{String(proposed)} still to review: you can come back to them on Profile.</span>}
              </div>
            </>
          )}

          {step === 'preferences' && (
            <>
              <SkillSuggestionsCard />
              <PreferencesEditor sections={['target', 'benefits', 'companies']} saveLabel="Save and continue" onSaved={() => { complete('preferences'); }} />
              {prev && <button class="btn btn-secondary step-nav" type="button" onClick={() => { goTo(prev); }}>Back</button>}
            </>
          )}

          {step === 'sensitive' && (
            <>
              <PreferencesEditor sections={['sensitive']} saveLabel="Save and continue" onSaved={() => { complete('sensitive'); }} />
              {prev && <button class="btn btn-secondary step-nav" type="button" onClick={() => { goTo(prev); }}>Back</button>}
            </>
          )}

          {step === 'budget' && (
            <>
              <BudgetStep onDone={() => { complete('budget'); }} />
              {prev && <button class="btn btn-secondary step-nav" type="button" onClick={() => { goTo(prev); }}>Back</button>}
            </>
          )}
        </>
      )}
    </>
  );
}
