import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { PENDING_REPLACE_TTL_MS, profileService } from '../../src/background/profile/profileService';
import { resumeSchema as parsedResumeSchema } from '../../src/core/llm/tasks';
import type { Claim } from '../../src/core/profile/claims';
import { claimEditSchema, editToData } from '../../src/core/profile/edits';
import { extractClaims, extractedSchema } from '../../src/core/profile/extract';
import { mergeResume } from '../../src/core/profile/merge';
import { planRemove, planReplace } from '../../src/core/profile/replace';
import { Database } from '../../src/storage/db';
import { DATA_DB_SPEC } from '../../src/storage/dataDb';
import { profileStore, type NewResume } from '../../src/storage/profileStore';

// Invented people and companies only (AGENTS §9).
const ex = (p: Record<string, unknown>) => extractClaims(parsedResumeSchema.parse(p));

const V1 = {
  experience: [
    { title: 'Engineer', company: 'Acme', dates: '2020 - 2022', description: '• Shipped search\n• Cut costs 10%' },
    { title: 'Intern', company: 'Globex', dates: '2019', description: '' },
  ],
  skills: ['Python', 'SQL', 'Perl'],
};
// v2: Acme dates fixed, an achievement reworded, the internship and Perl dropped, Go added.
const V2 = {
  experience: [{ title: 'Engineer', company: 'Acme', dates: '2019 - 2022', description: '• Shipped search\n• Cut cloud costs 10%' }],
  skills: ['Python', 'SQL', 'Go'],
};

let n = 0;
const newId = () => `c${String(++n)}`;

function v1Claims(): Claim[] {
  return mergeResume([], ex(V1), { resumeId: 'A', now: 1, newId }).upserts;
}

const find = (claims: readonly Claim[], label: (c: Claim) => boolean) => claims.find(label);
const skill = (name: string) => (c: Claim) => c.data.kind === 'skill' && c.data.name === name;

describe('planRemove', () => {
  it('matches the store rules: orphan proposed facts go, others are detached', () => {
    const claims = v1Claims().map((c) => (skill('SQL')(c) ? { ...c, status: 'confirmed' as const } : c));
    const plan = planRemove(claims, 'A', 5);
    expect(plan.detached.map((c) => c.data.kind === 'skill' && c.data.name)).toEqual(['SQL']);
    expect(plan.detached[0]?.sourceResumeIds).toEqual([]);
    expect(plan.deleteIds.size).toBe(claims.length - 1);
  });
});

describe('planReplace', () => {
  it('diffs a new version: new, changed, removed, unchanged', () => {
    const plan = planReplace(v1Claims(), 'A', ex(V2), { now: 9, newId });
    const { diff } = plan;
    expect(diff.added.map((d) => d.label).sort()).toEqual(['Cut cloud costs 10%', 'Go']);
    expect(diff.changed).toEqual([{ kind: 'role', before: 'Engineer at Acme (2020 - 2022)', after: 'Engineer at Acme (2019 - 2022)' }]);
    expect(diff.removed.map((d) => d.label).sort()).toEqual(['Cut costs 10%', 'Intern at Globex (2019)', 'Perl']);
    expect(diff.removed.every((d) => !d.kept)).toBe(true);
    // Shipped search (under the same employer and title), Python, SQL.
    expect(diff.unchanged).toBe(3);
    // Nothing was confirmed, so the old version simply goes: no self-conflict.
    expect(diff.conflicts).toBe(0);
  });

  it('keeps confirmed facts, re-matches them, and flags a confirmed role the new version contradicts', () => {
    const claims = v1Claims().map((c) =>
      skill('Python')(c) || skill('Perl')(c) || (c.data.kind === 'role' && c.data.company === 'Acme') ? { ...c, status: 'confirmed' as const } : c,
    );
    const plan = planReplace(claims, 'A', ex(V2), { now: 9, newId });
    const python = find(plan.upserts, skill('Python'));
    expect(python).toMatchObject({ status: 'confirmed', sourceResumeIds: ['A'] });
    // Perl is no longer in the resume but the user confirmed it: kept, detached.
    const perl = find(plan.upserts, skill('Perl'));
    expect(perl).toMatchObject({ status: 'confirmed', sourceResumeIds: [] });
    expect(plan.diff.removed.find((d) => d.label === 'Perl')).toMatchObject({ kept: true, status: 'confirmed' });
    expect(plan.conflicts.map((f) => f.field)).toEqual(['dates']);
    expect(plan.diff.conflicts).toBe(1);
  });

  it('the same version again changes nothing', () => {
    const plan = planReplace(v1Claims(), 'A', ex(V1), { now: 9, newId });
    expect(plan.diff).toMatchObject({ added: [], removed: [], changed: [], conflicts: 0 });
    expect(plan.diff.unchanged).toBe(v1Claims().length);
  });

  it('facts shared with another resume stay, only losing nothing', () => {
    const a = v1Claims();
    const both = mergeResume(a, ex({ skills: ['Perl'] }), { resumeId: 'B', now: 2, newId }).upserts;
    const all = a.map((c) => both.find((b) => b.id === c.id) ?? c);
    const plan = planReplace(all, 'A', ex(V2), { now: 9, newId });
    expect(plan.deleteIds).not.toContain(find(all, skill('Perl'))?.id);
    expect(find(plan.upserts, skill('Perl'))?.sourceResumeIds).toEqual(['B']);
    expect(plan.diff.removed.find((d) => d.label === 'Perl')?.kept).toBe(true);
  });
});

