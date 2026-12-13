// Versioned records (AGENTS §5.3: every store has a schemaVersion and a
// tested migration).
//
// Every stored value is wrapped in an envelope, { schemaVersion, value }.
// A RecordDef names the current version, the Zod schema for it, and one
// migration per earlier version. Reads upgrade old envelopes in memory and
// validate the result; writes always store the current version. A record
// written by a newer release (after a downgrade) is refused, never guessed at.
import type { z } from 'zod';
import { StorageError, type StorageErrorContext } from './db';

/** migrations[n] turns a version n-1 value into a version n value. */
export type RecordMigration = (value: unknown) => unknown;

export interface RecordDef<T> {
  /** Used in error messages; never a stored value. */
  readonly name: string;
  readonly version: number;
  readonly schema: z.ZodType<T>;
  readonly migrations: Readonly<Record<number, RecordMigration>>;
}

export interface Envelope {
  schemaVersion: number;
  value: unknown;
}

export function defineRecord<T>(def: {
  name: string;
  version: number;
  schema: z.ZodType<T>;
  migrations?: Record<number, RecordMigration>;
}): RecordDef<T> {
  const migrations = def.migrations ?? {};
  if (!Number.isInteger(def.version) || def.version < 1) {
    throw new StorageError('Record version must be a positive integer', { store: def.name });
  }
  for (let v = 2; v <= def.version; v++) {
    if (typeof migrations[v] !== 'function') {
      throw new StorageError(`Missing record migration to version ${String(v)}`, { store: def.name });
    }
  }
  return { name: def.name, version: def.version, schema: def.schema, migrations };
}

function isEnvelope(raw: unknown): raw is Envelope {
  return (
    typeof raw === 'object' &&
    raw !== null &&
    'schemaVersion' in raw &&
    'value' in raw &&
    Number.isInteger((raw as { schemaVersion: unknown }).schemaVersion)
  );
}

/** Validates `value` and wraps it at the current version. Throws StorageError if invalid. */
export function wrapRecord<T>(def: RecordDef<T>, value: T, ctx: StorageErrorContext = {}): Envelope {
  const parsed = def.schema.safeParse(value);
  if (!parsed.success) {
    throw new StorageError(`Refusing to store an invalid ${def.name} record`, { store: def.name, ...ctx, op: 'write' }, { cause: parsed.error });
  }
  return { schemaVersion: def.version, value: parsed.data };
}

/**
 * Unwraps a stored envelope, migrating it to the current version. Returns
 * undefined for a missing record; throws StorageError for anything that
 * can't be read safely (unknown shape, newer version, failed validation).
 */
export function unwrapRecord<T>(def: RecordDef<T>, raw: unknown, ctx: StorageErrorContext = {}): T | undefined {
  if (raw === undefined) return undefined;
  const context = { store: def.name, ...ctx, op: 'read' };
  if (!isEnvelope(raw)) throw new StorageError(`Stored ${def.name} record has no schemaVersion`, context);
  if (raw.schemaVersion > def.version) {
    throw new StorageError(`Stored ${def.name} record is from a newer version (${String(raw.schemaVersion)})`, context);
  }
  if (raw.schemaVersion < 1) throw new StorageError(`Stored ${def.name} record has an invalid schemaVersion`, context);
  let value = raw.value;
  for (let v = raw.schemaVersion + 1; v <= def.version; v++) {
    const step = def.migrations[v];
    if (!step) throw new StorageError(`Missing record migration to version ${String(v)}`, context);
    try {
      value = step(value);
    } catch (err) {
      throw new StorageError(`Migrating ${def.name} record to version ${String(v)} failed`, context, { cause: err });
    }
  }
  const parsed = def.schema.safeParse(value);
  if (!parsed.success) throw new StorageError(`Stored ${def.name} record failed validation`, context, { cause: parsed.error });
  return parsed.data;
}
