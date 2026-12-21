// Unlisted script (not in the manifest): injected with the legacy content
// scripts, before content.js (src/shared/contentScripts.ts). It exposes the
// fill engine to the panel as globalThis.__ajmFill.
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { createFillApi, type FillApi } from '../content/fill';

declare global {
  // A global the legacy content script reads (declare global needs `var`).
  var __ajmFill: FillApi | undefined;
}

export default defineUnlistedScript(() => {
  globalThis.__ajmFill ??= createFillApi();
});
