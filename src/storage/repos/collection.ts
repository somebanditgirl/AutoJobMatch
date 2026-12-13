// A store of many versioned records of one kind (applied jobs, notes, cache
// entries). Records are envelopes with out-of-line keys computed by keyOf, so
// indexes use "value.<field>" key paths.
import { promisify, type Database } from '../db';
import { unwrapRecord, wrapRecord, type RecordDef } from '../record';

export interface Collection<T> {
  get(key: IDBValidKey): Promise<T | undefined>;
  getAll(): Promise<T[]>;
  /** Records whose index value falls in `query` (a key or IDBKeyRange), in index order. */
  getAllByIndex(index: string, query?: IDBValidKey | IDBKeyRange): Promise<T[]>;
  put(value: T): Promise<void>;
  /** Writes all records in one transaction: all or nothing. */
  putMany(values: readonly T[]): Promise<void>;
  delete(key: IDBValidKey): Promise<void>;
  /** Deletes the records whose index value falls in `query`; resolves with how many. */
  deleteByIndex(index: string, query: IDBValidKey | IDBKeyRange): Promise<number>;
  count(): Promise<number>;
  clear(): Promise<void>;
}

export interface CollectionDef<T> {
  readonly store: string;
  readonly record: RecordDef<T>;
  readonly keyOf: (value: T) => IDBValidKey;
}

export function collection<T>(db: Database, def: CollectionDef<T>): Collection<T> {
  const { store, record } = def;
  const ctx = { db: db.name, store };
  const read = (raw: unknown) => unwrapRecord(record, raw, ctx);
  const readAll = (raws: unknown[]) => raws.map((r) => read(r)).filter((v): v is T => v !== undefined);
  const write = (os: IDBObjectStore, value: T) => promisify(os.put(wrapRecord(record, value, ctx), def.keyOf(value)));

  return {
    get: (key) => db.transaction(store, 'readonly', async (tx) => read(await promisify(tx.objectStore(store).get(key)))),
    getAll: () => db.transaction(store, 'readonly', async (tx) => readAll(await promisify(tx.objectStore(store).getAll()))),
    getAllByIndex: (index, query) =>
      db.transaction(store, 'readonly', async (tx) => readAll(await promisify(tx.objectStore(store).index(index).getAll(query)))),
    put: async (value) => {
      await db.transaction(store, 'readwrite', (tx) => write(tx.objectStore(store), value));
    },
    putMany: async (values) => {
      // Validate everything before opening the transaction.
      const envs = values.map((v) => ({ env: wrapRecord(record, v, ctx), key: def.keyOf(v) }));
      await db.transaction(store, 'readwrite', async (tx) => {
        const os = tx.objectStore(store);
        for (const { env, key } of envs) await promisify(os.put(env, key));
      });
    },
    delete: (key) => db.transaction(store, 'readwrite', (tx) => promisify(tx.objectStore(store).delete(key))),
    deleteByIndex: (index, query) =>
      db.transaction(store, 'readwrite', async (tx) => {
        const keys = await promisify(tx.objectStore(store).index(index).getAllKeys(query));
        const os = tx.objectStore(store);
        for (const k of keys) await promisify(os.delete(k));
        return keys.length;
      }),
    count: () => db.transaction(store, 'readonly', (tx) => promisify(tx.objectStore(store).count())),
    clear: () => db.transaction(store, 'readwrite', (tx) => promisify(tx.objectStore(store).clear())),
  };
}
