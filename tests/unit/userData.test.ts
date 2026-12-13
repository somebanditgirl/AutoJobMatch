import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { Database, openDatabase } from '../../src/storage/db';
import { DATA_DB_SPEC } from '../../src/storage/dataDb';
import { ANALYSIS_MAX, ANALYSIS_TTL_MS, NOTES_MAX, emptySlots, userData, type UserData } from '../../src/storage/userData';

let data: UserData;
beforeEach(() => {
  data = userData(new Database(DATA_DB_SPEC, new IDBFactory()));
});

describe('data database v2', () => {
  it('upgrades v1 (kv only) to v2 with the analysis and notes stores', async () => {
    const idb = new IDBFactory();
    (await openDatabase(idb, { ...DATA_DB_SPEC, version: 1 })).close();
    const db = await openDatabase(idb, { ...DATA_DB_SPEC, version: 2 });
    expect([...db.objectStoreNames].sort()).toEqual(['analysisCache', 'kv', 'notes']);
    db.close();
  });
});

describe('resume slots', () => {
  it('defaults to three empty slots', async () => {
    expect(await data.slots.get()).toEqual(emptySlots());
    expect(await data.slots.activeProfile()).toBeNull();
  });

  it('saves the active profile into the active slot', async () => {
    await data.slots.set({ slots: [{ name: 'A' }, { name: 'B' }, null], names: ['One', 'Two', 'Three'], active: 1 });
    await data.slots.saveActiveProfile({ name: 'B2' });
    const s = await data.slots.get();
    expect(s.slots).toEqual([{ name: 'A' }, { name: 'B2' }, null]);
    expect(await data.slots.activeProfile()).toEqual({ name: 'B2' });
  });

  it('switches only to a slot with a profile', async () => {
    await data.slots.set({ slots: [{ name: 'A' }, null, { name: 'C' }], names: ['One', 'Two', 'Three'], active: 0 });
    expect((await data.slots.setActive(1)).active).toBe(0);
    expect((await data.slots.setActive(2)).active).toBe(2);
    expect(await data.slots.activeProfile()).toEqual({ name: 'C' });
  });

  it('refuses a malformed slot state', async () => {
    await expect(data.slots.set({ slots: [null], names: ['a'], active: 0 })).rejects.toThrow();
  });
});

describe('deleting a resume', () => {
  const FILE = { base64: 'UEsDBA==', fileType: 'docx' };
  const three = () => data.slots.set({ slots: [{ name: 'A' }, { name: 'B' }, { name: 'C' }], names: ['Backend', 'Data', 'Lead'], active: 1 });

  it('empties the slot and resets its name, keeping the others', async () => {
    await three();
    const s = await data.slots.deleteResume(0);
    expect(s.slots).toEqual([null, { name: 'B' }, { name: 'C' }]);
    expect(s.names).toEqual(['Resume 1', 'Data', 'Lead']);
    expect(s.active).toBe(1);
    expect(await data.slots.get()).toEqual(s);
  });

  it('moves off a deleted active slot to one with a profile', async () => {
    await three();
    expect((await data.slots.deleteResume(1)).active).toBe(0);
    expect(await data.slots.activeProfile()).toEqual({ name: 'A' });
  });

  it('stays put when no resume is left', async () => {
    await data.slots.set({ slots: [null, { name: 'B' }, null], names: ['Resume 1', 'Data', 'Resume 3'], active: 1 });
    const s = await data.slots.deleteResume(1);
    expect(s).toEqual({ slots: [null, null, null], names: ['Resume 1', 'Resume 2', 'Resume 3'], active: 1 });
  });

  it('deletes the uploaded file only when it belongs to the deleted slot', async () => {
    await three();
    await data.rawResume.set({ ...FILE, slot: 2 });
    await data.slots.deleteResume(0);
    expect(await data.rawResume.get()).toEqual({ ...FILE, slot: 2 });
    await data.slots.deleteResume(2);
    expect(await data.rawResume.get()).toEqual({ base64: null, fileType: null });
  });

  it('treats a file saved before slots were recorded as the active slot’s', async () => {
    await three();
    await data.rawResume.set(FILE);
    await data.slots.deleteResume(0); // not active: file kept
    expect((await data.rawResume.get()).base64).toBe(FILE.base64);
    await data.slots.deleteResume(1); // active: file deleted
    expect((await data.rawResume.get()).base64).toBeNull();
  });

  it('deletes any file once every slot is empty', async () => {
    await data.slots.set({ slots: [{ name: 'A' }, null, null], names: ['Resume 1', 'Resume 2', 'Resume 3'], active: 0 });
    await data.rawResume.set({ ...FILE, slot: 2 });
    await data.slots.deleteResume(0);
    expect((await data.rawResume.get()).base64).toBeNull();
  });
});

