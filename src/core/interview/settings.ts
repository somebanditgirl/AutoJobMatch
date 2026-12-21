// Profile-coach settings (P2.5, P2.6): the promiscuity slider, the autonomous
// inference floor and the periodic-review cadence, plus the coach's own run
// state. Both live in the data database's key-value store.
import { z } from 'zod';
import { DEFAULT_AUTONOMOUS_INFERENCE_FLOOR, DEFAULT_PROMISCUITY } from '../profile/inference';
import { DEFAULT_INTERVIEW_EVERY_DAYS, MAX_INTERVIEW_EVERY_DAYS, MIN_INTERVIEW_EVERY_DAYS } from './periodic';

export const coachSettingsSchema = z.object({
  /** 0–100%; 0 turns inference off. Default 50%. */
  promiscuity: z.number().int().min(0).max(100).default(DEFAULT_PROMISCUITY),
  /** Lowest confidence of an inferred skill in an autonomous submission. Never below 0.65. */
  autonomousInferenceFloor: z.number().min(DEFAULT_AUTONOMOUS_INFERENCE_FLOOR).max(1).default(DEFAULT_AUTONOMOUS_INFERENCE_FLOOR),
  interviewEveryDays: z.number().int().min(MIN_INTERVIEW_EVERY_DAYS).max(MAX_INTERVIEW_EVERY_DAYS).default(DEFAULT_INTERVIEW_EVERY_DAYS),
  updatedAt: z.number().default(0),
});
export type CoachSettings = z.infer<typeof coachSettingsSchema>;

export function defaultCoachSettings(): CoachSettings {
  return coachSettingsSchema.parse({});
}

export const INFERENCE_RUN_STATUSES = ['never', 'running', 'done', 'skipped_off', 'needs_key', 'needs_facts', 'error'] as const;
export type InferenceRunStatus = (typeof INFERENCE_RUN_STATUSES)[number];

export const coachStateSchema = z.object({
  /** When the last periodic review ran; null until the clock starts. */
  lastPeriodicAt: z.number().nullable().default(null),
  inference: z
    .object({
      status: z.enum(INFERENCE_RUN_STATUSES),
      /** When the current or last run started; a stale `running` is retried. */
      startedAt: z.number().nullable(),
      finishedAt: z.number().nullable(),
      /** What the last finished run was based on (inferenceFingerprint). */
      fingerprint: z.string().max(200_000).nullable(),
      /** Profile changed since the last run. */
      dirty: z.boolean(),
      kept: z.number().int().min(0),
      /** A short, PII-free reason for `error`. */
      message: z.string().max(300).nullable(),
    })
    .default({ status: 'never', startedAt: null, finishedAt: null, fingerprint: null, dirty: true, kept: 0, message: null }),
});
export type CoachState = z.infer<typeof coachStateSchema>;

export function defaultCoachState(): CoachState {
  return coachStateSchema.parse({});
}
