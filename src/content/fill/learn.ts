// Learns from applications the user fills in themselves.
//
// Notes which form fields the user changes (trusted input events only: the
// fill engine's own setters dispatch synthetic events, which a page can't
// pass off as trusted either). When the user submits the form, or clicks
// "Mark applied" in the panel, it reads those fields' labels and values and
// hands them to the service worker, which turns them into Q&A *suggestions*
// the user must accept (Hard Rule 2). Nothing here leaves the device.
//
// Skipped on the page already, to send as little as possible: uploads,
// checkboxes (often consent boxes, which the user should read each time),
// passwords (never detected), and sensitive questions (Hard Rule 3). The
// worker re-checks everything.
import { isSensitiveField } from '../../core/fill/dictionary';
import type { FieldDescriptor } from '../../core/fill/kinds';
import type { FieldRef } from './detect';

export const LEARN_MAX_FIELDS = 100;
export const LEARN_VALUE_MAX = 4_000;

export interface LearnedField {
  field: FieldDescriptor;
  value: string;
}

/** The control elements behind a detected field. */
export function elementsOf(ref: FieldRef): HTMLElement[] {
  return ref.kind === 'radio' ? ref.radios.map((r) => r.el) : [ref.el];
}

/** The field's current answer as the user sees it, or '' when it has none worth learning. */
export function readValue(ref: FieldRef): string {
  switch (ref.kind) {
    case 'radio':
      return ref.radios.find((r) => r.el.checked)?.text.trim() ?? '';
    case 'select': {
      if (!(ref.el instanceof HTMLSelectElement)) return '';
      const opt = ref.el.options[ref.el.selectedIndex];
      // A placeholder option ("Select…") has an empty value.
      return opt && opt.value !== '' ? opt.text.trim() : '';
    }
    case 'checkbox':
    case 'file':
      return '';
    case 'combobox':
      // Custom widgets often keep the choice outside the input; learn only what's in it.
      return ref.el instanceof HTMLInputElement ? ref.el.value.trim() : '';
    default:
      return ref.el instanceof HTMLInputElement || ref.el instanceof HTMLTextAreaElement ? ref.el.value.trim() : '';
  }
}

/**
 * Every field's value for the application record (P5.5): what the form
 * holds when the user marks it applied. Checkboxes read Yes/No; uploads give
 * the file name, never the file. Empty fields are left out.
 */
export function submittedValues(fields: readonly FieldDescriptor[], refs: ReadonlyMap<string, FieldRef>): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  for (const field of fields) {
    if (out.length >= 300) break;
    const ref = refs.get(field.id);
    if (!ref) continue;
    let value: string;
    if (ref.kind === 'checkbox') value = ref.el instanceof HTMLInputElement && ref.el.checked ? 'Yes' : 'No';
    else if (ref.kind === 'file') value = ref.el instanceof HTMLInputElement ? Array.from(ref.el.files ?? []).map((f) => f.name).join(', ') : '';
    else value = readValue(ref);
    if (!value) continue;
    out.push({ label: (field.label || field.hints.name || field.id).slice(0, 1_000), value: value.slice(0, LEARN_VALUE_MAX) });
  }
  return out;
}

/** Fields the user touched that have a value worth suggesting. Pure apart from reading the DOM. */
export function collectLearned(
  fields: readonly FieldDescriptor[],
  refs: ReadonlyMap<string, FieldRef>,
  touched: ReadonlySet<Element>,
  filledByTool: WeakMap<Element, string>,
): LearnedField[] {
  const out: LearnedField[] = [];
  for (const field of fields) {
    if (out.length >= LEARN_MAX_FIELDS) break;
    const ref = refs.get(field.id);
    if (!ref || !field.label.trim() || isSensitiveField(field)) continue;
    const els = elementsOf(ref);
    if (!els.some((el) => touched.has(el))) continue;
    const value = readValue(ref);
    if (!value || value.length > LEARN_VALUE_MAX) continue;
    // The user touched it but left the value the tool put there: nothing new.
    if (els.some((el) => filledByTool.get(el) === value)) continue;
    out.push({ field, value });
  }
  return out;
}

const SUBMIT_TEXT = /\b(submit|send)\b|^apply$|^apply now$|^finish$/i;

/** True for a click on something that submits an application. */
export function isSubmitClick(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const btn = target.closest('button, input[type="submit"], [role="button"]');
  if (!btn) return false;
  if (btn instanceof HTMLInputElement) return btn.type === 'submit';
  const text = btn.textContent.replace(/\s+/g, ' ').trim();
  return (btn instanceof HTMLButtonElement && btn.type === 'submit' && btn.form !== null) || SUBMIT_TEXT.test(text);
}

export interface Learner {
  /** Records that the tool set `el` to `value`, so leaving it unchanged isn't learned. */
  noteFilled: (el: Element, value: string) => void;
  /** Collects and sends what's new. Resolves to the number of fields sent. */
  flush: () => number;
  /** Removes the listeners (tests). */
  stop: () => void;
}

/**
 * Watches `doc` for the user's own edits. `snapshot` detects the form's
 * fields at flush time; `send` delivers them to the worker.
 */
export function createLearner(
  doc: Document,
  snapshot: () => { fields: FieldDescriptor[]; refs: Map<string, FieldRef> },
  send: (learned: LearnedField[]) => void,
  /** Tests only: happy-dom can't create trusted events. */
  trusted: (e: Event) => boolean = (e) => e.isTrusted,
): Learner {
  const touched = new Set<Element>();
  const filledByTool = new WeakMap<Element, string>();
  const sent = new Set<string>();

  const onInput = (e: Event) => {
    if (!trusted(e)) return;
    // composedPath reaches into open shadow roots, where e.target is the host.
    const el = e.composedPath()[0];
    if (el instanceof Element) touched.add(el);
  };

  const flush = (): number => {
    if (touched.size === 0) return 0;
    const { fields, refs } = snapshot();
    const fresh = collectLearned(fields, refs, touched, filledByTool).filter((l) => !sent.has(`${l.field.label}\u0000${l.value}`));
    if (fresh.length === 0) return 0;
    for (const l of fresh) sent.add(`${l.field.label}\u0000${l.value}`);
    send(fresh);
    return fresh.length;
  };

  const onSubmit = (e: Event) => {
    if (trusted(e)) flush();
  };
  const onClick = (e: Event) => {
    if (trusted(e) && isSubmitClick(e.composedPath()[0] ?? null)) flush();
  };

  doc.addEventListener('input', onInput, true);
  doc.addEventListener('change', onInput, true);
  doc.addEventListener('submit', onSubmit, true);
  doc.addEventListener('click', onClick, true);

  return {
    noteFilled: (el, value) => {
      filledByTool.set(el, value.trim());
    },
    flush,
    stop: () => {
      doc.removeEventListener('input', onInput, true);
      doc.removeEventListener('change', onInput, true);
      doc.removeEventListener('submit', onSubmit, true);
      doc.removeEventListener('click', onClick, true);
    },
  };
}
