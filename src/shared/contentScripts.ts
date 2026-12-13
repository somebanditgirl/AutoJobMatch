// The legacy content-script bundle, in load order (the files share globals).
// Used both for toolbar-click injection and for ATS auto-injection, so the two
// paths can't drift apart.
export const CONTENT_JS = [
  'lib/urlKey.js',
  'lib/fieldFilter.js',
  'lib/visaPhrases.js',
  'lib/panelWheel.js',
  'directFill.js',
  'content.js',
] as const;

export const CONTENT_CSS = ['styles.css'] as const;
