// The imported LinkedIn profile, kept in an extension-origin IndexedDB
// database that only the service worker opens (AGENTS §5.3). Content scripts
// and web pages can't read it, unlike chrome.storage.local.
import { z } from 'zod';

export const DATA_DB_NAME = 'autojobmatch-data';
export const DATA_DB_VERSION = 1;
const STORE = 'kv';
const KEY = 'linkedinProfile';

const importSchema = z.object({
  profile: z.record(z.string(), z.unknown()),
  profileUrl: z.string(),
  importedAt: z.string(),
  useAsSource: z.boolean(),
});
export type LinkedInImport = z.infer<typeof importSchema>;

const recordSchema = z.object({ schemaVersion: z.literal(1), value: importSchema });

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => {
      resolve(r.result);
    };
    r.onerror = () => {
      reject(r.error ?? new Error('IndexedDB request failed'));
    };
  });
}

function openDb(idb: IDBFactory): Promise<IDBDatabase> {
  const r = idb.open(DATA_DB_NAME, DATA_DB_VERSION);
  r.onupgradeneeded = () => {
    // v0 → v1: create the key-value store.
    if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE);
  };
  return req(r);
}

async function run<T>(idb: IDBFactory, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb(idb);
  try {
    const tx = db.transaction(STORE, mode);
    const result = await req(fn(tx.objectStore(STORE)));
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

/** The stored import, or null when there is none or it doesn't match the schema. */
export async function loadLinkedIn(idb: IDBFactory = indexedDB): Promise<LinkedInImport | null> {
  const rec: unknown = await run(idb, 'readonly', (s) => s.get(KEY));
  const parsed = recordSchema.safeParse(rec);
  return parsed.success ? parsed.data.value : null;
}

export async function saveLinkedIn(value: LinkedInImport, idb: IDBFactory = indexedDB): Promise<void> {
  const rec = { schemaVersion: 1 as const, value: importSchema.parse(value) };
  await run(idb, 'readwrite', (s) => s.put(rec, KEY));
}

export async function deleteLinkedIn(idb: IDBFactory = indexedDB): Promise<void> {
  await run(idb, 'readwrite', (s) => s.delete(KEY));
}

/** Turns the import on or off as a data source. Returns the updated import, or null if none. */
export async function setLinkedInUseAsSource(enabled: boolean, idb: IDBFactory = indexedDB): Promise<LinkedInImport | null> {
  const current = await loadLinkedIn(idb);
  if (!current) return null;
  const next = { ...current, useAsSource: enabled };
  await saveLinkedIn(next, idb);
  return next;
}
