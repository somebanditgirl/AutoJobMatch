/**
 * @file background.js
 * @description Service worker for the AutoJobMatch Chrome extension.
 *
 * ROLE IN EXTENSION ARCHITECTURE
 * --------------------------------
 * This file is the central nervous system of the extension. It runs as a
 * Manifest V3 service worker — a persistent-free background context that is
 * spun up on demand and torn down when idle. Because it has no DOM access and
 * no direct connection to any tab, ALL communication with popup pages, the
 * profile page, and content scripts flows through the Chrome runtime messaging
 * API. This file owns the single `onMessage` listener that receives every
 * inter-component message and dispatches it to the correct handler.
 *
 * KEY RESPONSIBILITIES
 * ---------------------
 * 1. Settings / storage helpers  — thin wrappers around the IndexedDB stores (src/storage)
 *    that provide typed defaults so callers never receive undefined.
 *
 * 2. AI operation handlers       — each handler loads the user's settings and
 *    profile from storage, builds the appropriate prompt via aiService.js, fires
 *    the AI call through the LLM router (runLlm), and returns a structured result. Handlers are
 *    intentionally kept thin: prompt construction lives in aiService.js and
 *    rule-based logic lives in src/.
 *
 * 3. Saved-jobs & applied-jobs CRUD — persist job records to IndexedDB
 *    with deduplication, capping, and timestamping.
 *
 * 4. Message router (handleMessage) — a single async switch that maps every
 *    message.type string to a handler function and wraps the result in a
 *    uniform `{ success, data }` / `{ success, error }` envelope.
 *
 * 5. Tab forwarding               — relays certain popup-originated messages
 *    (e.g. TOGGLE_PANEL, TRIGGER_AUTOFILL) straight through to the active tab's
 *    content script, since the popup cannot address content scripts directly.
 *
 * 6. Install / startup            — moves legacy chrome.storage.local data into
 *    IndexedDB early (P1.3); accessors supply defaults, so nothing is seeded.
 *
 * DEPENDENCIES
 * ------------
 * - ./aiService.js            : prompt builders, provider list, defaults
 * - src/background/llm/       : the LLM router (schemas, retries, timeouts)
 * - src/background/fill/       : the fill plan (rule-based values for form fields)
 */

// ─── Imports ────────────────────────────────────────────────────────────────

import JSZip from './libs/jszip.esm.js';
import { jsPDF } from './libs/jspdf.es.min.js';
import {
  PROVIDERS,        // Array of supported provider descriptors (id, name, models, …)
  buildJobAnalysisPrompt,   // Builds the prompt that scores/analyses a JD against the user's profile
  buildCoverLetterPrompt,   // Builds the prompt that writes a tailored cover letter
  buildBulletRewritePrompt, // Builds the prompt that rewrites resume bullets to target a specific JD
  buildSingleBulletRewritePrompt, // Builds the prompt to regenerate a single bullet
  buildCustomBulletPrompt, // Builds the prompt to create a new bullet from a description
  buildTestPrompt,          // Builds a minimal "ping" prompt used to validate AI connectivity
  DEFAULT_MODEL,        // Fallback model identifier when the user has not configured one
  DEFAULT_TEMPERATURE,  // Fallback temperature value (typically 0 or 0.7)
  DEFAULT_PROVIDER,     // Fallback provider id (e.g. 'openai')
  listProviderModels,   // Fetches the live model list for a given provider
} from './aiService.js';


// URL normalizer for cache/dedupe keys (I2). Same logic as lib/urlKey.js;
// see tests/unit/urlKey-parity.test.js — change both copies together.
import { normalizeUrlForCache } from './lib/urlKey.mjs';

// DOCX paragraph helpers extracted to lib/docxBullets.mjs for testability.
// The duplicate-bullet bug (I7) is fixed inside replaceBulletsInDocXml.
import {
  extractParagraphText,
  normalizeForMatch,
  replaceBulletsInDocXml,
  replaceParagraphText,
} from './lib/docxBullets.mjs';

// Cover-letter file generation — pure builders + filename sanitizer.
import { buildCoverLetterFilename } from './lib/coverLetterFilename.mjs';
import { buildCoverLetterDocxParts } from './lib/coverLetterDocx.mjs';
import { populateCoverLetterPdf } from './lib/coverLetterPdf.mjs';
import { normalizeAnthropicModel } from './src/core/llm/anthropicModels';
import { normalizeGeminiModel } from './src/core/llm/geminiModels';
import { suggestQaAnswers } from './src/core/qa/suggest';
import { learnFromForm, QA_LEARN_KEY } from './src/background/qa/learnService';
import { buildResumeParsePrompt } from './src/core/llm/prompts/parseResume';
import { chromeImportDeps, importLinkedInProfile } from './src/background/linkedin/importProfile';
import {
  deleteLinkedIn,
  loadLinkedIn,
  saveLinkedIn,
  setLinkedInUseAsSource,
} from './src/background/linkedin/linkedinStore';

// Pure helpers for the H1B lookup cache (TTL check + LRU eviction). The
// chrome.storage.local I/O lives below; these stay testable in isolation.
import {
  h1bCacheKey,
  isExpired,
  evictOldest,
  H1B_CACHE_TTL_MS,
  H1B_CACHE_MAX,
} from './lib/h1bCache.mjs';

// Typed modules from src/: message admission control (P0.3) and the split
// AI settings / service-worker-only credentials stores (P1.2) that keep API
// keys out of chrome.storage.local and out of message payloads.
import {
  admit,
  clearAiKeys,
  contentProfile,
  getAiSettings,
  getAiSettingsView,
  getProviderKey,
  putAiSettings,
  rejectionError,
  store,
  createCoachService,
  createJobServices,
  SCORE_LABELS,
  DISCOVERY_PERIOD_MINUTES,
  createPreferencesService,
  createProfileService,
  ensureUserDataMigrated,
  log,
  exportDebugLog,
  clearDebugLog,
  runLlm,
  getLlmUsage,
  saveLlmBudget,
  TASKS,
  nullsToEmpty,
  createFillService,
  createTailorServices,
  TailorError,
  ReviewError,
  openAndFill,
} from './src/background/legacyBridge';


// ─── Settings helpers ────────────────────────────────────────────────────────
//
// These functions are thin read-only wrappers around the IndexedDB user data (P1.3).
// They always return a safe default so callers never have to guard against
// undefined / missing keys.  Write paths go directly through the message router
// (SAVE_PROFILE, SAVE_SETTINGS, etc.) to keep mutations explicit.

/**
 * Retrieves the user's AI provider settings from local storage.
 *
 * Returns a fully-populated settings object even when nothing has been saved
 * yet, using the defaults exported by aiService.js.  This prevents downstream
 * AI handlers from having to handle partial objects.
 *
 * @async
 * @returns {Promise<{provider: string, apiKey: string, model: string, temperature: number}>}
 *   The active provider's settings and key, or defaults if none are saved.
 *   Only this worker sees the key; pages get getSettingsView().
 */
async function getSettings() {
  return withCurrentModel(await getAiSettings(AI_DEFAULTS));
}

/** Settings for extension pages: key hints, never keys (Hard Rule 7). */
async function getSettingsView() {
  return withCurrentModel(await getAiSettingsView(AI_DEFAULTS));
}

const AI_DEFAULTS = { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL, temperature: DEFAULT_TEMPERATURE };

/** True when the provider can be called: it has a key, or needs none (Ollama). */
function hasAICredentials(settings) {
  return !!settings.apiKey || !!PROVIDERS[settings.provider]?.noKey;
}

/**
 * Runs one LLM task with the saved provider, model and key, and returns the
 * schema-validated data. Pass `settings` when the caller has loaded them.
 * The router meters the call against the daily budget; `job` attributes its
 * cost to a job page.
 *
 * @param {Object} task - From TASKS (or dropdownTask()).
 * @param {Array<{role: string, content: string}>} messages
 * @param {Object} [settings]
 * @param {string} [job] - From jobKeyOf(sender).
 * @returns {Promise<Object>}
 */
async function askAI(task, messages, settings, job) {
  const s = settings || await getSettings();
  if (!hasAICredentials(s)) throw new Error('No API key configured. Go to Profile → AI Settings.');
  const config = PROVIDERS[s.provider];
  if (!config) throw new Error(`Unknown provider: ${s.provider}`);
  const result = await runLlm({ task, messages, settings: s, config, job });
  return result.data;
}

/** askAI, keeping the provider, model, prompt version and cost (artifacts record them, AGENTS §5.4). */
async function askAIFull(task, messages, job) {
  const s = await getSettings();
  if (!hasAICredentials(s)) throw new Error('No API key configured. Go to Profile → AI Settings.');
  const config = PROVIDERS[s.provider];
  if (!config) throw new Error(`Unknown provider: ${s.provider}`);
  return runLlm({ task, messages, settings: s, config, job });
}

// A saved model the API has retired would 404 on every call. Swap in the
// current default at read time; the next Save in Settings persists it.
function withCurrentModel(settings) {
  if (settings.provider === 'anthropic') return { ...settings, model: normalizeAnthropicModel(settings.model) };
  if (settings.provider === 'gemini') return { ...settings, model: normalizeGeminiModel(settings.model) };
  return settings;
}

