import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import {
  LinkedInImportError,
  importLinkedInProfile,
  type ImportDeps,
} from '../../src/background/linkedin/importProfile';
import {
  deleteLinkedIn,
  loadLinkedIn,
  saveLinkedIn,
  setLinkedInUseAsSource,
} from '../../src/background/linkedin/linkedinStore';
import { Database } from '../../src/storage/db';
import { DATA_DB_SPEC } from '../../src/storage/dataDb';
import {
  LINKEDIN_ORIGIN,
  assembleProfileText,
  cleanPageText,
  isLoginWall,
  isSectionPage,
  profileBaseUrl,
} from '../../src/core/sources/linkedin';
import { ATS_ORIGINS } from '../../src/core/sources/atsHosts';

describe('LinkedIn URL helpers', () => {
  it('finds the profile base URL, and rejects /in/me and other pages', () => {
    expect(profileBaseUrl('https://www.linkedin.com/in/ada-example/')).toBe('https://www.linkedin.com/in/ada-example/');
    expect(profileBaseUrl('https://www.linkedin.com/in/ada-example/details/skills/?x=1')).toBe('https://www.linkedin.com/in/ada-example/');
    expect(profileBaseUrl('https://www.linkedin.com/in/me/')).toBeNull();
    expect(profileBaseUrl('https://www.linkedin.com/feed/')).toBeNull();
    expect(profileBaseUrl('https://evil.example/in/ada/')).toBeNull();
    expect(profileBaseUrl('http://www.linkedin.com/in/ada/')).toBeNull();
    expect(profileBaseUrl('not a url')).toBeNull();
  });

  it('recognizes sign-in and security-check pages', () => {
    for (const u of ['https://www.linkedin.com/login?x', 'https://www.linkedin.com/authwall?trk=1', 'https://www.linkedin.com/checkpoint/lg/login', 'https://www.linkedin.com/uas/login']) {
      expect(isLoginWall(u), u).toBe(true);
    }
    expect(isLoginWall('https://www.linkedin.com/in/ada/')).toBe(false);
  });

  it('only treats real detail pages as sections', () => {
    expect(isSectionPage('https://www.linkedin.com/in/ada/details/skills/', 'skills')).toBe(true);
    expect(isSectionPage('https://www.linkedin.com/in/ada/', 'skills')).toBe(false);
  });

  it('is a separate optional permission, never an auto-injected ATS host', () => {
    expect(LINKEDIN_ORIGIN).toBe('https://www.linkedin.com/*');
    expect(ATS_ORIGINS).not.toContain(LINKEDIN_ORIGIN);
  });
});

describe('page text', () => {
  it('drops blank lines and the duplicated screen-reader copies', () => {
    expect(cleanPageText('Staff Engineer\nStaff Engineer\n\n  Acme  \nAcme\nStaff Engineer')).toBe('Staff Engineer\nAcme\nStaff Engineer');
  });

  it('wraps the pages as untrusted data, labeled by section', () => {
    const text = assembleProfileText([{ label: 'profile', text: 'Ada' }, { label: 'skills', text: 'Go' }, { label: 'projects', text: '' }], 'https://www.linkedin.com/in/ada/');
    expect(text).toContain('<untrusted_linkedin_profile>');
    expect(text).toContain('## PROFILE\nAda');
    expect(text).toContain('## SKILLS\nGo');
    expect(text).not.toContain('PROJECTS');
  });
});

const LONG = 'Ada Lovelace\nStaff Engineer at Acme\n' + 'Built payment systems. '.repeat(20);

function fakeDeps(overrides: Partial<ImportDeps> = {}): ImportDeps & { visited: string[]; closed: number[] } {
  const visited: string[] = [];
  const closed: number[] = [];
  const deps: ImportDeps & { visited: string[]; closed: number[] } = {
    visited,
    closed,
    hasPermission: () => Promise.resolve(true),
    open: (url) => {
      visited.push(url);
      return Promise.resolve({ tabId: 7, url: 'https://www.linkedin.com/in/ada-example/' });
    },
    navigate: (_tabId, url) => {
      visited.push(url);
      // Projects is empty: LinkedIn sends you back to the profile.
      return Promise.resolve(url.includes('/details/projects/') ? 'https://www.linkedin.com/in/ada-example/' : url);
    },
    extract: () => Promise.resolve(LONG),
    currentUrl: () => Promise.resolve('https://www.linkedin.com/in/ada-example/'),
    close: (tabId) => {
      closed.push(tabId);
      return Promise.resolve();
    },
    parse: () => Promise.resolve({ name: 'Ada Lovelace', skills: ['Go'] }),
    ...overrides,
  };
  return deps;
}

