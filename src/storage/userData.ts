// User data moved out of chrome.storage.local (P1.3, gap G3).
//
// These keep the legacy shapes, so the legacy handlers in background.js and
// the pages change only where they read and write, not what they store. The
// claims model (P2.2) and the jobs/applications stores (P3) replace them.
//
// Everything here lives in the data database, which content scripts can't
// open. Content scripts reach the few parts they need (slot names, the
// analysis and notes for their own page) through narrow messages.
import { z } from 'zod';
import { promisify, type Database } from './db';
import { ANALYSIS_STORE, BY_UPDATED, KV_STORE, NOTES_STORE } from './dataDb';
import { defineRecord, wrapRecord, type RecordDef } from './record';
import { collection } from './repos/collection';
import { kvRecord } from './repos/kv';

// ── Shapes ───────────────────────────────────────────────────────────────

const loose = z.looseObject({});
export type LooseRecord = z.infer<typeof loose>;

export const SLOT_COUNT = 3;
export const DEFAULT_SLOT_NAMES = ['Resume 1', 'Resume 2', 'Resume 3'] as const;

const slotsSchema = z.object({
  /** One parsed profile (or null for an empty slot) per slot. */
  slots: z.array(loose.nullable()).length(SLOT_COUNT),
  names: z.array(z.string().max(200)).length(SLOT_COUNT),
  active: z.number().int().min(0).max(SLOT_COUNT - 1),
});
export type ResumeSlots = z.infer<typeof slotsSchema>;

/** One uploaded resume file. base64 is null for a PDF (only its text is kept). */
const resumeFileSchema = z.object({
  base64: z.string().nullable(),
  fileType: z.string().max(200).nullable(),
});
export type RawResume = z.infer<typeof resumeFileSchema>;

/**
 * v2: one file per slot. `unassigned` is a file saved before files were
 * stored per slot, so which resume it belongs to isn't known (see fileFor).
 */
const resumeFilesSchema = z.object({
  files: z.array(resumeFileSchema.nullable()).length(SLOT_COUNT),
  unassigned: resumeFileSchema.nullable(),
});
export type ResumeFiles = z.infer<typeof resumeFilesSchema>;

const NO_FILE: RawResume = { base64: null, fileType: null };
const noFiles = (): ResumeFiles => ({ files: [null, null, null], unassigned: null });

/** v1 held one file, with the slot it was uploaded to when known. */
function rawResumeV1toV2(value: unknown): ResumeFiles {
  const v = (value ?? {}) as { base64?: unknown; fileType?: unknown; slot?: unknown };
  const file: RawResume = {
    base64: typeof v.base64 === 'string' ? v.base64 : null,
    fileType: typeof v.fileType === 'string' ? v.fileType : null,
  };
  const out = noFiles();
  if (typeof v.slot === 'number' && Number.isInteger(v.slot) && v.slot >= 0 && v.slot < SLOT_COUNT) out.files[v.slot] = file;
  else out.unassigned = file;
  return out;
}

/**
 * The file for the active resume. A slot's own file always wins. A file
 * saved before files were per slot is used only when it can only belong to
 * the active resume: it's the only resume, or the only one uploaded as a
 * DOCX. Otherwise there is no file, and tailoring asks for an upload rather
 * than editing another resume's document.
 */
export function fileFor(state: ResumeSlots, files: ResumeFiles): RawResume {
  const own = files.files[state.active];
  if (own) return own;
  const u = files.unassigned;
  if (!u || !state.slots[state.active]) return NO_FILE;
  const filled = state.slots.flatMap((p, i) => (p ? [i] : []));
  const docx = state.slots.flatMap((p, i) => (p?.resumeFileType === 'docx' ? [i] : []));
  const only = (list: number[]) => list.length === 1 && list[0] === state.active;
  return only(filled) || only(docx) ? u : NO_FILE;
}

const analysisSchema = z.object({ key: z.string().min(1), data: loose, updatedAt: z.number() });
const noteSchema = z.object({ key: z.string().min(1), text: z.string().max(100_000), updatedAt: z.number() });
type AnalysisEntry = z.infer<typeof analysisSchema>;
type NoteEntry = z.infer<typeof noteSchema>;

