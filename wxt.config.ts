import { resolve } from 'node:path';
import { defineConfig } from 'wxt';
import { ATS_ORIGINS } from './src/core/sources/atsHosts';
import { DISCOVERY_ORIGINS } from './src/core/sources/policy';
import { LINKEDIN_ORIGIN } from './src/core/sources/linkedin';
import { OLLAMA_HOST_PERMISSIONS } from './src/core/llm/ollama';

// P0.1: the service worker is a WXT entrypoint (src/entrypoints/background.ts)
// that bundles the legacy background.js and everything it imports. The legacy
// page and content-script files still ship unchanged: they are copied
// byte-for-byte to the same paths they had at the repo root, so the <script>
// tags in profile.html keep working and the worker can inject the content
// scripts (src/shared/contentScripts.ts) by path. Files leave this list as
// they move into src/ (strangler pattern, AGENTS §8).
const LEGACY_FILES = [
  // content scripts (injected on demand; load order is CONTENT_JS)
  'lib/urlKey.js',
  'lib/fieldFilter.js',
  'lib/visaPhrases.js',
  'lib/panelWheel.js',
  'directFill.js',
  'content.js',
  'styles.css',
  // profile page
  'profile.html',
  'profile.js',
  'libs/pdf.min.js',
  'libs/pdf.worker.min.js',
  'libs/mammoth.browser.min.js',
  'libs/jszip.min.js',
  // icons
  'icons/icon16.png',
  'icons/icon48.png',
  'icons/icon128.png',
];

function legacyAssets(root: string) {
  return LEGACY_FILES.map((f) => ({ absoluteSrc: resolve(root, f), relativeDest: f }));
}

export default defineConfig({
  srcDir: 'src',
  manifestVersion: 3,
  // version / version_name come from package.json (the single source of truth).
  manifest: {
    name: 'AutoJobMatch – Resume Match & Application Assistant',
    description:
      'Analyze job postings against your resume using AI. Get match scores, skill gap analysis, and auto-fill applications.',
    // scripting: inject the content scripts on a toolbar click (activeTab) and
    // register them for opted-in ATS hosts. No static <all_urls> injection.
    // alarms: the discovery and check-in schedule (P3.1; owner approved 2026-12-20).
    permissions: ['storage', 'activeTab', 'scripting', 'webNavigation', 'alarms'],
    host_permissions: [
      'https://api.anthropic.com/*',
      'https://api.openai.com/*',
      'https://generativelanguage.googleapis.com/*',
      'https://api.groq.com/*',
      'https://api.cerebras.ai/*',
      'https://api.together.xyz/*',
      'https://openrouter.ai/*',
      'https://api.mistral.ai/*',
      'https://api.deepseek.com/*',
      'https://api.cohere.com/*',
      'https://jobmatchai-h1b.wadekargajanan.workers.dev/*',
    ],
    // ATS job sites, requested one by one when the user opts in
    // (Profile → AI Settings → Job sites). See src/core/sources/atsHosts.ts.
    // linkedin.com is requested when the user clicks "Import from LinkedIn"
    // (Hard Rule 6 as amended 2026-12-12; src/core/sources/linkedin.ts).
    // Ollama's localhost permissions are requested only when the user picks it (P1.4).
    // Discovery's posting-API hosts are asked for when the user adds a board on that ATS (P3.2; owner approved 2026-12-20).
    optional_host_permissions: [...ATS_ORIGINS, ...Object.values(DISCOVERY_ORIGINS), LINKEDIN_ORIGIN, ...OLLAMA_HOST_PERMISSIONS],
    action: {
      default_icon: {
        16: 'icons/icon16.png',
        48: 'icons/icon48.png',
        128: 'icons/icon128.png',
      },
    },
    // The web app (P2.1) doubles as the options page: right-click the toolbar
    // icon → Options opens it in a full tab.
    options_ui: { page: 'app.html', open_in_tab: true },
    icons: {
      16: 'icons/icon16.png',
      48: 'icons/icon48.png',
      128: 'icons/icon128.png',
    },
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    },
  },
  hooks: {
    'build:publicAssets': (wxt, files) => {
      files.push(...legacyAssets(wxt.config.root));
    },
  },
});
