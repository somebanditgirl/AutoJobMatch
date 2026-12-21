// Job-search preferences and sensitive answers (PROJECT_PLAN §3.3, §4.1
// steps 4–5; P2.3).
//
// Sensitive answers (Hard Rule 3): work authorization, sponsorship,
// relocation, criminal history and EEO are only ever what the user chose
// here. They are never inferred or generated, never sent to an LLM, and
// never put in notifications, emails or logs. Values are canonical: the fill
// engine (P4) maps them to each form's own wording.
// - EEO answers default to "decline" (decline to self-identify).
// - The others default to null: unanswered. A form that asks one of them
//   while it's unanswered blocks the job (§6.3); it is never guessed.
import { z } from 'zod';

const item = z.string().trim().min(1).max(200);
const items = (max: number) => z.array(item).max(max).default([]);

export const SENIORITY = ['intern', 'junior', 'mid', 'senior', 'staff', 'principal', 'manager', 'director', 'executive'] as const;
export const BENEFITS = ['health', 'retirement_match', 'equity', 'pto', 'parental_leave', 'remote_stipend', 'visa_sponsorship'] as const;
export type Benefit = (typeof BENEFITS)[number];
export const BENEFIT_LEVELS = ['must', 'nice', 'none'] as const;

export const GENDER = ['decline', 'male', 'female', 'non_binary'] as const;
export const HISPANIC_LATINO = ['decline', 'yes', 'no'] as const;
export const RACE = ['decline', 'american_indian_alaska_native', 'asian', 'black', 'native_hawaiian_pacific_islander', 'white', 'two_or_more'] as const;
export const VETERAN = ['decline', 'not_veteran', 'protected_veteran'] as const;
export const DISABILITY = ['decline', 'yes', 'no'] as const;
export const YES_NO = ['yes', 'no'] as const;
export const RELOCATION = ['yes', 'no', 'depends'] as const;

const money = z.number().int().min(0).max(100_000_000).nullable().default(null);

export const sensitiveSchema = z.object({
  /** Countries the user may work in without a new visa, each answered yes or no. */
  workAuthorization: z.array(z.object({ country: item, authorized: z.enum(YES_NO) })).max(20).default([]),
  /** Needs employer sponsorship now or in the future. */
  sponsorship: z.enum(YES_NO).nullable().default(null),
  relocation: z.enum(RELOCATION).nullable().default(null),
  /** "Have you been convicted of…" style questions. */
  criminalHistory: z.enum(YES_NO).nullable().default(null),
  eeo: z
    .object({
      gender: z.enum(GENDER).default('decline'),
      hispanicLatino: z.enum(HISPANIC_LATINO).default('decline'),
      race: z.enum(RACE).default('decline'),
      veteran: z.enum(VETERAN).default('decline'),
      disability: z.enum(DISABILITY).default('decline'),
    })
    .default({ gender: 'decline', hispanicLatino: 'decline', race: 'decline', veteran: 'decline', disability: 'decline' }),
});
export type SensitiveAnswers = z.infer<typeof sensitiveSchema>;

export const preferencesSchema = z
  .object({
    titles: items(30),
    seniority: z.array(z.enum(SENIORITY)).max(SENIORITY.length).default([]),
    locations: items(30),
    remote: z.object({ remote: z.boolean(), hybrid: z.boolean(), onsite: z.boolean() }).default({ remote: true, hybrid: true, onsite: true }),
    salary: z
      .object({
        currency: z.string().regex(/^[A-Z]{3}$/).default('USD'),
        period: z.enum(['year', 'hour']).default('year'),
        /** Jobs that state a maximum below this are filtered out (P3.4). */
        floor: money,
        target: money,
      })
      .refine((s) => s.floor === null || s.target === null || s.target >= s.floor, { error: 'The target salary must be at least the floor', path: ['target'] })
      .default({ currency: 'USD', period: 'year', floor: null, target: null }),
    benefits: z.partialRecord(z.enum(BENEFITS), z.enum(BENEFIT_LEVELS)).default({}),
    companiesPreferred: items(200),
    companiesExcluded: items(500),
    industriesPreferred: items(50),
    industriesExcluded: items(50),
    dealbreakers: items(50),
    /**
     * Jobs scoring at least this are shortlisted (P3.4). Added as a defaulted
     * field: stored preferences read unchanged, so the record stays at v1.
     */
    shortlistAt: z.number().int().min(0).max(100).default(60),
    sensitive: sensitiveSchema.default(sensitiveSchema.parse({})),
    updatedAt: z.number().default(0),
  });
export type Preferences = z.infer<typeof preferencesSchema>;

export function defaultPreferences(): Preferences {
  return preferencesSchema.parse({});
}

/** The sensitive questions still unanswered (null). EEO is never "unanswered": it defaults to decline. */
export function unansweredSensitive(s: SensitiveAnswers): ('workAuthorization' | 'sponsorship' | 'relocation' | 'criminalHistory')[] {
  const out: ('workAuthorization' | 'sponsorship' | 'relocation' | 'criminalHistory')[] = [];
  if (s.workAuthorization.length === 0) out.push('workAuthorization');
  if (s.sponsorship === null) out.push('sponsorship');
  if (s.relocation === null) out.push('relocation');
  if (s.criminalHistory === null) out.push('criminalHistory');
  return out;
}

// ── Onboarding (P2.4) ─────────────────────────────────────────────────────

/**
 * Wizard steps (§4.1). Sources and caps (§4.1 steps 6–7) join when their
 * features ship (P3, P7); the budget step covers the LLM budget that exists.
 */
export const ONBOARDING_STEPS = ['resumes', 'facts', 'preferences', 'sensitive', 'budget'] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export const onboardingSchema = z.object({
  /** The step to resume at. */
  current: z.enum(ONBOARDING_STEPS),
  completed: z.array(z.enum(ONBOARDING_STEPS)).max(ONBOARDING_STEPS.length),
  startedAt: z.number(),
  finishedAt: z.number().nullable(),
});
export type Onboarding = z.infer<typeof onboardingSchema>;

export function newOnboarding(now: number): Onboarding {
  return { current: 'resumes', completed: [], startedAt: now, finishedAt: null };
}

/** Marks `step` done and moves to the next one; finishing the last one finishes onboarding. */
export function completeStep(o: Onboarding, step: OnboardingStep, now: number): Onboarding {
  const completed = o.completed.includes(step) ? o.completed : [...o.completed, step];
  const i = ONBOARDING_STEPS.indexOf(step);
  const next = ONBOARDING_STEPS[i + 1];
  const done = ONBOARDING_STEPS.every((s) => completed.includes(s));
  return { ...o, completed, current: next ?? step, finishedAt: done ? (o.finishedAt ?? now) : o.finishedAt };
}

/** Moves to `step` without completing anything (Back, or jumping to a step). */
export function goToStep(o: Onboarding, step: OnboardingStep): Onboarding {
  return { ...o, current: step };
}
