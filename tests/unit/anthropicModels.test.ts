import { describe, expect, it } from 'vitest';
import {
  ANTHROPIC_DEFAULT_MODEL,
  ANTHROPIC_MODELS,
  RETIRED_ANTHROPIC_MODELS,
  normalizeAnthropicModel,
  supportsEffort,
  supportsServerFallback,
} from '../../src/core/llm/anthropicModels';

describe('Anthropic model list', () => {
  it('defaults to a model in the curated list, and lists no retired model', () => {
    expect(ANTHROPIC_DEFAULT_MODEL).toBe('claude-opus-5-5');
    expect(ANTHROPIC_MODELS.map((m) => m.id)).toContain(ANTHROPIC_DEFAULT_MODEL);
    for (const m of ANTHROPIC_MODELS) expect(RETIRED_ANTHROPIC_MODELS.has(m.id)).toBe(false);
  });
});

describe('normalizeAnthropicModel', () => {
  it('moves retired IDs to the default', () => {
    expect(normalizeAnthropicModel('claude-sonnet-4-20250514')).toBe('claude-opus-5-5');
    expect(normalizeAnthropicModel('claude-opus-4-20250514')).toBe('claude-opus-5-5');
  });

  it('moves empty or missing IDs to the default', () => {
    for (const v of ['', '   ', undefined, null, 42]) expect(normalizeAnthropicModel(v)).toBe('claude-opus-5-5');
  });

  it('keeps current and custom IDs as they are', () => {
    for (const id of ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-haiku-4-5-20251001', 'claude-fable-5-2']) {
      expect(normalizeAnthropicModel(id)).toBe(id);
    }
    expect(normalizeAnthropicModel('  claude-sonnet-5-5 ')).toBe('claude-sonnet-5-5');
  });
});

describe('supportsServerFallback', () => {
  it('is true only for models that accept fallbacks', () => {
    for (const id of ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5']) {
      expect(supportsServerFallback(id)).toBe(true);
    }
    for (const id of ['claude-haiku-5-5', 'claude-haiku-4-5', 'claude-sonnet-5', 'claude-opus-4-8']) {
      expect(supportsServerFallback(id)).toBe(false);
    }
  });
});

describe('supportsEffort', () => {
  it('is true for models that accept output_config.effort', () => {
    for (const id of ['claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-5-20251101', 'claude-sonnet-5-5', 'claude-sonnet-4-6', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-mythos-5-2']) {
      expect(supportsEffort(id)).toBe(true);
    }
  });

  it('is false for models that reject it', () => {
    for (const id of ['claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'claude-sonnet-4-5', 'claude-sonnet-4-20250514', 'claude-opus-4-1', 'claude-3-7-sonnet-latest']) {
      expect(supportsEffort(id)).toBe(false);
    }
  });
});
