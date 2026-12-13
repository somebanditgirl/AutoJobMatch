// Per-provider HTTP request builders and response readers (P1.4). Pure: no
// fetch, no clock, so every provider's request shape is unit-tested.
//
// Keys go in headers only, never the URL or body (Hard Rule 7).
import {
  normalizeAnthropicModel,
  supportsEffort,
  supportsServerFallback,
  supportsStructuredOutput,
} from './anthropicModels';
import type { ApiStyle, ChatMessage, ProviderConfig, StructuredMode, Tier, Usage } from './types';
import { TIERS } from './config';
import { OLLAMA_NUM_CTX } from './ollama';

/** Floor for Anthropic max_tokens, so thinking can't use up a small answer budget. */
export const ANTHROPIC_MIN_MAX_TOKENS = 4096;

export interface WireInput {
  config: ProviderConfig;
  apiKey: string;
  model: string;
  messages: readonly ChatMessage[];
  maxTokens: number;
  temperature: number;
  tier: Tier;
  mode: StructuredMode;
  /** Name for the output schema, e.g. "job_analysis". */
  schemaName: string;
  schema: Record<string, unknown>;
}

export interface WireRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  /** The mode actually used (a model without native support falls back to prompt). */
  mode: StructuredMode;
}

export type StopKind = 'end' | 'max_tokens' | 'refusal';

export interface WireResponse {
  text: string;
  stop: StopKind;
  usage: Usage;
}

/** Appends the schema to the last user message, for JSON mode and prompt mode. */
export function withSchemaInstruction(messages: readonly ChatMessage[], schema: Record<string, unknown>): ChatMessage[] {
  const out = messages.map((m) => ({ ...m }));
  const note = `\n\nReply with only a JSON object, and no other text, that matches this JSON Schema:\n${JSON.stringify(schema)}`;
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i];
    if (m?.role === 'user') {
      m.content += note;
      return out;
    }
  }
  out.push({ role: 'user', content: note.trim() });
  return out;
}

function anthropicRequest(input: WireInput): WireRequest {
  const model = normalizeAnthropicModel(input.model);
  const mode: StructuredMode = input.mode === 'schema' && supportsStructuredOutput(model) ? 'schema' : 'prompt';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-api-key': input.apiKey,
    'anthropic-version': '2023-06-01',
    // Required for direct calls from an extension origin.
    'anthropic-dangerous-direct-browser-access': 'true',
  };
  // Current Claude models reject temperature, so it is never sent.
  const body: Record<string, unknown> = {
    model,
    max_tokens: Math.max(input.maxTokens, ANTHROPIC_MIN_MAX_TOKENS),
    messages: mode === 'schema' ? input.messages : withSchemaInstruction(input.messages, input.schema),
  };
  const outputConfig: Record<string, unknown> = {};
  if (supportsEffort(model)) outputConfig.effort = TIERS[input.tier].anthropicEffort;
  if (mode === 'schema') outputConfig.format = { type: 'json_schema', schema: input.schema };
  if (Object.keys(outputConfig).length) body.output_config = outputConfig;
  // On a safety decline, Anthropic re-runs the request on a fallback Claude model.
  if (supportsServerFallback(model)) {
    headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
    body.fallbacks = 'default';
  }
  return { url: input.config.endpoint, headers, body, mode };
}

function openaiRequest(input: WireInput): WireRequest {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${input.apiKey}`,
    ...input.config.extraHeaders,
  };
  const body: Record<string, unknown> = {
    model: input.model,
    max_tokens: input.maxTokens,
    temperature: input.temperature,
    messages: input.mode === 'schema' ? input.messages : withSchemaInstruction(input.messages, input.schema),
  };
  if (input.mode === 'schema') {
    body.response_format = { type: 'json_schema', json_schema: { name: input.schemaName, schema: input.schema, strict: true } };
  } else if (input.mode === 'json_object') {
    body.response_format = { type: 'json_object' };
  }
  return { url: input.config.endpoint, headers, body, mode: input.mode };
}

function geminiRequest(input: WireInput): WireRequest {
  const messages = input.mode === 'schema' ? input.messages : withSchemaInstruction(input.messages, input.schema);
  const generationConfig: Record<string, unknown> = { temperature: input.temperature, maxOutputTokens: input.maxTokens };
  if (input.mode !== 'prompt') generationConfig.responseMimeType = 'application/json';
  if (input.mode === 'schema') generationConfig.responseJsonSchema = input.schema;
  return {
    // The model is in the path; the key is in a header, never the URL.
    url: `${input.config.endpoint}/${encodeURIComponent(input.model)}:generateContent`,
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': input.apiKey },
    body: {
      contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig,
    },
    mode: input.mode,
  };
}

function cohereRequest(input: WireInput): WireRequest {
  const body: Record<string, unknown> = {
    model: input.model,
    messages: input.mode === 'schema' ? input.messages : withSchemaInstruction(input.messages, input.schema),
    temperature: input.temperature,
    max_tokens: input.maxTokens,
  };
  if (input.mode === 'schema') body.response_format = { type: 'json_object', schema: input.schema };
  else if (input.mode === 'json_object') body.response_format = { type: 'json_object' };
  return {
    url: input.config.endpoint,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${input.apiKey}` },
    body,
    mode: input.mode,
  };
}

