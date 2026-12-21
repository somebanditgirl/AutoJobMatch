// Posting-API connectors (P3.2): Greenhouse Job Board API, Lever Postings
// API, Ashby Posting API. Each builds the request URL from a board token and
// turns the reply into NormalizedJobs. Replies are untrusted: every field is
// validated, unknown fields ignored, text sanitized (htmlToText), lengths
// capped, URLs canonicalized and restricted to http(s). A posting that fails
// validation is skipped, not the whole board.
import { z } from 'zod';
import type { DiscoveryAts } from '../sources/policy';
import { htmlToText, tidyText } from '../text/htmlToText';
import { canonicalUrl, parseTime, workplaceFromText, type NormalizedJob, type Salary, type Workplace } from './job';

export interface ConnectorResult {
  jobs: NormalizedJob[];
  /** Postings skipped because they failed validation. */
  skipped: number;
  /** The company name the board reports, when it does. */
  company: string | null;
}

const str = z.string().nullish().transform((s) => (s ?? '').slice(0, 500));
const cap = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 500);

export function boardApiUrl(ats: DiscoveryAts, board: string): string {
  const b = encodeURIComponent(board);
  switch (ats) {
    case 'greenhouse':
      return `https://boards-api.greenhouse.io/v1/boards/${b}/jobs?content=true`;
    case 'lever':
      return `https://api.lever.co/v0/postings/${b}?mode=json`;
    case 'ashby':
      return `https://api.ashbyhq.com/posting-api/job-board/${b}?includeCompensation=true`;
  }
}

function each<T>(raw: unknown[], schema: z.ZodType<T>, toJob: (item: T) => NormalizedJob | null): { jobs: NormalizedJob[]; skipped: number } {
  const jobs: NormalizedJob[] = [];
  let skipped = 0;
  for (const item of raw) {
    const parsed = schema.safeParse(item);
    const job = parsed.success ? toJob(parsed.data) : null;
    if (job) jobs.push(job);
    else skipped++;
  }
  return { jobs, skipped };
}

// ── Greenhouse ────────────────────────────────────────────────────────────

const ghJob = z.object({
  id: z.union([z.number(), z.string()]),
  title: z.string().min(1),
  absolute_url: z.string(),
  location: z.object({ name: str }).nullish(),
  content: z.string().max(400_000).nullish(),
  departments: z.array(z.object({ name: str })).nullish(),
  offices: z.array(z.object({ name: str })).nullish(),
  first_published: z.string().nullish(),
  updated_at: z.string().nullish(),
  company_name: z.string().nullish(),
});
const ghReply = z.object({ jobs: z.array(z.unknown()) });

function greenhouse(board: string, raw: unknown): ConnectorResult {
  const reply = ghReply.parse(raw);
  let company: string | null = null;
  const out = each(reply.jobs, ghJob, (job) => {
    const url = canonicalUrl(job.absolute_url);
    if (!url) return null;
    company ??= job.company_name ? cap(job.company_name) : null;
    const location = job.location?.name ?? '';
    const locations = [location, ...(job.offices ?? []).map((o) => o.name)].map(cap).filter((l, i, a) => l && a.indexOf(l) === i).slice(0, 30);
    return {
      id: `greenhouse:${board}:${String(job.id)}`,
      origin: 'greenhouse',
      sourceId: `greenhouse:${board}`,
      externalId: String(job.id).slice(0, 200),
      url,
      applyUrl: url,
      title: cap(job.title),
      company: cap(job.company_name ?? ''),
      locations,
      workplace: workplaceFromText(location),
      employmentType: '',
      department: cap(job.departments?.[0]?.name ?? ''),
      salary: null,
      description: htmlToText(job.content ?? ''),
      postedAt: parseTime(job.first_published) ?? parseTime(job.updated_at),
    };
  });
  return { ...out, company };
}

// ── Lever ─────────────────────────────────────────────────────────────────

const leverJob = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
  hostedUrl: z.string(),
  applyUrl: z.string().nullish(),
  createdAt: z.number().nullish(),
  workplaceType: z.string().nullish(),
  country: z.string().nullish(),
  categories: z
    .object({ commitment: str, department: str, location: str, team: str, allLocations: z.array(z.string()).nullish() })
    .partial()
    .nullish(),
  descriptionPlain: z.string().max(400_000).nullish(),
  lists: z.array(z.object({ text: str, content: z.string().max(400_000).nullish() })).nullish(),
  additionalPlain: z.string().max(400_000).nullish(),
  salaryRange: z
    .object({ min: z.number().nullish(), max: z.number().nullish(), currency: z.string().nullish(), interval: z.string().nullish() })
    .nullish(),
});

function leverWorkplace(v: string | null | undefined, location: string): Workplace {
  if (v === 'remote') return 'remote';
  if (v === 'hybrid') return 'hybrid';
  if (v === 'on-site' || v === 'onsite') return 'onsite';
  return workplaceFromText(location);
}

function periodOf(interval: string): Salary['period'] | null {
  const i = interval.toLowerCase();
  if (i.includes('year') || i.includes('annual')) return 'year';
  if (i.includes('month')) return 'month';
  if (i.includes('hour')) return 'hour';
  return null;
}

