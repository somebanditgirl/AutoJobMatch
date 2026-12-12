import { describe, expect, it } from 'vitest';
import { ATS_SCRIPT_ID, desiredAtsScript } from '../../src/background/injection/atsRegistration';
import { ATS_ORIGINS, ATS_SOURCES, grantedAtsOrigins } from '../../src/core/sources/atsHosts';
import { CONTENT_CSS, CONTENT_JS } from '../../src/shared/contentScripts';

const PROVIDER_HOSTS = ['https://api.anthropic.com/*', 'https://api.openai.com/*'];

describe('ATS host list', () => {
  it('never includes broad or supervised-only hosts (Hard Rules 6 and 10)', () => {
    for (const o of ATS_ORIGINS) {
      expect(o).not.toBe('<all_urls>');
      expect(o).toMatch(/^https:\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+\/\*$/);
      expect(o).not.toMatch(/linkedin|indeed/i);
    }
  });

  it('has unique ids and origins', () => {
    expect(new Set(ATS_SOURCES.map((s) => s.id)).size).toBe(ATS_SOURCES.length);
    expect(new Set(ATS_ORIGINS).size).toBe(ATS_ORIGINS.length);
  });

  it('picks only granted ATS origins, ignoring provider hosts', () => {
    expect(grantedAtsOrigins([...PROVIDER_HOSTS, 'https://jobs.lever.co/*'])).toEqual(['https://jobs.lever.co/*']);
    expect(grantedAtsOrigins(PROVIDER_HOSTS)).toEqual([]);
    expect(grantedAtsOrigins([])).toEqual([]);
  });

  it('requires every pattern of a multi-host ATS to be granted on its own', () => {
    expect(grantedAtsOrigins(['https://*.myworkdayjobs.com/*'])).toEqual(['https://*.myworkdayjobs.com/*']);
  });
});

describe('desiredAtsScript', () => {
  it('registers nothing when no ATS host is granted', () => {
    expect(desiredAtsScript(PROVIDER_HOSTS)).toBeNull();
  });

  it('registers the content-script bundle for granted ATS hosts only', () => {
    const s = desiredAtsScript([...PROVIDER_HOSTS, 'https://*.greenhouse.io/*', 'https://jobs.ashbyhq.com/*']);
    expect(s).toEqual({
      id: ATS_SCRIPT_ID,
      matches: ['https://*.greenhouse.io/*', 'https://jobs.ashbyhq.com/*'],
      js: [...CONTENT_JS],
      css: [...CONTENT_CSS],
      runAt: 'document_idle',
      allFrames: true,
      persistAcrossSessions: true,
    });
  });

  it('loads content.js last, after the libraries it depends on', () => {
    expect(CONTENT_JS.at(-1)).toBe('content.js');
    expect(CONTENT_JS.indexOf('directFill.js')).toBeLessThan(CONTENT_JS.indexOf('content.js'));
  });
});
