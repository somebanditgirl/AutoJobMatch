import { describe, expect, it } from 'vitest';
import { fillService } from '../../src/background/fill/fillService';
import type { FieldDescriptor } from '../../src/core/fill/field';
import { defaultPreferences } from '../../src/core/preferences/schema';
import type { Claim, Resume } from '../../src/core/profile/claims';
import type { ProfileStore } from '../../src/storage/profileStore';

// Invented people and companies only (AGENTS §9).
const field = (id: string, label: string, kind: FieldDescriptor['kind'] = 'text'): FieldDescriptor => ({
  id,
  kind,
  label,
  required: true,
  options: [],
  maxLength: null,
  hints: { name: '', id: '', autocomplete: '', automationId: '', placeholder: '', accept: '' },
});

const contact = (patch: Partial<Resume['contact']>): Resume['contact'] => ({ name: '', email: '', phone: '', location: '', linkedin: '', website: '', ...patch });

function store(resumes: Partial<Resume>[], claims: Partial<Claim>[] = []): ProfileStore {
  // Only the two reads the fill plan makes.
  return { resumes: { list: () => Promise.resolve(resumes) }, claims: { list: () => Promise.resolve(claims) } } as unknown as ProfileStore;
}

const role = (company: string, status: Claim['status']): Partial<Claim> => ({
  id: company,
  status,
  data: { kind: 'role', company, title: 'Engineer', location: '', dates: { raw: '', start: '2020-01', end: 'present' } },
});

function service(opts: { resumes?: Partial<Resume>[]; claims?: Partial<Claim>[]; legacy?: unknown; qa?: unknown } = {}) {
  return fillService({
    profile: store(opts.resumes ?? [], opts.claims),
    preferences: () => Promise.resolve(defaultPreferences()),
    legacyProfile: () => Promise.resolve(opts.legacy ?? null),
    qa: () => Promise.resolve(opts.qa ?? []),
    now: () => Date.UTC(2026, 11, 20),
  });
}

const valueOf = (plan: Awaited<ReturnType<ReturnType<typeof service>['plan']>>, id: string) => {
  const r = plan.resolutions.find((x) => x.id === id);
  return r?.status === 'filled' ? r.value : null;
};

describe('fillService', () => {
  it('takes contact details from the default resume', async () => {
    const plan = await service({
      resumes: [
        { id: 'r1', isDefault: false, contact: contact({ name: 'Old Name', email: 'old@example.com' }) },
        { id: 'r2', isDefault: true, contact: contact({ name: 'Sam Example', email: 'sam@example.com', website: 'https://github.com/sam-example' }) },
      ],
    }).plan([field('n', 'Full name'), field('e', 'Email'), field('g', 'GitHub')]);
    expect(valueOf(plan, 'n')).toBe('Sam Example');
    expect(valueOf(plan, 'e')).toBe('sam@example.com');
    expect(valueOf(plan, 'g')).toBe('https://github.com/sam-example');
  });

  it('falls back to the legacy resume slot before any resume is in the profile', async () => {
    const plan = await service({ legacy: { name: 'Sam Example', phone: '+1 555 0100', github: 'https://github.com/sam' } }).plan([field('p', 'Phone'), field('g', 'GitHub')]);
    expect(valueOf(plan, 'p')).toBe('+1 555 0100');
    expect(valueOf(plan, 'g')).toBe('https://github.com/sam');
  });

  it('uses confirmed claims only', async () => {
    const plan = await service({ claims: [role('Acme', 'proposed'), role('Initech', 'inferred')] }).plan([field('c', 'Current company')]);
    expect(plan.resolutions[0]?.status).toBe('unresolved');
    const ok = await service({ claims: [role('Acme', 'confirmed')] }).plan([field('c', 'Current company')]);
    expect(valueOf(ok, 'c')).toBe('Acme');
  });

  it("uses the user's Q&A answers, ignoring malformed entries", async () => {
    const plan = await service({ qa: [{ question: 'How did you hear about us?', answer: 'Referral' }, { question: 'x' }, null, 'junk'] }).plan([field('h', 'How did you hear about us?')]);
    expect(plan.resolutions[0]).toMatchObject({ status: 'filled', value: 'Referral', source: 'qa' });
  });

  it('counts the plan and blocks unanswered sensitive questions', async () => {
    const plan = await service().plan([field('s', 'Will you require sponsorship?'), field('f', 'Resume', 'file'), field('x', 'Favourite colour')]);
    expect(plan.counts).toEqual({ filled: 0, needsUser: 2, unresolved: 1 });
    expect(plan.resolutions[0]).toMatchObject({ status: 'needs_user', reason: 'unanswered_sensitive', sensitive: true });
  });
});
