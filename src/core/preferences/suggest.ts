// Target-title suggestions for Preferences (§4.1 step 4): the titles of the
// user's confirmed roles, most recent first. Deterministic; the user picks.
import type { Claim } from '../profile/claims';
import { normalizeTitle } from '../profile/normalize';

const endKey = (end: string | null) => (end === 'present' ? '9999' : (end ?? ''));

export function suggestTitles(claims: readonly Claim[], already: readonly string[] = [], max = 10): string[] {
  const roles = claims
    .flatMap((c) => (c.status === 'confirmed' && c.data.kind === 'role' && c.data.title ? [c.data] : []))
    .sort((a, b) => endKey(b.dates.end).localeCompare(endKey(a.dates.end)));
  const seen = new Set(already.map(normalizeTitle));
  const out: string[] = [];
  for (const r of roles) {
    const key = normalizeTitle(r.title);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r.title);
    if (out.length === max) break;
  }
  return out;
}
