// Service-worker entry. Listeners register synchronously when the worker
// starts (AGENTS §5.2). The legacy worker registers its own listeners at its
// top level; new background code moves in here piece by piece.
import '../../background.js';
import { reconcileAtsScripts } from '../background/injection/atsRegistration';
import { onActionClicked } from '../background/injection/toolbar';
import { log } from '../background/logging/log';

function reconcile(): void {
  reconcileAtsScripts().catch((e: unknown) => {
    log.error('ATS content-script registration failed', { error: e });
  });
}

export default defineBackground({
  type: 'module',
  main() {
    chrome.action.onClicked.addListener((tab) => void onActionClicked(tab));
    chrome.runtime.onInstalled.addListener(reconcile);
    chrome.runtime.onStartup.addListener(reconcile);
    chrome.permissions.onAdded.addListener(reconcile);
    chrome.permissions.onRemoved.addListener(reconcile);
  },
});
