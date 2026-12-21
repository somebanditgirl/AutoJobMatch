// Validation errors after fill (P4.3): what the form says is wrong. Read
// from ARIA first (aria-invalid plus the messages its aria-describedby /
// aria-errormessage name), then the adapter's visible error elements.
// Messages are page text: the panel shows them as text only.
import type { AtsAdapter } from './adapters';
import { deepQueryAll, isVisible, type FieldRef } from './detect';
import { labelFor, textOf } from './labels';

export interface FieldError {
  /** The detected field it belongs to, when known. */
  fieldId: string | null;
  label: string;
  message: string;
}

function elementsOf(ref: FieldRef): Element[] {
  return ref.kind === 'radio' ? ref.radios.map((r) => r.el) : [ref.el];
}

function referenced(el: Element, attr: string): Element[] {
  const root = el.getRootNode() as Document | ShadowRoot;
  return (el.getAttribute(attr) ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => root.getElementById(id) ?? document.getElementById(id))
    .filter((x): x is HTMLElement => x !== null);
}

const ERRORISH = /error|invalid|alert/i;

function messageFor(el: Element): string {
  const named = [...referenced(el, 'aria-errormessage'), ...referenced(el, 'aria-describedby').filter((d) => ERRORISH.test(d.id) || d.getAttribute('role') === 'alert')];
  return named
    .filter(isVisible)
    .map(textOf)
    .filter(Boolean)
    .join(' ')
    .slice(0, 300);
}

/**
 * `labels`: the labels read at detection, so a message shown inside a label
 * doesn't end up in it.
 */
export function findValidationErrors(root: ParentNode, refs: ReadonlyMap<string, FieldRef>, adapter: AtsAdapter, labels: ReadonlyMap<string, string> = new Map()): FieldError[] {
  const out: FieldError[] = [];
  const labelOf = (id: string | null, el: Element | undefined) => (id !== null ? labels.get(id) : undefined) ?? (el ? labelFor(el) : '');
  const seen = new Set<Element>();
  const owner = new Map<Element, string>();
  for (const [id, ref] of refs) for (const el of elementsOf(ref)) owner.set(el, id);

  // 1. Fields the page marks invalid.
  for (const el of deepQueryAll<HTMLElement>(root, '[aria-invalid="true"]')) {
    if (!isVisible(el) && !owner.has(el)) continue;
    const message = messageFor(el);
    for (const m of [...referenced(el, 'aria-errormessage'), ...referenced(el, 'aria-describedby')]) seen.add(m);
    const fieldId = owner.get(el) ?? null;
    out.push({ fieldId, label: labelOf(fieldId, el), message: message || 'The form marks this field as invalid.' });
  }

  // 2. Visible error messages and alerts not already reported.
  const selectors = ['[role="alert"]', ...adapter.errorSelectors].join(', ');
  for (const el of deepQueryAll<HTMLElement>(root, selectors)) {
    if (seen.has(el) || !isVisible(el)) continue;
    const message = textOf(el).slice(0, 300);
    if (!message) continue;
    seen.add(el);
    // The field it sits beside: the nearest detected field in the same question block.
    let fieldId: string | null = null;
    for (let n: Element | null = el.parentElement, i = 0; n && i < 4 && fieldId === null; n = n.parentElement, i++) {
      for (const [f, id] of owner) if (n.contains(f)) { fieldId = id; break; }
    }
    const field = fieldId ? [...owner].find(([, id]) => id === fieldId)?.[0] : undefined;
    out.push({ fieldId, label: labelOf(fieldId, field), message });
  }
  return out;
}