describe('lists', () => {
  it('update is atomic: concurrent prepends are all kept', async () => {
    await Promise.all(Array.from({ length: 10 }, (_, i) => data.appliedJobs.update((jobs) => [{ id: String(i) }, ...jobs])));
    expect((await data.appliedJobs.get()).length).toBe(10);
  });

  it('caps the Q&A list at 200', async () => {
    await expect(data.qaList.set(Array.from({ length: 201 }, () => ({ question: 'q' })))).rejects.toThrow();
  });
});

describe('analysis cache', () => {
  it('returns the entry with its timestamp, and expires it after the TTL', async () => {
    await data.analysis.set('https://a.test/1', { analysis: { matchScore: 70 } }, 1_000);
    expect(await data.analysis.get('https://a.test/1', 2_000)).toEqual({ analysis: { matchScore: 70 }, timestamp: 1_000 });
    expect(await data.analysis.get('https://a.test/1', 1_000 + ANALYSIS_TTL_MS + 1)).toBeNull();
    expect(await data.analysis.all()).toEqual([]); // expired entry deleted
  });

  it(`keeps the newest ${String(ANALYSIS_MAX)}`, async () => {
    for (let i = 0; i < ANALYSIS_MAX + 5; i++) await data.analysis.set(`https://a.test/${String(i)}`, { i }, i);
    const all = await data.analysis.all();
    expect(all).toHaveLength(ANALYSIS_MAX);
    expect(all.map((d) => d.i)).not.toContain(4);
    expect(all.map((d) => d.i)).toContain(5);
  });
});

describe('notes', () => {
  it('reads the first key with a note (normalized, then the raw-URL fallback)', async () => {
    await data.notes.set('https://raw.test/?utm=1', 'old note');
    expect(await data.notes.get(['https://raw.test/', 'https://raw.test/?utm=1'])).toBe('old note');
  });

  it('saving under the normalized key drops the raw-URL duplicate', async () => {
    await data.notes.set('https://raw.test/?utm=1', 'old note');
    await data.notes.set('https://raw.test/', 'new note', ['https://raw.test/?utm=1']);
    expect(await data.notes.get(['https://raw.test/?utm=1'])).toBe('');
    expect(await data.notes.get(['https://raw.test/'])).toBe('new note');
  });

  it('empty text deletes the note', async () => {
    await data.notes.set('k', 'x');
    await data.notes.set('k', '   ');
    expect(await data.notes.get(['k'])).toBe('');
  });

  it(`keeps the newest ${String(NOTES_MAX)}`, async () => {
    for (let i = 0; i < NOTES_MAX + 3; i++) await data.notes.set(`k${String(i)}`, `n${String(i)}`, [], i);
    expect(await data.notes.get(['k0'])).toBe('');
    expect(await data.notes.get(['k3'])).toBe('n3');
  });
});

describe('small records', () => {
  it('counts tailored resumes atomically', async () => {
    const got = await Promise.all([data.nextResumeNumber(), data.nextResumeNumber(), data.nextResumeNumber()]);
    expect(got.sort()).toEqual([1, 2, 3]);
  });

  it('merges model lists per provider', async () => {
    await Promise.all([data.aiModels.put('openai', { models: [1] }), data.aiModels.put('groq', { models: [2] })]);
    expect(await data.aiModels.get()).toEqual({ openai: { models: [1] }, groq: { models: [2] } });
  });

  it('stores the raw resume', async () => {
    expect(await data.rawResume.get()).toEqual({ base64: null, fileType: null });
    await data.rawResume.set({ base64: 'UEsD', fileType: 'docx' });
    expect(await data.rawResume.get()).toEqual({ base64: 'UEsD', fileType: 'docx' });
  });
});
