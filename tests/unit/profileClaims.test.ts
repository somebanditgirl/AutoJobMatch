import { describe, expect, it } from 'vitest';
import { claimLabel, claimSchema, type Claim, type ClaimData } from '../../src/core/profile/claims';
import { compareDateRanges, parseDateRange } from '../../src/core/profile/dates';
import { extractClaims, splitAchievements, splitSkills, type ParsedResume } from '../../src/core/profile/extract';
import { mergeResume } from '../../src/core/profile/merge';
import { normalizeCompany, normalizeSkill, normalizeTitle } from '../../src/core/profile/normalize';
import { resumeSchema as parsedResumeSchema } from '../../src/core/llm/tasks';

// ── Fixtures ──────────────────────────────────────────────────────────────
// Invented people and companies only (AGENTS §9).

function parsed(partial: Partial<ParsedResume>): ParsedResume {
  return parsedResumeSchema.parse({ ...partial });
}

const RESUME_A = parsed({
  name: 'Sam Example',
  email: 'sam@example.com',
  experience: [
    { title: 'Senior Software Engineer', company: 'Acme Corp.', dates: 'Jan 2020 – Present', description: '• Cut p99 latency 40% by caching\n• Led 4 engineers' },
    { title: 'Software Engineer', company: 'Globex, Inc', dates: '2016 - 2019', description: 'Built the billing service.' },
  ],
  education: [{ degree: 'BS Computer Science', school: 'State University', dates: '2012 – 2016', details: '' }],
  certifications: ['AWS Certified Developer'],
  skills: ['Languages: Python, TypeScript', 'k8s', 'Postgres'],
  projects: [{ name: 'Ledger', description: 'Open-source ledger', technologies: ['Go'] }],
});

let n = 0;
const ids = () => `id${String(++n)}`;
const opts = (resumeId: string, now = 1_000) => ({ resumeId, now, newId: ids });

function byKind(claims: readonly Claim[], kind: ClaimData['kind']) {
  return claims.filter((c) => c.data.kind === kind);
}

// ── dates ─────────────────────────────────────────────────────────────────

describe('parseDateRange', () => {
  it.each([
    ['Jan 2020 – Present', '2020-01', 'present'],
    ['January 2020 - March 2022', '2020-01', '2022-03'],
    ['Sept. 2018 — Current', '2018-09', 'present'],
    ['03/2018 - 05/2020', '2018-03', '2020-05'],
    ['2018-03 to 2020-05', '2018-03', '2020-05'],
    ['2016 - 2019', '2016', '2019'],
    ['2016–2019', '2016', '2019'],
    ['May, 2021 - Jun 2023', '2021-05', '2023-06'],
  ])('reads %s', (raw, start, end) => {
    expect(parseDateRange(raw)).toEqual({ raw, start, end });
  });

  it('reads a single date as an end date (a graduation year)', () => {
    expect(parseDateRange('2016')).toEqual({ raw: '2016', start: null, end: '2016' });
  });

  it.each(['', 'Summer internship', 'Present', '1850 - 1860'])('keeps unreadable text %j as written', (raw) => {
    expect(parseDateRange(raw)).toEqual({ raw, start: null, end: null });
  });

  it('handles null', () => {
    expect(parseDateRange(null)).toEqual({ raw: '', start: null, end: null });
  });
});

describe('compareDateRanges', () => {
  const r = parseDateRange;
  it('same at the precision both give', () => {
    expect(compareDateRanges(r('Jan 2020 - Present'), r('01/2020 – current'))).toBe('same');
    expect(compareDateRanges(r('2020 - 2022'), r('Mar 2020 - Nov 2022'))).toBe('same');
  });
  it('different when both say something and disagree', () => {
    expect(compareDateRanges(r('Jan 2020 - Present'), r('Jan 2021 - Present'))).toBe('different');
    expect(compareDateRanges(r('2020 - 2022'), r('2020 - Present'))).toBe('different');
  });
  it('unknown when either is empty', () => {
    expect(compareDateRanges(r(''), r('2020 - 2022'))).toBe('unknown');
  });
  it('compares unreadable text as written', () => {
    expect(compareDateRanges(r('Summer  term'), r('summer term'))).toBe('same');
    expect(compareDateRanges(r('Summer term'), r('Fall term'))).toBe('different');
  });
});

// ── normalize ─────────────────────────────────────────────────────────────

describe('normalization', () => {
  it.each([
    ['Acme Corp.', 'acme'],
    ['ACME Corporation', 'acme'],
    ['Globex, Inc', 'globex'],
    ['Initech LLC', 'initech'],
    ['Smith & Sons Co. Ltd', 'smith and sons'],
    ['Co', 'co'],
  ])('company %s → %s', (input, out) => {
    expect(normalizeCompany(input)).toBe(out);
  });

  it('expands title abbreviations', () => {
    expect(normalizeTitle('Sr. Software Eng')).toBe(normalizeTitle('Senior Software Engineer'));
    expect(normalizeTitle('Engineering Manager')).not.toBe(normalizeTitle('Engineer'));
  });

  it('maps skill synonyms, and keeps different skills apart', () => {
    expect(normalizeSkill('k8s')).toBe('kubernetes');
    expect(normalizeSkill('Postgres')).toBe(normalizeSkill('PostgreSQL'));
    expect(normalizeSkill('Node')).toBe(normalizeSkill('node.js'));
    expect(normalizeSkill('React')).not.toBe(normalizeSkill('React Native'));
    expect(normalizeSkill('C++')).not.toBe(normalizeSkill('C#'));
    expect(normalizeSkill('Java')).not.toBe(normalizeSkill('JavaScript'));
  });
});