describe('importLinkedInProfile', () => {
  it('reads the profile and its detail pages, parses once, and closes the tab', async () => {
    const parse = vi.fn(() => Promise.resolve({ name: 'Ada Lovelace', skills: ['Go'] }));
    const deps = fakeDeps({ parse });
    const res = await importLinkedInProfile(deps);
    expect(deps.visited).toEqual([
      'https://www.linkedin.com/in/me/',
      'https://www.linkedin.com/in/ada-example/details/experience/',
      'https://www.linkedin.com/in/ada-example/details/education/',
      'https://www.linkedin.com/in/ada-example/details/skills/',
      'https://www.linkedin.com/in/ada-example/details/certifications/',
      'https://www.linkedin.com/in/ada-example/details/projects/',
    ]);
    expect(deps.closed).toEqual([7]);
    expect(parse).toHaveBeenCalledTimes(1);
    const text = (parse.mock.calls[0] as unknown as [string])[0];
    expect(text).toContain('## EXPERIENCE');
    expect(text).not.toContain('## PROJECTS'); // redirected away, so not read
    expect(res).toEqual({ profileUrl: 'https://www.linkedin.com/in/ada-example/', profile: { name: 'Ada Lovelace', skills: ['Go'], linkedin: 'https://www.linkedin.com/in/ada-example/' } });
  });

  it('uses the settled URL when LinkedIn redirects /in/me/ after load', async () => {
    const deps = fakeDeps({ open: () => Promise.resolve({ tabId: 7, url: 'https://www.linkedin.com/in/me/' }) });
    expect((await importLinkedInProfile(deps)).profileUrl).toBe('https://www.linkedin.com/in/ada-example/');
  });

  it('stops without opening a tab when the permission is missing', async () => {
    const deps = fakeDeps({ hasPermission: () => Promise.resolve(false) });
    await expect(importLinkedInProfile(deps)).rejects.toMatchObject({ code: 'no_permission' });
    expect(deps.visited).toEqual([]);
  });

  it('hands off to the user on a sign-in wall, and still closes the tab', async () => {
    const parse = vi.fn(() => Promise.resolve({}));
    const deps = fakeDeps({ parse, open: () => Promise.resolve({ tabId: 9, url: 'https://www.linkedin.com/authwall?trk=x' }) });
    await expect(importLinkedInProfile(deps)).rejects.toBeInstanceOf(LinkedInImportError);
    await expect(importLinkedInProfile(fakeDeps({ open: () => Promise.resolve({ tabId: 9, url: 'https://www.linkedin.com/login' }) }))).rejects.toMatchObject({ code: 'login' });
    expect(deps.closed).toEqual([9]);
    expect(parse).not.toHaveBeenCalled();
  });

  it('fails when nothing readable loaded, without calling the parser', async () => {
    const parse = vi.fn(() => Promise.resolve({}));
    const deps = fakeDeps({ parse, extract: () => Promise.resolve('') });
    await expect(importLinkedInProfile(deps)).rejects.toMatchObject({ code: 'empty' });
    expect(parse).not.toHaveBeenCalled();
    expect(deps.closed).toEqual([7]);
  });

  it('keeps a LinkedIn URL the parser found', async () => {
    const deps = fakeDeps({ parse: () => Promise.resolve({ linkedin: 'https://www.linkedin.com/in/custom/' }) });
    expect((await importLinkedInProfile(deps)).profile.linkedin).toBe('https://www.linkedin.com/in/custom/');
  });
});

describe('linkedinStore', () => {
  const value = { profile: { name: 'Ada' }, profileUrl: 'https://www.linkedin.com/in/ada/', importedAt: '2026-12-12T00:00:00.000Z', useAsSource: true };

  it('saves, toggles, loads and deletes the import', async () => {
    const idb = new Database(DATA_DB_SPEC, new IDBFactory());
    expect(await loadLinkedIn(idb)).toBeNull();
    expect(await setLinkedInUseAsSource(false, idb)).toBeNull();
    await saveLinkedIn(value, idb);
    expect(await loadLinkedIn(idb)).toEqual(value);
    expect((await setLinkedInUseAsSource(false, idb))?.useAsSource).toBe(false);
    expect((await loadLinkedIn(idb))?.useAsSource).toBe(false);
    await deleteLinkedIn(idb);
    expect(await loadLinkedIn(idb)).toBeNull();
  });

  it('reads an import stored by the pre-P1.1 store (same envelope)', async () => {
    const idb = new IDBFactory();
    const legacy = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = idb.open('autojobmatch-data', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => { resolve(r.result); };
      r.onerror = () => { reject(r.error ?? new Error('open failed')); };
    });
    await new Promise<void>((resolve, reject) => {
      const tx = legacy.transaction('kv', 'readwrite');
      tx.objectStore('kv').put({ schemaVersion: 1, value }, 'linkedinProfile');
      tx.oncomplete = () => { resolve(); };
      tx.onerror = () => { reject(tx.error ?? new Error('write failed')); };
    });
    legacy.close();
    expect(await loadLinkedIn(new Database(DATA_DB_SPEC, idb))).toEqual(value);
  });

  it('refuses to save a malformed import', async () => {
    await expect(saveLinkedIn({ ...value, useAsSource: 'yes' as unknown as boolean }, new Database(DATA_DB_SPEC, new IDBFactory()))).rejects.toThrow();
  });
});
