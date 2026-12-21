// Web app routes (PROJECT_PLAN §4.6). The app is a single extension page,
// app.html, routed by the URL hash (app.html#/review) so deep links survive a
// reload and no server-side routing is needed.
//
// Views are built phase by phase. Until a route's view ships, it says which
// task builds it and links to whatever already does the job on the classic
// profile page (profile.html), so the shell never pretends a feature exists.
// Only views planned for the MVP (PROJECT_PLAN §5, Phases 3–5) are listed;
// post-MVP views (Needs you, Inbox, Records, Analytics, Settings) are added
// when their phase starts.

export type RouteId = 'onboarding' | 'profile' | 'coach' | 'preferences' | 'jobs' | 'review';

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
    id: 'jobs',
    label: 'Jobs',
    purpose: 'Jobs found on the boards you choose, scored and explained, and the boards themselves.',
    plannedIn: 'P3.2',
  },
  {
    id: 'review',
    label: 'Review',
    purpose: 'Tailored resumes and answers waiting for you, with each line traced to your facts.',
    plannedIn: 'P5.5',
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
 * Reads `location.hash`. Accepts `#/review`, `#review`, and trailing slashes or
 * query strings (`#/review/?x=1`). An empty hash is the default route.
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

/** The classic profile page, for what the web app doesn't cover yet. */
export const CLASSIC_PAGE_HREF = 'profile.html';

/** URL of a classic profile-page tab, relative to app.html. */
export function legacyHref(tab: LegacyTab): string {
  return `profile.html#${tab}`;
}
