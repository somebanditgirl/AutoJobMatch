// Moves user data out of chrome.storage.local, which content scripts can read,
// into the data database (P1.3, gap G3; AGENTS §5.3).
//
// Rules:
// - All writes happen in one IndexedDB transaction, before anything is removed
//   from chrome.storage.local. An interruption leaves the legacy copy intact
//   and the next run finishes the job.
// - Data already in IndexedDB wins: a value saved since is never overwritten.
// - A legacy value is removed only once it is safely stored (or superseded).
//   A value that can't be validated is left where it is and reported, never
//   silently dropped.
// - UI flags (jm_theme, jm_visaOpen) are not personal and stay where they are.
import { promisify, type Database } from '../db';
import { ANALYSIS_STORE, KV_STORE, NOTES_STORE } from '../dataDb';
import { wrapRecord, type Envelope, type RecordDef } from '../record';
import { ANALYSIS_MAX, DEFAULT_SLOT_NAMES, RECORDS, SLOT_COUNT, type ResumeSlots } from '../userData';

export interface LegacyArea {
  get(keys: string[]): Promise<Record<string, unknown>>;
  remove(keys: string[]): Promise<void>;
}

/** Superseded H1B cache versions: public data, safe to drop. */
const STALE_KEYS = ['jm_h1bCache', 'jm_h1bCache_v2', 'jm_h1bCache_v3'];
const SLOT_KEYS = ['profile', 'profileSlots', 'activeProfileSlot', 'slotNames'];
const RAW_RESUME_KEYS = ['rawResumeBase64', 'resumeFileType'];

export const LEGACY_KEYS = [
  ...SLOT_KEYS,
  'qaList',
  'appliedJobs',
  'savedJobs',
  ...RAW_RESUME_KEYS,
  'jm_analysisCache',
  'jm_jobNotes',
  'jm_h1bCache_v4',
  'aiModels',
  'tailoredResumeCounter',
  ...STALE_KEYS,
] as const;

export interface MigrationReport {
  /** Legacy keys whose data was written to IndexedDB. */
  migrated: string[];
  /** Legacy keys left in chrome.storage.local because their data couldn't be validated. */
  kept: string[];
  /** Legacy keys removed from chrome.storage.local. */
  removed: string[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const objects = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObject) : []);

function toSlots(L: Record<string, unknown>): ResumeSlots | undefined {
  if (!SLOT_KEYS.some((k) => L[k] !== undefined)) return undefined;
  const raw = Array.isArray(L.profileSlots) ? (L.profileSlots as unknown[]) : [];
  const slots = Array.from({ length: SLOT_COUNT }, (_, i) => (isObject(raw[i]) ? raw[i] : null));
  const a = L.activeProfileSlot;
  const active = typeof a === 'number' && Number.isInteger(a) && a >= 0 && a < SLOT_COUNT ? a : 0;
  // The top-level `profile` is what the extension used for AI calls and showed
  // in the form, so it is the truth for the active slot. It is also the only
  // copy on installs from before resume slots existed.
  if (isObject(L.profile)) slots[active] = L.profile;
  const rawNames = Array.isArray(L.slotNames) ? (L.slotNames as unknown[]) : [];
  const names = DEFAULT_SLOT_NAMES.map((d, i) => {
    const n = rawNames[i];
    return typeof n === 'string' && n.trim() ? n.trim().slice(0, 200) : d;
  });
  return { slots, names, active };
}

interface KvPlan {
  key: keyof typeof RECORDS;
  def: RecordDef<unknown>;
  legacyKeys: readonly string[];
  value: unknown;
}

