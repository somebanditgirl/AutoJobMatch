// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { ASHBY, GENERIC, GREENHOUSE, LEVER, pickAdapter } from '../../src/content/fill/adapters';
import { probeBlockers, probeCaptcha, probeWalls } from '../../src/content/fill/blockers';
import { detectFields } from '../../src/content/fill/detect';
import { findValidationErrors } from '../../src/content/fill/errors';
import { createFillApi } from '../../src/content/fill/index';
import { BLOCKER_TYPES, planProbes } from '../../src/core/fill/blockers';
import type { FieldDescriptor } from '../../src/core/fill/kinds';
import type { Resolution } from '../../src/core/fill/resolve';

function load(html: string): void {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  document.body.replaceChildren(...Array.from(doc.body.childNodes).map((n) => document.importNode(n, true)));
}
const fixture = (name: string) => readFileSync(`tests/fixtures/forms/${name}.html`, 'utf8');
function $(sel: string): HTMLElement {
  const el = document.querySelector(sel);
  if (!(el instanceof HTMLElement)) throw new Error(`missing ${sel}`);
  return el;
}
const at = (hostname: string, pathname = '/') => ({ hostname, pathname });

afterEach(() => {
  document.body.replaceChildren();
});

describe('pickAdapter', () => {
  it('recognizes each ATS by host', () => {
    expect(pickAdapter(at('job-boards.greenhouse.io'), document)).toBe(GREENHOUSE);
    expect(pickAdapter(at('boards.greenhouse.io'), document)).toBe(GREENHOUSE);
    expect(pickAdapter(at('jobs.lever.co'), document)).toBe(LEVER);
    expect(pickAdapter(at('jobs.ashbyhq.com'), document)).toBe(ASHBY);
    expect(pickAdapter(at('greenhouse.io.example.com'), document)).toBe(GENERIC);
    expect(pickAdapter(at('careers.example.com'), document)).toBe(GENERIC);
  });

  it('recognizes Greenhouse and Ashby forms embedded on company sites', () => {
    load(fixture('greenhouse'));
    expect(pickAdapter(at('careers.example.com'), document)).toBe(GREENHOUSE);
    load(fixture('ashby'));
    expect(pickAdapter(at('careers.example.com'), document)).toBe(ASHBY);
  });
});

describe('createFillApi with adapters', () => {
  it('Greenhouse: scopes to the application form and leaves the phone country alone', () => {
    load(fixture('greenhouse'));
    const d = createFillApi(document, at('job-boards.greenhouse.io')).detect();
    expect(d.ats).toEqual({ id: 'greenhouse', name: 'Greenhouse' });
    const ids = d.fields.map((f) => f.id);
    expect(ids).not.toContain('search');
    expect(ids).not.toContain('country');
    expect(ids).toContain('first_name');
    // The page-wide detector would have seen both.
    expect(detectFields(document).fields.map((f) => f.id)).toEqual(expect.arrayContaining(['search', 'country']));
  });

  it('Lever: notes the invisible CAPTCHA without calling it a blocker', () => {
    load(fixture('lever'));
    const d = createFillApi(document, at('jobs.lever.co')).detect();
    expect(d.ats.id).toBe('lever');
    expect(d.probes).toEqual([expect.objectContaining({ type: 'captcha', severity: 'notice' })]);
  });

  it('reports the form\'s validation errors after apply', async () => {
    load(fixture('greenhouse'));
    const input = $('#first_name');
    // A Greenhouse-style validator: blank first name is marked invalid with a message.
    input.addEventListener('blur', () => {
      const blank = (input as HTMLInputElement).value.trim() === '';
      if (blank) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
      $('#first_name-error').textContent = blank ? 'First Name is required' : '';
    });
    const api = createFillApi(document, at('job-boards.greenhouse.io'));
    api.detect();
    const r = await api.apply([{ id: 'first_name', value: ' ' }]);
    expect(r.errors).toEqual([{ fieldId: 'first_name', label: 'First Name *', message: 'First Name is required' }]);
    const ok = await api.apply([{ id: 'first_name', value: 'Sam' }]);
    expect(ok).toEqual({ filled: ['first_name'], failed: [], errors: [] });
    expect(api.errors()).toEqual([]);
  });
});

