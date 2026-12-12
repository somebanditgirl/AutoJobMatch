// AI provider settings, including API keys, kept out of chrome.storage.local.
//
// Content scripts can read chrome.storage.local directly, so keys stored there
// are one compromised content script away from leaking (AGENTS Hard Rule 7,
// gap G3). IndexedDB belongs to the extension origin, and only the service
// worker opens this database.
//
// This is the first piece of the P1.2 secrets store. P1.1 will replace the
// small IndexedDB helper here with the shared typed wrapper.

export const SECRETS_DB_NAME = 'autojobmatch-secrets';
export const SECRETS_DB_VERSION = 1;
const STORE = 'kv';
const AI_SETTINGS_KEY = 'aiSettings';
/** The legacy chrome.storage.local key the settings are migrated out of. */
export const LEGACY_STORAGE_KEY = 'aiSettings';

/** The parts of chrome.storage.local this module uses (injectable for tests). */
export interface LegacyStorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  remove(key: string): Promise<void>;
}

interface StoredRecord {
  schemaVersion: 1;
  value: unknown;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => {
      resolve(req.result);
    };
    req.onerror = () => {
      reject(req.error ?? new Error('IndexedDB request failed'));
    };
  });
}

function openDb(idb: IDBFactory): Promise<IDBDatabase> {
  const req = idb.open(SECRETS_DB_NAME, SECRETS_DB_VERSION);
  req.onupgradeneeded = () => {
    // v0 → v1: create the key-value store.
    if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
  };
  return request(req);
}

async function withStore<T>(idb: IDBFactory, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb(idb);
  try {
    const tx = db.transaction(STORE, mode);
    const result = await request(fn(tx.objectStore(STORE)));
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => {
        resolve();
      };
      tx.onerror = () => {
        reject(tx.error ?? new Error('IndexedDB transaction failed'));
      };
      tx.onabort = () => {
        reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      };
    });
    return result;
  } finally {
    db.close();
  }
}

async function readRecord(idb: IDBFactory): Promise<StoredRecord | undefined> {
  const rec = (await withStore(idb, 'readonly', (s) => s.get(AI_SETTINGS_KEY))) as StoredRecord | undefined;
  return rec;
}

async function writeValue(idb: IDBFactory, value: unknown): Promise<void> {
  const rec: StoredRecord = { schemaVersion: 1, value };
  await withStore(idb, 'readwrite', (s) => s.put(rec, AI_SETTINGS_KEY));
}

/**
 * Moves legacy settings from chrome.storage.local into IndexedDB, then deletes
 * the legacy copy. Idempotent and safe to interrupt: the IndexedDB write
 * happens before the delete, and if a value already exists in IndexedDB it
 * wins and the legacy copy is just removed.
 */
export async function migrateLegacyAiSettings(idb: IDBFactory, legacy: LegacyStorageArea): Promise<'migrated' | 'cleaned' | 'none'> {
  const stored = await legacy.get(LEGACY_STORAGE_KEY);
  const legacyValue = stored[LEGACY_STORAGE_KEY];
  if (legacyValue === undefined) return 'none';

  const existing = await readRecord(idb);
  if (existing === undefined) {
    await writeValue(idb, legacyValue);
    await legacy.remove(LEGACY_STORAGE_KEY);
    return 'migrated';
  }
  await legacy.remove(LEGACY_STORAGE_KEY);
  return 'cleaned';
}

/** The stored settings object, or undefined if none has been saved. */
export async function loadAiSettings(idb: IDBFactory, legacy: LegacyStorageArea): Promise<unknown> {
  await migrateLegacyAiSettings(idb, legacy);
  return (await readRecord(idb))?.value;
}

export async function saveAiSettings(idb: IDBFactory, legacy: LegacyStorageArea, value: unknown): Promise<void> {
  await writeValue(idb, value);
  // A legacy copy may still exist if the worker never read settings since
  // the update; make sure it can't shadow or outlive the new value.
  await migrateLegacyAiSettings(idb, legacy);
}
