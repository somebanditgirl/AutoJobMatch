// The persisted debug log (P1.5): a ring buffer of redacted entries in the
// data database, exported from AI Settings for bug reports.
//
// Entries arrive already redacted (logger.ts). The export redacts them again,
// so an entry written by an older, looser version can't leak through.
import { z } from 'zod';
import { promisify, type Database } from '../../storage/db';
import { LOG_STORE } from '../../storage/dataDb';
import { defineRecord, unwrapRecord, wrapRecord } from '../../storage/record';
import type { LogEntry, LogLevel, LogSink } from '../../shared/logger';
import { redact, redactString } from '../../shared/redact';

export const LOG_MAX = 1_000;
/** debug entries go to the console only. */
const PERSISTED: ReadonlySet<LogLevel> = new Set(['info', 'warn', 'error']);

const entrySchema = z.object({
  ts: z.number(),
  level: z.enum(['debug', 'info', 'warn', 'error']),
  scope: z.string().max(200),
  message: z.string().max(2_000),
  data: z.unknown().optional(),
});

export const LOG_RECORD = defineRecord({ name: 'logEntry', version: 1, schema: entrySchema });

/** A sink that appends to the ring buffer and drops the oldest entries past `max`. */
export function logStoreSink(db: Database, max = LOG_MAX): LogSink {
  return async (entry) => {
    if (!PERSISTED.has(entry.level)) return;
    const env = wrapRecord(LOG_RECORD, entry);
    await db.transaction(LOG_STORE, 'readwrite', async (tx) => {
      const os = tx.objectStore(LOG_STORE);
      await promisify(os.add(env));
      const excess = (await promisify(os.count())) - max;
      if (excess > 0) {
        for (const k of await promisify(os.getAllKeys(null, excess))) await promisify(os.delete(k));
      }
    });
  };
}

export interface DebugExport {
  format: 'autojobmatch-debug-log';
  formatVersion: 1;
  exportedAt: string;
  extensionVersion: string;
  entries: LogEntry[];
}

/** Every stored entry, oldest first, redacted again. Unreadable entries are skipped. */
export async function readLog(db: Database): Promise<LogEntry[]> {
  const raws = await db.transaction(LOG_STORE, 'readonly', (tx) => promisify(tx.objectStore(LOG_STORE).getAll()));
  const out: LogEntry[] = [];
  for (const raw of raws) {
    try {
      const e = unwrapRecord(LOG_RECORD, raw);
      if (!e) continue;
      const entry: LogEntry = { ts: e.ts, level: e.level, scope: redactString(e.scope, 80), message: redactString(e.message, 500) };
      if (e.data !== undefined) entry.data = redact(e.data);
      out.push(entry);
    } catch {
      // skip
    }
  }
  return out;
}

export async function exportLog(db: Database, extensionVersion: string, now = new Date()): Promise<DebugExport> {
  return {
    format: 'autojobmatch-debug-log',
    formatVersion: 1,
    exportedAt: now.toISOString(),
    extensionVersion,
    entries: await readLog(db),
  };
}

export async function clearLog(db: Database): Promise<void> {
  await db.transaction(LOG_STORE, 'readwrite', (tx) => promisify(tx.objectStore(LOG_STORE).clear()));
}
