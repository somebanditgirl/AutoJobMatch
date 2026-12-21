import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { type Resume } from '../../src/core/profile/claims';
import { extractClaims } from '../../src/core/profile/extract';
import { resumeSchema as parsedResumeSchema } from '../../src/core/llm/tasks';
import { Database, StorageError, openDatabase, promisify } from '../../src/storage/db';
import { CLAIMS_STORE, CONFLICTS_STORE, DATA_DB_SPEC, KV_STORE, LOG_STORE, RESUMES_STORE } from '../../src/storage/dataDb';
import { profileStore, type NewResume } from '../../src/storage/profileStore';

const extracted = (p: Record<string, unknown>) => extractClaims(parsedResumeSchema.parse(p));

const ACME = {
  experience: [{ title: 'Engineer', company: 'Acme', dates: '2020 - 2022', description: '• Shipped search\n• Cut costs 10%' }],
  skills: ['Python', 'SQL'],
};

function resume(id: string, t: number, extra: Partial<Resume> = {}): NewResume {
  return {
    id,
    label: `Resume ${id}`,
    roleTracks: [],
    fileName: `${id}.pdf`,
    fileType: 'pdf',
    docxBase64: null,
    text: 'resume text',
    contact: { name: 'Sam Example', email: '', phone: '', location: '', linkedin: '', website: '' },
    summary: '',
    createdAt: t,
    updatedAt: t,
    parsedAt: t,
    ...extra,
  };
}

function setup() {
  let n = 0;
  const db = new Database(DATA_DB_SPEC, new IDBFactory());
  return { db, store: profileStore(db, () => `c${String(++n)}`) };
}

describe('data database v4', () => {
  it('upgrading from v3 adds the profile stores and keeps existing data', async () => {
    const idb = new IDBFactory();
    const v3 = await openDatabase(idb, { ...DATA_DB_SPEC, version: 3 });
    const tx = v3.transaction(KV_STORE, 'readwrite');
    await promisify(tx.objectStore(KV_STORE).put({ schemaVersion: 1, value: 7 }, 'tailoredResumeCounter'));
    v3.close();

    const v4 = await openDatabase(idb, { ...DATA_DB_SPEC, version: 4 });
    expect(v4.version).toBe(4);
    const names = [...v4.objectStoreNames];
    for (const s of [KV_STORE, LOG_STORE, RESUMES_STORE, CLAIMS_STORE, CONFLICTS_STORE]) expect(names).toContain(s);
    const claims = v4.transaction(CLAIMS_STORE).objectStore(CLAIMS_STORE);
    expect([...claims.indexNames].sort()).toEqual(['bySourceResume', 'byStatus']);
    expect(claims.index('bySourceResume').multiEntry).toBe(true);
    const kept: unknown = await promisify(v4.transaction(KV_STORE).objectStore(KV_STORE).get('tailoredResumeCounter'));
    expect(kept).toEqual({ schemaVersion: 1, value: 7 });
    v4.close();
  });
});

