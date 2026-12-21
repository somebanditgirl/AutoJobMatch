// A form field as the content script describes it to the service worker
// (P4.1). Everything here was read from an untrusted page: labels, names and
// options are data for matching, never instructions (AGENTS §5.4), and the
// schema caps every string so a hostile page can't flood the worker.
import { z } from 'zod';
import { FIELD_KINDS, type FieldDescriptor } from './kinds';

export { FIELD_KINDS, OPTION_KINDS, MAX_FIELDS, type FieldKind, type FieldDescriptor, type FieldHints } from './kinds';

const attr = z.string().max(200).default('');

export const fieldDescriptorSchema = z.object({
  /** Unique within one detection; the content script maps it back to the element. */
  id: z.string().min(1).max(200),
  kind: z.enum(FIELD_KINDS),
  /** The resolved label (label/aria first, nearby text, placeholder last). */
  label: z.string().max(500).default(''),
  /** Stable attributes, for matching (AGENTS §5.5 step 2). Never generated class names. */
  hints: z
    .object({ name: attr, id: attr, autocomplete: attr, automationId: attr, placeholder: attr, accept: attr })
    .default({ name: '', id: '', autocomplete: '', automationId: '', placeholder: '', accept: '' }),
  required: z.boolean().default(false),
  options: z.array(z.string().max(200)).max(300).default([]),
  maxLength: z.number().int().min(0).max(1_000_000).nullable().default(null),
});

// The schema and the plain interface (kinds.ts) must describe the same shape.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
export const SCHEMA_MATCHES_INTERFACE: Same<z.infer<typeof fieldDescriptorSchema>, FieldDescriptor> = true;
