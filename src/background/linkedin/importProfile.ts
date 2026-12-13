// Imports the user's own LinkedIn profile: opens it in a background tab,
// reads the profile and its detail pages, and parses the text into the same
// profile shape a resume upload produces.
//
// Browser access is injected (ImportDeps) so the flow can be unit-tested;
// chromeImportDeps() is the real implementation.
import {
  LINKEDIN_ORIGIN,
  LINKEDIN_SECTIONS,
  LINKEDIN_START_URL,
  assembleProfileText,
  isLoginWall,
  isSectionPage,
  profileBaseUrl,
  sectionUrl,
  type PageText,
} from '../../core/sources/linkedin';

export type LinkedInImportErrorCode = 'no_permission' | 'login' | 'not_profile' | 'empty' | 'timeout';

const MESSAGES: Record<LinkedInImportErrorCode, string> = {
  no_permission: 'AutoJobMatch needs access to linkedin.com. Click Import again and allow it.',
  login: 'Sign in to LinkedIn in this browser, then click Import again.',
  not_profile: "Couldn't open your LinkedIn profile. Make sure you're signed in to LinkedIn in this browser.",
  empty: 'Your LinkedIn profile loaded, but no profile text could be read. Try again in a minute.',
  timeout: 'LinkedIn took too long to load. Try again.',
};

export class LinkedInImportError extends Error {
  constructor(readonly code: LinkedInImportErrorCode) {
    super(MESSAGES[code]);
    this.name = 'LinkedInImportError';
  }
}

export interface ImportDeps {
  hasPermission(): Promise<boolean>;
  /** Opens a background tab and resolves with its id and final URL once loaded. */
  open(url: string): Promise<{ tabId: number; url: string }>;
  /** Navigates the tab and resolves with the final URL once loaded. */
  navigate(tabId: number, url: string): Promise<string>;
  /** Returns the visible text of the page's main content. */
  extract(tabId: number): Promise<string>;
  /** The tab's current URL (LinkedIn may redirect client-side after load). */
  currentUrl(tabId: number): Promise<string>;
  close(tabId: number): Promise<void>;
  /** Turns profile text into a structured profile (the resume parser). */
  parse(text: string): Promise<Record<string, unknown>>;
}

export interface LinkedInImportResult {
  profile: Record<string, unknown>;
  profileUrl: string;
}

const MIN_TEXT = 200;

export async function importLinkedInProfile(deps: ImportDeps): Promise<LinkedInImportResult> {
  if (!(await deps.hasPermission())) throw new LinkedInImportError('no_permission');
  const { tabId, url } = await deps.open(LINKEDIN_START_URL);
  let text: string;
  let base: string;
  try {
    if (isLoginWall(url)) throw new LinkedInImportError('login');
    const mainText = await deps.extract(tabId);
    const settled = await deps.currentUrl(tabId);
    if (isLoginWall(settled)) throw new LinkedInImportError('login');
    const found = profileBaseUrl(settled) ?? profileBaseUrl(url);
    if (!found) throw new LinkedInImportError('not_profile');
    base = found;
    const pages: PageText[] = [{ label: 'profile', text: mainText }];
    for (const section of LINKEDIN_SECTIONS) {
      const landed = await deps.navigate(tabId, sectionUrl(base, section));
      if (isLoginWall(landed)) throw new LinkedInImportError('login');
      if (!isSectionPage(landed, section)) continue;
      pages.push({ label: section, text: await deps.extract(tabId) });
    }
    text = assembleProfileText(pages, base);
    if (pages.every((p) => p.text.trim().length < MIN_TEXT)) throw new LinkedInImportError('empty');
  } finally {
    await deps.close(tabId).catch(() => undefined);
  }
  const profile = await deps.parse(text);
  if (typeof profile.linkedin !== 'string' || !profile.linkedin) profile.linkedin = base;
  return { profile, profileUrl: base };
}

// ─── Chrome implementation ──────────────────────────────────────────────────

const LOAD_TIMEOUT_MS = 30_000;

