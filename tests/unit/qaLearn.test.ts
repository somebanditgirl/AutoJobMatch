// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectFields } from '../../src/content/fill/detect';
import { collectLearned, createLearner, isSubmitClick, readValue, submittedValues, type LearnedField } from '../../src/content/fill/learn';
import { applyValues } from '../../src/content/fill/setters';
import { learnFromForm, sourceLabel } from '../../src/background/qa/learnService';
import type { FieldDescriptor } from '../../src/core/fill/kinds';
import { learnQa, QA_MAX, questionKey, skipReason, type QaEntry } from '../../src/core/qa/learn';
import { admitMessage } from '../../src/background/messaging/router';

/** Puts static test markup into the page (parsed, never from page or user data). */
function load(html: string): void {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  document.body.replaceChildren(...Array.from(doc.body.childNodes).map((n) => document.importNode(n, true)));
}
function $(sel: string): HTMLElement {
  const el = document.querySelector(sel);
  if (!(el instanceof HTMLElement)) throw new Error(`missing ${sel}`);
  return el;
}
/** Types into a field the way a user would: value, then input and change. */
function type(sel: string, value: string): void {
  const el = $(sel) as HTMLInputElement | HTMLTextAreaElement;
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

const NO_HINTS = { name: '', id: '', autocomplete: '', automationId: '', placeholder: '', accept: '' };
const field = (label: string, over: Partial<FieldDescriptor> = {}): FieldDescriptor => ({
  id: label, kind: 'text', label, hints: NO_HINTS, required: false, options: [], maxLength: null, ...over,
});
const NOW = Date.UTC(2026, 11, 23);
const SRC = 'your application on jobs.lever.co';

afterEach(() => {
  document.body.replaceChildren();
});

describe('learnQa (core)', () => {
  it('adds a new question as an unanswered entry with a learned suggestion', () => {
    const r = learnQa([], [{ field: field('How did you hear about us? *'), value: 'A friend' }], SRC, NOW);
    expect(r).toMatchObject({ added: 1, updated: 0 });
    expect(r.list[0]).toEqual({
      question: 'How did you hear about us?',
      answer: '',
      type: 'short',
      category: 'learned',
      suggestion: { value: 'A friend', source: SRC, method: 'learned', learnedAt: NOW },
    });
  });

  it('never writes the answer itself (Hard Rule 2)', () => {
    const list: QaEntry[] = [{ question: 'How did you hear about us?', answer: 'LinkedIn', type: 'short' }];
    const r = learnQa(list, [{ field: field('How did you hear about us'), value: 'A friend' }], SRC, NOW);
    expect(r.updated).toBe(1);
    expect(r.list[0]?.answer).toBe('LinkedIn');
    expect(r.list[0]?.suggestion).toMatchObject({ value: 'A friend', method: 'learned' });
    expect(list[0]?.suggestion).toBeUndefined(); // input not mutated
  });

  it('matches existing questions ignoring case, punctuation and required markers', () => {
    expect(questionKey('Earliest start date? (required)')).toBe(questionKey('earliest START date *'));
    const list: QaEntry[] = [{ question: 'Earliest start date?', answer: '' }];
    const r = learnQa(list, [{ field: field('earliest START date *'), value: 'March 2027' }], SRC, NOW);
    expect(r).toMatchObject({ added: 0, updated: 1 });
  });

  it('skips a value the entry already holds, as answer or as pending suggestion', () => {
    const list: QaEntry[] = [
      { question: 'Notice period', answer: 'Two weeks' },
      { question: 'Preferred name', answer: '', suggestion: { value: 'Sam', method: 'learned' } },
    ];
    const r = learnQa(list, [{ field: field('Notice period'), value: 'two weeks' }, { field: field('Preferred name'), value: 'Sam' }], SRC, NOW);
    expect(r).toMatchObject({ added: 0, updated: 0 });
  });

  it('suggests for a dropdown entry only one of its options, in its spelling', () => {
    const list: QaEntry[] = [{ question: 'Willing to travel?', answer: '', type: 'dropdown', options: ['', 'Yes', 'No'] }];
    expect(learnQa(list, [{ field: field('Willing to travel?'), value: 'Sometimes' }], SRC, NOW).updated).toBe(0);
    const r = learnQa(list, [{ field: field('Willing to travel?'), value: 'yes' }], SRC, NOW);
    expect(r.list[0]?.suggestion).toMatchObject({ value: 'Yes' });
  });

  it('keeps a select field\'s options on a new dropdown entry', () => {
    const r = learnQa([], [{ field: field('Preferred office', { kind: 'select', options: ['Austin', 'Remote'] }), value: 'Remote' }], SRC, NOW);
    expect(r.list[0]).toMatchObject({ type: 'dropdown', options: ['', 'Austin', 'Remote'] });
    const t = learnQa([], [{ field: field('Why us?', { kind: 'textarea' }), value: 'Your payments work.' }], SRC, NOW);
    expect(t.list[0]).toMatchObject({ type: 'text' });
  });

  it('never learns sensitive questions (Hard Rule 3)', () => {
    for (const label of ['Are you authorized to work in the US?', 'Will you require visa sponsorship?', 'Desired salary', 'Gender', 'Veteran status', 'Do you have a disability?', 'Are you willing to relocate?']) {
      expect(skipReason({ field: field(label), value: 'x' })).toBe('sensitive');
    }
    // Sensitive by attribute even with a bland label.
    expect(skipReason({ field: field('Question 7', { hints: { ...NO_HINTS, name: 'eeo_gender' } }), value: 'x' })).toBe('sensitive');
    expect(learnQa([], [{ field: field('Desired salary'), value: '200000' }], SRC, NOW).list).toEqual([]);
  });

  it('skips profile fields, uploads, checkboxes and empty values', () => {
    expect(skipReason({ field: field('Email'), value: 'a@example.test' })).toBe('profile');
    expect(skipReason({ field: field('LinkedIn profile'), value: 'https://linkedin.com/in/x' })).toBe('profile');
    expect(skipReason({ field: field('Resume', { kind: 'file' }), value: 'cv.pdf' })).toBe('kind');
    expect(skipReason({ field: field('I agree to the terms', { kind: 'checkbox' }), value: 'Yes' })).toBe('kind');
    expect(skipReason({ field: field('Why us?'), value: '   ' })).toBe('empty');
    expect(skipReason({ field: field('***'), value: 'x' })).toBe('empty');
  });

  it('stops adding new entries at the 200-entry cap but still updates existing ones', () => {
    const full: QaEntry[] = Array.from({ length: QA_MAX }, (_, i) => ({ question: `Q ${String(i)}`, answer: '' }));
    const r = learnQa(full, [{ field: field('Brand new question'), value: 'x' }, { field: field('Q 3'), value: 'y' }], SRC, NOW);
    expect(r).toMatchObject({ added: 0, updated: 1 });
    expect(r.list).toHaveLength(QA_MAX);
  });

  it('lets a later value win for the same question in one batch', () => {
    const r = learnQa([], [{ field: field('Pronunciation'), value: 'first' }, { field: field('Pronunciation'), value: 'second' }], SRC, NOW);
    expect(r).toMatchObject({ added: 1, updated: 1 });
    expect(r.list[0]?.suggestion).toMatchObject({ value: 'second' });
  });
});

describe('learnFromForm (service)', () => {
  it('does nothing while learning is off', async () => {
    const update = vi.fn();
    const r = await learnFromForm({ enabled: () => Promise.resolve(false), update, now: () => NOW }, [{ field: field('Why us?'), value: 'x' }], 'https://jobs.lever.co/acme/1/apply');
    expect(r).toEqual({ ok: false, reason: 'off' });
    expect(update).not.toHaveBeenCalled();
  });

  it('labels the source from the sender URL, not the payload', async () => {
    let stored: QaEntry[] = [];
    const deps = {
      enabled: () => Promise.resolve(true),
      update: (fn: (l: QaEntry[]) => QaEntry[]) => {
        stored = fn(stored);
        return Promise.resolve(stored);
      },
      now: () => NOW,
    };
    const r = await learnFromForm(deps, [{ field: field('Why us?'), value: 'Your payments work.' }], 'https://www.jobs.lever.co/acme/1/apply');
    expect(r).toEqual({ ok: true, updated: 0, added: 1 });
    expect(stored[0]?.suggestion).toMatchObject({ source: 'your application on jobs.lever.co' });
    expect(sourceLabel(undefined)).toBe('an application');
    expect(sourceLabel('not a url')).toBe('an application');
  });
});

describe('QA_LEARN message', () => {
  const sender = { id: 'ext', url: 'https://jobs.lever.co/acme/1/apply', origin: 'https://jobs.lever.co', tab: {} };
  it('is accepted from a content script and capped', () => {
    const ok = admitMessage({ type: 'QA_LEARN', fields: [{ field: field('Why us?'), value: 'x' }] }, sender, 'ext', 'chrome-extension://ext');
    expect(ok.ok).toBe(true);
    const many = Array.from({ length: 101 }, () => ({ field: field('Why us?'), value: 'x' }));
    expect(admitMessage({ type: 'QA_LEARN', fields: many }, sender, 'ext', 'chrome-extension://ext').ok).toBe(false);
    expect(admitMessage({ type: 'QA_LEARN', fields: [{ field: field('Why us?'), value: 'x'.repeat(4_001) }] }, sender, 'ext', 'chrome-extension://ext').ok).toBe(false);
  });
  it('still keeps the Q&A list itself page-only', () => {
    expect(admitMessage({ type: 'GET_QA_LIST' }, sender, 'ext', 'chrome-extension://ext').ok).toBe(false);
  });
});

describe('page-side learner', () => {
  const FORM = `
    <form id="f">
      <label for="why">Why do you want to work here?</label><textarea id="why"></textarea>
      <label for="hear">How did you hear about us?</label><input id="hear">
      <label for="office">Preferred office</label>
      <select id="office"><option value="">Select…</option><option value="a">Austin</option><option value="r">Remote</option></select>
      <fieldset><legend>Open to contract roles?</legend>
        <label><input type="radio" name="contract" value="y">Yes</label>
        <label><input type="radio" name="contract" value="n">No</label>
      </fieldset>
      <label for="sal">Desired salary</label><input id="sal">
      <label><input type="checkbox" id="terms" name="terms">I agree to the terms</label>
      <button type="submit">Submit application</button>
    </form>`;
  const snapshot = () => {
    const d = detectFields(document);
    return { fields: d.fields, refs: d.refs };
  };
  const always = () => true;

  it('reads text, select (not its placeholder) and radio values', () => {
    load(FORM);
    const { fields, refs } = snapshot();
    const ref = (label: string) => {
      const f = fields.find((x) => x.label.startsWith(label));
      const r = f && refs.get(f.id);
      if (!r) throw new Error(label);
      return r;
    };
    expect(readValue(ref('Preferred office'))).toBe('');
    ($('#office') as HTMLSelectElement).value = 'r';
    expect(readValue(ref('Preferred office'))).toBe('Remote');
    ($('input[value="y"]') as HTMLInputElement).checked = true;
    expect(readValue(ref('Open to contract'))).toBe('Yes');
    expect(readValue(ref('I agree'))).toBe('');
  });

  it('sends only fields the user touched, on submit, and skips sensitive ones', () => {
    load(FORM);
    const send = vi.fn<(l: LearnedField[]) => void>();
    const learner = createLearner(document, snapshot, send, always);
    type('#why', 'Your payments work.');
    type('#sal', '200000');
    $('#f').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(send).toHaveBeenCalledTimes(1);
    const sent = send.mock.calls[0]?.[0] ?? [];
    expect(sent.map((l) => [l.field.label, l.value])).toEqual([['Why do you want to work here?', 'Your payments work.']]);
    learner.stop();
  });

  it('ignores untrusted events, so a page script can\'t feed it', () => {
    load(FORM);
    const send = vi.fn<(l: LearnedField[]) => void>();
    const learner = createLearner(document, snapshot, send); // real isTrusted check
    type('#why', 'Injected by the page');
    expect(learner.flush()).toBe(0);
    expect(send).not.toHaveBeenCalled();
    learner.stop();
  });

  it('skips values the tool filled and the user left alone, and sends each value once', async () => {
    load(FORM);
    const send = vi.fn<(l: LearnedField[]) => void>();
    const learner = createLearner(document, snapshot, send, always);
    const { fields, refs } = snapshot();
    const hear = fields.find((f) => f.label.startsWith('How did you hear'));
    if (!hear) throw new Error('hear');
    await applyValues(refs, [{ id: hear.id, value: 'LinkedIn' }]);
    learner.noteFilled($('#hear'), 'LinkedIn');
    $('#hear').dispatchEvent(new Event('change', { bubbles: true })); // user tabbed through it
    expect(learner.flush()).toBe(0);
    type('#hear', 'A friend');
    expect(learner.flush()).toBe(1);
    expect(learner.flush()).toBe(0);
    learner.stop();
  });

  it('collectLearned caps and skips long values', () => {
    load(FORM);
    const { fields, refs } = snapshot();
    type('#why', 'x'.repeat(4_001));
    expect(collectLearned(fields, refs, new Set([$('#why')]), new WeakMap())).toEqual([]);
  });

  it('snapshots every filled field for the application record, checkboxes as Yes/No', () => {
    load(FORM);
    type('#why', 'Your payments work.');
    ($('#office') as HTMLSelectElement).value = 'r';
    ($('#terms') as HTMLInputElement).checked = true;
    const { fields, refs } = snapshot();
    expect(submittedValues(fields, refs)).toEqual([
      { label: 'Why do you want to work here?', value: 'Your payments work.' },
      { label: 'Preferred office', value: 'Remote' },
      { label: 'I agree to the terms', value: 'Yes' },
    ]);
  });

  it('recognizes submit clicks', () => {
    load(`${FORM}<button id="next" type="button">Next</button><div role="button" id="apply">Apply now</div>`);
    expect(isSubmitClick($('button[type="submit"]'))).toBe(true);
    expect(isSubmitClick($('#apply'))).toBe(true);
    expect(isSubmitClick($('#next'))).toBe(false);
    expect(isSubmitClick(null)).toBe(false);
  });
});
