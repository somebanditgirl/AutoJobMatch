// LLM usage, cost and the daily budget (P1.4, AGENTS §5.4: "track token cost
// per step and per job, and enforce the user's daily budget").
//
// - Per step: today's totals by task (analyze_job, cover_letter, ...), plus
//   a short history of daily totals.
// - Per job: totals by job page (normalized URL), newest 200 kept.
// - Budget: once today's priced spend reaches the user's daily limit, calls
//   fail with a "budget" LlmError until local midnight. Models without a
//   known price count $0 (their tokens are still counted).
//
// Everything lives in the data database (no secrets, no PII; job keys are
// the posting URLs already used by the analysis cache).
import { z } from 'zod';
import { LlmError } from '../../core/llm/errors';
import { costUsd } from '../../core/llm/pricing';
import type { Usage } from '../../core/llm/types';
import type { Database } from '../../storage/db';
import { KV_STORE } from '../../storage/dataDb';
import { defineRecord } from '../../storage/record';
import { kvRecord } from '../../storage/repos/kv';

export const DEFAULT_DAILY_USD = 5;
export const MIN_DAILY_USD = 0.1;
export const MAX_DAILY_USD = 1_000;
export const HISTORY_DAYS = 31;
export const JOBS_MAX = 200;

const n = z.number().min(0);
const totalsSchema = z.object({ usd: n, inputTokens: n, outputTokens: n, calls: n });
export type Totals = z.infer<typeof totalsSchema>;

const daySchema = totalsSchema.extend({
  /** Local date, YYYY-MM-DD. */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** Calls on models without a known price (counted at $0). */
  unpricedCalls: n,
  byTask: z.record(z.string(), totalsSchema),
});
export type DayUsage = z.infer<typeof daySchema>;

const jobSchema = totalsSchema.extend({ updatedAt: n });

export const USAGE_RECORD = defineRecord({
  name: 'llmUsage',
  version: 1,
  schema: z.object({ days: z.array(daySchema).max(HISTORY_DAYS) }),
});
export const JOB_COSTS_RECORD = defineRecord({
  name: 'llmJobCosts',
  version: 1,
  schema: z.object({ jobs: z.record(z.string().max(4_000), jobSchema) }),
});
export const BUDGET_RECORD = defineRecord({
  name: 'llmBudget',
  version: 1,
  schema: z.object({ dailyUsd: z.number().min(MIN_DAILY_USD).max(MAX_DAILY_USD) }),
});
export type Budget = z.infer<typeof BUDGET_RECORD.schema>;

/** The local calendar day of `ms`, as YYYY-MM-DD. The budget resets at local midnight. */
export function localDay(ms: number): string {
  const d = new Date(ms);
  const pad = (x: number) => String(x).padStart(2, '0');
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const zero = (): Totals => ({ usd: 0, inputTokens: 0, outputTokens: 0, calls: 0 });
const emptyDay = (day: string): DayUsage => ({ day, ...zero(), unpricedCalls: 0, byTask: {} });

function add(t: Totals, usd: number, usage: Usage): Totals {
  return { usd: t.usd + usd, inputTokens: t.inputTokens + usage.inputTokens, outputTokens: t.outputTokens + usage.outputTokens, calls: t.calls + 1 };
}

export interface UsageEntry {
  /** Task id, e.g. "analyze_job". */
  task: string;
  provider: string;
  model: string;
  usage: Usage;
  /** The job page this call was for, when there is one. */
  job?: string;
}

export interface UsageReport {
  today: DayUsage;
  budget: Budget;
  /** Today's spend as a share of the budget, 0–1 (can exceed 1 by one call). */
  used: number;
}

export function usageStore(db: Database, now: () => number = Date.now) {
  const usage = kvRecord(db, KV_STORE, 'llmUsage', USAGE_RECORD);
  const jobs = kvRecord(db, KV_STORE, 'llmJobCosts', JOB_COSTS_RECORD);
  const budget = kvRecord(db, KV_STORE, 'llmBudget', BUDGET_RECORD);

  const getBudget = async (): Promise<Budget> => (await budget.get()) ?? { dailyUsd: DEFAULT_DAILY_USD };

  async function today(): Promise<DayUsage> {
    const day = localDay(now());
    const current = (await usage.get())?.days[0];
    return current?.day === day ? current : emptyDay(day);
  }

  return {
    getBudget,
    setBudget: (b: Budget) => budget.set(b),
    today,

    async report(): Promise<UsageReport> {
      const [t, b] = await Promise.all([today(), getBudget()]);
      return { today: t, budget: b, used: t.usd / b.dailyUsd };
    },

    /** Throws LlmError('budget') once today's spend has reached the limit. */
    async check(): Promise<void> {
      const [t, b] = await Promise.all([today(), getBudget()]);
      if (t.usd >= b.dailyUsd) {
        throw new LlmError('budget', {}, `Today's AI spend is $${t.usd.toFixed(2)} of your $${b.dailyUsd.toFixed(2)} limit.`);
      }
    },

    /** Adds one call's usage to today's totals, its task, and its job. Returns the call's cost. */
    async record(entry: UsageEntry): Promise<number | null> {
      const day = localDay(now());
      const cost = costUsd(entry.provider, entry.model, entry.usage, day);
      const usd = cost ?? 0;
      await usage.update((cur) => {
        const days = cur?.days ?? [];
        const first = days[0]?.day === day ? days[0] : emptyDay(day);
        const rest = days[0]?.day === day ? days.slice(1) : days;
        const next: DayUsage = {
          ...first,
          ...add(first, usd, entry.usage),
          unpricedCalls: first.unpricedCalls + (cost === null ? 1 : 0),
          byTask: { ...first.byTask, [entry.task]: add(first.byTask[entry.task] ?? zero(), usd, entry.usage) },
        };
        return { days: [next, ...rest].slice(0, HISTORY_DAYS) };
      });
      if (entry.job) {
        const key = entry.job;
        await jobs.update((cur) => {
          const all = { ...cur?.jobs };
          all[key] = { ...add(all[key] ?? zero(), usd, entry.usage), updatedAt: now() };
          const kept = Object.entries(all).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, JOBS_MAX);
          return { jobs: Object.fromEntries(kept) };
        });
      }
      return cost;
    },

    async jobCost(job: string): Promise<Totals | undefined> {
      const j = (await jobs.get())?.jobs[job];
      return j && { usd: j.usd, inputTokens: j.inputTokens, outputTokens: j.outputTokens, calls: j.calls };
    },
  };
}

export type UsageStore = ReturnType<typeof usageStore>;
