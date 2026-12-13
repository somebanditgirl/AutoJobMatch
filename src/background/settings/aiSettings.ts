// AI provider settings (P1.2).
//
// The non-secret part (provider, model, temperature) lives in the data
// database. API keys live in the secrets database behind the
// service-worker-only accessor (credentials.ts). Extension pages see
// `AiSettingsView`, which has key hints and never a key (Hard Rule 7).
//
// Before P1.2 everything, keys included, was one record: first in
// chrome.storage.local['aiSettings'], then (P0.3) in the secrets kv store.
// migrateAiSettingsStorage() splits either into the new stores. It is
// idempotent and safe to interrupt: it writes the new records before deleting
// the old ones, and never overwrites a key or setting saved since.
import { z } from 'zod';
import type { Database } from '../../storage/db';
import { KV_STORE } from '../../storage/dataDb';
import { promisify } from '../../storage/db';
import { defineRecord } from '../../storage/record';
import { kvRecord } from '../../storage/repos/kv';
import type { Credentials } from '../secrets/credentials';
import { SECRETS_KV_STORE } from '../secrets/secretsDb';

const AI_SETTINGS_KEY = 'aiSettings';
/** The legacy chrome.storage.local key. */
export const LEGACY_STORAGE_KEY = 'aiSettings';

const prefsSchema = z.object({
  provider: z.string().min(1).max(100),
  model: z.string().max(300),
  temperature: z.number().min(0).max(2),
});
export type AiPrefs = z.infer<typeof prefsSchema>;

export const AI_PREFS_RECORD = defineRecord({ name: 'aiSettings', version: 1, schema: prefsSchema });

/** The parts of chrome.storage.local this module uses (injectable for tests). */
export interface LegacyStorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  remove(key: string): Promise<void>;
}

export interface AiSettingsDeps {
  data: Database;
  secrets: Database;
  credentials: Credentials;
  legacy: LegacyStorageArea;
  defaults: AiPrefs;
}

/** What the service worker uses to call a provider. */
export interface AiSettings extends AiPrefs {
  apiKey: string;
}

/** What extension pages get: no keys, only hints. */
export interface AiSettingsView extends AiPrefs {
  /** Provider id → "…abcd" (or "saved" for short keys). */
  keyHints: Record<string, string>;
}

export const saveInputSchema = z.object({
  provider: prefsSchema.shape.provider,
  model: prefsSchema.shape.model,
  temperature: prefsSchema.shape.temperature,
  /** A newly typed key for `provider`. Omitted or empty keeps the saved key. */
  apiKey: z.string().max(10_000).optional(),
});
export type AiSettingsInput = z.infer<typeof saveInputSchema>;

const prefsRepo = (data: Database) => kvRecord(data, KV_STORE, AI_SETTINGS_KEY, AI_PREFS_RECORD);

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Best-effort read of a legacy combined record; anything unusable falls back to defaults. */
function legacyPrefs(raw: Record<string, unknown>, defaults: AiPrefs): AiPrefs {
  const temperature = typeof raw.temperature === 'number' && raw.temperature >= 0 && raw.temperature <= 2 ? raw.temperature : defaults.temperature;
  const provider = str(raw.provider) || defaults.provider;
  const model = str(raw.model) || (provider === defaults.provider ? defaults.model : '');
  return { provider, model, temperature };
}

function legacyKeys(raw: Record<string, unknown>): [string, string][] {
  const keys: Record<string, string> = {};
  if (raw.keys && typeof raw.keys === 'object') {
    for (const [provider, secret] of Object.entries(raw.keys as Record<string, unknown>)) {
      if (str(secret)) keys[provider] = str(secret);
    }
  }
  // Pre-2026-06 records had only the active provider's key.
  const provider = str(raw.provider);
  if (provider && str(raw.apiKey) && !keys[provider]) keys[provider] = str(raw.apiKey);
  return Object.entries(keys);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

async function readSecretsKv(secrets: Database): Promise<unknown> {
  const rec: unknown = await secrets.transaction(SECRETS_KV_STORE, 'readonly', (tx) => promisify(tx.objectStore(SECRETS_KV_STORE).get(AI_SETTINGS_KEY)));
  return isObject(rec) && 'value' in rec ? rec.value : undefined;
}

/**
 * Moves any pre-P1.2 combined settings record into the split stores.
 * Returns 'migrated' when it found one, 'none' otherwise.
 */
export async function migrateAiSettingsStorage(deps: AiSettingsDeps): Promise<'migrated' | 'none'> {
  const legacyValue = (await deps.legacy.get(LEGACY_STORAGE_KEY))[LEGACY_STORAGE_KEY];
  const kvValue = await readSecretsKv(deps.secrets);
  // The P0.3 secrets copy is newer than the chrome.storage.local one.
  const combined = isObject(kvValue) ? kvValue : isObject(legacyValue) ? legacyValue : undefined;

  if (combined) {
    for (const [provider, secret] of legacyKeys(combined)) await deps.credentials.setIfAbsent(provider, secret);
    await prefsRepo(deps.data).update((current) => current ?? legacyPrefs(combined, deps.defaults));
  }
  if (kvValue !== undefined) {
    await deps.secrets.transaction(SECRETS_KV_STORE, 'readwrite', (tx) => promisify(tx.objectStore(SECRETS_KV_STORE).delete(AI_SETTINGS_KEY)));
  }
  if (legacyValue !== undefined) await deps.legacy.remove(LEGACY_STORAGE_KEY);
  return combined ? 'migrated' : 'none';
}

async function loadPrefs(deps: AiSettingsDeps): Promise<AiPrefs> {
  await migrateAiSettingsStorage(deps);
  try {
    return (await prefsRepo(deps.data).get()) ?? deps.defaults;
  } catch {
    // Unreadable (e.g. written by a newer version): use defaults, keep the record.
    return deps.defaults;
  }
}

/** For the service worker's own provider calls. */
export async function loadAiSettings(deps: AiSettingsDeps): Promise<AiSettings> {
  const prefs = await loadPrefs(deps);
  return { ...prefs, apiKey: (await deps.credentials.get(prefs.provider)) ?? '' };
}

/** For extension pages: settings plus key hints, never keys. */
export async function loadAiSettingsView(deps: AiSettingsDeps): Promise<AiSettingsView> {
  const prefs = await loadPrefs(deps);
  return { ...prefs, keyHints: await deps.credentials.hints() };
}

export async function saveAiSettings(deps: AiSettingsDeps, input: AiSettingsInput): Promise<void> {
  await migrateAiSettingsStorage(deps);
  const { apiKey, ...prefs } = saveInputSchema.parse(input);
  await prefsRepo(deps.data).set(prefs);
  if (apiKey?.trim()) await deps.credentials.set(prefs.provider, apiKey);
}

/** "Clear saved keys": deletes every stored provider key. */
export async function clearApiKeys(deps: AiSettingsDeps): Promise<void> {
  await migrateAiSettingsStorage(deps);
  await deps.credentials.clear();
}
