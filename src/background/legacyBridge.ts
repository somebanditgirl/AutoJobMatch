// Binds the typed background modules to the real chrome.* / indexedDB objects
// for the legacy background.js, which WXT bundles together with this file.
// Shrinks as background.js moves into src/.
import { admitMessage, contentProfile, rejectionError, type Admission, type SenderInfo } from './messaging/router';
import { credentialsStore } from './secrets/credentials';
import { secretsDb } from './secrets/secretsDb';
import {
  clearApiKeys,
  loadAiSettings,
  loadAiSettingsView,
  saveAiSettings,
  type AiPrefs,
  type AiSettings,
  type AiSettingsDeps,
  type AiSettingsInput,
  type AiSettingsView,
} from './settings/aiSettings';
import { dataDb } from '../storage/dataDb';
export { log, exportDebugLog, clearDebugLog } from './logging/log';
import { migrateLegacyLocalStorage, type MigrationReport } from '../storage/migrations/legacyLocalStorage';
import { userData, type UserData } from '../storage/userData';

export { contentProfile, rejectionError };

export function admit(raw: unknown, sender: SenderInfo): Admission {
  // getURL('') is "chrome-extension://<id>/"; the origin is that without the slash.
  const extensionOrigin = chrome.runtime.getURL('').replace(/\/$/, '');
  return admitMessage(raw, sender, chrome.runtime.id, extensionOrigin);
}

function aiDeps(defaults: AiPrefs): AiSettingsDeps {
  return { data: dataDb(), secrets: secretsDb(), credentials: credentialsStore(), legacy: chrome.storage.local, defaults };
}

/** Settings with the active provider's key, for the worker's own calls. */
export function getAiSettings(defaults: AiPrefs): Promise<AiSettings> {
  return loadAiSettings(aiDeps(defaults));
}

/** Settings with key hints only, for GET_SETTINGS (extension pages). */
export function getAiSettingsView(defaults: AiPrefs): Promise<AiSettingsView> {
  return loadAiSettingsView(aiDeps(defaults));
}

export function putAiSettings(defaults: AiPrefs, input: AiSettingsInput): Promise<void> {
  return saveAiSettings(aiDeps(defaults), input);
}

export function clearAiKeys(defaults: AiPrefs): Promise<void> {
  return clearApiKeys(aiDeps(defaults));
}

/** The saved key for one provider (LIST_MODELS without a typed key). */
export function getProviderKey(provider: string): Promise<string | undefined> {
  return credentialsStore().get(provider);
}

// ── User data (P1.3) ──────────────────────────────────────────────────────
// Everything the legacy code kept in chrome.storage.local now lives in the
// data database. The first access in each worker lifetime moves any legacy
// copy over (idempotent), so no read can see stale or missing data.

let userDataMigration: Promise<MigrationReport> | null = null;

export function ensureUserDataMigrated(): Promise<MigrationReport> {
  userDataMigration ??= migrateLegacyLocalStorage(dataDb(), chrome.storage.local).catch((err: unknown) => {
    userDataMigration = null; // retry on the next access
    throw err;
  });
  return userDataMigration;
}

/** The user-data accessors, after the legacy migration has run. */
export async function store(): Promise<UserData> {
  await ensureUserDataMigrated();
  return userData(dataDb());
}

// ── LLM router (P1.4) ─────────────────────────────────────────────────────
// background.js calls runLlm() for every model call; the router validates
// each reply against the task's schema (AGENTS §5.4).
export { TASKS, nullsToEmpty } from '../core/llm/tasks';
import { llm, usage } from './llm/llm';
import type { RunArgs } from './llm/router';
import type { Budget, UsageReport } from './llm/usage';
import { PRICES_AS_OF } from '../core/llm/pricing';
import { OLLAMA_HOST_PERMISSIONS, ollamaError } from '../core/llm/ollama';
import type { z } from 'zod';

