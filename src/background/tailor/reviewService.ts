// Review and Mark applied (P5.5), worker side.
//
// Review shows the latest tailored resume and cover letter for a job, each
// line with the claims it cites, and lets the user tick inferred skills.
// Ticks only change what goes into the files; they become confirmed
// (review_approval) when the user marks the job applied (Hard Rule 2,
// AGENTS §7.1). Mark applied records the job, the artifact versions and,
// when the panel saw the form, the submitted values.
import { claimLabel, type Claim } from '../../core/profile/claims';
import type { Job } from '../../core/jobs/job';
import { emptyApplication, SUBMITTED_MAX, type Application, type ApplicationStore } from '../../storage/applicationStore';
import type { LetterArtifact, ResumeArtifact } from '../../storage/artifactStore';
import { citedClaimIds } from '../../core/tailor/resume';

export interface ReviewDeps {
  job: (jobId: string) => Promise<Job | undefined>;
  /** Jobs to match an application page's URL against. */
  jobs: () => Promise<Job[]>;
  claims: () => Promise<Claim[]>;
  latestResume: (jobId: string) => Promise<ResumeArtifact | undefined>;
  latestLetter: (jobId: string) => Promise<LetterArtifact | undefined>;
  /** Every artifact's job, kind, version and date. */
  artifactIndex: () => Promise<{ jobId: string; kind: 'resume' | 'cover_letter'; version: number; createdAt: number }[]>;
  applications: ApplicationStore;
  /** Confirms ticked inferred skills; resolves with the ids that changed. */
  approveInferred: (ids: readonly string[], now: number) => Promise<string[]>;
  now: () => number;
}

/** What the page shows for one cited claim. */
export interface ClaimView {
  id: string;
  kind: Claim['data']['kind'];
  status: Claim['status'];
  text: string;
}

export interface ReviewView {
  job: { id: string; title: string; company: string; url: string; applyUrl: string | null };
  resume: ResumeArtifact | null;
  letter: LetterArtifact | null;
  application: Application;
  /** Every claim the resume and letter cite, by id. */
  claims: Record<string, ClaimView>;
}

/** One row of the Review list. */
export interface ReviewRow {
  jobId: string;
  title: string;
  company: string;
  resumeVersion: number | null;
  letterVersion: number | null;
  status: Application['status'];
  appliedAt: number | null;
  /** The newest artifact or application change. */
  updatedAt: number;
}

export class ReviewError extends Error {
  constructor(
    readonly kind: 'not_found' | 'bad_skill',
    message: string,
  ) {
    super(message);
    this.name = 'ReviewError';
  }
}

