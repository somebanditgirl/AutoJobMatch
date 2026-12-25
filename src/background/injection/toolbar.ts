// Toolbar button: inject the content scripts into the current tab on demand
// (activeTab grants access on the click), then open the panel. Replaces the
// old <all_urls> static content script (gap G1, P0.4).
import { CONTENT_CSS, CONTENT_JS } from '../../shared/contentScripts';

/** True if the content scripts are already running in the tab's top frame. */
export async function isInjected(tabId: number): Promise<boolean> {
  const [probe] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    // Runs in the extension's isolated world, where content.js sets this flag.
    func: () => (globalThis as { __jobmatchAILoaded?: boolean }).__jobmatchAILoaded === true,
  });
  return probe?.result === true;
}

export async function inject(tabId: number): Promise<void> {
  // Frames the extension may access: the top frame and same-origin frames via
  // activeTab, plus any opted-in ATS frames. Others are skipped by Chrome.
  // content.js ignores a second injection, so frames that already have it
  // (registered ATS scripts) are unaffected.
  const target = { tabId, allFrames: true };
  await chrome.scripting.insertCSS({ target, files: [...CONTENT_CSS] });
  await chrome.scripting.executeScript({ target, files: [...CONTENT_JS] });
}

export async function onActionClicked(tab: chrome.tabs.Tab): Promise<void> {
  const tabId = tab.id;
  if (tabId === undefined) return;
  try {
    if (!(await isInjected(tabId))) await inject(tabId);
  } catch {
    // No access to this page (chrome://, the Web Store, PDF viewer, ...).
    return;
  }
  // Target the top frame: iframes (e.g. reCAPTCHA) must never host the panel.
  await chrome.tabs.sendMessage(tabId, { type: 'TOGGLE_PANEL' }, { frameId: 0 }).catch(() => undefined);
}
