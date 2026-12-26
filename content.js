/**
 * @file content.js
 * @description Main content script for AutoJobMatch.
 *
 * ROLE IN EXTENSION ARCHITECTURE
 * --------------------------------
 * This file is injected into supported job-site pages (LinkedIn, Indeed,
 * Glassdoor, Greenhouse, Lever, Workday, etc.) by the manifest content_scripts
 * declaration.  It runs in the page's context (but is isolated from page JS)
 * and is responsible for ALL user-facing UI and interaction logic.
 *
 * Everything runs inside a single IIFE to avoid polluting the global namespace.
 * The panel and its toggle button each live inside their own Shadow DOM host so
 * the page's CSS can never bleed in and the extension's CSS can never bleed out.
 *
 * KEY RESPONSIBILITIES
 * ---------------------
 * 1. Shadow DOM side panel — renders the full analysis UI (score, skills, recs,
 *    insights, ATS keywords, cover letter, bullet rewriter, notes).
 * 2. Draggable floating ★ button — always-visible trigger that opens/closes panel.
 * 3. Job data extraction — scrapes title, company, location, salary, and the
 *    full job description from the host page using site-specific CSS selectors.
 * 4. Job analysis — sends extracted data to background.js for AI scoring and
 *    caches results in IndexedDB (via the worker) to avoid redundant API calls.
 * 5. AutoFill pipeline — detects form fields (text, select, radio, checkbox,
 *    custom dropdowns), sends them to the AI for answer generation, shows a
 *    preview for user review, then fills the form on confirmation.
 * 6. Cover letter & bullet rewriter — post-analysis AI writing tools.
 * 7. Job notes — per-URL free-text notes saved in IndexedDB (via the worker).
 * 8. SPA navigation detection — resets state when LinkedIn/Indeed navigate to a
 *    new job posting without a full page reload.
 */

// Injected into job site pages by manifest.json content_scripts

