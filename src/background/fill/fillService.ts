// The fill plan (P4.2), worker side. The content script sends the fields it
// found (FILL_PLAN); this returns a value for each one it can answer from
// the user's own data, and nothing else (Hard Rule 7: content scripts get
// only the values for the form they're filling).
//
// Values come from the default resume's contact details, confirmed claims,
// Preferences → Sensitive answers and the user's Q&A answers
// (core/fill/resolve.ts). No model is called here.
import { planProbes, type Probe } from '../../core/fill/blockers';
import type { FieldDescriptor } from '../../core/fill/field';
import { resolveFields, type FillContact, type Resolution } from '../../core/fill/resolve';
import type { Preferences } from '../../core/preferences/schema';
import type { ProfileStore } from '../../storage/profileStore';

export interface FillDeps {
  profile: ProfileStore;
  preferences: () => Promise<Preferences>;
  /** The legacy active resume slot (contact fallback before any resume is in the profile). */
  legacyProfile: () => Promise<unknown>;
  /** The user's Q&A bank. */
  qa: () => Promise<unknown>;
  now: () => number;
}

export interface FillPlan {
  resolutions: Resolution[];
  counts: { filled: number; needsUser: number; unresolved: number };
  /** Required questions only the user can answer (P4.5). */
  probes: Probe[];
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function rec(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
}

export function fillService(deps: FillDeps) {
  async function contact(): Promise<FillContact> {
    const legacy = rec(await deps.legacyProfile());
    const resumes = await deps.profile.resumes.list();
    const main = resumes.find((r) => r.isDefault) ?? resumes[0];
    const c = main?.contact;
    const website = c?.website || str(legacy.website);
    const github = str(legacy.github) || (/github\.com/i.test(website) ? website : '');
    return {
      name: c?.name || str(legacy.name),
      email: c?.email || str(legacy.email),
      phone: c?.phone || str(legacy.phone),
      location: c?.location || str(legacy.location),
      linkedin: c?.linkedin || str(legacy.linkedin),
      website,
      github,
    };
  }

  async function qa(): Promise<{ question: string; answer: string }[]> {
    const list = await deps.qa();
    if (!Array.isArray(list)) return [];
    // Accepted answers only: an unaccepted suggestion is never used (Hard Rule 2).
    return list.map(rec).map((x) => ({ question: str(x.question), answer: str(x.answer) })).filter((x) => x.question && x.answer);
  }

  return {
    plan: async (fields: readonly FieldDescriptor[]): Promise<FillPlan> => {
      const [prefs, claims, c, answers] = await Promise.all([deps.preferences(), deps.profile.claims.list(), contact(), qa()]);
      const resolutions = resolveFields(fields, { contact: c, claims, sensitive: prefs.sensitive, salary: prefs.salary, qa: answers, now: deps.now() });
      const counts = { filled: 0, needsUser: 0, unresolved: 0 };
      for (const r of resolutions) {
        if (r.status === 'filled') counts.filled++;
        else if (r.status === 'needs_user') counts.needsUser++;
        else counts.unresolved++;
      }
      return { resolutions, counts, probes: planProbes(fields, resolutions) };
    },
  };
}

export type FillService = ReturnType<typeof fillService>;
