// Deciding each field's value (P4.2). Pure: the service worker gathers the
// sources and the content script gets back only the values for the fields it
// asked about (Hard Rule 7).
//
// Sources, and what each may answer:
// - Contact details from the default resume (identity, contact, links).
// - Confirmed claims only (Hard Rule 2): current company and title, school,
//   degree, total years of experience.
// - Preferences → Sensitive answers, the only source for Hard Rule 3
//   questions. Unanswered → `needs_user` (a blocker, §6.3), never guessed.
//   EEO answers default to "decline" in Preferences, so they always have one.
// - The Q&A bank: answers the user wrote, for ordinary questions only.
// Anything else is `unresolved`, and may go to the model unless it looks
// sensitive, in which case it is `needs_user`.
import type { Claim } from '../profile/claims';
import type { Preferences, SensitiveAnswers } from '../preferences/schema';
import { buildProfileIndex } from '../scoring/rubric';
import { isSensitiveField, isSensitiveKey, matchKey, normalizeLabel, type FieldKey, type KeyMatch } from './dictionary';
import { OPTION_KINDS, type FieldDescriptor } from './kinds';
import { chooseOption, type Answer } from './options';

export interface FillContact {
  name: string;
  email: string;
  phone: string;
  location: string;
  linkedin: string;
  website: string;
  github: string;
}

export interface FillSources {
  contact: FillContact;
  claims: readonly Claim[];
  sensitive: SensitiveAnswers;
  salary: Preferences['salary'];
  /** The user's own Q&A answers (accepted ones; suggestions excluded). */
  qa: readonly { question: string; answer: string }[];
  now: number;
}

export type FillSource = 'profile' | 'preferences' | 'qa';
export type NeedsReason = 'unanswered_sensitive' | 'no_matching_option' | 'upload' | 'personal' | 'consent';

export type Resolution =
  | { id: string; status: 'filled'; key: FieldKey | null; value: string; confidence: number; source: FillSource }
  | { id: string; status: 'needs_user'; key: FieldKey | null; reason: NeedsReason; sensitive: boolean }
  | { id: string; status: 'unresolved'; key: FieldKey | null };

// ── Values from the sources ───────────────────────────────────────────────

interface Value {
  answer: Answer;
  source: FillSource;
}

const text = (t: string, source: FillSource): Value | null => (t.trim() ? { answer: { kind: 'text', text: t.trim() }, source } : null);

function confirmed(claims: readonly Claim[]): Claim[] {
  return claims.filter((c) => c.status === 'confirmed');
}

function endKey(end: string | null): string {
  return end === 'present' ? '9999' : (end ?? '');
}

function currentRole(claims: readonly Claim[]): { company: string; title: string } | null {
  let best: { company: string; title: string; end: string; start: string } | null = null;
  for (const c of confirmed(claims)) {
    if (c.data.kind !== 'role') continue;
    const end = endKey(c.data.dates.end);
    const start = c.data.dates.start ?? '';
    if (!best || end > best.end || (end === best.end && start > best.start)) best = { company: c.data.company, title: c.data.title, end, start };
  }
  return best;
}

function latestEducation(claims: readonly Claim[]): { school: string; degree: string } | null {
  let best: { school: string; degree: string; end: string } | null = null;
  for (const c of confirmed(claims)) {
    if (c.data.kind !== 'education') continue;
    const end = endKey(c.data.dates.end);
    if (!best || end > best.end) best = { school: c.data.school, degree: c.data.degree, end };
  }
  return best;
}

const YES_NO_TEXT = (yes: boolean) => (yes ? 'Yes' : 'No');

// "US" only in capitals, so "work for us" isn't the United States.
const isUs = (s: string) => /\b(united states|america)\b/i.test(s) || /\b(U\.S\.(A\.?)?|USA|US)(?![A-Za-z])/.test(s);

