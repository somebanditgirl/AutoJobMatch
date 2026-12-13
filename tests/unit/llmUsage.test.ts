import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createLlmRouter } from '../../src/background/llm/router';
import { DEFAULT_DAILY_USD, HISTORY_DAYS, JOBS_MAX, localDay, usageStore } from '../../src/background/llm/usage';
import { LlmError } from '../../src/core/llm/errors';
import { PROVIDERS } from '../../aiService.js';
import { costUsd, priceFor } from '../../src/core/llm/pricing';
import type { LlmTask, ProviderConfig } from '../../src/core/llm/types';
import { createLogger, type LogEntry } from '../../src/shared/logger';
import { Database } from '../../src/storage/db';
import { DATA_DB_SPEC } from '../../src/storage/dataDb';

const newDb = () => new Database(DATA_DB_SPEC, new IDBFactory());
const DAY1 = new Date(2026, 11, 13, 10, 0).getTime();
const DAY2 = new Date(2026, 11, 14, 0, 0, 1).getTime();
const M = 1_000_000;

describe('pricing', () => {
  it('prices known models per million tokens', () => {
    expect(costUsd('anthropic', 'claude-opus-5-5', { inputTokens: M, outputTokens: M })).toBe(24);
    expect(costUsd('openai', 'gpt-4o-mini', { inputTokens: 2 * M, outputTokens: 0 })).toBeCloseTo(0.3);
  });

  it('uses the long-prompt rate above the threshold', () => {
    expect(costUsd('anthropic', 'claude-haiku-5-5', { inputTokens: 100_000, outputTokens: 0 })).toBeCloseTo(0.01);
    expect(costUsd('anthropic', 'claude-haiku-5-5', { inputTokens: 100_001, outputTokens: 0 })).toBeCloseTo(0.0500005);
  });

  it('prices the curated Gemini models, including the default', () => {
    expect(costUsd('gemini', 'gemini-3.8-flash', { inputTokens: M, outputTokens: M }, '2026-12-13')).toBeCloseTo(4.5);
    expect(costUsd('gemini', 'gemini-4-carbon', { inputTokens: M, outputTokens: M })).toBe(24);
    for (const m of PROVIDERS.gemini?.models ?? []) expect(priceFor('gemini', m.id), m.id).toBeDefined();
  });

  it('applies an announced price change from its day on', () => {
    const u = { inputTokens: M, outputTokens: M };
    expect(costUsd('gemini', 'gemini-3.8-flash', u, '2026-12-31')).toBeCloseTo(4.5);
    expect(costUsd('gemini', 'gemini-3.8-flash', u, '2027-01-01')).toBeCloseTo(9);
    // Long-prompt rates still apply on top of the base price.
    expect(costUsd('gemini', 'gemini-3.1-pro-preview', { inputTokens: 200_001, outputTokens: 0 })).toBeCloseTo(0.800004);
  });

  it('records the price in force on the call’s local day', async () => {
    const store = usageStore(newDb(), () => new Date(2027, 0, 1, 9, 0).getTime());
    const usd = await store.record({ task: 't', provider: 'gemini', model: 'gemini-3.8-flash', usage: { inputTokens: M, outputTokens: 0 } });
    expect(usd).toBeCloseTo(1.5);
  });

  it('returns null for unknown prices', () => {
    expect(costUsd('groq', 'llama-3.3-70b-versatile', { inputTokens: 10, outputTokens: 10 })).toBeNull();
    expect(priceFor('openai', 'o4-mini')).toBeUndefined();
  });
});

