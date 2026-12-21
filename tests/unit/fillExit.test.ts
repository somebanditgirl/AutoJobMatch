// @vitest-environment happy-dom
// Phase 4 exit check (PROJECT_PLAN P4): on the Greenhouse, Lever and Ashby
// fixture forms, ≥95% of required fields are resolved deterministically or
// with high confidence, and every sensitive field's value comes only from
// the user's own answers (Preferences → Sensitive answers).
//
// "Resolved" for a required field means one of:
// - filled from the user's data with confidence ≥ 0.85, or
// - routed to the user by rule, with no guess: file uploads (attached from
//   the tailored-resume step, P5) and consent/acknowledgement boxes the
//   user must tick themselves.
// Unresolved fields (which would go to the AI) and sensitive questions left
// unanswered count against it.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { createFillApi } from '../../src/content/fill/index';
import { isSensitiveField, isSensitiveKey } from '../../src/core/fill/dictionary';
import { resolveFields, type FillSources, type Resolution } from '../../src/core/fill/resolve';
import { defaultPreferences } from '../../src/core/preferences/schema';
import type { Claim, ClaimData } from '../../src/core/profile/claims';

function load(html: string): void {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  document.body.replaceChildren(...Array.from(doc.body.childNodes).map((n) => document.importNode(n, true)));
}

afterEach(() => {
  document.body.replaceChildren();
});

let n = 0;
const claim = (data: ClaimData): Claim => ({ id: `c${String(++n)}`, status: 'confirmed', source: 'user_entry', sourceResumeIds: [], data, createdAt: 0, updatedAt: 0 });

// An invented candidate who has finished onboarding (AGENTS §9).
function profile(): FillSources {
  const p = defaultPreferences();
  return {
    contact: { name: 'Sam Example', email: 'sam@example.com', phone: '+1 555 0100', location: 'Austin, TX', linkedin: 'https://linkedin.com/in/sam-example', website: 'https://sam.example', github: 'https://github.com/sam-example' },
    claims: [
      claim({ kind: 'role', company: 'Globex', title: 'Senior Engineer', location: '', dates: { raw: '', start: '2019-03', end: 'present' } }),
      claim({ kind: 'role', company: 'Acme', title: 'Engineer', location: '', dates: { raw: '', start: '2016-06', end: '2019-02' } }),
      claim({ kind: 'education', school: 'State University', degree: 'BS Computer Science', dates: { raw: '', start: '2012', end: '2016' }, details: '' }),
    ],
    sensitive: { ...p.sensitive, workAuthorization: [{ country: 'United States', authorized: 'yes' }], sponsorship: 'no', relocation: 'no', criminalHistory: 'no' },
    salary: { ...p.salary, target: 160000 },
    qa: [
      { question: 'How did you hear about this job?', answer: 'Company careers page' },
      { question: 'Why do you want to work here?', answer: 'I want to build developer tools at scale.' },
    ],
    now: Date.UTC(2026, 11, 20),
  };
}

const ROUTED_TO_USER = new Set(['upload', 'consent']);
const resolved = (r: Resolution) => (r.status === 'filled' && r.confidence >= 0.85) || (r.status === 'needs_user' && ROUTED_TO_USER.has(r.reason));

const FORMS = [
  { name: 'greenhouse', at: { hostname: 'job-boards.greenhouse.io', pathname: '/acme/jobs/1' } },
  { name: 'lever', at: { hostname: 'jobs.lever.co', pathname: '/acme/1/apply' } },
  { name: 'ashby', at: { hostname: 'jobs.ashbyhq.com', pathname: '/acme/1/application' } },
];

function run(name: string, at: { hostname: string; pathname: string }, src: FillSources) {
  load(readFileSync(`tests/fixtures/forms/${name}.html`, 'utf8'));
  const { fields } = createFillApi(document, at).detect();
  return { fields, res: resolveFields(fields, src) };
}

describe('Phase 4 exit: fixture forms', () => {
  it('resolves ≥95% of required fields across the three ATSs', () => {
    let total = 0;
    let ok = 0;
    const misses: string[] = [];
    for (const { name, at } of FORMS) {
      const { fields, res } = run(name, at, profile());
      fields.forEach((f, i) => {
        if (!f.required) return;
        const r = res[i];
        total++;
        if (r && resolved(r)) ok++;
        else misses.push(`${name}: ${f.label} (${r?.status ?? 'none'})`);
      });
    }
    expect(total).toBeGreaterThanOrEqual(20);
    expect(misses).toEqual([]);
    expect(ok / total).toBeGreaterThanOrEqual(0.95);
  });

  it('fills every sensitive field from Preferences only, never from Q&A or the profile', () => {
    // A Q&A bank that tries to answer sensitive questions differently: it must be ignored.
    const src = profile();
    src.qa = [...src.qa, { question: 'Will you now or in the future require sponsorship for employment visa status?', answer: 'Yes' }, { question: 'Gender', answer: 'Male' }];
    for (const { name, at } of FORMS) {
      const { fields, res } = run(name, at, src);
      fields.forEach((f, i) => {
        const r = res[i];
        if (!r || !(isSensitiveField(f) || isSensitiveKey(r.key))) return;
        if (r.status === 'filled') expect(r.source, `${name}: ${f.label}`).toBe('preferences');
        else expect(r.status, `${name}: ${f.label}`).toBe('needs_user');
      });
    }
  });

  it('leaves sensitive questions to the user when Preferences has no answer', () => {
    const src = profile();
    src.sensitive = defaultPreferences().sensitive;
    src.salary = defaultPreferences().salary;
    for (const { name, at } of FORMS) {
      const { fields, res } = run(name, at, src);
      fields.forEach((f, i) => {
        const r = res[i];
        if (!r || !isSensitiveKey(r.key) || /^(gender|race|veteran|disability|hispanic_latino|pronouns|gender_identity|sexual_orientation)$/.test(r.key)) return;
        expect(r, `${name}: ${f.label}`).toMatchObject({ status: 'needs_user', reason: 'unanswered_sensitive' });
      });
    }
  });
});
