// The imported LinkedIn profile, kept in the extension-origin data database
// that only the service worker and extension pages open (AGENTS §5.3).
// Content scripts and web pages can't read it, unlike chrome.storage.local.
import { z } from 'zod';
import type { Database } from '../../storage/db';
import { dataDb, KV_STORE } from '../../storage/dataDb';
import { defineRecord } from '../../storage/record';
import { kvRecord } from '../../storage/repos/kv';

const KEY = 'linkedinProfile';

const importSchema = z.object({
  profile: z.record(z.string(), z.unknown()),
  profileUrl: z.string(),
  importedAt: z.string(),
  useAsSource: z.boolean(),
});
export type LinkedInImport = z.infer<typeof importSchema>;

export const LINKEDIN_RECORD = defineRecord({ name: 'linkedinProfile', version: 1, schema: importSchema });

const repo = (db: Database) => kvRecord(db, KV_STORE, KEY, LINKEDIN_RECORD);

/** The stored import, or null when there is none or it can't be read safely. */
export async function loadLinkedIn(db: Database = dataDb()): Promise<LinkedInImport | null> {
  try {
    return (await repo(db).get()) ?? null;
  } catch {
    return null;
  }
}

export async function saveLinkedIn(value: LinkedInImport, db: Database = dataDb()): Promise<void> {
  await repo(db).set(value);
}

export async function deleteLinkedIn(db: Database = dataDb()): Promise<void> {
  await repo(db).delete();
}

/** Turns the import on or off as a data source. Returns the updated import, or null if none. */
export async function setLinkedInUseAsSource(enabled: boolean, db: Database = dataDb()): Promise<LinkedInImport | null> {
  const next = await repo(db).update((current) => (current ? { ...current, useAsSource: enabled } : undefined));
  return next ?? null;
}
