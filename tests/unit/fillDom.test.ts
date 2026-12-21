// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { detectFields, type Detection } from '../../src/content/fill/detect';
import { createFillApi } from '../../src/content/fill/index';
import { groupLabelFor, labelFor, optionLabelFor } from '../../src/content/fill/labels';
import { applyValues, setCheckbox, setCombobox, setRadio, setSelect, setText } from '../../src/content/fill/setters';
import { waitFor } from '../../src/content/fill/wait';
import { resolveFields, type FillSources } from '../../src/core/fill/resolve';
import { defaultPreferences } from '../../src/core/preferences/schema';

/** Puts static test markup into the page (parsed, never from page or user data). */
function load(html: string): void {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  document.body.replaceChildren(...Array.from(doc.body.childNodes).map((n) => document.importNode(n, true)));
}
const fixture = (name: string) => readFileSync(`tests/fixtures/forms/${name}.html`, 'utf8');
function $(sel: string): HTMLElement;
function $<T extends Element>(sel: string, type: new () => T): T;
function $(sel: string, type: new () => Element = HTMLElement): Element {
  const el = document.querySelector(sel);
  if (!(el instanceof type)) throw new Error(`missing ${sel}`);
  return el;
}
const byId = (d: Detection, id: string) => d.fields.find((f) => f.id === id);

afterEach(() => {
  document.body.replaceChildren();
});

describe('labels', () => {
  it('reads <label for>, a wrapping label, aria-labelledby and aria-label', () => {
    load(`
      <label for="a">First name</label><input id="a">
      <label>Email <input id="b"></label>
      <span id="lb">Phone number</span><input id="c" aria-labelledby="lb">
      <input id="d" aria-label="City">`);
    expect(labelFor($('#a'))).toBe('First name');
    expect(labelFor($('#b'))).toBe('Email');
    expect(labelFor($('#c'))).toBe('Phone number');
    expect(labelFor($('#d'))).toBe('City');
  });

  it('prefers aria-labelledby over a generic <label for>', () => {
    load(`<div id="up">Resume/CV</div><label for="f">Attach</label><input id="f" type="file" aria-labelledby="up">`);
    expect(labelFor($('#f'))).toBe('Resume/CV');
  });

  it('does not take text from other controls inside a wrapping label', () => {
    // The legacy getElementLabel read the whole wrapper, option text included.
    load(`<label><div>Country</div><select id="s"><option>Canada</option><option>Mexico</option></select></label>`);
    expect(labelFor($('#s'))).toBe('Country');
  });

  it('falls back to the text before the field, then the placeholder', () => {
    load(`<div><div class="q">What is your notice period?</div><div><input id="n"></div></div><input id="p" placeholder="Pronouns">`);
    expect(labelFor($('#n'))).toBe('What is your notice period?');
    expect(labelFor($('#p'))).toBe('Pronouns');
  });

  it('skips hidden and aria-hidden text', () => {
    load(`<label for="x">Name <span aria-hidden="true">*</span><span hidden>secret</span></label><input id="x">`);
    expect(labelFor($('#x'))).toBe('Name');
  });

  it('reads a group question from its legend or the text before the group', () => {
    load(`
      <fieldset><legend>Do you need sponsorship?</legend><label><input type="radio" name="s" id="s1">Yes</label></fieldset>
      <div><div>Preferred shift</div><div><label><input type="radio" name="t" id="t1">Day</label><label><input type="radio" name="t" id="t2">Night</label></div></div>`);
    expect(groupLabelFor($('#s1'), null)).toBe('Do you need sponsorship?');
    expect(groupLabelFor($('#t1'), $('#t1').closest('div'))).toBe('Preferred shift');
  });

  it('uses a readable value over a label with a long description', () => {
    load(`<label><input type="radio" id="r" value="Hispanic or Latino">Hispanic or Latino A person of Cuban, Mexican or other Spanish origin.</label>
          <label><input type="radio" id="q" value="a1b2c3d4e5f6a7b8c9">Yes</label>`);
    expect(optionLabelFor($('#r', HTMLInputElement))).toBe('Hispanic or Latino');
    expect(optionLabelFor($('#q', HTMLInputElement))).toBe('Yes');
  });
});

