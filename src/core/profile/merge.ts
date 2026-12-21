// Merges one resume's extracted claims into the profile (PROJECT_PLAN §4.1
// steps 1–2). Pure: callers read the current claims, call mergeResume, and
// write the result in one transaction.
//
// Rules:
// - A fact already in the profile is not duplicated: the existing claim gains
//   this resume in sourceResumeIds. Its content and status never change here,
//   so a confirmed claim stays exactly what the user confirmed, and a rejected
//   one stays rejected.
// - New facts become `proposed` claims from `resume_parse`.
// - An `inferred` skill that a resume actually lists stops being a guess: it
//   becomes a `proposed` claim from `resume_parse`, for the user to confirm.
// - Two resumes that disagree about the same role or degree (same company and
//   title with different dates; same company and dates with a different title)
//   produce a conflict for the user to settle. Neither version is picked.
//   Within one resume the same disagreement is two stints, not a conflict.
import type { Claim, ClaimConflict, ClaimData } from './claims';
import { compareDateRanges } from './dates';
import type { Extracted } from './extract';
import { normalizeCompany, normalizeSkill, normalizeText, normalizeTitle } from './normalize';

export interface MergeOptions {
  resumeId: string;
  now: number;
  newId: () => string;
}

export interface MergeResult {
  /** Claims to write: new ones, and existing ones that gained this resume as a source. */
  upserts: Claim[];
  /** New conflicts between this resume and the profile. */
  conflicts: ClaimConflict[];
  /** Ids of claims created from this resume. */
  added: string[];
  /** Ids of existing claims this resume confirmed as a source. */
  matched: string[];
}

type RoleData = Extract<ClaimData, { kind: 'role' }>;
type EducationData = Extract<ClaimData, { kind: 'education' }>;

/** Dedupe key for the kinds matched by one value. Roles and education use matchDated. */
function simpleKey(d: ClaimData): string | null {
  switch (d.kind) {
    case 'achievement':
      return `achievement:${d.roleId}:${normalizeText(d.text)}`;
    case 'credential':
      return `credential:${normalizeText(d.name)}`;
    case 'skill':
      return `skill:${normalizeSkill(d.name)}`;
    case 'project':
      return `project:${normalizeText(d.name)}`;
    case 'role':
    case 'education':
      return null;
  }
}

type DatedMatch =
  | { type: 'same'; claim: Claim }
  | { type: 'conflict'; claim: Claim; field: 'dates' | 'title' }
  | { type: 'none' };

/**
 * Finds the claim a role or degree duplicates or contradicts. `group` names
 * the employer or school, `label` the title or degree.
 */
function matchDated(
  pool: readonly Claim[],
  candidate: RoleData | EducationData,
  resumeId: string,
): DatedMatch {
  const groupOf = (d: RoleData | EducationData) => (d.kind === 'role' ? normalizeCompany(d.company) : normalizeText(d.school));
  const labelOf = (d: RoleData | EducationData) => (d.kind === 'role' ? normalizeTitle(d.title) : normalizeText(d.degree));
  const group = groupOf(candidate);
  const label = labelOf(candidate);
  const peers = pool.filter((c): c is Claim & { data: RoleData | EducationData } => c.data.kind === candidate.kind && groupOf(c.data) === group);

  let conflict: DatedMatch = { type: 'none' };
  for (const c of peers) {
    const dates = compareDateRanges(c.data.dates, candidate.dates);
    const sameLabel = labelOf(c.data) === label;
    if (sameLabel && dates !== 'different') return { type: 'same', claim: c };
    // Only a different resume can contradict; one resume listing two stints is two stints.
    if (c.sourceResumeIds.includes(resumeId) || conflict.type !== 'none') continue;
    // An empty employer or school can't anchor a contradiction.
    if (!group) continue;
    if (sameLabel) conflict = { type: 'conflict', claim: c, field: 'dates' };
    else if (candidate.kind === 'role' && dates === 'same' && c.data.dates.start !== null) conflict = { type: 'conflict', claim: c, field: 'title' };
  }
  return conflict;
}

export function mergeResume(existing: readonly Claim[], extracted: Extracted, opts: MergeOptions): MergeResult {
  const { resumeId, now, newId } = opts;
  const pool: Claim[] = [...existing];
  const byKey = new Map<string, Claim>();
  for (const c of existing) {
    const k = simpleKey(c.data);
    if (k && !byKey.has(k)) byKey.set(k, c);
  }
  const upserts = new Map<string, Claim>();
  const conflicts: ClaimConflict[] = [];
  const added: string[] = [];
  const matched = new Set<string>();

  const touch = (c: Claim): Claim => {
    if (c.sourceResumeIds.includes(resumeId)) return c;
    let updated: Claim = { ...c, sourceResumeIds: [...c.sourceResumeIds, resumeId], updatedAt: now };
    if (c.status === 'inferred') {
      updated = { ...updated, status: 'proposed', source: 'resume_parse' };
      delete updated.inference;
    }
    const i = pool.findIndex((p) => p.id === c.id);
    if (i !== -1) pool[i] = updated;
    const k = simpleKey(c.data);
    if (k) byKey.set(k, updated);
    upserts.set(c.id, updated);
    if (!added.includes(c.id)) matched.add(c.id);
    return updated;
  };

  const create = (data: ClaimData): Claim => {
    const claim: Claim = {
      id: newId(),
      status: 'proposed',
      source: 'resume_parse',
      sourceResumeIds: [resumeId],
      data,
      createdAt: now,
      updatedAt: now,
    };
    pool.push(claim);
    const k = simpleKey(data);
    if (k) byKey.set(k, claim);
    upserts.set(claim.id, claim);
    added.push(claim.id);
    return claim;
  };

  const addSimple = (data: ClaimData) => {
    const k = simpleKey(data);
    const hit = k ? byKey.get(k) : undefined;
    if (hit) touch(hit);
    else create(data);
  };

  const addDated = (data: RoleData | EducationData): Claim => {
    const m = matchDated(pool, data, resumeId);
    if (m.type === 'same') return touch(m.claim);
    const claim = create(data);
    if (m.type === 'conflict') {
      conflicts.push({
        id: newId(),
        field: m.field,
        claimIds: [m.claim.id, claim.id],
        status: 'open',
        createdAt: now,
        resolvedAt: null,
      });
    }
    return claim;
  };

  for (const { role, achievements } of extracted.roles) {
    const roleClaim = addDated(role);
    for (const text of achievements) addSimple({ kind: 'achievement', roleId: roleClaim.id, text });
  }
  for (const data of extracted.others) {
    if (data.kind === 'education') addDated(data);
    else addSimple(data);
  }

  return { upserts: [...upserts.values()], conflicts, added, matched: [...matched] };
}
