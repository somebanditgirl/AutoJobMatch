import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createLlmRouter, type RouterDeps } from '../../src/background/llm/router';
import { LlmError } from '../../src/core/llm/errors';
import { backoffDelay, parseRetryAfter, MAX_DELAY_MS } from '../../src/core/llm/retry';
import type { LlmTask, ProviderConfig } from '../../src/core/llm/types';
import { createLogger, type LogEntry } from '../../src/shared/logger';

const KEY = 'test-key-not-real';
const OPENAI: ProviderConfig = { apiStyle: 'openai', endpoint: 'https://api.openai.test/v1/chat/completions', defaultModel: 'gpt-x' };
const ANTHROPIC: ProviderConfig = { apiStyle: 'anthropic', endpoint: 'https://api.anthropic.test/v1/messages' };

const TASK: LlmTask<z.ZodObject<{ score: z.ZodNumber; tags: z.ZodArray<z.ZodString> }>> = {
  id: 'unit_task',
  promptVersion: 3,
  tier: 'fast',
  schema: z.object({ score: z.number().min(0).max(100), tags: z.array(z.string()) }),
  maxTokens: 200,
  temperature: 0,
};
const MSGS = [{ role: 'user' as const, content: 'Score this job for ada@example.test' }];

const openaiReply = (content: string, extra: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 }, ...extra }), { status: 200 });
const errorReply = (status: number, body = '{"error":"x"}', headers: Record<string, string> = {}) => new Response(body, { status, headers });

function setup(responses: (Response | Error)[], over: Partial<RouterDeps> = {}) {
  const queue = [...responses];
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() => {
    const next = queue.shift();
    if (!next) throw new Error('unexpected extra request');
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
  const sleep = vi.fn<(ms: number) => Promise<void>>(() => Promise.resolve());
  const logs: LogEntry[] = [];
  const router = createLlmRouter({
    fetch,
    sleep,
    now: () => 1_000,
    random: () => 0.5,
    log: createLogger('test', { sinks: [(e) => { logs.push(e); }] }),
    ...over,
  });
  const body = (i: number) => JSON.parse(fetch.mock.calls[i]?.[1].body as string) as Record<string, unknown>;
  return { router, fetch, sleep, logs, body };
}

const run = (router: ReturnType<typeof setup>['router'], provider = 'openai', config = OPENAI, settings = {}) =>
  router.run({ task: TASK, messages: MSGS, settings: { provider, model: '', apiKey: KEY, ...settings }, config });

async function rejection(p: Promise<unknown>): Promise<LlmError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof LlmError) return e;
    throw e;
  }
  throw new Error('expected a rejection');
}

