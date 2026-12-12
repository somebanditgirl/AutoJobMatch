// Binds the typed background modules to the real chrome.* / indexedDB objects
// for the legacy background.js, which WXT bundles together with this file.
// Shrinks as background.js moves into src/.
import { admitMessage, contentProfile, rejectionError, type Admission, type SenderInfo } from './messaging/router';
import { loadAiSettings, saveAiSettings } from './secrets/aiSettingsStore';

export { contentProfile, rejectionError };

export function admit(raw: unknown, sender: SenderInfo): Admission {
  // getURL('') is "chrome-extension://<id>/"; the origin is that without the slash.
  const extensionOrigin = chrome.runtime.getURL('').replace(/\/$/, '');
  return admitMessage(raw, sender, chrome.runtime.id, extensionOrigin);
}

export function getStoredAiSettings(): Promise<unknown> {
  return loadAiSettings(indexedDB, chrome.storage.local);
}

export function putAiSettings(value: unknown): Promise<void> {
  return saveAiSettings(indexedDB, chrome.storage.local, value);
}