/**
 * Retrieves the user's parsed resume profile from local storage.
 *
 * The profile is a structured object produced by handleParseResume() and stored
 * under the 'profile' key.  Returns null when no resume has been uploaded yet,
 * which lets callers throw a user-friendly error instead of crashing.
 *
 * @async
 * @returns {Promise<Object|null>} The stored profile object, or null if absent.
 */
/**
 * The storage key for the page a content script is running in: its normalized
 * URL, taken from the sender, never from the message, so a page can only reach
 * its own cached analysis and notes.
 */
function pageKey(sender) {
  const key = sender && sender.tab && typeof sender.url === 'string' ? normalizeUrlForCache(sender.url) : '';
  if (!key) throw new Error('This action is only available on a job page.');
  return key;
}

/** The job page a content-script message came from, for per-job AI cost; undefined elsewhere. */
function jobKeyOf(sender) {
  return sender && sender.tab && typeof sender.url === 'string' ? normalizeUrlForCache(sender.url) || undefined : undefined;
}

async function getProfile() {
  return (await store()).slots.activeProfile();
}

/**
 * Retrieves the user's custom Q&A list from local storage.
 *
 * The Q&A list is an array of { question, answer } pairs that the user has
 * manually added to improve autofill accuracy for fields the AI would otherwise
 * have to guess from the resume alone.
 *
 * @async
 * @returns {Promise<Array<{question: string, answer: string}>>}
 *   The stored qaList array, or an empty array if none exists.
 */
async function getQAList() {
  return (await store()).qaList.get();
}

/**
 * Retrieves the list of jobs the user has bookmarked / saved for later.
 *
 * Saved jobs are capped at 100 entries (enforced in handleSaveJob).  Each entry
 * contains metadata such as title, company, score, and the full analysis object
 * returned by handleAnalyzeJob.
 *
 * @async
 * @returns {Promise<Array<Object>>} The stored savedJobs array, or [] if absent.
 */
async function getSavedJobs() {
  return (await store()).savedJobs.get();
}


// ─── AI operation handlers ───────────────────────────────────────────────────
//
// Each handler follows the same pattern:
//   1. Load settings (and optionally profile / qaList) from storage.
//   2. Guard: throw a user-readable error if a prerequisite is missing.
//   3. Build the prompt via the appropriate helper from aiService.js.
//   4. Run the task through the LLM router (askAI), which validates the reply
//      against the task's Zod schema.
//   5. Return plain data to the message router.
//
// Handlers are async and never call sendResponse themselves — the router wraps
// their return values in the standard { success, data } envelope.

/**
 * Fires a minimal "hello" request to the configured AI provider to confirm that
 * the API key is valid and the network is reachable.
 *
 * Uses temperature 0 and a small token budget because the response content is
 * not displayed to the user — only success / failure matters.
 *
 * @async
 * @throws {Error} If no API key is configured in settings.
 * @returns {Promise<Object>} Parsed JSON response from the AI (typically { ok: true }).
 */
async function handleTestConnection() {
  const settings = await getSettings();
  // An empty API key would result in a 401 from the provider; surface this
  // immediately with a clear message rather than letting the HTTP call fail.
  if (!hasAICredentials(settings)) throw new Error('No API key configured');

  await askAI(TASKS.testConnection, buildTestPrompt(), settings);
  return { status: 'ok', message: 'Connection successful' };
}

/**
 * Parses raw resume text into a structured profile object using the AI.
 *
 * The resulting profile is used by virtually every other AI handler (job
 * analysis, autofill, cover letter, bullet rewrite) so it must be comprehensive.
 * A higher maxTokens ceiling (4096) is used to avoid truncating profiles for
 * candidates with extensive work histories.
 *
 * @async
 * @param {string} rawText - Plain-text content extracted from the uploaded resume file.
 * @throws {Error} If no API key is configured.
 * @returns {Promise<Object>} Structured profile (name, contact, experience[], skills[], etc.).
 */
async function handleParseResume(rawText) {
  const settings = await getSettings();
  if (!hasAICredentials(settings)) throw new Error('No API key configured. Go to Profile → AI Settings.');

  const profile = await askAI(TASKS.parseResume, buildResumeParsePrompt(rawText), settings);
  // Missing fields may come back as null; the profile editor expects strings.
  return nullsToEmpty(profile);
}

/**
 * The Master Profile (P2.2). Parses go through the same schema-validated,
 * budget-metered AI call as PARSE_RESUME.
 */
const profileService = createProfileService(async (text) => {
  const settings = await getSettings();
  if (!hasAICredentials(settings)) throw new Error('No API key configured. Go to Profile → AI Settings.');
  return askAI(TASKS.parseResume, buildResumeParsePrompt(text), settings);
});

/** Preferences, sensitive answers and onboarding progress (P2.3, P2.4). */
const preferences = createPreferencesService();

/**
 * The profile coach (P2.5, P2.6): interview questions and inferred skills.
 * Its model calls go through the same schema-validated, budget-metered askAI.
 */
const coach = createCoachService({
  available: async () => hasAICredentials(await getSettings()),
  inferSkills: (messages) => askAI(TASKS.inferSkills, messages),
  deepen: (messages) => askAI(TASKS.deepenQuestions, messages),
});

/**
 * Job boards, background discovery and manual capture (P3.1–P3.3), and the
 * filters and scores (P3.4). The model only reads postings (extract_job).
 */
const { discovery, scoring } = createJobServices({
  available: async () => hasAICredentials(await getSettings()),
  extract: (messages, jobId) => askAI(TASKS.extractJob, messages, undefined, jobId),
});

/** The fill plan (P4.2): form values from the user's own data, no model. */
const fill = createFillService({ legacyProfile: () => getProfile(), qa: () => getQAList() });

/** Tailored resumes and AutoFill's open questions (P5.1, P5.2): confirmed claims only, verified. */
// Cover letters and files (P5.3); Review and Mark applied (P5.5).
const { tailor, answers, review, files } = createTailorServices({
  available: async () => hasAICredentials(await getSettings()),
  tailor: async (messages, jobId) => {
    const r = await askAIFull(TASKS.tailorResume, messages, jobId);
    return { data: r.data, promptVersion: r.promptVersion, provider: r.provider, model: r.model, usd: r.usd };
  },
  letter: async (messages, jobId) => {
    const r = await askAIFull(TASKS.tailorCoverLetter, messages, jobId);
    return { data: r.data, promptVersion: r.promptVersion, provider: r.provider, model: r.model, usd: r.usd };
  },
  answer: (messages, job) => askAI(TASKS.screeningAnswers, messages, undefined, job),
}, {
  zip: async (parts) => {
    const zip = new JSZip();
    for (const [path, xml] of Object.entries(parts)) zip.file(path, xml);
    return zip.generateAsync({ type: 'uint8array' });
  },
  readDocx: async (bytes) => {
    const file = (await JSZip.loadAsync(bytes)).file('word/document.xml');
    return file ? file.async('string') : null;
  },
  // Uncompressed, so the ATS check can read the text back.
  newPdf: () => new jsPDF({ unit: 'pt', format: 'letter', compress: false }),
  letterDocxParts: (input) => buildCoverLetterDocxParts(input),
  populateLetterPdf: (doc, input) => populateCoverLetterPdf(doc, input),
});

/** REVIEW_LIST: jobs with a tailored resume or an application, newest first. */
function handleReviewList() {
  return review.list();
}

/** Runs a tailoring step, turning its plain-words errors into { ok: false, error }. */
async function tailorStep(fn) {
  try {
    return { ok: true, ...(await fn()) };
  } catch (err) {
    if (err instanceof TailorError || err instanceof ReviewError) return { ok: false, error: err.message };
    throw err;
  }
}

/**
 * TAILOR_BUILD_FILE: the resume or cover letter as DOCX or PDF. A file that
 * fails the ATS re-extraction check is not returned; its problems are.
 */
async function handleBuildFile({ jobId, kind, format, today }) {
  const v = await review.view(jobId);
  if (!v.resume) return { ok: false, error: 'Tailor the resume first.' };
  let built;
  if (kind === 'resume') {
    built = await files.resume(v.resume, format, new Set(v.application.approvedSkillIds), v.job.company);
  } else {
    if (!v.letter) return { ok: false, error: 'Write the cover letter first.' };
    built = await files.letter(v.letter, v.resume.resume.contact, v.job.company, today, format);
  }
  if (!built.check.ok) {
    log.warn('file failed the ATS check', { kind, format, problems: built.check.problems.length });
    return { ok: false, error: `This ${format.toUpperCase()} didn't pass the ATS check.`, problems: built.check.problems };
  }
  return { ok: true, file: { bytesBase64: uint8ArrayToBase64(built.bytes), mime: built.mime, filename: built.filename } };
}

/** Reads newly found postings for scoring, without holding up the reply. */
function readSoon() {
  discovery.readNow().catch((e) => log.warn('reading postings failed', { error: e }));
}

/**
 * Runs a PROFILE_* change, then tells the coach the claims changed (prunes
 * inferred skills whose evidence is gone; marks inference due). A coach
 * failure never fails the user's change.
 */
