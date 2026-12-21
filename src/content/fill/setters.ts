// Putting values into fields (P4.1, AGENTS §5.5): the native prototype
// setter (so React and friends see the change), then input → change → blur,
// bubbling, then a check that the value stuck. Custom widgets each have
// their own handler. Waits use MutationObserver with a timeout, never fixed
// sleeps.
import { norm } from '../../core/fill/options';
import type { FieldRef } from './detect';
import { textOf } from './labels';
import { waitFor } from './wait';

function fire(el: Element, ...types: string[]): void {
  for (const t of types) el.dispatchEvent(new Event(t, { bubbles: true }));
}

function nativeSet(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  if (desc?.set) desc.set.call(el, value);
  else el.value = value;
}

export function setText(el: HTMLInputElement | HTMLTextAreaElement, value: string): boolean {
  el.focus();
  nativeSet(el, value);
  fire(el, 'input', 'change', 'blur');
  return el.value === value;
}

export function setSelect(el: HTMLSelectElement, option: string): boolean {
  const want = norm(option);
  const opt = Array.from(el.options).find((o) => o.text.trim() === option) ?? Array.from(el.options).find((o) => norm(o.text) === want);
  if (!opt) return false;
  nativeSet(el, opt.value);
  fire(el, 'input', 'change', 'blur');
  return el.value === opt.value;
}

export function setRadio(radios: { el: HTMLInputElement; text: string }[], option: string): boolean {
  const want = norm(option);
  const hit = radios.find((r) => r.text === option) ?? radios.find((r) => norm(r.text) === want);
  if (!hit) return false;
  // click() checks it and fires click, input and change the way a user's click does.
  if (!hit.el.checked) hit.el.click();
  // A checkbox group answered with one option: clear the others (radios clear themselves).
  for (const r of radios) if (r !== hit && r.el.type === 'checkbox' && r.el.checked) r.el.click();
  return hit.el.checked && radios.every((r) => r === hit || !r.el.checked);
}

export function setCheckbox(el: HTMLInputElement, checked: boolean): boolean {
  if (el.checked !== checked) el.click();
  return el.checked === checked;
}

/** Attaches a file to a file input (DataTransfer is the only way a script can). */
export function setFile(el: HTMLInputElement, file: File): boolean {
  const dt = new DataTransfer();
  dt.items.add(file);
  el.files = dt.files;
  fire(el, 'input', 'change');
  return el.files.length === 1 && el.files[0]?.name === file.name;
}

function press(el: Element): void {
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
}

function optionsFor(el: Element): HTMLElement[] {
  const id = el.getAttribute('aria-controls') ?? el.getAttribute('aria-owns');
  const lb = id ? document.getElementById(id) : null;
  const scope: ParentNode = lb ?? document;
  return Array.from(scope.querySelectorAll<HTMLElement>('[role="option"]')).filter((o) => o.getAttribute('aria-disabled') !== 'true');
}

function pick(options: HTMLElement[], option: string): HTMLElement | null {
  const want = norm(option);
  const exact = options.find((o) => norm(textOf(o)) === want);
  if (exact) return exact;
  const partial = options.filter((o) => {
    const t = norm(textOf(o));
    return t.includes(want) || (t.length >= 3 && want.includes(t));
  });
  return partial.length === 1 ? (partial[0] ?? null) : null;
}

/**
 * A combobox (React-Select, Workday prompts, ARIA listboxes): open it, type
 * to filter when it's a text box, wait for options, click the one that
 * matches, and check the widget shows it.
 */
export async function setCombobox(el: HTMLElement, option: string, timeoutMs = 2_000): Promise<boolean> {
  el.focus();
  press(el);
  if (el instanceof HTMLInputElement) {
    nativeSet(el, option);
    fire(el, 'input');
  }
  const target = await waitFor(() => pick(optionsFor(el), option), { timeoutMs });
  if (!target) {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return false;
  }
  press(target);
  // It stuck when the option reports selected, or the widget (not its open list) shows the text.
  const want = norm(option);
  const shown = await waitFor(
    () => {
      if (target.getAttribute('aria-selected') === 'true') return true;
      if (el instanceof HTMLInputElement && norm(el.value) === want) return true;
      let n: HTMLElement | null = el;
      for (let i = 0; n && i < 4; i++, n = n.parentElement) {
        if (!n.contains(target) && norm(textOf(n)).includes(want)) return true;
      }
      return false;
    },
    { timeoutMs },
  );
  return shown === true;
}

export interface ApplyResult {
  filled: string[];
  failed: string[];
}

/** Applies values to detected fields, in order. Values for unknown ids are ignored. */
export async function applyValues(refs: Map<string, FieldRef>, values: readonly { id: string; value: string }[]): Promise<ApplyResult> {
  const out: ApplyResult = { filled: [], failed: [] };
  for (const { id, value } of values) {
    const ref = refs.get(id);
    if (!ref) continue;
    let ok: boolean;
    try {
      switch (ref.kind) {
        case 'radio':
          ok = setRadio(ref.radios, value);
          break;
        case 'select':
          ok = ref.el instanceof HTMLSelectElement && setSelect(ref.el, value);
          break;
        case 'checkbox':
          ok = ref.el instanceof HTMLInputElement && setCheckbox(ref.el, /^(yes|true|on|checked)$/i.test(value.trim()));
          break;
        case 'combobox':
          ok = await setCombobox(ref.el, value);
          break;
        case 'file':
          ok = false; // Files are attached by setFile with a File, not a string.
          break;
        default:
          ok = (ref.el instanceof HTMLInputElement || ref.el instanceof HTMLTextAreaElement) && setText(ref.el, value);
      }
    } catch {
      ok = false;
    }
    (ok ? out.filled : out.failed).push(id);
  }
  return out;
}
