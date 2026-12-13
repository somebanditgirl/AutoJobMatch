import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Database, StorageError, openDatabase, promisify, type DatabaseSpec } from '../../src/storage/db';
import { DATA_DB_SPEC, KV_STORE } from '../../src/storage/dataDb';
import { defineRecord, unwrapRecord, wrapRecord } from '../../src/storage/record';
import { collection } from '../../src/storage/repos/collection';
import { kvRecord } from '../../src/storage/repos/kv';

const storeNames = (db: IDBDatabase) => [...db.objectStoreNames].sort();

describe('openDatabase: schema versions', () => {
  const steps: DatabaseSpec['upgrades'] = {
    1: (db) => db.createObjectStore('a'),
    2: (db) => db.createObjectStore('b'),
    3: (_db, tx) => {
      tx.objectStore('b').createIndex('byX', 'value.x');
    },
  };

  it('runs every step from the stored version, so skipped releases still migrate', async () => {
    const idb = new IDBFactory();
    const v1 = await openDatabase(idb, { name: 't', version: 1, upgrades: steps });
    expect(storeNames(v1)).toEqual(['a']);
    v1.close();
    const v3 = await openDatabase(idb, { name: 't', version: 3, upgrades: steps });
    expect(storeNames(v3)).toEqual(['a', 'b']);
    expect([...v3.transaction('b').objectStore('b').indexNames]).toEqual(['byX']);
    v3.close();
  });

  it('a failing step leaves the database at its old version', async () => {
    const idb = new IDBFactory();
    (await openDatabase(idb, { name: 't', version: 1, upgrades: steps })).close();
    const bad = { ...steps, 2: () => { throw new Error('boom'); } };
    await expect(openDatabase(idb, { name: 't', version: 2, upgrades: bad })).rejects.toBeInstanceOf(StorageError);
    const again = await openDatabase(idb, { name: 't', version: 1, upgrades: steps });
    expect(again.version).toBe(1);
    expect(storeNames(again)).toEqual(['a']);
    again.close();
  });

  it('rejects a spec with a missing step', () => {
    expect(() => new Database({ name: 't', version: 2, upgrades: { 1: (db) => db.createObjectStore('a') } }, new IDBFactory())).toThrow(/version 2/);
  });

  it('the data database v1 has the key-value store', async () => {
    const db = await openDatabase(new IDBFactory(), DATA_DB_SPEC);
    expect(storeNames(db)).toContain(KV_STORE);
    db.close();
  });
});

describe('Database.transaction', () => {
  const spec: DatabaseSpec = { name: 'tx', version: 1, upgrades: { 1: (db) => db.createObjectStore('s') } };

  it('commits and returns the body result', async () => {
    const db = new Database(spec, new IDBFactory());
    const out = await db.transaction('s', 'readwrite', async (tx) => {
      await promisify(tx.objectStore('s').put(1, 'k'));
      return 'done';
    });
    expect(out).toBe('done');
    expect(await db.transaction('s', 'readonly', (tx) => promisify(tx.objectStore('s').get('k')))).toBe(1);
  });

  it('aborts, keeping nothing, when the body throws', async () => {
    const db = new Database(spec, new IDBFactory());
    await expect(
      db.transaction('s', 'readwrite', async (tx) => {
        await promisify(tx.objectStore('s').put(1, 'k'));
        throw new Error('nope');
      }),
    ).rejects.toThrow('nope');
    expect(await db.transaction('s', 'readonly', (tx) => promisify(tx.objectStore('s').get('k')))).toBeUndefined();
  });

  it('steps aside when another context upgrades, and reconnects afterwards', async () => {
    const idb = new IDBFactory();
    const oldDb = new Database(spec, idb);
    await oldDb.transaction('s', 'readwrite', (tx) => promisify(tx.objectStore('s').put(1, 'k')));
    const newer: DatabaseSpec = { ...spec, version: 2, upgrades: { ...spec.upgrades, 2: (db) => db.createObjectStore('t') } };
    const newDb = new Database(newer, idb);
    // Would hang (blocked) if the old connection didn't close on versionchange.
    await newDb.transaction('t', 'readwrite', (tx) => promisify(tx.objectStore('t').put(2, 'k')));
    expect(await newDb.transaction('s', 'readonly', (tx) => promisify(tx.objectStore('s').get('k')))).toBe(1);
    await newDb.close();
  });
});