function salaryOf(min: number | null | undefined, max: number | null | undefined, currency: string | null | undefined, interval: string | null | undefined): Salary | null {
  const cur = (currency ?? '').toUpperCase();
  const period = periodOf(interval ?? '');
  const lo = typeof min === 'number' && min > 0 ? min : null;
  const hi = typeof max === 'number' && max > 0 ? max : null;
  if (!/^[A-Z]{3}$/.test(cur) || !period || (lo === null && hi === null)) return null;
  return { min: lo, max: hi, currency: cur, period };
}

function lever(board: string, raw: unknown): ConnectorResult {
  const reply = z.array(z.unknown()).parse(raw);
  const out = each(reply, leverJob, (j) => {
    const url = canonicalUrl(j.hostedUrl);
    if (!url) return null;
    const cats = j.categories ?? {};
    const location = cats.location ?? '';
    const lists = (j.lists ?? []).map((l) => `${l.text}\n${htmlToText(l.content ?? '')}`).join('\n\n');
    return {
      id: `lever:${board}:${j.id}`,
      origin: 'lever',
      sourceId: `lever:${board}`,
      externalId: j.id.slice(0, 200),
      url,
      applyUrl: j.applyUrl ? canonicalUrl(j.applyUrl) : null,
      title: cap(j.text),
      company: '',
      locations: [location, ...(cats.allLocations ?? [])].map(cap).filter((l, i, a) => l && a.indexOf(l) === i).slice(0, 30),
      workplace: leverWorkplace(j.workplaceType, location),
      employmentType: cap(cats.commitment ?? ''),
      department: cap(cats.department ?? cats.team ?? ''),
      salary: j.salaryRange ? salaryOf(j.salaryRange.min, j.salaryRange.max, j.salaryRange.currency, j.salaryRange.interval) : null,
      description: tidyText([j.descriptionPlain ?? '', lists, j.additionalPlain ?? ''].filter(Boolean).join('\n\n')),
      postedAt: parseTime(j.createdAt),
    };
  });
  return { ...out, company: null };
}

// ── Ashby ─────────────────────────────────────────────────────────────────

const ashbyJob = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  jobUrl: z.string(),
  applyUrl: z.string().nullish(),
  department: str,
  team: str,
  employmentType: str,
  location: str,
  secondaryLocations: z.array(z.object({ location: str })).nullish(),
  publishedAt: z.string().nullish(),
  isListed: z.boolean().nullish(),
  isRemote: z.boolean().nullish(),
  workplaceType: z.string().nullish(),
  descriptionPlain: z.string().max(400_000).nullish(),
  descriptionHtml: z.string().max(400_000).nullish(),
  compensation: z
    .object({
      summaryComponents: z
        .array(z.object({ compensationType: z.string().nullish(), interval: z.string().nullish(), currencyCode: z.string().nullish(), minValue: z.number().nullish(), maxValue: z.number().nullish() }))
        .nullish(),
    })
    .nullish(),
});

function ashbyWorkplace(j: z.infer<typeof ashbyJob>): Workplace {
  const t = (j.workplaceType ?? '').toLowerCase();
  if (t === 'remote') return 'remote';
  if (t === 'hybrid') return 'hybrid';
  if (t === 'onsite' || t === 'on-site') return 'onsite';
  if (j.isRemote === true) return 'remote';
  return workplaceFromText(j.location);
}

function ashby(board: string, raw: unknown): ConnectorResult {
  const reply = z.object({ jobs: z.array(z.unknown()) }).parse(raw);
  const out = each(reply.jobs, ashbyJob, (j) => {
    if (j.isListed === false) return null;
    const url = canonicalUrl(j.jobUrl);
    if (!url) return null;
    const pay = (j.compensation?.summaryComponents ?? []).find((c) => c.compensationType === 'Salary');
    return {
      id: `ashby:${board}:${j.id}`,
      origin: 'ashby',
      sourceId: `ashby:${board}`,
      externalId: j.id.slice(0, 200),
      url,
      applyUrl: j.applyUrl ? canonicalUrl(j.applyUrl) : null,
      title: cap(j.title),
      company: '',
      locations: [j.location, ...(j.secondaryLocations ?? []).map((l) => l.location)].map(cap).filter((l, i, a) => l && a.indexOf(l) === i).slice(0, 30),
      workplace: ashbyWorkplace(j),
      employmentType: cap(j.employmentType),
      department: cap(j.department || j.team),
      salary: pay ? salaryOf(pay.minValue, pay.maxValue, pay.currencyCode, pay.interval) : null,
      description: j.descriptionPlain ? tidyText(j.descriptionPlain) : htmlToText(j.descriptionHtml ?? ''),
      postedAt: parseTime(j.publishedAt),
    };
  });
  return { ...out, company: null };
}

/**
 * Parses a board's reply. `company` falls back to the label the user gave
 * the board, since Lever and Ashby replies don't name the company. Throws
 * (ZodError) when the reply's top level isn't what the API returns.
 */
export function parseBoardReply(ats: DiscoveryAts, board: string, raw: unknown, companyLabel: string): ConnectorResult {
  const result =
    ats === 'greenhouse'
      ? greenhouse(board, raw)
      : ats === 'lever'
        ? lever(board, raw)
        : ashby(board, raw);
  const company = result.company ?? companyLabel;
  return { ...result, jobs: result.jobs.map((j) => ({ ...j, company: j.company || cap(company) })) };
}
