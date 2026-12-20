// The Master Profile in IndexedDB (P2.2): resumes, claims and conflicts.
// Content scripts can't open this database (AGENTS §5.3); pages reach it
// through extension-page-only messages.
//
// Every change that spans stores (adding or removing a resume) runs in one
// transaction, reading the claims it merges against inside that transaction,
// so two pages adding resumes at once can't lose or duplicate claims.
import { claimSchema, conflictSchema, resumeSchema, type Claim, type ClaimConflict, type ClaimStatus, type Resume } from '../core/profile/claims';
import type { Extracted } from '../core/profile/extract';
import { mergeResume, type MergeResult } from '../core/profile/merge';
import { promisify, StorageError, type Database } from './db';
import { BY_CONFLICT_STATUS, BY_SOURCE_RESUME, BY_STATUS, CLAIMS_STORE, CONFLICTS_STORE, RESUMES_STORE } from './dataDb';
import { defineRecord, unwrapRecord, wrapRecord, type RecordDef } from './record';
import { collection } from './repos/collection';

export const PROFILE_RECORDS = {
  resume: defineRecord({ name: 'resume', version: 1, schema: resumeSchema }),
  claim: defineRecord({ name: 'claim', version: 1, schema: claimSchema }),
  conflict: defineRecord({ name: 'claimConflict', version: 1, schema: conflictSchema }),
} as const;

/** What a caller supplies for a new resume. The store decides isDefault: the first resume, or when asked. */
export type NewResume = Omit<Resume, 'isDefault'>;

/** Statuses a user can set directly. `inferred` comes only from the inference job (P2.6). */
export type UserClaimStatus = Exclude<ClaimStatus, 'inferred'>;

export interface RemoveResult {
  /** Claims deleted because this resume was their only source and the user never confirmed them. */
  deletedClaimIds: string[];
  /** Claims kept that no longer have this resume as a source. */
  detachedClaimIds: string[];
}

const ALL = [RESUMES_STORE, CLAIMS_STORE, CONFLICTS_STORE];

