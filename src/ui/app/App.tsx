// Web app shell (P2.1): header, sidebar navigation over the §4.6 routes, and
// the current view. Strings from storage or the web are rendered only through
// JSX text bindings (AGENTS §8); nothing here sets HTML.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentType } from 'preact';
import { CoachView } from './coach/CoachView';
import { JobsView } from './jobs/JobsView';
import { OnboardingView } from './onboarding/OnboardingView';
import { PreferencesView } from './preferences/PreferencesView';
import { ProfileView } from './profile/ProfileView';
import { ReviewView } from './review/ReviewView';
import { CLASSIC_PAGE_HREF, ROUTES, hrefFor, legacyHref, parseHash, type ParsedHash, type Route, type RouteId } from './routes';
import { THEMES, THEME_LABELS, applyTheme, loadTheme, onThemeChanged, saveTheme, type Theme } from '../theme';

/** Routes whose view has shipped. The rest show PlannedView. */
const VIEWS: Partial<Record<RouteId, ComponentType>> = {
  onboarding: OnboardingView,
  profile: () => <ProfileView />,
  coach: CoachView,
  preferences: PreferencesView,
  jobs: JobsView,
  review: ReviewView,
};

function useHashRoute(): ParsedHash {
  const [parsed, setParsed] = useState<ParsedHash>(() => parseHash(location.hash));
  useEffect(() => {
    const onChange = () => {
      setParsed(parseHash(location.hash));
    };
    window.addEventListener('hashchange', onChange);
    return () => {
      window.removeEventListener('hashchange', onChange);
    };
  }, []);
  return parsed;
}

function useTheme(): [Theme | null, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme | null>(null);
  useEffect(() => {
    let live = true;
    void loadTheme().then((t) => {
      if (live) setTheme(t);
    });
    const off = onThemeChanged(setTheme);
    return () => {
      live = false;
      off();
    };
  }, []);
  useEffect(() => {
    if (theme) applyTheme(theme);
  }, [theme]);
  const choose = (t: Theme) => {
    setTheme(t);
    void saveTheme(t);
  };
  return [theme, choose];
}

function ThemeSwitch({ theme, onChoose }: { theme: Theme | null; onChoose: (t: Theme) => void }) {
  return (
    <fieldset class="theme-switch">
      <legend>Theme</legend>
      {THEMES.map((t) => (
        <button
          key={t}
          type="button"
          aria-pressed={theme === t}
          onClick={() => {
            onChoose(t);
          }}
        >
          {THEME_LABELS[t]}
        </button>
      ))}
    </fieldset>
  );
}

function Nav({ current }: { current: Route | null }) {
  return (
    <nav class="sidebar" aria-label="Sections">
      <ul class="nav">
        {ROUTES.map((r) => (
          <li key={r.id}>
            <a href={hrefFor(r.id)} aria-current={current?.id === r.id ? 'page' : undefined}>
              {r.label}
            </a>
          </li>
        ))}
      </ul>
      <p class="nav-classic">
        <a href={CLASSIC_PAGE_HREF}>Classic profile page</a>
        <span class="muted">AI settings, Q&amp;A, applied jobs</span>
      </p>
    </nav>
  );
}

/** A route whose view hasn't shipped yet: says what it will do and when. */
function PlannedView({ route }: { route: Route }) {
  return (
    <>
      <p class="lead">{route.purpose}</p>
      <section class="card" aria-labelledby="planned-heading">
        <h3 id="planned-heading">
          Not built yet <span class="tag">{route.plannedIn}</span>
        </h3>
        <p>
          This page arrives in task {route.plannedIn} of the project plan.
          {route.legacy ? ' Until then, the classic profile page covers part of it.' : ''}
        </p>
        {route.legacy && (
          <p>
            <a class="btn" href={legacyHref(route.legacy.tab)}>
              {route.legacy.label}
            </a>
          </p>
        )}
      </section>
    </>
  );
}

function NotFoundView({ path }: { path: string }) {
  return (
    <>
      <p class="lead">
        There is no page at <code>{path}</code>.
      </p>
      <p>
        <a class="btn btn-secondary" href={hrefFor('profile')}>
          Go to Profile
        </a>
      </p>
    </>
  );
}

function RouteBody({ parsed }: { parsed: ParsedHash }) {
  if (!parsed.route) return <NotFoundView path={parsed.path} />;
  const View = VIEWS[parsed.route.id];
  return View ? <View /> : <PlannedView route={parsed.route} />;
}

export function App() {
  const parsed = useHashRoute();
  const [theme, chooseTheme] = useTheme();
  const heading = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);
  const title = parsed.route ? parsed.route.label : 'Page not found';

  useEffect(() => {
    document.title = `${title} · AutoJobMatch`;
    // Move focus to the new page's heading on navigation (not on first load),
    // so keyboard and screen-reader users land on the content.
    if (firstRender.current) firstRender.current = false;
    else heading.current?.focus();
  }, [title]);

  return (
    <>
      <a class="skip-link" href="#main" onClick={(e) => {
        e.preventDefault();
        heading.current?.focus();
      }}>
        Skip to content
      </a>
      <div class="shell">
        <header class="topbar">
          <h1 class="brand">AutoJobMatch</h1>
          <ThemeSwitch theme={theme} onChoose={chooseTheme} />
        </header>
        <Nav current={parsed.route} />
        <main class="main" id="main">
          <h2 tabIndex={-1} ref={heading}>
            {title}
          </h2>
          <RouteBody parsed={parsed} />
        </main>
      </div>
    </>
  );
}
