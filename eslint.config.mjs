// Lint config. Each extension context gets its own globals (AGENTS §5.1).
// no-unsanitized enforces Hard Rule 9 (no unsafe DOM sinks) everywhere.
//
// Legacy violations that existed when lint was introduced are listed in
// eslint-suppressions.json. ESLint fails on any *new* violation. When you fix
// suppressed ones, run `npm run lint:prune` to shrink the file. Never add to it
// by hand; fix the code instead.
import js from '@eslint/js';
import nounsanitized from 'eslint-plugin-no-unsanitized';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const legacyContentGlobals = {
  JMUrlKey: 'readonly',
  JMFieldFilter: 'readonly',
  JMVisaPhrases: 'readonly',
  JMPanelWheel: 'readonly',
};

export default tseslint.config(
  {
    ignores: ['.output/', '.wxt/', 'node_modules/', 'libs/', 'docs/', 'coverage/'],
  },

  js.configs.recommended,
  nounsanitized.configs.recommended,

  {
    rules: {
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-script-url': 'error',
      'no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
    },
  },

  // TypeScript (src/ and config)
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ['wxt.config.ts'],
    languageOptions: { globals: { ...globals.node } },
  },
  // Worker code logs through the redacting logger (P1.5), never console.
  {
    files: ['background.js', 'aiService.js', 'deterministicMatcher.js', 'lib/*.mjs', 'src/background/**/*.ts', 'src/entrypoints/background.ts', 'src/storage/**/*.ts', 'src/core/**/*.ts'],
    rules: { 'no-console': 'error' },
  },
  // Secrets are read only in the service worker (AGENTS Hard Rule 7, P1.2).
  // credentials.ts also checks at runtime; this catches it at review time.
  {
    files: ['src/**/*.{ts,tsx}', 'profile.js', 'content.js', 'directFill.js', 'lib/*.js'],
    ignores: ['src/background/**', 'src/entrypoints/background.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['**/background/secrets/**', '**/background/settings/**'], message: 'Secrets are service-worker-only (AGENTS Hard Rule 7).' }] },
      ],
    },
  },

  // Legacy service worker and the modules it imports (bundled by WXT)
  {
    files: ['background.js', 'aiService.js', 'deterministicMatcher.js', 'lib/*.mjs'],
    languageOptions: {
      sourceType: 'module',
      globals: { ...globals.serviceworker, chrome: 'readonly' },
    },
  },

  // Legacy content scripts (classic scripts sharing globals, in load order)
  {
    files: ['content.js', 'directFill.js', 'lib/urlKey.js', 'lib/fieldFilter.js', 'lib/visaPhrases.js', 'lib/panelWheel.js'],
    languageOptions: {
      sourceType: 'script',
      globals: { ...globals.browser, chrome: 'readonly', module: 'readonly', ...legacyContentGlobals },
    },
  },

  // Legacy extension page
  {
    files: ['profile.js'],
    languageOptions: {
      sourceType: 'script',
      globals: {
        ...globals.browser,
        chrome: 'readonly',
        pdfjsLib: 'readonly',
        mammoth: 'readonly',
        JSZip: 'readonly',
      },
    },
  },

  // Tests and tooling
  {
    files: ['tests/**/*.{js,ts,tsx}', 'vitest.config.js', 'eslint.config.mjs'],
    languageOptions: {
      sourceType: 'module',
      globals: { ...globals.node, ...globals.browser },
    },
  },
  {
    // Tests build DOM fixtures from literal HTML and stub library APIs.
    files: ['tests/**/*.{js,ts,tsx}'],
    rules: {
      'no-unsanitized/property': 'off',
      'no-unsanitized/method': 'off',
      'no-unused-vars': ['error', { args: 'none', varsIgnorePattern: '^_' }],
    },
  },
);