describe('edits', () => {
  const role: Claim = { id: 'r', status: 'proposed', source: 'resume_parse', sourceResumeIds: ['A'], data: { kind: 'role', company: 'Acme', title: 'Eng', dates: { raw: '', start: null, end: null }, location: '' }, createdAt: 1, updatedAt: 1 };
  const ach: Claim = { ...role, id: 'a', data: { kind: 'achievement', roleId: 'r', text: 'Did a thing' } };

  it('normalizes typed dates and keeps the achievement under its role', () => {
    expect(editToData(claimEditSchema.parse({ kind: 'role', company: 'Acme', title: 'Engineer', dates: 'Jan 2020 - Present' }), role)).toMatchObject({
      dates: { raw: 'Jan 2020 - Present', start: '2020-01', end: 'present' },
    });
    expect(editToData(claimEditSchema.parse({ kind: 'achievement', text: 'Did two things' }), ach)).toEqual({ kind: 'achievement', roleId: 'r', text: 'Did two things' });
  });

  it('refuses a kind change and empty facts', () => {
    expect(() => editToData(claimEditSchema.parse({ kind: 'skill', name: 'Go' }), role)).toThrow(/kind/);
    expect(claimEditSchema.safeParse({ kind: 'role', company: ' ', title: '', dates: '' }).success).toBe(false);
    expect(claimEditSchema.safeParse({ kind: 'skill', name: '   ' }).success).toBe(false);
    expect(claimEditSchema.safeParse({ kind: 'achievement', text: 'ab' }).success).toBe(false);
  });

  it('extractedSchema accepts what extractClaims makes', () => {
    const e = ex({ ...V1, education: [{ degree: 'BS', school: 'State U', dates: '2016', details: '' }], certifications: ['CKA'], projects: [{ name: 'Ledger', description: '', technologies: ['Go'] }] });
    expect(extractedSchema.parse(e)).toEqual(e);
  });
});

// ── Store and service ─────────────────────────────────────────────────────

function resume(id: string): NewResume {
  return { id, label: id, roleTracks: [], fileName: `${id}.pdf`, fileType: 'pdf', docxBase64: null, text: 'old text', contact: { name: '', email: '', phone: '', location: '', linkedin: '', website: '' }, summary: '', createdAt: 1, updatedAt: 1, parsedAt: 1 };
}