describe('findValidationErrors', () => {
  it('reads visible adapter error elements and ties them to the nearby field', () => {
    load(fixture('lever'));
    const d = detectFields($('#application-form'));
    const labels = new Map(d.fields.map((f) => [f.id, f.label]));
    expect(findValidationErrors(document, d.refs, LEVER, labels)).toEqual([]);
    $('.error-message[style]').style.display = 'block';
    expect(labels.get('email')).toBe('Email ✱');
    expect(findValidationErrors(document, d.refs, LEVER, labels)).toEqual([{ fieldId: 'email', label: 'Email ✱', message: 'Please enter a valid email address' }]);
  });

  it('reads role="alert" messages on any form', () => {
    load(`<label for="a">Phone</label><input id="a"><div role="alert">Fix the errors above</div>`);
    const d = detectFields(document);
    expect(findValidationErrors(document, d.refs, GENERIC)).toEqual([{ fieldId: 'a', label: 'Phone', message: 'Fix the errors above' }]);
  });

  it('reports an invalid field without a message', () => {
    load(`<label for="a">Email</label><input id="a" aria-invalid="true">`);
    const d = detectFields(document);
    expect(findValidationErrors(document, d.refs, GENERIC)).toEqual([{ fieldId: 'a', label: 'Email', message: 'The form marks this field as invalid.' }]);
  });
});

describe('blocker probes (Hard Rule 5: detect only)', () => {
  it('finds sign-in, account-creation and verification walls', () => {
    load(fixture('blockers/login'));
    expect(probeWalls(document)?.type).toBe('login');
    load(fixture('blockers/account-creation'));
    expect(probeWalls(document)?.type).toBe('account_creation');
    load(fixture('blockers/mfa'));
    expect(probeWalls(document)?.type).toBe('mfa');
  });

  it('finds a sign-in step that asks for the email first', () => {
    load(`<h2>Sign in</h2><label for="e">Email</label><input id="e" type="email"><button>Next</button>`);
    expect(probeWalls(document)?.type).toBe('login');
  });

  it('flags a visible CAPTCHA as a blocker and leaves it untouched', () => {
    load(fixture('blockers/captcha'));
    const before = document.body.cloneNode(true) as HTMLElement;
    expect(probeCaptcha(document)).toMatchObject({ type: 'captcha', severity: 'blocker' });
    expect(document.body.isEqualNode(before)).toBe(true);
  });

  it('finds nothing on ordinary application forms', () => {
    for (const name of ['greenhouse', 'ashby']) {
      load(fixture(name));
      expect(probeWalls(document)).toBeNull();
    }
    load(fixture('greenhouse'));
    // Greenhouse's invisible reCAPTCHA token field.
    expect(probeBlockers(document)).toEqual([expect.objectContaining({ type: 'captcha', severity: 'notice' })]);
    load(fixture('ashby'));
    expect(probeBlockers(document)).toEqual([]);
  });

  it('ignores a hidden password field', () => {
    load(`<label for="n">Name</label><input id="n"><input type="password" style="display:none">`);
    expect(probeWalls(document)).toBeNull();
  });

  it('stops the panel before filling a wall (no fields are planned for it)', () => {
    load(fixture('blockers/login'));
    const d = createFillApi(document, at('acme.wd5.myworkdayjobs.com')).detect();
    expect(d.probes[0]).toMatchObject({ type: 'login', severity: 'blocker' });
  });
});

describe('planProbes', () => {
  const field = (id: string, label: string, required = true): FieldDescriptor => ({
    id,
    kind: 'text',
    label,
    required,
    options: [],
    maxLength: null,
    hints: { name: '', id: '', autocomplete: '', automationId: '', placeholder: '', accept: '' },
  });

  it('lists required questions only the user can answer', () => {
    const fields = [field('a', 'Sponsorship?'), field('b', 'Gender', false), field('c', 'Date of birth'), field('d', 'Resume'), field('e', 'Race')];
    const res: Resolution[] = [
      { id: 'a', status: 'needs_user', key: 'sponsorship', reason: 'unanswered_sensitive', sensitive: true },
      { id: 'b', status: 'needs_user', key: 'gender', reason: 'no_matching_option', sensitive: true },
      { id: 'c', status: 'needs_user', key: 'date_of_birth', reason: 'personal', sensitive: true },
      { id: 'd', status: 'needs_user', key: 'resume', reason: 'upload', sensitive: false },
      { id: 'e', status: 'needs_user', key: 'race', reason: 'no_matching_option', sensitive: true },
    ];
    expect(planProbes(fields, res)).toEqual([
      expect.objectContaining({ type: 'unanswered_sensitive', severity: 'blocker', fields: ['Sponsorship?', 'Race'] }),
      expect.objectContaining({ type: 'unresolvable_field', fields: ['Date of birth'] }),
    ]);
    expect(planProbes(fields, [])).toEqual([]);
  });

  it('uses the AGENTS §6.3 blocker types', () => {
    expect(BLOCKER_TYPES).toEqual(['captcha', 'login', 'mfa', 'account_creation', 'email_verification', 'unanswered_sensitive', 'unresolvable_field', 'upload_rejected', 'site_changed', 'rate_limited']);
  });
});
