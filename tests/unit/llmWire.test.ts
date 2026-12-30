import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PROVIDERS } from '../../aiService.js';
import { supportsStructuredOutput } from '../../src/core/llm/anthropicModels';
import { parseModelJson, toWireSchema } from '../../src/core/llm/schema';
import { DROPDOWN_SKIP, TASKS, dropdownTask, nullsToEmpty } from '../../src/core/llm/tasks';
import type { ProviderConfig } from '../../src/core/llm/types';
import { buildRequest, readResponse, rejectsStructuredOutput, withSchemaInstruction, type WireInput } from '../../src/core/llm/wire';

const P: Record<string, ProviderConfig> = PROVIDERS;
const KEY = 'test-key-not-real';
const SCHEMA = toWireSchema(z.object({ ok: z.boolean() }));
const MSGS = [{ role: 'user' as const, content: 'hi' }];

function input(provider: string, over: Partial<WireInput> = {}): WireInput {
  const config = P[provider];
  if (!config) throw new Error(provider);
  return {
    config, apiKey: KEY, model: config.defaultModel ?? 'm', messages: MSGS, maxTokens: 100, temperature: 0.2,
    tier: 'fast', mode: 'schema', schemaName: 'test_task', schema: SCHEMA, ...over,
  };
}

describe('toWireSchema', () => {
  it('requires every property, forbids extras, and drops constraints providers reject', () => {
    const s = toWireSchema(z.object({ a: z.string().max(5).default(''), n: z.number().min(0).max(100), o: z.string().optional(), l: z.array(z.string()).max(3) }));
    expect(s).toEqual({
      type: 'object',
      properties: { a: { type: 'string' }, n: { type: 'number' }, o: { type: 'string' }, l: { type: 'array', items: { type: 'string' } } },
      required: ['a', 'n', 'o', 'l'],
      additionalProperties: false,
    });
  });

  it('turns nullable types into anyOf and keeps enums', () => {
    const s = toWireSchema(z.object({ a: z.string().nullable(), e: z.enum(['x', 'y']) }));
    expect(s.properties).toEqual({ a: { anyOf: [{ type: 'string' }, { type: 'null' }] }, e: { type: 'string', enum: ['x', 'y'] } });
  });

  it('refuses a non-object top level', () => {
    expect(() => toWireSchema(z.array(z.string()))).toThrow(/object at the top level/);
  });

  it('converts every task schema, with no unsupported keywords anywhere', () => {
    for (const task of [...Object.values(TASKS), dropdownTask(['Yes', 'No'])]) {
      const json = JSON.stringify(toWireSchema(task.schema));
      expect(json, task.id).not.toMatch(/"(minLength|maxLength|minimum|maximum|minItems|maxItems|default|pattern|\$schema)"/);
      expect(json, task.id).not.toMatch(/"additionalProperties":true/);
    }
  });
});

describe('parseModelJson', () => {
  it('reads a bare object, a fenced block, or an object inside prose', () => {
    expect(parseModelJson('{"a":1}')).toEqual({ a: 1 });
    expect(parseModelJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseModelJson('Here you go: {"a":{"b":2}} hope that helps')).toEqual({ a: { b: 2 } });
  });

  it('throws SyntaxError when there is no JSON object', () => {
    expect(() => parseModelJson('sorry, no')).toThrow(SyntaxError);
    expect(() => parseModelJson('')).toThrow(SyntaxError);
  });
});

