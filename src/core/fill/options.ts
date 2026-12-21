// Picking one of a field's options for an answer (P4.2). Deterministic; the
// rules come from the legacy deterministicMatcher.js and directFill.js
// (synonyms, decline options, yes/no phrasing), tightened to whole words so
// "man" never picks "Woman".

export type Answer =
  | { kind: 'text'; text: string }
  | { kind: 'yesno'; yes: boolean }
  /** Any option naming one of these (whole words), exact names first. */
  | { kind: 'choice'; synonyms: readonly string[] }
  | { kind: 'decline' }
  | { kind: 'number'; value: number };

export function norm(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9+#]+/g, ' ')
    .trim();
}

function hasWords(hay: string, needle: string): boolean {
  const n = norm(needle);
  return n !== '' && ` ${norm(hay)} `.includes(` ${n} `);
}

const PLACEHOLDER = /^(select|choose|please select|pick|--|—|-)\b|^$/i;

/** Options a user could mean (not "Select…" placeholders). */
export function realOptions(options: readonly string[]): string[] {
  return options.filter((o) => !PLACEHOLDER.test(o.trim()));
}

const DECLINE = [
  'decline to self identify',
  'decline to answer',
  'decline to state',
  'decline to disclose',
  'prefer not to say',
  'prefer not to answer',
  'prefer not to disclose',
  'prefer not to specify',
  'choose not to disclose',
  'choose not to answer',
  'i dont wish to answer',
  'i do not wish to answer',
  'i do not want to answer',
  'rather not say',
  'not to disclose',
  'decline',
];

export function findDecline(options: readonly string[]): string | null {
  const opts = realOptions(options);
  for (const p of DECLINE) {
    const hit = opts.find((o) => hasWords(o, p));
    if (hit) return hit;
  }
  return null;
}

const YES = /^(yes|y|true|i am\b(?! not)|i do\b(?! not)|i have\b(?! not)|i will\b(?! not)|i can\b(?! not)|i require\b|i would\b(?! not))/;
const NO = /^(no|n|false|i am not|i do not|i dont|i have not|i havent|i will not|i wont|i cannot|i cant|i would not|i do not require|not )/;

/** The option that says yes (or no); null when the options aren't phrased as yes/no. */
export function findYesNo(options: readonly string[], yes: boolean): string | null {
  const opts = realOptions(options);
  const hits = opts.filter((o) => {
    const n = norm(o);
    const isNo = NO.test(n);
    return yes ? !isNo && YES.test(n) : isNo;
  });
  return hits.length === 1 ? (hits[0] ?? null) : (hits.find((o) => /^(yes|no)$/.test(norm(o))) ?? null);
}

function findText(options: readonly string[], text: string): string | null {
  const opts = realOptions(options);
  const t = norm(text);
  if (!t) return null;
  const exact = opts.find((o) => norm(o) === t);
  if (exact) return exact;
  // Containment, only when the shorter side is a real word or phrase.
  const contains = opts.filter((o) => {
    const n = norm(o);
    return (n.length >= 3 && hasWords(text, o)) || (t.length >= 3 && hasWords(o, text));
  });
  return contains.length === 1 ? (contains[0] ?? null) : null;
}

/** Option labels like "3-5 years", "10+ years", "Less than 1 year". */
function findNumberRange(options: readonly string[], value: number): string | null {
  for (const o of realOptions(options)) {
    const n = norm(o);
    const nums = (n.match(/\d+(\.\d+)?/g) ?? []).map(Number);
    if (nums.length === 0) continue;
    const [a = 0, b] = nums;
    if (/less than|under|fewer than|below/.test(n) && b === undefined) {
      if (value < a) return o;
      continue;
    }
    if ((/\+|or more|more than|over|at least/.test(n) || o.includes('+')) && b === undefined) {
      if (value >= a) return o;
      continue;
    }
    if (b !== undefined && value >= a && value <= b) return o;
    if (b === undefined && value === a) return o;
  }
  return null;
}

/** The option for an answer, or null when no option clearly fits. Never guesses. */
export function chooseOption(options: readonly string[], answer: Answer): string | null {
  switch (answer.kind) {
    case 'decline':
      return findDecline(options);
    case 'yesno':
      return findYesNo(options, answer.yes);
    case 'number':
      return findNumberRange(options, answer.value);
    case 'text':
      return findText(options, answer.text);
    case 'choice': {
      const opts = realOptions(options);
      for (const s of answer.synonyms) {
        const exact = opts.find((o) => norm(o) === norm(s));
        if (exact) return exact;
      }
      const hits = opts.filter((o) => answer.synonyms.some((s) => hasWords(o, s)));
      if (hits.length === 1) return hits[0] ?? null;
      // Several: the shortest is the most specific ("Asian" over "Asian American and Pacific Islander").
      return hits.sort((x, y) => x.length - y.length)[0] ?? null;
    }
  }
}
