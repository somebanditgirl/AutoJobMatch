import { describe, expect, it } from 'vitest';
import { isSensitiveField, matchKey, normalizeLabel } from '../../src/core/fill/dictionary';
import { isBlockedFieldName } from '../../src/core/fill/eligible';
import { fieldDescriptorSchema, type FieldDescriptor } from '../../src/core/fill/field';
import { chooseOption, findDecline, findYesNo, realOptions } from '../../src/core/fill/options';
import { matchQa, resolveField, type FillSources, type Resolution } from '../../src/core/fill/resolve';
import { defaultPreferences, type SensitiveAnswers } from '../../src/core/preferences/schema';
import type { Claim, ClaimData, ClaimStatus } from '../../src/core/profile/claims';

const NOW = Date.UTC(2026, 11, 20);

function field(patch: Partial<Omit<FieldDescriptor, 'hints'>> & { hints?: Partial<FieldDescriptor['hints']> } = {}): FieldDescriptor {
  const { hints, ...rest } = patch;
  return {
    id: 'f1',
    kind: 'text',
    label: '',
    required: false,
    options: [],
    maxLength: null,
    ...rest,
    hints: { name: '', id: '', autocomplete: '', automationId: '', placeholder: '', accept: '', ...hints },
  };
}

let n = 0;
function claim(data: ClaimData, status: ClaimStatus = 'confirmed'): Claim {
  n++;
  return { id: `c${String(n)}`, status, source: 'resume_parse', sourceResumeIds: [], data, createdAt: 0, updatedAt: 0 };
}
const role = (company: string, title: string, start: string, end: string, status: ClaimStatus = 'confirmed') =>
  claim({ kind: 'role', company, title, location: '', dates: { raw: '', start, end } }, status);

// Invented person (AGENTS §9).
function sources(patch: Partial<FillSources> = {}, sensitive: Partial<SensitiveAnswers> = {}): FillSources {
  const p = defaultPreferences();
  return {
    contact: { name: 'Sam Q Example', email: 'sam@example.com', phone: '+1 555 0100', location: 'Austin, TX', linkedin: 'https://linkedin.com/in/sam-example', website: 'https://sam.example', github: 'https://github.com/sam-example' },
    claims: [],
    sensitive: { ...p.sensitive, ...sensitive },
    salary: p.salary,
    qa: [],
    now: NOW,
    ...patch,
  };
}

const filled = (r: Resolution) => (r.status === 'filled' ? r.value : null);
const reason = (r: Resolution) => (r.status === 'needs_user' ? r.reason : null);

describe('field descriptor schema', () => {
  it('fills defaults and rejects unknown kinds', () => {
    expect(fieldDescriptorSchema.parse({ id: 'a', kind: 'text' })).toMatchObject({ label: '', options: [], required: false, maxLength: null });
    expect(fieldDescriptorSchema.safeParse({ id: 'a', kind: 'script' }).success).toBe(false);
  });
});

describe('dictionary', () => {
  it('reads autocomplete first, then sensitive labels, attributes and labels', () => {
    expect(matchKey(field({ hints: { autocomplete: 'section-x given-name' } }))).toMatchObject({ key: 'first_name', via: 'autocomplete' });
    expect(matchKey(field({ label: 'Will you require visa sponsorship?', hints: { name: 'firstName' } }))?.key).toBe('sponsorship');
    expect(matchKey(field({ hints: { name: '_systemfield_email' } }))).toMatchObject({ key: 'email', via: 'attribute' });
    expect(matchKey(field({ hints: { name: 'urls[LinkedIn]' } }))?.key).toBe('linkedin');
    expect(matchKey(field({ hints: { name: 'eeo[gender]' } }))?.key).toBe('gender');
    expect(matchKey(field({ label: 'Legal first name *' }))).toMatchObject({ key: 'first_name', via: 'label' });
    expect(matchKey(field({ label: 'How did you hear about us?' }))).toBeNull();
  });

  it('matches uploads only to file inputs', () => {
    expect(matchKey(field({ label: 'Resume/CV', kind: 'file' }))?.key).toBe('resume');
    expect(matchKey(field({ label: 'Paste your resume', kind: 'textarea' }))).toBeNull();
  });

  it('flags sensitive fields by label, attribute or autocomplete', () => {
    expect(isSensitiveField(field({ label: 'Are you a protected veteran?' }))).toBe(true);
    expect(isSensitiveField(field({ label: 'Question 4', hints: { name: 'eeo_survey' } }))).toBe(true);
    expect(isSensitiveField(field({ hints: { autocomplete: 'bday' } }))).toBe(true);
    expect(isSensitiveField(field({ label: 'Why this company?' }))).toBe(false);
  });

  it('normalizes required markers', () => {
    expect(normalizeLabel('  Email ✱ (required)')).toBe('email');
  });
});

