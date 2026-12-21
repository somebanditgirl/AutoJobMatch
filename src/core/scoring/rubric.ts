// The explainable scoring rubric (PROJECT_PLAN §4.2, P3.4). The model only
// extracts facts from the posting (jobs/extraction.ts); this deterministic
// code turns them, the job's own fields and the user's preferences and
// claims into a 0–100 score with a rationale per criterion.
//
// Claims used for matching (AGENTS §3.2, §7.1): confirmed claims count in
// full, proposed claims at PROPOSED_WEIGHT, and inferred skills at their
// confidence. Matching may use unconfirmed claims; nothing here reaches an
// employer. Rejected claims never count.
//
// A criterion with nothing to go on (no target titles, no posted salary, the
// posting not read yet) scores null and is left out; the rest are
// re-weighted, so a missing fact neither helps nor hurts.
import type { Job } from '../jobs/job';
import type { JobExtraction } from '../jobs/extraction';
import type { Benefit, Preferences } from '../preferences/schema';
import type { Claim } from '../profile/claims';
import { normalizeCompany, normalizeSkill, normalizeText, normalizeTitle } from '../profile/normalize';
import { containsPhrase, jobSeniority, locationMatches, perYear, seniorityDistance } from './filters';

export const SCORING_VERSION = 1;
export const PROPOSED_WEIGHT = 0.75;

export const CRITERIA = ['must_haves', 'nice_to_haves', 'experience', 'title', 'seniority', 'location', 'compensation', 'benefits', 'company'] as const;
export type CriterionId = (typeof CRITERIA)[number];

export const WEIGHTS: Record<CriterionId, number> = {
  must_haves: 30,
  nice_to_haves: 10,
  experience: 5,
  title: 15,
  seniority: 10,
  location: 10,
  compensation: 10,
  benefits: 5,
  company: 5,
};

export const CRITERION_LABELS: Record<CriterionId, string> = {
  must_haves: 'Required skills',
  nice_to_haves: 'Preferred skills',
  experience: 'Years of experience',
  title: 'Title',
  seniority: 'Seniority',
  location: 'Location',
  compensation: 'Pay',
  benefits: 'Benefits',
  company: 'Company and industry',
};

export interface Criterion {
  id: CriterionId;
  weight: number;
  /** 0–1, or null when there was nothing to judge by. */
  score: number | null;
  rationale: string;
}

export interface JobScore {
  /** 0–100. */
  total: number;
  criteria: Criterion[];
  /** True when the posting hasn't been read yet: the skills criteria are missing. */
  partial: boolean;
  /** Requirements the profile meets. */
  matched: string[];
  /** Requirements it doesn't. */
  missing: string[];
  /** Inferred skills that counted towards a match (unconfirmed guesses). */
  inferredUsed: string[];
  version: number;
}

// ── What the profile offers ───────────────────────────────────────────────

interface Evidence {
  name: string;
  key: string;
  weight: number;
  inferred: boolean;
}

export interface ProfileIndex {
  skills: Evidence[];
  /** Highest degree level held (1 bachelor, 2 master, 3 doctorate), weighted. */
  degree: { level: number; weight: number } | null;
  /** Total months worked across roles, overlaps merged. */
  months: number;
}

function claimWeight(c: Claim): number {
  if (c.status === 'confirmed') return 1;
  if (c.status === 'proposed') return PROPOSED_WEIGHT;
  if (c.status === 'inferred') return c.inference?.confidence ?? 0;
  return 0;
}

