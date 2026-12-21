import { describe, expect, it } from 'vitest';
import { DEFAULT_ROUTE, ROUTES, hrefFor, legacyHref, parseHash, routeById } from '../../src/ui/app/routes';
import { DEFAULT_THEME, normalizeTheme, applyTheme } from '../../src/ui/theme';

describe('web app routes', () => {
  it('has the PROJECT_PLAN §4.6 routes, in order, each once', () => {
    expect(ROUTES.map((r) => r.id)).toEqual([
      'onboarding',
      'profile',
      'coach',
      'preferences',
      'sources',
      'pipeline',
      'review',
      'needs-you',
      'inbox',
      'records',
      'analytics',
      'settings',
    ]);
  });

  it('every route names the plan task that builds it', () => {
    for (const r of ROUTES) expect(r.plannedIn).toMatch(/^P\d\.\d/);
  });

  it('an empty hash is the default route', () => {
    expect(parseHash('')).toEqual({ route: routeById(DEFAULT_ROUTE) });
    expect(parseHash('#')).toEqual({ route: routeById(DEFAULT_ROUTE) });
    expect(parseHash('#/')).toEqual({ route: routeById(DEFAULT_ROUTE) });
  });

  it.each(['#/inbox', '#inbox', '#/inbox/', '#//inbox', '#/Inbox', '#/inbox?unread=1'])('reads %s as inbox', (hash) => {
    const parsed = parseHash(hash);
    expect(parsed.route?.id).toBe('inbox');
  });

  it('reads the hyphenated route', () => {
    expect(parseHash('#/needs-you').route?.id).toBe('needs-you');
  });

  it('an unknown path is not found and keeps the path for the message', () => {
    expect(parseHash('#/nope/deeper')).toEqual({ route: null, path: 'nope/deeper' });
  });

  it('decodes percent-encoding, and keeps a malformed escape as typed', () => {
    expect(parseHash('#/needs%2Dyou').route?.id).toBe('needs-you');
    expect(parseHash('#/%3Cb%3E')).toEqual({ route: null, path: '<b>' });
    expect(parseHash('#/%E0%A4%A')).toEqual({ route: null, path: '%E0%A4%A' });
  });

  it('round-trips every route through hrefFor', () => {
    for (const r of ROUTES) expect(parseHash(hrefFor(r.id)).route).toBe(r);
  });

  it('builds classic profile-page links to tabs profile.js knows', () => {
    expect(legacyHref('settings')).toBe('profile.html#settings');
    const tabs = new Set(['profile', 'qa', 'applied', 'stats', 'settings']);
    for (const r of ROUTES) if (r.legacy) expect(tabs.has(r.legacy.tab)).toBe(true);
  });
});

describe('theme', () => {
  it.each([
    ['blue', 'blue'],
    ['dark', 'dark'],
    ['warm', 'warm'],
    [undefined, DEFAULT_THEME],
    ['neon', DEFAULT_THEME],
    [42, DEFAULT_THEME],
  ])('normalizes %s to %s', (input, expected) => {
    expect(normalizeTheme(input)).toBe(expected);
  });

  it('sets data-theme on the root element', () => {
    const el = document.createElement('html');
    applyTheme('warm', el);
    expect(el.dataset.theme).toBe('warm');
  });
});
