// Generated artifacts (P5.1, P5.3): every tailored resume and cover letter
// version for a job, with
// the prompt version and model that made it and the verifier's report
// (AGENTS §5.4: every artifact records its prompt version and model).
// Extension-origin only (§5.3).
import { z } from 'zod';
import { letterSchema } from '../core/tailor/coverLetter';
import { tailoredResumeSchema, tailorReportSchema } from '../core/tailor/resume';
import { promisify, type Database } from './db';
import { ARTIFACTS_STORE, BY_ARTIFACT_JOB } from './dataDb';
import { defineRecord, unwrapRecord, wrapRecord } from './record';
import { collection } from './repos/collection';

/** Where the text came from: a model (with its prompt version), or the user's own words when AI wasn't used. */
export const artifactOriginSchema = z.object({
  promptVersion: z.number().int().min(0),
  provider: z.string().max(60).nullable(),
  model: z.string().max(200).nullable(),
  usd: z.number().min(0).nullable(),
});

const common = {
  /** `${jobId}#${kind}#${version}`. */
  id: z.string().min(1).max(800),
  jobId: z.string().min(1).max(600),
  /** Counts up per job and kind. */
  version: z.number().int().min(1),
  createdAt: z.number(),
  origin: artifactOriginSchema,
  report: tailorReportSchema,
};

// Records saved before cover letters existed are resume artifacts and still parse.
export const artifactSchema = z.discriminatedUnion('kind', [
  z.object({ ...common, kind: z.literal('resume'), resume: tailoredResumeSchema }),
  z.object({ ...common, kind: z.literal('cover_letter'), letter: letterSchema }),
]);
export type Artifact = z.infer<typeof artifactSchema>;
export type ArtifactKind = Artifact['kind'];
export type ResumeArtifact = Extract<Artifact, { kind: 'resume' }>;
export type LetterArtifact = Extract<Artifact, { kind: 'cover_letter' }>;
type Unsaved<T> = T extends unknown ? Omit<T, 'id' | 'version'> : never;
export type NewArtifact = Unsaved<Artifact>;

export const ARTIFACT_RECORD = defineRecord({ name: 'artifact', version: 1, schema: artifactSchema });

/** Versions kept per job and kind; older ones are deleted. */
export const MAX_VERSIONS = 10;

export function artifactStore(db: Database) {
  const ctx = { db: db.name, store: ARTIFACTS_STORE };
  const items = collection<Artifact>(db, { store: ARTIFACTS_STORE, record: ARTIFACT_RECORD, keyOf: (a) => a.id });

  return {
    /** A job's artifacts, newest version first. */
    forJob: async (jobId: string): Promise<Artifact[]> => (await items.getAllByIndex(BY_ARTIFACT_JOB, jobId)).sort((a, b) => b.version - a.version || a.kind.localeCompare(b.kind)),
    latestResume: async (jobId: string): Promise<ResumeArtifact | undefined> =>
      (await items.getAllByIndex(BY_ARTIFACT_JOB, jobId)).filter((a): a is ResumeArtifact => a.kind === 'resume').sort((a, b) => b.version - a.version)[0],
    latestLetter: async (jobId: string): Promise<LetterArtifact | undefined> =>
      (await items.getAllByIndex(BY_ARTIFACT_JOB, jobId)).filter((a): a is LetterArtifact => a.kind === 'cover_letter').sort((a, b) => b.version - a.version)[0],
    get: (id: string) => items.get(id),
    /** Every artifact's job, kind, version and date, without the content. */
    index: async (): Promise<Pick<Artifact, 'jobId' | 'kind' | 'version' | 'createdAt'>[]> =>
      (await items.getAll()).map((a) => ({ jobId: a.jobId, kind: a.kind, version: a.version, createdAt: a.createdAt })),
    /** Saves the next version, in one transaction, and prunes beyond MAX_VERSIONS. */
    add: <T extends NewArtifact>(a: T): Promise<T & { id: string; version: number }> =>
      db.transaction(ARTIFACTS_STORE, 'readwrite', async (tx) => {
        const os = tx.objectStore(ARTIFACTS_STORE);
        const raws = await promisify(os.index(BY_ARTIFACT_JOB).getAll(a.jobId));
        const same = raws.map((r) => unwrapRecord(ARTIFACT_RECORD, r, ctx)).filter((x): x is Artifact => x !== undefined && x.kind === a.kind);
        const version = same.reduce((m, x) => Math.max(m, x.version), 0) + 1;
        const next = { ...a, id: `${a.jobId}#${a.kind}#${String(version)}`, version };
        await promisify(os.put(wrapRecord(ARTIFACT_RECORD, next, ctx), next.id));
        for (const old of same.sort((x, y) => y.version - x.version).slice(MAX_VERSIONS - 1)) await promisify(os.delete(old.id));
        return next;
      }),
  };
}

export type ArtifactStore = ReturnType<typeof artifactStore>;
