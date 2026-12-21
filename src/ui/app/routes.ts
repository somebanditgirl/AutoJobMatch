// Web app routes (PROJECT_PLAN §4.6). The app is a single extension page,
// app.html, routed by the URL hash (app.html#/inbox) so deep links survive a
// reload and no server-side routing is needed.
//
// Views are built phase by phase. Until a route's view ships, it says which
// task builds it and links to whatever already does the job on the classic
// profile page (profile.html), so the shell never pretends a feature exists.

export type RouteId =
  | 'onboarding'
  | 'profile'
  | 'coach'
  | 'preferences'
  | 'sources'
  | 'pipeline'
  | 'review'
  | 'needs-you'
  | 'inbox'
  | 'records'
  | 'analytics'
  | 'settings';

/** A tab of the classic profile page (profile.js handles these hashes). */
export type LegacyTab = 'profile' | 'qa' | 'applied' | 'stats' | 'settings';

export interface LegacyLink {
  tab: LegacyTab;
  label: string;
}

export interface Route {
  id: RouteId;
  label: string;
  /** What the view is for, in one sentence. */
  purpose: string;
  /** PROJECT_PLAN task that builds the view. */
  plannedIn: string;
  /** Where to do this today, if the classic page already covers part of it. */
  legacy?: LegacyLink;
}

export const ROUTES: readonly Route[] = [
  {
    id: 'onboarding',
    label: 'Onboarding',
    purpose: 'A step-by-step setup: resumes, confirmed facts, preferences and sensitive answers.',
    plannedIn: 'P2.4',
  },
  {
    id: 'profile',
    label: 'Profile',
    purpose: 'Your resumes and the facts drawn from them.',
    plannedIn: 'P2.2',
    legacy: { tab: 'profile', label: 'Edit your profile and resumes' },
  },
  {
    id: 'coach',
    label: 'Profile coach',
    purpose: 'Follow-up questions that strengthen your facts, and skills you may have left off your resumes.',
    plannedIn: 'P2.5',
  },
  {
    id: 'preferences',
    label: 'Preferences',
    purpose: 'Titles, seniority, salary, locations, companies, dealbreakers and sensitive answers.',
    plannedIn: 'P2.3',
    legacy: { tab: 'qa', label: 'Edit your Q&A answers' },
  },
  {
    id: 'sources',
    label: 'Sources',
    purpose: 'Job boards, companies and feeds to watch, with a mode and status for each.',
    plannedIn: 'P3.5',
    legacy: { tab: 'settings', label: 'Choose job sites for automatic detection' },
  },
  {
    id: 'pipeline',
    label: 'Pipeline',
    purpose: 'Every job the tool is working on, by state, with pause and stop controls.',
    plannedIn: 'P3.5',
  },
  {
    id: 'review',
    label: 'Review',
    purpose: 'Filled applications waiting for you, with each generated line traced to your facts.',
    plannedIn: 'P5.5',
  },
  {
    id: 'needs-you',
    label: 'Needs you',
    purpose: 'Jobs parked on something only you can do, such as a CAPTCHA or a login.',
    plannedIn: 'P6.3',
  },
  {
    id: 'inbox',
    label: 'Inbox',
    purpose: 'Everything the tool did and everything it needs, newest first.',
    plannedIn: 'P6.1',
  },
  {
    id: 'records',
    label: 'Records',
    purpose: 'Every application with what was submitted, its outcome, and export.',
    plannedIn: 'P8.1',
    legacy: { tab: 'applied', label: 'See jobs you marked as applied' },
  },
  {
    id: 'analytics',
    label: 'Analytics',
    purpose: 'Your funnel from discovered to offer, and what works by source, title and resume.',
    plannedIn: 'P8.2',
    legacy: { tab: 'stats', label: 'See match-score stats' },
  },
  {
    id: 'settings',
    label: 'Settings',
    purpose: 'AI providers and budget, caps, autonomy thresholds, notifications and your data.',
    plannedIn: 'P2.6 onward',
    legacy: { tab: 'settings', label: 'Open AI settings' },
  },
];

export const DEFAULT_ROUTE: RouteId = 'profile';

const BY_ID = new Map<string, Route>(ROUTES.map((r) => [r.id, r]));

export function routeById(id: RouteId): Route {
  const route = BY_ID.get(id);
  if (!route) throw new Error(`Unknown route: ${id}`);
  return route;
}

/** Result of reading a hash: a known route, or `null` for an unknown path. */
export type ParsedHash = { route: Route } | { route: null; path: string };

/**
 * Reads `location.hash`. Accepts `#/inbox`, `#inbox`, and trailing slashes or
 * query strings (`#/inbox/?x=1`). An empty hash is the default route.
 */
export function parseHash(hash: string): ParsedHash {
  const raw = hash.replace(/^#/, '').split('?')[0] ?? '';
  const path = safeDecode(raw).replace(/^\/+|\/+$/g, '');
  if (path === '') return { route: routeById(DEFAULT_ROUTE) };
  const route = BY_ID.get(path.toLowerCase());
  return route ? { route } : { route: null, path };
}

/** Browsers percent-encode the hash; a malformed escape is kept as typed. */
function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function hrefFor(id: RouteId): string {
  return `#/${id}`;
}

/** URL of a classic profile-page tab, relative to app.html. */
export function legacyHref(tab: LegacyTab): string {
  return `profile.html#${tab}`;
}
