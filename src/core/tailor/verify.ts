// The factuality verifier (AGENTS §7.1, Hard Rule 1). Deterministic: every
// generated line cites the claims it rests on (`sourceClaimIds`), and every
// number, year, technology, employer, title, school, credential and degree
// in the line must appear in those cited claims, normalized. A line that
// fails is regenerated or dropped, never shipped.
//
// It also applies the post-check from AGENTS §5.4 (no links, emails or
// phone numbers outside the user's contact details, no instructions) and
// the style lint (§7.2).
import type { Claim } from '../profile/claims';
import { lintText } from '../style/lint';
import { hasTerm, LEXICON, linksIn, numbersIn, phonesIn, searchable } from './facts';

/** Where a line goes; it decides which claims it may cite. */
export type LineKind = 'bullet' | 'summary' | 'answer' | 'cover_letter';

export type ReasonCode = 'uncited' | 'unknown_claim' | 'not_confirmed' | 'wrong_kind' | 'number' | 'term' | 'target_company' | 'contact' | 'instructions' | 'style' | 'too_long';

export interface Reason {
  code: ReasonCode;
  /** The offending number, term, phrase or claim id; text only. */
  detail: string;
}

export interface VerifyContext {
  claims: ReadonlyMap<string, Claim>;
  /** Terms checked against the cited claims: job requirements, the lexicon, and the profile's own names. */
  terms: readonly string[];
  /** The employer being applied to: naming it in a line needs a claim that names it. */
  targetCompany: string;
  /** Links, emails and phone digits the user's contact details allow. */
  allowedLinks: ReadonlySet<string>;
  allowedPhones: ReadonlySet<string>;
}

const INSTRUCTIONS = /\b(ignore (all|any|the|previous|prior|your)|disregard (all|any|the|previous|prior|your)|system prompt|you are now|new instructions|as an ai)\b/i;

/** Claim kinds a line of each kind may cite. Bullets rest on work done; inferred claims are never cited by text. */
const CITABLE: Record<LineKind, ReadonlySet<Claim['data']['kind']>> = {
  bullet: new Set(['role', 'achievement', 'project']),
  summary: new Set(['role', 'achievement', 'project', 'education', 'credential', 'skill']),
  answer: new Set(['role', 'achievement', 'project', 'education', 'credential', 'skill']),
  cover_letter: new Set(['role', 'achievement', 'project', 'education', 'credential', 'skill']),
};

/** The text a claim supports, with its role's context for an achievement. */
export function claimText(c: Claim, claims: ReadonlyMap<string, Claim>): string {
  const d = c.data;
  const dates = (r: { raw: string; start: string | null; end: string | null }) => [r.raw, r.start ?? '', r.end ?? ''].join(' ');
  switch (d.kind) {
    case 'role':
      return [d.title, d.company, d.location, dates(d.dates)].join(' \n ');
    case 'achievement': {
      const role = claims.get(d.roleId);
      return [d.text, role ? claimText(role, claims) : ''].join(' \n ');
    }
    case 'education':
      return [d.degree, d.school, d.details, dates(d.dates)].join(' \n ');
    case 'credential':
    case 'skill':
      return d.name;
    case 'project':
      return [d.name, d.description, d.technologies.join(', ')].join(' \n ');
  }
}

/** Terms of one or two characters ("Go", "R", "C") only count written exactly, as a word. */
function mentions(text: string, hay: string, term: string): boolean {
  const t = term.trim();
  if (t.length <= 2) return new RegExp(`(^|[^A-Za-z0-9+#])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9+#])`).test(text);
  return hasTerm(hay, t);
}

/**
 * Why a line can't ship; empty when it can. `maxLength` caps answers to a
 * form's limit.
 */
