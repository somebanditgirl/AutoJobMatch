// The profile coach (P2.5, P2.6), worker side: interview questions and the
// promiscuous-mode inference job, behind extension-page-only COACH_*
// messages.
//
// MV3 lifecycle (AGENTS §5.2): every piece of state is in IndexedDB. An
// inference run writes `running` before it calls the model; a worker killed
// mid-run leaves a stale `running` that the next run replaces after
// STALE_RUN_MS. Nothing here uses timers: the periodic review and a pending
// inference run happen at browser startup, after onboarding, when the slider
// moves, and when the user asks (the coach page).
import { admitQuestions, TEXT_TOPICS, toQuestion, type Question } from '../../core/interview/questions';
import { buildDeepenPrompt, deepenQuestions, deepenTargets, type DeepenReply } from '../../core/interview/deepen';
import { nextPeriodicAt, periodicDue, periodicQuestions } from '../../core/interview/periodic';
import {
  coachSettingsSchema,
  coachStateSchema,
  defaultCoachSettings,
  defaultCoachState,
  type CoachSettings,
  type CoachState,
} from '../../core/interview/settings';
import { LlmError, llmErrorMessage } from '../../core/llm/errors';
import { buildInferSkillsPrompt, INFER_SKILLS_PROMPT_VERSION, resolveRefs, type InferSkillsReply } from '../../core/llm/prompts/inferSkills';
import type { ChatMessage } from '../../core/llm/types';
import type { Preferences } from '../../core/preferences/schema';
import { claimLabel, type Claim } from '../../core/profile/claims';
import { filterInferences, inferenceFingerprint, sliderPolicy } from '../../core/profile/inference';
import type { Database } from '../../storage/db';
import { KV_STORE } from '../../storage/dataDb';
import type { ProfileStore } from '../../storage/profileStore';
import type { QuestionStore } from '../../storage/questionStore';
import { defineRecord } from '../../storage/record';
import { kvRecord } from '../../storage/repos/kv';

export const COACH_SETTINGS_KEY = 'coachSettings';
export const COACH_STATE_KEY = 'coachState';
export const STALE_RUN_MS = 5 * 60 * 1000;

export const COACH_RECORDS = {
  settings: defineRecord({ name: 'coachSettings', version: 1, schema: coachSettingsSchema }),
  state: defineRecord({ name: 'coachState', version: 1, schema: coachStateSchema }),
} as const;

/** The model calls the coach makes. background.js binds them to its askAI. */
export interface CoachAi {
  /** True when a provider and its key are set up. */
  available: () => Promise<boolean>;
  inferSkills: (messages: readonly ChatMessage[]) => Promise<InferSkillsReply>;
  deepen: (messages: readonly ChatMessage[]) => Promise<DeepenReply>;
}

export interface CoachDeps {
  db: Database;
  profile: ProfileStore;
  questions: QuestionStore;
  preferences: () => Promise<Preferences>;
  /** True once the onboarding wizard is finished. */
  onboarded: () => Promise<boolean>;
  ai: CoachAi;
  now: () => number;
  newId: () => string;
  log: { info: (msg: string, ctx?: Record<string, unknown>) => void; warn: (msg: string, ctx?: Record<string, unknown>) => void };
}

export interface CoachView {
  settings: CoachSettings;
  questions: Question[];
  /** Inferred skills, most confident first. */
  inferred: Claim[];
  /** Labels of the claims inferred skills cite, by id. */
  evidence: Record<string, string>;
  inference: CoachState['inference'];
  nextPeriodicAt: number | null;
  aiAvailable: boolean;
}

export interface AnswerResult {
  question: Question;
  /** The proposed claim a text answer created. */
  claim: Claim | null;
}

