// /preferences (P2.3): what jobs to look for, and the sensitive answers that
// only ever come from the user (Hard Rule 3). The editor's sections are
// reused by the onboarding wizard. Values render through JSX only.
import { useEffect, useState } from 'preact/hooks';
import type { PreferencesView as PrefsData } from '../../../background/preferences/preferencesService';
import {
  BENEFITS,
  BENEFIT_LEVELS,
  DISABILITY,
  GENDER,
  HISPANIC_LATINO,
  RACE,
  RELOCATION,
  SENIORITY,
  VETERAN,
  YES_NO,
  type Benefit,
  type Preferences,
} from '../../../core/preferences/schema';
import { send } from '../api';
import { errorText } from '../profile/act';
import { legacyHref } from '../routes';

export type Section = 'target' | 'benefits' | 'companies' | 'sensitive';

const SENIORITY_LABEL: Record<(typeof SENIORITY)[number], string> = {
  intern: 'Intern',
  junior: 'Junior',
  mid: 'Mid-level',
  senior: 'Senior',
  staff: 'Staff',
  principal: 'Principal',
  manager: 'Manager',
  director: 'Director',
  executive: 'Executive',
};
const BENEFIT_LABEL: Record<Benefit, string> = {
  health: 'Health insurance',
  retirement_match: '401(k) / retirement match',
  equity: 'Equity',
  pto: 'Paid time off',
  parental_leave: 'Parental leave',
  remote_stipend: 'Remote work stipend',
  visa_sponsorship: 'Visa sponsorship',
};
const LEVEL_LABEL = { must: 'Must have', nice: 'Nice to have', none: "Don't care" } as const;
const DECLINE = 'Decline to self-identify';
const GENDER_LABEL: Record<(typeof GENDER)[number], string> = { decline: DECLINE, male: 'Male', female: 'Female', non_binary: 'Non-binary' };
const YES_NO_DECLINE: Record<(typeof HISPANIC_LATINO)[number], string> = { decline: DECLINE, yes: 'Yes', no: 'No' };
const RACE_LABEL: Record<(typeof RACE)[number], string> = {
  decline: DECLINE,
  american_indian_alaska_native: 'American Indian or Alaska Native',
  asian: 'Asian',
  black: 'Black or African American',
  native_hawaiian_pacific_islander: 'Native Hawaiian or Other Pacific Islander',
  white: 'White',
  two_or_more: 'Two or more races',
};
const VETERAN_LABEL: Record<(typeof VETERAN)[number], string> = { decline: DECLINE, not_veteran: 'I am not a protected veteran', protected_veteran: 'I am a protected veteran' };
const DISABILITY_LABEL: Record<(typeof DISABILITY)[number], string> = { decline: DECLINE, yes: 'Yes, I have a disability', no: 'No, I do not have a disability' };
const RELOCATION_LABEL: Record<(typeof RELOCATION)[number], string> = { yes: 'Yes', no: 'No', depends: 'Depends on the role' };

const lines = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean);
const val = (e: Event) => (e.target as HTMLInputElement).value;

type Update = (fn: (p: Preferences) => Preferences) => void;

function ListField({ label, hint, value, onChange }: { label: string; hint?: string; value: string[]; onChange: (v: string[]) => void }) {
  // Keep the raw text while typing; blank lines are dropped on change. Resync
  // only when the value changes from outside (a suggestion was added).
  const [text, setText] = useState(value.join('\n'));
  useEffect(() => {
    if (lines(text).join('\n') !== value.join('\n')) setText(value.join('\n'));
  }, [value]);
  return (
    <label>
      {label} {hint && <span class="muted">({hint})</span>}
      <textarea
        rows={3}
        value={text}
        onInput={(e) => {
          setText(val(e));
          onChange(lines(val(e)));
        }}
      />
    </label>
  );
}

function Select<T extends string>({ label, value, options, labels, onChange, placeholder }: { label: string; value: T | null; options: readonly T[]; labels: Record<T, string>; onChange: (v: T | null) => void; placeholder?: string }) {
  return (
    <label>
      {label}
      <select
        value={value ?? ''}
        onChange={(e) => {
          const v = val(e);
          onChange(v === '' ? null : (v as T));
        }}
      >
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o) => (
          <option key={o} value={o}>
            {labels[o]}
          </option>
        ))}
      </select>
    </label>
  );
}

