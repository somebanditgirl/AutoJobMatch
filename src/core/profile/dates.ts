// Reads the date ranges resumes use ("Jan 2020 – Present", "2018-03 to
// 2020-05", "03/2018 - 05/2020", "2019 – 2021") into a normalized form, and
// compares ranges for deduplication and conflict detection. Deterministic:
// dates are never inferred (AGENTS §7.1), so text that can't be read keeps
// start/end null and is compared as written.
import type { DateRange } from './claims';

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const MONTH_NAME = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const YEAR = '((?:19|20)\\d{2})';

// One date token. Alternatives are ordered so "2018-03" isn't read as a year
// followed by something else, and "03/2018" isn't read as a bare year.
const TOKEN = new RegExp(
  [
    `\\b${MONTH_NAME}\\s*,?\\s*${YEAR}\\b`, // Jan 2020, January, 2020
    `\\b(0?[1-9]|1[0-2])\\s*[/.]\\s*${YEAR}\\b`, // 03/2018, 3.2018
    `\\b${YEAR}\\s*[-/.]\\s*(0[1-9]|1[0-2])\\b(?!\\s*[-/.]\\s*\\d)`, // 2018-03 (not a full date's first part)
    `\\b${YEAR}\\b`, // 2019
    `\\b(present|current|now|today|ongoing)\\b`,
  ].join('|'),
  'gi',
);

/** YYYY, YYYY-MM, or 'present'. */
type Point = string;

const pad = (m: number) => String(m).padStart(2, '0');

function tokenToPoint(m: RegExpExecArray): Point | null {
  const [, mon, monYear, num, numYear, isoYear, isoMon, year, present] = m;
  if (mon && monYear) {
    const month = MONTHS[mon.toLowerCase().slice(0, 3)];
    return month ? `${monYear}-${pad(month)}` : monYear;
  }
  if (num && numYear) return `${numYear}-${pad(Number(num))}`;
  if (isoYear && isoMon) return `${isoYear}-${isoMon}`;
  if (year) return year;
  if (present) return 'present';
  return null;
}

/** Normalizes a date range. Unreadable text keeps `raw` with null start and end. */
export function parseDateRange(raw: string | null | undefined): DateRange {
  const text = (raw ?? '').trim().slice(0, 300);
  const points: Point[] = [];
  for (const m of text.matchAll(TOKEN)) {
    const p = tokenToPoint(m);
    if (p) points.push(p);
    if (points.length === 2) break;
  }
  const [first, second] = points;
  if (first === undefined) return { raw: text, start: null, end: null };
  if (second === undefined) {
    // A single date: a graduation year, or an end date. "Present" alone says nothing.
    return first === 'present' ? { raw: text, start: null, end: null } : { raw: text, start: null, end: first };
  }
  if (first === 'present') return { raw: text, start: null, end: null };
  return { raw: text, start: first, end: second };
}

function normalizeRaw(s: string): string {
  return s.toLowerCase().replace(/[‒-―]/g, '-').replace(/\s+/g, ' ').trim();
}

/** Two points agree at the precision both have (a year matches any month of it). */
function samePoint(a: Point | null, b: Point | null): boolean {
  if (a === null || b === null) return a === b;
  if (a === 'present' || b === 'present') return a === b;
  if (a.length === 7 && b.length === 7) return a === b;
  return a.slice(0, 4) === b.slice(0, 4);
}

/**
 * Compares two ranges for "is this the same stint?":
 * - `same` when they agree (at the precision both give),
 * - `different` when both say something and disagree,
 * - `unknown` when either is empty, so a resume that leaves dates out never
 *   conflicts with one that has them.
 */
export function compareDateRanges(a: DateRange, b: DateRange): 'same' | 'different' | 'unknown' {
  if (!a.raw.trim() || !b.raw.trim()) return 'unknown';
  const aRead = a.start !== null || a.end !== null;
  const bRead = b.start !== null || b.end !== null;
  if (aRead && bRead) return samePoint(a.start, b.start) && samePoint(a.end, b.end) ? 'same' : 'different';
  return normalizeRaw(a.raw) === normalizeRaw(b.raw) ? 'same' : 'different';
}
