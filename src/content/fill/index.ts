// The fill engine's page side (P4.1, P4.3, P4.5): pick the ATS adapter,
// detect the form's fields, probe for blockers, apply the values the
// service worker chose and report validation errors. Element references
// stay here; the legacy panel (content.js) calls this through
// globalThis.__ajmFill.
import type { Probe } from '../../core/fill/blockers';
import type { FieldDescriptor } from '../../core/fill/kinds';
import { pickAdapter, type AtsAdapter, type AtsId } from './adapters';
import { probeBlockers } from './blockers';
import { detectFields, type FieldRef } from './detect';
import { findValidationErrors, type FieldError } from './errors';
import { applyValues } from './setters';
import { waitFor } from './wait';

export interface DetectResult {
  ats: { id: AtsId; name: string };
  fields: FieldDescriptor[];
  unreachableFrames: number;
  probes: Probe[];
}

export interface ApplyReport {
  filled: string[];
  failed: string[];
  /** What the form says is wrong once the values are in. */
  errors: FieldError[];
}

export interface FillApi {
  /** Describes the page's fields and remembers them for apply(). */
  detect: () => DetectResult;
  apply: (values: { id: string; value: string }[]) => Promise<ApplyReport>;
  /** The form's current validation errors (e.g. after the user tries to submit). */
  errors: () => FieldError[];
  /** Blocker probes only, without detecting fields. */
  probe: () => Probe[];
}

function ignored(ref: FieldRef, adapter: AtsAdapter): boolean {
  if (adapter.ignore.length === 0) return false;
  const sel = adapter.ignore.join(', ');
  return (ref.kind === 'radio' ? ref.radios.map((r) => r.el) : [ref.el]).some((el) => el.matches(sel));
}

export function createFillApi(doc: Document = document, loc: { hostname: string; pathname: string } = location): FillApi {
  let refs = new Map<string, FieldRef>();
  let labels = new Map<string, string>();
  let adapter = pickAdapter(loc, doc);
  let root: ParentNode = doc;

  return {
    detect: () => {
      adapter = pickAdapter(loc, doc);
      root = adapter.formRoot(doc) ?? doc;
      const d = detectFields(root);
      const fields = d.fields.filter((f) => {
        const ref = d.refs.get(f.id);
        if (ref && ignored(ref, adapter)) {
          d.refs.delete(f.id);
          return false;
        }
        return true;
      });
      refs = d.refs;
      labels = new Map(fields.map((f) => [f.id, f.label]));
      return { ats: { id: adapter.id, name: adapter.name }, fields, unreachableFrames: d.unreachableFrames, probes: probeBlockers(doc) };
    },
    apply: async (values) => {
      const { filled, failed } = await applyValues(refs, values);
      // Forms validate on blur or a tick later: wait briefly for messages to render.
      const errors = (await waitFor(() => {
        const e = findValidationErrors(root, refs, adapter, labels);
        return e.length > 0 ? e : null;
      }, { root: doc, timeoutMs: 400 })) ?? [];
      return { filled, failed, errors };
    },
    errors: () => findValidationErrors(root, refs, adapter, labels),
    probe: () => probeBlockers(doc),
  };
}
