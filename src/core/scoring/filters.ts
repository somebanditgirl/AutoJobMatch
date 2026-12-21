// Deterministic job filters (PROJECT_PLAN §4.2, P3.4). They run before any
// model call, so a filtered job costs nothing, and each one records why in
// plain words.
//
// Two stages share this function: with `extraction` null it uses only what
// the job itself states (company, workplace, locations, title, salary, text);
// once the posting has been read it can also filter on industry and on the
// model's sponsorship reading.
//
// The sponsorship preference is a sensitive answer (Hard Rule 3). It is only
// compared here, on the device; it's never sent to a model or shown in a
// filter reason beyond "you need sponsorship".
import type { Job } from '../jobs/job';
import type { JobExtraction } from '../jobs/extraction';
import { SENIORITY, type Preferences } from '../preferences/schema';
import { normalizeCompany, normalizeText, normalizeTitle } from '../profile/normalize';

export type Seniority = (typeof SENIORITY)[number];

export const FILTER_CODES = ['company', 'workplace', 'location', 'seniority', 'salary', 'sponsorship', 'industry', 'dealbreaker'] as const;
export type FilterCode = (typeof FILTER_CODES)[number];

export interface FilterReason {
  code: FilterCode;
  text: string;
}

// ── Helpers shared with the rubric ────────────────────────────────────────

const SENIORITY_PATTERNS: [Seniority, RegExp][] = [
  ['intern', /\b(intern|internship|co-op|coop)\b/],
  ['executive', /\b(chief|cto|ceo|cfo|coo|cio|ciso|vice president|svp|evp)\b/],
  ['director', /\b(director|head of)\b/],
  ['manager', /\b(engineering|development|team|people|software) manager\b|\bmanager,? (of )?(software )?engineering\b/],
  ['principal', /\b(principal|distinguished|fellow)\b/],
  ['staff', /\bstaff\b/],
  ['senior', /\b(senior|lead|iii|3)$|\b(senior|lead)\b/],
  ['mid', /\b(mid-level|mid level|intermediate|ii|2)$|\bmid-level\b/],
  ['junior', /\b(junior|entry-level|entry level|graduate|new grad|i|1)$|\b(junior|entry-level|entry level|new grad)\b/],
];

/** The seniority a title states, or null when it doesn't say. */
export function seniorityFromTitle(title: string): Seniority | null {
  const t = normalizeTitle(title);
  for (const [level, re] of SENIORITY_PATTERNS) if (re.test(t)) return level;
  return null;
}

/** The job's seniority: the title's word first (it's explicit), then the model's reading. */
export function jobSeniority(job: Pick<Job, 'title'>, extraction: JobExtraction | null): Seniority | null {
  const fromTitle = seniorityFromTitle(job.title);
  if (fromTitle) return fromTitle;
  return extraction && extraction.seniority !== 'unknown' ? extraction.seniority : null;
}

/** Steps from `level` to the nearest preferred level; 0 when it's one of them. */
export function seniorityDistance(level: Seniority, preferred: readonly Seniority[]): number {
  const i = SENIORITY.indexOf(level);
  return Math.min(...preferred.map((p) => Math.abs(SENIORITY.indexOf(p) - i)));
}

const HOURS_PER_YEAR = 2_080;

/** An amount per period as a yearly amount. */
export function perYear(amount: number, period: 'year' | 'month' | 'hour'): number {
  return period === 'year' ? amount : period === 'month' ? amount * 12 : amount * HOURS_PER_YEAR;
}

/** True when a preference phrase appears in the text as whole words. */
export function containsPhrase(haystack: string, phrase: string): boolean {
  const needle = normalizeText(phrase);
  if (!needle) return false;
  return ` ${normalizeText(haystack)} `.includes(` ${needle} `);
}

/** Locations match when one names the other ("New York" ~ "New York, NY, United States"). */
export function locationMatches(jobLocation: string, wanted: string): boolean {
  const a = normalizeText(jobLocation);
  const b = normalizeText(wanted);
  if (!a || !b) return false;
  return ` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `);
}

const NO_SPONSORSHIP = [
  /\b(unable|not able|cannot|can ?not|will not|won['’]?t|do(es)? not|are not able|is not able)( to)? (provide |offer |support )?(any )?(visa |employment |immigration )?sponsor/i,
  /\bno (visa |employment |immigration )?sponsorship\b/i,
  /\bsponsorship (is |will )?not (be )?(available|offered|provided|possible)\b/i,
  /\bwithout (the )?(need for |requiring )?(current or future |now or in the future,? )?(visa |employment )?sponsorship\b/i,
];

/** True when the posting says it won't sponsor a visa. */
export function saysNoSponsorship(text: string): boolean {
  return NO_SPONSORSHIP.some((re) => re.test(text));
}

const WORKPLACE_TEXT: Record<'remote' | 'hybrid' | 'onsite', string> = { remote: 'remote', hybrid: 'hybrid', onsite: 'on-site' };

function money(n: number, currency: string): string {
  return `${currency} ${Math.round(n).toLocaleString('en-US')}`;
}

// ── The filters ───────────────────────────────────────────────────────────

/** Why the job is filtered out; empty when it passes. */
export function filterJob(job: Job, extraction: JobExtraction | null, prefs: Preferences): FilterReason[] {
  const out: FilterReason[] = [];

  const company = normalizeCompany(job.company);
  if (company && prefs.companiesExcluded.some((c) => normalizeCompany(c) === company)) {
    out.push({ code: 'company', text: `${job.company} is on your excluded companies list.` });
  }

  if (job.workplace !== 'unknown' && !prefs.remote[job.workplace]) {
    out.push({ code: 'workplace', text: `It's ${WORKPLACE_TEXT[job.workplace]}, which you turned off.` });
  }

  if (job.workplace !== 'remote' && prefs.locations.length > 0 && job.locations.length > 0) {
    const ok = job.locations.some((l) => /\bremote\b/i.test(l) || prefs.locations.some((w) => locationMatches(l, w)));
    if (!ok) out.push({ code: 'location', text: `${job.locations.slice(0, 2).join(' / ')} isn't one of your locations.` });
  }

  const level = jobSeniority(job, extraction);
  if (level && prefs.seniority.length > 0 && seniorityDistance(level, prefs.seniority) >= 2) {
    out.push({ code: 'seniority', text: `It's a ${level}-level role, outside the seniority you picked.` });
  }

  const s = job.salary;
  const floor = prefs.salary.floor;
  if (s && floor !== null && s.currency === prefs.salary.currency) {
    const top = s.max ?? s.min;
    if (top !== null && perYear(top, s.period) < perYear(floor, prefs.salary.period)) {
      out.push({ code: 'salary', text: `Pay tops out at ${money(top, s.currency)} per ${s.period}, below your floor.` });
    }
  }

  if (prefs.sensitive.sponsorship === 'yes' && (saysNoSponsorship(job.description) || extraction?.sponsorship === 'not_offered')) {
    out.push({ code: 'sponsorship', text: "The posting says it doesn't sponsor visas, and you need sponsorship." });
  }

  const industry = extraction?.industry ?? '';
  if (industry) {
    const hit = prefs.industriesExcluded.find((x) => containsPhrase(industry, x) || containsPhrase(x, industry));
    if (hit) out.push({ code: 'industry', text: `Industry “${industry}” matches “${hit}” on your excluded list.` });
  }

  const text = `${job.title}\n${job.description}`;
  const breaker = prefs.dealbreakers.find((d) => containsPhrase(text, d));
  if (breaker) out.push({ code: 'dealbreaker', text: `It mentions “${breaker}”, one of your dealbreakers.` });

  return out;
}
