// Claude model IDs and the per-model request rules the Anthropic adapter in
// aiService.js needs. Pure data and functions, so they can be unit-tested and
// reused by the P1 LLM router.

export interface ModelOption {
  id: string;
  name: string;
}

/** Used when no model is set, or the saved one has been retired. */
export const ANTHROPIC_DEFAULT_MODEL = 'claude-opus-5-5';

/** The curated dropdown list. The ↻ button fetches the live list from /v1/models. */
export const ANTHROPIC_MODELS: readonly ModelOption[] = [
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' },
];

/**
 * IDs this extension used to ship that the API no longer serves (404). Saved
 * settings that still name one are moved to the default at read time.
 */
export const RETIRED_ANTHROPIC_MODELS: ReadonlySet<string> = new Set([
  'claude-sonnet-4-20250514',
  'claude-opus-4-20250514',
]);

/** Returns the default for an empty or retired ID, otherwise the ID unchanged. */
export function normalizeAnthropicModel(id: unknown): string {
  if (typeof id !== 'string') return ANTHROPIC_DEFAULT_MODEL;
  const trimmed = id.trim();
  if (!trimmed || RETIRED_ANTHROPIC_MODELS.has(trimmed)) return ANTHROPIC_DEFAULT_MODEL;
  return trimmed;
}

/**
 * Models that accept the server-side refusal fallback
 * (`anthropic-beta: server-side-fallback-2026-07-01` + `fallbacks: "default"`).
 */
const SERVER_FALLBACK_MODELS: ReadonlySet<string> = new Set([
  'claude-opus-5-5',
  'claude-sonnet-5-5',
  'claude-fable-5-2',
  'claude-fable-5-1',
  'claude-opus-5',
]);

export function supportsServerFallback(id: string): boolean {
  return SERVER_FALLBACK_MODELS.has(id);
}

/**
 * Models that accept `output_config.effort`: Opus 4.5 and later, Sonnet 4.6
 * and later, Haiku 5 and later, and the Fable / Mythos families. Older models,
 * Haiku 4.5 and Sonnet 4.5 among them, reject the field.
 */
export function supportsEffort(id: string): boolean {
  return /^claude-(opus-(4-[5-9]|[5-9])|sonnet-(4-[6-9]|[5-9])|haiku-[5-9]|fable-|mythos-)/.test(id);
}

/**
 * Models that accept structured outputs (`output_config.format`): Opus 4.5
 * and later, Sonnet 4.6 and later, Haiku 4.5 and later, and the Fable /
 * Mythos families. Others get the schema in the prompt instead.
 */
export function supportsStructuredOutput(id: string): boolean {
  return /^claude-(opus-(4-[5-9]|[5-9])|sonnet-(4-[6-9]|[5-9])|haiku-(4-5|[5-9])|fable-|mythos-)/.test(id);
}