async function profileChange(work) {
  const result = await work;
  await coach.profileChanged().catch((e) => log.warn('coach update after profile change failed', { error: e }));
  return result;
}

/** Starts an inference run without holding up the reply; the run persists its own status. */
function inferSoon() {
  coach.runInference().catch((e) => log.warn('skill inference failed', { error: e }));
}

/** Onboarding finished: start the periodic-review clock and suggest skills. */
async function completeOnboardingStep(step) {
  const state = await preferences.onboarding.complete(step);
  if (state.finishedAt !== null) {
    coach.runPeriodic().then(inferSoon).catch((e) => log.warn('coach start after onboarding failed', { error: e }));
  }
  return state;
}

/**
 * Suggests answers for the given Q&A questions from the user's saved resume
 * slots (active slot first). Rules run first; the AI answers what's left when
 * an API key is set. Sensitive questions are never answered (Hard Rule 3).
 * The page stores results as suggestions, not answers, until the user accepts.
 *
 * @param {Array<{index:number, question:string, category?:string, type?:string, options?:string[]}>} questions
 * @returns {Promise<{suggestions: Array, skippedSensitive: number, aiRequested: number, aiError?: string, sources: string[]}>}
 */
async function handleSuggestQaAnswers(questions) {
  const sources = await getQaSources();
  const settings = await getSettings();
  const callModel = hasAICredentials(settings)
    ? (messages) => askAI(TASKS.qaSuggest, messages, settings)
    : undefined;
  const result = await suggestQaAnswers({ questions, sources, callModel });
  return { ...result, sources: sources.map((s) => s.label), aiAvailable: !!callModel };
}

/**
 * The user's data sources for Q&A suggestions: every saved resume slot, the
 * active one first. Falls back to the single legacy profile when no slots exist.
 *
 * @returns {Promise<Array<{label: string, profile: Object}>>}
 */
async function getQaSources() {
  const { slots, names, active } = await (await store()).slots.get();
  const order = [active, ...slots.map((_, i) => i).filter((i) => i !== active)];
  const sources = [];
  for (const i of order) {
    const p = slots[i];
    if (p && typeof p === 'object') sources.push({ label: names[i] || `Resume ${i + 1}`, profile: p });
  }
  const linkedin = await loadLinkedIn().catch(() => null);
  if (linkedin && linkedin.useAsSource) sources.push({ label: 'LinkedIn', profile: linkedin.profile });
  return sources;
}

/**
 * Imports the user's own LinkedIn profile (Hard Rule 6 as amended 2026-12-12):
 * opens it in a background tab, reads the profile and its detail pages, parses
 * the text with the resume parser, and stores the result in IndexedDB.
 * Needs the optional linkedin.com permission, which the page requests first.
 *
 * @returns {Promise<Object>} The stored import ({profile, profileUrl, importedAt, useAsSource}).
 */
async function handleImportLinkedIn() {
  const settings = await getSettings();
  if (!hasAICredentials(settings)) throw new Error('No API key configured. Go to Profile → AI Settings.');
  const previous = await loadLinkedIn().catch(() => null);
  const { profile, profileUrl } = await importLinkedInProfile(chromeImportDeps((text) => handleParseResume(text)));
  const stored = {
    profile,
    profileUrl,
    importedAt: new Date().toISOString(),
    useAsSource: previous ? previous.useAsSource : true,
  };
  await saveLinkedIn(stored);
  return stored;
}

/**
 * Analyses a job description against the user's resume profile to produce a
 * match score, skill gap report, and tailored recommendations.
 *
 * Long job descriptions are truncated to 8 000 characters before being sent to
 * the AI to stay within context limits.  A `jdTruncated` flag is added to the
 * parsed result so the UI can display a warning when truncation occurred.
 *
 * @async
 * @param {string} jobDescription - Raw text of the job posting.
 * @param {string} jobTitle       - Job title extracted from the posting.
 * @param {string} company        - Company name extracted from the posting.
 * @throws {Error} If no API key is configured or no profile has been uploaded.
 * @returns {Promise<Object>} Analysis object including score, gaps, highlights, etc.
 */
async function handleAnalyzeJob(jobDescription, jobTitle, company, job) {
  const settings = await getSettings();
  if (!hasAICredentials(settings)) throw new Error('No API key configured. Go to Profile → AI Settings.');

  const profile = await getProfile();
  if (!profile) throw new Error('No resume profile found. Upload your resume first.');

  // Truncate long job descriptions to avoid exceeding model context windows.
  // 8 000 chars is a conservative limit that leaves room for the system prompt
  // and the profile data that are also injected into the same request.
  const maxLen = 8000;
  const truncatedJD = jobDescription.length > maxLen
    ? jobDescription.substring(0, maxLen) + '\n...[truncated]'
    : jobDescription;

  const messages = buildJobAnalysisPrompt(profile, truncatedJD, jobTitle, company);
  const reply = await askAI(TASKS.analyzeJob, messages, settings, job);
  // The score is the rubric's (P3.4), from what the model read out of the
  // posting and the user's claims and preferences; the model only advises.
  const { score, reasons } = await scoring.scorePosting(
    { title: jobTitle, company, description: jobDescription },
    reply.job,
  );
  const parsed = {
    matchScore: score.total,
    matchingSkills: score.matched,
    missingSkills: score.missing,
    recommendations: reply.recommendations,
    insights: nullsToEmpty(reply.insights),
    scoreReasons: score.criteria
      .filter((c) => c.score !== null)
      .map((c) => `${SCORE_LABELS[c.id]}: ${c.rationale}`),
    filterReasons: reasons.map((r) => r.text),
  };
  // Annotate the result so the UI can inform the user that analysis was partial
  if (jobDescription.length > maxLen) parsed.jdTruncated = true;
  if (jobDescription.length > maxLen) parsed.truncated = true;
  return parsed;
}

/**
 * Generates autofill answers for a set of detected form fields using the AI.
 *
 * The Q&A list supplements the profile: it provides explicit user-supplied
 * answers for questions the AI might otherwise answer incorrectly (e.g. salary
 * expectations, visa sponsorship, relocation willingness).
 *
 * @async
 * @param {Array<Object>} formFields - Array of form field descriptors detected
 *   by the content script (label, type, name, options, etc.).
 * @throws {Error} If no API key is configured or no profile has been uploaded.
 * @returns {Promise<Object>} Map of field identifiers to suggested fill values.
 */
/**
 * AutoFill's open questions (P5.2): the fields the fill plan couldn't answer
 * from the user's own data. Factual questions are computed from confirmed
 * claims; the rest go to the model with confirmed claims only, and every
 * answer is verified. Sensitive questions are dropped by the service (Hard
 * Rule 3). Replies use the panel's answer shape plus `source`.
 */
async function handleGenerateAutofill(formFields, jobContext, jobKey) {
  const KIND = { dropdown: 'select', radio: 'radio', checkbox: 'checkbox', textarea: 'textarea', text: 'text' };
  const questions = formFields.map((f) => ({
    id: f.question_id,
    text: f.question_text,
    kind: KIND[f.field_type] || 'text',
    options: f.available_options,
    maxLength: f.max_length,
  }));
  const result = await answers.answer(questions, jobContext, jobKey);
  return result.answers.map((a) => {
    const q = questions.find((x) => x.id === a.id);
    const choice = q && q.options.length > 0;
    return { question_id: a.id, selected_option: choice ? a.value : '', generated_text: choice ? '' : a.value, source: a.source };
  });
}

/**
 * Saves a job posting to the user's saved-jobs list in local storage.
 *
 * A unique numeric ID is generated from Date.now() to guarantee uniqueness
 * within the session.  New jobs are prepended (unshift) so the list is
 * chronologically descending.  The list is hard-capped at 100 entries by
 * truncating the array in place after insertion.
 *
 * @async
 * @param {Object} jobData - Raw job data from the content script / popup.
 * @param {string} [jobData.title]    - Job title.
 * @param {string} [jobData.company]  - Company name.
 * @param {string} [jobData.location] - Job location.
 * @param {string} [jobData.salary]   - Salary range or description.
 * @param {number} [jobData.score]    - Match score (0–100).
 * @param {string} [jobData.url]      - URL of the job posting.
 * @param {Object} [jobData.analysis] - Full analysis object from handleAnalyzeJob.
 * @returns {Promise<Object>} The normalised job record that was persisted.
 */
async function handleSaveJob(jobData) {
  const job = {
    id: Date.now().toString(), // String ID derived from epoch ms — unique enough for local storage
    title: jobData.title || 'Unknown Position',
    company: jobData.company || 'Unknown Company',
    location: jobData.location || '',
    salary: jobData.salary || '',
    score: jobData.score || 0,
    url: jobData.url || '',
    date: new Date().toISOString().split('T')[0], // Store date only (YYYY-MM-DD), not time
    analysis: jobData.analysis || null             // Full analysis blob; may be null for quick-saves
  };
  // Prepend so the UI shows the most recently saved job at the top; keep max 100.
  // update() is one transaction, so concurrent saves can't drop each other.
  await (await store()).savedJobs.update((jobs) => [job, ...jobs].slice(0, 100));
  return job;
}

/**
 * Removes a saved job from the saved-jobs list by its ID.
 *
 * @async
 * @param {string} jobId - The `id` field of the job record to remove.
 * @returns {Promise<{success: true}>} Confirmation object.
 */
