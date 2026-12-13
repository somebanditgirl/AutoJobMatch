// Token prices for cost tracking and the daily budget (P1.4).
//
// Only prices checked against the provider's own pricing page are listed.
// A model that isn't here costs $0 in the budget, but its tokens are still
// counted and shown, so the user can see what it used. Update PRICES_AS_OF
// when you change a price.
import type { Usage } from './types';

export const PRICES_AS_OF = '2026-12-13';

/** USD per million tokens. */
export interface Price {
  input: number;
  output: number;
  /** A higher rate for the whole call once the prompt exceeds `above` input tokens. */
  long?: { above: number; input: number; output: number };
}

const PRICES: Record<string, Record<string, Price>> = {
  // platform.claude.com model docs
  anthropic: {
    'claude-opus-5-5': { input: 4, output: 20 },
    'claude-sonnet-5-5': { input: 2, output: 10 },
    'claude-haiku-5-5': { input: 0.1, output: 0.5, long: { above: 100_000, input: 0.5, output: 2.5 } },
    'claude-opus-5': { input: 5, output: 25 },
    'claude-fable-5-2': { input: 8, output: 40 },
    'claude-fable-5-1': { input: 10, output: 50 },
  },
  // developers.openai.com/api/docs/pricing (standard tier)
  openai: {
    'gpt-4.1': { input: 2, output: 8 },
    'gpt-4.1-mini': { input: 0.4, output: 1.6 },
    'gpt-4o': { input: 2.5, output: 10 },
    'gpt-4o-mini': { input: 0.15, output: 0.6 },
  },
};

export function priceFor(provider: string, model: string): Price | undefined {
  return PRICES[provider]?.[model.trim()];
}

/** The call's cost in USD, or null when the model has no known price. */
export function costUsd(provider: string, model: string, usage: Usage): number | null {
  const p = priceFor(provider, model);
  if (!p) return null;
  const rate = p.long && usage.inputTokens > p.long.above ? p.long : p;
  return (usage.inputTokens * rate.input + usage.outputTokens * rate.output) / 1_000_000;
}