describe('detectFields', () => {
  it('detects kinds, required flags and maxLength', () => {
    load(`
      <label for="e">Email</label><input id="e" type="email" required>
      <label for="t">Tel</label><input id="t" type="tel">
      <label for="c">Cover</label><textarea id="c" maxlength="500"></textarea>
      <label for="s">Size</label><select id="s"><option>S</option><option>M</option></select>
      <label for="f">Resume</label><input id="f" type="file" style="display:none">
      <label for="cb">Country</label><input id="cb" role="combobox" aria-required="true">`);
    const d = detectFields(document);
    expect(d.fields.map((f) => [f.id, f.kind])).toEqual([['e', 'email'], ['t', 'tel'], ['c', 'textarea'], ['s', 'select'], ['f', 'file'], ['cb', 'combobox']]);
    expect(byId(d, 'e')?.required).toBe(true);
    expect(byId(d, 'cb')?.required).toBe(true);
    expect(byId(d, 'c')?.maxLength).toBe(500);
    expect(byId(d, 's')?.options).toEqual(['S', 'M']);
  });

  it('skips hidden, aria-hidden, password, CAPTCHA and honeypot fields', () => {
    load(`
      <input id="h" type="hidden" name="token">
      <input id="d" style="display:none">
      <input id="a" aria-hidden="true" required>
      <input id="pw" type="password">
      <textarea id="g-recaptcha-response"></textarea>
      <input id="ok" aria-label="Name">`);
    expect(detectFields(document).fields.map((f) => f.id)).toEqual(['ok']);
  });

  it('keeps Ashby system fields', () => {
    load(`<label for="_systemfield_name">Name</label><input id="_systemfield_name" name="_systemfield_name">`);
    expect(detectFields(document).fields.map((f) => f.id)).toEqual(['_systemfield_name']);
  });

  it('groups radios, and same-named checkboxes, into one question each', () => {
    load(`
      <fieldset><legend>Sponsorship?</legend><label><input type="radio" name="sp" value="y">Yes</label><label><input type="radio" name="sp" value="n">No</label></fieldset>
      <div><div>Pronouns</div><div><label><input type="checkbox" name="pr" value="a">He/him</label><label><input type="checkbox" name="pr" value="b">She/her</label></div></div>
      <label><input type="checkbox" name="agree">I agree</label>`);
    const d = detectFields(document);
    expect(d.fields.map((f) => [f.id, f.kind, f.label, f.options])).toEqual([
      ['radio:sp', 'radio', 'Sponsorship?', ['Yes', 'No']],
      ['checks:pr', 'radio', 'Pronouns', ['He/him', 'She/her']],
      ['agree', 'checkbox', 'I agree', []],
    ]);
  });

  it('gives every field a unique id', () => {
    load(`<input aria-label="A"><input aria-label="B"><input id="x" aria-label="C"><input name="x" aria-label="D">`);
    const ids = detectFields(document).fields.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(4);
  });

  it('reads fields inside open shadow roots', () => {
    load(`<div id="host"></div>`);
    const shadow = $('#host').attachShadow({ mode: 'open' });
    const label = document.createElement('label');
    label.htmlFor = 'in-shadow';
    label.textContent = 'Last name';
    const input = document.createElement('input');
    input.id = 'in-shadow';
    shadow.append(label, input);
    const d = detectFields(document);
    expect(d.fields.map((f) => [f.id, f.label])).toEqual([['in-shadow', 'Last name']]);
  });

  it('counts frames it cannot read', () => {
    load(`<iframe id="fr"></iframe>`);
    Object.defineProperty($('#fr'), 'contentDocument', { get: () => null });
    expect(detectFields(document).unreachableFrames).toBe(1);
  });
});

