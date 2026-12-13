import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { PROVIDERS, listProviderModels } from '../../aiService.js';
import { createLlmRouter } from '../../src/background/llm/router';
import { LlmError } from '../../src/core/llm/errors';
import { OLLAMA_HOST_PERMISSIONS, OLLAMA_NUM_CTX, ollamaError, ollamaListError, parseOllamaModels } from '../../src/core/llm/ollama';
import { toWireSchema } from '../../src/core/llm/schema';
import type { LlmTask } from '../../src/core/llm/types';
import { buildRequest, readResponse } from '../../src/core/llm/wire';
import { createLogger } from '../../src/shared/logger';

const OLLAMA = PROVIDERS.ollama;
if (!OLLAMA) throw new Error('ollama provider missing');
const ORIGIN = 'chrome-extension://abcdefghijklmnop';
const SCHEMA = toWireSchema(z.object({ ok: z.boolean() }));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Ollama provider', () => {
  it('is local, keyless, and asks only for localhost access', () => {
    expect(OLLAMA.endpoint).toBe('http://localhost:11434/api/chat');
    expect(OLLAMA.noKey).toBe(true);
    expect(OLLAMA_HOST_PERMISSIONS).toEqual(['http://localhost/*', 'http://127.0.0.1/*']);
  });

  it('sends the schema as `format`, no stream, a context window, and no auth header', () => {
    const req = buildRequest({
      config: OLLAMA, apiKey: '', model: 'qwen3', messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 500, temperature: 0, tier: 'fast', mode: 'schema', schemaName: 't', schema: SCHEMA,
    });
    expect(req.url).toBe('http://localhost:11434/api/chat');
    expect(req.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(req.body).toEqual({
      model: 'qwen3', messages: [{ role: 'user', content: 'hi' }], stream: false, format: SCHEMA,
      options: { temperature: 0, num_predict: 500, num_ctx: OLLAMA_NUM_CTX },
    });
  });

  it('reads content (not thinking), length stops and token counts', () => {
    expect(readResponse('ollama', { message: { content: '{"ok":true}', thinking: 'hmm' }, done_reason: 'stop', prompt_eval_count: 12, eval_count: 3 }))
      .toEqual({ text: '{"ok":true}', stop: 'end', usage: { inputTokens: 12, outputTokens: 3 } });
    expect(readResponse('ollama', { message: { content: '{' }, done_reason: 'length' }).stop).toBe('max_tokens');
  });

  it('runs through the router without an API key', async () => {
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(new Response(JSON.stringify({ message: { content: '{"ok":true}' }, done_reason: 'stop', prompt_eval_count: 5, eval_count: 2 }), { status: 200 })));
    const router = createLlmRouter({ fetch, sleep: () => Promise.resolve(), now: () => 0, random: () => 0, log: createLogger('t', { sinks: [] }) });
    const task: LlmTask<z.ZodObject<{ ok: z.ZodBoolean }>> = { id: 't', promptVersion: 1, tier: 'fast', schema: z.object({ ok: z.boolean() }), maxTokens: 100, temperature: 0 };
    const res = await router.run({ task, messages: [{ role: 'user', content: 'x' }], settings: { provider: 'ollama', model: '', apiKey: '' }, config: OLLAMA });
    expect(res.data.ok).toBe(true);
    expect(res.model).toBe('llama3.2');
    expect(res.usage).toEqual({ inputTokens: 5, outputTokens: 2 });
  });
});

describe('Ollama diagnostics', () => {
  it('explains OLLAMA_ORIGINS on a 403, with this extension’s origin', () => {
    const e = ollamaError(new LlmError('auth', { status: 403 }), 'qwen3', ORIGIN) as Error;
    expect(e.message).toContain(`OLLAMA_ORIGINS=${ORIGIN} ollama serve`);
    expect(e.message).toContain('launchctl setenv OLLAMA_ORIGINS');
    expect(e.message).not.toMatch(/API key/);
  });

  it('suggests ollama pull for a missing model', () => {
    expect((ollamaError(new LlmError('bad_request', { status: 404 }), 'qwen3', ORIGIN) as Error).message).toContain('ollama pull qwen3');
  });

  it('says Ollama is not running on a network error, and explains timeouts', () => {
    expect((ollamaError(new LlmError('network'), 'm', ORIGIN) as Error).message).toMatch(/Can’t reach Ollama.*ollama serve/);
    expect((ollamaError(new LlmError('timeout'), 'm', ORIGIN) as Error).message).toMatch(/too long/);
  });

  it('leaves other errors alone', () => {
    const budget = new LlmError('budget');
    expect(ollamaError(budget, 'm', ORIGIN)).toBe(budget);
    const plain = new Error('x');
    expect(ollamaError(plain, 'm', ORIGIN)).toBe(plain);
  });

  it('gives the same help when listing models', () => {
    expect(ollamaListError(403, ORIGIN).message).toContain('OLLAMA_ORIGINS');
    expect(ollamaListError(undefined, ORIGIN).message).toMatch(/Can’t reach Ollama/);
  });
});

describe('Ollama model listing', () => {
  it('parses /api/tags', () => {
    expect(parseOllamaModels({ models: [{ name: 'qwen3:8b' }, { name: '' }, { nope: 1 }, { name: 'llama3.2:latest' }] }))
      .toEqual([{ id: 'qwen3:8b', name: 'qwen3:8b' }, { id: 'llama3.2:latest', name: 'llama3.2:latest' }]);
    expect(parseOllamaModels(null)).toEqual([]);
  });

  it('lists installed models without a key', async () => {
    const fetch = vi.fn<(url: string) => Promise<Response>>(() => Promise.resolve(new Response(JSON.stringify({ models: [{ name: 'gemma3' }] }), { status: 200 })));
    vi.stubGlobal('fetch', fetch);
    expect(await listProviderModels('ollama', '')).toEqual([{ id: 'gemma3', name: 'gemma3' }]);
    expect(fetch.mock.calls[0]?.[0]).toBe('http://localhost:11434/api/tags');
  });

  it('explains a 403 and a refused connection', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('', { status: 403 }))));
    await expect(listProviderModels('ollama', '')).rejects.toThrow(/OLLAMA_ORIGINS/);
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));
    await expect(listProviderModels('ollama', '')).rejects.toThrow(/Can’t reach Ollama/);
  });
});