describe('llm router: validation', () => {
  it('returns schema-validated data with usage, model and prompt version', async () => {
    const { router, fetch, body } = setup([openaiReply('{"score":80,"tags":["go"]}')]);
    const res = await run(router);
    expect(res).toMatchObject({ data: { score: 80, tags: ['go'] }, task: 'unit_task', promptVersion: 3, provider: 'openai', model: 'gpt-x', requests: 1, repaired: false });
    expect(res.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
    expect(fetch).toHaveBeenCalledOnce();
    expect(body(0).response_format).toMatchObject({ type: 'json_schema', json_schema: { name: 'unit_task', strict: true } });
  });

  it('makes one repair retry with the issues, then succeeds', async () => {
    const { router, fetch, body } = setup([openaiReply('{"score":"high"}'), openaiReply('{"score":70,"tags":[]}')]);
    const res = await run(router);
    expect(res.data.score).toBe(70);
    expect(res.repaired).toBe(true);
    expect(res.usage).toEqual({ inputTokens: 20, outputTokens: 10 });
    expect(fetch).toHaveBeenCalledTimes(2);
    const msgs = body(1).messages as { role: string; content: string }[];
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(msgs[1]?.content).toBe('{"score":"high"}');
    expect(msgs[2]?.content).toMatch(/did not match the required JSON schema:\n- score: .*\n- tags: /);
  });

  it('fails with invalid_output after the repair also fails', async () => {
    const { router, fetch } = setup([openaiReply('not json'), openaiReply('{"score":500,"tags":[]}')]);
    const err = await rejection(run(router));
    expect(err.kind).toBe('invalid_output');
    expect(err.context.issues?.[0]).toMatch(/^score:/);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('does not repair a reply cut off at max_tokens', async () => {
    const { router, fetch } = setup([openaiReply('{"score":', { choices: [{ message: { content: '{"score":' }, finish_reason: 'length' }] })]);
    expect((await rejection(run(router))).kind).toBe('truncated');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('does not retry a refusal', async () => {
    const { router, fetch } = setup([new Response(JSON.stringify({ stop_reason: 'refusal', content: [] }), { status: 200 })]);
    expect((await rejection(run(router, 'anthropic', ANTHROPIC, { model: 'claude-opus-5-5' }))).kind).toBe('refusal');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('refuses to call without a key', async () => {
    const { router, fetch } = setup([]);
    expect((await rejection(run(router, 'openai', OPENAI, { apiKey: '' }))).kind).toBe('no_key');
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('llm router: transport', () => {
  it('retries 429 and 529 with jittered backoff, then succeeds', async () => {
    const { router, fetch, sleep } = setup([errorReply(429), errorReply(529), openaiReply('{"score":1,"tags":[]}')]);
    const res = await run(router);
    expect(res.requests).toBe(3);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([backoffDelay(1, () => 0.5), backoffDelay(2, () => 0.5)]);
  });

  it('honors a short retry-after', async () => {
    const { router, sleep } = setup([errorReply(429, '', { 'retry-after': '2' }), openaiReply('{"score":1,"tags":[]}')]);
    await run(router);
    expect(sleep).toHaveBeenCalledWith(2_000);
  });

  it('fails fast when retry-after is longer than the worker should wait', async () => {
    const { router, fetch, sleep } = setup([errorReply(429, '', { 'retry-after': '120' })]);
    const err = await rejection(run(router));
    expect(err.kind).toBe('rate_limited');
    expect(err.context.retryAfterS).toBe(120);
    expect(fetch).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
  });

  it('gives up after three attempts', async () => {
    const { router, fetch } = setup([errorReply(503), errorReply(503), errorReply(503)]);
    expect((await rejection(run(router))).kind).toBe('unavailable');
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each([400, 401, 403, 404])('never retries %i', async (status) => {
    const { router, fetch } = setup([errorReply(status, '{"error":"bad"}')]);
    const err = await rejection(run(router));
    expect(err.kind).toBe(status === 401 || status === 403 ? 'auth' : 'bad_request');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('retries a network error', async () => {
    const { router, fetch } = setup([new TypeError('Failed to fetch'), openaiReply('{"score":1,"tags":[]}')]);
    await run(router);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('reports network failure after the last attempt', async () => {
    const { router } = setup([new TypeError('x'), new TypeError('x'), new TypeError('x')]);
    expect((await rejection(run(router))).kind).toBe('network');
  });

  it('falls back to prompt mode once when the model rejects the format parameter', async () => {
    const { router, fetch, body } = setup([
      errorReply(400, '{"error":{"message":"response_format type json_schema is not supported by this model"}}'),
      openaiReply('{"score":2,"tags":[]}'),
    ]);
    const res = await run(router);
    expect(res.data.score).toBe(2);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(body(1)).not.toHaveProperty('response_format');
    expect(JSON.stringify(body(1).messages)).toContain('JSON Schema');
  });

  it('times out with an AbortController', async () => {
    vi.useFakeTimers();
    try {
      const fetch = vi.fn((_u: string, init: RequestInit) => new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => { reject(new DOMException('aborted', 'AbortError')); });
      }));
      const { router } = setup([], { fetch });
      const p = rejection(run(router));
      await vi.advanceTimersByTimeAsync(130_000);
      expect((await p).kind).toBe('timeout');
      expect(fetch).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('llm router: logging', () => {
  it('logs one summary per call, without the key, prompt or reply', async () => {
    const { router, logs } = setup([openaiReply('{"score":80,"tags":["secret-tag"]}')]);
    await run(router);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ level: 'info', scope: 'test.llm', message: 'llm call', data: { task: 'unit_task@3', provider: 'openai', requests: 1, inputTokens: 10, outputTokens: 5 } });
    const text = JSON.stringify(logs);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain('ada@example');
    expect(text).not.toContain('secret-tag');
  });

  it('logs a failure with its kind and status', async () => {
    const { router, logs } = setup([errorReply(401)]);
    await rejection(run(router));
    expect(logs.at(-1)).toMatchObject({ level: 'warn', message: 'llm call failed', data: { kind: 'auth', status: 401 } });
  });
});

describe('retry helpers', () => {
  it('full jitter stays under the capped exponential ceiling', () => {
    expect(backoffDelay(1, () => 0.999)).toBeLessThan(1_000);
    expect(backoffDelay(3, () => 0.999)).toBeLessThan(4_000);
    expect(backoffDelay(10, () => 0.999)).toBeLessThan(MAX_DELAY_MS);
    expect(backoffDelay(2, () => 0)).toBe(0);
  });

  it('parses retry-after seconds, HTTP dates and retry-after-ms', () => {
    const h = (o: Record<string, string>) => new Headers(o);
    expect(parseRetryAfter(h({ 'retry-after': '3' }), 0)).toBe(3_000);
    expect(parseRetryAfter(h({ 'retry-after-ms': '250' }), 0)).toBe(250);
    expect(parseRetryAfter(h({ 'retry-after': new Date(10_000).toUTCString() }), 4_000)).toBe(6_000);
    expect(parseRetryAfter(h({ 'retry-after': 'soon' }), 0)).toBeUndefined();
    expect(parseRetryAfter(h({}), 0)).toBeUndefined();
  });
});
