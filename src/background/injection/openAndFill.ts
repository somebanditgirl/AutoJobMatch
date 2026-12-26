// Review → Open and fill (P5.5): opens a job's application page and starts
// AutoFill there, which shows its review list; the user applies the values
// and submits (supervised, AGENTS §6.1). Nothing is submitted here.
//
// On assist-only sites (LinkedIn, Indeed, unknown sites; Hard Rule 6) the
// page is only opened: the user starts AutoFill themselves from the panel.
// Pages the extension has no host access to are only opened too; no
// permission is requested from here.
import { policyForUrl } from '../../core/sources/policy';
import { inject, isInjected } from './toolbar';

export type OpenResult = { started: true } | { started: false; reason: 'assist_only' | 'no_access' | 'not_loaded' };

const LOAD_TIMEOUT_MS = 20_000;

/** Resolves when the tab finishes loading, or after the timeout. Short-lived: well under the worker's idle limit. */
function loaded(tabId: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    };
    const listener = (id: number, info: { status?: string }) => {
      if (id === tabId && info.status === 'complete') done();
    };
    const timer = setTimeout(done, LOAD_TIMEOUT_MS);
    chrome.tabs.onUpdated.addListener(listener);
  });
}

export async function openAndFill(url: string): Promise<OpenResult> {
  const policy = policyForUrl(url);
  const tab = await chrome.tabs.create({ url, active: true });
  if (policy.apply === 'assist_only') return { started: false, reason: 'assist_only' };
  const tabId = tab.id;
  if (tabId === undefined) return { started: false, reason: 'not_loaded' };
  const origin = new URL(url).origin;
  if (!(await chrome.permissions.contains({ origins: [`${origin}/*`] }))) return { started: false, reason: 'no_access' };
  await loaded(tabId);
  try {
    if (!(await isInjected(tabId))) await inject(tabId);
    await chrome.tabs.sendMessage(tabId, { type: 'TRIGGER_AUTOFILL' }, { frameId: 0 });
    return { started: true };
  } catch {
    return { started: false, reason: 'not_loaded' };
  }
}