function kvPlans(L: Record<string, unknown>): KvPlan[] {
  const plans: KvPlan[] = [];
  const add = (key: keyof typeof RECORDS, legacyKeys: readonly string[], value: unknown) => {
    if (value !== undefined) plans.push({ key, def: RECORDS[key], legacyKeys, value });
  };
  add('resumeSlots', SLOT_KEYS, toSlots(L));
  if (L.qaList !== undefined) add('qaList', ['qaList'], objects(L.qaList).slice(0, 200));
  if (L.appliedJobs !== undefined) add('appliedJobs', ['appliedJobs'], objects(L.appliedJobs));
  if (L.savedJobs !== undefined) add('savedJobs', ['savedJobs'], objects(L.savedJobs));
  if (typeof L.rawResumeBase64 === 'string') {
    // Which slot this file belonged to isn't recorded: it's unassigned (userData fileFor).
    const file = { base64: L.rawResumeBase64, fileType: typeof L.resumeFileType === 'string' ? L.resumeFileType : null };
    add('rawResume', RAW_RESUME_KEYS, { files: [null, null, null], unassigned: file });
  }
  if (L.jm_h1bCache_v4 !== undefined) add('h1bCache', ['jm_h1bCache_v4'], isObject(L.jm_h1bCache_v4) ? L.jm_h1bCache_v4 : {});
  if (L.aiModels !== undefined) add('aiModels', ['aiModels'], isObject(L.aiModels) ? L.aiModels : {});
  const c = L.tailoredResumeCounter;
  if (c !== undefined) add('tailoredResumeCounter', ['tailoredResumeCounter'], typeof c === 'number' && Number.isInteger(c) && c >= 0 ? c : 0);
  return plans;
}

export async function migrateLegacyLocalStorage(db: Database, legacy: LegacyArea): Promise<MigrationReport> {
  const L = await legacy.get([...LEGACY_KEYS]);
  const report: MigrationReport = { migrated: [], kept: [], removed: [] };
  const present = (k: string) => L[k] !== undefined;
  if (!LEGACY_KEYS.some(present)) return report;

  const done = new Set<string>(); // legacy keys safe to remove
  const ctx = { db: db.name, op: 'migrate' };

  await db.transaction([KV_STORE, ANALYSIS_STORE, NOTES_STORE], 'readwrite', async (tx) => {
    const kv = tx.objectStore(KV_STORE);
    for (const plan of kvPlans(L)) {
      let env: Envelope;
      try {
        env = wrapRecord(plan.def, plan.value, ctx);
      } catch {
        report.kept.push(...plan.legacyKeys.filter(present));
        continue;
      }
      // Any record already there (even one this version can't read) is newer: keep it.
      const superseded = (await promisify(kv.getKey(plan.key))) !== undefined;
      if (!superseded) {
        await promisify(kv.put(env, plan.key));
        report.migrated.push(...plan.legacyKeys.filter(present));
      }
      for (const k of plan.legacyKeys) if (present(k)) done.add(k);
    }

    if (present('jm_analysisCache')) {
      const os = tx.objectStore(ANALYSIS_STORE);
      const raw = isObject(L.jm_analysisCache) ? L.jm_analysisCache : {};
      const entries = Object.entries(raw)
        .filter((e): e is [string, Record<string, unknown>] => e[0].length > 0 && isObject(e[1]))
        .map(([key, data]) => ({ key, data, updatedAt: typeof data.timestamp === 'number' ? data.timestamp : 0 }))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, ANALYSIS_MAX);
      for (const e of entries) {
        if ((await promisify(os.getKey(e.key))) === undefined) await promisify(os.put(wrapRecord(RECORDS.analysis, e, ctx), e.key));
      }
      report.migrated.push('jm_analysisCache');
      done.add('jm_analysisCache');
    }

    if (present('jm_jobNotes')) {
      const os = tx.objectStore(NOTES_STORE);
      const raw = isObject(L.jm_jobNotes) ? L.jm_jobNotes : {};
      // The legacy map has no timestamps; keep its order (oldest first), all
      // older than any note saved from now on.
      let order = 0;
      for (const [key, text] of Object.entries(raw)) {
        order++;
        if (!key || typeof text !== 'string' || !text.trim()) continue;
        if ((await promisify(os.getKey(key))) !== undefined) continue;
        await promisify(os.put(wrapRecord(RECORDS.note, { key, text: text.trim().slice(0, 100_000), updatedAt: order }, ctx), key));
      }
      report.migrated.push('jm_jobNotes');
      done.add('jm_jobNotes');
    }
  });

  for (const k of STALE_KEYS) if (present(k)) done.add(k);
  report.removed = [...done].filter((k) => !report.kept.includes(k));
  if (report.removed.length) await legacy.remove(report.removed);
  return report;
}
