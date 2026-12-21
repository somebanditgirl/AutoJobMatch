// ATS adapters (P4.3). Each knows where its application form lives, how it
// shows validation errors, and which of its fields to leave alone. Field
// detection, labels and setters stay generic (detect.ts, setters.ts); an
// adapter only narrows and annotates. Selectors are public, stable names
// (ids, `name`, documented `ashby-*` classes), never generated classes.

export type AtsId = 'greenhouse' | 'lever' | 'ashby' | 'generic';

export interface AtsAdapter {
  id: AtsId;
  /** Display name for the panel. */
  name: string;
  matches: (loc: { hostname: string; pathname: string }, doc: Document) => boolean;
  /** The application form, or null to use the whole page. */
  formRoot: (doc: Document) => ParentNode | null;
  /** Elements that hold a validation message when shown (besides the ARIA ones every form gets). */
  errorSelectors: readonly string[];
  /** Fields to leave out of the plan: widgets the user sets, or that mirror another field. */
  ignore: readonly string[];
}

const host = (h: string, ...suffixes: string[]) => suffixes.some((s) => h === s || h.endsWith(`.${s}`));

export const GREENHOUSE: AtsAdapter = {
  id: 'greenhouse',
  name: 'Greenhouse',
  // boards / job-boards.greenhouse.io, and the embed (grnhse_app iframe) on company sites.
  matches: (loc, doc) => host(loc.hostname, 'greenhouse.io') || (doc.querySelector('form#application-form, form#application_form') !== null && doc.querySelector('[id^="question_"]') !== null),
  formRoot: (doc) => doc.querySelector('form#application-form, form#application_form'),
  // job-boards renders "<id>-error" (named by aria-describedby); the classic board uses .field-error-msg.
  errorSelectors: ['[id$="-error"]', '.field-error-msg', '.error-message'],
  // The phone field's country picker: optional, and the AI shouldn't guess a country.
  ignore: ['.phone-input #country', '.phone-input [id^="country"]'],
};

export const LEVER: AtsAdapter = {
  id: 'lever',
  name: 'Lever',
  matches: (loc) => host(loc.hostname, 'jobs.lever.co', 'jobs.eu.lever.co'),
  formRoot: (doc) => doc.querySelector('form#application-form') ?? doc.querySelector('form[action*="/apply"]'),
  // Lever pre-renders hidden .error-message blocks; only visible ones count.
  errorSelectors: ['.error-message', '.application-error'],
  // Free-text pronouns, shown only when "Use name only"/custom is picked.
  ignore: ['input[name="customPronouns"]'],
};

export const ASHBY: AtsAdapter = {
  id: 'ashby',
  name: 'Ashby',
  matches: (loc, doc) => host(loc.hostname, 'jobs.ashbyhq.com') || doc.querySelector('.ashby-application-form-container') !== null,
  formRoot: (doc) => doc.querySelector('.ashby-application-form-container'),
  errorSelectors: ['.ashby-application-form-field-entry [role="alert"]'],
  ignore: [],
};

export const GENERIC: AtsAdapter = {
  id: 'generic',
  name: 'Generic form',
  matches: () => true,
  formRoot: () => null,
  errorSelectors: [],
  ignore: [],
};

export const ADAPTERS: readonly AtsAdapter[] = [GREENHOUSE, LEVER, ASHBY];

/** The adapter for this page; the generic one when no ATS is recognized. */
export function pickAdapter(loc: { hostname: string; pathname: string }, doc: Document): AtsAdapter {
  return ADAPTERS.find((a) => a.matches(loc, doc)) ?? GENERIC;
}
