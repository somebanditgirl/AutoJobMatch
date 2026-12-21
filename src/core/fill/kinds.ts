// Field kinds and the descriptor shape, without the schema library, so the
// page-side bundle stays small. field.ts validates the same shape.

export const FIELD_KINDS = ['text', 'email', 'tel', 'url', 'number', 'date', 'textarea', 'select', 'combobox', 'radio', 'checkbox', 'file'] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

/** Kinds whose value is one of `options` (comboboxes may list none until opened). */
export const OPTION_KINDS: readonly FieldKind[] = ['select', 'combobox', 'radio'];

export const MAX_FIELDS = 300;

export interface FieldHints {
  name: string;
  id: string;
  autocomplete: string;
  automationId: string;
  placeholder: string;
  accept: string;
}

export interface FieldDescriptor {
  id: string;
  kind: FieldKind;
  label: string;
  hints: FieldHints;
  required: boolean;
  options: string[];
  maxLength: number | null;
}
