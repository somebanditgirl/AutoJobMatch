// Polite request pacing per API host (P3.3). Pure; the state is persisted by
// the caller so it survives worker restarts (AGENTS §5.2).
//
// - At most one request per host every MIN_INTERVAL_MS.
// - A 429 or 5xx backs the host off: retry-after when the server says,
//   otherwise doubling from 1 minute, up to MAX_BACKOFF_MS. A success clears it.
import { z } from 'zod';

export const MIN_INTERVAL_MS = 5_000;
export const BASE_BACKOFF_MS = 60_000;
export const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000;

export const hostPaceSchema = z.object({
  lastRequestAt: z.number().nullable(),
  /** No request before this time. */
  blockedUntil: z.number().nullable(),
  failures: z.number().int().min(0),
});
export type HostPace = z.infer<typeof hostPaceSchema>;

export const paceStateSchema = z.record(z.string().max(200), hostPaceSchema);
export type PaceState = z.infer<typeof paceStateSchema>;

const fresh = (): HostPace => ({ lastRequestAt: null, blockedUntil: null, failures: 0 });

/** How long to wait before the next request to `host` (0 = go now). */
export function waitFor(state: PaceState, host: string, now: number): number {
  const s = state[host] ?? fresh();
  const gap = s.lastRequestAt === null ? 0 : s.lastRequestAt + MIN_INTERVAL_MS - now;
  const blocked = s.blockedUntil === null ? 0 : s.blockedUntil - now;
  return Math.max(0, gap, blocked);
}

export function recordRequest(state: PaceState, host: string, now: number): PaceState {
  return { ...state, [host]: { ...(state[host] ?? fresh()), lastRequestAt: now } };
}

export function recordSuccess(state: PaceState, host: string): PaceState {
  return { ...state, [host]: { ...(state[host] ?? fresh()), blockedUntil: null, failures: 0 } };
}

/** After a 429/5xx: back off, honoring retry-after (seconds) when given. */
export function recordThrottle(state: PaceState, host: string, now: number, retryAfterS: number | null): PaceState {
  const s = state[host] ?? fresh();
  const failures = s.failures + 1;
  const backoff = retryAfterS !== null && retryAfterS > 0 ? retryAfterS * 1000 : BASE_BACKOFF_MS * 2 ** (failures - 1);
  return { ...state, [host]: { ...s, failures, blockedUntil: now + Math.min(MAX_BACKOFF_MS, backoff) } };
}

/** Reads a Retry-After header: seconds, or an HTTP date. */
export function parseRetryAfterHeader(value: string | null, now: number): number | null {
  if (!value) return null;
  const n = Number(value);
  if (Number.isFinite(n) && n >= 0) return n;
  const t = Date.parse(value);
  return Number.isFinite(t) ? Math.max(0, Math.round((t - now) / 1000)) : null;
}
