// The source policy table (AGENTS Hard Rule 6, PROJECT_PLAN P3.2): the single
// place that says, per job source, whether the tool may discover jobs there,
// how it may apply, and whether autonomy can ever be allowed. Everything that
// reads, crawls or fills consults this table.
//
// - Discovery uses official public posting APIs only, and only for boards
//   the user added. The API host permission is optional and requested when
//   the user adds a board on that ATS (Hard Rule 10).
// - LinkedIn and Indeed are supervised-only: never auto-submitted, and Indeed
//   is never crawled. A LinkedIn or Indeed job the user saves from the panel
//   is kept (manual capture), with the user applying themselves.

export const DISCOVERY_ATS = ['greenhouse', 'lever', 'ashby'] as const;
export type DiscoveryAts = (typeof DISCOVERY_ATS)[number];

export type ApplyPolicy = 'assist_only' | 'supervised' | 'autonomy_eligible';

export interface SourcePolicy {
  readonly id: string;
  readonly label: string;
  /** Background discovery through a public posting API. */
  readonly discovery: boolean;
  /** The most the tool may do on an application there. */
  readonly apply: ApplyPolicy;
  /** May the tool fetch pages or APIs on this site without the user opening them? */
  readonly crawl: boolean;
}

export const SOURCE_POLICY: Readonly<Record<string, SourcePolicy>> = {
  greenhouse: { id: 'greenhouse', label: 'Greenhouse', discovery: true, apply: 'autonomy_eligible', crawl: true },
  lever: { id: 'lever', label: 'Lever', discovery: true, apply: 'autonomy_eligible', crawl: true },
  ashby: { id: 'ashby', label: 'Ashby', discovery: true, apply: 'autonomy_eligible', crawl: true },
  workday: { id: 'workday', label: 'Workday', discovery: false, apply: 'supervised', crawl: false },
  icims: { id: 'icims', label: 'iCIMS', discovery: false, apply: 'supervised', crawl: false },
  smartrecruiters: { id: 'smartrecruiters', label: 'SmartRecruiters', discovery: false, apply: 'supervised', crawl: false },
  linkedin: { id: 'linkedin', label: 'LinkedIn', discovery: false, apply: 'assist_only', crawl: false },
  indeed: { id: 'indeed', label: 'Indeed', discovery: false, apply: 'assist_only', crawl: false },
  other: { id: 'other', label: 'Other site', discovery: false, apply: 'assist_only', crawl: false },
};

/**
 * The API hosts discovery reads, one optional host permission each. The
 * Greenhouse pattern sits inside the existing optional *.greenhouse.io, but
 * asking for the narrower host keeps "watch a board" separate from "run the
 * panel on Greenhouse pages" (atsRegistration only acts on exact grants).
 */
export const DISCOVERY_ORIGINS: Readonly<Record<DiscoveryAts, string>> = {
  greenhouse: 'https://boards-api.greenhouse.io/*',
  lever: 'https://api.lever.co/*',
  ashby: 'https://api.ashbyhq.com/*',
};

/** Which policy row a page belongs to, from its URL. Unknown hosts are 'other'. */
export function policyForUrl(url: string): SourcePolicy {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return SOURCE_POLICY.other as SourcePolicy;
  }
  const is = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  const id = is('greenhouse.io')
    ? 'greenhouse'
    : is('lever.co')
      ? 'lever'
      : is('ashbyhq.com')
        ? 'ashby'
        : is('myworkdayjobs.com') || is('myworkdaysite.com')
          ? 'workday'
          : is('icims.com')
            ? 'icims'
            : is('smartrecruiters.com')
              ? 'smartrecruiters'
              : is('linkedin.com')
                ? 'linkedin'
                : /(^|\.)indeed\.[a-z.]+$/.test(host)
                  ? 'indeed'
                  : 'other';
  return SOURCE_POLICY[id] as SourcePolicy;
}

/** A board the user can add: an ATS and its board token, read from a careers URL. */
export interface BoardRef {
  ats: DiscoveryAts;
  board: string;
}

const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/**
 * Reads a board from a careers URL the user pastes, such as
 * boards.greenhouse.io/acme, job-boards.greenhouse.io/acme,
 * jobs.lever.co/acme or jobs.ashbyhq.com/acme (a job's own URL works too).
 */
export function parseBoardUrl(input: string): BoardRef | null {
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase();
  const first = u.pathname.split('/').filter(Boolean)[0] ?? '';
  const board = decodeURIComponent(first);
  let ats: DiscoveryAts | null = null;
  if (host === 'boards.greenhouse.io' || host === 'job-boards.greenhouse.io' || host === 'boards-api.greenhouse.io') ats = 'greenhouse';
  else if (host === 'jobs.lever.co' || host === 'api.lever.co') ats = 'lever';
  else if (host === 'jobs.ashbyhq.com' || host === 'api.ashbyhq.com') ats = 'ashby';
  if (!ats) return null;
  // API URLs carry the board deeper in the path.
  const parts = u.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
  const fromApi =
    host === 'boards-api.greenhouse.io' ? parts[2] : host === 'api.lever.co' ? parts[2] : host === 'api.ashbyhq.com' ? parts[2] : board;
  const token = fromApi ?? '';
  // Greenhouse embeds use ?for=<board>.
  const embedded = ats === 'greenhouse' ? u.searchParams.get('for') : null;
  const chosen = embedded && TOKEN.test(embedded) ? embedded : token;
  return TOKEN.test(chosen) ? { ats, board: chosen } : null;
}
