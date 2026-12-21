// Background discovery (P3.1–P3.3), worker side: the boards the user added,
// a run over all of them, and manual capture from the panel.
//
// MV3 lifecycle (AGENTS §5.2): run state and host pacing live in IndexedDB.
// A run marks itself `running` before its first request; one killed with the
// worker is replaced after STALE_RUN_MS. Each board's result is written in
// one transaction, so a run is resumable board by board.
//
// Trust: board replies are untrusted (connectors.ts validates and sanitizes
// them). Requests go only to the three posting-API hosts, without cookies,
// only for boards the user added, and only once their optional host
// permission is granted.
import { z } from 'zod';
import { boardApiUrl, parseBoardReply } from '../../core/jobs/connectors';
import { canonicalUrl, workplaceFromText, type Job, type NormalizedJob } from '../../core/jobs/job';
import { MAX_SOURCES, type JobSource, type LastRun } from '../../core/jobs/source';
import { paceStateSchema, parseRetryAfterHeader, recordRequest, recordSuccess, recordThrottle, waitFor, type PaceState } from '../../core/jobs/pacing';
import { DISCOVERY_ORIGINS, parseBoardUrl, policyForUrl } from '../../core/sources/policy';
import { htmlToText, tidyText } from '../../core/text/htmlToText';
import type { Database } from '../../storage/db';
import { KV_STORE } from '../../storage/dataDb';
import type { JobStore } from '../../storage/jobStore';
import { defineRecord } from '../../storage/record';
import { kvRecord } from '../../storage/repos/kv';
import type { JobAssessment, ReadSummary, ScoringService, ScoringStatus } from './scoringService';

export const DISCOVERY_STATE_KEY = 'discoveryState';
/** The schedule (owner decision, 2026-12-20): every 6 hours while Chrome is open. */
export const DISCOVERY_PERIOD_MINUTES = 6 * 60;
export const STALE_RUN_MS = 10 * 60 * 1000;
/** An unforced run this soon after the last one is skipped (startup + alarm together). */
export const MIN_RUN_GAP_MS = 30 * 60 * 1000;
export const FETCH_TIMEOUT_MS = 30_000;
/** Longest pacing wait inside a run; a longer backoff skips the board until next time. */
export const MAX_INLINE_WAIT_MS = 15_000;
export const MAX_REPLY_BYTES = 25 * 1024 * 1024;

const stateSchema = z.object({
  running: z.boolean().default(false),
  startedAt: z.number().nullable().default(null),
  finishedAt: z.number().nullable().default(null),
  pace: paceStateSchema.default({}),
});
type DiscoveryState = z.infer<typeof stateSchema>;
export const DISCOVERY_STATE = defineRecord({ name: 'discoveryState', version: 1, schema: stateSchema });

export interface DiscoveryDeps {
  db: Database;
  store: JobStore;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** chrome.permissions.contains for one origin pattern. */
  hasPermission: (origin: string) => Promise<boolean>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  log: { info: (msg: string, ctx?: Record<string, unknown>) => void; warn: (msg: string, ctx?: Record<string, unknown>) => void };
  /** Filters, reading and scores (P3.4). */
  scoring: Pick<ScoringService, 'readPending' | 'assess' | 'status'>;
}

export interface RunSummary {
  status: 'done' | 'busy' | 'skipped';
  boards: number;
  added: number;
  closed: number;
  failed: number;
  /** Postings read for scoring this run. */
  read: number;
}

export type ListedJob = JobAssessment & { job: Job };

export interface JobsView {
  sources: JobSource[];
  /** Newest first; duplicates of another job left out. */
  jobs: ListedJob[];
  scoring: ScoringStatus & { pending: number };
  total: number;
  lastRunAt: number | null;
  running: boolean;
  nextRunInMinutes: number;
}

/** Thrown for problems the user should see as they are. */
export class DiscoveryError extends Error {
  override readonly name = 'DiscoveryError';
}