describe('eligible field names', () => {
  it('blocks bot traps and CAPTCHA fields but allows Ashby system fields', () => {
    expect(isBlockedFieldName('g-recaptcha-response')).toBe(true);
    expect(isBlockedFieldName('h-captcha-response')).toBe(true);
    expect(isBlockedFieldName('_systemfield_name')).toBe(false);
    expect(isBlockedFieldName('first_name')).toBe(false);
  });
});

describe('options', () => {
  it('drops placeholders and finds decline and yes/no options', () => {
    expect(realOptions(['Select ...', 'Yes', 'No'])).toEqual(['Yes', 'No']);
    expect(findDecline(['Male', 'Female', "I don't wish to answer"])).toBe("I don't wish to answer");
    expect(findDecline(['Yes', 'No'])).toBeNull();
    expect(findYesNo(['Yes, I am authorized', 'No, I am not'], true)).toBe('Yes, I am authorized');
    expect(findYesNo(['Yes, I am authorized', 'No, I am not'], false)).toBe('No, I am not');
    expect(findYesNo(['Maybe', 'Later'], true)).toBeNull();
  });

  it('matches number ranges and whole words, and never guesses', () => {
    const years = ['Less than 1 year', '1-2 years', '3-5 years', '10+ years'];
    expect(chooseOption(years, { kind: 'number', value: 4 })).toBe('3-5 years');
    expect(chooseOption(years, { kind: 'number', value: 12 })).toBe('10+ years');
    expect(chooseOption(years, { kind: 'number', value: 0 })).toBe('Less than 1 year');
    expect(chooseOption(years, { kind: 'number', value: 7 })).toBeNull();
    expect(chooseOption(['Woman', 'Man'], { kind: 'choice', synonyms: ['man'] })).toBe('Man');
    expect(chooseOption(['Female'], { kind: 'choice', synonyms: ['male'] })).toBeNull();
    expect(chooseOption(['Austin', 'Boston'], { kind: 'text', text: 'Denver' })).toBeNull();
  });
});

describe('resolveField: profile values', () => {
  it('fills contact fields from the contact details', () => {
    const src = sources();
    expect(filled(resolveField(field({ label: 'First name' }), src))).toBe('Sam');
    expect(filled(resolveField(field({ label: 'Last name' }), src))).toBe('Q Example');
    expect(filled(resolveField(field({ hints: { autocomplete: 'email' } }), src))).toBe('sam@example.com');
    expect(filled(resolveField(field({ label: 'City' }), src))).toBe('Austin');
    const r = resolveField(field({ label: 'LinkedIn Profile' }), src);
    expect(r).toMatchObject({ status: 'filled', source: 'profile', confidence: 0.85 });
  });

  it('uses confirmed claims only for current role, school and years', () => {
    const claims = [
      role('Acme', 'Engineer', '2018-01', '2021-01'),
      role('Globex', 'Senior Engineer', '2021-02', 'present'),
      role('Initech', 'Staff Engineer', '2024-01', 'present', 'proposed'),
      claim({ kind: 'education', school: 'State University', degree: 'BS Computer Science', dates: { raw: '', start: '2014', end: '2018' }, details: '' }),
    ];
    const src = sources({ claims });
    expect(filled(resolveField(field({ label: 'Current company' }), src))).toBe('Globex');
    expect(filled(resolveField(field({ label: 'Current title' }), src))).toBe('Senior Engineer');
    expect(filled(resolveField(field({ label: 'School' }), src))).toBe('State University');
    expect(filled(resolveField(field({ label: 'Years of experience' }), src))).toBe('9');
    expect(filled(resolveField(field({ kind: 'radio', label: 'Years of experience', options: ['0-2', '3-5', '6-9', '10+'] }), src))).toBe('6-9');
  });

  it('leaves a field unresolved rather than filling a proposed claim', () => {
    const src = sources({ claims: [role('Initech', 'Staff Engineer', '2024-01', 'present', 'proposed')] });
    expect(resolveField(field({ label: 'Current company' }), src).status).toBe('unresolved');
  });

  it('does not fill text longer than maxLength', () => {
    expect(resolveField(field({ label: 'Email', maxLength: 5 }), sources()).status).toBe('unresolved');
  });

  it('sends uploads, consent boxes and signatures to the user', () => {
    expect(reason(resolveField(field({ kind: 'file', label: 'Resume' }), sources()))).toBe('upload');
    expect(reason(resolveField(field({ kind: 'checkbox', label: 'I agree to the privacy policy' }), sources()))).toBe('consent');
    expect(reason(resolveField(field({ label: 'Your name (signature)' }), sources()))).toBe('consent');
    expect(reason(resolveField(field({ label: 'Date', hints: { name: 'eeo[disabilitySignatureDate]' } }), sources()))).toBe('consent');
  });
});

