// The secrets database (AGENTS §5.3): API keys and, later, email credentials
// and OAuth tokens. Only the service worker opens it; see credentials.ts.
import { Database, type DatabaseSpec, type UpgradeStep } from '../../storage/db';

export const SECRETS_DB_NAME = 'autojobmatch-secrets';
/** v1 key-value store: held the combined AI settings (with keys) until P1.2. */
export const SECRETS_KV_STORE = 'kv';
/** Provider id → credential. */
export const CREDENTIALS_STORE = 'credentials';

const UPGRADES: Record<number, UpgradeStep> = {
  1: (db) => {
    if (!db.objectStoreNames.contains(SECRETS_KV_STORE)) db.createObjectStore(SECRETS_KV_STORE);
  },
  2: (db) => {
    if (!db.objectStoreNames.contains(CREDENTIALS_STORE)) db.createObjectStore(CREDENTIALS_STORE);
  },
};

export const SECRETS_DB_SPEC: DatabaseSpec = { name: SECRETS_DB_NAME, version: 2, upgrades: UPGRADES };

let shared: Database | null = null;

export function secretsDb(): Database {
  shared ??= new Database(SECRETS_DB_SPEC, () => indexedDB);
  return shared;
}