describe('versioned records', () => {
  // v1 stored { name }, v2 split it into { first, last }, v3 added tags.
  const person = defineRecord({
    name: 'person',
    version: 3,
    schema: z.object({ first: z.string(), last: z.string(), tags: z.array(z.string()) }),
    migrations: {
      2: (v) => {
        const [first = '', ...rest] = (v as { name: string }).name.split(' ');
        return { first, last: rest.join(' ') };
      },
      3: (v) => ({ ...(v as object), tags: [] }),
    },
  });

  it('migrates old envelopes through every step and validates the result', () => {
    expect(unwrapRecord(person, { schemaVersion: 1, value: { name: 'Ada King Lovelace' } })).toEqual({
      first: 'Ada',
      last: 'King Lovelace',
      tags: [],
    });
    expect(unwrapRecord(person, { schemaVersion: 3, value: { first: 'A', last: 'B', tags: ['x'] } })?.tags).toEqual(['x']);
  });

  it('returns undefined for a missing record', () => {
    expect(unwrapRecord(person, undefined)).toBeUndefined();
  });

  it('refuses records it cannot read safely', () => {
    expect(() => unwrapRecord(person, { first: 'no envelope' })).toThrow(StorageError);
    expect(() => unwrapRecord(person, { schemaVersion: 4, value: {} })).toThrow(/newer version/);
    expect(() => unwrapRecord(person, { schemaVersion: 3, value: { first: 1 } })).toThrow(/failed validation/);
    expect(() => unwrapRecord(person, { schemaVersion: 1, value: null })).toThrow(/Migrating/);
  });

  it('writes the current version and refuses invalid values', () => {
    expect(wrapRecord(person, { first: 'A', last: 'B', tags: [] })).toEqual({ schemaVersion: 3, value: { first: 'A', last: 'B', tags: [] } });
    expect(() => wrapRecord(person, { first: 'A' } as never)).toThrow(/invalid person/);
  });

  it('requires a migration for every version after 1', () => {
    expect(() => defineRecord({ name: 'x', version: 2, schema: z.string() })).toThrow(/version 2/);
  });

  it('error messages name the record, never the stored value', () => {
    expect.assertions(2);
    try {
      unwrapRecord(person, { schemaVersion: 3, value: { first: 'SECRET-VALUE', last: 5, tags: [] } });
    } catch (err) {
      expect((err as Error).message).not.toContain('SECRET-VALUE');
      expect((err as StorageError).context.store).toBe('person');
    }
  });
});

describe('kvRecord', () => {
  const counter = defineRecord({ name: 'counter', version: 1, schema: z.number().int() });
  const make = () => kvRecord(new Database(DATA_DB_SPEC, new IDBFactory()), KV_STORE, 'counter', counter);

  it('gets, sets and deletes', async () => {
    const r = make();
    expect(await r.get()).toBeUndefined();
    await r.set(3);
    expect(await r.get()).toBe(3);
    await r.delete();
    expect(await r.get()).toBeUndefined();
  });

  it('update is atomic: concurrent increments are not lost', async () => {
    const r = make();
    await Promise.all(Array.from({ length: 10 }, () => r.update((n) => (n ?? 0) + 1)));
    expect(await r.get()).toBe(10);
  });

  it('update returning undefined deletes', async () => {
    const r = make();
    await r.set(1);
    expect(await r.update(() => undefined)).toBeUndefined();
    expect(await r.get()).toBeUndefined();
  });

  it('refuses invalid values', async () => {
    await expect(make().set(1.5)).rejects.toBeInstanceOf(StorageError);
  });
});

describe('collection', () => {
  const spec: DatabaseSpec = {
    name: 'c',
    version: 1,
    upgrades: { 1: (db) => db.createObjectStore('jobs').createIndex('byDay', 'value.day') },
  };
  const job = defineRecord({ name: 'job', version: 1, schema: z.object({ url: z.string(), day: z.string() }) });
  const make = () => collection(new Database(spec, new IDBFactory()), { store: 'jobs', record: job, keyOf: (j) => j.url });

  it('puts, gets, lists, counts, deletes and clears', async () => {
    const c = make();
    await c.put({ url: 'a', day: '2026-12-01' });
    await c.putMany([{ url: 'b', day: '2026-12-02' }, { url: 'c', day: '2026-12-03' }]);
    expect(await c.get('b')).toEqual({ url: 'b', day: '2026-12-02' });
    expect((await c.getAll()).map((j) => j.url)).toEqual(['a', 'b', 'c']);
    expect(await c.count()).toBe(3);
    await c.delete('a');
    expect(await c.get('a')).toBeUndefined();
    await c.clear();
    expect(await c.count()).toBe(0);
  });

  it('queries and deletes by index', async () => {
    const c = make();
    await c.putMany([{ url: 'a', day: '2026-12-01' }, { url: 'b', day: '2026-12-05' }, { url: 'c', day: '2026-12-09' }]);
    expect((await c.getAllByIndex('byDay', IDBKeyRange.upperBound('2026-12-05'))).map((j) => j.url)).toEqual(['a', 'b']);
    expect(await c.deleteByIndex('byDay', IDBKeyRange.upperBound('2026-12-05', true))).toBe(1);
    expect((await c.getAll()).map((j) => j.url)).toEqual(['b', 'c']);
  });

  it('putMany is all or nothing', async () => {
    const c = make();
    await expect(c.putMany([{ url: 'a', day: 'x' }, { url: 'b' } as never])).rejects.toBeInstanceOf(StorageError);
    expect(await c.count()).toBe(0);
  });
});