/** The country a work-authorization question is about, from the user's own list. */
function authorizationFor(label: string, list: SensitiveAnswers['workAuthorization']): boolean | null {
  const l = label.toLowerCase();
  for (const entry of list) {
    const c = entry.country.toLowerCase();
    if (l.includes(c) || (isUs(entry.country) && isUs(label))) return entry.authorized === 'yes';
  }
  // No country named ("…for any employer?"): only answer when the user gave exactly one.
  const namesPlace = /\b(in|within) (the )?[A-Z][a-z]+/.test(label);
  if (list.length === 1 && !namesPlace) return list[0]?.authorized === 'yes';
  return null;
}

const WITHOUT_SPONSORSHIP = /\bwithout (the )?(need (for|of) |needing |requiring |requirement (for|of) )?(any |a |an )?(current or future |future )?(visa |employer |employment |immigration )?sponsor/i;

const GENDER: Record<string, string[]> = { male: ['male', 'man'], female: ['female', 'woman'], non_binary: ['non binary', 'nonbinary', 'non-binary', 'genderqueer'] };
const RACE: Record<string, string[]> = {
  american_indian_alaska_native: ['american indian', 'alaska native', 'native american', 'indigenous'],
  asian: ['asian'],
  black: ['black', 'african american'],
  native_hawaiian_pacific_islander: ['native hawaiian', 'pacific islander'],
  white: ['white', 'caucasian'],
  two_or_more: ['two or more', 'multiracial', 'mixed race'],
};
const VETERAN: Record<string, string[]> = {
  not_veteran: ['i am not a protected veteran', 'not a protected veteran', 'not a veteran', 'i am not a veteran', 'no'],
  protected_veteran: ['i identify as one or more of the classifications of protected veteran', 'protected veteran', 'i am a protected veteran', 'i am a veteran', 'yes'],
};
const DISABILITY: Record<string, string[]> = {
  yes: ['yes i have a disability', 'i have a disability', 'yes'],
  no: ['no i do not have a disability', 'i do not have a disability', 'no'],
};

function eeo(value: string, table: Record<string, string[]>): Value {
  if (value === 'decline') return { answer: { kind: 'decline' }, source: 'preferences' };
  return { answer: { kind: 'choice', synonyms: table[value] ?? [value] }, source: 'preferences' };
}

/** A sensitive key's value: from Preferences only. Null = the user hasn't answered. */
function sensitiveValue(key: FieldKey, field: FieldDescriptor, src: FillSources): Value | null | 'personal' {
  const s = src.sensitive;
  const yn = (v: 'yes' | 'no' | null): Value | null => (v === null ? null : { answer: { kind: 'yesno', yes: v === 'yes' }, source: 'preferences' });
  switch (key) {
    case 'sponsorship': {
      if (s.sponsorship === null) return null;
      // "Can you work … without sponsorship?" asks the opposite: yes when no sponsorship is needed
      // (and the user hasn't said they lack authorization for the place named).
      if (WITHOUT_SPONSORSHIP.test(field.label)) {
        const ok = s.sponsorship === 'no' && authorizationFor(field.label, s.workAuthorization) !== false;
        return { answer: { kind: 'yesno', yes: ok }, source: 'preferences' };
      }
      return yn(s.sponsorship);
    }
    case 'work_authorization': {
      const a = authorizationFor(field.label, s.workAuthorization);
      return a === null ? null : { answer: { kind: 'yesno', yes: a }, source: 'preferences' };
    }
    case 'relocation':
      return s.relocation === 'yes' || s.relocation === 'no' ? yn(s.relocation) : null;
    case 'criminal_history':
      return yn(s.criminalHistory);
    case 'salary': {
      const t = src.salary.target;
      return t === null ? null : { answer: { kind: 'number', value: t }, source: 'preferences' };
    }
    case 'gender':
      return eeo(s.eeo.gender, GENDER);
    case 'hispanic_latino':
      return s.eeo.hispanicLatino === 'decline' ? { answer: { kind: 'decline' }, source: 'preferences' } : yn(s.eeo.hispanicLatino);
    case 'race':
      return eeo(s.eeo.race, RACE);
    case 'veteran':
      return eeo(s.eeo.veteran, VETERAN);
    case 'disability':
      return eeo(s.eeo.disability, DISABILITY);
    case 'gender_identity':
    case 'sexual_orientation':
    case 'pronouns':
      // Not asked in Preferences: decline when the form offers it (AGENTS §3.3).
      return { answer: { kind: 'decline' }, source: 'preferences' };
    case 'date_of_birth':
      return 'personal';
    default:
      return null;
  }
}

