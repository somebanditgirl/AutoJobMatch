import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  LEGACY_STORAGE_KEY,
  loadAiSettings,
  migrateLegacyAiSettings,
  saveAiSettings,
  type LegacyStorageArea,
} from '../../src/background/secrets/aiSettingsStore';

/** In-memory stand-in for chrome.storage.local. */
function fakeStorage(initial: Record<string, unknown> = {}): LegacyStorageArea & { readonly data: Record<string, unknown>; set(key: string, value: unknown): void } {
  const map = new Map(Object.entries(initial));
  return {
    get data() {
      return Object.fromEntries(map);
    },
    set: (key, value) => {
      map.set(key, value);
    },
    get: (key) => Promise.resolve(map.has(key) ? { [key]: map.get(key) } : {}),
    remove: (key) => {
      map.delete(key);
      return Promise.resolve();
    },
  };
}

const legacySettings = { provider: 'openai', apiKey: 'sk-legacy', model: 'gpt-x', temperature: 0.3, keys: { openai: 'sk-legacy' } };

let idb: IDBFactory;
beforeEach(() => {
  idb = new IDBFactory();
});

describe('migrateLegacyAiSettings', () => {
  it('moves settings out of chrome.storage.local into IndexedDB', async () => {
    const storage = fakeStorage({ [LEGACY_STORAGE_KEY]: legacySettings, profile: { name: 'A' } });
    expect(await migrateLegacyAiSettings(idb, storage)).toBe('migrated');
    expect(storage.data).not.toHaveProperty(LEGACY_STORAGE_KEY);
    expect(storage.data).toHaveProperty('profile'); // other keys untouched
    expect(await loadAiSettings(idb, storage)).toEqual(legacySettings);
  });

  it('is a no-op when there is nothing to migrate', async () => {
    const storage = fakeStorage();
    expect(await migrateLegacyAiSettings(idb, storage)).toBe('none');
    expect(await loadAiSettings(idb, storage)).toBeUndefined();
  });

  it('is idempotent', async () => {
    const storage = fakeStorage({ [LEGACY_STORAGE_KEY]: legacySettings });
    await migrateLegacyAiSettings(idb, storage);
    expect(await migrateLegacyAiSettings(idb, storage)).toBe('none');
    expect(await loadAiSettings(idb, storage)).toEqual(legacySettings);
  });

  it('recovers from an interrupted run: IndexedDB wins, the legacy copy is removed', async () => {
    const storage = fakeStorage();
    await saveAiSettings(idb, storage, { provider: 'anthropic', keys: { anthropic: 'sk-new' } });
    // Simulate a crash between the IndexedDB write and the legacy delete, or
    // an older version writing the legacy key again.
    storage.set(LEGACY_STORAGE_KEY, legacySettings);
    expect(await migrateLegacyAiSettings(idb, storage)).toBe('cleaned');
    expect(storage.data).not.toHaveProperty(LEGACY_STORAGE_KEY);
    expect(await loadAiSettings(idb, storage)).toEqual({ provider: 'anthropic', keys: { anthropic: 'sk-new' } });
  });

  it('migrates a pre-`keys` legacy shape unchanged (getSettings adds keys)', async () => {
    const old = { provider: 'gemini', apiKey: 'AIza-x', model: 'g', temperature: 0.3 };
    const storage = fakeStorage({ [LEGACY_STORAGE_KEY]: old });
    expect(await loadAiSettings(idb, storage)).toEqual(old);
  });
});

describe('saveAiSettings / loadAiSettings', () => {
  it('round-trips and overwrites', async () => {
    const storage = fakeStorage();
    await saveAiSettings(idb, storage, { provider: 'groq', keys: { groq: 'g1' } });
    await saveAiSettings(idb, storage, { provider: 'groq', keys: { groq: 'g2' } });
    expect(await loadAiSettings(idb, storage)).toEqual({ provider: 'groq', keys: { groq: 'g2' } });
  });

  it('never writes settings back to chrome.storage.local', async () => {
    const storage = fakeStorage({ [LEGACY_STORAGE_KEY]: legacySettings });
    await saveAiSettings(idb, storage, { provider: 'groq', keys: { groq: 'g1' } });
    expect(storage.data).not.toHaveProperty(LEGACY_STORAGE_KEY);
    expect(JSON.stringify(storage.data)).not.toContain('g1');
  });

  it('stores a schemaVersion with the value', async () => {
    const storage = fakeStorage();
    await saveAiSettings(idb, storage, { provider: 'x' });
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = idb.open('autojobmatch-secrets');
      req.onsuccess = () => { resolve(req.result); };
      req.onerror = () => { reject(new Error(String(req.error))); };
    });
    const rec = await new Promise((resolve) => {
      const r = db.transaction('kv').objectStore('kv').get('aiSettings');
      r.onsuccess = () => { resolve(r.result); };
    });
    db.close();
    expect(rec).toEqual({ schemaVersion: 1, value: { provider: 'x' } });
  });
});
