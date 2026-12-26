// Applications (P5.5): one record per job. While the user reviews a job it
// holds the inferred skills they ticked; Mark applied turns it into the
// record of what was sent: the artifact versions, the skills confirmed at
// that moment and, when the panel saw the form, the submitted values.
// Extension-origin only (AGENTS §5.3): content scripts can't read it.
import { z } from 'zod';
import { promisify, type Database } from './db';
import { APPLICATIONS_STORE, BY_APPLICATION_STATUS } from './dataDb';
import { defineRecord, unwrapRecord, wrapRecord } from './record';
import { collection } from './repos/collection';

const id = z.string().min(1).max(800);
const artifactRef = z.object({ id, version: z.number().int().min(1) }).nullable();

export const SUBMITTED_MAX = 300;

export const applicationSchema = z.object({
  jobId: z.string().min(1).max(600),
  status: z.enum(['draft', 'applied']),
  updatedAt: z.number(),
  /** Inferred skill claims the user ticked in Review (Hard Rule 2). */
  approvedSkillIds: z.array(id).max(60),
  appliedAt: z.number().nullable(),
  /** Where Mark applied was clicked. */
  via: z.enum(['review', 'panel']).nullable(),
  job: z.object({ title: z.string().max(300), company: z.string().max(300), url: z.string().max(4_000) }),
  artifacts: z.object({ resume: artifactRef, coverLetter: artifactRef }),
  /** The form's values when the user marked it applied in the panel (labels and values, no files). */
  submitted: z.array(z.object({ label: z.string().max(1_000), value: z.string().max(4_000) })).max(SUBMITTED_MAX),
});
export type Application = z.infer<typeof applicationSchema>;

export const APPLICATION_RECORD = defineRecord({ name: 'application', version: 1, schema: applicationSchema });

export function emptyApplication(jobId: string, job: Application['job'], now: number): Application {
  return { jobId, status: 'draft', updatedAt: now, approvedSkillIds: [], appliedAt: null, via: null, job, artifacts: { resume: null, coverLetter: null }, submitted: [] };
}

export function applicationStore(db: Database) {
  const ctx = { db: db.name, store: APPLICATIONS_STORE };
  const items = collection<Application>(db, { store: APPLICATIONS_STORE, record: APPLICATION_RECORD, keyOf: (a) => a.jobId });
  return {
    get: (jobId: string) => items.get(jobId),
    all: () => items.getAll(),
    applied: () => items.getAllByIndex(BY_APPLICATION_STATUS, 'applied'),
    /** Atomic read-modify-write of one job's record. */
    update: (jobId: string, fn: (cur: Application | undefined) => Application): Promise<Application> =>
      db.transaction(APPLICATIONS_STORE, 'readwrite', async (tx) => {
        const os = tx.objectStore(APPLICATIONS_STORE);
        const cur = unwrapRecord(APPLICATION_RECORD, await promisify(os.get(jobId)), ctx);
        const next = fn(cur);
        await promisify(os.put(wrapRecord(APPLICATION_RECORD, next, ctx), jobId));
        return next;
      }),
  };
}

export type ApplicationStore = ReturnType<typeof applicationStore>;
