// Shared types for the LLM router (P1.4, AGENTS §5.4).
import type { z } from 'zod';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/**
 * fast: extraction and classification. reasoning: tailoring, screening
 * answers, interview follow-ups. Tiers set effort, token budget and timeout;
 * see config.ts.
 */
export type Tier = 'fast' | 'reasoning';

export type ApiStyle = 'anthropic' | 'openai' | 'gemini' | 'cohere' | 'ollama';

/**
 * How a provider is asked for JSON:
 * - schema: native constrained output against the task's JSON Schema
 * - json_object: JSON mode; the schema is written into the prompt
 * - prompt: no output parameter; the schema is written into the prompt
 * Every mode is validated with Zod afterwards.
 */
export type StructuredMode = 'schema' | 'json_object' | 'prompt';

/** The parts of an aiService.js PROVIDERS entry the router needs. */
export interface ProviderConfig {
  apiStyle: ApiStyle;
  endpoint: string;
  defaultModel?: string;
  extraHeaders?: Record<string, string>;
  /** True for local providers (Ollama) that take no API key. */
  noKey?: boolean;
}

/**
 * One kind of LLM call. Every call has a Zod schema (AGENTS §5.4) and a
 * versioned prompt; artifacts record `id@promptVersion` and the model.
 */
export interface LlmTask<S extends z.ZodType = z.ZodType> {
  id: string;
  /** Bump whenever the prompt builder or the schema changes. */
  promptVersion: number;
  tier: Tier;
  schema: S;
  /** Upper bound on output tokens (Anthropic raises it to fit thinking). */
  maxTokens: number;
  /** Ignored by providers that reject sampling parameters (current Claude models). */
  temperature: number;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface LlmResult<T> {
  data: T;
  task: string;
  promptVersion: number;
  provider: string;
  model: string;
  usage: Usage;
  /** HTTP requests made, including transport retries and the repair retry. */
  requests: number;
  repaired: boolean;
  /** USD cost when metered and the model has a known price; otherwise null. */
  usd: number | null;
  ms: number;
}
