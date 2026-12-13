// Binds the typed background modules to the real chrome.* / indexedDB objects
// for the legacy background.js, which WXT bundles together with this file.
// Shrinks as background.js moves into src/.
import { admitMessage, contentProfile, rejectionError, type Admission, type SenderInfo } from './messaging/router';
import { credentialsStore } from './secrets/credentials';
import { secretsDb } from './secrets/secretsDb';
import {
  clearApiKeys,
  loadAiSettings,
  loadAiSettingsView,
  saveAiSettings,
  type AiPrefs,
  type AiSettings,
  type AiSettingsDeps,
  type AiSettingsInput,
  type AiSettingsView,
} from './settings/aiSettings';
import { dataDb } from '../storage/dataDb';

export { contentProfile, rejectionError };

export function admit(raw: unknown, sender: SenderInfo): Admission {
  // getURL('') is "chrome-extension://<id>/"; the origin is that without the slash.
  const extensionOrigin = chrome.runtime.getURL('').replace(/\/$/, '');
  return admitMessage(raw, sender, chrome.runtime.id, extensionOrigin);
}

function aiDeps(defaults: AiPrefs): AiSettingsDeps {
  return { data: dataDb(), secrets: secretsDb(), credentials: credentialsStore(), legacy: chrome.storage.local, defaults };
}

/** Settings with the active provider's key, for the worker's own calls. */
export function getAiSettings(defaults: AiPrefs): Promise<AiSettings> {
  return loadAiSettings(aiDeps(defaults));
}

/** Settings with key hints only, for GET_SETTINGS (extension pages). */
export function getAiSettingsView(defaults: AiPrefs): Promise<AiSettingsView> {
  return loadAiSettingsView(aiDeps(defaults));
}

export function putAiSettings(defaults: AiPrefs, input: AiSettingsInput): Promise<void> {
  return saveAiSettings(aiDeps(defaults), input);
}

export function clearAiKeys(defaults: AiPrefs): Promise<void> {
  return clearApiKeys(aiDeps(defaults));
}

/** The saved key for one provider (LIST_MODELS without a typed key). */
export function getProviderKey(provider: string): Promise<string | undefined> {
  return credentialsStore().get(provider);
}
