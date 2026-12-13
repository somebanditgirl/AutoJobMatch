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
};

export const DATA_DB_VERSION = 3;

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