export function profileStore(db: Database, newId: () => string = () => crypto.randomUUID()) {
  const ctx = (store: string) => ({ db: db.name, store });
  const resumes = collection<Resume>(db, { store: RESUMES_STORE, record: PROFILE_RECORDS.resume, keyOf: (r) => r.id });
  const claims = collection<Claim>(db, { store: CLAIMS_STORE, record: PROFILE_RECORDS.claim, keyOf: (c) => c.id });
  const conflicts = collection<ClaimConflict>(db, { store: CONFLICTS_STORE, record: PROFILE_RECORDS.conflict, keyOf: (c) => c.id });

  const readAll = async <T>(os: IDBObjectStore, def: RecordDef<T>): Promise<T[]> =>
    (await promisify(os.getAll())).map((raw) => unwrapRecord(def, raw, ctx(os.name))).filter((v): v is T => v !== undefined);
  const put = <T>(os: IDBObjectStore, def: RecordDef<T>, value: T, key: string) =>
    promisify(os.put(wrapRecord(def, value, ctx(os.name)), key));

  return {
    resumes: {
      list: async (): Promise<Resume[]> => (await resumes.getAll()).sort((a, b) => a.createdAt - b.createdAt),
      get: (id: string) => resumes.get(id),
      /**
       * Adds a parsed resume and merges its claims into the profile, all in
       * one transaction. The first resume becomes the default, as does any
       * resume added with `makeDefault`.
       */
      add: (resume: NewResume, extracted: Extracted, opts: { makeDefault?: boolean } = {}): Promise<MergeResult> =>
        db.transaction(ALL, 'readwrite', async (tx) => {
          const rs = tx.objectStore(RESUMES_STORE);
          const cs = tx.objectStore(CLAIMS_STORE);
          const fs = tx.objectStore(CONFLICTS_STORE);
          const existingResumes = await readAll(rs, PROFILE_RECORDS.resume);
          if (existingResumes.some((r) => r.id === resume.id)) {
            throw new StorageError('A resume with this id already exists', { ...ctx(RESUMES_STORE), op: 'add' });
          }
          const isDefault = opts.makeDefault === true || existingResumes.length === 0;
          if (isDefault) {
            for (const r of existingResumes) if (r.isDefault) await put(rs, PROFILE_RECORDS.resume, { ...r, isDefault: false }, r.id);
          }
          await put(rs, PROFILE_RECORDS.resume, { ...resume, isDefault }, resume.id);

          const result = mergeResume(await readAll(cs, PROFILE_RECORDS.claim), extracted, { resumeId: resume.id, now: resume.parsedAt, newId });
          for (const c of result.upserts) await put(cs, PROFILE_RECORDS.claim, c, c.id);
          for (const f of result.conflicts) await put(fs, PROFILE_RECORDS.conflict, f, f.id);
          return result;
        }),
      /** Updates a resume's label, role tracks or default flag. Making one default clears the others. */
      update: (id: string, patch: Partial<Pick<Resume, 'label' | 'roleTracks' | 'isDefault'>>, now = Date.now()): Promise<Resume> =>
        db.transaction(RESUMES_STORE, 'readwrite', async (tx) => {
          const rs = tx.objectStore(RESUMES_STORE);
          const all = await readAll(rs, PROFILE_RECORDS.resume);
          const current = all.find((r) => r.id === id);
          if (!current) throw new StorageError('No such resume', { ...ctx(RESUMES_STORE), op: 'update' });
          const next: Resume = { ...current, ...patch, updatedAt: now };
          if (patch.isDefault === true) {
            for (const r of all) if (r.id !== id && r.isDefault) await put(rs, PROFILE_RECORDS.resume, { ...r, isDefault: false, updatedAt: now }, r.id);
          }
          await put(rs, PROFILE_RECORDS.resume, next, id);
          return next;
        }),
      /**
       * Removes a resume. Its claims lose it as a source. A claim left with no
       * source is deleted only if it came from a resume parse and the user
       * never confirmed or rejected it; a role is kept while any achievement
       * under it is kept. Conflicts involving deleted claims go too. If the
       * default resume goes, the oldest remaining one becomes the default.
       */
      remove: (id: string, now = Date.now()): Promise<RemoveResult> =>
        db.transaction(ALL, 'readwrite', async (tx) => {
          const rs = tx.objectStore(RESUMES_STORE);
          const cs = tx.objectStore(CLAIMS_STORE);
          const fs = tx.objectStore(CONFLICTS_STORE);
          const target = unwrapRecord(PROFILE_RECORDS.resume, await promisify(rs.get(id)), ctx(RESUMES_STORE));
          if (!target) return { deletedClaimIds: [], detachedClaimIds: [] };
          await promisify(rs.delete(id));
          if (target.isDefault) {
            const rest = (await readAll(rs, PROFILE_RECORDS.resume)).sort((a, b) => a.createdAt - b.createdAt);
            const next = rest[0];
            if (next) await put(rs, PROFILE_RECORDS.resume, { ...next, isDefault: true, updatedAt: now }, next.id);
          }

          const linked = (await promisify(cs.index(BY_SOURCE_RESUME).getAll(id))).map((raw) => unwrapRecord(PROFILE_RECORDS.claim, raw, ctx(CLAIMS_STORE))).filter((c): c is Claim => c !== undefined);
          const orphan = (c: Claim) => c.sourceResumeIds.length === 1 && c.source === 'resume_parse' && c.status === 'proposed';
          const doomed = new Set(linked.filter(orphan).map((c) => c.id));
          // Keep a role while any of its achievements survives.
          const all = await readAll(cs, PROFILE_RECORDS.claim);
          for (const c of all) {
            if (c.data.kind === 'achievement' && !doomed.has(c.id)) doomed.delete(c.data.roleId);
          }
          const detached: string[] = [];
          for (const c of linked) {
            if (doomed.has(c.id)) {
              await promisify(cs.delete(c.id));
            } else {
              await put(cs, PROFILE_RECORDS.claim, { ...c, sourceResumeIds: c.sourceResumeIds.filter((r) => r !== id), updatedAt: now }, c.id);
              detached.push(c.id);
            }
          }
          for (const f of await readAll(fs, PROFILE_RECORDS.conflict)) {
            if (f.claimIds.some((cid) => doomed.has(cid))) await promisify(fs.delete(f.id));
          }
          return { deletedClaimIds: [...doomed], detachedClaimIds: detached };
        }),
    },

    claims: {
      list: () => claims.getAll(),
      get: (id: string) => claims.get(id),
      byResume: (resumeId: string) => claims.getAllByIndex(BY_SOURCE_RESUME, resumeId),
      byStatus: (status: ClaimStatus) => claims.getAllByIndex(BY_STATUS, status),
      /** The user confirms, rejects, or sends a claim back to proposed. */
      setStatus: (id: string, status: UserClaimStatus, now = Date.now()): Promise<Claim> =>
        db.transaction(CLAIMS_STORE, 'readwrite', async (tx) => {
          const cs = tx.objectStore(CLAIMS_STORE);
          const current = unwrapRecord(PROFILE_RECORDS.claim, await promisify(cs.get(id)), ctx(CLAIMS_STORE));
          if (!current) throw new StorageError('No such claim', { ...ctx(CLAIMS_STORE), op: 'setStatus' });
          const next: Claim = { ...current, status, updatedAt: now };
          await put(cs, PROFILE_RECORDS.claim, next, id);
          return next;
        }),
    },

    conflicts: {
      open: () => conflicts.getAllByIndex(BY_CONFLICT_STATUS, 'open'),
      list: () => conflicts.getAll(),
      /**
       * Settles a conflict in one transaction. `first` keeps the claim already
       * in the profile and rejects the newer one, `second` the reverse, and
       * `both` keeps both (two separate stints). A rejected claim's
       * achievements are not touched: the user reviews them on their own.
       */
      settle: (id: string, keep: 'first' | 'second' | 'both', now = Date.now()): Promise<ClaimConflict> =>
        db.transaction([CLAIMS_STORE, CONFLICTS_STORE], 'readwrite', async (tx) => {
          const cs = tx.objectStore(CLAIMS_STORE);
          const fs = tx.objectStore(CONFLICTS_STORE);
          const current = unwrapRecord(PROFILE_RECORDS.conflict, await promisify(fs.get(id)), ctx(CONFLICTS_STORE));
          if (!current) throw new StorageError('No such conflict', { ...ctx(CONFLICTS_STORE), op: 'settle' });
          const loser = keep === 'first' ? current.claimIds[1] : keep === 'second' ? current.claimIds[0] : null;
          if (loser !== null) {
            const claim = unwrapRecord(PROFILE_RECORDS.claim, await promisify(cs.get(loser)), ctx(CLAIMS_STORE));
            if (claim) await put(cs, PROFILE_RECORDS.claim, { ...claim, status: 'rejected', updatedAt: now }, loser);
          }
          const next: ClaimConflict = { ...current, status: 'resolved', resolvedAt: now };
          await put(fs, PROFILE_RECORDS.conflict, next, id);
          return next;
        }),
      resolve: (id: string, now = Date.now()): Promise<ClaimConflict> =>
        db.transaction(CONFLICTS_STORE, 'readwrite', async (tx) => {
          const fs = tx.objectStore(CONFLICTS_STORE);
          const current = unwrapRecord(PROFILE_RECORDS.conflict, await promisify(fs.get(id)), ctx(CONFLICTS_STORE));
          if (!current) throw new StorageError('No such conflict', { ...ctx(CONFLICTS_STORE), op: 'resolve' });
          const next: ClaimConflict = { ...current, status: 'resolved', resolvedAt: now };
          await put(fs, PROFILE_RECORDS.conflict, next, id);
          return next;
        }),
    },
  };
}

export type ProfileStore = ReturnType<typeof profileStore>;