/** A URL without query, hash or trailing slash, lower-cased host, for prefix matching. */
export function urlKey(raw: string): string | null {
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

/**
 * The job an application page belongs to: the posting's URL (or apply URL)
 * is the page's URL or a path prefix of it, e.g. jobs.lever.co/acme/123 for
 * jobs.lever.co/acme/123/apply. The longest match wins.
 */
export function jobForPage(jobs: readonly Job[], pageUrl: string): Job | undefined {
  const page = urlKey(pageUrl);
  if (!page) return undefined;
  let best: { job: Job; len: number } | undefined;
  for (const job of jobs) {
    for (const u of [job.url, job.applyUrl]) {
      const k = u ? urlKey(u) : null;
      if (!k || !(page === k || page.startsWith(`${k}/`))) continue;
      if (!best || k.length > best.len) best = { job, len: k.length };
    }
  }
  return best?.job;
}

/** The web app's hash for a job's Review page (the list when null); same shape as the UI's reviewHref. */
export const reviewHash = (jobId: string | null): string => (jobId === null ? '#/review' : `#/review?job=${encodeURIComponent(jobId)}`);

const jobRef = (job: Job): Application['job'] => ({ title: job.title.slice(0, 300), company: job.company.slice(0, 300), url: job.url });

/** Inferred skills a resume offers for ticking. */
const inferredIn = (r: ResumeArtifact | undefined): Set<string> => new Set((r?.resume.skills ?? []).filter((s) => s.status === 'inferred').map((s) => s.claimId));

export function reviewService(deps: ReviewDeps) {
  async function view(jobId: string): Promise<ReviewView> {
    const job = await deps.job(jobId);
    if (!job) throw new ReviewError('not_found', 'That job is no longer in your list.');
    const [resume, letter, app, claims] = await Promise.all([deps.latestResume(jobId), deps.latestLetter(jobId), deps.applications.get(jobId), deps.claims()]);
    const ids = new Set([...(resume ? citedClaimIds(resume.resume) : []), ...(letter?.letter.paragraphs.flatMap((p) => p.sourceClaimIds) ?? [])]);
    const byId = new Map(claims.map((c) => [c.id, c]));
    const views: Record<string, ClaimView> = {};
    for (const cid of ids) {
      const c = byId.get(cid);
      // A claim deleted since tailoring still shows, so the line isn't silently unsourced.
      views[cid] = c ? { id: cid, kind: c.data.kind, status: c.status, text: claimLabel(c.data) } : { id: cid, kind: 'skill', status: 'rejected', text: '(this fact was removed from your Profile)' };
    }
    return {
      job: { id: job.id, title: job.title, company: job.company, url: job.url, applyUrl: job.applyUrl },
      resume: resume ?? null,
      letter: letter ?? null,
      application: app ?? emptyApplication(jobId, jobRef(job), deps.now()),
      claims: views,
    };
  }

  /** Saves which inferred skills are ticked. Only skills the latest resume offers can be ticked. */
  async function setSkills(jobId: string, approvedSkillIds: readonly string[]): Promise<Application> {
    const job = await deps.job(jobId);
    if (!job) throw new ReviewError('not_found', 'That job is no longer in your list.');
    const offered = inferredIn(await deps.latestResume(jobId));
    if (approvedSkillIds.some((id) => !offered.has(id))) throw new ReviewError('bad_skill', 'That skill is not on this resume. Reload the page.');
    const now = deps.now();
    return deps.applications.update(jobId, (cur) => ({ ...(cur ?? emptyApplication(jobId, jobRef(job), now)), approvedSkillIds: [...new Set(approvedSkillIds)], updatedAt: now }));
  }

  async function markApplied(job: Job, via: 'review' | 'panel', submitted: readonly { label: string; value: string }[]): Promise<Application> {
    const now = deps.now();
    const [resume, letter] = await Promise.all([deps.latestResume(job.id), deps.latestLetter(job.id)]);
    const before = await deps.applications.get(job.id);
    // Only ticks the latest resume still offers count; they're confirmed now.
    const offered = inferredIn(resume);
    const ticked = (before?.approvedSkillIds ?? []).filter((id) => offered.has(id));
    if (ticked.length > 0) await deps.approveInferred(ticked, now);
    return deps.applications.update(job.id, (cur) => ({
      ...(cur ?? emptyApplication(job.id, jobRef(job), now)),
      status: 'applied',
      appliedAt: now,
      updatedAt: now,
      via,
      job: jobRef(job),
      approvedSkillIds: ticked,
      artifacts: {
        resume: resume ? { id: resume.id, version: resume.version } : null,
        coverLetter: letter ? { id: letter.id, version: letter.version } : null,
      },
      // A later Mark applied without a form keeps the values recorded earlier.
      submitted: submitted.length > 0 ? submitted.slice(0, SUBMITTED_MAX).map((s) => ({ label: s.label.slice(0, 1_000), value: s.value.slice(0, 4_000) })) : (cur?.submitted ?? []),
    }));
  }

  /** Jobs with a tailored resume, a cover letter or an application, most recently changed first. */
  async function list(): Promise<ReviewRow[]> {
    const [index, apps] = await Promise.all([deps.artifactIndex(), deps.applications.all()]);
    const rows = new Map<string, ReviewRow>();
    const row = (jobId: string): ReviewRow => {
      let r = rows.get(jobId);
      if (!r) {
        r = { jobId, title: '', company: '', resumeVersion: null, letterVersion: null, status: 'draft', appliedAt: null, updatedAt: 0 };
        rows.set(jobId, r);
      }
      return r;
    };
    for (const a of index) {
      const r = row(a.jobId);
      if (a.kind === 'resume') r.resumeVersion = Math.max(r.resumeVersion ?? 0, a.version);
      else r.letterVersion = Math.max(r.letterVersion ?? 0, a.version);
      r.updatedAt = Math.max(r.updatedAt, a.createdAt);
    }
    for (const app of apps) {
      const r = row(app.jobId);
      Object.assign(r, { status: app.status, appliedAt: app.appliedAt, title: app.job.title, company: app.job.company });
      r.updatedAt = Math.max(r.updatedAt, app.updatedAt);
    }
    const out: ReviewRow[] = [];
    for (const r of rows.values()) {
      const job = await deps.job(r.jobId);
      if (job) Object.assign(r, { title: job.title, company: job.company });
      // A job pruned from the list with no application left has nothing to review.
      if (job || r.status === 'applied') out.push(r);
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  return {
    list,
    view,
    setSkills,
    /** Mark applied from the Review page. */
    markApplied: async (jobId: string): Promise<Application> => {
      const job = await deps.job(jobId);
      if (!job) throw new ReviewError('not_found', 'That job is no longer in your list.');
      return markApplied(job, 'review', []);
    },
    /**
     * Mark applied from the panel on an application page. Resolves to null
     * when the page isn't a job in the user's list (the classic applied list
     * still records it).
     */
    markAppliedFromPage: async (pageUrl: string, submitted: readonly { label: string; value: string }[]): Promise<Application | null> => {
      const job = jobForPage(await deps.jobs(), pageUrl);
      return job ? markApplied(job, 'panel', submitted) : null;
    },
    /**
     * The job for a page the panel is on, for its Tailor button. A page that
     * isn't in the list yet is captured first (`capture`); null when neither
     * works, e.g. a page without a title.
     */
    jobIdForPage: async (pageUrl: string, capture: () => Promise<Job | null>): Promise<string | null> => {
      const found = jobForPage(await deps.jobs(), pageUrl);
      if (found) return found.id;
      return (await capture())?.id ?? null;
    },
    /** The ticked inferred skills for a job's files. */
    approved: async (jobId: string): Promise<Set<string>> => new Set((await deps.applications.get(jobId))?.approvedSkillIds ?? []),
  };
}

export type ReviewService = ReturnType<typeof reviewService>;
