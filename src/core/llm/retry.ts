// Retry policy for LLM HTTP calls (AGENTS §5.4): exponential backoff with full
// jitter on 429/5xx/529 and network errors, honoring retry-after. 400/401/403
// are never retried.
//
// Waits are capped at a few seconds (AGENTS §5.2: no long timers in the
// worker). A provider that asks for a longer wait gets a clear rate-limit
// error instead of a worker held open.

export const MAX_ATTEMPTS = 3;
export const BASE_DELAY_MS = 1_000;
export const MAX_DELAY_MS = 8_000;

const RETRYABLE = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529]);

export function isRetryableStatus(status: number): boolean {
  return RETRYABLE.has(status);
}

/** Full jitter: uniform in [0, min(cap, base·2^(attempt-1))). `attempt` counts from 1. */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const ceiling = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.max(0, attempt - 1));
  return Math.floor(random() * ceiling);
}

/**
 * Milliseconds from a Retry-After header (delta-seconds or an HTTP date), or
 * from Anthropic/OpenAI style `retry-after-ms`. Undefined when absent or unparseable.
 */
export function parseRetryAfter(headers: { get(name: string): string | null }, now: number): number | undefined {
  const ms = headers.get('retry-after-ms');
  if (ms !== null && /^\d+(\.\d+)?$/.test(ms.trim())) return Math.ceil(Number(ms));
  const v = headers.get('retry-after');
  if (v === null) return undefined;
  const t = v.trim();
  if (/^\d+(\.\d+)?$/.test(t)) return Math.ceil(Number(t) * 1_000);
  const date = Date.parse(t);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - now);
}
