// Finding the form's fields (P4.1). Runs in the page (semi-trusted): it
// reads the DOM and describes each field to the service worker, keeping
// element references here, so nothing but descriptors crosses the message
// boundary. Open shadow roots are searched; cross-origin frames can't be,
// and are counted so the panel can say so instead of failing silently.
// (Closed shadow roots are invisible from outside and can't be counted.)
import { isBlockedFieldName } from '../../core/fill/eligible';
import { MAX_FIELDS, type FieldDescriptor, type FieldKind } from '../../core/fill/kinds';
import { groupLabelFor, labelFor, optionLabelFor, textOf } from './labels';

/** The nearest element containing every one of `els`. */
function commonAncestor(els: readonly Element[]): Element | null {
  let anc: Element | null = els[0]?.parentElement ?? null;
  while (anc && !els.every((e) => anc?.contains(e))) anc = anc.parentElement;
  return anc;
}

export type FieldRef =
  /** A radio group, or a group of same-named checkboxes answered with one option. */
  | { kind: 'radio'; radios: { el: HTMLInputElement; text: string }[] }
  | { kind: Exclude<FieldKind, 'radio'>; el: HTMLElement };

export interface Detection {
  fields: FieldDescriptor[];
  refs: Map<string, FieldRef>;
  /** Frames on the page this script can't see into (other origins). */
  unreachableFrames: number;
}

/** querySelectorAll that also searches open shadow roots. */
export function deepQueryAll<T extends Element>(root: ParentNode, selector: string): T[] {
  const out: T[] = [...root.querySelectorAll<T>(selector)];
  for (const el of Array.from(root.querySelectorAll('*'))) {
    if (el.shadowRoot) out.push(...deepQueryAll<T>(el.shadowRoot, selector));
  }
  return out;
}

export function isVisible(el: Element): boolean {
  for (let n: Element | null = el, i = 0; n && i < 12; n = n.parentElement, i++) {
    if (n.hasAttribute('hidden')) return false;
    const st = getComputedStyle(n);
    if (st.display === 'none' || st.visibility === 'hidden') return false;
  }
  return true;
}

function eligible(el: Element): boolean {
  return ![el.id, el.getAttribute('name'), el.getAttribute('data-testid'), el.getAttribute('data-automation-id')].some(isBlockedFieldName);
}

const INPUT_KINDS: Record<string, Exclude<FieldKind, 'radio'>> = {
  text: 'text',
  search: 'text',
  email: 'email',
  tel: 'tel',
  url: 'url',
  number: 'number',
  date: 'date',
  month: 'date',
  file: 'file',
  checkbox: 'checkbox',
};

function isCombobox(el: Element): boolean {
  const popup = el.getAttribute('aria-haspopup');
  return el.getAttribute('role') === 'combobox' || popup === 'listbox' || (el.hasAttribute('aria-autocomplete') && el.getAttribute('aria-autocomplete') !== 'none');
}

/** Options a combobox already lists (aria-controls / aria-owns); many list none until opened. */
function listedOptions(el: Element): string[] {
  const id = el.getAttribute('aria-controls') ?? el.getAttribute('aria-owns');
  const root = el.getRootNode() as Document | ShadowRoot;
  const lb = id ? (root.getElementById(id) ?? document.getElementById(id)) : null;
  if (!lb) return [];
  return Array.from(lb.querySelectorAll('[role="option"]')).map(textOf).filter(Boolean).slice(0, 300);
}

function hintsOf(el: Element) {
  const a = (n: string) => (el.getAttribute(n) ?? '').slice(0, 200);
  return { name: a('name'), id: el.id.slice(0, 200), autocomplete: a('autocomplete'), automationId: a('data-automation-id') || a('data-qa') || a('data-testid'), placeholder: a('placeholder'), accept: a('accept') };
}