export async function runLlm<S extends z.ZodType>(args: RunArgs<S>) {
  if (args.config.apiStyle !== 'ollama') return llm.run(args);
  // Local models: the localhost permission is optional and asked for in AI Settings.
  if (!(await chrome.permissions.contains({ origins: [...OLLAMA_HOST_PERMISSIONS] }))) {
    throw new Error('AutoJobMatch needs your permission to reach Ollama on this computer. Open AI Settings and click Save Settings or Test Connection to allow it.');
  }
  try {
    return await llm.run(args);
  } catch (err) {
    throw ollamaError(err, args.settings.model || args.config.defaultModel || '', chrome.runtime.getURL('').replace(/\/$/, ''));
  }
}

/** Today's AI usage and the budget, for AI Settings (extension pages). */
export async function getLlmUsage(): Promise<UsageReport & { pricesAsOf: string }> {
  return { ...(await usage.report()), pricesAsOf: PRICES_AS_OF };
}

export function saveLlmBudget(budget: Budget): Promise<void> {
  return usage.setBudget(budget);
}

// ── Master Profile (P2.2) ─────────────────────────────────────────────────
// Resumes, claims and conflicts, behind extension-page-only PROFILE_*
// messages. background.js supplies the parse (its askAI); the legacy slots
// are read after the P1.3 migration, so the import sees them in IndexedDB.
import { profileService, type ProfileService } from './profile/profileService';
import { profileStore } from '../storage/profileStore';
import type { ParsedResume } from '../core/profile/extract';
import { log } from './logging/log';

export function createProfileService(parse: (text: string) => Promise<ParsedResume>): ProfileService {
  return profileService({
    db: dataDb(),
    store: profileStore(dataDb()),
    legacy: {
      slots: async () => (await store()).slots.get(),
      files: async () => (await (await store()).rawResume.all()).files,
    },
    parse,
    now: () => Date.now(),
    newId: () => crypto.randomUUID(),
    log,
  });
}

// ── Preferences and onboarding (P2.3, P2.4) ───────────────────────────────
import { preferencesService, type PreferencesService } from './preferences/preferencesService';

export function createPreferencesService(): PreferencesService {
  return preferencesService({ db: dataDb(), profile: profileStore(dataDb()), now: () => Date.now() });
}

// ── Profile coach (P2.5, P2.6) ────────────────────────────────────────────
// Interview questions and inferred skills. background.js supplies the model
// calls (its askAI) and whether a provider key is set.
import { coachService, type CoachAi, type CoachService } from './profile/coachService';
import { questionStore } from '../storage/questionStore';

export function createCoachService(ai: CoachAi): CoachService {
  const prefs = createPreferencesService();
  return coachService({
    db: dataDb(),
    profile: profileStore(dataDb()),
    questions: questionStore(dataDb()),
    preferences: () => prefs.getPreferences(),
    onboarded: async () => (await prefs.onboarding.get()).finishedAt !== null,
    ai,
    now: () => Date.now(),
    newId: () => crypto.randomUUID(),
    log,
  });
}

// ── Discovery (P3.1–P3.3) ─────────────────────────────────────────────────
// Job boards and the jobs found on them. Fetches go to the posting-API hosts
// only, without cookies; the optional host permission is checked per run.
// Scoring (P3.4): background.js supplies the extract_job call (its askAI).
import { discoveryService, type DiscoveryService } from './discovery/discoveryService';
import { scoringService, type ScoringAi, type ScoringService } from './discovery/scoringService';
import { jobStore } from '../storage/jobStore';

export { DISCOVERY_PERIOD_MINUTES } from './discovery/discoveryService';
export { CRITERION_LABELS as SCORE_LABELS } from '../core/scoring/rubric';

export function createJobServices(ai: ScoringAi): { discovery: DiscoveryService; scoring: ScoringService } {
  const prefs = createPreferencesService();
  const store = jobStore(dataDb());
  const scoring = scoringService({
    db: dataDb(),
    store,
    preferences: () => prefs.getPreferences(),
    claims: () => profileStore(dataDb()).claims.list(),
    ai,
    now: () => Date.now(),
    log,
  });
  const discovery = discoveryService({
    db: dataDb(),
    store,
    scoring,
    fetch: (url, init) => fetch(url, init),
    hasPermission: (origin) => chrome.permissions.contains({ origins: [origin] }),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log,
  });
  return { discovery, scoring };
}

