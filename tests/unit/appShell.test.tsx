import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/ui/app/App';
import { THEME_KEY } from '../../src/ui/theme';

type Listener = (changes: Record<string, { newValue?: unknown }>, area: string) => void;

function fakeChrome(initial: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = { ...initial };
  const listeners = new Set<Listener>();
  return {
    data,
    listeners,
    runtime: {
      sendMessage: vi.fn((m: { type: string }) => Promise.resolve({ success: true, data: m.type === 'REVIEW_LIST' ? [] : { resumes: [], claims: [], conflicts: [] } })),
      getURL: (p: string) => `chrome-extension://test/${p}`,
    },
    storage: {
      local: {
        get: vi.fn((key: string) => Promise.resolve(key in data ? { [key]: data[key] } : {})),
        set: vi.fn((items: Record<string, unknown>) => {
          Object.assign(data, items);
          return Promise.resolve();
        }),
      },
      onChanged: {
        addListener: (l: Listener) => listeners.add(l),
        removeListener: (l: Listener) => listeners.delete(l),
      },
    },
  };
}

let root: HTMLElement;
let chromeStub: ReturnType<typeof fakeChrome>;

async function mount() {
  await act(() => {
    render(<App />, root);
  });
  // let loadTheme() resolve
  await act(async () => {
    await Promise.resolve();
  });
}

async function go(hash: string) {
  await act(() => {
    location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
}

beforeEach(() => {
  chromeStub = fakeChrome({ [THEME_KEY]: 'dark' });
  vi.stubGlobal('chrome', chromeStub);
  location.hash = '';
  root = document.createElement('div');
  document.body.append(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
  delete document.documentElement.dataset.theme;
  vi.unstubAllGlobals();
});

describe('web app shell', () => {
  it('lists every section in the navigation and marks the default one current', async () => {
    await mount();
    const links = [...root.querySelectorAll<HTMLAnchorElement>('nav .nav a')];
    expect(links.map((a) => a.textContent)).toEqual(['Onboarding', 'Profile', 'Profile coach', 'Preferences', 'Jobs', 'Review']);
    expect(root.querySelector('nav .nav-classic a')?.getAttribute('href')).toBe('profile.html');
    const current = root.querySelectorAll('nav a[aria-current="page"]');
    expect(current).toHaveLength(1);
    expect(current[0]?.textContent).toBe('Profile');
    expect(root.querySelector('h2')?.textContent).toBe('Profile');
    expect(document.title).toBe('Profile · AutoJobMatch');
  });

  it('follows the hash to another route and focuses its heading', async () => {
    await mount();
    await go('#/review');
    const h2 = root.querySelector('h2');
    expect(h2?.textContent).toBe('Review');
    expect(document.activeElement).toBe(h2);
    expect(root.querySelector('nav a[aria-current="page"]')?.textContent).toBe('Review');
    await act(async () => {
      await Promise.resolve();
    });
    expect(root.textContent).toContain('Nothing here yet');
  });

  it('renders the shipped Profile view instead of a placeholder', async () => {
    await mount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(chromeStub.runtime.sendMessage).toHaveBeenCalledWith({ type: 'PROFILE_GET' });
    expect(root.textContent).not.toContain('Not built yet');
    expect(root.textContent).toContain('No resumes yet');
  });

  it('a post-MVP view such as Settings is not found yet', async () => {
    await mount();
    await go('#/settings');
    expect(root.querySelector('h2')?.textContent).toBe('Page not found');
  });

  it('shows not found for an unknown route, rendering the path as text', async () => {
    await mount();
    await go('#/<img src=x onerror=alert(1)>');
    expect(root.querySelector('h2')?.textContent).toBe('Page not found');
    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('code')?.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(root.querySelector('nav a[aria-current="page"]')).toBeNull();
  });

  it('applies the stored theme and saves a new choice', async () => {
    await mount();
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(root.querySelector('button[aria-pressed="true"]')?.textContent).toBe('Dark');

    const warm = [...root.querySelectorAll('button')].find((b) => b.textContent === 'Warm');
    await act(() => {
      warm?.click();
    });
    expect(document.documentElement.dataset.theme).toBe('warm');
    expect(chromeStub.storage.local.set).toHaveBeenCalledWith({ [THEME_KEY]: 'warm' });
  });

  it('follows a theme change made on another page', async () => {
    await mount();
    await act(() => {
      for (const l of chromeStub.listeners) l({ [THEME_KEY]: { newValue: 'blue' } }, 'local');
    });
    expect(document.documentElement.dataset.theme).toBe('blue');
  });

  it('removes its storage listener on unmount', async () => {
    await mount();
    expect(chromeStub.listeners.size).toBe(1);
    await act(() => {
      render(null, root);
    });
    expect(chromeStub.listeners.size).toBe(0);
  });
});