async function handleDeleteJob(jobId) {
  await (await store()).savedJobs.update((jobs) => jobs.filter(j => j.id !== jobId));
  return { success: true };
}


// ─── Applied jobs helpers ────────────────────────────────────────────────────
//
// Applied jobs are a separate list from saved jobs.  They represent postings the
// user has actually submitted an application for.  The list is capped at 500
// entries (higher than saved jobs) and deduplicated by URL.

// ─── H1B lookup ──────────────────────────────────────────────────────────────
// Hits the public H1B endpoint run by the upstream JobMatchAI project
// (https://github.com/wadekarg/jobmatchai-h1b-data) and caches the response in
// IndexedDB (user data h1bCache). The endpoint logs nothing and the
// data is U.S. public domain, so no privacy concerns. Fail-soft: any network
// or parse error returns null and the chip just doesn't render.

const H1B_ENDPOINT       = 'https://jobmatchai-h1b.wadekargajanan.workers.dev/lookup';
// Cache history: entries lived in chrome.storage.local under jm_h1bCache,
// _v2, _v3 and _v4 (each bump orphaned older response shapes). P1.3 moved the
// _v4 entries into IndexedDB and dropped the older ones. If the response shape
// changes again, clear the h1bCache record in a data migration.
const H1B_FETCH_TIMEOUT  = 6000; // ms — chip is opportunistic, no point waiting

async function readH1bCache(key) {
  try {
    const cache  = await (await store()).h1bCache.get();
    const entry  = cache[key];
    if (isExpired(entry, Date.now(), H1B_CACHE_TTL_MS)) return null;
    // Shape guard — only trust entries that include the multi-match field.
    // Anything missing it pre-dates the multi-match worker and has to be
    // re-fetched even if its TTL says fresh.
    if (entry.found && !Array.isArray(entry.matches)) return null;
    return entry;
  } catch (_) {
    return null;
  }
}

async function writeH1bCache(key, payload) {
  try {
    await (await store()).h1bCache.update((cache) =>
      evictOldest({ ...cache, [key]: { ...payload, _t: Date.now() } }, H1B_CACHE_MAX));
  } catch (_) { /* best-effort cache write; never blocks the lookup */ }
}

/**
 * Looks up H1B sponsorship history for `company`. Returns the parsed
 * endpoint response or `null` on any failure (network down, non-2xx,
 * malformed JSON). Caller treats null as "no chip".
 *
 * @param {string} company - raw employer name as scraped from the page.
 * @returns {Promise<Object|null>}
 */