// ── extract ───────────────────────────────────────────────────────────────

describe('extractClaims', () => {
  it('splits bullets, keeps paragraphs whole', () => {
    expect(splitAchievements('• Cut latency 40%\n- Led 4 engineers\n  \n1. Shipped v2')).toEqual(['Cut latency 40%', 'Led 4 engineers', 'Shipped v2']);
    expect(splitAchievements('Did X, e.g. Y. Then Z.')).toEqual(['Did X, e.g. Y. Then Z.']);
    expect(splitAchievements('Built A • Ran B')).toEqual(['Built A', 'Ran B']);
  });

  it('splits bundled skills and drops sentences', () => {
    expect(splitSkills(['Languages: Python, Go', 'SQL', 'x'.repeat(81)])).toEqual(['Python', 'Go', 'SQL']);
  });

  it('copies what the parse returned and nothing else', () => {
    const e = extractClaims(RESUME_A);
    expect(e.contact.name).toBe('Sam Example');
    expect(e.roles).toHaveLength(2);
    expect(e.roles[0]?.role).toMatchObject({ company: 'Acme Corp.', title: 'Senior Software Engineer', dates: { start: '2020-01', end: 'present' } });
    expect(e.roles[0]?.achievements).toEqual(['Cut p99 latency 40% by caching', 'Led 4 engineers']);
    expect(e.others.map((o) => o.kind)).toEqual(['education', 'credential', 'skill', 'skill', 'skill', 'skill', 'project']);
  });

  it('skips empty entries', () => {
    const e = extractClaims(parsed({ experience: [{ title: '', company: '', dates: '2020', description: 'x' }], certifications: [' '] }));
    expect(e.roles).toEqual([]);
    expect(e.others).toEqual([]);
  });
});

// ── merge ─────────────────────────────────────────────────────────────────

