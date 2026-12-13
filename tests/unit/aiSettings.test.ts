import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { SecretsAccessError, credentialsStore, keyHint } from '../../src/background/secrets/credentials';
import { SECRETS_DB_SPEC, SECRETS_KV_STORE } from '../../src/background/secrets/secretsDb';
import {
  LEGACY_STORAGE_KEY,
  clearApiKeys,
  loadAiSettings,
  loadAiSettingsView,
  migrateAiSettingsStorage,
  saveAiSettings,
  type AiSettingsDeps,
  type LegacyStorageArea,
} from '../../src/background/settings/aiSettings';
import { Database, openDatabase, promisify } from '../../src/storage/db';
import { DATA_DB_SPEC } from '../../src/storage/dataDb';

/** In-memory stand-in for chrome.storage.local. */
function fakeStorage(initial: Record<string, unknown> = {}): LegacyStorageArea & { readonly data: Record<string, unknown> } {
  const map = new Map(Object.entries(initial));
  return {
    get data() {
      return Object.fromEntries(map);
    },
    get: (key) => Promise.resolve(map.has(key) ? { [key]: map.get(key) } : {}),
    remove: (key) => {
      map.delete(key);
      return Promise.resolve();
    },
  };
}

const defaults = { provider: 'anthropic', model: 'claude-opus-5-5', temperature: 0.3 };
const LONG_KEY = 'sk-openai-0123456789-abcd';

let idb: IDBFactory;
let deps: AiSettingsDeps & { legacy: ReturnType<typeof fakeStorage> };

function makeDeps(legacy = fakeStorage()) {
  const secrets = new Database(SECRETS_DB_SPEC, idb);
  return { data: new Database(DATA_DB_SPEC, idb), secrets, credentials: credentialsStore(secrets, () => true), legacy, defaults };
}

/** Writes a P0.3-era combined record into the v1 secrets kv store. */
async function seedSecretsKv(value: unknown, atVersion: 1 | 2 = 1) {
  const spec = atVersion === 2 ? SECRETS_DB_SPEC : { ...SECRETS_DB_SPEC, version: 1 };
  const db = await openDatabase(idb, spec);
  const tx = db.transaction(SECRETS_KV_STORE, 'readwrite');
  await promisify(tx.objectStore(SECRETS_KV_STORE).put({ schemaVersion: 1, value }, 'aiSettings'));
  db.close();
}

async function secretsKvValue(): Promise<unknown> {
  return deps.secrets.transaction(SECRETS_KV_STORE, 'readonly', (tx) => promisify(tx.objectStore(SECRETS_KV_STORE).get('aiSettings')));
}

beforeEach(() => {
  idb = new IDBFactory();
  deps = makeDeps();
});

describe('credentials (service-worker-only accessor)', () => {
  it('refuses every operation outside the service worker', async () => {
    const store = credentialsStore(new Database(SECRETS_DB_SPEC, idb), () => false);
    for (const op of [() => store.get('openai'), () => store.set('openai', 'k'), () => store.hints(), () => store.clear(), () => store.delete('x'), () => store.setIfAbsent('x', 'k')]) {
      await expect(op()).rejects.toBeInstanceOf(SecretsAccessError);
    }
  });

  it('the default guard rejects a non-worker context (this test runs in a DOM window)', async () => {
    await expect(credentialsStore(new Database(SECRETS_DB_SPEC, idb)).get('openai')).rejects.toBeInstanceOf(SecretsAccessError);
  });

  it('sets, reads, deletes on empty, and clears', async () => {
    const c = deps.credentials;
    await c.set('openai', `  ${LONG_KEY}  `);
    expect(await c.get('openai')).toBe(LONG_KEY);
    await c.set('openai', '   ');
    expect(await c.get('openai')).toBeUndefined();
    await c.set('groq', LONG_KEY);
    await c.clear();
    expect(await c.hints()).toEqual({});
  });

  it('hints reveal at most the last four characters, and nothing for short keys', async () => {
    expect(keyHint(LONG_KEY)).toBe('…abcd');
    expect(keyHint('short-key')).toBe('saved');
    await deps.credentials.set('openai', LONG_KEY);
    await deps.credentials.set('groq', 'tiny');
    expect(await deps.credentials.hints()).toEqual({ openai: '…abcd', groq: 'saved' });
  });
});

