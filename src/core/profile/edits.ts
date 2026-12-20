// What a page may send to edit or add a fact (PROFILE_EDIT_CLAIM,
// PROFILE_ADD_CLAIM). Dates arrive as typed and are normalized here; an
// achievement's role comes from the stored claim, never from the page.
import { z } from 'zod';
import type { Claim, ClaimData } from './claims';
import { parseDateRange } from './dates';

const field = z.string().trim().max(300);
const required = field.min(1);
const long = z.string().trim().max(4_000);

export const claimEditSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('role'), company: field, title: field, dates: field, location: field.default('') }).refine((r) => r.company || r.title, 'A role needs a title or an employer'),
  z.object({ kind: z.literal('achievement'), text: long.min(3) }),
  z.object({ kind: z.literal('education'), school: field, degree: field, dates: field, details: long.default('') }).refine((e) => e.school || e.degree, 'Education needs a school or a degree'),
  z.object({ kind: z.literal('credential'), name: required }),
  z.object({ kind: z.literal('skill'), name: required }),
  z.object({ kind: z.literal('project'), name: required, description: long.default(''), technologies: z.array(required).max(100).default([]) }),
]);
export type ClaimEdit = z.infer<typeof claimEditSchema>;

/** Facts a user can add by hand from the profile view. */
export const claimAddSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('skill'), name: required }),
  z.object({ kind: z.literal('credential'), name: required }),
]);
export type ClaimAdd = z.infer<typeof claimAddSchema>;

/**
 * Turns an edit into claim data for `current`. Throws if the kinds differ
 * (the store checks too).
 */
export function editToData(edit: ClaimEdit, current: Claim): ClaimData {
  if (edit.kind !== current.data.kind) throw new Error('A fact cannot change its kind');
  switch (edit.kind) {
    case 'role':
      return { kind: 'role', company: edit.company, title: edit.title, dates: parseDateRange(edit.dates), location: edit.location };
    case 'achievement':
      if (current.data.kind !== 'achievement') throw new Error('A fact cannot change its kind');
      return { kind: 'achievement', roleId: current.data.roleId, text: edit.text };
    case 'education':
      return { kind: 'education', school: edit.school, degree: edit.degree, dates: parseDateRange(edit.dates), details: edit.details };
    case 'credential':
    case 'skill':
      return { kind: edit.kind, name: edit.name };
    case 'project':
      return { kind: 'project', name: edit.name, description: edit.description, technologies: edit.technologies };
  }
}