/** Resolves with the tab's URL once it reports status "complete". */
function waitForLoad(tabId: number, start: () => Promise<unknown>): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      reject(new LinkedInImportError('timeout'));
    }, LOAD_TIMEOUT_MS);
    function onUpdated(id: number, info: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab): void {
      // Skip the blank page the tab starts on.
      if (id !== tabId || info.status !== 'complete' || !tab.url || tab.url.startsWith('about:')) return;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve(tab.url ?? '');
    }
    chrome.tabs.onUpdated.addListener(onUpdated);
    start().catch((e: unknown) => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      reject(e instanceof Error ? e : new Error(String(e)));
    });
  });
}

/**
 * Opens a blank background tab, waits for that blank page to finish loading,
 * then navigates to `url` and resolves once it has loaded. Navigating before
 * the blank page settles races: its late commit can cancel our navigation.
 * Load events are buffered until the tab id is known, so none are missed.
 */
function openAndWait(url: string): Promise<{ tabId: number; url: string }> {
  const blank = new Promise<number>((resolve, reject) => {
    let tabId: number | undefined;
    const completed = new Set<number>();
    const timer = setTimeout(() => {
      finish();
      if (tabId !== undefined) void chrome.tabs.remove(tabId).catch(() => undefined);
      reject(new LinkedInImportError('timeout'));
    }, LOAD_TIMEOUT_MS);
    function finish(): void {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
    }
    function onUpdated(id: number, info: chrome.tabs.OnUpdatedInfo): void {
      if (info.status !== 'complete') return;
      if (tabId === undefined) {
        completed.add(id);
      } else if (id === tabId) {
        finish();
        resolve(tabId);
      }
    }
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs
      .create({ url: 'about:blank', active: false })
      .then((tab) => {
        if (tab.id === undefined) throw new Error('Could not open a tab for LinkedIn.');
        tabId = tab.id;
        if (completed.has(tabId) || tab.status === 'complete') {
          finish();
          resolve(tabId);
        }
      })
      .catch((e: unknown) => {
        finish();
        reject(e instanceof Error ? e : new Error(String(e)));
      });
  });
  return blank.then(async (tabId) => {
    try {
      return { tabId, url: await waitForLoad(tabId, () => chrome.tabs.update(tabId, { url })) };
    } catch (e) {
      await chrome.tabs.remove(tabId).catch(() => undefined);
      throw e;
    }
  });
}

/**
 * Runs inside the LinkedIn page (via chrome.scripting), so it must be
 * self-contained. Waits for the page to go quiet (MutationObserver, no fixed
 * sleeps), scrolls to load lazy sections, and returns the main text.
 * innerText already leaves out display:none and visibility:hidden text.
 */
export async function extractMainText(): Promise<string> {
  const root = (): HTMLElement => document.querySelector('main') ?? document.body;
  const quiet = (quietMs: number, maxMs: number): Promise<void> =>
    new Promise((resolve) => {
      let idle = setTimeout(done, quietMs);
      const cap = setTimeout(done, maxMs);
      const obs = new MutationObserver(() => {
        clearTimeout(idle);
        idle = setTimeout(done, quietMs);
      });
      obs.observe(document.body, { childList: true, subtree: true, characterData: true });
      function done(): void {
        obs.disconnect();
        clearTimeout(idle);
        clearTimeout(cap);
        resolve();
      }
    });
  await quiet(800, 10_000);
  for (let i = 0; i < 4; i++) {
    window.scrollTo(0, document.body.scrollHeight);
    await quiet(600, 3_000);
  }
  return root().innerText.slice(0, 30_000);
}

export function chromeImportDeps(parse: ImportDeps['parse']): ImportDeps {
  return {
    hasPermission: () => chrome.permissions.contains({ origins: [LINKEDIN_ORIGIN] }),
    open: (url) => openAndWait(url),
    navigate: (tabId, url) => waitForLoad(tabId, () => chrome.tabs.update(tabId, { url })),
    async extract(tabId) {
      const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: extractMainText });
      return typeof res?.result === 'string' ? res.result : '';
    },
    async currentUrl(tabId) {
      return (await chrome.tabs.get(tabId)).url ?? '';
    },
    close: (tabId) => chrome.tabs.remove(tabId),
    parse,
  };
}
