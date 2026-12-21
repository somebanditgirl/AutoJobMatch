// Promiscuous mode: skills the user probably has but didn't list (AGENTS §7.1,
// PROJECT_PLAN §4.1, P2.6). Pure. The LLM proposes candidates; everything
// here decides deterministically which of them may be stored, kept, or used.
//
// Rules this module encodes:
// - The slider (0–100%) sets the confidence floor (1 − p) and the tiers
//   allowed: ≤ 33% entailed only, ≤ 66% adds adjacent, above that adds
//   role_typical. 0% is off.
// - A candidate needs at least one confirmed claim as evidence, must not be a
//   skill the user already has or rejected, and must not be something that is
//   never inferred (employers, titles, dates, degrees, certifications,
//   clearances, metrics, years of experience).
// - Inferred skills reach an autonomous application only at slider ≤ 66%,
//   only in the entailed/adjacent tiers, and only with confidence ≥ the
//   autonomous floor (default 0.65), whatever the slider's own floor is.
import { z } from 'zod';
import { INFERENCE_TIERS, type Claim, type Inference, type InferenceTier } from './claims';
import { normalizeSkill } from './normalize';

export const DEFAULT_PROMISCUITY = 50;
export const DEFAULT_AUTONOMOUS_INFERENCE_FLOOR = 0.65;
/** Above this slider value, autonomous submissions use confirmed claims only. */
export const AUTONOMOUS_MAX_PROMISCUITY = 66;
/** The most inferred skills kept at once. */
export const MAX_INFERRED = 40;

export interface SliderPolicy {
  enabled: boolean;
  /** Lowest confidence kept. */
  floor: number;
  tiers: readonly InferenceTier[];
}

export function sliderPolicy(promiscuity: number): SliderPolicy {
  const p = Math.min(100, Math.max(0, Math.round(promiscuity)));
  if (p === 0) return { enabled: false, floor: 1, tiers: [] };
  const floor = Math.round((1 - p / 100) * 100) / 100;
  const tiers: InferenceTier[] = p <= 33 ? ['entailed'] : p <= AUTONOMOUS_MAX_PROMISCUITY ? ['entailed', 'adjacent'] : [...INFERENCE_TIERS];
  return { enabled: true, floor, tiers };
}

/** One skill as the model proposes it (the infer_skills reply). */
export const inferenceCandidateSchema = z.object({
  skill: z.string().trim().min(1).max(80),
  tier: z.enum(INFERENCE_TIERS),
  confidence: z.number().min(0).max(1),
  evidenceClaimIds: z.array(z.string().min(1).max(100)).max(10),
  rationale: z.string().trim().max(300),
});
export type InferenceCandidate = z.infer<typeof inferenceCandidateSchema>;

export type DropReason = 'off' | 'tier' | 'confidence' | 'no_evidence' | 'never_inferred' | 'rejected' | 'known' | 'unsafe' | 'duplicate' | 'limit';

export interface FilterResult {
  accepted: InferenceCandidate[];
  dropped: { skill: string; reason: DropReason }[];
}