describe('tasks', () => {
  it('constrains a dropdown choice to the page options plus SKIP', () => {
    const t = dropdownTask(['Yes', 'No', 'Yes', ' ', 'SKIP']);
    expect(t.schema.safeParse({ choice: 'Yes' }).success).toBe(true);
    expect(t.schema.safeParse({ choice: DROPDOWN_SKIP }).success).toBe(true);
    expect(t.schema.safeParse({ choice: 'Maybe' }).success).toBe(false);
    expect(toWireSchema(t.schema).properties).toEqual({ choice: { type: 'string', enum: ['SKIP', 'Yes', 'No'] } });
  });

  it('fills absent resume fields with defaults and rejects a wrong shape', () => {
    const r = TASKS.parseResume.schema.parse({ name: 'A', skills: ['Go'] });
    expect(r.experience).toEqual([]);
    expect(r.email).toBe('');
    expect(TASKS.parseResume.schema.safeParse({ skills: 'Go' }).success).toBe(false);
  });

  it('analysis v2 reads the posting and gives no score of its own', () => {
    const base = { recommendations: [], insights: { strengths: '', gaps: '', keywords: [] } };
    const r = TASKS.analyzeJob.schema.parse({ ...base, job: { mustHaves: ['Go'] }, matchScore: 99 });
    expect(r).not.toHaveProperty('matchScore');
    expect(r.job).toMatchObject({ mustHaves: ['Go'], seniority: 'unknown', minYears: null, sponsorship: 'unknown' });
    expect(TASKS.analyzeJob.schema.safeParse({ ...base, job: { seniority: 'wizard' } }).success).toBe(false);
    expect(TASKS.analyzeJob.promptVersion).toBe(2);
  });

  it('nullsToEmpty replaces nulls at any depth', () => {
    expect(nullsToEmpty({ a: null, b: [{ c: null, d: 1 }], e: 'x' })).toEqual({ a: '', b: [{ c: '', d: 1 }], e: 'x' });
  });

  it('has unique ids', () => {
    const ids = Object.values(TASKS).map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('buildRequest', () => {
  it('Anthropic: native json_schema output, tier effort, no temperature, key in a header', () => {
    const req = buildRequest(input('anthropic', { model: 'claude-opus-5-5' }));
    expect(req.mode).toBe('schema');
    expect(req.url).toBe('https://api.anthropic.com/v1/messages');
    expect(req.headers['x-api-key']).toBe(KEY);
    expect(req.body).not.toHaveProperty('temperature');
    expect(req.body).not.toHaveProperty('tool_choice'); // forced tool use 400s on Opus 5.5
    expect(req.body.output_config).toEqual({ effort: 'low', format: { type: 'json_schema', schema: SCHEMA } });
    expect(req.body.max_tokens).toBe(4096);
    expect(req.body.messages).toEqual(MSGS);
    expect(req.body.fallbacks).toBe('default');
    expect(req.headers['anthropic-beta']).toBe('server-side-fallback-2026-07-01');
  });

  it('Anthropic: the reasoning tier uses medium effort; retired models move to the default', () => {
    const req = buildRequest(input('anthropic', { model: 'claude-sonnet-4-20250514', tier: 'reasoning' }));
    expect(req.body.model).toBe('claude-opus-5-5');
    expect((req.body.output_config as { effort: string }).effort).toBe('medium');
  });

  it('Anthropic: a model without structured outputs gets the schema in the prompt', () => {
    expect(supportsStructuredOutput('claude-3-5-haiku-20241022')).toBe(false);
    const req = buildRequest(input('anthropic', { model: 'claude-3-5-haiku-20241022' }));
    expect(req.mode).toBe('prompt');
    expect(req.body).not.toHaveProperty('output_config');
    expect(JSON.stringify(req.body.messages)).toContain('JSON Schema');
  });

  it('Anthropic: no fallback on a model without server-side fallback', () => {
    const req = buildRequest(input('anthropic', { model: 'claude-haiku-5-5' }));
    expect(req.body).not.toHaveProperty('fallbacks');
    expect(req.headers).not.toHaveProperty('anthropic-beta');
  });

  it('OpenAI: strict json_schema response_format', () => {
    const req = buildRequest(input('openai'));
    expect(req.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(req.body.response_format).toEqual({ type: 'json_schema', json_schema: { name: 'test_task', schema: SCHEMA, strict: true } });
    expect(req.body.temperature).toBe(0.2);
  });

  it('OpenAI-compatible JSON mode puts the schema in the prompt', () => {
    const req = buildRequest(input('groq', { mode: 'json_object' }));
    expect(req.body.response_format).toEqual({ type: 'json_object' });
    expect(JSON.stringify(req.body.messages)).toContain('JSON Schema');
  });

  it('OpenRouter keeps its extra headers; prompt mode sends no response_format', () => {
    const req = buildRequest(input('openrouter', { mode: 'prompt' }));
    expect(req.headers['X-Title']).toBeTruthy();
    expect(req.body).not.toHaveProperty('response_format');
  });

  it('Gemini: responseJsonSchema in generationConfig, assistant → model', () => {
    const req = buildRequest(input('gemini', { messages: [...MSGS, { role: 'assistant', content: 'x' }, { role: 'user', content: 'y' }] }));
    const body = req.body as { generationConfig: Record<string, unknown>; contents: { role: string }[] };
    expect(body.generationConfig).toMatchObject({ responseMimeType: 'application/json', responseJsonSchema: SCHEMA, maxOutputTokens: 100 });
    expect(body.contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
  });

  it('Cohere: json_object with a schema', () => {
    const req = buildRequest(input('cohere'));
    expect(req.body.response_format).toEqual({ type: 'json_object', schema: SCHEMA });
  });

  it('never puts the key in the URL or body', () => {
    for (const id of Object.keys(P)) {
      const req = buildRequest(input(id));
      expect(req.url, id).not.toContain(KEY);
      expect(JSON.stringify(req.body), id).not.toContain(KEY);
    }
  });
});

describe('withSchemaInstruction', () => {
  it('appends to the last user message without changing the input', () => {
    const msgs = [{ role: 'user' as const, content: 'a' }, { role: 'assistant' as const, content: 'b' }, { role: 'user' as const, content: 'c' }];
    const out = withSchemaInstruction(msgs, SCHEMA);
    expect(out[2]?.content).toMatch(/^c\n\nReply with only a JSON object/);
    expect(out[0]?.content).toBe('a');
    expect(msgs[2]?.content).toBe('c');
  });
});

describe('readResponse', () => {
  it('Anthropic: skips thinking, maps refusal and max_tokens, sums cache tokens', () => {
    const r = readResponse('anthropic', {
      stop_reason: 'end_turn',
      content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '{"ok":true}' }],
      usage: { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 7 },
    });
    expect(r).toEqual({ text: '{"ok":true}', stop: 'end', usage: { inputTokens: 15, outputTokens: 7 } });
    expect(readResponse('anthropic', { stop_reason: 'refusal', content: [] }).stop).toBe('refusal');
    expect(readResponse('anthropic', { stop_reason: 'max_tokens', content: [] }).stop).toBe('max_tokens');
  });

  it('OpenAI: content, refusal, length', () => {
    expect(readResponse('openai', { choices: [{ message: { content: '{}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } }))
      .toEqual({ text: '{}', stop: 'end', usage: { inputTokens: 3, outputTokens: 2 } });
    expect(readResponse('openai', { choices: [{ message: { refusal: 'no' } }] }).stop).toBe('refusal');
    expect(readResponse('openai', { choices: [{ message: { content: '{' }, finish_reason: 'length' }] }).stop).toBe('max_tokens');
  });

  it('Gemini: skips thought parts, counts thinking tokens, maps safety blocks', () => {
    const r = readResponse('gemini', {
      candidates: [{ content: { parts: [{ text: 'thinking…', thought: true }, { text: '{}' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, thoughtsTokenCount: 3 },
    });
    expect(r).toEqual({ text: '{}', stop: 'end', usage: { inputTokens: 4, outputTokens: 5 } });
    expect(readResponse('gemini', { candidates: [{ finishReason: 'SAFETY' }] }).stop).toBe('refusal');
    expect(readResponse('gemini', { promptFeedback: { blockReason: 'OTHER' } }).stop).toBe('refusal');
  });

  it('Cohere: joins content blocks and reads token usage', () => {
    expect(readResponse('cohere', { message: { content: [{ text: '{"a"' }, { text: ':1}' }] }, usage: { tokens: { input_tokens: 1, output_tokens: 2 } } }))
      .toEqual({ text: '{"a":1}', stop: 'end', usage: { inputTokens: 1, outputTokens: 2 } });
  });

  it('survives garbage', () => {
    for (const style of ['anthropic', 'openai', 'gemini', 'cohere'] as const) {
      expect(readResponse(style, null).text).toBe('');
      expect(readResponse(style, { content: 5, choices: 'x', candidates: {} }).text).toBe('');
    }
  });
});

describe('rejectsStructuredOutput', () => {
  it('recognizes a 400 about the format parameter only', () => {
    expect(rejectsStructuredOutput(400, '{"error":{"message":"response_format json_schema is not supported for this model"}}')).toBe(true);
    expect(rejectsStructuredOutput(400, 'messages: field required')).toBe(false);
    expect(rejectsStructuredOutput(500, 'response_format')).toBe(false);
  });
});
