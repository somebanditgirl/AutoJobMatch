// Redaction for logs and debug exports (P1.5, AGENTS §8: errors carry
// context, never secrets or PII; redaction happens inside the logger).
//
// Two layers, both deliberately aggressive, since a debug log is worth less
// than the data it could leak:
// 1. By key: values under secret-looking keys (apiKey, token, password, ...)
//    and personal keys (email, phone, answer, profile, salary, ...) are
//    replaced whatever their type.
// 2. By content: every string is scrubbed of emails, phone numbers, API-key
//    and bearer-token shapes, long opaque tokens, and URL queries/fragments,
//    then truncated.
// Structure is bounded too (depth, array length, key count), so a huge or
// cyclic object can't blow up a log entry.

const SECRET_KEY = /key|token|secret|passw|auth|cookie|session|credential|bearer|signature/i;
// LLM usage counts ("inputTokens", "max_tokens", "thoughtsTokenCount") are
// numbers about tokens, not tokens.
const TOKEN_COUNT = /^(?:input|output|total|prompt|completion|max|cache\w*|thoughts?|reasoning)_?tokens?(?:_?count)?$/i;

// Compared after lowercasing and removing _ and -.
const PII_KEYS = new Set([
  'name', 'firstname', 'lastname', 'fullname', 'middlename', 'preferredname',
  'email', 'emails', 'phone', 'phones', 'mobile', 'address', 'street', 'city', 'zip', 'zipcode', 'postal', 'postalcode', 'location',
  'linkedin', 'github', 'website', 'portfolio',
  'salary', 'compensation', 'answer', 'answers', 'profile', 'profiles', 'slots', 'resume', 'rawresume', 'rawresumebase64', 'base64',
  'text', 'note', 'notes', 'coverletter', 'summary', 'experience', 'education', 'skills', 'certifications', 'projects', 'bullets',
  'dob', 'dateofbirth', 'birthdate', 'ssn', 'gender', 'race', 'ethnicity', 'veteran', 'disability', 'pronouns',
  'visa', 'sponsorship', 'workauthorization', 'clearance', 'jobdescription', 'description', 'qalist',
]);

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE = /(?:\+\d[\d\s().-]{7,}\d)|(?:\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b)/g;
const API_KEY = /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}|\bgsk_[A-Za-z0-9]{8,}|\bAIza[0-9A-Za-z_-]{20,}|\bcsk-[A-Za-z0-9]{8,}/g;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const LONG_TOKEN = /\b[A-Za-z0-9_+/=-]{32,}\b/g;
const URL_RE = /\bhttps?:\/\/[^\s"'<>]+/gi;

export const MAX_STRING = 300;
const MAX_DEPTH = 4;
const MAX_ITEMS = 20;
const MAX_KEYS = 50;

const normKey = (k: string) => k.toLowerCase().replace(/[_-]/g, '');

export function isSecretKey(key: string): boolean {
  return SECRET_KEY.test(key) && !TOKEN_COUNT.test(key);
}

export function isPiiKey(key: string): boolean {
  return PII_KEYS.has(normKey(key));
}

/** Keeps a URL's origin and path; drops the query and fragment, which often carry tokens or emails. */
function scrubUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}${u.search || u.hash ? '?[redacted]' : ''}`;
  } catch {
    return '[url]';
  }
}

/** Scrubs secrets and personal data out of free text, then truncates it. */
export function redactString(input: string, max = MAX_STRING): string {
  let s = input
    .replace(URL_RE, scrubUrl)
    .replace(EMAIL, '[email]')
    .replace(BEARER, '$1 [secret]')
    .replace(API_KEY, '[secret]')
    .replace(LONG_TOKEN, '[secret]')
    .replace(PHONE, '[phone]');
  if (s.length > max) s = `${s.slice(0, max)}…[+${String(s.length - max)} chars]`;
  return s;
}

function redactError(err: Error, depth: number, seen: WeakSet<object>): Record<string, unknown> {
  // "errorName", not "name": a second redaction pass (the export) would
  // otherwise mask it as a person's name.
  const out: Record<string, unknown> = { errorName: redactString(err.name, 80), message: redactString(err.message) };
  if (err.stack) out.stack = redactString(err.stack.split('\n').slice(0, 6).join('\n'), 1_000);
  const extra = err as Error & { context?: unknown; code?: unknown; status?: unknown };
  if (extra.code !== undefined) out.code = redactValue(extra.code, depth + 1, seen);
  if (extra.status !== undefined) out.status = redactValue(extra.status, depth + 1, seen);
  if (extra.context !== undefined) out.context = redactValue(extra.context, depth + 1, seen);
  if (err.cause !== undefined) out.cause = redactValue(err.cause, depth + 1, seen);
  return out;
}

function redactValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value;
  switch (typeof value) {
    case 'string':
      return redactString(value);
    case 'number':
    case 'boolean':
      return value;
    case 'bigint':
      return value.toString();
    case 'function':
    case 'symbol':
      return `[${typeof value}]`;
    default:
      break;
  }
  const obj = value;
  if (seen.has(obj)) return '[circular]';
  if (depth >= MAX_DEPTH) return Array.isArray(obj) ? `[array(${String(obj.length)})]` : '[object]';
  seen.add(obj);
  if (obj instanceof Error) return redactError(obj, depth, seen);
  if (obj instanceof Date) return obj.toISOString();
  if (Array.isArray(obj)) {
    const items = obj.slice(0, MAX_ITEMS).map((v) => redactValue(v, depth + 1, seen));
    if (obj.length > MAX_ITEMS) items.push(`[+${String(obj.length - MAX_ITEMS)} more]`);
    return items;
  }
  const out: Record<string, unknown> = {};
  const entries = Object.entries(obj);
  for (const [k, v] of entries.slice(0, MAX_KEYS)) {
    if (isSecretKey(k)) out[k] = '[redacted:secret]';
    else if (isPiiKey(k)) out[k] = v === null || v === undefined || v === '' ? v : '[redacted]';
    else out[k] = redactValue(v, depth + 1, seen);
  }
  if (entries.length > MAX_KEYS) out['…'] = `[+${String(entries.length - MAX_KEYS)} keys]`;
  return out;
}

/** A JSON-safe, redacted copy of any value. Never throws. */
export function redact(value: unknown): unknown {
  try {
    return redactValue(value, 0, new WeakSet());
  } catch {
    return '[unredactable]';
  }
}
