// Router configuration (P1.4). Model IDs and per-provider capabilities live
// here, never in call sites (AGENTS §5.4).
import type { StructuredMode, Tier } from './types';

export interface TierConfig {
  /** Anthropic `output_config.effort`, on models that accept it. */
  anthropicEffort: 'low' | 'medium' | 'high';
  timeoutMs: number;
}

export const TIERS: Record<Tier, TierConfig> = {
  // Extraction and classification: short, deterministic, latency-sensitive.
  fast: { anthropicEffort: 'low', timeoutMs: 120_000 },
  // Tailoring and answers: worth a little more thinking.
  reasoning: { anthropicEffort: 'medium', timeoutMs: 150_000 },
};

/**
 * The model for a tier. Both tiers use the model the user picked today; a
 * per-tier override (for example a cheaper fast model) lands with the budget
 * settings. Kept as a function so call sites never name a model.
 */
export function modelForTier(_tier: Tier, chosenModel: string, providerDefault?: string): string {
  return chosenModel.trim() || providerDefault || '';
}

/**
 * How each provider is asked for JSON. "schema" only where the provider's
 * native constrained output works across the models we list; JSON mode where
 * it is widely supported but schemas are per-model; the rest get the schema
 * in the prompt. A provider that rejects the parameter for a particular
 * model (HTTP 400) is retried once in prompt mode, so a wrong guess here
 * costs one request, not a failure. Every mode is Zod-validated.
 */
export const STRUCTURED_MODE: Record<string, StructuredMode> = {
  anthropic: 'schema', // output_config.format (forced tool_choice 400s on Opus 5.5 / Sonnet 5.5)
  openai: 'schema', // response_format json_schema, strict
  gemini: 'schema', // generationConfig.responseJsonSchema
  cohere: 'schema', // response_format json_object + schema
  mistral: 'schema', // response_format json_schema
  groq: 'json_object', // json_schema only on some models
  cerebras: 'json_object',
  together: 'json_object',
  deepseek: 'json_object', // JSON mode only
  openrouter: 'prompt', // depends on the routed model
  ollama: 'schema', // `format` takes a JSON Schema
};

export function structuredModeFor(provider: string): StructuredMode {
  return STRUCTURED_MODE[provider] ?? 'prompt';
}