describe('mergeResume', () => {
  it('turns a first resume into proposed claims from resume_parse', () => {
    const r = mergeResume([], extractClaims(RESUME_A), opts('A'));
    expect(r.conflicts).toEqual([]);
    expect(r.matched).toEqual([]);
    expect(r.added).toHaveLength(r.upserts.length);
    for (const c of r.upserts) {
      expect(claimSchema.parse(c)).toEqual(c);
      expect(c).toMatchObject({ status: 'proposed', source: 'resume_parse', sourceResumeIds: ['A'] });
    }
    const roles = byKind(r.upserts, 'role');
    const achievements = byKind(r.upserts, 'achievement');
    expect(roles).toHaveLength(2);
    expect(achievements).toHaveLength(3);
    // Every achievement hangs off a role from this merge.
    for (const a of achievements) expect(roles.map((x) => x.id)).toContain(a.data.kind === 'achievement' && a.data.roleId);
    expect(byKind(r.upserts, 'skill').map((c) => claimLabel(c.data))).toEqual(['Python', 'TypeScript', 'k8s', 'Postgres']);
  });

  it('deduplicates within one resume', () => {
    const r = mergeResume([], extractClaims(parsed({ skills: ['Python', 'python', 'Kubernetes', 'k8s'] })), opts('A'));
    expect(byKind(r.upserts, 'skill')).toHaveLength(2);
  });

  it('a second resume with the same facts adds itself as a source and creates nothing', () => {
    const first = mergeResume([], extractClaims(RESUME_A), opts('A'));
    const variant = parsed({
      experience: [
        { title: 'Sr. Software Engineer', company: 'ACME Corporation', dates: '01/2020 - current', description: '- Cut p99 latency 40% by caching.' },
      ],
      skills: ['python', 'Kubernetes', 'PostgreSQL'],
      certifications: ['aws certified developer'],
    });
    const second = mergeResume(first.upserts, extractClaims(variant), opts('B', 2_000));
    expect(second.added).toEqual([]);
    expect(second.conflicts).toEqual([]);
    expect(second.matched).toHaveLength(second.upserts.length);
    for (const c of second.upserts) {
      expect(c.sourceResumeIds).toEqual(['A', 'B']);
      expect(c.updatedAt).toBe(2_000);
    }
  });

  it('never changes the content or status of an existing claim', () => {
    const first = mergeResume([], extractClaims(RESUME_A), opts('A'));
    const confirmed = first.upserts.map((c) => (c.data.kind === 'skill' ? { ...c, status: 'confirmed' as const } : c));
    const rejectedGo = confirmed.map((c) => (c.data.kind === 'project' ? { ...c, status: 'rejected' as const } : c));
    const second = mergeResume(rejectedGo, extractClaims(parsed({ skills: ['Python'], projects: [{ name: 'Ledger', description: 'different words', technologies: ['Rust'] }] })), opts('B'));
    const python = second.upserts.find((c) => c.data.kind === 'skill');
    const ledger = second.upserts.find((c) => c.data.kind === 'project');
    expect(python?.status).toBe('confirmed');
    expect(ledger?.status).toBe('rejected');
    expect(ledger?.data).toEqual(rejectedGo.find((c) => c.data.kind === 'project')?.data);
  });

  it('new achievements under a known role become new proposed claims on that role', () => {
    const first = mergeResume([], extractClaims(RESUME_A), opts('A'));
    const acme = byKind(first.upserts, 'role')[0];
    const second = mergeResume(first.upserts, extractClaims(parsed({
      experience: [{ title: 'Senior Software Engineer', company: 'Acme', dates: 'Jan 2020 - Present', description: '• Cut p99 latency 40% by caching\n• Mentored 3 interns' }],
    })), opts('B'));
    const newOnes = second.upserts.filter((c) => second.added.includes(c.id));
    expect(newOnes).toHaveLength(1);
    expect(newOnes[0]).toMatchObject({ status: 'proposed', data: { kind: 'achievement', roleId: acme?.id, text: 'Mentored 3 interns' } });
  });

  it('flags a dates conflict: same company and title, different dates, different resumes', () => {
    const first = mergeResume([], extractClaims(RESUME_A), opts('A'));
    const second = mergeResume(first.upserts, extractClaims(parsed({
      experience: [{ title: 'Senior Software Engineer', company: 'Acme', dates: 'Jan 2021 - Present', description: '' }],
    })), opts('B'));
    expect(second.conflicts).toHaveLength(1);
    const [conflict] = second.conflicts;
    const oldRole = byKind(first.upserts, 'role')[0];
    expect(conflict).toMatchObject({ field: 'dates', status: 'open', claimIds: [oldRole?.id, second.added[0]] });
    // Neither version is picked: both claims exist.
    expect(byKind(second.upserts, 'role')).toHaveLength(1);
  });

  it('flags a title conflict: same company and dates, different title', () => {
    const first = mergeResume([], extractClaims(RESUME_A), opts('A'));
    const second = mergeResume(first.upserts, extractClaims(parsed({
      experience: [{ title: 'Staff Engineer', company: 'Acme Corp', dates: 'Jan 2020 - Present', description: '' }],
    })), opts('B'));
    expect(second.conflicts.map((c) => c.field)).toEqual(['title']);
  });

  it('a promotion (different title, different dates) is two roles, not a conflict', () => {
    const first = mergeResume([], extractClaims(RESUME_A), opts('A'));
    const second = mergeResume(first.upserts, extractClaims(parsed({
      experience: [{ title: 'Software Engineer', company: 'Acme', dates: '2018 - 2019', description: '' }],
    })), opts('B'));
    expect(second.conflicts).toEqual([]);
    expect(second.added).toHaveLength(1);
  });

  it('one resume listing two stints at one company is not a conflict', () => {
    const r = mergeResume([], extractClaims(parsed({
      experience: [
        { title: 'Engineer', company: 'Acme', dates: '2015 - 2016', description: '' },
        { title: 'Engineer', company: 'Acme', dates: '2019 - 2021', description: '' },
      ],
    })), opts('A'));
    expect(r.conflicts).toEqual([]);
    expect(byKind(r.upserts, 'role')).toHaveLength(2);
  });

  it('missing dates on one side match rather than conflict', () => {
    const first = mergeResume([], extractClaims(RESUME_A), opts('A'));
    const second = mergeResume(first.upserts, extractClaims(parsed({
      experience: [{ title: 'Senior Software Engineer', company: 'Acme', dates: '', description: '' }],
    })), opts('B'));
    expect(second.conflicts).toEqual([]);
    expect(second.added).toEqual([]);
  });

  it('flags a dates conflict on a degree, and keeps two degrees at one school apart', () => {
    const first = mergeResume([], extractClaims(RESUME_A), opts('A'));
    const second = mergeResume(first.upserts, extractClaims(parsed({
      education: [
        { degree: 'BS Computer Science', school: 'State University', dates: '2011 - 2015', details: '' },
        { degree: 'MS Computer Science', school: 'State University', dates: '2016 - 2018', details: '' },
      ],
    })), opts('B'));
    expect(second.conflicts.map((c) => c.field)).toEqual(['dates']);
    expect(second.added).toHaveLength(2);
  });

  it('roles without an employer never conflict', () => {
    const first = mergeResume([], extractClaims(parsed({ experience: [{ title: 'Freelancer', company: '', dates: '2019 - 2020', description: '' }] })), opts('A'));
    const second = mergeResume(first.upserts, extractClaims(parsed({ experience: [{ title: 'Freelancer', company: '', dates: '2019 - 2021', description: '' }] })), opts('B'));
    expect(second.conflicts).toEqual([]);
  });
});