export function coachService(deps: CoachDeps) {
  const settingsRec = kvRecord(deps.db, KV_STORE, COACH_SETTINGS_KEY, COACH_RECORDS.settings);
  const stateRec = kvRecord(deps.db, KV_STORE, COACH_STATE_KEY, COACH_RECORDS.state);

  const getSettings = async (): Promise<CoachSettings> => (await settingsRec.get()) ?? defaultCoachSettings();
  const getState = async (): Promise<CoachState> => (await stateRec.get()) ?? defaultCoachState();
  const updateState = async (f: (s: CoachState) => CoachState): Promise<CoachState> =>
    (await stateRec.update((cur) => f(cur ?? defaultCoachState()))) ?? defaultCoachState();
  const setInference = (patch: Partial<CoachState['inference']>) => updateState((s) => ({ ...s, inference: { ...s.inference, ...patch } }));

  async function view(): Promise<CoachView> {
    const [settings, state, questions, claims, aiAvailable] = await Promise.all([
      getSettings(),
      getState(),
      deps.questions.open(),
      deps.profile.claims.list(),
      deps.ai.available(),
    ]);
    const byId = new Map(claims.map((c) => [c.id, c]));
    const inferred = claims.filter((c) => c.status === 'inferred').sort((a, b) => (b.inference?.confidence ?? 0) - (a.inference?.confidence ?? 0));
    const evidence: Record<string, string> = {};
    for (const c of inferred) {
      for (const eid of c.inference?.evidenceClaimIds ?? []) {
        const e = byId.get(eid);
        if (e) evidence[eid] = claimLabel(e.data);
      }
    }
    return {
      settings,
      questions,
      inferred,
      evidence,
      inference: state.inference,
      nextPeriodicAt: nextPeriodicAt(state.lastPeriodicAt, settings.interviewEveryDays),
      aiAvailable,
    };
  }

  async function addQuestions(candidates: Parameters<typeof admitQuestions>[0]): Promise<Question[]> {
    const admitted = admitQuestions(candidates, await deps.questions.all());
    const now = deps.now();
    const list = admitted.map((q) => toQuestion(q, { id: deps.newId(), now }));
    if (list.length) await deps.questions.putMany(list);
    return list;
  }

  /** The periodic review, if due. The first call after onboarding starts the clock. */
  async function runPeriodic(): Promise<number> {
    if (!(await deps.onboarded())) return 0;
    const [settings, state] = await Promise.all([getSettings(), getState()]);
    const now = deps.now();
    if (state.lastPeriodicAt === null) {
      await updateState((s) => ({ ...s, lastPeriodicAt: now }));
      return 0;
    }
    if (!periodicDue(state.lastPeriodicAt, settings.interviewEveryDays, now)) return 0;
    // Mark first: a crash after this skips one review rather than repeating it (AGENTS §5.2).
    await updateState((s) => ({ ...s, lastPeriodicAt: now }));
    const added = await addQuestions(periodicQuestions(await deps.preferences(), await deps.profile.claims.list(), now));
    await deps.questions.trim();
    return added.length;
  }

  /** Deepen questions for thin confirmed facts. */
  async function askMore(): Promise<{ added: number }> {
    const asked = new Set((await deps.questions.all()).map((q) => q.dedupeKey));
    const targets = deepenTargets(await deps.profile.claims.list(), asked);
    if (targets.length === 0) return { added: 0 };
    let reply: DeepenReply | null = null;
    if (await deps.ai.available()) {
      try {
        reply = await deps.ai.deepen(buildDeepenPrompt(targets));
      } catch (err) {
        // Budget spent, provider down: the fixed wording still works.
        deps.log.warn('deepen questions fell back to templates', { error: err });
      }
    }
    return { added: (await addQuestions(deepenQuestions(targets, reply))).length };
  }

  async function answer(id: string, raw: string): Promise<AnswerResult> {
    const q = await deps.questions.get(id);
    if (q?.status !== 'open') throw new Error('This question is no longer open.');
    const text = raw.replace(/\s+/g, ' ').trim();
    let claim: Claim | null = null;
    if (q.answerKind === 'yes_no') {
      if (text !== 'yes' && text !== 'no') throw new Error('Answer yes or no.');
    } else {
      if (!text) throw new Error('Type an answer, or dismiss the question.');
      if (TEXT_TOPICS.has(q.topic) && q.roleId) {
        claim = await deps.profile.claims.addFromInterview(q.roleId, text, deps.now());
      }
    }
    const next: Question = { ...q, status: 'answered', answer: text, resultClaimId: claim?.id ?? null, answeredAt: deps.now() };
    await deps.questions.put(next);
    return { question: next, claim };
  }

  async function dismiss(id: string): Promise<Question> {
    const q = await deps.questions.get(id);
    if (!q) throw new Error('No such question.');
    if (q.status !== 'open') return q;
    const next: Question = { ...q, status: 'dismissed', answeredAt: deps.now() };
    await deps.questions.put(next);
    return next;
  }

  /**
   * The inference job. Without `force` it runs only after onboarding and only
   * when the profile or slider changed since the last run.
   */
  async function runInference(opts: { force?: boolean } = {}): Promise<CoachState['inference']> {
    const force = opts.force === true;
    const now = deps.now();
    const state = await getState();
    if (state.inference.status === 'running' && state.inference.startedAt !== null && now - state.inference.startedAt < STALE_RUN_MS) {
      return state.inference;
    }
    const { promiscuity } = await getSettings();
    if (!sliderPolicy(promiscuity).enabled) {
      await deps.profile.claims.pruneInferred(promiscuity);
      return (await setInference({ status: 'skipped_off', dirty: false, kept: 0, finishedAt: now, message: null })).inference;
    }
    if (!force && !(await deps.onboarded())) return state.inference;

    const claims = await deps.profile.claims.list();
    if (!claims.some((c) => c.status === 'confirmed')) {
      return (await setInference({ status: 'needs_facts', finishedAt: now, message: null })).inference;
    }
    const fingerprint = inferenceFingerprint(claims, promiscuity);
    if (!force && state.inference.status === 'done' && state.inference.fingerprint === fingerprint) {
      await deps.profile.claims.pruneInferred(promiscuity);
      return (await setInference({ dirty: false })).inference;
    }
    if (!(await deps.ai.available())) {
      return (await setInference({ status: 'needs_key', finishedAt: now, message: null })).inference;
    }

    await setInference({ status: 'running', startedAt: now, message: null });
    try {
      const rejected = claims.flatMap((c) => (c.status === 'rejected' && c.data.kind === 'skill' ? [c.data.name] : []));
      const prompt = buildInferSkillsPrompt(claims, rejected, sliderPolicy(promiscuity));
      const reply = resolveRefs(await deps.ai.inferSkills(prompt.messages), prompt.refs);
      // Filter against the claims as they are now: the user may have acted meanwhile.
      const { accepted, dropped } = filterInferences(reply.skills, await deps.profile.claims.list(), promiscuity);
      const kept = await deps.profile.claims.applyInference(accepted, { now: deps.now(), promptVersion: INFER_SKILLS_PROMPT_VERSION });
      await deps.profile.claims.pruneInferred(promiscuity);
      deps.log.info('skills inferred', { kept: kept.length, dropped: dropped.length });
      return (await setInference({ status: 'done', finishedAt: deps.now(), fingerprint, dirty: false, kept: kept.length, message: null })).inference;
    } catch (err) {
      deps.log.warn('skill inference failed', { error: err });
      const message = err instanceof LlmError ? llmErrorMessage(err.kind) : 'Suggesting skills failed. The debug log has details.';
      return (await setInference({ status: 'error', finishedAt: deps.now(), message })).inference;
    }
  }

  return {
    view,
    getSettings,
    /** Saves the settings; moving the slider prunes what it no longer allows and re-runs inference. */
    saveSettings: async (input: Pick<CoachSettings, 'promiscuity' | 'interviewEveryDays'>): Promise<CoachView> => {
      const before = await getSettings();
      await settingsRec.set({ ...before, ...input, updatedAt: deps.now() });
      if (before.promiscuity !== input.promiscuity) {
        await deps.profile.claims.pruneInferred(input.promiscuity);
        await setInference({ dirty: true });
      }
      return view();
    },
    /** Call after any change to claims: prunes inferences whose evidence is gone and marks a re-run due. */
    profileChanged: async (): Promise<void> => {
      await deps.profile.claims.pruneInferred((await getSettings()).promiscuity);
      await setInference({ dirty: true });
    },
    runPeriodic,
    askMore,
    answer,
    dismiss,
    runInference,
    /** At browser startup: the periodic review if due, and inference if the profile changed. */
    startup: async (): Promise<void> => {
      await runPeriodic();
      if ((await getState()).inference.dirty) await runInference();
    },
  };
}

export type CoachService = ReturnType<typeof coachService>;