const ARRANGEMENT_LABEL = { remote: 'Remote', hybrid: 'Hybrid', onsite: 'On-site' } as const;
const YES_NO_LABEL: Record<(typeof YES_NO)[number], string> = { yes: 'Yes', no: 'No' };
const UNANSWERED = 'Not answered (jobs that ask will wait for you)';

function TargetSection({ p, update, suggestions }: { p: Preferences; update: Update; suggestions: string[] }) {
  const toggleSeniority = (s: (typeof SENIORITY)[number]) => {
    update((x) => ({ ...x, seniority: x.seniority.includes(s) ? x.seniority.filter((y) => y !== s) : [...x.seniority, s] }));
  };
  const money = (e: Event) => {
    const n = Number(val(e));
    return val(e).trim() === '' || !Number.isFinite(n) ? null : Math.max(0, Math.round(n));
  };
  return (
    <fieldset class="card form-section">
      <legend>What you're looking for</legend>
      <ListField label="Target job titles" hint="one per line" value={p.titles} onChange={(titles) => { update((x) => ({ ...x, titles })); }} />
      {suggestions.length > 0 && (
        <div class="row" aria-label="Suggested titles">
          <span class="muted">From your confirmed roles:</span>
          {suggestions.map((t) => (
            <button key={t} type="button" class="chip" onClick={() => { update((x) => ({ ...x, titles: [...x.titles, t] })); }}>
              + {t}
            </button>
          ))}
        </div>
      )}
      <div role="group" aria-label="Seniority" class="checks">
        <span class="field-label">Seniority</span>
        {SENIORITY.map((s) => (
          <label key={s} class="check">
            <input type="checkbox" checked={p.seniority.includes(s)} onChange={() => { toggleSeniority(s); }} />
            {SENIORITY_LABEL[s]}
          </label>
        ))}
      </div>
      <ListField label="Locations" hint="one per line, e.g. Seattle, WA" value={p.locations} onChange={(locations) => { update((x) => ({ ...x, locations })); }} />
      <div role="group" aria-label="Work arrangement" class="checks">
        <span class="field-label">Work arrangement</span>
        {(['remote', 'hybrid', 'onsite'] as const).map((k) => (
          <label key={k} class="check">
            <input type="checkbox" checked={p.remote[k]} onChange={() => { update((x) => ({ ...x, remote: { ...x.remote, [k]: !x.remote[k] } })); }} />
            {ARRANGEMENT_LABEL[k]}
          </label>
        ))}
      </div>
      <div class="row salary">
        <label>
          Salary floor
          <input type="number" min={0} inputMode="numeric" value={p.salary.floor ?? ''} onInput={(e) => { update((x) => ({ ...x, salary: { ...x.salary, floor: money(e) } })); }} />
        </label>
        <label>
          Target
          <input type="number" min={0} inputMode="numeric" value={p.salary.target ?? ''} onInput={(e) => { update((x) => ({ ...x, salary: { ...x.salary, target: money(e) } })); }} />
        </label>
        <label>
          Currency
          <input type="text" maxLength={3} size={4} value={p.salary.currency} onInput={(e) => { update((x) => ({ ...x, salary: { ...x.salary, currency: val(e).toUpperCase() } })); }} />
        </label>
        <Select label="Per" value={p.salary.period} options={['year', 'hour'] as const} labels={{ year: 'Year', hour: 'Hour' }} onChange={(v) => { update((x) => ({ ...x, salary: { ...x.salary, period: v ?? 'year' } })); }} />
      </div>
      <p class="muted">Jobs whose stated pay tops out below your floor are skipped. Salary is never put in notifications or emails.</p>
    </fieldset>
  );
}

function BenefitsSection({ p, update }: { p: Preferences; update: Update }) {
  return (
    <fieldset class="card form-section">
      <legend>Benefits</legend>
      <div class="benefits">
        {BENEFITS.map((b) => (
          <Select
            key={b}
            label={BENEFIT_LABEL[b]}
            value={p.benefits[b] ?? 'none'}
            options={BENEFIT_LEVELS}
            labels={LEVEL_LABEL}
            onChange={(v) => { update((x) => ({ ...x, benefits: { ...x.benefits, [b]: v ?? 'none' } })); }}
          />
        ))}
      </div>
    </fieldset>
  );
}