describe('profileStore', () => {
  it('adds a resume with its claims; the first resume is the default', async () => {
    const { store } = setup();
    const result = await store.resumes.add(resume('A', 1), extracted(ACME));
    expect(result.added).toHaveLength(5); // role, 2 achievements, 2 skills
    expect((await store.resumes.list()).map((r) => [r.id, r.isDefault])).toEqual([['A', true]]);
    expect(await store.claims.byResume('A')).toHaveLength(5);
    expect(await store.claims.byStatus('proposed')).toHaveLength(5);
    expect(await store.claims.byStatus('confirmed')).toHaveLength(0);
  });

  it('a second resume merges into the same claims and is not the default', async () => {
    const { store } = setup();
    await store.resumes.add(resume('A', 1), extracted(ACME));
    const r = await store.resumes.add(resume('B', 2), extracted({ skills: ['python', 'Go'] }));
    expect(r.matched).toHaveLength(1);
    expect(r.added).toHaveLength(1);
    expect(await store.claims.list()).toHaveLength(6);
    expect((await store.claims.byResume('B')).map((c) => c.data.kind === 'skill' && c.data.name).sort()).toEqual(['Go', 'Python']);
    expect((await store.resumes.list()).map((x) => x.isDefault)).toEqual([true, false]);
  });

  it('stores conflicts between resumes as open', async () => {
    const { store } = setup();
    await store.resumes.add(resume('A', 1), extracted(ACME));
    await store.resumes.add(resume('B', 2), extracted({ experience: [{ title: 'Engineer', company: 'Acme Inc', dates: '2019 - 2022', description: '' }] }));
    const open = await store.conflicts.open();
    expect(open).toHaveLength(1);
    const resolved = await store.conflicts.resolve(open[0]?.id ?? '', 9);
    expect(resolved).toMatchObject({ status: 'resolved', resolvedAt: 9 });
    expect(await store.conflicts.open()).toEqual([]);
  });

  it('refuses a duplicate resume id and writes nothing', async () => {
    const { store } = setup();
    await store.resumes.add(resume('A', 1), extracted(ACME));
    await expect(store.resumes.add(resume('A', 2), extracted({ skills: ['Rust'] }))).rejects.toBeInstanceOf(StorageError);
    expect(await store.claims.list()).toHaveLength(5);
  });

  it('an invalid resume aborts the whole add: no claims are written', async () => {
    const { store } = setup();
    await expect(store.resumes.add(resume('A', 1, { label: '' }), extracted(ACME))).rejects.toBeInstanceOf(StorageError);
    expect(await store.claims.list()).toEqual([]);
    expect(await store.resumes.list()).toEqual([]);
  });

  it('updates label and role tracks, and moves the default', async () => {
    const { store } = setup();
    await store.resumes.add(resume('A', 1), extracted(ACME));
    await store.resumes.add(resume('B', 2), extracted({}));
    await store.resumes.add(resume('C', 3), extracted({}), { makeDefault: true });
    expect((await store.resumes.list()).map((r) => r.isDefault)).toEqual([false, false, true]);
    const b = await store.resumes.update('B', { label: 'Backend', roleTracks: ['Backend'], isDefault: true }, 5);
    expect(b).toMatchObject({ label: 'Backend', roleTracks: ['Backend'], isDefault: true, updatedAt: 5 });
    expect((await store.resumes.list()).map((r) => r.isDefault)).toEqual([false, true, false]);
    await expect(store.resumes.update('nope', { label: 'x' })).rejects.toBeInstanceOf(StorageError);
  });

  it('sets claim status for the user', async () => {
    const { store } = setup();
    const { added } = await store.resumes.add(resume('A', 1), extracted(ACME));
    const id = added[0] ?? '';
    expect(await store.claims.setStatus(id, 'confirmed', 3)).toMatchObject({ status: 'confirmed', updatedAt: 3 });
    expect(await store.claims.byStatus('confirmed')).toHaveLength(1);
    await expect(store.claims.setStatus('nope', 'rejected')).rejects.toBeInstanceOf(StorageError);
  });

  describe('remove', () => {
    it('deletes claims only that resume supplied and the user never touched', async () => {
      const { store } = setup();
      await store.resumes.add(resume('A', 1), extracted(ACME));
      await store.resumes.add(resume('B', 2), extracted({ skills: ['Python', 'Go'] }));
      const r = await store.resumes.remove('B', 7);
      const goGone = r.deletedClaimIds.length === 1;
      expect(goGone).toBe(true);
      const python = (await store.claims.list()).find((c) => c.data.kind === 'skill' && c.data.name === 'Python');
      expect(python?.sourceResumeIds).toEqual(['A']);
      expect(python?.updatedAt).toBe(7);
      expect(r.detachedClaimIds).toEqual([python?.id]);
      expect(await store.resumes.get('B')).toBeUndefined();
    });

    it('keeps a claim the user confirmed or rejected, even with no source left', async () => {
      const { store } = setup();
      await store.resumes.add(resume('A', 1), extracted(ACME));
      const [sql] = (await store.claims.list()).filter((c) => c.data.kind === 'skill' && c.data.name === 'SQL');
      const [python] = (await store.claims.list()).filter((c) => c.data.kind === 'skill' && c.data.name === 'Python');
      await store.claims.setStatus(sql?.id ?? '', 'confirmed');
      await store.claims.setStatus(python?.id ?? '', 'rejected');
      await store.resumes.remove('A');
      const left = await store.claims.list();
      expect(left.map((c) => c.id).sort()).toEqual([sql?.id, python?.id].sort());
      for (const c of left) expect(c.sourceResumeIds).toEqual([]);
    });

    it('keeps a role while one of its achievements is kept', async () => {
      const { store } = setup();
      await store.resumes.add(resume('A', 1), extracted(ACME));
      const achievement = (await store.claims.list()).find((c) => c.data.kind === 'achievement');
      await store.claims.setStatus(achievement?.id ?? '', 'confirmed');
      await store.resumes.remove('A');
      const kinds = (await store.claims.list()).map((c) => c.data.kind).sort();
      expect(kinds).toEqual(['achievement', 'role']);
    });

    it('drops conflicts that involve deleted claims', async () => {
      const { store } = setup();
      await store.resumes.add(resume('A', 1), extracted(ACME));
      await store.resumes.add(resume('B', 2), extracted({ experience: [{ title: 'Engineer', company: 'Acme', dates: '2018 - 2022', description: '' }] }));
      expect(await store.conflicts.list()).toHaveLength(1);
      await store.resumes.remove('B');
      expect(await store.conflicts.list()).toEqual([]);
    });

    it('passes the default to the oldest remaining resume', async () => {
      const { store } = setup();
      await store.resumes.add(resume('A', 1), extracted({}));
      await store.resumes.add(resume('B', 2), extracted({}));
      await store.resumes.add(resume('C', 3), extracted({}));
      await store.resumes.remove('A');
      expect((await store.resumes.list()).map((r) => [r.id, r.isDefault])).toEqual([['B', true], ['C', false]]);
    });

    it('removing an unknown resume does nothing', async () => {
      const { store } = setup();
      expect(await store.resumes.remove('nope')).toEqual({ deletedClaimIds: [], detachedClaimIds: [] });
    });
  });
});