export const RECORDS = {
  resumeSlots: defineRecord({ name: 'resumeSlots', version: 1, schema: slotsSchema }),
  qaList: defineRecord({ name: 'qaList', version: 1, schema: z.array(loose).max(200) }),
  appliedJobs: defineRecord({ name: 'appliedJobs', version: 1, schema: z.array(loose) }),
  savedJobs: defineRecord({ name: 'savedJobs', version: 1, schema: z.array(loose) }),
  rawResume: defineRecord({ name: 'rawResume', version: 2, schema: resumeFilesSchema, migrations: { 2: rawResumeV1toV2 } }),
  h1bCache: defineRecord({ name: 'h1bCache', version: 1, schema: z.record(z.string(), z.unknown()) }),
  aiModels: defineRecord({ name: 'aiModels', version: 1, schema: z.record(z.string(), z.unknown()) }),
  tailoredResumeCounter: defineRecord({ name: 'tailoredResumeCounter', version: 1, schema: z.number().int().min(0) }),
  analysis: defineRecord({ name: 'analysisCache', version: 1, schema: analysisSchema }),
  note: defineRecord({ name: 'note', version: 1, schema: noteSchema }),
} as const;

export const ANALYSIS_MAX = 50;
export const ANALYSIS_TTL_MS = 24 * 60 * 60 * 1000;
export const NOTES_MAX = 200;

export function emptySlots(): ResumeSlots {
  return { slots: [null, null, null], names: [...DEFAULT_SLOT_NAMES], active: 0 };
}

/** Deletes the oldest records (by updatedAt) beyond `max`, inside an open transaction. */
async function trimOldest(os: IDBObjectStore, max: number): Promise<void> {
  const excess = (await promisify(os.count())) - max;
  if (excess <= 0) return;
  const keys = await promisify(os.index(BY_UPDATED).getAllKeys(null, excess));
  for (const k of keys) await promisify(os.delete(k));
}