function profileValue(key: FieldKey, src: FillSources): Value | null {
  const c = src.contact;
  const parts = c.name.trim().split(/\s+/).filter(Boolean);
  switch (key) {
    case 'first_name':
    case 'preferred_name':
      return text(parts[0] ?? '', 'profile');
    case 'last_name':
      return text(parts.slice(1).join(' '), 'profile');
    case 'full_name':
      return text(c.name, 'profile');
    case 'email':
      return text(c.email, 'profile');
    case 'phone':
      return text(c.phone, 'profile');
    case 'location':
      return text(c.location, 'profile');
    case 'city':
      return text(c.location.split(',')[0] ?? '', 'profile');
    case 'linkedin':
      return text(c.linkedin, 'profile');
    case 'github':
      return text(c.github, 'profile');
    case 'website':
      return text(c.website, 'profile');
    case 'current_company':
      return text(currentRole(src.claims)?.company ?? '', 'profile');
    case 'current_title':
      return text(currentRole(src.claims)?.title ?? '', 'profile');
    case 'school':
      return text(latestEducation(src.claims)?.school ?? '', 'profile');
    case 'degree':
      return text(latestEducation(src.claims)?.degree ?? '', 'profile');
    case 'years_experience': {
      const months = buildProfileIndex(confirmed(src.claims), src.now).months;
      return months > 0 ? { answer: { kind: 'number', value: Math.floor(months / 12) }, source: 'profile' } : null;
    }
    default:
      return null;
  }
}

// ── The Q&A bank ──────────────────────────────────────────────────────────

const STOP = new Set(['the', 'a', 'an', 'is', 'are', 'do', 'does', 'did', 'you', 'your', 'have', 'has', 'will', 'would', 'in', 'on', 'at', 'to', 'for', 'of', 'or', 'and', 'from', 'with', 'by', 'this', 'that', 'what', 'how', 'which', 'who', 'where', 'when', 'please', 'select', 'enter', 'provide', 'currently', 'now', 'not', 'been', 'being', 'most', 'any', 'if', 'can', 'may', 'need', 'order', 'job', 'posted']);

const words = (s: string) => normalizeLabel(s).split(/[\s,?/().:;!]+/).filter((w) => w.length > 2 && !STOP.has(w));

/** The user's own answer to the same question, with how sure the match is. */
export function matchQa(label: string, qa: FillSources['qa']): { answer: string; confidence: number } | null {
  const l = normalizeLabel(label).replace(/[?:]+$/, '');
  if (!l) return null;
  const usable = qa.filter((x) => x.answer.trim() !== '');
  const exact = usable.find((x) => normalizeLabel(x.question).replace(/[?:]+$/, '') === l);
  if (exact) return { answer: exact.answer.trim(), confidence: 0.95 };
  const near = usable.find((x) => {
    const q = normalizeLabel(x.question).replace(/[?:]+$/, '');
    return q.length < 60 && l.length < 60 && ((l.length >= 6 && q.includes(l)) || (q.length >= 6 && l.includes(q)));
  });
  if (near) return { answer: near.answer.trim(), confidence: 0.85 };
  const lw = words(l);
  if (l.length > 20 && lw.length >= 2) {
    const hit = usable.find((x) => {
      const qw = words(x.question);
      const overlap = qw.filter((w) => lw.includes(w)).length;
      return qw.length > 0 && overlap >= 2 && overlap >= Math.ceil(qw.length * 0.6);
    });
    if (hit) return { answer: hit.answer.trim(), confidence: 0.7 };
  }
  return null;
}

