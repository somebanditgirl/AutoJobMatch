// The main data database (AGENTS §5.3). Its schema grows one version at a
// time: add a step to DATA_DB_UPGRADES, bump DATA_DB_VERSION, and add a test
// in tests/unit/storage.test.ts that upgrades from the previous version.
import { Database, type DatabaseSpec, type UpgradeStep } from './db';

export const DATA_DB_NAME = 'autojobmatch-data';

/** Key-value store for single records (settings, the LinkedIn import, ...). */
export const KV_STORE = 'kv';

const DATA_DB_UPGRADES: Record<number, UpgradeStep> = {
  // v1 (shipped with the LinkedIn import): the key-value store.
  1: (db) => {
    if (!db.objectStoreNames.contains(KV_STORE)) db.createObjectStore(KV_STORE);
  },
};

export const DATA_DB_VERSION = 1;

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