function fnv1a(s: string): string {
  let h = 0xcbf29ce484222325n;
  for (const ch of new TextEncoder().encode(s)) {
    h ^= BigInt(ch);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}

export function discoveryService(deps: DiscoveryDeps) {
  const stateRec = kvRecord(deps.db, KV_STORE, DISCOVERY_STATE_KEY, DISCOVERY_STATE);
  const fresh = (): DiscoveryState => stateSchema.parse({});
  const getState = async () => (await stateRec.get()) ?? fresh();
  const update = async (f: (s: DiscoveryState) => DiscoveryState) => (await stateRec.update((cur) => f(cur ?? fresh()))) ?? fresh();
  const setPace = (f: (p: PaceState) => PaceState) => update((s) => ({ ...s, pace: f(s.pace) }));

  async function runBoard(source: JobSource): Promise<LastRun> {
    const now = deps.now();
    const fail = (error: string): LastRun => ({ at: now, ok: false, found: 0, added: 0, closed: 0, skipped: 0, error });
    const origin = DISCOVERY_ORIGINS[source.ats];
    if (!(await deps.hasPermission(origin))) {
      return fail(`AutoJobMatch no longer has permission to read ${new URL(origin.replace('/*', '/')).host}. Turn this board off and on again to allow it.`);
    }
    const url = boardApiUrl(source.ats, source.board);
    const host = new URL(url).host;
    const wait = waitFor((await getState()).pace, host, deps.now());
    if (wait > MAX_INLINE_WAIT_MS) return fail('The board asked us to slow down; it will be checked again later.');
    if (wait > 0) await deps.sleep(wait);
    await setPace((p) => recordRequest(p, host, deps.now()));

    const ctrl = new AbortController();
    const timer = setTimeout(() => { ctrl.abort(); }, FETCH_TIMEOUT_MS);
    let res: Response;
    try {
      res = await deps.fetch(url, { signal: ctrl.signal, credentials: 'omit', redirect: 'error', headers: { Accept: 'application/json' } });
    } catch (err) {
      clearTimeout(timer);
      deps.log.warn('board request failed', { ats: source.ats, error: err });
      await setPace((p) => recordThrottle(p, host, deps.now(), null));
      return fail(ctrl.signal.aborted ? 'The board took too long to answer.' : 'Could not reach the board. Check your connection.');
    }
    try {
      if (res.status === 404) return fail('Board not found. Check the careers page URL.');
      if (res.status === 429 || res.status >= 500) {
        await setPace((p) => recordThrottle(p, host, deps.now(), parseRetryAfterHeader(res.headers.get('retry-after'), deps.now())));
        return fail(`The board is busy (HTTP ${String(res.status)}); it will be checked again later.`);
      }
      if (!res.ok) return fail(`The board refused the request (HTTP ${String(res.status)}).`);
      const length = Number(res.headers.get('content-length') ?? '0');
      if (length > MAX_REPLY_BYTES) return fail('The board sent too much data.');
      const text = await res.text();
      if (text.length > MAX_REPLY_BYTES) return fail('The board sent too much data.');
      let parsed;
      try {
        parsed = parseBoardReply(source.ats, source.board, JSON.parse(text) as unknown, source.label);
      } catch (err) {
        deps.log.warn('board reply did not parse', { ats: source.ats, error: err });
        return fail("The board's reply wasn't in the expected format.");
      }
      const merge = await deps.store.jobs.applyBoard(source.id, parsed.jobs, deps.now());
      await setPace((p) => recordSuccess(p, host));
      return { at: now, ok: true, found: parsed.jobs.length, added: merge.added, closed: merge.closed, skipped: parsed.skipped, error: null };
    } finally {
      clearTimeout(timer);
    }
  }

  async function runSource(source: JobSource): Promise<LastRun> {
    let lastRun: LastRun;
    try {
      lastRun = await runBoard(source);
    } catch (err) {
      deps.log.warn('board run failed', { ats: source.ats, error: err });
      lastRun = { at: deps.now(), ok: false, found: 0, added: 0, closed: 0, skipped: 0, error: 'Checking this board failed. The debug log has details.' };
    }
    await deps.store.sources.setLastRun(source.id, lastRun);
    return lastRun;
  }

  /** Checks every enabled board. Unforced runs skip when one ran in the last 30 minutes. */
  async function runAll(opts: { force?: boolean } = {}): Promise<RunSummary> {
    const now = deps.now();
    const state = await getState();
    const summary: RunSummary = { status: 'done', boards: 0, added: 0, closed: 0, failed: 0, read: 0 };
    if (state.running && state.startedAt !== null && now - state.startedAt < STALE_RUN_MS) return { ...summary, status: 'busy' };
    if (!opts.force && state.finishedAt !== null && now - state.finishedAt < MIN_RUN_GAP_MS) return { ...summary, status: 'skipped' };
    await update((s) => ({ ...s, running: true, startedAt: now }));
    try {
      for (const source of await deps.store.sources.list()) {
        if (!source.enabled) continue;
        const r = await runSource(source);
        summary.boards++;
        summary.added += r.added;
        summary.closed += r.closed;
        if (!r.ok) summary.failed++;
      }
      await deps.store.jobs.pruneExpired(deps.now());
      summary.read = (await readSafely())?.read ?? 0;
      deps.log.info('discovery run finished', { ...summary });
      return summary;
    } finally {
      await update((s) => ({ ...s, running: false, finishedAt: deps.now() }));
    }
  }

  async function readSafely(): Promise<ReadSummary | null> {
    try {
      return await deps.scoring.readPending();
    } catch (err) {
      deps.log.warn('reading postings failed', { error: err });
      return null;
    }
  }

  /**
   * Reads unread postings outside a board run (after a manual capture).
   * Skipped while a run holds the lock; the run reads them itself.
   */
  async function readNow(): Promise<ReadSummary | null> {
    const state = await getState();
    if (state.running && state.startedAt !== null && deps.now() - state.startedAt < STALE_RUN_MS) return null;
    await update((s) => ({ ...s, running: true, startedAt: deps.now() }));
    try {
      return await readSafely();
    } finally {
      await update((s) => ({ ...s, running: false }));
    }
  }

  /** Startup catch-up: runs once if the schedule was missed while Chrome was closed. */
  async function catchUp(): Promise<RunSummary | null> {
    const state = await getState();
    const due = state.finishedAt === null || deps.now() - state.finishedAt >= DISCOVERY_PERIOD_MINUTES * 60_000;
    if (!due) return null;
    if ((await deps.store.sources.list()).every((s) => !s.enabled)) return null;
    return runAll();
  }

  async function view(limit = 300): Promise<JobsView> {
    const [sources, recent, total, state, status] = await Promise.all([
      deps.store.sources.list(),
      deps.store.jobs.recent(limit * 2),
      deps.store.jobs.count(),
      getState(),
      deps.scoring.status(),
    ]);
    const shown = recent.filter((j) => j.duplicateOf === null).slice(0, limit);
    const assessed = await deps.scoring.assess(shown);
    const jobs: ListedJob[] = [];
    for (const job of shown) {
      const a = assessed.get(job.id);
      if (a) jobs.push({ job, ...a });
    }
    const pending = jobs.filter((j) => j.job.closedAt === null && j.read === 'pending').length;
    const nextAt = state.finishedAt === null ? 0 : state.finishedAt + DISCOVERY_PERIOD_MINUTES * 60_000;
    return {
      sources,
      jobs,
      scoring: { ...status, pending },
      total,
      lastRunAt: state.finishedAt,
      running: state.running && state.startedAt !== null && deps.now() - state.startedAt < STALE_RUN_MS,
      nextRunInMinutes: Math.max(0, Math.round((nextAt - deps.now()) / 60_000)),
    };
  }

  return {
    view,
    runAll,
    catchUp,
    readNow,
    /**
     * Adds a board from a careers URL and checks it at once. The page asks
     * for the API host permission first (it needs the user's click).
     */
    addSource: async (input: { url: string; label: string }): Promise<{ source: JobSource; lastRun: LastRun }> => {
      const ref = parseBoardUrl(input.url);
      if (!ref) throw new DiscoveryError('That is not a Greenhouse, Lever or Ashby careers page URL.');
      const id = `${ref.ats}:${ref.board}`;
      const prior = await deps.store.sources.get(id);
      if (!prior && (await deps.store.sources.count()) >= MAX_SOURCES) throw new DiscoveryError(`You can add up to ${String(MAX_SOURCES)} boards.`);
      const label = input.label.trim().slice(0, 200) || ref.board;
      const source: JobSource = prior
        ? { ...prior, enabled: true, label }
        : { id, ats: ref.ats, board: ref.board, label, enabled: true, createdAt: deps.now(), lastRun: null };
      await deps.store.sources.put(source);
      const lastRun = await runSource(source);
      return { source: { ...source, lastRun }, lastRun };
    },
    setEnabled: async (id: string, enabled: boolean): Promise<JobSource> => {
      const cur = await deps.store.sources.get(id);
      if (!cur) throw new DiscoveryError('No such board.');
      const next = { ...cur, enabled };
      await deps.store.sources.put(next);
      return next;
    },
    removeSource: (id: string) => deps.store.sources.remove(id),

    /**
     * Manual capture: a job the user saved from the panel. Only http(s)
     * pages; the description is sanitized like any board's.
     */
    capture: async (input: { title?: string | null; company?: string | null; location?: string | null; url?: string | null; description?: string | null }): Promise<Job | null> => {
      const url = input.url ? canonicalUrl(input.url) : null;
      const title = (input.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
      if (!url || !title) return null;
      const host = new URL(url).host;
      const location = (input.location ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
      const raw = input.description ?? '';
      const job: NormalizedJob = {
        id: `manual:${host}:${fnv1a(url)}`,
        origin: 'manual',
        sourceId: null,
        externalId: fnv1a(url),
        url,
        applyUrl: null,
        title,
        company: (input.company ?? '').replace(/\s+/g, ' ').trim().slice(0, 500),
        locations: location ? [location] : [],
        workplace: workplaceFromText(location),
        employmentType: '',
        department: '',
        salary: null,
        description: /<\/?[a-z][^>]*>/i.test(raw) ? htmlToText(raw) : tidyText(raw),
        postedAt: null,
      };
      deps.log.info('job captured', { site: policyForUrl(url).id });
      return deps.store.jobs.capture(job, deps.now());
    },
  };
}

export type DiscoveryService = ReturnType<typeof discoveryService>;
