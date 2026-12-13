// Typed IndexedDB wrapper (P1.1, AGENTS §5.3).
//
// Each database is described by a DatabaseSpec: a name, a version, and one
// upgrade step per version. Opening a database runs every step between the
// stored version and the spec's version, in order, inside the upgrade
// transaction, so a user who skipped releases still gets every migration.
//
// IndexedDB belongs to the extension origin: content scripts and web pages
// can't open these databases. Callers in the service worker and extension
// pages share one cached connection per Database; it is dropped and reopened
// when another context upgrades the schema or the browser closes it, so no
// state that matters lives in it (AGENTS §5.2).

/** One schema step: upgrades[n] takes the database from version n-1 to n. */
export type UpgradeStep = (db: IDBDatabase, tx: IDBTransaction) => void;

export interface DatabaseSpec {
  readonly name: string;
  readonly version: number;
  readonly upgrades: Readonly<Record<number, UpgradeStep>>;
}

export interface StorageErrorContext {
  db?: string;
  store?: string;
  key?: string;
  op?: string;
}

/** A storage failure. The context names the database, store and operation, never a stored value. */
export class StorageError extends Error {
  readonly context: StorageErrorContext;
  constructor(message: string, context: StorageErrorContext, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'StorageError';
    this.context = context;
  }
}

export function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error('IndexedDB request failed'));
    };
  });
}

/** Resolves when the transaction commits; rejects if it errors or aborts. */
export function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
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
}

function checkSpec(spec: DatabaseSpec): void {
  if (!Number.isInteger(spec.version) || spec.version < 1) {
    throw new StorageError('Database version must be a positive integer', { db: spec.name });
  }
  for (let v = 1; v <= spec.version; v++) {
    if (typeof spec.upgrades[v] !== 'function') {
      throw new StorageError(`Missing upgrade step for version ${String(v)}`, { db: spec.name });
    }
  }
}

/** Opens (creating or upgrading as needed) the database described by `spec`. */
export function openDatabase(idb: IDBFactory, spec: DatabaseSpec): Promise<IDBDatabase> {
  checkSpec(spec);
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = idb.open(spec.name, spec.version);
    } catch (err) {
      reject(new StorageError('Could not open database', { db: spec.name, op: 'open' }, { cause: err }));
      return;
    }
    request.onupgradeneeded = (event) => {
      const tx = request.transaction;
      if (!tx) return;
      const to = event.newVersion ?? spec.version;
      try {
        for (let v = event.oldVersion + 1; v <= to; v++) spec.upgrades[v]?.(request.result, tx);
      } catch (err) {
        // Aborting the upgrade leaves the database at its old version.
        tx.abort();
        reject(new StorageError('Database upgrade failed', { db: spec.name, op: 'upgrade' }, { cause: err }));
      }
    };
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(new StorageError('Could not open database', { db: spec.name, op: 'open' }, { cause: request.error }));
    };
  });
}

type TxBody<T> = (tx: IDBTransaction) => Promise<T> | T;

/**
 * A database plus a lazily opened, shared connection. Use `transaction` for
 * anything touching more than one store atomically; repos use it for single
 * operations too.
 */
export class Database {
  readonly spec: DatabaseSpec;
  private readonly factory: () => IDBFactory;
  private connection: Promise<IDBDatabase> | null = null;

  constructor(spec: DatabaseSpec, idb: IDBFactory | (() => IDBFactory)) {
    checkSpec(spec);
    this.spec = spec;
    this.factory = typeof idb === 'function' ? idb : () => idb;
  }

  get name(): string {
    return this.spec.name;
  }

  private connect(): Promise<IDBDatabase> {
    if (!this.connection) {
      const pending = openDatabase(this.factory(), this.spec).then((db) => {
        const drop = () => {
          if (this.connection === pending) this.connection = null;
        };
        // Another context is upgrading the schema: step aside so it can.
        db.onversionchange = () => {
          db.close();
          drop();
        };
        db.onclose = drop;
        return db;
      });
      pending.catch(() => {
        if (this.connection === pending) this.connection = null;
      });
      this.connection = pending;
    }
    return this.connection;
  }

  /**
   * Runs `body` in one transaction over `stores` and resolves with its result
   * once the transaction commits. If `body` throws, the transaction is aborted
   * and nothing it wrote is kept. Inside `body`, await only IndexedDB requests
   * (promisify), or the transaction commits early.
   */
  async transaction<T>(stores: string | string[], mode: IDBTransactionMode, body: TxBody<T>): Promise<T> {
    let db = await this.connect();
    let tx: IDBTransaction;
    try {
      tx = db.transaction(stores, mode);
    } catch (err) {
      // The cached connection was closed under us (e.g. by a version change): reopen once.
      if (!(err instanceof DOMException) || err.name !== 'InvalidStateError') throw this.wrap(err, stores, 'transaction');
      this.connection = null;
      db = await this.connect();
      tx = db.transaction(stores, mode);
    }
    const done = transactionDone(tx);
    let result: T;
    try {
      result = await body(tx);
    } catch (err) {
      try {
        tx.abort();
      } catch {
        // Already finished or aborted.
      }
      await done.catch(() => undefined);
      throw err;
    }
    try {
      await done;
    } catch (err) {
      throw this.wrap(err, stores, mode);
    }
    return result;
  }

  /** Closes the shared connection (tests, and before deleting the database). */
  async close(): Promise<void> {
    const pending = this.connection;
    this.connection = null;
    if (pending) (await pending.catch(() => null))?.close();
  }

  private wrap(err: unknown, stores: string | string[], op: string): StorageError {
    if (err instanceof StorageError) return err;
    return new StorageError('IndexedDB operation failed', { db: this.spec.name, store: [stores].flat().join(','), op }, { cause: err });
  }
}
