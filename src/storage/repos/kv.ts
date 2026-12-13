// A single versioned record under a fixed key in a key-value store: settings,
// the LinkedIn import, counters. See record.ts for the envelope rules.
import { promisify, type Database } from '../db';
import { unwrapRecord, wrapRecord, type RecordDef } from '../record';

export interface KvRecord<T> {
  get(): Promise<T | undefined>;
  set(value: T): Promise<void>;
  delete(): Promise<void>;
  /**
   * Reads, transforms and writes in one transaction, so two contexts updating
   * the same record can't lose each other's change. Returning undefined
   * deletes the record. Resolves with the new value.
   */
  update(fn: (current: T | undefined) => T | undefined): Promise<T | undefined>;
}

export function kvRecord<T>(db: Database, store: string, key: string, def: RecordDef<T>): KvRecord<T> {
  const ctx = { db: db.name, key };
  return {
    get: () => db.transaction(store, 'readonly', async (tx) => unwrapRecord(def, await promisify(tx.objectStore(store).get(key)), ctx)),
    set: async (value) => {
      const env = wrapRecord(def, value, ctx);
      await db.transaction(store, 'readwrite', (tx) => promisify(tx.objectStore(store).put(env, key)));
    },
    delete: () => db.transaction(store, 'readwrite', (tx) => promisify(tx.objectStore(store).delete(key))),
    update: (fn) =>
      db.transaction(store, 'readwrite', async (tx) => {
        const os = tx.objectStore(store);
        const next = fn(unwrapRecord(def, await promisify(os.get(key)), ctx));
        if (next === undefined) await promisify(os.delete(key));
        else await promisify(os.put(wrapRecord(def, next, ctx), key));
        return next;
      }),
  };
}
