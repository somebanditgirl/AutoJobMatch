// Blockers (AGENTS §6.3): things only the user can do. The fill engine
// detects them and tells the user; it never solves, bypasses or works
// around them (Hard Rule 5). Zod-free: the page-side bundle imports this.
import type { FieldDescriptor } from './kinds';
import type { Resolution } from './resolve';

export const BLOCKER_TYPES = [
  'captcha',
  'login',
  'mfa',
  'account_creation',
  'email_verification',
  'unanswered_sensitive',
  'unresolvable_field',
  'upload_rejected',
  'site_changed',
  'rate_limited',
] as const;
export type BlockerType = (typeof BLOCKER_TYPES)[number];

/**
 * One finding. `blocker`: the application can't go on until the user acts.
 * `notice`: worth knowing (an invisible CAPTCHA that may appear at submit).
 */
export interface Probe {
  type: BlockerType;
  severity: 'blocker' | 'notice';
  /** Plain text for the panel. Never includes field values. */
  message: string;
  /** Labels of the fields concerned, if any. */
  fields?: string[];
}

/** The required questions only the user can answer, from a fill plan. Optional ones aren't blockers. */
export function planProbes(fields: readonly FieldDescriptor[], resolutions: readonly Resolution[]): Probe[] {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const sensitive: string[] = [];
  const other: string[] = [];
  for (const r of resolutions) {
    const f = byId.get(r.id);
    if (!f?.required || r.status !== 'needs_user') continue;
    const label = f.label || f.hints.name || f.id;
    if (r.reason === 'unanswered_sensitive' || (r.reason === 'no_matching_option' && r.sensitive)) sensitive.push(label);
    else if (r.reason === 'no_matching_option' || r.reason === 'personal') other.push(label);
  }
  const out: Probe[] = [];
  if (sensitive.length > 0) {
    out.push({
      type: 'unanswered_sensitive',
      severity: 'blocker',
      message: 'Required sensitive questions have no answer from you. Answer them on the form, or add your answers in the web app under Preferences → Sensitive answers.',
      fields: sensitive,
    });
  }
  if (other.length > 0) {
    out.push({ type: 'unresolvable_field', severity: 'blocker', message: 'Required questions AutoJobMatch can’t answer from your data.', fields: other });
  }
  return out;
}