(function() {
  'use strict';

  // Prevent double injection (e.g. if the content script fires twice on the same page)
  if (window.__jobmatchAILoaded) return;
  window.__jobmatchAILoaded = true;


  // URL normalizer is loaded as a content script before us (see manifest.json).
  // Strips UTM/click-id noise so the analysis cache + applied-job dedupe work.
  // Defensive fallback if the helper failed to load for some reason.
  const normalizeUrl = (globalThis.JMUrlKey && globalThis.JMUrlKey.normalizeUrlForCache) || (u => u);

  // JD visa-phrase detector. Lets the panel warn the user about
  // "no sponsorship" / "U.S. citizens only" postings before they spend an
  // Analyze call. Defensive fallback so missing-helper never breaks the panel.
  const detectVisaSignal = (globalThis.JMVisaPhrases && globalThis.JMVisaPhrases.detectVisaSignal)
    || (() => ({ kind: 'unknown', match: null }));

  // ─── State ──────────────────────────────────────────────────────
  // Module-level variables shared across functions within this IIFE.

  let panelOpen = false;        // Whether the side panel is currently visible
  let currentAnalysis = null;   // The most recent analysis result for the current page
  let panelRoot = null;         // The host DOM element that contains the Shadow DOM panel
  let shadowRoot = null;        // The closed Shadow DOM root — panel elements are queried from here
  let toggleBtnRef = null;      // Reference to the floating toggle button (inside closed Shadow DOM)
  let toggleHostRef = null;     // The host DOM element that wraps the toggle button — needed for self-healing

  // Generation counter for analyze runs. Bumped when SPA navigation is
  // detected so an in-flight analysis can detect "the page changed under me"
  // and bail instead of caching/rendering against the wrong URL (I3).
  let _analyzeGen = 0;

  // H1B chip state — populated by scanH1bSignal, consumed by renderH1bChip
  // and the tab click handler. Reset on SPA navigation.
  let _h1bMatches      = null;   // [{ key, displayName, h1b: { history, total } }, ...]
  let _h1bActiveIdx    = 0;
  let _h1bLastUpdated  = '';

  // Whether the "Visa Sponsorship" collapsible section is open. Persisted
  // across panel opens / SPA navs under chrome.storage.local['jm_visaOpen']
  // so users who need visa info don't have to re-expand on every job.
  const VISA_OPEN_KEY  = 'jm_visaOpen';
  let _visaSectionOpen = false;

  // Preview-gate state (C5): field id → proposed value, set when the
  // preview shows and cleared on Apply, Cancel or SPA navigation.
  let _pendingFill = null;

  // Autofill badges — fixed-position pills that don't affect page layout
  let _badges            = [];        // [{ badgeEl, fieldEl, place }] for repositioning + cleanup
  let _badgeScrollHandler = null;     // scroll listener for badge repositioning
  let _badgeResizeObs    = null;      // ResizeObserver for badge repositioning

  // Resume slot switcher state — mirrors the worker's slot summary
  let _activeSlot = 0;                                  // Currently selected slot index (0-2)
  let _slotNames  = ['Resume 1', 'Resume 2', 'Resume 3']; // Display names for each slot
  let _slotHasData = [false, false, false];             // Whether each slot has a profile loaded

  // ─── Persistent analysis cache (IndexedDB, via the service worker) ─────
  // Caching analysis results prevents redundant API calls when the user
  // closes and reopens the panel or navigates back to a job they already viewed.
  // Since P1.3 the cache lives in the extension's IndexedDB, which pages and
  // content scripts can't read. The worker keys it by this page's URL (from
  // the message sender), keeps the newest 50 entries and expires them after
  // 24 hours.

  /**
   * Retrieves the cached analysis for this page.
   * @async
   * @returns {Promise<Object|null>} Cached result or null if not found.
   */
  async function getCachedAnalysis() {
    try {
      return (await sendMessage({ type: 'GET_CACHED_ANALYSIS' })) || null;
    } catch (_) {
      return null; // a cache miss is never fatal
    }
  }

  /**
   * Stores the analysis for this page. `url` is the page the analysis was made
   * for; the worker drops the write if the tab has since navigated elsewhere.
   * @async
   * @param {string} url  - Normalized URL the analysis belongs to.
   * @param {Object} data - The analysis payload to cache.
   */
  async function setCachedAnalysis(url, data) {
    try {
      await sendMessage({ type: 'SET_CACHED_ANALYSIS', url, data });
    } catch (_) { /* best-effort cache write */ }
  }

  // ─── Theme management ────────────────────────────────────────────
  // Themes: 'blue' (default), 'dark', 'warm'

  const THEME_ORDER = ['blue', 'dark', 'warm'];
  const THEME_FAB_COLORS = {
    blue: { bg: '#3b82f6', shadow: 'rgba(59,130,246,0.4)' },
    dark: { bg: '#1e3a5f', shadow: 'rgba(30,58,95,0.4)' },
    warm: { bg: '#d97706', shadow: 'rgba(217,119,6,0.4)' }
  };
  // Next theme's primary color shown inside the toggle button
  const THEME_ICONS = { blue: '\u2600\uFE0F', dark: '\uD83C\uDF19', warm: '\uD83C\uDF3B' };
  let _currentTheme = 'blue';

  /**
   * Applies the given theme to the panel and FAB toggle button.
   * @param {string} theme - 'blue', 'dark', or 'warm'
   */
  function applyTheme(theme) {
    _currentTheme = theme;
    const panel = shadowRoot && shadowRoot.getElementById('jm-panel');
    if (panel) {
      panel.classList.remove('theme-dark', 'theme-warm');
      if (theme === 'dark') panel.classList.add('theme-dark');
      if (theme === 'warm') panel.classList.add('theme-warm');
    }
    // Update FAB toggle button colors
    if (toggleBtnRef) {
      const colors = THEME_FAB_COLORS[theme] || THEME_FAB_COLORS.blue;
      toggleBtnRef.style.background = colors.bg;
      toggleBtnRef.style.boxShadow = `0 4px 12px ${colors.shadow}`;
    }
    // Update the theme toggle button indicator
    if (shadowRoot) {
      const themeBtn = shadowRoot.getElementById('jmThemeToggle');
      if (themeBtn) {
        themeBtn.textContent = THEME_ICONS[theme] || THEME_ICONS.blue;
        const nextIdx = (THEME_ORDER.indexOf(theme) + 1) % THEME_ORDER.length;
        const nextName = THEME_ORDER[nextIdx] === 'blue' ? 'Ocean Blue' : THEME_ORDER[nextIdx] === 'dark' ? 'Dark Mode' : 'Warm Amber';
        themeBtn.title = `Switch to ${nextName}`;
      }
    }
  }

  /**
   * Cycles to the next theme, saves it, and applies it.
   */
  async function cycleTheme() {
    const idx = THEME_ORDER.indexOf(_currentTheme);
    const nextTheme = THEME_ORDER[(idx + 1) % THEME_ORDER.length];
    _currentTheme = nextTheme;
    try {
      await chrome.storage.local.set({ jm_theme: nextTheme });
    } catch (e) { /* ignore */ }
    applyTheme(nextTheme);
  }

  /**
   * Loads the saved theme from storage and applies it.
   */
  async function loadTheme() {
    try {
      const result = await chrome.storage.local.get('jm_theme');
      const theme = result.jm_theme || 'blue';
      if (THEME_ORDER.includes(theme)) {
        applyTheme(theme);
      }
    } catch (e) { /* ignore */ }
  }

  // ─── Shadow DOM panel creation ──────────────────────────────────
  // The panel lives entirely inside a closed Shadow DOM so that:
  //   • The host page's CSS cannot override the panel's styles.
  //   • The panel's CSS cannot leak out and break the host page.
  //   • The panel's DOM is inaccessible to page scripts (mode: 'closed').

  /**
   * Creates the side panel Shadow DOM, injects styles and HTML, and wires events.
   * Called once on first use (lazy init — not on script inject).
   */
  function createPanel() {
    const host = document.createElement('div');
    host.id = 'jobmatch-ai-panel-host';
    // Same defensive inline styles as the toggle host — keep the panel
    // host alive against page CSS that broad-targets body's children.
    [
      ['display', 'block'], ['visibility', 'visible'], ['opacity', '1'],
      ['position', 'fixed'], ['top', '0'], ['left', '0'],
      ['width', '0'], ['height', '0'],
      ['z-index', '2147483647'],
      ['pointer-events', 'none'],
      ['transform', 'none'], ['filter', 'none'], ['clip', 'auto'],
      ['margin', '0'], ['padding', '0'], ['border', '0'],
    ].forEach(([k, v]) => host.style.setProperty(k, v, 'important'));
    document.body.appendChild(host);

    shadowRoot = host.attachShadow({ mode: 'closed' });
    panelRoot = host;

    const style = document.createElement('style');
    style.textContent = getPanelCSS();
    shadowRoot.appendChild(style);

    const panel = document.createElement('div');
    panel.id = 'jm-panel';
    // Static markup only (no interpolation): sections that start hidden are
    // shown, and filled with text, after analysis / autofill completes.
    panel.innerHTML = `
      <div class="jm-header">
        <h2>
          <span class="jm-icon">&#9733;</span>
          <div class="jm-title-text">
            <span class="jm-main-title">AutoJobMatch</span>
            <span class="jm-subtitle">Resume &amp; Job Analyzer</span>
          </div>
        </h2>
        <div style="display:flex;align-items:center;gap:8px;">
          <button class="jm-theme-btn" id="jmThemeToggle" title="Switch theme">&#9728;&#65039;</button>
        </div>
      </div>
      <div class="jm-nav">
        <button class="jm-nav-btn" data-nav="profile">Profile</button>
        <button class="jm-nav-btn" data-nav="qa">Q&A</button>
        <button class="jm-nav-btn" data-nav="saved">Saved</button>
        <button class="jm-nav-btn" data-nav="settings">Settings</button>
      </div>
      <div class="jm-body">
        <!-- Saved Jobs tab -->
        <div class="jm-tab-content" id="jmSavedTab">
          <div class="jm-saved-list" id="jmSavedList">
            <div class="jm-saved-empty" id="jmSavedEmpty">No saved jobs yet. Click 'Save Job' on any job posting to bookmark it.</div>
          </div>
        </div>

        <!-- Main content (default) -->
        <div class="jm-tab-content active" id="jmMainTab">
        <div class="jm-status" id="jmStatus"></div>

        <div class="jm-job-info" id="jmJobInfo">
          <div class="jm-job-title" id="jmJobTitle"></div>
          <div class="jm-job-company" id="jmJobCompany"></div>
          <div class="jm-job-meta">
            <span id="jmJobLocation" style="display:none">&#128205;&nbsp;<span id="jmJobLocationText"></span></span>
            <span id="jmJobSalary" style="display:none">&#128176;&nbsp;<span id="jmJobSalaryText"></span></span>
            <span id="jmJobId" style="display:none">&#128196;&nbsp;ID: <span id="jmJobIdText"></span></span>
          </div>
        </div>

        <!-- Visa & H1B info collapsed into one section so users who
             don't need this info aren't visually distracted by it. The
             whole <details> is hidden when neither sub-chip has data;
             open/closed state persists per-user under jm_visaOpen. -->
        <details class="jm-visa-section" id="jmVisaSection" style="display:none">
          <summary class="jm-visa-summary">
            <span class="jm-visa-summary-text">Visa Sponsorship</span>
            <span class="jm-visa-summary-hint" id="jmVisaSummaryHint"></span>
          </summary>
          <!-- Visa-phrase signal chip (filled by scanVisaSignal). Hidden
               by default; revealed when the JD contains explicit
               sponsorship language. -->
          <div class="jm-visa-chip" id="jmVisaChip" style="display:none" title=""></div>

          <!-- H1B history chip (filled by scanH1bSignal). Shows only when
               USCIS has approved petitions for this employer. Click
               opens the USCIS Employer Data Hub. -->
          <a class="jm-h1b-chip" id="jmH1bChip" href="https://www.uscis.gov/tools/reports-and-studies/h-1b-employer-data-hub" target="_blank" rel="noopener noreferrer" style="display:none" title=""></a>
        </details>

        <!-- Resume slot switcher -->
        <div class="jm-resume-switcher" id="jmResumeSwitch">
          <span class="jm-switch-label">Resume:</span>
          <div class="jm-switch-pills" id="jmSwitchPills"></div>
        </div>

        <div class="jm-actions">
          <button class="jm-btn jm-btn-primary" id="jmAnalyze">Analyze Job</button>
          <button class="jm-btn jm-btn-secondary" id="jmAutofill">AutoFill Application</button>
          <button class="jm-btn jm-btn-success" id="jmSaveJob" style="display:none">Save Job</button>
          <button class="jm-btn jm-btn-applied" id="jmMarkApplied" style="display:none">Mark as Applied</button>
          <button class="jm-btn jm-btn-outline" id="jmTailorBtn" style="display:none" title="Opens this job's tailored resume and cover letter in AutoJobMatch">&#128196; Tailor resume &amp; cover letter</button>
        </div>

        <div class="jm-autofill-warning" id="jmAutofillWarning" style="display:none">
          <button class="jm-autofill-warning-close" id="jmAutofillWarningClose" title="Dismiss">&#10005;</button>
          <div class="jm-autofill-warning-icon">&#9888;</div>
          <div class="jm-autofill-warning-text">
            <strong>Review before submitting</strong>
            <span>AI can make mistakes. Please check every autofilled answer on the form before hitting Submit.</span>
          </div>
        </div>

        <!-- Autofill preview gate (C5). Shown after the AI returns proposed
             answers; the user reviews each and approves before any field is
             actually written to. Default state is display:none. -->
        <div class="jm-section" id="jmAutofillPreview" style="display:none">
          <h3>Review before fill <span id="jmPreviewCount" style="font-weight:400;color:var(--jm-text-secondary);text-transform:none;letter-spacing:0"></span></h3>
          <div class="jm-preview-list" id="jmPreviewList"></div>
          <div class="jm-preview-actions">
            <button class="jm-btn jm-btn-primary" id="jmApplyFill" style="flex:1">Apply Selected</button>
            <button class="jm-btn jm-btn-secondary" id="jmCancelFill">Cancel</button>
          </div>
        </div>

        <div class="jm-score-section" id="jmScoreSection">
          <div class="jm-score-circle" id="jmScoreCircle">--</div>
          <div class="jm-score-label">Match Score</div>
          <ul class="jm-score-why" id="jmScoreWhy"></ul>
        </div>

        <div class="jm-section" id="jmMatchingSection">
          <h3>Matching Skills</h3>
          <div class="jm-tags" id="jmMatchingSkills"></div>
        </div>

        <div class="jm-section" id="jmMissingSection">
          <h3>Missing Skills</h3>
          <div class="jm-tags" id="jmMissingSkills"></div>
        </div>

        <div class="jm-section" id="jmRecsSection">
          <h3>Recommendations</h3>
          <ul class="jm-recs" id="jmRecs"></ul>
        </div>

        <div class="jm-section" id="jmInsightsSection">
          <h3>Insights</h3>
          <div id="jmInsights"></div>
        </div>

        <div class="jm-section" id="jmKeywordsSection">
          <h3>ATS Keywords</h3>
          <div class="jm-tags" id="jmKeywords"></div>
        </div>

        <!-- Truncation notice -->
        <div class="jm-trunc-notice" id="jmTruncNotice">
          &#9888; Job description was too long and was trimmed — match score may be approximate.
        </div>
        <div class="jm-trunc-notice" id="jmResumeTruncNotice">
          &#9888; Note: Your resume was truncated for analysis. Consider shortening it for better results.
        </div>

        <!-- Job notes (always visible) -->
        <div class="jm-notes-section">
          <h3>Notes</h3>
          <textarea class="jm-notes-textarea" id="jmNotesInput" placeholder="Add notes about this job — saved automatically..."></textarea>
        </div>
        </div><!-- end jmMainTab -->
      </div>
    `;
    shadowRoot.appendChild(panel);

    // Scroll the panel with the mouse wheel ourselves: many job sites cancel
    // wheel events page-wide, which would otherwise freeze the panel.
    if (typeof JMPanelWheel !== 'undefined') JMPanelWheel.attach(panel);

    // Wire up event listeners inside shadow DOM
    wireEvents(panel);

    // Load and apply saved theme
    loadTheme();

    return host;
  }

  /**
   * Returns the full CSS string for the side panel Shadow DOM.
   * All selectors are scoped inside the shadow root so they cannot
   * affect or be affected by the host page's stylesheet.
   * @returns {string} CSS text to inject into a <style> element.
   */
  function getPanelCSS() {
    return `
      * { margin: 0; padding: 0; box-sizing: border-box; }

      /* ── Theme CSS Variables ── */
      #jm-panel {
        --jm-primary: #3b82f6;
        --jm-primary-hover: #2563eb;
        --jm-bg: #ffffff;
        --jm-card-bg: #f8fafc;
        --jm-border: #e2e8f0;
        --jm-text: #1e293b;
        --jm-text-secondary: #64748b;
        --jm-text-muted: #94a3b8;
        --jm-tag-bg: #dbeafe;
        --jm-tag-text: #1e40af;
        --jm-hover-bg: #eff6ff;
        --jm-input-bg: #f8fafc;
        --jm-shadow: rgba(59,130,246,0.15);
        --jm-nav-inactive-bg: #f1f5f9;
        --jm-nav-inactive-text: #64748b;
      }

      #jm-panel.theme-dark {
        --jm-primary: #3b82f6;
        --jm-primary-hover: #2563eb;
        --jm-bg: #1e293b;
        --jm-card-bg: #0f172a;
        --jm-border: #334155;
        --jm-text: #f1f5f9;
        --jm-text-secondary: #cbd5e1;
        --jm-text-muted: #94a3b8;
        --jm-tag-bg: #1e3a5f;
        --jm-tag-text: #93c5fd;
        --jm-hover-bg: #334155;
        --jm-input-bg: #0f172a;
        --jm-shadow: rgba(0,0,0,0.3);
        --jm-nav-inactive-bg: #334155;
        --jm-nav-inactive-text: #94a3b8;
      }

      #jm-panel.theme-warm {
        --jm-primary: #d97706;
        --jm-primary-hover: #b45309;
        --jm-bg: #fffbf5;
        --jm-card-bg: #fefce8;
        --jm-border: #fde68a;
        --jm-text: #451a03;
        --jm-text-secondary: #92400e;
        --jm-text-muted: #a16207;
        --jm-tag-bg: #fef3c7;
        --jm-tag-text: #92400e;
        --jm-hover-bg: #fef9c3;
        --jm-input-bg: #fefce8;
        --jm-shadow: rgba(217,119,6,0.15);
        --jm-nav-inactive-bg: #fef3c7;
        --jm-nav-inactive-text: #92400e;
      }

      #jm-panel {
        position: fixed;
        top: 0;
        right: 0;
        width: 380px;
        height: 100vh;
        background: var(--jm-bg);
        box-shadow: none;
        display: flex;
        flex-direction: column;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        font-size: 14px;
        color: var(--jm-text);
        overflow: hidden;
        transform: translateX(100%);
        transition: transform 0.25s cubic-bezier(0.4, 0, 0.2, 1);
        z-index: 2147483646;
        pointer-events: auto;
      }

      #jm-panel.open {
        transform: translateX(0);
        box-shadow: -4px 0 24px rgba(0,0,0,0.15);
      }

      .jm-header {
        background: var(--jm-primary);
        color: white;
        padding: 14px 16px;
        display: flex;
        justify-content: space-between;
        align-items: center;
        flex-shrink: 0;
        gap: 8px;
      }
      #jm-panel.theme-dark .jm-header { background: #1e3a5f !important; }
      #jm-panel.theme-warm .jm-header { background: #d97706 !important; }

      .jm-header h2 { font-size: 16px; font-weight: 700; display: flex; align-items: center; gap: 8px; margin: 0; flex: 1; min-width: 0; }
      .jm-header h2 > .jm-icon { font-size: 30px; line-height: 1; flex-shrink: 0; }
      .jm-header .jm-title-text { display: flex; flex-direction: column; min-width: 0; }
      .jm-header .jm-title-text .jm-main-title { font-size: 16px; font-weight: 700; line-height: 1.2; white-space: nowrap; }
      .jm-header .jm-title-text .jm-subtitle { font-size: 10px; font-weight: 400; opacity: 0.75; line-height: 1.2; white-space: nowrap; }

      /* Theme toggle button */
      .jm-theme-btn {
        width: 28px;
        height: 28px;
        border-radius: 50%;
        border: 2px solid rgba(255,255,255,0.4);
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        background: rgba(255,255,255,0.15);
        color: #fff;
        font-size: 14px;
        transition: background 0.15s;
        flex-shrink: 0;
        padding: 0;
      }
      .jm-theme-btn:hover {
        background: rgba(255,255,255,0.3);
      }
      /* subtitle is now styled via .jm-title-text .jm-subtitle */

      .jm-close {
        background: rgba(255,255,255,0.2);
        border: none;
        color: white;
        width: 28px;
        height: 28px;
        border-radius: 6px;
        cursor: pointer;
        font-size: 18px;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: background 0.2s;
      }
      .jm-close:hover { background: rgba(255,255,255,0.35); }

      .jm-nav {
        display: flex;
        background: var(--jm-bg);
        border-bottom: 1px solid var(--jm-border);
        flex-shrink: 0;
      }

      .jm-nav-btn {
        flex: 1;
        padding: 9px 0;
        border: none;
        background: none;
        font-size: 12px;
        font-weight: 500;
        color: var(--jm-nav-inactive-text);
        cursor: pointer;
        transition: color 0.2s, background 0.2s;
        font-family: inherit;
        text-align: center;
      }

      .jm-nav-btn:hover {
        color: var(--jm-primary);
        background: var(--jm-hover-bg);
      }

      .jm-nav-btn.active {
        color: var(--jm-primary);
        border-bottom: 2px solid var(--jm-primary);
        font-weight: 600;
      }

      .jm-body {
        flex: 1;
        overflow-y: auto;
        overscroll-behavior: contain;
        padding: 20px;
      }

      .jm-actions {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin-bottom: 20px;
      }

      .jm-btn {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        padding: 10px 14px;
        border: none;
        border-radius: 8px;
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.2s;
        font-family: inherit;
      }

      .jm-btn-primary {
        background: var(--jm-primary);
        color: white;
      }
      .jm-btn-primary:hover { background: var(--jm-primary-hover); }

      .jm-btn-secondary {
        background: var(--jm-border);
        color: var(--jm-text-secondary);
      }
      .jm-btn-secondary:hover { background: var(--jm-hover-bg); }

      .jm-btn-success {
        background: #d1fae5;
        color: #059669;
      }
      .jm-btn-success:hover { background: #a7f3d0; }

      .jm-btn-applied {
        background: var(--jm-primary);
        color: white;
      }
      .jm-btn-applied:hover { background: var(--jm-primary-hover); }

      .jm-btn-applied-done {
        background: #93c5fd;
        color: #581c87;
        cursor: default;
      }

      .jm-btn:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }

      /* Autofill review warning */
      .jm-autofill-warning {
        position: relative;
        display: flex;
        align-items: flex-start;
        gap: 10px;
        background: #fef3c7;
        border: 1px solid #fcd34d;
        border-left: 4px solid #f59e0b;
        border-radius: 10px;
        padding: 12px 36px 12px 14px;
        margin-top: 10px;
        animation: jm-fade-in 0.2s ease;
      }
      #jm-panel.theme-dark .jm-autofill-warning {
        background: #2d2006;
        border-color: #92400e;
        border-left-color: #f59e0b;
      }
      .jm-autofill-warning-icon {
        font-size: 18px;
        line-height: 1;
        flex-shrink: 0;
        margin-top: 1px;
      }
      .jm-autofill-warning-text {
        display: flex;
        flex-direction: column;
        gap: 3px;
        font-size: 12px;
        color: #78350f;
        line-height: 1.5;
      }
      #jm-panel.theme-dark .jm-autofill-warning-text { color: #fcd34d; }
      .jm-autofill-warning-text strong { font-size: 13px; }
      .jm-autofill-warning-close {
        position: absolute;
        top: 8px;
        right: 8px;
        background: none;
        border: none;
        cursor: pointer;
        font-size: 12px;
        color: #92400e;
        padding: 2px 4px;
        border-radius: 4px;
        line-height: 1;
        opacity: 0.7;
      }
      .jm-autofill-warning-close:hover { opacity: 1; background: rgba(0,0,0,0.08); }

      /* Status bar */
      .jm-status {
        padding: 10px 14px;
        border-radius: 8px;
        font-size: 13px;
        margin-bottom: 16px;
        display: none;
      }
      .jm-status.info { display: block; background: var(--jm-tag-bg); color: var(--jm-tag-text); }
      .jm-status.error { display: block; background: #fee2e2; color: #dc2626; }
      .jm-status.success { display: block; background: #d1fae5; color: #059669; }

      /* Loading spinner */
      .jm-spinner {
        display: inline-block;
        width: 16px;
        height: 16px;
        border: 2px solid rgba(255,255,255,0.3);
        border-top-color: white;
        border-radius: 50%;
        animation: jm-spin 0.6s linear infinite;
      }
      @keyframes jm-spin { to { transform: rotate(360deg); } }

      /* Score display */
      .jm-score-section {
        text-align: center;
        margin-bottom: 16px;
        padding: 16px 14px;
        display: none;
        background: var(--jm-card-bg);
        border-radius: 10px;
        border: 1px solid var(--jm-border);
      }

      .jm-score-circle {
        width: 80px;
        height: 80px;
        border-radius: 50%;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 28px;
        font-weight: 700;
        color: white;
        margin-bottom: 6px;
      }

      .jm-score-label { font-size: 13px; color: var(--jm-text-secondary); }
      .jm-score-why { text-align: left; margin: 10px 0 0; padding-left: 18px; font-size: 12px; color: var(--jm-text-secondary); }
      .jm-score-why:empty { display: none; }
      .jm-score-why li { margin: 2px 0; }

      .score-green { background: linear-gradient(135deg, #10b981, #059669); }
      .score-amber { background: linear-gradient(135deg, #f59e0b, #d97706); }
      .score-red { background: linear-gradient(135deg, #ef4444, #dc2626); }

      /* Sections */
      .jm-section {
        margin-bottom: 20px;
        padding: 14px;
        display: none;
        overflow: hidden;
        background: var(--jm-card-bg);
        border-radius: 10px;
        border: 1px solid var(--jm-border);
      }
      /* Sections that contain card children — no card bg */
      #jmAutofillPreview {
        background: none;
        border: none;
        padding: 0;
        overflow: visible;
      }

      /* AutoFill preview (C5) */
      .jm-preview-list {
        display: flex;
        flex-direction: column;
        gap: 5px;
        max-height: 240px;
        overflow-y: auto;
        margin-bottom: 4px;
      }
      .jm-preview-row {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        padding: 7px 8px;
        background: var(--jm-card-bg);
        border-radius: 6px;
        border: 1px solid var(--jm-border);
        font-size: 12px;
        line-height: 1.4;
      }
      .jm-preview-row input[type="checkbox"] {
        margin-top: 2px;
        flex-shrink: 0;
        accent-color: var(--jm-primary);
        width: 14px;
        height: 14px;
      }
      .jm-preview-label { font-weight: 600; color: var(--jm-text); }
      .jm-preview-val { color: var(--jm-text-secondary); word-break: break-word; }
      .jm-preview-src { font-size: 11px; color: var(--jm-text-secondary); margin-top: 2px; }
      .jm-probe-blocker .jm-preview-label { color: var(--jm-danger, #b91c1c); }
      .jm-preview-src-ai { color: #92400e; }
      .jm-preview-row.jm-needs-input { background: #fffbeb; border-color: #fde68a; }
      .jm-preview-row.jm-needs-input .jm-preview-val { color: #92400e; }
      .jm-preview-actions { display: flex; gap: 8px; margin-top: 10px; }

      .jm-section h3 {
        font-size: 11px;
        font-weight: 700;
        color: var(--jm-text-secondary);
        margin-bottom: 12px;
        text-transform: uppercase;
        letter-spacing: 0.8px;
      }

      /* Skill tags */
      .jm-tags {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }

      .jm-tag {
        padding: 5px 10px;
        border-radius: 6px;
        font-size: 11px;
        font-weight: 500;
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        line-height: 1.2;
      }

      .jm-tag-match { background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; }
      .jm-tag-missing { background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; }
      .jm-tag-keyword { background: var(--jm-tag-bg); color: var(--jm-tag-text); border: 1px solid var(--jm-border); }

      /* Recommendations */
      .jm-recs {
        list-style: none;
        padding: 0;
        margin: 0;
      }

      .jm-recs li {
        padding: 6px 0;
        border-bottom: 1px solid var(--jm-border);
        font-size: 12px;
        line-height: 1.5;
        color: var(--jm-text);
      }
      .jm-recs li:last-child { border-bottom: none; }

      .jm-recs li::before {
        content: '\\2192 ';
        color: var(--jm-primary);
        font-weight: 600;
      }

      /* Insights */
      .jm-insight-block {
        background: var(--jm-card-bg);
        border-radius: 8px;
        padding: 12px;
        margin-bottom: 8px;
        border: 1px solid var(--jm-border);
      }

      .jm-insight-block h4 {
        font-size: 12px;
        font-weight: 600;
        color: var(--jm-primary);
        margin-bottom: 4px;
        text-transform: uppercase;
      }

      .jm-insight-block p {
        font-size: 13px;
        color: var(--jm-text-secondary);
        line-height: 1.5;
      }

      /* Job info card */
      .jm-job-info {
        background: var(--jm-card-bg);
        border-radius: 12px;
        padding: 14px;
        margin-bottom: 16px;
        border: 1px solid var(--jm-border);
        display: none;
      }

      /* Collapsible "Visa Sponsorship" section that holds both the
         visa-phrase chip and the H1B chip. Hidden when neither has data;
         starts collapsed when first shown (open/closed state persists
         per-user in chrome.storage.local). */
      .jm-visa-section {
        margin: 0 0 12px 0;
      }
      .jm-visa-section[open] .jm-visa-summary { margin-bottom: 8px; }
      .jm-visa-summary {
        cursor: pointer;
        list-style: none;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 7px 10px;
        background: var(--jm-card-bg);
        border: 1px solid var(--jm-border);
        border-radius: 8px;
        font-size: 12px;
        font-weight: 600;
        color: var(--jm-text);
        user-select: none;
        transition: background 0.12s;
      }
      .jm-visa-summary:hover { background: var(--jm-border-2, var(--jm-border)); }
      .jm-visa-summary::-webkit-details-marker { display: none; }
      /* Chevron drawn from CSS so we control the rotation cleanly. */
      .jm-visa-summary::before {
        content: '';
        display: inline-block;
        width: 0; height: 0;
        border-style: solid;
        border-width: 4px 0 4px 6px;
        border-color: transparent transparent transparent currentColor;
        transition: transform 0.15s;
        flex-shrink: 0;
      }
      .jm-visa-section[open] .jm-visa-summary::before { transform: rotate(90deg); }
      .jm-visa-summary-text { flex: 1; }
      .jm-visa-summary-hint {
        font-weight: 400;
        font-size: 11px;
        opacity: 0.7;
      }

      /* Visa-phrase signal chip (now lives inside the collapsible section).
         Two visual states driven by .jm-visa-chip-* modifier classes. */
      .jm-visa-chip {
        margin: 0 0 12px 0;
        padding: 9px 12px;
        border-radius: 10px;
        font-size: 12px;
        font-weight: 600;
        line-height: 1.4;
        display: flex;
        align-items: flex-start;
        gap: 8px;
      }
      .jm-visa-chip-no {
        background: #fef2f2;
        border: 1px solid #fecaca;
        color: #991b1b;
      }
      .jm-visa-chip-yes {
        background: #ecfdf5;
        border: 1px solid #a7f3d0;
        color: #065f46;
      }
      .jm-visa-chip .jm-visa-chip-icon { font-size: 14px; flex-shrink: 0; }
      .jm-visa-chip .jm-visa-chip-text  { flex: 1; }
      .jm-visa-chip .jm-visa-chip-quote {
        display: block;
        margin-top: 3px;
        font-weight: 400;
        font-style: italic;
        opacity: 0.85;
      }

      /* H1B history chip — shown when USCIS has approved petitions for this
         employer. Click opens the USCIS Employer Data Hub. */
      .jm-h1b-chip {
        margin: 0 0 12px 0;
        padding: 9px 12px;
        border-radius: 10px;
        font-size: 12px;
        font-weight: 600;
        line-height: 1.4;
        background: #eff6ff;
        border: 1px solid #bfdbfe;
        color: #1e40af;
        text-decoration: none;
        display: flex;
        align-items: flex-start;
        gap: 8px;
        cursor: pointer;
        transition: background 0.15s;
      }
      .jm-h1b-chip:hover { background: #dbeafe; }
      .jm-h1b-chip .jm-h1b-icon { font-size: 14px; flex-shrink: 0; }
      .jm-h1b-chip .jm-h1b-text { flex: 1; min-width: 0; }
      .jm-h1b-chip .jm-h1b-detail {
        display: block;
        margin-top: 3px;
        font-weight: 400;
        opacity: 0.85;
      }
      /* Numbered tabs — compact 1/2/3/4/5 pills that fit on one line even
         in the narrow chip. Hover any tab for the full company name +
         count via the title attribute. The active company name is shown
         on the row below the tabs, so the tab itself stays small. */
      .jm-h1b-chip .jm-h1b-tabs {
        display: flex;
        flex-wrap: nowrap;
        gap: 4px;
        margin-top: 6px;
      }
      .jm-h1b-chip .jm-h1b-tab {
        font: inherit;
        font-size: 11px;
        font-weight: 600;
        width: 22px;
        height: 22px;
        padding: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: #fff;
        border: 1px solid #bfdbfe;
        color: #1e3a8a;
        border-radius: 50%;
        cursor: pointer;
        flex-shrink: 0;
        transition: background 0.12s, border-color 0.12s, color 0.12s;
      }
      .jm-h1b-chip .jm-h1b-tab:hover { background: #dbeafe; }
      .jm-h1b-chip .jm-h1b-tab.is-active {
        background: #1e40af;
        border-color: #1e40af;
        color: #ffffff;
      }
      /* Active company name shown between the tab row and the graph. */
      .jm-h1b-chip .jm-h1b-active-name {
        display: block;
        margin-top: 5px;
        font-weight: 600;
        opacity: 0.95;
        word-break: break-word;
      }
      .jm-h1b-chip .jm-h1b-active-name .jm-h1b-active-count {
        font-weight: 400;
        opacity: 0.75;
        margin-left: 4px;
      }
      /* 5-year history mini-graph: one bar per fiscal year, oldest on the
         left, newest on the right. Hover any bar for the FY + count. */
      .jm-h1b-chip .jm-h1b-graph {
        display: flex;
        align-items: flex-end;
        gap: 3px;
        height: 28px;
        margin-top: 6px;
      }
      .jm-h1b-chip .jm-h1b-bar {
        flex: 1;
        min-height: 4px;
        background: #3b82f6;
        border-radius: 2px 2px 0 0;
        cursor: help;
        transition: opacity 0.15s;
      }
      .jm-h1b-chip .jm-h1b-bar:hover { opacity: 0.7; }
      .jm-h1b-chip .jm-h1b-bar.jm-h1b-bar-empty {
        background: #93c5fd;
        opacity: 0.5;
      }
      /* Tiny FY axis under the bars */
      .jm-h1b-chip .jm-h1b-axis {
        display: flex;
        justify-content: space-between;
        font-size: 10px;
        font-weight: 400;
        opacity: 0.7;
        margin-top: 2px;
      }

      .jm-job-info .jm-job-title {
        font-weight: 700;
        font-size: 14px;
        color: var(--jm-text);
        line-height: 1.35;
        word-wrap: break-word;
        overflow-wrap: break-word;
      }

      .jm-job-info .jm-job-company {
        font-size: 13px;
        font-weight: 500;
        color: var(--jm-primary);
        margin-top: 3px;
      }

      .jm-job-meta {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 10px;
      }

      .jm-job-meta span {
        font-size: 10px;
        color: var(--jm-text-secondary);
        display: inline-flex;
        align-items: center;
        gap: 3px;
        line-height: 1;
        background: var(--jm-surface, rgba(128,128,128,0.08));
        padding: 4px 8px;
        border-radius: 5px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 100%;
      }

      /* Backdrop (transparent overlay to capture outside clicks) */
      .jm-backdrop {
        position: fixed;
        top: 0;
        left: 0;
        width: 100vw;
        height: 100vh;
        background: transparent;
        z-index: 2147483645;
        /* Host has pointer-events:none to never block page clicks on the
           rest of the viewport; backdrop opts back in so click-outside
           still closes the panel. */
        pointer-events: auto;
      }

      /* Toggle button (outside panel) */
      .jm-toggle {
        position: fixed;
        width: 42px;
        height: 42px;
        border-radius: 50%;
        background: var(--jm-fab-bg, #3b82f6);
        color: white;
        border: none;
        cursor: grab;
        box-shadow: 0 4px 12px var(--jm-fab-shadow, rgba(59,130,246,0.4));
        font-size: 30px;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: box-shadow 0.2s, transform 0.2s;
        z-index: 2147483647;
        user-select: none;
        touch-action: none;
        /* Host element sets pointer-events:none so it never blocks page
           clicks on transparent areas; restore it here so the button
           itself stays clickable. */
        pointer-events: auto;
      }
      .jm-toggle:hover {
        transform: scale(1.1);
        box-shadow: 0 6px 16px var(--jm-fab-shadow, rgba(59,130,246,0.5));
      }
      .jm-toggle.dragging {
        cursor: grabbing;
        transform: scale(1.1);
        box-shadow: 0 8px 20px var(--jm-fab-shadow, rgba(59,130,246,0.6));
        transition: none;
      }

      /* Outline button */
      .jm-btn-outline {
        background: var(--jm-bg);
        border: 1.5px solid var(--jm-primary);
        color: var(--jm-primary);
      }
      .jm-btn-outline:hover { background: var(--jm-hover-bg); }

      /* Truncation notice */
      .jm-trunc-notice {
        font-size: 11px;
        color: #92400e;
        background: #fffbeb;
        border: 1px solid #fde68a;
        border-radius: 5px;
        padding: 6px 10px;
        margin-bottom: 10px;
        display: none;
      }

      /* Job notes */
      .jm-notes-section {
        border-top: 1px solid var(--jm-border);
        margin-top: 12px;
        padding-top: 12px;
      }
      .jm-notes-section h3 {
        font-size: 12px;
        font-weight: 600;
        color: var(--jm-text-muted);
        text-transform: uppercase;
        letter-spacing: 0.5px;
        margin-bottom: 6px;
      }
      .jm-notes-textarea {
        width: 100%;
        resize: vertical;
        border: 1px solid var(--jm-border);
        border-radius: 6px;
        padding: 8px 10px;
        font-size: 12.5px;
        font-family: inherit;
        color: var(--jm-text);
        background: var(--jm-input-bg);
        min-height: 62px;
        box-sizing: border-box;
      }
      .jm-notes-textarea:focus {
        outline: none;
        border-color: var(--jm-primary);
        box-shadow: 0 0 0 2px var(--jm-shadow);
      }

      /* Resume slot switcher */
      .jm-resume-switcher {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-bottom: 10px;
        flex-wrap: wrap;
      }
      .jm-switch-label {
        font-size: 11px;
        font-weight: 600;
        color: var(--jm-text-secondary);
        text-transform: uppercase;
        letter-spacing: 0.04em;
        white-space: nowrap;
      }
      .jm-switch-pills {
        display: flex;
        gap: 4px;
        flex-wrap: wrap;
      }
      .jm-switch-pill {
        font-size: 11px;
        padding: 3px 10px;
        border-radius: 20px;
        border: 1.5px solid var(--jm-border);
        background: transparent;
        color: var(--jm-text-secondary);
        cursor: pointer;
        transition: all 0.15s;
        white-space: nowrap;
        max-width: 90px;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .jm-switch-pill:hover:not(:disabled) {
        border-color: var(--jm-primary);
        color: var(--jm-primary);
      }
      .jm-switch-pill.active {
        background: var(--jm-primary);
        border-color: transparent;
        color: white;
        font-weight: 600;
      }
      .jm-switch-pill:disabled {
        opacity: 0.35;
        cursor: not-allowed;
      }

      /* Saved jobs tab */
      .jm-saved-list { display: flex; flex-direction: column; gap: 8px; }
      .jm-saved-card {
        background: var(--jm-card-bg); border-radius: 8px; padding: 12px;
        position: relative; border: 1px solid var(--jm-border);
        transition: border-color 0.15s;
      }
      .jm-saved-card:hover { border-color: var(--jm-primary); }
      .jm-saved-title { font-weight: 600; font-size: 13px; color: var(--jm-text); text-decoration: none; display: block; margin-bottom: 4px; }
      .jm-saved-title:hover { color: var(--jm-primary); }
      .jm-saved-company { font-size: 12px; color: var(--jm-text-secondary); }
      .jm-saved-meta { display: flex; align-items: center; gap: 8px; margin-top: 6px; font-size: 11px; color: var(--jm-text-muted); }
      .jm-saved-score { padding: 2px 8px; border-radius: 4px; color: #fff; font-weight: 600; font-size: 11px; }
      .jm-saved-delete {
        position: absolute; top: 8px; right: 8px;
        background: none; border: none; cursor: pointer;
        color: var(--jm-text-muted); font-size: 16px; line-height: 1;
        transition: color 0.15s;
      }
      .jm-saved-delete:hover { color: #ef4444; }
      .jm-saved-empty { text-align: center; color: var(--jm-text-muted); font-size: 13px; padding: 32px 16px; }

      /* Tab content visibility */
      .jm-tab-content { display: none; }
      .jm-tab-content.active { display: block; }

      @media (max-width: 500px) {
        #jm-panel { width: 100vw !important; }
        .jm-body { padding: 12px !important; }
      }
    `;
  }

  /**
   * Attaches all button click listeners and tab-switch handlers to the panel.
   * Called once after the panel HTML is injected into the Shadow DOM.
   * @param {HTMLElement} panel - The #jm-panel element inside the Shadow DOM.
   */
  function wireEvents(panel) {
    panel.querySelector('#jmAnalyze').addEventListener('click', () => {
      const btn = shadowRoot.getElementById('jmAnalyze');
      // If button says "Re-Analyze", force refresh; otherwise use cache
      const forceRefresh = btn.textContent.trim() === 'Re-Analyze';
      analyzeJob(forceRefresh);
    });
    panel.querySelector('#jmAutofill').addEventListener('click', autofillForm);
    panel.querySelector('#jmAutofillWarningClose').addEventListener('click', () => {
      shadowRoot.getElementById('jmAutofillWarning').style.display = 'none';
    });
    panel.querySelector('#jmSaveJob').addEventListener('click', saveJob);

    panel.querySelector('#jmMarkApplied').addEventListener('click', markApplied);
    panel.querySelector('#jmTailorBtn').addEventListener('click', openReview);
    // Autofill preview gate (C5)
    panel.querySelector('#jmApplyFill').addEventListener('click', applyAutofill);
    panel.querySelector('#jmCancelFill').addEventListener('click', cancelAutofill);
    // H1B chip tab clicks: switch active tab without navigating to USCIS.
    // The chip itself is an <a> so unhandled clicks still navigate; tab
    // buttons stop the event so only the graph below changes.
    panel.querySelector('#jmH1bChip').addEventListener('click', (e) => {
      const tab = e.target.closest && e.target.closest('.jm-h1b-tab');
      if (!tab) return;
      e.preventDefault();
      e.stopPropagation();
      const idx = parseInt(tab.dataset.h1bIdx, 10);
      if (!isNaN(idx) && _h1bMatches && _h1bMatches[idx]) {
        _h1bActiveIdx = idx;
        renderH1bChip();
      }
    });
    // Persist the open/closed state of the "Visa Sponsorship" section so
    // users who toggle it open don't have to re-toggle on every job.
    panel.querySelector('#jmVisaSection').addEventListener('toggle', (e) => {
      _visaSectionOpen = e.target.open;
      try { chrome.storage.local.set({ [VISA_OPEN_KEY]: _visaSectionOpen }); } catch (_) {}
    });

    panel.querySelector('#jmNotesInput').addEventListener('blur', saveJobNotes);
    panel.querySelector('#jmNotesInput').addEventListener('input', saveJobNotes);

    // Theme toggle button
    panel.querySelector('#jmThemeToggle').addEventListener('click', cycleTheme);

    // Nav buttons → open profile page at the right tab, or switch to Saved tab
    panel.querySelectorAll('.jm-nav-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.nav;
        if (tab === 'saved') {
          // Switch to Saved tab within the panel
          activateSavedTab();
        } else {
          // Deactivate Saved tab highlight if switching away
          deactivateSavedTab();
          // Fire-and-forget: route through sendMessage wrapper so an
          // invalidated extension context surfaces a clean error instead of
          // crashing the click handler.
          sendMessage({ type: 'OPEN_PROFILE_TAB', hash: tab }).catch(() => {});
        }
      });
    });
  }

  // ─── Saved Jobs tab ──────────────────────────────────────────

  /**
   * Activates the Saved tab: highlights the nav button, shows the saved
   * tab content, hides the main tab content, and fetches saved jobs.
   */
  function activateSavedTab() {
    if (!shadowRoot) return;
    // Highlight the Saved nav button
    shadowRoot.querySelectorAll('.jm-nav-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.nav === 'saved');
    });
    // Show saved tab, hide main tab
    const savedTab = shadowRoot.getElementById('jmSavedTab');
    const mainTab = shadowRoot.getElementById('jmMainTab');
    if (savedTab) savedTab.classList.add('active');
    if (mainTab) mainTab.classList.remove('active');
    // Fetch and render saved jobs each time the tab is activated
    loadSavedJobs();
  }

  /**
   * Deactivates the Saved tab: removes nav highlight, hides saved tab,
   * and restores the main tab content.
   */
  function deactivateSavedTab() {
    if (!shadowRoot) return;
    shadowRoot.querySelectorAll('.jm-nav-btn').forEach(btn => {
      btn.classList.remove('active');
    });
    const savedTab = shadowRoot.getElementById('jmSavedTab');
    const mainTab = shadowRoot.getElementById('jmMainTab');
    if (savedTab) savedTab.classList.remove('active');
    if (mainTab) mainTab.classList.add('active');
  }

  /**
   * Fetches saved jobs from background.js and renders them in the Saved tab.
   * @async
   */
  async function loadSavedJobs() {
    if (!shadowRoot) return;
    const list = shadowRoot.getElementById('jmSavedList');
    const emptyMsg = shadowRoot.getElementById('jmSavedEmpty');
    if (!list) return;

    try {
      const jobs = await sendMessage({ type: 'GET_SAVED_JOBS' });
      // Clear previous cards (keep the empty message element)
      list.querySelectorAll('.jm-saved-card').forEach(c => c.remove());

      if (!jobs || jobs.length === 0) {
        if (emptyMsg) emptyMsg.style.display = 'block';
        return;
      }

      if (emptyMsg) emptyMsg.style.display = 'none';

      jobs.forEach(job => {
        const card = document.createElement('div');
        card.className = 'jm-saved-card';
        card.dataset.jobId = job.id;

        // Title link
        const title = document.createElement('a');
        title.className = 'jm-saved-title';
        title.textContent = job.title || 'Unknown Position';
        title.href = job.url || '#';
        title.target = '_blank';
        title.rel = 'noopener';

        // Company
        const company = document.createElement('div');
        company.className = 'jm-saved-company';
        company.textContent = job.company || 'Unknown Company';

        // Meta row (score + date)
        const meta = document.createElement('div');
        meta.className = 'jm-saved-meta';

        if (job.score != null && job.score !== 0) {
          const score = document.createElement('span');
          score.className = 'jm-saved-score';
          score.textContent = job.score + '%';
          if (job.score >= 70) score.style.background = '#059669';
          else if (job.score >= 45) score.style.background = '#d97706';
          else score.style.background = '#dc2626';
          meta.appendChild(score);
        }

        if (job.date) {
          const date = document.createElement('span');
          date.textContent = 'Saved ' + job.date;
          meta.appendChild(date);
        }

        // Delete button
        const del = document.createElement('button');
        del.className = 'jm-saved-delete';
        del.innerHTML = '&#10005;';
        del.title = 'Remove saved job';
        del.addEventListener('click', () => deleteSavedJob(job.id, card));

        card.appendChild(title);
        card.appendChild(company);
        card.appendChild(meta);
        card.appendChild(del);
        list.appendChild(card);
      });
    } catch (e) {
      // Silently fail — user can retry by switching tabs
    }
  }

  /**
   * Deletes a saved job by ID (optimistic UI removal).
   * @async
   * @param {string} jobId - The saved job's ID.
   * @param {HTMLElement} cardEl - The card DOM element to remove.
   */
  async function deleteSavedJob(jobId, cardEl) {
    // Optimistic removal from DOM
    cardEl.remove();

    // Show empty state if no cards remain
    if (shadowRoot) {
      const list = shadowRoot.getElementById('jmSavedList');
      const emptyMsg = shadowRoot.getElementById('jmSavedEmpty');
      if (list && list.querySelectorAll('.jm-saved-card').length === 0 && emptyMsg) {
        emptyMsg.style.display = 'block';
      }
    }

    try {
      await sendMessage({ type: 'DELETE_JOB', jobId: jobId });
    } catch (e) {
      // If delete fails, reload the list to restore correct state
      loadSavedJobs();
    }
  }

  /**
   * Checks if the current page URL is already saved and updates
   * the Save Job button to show "Saved" state if so.
   * @async
   */
  async function checkIfSaved() {
    try {
      const jobs = await sendMessage({ type: 'GET_SAVED_JOBS' });
      const btn = shadowRoot.getElementById('jmSaveJob');
      if (!btn) return;
      const here = normalizeUrl(window.location.href);
      if (jobs && jobs.some(j => normalizeUrl(j.url) === here)) {
        btn.textContent = 'Saved';
        btn.disabled = true;
        btn.style.opacity = '0.7';
      } else {
        btn.textContent = 'Save Job';
        btn.disabled = false;
        btn.style.opacity = '1';
      }
    } catch (e) { /* ignore */ }
  }

  // ─── Toggle button (always visible) ────────────────────────────
  // The ★ button is a separate Shadow DOM host from the panel so it can float
  // freely without interfering with the panel's stacking context.
  // It supports both mouse drag and touch drag, and persists its last position
  // across page navigations using localStorage.

  /**
   * Creates the draggable floating ★ toggle button and appends it to the page.
   *
   * Position is restored from localStorage on creation. Drag state is tracked
   * with mousedown/mousemove/mouseup (and touch equivalents). A click only fires
   * togglePanel() if the button was not meaningfully dragged (delta < 4px).
   */
  function createToggleButton() {
    const btn = document.createElement('button');
    btn.className = 'jm-toggle';
    btn.id = 'jobmatch-ai-toggle';
    btn.innerHTML = '&#9733;';
    btn.title = 'AutoJobMatch';
    btn.setAttribute('role', 'button');
    btn.setAttribute('aria-label', 'Open AutoJobMatch panel');
    btn.setAttribute('aria-pressed', 'false');
    btn.setAttribute('tabindex', '0');
    toggleBtnRef = btn;

    // Restore saved position or default to bottom-right
    const saved = (() => {
      try { return JSON.parse(localStorage.getItem('jm-fab-pos')); } catch { return null; }
    })();
    const defaultRight = 24;
    const defaultBottom = 24;
    if (saved && typeof saved.right === 'number' && typeof saved.bottom === 'number') {
      btn.style.right  = saved.right + 'px';
      btn.style.bottom = saved.bottom + 'px';
      btn.style.left   = 'auto';
      btn.style.top    = 'auto';
    } else {
      btn.style.right  = defaultRight + 'px';
      btn.style.bottom = defaultBottom + 'px';
      btn.style.left   = 'auto';
      btn.style.top    = 'auto';
    }

    // Auto-position based on what's at the corner was the wrong abstraction
    // — the button's position is user-controlled (drag), and the real
    // problem was reCAPTCHA painting over us, not which spot we sit in.
    // Stacking is now handled by attaching the host to <html> rather than
    // <body> (see the documentElement.appendChild call below).

    // ── Drag logic ──
    let didDrag = false, startX, startY, startRight, startBottom;
    const MIN_MARGIN = 8;
    const DRAG_THRESHOLD = 4;

    function onMove(e) {
      const cx = e.touches ? e.touches[0].clientX : e.clientX;
      const cy = e.touches ? e.touches[0].clientY : e.clientY;
      const dx = cx - startX;
      const dy = cy - startY;

      // Only start dragging after movement exceeds threshold
      if (!didDrag && Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
      didDrag = true;
      btn.classList.add('dragging');

      // Calculate new right/bottom with bounds checking (8px min margin)
      let newRight  = startRight - dx;
      let newBottom = startBottom - dy;
      newRight  = Math.max(MIN_MARGIN, Math.min(newRight,  window.innerWidth  - 48 - MIN_MARGIN));
      newBottom = Math.max(MIN_MARGIN, Math.min(newBottom, window.innerHeight - 48 - MIN_MARGIN));

      btn.style.right  = newRight + 'px';
      btn.style.bottom = newBottom + 'px';
      btn.style.left   = 'auto';
      btn.style.top    = 'auto';
    }

    function onEnd(e) {
      btn.classList.remove('dragging');
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup',   onEnd);
      document.removeEventListener('touchmove', onMove);
      document.removeEventListener('touchend',  onEnd);

      if (didDrag) {
        // Save position as {right, bottom}
        const pos = {
          right:  parseInt(btn.style.right,  10),
          bottom: parseInt(btn.style.bottom, 10)
        };
        try { localStorage.setItem('jm-fab-pos', JSON.stringify(pos)); } catch {}
      }
    }

    btn.addEventListener('mousedown', e => {
      startX = e.clientX; startY = e.clientY;
      startRight  = parseInt(btn.style.right,  10) || defaultRight;
      startBottom = parseInt(btn.style.bottom, 10) || defaultBottom;
      didDrag = false;
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup',   onEnd);
      e.preventDefault();
    });

    btn.addEventListener('touchstart', e => {
      startX = e.touches[0].clientX; startY = e.touches[0].clientY;
      startRight  = parseInt(btn.style.right,  10) || defaultRight;
      startBottom = parseInt(btn.style.bottom, 10) || defaultBottom;
      didDrag = false;
      document.addEventListener('touchmove', onMove, { passive: false });
      document.addEventListener('touchend',  onEnd);
      e.preventDefault();
    }, { passive: false });

    // Only fire click if not dragged (threshold already checked during move)
    btn.addEventListener('click', e => {
      if (!didDrag) togglePanel();
    });

    // Keyboard accessibility: Enter and Space trigger toggle
    btn.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        togglePanel();
      }
    });

    // Attach to shadow root for isolation
    const host = document.createElement('div');
    host.id = 'jobmatch-ai-toggle-host';
    toggleHostRef = host; // module-level reference so self-healing can re-attach a detached host
    // Defend against page CSS that might target the host (e.g. Greenhouse
    // / Workday React templates with broad 'body > div' rules). Force-set
    // every visibility-affecting property inline with !important so page
    // styles can't override them. Host itself is a 0×0 fixed anchor in
    // the corner — the actual button inside the shadow uses its own
    // position:fixed bottom/right.
    [
      ['display', 'block'], ['visibility', 'visible'], ['opacity', '1'],
      ['position', 'fixed'], ['top', '0'], ['left', '0'],
      ['width', '0'], ['height', '0'],
      ['z-index', '2147483647'],
      ['pointer-events', 'none'], // button inside re-enables pointer-events
      ['transform', 'none'], ['filter', 'none'], ['clip', 'auto'],
      ['margin', '0'], ['padding', '0'], ['border', '0'],
    ].forEach(([k, v]) => host.style.setProperty(k, v, 'important'));
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = getPanelCSS();
    shadow.appendChild(style);
    shadow.appendChild(btn);
    document.body.appendChild(host);
  }

  // ─── Resume slot switcher ─────────────────────────────────────

  /** Applies a slot summary ({names, active, hasData}) from the worker. */
  function applySlotSummary(summary) {
    if (!summary) return;
    _activeSlot  = summary.active ?? 0;
    _slotNames   = summary.names || ['Resume 1', 'Resume 2', 'Resume 3'];
    _slotHasData = summary.hasData || [false, false, false];
  }

  /**
   * Loads slot state from the worker and renders the switcher pills. The panel
   * gets slot names and which slots have data, never the profiles.
   * Called when the panel opens so the switcher always reflects current storage.
   * @async
   */
  async function loadSlotState() {
    try {
      applySlotSummary(await sendMessage({ type: 'GET_SLOT_SUMMARY' }));
      renderSlotSwitcher();
    } catch (e) { /* ignore — switcher stays hidden */ }
  }

  /**
   * Renders the three slot pills into #jmSwitchPills.
   * Disables pills for empty slots. Marks the active slot with .active class.
   */
  function renderSlotSwitcher() {
    const container = shadowRoot && shadowRoot.getElementById('jmSwitchPills');
    if (!container) return;
    container.innerHTML = '';
    _slotNames.forEach((name, i) => {
      const btn = document.createElement('button');
      btn.className = 'jm-switch-pill' + (i === _activeSlot ? ' active' : '');
      btn.textContent = name || `Resume ${i + 1}`;
      btn.title = _slotHasData[i] ? name : `${name} (empty)`;
      btn.disabled = !_slotHasData[i];
      btn.addEventListener('click', () => switchSlot(i));
      container.appendChild(btn);
    });
  }

  /**
   * Switches the active resume slot (in the worker), and resets
   * the current analysis so the user re-analyzes with the new resume.
   * @async
   * @param {number} slotIndex - The slot index (0, 1, or 2) to switch to.
   */
  async function switchSlot(slotIndex) {
    if (slotIndex === _activeSlot) return;
    try {
      // The worker switches only to a slot that has a profile; the AI calls
      // read the active slot from there.
      const summary = await sendMessage({ type: 'SWITCH_SLOT', slot: slotIndex });
      applySlotSummary(summary);
      renderSlotSwitcher();
      if (_activeSlot !== slotIndex) return; // slot was empty — button should have been disabled

      // Reset analysis — it was scored against the previous resume
      currentAnalysis = null;
      const analyzeBtn = shadowRoot.getElementById('jmAnalyze');
      if (analyzeBtn) analyzeBtn.textContent = 'Analyze Job';

      // Hide all result sections so the panel is clean for the new resume
      ['jmScoreSection','jmMatchingSection','jmMissingSection','jmRecsSection',
       'jmInsightsSection','jmKeywordsSection',
       'jmSaveJob','jmMarkApplied','jmTailorBtn'
      ].forEach(id => {
        const el = shadowRoot.getElementById(id);
        if (el) el.style.display = 'none';
      });

      setStatus(`Switched to ${_slotNames[slotIndex] || `Resume ${slotIndex + 1}`}. Click Analyze Job.`, 'success');
      setTimeout(clearStatus, 2500);
    } catch (e) {
      setStatus('Could not switch resume: ' + e.message, 'error');
    }
  }

  // ─── Panel toggle ─────────────────────────────────────────────

  /**
   * Opens or closes the side panel.
   * On first open, createPanel() is called to build the Shadow DOM.
   * When opening, also triggers checkIfApplied() and loadJobNotes()
   * so the panel always reflects the latest state for the current URL.
   */
  // Reference to the backdrop element inside the panel's shadow DOM
  let _backdropEl = null;
  // Reference to the escape key handler so we can add/remove it
  let _escHandler = null;

  function togglePanel() {
    panelOpen = !panelOpen;
    if (!panelRoot) createPanel();

    // If the page (e.g. a heavy React app like Greenhouse) has removed
    // our hosts from the DOM, re-attach them when the user explicitly
    // triggers the panel. Event-driven so it can never loop with the
    // page's reconciler — only fires on user action.
    if (panelRoot && !panelRoot.isConnected) {
      try { document.body.appendChild(panelRoot); } catch (_) {}
    }
    if (toggleHostRef && !toggleHostRef.isConnected) {
      try { document.body.appendChild(toggleHostRef); } catch (_) {}
    }

    const panel = shadowRoot.getElementById('jm-panel');

    // Update accessibility attributes on the toggle button
    if (toggleBtnRef) {
      toggleBtnRef.setAttribute('aria-label', panelOpen ? 'Close AutoJobMatch panel' : 'Open AutoJobMatch panel');
      toggleBtnRef.setAttribute('aria-pressed', String(panelOpen));
    }

    if (panelOpen) {
      // Create backdrop inside the shadow DOM
      if (!_backdropEl) {
        _backdropEl = document.createElement('div');
        _backdropEl.className = 'jm-backdrop';
        _backdropEl.addEventListener('click', () => togglePanel());
        shadowRoot.insertBefore(_backdropEl, shadowRoot.firstChild.nextSibling);
      } else {
        _backdropEl.style.display = 'block';
      }

      panelRoot.classList.add('open');
      panel.classList.add('open');

      // Add Escape key handler
      _escHandler = (e) => {
        if (e.key === 'Escape' && panelOpen) togglePanel();
      };
      document.addEventListener('keydown', _escHandler);

      loadSlotState();
      checkIfApplied();
      checkIfSaved();
      loadJobNotes();
      loadVisaSectionState().then(() => {
        // Have to load state BEFORE the scans render so the section opens
        // in the user's preferred state on first appearance.
        scanVisaSignal();
        scanH1bSignal();
      });
      // Ensure we start on the main tab when opening the panel
      deactivateSavedTab();
    } else {
      panel.classList.remove('open');
      panelRoot.classList.remove('open');

      // Hide backdrop
      if (_backdropEl) _backdropEl.style.display = 'none';

      // Remove Escape key handler
      if (_escHandler) {
        document.removeEventListener('keydown', _escHandler);
        _escHandler = null;
      }
    }
    // Button always stays visible — never hide the toggle host
  }

  // ─── Status helpers ───────────────────────────────────────────

  /**
   * Displays a status message inside the panel (info / success / error styles).
   * @param {string} text - Message to display.
   * @param {'info'|'success'|'error'} type - CSS modifier class for color.
   */
  function setStatus(text, type) {
    const el = shadowRoot.getElementById('jmStatus');
    el.textContent = text;
    el.className = 'jm-status ' + type;
  }

  /** Hides the status bar (used after a timed delay post-success). */
  function clearStatus() {
    const el = shadowRoot.getElementById('jmStatus');
    el.className = 'jm-status';
    el.style.display = 'none';
  }

  /**
   * Show or hide the "Visa Sponsorship" collapsible section based on
   * whether either sub-chip has data. Also writes a tiny hint into the
   * summary line so users can tell at a glance whether anything's there
   * even when the section is collapsed.
   */
  function updateVisaSection() {
    const section = shadowRoot && shadowRoot.getElementById('jmVisaSection');
    if (!section) return;
    const visa = shadowRoot.getElementById('jmVisaChip');
    const h1b  = shadowRoot.getElementById('jmH1bChip');
    const hasVisa = visa && visa.style.display !== 'none';
    const hasH1b  = h1b  && h1b.style.display  !== 'none';
    if (!hasVisa && !hasH1b) {
      section.style.display = 'none';
      return;
    }
    // Tiny inline summary so a collapsed section still tells you something.
    const bits = [];
    if (hasVisa) bits.push(visa.classList.contains('jm-visa-chip-yes') ? '✓ sponsored' : '⚠ no sponsorship');
    if (hasH1b)  bits.push('🌐 H1B history');
    const hint = shadowRoot.getElementById('jmVisaSummaryHint');
    if (hint) hint.textContent = bits.length ? '· ' + bits.join(' · ') : '';
    section.style.display = '';
    section.open = !!_visaSectionOpen;
  }

  /** Load the persisted open/closed state once on panel open. */
  async function loadVisaSectionState() {
    try {
      const r = await chrome.storage.local.get(VISA_OPEN_KEY);
      _visaSectionOpen = !!r[VISA_OPEN_KEY];
    } catch (_) { _visaSectionOpen = false; }
  }

  /**
   * Run the visa-phrase detector against the current page's JD and render
   * a chip above the action buttons. Called when the panel opens and after
   * SPA navigation. Pure regex/string match — no AI call, no network.
   * Stays silent if no signal is found.
   */
  function scanVisaSignal() {
    const chip = shadowRoot && shadowRoot.getElementById('jmVisaChip');
    if (!chip) return;
    let jd = '';
    try { jd = extractJobDescription() || ''; } catch (_) { /* extraction can throw on weird pages */ }
    const sig = detectVisaSignal(jd);

    if (sig.kind === 'no-sponsor') {
      chip.className = 'jm-visa-chip jm-visa-chip-no';
      chip.replaceChildren(
        h('span', { className: 'jm-visa-chip-icon' }, '\u26A0'),
        h('span', { className: 'jm-visa-chip-text' },
          'No sponsorship indicated ',
          h('span', { className: 'jm-visa-chip-quote' }, `JD says: \u201C${sig.match}\u201D`)),
      );
      chip.title = 'This posting appears to exclude visa sponsorship. Click Analyze for the full match if you still want to apply.';
      chip.style.display = 'flex';
    } else if (sig.kind === 'sponsor') {
      chip.className = 'jm-visa-chip jm-visa-chip-yes';
      chip.replaceChildren(
        h('span', { className: 'jm-visa-chip-icon' }, '\u2713'),
        h('span', { className: 'jm-visa-chip-text' },
          'Visa sponsorship offered ',
          h('span', { className: 'jm-visa-chip-quote' }, `JD says: \u201C${sig.match}\u201D`)),
      );
      chip.title = 'This posting explicitly mentions sponsorship.';
      chip.style.display = 'flex';
    } else {
      chip.style.display = 'none';
      chip.className = 'jm-visa-chip';
      chip.replaceChildren();
      chip.title = '';
    }
    updateVisaSection();
  }

  /**
   * Look up the current page's company in the public H1B endpoint and render
   * the H1B chip. Fail-soft on every error — the chip just doesn't show.
   * Caching, fetch, and timeout all live in background.js (handleH1bLookup);
   * this function only handles UI rendering.
   *
   * Tied to _analyzeGen so an SPA navigation mid-flight can short-circuit a
   * stale render. Same pattern as analyzeJob's gen guard.
   */
  async function scanH1bSignal() {
    const chip = shadowRoot && shadowRoot.getElementById('jmH1bChip');
    if (!chip) return;
    const hideAndDone = () => { chip.style.display = 'none'; updateVisaSection(); };
    let company = '';
    try { company = (extractCompany() || '').trim(); } catch (_) {}
    if (!company || company.length < 2) return hideAndDone();

    const myGen = _analyzeGen;
    let data;
    try {
      data = await sendMessage({ type: 'H1B_LOOKUP', company });
    } catch (_) { data = null; }

    if (myGen !== _analyzeGen) return;
    if (!data || !data.found) return hideAndDone();

    // Prefer the new `matches` array. Fall back to constructing a
    // single-element array from the legacy top-level fields if a stale
    // cache layer ever returns the old shape (no current path does, but
    // it's a one-line safety net).
    const matches = Array.isArray(data.matches) && data.matches.length > 0
      ? data.matches
      : (data.h1b ? [{ key: '_legacy', displayName: data.displayName || '', h1b: data.h1b }] : []);
    if (matches.length === 0) return hideAndDone();

    _h1bMatches      = matches;
    _h1bActiveIdx    = 0;
    _h1bLastUpdated  = data.lastUpdated || '';
    renderH1bChip();
  }

  /**
   * (Re-)render the H1B chip from current module state. Called by
   * scanH1bSignal on first load and by the tab click handler when the user
   * switches between matches.
   */
  function renderH1bChip() {
    const chip = shadowRoot && shadowRoot.getElementById('jmH1bChip');
    if (!chip || !_h1bMatches || _h1bMatches.length === 0) {
      if (chip) chip.style.display = 'none';
      updateVisaSection();
      return;
    }
    const m     = _h1bMatches[_h1bActiveIdx] || _h1bMatches[0];
    const total = (m.h1b && m.h1b.total) || 0;
    if (total <= 0) { chip.style.display = 'none'; updateVisaSection(); return; }

    // Everything here comes from the third-party H1B endpoint, so it is
    // rendered as text only, and counts are coerced to numbers.
    const count = (n) => (Number(n) || 0).toLocaleString();
    const dateLine = `H1B sponsor \u2014 data through ${_h1bLastUpdated || 'n/a'} `;
    let tabsOrName;
    if (_h1bMatches.length > 1) {
      // Numbered pill tabs + active company name on its own row.
      const tabs = _h1bMatches.map((mm, i) => h('button', {
        type: 'button',
        className: 'jm-h1b-tab' + (i === _h1bActiveIdx ? ' is-active' : ''),
        dataset: { h1bIdx: String(i) },
        title: `${prettyEntityName(mm.displayName)} \u2014 ${count(mm.h1b && mm.h1b.total)} approved`,
      }, String(i + 1)));
      const activeName  = prettyEntityName(m.displayName || '');
      const activeCount = (m.h1b && m.h1b.total)
        ? h('span', { className: 'jm-h1b-active-count' }, `\u00B7 ${count(m.h1b.total)} approved`)
        : null;
      tabsOrName = [
        h('span', { className: 'jm-h1b-tabs' }, tabs),
        h('span', { className: 'jm-h1b-active-name' }, activeName, activeCount),
      ];
    } else {
      tabsOrName = h('span', { className: 'jm-h1b-detail' }, prettyEntityName(m.displayName || ''));
    }

    chip.replaceChildren(
      h('span', { className: 'jm-h1b-icon' }, '\u{1F310}'),
      h('span', { className: 'jm-h1b-text' }, dateLine, tabsOrName, renderH1bGraph(m.h1b.history || [])),
    );
    chip.title = 'Click bars or this chip to view the full H1B history on the USCIS Employer Data Hub.';
    chip.style.display = 'flex';
    updateVisaSection();
  }

  /**
   * Reverse-sorted history → bar elements. Returns null when history is
   * empty. Values come from the third-party H1B endpoint: numbers are
   * coerced and labels are text only.
   */
  function renderH1bGraph(history) {
    if (!Array.isArray(history) || history.length === 0) return null;
    const oldestFirst = history.slice().reverse();
    const approved = (r) => Number(r && r.approved) || 0;
    const max = oldestFirst.reduce((m, r) => Math.max(m, approved(r)), 0);
    if (max === 0) return null;
    const bars = oldestFirst.map(r => h('span', {
      className: 'jm-h1b-bar' + (approved(r) === 0 ? ' jm-h1b-bar-empty' : ''),
      style: { height: `${Math.max(8, Math.round((approved(r) / max) * 100))}%` },
      title: `FY${r.fy}: ${approved(r).toLocaleString()} approved`,
    }));
    return [
      h('span', { className: 'jm-h1b-graph' }, bars),
      h('span', { className: 'jm-h1b-axis' },
        h('span', null, `FY${oldestFirst[0].fy}`),
        h('span', null, `FY${oldestFirst[oldestFirst.length - 1].fy}`)),
    ];
  }

  /**
   * Title-case all-caps USCIS names ("CAPITAL ONE SERVICES LLC" →
   * "Capital One Services LLC") and truncate very long names so tab
   * labels stay readable. Names that already have mixed case pass
   * through untouched.
   */
  function prettyEntityName(name) {
    let s = String(name || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    if (s === s.toUpperCase()) {
      s = s.replace(/[A-Za-z][A-Za-z]*/g, w => w.charAt(0) + w.slice(1).toLowerCase());
    }
    return s.length > 36 ? s.slice(0, 34) + '…' : s;
  }

  /**
   * Scrolls the panel's scrollable body to bring a section into view.
   * Uses the panel's own scrollable container rather than window.scrollIntoView,
   * which would scroll the host page instead of the Shadow DOM panel.
   * @param {HTMLElement} el - The element to scroll to inside the panel.
   */
  function scrollPanelTo(el) {
    const body = shadowRoot.querySelector('.jm-body');
    if (!body) return;
    body.scrollTo({ top: el.offsetTop - 10, behavior: 'smooth' });
  }

  // ─── Job description extraction ───────────────────────────────
  // Each function tries a prioritised list of CSS selectors for supported job
  // sites, then falls back to heuristic DOM scanning.  Returns an empty string
  // (or null) when nothing can be found, so callers can show an error.

  /**
   * Extracts the full job description text from the current page.
   * Tries site-specific selectors first, then generic heuristics.
   * @returns {string} The extracted job description text, or '' if not found.
   */
  function extractJobDescription() {
    // ATS-specific selectors
    const selectors = [
      // Greenhouse
      '#content .job-post-content',
      '#content #gh_jid',
      '.job__description',
      // Lever
      '.posting-page .content',
      '.section-wrapper.page-full-width',
      // Workday
      '[data-automation-id="jobPostingDescription"]',
      '.job-description',
      // LinkedIn
      '.jobs-description__content',
      '.description__text',
      '.jobs-box__html-content',
      // Indeed
      '#jobDescriptionText',
      '.jobsearch-jobDescriptionText',
      // Generic
      '[class*="job-description"]',
      '[class*="jobDescription"]',
      '[id*="job-description"]',
      '[id*="jobDescription"]',
      '[class*="posting-description"]',
      'article[class*="job"]',
      '.job-details',
      '.job-content',
    ];

    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && el.innerText.trim().length > 100) {
        return el.innerText.trim();
      }
    }

    // Fallback: try to find the largest text block on page
    const blocks = document.querySelectorAll('main, article, [role="main"], .content, #content');
    let bestBlock = null;
    let bestLen = 0;
    for (const block of blocks) {
      const text = block.innerText.trim();
      if (text.length > bestLen) {
        bestLen = text.length;
        bestBlock = text;
      }
    }

    if (bestBlock && bestLen > 200) return bestBlock;

    // Last resort: body text
    return document.body.innerText.substring(0, 10000);
  }

  /** @returns {string} The job title extracted from the page, or ''. */
  function extractJobTitle() {
    const selectors = [
      'h1.job-title', 'h1.posting-headline', '.job-title h1',
      'h1[class*="title"]', '.jobs-unified-top-card__job-title',
      'h1', '.posting-headline h2',
      'h2.job-title', '[data-automation-id="jobTitle"]'
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && el.innerText.trim().length > 2 && el.innerText.trim().length < 200) {
        return el.innerText.trim();
      }
    }
    return document.title.split('|')[0].split('-')[0].trim();
  }

  /**
   * Extracts company name using multiple strategies in priority order.
   * @returns {string} The company name, or ''.
   */
  function extractCompany() {
    const locationWords = /multiple locations|remote|hybrid|on-?site|united states|worldwide/i;
    const stateAbbr = /^[A-Z]{2},?\s/;

    function isValidCompany(text) {
      if (!text || text.length < 2 || text.length > 100) return false;
      if (locationWords.test(text) || stateAbbr.test(text)) return false;
      return true;
    }

    // ── Strategy 1: Site-specific CSS selectors ──
    const selectors = [
      // LinkedIn
      '.jobs-unified-top-card__company-name',
      '.job-details-jobs-unified-top-card__company-name a',
      // Indeed
      '[data-testid="inlineHeader-companyName"]',
      '.jobsearch-InlineCompanyRating-companyHeader a',
      // Glassdoor
      '[data-test="employer-name"]',
      // Greenhouse
      '.company-name',
      // Lever
      '.posting-categories .sort-by-team.posting-category:first-child',
      // Workday
      '[data-automation-id="company"]',
      // Phenom (Dell, etc.)
      '.job-company', '[data-ph-at-id="company-name"]',
      // Schema.org structured data
      '[itemprop="hiringOrganization"] [itemprop="name"]',
      // Generic
      '.company-name', '.employer-name',
    ];
    for (const sel of selectors) {
      try {
        const el = document.querySelector(sel);
        if (el && isValidCompany(el.innerText.trim())) {
          return el.innerText.trim();
        }
      } catch (_) {}
    }

    // ── Strategy 2: JSON-LD structured data (schema.org) ──
    try {
      const scripts = document.querySelectorAll('script[type="application/ld+json"]');
      for (const script of scripts) {
        const data = JSON.parse(script.textContent);
        const org = data?.hiringOrganization?.name
          || data?.employerOverview?.name
          || (Array.isArray(data) && data.find(d => d['@type'] === 'JobPosting')?.hiringOrganization?.name);
        if (org && isValidCompany(org)) return org;
      }
    } catch (_) {}

    // ── Strategy 3: <meta> tags ──
    try {
      const ogSiteName = document.querySelector('meta[property="og:site_name"]')?.content;
      if (ogSiteName && isValidCompany(ogSiteName) && !ogSiteName.toLowerCase().includes('greenhouse')
          && !ogSiteName.toLowerCase().includes('lever') && !ogSiteName.toLowerCase().includes('workday')) {
        return ogSiteName;
      }
    } catch (_) {}

    // ── Strategy 4: Page title pattern matching ──
    // Many job pages: "Job Title - Company Name" or "Job Title | Company Name" or "Job Title at Company"
    try {
      const title = document.title;
      // "at Company" pattern
      const atMatch = title.match(/\bat\s+([A-Z][A-Za-z0-9\s&.,']+?)(?:\s*[-|]|\s*$)/);
      if (atMatch && isValidCompany(atMatch[1].trim())) return atMatch[1].trim();
      // "Title - Company" or "Title | Company" (take the LAST segment)
      const parts = title.split(/\s*[-|]\s*/);
      if (parts.length >= 2) {
        // Try last part first, then second part
        for (let i = parts.length - 1; i >= 1; i--) {
          const candidate = parts[i].trim();
          // Skip common non-company suffixes
          if (/careers|jobs|apply|hiring|job board|greenhouse|lever|workday/i.test(candidate)) continue;
          if (isValidCompany(candidate) && candidate.length > 2 && candidate.length < 50) {
            return candidate;
          }
        }
      }
    } catch (_) {}

    // ── Strategy 5: Hostname extraction ──
    try {
      const host = window.location.hostname;
      const parts = host.split('.');
      const skip = new Set([
        // generic
        'jobs', 'careers', 'apply', 'hire', 'www', 'com', 'org', 'net', 'io', 'co', 'uk', 'boards', 'app',
        // ATS/job-board hostnames — never the actual employer
        'greenhouse', 'lever', 'workday', 'myworkday', 'smartrecruiters',
        'ashbyhq', 'ashby', 'workable', 'breezy', 'icims', 'taleo',
        'jobvite', 'bamboohr', 'recruitee', 'teamtailor', 'pinpointhq',
        'rippling', 'gusto', 'comeet', 'jazzhr',
        // common job aggregators
        'linkedin', 'indeed', 'glassdoor', 'ziprecruiter', 'monster',
        'simplyhired', 'angel', 'wellfound', 'dice', 'builtin',
      ]);
      for (const part of parts) {
        if (!skip.has(part) && part.length > 2) {
          // Capitalize first letter
          return part.charAt(0).toUpperCase() + part.slice(1);
        }
      }
    } catch (_) {}

    return '';
  }

  /** @returns {string} The job location extracted from the page, or ''. */
  function extractLocation() {
    const selectors = [
      // LinkedIn
      '.jobs-unified-top-card__bullet',
      '.job-details-jobs-unified-top-card__primary-description-container .tvm__text',
      // Indeed
      '[data-testid="job-location"], .jobsearch-JobInfoHeader-subtitle > div:last-child',
      // Glassdoor
      '[data-test="emp-location"]',
      // Greenhouse
      '.location', '.job-post-location',
      // Lever
      '.posting-categories .sort-by-team.posting-category:nth-child(2)',
      '.posting-categories .location',
      // Workday
      '[data-automation-id="locations"]',
      // Generic
      '[class*="location"]', '[class*="job-location"]',
      '[data-field="location"]', '[itemprop="jobLocation"]'
    ];
    for (const sel of selectors) {
      try {
        const el = document.querySelector(sel);
        if (el) {
          const text = el.innerText.trim();
          if (text.length > 1 && text.length < 150) return text;
        }
      } catch (e) { /* skip invalid selectors */ }
    }
    return '';
  }

  /** @returns {string} The salary/compensation text extracted from the page, or ''. */
  function extractSalary() {
    // Site-specific selectors
    const selectors = [
      // LinkedIn
      '.salary-main-rail__data-body',
      '.jobs-unified-top-card__job-insight--highlight span',
      // Indeed
      '#salaryInfoAndJobType', '.jobsearch-JobMetadataHeader-item',
      '[data-testid="attribute_snippet_testid"]',
      // Glassdoor
      '[data-test="detailSalary"]',
      // Greenhouse / Lever / Workday
      '[data-automation-id="salary"]',
      // Phenom (Dell, etc)
      '.job-salary', '.salary-range', '.compensation-range',
      // Generic
      '[class*="salary"]', '[class*="compensation"]', '[class*="pay-range"]',
      '[class*="pay_range"]', '[data-field="salary"]'
    ];
    for (const sel of selectors) {
      try {
        const el = document.querySelector(sel);
        if (el) {
          const text = el.innerText.trim();
          if (text.length > 1 && text.length < 200 && /\d/.test(text)) return text;
        }
      } catch (e) { /* skip */ }
    }
    // Regex fallback: search JD text for salary patterns
    const jdText = (document.querySelector('.jobs-description__content') ||
                    document.querySelector('#jobDescriptionText') ||
                    document.querySelector('[class*="job-description"]') ||
                    document.body).innerText || '';
    const patterns = [
      /\$[\d,]+(?:\.\d{2})?\s*[-–to]+\s*\$[\d,]+(?:\.\d{2})?(?:\s*\/?\s*(?:year|yr|annually|hour|hr|month|mo))?/i,
      /\$[\d,]+(?:\.\d{2})?\s*(?:\/?\s*(?:year|yr|annually|hour|hr|month|mo))/i,
      /\d{2,3}k\s*[-–to]+\s*\d{2,3}k(?:\s*(?:\/?\s*(?:year|yr|annually))?)/i,
      /(?:salary|compensation|pay)[:\s]*\$[\d,]+(?:\s*[-–to]+\s*\$[\d,]+)?/i
    ];
    for (const pat of patterns) {
      const match = jdText.match(pat);
      if (match) return match[0].trim();
    }
    return '';
  }

  /** @returns {string} The job ID/reference number extracted from the page, or ''. */
  function extractJobId() {
    // Site-specific selectors
    const selectors = [
      // Workday
      '[data-automation-id="jobID"]',
      // Generic
      '[class*="job-id"]', '[class*="jobId"]', '[class*="requisition"]',
      '[class*="ref-number"]', '[data-field="job-id"]',
    ];
    for (const sel of selectors) {
      try {
        const el = document.querySelector(sel);
        if (el) {
          const text = el.innerText.trim();
          if (text.length > 1 && text.length < 50) return text;
        }
      } catch (_) {}
    }
    // Regex fallback: search page text for job ID patterns
    const bodyText = document.body.innerText || '';
    const patterns = [
      /(?:job\s*(?:id|#|number|ref|reference|code)[:\s]*)([\w-]{3,20})/i,
      /(?:requisition\s*(?:id|#|number)?[:\s]*)([\w-]{3,20})/i,
      /(?:posting\s*(?:id|#)?[:\s]*)([\w-]{3,20})/i,
    ];
    for (const pat of patterns) {
      const match = bodyText.match(pat);
      if (match && match[1]) return match[1].trim();
    }
    // Try URL path for numeric job IDs
    const urlMatch = window.location.pathname.match(/\/(\d{5,12})(?:\/|$)/);
    if (urlMatch) return urlMatch[1];
    return '';
  }

  // ─── Analyze job ──────────────────────────────────────────────

  /**
   * Runs a job analysis for the current page: extracts the JD, sends it to the
   * AI via background.js, caches the result, and renders it in the panel.
   *
   * If a cached result exists for the current URL and forceRefresh is false,
   * the cached result is displayed immediately with no API call.
   *
   * @async
   * @param {boolean} [forceRefresh=false] - When true, bypasses the cache and
   *   always makes a fresh AI call (triggered by the "Re-Analyze" button).
   */
  async function analyzeJob(forceRefresh) {
    const btn = shadowRoot.getElementById('jmAnalyze');
    // Normalize once. Used as cache key and stored on currentAnalysis so
    // downstream (Save / Mark Applied) and the background dedupe see the
    // same key for the same job, regardless of the source URL.
    const pageUrl = normalizeUrl(window.location.href);
    // Capture a generation token. If the user SPA-navigates while we're
    // awaiting the AI response, the SPA observer bumps _analyzeGen and we
    // detect the mismatch below — preventing a stale analysis from rendering
    // on the new job's panel.
    const myGen = ++_analyzeGen;
    const isStale = () => _analyzeGen !== myGen;

    // Check cache first (unless force re-analyze)
    const cached = await getCachedAnalysis();
    if (isStale()) return; // user navigated while cache lookup was in flight
    if (!forceRefresh && cached) {
      currentAnalysis = cached.analysis;
      showJobMeta(cached.title, cached.company, cached.location, cached.salary, cached.jobId);
      renderAnalysis(cached.response);
      shadowRoot.getElementById('jmSaveJob').style.display = 'flex';
      const cachedAppliedBtn = shadowRoot.getElementById('jmMarkApplied');
      if (cachedAppliedBtn.textContent !== 'Applied') cachedAppliedBtn.style.display = 'flex';
      shadowRoot.getElementById('jmTailorBtn').style.display = 'flex';
      btn.textContent = 'Re-Analyze';
      setStatus('Showing cached results.', 'success');
      setTimeout(clearStatus, 2000);
      return;
    }

    btn.disabled = true;
    btn.innerHTML = '<span class="jm-spinner"></span> Analyzing...';
    let analysisSucceeded = false;

    try {
      const jd = extractJobDescription();
      const title = extractJobTitle();
      const company = extractCompany();
      const location = extractLocation();
      const salary = extractSalary();
      const jobId = extractJobId();

      if (jd.length < 50) {
        setStatus('Could not find a job description on this page.', 'error');
        return;
      }

      showJobMeta(title, company, location, salary, jobId);

      // Warn if the extracted JD is too short to produce reliable results,
      // but don't block — the user can still trigger analysis.
      if (jd.length < 100) {
        setStatus('Could not extract enough job details from this page. Try copying the job description manually.', 'error');
        btn.disabled = false;
        btn.textContent = 'Analyze Job';
        return;
      }

      setStatus('Analyzing job match...', 'info');

      const response = await sendMessage({
        type: 'ANALYZE_JOB',
        jobDescription: jd,
        jobTitle: title,
        company: company
      });

      // Bail before mutating any UI/storage if the user navigated mid-flight.
      // Without this, the previous job's analysis renders on the new page.
      if (isStale()) return;

      currentAnalysis = { ...response, title, company, location, salary, jobId, url: pageUrl };
      await setCachedAnalysis(pageUrl, { response, analysis: currentAnalysis, title, company, location, salary, jobId });
      if (isStale()) return;
      analysisSucceeded = true;
      renderAnalysis(response);
      clearStatus();

      // Show truncation notices if text was trimmed
      shadowRoot.getElementById('jmTruncNotice').style.display = response.jdTruncated ? 'block' : 'none';
      shadowRoot.getElementById('jmResumeTruncNotice').style.display = response.truncated ? 'block' : 'none';

      // Show the save, applied and tailor buttons
      shadowRoot.getElementById('jmSaveJob').style.display = 'flex';
      const appliedBtn = shadowRoot.getElementById('jmMarkApplied');
      if (appliedBtn.textContent !== 'Applied') {
        appliedBtn.style.display = 'flex';
      }
      shadowRoot.getElementById('jmTailorBtn').style.display = 'flex';
    } catch (err) {
      setStatus('Error: ' + err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = analysisSucceeded ? 'Re-Analyze' : 'Analyze Job';
    }
  }

  /**
   * Renders the job title, company, location, and salary in the panel header.
   * Elements with no data are hidden to avoid empty UI gaps.
   * @param {string} title    - Job title text.
   * @param {string} company  - Company name.
   * @param {string} location - Job location string.
   * @param {string} salary   - Salary/compensation string.
   */
  function showJobMeta(title, company, location, salary, jobId) {
    const jobInfo = shadowRoot.getElementById('jmJobInfo');
    shadowRoot.getElementById('jmJobTitle').textContent = title;
    shadowRoot.getElementById('jmJobCompany').textContent = company;
    jobInfo.style.display = 'block';
    if (location) {
      shadowRoot.getElementById('jmJobLocationText').textContent = location;
      shadowRoot.getElementById('jmJobLocation').style.display = 'inline-flex';
    }
    if (salary) {
      shadowRoot.getElementById('jmJobSalaryText').textContent = salary;
      shadowRoot.getElementById('jmJobSalary').style.display = 'inline-flex';
    }
    if (jobId) {
      shadowRoot.getElementById('jmJobIdText').textContent = jobId;
      shadowRoot.getElementById('jmJobId').style.display = 'inline-flex';
    }
  }

  /**
   * Populates all analysis sections in the panel (score, matching skills,
   * missing skills, recommendations, insights, ATS keywords).
   * Each section is shown only if the AI returned data for it.
   * @param {Object} data - The analysis object returned by background.js handleAnalyzeJob.
   */
  function renderAnalysis(data) {
    // Score
    const scoreSection = shadowRoot.getElementById('jmScoreSection');
    const scoreCircle = shadowRoot.getElementById('jmScoreCircle');
    const score = data.matchScore || 0;
    scoreCircle.textContent = score;
    scoreCircle.className = 'jm-score-circle ' + getScoreClass(score);
    scoreSection.style.display = 'block';
    // Why: the rubric's criteria and any filter that would skip this job (P3.4).
    const why = [
      ...(data.filterReasons || []).map(r => 'Filtered out: ' + r),
      ...(data.scoreReasons || []),
    ];
    shadowRoot.getElementById('jmScoreWhy').replaceChildren(...why.map(r => h('li', null, r)));

    // Matching skills
    const matchingSection = shadowRoot.getElementById('jmMatchingSection');
    const matchingEl = shadowRoot.getElementById('jmMatchingSkills');
    if (data.matchingSkills && data.matchingSkills.length) {
      matchingEl.replaceChildren(...data.matchingSkills.map(s =>
        h('span', { className: 'jm-tag jm-tag-match' }, s)));
      matchingSection.style.display = 'block';
    }

    // Missing skills
    const missingSection = shadowRoot.getElementById('jmMissingSection');
    const missingEl = shadowRoot.getElementById('jmMissingSkills');
    if (data.missingSkills && data.missingSkills.length) {
      missingEl.replaceChildren(...data.missingSkills.map(s =>
        h('span', { className: 'jm-tag jm-tag-missing' }, s)));
      missingSection.style.display = 'block';
    }

    // Recommendations
    const recsSection = shadowRoot.getElementById('jmRecsSection');
    const recsEl = shadowRoot.getElementById('jmRecs');
    if (data.recommendations && data.recommendations.length) {
      recsEl.replaceChildren(...data.recommendations.map(r => h('li', null, r)));
      recsSection.style.display = 'block';
    }

    // Insights
    const insightsSection = shadowRoot.getElementById('jmInsightsSection');
    const insightsEl = shadowRoot.getElementById('jmInsights');
    if (data.insights) {
      const insightBlock = (heading, text) =>
        h('div', { className: 'jm-insight-block' }, h('h4', null, heading), h('p', null, text));
      insightsEl.replaceChildren(
        data.insights.strengths ? insightBlock('Strengths', data.insights.strengths) : '',
        data.insights.gaps ? insightBlock('Gaps', data.insights.gaps) : '',
      );
      insightsSection.style.display = 'block';

      // Keywords
      if (data.insights.keywords && data.insights.keywords.length) {
        const keySection = shadowRoot.getElementById('jmKeywordsSection');
        const keyEl = shadowRoot.getElementById('jmKeywords');
        keyEl.replaceChildren(...data.insights.keywords.map(k =>
          h('span', { className: 'jm-tag jm-tag-keyword' }, k)));
        keySection.style.display = 'block';
      }
    }
  }

  /**
   * Maps a 0–100 match score to a CSS class for color-coding the score circle.
   * @param {number} score - The match score.
   * @returns {'score-green'|'score-amber'|'score-red'}
   */
  function getScoreClass(score) {
    if (score >= 70) return 'score-green';
    if (score >= 45) return 'score-amber';
    return 'score-red';
  }

  // ─── Save job ─────────────────────────────────────────────────

  /**
   * Saves the current job to the user's saved-jobs list via background.js.
   * Requires a completed analysis (currentAnalysis must be non-null).
   * @async
   */
  async function saveJob() {
    if (!currentAnalysis) return;
    try {
      await sendMessage({
        type: 'SAVE_JOB',
        jobData: {
          title: currentAnalysis.title,
          company: currentAnalysis.company,
          location: currentAnalysis.location || '',
          salary: currentAnalysis.salary || '',
          score: currentAnalysis.matchScore,
          url: currentAnalysis.url,
          // The posting's text, so the saved job also lands in Jobs (P3.2).
          description: extractJobDescription(),
          analysis: currentAnalysis
        }
      });
      // Update button to "Saved" state
      const saveBtn = shadowRoot.getElementById('jmSaveJob');
      if (saveBtn) {
        saveBtn.textContent = 'Saved';
        saveBtn.disabled = true;
        saveBtn.style.opacity = '0.7';
      }
      setStatus('Job saved to tracker!', 'success');
      setTimeout(clearStatus, 2000);
    } catch (err) {
      setStatus('Error saving: ' + err.message, 'error');
    }
  }

  // ─── Mark as Applied ─────────────────────────────────────────

  /**
   * Records the current job as applied in the user's applied-jobs list.
   * Deduplication is handled by background.js (URL-based).
   * Updates the button text to "Applied ✓" on success.
   * @async
   */
  async function markApplied() {
    if (!currentAnalysis) return;
    const btn = shadowRoot.getElementById('jmMarkApplied');
    btn.disabled = true;
    // Answers the user typed into this page's form become Q&A suggestions
    // (src/content/fill/learn.ts). Also happens on submit; sends only what's new.
    try { globalThis.__ajmFill?.learn(); } catch (_) { /* learning is best effort */ }
    // The form's values, recorded with the application when this job is in
    // the user's Jobs list (P5.5). Stays on the device.
    let submitted = [];
    try { submitted = globalThis.__ajmFill?.submitted() || []; } catch (_) { /* no form here */ }
    try {
      await sendMessage({
        type: 'MARK_APPLIED',
        submitted,
        jobData: {
          title: currentAnalysis.title,
          company: currentAnalysis.company,
          location: currentAnalysis.location || '',
          salary: currentAnalysis.salary || '',
          score: currentAnalysis.matchScore || 0,
          url: currentAnalysis.url
        }
      });
      btn.textContent = 'Applied';
      btn.className = 'jm-btn jm-btn-applied-done';
      setStatus('Marked as applied!', 'success');
      setTimeout(clearStatus, 2000);
    } catch (err) {
      setStatus('Error: ' + err.message, 'error');
      btn.disabled = false;
    }
  }

  async function checkIfApplied() {
    try {
      const jobs = await sendMessage({ type: 'GET_APPLIED_JOBS' });
      const here = normalizeUrl(window.location.href);
      if (jobs && jobs.some(j => normalizeUrl(j.url) === here)) {
        const btn = shadowRoot.getElementById('jmMarkApplied');
        btn.textContent = 'Applied';
        btn.className = 'jm-btn jm-btn-applied-done';
        btn.style.display = 'flex';
      }
    } catch (e) { /* ignore */ }
  }

  // ─── AutoFill (P4.1–P4.2) ─────────────────────────────────────
  // 1. Detect: the fill engine (src/content/fill, globalThis.__ajmFill)
  //    describes the page's fields and keeps the element references.
  // 2. Plan: FILL_PLAN asks the service worker for a value per field, from
  //    the user's own data only (profile, confirmed facts, Preferences →
  //    Sensitive answers, Q&A). Sensitive questions are never sent to AI.
  // 3. AI: only fields the plan couldn't answer and that aren't sensitive
  //    go to GENERATE_AUTOFILL.
  // 4. Preview (C5): the user reviews every proposed value, then Apply
  //    writes the ticked ones through the engine's setters and shows the
  //    form's own validation errors.
  // Blockers (P4.5): sign-in, account-creation and verification walls stop
  // the fill; a CAPTCHA and required questions only the user can answer
  // are listed. Nothing here solves or bypasses them (Hard Rule 5).

  const NEEDS_TEXT = {
    unanswered_sensitive: 'Sensitive question: answer it yourself, or add your answer in the web app under Preferences → Sensitive answers.',
    no_matching_option: "None of the options matches your answer: choose one yourself.",
    upload: 'Attach the file yourself.',
    personal: 'Personal question: answer it yourself.',
    consent: 'Read this and tick it yourself.',
  };
  const SOURCE_TEXT = { profile: 'Profile', preferences: 'Preferences', qa: 'Your Q&A', ai: 'AI, checked against your confirmed facts' };

  /** The legacy autofill prompt's field types. */
  function promptFieldType(kind) {
    if (kind === 'select' || kind === 'combobox') return 'dropdown';
    if (kind === 'radio' || kind === 'checkbox' || kind === 'textarea') return kind;
    return 'text';
  }

  const _norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  /** An AI answer for a field, or null when it doesn't fit the field (not one of its options). */
  function aiValue(field, ans) {
    const val = String((ans && (ans.selected_option || ans.generated_text)) || '').trim();
    if (!val || val === 'NEEDS_USER_INPUT') return null;
    if (field.kind === 'checkbox') return /^(yes|true|checked)$/i.test(val) ? 'Yes' : /^(no|false|unchecked)$/i.test(val) ? 'No' : null;
    if (field.options.length > 0) return field.options.find((o) => _norm(o) === _norm(val)) || null;
    return val;
  }

  async function autofillForm() {
    const btn = shadowRoot.getElementById('jmAutofill');
    if (!btn) return;
    btn.disabled = true;
    btn.replaceChildren(h('span', { className: 'jm-spinner' }), ' Scanning form...');
    const warning = shadowRoot.getElementById('jmAutofillWarning');
    if (warning) warning.style.display = 'none';

    try {
      const fill = globalThis.__ajmFill;
      if (!fill) throw new Error('The fill engine did not load. Reload the page and try again.');
      const { ats, fields, unreachableFrames, probes } = fill.detect();
      const wall = probes.find((p) => p.severity === 'blocker' && p.type !== 'captcha');
      if (wall) {
        setStatus(wall.message, 'error');
        return;
      }
      if (fields.length === 0) {
        // No fields here: the form may be in an embedded frame of this tab.
        setStatus('Looking for an embedded form...', 'info');
        try {
          const framed = await sendMessage({ type: 'AUTOFILL_IN_FRAMES' });
          if (framed && framed.filled > 0) {
            setStatus(`Filled ${framed.filled} fields in the embedded form from your profile. Check them, and answer the rest yourself.`, 'success');
            return;
          }
        } catch (_) { /* no frames answered */ }
        setStatus(unreachableFrames > 0
          ? "The form is in an embedded frame AutoJobMatch can't read. Open the form on its own page, or fill it yourself."
          : 'No form fields found on this page.', 'error');
        return;
      }

      setStatus('Matching fields to your profile...', 'info');
      const plan = await sendMessage({ type: 'FILL_PLAN', fields });
      const byId = new Map(fields.map((f) => [f.id, f]));

      // Only unanswered, non-sensitive fields go to AI (the worker re-checks).
      const forModel = plan.resolutions
        .filter((r) => r.status === 'unresolved')
        .map((r) => byId.get(r.id))
        .filter(Boolean)
        .map((f) => ({ question_id: f.id, question_text: f.label, field_type: promptFieldType(f.kind), required: f.required, available_options: f.options, max_length: f.maxLength }));
      // The job analyzed on this tab, if any, as context for open questions.
      const jobContext = currentAnalysis
        ? { title: String(currentAnalysis.title || '').slice(0, 300), company: String(currentAnalysis.company || '').slice(0, 300), requirements: [...(currentAnalysis.matchingSkills || []), ...(currentAnalysis.missingSkills || [])].map((s) => String(s).slice(0, 200)).slice(0, 60) }
        : null;
      let aiAnswers = [];
      let aiError = null;
      if (forModel.length > 0) {
        setStatus(`${plan.counts.filled} from your profile. Asking AI about ${forModel.length} more...`, 'info');
        try {
          const response = await sendMessage({ type: 'GENERATE_AUTOFILL', formFields: forModel, job: jobContext });
          aiAnswers = Array.isArray(response) ? response : (response && response.answers) || [];
        } catch (err) {
          aiError = err.message;
        }
      }
      showAutofillPreview(fields, plan.resolutions, aiAnswers, { unreachableFrames, aiError, ats, probes: [...probes, ...(plan.probes || [])] });
      setStatus('Review the proposed values and click Apply Selected.', 'info');
    } catch (err) {
      setStatus('Error: ' + err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'AutoFill Application';
    }
  }

  /**
   * Renders every field with its proposed value and where it came from, or
   * why the user has to answer it. Page labels and values are text only.
   */
  function showAutofillPreview(fields, resolutions, aiAnswers, notes) {
    const previewSection = shadowRoot.getElementById('jmAutofillPreview');
    const list = shadowRoot.getElementById('jmPreviewList');
    const countEl = shadowRoot.getElementById('jmPreviewCount');
    const byId = new Map(fields.map((f) => [f.id, f]));
    const aiById = new Map((aiAnswers || []).map((a) => [String(a.question_id), a]));

    const rows = [];
    for (const p of notes.probes || []) {
      rows.push(h('div', { className: 'jm-preview-row jm-needs-input jm-probe' + (p.severity === 'blocker' ? ' jm-probe-blocker' : '') },
        h('div', { style: { flex: '1' } },
          h('div', { className: 'jm-preview-label' }, (p.severity === 'blocker' ? '⛔ Needs you: ' : 'ℹ ') + p.message),
          p.fields && p.fields.length > 0 ? h('div', { className: 'jm-preview-val' }, p.fields.join(' · ')) : null)));
    }
    const pending = new Map();
    let fillable = 0;
    let needs = 0;
    for (const r of resolutions) {
      const field = byId.get(r.id);
      if (!field) continue;
      let value = null;
      let source = null;
      let note = null;
      if (r.status === 'filled') {
        value = r.value;
        source = r.source;
        if (r.confidence < 0.8) note = `${Math.round(r.confidence * 100)}% sure this is the right answer`;
      } else if (r.status === 'unresolved') {
        const ans = aiById.get(r.id);
        value = aiValue(field, ans);
        source = value === null ? null : (ans && ans.source === 'profile' ? 'profile' : 'ai');
      } else {
        note = NEEDS_TEXT[r.reason] || 'Answer this yourself.';
      }
      const label = field.label || field.hints.name || field.id;
      if (value === null) {
        needs++;
        rows.push(h('div', { className: 'jm-preview-row jm-needs-input' },
          h('div', { style: { flex: '1' } },
            h('div', { className: 'jm-preview-label' }, label),
            h('div', { className: 'jm-preview-val' }, '⚠ ' + (note || 'Needs your input')))));
        continue;
      }
      fillable++;
      pending.set(r.id, value);
      const shown = value.length > 70 ? value.substring(0, 70) + '…' : value;
      rows.push(h('div', { className: 'jm-preview-row', dataset: { qid: r.id } },
        h('input', { type: 'checkbox', checked: true, dataset: { qid: r.id } }),
        h('div', { style: { flex: '1', minWidth: '0' } },
          h('div', { className: 'jm-preview-label' }, label),
          h('div', { className: 'jm-preview-val', title: value }, shown),
          h('div', { className: 'jm-preview-src' + (source === 'ai' ? ' jm-preview-src-ai' : '') },
            SOURCE_TEXT[source] + (note ? ' · ' + note : '')))));
    }
    if (notes.aiError) rows.push(h('div', { className: 'jm-preview-row jm-needs-input' }, h('div', { className: 'jm-preview-val' }, 'AI suggestions unavailable: ' + notes.aiError)));
    if (notes.unreachableFrames > 0) rows.push(h('div', { className: 'jm-preview-row jm-needs-input' }, h('div', { className: 'jm-preview-val' }, `${notes.unreachableFrames} embedded frame(s) from another site can't be read; fill anything in them yourself.`)));

    _pendingFill = pending;
    list.replaceChildren(...rows);
    shadowRoot.getElementById('jmApplyFill').style.display = '';
    countEl.textContent = `— ${notes.ats && notes.ats.id !== 'generic' ? notes.ats.name + ' · ' : ''}${fillable} to fill, ${needs} need you`;
    previewSection.style.display = 'block';
    if (typeof scrollPanelTo === 'function') scrollPanelTo(previewSection);
  }

  /** Writes the ticked values through the fill engine, then reports what stuck. */
  async function applyAutofill() {
    if (!_pendingFill) return;
    const applyBtn = shadowRoot.getElementById('jmApplyFill');
    applyBtn.disabled = true;
    applyBtn.replaceChildren(h('span', { className: 'jm-spinner' }), ' Filling...');
    try {
      const checked = new Set(Array.from(shadowRoot.querySelectorAll('#jmPreviewList input[type="checkbox"]:checked')).map((cb) => cb.dataset.qid));
      const values = [..._pendingFill].filter(([id]) => checked.has(id)).map(([id, value]) => ({ id, value }));
      const { filled, failed, errors } = await globalThis.__ajmFill.apply(values);
      let msg = `Filled ${filled.length} of ${values.length} selected fields.`;
      if (failed.length > 0) msg += ` ${failed.length} didn't take: check them yourself.`;
      if (errors && errors.length > 0) msg += ` The form reports ${errors.length} problem${errors.length === 1 ? '' : 's'}: see below.`;
      setStatus(msg, failed.length > 0 || (errors && errors.length > 0) ? 'info' : 'success');
      const warningEl = shadowRoot.getElementById('jmAutofillWarning');
      if (warningEl) warningEl.style.display = 'flex';
      _pendingFill = null;
      if (errors && errors.length > 0) {
        // Keep the preview open, showing the form's own messages (page text, rendered as text).
        shadowRoot.getElementById('jmPreviewList').replaceChildren(...errors.map((e) =>
          h('div', { className: 'jm-preview-row jm-needs-input' },
            h('div', { style: { flex: '1' } },
              h('div', { className: 'jm-preview-label' }, e.label || 'Form'),
              h('div', { className: 'jm-preview-val' }, '⚠ ' + e.message)))));
        shadowRoot.getElementById('jmPreviewCount').textContent = '— problems the form reports';
        applyBtn.style.display = 'none';
      } else {
        shadowRoot.getElementById('jmAutofillPreview').style.display = 'none';
      }
    } catch (err) {
      setStatus('Error: ' + err.message, 'error');
    } finally {
      applyBtn.disabled = false;
      applyBtn.textContent = 'Apply Selected';
    }
  }

  /** Closes the preview without filling anything. */
  function cancelAutofill() {
    shadowRoot.getElementById('jmAutofillPreview').style.display = 'none';
    _pendingFill = null;
    clearStatus();
  }

  /**
   * Embedded form (AUTOFILL_IN_FRAME): fills only values from the user's own
   * data, which the top frame's panel can't preview field by field. AI
   * suggestions and anything sensitive are left for the user.
   */
  async function fillFrameFromProfile() {
    const fill = globalThis.__ajmFill;
    if (!fill) return { filled: 0 };
    const { fields } = fill.detect();
    if (fields.length === 0) return { filled: 0 };
    const plan = await sendMessage({ type: 'FILL_PLAN', fields });
    const values = plan.resolutions.filter((r) => r.status === 'filled' && r.confidence >= 0.85).map((r) => ({ id: r.id, value: r.value }));
    const { filled } = await fill.apply(values);
    return { filled: filled.length };
  }


  // ─── Tailoring (P5.4) ──────────────────────────────────────────
  // Tailored resumes and cover letters are made, checked and downloaded on
  // the web app's Review page, where every line shows the facts it comes
  // from. The panel only opens it; the worker picks the job from this
  // page's URL and saves it to Jobs first if it isn't there yet.

  async function openReview() {
    const btn = shadowRoot.getElementById('jmTailorBtn');
    btn.disabled = true;
    try {
      const { found } = await sendMessage({
        type: 'OPEN_REVIEW',
        jobData: {
          title: extractJobTitle() || currentAnalysis?.title || '',
          company: extractCompany() || currentAnalysis?.company || '',
          description: extractJobDescription(),
        },
      });
      if (!found) setStatus('This page could not be added to your jobs, so Review opened its list.', 'error');
    } catch (err) {
      setStatus('Error: ' + err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  }

  // ─── Job notes ────────────────────────────────────────────────
  // Per-page free-text notes, kept in the extension's IndexedDB since P1.3.
  // The worker keys them by this page's URL (normalized, with a fallback to
  // the raw URL used by older versions) and keeps the newest 200.
  // Notes are loaded when the panel opens and auto-saved on input/blur.

  /**
   * Loads saved notes for the current page and populates the notes textarea.
   * @async
   */
  async function loadJobNotes() {
    try {
      const value = await sendMessage({ type: 'GET_JOB_NOTES' });
      const textarea = shadowRoot && shadowRoot.getElementById('jmNotesInput');
      if (textarea) textarea.value = value || '';
    } catch (e) { /* ignore */ }
  }

  /**
   * Saves the current notes textarea value for the current page (empty text
   * deletes the note). Called on textarea blur and input events (auto-save).
   * @async
   */
  async function saveJobNotes() {
    try {
      const textarea = shadowRoot && shadowRoot.getElementById('jmNotesInput');
      if (!textarea) return;
      await sendMessage({ type: 'SAVE_JOB_NOTES', text: textarea.value });
    } catch (e) { /* ignore */ }
  }

  // ─── Message handling ─────────────────────────────────────────

  /**
   * Sends a message to the background service worker and returns a Promise.
   * Wraps chrome.runtime.sendMessage to:
   *  - Check chrome.runtime.id before sending (detects invalidated extension context)
   *  - Translate the { success, data/error } envelope into resolve/reject
   *  - Provide a user-friendly error when the extension has been updated mid-session
   * @param {Object} msg - The message object to send (must have a `type` field).
   * @returns {Promise<*>} Resolves with resp.data on success, rejects with Error on failure.
   */
  function sendMessage(msg) {
    return new Promise((resolve, reject) => {
      try {
        if (!chrome.runtime?.id) {
          return reject(new Error('Extension was updated. Please refresh this page (F5) and try again.'));
        }
        chrome.runtime.sendMessage(msg, (resp) => {
          if (chrome.runtime.lastError) {
            const errMsg = chrome.runtime.lastError.message || '';
            if (errMsg.includes('invalidated') || errMsg.includes('Extension context')) {
              return reject(new Error('Extension was updated. Please refresh this page (F5) and try again.'));
            }
            return reject(new Error(errMsg));
          }
          if (!resp) return reject(new Error('No response'));
          if (!resp.success) return reject(new Error(resp.error));
          resolve(resp.data);
        });
      } catch (e) {
        reject(new Error('Extension was updated. Please refresh this page (F5) and try again.'));
      }
    });
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    switch (message.type) {
      case 'TOGGLE_PANEL':
        togglePanel();
        sendResponse({ success: true });
        break;
      case 'TRIGGER_ANALYZE':
        if (!panelOpen) togglePanel();
        setTimeout(analyzeJob, 300);
        sendResponse({ success: true });
        break;
      case 'TRIGGER_AUTOFILL':
        if (!panelOpen) togglePanel();
        setTimeout(autofillForm, 300);
        sendResponse({ success: true });
        break;
      case 'SPA_URL_CHANGED':
        // Background webNavigation listener tells us the URL changed via
        // history.pushState (replaces the old MutationObserver).
        handleSpaUrlChanged();
        sendResponse({ success: true });
        break;
    }
    return true;
  });

  // ─── Utility ──────────────────────────────────────────────────

  /**
   * Builds an element without parsing HTML (AGENTS Hard Rule 9). Use it, or a
   * static markup literal plus textContent, whenever page, AI or profile data
   * is rendered: those strings must never reach innerHTML.
   *
   * @param {string} tag
   * @param {Object|null} [props] Element properties (className, title, type,
   *   checked, ...), plus `dataset` and `style` objects. Null/undefined/false
   *   values are skipped. innerHTML and outerHTML are refused.
   * @param {...(Node|string|number|null|undefined|false|Array)} children
   *   Strings and numbers become text nodes; null/undefined/false are skipped.
   * @returns {HTMLElement}
   */
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'innerHTML' || key === 'outerHTML') throw new Error('h(): HTML properties are not allowed');
      if (key === 'dataset') Object.assign(el.dataset, value);
      else if (key === 'style') Object.assign(el.style, value);
      else el[key] = value;
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      el.append(child instanceof Node ? child : String(child));
    }
    return el;
  }

  // ─── Initialize ───────────────────────────────────────────────
  // Build the panel and toggle button immediately on script inject.
  // The panel starts hidden (no .open class); it is shown on first togglePanel() call.
  // Only create the panel and toggle button in the top frame — not in iframes.
  // In iframes, we only listen for autofill messages from the parent.
  //
  // `window === window.top` alone is not enough: sandboxed iframes (e.g.
  // reCAPTCHA's badge iframe at ~256×60) have `window.top` aliased to
  // themselves, so the equality check returns true and we'd inject a full
  // panel into a tiny third-party iframe. We saw this on Greenhouse job
  // pages — the panel header rendered inside the reCAPTCHA badge box.
  // Defense in depth: also check that we have a real viewport.
  function isRealTopFrame() {
    try { if (window !== window.top) return false; } catch (_) { return false; }
    try { if (window !== window.parent) return false; } catch (_) { return false; }
    try { if (window.frameElement) return false; } catch (_) { /* cross-origin → fall through */ }
    if (window.innerWidth < 500 || window.innerHeight < 400) return false;
    return true;
  }

  if (isRealTopFrame()) {
    try {
      createPanel();
      createToggleButton();
    } catch (e) {
      // Only surface errors — successful init stays silent. The thrown
      // error gives us a console breadcrumb if the panel ever fails to
      // appear on a page in the wild.
      console.error('[AutoJobMatch] init error:', e && (e.stack || e.message || e));
    }
    // Note: a previous version of this code had a MutationObserver +
    // setInterval that aggressively re-appended our hosts whenever a page
    // detached them. On heavily-React-driven sites (Greenhouse job boards
    // are the worst case) the page's reconciler kept removing our nodes
    // and we kept re-attaching them, generating tens of thousands of
    // mutation events and breaking the page. Removed. If a page strips
    // our hosts, the toolbar icon still opens the panel — we don't need
    // to fight the page to keep a floating button alive.
  } else {
    // Running inside an iframe — listen for autofill requests from the parent
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg.type === 'AUTOFILL_IN_FRAME') {
        fillFrameFromProfile()
          .then((r) => sendResponse(r))
          .catch((err) => sendResponse({ filled: 0, error: err.message }));
        return true; // keep channel open for async response
      }
    });
  }

  // ─── SPA URL change detection (LinkedIn, Indeed, etc.) ────────
  // The background service worker uses chrome.webNavigation.onHistoryStateUpdated
  // and forwards a SPA_URL_CHANGED message to this frame whenever the URL
  // changes via pushState/replaceState/popstate. That replaces a heavy
  // MutationObserver(subtree:true on document.body) that used to run on every
  // page in every iframe (C6 in the audit).

  let _lastUrl = normalizeUrl(window.location.href);

  function handleSpaUrlChanged() {
    const currentUrl = normalizeUrl(window.location.href);
    if (currentUrl === _lastUrl) return;
    _lastUrl = currentUrl;
    // Bump the analyze generation so any in-flight analyzeJob() against
    // the previous URL becomes stale and bails before touching the UI (I3).
    _analyzeGen++;
    currentAnalysis = null;
    // Discard any pending autofill preview from the previous page (C5).
    _pendingFill = null;
    // Discard the previous job's H1B match set so a stale graph never
    // flashes on the new job before scanH1bSignal completes.
    _h1bMatches     = null;
    _h1bActiveIdx   = 0;
    _h1bLastUpdated = '';
    if (shadowRoot && panelOpen) {
      const analyzeBtn = shadowRoot.getElementById('jmAnalyze');
      if (analyzeBtn && analyzeBtn.textContent === 'Re-Analyze') analyzeBtn.textContent = 'Analyze Job';
      const autofillBtn = shadowRoot.getElementById('jmAutofill');
      if (autofillBtn) { autofillBtn.innerHTML = 'AutoFill Application'; autofillBtn.onclick = null; }
      [
        'jmScoreSection', 'jmMatchingSection', 'jmMissingSection', 'jmRecsSection',
        'jmInsightsSection', 'jmKeywordsSection', 'jmTruncNotice', 'jmResumeTruncNotice',
        'jmAutofillWarning', 'jmAutofillPreview',
        'jmJobInfo', 'jmSaveJob', 'jmMarkApplied', 'jmTailorBtn',
        'jmVisaChip', 'jmH1bChip', 'jmVisaSection'
      ].forEach(id => {
        const el = shadowRoot.getElementById(id);
        if (el) el.style.display = 'none';
      });
      loadJobNotes();
      loadSlotState();
      scanVisaSignal(); // re-scan the new job's JD
      scanH1bSignal();  // re-fetch H1B history for the new company
      setStatus('New job detected — click Analyze Job.', 'info');
      setTimeout(clearStatus, 3000);
    }
  }

  checkIfApplied();

})();
