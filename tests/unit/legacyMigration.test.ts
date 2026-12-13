import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { Database } from '../../src/storage/db';
import { DATA_DB_SPEC } from '../../src/storage/dataDb';
import { migrateLegacyLocalStorage, type LegacyArea } from '../../src/storage/migrations/legacyLocalStorage';
import { userData } from '../../src/storage/userData';

/** In-memory stand-in for chrome.storage.local (multi-key get/remove). */
function fakeLocal(initial: Record<string, unknown>): LegacyArea & { readonly data: Record<string, unknown> } {
  const map = new Map(Object.entries(structuredClone(initial)));
  return {
    get data() {
      return Object.fromEntries(map);
    },
    get: (keys) => Promise.resolve(Object.fromEntries(keys.filter((k) => map.has(k)).map((k) => [k, map.get(k)]))),
    remove: (keys) => {
      for (const k of keys) map.delete(k);
      return Promise.resolve();
    },
  };
}

const ada = { name: 'Ada', email: 'ada@example.test', skills: ['Go'] };
const bea = { name: 'Bea', skills: ['Rust'] };

/** A v1.0.7-era chrome.storage.local, every key the legacy code wrote. */
const v107 = {
  profile: ada,
  profileSlots: [ada, bea, null],
  activeProfileSlot: 0,
  slotNames: ['Backend', 'Data', 'Resume 3'],
  qaList: [{ question: 'First Name', answer: 'Ada', category: 'personal' }],
  appliedJobs: [{ id: '2', title: 'Eng', url: 'https://jobs.test/2' }],
  savedJobs: [{ id: '1', title: 'Eng', url: 'https://jobs.test/1' }],
  rawResumeBase64: 'UEsDBBQ=',
  resumeFileType: 'docx',
  jm_analysisCache: {
    'https://jobs.test/1': { analysis: { matchScore: 81 }, timestamp: 2_000 },
    'https://jobs.test/2': { analysis: { matchScore: 64 }, timestamp: 1_000 },
  },
  jm_jobNotes: { 'https://jobs.test/1': 'Recruiter: Sam', 'https://jobs.test/2': 'Follow up' },
  jm_h1bCache_v4: { acme: { found: true, matches: [], _t: 1 } },
  jm_h1bCache_v3: { acme: { found: true } },
  aiModels: { openai: { models: [{ id: 'gpt-x', name: 'GPT X' }], fetchedAt: '2026-12-01' } },
  tailoredResumeCounter: 7,
  jm_theme: 'dark',
  jm_visaOpen: true,
};

let db: Database;
beforeEach(() => {
  db = new Database(DATA_DB_SPEC, new IDBFactory());
});