const DEGREE_LEVELS: [number, RegExp][] = [
  [3, /\b(phd|ph\.d|doctorate|doctor of)\b/i],
  [2, /\b(master|masters|master's|mba|ms|m\.s|msc|m\.sc|ma|m\.a|meng|m\.eng)\b/i],
  [1, /\b(bachelor|bachelors|bachelor's|bs|b\.s|bsc|b\.sc|ba|b\.a|beng|b\.eng|btech|b\.tech|undergraduate degree)\b/i],
];

function degreeLevel(text: string): number {
  for (const [level, re] of DEGREE_LEVELS) if (re.test(text)) return level;
  return 0;
}

function monthIndex(s: string | null, now: Date): number | null {
  if (s === null) return null;
  if (s === 'present') return now.getUTCFullYear() * 12 + now.getUTCMonth();
  const [y, m] = s.split('-');
  const year = Number(y);
  if (!Number.isFinite(year)) return null;
  return year * 12 + (m ? Number(m) - 1 : 0);
}

export function buildProfileIndex(claims: readonly Claim[], now: number): ProfileIndex {
  const skills = new Map<string, Evidence>();
  const add = (name: string, weight: number, inferred: boolean) => {
    const key = normalizeSkill(name);
    if (!key || weight <= 0) return;
    const cur = skills.get(key);
    if (!cur || cur.weight < weight) skills.set(key, { name, key, weight, inferred });
  };
  let degree: ProfileIndex['degree'] = null;
  const spans: [number, number][] = [];
  const today = new Date(now);
  for (const c of claims) {
    const w = claimWeight(c);
    if (w <= 0) continue;
    const d = c.data;
    if (d.kind === 'skill') add(d.name, w, c.status === 'inferred');
    else if (d.kind === 'project') for (const t of d.technologies) add(t, w, false);
    else if (d.kind === 'credential') add(d.name, w, false);
    else if (d.kind === 'education') {
      const level = degreeLevel(d.degree);
      if (level > 0 && (!degree || level > degree.level || (level === degree.level && w > degree.weight))) degree = { level, weight: w };
    } else if (d.kind === 'role' && c.status !== 'inferred') {
      const start = monthIndex(d.dates.start, today);
      const end = monthIndex(d.dates.end, today);
      if (start !== null && end !== null && end >= start) spans.push([start, end + 1]);
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  let months = 0;
  let cur: [number, number] | null = null;
  for (const s of spans) {
    if (cur && s[0] <= cur[1]) cur[1] = Math.max(cur[1], s[1]);
    else {
      if (cur) months += cur[1] - cur[0];
      cur = [s[0], s[1]];
    }
  }
  if (cur) months += cur[1] - cur[0];
  return { skills: [...skills.values()], degree, months };
}

// ── Matching requirements ─────────────────────────────────────────────────

/** Requirement text as words, with single-word skill spellings unified (golang → go). */
function requirementWords(req: string): string[] {
  return normalizeText(req)
    .split(' ')
    .filter(Boolean)
    .map((w) => normalizeSkill(w.replace(/[.,;:]+$/, '')));
}

export interface RequirementMatch {
  weight: number;
  via: Evidence | null;
}

/** How well the profile meets one requirement: the strongest evidence for it, 0 when none. */
export function matchRequirement(req: string, index: ProfileIndex): RequirementMatch {
  const words = requirementWords(req);
  const hay = ` ${words.join(' ')} `;
  let best: RequirementMatch = { weight: 0, via: null };
  for (const e of index.skills) {
    // Very short names ("Go", "R", "C") only count in short requirements, where they can't be ordinary words.
    if (e.key.length <= 2 && words.length > 4) continue;
    if (hay.includes(` ${e.key} `) && e.weight > best.weight) best = { weight: e.weight, via: e };
  }
  // Only requirements that are about a degree ("MS Excel" isn't a master's).
  const aboutDegree = /\b(degree|bachelor|bachelors|bachelor's|master|masters|master's|mba|phd|ph\.d|doctorate)\b/i.test(req);
  const wanted = aboutDegree ? degreeLevel(req) || 1 : 0;
  if (wanted > 0 && index.degree && index.degree.level >= wanted && index.degree.weight > best.weight) {
    best = { weight: index.degree.weight, via: null };
  }
  return best;
}

// ── The rubric ────────────────────────────────────────────────────────────

function list(items: readonly string[], max = 4): string {
  const shown = items.slice(0, max).join(', ');
  return items.length > max ? `${shown} and ${String(items.length - max)} more` : shown;
}

function skillsCriterion(id: 'must_haves' | 'nice_to_haves', reqs: readonly string[] | null, index: ProfileIndex, out: { matched: string[]; missing: string[]; inferred: Set<string> }): Criterion {
  const base = { id, weight: WEIGHTS[id] };
  if (reqs === null) return { ...base, score: null, rationale: 'Not read yet.' };
  if (reqs.length === 0) return { ...base, score: null, rationale: 'The posting lists none.' };
  let sum = 0;
  const hit: string[] = [];
  const miss: string[] = [];
  for (const r of reqs) {
    const m = matchRequirement(r, index);
    sum += m.weight;
    if (m.weight > 0) {
      hit.push(r);
      if (m.via?.inferred) out.inferred.add(m.via.name);
    } else miss.push(r);
  }
  out.matched.push(...hit);
  out.missing.push(...miss);
  const kind = id === 'must_haves' ? 'required' : 'preferred';
  const parts = [`You meet ${String(hit.length)} of ${String(reqs.length)} ${kind}.`];
  if (miss.length) parts.push(`Missing: ${list(miss)}.`);
  return { ...base, score: sum / reqs.length, rationale: parts.join(' ') };
}

const TITLE_NOISE = new Set(['senior', 'junior', 'staff', 'principal', 'lead', 'i', 'ii', 'iii', 'iv', '1', '2', '3', '4', 'mid', 'level', 'entry', 'and', 'of', 'the', '-', ',']);

function titleCore(title: string): string[] {
  return normalizeTitle(title).replace(/[(),/|]/g, ' ').split(/\s+/).filter((w) => w && !TITLE_NOISE.has(w));
}

function titleCriterion(job: Job, prefs: Preferences): Criterion {
  const base = { id: 'title' as const, weight: WEIGHTS.title };
  if (prefs.titles.length === 0) return { ...base, score: null, rationale: 'You have no target titles set.' };
  const core = titleCore(job.title);
  const hay = ` ${core.join(' ')} `;
  let best = 0;
  let bestTitle = '';
  for (const t of prefs.titles) {
    const want = titleCore(t);
    if (want.length === 0) continue;
    let s: number;
    if (hay.includes(` ${want.join(' ')} `)) s = 1;
    else {
      const a = new Set(core);
      const shared = want.filter((w) => a.has(w)).length;
      s = shared / new Set([...core, ...want]).size;
    }
    if (s > best) {
      best = s;
      bestTitle = t;
    }
  }
  if (best >= 1) return { ...base, score: 1, rationale: `Matches your target title “${bestTitle}”.` };
  if (best > 0) return { ...base, score: best, rationale: `Close to your target title “${bestTitle}”.` };
  return { ...base, score: 0, rationale: 'Not one of your target titles.' };
}

function seniorityCriterion(job: Job, extraction: JobExtraction | null, prefs: Preferences): Criterion {
  const base = { id: 'seniority' as const, weight: WEIGHTS.seniority };
  const level = jobSeniority(job, extraction);
  if (prefs.seniority.length === 0) return { ...base, score: null, rationale: 'You have no seniority set.' };
  if (!level) return { ...base, score: null, rationale: "The posting doesn't say." };
  const d = seniorityDistance(level, prefs.seniority);
  if (d === 0) return { ...base, score: 1, rationale: `A ${level}-level role, as you want.` };
  return { ...base, score: d === 1 ? 0.5 : 0, rationale: `A ${level}-level role, ${d === 1 ? 'one step from' : 'outside'} the seniority you picked.` };
}

function experienceCriterion(extraction: JobExtraction | null, index: ProfileIndex): Criterion {
  const base = { id: 'experience' as const, weight: WEIGHTS.experience };
  if (!extraction || extraction.minYears === null) return { ...base, score: null, rationale: extraction ? "The posting doesn't ask for a number of years." : 'Not read yet.' };
  if (index.months === 0) return { ...base, score: null, rationale: 'Your roles have no dates to count.' };
  const years = Math.floor(index.months / 12);
  const want = extraction.minYears;
  const score = want === 0 ? 1 : Math.min(1, years / want);
  return { ...base, score, rationale: `Asks for ${String(want)}+ years; your roles add up to about ${String(years)}.` };
}

function locationCriterion(job: Job, prefs: Preferences): Criterion {
  const base = { id: 'location' as const, weight: WEIGHTS.location };
  if (job.workplace === 'remote' && prefs.remote.remote) return { ...base, score: 1, rationale: 'Remote, which you accept.' };
  if (prefs.locations.length > 0 && job.locations.length > 0) {
    const hit = job.locations.find((l) => prefs.locations.some((w) => locationMatches(l, w)));
    if (hit) return { ...base, score: 1, rationale: `In ${hit}, one of your locations.` };
    return { ...base, score: 0, rationale: `${job.locations[0] ?? ''} isn't one of your locations.` };
  }
  return { ...base, score: null, rationale: job.locations.length ? 'You have no locations set.' : "The posting doesn't say where." };
}

function compensationCriterion(job: Job, prefs: Preferences): Criterion {
  const base = { id: 'compensation' as const, weight: WEIGHTS.compensation };
  const s = job.salary;
  const { floor, target, currency, period } = prefs.salary;
  if (!s) return { ...base, score: null, rationale: 'No pay posted.' };
  if (floor === null && target === null) return { ...base, score: null, rationale: 'You have no salary floor or target set.' };
  if (s.currency !== currency) return { ...base, score: null, rationale: `Pay is posted in ${s.currency}, not ${currency}.` };
  const top = s.max ?? s.min;
  if (top === null) return { ...base, score: null, rationale: 'No pay posted.' };
  const topY = perYear(top, s.period);
  const targetY = target === null ? null : perYear(target, period);
  const floorY = floor === null ? null : perYear(floor, period);
  if (targetY !== null && topY >= targetY) return { ...base, score: 1, rationale: 'The posted range reaches your target.' };
  if (targetY === null) return { ...base, score: floorY !== null && topY >= floorY ? 1 : 0, rationale: floorY !== null && topY >= floorY ? 'The posted range is above your floor.' : 'The posted range is below your floor.' };
  const lo = floorY ?? 0;
  const score = topY <= lo ? 0 : 0.5 + 0.5 * ((topY - lo) / Math.max(1, targetY - lo));
  return { ...base, score: Math.min(1, score), rationale: 'The posted range tops out below your target.' };
}

const BENEFIT_TEXT: Record<Benefit, string> = {
  health: 'health insurance',
  retirement_match: 'retirement match',
  equity: 'equity',
  pto: 'paid time off',
  parental_leave: 'parental leave',
  remote_stipend: 'remote stipend',
  visa_sponsorship: 'visa sponsorship',
};

function benefitsCriterion(extraction: JobExtraction | null, prefs: Preferences): Criterion {
  const base = { id: 'benefits' as const, weight: WEIGHTS.benefits };
  const wanted = (Object.entries(prefs.benefits) as [Benefit, string][]).filter(([, lvl]) => lvl === 'must' || lvl === 'nice');
  if (wanted.length === 0) return { ...base, score: null, rationale: 'You have no benefits marked.' };
  if (!extraction) return { ...base, score: null, rationale: 'Not read yet.' };
  const offered = new Set(extraction.benefits);
  if (extraction.sponsorship === 'offered') offered.add('visa_sponsorship');
  let got = 0;
  let max = 0;
  const missing: string[] = [];
  for (const [b, lvl] of wanted) {
    const w = lvl === 'must' ? 2 : 1;
    max += w;
    if (offered.has(b)) got += w;
    else if (lvl === 'must') missing.push(BENEFIT_TEXT[b]);
  }
  const rationale = missing.length ? `The posting doesn't mention ${list(missing)}.` : 'Mentions the benefits you care about most.';
  return { ...base, score: got / max, rationale };
}

function companyCriterion(job: Job, extraction: JobExtraction | null, prefs: Preferences): Criterion {
  const base = { id: 'company' as const, weight: WEIGHTS.company };
  const company = normalizeCompany(job.company);
  if (company && prefs.companiesPreferred.some((c) => normalizeCompany(c) === company)) {
    return { ...base, score: 1, rationale: `${job.company} is one of your preferred companies.` };
  }
  const industry = extraction?.industry ?? '';
  const hit = industry ? prefs.industriesPreferred.find((x) => containsPhrase(industry, x) || containsPhrase(x, industry)) : undefined;
  if (hit) return { ...base, score: 1, rationale: `Industry “${industry}” is one you prefer.` };
  // A bonus only: not being on the list doesn't count against a job.
  return { ...base, score: null, rationale: 'Not on your preferred lists.' };
}

export function scoreJob(job: Job, extraction: JobExtraction | null, prefs: Preferences, index: ProfileIndex): JobScore {
  const acc = { matched: [] as string[], missing: [] as string[], inferred: new Set<string>() };
  const criteria: Criterion[] = [
    skillsCriterion('must_haves', extraction ? extraction.mustHaves : null, index, acc),
    skillsCriterion('nice_to_haves', extraction ? extraction.niceToHaves : null, index, acc),
    experienceCriterion(extraction, index),
    titleCriterion(job, prefs),
    seniorityCriterion(job, extraction, prefs),
    locationCriterion(job, prefs),
    compensationCriterion(job, prefs),
    benefitsCriterion(extraction, prefs),
    companyCriterion(job, extraction, prefs),
  ];
  let weight = 0;
  let sum = 0;
  for (const c of criteria) {
    if (c.score === null) continue;
    weight += c.weight;
    sum += c.weight * c.score;
  }
  return {
    total: weight === 0 ? 0 : Math.round((sum / weight) * 100),
    criteria,
    partial: extraction === null,
    matched: acc.matched,
    missing: acc.missing,
    inferredUsed: [...acc.inferred],
    version: SCORING_VERSION,
  };
}
