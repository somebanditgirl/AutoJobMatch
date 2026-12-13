// Gemini model IDs for the curated dropdown, and the IDs Google has shut
// down or deprecated. Checked against aistudio.google.com/docs/models on
// 2026-12-13. The ↻ button fetches the live list from /v1beta/models.
import type { ModelOption } from './anthropicModels';

/** Used when no model is set, or the saved one is retired. Has a free tier. */
export const GEMINI_DEFAULT_MODEL = 'gemini-3.8-flash';

export const GEMINI_MODELS: readonly ModelOption[] = [
  { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
  { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite' },
  { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
  { id: 'gemini-4-neon', name: 'Gemini 4 Neon' },
  { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
];

/**
 * IDs this extension shipped, or ↻ could have offered, that Google has shut
 * down (requests fail) or deprecated (requests are silently answered by a
 * different model). Saved settings that still name one move to the default
 * at read time, so the user sees which model actually answers.
 */
export const RETIRED_GEMINI_MODELS: ReadonlySet<string> = new Set([
  // Shut down.
  'gemini-2.0-flash',
  'gemini-2.0-flash-lite',
  'gemini-3-pro-preview',
  'gemini-3.1-flash-lite-preview',
  // Deprecated; Google reroutes them to other models.
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gemini-4-argon',
]);

/** Returns the default for an empty or retired ID, otherwise the ID unchanged. */
export function normalizeGeminiModel(id: unknown): string {
  if (typeof id !== 'string') return GEMINI_DEFAULT_MODEL;
  const trimmed = id.trim();
  if (!trimmed || RETIRED_GEMINI_MODELS.has(trimmed)) return GEMINI_DEFAULT_MODEL;
  return trimmed;
}
