import { describe, expect, it } from 'vitest';
import { PROVIDERS } from '../../aiService.js';
import { GEMINI_DEFAULT_MODEL, GEMINI_MODELS, RETIRED_GEMINI_MODELS, normalizeGeminiModel } from '../../src/core/llm/geminiModels';

describe('Gemini model list', () => {
  it('defaults to a model in the curated list, and lists no retired model', () => {
    expect(GEMINI_DEFAULT_MODEL).toBe('gemini-3.8-flash');
    expect(GEMINI_MODELS.map((m) => m.id)).toContain(GEMINI_DEFAULT_MODEL);
    for (const m of GEMINI_MODELS) expect(RETIRED_GEMINI_MODELS.has(m.id), m.id).toBe(false);
  });

  it('is what the provider offers', () => {
    expect(PROVIDERS.gemini?.defaultModel).toBe(GEMINI_DEFAULT_MODEL);
    expect(PROVIDERS.gemini?.models).toEqual(GEMINI_MODELS);
  });
});

describe('normalizeGeminiModel', () => {
  it('moves shut-down and deprecated IDs to the default', () => {
    for (const id of ['gemini-2.0-flash', 'gemini-2.0-flash-lite', 'gemini-2.5-flash', 'gemini-2.5-pro']) {
      expect(normalizeGeminiModel(id)).toBe(GEMINI_DEFAULT_MODEL);
    }
  });

  it('uses the default when nothing is set', () => {
    for (const v of ['', '   ', undefined, null, 42]) expect(normalizeGeminiModel(v)).toBe(GEMINI_DEFAULT_MODEL);
  });

  it('keeps current and custom IDs', () => {
    for (const m of GEMINI_MODELS) expect(normalizeGeminiModel(m.id)).toBe(m.id);
    expect(normalizeGeminiModel(' gemini-2.5-flash-lite ')).toBe('gemini-2.5-flash-lite');
  });
});
