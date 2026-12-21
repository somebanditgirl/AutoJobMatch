// Applicant-tracking systems the user can opt in to automatic detection on.
// Each entry becomes an optional host permission (requested only when the
// user turns it on, AGENTS Hard Rule 10) and, once granted, a registered
// content script for those hosts only.
//
// LinkedIn and Indeed are deliberately absent: they are supervised-only
// sources (Hard Rule 6) and work through the toolbar button (activeTab) only.
// What each site allows (discovery, apply mode) is decided in
// src/core/sources/policy.ts; this list only covers the panel's opt-in
// injection on job pages.

export interface AtsSource {
  readonly id: string;
  readonly label: string;
  /** Host patterns, exactly as requested from chrome.permissions. */
  readonly origins: readonly string[];
  /** Human-readable hosts for the settings UI. */
  readonly hosts: string;
}

export const ATS_SOURCES: readonly AtsSource[] = [
  { id: 'greenhouse', label: 'Greenhouse', origins: ['https://*.greenhouse.io/*'], hosts: '*.greenhouse.io' },
  { id: 'lever', label: 'Lever', origins: ['https://jobs.lever.co/*'], hosts: 'jobs.lever.co' },
  { id: 'ashby', label: 'Ashby', origins: ['https://jobs.ashbyhq.com/*'], hosts: 'jobs.ashbyhq.com' },
  {
    id: 'workday',
    label: 'Workday',
    origins: ['https://*.myworkdayjobs.com/*', 'https://*.myworkdaysite.com/*'],
    hosts: '*.myworkdayjobs.com, *.myworkdaysite.com',
  },
  { id: 'icims', label: 'iCIMS', origins: ['https://*.icims.com/*'], hosts: '*.icims.com' },
  {
    id: 'smartrecruiters',
    label: 'SmartRecruiters',
    origins: ['https://*.smartrecruiters.com/*'],
    hosts: '*.smartrecruiters.com',
  },
];

/** Every ATS host pattern; the manifest's optional_host_permissions. */
export const ATS_ORIGINS: readonly string[] = ATS_SOURCES.flatMap((s) => s.origins);

/**
 * The ATS host patterns that have been granted, in ATS_ORIGINS order.
 * `granted` is chrome.permissions.getAll().origins, which also holds the
 * required LLM-provider hosts; those are ignored.
 */
export function grantedAtsOrigins(granted: readonly string[]): string[] {
  const set = new Set(granted);
  return ATS_ORIGINS.filter((o) => set.has(o));
}
