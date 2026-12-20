// Preferences, sensitive answers and onboarding progress (P2.3, P2.4). One
// versioned record each in the data database's key-value store. All
// PREFERENCES_* and ONBOARDING_* messages are extension-page-only: they carry
// sensitive answers (Hard Rule 3) and never reach a content script.
import {
  completeStep,
  defaultPreferences,
  goToStep,
  newOnboarding,
  onboardingSchema,
  preferencesSchema,
  type Onboarding,
  type OnboardingStep,
  type Preferences,
} from '../../core/preferences/schema';
import { suggestTitles } from '../../core/preferences/suggest';
import type { Database } from '../../storage/db';
import { KV_STORE } from '../../storage/dataDb';
import type { ProfileStore } from '../../storage/profileStore';
import { defineRecord } from '../../storage/record';
import { kvRecord } from '../../storage/repos/kv';

export const PREFERENCES_KEY = 'preferences';
export const ONBOARDING_KEY = 'onboarding';

export const PREFERENCE_RECORDS = {
  preferences: defineRecord({ name: 'preferences', version: 1, schema: preferencesSchema }),
  onboarding: defineRecord({ name: 'onboarding', version: 1, schema: onboardingSchema }),
} as const;

export interface PreferencesView {
  preferences: Preferences;
  /** Titles of confirmed roles not already in preferences.titles. */
  titleSuggestions: string[];
}

export function preferencesService(deps: { db: Database; profile: ProfileStore; now: () => number }) {
  const prefs = kvRecord(deps.db, KV_STORE, PREFERENCES_KEY, PREFERENCE_RECORDS.preferences);
  const onboarding = kvRecord(deps.db, KV_STORE, ONBOARDING_KEY, PREFERENCE_RECORDS.onboarding);

  const getPreferences = async (): Promise<Preferences> => (await prefs.get()) ?? defaultPreferences();

  return {
    getPreferences,
    get: async (): Promise<PreferencesView> => {
      const p = await getPreferences();
      return { preferences: p, titleSuggestions: suggestTitles(await deps.profile.claims.byStatus('confirmed'), p.titles) };
    },
    /** Replaces the preferences. The input was validated by the message schema. */
    save: async (input: Preferences): Promise<Preferences> => {
      const next = { ...input, updatedAt: deps.now() };
      await prefs.set(next);
      return next;
    },
    onboarding: {
      get: async (): Promise<Onboarding> => (await onboarding.get()) ?? newOnboarding(deps.now()),
      complete: async (step: OnboardingStep): Promise<Onboarding> =>
        (await onboarding.update((cur) => completeStep(cur ?? newOnboarding(deps.now()), step, deps.now()))) ?? newOnboarding(deps.now()),
      goTo: async (step: OnboardingStep): Promise<Onboarding> =>
        (await onboarding.update((cur) => goToStep(cur ?? newOnboarding(deps.now()), step))) ?? newOnboarding(deps.now()),
    },
  };
}

export type PreferencesService = ReturnType<typeof preferencesService>;