describe('migrateLegacyLocalStorage', () => {
  it('moves every legacy key into IndexedDB and leaves only UI flags behind', async () => {
    const local = fakeLocal(v107);
    const report = await migrateLegacyLocalStorage(db, local);
    expect(report.kept).toEqual([]);
    expect(local.data).toEqual({ jm_theme: 'dark', jm_visaOpen: true });

    const d = userData(db);
    expect(await d.slots.get()).toEqual({ slots: [ada, bea, null], names: ['Backend', 'Data', 'Resume 3'], active: 0 });
    expect(await d.qaList.get()).toEqual(v107.qaList);
    expect(await d.appliedJobs.get()).toEqual(v107.appliedJobs);
    expect(await d.savedJobs.get()).toEqual(v107.savedJobs);
    // Which slot the legacy file came from isn't recorded.
    expect(await d.rawResume.all()).toEqual({ files: [null, null, null], unassigned: { base64: 'UEsDBBQ=', fileType: 'docx' } });
    expect(await d.analysis.get('https://jobs.test/1', 3_000)).toEqual({ analysis: { matchScore: 81 }, timestamp: 2_000 });
    expect(await d.notes.get(['https://jobs.test/2'])).toBe('Follow up');
    expect(await d.h1bCache.get()).toEqual(v107.jm_h1bCache_v4);
    expect(await d.aiModels.get()).toEqual(v107.aiModels);
    expect(await d.nextResumeNumber()).toBe(8);
  });

  it('keeps notes in their legacy order, older than any new note', async () => {
    await migrateLegacyLocalStorage(db, fakeLocal(v107));
    const d = userData(db);
    // Fill to the cap with new notes: the two legacy notes are evicted first.
    for (let i = 0; i < 199; i++) await d.notes.set(`new${String(i)}`, 'n', [], 10_000 + i);
    expect(await d.notes.get(['https://jobs.test/1'])).toBe('');
    expect(await d.notes.get(['https://jobs.test/2'])).toBe('Follow up');
  });

  it('treats the top-level profile as the truth for the active slot', async () => {
    const edited = { ...bea, name: 'Bea (edited)' };
    await migrateLegacyLocalStorage(db, fakeLocal({ profile: edited, profileSlots: [ada, bea, null], activeProfileSlot: 1 }));
    expect((await userData(db).slots.get()).slots).toEqual([ada, edited, null]);
  });

  it('handles installs from before resume slots (profile only)', async () => {
    await migrateLegacyLocalStorage(db, fakeLocal({ profile: ada }));
    expect(await userData(db).slots.get()).toEqual({ slots: [ada, null, null], names: ['Resume 1', 'Resume 2', 'Resume 3'], active: 0 });
  });

  it('repairs odd slot data instead of failing', async () => {
    await migrateLegacyLocalStorage(db, fakeLocal({ profileSlots: [ada, 'junk', bea, ada], activeProfileSlot: 9, slotNames: ['', 5] }));
    expect(await userData(db).slots.get()).toEqual({ slots: [ada, null, bea], names: ['Resume 1', 'Resume 2', 'Resume 3'], active: 0 });
  });

  it('a fresh install seeded by the old onInstalled handler migrates to empty defaults', async () => {
    const local = fakeLocal({ profile: null, profileSlots: [null, null, null], activeProfileSlot: 0, slotNames: ['Resume 1', 'Resume 2', 'Resume 3'], qaList: [], savedJobs: [], appliedJobs: [] });
    await migrateLegacyLocalStorage(db, local);
    expect(local.data).toEqual({});
    expect(await userData(db).slots.activeProfile()).toBeNull();
  });

  it('is idempotent, and never overwrites data saved since', async () => {
    await migrateLegacyLocalStorage(db, fakeLocal(v107));
    const d = userData(db);
    await d.qaList.set([{ question: 'Changed', answer: 'yes' }]);
    await d.notes.set('https://jobs.test/1', 'Newer note');
    // A legacy copy reappears (e.g. an interrupted earlier run): it must not win.
    const report = await migrateLegacyLocalStorage(db, fakeLocal(v107));
    expect(await d.qaList.get()).toEqual([{ question: 'Changed', answer: 'yes' }]);
    expect(await d.notes.get(['https://jobs.test/1'])).toBe('Newer note');
    expect(report.migrated).not.toContain('qaList');
    expect(await migrateLegacyLocalStorage(db, fakeLocal({}))).toEqual({ migrated: [], kept: [], removed: [] });
  });

  it('leaves a value it cannot validate in place, and reports it', async () => {
    const local = fakeLocal({ qaList: v107.qaList, rawResumeBase64: 'x', resumeFileType: 'y'.repeat(500) });
    const report = await migrateLegacyLocalStorage(db, local);
    expect(report.kept.sort()).toEqual(['rawResumeBase64', 'resumeFileType']);
    expect(local.data).toEqual({ rawResumeBase64: 'x', resumeFileType: 'y'.repeat(500) });
    expect(await userData(db).qaList.get()).toEqual(v107.qaList);
  });

  it('keeps every legacy key if the IndexedDB write fails', async () => {
    const local = fakeLocal(v107);
    await db.close();
    const broken = new Database({ ...DATA_DB_SPEC, upgrades: { ...DATA_DB_SPEC.upgrades, 2: () => { throw new Error('disk full'); } } }, new IDBFactory());
    await expect(migrateLegacyLocalStorage(broken, local)).rejects.toThrow();
    expect(local.data).toEqual(v107);
  });

  it('caps the analysis cache at the newest 50', async () => {
    const cache = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`https://jobs.test/${String(i)}`, { analysis: {}, timestamp: i }]));
    await migrateLegacyLocalStorage(db, fakeLocal({ jm_analysisCache: cache }));
    const all = await userData(db).analysis.all();
    expect(all).toHaveLength(50);
  });
});