describe('setters', () => {
  it('sets text through the native setter and fires input, change and blur', () => {
    load(`<input id="t">`);
    const el = $('#t', HTMLInputElement);
    const seen: string[] = [];
    for (const t of ['input', 'change', 'blur']) el.addEventListener(t, () => seen.push(t));
    // A framework-style override on the instance must not swallow the value.
    const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    Object.defineProperty(el, 'value', { configurable: true, get: () => proto?.get?.call(el) as string, set: () => undefined });
    expect(setText(el, 'Sam')).toBe(true);
    expect(seen).toEqual(['input', 'change', 'blur']);
  });

  it('selects options by text, case-insensitively, and fails on a missing one', () => {
    load(`<select id="s"><option value="">Select</option><option value="2">Female</option></select>`);
    const el = $('#s', HTMLSelectElement);
    expect(setSelect(el, 'female')).toBe(true);
    expect(el.value).toBe('2');
    expect(setSelect(el, 'Other')).toBe(false);
  });

  it('checks one radio, and one checkbox of a group, clearing the others', () => {
    load(`<input type="radio" name="r" id="r1"><input type="radio" name="r" id="r2">
          <input type="checkbox" name="c" id="c1" checked><input type="checkbox" name="c" id="c2">`);
    expect(setRadio([{ el: $('#r1', HTMLInputElement), text: 'Yes' }, { el: $('#r2', HTMLInputElement), text: 'No' }], 'No')).toBe(true);
    expect($('#r2', HTMLInputElement).checked).toBe(true);
    const c1 = $('#c1', HTMLInputElement);
    const c2 = $('#c2', HTMLInputElement);
    expect(setRadio([{ el: c1, text: 'Yes' }, { el: c2, text: 'No' }], 'No')).toBe(true);
    expect([c1.checked, c2.checked]).toEqual([false, true]);
    expect(setRadio([{ el: c1, text: 'Yes' }], 'Maybe')).toBe(false);
  });

  it('sets a checkbox to the wanted state', () => {
    load(`<input type="checkbox" id="c">`);
    const el = $('#c', HTMLInputElement);
    expect(setCheckbox(el, true)).toBe(true);
    expect(setCheckbox(el, true)).toBe(true);
    expect(el.checked).toBe(true);
  });

  it('picks a combobox option once it appears, and reports a missing one', async () => {
    load(`<div><input id="cb" role="combobox" aria-controls="lb"><div id="lb" role="listbox"></div></div>`);
    const input = $('#cb', HTMLInputElement);
    const list = $('#lb');
    // A React-Select-like widget: options render after typing; picking one sets the value.
    input.addEventListener('input', () => {
      queueMicrotask(() => {
        list.replaceChildren(
          ...['Canada', 'United States'].map((t) => {
            const o = document.createElement('div');
            o.setAttribute('role', 'option');
            o.textContent = t;
            o.addEventListener('click', () => {
              list.replaceChildren();
              input.value = t;
            });
            return o;
          }),
        );
      });
    });
    expect(await setCombobox(input, 'United States', 500)).toBe(true);
    expect(input.value).toBe('United States');
    expect(await setCombobox(input, 'Atlantis', 100)).toBe(false);
  });

  it('applies values by id and reports failures', async () => {
    load(`<label for="a">First</label><input id="a"><label for="s">Size</label><select id="s"><option>S</option></select>`);
    const d = detectFields(document);
    const r = await applyValues(d.refs, [{ id: 'a', value: 'Sam' }, { id: 's', value: 'XL' }, { id: 'unknown', value: 'x' }]);
    expect(r).toEqual({ filled: ['a'], failed: ['s'] });
  });
});

describe('waitFor', () => {
  it('resolves when the DOM changes and times out with null', async () => {
    load(`<div id="w"></div>`);
    const p = waitFor(() => document.querySelector('#late'), { timeoutMs: 500 });
    const late = document.createElement('span');
    late.id = 'late';
    $('#w').append(late);
    expect(await p).toBe(late);
    expect(await waitFor(() => document.querySelector('#never'), { timeoutMs: 20 })).toBeNull();
  });
});

// ── Fixture forms (sanitized; AGENTS §9) ──────────────────────────────────

function sources(): FillSources {
  const p = defaultPreferences();
  return {
    contact: { name: 'Sam Example', email: 'sam@example.com', phone: '+1 555 0100', location: 'Austin, TX', linkedin: 'https://linkedin.com/in/sam-example', website: 'https://sam.example', github: 'https://github.com/sam-example' },
    claims: [],
    sensitive: { ...p.sensitive, workAuthorization: [{ country: 'United States', authorized: 'yes' }], sponsorship: 'no', relocation: 'no', criminalHistory: 'no' },
    salary: { ...p.salary, target: 150000 },
    qa: [],
    now: Date.UTC(2026, 11, 20),
  };
}

