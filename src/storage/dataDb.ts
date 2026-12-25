// The main data database (AGENTS §5.3). Its schema grows one version at a
// time: add a step to DATA_DB_UPGRADES, bump DATA_DB_VERSION, and add a test
// in tests/unit/storage.test.ts that upgrades from the previous version.
import { Database, type DatabaseSpec, type UpgradeStep } from './db';

export const DATA_DB_NAME = 'autojobmatch-data';

/** Key-value store for single records (settings, the LinkedIn import, ...). */
export const KV_STORE = 'kv';

/** Job-analysis cache, keyed by normalized page URL (P1.3). */
export const ANALYSIS_STORE = 'analysisCache';
/** Per-job notes, keyed by normalized page URL (P1.3). */
export const NOTES_STORE = 'notes';
/** Redacted debug log ring buffer, auto-increment keys (P1.5). */
export const LOG_STORE = 'log';
/** Index on value.updatedAt, for LRU eviction. */
export const BY_UPDATED = 'byUpdatedAt';

/** The Master Profile (P2.2): uploaded resumes, claims, and conflicts between resumes. */
export const RESUMES_STORE = 'resumes';
export const CLAIMS_STORE = 'claims';
export const CONFLICTS_STORE = 'claimConflicts';
/** claims: one entry per source resume (multiEntry), to list a resume's claims. */
export const BY_SOURCE_RESUME = 'bySourceResume';
/** claims: by status, to list what still needs confirming. */
export const BY_STATUS = 'byStatus';
/** claimConflicts: by status, to list open conflicts. */
export const BY_CONFLICT_STATUS = 'byStatus';

/** Profile-coach interview questions (P2.5), indexed by status. */
export const QUESTIONS_STORE = 'interviewQuestions';
export const BY_QUESTION_STATUS = 'byStatus';

/** Discovery (P3.2–P3.3): the boards the user added, and the jobs found. */
export const JOB_SOURCES_STORE = 'jobSources';
export const JOBS_STORE = 'jobs';
/** jobs: by the board that found them (null for manual capture is not indexed). */
export const BY_JOB_SOURCE = 'bySource';
/** jobs: newest first listing. */
export const BY_FIRST_SEEN = 'byFirstSeen';
/** Scoring (P3.4): what the model read out of each job, keyed by job id. */
export const JOB_EXTRACTIONS_STORE = 'jobExtractions';
/** Tailoring (P5.1): generated artifacts (tailored resumes, …), every version kept. */
export const ARTIFACTS_STORE = 'artifacts';
/** artifacts: by job, to list a job's versions. */
export const BY_ARTIFACT_JOB = 'byJob';
/** v9 (P5.5): one application record per job: Review state, then what was submitted. */
export const APPLICATIONS_STORE = 'applications';
export const BY_APPLICATION_STATUS = 'byStatus';

const DATA_DB_UPGRADES: Record<number, UpgradeStep> = {
  // v1 (shipped with the LinkedIn import): the key-value store.
  1: (db) => {
    if (!db.objectStoreNames.contains(KV_STORE)) db.createObjectStore(KV_STORE);
  },
  // v2 (P1.3): keyed stores for data moved out of chrome.storage.local.
  2: (db) => {
    for (const name of [ANALYSIS_STORE, NOTES_STORE]) {
      if (!db.objectStoreNames.contains(name)) db.createObjectStore(name).createIndex(BY_UPDATED, 'value.updatedAt');
    }
  },
  // v3 (P1.5): the debug log. Keys increase with time, so the oldest entries
  // are the lowest keys.
  3: (db) => {
    if (!db.objectStoreNames.contains(LOG_STORE)) db.createObjectStore(LOG_STORE, { autoIncrement: true });
  },
  // v4 (P2.2): the claims model. Keys are the records' ids.
  4: (db) => {
    if (!db.objectStoreNames.contains(RESUMES_STORE)) db.createObjectStore(RESUMES_STORE);
    if (!db.objectStoreNames.contains(CLAIMS_STORE)) {
      const claims = db.createObjectStore(CLAIMS_STORE);
      claims.createIndex(BY_SOURCE_RESUME, 'value.sourceResumeIds', { multiEntry: true });
      claims.createIndex(BY_STATUS, 'value.status');
    }
    if (!db.objectStoreNames.contains(CONFLICTS_STORE)) {
      db.createObjectStore(CONFLICTS_STORE).createIndex(BY_CONFLICT_STATUS, 'value.status');
    }
  },
  // v5 (P2.5): interview questions. Keys are the questions' ids.
  5: (db) => {
    if (!db.objectStoreNames.contains(QUESTIONS_STORE)) {
      db.createObjectStore(QUESTIONS_STORE).createIndex(BY_QUESTION_STATUS, 'value.status');
    }
  },
  // v6 (P3.2–P3.3): discovery. Keys are the records' ids.
  6: (db) => {
    if (!db.objectStoreNames.contains(JOB_SOURCES_STORE)) db.createObjectStore(JOB_SOURCES_STORE);
    if (!db.objectStoreNames.contains(JOBS_STORE)) {
      const jobs = db.createObjectStore(JOBS_STORE);
      jobs.createIndex(BY_JOB_SOURCE, 'value.sourceId');
      jobs.createIndex(BY_FIRST_SEEN, 'value.firstSeenAt');
    }
  },
  // v7 (P3.4): job extractions. Keys are the jobs' ids.
  7: (db) => {
    if (!db.objectStoreNames.contains(JOB_EXTRACTIONS_STORE)) db.createObjectStore(JOB_EXTRACTIONS_STORE);
  },
  // v8 (P5.1): generated artifacts. Keys are `${jobId}#${kind}#${version}`.
  8: (db) => {
    if (!db.objectStoreNames.contains(ARTIFACTS_STORE)) db.createObjectStore(ARTIFACTS_STORE).createIndex(BY_ARTIFACT_JOB, 'value.jobId');
  },
  // v9 (P5.5): applications. Keys are the jobs' ids.
  9: (db) => {
    if (!db.objectStoreNames.contains(APPLICATIONS_STORE)) db.createObjectStore(APPLICATIONS_STORE).createIndex(BY_APPLICATION_STATUS, 'value.status');
  },
};

export const DATA_DB_VERSION = 9;

export const DATA_DB_SPEC: DatabaseSpec = {
  name: DATA_DB_NAME,
  version: DATA_DB_VERSION,
  upgrades: DATA_DB_UPGRADES,
};

let shared: Database | null = null;

/** The shared data database, bound to the context's own indexedDB. */
export function dataDb(): Database {
  shared ??= new Database(DATA_DB_SPEC, () => indexedDB);
  return shared;
}