function CompaniesSection({ p, update }: { p: Preferences; update: Update }) {
  return (
    <fieldset class="card form-section">
      <legend>Companies, industries and dealbreakers</legend>
      <ListField label="Companies you'd like" hint="one per line" value={p.companiesPreferred} onChange={(v) => { update((x) => ({ ...x, companiesPreferred: v })); }} />
      <ListField label="Companies to skip" hint="one per line; never applied to" value={p.companiesExcluded} onChange={(v) => { update((x) => ({ ...x, companiesExcluded: v })); }} />
      <ListField label="Industries you'd like" hint="one per line" value={p.industriesPreferred} onChange={(v) => { update((x) => ({ ...x, industriesPreferred: v })); }} />
      <ListField label="Industries to skip" hint="one per line" value={p.industriesExcluded} onChange={(v) => { update((x) => ({ ...x, industriesExcluded: v })); }} />
      <ListField label="Dealbreakers" hint="one word or phrase per line; jobs whose title or description contains one are filtered out, e.g. security clearance, staffing agency" value={p.dealbreakers} onChange={(v) => { update((x) => ({ ...x, dealbreakers: v })); }} />
      <label>
        Shortlist jobs scoring at least
        <input
          type="number"
          min={0}
          max={100}
          inputMode="numeric"
          value={p.shortlistAt}
          onInput={(e) => {
            const n = Math.round(Number((e.target as HTMLInputElement).value));
            update((x) => ({ ...x, shortlistAt: Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : x.shortlistAt }));
          }}
        />
      </label>
      <p class="muted">Scores run from 0 to 100. Jobs below this stay on the Jobs page under Below threshold.</p>
    </fieldset>
  );
}

function SensitiveSection({ p, update }: { p: Preferences; update: Update }) {
  const s = p.sensitive;
  const set = (patch: Partial<Preferences['sensitive']>) => {
    update((x) => ({ ...x, sensitive: { ...x.sensitive, ...patch } }));
  };
  const setEeo = (patch: Partial<Preferences['sensitive']['eeo']>) => {
    update((x) => ({ ...x, sensitive: { ...x.sensitive, eeo: { ...x.sensitive.eeo, ...patch } } }));
  };
  return (
    <fieldset class="card form-section">
      <legend>Sensitive answers</legend>
      <p class="muted">
        Application forms ask these. AutoJobMatch answers them only with what you choose here: it never guesses them, never asks an AI, and never puts them in notifications or emails. If a form asks one you haven't answered, that job waits for you.
      </p>
      <div role="group" aria-label="Work authorization">
        <span class="field-label">Authorized to work in</span>
        {s.workAuthorization.map((w, i) => (
          <div key={i} class="row">
            <input
              type="text"
              aria-label="Country"
              maxLength={200}
              value={w.country}
              onInput={(e) => { set({ workAuthorization: s.workAuthorization.map((x, j) => (j === i ? { ...x, country: val(e) } : x)) }); }}
            />
            <Select label="Authorized" value={w.authorized} options={YES_NO} labels={YES_NO_LABEL} onChange={(v) => { set({ workAuthorization: s.workAuthorization.map((x, j) => (j === i ? { ...x, authorized: v ?? 'no' } : x)) }); }} />
            <button type="button" class="btn btn-secondary btn-sm" onClick={() => { set({ workAuthorization: s.workAuthorization.filter((_, j) => j !== i) }); }}>
              Remove
            </button>
          </div>
        ))}
        <button type="button" class="btn btn-secondary btn-sm" onClick={() => { set({ workAuthorization: [...s.workAuthorization, { country: '', authorized: 'yes' }] }); }}>
          Add a country
        </button>
      </div>
      <Select label="Will you need visa sponsorship, now or later?" value={s.sponsorship} options={YES_NO} labels={YES_NO_LABEL} placeholder={UNANSWERED} onChange={(v) => { set({ sponsorship: v }); }} />
      <Select label="Willing to relocate?" value={s.relocation} options={RELOCATION} labels={RELOCATION_LABEL} placeholder={UNANSWERED} onChange={(v) => { set({ relocation: v }); }} />
      <Select label="Have you been convicted of a crime? (asked by some employers where the law allows)" value={s.criminalHistory} options={YES_NO} labels={YES_NO_LABEL} placeholder={UNANSWERED} onChange={(v) => { set({ criminalHistory: v }); }} />
      <h4>Voluntary self-identification (US EEO)</h4>
      <p class="muted">Optional. Left alone, every answer is "{DECLINE}".</p>
      <div class="benefits">
        <Select label="Gender" value={s.eeo.gender} options={GENDER} labels={GENDER_LABEL} onChange={(v) => { setEeo({ gender: v ?? 'decline' }); }} />
        <Select label="Hispanic or Latino" value={s.eeo.hispanicLatino} options={HISPANIC_LATINO} labels={YES_NO_DECLINE} onChange={(v) => { setEeo({ hispanicLatino: v ?? 'decline' }); }} />
        <Select label="Race" value={s.eeo.race} options={RACE} labels={RACE_LABEL} onChange={(v) => { setEeo({ race: v ?? 'decline' }); }} />
        <Select label="Veteran status" value={s.eeo.veteran} options={VETERAN} labels={VETERAN_LABEL} onChange={(v) => { setEeo({ veteran: v ?? 'decline' }); }} />
        <Select label="Disability" value={s.eeo.disability} options={DISABILITY} labels={DISABILITY_LABEL} onChange={(v) => { setEeo({ disability: v ?? 'decline' }); }} />
      </div>
    </fieldset>
  );
}