describe('AI settings: save, load, view', () => {
  it('defaults with no key when nothing is saved', async () => {
    expect(await loadAiSettings(deps)).toEqual({ ...defaults, apiKey: '' });
    expect(await loadAiSettingsView(deps)).toEqual({ ...defaults, keyHints: {} });
  });

  it('saves prefs and a typed key; the view has hints, never keys', async () => {
    await saveAiSettings(deps, { provider: 'openai', model: 'gpt-x', temperature: 0.5, apiKey: LONG_KEY });
    expect(await loadAiSettings(deps)).toEqual({ provider: 'openai', model: 'gpt-x', temperature: 0.5, apiKey: LONG_KEY });
    const view = await loadAiSettingsView(deps);
    expect(view).toEqual({ provider: 'openai', model: 'gpt-x', temperature: 0.5, keyHints: { openai: '…abcd' } });
    expect(JSON.stringify(view)).not.toContain(LONG_KEY.slice(0, -4));
  });

  it('an empty or missing key keeps the saved one', async () => {
    await saveAiSettings(deps, { provider: 'openai', model: 'gpt-x', temperature: 0.5, apiKey: LONG_KEY });
    await saveAiSettings(deps, { provider: 'openai', model: 'gpt-y', temperature: 0.5 });
    await saveAiSettings(deps, { provider: 'openai', model: 'gpt-y', temperature: 0.5, apiKey: '  ' });
    expect((await loadAiSettings(deps)).apiKey).toBe(LONG_KEY);
  });

  it('keeps one key per provider and switches with the provider', async () => {
    await saveAiSettings(deps, { provider: 'openai', model: 'a', temperature: 0, apiKey: 'key-openai' });
    await saveAiSettings(deps, { provider: 'groq', model: 'b', temperature: 0, apiKey: 'key-groq' });
    expect((await loadAiSettings(deps)).apiKey).toBe('key-groq');
    await saveAiSettings(deps, { provider: 'openai', model: 'a', temperature: 0 });
    expect((await loadAiSettings(deps)).apiKey).toBe('key-openai');
  });

  it('clears every key but keeps the prefs', async () => {
    await saveAiSettings(deps, { provider: 'openai', model: 'a', temperature: 0, apiKey: 'key-openai' });
    await clearApiKeys(deps);
    expect(await loadAiSettings(deps)).toEqual({ provider: 'openai', model: 'a', temperature: 0, apiKey: '' });
  });

  it('rejects invalid prefs', async () => {
    await expect(saveAiSettings(deps, { provider: '', model: 'a', temperature: 0 })).rejects.toThrow();
    await expect(saveAiSettings(deps, { provider: 'openai', model: 'a', temperature: 5 })).rejects.toThrow();
  });
});

describe('migrating the pre-P1.2 combined record', () => {
  const combined = { provider: 'openai', apiKey: LONG_KEY, model: 'gpt-x', temperature: 0.7, keys: { openai: LONG_KEY, groq: 'key-groq' } };

  it('splits the P0.3 secrets-kv record and deletes it', async () => {
    await seedSecretsKv(combined);
    expect(await migrateAiSettingsStorage(deps)).toBe('migrated');
    expect(await loadAiSettings(deps)).toEqual({ provider: 'openai', model: 'gpt-x', temperature: 0.7, apiKey: LONG_KEY });
    expect(await deps.credentials.get('groq')).toBe('key-groq');
    expect(await secretsKvValue()).toBeUndefined();
  });

  it('splits a chrome.storage.local record and removes it', async () => {
    deps = makeDeps(fakeStorage({ [LEGACY_STORAGE_KEY]: combined, profile: { name: 'A' } }));
    expect(await migrateAiSettingsStorage(deps)).toBe('migrated');
    expect((await loadAiSettings(deps)).apiKey).toBe(LONG_KEY);
    expect(deps.legacy.data).toEqual({ profile: { name: 'A' } });
  });

  it('the secrets-kv copy wins over chrome.storage.local, and both are removed', async () => {
    await seedSecretsKv({ ...combined, model: 'newer' });
    deps = makeDeps(fakeStorage({ [LEGACY_STORAGE_KEY]: { ...combined, model: 'older' } }));
    await migrateAiSettingsStorage(deps);
    expect((await loadAiSettings(deps)).model).toBe('newer');
    expect(deps.legacy.data).toEqual({});
    expect(await secretsKvValue()).toBeUndefined();
  });

  it('handles the pre-2026-06 shape (one apiKey, no keys map)', async () => {
    deps = makeDeps(fakeStorage({ [LEGACY_STORAGE_KEY]: { provider: 'groq', apiKey: 'key-groq', model: 'm', temperature: 0.2 } }));
    await migrateAiSettingsStorage(deps);
    expect(await loadAiSettings(deps)).toEqual({ provider: 'groq', model: 'm', temperature: 0.2, apiKey: 'key-groq' });
  });

  it('keeps the active key after a pre-P1.2 "Clear saved keys" (keys: {}, apiKey still set)', async () => {
    deps = makeDeps(fakeStorage({ [LEGACY_STORAGE_KEY]: { provider: 'openai', apiKey: 'still-used', model: 'm', temperature: 0, keys: {} } }));
    await migrateAiSettingsStorage(deps);
    expect((await loadAiSettings(deps)).apiKey).toBe('still-used');
  });

  it('falls back to defaults for unusable fields', async () => {
    deps = makeDeps(fakeStorage({ [LEGACY_STORAGE_KEY]: { provider: 42, apiKey: null, temperature: 'hot' } }));
    await migrateAiSettingsStorage(deps);
    expect(await loadAiSettings(deps)).toEqual({ ...defaults, apiKey: '' });
  });

  it('is idempotent, and never overwrites a key or setting saved since', async () => {
    await seedSecretsKv(combined);
    await saveAiSettings(deps, { provider: 'groq', model: 'chosen', temperature: 0, apiKey: 'new-groq-key' });
    // An interrupted earlier run would leave the old record behind; re-running must not clobber.
    await seedSecretsKv(combined, 2);
    await migrateAiSettingsStorage(deps);
    expect(await loadAiSettings(deps)).toEqual({ provider: 'groq', model: 'chosen', temperature: 0, apiKey: 'new-groq-key' });
    expect(await migrateAiSettingsStorage(deps)).toBe('none');
  });

  it('upgrades the secrets database from v1 to v2 without losing the old record', async () => {
    await seedSecretsKv(combined);
    const db = await openDatabase(idb, SECRETS_DB_SPEC);
    expect([...db.objectStoreNames].sort()).toEqual(['credentials', 'kv']);
    db.close();
    expect(await migrateAiSettingsStorage(deps)).toBe('migrated');
  });
});