async function handleH1bLookup(company) {
  const key = h1bCacheKey(company);
  if (!key) return null;

  const cached = await readH1bCache(key);
  if (cached) return cached;

  // Use AbortController to cap the round-trip — chip is opportunistic.
  const ctl = new AbortController();
  const t   = setTimeout(() => ctl.abort(), H1B_FETCH_TIMEOUT);
  try {
    // `&v=` busts any HTTP / Cloudflare-edge cache entries from before the
    // worker started returning a matches[] array — bump when the response
    // shape ever changes again. `cache: 'no-store'` also keeps the
    // browser's per-context HTTP cache out of the loop; chrome.storage
    // already provides the durable caching layer above us.
    const url  = `${H1B_ENDPOINT}?company=${encodeURIComponent(company || '')}&v=2`;
    const res  = await fetch(url, { signal: ctl.signal, cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || typeof data !== 'object') return null;
    // Fire-and-forget cache write.
    writeH1bCache(key, data);
    return data;
  } catch (_) {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/**
 * Retrieves the list of jobs the user has marked as applied from local storage.
 *
 * @async
 * @returns {Promise<Array<Object>>} The stored appliedJobs array, or [] if absent.
 */
async function getAppliedJobs() {
  return (await store()).appliedJobs.get();
}

/**
 * Adds a job to the applied-jobs list with URL-based deduplication.
 *
 * If a job with the same URL already exists in the list, the function returns
 * early with `{ success: true, duplicate: true }` rather than creating a second
 * entry.  This prevents accidental double-marking when navigating back to a job
 * page that was already applied to.
 *
 * New entries are prepended and the list is capped at 500 to bound storage use.
 *
 * @async
 * @param {Object} jobData - Job metadata (same shape as handleSaveJob, minus analysis).
 * @returns {Promise<Object>} The new job record, or { success: true, duplicate: true }
 *   if the URL was already present.
 */
async function handleMarkApplied(jobData) {
  // Deduplicate by *normalized* URL so the same posting opened from
  // different sources (UTM tags, click IDs, etc.) doesn't double-count.
  const incoming = normalizeUrlForCache(jobData.url || '');
  let duplicate = false;
  const job = {
    id: Date.now().toString(),
    title: jobData.title || 'Unknown Position',
    company: jobData.company || 'Unknown Company',
    location: jobData.location || '',
    salary: jobData.salary || '',
    score: jobData.score || 0,
    url: jobData.url || '',
    date: new Date().toISOString().split('T')[0]
    // Note: analysis is intentionally omitted here to keep the applied list leaner
  };
  // Prepend for chronological descending order. Cap at 500 entries — the
  // applied list is larger than the saved list since users typically apply to
  // many more jobs than they bookmark. The duplicate check runs inside the
  // same transaction, so two quick clicks can't both add the job.
  await (await store()).appliedJobs.update((jobs) => {
    if (jobs.some(j => normalizeUrlForCache(j.url || '') === incoming)) {
      duplicate = true;
      return jobs;
    }
    return [job, ...jobs].slice(0, 500);
  });
  return duplicate ? { success: true, duplicate: true } : job;
}

/**
 * Generates a tailored cover letter for a specific job using the AI.
 *
 * The job description is truncated to 6 000 characters (slightly less than the
 * analysis handler's 8 000 limit) because cover letter prompts include more
 * instructional text that itself consumes context window space.  A higher
 * temperature (0.4) is used here compared with analysis handlers to produce
 * more natural, varied prose.
 *
 * The raw AI text string is returned directly (not JSON-parsed) because a cover
 * letter is unstructured prose rather than a machine-readable object.
 *
 * @async
 * @param {string} jobDescription - Raw text of the job posting.
 * @param {Object} analysis       - Existing analysis object for the job (used to
 *   highlight matching skills and address gaps in the letter).
 * @throws {Error} If no API key is configured or no profile has been uploaded.
 * @returns {Promise<string>} The generated cover letter as a plain text string.
 */
async function handleGenerateCoverLetter(jobDescription, analysis, jobMeta, job) {
  const settings = await getSettings();
  if (!hasAICredentials(settings)) throw new Error('No API key configured. Go to Settings.');
  const profile = await getProfile();
  if (!profile) throw new Error('No resume profile found. Upload your resume first.');

  // Cover letter prompts are verbose; use a smaller truncation limit than
  // job analysis to leave more budget for instructions and the profile blob.
  const maxLen = 6000;
  const truncatedJD = jobDescription.length > maxLen
    ? jobDescription.substring(0, maxLen) + '\n...[truncated]'
    : jobDescription;

  const messages = buildCoverLetterPrompt(profile, truncatedJD, analysis, jobMeta);
  const { coverLetter } = await askAI(TASKS.coverLetter, messages, settings, job);
  const result = { text: coverLetter };
  if (jobDescription.length > maxLen) result.truncated = true;
  return result;
}

/**
 * Rewrites the user's resume experience bullets to better target a specific job.
 *
 * Before calling the AI, this function validates that the profile contains at
 * least one experience entry with a non-trivial description.  Without existing
 * bullets there is nothing to rewrite, and the AI would produce fabricated
 * content rather than reformulated real content.
 *
 * The router validates the reply against TASKS.rewriteBullets' schema and
 * reports a truncated reply as its own error.
 *
 * @async
 * @param {string}   jobDescription - Raw text of the target job posting.
 * @param {string[]} missingSkills  - Skills identified as gaps in the job analysis,
 *   used to guide which bullets to emphasise or rewrite.
 * @throws {Error} If no API key is configured, no profile exists, or the profile
 *   has no experience descriptions to rewrite.
 * @returns {Promise<Object>} Structured object containing rewritten bullet arrays
 *   keyed by experience entry.
 */
async function handleRewriteBullets(jobDescription, missingSkills, job) {
  const settings = await getSettings();
  if (!hasAICredentials(settings)) throw new Error('No API key configured. Go to Settings.');
  const profile = await getProfile();
  if (!profile) throw new Error('No resume profile found. Upload your resume first.');

  // Guard: ensure the profile has at least one experience entry with a real
  // description.  A description shorter than 10 chars is treated as effectively
  // empty (e.g. placeholder or whitespace).
  const hasExperience = Array.isArray(profile.experience) &&
    profile.experience.some(e => e.description && e.description.trim().length > 10);
  if (!hasExperience) {
    throw new Error('No experience bullets found in your resume profile. Make sure your resume was parsed correctly with job descriptions.');
  }

  const messages = buildBulletRewritePrompt(profile, jobDescription, missingSkills);
  const { bullets } = await askAI(TASKS.rewriteBullets, messages, settings, job);
  return nullsToEmpty(bullets);
}

// Note: extractParagraphText / replaceParagraphText / normalizeForMatch
// are now imported from lib/docxBullets.mjs above. The bullet-matching
// loop also lives there (replaceBulletsInDocXml) so the duplicate-bullet
// dedup is testable.

/**
 * Generates a tailored DOCX resume by editing the original uploaded DOCX.
 * Replaces experience bullets with rewritten versions and appends missing
 * skills. Returns the modified DOCX as base64.
 *
 * @async
 * @param {Array}    rewrittenBullets - Array of {original, improved} objects.
 * @param {string[]} missingSkills    - Skills identified as gaps.
 * @param {Array}    [customBullets]  - Array of {text, targetSection, targetIdx} for new bullets.
 * @returns {Promise<{base64: string, replacedCount: number, totalBullets: number, insertedCount: number}>}
 */
async function handleGenerateTailoredResume(rewrittenBullets, missingSkills, customBullets) {
  const profile = await getProfile();
  if (!profile) throw new Error('No resume profile found. Upload your resume first.');

  // The active resume's own file, never another resume's (userData fileFor).
  const raw = await (await store()).rawResume.active();
  const rawResumeBase64 = raw.base64;
  const resumeFileType = raw.fileType;
  if (!rawResumeBase64 || resumeFileType !== 'docx') {
    throw new Error('DOCX_REQUIRED');
  }

  // Decode base64 to ArrayBuffer
  const binaryString = atob(rawResumeBase64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }

  // Unzip the DOCX
  const zip = await JSZip.loadAsync(bytes.buffer);
  const docXmlFile = zip.file('word/document.xml');
  if (!docXmlFile) throw new Error('Invalid DOCX file — word/document.xml not found.');

  let docXml = await docXmlFile.async('string');

  // Replace bullets — pure helper handles dedup so duplicate bullets across
  // roles each find their own paragraph instead of stacking on the first one.
  const bulletResult = replaceBulletsInDocXml(docXml, rewrittenBullets || []);
  docXml = bulletResult.docXml;
  let replacedCount = bulletResult.replacedCount;

  // Add missing skills to the skills paragraph by appending to the last text run
  // (to preserve formatting — the first run is often bold like "Skills:")
  if (missingSkills && missingSkills.length > 0 && profile.skills) {
    const paragraphRegex = /<w:p[ >][\s\S]*?<\/w:p>/g;
    let match;
    while ((match = paragraphRegex.exec(docXml)) !== null) {
      const paraXml = match[0];
      const paraText = extractParagraphText(paraXml);
      const skillsFound = profile.skills.filter(s =>
        paraText.toLowerCase().includes(s.toLowerCase())
      );
      if (skillsFound.length >= 3) {
        const newSkills = missingSkills.filter(s =>
          !paraText.toLowerCase().includes(s.toLowerCase())
        );
        if (newSkills.length > 0) {
          const appendText = ', ' + newSkills.join(', ');
          const escaped = appendText.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          // Find the last <w:t>...</w:t> and append to it
          const lastTIndex = paraXml.lastIndexOf('</w:t>');
          if (lastTIndex !== -1) {
            const newParaXml = paraXml.substring(0, lastTIndex) + escaped + paraXml.substring(lastTIndex);
            docXml = docXml.replace(paraXml, newParaXml);
          }
        }
        break;
      }
    }
  }

  // Insert custom bullets after the last bullet of their target job/project
  let insertedCount = 0;

  // Build a list of all company/title names to detect section boundaries
  const allSectionNames = [];
  if (profile.experience) {
    profile.experience.forEach(exp => {
      if (exp.company) allSectionNames.push(exp.company.toLowerCase());
      if (exp.title) allSectionNames.push(exp.title.toLowerCase());
    });
  }
  if (profile.projects) {
    profile.projects.forEach(proj => {
      const name = proj.name || proj.title || '';
      if (name) allSectionNames.push(name.toLowerCase());
    });
  }
  // Common resume section headers that signal a new section
  const sectionHeaders = ['education', 'skills', 'projects', 'certifications', 'awards',
    'publications', 'volunteer', 'interests', 'references', 'summary', 'objective',
    'technical skills', 'core competencies', 'professional development'];

  if (customBullets && customBullets.length > 0) {
    // Build lookup of other experience entries for boundary detection
    const otherEntries = [];
    if (profile.experience) {
      profile.experience.forEach((exp, i) => {
        otherEntries.push({
          idx: i, section: 'experience',
          company: (exp.company || '').toLowerCase(),
          title: (exp.title || '').toLowerCase(),
        });
      });
    }
    if (profile.projects) {
      profile.projects.forEach((proj, i) => {
        otherEntries.push({
          idx: i, section: 'projects',
          company: '',
          title: (proj.name || proj.title || '').toLowerCase(),
        });
      });
    }

    for (const custom of customBullets) {
      // Get both company and title for the target entry
      let targetCompany = '';
      let targetTitle = '';
      if (custom.targetSection === 'experience' && profile.experience?.[custom.targetIdx]) {
        const exp = profile.experience[custom.targetIdx];
        targetCompany = (exp.company || '').toLowerCase();
        targetTitle = (exp.title || '').toLowerCase();
      } else if (custom.targetSection === 'projects' && profile.projects?.[custom.targetIdx]) {
        const proj = profile.projects[custom.targetIdx];
        targetTitle = (proj.name || proj.title || '').toLowerCase();
      }

      if ((!targetCompany && !targetTitle) || !custom.text) continue;

      // Collect all paragraphs first
      const paragraphRegex = /<w:p[ >][\s\S]*?<\/w:p>/g;
      const allParas = [];
      let match;
      while ((match = paragraphRegex.exec(docXml)) !== null) {
        allParas.push({
          xml: match[0],
          text: extractParagraphText(match[0]),
          index: match.index,
          end: match.index + match[0].length,
        });
      }

      // Find the paragraph that contains the target company or title
      let targetParaIdx = -1;
      for (let i = 0; i < allParas.length; i++) {
        const lower = allParas[i].text.toLowerCase();
        // Match if paragraph contains company AND/OR title
        const hasCompany = targetCompany && lower.includes(targetCompany);
        const hasTitle = targetTitle && lower.includes(targetTitle);
        if (hasCompany || hasTitle) {
          targetParaIdx = i;
          break;
        }
      }

      if (targetParaIdx === -1) continue;

      // Scan forward from target paragraph to find the last bullet in this section
      let lastContentParaIdx = -1;
      for (let i = targetParaIdx + 1; i < allParas.length; i++) {
        const lower = allParas[i].text.toLowerCase().trim();
        if (!lower) continue; // skip empty

        // Check if this paragraph belongs to a DIFFERENT entry
        const hitsOtherEntry = otherEntries.some(entry => {
          // Skip the target entry itself
          if (entry.section === custom.targetSection && entry.idx === custom.targetIdx) return false;
          // Check if this paragraph has another entry's company or title
          return (entry.company && lower.includes(entry.company)) ||
                 (entry.title && lower.includes(entry.title));
        });

        // Check section headers
        const hitsSectionHeader = sectionHeaders.some(h =>
          lower === h || lower.startsWith(h + ':') || lower.startsWith(h + ' ')
        );

        if (hitsOtherEntry || hitsSectionHeader) break;

        // Track as content if it's a real bullet (not just a date or short label)
        if (allParas[i].text.trim().length > 15) {
          lastContentParaIdx = i;
        }
      }

      if (lastContentParaIdx !== -1) {
        const para = allParas[lastContentParaIdx];
        const newPara = replaceParagraphText(para.xml, custom.text);
        docXml = docXml.substring(0, para.end) + newPara + docXml.substring(para.end);
        insertedCount++;
      }
    }
  }

  // Save modified XML and generate DOCX
  zip.file('word/document.xml', docXml);
  const modifiedDocx = await zip.generateAsync({ type: 'base64' });

  return {
    base64: modifiedDocx,
    replacedCount,
    totalBullets: rewrittenBullets.length,
    insertedCount,
    originalFileName: profile.resumeFileName || 'resume'
  };
}

/**
 * Removes a job from the applied-jobs list by its ID.
 *
 * @async
 * @param {string} jobId - The `id` field of the applied job record to remove.
 * @returns {Promise<{success: true}>} Confirmation object.
 */
async function handleDeleteAppliedJob(jobId) {
  await (await store()).appliedJobs.update((jobs) => jobs.filter(j => j.id !== jobId));
  return { success: true };
}


// ─── Message router ──────────────────────────────────────────────────────────
//
// The onMessage listener is the single entry point for all inter-component
// communication.  It delegates to handleMessage() which is a plain async
// function (easier to test in isolation than an inline async listener).
//
// Chrome's messaging API is synchronous by default: returning `true` from the
// listener signals that sendResponse will be called asynchronously.  Without
// `return true` Chrome would close the messaging channel before the async
// handler resolves, making sendResponse a no-op.

/**
 * Registers the extension's global message listener.
 *
 * Any component (popup, content script, profile page) that calls
 * `chrome.runtime.sendMessage()` or `chrome.tabs.sendMessage()` targeting this
 * extension will be handled here.  Responses are always wrapped in a uniform
 * envelope:
 *   - Success: `{ success: true,  data: <handler return value> }`
 *   - Failure: `{ success: false, error: <Error.message string> }`
 *
 * @listens chrome.runtime.onMessage
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Admission control (AGENTS §5.1): reject other senders, malformed or
  // unknown messages, and page-only types sent by content scripts. Only the
  // schema-parsed copy of the message reaches a handler.
  const admission = admit(message, sender);
  if (!admission.ok) {
    const fromPage = typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL(''));
    log.warn('message rejected', { reason: admission.reason, type: admission.type ?? null, from: fromPage ? 'extension_page' : sender.tab ? 'content_script' : 'other' });
    sendResponse({ success: false, error: rejectionError(admission.reason) });
    return false;
  }

  // Kick off the async handler; pipe its resolution/rejection into sendResponse
  // using the standard success/error envelope so callers have a uniform API.
  handleMessage(admission.message, sender, admission.context)
    .then(result => sendResponse({ success: true, data: result }))
    .catch(err => {
      // The caller gets the message; the debug log gets the redacted error.
      log.warn('handler failed', { type: admission.message.type, error: err });
      sendResponse({ success: false, error: err.message });
    });
  // Return true to keep the message channel open while the async handler runs.
  // Without this, Chrome would garbage-collect sendResponse before the Promise
  // resolves and the caller would never receive a response.
  return true;
});

/**
 * Builds either a .docx or .pdf cover-letter file from raw text + letterhead
 * input. Returns the bytes (+ mime + final filename) for the content script
 * to wrap in a Blob and trigger a download.
 *
 * Pure builders live in lib/coverLetter{Filename,Docx,Pdf}.mjs; this function
 * is only the integration layer that wraps JSZip / jsPDF and applies the
 * cover-letter-shape contract.
 *
 * Input message shape:
 *   {
 *     format: 'docx' | 'pdf',
 *     text:        string, // raw cover-letter body, paragraphs separated by \n\n
 *     header:      { name, contactLine },
 *     today:       string, // e.g. "May 11, 2026" — used in the file body
 *     jobMeta:     { company, title }, // used to build the filename
 *   }
 */
/**
 * Base64-encode a Uint8Array. We can't return a Uint8Array directly through
 * chrome.runtime.sendMessage — the message envelope is JSON-serialized, which
 * turns a Uint8Array into a plain object like {"0": 80, "1": 75, ...}. The
 * content script would then see `[object Object]` when wrapped in a Blob.
 * Base64 is JSON-safe and round-trips cleanly via atob() in content.js.
 *
 * Chunks through String.fromCharCode to avoid a stack overflow on large
 * buffers (apply() argument-count limits in V8 are ~64k).
 */
function uint8ArrayToBase64(u8) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < u8.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, u8.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function handleBuildCoverLetterFile(msg) {
  const { format, text, header, today, jobMeta } = msg;
  if (format !== 'docx' && format !== 'pdf') {
    throw new Error(`Unsupported format: ${format}`);
  }
  if (!text || !text.trim()) {
    throw new Error('Cover letter text is empty');
  }

  const paragraphs = String(text).split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);

  const fullName    = (header?.name || '').trim();
  const companyName = (jobMeta?.company || '').trim();

  // Recipient block: "Hiring Manager" + the company name (if we have one).
  // Caller doesn't supply a specific hiring-manager name today; the generic
  // "Hiring Manager" is the safe default that matches the salutation.
  const recipient = ['Hiring Manager'];
  if (companyName) recipient.push(companyName);

  const builderInput = {
    name:        fullName,
    contactLine: header?.contactLine || '',
    today:       today || '',
    recipient,
    salutation:  'Dear Hiring Manager,',
    paragraphs,
    signOff:     'Sincerely,',
    signature:   fullName,
  };

  const dateObj = new Date();
  const filename = buildCoverLetterFilename(
    jobMeta?.company || '',
    jobMeta?.title   || '',
    dateObj,
    format,
  );

  if (format === 'docx') {
    const parts = buildCoverLetterDocxParts(builderInput);
    const zip = new JSZip();
    for (const [path, xml] of Object.entries(parts)) {
      zip.file(path, xml);
    }
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    return {
      bytesBase64: uint8ArrayToBase64(bytes),
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      filename,
    };
  }

  // format === 'pdf'
  const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  populateCoverLetterPdf(doc, builderInput);
  const bytes = new Uint8Array(doc.output('arraybuffer'));
  return {
    bytesBase64: uint8ArrayToBase64(bytes),
    mime: 'application/pdf',
    filename,
  };
}

/**
 * Fetches the live model list from the given provider and persists it to
 * IndexedDB under aiModels.<providerId>. Returns the list plus
 * metadata so the page can repopulate the dropdown and ignore stale
 * responses if the user changed providers mid-fetch.
 *
 * Input message shape:
 *   { provider: string, apiKey?: string }  (apiKey omitted → the saved key)
 *
 * Output: { models: [{id, name}], fetchedAt: ISO string, providerId: string }
 */
async function handleListModels(msg) {
  const { provider } = msg;
  if (!provider || typeof provider !== 'string') {
    throw new Error('Provider id is required');
  }
  // A key typed into the form (not saved yet) wins; otherwise use the saved one.
  const apiKey = (msg.apiKey || '').trim() || (await getProviderKey(provider)) || '';
  if (!apiKey && !PROVIDERS[provider]?.noKey) {
    throw new Error('API key is required to refresh models');
  }

  const models = await listProviderModels(provider, apiKey);
  const fetchedAt = new Date().toISOString();

  // One atomic update, so refreshes for different providers can't clobber each other.
  try {
    await (await store()).aiModels.put(provider, { models, fetchedAt });
  } catch (e) {
    // Log and continue: the fresh list still applies to this page session.
    log.warn('model list cache write failed', { provider, error: e });
  }
  return { models, fetchedAt, providerId: provider };
}

// ── Handler registry ──────────────────────────────────────────────────────
// Maps message type strings to handler functions. Replaces the former switch
// statement for cleaner routing and easier extensibility.

const handlers = {
  // ── AI operations ──────────────────────────────────────────────────────
  // These handlers all result in at least one HTTP call to an external AI API.

  'TEST_CONNECTION': (msg) => handleTestConnection(),

  'LIST_MODELS': (msg) => handleListModels(msg),

  'PARSE_RESUME': (msg) => handleParseResume(msg.rawText),

  // ── Master Profile (P2.2): extension pages only ────────────────────────
  'PROFILE_GET': () => profileService.get(),
  'PROFILE_ADD_RESUME': (msg) => profileChange(profileService.addResume(msg)),
  'PROFILE_UPDATE_RESUME': (msg) => profileService.updateResume(msg.id, { label: msg.label, roleTracks: msg.roleTracks, isDefault: msg.isDefault }),
  'PROFILE_REMOVE_RESUME': (msg) => profileChange(profileService.removeResume(msg.id)),
  'PROFILE_SET_CLAIM_STATUS': (msg) => profileChange(profileService.setClaimStatus(msg.id, msg.status)),
  'PROFILE_SETTLE_CONFLICT': (msg) => profileChange(profileService.settleConflict(msg.id, msg.keep)),
  'PROFILE_PREVIEW_REPLACE': (msg) => profileService.previewReplace(msg),
  'PROFILE_APPLY_REPLACE': (msg) => profileChange(profileService.applyReplace(msg.token)),
  'PROFILE_CANCEL_REPLACE': (msg) => profileService.cancelReplace(msg.token),
  'PROFILE_EDIT_CLAIM': (msg) => profileChange(profileService.editClaim(msg.id, msg.edit)),
  'PROFILE_ADD_CLAIM': (msg) => profileChange(profileService.addClaim(msg.add)),

  // ── Preferences, sensitive answers, onboarding (P2.3, P2.4): pages only ─
  'PREFERENCES_GET': () => preferences.get(),
  'PREFERENCES_SAVE': (msg) => preferences.save(msg.preferences),
  'ONBOARDING_GET': () => preferences.onboarding.get(),
  'ONBOARDING_COMPLETE_STEP': (msg) => completeOnboardingStep(msg.step),
  'ONBOARDING_GO_TO': (msg) => preferences.onboarding.goTo(msg.step),

  // ── Discovery (P3.1–P3.3): pages only ──────────────────────────────────
  'JOBS_GET': () => discovery.view(),
  'JOBS_RUN_NOW': async () => {
    await discovery.runAll({ force: true });
    return discovery.view();
  },
  'JOB_SOURCE_ADD': async (msg) => {
    const added = await discovery.addSource({ url: msg.url, label: msg.label });
    if (added.lastRun.ok) readSoon();
    return added;
  },
  'JOB_SOURCE_SET_ENABLED': (msg) => discovery.setEnabled(msg.id, msg.enabled),
  'JOB_SOURCE_REMOVE': (msg) => discovery.removeSource(msg.id),

  // ── Tailoring (P5.1): pages only ───────────────────────────────────────
  'TAILOR_RESUME': (msg) => tailorStep(async () => ({ artifact: await tailor.tailor(msg.jobId) })),
  'TAILOR_COVER_LETTER': (msg) => tailorStep(async () => ({ artifact: await tailor.coverLetter(msg.jobId) })),
  'TAILOR_BUILD_FILE': (msg) => handleBuildFile(msg),
  'REVIEW_LIST': () => handleReviewList(),
  'REVIEW_GET': (msg) => tailorStep(async () => ({ view: await review.view(msg.jobId) })),
  'REVIEW_SET_SKILLS': (msg) => tailorStep(async () => ({ application: await review.setSkills(msg.jobId, msg.approvedSkillIds) })),
  // Opens the stored posting's apply page (never a URL from a model or a
  // page) and starts AutoFill there; the user reviews and submits.
  'REVIEW_OPEN_AND_FILL': (msg) => tailorStep(async () => {
    const v = await review.view(msg.jobId);
    return { open: await openAndFill(v.job.applyUrl || v.job.url) };
  }),
  'REVIEW_MARK_APPLIED': (msg) => tailorStep(async () => {
    const application = await review.markApplied(msg.jobId);
    // The classic Applied list too, until /records replaces it (P8).
    await handleMarkApplied({ title: application.job.title, company: application.job.company, url: application.job.url });
    return { application };
  }),

  // ── Profile coach (P2.5, P2.6): pages only ─────────────────────────────
  'COACH_GET': async () => {
    await coach.runPeriodic();
    return coach.view();
  },
  'COACH_SAVE_SETTINGS': async (msg) => {
    const view = await coach.saveSettings({ promiscuity: msg.promiscuity, interviewEveryDays: msg.interviewEveryDays });
    inferSoon();
    return view;
  },
  'COACH_ASK_MORE': () => coach.askMore(),
  'COACH_ANSWER': (msg) => coach.answer(msg.id, msg.answer),
  'COACH_DISMISS': (msg) => coach.dismiss(msg.id),
  'COACH_FIND_SKILLS': async () => {
    await coach.runInference({ force: true });
    return coach.view();
  },

  'ANALYZE_JOB': (msg, sender) => handleAnalyzeJob(msg.jobDescription, msg.jobTitle, msg.company, jobKeyOf(sender)),

  'GENERATE_AUTOFILL': (msg, sender) => handleGenerateAutofill(msg.formFields, msg.job, jobKeyOf(sender)),

  // The fill plan (P4.2): values from the user's own data for the fields a
  // content script found; only the values for those fields go back.
  'FILL_PLAN': (msg) => fill.plan(msg.fields),

  'H1B_LOOKUP': (msg) => handleH1bLookup(msg.company),

  // ── Storage operations ─────────────────────────────────────────────────
  // Reads and writes of the IndexedDB user data; no AI calls involved.

  // Writes the active resume slot.
  'SAVE_PROFILE': async (msg) => {
    await (await store()).slots.saveActiveProfile(msg.profile);
    return { success: true };
  },

  // Full slot state, for the profile page (extension pages only).
  'GET_RESUME_SLOTS': async () => (await store()).slots.get(),

  'SAVE_RESUME_SLOTS': async (msg) => {
    await (await store()).slots.set(msg.state);
    return { success: true };
  },

  // Slot names and which slots have data, for the panel's switcher. No profiles.
  'GET_SLOT_SUMMARY': async () => {
    const { slots, names, active } = await (await store()).slots.get();
    return { names, active, hasData: slots.map(Boolean) };
  },

  // Deletes one resume (profile, name, and its uploaded file). Profile page only.
  'DELETE_RESUME_SLOT': async (msg) => (await store()).slots.deleteResume(msg.slot),

  'SWITCH_SLOT': async (msg) => {
    const { slots, names, active } = await (await store()).slots.setActive(msg.slot);
    return { names, active, hasData: slots.map(Boolean) };
  },

  // The analysis cache and notes are per page. A content script reaches only
  // the entry for the page it runs in: the key comes from the sender's URL,
  // never from the message.
  'GET_CACHED_ANALYSIS': async (msg, sender) =>
    (await store()).analysis.get(pageKey(sender)),

  'SET_CACHED_ANALYSIS': async (msg, sender) => {
    const key = pageKey(sender);
    // The tab navigated away while the analysis ran: don't file it under the new page.
    if (normalizeUrlForCache(msg.url) !== key) return { success: false, stale: true };
    await (await store()).analysis.set(key, msg.data);
    return { success: true };
  },

  'GET_JOB_NOTES': async (msg, sender) =>
    (await store()).notes.get([pageKey(sender), sender.url]),

  'SAVE_JOB_NOTES': async (msg, sender) => {
    await (await store()).notes.set(pageKey(sender), msg.text, [sender.url]);
    return { success: true };
  },

  // Cached model lists, for the settings page.
  'GET_MODEL_CACHE': async () => (await store()).aiModels.get(),

  // What the Stats tab needs: every cached analysis and the applied count.
  'GET_STATS_DATA': async () => {
    const data = await store();
    const [analyses, applied] = await Promise.all([data.analysis.all(), data.appliedJobs.get()]);
    return { analyses, appliedCount: applied.length };
  },

  // Content scripts get only contact fields and role/project names.
  'GET_PROFILE': async (msg, sender, context) =>
    context === 'content_script' ? contentProfile(await getProfile()) : getProfile(),

  'SAVE_SETTINGS': async (msg) => {
    await putAiSettings(AI_DEFAULTS, msg.settings);
    return { success: true };
  },

  'GET_SETTINGS': (msg) => getSettingsView(),

  'CLEAR_API_KEYS': async () => {
    await clearAiKeys(AI_DEFAULTS);
    return { success: true };
  },

  'SAVE_QA_LIST': async (msg) => {
    if (msg.qaList && msg.qaList.length > 200) {
      throw new Error('Q&A list is limited to 200 entries. Please remove some before adding new ones.');
    }
    await (await store()).qaList.set(msg.qaList);
    return { success: true };
  },

  // Extension pages only (content scripts get fill values through FILL_PLAN).
  'GET_QA_LIST': () => getQAList(),

  // Extension pages only: suggest Q&A answers from the user's resumes.
  'SUGGEST_QA_ANSWERS': (msg) => handleSuggestQaAnswers(msg.questions),

  // Content scripts: answers the user typed into an application form become
  // Q&A suggestions (never answers) unless learning is off. The source label
  // comes from sender.url, which Chrome fills in.
  'QA_LEARN': async (msg, sender) => learnFromForm({
    enabled: async () => (await chrome.storage.local.get(QA_LEARN_KEY))[QA_LEARN_KEY] !== false,
    update: async (fn) => (await store()).qaList.update(fn),
    now: () => Date.now(),
  }, msg.fields, sender && sender.url),

  // ── LinkedIn profile import (extension pages only) ─────────────────────
  'IMPORT_LINKEDIN_PROFILE': () => handleImportLinkedIn(),
  'GET_LINKEDIN_PROFILE': () => loadLinkedIn(),
  'DELETE_LINKEDIN_PROFILE': async () => { await deleteLinkedIn(); return true; },
  'SET_LINKEDIN_SOURCE': (msg) => setLinkedInUseAsSource(msg.enabled),

  // ── Job management ─────────────────────────────────────────────────────
  // CRUD operations for saved / applied job lists plus AI-assisted writing.

  'SAVE_JOB': async (msg, sender) => {
    const saved = await handleSaveJob(msg.jobData);
    // Manual capture (P3.2): the saved job also goes to Jobs. The URL is the
    // sender's own page, not one the message names.
    const captured = await discovery
      .capture({ ...msg.jobData, url: sender.url || msg.jobData.url })
      .catch((e) => log.warn('job capture failed', { error: e }));
    if (captured) readSoon();
    return saved;
  },

  'DELETE_JOB': (msg) => handleDeleteJob(msg.jobId),

  'GET_SAVED_JOBS': (msg) => getSavedJobs(),

  'GENERATE_COVER_LETTER': (msg, sender) => handleGenerateCoverLetter(msg.jobDescription, msg.analysis, msg.jobMeta, jobKeyOf(sender)),
  'BUILD_COVER_LETTER_FILE': (msg) => handleBuildCoverLetterFile(msg),

  'REWRITE_BULLETS': (msg, sender) => handleRewriteBullets(msg.jobDescription, msg.missingSkills, jobKeyOf(sender)),

  'REWRITE_SINGLE_BULLET': async (msg, sender) => {
    const messages = buildSingleBulletRewritePrompt(msg.originalBullet, msg.jobDescription, msg.missingSkills, msg.currentEdit, msg.excludedSkills);
    return (await askAI(TASKS.rewriteBullet, messages, undefined, jobKeyOf(sender))).bullet;
  },

  'GENERATE_TAILORED_RESUME': (msg) => handleGenerateTailoredResume(msg.rewrittenBullets, msg.missingSkills, msg.customBullets),

  'GENERATE_CUSTOM_BULLET': async (msg, sender) => {
    const messages = buildCustomBulletPrompt(msg.description, msg.targetRole, msg.jobDescription, msg.missingSkills, msg.excludedSkills);
    return (await askAI(TASKS.customBullet, messages, undefined, jobKeyOf(sender))).bullet;
  },

  'INCREMENT_RESUME_COUNTER': async () => {
    return (await store()).nextResumeNumber();
  },

  // Uploads go to the active slot. A null file with no type clears the slot's file.
  'SAVE_RAW_RESUME': async (msg) => {
    const s = await store();
    const slot = msg.slot ?? (await s.slots.get()).active;
    const file = msg.rawResumeBase64 === null && !msg.fileType ? null : { base64: msg.rawResumeBase64, fileType: msg.fileType ?? null };
    await s.rawResume.setForSlot(slot, file);
    return { success: true };
  },

  'GET_RAW_RESUME': async () => {
    const data = await (await store()).rawResume.active();
    return { rawResumeBase64: data.base64 || null, fileType: data.fileType || null };
  },

  // Also records the application against the job in the user's list, with
  // the form's submitted values, when the page belongs to one (P5.5).
  'MARK_APPLIED': async (msg, sender) => {
    const result = await handleMarkApplied(msg.jobData);
    if (sender && sender.url) {
      try {
        await review.markAppliedFromPage(sender.url, msg.submitted ?? []);
      } catch (err) {
        log.warn('recording the application failed', { error: err });
      }
    }
    return result;
  },

  'GET_APPLIED_JOBS': (msg) => getAppliedJobs(),

  'DELETE_APPLIED_JOB': (msg) => handleDeleteAppliedJob(msg.jobId),

  'OPEN_PROFILE_TAB': async (msg) => {
    const hash = msg.hash ? '#' + msg.hash : '';
    await chrome.tabs.create({ url: chrome.runtime.getURL('profile.html' + hash) });
    return { success: true };
  },

  'GET_PROVIDERS': (msg) => PROVIDERS,

  // Redacted debug log (P1.5), extension pages only.
  'EXPORT_DEBUG_LOG': () => exportDebugLog(),

  'CLEAR_DEBUG_LOG': async () => {
    await clearDebugLog();
    return { success: true };
  },

  // AI usage and the daily budget (extension pages only).
  'GET_LLM_USAGE': () => getLlmUsage(),
  'SAVE_LLM_BUDGET': async (msg) => {
    await saveLlmBudget({ dailyUsd: msg.dailyUsd });
    return getLlmUsage();
  },

  // ── Tab forwarding ─────────────────────────────────────────────────────
  // The popup cannot directly address content scripts (it does not have a
  // tab ID), so these messages are relayed through the service worker which
  // can identify the active tab and forward the message to its content script.

  // Panel-control messages target the top frame only — iframes don't host
  // panel UI (see content.js isRealTopFrame).
  'TOGGLE_PANEL':     (msg) => forwardToActiveTab(msg, { frameId: 0 }),
  'TRIGGER_ANALYZE':  (msg) => forwardToActiveTab(msg, { frameId: 0 }),
  'TRIGGER_AUTOFILL': (msg) => forwardToActiveTab(msg, { frameId: 0 }),

  'AUTOFILL_IN_FRAMES': async (msg, sender, context) => {
    // Broadcast AUTOFILL_IN_FRAME to all frames of the tab that asked. A
    // content script must not be able to start a fill in some other tab, so
    // only extension pages fall back to the active tab.
    let tab = sender.tab;
    if (context !== 'content_script') {
      [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    }
    if (!tab?.id) return { filled: 0 };
    const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id });
    let totalFilled = 0;
    for (const frame of frames) {
      if (frame.frameId === 0) continue; // skip top frame (already tried)
      try {
        const result = await chrome.tabs.sendMessage(tab.id, { type: 'AUTOFILL_IN_FRAME' }, { frameId: frame.frameId });
        if (result?.filled > 0) totalFilled += result.filled;
      } catch (_) {} // iframe might not have our content script
    }
    return { filled: totalFilled };
  },
};

/**
 * Routes an incoming extension message to the appropriate handler function
 * and wraps the result in a uniform `{ success, data }` / `{ success, error }`
 * envelope.
 *
 * Messages arrive via chrome.runtime.onMessage from two kinds of sender,
 * already admitted by the listener (src/background/messaging/router.ts):
 *   1. Extension pages (profile.html) — may send any message type.
 *   2. Content scripts — only the types in CONTENT_SCRIPT_ALLOWED
 *      (src/shared/messages.ts).
 * `context` says which; handlers that answer differently per context use it.
 *
 * Each message has a `type` string and a handler in the `handlers` map (which
 * replaced an earlier switch statement). Handlers may be async; their return
 * value lands in `data` on success, and any thrown error lands in `error`.
 *
 * @async
 * @param {Object} message      The full message object sent from the caller.
 * @param {string} message.type Discriminator string (e.g. 'GET_PROFILE', 'TOGGLE_PANEL').
 * @param {chrome.runtime.MessageSender} sender
 * @param {'extension_page'|'content_script'} context
 * @returns {Promise<{success: true, data: *}|{success: false, error: string}>}
 *   Uniform response envelope.
 */
async function handleMessage(message, sender, context) {
  const handler = handlers[message.type];
  if (!handler) throw new Error(`Unknown message type: ${message.type}`);
  return handler(message, sender, context);
}

/**
 * Forwards a message to the content script running in the currently active tab.
 *
 * Used to bridge the popup → service worker → content script communication gap.
 * The popup can only talk to the service worker (via chrome.runtime.sendMessage);
 * it cannot directly invoke chrome.tabs.sendMessage because it does not know
 * which tab is active.  The service worker bridges this gap by querying for the
 * active tab and relaying the original message object unchanged.
 *
 * @async
 * @param {Object} message - The original message object to relay.
 * @throws {Error} If there is no active tab in the current window (e.g. the
 *   user has no normal tab open — only devtools or the extension page itself).
 * @returns {Promise<*>} Whatever the content script's sendMessage handler returns.
 */
async function forwardToActiveTab(message, options) {
  // Query for exactly one tab: the focused tab in the current browser window
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  // Guard against edge cases (e.g. only a devtools window is active)
  if (!tab?.id) throw new Error('No active tab found');
  // Forward the original message object to the content script in the active tab
  return chrome.tabs.sendMessage(tab.id, message, options);
}


// ─── Toolbar icon click handler ──────────────────────────────────────────────
//
// Moved to src/background/injection/toolbar.ts (P0.4): the click now injects
// the content scripts on demand (activeTab) before toggling the panel.

// ─── Install / update / startup: move legacy data ────────────────────────────

/**
 * Moves user data out of chrome.storage.local into IndexedDB (P1.3) as soon
 * as the extension is installed, updated or started, rather than waiting for
 * the first message. Every data access also runs it first (idempotent), so
 * this is only about doing it early. Nothing is seeded: every accessor has
 * defaults.
 *
 * @listens chrome.runtime.onInstalled
 * @listens chrome.runtime.onStartup
 */
function migrateUserDataSoon() {
  ensureUserDataMigrated()
    .then((report) => { if (report.migrated.length || report.kept.length) log.info('legacy data migrated', report); })
    .then(() => profileService.ensureImported())
    .then(() => coach.startup())
    .then(() => ensureAlarms())
    .then(() => discovery.catchUp())
    .catch((e) => log.error('legacy data migration failed; will retry', { error: e }));
}
chrome.runtime.onInstalled.addListener(migrateUserDataSoon);
chrome.runtime.onStartup.addListener(migrateUserDataSoon);

// ─── Scheduler (P3.1) ────────────────────────────────────────────────────────
//
// chrome.alarms, never long timers (AGENTS §5.2). Discovery runs every 6 hours
// while Chrome is open; the coach's check-in and a pending skill-suggestion
// run once a day. Work missed while Chrome was closed runs once at startup
// (discovery.catchUp, coach.startup above), and each job skips itself when it
// ran recently, so startup and a late alarm don't double up.

const ALARMS = {
  discovery: DISCOVERY_PERIOD_MINUTES,
  coach: 24 * 60,
};

/** Creates the alarms, or fixes their period; leaves correct ones alone. */
async function ensureAlarms() {
  for (const [name, periodInMinutes] of Object.entries(ALARMS)) {
    const existing = await chrome.alarms.get(name);
    if (!existing || existing.periodInMinutes !== periodInMinutes) {
      await chrome.alarms.create(name, { delayInMinutes: periodInMinutes, periodInMinutes });
    }
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'discovery') {
    discovery.runAll().catch((e) => log.error('discovery run failed', { error: e }));
  } else if (alarm.name === 'coach') {
    coach.startup().catch((e) => log.error('coach check-in failed', { error: e }));
  }
});

// ─── SPA navigation detection (replaces MutationObserver in content.js) ──────
//
// LinkedIn / Indeed / Glassdoor route between job postings via history.pushState
// without a full page reload. Previously content.js watched the entire <body>
// subtree with MutationObserver — a heavy listener running on every page in
// every iframe (the C6 finding from the audit). chrome.webNavigation gives us
// the same signal natively, with zero per-mutation overhead.
//
// Fires for pushState / replaceState / popstate / hash changes. We forward
// the event to the specific frame whose URL changed; the content script
// there compares against its own window.location.href and resets if needed.
chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
  // Best-effort delivery — the content script may not be loaded in this
  // frame (e.g. cross-origin iframes our manifest doesn't match).
  chrome.tabs.sendMessage(
    details.tabId,
    { type: 'SPA_URL_CHANGED', url: details.url },
    { frameId: details.frameId }
  ).catch(() => {});
});