describe('fixture forms', () => {
  it('Greenhouse: labels, uploads and the hidden required input', () => {
    load(fixture('greenhouse'));
    const d = detectFields(document);
    expect(byId(d, 'resume')).toMatchObject({ kind: 'file', label: 'Resume/CV *', required: true });
    expect(byId(d, 'question_1003')).toMatchObject({ kind: 'combobox', required: true });
    expect(d.fields.some((f) => f.hints.name === 'question_1003')).toBe(false);
    expect(d.fields.some((f) => /captcha/i.test(f.id))).toBe(false);
    const r = resolveFields(d.fields, sources());
    const value = (id: string) => r.find((x) => x.id === id);
    expect(value('first_name')).toMatchObject({ status: 'filled', value: 'Sam' });
    expect(value('question_1003')).toMatchObject({ status: 'filled', value: 'Yes', source: 'preferences' });
    expect(value('question_1004')).toMatchObject({ status: 'filled', value: 'No', source: 'preferences' });
    expect(value('gender')).toMatchObject({ status: 'filled', value: 'Decline To Self Identify' });
    expect(value('veteran_status')).toMatchObject({ status: 'filled', value: "I don't wish to answer" });
  });

  it('Lever: wrapping labels, checkbox questions, EEO and signatures', () => {
    load(fixture('lever'));
    const d = detectFields(document);
    expect(byId(d, 'name')).toMatchObject({ kind: 'text', label: 'Full name ✱', required: true });
    expect(byId(d, 'checks:cards[card-a][field0]')).toMatchObject({ kind: 'radio', options: ['Yes', 'No'], required: true });
    expect(byId(d, 'radio:eeo[race]')?.options).toEqual(['Hispanic or Latino', 'White (Not Hispanic or Latino)', 'Decline to self-identify']);
    expect(d.fields.some((f) => f.id === 'customPronouns')).toBe(false);
    const r = resolveFields(d.fields, sources());
    const value = (id: string) => r.find((x) => x.id === id);
    expect(value('name')).toMatchObject({ status: 'filled', value: 'Sam Example' });
    expect(value('urls[GitHub]')).toMatchObject({ status: 'filled', value: 'https://github.com/sam-example' });
    expect(value('checks:cards[card-a][field0]')).toMatchObject({ status: 'filled', value: 'Yes' });
    expect(value('cards[card-a][field1]')).toMatchObject({ status: 'filled', value: '150000' });
    expect(value('eeo[disabilitySignature]')).toMatchObject({ status: 'needs_user', reason: 'consent' });
    expect(value('radio:eeo[race]')).toMatchObject({ status: 'filled', value: 'Decline to self-identify' });
  });

  it('Ashby: system fields, yes/no radios and the acknowledgement', () => {
    load(fixture('ashby'));
    const d = detectFields(document);
    expect(byId(d, '_systemfield_resume')).toMatchObject({ kind: 'file', required: true });
    const r = resolveFields(d.fields, sources());
    const value = (id: string) => r.find((x) => x.id === id);
    expect(value('_systemfield_name')).toMatchObject({ status: 'filled', value: 'Sam Example' });
    expect(value('radio:field-sponsor')).toMatchObject({ status: 'filled', value: 'No' });
    expect(value('field-relocate')).toMatchObject({ status: 'filled', value: 'No' });
    expect(value('field-ack')).toMatchObject({ status: 'needs_user', reason: 'consent' });
  });

  it('fills a fixture end to end through the page API', async () => {
    load(fixture('ashby'));
    const api = createFillApi(document, { hostname: 'jobs.ashbyhq.com', pathname: '/acme/apply' });
    const { fields } = api.detect();
    const values = resolveFields(fields, sources()).flatMap((x) => (x.status === 'filled' && x.id !== 'field-location' ? [{ id: x.id, value: x.value }] : []));
    const res = await api.apply(values);
    expect(res.failed).toEqual([]);
    expect($('#_systemfield_email', HTMLInputElement).value).toBe('sam@example.com');
    expect($('input[name="field-sponsor"][value="false"]', HTMLInputElement).checked).toBe(true);
    expect($('#field-relocate', HTMLSelectElement).value).toBe('No');
  });
});