export function detectFields(root: ParentNode = document): Detection {
  const fields: FieldDescriptor[] = [];
  const refs = new Map<string, FieldRef>();
  const used = new Set<string>();
  let n = 0;
  const idFor = (base: string) => {
    let id = (base || `ajm-${String(++n)}`).slice(0, 180);
    if (used.has(id)) id = `${id}#${String(++n)}`;
    used.add(id);
    return id;
  };
  const push = (f: Omit<FieldDescriptor, 'id'>, base: string, ref: FieldRef) => {
    if (fields.length >= MAX_FIELDS) return;
    const id = idFor(base);
    fields.push({ ...f, id });
    refs.set(id, ref);
  };

  const radios = new Map<string, HTMLInputElement[]>();
  const boxes = new Map<string, HTMLInputElement[]>();
  const controls = deepQueryAll<HTMLElement>(root, 'input, select, textarea, [role="combobox"]:not(input)');
  for (const el of controls) {
    if (!eligible(el) || el.getAttribute('aria-hidden') === 'true') continue;
    if (el instanceof HTMLInputElement) {
      const type = (el.getAttribute('type') ?? 'text').toLowerCase();
      if (['hidden', 'submit', 'button', 'reset', 'image', 'password'].includes(type)) continue;
      if (type === 'radio') {
        if (!el.name || !isVisible(el)) continue;
        radios.set(el.name, [...(radios.get(el.name) ?? []), el]);
        continue;
      }
      // File inputs are often hidden behind a styled button; keep them.
      if (type !== 'file' && !isVisible(el)) continue;
      if (type === 'checkbox' && el.name) {
        boxes.set(el.name, [...(boxes.get(el.name) ?? []), el]);
        continue;
      }
      const kind: Exclude<FieldKind, 'radio'> = isCombobox(el) ? 'combobox' : (INPUT_KINDS[type] ?? 'text');
      const label = kind === 'checkbox' ? labelFor(el) || optionLabelFor(el) : labelFor(el);
      const maxLength = el.maxLength > 0 ? el.maxLength : null;
      push(
        { kind, label, hints: hintsOf(el), required: el.required || el.getAttribute('aria-required') === 'true', options: kind === 'combobox' ? listedOptions(el) : [], maxLength },
        el.id || el.name,
        { kind, el },
      );
    } else if (el instanceof HTMLTextAreaElement) {
      if (!isVisible(el)) continue;
      push({ kind: 'textarea', label: labelFor(el), hints: hintsOf(el), required: el.required, options: [], maxLength: el.maxLength > 0 ? el.maxLength : null }, el.id || el.name, { kind: 'textarea', el });
    } else if (el instanceof HTMLSelectElement) {
      // Hidden native selects often back a custom widget; setting them works where the widget listens.
      const options = Array.from(el.options).map((o) => o.text.trim()).filter(Boolean).slice(0, 300);
      if (options.length === 0) continue;
      push({ kind: 'select', label: labelFor(el), hints: hintsOf(el), required: el.required, options, maxLength: null }, el.id || el.name, { kind: 'select', el });
    } else if (isVisible(el)) {
      // A non-input combobox (a div with role="combobox").
      push({ kind: 'combobox', label: labelFor(el), hints: hintsOf(el), required: el.getAttribute('aria-required') === 'true', options: listedOptions(el), maxLength: null }, el.id, { kind: 'combobox', el });
    }
  }

  const pushGroup = (name: string, group: HTMLInputElement[], prefix: string) => {
    const first = group[0];
    if (!first) return;
    const opts = group.map((el) => ({ el, text: optionLabelFor(el) })).filter((o) => o.text);
    if (opts.length === 0) return;
    const label = groupLabelFor(first, commonAncestor(group)) || name.replace(/[_-]+/g, ' ');
    push(
      { kind: 'radio', label, hints: hintsOf(first), required: group.some((r) => r.required), options: opts.map((o) => o.text), maxLength: null },
      `${prefix}:${name}`,
      { kind: 'radio', radios: opts },
    );
  };
  for (const [name, group] of radios) pushGroup(name, group, 'radio');
  for (const [name, group] of boxes) {
    const only = group[0];
    if (group.length > 1) pushGroup(name, group, 'checks');
    else if (only) push({ kind: 'checkbox', label: labelFor(only) || optionLabelFor(only), hints: hintsOf(only), required: only.required, options: [], maxLength: null }, only.id || only.name, { kind: 'checkbox', el: only });
  }

  let unreachableFrames = 0;
  for (const f of deepQueryAll<HTMLIFrameElement>(root, 'iframe')) {
    let doc: Document | null;
    try {
      doc = f.contentDocument;
    } catch {
      doc = null;
    }
    if (!doc && isVisible(f)) unreachableFrames++;
  }

  return { fields, refs, unreachableFrames };
}
