// Field labels (AGENTS §5.5): label associations first (aria-labelledby,
// <label for>, wrapping label, aria-label), then nearby text (fieldset
// legend, the text just before the field), placeholder last. Stable
// attributes are read separately, as hints. Generated class names are
// never used.

const CONTROL = 'input, select, textarea, button, option, [role="combobox"], [role="listbox"]';
const MAX = 500;

/** Visible-ish text of a node, without the text of form controls inside it. */
export function textOf(node: Node): string {
  const parts: string[] = [];
  const walk = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) {
      parts.push(n.textContent ?? '');
      return;
    }
    if (!(n instanceof Element)) return;
    if (n.matches(`${CONTROL}, script, style, template, noscript`)) return;
    if (n.getAttribute('aria-hidden') === 'true' || n.hasAttribute('hidden')) return;
    // Hidden error messages and helper text often sit inside the label (Lever).
    if (n !== node && getComputedStyle(n).display === 'none') return;
    for (const c of Array.from(n.childNodes)) walk(c);
  };
  walk(node);
  return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, MAX);
}

function rootOf(el: Element): Document | ShadowRoot {
  const r = el.getRootNode();
  return r instanceof ShadowRoot ? r : document;
}

function byIds(el: Element, attr: string): string {
  const ids = (el.getAttribute(attr) ?? '').split(/\s+/).filter(Boolean);
  const root = rootOf(el);
  return ids
    .map((id) => root.getElementById(id) ?? document.getElementById(id))
    .filter((x): x is HTMLElement => x !== null)
    .map(textOf)
    .join(' ')
    .trim();
}

type Labelled = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

function associated(el: Element): string {
  // aria-labelledby names the field over any <label> (accessible-name order):
  // Greenhouse labels a hidden file input "Attach" and points it at "Resume/CV".
  const by = byIds(el, 'aria-labelledby');
  if (by) return by;
  const labels = 'labels' in el ? (el as Labelled).labels : null;
  if (labels && labels.length > 0) {
    const t = [...new Set(Array.from(labels))].map(textOf).filter(Boolean).join(' ');
    if (t) return t;
  }
  if (el.id) {
    const forLabel = rootOf(el).querySelector(`label[for="${CSS.escape(el.id)}"]`);
    if (forLabel) {
      const t = textOf(forLabel);
      if (t) return t;
    }
  }
  const wrapping = el.closest('label');
  if (wrapping) {
    const t = textOf(wrapping);
    if (t) return t;
  }
  return (el.getAttribute('aria-label') ?? '').trim();
}

/** Text just before the field, in it or its nearest wrappers, that isn't itself around another field. */
function nearby(el: Element): string {
  let node: Element | null = el;
  for (let depth = 0; node && depth < 4; depth++) {
    let prev = node.previousElementSibling;
    while (prev) {
      if (!prev.matches(CONTROL) && prev.querySelector(CONTROL) === null) {
        const t = textOf(prev);
        if (t) return t;
      } else break;
      prev = prev.previousElementSibling;
    }
    node = node.parentElement;
    if (node?.matches('form, body')) break;
  }
  return '';
}

function legendOf(el: Element): string {
  const fs = el.closest('fieldset');
  const legend = fs?.querySelector(':scope > legend');
  if (legend) return textOf(legend);
  const group = el.closest('[role="radiogroup"], [role="group"]');
  if (group) return byIds(group, 'aria-labelledby') || (group.getAttribute('aria-label') ?? '').trim();
  return '';
}

/** The question a field asks. */
export function labelFor(el: Element): string {
  return (associated(el) || nearby(el) || (el.getAttribute('placeholder') ?? '').trim()).slice(0, MAX);
}

/** The question a radio group (or checkbox group) asks: legend or group label, then the text before the group. */
export function groupLabelFor(first: Element, common: Element | null): string {
  const g = legendOf(first);
  if (g) return g.slice(0, MAX);
  const container = common ?? first.parentElement;
  return (container ? nearby(container) : '').slice(0, MAX);
}

/** A value attribute a person could read ("Yes", "Decline to self-identify"), not an id. */
function readableValue(v: string): boolean {
  return /[a-z]/i.test(v) && v !== 'on' && v.length <= 120 && !/^[0-9a-f-]{16,}$/i.test(v);
}

/** One radio's or checkbox's own text (its option). */
export function optionLabelFor(el: HTMLInputElement): string {
  const own = associated(el);
  // Labels often carry a description after the option ("Hispanic or Latino A person of…"): the value is the option.
  if (own && readableValue(el.value) && own.startsWith(el.value) && own.length > el.value.length + 20) return el.value;
  if (own) return own;
  const next = el.nextSibling;
  if (next?.nodeType === Node.TEXT_NODE && next.textContent?.trim()) return next.textContent.trim().slice(0, 200);
  if (next instanceof Element && !next.matches(CONTROL)) {
    const t = textOf(next);
    if (t) return t.slice(0, 200);
  }
  return el.value && el.value !== 'on' ? el.value.slice(0, 200) : '';
}
