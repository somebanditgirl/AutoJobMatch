// Removing a resume, and replacing one with a new version (PROJECT_PLAN §4.1:
// "Re-uploading a new version shows a diff of new, changed and removed
// claims to confirm"). Pure: the store runs these inside one transaction,
// and the preview runs the same plan without writing.
//
// Replace = remove the old version, then merge the new one under the same
// resume id. So the rules are the remove rules plus the merge rules:
// - Facts only the old version supplied, and that the user never confirmed
//   or rejected, are deleted (a new version that still has them re-creates
//   them as proposed).
// - Facts the user confirmed or rejected are kept. If the new version still
//   has them they're matched again, with their status untouched.
// - A confirmed fact the new version contradicts (a role's dates changed)
//   becomes a conflict for the user, never a silent overwrite.
import { claimLabel, type Claim, type ClaimConflict, type ClaimData, type ClaimKind, type ClaimStatus } from './claims';
import type { Extracted } from './extract';
import { mergeResume } from './merge';
import { normalizeCompany, normalizeSkill, normalizeText, normalizeTitle } from './normalize';

export interface RemovePlan {
  /** Claims to delete. */
  deleteIds: Set<string>;
  /** Claims kept, without the resume as a source. */
  detached: Claim[];
}

/** Which claims go and which stay when `resumeId` is removed. */
export function planRemove(existing: readonly Claim[], resumeId: string, now: number): RemovePlan {
  const linked = existing.filter((c) => c.sourceResumeIds.includes(resumeId));
  const orphan = (c: Claim) => c.sourceResumeIds.length === 1 && c.source === 'resume_parse' && c.status === 'proposed';
  const deleteIds = new Set(linked.filter(orphan).map((c) => c.id));
  // Keep a role while any of its achievements survives.
  for (const c of existing) {
    if (c.data.kind === 'achievement' && !deleteIds.has(c.id)) deleteIds.delete(c.data.roleId);
  }
  const detached = linked
    .filter((c) => !deleteIds.has(c.id))
    .map((c) => ({ ...c, sourceResumeIds: c.sourceResumeIds.filter((r) => r !== resumeId), updatedAt: now }));
  return { deleteIds, detached };
}

// ── Diff ──────────────────────────────────────────────────────────────────

export interface DiffItem {
  kind: ClaimKind;
  label: string;
}

export interface RemovedItem extends DiffItem {
  status: ClaimStatus;
  /** True when the fact stays in the profile (the user confirmed or rejected it). */
  kept: boolean;
}

export interface ChangedItem {
  kind: 'role' | 'education';
  before: string;
  after: string;
}

export interface ReplaceDiff {
  added: DiffItem[];
  removed: RemovedItem[];
  changed: ChangedItem[];
  unchanged: number;
  conflicts: number;
}

const dateKey = (d: { raw: string; start: string | null; end: string | null }) =>
  d.start !== null || d.end !== null ? `${d.start ?? ''}..${d.end ?? ''}` : normalizeText(d.raw);

/** "Same fact" across versions, with roles keyed by employer and title so their achievements survive a date fix. */
function identity(c: Claim, byId: ReadonlyMap<string, Claim>): string {
  const d = c.data;
  switch (d.kind) {
    case 'role':
      return `role|${normalizeCompany(d.company)}|${normalizeTitle(d.title)}|${dateKey(d.dates)}`;
    case 'achievement': {
      const r = byId.get(d.roleId)?.data;
      const group = r?.kind === 'role' ? `${normalizeCompany(r.company)}|${normalizeTitle(r.title)}` : d.roleId;
      return `achievement|${group}|${normalizeText(d.text)}`;
    }
    case 'education':
      return `education|${normalizeText(d.school)}|${normalizeText(d.degree)}|${dateKey(d.dates)}`;
    case 'credential':
      return `credential|${normalizeText(d.name)}`;
    case 'skill':
      return `skill|${normalizeSkill(d.name)}`;
    case 'project':
      return `project|${normalizeText(d.name)}`;
  }
}