describe('resolveField: sensitive answers (Hard Rule 3)', () => {
  it('blocks an unanswered sensitive question instead of guessing', () => {
    for (const label of ['Will you require sponsorship?', 'Are you authorized to work in the US?', 'Have you been convicted of a felony?', 'Desired salary', 'Are you willing to relocate?']) {
      const r = resolveField(field({ label }), sources());
      expect(r).toMatchObject({ status: 'needs_user', reason: 'unanswered_sensitive', sensitive: true });
    }
  });

  it('fills sponsorship and criminal history from Preferences', () => {
    const src = sources({}, { sponsorship: 'no', criminalHistory: 'no' });
    const r = resolveField(field({ kind: 'select', label: 'Will you now or in the future require sponsorship?', options: ['Select', 'Yes', 'No'] }), src);
    expect(r).toMatchObject({ status: 'filled', value: 'No', source: 'preferences' });
    expect(filled(resolveField(field({ label: 'Have you been convicted of a crime?' }), src))).toBe('No');
  });

  it('inverts "without sponsorship" questions', () => {
    const yn = ['Yes', 'No'];
    const label = 'Are you able to work in the United States without sponsorship?';
    const us = [{ country: 'United States', authorized: 'yes' as const }];
    expect(filled(resolveField(field({ kind: 'radio', label, options: yn }), sources({}, { sponsorship: 'no', workAuthorization: us })))).toBe('Yes');
    expect(filled(resolveField(field({ kind: 'radio', label, options: yn }), sources({}, { sponsorship: 'yes', workAuthorization: us })))).toBe('No');
    expect(filled(resolveField(field({ kind: 'radio', label: 'Can you work without requiring visa sponsorship?', options: yn }), sources({}, { sponsorship: 'no' })))).toBe('Yes');
    expect(filled(resolveField(field({ kind: 'radio', label, options: yn }), sources({}, { sponsorship: 'no', workAuthorization: [{ country: 'United States', authorized: 'no' }] })))).toBe('No');
    expect(reason(resolveField(field({ kind: 'radio', label, options: yn }), sources()))).toBe('unanswered_sensitive');
  });

  it('answers work authorization for the country asked about', () => {
    const src = sources({}, { workAuthorization: [{ country: 'United States', authorized: 'yes' }, { country: 'Canada', authorized: 'no' }] });
    const yn = ['Yes', 'No'];
    expect(filled(resolveField(field({ kind: 'radio', label: 'Are you legally authorized to work in the U.S.?', options: yn }), src))).toBe('Yes');
    expect(filled(resolveField(field({ kind: 'radio', label: 'Are you authorized to work in Canada?', options: yn }), src))).toBe('No');
    expect(reason(resolveField(field({ kind: 'radio', label: 'Are you authorized to work in Germany?', options: yn }), src))).toBe('unanswered_sensitive');
    // "work for us" is not the United States, and two countries means no single answer.
    expect(reason(resolveField(field({ kind: 'radio', label: 'Are you eligible to work for us?', options: yn }), src))).toBe('unanswered_sensitive');
  });

  it('uses a single country only when the question names no place', () => {
    const src = sources({}, { workAuthorization: [{ country: 'United States', authorized: 'yes' }] });
    expect(filled(resolveField(field({ label: 'Are you legally eligible to work for any employer?' }), src))).toBe('Yes');
    expect(reason(resolveField(field({ label: 'Are you authorized to work in Germany?' }), src))).toBe('unanswered_sensitive');
  });

  it('leaves "depends" relocation to the user', () => {
    expect(reason(resolveField(field({ label: 'Are you open to relocating?' }), sources({}, { relocation: 'depends' })))).toBe('unanswered_sensitive');
    expect(filled(resolveField(field({ label: 'Are you open to relocating?' }), sources({}, { relocation: 'yes' })))).toBe('Yes');
  });

  it('fills salary from the target', () => {
    const src = sources({ salary: { ...defaultPreferences().salary, target: 150000 } });
    expect(filled(resolveField(field({ label: 'Expected salary' }), src))).toBe('150000');
  });

  it('declines EEO questions by default and fills the user\'s own answers', () => {
    const gender = field({ kind: 'select', label: 'Gender', options: ['Select', 'Male', 'Female', 'Decline to self-identify'] });
    expect(filled(resolveField(gender, sources()))).toBe('Decline to self-identify');
    const eeo = { ...defaultPreferences().sensitive.eeo, gender: 'female' as const, veteran: 'not_veteran' as const };
    expect(filled(resolveField(gender, sources({}, { eeo })))).toBe('Female');
    const vet = field({ kind: 'select', label: 'Veteran status', options: ['I am a protected veteran', 'I am not a protected veteran', 'Decline'] });
    expect(filled(resolveField(vet, sources({}, { eeo })))).toBe('I am not a protected veteran');
  });

  it('asks the user when the form offers no matching or decline option', () => {
    const r = resolveField(field({ kind: 'select', label: 'Gender', options: ['Male', 'Female'] }), sources());
    expect(reason(r)).toBe('no_matching_option');
  });

  it('declines pronouns and orientation, and never fills a date of birth', () => {
    expect(filled(resolveField(field({ kind: 'radio', label: 'Pronouns', options: ['He/him', 'She/her', 'I prefer not to answer'] }), sources()))).toBe('I prefer not to answer');
    expect(reason(resolveField(field({ label: 'Date of birth' }), sources()))).toBe('personal');
  });

  it('never fills a sensitive-looking field from the Q&A bank', () => {
    const src = sources({ qa: [{ question: 'EEO survey question 3', answer: 'Yes' }] });
    const r = resolveField(field({ label: 'EEO survey question 3', hints: { name: 'eeo_q3' } }), src);
    expect(r).toMatchObject({ status: 'needs_user', sensitive: true });
  });
});

describe('Q&A bank', () => {
  const qa = [
    { question: 'How did you hear about this job?', answer: 'Company website' },
    { question: 'Why are you interested in distributed systems engineering?', answer: 'I like hard problems.' },
  ];

  it('matches exact, near and overlapping questions with falling confidence', () => {
    expect(matchQa('How did you hear about this job?', qa)?.confidence).toBe(0.95);
    expect(matchQa('How did you hear about this job', qa)?.confidence).toBe(0.95);
    expect(matchQa('Please tell us: how did you hear about this job?', qa)?.confidence).toBe(0.85);
    expect(matchQa('What interests you about distributed systems engineering here?', qa)?.confidence).toBe(0.7);
    expect(matchQa('Favourite colour?', qa)).toBeNull();
  });

  it('fills an ordinary question from the user\'s answer', () => {
    expect(resolveField(field({ label: 'How did you hear about this job?' }), sources({ qa }))).toMatchObject({ status: 'filled', source: 'qa', value: 'Company website' });
  });
});
