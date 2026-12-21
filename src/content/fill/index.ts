// The fill engine's page side (P4.1): detect the form's fields and apply
// the values the service worker chose. Element references stay here; the
// legacy panel (content.js) calls this through globalThis.__ajmFill.
import { detectFields, type FieldRef } from './detect';
import { applyValues, type ApplyResult } from './setters';
import type { FieldDescriptor } from '../../core/fill/kinds';

export interface FillApi {
  /** Describes the page's fields and remembers them for apply(). */
  detect: () => { fields: FieldDescriptor[]; unreachableFrames: number };
  apply: (values: { id: string; value: string }[]) => Promise<ApplyResult>;
}

export function createFillApi(root: ParentNode = document): FillApi {
  let refs = new Map<string, FieldRef>();
  return {
    detect: () => {
      const d = detectFields(root);
      refs = d.refs;
      return { fields: d.fields, unreachableFrames: d.unreachableFrames };
    },
    apply: (values) => applyValues(refs, values),
  };
}