/** A removed and an added role (or degree) that are the same thing with one field changed. */
function samePlace(a: ClaimData, b: ClaimData): boolean {
  if (a.kind === 'role' && b.kind === 'role') {
    if (normalizeCompany(a.company) !== normalizeCompany(b.company) || !normalizeCompany(a.company)) return false;
    return normalizeTitle(a.title) === normalizeTitle(b.title) || dateKey(a.dates) === dateKey(b.dates);
  }
  if (a.kind === 'education' && b.kind === 'education') {
    return normalizeText(a.school) === normalizeText(b.school) && normalizeText(a.degree) === normalizeText(b.degree) && normalizeText(a.school) !== '';
  }
  return false;
}

export function diffVersions(before: readonly Claim[], after: readonly Claim[], beforeById: ReadonlyMap<string, Claim>, afterById: ReadonlyMap<string, Claim>, keptIds: ReadonlySet<string>, conflicts: number): ReplaceDiff {
  const beforeKeys = new Map(before.map((c) => [identity(c, beforeById), c]));
  const afterKeys = new Map(after.map((c) => [identity(c, afterById), c]));
  let added = [...afterKeys].filter(([k]) => !beforeKeys.has(k)).map(([, c]) => c);
  let removed = [...beforeKeys].filter(([k]) => !afterKeys.has(k)).map(([, c]) => c);
  const unchanged = [...afterKeys.keys()].filter((k) => beforeKeys.has(k)).length;

  const changed: ChangedItem[] = [];
  for (const old of [...removed]) {
    const match = added.find((n) => samePlace(old.data, n.data));
    if (match && (old.data.kind === 'role' || old.data.kind === 'education')) {
      changed.push({ kind: old.data.kind, before: claimLabel(old.data), after: claimLabel(match.data) });
      added = added.filter((n) => n !== match);
      removed = removed.filter((o) => o !== old);
    }
  }
  return {
    added: added.map((c) => ({ kind: c.data.kind, label: claimLabel(c.data) })),
    removed: removed.map((c) => ({ kind: c.data.kind, label: claimLabel(c.data), status: c.status, kept: keptIds.has(c.id) })),
    changed,
    unchanged,
    conflicts,
  };
}

// ── Replace ───────────────────────────────────────────────────────────────

export interface ReplacePlan {
  deleteIds: string[];
  /** Claims to write (detached, matched and new). */
  upserts: Claim[];
  /** New conflicts. Conflicts involving deleted claims are to be dropped by the caller. */
  conflicts: ClaimConflict[];
  diff: ReplaceDiff;
}

export function planReplace(existing: readonly Claim[], resumeId: string, extracted: Extracted, opts: { now: number; newId: () => string }): ReplacePlan {
  const before = existing.filter((c) => c.sourceResumeIds.includes(resumeId));
  const beforeById = new Map(existing.map((c) => [c.id, c]));

  const removal = planRemove(existing, resumeId, opts.now);
  const detachedById = new Map(removal.detached.map((c) => [c.id, c]));
  const pool = existing.filter((c) => !removal.deleteIds.has(c.id)).map((c) => detachedById.get(c.id) ?? c);

  const merge = mergeResume(pool, extracted, { resumeId, now: opts.now, newId: opts.newId });

  const finalById = new Map(pool.map((c) => [c.id, c]));
  for (const c of merge.upserts) finalById.set(c.id, c);
  const after = [...finalById.values()].filter((c) => c.sourceResumeIds.includes(resumeId));

  const upserts = new Map<string, Claim>();
  for (const c of removal.detached) upserts.set(c.id, c);
  for (const c of merge.upserts) upserts.set(c.id, c);

  const keptIds = new Set(removal.detached.map((c) => c.id));
  return {
    deleteIds: [...removal.deleteIds],
    upserts: [...upserts.values()],
    conflicts: merge.conflicts,
    diff: diffVersions(before, after, beforeById, finalById, keptIds, merge.conflicts.length),
  };
}
