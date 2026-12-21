// Discovery storage (P3.2–P3.3): job boards and the jobs found on them.
// Extension-origin only (AGENTS §5.3). A board's run is folded in with one
// transaction, so a worker killed mid-write leaves the previous state.
import { z } from 'zod';
import { jobExtractionSchema } from '../core/jobs/extraction';
import { jobSchema, type Job, type NormalizedJob } from '../core/jobs/job';
import { expiredJobIds, mergeBoard, type BoardMerge } from '../core/jobs/merge';
import { jobSourceSchema, type JobSource, type LastRun } from '../core/jobs/source';
import { dedupeKeyOf } from '../core/jobs/job';
import { promisify, type Database } from './db';
import { BY_FIRST_SEEN, BY_JOB_SOURCE, JOB_EXTRACTIONS_STORE, JOB_SOURCES_STORE, JOBS_STORE } from './dataDb';
import { defineRecord, unwrapRecord, wrapRecord } from './record';
import { collection } from './repos/collection';

/** What the model read out of one job (P3.4), or why it couldn't. */
export const extractionRecordSchema = z.object({
  jobId: z.string().min(1).max(600),
  /** extractionInputHash() of the title and text it read; a changed posting is read again. */
  inputHash: z.string().max(64),
  promptVersion: z.number().int().min(1),
  status: z.enum(['done', 'failed']),
  /** Failed attempts in a row; reset by success. */
  attempts: z.number().int().min(0),
  extraction: jobExtractionSchema.nullable(),
  /** Plain-language reason for a failure; never model output. */
  error: z.string().max(300).nullable(),
  at: z.number(),
});
export type ExtractionRecord = z.infer<typeof extractionRecordSchema>;

export const JOB_RECORDS = {
  source: defineRecord({ name: 'jobSource', version: 1, schema: jobSourceSchema }),
  job: defineRecord({ name: 'job', version: 1, schema: jobSchema }),
  extraction: defineRecord({ name: 'jobExtraction', version: 1, schema: extractionRecordSchema }),
} as const;

export function jobStore(db: Database) {
  const ctx = { db: db.name, store: JOBS_STORE };
  const sources = collection<JobSource>(db, { store: JOB_SOURCES_STORE, record: JOB_RECORDS.source, keyOf: (s) => s.id });
  const jobs = collection<Job>(db, { store: JOBS_STORE, record: JOB_RECORDS.job, keyOf: (j) => j.id });
  const extractions = collection<ExtractionRecord>(db, { store: JOB_EXTRACTIONS_STORE, record: JOB_RECORDS.extraction, keyOf: (e) => e.jobId });
  const readJobs = async (os: IDBObjectStore): Promise<Job[]> =>
    (await promisify(os.getAll())).map((raw) => unwrapRecord(JOB_RECORDS.job, raw, ctx)).filter((j): j is Job => j !== undefined);

  return {
    sources: {
      list: async (): Promise<JobSource[]> => (await sources.getAll()).sort((a, b) => a.createdAt - b.createdAt),
      get: (id: string) => sources.get(id),
      put: (s: JobSource) => sources.put(s),
      count: () => sources.count(),
      setLastRun: (id: string, lastRun: LastRun): Promise<void> =>
        db.transaction(JOB_SOURCES_STORE, 'readwrite', async (tx) => {
          const os = tx.objectStore(JOB_SOURCES_STORE);
          const cur = unwrapRecord(JOB_RECORDS.source, await promisify(os.get(id)), { db: db.name, store: JOB_SOURCES_STORE });
          if (!cur) return; // removed while running
          await promisify(os.put(wrapRecord(JOB_RECORDS.source, { ...cur, lastRun }), id));
        }),
      /** Removes a board and the jobs only it found. */
      remove: (id: string): Promise<number> =>
        db.transaction([JOB_SOURCES_STORE, JOBS_STORE, JOB_EXTRACTIONS_STORE], 'readwrite', async (tx) => {
          await promisify(tx.objectStore(JOB_SOURCES_STORE).delete(id));
          const js = tx.objectStore(JOBS_STORE);
          const xs = tx.objectStore(JOB_EXTRACTIONS_STORE);
          const keys = await promisify(js.index(BY_JOB_SOURCE).getAllKeys(id));
          for (const k of keys) {
            await promisify(js.delete(k));
            await promisify(xs.delete(k));
          }
          return keys.length;
        }),
    },

    jobs: {
      get: (id: string) => jobs.get(id),
      count: () => jobs.count(),
      bySource: (sourceId: string) => jobs.getAllByIndex(BY_JOB_SOURCE, sourceId),
      /** Newest first. */
      recent: async (limit: number): Promise<Job[]> => (await jobs.getAllByIndex(BY_FIRST_SEEN)).reverse().slice(0, limit),
      /** Folds one board's postings in (merge.ts), in one transaction. */
      applyBoard: (sourceId: string, incoming: readonly NormalizedJob[], now: number): Promise<BoardMerge> =>
        db.transaction(JOBS_STORE, 'readwrite', async (tx) => {
          const os = tx.objectStore(JOBS_STORE);
          const merge = mergeBoard(await readJobs(os), sourceId, incoming, now);
          for (const j of merge.upserts) await promisify(os.put(wrapRecord(JOB_RECORDS.job, j, ctx), j.id));
          return merge;
        }),
      /**
       * A job the user saved from the panel (manual capture). Same URL again
       * refreshes it; a match with an open board job is kept as its duplicate.
       */
      capture: (job: NormalizedJob, now: number): Promise<Job> =>
        db.transaction(JOBS_STORE, 'readwrite', async (tx) => {
          const os = tx.objectStore(JOBS_STORE);
          const all = await readJobs(os);
          const prior = all.find((j) => j.id === job.id);
          const dedupeKey = dedupeKeyOf(job);
          const twin = all.find((j) => j.id !== job.id && j.closedAt === null && j.duplicateOf === null && j.dedupeKey === dedupeKey);
          const next: Job = prior
            ? { ...prior, ...job, lastSeenAt: now, closedAt: null, dedupeKey }
            : { ...job, firstSeenAt: now, lastSeenAt: now, closedAt: null, dedupeKey, duplicateOf: twin?.id ?? null };
          await promisify(os.put(wrapRecord(JOB_RECORDS.job, next, ctx), next.id));
          return next;
        }),
      /** Deletes jobs closed for longer than the retention period. */
      pruneExpired: (now: number): Promise<number> =>
        db.transaction([JOBS_STORE, JOB_EXTRACTIONS_STORE], 'readwrite', async (tx) => {
          const os = tx.objectStore(JOBS_STORE);
          const xs = tx.objectStore(JOB_EXTRACTIONS_STORE);
          const ids = expiredJobIds(await readJobs(os), now);
          for (const id of ids) {
            await promisify(os.delete(id));
            await promisify(xs.delete(id));
          }
          return ids.length;
        }),
    },

    extractions: {
      get: (jobId: string) => extractions.get(jobId),
      all: () => extractions.getAll(),
      put: (e: ExtractionRecord) => extractions.put(e),
    },
  };
}

export type JobStore = ReturnType<typeof jobStore>;