/** The typed accessors the service worker uses for legacy-shaped user data. */
export function userData(db: Database) {
  const kv = <T>(key: keyof typeof RECORDS, def: RecordDef<T>) => kvRecord(db, KV_STORE, key, def);
  const slots = kv('resumeSlots', RECORDS.resumeSlots);
  const raw = kv('rawResume', RECORDS.rawResume);
  const list = (key: 'qaList' | 'appliedJobs' | 'savedJobs') => {
    const r = kv(key, RECORDS[key]);
    return {
      get: async () => (await r.get()) ?? [],
      set: (value: LooseRecord[]) => r.set(value),
      /** Atomic read-modify-write; `fn` may mutate and return the list. */
      update: async (fn: (items: LooseRecord[]) => LooseRecord[]) => (await r.update((cur) => fn(cur ?? []))) ?? [],
    };
  };
  const analyses = collection<AnalysisEntry>(db, { store: ANALYSIS_STORE, record: RECORDS.analysis, keyOf: (e) => e.key });
  const notes = collection<NoteEntry>(db, { store: NOTES_STORE, record: RECORDS.note, keyOf: (e) => e.key });

  return {
    slots: {
      get: async (): Promise<ResumeSlots> => (await slots.get()) ?? emptySlots(),
      set: (value: ResumeSlots) => slots.set(value),
      /** The active slot's profile, or null if that slot is empty. */
      activeProfile: async (): Promise<LooseRecord | null> => {
        const s = (await slots.get()) ?? emptySlots();
        return s.slots[s.active] ?? null;
      },
      /** Writes `profile` into the active slot (SAVE_PROFILE). */
      saveActiveProfile: async (profile: LooseRecord | null) => {
        await slots.update((cur) => {
          const s = cur ?? emptySlots();
          const next = [...s.slots];
          next[s.active] = profile;
          return { ...s, slots: next };
        });
      },
      /**
       * Deletes the resume in `slot`: its profile, its custom name, and its
       * file (plus an unassigned file, if the slot was active). If it was active,
       * another slot with a profile becomes active. Resolves with the new state.
       */
      deleteResume: async (slot: number): Promise<ResumeSlots> => {
        let wasActive = false;
        const next =
          (await slots.update((cur) => {
            const s = cur ?? emptySlots();
            wasActive = s.active === slot;
            const profiles = s.slots.map((p, i) => (i === slot ? null : p));
            const names = s.names.map((n, i) => (i === slot ? DEFAULT_SLOT_NAMES[i] ?? n : n));
            const fallback = profiles.findIndex(Boolean);
            const active = wasActive && fallback !== -1 ? fallback : s.active;
            return { slots: profiles, names, active };
          })) ?? emptySlots();
        const allEmpty = next.slots.every((p) => !p);
        // Returning undefined deletes the record, file bytes and all.
        await raw.update((cur) => {
          if (!cur || allEmpty) return undefined;
          const next: ResumeFiles = {
            files: cur.files.map((f, i) => (i === slot ? null : f)),
            unassigned: wasActive ? null : cur.unassigned,
          };
          return next.files.some(Boolean) || next.unassigned ? next : undefined;
        });
        return next;
      },
      /** Makes `slot` active if it has a profile. Resolves with the resulting state. */
      setActive: async (slot: number): Promise<ResumeSlots> => {
        const next = await slots.update((cur) => {
          const s = cur ?? emptySlots();
          return s.slots[slot] ? { ...s, active: slot } : s;
        });
        return next ?? emptySlots();
      },
    },
    qaList: list('qaList'),
    appliedJobs: list('appliedJobs'),
    savedJobs: list('savedJobs'),
    rawResume: {
      /** Every stored file, per slot. */
      all: async (): Promise<ResumeFiles> => (await raw.get()) ?? noFiles(),
      /** The active resume's file (fileFor), or no file. */
      active: async (): Promise<RawResume> => fileFor((await slots.get()) ?? emptySlots(), (await raw.get()) ?? noFiles()),
      /**
       * Stores `file` as `slot`'s file (null removes it). Any unassigned file
       * goes: a new upload used to overwrite it.
       */
      setForSlot: async (slot: number, file: RawResume | null): Promise<void> => {
        await raw.update((cur) => {
          const files = (cur ?? noFiles()).files.map((f, i) => (i === slot ? file : f));
          return files.some(Boolean) ? { files, unassigned: null } : undefined;
        });
      },
    },
    h1bCache: {
      get: async () => (await kv('h1bCache', RECORDS.h1bCache).get()) ?? {},
      update: (fn: (cache: Record<string, unknown>) => Record<string, unknown>) => kv('h1bCache', RECORDS.h1bCache).update((cur) => fn(cur ?? {})),
    },
    aiModels: {
      get: async () => (await kv('aiModels', RECORDS.aiModels).get()) ?? {},
      put: (provider: string, value: unknown) => kv('aiModels', RECORDS.aiModels).update((cur) => ({ ...cur, [provider]: value })),
    },
    /** Atomically increments and returns the tailored-resume counter. */
    nextResumeNumber: async (): Promise<number> =>
      (await kv('tailoredResumeCounter', RECORDS.tailoredResumeCounter).update((n) => (n ?? 0) + 1)) ?? 1,

    analysis: {
      /** The cached analysis for a page, or null if missing or older than the TTL (then deleted). */
      get: async (key: string, now = Date.now()): Promise<LooseRecord | null> => {
        const entry = await analyses.get(key);
        if (!entry) return null;
        if (now - entry.updatedAt > ANALYSIS_TTL_MS) {
          await analyses.delete(key);
          return null;
        }
        return { ...entry.data, timestamp: entry.updatedAt };
      },
      set: async (key: string, data: LooseRecord, now = Date.now()) => {
        const env = { key, data, updatedAt: now };
        await db.transaction(ANALYSIS_STORE, 'readwrite', async (tx) => {
          const os = tx.objectStore(ANALYSIS_STORE);
          await promisify(os.put(wrapRecord(RECORDS.analysis, env, { db: db.name }), key));
          await trimOldest(os, ANALYSIS_MAX);
        });
      },
      /** Every cached analysis (for the stats page). */
      all: async (): Promise<LooseRecord[]> => (await analyses.getAll()).map((e) => e.data),
    },
    notes: {
      /** The note for the first key that has one (the normalized URL, then raw-URL fallbacks). */
      get: async (keys: string[]): Promise<string> => {
        for (const k of keys) {
          const n = k ? await notes.get(k) : undefined;
          if (n) return n.text;
        }
        return '';
      },
      /** Saves (or, for empty text, deletes) a note; also drops entries under `staleKeys`. */
      set: async (key: string, text: string, staleKeys: string[] = [], now = Date.now()) => {
        const trimmed = text.trim();
        await db.transaction(NOTES_STORE, 'readwrite', async (tx) => {
          const os = tx.objectStore(NOTES_STORE);
          for (const k of staleKeys) if (k && k !== key) await promisify(os.delete(k));
          if (trimmed) {
            await promisify(os.put(wrapRecord(RECORDS.note, { key, text: trimmed, updatedAt: now }, { db: db.name }), key));
            await trimOldest(os, NOTES_MAX);
          } else {
            await promisify(os.delete(key));
          }
        });
      },
    },
  };
}

export type UserData = ReturnType<typeof userData>;
