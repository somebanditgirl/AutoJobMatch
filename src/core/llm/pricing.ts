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
  /** An announced price change: from local day `from` (YYYY-MM-DD) on, these rates apply. */
  change?: { from: string; input: number; output: number };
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
  // aistudio.google.com/docs/pricing (standard tier; output includes thinking)
  gemini: {
    'gemini-3.8-flash': { input: 0.75, output: 3.75, change: { from: '2027-01-01', input: 1.5, output: 7.5 } },
    'gemini-3.6-flash': { input: 0.75, output: 3.75, change: { from: '2027-01-01', input: 1.5, output: 7.5 } },
    'gemini-3.5-flash-lite': { input: 0.3, output: 2.5 },
    'gemini-3.1-flash-lite': { input: 0.25, output: 1.5 },
    'gemini-4-hydrogen': { input: 1.5, output: 7.5 },
    'gemini-4-neon': { input: 3, output: 15 },
    'gemini-4-carbon': { input: 4, output: 20 },
    'gemini-3.1-pro-preview': { input: 2, output: 12, long: { above: 200_000, input: 4, output: 18 } },
  },
};

export function priceFor(provider: string, model: string): Price | undefined {
  return PRICES[provider]?.[model.trim()];
}

/**
 * The call's cost in USD, or null when the model has no known price. `day` is
 * the local day of the call (YYYY-MM-DD), for announced price changes.
 */
export function costUsd(provider: string, model: string, usage: Usage, day?: string): number | null {
  const listed = priceFor(provider, model);
  if (!listed) return null;
  const p: Price = listed.change && day !== undefined && day >= listed.change.from ? { ...listed, ...listed.change } : listed;
  const rate = p.long && usage.inputTokens > p.long.above ? p.long : p;
  return (usage.inputTokens * rate.input + usage.outputTokens * rate.output) / 1_000_000;
}
