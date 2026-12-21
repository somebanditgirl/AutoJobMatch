// The content-script bundle, in load order (the files share globals).
// Used both for toolbar-click injection and for ATS auto-injection, so the two
// paths can't drift apart. fill.js is the bundled fill engine
// (src/entrypoints/fill.ts); content.js reads it as globalThis.__ajmFill.
export const CONTENT_JS = [
  'lib/urlKey.js',
  'lib/visaPhrases.js',
  'lib/panelWheel.js',
  'fill.js',
  'content.js',
] as const;

export const CONTENT_CSS = ['styles.css'] as const;
