import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { Database, openDatabase, promisify } from '../../src/storage/db';
import { DATA_DB_SPEC, KV_STORE } from '../../src/storage/dataDb';
import { ANALYSIS_MAX, ANALYSIS_TTL_MS, NOTES_MAX, emptySlots, fileFor, userData, type ResumeFiles, type ResumeSlots, type UserData } from '../../src/storage/userData';

let db: Database;
let data: UserData;
beforeEach(() => {
  db = new Database(DATA_DB_SPEC, new IDBFactory());
  data = userData(db);
});

const FILE = { base64: 'UEsDBA==', fileType: 'docx' };
const FILE2 = { base64: 'UEsDBB==', fileType: 'docx' };
const NO_FILE = { base64: null, fileType: null };
const NONE = { files: [null, null, null], unassigned: null };
/** Three resumes, the second active. */
const three = () => data.slots.set({ slots: [{ name: 'A' }, { name: 'B' }, { name: 'C' }], names: ['Backend', 'Data', 'Lead'], active: 1 });
/** Writes a version-1 rawResume record, as builds before per-slot files did. */
const putV1 = (value: object) =>
  db.transaction(KV_STORE, 'readwrite', (tx) => promisify(tx.objectStore(KV_STORE).put({ schemaVersion: 1, value }, 'rawResume')));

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

  it('deletes only the deleted slot’s file', async () => {
    await three();
    await data.rawResume.setForSlot(0, FILE);
    await data.rawResume.setForSlot(2, FILE2);
    await data.slots.deleteResume(0);
    expect(await data.rawResume.all()).toEqual({ files: [null, null, FILE2], unassigned: null });
    await data.slots.deleteResume(2);
    expect(await data.rawResume.all()).toEqual(NONE);
  });

  it('deletes an unassigned file with the active resume only', async () => {
    await three();
    await putV1(FILE);
    await data.slots.deleteResume(0); // not active: kept
    expect((await data.rawResume.all()).unassigned).toEqual(FILE);
    await data.slots.deleteResume(1); // active: deleted
    expect((await data.rawResume.all()).unassigned).toBeNull();
  });

  it('deletes every file once every slot is empty', async () => {
    await data.slots.set({ slots: [{ name: 'A' }, null, null], names: ['Resume 1', 'Resume 2', 'Resume 3'], active: 0 });
    await data.rawResume.setForSlot(2, FILE2);
    await data.slots.deleteResume(0);
    expect(await data.rawResume.all()).toEqual(NONE);
  });
});

describe('resume files', () => {
  it('keeps one file per slot, and uses the active resume’s own', async () => {
    await three(); // active: 1
    await data.rawResume.setForSlot(0, FILE);
    expect(await data.rawResume.active()).toEqual(NO_FILE); // not resume 2's file
    await data.rawResume.setForSlot(1, FILE2);
    expect(await data.rawResume.active()).toEqual(FILE2);
    await data.slots.setActive(0);
    expect(await data.rawResume.active()).toEqual(FILE);
  });

  it('a PDF upload replaces the slot’s DOCX; null removes it', async () => {
    await three();
    await data.rawResume.setForSlot(1, FILE);
    await data.rawResume.setForSlot(1, { base64: null, fileType: 'pdf' });
    expect(await data.rawResume.active()).toEqual({ base64: null, fileType: 'pdf' });
    await data.rawResume.setForSlot(1, null);
    expect(await data.rawResume.all()).toEqual(NONE);
  });

  it('migrates a v1 file to its recorded slot', async () => {
    await three();
    await putV1({ ...FILE, slot: 2 });
    expect(await data.rawResume.all()).toEqual({ files: [null, null, FILE], unassigned: null });
  });

  it('migrates a v1 file with no slot to unassigned, dropped on the next upload', async () => {
    await three();
    await putV1(FILE);
    expect(await data.rawResume.all()).toEqual({ files: [null, null, null], unassigned: FILE });
    await data.rawResume.setForSlot(0, FILE2);
    expect(await data.rawResume.all()).toEqual({ files: [FILE2, null, null], unassigned: null });
  });
});

describe('fileFor (unassigned files)', () => {
  const files = (over: Partial<ResumeFiles> = {}): ResumeFiles => ({ files: [null, null, null], unassigned: FILE, ...over });
  const state = (slots: ResumeSlots['slots'], active: number): ResumeSlots => ({ slots, names: ['Resume 1', 'Resume 2', 'Resume 3'], active });

  it('uses it for the only resume', () => {
    expect(fileFor(state([null, { name: 'B' }, null], 1), files())).toEqual(FILE);
  });

  it('uses it for the only resume uploaded as a DOCX', () => {
    const s = state([{ name: 'A', resumeFileType: 'pdf' }, { name: 'B', resumeFileType: 'docx' }], 1);
    expect(fileFor({ ...s, slots: [...s.slots, null] }, files())).toEqual(FILE);
    expect(fileFor({ ...s, slots: [...s.slots, null], active: 0 }, files())).toEqual(NO_FILE);
  });

  it('refuses when it could belong to another resume', () => {
    expect(fileFor(state([{ name: 'A' }, { name: 'B' }, null], 0), files())).toEqual(NO_FILE);
    const docx = { resumeFileType: 'docx' };
    expect(fileFor(state([{ name: 'A', ...docx }, { name: 'B', ...docx }, null], 0), files())).toEqual(NO_FILE);
  });

  it('never for an empty slot, and a slot’s own file always wins', () => {
    expect(fileFor(state([null, null, null], 0), files())).toEqual(NO_FILE);
    expect(fileFor(state([{ name: 'A' }, { name: 'B' }, null], 0), files({ files: [FILE2, null, null] }))).toEqual(FILE2);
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

});