function ollamaRequest(input: WireInput): WireRequest {
  const body: Record<string, unknown> = {
    model: input.model,
    messages: input.mode === 'schema' ? input.messages : withSchemaInstruction(input.messages, input.schema),
    stream: false,
    options: { temperature: input.temperature, num_predict: input.maxTokens, num_ctx: OLLAMA_NUM_CTX },
  };
  if (input.mode === 'schema') body.format = input.schema;
  else if (input.mode === 'json_object') body.format = 'json';
  // Local server: no key, no auth header.
  return { url: input.config.endpoint, headers: { 'Content-Type': 'application/json' }, body, mode: input.mode };
}

const BUILDERS: Record<ApiStyle, (input: WireInput) => WireRequest> = {
  anthropic: anthropicRequest,
  openai: openaiRequest,
  gemini: geminiRequest,
  cohere: cohereRequest,
  ollama: ollamaRequest,
};

export function buildRequest(input: WireInput): WireRequest {
  return BUILDERS[input.config.apiStyle](input);
}

// ── Readers ───────────────────────────────────────────────────────────────
// Each takes the parsed JSON body of a 2xx response. Shapes are untrusted,
// so every access is defensive.

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function readAnthropic(data: Obj): WireResponse {
  const text = arr(data.content)
    .map(obj)
    .filter((b) => b.type === 'text')
    .map((b) => str(b.text))
    .join('');
  const u = obj(data.usage);
  const stop: StopKind = data.stop_reason === 'refusal' ? 'refusal' : data.stop_reason === 'max_tokens' ? 'max_tokens' : 'end';
  return { text, stop, usage: { inputTokens: num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens), outputTokens: num(u.output_tokens) } };
}

function readOpenai(data: Obj): WireResponse {
  const choice = obj(arr(data.choices)[0]);
  const message = obj(choice.message);
  const u = obj(data.usage);
  const usage = { inputTokens: num(u.prompt_tokens), outputTokens: num(u.completion_tokens) };
  if (str(message.refusal)) return { text: '', stop: 'refusal', usage };
  const stop: StopKind = choice.finish_reason === 'length' ? 'max_tokens' : choice.finish_reason === 'content_filter' ? 'refusal' : 'end';
  return { text: str(message.content), stop, usage };
}

const GEMINI_BLOCKED = new Set(['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII']);

function readGemini(data: Obj): WireResponse {
  const cand = obj(arr(data.candidates)[0]);
  const text = arr(obj(cand.content).parts)
    .map(obj)
    .filter((p) => p.thought !== true)
    .map((p) => str(p.text))
    .join('');
  const u = obj(data.usageMetadata);
  const usage = { inputTokens: num(u.promptTokenCount), outputTokens: num(u.candidatesTokenCount) + num(u.thoughtsTokenCount) };
  const reason = str(cand.finishReason);
  const blocked = Boolean(obj(data.promptFeedback).blockReason) || GEMINI_BLOCKED.has(reason);
  const stop: StopKind = blocked ? 'refusal' : reason === 'MAX_TOKENS' ? 'max_tokens' : 'end';
  return { text, stop, usage };
}

function readCohere(data: Obj): WireResponse {
  const content = obj(data.message).content;
  const text = Array.isArray(content) ? content.map((c) => str(obj(c).text)).join('') : str(content);
  const u = obj(data.usage);
  const tokens = obj(u.tokens);
  const billed = obj(u.billed_units);
  const usage = {
    inputTokens: num(tokens.input_tokens) || num(billed.input_tokens),
    outputTokens: num(tokens.output_tokens) || num(billed.output_tokens),
  };
  const stop: StopKind = data.finish_reason === 'MAX_TOKENS' ? 'max_tokens' : 'end';
  return { text, stop, usage };
}

function readOllama(data: Obj): WireResponse {
  // Thinking models put their reasoning in message.thinking; the answer is content.
  const text = str(obj(data.message).content);
  const usage = { inputTokens: num(data.prompt_eval_count), outputTokens: num(data.eval_count) };
  return { text, stop: data.done_reason === 'length' ? 'max_tokens' : 'end', usage };
}

const READERS: Record<ApiStyle, (data: Obj) => WireResponse> = {
  anthropic: readAnthropic,
  openai: readOpenai,
  gemini: readGemini,
  cohere: readCohere,
  ollama: readOllama,
};

export function readResponse(style: ApiStyle, data: unknown): WireResponse {
  return READERS[style](obj(data));
}

/**
 * True when a 400/422 body says the structured-output parameter itself was
 * rejected (an unsupported model), so the call can be retried in prompt mode.
 */
export function rejectsStructuredOutput(status: number, body: string): boolean {
  if (status !== 400 && status !== 422) return false;
  return /response_format|json_schema|json_object|responseJsonSchema|responseMimeType|output_config|structured output|invalid format|json schema/i.test(body);
}