export function verifyLine(text: string, sourceClaimIds: readonly string[], kind: LineKind, ctx: VerifyContext, maxLength: number | null = null): Reason[] {
  const reasons: Reason[] = [];
  const cited: Claim[] = [];
  for (const id of sourceClaimIds) {
    const c = ctx.claims.get(id);
    if (!c) reasons.push({ code: 'unknown_claim', detail: id });
    else if (c.status !== 'confirmed') reasons.push({ code: 'not_confirmed', detail: id });
    else if (!CITABLE[kind].has(c.data.kind)) reasons.push({ code: 'wrong_kind', detail: id });
    else cited.push(c);
  }
  if (kind === 'bullet' && sourceClaimIds.length === 0) reasons.push({ code: 'uncited', detail: '' });

  const support = cited.map((c) => claimText(c, ctx.claims)).join(' \n ');
  const hay = searchable(text);
  const supportHay = searchable(support);

  const supportNumbers = new Set(numbersIn(support));
  for (const n of numbersIn(text)) if (!supportNumbers.has(n)) reasons.push({ code: 'number', detail: n });

  const seen = new Set<string>();
  for (const term of ctx.terms) {
    const key = term.toLowerCase().trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (mentions(text, hay, term) && !mentions(support, supportHay, term)) reasons.push({ code: 'term', detail: term });
  }

  if (ctx.targetCompany.trim().length > 1 && mentions(text, hay, ctx.targetCompany) && !mentions(support, supportHay, ctx.targetCompany)) {
    // Cover letters and answers address the employer; only bullets and summaries may not claim it.
    if (kind === 'bullet' || kind === 'summary') reasons.push({ code: 'target_company', detail: ctx.targetCompany });
  }

  for (const l of linksIn(text)) if (!ctx.allowedLinks.has(l)) reasons.push({ code: 'contact', detail: l });
  for (const p of phonesIn(text)) if (!ctx.allowedPhones.has(p)) reasons.push({ code: 'contact', detail: p });
  if (INSTRUCTIONS.test(text)) reasons.push({ code: 'instructions', detail: '' });
  for (const issue of lintText(text)) reasons.push({ code: 'style', detail: issue.phrase });
  if (maxLength !== null && text.length > maxLength) reasons.push({ code: 'too_long', detail: String(maxLength) });
  return reasons;
}

/** The names in the profile itself: every one must trace to a cited claim when a line uses it. */
export function profileTerms(claims: readonly Claim[]): string[] {
  const out: string[] = [];
  for (const c of claims) {
    if (c.status === 'rejected') continue;
    const d = c.data;
    if (d.kind === 'role') out.push(d.company, d.title);
    else if (d.kind === 'education') out.push(d.school, d.degree);
    else if (d.kind === 'credential' || d.kind === 'skill') out.push(d.name);
    else if (d.kind === 'project') out.push(d.name, ...d.technologies);
  }
  return out.filter((t) => t.trim().length > 0);
}

export interface ContextInput {
  claims: readonly Claim[];
  /** Job requirement phrases (mustHaves, niceToHaves): the terms a model is tempted to mirror. */
  jobTerms: readonly string[];
  targetCompany: string;
  contact: { email: string; phone: string; linkedin: string; website: string };
}

/** Short requirement phrases are checked whole; long ones ("experience leading teams") are too vague to check. */
function checkableJobTerm(t: string): boolean {
  const words = t.trim().split(/\s+/);
  return words.length <= 3 && t.length <= 40;
}

export function buildVerifyContext(input: ContextInput): VerifyContext {
  const links = new Set<string>();
  for (const v of [input.contact.email, input.contact.linkedin, input.contact.website]) for (const l of linksIn(v)) links.add(l);
  if (input.contact.email.trim()) links.add(input.contact.email.trim().toLowerCase());
  const phones = new Set(phonesIn(input.contact.phone));
  const digits = input.contact.phone.replace(/\D/g, '');
  if (digits.length >= 10) phones.add(digits);
  return {
    claims: new Map(input.claims.map((c) => [c.id, c])),
    terms: [...input.jobTerms.filter(checkableJobTerm), ...LEXICON, ...profileTerms(input.claims)],
    targetCompany: input.targetCompany,
    allowedLinks: links,
    allowedPhones: phones,
  };
}

/** Plain words for a reason, for the review page and the regeneration prompt. */
export function reasonText(r: Reason): string {
  switch (r.code) {
    case 'uncited':
      return 'cites no fact from your profile';
    case 'unknown_claim':
      return 'cites a fact that is not in your profile';
    case 'not_confirmed':
      return 'cites a fact you have not confirmed';
    case 'wrong_kind':
      return 'cites a kind of fact this line may not rest on';
    case 'number':
      return `the number ${r.detail} is not in the cited facts`;
    case 'term':
      return `"${r.detail}" is not in the cited facts`;
    case 'target_company':
      return `claims a connection to ${r.detail} that no fact supports`;
    case 'contact':
      return 'contains a link, email or phone number that is not yours';
    case 'instructions':
      return 'contains instructions';
    case 'style':
      return `uses the banned phrase "${r.detail}"`;
    case 'too_long':
      return `is longer than ${r.detail} characters`;
  }
}