/** Drops blank work-authorization rows before saving. */
export function cleanForSave(p: Preferences): Preferences {
  return { ...p, sensitive: { ...p.sensitive, workAuthorization: p.sensitive.workAuthorization.filter((w) => w.country.trim()).map((w) => ({ ...w, country: w.country.trim() })) } };
}

export function PreferencesEditor({ sections, saveLabel = 'Save preferences', onSaved }: { sections: readonly Section[]; saveLabel?: string; onSaved?: () => void }) {
  const [data, setData] = useState<PrefsData | null>(null);
  const [draft, setDraft] = useState<Preferences | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    send<PrefsData>({ type: 'PREFERENCES_GET' })
      .then((d) => {
        setData(d);
        setDraft(d.preferences);
      })
      .catch((err: unknown) => {
        setStatus({ ok: false, text: `Could not load your preferences: ${errorText(err)}` });
      });
  }, []);

  if (!draft || !data) {
    return status ? <p class="notice notice-error" role="alert">{status.text}</p> : <p class="muted" role="status">Loading…</p>;
  }
  const update: Update = (fn) => {
    setDraft((cur) => (cur ? fn(cur) : cur));
    setStatus(null);
  };
  const suggestions = data.titleSuggestions.filter((t) => !draft.titles.includes(t));

  const save = async (e: Event) => {
    e.preventDefault();
    setSaving(true);
    try {
      const saved = await send<Preferences>({ type: 'PREFERENCES_SAVE', preferences: cleanForSave(draft) });
      setDraft(saved);
      setStatus({ ok: true, text: 'Saved.' });
      onSaved?.();
    } catch (err) {
      setStatus({ ok: false, text: errorText(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form class="form prefs" onSubmit={(e) => void save(e)}>
      {sections.includes('target') && <TargetSection p={draft} update={update} suggestions={suggestions} />}
      {sections.includes('benefits') && <BenefitsSection p={draft} update={update} />}
      {sections.includes('companies') && <CompaniesSection p={draft} update={update} />}
      {sections.includes('sensitive') && <SensitiveSection p={draft} update={update} />}
      <div class="row">
        <button class="btn" type="submit" disabled={saving}>
          {saveLabel}
        </button>
        {status && (
          <span role={status.ok ? 'status' : 'alert'} class={status.ok ? 'muted' : 'notice notice-error'}>
            {status.text}
          </span>
        )}
      </div>
    </form>
  );
}

export function PreferencesView() {
  return (
    <>
      <p class="lead">What to look for, and the answers forms ask that only you can give.</p>
      <PreferencesEditor sections={['target', 'benefits', 'companies', 'sensitive']} />
      <p class="muted">
        Your saved answers to other application questions are on the <a href={legacyHref('qa')}>classic Q&A page</a>.
      </p>
    </>
  );
}
