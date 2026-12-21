// Filters and scores for discovered jobs (P3.4), worker side.
//
// - Filters run first and need no model (core/scoring/filters.ts): a job they
//   remove is never sent to one, so it costs nothing.
// - Jobs that pass are read once by the fast-tier model (TASKS.extractJob),
//   newest first and at most MAX_READS_PER_RUN per run, inside the user's
//   daily budget. The prompt holds the posting only, no profile data
//   (AGENTS §5.4); the reply is schema-validated and post-checked.
// - Scores are computed on read (core/scoring/assess.ts) from the stored
//   extraction and the current preferences and claims, so they never go
//   stale and changing preferences costs nothing.
//
// MV3 lifecycle (AGENTS §5.2): each extraction is written as soon as it
// returns; a run cut short resumes with the jobs still unread.
import { z } from 'zod';
import { buildExtractJobPrompt, extractionInputHash, EXTRACT_JOB_PROMPT_VERSION, postCheckExtraction, type JobExtraction } from '../../core/jobs/extraction';
import { workplaceFromText, type Job } from '../../core/jobs/job';
import { LlmError, llmErrorMessage, type LlmErrorKind } from '../../core/llm/errors';
import type { ChatMessage } from '../../core/llm/types';
import type { Preferences } from '../../core/preferences/schema';
import type { Claim } from '../../core/profile/claims';
import { assessJob, type Assessment } from '../../core/scoring/assess';
import { filterJob, type FilterReason } from '../../core/scoring/filters';
import { buildProfileIndex, scoreJob, type JobScore } from '../../core/scoring/rubric';
import { htmlToText, tidyText } from '../../core/text/htmlToText';
import type { Database } from '../../storage/db';
import { KV_STORE } from '../../storage/dataDb';
import type { ExtractionRecord, JobStore } from '../../storage/jobStore';
import { defineRecord } from '../../storage/record';
import { kvRecord } from '../../storage/repos/kv';

/** Most postings read per run: about 30 fast-tier calls every 6 hours. */
export const MAX_READS_PER_RUN = 30;
/** A posting that fails this many times in a row is left unread until it changes. */
export const MAX_ATTEMPTS = 3;
/** Jobs considered per run and per view, newest first. */
export const MAX_JOBS = 2_000;

export const SCORING_STATE_KEY = 'scoringState';
const stateSchema = z.object({
  /** Why the last run stopped reading early, in plain words; null when it didn't. */
  stopped: z.string().max(300).nullable().default(null),
  at: z.number().nullable().default(null),
});
export const SCORING_STATE = defineRecord({ name: 'scoringState', version: 1, schema: stateSchema });

/** Errors that would hit every job the same way: stop reading for this run. */
const STOP_KINDS = new Set<LlmErrorKind>(['no_key', 'auth', 'rate_limited', 'unavailable', 'network', 'timeout', 'budget']);

export interface ScoringAi {
  /** True when a provider and its key are set up. */
  available: () => Promise<boolean>;
  /** One extract_job call; `jobId` attributes its cost (AGENTS §5.4). */
  extract: (messages: readonly ChatMessage[], jobId: string) => Promise<JobExtraction>;
}

export interface ScoringDeps {
  db: Database;
  store: JobStore;
  preferences: () => Promise<Preferences>;
  claims: () => Promise<Claim[]>;
  ai: ScoringAi;
  now: () => number;
  log: { info: (msg: string, ctx?: Record<string, unknown>) => void; warn: (msg: string, ctx?: Record<string, unknown>) => void };
}

/** Where a job's reading stands. */
export type ReadState = 'done' | 'pending' | 'failed' | 'not_needed';

export interface JobAssessment {
  assessment: Assessment;
  read: ReadState;
}

export interface ReadSummary {
  read: number;
  failed: number;
  /** Jobs that pass the filters and are still unread. */
  pending: number;
  stopped: string | null;
}

export interface ScoringStatus {
  aiAvailable: boolean;
  shortlistAt: number;
  stopped: string | null;
}

function isCurrent(rec: ExtractionRecord | undefined, job: Job): boolean {
  return rec !== undefined && rec.inputHash === extractionInputHash(job) && rec.promptVersion === EXTRACT_JOB_PROMPT_VERSION;
}

function needsRead(rec: ExtractionRecord | undefined, job: Job): boolean {
  if (!isCurrent(rec, job) || !rec) return true;
  return rec.status === 'failed' && rec.attempts < MAX_ATTEMPTS;
}

function stopMessage(err: unknown): string {
  return err instanceof LlmError ? llmErrorMessage(err.kind) : 'Reading postings failed. The debug log has details.';
}