// Things that are never inferred, whatever the model says (AGENTS §7.1).
const NEVER_INFERRED = [
  /\bcertif/i,
  /\blicen[cs]/i,
  /\bclearance\b/i,
  /\b(ts\/sci|top secret)\b/i,
  /\b(degree|bachelor|master'?s|ph\.?d|mba|b\.?sc?|m\.?sc?)\b/i,
  /\b(pmp|cissp|cpa|ccna|ccnp|cisa|cism)\b/i,
  /\d+\s*\+?\s*(years?|yrs?)\b/i,
  /\b(years?|yrs?)\s+(of\s+)?experience\b/i,
  /[%$€£]/,
  /\b(engineer|developer|manager|director|architect|analyst|scientist|consultant|intern|vp|cto|ceo)\b/i,
];

const URL_RE = /\bhttps?:\/\/|\bwww\./i;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE_RE = /\+?\d[\d\s().-]{8,}\d/;

/** True when text carries a URL, email or phone number (AGENTS §5.4 post-check). */
export function hasContactDetails(text: string): boolean {
  if (URL_RE.test(text) || EMAIL_RE.test(text)) return true;
  const phone = PHONE_RE.exec(text);
  return phone !== null && phone[0].replace(/\D/g, '').length >= 10;
}

export function isNeverInferred(skill: string): boolean {
  return NEVER_INFERRED.some((re) => re.test(skill));
}

/** Normalized names of skills the user rejected; these are never inferred again. */
export function rejectedSkills(claims: readonly Claim[]): Set<string> {
  const names = new Set<string>();
  for (const c of claims) if (c.status === 'rejected' && c.data.kind === 'skill') names.add(normalizeSkill(c.data.name));
  return names;
}

/** Normalized names of skills the profile already has (not inferred, not rejected), including project technologies. */
function knownSkills(claims: readonly Claim[]): Set<string> {
  const known = new Set<string>();
  for (const c of claims) {
    if (c.status === 'inferred' || c.status === 'rejected') continue;
    if (c.data.kind === 'skill') known.add(normalizeSkill(c.data.name));
    if (c.data.kind === 'project') for (const t of c.data.technologies) known.add(normalizeSkill(t));
  }
  return known;
}

/** Confirmed claims that can back an inference: anything but another skill guess. */
function evidencePool(claims: readonly Claim[]): Set<string> {
  return new Set(claims.filter((c) => c.status === 'confirmed').map((c) => c.id));
}

export function filterInferences(candidates: readonly InferenceCandidate[], claims: readonly Claim[], promiscuity: number): FilterResult {
  const policy = sliderPolicy(promiscuity);
  const rejected = rejectedSkills(claims);
  const known = knownSkills(claims);
  const evidence = evidencePool(claims);
  const dropped: FilterResult['dropped'] = [];
  const best = new Map<string, InferenceCandidate>();

  for (const c of candidates) {
    const key = normalizeSkill(c.skill);
    const drop = (reason: DropReason) => dropped.push({ skill: c.skill, reason });
    if (!policy.enabled) { drop('off'); continue; }
    if (!policy.tiers.includes(c.tier)) { drop('tier'); continue; }
    if (c.confidence < policy.floor) { drop('confidence'); continue; }
    if (!key || isNeverInferred(c.skill)) { drop('never_inferred'); continue; }
    if (hasContactDetails(c.skill) || hasContactDetails(c.rationale)) { drop('unsafe'); continue; }
    if (rejected.has(key)) { drop('rejected'); continue; }
    if (known.has(key)) { drop('known'); continue; }
    const cited = [...new Set(c.evidenceClaimIds.filter((id) => evidence.has(id)))];
    if (cited.length === 0) { drop('no_evidence'); continue; }
    const candidate = { ...c, evidenceClaimIds: cited };
    const prior = best.get(key);
    if (prior) {
      drop('duplicate');
      if (prior.confidence >= candidate.confidence) continue;
    }
    best.set(key, candidate);
  }

  const ranked = [...best.values()].sort((a, b) => b.confidence - a.confidence);
  for (const c of ranked.slice(MAX_INFERRED)) dropped.push({ skill: c.skill, reason: 'limit' });
  return { accepted: ranked.slice(0, MAX_INFERRED), dropped };
}

/** True while a stored inferred claim is still allowed: slider, tier, floor, and evidence still confirmed. */
export function stillAllowed(claim: Claim, claims: readonly Claim[], promiscuity: number): boolean {
  const inf = claim.inference;
  if (claim.status !== 'inferred' || !inf) return false;
  const policy = sliderPolicy(promiscuity);
  if (!policy.enabled || !policy.tiers.includes(inf.tier) || inf.confidence < policy.floor) return false;
  const evidence = evidencePool(claims);
  return inf.evidenceClaimIds.some((id) => evidence.has(id));
}

/** Inferred claims to delete because the slider moved or their evidence is gone. */
export function pruneInferred(claims: readonly Claim[], promiscuity: number): string[] {
  return claims.filter((c) => c.status === 'inferred' && !stillAllowed(c, claims, promiscuity)).map((c) => c.id);
}

export interface InferencePlan {
  upserts: Claim[];
  deleteIds: string[];
}

/**
 * Turns accepted candidates into claim writes. Existing inferred claims for
 * the same skill are updated in place (same id); inferred claims the run no
 * longer supports are deleted. Claims the user has acted on (any status but
 * `inferred`) are never touched.
 */
export function planInference(
  existing: readonly Claim[],
  accepted: readonly InferenceCandidate[],
  opts: { now: number; newId: () => string; promptVersion: number },
): InferencePlan {
  const current = new Map<string, Claim>();
  for (const c of existing) {
    if (c.status === 'inferred' && c.data.kind === 'skill') current.set(normalizeSkill(c.data.name), c);
  }
  const blocked = new Set<string>();
  for (const c of existing) {
    if (c.status !== 'inferred' && c.data.kind === 'skill') blocked.add(normalizeSkill(c.data.name));
  }
  const upserts: Claim[] = [];
  const kept = new Set<string>();
  for (const a of accepted) {
    const key = normalizeSkill(a.skill);
    if (blocked.has(key) || kept.has(key)) continue;
    kept.add(key);
    const inference: Inference = {
      tier: a.tier,
      confidence: a.confidence,
      evidenceClaimIds: a.evidenceClaimIds,
      rationale: a.rationale,
      promptVersion: opts.promptVersion,
      inferredAt: opts.now,
    };
    const prior = current.get(key);
    upserts.push(
      prior
        ? { ...prior, inference, updatedAt: opts.now }
        : {
            id: opts.newId(),
            status: 'inferred',
            source: 'inference',
            sourceResumeIds: [],
            data: { kind: 'skill', name: a.skill },
            inference,
            createdAt: opts.now,
            updatedAt: opts.now,
          },
    );
  }
  const deleteIds = [...current.entries()].filter(([key]) => !kept.has(key)).map(([, c]) => c.id);
  return { upserts, deleteIds };
}

/**
 * Whether an autonomous submission may use this inferred skill, in the
 * skills section only (Hard Rule 2). The autonomy gate (P7) calls this.
 */
export function usableAutonomously(
  claim: Claim,
  claims: readonly Claim[],
  settings: { promiscuity: number; autonomousInferenceFloor: number },
): boolean {
  if (claim.status === 'confirmed') return true;
  if (settings.promiscuity > AUTONOMOUS_MAX_PROMISCUITY) return false;
  const inf = claim.inference;
  if (!inf || inf.tier === 'role_typical') return false;
  // The setting can raise the floor, never lower it below the default.
  const floor = Math.max(settings.autonomousInferenceFloor, DEFAULT_AUTONOMOUS_INFERENCE_FLOOR);
  return inf.confidence >= floor && stillAllowed(claim, claims, settings.promiscuity);
}

/** A fingerprint of what an inference run depends on, so an unchanged profile isn't re-run. */
export function inferenceFingerprint(claims: readonly Claim[], promiscuity: number): string {
  const parts = claims
    .filter((c) => c.status === 'confirmed' || (c.status === 'rejected' && c.data.kind === 'skill'))
    .map((c) => `${c.id}:${c.status}:${String(c.updatedAt)}`)
    .sort();
  return `${String(Math.round(promiscuity))}|${parts.join(',')}`;
}
