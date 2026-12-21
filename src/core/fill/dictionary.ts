// The field dictionary (P4.2): which canonical key a form field asks for,
// and how sure we are. Deterministic; no model sees a field the dictionary
// resolves (AGENTS §5.4 "rules first").
//
// Order of evidence (AGENTS §5.5): the `autocomplete` token, then stable
// attributes (name, id, data-automation-id), then the label. Sensitive keys
// (Hard Rule 3) are checked before ordinary ones, so "Are you authorized to
// work in New York?" is a work-authorization question, not a city.
//
// isSensitiveField() is deliberately broader than the keys: anything that
// looks like a Hard Rule 3 question is kept from the model even when the
// dictionary can't say which key it is.
import type { FieldDescriptor } from './kinds';

export const SENSITIVE_KEYS = [
  'work_authorization',
  'sponsorship',
  'relocation',
  'criminal_history',
  'salary',
  'gender',
  'gender_identity',
  'sexual_orientation',
  'pronouns',
  'race',
  'hispanic_latino',
  'veteran',
  'disability',
  'date_of_birth',
] as const;
export type SensitiveKey = (typeof SENSITIVE_KEYS)[number];

export const PROFILE_KEYS = [
  'first_name',
  'last_name',
  'full_name',
  'preferred_name',
  'email',
  'phone',
  'city',
  'location',
  'linkedin',
  'github',
  'website',
  'current_company',
  'current_title',
  'school',
  'degree',
  'years_experience',
  'resume',
  'cover_letter',
] as const;
export type ProfileKey = (typeof PROFILE_KEYS)[number];

export type FieldKey = SensitiveKey | ProfileKey;

export function isSensitiveKey(key: FieldKey | null): key is SensitiveKey {
  return key !== null && (SENSITIVE_KEYS as readonly string[]).includes(key);
}

export type MatchVia = 'autocomplete' | 'attribute' | 'label';

export interface KeyMatch {
  key: FieldKey;
  /** 0–1: how sure the dictionary is that the field asks for `key`. */
  confidence: number;
  via: MatchVia;
}

export const CONFIDENCE: Record<MatchVia, number> = { autocomplete: 0.98, attribute: 0.92, label: 0.85 };

const AUTOCOMPLETE: Record<string, FieldKey> = {
  'given-name': 'first_name',
  'family-name': 'last_name',
  name: 'full_name',
  nickname: 'preferred_name',
  email: 'email',
  tel: 'phone',
  'tel-national': 'phone',
  'address-level2': 'city',
  organization: 'current_company',
  'organization-title': 'current_title',
  url: 'website',
  sex: 'gender',
  bday: 'date_of_birth',
};

// Attribute names, with separators and camelCase turned into spaces.
const ATTRIBUTE: [FieldKey, RegExp][] = [
  ['first_name', /^(first name|firstname|fname|given name|systemfield first name)$/],
  ['last_name', /^(last name|lastname|lname|surname|family name|systemfield last name)$/],
  ['full_name', /^(name|full name|fullname|candidate name|systemfield name)$/],
  ['preferred_name', /^(preferred name|preferred first name)$/],
  ['email', /^(email|e mail|email address|systemfield email)$/],
  ['phone', /^(phone|phone number|mobile|telephone|systemfield phone)$/],
  ['location', /^(location|candidate location|systemfield location)$/],
  ['city', /^(city)$/],
  ['linkedin', /\blinked ?in\b/],
  ['github', /\bgit ?hub\b/],
  ['website', /^(website|portfolio|personal website|urls portfolio|urls other)$/],
  ['current_company', /^(org|company|current company|employer)$/],
  ['resume', /^(resume|cv|systemfield resume)$/],
  ['cover_letter', /^(cover letter|coverletter)$/],
  ['gender', /\beeo gender\b|^gender$/],
  ['race', /\beeo race\b|^(race|ethnicity)$/],
  ['veteran', /\beeo veteran\b|^veteran( status)?$/],
  ['disability', /\beeo disability\b|^disability( status)?$/],
];

