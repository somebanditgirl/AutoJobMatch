import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildAnthropicRequest, callAI, readAnthropicText } from '../../aiService.js';

const KEY = 'sk-ant-TEST';
const MSGS = [{ role: 'user', content: 'hi' }];

function stubFetch(body, status = 200) {
  const fetchMock = vi.fn(() =>
    Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('buildAnthropicRequest', () => {
  it('never sends temperature, which current Claude models reject', () => {
    const { body } = buildAnthropicRequest(KEY, MSGS, { model: 'claude-opus-5-5', temperature: 0.3, maxTokens: 4096 });
    expect(body).not.toHaveProperty('temperature');
  });

  it('sets low effort and the server-side fallback on Opus 5.5', () => {
    const { headers, body } = buildAnthropicRequest(KEY, MSGS, { model: 'claude-opus-5-5', maxTokens: 4096 });
    expect(body.output_config).toEqual({ effort: 'low' });
    expect(body.fallbacks).toBe('default');
    expect(headers['anthropic-beta']).toBe('server-side-fallback-2026-07-01');
    expect(headers['x-api-key']).toBe(KEY);
  });

  it('sends no fallback on a model without server-side fallback', () => {
    const { headers, body } = buildAnthropicRequest(KEY, MSGS, { model: 'claude-haiku-5-5', maxTokens: 4096 });
    expect(body).not.toHaveProperty('fallbacks');
    expect(headers).not.toHaveProperty('anthropic-beta');
    expect(body.output_config).toEqual({ effort: 'low' });
  });

  it('sends no effort to a model that rejects it', () => {
    const { body } = buildAnthropicRequest(KEY, MSGS, { model: 'claude-haiku-4-5-20251001', maxTokens: 4096 });
    expect(body).not.toHaveProperty('output_config');
  });

  it('replaces a retired model with the default', () => {
    const { body } = buildAnthropicRequest(KEY, MSGS, { model: 'claude-sonnet-4-20250514', maxTokens: 4096 });
    expect(body.model).toBe('claude-opus-5-5');
  });

  it('raises small token budgets so thinking cannot use them up', () => {
    expect(buildAnthropicRequest(KEY, MSGS, { model: 'claude-opus-5-5', maxTokens: 100 }).body.max_tokens).toBe(4096);
    expect(buildAnthropicRequest(KEY, MSGS, { model: 'claude-opus-5-5', maxTokens: 8000 }).body.max_tokens).toBe(8000);
  });
});

describe('readAnthropicText', () => {
  it('skips thinking blocks and returns the text', () => {
    const data = { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '{"ok":true}' }] };
    expect(readAnthropicText(data)).toBe('{"ok":true}');
  });

  it('throws on a refusal', () => {
    expect(() => readAnthropicText({ stop_reason: 'refusal', content: [] })).toThrow(/declined/);
  });

  it('throws when the answer was cut off before any text', () => {
    expect(() => readAnthropicText({ stop_reason: 'max_tokens', content: [{ type: 'thinking', thinking: '' }] })).toThrow(/cut off/);
  });
});

describe('callAI with Anthropic', () => {
  it('posts the built request and returns the text block', async () => {
    const fetchMock = stubFetch({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'hello' }] });
    const out = await callAI('anthropic', KEY, MSGS, { model: 'claude-opus-5-5', temperature: 0, maxTokens: 100 });
    expect(out).toBe('hello');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    const body = JSON.parse(init.body);
    expect(body.model).toBe('claude-opus-5-5');
    expect(body).not.toHaveProperty('temperature');
  });

  it('does not retry a refusal', async () => {
    const fetchMock = stubFetch({ stop_reason: 'refusal', content: [] });
    await expect(callAI('anthropic', KEY, MSGS, { model: 'claude-opus-5-5' })).rejects.toThrow(/declined/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
