// Folding a board's latest postings into the stored jobs (P3.3). Pure.
//
// - A posting seen before keeps its id and firstSeenAt; its fields refresh
//   and lastSeenAt moves. A closed posting that reappears reopens.
// - A posting the board no longer lists is marked closed (kept for its
//   history), never deleted here.
// - A new posting whose company|title|location matches an open job from a
//   different source is stored as a duplicate of it, so the same job found
//   twice is shown and scored once.
import { dedupeKeyOf, type Job, type NormalizedJob } from './job';

export interface BoardMerge {
  upserts: Job[];
  added: number;
  updated: number;
  closed: number;
  reopened: number;
}

export function mergeBoard(existing: readonly Job[], sourceId: string, incoming: readonly NormalizedJob[], now: number): BoardMerge {
  const byId = new Map(existing.map((j) => [j.id, j]));
  const openByKey = new Map<string, Job>();
  for (const j of existing) if (j.closedAt === null && j.duplicateOf === null && !openByKey.has(j.dedupeKey)) openByKey.set(j.dedupeKey, j);
  const seen = new Set<string>();
  const upserts: Job[] = [];
  let added = 0;
  let updated = 0;
  let reopened = 0;

  for (const n of incoming) {
    if (seen.has(n.id)) continue;
    seen.add(n.id);
    const dedupeKey = dedupeKeyOf(n);
    const prior = byId.get(n.id);
    if (prior) {
      if (prior.closedAt !== null) reopened++;
      else updated++;
      upserts.push({ ...prior, ...n, firstSeenAt: prior.firstSeenAt, lastSeenAt: now, closedAt: null, dedupeKey });
      continue;
    }
    const twin = openByKey.get(dedupeKey);
    const duplicateOf = twin && twin.sourceId !== sourceId ? twin.id : null;
    const job: Job = { ...n, firstSeenAt: now, lastSeenAt: now, closedAt: null, dedupeKey, duplicateOf };
    if (!duplicateOf) openByKey.set(dedupeKey, job);
    upserts.push(job);
    added++;
  }

  let closed = 0;
  for (const j of existing) {
    if (j.sourceId !== sourceId || j.closedAt !== null || seen.has(j.id)) continue;
    upserts.push({ ...j, closedAt: now });
    closed++;
  }
  return { upserts, added, updated, closed, reopened };
}

/** Closed jobs older than this are deleted. */
export const CLOSED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export function expiredJobIds(jobs: readonly Job[], now: number): string[] {
  return jobs.filter((j) => j.closedAt !== null && now - j.closedAt > CLOSED_RETENTION_MS).map((j) => j.id);
}