describe('usage store', () => {
  it('totals today by task, and counts unpriced calls at $0', async () => {
    const u = usageStore(newDb(), () => DAY1);
    await u.record({ task: 'analyze_job', provider: 'anthropic', model: 'claude-opus-5-5', usage: { inputTokens: 1_000, outputTokens: 500 } });
    await u.record({ task: 'analyze_job', provider: 'anthropic', model: 'claude-opus-5-5', usage: { inputTokens: 1_000, outputTokens: 500 } });
    await u.record({ task: 'cover_letter', provider: 'groq', model: 'llama', usage: { inputTokens: 300, outputTokens: 100 } });
    const t = await u.today();
    expect(t.day).toBe(localDay(DAY1));
    expect(t.calls).toBe(3);
    expect(t.unpricedCalls).toBe(1);
    expect(t.usd).toBeCloseTo(2 * (1_000 * 4 + 500 * 20) / M);
    expect(t.inputTokens).toBe(2_300);
    expect(t.byTask.analyze_job?.calls).toBe(2);
    expect(t.byTask.cover_letter).toEqual({ usd: 0, inputTokens: 300, outputTokens: 100, calls: 1 });
  });

  it('starts a new day at local midnight and keeps a short history', async () => {
    let now = DAY1;
    const db = newDb();
    const u = usageStore(db, () => now);
    await u.record({ task: 't', provider: 'openai', model: 'gpt-4.1', usage: { inputTokens: M, outputTokens: 0 } });
    now = DAY2;
    expect((await u.today()).usd).toBe(0);
    await u.record({ task: 't', provider: 'openai', model: 'gpt-4.1', usage: { inputTokens: M, outputTokens: 0 } });
    expect((await u.today()).usd).toBe(2);
    for (let i = 0; i < HISTORY_DAYS + 3; i++) {
      now = DAY2 + (i + 1) * 86_400_000;
      await u.record({ task: 't', provider: 'x', model: 'y', usage: { inputTokens: 1, outputTokens: 1 } });
    }
    expect((await u.today()).calls).toBe(1);
  });

  it('totals per job and keeps the newest jobs', async () => {
    let now = DAY1;
    const u = usageStore(newDb(), () => now);
    await u.record({ task: 'analyze_job', provider: 'openai', model: 'gpt-4.1', usage: { inputTokens: M, outputTokens: 0 }, job: 'https://a.test/1' });
    await u.record({ task: 'cover_letter', provider: 'openai', model: 'gpt-4.1', usage: { inputTokens: 0, outputTokens: M }, job: 'https://a.test/1' });
    expect(await u.jobCost('https://a.test/1')).toEqual({ usd: 10, inputTokens: M, outputTokens: M, calls: 2 });
    for (let i = 0; i < JOBS_MAX; i++) {
      now = DAY1 + i + 1;
      await u.record({ task: 't', provider: 'x', model: 'y', usage: { inputTokens: 1, outputTokens: 1 }, job: `https://b.test/${String(i)}` });
    }
    expect(await u.jobCost('https://a.test/1')).toBeUndefined();
    expect(await u.jobCost(`https://b.test/${String(JOBS_MAX - 1)}`)).toBeDefined();
  });

  it('defaults to a $5 budget and blocks once it is reached', async () => {
    const u = usageStore(newDb(), () => DAY1);
    expect((await u.getBudget()).dailyUsd).toBe(DEFAULT_DAILY_USD);
    await u.setBudget({ dailyUsd: 1 });
    await expect(u.check()).resolves.toBeUndefined();
    await u.record({ task: 't', provider: 'openai', model: 'gpt-4.1', usage: { inputTokens: 500_000, outputTokens: 0 } }); // $1.00
    const err = await u.check().then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect((err as LlmError).kind).toBe('budget');
    expect((err as LlmError).message).toMatch(/\$1\.00 of your \$1\.00 limit/);
    expect((await u.report()).used).toBeCloseTo(1);
  });

  it('unpriced calls never trip the budget', async () => {
    const u = usageStore(newDb(), () => DAY1);
    await u.setBudget({ dailyUsd: 0.1 });
    for (let i = 0; i < 5; i++) await u.record({ task: 't', provider: 'groq', model: 'llama', usage: { inputTokens: M, outputTokens: M } });
    await expect(u.check()).resolves.toBeUndefined();
  });

  it('refuses an out-of-range budget', async () => {
    const u = usageStore(newDb(), () => DAY1);
    await expect(u.setBudget({ dailyUsd: 0 })).rejects.toThrow();
    await expect(u.setBudget({ dailyUsd: 5_000 })).rejects.toThrow();
  });
});

describe('router metering', () => {
  const TASK: LlmTask<z.ZodObject<{ ok: z.ZodBoolean }>> = { id: 'unit_task', promptVersion: 1, tier: 'fast', schema: z.object({ ok: z.boolean() }), maxTokens: 100, temperature: 0 };
  const OPENAI: ProviderConfig = { apiStyle: 'openai', endpoint: 'https://api.openai.test/v1/chat/completions' };
  const reply = (content: string) =>
    new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 1_000, completion_tokens: 100 } }), { status: 200 });

  function setup(replies: Response[]) {
    const db = newDb();
    const meter = usageStore(db, () => DAY1);
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() => {
      const r = replies.shift();
      return r ? Promise.resolve(r) : Promise.reject(new Error('unexpected request'));
    });
    const logs: LogEntry[] = [];
    const router = createLlmRouter({
      fetch, sleep: () => Promise.resolve(), now: () => DAY1, random: () => 0, meter,
      log: createLogger('t', { sinks: [(e) => { logs.push(e); }] }),
    });
    const run = (job?: string) => router.run({ task: TASK, messages: [{ role: 'user', content: 'x' }], settings: { provider: 'openai', model: 'gpt-4.1', apiKey: 'k' }, config: OPENAI, job });
    return { meter, fetch, logs, run };
  }

  it('records each call with its cost, task and job, and logs the cost', async () => {
    const { meter, logs, run } = setup([reply('{"ok":true}')]);
    const res = await run('https://jobs.test/1');
    const cost = (1_000 * 2 + 100 * 8) / M;
    expect(res.usd).toBeCloseTo(cost);
    expect((await meter.today()).byTask.unit_task?.calls).toBe(1);
    expect((await meter.jobCost('https://jobs.test/1'))?.usd).toBeCloseTo(cost);
    expect((logs.at(-1)?.data as { usd: number }).usd).toBeCloseTo(cost);
  });

  it('bills both requests of a repaired call, as one call', async () => {
    const { meter, run } = setup([reply('{"ok":"yes"}'), reply('{"ok":true}')]);
    await run();
    const t = await meter.today();
    expect(t.calls).toBe(1);
    expect(t.inputTokens).toBe(2_000);
  });

  it('bills a call that failed after the provider replied', async () => {
    const { meter, run } = setup([reply('nope'), reply('still nope')]);
    await expect(run()).rejects.toMatchObject({ kind: 'invalid_output' });
    expect((await meter.today()).inputTokens).toBe(2_000);
  });

  it('makes no request once the budget is spent', async () => {
    const { meter, fetch, run } = setup([]);
    await meter.setBudget({ dailyUsd: 0.1 });
    await meter.record({ task: 't', provider: 'openai', model: 'gpt-4.1', usage: { inputTokens: 50_000, outputTokens: 0 } }); // $0.10
    await expect(run()).rejects.toMatchObject({ kind: 'budget' });
    expect(fetch).not.toHaveBeenCalled();
  });
});