export function scoringService(deps: ScoringDeps) {
  const stateRec = kvRecord(deps.db, KV_STORE, SCORING_STATE_KEY, SCORING_STATE);

  const openJobs = async (): Promise<Job[]> => (await deps.store.jobs.recent(MAX_JOBS)).filter((j) => j.closedAt === null && j.duplicateOf === null);
  const extractionMap = async () => new Map((await deps.store.extractions.all()).map((e) => [e.jobId, e]));

  /** Reads the postings that pass the filters and haven't been read, newest first. */
  async function readPending(limit = MAX_READS_PER_RUN): Promise<ReadSummary> {
    const prefs = await deps.preferences();
    const recs = await extractionMap();
    const todo = (await openJobs()).filter((j) => filterJob(j, null, prefs).length === 0 && needsRead(recs.get(j.id), j));
    const summary: ReadSummary = { read: 0, failed: 0, pending: todo.length, stopped: null };
    if (todo.length === 0) return summary;
    if (!(await deps.ai.available())) {
      summary.stopped = 'AI is not set up, so postings are not read and scores leave out skills.';
      await stateRec.set({ stopped: summary.stopped, at: deps.now() });
      return summary;
    }
    for (const job of todo.slice(0, limit)) {
      const prior = recs.get(job.id);
      const base = { jobId: job.id, inputHash: extractionInputHash(job), promptVersion: EXTRACT_JOB_PROMPT_VERSION, at: deps.now() };
      try {
        const extraction = postCheckExtraction(await deps.ai.extract(buildExtractJobPrompt(job), job.id));
        await deps.store.extractions.put({ ...base, status: 'done', attempts: 0, extraction, error: null });
        summary.read++;
        summary.pending--;
      } catch (err) {
        deps.log.warn('reading a posting failed', { error: err });
        if (!(err instanceof LlmError) || STOP_KINDS.has(err.kind)) {
          summary.stopped = stopMessage(err);
          break;
        }
        const attempts = (isCurrent(prior, job) && prior?.status === 'failed' ? prior.attempts : 0) + 1;
        await deps.store.extractions.put({ ...base, status: 'failed', attempts, extraction: null, error: llmErrorMessage(err.kind) });
        summary.failed++;
        if (attempts >= MAX_ATTEMPTS) summary.pending--;
      }
    }
    await stateRec.set({ stopped: summary.stopped, at: deps.now() });
    deps.log.info('postings read', { read: summary.read, failed: summary.failed, pending: summary.pending });
    return summary;
  }

  /** Filter and score for each job given, from what is stored now. */
  async function assess(jobs: readonly Job[]): Promise<Map<string, JobAssessment>> {
    const [prefs, claims, recs] = await Promise.all([deps.preferences(), deps.claims(), extractionMap()]);
    const index = buildProfileIndex(claims, deps.now());
    const out = new Map<string, JobAssessment>();
    for (const job of jobs) {
      const rec = recs.get(job.id);
      const current = isCurrent(rec, job) ? rec : undefined;
      const extraction = current?.status === 'done' ? current.extraction : null;
      const assessment = assessJob(job, extraction, prefs, index);
      let read: ReadState;
      if (extraction) read = 'done';
      else if (filterJob(job, null, prefs).length > 0) read = 'not_needed';
      else if (current?.status === 'failed' && current.attempts >= MAX_ATTEMPTS) read = 'failed';
      else read = 'pending';
      out.set(job.id, { assessment, read });
    }
    return out;
  }

  return {
    readPending,
    assess,
    status: async (): Promise<ScoringStatus> => {
      const [prefs, state, aiAvailable] = await Promise.all([deps.preferences(), stateRec.get(), deps.ai.available()]);
      return { aiAvailable, shortlistAt: prefs.shortlistAt, stopped: state?.stopped ?? null };
    },

    /**
     * The panel's Analyze (ANALYZE_JOB): the same filters and rubric for the
     * posting on the page, from what the model read out of it. Nothing
     * sensitive goes back: the page shows no pay, so no salary criterion or
     * filter applies, and sponsorship reasons are left out.
     */
    scorePosting: async (
      posting: { title?: string | null; company?: string | null; location?: string | null; description: string },
      extraction: JobExtraction,
    ): Promise<{ score: JobScore; reasons: FilterReason[] }> => {
      const [prefs, claims] = await Promise.all([deps.preferences(), deps.claims()]);
      const location = (posting.location ?? '').trim();
      const raw = posting.description;
      const job: Job = {
        id: 'page',
        origin: 'manual',
        sourceId: null,
        externalId: '',
        url: 'https://example.invalid/',
        applyUrl: null,
        title: (posting.title ?? '').trim() || 'Untitled',
        company: (posting.company ?? '').trim(),
        locations: location ? [location] : [],
        workplace: workplaceFromText(location),
        employmentType: '',
        department: '',
        salary: null,
        description: /<\/?[a-z][^>]*>/i.test(raw) ? htmlToText(raw) : tidyText(raw),
        postedAt: null,
        firstSeenAt: 0,
        lastSeenAt: 0,
        closedAt: null,
        dedupeKey: '',
        duplicateOf: null,
      };
      const checked = postCheckExtraction(extraction);
      // The reply goes to the panel, which runs inside the job page. A
      // sponsorship reason would tell the page the user needs a visa: a
      // sensitive answer (Hard Rules 3 and 7) that stays in the web app.
      // The same goes for visa sponsorship marked as a wanted benefit.
      const pagePrefs: Preferences = { ...prefs, benefits: { ...prefs.benefits, visa_sponsorship: 'none' } };
      const reasons = filterJob(job, checked, pagePrefs).filter((r) => r.code !== 'sponsorship');
      return { score: scoreJob(job, checked, pagePrefs, buildProfileIndex(claims, deps.now())), reasons };
    },
  };
}

export type ScoringService = ReturnType<typeof scoringService>;
