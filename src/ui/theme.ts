// Colour themes shared by every extension page. The classic profile page and
// the in-page panel already store the choice under `jm_theme` in
// chrome.storage.local (a small non-sensitive flag, AGENTS §5.3); the web app
// reads and writes the same key so all of them stay in step.

export const THEME_KEY = 'jm_theme';

export const THEMES = ['blue', 'dark', 'warm'] as const;
export type Theme = (typeof THEMES)[number];

export const THEME_LABELS: Record<Theme, string> = {
  blue: 'Ocean',
  dark: 'Dark',
  warm: 'Warm',
};

export const DEFAULT_THEME: Theme = 'blue';

export function isTheme(value: unknown): value is Theme {
  return typeof value === 'string' && (THEMES as readonly string[]).includes(value);
}

/** Any stored value → a valid theme; unknown or missing values get the default. */
export function normalizeTheme(value: unknown): Theme {
  return isTheme(value) ? value : DEFAULT_THEME;
}

/** Sets the theme on the document root, where the CSS tokens read it. */
export function applyTheme(theme: Theme, root: HTMLElement = document.documentElement): void {
  root.dataset.theme = theme;
}

export async function loadTheme(): Promise<Theme> {
  const stored = await chrome.storage.local.get(THEME_KEY);
  return normalizeTheme(stored[THEME_KEY]);
}

export async function saveTheme(theme: Theme): Promise<void> {
  await chrome.storage.local.set({ [THEME_KEY]: theme });
}

/** Calls `listener` when another page changes the theme. Returns an unsubscribe. */
export function onThemeChanged(listener: (theme: Theme) => void): () => void {
  const handler = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    const change = changes[THEME_KEY];
    if (area === 'local' && change) listener(normalizeTheme(change.newValue));
  };
  chrome.storage.onChanged.addListener(handler);
  return () => {
    chrome.storage.onChanged.removeListener(handler);
  };
}