// ── Fill plan (P4.2) ──────────────────────────────────────────────────────
// Form values from the user's own data. background.js supplies the legacy
// active slot (contact fallback) and the Q&A bank.
import { fillService, type FillService } from './fill/fillService';

export function createFillService(legacy: { legacyProfile: () => Promise<unknown>; qa: () => Promise<unknown> }): FillService {
  const prefs = createPreferencesService();
  return fillService({ profile: profileStore(dataDb()), preferences: () => prefs.getPreferences(), legacyProfile: legacy.legacyProfile, qa: legacy.qa, now: () => Date.now() });
}


// ── Tailoring and screening answers (P5.1, P5.2) ──────────────────────────
// Built only from confirmed claims; every generated line is verified.
// background.js supplies the model calls (its askAI) and whether a key is set.
import { tailorService, type TailorAi, type TailorService } from './tailor/tailorService';
import { answerService, type AnswerAi, type AnswerService } from './tailor/answerService';
import { artifactStore } from '../storage/artifactStore';
import { COACH_RECORDS, COACH_SETTINGS_KEY } from './profile/coachService';
import { kvRecord } from '../storage/repos/kv';
import { KV_STORE } from '../storage/dataDb';
import { DEFAULT_PROMISCUITY } from '../core/profile/inference';
import type { Contact } from '../core/profile/claims';

import { fileService, type FileDeps, type FileService } from './tailor/fileService';
import { reviewService, type ReviewService } from './tailor/reviewService';
import { applicationStore } from '../storage/applicationStore';

export { TailorError } from './tailor/tailorService';
export { ReviewError, reviewHash } from './tailor/reviewService';
export { openAndFill } from './injection/openAndFill';

async function defaultContact(): Promise<Contact> {
  const resumes = await profileStore(dataDb()).resumes.list();
  const main = resumes.find((r) => r.isDefault) ?? resumes[0];
  return main?.contact ?? { name: '', email: '', phone: '', location: '', linkedin: '', website: '' };
}

export interface TailorServices {
  tailor: TailorService;
  answers: AnswerService;
  review: ReviewService;
  files: FileService;
}

export function createTailorServices(ai: TailorAi & AnswerAi, fileDeps: FileDeps): TailorServices {
  const profile = profileStore(dataDb());
  const jobs = jobStore(dataDb());
  const artifacts = artifactStore(dataDb());
  const coachSettings = kvRecord(dataDb(), KV_STORE, COACH_SETTINGS_KEY, COACH_RECORDS.settings);
  const tailor = tailorService({
    job: (id) => jobs.jobs.get(id),
    extraction: async (id) => (await jobs.extractions.get(id))?.extraction ?? null,
    claims: () => profile.claims.list(),
    contact: defaultContact,
    promiscuity: async () => (await coachSettings.get())?.promiscuity ?? DEFAULT_PROMISCUITY,
    artifacts,
    ai,
    now: () => Date.now(),
    log,
  });
  const answers = answerService({ claims: () => profile.claims.list(), contact: defaultContact, ai, now: () => Date.now() });
  const review = reviewService({
    job: (id) => jobs.jobs.get(id),
    // Every stored job; the list is pruned to postings still open (P3.3).
    jobs: () => jobs.jobs.recent(Number.MAX_SAFE_INTEGER),
    claims: () => profile.claims.list(),
    latestResume: (id) => artifacts.latestResume(id),
    latestLetter: (id) => artifacts.latestLetter(id),
    artifactIndex: () => artifacts.index(),
    applications: applicationStore(dataDb()),
    approveInferred: (ids, now) => profile.claims.approveInferred(ids, now),
    now: () => Date.now(),
  });
  return { tailor, answers, review, files: fileService(fileDeps) };
}
