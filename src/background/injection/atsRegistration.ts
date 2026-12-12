// Keeps the registered ATS content script in step with the host permissions
// the user has granted. Runs on install, startup and every permission change;
// idempotent.
import { grantedAtsOrigins } from '../../core/sources/atsHosts';
import { CONTENT_CSS, CONTENT_JS } from '../../shared/contentScripts';

export const ATS_SCRIPT_ID = 'ats-autodetect';

export type AtsScript = chrome.scripting.RegisteredContentScript & { matches: string[] };

/** The content-script registration wanted for these granted origins, or null for none. */
export function desiredAtsScript(grantedOrigins: readonly string[]): AtsScript | null {
  const matches = grantedAtsOrigins(grantedOrigins);
  if (matches.length === 0) return null;
  return {
    id: ATS_SCRIPT_ID,
    matches,
    js: [...CONTENT_JS],
    css: [...CONTENT_CSS],
    runAt: 'document_idle',
    allFrames: true,
    persistAcrossSessions: true,
  };
}

// Serializes reconciles: onInstalled, onStartup and permission events can
// fire together, and two concurrent registers would collide on the script ID.
let queue: Promise<void> = Promise.resolve();

export function reconcileAtsScripts(): Promise<void> {
  queue = queue.then(reconcileOnce, reconcileOnce);
  return queue;
}

async function reconcileOnce(): Promise<void> {
  const { origins = [] } = await chrome.permissions.getAll();
  const wanted = desiredAtsScript(origins);
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [ATS_SCRIPT_ID] });
  if (wanted === null) {
    if (existing.length > 0) await chrome.scripting.unregisterContentScripts({ ids: [ATS_SCRIPT_ID] });
    return;
  }
  if (existing.length > 0) await chrome.scripting.updateContentScripts([wanted]);
  else await chrome.scripting.registerContentScripts([wanted]);
}
