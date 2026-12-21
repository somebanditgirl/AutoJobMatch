// Fields autofill never touches (C3b, ported from lib/fieldFilter.js): CSRF
// and session tokens, tracking ids, honeypots, CAPTCHA fields and framework
// internals. They are never described to the worker or a model.

const PATTERNS = [
  'csrf', 'xsrf', 'nonce', 'antiforgery', 'authenticity',
  '_token', 'csrftoken', 'csrfmiddlewaretoken', 'authtoken',
  'session_id', 'sessionid', 'sessiontoken',
  'tracking', 'utm_', 'gclid', 'fbclid',
  'honeypot', 'leave_blank', 'do_not_fill',
  'recaptcha', 'g-recaptcha', 'h-captcha', 'hcaptcha', 'turnstile',
];

const EXACT = new Set(['_csrf', '__csrf', '__rvt', '__viewstate', '__eventvalidation', 'authenticity_token', 'csrf_token', 'csrftoken', 'utf8', '_method']);

export function isBlockedFieldName(name: string | null | undefined): boolean {
  if (!name) return false;
  const lower = name.toLowerCase();
  if (EXACT.has(lower)) return true;
  // Leading underscores usually mean internal, except Ashby's application fields.
  if (/^_+[a-z]/.test(lower) && !lower.startsWith('_systemfield_')) return true;
  return PATTERNS.some((p) => lower.includes(p));
}