// Labels, lower-cased. Sensitive keys first.
const SENSITIVE_LABELS: [SensitiveKey, RegExp][] = [
  ['sponsorship', /\b(sponsor|sponsorship|h-?1b|visa status)\b/],
  ['work_authorization', /\b(authori[sz]ed|authori[sz]ation|eligible|eligibility|legally (able|permitted)|right to work|work permit|citizenship|citizen)\b/],
  ['criminal_history', /\b(convicted|conviction|criminal|felony|misdemeanou?r|background check)\b/],
  ['salary', /\b(salary|compensation|pay (expectation|requirement)|desired pay|expected pay|rate expectation|hourly rate|ctc)\b/],
  ['relocation', /\b(relocat\w*|willing to move|open to moving)\b/],
  ['gender_identity', /\b(gender identity|transgender|cisgender)\b/],
  ['sexual_orientation', /\b(sexual orientation|heterosexual|lgbt\w*)\b/],
  ['pronouns', /\bpronouns?\b/],
  ['hispanic_latino', /\b(hispanic|latin[oax]|latine)\b/],
  ['race', /\b(race|racial|ethnicity|ethnic)\b/],
  ['gender', /\b(gender|sex)\b/],
  ['veteran', /\b(veteran|military|armed forces|protected veteran)\b/],
  ['disability', /\b(disabilit\w*|handicap\w*|impairment)\b/],
  ['date_of_birth', /\b(date of birth|birth ?date|birthday|dob|your age|how old)\b/],
];

const PROFILE_LABELS: [ProfileKey, RegExp][] = [
  ['preferred_name', /^(preferred (first )?name|nickname)\b/],
  ['first_name', /^(legal )?(first|given) name\b/],
  ['last_name', /^(legal )?(last|family) name\b|^surname\b/],
  ['full_name', /^(legal )?(full )?name\b|^your name\b/],
  ['email', /\be-?mail\b/],
  ['phone', /\b(phone|mobile|cell|telephone)\b/],
  ['linkedin', /\blinked ?in\b/],
  ['github', /\bgit ?hub\b/],
  ['website', /\b(website|portfolio|personal (site|url))\b/],
  ['current_company', /^(current|most recent) (company|employer)\b|^(company|employer)$/],
  ['current_title', /^(current|most recent) (job )?(title|role|position)\b/],
  ['school', /^(school|university|college|institution)( name)?\b|most recent school/],
  ['degree', /^(degree|highest (level of )?education|education level)\b/],
  ['years_experience', /^(total )?years of (professional |relevant |work )?experience\??$|^how many years of (professional |work )?experience do you have\??$/],
  ['resume', /\b(resume|résumé|cv)\b/],
  ['cover_letter', /\bcover letter\b/],
  ['city', /^(current )?city\b/],
  ['location', /^(current )?location\b|^where are you (currently )?(located|based)\b/],
];

function attrWords(s: string): string {
  return s
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_\-[\].:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function normalizeLabel(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/[*✱]+/g, ' ')
    .replace(/\(required\)|\(optional\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** True when the field looks like any Hard Rule 3 question, whatever its key. Such fields never go to a model. */
export function isSensitiveField(field: Pick<FieldDescriptor, 'label' | 'hints'>): boolean {
  const label = normalizeLabel(field.label);
  if (SENSITIVE_LABELS.some(([, re]) => re.test(label))) return true;
  const attrs = [field.hints.name, field.hints.id, field.hints.automationId].map(attrWords).join(' ');
  if (/\b(eeo|eeoc|ofccp|gender|race|ethnicity|veteran|disability|sponsor\w*|visa|authori[sz]\w*|salary|compensation|criminal|relocat\w*)\b/.test(attrs)) return true;
  const ac = field.hints.autocomplete.toLowerCase();
  return ac === 'sex' || ac === 'bday';
}

/** The key a field asks for, or null when the dictionary doesn't know it. */
export function matchKey(field: Pick<FieldDescriptor, 'label' | 'hints' | 'kind'>): KeyMatch | null {
  const ac = field.hints.autocomplete.toLowerCase().split(/\s+/).pop() ?? '';
  const fromAc = AUTOCOMPLETE[ac];
  if (fromAc) return { key: fromAc, confidence: CONFIDENCE.autocomplete, via: 'autocomplete' };

  const label = normalizeLabel(field.label);
  // A sensitive label wins over an ordinary attribute ("name=question_123").
  for (const [key, re] of SENSITIVE_LABELS) if (re.test(label)) return { key, confidence: CONFIDENCE.label, via: 'label' };

  for (const raw of [field.hints.name, field.hints.id, field.hints.automationId]) {
    const words = attrWords(raw);
    if (!words) continue;
    for (const [key, re] of ATTRIBUTE) if (re.test(words)) return { key, confidence: CONFIDENCE.attribute, via: 'attribute' };
  }

  for (const [key, re] of PROFILE_LABELS) {
    if (!re.test(label)) continue;
    // Uploads only match file inputs, and file inputs only match uploads.
    if ((key === 'resume' || key === 'cover_letter') !== (field.kind === 'file')) continue;
    return { key, confidence: CONFIDENCE.label, via: 'label' };
  }
  return null;
}