function setup() {
  const db = new Database(DATA_DB_SPEC, new IDBFactory());
  const store = profileStore(db, newId);
  let t = 1_000;
  let id = 0;
  const parse = vi.fn((text: string) => Promise.resolve(parsedResumeSchema.parse(text === 'v2' ? V2 : V1)));
  const svc = profileService({
    db,
    store,
    legacy: { slots: () => Promise.resolve({ slots: [null, null, null], names: ['', '', ''], active: 0 }), files: () => Promise.resolve([null, null, null]) },
    parse,
    now: () => (t += 1_000),
    newId: () => `t${String(++id)}`,
    log: { info: vi.fn() },
  });
  return { store, svc, parse, advance: (ms: number) => (t += ms) };
}

describe('re-upload through the service', () => {
  it('preview writes nothing; apply writes the plan and the new file', async () => {
    const { store, svc } = setup();
    await store.resumes.add(resume('A'), ex(V1));
    const before = await store.claims.list();

    const preview = await svc.previewReplace({ id: 'A', fileName: 'A2.docx', fileType: 'docx', text: 'v2', docxBase64: 'UEsDBA==' });
    expect(preview.diff.added).toHaveLength(2);
    expect(await store.claims.list()).toEqual(before);

    const applied = await svc.applyReplace(preview.token);
    expect(applied).toEqual(preview.diff);
    const r = await store.resumes.get('A');
    expect(r).toMatchObject({ fileName: 'A2.docx', fileType: 'docx', docxBase64: 'UEsDBA==', text: 'v2', label: 'A' });
    const names = (await store.claims.byResume('A')).filter((c) => c.data.kind === 'skill').map((c) => c.data.kind === 'skill' && c.data.name).sort();
    expect(names).toEqual(['Go', 'Python', 'SQL']);
    // The token is single-use.
    await expect(svc.applyReplace(preview.token)).rejects.toThrow(/expired/);
  });

  it('a newer preview replaces the older one; cancel discards it', async () => {
    const { store, svc } = setup();
    await store.resumes.add(resume('A'), ex(V1));
    const first = await svc.previewReplace({ id: 'A', fileName: 'x', fileType: 'txt', text: 'v2' });
    const second = await svc.previewReplace({ id: 'A', fileName: 'y', fileType: 'txt', text: 'v2' });
    await expect(svc.applyReplace(first.token)).rejects.toThrow(/expired/);
    await svc.cancelReplace(second.token);
    await expect(svc.applyReplace(second.token)).rejects.toThrow(/expired/);
  });

  it('a preview older than an hour cannot be applied', async () => {
    const { store, svc, advance } = setup();
    await store.resumes.add(resume('A'), ex(V1));
    const p = await svc.previewReplace({ id: 'A', fileName: 'x', fileType: 'txt', text: 'v2' });
    advance(PENDING_REPLACE_TTL_MS);
    await expect(svc.applyReplace(p.token)).rejects.toThrow(/expired/);
  });

  it('refuses a preview for a resume that is gone', async () => {
    const { svc, parse } = setup();
    await expect(svc.previewReplace({ id: 'nope', fileName: 'x', fileType: 'txt', text: 'v2' })).rejects.toThrow(/no longer exists/);
    expect(parse).not.toHaveBeenCalled();
  });

  it('edits a fact into a confirmed user_entry, and adds a skill', async () => {
    const { store, svc } = setup();
    await store.resumes.add(resume('A'), ex(V1));
    const perl = (await store.claims.list()).find(skill('Perl'));
    const edited = await svc.editClaim(perl?.id ?? '', { kind: 'skill', name: 'Perl 5' });
    expect(edited).toMatchObject({ status: 'confirmed', source: 'user_entry', sourceResumeIds: ['A'], data: { name: 'Perl 5' } });
    await expect(svc.editClaim(perl?.id ?? '', { kind: 'credential', name: 'x' })).rejects.toThrow();
    const added = await svc.addClaim({ kind: 'skill', name: 'Rust' });
    expect(added).toMatchObject({ status: 'confirmed', source: 'user_entry', sourceResumeIds: [] });
    // An edited fact survives removing its resume.
    await store.resumes.remove('A');
    expect((await store.claims.list()).map((c) => c.data.kind === 'skill' && c.data.name).sort()).toEqual(['Perl 5', 'Rust']);
  });
});