// ── Putting a value into a field ──────────────────────────────────────────

const CONSENT = /\b(i agree|agree to|consent|acknowledge|i certify|certify that|terms|privacy (policy|notice)|i understand|i confirm|attest)\b/i;
/** Signatures and their dates are the user's own act, on any kind of field. */
const SIGNATURE = /\bsignature\b|\bsign (here|below)\b/i;

/** The text or option to put in the field for `value`, or null when it doesn't fit. */
function render(field: FieldDescriptor, value: Value): string | null {
  const a = value.answer;
  if (OPTION_KINDS.includes(field.kind)) {
    // A combobox that lists no options until opened gets the text; the content script picks the option.
    if (field.kind === 'combobox' && field.options.length === 0) {
      if (a.kind === 'text') return a.text;
      if (a.kind === 'yesno') return YES_NO_TEXT(a.yes);
      if (a.kind === 'number') return String(a.value);
      return null;
    }
    return chooseOption(field.options, a);
  }
  if (field.kind === 'checkbox') return a.kind === 'yesno' ? YES_NO_TEXT(a.yes) : null;
  if (field.kind === 'file') return null;
  switch (a.kind) {
    case 'text':
      return field.maxLength !== null && a.text.length > field.maxLength ? null : a.text;
    case 'yesno':
      return YES_NO_TEXT(a.yes);
    case 'number':
      return String(a.value);
    case 'choice':
    case 'decline':
      return null;
  }
}

export function resolveField(field: FieldDescriptor, src: FillSources): Resolution {
  const match: KeyMatch | null = matchKey(field);
  const key = match?.key ?? null;
  const sensitive = isSensitiveKey(key) || isSensitiveField(field);
  const needs = (reason: NeedsReason): Resolution => ({ id: field.id, status: 'needs_user', key, reason, sensitive });

  if (field.kind === 'file') return needs('upload');
  if (field.kind === 'checkbox' && CONSENT.test(field.label)) return needs('consent');
  if (SIGNATURE.test(field.label) || SIGNATURE.test(`${field.hints.name} ${field.hints.id}`.replace(/([a-z])([A-Z])/g, '$1 $2'))) return needs('consent');

  if (match && isSensitiveKey(match.key)) {
    const v = sensitiveValue(match.key, field, src);
    if (v === 'personal') return needs('personal');
    if (!v) return needs('unanswered_sensitive');
    const out = render(field, v);
    // The form doesn't offer the user's answer (or a decline option): they choose.
    if (out === null) return needs('no_matching_option');
    return { id: field.id, status: 'filled', key, value: out, confidence: match.confidence, source: v.source };
  }
  // Looks sensitive but the dictionary can't tell which question: the user answers it.
  if (sensitive) return needs('unanswered_sensitive');

  if (match) {
    const v = profileValue(match.key, src);
    const out = v ? render(field, v) : null;
    if (v && out !== null) return { id: field.id, status: 'filled', key, value: out, confidence: match.confidence, source: v.source };
  }

  const qa = matchQa(field.label, src.qa);
  if (qa) {
    const out = render(field, { answer: { kind: 'text', text: qa.answer }, source: 'qa' });
    if (out !== null) return { id: field.id, status: 'filled', key, value: out, confidence: qa.confidence, source: 'qa' };
  }
  return { id: field.id, status: 'unresolved', key };
}

export function resolveFields(fields: readonly FieldDescriptor[], src: FillSources): Resolution[] {
  return fields.map((f) => resolveField(f, src));
}
